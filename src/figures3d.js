// 3D versions of the newer chart types: network (force layout in 3D), cone
// tree, treemap blocks, heatmap / calendar / matrix as bar grids, point
// clouds, vector arrows and the globe. Every builder returns { model, notes }
// for render3d.js.

import { baseModel, bar3d, formatValue, seriesLegend, valueAxis } from './charts3d.js';
import { createSim, runSim } from './force.js';
import { colorNodes, edgeColor, edgeTip, nodeSizes, nodeTip, prepareGraph } from './fig-network.js';
import { buildTree, colorer, each, maxDepthOf, squarify, tipFor } from './fig-hierarchy.js';
import { calendarDays, histogramArgs, valueColors } from './fig-stats.js';
import { resolveMap } from './fig-map.js';
import { countries, greatCircle, arcDegrees } from './geo.js';
import { ChartInputError, groupColors, mix, need, plain, sequential } from './figkit.js';
import { DIVERGING, SEQUENTIAL } from './theme.js';

const rampFor = (theme, diverging) => {
  if (!diverging) return SEQUENTIAL[theme.name];
  const d = DIVERGING[theme.name];
  return d.low.concat([d.mid], d.high);
};

// ---- network -------------------------------------------------------------------------

export function network3d(args, theme) {
  const notes = [];
  need(!args.layout || args.layout === 'force' || args.layout === 'matrix', `Layout "${args.layout}" has no 3D form; 3D is available for "force" and "matrix".`);
  if (args.layout === 'matrix') return matrix3d(args, theme);
  const g = prepareGraph(args, notes);
  const directed = !!args.directed;
  const big = g.nodes.length > 400;
  const sizeBy = nodeSizes(g, args, big ? 3 : 4, big ? 9 : 14);
  const colors = colorNodes(g, theme, notes);
  const groupIndex = new Map([...colors.keys()].map((k, i) => [k, i]));
  const sim = createSim(
    g.nodes.map((n) => ({ r: n.r, group: n.groupName })),
    g.edges.map((e) => ({ s: e.s, t: e.t, w: e.w })),
    { dims: 3, distance: 30, charge: -30, gravity: 0.05, groupPull: g.hasGroups ? 0.02 : 0 }
  );
  runSim(sim, 300);
  const rank = g.nodes.map((_, i) => i).sort((a, b) => g.nodes[b].r - g.nodes[a].r || g.nodes[b].degree - g.nodes[a].degree);
  const rankOf = [];
  rank.forEach((i, r) => (rankOf[i] = r));
  const label = (args.show_labels || 'auto') === 'none' ? () => false : (args.show_labels || 'auto') === 'all' ? () => true : (r) => r < 40;
  const maxW = Math.max(...g.edges.map((e) => e.w), 0) || 1;
  const varies = g.edges.some((e) => e.w !== g.edges[0]?.w);
  const ec = edgeColor(theme);
  const model = {
    ...baseModel(args, theme, 'space', { yaw: -20, pitch: 18 }),
    nodes: g.nodes.map((n, i) => ({
      p: [sim.nodes[i].x, sim.nodes[i].y, sim.nodes[i].z],
      r: n.r,
      color: n.fill,
      label: label(rankOf[i]) ? n.label : null,
      lp: g.nodes.length - rankOf[i],
      key: g.hasGroups ? groupIndex.get(n.groupName) : null,
      info: nodeTip(n, g, sizeBy, args, directed),
    })),
    edges: g.edges.filter((e) => e.s !== e.t).map((e) => ({ a: e.s, b: e.t, color: ec, width: varies ? 1 + 2.5 * Math.sqrt(e.w / maxW) : 1.2, alpha: 0.5, arrow: directed })),
    legend: seriesLegend(
      args,
      g.hasGroups ? [...colors.keys()].map((k, i) => ({ label: k, color: colors.get(k), key: 'point', index: i })) : [],
      g.hasGroups
    ),
    table: {
      header: ['Source', 'Target', args.weight_label || 'Weight'],
      rows: g.edges.map((e) => [g.nodes[e.s].label, g.nodes[e.t].label, plain(e.w)]),
    },
  };
  model.view.perspective = args.perspective ?? 0.5;
  void edgeTip;
  return { model, notes };
}

