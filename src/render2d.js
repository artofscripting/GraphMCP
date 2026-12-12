// The 2D figure renderer, for the charts Chart.js does not draw: networks,
// trees, treemaps, Sankey, maps, heatmaps, timelines, gauges and the rest.
//
// The server lays a figure out completely (figures*.js) as a list of simple
// items in a fixed width x height space; this file only draws them. It runs
// in Node (PNG and SVG) and in the browser: htmlfig.js inlines its source
// with the `export` keywords removed, so it must not import anything.
//
// Item types (field `t`):
//   rect   x y w h, r (radius, or [tl, tr, br, bl]), fill, stroke, lw
//   circle x y r, fill, stroke, lw
//   line   x1 y1 x2 y2, c, lw, dash
//   path   d (commands), fill, stroke, lw, dash, cap, join
//          commands: [M x y] [L x y] [Q cx cy x y] [C c1x c1y c2x c2y x y]
//                    [A cx cy r a0 a1 ccw] [Z]
//   text   x y s, size, w (weight), c, a (align), b (baseline), rot, max, halo, fit
//   node   id x y r, fill, stroke, lw, label, lpos, lp (label priority)
//   edge   a b (node ids), c, lw, alpha, arrow, bend, label
//   legend key s c shape x y w: a clickable legend entry
//   hit    x y w h: an invisible hover area (with tip and/or guide)
// Shared fields: alpha; z: 'plot' (zooms and pans with the plot); key (a
// legend key that hides the item); id; grp (focus keys that keep the item
// lit while something is hovered); fk (the focus key hovering it sets);
// tip ({title, rows: [{color, label, value}]}).

function arcPoints(cx, cy, r, a0, a1, ccw) {
  // Splits an arc into Bezier pieces of at most 90 degrees, because SVG
  // export turns ctx.arc into many small segments.
  let sweep = a1 - a0;
  if (ccw) {
    if (sweep > 0) sweep -= Math.PI * 2 * Math.ceil(sweep / (Math.PI * 2));
  } else if (sweep < 0) sweep += Math.PI * 2 * Math.ceil(-sweep / (Math.PI * 2));
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const step = sweep / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const out = [];
  for (let i = 0; i < n; i++) {
    const s = a0 + step * i;
    const e = s + step;
    const cs = Math.cos(s);
    const ss = Math.sin(s);
    const ce = Math.cos(e);
    const se = Math.sin(e);
    out.push([cx + r * (cs - k * ss), cy + r * (ss + k * cs), cx + r * (ce + k * se), cy + r * (se - k * ce), cx + r * ce, cy + r * se]);
  }
  return { start: [cx + r * Math.cos(a0), cy + r * Math.sin(a0)], pieces: out };
}

// Traces path commands on anything with the canvas path methods (a context
// or a Path2D).
function trace(p, d) {
  let open = false;
  for (const c of d) {
    const op = c[0];
    if (op === 'M') {
      p.moveTo(c[1], c[2]);
      open = true;
    } else if (op === 'L') {
      open ? p.lineTo(c[1], c[2]) : p.moveTo(c[1], c[2]);
      open = true;
    } else if (op === 'Q') p.quadraticCurveTo(c[1], c[2], c[3], c[4]);
    else if (op === 'C') p.bezierCurveTo(c[1], c[2], c[3], c[4], c[5], c[6]);
    else if (op === 'A') {
      const arc = arcPoints(c[1], c[2], c[3], c[4], c[5], c[6]);
      open ? p.lineTo(arc.start[0], arc.start[1]) : p.moveTo(arc.start[0], arc.start[1]);
      open = true;
      for (const b of arc.pieces) p.bezierCurveTo(b[0], b[1], b[2], b[3], b[4], b[5]);
    } else if (op === 'Z') p.closePath();
  }
}

function circlePath(p, x, y, r) {
  trace(p, [['A', x, y, r, 0, Math.PI * 2, false], ['Z']]);
}

