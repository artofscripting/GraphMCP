// Where the app lives and the files it reads at run time: the browser-side
// renderers inlined into chart pages, Chart.js (for the CDN integrity hash
// and standalone pages), the world outlines and package.json.
//
// In development they are read from disk. The packaged build (build/build.mjs)
// replaces this module with one that carries them inline, so the single
// executable needs nothing beside it except the native canvas library.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/** The folder the app runs from: the project root in development. */
export const APP_ROOT = path.resolve(here, '..');

const chartDist = () => path.dirname(require.resolve('chart.js'));

export const ASSET_PATHS = {
  'render3d.js': () => path.join(here, 'render3d.js'),
  'render2d.js': () => path.join(here, 'render2d.js'),
  'force.js': () => path.join(here, 'force.js'),
  'chart.umd.min.js': () => path.join(chartDist(), 'chart.umd.min.js'),
  'chart.js/package.json': () => path.join(chartDist(), '..', 'package.json'),
  'countries-50m.json': () => require.resolve('world-atlas/countries-50m.json'),
  'countries-110m.json': () => require.resolve('world-atlas/countries-110m.json'),
  'package.json': () => path.join(APP_ROOT, 'package.json'),
};

export function assetText(name) {
  return fs.readFileSync(ASSET_PATHS[name](), 'utf8');
}

export function assetBytes(name) {
  return fs.readFileSync(ASSET_PATHS[name]());
}
