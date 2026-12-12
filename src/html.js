// Builds the interactive chart page: one self-contained HTML document with
// hover tooltips, a legend that toggles series, a data-table view and a PNG
// download. Chart.js comes from a CDN, or is embedded when `standalone` is set.

import { createHash } from 'node:crypto';
import { assetBytes, assetText } from './runtime.js';
import { hydrateChart } from './hydrate.js';
import { installDateAdapter } from './time.js';
import { embedCss, reportHeightScript, setupTheme, themeButton, themeCss, themeHeadScript } from './pagetheme.js';
import { THEMES, BROWSER_FONT } from './theme.js';

const chartVersion = JSON.parse(assetText('chart.js/package.json')).version;
const chartBytes = assetBytes('chart.umd.min.js');
// The embedded copy drops its source-map comment: the map is not served
// alongside a standalone page, so DevTools would only report a failed fetch.
const chartSource = chartBytes.toString('utf8').replace(/\/\/# sourceMappingURL=\S+\s*$/, '');

export const CHART_JS_VERSION = chartVersion;
const CDN_URL = `https://cdn.jsdelivr.net/npm/chart.js@${chartVersion}/dist/chart.umd.min.js`;
// The CDN serves the same bytes as the installed package, so the page can pin
// them: a tampered or swapped file will not run.
const CDN_INTEGRITY = 'sha384-' + createHash('sha384').update(chartBytes).digest('base64');

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// JSON that is safe inside a <script> element: no "</script>" or "<!--" can
// appear, whatever the labels contain. The two Unicode line separators are
// escaped as well, since older JavaScript parsers end a line on them. They are
// built from char codes so this file stays plain ASCII.
const LINE_SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, 'g');

function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(LINE_SEPARATORS, (ch) => `\\u${ch.charCodeAt(0).toString(16)}`);
}

function scriptSafe(source) {
  return source.replace(/<\/script/gi, '<\\/script');
}

// Runs in the browser. Kept as a real function so it is syntax-checked with
// the rest of the code, then inlined by toString().
function bootChart(JOBS, THEMES, FONT, hydrate, installDates, MODE, setupTheme) {
  var message = document.getElementById('message');
  if (!window.Chart) {
    message.textContent = 'Chart.js could not be loaded, so the chart cannot be drawn. Check the network connection, or regenerate this chart with standalone: true.';
    message.hidden = false;
    return;
  }
  installDates(window.Chart._adapters);
  var CONFIG = JOBS.light.config;
  var META = JOBS.light.meta;
  var dates = META.timeAxis ? new window.Chart._adapters._date(META.timeAxis.adapter) : null;
  var when = function (t) { return dates && typeof t === 'number' ? dates.format(t, META.timeAxis.tableFormat) : String(t); };
  var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var canvas = document.getElementById('chart');
  var chart = null;
  var helpers = null;

  // (Re)builds the chart in a theme, keeping series the reader has hidden.
  function build(name, first) {
    var keep = null;
    if (chart) {
      keep = {
        sets: chart.data.datasets.map(function (_, i) { return chart.isDatasetVisible(i); }),
        items: (chart.data.labels || []).map(function (_, i) { return chart.getDataVisibility(i); }),
      };
      chart.destroy();
    }
    var config = JSON.parse(JSON.stringify(JOBS[name].config));
    config.options = config.options || {};
    config.options.responsive = true;
    config.options.maintainAspectRatio = false;
    config.options.animation = first && !still ? { duration: 350 } : false;
    helpers = hydrate(window.Chart, config, JOBS[name].meta, THEMES[name], { interactive: true, font: FONT });
    chart = new window.Chart(canvas, config);
    if (keep) {
      keep.sets.forEach(function (visible, i) { if (!visible) chart.setDatasetVisibility(i, false); });
      keep.items.forEach(function (visible, i) { if (!visible) chart.toggleDataVisibility(i); });
      chart.update('none');
    }
  }
  setupTheme(MODE, build);

  document.getElementById('download').addEventListener('click', function () {
    var link = document.createElement('a');
    link.href = chart.toBase64Image('image/png', 1);
    link.download = (document.title || 'chart') + '.png';
    link.click();
  });

  // The table is the same data without the chart: reachable by keyboard and
  // screen reader, and it never depends on hovering.
  var data = CONFIG.data || {};
  var datasets = data.datasets || [];
  var labels = data.labels || [];
  var header = [];
  var rows = [];
  var isPoint = function (p) { return p !== null && typeof p === 'object'; };
  var show = function (v) { return typeof v === 'number' ? helpers.formatValue(v) : v === null || v === undefined ? '' : String(v); };
  var plain = function (v) { return typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 4 }) : v === null || v === undefined ? '' : String(v); };

  var pointData = datasets.some(function (ds) { return (ds.data || []).some(isPoint); });
  if (pointData && META.timeAxis) {
    // One row per moment, one column per series; blank where a series has
    // no sample at that time.
    var byTime = new Map();
    datasets.forEach(function (ds, di) {
      (ds.data || []).forEach(function (p) {
        if (!isPoint(p)) return;
        if (!byTime.has(p.x)) byTime.set(p.x, []);
        byTime.get(p.x)[di] = p.y;
      });
    });
    header = ['Time'].concat(datasets.map(function (ds, i) { return ds.label || 'Series ' + (i + 1); }));
    Array.from(byTime.keys()).sort(function (a, b) { return a - b; }).forEach(function (t) {
      var values = byTime.get(t);
      rows.push([when(t)].concat(datasets.map(function (_, di) { return show(values[di]); })));
    });
  } else if (pointData) {
    var hasSize = datasets.some(function (ds) { return (ds.data || []).some(function (p) { return isPoint(p) && (p.size !== undefined || p.r !== undefined); }); });
    var hasLabel = datasets.some(function (ds) { return (ds.data || []).some(function (p) { return isPoint(p) && p.label; }); });
    header = ['Series'].concat(hasLabel ? ['Label'] : [], ['x', 'y'], hasSize ? [META.sizeLabel || 'size'] : []);
    datasets.forEach(function (ds) {
      (ds.data || []).forEach(function (p) {
        if (!isPoint(p)) return;
        rows.push([ds.label || ''].concat(hasLabel ? [p.label || ''] : [], [plain(p.x), plain(p.y)], hasSize ? [plain(p.size !== undefined ? p.size : p.r)] : []));
      });
    });
  } else {
    var share = META.tooltip === 'share';
    header = [META.timeAxis ? 'Time' : ''].concat(datasets.map(function (ds, i) { return ds.label || 'Series ' + (i + 1); }), share ? ['Share'] : []);
    var total = share ? (datasets[0].data || []).reduce(function (sum, v) { return sum + (typeof v === 'number' ? Math.abs(v) : 0); }, 0) : 0;
    labels.forEach(function (label, i) {
      var row = [when(label)].concat(datasets.map(function (ds) { return show((ds.data || [])[i]); }));
      if (share) row.push(total ? helpers.formatPercent(Math.abs(datasets[0].data[i]) / total) : '');
      rows.push(row);
    });
  }

  // Labels arrive from callers, so they go in as text, never as markup.
  var table = document.createElement('table');
  var headRow = table.createTHead().insertRow();
  header.forEach(function (text) {
    var th = document.createElement('th');
    th.scope = 'col';
    th.textContent = text;
    headRow.appendChild(th);
  });
  var body = table.createTBody();
  rows.forEach(function (cells) {
    var tr = body.insertRow();
    cells.forEach(function (text, i) {
      var cell = i === 0 ? document.createElement('th') : document.createElement('td');
      if (i === 0) cell.scope = 'row';
      cell.textContent = text;
      tr.appendChild(cell);
    });
  });
  var wrap = document.getElementById('table');
  wrap.appendChild(table);
  var toggle = document.getElementById('toggle');
  toggle.addEventListener('click', function () {
    wrap.hidden = !wrap.hidden;
    toggle.setAttribute('aria-expanded', String(!wrap.hidden));
    toggle.textContent = wrap.hidden ? 'Show data table' : 'Hide data table';
  });
}

