// A 2D vector field (quiver plot): an arrow at each point, its length and
// colour showing magnitude. The 3D version lives in figures3d.js.

import {
  addTable,
  colorScaleLegend,
  compact,
  drawXLabels,
  drawYAxis,
  linear,
  need,
  plain,
  sequential,
  startFigure,
  valueAxis,
  yAxisWidth,
} from './figkit.js';

export function vectorField(args, theme) {
  const notes = [];
  const vs = args.vectors;
  need(vs.length > 0, 'There are no vectors.');
  const mag = (v) => Math.hypot(v.dx, v.dy, v.dz || 0);
  const maxM = Math.max(...vs.map(mag)) || 1;
  const minM = Math.min(...vs.map(mag));
  const { fig, plot } = startFigure(args, theme);
  const color = (m) => sequential(theme, 0.3 + 0.7 * ((m - minM) / (maxM - minM || 1)));
  colorScaleLegend(fig, plot, { min: minM, max: maxM, color, fmt: (v) => compact(v), title: args.magnitude_label || 'magnitude' });
  const xs = vs.map((v) => v.x);
  const ys = vs.map((v) => v.y);
  const xAxis = valueAxis(Math.min(...xs), Math.max(...xs), { title: args.x_axis_label });
  const yAxis = valueAxis(Math.min(...ys), Math.max(...ys), { title: args.y_axis_label });
  const left = yAxisWidth(yAxis, args.y_axis_label);
  plot.x += left;
  plot.w -= left + 6;
  plot.h -= 28 + (args.x_axis_label ? 20 : 0);
  // Equal units on both axes, so directions are not distorted.
  if (args.equal_axes !== false) {
    const ux = plot.w / (xAxis.max - xAxis.min || 1);
    const uy = plot.h / (yAxis.max - yAxis.min || 1);
    const u = Math.min(ux, uy);
    const w = u * (xAxis.max - xAxis.min || 1);
    const h = u * (yAxis.max - yAxis.min || 1);
    plot.x += (plot.w - w) / 2;
    plot.y += (plot.h - h) / 2;
    plot.w = w;
    plot.h = h;
  }
  const X = linear(xAxis.min, xAxis.max, plot.x, plot.x + plot.w);
  const Y = linear(yAxis.min, yAxis.max, plot.y + plot.h, plot.y);
  drawYAxis(fig, plot, yAxis, Y, { title: args.y_axis_label });
  for (const t of xAxis.ticks) fig.items.push({ t: 'line', x1: X(t.value), y1: plot.y, x2: X(t.value), y2: plot.y + plot.h, c: theme.grid });
  drawXLabels(fig, plot, xAxis.ticks.map((t) => ({ x: X(t.value), label: t.label })), { title: args.x_axis_label });
  // The longest arrow spans about the typical spacing between points.
  const spacing = Math.sqrt((plot.w * plot.h) / vs.length);
  const k = (Math.min(spacing * 0.9, 60) / maxM) * (args.arrow_scale ?? 1);
  if (vs.some((v) => v.dz)) notes.push('Only the x and y parts are drawn in 2D; set three_d for the full 3D vectors.');
  for (const v of vs) {
    const m = mag(v);
    const x0 = X(v.x);
    const y0 = Y(v.y);
    const len = Math.hypot(v.dx, v.dy) * k;
    if (len < 0.5) {
      fig.items.push({ t: 'circle', x: x0, y: y0, r: 1.5, fill: color(m) });
      continue;
    }
    const ang = Math.atan2(-v.dy, v.dx);
    const x1 = x0 + Math.cos(ang) * len;
    const y1 = y0 + Math.sin(ang) * len;
    const head = Math.min(7, len * 0.4);
    const c = color(m);
    fig.items.push({
      t: 'path',
      d: [['M', x0, y0], ['L', x1, y1], ['M', x1 - head * Math.cos(ang - 0.45), y1 - head * Math.sin(ang - 0.45)], ['L', x1, y1], ['L', x1 - head * Math.cos(ang + 0.45), y1 - head * Math.sin(ang + 0.45)]],
      stroke: c,
      lw: 1.6,
      cap: 'round',
      tip: { title: `(${plain(v.x)}, ${plain(v.y)})`, rows: [{ color: c, label: 'vector', value: `(${plain(v.dx)}, ${plain(v.dy)}${v.dz ? ', ' + plain(v.dz) : ''})` }, { color: c, label: args.magnitude_label || 'magnitude', value: plain(m) }] },
    });
  }
  addTable(fig, ['x', 'y', 'dx', 'dy', ...(vs.some((v) => v.dz) ? ['dz'] : []), 'Magnitude'], vs.map((v) => [plain(v.x), plain(v.y), plain(v.dx), plain(v.dy), ...(vs.some((w) => w.dz) ? [plain(v.dz || 0)] : []), plain(mag(v))]), 'Vectors');
  return { fig, notes };
}
