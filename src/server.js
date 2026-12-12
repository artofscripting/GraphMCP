#!/usr/bin/env node
// graph-mcp: an MCP server over Streamable HTTP that draws Chart.js charts.
//
//   POST /mcp            the MCP endpoint (stateless JSON-RPC)
//   GET  /charts/<file>  a generated chart
//   GET  /               gallery of recent charts and connection details
//   GET  /health         liveness check

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createChartServer, SERVER_INFO, TOOL_NAMES } from './tools.js';
import { initFonts } from './render.js';
import {
  CHARTS_DIR,
  CONTENT_TYPES,
  StorageKeyError,
  decryptBuffer,
  encryptExisting,
  ensureChartsDir,
  generateKey,
  initStorage,
  listCharts,
  readChart,
  requireKey,
} from './store.js';
import { TlsError, loadTls, localNames } from './tls.js';

function cliOption(name) {
  const args = process.argv.slice(2);
  const inline = args.find((arg) => arg.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

const PORT = Number(cliOption('port') ?? process.env.PORT ?? 8555);
const HOST = cliOption('host') ?? process.env.HOST ?? '127.0.0.1';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const truthy = (value) => /^(1|true|yes|on)$/i.test(String(value ?? '').trim());
// HTTPS: TLS=true or --tls. Without TLS_CERT_FILE / TLS_KEY_FILE files a
// self-signed certificate is made (see src/tls.js).
const TLS_ON = truthy(process.env.TLS) || process.argv.includes('--tls');
const TLS_DIR = path.join(path.dirname(CHARTS_DIR), 'tls');
const TLS_CERT_FILE = path.resolve(cliOption('cert') ?? process.env.TLS_CERT_FILE ?? path.join(TLS_DIR, 'server.crt'));
const TLS_KEY_FILE = path.resolve(cliOption('key') ?? process.env.TLS_KEY_FILE ?? path.join(TLS_DIR, 'server.key'));
const SCHEME = TLS_ON ? 'https' : 'http';
const certNames = () => localNames([HOST, PUBLIC_URL && new URL(PUBLIC_URL).hostname, ...listed(process.env.ALLOWED_HOSTS)]);

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`Invalid port: ${cliOption('port') ?? process.env.PORT}`);
  process.exit(1);
}

const log = (message) => console.error(`[${new Date().toISOString()}] ${message}`);

// ---- who may talk to the server ---------------------------------------------
//
// Bound to loopback (the default), requests must also be addressed to a
// loopback name. That stops a web page from reaching the server by pointing
// its own domain at 127.0.0.1 (DNS rebinding). Browser requests to /mcp must
// in addition come from a local or explicitly allowed origin.

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const listed = (value) => (value || '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
const allowedHosts = new Set(listed(process.env.ALLOWED_HOSTS));
// Web apps allowed by default to call /mcp from the browser. A browser sends
// only scheme and host as the Origin, so this covers the whole site, e.g.
// https://artofscripting.github.io/AI-Cyber-Operator/standalone.html.
export const DEFAULT_ORIGINS = ['https://artofscripting.github.io'];
const allowedOrigins = new Set([...DEFAULT_ORIGINS, ...listed(process.env.ALLOWED_ORIGINS)]);
if (PUBLIC_URL) {
  try {
    allowedHosts.add(new URL(PUBLIC_URL).hostname.toLowerCase());
  } catch {
    console.error(`PUBLIC_URL is not a valid URL: ${PUBLIC_URL}`);
    process.exit(1);
  }
}
const boundToLoopback = LOOPBACK_NAMES.has(HOST.toLowerCase()) || HOST === '::1';
const checkHost = boundToLoopback || allowedHosts.size > 0;

function hostnameOf(hostHeader) {
  const host = String(hostHeader || '').toLowerCase();
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1);
  return host.split(':')[0];
}

function hostAllowed(req) {
  if (!checkHost) return true;
  const name = hostnameOf(req.headers.host);
  return LOOPBACK_NAMES.has(name) || allowedHosts.has(name);
}

function originAllowed(origin) {
  if (!origin) return true; // not a browser
  try {
    return LOOPBACK_NAMES.has(new URL(origin).hostname) || allowedOrigins.has(origin.toLowerCase());
  } catch {
    return false;
  }
}

