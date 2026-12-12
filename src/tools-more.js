// The tools for the newer chart types: networks, flows, hierarchies,
// distributions, grids, time and status, maps and fields. They take the
// shared parameter groups from tools.js so every tool reads the same way.

import { z } from 'zod';
import { buildBar } from './charts.js';
import { adjacencyMatrix, arcDiagram, chordDiagram, circularGraph, forceGraph, sankey } from './fig-network.js';
import { circlePack, icicle, sunburst, treeDiagram, treemap } from './fig-hierarchy.js';
import { calendarHeatmap, distribution, heatmap, histogramArgs, histogramStyle } from './fig-stats.js';
import { candlestick, streamgraph, timeline } from './fig-time.js';
import { meters, statTiles } from './fig-status.js';
import { mapFigure } from './fig-map.js';
import { vectorField } from './fig-vector.js';
import { calendar3d, globe3d, heatmap3d, hierarchy3d, histogram3d, network3d, pointCloud, vector3d } from './figures3d.js';

export function moreTools(s) {
  const { color, seriesLabel, categoryLabels, axisLabels, valueFormat, output, threeD, timeValue, timeDisplay, TIME_HELP } = s;
  // Figures have no Chart.js options to merge.
  const presentation = { title: s.presentation.title, subtitle: s.presentation.subtitle, legend: s.presentation.legend };
  const id = z.union([z.string().max(120), z.number()]);
  const label = z.string().max(160);
  const statusWord = z
    .string()
    .max(40)
    .describe('State, e.g. "up", "ok", "degraded", "warning", "down", "critical". Drawn in the status colours (good / warning / serious / critical) with a label.');
  const colorScale = {
    diverging: z.boolean().optional().describe('Colour on a two-sided (blue / red) scale around `center`. Default: yes when values have both signs.'),
    center: z.number().optional().describe('Diverging midpoint, e.g. 0 or a target. Setting it turns the diverging scale on.'),
    color_min: z.number().optional().describe('Value at the light end of the colour scale. Default: the smallest value.'),
    color_max: z.number().optional().describe('Value at the dark end of the colour scale. Default: the largest value.'),
  };
  const showLabels = z.enum(['auto', 'all', 'none']).default('auto').describe('Names on the marks. "auto" names as many as fit without overlapping, largest first.');

  // ---- networks ---------------------------------------------------------------------
  const NETWORK_LAYOUTS = { force: forceGraph, circular: circularGraph, arc: arcDiagram, chord: chordDiagram, matrix: adjacencyMatrix };

  const tools = [
    {
      name: 'create_network_graph',
      title: 'Network graph',
      kind: 'Network graph',
      description:
        'Draw nodes and the connections between them: service dependencies, who-talks-to-whom, link graphs, social networks. ' +
        'Layouts: "force" (force-directed; in HTML nodes can be dragged and the layout settles around them), "circular", "arc" (nodes on a line, links as arcs), ' +
        '"chord" (flows between a few nodes as ribbons) and "matrix" (adjacency matrix, best for dense graphs). three_d draws the force layout in 3D (turnable) or the matrix as 3D bars.',
      schema: {
        nodes: z
          .array(
            z.object({
              id,
              label: label.optional().describe('Display name. Default: the id.'),
              group: z.string().max(80).optional().describe('Category; nodes are coloured by group and the legend can hide a group.'),
              size: z.number().optional().describe('A value per node (e.g. traffic); sets the node size when node_size_by is "value".'),
              color: color.optional(),
            })
          )
          .max(3000)
          .optional()
          .describe('The nodes. Optional: nodes named only in edges are added automatically.'),
        edges: z
          .array(
            z.object({
              source: id.describe('Id of the start node.'),
              target: id.describe('Id of the end node.'),
              weight: z.number().min(0).optional().describe('Strength of the connection (line width, chord/matrix size). Default 1.'),
              label: z.string().max(80).optional(),
            })
          )
          .max(10000)
          .default([])
          .describe('The connections.'),
        layout: z.enum(['force', 'circular', 'arc', 'chord', 'matrix']).default('force'),
        directed: z.boolean().default(false).describe('Edges have a direction (drawn with arrows; chord and matrix keep each direction separate).'),
        node_size_by: z.enum(['value', 'degree', 'none']).optional().describe('What sets node size: "value" (each node\'s size), "degree" (number of connections) or "none". Default: value when given, else degree.'),
        show_labels: showLabels,
        order: z.enum(['auto', 'input']).default('auto').describe('Node order for circular, arc, chord and matrix: "auto" groups and sorts by connection strength; "input" keeps the given order.'),
        size_label: z.string().max(40).optional().describe('What node size measures, for tooltips.'),
        weight_label: z.string().max(40).optional().describe('What edge weight measures, e.g. "calls/s".'),
        ...presentation,
        ...output,
        ...threeD,
      },
      buildFig: (args, theme) => NETWORK_LAYOUTS[args.layout || 'force'](args, theme),
      build3d: network3d,
    },
    {
      name: 'create_sankey_chart',
      title: 'Sankey diagram',
      kind: 'Sankey diagram',
      description:
        'Draw flows between stages as bands whose width is the amount: energy sources to uses, traffic from referrers through pages to outcomes, budget from sources to spending. Flows must not loop back.',
      schema: {
        links: z
          .array(z.object({ source: id, target: id, value: z.number().min(0) }))
          .min(1)
          .max(5000)
          .describe('One entry per flow: from source to target, with its amount.'),
        nodes: z
          .array(z.object({ id, label: label.optional(), group: z.string().max(80).optional(), color: color.optional() }))
          .max(1000)
          .optional()
          .describe('Optional names, groups or colours for nodes. Nodes named in links need not be listed.'),
        show_values: z.boolean().default(true).describe('Print each node\'s total beside its name.'),
        ...valueFormat,
        ...presentation,
        ...output,
      },
      buildFig: sankey,
    },

    // ---- hierarchies --------------------------------------------------------------------
    {
      name: 'create_hierarchy_chart',
      title: 'Hierarchy chart (treemap, sunburst, tree...)',
      kind: 'Hierarchy chart',
      description:
        'Draw nested data: disk usage by folder, budget by department and team, an org chart, a taxonomy. ' +
        'Layouts: "treemap" (nested rectangles sized by value), "sunburst" (rings), "icicle" (stacked columns), "pack" (nested circles), ' +
        '"tree" and "dendrogram" (node-link, left to right) and "radial_tree". Give "data" (nested) or "items" (flat, with parent ids). ' +
        'three_d draws a treemap as blocks or a tree as a cone tree.',
      schema: {
        data: z
          .looseObject({
            name: z.string().max(160),
            value: z.number().optional(),
            children: z.array(z.unknown()).optional(),
          })
          .optional()
          .describe('The root node: {name, value?, metric?, color?, children: [same shape...]}. Leaves need a value (default 1); parents sum their children.'),
        items: z
          .array(
            z.object({
              id,
              parent: id.nullable().optional().describe('The parent\'s id; leave out (or null) for the root.'),
              name: label.optional(),
              value: z.number().min(0).optional(),
              metric: z.number().optional().describe('A second value per item (e.g. change %); colours the chart on a scale instead of by branch.'),
              color: color.optional(),
            })
          )
          .max(10000)
          .optional()
          .describe('The hierarchy as a flat list. Several roots get a common root named root_name.'),
        layout: z.enum(['treemap', 'sunburst', 'icicle', 'pack', 'tree', 'dendrogram', 'radial_tree']).default('treemap'),
        max_depth: z.number().int().min(1).max(30).optional().describe('Show this many levels below the root. Default: 3 for treemap, 4 sunburst/pack, 6 icicle, all for trees.'),
        root_name: z.string().max(80).optional(),
        value_label: z.string().max(40).optional().describe('What the values measure, for tooltips, e.g. "size".'),
        metric_label: z.string().max(40).optional().describe('What `metric` measures, e.g. "change %".'),
        size_by_value: z.boolean().optional().describe('Trees: size node circles by value. Default true.'),
        ...colorScale,
        ...valueFormat,
        ...presentation,
        ...output,
        ...threeD,
      },
      buildFig: (args, theme) => {
        const layout = args.layout || 'treemap';
        if (layout === 'treemap') return treemap(args, theme);
        if (layout === 'sunburst') return sunburst(args, theme);
        if (layout === 'icicle') return icicle(args, theme);
        if (layout === 'pack') return circlePack(args, theme);
        return treeDiagram(args, theme);
      },
      build3d: hierarchy3d,
    },

    // ---- distributions --------------------------------------------------------------------
    {
      name: 'create_histogram',
      title: 'Histogram',
      kind: 'Histogram',
      description:
        'Count raw values into bins to show how they are distributed (response times, order sizes, ages). Pass the raw values; bins are chosen automatically (Freedman-Diaconis) unless given. Up to six series are compared side by side.',
      schema: {
        datasets: z
          .array(z.object({ label: seriesLabel, values: z.array(z.number()).min(1).max(200000), color: color.optional() }))
          .min(1)
          .max(6)
          .describe('One entry per group of raw values.'),
        bins: z.number().int().min(1).max(400).optional().describe('Approximate number of bins (rounded to a nice width).'),
        bin_width: z.number().positive().optional().describe('Exact bin width. Overrides bins.'),
        range_min: z.number().optional().describe('Start of the first bin. Default: the smallest value.'),
        range_max: z.number().optional().describe('End of the last bin. Default: the largest value.'),
        normalize: z.enum(['count', 'percent']).default('count').describe('"percent" shows each bin as a share of its series, so series of different sizes compare.'),
        cumulative: z.boolean().default(false).describe('Running totals (the share at or below each bin).'),
        ...axisLabels,
        ...valueFormat,
        ...s.presentation,
        ...output,
        ...threeD,
      },
      build: (args, theme) => {
        const { barArgs, notes } = histogramArgs(args);
        const built = histogramStyle(buildBar(barArgs, theme), theme, args.datasets.length);
        built.notes.unshift(...notes);
        return built;
      },
      build3d: histogram3d,
    },
    {
      name: 'create_distribution_chart',
      title: 'Distribution chart (box, violin, strip, density)',
      kind: 'Distribution chart',
      description:
        'Compare how values are spread in several groups (response time per server, scores per class). Pass raw values per group. ' +
        'Styles: "box" (median, quartiles, whiskers, outliers), "violin" (shape of the distribution), "strip" (every value as a dot), "box_points" (box over the dots), "density" (overlaid smooth curves). Summary statistics are in the tooltip and the table.',
      schema: {
        datasets: z
          .array(z.object({ label: seriesLabel, values: z.array(z.number()).min(1).max(100000), color: color.optional() }))
          .min(1)
          .max(40)
          .describe('One entry per group.'),
        style: z.enum(['box', 'violin', 'strip', 'box_points', 'density']).default('box'),
        horizontal: z.boolean().default(false).describe('Groups down the side, values across. Suits long group names.'),
        begin_at_zero: z.boolean().default(false),
        y_min: z.number().optional().describe('Force the value axis to start here.'),
        y_max: z.number().optional().describe('Force the value axis to end here.'),
        ...axisLabels,
        ...valueFormat,
        ...presentation,
        ...output,
      },
      buildFig: distribution,
    },
    {
      name: 'create_heatmap',
      title: 'Heatmap',
      kind: 'Heatmap',
      description:
        'Colour a grid of values: rows by columns, e.g. load per server per hour, traffic by weekday and hour, correlation matrices. One blue scale for magnitude, or blue/red around a midpoint for change. three_d draws the grid as bars.',
      schema: {
        columns: categoryLabels.describe('Labels across the top (x), in order.'),
        rows: categoryLabels.describe('Labels down the side (y), in order.'),
        values: z.array(z.array(z.number().nullable()).max(500)).min(1).max(500).describe('values[row][column]; null for no data.'),
        show_values: z.boolean().optional().describe('Print each value in its cell. Default: when cells are big enough.'),
        square: z.boolean().default(false).describe('Make cells square.'),
        value_label: z.string().max(40).optional().describe('What the values measure, for the colour key and tooltips.'),
        ...colorScale,
        ...axisLabels,
        ...valueFormat,
        ...presentation,
        ...output,
        ...threeD,
      },
      buildFig: heatmap,
      build3d: heatmap3d,
    },
    {
      name: 'create_calendar_heatmap',
      title: 'Calendar heatmap',
      kind: 'Calendar heatmap',
      description:
        'Show a value per day on a calendar (weeks across, weekdays down), like a contribution graph: deploys, incidents, sales or activity per day over up to five years. Days with several entries are summed. three_d draws one year as bars.',
      schema: {
        days: z
          .array(z.object({ date: timeValue.describe(`The day: ${TIME_HELP}`), value: z.number().nullable() }))
          .min(1)
          .max(4000),
        week_start: z.enum(['monday', 'sunday']).default('monday'),
        range: z.enum(['year', 'data']).default('year').describe('"year" shows whole calendar years; "data" only the span of the data.'),
        value_label: z.string().max(40).optional(),
        timezone: timeDisplay.timezone,
        ...colorScale,
        ...valueFormat,
        ...presentation,
        ...output,
        ...threeD,
      },
      buildFig: calendarHeatmap,
      build3d: calendar3d,
    },

    // ---- time and state -------------------------------------------------------------------
    {
      name: 'create_timeline_chart',
      title: 'Timeline / Gantt / status history',
      kind: 'Timeline',
      description:
        'Draw intervals on a time axis in lanes: uptime and incident history per server (give "status": up / degraded / down ...), project plans and Gantt charts (give "group"), job runs, maintenance windows, on-call rotas. An item without an end is a milestone. ' +
        'Back-to-back segments with the same status merge; a summary table gives the share of time "good" per lane.',
      schema: {
        items: z
          .array(
            z.object({
              lane: z.string().max(120).describe('The row this item sits in, e.g. a server or a workstream.'),
              start: timeValue.describe(`When it starts: ${TIME_HELP}`),
              end: timeValue.optional().describe('When it ends. Leave out for a milestone.'),
              label: z.string().max(120).optional().describe('Text on the bar (when it fits) and in the tooltip.'),
              status: statusWord.optional(),
              group: z.string().max(80).optional().describe('Category for colour when there is no status, e.g. a team or phase.'),
              color: color.optional(),
            })
          )
          .min(1)
          .max(5000),
        lanes: z.array(z.string().max(120)).max(200).optional().describe('Lane order. Default: order of first appearance.'),
        start: timeValue.optional().describe('Start of the visible range. Default: the earliest item.'),
        end: timeValue.optional().describe('End of the visible range. Default: the latest item.'),
        now: z.union([z.boolean(), timeValue]).optional().describe('Mark "now" with a line: true for the current time, or a time.'),
        merge: z.boolean().default(true).describe('Merge back-to-back segments of the same status in a lane.'),
        x_axis_label: axisLabels.x_axis_label,
        timezone: timeDisplay.timezone,
        time_format: timeDisplay.time_format,
        ...presentation,
        ...output,
      },
      buildFig: timeline,
    },
    {
      name: 'create_candlestick_chart',
      title: 'Candlestick (OHLC) chart',
      kind: 'Candlestick chart',
      description:
        'Draw open / high / low / close per period as candles, with optional volume bars and moving averages: prices, exchange rates, or any metric summarised per period (e.g. min/max/first/last latency per hour). Up candles are hollow, down candles filled.',
      schema: {
        points: z
          .array(z.object({ time: timeValue.describe(TIME_HELP), open: z.number(), high: z.number(), low: z.number(), close: z.number(), volume: z.number().min(0).optional() }))
          .min(2)
          .max(5000),
        moving_averages: z.array(z.number().int().min(2).max(500)).max(3).optional().describe('Periods for moving-average lines of the close, e.g. [20, 50].'),
        y_min: z.number().optional(),
        y_max: z.number().optional(),
        ...axisLabels,
        timezone: timeDisplay.timezone,
        time_format: timeDisplay.time_format,
        ...valueFormat,
        ...presentation,
        ...output,
      },
      buildFig: candlestick,
    },
    {
      name: 'create_streamgraph',
      title: 'Streamgraph',
      kind: 'Streamgraph',
      description:
        'Stack several series over time as flowing streams around a centre line, to show how the mix changes (traffic by source, plays by genre, topics over time). Thickness is the value. offset "expand" shows shares of 100%; "zero" is a plain stacked area with an axis.',
      schema: {
        labels: categoryLabels.describe('Points along the time axis, in order.'),
        datasets: z
          .array(z.object({ label: seriesLabel, data: z.array(z.number().nullable()).max(500), color: color.optional() }))
          .min(1)
          .max(24),
        time_axis: z.boolean().default(false).describe(`Labels are times: ${TIME_HELP}`),
        offset: z.enum(['wiggle', 'silhouette', 'expand', 'zero']).default('wiggle').describe('wiggle: a smooth stream; silhouette: centred; expand: shares of 100%; zero: stacked from a baseline.'),
        timezone: timeDisplay.timezone,
        time_format: timeDisplay.time_format,
        ...axisLabels,
        ...valueFormat,
        ...presentation,
        ...output,
      },
      buildFig: streamgraph,
    },

    // ---- monitoring --------------------------------------------------------------------------
    {
      name: 'create_gauge_chart',
      title: 'Meters and gauges',
      kind: 'Gauge chart',
      description:
        'Show readings against their limits: disk, memory or CPU per server, quota use, SLA budgets. Each item is a meter filled to its value; with warning/critical thresholds the fill turns to the status colour and gains a labelled badge. Style "bar" (rows of meters, best for many items) or "dial".',
      schema: {
        items: z
          .array(
            z.object({
              label: z.string().max(120),
              value: z.number(),
              min: z.number().optional().describe('Default 0.'),
              max: z.number().optional().describe('Default 100.'),
              warning: z.number().optional().describe('Threshold for the warning state.'),
              critical: z.number().optional().describe('Threshold for the critical state.'),
              higher_is_better: z.boolean().optional().describe('Thresholds are crossed going down (e.g. free space, battery).'),
              status: statusWord.optional().describe('Set the state directly instead of with thresholds.'),
              prefix: z.string().max(8).optional(),
              suffix: z.string().max(12).optional(),
            })
          )
          .min(1)
          .max(60),
        style: z.enum(['bar', 'dial']).default('bar'),
        sort: z.enum(['input', 'value']).default('input').describe('"value" puts the fullest first.'),
        ...valueFormat,
        title: presentation.title,
        subtitle: presentation.subtitle,
        ...output,
      },
      buildFig: meters,
    },
    {
      name: 'create_stat_tiles',
      title: 'Stat tiles (KPIs)',
      kind: 'Stat tiles',
      description:
        'Headline numbers as tiles: a label, the value (auto-shortened, e.g. 1.3M), an optional change with an arrow coloured by whether up is good, a status, a caption and a sparkline. Use for KPI rows and report summaries.',
      schema: {
        tiles: z
          .array(
            z.object({
              label: z.string().max(80),
              value: z.union([z.number(), z.string().max(40)]),
              prefix: z.string().max(8).optional(),
              suffix: z.string().max(12).optional(),
              delta: z.number().optional().describe('Change vs a previous period (a percentage unless delta_format is "value").'),
              delta_format: z.enum(['percent', 'value']).optional(),
              delta_label: z.string().max(40).optional().describe('What the change compares with, e.g. "vs last week".'),
              good_when: z.enum(['up', 'down', 'neither']).optional().describe('Whether a rise is good (green) or bad (red). Default up.'),
              status: statusWord.optional(),
              caption: z.string().max(120).optional().describe('A short line under the value (when there is no change).'),
              sparkline: z.array(z.number()).max(200).optional().describe('Recent values, oldest first, drawn as a small trend line.'),
            })
          )
          .min(1)
          .max(24),
        columns: z.number().int().min(1).max(8).optional().describe('Tiles per row. Default: as many as fit at 170px each.'),
        ...valueFormat,
        title: presentation.title,
        subtitle: presentation.subtitle,
        ...output,
        height: output.height.default(260),
      },
      buildFig: statTiles,
    },

    // ---- geography and fields ------------------------------------------------------------------
    {
      name: 'create_map',
      title: 'Map',
      kind: 'Map',
      description:
        'Draw a world or regional map with countries coloured by value or category (choropleth), markers at latitude/longitude (sized by value, coloured by group or status) and links between places as great circles. ' +
        'Countries are matched by English name, ISO alpha-2 code or ISO numeric code. The view fits the data unless focus is set. three_d draws a turnable globe.',
      schema: {
        regions: z
          .array(z.object({ name: z.string().max(80).describe('Country name or ISO code.'), value: z.number().optional(), category: z.string().max(80).optional() }))
          .max(300)
          .optional(),
        markers: z
          .array(
            z.object({
              lat: z.number(),
              lon: z.number(),
              label: z.string().max(120).optional(),
              id: z.string().max(80).optional().describe('For links to refer to; default the label.'),
              value: z.number().optional().describe('Sets the marker size (area).'),
              group: z.string().max(80).optional(),
              status: statusWord.optional(),
              color: color.optional(),
            })
          )
          .max(3000)
          .optional(),
        links: z
          .array(
            z.object({
              from: z.union([z.string().max(120), z.object({ lat: z.number(), lon: z.number(), label: z.string().max(120).optional() })]).describe('A marker label / id, or {lat, lon}.'),
              to: z.union([z.string().max(120), z.object({ lat: z.number(), lon: z.number(), label: z.string().max(120).optional() })]),
              value: z.number().min(0).optional().describe('Sets the line width.'),
              label: z.string().max(120).optional(),
            })
          )
          .max(2000)
          .optional(),
        focus: z.union([z.enum(['auto', 'world']), z.array(z.string().max(80)).max(50)]).default('auto').describe('"auto" fits the data, "world" shows everything, or a list of countries to frame.'),
        projection: z.enum(['auto', 'equal_earth', 'mercator']).default('auto').describe('auto: Equal Earth for the world, Mercator for regions.'),
        show_antarctica: z.boolean().optional(),
        show_labels: showLabels,
        value_label: z.string().max(40).optional().describe('What region values measure.'),
        size_label: z.string().max(40).optional().describe('What marker values measure.'),
        ...colorScale,
        ...valueFormat,
        ...presentation,
        ...output,
        three_d: threeD.three_d.describe('Draw a globe that can be turned by dragging (HTML).'),
        rotation: threeD.rotation.describe('Globe only: the longitude facing the viewer, negated (default: centred on the data).'),
        elevation: z.number().min(-80).max(80).optional().describe('Globe only: the latitude facing the viewer.'),
      },
      buildFig: mapFigure,
      build3d: globe3d,
    },
    {
      name: 'create_point_cloud',
      title: 'Point cloud (3D)',
      kind: 'Point cloud',
      always3d: true,
      description:
        'Plot many x/y/z points as small dots in a turnable 3D box: embeddings and clusters, sensor positions, measurements in three variables. Colour by group (up to three read reliably) or by a value on a colour scale. Up to 20,000 points.',
      schema: {
        points: z
          .array(z.object({ x: z.number(), y: z.number(), z: z.number(), value: z.number().optional(), group: z.string().max(80).optional(), label: z.string().max(120).optional() }))
          .min(1)
          .max(20000),
        point_size: z.number().min(0.5).max(10).optional().describe('Dot radius in pixels. Default 2.4.'),
        value_label: z.string().max(40).optional(),
        ...axisLabels,
        z_axis_label: threeD.z_axis_label,
        rotation: threeD.rotation,
        elevation: threeD.elevation,
        perspective: threeD.perspective,
        ...colorScale,
        ...presentation,
        ...output,
      },
      build3d: pointCloud,
    },
    {
      name: 'create_vector_field',
      title: 'Vector field',
      kind: 'Vector field',
      description:
        'Draw an arrow at each point showing a direction and strength: wind or current maps, gradients, flow fields, forces. Length and colour show magnitude. Give dz (and z) with three_d for a 3D field.',
      schema: {
        vectors: z
          .array(z.object({ x: z.number(), y: z.number(), z: z.number().optional(), dx: z.number(), dy: z.number(), dz: z.number().optional() }))
          .min(1)
          .max(5000),
        arrow_scale: z.number().min(0.05).max(20).optional().describe('Multiply arrow lengths. Default: the longest arrow spans the typical point spacing.'),
        magnitude_label: z.string().max(40).optional(),
        equal_axes: z.boolean().default(true).describe('Same scale on x and y, so directions are true.'),
        ...axisLabels,
        ...presentation,
        ...output,
        ...threeD,
      },
      buildFig: vectorField,
      build3d: vector3d,
    },
  ];
  return tools;
}
