// Shared pieces for the 2D figure builders: text measuring, the header and
// legend, colours (categorical with folding, sequential and diverging
// ramps, status), axes, and tables. A figure is plain JSON that render2d.js
// draws.

import { createCanvas } from '@napi-rs/canvas';
import { color as parseColor } from 'chart.js/helpers';
import { ChartInputError, resolveLegend, wrapText } from './charts.js';
import { formatValue, valueAxis } from './charts3d.js';
import { serverFontFamily } from './render.js';
import { DIVERGING, NEUTRAL, SEQUENTIAL, STATUS, STATUS_LABELS, STATUS_WORDS } from './theme.js';

export { ChartInputError, formatValue, valueAxis };

// ---- text -----------------------------------------------------------------------

const probe = createCanvas(4, 4).getContext('2d');

/** Width of `text` in CSS pixels at the given size and weight. */
export function measure(text, size = 12, weight = 400) {
  probe.font = `${weight} ${size}px ${serverFontFamily()}`;
  return probe.measureText(String(text)).width;
}

export function truncateTo(text, max, size = 12, weight = 400) {
  text = String(text);
  if (measure(text, size, weight) <= max) return text;
  let s = text;
  while (s.length > 1 && measure(s + '…', size, weight) > max) s = s.slice(0, -1);
  return s + '…';
}

// ---- colour -----------------------------------------------------------------------

export const hex = (c) => parseColor(c).hexString().slice(0, 7);

export function mix(a, b, t) {
  const x = parseColor(a).rgb;
  const y = parseColor(b).rgb;
  const c = (k) => Math.round(x[k] + (y[k] - x[k]) * t);
  return parseColor(`rgb(${c('r')}, ${c('g')}, ${c('b')})`).hexString().slice(0, 7);
}

export function alpha(color, a) {
  return parseColor(color).alpha(a).rgbString();
}

/** Text colour for a label set inside `fill`. */
export function inkOn(fill) {
  const { r, g, b } = parseColor(fill).rgb;
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.4 ? '#0b0b0b' : '#ffffff';
}

export const neutral = (theme) => NEUTRAL[theme.name];

/**
 * Colours for a list of group names, in fixed palette order. Past eight the
 * smallest groups fold into one neutral "Other" (a ninth hue is never
 * invented). `sizes` (name -> weight) decides which groups keep a colour.
 */
export function groupColors(names, theme, notes, what = 'groups', sizes = null, explicit = {}) {
  const list = [...new Set(names)];
  const map = new Map();
  const limit = theme.series.length;
  let keep = list;
  if (list.length > limit) {
    const ranked = sizes ? list.slice().sort((a, b) => (sizes.get(b) || 0) - (sizes.get(a) || 0)) : list;
    keep = ranked.slice(0, limit - 1);
    notes.push(`${list.length} ${what}: the palette has ${limit} distinct colours, so the ${keep.length} largest keep their own and the other ${list.length - keep.length} share a grey "Other".`);
  }
  keep.forEach((name, i) => map.set(name, explicit[name] || theme.series[list.length > limit ? i : list.indexOf(name)]));
  for (const name of list) if (!map.has(name)) map.set(name, explicit[name] || neutral(theme));
  map.folded = list.length > limit;
  return map;
}

/** Sequential colour for t in 0..1 (one hue, light to dark; reversed on dark). */
export function sequential(theme, t) {
  const ramp = SEQUENTIAL[theme.name];
  const x = Math.max(0, Math.min(1, t)) * (ramp.length - 1);
  const i = Math.min(Math.floor(x), ramp.length - 2);
  return mix(ramp[i], ramp[i + 1], x - i);
}

/** Diverging colour for t in -1..1 (0 is the neutral midpoint). */
export function diverging(theme, t) {
  const d = DIVERGING[theme.name];
  if (!(Math.abs(t) > 1e-9)) return d.mid;
  const arm = t < 0 ? [d.mid].concat(d.low.slice().reverse()) : [d.mid].concat(d.high);
  const x = Math.min(1, Math.abs(t)) * (arm.length - 1);
  const i = Math.min(Math.floor(x), arm.length - 2);
  return mix(arm[i], arm[i + 1], x - i);
}

/** Maps a caller's status word to one of the four roles, or null. */
export function statusRole(word) {
  if (word == null) return null;
  return STATUS_WORDS[String(word).trim().toLowerCase()] || null;
}
export const statusColor = (role) => STATUS[role];
export const statusLabel = (role) => STATUS_LABELS[role];

// ---- numbers ----------------------------------------------------------------------

