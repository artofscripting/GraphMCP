// The interactive page for 3D charts: drag (or use the arrow keys) to turn
// the chart, hover for values, click legend entries to hide series, and a
// data table. Fully self-contained: the renderer is inlined, nothing loads
// from the network.

import { assetText } from './runtime.js';
import { BROWSER_FONT } from './theme.js';
import { embedCss, reportHeightScript, setupTheme, themeButton, themeCss, themeHeadScript } from './pagetheme.js';

const rendererSource = assetText('render3d.js').replace(/^export\s+/gm, '');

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

// Runs in the browser after the renderer's functions are defined.
function boot3d(MODELS, FONT, MODE, setupTheme) {
  var MODEL = MODELS.light;
  var canvas = document.getElementById('chart');
  var wrap = canvas.parentElement;
  var tip = document.getElementById('tip');
  var start = { yaw: MODEL.view.yaw, pitch: MODEL.view.pitch };
  // Globes tilt both ways; other charts stay viewed from above.
  var PMIN = MODEL.view.pitchMin != null ? MODEL.view.pitchMin : 5;
  var PMAX = MODEL.view.pitchMax != null ? MODEL.view.pitchMax : 85;
  var state = { yaw: start.yaw, pitch: start.pitch, hidden: {}, font: FONT };
  var result = null;
  var frame = 0;

  function render() {
    frame = 0;
    var w = wrap.clientWidth;
    var h = wrap.clientHeight;
    var dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    result = drawScene(ctx, MODEL, { width: w, height: h, font: FONT, yaw: state.yaw, pitch: state.pitch, hidden: state.hidden });
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }
  if (window.ResizeObserver) new ResizeObserver(schedule).observe(wrap);
  else window.addEventListener('resize', schedule);
  // The view angle and hidden series carry over when the theme changes.
  setupTheme(MODE, function (name) {
    MODEL = MODELS[name];
    schedule();
  });

  function local(e) {
    var r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  // Labels arrive from callers, so the tooltip is built with textContent.
  function showTip(found) {
    tip.textContent = '';
    var title = document.createElement('div');
    title.className = 'tip-title';
    title.textContent = found.info.title || '';
    tip.appendChild(title);
    found.info.rows.forEach(function (row) {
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
    var x = found.anchor.u + 14;
    var y = found.anchor.v - tip.offsetHeight - 10;
    if (x + tip.offsetWidth > wrap.clientWidth - 4) x = found.anchor.u - tip.offsetWidth - 14;
    if (y < 4) y = found.anchor.v + 14;
    tip.style.left = Math.max(4, x) + 'px';
    tip.style.top = y + 'px';
  }

  var drag = null;
  canvas.addEventListener('pointerdown', function (e) {
    var p = local(e);
    drag = { x: p.x, y: p.y, yaw: state.yaw, pitch: state.pitch, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', function (e) {
    var p = local(e);
    if (drag) {
      var dx = p.x - drag.x;
      var dy = p.y - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved) {
        state.yaw = drag.yaw + dx * 0.4;
        state.pitch = Math.max(PMIN, Math.min(PMAX, drag.pitch + dy * 0.3));
        tip.hidden = true;
        canvas.style.cursor = 'grabbing';
        schedule();
        return;
      }
    }
    if (!result) return;
    var legend = legendAt(result, p.x, p.y);
    var found = legend === null ? hitTest(result, p.x, p.y) : null;
    canvas.style.cursor = legend !== null ? 'pointer' : 'grab';
    if (found) showTip(found);
    else tip.hidden = true;
  });
  canvas.addEventListener('pointerup', function (e) {
    var p = local(e);
    if (drag && !drag.moved && result) {
      var index = legendAt(result, p.x, p.y);
      if (index !== null) {
        state.hidden[index] = !state.hidden[index];
        schedule();
      }
    }
    drag = null;
    canvas.style.cursor = 'grab';
  });
  canvas.addEventListener('pointerleave', function () {
    if (!drag) tip.hidden = true;
  });
  function reset() {
    state.yaw = start.yaw;
    state.pitch = start.pitch;
    schedule();
  }
  canvas.addEventListener('dblclick', reset);
  document.getElementById('reset').addEventListener('click', reset);
  canvas.addEventListener('keydown', function (e) {
    var step = e.shiftKey ? 15 : 5;
    if (e.key === 'ArrowLeft') state.yaw -= step;
    else if (e.key === 'ArrowRight') state.yaw += step;
    else if (e.key === 'ArrowUp') state.pitch = Math.min(PMAX, state.pitch + step);
    else if (e.key === 'ArrowDown') state.pitch = Math.max(PMIN, state.pitch - step);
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

  var table = document.createElement('table');
  var headRow = table.createTHead().insertRow();
  MODEL.table.header.forEach(function (text) {
    var th = document.createElement('th');
    th.scope = 'col';
    th.textContent = text;
    headRow.appendChild(th);
  });
  var body = table.createTBody();
  MODEL.table.rows.forEach(function (cells) {
    var tr = body.insertRow();
    cells.forEach(function (text, i) {
      var cell = document.createElement(i === 0 ? 'th' : 'td');
      if (i === 0) cell.scope = 'row';
      cell.textContent = text;
      tr.appendChild(cell);
    });
  });
  var tableWrap = document.getElementById('table');
  tableWrap.appendChild(table);
  var toggle = document.getElementById('toggle');
  toggle.addEventListener('click', function () {
    tableWrap.hidden = !tableWrap.hidden;
    toggle.setAttribute('aria-expanded', String(!tableWrap.hidden));
    toggle.textContent = tableWrap.hidden ? 'Show data table' : 'Hide data table';
  });
}

/**
 * @param {object} model scene model from charts3d.js
 * @param {{width: number, height: number, title?: string, theme: object}} out
 */
export function renderHtml3d(models, { width, height, title, mode, embed }) {
  const pageTitle = title || 'Chart';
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
  body { margin: 0; padding: 24px; background: var(--page); color: var(--text); font: 14px/1.45 ${BROWSER_FONT}; }
  .card { max-width: ${width}px; margin: 0 auto; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  .plot { position: relative; width: 100%; aspect-ratio: ${width} / ${height}; min-height: 260px; }
  .plot canvas { position: absolute; inset: 0; width: 100%; height: 100%; cursor: grab; touch-action: none; }
  .plot canvas:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  #tip { position: absolute; pointer-events: none; background: var(--tip-bg); color: var(--tip-text); border: 1px solid var(--tip-border); border-radius: 6px; padding: 8px 10px; font-size: 12px; white-space: nowrap; z-index: 1; }
  .tip-title { font-weight: 600; margin-bottom: 4px; }
  .tip-row { display: flex; align-items: center; gap: 6px; }
  .tip-key { display: inline-block; width: 8px; height: 8px; border-radius: 50%; }
  .tip-row span:last-child { opacity: 0.8; }
  .actions { display: flex; align-items: center; gap: 4px; padding: 6px 10px; border-top: 1px solid var(--hairline); }
  .hint { margin-left: auto; font-size: 12px; color: var(--text-secondary); padding-right: 4px; }
  button { font: inherit; font-size: 13px; color: var(--text-secondary); background: none; border: 0; border-radius: 6px; padding: 6px 10px; cursor: pointer; }
  button:hover { color: var(--text); background: var(--page); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  #table { border-top: 1px solid var(--hairline); overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums; }
  th, td { padding: 7px 14px; text-align: right; border-bottom: 1px solid var(--hairline); white-space: nowrap; }
  th:first-child, td:first-child { text-align: left; }
  thead th { color: var(--text-secondary); font-weight: 500; }
  tbody th { font-weight: 400; }
  tbody tr:last-child th, tbody tr:last-child td { border-bottom: 0; }
  @media (max-width: 520px) { body { padding: 8px; } .hint { display: none; } }
${embed ? embedCss : ''}
</style>
</head>
<body>
<main class="card">
  <div class="plot">
    <canvas id="chart" tabindex="0" role="img" aria-label="${escapeHtml(pageTitle)}, a 3D chart. Drag or use the arrow keys to turn it. The data is available as a table below."></canvas>
    <div id="tip" hidden></div>
  </div>
  <div class="actions">
    <button type="button" id="toggle" aria-expanded="false" aria-controls="table">Show data table</button>
    <button type="button" id="reset">Reset view</button>
    <button type="button" id="download">Download PNG</button>
    ${themeButton}
    <span class="hint">Drag to rotate</span>
  </div>
  <div id="table" hidden></div>
</main>
<script>
${scriptSafe(rendererSource)}
(${scriptSafe(boot3d.toString())})(${jsonForScript(models)}, ${jsonForScript(BROWSER_FONT)}, ${jsonForScript(mode)}, ${scriptSafe(setupTheme.toString())});
</script>
${embed ? reportHeightScript : ''}
</body>
</html>
`;
}
