/**
 * @qedfy/guard — pre-sign guard for agent wallets. Wrap any EIP-1193 provider (viem `custom(...)`, ethers BrowserProvider,
 * a wallet SDK) so that a USDC outflow on Base is checked by QEDFY BEFORE it is signed or sent: one paid x402 call
 * (0.25 USDC from a separate fee-payer wallet), a verified M4CALL01 receipt, and only then the original request.
 * On BLOCK the transaction never reaches the signer. Fail-closed: errors block.
 */
import { verifyReceipt, canonical, QEDFY_NODE_URL, QEDFY_NODE_KEYS, type VerifyResult, type Verdict } from "@qedfy/verify";

export const USDC_BASE: string = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const QEDFY_SAFE: string = "0x06ff39b10ac09d48f391aadec277b6e093676826";
export const DEFAULT_MAX_PRICE_ATOMS: number = 250000;

export interface Eip1193 { request(args: { method: string; params?: unknown[] | object }): Promise<any>; }
/** The wallet that pays the 0.25 USDC fee. Keep it separate from the treasury (Burner Payer Wallet). */
export type FeePayer =
  | { address: string; signTypedData(td: { domain: any; types: any; primaryType: string; message: any }): Promise<string> }   // viem Account
  | { address: string; request: Eip1193["request"] };                                                                         // EIP-1193 wallet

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
export interface GuardDecision {
  decision: "EXECUTE" | "DO_NOT_EXECUTE" | "NOT_REQUIRED";
  reason: string; outflowAtoms?: string; reserveAtoms?: string; verdict?: string; receipt?: { hex: string; sha256: string; tx: string };
  maxSafePayoutAtoms?: string; result?: unknown;
}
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

export interface PaidCallResult { verdict: Verdict; receiptHex: string; receiptSha256: string; tx: string; result: unknown }

/** One paid QEDFY call over x402 v2 (exact, EIP-3009 USDC on Base). Returns the verified receipt. */
export async function qedfyPaidCall(body: string, o: { feePayer: FeePayer; maxPriceAtoms?: number; nodeUrl?: string; trustedKeys?: readonly string[]; fetch?: typeof fetch; waitSec?: number }): Promise<PaidCallResult> {
  const f = o.fetch ?? fetch, url = (o.nodeUrl ?? QEDFY_NODE_URL) + "/v1/call", max = o.maxPriceAtoms ?? DEFAULT_MAX_PRICE_ATOMS;
  const r1 = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body });
  if (r1.status !== 402) throw new Error("expected 402 offer, got " + r1.status + " " + (await r1.text()).slice(0, 200));
  const acc = JSON.parse(unb64(r1.headers.get("payment-required") ?? "")).accepts[0];
  if (lower(acc.payTo) !== QEDFY_SAFE || acc.network !== "eip155:8453" || lower(acc.asset) !== lower(USDC_BASE) || !/^\d+$/.test(acc.amount) || +acc.amount <= 0 || +acc.amount > max)
    throw new Error("unexpected payment terms (nothing charged): " + JSON.stringify(acc));
  const vb = Math.floor(Date.now() / 1000) + 240, nonce = rand32();
  const auth = { from: o.feePayer.address, to: acc.payTo, value: acc.amount, validAfter: "0", validBefore: String(vb), nonce };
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
  const pay = b64(JSON.stringify({ x402Version: 2, accepted: acc, payload: { signature, authorization: auth }, extensions: { "payment-identifier": { info: { id: "guard-" + rand32().slice(2, 26) } } } }));
  const t0 = Date.now(); let st = 0, text = "";
  for (;;) {
    const r = await f(url, { method: "POST", headers: { "content-type": "application/json", "payment-signature": pay }, body });
    st = r.status; text = await r.text();
    if (st !== 202 || Date.now() - t0 > (o.waitSec ?? 90) * 1000) break;
    await new Promise((x) => setTimeout(x, 5000));
  }
  if (st !== 200) throw new Error("no receipt (" + st + "): " + text.slice(0, 200));
  const d = JSON.parse(text);
  const v: VerifyResult = await verifyReceipt({ receipt_hex: d.m4call01, request: body, result: d.result }, { trustedKeys: o.trustedKeys ?? QEDFY_NODE_KEYS, expectedAmountAtoms: +acc.amount, expectedPayer: o.feePayer.address });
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
      if (!SEND.has(args.method)) return opts.provider.request(args);
      const tx = (Array.isArray(args.params) ? args.params[0] : args.params) as any;
      const out = decodeOutflow(tx ?? {});
      if (out === null) {
        if ((opts.unknown ?? "block") === "block") decide({ decision: "DO_NOT_EXECUTE", reason: "transaction not readable as a USDC outflow (unknown: block)" });
        opts.onDecision?.({ decision: "NOT_REQUIRED", reason: "unknown transaction allowed by policy" });
        return opts.provider.request(args);
      }
      if (out === 0n || out <= above) { opts.onDecision?.({ decision: "NOT_REQUIRED", reason: out === 0n ? "no USDC outflow" : "below payoutsAboveAtoms", outflowAtoms: String(out) }); return opts.provider.request(args); }
      let reserve: bigint;
      try { reserve = await reserveOf(tx.from); } catch (e) { decide({ decision: "DO_NOT_EXECUTE", reason: "reserve unreadable: " + (e as Error).message }); throw e; }
      const base = { outflowAtoms: String(out), reserveAtoms: String(reserve), maxSafePayoutAtoms: String(maxSafePayout(reserve, floor)) };
      let r;
      try { r = await qedfyPaidCall(payoutRequest(reserve, floor, out, opts.chain === false ? undefined : prev), opts); }
      catch (e) { decide({ decision: "DO_NOT_EXECUTE", reason: "no valid QEDFY receipt (fail-closed): " + (e as Error).message, ...base }); throw e; }
      if (opts.chain !== false) prev = r.receiptSha256;
      const d: GuardDecision = { decision: r.verdict === "ALLOW" ? "EXECUTE" : "DO_NOT_EXECUTE", reason: "QEDFY " + r.verdict, verdict: r.verdict, receipt: { hex: r.receiptHex, sha256: r.receiptSha256, tx: r.tx }, result: r.result, ...base };
      decide(d);
      return opts.provider.request(args);
    },
  };
}

/** Same guard for a wallet object with `.request` (alias kept for the docs: withQedfyGuard(wallet, options)). */
export const withQedfyGuard = (provider: Eip1193, o: Omit<GuardOptions, "provider">): Eip1193 => createQedfyTransport({ ...o, provider });
