// The MCP tools: one per chart type, plus one that takes a raw Chart.js config.

import { assetText } from './runtime.js';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { THEMES } from './theme.js';
import {
  CHART_TYPES,
  TIME_UNITS,
  ChartInputError,
  buildBar,
  buildBubble,
  buildLine,
  buildMixed,
  buildPie,
  buildPolarArea,
  buildRadar,
  buildRaw,
  buildScatter,
  buildTimeSeries,
  annotationColor,
  isCssColor,
  parseDuration,
} from './charts.js';
import { isTimeZone } from './time.js';
import { area3d, bar3d, bubble3d, line3d, mixed3d, pie3d, polar3d, radar3d, scatter3d, surface3d, timeSeries3d } from './charts3d.js';
import { renderHtml3d } from './html3d.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { renderFigure, renderImage, renderScene, serverFontFamily } from './render.js';
import { renderHtml } from './html.js';
import { renderHtmlFig } from './htmlfig.js';
import { moreTools } from './tools-more.js';
import { valueAxis } from './charts3d.js';
import { BROWSER_FONT } from './theme.js';
import { setupTheme, themeButton, themeCss, themeHeadScript } from './pagetheme.js';
import { saveChart } from './store.js';

const pkg = JSON.parse(assetText('package.json'));
export const SERVER_INFO = { name: pkg.name, version: pkg.version };

// Above these sizes the content is left out of the result and only the link
// is returned, so one chart cannot swamp the caller's context.
const MAX_INLINE_TEXT = 256 * 1024;
const MAX_INLINE_IMAGE = 3 * 1024 * 1024;

// ---- shared parameter groups ------------------------------------------------

const color = z
  .string()
  .refine(isCssColor, { message: 'Not a CSS colour. Use for example "#257de0" or "rgb(37, 125, 224)".' })
  .describe('CSS colour, e.g. "#257de0". Omit to use the built-in palette.');

const seriesLabel = z.string().max(120).describe('Series name, shown in the legend and tooltips.');
const categoryLabels = z.array(z.string().max(120)).min(1).max(500);
const seriesValues = z.array(z.number().nullable()).max(500).describe('One number per label, in the same order. Use null for a missing value.');

const axisLabels = {
  x_axis_label: z.string().max(120).optional().describe('Title for the horizontal axis.'),
  y_axis_label: z.string().max(120).optional().describe('Title for the vertical axis.'),
};

const valueFormat = {
  value_prefix: z.string().max(8).optional().describe('Text before every value on the axis, labels and tooltips, e.g. "$".'),
  value_suffix: z.string().max(12).optional().describe('Text after every value, e.g. "%" or " ms".'),
};

const presentation = {
  title: z.string().max(200).optional().describe('Chart title.'),
  subtitle: z.string().max(300).optional().describe('Smaller line under the title, e.g. the unit, source or date range.'),
  legend: z
    .enum(['auto', 'top', 'bottom', 'left', 'right', 'none'])
    .default('auto')
    .describe('Legend placement. "auto" shows a legend only when there is more than one series.'),
  chartjs_options: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Advanced. A raw Chart.js `options` object merged over the generated one (JSON only, no functions), e.g. {"scales":{"y":{"type":"logarithmic"}}}.'),
};

// CHART_THEME sets the default theme for every chart: light, dark or auto.
// With "dark", "auto" also draws PNG and SVG charts dark.
const configuredTheme = String(process.env.CHART_THEME || '').toLowerCase();
const DEFAULT_THEME = ['auto', 'light', 'dark'].includes(configuredTheme) ? configuredTheme : 'auto';
const STATIC_AUTO_THEME = DEFAULT_THEME === 'dark' ? 'dark' : 'light';

const output = {
  format: z
    .enum(['png', 'svg', 'html'])
    .default('png')
    .describe('png: an image returned in the result, so it can be seen directly. svg: vector markup. html: an interactive page with hover tooltips, a clickable legend and a data table.'),
  width: z.number().int().min(200).max(4000).default(800).describe('Width in CSS pixels.'),
  height: z.number().int().min(150).max(4000).default(500).describe('Height in CSS pixels.'),
  scale: z.number().min(1).max(4).default(2).describe('PNG only. Pixel density; 2 doubles the pixel dimensions for sharp text.'),
  theme: z
    .enum(['auto', 'light', 'dark'])
    .default(DEFAULT_THEME)
    .describe(
      'Colours for a light or a dark background. "auto": an HTML chart follows the viewer\'s system setting; a PNG or SVG cannot, so it is drawn ' +
        (STATIC_AUTO_THEME === 'dark' ? 'dark' : 'light') +
        '. HTML charts also have a button to switch.'
    ),
  transparent: z.boolean().default(false).describe('Leave the background transparent instead of filling it.'),
  inline: z
    .boolean()
    .default(true)
    .describe('Include the chart itself in the result (PNG as an image, SVG and HTML as text) along with its URL. Set false to return only the URL and file path.'),
  standalone: z
    .boolean()
    .default(false)
    .describe('HTML only. Embed Chart.js in the page so it works offline (adds about 220 KB). The result then carries the link rather than the markup.'),
};

const minMaxY = {
  y_min: z.number().optional().describe('Force the vertical axis to start here.'),
  y_max: z.number().optional().describe('Force the vertical axis to end here.'),
};
const minMaxX = {
  x_min: z.number().optional().describe('Force the horizontal axis to start here.'),
  x_max: z.number().optional().describe('Force the horizontal axis to end here.'),
};

const sliceColors = z.array(color).max(500).optional().describe('One CSS colour per label. Omit to use the built-in palette.');

