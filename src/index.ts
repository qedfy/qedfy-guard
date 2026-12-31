/**
 * @qedfy/guard — pre-sign guard for agent wallets. Wrap any EIP-1193 provider (viem `custom(...)`, ethers BrowserProvider,
 * a wallet SDK) so that a USDC outflow on Base is checked by QEDFY BEFORE it is signed or sent: one paid x402 call
 * (0.25 USDC from a separate fee-payer wallet), a verified M4CALL01 receipt, and only then the original request.
 * On BLOCK the transaction never reaches the signer. Fail-closed: errors block.
 */
import { verifyReceipt, canonical, encodeEnvelope, sha256Hex, QEDFY_NODE_URL, QEDFY_NODE_KEYS, type VerifyResult, type Verdict, type ReceiptInput } from "@qedfy/verify";

/** Canonical native USDC contract address on Base mainnet (chain ID 8453). */
export const USDC_BASE: string = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
/** QEDFY Safe treasury address on Base verified before signing any x402 EIP-3009 fee authorization. */
export const QEDFY_SAFE: string = "0x06ff39b10ac09d48f391aadec277b6e093676826";
/** Default maximum x402 check fee in USDC atomic units (250,000 = 0.25 USDC). */
export const DEFAULT_MAX_PRICE_ATOMS: number = 250000;

/** Minimal EIP-1193 JSON-RPC provider interface (`request({ method, params })`). */
export interface Eip1193 { request(args: { method: string; params?: unknown[] | object }): Promise<any>; }
/** The wallet that pays the 0.25 USDC fee. Keep it separate from the treasury (Burner Payer Wallet). */
export type FeePayer =
  | { address: string; signTypedData(td: { domain: any; types: any; primaryType: string; message: any }): Promise<string> }   // viem Account
  | { address: string; request: Eip1193["request"] };                                                                         // EIP-1193 wallet

/** Configuration options for `createQedfyTransport` and `withQedfyGuard`. */
export interface GuardOptions {
  /** The provider your agent uses to sign and send. */
  provider: Eip1193;
  feePayer: FeePayer;
  /** USDC atoms that must stay in the sending wallet after the payout (1 USDC = 1_000_000). */
  floorAtoms: bigint | number;
  /** Only check payouts strictly above this amount (atoms). Default: check every USDC outflow. */
  payoutsAboveAtoms?: bigint | number;
  /** What to do with a transaction the guard cannot read (other contracts, native ETH, raw signed tx). Default "block". */
  unknown?: "block" | "allow";
  maxPriceAtoms?: number;
  nodeUrl?: string;
  /** Direct-enclave fallback (see Fetch428Options.fallbackUrl): same signed payment re-sent, never re-signed. */
  fallbackUrl?: string;
  trustedKeys?: readonly string[];
  /** Override where the reserve comes from (default: USDC balanceOf(from) read through the same provider). */
  reserveAtoms?: (from: string) => Promise<bigint>;
  fetch?: typeof fetch;
  /** Called after every decision (logging, audit trail). */
  onDecision?: (d: GuardDecision) => void;
  /** Link each check to the previous receipt (prev_receipt_sha256 chain). Default true. */
  chain?: boolean;
  waitSec?: number;
}
/** Audit record emitted on every guarded transaction check (`EXECUTE`, `DO_NOT_EXECUTE`, or `NOT_REQUIRED`). */
export interface GuardDecision {
  decision: "EXECUTE" | "DO_NOT_EXECUTE" | "NOT_REQUIRED";
  reason: string; outflowAtoms?: string; reserveAtoms?: string; verdict?: string; receipt?: { hex: string; sha256: string; tx: string };
  maxSafePayoutAtoms?: string; result?: unknown;
  /** Minimal Repair: present on BLOCK. The largest payout that would keep the floor — client-computed, NO auto-splitting. */
  recovery?: { maxSafePayoutAtoms: string; note: string };
}
/** Error thrown when QEDFY blocks an outflow or fails closed on an unreadable/unverified transaction. */
export class QedfyBlockedError extends Error {
  constructor(public decision: GuardDecision) { super("QEDFY: " + decision.reason); this.name = "QedfyBlockedError"; }
}

