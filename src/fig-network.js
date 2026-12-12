// Networks and flows: force-directed, circular, arc diagram, chord,
// adjacency matrix and Sankey. Each builder returns { fig, notes }.

import {
  ChartInputError,
  addTable,
  alpha,
  colorScaleLegend,
  compact,
  groupColors,
  measure,
  mix,
  need,
  plain,
  sequential,
  startFigure,
} from './figkit.js';
import { createSim, runSim } from './force.js';

// ---- shared graph preparation ------------------------------------------------------

/** Nodes (given or implied by the edges), indices, degrees and groups. */
export function prepareGraph(args, notes) {
  const byId = new Map();
  const nodes = [];
  const add = (id, extra) => {
    const key = String(id);
    if (byId.has(key)) {
      if (extra) Object.assign(nodes[byId.get(key)], extra);
      return byId.get(key);
    }
    byId.set(key, nodes.length);
    nodes.push({ id: key, label: key, group: null, size: null, color: null, ...(extra || {}) });
    return nodes.length - 1;
  };
  for (const n of args.nodes || []) {
    need(!byId.has(String(n.id)), `Node id "${n.id}" appears twice in "nodes". Ids must be unique.`);
    add(n.id, { label: n.label || String(n.id), group: n.group ?? null, size: n.size ?? null, color: n.color ?? null });
  }
  let implied = 0;
  const edges = (args.edges || []).map((e, i) => {
    for (const end of [e.source, e.target]) if (!byId.has(String(end))) implied++;
    const s = add(e.source);
    const t = add(e.target);
    need(e.weight == null || e.weight >= 0, `edges[${i}].weight must be zero or positive.`);
    return { s, t, w: e.weight ?? 1, label: e.label || null, i };
  });
  if (implied && args.nodes?.length) notes.push(`${implied} edge end(s) named nodes that are not in "nodes"; they were added with their id as the label.`);
  need(nodes.length > 0, 'There are no nodes: give "nodes", "edges", or both.');
  nodes.forEach((n) => {
    n.degree = 0;
    n.strength = 0;
    n.nbrs = new Set();
  });
  for (const e of edges) {
    if (e.s === e.t) continue;
    nodes[e.s].degree++;
    nodes[e.t].degree++;
    nodes[e.s].strength += e.w;
    nodes[e.t].strength += e.w;
    nodes[e.s].nbrs.add(e.t);
    nodes[e.t].nbrs.add(e.s);
  }
  const hasGroups = nodes.some((n) => n.group != null && n.group !== '');
  for (const n of nodes) n.groupName = hasGroups ? (n.group == null || n.group === '' ? 'Ungrouped' : String(n.group)) : 'Nodes';
  return { nodes, edges, hasGroups };
}

export function nodeSizes(g, args, rMin, rMax) {
  const by = args.node_size_by || (g.nodes.some((n) => typeof n.size === 'number') ? 'value' : 'degree');
  const val = (n) => (by === 'value' ? n.size ?? 0 : by === 'degree' ? n.degree : 1);
  const max = Math.max(...g.nodes.map(val), 0);
  for (const n of g.nodes) n.r = by === 'none' || !(max > 0) ? (rMin + rMax) / 2 : rMin + (rMax - rMin) * Math.sqrt(Math.max(0, val(n)) / max);
  return by;
}

export function colorNodes(g, theme, notes) {
  const sizes = new Map();
  for (const n of g.nodes) sizes.set(n.groupName, (sizes.get(n.groupName) || 0) + 1);
  const colors = groupColors(
    g.nodes.map((n) => n.groupName),
    theme,
    notes,
    'groups',
    sizes
  );
  for (const n of g.nodes) n.fill = n.color || colors.get(n.groupName);
  return colors;
}

function groupLegend(g, colors) {
  if (!g.hasGroups) return [];
  return [...colors.keys()].map((name) => ({ key: 'g:' + name, label: name, color: colors.get(name), shape: 'point' }));
}

export function nodeTip(n, g, sizeBy, args, directed) {
  const rows = [];
  if (g.hasGroups) rows.push({ color: n.fill, label: 'group', value: n.groupName });
  rows.push({ color: n.fill, label: n.degree === 1 ? 'connection' : 'connections', value: String(n.degree) });
  if (typeof n.size === 'number') rows.push({ color: n.fill, label: args.size_label || 'size', value: plain(n.size) });
  if (directed) {
    const out = g.edges.filter((e) => e.s === g.nodes.indexOf(n)).length;
    rows.push({ color: n.fill, label: 'out / in', value: out + ' / ' + (n.degree - out) });
  }
  return { title: n.label, rows };
}

export function edgeTip(e, g, directed, args) {
  const a = g.nodes[e.s];
  const b = g.nodes[e.t];
  const rows = [{ color: a.fill, label: args.weight_label || 'weight', value: plain(e.w) }];
  if (e.label) rows.unshift({ color: a.fill, label: '', value: e.label });
  return { title: a.label + (directed ? ' → ' : ' — ') + b.label, rows };
}

