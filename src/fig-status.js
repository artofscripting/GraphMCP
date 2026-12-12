// Monitoring figures: meters and dial gauges, and stat tiles (headline
// numbers with a change and a sparkline). Each builder returns { fig, notes }.

import { DELTA_TEXT, STATUS_LABELS } from './theme.js';
import {
  addTable,
  compact,
  measure,
  mix,
  need,
  plain,
  startFigure,
  statusColor,
  statusRole,
} from './figkit.js';

// ---- thresholds ---------------------------------------------------------------------

/** The status role of a meter value: from its thresholds or its status word. */
function roleOf(item) {
  if (item.status != null) return statusRole(item.status);
  const lowerIsWorse = item.higher_is_better === true;
  const past = (limit) => limit != null && (lowerIsWorse ? item.value <= limit : item.value >= limit);
  if (past(item.critical)) return 'critical';
  if (past(item.warning)) return 'warning';
  return item.warning != null || item.critical != null ? 'good' : null;
}

function meterColors(theme, role) {
  // The fill carries severity; a normal reading uses the accent. The track is
  // a lighter step of the fill's own colour.
  const fill = role && role !== 'good' ? statusColor(role) : theme.series[0];
  const track = mix(fill, theme.surface, theme.name === 'dark' ? 0.78 : 0.82);
  return { fill, track };
}

function prepareMeters(args) {
  return args.items.map((it, i) => {
    const min = it.min ?? 0;
    const max = it.max ?? 100;
    need(max > min, `items[${i}] ("${it.label}"): max must be above min.`);
    for (const k of ['warning', 'critical']) {
      if (it[k] != null) need(it[k] >= min && it[k] <= max, `items[${i}] ("${it.label}"): ${k} (${it[k]}) is outside min..max.`);
    }
    const prefix = it.prefix ?? args.value_prefix ?? '';
    const suffix = it.suffix ?? args.value_suffix ?? '';
    return { ...it, min, max, prefix, suffix, share: Math.max(0, Math.min(1, (it.value - min) / (max - min))), role: roleOf(it) };
  });
}

function meterTip(m, fill) {
  const fmt = (v) => m.prefix + plain(v) + m.suffix;
  const rows = [
    { color: fill, label: 'value', value: fmt(m.value) },
    { color: fill, label: 'of ' + fmt(m.max), value: Math.round(m.share * 1000) / 10 + '%' },
  ];
  if (m.warning != null) rows.push({ color: statusColor('warning'), label: 'warning at', value: fmt(m.warning) });
  if (m.critical != null) rows.push({ color: statusColor('critical'), label: 'critical at', value: fmt(m.critical) });
  if (m.role) rows.push({ color: statusColor(m.role), label: 'status', value: m.status != null ? String(m.status) : STATUS_LABELS[m.role] });
  return { title: m.label, rows };
}

function meterTable(fig, meters) {
  addTable(
    fig,
    ['Item', 'Value', 'Max', 'Share', 'Warning', 'Critical', 'Status'],
    meters.map((m) => [m.label, m.prefix + plain(m.value) + m.suffix, m.prefix + plain(m.max) + m.suffix, Math.round(m.share * 1000) / 10 + '%', m.warning != null ? plain(m.warning) : '', m.critical != null ? plain(m.critical) : '', m.role ? (m.status != null ? String(m.status) : STATUS_LABELS[m.role]) : '']),
    'Readings'
  );
}

// A small status mark: a filled circle with a glyph, never colour alone.
function statusBadge(items, role, x, y, theme, word) {
  if (!role || role === 'good') return 0;
  const c = statusColor(role);
  items.push({ t: 'circle', x: x + 6, y, r: 6, fill: c });
  items.push({ t: 'text', x: x + 6, y: y + 0.5, s: '!', size: 10, w: 700, c: role === 'warning' ? '#0b0b0b' : '#ffffff', a: 'center', b: 'middle' });
  items.push({ t: 'text', x: x + 16, y, s: word, size: 12, w: 500, c: theme.text, b: 'middle' });
  return 16 + measure(word, 12, 500);
}

// ---- meters (bars) -------------------------------------------------------------------