// ---- 3D -----------------------------------------------------------------------

const threeD = {
  three_d: z
    .boolean()
    .default(false)
    .describe('Draw the chart in 3D, from the same data. In HTML it can be turned by dragging. 3D adds depth; for reading exact values, 2D is clearer.'),
  rotation: z.number().min(-180).max(180).optional().describe('3D only. Turn the chart around its vertical axis, in degrees. Default -30 (pies and radar 0).'),
  elevation: z.number().min(0).max(89).optional().describe('3D only. How far above the chart the viewer looks from, in degrees. Default about 22 (pies 50).'),
  perspective: z.number().min(0).max(1).optional().describe('3D only. Strength of perspective, 0 (none) to 1 (strong). Default 0.35.'),
  z_axis_label: z.string().max(120).optional().describe('3D only. Title for the depth axis.'),
};

const THREE_D_BUILDERS = {
  create_area_chart: area3d,
  create_bar_chart: bar3d,
  create_bubble_chart: bubble3d,
  create_pie_chart: pie3d,
  create_line_chart: line3d,
  create_mixed_chart: mixed3d,
  create_polar_area_chart: polar3d,
  create_radar_chart: radar3d,
  create_scatter_chart: scatter3d,
  create_time_series_chart: timeSeries3d,
};

// ---- time ---------------------------------------------------------------------

const TIME_HELP =
  'ISO 8601 ("2026-12-11", "2026-12-11 14:30", "2026-12-11T14:30:00Z", "2026-12-11T14:30:00+02:00") or a Unix timestamp in seconds or milliseconds. A time without an offset is read in `timezone`.';

const timeValue = z.union([z.string().max(40), z.number()]);

const timeDisplay = {
  timezone: z
    .string()
    .refine(isTimeZone, { message: 'Not a known IANA timezone. Use for example "UTC", "Europe/London" or "America/New_York".' })
    .default('UTC')
    .describe('IANA timezone used to show the times and to read times written without an offset, e.g. "America/New_York".'),
  time_unit: z.enum(TIME_UNITS).optional().describe('Force the spacing of the time ticks. Default: picked to fit the range.'),
  time_format: z
    .string()
    .max(40)
    .optional()
    .describe('Pattern for the time tick labels, e.g. "MMM d" or "HH:mm". Tokens: yyyy MMMM MMM MM dd d EEE HH hh mm ss a q; text in single quotes. Default: chosen per unit.'),
};

const timeAxisOption = {
  time_axis: z
    .boolean()
    .default(false)
    .describe(`Treat the labels as dates/times and place them on a real time axis, so uneven intervals are spaced correctly. Labels must then be ${TIME_HELP}`),
  ...timeDisplay,
};

const showPointLabels = z
  .boolean()
  .optional()
  .describe('Print each point\'s "label" beside it. Default: on when 30 or fewer points are labelled. A name that would overlap another is left out.');

// ---- tool definitions -------------------------------------------------------