/** 1,284 / 12.9K / 4.2M: short numbers for labels on small marks. */
export function compact(v, prefix = '', suffix = '') {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '';
  const abs = Math.abs(v);
  const sign = v < 0 ? '−' : '';
  const units = [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e4, 'K'],
  ];
  for (const [div, unit] of units) {
    if (abs >= div) {
      const d = unit === 'K' ? 1e3 : div;
      const n = abs / d;
      return sign + prefix + n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 1 : 0 }) + unit + suffix;
    }
  }
  return sign + prefix + abs.toLocaleString('en-US', { maximumFractionDigits: abs < 10 ? 2 : 1 }) + suffix;
}

export const plain = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 4 }) : '');

export function fmtFor(args) {
  return (v) => formatValue(v, args.value_prefix || '', args.value_suffix || '');
}

// ---- the frame: header, legend, plot area -------------------------------------------

/**
 * Starts a figure: background, title, subtitle and (optionally) a legend.
 * legendItems: [{key, label, color, shape, toggle}]. Returns {fig, plot}.
 */
export function startFigure(args, theme, { legendItems = [], legendAuto = legendItems.length > 1, legendPosition = 'top' } = {}) {
  const fig = {
    kind: 'figure',
    width: args.width,
    height: args.height,
    background: args.transparent ? null : theme.surface,
    theme: { name: theme.name, surface: theme.surface, text: theme.text, textSecondary: theme.textSecondary, grid: theme.grid, axis: theme.axis },
    items: [],
    tables: [],
  };
  const items = fig.items;
  let y = 20;
  const left = 20;
  if (args.title) {
    for (const line of [].concat(wrapText(args.title, args.width, 8))) {
      items.push({ t: 'text', x: left, y: y + 15, s: line, size: 16, w: 600, c: theme.text, max: args.width - 40 });
      y += 20;
    }
    y += args.subtitle ? 2 : 10;
  }
  if (args.subtitle) {
    for (const line of [].concat(wrapText(args.subtitle, args.width, 6.6))) {
      items.push({ t: 'text', x: left, y: y + 13, s: line, size: 13, c: theme.textSecondary, max: args.width - 40 });
      y += 18;
    }
    y += 10;
  }
  const plot = { x: left, y, w: args.width - left - 20, h: args.height - y - 16 };
  const legend = resolveLegend(args, { display: legendAuto, position: legendPosition });
  if (legend.display && legendItems.length) placeLegend(items, legendItems, plot, legend.position);
  return { fig, plot };
}

function placeLegend(items, entries, plot, position) {
  const widths = entries.map((e) => Math.min(measure(e.label) + 22, 240));
  if (position === 'left' || position === 'right') {
    const colW = Math.min(Math.max(...widths), plot.w * 0.35);
    const totalH = entries.length * 22;
    const x = position === 'right' ? plot.x + plot.w - colW : plot.x;
    entries.forEach((e, i) => {
      items.push({ t: 'legend', key: e.key, s: e.label, c: e.color, shape: e.shape || 'box', x, y: plot.y + Math.max(0, (plot.h - totalH) / 2) + i * 22 + 11, w: colW, toggle: e.toggle });
    });
    plot.w -= colW + 20;
    if (position === 'left') plot.x += colW + 20;
    return;
  }
  let x = plot.x;
  let row = 0;
  const slots = widths.map((w) => {
    if (x > plot.x && x + w > plot.x + plot.w) {
      x = plot.x;
      row++;
    }
    const slot = { x, row, w };
    x += w + 16;
    return slot;
  });
  const height = (row + 1) * 22;
  const top = position === 'bottom' ? plot.y + plot.h - height : plot.y;
  entries.forEach((e, i) => {
    items.push({ t: 'legend', key: e.key, s: e.label, c: e.color, shape: e.shape || 'box', x: slots[i].x, y: top + slots[i].row * 22 + 11, w: slots[i].w, toggle: e.toggle });
  });
  plot.h -= height + 10;
  if (position !== 'bottom') plot.y += height + 10;
}