export function meters(args, theme) {
  const notes = [];
  let list = prepareMeters(args);
  if (args.sort === 'value') list = list.slice().sort((a, b) => b.share - a.share);
  if (args.style === 'dial') return dials(args, theme, list, notes);
  const { fig, plot } = startFigure(args, theme);
  const items = fig.items;
  const labelW = Math.min(plot.w * 0.32, Math.max(...list.map((m) => measure(m.label, 12, 500)))) + 14;
  const valueText = (m) => m.prefix + compact(m.value) + m.suffix;
  // '/ 100%' says nothing a percentage does not.
  const ofMax = (m) => (m.suffix.trim() === '%' && m.max === 100 && m.min === 0 ? '' : ' / ' + compact(m.max) + m.suffix);
  const anyBadge = list.some((m) => m.role && m.role !== 'good');
  const valueW = Math.max(...list.map((m) => measure(valueText(m) + ofMax(m), 12))) + 12 + (anyBadge ? 90 : 0);
  const rowH = Math.max(24, Math.min(44, plot.h / list.length));
  const barH = rowH >= 34 ? 10 : 8;
  const x0 = plot.x + labelW;
  const w = Math.max(40, plot.w - labelW - valueW);
  list.forEach((m, i) => {
    const cy = plot.y + i * rowH + rowH / 2;
    const { fill, track } = meterColors(theme, m.role);
    const tip = meterTip(m, fill);
    items.push({ t: 'hit', x: plot.x, y: cy - rowH / 2, w: plot.w, h: rowH, tip });
    items.push({ t: 'text', x: plot.x, y: cy, s: m.label, size: 12, w: 500, c: theme.text, b: 'middle', max: labelW - 12 });
    items.push({ t: 'rect', x: x0, y: cy - barH / 2, w, h: barH, r: barH / 2, fill: track });
    if (m.share > 0) items.push({ t: 'rect', x: x0, y: cy - barH / 2, w: Math.max(barH, w * m.share), h: barH, r: barH / 2, fill });
    for (const [k, role] of [['warning', 'warning'], ['critical', 'critical']]) {
      if (m[k] == null) continue;
      const tx = x0 + w * ((m[k] - m.min) / (m.max - m.min));
      items.push({ t: 'line', x1: tx, y1: cy - barH / 2 - 3, x2: tx, y2: cy + barH / 2 + 3, c: mix(statusColor(role), theme.text, 0.2), lw: 2 });
    }
    const vx = x0 + w + 12;
    items.push({ t: 'text', x: vx, y: cy, s: valueText(m), size: 12, w: 600, c: theme.text, b: 'middle' });
    const vw = measure(valueText(m), 12, 600);
    if (ofMax(m)) items.push({ t: 'text', x: vx + vw, y: cy, s: ofMax(m), size: 12, c: theme.textSecondary, b: 'middle' });
    const used = vw + measure(ofMax(m), 12) + 8;
    statusBadge(items, m.role, vx + used, cy, theme, m.status != null ? String(m.status) : STATUS_LABELS[m.role]);
  });
  if (list.some((m) => m.warning != null || m.critical != null)) {
    notes.push('Tick marks on each track show the warning and critical thresholds; a bar past one takes that status colour and a labelled badge.');
  }
  meterTable(fig, list);
  return { fig, notes };
}

// ---- dials ---------------------------------------------------------------------------------

