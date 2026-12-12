// A small force-directed layout in 2D or 3D: springs along links, repulsion
// between all nodes (Barnes-Hut, so it stays fast for thousands of nodes),
// a pull to the centre and collision between node circles.
//
// Runs on the server for the first layout and in the browser while a node is
// dragged: htmlfig.js inlines this file with `export` removed, so it must not
// import anything. Deterministic: the same input gives the same layout.

/**
 * nodes: [{r, x?, y?, z?, group?}], links: [{s, t, w}] (indices).
 * opts: { dims: 2|3, distance, charge, gravity, groupPull }
 */
export function createSim(nodes, links, opts) {
  const dims = opts.dims || 2;
  const n = nodes.length;
  const golden = Math.PI * (3 - Math.sqrt(5));
  nodes.forEach((d, i) => {
    if (d.x == null || isNaN(d.x)) {
      if (dims === 3) {
        const yy = 1 - (2 * (i + 0.5)) / n;
        const rad = Math.sqrt(1 - yy * yy) * 10 * Math.cbrt(n);
        d.x = Math.cos(golden * i) * rad;
        d.y = yy * 10 * Math.cbrt(n);
        d.z = Math.sin(golden * i) * rad;
      } else {
        const rad = 10 * Math.sqrt(i + 0.5);
        d.x = rad * Math.cos(golden * i);
        d.y = rad * Math.sin(golden * i);
        d.z = 0;
      }
    }
    d.vx = d.vx || 0;
    d.vy = d.vy || 0;
    d.vz = d.vz || 0;
  });
  const degree = new Array(n).fill(0);
  for (const l of links) {
    degree[l.s]++;
    degree[l.t]++;
  }
  const maxW = links.reduce((m, l) => Math.max(m, l.w || 1), 0) || 1;
  const prepared = links
    .filter((l) => l.s !== l.t)
    .map((l) => ({
      s: l.s,
      t: l.t,
      strength: (1 / Math.min(degree[l.s], degree[l.t])) * (0.6 + 0.4 * ((l.w || 1) / maxW)),
      bias: degree[l.s] / (degree[l.s] + degree[l.t]),
    }));
  return {
    nodes,
    links: prepared,
    dims,
    alpha: 1,
    alphaMin: 0.001,
    alphaDecay: 1 - Math.pow(0.001, 1 / 300),
    alphaTarget: 0,
    distance: opts.distance || 30,
    charge: opts.charge || -30,
    gravity: opts.gravity == null ? 0.04 : opts.gravity,
    groupPull: opts.groupPull || 0,
    seed: 1,
  };
}

function jiggle(sim) {
  sim.seed = (sim.seed * 1664525 + 1013904223) % 4294967296;
  return (sim.seed / 4294967296 - 0.5) * 1e-6;
}

// Barnes-Hut tree over the nodes (quadtree in 2D, octree in 3D).
function buildTree(sim) {
  const nodes = sim.nodes;
  const dims = sim.dims;
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (const d of nodes) {
    if (d.x < x0) x0 = d.x;
    if (d.x > x1) x1 = d.x;
    if (d.y < y0) y0 = d.y;
    if (d.y > y1) y1 = d.y;
    if (dims === 3) {
      if (d.z < z0) z0 = d.z;
      if (d.z > z1) z1 = d.z;
    }
  }
  if (dims !== 3) {
    z0 = 0;
    z1 = 0;
  }
  const size = Math.max(x1 - x0, y1 - y0, z1 - z0, 1) * 1.0001;
  const root = { x: x0, y: y0, z: z0, size, kids: null, body: null, mass: 0, cx: 0, cy: 0, cz: 0, strength: 0 };
  const childOf = (cell, d) => {
    const h = cell.size / 2;
    const ix = d.x >= cell.x + h ? 1 : 0;
    const iy = d.y >= cell.y + h ? 1 : 0;
    const iz = dims === 3 && d.z >= cell.z + h ? 1 : 0;
    const idx = ix + 2 * iy + 4 * iz;
    if (!cell.kids[idx]) {
      cell.kids[idx] = { x: cell.x + ix * h, y: cell.y + iy * h, z: cell.z + iz * h, size: h, kids: null, body: null, mass: 0, cx: 0, cy: 0, cz: 0, strength: 0 };
    }
    return cell.kids[idx];
  };
  const insert = (cell, d, depth) => {
    if (!cell.kids && !cell.body) {
      cell.body = [d];
      return;
    }
    if (!cell.kids && cell.body) {
      // Coincident points (or too deep): keep them together in one leaf.
      if (depth > 40 || (cell.body[0].x === d.x && cell.body[0].y === d.y && cell.body[0].z === d.z)) {
        cell.body.push(d);
        return;
      }
      const old = cell.body;
      cell.body = null;
      cell.kids = new Array(dims === 3 ? 8 : 4);
      for (const o of old) insert(childOf(cell, o), o, depth + 1);
    }
    insert(childOf(cell, d), d, depth + 1);
  };
  for (const d of nodes) insert(root, d, 0);
  const accumulate = (cell) => {
    let strength = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    if (cell.body) {
      for (const d of cell.body) {
        strength += d.charge;
        cx += d.charge * d.x;
        cy += d.charge * d.y;
        cz += d.charge * d.z;
      }
    } else {
      for (const k of cell.kids) {
        if (!k) continue;
        accumulate(k);
        strength += k.strength;
        cx += k.strength * k.cx;
        cy += k.strength * k.cy;
        cz += k.strength * k.cz;
      }
    }
    cell.strength = strength;
    cell.cx = strength ? cx / strength : 0;
    cell.cy = strength ? cy / strength : 0;
    cell.cz = strength ? cz / strength : 0;
  };
  accumulate(root);
  return root;
}

