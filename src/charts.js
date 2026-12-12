// Turns the simple tool arguments into a Chart.js config (pure JSON) plus a
// small `meta` object that hydrate.js uses to attach formatting and plugins.
// Every builder returns { config, meta, notes }.

import { color as parseColor } from 'chart.js/helpers';
import { INK_ON_DARK_FILL, INK_ON_LIGHT_FILL, STATUS, STATUS_WORDS, THEMES } from './theme.js';
import { timeApi } from './time.js';

/** A problem with the caller's input; its message is safe to show them. */
export class ChartInputError extends Error {}

// ---- time ---------------------------------------------------------------------

export const TIME_UNITS = ['millisecond', 'second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];

// Unix timestamps below this are read as seconds, at or above it as
// milliseconds. (As milliseconds it would be March 1973.)
const SECONDS_LIMIT = 1e11;

export function toTimestamp(value, tz, where) {
  let t = null;
  if (typeof value === 'number') t = Math.abs(value) < SECONDS_LIMIT ? value * 1000 : value;
  else if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return toTimestamp(Number(value), tz, where);
  else t = timeApi.parse(value, tz);
  if (t === null || !Number.isFinite(t)) {
    throw new ChartInputError(
      `${where}: "${String(value).slice(0, 60)}" is not a date or time. Use ISO 8601, such as "2026-12-11", "2026-12-11 14:30" or "2026-12-11T14:30:00Z", or a Unix timestamp in seconds or milliseconds.`
    );
  }
  return Math.round(t);
}

const DURATION = /^(\d+(?:\.\d+)?)\s*(ms|s|m|min|h|d|w)$/i;
const DURATION_MS = { ms: 1, s: 1000, m: 60000, min: 60000, h: 3600000, d: 86400000, w: 604800000 };

export function parseDuration(text) {
  const m = DURATION.exec(String(text).trim());
  return m ? Number(m[1]) * DURATION_MS[m[2].toLowerCase()] : null;
}

// The tooltip and data table show each time at the precision the data has:
// "2026" for yearly data, "Dec 2026" for monthly, a date for daily, and the
// time of day (with its zone) otherwise.
// The same precision also sets the finest tick unit, so monthly data is never
// given weekly ticks.
export function timePrecision(times, tz) {
  const walls = times.map((t) => new Date(timeApi.toWall(t, tz)));
  const every = (test) => walls.every(test);
  const midnight = (d) => d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
  const zone = ` '${tz === 'UTC' ? 'UTC' : tz}'`;
  if (every((d) => midnight(d) && d.getUTCDate() === 1 && d.getUTCMonth() === 0)) return { format: 'yyyy', minUnit: 'year' };
  if (every((d) => midnight(d) && d.getUTCDate() === 1)) return { format: 'MMM yyyy', minUnit: 'month' };
  if (every(midnight)) return { format: 'EEE, MMM d, yyyy', minUnit: 'day' };
  if (every((d) => d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0)) return { format: `MMM d, yyyy, HH:mm${zone}`, minUnit: 'minute' };
  return { format: `MMM d, yyyy, HH:mm:ss${zone}`, minUnit: 'millisecond' };
}

function timeScale(theme, title, { tz, unit, tickFormat, times, min, max, offset }) {
  const precision = timePrecision(times, tz);
  const labelFormat = precision.format;
  const time = { tooltipFormat: labelFormat, minUnit: precision.minUnit };
  if (unit) time.unit = unit;
  if (tickFormat) time.displayFormats = Object.fromEntries(TIME_UNITS.map((u) => [u, tickFormat]));
  if (min !== undefined && max !== undefined && min >= max) {
    throw new ChartInputError('The start of the time range must be before its end.');
  }
  const scale = {
    type: 'time',
    adapters: { date: { timeZone: tz } },
    time,
    offset: !!offset,
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    grid: { display: false },
    border: { display: true, color: theme.axis },
    // Major ticks mark the larger unit (the day when ticks are hours, the
    // month when they are days) and are drawn in bold.
    ticks: {
      color: theme.textSecondary,
      padding: 6,
      maxRotation: 0,
      autoSkip: true,
      autoSkipPadding: 24,
      major: { enabled: true },
      // Bars sit on their own timestamps, so ticks go there too. This also
      // makes `offset` pad by half the spacing between bars, which keeps the
      // first and last bar whole.
      ...(offset ? { source: 'data' } : {}),
    },
    title: axisTitle(title, theme),
  };
  return { scale, meta: { adapter: { timeZone: tz }, tableFormat: labelFormat, customFormat: !!tickFormat } };
}

// For the category tools with `time_axis`: read the labels as times and put
// labels and every dataset in time order, so lines do not double back.
export function labelsAsTimes(args) {
  const times = args.labels.map((label, i) => toTimestamp(label, args.timezone, `labels[${i}]`));
  const order = times.map((_, i) => i).sort((a, b) => times[a] - times[b]);
  return {
    ...args,
    labels: order.map((i) => times[i]),
    datasets: args.datasets.map((ds) => ({ ...ds, data: order.map((i) => ds.data[i]) })),
  };
}

// The axis that carries the labels: categories, or a time axis when the
// caller asked for one (args must already have gone through labelsAsTimes).
function categoryOrTime(args, theme, title, axis, { extra = {}, offset = false } = {}) {
  if (!args.time_axis) return { scale: categoryScale(theme, title, extra), timeMeta: null };
  const { scale, meta } = timeScale(theme, title, {
    tz: args.timezone,
    unit: args.time_unit,
    tickFormat: args.time_format,
    times: args.labels,
    offset,
  });
  return { scale: { ...scale, ...extra }, timeMeta: { ...meta, axis } };
}

export const CHART_TYPES = ['bar', 'line', 'scatter', 'bubble', 'pie', 'doughnut', 'polarArea', 'radar'];

// Each shape with the radius at which it looks the same size as the others.
const POINT_SHAPES = [
  { style: 'circle', radius: 5 },
  { style: 'triangle', radius: 7 },
  { style: 'rect', radius: 5.5 },
  { style: 'rectRot', radius: 5.5 },
];

export function isCssColor(value) {
  return typeof value === 'string' && value.length <= 64 && parseColor(value).valid;
}

export function withAlpha(color, alpha) {
  return parseColor(color).alpha(alpha).rgbString();
}

// White text on a fill unless the fill is light enough to need near-black.
function inkOn(fill) {
  const { r, g, b } = parseColor(fill).rgb;
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return luminance > 0.4 ? INK_ON_LIGHT_FILL : INK_ON_DARK_FILL;
}

// Series colours come from the palette in fixed order. Past the eighth they
// repeat, which is worth telling the caller about once.
export function makePalette(theme, notes, what) {
  let warned = false;
  return (index, explicit) => {
    if (explicit) return explicit;
    if (index >= theme.series.length && !warned) {
      warned = true;
      notes.push(
        `More than ${theme.series.length} ${what}: the palette has ${theme.series.length} distinct colours, so they repeat from the next one on. ` +
          'Consider folding the smallest into "Other", or pass explicit colours.'
      );
    }
    return theme.series[index % theme.series.length];
  };
}

export function checkSeriesLengths(labels, datasets) {
  for (const ds of datasets) {
    if (ds.data.length !== labels.length) {
      throw new ChartInputError(
        `Dataset "${ds.label}" has ${ds.data.length} values but there are ${labels.length} labels. Each dataset needs one value per label (use null for a gap).`
      );
    }
  }
}

function axisTitle(text, theme) {
  return text ? { display: true, text, color: theme.textSecondary, font: { size: 12 } } : { display: false };
}

function categoryScale(theme, title, extra = {}) {
  return {
    grid: { display: false },
    border: { display: true, color: theme.axis },
    ticks: { color: theme.textSecondary, padding: 6 },
    title: axisTitle(title, theme),
    ...extra,
  };
}

function valueScale(theme, title, extra = {}) {
  return {
    grid: { color: theme.grid, drawTicks: false },
    border: { display: false },
    ticks: { color: theme.textSecondary, padding: 8 },
    title: axisTitle(title, theme),
    ...extra,
  };
}

function radialScale(theme, extra = {}) {
  return {
    beginAtZero: true,
    grid: { color: theme.grid },
    angleLines: { color: theme.grid },
    ticks: { color: theme.textSecondary, backdropColor: theme.surface, showLabelBackdrop: true, maxTicksLimit: 6 },
    pointLabels: { color: theme.textSecondary, font: { size: 12 } },
    ...extra,
  };
}

export function minMax(min, max) {
  const out = {};
  if (typeof min === 'number') out.min = min;
  if (typeof max === 'number') out.max = max;
  if (typeof min === 'number' && typeof max === 'number' && min >= max) {
    throw new ChartInputError(`Axis minimum (${min}) must be below the maximum (${max}).`);
  }
  return out;
}

// Chart.js draws a title on one line and clips what does not fit, so long
// headings are broken into lines here. Widths are estimated from the
// character count; `perChar` is the average glyph width at that font size.
export function wrapText(text, width, perChar) {
  const limit = Math.max(16, Math.floor((width - 44) / perChar));
  if (text.length <= limit) return text;
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (line && line.length + 1 + word.length > limit) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > 3) {
    lines.length = 3;
    lines[2] = `${lines[2].slice(0, limit - 3)}...`;
  }
  return lines;
}

