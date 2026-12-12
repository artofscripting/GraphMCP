// Generated charts are written to one directory and served back over HTTP, so
// a tool result can carry a link as well as (or instead of) the content.
//
// Optional encryption at rest: with ENCRYPT_CHARTS on, every chart is written
// as <name>.<format>.enc, sealed with AES-256-GCM, and decrypted only when it
// is served. The 256-bit key comes from CHARTS_KEY (64 hex characters or
// base64) or from a key file (CHARTS_KEY_FILE), which is created on first use.
// Charts written before encryption was turned on stay readable.

import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { APP_ROOT } from './runtime.js';

const projectRoot = APP_ROOT;

export const CHARTS_DIR = path.resolve(process.env.CHARTS_DIR || path.join(projectRoot, 'charts'));
export const KEY_FILE = path.resolve(process.env.CHARTS_KEY_FILE || path.join(path.dirname(CHARTS_DIR), 'charts.key'));

export const CONTENT_TYPES = {
  png: 'image/png',
  svg: 'image/svg+xml; charset=utf-8',
  html: 'text/html; charset=utf-8',
};

// Only names this module could have produced are ever read back from disk.
const FILE_NAME = /^[a-z0-9][a-z0-9-]{0,80}\.(png|svg|html)$/;
const STORED_NAME = /^([a-z0-9][a-z0-9-]{0,80}\.(png|svg|html))(\.enc)?$/;
const ENC = '.enc';

// ---- encryption ---------------------------------------------------------------
//
// File layout: "GMCE" | version 0x01 | 12-byte IV | 16-byte tag | ciphertext.
// The 5-byte header is authenticated as additional data.

const MAGIC = Buffer.from('GMCE\x01', 'latin1');
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class StorageKeyError extends Error {}

const truthy = (value) => /^(1|true|yes|on)$/i.test(String(value ?? '').trim());

let state = null;

/** Parses a 256-bit key written as 64 hex characters or as base64. */
export function parseKey(text, source) {
  const value = String(text ?? '').trim();
  let key = null;
  if (/^[0-9a-f]{64}$/i.test(value)) key = Buffer.from(value, 'hex');
  else if (/^[A-Za-z0-9+/_-]{43}=?$/.test(value)) key = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (!key || key.length !== 32) {
    throw new StorageKeyError(`${source} is not a 256-bit key. Use 64 hex characters (make one with: graph-mcp keygen).`);
  }
  return key;
}

export function generateKey() {
  return randomBytes(32).toString('hex');
}

/**
 * Works out whether new charts are encrypted and loads the key. A key is
 * loaded whenever one is configured, so encrypted charts stay readable even
 * after encryption is turned off for new ones.
 */
export function initStorage({ encrypt = truthy(process.env.ENCRYPT_CHARTS) || process.argv.includes('--encrypt') } = {}) {
  let key = null;
  let keySource = null;
  let createdKey = false;
  if (process.env.CHARTS_KEY) {
    key = parseKey(process.env.CHARTS_KEY, 'CHARTS_KEY');
    keySource = 'CHARTS_KEY';
  } else if (fs.existsSync(KEY_FILE)) {
    key = parseKey(fs.readFileSync(KEY_FILE, 'utf8'), `The key file ${KEY_FILE}`);
    keySource = KEY_FILE;
  } else if (encrypt) {
    fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
    // 'wx' never overwrites a key another process created in the meantime.
    fs.writeFileSync(KEY_FILE, `${generateKey()}\n`, { flag: 'wx', mode: 0o600 });
    key = parseKey(fs.readFileSync(KEY_FILE, 'utf8'), `The key file ${KEY_FILE}`);
    keySource = KEY_FILE;
    createdKey = true;
  }
  state = { encrypt: Boolean(encrypt), key, keySource, createdKey };
  return { encrypt: state.encrypt, keySource, createdKey };
}

function storage() {
  return state || initStorage();
}

export function encryptBuffer(plain, key) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