// A grid of values as bars: columns along x, rows into the depth, each bar
// coloured on the value ramp. Used by heatmap, calendar and matrix in 3D.
function gridBars(args, theme, { columns, rows, values, fmt, title, xTitle, zTitle, valueTitle }) {
  const notes = [];
  const flat = values.flat().filter((v) => typeof v === 'number');
  need(flat.length, 'Every value is null, so there is nothing to draw.');
  need(columns.length * rows.length <= 6000, `That is ${columns.length * rows.length} bars; 3D grids fit up to 6000. Use the 2D heatmap.`);
  const scale = valueColors(flat, theme, args);
  const lo = Math.min(...flat);
  const hi = Math.max(...flat);
  const model = {
    ...baseModel(args, theme, 'cartesian', { yaw: -30, pitch: 32 }),
    x: { type: 'category', labels: columns, title: xTitle || '' },
    y: valueAxis(Math.min(0, lo), Math.max(0, hi), { zero: true, prefix: args.value_prefix, suffix: args.value_suffix, title: valueTitle }),
    z: { type: 'category', labels: rows, title: zTitle || '' },
    box: { w: 1.6, h: 0.8, d: Math.min(1.6, Math.max(0.5, (1.6 * rows.length) / columns.length)) },
    barFill: 0.78,
    series: rows.map((r, j) => ({
      name: r,
      color: theme.series[0],
      mark: 'bar',
      row: j,
      points: values[j].map((v, i) => ({ x: i, y: v, xl: columns[i], color: typeof v === 'number' ? scale.color(v) : null, info: { title: r + ' · ' + columns[i], rows: [{ color: typeof v === 'number' ? scale.color(v) : theme.grid, label: title || 'value', value: typeof v === 'number' ? fmt(v) : 'no data' }] } })),
    })),
    legend: null,
    rampLegend: { ramp: rampFor(theme, scale.diverging), minLabel: fmt(scale.min), maxLabel: fmt(scale.max), title: title || '' },
    table: { header: [''].concat(columns), rows: rows.map((r, j) => [r].concat(values[j].map((v) => (typeof v === 'number' ? fmt(v) : '')))) },
  };
  return { model, notes };
}

export function heatmap3d(args, theme) {
  const fmt = (v) => formatValue(v, args.value_prefix || '', args.value_suffix || '');
  return gridBars(args, theme, { columns: args.columns, rows: args.rows, values: args.values, fmt, title: args.value_label, xTitle: args.x_axis_label, zTitle: args.y_axis_label, valueTitle: args.value_label });
}

export function calendar3d(args, theme) {
  const cal = calendarDays(args);
  need(cal.spans.length === 1, 'In 3D a calendar shows one year; these days span several. Use the 2D calendar, or pass one year.');
  const sp = cal.spans[0];
  const DAY = 86400000;
  const columns = Array.from({ length: sp.weeks }, (_, w) => {
    const d = new Date(sp.startWeek + w * 7 * DAY);
    return d.getUTCDate() <= 7 ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()] : '';
  });
  // Unique labels: the category axis keys on them.
  const cols = columns.map((c, w) => c || String.fromCharCode(0x200b).repeat(w + 1));
  const rows = cal.mondayFirst ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const values = rows.map(() => new Array(sp.weeks).fill(null));
  for (let day = sp.first; day <= sp.last; day += DAY) {
    const v = cal.byDay.get(day);
    if (v == null) continue;
    values[cal.weekday(day)][Math.floor((day - sp.startWeek) / DAY / 7)] = v;
  }
  const fmt = (v) => formatValue(v, args.value_prefix || '', args.value_suffix || '');
  const out = gridBars(args, theme, { columns: cols, rows, values, fmt, title: args.value_label, valueTitle: args.value_label });
  out.model.box = { w: 1.9, h: 0.5, d: 0.45 };
  out.model.view = { ...out.model.view, yaw: args.rotation ?? -12, pitch: args.elevation ?? 40 };
  return out;
}

export function matrix3d(args, theme) {
  const notes = [];
  const g = prepareGraph(args, notes);
  need(g.nodes.length <= 80, `A 3D matrix fits up to 80 nodes; this graph has ${g.nodes.length}. Use the 2D matrix.`);
  const n = g.nodes.length;
  const M = Array.from({ length: n }, () => new Array(n).fill(0));
  for (const e of g.edges) {
    M[e.s][e.t] += e.w;
    if (!args.directed && e.s !== e.t) M[e.t][e.s] += e.w;
  }
  const labels = g.nodes.map((x) => x.label);
  const out = gridBars({ ...args, value_prefix: '', value_suffix: '' }, theme, { columns: labels, rows: labels, values: M.map((r) => r.map((v) => (v > 0 ? v : null))), fmt: plain, title: args.weight_label || 'weight' });
  out.notes.push(...notes);
  return out;
}