// Links in tool results point back at whatever address the client used.
function baseUrlFor(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const host = String(req.headers.host || '');
  return /^[a-z0-9.\-[\]:]+$/i.test(host) ? `${SCHEME}://${host}` : `${SCHEME}://localhost:${PORT}`;
}

// ---- small response helpers -------------------------------------------------

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

function sendJson(res, status, value, headers) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(value), headers);
}

function sendRpcError(res, status, code, message, headers) {
  sendJson(res, status, { jsonrpc: '2.0', error: { code, message }, id: null }, headers);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// ---- routes -----------------------------------------------------------------

async function handleMcp(req, res) {
  const origin = req.headers.origin;
  if (!originAllowed(origin)) return sendRpcError(res, 403, -32000, 'Origin not allowed.');
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    // Chrome asks before a public HTTPS page may call a server on this
    // machine (Private Network Access); allowed origins get a yes.
    if (origin && req.headers['access-control-request-private-network'] === 'true') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID',
      'Access-Control-Max-Age': '86400',
    });
    return res.end();
  }
  if (req.method !== 'POST') {
    // No sessions and no server-initiated messages, so there is nothing to
    // GET or DELETE. Clients treat 405 here as "POST only" and carry on.
    return sendRpcError(res, 405, -32000, 'Method not allowed. Send JSON-RPC requests with POST.', { Allow: 'POST, OPTIONS' });
  }

  let message;
  try {
    message = JSON.parse(await readBody(req));
  } catch (err) {
    if (err.status === 413) return sendRpcError(res, 413, -32600, 'Request body too large.', { Connection: 'close' });
    return sendRpcError(res, 400, -32700, 'Parse error: the request body is not valid JSON.');
  }

  // Stateless: a fresh server and transport per request. Nothing to expire,
  // and a restart never strands a client with a dead session id.
  const mcp = createChartServer({ baseUrl: baseUrlFor(req), log });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close().catch(() => {});
    mcp.close().catch(() => {});
  });
  await mcp.connect(transport);
  await transport.handleRequest(req, res, message);
}

const CHART_CSP = {
  // connect-src lets browser DevTools fetch Chart.js's source map from the
  // same CDN; the page itself makes no requests.
  html: "default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; connect-src https://cdn.jsdelivr.net; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
  svg: "default-src 'none'; style-src 'unsafe-inline'",
};

async function serveChart(req, res, file) {
  let chart;
  try {
    chart = await readChart(file);
  } catch (err) {
    if (!(err instanceof StorageKeyError)) throw err;
    log(`/charts/${file}: ${err.message}`);
    return send(res, 500, 'text/plain; charset=utf-8', 'This chart is encrypted and could not be decrypted with the configured key.');
  }
  if (!chart) return send(res, 404, 'text/plain; charset=utf-8', 'No such chart.');
  const headers = { 'Content-Type': CONTENT_TYPES[chart.format], 'Content-Length': chart.body.length, 'Cache-Control': 'private, max-age=3600' };
  if (CHART_CSP[chart.format]) headers['Content-Security-Policy'] = CHART_CSP[chart.format];
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : chart.body);
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function indexPage(baseUrl) {
  const charts = await listCharts(60);
  const tiles = charts
    .map((chart) => {
      const href = `/charts/${chart.file}`;
      const preview =
        chart.format === 'html'
          ? '<span class="interactive">Interactive chart</span>'
          : `<img src="${href}" alt="" loading="lazy">`;
      return `<a class="tile" href="${href}">${preview}<span class="name">${escapeHtml(chart.file)}${chart.encrypted ? ' · encrypted' : ''}</span></a>`;
    })
    .join('\n');
  const endpoint = escapeHtml(`${baseUrl}/mcp`);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(SERVER_INFO.name)}</title>