/** A vertical colour scale (ramp) at the right of the plot. Shrinks the plot. */
export function colorScaleLegend(fig, plot, { min, max, color, fmt, title, steps = 32 }) {
  const items = fig.items;
  const labelW = Math.max(measure(fmt(min), 11), measure(fmt(max), 11));
  const w = 12;
  const total = w + 8 + labelW + 8;
  const x = plot.x + plot.w - total + 8;
  const y0 = plot.y + Math.max(10, plot.h * 0.1) + (title ? 16 : 0);
  const h = Math.max(60, plot.h * 0.7 - (title ? 16 : 0));
  for (let i = 0; i < steps; i++) {
    const t = 1 - i / (steps - 1);
    items.push({ t: 'rect', x, y: y0 + (h * i) / steps, w, h: h / steps + 0.6, fill: color(min + (max - min) * t) });
  }
  items.push({ t: 'text', x: x + w + 6, y: y0, s: fmt(max), size: 11, c: fig.theme.textSecondary, b: 'middle' });
  items.push({ t: 'text', x: x + w + 6, y: y0 + h, s: fmt(min), size: 11, c: fig.theme.textSecondary, b: 'middle' });
  if (title) items.push({ t: 'text', x: x + w, y: y0 - 12, s: title, size: 11, c: fig.theme.textSecondary, a: 'center', max: total + 20 });
  plot.w -= total + 12;
}

// ---- scales and axes ------------------------------------------------------------------

export function linear(d0, d1, r0, r1) {
  const span = d1 - d0 || 1;
  const f = (v) => r0 + ((v - d0) / span) * (r1 - r0);
  f.invert = (p) => d0 + ((p - r0) / (r1 - r0)) * span;
  return f;
}

/** Room a value axis needs on the left for its tick labels and title. */
export function yAxisWidth(axis, title) {
  return Math.max(...axis.ticks.map((t) => measure(t.label)), 10) + 10 + (title ? 20 : 0);
}

/** Gridlines and tick labels of a vertical value axis at plot's left. */
export function drawYAxis(fig, plot, axis, y, { title, grid = true } = {}) {
  const items = fig.items;
  const th = fig.theme;
  for (const t of axis.ticks) {
    const py = y(t.value);
    if (grid) items.push({ t: 'line', x1: plot.x, y1: py, x2: plot.x + plot.w, y2: py, c: t.value === 0 && axis.min < 0 ? th.axis : th.grid });
    items.push({ t: 'text', x: plot.x - 8, y: py, s: t.label, size: 12, c: th.textSecondary, a: 'right', b: 'middle' });
  }
  if (title) {
    const w = Math.max(...axis.ticks.map((t) => measure(t.label)), 10);
    items.push({ t: 'text', x: plot.x - w - 18, y: plot.y + plot.h / 2, s: title, size: 12, c: th.textSecondary, a: 'center', b: 'bottom', rot: -Math.PI / 2, max: plot.h });
  }
}

/** Tick labels under the plot, thinned so neighbours never overlap. */
export function drawXLabels(fig, plot, ticks, { title, baseline = true, y: yAt } = {}) {
  const items = fig.items;
  const th = fig.theme;
  const y = yAt ?? plot.y + plot.h;
  if (baseline) items.push({ t: 'line', x1: plot.x, y1: y, x2: plot.x + plot.w, y2: y, c: th.axis });
  let last = -Infinity;
  const widths = ticks.map((t) => measure(t.label));
  const maxW = Math.max(...widths, 0);
  let step = 1;
  if (ticks.length > 1) {
    const gap = Math.abs(ticks[ticks.length - 1].x - ticks[0].x) / (ticks.length - 1);
    while (step < ticks.length && gap * step < maxW + 12) step++;
  }
  ticks.forEach((t, i) => {
    if (i % step) return;
    // Labels at the very ends are nudged inside the figure.
    const x = Math.max(widths[i] / 2 + 4, Math.min(fig.width - widths[i] / 2 - 4, t.x));
    if (x - widths[i] / 2 < last + 6) return;
    last = x + widths[i] / 2;
    items.push({ t: 'text', x, y: y + 8, s: t.label, size: 12, w: t.bold ? 600 : 400, c: th.textSecondary, a: 'center', b: 'top' });
  });
  if (title) items.push({ t: 'text', x: plot.x + plot.w / 2, y: y + 30, s: title, size: 12, c: th.textSecondary, a: 'center', b: 'top', max: plot.w });
}

/** Category labels down the left of a plot (lanes, rows). Returns nothing. */
export function drawRowLabels(fig, plot, rows, { max = 160 } = {}) {
  for (const r of rows) {
    fig.items.push({ t: 'text', x: plot.x - 10, y: r.y, s: r.label, size: 12, c: fig.theme.textSecondary, a: 'right', b: 'middle', max });
  }
}

// ---- tables ---------------------------------------------------------------------------

export function addTable(fig, header, rows, caption) {
  fig.tables.push({ caption: caption || '', header, rows: rows.slice(0, 5000) });
}

// ---- input checks ---------------------------------------------------------------------

export function need(condition, message) {
  if (!condition) throw new ChartInputError(message);
}