export function resolveLegend(args, autoLegend) {
  const choice = args.legend || 'auto';
  return {
    position: choice === 'auto' || choice === 'none' ? autoLegend.position : choice,
    display: choice === 'none' ? false : choice === 'auto' ? autoLegend.display : true,
  };
}

// Title, subtitle, legend and tooltip styling shared by every chart.
function chrome(args, theme, autoLegend) {
  const { position, display } = resolveLegend(args, autoLegend);
  const side = position === 'left' || position === 'right';
  // A legend on top brings its own spacing, so the heading sits closer to it.
  const gapBelowHeading = display && position === 'top' ? 6 : 16;
  return {
    layout: { padding: { top: 20, right: 24, bottom: 16, left: 20 } },
    plugins: {
      title: args.title
        ? {
            display: true,
            text: wrapText(args.title, args.width, 8),
            align: 'start',
            color: theme.text,
            font: { size: 16, weight: 600 },
            padding: { top: 0, bottom: args.subtitle ? 4 : gapBelowHeading },
          }
        : { display: false },
      subtitle: args.subtitle
        ? {
            display: true,
            text: wrapText(args.subtitle, args.width, 6.6),
            align: 'start',
            color: theme.textSecondary,
            font: { size: 13, weight: 400 },
            padding: { top: 0, bottom: gapBelowHeading },
          }
        : { display: false },
      legend: {
        display,
        position,
        align: side ? 'center' : 'start',
        labels: {
          color: theme.textSecondary,
          usePointStyle: true,
          pointStyleWidth: 14,
          boxHeight: 9,
          padding: 14,
          font: { size: 12 },
        },
      },
      tooltip: {
        backgroundColor: theme.tooltipBg,
        titleColor: theme.tooltipText,
        bodyColor: theme.tooltipText,
        borderColor: theme.tooltipBorder,
        borderWidth: 1,
        padding: 10,
        cornerRadius: 6,
        boxPadding: 4,
        usePointStyle: true,
        boxWidth: 8,
        boxHeight: 8,
      },
    },
  };
}

