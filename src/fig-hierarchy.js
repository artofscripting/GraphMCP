// Hierarchies: treemap, sunburst, icicle, circle packing, tree, dendrogram
// and radial tree. Input is nested ({name, value, children}) or flat
// ({id, parent, name, value}). Each builder returns { fig, notes }.

import {
  ChartInputError,
  addTable,
  colorScaleLegend,
  compact,
  diverging,
  groupColors,
  inkOn,
  measure,
  mix,
  need,
  plain,
  sequential,
  startFigure,
} from './figkit.js';

const MAX_NODES = 10000;

// ---- input ----------------------------------------------------------------------------

/** Turns either input form into one tree with summed values. */
export function buildTree(args) {
  let root;
  if (args.data) {
    let count = 0;
    const walk = (d, depth, path) => {
      const where = path.length ? path.concat(String(d?.name ?? '?')).join(' > ') : 'data';
      need(d && typeof d === 'object' && !Array.isArray(d), `${where}: each node must be an object {name, value?, children?}.`);
      need(d.children == null || Array.isArray(d.children), `${where}: children must be a list.`);
      need(d.value == null || (typeof d.value === 'number' && Number.isFinite(d.value)), `${where}: value must be a number.`);
      need(++count <= MAX_NODES, `The hierarchy has more than ${MAX_NODES} nodes.`);
      need(depth <= 30, 'The hierarchy is more than 30 levels deep.');
      const name = String(d.name ?? '');
      const node = { name, own: typeof d.value === 'number' ? d.value : null, metric: typeof d.metric === 'number' ? d.metric : null, color: d.color || null, depth, children: [] };
      node.children = (d.children || []).map((c) => walk(c, depth + 1, path.concat(name)));
      return node;
    };
    root = walk(args.data, 0, []);
  } else if (args.items) {
    need(args.items.length <= MAX_NODES, `The hierarchy has more than ${MAX_NODES} nodes.`);
    const byId = new Map();
    for (const it of args.items) {
      const id = String(it.id);
      need(!byId.has(id), `Item id "${id}" appears twice. Ids must be unique.`);
      byId.set(id, { name: String(it.name ?? it.id), own: typeof it.value === 'number' ? it.value : null, metric: typeof it.metric === 'number' ? it.metric : null, color: it.color || null, children: [], parentId: it.parent == null || it.parent === '' ? null : String(it.parent) });
    }
    const roots = [];
    for (const [id, node] of byId) {
      if (node.parentId == null) roots.push(node);
      else {
        const parent = byId.get(node.parentId);
        need(parent, `Item "${id}" names parent "${node.parentId}", which is not an item id.`);
        parent.children.push(node);
      }
    }
    need(roots.length > 0, 'No item is a root: give one item without a parent (or with parent null).');
    root = roots.length === 1 ? roots[0] : { name: args.root_name || 'All', own: null, metric: null, color: null, children: roots };
    // Depth, and a check for cycles (a node that is its own ancestor is never reached).
    let reached = 0;
    const setDepth = (n, d) => {
      reached++;
      need(d <= 30, 'The hierarchy is more than 30 levels deep (or loops back on itself).');
      n.depth = d;
      n.children.forEach((c) => setDepth(c, d + 1));
    };
    setDepth(root, 0);
    need(reached >= byId.size, 'Some items form a loop (an item is its own ancestor), so they are not under any root.');
  } else {
    throw new ChartInputError('Give the hierarchy as "data" (nested {name, value, children}) or as "items" (flat {id, parent, name, value}).');
  }
  // Values: a leaf's own value (1 when missing); a parent's is the sum of its
  // children, or its own value when that is larger (the rest is unlabelled).
  let id = 0;
  const sum = (n, parent, path) => {
    n.id = 'h' + id++;
    n.parent = parent;
    n.path = path.concat(n.name);
    if (!n.children.length) n.value = n.own == null ? 1 : Math.max(0, n.own);
    else {
      n.children.forEach((c) => sum(c, n, n.path));
      const kids = n.children.reduce((a, c) => a + c.value, 0);
      n.value = n.own != null && n.own > kids ? n.own : kids;
    }
    n.children.sort((a, b) => b.value - a.value);
  };
  sum(root, null, []);
  need(root.value > 0, 'Every value in the hierarchy is zero, so there is nothing to size.');
  return root;
}

