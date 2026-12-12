// End-to-end check: starts the server on a spare port, connects a real MCP
// client, calls every tool in every format and inspects what comes back.
//
//   npm test                      charts go to a temp directory
//   node test/smoke.mjs --out dir keep the charts in `dir` to look at them
//   GRAPH_MCP_BIN=out/app/graph-mcp.exe npm test   test a built executable

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outAt = process.argv.indexOf('--out');
const chartsDir = outAt > 0 ? path.resolve(process.argv[outAt + 1]) : fs.mkdtempSync(path.join(os.tmpdir(), 'graph-mcp-'));
const port = 18555 + Math.floor(Math.random() * 1000);
const base = `http://localhost:${port}`;

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];

// Two days of CPU samples every ~10 minutes with jitter; `outages` are
// [fromMinute, toMinute] windows with no samples.
function cpuSamples(seed, outages) {
  const start = Date.parse('2026-12-09T00:00:00Z') / 1000; // Unix seconds
  const points = [];
  for (let minute = 0; minute < 48 * 60; minute += 10) {
    if (outages.some(([from, to]) => minute >= from && minute < to)) continue;
    const jitter = ((minute * 7 + seed * 13) % 5) - 2;
    const value = 35 + 25 * Math.sin((minute / 60 + seed * 3) / 3.8) + ((minute * (seed + 3)) % 11);
    points.push({ time: start + (minute + jitter) * 60, value: Math.round(value * 10) / 10 });
  }
  return points;
}

function days(count) {
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(2026, 10, 20 + i)).toISOString().slice(0, 10));
}

// One representative call per tool, plus variants that exercise the options.
const CASES = [
  ['create_bar_chart', 'bar-grouped', {
    title: 'Revenue by quarter', subtitle: 'USD, by region', labels: ['Q1', 'Q2', 'Q3', 'Q4'], value_prefix: '$', show_values: true,
    datasets: [{ label: 'North', data: [12400, 15100, 14800, 18900] }, { label: 'South', data: [9800, 11200, 13900, 12100] }],
  }],
  ['create_bar_chart', 'bar-stacked', {
    title: 'Tickets closed', labels: months, stacked: true, show_values: true,
    datasets: [{ label: 'Bug', data: [32, 41, 38, 52, 47, 60] }, { label: 'Feature', data: [18, 22, 30, 28, 35, 31] }, { label: 'Chore', data: [9, 12, 8, 15, 11, 14] }],
  }],
  ['create_bar_chart', 'bar-horizontal', {
    title: 'Most used languages', labels: ['JavaScript', 'Python', 'TypeScript', 'Java', 'C#', 'Go'], horizontal: true, show_values: true, value_suffix: '%',
    datasets: [{ label: 'Share', data: [62.3, 51, 38.5, 30.3, 27.1, 13.5] }],
  }],
  ['create_line_chart', 'line', {
    title: 'Response time', subtitle: 'p50 and p95, last six months', labels: months, value_suffix: ' ms', y_axis_label: 'Latency',
    datasets: [{ label: 'p50', data: [120, 118, 131, 125, 119, 112] }, { label: 'p95', data: [310, 298, 402, 350, 322, 301] }, { label: 'Target', data: [300, 300, 300, 300, 300, 300], dashed: true }],
  }],
  ['create_line_chart', 'line-large-values', {
    title: 'Monthly active users', labels: months, smooth: true,
    datasets: [{ label: 'Users', data: [1210000, 1340000, 1290000, 1480000, 1620000, 1750000] }],
  }],
  ['create_area_chart', 'area', {
    title: 'Storage used', labels: months, value_suffix: ' GB',
    datasets: [{ label: 'Storage', data: [40, 52, 61, 75, 88, 104] }],
  }],
  ['create_area_chart', 'area-stacked', {
    title: 'Traffic by source', labels: months, stacked: true, smooth: true,
    datasets: [{ label: 'Organic', data: [400, 430, 480, 520, 560, 610] }, { label: 'Paid', data: [200, 240, 210, 260, 300, 280] }, { label: 'Referral', data: [90, 110, 120, 105, 140, 160] }],
  }],
  ['create_pie_chart', 'pie', {
    title: 'Browser share', labels: ['Chrome', 'Safari', 'Edge', 'Firefox', 'Other'], values: [64, 19, 5, 3, 9],
  }],
  ['create_pie_chart', 'doughnut', {
    title: 'Budget', variant: 'doughnut', labels: ['Salaries', 'Cloud', 'Marketing', 'Office', 'Travel'], values: [520, 180, 140, 90, 22], value_prefix: '$', value_suffix: 'K',
  }],
  ['create_polar_area_chart', 'polar', {
    title: 'Incidents by weekday', labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], values: [11, 16, 7, 9, 14, 3, 2],
  }],
  ['create_radar_chart', 'radar', {
    title: 'Laptop comparison', labels: ['Battery', 'Display', 'Keyboard', 'Performance', 'Portability', 'Price'], max: 10,
    datasets: [{ label: 'Model A', data: [8, 9, 6, 7, 9, 5] }, { label: 'Model B', data: [6, 7, 9, 9, 5, 8] }],
  }],
  ['create_scatter_chart', 'scatter', {
    title: 'Height vs weight', x_axis_label: 'Height (cm)', y_axis_label: 'Weight (kg)',
    datasets: [
      { label: 'Group A', points: [{ x: 161, y: 55 }, { x: 167, y: 62 }, { x: 172, y: 68 }, { x: 178, y: 74 }, { x: 183, y: 82 }, { x: 170, y: 71 }] },
      { label: 'Group B', points: [{ x: 158, y: 60 }, { x: 165, y: 70 }, { x: 175, y: 80 }, { x: 181, y: 77 }, { x: 188, y: 91 }] },
    ],
  }],
  ['create_bubble_chart', 'bubble', {
    title: 'Countries', x_axis_label: 'GDP per capita ($K)', y_axis_label: 'Life expectancy', size_label: 'population (M)',
    datasets: [
      { label: 'Europe', points: [{ x: 48, y: 81, size: 83, label: 'Germany' }, { x: 41, y: 82, size: 67, label: 'France' }, { x: 33, y: 83, size: 47, label: 'Spain' }] },
      { label: 'Asia', points: [{ x: 40, y: 84, size: 125, label: 'Japan' }, { x: 12, y: 77, size: 1412, label: 'China' }, { x: 2.4, y: 70, size: 1408, label: 'India' }] },
    ],
  }],
  ['create_mixed_chart', 'mixed', {
    title: 'Sales and target', labels: months, value_prefix: '$', value_suffix: 'K',
    datasets: [{ type: 'bar', label: 'Sales', data: [42, 51, 48, 63, 58, 71] }, { type: 'line', label: 'Target', data: [45, 48, 52, 55, 60, 65], dashed: true }],
  }],
  ['create_time_series_chart', 'time-series', {
    title: 'CPU load', subtitle: 'Uneven samples, one outage', value_suffix: '%', timezone: 'America/New_York', max_gap: '30m',
    datasets: [
      { label: 'web-1', points: cpuSamples(0, [[5 * 60, 7 * 60]]) },
      { label: 'web-2', points: cpuSamples(1, []) },
    ],
  }],
  ['create_time_series_chart', 'time-series-bars', {
    title: 'Requests per day', stacked: true,
    datasets: [
      { label: 'API', type: 'bar', points: days(14).map((time, i) => ({ time, value: 900 + ((i * 337) % 400) })) },
      { label: 'Web', type: 'bar', points: days(14).map((time, i) => ({ time, value: 400 + ((i * 211) % 300) })) },
    ],
  }],
  ['create_line_chart', 'line-time-axis', {
    title: 'Signups (uneven dates)', time_axis: true, labels: ['2026-01-05', '2026-01-06', '2026-01-09', '2026-02-02', '2026-03-15', '2026-03-16'],
    datasets: [{ label: 'Signups', data: [12, 15, 9, 22, 30, 28] }],
  }],
  ['create_bar_chart', 'bar-time-axis', {
    title: 'Monthly revenue', time_axis: true, value_prefix: '$', labels: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'],
    datasets: [{ label: 'Revenue', data: [42000, 51000, 48000, 63000, 58000, 71000] }],
  }],
  ['render_chartjs_config', 'raw-time', {
    config: {
      type: 'line',
      data: { datasets: [{ label: 'Temp', data: [{ x: '2026-12-11T00:00:00Z', y: 3 }, { x: '2026-12-11T06:00:00Z', y: 1 }, { x: '2026-12-11T12:00:00Z', y: 8 }, { x: '2026-12-11T18:00:00Z', y: 5 }] }] },
      options: { scales: { x: { type: 'time', time: { unit: 'hour', displayFormats: { hour: 'HH:mm' } } } } },
    },
  }],
  ['render_chartjs_config', 'raw', {
    config: {
      type: 'bar',
      data: { labels: ['A', 'B', 'C'], datasets: [{ label: 'One', data: [3, 7, 5] }, { type: 'line', label: 'Two', data: [4, 6, 6] }] },
      options: { plugins: { title: { display: true, text: 'Raw config' } }, scales: { y: { beginAtZero: true } } },
    },
  }],
];