const TOOLS = [
  {
    name: 'create_area_chart',
    title: 'Area chart',
    kind: 'Area chart',
    description:
      'Draw an area chart: lines over ordered categories (usually time) with the area beneath filled. Use it for a trend where the volume matters, or stacked to show how parts add up to a total over time.',
    schema: {
      labels: categoryLabels.describe('Points along the horizontal axis, in order, e.g. months or dates.'),
      datasets: z
        .array(z.object({ label: seriesLabel, data: seriesValues, color: color.optional() }))
        .min(1)
        .max(24)
        .describe('One entry per series.'),
      stacked: z.boolean().default(false).describe('Stack the series so the top edge is their total.'),
      smooth: z.boolean().default(false).describe('Curve the lines instead of joining points with straight segments.'),
      show_points: z.boolean().optional().describe('Draw a marker on every data point. Default: only when there are 24 points or fewer.'),
      begin_at_zero: z.boolean().optional().describe('Start the vertical axis at zero. Default true for area charts.'),
      ...minMaxY,
      ...timeAxisOption,
      ...axisLabels,
      ...valueFormat,
      ...presentation,
      ...output,
    },
    build: (args, theme) => buildLine(args, theme, { area: true }),
  },
  {
    name: 'create_bar_chart',
    title: 'Bar chart',
    kind: 'Bar chart',
    description:
      'Draw a bar chart to compare values across categories. Vertical or horizontal; several series can be grouped side by side or stacked. The value axis always starts at zero.',
    schema: {
      labels: categoryLabels.describe('Category names, one per bar (or group of bars), in display order.'),
      datasets: z
        .array(z.object({ label: seriesLabel, data: seriesValues, color: color.optional() }))
        .min(1)
        .max(24)
        .describe('One entry per series. A single series draws every bar in one colour.'),
      horizontal: z.boolean().default(false).describe('Draw bars left to right. Suits long category names and rankings.'),
      stacked: z.boolean().default(false).describe('Stack the series within each category instead of grouping them.'),
      show_values: z
        .boolean()
        .default(false)
        .describe('Print each value at the end of its bar (inside the segment when stacked). Skipped automatically where the labels would collide.'),
      ...timeAxisOption,
      ...axisLabels,
      ...valueFormat,
      ...presentation,
      ...output,
    },
    build: buildBar,
  },
  {
    name: 'create_bubble_chart',
    title: 'Bubble chart',
    kind: 'Bubble chart',
    description:
      'Draw a bubble chart: points positioned by x and y, with a third value shown as the bubble area. Best with three series or fewer.',
    schema: {
      datasets: z
        .array(
          z.object({
            label: seriesLabel,
            points: z
              .array(
                z.object({
                  x: z.number(),
                  y: z.number(),
                  z: z.number().optional().describe('3D only: depth position. Give it for every point to plot x, y and z on three value axes.'),
                  size: z.number().min(0).describe('The third value. Bubble area is proportional to it.'),
                  label: z.string().max(120).optional().describe('Name of this point, shown in its tooltip.'),
                })
              )
              .min(1)
              .max(2000),
            color: color.optional(),
          })
        )
        .min(1)
        .max(12)
        .describe('One entry per series.'),
      size_label: z.string().max(60).optional().describe('What the bubble size measures, e.g. "population". Shown in tooltips.'),
      max_radius: z.number().min(6).max(80).default(28).describe('Radius in pixels of the largest bubble.'),
      show_labels: showPointLabels,
      ...minMaxX,
      ...minMaxY,
      ...axisLabels,
      ...presentation,
      ...output,
    },
    build: buildBubble,
  },
  {
    name: 'create_pie_chart',
    title: 'Doughnut or pie chart',
    kind: 'Pie chart',
    description:
      'Draw a pie or doughnut chart showing how one total splits into parts. Works best with six slices or fewer and clearly different sizes; to compare close values or many categories, use create_bar_chart.',
    schema: {
      labels: categoryLabels.describe('Slice names.'),
      values: z.array(z.number().min(0)).min(1).max(500).describe('One value per label, zero or positive.'),
      variant: z.enum(['pie', 'doughnut']).default('pie').describe('"doughnut" leaves a hole in the middle.'),
      colors: sliceColors,
      show_values: z
        .boolean()
        .default(true)
        .describe('Print each share as a percentage on its slice. Slices too small for a label get it in the legend instead.'),
      ...valueFormat,
      ...presentation,
      ...output,
    },
    build: buildPie,
  },
  {
    name: 'create_line_chart',
    title: 'Line chart',
    kind: 'Line chart',
    description:
      'Draw a line chart showing how one or more series change across ordered categories, usually time. Labels are evenly spaced categories, so pass dates as strings in order.',
    schema: {
      labels: categoryLabels.describe('Points along the horizontal axis, in order, e.g. months or dates.'),
      datasets: z
        .array(
          z.object({
            label: seriesLabel,
            data: seriesValues,
            color: color.optional(),
            dashed: z.boolean().optional().describe('Draw this line dashed, e.g. for a forecast or target.'),
          })
        )
        .min(1)
        .max(24)
        .describe('One entry per line.'),
      smooth: z.boolean().default(false).describe('Curve the lines instead of joining points with straight segments.'),
      stepped: z.boolean().default(false).describe('Draw steps: each value holds until the next point.'),
      show_points: z.boolean().optional().describe('Draw a marker on every data point. Default: only when there are 24 points or fewer.'),
      begin_at_zero: z.boolean().default(false).describe('Start the vertical axis at zero instead of fitting it to the data.'),
      ...minMaxY,
      ...timeAxisOption,
      ...axisLabels,
      ...valueFormat,
      ...presentation,
      ...output,
    },
    build: (args, theme) => buildLine(args, theme),
  },
  {
    name: 'create_mixed_chart',
    title: 'Mixed chart',
    kind: 'Mixed chart',
    description:
      'Draw bars and lines together on one shared axis, e.g. monthly figures as bars with a target or average as a line. All series share one vertical scale, so they must be in the same unit.',
    schema: {
      labels: categoryLabels.describe('Category names along the horizontal axis, in order.'),
      datasets: z
        .array(
          z.object({
            type: z.enum(['bar', 'line', 'area']).describe('How this series is drawn.'),
            label: seriesLabel,
            data: seriesValues,
            color: color.optional(),
            dashed: z.boolean().optional().describe('Lines only: draw dashed.'),
          })
        )
        .min(1)
        .max(24)
        .describe('One entry per series. Lines are drawn over bars.'),
      stacked: z.boolean().default(false).describe('Stack the bar series. Lines are never stacked.'),
      smooth: z.boolean().default(false).describe('Curve the lines.'),
      show_values: z.boolean().default(false).describe('Print each bar value at the end of its bar.'),
      ...timeAxisOption,
      ...axisLabels,
      ...valueFormat,
      ...presentation,
      ...output,
    },
    build: buildMixed,
  },
  {
    name: 'create_polar_area_chart',
    title: 'Polar area chart',
    kind: 'Polar area chart',
    description:
      'Draw a polar area chart: equal-angle segments whose radius shows each value. Suits cyclical categories such as hours, weekdays or compass directions. Each value is printed beside its name in the legend.',
    schema: {
      labels: categoryLabels.describe('Segment names, in order around the circle.'),
      values: z.array(z.number().min(0)).min(1).max(500).describe('One value per label, zero or positive.'),
      colors: sliceColors,
      ...valueFormat,
      ...presentation,
      ...output,
    },
    build: buildPolarArea,
  },
  {
    name: 'create_radar_chart',
    title: 'Radar chart',
    kind: 'Radar chart',
    description:
      'Draw a radar (spider) chart comparing one or more items across several dimensions that share a scale, e.g. ratings out of 10 for a few products.',
    schema: {
      labels: z.array(z.string().max(120)).min(3).max(60).describe('The dimensions, one per spoke. At least three.'),
      datasets: z
        .array(z.object({ label: seriesLabel, data: z.array(z.number()).max(60).describe('One number per dimension, in the same order.'), color: color.optional() }))
        .min(1)
        .max(12)
        .describe('One entry per item being compared.'),
      fill: z.boolean().default(true).describe('Tint the area inside each outline.'),
      min: z.number().optional().describe('Value at the centre. Default 0.'),
      max: z.number().optional().describe('Value at the outer edge. Default fits the data.'),
      ...valueFormat,
      ...presentation,
      ...output,
    },
    build: buildRadar,
  },
  {
    name: 'create_scatter_chart',
    title: 'Scatter chart',
    kind: 'Scatter chart',
    description:
      'Draw a scatter plot of x/y points to show the relationship between two numeric variables. Best with three series or fewer.',
    schema: {
      datasets: z
        .array(
          z.object({
            label: seriesLabel,
            points: z
              .array(
                z.object({
                  x: z.number(),
                  y: z.number(),
                  z: z.number().optional().describe('3D only: depth position. Give it for every point to plot x, y and z on three value axes.'),
                  label: z.string().max(120).optional().describe('Name of this point, shown in its tooltip.'),
                })
              )
              .min(1)
              .max(5000),
            color: color.optional(),
          })
        )
        .min(1)
        .max(12)
        .describe('One entry per series.'),
      show_labels: showPointLabels,
      ...minMaxX,
      ...minMaxY,
      ...axisLabels,
      ...presentation,
      ...output,
    },
    build: buildScatter,
  },
  {
    name: 'create_time_series_chart',
    title: 'Time series chart',
    kind: 'Time series chart',
    description:
      'Draw values recorded over time (metrics, prices, readings) on a real time axis. Each series has its own timestamped samples, so intervals can be uneven and series need not share timestamps. Each series can be a line, area or bar. ' +
      'Use this instead of create_line_chart when you have timestamps rather than evenly spaced categories.',
    schema: {
      datasets: z
        .array(
          z.object({
            label: seriesLabel,
            points: z
              .array(
                z.object({
                  time: timeValue.describe(`When the sample was taken: ${TIME_HELP}`),
                  value: z.number().nullable().describe('The value, or null for a missing sample (breaks the line).'),
                })
              )
              .min(1)
              .max(20000)
              .describe('Samples in any order; they are sorted by time.'),
            type: z.enum(['line', 'area', 'bar']).default('line').describe('How this series is drawn.'),
            color: color.optional(),
            dashed: z.boolean().optional().describe('Lines only: draw dashed, e.g. for a forecast or threshold.'),
          })
        )
        .min(1)
        .max(24)
        .describe('One entry per series.'),
      start: timeValue.optional().describe('Start of the visible time range. Default: the first sample.'),
      end: timeValue.optional().describe('End of the visible time range. Default: the last sample.'),
      max_gap: z
        .string()
        .refine((text) => parseDuration(text) !== null, { message: 'Use a number and a unit, e.g. "90s", "15m", "2h" or "1d".' })
        .optional()
        .describe('Break a line where two neighbouring samples are further apart than this, e.g. "15m", so outages show as gaps. Units: ms, s, m, h, d, w.'),
      stacked: z.boolean().default(false).describe('Stack the area and bar series. Needs every series to have the same timestamps.'),
      smooth: z.boolean().default(false).describe('Curve the lines.'),
      stepped: z.boolean().default(false).describe('Draw steps: each value holds until the next sample.'),
      show_points: z.boolean().optional().describe('Draw a marker on every sample. Default: only when no series has more than 60.'),
      begin_at_zero: z.boolean().optional().describe('Start the value axis at zero. Default: yes when there are bars or areas.'),
      ...timeDisplay,
      ...minMaxY,
      ...axisLabels,
      ...valueFormat,
      ...presentation,
      ...output,
    },
    build: buildTimeSeries,
  },
  {
    name: 'render_chartjs_config',
    title: 'Render a Chart.js config',
    kind: 'Chart',
    description:
      'Render a complete Chart.js v4 configuration as-is, for anything the other tools do not cover. JSON only: callbacks and plugins cannot be passed. Datasets without colours get the built-in palette. ' +
      'Time scales ("type": "time" or "timeseries") work; values are ISO 8601 strings or milliseconds, shown in UTC unless the scale sets "adapters": {"date": {"timeZone": "Europe/Paris"}}. Format patterns use tokens such as "MMM d" and "HH:mm".',
    schema: {
      config: z
        .looseObject({
          type: z.enum(CHART_TYPES).describe('Chart.js chart type.'),
          data: z
            .looseObject({
              labels: z.array(z.unknown()).optional(),
              datasets: z.array(z.record(z.string(), z.unknown())).min(1).max(50),
            })
            .describe('Chart.js `data`: labels and datasets.'),
          options: z.record(z.string(), z.unknown()).optional().describe('Chart.js `options`.'),
        })
        .describe('A Chart.js configuration object: { type, data, options }.'),
      ...output,
    },
    build: buildRaw,
  },
  {
    name: 'create_surface_chart',
    title: 'Surface chart (3D)',
    kind: 'Surface chart',
    always3d: true,
    description:
      'Draw a 3D surface: a value for every combination of a column and a row (a grid), shown as height and colour. ' +
      'Suits a quantity that varies over two dimensions, e.g. latency by hour and weekday, or a function z = f(x, y).',
    schema: {
      columns: categoryLabels.describe('Labels across the width (the x axis), in order.'),
      rows: categoryLabels.describe('Labels into the depth (the z axis), in order.'),
      values: z
        .array(z.array(z.number().nullable()).max(500))
        .min(2)
        .max(500)
        .describe('The grid: one array per row, each with one number per column. values[row][column]. null leaves a hole.'),
      begin_at_zero: z.boolean().default(false).describe('Start the height axis at zero instead of the lowest value.'),
      y_min: z.number().optional().describe('Force the height axis to start here.'),
      y_max: z.number().optional().describe('Force the height axis to end here.'),
      x_axis_label: z.string().max(120).optional().describe('Title for the columns axis.'),
      y_axis_label: z.string().max(120).optional().describe('Title for the height (value) axis.'),
      z_axis_label: z.string().max(120).optional().describe('Title for the rows (depth) axis.'),
      rotation: threeD.rotation,
      elevation: threeD.elevation,
      perspective: threeD.perspective,
      ...valueFormat,
      title: presentation.title,
      subtitle: presentation.subtitle,
      ...output,
    },
    build3d: surface3d,
  },
];

