// Time and state: status timeline / Gantt, candlestick (OHLC) and
// streamgraph. Each builder returns { fig, notes }.

import { timePrecision, toTimestamp } from './charts.js';
import { timeAxis } from './charts3d.js';
import { timeApi } from './time.js';
import { UP_DOWN } from './theme.js';
import {
  addTable,
  alpha,
  compact,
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
  startFigure,
  statusColor,
  statusLabel,
  statusRole,
  valueAxis,
  yAxisWidth,
} from './figkit.js';

function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm' + (s % 60 ? ' ' + (s % 60) + 's' : '');
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  const d = Math.floor(h / 24);
  return d + 'd' + (h % 24 ? ' ' + (h % 24) + 'h' : '');
}

function timeTicks(axis, X) {
  return axis.ticks.map((t) => ({ x: X(t.value), label: t.label }));
}

// ---- status timeline / Gantt --------------------------------------------------------------

export function timeline(args, theme) {
  const notes = [];
  const tz = args.timezone || 'UTC';
  const items = args.items.map((it, i) => {
    const start = toTimestamp(it.start, tz, `items[${i}].start`);
    const end = it.end == null ? null : toTimestamp(it.end, tz, `items[${i}].end`);
    need(end == null || end >= start, `items[${i}] ends before it starts.`);
    return { ...it, lane: String(it.lane ?? it.label ?? 'Item ' + (i + 1)), start, end, i, role: statusRole(it.status) };
  });
  // Back-to-back segments with the same status in a lane are drawn as one.
  if (items.some((it) => it.status != null) && args.merge !== false) {
    const merged = [];
    const sorted = items.slice().sort((a, b) => (a.lane < b.lane ? -1 : a.lane > b.lane ? 1 : a.start - b.start));
    for (const it of sorted) {
      const prev = merged[merged.length - 1];
      if (prev && prev.lane === it.lane && prev.end != null && it.end != null && prev.end === it.start && String(prev.status) === String(it.status) && !prev.label && !it.label) prev.end = it.end;
      else merged.push({ ...it });
    }
    items.length = 0;
    items.push(...merged.sort((a, b) => a.i - b.i));
  }
  const lanes = args.lanes ? args.lanes.map(String) : [...new Set(items.map((it) => it.lane))];
  for (const it of items) if (!lanes.includes(it.lane)) lanes.push(it.lane);
  need(lanes.length <= 200, `There are ${lanes.length} lanes; the limit is 200.`);
  const now = args.now === true ? Date.now() : args.now ? toTimestamp(args.now, tz, 'now') : null;
  // Colour: status words map to the status palette; otherwise by group.
  const byStatus = items.some((it) => it.status != null);
  let legendItems = [];
  let colorOf;
  if (byStatus) {
    const unknown = [...new Set(items.filter((it) => it.status != null && !it.role).map((it) => String(it.status)))];
    const roles = ['good', 'warning', 'serious', 'critical'].filter((r) => items.some((it) => it.role === r));
    // Legend names come from the caller's words for each role.
    const words = {};
    for (const it of items) if (it.role && !words[it.role]) words[it.role] = String(it.status);
    legendItems = roles.map((r) => ({ key: 'st:' + r, label: words[r] ? words[r][0].toUpperCase() + words[r].slice(1) : statusLabel(r), color: statusColor(r) }));
    for (const u of unknown) legendItems.push({ key: 'st:?' + u, label: u, color: neutral(theme) });
    if (unknown.length) notes.push(`Status ${unknown.map((u) => `"${u}"`).join(', ')} is not one the chart knows (e.g. up, degraded, down, maintenance → good, warning, critical), so it is drawn grey.`);
    colorOf = (it) => it.color || (it.role ? statusColor(it.role) : neutral(theme));
  } else {
    const groups = items.map((it) => String(it.group ?? ''));
    const hasGroups = groups.some((g) => g);
    const map = groupColors(groups.map((g) => g || 'Other'), theme, notes, 'groups');
    if (hasGroups) legendItems = [...map.keys()].map((g) => ({ key: 'gr:' + g, label: g, color: map.get(g) }));
    colorOf = (it) => it.color || (hasGroups ? map.get(String(it.group ?? '') || 'Other') : theme.series[0]);
  }
  const keyOf = (it) => (byStatus ? (it.role ? 'st:' + it.role : it.status != null ? 'st:?' + it.status : undefined) : it.group != null ? 'gr:' + it.group : undefined);
  const { fig, plot } = startFigure(args, theme, { legendItems, legendAuto: legendItems.length > 0 });
  const times = items.flatMap((it) => (it.end != null ? [it.start, it.end] : [it.start])).concat(now != null ? [now] : []);
  const t0 = Math.min(...times);
  const t1 = Math.max(...times);
  // Milestones at the very ends need room for their diamond and name.
  const padT = items.some((it) => it.end == null) ? (t1 - t0) * 0.04 : 0;
  const min = args.start != null ? toTimestamp(args.start, tz, 'start') : t0 - padT;
  const max = args.end != null ? toTimestamp(args.end, tz, 'end') : t1 + padT;
  need(max > min, 'The timeline needs a time range longer than zero: give items with different times, or "start" and "end".');
  const axis = timeAxis([min, max], tz, { min, max, title: args.x_axis_label, format: args.time_format, count: Math.max(4, Math.floor((plot.w - 180) / 90)) });
  const laneW = Math.min(170, Math.max(...lanes.map((l) => measure(l)))) + 14;
  plot.x += laneW;
  plot.w -= laneW + 8;
  plot.h -= 28 + (args.x_axis_label ? 20 : 0);
  const rowH = Math.min(36, plot.h / lanes.length);
  plot.h = rowH * lanes.length;
  const barH = Math.max(3, Math.min(20, rowH * 0.62));
  const X = linear(min, max, plot.x, plot.x + plot.w);
  const f = fig.items;
  // Gridlines at the time ticks, lane stripes, lane names.
  for (const t of axis.ticks) f.push({ t: 'line', x1: X(t.value), y1: plot.y, x2: X(t.value), y2: plot.y + plot.h, c: theme.grid });
  lanes.forEach((l, j) => {
    if (j % 2 === 1) f.push({ t: 'rect', x: plot.x, y: plot.y + j * rowH, w: plot.w, h: rowH, fill: alpha(theme.textSecondary, 0.05) });
    f.push({ t: 'text', x: plot.x - 10, y: plot.y + (j + 0.5) * rowH, s: l, size: Math.min(12, Math.max(9, rowH - 4)), c: theme.textSecondary, a: 'right', b: 'middle', max: laneW - 14 });
  });
  drawXLabels(fig, plot, timeTicks(axis, X), { title: args.x_axis_label });
  const precision = timePrecision(times, tz);
  const when = (t) => timeApi.format(t, precision.format, tz);
  const table = [];
  for (const it of items) {
    const j = lanes.indexOf(it.lane);
    const cy = plot.y + (j + 0.5) * rowH;
    const color = colorOf(it);
    const rows = [{ color, label: 'start', value: when(it.start) }];
    if (it.end != null) rows.push({ color, label: 'end', value: when(it.end) }, { color, label: 'duration', value: duration(it.end - it.start) });
    if (it.status != null) rows.push({ color, label: 'status', value: String(it.status) });
    else if (it.group != null) rows.push({ color, label: 'group', value: String(it.group) });
    const tip = { title: it.label ? it.lane + ' · ' + it.label : it.lane, rows };
    const key = keyOf(it);
    if (it.end == null) {
      // A milestone: a diamond.
      const x = X(it.start);
      const r = Math.min(7, barH / 1.6);
      f.push({ t: 'path', d: [['M', x, cy - r], ['L', x + r, cy], ['L', x, cy + r], ['L', x - r, cy], ['Z']], fill: color, stroke: theme.surface, lw: 1.5, key, tip });
      if (it.label && rowH >= 14) {
        const room = plot.x + plot.w - (x + r + 4);
        const tw = Math.min(160, measure(it.label, 11));
        const leftSide = room < tw;
        f.push({ t: 'text', x: leftSide ? x - r - 4 : x + r + 4, y: cy, s: it.label, size: 11, c: theme.text, a: leftSide ? 'right' : 'left', b: 'middle', max: 160, halo: theme.surface, key });
      }
    } else {
      const x0 = Math.max(plot.x, X(it.start));
      const x1 = Math.min(plot.x + plot.w, X(it.end));
      if (x1 < plot.x || x0 > plot.x + plot.w) continue;
      const w = Math.max(1.5, x1 - x0);
      f.push({ t: 'rect', x: x0, y: cy - barH / 2, w, h: barH, r: Math.min(4, w / 2, barH / 2), fill: color, key, tip });
      if (it.label && w > 30 && barH >= 12) f.push({ t: 'text', x: x0 + 6, y: cy, s: it.label, size: 11, w: 500, c: inkOn(color), b: 'middle', max: w - 10, fit: w - 10, key });
    }
    table.push([it.lane, it.label || '', when(it.start), it.end != null ? when(it.end) : '', it.end != null ? duration(it.end - it.start) : 'milestone', it.status ?? it.group ?? '']);
  }
  if (now != null && now >= min && now <= max) {
    const x = X(now);
    f.push({ t: 'line', x1: x, y1: plot.y - 4, x2: x, y2: plot.y + plot.h, c: theme.text, lw: 1.5, dash: [4, 3] });
    f.push({ t: 'text', x, y: plot.y - 6, s: 'Now', size: 11, w: 600, c: theme.text, a: 'center', b: 'bottom' });
  }
  // Time in each status per lane, for status timelines.
  if (byStatus) {
    const stats = lanes.map((l) => {
      const mine = items.filter((it) => it.lane === l && it.end != null);
      const total = mine.reduce((a, it) => a + (it.end - it.start), 0);
      const good = mine.filter((it) => it.role === 'good').reduce((a, it) => a + (it.end - it.start), 0);
      return [l, duration(total), total ? Math.round((good / total) * 10000) / 100 + '%' : ''];
    });
    addTable(fig, ['Lane', 'Time covered', 'Share good'], stats, 'Summary by lane');
  }
  addTable(fig, ['Lane', 'Label', 'Start', 'End', 'Duration', byStatus ? 'Status' : 'Group'], table, 'Items');
  return { fig, notes };
}

