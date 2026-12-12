// Distributions and grids: histogram (as bar-chart arguments), box / violin /
// strip / density plots, heatmap and calendar heatmap.

import { timeApi } from './time.js';
import { toTimestamp } from './charts.js';
import {
  addTable,
  alpha,
  colorScaleLegend,
  compact,
  diverging,
  drawXLabels,
  drawYAxis,
  groupColors,
  inkOn,
  linear,
  measure,
  mix,
  need,
  neutral,
  plain,
  sequential,
  startFigure,
  valueAxis,
  yAxisWidth,
} from './figkit.js';
import { niceNum } from './charts3d.js';

// ---- statistics --------------------------------------------------------------------

function quantile(sorted, p) {
  if (!sorted.length) return NaN;
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

export function summarize(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  const n = v.length;
  if (!n) return null;
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
  const q1 = quantile(v, 0.25);
  const median = quantile(v, 0.5);
  const q3 = quantile(v, 0.75);
  const iqr = q3 - q1;
  const loFence = q1 - 1.5 * iqr;
  const hiFence = q3 + 1.5 * iqr;
  const inside = v.filter((x) => x >= loFence && x <= hiFence);
  return {
    n,
    sorted: v,
    min: v[0],
    max: v[n - 1],
    mean,
    sd,
    q1,
    median,
    q3,
    iqr,
    whiskerLo: inside.length ? inside[0] : q1,
    whiskerHi: inside.length ? inside[inside.length - 1] : q3,
    outliers: v.filter((x) => x < loFence || x > hiFence),
  };
}

// Gaussian kernel density, bandwidth by Silverman's rule.
function kde(stats, xs) {
  const v = stats.sorted;
  const n = v.length;
  const spread = Math.min(stats.sd, stats.iqr / 1.34) || stats.sd || Math.abs(stats.mean) * 0.1 || 1;
  const h = 0.9 * spread * Math.pow(n, -0.2);
  const k = 1 / (n * h * Math.sqrt(2 * Math.PI));
  return xs.map((x) => {
    let s = 0;
    for (const xi of v) {
      const u = (x - xi) / h;
      if (u > -6 && u < 6) s += Math.exp(-0.5 * u * u);
    }
    return s * k;
  });
}

// ---- histogram (drawn by the bar chart) ---------------------------------------------------

/** Turns raw values into bar-chart arguments: one bin per label. */
export function histogramArgs(args) {
  const notes = [];
  const sets = args.datasets.map((d, i) => {
    const stats = summarize(d.values);
    need(stats, `datasets[${i}] ("${d.label}") has no numbers.`);
    return { ...d, stats };
  });
  const all = sets.flatMap((s) => s.stats.sorted);
  let lo = args.range_min ?? Math.min(...all);
  let hi = args.range_max ?? Math.max(...all);
  need(hi >= lo, 'range_max must be above range_min.');
  if (hi === lo) {
    lo -= 0.5;
    hi += 0.5;
  }
  let width = args.bin_width;
  if (!width) {
    const pooled = summarize(all);
    // Freedman-Diaconis, falling back to Sturges for tight data; then rounded.
    const fd = pooled.iqr > 0 ? (2 * pooled.iqr) / Math.cbrt(all.length) : 0;
    const count = args.bins ?? (fd > 0 ? Math.ceil((hi - lo) / fd) : Math.ceil(Math.log2(all.length) + 1));
    width = niceNum((hi - lo) / Math.max(1, Math.min(count, 80)), true);
  }
  const start = Math.floor(lo / width + 1e-9) * width;
  let nBins = Math.max(1, Math.ceil((hi - start) / width - 1e-9));
  if (start + nBins * width <= hi) nBins++;
  need(nBins <= 400, `That gives ${nBins} bins; the limit is 400. Use a larger bin_width.`);
  const places = Math.max(0, -Math.floor(Math.log10(width) + 1e-9));
  const edge = (v) => (args.value_prefix || '') + Number(v.toFixed(Math.min(places + 1, 6))).toLocaleString('en-US', { maximumFractionDigits: Math.min(places + 1, 6) }) + (args.value_suffix || '');
  const labels = Array.from({ length: nBins }, (_, i) => `${edge(start + i * width)}–${edge(start + (i + 1) * width)}`);
  let outside = 0;
  const datasets = sets.map((s) => {
    const counts = new Array(nBins).fill(0);
    for (const v of s.stats.sorted) {
      if (v < start || v > start + nBins * width) {
        outside++;
        continue;
      }
      counts[Math.min(nBins - 1, Math.floor((v - start) / width + 1e-9))]++;
    }
    let data = counts;
    if (args.cumulative) {
      let run = 0;
      data = counts.map((c) => (run += c));
    }
    if (args.normalize === 'percent') data = data.map((c) => Math.round((c / s.stats.n) * 10000) / 100);
    return { label: s.label, data, color: s.color };
  });
  if (outside) notes.push(`${outside} value(s) fall outside range_min..range_max and are not counted.`);
  for (const s of sets) {
    notes.push(`${s.label}: n ${s.stats.n}, mean ${plain(s.stats.mean)}, median ${plain(s.stats.median)}, sd ${plain(s.stats.sd)}, min ${plain(s.stats.min)}, max ${plain(s.stats.max)}.`);
  }
  const yLabel = args.y_axis_label || (args.normalize === 'percent' ? (args.cumulative ? 'Cumulative share' : 'Share of values') : args.cumulative ? 'Cumulative count' : 'Count');
  return {
    barArgs: {
      ...args,
      labels,
      datasets,
      stacked: false,
      horizontal: false,
      time_axis: false,
      y_axis_label: yLabel,
      value_prefix: '',
      value_suffix: args.normalize === 'percent' ? '%' : '',
    },
    notes,
  };
}

/** Bins in a histogram touch: full-width bars with a hairline surface gap. */
export function histogramStyle(built, theme, seriesCount) {
  for (const ds of built.config.data.datasets) {
    ds.categoryPercentage = seriesCount > 1 ? 0.86 : 1;
    ds.barPercentage = 1;
    delete ds.maxBarThickness;
    ds.borderWidth = 1;
    ds.borderColor = theme.surface;
    ds.borderRadius = 2;
    ds.borderSkipped = 'bottom';
  }
  return built;
}

// ---- box, violin, strip, density ------------------------------------------------------------

export function distribution(args, theme) {
  const notes = [];
  const style = args.style || 'box';
  const sets = args.datasets.map((d, i) => {
    const stats = summarize(d.values);
    need(stats, `datasets[${i}] ("${d.label}") has no numbers.`);
    return { label: d.label, stats, color: d.color };
  });
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  if (style === 'density') return densityPlot(args, theme, sets, fmt, notes);

  // One colour for every group unless the caller sets them: the axis label
  // already names each group.
  const many = sets.some((s) => s.color);
  const colorOf = (s) => s.color || theme.series[0];
  const { fig, plot } = startFigure(args, theme);
  const horizontal = !!args.horizontal;
  const lo = Math.min(...sets.map((s) => s.stats.min));
  const hi = Math.max(...sets.map((s) => s.stats.max));
  const axis = valueAxis(lo, hi, { min: args.y_min, max: args.y_max, prefix: args.value_prefix, suffix: args.value_suffix, title: args.y_axis_label, zero: !!args.begin_at_zero });
  const catW = Math.min(160, Math.max(...sets.map((s) => measure(s.label)))) + 12;
  if (horizontal) {
    plot.x += catW;
    plot.w -= catW + 10;
    plot.h -= 26 + (args.y_axis_label ? 20 : 0);
  } else {
    const left = yAxisWidth(axis, args.y_axis_label);
    plot.x += left;
    plot.w -= left + 6;
    plot.h -= 28 + (args.x_axis_label ? 20 : 0);
  }
  const V = horizontal ? linear(axis.min, axis.max, plot.x, plot.x + plot.w) : linear(axis.min, axis.max, plot.y + plot.h, plot.y);
  const band = (horizontal ? plot.h : plot.w) / sets.length;
  const C = (i) => (horizontal ? plot.y : plot.x) + band * (i + 0.5);
  const items = fig.items;
  // Axes.
  if (horizontal) {
    for (const t of axis.ticks) items.push({ t: 'line', x1: V(t.value), y1: plot.y, x2: V(t.value), y2: plot.y + plot.h, c: theme.grid });
    drawXLabels(fig, plot, axis.ticks.map((t) => ({ x: V(t.value), label: t.label })), { title: args.y_axis_label, baseline: false });
    sets.forEach((s, i) => items.push({ t: 'text', x: plot.x - 10, y: C(i), s: s.label, size: 12, c: theme.textSecondary, a: 'right', b: 'middle', max: catW - 12 }));
  } else {
    drawYAxis(fig, plot, axis, V, { title: args.y_axis_label });
    drawXLabels(fig, plot, sets.map((s, i) => ({ x: C(i), label: s.label })), { title: args.x_axis_label });
  }
  // Geometry helpers in "along value" (v) and "across" (c) coordinates.
  const pt = (v, c) => (horizontal ? [V(v), c] : [c, V(v)]);
  const line = (v0, c0, v1, c1, color, lw) => {
    const [x1, y1] = pt(v0, c0);
    const [x2, y2] = pt(v1, c1);
    items.push({ t: 'line', x1, y1, x2, y2, c: color, lw });
  };
  const boxW = Math.max(8, Math.min(band * (style === 'violin' ? 0.18 : 0.5), style === 'violin' ? 14 : 44));
  let maxDensity = 0;
  const densities = sets.map((s) => {
    if (style !== 'violin') return null;
    const pad = (s.stats.max - s.stats.min) * 0.05 || 1;
    const xs = Array.from({ length: 64 }, (_, k) => s.stats.min - pad + ((s.stats.max - s.stats.min + 2 * pad) * k) / 63);
    const ys = kde(s.stats, xs);
    maxDensity = Math.max(maxDensity, ...ys);
    return { xs, ys };
  });
  const stripLimit = 1500;
  let sampled = false;
  sets.forEach((s, i) => {
    const c = C(i);
    const color = colorOf(s);
    const st = s.stats;
    const tip = {
      title: s.label,
      rows: [
        ['n', String(st.n)],
        ['max', fmt(st.max)],
        ['upper quartile', fmt(st.q3)],
        ['median', fmt(st.median)],
        ['lower quartile', fmt(st.q1)],
        ['min', fmt(st.min)],
        ['mean', fmt(st.mean)],
        ...(st.outliers.length ? [['outliers', String(st.outliers.length)]] : []),
      ].map(([label, value]) => ({ color, label, value })),
    };
    // Strip points (behind the box for "box_points").
    if (style === 'strip' || style === 'box_points') {
      let pts = st.sorted;
      if (pts.length > stripLimit) {
        sampled = true;
        const step = pts.length / stripLimit;
        pts = Array.from({ length: stripLimit }, (_, k) => pts[Math.floor(k * step)]);
      }
      const spread = Math.min(band * 0.32, 36);
      let seed = 17 + i;
      for (const v of pts) {
        seed = (seed * 16807) % 2147483647;
        const j = ((seed / 2147483647) * 2 - 1) * spread;
        const [x, y] = pt(v, c + j);
        items.push({ t: 'circle', x, y, r: pts.length > 300 ? 2 : 3, fill: alpha(color, style === 'strip' ? 0.6 : 0.35) });
      }
    }
    if (style === 'violin') {
      const d = densities[i];
      const half = band * 0.42;
      const k = maxDensity ? half / maxDensity : 0;
      const side = (sgn) => d.xs.map((x, q) => pt(x, c + sgn * d.ys[q] * k));
      const right = side(1);
      const left = side(-1).reverse();
      const path = [['M', ...right[0]], ...right.slice(1).map((p) => ['L', ...p]), ...left.map((p) => ['L', ...p]), ['Z']];
      items.push({ t: 'path', d: path, fill: mix(color, theme.surface, 0.65), stroke: color, lw: 1.5, tip });
    }
    if (style === 'box' || style === 'box_points' || style === 'violin') {
      const w = boxW / 2;
      if (style !== 'violin') {
        line(st.whiskerLo, c, st.q1, c, theme.textSecondary, 1.5);
        line(st.q3, c, st.whiskerHi, c, theme.textSecondary, 1.5);
        line(st.whiskerLo, c - w / 2, st.whiskerLo, c + w / 2, theme.textSecondary, 1.5);
        line(st.whiskerHi, c - w / 2, st.whiskerHi, c + w / 2, theme.textSecondary, 1.5);
      } else {
        line(st.whiskerLo, c, st.whiskerHi, c, theme.text, 1.5);
      }
      const [x0, y0] = pt(st.q3, c - w);
      const [x1, y1] = pt(st.q1, c + w);
      items.push({
        t: 'rect',
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        w: Math.abs(x1 - x0),
        h: Math.max(1, Math.abs(y1 - y0)),
        r: 3,
        fill: style === 'violin' ? theme.text : mix(color, theme.surface, style === 'box_points' ? 0.55 : 0.7),
        stroke: style === 'violin' ? null : color,
        lw: 1.5,
        tip,
      });
      if (style === 'violin') {
        const [mx, my] = pt(st.median, c);
        items.push({ t: 'circle', x: mx, y: my, r: 3, fill: theme.surface });
      } else {
        line(st.median, c - w, st.median, c + w, color, 3);
        const [mx, my] = pt(st.mean, c);
        items.push({ t: 'path', d: [['M', mx - 4, my], ['L', mx, my - 4], ['L', mx + 4, my], ['L', mx, my + 4], ['Z']], fill: theme.surface, stroke: color, lw: 1.5 });
      }
      if (style === 'box') {
        for (const v of st.outliers.slice(0, 500)) {
          const [x, y] = pt(v, c);
          items.push({ t: 'circle', x, y, r: 3, fill: theme.surface, stroke: color, lw: 1.5, tip: { title: s.label, rows: [{ color, label: 'outlier', value: fmt(v) }] } });
        }
      }
    }
    // An invisible band per group gives the whole column a tooltip.
    const [hx0, hy0] = pt(axis.max, c - band / 2);
    const [hx1, hy1] = pt(axis.min, c + band / 2);
    items.push({ t: 'hit', x: Math.min(hx0, hx1), y: Math.min(hy0, hy1), w: Math.abs(hx1 - hx0), h: Math.abs(hy1 - hy0), tip });
  });
  // Hit bands go first so the marks drawn above them win the hover.
  fig.items = items.filter((it) => it.t === 'hit').concat(items.filter((it) => it.t !== 'hit'));
  if (sampled) notes.push(`Groups with more than ${stripLimit} values show an even sample of ${stripLimit} points; the box and statistics use every value.`);
  if (!many && sets.length > 1) notes.push('Every group is drawn in one colour; its name is on the axis. Pass a colour per dataset to change that.');
  addTable(
    fig,
    ['Group', 'n', 'Min', 'Lower quartile', 'Median', 'Upper quartile', 'Max', 'Mean', 'Std dev', 'Outliers'],
    sets.map((s) => [s.label, String(s.stats.n), fmt(s.stats.min), fmt(s.stats.q1), fmt(s.stats.median), fmt(s.stats.q3), fmt(s.stats.max), fmt(s.stats.mean), plain(s.stats.sd), String(s.stats.outliers.length)]),
    'Summary'
  );
  return { fig, notes };
}

function densityPlot(args, theme, sets, fmt, notes) {
  const colors = groupColors(sets.map((s) => s.label), theme, notes, 'datasets');
  sets.forEach((s) => (s.color = s.color || colors.get(s.label)));
  const legendItems = sets.map((s) => ({ key: 's:' + s.label, label: s.label, color: s.color, shape: 'line' }));
  const { fig, plot } = startFigure(args, theme, { legendItems });
  const lo = args.y_min ?? Math.min(...sets.map((s) => s.stats.min));
  const hi = args.y_max ?? Math.max(...sets.map((s) => s.stats.max));
  const pad = (hi - lo) * 0.08 || 1;
  // Values that cannot go below zero keep the axis at zero or above.
  const xAxis = valueAxis(lo >= 0 ? Math.max(0, lo - pad) : lo - pad, hi + pad, { prefix: args.value_prefix, suffix: args.value_suffix });
  const xs = Array.from({ length: 120 }, (_, k) => xAxis.min + ((xAxis.max - xAxis.min) * k) / 119);
  const curves = sets.map((s) => kde(s.stats, xs));
  const maxD = Math.max(...curves.flat());
  const yAxis = valueAxis(0, maxD, { zero: true });
  yAxis.ticks.forEach((t) => (t.label = compact(t.value)));
  const left = yAxisWidth(yAxis, 'Density');
  plot.x += left;
  plot.w -= left + 6;
  plot.h -= 28 + (args.y_axis_label ? 20 : 0);
  const X = linear(xAxis.min, xAxis.max, plot.x, plot.x + plot.w);
  const Y = linear(yAxis.min, yAxis.max, plot.y + plot.h, plot.y);
  drawYAxis(fig, plot, yAxis, Y, { title: 'Density' });
  drawXLabels(fig, plot, xAxis.ticks.map((t) => ({ x: X(t.value), label: t.label })), { title: args.y_axis_label });
  sets.forEach((s, i) => {
    const pts = xs.map((x, k) => [X(x), Y(curves[i][k])]);
    const key = 's:' + s.label;
    fig.items.push({ t: 'path', d: [['M', X(xs[0]), Y(0)], ...pts.map((p) => ['L', ...p]), ['L', X(xs[xs.length - 1]), Y(0)], ['Z']], fill: alpha(s.color, 0.12), key });
    fig.items.push({ t: 'path', d: [['M', ...pts[0]], ...pts.slice(1).map((p) => ['L', ...p])], stroke: s.color, lw: 2, key });
    // A tick for the median under the curve.
    const mx = X(s.stats.median);
    fig.items.push({ t: 'line', x1: mx, y1: plot.y + plot.h, x2: mx, y2: plot.y + plot.h - 8, c: s.color, lw: 2, key });
  });
  // Hover columns: every curve's density at that value.
  const cols = 60;
  for (let k = 0; k < cols; k++) {
    const x0 = plot.x + (plot.w * k) / cols;
    const xv = X.invert(x0 + plot.w / cols / 2);
    const idx = Math.round(((xv - xAxis.min) / (xAxis.max - xAxis.min)) * 119);
    fig.items.unshift({
      t: 'hit',
      x: x0,
      y: plot.y,
      w: plot.w / cols,
      h: plot.h,
      guide: { x: x0 + plot.w / cols / 2, y0: plot.y, y1: plot.y + plot.h },
      tip: { title: fmt(Number(xv.toPrecision(4))), rows: sets.map((s, i) => ({ color: s.color, label: s.label, value: compact(curves[i][Math.max(0, Math.min(119, idx))]) })) },
    });
  }
  notes.push('Curves are kernel density estimates (Gaussian, Silverman bandwidth); the tick under each curve marks its median.');
  addTable(
    fig,
    ['Group', 'n', 'Min', 'Median', 'Max', 'Mean', 'Std dev'],
    sets.map((s) => [s.label, String(s.stats.n), fmt(s.stats.min), fmt(s.stats.median), fmt(s.stats.max), fmt(s.stats.mean), plain(s.stats.sd)]),
    'Summary'
  );
  return { fig, notes };
}

// ---- heatmap ---------------------------------------------------------------------------------

/** A colour function for values: sequential, or diverging around `center`. */
export function valueColors(values, theme, args) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  const lo = args.color_min ?? Math.min(...nums);
  const hi = args.color_max ?? Math.max(...nums);
  const center = args.center;
  const div = args.diverging ?? (center != null || (lo < 0 && hi > 0));
  if (div) {
    const mid = center ?? 0;
    const m = Math.max(Math.abs(lo - mid), Math.abs(hi - mid)) || 1;
    return { color: (v) => diverging(theme, Math.max(-1, Math.min(1, (v - mid) / m))), min: mid - m, max: mid + m, diverging: true };
  }
  return { color: (v) => sequential(theme, 0.05 + 0.95 * Math.max(0, Math.min(1, (v - lo) / (hi - lo || 1)))), min: lo, max: hi, diverging: false };
}