// ---- threshold lines and bands ------------------------------------------------

const annotationsOption = {
  annotations: z
    .array(
      z.object({
        value: z.union([z.number(), z.string().max(40)]).optional().describe('Draw a line here. On the value axis a number; on the category or time axis a label or a time.'),
        from: z.union([z.number(), z.string().max(40)]).optional().describe('Start of a band (with "to").'),
        to: z.union([z.number(), z.string().max(40)]).optional().describe('End of a band.'),
        axis: z.enum(['value', 'category', 'x', 'y']).default('value').describe('"value": a horizontal threshold (on bar, line and time charts); "category": a vertical marker on the label or time axis; "x"/"y" for scatter and bubble.'),
        label: z.string().max(60).optional().describe('Text beside the line or in the band, e.g. "SLA 200 ms" or "Deploy".'),
        status: z.string().max(20).optional().describe('Colour by state: "warning", "critical", "good"... Otherwise neutral (lines) or the accent (bands).'),
        color: color.optional(),
        dashed: z.boolean().optional().describe('Lines only. Default true.'),
      })
    )
    .max(20)
    .optional()
    .describe('Threshold lines and shaded bands, e.g. a dashed "80% disk" line, a red zone above 90%, deploy markers on a time axis. In 3D, value-axis lines and bands are drawn on the back walls.'),
};
const ANNOTATED = ['create_area_chart', 'create_bar_chart', 'create_bubble_chart', 'create_line_chart', 'create_mixed_chart', 'create_scatter_chart', 'create_time_series_chart'];