export function edgeColor(theme) {
  return mix(theme.textSecondary, theme.surface, 0.35);
}

function graphTables(fig, g, directed, args) {
  addTable(
    fig,
    ['Node', ...(g.hasGroups ? ['Group'] : []), 'Connections', ...(g.nodes.some((n) => typeof n.size === 'number') ? [args.size_label || 'Size'] : [])],
    g.nodes.map((n) => [n.label, ...(g.hasGroups ? [n.groupName] : []), String(n.degree), ...(g.nodes.some((m) => typeof m.size === 'number') ? [plain(n.size)] : [])]),
    'Nodes'
  );
  addTable(
    fig,
    ['Source', 'Target', args.weight_label || 'Weight', ...(g.edges.some((e) => e.label) ? ['Label'] : [])],
    g.edges.map((e) => [g.nodes[e.s].label, g.nodes[e.t].label, plain(e.w), ...(g.edges.some((x) => x.label) ? [e.label || ''] : [])]),
    directed ? 'Edges (source → target)' : 'Edges'
  );
}

function labelPolicy(args, count) {
  const mode = args.show_labels || 'auto';
  if (mode === 'none') return () => false;
  if (mode === 'all') return () => true;
  return (rank) => count <= 150 || rank < 60;
}

function edgeWidth(g) {
  const maxW = Math.max(...g.edges.map((e) => e.w), 0) || 1;
  const varies = g.edges.some((e) => e.w !== g.edges[0]?.w);
  return (w) => (varies ? 1 + 3 * Math.sqrt(w / maxW) : 1.25);
}

// Pairs drawn in both directions are bent apart so both arrows show.
function bends(g, directed) {
  const seen = new Set(g.edges.map((e) => e.s + '>' + e.t));
  return (e) => (directed && seen.has(e.t + '>' + e.s) ? 0.12 : 0);
}

// ---- force-directed ------------------------------------------------------------------

export function forceGraph(args, theme) {
  const notes = [];
  const g = prepareGraph(args, notes);
  const directed = !!args.directed;
  const big = g.nodes.length > 400;
  const sizeBy = nodeSizes(g, args, big ? 3 : 4.5, big ? 10 : 16);
  const colors = colorNodes(g, theme, notes);
  const { fig, plot } = startFigure(args, theme, { legendItems: groupLegend(g, colors) });

  const simNodes = g.nodes.map((n) => ({ r: n.r, group: n.groupName }));
  const sim = createSim(
    simNodes,
    g.edges.map((e) => ({ s: e.s, t: e.t, w: e.w })),
    { dims: 2, distance: 30, charge: -30, gravity: 0.05, groupPull: g.hasGroups ? 0.02 : 0 }
  );
  runSim(sim, 300);

  // Fit into the plot, leaving room for labels at the sides.
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const d of simNodes) {
    x0 = Math.min(x0, d.x - d.r);
    x1 = Math.max(x1, d.x + d.r);
    y0 = Math.min(y0, d.y - d.r);
    y1 = Math.max(y1, d.y + d.r);
  }
  const padX = 50;
  const padY = 16;
  const s = Math.min((plot.w - 2 * padX) / Math.max(x1 - x0, 1), (plot.h - 2 * padY) / Math.max(y1 - y0, 1), 6);
  // Big graphs shrink their nodes with the layout, so they do not pile up.
  const rk = Math.max(0.3, Math.min(1, s));
  for (const n of g.nodes) n.r = Math.max(1.5, n.r * rk);
  const ox = plot.x + plot.w / 2 - ((x0 + x1) / 2) * s;
  const oy = plot.y + plot.h / 2 - ((y0 + y1) / 2) * s;
  // Node radii stay in pixels; only positions scale.
  const rank = g.nodes.map((n, i) => i).sort((a, b) => g.nodes[b].r - g.nodes[a].r || g.nodes[b].degree - g.nodes[a].degree);
  const rankOf = [];
  rank.forEach((i, r) => (rankOf[i] = r));
  const showLabel = labelPolicy(args, g.nodes.length);
  const width = edgeWidth(g);
  const bend = bends(g, directed);
  const ec = edgeColor(theme);
  const showEdgeLabels = g.edges.some((e) => e.label) && g.edges.length <= 40;

  for (const e of g.edges) {
    if (e.s === e.t) continue;
    fig.items.push({
      t: 'edge',
      z: 'plot',
      a: 'n' + e.s,
      b: 'n' + e.t,
      c: ec,
      lw: width(e.w),
      alpha: 0.75,
      arrow: directed,
      bend: bend(e),
      label: showEdgeLabels ? e.label : null,
      grp: ['n' + e.s, 'n' + e.t],
      tip: edgeTip(e, g, directed, args),
    });
  }
  g.nodes.forEach((n, i) => {
    const d = simNodes[i];
    fig.items.push({
      t: 'node',
      z: 'plot',
      id: 'n' + i,
      key: g.hasGroups ? 'g:' + n.groupName : undefined,
      x: ox + d.x * s,
      y: oy + d.y * s,
      r: n.r,
      fill: n.fill,
      stroke: theme.surface,
      lw: 1.5,
      label: showLabel(rankOf[i]) ? n.label : null,
      lp: g.nodes.length - rankOf[i],
      grp: ['n' + i, ...[...n.nbrs].map((j) => 'n' + j)],
      fk: 'n' + i,
      tip: nodeTip(n, g, sizeBy, args, directed),
    });
  });
  fig.plot = plot;
  fig.zoom = true;
  fig.clip = true;
  fig.drag = true;
  fig.sim = { distance: 30 * s, charge: -30 * s * s, gravity: 0.05, groupPull: g.hasGroups ? 0.02 : 0 };
  fig.hint = 'Drag nodes · scroll to zoom';
  graphTables(fig, g, directed, args);
  if (g.nodes.length > 150 && (args.show_labels || 'auto') === 'auto') notes.push('With this many nodes only the largest 60 are labelled; hover a node for its name, or set show_labels to "all".');
  if (g.edges.length > 3 * g.nodes.length && g.nodes.length > 40) notes.push('This graph is dense; layout "matrix" often reads better than a force layout at this density.');
  return { fig, notes };
}

