// HTTPS for the MCP server. With TLS on, the server uses the certificate and
// key in TLS_CERT_FILE / TLS_KEY_FILE (PEM). When neither file exists it makes
// a self-signed certificate for this machine (localhost, 127.0.0.1, ::1 and
// the computer name) and saves it there, so the next start reuses it. A
// self-signed certificate that is about to expire is replaced; one you supply
// is never touched.
//
// The certificate is built here (a small DER writer plus node:crypto), so no
// extra dependency or OpenSSL install is needed: ECDSA P-256, SHA-256, a
// critical "not a CA" constraint, serverAuth only, and the names as SANs.

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate, createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

export const SELF_SIGNED_NAME = 'Graph MCP (localhost)';
const VALID_DAYS = 825;
const RENEW_DAYS = 30;

export class TlsError extends Error {}

// ---- DER ----------------------------------------------------------------------

function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const octets = (buf) => tlv(0x04, buf);
const bits = (buf) => tlv(0x03, Buffer.from([0]), buf);
const utf8 = (text) => tlv(0x0c, Buffer.from(text, 'utf8'));
const TRUE = Buffer.from([0x01, 0x01, 0xff]);

function oid(dotted) {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function time(date) {
  const iso = date.toISOString();
  const year = date.getUTCFullYear();
  const digits = iso.slice(0, 19).replace(/[-:T]/g, '');
  // UTCTime up to 2049, GeneralizedTime after (RFC 5280 4.1.2.5).
  return year < 2050 ? tlv(0x17, Buffer.from(`${digits.slice(2)}Z`, 'latin1')) : tlv(0x18, Buffer.from(`${digits}Z`, 'latin1'));
}

function ipBytes(ip) {
  if (net.isIPv4(ip)) return Buffer.from(ip.split('.').map(Number));
  if (!net.isIPv6(ip)) return null;
  const [head, tail = ''] = ip.split('::');
  const parts = (s) => (s ? s.split(':') : []);
  const h = parts(head);
  const t = parts(tail);
  const words = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  if (words.length !== 8) return null;
  return Buffer.concat(words.map((w) => { const b = Buffer.alloc(2); b.writeUInt16BE(parseInt(w || '0', 16)); return b; }));
}

const ext = (id, value, critical = false) => seq(oid(id), critical ? TRUE : Buffer.alloc(0), octets(value));

// ---- certificate ----------------------------------------------------------------

/** The names a local certificate should cover. */
export function localNames(extra = []) {
  const names = new Set(['localhost', '127.0.0.1', '::1']);
  const host = os.hostname().toLowerCase();
  if (/^[a-z0-9-]{1,63}$/.test(host)) names.add(host);
  for (const name of extra) {
    const value = String(name || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!value || value === '0.0.0.0' || value === '::') continue;
    if (ipBytes(value) || /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(value)) names.add(value);
  }
  return [...names];
}

/** Makes a self-signed ECDSA P-256 server certificate. Returns PEM strings. */
export function makeSelfSigned({ names = localNames(), days = VALID_DAYS, now = new Date() } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, 16 bytes
  const ecdsaSha256 = seq(oid('1.2.840.10045.4.3.2'));
  const name = seq(set(seq(oid('2.5.4.3'), utf8(SELF_SIGNED_NAME))), set(seq(oid('2.5.4.10'), utf8('Graph MCP'))));
  const notBefore = new Date(now.getTime() - 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
  const san = seq(
    ...names.map((n) => {
      const ip = ipBytes(n);
      return ip ? tlv(0x87, ip) : tlv(0x82, Buffer.from(n, 'latin1'));
    })
  );
  // SubjectPublicKeyInfo ends in the key's BIT STRING; its SHA-1 is the key id.
  const keyId = createHash('sha1').update(spki.subarray(spki.length - 65)).digest();
  const extensions = seq(
    ext('2.5.29.19', seq(), true), // basicConstraints: not a CA
    ext('2.5.29.15', Buffer.from([0x03, 0x02, 0x07, 0x80]), true), // keyUsage: digitalSignature
    ext('2.5.29.37', seq(oid('1.3.6.1.5.5.7.3.1'))), // extKeyUsage: serverAuth
    ext('2.5.29.17', san), // subjectAltName
    ext('2.5.29.14', octets(keyId)) // subjectKeyIdentifier
  );
  const tbs = seq(tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, serial), ecdsaSha256, name, seq(time(notBefore), time(notAfter)), name, spki, tlv(0xa3, extensions));
  const signature = sign('sha256', tbs, { key: privateKey, dsaEncoding: 'der' });
  const der = seq(tbs, ecdsaSha256, bits(signature));
  const certPem = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  return { certPem, keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

const isOurs = (x509) => x509.subject.includes(`CN=${SELF_SIGNED_NAME}`) && x509.subject === x509.issuer;
const daysLeft = (x509) => (Date.parse(x509.validTo) - Date.now()) / 86400000;

function writeCert(certFile, keyFile, names) {
  const { certPem, keyPem } = makeSelfSigned({ names });
  fs.mkdirSync(path.dirname(certFile), { recursive: true });
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, keyPem, { mode: 0o600 });
  fs.writeFileSync(certFile, certPem);
  return { cert: certPem, key: keyPem };
}

/**
 * Loads the certificate and key, making (or renewing) a self-signed pair when
 * there is none. Returns what the HTTPS server needs plus a description.
 */
export function loadTls({ certFile, keyFile, names = localNames(), force = false }) {
  const haveCert = fs.existsSync(certFile);
  const haveKey = fs.existsSync(keyFile);
  if (haveCert !== haveKey && !force) {
    throw new TlsError(`Found ${haveCert ? `the certificate ${certFile} but not the key ${keyFile}` : `the key ${keyFile} but not the certificate ${certFile}`}. Supply both, or remove the one there to get a self-signed pair.`);
  }
  let pair;
  let created = false;
  if (!haveCert || force) {
    pair = writeCert(certFile, keyFile, names);
    created = true;
  } else {
    pair = { cert: fs.readFileSync(certFile, 'utf8'), key: fs.readFileSync(keyFile, 'utf8') };
    let x509;
    try {
      x509 = new X509Certificate(pair.cert);
      createPrivateKey(pair.key);
    } catch (err) {
      throw new TlsError(`Could not read the certificate or key (PEM files, key without a passphrase): ${err.message}`);
    }
    if (!x509.checkPrivateKey(createPrivateKey(pair.key))) throw new TlsError(`The key ${keyFile} does not belong to the certificate ${certFile}.`);
    if (isOurs(x509) && daysLeft(x509) < RENEW_DAYS) {
      pair = writeCert(certFile, keyFile, names);
      created = true;
    }
  }
  const x509 = new X509Certificate(pair.cert);
  return {
    cert: pair.cert,
    key: pair.key,
    certFile,
    keyFile,
    created,
    selfSigned: x509.subject === x509.issuer,
    expired: daysLeft(x509) < 0,
    validTo: new Date(x509.validTo).toISOString().slice(0, 10),
    names: x509.subjectAltName || '',
    fingerprint: x509.fingerprint256,
  };
}
