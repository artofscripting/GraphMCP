// Packaged Windows build:
//
//   src/ --tsc--> dist/ --esbuild--> out/bundle/graph-mcp.cjs (one CommonJS file)
//       --node --build-sea--> out/app/graph-mcp.exe (Node single executable)
//       + native canvas library + WinSW service wrapper
//       --Inno Setup--> out/setup/GraphMCP-Setup-<version>.exe
//
//   npm run build                 everything (skips the steps whose tools are missing)
//   npm run build -- --no-setup   stop after the executable and service files
//
// Tools that are not npm packages:
//   WinSW   build/tools/WinSW.exe, or WINSW_PATH
//   Inno    ISCC.exe on PATH, in the default install folder, or ISCC_PATH

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const args = new Set(process.argv.slice(2));
const out = (...p) => path.join(root, 'out', ...p);
const dist = (...p) => path.join(root, 'dist', ...p);

function step(name) {
  console.log(`\n== ${name}`);
}
function run(cmd, argv, opts = {}) {
  console.log(`> ${path.basename(cmd)} ${argv.join(' ')}`);
  execFileSync(cmd, argv, { stdio: 'inherit', cwd: root, ...opts });
}
const mb = (file) => (fs.statSync(file).size / 1024 / 1024).toFixed(1) + ' MB';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  console.error('This build makes a Windows x64 executable and must run on Windows x64.');
  process.exit(1);
}