// ---- circular ---------------------------------------------------------------------------

function orderNodes(g, args) {
  const idx = g.nodes.map((_, i) => i);
  if ((args.order || 'auto') === 'input') return idx;
  const groupOrder = new Map();
  g.nodes.forEach((n) => groupOrder.set(n.groupName, (groupOrder.get(n.groupName) || 0) + 1));
  return idx.sort((a, b) => {
    const A = g.nodes[a];
    const B = g.nodes[b];
    if (g.hasGroups && A.groupName !== B.groupName) return groupOrder.get(B.groupName) - groupOrder.get(A.groupName) || (A.groupName < B.groupName ? -1 : 1);
    return B.strength - A.strength || a - b;
  });
}

export function circularGraph(args, theme) {
  const notes = [];
  const g = prepareGraph(args, notes);
  need(g.nodes.length <= 400, `A circular layout fits up to 400 nodes; this graph has ${g.nodes.length}. Use layout "force" or "matrix".`);
  const directed = !!args.directed;
  const sizeBy = nodeSizes(g, args, 3, 9);
  const colors = colorNodes(g, theme, notes);
  const { fig, plot } = startFigure(args, theme, { legendItems: groupLegend(g, colors) });
  const order = orderNodes(g, args);
  const showLabels = (args.show_labels || 'auto') !== 'none' && (g.nodes.length <= 120 || args.show_labels === 'all');
  const labelW = showLabels ? Math.min(120, Math.max(...g.nodes.map((n) => measure(n.label, 11)))) + 10 : 6;
  const R = Math.max(30, Math.min(plot.w, plot.h) / 2 - labelW - 10);
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const pos = [];
  order.forEach((i, k) => {
    const a = (k / order.length) * Math.PI * 2 - Math.PI / 2;
    pos[i] = { a, x: cx + R * Math.cos(a), y: cy + R * Math.sin(a) };
  });
  const width = edgeWidth(g);
  const ec = edgeColor(theme);
  for (const e of g.edges) {
    if (e.s === e.t) continue;
    const a = pos[e.s];
    const b = pos[e.t];
    // Curves bow towards the centre: closer neighbours stay near the rim.
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const sep = Math.abs(Math.atan2(Math.sin(b.a - a.a), Math.cos(b.a - a.a)));
    const pull = 0.2 + 0.65 * (sep / Math.PI);
    fig.items.push({
      t: 'edge',
      z: 'plot',
      a: 'n' + e.s,
      b: 'n' + e.t,
      via: [mx + (cx - mx) * pull, my + (cy - my) * pull],
      c: g.hasGroups ? g.nodes[e.s].fill : ec,
      lw: width(e.w),
      alpha: g.hasGroups ? 0.45 : 0.7,
      arrow: directed,
      grp: ['n' + e.s, 'n' + e.t],
      tip: edgeTip(e, g, directed, args),
    });
  }
  g.nodes.forEach((n, i) => {
    const p = pos[i];
    const grp = ['n' + i, ...[...n.nbrs].map((j) => 'n' + j)];
    const key = g.hasGroups ? 'g:' + n.groupName : undefined;
    fig.items.push({ t: 'node', z: 'plot', id: 'n' + i, key, x: p.x, y: p.y, r: n.r, fill: n.fill, stroke: theme.surface, lw: 1.5, grp, fk: 'n' + i, tip: nodeTip(n, g, sizeBy, args, directed) });
    if (showLabels) {
      const right = Math.cos(p.a) >= 0;
      fig.items.push({
        t: 'text',
        z: 'plot',
        x: cx + (R + n.r + 5) * Math.cos(p.a),
        y: cy + (R + n.r + 5) * Math.sin(p.a),
        s: n.label,
        size: 11,
        c: theme.text,
        a: right ? 'left' : 'right',
        b: 'middle',
        rot: right ? p.a : p.a + Math.PI,
        max: labelW - 8,
        key,
        grp,
      });
    }
  });
  if (!showLabels && g.nodes.length > 120) notes.push('Labels are left out above 120 nodes; hover a node for its name, or set show_labels to "all".');
  fig.plot = plot;
  fig.zoom = true;
  fig.clip = true;
  graphTables(fig, g, directed, args);
  return { fig, notes };
}