export function histogram3d(args, theme) {
  const { barArgs, notes } = histogramArgs(args);
  const out = bar3d(barArgs, theme);
  out.notes.unshift(...notes);
  return out;
}

// ---- hierarchy -------------------------------------------------------------------------

export function hierarchy3d(args, theme) {
  const layout = args.layout || 'treemap';
  if (layout === 'treemap') return treemap3d(args, theme);
  if (layout === 'tree' || layout === 'dendrogram' || layout === 'radial_tree') return coneTree(args, theme);
  throw new ChartInputError(`Layout "${layout}" has no 3D form; 3D is available for "treemap" (blocks) and "tree" (a cone tree).`);
}

function treemap3d(args, theme) {
  const notes = [];
  const root = buildTree(args);
  const maxDepth = Math.min(args.max_depth ?? 3, maxDepthOf(root));
  const { color } = colorer(root, theme, notes, args);
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  const S = 100;
  const layout = (n, x, y, w, h) => {
    Object.assign(n, { x, y, w, h });
    if (!n.children.length || n.depth >= maxDepth) return;
    const pad = n.depth >= 1 ? Math.min(w, h) * 0.04 : 0;
    squarify(n.children, x + pad, y + pad, w - pad * 2, h - pad * 2);
    for (const c of n.children) layout(c, c.x, c.y, c.w, c.h);
  };
  layout(root, 0, 0, S, S * 0.7);
  const metrics = [];
  each(root, (d) => d.metric != null && metrics.push(d.metric));
  const mLo = Math.min(...metrics);
  const mHi = Math.max(...metrics);
  const maxV = Math.max(...(() => {
    const v = [];
    each(root, (d) => (!d.children.length || d.depth >= maxDepth) && v.push(d.value));
    return v;
  })());
  const plinth = 1.2;
  const blocks = [];
  each(root, (n) => {
    if (n === root || n.depth > maxDepth || !(n.w > 0.05 && n.h > 0.05)) return;
    const leaf = !n.children.length || n.depth >= maxDepth;
    const base = (n.depth - 1) * plinth;
    // Leaves rise by their metric when there is one, else by their value.
    const height = leaf ? (metrics.length && n.metric != null ? 2 + 22 * ((n.metric - mLo) / (mHi - mLo || 1)) : 2 + 22 * Math.sqrt(n.value / maxV)) : plinth;
    const g = 0.25;
    blocks.push({
      x0: n.x + g,
      x1: n.x + n.w - g,
      z0: n.y + g,
      z1: n.y + n.h - g,
      y0: base,
      y1: base + height,
      color: leaf ? color(n) : mix(color(n), theme.surface, 0.55),
      label: leaf ? n.name : null,
      info: tipFor(n, root, fmt, args, color),
    });
  });
  if (metrics.length) notes.push(`Block height shows ${args.metric_label || 'the metric'}; floor area shows the value.`);
  else notes.push('Floor area shows each value; height repeats it, so differences are easier to see when turning the chart.');
  const model = {
    ...baseModel(args, theme, 'space', { yaw: -25, pitch: 40 }),
    blocks,
    floor: true,
    legend: null,
    table: { header: ['Path', 'Value'], rows: (() => {
      const r = [];
      each(root, (d) => d !== root && r.push([d.path.slice(1).join(' / '), fmt(d.value)]));
      return r;
    })() },
  };
  model.view.perspective = args.perspective ?? 0.4;
  return { model, notes };
}

