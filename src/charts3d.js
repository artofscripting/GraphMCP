// Builds 3D scene models from the same tool arguments the 2D charts take.
// A model is plain JSON: render3d.js draws it in Node and in the browser.
// Every builder returns { model, notes }.

import { color as parseColor } from 'chart.js/helpers';
import {
  ChartInputError,
  checkSeriesLengths,
  checkSlices,
  labelsAsTimes,
  makePalette,
  parseDuration,
  resolveLegend,
  sliceLegend,
  timePrecision,
  toTimestamp,
  wrapText,
} from './charts.js';
import { timeApi } from './time.js';

// Sequential ramp for surfaces: one hue, light to dark.
const SURFACE_RAMP = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];

const hex = (c) => parseColor(c).hexString().slice(0, 7);

// ---- numbers ----------------------------------------------------------------

export function niceNum(range, round) {
  const exp = Math.floor(Math.log10(range));
  const f = range / 10 ** exp;
  const nf = round ? (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) : f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10;
  return nf * 10 ** exp;
}

function decimalsFor(step) {
  for (let p = 0; p <= 6; p++) if (Math.abs(step * 10 ** p - Math.round(step * 10 ** p)) < 1e-6) return p;
  return 6;
}

export function formatValue(v, prefix = '', suffix = '') {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '';
  return (v < 0 ? '−' : '') + prefix + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2 }) + suffix;
}

// Ticks in full below 10,000 and compact (10K, 2.5M) on an axis that reaches it.
function tickLabel(v, step, reach, prefix, suffix) {
  const sign = v < 0 ? '−' : '';
  const abs = Math.abs(v);
  if (reach >= 10000) {
    if (v === 0) return prefix + '0' + suffix;
    const [div, unit] = reach >= 1e12 ? [1e12, 'T'] : reach >= 1e9 ? [1e9, 'B'] : reach >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
    const places = Math.min(decimalsFor(step / div), 2);
    return sign + prefix + (abs / div).toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places }) + unit + suffix;
  }
  const places = decimalsFor(step);
  return sign + prefix + abs.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places }) + suffix;
}

/** A value axis covering lo..hi with round ticks. */
export function valueAxis(lo, hi, { zero = false, min, max, prefix = '', suffix = '', count = 5, title } = {}) {
  if (zero) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  if (typeof min === 'number') lo = min;
  if (typeof max === 'number') hi = max;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.1 || 1;
    lo -= zero && lo >= 0 ? 0 : pad;
    hi += pad;
  }
  const step = niceNum(niceNum(hi - lo, false) / count, true);
  const niceLo = typeof min === 'number' ? min : Math.floor(lo / step + 1e-9) * step;
  const niceHi = typeof max === 'number' ? max : Math.ceil(hi / step - 1e-9) * step;
  const reach = Math.max(Math.abs(niceLo), Math.abs(niceHi));
  const ticks = [];
  for (let v = Math.ceil(niceLo / step - 1e-9) * step; v <= niceHi + step * 1e-9; v += step) {
    const value = Number(v.toFixed(10));
    ticks.push({ value, label: tickLabel(value, step, reach, prefix, suffix) });
  }
  return { type: 'linear', min: niceLo, max: niceHi, ticks, title: title || '' };
}

// ---- time -------------------------------------------------------------------

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const TIME_STEPS = [
  [SEC, 'HH:mm:ss'], [5 * SEC, 'HH:mm:ss'], [15 * SEC, 'HH:mm:ss'], [30 * SEC, 'HH:mm:ss'],
  [MIN, 'HH:mm'], [5 * MIN, 'HH:mm'], [15 * MIN, 'HH:mm'], [30 * MIN, 'HH:mm'],
  [HOUR, 'HH:mm'], [3 * HOUR, 'HH:mm'], [6 * HOUR, 'HH:mm'], [12 * HOUR, 'MMM d HH:mm'],
  [DAY, 'MMM d'], [2 * DAY, 'MMM d'], [7 * DAY, 'MMM d'],
  ['1M', 'MMM yyyy'], ['3M', 'MMM yyyy'], ['6M', 'MMM yyyy'], ['1Y', 'yyyy'], ['5Y', 'yyyy'], ['10Y', 'yyyy'],
];