export function each(n, fn) {
  fn(n);
  for (const c of n.children) each(c, fn);
}

function leaves(n) {
  const out = [];
  each(n, (d) => !d.children.length && out.push(d));
  return out;
}

export function maxDepthOf(n) {
  let m = 0;
  each(n, (d) => (m = Math.max(m, d.depth)));
  return m;
}

// ---- colour --------------------------------------------------------------------------------

/** Colours by top-level branch, or by `metric` on a ramp when given. */
export function colorer(root, theme, notes, args) {
  const withMetric = [];
  each(root, (d) => d.metric != null && withMetric.push(d.metric));
  if (withMetric.length) {
    const lo = Math.min(...withMetric);
    const hi = Math.max(...withMetric);
    const div = lo < 0 && hi > 0;
    const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1;
    const fn = div ? (v) => diverging(theme, v / m) : (v) => sequential(theme, 0.08 + 0.92 * ((v - lo) / (hi - lo || 1)));
    const color = (d) => (d.metric != null ? fn(d.metric) : d.color || mix(theme.surface, theme.textSecondary, 0.25));
    return { color, scale: { min: div ? -m : lo, max: div ? m : hi, color: fn, title: args.metric_label || 'metric' } };
  }
  const tops = root.children.length ? root.children : [root];
  const sizes = new Map(tops.map((t) => [t.name, t.value]));
  const map = groupColors(
    tops.map((t) => t.name),
    theme,
    notes,
    'top-level branches',
    sizes
  );
  const branchOf = (d) => {
    while (d.parent && d.parent.parent) d = d.parent;
    return d;
  };
  const color = (d) => d.color || (d === root ? mix(theme.surface, theme.textSecondary, 0.2) : map.get(branchOf(d).name));
  return { color, scale: null, branches: map };
}

export function tipFor(d, root, fmt, args, color) {
  const rows = [{ color: color(d), label: args.value_label || 'value', value: fmt(d.value) }];
  if (d.parent) rows.push({ color: color(d), label: 'of ' + d.parent.name, value: Math.round((d.value / (d.parent.value || 1)) * 1000) / 10 + '%' });
  if (d.parent && d.parent !== root) rows.push({ color: color(d), label: 'of total', value: Math.round((d.value / (root.value || 1)) * 1000) / 10 + '%' });
  if (d.metric != null) rows.push({ color: color(d), label: args.metric_label || 'metric', value: plain(d.metric) });
  if (d.children.length) rows.push({ color: color(d), label: 'children', value: String(d.children.length) });
  return { title: d.path.length > 1 ? d.path.slice(d.path.length > 4 ? -4 : 1).join(' › ') : d.name, rows };
}

function ancestry(d) {
  const ids = [];
  for (let a = d; a; a = a.parent) ids.push(a.id);
  return ids;
}

function hierarchyTable(fig, root, fmt, args) {
  const rows = [];
  each(root, (d) => {
    if (d === root) return;
    rows.push([d.path.slice(1).join(' / '), d.children.length ? 'group' : 'item', fmt(d.value), Math.round((d.value / root.value) * 1000) / 10 + '%']);
  });
  addTable(fig, ['Path', 'Kind', args.value_label ? args.value_label[0].toUpperCase() + args.value_label.slice(1) : 'Value', 'Share of total'], rows, root.name ? 'Hierarchy: ' + root.name : 'Hierarchy');
}