function dials(args, theme, list, notes) {
  const { fig, plot } = startFigure(args, theme);
  const items = fig.items;
  const n = list.length;
  // Pick the grid that makes the dials largest.
  let best = { cols: 1, size: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cw = plot.w / cols;
    const ch = plot.h / rows;
    const size = Math.min(cw * 0.42, (ch - 64) / 1.78);
    if (size > best.size) best = { cols, size };
  }
  const cols = best.cols;
  const rows = Math.ceil(n / cols);
  const cw = plot.w / cols;
  const ch = plot.h / rows;
  const A0 = Math.PI * 0.8;
  const A1 = Math.PI * 2.2;
  list.forEach((m, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    // Room below the arc for the min/max, the name and a status badge.
    const R = Math.max(24, Math.min(cw * 0.42, (ch - 64) / 1.78));
    const cx = plot.x + col * cw + cw / 2;
    const cy = plot.y + row * ch + 8 + R;
    const thick = Math.max(6, R * 0.16);
    const { fill, track } = meterColors(theme, m.role);
    const tip = meterTip(m, fill);
    const arc = (a0, a1, color) => {
      const ro = R;
      const ri = R - thick;
      items.push({
        t: 'path',
        d: [['M', cx + ro * Math.cos(a0), cy + ro * Math.sin(a0)], ['A', cx, cy, ro, a0, a1, false], ['L', cx + ri * Math.cos(a1), cy + ri * Math.sin(a1)], ['A', cx, cy, ri, a1, a0, true], ['Z']],
        fill: color,
        stroke: color,
        lw: 0.5,
        join: 'round',
      });
    };
    items.push({ t: 'hit', x: cx - R, y: cy - R, w: R * 2, h: R * 1.9 + 24, tip });
    arc(A0, A1, track);
    if (m.share > 0) arc(A0, A0 + (A1 - A0) * m.share, fill);
    for (const [k, role] of [['warning', 'warning'], ['critical', 'critical']]) {
      if (m[k] == null) continue;
      const a = A0 + (A1 - A0) * ((m[k] - m.min) / (m.max - m.min));
      items.push({ t: 'line', x1: cx + (R + 3) * Math.cos(a), y1: cy + (R + 3) * Math.sin(a), x2: cx + (R - thick - 3) * Math.cos(a), y2: cy + (R - thick - 3) * Math.sin(a), c: mix(statusColor(role), theme.text, 0.2), lw: 2 });
    }
    const big = Math.max(14, Math.min(34, R * 0.42));
    items.push({ t: 'text', x: cx, y: cy + big * 0.35, s: m.prefix + compact(m.value) + m.suffix, size: big, w: 600, c: theme.text, a: 'center', b: 'alphabetic', max: (R - thick) * 1.8 });
    items.push({ t: 'text', x: cx + (R - thick / 2) * Math.cos(A0), y: cy + (R - thick / 2) * Math.sin(A0) + thick, s: compact(m.min), size: 10, c: theme.textSecondary, a: 'center', b: 'top' });
    items.push({ t: 'text', x: cx + (R - thick / 2) * Math.cos(A1), y: cy + (R - thick / 2) * Math.sin(A1) + thick, s: compact(m.max), size: 10, c: theme.textSecondary, a: 'center', b: 'top' });
    const ly = cy + R * Math.sin(A0) + thick + 18;
    items.push({ t: 'text', x: cx, y: ly, s: m.label, size: 12, w: 500, c: theme.text, a: 'center', b: 'middle', max: cw - 12 });
    if (m.role && m.role !== 'good') {
      const word = m.status != null ? String(m.status) : STATUS_LABELS[m.role];
      const w = 16 + measure(word, 12, 500);
      statusBadge(items, m.role, cx - w / 2, ly + 18, theme, word);
    }
  });
  meterTable(fig, list);
  return { fig, notes };
}

// ---- stat tiles ------------------------------------------------------------------------------