function roundRectPath(p, x, y, w, h, r) {
  if (w < 0) {
    x += w;
    w = -w;
  }
  if (h < 0) {
    y += h;
    h = -h;
  }
  const rr = Array.isArray(r) ? r : [r || 0, r || 0, r || 0, r || 0];
  const lim = Math.min(w, h) / 2;
  const [tl, tr, br, bl] = rr.map((v) => Math.max(0, Math.min(v || 0, lim)));
  p.moveTo(x + tl, y);
  p.lineTo(x + w - tr, y);
  if (tr) p.quadraticCurveTo(x + w, y, x + w, y + tr);
  p.lineTo(x + w, y + h - br);
  if (br) p.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  p.lineTo(x + bl, y + h);
  if (bl) p.quadraticCurveTo(x, y + h, x, y + h - bl);
  p.lineTo(x, y + tl);
  if (tl) p.quadraticCurveTo(x, y, x + tl, y);
  p.closePath();
}

function fitText(ctx, text, max) {
  if (!max || ctx.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + '…').width <= max) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo) + '…' : '';
}

function fontOf(it, font, k) {
  return (it.w || 400) + ' ' + (it.size || 12) / k + 'px ' + font;
}

function nodeAt(state, it) {
  const p = state.pos && state.pos[it.id];
  return p ? { x: p[0], y: p[1] } : { x: it.x, y: it.y };
}

// The point where an edge from a meets the rim of a circle of radius r at b.
function rimPoint(a, b, r) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: b.x + (dx / len) * r, y: b.y + (dy / len) * r };
}

function edgeGeometry(a, b, it) {
  if (it.via) return { c: { x: it.via[0], y: it.via[1] } };
  const bend = it.bend;
  if (!bend) return { c: null };
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return { c: { x: mx - dy * bend, y: my + dx * bend } };
}

function overlaps(r, placed) {
  for (const o of placed) if (r.l < o.r && r.r > o.l && r.t < o.b && r.b > o.t) return true;
  return false;
}

/**
 * Draws `fig` on `ctx` (already scaled for device pixels, sized to fit).
 * state: { font, scale?, hidden?, focus?, view? {k, x, y}, pos? {id: [x, y]}, guide? }
 * Returns what the page needs for hover and clicks, in figure units.
 */