for (const tool of TOOLS) {
  if (THREE_D_BUILDERS[tool.name]) {
    tool.build3d = THREE_D_BUILDERS[tool.name];
    tool.schema = { ...tool.schema, ...threeD };
  }
  if (ANNOTATED.includes(tool.name)) tool.schema = { ...tool.schema, ...annotationsOption };
}

TOOLS.push(
  ...moreTools({ color, seriesLabel, categoryLabels, seriesValues, axisLabels, valueFormat, presentation, output, threeD, timeValue, timeDisplay, TIME_HELP })
);

// ---- running a tool ---------------------------------------------------------

function titleOf(args, job) {
  if (args.title) return args.title;
  const text = job.config?.options?.plugins?.title?.text;
  if (typeof text === 'string') return text;
  if (Array.isArray(text)) return text.join(' ');
  return undefined;
}

// Value-axis annotations as 3D wall lines and bands.
function annotations3d(args, model, theme) {
  if (!args.annotations?.length || model.kind !== 'cartesian') return [];
  const out = [];
  for (const a of args.annotations) {
    if ((a.axis || 'value') !== 'value' && a.axis !== 'y') continue;
    const num = (v) => (typeof v === 'number' ? v : null);
    if (num(a.value) == null && (num(a.from) == null || num(a.to) == null)) continue;
    out.push({ axis: 'y', value: num(a.value), from: num(a.value) == null ? num(a.from) : null, to: num(a.value) == null ? num(a.to) : null, label: a.label || null, color: annotationColor(num(a.value) == null ? { ...a, from: a.from } : a, theme), dashed: a.dashed });
  }
  // Keep the lines inside the value axis.
  for (const a of out) {
    const vals = [a.value, a.from, a.to].filter((v) => v != null);
    if (Math.max(...vals) > model.y.max || Math.min(...vals) < model.y.min) {
      const lo = Math.min(model.y.min, ...vals);
      const hi = Math.max(model.y.max, ...vals);
      const axis = valueAxis(lo, hi, { prefix: args.value_prefix, suffix: args.value_suffix, title: model.y.title });
      model.y = axis;
    }
  }
  return out;
}

/**
 * Builds and renders one chart without saving it. Returns the body (Buffer
 * or string), what kind of chart it is, its title and notes.
 * embed: an HTML page meant to sit inside a dashboard frame.
 */
