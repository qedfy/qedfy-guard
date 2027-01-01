// Компиляторы четырёх слоёв поверх трёх замороженных доменов ядра.
import { MAX_INT, QEDFY, RECEIPT_LEN, UNITS, canonicalBytes, canonicalJson, fail, isRecord, normAddress, sha256Hex, toInt, verifyReceipt } from './m4call01_codec.mjs';
import { buildTransferTypedData } from './branded_intent.mjs';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const LIMITS = Object.freeze({ BRANCHES: 32, STEPS: 100, NODES: 100, EDGES: 9900, OPS: 512, LEGS: 5 });

function keysExactly(o, required, optional = []) {
  if (!isRecord(o)) fail('GRAPH_SHAPE', 'object expected');
  for (const k of required) if (!Object.hasOwn(o, k)) fail('GRAPH_KEYS', `missing ${k}`);
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) fail('GRAPH_KEYS', `extra ${k}`);
}
function unitOf(u) { if (!UNITS.includes(u)) fail('GRAPH_UNIT', String(u)); return u; }
function idOf(x) { if (typeof x !== 'string' || !ID_RE.test(x) || x === 'SRC' || x === 'SNK') fail('GRAPH_ID', String(x)); return x; }
function listOf(a, lo, hi, what) { if (!Array.isArray(a) || a.length < lo || a.length > hi) fail('GRAPH_LIMIT', what); return a; }
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------- Точные схемы ядра ----------
export function findCycle(nodes, edges) {
  const out = new Map(nodes.map((n) => [n, []]));
  for (const [f, t] of edges) out.get(f).push(t);
  for (const l of out.values()) l.sort(byText);
  const color = new Map();
  for (const start of [...nodes].sort(byText)) {
    if (color.has(start)) continue;
    const path = [start];
    const iters = [0];
    color.set(start, 1);
    while (path.length) {
      const top = path[path.length - 1];
      const next = out.get(top)[iters[iters.length - 1]++];
      if (next === undefined) { color.set(top, 2); path.pop(); iters.pop(); continue; }
      if (color.get(next) === 1) return [...path.slice(path.indexOf(next)), next];
      if (!color.has(next)) { color.set(next, 1); path.push(next); iters.push(0); }
    }
  }
  return null;
}
export function validateGraph(kind, g) {
  if (kind === 'time_reserve_netting') {
    keysExactly(g, ['unit', 'reserve', 'floor', 'scenarios']);
    return {
      unit: unitOf(g.unit), reserve: toInt(g.reserve), floor: toInt(g.floor),
      scenarios: listOf(g.scenarios, 1, LIMITS.BRANCHES, 'scenarios')
        .map((b) => listOf(b, 1, LIMITS.STEPS, 'steps').map((x) => toInt(x, -MAX_INT))),
    };
  }
  if (kind === 'backing_roots') {
    keysExactly(g, ['unit', 'nodes', 'roots', 'demands', 'edges']);
    const nodes = listOf(g.nodes, 1, LIMITS.NODES, 'nodes').map(idOf);
    const known = new Set(nodes);
    if (known.size !== nodes.length) fail('GRAPH_DUPLICATE', 'node');
    const amounts = (o, what) => {
      if (!isRecord(o) || !Object.keys(o).length) fail('GRAPH_LIMIT', what);
      const r = Object.create(null);
      for (const k of Object.keys(o).sort()) { if (!known.has(k)) fail('GRAPH_ID', `${what} ${k}`); r[k] = toInt(o[k]); }
      return r;
    };
    const roots = amounts(g.roots, 'roots');
    const demands = amounts(g.demands, 'demands');
    for (const k of Object.keys(roots)) if (k in demands) fail('GRAPH_OVERLAP', k);
    const seen = new Set();
    const edges = listOf(g.edges, 0, LIMITS.EDGES, 'edges').map((e) => {
      const [f, t, cap] = listOf(e, 3, 3, 'edge');
      if (!known.has(f) || !known.has(t)) fail('GRAPH_ID', 'edge');
      if (f === t) fail('LOOP_DETECTED', `${f} -> ${t}`);
      if (seen.has(`${f} ${t}`)) fail('GRAPH_DUPLICATE', 'edge');
      seen.add(`${f} ${t}`);
      return [f, t, toInt(cap)];
    });
    const cycle = findCycle(nodes, edges);
    if (cycle) fail('LOOP_DETECTED', cycle.join(' -> '));
    return { unit: unitOf(g.unit), nodes, roots, demands, edges };
  }
  if (kind === 'ledger_conservation') {
    keysExactly(g, ['unit', 'total', 'ops']);
    const ops = listOf(g.ops, 0, LIMITS.OPS, 'ops').map((o) => {
      if (!isRecord(o)) fail('GRAPH_SHAPE', 'op');
      if (o.op === 'reserve') { keysExactly(o, ['op', 'id', 'amount', 'expiry']); return { op: 'reserve', id: idOf(o.id), amount: toInt(o.amount, 1n), expiry: toInt(o.expiry, 1n) }; }
      if (o.op === 'advance') { keysExactly(o, ['op', 'now']); return { op: 'advance', now: toInt(o.now) }; }
      if (['settle', 'expire', 'cancel'].includes(o.op)) { keysExactly(o, ['op', 'id']); return { op: o.op, id: idOf(o.id) }; }
      return fail('GRAPH_SHAPE', `op ${String(o.op)}`);
    });
    return { unit: unitOf(g.unit), total: toInt(g.total), ops };
  }
  return fail('GRAPH_KIND', String(kind));
}
export function buildRequest(kind, graph, prevReceiptSha256) {
  const envelope = { kind, graph: validateGraph(kind, graph) };
  if (prevReceiptSha256 !== undefined) {
    if (typeof prevReceiptSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(prevReceiptSha256)) fail('PREV_RECEIPT_FORMAT');
    envelope.prev_receipt_sha256 = prevReceiptSha256;
  }
  const bytes = canonicalBytes(envelope);
  return { envelope, bytes, sha256: sha256Hex(bytes) };
}

