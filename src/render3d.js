// The 3D chart renderer. It draws a scene model (built by charts3d.js) onto
// any 2D canvas context: shapes are projected with a simple camera, shaded by
// one light and painted back to front.
//
// This file runs in Node (PNG and SVG) and in the browser: html3d.js inlines
// its source with the `export` keywords removed. So it must not import
// anything, and every helper it needs lives here.
//
// Coordinates: a scene is laid out in a box of normalized units, x across,
// y up, z into the depth (0 = front). `world()` turns those into camera space.

const DEG = Math.PI / 180;
const LIGHT = normalize([-0.35, 0.8, 0.5]);

// ---- small vector and colour helpers ---------------------------------------

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function centroid(pts) {
  const c = [0, 0, 0];
  for (const p of pts) {
    c[0] += p[0];
    c[1] += p[1];
    c[2] += p[2];
  }
  return [c[0] / pts.length, c[1] / pts.length, c[2] / pts.length];
}
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function rgb(hex) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function toHex(c) {
  return '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
}
function scaleColor(hex, k) {
  return toHex(rgb(hex).map((v) => v * k));
}
function mix(a, b, t) {
  const x = rgb(a);
  const y = rgb(b);
  return toHex(x.map((v, i) => v + (y[i] - v) * t));
}
function inkFor(hex) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.4 ? '#0b0b0b' : '#ffffff';
}

// ---- value formatting (mirrors hydrate.js) ----------------------------------

function formatter(format) {
  const prefix = (format && format.prefix) || '';
  const suffix = (format && format.suffix) || '';
  return (v) => {
    if (typeof v !== 'number' || !isFinite(v)) return '';
    const text = Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
    return (v < 0 ? '−' : '') + prefix + text + suffix;
  };
}

function percent(share) {
  const pct = share * 100;
  return pct > 0 && pct < 1 ? '<1%' : Math.round(pct) + '%';
}

// ---- camera -----------------------------------------------------------------

function makeCamera(yaw, pitch, perspective, extent) {
  const ca = Math.cos(yaw * DEG);
  const sa = Math.sin(yaw * DEG);
  const cb = Math.cos(pitch * DEG);
  const sb = Math.sin(pitch * DEG);
  const dist = perspective > 0.001 ? (extent * 2.2) / perspective : Infinity;
  // Turn around the vertical axis, then tilt so the viewer looks down.
  const view = (p) => {
    const x1 = p[0] * ca + p[2] * sa;
    const z1 = -p[0] * sa + p[2] * ca;
    return [x1, p[1] * cb - z1 * sb, p[1] * sb + z1 * cb];
  };
  const raw = (p) => {
    const v = view(p);
    const s = isFinite(dist) ? dist / (dist - v[2]) : 1;
    return [v[0] * s, -v[1] * s, v[2], s];
  };
  return { view, raw, dist };
}

// Scales and centres the projection so `pts` fill `rect`.
function fitCamera(cam, pts, rect) {
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const p of pts) {
    const r = cam.raw(p);
    minU = Math.min(minU, r[0]);
    maxU = Math.max(maxU, r[0]);
    minV = Math.min(minV, r[1]);
    maxV = Math.max(maxV, r[1]);
  }
  const k = Math.max(1, Math.min(rect.w / Math.max(maxU - minU, 1e-6), rect.h / Math.max(maxV - minV, 1e-6)));
  const ox = rect.x + (rect.w - k * (maxU - minU)) / 2 - k * minU;
  const oy = rect.y + (rect.h - k * (maxV - minV)) / 2 - k * minV;
  return (p) => {
    const r = cam.raw(p);
    return { u: ox + k * r[0], v: oy + k * r[1], d: r[2], s: r[3] };
  };
}

// ---- painting -----------------------------------------------------------------

function faceNormal(pts, center) {
  let n = [0, 0, 0];
  for (let i = 1; i + 1 < pts.length && Math.hypot(n[0], n[1], n[2]) < 1e-12; i++) {
    n = cross(sub(pts[i], pts[0]), sub(pts[i + 1], pts[0]));
  }
  if (dot(n, sub(centroid(pts), center)) < 0) n = [-n[0], -n[1], -n[2]];
  return n;
}

// Circles and ellipses as four Bezier curves. ctx.arc is exported to SVG as
// about a hundred small segments per circle.
function ellipsePath(ctx, x, y, rx, ry) {
  const k = 0.5523;
  ctx.beginPath();
  ctx.moveTo(x + rx, y);
  ctx.bezierCurveTo(x + rx, y + ry * k, x + rx * k, y + ry, x, y + ry);
  ctx.bezierCurveTo(x - rx * k, y + ry, x - rx, y + ry * k, x - rx, y);
  ctx.bezierCurveTo(x - rx, y - ry * k, x - rx * k, y - ry, x, y - ry);
  ctx.bezierCurveTo(x + rx * k, y - ry, x + rx, y - ry * k, x + rx, y);
  ctx.closePath();
}

function pathPoly(ctx, pts) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.u, p.v) : ctx.moveTo(p.u, p.v)));
  ctx.closePath();
}