export function renderChart(tool, args, { embed = false } = {}) {
  const in3d = tool.always3d || (!!args.three_d && !!tool.build3d);
  const { format, width, height } = args;
  // An image has one fixed look; "auto" only means something to a page.
  const mode = args.theme;
  const fixed = mode === 'auto' ? STATIC_AUTO_THEME : mode;
  const theme = THEMES[fixed];
  // An HTML page carries the chart built in both themes so it can switch.
  const both = (build) => ({ light: build(THEMES.light), dark: build(THEMES.dark) });
  let notes;
  let title = args.title;
  let body;
  let kindOf = 'chart';
  if (in3d) {
    const build = (t) => {
      const built = tool.build3d(args, t);
      const ann = annotations3d(args, built.model, t);
      if (ann.length) built.model.annotations = ann;
      return built;
    };
    const built = build(theme);
    notes = built.notes;
    kindOf = '3d';
    if (format === 'html') {
      // Draw it once here so a problem is reported now, not as a blank page.
      renderScene(built.model, { format: 'png', width, height, scale: 1 });
      const models = both((t) => (t === theme ? built.model : build(t).model));
      body = renderHtml3d(models, { width, height, title, mode, embed });
    } else {
      body = renderScene(built.model, { format, width, height, scale: args.scale, title });
    }
  } else if (tool.buildFig) {
    const built = tool.buildFig(args, theme);
    notes = built.notes;
    kindOf = 'figure';
    if (format === 'html') {
      renderFigure(built.fig, { format: 'png', scale: 1 });
      const figs = both((t) => (t === theme ? built.fig : tool.buildFig(args, t).fig));
      body = renderHtmlFig(figs, { width, height, title, mode, embed });
    } else {
      body = renderFigure(built.fig, { format, scale: args.scale, title });
    }
  } else {
    const job = tool.build(args, theme);
    notes = job.notes;
    title = titleOf(args, job);
    if (format === 'html') {
      // Draw it once here so a broken config is reported now, not as a blank
      // page in someone's browser.
      renderImage(job, { format: 'png', width, height, scale: 1 });
      const jobs = both((t) => (t === theme ? job : tool.build(args, t)));
      body = renderHtml(
        { light: { config: jobs.light.config, meta: jobs.light.meta }, dark: { config: jobs.dark.config, meta: jobs.dark.meta } },
        { width, height, title, standalone: args.standalone, mode, embed }
      );
    } else {
      body = renderImage(job, { format, width, height, scale: args.scale, title });
    }
  }
  const kind = in3d && !tool.always3d ? `${tool.kind} (3D)` : tool.kind;
  return { body, kind, title, notes, in3d, kindOf };
}

async function produce(tool, args, context) {
  const { format, width, height } = args;
  const { body, kind, title, notes, in3d, kindOf } = renderChart(tool, args);
  const saved = await saveChart(body, { format, name: title || kind });
  return respond({ body, kind, notes, format, width, height, args, saved, context, in3d, chartjs: kindOf === 'chart' });
}

function respond({ body, kind, notes, format, width, height, args, saved, context, in3d, chartjs, hint }) {
  const url = `${context.baseUrl}/charts/${saved.file}`;
  const size =
    format === 'png' && args.scale !== 1
      ? `${width}x${height} px (${Math.round(width * args.scale)}x${Math.round(height * args.scale)} image at scale ${args.scale})`
      : `${width}x${height} px`;
  const lines = [
    `${kind} rendered as ${format.toUpperCase()}, ${size}.`,
    `URL: ${url}`,
    saved.encrypted ? `File: ${saved.path} (encrypted at rest; the URL serves it decrypted)` : `File: ${saved.path}`,
  ];
  if (format === 'html') lines.push(hint || (in3d ? 'Open the URL in a browser for the interactive chart; drag to turn it.' : 'Open the URL in a browser for the interactive chart.'));
  const content = [];

  if (args.inline) {
    if (format === 'png') {
      if (body.length <= MAX_INLINE_IMAGE) content.push({ type: 'image', data: body.toString('base64'), mimeType: 'image/png' });
      else lines.push('The image is too large to include here; use the URL.');
    } else if (format === 'html' && args.standalone && chartjs) {
      lines.push('Chart.js is embedded in this page, so it works offline. The markup is left out of this result because of its size.');
    } else {
      const text = typeof body === 'string' ? body : body.toString('utf8');
      if (text.length <= MAX_INLINE_TEXT) content.push({ type: 'text', text });
      else lines.push(`The ${format.toUpperCase()} is too large to include here (${Math.round(text.length / 1024)} KB); use the URL.`);
    }
  }
  for (const note of notes) lines.push(`Note: ${note}`);

  return { content: [{ type: 'text', text: lines.join('\n') }, ...content] };
}

// ---- dashboard -----------------------------------------------------------------

const PANEL_TOOLS = () => TOOLS.filter((t) => t.name !== 'create_dashboard' && t.name !== 'render_chartjs_config');

const dashboardTool = {
  name: 'create_dashboard',
  title: 'Dashboard / report',
  kind: 'Dashboard',
  description:
    'Combine several charts into one dashboard or report: a title, then panels laid out on a grid, each made by another tool of this server (for example create_stat_tiles across the top, then create_gauge_chart and create_time_series_chart side by side). ' +
    'PNG and SVG give one image to paste into a report; HTML gives one page where every panel stays interactive and one switch sets the theme for all of them. Panels take their usual arguments; their format, width, height and theme are set by the dashboard.',
  schema: {
    title: z.string().max(200).optional(),
    subtitle: z.string().max(300).optional(),
    columns: z.number().int().min(1).max(4).default(2).describe('Grid columns.'),
    panels: z
      .array(
        z.object({
          tool: z.string().describe('The tool that draws this panel, e.g. "create_bar_chart" or "create_stat_tiles".'),
          args: z.record(z.string(), z.unknown()).describe('That tool\'s arguments (format, width, height and theme are ignored).'),
          span: z.number().int().min(1).max(4).default(1).describe('How many columns the panel spans.'),
          height: z.number().int().min(120).max(1600).default(340).describe('Panel height in pixels.'),
        })
      )
      .min(1)
      .max(16),
    format: output.format,
    width: z.number().int().min(400).max(4000).default(1200).describe('Total width in CSS pixels.'),
    scale: output.scale,
    theme: output.theme,
    inline: output.inline,
  },
};

// In HTML each panel also has its action bar (data table, download, theme).
const ACTION_BAR = 46;