<style>
  :root { color-scheme: light dark; --page: #f9f9f9; --surface: #ffffff; --text: #191919; --muted: #666666; --line: #e7e7e7; }
  @media (prefers-color-scheme: dark) { :root { --page: #0b0b0b; --surface: #191919; --text: #efefef; --muted: #9c9c9c; --line: #303030; } }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 40px 24px 64px; background: var(--page); color: var(--text); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 1040px; margin: 0 auto; }
  h1 { font-size: 22px; font-weight: 600; margin: 0 0 4px; }
  h2 { font-size: 15px; font-weight: 600; margin: 40px 0 12px; }
  p { margin: 0 0 12px; color: var(--muted); max-width: 68ch; }
  code, pre { font: 13px/1.5 ui-monospace, "Cascadia Mono", Consolas, monospace; }
  pre { margin: 0 0 12px; padding: 12px 14px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; overflow-x: auto; color: var(--text); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 16px; }
  .tile { display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; color: inherit; text-decoration: none; }
  .tile:hover { border-color: var(--muted); }
  .tile:focus-visible { outline: 2px solid #257de0; outline-offset: 2px; }
  .tile img, .tile .interactive { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: contain; background: #ffffff; }
  .tile .interactive { display: grid; place-items: center; background: var(--page); color: var(--muted); font-size: 13px; }
  .tile .name { padding: 8px 12px; font-size: 12px; color: var(--muted); border-top: 1px solid var(--line); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(SERVER_INFO.name)}</h1>
  <p>An MCP server that draws Chart.js charts as PNG, SVG or interactive HTML. Version ${escapeHtml(SERVER_INFO.version)}, ${TOOL_NAMES.length} tools.</p>
  <h2>Connect a client</h2>
  <p>Point any MCP client that speaks Streamable HTTP at this endpoint:</p>
  <pre>${endpoint}</pre>
  <p>For Claude Code:</p>
  <pre>claude mcp add --transport http graph ${endpoint}</pre>
  <h2>Recent charts</h2>
  ${charts.length ? `<div class="grid">\n${tiles}\n</div>` : '<p>Nothing yet. Charts appear here as tools are called.</p>'}
</main>
</body>
</html>
`;
}

async function handle(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!hostAllowed(req)) return send(res, 403, 'text/plain; charset=utf-8', 'Host not allowed.');

  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/mcp') return handleMcp(req, res);

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed.', { Allow: 'GET, HEAD' });
  }
  if (pathname === '/health') return sendJson(res, 200, { status: 'ok', ...SERVER_INFO });
  if (pathname === '/') {
    return send(res, 200, 'text/html; charset=utf-8', await indexPage(baseUrlFor(req)), {
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      'Cache-Control': 'no-store',
    });
  }
  if (pathname.startsWith('/charts/')) return serveChart(req, res, pathname.slice('/charts/'.length));
  return send(res, 404, 'text/plain; charset=utf-8', 'Not found.');
}

// ---- commands ---------------------------------------------------------------
//
//   graph-mcp keygen                      print a new 256-bit key
//   graph-mcp encrypt-existing            encrypt the plain charts already saved
//   graph-mcp decrypt <file.enc> [out]    write a decrypted copy (stdout if no out)
//   graph-mcp make-cert [--cert f] [--key f] [--force]
//                                         make the self-signed HTTPS certificate now

const COMMANDS = {
  keygen() {
    process.stdout.write(`${generateKey()}\n`);
  },
  async 'encrypt-existing'() {
    const { keySource, createdKey } = initStorage({ encrypt: true });
    const count = await encryptExisting();
    console.error(`${createdKey ? `Created key file ${keySource}.\n` : ''}Encrypted ${count} chart${count === 1 ? '' : 's'} in ${CHARTS_DIR} with the key from ${keySource}.`);
    console.error('Set ENCRYPT_CHARTS=true so new charts are encrypted too.');
  },
  'make-cert'() {
    const tls = loadTls({ certFile: TLS_CERT_FILE, keyFile: TLS_KEY_FILE, names: certNames(), force: process.argv.includes('--force') });
    console.error(`${tls.created ? 'Created' : 'Kept'} ${tls.selfSigned ? 'self-signed ' : ''}certificate ${tls.certFile} (valid to ${tls.validTo}; ${tls.names}).`);
    console.error(`Key: ${tls.keyFile}`);
    console.error(`SHA-256 fingerprint: ${tls.fingerprint}`);
  },
  decrypt(input, output) {
    if (!input) throw new StorageKeyError('Usage: graph-mcp decrypt <file.enc> [output]');
    initStorage({ encrypt: false });
    const plain = decryptBuffer(fs.readFileSync(input), requireKey());
    if (output) fs.writeFileSync(output, plain);
    else process.stdout.write(plain);
  },
};

// ---- start ------------------------------------------------------------------

const [command, ...commandArgs] = process.argv.slice(2);
if (command && !command.startsWith('-')) {
  const pathArgs = commandArgs.filter((arg, i) => !arg.startsWith('--') && !['--cert', '--key'].includes(commandArgs[i - 1]));
  commandArgs.splice(0, commandArgs.length, ...pathArgs);
  const run = COMMANDS[command];
  if (!run) {
    console.error(`Unknown command: ${command}. Commands: ${Object.keys(COMMANDS).join(', ')}.`);
    process.exit(2);
  }
  Promise.resolve()
    .then(() => run(...commandArgs))
    .then(
      () => process.exit(0),
      (err) => {
        console.error(err instanceof StorageKeyError ? err.message : err?.stack || err);
        process.exit(1);
      }
    );
} else {
  start();
}

function start() {
  ensureChartsDir();
  let encryption;
  try {
    encryption = initStorage();
  } catch (err) {
    console.error(err instanceof StorageKeyError ? err.message : `Could not set up chart storage: ${err.message}`);
    process.exit(1);
  }
  let tls = null;
  if (TLS_ON) {
    try {
      tls = loadTls({ certFile: TLS_CERT_FILE, keyFile: TLS_KEY_FILE, names: certNames() });
    } catch (err) {
      console.error(err instanceof TlsError ? err.message : `Could not set up HTTPS: ${err.message}`);
      process.exit(1);
    }
  }
  const fonts = initFonts();

  const onRequest = (req, res) => {
    handle(req, res).catch((err) => {
      log(`${req.method} ${req.url} failed: ${err?.stack || err}`);
      if (!res.headersSent) sendRpcError(res, 500, -32603, 'Internal server error.');
      else res.destroy();
    });
  };
  const httpServer = tls ? https.createServer({ cert: tls.cert, key: tls.key }, onRequest) : http.createServer(onRequest);

  httpServer.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the other process, or start with --port <number>.`);
    } else {
      console.error(`Could not start the server: ${err.message}`);
    }
    process.exit(1);
  });

  httpServer.listen(PORT, HOST, () => {
    const shown = PUBLIC_URL || `${SCHEME}://${boundToLoopback ? 'localhost' : HOST}:${PORT}`;
    console.error(`${SERVER_INFO.name} ${SERVER_INFO.version}`);
    console.error(`  MCP endpoint  ${shown}/mcp`);
    console.error(`  Gallery       ${shown}/`);
    console.error(`  Charts saved  ${CHARTS_DIR}`);
    console.error(
      `  Encryption    ${
        encryption.encrypt
          ? `on, AES-256-GCM, key from ${encryption.keySource}${encryption.createdKey ? ' (created now: back it up)' : ''}`
          : encryption.keySource
            ? `off for new charts (key from ${encryption.keySource} still reads encrypted ones)`
            : 'off'
      }`
    );
    if (tls) {
      console.error(`  HTTPS         ${tls.selfSigned ? 'self-signed ' : ''}certificate ${tls.certFile}${tls.created ? ' (created now)' : ''}, valid to ${tls.validTo}`);
      console.error(`                SHA-256 ${tls.fingerprint}`);
    }
    console.error(`  Font          ${fonts.font ?? 'none found'}`);
    if (tls?.expired) console.error(`\nWarning: the certificate ${tls.certFile} has expired. Clients will refuse it.`);
    if (tls?.selfSigned) {
      console.error(
        `\nThe certificate is self-signed: clients trust it only once it is added to their trust store ` +
          `(Windows: certutil -addstore Root "${tls.certFile}"; Node clients: NODE_EXTRA_CA_CERTS="${tls.certFile}").`
      );
    }
    if (fonts.warning) console.error(`\nWarning: ${fonts.warning}`);
    if (!boundToLoopback) {
      console.error(
        `\nWarning: listening on ${HOST}, so other machines can reach this server and it has no authentication. ` +
          'Keep it on a trusted network or behind a proxy that adds access control.'
      );
    }
  });

  function shutdown() {
    httpServer.close(() => process.exit(0));
    httpServer.closeAllConnections?.();
    setTimeout(() => process.exit(0), 2000).unref();
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