export function timeAxis(times, tz, { min, max, title, format, count = 6 }) {
  const lo = min ?? Math.min(...times);
  const hi = max ?? Math.max(...times);
  const span = Math.max(hi - lo, 1);
  const size = (s) => (typeof s === 'number' ? s : { '1M': 30, '3M': 91, '6M': 182, '1Y': 365, '5Y': 1826, '10Y': 3652 }[s] * DAY);
  const [step, stepFormat] = TIME_STEPS.find(([s]) => span / size(s) <= count) || TIME_STEPS[TIME_STEPS.length - 1];
  const pattern = format || stepFormat;
  const ticks = [];
  if (typeof step === 'number') {
    // Align to the step on the wall clock, so 6-hour ticks fall on 00, 06, 12, 18.
    let w = Math.ceil(timeApi.toWall(lo, tz) / step) * step;
    for (let guard = 0; guard < 200; guard++, w += step) {
      const t = timeApi.fromWall(w, tz);
      if (t > hi) break;
      if (t >= lo) ticks.push({ value: t, label: timeApi.format(t, pattern, tz) });
    }
  } else {
    const months = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '5Y': 60, '10Y': 120 }[step];
    const d = new Date(timeApi.toWall(lo, tz));
    let y = d.getUTCFullYear();
    let m = Math.ceil((d.getUTCMonth() + (d.getUTCDate() > 1 || d.getUTCHours() > 0 ? 1 : 0)) / months) * months;
    for (let guard = 0; guard < 200; guard++, m += months) {
      const t = timeApi.fromWall(Date.UTC(y, m, 1), tz);
      if (t > hi) break;
      if (t >= lo) ticks.push({ value: t, label: timeApi.format(t, pattern, tz) });
    }
  }
  return { type: 'time', min: lo, max: hi, ticks, title: title || '' };
}

// ---- shared model parts -----------------------------------------------------

export function baseModel(args, theme, kind, view) {
  return {
    kind,
    title: args.title ? [].concat(wrapText(args.title, args.width, 8)) : [],
    subtitle: args.subtitle ? [].concat(wrapText(args.subtitle, args.width, 6.6)) : [],
    theme: {
      surface: theme.surface,
      text: theme.text,
      textSecondary: theme.textSecondary,
      grid: theme.grid,
      axis: theme.axis,
      wall: theme.page,
      floor: mixHex(theme.page, theme.grid, 0.45),
    },
    background: args.transparent ? null : theme.surface,
    format: { prefix: args.value_prefix || '', suffix: args.value_suffix || '' },
    view: {
      yaw: args.rotation ?? view.yaw,
      pitch: args.elevation ?? view.pitch,
      perspective: args.perspective ?? 0.35,
    },
  };
}

function mixHex(a, b, t) {
  const x = parseColor(a).rgb;
  const y = parseColor(b).rgb;
  const c = (k) => Math.round(x[k] + (y[k] - x[k]) * t);
  return parseColor(`rgb(${c('r')}, ${c('g')}, ${c('b')})`).hexString().slice(0, 7);
}

export function seriesLegend(args, items, autoDisplay, position = "top") {
  const legend = resolveLegend(args, { display: autoDisplay, position });
  return { position: legend.display ? legend.position : 'none', items };
}

function colorsFor(theme, notes, list, what) {
  const pick = makePalette(theme, notes, what);
  return list.map((item, i) => hex(pick(i, item.color)));
}

function rowAxis(names, title, separateRows) {
  return separateRows ? { type: 'category', labels: names, title: title || '' } : { type: 'none', labels: [''], title: '' };
}

// When series stand in rows one behind another, a tall series in front hides
// the rest. Rows are ordered by average value, largest at the back. Returns
// each series' row index.
function rowOrder(valueLists) {
  const mean = (list) => {
    const nums = list.filter((v) => typeof v === 'number');
    return nums.length ? nums.reduce((a, b) => a + Math.abs(b), 0) / nums.length : 0;
  };
  const order = valueLists.map((list, i) => ({ i, m: mean(list) })).sort((a, b) => a.m - b.m || a.i - b.i);
  const row = [];
  order.forEach((o, r) => (row[o.i] = r));
  return row;
}