export function heatmap(args, theme) {
  const notes = [];
  const { columns, rows, values } = args;
  need(values.length === rows.length, `"values" has ${values.length} rows but there are ${rows.length} row labels.`);
  values.forEach((r, j) => need(r.length === columns.length, `values[${j}] has ${r.length} numbers but there are ${columns.length} columns.`));
  const flat = values.flat();
  need(flat.some((v) => typeof v === 'number'), 'Every value is null, so there is nothing to colour.');
  const scale = valueColors(flat, theme, args);
  const { fig, plot } = startFigure(args, theme);
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  colorScaleLegend(fig, plot, { min: scale.min, max: scale.max, color: scale.color, fmt: (v) => compact(v, args.value_prefix || '', args.value_suffix || ''), title: args.value_label });
  const rowW = Math.min(160, Math.max(...rows.map((r) => measure(r)))) + 12;
  plot.x += rowW;
  plot.w -= rowW;
  const colLabelW = Math.max(...columns.map((c) => measure(c)));
  const cw0 = plot.w / columns.length;
  const rotate = cw0 < colLabelW + 8;
  const bottom = (rotate ? Math.min(110, colLabelW) * 0.72 + 14 : 24) + (args.x_axis_label ? 20 : 0);
  plot.h -= bottom;
  const cw = plot.w / columns.length;
  const ch = Math.min(plot.h / rows.length, args.square ? cw : Infinity);
  const gap = Math.min(2, cw / 8, ch / 8);
  const showValues = args.show_values ?? (cw >= 34 && ch >= 18 && columns.length * rows.length <= 600);
  const items = fig.items;
  rows.forEach((r, j) => {
    const y = plot.y + j * ch;
    items.push({ t: 'text', x: plot.x - 10, y: y + ch / 2, s: r, size: Math.min(12, Math.max(8, ch - 2)), c: theme.textSecondary, a: 'right', b: 'middle', max: rowW - 12 });
    columns.forEach((c, i) => {
      const v = values[j][i];
      const x = plot.x + i * cw;
      const fill = typeof v === 'number' ? scale.color(v) : neutral(theme);
      items.push({
        t: 'rect',
        x: x + gap / 2,
        y: y + gap / 2,
        w: cw - gap,
        h: ch - gap,
        r: Math.min(3, cw / 6, ch / 6),
        fill: typeof v === 'number' ? fill : alpha(fill, 0.4),
        tip: { title: r + ' · ' + c, rows: [{ color: fill, label: args.value_label || 'value', value: typeof v === 'number' ? fmt(v) : 'no data' }] },
      });
      if (showValues && typeof v === 'number') items.push({ t: 'text', x: x + cw / 2, y: y + ch / 2, s: compact(v), size: 11, c: inkOn(fill), a: 'center', b: 'middle', fit: cw - 6 });
    });
  });
  const gridBottom = plot.y + rows.length * ch;
  const xl = columns.map((c, i) => ({ x: plot.x + (i + 0.5) * cw, label: c }));
  if (!rotate) drawXLabels(fig, plot, xl, { baseline: false, title: args.x_axis_label, y: gridBottom });
  else {
    let step = 1;
    while (cw * step < 13) step++;
    xl.forEach((t, i) => {
      if (i % step) return;
      items.push({ t: 'text', x: t.x, y: gridBottom + 8, s: t.label, size: 11, c: theme.textSecondary, a: 'right', b: 'middle', rot: -Math.PI / 4, max: 110 });
    });
    if (args.x_axis_label) items.push({ t: 'text', x: plot.x + plot.w / 2, y: plot.y + plot.h + bottom - 16, s: args.x_axis_label, size: 12, c: theme.textSecondary, a: 'center', b: 'top' });
  }
  if (args.y_axis_label) items.push({ t: 'text', x: 14, y: plot.y + Math.min(plot.h, rows.length * ch) / 2, s: args.y_axis_label, size: 12, c: theme.textSecondary, a: 'center', b: 'top', rot: -Math.PI / 2 });
  if (flat.some((v) => v == null)) notes.push('Cells without a value are drawn faint grey ("no data").');
  addTable(fig, [''].concat(columns), rows.map((r, j) => [r].concat(values[j].map((v) => (typeof v === 'number' ? fmt(v) : '')))), 'Values');
  return { fig, notes };
}