function baseMeta(args, theme, kind) {
  return {
    kind,
    theme: theme.name,
    background: args.transparent ? null : theme.surface,
    format: { prefix: args.value_prefix || '', suffix: args.value_suffix || '' },
    legendGap: 8,
  };
}

function mergeDeep(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const current = target[key];
    if (isPlainObject(value) && isPlainObject(current)) mergeDeep(current, value);
    else target[key] = isPlainObject(value) ? mergeDeep({}, value) : value;
  }
  return target;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The colour of a threshold line or band: explicit, by status word, or neutral. */
export function annotationColor(a, theme) {
  if (a.color) return a.color;
  const role = a.status != null ? STATUS_WORDS[String(a.status).trim().toLowerCase()] : null;
  if (role) return STATUS[role];
  return a.from != null ? theme.series[0] : theme.textSecondary;
}

// Threshold lines and bands: values are resolved here (labels to indices,
// times to milliseconds) and the value axis is widened to show them.
function applyAnnotations(args, config, meta) {
  const list = args.annotations;
  if (!list || !list.length) return;
  const theme = THEMES[meta.theme];
  const valueId = (meta.valueAxes && meta.valueAxes[0] === 'x' && meta.valueAxes.length === 1) ? 'x' : 'y';
  const otherId = valueId === 'y' ? 'x' : 'y';
  const tz = args.timezone || 'UTC';
  const labels = config.data.labels || [];
  const out = [];
  list.forEach((a, i) => {
    const axis = a.axis || 'value';
    const scale = axis === 'value' ? valueId : axis === 'category' ? otherId : axis;
    const onValueScale = (meta.valueAxes || []).includes(scale);
    const where = `annotations[${i}]`;
    const conv = (v, field) => {
      if (v == null) return null;
      if (onValueScale) {
        if (typeof v !== 'number') throw new ChartInputError(`${where}.${field} must be a number on the value axis.`);
        return v;
      }
      if (meta.timeAxis) return toTimestamp(v, tz, `${where}.${field}`);
      if (typeof v === 'string') {
        const k = labels.indexOf(v);
        if (k < 0) throw new ChartInputError(`${where}.${field}: "${v}" is not one of the labels.`);
        return k;
      }
      return v;
    };
    const value = conv(a.value, 'value');
    const from = conv(a.from, 'from');
    const to = conv(a.to, 'to');
    if (value == null && (from == null || to == null)) throw new ChartInputError(`${where} needs "value" (a line) or "from" and "to" (a band).`);
    out.push({ scale, value, from: value == null ? from : null, to: value == null ? to : null, label: a.label || null, color: annotationColor(value == null ? { ...a, from } : a, theme), dashed: a.dashed });
    if (onValueScale) {
      const sc = (config.options.scales[scale] = config.options.scales[scale] || {});
      const vals = [value, from, to].filter((v) => v != null);
      sc.suggestedMin = Math.min(sc.suggestedMin ?? Infinity, ...vals);
      sc.suggestedMax = Math.max(sc.suggestedMax ?? -Infinity, ...vals);
    }
  });
  meta.annotations = out;
}

function finish(args, config, meta, notes) {
  applyAnnotations(args, config, meta);
  if (args.chartjs_options) mergeDeep(config.options, args.chartjs_options);
  return { config, meta, notes };
}

// ---- bar --------------------------------------------------------------------

// Bars are capped at 24px, which would leave grouped bars stranded far apart
// in a wide category. This narrows the group to fit its bars, so they sit
// side by side. It is worked out from the requested size, so it is an
// estimate once an HTML chart is resized.
function groupShare(args, groupedBars, horizontal, showValues) {
  if (groupedBars < 2) return 0.72;
  const plot = horizontal ? args.height - 120 : args.width - 110;
  const perCategory = plot / args.labels.length;
  // Value labels above vertical bars need the bars far enough apart that
  // neighbouring labels do not run together.
  let perBar = 28;
  if (showValues && !horizontal) {
    const longest = Math.max(
      ...args.datasets.flatMap((ds) =>
        ds.data.map((v) => (typeof v === 'number' ? (args.value_prefix || '').length + (args.value_suffix || '').length + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2 }).length + (v < 0 ? 1 : 0) : 0))
      )
    );
    perBar = Math.max(perBar, longest * 6.5 + 10);
  }
  return Math.min(0.8, Math.max(0.15, (groupedBars * perBar) / perCategory));
}