function coneTree(args, theme) {
  const notes = [];
  const root = buildTree(args);
  const maxDepth = Math.min(args.max_depth ?? 8, maxDepthOf(root));
  let count = 0;
  each(root, (d) => d.depth <= maxDepth && count++);
  need(count <= 3000, `A cone tree fits up to 3000 nodes; this one shows ${count}. Lower max_depth.`);
  const { color } = colorer(root, theme, notes, args);
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  // Each subtree needs a footprint; children sit on a ring under their parent.
  const foot = (n) => {
    const kids = n.depth < maxDepth ? n.children : [];
    if (!kids.length) return (n.rad = 1);
    kids.forEach(foot);
    const ring = kids.length === 1 ? 0 : kids.reduce((a, c) => a + c.rad * 2, 0) / (2 * Math.PI);
    n.ring = Math.max(ring, kids.length > 1 ? Math.max(...kids.map((c) => c.rad)) : 0);
    return (n.rad = Math.max(1, n.ring + Math.max(...kids.map((c) => c.rad))));
  };
  foot(root);
  const level = Math.max(3, root.rad * 0.55);
  const nodes = [];
  const edges = [];
  const place = (n, x, y, z, parentIndex) => {
    const i = nodes.length;
    const leaf = !n.children.length || n.depth >= maxDepth;
    nodes.push({ p: [x, y, z], r: leaf ? 4 : 5.5, color: color(n), label: n.depth <= 1 || (leaf && count <= 60) ? n.name : null, lp: 10 - n.depth, info: tipFor(n, root, fmt, args, color) });
    if (parentIndex != null) edges.push({ a: parentIndex, b: i, color: mix(theme.textSecondary, theme.surface, 0.4), width: 1.2, alpha: 0.7 });
    if (leaf) return;
    const kids = n.children;
    const total = kids.reduce((a, c) => a + c.rad, 0);
    let a = 0;
    for (const c of kids) {
      const ang = ((a + c.rad / 2) / total) * Math.PI * 2;
      a += c.rad;
      place(c, x + n.ring * Math.cos(ang), y - level, z + n.ring * Math.sin(ang), i);
    }
  };
  place(root, 0, 0, 0, null);
  const model = {
    ...baseModel(args, theme, 'space', { yaw: -20, pitch: 24 }),
    nodes,
    edges,
    legend: null,
    table: { header: ['Path', 'Value'], rows: (() => {
      const r = [];
      each(root, (d) => d !== root && d.depth <= maxDepth && r.push([d.path.slice(1).join(' / '), fmt(d.value)]));
      return r;
    })() },
  };
  model.view.perspective = args.perspective ?? 0.45;
  return { model, notes };
}

// ---- point cloud and vectors -------------------------------------------------------------

export function pointCloud(args, theme) {
  const notes = [];
  const pts = args.points;
  need(pts.length, 'There are no points.');
  const range = (k) => [Math.min(...pts.map((p) => p[k])), Math.max(...pts.map((p) => p[k]))];
  const hasGroups = pts.some((p) => p.group != null);
  const hasValues = !hasGroups && pts.some((p) => typeof p.value === 'number');
  const fmt = plain;
  let series;
  let legend = null;
  let rampLegend = null;
  const base = (p) => ({ x: p.x, y: p.y, z: p.z, xl: fmt(p.x), yl: fmt(p.y), zl: fmt(p.z), label: p.label });
  if (hasGroups) {
    const colors = groupColors(pts.map((p) => String(p.group ?? 'Other')), theme, notes, 'groups');
    if ([...colors.keys()].length > 3) notes.push('More than three groups in one cloud: colours are only reliably told apart up to three. Consider fewer groups.');
    series = [...colors.keys()].map((name) => ({ name, color: colors.get(name), mark: 'dot', r: args.point_size ?? 2.4, points: pts.filter((p) => String(p.group ?? 'Other') === name).map(base) }));
    legend = seriesLegend(args, series.map((s, i) => ({ label: s.name, color: s.color, key: 'point', index: i })), series.length > 1);
  } else if (hasValues) {
    const vals = pts.map((p) => p.value).filter((v) => typeof v === 'number');
    const scale = valueColors(vals, theme, args);
    series = [{ name: args.value_label || 'value', color: theme.series[0], mark: 'dot', r: args.point_size ?? 2.4, points: pts.map((p) => ({ ...base(p), color: typeof p.value === 'number' ? scale.color(p.value) : theme.grid, extra: [{ color: typeof p.value === 'number' ? scale.color(p.value) : theme.grid, label: args.value_label || 'value', value: fmt(p.value) }] })) }];
    rampLegend = { ramp: rampFor(theme, scale.diverging), minLabel: fmt(scale.min), maxLabel: fmt(scale.max), title: args.value_label || '' };
  } else {
    series = [{ name: 'points', color: theme.series[0], mark: 'dot', r: args.point_size ?? 2.4, points: pts.map(base) }];
  }
  const model = {
    ...baseModel(args, theme, 'cartesian', { yaw: -32, pitch: 22 }),
    x: valueAxis(...range('x'), { title: args.x_axis_label }),
    y: valueAxis(...range('y'), { title: args.y_axis_label }),
    z: valueAxis(...range('z'), { title: args.z_axis_label }),
    box: { w: 1.4, h: 1, d: 1.2 },
    series,
    legend,
    rampLegend,
    table: { header: ['x', 'y', 'z'].concat(hasGroups ? ['group'] : hasValues ? [args.value_label || 'value'] : [], pts.some((p) => p.label) ? ['label'] : []), rows: pts.map((p) => [fmt(p.x), fmt(p.y), fmt(p.z)].concat(hasGroups ? [String(p.group ?? '')] : hasValues ? [fmt(p.value)] : [], pts.some((q) => q.label) ? [p.label || ''] : [])) },
  };
  return { model, notes };
}