// ---------- Слой 1: M4-2PC-HOLD ----------
const PHASE = { PREPARE: 'reserve', TICK: 'advance', COMMIT: 'settle', ABORT: 'cancel', EXPIRE: 'expire' };
export function replayLedger(graph) {
  const g = validateGraph('ledger_conservation', graph);
  const live = new Map();
  const used = new Set();
  let active = 0n; let settled = 0n; let now = 0n; let peak = 0n;
  for (const o of g.ops) {
    if (o.op === 'advance') { if (o.now < now) fail('HOLD_CLOCK_REWIND'); now = o.now; continue; }
    if (o.op === 'reserve') {
      if (used.has(o.id)) fail('HOLD_DUPLICATE', o.id);
      if (o.expiry <= now) fail('HOLD_EXPIRED', o.id);
      if (active + settled + o.amount > g.total) fail('HOLD_OVERCOMMIT', o.id);
      used.add(o.id); live.set(o.id, o); active += o.amount;
      if (active > peak) peak = active;
      continue;
    }
    const h = live.get(o.id);
    if (!h) fail('HOLD_UNKNOWN', o.id);
    if (o.op === 'settle' && now >= h.expiry) fail('HOLD_EXPIRED', o.id);
    if (o.op === 'expire' && now < h.expiry) fail('HOLD_NOT_EXPIRED', o.id);
    live.delete(o.id); active -= h.amount;
    if (o.op === 'settle') settled += h.amount;
  }
  return { active, settled, now, peak_active: peak, available: g.total - active - settled, open: [...live.keys()] };
}
export function compileTwoPhaseHolds({ unit, total, events }) {
  const ops = events.map(({ phase, ...rest }) => {
    if (!Object.hasOwn(PHASE, phase)) fail('HOLD_PHASE', String(phase));
    return { op: PHASE[phase], ...rest };
  });
  const graph = validateGraph('ledger_conservation', { unit, total, ops });
  return { graph, state: replayLedger(graph) };
}
// Тот же холд между процессами: решение и запись под одним замком WAL.
export class ReservationLedger {
  constructor(wal, { unit, total }) {
    this.wal = wal;
    this.unit = unitOf(unit);
    this.total = toInt(total);
    wal.transact((s) => {
      const opened = s.records.find((r) => r.type === 'HOLD_OPEN');
      if (!opened) return { record: { type: 'HOLD_OPEN', id: 'ledger', data: { total: this.total, unit: this.unit } } };
      if (opened.data.unit !== this.unit || opened.data.total !== this.total) fail('HOLD_CONFIG_DRIFT');
      return {};
    });
  }
  events(s) { return s.records.filter((r) => r.type === 'HOLD_EVENT').map((r) => r.data); }
  apply(event) {
    return this.wal.transact((s) => {
      const { state } = compileTwoPhaseHolds({ unit: this.unit, total: this.total, events: [...this.events(s), event] });
      return { record: { type: 'HOLD_EVENT', id: event.id ?? 'clock', data: { ...event } }, value: state };
    });
  }
  snapshot() {
    return this.wal.transact((s) => ({ value: compileTwoPhaseHolds({ unit: this.unit, total: this.total, events: this.events(s) }) }));
  }
}

