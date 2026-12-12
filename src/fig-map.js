// Maps: a choropleth (regions coloured by value or category), markers
// (sized by value, coloured by group or status) and links drawn as great
// circles. The 3D globe (figures3d.js) uses the same resolved data.

import { countries, equalEarth, findCountry, greatCircle, mercator } from './geo.js';
import { valueColors } from './fig-stats.js';
import {
  addTable,
  alpha,
  colorScaleLegend,
  compact,
  groupColors,
  mix,
  need,
  plain,
  startFigure,
  statusColor,
  statusRole,
} from './figkit.js';

/** Resolves the caller's regions, markers and links, and picks colours. */
export function resolveMap(args, theme, notes) {
  const fmt = (v) => (args.value_prefix || '') + plain(v) + (args.value_suffix || '');
  const regions = [];
  const unmatched = [];
  for (const r of args.regions || []) {
    const c = findCountry(r.name);
    if (!c) unmatched.push(r.name);
    else regions.push({ ...r, country: c });
  }
  if (unmatched.length) {
    notes.push(`No country matched ${unmatched.slice(0, 8).map((u) => `"${u}"`).join(', ')}${unmatched.length > 8 ? ` and ${unmatched.length - 8} more` : ''}. Use an English name, an ISO alpha-2 code ("DE") or an ISO numeric code ("276").`);
  }
  const numeric = regions.filter((r) => typeof r.value === 'number');
  const categorical = regions.filter((r) => r.category != null && typeof r.value !== 'number');
  let regionColor = () => null;
  let scale = null;
  let categories = null;
  if (numeric.length) {
    scale = valueColors(numeric.map((r) => r.value), theme, args);
    regionColor = (r) => (typeof r.value === 'number' ? scale.color(r.value) : null);
  }
  if (categorical.length) {
    categories = groupColors(categorical.map((r) => String(r.category)), theme, notes, 'region categories');
    const prev = regionColor;
    regionColor = (r) => prev(r) || (r.category != null ? categories.get(String(r.category)) : null);
  }
  const byCountry = new Map(regions.map((r) => [r.country.name, r]));

  // Markers.
  const markers = (args.markers || []).map((m, i) => {
    need(Math.abs(m.lat) <= 90 && Math.abs(m.lon) <= 180, `markers[${i}]: lat must be within ±90 and lon within ±180.`);
    return { ...m, i, role: statusRole(m.status) };
  });
  const byStatus = markers.some((m) => m.status != null);
  let markerGroups = null;
  if (!byStatus && markers.some((m) => m.group != null)) {
    markerGroups = groupColors(markers.map((m) => String(m.group ?? 'Other')), theme, notes, 'marker groups');
  }
  const markerColor = (m) => m.color || (byStatus ? (m.role ? statusColor(m.role) : mix(theme.textSecondary, theme.surface, 0.2)) : markerGroups ? markerGroups.get(String(m.group ?? 'Other')) : theme.series[0]);
  const maxV = Math.max(0, ...markers.map((m) => (typeof m.value === 'number' ? Math.abs(m.value) : 0)));
  const sized = maxV > 0;
  const markerRadius = (m, big = 22) => (sized ? 3.5 + (big - 3.5) * Math.sqrt(Math.abs(m.value || 0) / maxV) : 5);
  for (const m of markers) m.fill = markerColor(m);

  // Links: endpoints are marker labels / ids or {lat, lon}.
  const markerAt = new Map();
  for (const m of markers) {
    if (m.id != null) markerAt.set(String(m.id), m);
    if (m.label != null && !markerAt.has(String(m.label))) markerAt.set(String(m.label), m);
  }
  const point = (end, where) => {
    if (end && typeof end === 'object' && typeof end.lat === 'number') return { lon: end.lon, lat: end.lat, name: end.label || `${end.lat}, ${end.lon}` };
    const m = markerAt.get(String(end));
    need(m, `${where}: "${end}" is not the label or id of a marker. Give a marker's label, or {lat, lon}.`);
    return { lon: m.lon, lat: m.lat, name: m.label ?? String(end), marker: m };
  };
  const links = (args.links || []).map((l, i) => ({ ...l, a: point(l.from, `links[${i}].from`), b: point(l.to, `links[${i}].to`), i }));
  const maxL = Math.max(0, ...links.map((l) => l.value || 0));

  // Legend entries.
  const legendItems = [];
  if (categories) for (const [k, c] of categories) legendItems.push({ key: 'rc:' + k, label: k, color: c, toggle: false });
  if (byStatus) {
    for (const role of ['good', 'warning', 'serious', 'critical']) {
      const m = markers.find((x) => x.role === role);
      if (m) legendItems.push({ key: 'ms:' + role, label: String(m.status), color: statusColor(role), shape: 'point' });
    }
  } else if (markerGroups) for (const [k, c] of markerGroups) legendItems.push({ key: 'mg:' + k, label: k, color: c, shape: 'point' });
  const markerKey = (m) => (byStatus ? (m.role ? 'ms:' + m.role : undefined) : markerGroups ? 'mg:' + String(m.group ?? 'Other') : undefined);

  return { fmt, regions, byCountry, regionColor, scale, categories, markers, markerRadius, links, maxL, legendItems, markerKey, byStatus };
}