function barDataset(ds, color, theme, { stacked, showValues, share }) {
  return {
    type: 'bar',
    label: ds.label,
    data: ds.data,
    backgroundColor: color,
    // Rounded at the data end, square at the baseline.
    borderRadius: 4,
    // Stacked segments are separated by a gap in the surface colour, not by
    // an outline. The extra thickness makes up for the gap on the sides.
    ...(stacked
      ? { borderWidth: 2, borderColor: theme.surface, maxBarThickness: showValues ? 56 : 28 }
      : { borderWidth: 0, maxBarThickness: 24 }),
    categoryPercentage: share,
    barPercentage: 0.86,
  };
}

export function buildBar(args, theme) {
  const notes = [];
  checkSeriesLengths(args.labels, args.datasets);
  if (args.time_axis) args = labelsAsTimes(args);
  const pick = makePalette(theme, notes, 'series');
  const colors = args.datasets.map((ds, i) => pick(i, ds.color));
  const stacked = !!args.stacked && args.datasets.length > 1;
  const horizontal = !!args.horizontal;
  const showValues = !!args.show_values;
  const share = groupShare(args, stacked ? 1 : args.datasets.length, horizontal, showValues);

  const valueAxis = valueScale(theme, horizontal ? args.x_axis_label : args.y_axis_label, {
    beginAtZero: true,
    stacked,
    ...(showValues && !stacked ? { grace: '10%' } : {}),
  });
  const { scale: categoryAxis, timeMeta } = categoryOrTime(
    args,
    theme,
    horizontal ? args.y_axis_label : args.x_axis_label,
    horizontal ? 'y' : 'x',
    { extra: { stacked }, offset: true }
  );

  const config = {
    type: 'bar',
    data: {
      labels: args.labels,
      datasets: args.datasets.map((ds, i) => barDataset(ds, colors[i], theme, { stacked, showValues, share })),
    },
    options: {
      ...chrome(args, theme, { display: args.datasets.length > 1, position: 'top' }),
      indexAxis: horizontal ? 'y' : 'x',
      interaction: { mode: 'index', intersect: false, axis: horizontal ? 'y' : 'x' },
      scales: horizontal ? { x: valueAxis, y: categoryAxis } : { x: categoryAxis, y: valueAxis },
    },
  };

  const meta = {
    ...baseMeta(args, theme, 'bar'),
    tooltip: 'series',
    horizontal,
    valueAxes: [horizontal ? 'x' : 'y'],
    timeAxis: timeMeta,
    marks: { mode: 'series', colors, keys: colors.map(() => 'box') },
    valueLabels: showValues ? { mode: stacked ? 'inside' : 'outside', inks: colors.map(inkOn) } : null,
  };
  return finish(args, config, meta, notes);
}

// ---- line / area --------------------------------------------------------------

function lineDataset(ds, index, color, theme, opts) {
  const { area, stacked, smooth, stepped, showPoints } = opts;
  // Past the eight palette colours, a repeated hue is told apart by its dash.
  const dashed = ds.dashed ?? (index >= theme.series.length && !ds.color);
  // A dashed line is a reference (target, forecast): no markers on it.
  const markers = showPoints && !dashed;
  return {
    type: 'line',
    label: ds.label,
    data: ds.data,
    borderColor: color,
    // An area is a wash of the series colour, never a saturated block.
    backgroundColor: area ? withAlpha(color, stacked ? 0.3 : 0.12) : color,
    fill: area ? (stacked && index > 0 ? '-1' : 'origin') : false,
    borderWidth: 2,
    borderJoinStyle: 'round',
    borderCapStyle: dashed ? 'butt' : 'round',
    ...(dashed ? { borderDash: [6, 4] } : {}),
    ...(smooth ? { cubicInterpolationMode: 'monotone', tension: 0.4 } : { tension: 0 }),
    ...(stepped ? { stepped: true } : {}),
    // Markers carry a ring in the surface colour so they stay legible where
    // lines cross.
    pointRadius: markers ? 4 : 0,
    pointBorderWidth: markers ? 2 : 0,
    pointBackgroundColor: color,
    pointBorderColor: theme.surface,
    pointHoverRadius: 6,
    pointHoverBorderWidth: 2,
    pointHoverBackgroundColor: color,
    pointHoverBorderColor: theme.surface,
    pointHitRadius: 12,
    spanGaps: false,
  };
}

export function buildLine(args, theme, { area = false } = {}) {
  const notes = [];
  checkSeriesLengths(args.labels, args.datasets);
  if (args.time_axis) args = labelsAsTimes(args);
  const pick = makePalette(theme, notes, 'series');
  const colors = args.datasets.map((ds, i) => pick(i, ds.color));
  const stacked = area && !!args.stacked && args.datasets.length > 1;
  const showPoints = args.show_points ?? args.labels.length <= 24;
  const { scale: xAxis, timeMeta } = categoryOrTime(args, theme, args.x_axis_label, 'x');

  const config = {
    type: 'line',
    data: {
      labels: args.labels,
      datasets: args.datasets.map((ds, i) =>
        lineDataset(ds, i, colors[i], theme, { area, stacked, smooth: args.smooth, stepped: args.stepped, showPoints })
      ),
    },
    options: {
      ...chrome(args, theme, { display: args.datasets.length > 1, position: 'top' }),
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: xAxis,
        y: valueScale(theme, args.y_axis_label, {
          // A filled area has to start at zero for its height to mean anything.
          beginAtZero: args.begin_at_zero ?? area,
          stacked,
          ...minMax(args.y_min, args.y_max),
        }),
      },
    },
  };

  const meta = {
    ...baseMeta(args, theme, area ? 'area' : 'line'),
    tooltip: 'series',
    valueAxes: ['y'],
    timeAxis: timeMeta,
    crosshair: true,
    marks: { mode: 'series', colors, keys: colors.map(() => (area ? 'box' : 'line')) },
  };
  return finish(args, config, meta, notes);
}