// ---- arc diagram ---------------------------------------------------------------------------

export function arcDiagram(args, theme) {
  const notes = [];
  const g = prepareGraph(args, notes);
  need(g.nodes.length <= 300, `An arc diagram fits up to 300 nodes; this graph has ${g.nodes.length}. Use layout "force" or "matrix".`);
  const directed = !!args.directed;
  const sizeBy = nodeSizes(g, args, 3, 8);
  const colors = colorNodes(g, theme, notes);
  const { fig, plot } = startFigure(args, theme, { legendItems: groupLegend(g, colors) });
  const order = orderNodes(g, args);
  const n = order.length;
  const step = plot.w / Math.max(n, 1);
  const showLabels = (args.show_labels || 'auto') !== 'none' && step >= 9;
  const labelW = showLabels ? Math.min(130, Math.max(...g.nodes.map((m) => measure(m.label, 11)))) : 0;
  const angle = step >= labelW + 6 ? 0 : step >= 14 ? Math.PI / 4 : Math.PI / 2;
  const labelH = showLabels ? (angle === 0 ? 16 : labelW * Math.sin(angle) + 10) : 4;
  const base = plot.y + plot.h - labelH - 10;
  const pos = [];
  order.forEach((i, k) => (pos[i] = { x: plot.x + step * (k + 0.5), y: base }));
  const maxSpan = Math.max(...g.edges.map((e) => Math.abs(pos[e.s].x - pos[e.t].x)), 1);
  // A quadratic curve peaks at half its control height.
  const lift = Math.min(1, ((base - plot.y - 8) * 2) / maxSpan);
  const width = edgeWidth(g);
  const ec = edgeColor(theme);
  fig.items.push({ t: 'line', x1: plot.x, y1: base, x2: plot.x + plot.w, y2: base, c: theme.grid });
  for (const e of g.edges) {
    if (e.s === e.t) continue;
    const a = pos[e.s];
    const b = pos[e.t];
    const span = Math.abs(a.x - b.x);
    fig.items.push({
      t: 'edge',
      z: 'plot',
      a: 'n' + e.s,
      b: 'n' + e.t,
      via: [(a.x + b.x) / 2, base - span * lift],
      c: g.hasGroups ? g.nodes[e.s].fill : ec,
      lw: width(e.w),
      alpha: g.hasGroups ? 0.55 : 0.75,
      arrow: directed,
      grp: ['n' + e.s, 'n' + e.t],
      tip: edgeTip(e, g, directed, args),
    });
  }
  g.nodes.forEach((node, i) => {
    const p = pos[i];
    const grp = ['n' + i, ...[...node.nbrs].map((j) => 'n' + j)];
    const key = g.hasGroups ? 'g:' + node.groupName : undefined;
    fig.items.push({ t: 'node', z: 'plot', id: 'n' + i, key, x: p.x, y: p.y, r: node.r, fill: node.fill, stroke: theme.surface, lw: 1.5, grp, fk: 'n' + i, tip: nodeTip(node, g, sizeBy, args, directed) });
    if (showLabels) {
      fig.items.push({
        t: 'text',
        z: 'plot',
        x: p.x,
        y: base + 12,
        s: node.label,
        size: 11,
        c: theme.textSecondary,
        a: angle === 0 ? 'center' : 'right',
        b: angle === 0 ? 'top' : 'middle',
        rot: angle === 0 ? 0 : -angle,
        max: angle === 0 ? step - 4 : labelW,
        key,
        grp,
      });
    }
  });
  fig.plot = plot;
  fig.zoom = true;
  fig.clip = true;
  graphTables(fig, g, directed, args);
  return { fig, notes };
}

// ---- chord ----------------------------------------------------------------------------------