// ---- calendar heatmap --------------------------------------------------------------------------

const DAY = 86400000;

/** Day cells grouped into weeks: shared by the 2D figure and the 3D bars. */
export function calendarDays(args) {
  const tz = args.timezone || 'UTC';
  const byDay = new Map();
  args.days.forEach((d, i) => {
    const t = toTimestamp(d.date, tz, `days[${i}].date`);
    const wall = timeApi.toWall(t, tz);
    const day = Math.floor(wall / DAY) * DAY;
    byDay.set(day, (byDay.get(day) || 0) + (d.value ?? 0));
  });
  const keys = [...byDay.keys()].sort((a, b) => a - b);
  need(keys.length, 'There are no days.');
  need((keys[keys.length - 1] - keys[0]) / DAY <= 366 * 5, 'The days span more than five years; a calendar heatmap fits up to five.');
  const mondayFirst = (args.week_start || 'monday') === 'monday';
  const weekday = (day) => {
    const w = new Date(day).getUTCDay();
    return mondayFirst ? (w + 6) % 7 : w;
  };
  const years = [...new Set(keys.map((d) => new Date(d).getUTCFullYear()))].sort();
  const fullYear = args.range !== 'data';
  const spans = years.map((y) => {
    const first = fullYear ? Date.UTC(y, 0, 1) : Math.max(Date.UTC(y, 0, 1), keys[0]);
    const last = fullYear ? Date.UTC(y, 11, 31) : Math.min(Date.UTC(y, 11, 31), keys[keys.length - 1]);
    const startWeek = first - weekday(first) * DAY;
    return { year: y, first, last, startWeek, weeks: Math.floor((last - startWeek) / DAY / 7) + 1 };
  });
  return { byDay, spans, weekday, mondayFirst, tz };
}