const fmtOf = (args) => (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
const shortOf = (args) => (v) => compact(v, args.value_prefix || '', args.value_suffix || '');

// ---- treemap ----------------------------------------------------------------------------------

// Squarified treemap: rows of rectangles kept as close to square as possible.
export function squarify(nodes, x, y, w, h) {
  const total = nodes.reduce((a, n) => a + n.value, 0);
  if (!(total > 0) || w <= 0 || h <= 0) {
    for (const n of nodes) Object.assign(n, { x, y, w: 0, h: 0 });
    return;
  }
  const scale = (w * h) / total;
  const items = nodes.filter((n) => n.value > 0).map((n) => ({ n, a: n.value * scale }));
  for (const n of nodes) if (!(n.value > 0)) Object.assign(n, { x, y, w: 0, h: 0 });
  let rect = { x, y, w, h };
  let i = 0;
  const worst = (row, side) => {
    const s = row.reduce((a, r) => a + r.a, 0);
    let max = 0;
    for (const r of row) {
      const ratio = Math.max((side * side * r.a) / (s * s), (s * s) / (side * side * r.a));
      max = Math.max(max, ratio);
    }
    return max;
  };
  while (i < items.length) {
    const side = Math.min(rect.w, rect.h);
    const row = [items[i++]];
    while (i < items.length && worst(row.concat(items[i]), side) <= worst(row, side)) row.push(items[i++]);
    const s = row.reduce((a, r) => a + r.a, 0);
    if (rect.w >= rect.h) {
      const cw = s / rect.h;
      let cy = rect.y;
      for (const r of row) {
        const ch = r.a / cw;
        Object.assign(r.n, { x: rect.x, y: cy, w: cw, h: ch });
        cy += ch;
      }
      rect = { x: rect.x + cw, y: rect.y, w: rect.w - cw, h: rect.h };
    } else {
      const ch = s / rect.w;
      let cx = rect.x;
      for (const r of row) {
        const cw = r.a / ch;
        Object.assign(r.n, { x: cx, y: rect.y, w: cw, h: ch });
        cx += cw;
      }
      rect = { x: rect.x, y: rect.y + ch, w: rect.w, h: rect.h - ch };
    }
  }
}

export function treemap(args, theme) {
  const notes = [];
  const root = buildTree(args);
  const maxDepth = Math.min(args.max_depth ?? 3, maxDepthOf(root));
  const { color, scale } = colorer(root, theme, notes, args);
  const { fig, plot } = startFigure(args, theme);
  if (scale) colorScaleLegend(fig, plot, { ...scale, fmt: (v) => compact(v) });
  const fmt = fmtOf(args);
  const short = shortOf(args);
  const header = 18;
  const layout = (n, x, y, w, h) => {
    Object.assign(n, { x, y, w, h });
    if (!n.children.length || n.depth >= maxDepth) return;
    // Groups below the root get a header strip with their name.
    const top = n.depth >= 1 && h > header * 2.5 && w > 40 ? header : n.depth >= 1 ? 2 : 0;
    const pad = n.depth >= 1 ? 2 : 0;
    squarify(n.children, x + pad, y + top, w - pad * 2, h - top - pad);
    for (const c of n.children) layout(c, c.x, c.y, c.w, c.h);
  };
  layout(root, plot.x, plot.y, plot.w, plot.h);
  const items = fig.items;
  const gap = 1;
  const draw = (n) => {
    if (n === root) {
      n.children.forEach(draw);
      return;
    }
    if (n.w < 0.5 || n.h < 0.5) return;
    const isLeaf = !n.children.length || n.depth >= maxDepth;
    const fill = isLeaf ? color(n) : mix(color(n), theme.surface, theme.name === 'dark' ? 0.55 : 0.7);
    items.push({
      t: 'rect',
      x: n.x + gap,
      y: n.y + gap,
      w: Math.max(0, n.w - gap * 2),
      h: Math.max(0, n.h - gap * 2),
      r: n.w > 12 && n.h > 12 ? 3 : 0,
      fill,
      grp: ancestry(n),
      tip: tipFor(n, root, fmt, args, color),
    });
    if (isLeaf) {
      if (n.w > 30 && n.h > 18) {
        const ink = inkOn(fill);
        items.push({ t: 'text', x: n.x + 6, y: n.y + 15, s: n.name, size: 12, w: 600, c: ink, max: n.w - 10, grp: ancestry(n) });
        if (n.h > 34) items.push({ t: 'text', x: n.x + 6, y: n.y + 30, s: short(n.value), size: 11, c: ink, max: n.w - 10, grp: ancestry(n) });
      }
    } else {
      if (n.h > header * 2.5 && n.w > 40) items.push({ t: 'text', x: n.x + 6, y: n.y + 13, s: n.name + '  ' + short(n.value), size: 11, w: 600, c: theme.text, max: n.w - 10, grp: ancestry(n) });
      n.children.forEach(draw);
    }
  };
  draw(root);
  hierarchyTable(fig, root, fmt, args);
  return { fig, notes };
}

// ---- partition: icicle and sunburst ----------------------------------------------------------

function partition(root, maxDepth) {
  root.p0 = 0;
  root.p1 = 1;
  const walk = (n) => {
    if (n.depth >= maxDepth) return;
    let p = n.p0;
    const span = n.p1 - n.p0;
    for (const c of n.children) {
      c.p0 = p;
      c.p1 = p + (span * c.value) / (n.value || 1);
      p = c.p1;
      walk(c);
    }
  };
  walk(root);
}

// Deeper rings and columns are lighter tints of their branch colour.
const tint = (theme, base, depth) => (depth <= 1 ? base : mix(base, theme.surface, Math.min(0.5, (depth - 1) * 0.18)));

export function icicle(args, theme) {
  const notes = [];
  const root = buildTree(args);
  const maxDepth = Math.min(args.max_depth ?? 6, maxDepthOf(root));
  const { color, scale } = colorer(root, theme, notes, args);
  const { fig, plot } = startFigure(args, theme);
  if (scale) colorScaleLegend(fig, plot, { ...scale, fmt: (v) => compact(v) });
  partition(root, maxDepth);
  const fmt = fmtOf(args);
  const short = shortOf(args);
  const colW = plot.w / (maxDepth + 1);
  each(root, (n) => {
    if (n.depth > maxDepth || n.p0 == null) return;
    const x = plot.x + n.depth * colW;
    const y = plot.y + n.p0 * plot.h;
    const h = (n.p1 - n.p0) * plot.h;
    if (h < 0.4) return;
    const fill = scale ? color(n) : tint(theme, color(n), n.depth);
    fig.items.push({ t: 'rect', x: x + 1, y: y + 1, w: colW - 2, h: Math.max(0.5, h - 2), r: h > 10 ? 3 : 0, fill, grp: ancestry(n), fk: n.id, tip: tipFor(n, root, fmt, args, color) });
    if (h >= 16 && colW > 30) {
      const ink = inkOn(fill);
      fig.items.push({ t: 'text', x: x + 7, y: y + Math.min(h / 2, 15) + (h >= 34 ? 0 : 1), s: n.name, size: 12, w: 600, c: ink, b: h >= 34 ? 'alphabetic' : 'middle', max: colW - 14, grp: ancestry(n) });
      if (h >= 34) fig.items.push({ t: 'text', x: x + 7, y: y + 30, s: short(n.value), size: 11, c: ink, max: colW - 14, grp: ancestry(n) });
    }
  });
  hierarchyTable(fig, root, fmt, args);
  return { fig, notes };
}

export function sunburst(args, theme) {
  const notes = [];
  const root = buildTree(args);
  const maxDepth = Math.min(args.max_depth ?? 4, maxDepthOf(root));
  const { color, scale, branches } = colorer(root, theme, notes, args);
  const legendItems = !scale && branches && root.children.length > 1 ? [...branches.keys()].map((k) => ({ key: 'b:' + k, label: k, color: branches.get(k), toggle: false })) : [];
  const { fig, plot } = startFigure(args, theme, { legendItems, legendAuto: false });
  if (scale) colorScaleLegend(fig, plot, { ...scale, fmt: (v) => compact(v) });
  partition(root, maxDepth);
  const fmt = fmtOf(args);
  const short = shortOf(args);
  const R = Math.min(plot.w, plot.h) / 2 - 4;
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const ring = R / (maxDepth + 0.6);
  const hole = ring * 0.6;
  const rIn = (d) => hole + (d - 1) * ring;
  const A = (p) => p * Math.PI * 2 - Math.PI / 2;
  const P = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  // The centre shows the total.
  fig.items.push({ t: 'circle', x: cx, y: cy, r: hole - 1, fill: mix(theme.surface, theme.textSecondary, 0.08), fk: root.id, tip: tipFor(root, root, fmt, args, color) });
  fig.items.push({ t: 'text', x: cx, y: cy - 1, s: short(root.value), size: 15, w: 600, c: theme.text, a: 'center', b: 'bottom', max: hole * 1.7 });
  if (root.name) fig.items.push({ t: 'text', x: cx, y: cy + 2, s: root.name, size: 11, c: theme.textSecondary, a: 'center', b: 'top', max: hole * 1.7 });
  each(root, (n) => {
    if (n === root || n.depth > maxDepth || n.p0 == null) return;
    const a0 = A(n.p0);
    const a1 = A(n.p1);
    if (a1 - a0 < 0.002) return;
    const r0 = rIn(n.depth) + 1;
    const r1 = rIn(n.depth) + ring - 1;
    // A hairline gap between segments, in the surface colour.
    const pad = Math.min(0.004, (a1 - a0) / 4);
    const fill = scale ? color(n) : tint(theme, color(n), n.depth);
    fig.items.push({
      t: 'path',
      d: [['M', ...P(r1, a0 + pad)], ['A', cx, cy, r1, a0 + pad, a1 - pad, false], ['L', ...P(r0, a1 - pad)], ['A', cx, cy, r0, a1 - pad, a0 + pad, true], ['Z']],
      fill,
      grp: ancestry(n),
      fk: n.id,
      tip: tipFor(n, root, fmt, args, color),
    });
    const am = (a0 + a1) / 2;
    const arcLen = (a1 - a0) * (r0 + ring / 2);
    if (arcLen >= 13) {
      const right = Math.cos(am) >= 0;
      const [tx, ty] = P(r0 + ring / 2, am);
      fig.items.push({ t: 'text', x: tx, y: ty, s: n.name, size: 11, w: 500, c: inkOn(fill), a: 'center', b: 'middle', rot: right ? am : am + Math.PI, max: ring - 8, grp: ancestry(n) });
    }
  });
  hierarchyTable(fig, root, fmt, args);
  return { fig, notes };
}

// ---- circle packing ---------------------------------------------------------------------------------

function packSiblings(circles) {
  // Largest first; each next circle goes where it touches two placed circles
  // and sits closest to the centre without overlapping any.
  const placed = [];
  const fits = (c) => placed.every((p) => Math.hypot(p.x - c.x, p.y - c.y) >= p.r + c.r - 1e-6);
  for (const c of circles) {
    if (!placed.length) {
      c.x = 0;
      c.y = 0;
    } else if (placed.length === 1) {
      c.x = placed[0].r + c.r;
      c.y = 0;
    } else {
      let best = null;
      const cands = placed.length > 60 ? placed.slice(-60) : placed;
      for (let i = 0; i < cands.length; i++) {
        for (let j = i + 1; j < cands.length; j++) {
          const a = cands[i];
          const b = cands[j];
          const ra = a.r + c.r;
          const rb = b.r + c.r;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy);
          if (d > ra + rb || d < Math.abs(ra - rb) || d === 0) continue;
          const t = (ra * ra - rb * rb + d * d) / (2 * d);
          const h = Math.sqrt(Math.max(0, ra * ra - t * t));
          for (const sgn of [1, -1]) {
            const cand = { x: a.x + (dx * t) / d - (sgn * dy * h) / d, y: a.y + (dy * t) / d + (sgn * dx * h) / d, r: c.r };
            const dist = Math.hypot(cand.x, cand.y);
            if ((!best || dist < best.dist) && fits(cand)) best = { ...cand, dist };
          }
        }
      }
      if (!best) {
        // Fallback: walk outwards on a spiral until it fits.
        for (let k = 1; k < 4000; k++) {
          const ang = k * 0.5;
          const rad = k * c.r * 0.08;
          const cand = { x: rad * Math.cos(ang), y: rad * Math.sin(ang), r: c.r };
          if (fits(cand)) {
            best = cand;
            break;
          }
        }
      }
      c.x = best.x;
      c.y = best.y;
    }
    placed.push(c);
  }
  // Enclosing circle: start at the centroid and move towards the farthest
  // circle with shrinking steps.
  let ex = 0;
  let ey = 0;
  for (const c of placed) {
    ex += c.x;
    ey += c.y;
  }
  ex /= placed.length;
  ey /= placed.length;
  for (let k = 1; k <= 600; k++) {
    let far = placed[0];
    let fd = -1;
    for (const c of placed) {
      const d = Math.hypot(c.x - ex, c.y - ey) + c.r;
      if (d > fd) {
        fd = d;
        far = c;
      }
    }
    const len = Math.hypot(far.x - ex, far.y - ey) || 1;
    const step = (fd - far.r) / (k + 1);
    ex += ((far.x - ex) / len) * step;
    ey += ((far.y - ey) / len) * step;
  }
  const r = Math.max(...placed.map((c) => Math.hypot(c.x - ex, c.y - ey) + c.r));
  return { x: ex, y: ey, r };
}