export function vector3d(args, theme) {
  const notes = [];
  const vs = args.vectors.map((v) => ({ ...v, z: v.z ?? 0, dz: v.dz ?? 0 }));
  need(vs.length, 'There are no vectors.');
  const mag = (v) => Math.hypot(v.dx, v.dy, v.dz);
  const maxM = Math.max(...vs.map(mag)) || 1;
  const minM = Math.min(...vs.map(mag));
  const span = (k) => Math.max(...vs.map((v) => v[k])) - Math.min(...vs.map((v) => v[k])) || 1;
  // The longest arrow spans about the typical spacing between points.
  const spacing = Math.cbrt((span('x') * span('y') * Math.max(span('z'), 1e-9 + (vs.some((v) => v.z) ? 0 : span('x')))) / vs.length);
  const k = ((spacing * 0.9) / maxM) * (args.arrow_scale ?? 1);
  const color = (m) => sequential(theme, 0.3 + 0.7 * ((m - minM) / (maxM - minM || 1)));
  const range = (key, dkey) => {
    const all = vs.flatMap((v) => [v[key], v[key] + v[dkey] * k]);
    return [Math.min(...all), Math.max(...all)];
  };
  const model = {
    ...baseModel(args, theme, 'cartesian', { yaw: -32, pitch: 22 }),
    x: valueAxis(...range('x', 'dx'), { title: args.x_axis_label }),
    y: valueAxis(...range('y', 'dy'), { title: args.y_axis_label }),
    z: valueAxis(...range('z', 'dz'), { title: args.z_axis_label }),
    box: { w: 1.4, h: 1, d: 1.2 },
    series: [
      {
        name: 'vectors',
        color: theme.series[0],
        mark: 'arrow',
        points: vs.map((v) => {
          const m = mag(v);
          const c = color(m);
          return { x: v.x, y: v.y, z: v.z, dx: v.dx * k, dy: v.dy * k, dz: v.dz * k, color: c, info: { title: `(${plain(v.x)}, ${plain(v.y)}, ${plain(v.z)})`, rows: [{ color: c, label: 'vector', value: `(${plain(v.dx)}, ${plain(v.dy)}, ${plain(v.dz)})` }, { color: c, label: args.magnitude_label || 'magnitude', value: plain(m) }] } };
        }),
      },
    ],
    legend: null,
    rampLegend: { ramp: SEQUENTIAL[theme.name].slice(2), minLabel: plain(minM), maxLabel: plain(maxM), title: args.magnitude_label || 'magnitude' },
    table: { header: ['x', 'y', 'z', 'dx', 'dy', 'dz', 'Magnitude'], rows: vs.map((v) => [v.x, v.y, v.z, v.dx, v.dy, v.dz, mag(v)].map(plain)) },
  };
  return { model, notes };
}

// ---- globe ---------------------------------------------------------------------------------