function applyCharge(sim, alpha) {
  const theta2 = 0.81;
  const dims = sim.dims;
  for (const d of sim.nodes) d.charge = sim.charge * (1 + (d.r || 4) / 8);
  const root = buildTree(sim);
  const distMin2 = 1;
  for (const d of sim.nodes) {
    const stack = [root];
    while (stack.length) {
      const cell = stack.pop();
      if (!cell.strength) continue;
      let dx = cell.cx - d.x;
      let dy = cell.cy - d.y;
      let dz = dims === 3 ? cell.cz - d.z : 0;
      let l2 = dx * dx + dy * dy + dz * dz;
      if (cell.kids && (cell.size * cell.size) / theta2 >= l2) {
        for (const k of cell.kids) if (k) stack.push(k);
        continue;
      }
      if (cell.body) {
        for (const o of cell.body) {
          if (o === d) continue;
          dx = o.x - d.x;
          dy = o.y - d.y;
          dz = dims === 3 ? o.z - d.z : 0;
          if (dx === 0) dx = jiggle(sim);
          if (dy === 0) dy = jiggle(sim);
          l2 = dx * dx + dy * dy + dz * dz;
          if (l2 < distMin2) l2 = Math.sqrt(distMin2 * l2);
          const w = (o.charge * alpha) / l2;
          d.vx += dx * w;
          d.vy += dy * w;
          if (dims === 3) d.vz += dz * w;
        }
        continue;
      }
      if (dx === 0) dx = jiggle(sim);
      if (dy === 0) dy = jiggle(sim);
      if (l2 < distMin2) l2 = Math.sqrt(distMin2 * l2);
      const w = (cell.strength * alpha) / l2;
      d.vx += dx * w;
      d.vy += dy * w;
      if (dims === 3) d.vz += dz * w;
    }
  }
}

function applyLinks(sim, alpha) {
  const nodes = sim.nodes;
  for (const l of sim.links) {
    const a = nodes[l.s];
    const b = nodes[l.t];
    let dx = b.x + b.vx - a.x - a.vx || jiggle(sim);
    let dy = b.y + b.vy - a.y - a.vy || jiggle(sim);
    let dz = sim.dims === 3 ? b.z + b.vz - a.z - a.vz : 0;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const target = sim.distance + (a.r || 0) + (b.r || 0);
    const f = ((len - target) / len) * alpha * l.strength;
    dx *= f;
    dy *= f;
    dz *= f;
    b.vx -= dx * l.bias;
    b.vy -= dy * l.bias;
    b.vz -= dz * l.bias;
    a.vx += dx * (1 - l.bias);
    a.vy += dy * (1 - l.bias);
    a.vz += dz * (1 - l.bias);
  }
}