const WEEKDAYS_MON = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAYS_SUN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function calendarHeatmap(args, theme) {
  const notes = [];
  const cal = calendarDays(args);
  const values = [...cal.byDay.values()];
  const scale = valueColors(values, theme, { ...args, color_min: args.color_min ?? Math.min(0, ...values) });
  const { fig, plot } = startFigure(args, theme);
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  colorScaleLegend(fig, plot, { min: scale.min, max: scale.max, color: scale.color, fmt: (v) => compact(v, args.value_prefix || '', args.value_suffix || ''), title: args.value_label });
  const labelW = 34;
  const yearW = cal.spans.length > 1 ? 44 : 0;
  const maxWeeks = Math.max(...cal.spans.map((s) => s.weeks));
  const blockGap = 18;
  const monthH = 16;
  const cell = Math.max(4, Math.min((plot.w - labelW - yearW) / maxWeeks, (plot.h - cal.spans.length * (monthH + blockGap)) / (7 * cal.spans.length), 26));
  const gap = cell >= 8 ? 2 : 1;
  const names = cal.mondayFirst ? WEEKDAYS_MON : WEEKDAYS_SUN;
  const items = fig.items;
  const rows = [];
  let y = plot.y;
  for (const sp of cal.spans) {
    const x0 = plot.x + labelW + yearW;
    const top = y + monthH;
    if (yearW) items.push({ t: 'text', x: plot.x, y: top + 3.5 * cell, s: String(sp.year), size: 13, w: 600, c: theme.text, a: 'left', b: 'middle' });
    [1, 3, 5].forEach((d) => items.push({ t: 'text', x: x0 - 6, y: top + (d + 0.5) * cell, s: names[d], size: Math.min(11, cell), c: theme.textSecondary, a: 'right', b: 'middle' }));
    for (let m = 0; m < 12; m++) {
      const first = Date.UTC(sp.year, m, 1);
      if (first > sp.last || Date.UTC(sp.year, m + 1, 0) < sp.first) continue;
      const wk = Math.floor((Math.max(first, sp.first) - sp.startWeek) / DAY / 7);
      items.push({ t: 'text', x: x0 + wk * cell, y: y + monthH - 4, s: MONTHS[m], size: 11, c: theme.textSecondary, a: 'left', b: 'alphabetic' });
    }
    for (let day = sp.first; day <= sp.last; day += DAY) {
      const wk = Math.floor((day - sp.startWeek) / DAY / 7);
      const wd = cal.weekday(day);
      const v = cal.byDay.get(day);
      const has = v != null;
      const fill = has ? scale.color(v) : neutral(theme);
      const label = timeApi.format(day, 'EEE, MMM d, yyyy', 'UTC');
      items.push({
        t: 'rect',
        x: x0 + wk * cell + gap / 2,
        y: top + wd * cell + gap / 2,
        w: cell - gap,
        h: cell - gap,
        r: Math.min(2, cell / 5),
        fill: has ? fill : alpha(fill, 0.45),
        tip: { title: label, rows: [{ color: fill, label: args.value_label || 'value', value: has ? fmt(v) : 'no data' }] },
      });
      if (has) rows.push([timeApi.format(day, 'yyyy-MM-dd', 'UTC'), fmt(v)]);
    }
    // Month boundaries: a thin line where a new month starts.
    y = top + 7 * cell + blockGap;
  }
  if (cell <= 4) notes.push('The date range is long for this width; make the chart wider for bigger day cells.');
  addTable(fig, ['Day', args.value_label ? args.value_label[0].toUpperCase() + args.value_label.slice(1) : 'Value'], rows, 'Days');
  return { fig, notes };
}