// Objects are painted far to near; each object's faces that look away from
// the camera are skipped, which is exact for the convex shapes used here.
function paint(ctx, cam, P, objects, out) {
  for (const o of objects) o.depth = cam.view(o.center)[2];
  objects.sort((a, b) => a.depth - b.depth);
  for (const o of objects) {
    if (o.draw) {
      o.draw();
      continue;
    }
    const polys = [];
    for (const f of o.faces) {
      const vn = normalize(cam.view(f.normal || faceNormal(f.pts, o.center)));
      const vc = cam.view(centroid(f.pts));
      const toCamera = isFinite(cam.dist) ? [-vc[0], -vc[1], cam.dist - vc[2]] : [0, 0, 1];
      const facing = dot(vn, toCamera) > 1e-9;
      if (!facing && !f.twoSided) continue;
      const lambert = Math.max(0, (facing ? 1 : -1) * dot(vn, LIGHT));
      const k = 0.64 + 0.36 * lambert;
      const pts = f.pts.map(P);
      pathPoly(ctx, pts);
      ctx.globalAlpha = f.alpha == null ? 1 : f.alpha;
      ctx.fillStyle = scaleColor(f.color, k);
      ctx.fill();
      if (f.alpha == null || f.alpha >= 1) {
        // Box edges are drawn slightly darker for definition. Pieces of one
        // continuous shape (a pie, a ribbon) are stroked in their own colour,
        // which closes the hairline gaps between them without showing seams.
        ctx.strokeStyle = f.seam ? ctx.fillStyle : scaleColor(f.color, k * 0.86);
        ctx.lineWidth = f.seam ? 0.8 : 1;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (f.edge) {
        ctx.beginPath();
        const a = P(f.edge[0]);
        const b = P(f.edge[1]);
        ctx.moveTo(a.u, a.v);
        ctx.lineTo(b.u, b.v);
        ctx.strokeStyle = f.edgeColor;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      polys.push(pts);
    }
    if (o.hit && polys.length) {
      const hit = { polys, info: o.hit.info };
      if (o.hit.cands) hit.cands = o.hit.cands.map((c) => ({ p: P(c.at), info: c.info }));
      out.hits.push(hit);
    }
  }
}

function line(ctx, a, b, color, width) {
  ctx.beginPath();
  ctx.moveTo(a.u, a.v);
  ctx.lineTo(b.u, b.v);
  ctx.strokeStyle = color;
  ctx.lineWidth = width || 1;
  ctx.stroke();
}

function truncate(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s + '…';
}

// Labels along a projected edge, thinned out when they would collide, and
// pushed away from `center` so they sit outside the box.
function edgeLabels(ctx, items, center, theme, font) {
  // Blank labels (spacers, such as calendar weeks without a month start) are
  // not drawn and do not count when thinning.
  items = items.filter((it) => it.text.replace(/[\u200b\s]/g, '') !== '');
  if (!items.length) return 0;
  ctx.font = '400 12px ' + font;
  const texts = items.map((it) => truncate(ctx, it.text, 150));
  const widths = texts.map((t) => ctx.measureText(t).width);
  const maxW = Math.max(...widths);
  const mid = items[Math.floor(items.length / 2)].at;
  let du = mid.u - center.u;
  let dv = mid.v - center.v;
  const len = Math.hypot(du, dv) || 1;
  du /= len;
  dv /= len;
  // Thin the labels out until neighbours no longer overlap. Labels set beside
  // the edge (left or right aligned) only collide vertically; labels set
  // below it (centred) collide horizontally.
  let step = 1;
  if (items.length > 1) {
    const first = items[0].at;
    const last = items[items.length - 1].at;
    const gapU = Math.abs(last.u - first.u) / (items.length - 1);
    const gapV = Math.abs(last.v - first.v) / (items.length - 1);
    const beside = Math.abs(du) > 0.35;
    const fits = (k) => (beside ? gapV * k >= 15 || gapU * k >= maxW + 10 : gapU * k >= maxW + 10 || gapV * k >= 16);
    while (step < items.length && !fits(step)) step++;
  }
  ctx.fillStyle = theme.textSecondary;
  ctx.textAlign = du > 0.35 ? 'left' : du < -0.35 ? 'right' : 'center';
  ctx.textBaseline = dv > 0.35 ? 'top' : dv < -0.35 ? 'bottom' : 'middle';
  items.forEach((it, i) => {
    if (i % step) return;
    ctx.fillText(texts[i], it.at.u + du * 10, it.at.v + dv * 10);
  });
  return { du, dv, extent: Math.abs(du) * maxW + Math.abs(dv) * 16 };
}

function axisTitle(ctx, text, at, dir, offset, theme, font) {
  if (!text || !dir) return;
  ctx.font = '400 12px ' + font;
  ctx.fillStyle = theme.textSecondary;
  ctx.textAlign = dir.du > 0.35 ? 'left' : dir.du < -0.35 ? 'right' : 'center';
  ctx.textBaseline = dir.dv > 0.35 ? 'top' : dir.dv < -0.35 ? 'bottom' : 'middle';
  ctx.fillText(text, at.u + dir.du * offset, at.v + dir.dv * offset);
}

// ---- legend -----------------------------------------------------------------

function drawKey(ctx, key, color, x, y) {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  if (key === 'line') {
    ctx.fillRect(x, y - 1, 14, 2);
  } else if (key === 'point') {
    ellipsePath(ctx, x + 7, y, 4.5, 4.5);
    ctx.fill();
  } else {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y - 4.5, 14, 9, 2.5);
    else ctx.rect(x, y - 4.5, 14, 9);
    ctx.fill();
  }
}

function layoutLegend(ctx, model, plot, font) {
  const legend = model.legend;
  if (!legend || !legend.items.length || legend.position === 'none') return null;
  ctx.font = '400 12px ' + font;
  const reserve = legend.reserve || '';
  const widths = legend.items.map((it) => ctx.measureText(it.label + reserve).width + 20);
  if (legend.position === 'left' || legend.position === 'right') {
    const colW = Math.min(Math.max(...widths), plot.w * 0.4);
    const totalH = legend.items.length * 24;
    const x = legend.position === 'right' ? plot.x + plot.w - colW : plot.x;
    const slots = legend.items.map((_, i) => ({ x, y: plot.y + Math.max(0, (plot.h - totalH) / 2) + i * 24 + 12, w: colW }));
    plot.w -= colW + 20;
    if (legend.position === 'left') plot.x += colW + 20;
    return slots;
  }
  const slots = [];
  let x = plot.x;
  let row = 0;
  widths.forEach((w, i) => {
    if (x > plot.x && x + w > plot.x + plot.w) {
      x = plot.x;
      row++;
    }
    slots[i] = { x, row, w };
    x += w + 16;
  });
  const height = (row + 1) * 22;
  const top = legend.position === 'bottom' ? plot.y + plot.h - height : plot.y;
  slots.forEach((s) => (s.y = top + s.row * 22 + 11));
  plot.h -= height + 10;
  if (legend.position !== 'bottom') plot.y += height + 10;
  return slots;
}

function drawLegend(ctx, model, slots, hidden, suffixes, theme, font, out) {
  if (!slots) return;
  ctx.font = '400 12px ' + font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  model.legend.items.forEach((item, i) => {
    const s = slots[i];
    const off = !!hidden[item.index];
    ctx.globalAlpha = off ? 0.35 : 1;
    drawKey(ctx, item.key, item.color, s.x, s.y);
    ctx.fillStyle = theme.textSecondary;
    const text = item.label + ((suffixes && suffixes[item.index]) || '');
    ctx.fillText(truncate(ctx, text, s.w - 20), s.x + 20, s.y);
    ctx.globalAlpha = 1;
    out.legend.push({ x: s.x, y: s.y - 11, w: s.w, h: 22, index: item.index });
  });
}

// ---- cartesian scenes: bars, lines, areas, points, surfaces --------------------

function drawCartesian(ctx, model, plot, view, state, out) {
  const theme = model.theme;
  const font = state.font;
  const hidden = state.hidden || {};
  const { w: BW, h: BH, d: BD } = model.box;
  const world = (x, y, z) => [(x - 0.5) * BW, (y - 0.5) * BH, (0.5 - z) * BD];
  const cam = makeCamera(view.yaw, view.pitch, view.perspective, Math.hypot(BW, BH, BD));

  const corners = [];
  for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) corners.push(world(x, y, z));
  const rampW = model.surface || model.rampLegend ? 70 : 0;
  const rect = {
    x: plot.x + 58 + (model.y.title ? 18 : 0),
    y: plot.y + 8,
    w: plot.w - 58 - (model.y.title ? 18 : 0) - 64 - rampW,
    h: plot.h - 8 - 46 - (model.x.title || model.z.title ? 16 : 0),
  };
  const P = fitCamera(cam, corners, rect);
  const N = (x, y, z) => P(world(x, y, z));
  const depthOf = (x, y, z) => cam.view(world(x, y, z))[2];

  const xs = model.x;
  const ys = model.y;
  const zs = model.z;
  // A surface's grid points sit on the box edges; other categories sit in
  // the middle of equal bands.
  const grid = !!model.surface;
  const nCat = xs.type === 'category' ? xs.labels.length : 0;
  const xn = (v) =>
    xs.type === 'category' ? (grid ? v / Math.max(nCat - 1, 1) : (v + 0.5) / nCat) : (v - xs.min) / (xs.max - xs.min || 1);
  const xBand = xs.type === 'category' ? 1 / nCat : xs.band || 0.05;
  const yn = (v) => clamp((v - ys.min) / (ys.max - ys.min || 1), 0, 1);
  const rows = zs.type === 'category' ? Math.max(zs.labels.length, 1) : 1;
  const zRow = (j) => (grid ? j / Math.max(rows - 1, 1) : (j + 0.5) / rows);
  const zn = (v) => (zs.type === 'linear' ? (v - zs.min) / (zs.max - zs.min || 1) : 0.5);
  const fmt = formatter(model.format);

  // Back walls and floor, with gridlines at the value ticks.
  const xWall = depthOf(0, 0.5, 0.5) < depthOf(1, 0.5, 0.5) ? 0 : 1;
  const zWall = depthOf(0.5, 0.5, 0) < depthOf(0.5, 0.5, 1) ? 0 : 1;
  const plane = (pts, fill) => {
    pathPoly(ctx, pts);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  plane([N(0, 0, 0), N(1, 0, 0), N(1, 0, 1), N(0, 0, 1)], theme.floor);
  plane([N(xWall, 0, 0), N(xWall, 1, 0), N(xWall, 1, 1), N(xWall, 0, 1)], theme.wall);
  plane([N(0, 0, zWall), N(1, 0, zWall), N(1, 1, zWall), N(0, 1, zWall)], theme.wall);
  for (const t of ys.ticks) {
    const v = yn(t.value);
    line(ctx, N(xWall, v, 0), N(xWall, v, 1), theme.grid);
    line(ctx, N(0, v, zWall), N(1, v, zWall), theme.grid);
  }
  if (xs.type !== 'category') for (const t of xs.ticks) line(ctx, N(xn(t.value), 0, 0), N(xn(t.value), 0, 1), theme.grid);
  if (zs.type === 'linear') for (const t of zs.ticks) line(ctx, N(0, 0, zn(t.value)), N(1, 0, zn(t.value)), theme.grid);
  // Threshold lines and bands (annotations) on the two back walls.
  for (const an of model.annotations || []) {
    if (an.axis !== 'y') continue;
    const v0 = yn(an.from != null ? an.from : an.value);
    const v1 = yn(an.to != null ? an.to : an.value);
    if (an.from != null) {
      ctx.globalAlpha = 0.16;
      plane([N(xWall, v0, 0), N(xWall, v1, 0), N(xWall, v1, 1), N(xWall, v0, 1)], an.color);
      plane([N(0, v0, zWall), N(1, v0, zWall), N(1, v1, zWall), N(0, v1, zWall)], an.color);
      ctx.globalAlpha = 1;
    } else {
      ctx.setLineDash(an.dashed === false ? [] : [6, 4]);
      line(ctx, N(xWall, v0, 0), N(xWall, v0, 1), an.color, 2);
      line(ctx, N(0, v0, zWall), N(1, v0, zWall), an.color, 2);
      ctx.setLineDash([]);
    }
    if (an.label) {
      const far = N(xWall === 0 ? 1 : 0, an.from != null ? Math.max(v0, v1) : v0, zWall);
      ctx.font = '600 11px ' + font;
      ctx.fillStyle = theme.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const near = N(xWall, an.from != null ? Math.max(v0, v1) : v0, zWall);
      ctx.fillText(an.label, (far.u + near.u) / 2, Math.min(far.v, near.v) - 4);
    }
  }
  const edges = [
    [N(0, 0, 0), N(1, 0, 0)],
    [N(0, 0, 1), N(1, 0, 1)],
    [N(0, 0, 0), N(0, 0, 1)],
    [N(1, 0, 0), N(1, 0, 1)],
    [N(xWall, 0, zWall), N(xWall, 1, zWall)],
  ];
  for (const [a, b] of edges) line(ctx, a, b, theme.axis);

  // Marks.
  const objects = [];
  const valueLabels = [];
  const stacks = {};
  const stackAt = (group, key) => {
    const k = group + '|' + key;
    if (!stacks[k]) stacks[k] = { pos: 0, neg: 0 };
    return stacks[k];
  };
  const pointTitle = (s, p) => (p.label ? p.label : xs.type === 'category' ? xs.labels[p.x] : p.xl);

  const box = (x0, x1, y0, y1, z0, z1, color) => {
    const c = (x, y, z) => world(x, y, z);
    return [
      { pts: [c(x0, y1, z0), c(x1, y1, z0), c(x1, y1, z1), c(x0, y1, z1)], normal: [0, 1, 0], color },
      { pts: [c(x0, y0, z0), c(x1, y0, z0), c(x1, y0, z1), c(x0, y0, z1)], normal: [0, -1, 0], color },
      { pts: [c(x0, y0, z0), c(x1, y0, z0), c(x1, y1, z0), c(x0, y1, z0)], normal: [0, 0, 1], color },
      { pts: [c(x0, y0, z1), c(x1, y0, z1), c(x1, y1, z1), c(x0, y1, z1)], normal: [0, 0, -1], color },
      { pts: [c(x0, y0, z0), c(x0, y1, z0), c(x0, y1, z1), c(x0, y0, z1)], normal: [-1, 0, 0], color },
      { pts: [c(x1, y0, z0), c(x1, y1, z0), c(x1, y1, z1), c(x1, y0, z1)], normal: [1, 0, 0], color },
    ];
  };
  // A slab whose cross-section (a convex polygon in x/y) runs from z0 to z1.
  const prism = (section, z0, z1, color, alpha) => {
    const front = section.map(([x, y]) => world(x, y, z0));
    const back = section.map(([x, y]) => world(x, y, z1));
    const center = centroid(front.concat(back));
    const faces = [
      { pts: front, color, alpha, seam: true },
      { pts: back.slice().reverse(), color, alpha, seam: true },
    ];
    for (let i = 0; i < section.length; i++) {
      const j = (i + 1) % section.length;
      faces.push({ pts: [front[i], front[j], back[j], back[i]], color, alpha, seam: true });
    }
    return { faces, center };
  };

  model.series.forEach((s, si) => {
    if (hidden[si]) return;
    const zc = zRow(s.row || 0);
    const rowDepth = 1 / rows;
    if (s.mark === 'bar') {
      const hw = (xBand * (model.barFill || 0.5)) / 2;
      const hd = (rowDepth * (model.barFill || 0.5)) / 2;
      for (const p of s.points) {
        if (p.y == null) continue;
        const st = s.stack ? stackAt(s.stack, p.x) : { pos: 0, neg: 0 };
        const base = p.y >= 0 ? st.pos : st.neg;
        const top = base + p.y;
        if (s.stack) p.y >= 0 ? (st.pos = top) : (st.neg = top);
        let y0 = yn(Math.min(base, top));
        let y1 = yn(Math.max(base, top));
        if (s.stack && y1 - y0 > 0.006) y1 -= 0.003;
        const xc = xn(p.x);
        objects.push({
          center: world(xc, (y0 + y1) / 2, zc),
          faces: box(xc - hw, xc + hw, y0, y1, zc - hd, zc + hd, p.color || s.color),
          hit: { info: p.info || { title: pointTitle(s, p), rows: [{ color: p.color || s.color, label: s.name, value: fmt(p.y) }] } },
        });
        if (model.showValues && !s.stack) valueLabels.push({ at: world(xc, y1, zc), text: fmt(p.y) });
      }
    } else if (s.mark === 'line' || s.mark === 'area') {
      const pts = s.points;
      const area = s.mark === 'area';
      const hd = (rowDepth * (area ? 0.6 : 0.36)) / 2;
      const color = s.dashed ? mix(s.color, theme.surface, 0.45) : s.color;
      const bases = pts.map((p) => {
        if (!area || !s.stack || p.y == null) return 0;
        const st = stackAt(s.stack, p.x);
        const b = st.pos;
        st.pos += p.y;
        return b;
      });
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (a.y == null || b.y == null) continue;
        if (model.gap && b.x - a.x > model.gap) continue;
        const xa = xn(a.x);
        const xb = xn(b.x);
        const ya = yn(bases[i] + a.y);
        const yb = yn(bases[i + 1] + b.y);
        let section;
        if (area) section = [[xa, yn(bases[i])], [xb, yn(bases[i + 1])], [xb, yb], [xa, ya]];
        else {
          const t = 0.012;
          section = [[xa, ya - t], [xb, yb - t], [xb, yb + t], [xa, ya + t]];
        }
        const slab = prism(section, zc - hd, zc + hd, area ? mix(s.color, theme.surface, 0.3) : color);
        if (area) {
          // The top edge carries the series colour, like the 2D area line.
          const top = slab.faces[slab.faces.length - 2];
          top.edge = [world(xa, ya, zc - hd), world(xb, yb, zc - hd)];
          top.edgeColor = s.color;
          slab.faces[0].edge = top.edge;
          slab.faces[0].edgeColor = s.color;
        }
        const cand = (p, base) => ({
          at: world(xn(p.x), yn(base + p.y), zc),
          info: { title: pointTitle(s, p), rows: [{ color: s.color, label: s.name, value: fmt(p.y) }] },
        });
        objects.push({ center: slab.center, faces: slab.faces, hit: { cands: [cand(a, bases[i]), cand(b, bases[i + 1])] } });
      }
    } else if (s.mark === 'dot') {
      // Point clouds: small flat dots, no drop lines; colour per point.
      for (const p of s.points) {
        const at = world(xn(p.x), yn(p.y), zn(p.z));
        objects.push({
          center: at,
          draw: () => {
            const c = P(at);
            const r = (s.r || 2.2) * (c.s / P(world(0.5, 0.5, 0.5)).s);
            ellipsePath(ctx, c.u, c.v, r, r);
            ctx.globalAlpha = s.alpha || 0.85;
            ctx.fillStyle = p.color || s.color;
            ctx.fill();
            ctx.globalAlpha = 1;
            out.hits.push({ circle: { u: c.u, v: c.v, r: Math.max(r, 5) }, info: { title: p.label || s.name, rows: [{ color: p.color || s.color, label: s.name, value: '(' + p.xl + ', ' + p.yl + ', ' + p.zl + ')' }].concat(p.extra || []) } });
          },
        });
      }
    } else if (s.mark === 'arrow') {
      for (const p of s.points) {
        const a = world(xn(p.x), yn(p.y), zn(p.z));
        const b = world(xn(p.x + p.dx), yn(p.y + p.dy), zn(p.z + p.dz));
        objects.push({
          center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
          draw: () => {
            const pa = P(a);
            const pb = P(b);
            const len = Math.hypot(pb.u - pa.u, pb.v - pa.v);
            ctx.strokeStyle = p.color;
            ctx.fillStyle = p.color;
            ctx.lineWidth = 1.6;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(pa.u, pa.v);
            ctx.lineTo(pb.u, pb.v);
            ctx.stroke();
            if (len > 2) {
              const ang = Math.atan2(pb.v - pa.v, pb.u - pa.u);
              const head = Math.min(7, len * 0.4);
              ctx.beginPath();
              ctx.moveTo(pb.u, pb.v);
              ctx.lineTo(pb.u - head * Math.cos(ang - 0.45), pb.v - head * Math.sin(ang - 0.45));
              ctx.lineTo(pb.u - head * Math.cos(ang + 0.45), pb.v - head * Math.sin(ang + 0.45));
              ctx.closePath();
              ctx.fill();
            }
            out.hits.push({ circle: { u: (pa.u + pb.u) / 2, v: (pa.v + pb.v) / 2, r: Math.max(6, len / 2) }, info: p.info });
          },
        });
      }
    } else if (s.mark === 'point') {
      for (const p of s.points) {
        if (p.y == null) continue;
        const at = world(xn(p.x), yn(p.y), p.z != null ? zn(p.z) : zc);
        const floorAt = world(xn(p.x), 0, p.z != null ? zn(p.z) : zc);
        objects.push({
          center: at,
          draw: () => {
            const c = P(at);
            const f = P(floorAt);
            const r = (p.r || 5) * (c.s / P(world(0.5, 0.5, 0.5)).s);
            ctx.globalAlpha = 0.28;
            line(ctx, f, c, s.color, 1);
            ellipsePath(ctx, f.u, f.v, Math.max(r * 0.6, 1.5), Math.max(r * 0.25, 0.8));
            ctx.fillStyle = s.color;
            ctx.fill();
            ctx.globalAlpha = s.alpha || 1;
            const g = ctx.createRadialGradient(c.u - r * 0.35, c.v - r * 0.35, r * 0.1, c.u, c.v, r);
            g.addColorStop(0, mix(s.color, '#ffffff', 0.45));
            g.addColorStop(0.7, s.color);
            g.addColorStop(1, scaleColor(s.color, 0.78));
            ellipsePath(ctx, c.u, c.v, r, r);
            ctx.fillStyle = g;
            ctx.fill();
            ctx.globalAlpha = 1;
            const rowsOut = [{ color: s.color, label: s.name, value: '(' + p.xl + ', ' + p.yl + (p.zl != null ? ', ' + p.zl : '') + ')' }];
            if (p.sizeText) rowsOut.push({ color: s.color, label: model.sizeLabel || 'size', value: p.sizeText });
            out.hits.push({ circle: { u: c.u, v: c.v, r: Math.max(r, 10) }, info: { title: p.label || s.name, rows: rowsOut } });
            if (p.label && model.pointLabels) {
              ctx.font = '500 11px ' + font;
              ctx.fillStyle = theme.text;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'bottom';
              ctx.fillText(p.label, c.u, c.v - r - 4);
            }
          },
        });
      }
    }
  });

  if (model.surface) {
    const sf = model.surface;
    const lo = sf.min;
    const hi = sf.max;
    const ramp = (v) => {
      const t = clamp((v - lo) / (hi - lo || 1), 0, 1) * (sf.ramp.length - 1);
      const i = Math.min(Math.floor(t), sf.ramp.length - 2);
      return mix(sf.ramp[i], sf.ramp[i + 1], t - i);
    };
    const cols = sf.values[0].length;
    const rowsN = sf.values.length;
    const gx = xn;
    const gz = zRow;
    for (let j = 0; j + 1 < rowsN; j++) {
      for (let i = 0; i + 1 < cols; i++) {
        const corners4 = [
          [i, j],
          [i + 1, j],
          [i + 1, j + 1],
          [i, j + 1],
        ].filter(([a, b]) => sf.values[b][a] != null);
        if (corners4.length < 4) continue;
        const pts = corners4.map(([a, b]) => world(gx(a), yn(sf.values[b][a]), gz(b)));
        const avg = corners4.reduce((sum, [a, b]) => sum + sf.values[b][a], 0) / 4;
        objects.push({
          center: centroid(pts),
          faces: [{ pts, color: ramp(avg), twoSided: true }],
          hit: {
            cands: corners4.map(([a, b]) => ({
              at: world(gx(a), yn(sf.values[b][a]), gz(b)),
              info: { title: xs.labels[a] + ' · ' + zs.labels[b], rows: [{ color: ramp(sf.values[b][a]), label: model.valueLabel || 'value', value: fmt(sf.values[b][a]) }] },
            })),
          },
        });
      }
    }
    // Colour scale beside the plot.
    const bx = rect.x + rect.w + 64;
    const by = rect.y + rect.h * 0.15;
    const bh = rect.h * 0.7;
    for (let k = 0; k < 40; k++) {
      ctx.fillStyle = ramp(hi - ((hi - lo) * k) / 39);
      ctx.fillRect(bx, by + (bh * k) / 40, 10, bh / 40 + 0.5);
    }
    ctx.font = '400 11px ' + font;
    ctx.fillStyle = theme.textSecondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fmt(hi), bx + 16, by);
    ctx.fillText(fmt(lo), bx + 16, by + bh);
  }

  if (model.rampLegend) {
    const rl = model.rampLegend;
    const bx = rect.x + rect.w + 64;
    const by = rect.y + rect.h * 0.15;
    const bh = rect.h * 0.7;
    const rampAt = (t) => {
      const x = clamp(t, 0, 1) * (rl.ramp.length - 1);
      const i = Math.min(Math.floor(x), rl.ramp.length - 2);
      return mix(rl.ramp[i], rl.ramp[i + 1], x - i);
    };
    for (let k = 0; k < 40; k++) {
      ctx.fillStyle = rampAt(1 - k / 39);
      ctx.fillRect(bx, by + (bh * k) / 40, 10, bh / 40 + 0.5);
    }
    ctx.font = '400 11px ' + font;
    ctx.fillStyle = theme.textSecondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(rl.maxLabel, bx + 16, by);
    ctx.fillText(rl.minLabel, bx + 16, by + bh);
    if (rl.title) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(rl.title, bx + 5, by - 8);
    }
  }

  paint(ctx, cam, P, objects, out);

  // Value labels on bar tops, skipped where they would overlap.
  if (valueLabels.length) {
    ctx.font = '500 11px ' + font;
    ctx.fillStyle = theme.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const placed = [];
    for (const l of valueLabels) {
      const at = P(l.at);
      const w = ctx.measureText(l.text).width;
      const r = { l: at.u - w / 2 - 2, r: at.u + w / 2 + 2, t: at.v - 20, b: at.v - 4 };
      if (placed.some((o) => r.l < o.r && r.r > o.l && r.t < o.b && r.b > o.t)) continue;
      placed.push(r);
      ctx.fillText(l.text, at.u, at.v - 5);
    }
  }

  // Axis labels: values on the leftmost vertical edge, x along the nearer
  // front floor edge, z (rows or values) along the nearer side floor edge.
  const center = N(0.5, 0, 0.5);
  const vEdges = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ].sort((a, b) => N(a[0], 0.5, a[1]).u - N(b[0], 0.5, b[1]).u);
  const [ex, ez] = vEdges[0];
  ctx.font = '400 12px ' + font;
  ctx.fillStyle = theme.textSecondary;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  let minU = Infinity;
  for (const t of ys.ticks) {
    const at = N(ex, yn(t.value), ez);
    ctx.fillText(t.label, at.u - 8, at.v);
    minU = Math.min(minU, at.u - 8 - ctx.measureText(t.label).width);
  }
  if (ys.title) {
    const mid = N(ex, 0.5, ez);
    ctx.save();
    ctx.translate(minU - 10, mid.v);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(ys.title, 0, 0);
    ctx.restore();
  }

  const zFront = depthOf(0.5, 0, 0) > depthOf(0.5, 0, 1) ? 0 : 1;
  const xItems =
    xs.type === 'category'
      ? xs.labels.map((text, i) => ({ text, at: N(xn(i), 0, zFront) }))
      : xs.ticks.map((t) => ({ text: t.label, at: N(xn(t.value), 0, zFront) }));
  const xDir = edgeLabels(ctx, xItems, center, theme, font);
  if (xDir) axisTitle(ctx, xs.title, N(0.5, 0, zFront), xDir, xDir.extent + 24, theme, font);

  const xFront = depthOf(0, 0, 0.5) > depthOf(1, 0, 0.5) ? 0 : 1;
  const zItems =
    zs.type === 'category'
      ? rows > 1 || zs.title
        ? zs.labels.map((text, j) => ({ text, at: N(xFront, 0, zRow(j)) }))
        : []
      : zs.type === 'linear'
        ? zs.ticks.map((t) => ({ text: t.label, at: N(xFront, 0, zn(t.value)) }))
        : [];
  const zDir = edgeLabels(ctx, zItems, center, theme, font);
  if (zDir) axisTitle(ctx, zs.title, N(xFront, 0, 0.5), zDir, zDir.extent + 24, theme, font);
}

