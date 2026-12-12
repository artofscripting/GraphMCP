// World outlines (Natural Earth, public domain, via the world-atlas package),
// country lookup, projections and great circles.

import { assetText } from './runtime.js';

const cache = {};

function decode(topo) {
  const { scale, translate } = topo.transform;
  const arcs = topo.arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });
  const ring = (indices) => {
    const out = [];
    for (const i of indices) {
      const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i];
      // Consecutive arcs share their joining point.
      out.push(...(out.length ? a.slice(1) : a));
    }
    return out;
  };
  return topo.objects.countries.geometries.map((g) => {
    const raw = g.type === 'Polygon' ? [g.arcs.map(ring)] : g.type === 'MultiPolygon' ? g.arcs.map((p) => p.map(ring)) : [];
    const polys = raw.map((poly) => poly.flatMap(splitAntimeridian));
    return { id: g.id, name: g.properties.name, polys };
  });
}

// A ring that crosses the 180th meridian is unwrapped (made continuous past
// 180) and then clipped into its east and west parts, so flat maps never
// draw a streak across the whole world.
function clipLon(ring, keep, cut) {
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ina = keep(a[0]);
    const inb = keep(b[0]);
    if (ina) out.push(a);
    if (ina !== inb) {
      const t = (cut - a[0]) / (b[0] - a[0]);
      out.push([cut, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

function splitAntimeridian(ring) {
  const un = [];
  let shift = 0;
  for (let i = 0; i < ring.length; i++) {
    if (i) {
      const d = ring[i][0] - ring[i - 1][0];
      if (d > 180) shift -= 360;
      else if (d < -180) shift += 360;
    }
    un.push([ring[i][0] + shift, ring[i][1]]);
  }
  const maxLon = Math.max(...un.map((p) => p[0]));
  const minLon = Math.min(...un.map((p) => p[0]));
  if (maxLon <= 180 + 1e-9 && minLon >= -180 - 1e-9) return [ring];
  // A ring that wraps the whole globe (Antarctica) cannot be split this way.
  if (maxLon - minLon >= 359) return [ring];
  const pieces = [];
  if (maxLon > 180) {
    pieces.push(clipLon(un, (x) => x <= 180, 180));
    pieces.push(clipLon(un.map(([x, y]) => [x - 360, y]), (x) => x >= -180, -180));
  } else {
    pieces.push(clipLon(un, (x) => x >= -180, -180));
    pieces.push(clipLon(un.map(([x, y]) => [x + 360, y]), (x) => x <= 180, 180));
  }
  return pieces.filter((p) => p.length >= 3);
}

/** Countries at 1:110m ('coarse') or 1:50m ('fine'): [{id, name, polys}]. */
export function countries(detail) {
  const file = detail === 'fine' ? 'countries-50m.json' : 'countries-110m.json';
  if (!cache[file]) cache[file] = decode(JSON.parse(assetText(file)));
  return cache[file];
}

// ---- names --------------------------------------------------------------------------

const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’']/g, '')
    .replace(/&/g, ' and ')
    .replace(/\bst\.?\s/g, 'saint ')
    .replace(/\brep\.?(\s|$)/g, 'republic ')
    .replace(/\bis\.?(\s|$)/g, 'islands ')
    .replace(/\bdem\.?\s/g, 'democratic ')
    .replace(/\bcent\.?\s/g, 'central ')
    .replace(/\beq\.?\s/g, 'equatorial ')
    .replace(/\bthe\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// Everyday names that differ from Natural Earth's.
const ALIASES = {
  usa: 'United States of America', us: 'United States of America', 'united states': 'United States of America', america: 'United States of America',
  uk: 'United Kingdom', 'great britain': 'United Kingdom', britain: 'United Kingdom', england: 'United Kingdom', scotland: 'United Kingdom', wales: 'United Kingdom',
  'russian federation': 'Russia', 'republic of korea': 'South Korea', 'korea republic of': 'South Korea', korea: 'South Korea',
  'democratic peoples republic of korea': 'North Korea', 'korea democratic peoples republic of': 'North Korea',
  'czech republic': 'Czechia', 'ivory coast': "Côte d'Ivoire", 'cote divoire': "Côte d'Ivoire", swaziland: 'eSwatini', eswatini: 'eSwatini',
  drc: 'Dem. Rep. Congo', 'democratic republic of congo': 'Dem. Rep. Congo', 'democratic republic of the congo': 'Dem. Rep. Congo', 'congo kinshasa': 'Dem. Rep. Congo',
  'republic of congo': 'Congo', 'republic of the congo': 'Congo', 'congo brazzaville': 'Congo',
  uae: 'United Arab Emirates', 'north macedonia': 'Macedonia', burma: 'Myanmar', 'myanmar burma': 'Myanmar', 'cape verde': 'Cabo Verde', 'vatican city': 'Vatican', 'holy see': 'Vatican',
  'east timor': 'Timor-Leste', turkiye: 'Turkey', 'bosnia and herzegovina': 'Bosnia and Herz.', 'bosnia': 'Bosnia and Herz.',
  'central african republic': 'Central African Rep.', 'dominican republic': 'Dominican Rep.', 'equatorial guinea': 'Eq. Guinea', 'south sudan': 'S. Sudan',
  'western sahara': 'W. Sahara', 'solomon islands': 'Solomon Is.', 'falkland islands': 'Falkland Is.', 'palestinian territories': 'Palestine', 'state of palestine': 'Palestine',
  'hong kong sar china': 'Hong Kong', 'macao sar china': 'Macao', macau: 'Macao', 'faroe islands': 'Faeroe Is.', 'antigua and barbuda': 'Antigua and Barb.',
  'saint vincent and grenadines': 'St. Vin. and Gren.', 'saint vincent and the grenadines': 'St. Vin. and Gren.', 'saint kitts and nevis': 'St. Kitts and Nevis',
  'sao tome and principe': 'São Tomé and Principe', 'north cyprus': 'N. Cyprus', 'french southern territories': 'Fr. S. Antarctic Lands', 'french polynesia': 'Fr. Polynesia',
  'marshall islands': 'Marshall Is.', 'cook islands': 'Cook Is.', 'cayman islands': 'Cayman Is.', 'british virgin islands': 'British Virgin Is.', 'us virgin islands': 'U.S. Virgin Is.',
  'northern mariana islands': 'N. Mariana Is.', 'turks and caicos islands': 'Turks and Caicos Is.', 'pitcairn islands': 'Pitcairn Is.', 'wallis and futuna': 'Wallis and Futuna Is.',
  'saint pierre and miquelon': 'St. Pierre and Miquelon', 'saint martin': 'St-Martin', 'saint barthelemy': 'St-Barthélemy', 'aland islands': 'Åland', 'micronesia federated states of': 'Micronesia',
  'south georgia and south sandwich islands': 'S. Geo. and the Is.', 'british indian ocean territory': 'Br. Indian Ocean Ter.', 'heard and mcdonald islands': 'Heard I. and McDonald Is.',
};

let regionNames = null;
try {
  regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  regionNames = null;
}

/** Finds a country by name, ISO alpha-2 code or ISO numeric code. */
export function findCountry(query) {
  const fine = countries('fine');
  if (!cache.byName) {
    cache.byName = new Map();
    cache.byId = new Map();
    for (const c of fine) {
      cache.byName.set(norm(c.name), c);
      if (c.id != null) cache.byId.set(String(Number(c.id)), c);
    }
  }
  const q = String(query).trim();
  if (/^\d{1,3}$/.test(q)) return cache.byId.get(String(Number(q))) || null;
  const direct = cache.byName.get(norm(q)) || (ALIASES[norm(q)] && cache.byName.get(norm(ALIASES[norm(q)])));
  if (direct) return direct;
  if (/^[A-Za-z]{2}$/.test(q) && regionNames) {
    let name = null;
    try {
      name = regionNames.of(q.toUpperCase());
    } catch {
      name = null;
    }
    if (name && name.toUpperCase() !== q.toUpperCase()) {
      const plainName = name.replace(/\s*\(.*\)$/, '').replace(/\s+-\s+/g, ' ');
      return cache.byName.get(norm(name)) || cache.byName.get(norm(plainName)) || (ALIASES[norm(name)] && cache.byName.get(norm(ALIASES[norm(name)]))) || (ALIASES[norm(plainName)] && cache.byName.get(norm(ALIASES[norm(plainName)]))) || null;
    }
  }
  return null;
}

// ---- projections ----------------------------------------------------------------------

const RAD = Math.PI / 180;

/** Equal Earth (Savric, Patterson & Jenny, 2018): an equal-area world map. */
export function equalEarth(lon, lat) {
  const A1 = 1.340264;
  const A2 = -0.081106;
  const A3 = 0.000893;
  const A4 = 0.003796;
  const M = Math.sqrt(3) / 2;
  const l = Math.asin(M * Math.sin(lat * RAD));
  const l2 = l * l;
  const l6 = l2 * l2 * l2;
  const x = (lon * RAD * Math.cos(l)) / (M * (A1 + 3 * A2 * l2 + l6 * (7 * A3 + 9 * A4 * l2)));
  const y = l * (A1 + A2 * l2 + l6 * (A3 + A4 * l2));
  return [x, -y];
}

export function mercator(lon, lat) {
  const phi = Math.max(-85, Math.min(85, lat)) * RAD;
  return [lon * RAD, -Math.log(Math.tan(Math.PI / 4 + phi / 2))];
}

// ---- great circles ------------------------------------------------------------------------

/** Points along the great circle from a to b ([lon, lat] each). */
export function greatCircle(a, b, steps = 48) {
  const [l1, p1] = [a[0] * RAD, a[1] * RAD];
  const [l2, p2] = [b[0] * RAD, b[1] * RAD];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  if (d < 1e-9) return [a, b];
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    out.push([Math.atan2(y, x) / RAD, Math.atan2(z, Math.hypot(x, y)) / RAD]);
  }
  return out;
}

/** Angular distance in degrees. */
export function arcDegrees(a, b) {
  const [l1, p1] = [a[0] * RAD, a[1] * RAD];
  const [l2, p2] = [b[0] * RAD, b[1] * RAD];
  return (2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2))) / RAD;
}