// ---- 1. tsc: src -> dist ---------------------------------------------------------
step('1/5 tsc: src -> dist');
fs.rmSync(dist(), { recursive: true, force: true });
run(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.build.json']);

// ---- 2. esbuild: dist -> one CommonJS bundle ----------------------------------------
step('2/5 esbuild: dist -> out/bundle/graph-mcp.cjs');
fs.rmSync(out(), { recursive: true, force: true });
fs.mkdirSync(out('bundle'), { recursive: true });

// The files the server reads at run time go inside the bundle, replacing
// runtime.js (see src/runtime.js).
const chartDist = path.dirname(require.resolve('chart.js'));
const assets = {
  'render3d.js': fs.readFileSync(dist('render3d.js'), 'utf8'),
  'render2d.js': fs.readFileSync(dist('render2d.js'), 'utf8'),
  'force.js': fs.readFileSync(dist('force.js'), 'utf8'),
  'chart.js/package.json': fs.readFileSync(path.join(chartDist, '..', 'package.json'), 'utf8'),
  'countries-50m.json': fs.readFileSync(require.resolve('world-atlas/countries-50m.json'), 'utf8'),
  'countries-110m.json': fs.readFileSync(require.resolve('world-atlas/countries-110m.json'), 'utf8'),
  'package.json': JSON.stringify({ name: pkg.name, version: pkg.version }),
};
// Chart.js is kept byte-exact (its hash pins the CDN copy), so it goes in as base64.
const chartB64 = fs.readFileSync(path.join(chartDist, 'chart.umd.min.js')).toString('base64');

const runtimeModule = `
import path from 'node:path';
const ASSETS = ${JSON.stringify(assets)};
const CHART_B64 = ${JSON.stringify(chartB64)};
function inSea() {
  try { return require('node:sea').isSea(); } catch { return false; }
}
// The executable's folder, or the bundle's when it is run with node.
export const APP_ROOT = inSea() ? path.dirname(process.execPath) : __dirname;
export const ASSET_PATHS = {};
export function assetBytes(name) {
  if (name === 'chart.umd.min.js') return Buffer.from(CHART_B64, 'base64');
  return Buffer.from(assetText(name), 'utf8');
}
export function assetText(name) {
  if (name === 'chart.umd.min.js') return assetBytes(name).toString('utf8');
  const text = ASSETS[name];
  if (text == null) throw new Error('Asset not bundled: ' + name);
  return text;
}
`;

const inlineAssets = {
  name: 'inline-runtime-assets',
  setup(build) {
    build.onLoad({ filter: /[\\/]dist[\\/]runtime\.js$/ }, () => ({ contents: runtimeModule, loader: 'js', resolveDir: dist() }));
  },
};

// Inside a single executable, the plain require() only loads Node's built-in
// modules. The banner swaps in one that resolves from disk (next to the exe),
// and points the canvas binding at the native library shipped in native/.
const banner = `
var require = require('node:module').createRequire((function () { try { return require('node:sea').isSea(); } catch (e) { return false; } })() ? process.execPath : __filename);
(function () {
  var path = require('node:path');
  var fs = require('node:fs');
  var base = (function () { try { return require('node:sea').isSea(); } catch (e) { return false; } })() ? path.dirname(process.execPath) : __dirname;
  var lib = path.join(base, 'native', 'skia.win32-x64-msvc.node');
  if (!process.env.NAPI_RS_NATIVE_LIBRARY_PATH && fs.existsSync(lib)) process.env.NAPI_RS_NATIVE_LIBRARY_PATH = lib;
})();
`;

const result = await esbuild.build({
  entryPoints: [dist('server.js')],
  outfile: out('bundle', 'graph-mcp.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // The native canvas library stays a separate file (native/), loaded at run time.
  external: ['*.node', '@napi-rs/canvas-*'],
  plugins: [inlineAssets],
  banner: { js: banner.trim() },
  legalComments: 'eof',
  logLevel: 'warning',
  metafile: true,
});
console.log(`bundle ${mb(out('bundle', 'graph-mcp.cjs'))} from ${Object.keys(result.metafile.inputs).length} files`);

// The native canvas library (and its ICU data) next to the bundle, so the
// bundle also runs with plain node for testing.
const nativeDir = path.dirname(require.resolve('@napi-rs/canvas-win32-x64-msvc/package.json'));
function copyNative(target) {
  fs.mkdirSync(target, { recursive: true });
  for (const f of fs.readdirSync(nativeDir)) {
    if (f.endsWith('.node') || f.endsWith('.dat')) fs.copyFileSync(path.join(nativeDir, f), path.join(target, f));
  }
}
copyNative(out('bundle', 'native'));

// ---- 3. Node single executable ----------------------------------------------------------
step('3/5 node --build-sea: bundle -> out/app/graph-mcp.exe');
fs.mkdirSync(out('app'), { recursive: true });
const seaConfig = out('bundle', 'sea-config.json');
fs.writeFileSync(
  seaConfig,
  JSON.stringify({ main: out('bundle', 'graph-mcp.cjs'), output: out('app', 'graph-mcp.exe'), disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false }, null, 2)
);
run(process.execPath, ['--build-sea', seaConfig]);
copyNative(out('app', 'native'));
fs.copyFileSync(path.join(root, 'README.md'), out('app', 'README.md'));
console.log(`graph-mcp.exe ${mb(out('app', 'graph-mcp.exe'))}`);

// ---- 4. WinSW service wrapper --------------------------------------------------------------
step('4/5 WinSW service wrapper');
const winsw = process.env.WINSW_PATH || path.join(root, 'build', 'tools', 'WinSW.exe');
let haveWinsw = fs.existsSync(winsw);
if (haveWinsw) {
  fs.copyFileSync(winsw, out('app', 'graph-mcp-service.exe'));
  // The port is filled in by the installer; 8555 when the files are used by hand.
  const xml = fs.readFileSync(path.join(root, 'build', 'service', 'graph-mcp-service.xml'), 'utf8').replace(/__PORT__/g, '8555').replace(/__SCHEME__/g, 'http').replace(/__VERSION__/g, pkg.version);
  fs.writeFileSync(out('app', 'graph-mcp-service.xml'), xml);
  console.log('graph-mcp-service.exe + graph-mcp-service.xml');
} else {
  console.log(`Skipped: WinSW not found at ${winsw}. Put WinSW.exe there (or set WINSW_PATH) to build the service and installer.`);
}

// ---- 5. Inno Setup -----------------------------------------------------------------------------
step('5/5 Inno Setup: out/setup/GraphMCP-Setup-' + pkg.version + '.exe');
function findIscc() {
  const candidates = [
    process.env.ISCC_PATH,
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Inno Setup 6', 'ISCC.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  ].filter(Boolean);
  const found = candidates.find((c) => fs.existsSync(c));
  if (found) return found;
  try {
    return execFileSync('where', ['iscc'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim() || null;
  } catch {
    return null;
  }
}
const iscc = findIscc();
if (args.has('--no-setup')) console.log('Skipped (--no-setup).');
else if (!haveWinsw) console.log('Skipped: the installer needs the WinSW service wrapper (step 4).');
else if (!iscc) console.log('Skipped: Inno Setup (ISCC.exe) not found. Install Inno Setup 6 or set ISCC_PATH.');
else {
  run(iscc, [`/DAppVersion=${pkg.version}`, `/DSourceDir=${out('app')}`, `/DOutputDir=${out('setup')}`, '/Qp', path.join(root, 'build', 'installer', 'graph-mcp.iss')]);
  // ISCC's quiet mode leaves its progress line without a newline.
  process.stdout.write('\n');
  const setup = out('setup', `GraphMCP-Setup-${pkg.version}.exe`);
  console.log(`setup ${mb(setup)}: ${setup}`);
}
console.log('\nDone.');