// ---- candlestick -------------------------------------------------------------------------------

export function candlestick(args, theme) {
  const notes = [];
  const tz = args.timezone || 'UTC';
  const bars = args.points
    .map((p, i) => {
      need(p.high >= Math.max(p.open, p.close, p.low) && p.low <= Math.min(p.open, p.close), `points[${i}]: high must be the highest of open/high/low/close and low the lowest.`);
      return { ...p, t: toTimestamp(p.time, tz, `points[${i}].time`) };
    })
    .sort((a, b) => a.t - b.t);
  const ud = UP_DOWN[theme.name];
  const mas = (args.moving_averages || []).filter((n) => n >= 2 && n < bars.length).slice(0, 3);
  const maColors = [theme.series[0], theme.series[6], theme.series[3]];
  const legendItems = [
    { key: 'up', label: 'Up (close ≥ open)', color: ud.up, shape: 'ring', toggle: false },
    { key: 'down', label: 'Down', color: ud.down, toggle: false },
    ...mas.map((n, i) => ({ key: 'ma' + n, label: n + '-period average', color: maColors[i], shape: 'line' })),
  ];
  const { fig, plot } = startFigure(args, theme, { legendItems, legendAuto: true });
  const hasVolume = bars.some((b) => typeof b.volume === 'number');
  const lo = Math.min(...bars.map((b) => b.low));
  const hi = Math.max(...bars.map((b) => b.high));
  const axis = valueAxis(lo, hi, { min: args.y_min, max: args.y_max, prefix: args.value_prefix, suffix: args.value_suffix, title: args.y_axis_label });
  const left = yAxisWidth(axis, args.y_axis_label);
  plot.x += left;
  plot.w -= left + 6;
  plot.h -= 28 + (args.x_axis_label ? 20 : 0);
  const volH = hasVolume ? Math.round(plot.h * 0.2) : 0;
  const price = { ...plot, h: plot.h - (volH ? volH + 12 : 0) };
  const Y = linear(axis.min, axis.max, price.y + price.h, price.y);
  drawYAxis(fig, price, axis, Y, { title: args.y_axis_label });
  // Candles sit in equal slots: gaps such as weekends are skipped.
  const slot = plot.w / bars.length;
  const Xc = (i) => plot.x + (i + 0.5) * slot;
  const bodyW = Math.max(1, Math.min(slot * 0.68, 16));
  const precision = timePrecision(bars.map((b) => b.t), tz);
  const tickFormat = precision.minUnit === 'day' || precision.minUnit === 'month' || precision.minUnit === 'year' ? 'MMM d' : 'MMM d HH:mm';
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  const f = fig.items;
  // Ticks: at most one label every ~80 px, preferring month changes.
  const every = Math.max(1, Math.ceil(80 / slot));
  const ticks = [];
  bars.forEach((b, i) => {
    if (i % every === 0) ticks.push({ x: Xc(i), label: timeApi.format(b.t, args.time_format || tickFormat, tz) });
  });
  drawXLabels(fig, plot, ticks, { title: args.x_axis_label, y: plot.y + plot.h, baseline: true });
  let maxVol = 0;
  if (hasVolume) {
    maxVol = Math.max(...bars.map((b) => b.volume || 0));
    f.push({ t: 'text', x: plot.x + 4, y: plot.y + plot.h - volH - 1, s: 'Volume (max ' + compact(maxVol) + ')', size: 11, c: theme.textSecondary, a: 'left', b: 'bottom', halo: theme.surface });
  }
  bars.forEach((b, i) => {
    const up = b.close >= b.open;
    const color = up ? ud.up : ud.down;
    const x = Xc(i);
    const prev = i ? bars[i - 1].close : null;
    const rows = [
      { color, label: 'open', value: fmt(b.open) },
      { color, label: 'high', value: fmt(b.high) },
      { color, label: 'low', value: fmt(b.low) },
      { color, label: 'close', value: fmt(b.close) },
    ];
    if (prev) rows.push({ color, label: 'change', value: (b.close >= prev ? '+' : '−') + Math.abs(Math.round(((b.close - prev) / prev) * 10000) / 100) + '%' });
    if (typeof b.volume === 'number') rows.push({ color, label: 'volume', value: plain(b.volume) });
    f.push({ t: 'hit', x: x - slot / 2, y: plot.y, w: slot, h: plot.h, guide: { x, y0: plot.y, y1: plot.y + plot.h }, tip: { title: timeApi.format(b.t, precision.format, tz), rows } });
    f.push({ t: 'line', x1: x, y1: Y(b.high), x2: x, y2: Y(b.low), c: color, lw: 1 });
    const top = Y(Math.max(b.open, b.close));
    const h = Math.max(1, Math.abs(Y(b.open) - Y(b.close)));
    f.push({ t: 'rect', x: x - bodyW / 2, y: top, w: bodyW, h, r: bodyW > 6 ? 1.5 : 0, fill: up ? theme.surface : color, stroke: up ? color : null, lw: 1.25 });
    if (hasVolume && b.volume) {
      const vh = (b.volume / maxVol) * volH;
      f.push({ t: 'rect', x: x - bodyW / 2, y: plot.y + plot.h - vh, w: bodyW, h: vh, fill: alpha(color, 0.45) });
    }
  });
  mas.forEach((n, k) => {
    const d = [];
    let sum = 0;
    bars.forEach((b, i) => {
      sum += b.close;
      if (i >= n) sum -= bars[i - n].close;
      if (i >= n - 1) d.push([d.length ? 'L' : 'M', Xc(i), Y(sum / n)]);
    });
    f.push({ t: 'path', d, stroke: maColors[k], lw: 1.75, key: 'ma' + n });
  });
  fig.items = f.filter((it) => it.t === 'hit').concat(f.filter((it) => it.t !== 'hit'));
  addTable(
    fig,
    ['Time', 'Open', 'High', 'Low', 'Close', ...(hasVolume ? ['Volume'] : [])],
    bars.map((b) => [timeApi.format(b.t, precision.format, tz), fmt(b.open), fmt(b.high), fmt(b.low), fmt(b.close), ...(hasVolume ? [plain(b.volume)] : [])]),
    'Prices'
  );
  notes.push('Candles are spaced evenly, one per sample, so gaps such as weekends do not leave holes. Up candles are hollow, down candles filled.');
  return { fig, notes };
}