export function decryptBuffer(sealed, key) {
  const head = MAGIC.length;
  if (sealed.length < head + IV_BYTES + TAG_BYTES || !sealed.subarray(0, head).equals(MAGIC)) {
    throw new StorageKeyError('Not a graph-mcp encrypted chart.');
  }
  const iv = sealed.subarray(head, head + IV_BYTES);
  const tag = sealed.subarray(head + IV_BYTES, head + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(sealed.subarray(head + IV_BYTES + TAG_BYTES)), decipher.final()]);
  } catch {
    throw new StorageKeyError('The chart could not be decrypted: the key is wrong or the file was changed.');
  }
}

/** The loaded key, or an error that says how to configure one. */
export function requireKey() {
  const { key } = storage();
  if (!key) throw new StorageKeyError(`No key is configured. Set CHARTS_KEY, or put the key in ${KEY_FILE} (or set CHARTS_KEY_FILE).`);
  return key;
}

export function encryptionStatus() {
  const { encrypt, keySource, createdKey } = storage();
  return { encrypt, keySource, createdKey };
}

// ---- files ------------------------------------------------------------------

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

/** Writes a chart and returns its served file name, absolute path, and whether it is encrypted. */
export async function saveChart(content, { format, name }) {
  const { encrypt, key } = storage();
  const file = `${slug(name) || 'chart'}-${randomBytes(4).toString('hex')}.${format}`;
  const plain = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  const filePath = path.join(CHARTS_DIR, encrypt ? file + ENC : file);
  await fs.promises.writeFile(filePath, encrypt ? encryptBuffer(plain, key) : plain);
  return { file, path: filePath, encrypted: encrypt };
}

/** Resolves a requested file name to a path inside the charts directory, or null. */
export function resolveChart(file) {
  if (!FILE_NAME.test(file)) return null;
  return { path: path.join(CHARTS_DIR, file), format: file.slice(file.lastIndexOf('.') + 1) };
}

/**
 * Reads a chart by its served name, decrypting it when it was stored
 * encrypted. Returns { body, format, encrypted } or null when there is none.
 * Throws StorageKeyError when it is encrypted and cannot be decrypted.
 */
export async function readChart(file) {
  const chart = resolveChart(file);
  if (!chart) return null;
  const sealed = await fs.promises.readFile(chart.path + ENC).catch(() => null);
  if (sealed) return { body: decryptBuffer(sealed, requireKey()), format: chart.format, encrypted: true };
  const plain = await fs.promises.readFile(chart.path).catch(() => null);
  return plain ? { body: plain, format: chart.format, encrypted: false } : null;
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
    names.map(async (name) => {
      const match = STORED_NAME.exec(name);
      if (!match) return null;
      const stat = await fs.promises.stat(path.join(CHARTS_DIR, name)).catch(() => null);
      return stat && stat.isFile()
        ? { file: match[1], format: match[2], encrypted: Boolean(match[3]), modified: stat.mtimeMs, bytes: stat.size }
        : null;
    })
  );
  return entries
    .filter(Boolean)
    .sort((a, b) => b.modified - a.modified)
    .slice(0, limit);
}

/** Encrypts every plain chart in the directory in place. Returns the count. */
export async function encryptExisting() {
  const key = requireKey();
  let count = 0;
  for (const name of await fs.promises.readdir(CHARTS_DIR).catch(() => [])) {
    if (!FILE_NAME.test(name)) continue;
    const plainPath = path.join(CHARTS_DIR, name);
    const plain = await fs.promises.readFile(plainPath);
    const tmp = `${plainPath}${ENC}.tmp`;
    await fs.promises.writeFile(tmp, encryptBuffer(plain, key));
    // Check the round trip before the plain copy is removed.
    if (!decryptBuffer(await fs.promises.readFile(tmp), key).equals(plain)) throw new Error(`Round trip failed for ${name}.`);
    await fs.promises.rename(tmp, plainPath + ENC);
    await fs.promises.unlink(plainPath);
    count++;
  }
  return count;
}