export function circlePack(args, theme) {
  const notes = [];
  const root = buildTree(args);
  const maxDepth = Math.min(args.max_depth ?? 4, maxDepthOf(root));
  const { color, scale } = colorer(root, theme, notes, args);
  const { fig, plot } = startFigure(args, theme);
  if (scale) colorScaleLegend(fig, plot, { ...scale, fmt: (v) => compact(v) });
  const fmt = fmtOf(args);
  const short = shortOf(args);
  // Bottom-up: radii in arbitrary units, children positioned relative to their parent.
  const pack = (n) => {
    const kids = n.depth < maxDepth ? n.children.filter((c) => c.value > 0) : [];
    if (!kids.length) {
      n.pr = Math.sqrt(n.value);
      return;
    }
    kids.forEach(pack);
    const pad = Math.max(...kids.map((c) => c.pr)) * 0.06;
    const circles = kids.map((c) => ({ node: c, r: c.pr + pad }));
    const enc = packSiblings(circles);
    for (const c of circles) {
      c.node.px = c.x - enc.x;
      c.node.py = c.y - enc.y;
    }
    n.pr = enc.r + pad;
  };
  pack(root);
  const k = (Math.min(plot.w, plot.h) / 2 - 2) / root.pr;
  const place = (n, x, y) => {
    n.cx = x;
    n.cy = y;
    n.cr = n.pr * k;
    if (n.depth < maxDepth) for (const c of n.children) if (c.px != null) place(c, x + c.px * k, y + c.py * k);
  };
  place(root, plot.x + plot.w / 2, plot.y + plot.h / 2);
  const groupLabels = [];
  each(root, (n) => {
    if (n.cr == null || n.depth > maxDepth || n.cr < 0.6) return;
    const isLeaf = !n.children.length || n.depth >= maxDepth;
    const fill = isLeaf ? color(n) : n === root ? mix(theme.surface, theme.textSecondary, 0.06) : mix(color(n), theme.surface, theme.name === 'dark' ? 0.72 : 0.84);
    fig.items.push({ t: 'circle', x: n.cx, y: n.cy, r: n.cr, fill, stroke: isLeaf ? theme.surface : n === root ? null : mix(color(n), theme.surface, 0.5), lw: 1, grp: ancestry(n), fk: isLeaf ? undefined : n.id, tip: tipFor(n, root, fmt, args, color) });
    if (isLeaf && n.cr >= 16) {
      const ink = inkOn(fill);
      fig.items.push({ t: 'text', x: n.cx, y: n.cy - (n.cr >= 26 ? 1 : -4), s: n.name, size: 11, w: 600, c: ink, a: 'center', b: n.cr >= 26 ? 'bottom' : 'middle', max: n.cr * 1.8, grp: ancestry(n) });
      if (n.cr >= 26) fig.items.push({ t: 'text', x: n.cx, y: n.cy + 2, s: short(n.value), size: 11, c: ink, a: 'center', b: 'top', max: n.cr * 1.8, grp: ancestry(n) });
    } else if (!isLeaf && n !== root && n.cr >= 30) groupLabels.push(n);
  });
  // Group names sit at the top edge of their circle, on a halo.
  for (const n of groupLabels) fig.items.push({ t: 'text', x: n.cx, y: n.cy - n.cr + 14, s: n.name, size: 11, w: 600, c: theme.text, a: 'center', b: 'middle', max: n.cr * 1.4, halo: theme.surface, grp: ancestry(n) });
  hierarchyTable(fig, root, fmt, args);
  return { fig, notes };
}