// ---- pie, doughnut and polar area -----------------------------------------------

function drawPie(ctx, model, plot, view, state, out) {
  const theme = model.theme;
  const font = state.font;
  const hidden = state.hidden || {};
  const slices = model.slices;
  const h = model.thickness;
  const inner = model.inner || 0;
  const polar = !!model.polar;
  const fmt = formatter(model.format);
  const visible = slices.map((_, i) => !hidden[i]);
  const total = slices.reduce((sum, s, i) => sum + (visible[i] ? Math.abs(s.value) : 0), 0);
  const count = visible.filter(Boolean).length;
  const cam = makeCamera(view.yaw, view.pitch, view.perspective, 2.4);
  const at = (r, a, y) => [r * Math.sin(a), y, -r * Math.cos(a)];

  const fitPts = [];
  for (let k = 0; k < 48; k++) {
    const a = (k / 48) * Math.PI * 2;
    fitPts.push(at(1.08, a, -h / 2), at(1.08, a, h / 2));
  }
  const P = fitCamera(cam, fitPts, { x: plot.x + 8, y: plot.y + 8, w: plot.w - 16, h: plot.h - 16 });

  // Rings for polar area, drawn on the floor first.
  if (polar && model.rTicks) {
    let best = 0;
    for (let k = 0; k < 36; k++) {
      const a = (k / 36) * Math.PI * 2;
      if (cam.view(at(1, a, 0))[2] > cam.view(at(1, best, 0))[2]) best = a;
    }
    for (const t of model.rTicks) {
      const r = t.value / model.rMax;
      if (r <= 0) continue;
      ctx.beginPath();
      for (let k = 0; k <= 64; k++) {
        const p = P(at(r, (k / 64) * Math.PI * 2, -h / 2));
        k ? ctx.lineTo(p.u, p.v) : ctx.moveTo(p.u, p.v);
      }
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.font = '400 11px ' + font;
    ctx.fillStyle = theme.textSecondary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const t of model.rTicks) {
      const r = t.value / model.rMax;
      if (r <= 0) continue;
      const p = P(at(r, best, -h / 2));
      ctx.fillText(t.label, p.u, p.v + 3);
    }
  }

  const objects = [];
  const labels = [];
  const suffixes = {};
  let angle = 0;
  slices.forEach((s, i) => {
    if (!visible[i]) return;
    const span = polar ? (Math.PI * 2) / count : total ? (Math.abs(s.value) / total) * Math.PI * 2 : 0;
    const a0 = angle;
    const a1 = angle + span;
    angle = a1;
    if (span <= 0) return;
    const R = polar ? clamp(Math.abs(s.value) / (model.rMax || 1), 0, 1) : 1;
    if (R <= 0) return;
    const rIn = polar ? 0 : inner;
    const share = total ? Math.abs(s.value) / total : 0;
    const info = {
      title: s.label,
      rows: [{ color: s.color, label: polar ? model.valueLabel || 'value' : percent(share), value: fmt(s.value) }],
    };
    const pieces = Math.max(1, Math.ceil(span / (Math.PI / 6)));
    for (let k = 0; k < pieces; k++) {
      const b0 = a0 + (span * k) / pieces;
      const b1 = a0 + (span * (k + 1)) / pieces;
      const steps = Math.max(2, Math.ceil((b1 - b0) / (Math.PI / 36)));
      const arc = (r, y) => {
        const pts = [];
        for (let q = 0; q <= steps; q++) pts.push(at(r, b0 + ((b1 - b0) * q) / steps, y));
        return pts;
      };
      const topOuter = arc(R, h / 2);
      const botOuter = arc(R, -h / 2);
      const topInner = rIn > 0 ? arc(rIn, h / 2) : [at(0, 0, h / 2)];
      const botInner = rIn > 0 ? arc(rIn, -h / 2) : [at(0, 0, -h / 2)];
      const faces = [
        { pts: topOuter.concat(topInner.slice().reverse()), normal: [0, 1, 0], color: s.color, seam: true },
        { pts: botOuter.concat(botInner.slice().reverse()), normal: [0, -1, 0], color: s.color, seam: true },
      ];
      for (let q = 0; q < steps; q++) {
        const am = b0 + ((b1 - b0) * (q + 0.5)) / steps;
        faces.push({ pts: [topOuter[q], topOuter[q + 1], botOuter[q + 1], botOuter[q]], normal: [Math.sin(am), 0, -Math.cos(am)], color: s.color, seam: true });
        if (rIn > 0) {
          faces.push({ pts: [topInner[q], topInner[q + 1], botInner[q + 1], botInner[q]], normal: [-Math.sin(am), 0, Math.cos(am)], color: s.color, seam: true });
        }
      }
      const radial = (a, sign) => ({
        pts: [at(rIn, a, h / 2), at(R, a, h / 2), at(R, a, -h / 2), at(rIn, a, -h / 2)],
        normal: [sign * Math.cos(a), 0, sign * Math.sin(a)],
        color: s.color,
      });
      if (k === 0) faces.push(radial(b0, -1));
      if (k === pieces - 1) faces.push(radial(b1, 1));
      const bm = (b0 + b1) / 2;
      objects.push({ center: at((rIn + R) / 2, bm, 0), faces, hit: { info } });
    }
    if (!polar) {
      const am = (a0 + a1) / 2;
      const rl = rIn > 0 ? (rIn + 1) / 2 : 0.62;
      const text = percent(share);
      ctx.font = '500 11px ' + font;
      const w = ctx.measureText(text).width;
      const p0 = P(at(rl, a0, h / 2));
      const p1 = P(at(rl, a1, h / 2));
      const chord = span >= Math.PI ? Infinity : Math.hypot(p1.u - p0.u, p1.v - p0.v);
      const pin = P(at(rIn, am, h / 2));
      const pout = P(at(1, am, h / 2));
      const ring = rIn > 0 ? Math.hypot(pout.u - pin.u, pout.v - pin.v) : Infinity;
      if (chord >= w + 10 && ring >= w + 6 && model.showValues) labels.push({ text, p: P(at(rl, am, h / 2)), ink: inkFor(s.color) });
      else if (model.showValues) suffixes[i] = '  ' + text;
    } else {
      suffixes[i] = '  ' + fmt(s.value);
    }
  });

  paint(ctx, cam, P, objects, out);
  ctx.font = '500 11px ' + font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const l of labels) {
    ctx.fillStyle = l.ink;
    ctx.fillText(l.text, l.p.u, l.p.v);
  }
  return suffixes;
}