export function chordDiagram(args, theme) {
  const notes = [];
  const g = prepareGraph(args, notes);
  need(g.nodes.length <= 80, `A chord diagram fits up to 80 nodes; this graph has ${g.nodes.length}. Use layout "matrix" or "force".`);
  const directed = !!args.directed;
  const n = g.nodes.length;
  // Without groups each node is its own colour (folded past eight).
  if (!g.hasGroups) for (const node of g.nodes) node.groupName = node.label;
  const colors = colorNodes({ ...g, hasGroups: true }, theme, notes);
  const legendItems = g.hasGroups ? groupLegend(g, colors) : [];
  const { fig, plot } = startFigure(args, theme, { legendItems });
  const M = Array.from({ length: n }, () => new Array(n).fill(0));
  for (const e of g.edges) {
    if (e.s === e.t) continue;
    M[e.s][e.t] += e.w;
    if (!directed) M[e.t][e.s] += e.w;
  }
  // Each node's arc holds its outgoing ribbons, then (directed) incoming ones.
  const outT = M.map((row) => row.reduce((a, b) => a + b, 0));
  const inT = M[0].map((_, j) => M.reduce((a, row) => a + row[j], 0));
  const total = g.nodes.map((_, i) => outT[i] + (directed ? inT[i] : 0));
  const sum = total.reduce((a, b) => a + b, 0);
  need(sum > 0, 'Every edge weight is zero (or there are no edges), so a chord diagram has nothing to show.');
  const order = orderNodes(g, args);
  const showLabels = (args.show_labels || 'auto') !== 'none';
  const labelW = showLabels ? Math.min(120, Math.max(...g.nodes.map((m) => measure(m.label, 11)))) + 10 : 0;
  const R = Math.max(30, Math.min(plot.w, plot.h) / 2 - labelW - 14);
  const thick = Math.max(8, R * 0.07);
  const r0 = R - thick;
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  const padA = Math.min(0.04, (Math.PI * 2 * 0.25) / n);
  const avail = Math.PI * 2 - padA * n;
  const arcs = [];
  let a = -Math.PI / 2;
  for (const i of order) {
    const span = (total[i] / sum) * avail;
    arcs[i] = { a0: a, a1: a + span };
    a += span + padA;
  }
  // Sub-arcs: slots on each node's arc, ordered by the angle of the other end.
  const angleOf = (i) => (arcs[i].a0 + arcs[i].a1) / 2;
  const slotsOut = [];
  const slotsIn = [];
  for (const i of order) {
    let cursor = arcs[i].a0;
    const scale = (arcs[i].a1 - arcs[i].a0) / (total[i] || 1);
    const rel = (j) => {
      let d = angleOf(j) - angleOf(i);
      while (d <= 0) d += Math.PI * 2;
      return -d;
    };
    const outs = order.filter((j) => M[i][j] > 0).sort((x, y) => rel(x) - rel(y));
    for (const j of outs) {
      const w = M[i][j] * scale;
      slotsOut[i * n + j] = { a0: cursor, a1: cursor + w };
      cursor += w;
    }
    if (directed) {
      const ins = order.filter((j) => M[j][i] > 0).sort((x, y) => rel(x) - rel(y));
      for (const j of ins) {
        const w = M[j][i] * scale;
        slotsIn[j * n + i] = { a0: cursor, a1: cursor + w };
        cursor += w;
      }
    }
  }
  const fmt = (v) => plain(v);
  const P = (r, ang) => [cx + r * Math.cos(ang), cy + r * Math.sin(ang)];
  // Ribbons first (under the arcs).
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (!(M[i][j] > 0)) continue;
      if (!directed && j < i) continue;
      const s = slotsOut[i * n + j];
      const t = directed ? slotsIn[i * n + j] : slotsOut[j * n + i];
      if (!s || !t) continue;
      const s0 = P(r0, s.a0);
      const t0 = P(r0, t.a0);
      const d = [
        ['M', ...s0],
        ['A', cx, cy, r0, s.a0, s.a1, false],
        ['Q', cx, cy, ...t0],
        ['A', cx, cy, r0, t.a0, t.a1, false],
        ['Q', cx, cy, ...s0],
        ['Z'],
      ];
      const src = g.nodes[i];
      const dst = g.nodes[j];
      const rows = [{ color: src.fill, label: args.weight_label || 'weight', value: fmt(M[i][j]) }];
      if (!directed && M[j][i] !== M[i][j]) rows.push({ color: dst.fill, label: 'reverse', value: fmt(M[j][i]) });
      fig.items.push({
        t: 'path',
        z: 'plot',
        d,
        fill: alpha(src.fill, 0.55),
        stroke: alpha(src.fill, 0.8),
        lw: 0.5,
        grp: ['n' + i, 'n' + j],
        key: g.hasGroups ? 'g:' + src.groupName : undefined,
        tip: { title: src.label + (directed ? ' → ' : ' — ') + dst.label, rows },
      });
    }
  }
  for (const i of order) {
    const node = g.nodes[i];
    const { a0, a1 } = arcs[i];
    const grp = ['n' + i, ...[...node.nbrs].map((j) => 'n' + j)];
    const rows = directed
      ? [
          { color: node.fill, label: 'out', value: fmt(outT[i]) },
          { color: node.fill, label: 'in', value: fmt(inT[i]) },
        ]
      : [{ color: node.fill, label: 'total', value: fmt(outT[i]) }];
    fig.items.push({
      t: 'path',
      z: 'plot',
      d: [['M', ...P(R, a0)], ['A', cx, cy, R, a0, a1, false], ['L', ...P(r0, a1)], ['A', cx, cy, r0, a1, a0, true], ['Z']],
      fill: node.fill,
      grp,
      fk: 'n' + i,
      tip: { title: node.label, rows },
    });
    if (showLabels && a1 - a0 > 0.012) {
      const am = (a0 + a1) / 2;
      const right = Math.cos(am) >= 0;
      fig.items.push({ t: 'text', z: 'plot', x: P(R + 6, am)[0], y: P(R + 6, am)[1], s: node.label, size: 11, c: theme.text, a: right ? 'left' : 'right', b: 'middle', rot: right ? am : am + Math.PI, max: labelW - 4, grp });
    }
  }
  fig.plot = plot;
  fig.zoom = true;
  fig.clip = true;
  graphTables(fig, g, directed, args);
  return { fig, notes };
}