function panelLayout(args) {
  const bar = args.format === 'html' ? ACTION_BAR : 0;
  const gap = 16;
  const pad = 20;
  const cols = args.columns;
  const colW = (args.width - pad * 2 - gap * (cols - 1)) / cols;
  let headH = 0;
  if (args.title) headH += 30;
  if (args.subtitle) headH += 22;
  if (headH) headH += 8;
  const cells = [];
  let col = 0;
  let y = pad + headH;
  let rowH = 0;
  for (const p of args.panels) {
    const span = Math.min(p.span, cols);
    if (col + span > cols) {
      col = 0;
      y += rowH + gap;
      rowH = 0;
    }
    cells.push({ x: pad + col * (colW + gap), y, w: Math.round(span * colW + (span - 1) * gap), h: p.height });
    rowH = Math.max(rowH, p.height + bar);
    col += span;
  }
  return { cells, height: y + rowH + pad, pad, headH };
}

function escapeText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function produceDashboard(args, context) {
  const tools = PANEL_TOOLS();
  const notes = [];
  const fixed = args.theme === 'auto' ? STATIC_AUTO_THEME : args.theme;
  const theme = THEMES[fixed];
  const layout = panelLayout(args);
  const panelFormat = args.format === 'html' ? 'html' : args.format === 'svg' ? 'svg' : 'png';
  const panels = args.panels.map((p, i) => {
    const tool = tools.find((t) => t.name === p.tool);
    if (!tool) throw new ChartInputError(`panels[${i}].tool: "${p.tool}" is not a tool of this server. Use one of: ${tools.map((t) => t.name).join(', ')}.`);
    const cell = layout.cells[i];
    const raw = { ...p.args, format: panelFormat, width: cell.w, height: cell.h, theme: args.theme, scale: args.scale, inline: false, standalone: false };
    const parsed = z.object(tool.schema).safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ChartInputError(`panels[${i}] (${p.tool}): ${issue.path.join('.') || 'args'}: ${issue.message}`);
    }
    // In a dashboard the panel's own height is its cell; 3D and figure
    // panels are drawn at that size.
    const out = renderChart(tool, parsed.data, { embed: true });
    for (const n of out.notes) notes.push(`Panel ${i + 1} (${out.kind}): ${n}`);
    return { ...out, cell, tool };
  });
  let body;
  const total = { w: args.width, h: layout.height };
  if (args.format === 'png') {
    const ratio = args.scale;
    const canvas = createCanvas(Math.round(total.w * ratio), Math.round(total.h * ratio));
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    ctx.fillStyle = theme.page;
    ctx.fillRect(0, 0, total.w, total.h);
    drawDashboardHeader(ctx, args, theme, layout);
    for (const p of panels) {
      const img = await loadImage(p.body);
      roundedClip(ctx, p.cell, 10, () => ctx.drawImage(img, p.cell.x, p.cell.y, p.cell.w, p.cell.h));
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      roundRectPath(ctx, p.cell.x + 0.5, p.cell.y + 0.5, p.cell.w - 1, p.cell.h - 1, 10);
      ctx.stroke();
    }
    body = canvas.toBuffer('image/png');
  } else if (args.format === 'svg') {
    const parts = panels.map((p, i) => {
      let svg = p.body.toString('utf8');
      // Ids inside each panel are prefixed so panels cannot clash.
      svg = svg.replace(/\bid="([^"]+)"/g, `id="p${i}_$1"`).replace(/url\(#([^)]+)\)/g, `url(#p${i}_$1)`).replace(/href="#([^"]+)"/g, `href="#p${i}_$1"`);
      svg = svg.replace(/^<svg /, `<svg x="${p.cell.x}" y="${p.cell.y}" `);
      return `<rect x="${p.cell.x}" y="${p.cell.y}" width="${p.cell.w}" height="${p.cell.h}" rx="10" fill="${theme.surface}" stroke="${theme.grid}"/>${svg}`;
    });
    const head = [];
    let y = layout.pad;
    if (args.title) {
      head.push(`<text x="${layout.pad}" y="${y + 22}" font-family="${escapeText(serverFontFamily())}" font-size="20" font-weight="600" fill="${theme.text}">${escapeText(args.title)}</text>`);
      y += 30;
    }
    if (args.subtitle) head.push(`<text x="${layout.pad}" y="${y + 16}" font-family="${escapeText(serverFontFamily())}" font-size="14" fill="${theme.textSecondary}">${escapeText(args.subtitle)}</text>`);
    body = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${total.w}" height="${total.h}" viewBox="0 0 ${total.w} ${total.h}" role="img">${args.title ? `<title>${escapeText(args.title)}</title>` : ''}<rect width="100%" height="100%" fill="${theme.page}"/>${head.join('')}${parts.join('')}</svg>`,
      'utf8'
    );
  } else {
    body = renderDashboardHtml(args, layout, panels);
  }
  const saved = await saveChart(body, { format: args.format, name: args.title || 'Dashboard' });
  return respond({
    body,
    kind: `Dashboard with ${panels.length} panel${panels.length === 1 ? '' : 's'}`,
    notes,
    format: args.format,
    width: total.w,
    height: total.h,
    args,
    saved,
    context,
    in3d: false,
    chartjs: false,
    hint: 'Open the URL in a browser: every panel is interactive, and the theme switch applies to all of them.',
  });
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function roundedClip(ctx, cell, r, draw) {
  ctx.save();
  roundRectPath(ctx, cell.x, cell.y, cell.w, cell.h, r);
  ctx.clip();
  draw();
  ctx.restore();
}