// ---- radar ------------------------------------------------------------------------

function drawRadar(ctx, model, plot, view, state, out) {
  const theme = model.theme;
  const font = state.font;
  const hidden = state.hidden || {};
  const n = model.spokes.length;
  const fmt = formatter(model.format);
  const layers = model.series.length;
  const gapY = 0.09;
  const thick = 0.035;
  const top = layers * gapY + thick;
  const cam = makeCamera(view.yaw, view.pitch, view.perspective, 2.6);
  const at = (r, a, y) => [r * Math.sin(a), y - top / 2, -r * Math.cos(a)];
  const spokeAngle = (k) => (k / n) * Math.PI * 2;
  const rOf = (v) => clamp((v - model.rMin) / (model.rMax - model.rMin || 1), 0, 1);

  const fitPts = [];
  for (let k = 0; k < n; k++) fitPts.push(at(1.25, spokeAngle(k), 0), at(1.25, spokeAngle(k), top));
  const P = fitCamera(cam, fitPts, { x: plot.x + 8, y: plot.y + 8, w: plot.w - 16, h: plot.h - 16 });

  // Floor: the outer polygon, rings and spokes.
  pathPoly(ctx, model.spokes.map((_, k) => P(at(1, spokeAngle(k), 0))));
  ctx.fillStyle = theme.floor;
  ctx.fill();
  for (const t of model.rTicks) {
    const r = rOf(t.value);
    if (r <= 0) continue;
    pathPoly(ctx, model.spokes.map((_, k) => P(at(r, spokeAngle(k), 0))));
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  for (let k = 0; k < n; k++) line(ctx, P(at(0, 0, 0)), P(at(1, spokeAngle(k), 0)), theme.grid);

  const objects = [];
  model.series.forEach((s, si) => {
    if (hidden[si]) return;
    const y0 = si * gapY;
    const y1 = y0 + thick;
    const fill = mix(s.color, theme.surface, 0.25);
    for (let k = 0; k < n; k++) {
      const k2 = (k + 1) % n;
      const ra = rOf(s.values[k]);
      const rb = rOf(s.values[k2]);
      if (ra <= 0 && rb <= 0) continue;
      const tri = (y) => [at(0, 0, y), at(ra, spokeAngle(k), y), at(rb, spokeAngle(k2), y)];
      const T = tri(y1);
      const B = tri(y0);
      const center = centroid(T.concat(B));
      const faces = [
        { pts: T, normal: [0, 1, 0], color: fill, alpha: 0.85, edge: [T[1], T[2]], edgeColor: s.color },
        { pts: B, normal: [0, -1, 0], color: fill, alpha: 0.85 },
        { pts: [T[1], T[2], B[2], B[1]], color: fill, alpha: 0.85 },
        { pts: [T[0], T[1], B[1], B[0]], color: fill, alpha: 0.85 },
        { pts: [T[2], T[0], B[0], B[2]], color: fill, alpha: 0.85 },
      ];
      const cand = (kk, r) => ({ at: at(r, spokeAngle(kk), y1), info: { title: model.spokes[kk], rows: [{ color: s.color, label: s.name, value: fmt(s.values[kk]) }] } });
      objects.push({ center, faces, hit: { cands: [cand(k, ra), cand(k2, rb)] } });
    }
  });
  paint(ctx, cam, P, objects, out);

  // Spoke names around the outside, tick values up spoke 0.
  const c = P(at(0, 0, 0));
  ctx.font = '400 12px ' + font;
  ctx.fillStyle = theme.textSecondary;
  model.spokes.forEach((name, k) => {
    const p = P(at(1.1, spokeAngle(k), 0));
    const du = p.u - c.u;
    const dv = p.v - c.v;
    const len = Math.hypot(du, dv) || 1;
    ctx.textAlign = du / len > 0.3 ? 'left' : du / len < -0.3 ? 'right' : 'center';
    ctx.textBaseline = dv / len > 0.3 ? 'top' : dv / len < -0.3 ? 'bottom' : 'middle';
    ctx.fillText(truncate(ctx, name, 140), p.u, p.v);
  });
  ctx.font = '400 11px ' + font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const t of model.rTicks) {
    const p = P(at(rOf(t.value), 0, 0));
    ctx.fillText(t.label, p.u + 4, p.v);
  }
}