const SEL = { transfer: "a9059cbb", transferFrom: "23b872dd", approve: "095ea7b3" };
const MAXI = (1n << 62n) - 1n;
const lower = (s?: string) => (s ?? "").toLowerCase();

/** USDC outflow of an eth_sendTransaction-style object, 0n if none, null if unreadable. Approve counts in full (conservative). */
export function decodeOutflow(tx: { from?: string; to?: string; data?: string; input?: string; value?: string | number | bigint }): bigint | null {
  const data = lower(tx.data ?? tx.input ?? "0x").replace(/^0x/, "");
  const value = BigInt(tx.value ?? 0);
  if (lower(tx.to) !== lower(USDC_BASE)) return value === 0n && data === "" ? 0n : null;
  if (value !== 0n) return null;
  const sel = data.slice(0, 8), w = (i: number) => data.slice(8 + 64 * i, 8 + 64 * (i + 1));
  if (sel === SEL.transfer && data.length >= 8 + 128) return BigInt("0x" + w(1));
  if (sel === SEL.approve && data.length >= 8 + 128) return BigInt("0x" + w(1));
  if (sel === SEL.transferFrom && data.length >= 8 + 192) return BigInt("0x" + w(2));
  return null;
}

/** Largest payout that keeps the floor (client-computed, not a node verdict). */
export const maxSafePayout = (reserve: bigint, floor: bigint): bigint => (reserve > floor ? reserve - floor : 0n);

/** Build canonical `time_reserve_netting` JSON request payload for a single USDC payout check. */
export function payoutRequest(reserve: bigint, floor: bigint, payout: bigint, prev?: string): string {
  for (const v of [reserve, floor, payout]) if (v < 0n || v > MAXI) throw new Error("amount out of range");
  const r: any = { kind: "time_reserve_netting", graph: { unit: "USDC_micro", reserve: Number(reserve), floor: Number(floor), scenarios: [[Number(payout)]] } };
  if ([reserve, floor, payout].some((v) => v > BigInt(Number.MAX_SAFE_INTEGER))) throw new Error("amounts above 2^53 atoms are not supported by this client");
  if (prev) r.prev_receipt_sha256 = prev;
  return canonical(r);
}

const b64 = (s: string) => { const b = new TextEncoder().encode(s); let x = ""; b.forEach((c) => (x += String.fromCharCode(c))); return btoa(x); };
const unb64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
const rand32 = () => "0x" + Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, "0")).join("");

/** Verified M4CALL01 verdict, hex frame, SHA-256 hash, and settlement tx returned by `qedfyPaidCall`. */
export interface PaidCallResult { verdict: Verdict; receiptHex: string; receiptSha256: string; tx: string; result: unknown }

/** HTTP statuses after which a SIGNED payment is re-sent (same signature, same nonce) instead of re-signed. */
const TRANSIENT = new Set([502, 503, 504]);
const isTransient = (st: number) => TRANSIENT.has(st);
/** Offer (unsigned) attempts on a transient answer; nothing is signed or charged before the offer is read. */
export const OFFER_ATTEMPTS = 3;
const OFFER_RETRY_MS = 1000, OFFER_RETRY_CAP_MS = 5000;
// Opt-in runtime preload (@qedfy/guard/preload) registers an AsyncLocalStorage here; a send the guard has decided on
// runs inside it, so QEDFY_GUARD=strict can refuse every OTHER mutating JSON-RPC call. Without the preload: no-op.
const approved = <T>(fn: () => Promise<T>): Promise<T> => {
  const als = (globalThis as any)[Symbol.for("qedfy.guard.approved")];
  return als && typeof als.run === "function" ? als.run(true, fn) : fn();
};
const base = (u: string) => u.replace(/\/v1\/call$/, "").replace(/\/$/, "");

