// @qedfy/guard/preload — OPT-IN only:  NODE_OPTIONS="--import @qedfy/guard/preload"  or  npx qedfy-run <command>.
// Nothing is installed into site-packages / node_modules hooks; importing this module is the only switch.
// It wraps globalThis.fetch once (idempotent) and enforces two rules before a byte leaves the process:
//   1. /v1/call on a qedfy.com host only as https://api.qedfy.com/v1/call (K07; other paths and hosts untouched);
//   2. mutating JSON-RPC (eth_sendRawTransaction, eth_sendTransaction, eth_sendBundle, private-tx and Solana
//      sendTransaction/sendBundle): QEDFY_GUARD=strict refuses them unless the send was decided by
//      withQedfyGuard / createQedfyTransport (which runs it inside the registered approval context);
//      QEDFY_GUARD=audit (default) only writes one JSON line to stderr; QEDFY_GUARD=off disables rule 2.
// Covers fetch-based clients (viem http transport, undici). It does not sponsor gas and does not sign anything.
import { AsyncLocalStorage } from 'node:async_hooks';
import { assertCallUrl } from '../shield/m4call01_codec.mjs';

export const MUTATING = Object.freeze(['eth_sendRawTransaction', 'eth_sendRawTransactionSync', 'eth_sendTransaction', 'wallet_sendTransaction',
  'eth_sendBundle', 'eth_sendPrivateTransaction', 'eth_sendPrivateRawTransaction', 'mev_sendBundle', 'sendTransaction', 'sendBundle']);
const MUT = new Set(MUTATING);
const KEY = Symbol.for('qedfy.guard.approved');
const WRAPPED = Symbol.for('qedfy.guard.preload');

export class QedfyPreloadBlocked extends Error {
  constructor(code, detail) { super(`QEDFY preload: ${code}${detail ? `: ${detail}` : ''}`); this.name = 'QedfyPreloadBlocked'; this.code = code; }
}
export const mode = () => {
  const m = String(globalThis.process?.env?.QEDFY_GUARD ?? 'audit').toLowerCase();
  return m === 'strict' || m === 'off' ? m : 'audit';
};
const als = globalThis[KEY] instanceof AsyncLocalStorage ? globalThis[KEY] : new AsyncLocalStorage();
if (!(globalThis[KEY] instanceof AsyncLocalStorage)) Object.defineProperty(globalThis, KEY, { value: als, configurable: false, writable: false });

function urlOf(input) {
  try { return new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url); } catch { return null; }
}
function rpcMethods(body) {
  let text;
  if (typeof body === 'string') text = body;
  else if (body instanceof Uint8Array) text = Buffer.from(body).toString('utf8');
  else return [];
  if (text.length > 1 << 20) return [];
  let j; try { j = JSON.parse(text); } catch { return []; }   // methods only; amounts are never read here
  return (Array.isArray(j) ? j : [j]).map((x) => (x && typeof x === 'object' ? x.method : undefined)).filter((m) => typeof m === 'string');
}
export function inspect(input, init) {
  const u = urlOf(input);
  if (u && /(^|\.)qedfy\.com$/i.test(u.hostname) && /\/v1\/call\/?$/.test(u.pathname)) {
    try { assertCallUrl(u.href); } catch { throw new QedfyPreloadBlocked('CALL_URL_REFUSED', u.href); }
  }
  const hit = rpcMethods(init?.body).filter((m) => MUT.has(m));
  if (hit.length === 0 || mode() === 'off' || als.getStore() === true) return { ok: true };
  if (mode() === 'strict') throw new QedfyPreloadBlocked('UNGUARDED_SEND', `${hit.join(',')} → ${u ? u.host : '?'}; route it through withQedfyGuard`);
  try { process.stderr.write(`${JSON.stringify({ qedfy: 'preload', mode: 'audit', unguarded: hit, host: u ? u.host : null })}\n`); } catch { /* stderr closed */ }
  return { ok: true, audit: hit };
}
export function install() {
  const f = globalThis.fetch;
  if (typeof f !== 'function' || f[WRAPPED]) return false;
  const guarded = async function qedfyGuardedFetch(input, init) {
    inspect(input, init);   // a body inside a Request object is not read (viem/undici pass init)
    return f.call(this, input, init);
  };
  Object.defineProperty(guarded, WRAPPED, { value: true });
  globalThis.fetch = guarded;
  return true;
}
export const approvedContext = als;
install();