function namesByRow(names, rows) {
  const out = [];
  rows.forEach((r, i) => (out[r] = names[i]));
  return out;
}

// Each series row gets enough depth that rows behind stay visible.
function boxFor(rows, trueDepth) {
  if (trueDepth) return { w: 1.5, h: 1, d: 1.2 };
  return { w: 1.6, h: 1, d: rows > 1 ? Math.min(1.5, 0.15 + 0.32 * rows) : 0.3 };
}

const CARTESIAN_VIEW = { yaw: -22, pitch: 20 };

// x axis for the label-based tools: categories, or time with `time_axis`.
function labelAxis(args) {
  if (!args.time_axis) return { axis: { type: 'category', labels: args.labels, title: args.x_axis_label || '' }, xl: (i) => args.labels[i] };
  const precision = timePrecision(args.labels, args.timezone);
  const axis = timeAxis(args.labels, args.timezone, { title: args.x_axis_label, format: args.time_format });
  const spacing = args.labels.slice(1).reduce((m, t, i) => Math.min(m, t - args.labels[i]), Infinity);
  axis.band = Number.isFinite(spacing) ? spacing / (axis.max - axis.min || 1) : 0.1;
  // Give bars at the ends room for their width.
  const pad = Number.isFinite(spacing) ? spacing / 2 : (axis.max - axis.min) * 0.05 || DAY;
  axis.min -= pad;
  axis.max += pad;
  axis.band = (Number.isFinite(spacing) ? spacing : pad * 2) / (axis.max - axis.min);
  return { axis, xl: (t) => timeApi.format(t, precision.format, args.timezone) };
}

function seriesTable(args, xLabel, labels, datasets, fmt) {
  return {
    header: [args.time_axis ? 'Time' : ''].concat(datasets.map((d) => d.label)),
    rows: labels.map((label, i) => [xLabel(i)].concat(datasets.map((d) => fmt(d.data[i])))),
  };
}

// ---- category charts: bar, line, area, mixed ----------------------------------