function drawDashboardHeader(ctx, args, theme, layout) {
  const font = serverFontFamily();
  let y = layout.pad;
  ctx.textBaseline = 'alphabetic';
  if (args.title) {
    ctx.font = `600 20px ${font}`;
    ctx.fillStyle = theme.text;
    ctx.fillText(args.title, layout.pad, y + 22);
    y += 30;
  }
  if (args.subtitle) {
    ctx.font = `400 14px ${font}`;
    ctx.fillStyle = theme.textSecondary;
    ctx.fillText(args.subtitle, layout.pad, y + 16);
  }
}

// Each panel is its own chart page in a frame (srcdoc), so every chart keeps
// its interaction; the dashboard's switch sets every frame's theme.
function renderDashboardHtml(args, layout, panels) {
  const frames = panels
    .map(
      (p, i) =>
        `<iframe scrolling="no" name="panel${i}" title="${escapeText(p.title || p.kind)}" style="left:${p.cell.x}px;top:${p.cell.y}px;width:${p.cell.w}px;height:${p.cell.h + ACTION_BAR}px" srcdoc="${escapeText(p.body.toString())}"></iframe>`
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(args.title || 'Dashboard')}</title>
${themeHeadScript(args.theme)}
<style>
  ${themeCss()}
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page); color: var(--text); font: 14px/1.45 ${BROWSER_FONT}; }
  .board { position: relative; width: ${args.width}px; margin: 0 auto; min-height: ${layout.height}px; }
  header { position: absolute; left: ${layout.pad}px; top: ${layout.pad}px; right: ${layout.pad}px; display: flex; align-items: flex-start; }
  h1 { font-size: 20px; font-weight: 600; margin: 0; line-height: 30px; }
  p.sub { margin: 0; color: var(--text-secondary); font-size: 14px; }
  header .spacer { flex: 1; }
  iframe { position: absolute; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
  button { font: inherit; font-size: 13px; color: var(--text-secondary); background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; cursor: pointer; }
  button:hover { color: var(--text); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
</head>
<body>
<div class="board" id="board">
<header><div>${args.title ? `<h1>${escapeText(args.title)}</h1>` : ''}${args.subtitle ? `<p class="sub">${escapeText(args.subtitle)}</p>` : ''}</div><span class="spacer"></span>${themeButton}</header>
${frames}
</div>
<script>
(${scriptSafeDash(setupTheme.toString())})(${JSON.stringify(args.theme)}, function (name) {
  var frames = document.querySelectorAll('iframe');
  for (var i = 0; i < frames.length; i++) {
    try { frames[i].contentWindow.postMessage({ gmTheme: name }, '*'); } catch (e) {}
  }
});
// Frames grow to fit their page (the data table opens below the chart).
(function () {
  var frames = Array.prototype.slice.call(document.querySelectorAll('iframe'));
  var base = frames.map(function (f) { return { top: parseFloat(f.style.top), h: parseFloat(f.style.height) }; });
  window.addEventListener('message', function (e) {
    if (!e.data || typeof e.data.gmHeight !== 'number') return;
    var i = frames.findIndex(function (f) { return f.contentWindow === e.source; });
    if (i < 0) return;
    var h = Math.max(base[i].h, Math.min(4000, e.data.gmHeight + 4));
    var grow = h - parseFloat(frames[i].style.height);
    if (!grow) return;
    frames[i].style.height = h + 'px';
    // Panels below this one move down by the same amount.
    frames.forEach(function (f, j) {
      if (j !== i && parseFloat(f.style.top) > base[i].top + 1) f.style.top = parseFloat(f.style.top) + grow + 'px';
    });
    var bottom = 0;
    frames.forEach(function (f) { bottom = Math.max(bottom, parseFloat(f.style.top) + parseFloat(f.style.height)); });
    document.getElementById('board').style.minHeight = bottom + 20 + 'px';
  });
  // A new frame needs the current theme once it has loaded.
  frames.forEach(function (f) {
    f.addEventListener('load', function () {
      var name = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      try { f.contentWindow.postMessage({ gmTheme: name }, '*'); } catch (e) {}
    });
  });
})();
</script>
</body>
</html>
`;
}

function scriptSafeDash(source) {
  return source.replace(/<\/script/gi, '<\\/script');
}

/**
 * Creates an MCP server with every chart tool registered.
 * @param {{baseUrl: string, log?: (message: string) => void}} context baseUrl is where generated charts are served from.
 */
export function createChartServer(context) {
  const server = new McpServer(SERVER_INFO, {
    instructions:
      'Creates charts and diagrams. Pick the tool that matches the chart and pass the data: Chart.js charts (bar, line, area, pie, scatter, time series...), ' +
      'networks, Sankey, hierarchies (treemap, sunburst, trees), histograms and distributions, heatmaps and calendars, timelines, candlesticks, streamgraphs, ' +
      'meters, stat tiles, maps and globes, point clouds and vector fields, and dashboards that combine them. ' +
      'Every tool accepts format "png" (default, returned as an image), "svg" or "html" (interactive), and most can be drawn in 3D. ' +
      'Each result also gives a URL where the chart is served and the path of the saved file.',
  });

  const handle = async (tool, args) => {
    try {
      return tool === dashboardTool ? await produceDashboard(args, context) : await produce(tool, args, context);
    } catch (err) {
      if (err instanceof ChartInputError) {
        return { isError: true, content: [{ type: 'text', text: err.message }] };
      }
      context.log?.(`${tool.name} failed: ${err?.stack || err}`);
      return { isError: true, content: [{ type: 'text', text: `The chart could not be rendered: ${err?.message || err}` }] };
    }
  };
  for (const tool of TOOLS.concat(dashboardTool)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.schema,
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      (args) => handle(tool, args)
    );
  }
  return server;
}

export const TOOL_NAMES = TOOLS.map((tool) => tool.name).concat(dashboardTool.name);