// GRAPH_MCP_BIN runs the same checks against a built executable (or a
// bundle run with node: GRAPH_MCP_BIN=out/bundle/graph-mcp.cjs).
function serverCommand() {
  const bin = process.env.GRAPH_MCP_BIN;
  return !bin ? [process.execPath, ['src/server.js']] : bin.endsWith('.cjs') || bin.endsWith('.js') ? [process.execPath, [bin]] : [bin, []];
}

// Runs one of the server's commands (keygen, decrypt, ...) to completion.
function runCommand(args, env = {}) {
  const [cmd, argv] = serverCommand();
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...argv, ...args], { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, stdout: Buffer.concat(out), stderr }));
  });
}

function startServer({ listenPort = port, env = { CHARTS_DIR: chartsDir } } = {}) {
  return new Promise((resolve, reject) => {
    const [cmd, argv] = serverCommand();
    const child = spawn(cmd, [...argv, '--port', String(listenPort)], {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.includes('Font ')) resolve(Object.assign(child, { banner: stderr }));
    });
    child.on('exit', (code) => reject(new Error(`Server exited with code ${code}:\n${stderr}`)));
    setTimeout(() => reject(new Error(`Server did not start:\n${stderr}`)), 15000).unref();
  });
}

// fetch() will not let a caller set Host, so the hostile-request checks go
// through http.request.
function rawRequest(method, urlPath, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const textOf = (result) => result.content.filter((c) => c.type === 'text').map((c) => c.text);

const server = await startServer();
let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ok    ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL  ${name}\n        ${String(err.message).split('\n').join('\n        ')}`);
  }
};

try {
  const client = new Client({ name: 'smoke-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));

  console.log('tools');
  const { tools } = await client.listTools();
  await check('all 28 tools are listed with schemas', () => {
    assert.equal(tools.length, 28);
    for (const tool of tools) assert.equal(tool.inputSchema.type, 'object', tool.name);
    for (const [name] of CASES) assert.ok(tools.some((tool) => tool.name === name), `${name} missing`);
  });

  console.log('charts');
  for (const [tool, label, args] of CASES) {
    for (const format of ['png', 'svg', 'html']) {
      await check(`${label} -> ${format}`, async () => {
        const result = await client.callTool({ name: tool, arguments: { ...args, format } });
        const texts = textOf(result);
        assert.ok(!result.isError, texts.join('\n'));

        const url = /URL: (\S+)/.exec(texts[0])?.[1];
        assert.ok(url?.startsWith(`${base}/charts/`) && url.endsWith(`.${format}`), `unexpected URL in: ${texts[0]}`);
        const served = await fetch(url);
        assert.equal(served.status, 200);
        const bytes = Buffer.from(await served.arrayBuffer());
        fs.copyFileSync(path.join(chartsDir, path.basename(url)), path.join(chartsDir, `_${label}.${format}`));

        if (format === 'png') {
          const image = result.content.find((c) => c.type === 'image');
          assert.equal(image?.mimeType, 'image/png');
          const decoded = Buffer.from(image.data, 'base64');
          assert.equal(decoded.subarray(1, 4).toString('latin1'), 'PNG');
          assert.ok(decoded.equals(bytes), 'inline image differs from the served file');
          assert.equal(decoded.readUInt32BE(16), 1600, 'default width at scale 2');
        } else if (format === 'svg') {
          assert.match(texts[1], /^<svg [^>]*viewBox="0 0 800 500"/);
          assert.ok(texts[1].includes('<text'), 'no text elements in the SVG');
          assert.match(served.headers.get('content-type'), /image\/svg\+xml/);
        } else {
          assert.match(texts[1], /^<!doctype html>/);
          assert.ok(texts[1].includes('cdn.jsdelivr.net/npm/chart.js@'), 'no Chart.js script tag');
          // Theme picker in <head>, Chart.js, and the chart itself.
          assert.equal(texts[1].split('</script>').length - 1, 3, 'unexpected number of </script>');
          assert.match(served.headers.get('content-security-policy'), /script-src/);
        }
      });
    }
  }

  console.log('3d');
  const THREE_D_TOOLS = new Set(['create_area_chart', 'create_bar_chart', 'create_bubble_chart', 'create_pie_chart', 'create_line_chart', 'create_mixed_chart', 'create_polar_area_chart', 'create_radar_chart', 'create_scatter_chart', 'create_time_series_chart']);
  const cases3d = CASES.filter(([tool]) => THREE_D_TOOLS.has(tool)).map(([tool, label, args]) => [tool, `${label}-3d`, { ...args, three_d: true }]);
  cases3d.push(
    ['create_scatter_chart', 'scatter-true-3d', {
      title: 'Three measures', x_axis_label: 'x', y_axis_label: 'y', z_axis_label: 'z', three_d: true,
      datasets: [{ label: 'A', points: Array.from({ length: 25 }, (_, i) => ({ x: (i * 37) % 100, y: (i * 53) % 80, z: (i * 29) % 60 })) }],
    }],
    ['create_surface_chart', 'surface', {
      title: 'Latency by hour and weekday', value_suffix: ' ms', x_axis_label: 'Hour', z_axis_label: 'Day',
      columns: Array.from({ length: 12 }, (_, i) => String(i * 2).padStart(2, '0')), rows: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      values: Array.from({ length: 7 }, (_, j) => Array.from({ length: 12 }, (_, i) => Math.round(80 + 60 * Math.sin(i / 3.5) * (j < 5 ? 1 : 0.4) + j * 4))),
    }],
    ['create_pie_chart', 'pie-3d-dark', { title: 'Dark doughnut', theme: 'dark', variant: 'doughnut', three_d: true, rotation: 40, elevation: 35, labels: ['a', 'b', 'c'], values: [5, 3, 2] }],
  );
  for (const [tool, label, args] of cases3d) {
    for (const format of ['png', 'svg', 'html']) {
      await check(`${label} -> ${format}`, async () => {
        const result = await client.callTool({ name: tool, arguments: { ...args, format } });
        const texts = textOf(result);
        assert.ok(!result.isError, texts.join('\n'));
        assert.match(texts[0], /\(3D\)|Surface chart/);
        const url = /URL: (\S+)/.exec(texts[0])?.[1];
        const served = await fetch(url);
        assert.equal(served.status, 200);
        fs.copyFileSync(path.join(chartsDir, path.basename(url)), path.join(chartsDir, `_${label}.${format}`));
        if (format === 'png') {
          const image = result.content.find((c) => c.type === 'image');
          assert.equal(Buffer.from(image.data, 'base64').readUInt32BE(16), 1600);
        } else if (format === 'svg') {
          assert.match(texts[1], /^<svg [^>]*viewBox="0 0 800 500"/);
        } else {
          assert.ok(texts[1].includes('function drawScene('), 'renderer not inlined');
          assert.ok(!texts[1].includes('cdn.jsdelivr.net'), '3D page should not load anything');
          assert.ok(!/^export /m.test(texts[1]), 'export keyword left in the page');
        }
      });
    }
  }
  await check('3D: some points with z and some without is explained', () =>
    expectError('create_scatter_chart', { three_d: true, datasets: [{ label: 'a', points: [{ x: 1, y: 1, z: 1 }, { x: 2, y: 2 }] }] }, /"z" for every point or for none/));
  await check('3D: a surface row of the wrong length is explained', () =>
    expectError('create_surface_chart', { columns: ['a', 'b'], rows: ['x', 'y'], values: [[1, 2], [3]] }, /values\[1\] has 1 numbers/));
  await check('3D: multi-row bars with show_values add a note', async () => {
    const result = await client.callTool({ name: 'create_bar_chart', arguments: { three_d: true, show_values: true, labels: ['a', 'b'], datasets: [{ label: 'x', data: [1, 2] }, { label: 'y', data: [2, 1] }] } });
    assert.match(textOf(result)[0], /Note: In 3D, values are printed/);
  });

  console.log('more charts');
  const svcNodes = ['cdn', 'web', 'api', 'auth', 'db', 'cache', 'queue', 'worker'].map((id, i) => ({ id, group: ['Edge', 'Edge', 'API', 'API', 'Data', 'Data', 'Data', 'Workers'][i] }));
  const svcEdges = [['cdn', 'web', 5], ['web', 'api', 9], ['api', 'auth', 6], ['api', 'db', 8], ['api', 'cache', 7], ['api', 'queue', 4], ['queue', 'worker', 4], ['worker', 'db', 3], ['auth', 'db', 2]].map(([source, target, weight]) => ({ source, target, weight }));
  const tree = { name: '/', children: [{ name: 'var', children: [{ name: 'log', value: 18 }, { name: 'lib', value: 42 }] }, { name: 'home', children: [{ name: 'art', value: 20 }, { name: 'backup', value: 31 }] }, { name: 'tmp', value: 3 }] };
  const rnd = (() => { let s = 11; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const sample = (m, sd, n) => Array.from({ length: n }, () => m + sd * Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd()));
  const hours = Array.from({ length: 12 }, (_, h) => String(h * 2).padStart(2, '0'));
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const grid = weekdays.map((_, j) => hours.map((_, i) => Math.round(100 + 400 * Math.exp(-((i - 7) ** 2) / 8) * (j < 5 ? 1 : 0.5))));
  const markers = [{ label: 'Dallas', lat: 32.78, lon: -96.8, value: 120, status: 'up' }, { label: 'Frankfurt', lat: 50.11, lon: 8.68, value: 90, status: 'up' }, { label: 'Seoul', lat: 37.57, lon: 126.98, value: 60, status: 'degraded' }, { label: 'Johannesburg', lat: -26.2, lon: 28.05, value: 30, status: 'down' }];
  const MORE = [
    ['create_network_graph', 'net-force', { title: 'Service dependencies', nodes: svcNodes, edges: svcEdges, directed: true }, true],
    ['create_network_graph', 'net-circular', { title: 'Circular', nodes: svcNodes, edges: svcEdges, layout: 'circular' }],
    ['create_network_graph', 'net-arc', { title: 'Arc diagram', edges: svcEdges, layout: 'arc' }],
    ['create_network_graph', 'net-chord', { title: 'Chord', edges: svcEdges, layout: 'chord', directed: true }],
    ['create_network_graph', 'net-matrix', { title: 'Matrix', nodes: svcNodes, edges: svcEdges, layout: 'matrix' }, true],
    ['create_sankey_chart', 'sankey', { title: 'Traffic', links: [{ source: 'Google', target: 'Home', value: 50 }, { source: 'Direct', target: 'Home', value: 30 }, { source: 'Home', target: 'Pricing', value: 40 }, { source: 'Home', target: 'Exit', value: 40 }, { source: 'Pricing', target: 'Signup', value: 15 }] }],
    ...['treemap', 'sunburst', 'icicle', 'pack', 'tree', 'dendrogram', 'radial_tree'].map((layout) => ['create_hierarchy_chart', `hier-${layout}`, { title: `Disk (${layout})`, data: tree, layout, value_suffix: ' GB' }, layout === 'treemap' || layout === 'tree']),
    ['create_hierarchy_chart', 'hier-items', { title: 'Flat items', items: [{ id: 'a', name: 'All' }, { id: 'b', parent: 'a', value: 3, metric: -5 }, { id: 'c', parent: 'a', value: 5, metric: 12 }] }],
    ['create_histogram', 'histogram', { title: 'Latency', datasets: [{ label: 'web', values: sample(120, 30, 500) }, { label: 'api', values: sample(160, 40, 500) }], value_suffix: ' ms' }, true],
    ...['box', 'violin', 'strip', 'box_points', 'density'].map((style) => ['create_distribution_chart', `dist-${style}`, { title: style, style, datasets: [{ label: 'web', values: sample(120, 30, 300) }, { label: 'api', values: sample(160, 40, 300) }] }]),
    ['create_heatmap', 'heatmap', { title: 'Requests', columns: hours, rows: weekdays, values: grid, value_label: 'requests' }, true],
    ['create_calendar_heatmap', 'calendar', { title: 'Deploys', days: Array.from({ length: 200 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10), value: (i * 7) % 13 })) }, true],
    ['create_timeline_chart', 'timeline', { title: 'Status', now: '2026-12-11T18:00:00Z', items: [{ lane: 'web', start: '2026-12-11T00:00:00Z', end: '2026-12-11T09:00:00Z', status: 'up' }, { lane: 'web', start: '2026-12-11T09:00:00Z', end: '2026-12-11T10:00:00Z', status: 'down' }, { lane: 'web', start: '2026-12-11T10:00:00Z', end: '2026-12-12T00:00:00Z', status: 'up' }, { lane: 'db', start: '2026-12-11T00:00:00Z', end: '2026-12-12T00:00:00Z', status: 'degraded' }] }],
    ['create_timeline_chart', 'gantt', { title: 'Plan', items: [{ lane: 'Design', start: '2026-11-02', end: '2026-11-13', group: 'Plan' }, { lane: 'Build', start: '2026-11-09', end: '2026-12-01', group: 'Build' }, { lane: 'Launch', start: '2026-12-14', label: 'Launch' }] }],
    ['create_candlestick_chart', 'candles', { title: 'Price', value_prefix: '$', moving_averages: [5], points: Array.from({ length: 30 }, (_, i) => { const o = 100 + 5 * Math.sin(i / 4); const c = o + Math.cos(i) * 2; return { time: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), open: o, close: c, high: Math.max(o, c) + 1, low: Math.min(o, c) - 1, volume: 1000 + i * 50 }; }) }],
    ['create_streamgraph', 'stream', { title: 'Visits', labels: days(12), time_axis: true, datasets: ['A', 'B', 'C'].map((label, j) => ({ label, data: days(12).map((_, i) => 20 + j * 5 + 10 * Math.sin(i / 3 + j)) })) }],
    ['create_gauge_chart', 'meters', { title: 'Disk', value_suffix: '%', items: [{ label: 'web', value: 62, warning: 80, critical: 90 }, { label: 'db', value: 93, warning: 80, critical: 90 }] }],
    ['create_gauge_chart', 'dials', { title: 'Disk', style: 'dial', value_suffix: '%', items: [{ label: 'web', value: 62, warning: 80, critical: 90 }, { label: 'db', value: 84, warning: 80, critical: 90 }] }],
    ['create_stat_tiles', 'tiles', { title: 'Overview', tiles: [{ label: 'Servers', value: 47, delta: 4.4, delta_label: 'vs last week', sparkline: [40, 42, 45, 47] }, { label: 'p95', value: 182, suffix: ' ms', delta: 12, good_when: 'down', status: 'degraded' }] }],
    ['create_map', 'map', { title: 'Servers', markers, links: [{ from: 'Dallas', to: 'Frankfurt', value: 5 }, { from: 'Frankfurt', to: 'Seoul', value: 2 }] }, true],
    ['create_map', 'map-choropleth', { title: 'Population', regions: [{ name: 'US', value: 331 }, { name: 'Germany', value: 83 }, { name: 'IN', value: 1400 }, { name: '076', value: 214 }] }, true],
    ['create_point_cloud', 'cloud', { title: 'Clusters', points: Array.from({ length: 600 }, (_, i) => ({ x: (i % 3) * 3 + rnd(), y: rnd() * 2, z: rnd() + (i % 3), group: 'g' + (i % 3) })) }],
    ['create_vector_field', 'vectors', { title: 'Field', vectors: Array.from({ length: 25 }, (_, i) => ({ x: i % 5, y: Math.floor(i / 5), z: 0, dx: -(Math.floor(i / 5) - 2), dy: (i % 5) - 2, dz: 0.2 })) }, true],
  ];
  const FIGURE_SIZE = /viewBox="0 0 800 (500|260)"/; // stat tiles default to 260 high
  for (const [tool, label, args, has3d] of MORE) {
    const variants = [[label, args]];
    if (has3d) variants.push([`${label}-3d`, { ...args, three_d: true }]);
    for (const [name, a] of variants) {
      for (const format of ['png', 'svg', 'html']) {
        await check(`${name} -> ${format}`, async () => {
          const result = await client.callTool({ name: tool, arguments: { ...a, format } });
          const texts = textOf(result);
          assert.ok(!result.isError, texts.join('\n'));
          const url = /URL: (\S+)/.exec(texts[0])?.[1];
          const served = await fetch(url);
          assert.equal(served.status, 200);
          fs.copyFileSync(path.join(chartsDir, path.basename(url)), path.join(chartsDir, `_${name}.${format}`));
          if (format === 'png') {
            const image = result.content.find((c) => c.type === 'image');
            assert.ok(image, 'no inline image');
            assert.equal(Buffer.from(image.data, 'base64').readUInt32BE(16), 1600);
          } else if (format === 'svg') {
            const svg = texts[1] || fs.readFileSync(path.join(chartsDir, path.basename(url)), 'utf8');
            assert.match(svg, FIGURE_SIZE);
          } else {
            const html = fs.readFileSync(path.join(chartsDir, path.basename(url)), 'utf8');
            assert.match(html, /^<!doctype html>/);
            assert.ok(!/^export /m.test(html), 'export keyword left in the page');
            assert.ok(html.includes('id="theme"'), 'no theme toggle');
            if (tool !== 'create_histogram' || a.three_d) assert.ok(!html.includes('cdn.jsdelivr.net'), 'figure pages load nothing');
          }
        });
      }
    }
  }
  await check('annotations: lines and bands on a bar, a time series and in 3D', async () => {
    const ann = [{ value: 300, label: 'Target', status: 'warning' }, { from: 400, to: 500, label: 'Danger', status: 'critical' }];
    for (const three_d of [false, true]) {
      const r = await client.callTool({ name: 'create_line_chart', arguments: { labels: months, datasets: [{ label: 'p95', data: [310, 298, 402, 350, 322, 301] }], annotations: [...ann, { axis: 'category', value: 'Mar', label: 'Deploy' }], three_d } });
      assert.ok(!r.isError, textOf(r).join('\n'));
    }
    const r = await client.callTool({ name: 'create_time_series_chart', arguments: { format: 'html', datasets: [{ label: 'cpu', points: cpuSamples(1, []) }], annotations: [{ value: 80, label: '80%' }, { axis: 'category', value: '2026-12-10T12:00:00Z', label: 'Deploy' }] } });
    assert.ok(!r.isError, textOf(r).join('\n'));
    assert.ok(textOf(r)[1].includes('"annotations"'), 'annotations not in the page');
  });
  await check('annotations: an unknown label is explained', () =>
    expectError('create_bar_chart', { labels: months, datasets: [{ label: 'a', data: [1, 2, 3, 4, 5, 6] }], annotations: [{ axis: 'category', value: 'Dec' }] }, /not one of the labels/));
  await check('a Sankey cycle is explained', () =>
    expectError('create_sankey_chart', { links: [{ source: 'a', target: 'b', value: 1 }, { source: 'b', target: 'a', value: 1 }] }, /cycle/));
  await check('a hierarchy with a missing parent is explained', () =>
    expectError('create_hierarchy_chart', { items: [{ id: 'a' }, { id: 'b', parent: 'zz' }] }, /not an item id/));
  await check('an unknown country is a note, not an error', async () => {
    const r = await client.callTool({ name: 'create_map', arguments: { regions: [{ name: 'Atlantis', value: 1 }, { name: 'France', value: 2 }] } });
    assert.ok(!r.isError);
    assert.match(textOf(r)[0], /No country matched "Atlantis"/);
  });
  for (const format of ['png', 'svg', 'html']) {
    await check(`dashboard -> ${format}`, async () => {
      const r = await client.callTool({
        name: 'create_dashboard',
        arguments: {
          title: 'Fleet report', subtitle: 'Dec 11', format, columns: 2,
          panels: [
            { tool: 'create_stat_tiles', span: 2, height: 200, args: { tiles: [{ label: 'Servers', value: 47 }, { label: 'Alerts', value: 3, status: 'warning' }] } },
            { tool: 'create_gauge_chart', args: { title: 'Disk', value_suffix: '%', items: [{ label: 'web', value: 62, warning: 80, critical: 90 }] } },
            { tool: 'create_bar_chart', args: { title: 'Requests', labels: months, datasets: [{ label: 'r', data: [1, 2, 3, 4, 5, 6] }], annotations: [{ value: 4, label: 'limit' }] } },
            { tool: 'create_map', args: { title: 'Where', markers }, span: 2 },
          ],
        },
      });
      const texts = textOf(r);
      assert.ok(!r.isError, texts.join('\n'));
      assert.match(texts[0], /Dashboard with 4 panels/);
      const url = /URL: (\S+)/.exec(texts[0])?.[1];
      const body = fs.readFileSync(path.join(chartsDir, path.basename(url)));
      fs.copyFileSync(path.join(chartsDir, path.basename(url)), path.join(chartsDir, `_dashboard.${format}`));
      if (format === 'png') assert.equal(body.readUInt32BE(16), 2400);
      if (format === 'svg') assert.ok(body.toString().includes('id="p0_') || body.toString().includes('<svg x="'), 'panels not nested');
      if (format === 'html') assert.equal((body.toString().match(/<iframe /g) || []).length, 4);
    });
  }
  await check('dashboard: an unknown panel tool is explained', () =>
    expectError('create_dashboard', { panels: [{ tool: 'create_nothing', args: {} }] }, /not a tool of this server/));
  await check('dashboard: bad panel arguments name the panel', () =>
    expectError('create_dashboard', { panels: [{ tool: 'create_bar_chart', args: { labels: 'x' } }] }, /panels\[0\]/));

  console.log('options');
  const cornerPixel = async (result) => {
    const { loadImage, createCanvas } = await import('@napi-rs/canvas');
    const img = await loadImage(Buffer.from(result.content.find((c) => c.type === 'image').data, 'base64'));
    const ctx = createCanvas(img.width, img.height).getContext('2d');
    ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(2, 2, 1, 1).data.slice(0, 3)];
  };
  const tiny = { labels: ['a', 'b'], datasets: [{ label: 's', data: [1, 2] }] };
  await check('theme: the default PNG is light', async () => {
    assert.deepEqual(await cornerPixel(await client.callTool({ name: 'create_bar_chart', arguments: tiny })), [255, 255, 255]);
  });
  await check('theme: dark PNG and dark 3D PNG are dark', async () => {
    assert.deepEqual(await cornerPixel(await client.callTool({ name: 'create_bar_chart', arguments: { ...tiny, theme: 'dark' } })), [25, 25, 25]);
    assert.deepEqual(await cornerPixel(await client.callTool({ name: 'create_bar_chart', arguments: { ...tiny, theme: 'dark', three_d: true } })), [25, 25, 25]);
  });
  for (const three_d of [false, true]) {
    await check(`theme: ${three_d ? '3D ' : ''}HTML carries both themes, follows the system by default and has a toggle`, async () => {
      const html = textOf(await client.callTool({ name: 'create_bar_chart', arguments: { ...tiny, format: 'html', three_d } }))[1];
      assert.ok(html.includes('id="theme"'), 'no theme button');
      assert.ok(html.includes(':root[data-theme="dark"]'), 'no dark styles');
      assert.match(html, /var m="auto"/);
      assert.ok(html.includes('#191919') && html.includes('#338ced'), 'dark build missing');
      const fixed = textOf(await client.callTool({ name: 'create_bar_chart', arguments: { ...tiny, format: 'html', three_d, theme: 'dark' } }))[1];
      assert.match(fixed, /var m="dark"/);
    });
  }
  await check('inline: false returns only the link', async () => {
    const result = await client.callTool({ name: 'create_pie_chart', arguments: { labels: ['a', 'b'], values: [1, 2], inline: false } });
    assert.equal(result.content.length, 1);
    assert.match(result.content[0].text, /URL: /);
  });
  await check('standalone HTML embeds Chart.js and is returned as a link', async () => {
    const result = await client.callTool({ name: 'create_pie_chart', arguments: { title: 'Standalone', labels: ['a', 'b'], values: [1, 2], format: 'html', standalone: true } });
    assert.equal(result.content.length, 1);
    const url = /URL: (\S+)/.exec(result.content[0].text)[1];
    const html = await (await fetch(url)).text();
    assert.ok(html.length > 200000 && !html.includes('cdn.jsdelivr.net/npm/chart.js@'));
  });
  await check('dark theme and transparent background render', async () => {
    const dark = await client.callTool({ name: 'create_line_chart', arguments: { title: 'Dark', theme: 'dark', labels: months, datasets: [{ label: 'a', data: [1, 3, 2, 5, 4, 6] }, { label: 'b', data: [2, 2, 3, 3, 5, 4] }] } });
    assert.ok(!dark.isError, textOf(dark).join('\n'));
    fs.copyFileSync(/File: (.+)/.exec(textOf(dark)[0])[1].trim(), path.join(chartsDir, '_dark.png'));
    const clear = await client.callTool({ name: 'create_bar_chart', arguments: { transparent: true, scale: 1, labels: ['a'], datasets: [{ label: 's', data: [1] }] } });
    const png = Buffer.from(clear.content.find((c) => c.type === 'image').data, 'base64');
    assert.equal(png.readUInt32BE(16), 800, 'scale 1 keeps the pixel width');
  });
  await check('labels cannot break out of the HTML page', async () => {
    const nasty = '</script><script>window.pwned=1</script>';
    const result = await client.callTool({ name: 'create_bar_chart', arguments: { title: nasty, labels: [nasty], datasets: [{ label: nasty, data: [1] }], format: 'html' } });
    const html = textOf(result)[1];
    assert.ok(!html.includes('<script>window.pwned'), 'label was written into the page as markup');
  });
  await check('stacking series with different timestamps adds a note', async () => {
    const result = await client.callTool({
      name: 'create_time_series_chart',
      arguments: { stacked: true, datasets: [{ label: 'a', type: 'area', points: [{ time: '2026-12-01', value: 1 }, { time: '2026-12-02', value: 2 }] }, { label: 'b', type: 'area', points: [{ time: '2026-12-01T12:00', value: 1 }] }] },
    });
    assert.match(textOf(result)[0], /Note: Stacking needs every series/);
  });
  await check('more than eight series adds a note', async () => {
    const datasets = Array.from({ length: 9 }, (_, i) => ({ label: `s${i}`, data: [i, i + 1] }));
    const result = await client.callTool({ name: 'create_line_chart', arguments: { labels: ['a', 'b'], datasets } });
    assert.match(textOf(result)[0], /Note: More than 8 series/);
  });

  console.log('bad input');
  async function expectError(name, args, pattern) {
    let message;
    try {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(result.isError, 'expected an error result');
      message = textOf(result).join('\n');
    } catch (err) {
      message = err.message; // schema violations may surface as protocol errors
    }
    assert.match(message, pattern);
  };
  await check('mismatched lengths are explained', () =>
    expectError('create_bar_chart', { labels: ['a', 'b'], datasets: [{ label: 'x', data: [1] }] }, /1 values but there are 2 labels/));
  await check('a bad colour is rejected', () =>
    expectError('create_bar_chart', { labels: ['a'], datasets: [{ label: 'x', data: [1], color: 'not-a-colour' }] }, /colou?r/i));
  await check('negative pie values are rejected', () =>
    expectError('create_pie_chart', { labels: ['a', 'b'], values: [1, -2] }, /negative|too small|>=\s*0/i));
  await check('an oversized canvas is refused', () =>
    expectError('create_bar_chart', { labels: ['a'], datasets: [{ label: 'x', data: [1] }], width: 4000, height: 4000, scale: 4 }, /megapixels/));
  await check('an unknown Chart.js type is refused', () =>
    expectError('render_chartjs_config', { config: { type: 'treemap', data: { datasets: [{ data: [1] }] } } }, /type|treemap/i));
  await check('a config Chart.js cannot draw comes back as an error', () =>
    expectError('render_chartjs_config', { config: { type: 'line', data: { labels: ['a'], datasets: [{ data: [1] }] }, options: { scales: { x: { type: 'nonexistent' } } } } }, /Chart\.js could not draw/));
  await check('an unreadable time is explained', () =>
    expectError('create_time_series_chart', { datasets: [{ label: 'x', points: [{ time: 'last Tuesday', value: 1 }] }] }, /points\[0\]\.time.*not a date/));
  await check('an unknown timezone is rejected', () =>
    expectError('create_time_series_chart', { timezone: 'Mars/Olympus', datasets: [{ label: 'x', points: [{ time: '2026-12-11', value: 1 }] }] }, /timezone/i));
  await check('time_axis labels that are not times are explained', () =>
    expectError('create_line_chart', { time_axis: true, labels: ['2026-01-01', 'Feb'], datasets: [{ label: 'x', data: [1, 2] }] }, /labels\[1\].*not a date/));

  await client.close();

  console.log('http');
  await check('health endpoint', async () => {
    const body = await (await fetch(`${base}/health`)).json();
    assert.equal(body.status, 'ok');
  });
  await check('gallery lists the charts', async () => {
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes('/charts/') && html.includes(`${base}/mcp`));
  });
  await check('GET /mcp answers 405', async () => assert.equal((await fetch(`${base}/mcp`)).status, 405));
  await check('a foreign Host header is refused', async () => {
    assert.equal((await rawRequest('GET', '/health', { Host: 'evil.example' })).status, 403);
  });
  await check('a foreign Origin is refused on /mcp', async () => {
    const res = await rawRequest('POST', '/mcp', { Host: `localhost:${port}`, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, '{}');
    assert.equal(res.status, 403);
  });
  await check('the AI-Cyber-Operator site is allowed by default, with private-network access', async () => {
    const origin = 'https://artofscripting.github.io';
    const res = await rawRequest('OPTIONS', '/mcp', { Host: `localhost:${port}`, Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Private-Network': 'true' });
    assert.equal(res.status, 204);
    assert.equal(res.headers['access-control-allow-origin'], origin);
    assert.equal(res.headers['access-control-allow-private-network'], 'true');
    const other = await rawRequest('OPTIONS', '/mcp', { Host: `localhost:${port}`, Origin: 'https://someone-else.github.io' });
    assert.equal(other.status, 403);
  });
  await check('a local Origin gets CORS headers', async () => {
    const res = await rawRequest('OPTIONS', '/mcp', { Host: `localhost:${port}`, Origin: 'http://localhost:6274' });
    assert.equal(res.status, 204);
    assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:6274');
  });
  await check('paths outside the charts directory are not served', async () => {
    for (const p of ['/charts/..%2Fpackage.json', '/charts/../package.json', '/charts/%2e%2e/package.json', '/charts/nope.png']) {
      assert.equal((await rawRequest('GET', p, { Host: `localhost:${port}` })).status, 404, p);
    }
  });
  await check('malformed JSON gets a JSON-RPC parse error', async () => {
    const res = await rawRequest('POST', '/mcp', { Host: `localhost:${port}`, 'Content-Type': 'application/json' }, '{nope');
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.text).error.code, -32700);
  });
} finally {
  server.kill();
}

// ---- encryption at rest --------------------------------------------------------

console.log('encryption at rest');
{
  const encDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-mcp-enc-'));
  const encCharts = path.join(encDir, 'charts');
  const keyFile = path.join(encDir, 'charts.key');
  fs.mkdirSync(encCharts);
  // A chart saved before encryption was turned on must stay readable.
  fs.writeFileSync(path.join(encCharts, 'old-plain-00000000.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const encPort = port + 1000;
  const encBase = `http://localhost:${encPort}`;
  const env = { CHARTS_DIR: encCharts, CHARTS_KEY_FILE: keyFile, ENCRYPT_CHARTS: 'true', CHARTS_KEY: '' };
  const encServer = await startServer({ listenPort: encPort, env });
  let pngFile, pngUrl, htmlFile, servedPng;
  try {
    await check('the server says encryption is on and creates a key file', () => {
      assert.match(encServer.banner, /Encryption +on, AES-256-GCM/);
      assert.match(fs.readFileSync(keyFile, 'utf8').trim(), /^[0-9a-f]{64}$/);
    });
    const client = new Client({ name: 'smoke-test-enc', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${encBase}/mcp`)));
    const png = await client.callTool({ name: 'create_bar_chart', arguments: { labels: months, datasets: [{ label: 'Secret', data: [1, 2, 3, 4, 5, 6] }], format: 'png', title: 'Secret numbers' } });
    const html = await client.callTool({ name: 'create_line_chart', arguments: { labels: months, datasets: [{ label: 'Secret', data: [6, 5, 4, 3, 2, 1] }], format: 'html', title: 'Secret trend' } });
    await client.close();
    await check('charts are written only as .enc files that hold no plain content', () => {
      const text = textOf(png).join('\n');
      assert.match(text, /encrypted at rest/);
      pngUrl = /URL: (\S+)/.exec(text)[1];
      pngFile = path.basename(pngUrl);
      htmlFile = path.basename(/URL: (\S+)/.exec(textOf(html).join('\n'))[1]);
      for (const file of [pngFile, htmlFile]) {
        assert.ok(!fs.existsSync(path.join(encCharts, file)), `plain ${file} exists`);
        const sealed = fs.readFileSync(path.join(encCharts, `${file}.enc`));
        assert.equal(sealed.subarray(0, 4).toString('latin1'), 'GMCE');
        for (const marker of ['PNG', '<html', 'Secret', 'IHDR']) assert.equal(sealed.includes(marker), false, `${file} contains ${marker}`);
      }
    });
    await check('the URL serves the chart decrypted', async () => {
      const res = await fetch(pngUrl);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'image/png');
      const body = (servedPng = Buffer.from(await res.arrayBuffer()));
      assert.equal(body.subarray(1, 4).toString('latin1'), 'PNG');
      assert.equal(Number(res.headers.get('content-length')), body.length);
      const page = await (await fetch(`${encBase}/charts/${htmlFile}`)).text();
      assert.match(page, /Secret trend/);
    });
    await check('plain charts from before still work, and the gallery marks encrypted ones', async () => {
      assert.equal((await fetch(`${encBase}/charts/old-plain-00000000.svg`)).status, 200);
      const gallery = await (await fetch(`${encBase}/`)).text();
      assert.ok(gallery.includes(`${pngFile} · encrypted`));
      assert.ok(gallery.includes('old-plain-00000000.svg</span>'));
    });
    await check('a changed file is refused, not served', async () => {
      const target = path.join(encCharts, `${htmlFile}.enc`);
      const bytes = fs.readFileSync(target);
      bytes[bytes.length - 1] ^= 1;
      fs.writeFileSync(target, bytes);
      assert.equal((await fetch(`${encBase}/charts/${htmlFile}`)).status, 500);
    });
  } finally {
    encServer.kill();
  }
  await check('decrypt writes the original bytes; a wrong key fails', async () => {
    const out = path.join(encDir, 'out.png');
    const ok = await runCommand(['decrypt', path.join(encCharts, `${pngFile}.enc`), out], { CHARTS_KEY_FILE: keyFile, CHARTS_KEY: '' });
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(fs.readFileSync(out).subarray(1, 4).toString('latin1'), 'PNG');
    assert.ok(servedPng.equals(fs.readFileSync(out)));
    const keygen = await runCommand(['keygen']);
    const otherKey = keygen.stdout.toString().trim();
    assert.match(otherKey, /^[0-9a-f]{64}$/);
    const bad = await runCommand(['decrypt', path.join(encCharts, `${pngFile}.enc`)], { CHARTS_KEY: otherKey });
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /key is wrong/);
  });
  await check('encrypt-existing seals plain charts in place', async () => {
    const res = await runCommand(['encrypt-existing'], { CHARTS_DIR: encCharts, CHARTS_KEY_FILE: keyFile, CHARTS_KEY: '' });
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stderr, /Encrypted 1 chart/);
    assert.ok(!fs.existsSync(path.join(encCharts, 'old-plain-00000000.svg')));
    const back = await runCommand(['decrypt', path.join(encCharts, 'old-plain-00000000.svg.enc')], { CHARTS_KEY_FILE: keyFile, CHARTS_KEY: '' });
    assert.match(back.stdout.toString(), /^<svg/);
  });
  await check('a malformed CHARTS_KEY stops the server with a clear message', async () => {
    const res = await runCommand(['--port', String(encPort)], { CHARTS_DIR: encCharts, CHARTS_KEY: 'not-a-key' });
    assert.equal(res.code, 1);
    assert.match(res.stderr, /not a 256-bit key/);
  });
  if (outAt < 0) fs.rmSync(encDir, { recursive: true, force: true });
}

// ---- HTTPS --------------------------------------------------------------------

console.log('https');
{
  const tlsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-mcp-tls-'));
  const tlsPort = port + 2000;
  const certFile = path.join(tlsDir, 'tls', 'server.crt');
  const keyFile = path.join(tlsDir, 'tls', 'server.key');
  const env = { CHARTS_DIR: path.join(tlsDir, 'charts'), TLS: 'true', TLS_CERT_FILE: '', TLS_KEY_FILE: '' };
  delete env.TLS_CERT_FILE;
  delete env.TLS_KEY_FILE;
  // A client that trusts only this certificate, the way an MCP client would
  // with NODE_EXTRA_CA_CERTS. It calls a tool and fetches the returned link.
  const client = (url) =>
    new Promise((resolve, reject) => {
      const script = `
        import { Client } from '@modelcontextprotocol/sdk/client/index.js';
        import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
        const client = new Client({ name: 'tls-check', version: '1.0.0' });
        await client.connect(new StreamableHTTPClientTransport(new URL(${JSON.stringify(url)})));
        const result = await client.callTool({ name: 'create_pie_chart', arguments: { labels: ['a', 'b'], values: [1, 2], format: 'svg', inline: false } });
        const text = result.content.map((c) => c.text).join(' '); const m = /URL: (\\S+)/.exec(text); if (!m) throw new Error(text); const link = m[1];
        const res = await fetch(link);
        console.log(JSON.stringify({ link, status: res.status, type: res.headers.get('content-type') }));
        await client.close();`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: { ...process.env, NODE_EXTRA_CA_CERTS: certFile }, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (c) => (out += c));
      child.stderr.on('data', (c) => (err += c));
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err || `exit ${code}`))));
    });

  let fingerprint;
  let tlsServer = await startServer({ listenPort: tlsPort, env });
  try {
    await check('TLS=true with no certificate makes a self-signed one for this machine', () => {
      assert.match(tlsServer.banner, /MCP endpoint +https:\/\/localhost:/);
      assert.match(tlsServer.banner, /HTTPS +self-signed certificate .* \(created now\)/);
      fingerprint = /SHA-256 ([0-9A-F:]+)/.exec(tlsServer.banner)[1];
      const x509 = new X509Certificate(fs.readFileSync(certFile));
      assert.equal(x509.ca, false);
      assert.ok(x509.verify(x509.publicKey));
      assert.equal(x509.checkHost('localhost'), 'localhost');
      assert.equal(x509.checkIP('127.0.0.1'), '127.0.0.1');
      assert.equal(x509.checkIP('::1'), '::1');
      assert.deepEqual(x509.keyUsage, ['1.3.6.1.5.5.7.3.1']);
      assert.ok(fs.existsSync(keyFile));
    });
    await check('an MCP client that trusts the certificate works over HTTPS, and links are https', async () => {
      const result = await client(`https://localhost:${tlsPort}/mcp`);
      assert.match(result.link, /^https:\/\/localhost:/);
      assert.equal(result.status, 200);
      assert.match(result.type, /image\/svg\+xml/);
    });
    await check('a client that does not trust it is refused', async () => {
      const err = await fetch(`https://localhost:${tlsPort}/health`).then(() => null, (e) => e);
      assert.ok(err, 'fetch should fail');
      assert.match(String(err.cause?.code), /SELF_SIGNED|UNABLE_TO_VERIFY/);
    });
  } finally {
    tlsServer.kill();
  }
  await check('a restart reuses the certificate', async () => {
    await new Promise((r) => setTimeout(r, 300));
    tlsServer = await startServer({ listenPort: tlsPort, env });
    tlsServer.kill();
    assert.doesNotMatch(tlsServer.banner, /created now/);
    assert.equal(/SHA-256 ([0-9A-F:]+)/.exec(tlsServer.banner)[1], fingerprint);
  });
  await check('make-cert --force replaces it; a certificate without its key stops the server', async () => {
    const made = await runCommand(['make-cert', '--cert', certFile, '--key', keyFile, '--force']);
    assert.equal(made.code, 0, made.stderr);
    assert.match(made.stderr, /Created self-signed certificate/);
    assert.notEqual(/SHA-256 fingerprint: (\S+)/.exec(made.stderr)[1], fingerprint);
    fs.rmSync(keyFile);
    const res = await runCommand(['--port', String(tlsPort)], env);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /but not the key/);
  });
  if (outAt < 0) fs.rmSync(tlsDir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
console.log(`charts: ${chartsDir}`);
process.exit(failures ? 1 : 0);
