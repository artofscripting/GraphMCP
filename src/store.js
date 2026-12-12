// Generated charts are written to one directory and served back over HTTP, so
// a tool result can carry a link as well as (or instead of) the content.

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { APP_ROOT } from './runtime.js';

const projectRoot = APP_ROOT;

export const CHARTS_DIR = path.resolve(process.env.CHARTS_DIR || path.join(projectRoot, 'charts'));

export const CONTENT_TYPES = {
  png: 'image/png',
  svg: 'image/svg+xml; charset=utf-8',
  html: 'text/html; charset=utf-8',
};

// Only names this module could have produced are ever read back from disk.
const FILE_NAME = /^[a-z0-9][a-z0-9-]{0,80}\.(png|svg|html)$/;

export function ensureChartsDir() {
  fs.mkdirSync(CHARTS_DIR, { recursive: true });
}

function slug(text) {
  return String(text || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/** Writes a chart and returns its file name and absolute path. */
export async function saveChart(content, { format, name }) {
  const file = `${slug(name) || 'chart'}-${randomBytes(4).toString('hex')}.${format}`;
  const filePath = path.join(CHARTS_DIR, file);
  await fs.promises.writeFile(filePath, content);
  return { file, path: filePath };
}

/** Resolves a requested file name to a path inside the charts directory, or null. */
export function resolveChart(file) {
  if (!FILE_NAME.test(file)) return null;
  return { path: path.join(CHARTS_DIR, file), format: file.slice(file.lastIndexOf('.') + 1) };
}

/** Most recent charts first. */
export async function listCharts(limit = 60) {
  let names;
  try {
    names = await fs.promises.readdir(CHARTS_DIR);
  } catch {
    return [];
  }
  const entries = await Promise.all(
    names
      .filter((name) => FILE_NAME.test(name))
      .map(async (name) => {
        const stat = await fs.promises.stat(path.join(CHARTS_DIR, name)).catch(() => null);
        return stat ? { file: name, format: name.slice(name.lastIndexOf('.') + 1), modified: stat.mtimeMs, bytes: stat.size } : null;
      })
  );
  return entries
    .filter(Boolean)
    .sort((a, b) => b.modified - a.modified)
    .slice(0, limit);
}