// ---- node-link trees -----------------------------------------------------------------------------------

function slotTree(root, maxDepth) {
  let slot = 0;
  const walk = (n) => {
    const kids = n.depth < maxDepth ? n.children : [];
    if (!kids.length) {
      n.slot = slot++;
      return;
    }
    kids.forEach(walk);
    n.slot = (kids[0].slot + kids[kids.length - 1].slot) / 2;
  };
  walk(root);
  return slot;
}

export function treeDiagram(args, theme) {
  const notes = [];
  const root = buildTree(args);
  const maxDepth = Math.min(args.max_depth ?? 12, maxDepthOf(root));
  let count = 0;
  each(root, (d) => d.depth <= maxDepth && count++);
  need(count <= 3000, `A node-link tree fits up to 3000 nodes; this one shows ${count}. Lower max_depth or use layout "treemap" or "icicle".`);
  const radial = args.layout === 'radial_tree';
  const aligned = args.layout === 'dendrogram';
  const { color, scale } = colorer(root, theme, notes, args);
  const { fig, plot } = startFigure(args, theme);
  if (scale) colorScaleLegend(fig, plot, { ...scale, fmt: (v) => compact(v) });
  const fmt = fmtOf(args);
  const nSlots = slotTree(root, maxDepth);
  const shown = [];
  each(root, (d) => d.depth <= maxDepth && shown.push(d));
  const isLeaf = (d) => !d.children.length || d.depth >= maxDepth;
  const leafW = Math.min(150, Math.max(...shown.filter(isLeaf).map((d) => measure(d.name, 11)), 0)) + 12;
  const rootW = Math.min(120, measure(root.name, 11)) + 12;
  const maxV = Math.max(...shown.map((d) => d.value));
  const sized = args.size_by_value !== false && shown.some((d) => d.value !== shown[0].value);
  const rOf = (d) => (sized ? 2.5 + 5.5 * Math.sqrt(d.value / maxV) : 3.5);
  const depthOf = (d) => (aligned && isLeaf(d) ? maxDepth : d.depth);
  const linkColor = mix(theme.textSecondary, theme.surface, 0.45);
  const pos = new Map();
  let labelLeaves;
  if (!radial) {
    const x0 = plot.x + rootW;
    const x1 = plot.x + plot.w - leafW;
    const step = plot.h / Math.max(nSlots, 1);
    labelLeaves = step >= 9;
    for (const d of shown) pos.set(d, { x: x0 + (maxDepth ? (depthOf(d) / maxDepth) * (x1 - x0) : 0), y: plot.y + (d.slot + 0.5) * step });
    for (const d of shown) {
      if (!d.parent || !pos.has(d.parent)) continue;
      const a = pos.get(d.parent);
      const b = pos.get(d);
      const mx = (a.x + b.x) / 2;
      fig.items.push({ t: 'path', z: 'plot', d: [['M', a.x, a.y], ['C', mx, a.y, mx, b.y, b.x, b.y]], stroke: linkColor, lw: 1.2, grp: ancestry(d) });
    }
  } else {
    const R = Math.min(plot.w, plot.h) / 2 - leafW;
    const cx = plot.x + plot.w / 2;
    const cy = plot.y + plot.h / 2;
    const arcStep = (Math.PI * 2 * R) / Math.max(nSlots, 1);
    labelLeaves = arcStep >= 9;
    for (const d of shown) {
      const a = (d.slot / Math.max(nSlots, 1)) * Math.PI * 2 - Math.PI / 2;
      const r = maxDepth ? (depthOf(d) / maxDepth) * R : 0;
      pos.set(d, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), a, r });
    }
    for (const d of shown) {
      if (!d.parent || !pos.has(d.parent)) continue;
      const a = pos.get(d.parent);
      const b = pos.get(d);
      // Radial "elbow": out from the parent, then along to the child.
      const rm = (a.r + b.r) / 2;
      const c1 = [cx + rm * Math.cos(a.a), cy + rm * Math.sin(a.a)];
      const c2 = [cx + rm * Math.cos(b.a), cy + rm * Math.sin(b.a)];
      fig.items.push({ t: 'path', z: 'plot', d: [['M', a.x, a.y], ['C', ...c1, ...c2, b.x, b.y]], stroke: linkColor, lw: 1.2, grp: ancestry(d) });
    }
  }
  for (const d of shown) {
    const p = pos.get(d);
    const leaf = isLeaf(d);
    const c = color(d);
    fig.items.push({ t: 'circle', z: 'plot', x: p.x, y: p.y, r: rOf(d), fill: leaf ? c : theme.surface, stroke: c, lw: leaf ? 0 : 2, grp: ancestry(d), fk: d.id, tip: tipFor(d, root, fmt, args, color) });
    const showName = leaf ? labelLeaves : true;
    if (!showName) continue;
    const gap = rOf(d) + 5;
    if (!radial) {
      fig.items.push({
        t: 'text',
        z: 'plot',
        x: leaf ? p.x + gap : p.x - gap,
        y: leaf ? p.y : p.y - (d === root ? 0 : 7),
        s: d.name,
        size: 11,
        w: leaf ? 400 : 600,
        c: leaf ? theme.textSecondary : theme.text,
        a: leaf ? 'left' : 'right',
        b: 'middle',
        max: leaf ? leafW - 10 : 140,
        halo: leaf ? null : theme.surface,
        grp: ancestry(d),
      });
    } else if (leaf || d === root) {
      const right = Math.cos(p.a) >= 0;
      fig.items.push({
        t: 'text',
        z: 'plot',
        x: d === root ? p.x : p.x + gap * Math.cos(p.a),
        y: d === root ? p.y - gap - 2 : p.y + gap * Math.sin(p.a),
        s: d.name,
        size: 11,
        w: d === root ? 600 : 400,
        c: d === root ? theme.text : theme.textSecondary,
        a: d === root ? 'center' : right ? 'left' : 'right',
        b: d === root ? 'bottom' : 'middle',
        rot: d === root ? 0 : right ? p.a : p.a + Math.PI,
        max: leafW - 10,
        halo: d === root ? theme.surface : null,
        grp: ancestry(d),
      });
    } else if (d.depth === 1 && maxDepth > 1) {
      fig.items.push({ t: 'text', z: 'plot', x: p.x, y: p.y - rOf(d) - 4, s: d.name, size: 11, w: 600, c: theme.text, a: 'center', b: 'bottom', max: 120, halo: theme.surface, grp: ancestry(d) });
    }
  }
  if (!labelLeaves) notes.push('There are too many leaves to name them all; hover a node for its name, zoom in, or make the chart taller.');
  fig.plot = plot;
  fig.zoom = true;
  fig.clip = true;
  hierarchyTable(fig, root, fmt, args);
  return { fig, notes };
}