function applyCollide(sim) {
  const nodes = sim.nodes;
  const dims = sim.dims;
  let maxR = 0;
  for (const d of nodes) maxR = Math.max(maxR, d.r || 0);
  const cell = Math.max(maxR * 2 + 4, 1);
  const grid = new Map();
  const keyOf = (x, y, z) => x + ',' + y + ',' + z;
  nodes.forEach((d, i) => {
    const k = keyOf(Math.floor(d.x / cell), Math.floor(d.y / cell), dims === 3 ? Math.floor(d.z / cell) : 0);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  });
  nodes.forEach((d, i) => {
    const gx = Math.floor(d.x / cell);
    const gy = Math.floor(d.y / cell);
    const gz = dims === 3 ? Math.floor(d.z / cell) : 0;
    for (let ax = -1; ax <= 1; ax++)
      for (let ay = -1; ay <= 1; ay++)
        for (let az = dims === 3 ? -1 : 0; az <= (dims === 3 ? 1 : 0); az++) {
          const list = grid.get(keyOf(gx + ax, gy + ay, gz + az));
          if (!list) continue;
          for (const j of list) {
            if (j <= i) continue;
            const o = nodes[j];
            const min = (d.r || 0) + (o.r || 0) + 2;
            let dx = d.x + d.vx - o.x - o.vx;
            let dy = d.y + d.vy - o.y - o.vy;
            let dz = dims === 3 ? d.z + d.vz - o.z - o.vz : 0;
            let l2 = dx * dx + dy * dy + dz * dz;
            if (l2 >= min * min) continue;
            if (l2 === 0) {
              dx = jiggle(sim);
              dy = jiggle(sim);
              l2 = dx * dx + dy * dy;
            }
            const l = Math.sqrt(l2);
            const push = ((min - l) / l) * 0.5;
            d.vx += dx * push;
            d.vy += dy * push;
            d.vz += dz * push;
            o.vx -= dx * push;
            o.vy -= dy * push;
            o.vz -= dz * push;
          }
        }
  });
}

/** Advances the layout one step. Returns false once it has settled. */
export function tickSim(sim) {
  if (sim.alpha < sim.alphaMin && sim.alphaTarget < sim.alphaMin) return false;
  sim.alpha += (sim.alphaTarget - sim.alpha) * sim.alphaDecay;
  const alpha = sim.alpha;
  const nodes = sim.nodes;
  applyLinks(sim, alpha);
  applyCharge(sim, alpha);
  // Gravity towards the centre (or towards each group's centre).
  let mx = 0;
  let my = 0;
  let mz = 0;
  for (const d of nodes) {
    mx += d.x;
    my += d.y;
    mz += d.z;
  }
  mx /= nodes.length || 1;
  my /= nodes.length || 1;
  mz /= nodes.length || 1;
  const centers = {};
  if (sim.groupPull) {
    for (const d of nodes) {
      const c = centers[d.group] || (centers[d.group] = { x: 0, y: 0, z: 0, n: 0 });
      c.x += d.x;
      c.y += d.y;
      c.z += d.z;
      c.n++;
    }
  }
  for (const d of nodes) {
    d.vx += (mx * 0.98 - d.x) * sim.gravity * alpha;
    d.vy += (my * 0.98 - d.y) * sim.gravity * alpha;
    if (sim.dims === 3) d.vz += (mz * 0.98 - d.z) * sim.gravity * alpha;
    if (sim.groupPull) {
      const c = centers[d.group];
      d.vx += (c.x / c.n - d.x) * sim.groupPull * alpha;
      d.vy += (c.y / c.n - d.y) * sim.groupPull * alpha;
      if (sim.dims === 3) d.vz += (c.z / c.n - d.z) * sim.groupPull * alpha;
    }
  }
  applyCollide(sim);
  for (const d of nodes) {
    if (d.fx != null) {
      d.x = d.fx;
      d.y = d.fy;
      d.vx = 0;
      d.vy = 0;
      continue;
    }
    d.vx *= 0.6;
    d.vy *= 0.6;
    d.vz *= 0.6;
    d.x += d.vx;
    d.y += d.vy;
    if (sim.dims === 3) d.z += d.vz;
  }
  return true;
}

export function runSim(sim, maxTicks) {
  let ticks = 0;
  while (ticks < (maxTicks || 300) && tickSim(sim)) ticks++;
  return ticks;
}
