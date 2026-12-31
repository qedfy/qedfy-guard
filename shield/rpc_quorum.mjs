// Кворум >= 2 независимых RPC на общем finalized-блоке Base.
import { QEDFY, canonicalJson, fail, hexBytes, normAddress } from './m4call01_codec.mjs';

const ATTESTED = new WeakSet();
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isQuorumAttestation(x) { return typeof x === 'object' && x !== null && ATTESTED.has(x); }

// Зависший узел не держит процесс: AbortSignal + гонка с таймером, таймер снимается всегда.
export async function withDeadline(task, timeoutMs) {
  const ac = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { fail('RPC_TIMEOUT', `${timeoutMs} ms`); } catch (e) { reject(e); }
      ac.abort();
    }, timeoutMs);
  });
  const work = Promise.resolve().then(() => task(ac.signal));
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// Один оператор = один голос: a.node.example и b.node.example считаются одним хостом.
export function operatorKey(url) {
  let u;
  try { u = new URL(url); } catch { fail('RPC_URL', String(url)); }
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(host))) fail('RPC_URL', 'https only');
  if (/^[0-9.]+$/.test(host) || host.startsWith('[')) return host;
  return host.split('.').slice(-2).join('.');
}
export function httpProvider(url) {
  operatorKey(url);
  return { url, async request(method, params, signal) {
    const res = await fetch(url, {
      method: 'POST', signal, redirect: 'error', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!res.ok) fail('RPC_HTTP', String(res.status));
    const body = await res.json();
    if (body.error || body.result === undefined) fail('RPC_ERROR');
    return body.result;
  } };
}

function quantity(x) {
  if (typeof x !== 'string' || !/^0x(0|[1-9a-fA-F][0-9a-fA-F]{0,15})$/.test(x)) fail('RPC_QUANTITY');
  return BigInt(x);
}
const hash32 = (x) => `0x${hexBytes(x, 32, 'RPC_HASH').toString('hex')}`;

function safeTransfers(logs) {
  if (!Array.isArray(logs)) fail('RPC_LOGS');
  const out = [];
  for (const l of logs) {
    if (l.removed === true || String(l.address).toLowerCase() !== QEDFY.USDC) continue;
    if (!Array.isArray(l.topics) || l.topics.length !== 3 || String(l.topics[0]).toLowerCase() !== TRANSFER_TOPIC) continue;
    const to = normAddress(`0x${hash32(l.topics[2]).slice(26)}`);
    if (to !== QEDFY.SAFE) continue;
    out.push({ payer: normAddress(`0x${hash32(l.topics[1]).slice(26)}`), amount: BigInt(hash32(l.data)).toString() });
  }
  return out;
}

export async function queryFinalizedQuorum(providers, { txHash, timeoutMs = 4000 }) {
  const need = 2;
  const tx = hash32(txHash);
  const seen = new Set();
  for (const p of providers) {
    const key = operatorKey(p.url);
    if (seen.has(key)) fail('RPC_DUPLICATE_HOST', key);
    seen.add(key);
  }
  if (providers.length < need) fail('RPC_QUORUM_UNAVAILABLE', 'providers');

  const heads = await Promise.allSettled(providers.map((p) => withDeadline(async (signal) => {
    if (quantity(await p.request('eth_chainId', [], signal)) !== QEDFY.CHAIN_ID) fail('RPC_CHAIN');
    const b = await p.request('eth_getBlockByNumber', ['finalized', false], signal);
    return { p, number: quantity(b?.number) };
  }, timeoutMs)));
  const live = heads.filter((h) => h.status === 'fulfilled').map((h) => h.value);
  if (live.length < need) fail('RPC_QUORUM_UNAVAILABLE', `live ${live.length}`);
  // Высота, которую финализированной считают не менее двух узлов.
  live.sort((a, b) => (a.number > b.number ? -1 : a.number < b.number ? 1 : 0));
  const finalized = live[need - 1].number;

  const votes = await Promise.allSettled(live.filter((l) => l.number >= finalized).map(({ p }) => withDeadline(async (signal) => {
    const b = await p.request('eth_getBlockByNumber', [`0x${finalized.toString(16)}`, false], signal);
    if (quantity(b?.number) !== finalized) fail('RPC_BLOCK');
    const r = await p.request('eth_getTransactionReceipt', [tx], signal);
    if (!r) fail('RPC_TX_NOT_FOUND');
    if (hash32(r.transactionHash) !== tx) fail('RPC_TX_MISMATCH');
    return canonicalJson({
      finalized_hash: hash32(b.hash), tx_block_hash: hash32(r.blockHash),
      tx_block_number: quantity(r.blockNumber).toString(), tx_ok: quantity(r.status) === 1n, transfers: safeTransfers(r.logs),
    });
  }, timeoutMs)));
  const tally = new Map();
  for (const v of votes) if (v.status === 'fulfilled') tally.set(v.value, (tally.get(v.value) ?? 0) + 1);
  const ranked = [...tally.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) fail('RPC_QUORUM_UNAVAILABLE', 'votes');
  if (ranked[0][1] < need || (ranked.length > 1 && ranked[1][1] === ranked[0][1])) fail('RPC_QUORUM_DISAGREE');
  const f = JSON.parse(ranked[0][0]);
  const out = Object.freeze({
    finalized_number: finalized, finalized_hash: f.finalized_hash, tx_hash: tx, tx_ok: f.tx_ok,
    tx_block_number: BigInt(f.tx_block_number), tx_block_hash: f.tx_block_hash,
    transfers: Object.freeze(f.transfers.map((t) => Object.freeze({ payer: t.payer, amount: BigInt(t.amount) }))),
    votes: ranked[0][1],
  });
  ATTESTED.add(out);
  return out;
}