// ---- adjacency matrix ----------------------------------------------------------------------

export function adjacencyMatrix(args, theme) {
  const notes = [];
  const g = prepareGraph(args, notes);
  need(g.nodes.length <= 400, `An adjacency matrix fits up to 400 nodes; this graph has ${g.nodes.length}.`);
  const directed = !!args.directed;
  const colors = colorNodes(g, theme, notes);
  const { fig, plot } = startFigure(args, theme, { legendItems: groupLegend(g, colors).map((l) => ({ ...l, shape: 'box', toggle: false })) });
  const n = g.nodes.length;
  const M = Array.from({ length: n }, () => new Array(n).fill(0));
  for (const e of g.edges) {
    M[e.s][e.t] += e.w;
    if (!directed && e.s !== e.t) M[e.t][e.s] += e.w;
  }
  const max = Math.max(...M.flat(), 0);
  const fmt = (v) => plain(v);
  const color = (v) => sequential(theme, 0.12 + 0.88 * (max ? v / max : 0));
  colorScaleLegend(fig, plot, { min: 0, max, color, fmt: (v) => compact(v), title: args.weight_label || 'weight' });
  const order = orderNodes(g, args);
  const showLabels = (args.show_labels || 'auto') !== 'none';
  const labelW = showLabels ? Math.min(120, Math.max(...g.nodes.map((m) => measure(m.label, 11)))) + 10 : 0;
  const strip = g.hasGroups ? 6 : 0;
  const cell = Math.max(1, Math.min((plot.w - labelW - strip) / n, (plot.h - labelW - strip) / n));
  const labelsFit = showLabels && cell >= 9;
  const lw = labelsFit ? labelW : 0;
  const side = cell * n;
  const x0 = plot.x + lw + strip + Math.max(0, (plot.w - lw - strip - side) / 2);
  const y0 = plot.y + lw + strip;
  const gap = cell >= 6 ? 1 : 0;
  order.forEach((i, r) => {
    const node = g.nodes[i];
    if (labelsFit) {
      fig.items.push({ t: 'text', x: x0 - strip - 6, y: y0 + (r + 0.5) * cell, s: node.label, size: Math.min(11, cell - 1), c: theme.textSecondary, a: 'right', b: 'middle', max: labelW - 6, grp: ['r' + i, 'c' + i] });
      fig.items.push({ t: 'text', x: x0 + (r + 0.5) * cell, y: y0 - strip - 6, s: node.label, size: Math.min(11, cell - 1), c: theme.textSecondary, a: 'left', b: 'middle', rot: -Math.PI / 2, max: labelW - 6, grp: ['r' + i, 'c' + i] });
    }
    if (strip) {
      fig.items.push({ t: 'rect', x: x0 - strip - 1, y: y0 + r * cell, w: strip - 1, h: cell, fill: node.fill });
      fig.items.push({ t: 'rect', x: x0 + r * cell, y: y0 - strip - 1, w: cell, h: strip - 1, fill: node.fill });
    }
  });
  fig.items.push({ t: 'rect', x: x0, y: y0, w: side, h: side, fill: null, stroke: theme.grid, lw: 1 });
  order.forEach((i, r) => {
    order.forEach((j, c) => {
      const v = M[i][j];
      if (!(v > 0)) return;
      fig.items.push({
        t: 'rect',
        x: x0 + c * cell + gap / 2,
        y: y0 + r * cell + gap / 2,
        w: cell - gap,
        h: cell - gap,
        r: cell >= 10 ? 2 : 0,
        fill: color(v),
        grp: ['r' + i, 'c' + j],
        tip: { title: g.nodes[i].label + (directed ? ' → ' : ' — ') + g.nodes[j].label, rows: [{ color: color(v), label: args.weight_label || 'weight', value: fmt(v) }] },
      });
    });
  });
  if (!labelsFit && showLabels) notes.push('The cells are too small for names; hover a cell to see which pair it is.');
  graphTables(fig, g, directed, args);
  return { fig, notes };
}

