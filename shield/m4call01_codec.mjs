// QEDFY / M4: канонический JSON (integer-only) и квитанция M4CALL01 (332 байта).
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';

export class M4Error extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'M4Error';
    this.code = code;
    this.detail = detail;
  }
}
export function fail(code, detail) { throw new M4Error(code, detail); }

export const MAX_INT = 2n ** 62n - 1n;
export const QEDFY = Object.freeze({
  CALL_URL: 'https://api.qedfy.com/v1/call',
  SAFE_CHECK_URL: 'https://api.qedfy.com/v1/gate/safe-check',
  MCP_URL: 'https://api.qedfy.com/mcp',
  SITE_URL: 'https://qedfy.com',
  CHAIN_ID: 8453n,
  NETWORK: 'eip155:8453',
  USDC: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  SAFE: '0x06ff39b10ac09d48f391aadec277b6e093676826',
  PRICE_ATOMS: 250000n,
  ISSUER_HEX: 'ad284d1b606fcef165989ade94f4ad4c62bcb0f303b9d1dec7b42fe2ec10a660',
});
export const UNITS = Object.freeze(['USDC_micro', 'token_budget', 'tool_call_quota']);
export const VERDICT = Object.freeze({ ALLOW: 1, BLOCK: 2, INVALID: 3 });
export const BODY_LEN = 268;
export const RECEIPT_LEN = 332;
// Единственное место, где задан домен подписи: 10 байт ASCII + один нулевой байт.
export const SIGN_DOMAIN = Buffer.from('M4-CALL-v1\0', 'latin1');
const MAGIC = Buffer.concat([Buffer.from('M4-CALL-v1', 'latin1'), Buffer.alloc(6)]);
const MAX_DEPTH = 32;

// Любой вызов /v1/call мимо поддомена api. — отказ до отправки денег.
export function assertCallUrl(url) {
  if (url !== QEDFY.CALL_URL) fail('CALL_URL_REFUSED', String(url));
  return url;
}

export function sha256(bytes) { return createHash('sha256').update(bytes).digest(); }
export function sha256Hex(bytes) { return sha256(bytes).toString('hex'); }

export function hexBytes(hex, len, code = 'HEX_INVALID') {
  const h = typeof hex === 'string' && hex.startsWith('0x') ? hex.slice(2) : hex;
  if (typeof h !== 'string' || !/^[0-9a-fA-F]*$/.test(h) || h.length !== len * 2) fail(code, `need ${len} bytes`);
  return Buffer.from(h, 'hex');
}
export function normAddress(a) { return `0x${hexBytes(a, 20, 'ADDRESS_INVALID').toString('hex')}`; }

// Деньги и квоты: BigInt либо безопасное целое; дробное и чужой тип отвергаются.
export function toInt(v, lo = 0n, hi = MAX_INT, code = 'INT_RANGE') {
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v) || Object.is(v, -0)) fail('INT_FLOAT', String(v));
    v = BigInt(v);
  }
  if (typeof v !== 'bigint') fail('INT_TYPE', typeof v);
  if (v < lo || v > hi) fail(code, String(v));
  return v;
}

function encodeString(s) {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 0x7f) fail('JSON_NON_ASCII');
  return JSON.stringify(s);
}
export function isRecord(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === null || p === Object.prototype;
}
export function canonicalJson(v, depth = 0) {
  if (depth > MAX_DEPTH) fail('JSON_DEPTH');
  if (v === null) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'string') return encodeString(v);
  if (typeof v === 'number' || typeof v === 'bigint') return toInt(v, -MAX_INT, MAX_INT, 'JSON_INT_RANGE').toString();
  if (Array.isArray(v)) return `[${Array.from(v, (x) => canonicalJson(x, depth + 1)).join(',')}]`;
  if (isRecord(v)) {
    if (Object.getOwnPropertySymbols(v).length) fail('JSON_TYPE', 'symbol key');
    return `{${Object.keys(v).sort().map((k) => `${encodeString(k)}:${canonicalJson(v[k], depth + 1)}`).join(',')}}`;
  }
  return fail('JSON_TYPE', typeof v);
}
export function canonicalBytes(v) { return Buffer.from(canonicalJson(v), 'latin1'); }

// Строгий разбор: целые -> BigInt; дубли ключей, дробные, экспоненты, NaN и -0 запрещены.
export function parseStrictJson(input) {
  const s = typeof input === 'string' ? input : Buffer.from(input).toString('latin1');
  for (let k = 0; k < s.length; k++) if (s.charCodeAt(k) >= 0x7f) fail('JSON_NON_ASCII');
  let i = 0;
  const ws = () => { while (i < s.length && ' \t\n\r'.includes(s[i])) i++; };
  const str = () => {
    const m = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (!r) fail('JSON_SYNTAX', `string at ${i}`);
    i = m.lastIndex;
    const out = JSON.parse(r[0]);
    for (let k = 0; k < out.length; k++) if (out.charCodeAt(k) >= 0x7f) fail('JSON_NON_ASCII');
    return out;
  };
  const num = () => {
    const m = /-?[0-9]+/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (!r) fail('JSON_SYNTAX', `value at ${i}`);
    i = m.lastIndex;
    if (i < s.length && '.eE'.includes(s[i])) fail('JSON_FLOAT');
    if (/^-?0[0-9]/.test(r[0]) || r[0] === '-0') fail('JSON_SYNTAX', 'integer form');
    if (r[0].length > 20) fail('JSON_INT_RANGE');
    const n = BigInt(r[0]);
    if (n > MAX_INT || n < -MAX_INT) fail('JSON_INT_RANGE');
    return n;
  };
  const val = (depth) => {
    if (depth > MAX_DEPTH) fail('JSON_DEPTH');
    ws();
    const c = s[i];
    if (c === '"') return str();
    if (c === '[') {
      i++; const out = []; ws();
      if (s[i] === ']') { i++; return out; }
      for (;;) {
        out.push(val(depth + 1)); ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === ']') { i++; return out; }
        fail('JSON_SYNTAX', `array at ${i}`);
      }
    }
    if (c === '{') {
      i++; const out = Object.create(null); ws();
      if (s[i] === '}') { i++; return out; }
      for (;;) {
        ws(); const k = str(); ws();
        if (s[i] !== ':') fail('JSON_SYNTAX', `colon at ${i}`);
        i++;
        if (Object.hasOwn(out, k)) fail('JSON_DUPLICATE_KEY', k);
        out[k] = val(depth + 1); ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === '}') { i++; return out; }
        fail('JSON_SYNTAX', `object at ${i}`);
      }
    }
    for (const [w, x] of [['true', true], ['false', false], ['null', null]]) if (s.startsWith(w, i)) { i += w.length; return x; }
    return num();
  };
  const out = val(0);
  ws();
  if (i !== s.length) fail('JSON_SYNTAX', 'trailing bytes');
  return out;
}
export function parseCanonicalJson(input) {
  const v = parseStrictJson(input);
  const got = typeof input === 'string' ? input : Buffer.from(input).toString('latin1');
  if (canonicalJson(v) !== got) fail('JSON_NOT_CANONICAL');
  return v;
}