// ---- streamgraph ---------------------------------------------------------------------------------

// Monotone-ish smooth path through points (Catmull-Rom as cubic Beziers).
function smoothPath(pts, start) {
  const d = start ? [['M', ...pts[0]]] : [['L', ...pts[0]]];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const k = 1 / 6;
    d.push(['C', p1[0] + (p2[0] - p0[0]) * k, p1[1] + (p2[1] - p0[1]) * k, p2[0] - (p3[0] - p1[0]) * k, p2[1] - (p3[1] - p1[1]) * k, p2[0], p2[1]]);
  }
  return d;
}

export function streamgraph(args, theme) {
  const notes = [];
  const tz = args.timezone || 'UTC';
  const n = args.labels.length;
  args.datasets.forEach((ds) => need(ds.data.length === n, `Dataset "${ds.label}" has ${ds.data.length} values but there are ${n} labels.`));
  need(n >= 2, 'A streamgraph needs at least two points along the time axis.');
  const xs = args.time_axis ? args.labels.map((l, i) => toTimestamp(l, tz, `labels[${i}]`)) : args.labels.map((_, i) => i);
  if (args.time_axis) for (let i = 1; i < n; i++) need(xs[i] > xs[i - 1], 'With time_axis, labels must be in increasing time order.');
  const offset = args.offset || 'wiggle';
  const series = args.datasets.map((ds) => ({ label: ds.label, color: ds.color, v: ds.data.map((x) => Math.max(0, x ?? 0)) }));
  if (args.datasets.some((ds) => ds.data.some((x) => x != null && x < 0))) notes.push('Negative values cannot be stacked in a stream and were drawn as zero.');
  const colors = groupColors(series.map((s) => s.label), theme, notes, 'series', new Map(series.map((s) => [s.label, s.v.reduce((a, b) => a + b, 0)])));
  series.forEach((s) => (s.color = s.color || colors.get(s.label)));
  // Wiggle puts the biggest streams in the middle and the rest outside.
  let order = series.map((_, i) => i);
  if (offset === 'wiggle' || offset === 'silhouette') {
    const totals = series.map((s) => s.v.reduce((a, b) => a + b, 0));
    const byPeak = order.slice().sort((a, b) => series[a].v.indexOf(Math.max(...series[a].v)) - series[b].v.indexOf(Math.max(...series[b].v)));
    const top = [];
    const bottom = [];
    let tt = 0;
    let tb = 0;
    for (const i of byPeak) {
      if (tt < tb) {
        top.push(i);
        tt += totals[i];
      } else {
        bottom.push(i);
        tb += totals[i];
      }
    }
    order = bottom.reverse().concat(top);
  }
  const sums = xs.map((_, k) => series.reduce((a, s) => a + s.v[k], 0));
  const base = new Array(n).fill(0);
  if (offset === 'silhouette') for (let k = 0; k < n; k++) base[k] = -sums[k] / 2;
  if (offset === 'wiggle') {
    // Byron & Wattenberg: minimise the weighted wiggle of every layer.
    let y = 0;
    base[0] = 0;
    for (let k = 1; k < n; k++) {
      let s1 = 0;
      let s2 = 0;
      for (let oi = 0; oi < order.length; oi++) {
        const s = series[order[oi]];
        const dv = s.v[k] - s.v[k - 1];
        let s3 = dv / 2;
        for (let oj = 0; oj < oi; oj++) {
          const t = series[order[oj]];
          s3 += t.v[k] - t.v[k - 1];
        }
        s1 += s.v[k];
        s2 += dv === 0 && s3 === 0 ? 0 : s3 * s.v[k];
      }
      y -= s1 ? s2 / s1 : 0;
      base[k] = y;
    }
    // Centre the whole stream vertically.
    const mid = xs.map((_, k) => base[k] + sums[k] / 2);
    const shift = mid.reduce((a, b) => a + b, 0) / n;
    for (let k = 0; k < n; k++) base[k] -= shift;
  }
  const layers = [];
  const cur = base.slice();
  for (const i of order) {
    const s = series[i];
    const y0 = cur.slice();
    const y1 = cur.map((c, k) => (offset === 'expand' ? c + (sums[k] ? s.v[k] / sums[k] : 0) : c + s.v[k]));
    layers[i] = { y0, y1 };
    for (let k = 0; k < n; k++) cur[k] = y1[k];
  }
  const legendItems = series.map((s) => ({ key: 's:' + s.label, label: s.label, color: s.color, toggle: false }));
  const { fig, plot } = startFigure(args, theme, { legendItems, legendAuto: series.length > 1 });
  const showAxis = offset === 'zero' || offset === 'expand';
  const lo = Math.min(...layers.map((l) => Math.min(...l.y0)));
  const hi = Math.max(...layers.map((l) => Math.max(...l.y1)));
  const axis = showAxis ? valueAxis(0, offset === 'expand' ? 1 : hi, { zero: true, prefix: offset === 'expand' ? '' : args.value_prefix, suffix: offset === 'expand' ? '' : args.value_suffix, title: args.y_axis_label }) : null;
  if (axis && offset === 'expand') axis.ticks.forEach((t) => (t.label = Math.round(t.value * 100) + '%'));
  if (axis) {
    const left = yAxisWidth(axis, args.y_axis_label);
    plot.x += left;
    plot.w -= left + 6;
  }
  plot.h -= 28 + (args.x_axis_label ? 20 : 0);
  const X = linear(xs[0], xs[n - 1], plot.x, plot.x + plot.w);
  const Y = axis ? linear(axis.min, axis.max, plot.y + plot.h, plot.y) : linear(lo, hi, plot.y + plot.h - 4, plot.y + 4);
  if (axis) drawYAxis(fig, plot, axis, Y, { title: args.y_axis_label });
  const tAxis = args.time_axis ? timeAxis(xs, tz, { format: args.time_format, count: Math.max(4, Math.floor(plot.w / 100)) }) : null;
  const ticks = tAxis ? tAxis.ticks.filter((t) => t.value >= xs[0] && t.value <= xs[n - 1]).map((t) => ({ x: X(t.value), label: t.label })) : args.labels.map((l, i) => ({ x: X(i), label: l }));
  drawXLabels(fig, plot, ticks, { title: args.x_axis_label, baseline: showAxis });
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  for (const i of order) {
    const s = series[i];
    const top = xs.map((x, k) => [X(x), Y(layers[i].y1[k])]);
    const bot = xs.map((x, k) => [X(x), Y(layers[i].y0[k])]).reverse();
    const d = smoothPath(top, true).concat(smoothPath(bot, false), [['Z']]);
    fig.items.push({ t: 'path', d, fill: s.color, stroke: theme.surface, lw: 0.75, grp: ['s' + i], fk: 's' + i, tip: { title: s.label, rows: [{ color: s.color, label: 'total', value: fmt(s.v.reduce((a, b) => a + b, 0)) }] } });
  }
  // Each stream is named at its thickest point, where it fits.
  for (const i of order) {
    const s = series[i];
    let best = 0;
    for (let k = 1; k < n; k++) if (layers[i].y1[k] - layers[i].y0[k] > layers[i].y1[best] - layers[i].y0[best]) best = k;
    const thick = Math.abs(Y(layers[i].y0[best]) - Y(layers[i].y1[best]));
    if (thick < 15) continue;
    const x = Math.min(Math.max(X(xs[best]), plot.x + 40), plot.x + plot.w - 40);
    fig.items.push({ t: 'text', x, y: (Y(layers[i].y0[best]) + Y(layers[i].y1[best])) / 2, s: s.label, size: 12, w: 600, c: inkOn(s.color), a: 'center', b: 'middle', max: 140, grp: ['s' + i] });
  }
  const precision = args.time_axis ? timePrecision(xs, tz) : null;
  const label = (k) => (args.time_axis ? timeApi.format(xs[k], precision.format, tz) : args.labels[k]);
  // Hover columns list every series at that point, largest first.
  for (let k = 0; k < n; k++) {
    const x0 = k === 0 ? plot.x : (X(xs[k - 1]) + X(xs[k])) / 2;
    const x1 = k === n - 1 ? plot.x + plot.w : (X(xs[k]) + X(xs[k + 1])) / 2;
    const rows = series
      .map((s) => ({ color: s.color, label: s.label, value: fmt(s.v[k]), raw: s.v[k] }))
      .sort((a, b) => b.raw - a.raw)
      .map(({ color, label: l, value }) => ({ color, label: l, value }));
    rows.push({ color: theme.textSecondary, label: 'total', value: fmt(sums[k]) });
    fig.items.unshift({ t: 'hit', x: x0, y: plot.y, w: x1 - x0, h: plot.h, guide: { x: X(xs[k]), y0: plot.y, y1: plot.y + plot.h }, tip: { title: label(k), rows } });
  }
  // The stream paths also have tips; move the column hits above them so the
  // per-point values win over the series total.
  fig.items = fig.items.filter((it) => it.t !== 'hit').concat(fig.items.filter((it) => it.t === 'hit'));
  if (!showAxis) notes.push('A streamgraph has no value axis: thickness shows each series. Hover for exact values, or set offset "zero" for a plain stacked area with an axis.');
  addTable(fig, [args.time_axis ? 'Time' : ''].concat(series.map((s) => s.label)), xs.map((_, k) => [label(k)].concat(series.map((s) => fmt(s.v[k])))), 'Values');
  return { fig, notes };
}