// ---- time series --------------------------------------------------------------

export function buildTimeSeries(args, theme) {
  const notes = [];
  const tz = args.timezone;
  const pick = makePalette(theme, notes, 'series');
  const colors = args.datasets.map((ds, i) => pick(i, ds.color));
  const types = args.datasets.map((ds) => ds.type || 'line');

  // Each series in time order, so its line never doubles back.
  const series = args.datasets.map((ds, di) =>
    ds.points
      .map((p, i) => ({ x: toTimestamp(p.time, tz, `datasets[${di}].points[${i}].time`), y: p.value }))
      .sort((a, b) => a.x - b.x)
  );
  const aligned = series.every((pts) => pts.length === series[0].length && pts.every((p, i) => p.x === series[0][i].x));

  let stacked = !!args.stacked && args.datasets.length > 1;
  if (stacked && !aligned) {
    notes.push('Stacking needs every series to have the same timestamps, and these differ, so the series are drawn unstacked.');
    stacked = false;
  }
  const hasBars = types.includes('bar');
  const showPoints = args.show_points ?? Math.max(...series.map((s) => s.length)) <= 60;
  const maxGap = args.max_gap ? parseDuration(args.max_gap) : null;
  const start = args.start !== undefined ? toTimestamp(args.start, tz, 'start') : undefined;
  const end = args.end !== undefined ? toTimestamp(args.end, tz, 'end') : undefined;

  const datasets = args.datasets.map((ds, i) => {
    const data = series[i];
    if (types[i] === 'bar') {
      return { ...barDataset({ ...ds, data }, colors[i], theme, { stacked, showValues: false, share: 0.8 }), order: 2, stack: 'bars' };
    }
    const area = types[i] === 'area';
    const line = lineDataset({ ...ds, data }, i, colors[i], theme, {
      area,
      stacked: stacked && area,
      smooth: args.smooth,
      stepped: args.stepped,
      showPoints,
    });
    return {
      ...line,
      // Stacked areas fill down to the area below them; everything else has
      // its own stack so lines are never added together.
      ...(stacked && area ? { fill: 'stack', stack: 'areas' } : { stack: `line-${i}` }),
      // Sorted data lets Chart.js skip its own sorting pass.
      normalized: true,
      ...(maxGap ? { spanGaps: maxGap } : {}),
      order: 1,
    };
  });

  const { scale: xAxis, meta: timeMeta } = timeScale(theme, args.x_axis_label, {
    tz,
    unit: args.time_unit,
    tickFormat: args.time_format,
    times: series.flat().map((p) => p.x),
    min: start,
    max: end,
    offset: hasBars,
  });

  const config = {
    type: 'line',
    data: { datasets },
    options: {
      ...chrome(args, theme, { display: args.datasets.length > 1, position: 'top' }),
      // With shared timestamps the tooltip lists every series at that moment;
      // otherwise it shows the sample nearest the pointer.
      interaction: aligned ? { mode: 'index', intersect: false } : { mode: 'nearest', axis: 'x', intersect: false },
      scales: {
        x: { ...xAxis, stacked: stacked && hasBars },
        y: valueScale(theme, args.y_axis_label, {
          beginAtZero: args.begin_at_zero ?? (hasBars || types.includes('area')),
          stacked,
          ...minMax(args.y_min, args.y_max),
        }),
      },
    },
  };

  const meta = {
    ...baseMeta(args, theme, 'timeSeries'),
    tooltip: 'series',
    valueAxes: ['y'],
    timeAxis: { ...timeMeta, axis: 'x' },
    crosshair: !hasBars,
    marks: { mode: 'series', colors, keys: types.map((t) => (t === 'line' ? 'line' : 'box')) },
  };
  return finish(args, config, meta, notes);
}

// ---- pie / doughnut ---------------------------------------------------------

export function checkSlices(args, what) {
  if (args.labels.length !== args.values.length) {
    throw new ChartInputError(
      `${args.labels.length} labels but ${args.values.length} values. A ${what} chart needs exactly one value per label.`
    );
  }
  if (args.colors && args.colors.length !== args.labels.length) {
    throw new ChartInputError(`${args.colors.length} colours but ${args.labels.length} labels. Give one colour per label, or omit "colors".`);
  }
  if (args.values.some((v) => v < 0)) {
    throw new ChartInputError(`A ${what} chart cannot show negative values. Use a bar chart instead.`);
  }
  if (!args.values.some((v) => v > 0)) {
    throw new ChartInputError(`Every value is zero, so there is nothing to draw.`);
  }
}