export function encodeReceiptBody(f) {
  const b = Buffer.alloc(BODY_LEN);
  const u64 = (v, at) => b.writeBigUInt64BE(toInt(v, 0n, 2n ** 64n - 1n), at);
  MAGIC.copy(b, 0);
  u64(f.chain_id, 16);
  hexBytes(f.req_sha256, 32).copy(b, 24);
  hexBytes(f.res_sha256, 32).copy(b, 56);
  hexBytes(f.issuer_pubkey, 32).copy(b, 88);
  hexBytes(f.payer_evm, 20).copy(b, 120);
  hexBytes(f.settlement_tx_hash, 32).copy(b, 140);
  u64(f.block_number, 172);
  hexBytes(f.block_hash, 32).copy(b, 180);
  u64(f.amount_atoms, 212);
  u64(f.issued_unix_s, 220);
  b.writeUInt8(f.settlement_status, 228);
  b.writeUInt8(f.verdict_code, 229);
  hexBytes(f.policy_digest, 32).copy(b, 236);
  return b;
}
export function decodeReceipt(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== RECEIPT_LEN) fail('RECEIPT_LENGTH');
  const b = Buffer.from(bytes);
  if (!b.subarray(0, 16).equals(MAGIC)) fail('RECEIPT_MAGIC');
  if (!b.subarray(230, 236).equals(Buffer.alloc(6))) fail('RECEIPT_RESERVED');
  const hex = (a, z) => b.subarray(a, z).toString('hex');
  return Object.freeze({
    chain_id: b.readBigUInt64BE(16),
    req_sha256: hex(24, 56),
    res_sha256: hex(56, 88),
    issuer_pubkey: hex(88, 120),
    payer_evm: `0x${hex(120, 140)}`,
    settlement_tx_hash: `0x${hex(140, 172)}`,
    block_number: b.readBigUInt64BE(172),
    block_hash: `0x${hex(180, 212)}`,
    amount_atoms: b.readBigUInt64BE(212),
    issued_unix_s: b.readBigUInt64BE(220),
    settlement_status: b[228],
    verdict_code: b[229],
    policy_digest: hex(236, 268),
    signature: hex(268, 332),
    receipt_sha256: sha256Hex(b),
  });
}
export function ed25519Verify(pubHex, message, signature) {
  try {
    const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), hexBytes(pubHex, 32)]);
    return edVerify(null, message, createPublicKey({ key: der, format: 'der', type: 'spki' }), signature);
  } catch { return false; }
}
// Боевой ключ доверен всегда; любой другой — только флаг И явный список в вызове.
export function assertTrustedIssuer(pubHex, { trustedIssuers = [], allowSyntheticIssuer = false } = {}) {
  if (pubHex === QEDFY.ISSUER_HEX) return;
  if (allowSyntheticIssuer === true && trustedIssuers.includes(pubHex)) return;
  fail('ISSUER_NOT_TRUSTED', pubHex);
}
export function verifyReceipt(bytes, opts = {}) {
  const r = decodeReceipt(bytes);
  assertTrustedIssuer(r.issuer_pubkey, opts);
  const b = Buffer.from(bytes);
  if (!ed25519Verify(r.issuer_pubkey, Buffer.concat([SIGN_DOMAIN, b.subarray(0, BODY_LEN)]), b.subarray(BODY_LEN))) fail('RECEIPT_SIGNATURE');
  if (r.chain_id !== QEDFY.CHAIN_ID) fail('RECEIPT_CHAIN', String(r.chain_id));
  if (r.amount_atoms !== QEDFY.PRICE_ATOMS) fail('RECEIPT_AMOUNT', String(r.amount_atoms));
  if (r.settlement_status !== 1) fail('RECEIPT_NOT_SETTLED');
  if (!opts.requestBytes || !opts.resultBytes) fail('RECEIPT_CONTEXT_MISSING');
  if (sha256Hex(opts.requestBytes) !== r.req_sha256) fail('RECEIPT_REQ_MISMATCH');
  if (sha256Hex(opts.resultBytes) !== r.res_sha256) fail('RECEIPT_RES_MISMATCH');
  if (r.verdict_code !== VERDICT.ALLOW) fail('RECEIPT_VERDICT', String(r.verdict_code));
  return r;
}