/**
 * One paid QEDFY call over x402 v2 (exact, EIP-3009 USDC on Base). Returns the verified receipt.
 * Never signs twice: the EIP-3009 authorization is signed ONCE. After signing, a network error or 502/503/504
 * re-sends the SAME payment-signature (same nonce, same body bytes): to the same endpoint, or to `fallbackUrl`
 * (the direct enclave) if given. A USDC nonce settles at most once, so a retry can never charge twice.
 * Before signing (the 402 offer) the client may freely ask `fallbackUrl` for a fresh offer.
 */
export async function qedfyPaidCall(body: string, o: { feePayer: FeePayer; maxPriceAtoms?: number; nodeUrl?: string; fallbackUrl?: string; trustedKeys?: readonly string[]; fetch?: typeof fetch; waitSec?: number; offerAttempts?: number; offerRetryCapMs?: number }): Promise<PaidCallResult> {
  const f = o.fetch ?? fetch, max = o.maxPriceAtoms ?? DEFAULT_MAX_PRICE_ATOMS;
  const primary = base(o.nodeUrl ?? QEDFY_NODE_URL), fb = o.fallbackUrl ? base(o.fallbackUrl) : undefined;
  let url = primary + "/v1/call";
  // --- 1) offer (nothing signed yet: switching endpoint is free) ---
  let r1: Response | undefined, e1: unknown;
  // 0.1.7: before signing nothing can be charged, so a transient answer (network error, 502/503/504 — e.g. the gateway's
  // {"charged":false,"retryable":true}) is simply asked again: up to OFFER_ATTEMPTS, waiting Retry-After (capped).
  const offerAttempts = Math.max(1, o.offerAttempts ?? OFFER_ATTEMPTS);
  for (let i = 1; ; i++) {
    r1 = undefined; e1 = undefined;
    try { r1 = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body }); } catch (e) { e1 = e; }
    if (r1 && !isTransient(r1.status)) break;
    if (i >= offerAttempts || (fb && fb !== primary)) break;
    const ra = Number(r1?.headers.get("retry-after"));
    if (r1) { try { await r1.body?.cancel(); } catch { /* nothing to free */ } }
    await new Promise((x) => setTimeout(x, Math.min(Number.isFinite(ra) && ra > 0 ? ra * 1000 : OFFER_RETRY_MS, o.offerRetryCapMs ?? OFFER_RETRY_CAP_MS)));
  }
  if (fb && fb !== primary && (!r1 || isTransient(r1.status))) {
    url = fb + "/v1/call";
    r1 = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body });
  } else if (!r1) throw e1;
  if (r1.status !== 402) throw new Error("expected 402 offer, got " + r1.status + " " + (await r1.text()).slice(0, 200));
  const acc = JSON.parse(unb64(r1.headers.get("payment-required") ?? "")).accepts[0];
  if (lower(acc.payTo) !== QEDFY_SAFE || acc.network !== "eip155:8453" || lower(acc.asset) !== lower(USDC_BASE) || (acc.scheme ?? "exact") !== "exact" || !/^\d+$/.test(acc.amount) || +acc.amount <= 0 || +acc.amount > max)
    throw new Error("unexpected payment terms (nothing charged): " + JSON.stringify(acc));
  // Strict accepted block in the enclave's own format: accepted by the direct enclave AND by the gateway, so the
  // very same header can be re-sent to either without re-signing.
  const accepted = { scheme: "exact", network: "eip155:8453", amount: String(acc.amount), asset: lower(acc.asset), payTo: lower(acc.payTo),
    maxTimeoutSeconds: Number(acc.maxTimeoutSeconds || 300), extra: (acc.extra && typeof acc.extra === "object") ? acc.extra : { name: "USD Coin", version: "2" } };
  // --- 2) sign ONCE ---
  const vb = Math.floor(Date.now() / 1000) + 240, nonce = rand32();
  const auth = { from: o.feePayer.address, to: accepted.payTo, value: accepted.amount, validAfter: "0", validBefore: String(vb), nonce };
  const domain = { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC_BASE };
  const TWA = [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }];
  let signature: string;
  if ("signTypedData" in o.feePayer) {
    signature = await o.feePayer.signTypedData({ domain, types: { TransferWithAuthorization: TWA }, primaryType: "TransferWithAuthorization",
      message: { ...auth, value: BigInt(auth.value), validAfter: 0n, validBefore: BigInt(vb) } });
  } else {
    const EIP712Domain = [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }];
    signature = await o.feePayer.request({ method: "eth_signTypedData_v4", params: [o.feePayer.address, JSON.stringify({ domain, types: { EIP712Domain, TransferWithAuthorization: TWA }, primaryType: "TransferWithAuthorization", message: auth })] });
  }
  const pay = b64(JSON.stringify({ x402Version: 2, accepted, payload: { signature, authorization: auth }, extensions: { "payment-identifier": { info: { id: "guard-" + rand32().slice(2, 26) } } } }));
  // --- 3) deliver the SAME header until a final answer (202 = settling; 502/503/504/network = re-send, never re-sign) ---
  const t0 = Date.now(), limit = (o.waitSec ?? 90) * 1000;
  let st = 0, text = "", lastErr: unknown, switched = false;
  for (;;) {
    let r: Response | undefined;
    try { r = await f(url, { method: "POST", headers: { "content-type": "application/json", "payment-signature": pay }, body }); st = r.status; text = await r.text(); lastErr = undefined; }
    catch (e) { lastErr = e; st = 0; text = String(e); }
    const transient = st === 0 || isTransient(st);
    if (transient && fb && !switched && url !== fb + "/v1/call") { url = fb + "/v1/call"; switched = true; continue; }   // same header → direct enclave
    if ((st === 202 || transient) && Date.now() - t0 <= limit) { await new Promise((x) => setTimeout(x, 5000)); continue; }
    break;
  }
  if (st === 0) throw new Error("no receipt (network, payment signed once, NOT re-signed): " + String(lastErr).slice(0, 200));
  if (st !== 200) throw new Error("no receipt (" + st + ", payment signed once, NOT re-signed): " + text.slice(0, 200));
  const d = JSON.parse(text);
  const v: VerifyResult = await verifyReceipt({ receipt_hex: d.m4call01, request: body, result: d.result }, { trustedKeys: o.trustedKeys ?? QEDFY_NODE_KEYS, expectedAmountAtoms: +accepted.amount, expectedPayer: o.feePayer.address });
  if (!v.valid) throw new Error("receipt check failed: " + v.reasons.join("; "));
  return { verdict: v.verdict!, receiptHex: d.m4call01 as string, receiptSha256: v.receiptSha256!, tx: v.fields!.tx, result: d.result as unknown };
}