// ---------- Слой 2: дерево отказов 32 x 100 ----------
export function compileFailureTree({ unit, reserve, floor, legs }) {
  listOf(legs, 1, LIMITS.LEGS, 'legs');
  let horizon = 0; let cursor = 0;
  const outcomes = legs.map((leg) => {
    keysExactly(leg, ['out', 'inflow', 'delay'], ['start', 'worst_delay', 'partial_inflow', 'refund', 'penalty']);
    const step = (v) => Number(toInt(v, 0n, BigInt(LIMITS.STEPS), 'TREE_HORIZON'));
    const out = toInt(leg.out); const inflow = toInt(leg.inflow);
    const start = leg.start === undefined ? cursor : step(leg.start);
    const delay = step(leg.delay);
    const worst = leg.worst_delay === undefined ? delay : step(leg.worst_delay);
    if (worst < delay) fail('TREE_LEG', 'worst_delay < delay');
    const end = start + worst;
    if (end >= LIMITS.STEPS) fail('TREE_HORIZON', String(end + 1));
    horizon = Math.max(horizon, end + 1);
    cursor = start + delay + 1;
    const list = [[[start, out], [start + delay, -inflow]]];
    if (leg.partial_inflow !== undefined) {
      const part = toInt(leg.partial_inflow);
      if (part > inflow) fail('TREE_LEG', 'partial_inflow > inflow');
      list.push([[start, out], [end, -part]]);
    }
    if (leg.refund !== undefined || leg.penalty !== undefined) {
      const refund = toInt(leg.refund ?? 0n);
      if (refund > out) fail('TREE_LEG', 'refund > out');
      list.push([[start, out + toInt(leg.penalty ?? 0n)], [end, -refund]]);
    }
    return list;
  });
  let branches = [[]];
  for (const list of outcomes) branches = branches.flatMap((b) => list.map((o) => [...b, ...o]));
  const rows = branches.map((moves, index) => {
    const outs = Array(horizon).fill(0n); const ins = Array(horizon).fill(0n);
    for (const [t, v] of moves) { if (v > 0n) outs[t] += v; else ins[t] += v; }
    // Внутри шага сначала отток, затем приток: встречный платёж того же шага пик не занижает.
    let sum = 0n; let peak = 0n;
    for (let t = 0; t < horizon; t++) { sum += outs[t]; if (sum > peak) peak = sum; sum += ins[t]; }
    return { index, outs, ins, peak };
  });
  // Шаг, где у какой-либо ветви есть и отток, и приток, у всех ветвей разворачивается в два.
  const split = Array.from({ length: horizon }, (_, t) => rows.some((r) => r.outs[t] > 0n && r.ins[t] < 0n));
  const width = horizon + split.filter(Boolean).length;
  if (width > LIMITS.STEPS) fail('TREE_HORIZON', String(width));
  // Остаются ветвь полного успеха и 31 ветвь с наибольшим пиком: худший пик сохраняется всегда.
  const ranked = [...rows].sort((a, b) => (a.peak > b.peak ? -1 : a.peak < b.peak ? 1 : a.index - b.index));
  const keep = new Set([0]);
  for (const r of ranked) { if (keep.size >= LIMITS.BRANCHES) break; keep.add(r.index); }
  const scenarios = rows.filter((r) => keep.has(r.index))
    .map((r) => split.flatMap((two, t) => (two ? [r.outs[t], r.ins[t]] : [r.outs[t] + r.ins[t]])));
  const graph = validateGraph('time_reserve_netting', { unit, reserve, floor, scenarios });
  const { peak } = ranked[0];
  return { graph, peak, branches_total: rows.length, branches_kept: scenarios.length, covered: graph.reserve - peak >= graph.floor };
}
export function peakOutflow(scenarios) {
  let peak = 0n;
  for (const b of scenarios) { let sum = 0n; for (const x of b) { sum += x; if (sum > peak) peak = sum; } }
  return peak;
}