// ---- free space: networks, cone trees, treemap blocks ---------------------------------

function drawSpace(ctx, model, plot, view, state, out) {
  const theme = model.theme;
  const font = state.font;
  const hidden = state.hidden || {};
  const nodes = model.nodes || [];
  const blocks = model.blocks || [];
  // Centre the content; the camera fits whatever is there.
  let lo = [Infinity, Infinity, Infinity];
  let hi = [-Infinity, -Infinity, -Infinity];
  const grow = (p) => {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[k]);
      hi[k] = Math.max(hi[k], p[k]);
    }
  };
  nodes.forEach((n) => grow(n.p));
  blocks.forEach((b) => {
    grow([b.x0, b.y0, b.z0]);
    grow([b.x1, b.y1, b.z1]);
  });
  if (!isFinite(lo[0])) {
    lo = [0, 0, 0];
    hi = [1, 1, 1];
  }
  const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6);
  const W = (p) => [(p[0] - c[0]) / size, (p[1] - c[1]) / size, (p[2] - c[2]) / size];
  const cam = makeCamera(view.yaw, view.pitch, view.perspective, 1.8);
  // Fit a sphere around the content, so turning it never changes the zoom.
  const reach = Math.max(
    0.05,
    ...nodes.map((n) => Math.hypot(...W(n.p))),
    ...blocks.map((b) => Math.max(Math.hypot(...W([b.x0, b.y0, b.z0])), Math.hypot(...W([b.x1, b.y1, b.z1])), Math.hypot(...W([b.x0, b.y1, b.z1])), Math.hypot(...W([b.x1, b.y0, b.z0]))))
  );
  const fitPts = [];
  for (let k = 0; k < 26; k++) {
    const a = (k / 26) * Math.PI * 2;
    fitPts.push([reach * Math.cos(a), reach * Math.sin(a), 0], [0, reach * Math.cos(a), reach * Math.sin(a)], [reach * Math.cos(a), 0, reach * Math.sin(a)]);
  }
  const P = fitCamera(cam, fitPts, { x: plot.x + 10, y: plot.y + 10, w: plot.w - 20, h: plot.h - 20 });
  const midScale = P([0, 0, 0]).s;
  const nodeHidden = nodes.map((n) => n.key != null && !!hidden[n.key]);
  const objects = [];

  if (model.floor && blocks.length) {
    const y = lo[1];
    const corners = [
      [lo[0], y, lo[2]],
      [hi[0], y, lo[2]],
      [hi[0], y, hi[2]],
      [lo[0], y, hi[2]],
    ].map((p) => P(W(p)));
    pathPoly(ctx, corners);
    ctx.fillStyle = theme.floor;
    ctx.fill();
  }

  for (const e of model.edges || []) {
    if (nodeHidden[e.a] || nodeHidden[e.b]) continue;
    const a = W(nodes[e.a].p);
    const b = W(nodes[e.b].p);
    objects.push({
      center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
      draw: () => {
        const pa = P(a);
        const pb = P(b);
        ctx.globalAlpha = e.alpha == null ? 0.55 : e.alpha;
        ctx.strokeStyle = e.color;
        ctx.lineWidth = (e.width || 1) * clamp((pa.s + pb.s) / 2 / midScale, 0.6, 1.6);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(pa.u, pa.v);
        if (e.via) {
          const pv = P(W(e.via));
          ctx.quadraticCurveTo(pv.u, pv.v, pb.u, pb.v);
        } else ctx.lineTo(pb.u, pb.v);
        ctx.stroke();
        if (e.arrow) {
          const rb = nodes[e.b].r * (pb.s / midScale);
          const len = Math.hypot(pb.u - pa.u, pb.v - pa.v) || 1;
          const ex = pb.u - ((pb.u - pa.u) / len) * (rb + 1);
          const ey = pb.v - ((pb.v - pa.v) / len) * (rb + 1);
          const ang = Math.atan2(pb.v - pa.v, pb.u - pa.u);
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.lineTo(ex - 7 * Math.cos(ang - 0.42), ey - 7 * Math.sin(ang - 0.42));
          ctx.lineTo(ex - 7 * Math.cos(ang + 0.42), ey - 7 * Math.sin(ang + 0.42));
          ctx.closePath();
          ctx.fillStyle = e.color;
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      },
    });
  }

  const labels = [];
  nodes.forEach((n, i) => {
    if (nodeHidden[i]) return;
    const at = W(n.p);
    objects.push({
      center: at,
      draw: () => {
        const p = P(at);
        const r = n.r * (p.s / midScale);
        const g = ctx.createRadialGradient(p.u - r * 0.35, p.v - r * 0.35, r * 0.1, p.u, p.v, r);
        g.addColorStop(0, mix(n.color, '#ffffff', 0.4));
        g.addColorStop(0.7, n.color);
        g.addColorStop(1, scaleColor(n.color, 0.78));
        ellipsePath(ctx, p.u, p.v, r, r);
        ctx.fillStyle = g;
        ctx.fill();
        if (n.info) out.hits.push({ circle: { u: p.u, v: p.v, r: Math.max(r, 6) }, info: n.info });
        if (n.label) labels.push({ text: n.label, u: p.u + r + 4, v: p.v, depth: p.d, lp: n.lp || 0 });
      },
    });
  });

  const box = (b) => {
    const p = (x, y, z) => W([x, y, z]);
    return [
      { pts: [p(b.x0, b.y1, b.z0), p(b.x1, b.y1, b.z0), p(b.x1, b.y1, b.z1), p(b.x0, b.y1, b.z1)], normal: [0, 1, 0], color: b.color },
      { pts: [p(b.x0, b.y0, b.z0), p(b.x1, b.y0, b.z0), p(b.x1, b.y0, b.z1), p(b.x0, b.y0, b.z1)], normal: [0, -1, 0], color: b.color },
      { pts: [p(b.x0, b.y0, b.z0), p(b.x1, b.y0, b.z0), p(b.x1, b.y1, b.z0), p(b.x0, b.y1, b.z0)], normal: [0, 0, -1], color: b.color },
      { pts: [p(b.x0, b.y0, b.z1), p(b.x1, b.y0, b.z1), p(b.x1, b.y1, b.z1), p(b.x0, b.y1, b.z1)], normal: [0, 0, 1], color: b.color },
      { pts: [p(b.x0, b.y0, b.z0), p(b.x0, b.y1, b.z0), p(b.x0, b.y1, b.z1), p(b.x0, b.y0, b.z1)], normal: [-1, 0, 0], color: b.color },
      { pts: [p(b.x1, b.y0, b.z0), p(b.x1, b.y1, b.z0), p(b.x1, b.y1, b.z1), p(b.x1, b.y0, b.z1)], normal: [1, 0, 0], color: b.color },
    ];
  };
  const blockLabels = [];
  for (const b of blocks) {
    if (b.key != null && hidden[b.key]) continue;
    const center = W([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2]);
    objects.push({ center, faces: box(b), hit: b.info ? { info: b.info } : null });
    if (b.label) blockLabels.push({ at: W([(b.x0 + b.x1) / 2, b.y1, (b.z0 + b.z1) / 2]), text: b.label, w: (b.x1 - b.x0) / size, d: (b.z1 - b.z0) / size, ink: inkFor(b.color) });
  }

  paint(ctx, cam, P, objects, out);

  // Labels: block names on their tops when the top is big enough on screen;
  // node names nearest-first, skipping any that would overlap.
  ctx.font = '500 11px ' + font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const l of blockLabels) {
    const p = P(l.at);
    const span = Math.min(l.w, l.d) * (p.s / midScale) * Math.min(plot.w, plot.h) * 0.6;
    if (span < ctx.measureText(l.text).width * 0.6 + 8) continue;
    ctx.fillStyle = l.ink;
    ctx.fillText(truncate(ctx, l.text, span), p.u, p.v);
  }
  labels.sort((a, b) => b.lp - a.lp || b.depth - a.depth);
  const placed = [];
  ctx.textAlign = 'left';
  for (const l of labels.slice(0, 120)) {
    const w = ctx.measureText(l.text).width;
    const r = { l: l.u - 2, r: l.u + w + 2, t: l.v - 8, b: l.v + 8 };
    if (placed.some((o) => r.l < o.r && r.r > o.l && r.t < o.b && r.b > o.t)) continue;
    placed.push(r);
    ctx.strokeStyle = theme.surface;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeText(l.text, l.u, l.v);
    ctx.fillStyle = theme.text;
    ctx.fillText(l.text, l.u, l.v);
  }
}