const SEND = new Set(["eth_sendTransaction", "eth_signTransaction", "wallet_sendTransaction"]);
const RAW = new Set(["eth_sendRawTransaction", "eth_sendRawTransactionSync"]);

/**
 * createQedfyTransport: returns an EIP-1193 provider. Read-only calls pass through untouched.
 * viem:   createWalletClient({ account, chain: base, transport: custom(createQedfyTransport({ provider: window.ethereum, feePayer, floorAtoms })) })
 */
export function createQedfyTransport(opts: GuardOptions): Eip1193 {
  let prev: string | undefined;
  const floor = BigInt(opts.floorAtoms), above = opts.payoutsAboveAtoms === undefined ? -1n : BigInt(opts.payoutsAboveAtoms);
  const decide = (d: GuardDecision) => { opts.onDecision?.(d); if (d.decision === "DO_NOT_EXECUTE") throw new QedfyBlockedError(d); };
  const reserveOf = opts.reserveAtoms ?? (async (from: string) => BigInt(await opts.provider.request({ method: "eth_call", params: [{ to: USDC_BASE, data: "0x70a08231" + lower(from).replace(/^0x/, "").padStart(64, "0") }, "latest"] })));
  return {
    async request(args) {
      if (RAW.has(args.method) && (opts.unknown ?? "block") === "block")
        decide({ decision: "DO_NOT_EXECUTE", reason: "raw signed transaction cannot be checked before signing; send through eth_sendTransaction or set unknown: 'allow'" });
      if (RAW.has(args.method)) return approved(() => opts.provider.request(args));   // unknown: "allow" — the operator's explicit policy
      if (!SEND.has(args.method)) return opts.provider.request(args);
      const tx = (Array.isArray(args.params) ? args.params[0] : args.params) as any;
      const out = decodeOutflow(tx ?? {});
      if (out === null) {
        if ((opts.unknown ?? "block") === "block") decide({ decision: "DO_NOT_EXECUTE", reason: "transaction not readable as a USDC outflow (unknown: block)" });
        opts.onDecision?.({ decision: "NOT_REQUIRED", reason: "unknown transaction allowed by policy" });
        return approved(() => opts.provider.request(args));
      }
      if (out === 0n || out <= above) { opts.onDecision?.({ decision: "NOT_REQUIRED", reason: out === 0n ? "no USDC outflow" : "below payoutsAboveAtoms", outflowAtoms: String(out) }); return approved(() => opts.provider.request(args)); }
      let reserve: bigint;
      try { reserve = await reserveOf(tx.from); } catch (e) { decide({ decision: "DO_NOT_EXECUTE", reason: "reserve unreadable: " + (e as Error).message }); throw e; }
      const base = { outflowAtoms: String(out), reserveAtoms: String(reserve), maxSafePayoutAtoms: String(maxSafePayout(reserve, floor)) };
      let r;
      try { r = await qedfyPaidCall(payoutRequest(reserve, floor, out, opts.chain === false ? undefined : prev), opts); }
      catch (e) { decide({ decision: "DO_NOT_EXECUTE", reason: "no valid QEDFY receipt (fail-closed): " + (e as Error).message, ...base }); throw e; }
      if (opts.chain !== false) prev = r.receiptSha256;
      const d: GuardDecision = { decision: r.verdict === "ALLOW" ? "EXECUTE" : "DO_NOT_EXECUTE", reason: "QEDFY " + r.verdict, verdict: r.verdict, receipt: { hex: r.receiptHex, sha256: r.receiptSha256, tx: r.tx }, result: r.result, ...base };
      if (r.verdict !== "ALLOW") d.recovery = { maxSafePayoutAtoms: base.maxSafePayoutAtoms, note: "largest payout that keeps the floor; client-computed, no auto-splitting — re-check with this amount for a signed ALLOW" };
      decide(d);
      return approved(() => opts.provider.request(args));
    },
  };
}