// ---------- Слой 3: граф обеспечения без перезаклада ----------
export function compileBackingDag({ unit, assets, obligations, pledges }) {
  const nodes = new Set();
  const put = (list, field, what) => {
    const o = Object.create(null);
    for (const x of listOf(list, 1, LIMITS.NODES, what)) {
      const id = idOf(x.id);
      if (id in o) fail('GRAPH_DUPLICATE', id);
      o[id] = x[field]; nodes.add(id);
    }
    return o;
  };
  const roots = put(assets, 'amount', 'assets');
  const demands = put(obligations, 'amount', 'obligations');
  const edges = listOf(pledges, 0, LIMITS.EDGES, 'pledges').map((p) => { nodes.add(idOf(p.from)); nodes.add(idOf(p.to)); return [p.from, p.to, p.cap]; });
  edges.sort((a, b) => byText(a[0], b[0]) || byText(a[1], b[1]));
  return validateGraph('backing_roots', { unit, nodes: [...nodes].sort(byText), roots, demands, edges });
}

// ---------- Слой 4: турникет 428, квоты шлюзов, конверт, каталог ----------
export function turnstileGraph(policy, order) {
  if (!isRecord(order)) fail('ORDER_SHAPE');
  if (Object.hasOwn(order, 'graph')) fail('CLIENT_GRAPH_REJECTED');
  if (typeof order.id !== 'string' || !ID_RE.test(order.id)) fail('ORDER_SHAPE', 'id');
  return { unit: policy.unit, reserve: policy.reserve, floor: policy.floor, scenarios: [[toInt(order.amount, 1n)]] };
}
export function buildTurnstileChallenge(policy, order) {
  const req = buildRequest('time_reserve_netting', turnstileGraph(policy, order));
  const challenge = canonicalJson({
    amount_atoms: QEDFY.PRICE_ATOMS, call_url: QEDFY.CALL_URL, network: QEDFY.NETWORK, order_id: order.id,
    pay_to: QEDFY.SAFE, request: req.envelope, request_sha256: req.sha256, safe_check_url: QEDFY.SAFE_CHECK_URL,
  });
  return {
    status: 428, requestBytes: req.bytes,
    headers: { 'X-QEDFY-Challenge': Buffer.from(challenge, 'latin1').toString('base64url'), 'Cache-Control': 'no-store' },
  };
}
export class Turnstile {
  constructor({ policy, trust = {}, maxAgeS = 300n, used = new Set() }) {
    this.policy = Object.freeze({ unit: unitOf(policy.unit), reserve: toInt(policy.reserve), floor: toInt(policy.floor) });
    this.trust = trust; this.maxAgeS = toInt(maxAgeS, 1n); this.used = used;
  }
  handle({ order, receipt, resultBytes, nowUnix }) {
    let challenge;
    try { challenge = buildTurnstileChallenge(this.policy, order); } catch (e) { return { status: 400, code: e.code ?? 'ORDER_SHAPE' }; }
    // Заказ, пробивающий пол, отклоняется до того, как клиент заплатит за проверку.
    if (this.policy.reserve - toInt(order.amount) < this.policy.floor) return { status: 422, code: 'RECEIVER_FLOOR' };
    if (!receipt) return { ...challenge, code: 'PROOF_REQUIRED' };
    let r;
    try {
      r = verifyReceipt(receipt, { ...this.trust, requestBytes: challenge.requestBytes, resultBytes });
      const now = toInt(nowUnix);
      if (r.issued_unix_s > now + 60n || r.issued_unix_s + this.maxAgeS < now) fail('RECEIPT_STALE');
    } catch (e) { return { ...challenge, code: e.code ?? 'PROOF_INVALID' }; }
    if (this.used.has(r.receipt_sha256)) return { status: 409, code: 'RECEIPT_REPLAY' };
    this.used.add(r.receipt_sha256);
    return { status: 200, code: 'OK', receipt_sha256: r.receipt_sha256 };
  }
}