// ---- globe -------------------------------------------------------------------------------

function drawGlobe(ctx, model, plot, view, state, out) {
  const theme = model.theme;
  const font = state.font;
  const hidden = state.hidden || {};
  const R = Math.max(20, Math.min(plot.w, plot.h) / 2 - 6);
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h / 2;
  // yaw turns the globe (the longitude facing the viewer), pitch tilts it.
  const lon0 = -view.yaw * DEG;
  const tilt = view.pitch * DEG;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const toView = (lon, lat, alt) => {
    const l = lon * DEG - lon0;
    const p = lat * DEG;
    const k = 1 + (alt || 0);
    const x = k * Math.cos(p) * Math.sin(l);
    const y = k * Math.sin(p);
    const z = k * Math.cos(p) * Math.cos(l);
    // Tilt about the horizontal axis so the latitude `pitch` faces the viewer.
    return [x, y * ct - z * st, y * st + z * ct];
  };
  const S = (v) => ({ u: cx + v[0] * R, v: cy - v[1] * R, front: v[2] >= 0 });
  // Ocean.
  const g = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R);
  g.addColorStop(0, model.ocean[0]);
  g.addColorStop(1, model.ocean[1]);
  ellipsePath(ctx, cx, cy, R, R);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = theme.axis;
  ctx.lineWidth = 1;
  ctx.stroke();
  // Graticule.
  ctx.strokeStyle = model.graticule;
  ctx.lineWidth = 0.6;
  const polyline = (pts) => {
    let pen = false;
    ctx.beginPath();
    for (const p of pts) {
      if (!p.front) {
        pen = false;
        continue;
      }
      pen ? ctx.lineTo(p.u, p.v) : ctx.moveTo(p.u, p.v);
      pen = true;
    }
    ctx.stroke();
  };
  for (let lon = -180; lon < 180; lon += 30) {
    const pts = [];
    for (let lat = -90; lat <= 90; lat += 5) pts.push(S(toView(lon, lat)));
    polyline(pts);
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    const pts = [];
    for (let lon = -180; lon <= 180; lon += 5) pts.push(S(toView(lon, lat)));
    polyline(pts);
  }
  // Countries: points on the far side are pulled onto the rim, which closes
  // each visible piece along the horizon.
  for (const c of model.countries) {
    const polys = [];
    for (const ring of c.rings) {
      let anyFront = false;
      const pts = [];
      for (let i = 0; i < ring.length; i += 2) {
        const v = toView(ring[i] / 10, ring[i + 1] / 10);
        if (v[2] >= 0) anyFront = true;
        else {
          const len = Math.hypot(v[0], v[1]) || 1;
          v[0] /= len;
          v[1] /= len;
        }
        pts.push({ u: cx + v[0] * R, v: cy - v[1] * R });
      }
      if (anyFront && pts.length > 2) polys.push(pts);
    }
    if (!polys.length) continue;
    ctx.beginPath();
    for (const pts of polys) {
      pts.forEach((p, i) => (i ? ctx.lineTo(p.u, p.v) : ctx.moveTo(p.u, p.v)));
      ctx.closePath();
    }
    ctx.fillStyle = c.color || model.land;
    ctx.fill();
    ctx.strokeStyle = model.border;
    ctx.lineWidth = 0.5;
    ctx.stroke();
    if (c.info) out.hits.push({ polys, info: c.info });
  }
  // Links: arcs lifted off the surface; the part behind the globe is faint.
  for (const l of model.links || []) {
    const pts = l.path.map(([lon, lat, alt]) => {
      const v = toView(lon, lat, alt);
      const behind = v[2] < 0 && Math.hypot(v[0], v[1]) < 1;
      return { u: cx + v[0] * R, v: cy - v[1] * R, behind };
    });
    ctx.strokeStyle = l.color;
    ctx.lineWidth = l.width;
    ctx.lineCap = 'round';
    // One path per run of front (or back) points, so overlapping pieces do
    // not darken where they meet.
    let i = 0;
    while (i + 1 < pts.length) {
      const behind = pts[i].behind || pts[i + 1].behind;
      ctx.globalAlpha = behind ? 0.12 : 0.85;
      ctx.beginPath();
      ctx.moveTo(pts[i].u, pts[i].v);
      while (i + 1 < pts.length && (pts[i].behind || pts[i + 1].behind) === behind) {
        ctx.lineTo(pts[i + 1].u, pts[i + 1].v);
        i++;
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const mid = pts[Math.floor(pts.length / 2)];
    if (!mid.behind && l.info) out.hits.push({ circle: { u: mid.u, v: mid.v, r: 8 }, info: l.info });
  }
  // Markers on the near side, largest first.
  const labels = [];
  const ordered = model.markers.slice().sort((a, b) => b.r - a.r);
  for (const m of ordered) {
    if (m.key != null && hidden[m.key]) continue;
    const v = toView(m.lon, m.lat);
    if (v[2] < 0.02) continue;
    const p = S(v);
    // Markers near the rim are foreshortened into ellipses.
    const rx = m.r;
    const ry = m.r;
    ellipsePath(ctx, p.u, p.v, rx, ry);
    ctx.fillStyle = m.color;
    ctx.globalAlpha = m.alpha || 1;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = theme.surface;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    out.hits.push({ circle: { u: p.u, v: p.v, r: Math.max(m.r, 7) }, info: m.info });
    if (m.label) labels.push({ text: m.label, u: p.u + m.r + 4, v: p.v, lp: m.lp || 0 });
  }
  ctx.font = '500 11px ' + font;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  labels.sort((a, b) => b.lp - a.lp);
  const placed = [];
  for (const l of labels) {
    const w = ctx.measureText(l.text).width;
    const r = { l: l.u - 2, r: l.u + w + 2, t: l.v - 8, b: l.v + 8 };
    if (placed.some((o) => r.l < o.r && r.r > o.l && r.t < o.b && r.b > o.t)) continue;
    placed.push(r);
    ctx.strokeStyle = theme.surface;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeText(l.text, l.u, l.v);
    ctx.fillStyle = theme.text;
    ctx.fillText(l.text, l.u, l.v);
  }
  if (model.rampLegend) {
    const rl = model.rampLegend;
    const bx = plot.x + plot.w - 40;
    const by = plot.y + plot.h * 0.2;
    const bh = plot.h * 0.6;
    for (let k = 0; k < 40; k++) {
      const t = 1 - k / 39;
      const x = t * (rl.ramp.length - 1);
      const i = Math.min(Math.floor(x), rl.ramp.length - 2);
      ctx.fillStyle = mix(rl.ramp[i], rl.ramp[i + 1], x - i);
      ctx.fillRect(bx, by + (bh * k) / 40, 10, bh / 40 + 0.5);
    }
    ctx.font = '400 11px ' + font;
    ctx.fillStyle = theme.textSecondary;
    ctx.textAlign = 'left';
    ctx.fillText(rl.maxLabel, bx + 14, by);
    ctx.fillText(rl.minLabel, bx + 14, by + bh);
  }
}

// ---- entry points -----------------------------------------------------------------

/**
 * Draws `model` on `ctx` (already scaled for device pixels).
 * state: { width, height, font, yaw?, pitch?, hidden? }
 * Returns hit regions for tooltips and the legend, in CSS pixels.
 */
export function drawScene(ctx, model, state) {
  const out = { hits: [], legend: [] };
  const theme = model.theme;
  const font = state.font;
  const view = {
    yaw: state.yaw != null ? state.yaw : model.view.yaw,
    pitch: state.pitch != null ? state.pitch : model.view.pitch,
    perspective: model.view.perspective,
  };
  ctx.save();
  if (model.background) {
    ctx.fillStyle = model.background;
    ctx.fillRect(0, 0, state.width, state.height);
  }

  const left = 20;
  let y = 20;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (model.title && model.title.length) {
    ctx.font = '600 16px ' + font;
    ctx.fillStyle = theme.text;
    for (const t of model.title) {
      ctx.fillText(t, left, y + 15);
      y += 20;
    }
    y += model.subtitle && model.subtitle.length ? 2 : 10;
  }
  if (model.subtitle && model.subtitle.length) {
    ctx.font = '400 13px ' + font;
    ctx.fillStyle = theme.textSecondary;
    for (const t of model.subtitle) {
      ctx.fillText(t, left, y + 13);
      y += 18;
    }
    y += 10;
  }

  const plot = { x: left, y, w: state.width - left - 24, h: state.height - y - 16 };
  const slots = layoutLegend(ctx, model, plot, font);
  let suffixes = null;
  if (model.kind === 'pie') suffixes = drawPie(ctx, model, plot, view, state, out);
  else if (model.kind === 'radar') drawRadar(ctx, model, plot, view, state, out);
  else if (model.kind === 'space') drawSpace(ctx, model, plot, view, state, out);
  else if (model.kind === 'globe') drawGlobe(ctx, model, plot, view, state, out);
  else drawCartesian(ctx, model, plot, view, state, out);
  drawLegend(ctx, model, slots, state.hidden || {}, suffixes, theme, font, out);
  ctx.restore();
  return out;
}

function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.v > y !== b.v > y && x < ((b.u - a.u) * (y - a.v)) / (b.v - a.v) + a.u) hit = !hit;
  }
  return hit;
}

/** The tooltip content under (x, y), or null. Topmost (last drawn) wins. */
export function hitTest(result, x, y) {
  for (let i = result.hits.length - 1; i >= 0; i--) {
    const h = result.hits[i];
    const over = h.circle
      ? Math.hypot(x - h.circle.u, y - h.circle.v) <= h.circle.r
      : h.polys.some((poly) => inside(poly, x, y));
    if (!over) continue;
    if (h.cands) {
      let best = h.cands[0];
      for (const c of h.cands) if (Math.hypot(c.p.u - x, c.p.v - y) < Math.hypot(best.p.u - x, best.p.v - y)) best = c;
      return { info: best.info, anchor: best.p };
    }
    return { info: h.info, anchor: h.circle ? { u: h.circle.u, v: h.circle.v } : { u: x, v: y } };
  }
  return null;
}

/** The legend entry under (x, y), or null. */
export function legendAt(result, x, y) {
  const item = result.legend.find((l) => x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h);
  return item ? item.index : null;
}