/** Same guard for a wallet object with `.request` (alias kept for the docs: withQedfyGuard(wallet, options)). */
export const withQedfyGuard = (provider: Eip1193, o: Omit<GuardOptions, "provider">): Eip1193 => createQedfyTransport({ ...o, provider });

// --- $0 preflight: refuse locally, for free, what the node would refuse (public input rules; no internal algorithms) ---
const UNITS = new Set(["USDC_micro", "token_budget", "tool_call_quota"]);
const LIM = { V: 100, E: 9900, scenarios: 32, path: 100, ops: 512 };
const isInt = (x: unknown, lo = 0, hi = Number.MAX_SAFE_INTEGER): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= lo && x <= hi;
const isId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 64 && /^[A-Za-z0-9_-]+$/.test(x) && x !== "SRC" && x !== "SNK";
const keysEq = (o: object, ks: string[]): boolean => { const a = Object.keys(o).sort(), b = [...ks].sort(); return a.length === b.length && a.every((k, i) => k === b[i]); };

/** Throw if the node would refuse this graph (public input rules, V<=100/E<=9900/scenarios<=32/path<=100/ops<=512). Free, offline. */
export function validateGraph(kind: string, g: any): void {
  const need = (ok: unknown, m: string) => { if (!ok) throw new Error("QEDFY preflight: " + m); };
  need(kind === "time_reserve_netting" || kind === "backing_roots" || kind === "ledger_conservation", "unknown kind: " + kind);
  need(g && typeof g === "object" && UNITS.has(g.unit), "graph.unit must be USDC_micro | token_budget | tool_call_quota");
  if (kind === "time_reserve_netting") {
    need(keysEq(g, ["unit", "reserve", "floor", "scenarios"]), "time_reserve_netting keys: unit, reserve, floor, scenarios");
    need(isInt(g.reserve) && isInt(g.floor), "reserve and floor: integers >= 0");
    need(Array.isArray(g.scenarios) && g.scenarios.length >= 1 && g.scenarios.length <= LIM.scenarios, "scenarios: 1..32 paths");
    for (const p of g.scenarios) need(Array.isArray(p) && p.length <= LIM.path && p.every((v: unknown) => isInt(v, -Number.MAX_SAFE_INTEGER)), "each path: at most 100 integers");
  } else if (kind === "backing_roots") {
    need(keysEq(g, ["unit", "nodes", "roots", "demands", "edges"]), "backing_roots keys: unit, nodes, roots, demands, edges");
    const n = g.nodes, r = g.roots, d = g.demands, e = g.edges;
    need(Array.isArray(n) && n.length >= 1 && n.length <= LIM.V && n.every(isId) && new Set(n).size === n.length, "nodes: 1..100 unique ids [A-Za-z0-9_-]");
    need(r && d && typeof r === "object" && typeof d === "object" && Object.keys(r).length > 0 && Object.keys(d).length > 0, "roots and demands: non-empty objects");
    const rk = Object.keys(r), dk = Object.keys(d), ns = new Set(n);
    need(!rk.some((k) => dk.includes(k)), "roots and demands: disjoint");
    need([...rk, ...dk].every((k) => ns.has(k)) && [...Object.values(r), ...Object.values(d)].every((v) => isInt(v)), "roots/demands: known node ids with integer amounts");
    need(Array.isArray(e) && e.length <= LIM.E, "edges: at most 9900");
    const seen = new Set<string>();
    for (const it of e) {
      need(Array.isArray(it) && it.length === 3, "edge: [from, to, capacity]");
      const [a, b, c] = it as [unknown, unknown, unknown];
      need(isId(a) && isId(b) && ns.has(a as string) && ns.has(b as string) && a !== b && isInt(c) && !seen.has(a + "\u0000" + b), "edge " + JSON.stringify(it) + ": known distinct nodes, integer capacity, no duplicate");
      seen.add(a + "\u0000" + b);
    }
  } else {
    need(keysEq(g, ["unit", "total", "ops"]) && isInt(g.total) && Array.isArray(g.ops) && g.ops.length <= LIM.ops, "ledger_conservation keys: unit, total, ops (at most 512)");
    for (const o of g.ops) {
      need(o && typeof o === "object" && ["reserve", "settle", "expire", "cancel", "advance"].includes(o.op), "op: reserve | settle | expire | cancel | advance");
      const keys = o.op === "advance" ? ["op", "now"] : o.op === "reserve" ? ["op", "id", "amount", "expiry"] : ["op", "id"];
      need(keysEq(o, keys), "op " + o.op + " keys: " + keys.join(", "));
      if (o.op === "advance") need(isInt(o.now), "advance.now: integer");
      else need(isId(o.id), "op id: [A-Za-z0-9_-], 1..64");
      if (o.op === "reserve") need(isInt(o.amount, 1) && isInt(o.expiry, 1), "reserve: amount >= 1, expiry >= 1");
    }
  }
}