// ---- Sankey -------------------------------------------------------------------------------------

export function sankey(args, theme) {
  const notes = [];
  const byId = new Map();
  const nodes = [];
  const add = (id, extra) => {
    const key = String(id);
    if (!byId.has(key)) {
      byId.set(key, nodes.length);
      nodes.push({ id: key, label: key, group: null, color: null, in: [], out: [] });
    }
    if (extra) Object.assign(nodes[byId.get(key)], extra);
    return byId.get(key);
  };
  for (const n of args.nodes || []) add(n.id, { label: n.label || String(n.id), group: n.group ?? null, color: n.color ?? null });
  const links = args.links.map((l, i) => {
    need(l.value >= 0, `links[${i}].value must be zero or positive.`);
    need(String(l.source) !== String(l.target), `links[${i}] goes from "${l.source}" to itself; a Sankey flow must go somewhere else.`);
    const link = { s: add(l.source), t: add(l.target), v: l.value, i };
    nodes[link.s].out.push(link);
    nodes[link.t].in.push(link);
    return link;
  });
  // Columns by longest path from the sources; a cycle cannot be drawn.
  const state = new Array(nodes.length).fill(0);
  const depth = new Array(nodes.length).fill(0);
  const visit = (i, trail) => {
    if (state[i] === 2) return;
    if (state[i] === 1) {
      const loop = trail.slice(trail.indexOf(i)).concat(i).map((k) => nodes[k].label);
      throw new ChartInputError(`The flows contain a cycle (${loop.join(' → ')}); a Sankey diagram needs flows that never loop back. Remove or reverse one of those links.`);
    }
    state[i] = 1;
    for (const l of nodes[i].in) {
      visit(l.s, trail.concat(i));
      depth[i] = Math.max(depth[i], depth[l.s] + 1);
    }
    state[i] = 2;
  };
  nodes.forEach((_, i) => visit(i, []));
  const maxDepth = Math.max(...depth);
  // Sinks go to the last column (justified), so endings line up.
  nodes.forEach((n, i) => {
    n.col = n.out.length ? depth[i] : maxDepth;
    n.value = Math.max(n.in.reduce((a, l) => a + l.v, 0), n.out.reduce((a, l) => a + l.v, 0));
  });
  const cols = maxDepth + 1;

  // Colours: by group if given; else every node when eight or fewer; else
  // each first-column node gets a colour and passes it downstream.
  const hasGroups = nodes.some((n) => n.group != null);
  let legendItems = [];
  if (hasGroups) {
    const sizes = new Map();
    nodes.forEach((n) => sizes.set(String(n.group ?? 'Other'), (sizes.get(String(n.group ?? 'Other')) || 0) + n.value));
    const map = groupColors(nodes.map((n) => String(n.group ?? 'Other')), theme, notes, 'groups', sizes);
    nodes.forEach((n) => (n.fill = n.color || map.get(String(n.group ?? 'Other'))));
    legendItems = [...map.keys()].map((k) => ({ key: 'g:' + k, label: k, color: map.get(k), toggle: false }));
  } else if (nodes.length <= theme.series.length) {
    nodes.forEach((n, i) => (n.fill = n.color || theme.series[i]));
  } else {
    const first = nodes.filter((n) => n.col === 0);
    const sizes = new Map(first.map((n) => [n.id, n.value]));
    const map = groupColors(first.map((n) => n.id), theme, notes, 'starting nodes', sizes);
    const order = nodes.map((_, i) => i).sort((a, b) => nodes[a].col - nodes[b].col);
    for (const i of order) {
      const n = nodes[i];
      if (n.color) n.fill = n.color;
      else if (n.col === 0 || !n.in.length) n.fill = map.get(n.id) || theme.series[0];
      else n.fill = nodes[n.in.slice().sort((a, b) => b.v - a.v)[0].s].fill;
    }
  }

  const { fig, plot } = startFigure(args, theme, { legendItems });
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  const labelOf = (n) => n.label + (args.show_values === false ? '' : '  ' + compact(n.value, args.value_prefix || '', args.value_suffix || ''));
  const lastW = Math.min(180, Math.max(0, ...nodes.filter((n) => n.col === cols - 1).map((n) => measure(labelOf(n), 12)))) + 10;
  const nodeW = 12;
  const inner = { x: plot.x, w: plot.w - lastW, y: plot.y, h: plot.h };
  const colX = (c) => inner.x + (cols === 1 ? 0 : (c / (cols - 1)) * (inner.w - nodeW));
  const byCol = Array.from({ length: cols }, () => []);
  nodes.forEach((n, i) => byCol[n.col].push(i));
  const pad = Math.max(6, Math.min(16, inner.h / (Math.max(...byCol.map((c) => c.length)) * 4)));
  const ky = Math.min(...byCol.map((list) => (inner.h - (list.length - 1) * pad) / (list.reduce((a, i) => a + nodes[i].value, 0) || 1)));
  need(ky > 0, 'There is not enough height for these nodes. Make the chart taller.');
  for (const list of byCol) {
    let y = inner.y;
    for (const i of list) {
      const n = nodes[i];
      n.h = Math.max(1, n.value * ky);
      n.y = y;
      y += n.h + pad;
    }
  }
  const resolve = (list) => {
    list.sort((a, b) => nodes[a].y - nodes[b].y);
    let y = inner.y;
    for (const i of list) {
      const n = nodes[i];
      if (n.y < y) n.y = y;
      y = n.y + n.h + pad;
    }
    let bottom = inner.y + inner.h;
    for (let k = list.length - 1; k >= 0; k--) {
      const n = nodes[list[k]];
      if (n.y + n.h > bottom) n.y = bottom - n.h;
      bottom = n.y - pad;
    }
  };
  const center = (n) => n.y + n.h / 2;
  for (let iter = 0, alphaK = 1; iter < 24; iter++, alphaK *= 0.92) {
    for (let c = 1; c < cols; c++) {
      for (const i of byCol[c]) {
        const n = nodes[i];
        if (!n.in.length) continue;
        const w = n.in.reduce((a, l) => a + l.v, 0) || 1;
        const target = n.in.reduce((a, l) => a + center(nodes[l.s]) * l.v, 0) / w;
        n.y += (target - center(n)) * alphaK;
      }
      resolve(byCol[c]);
    }
    for (let c = cols - 2; c >= 0; c--) {
      for (const i of byCol[c]) {
        const n = nodes[i];
        if (!n.out.length) continue;
        const w = n.out.reduce((a, l) => a + l.v, 0) || 1;
        const target = n.out.reduce((a, l) => a + center(nodes[l.t]) * l.v, 0) / w;
        n.y += (target - center(n)) * alphaK;
      }
      resolve(byCol[c]);
    }
  }
  // Each node's links stack in the order of the far end, so bands never cross at the node.
  for (const n of nodes) {
    n.out.sort((a, b) => nodes[a.t].y - nodes[b.t].y);
    n.in.sort((a, b) => nodes[a.s].y - nodes[b.s].y);
    let y = n.y;
    for (const l of n.out) {
      l.y0 = y;
      y += l.v * ky;
    }
    y = n.y;
    for (const l of n.in) {
      l.y1 = y;
      y += l.v * ky;
    }
  }
  for (const l of links) {
    const a = nodes[l.s];
    const b = nodes[l.t];
    const x0 = colX(a.col) + nodeW;
    const x1 = colX(b.col);
    const h = l.v * ky;
    const xm = (x0 + x1) / 2;
    const share = a.value ? Math.round((l.v / a.value) * 100) + '% of ' + a.label : '';
    fig.items.push({
      t: 'path',
      d: [['M', x0, l.y0], ['C', xm, l.y0, xm, l.y1, x1, l.y1], ['L', x1, l.y1 + h], ['C', xm, l.y1 + h, xm, l.y0 + h, x0, l.y0 + h], ['Z']],
      fill: alpha(a.fill, theme.name === 'dark' ? 0.45 : 0.38),
      grp: ['n' + l.s, 'n' + l.t, 'l' + l.i],
      fk: 'l' + l.i,
      tip: { title: a.label + ' → ' + b.label, rows: [{ color: a.fill, label: share, value: fmt(l.v) }] },
    });
  }
  nodes.forEach((n, i) => {
    const x = colX(n.col);
    const grp = ['n' + i, ...n.in.map((l) => 'l' + l.i), ...n.out.map((l) => 'l' + l.i), ...n.in.map((l) => 'n' + l.s), ...n.out.map((l) => 'n' + l.t)];
    const inV = n.in.reduce((a, l) => a + l.v, 0);
    const outV = n.out.reduce((a, l) => a + l.v, 0);
    const rows = [];
    if (n.in.length) rows.push({ color: n.fill, label: 'in', value: fmt(inV) });
    if (n.out.length) rows.push({ color: n.fill, label: 'out', value: fmt(outV) });
    fig.items.push({ t: 'rect', x, y: n.y, w: nodeW, h: n.h, r: 2, fill: n.fill, grp, fk: 'n' + i, tip: { title: n.label, rows } });
    const last = n.col === cols - 1 && cols > 1;
    fig.items.push({
      t: 'text',
      x: last ? x + nodeW + 6 : x + nodeW + 6,
      y: n.y + n.h / 2,
      s: labelOf(n),
      size: 12,
      w: 500,
      c: theme.text,
      a: 'left',
      b: 'middle',
      max: last ? lastW - 8 : Math.max(40, (cols > 1 ? inner.w / (cols - 1) : inner.w) - nodeW - 16),
      halo: theme.surface,
      grp,
    });
  });
  addTable(fig, ['Source', 'Target', 'Value'], links.map((l) => [nodes[l.s].label, nodes[l.t].label, fmt(l.v)]), 'Flows');
  return { fig, notes };
}