export function globe3d(args, theme) {
  const notes = [];
  const data = resolveMap(args, theme, notes);
  const land = mix(theme.surface, theme.textSecondary, theme.name === 'dark' ? 0.32 : 0.22);
  const coarse = countries('coarse');
  const have = new Set(coarse.map((c) => c.name));
  const extra = data.regions.filter((r) => !have.has(r.country.name)).map((r) => r.country);
  const list = coarse.concat(extra).map((c) => {
    const r = data.byCountry.get(c.name);
    const color = r ? data.regionColor(r) : null;
    const rings = [];
    for (const poly of c.polys) {
      for (const ring of poly) {
        // Tenths of a degree, thinned to points at least 0.4 degrees apart.
        const flat = [];
        let last = null;
        for (const [lon, lat] of ring) {
          if (last && Math.abs(lon - last[0]) + Math.abs(lat - last[1]) < 0.4) continue;
          flat.push(Math.round(lon * 10), Math.round(lat * 10));
          last = [lon, lat];
        }
        if (flat.length >= 6) rings.push(flat);
      }
    }
    const info = r ? { title: r.name, rows: [typeof r.value === 'number' ? { color, label: args.value_label || 'value', value: data.fmt(r.value) } : null, r.category != null ? { color, label: 'category', value: String(r.category) } : null].filter(Boolean) } : null;
    return { rings, color, info };
  });
  // Face the data: the mean marker / region position, or Greenwich.
  const pts = data.markers.map((m) => [m.lon, m.lat]).concat(data.regions.map((r) => {
    const ring = r.country.polys[0]?.[0] || [[0, 0]];
    return ring[0];
  }));
  let lon0 = 0;
  let lat0 = 20;
  if (pts.length) {
    // Circular mean of longitude.
    const sx = pts.reduce((a, p) => a + Math.cos((p[0] * Math.PI) / 180), 0);
    const sy = pts.reduce((a, p) => a + Math.sin((p[0] * Math.PI) / 180), 0);
    lon0 = (Math.atan2(sy, sx) * 180) / Math.PI;
    lat0 = Math.max(-50, Math.min(50, pts.reduce((a, p) => a + p[1], 0) / pts.length));
  }
  const ocean = theme.name === 'dark' ? ['#1d2a3a', '#121a24'] : ['#f3f8fe', '#dfeaf6'];
  const model = {
    ...baseModel(args, theme, 'globe', { yaw: -lon0, pitch: lat0 }),
    countries: list,
    land,
    border: theme.surface,
    ocean,
    graticule: theme.name === 'dark' ? '#2a3646' : '#cfdbe8',
    markers: data.markers.map((m, rank) => ({
      lon: m.lon,
      lat: m.lat,
      r: data.markerRadius(m, 16),
      color: m.fill,
      key: null,
      label: m.label != null && (args.show_labels ?? 'auto') !== 'none' ? String(m.label) : null,
      lp: Math.abs(m.value || 0),
      info: { title: m.label ?? `Marker ${m.i + 1}`, rows: [typeof m.value === 'number' ? { color: m.fill, label: args.size_label || 'value', value: plain(m.value) } : null, m.status != null ? { color: m.fill, label: 'status', value: String(m.status) } : m.group != null ? { color: m.fill, label: 'group', value: String(m.group) } : null].filter(Boolean) },
      rank,
    })),
    links: data.links.map((l) => {
      const path = greatCircle([l.a.lon, l.a.lat], [l.b.lon, l.b.lat], 48);
      const lift = 0.04 + 0.22 * (arcDegrees([l.a.lon, l.a.lat], [l.b.lon, l.b.lat]) / 180);
      const color = data.byStatus || !l.a.marker ? (theme.name === 'dark' ? '#e7c76a' : '#b07d00') : l.a.marker.fill;
      return {
        path: path.map(([lon, lat], i) => [lon, lat, lift * Math.sin((Math.PI * i) / (path.length - 1))]),
        color,
        width: data.maxL ? 1 + 3 * Math.sqrt((l.value || 0) / data.maxL) : 1.5,
        info: { title: l.a.name + ' → ' + l.b.name, rows: [typeof l.value === 'number' ? { color, label: 'value', value: plain(l.value) } : { color, label: '', value: l.label || 'link' }] },
      };
    }),
    legend: { position: data.legendItems.length ? 'top' : 'none', items: data.legendItems.map((l, i) => ({ label: l.label, color: l.color, key: l.shape === 'point' ? 'point' : 'box', index: 'lg' + i })) },
    rampLegend: data.scale ? { ramp: rampFor(theme, data.scale.diverging), minLabel: data.fmt(data.scale.min), maxLabel: data.fmt(data.scale.max) } : null,
    table: {
      header: ['Name', 'Latitude', 'Longitude', 'Value'],
      rows: data.markers.map((m) => [m.label ?? '', plain(m.lat), plain(m.lon), typeof m.value === 'number' ? plain(m.value) : '']).concat(data.regions.map((r) => [r.name, '', '', typeof r.value === 'number' ? data.fmt(r.value) : String(r.category ?? '')])),
    },
  };
  // Legend clicks hide markers of that group / status.
  model.markers.forEach((mk, i) => {
    const key = data.markerKey(data.markers[i]);
    const idx = data.legendItems.findIndex((l) => l.key === key);
    mk.key = idx >= 0 ? 'lg' + idx : null;
  });
  model.view.perspective = 0;
  model.view.pitchMin = -80;
  model.view.pitchMax = 80;
  return { model, notes };
}