export function statTiles(args, theme) {
  const notes = [];
  const tiles = args.tiles;
  const { fig, plot } = startFigure(args, theme);
  const items = fig.items;
  const n = tiles.length;
  const minW = 170;
  const cols = Math.max(1, Math.min(args.columns || Math.floor((plot.w + 12) / (minW + 12)) || 1, n));
  const rows = Math.ceil(n / cols);
  const gap = 12;
  const tw = (plot.w - gap * (cols - 1)) / cols;
  const th = Math.min((plot.h - gap * (rows - 1)) / rows, 170);
  const deltaInk = DELTA_TEXT[theme.name];
  const table = [];
  tiles.forEach((tile, i) => {
    const x = plot.x + (i % cols) * (tw + gap);
    const y = plot.y + Math.floor(i / cols) * (th + gap);
    const prefix = tile.prefix ?? args.value_prefix ?? '';
    const suffix = tile.suffix ?? args.value_suffix ?? '';
    const valueText = typeof tile.value === 'number' ? compact(tile.value, prefix, suffix) : String(tile.value);
    const role = tile.status != null ? statusRole(tile.status) : null;
    const rowsTip = [{ color: theme.series[0], label: 'value', value: typeof tile.value === 'number' ? prefix + plain(tile.value) + suffix : String(tile.value) }];
    items.push({ t: 'rect', x, y, w: tw, h: th, r: 10, fill: theme.surface, stroke: theme.grid, lw: 1 });
    items.push({ t: 'text', x: x + 14, y: y + 22, s: tile.label, size: 12, w: 500, c: theme.textSecondary, max: tw - 28 - (role ? measure(String(tile.status), 11, 500) + 18 : 0) });
    if (role) {
      const word = String(tile.status);
      const ww = measure(word, 11, 500);
      const c = statusColor(role);
      items.push({ t: 'circle', x: x + tw - 20 - ww, y: y + 18, r: 4, fill: c });
      items.push({ t: 'text', x: x + tw - 12, y: y + 18, s: word, size: 11, w: 500, c: theme.textSecondary, a: 'right', b: 'middle' });
      rowsTip.push({ color: c, label: 'status', value: word });
    }
    const valueSize = Math.max(18, Math.min(34, th * 0.24, (tw - 28) / Math.max(4, valueText.length) * 1.7));
    const vy = y + 30 + valueSize;
    items.push({ t: 'text', x: x + 14, y: vy, s: valueText, size: valueSize, w: 600, c: theme.text, max: tw - 28 });
    let lineY = vy + 22;
    if (typeof tile.delta === 'number') {
      const up = tile.delta > 0;
      const flat = tile.delta === 0;
      const goodWhen = tile.good_when || 'up';
      const good = flat ? null : (up && goodWhen === 'up') || (!up && goodWhen === 'down');
      const color = good === null || goodWhen === 'neither' ? theme.textSecondary : good ? deltaInk.good : deltaInk.bad;
      const arrow = flat ? '■' : up ? '▲' : '▼';
      const amount = (tile.delta_format || 'percent') === 'percent' ? Math.abs(Math.round(tile.delta * 10) / 10) + '%' : compact(Math.abs(tile.delta), prefix, suffix);
      const text = `${arrow} ${flat ? '' : up ? '+' : '−'}${amount}`;
      items.push({ t: 'text', x: x + 14, y: lineY, s: text, size: 12, w: 600, c: color });
      if (tile.delta_label) items.push({ t: 'text', x: x + 14 + measure(text, 12, 600) + 6, y: lineY, s: tile.delta_label, size: 12, c: theme.textSecondary, max: tw - 34 - measure(text, 12, 600) });
      rowsTip.push({ color, label: 'change', value: text.slice(2) + (tile.delta_label ? ' ' + tile.delta_label : '') });
      lineY += 18;
    } else if (tile.caption) {
      items.push({ t: 'text', x: x + 14, y: lineY, s: tile.caption, size: 12, c: theme.textSecondary, max: tw - 28 });
      lineY += 18;
    }
    const spark = (tile.sparkline || []).filter((v) => typeof v === 'number');
    const sparkTop = lineY - 2;
    const sparkH = y + th - 12 - sparkTop;
    if (spark.length >= 2 && sparkH >= 14) {
      const lo = Math.min(...spark);
      const hi = Math.max(...spark);
      const X = (k) => x + 14 + ((tw - 28) * k) / (spark.length - 1);
      const Y = (v) => sparkTop + sparkH - ((v - lo) / (hi - lo || 1)) * sparkH;
      const grey = mix(theme.textSecondary, theme.surface, 0.3);
      items.push({ t: 'path', d: spark.map((v, k) => [k ? 'L' : 'M', X(k), Y(v)]), stroke: grey, lw: 1.5 });
      // The current period in the accent.
      items.push({ t: 'circle', x: X(spark.length - 1), y: Y(spark[spark.length - 1]), r: 3, fill: theme.series[0], stroke: theme.surface, lw: 1.5 });
    }
    items.push({ t: 'hit', x, y, w: tw, h: th, tip: { title: tile.label, rows: rowsTip } });
    table.push([tile.label, typeof tile.value === 'number' ? prefix + plain(tile.value) + suffix : String(tile.value), typeof tile.delta === 'number' ? (tile.delta > 0 ? '+' : '') + tile.delta + ((tile.delta_format || 'percent') === 'percent' ? '%' : '') : '', tile.delta_label || '', tile.status ?? '']);
  });
  if (th < 90) notes.push('The tiles are short for their content; make the figure taller or use more columns.');
  addTable(fig, ['Tile', 'Value', 'Change', 'Compared with', 'Status'], table, 'Tiles');
  return { fig, notes };
}