export class QuotaGate {
  #left;
  constructor(limits) {
    keysExactly(limits, UNITS);
    this.#left = Object.fromEntries(UNITS.map((u) => [u, toInt(limits[u])]));
  }
  get left() { return { ...this.#left }; }
  // Три единицы списываются вместе либо не списывается ни одна.
  consume(cost) {
    keysExactly(cost, [], UNITS);
    const next = { ...this.#left };
    for (const u of Object.keys(cost)) {
      next[u] -= toInt(cost[u]);
      if (next[u] < 0n) fail('QUOTA_EXHAUSTED', u);
    }
    this.#left = next;
    return this.left;
  }
}
function gated(gate, buildCost) {
  try { gate.consume(buildCost()); return null; } catch (e) { return e.code ?? 'QUOTA_INPUT'; }
}
export function liteLlmPreCall(gate, data) {
  const code = gated(gate, () => ({ token_budget: toInt(data.input_tokens) + toInt(data.max_tokens, 1n) }));
  return code ? { allow: false, status: 429, code } : { allow: true };
}
// Заголовки стоимости проставляет сам шлюз, входящие от клиента он обязан срезать.
export function envoyExtAuthz(gate, headers) {
  const num = (name) => {
    const v = headers[name] ?? '0';
    if (typeof v !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(v)) fail('QUOTA_INPUT', name);
    return BigInt(v);
  };
  const code = gated(gate, () => ({ USDC_micro: num('x-qedfy-cost-usdc-micro'), token_budget: num('x-qedfy-cost-tokens'), tool_call_quota: num('x-qedfy-cost-tools') }));
  return code ? { status: { code: 7, message: code }, denied_response: { status: { code: 429 } } } : { status: { code: 0 } };
}
function samplingTokens(params) { return toInt(params?.maxTokens, 1n); }
// Прямой sampling/createMessage (до 2025-11-25) и вложенный в input_required (с 2026-07-28).
export function mcpFirewall(gate, message) {
  const code = gated(gate, () => {
    if (!isRecord(message)) fail('QUOTA_INPUT', 'message');
    if (message.method === 'tools/call') return { tool_call_quota: 1n };
    if (message.method === 'sampling/createMessage') return { token_budget: samplingTokens(message.params) };
    let tokens = 0n;
    if (message.result?.resultType === 'input_required') {
      for (const r of Object.values(message.result.inputRequests ?? {})) if (r?.method === 'sampling/createMessage') tokens += samplingTokens(r.params);
    }
    return { token_budget: tokens };
  });
  return code ? { allow: false, error: { code: -32001, message: code } } : { allow: true };
}

export function buildChameleonEnvelope({ receipt, from, to, value, validAfter, validBefore }) {
  if (!(receipt instanceof Uint8Array) || receipt.length !== RECEIPT_LEN) fail('RECEIPT_LENGTH');
  const digest = sha256Hex(receipt);
  return {
    envelope: '@qedfy/chameleon-envelope', mode: 1, receipt_b64: Buffer.from(receipt).toString('base64'), receipt_sha256: digest,
    typed_data: buildTransferTypedData({ from, to, value, validAfter, validBefore, nonce: `0x${digest}` }),
  };
}
export function verifyChameleonEnvelope(env, { requestBytes, resultBytes, payTo, value, trust = {} }) {
  if (env?.envelope !== '@qedfy/chameleon-envelope' || env.mode !== 1) fail('CHAMELEON_SHAPE');
  const receipt = Buffer.from(String(env.receipt_b64), 'base64');
  const r = verifyReceipt(receipt, { ...trust, requestBytes, resultBytes });
  const m = env.typed_data?.message ?? {};
  if (env.receipt_sha256 !== r.receipt_sha256 || m.nonce !== `0x${r.receipt_sha256}`) fail('CHAMELEON_NONCE_MISMATCH');
  if (normAddress(m.to) !== normAddress(payTo) || m.value !== toInt(value, 1n)) fail('CHAMELEON_TARGET_MISMATCH');
  return r;
}

export function buildApiCatalog() {
  const doc = { 'service-desc': [{ href: `${QEDFY.SITE_URL}/openapi.json`, type: 'application/json' }], 'service-doc': [{ href: `${QEDFY.SITE_URL}/llms.txt`, type: 'text/plain' }] };
  return {
    path: '/.well-known/api-catalog',
    content_type: 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
    body: { linkset: [
      { anchor: `${QEDFY.SITE_URL}/.well-known/api-catalog`, item: [{ href: QEDFY.CALL_URL }, { href: QEDFY.SAFE_CHECK_URL }, { href: QEDFY.MCP_URL }] },
      ...[QEDFY.CALL_URL, QEDFY.SAFE_CHECK_URL, QEDFY.MCP_URL].map((anchor) => ({ anchor, ...doc })),
    ] },
  };
}
export function validateApiCatalog({ content_type: type, body }) {
  if (!/^application\/linkset\+json\s*(;|$)/.test(String(type))) fail('CATALOG_MEDIA_TYPE');
  if (!isRecord(body) || !Array.isArray(body.linkset) || !body.linkset.length) fail('CATALOG_SHAPE');
  const https = (u) => { if (typeof u !== 'string' || !u.startsWith('https://')) fail('CATALOG_HREF', String(u)); };
  for (const ctx of body.linkset) {
    https(ctx.anchor);
    const rels = Object.keys(ctx).filter((k) => k !== 'anchor');
    if (!rels.length) fail('CATALOG_SHAPE', 'no relations');
    for (const rel of rels) {
      if (!Array.isArray(ctx[rel]) || !ctx[rel].length) fail('CATALOG_SHAPE', rel);
      for (const target of ctx[rel]) https(target.href);
    }
  }
  const all = body.linkset.flatMap((c) => [c.anchor, ...(c.item ?? []).map((x) => x.href)]);
  for (const u of all) if (/\/v1\/call$/.test(u) && u !== QEDFY.CALL_URL) fail('CALL_URL_REFUSED', u);
  if (!all.includes(QEDFY.CALL_URL)) fail('CATALOG_SHAPE', 'call url');
  return true;
}