function bboxOf(country) {
  // The largest polygon (the mainland) decides the frame, so islands and
  // territories across the world do not stretch it.
  let best = null;
  for (const poly of country.polys) {
    const ring = poly[0];
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const [lon, lat] of ring) {
      x0 = Math.min(x0, lon);
      x1 = Math.max(x1, lon);
      y0 = Math.min(y0, lat);
      y1 = Math.max(y1, lat);
    }
    const area = (x1 - x0) * (y1 - y0);
    if (!best || area > best.area) best = { x0, x1, y0, y1, area };
  }
  return best;
}

/** The lon/lat box to show: the world, named countries, or the data. */
function extentFor(args, data, notes) {
  const focus = args.focus ?? 'auto';
  if (focus === 'world') return null;
  let box = null;
  const grow = (x0, x1, y0, y1) => {
    box = box ? { x0: Math.min(box.x0, x0), x1: Math.max(box.x1, x1), y0: Math.min(box.y0, y0), y1: Math.max(box.y1, y1) } : { x0, x1, y0, y1 };
  };
  if (Array.isArray(focus)) {
    for (const name of focus) {
      const c = findCountry(name);
      if (!c) notes.push(`focus: no country matched "${name}".`);
      else {
        const b = bboxOf(c);
        grow(b.x0, b.x1, b.y0, b.y1);
      }
    }
    if (!box) return null;
  } else {
    for (const r of data.regions) {
      const b = bboxOf(r.country);
      grow(b.x0, b.x1, b.y0, b.y1);
    }
    for (const m of data.markers) grow(m.lon, m.lon, m.lat, m.lat);
    for (const l of data.links) {
      grow(l.a.lon, l.a.lon, l.a.lat, l.a.lat);
      grow(l.b.lon, l.b.lon, l.b.lat, l.b.lat);
    }
    if (!box || box.x1 - box.x0 > 110 || box.y1 - box.y0 > 70) return null;
  }
  // Pad, and never zoom closer than a small country.
  const w = Math.max(box.x1 - box.x0, 16);
  const h = Math.max(box.y1 - box.y0, 10);
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  return { x0: Math.max(-180, cx - w * 0.62), x1: Math.min(180, cx + w * 0.62), y0: Math.max(-85, cy - h * 0.62), y1: Math.min(85, cy + h * 0.62) };
}