export function drawFigure(ctx, fig, state) {
  const font = state.font;
  const s = state.scale || 1;
  const hidden = state.hidden || {};
  const view = state.view || { k: 1, x: 0, y: 0 };
  const focus = state.focus == null ? null : state.focus;
  const out = { hits: [], legend: [] };
  ctx.save();
  if (s !== 1) ctx.scale(s, s);
  if (fig.background) {
    ctx.fillStyle = fig.background;
    ctx.fillRect(0, 0, fig.width, fig.height);
  }

  const nodes = {};
  const hiddenNode = {};
  for (const it of fig.items) {
    if (it.t === 'node') {
      nodes[it.id] = it;
      if (it.key != null && hidden[it.key]) hiddenNode[it.id] = true;
    }
  }
  const lit = (it) => focus === null || !it.grp || it.grp.indexOf(focus) >= 0 || it.id === focus;

  let inPlot = false;
  let k = 1;
  const enterPlot = () => {
    if (inPlot) return;
    inPlot = true;
    ctx.save();
    if (fig.plot && fig.clip) {
      ctx.beginPath();
      ctx.rect(fig.plot.x, fig.plot.y, fig.plot.w, fig.plot.h);
      ctx.clip();
    }
    ctx.translate(view.x, view.y);
    ctx.scale(view.k, view.k);
    k = view.k;
  };
  const leavePlot = () => {
    if (!inPlot) return;
    inPlot = false;
    ctx.restore();
    k = 1;
  };
  const labels = [];

  const paint = (it, alpha) => {
    const t = it.t;
    ctx.globalAlpha = alpha;
    if (t === 'rect' || t === 'circle' || t === 'path') {
      ctx.beginPath();
      if (t === 'rect') roundRectPath(ctx, it.x, it.y, it.w, it.h, it.r);
      else if (t === 'circle') circlePath(ctx, it.x, it.y, it.r);
      else trace(ctx, it.d);
      if (it.fill) {
        ctx.fillStyle = it.fill;
        ctx.fill();
      }
      if (it.stroke) {
        ctx.strokeStyle = it.stroke;
        ctx.lineWidth = (it.lw || 1) / (it.scaleLine ? 1 : k);
        ctx.lineJoin = it.join || 'round';
        ctx.lineCap = it.cap || 'butt';
        ctx.setLineDash(it.dash ? it.dash.map((v) => v / k) : []);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    } else if (t === 'line') {
      ctx.beginPath();
      ctx.moveTo(it.x1, it.y1);
      ctx.lineTo(it.x2, it.y2);
      ctx.strokeStyle = it.c;
      ctx.lineWidth = (it.lw || 1) / k;
      ctx.lineCap = it.cap || 'butt';
      ctx.setLineDash(it.dash ? it.dash.map((v) => v / k) : []);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (t === 'text') {
      ctx.font = fontOf(it, font, k);
      const text = it.max ? fitText(ctx, it.s, it.max / k) : it.s;
      if (!text) return;
      if (it.fit && ctx.measureText(text).width > it.fit / k) return;
      ctx.textAlign = it.a || 'left';
      ctx.textBaseline = it.b || 'alphabetic';
      ctx.save();
      ctx.translate(it.x, it.y);
      if (it.rot) ctx.rotate(it.rot);
      if (it.halo) {
        ctx.strokeStyle = it.halo;
        ctx.lineWidth = 3 / k;
        ctx.lineJoin = 'round';
        ctx.strokeText(text, 0, 0);
      }
      ctx.fillStyle = it.c;
      ctx.fillText(text, 0, 0);
      ctx.restore();
    } else if (t === 'edge') {
      const a = nodes[it.a];
      const b = nodes[it.b];
      if (!a || !b) return;
      const pa = nodeAt(state, a);
      const pb = nodeAt(state, b);
      const g = edgeGeometry(pa, pb, it);
      ctx.globalAlpha = alpha * (it.alpha == null ? 1 : it.alpha);
      ctx.strokeStyle = it.c;
      ctx.lineWidth = (it.lw || 1) / k;
      ctx.lineCap = 'round';
      let end = pb;
      let from = g.c || pa;
      if (it.arrow) end = rimPoint(from, pb, b.r + 1.5 / k);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      if (g.c) ctx.quadraticCurveTo(g.c.x, g.c.y, end.x, end.y);
      else ctx.lineTo(end.x, end.y);
      ctx.stroke();
      if (it.arrow) {
        const ang = Math.atan2(end.y - from.y, end.x - from.x);
        const len = Math.max(6, (it.lw || 1) * 3) / k;
        ctx.beginPath();
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - len * Math.cos(ang - 0.42), end.y - len * Math.sin(ang - 0.42));
        ctx.lineTo(end.x - len * Math.cos(ang + 0.42), end.y - len * Math.sin(ang + 0.42));
        ctx.closePath();
        ctx.fillStyle = it.c;
        ctx.fill();
      }
      if (it.label) {
        const m = g.c ? { x: 0.25 * pa.x + 0.5 * g.c.x + 0.25 * pb.x, y: 0.25 * pa.y + 0.5 * g.c.y + 0.25 * pb.y } : { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
        labels.push({ x: m.x, y: m.y, s: it.label, size: 10, c: fig.theme.textSecondary, a: 'center', b: 'middle', alpha, lp: -1, k, inPlot });
      }
    } else if (t === 'node') {
      const p = nodeAt(state, it);
      ctx.beginPath();
      circlePath(ctx, p.x, p.y, it.r);
      ctx.fillStyle = it.fill;
      ctx.fill();
      if (it.stroke) {
        ctx.strokeStyle = it.stroke;
        ctx.lineWidth = (it.lw || 1.5) / k;
        ctx.stroke();
      }
      if (it.label) {
        const pos = it.lpos || 'r';
        const gap = it.r + 4 / k;
        const lx = pos === 'r' ? p.x + gap : pos === 'l' ? p.x - gap : p.x;
        const ly = pos === 't' ? p.y - gap : pos === 'b' ? p.y + gap : p.y;
        labels.push({
          x: lx,
          y: ly,
          s: it.label,
          size: it.lsize || 11,
          w: it.lw8 || 500,
          c: fig.theme.text,
          a: pos === 'r' ? 'left' : pos === 'l' ? 'right' : 'center',
          b: pos === 't' ? 'bottom' : pos === 'b' ? 'top' : 'middle',
          alpha,
          lp: focus !== null && alpha === 1 && (it.id === focus || (it.grp && it.grp.indexOf(focus) >= 0)) ? 1e9 : it.lp || 0,
          k,
          inPlot,
          halo: fig.background || fig.theme.surface,
        });
      }
    } else if (t === 'legend') {
      const off = !!hidden[it.key];
      ctx.globalAlpha = off ? 0.35 : 1;
      ctx.fillStyle = it.c;
      ctx.strokeStyle = it.c;
      const y = it.y;
      if (it.shape === 'line') ctx.fillRect(it.x, y - 1, 14, 2);
      else if (it.shape === 'point') {
        ctx.beginPath();
        circlePath(ctx, it.x + 7, y, 4.5);
        ctx.fill();
      } else if (it.shape === 'ring') {
        ctx.beginPath();
        circlePath(ctx, it.x + 7, y, 4);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.beginPath();
        roundRectPath(ctx, it.x, y - 4.5, 14, 9, 2.5);
        ctx.fill();
      }
      ctx.font = '400 12px ' + font;
      ctx.fillStyle = fig.theme.textSecondary;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(fitText(ctx, it.s, it.w - 20), it.x + 20, y);
      if (it.toggle !== false) out.legend.push({ x: it.x, y: y - 11, w: it.w, h: 22, key: it.key });
    }
    ctx.globalAlpha = 1;
  };

  for (const it of fig.items) {
    if (it.key != null && hidden[it.key] && it.t !== 'legend') continue;
    if (it.t === 'edge' && (hiddenNode[it.a] || hiddenNode[it.b])) continue;
    if (it.z === 'plot') enterPlot();
    else leavePlot();
    const alpha = (it.alpha == null || it.t === 'edge' ? 1 : it.alpha) * (lit(it) ? 1 : 0.12);
    if (it.t !== 'hit') paint(it, alpha);
    if (it.tip || it.fk != null || it.guide) {
      out.hits.push({ it, plot: it.z === 'plot' });
    }
  }

  // Node and edge labels last, so they sit on top; a label that would
  // overlap one already placed is left out (highest priority first).
  if (labels.length) {
    labels.sort((a, b) => b.lp - a.lp);
    const placed = [];
    leavePlot();
    for (const l of labels) {
      if (l.alpha < 0.5) continue;
      ctx.font = (l.w || 400) + ' ' + l.size + 'px ' + font;
      const text = fitText(ctx, l.s, 160);
      const w = ctx.measureText(text).width;
      // Into screen space: labels keep their size when zoomed.
      const sx = l.inPlot ? l.x * view.k + view.x : l.x;
      const sy = l.inPlot ? l.y * view.k + view.y : l.y;
      const left = l.a === 'left' ? sx : l.a === 'right' ? sx - w : sx - w / 2;
      const top = l.b === 'top' ? sy : l.b === 'bottom' ? sy - l.size : sy - l.size / 2;
      const r = { l: left - 2, r: left + w + 2, t: top - 1, b: top + l.size + 1 };
      if (fig.plot && l.inPlot && (r.r < fig.plot.x || r.l > fig.plot.x + fig.plot.w || r.b < fig.plot.y || r.t > fig.plot.y + fig.plot.h)) continue;
      if (l.lp < 1e9 && overlaps(r, placed)) continue;
      placed.push(r);
      ctx.textAlign = l.a;
      ctx.textBaseline = l.b;
      if (l.halo) {
        ctx.strokeStyle = l.halo;
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        ctx.strokeText(text, sx, sy);
      }
      ctx.fillStyle = l.c;
      ctx.fillText(text, sx, sy);
    }
  }
  leavePlot();

  if (state.guide) {
    const g = state.guide;
    ctx.beginPath();
    ctx.moveTo(g.x, g.y0);
    ctx.lineTo(g.x, g.y1);
    ctx.strokeStyle = fig.theme.axis;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
  return out;
}

/**
 * The hovered item at figure point (x, y): topmost first. `probe` is a
 * scratch 2D context used for path tests (browser only).
 */
export function hitFigure(fig, result, x, y, state, probe) {
  const view = state.view || { k: 1, x: 0, y: 0 };
  for (let i = result.hits.length - 1; i >= 0; i--) {
    const h = result.hits[i];
    const it = h.it;
    const px = h.plot ? (x - view.x) / view.k : x;
    const py = h.plot ? (y - view.y) / view.k : y;
    if (fig.plot && h.plot && (x < fig.plot.x || x > fig.plot.x + fig.plot.w || y < fig.plot.y || y > fig.plot.y + fig.plot.h)) continue;
    let over = false;
    const pad = 3 / view.k;
    if (it.t === 'rect' || it.t === 'hit') {
      const x0 = Math.min(it.x, it.x + it.w);
      const y0 = Math.min(it.y, it.y + it.h);
      over = px >= x0 - pad && px <= x0 + Math.abs(it.w) + pad && py >= y0 - pad && py <= y0 + Math.abs(it.h) + pad;
    } else if (it.t === 'circle' || it.t === 'node') {
      const p = it.t === 'node' ? nodeAt(state, it) : it;
      over = Math.hypot(px - p.x, py - p.y) <= Math.max(it.r, 6 / view.k);
    } else if (it.t === 'line') {
      const dx = it.x2 - it.x1;
      const dy = it.y2 - it.y1;
      const len2 = dx * dx + dy * dy || 1;
      const u = Math.max(0, Math.min(1, ((px - it.x1) * dx + (py - it.y1) * dy) / len2));
      over = Math.hypot(px - (it.x1 + u * dx), py - (it.y1 + u * dy)) <= 5 / view.k;
    } else if (it.t === 'path' && probe && typeof Path2D !== 'undefined') {
      if (!it._p2d) {
        it._p2d = new Path2D();
        trace(it._p2d, it.d);
      }
      if (it.fill) over = probe.isPointInPath(it._p2d, px, py);
      if (!over && it.stroke) {
        probe.lineWidth = Math.max(it.lw || 1, 8) / view.k;
        over = probe.isPointInStroke(it._p2d, px, py);
      }
    } else if (it.t === 'edge') {
      const nodes = result.nodes || (result.nodes = fig.items.filter((n) => n.t === 'node').reduce((m, n) => ((m[n.id] = n), m), {}));
      const a = nodes[it.a];
      const b = nodes[it.b];
      if (a && b) {
        const pa = nodeAt(state, a);
        const pb = nodeAt(state, b);
        const g = edgeGeometry(pa, pb, it);
        // Sample the (possibly curved) edge and test distance to each piece.
        let prev = pa;
        for (let s = 1; s <= 8 && !over; s++) {
          const t = s / 8;
          const q = g.c
            ? { x: (1 - t) * (1 - t) * pa.x + 2 * (1 - t) * t * g.c.x + t * t * pb.x, y: (1 - t) * (1 - t) * pa.y + 2 * (1 - t) * t * g.c.y + t * t * pb.y }
            : { x: pa.x + (pb.x - pa.x) * t, y: pa.y + (pb.y - pa.y) * t };
          const dx = q.x - prev.x;
          const dy = q.y - prev.y;
          const len2 = dx * dx + dy * dy || 1;
          const u = Math.max(0, Math.min(1, ((px - prev.x) * dx + (py - prev.y) * dy) / len2));
          over = Math.hypot(px - (prev.x + u * dx), py - (prev.y + u * dy)) <= Math.max(4, (it.lw || 1) / 2 + 2) / view.k;
          prev = q;
        }
      }
    }
    if (over) {
      let anchor = { x, y };
      if (it.t === 'node') {
        const p = nodeAt(state, it);
        anchor = h.plot ? { x: p.x * view.k + view.x, y: p.y * view.k + view.y } : p;
      }
      return { it, anchor };
    }
  }
  return null;
}

/** The legend key under figure point (x, y), or null. */
export function legendKeyAt(result, x, y) {
  const item = result.legend.find((l) => x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h);
  return item ? item.key : null;
}
