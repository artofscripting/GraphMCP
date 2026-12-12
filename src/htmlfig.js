// The interactive page for 2D figures (networks, trees, maps, heatmaps,
// timelines, gauges...): hover for details (and highlight what belongs
// together), click legend entries to hide groups, scroll to zoom and drag to
// pan where it helps, drag network nodes (the layout settles around them),
// data tables, PNG download and the theme switch. Self-contained: nothing
// loads from the network.

import { assetText } from './runtime.js';
import { BROWSER_FONT } from './theme.js';
import { reportHeightScript, setupTheme, themeButton, themeCss, themeHeadScript } from './pagetheme.js';

const strip = (name) => assetText(name).replace(/^export\s+/gm, '');
const rendererSource = strip('render2d.js');
const forceSource = strip('force.js');

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const LINE_SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, 'g');
function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(LINE_SEPARATORS, (ch) => `\\u${ch.charCodeAt(0).toString(16)}`);
}
function scriptSafe(source) {
  return source.replace(/<\/script/gi, '<\\/script');
}

// Runs in the browser after the renderer and force functions are defined.
function bootFigure(FIGS, FONT, MODE, setupTheme) {
  var FIG = FIGS.light;
  var canvas = document.getElementById('chart');
  var wrap = canvas.parentElement;
  var tip = document.getElementById('tip');
  var probe = document.createElement('canvas').getContext('2d');
  var state = { font: FONT, hidden: {}, focus: null, guide: null, view: { k: 1, x: 0, y: 0 }, pos: {} };
  var result = null;
  var frame = 0;
  var scale = 1;

  function render() {
    frame = 0;
    var w = wrap.clientWidth;
    var h = wrap.clientHeight;
    var dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    scale = w / FIG.width;
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    state.scale = scale;
    result = drawFigure(ctx, FIG, state);
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(wrap);
  else window.addEventListener('resize', schedule);
  setupTheme(MODE, function (name) {
    FIG = FIGS[name];
    result = null;
    schedule();
  });

  function local(e) {
    var r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale, px: e.clientX - r.left, py: e.clientY - r.top };
  }

  // Labels arrive from callers, so the tooltip is built with textContent.
  function showTip(info, px, py) {
    tip.textContent = '';
    var title = document.createElement('div');
    title.className = 'tip-title';
    title.textContent = info.title || '';
    tip.appendChild(title);
    (info.rows || []).forEach(function (row) {
      var line = document.createElement('div');
      line.className = 'tip-row';
      var key = document.createElement('span');
      key.className = 'tip-key';
      key.style.background = row.color;
      var value = document.createElement('strong');
      value.textContent = row.value;
      var label = document.createElement('span');
      label.textContent = row.label;
      line.appendChild(key);
      line.appendChild(value);
      line.appendChild(label);
      tip.appendChild(line);
    });
    tip.hidden = false;
    var x = px + 14;
    var y = py - tip.offsetHeight - 10;
    if (x + tip.offsetWidth > wrap.clientWidth - 4) x = px - tip.offsetWidth - 14;
    if (y < 4) y = py + 16;
    tip.style.left = Math.max(4, x) + 'px';
    tip.style.top = y + 'px';
  }
  function clearHover() {
    tip.hidden = true;
    if (state.focus !== null || state.guide) {
      state.focus = null;
      state.guide = null;
      schedule();
    }
  }

  // ---- force layout while dragging --------------------------------------------
  var sim = null;
  var simIndex = {};
  var running = false;
  function ensureSim() {
    if (sim || !FIG.sim) return sim;
    var nodes = [];
    FIG.items.forEach(function (it) {
      if (it.t !== 'node') return;
      simIndex[it.id] = nodes.length;
      var p = state.pos[it.id] || [it.x, it.y];
      nodes.push({ id: it.id, x: p[0], y: p[1], r: it.r, group: it.key });
    });
    var links = [];
    FIG.items.forEach(function (it) {
      if (it.t === 'edge' && simIndex[it.a] != null && simIndex[it.b] != null) links.push({ s: simIndex[it.a], t: simIndex[it.b], w: it.lw || 1 });
    });
    sim = createSim(nodes, links, { dims: 2, distance: FIG.sim.distance, charge: FIG.sim.charge, gravity: FIG.sim.gravity, groupPull: FIG.sim.groupPull });
    sim.alpha = 0;
    return sim;
  }
  function step() {
    if (!sim) return;
    var moving = tickSim(sim);
    sim.nodes.forEach(function (n) {
      state.pos[n.id] = [n.x, n.y];
    });
    render();
    if (moving || sim.alphaTarget > 0) requestAnimationFrame(step);
    else running = false;
  }
  function reheat(target) {
    if (!sim) return;
    sim.alphaTarget = target;
    if (sim.alpha < 0.3) sim.alpha = 0.3;
    if (!running) {
      running = true;
      requestAnimationFrame(step);
    }
  }

  // ---- pointer ---------------------------------------------------------------------
  var drag = null;
  canvas.addEventListener('pointerdown', function (e) {
    var p = local(e);
    var hit = result ? hitFigure(FIG, result, p.x, p.y, state, probe) : null;
    if (hit && hit.it.t === 'node' && FIG.drag) {
      ensureSim();
      drag = { node: hit.it, moved: false, x: p.x, y: p.y };
    } else if (FIG.zoom) {
      drag = { pan: true, x: p.x, y: p.y, vx: state.view.x, vy: state.view.y, moved: false };
    } else drag = { x: p.x, y: p.y, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', function (e) {
    var p = local(e);
    if (drag) {
      if (Math.abs(p.x - drag.x) + Math.abs(p.y - drag.y) > 3 / scale) drag.moved = true;
      if (drag.moved && drag.node) {
        var gx = (p.x - state.view.x) / state.view.k;
        var gy = (p.y - state.view.y) / state.view.k;
        state.pos[drag.node.id] = [gx, gy];
        if (sim) {
          var n = sim.nodes[simIndex[drag.node.id]];
          n.fx = gx;
          n.fy = gy;
          reheat(0.3);
        } else schedule();
        tip.hidden = true;
        return;
      }
      if (drag.moved && drag.pan) {
        state.view.x = drag.vx + (p.x - drag.x);
        state.view.y = drag.vy + (p.y - drag.y);
        canvas.style.cursor = 'grabbing';
        tip.hidden = true;
        schedule();
        return;
      }
    }
    if (!result) return;
    var key = legendKeyAt(result, p.x, p.y);
    if (key !== null) {
      canvas.style.cursor = 'pointer';
      clearHover();
      return;
    }
    var hit = hitFigure(FIG, result, p.x, p.y, state, probe);
    canvas.style.cursor = hit && hit.it.t === 'node' && FIG.drag ? 'grab' : FIG.zoom ? 'move' : 'default';
    var focus = hit && hit.it.fk != null ? hit.it.fk : null;
    var guide = hit && hit.it.guide ? hit.it.guide : null;
    if (focus !== state.focus || guide !== state.guide) {
      state.focus = focus;
      state.guide = guide;
      schedule();
    }
    if (hit && hit.it.tip) showTip(hit.it.tip, p.px, p.py);
    else tip.hidden = true;
  });
  canvas.addEventListener('pointerup', function (e) {
    var p = local(e);
    if (drag && !drag.moved && result) {
      var key = legendKeyAt(result, p.x, p.y);
      if (key !== null) {
        state.hidden[key] = !state.hidden[key];
        schedule();
      }
    }
    if (drag && drag.node && sim) {
      // The dragged node stays where it was put; the rest settles.
      reheat(0);
    }
    drag = null;
    canvas.style.cursor = 'default';
  });
  canvas.addEventListener('pointerleave', function () {
    if (!drag) clearHover();
  });
  if (FIG.zoom) {
    canvas.addEventListener(
      'wheel',
      function (e) {
        e.preventDefault();
        var p = local(e);
        var k0 = state.view.k;
        var k1 = Math.max(1, Math.min(24, k0 * Math.exp(-e.deltaY * 0.0015)));
        state.view.x = p.x - ((p.x - state.view.x) * k1) / k0;
        state.view.y = p.y - ((p.y - state.view.y) * k1) / k0;
        state.view.k = k1;
        if (k1 === 1) {
          state.view.x = 0;
          state.view.y = 0;
        }
        tip.hidden = true;
        schedule();
      },
      { passive: false }
    );
  }
  function reset() {
    state.view = { k: 1, x: 0, y: 0 };
    schedule();
  }
  canvas.addEventListener('dblclick', reset);
  var resetButton = document.getElementById('reset');
  if (FIG.zoom || FIG.drag) {
    resetButton.hidden = false;
    resetButton.addEventListener('click', function () {
      reset();
      if (FIG.drag) {
        state.pos = {};
        sim = null;
        simIndex = {};
      }
      schedule();
    });
  }
  canvas.addEventListener('keydown', function (e) {
    if (!FIG.zoom) return;
    var step = 40 / scale;
    if (e.key === '+' || e.key === '=') state.view.k = Math.min(24, state.view.k * 1.25);
    else if (e.key === '-') state.view.k = Math.max(1, state.view.k / 1.25);
    else if (e.key === 'ArrowLeft') state.view.x += step;
    else if (e.key === 'ArrowRight') state.view.x -= step;
    else if (e.key === 'ArrowUp') state.view.y += step;
    else if (e.key === 'ArrowDown') state.view.y -= step;
    else if (e.key === '0') state.view = { k: 1, x: 0, y: 0 };
    else return;
    e.preventDefault();
    schedule();
  });

  document.getElementById('download').addEventListener('click', function () {
    var link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = (document.title || 'chart') + '.png';
    link.click();
  });

  // ---- data tables ---------------------------------------------------------------------
  var tableWrap = document.getElementById('table');
  (FIG.tables || []).forEach(function (t) {
    if (t.caption && FIG.tables.length > 1) {
      var h = document.createElement('h2');
      h.textContent = t.caption;
      tableWrap.appendChild(h);
    }
    var table = document.createElement('table');
    var headRow = table.createTHead().insertRow();
    t.header.forEach(function (text) {
      var th = document.createElement('th');
      th.scope = 'col';
      th.textContent = text;
      headRow.appendChild(th);
    });
    var body = table.createTBody();
    t.rows.forEach(function (cells) {
      var tr = body.insertRow();
      cells.forEach(function (text, i) {
        var cell = document.createElement(i === 0 ? 'th' : 'td');
        if (i === 0) cell.scope = 'row';
        cell.textContent = text;
        tr.appendChild(cell);
      });
    });
    tableWrap.appendChild(table);
  });
  var toggle = document.getElementById('toggle');
  if (!(FIG.tables || []).length) toggle.hidden = true;
  toggle.addEventListener('click', function () {
    tableWrap.hidden = !tableWrap.hidden;
    toggle.setAttribute('aria-expanded', String(!tableWrap.hidden));
    toggle.textContent = tableWrap.hidden ? 'Show data table' : 'Hide data table';
  });
}

/** The shared page shell for figures and (via html3d.js-style pages) others. */
export function renderHtmlFig(figs, { width, height, title, mode, embed }) {
  const pageTitle = title || 'Chart';
  const fig = figs.light;
  const hint = fig.hint || (fig.zoom ? 'Scroll to zoom · drag to pan' : 'Hover for details');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(pageTitle)}</title>
${themeHeadScript(mode)}
<style>
  ${themeCss()}
  * { box-sizing: border-box; }
  body { margin: 0; padding: ${embed ? 0 : 24}px; background: ${embed ? 'var(--surface)' : 'var(--page)'}; color: var(--text); font: 14px/1.45 ${BROWSER_FONT}; }
  .card { max-width: ${width}px; margin: 0 auto; background: var(--surface); ${embed ? '' : 'border: 1px solid var(--border); border-radius: 12px;'} overflow: hidden; }
  .plot { position: relative; width: 100%; aspect-ratio: ${width} / ${height}; }
  .plot canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }
  .plot canvas:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  #tip { position: absolute; pointer-events: none; background: var(--tip-bg); color: var(--tip-text); border: 1px solid var(--tip-border); border-radius: 6px; padding: 8px 10px; font-size: 12px; white-space: nowrap; z-index: 1; max-width: 360px; }
  .tip-title { font-weight: 600; margin-bottom: 4px; white-space: normal; }
  .tip-row { display: flex; align-items: center; gap: 6px; }
  .tip-key { display: inline-block; width: 8px; height: 8px; border-radius: 50%; flex: none; }
  .tip-row span:last-child { opacity: 0.8; }
  .actions { display: flex; align-items: center; gap: 4px; padding: 6px 10px; border-top: 1px solid var(--hairline); }
  .hint { margin-left: auto; font-size: 12px; color: var(--text-secondary); padding-right: 4px; }
  button { font: inherit; font-size: 13px; color: var(--text-secondary); background: none; border: 0; border-radius: 6px; padding: 6px 10px; cursor: pointer; }
  button:hover { color: var(--text); background: var(--page); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  #table { border-top: 1px solid var(--hairline); overflow-x: auto; max-height: 520px; overflow-y: auto; }
  #table h2 { font-size: 13px; font-weight: 600; margin: 12px 14px 4px; color: var(--text-secondary); }
  table { border-collapse: collapse; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums; }
  th, td { padding: 7px 14px; text-align: right; border-bottom: 1px solid var(--hairline); white-space: nowrap; }
  th:first-child, td:first-child { text-align: left; }
  thead th { color: var(--text-secondary); font-weight: 500; position: sticky; top: 0; background: var(--surface); }
  tbody th { font-weight: 400; }
  @media (max-width: 520px) { body { padding: ${embed ? 0 : 8}px; } .hint { display: none; } }
</style>
</head>
<body>
<main class="card">
  <div class="plot">
    <canvas id="chart" tabindex="0" role="img" aria-label="${escapeHtml(pageTitle)}. The data is available as a table below."></canvas>
    <div id="tip" hidden></div>
  </div>
  <div class="actions">
    <button type="button" id="toggle" aria-expanded="false" aria-controls="table">Show data table</button>
    <button type="button" id="reset" hidden>Reset view</button>
    <button type="button" id="download">Download PNG</button>
    ${themeButton}
    <span class="hint">${escapeHtml(hint)}</span>
  </div>
  <div id="table" hidden></div>
</main>
<script>
${scriptSafe(rendererSource)}
${scriptSafe(forceSource)}
(${scriptSafe(bootFigure.toString())})(${jsonForScript(figs)}, ${jsonForScript(BROWSER_FONT)}, ${jsonForScript(mode)}, ${scriptSafe(setupTheme.toString())});
</script>
${embed ? reportHeightScript : ''}
</body>
</html>
`;
}