/** A directed loop in a backing graph (an asset that ends up backing itself), or null. Free, offline. */
export function backingLoop(edges: Array<[string, string, number]>): string[] | null {
  const adj = new Map<string, string[]>();
  for (const [a, b] of edges) adj.set(a, [...(adj.get(a) || []), b]);
  const state = new Map<string, number>(), stack: string[] = [];
  const walk = (u: string): string[] | null => {
    state.set(u, 1); stack.push(u);
    for (const v of adj.get(u) || []) { if (state.get(v) === 1) return [...stack.slice(stack.indexOf(v)), v]; if (!state.get(v)) { const c = walk(v); if (c) return c; } }
    state.set(u, 2); stack.pop(); return null;
  };
  for (const u of adj.keys()) if (!state.get(u)) { const c = walk(u); if (c) return c; }
  return null;
}

/** $0 preflight: validateGraph + (for backing_roots) a loop check, before any network call or EIP-3009 authorization. */
export function preflight(kind: string, graph: any): { ok: boolean; reason?: string; loop?: string[] } {
  try { validateGraph(kind, graph); } catch (e) { return { ok: false, reason: (e as Error).message }; }
  if (kind === "backing_roots") { const loop = backingLoop(graph.edges); if (loop) return { ok: false, reason: "LOOP_DETECTED: " + loop.join(" -> "), loop }; }
  return { ok: true };
}