export function sliceLegend(args) {
  // Beside a wide plot, below a tall one.
  return { display: true, position: args.width >= args.height * 1.25 ? 'right' : 'bottom' };
}

// The smallest share that can carry its percentage on the slice, worked out
// from roughly how big the pie will be drawn. Slices below it have the figure
// beside their name in the legend instead, so no value is lost on a small
// chart. Returns a share above 1 when nothing fits (a thin doughnut ring).
function smallestLabelledShare(args, doughnut) {
  const legend = resolveLegend(args, sliceLegend(args));
  const side = legend.display && (legend.position === 'left' || legend.position === 'right');
  const longestName = Math.max(...args.labels.map((label) => label.length));
  const plotWidth = args.width - 44 - (side ? 80 + longestName * 6.6 : 0);
  const plotHeight =
    args.height - 36 - (args.title ? 36 : 0) - (args.subtitle ? 24 : 0) - (legend.display && !side ? 40 : 0);
  // Deliberately on the small side: guessing too large would drop labels.
  const radius = (Math.min(plotWidth, plotHeight) / 2 - 6) * 0.9;
  if (radius <= 0 || (doughnut && radius * 0.38 < 36)) return 2;
  const labelRadius = doughnut ? radius * 0.81 : radius * 0.66;
  return Math.max(0.05, 36 / (2 * Math.PI * labelRadius));
}

export function buildPie(args, theme) {
  const notes = [];
  checkSlices(args, 'pie');
  const pick = makePalette(theme, notes, 'slices');
  const colors = args.values.map((_, i) => pick(i, args.colors?.[i]));
  const doughnut = args.variant === 'doughnut';
  const showValues = args.show_values !== false;

  const config = {
    type: doughnut ? 'doughnut' : 'pie',
    data: {
      labels: args.labels,
      datasets: [
        {
          label: 'Value',
          data: args.values,
          backgroundColor: colors,
          // Slices are separated by a gap in the surface colour.
          borderColor: theme.surface,
          hoverBorderColor: theme.surface,
          borderWidth: 2,
          hoverOffset: 6,
        },
      ],
    },
    options: {
      ...chrome(args, theme, sliceLegend(args)),
      ...(doughnut ? { cutout: '62%' } : {}),
    },
  };

  const meta = {
    ...baseMeta(args, theme, doughnut ? 'doughnut' : 'pie'),
    tooltip: 'share',
    // A slice too small for its own label has the share beside its name.
    marks: { mode: 'slices', colors, legendValue: showValues ? 'share' : null },
    valueLabels: showValues ? { mode: 'slice', minShare: smallestLabelledShare(args, doughnut), inks: colors.map(inkOn) } : null,
  };
  return finish(args, config, meta, notes);
}

// ---- polar area -------------------------------------------------------------

export function buildPolarArea(args, theme) {
  const notes = [];
  checkSlices(args, 'polar area');
  const pick = makePalette(theme, notes, 'segments');
  const colors = args.values.map((_, i) => pick(i, args.colors?.[i]));

  const config = {
    type: 'polarArea',
    data: {
      labels: args.labels,
      datasets: [
        {
          label: 'Value',
          data: args.values,
          backgroundColor: colors.map((c) => withAlpha(c, 0.85)),
          borderColor: theme.surface,
          hoverBorderColor: theme.surface,
          borderWidth: 2,
        },
      ],
    },
    options: {
      ...chrome(args, theme, sliceLegend(args)),
      // Ring labels would sit on top of the first segment's edge, so the rings
      // are left bare and each value is printed beside its name in the legend.
      scales: { r: radialScale(theme, { ticks: { display: false } }) },
    },
  };

  const meta = {
    ...baseMeta(args, theme, 'polarArea'),
    tooltip: 'polar',
    marks: { mode: 'slices', colors, legendValue: 'value' },
  };
  return finish(args, config, meta, notes);
}

// ---- radar ------------------------------------------------------------------

export function buildRadar(args, theme) {
  const notes = [];
  checkSeriesLengths(args.labels, args.datasets);
  const pick = makePalette(theme, notes, 'series');
  const colors = args.datasets.map((ds, i) => pick(i, ds.color));
  const fill = args.fill !== false;

  const config = {
    type: 'radar',
    data: {
      labels: args.labels,
      datasets: args.datasets.map((ds, i) => ({
        label: ds.label,
        data: ds.data,
        borderColor: colors[i],
        backgroundColor: withAlpha(colors[i], fill ? 0.12 : 0),
        fill,
        borderWidth: 2,
        borderJoinStyle: 'round',
        pointRadius: 4,
        pointBorderWidth: 2,
        pointBackgroundColor: colors[i],
        pointBorderColor: theme.surface,
        pointHoverRadius: 6,
        pointHoverBorderWidth: 2,
        pointHoverBackgroundColor: colors[i],
        pointHoverBorderColor: theme.surface,
        pointHitRadius: 12,
      })),
    },
    options: {
      ...chrome(args, theme, { display: args.datasets.length > 1, position: 'top' }),
      scales: { r: radialScale(theme, { beginAtZero: args.min === undefined, ...minMax(args.min, args.max) }) },
    },
  };

  const meta = {
    ...baseMeta(args, theme, 'radar'),
    tooltip: 'radial',
    valueAxes: ['r'],
    marks: { mode: 'series', colors, keys: colors.map(() => 'line') },
  };
  return finish(args, config, meta, notes);
}