export function mapFigure(args, theme) {
  const notes = [];
  const data = resolveMap(args, theme, notes);
  const { fig, plot } = startFigure(args, theme, { legendItems: data.legendItems, legendAuto: data.legendItems.length > 0 });
  if (data.scale) {
    colorScaleLegend(fig, plot, { min: data.scale.min, max: data.scale.max, color: data.scale.color, fmt: (v) => compact(v, args.value_prefix || '', args.value_suffix || ''), title: args.value_label });
  }
  const extent = extentFor(args, data, notes);
  const projName = args.projection && args.projection !== 'auto' ? args.projection : extent && extent.y1 - extent.y0 < 60 ? 'mercator' : 'equal_earth';
  const project = projName === 'mercator' ? mercator : equalEarth;
  const showAntarctica = args.show_antarctica ?? data.regions.some((r) => r.country.name === 'Antarctica');
  // Fit the extent (or the whole world) into the plot.
  const frame = [];
  const box = extent || { x0: -180, x1: 180, y0: showAntarctica ? -90 : -58, y1: 84 };
  for (let k = 0; k <= 24; k++) {
    const lon = box.x0 + ((box.x1 - box.x0) * k) / 24;
    const lat = box.y0 + ((box.y1 - box.y0) * k) / 24;
    frame.push(project(lon, box.y0), project(lon, box.y1), project(box.x0, lat), project(box.x1, lat));
  }
  const fx0 = Math.min(...frame.map((p) => p[0]));
  const fx1 = Math.max(...frame.map((p) => p[0]));
  const fy0 = Math.min(...frame.map((p) => p[1]));
  const fy1 = Math.max(...frame.map((p) => p[1]));
  const s = Math.min(plot.w / (fx1 - fx0), plot.h / (fy1 - fy0));
  const ox = plot.x + (plot.w - s * (fx1 - fx0)) / 2 - s * fx0;
  const oy = plot.y + (plot.h - s * (fy1 - fy0)) / 2 - s * fy0;
  const P = (lon, lat) => {
    const [x, y] = project(lon, lat);
    return [Math.round((ox + s * x) * 10) / 10, Math.round((oy + s * y) * 10) / 10];
  };
  const fine = (box.x1 - box.x0) < 100;
  const base = countries(fine ? 'fine' : 'coarse');
  // Countries with data that the coarse set leaves out (small states) come from the fine set.
  const have = new Set(base.map((c) => c.name));
  const extra = fine ? [] : data.regions.filter((r) => !have.has(r.country.name)).map((r) => r.country);
  const land = mix(theme.surface, theme.textSecondary, theme.name === 'dark' ? 0.2 : 0.13);
  const items = fig.items;
  if (!extent) {
    // The outline of the whole world, as the "sea".
    const edge = [];
    for (let lat = -90; lat <= 90; lat += 5) edge.push(P(-180, lat));
    for (let lat = 90; lat >= -90; lat -= 5) edge.push(P(180, lat));
    if (!showAntarctica) {
      // Cropped at the bottom of the frame: no sea outline is drawn.
    } else items.push({ t: 'path', z: 'plot', d: [['M', ...edge[0]], ...edge.slice(1).map((p) => ['L', ...p]), ['Z']], fill: mix(theme.surface, theme.series[0], 0.04), stroke: theme.grid, lw: 1 });
  }
  const viewX0 = plot.x - 40;
  const viewX1 = plot.x + plot.w + 40;
  const viewY0 = plot.y - 40;
  const viewY1 = plot.y + plot.h + 40;
  let points = 0;
  const regionRows = [];
  for (const c of base.concat(extra)) {
    if (!showAntarctica && c.name === 'Antarctica') continue;
    const r = data.byCountry.get(c.name);
    const color = r ? data.regionColor(r) : null;
    const d = [];
    for (const poly of c.polys) {
      for (const ring of poly) {
        const pts = [];
        let last = null;
        let bx0 = Infinity;
        let bx1 = -Infinity;
        let by0 = Infinity;
        let by1 = -Infinity;
        for (const [lon, lat] of ring) {
          const p = P(lon, lat);
          if (last && Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 0.8) continue;
          pts.push(p);
          last = p;
          bx0 = Math.min(bx0, p[0]);
          bx1 = Math.max(bx1, p[0]);
          by0 = Math.min(by0, p[1]);
          by1 = Math.max(by1, p[1]);
        }
        if (pts.length < 3) continue;
        if (bx1 < viewX0 || bx0 > viewX1 || by1 < viewY0 || by0 > viewY1) continue;
        if ((bx1 - bx0) * (by1 - by0) < 0.5 && !r) continue;
        points += pts.length;
        d.push(['M', ...pts[0]], ...pts.slice(1).map((p) => ['L', ...p]), ['Z']);
      }
    }
    if (!d.length) continue;
    const rows = r
      ? [typeof r.value === 'number' ? { color, label: args.value_label || 'value', value: data.fmt(r.value) } : null, r.category != null ? { color, label: 'category', value: String(r.category) } : null].filter(Boolean)
      : [{ color: land, label: '', value: 'no data' }];
    items.push({ t: 'path', z: 'plot', d, fill: color || land, stroke: theme.surface, lw: 0.6, join: 'round', tip: { title: r ? r.name : c.name, rows } });
    if (r) regionRows.push([r.name, c.name, typeof r.value === 'number' ? data.fmt(r.value) : '', r.category ?? '']);
  }
  // Links as great circles, split where they cross the map's edge.
  for (const l of data.links) {
    const pts = greatCircle([l.a.lon, l.a.lat], [l.b.lon, l.b.lat], 64);
    const d = [];
    let prev = null;
    for (const [lon, lat] of pts) {
      const p = P(lon, lat);
      d.push([prev && Math.abs(lon - prev) > 180 ? 'M' : d.length ? 'L' : 'M', ...p]);
      prev = lon;
    }
    // Status colours belong to the markers; links stay neutral then.
    const color = data.byStatus || !l.a.marker ? mix(theme.textSecondary, theme.surface, 0.15) : l.a.marker.fill;
    const w = data.maxL ? 1 + 4 * Math.sqrt((l.value || 0) / data.maxL) : 1.5;
    const rows = [];
    if (typeof l.value === 'number') rows.push({ color, label: args.link_value_label || 'value', value: plain(l.value) });
    if (l.label) rows.push({ color, label: '', value: l.label });
    items.push({ t: 'path', z: 'plot', d, stroke: alpha(color, 0.7), lw: w, cap: 'round', tip: { title: l.a.name + ' → ' + l.b.name, rows: rows.length ? rows : [{ color, label: '', value: 'link' }] } });
  }
  // Markers: largest first, so small ones stay on top and clickable.
  const order = data.markers.slice().sort((a, b) => Math.abs(b.value || 0) - Math.abs(a.value || 0));
  const showLabels = (args.show_labels ?? 'auto') !== 'none';
  order.forEach((m, rank) => {
    const [x, y] = P(m.lon, m.lat);
    const rows = [];
    if (typeof m.value === 'number') rows.push({ color: m.fill, label: args.size_label || 'value', value: (args.value_prefix || '') + plain(m.value) + (args.value_suffix || '') });
    if (m.status != null) rows.push({ color: m.fill, label: 'status', value: String(m.status) });
    else if (m.group != null) rows.push({ color: m.fill, label: 'group', value: String(m.group) });
    rows.push({ color: m.fill, label: 'location', value: `${plain(m.lat)}, ${plain(m.lon)}` });
    items.push({
      t: 'node',
      z: 'plot',
      id: 'm' + m.i,
      key: data.markerKey(m),
      x,
      y,
      r: data.markerRadius(m),
      fill: alpha(m.fill, data.markers.length > 30 && typeof m.value === 'number' ? 0.8 : 1),
      stroke: theme.surface,
      lw: 1.5,
      label: showLabels && m.label != null && (args.show_labels === 'all' || rank < 40) ? String(m.label) : null,
      lp: data.markers.length - rank,
      tip: { title: m.label ?? `Marker ${m.i + 1}`, rows },
    });
  });
  fig.plot = plot;
  fig.zoom = true;
  fig.clip = true;
  fig.hint = 'Scroll to zoom · drag to pan';
  if (regionRows.length) addTable(fig, ['Region', 'Matched country', args.value_label || 'Value', 'Category'], regionRows, 'Regions');
  if (data.markers.length) addTable(fig, ['Marker', 'Latitude', 'Longitude', 'Value', data.byStatus ? 'Status' : 'Group'], data.markers.map((m) => [m.label ?? '', plain(m.lat), plain(m.lon), typeof m.value === 'number' ? plain(m.value) : '', String(m.status ?? m.group ?? '')]), 'Markers');
  if (data.links.length) addTable(fig, ['From', 'To', 'Value', 'Label'], data.links.map((l) => [l.a.name, l.b.name, typeof l.value === 'number' ? plain(l.value) : '', l.label || '']), 'Links');
  if (points > 60000) notes.push('This map holds a lot of outline detail; the SVG and HTML are large.');
  return { fig, notes };
}