/** Options for the client-side 428 auto-pass. */
export interface Fetch428Options {
  feePayer: FeePayer;
  maxPriceAtoms?: number;
  /** Hard cap on paid checks sharing this options object (budget). Default 4. */
  maxPaidCalls?: number;
  /** Override the node base URL; otherwise taken from the challenge's node_url. Payment only settles if the node asks to be paid at QEDFY_SAFE. */
  nodeUrl?: string;
  /** Direct-enclave fallback if the primary (gateway) fails with 502/503/504 or a network error. Before signing it asks
   * for a fresh offer; after signing it re-sends the SAME payment-signature (never signs a second time). Never used on BLOCK. */
  fallbackUrl?: string;
  /** Rebuild the QEDFY request from YOUR OWN order before paying (recommended). The client pays only if
   * sha256(canonical(expectedRequest(order))) equals the challenge's expected_req_sha256 — a receiver cannot make
   * you pay for a different request. */
  expectedRequest?: (order: unknown) => object | string;
  /** Your order for expectedRequest. Default: JSON.parse(init.body) when the body is a string. */
  order?: unknown;
  /** Keys the receipt must be signed by. Default: QEDFY_NODE_KEYS. The challenge's own trusted_keys are NOT trusted automatically. */
  trustedKeys?: readonly string[];
  fetch?: typeof fetch;
  waitSec?: number;
  receiptHeader?: string;
  chain?: ReceiptInput[];
  onReceipt?: (r: PaidCallResult) => void;
}
const _budget = new WeakMap<object, number>();

/**
 * fetchWithQedfy428: a drop-in fetch that auto-passes an HTTP 428 "QEDFY receipt required" gate.
 * On 428 it reads X-QEDFY-Challenge, pays for EXACTLY challenge.canonical_request (one 0.25 USDC x402 call from the
 * fee-payer), verifies the M4CALL01 offline, and replays the original request with X-QEDFY-Receipt. On BLOCK it throws
 * QedfyBlockedError and never replays. Fail-closed.
 */