// ---- scatter / bubble -------------------------------------------------------

function pointScales(args, theme, extra = {}) {
  return {
    x: valueScale(theme, args.x_axis_label, { type: 'linear', position: 'bottom', ...minMax(args.x_min, args.x_max), ...extra }),
    y: valueScale(theme, args.y_axis_label, { ...minMax(args.y_min, args.y_max), ...extra }),
  };
}

// Point names are printed when there are few enough to stay readable.
function pointLabels(args) {
  const named = args.datasets.reduce((count, ds) => count + ds.points.filter((p) => p.label).length, 0);
  return named > 0 && (args.show_labels ?? named <= 30) ? { mode: 'point' } : null;
}

function seriesCountNote(count, notes) {
  if (count > 3) {
    notes.push(
      `${count} series on one scatter plot: any two colours can end up side by side, and they are only reliably distinguishable up to three. Consider fewer series or separate charts.`
    );
  }
}

export function buildScatter(args, theme) {
  const notes = [];
  const pick = makePalette(theme, notes, 'series');
  const colors = args.datasets.map((ds, i) => pick(i, ds.color));
  seriesCountNote(args.datasets.length, notes);

  const config = {
    type: 'scatter',
    data: {
      datasets: args.datasets.map((ds, i) => ({
        label: ds.label,
        data: ds.points.map((p) => ({ x: p.x, y: p.y, ...(p.label ? { label: p.label } : {}) })),
        backgroundColor: colors[i],
        pointBackgroundColor: colors[i],
        pointBorderColor: theme.surface,
        pointBorderWidth: 1.5,
        pointHoverBackgroundColor: colors[i],
        pointHoverBorderColor: theme.surface,
        pointHoverBorderWidth: 2,
        // Shape repeats the identity that colour carries.
        pointStyle: POINT_SHAPES[i % POINT_SHAPES.length].style,
        pointRadius: POINT_SHAPES[i % POINT_SHAPES.length].radius,
        pointHoverRadius: POINT_SHAPES[i % POINT_SHAPES.length].radius + 2,
        pointHitRadius: 12,
      })),
    },
    options: {
      ...chrome(args, theme, { display: args.datasets.length > 1, position: 'top' }),
      // The pointer only has to be closest to a dot, not on it.
      interaction: { mode: 'nearest', intersect: false },
      scales: pointScales(args, theme),
    },
  };

  const meta = {
    ...baseMeta(args, theme, 'scatter'),
    tooltip: 'point',
    valueAxes: ['x', 'y'],
    marks: { mode: 'series', colors, keys: colors.map(() => 'point') },
    valueLabels: pointLabels(args),
  };
  return finish(args, config, meta, notes);
}

export function buildBubble(args, theme) {
  const notes = [];
  const pick = makePalette(theme, notes, 'series');
  const colors = args.datasets.map((ds, i) => pick(i, ds.color));
  seriesCountNote(args.datasets.length, notes);

  const sizes = args.datasets.flatMap((ds) => ds.points.map((p) => p.size));
  if (sizes.some((s) => s < 0)) throw new ChartInputError('Bubble sizes must be zero or positive.');
  const largest = Math.max(...sizes, 0);
  if (!(largest > 0)) throw new ChartInputError('At least one bubble needs a size above zero.');
  const maxRadius = args.max_radius ?? 28;
  // Area, not radius, is proportional to the value.
  const radius = (size) => Math.max(3, maxRadius * Math.sqrt(size / largest));

  const config = {
    type: 'bubble',
    data: {
      datasets: args.datasets.map((ds, i) => ({
        label: ds.label,
        data: ds.points.map((p) => ({
          x: p.x,
          y: p.y,
          r: Math.round(radius(p.size) * 10) / 10,
          size: p.size,
          ...(p.label ? { label: p.label } : {}),
        })),
        backgroundColor: withAlpha(colors[i], 0.72),
        hoverBackgroundColor: colors[i],
        borderColor: theme.surface,
        hoverBorderColor: theme.surface,
        borderWidth: 2,
        hoverBorderWidth: 2,
      })),
    },
    options: {
      ...chrome(args, theme, { display: args.datasets.length > 1, position: 'top' }),
      interaction: { mode: 'nearest', intersect: false },
      // `offset` insets the plot by half a tick at each end, which keeps
      // bubbles at the extremes clear of the axis labels.
      scales: pointScales(args, theme, { offset: true }),
    },
  };

  const meta = {
    ...baseMeta(args, theme, 'bubble'),
    tooltip: 'point',
    sizeLabel: args.size_label || 'size',
    valueAxes: ['x', 'y'],
    marks: { mode: 'series', colors, keys: colors.map(() => 'point') },
    valueLabels: pointLabels(args),
  };
  return finish(args, config, meta, notes);
}

// ---- mixed ------------------------------------------------------------------