/**
 * @param {{light: {config: object, meta: object}, dark: {config: object, meta: object}}} jobs the chart built in each theme
 * @param {{width: number, height: number, title?: string, standalone?: boolean, mode: 'light'|'dark'|'auto'}} out
 */
export function renderHtml(jobs, { width, height, title, standalone, mode, embed }) {
  const pageTitle = title || 'Chart';
  const library = standalone
    ? `<script>${scriptSafe(chartSource)}</script>`
    : `<script src="${CDN_URL}" integrity="${CDN_INTEGRITY}" crossorigin="anonymous"></script>`;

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
  .plot { position: relative; width: 100%; aspect-ratio: ${width} / ${height}; min-height: 220px; }
  .plot canvas { position: absolute; inset: 0; }
  .actions { display: flex; gap: 4px; padding: 6px 10px; border-top: 1px solid var(--hairline); }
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
  #message { margin: 0; padding: 24px; color: var(--text-secondary); }
  @media (max-width: 520px) { body { padding: 8px; } }
${embed ? embedCss : ''}
</style>
</head>
<body>
<main class="card">
  <div class="plot"><canvas id="chart" role="img" aria-label="${escapeHtml(pageTitle)}. The data is available as a table below."></canvas></div>
  <p id="message" hidden></p>
  <div class="actions">
    <button type="button" id="toggle" aria-expanded="false" aria-controls="table">Show data table</button>
    <button type="button" id="download">Download PNG</button>
    ${themeButton}
  </div>
  <div id="table" hidden></div>
</main>
${library}
<script>
(${scriptSafe(bootChart.toString())})(
  ${jsonForScript(jobs)},
  ${jsonForScript(THEMES)},
  ${jsonForScript(BROWSER_FONT)},
  ${scriptSafe(hydrateChart.toString())},
  ${scriptSafe(installDateAdapter.toString())},
  ${jsonForScript(mode)},
  ${scriptSafe(setupTheme.toString())}
);
</script>
${embed ? reportHeightScript : ''}
</body>
</html>
`;
}