function categoryModel(args, theme, marks, { stackBars = false, stackAreas = false }) {
  const notes = [];
  checkSeriesLengths(args.labels, args.datasets);
  if (args.time_axis) args = labelsAsTimes(args);
  if (args.horizontal) notes.push('Horizontal bars are not available in 3D; the bars are drawn upright.');
  if (args.show_values && !stackBars && !stackAreas && args.datasets.length > 1) {
    notes.push('In 3D, values are printed on bars only when all bars stand in one row (one series, or stacked); here rows behind would hide them. They are in the tooltips and the data table.');
  }
  const colors = colorsFor(theme, notes, args.datasets, 'series');
  const { axis: xAxis, xl } = labelAxis(args);
  const xValue = (i) => (args.time_axis ? args.labels[i] : i);
  const stacked = stackBars || stackAreas;
  const separateRows = !stacked && args.datasets.length > 1;
  const rowOf = separateRows ? rowOrder(args.datasets.map((d) => d.data)) : args.datasets.map(() => 0);

  // Value range, including stack totals.
  let lo = Infinity;
  let hi = -Infinity;
  const pos = {};
  const neg = {};
  args.datasets.forEach((ds, di) => {
    const stacking = (marks[di] === 'bar' && stackBars) || (marks[di] === 'area' && stackAreas);
    ds.data.forEach((v, i) => {
      if (v == null) return;
      if (stacking) {
        const key = marks[di] + i;
        if (v >= 0) pos[key] = (pos[key] || 0) + v;
        else neg[key] = (neg[key] || 0) + v;
        lo = Math.min(lo, neg[key] || 0, pos[key] || 0);
        hi = Math.max(hi, neg[key] || 0, pos[key] || 0);
      } else {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    });
  });
  const zero = marks.some((m) => m !== 'line') || !!args.begin_at_zero;
  const yAxis = valueAxis(lo, hi, {
    zero,
    min: args.y_min,
    max: args.y_max,
    prefix: args.value_prefix,
    suffix: args.value_suffix,
    title: args.y_axis_label,
  });

  const model = {
    ...baseModel(args, theme, 'cartesian', CARTESIAN_VIEW),
    x: xAxis,
    y: yAxis,
    z: rowAxis(namesByRow(args.datasets.map((d) => d.label), rowOf), args.z_axis_label, separateRows),
    box: boxFor(separateRows ? args.datasets.length : 1, false),
    stacked,
    // Values on bars only where every bar is in view: one row of bars.
    showValues: !!args.show_values && !separateRows,
    series: args.datasets.map((ds, di) => ({
      name: ds.label,
      color: colors[di],
      mark: marks[di],
      dashed: !!ds.dashed,
      row: rowOf[di],
      stack: (marks[di] === 'bar' && stackBars) || (marks[di] === 'area' && stackAreas) ? marks[di] : null,
      points: ds.data.map((y, i) => ({ x: xValue(i), y, xl: xl(xValue(i)) })),
    })),
    legend: seriesLegend(
      args,
      args.datasets.map((ds, i) => ({ label: ds.label, color: colors[i], key: marks[i] === 'line' ? 'line' : 'box', index: i })),
      args.datasets.length > 1
    ),
    table: seriesTable(args, (i) => xl(xValue(i)), args.labels, args.datasets, (v) => formatValue(v, args.value_prefix, args.value_suffix)),
  };
  return { model, notes };
}

export const bar3d = (args, theme) =>
  categoryModel(args, theme, args.datasets.map(() => 'bar'), { stackBars: !!args.stacked && args.datasets.length > 1 });

export const line3d = (args, theme) => categoryModel(args, theme, args.datasets.map(() => 'line'), {});

export const area3d = (args, theme) =>
  categoryModel(args, theme, args.datasets.map(() => 'area'), { stackAreas: !!args.stacked && args.datasets.length > 1 });

export const mixed3d = (args, theme) =>
  categoryModel(args, theme, args.datasets.map((ds) => ds.type), {
    stackBars: !!args.stacked && args.datasets.filter((d) => d.type === 'bar').length > 1,
  });

// ---- time series --------------------------------------------------------------

// Long series are thinned for drawing in 3D, where each sample becomes a
// solid piece: each time bucket keeps its lowest and highest sample, so peaks
// and dips survive, and a missing sample keeps its gap.
const MAX_3D_POINTS = 100;

function thin(points) {
  if (points.length <= MAX_3D_POINTS) return points;
  const buckets = MAX_3D_POINTS / 2;
  const first = points[0].x;
  const span = points[points.length - 1].x - first || 1;
  const groups = Array.from({ length: buckets }, () => []);
  for (const p of points) groups[Math.min(buckets - 1, Math.floor(((p.x - first) / span) * buckets))].push(p);
  const out = [];
  for (const g of groups) {
    if (!g.length) continue;
    const gap = g.find((p) => p.y == null);
    const nums = g.filter((p) => p.y != null);
    if (!nums.length) {
      out.push(gap);
      continue;
    }
    let lo = nums[0];
    let hi = nums[0];
    for (const p of nums) {
      if (p.y < lo.y) lo = p;
      if (p.y > hi.y) hi = p;
    }
    const keep = lo === hi ? [lo] : [lo, hi].sort((a, b) => a.x - b.x);
    if (gap) keep.push(gap);
    out.push(...keep.sort((a, b) => a.x - b.x));
  }
  return out;
}

export function timeSeries3d(args, theme) {
  const notes = [];
  const tz = args.timezone;
  const colors = colorsFor(theme, notes, args.datasets, 'series');
  const marks = args.datasets.map((ds) => ds.type || 'line');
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
  const times = series.flat().map((p) => p.x);
  const precision = timePrecision(times, tz);
  const start = args.start !== undefined ? toTimestamp(args.start, tz, 'start') : undefined;
  const end = args.end !== undefined ? toTimestamp(args.end, tz, 'end') : undefined;
  if (start !== undefined && end !== undefined && start >= end) throw new ChartInputError('The start of the time range must be before its end.');
  const xAxis = timeAxis(times, tz, { min: start, max: end, title: args.x_axis_label, format: args.time_format });
  const distinct = [...new Set(times)].sort((a, b) => a - b);
  const spacing = distinct.slice(1).reduce((m, t, i) => Math.min(m, t - distinct[i]), Infinity);
  if (marks.includes('bar') && Number.isFinite(spacing) && start === undefined && end === undefined) {
    xAxis.min -= spacing / 2;
    xAxis.max += spacing / 2;
  }
  xAxis.band = Number.isFinite(spacing) ? spacing / (xAxis.max - xAxis.min || 1) : 0.05;

  let lo = Infinity;
  let hi = -Infinity;
  const totals = {};
  series.forEach((pts, di) =>
    pts.forEach((p) => {
      if (p.y == null) return;
      if (stacked && marks[di] !== 'line') {
        const key = marks[di] + p.x;
        totals[key] = (totals[key] || 0) + p.y;
        hi = Math.max(hi, totals[key]);
        lo = Math.min(lo, totals[key]);
      } else {
        lo = Math.min(lo, p.y);
        hi = Math.max(hi, p.y);
      }
    })
  );
  const separateRows = !stacked && args.datasets.length > 1;
  const rowOf = separateRows ? rowOrder(series.map((pts) => pts.map((p) => p.y))) : series.map(() => 0);
  const thinned = series.filter((pts, di) => marks[di] !== 'bar' && pts.length > MAX_3D_POINTS).length;
  // Stacked series must keep matching timestamps, so they are not thinned.
  const thinFor = (di) => !stacked && marks[di] !== 'bar';
  if (thinned && !stacked) {
    notes.push(`Series longer than ${MAX_3D_POINTS} samples are thinned for 3D drawing (each stretch keeps its lowest and highest value). The data table has every sample.`);
  }
  const fmt = (v) => formatValue(v, args.value_prefix, args.value_suffix);
  const xl = (t) => timeApi.format(t, precision.format, tz);

  const model = {
    ...baseModel(args, theme, 'cartesian', CARTESIAN_VIEW),
    x: xAxis,
    y: valueAxis(lo, hi, {
      zero: args.begin_at_zero ?? marks.some((m) => m !== 'line'),
      min: args.y_min,
      max: args.y_max,
      prefix: args.value_prefix,
      suffix: args.value_suffix,
      title: args.y_axis_label,
    }),
    z: rowAxis(namesByRow(args.datasets.map((d) => d.label), rowOf), args.z_axis_label, separateRows),
    box: boxFor(separateRows ? args.datasets.length : 1, false),
    stacked,
    gap: args.max_gap ? parseDuration(args.max_gap) : null,
    series: args.datasets.map((ds, di) => ({
      name: ds.label,
      color: colors[di],
      mark: marks[di],
      dashed: !!ds.dashed,
      row: rowOf[di],
      stack: stacked && marks[di] !== 'line' ? marks[di] : null,
      points: (thinFor(di) ? thin(series[di]) : series[di]).map((p) => ({ ...p, xl: xl(p.x) })),
    })),
    legend: seriesLegend(
      args,
      args.datasets.map((ds, i) => ({ label: ds.label, color: colors[i], key: marks[i] === 'line' ? 'line' : 'box', index: i })),
      args.datasets.length > 1
    ),
  };
  const byTime = new Map();
  series.forEach((pts, di) =>
    pts.forEach((p) => {
      if (!byTime.has(p.x)) byTime.set(p.x, []);
      byTime.get(p.x)[di] = p.y;
    })
  );
  model.table = {
    header: ['Time'].concat(args.datasets.map((d) => d.label)),
    rows: [...byTime.keys()].sort((a, b) => a - b).map((t) => [xl(t)].concat(args.datasets.map((_, di) => fmt(byTime.get(t)[di])))),
  };
  return { model, notes };
}

// ---- scatter and bubble ---------------------------------------------------------

function pointsModel(args, theme, bubble) {
  const notes = [];
  const colors = colorsFor(theme, notes, args.datasets, 'series');
  const all = args.datasets.flatMap((ds) => ds.points);
  const withZ = all.filter((p) => typeof p.z === 'number').length;
  if (withZ && withZ !== all.length) throw new ChartInputError('Give "z" for every point or for none: some points have it and some do not.');
  const trueDepth = withZ > 0;
  if (args.datasets.length > 3) {
    notes.push(`${args.datasets.length} series on one plot: colours are only reliably told apart up to three. Consider fewer series or separate charts.`);
  }
  const range = (key) => [Math.min(...all.map((p) => p[key])), Math.max(...all.map((p) => p[key]))];
  const [x0, x1] = range('x');
  const [y0, y1] = range('y');
  const sizes = bubble ? all.map((p) => p.size) : [];
  const largest = Math.max(...sizes, 0);
  if (bubble && sizes.some((s) => s < 0)) throw new ChartInputError('Bubble sizes must be zero or positive.');
  if (bubble && !(largest > 0)) throw new ChartInputError('At least one bubble needs a size above zero.');
  const maxR = args.max_radius ?? 22;
  const plain = (v) => v.toLocaleString('en-US', { maximumFractionDigits: 4 });
  const xAxis = valueAxis(x0, x1, { min: args.x_min, max: args.x_max, title: args.x_axis_label });
  const yAxis = valueAxis(y0, y1, { min: args.y_min, max: args.y_max, title: args.y_axis_label });
  const zAxis = trueDepth
    ? valueAxis(...range('z'), { title: args.z_axis_label })
    : rowAxis(args.datasets.map((d) => d.label), args.z_axis_label, args.datasets.length > 1);
  const named = all.filter((p) => p.label).length;

  const model = {
    ...baseModel(args, theme, 'cartesian', { yaw: -32, pitch: 20 }),
    x: xAxis,
    y: yAxis,
    z: zAxis,
    box: boxFor(args.datasets.length, true),
    sizeLabel: args.size_label || 'size',
    pointLabels: named > 0 && (args.show_labels ?? named <= 30),
    series: args.datasets.map((ds, di) => ({
      name: ds.label,
      color: colors[di],
      mark: 'point',
      alpha: bubble ? 0.85 : 1,
      row: di,
      points: ds.points.map((p) => ({
        x: p.x,
        y: p.y,
        z: trueDepth ? p.z : null,
        r: bubble ? Math.max(3, maxR * Math.sqrt(p.size / largest)) : 5,
        label: p.label,
        xl: plain(p.x),
        yl: plain(p.y),
        zl: trueDepth ? plain(p.z) : null,
        sizeText: bubble ? plain(p.size) : null,
      })),
    })),
    legend: seriesLegend(
      args,
      args.datasets.map((ds, i) => ({ label: ds.label, color: colors[i], key: 'point', index: i })),
      args.datasets.length > 1
    ),
  };
  if (!trueDepth && args.datasets.length === 1) model.box.d = 0.5;
  const hasLabel = named > 0;
  model.table = {
    header: ['Series'].concat(hasLabel ? ['Label'] : [], ['x', 'y'], trueDepth ? ['z'] : [], bubble ? [args.size_label || 'size'] : []),
    rows: args.datasets.flatMap((ds) =>
      ds.points.map((p) =>
        [ds.label].concat(hasLabel ? [p.label || ''] : [], [plain(p.x), plain(p.y)], trueDepth ? [plain(p.z)] : [], bubble ? [plain(p.size)] : [])
      )
    ),
  };
  return { model, notes };
}

export const scatter3d = (args, theme) => pointsModel(args, theme, false);
export const bubble3d = (args, theme) => pointsModel(args, theme, true);

// ---- pie, doughnut, polar area -------------------------------------------------

function sliceModel(args, theme, polar) {
  const notes = [];
  checkSlices(args, polar ? 'polar area' : 'pie');
  const pick = makePalette(theme, notes, polar ? 'segments' : 'slices');
  const colors = args.values.map((_, i) => hex(pick(i, args.colors?.[i])));
  const fmt = (v) => formatValue(v, args.value_prefix, args.value_suffix);
  const total = args.values.reduce((a, b) => a + b, 0);
  const legend = resolveLegend(args, sliceLegend(args));
  const model = {
    ...baseModel(args, theme, 'pie', { yaw: 0, pitch: polar ? 40 : 50 }),
    slices: args.labels.map((label, i) => ({ label, value: args.values[i], color: colors[i] })),
    thickness: polar ? 0.12 : 0.18,
    inner: args.variant === 'doughnut' ? 0.55 : 0,
    polar,
    showValues: polar || args.show_values !== false,
    legend: {
      position: legend.display ? legend.position : 'none',
      reserve: polar ? '  ' + args.values.map(fmt).reduce((a, b) => (b.length > a.length ? b : a), '') : '  100%',
      items: args.labels.map((label, i) => ({ label, color: colors[i], key: 'box', index: i })),
    },
    table: {
      header: [''].concat(['Value'], polar ? [] : ['Share']),
      rows: args.labels.map((label, i) => [label, fmt(args.values[i])].concat(polar ? [] : [total ? Math.round((args.values[i] / total) * 100) + '%' : ''])),
    },
  };
  if (polar) {
    const axis = valueAxis(0, Math.max(...args.values), { zero: true, prefix: args.value_prefix, suffix: args.value_suffix, count: 4 });
    model.rTicks = axis.ticks;
    model.rMax = axis.max;
    model.valueLabel = 'value';
  }
  return { model, notes };
}

export const pie3d = (args, theme) => sliceModel(args, theme, false);
export const polar3d = (args, theme) => sliceModel(args, theme, true);

// ---- radar --------------------------------------------------------------------

export function radar3d(args, theme) {
  const notes = [];
  checkSeriesLengths(args.labels, args.datasets);
  const colors = colorsFor(theme, notes, args.datasets, 'series');
  const values = args.datasets.flatMap((d) => d.data);
  const axis = valueAxis(args.min ?? Math.min(0, ...values), Math.max(...values), {
    min: args.min,
    max: args.max,
    prefix: args.value_prefix,
    suffix: args.value_suffix,
    count: 4,
  });
  const fmt = (v) => formatValue(v, args.value_prefix, args.value_suffix);
  const model = {
    ...baseModel(args, theme, 'radar', { yaw: 0, pitch: 38 }),
    spokes: args.labels,
    rMin: axis.min,
    rMax: axis.max,
    rTicks: axis.ticks,
    series: args.datasets.map((ds, i) => ({ name: ds.label, color: colors[i], values: ds.data })),
    legend: seriesLegend(
      args,
      args.datasets.map((ds, i) => ({ label: ds.label, color: colors[i], key: 'box', index: i })),
      args.datasets.length > 1
    ),
    table: seriesTable({}, (i) => args.labels[i], args.labels, args.datasets, fmt),
  };
  return { model, notes };
}

// ---- surface ------------------------------------------------------------------

export function surface3d(args, theme) {
  const notes = [];
  const { columns, rows, values } = args;
  if (values.length !== rows.length) {
    throw new ChartInputError(`"values" has ${values.length} rows but there are ${rows.length} row labels. Give one row of values per row label.`);
  }
  values.forEach((row, j) => {
    if (row.length !== columns.length) {
      throw new ChartInputError(`values[${j}] has ${row.length} numbers but there are ${columns.length} columns. Each row needs one value per column (null for a hole).`);
    }
  });
  if (columns.length < 2 || rows.length < 2) throw new ChartInputError('A surface needs at least 2 columns and 2 rows.');
  const flat = values.flat().filter((v) => typeof v === 'number');
  if (!flat.length) throw new ChartInputError('Every value is null, so there is nothing to draw.');
  const lo = Math.min(...flat);
  const hi = Math.max(...flat);
  const fmt = (v) => formatValue(v, args.value_prefix, args.value_suffix);
  const model = {
    ...baseModel(args, theme, 'cartesian', { yaw: -35, pitch: 28 }),
    x: { type: 'category', labels: columns, title: args.x_axis_label || '' },
    y: valueAxis(lo, hi, { zero: !!args.begin_at_zero, min: args.y_min, max: args.y_max, prefix: args.value_prefix, suffix: args.value_suffix, title: args.y_axis_label }),
    z: { type: 'category', labels: rows, title: args.z_axis_label || '' },
    box: { w: 1.5, h: 0.9, d: 1.3 },
    series: [],
    valueLabel: args.y_axis_label || 'value',
    surface: { values, min: lo, max: hi, ramp: SURFACE_RAMP },
    legend: null,
    table: { header: [''].concat(columns), rows: rows.map((r, j) => [r].concat(values[j].map(fmt))) },
  };
  // Grid points sit on the box edges, not in category bands.
  model.x.labels = columns;
  return { model, notes };
}