export function buildMixed(args, theme) {
  const notes = [];
  checkSeriesLengths(args.labels, args.datasets);
  if (args.time_axis) args = labelsAsTimes(args);
  const pick = makePalette(theme, notes, 'series');
  const colors = args.datasets.map((ds, i) => pick(i, ds.color));
  const barCount = args.datasets.filter((ds) => ds.type === 'bar').length;
  const stacked = !!args.stacked && barCount > 1;
  const showValues = !!args.show_values;
  const showPoints = args.labels.length <= 24;
  const share = groupShare({ ...args, datasets: args.datasets.filter((ds) => ds.type === 'bar') }, stacked ? 1 : barCount, false, showValues);

  const datasets = args.datasets.map((ds, i) => {
    if (ds.type === 'bar') {
      // Lower `order` draws later, so lines sit over the bars.
      return { ...barDataset(ds, colors[i], theme, { stacked, showValues, share }), order: 2, ...(stacked ? { stack: 'bars' } : {}) };
    }
    const line = lineDataset(ds, i, colors[i], theme, {
      area: ds.type === 'area',
      stacked: false,
      smooth: args.smooth,
      stepped: false,
      showPoints,
    });
    // Its own stack, so a stacked value axis never piles lines on each other.
    return { ...line, order: 1, stack: `line-${i}` };
  });

  const { scale: xAxis, timeMeta } = categoryOrTime(args, theme, args.x_axis_label, 'x', { extra: { stacked }, offset: barCount > 0 });

  const config = {
    type: 'bar',
    data: { labels: args.labels, datasets },
    options: {
      ...chrome(args, theme, { display: args.datasets.length > 1, position: 'top' }),
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: xAxis,
        y: valueScale(theme, args.y_axis_label, {
          beginAtZero: true,
          stacked,
          ...(showValues && !stacked ? { grace: '10%' } : {}),
        }),
      },
    },
  };

  const meta = {
    ...baseMeta(args, theme, 'mixed'),
    tooltip: 'series',
    valueAxes: ['y'],
    timeAxis: timeMeta,
    crosshair: barCount === 0,
    marks: { mode: 'series', colors, keys: args.datasets.map((ds) => (ds.type === 'line' ? 'line' : 'box')) },
    valueLabels: showValues ? { mode: stacked ? 'inside' : 'outside', inks: colors.map(inkOn) } : null,
  };
  return finish(args, config, meta, notes);
}

// ---- raw Chart.js config ----------------------------------------------------

const SLICE_TYPES = new Set(['pie', 'doughnut', 'polarArea']);

// Fill in palette colours for datasets that specify none, so a bare config
// still matches the other tools' output.
function applyDefaultColors(config, theme, notes) {
  const pickSeries = makePalette(theme, notes, 'series');
  const pickSlice = makePalette(theme, notes, 'slices');
  config.data.datasets.forEach((ds, i) => {
    if (!isPlainObject(ds)) throw new ChartInputError(`config.data.datasets[${i}] must be an object.`);
    if (ds.backgroundColor !== undefined || ds.borderColor !== undefined) return;
    const type = ds.type || config.type;
    if (SLICE_TYPES.has(type)) {
      const count = Array.isArray(ds.data) ? ds.data.length : 0;
      ds.backgroundColor = Array.from({ length: count }, (_, k) => pickSlice(k));
      ds.borderColor = theme.surface;
      ds.borderWidth = ds.borderWidth ?? 2;
      return;
    }
    const color = pickSeries(i);
    if (type === 'line' || type === 'radar') {
      ds.borderColor = color;
      ds.backgroundColor = ds.fill || type === 'radar' ? withAlpha(color, 0.12) : color;
      ds.pointBackgroundColor = ds.pointBackgroundColor ?? color;
      ds.borderWidth = ds.borderWidth ?? 2;
    } else if (type === 'bubble') {
      ds.backgroundColor = withAlpha(color, 0.72);
      ds.borderColor = theme.surface;
    } else {
      ds.backgroundColor = color;
    }
  });
}

export function buildRaw(args, theme) {
  const notes = [];
  const config = structuredClone(args.config);
  if (typeof config.type !== 'string' || !CHART_TYPES.includes(config.type)) {
    throw new ChartInputError(`config.type must be one of: ${CHART_TYPES.join(', ')}. For an area chart use type "line" with "fill": true on the dataset.`);
  }
  // A time scale needs a time zone for the adapter; default it to UTC.
  for (const scale of Object.values(isPlainObject(config.options?.scales) ? config.options.scales : {})) {
    if (isPlainObject(scale) && (scale.type === 'time' || scale.type === 'timeseries')) {
      scale.adapters = isPlainObject(scale.adapters) ? scale.adapters : {};
      scale.adapters.date = { timeZone: 'UTC', ...(isPlainObject(scale.adapters.date) ? scale.adapters.date : {}) };
    }
  }
  if (!isPlainObject(config.data) || !Array.isArray(config.data.datasets) || config.data.datasets.length === 0) {
    throw new ChartInputError('config.data.datasets must be a non-empty array.');
  }
  delete config.plugins; // plugin objects cannot arrive as JSON
  applyDefaultColors(config, theme, notes);

  config.options = isPlainObject(config.options) ? config.options : {};
  config.options.layout = config.options.layout ?? { padding: { top: 20, right: 24, bottom: 16, left: 20 } };

  const meta = {
    kind: config.type,
    theme: theme.name,
    background: args.transparent ? null : theme.surface,
    format: { prefix: '', suffix: '' },
  };
  return { config, meta, notes };
}