export async function fetchWithQedfy428(input: string | URL | Request, init: RequestInit | undefined, opts: Fetch428Options): Promise<Response> {
  const f = opts.fetch ?? fetch;
  const first = await f(input as any, init);
  if (first.status !== 428) return first;
  const chJson = first.headers.get("x-qedfy-challenge");
  if (!chJson) throw new Error("HTTP 428 without X-QEDFY-Challenge header; cannot auto-pay");
  let ch: any; try { ch = JSON.parse(chJson); } catch { throw new Error("X-QEDFY-Challenge is not JSON"); }
  const body = ch.canonical_request;
  if (typeof body !== "string") throw new Error("challenge has no canonical_request; nothing safe to pay for");
  // integrity of the challenge itself
  if (ch.expected_req_sha256 !== undefined && (await sha256Hex(body)) !== String(ch.expected_req_sha256).toLowerCase())
    throw new Error("challenge canonical_request does not hash to expected_req_sha256; nothing paid");
  // bind to the caller's OWN order (0.1.6)
  if (opts.expectedRequest) {
    let order = opts.order;
    if (order === undefined && typeof init?.body === "string") { try { order = JSON.parse(init.body); } catch { /* left undefined */ } }
    if (order === undefined) throw new Error("expectedRequest set but no order to rebuild from (pass opts.order); nothing paid");
    const er = opts.expectedRequest(order), mine = typeof er === "string" ? er : canonical(er);
    if (typeof ch.expected_req_sha256 !== "string" || (await sha256Hex(mine)) !== ch.expected_req_sha256.toLowerCase())
      throw new Error("challenge does not match the request rebuilt from your own order; nothing paid");
  }
  const max = opts.maxPaidCalls ?? 4, used = (_budget.get(opts) ?? 0) + 1;
  if (used > max) throw new Error("paid-check budget reached (" + max + ")");
  _budget.set(opts, used);
  const nodeBase = (opts.nodeUrl ?? String(ch.node_url || "")).replace(/\/v1\/call$/, "");
  // ONE paid call. The fallback (direct enclave) is used inside qedfyPaidCall with the SAME signed payment.
  const paid: PaidCallResult = await qedfyPaidCall(body, { feePayer: opts.feePayer, maxPriceAtoms: opts.maxPriceAtoms, nodeUrl: nodeBase || undefined, fallbackUrl: opts.fallbackUrl, trustedKeys: opts.trustedKeys, fetch: opts.fetch, waitSec: opts.waitSec });
  opts.onReceipt?.(paid);
  const required = (ch.required_verdict ?? "ALLOW") as Verdict;
  if (paid.verdict !== required)
    throw new QedfyBlockedError({ decision: "DO_NOT_EXECUTE", reason: "QEDFY " + paid.verdict + " (need " + required + ")", verdict: paid.verdict, receipt: { hex: paid.receiptHex, sha256: paid.receiptSha256, tx: paid.tx }, result: paid.result });
  const env = encodeEnvelope({ receipt_hex: paid.receiptHex, request: body, result: paid.result as any, ...(opts.chain ? { chain: opts.chain } : {}) });
  const headers = new Headers((init?.headers as any) ?? undefined); headers.set(opts.receiptHeader ?? "X-QEDFY-Receipt", env);
  return f(input as any, { ...init, headers });
}

/** Resolve the node endpoint. QEDFY_NODE wins (explicit). Else, if QEDFY_GATEWAY is set, use it with the
 * direct enclave as transparent fallback. Else the direct enclave. Lets a published package talk to
 * https://api.qedfy.com and fall back to the direct enclave, with zero change to the default. */
export function resolveNode(): { url: string; fallbackUrl?: string } {
  const env = (k: string): string | undefined => (globalThis as any)?.process?.env?.[k];
  const explicit = env("QEDFY_NODE");
  if (explicit) return { url: explicit.replace(/\/$/, "") };
  const gw = env("QEDFY_GATEWAY");
  if (gw) return { url: gw.replace(/\/$/, ""), fallbackUrl: QEDFY_NODE_URL };
  return { url: QEDFY_NODE_URL };
}

export * from "./adapters/guard-core.js";
export * from "./adapters/coinbase-agentkit.js";
export * from "./adapters/elizaos-plugin.js";
