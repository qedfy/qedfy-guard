/** Shared non-custodial payout-guard engine used by the framework adapters. $0 preflight → one paid QEDFY check →
 * execute() only on ALLOW; Minimal Repair (max_safe_payout, no auto-splitting) on BLOCK. Honest: no hidden steps. */
import { payoutRequest, qedfyPaidCall, maxSafePayout, preflight, type FeePayer } from "../index.js";

/** Shared configuration for framework payout-guard adapters (fee-payer wallet, node endpoint, trusted keys). */
export interface QedfyGuardConfig { feePayer: FeePayer; nodeUrl?: string; fallbackUrl?: string; trustedKeys?: readonly string[]; referrer?: string; maxPriceAtoms?: number; fetch?: typeof fetch; }
/** Payout parameters in atomic USDC units (`reserve`, `floor`, `payout`). */
export interface PayoutIntent { reserve: bigint | number; floor: bigint | number; payout: bigint | number; }
/** Structured outcome of a QEDFY-guarded payout attempt, including Minimal Repair recovery hints on BLOCK. */
export interface GuardedOutcome<R> {
  executed: boolean;
  verdict: "ALLOW" | "BLOCK" | "PREFLIGHT_FAIL";
  result?: R;
  receipt_sha256?: string; tx?: string;
  recovery?: { max_safe_payout_atoms: string; shortfall_atoms: string; auto_split: false };
  reason?: string;
  referrer?: string;
}
const big = (x: bigint | number): bigint => (typeof x === "bigint" ? x : BigInt(Math.trunc(x)));

/** Run free offline preflight, perform one paid x402 check, and execute the payout callback strictly on ALLOW. */
export async function guardedPayout<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, intent: A, execute: (intent: A) => Promise<R>): Promise<GuardedOutcome<R>> {
  const reserve = big(intent.reserve), floor = big(intent.floor), payout = big(intent.payout);
  const graph = { unit: "USDC_micro", reserve: Number(reserve), floor: Number(floor), scenarios: [[Number(payout)]] };
  const pf = preflight("time_reserve_netting", graph);
  if (!pf.ok) return { executed: false, verdict: "PREFLIGHT_FAIL", reason: pf.reason, referrer: cfg.referrer };
  const paid = await qedfyPaidCall(payoutRequest(reserve, floor, payout), { feePayer: cfg.feePayer, nodeUrl: cfg.nodeUrl, fallbackUrl: cfg.fallbackUrl, trustedKeys: cfg.trustedKeys, maxPriceAtoms: cfg.maxPriceAtoms, fetch: cfg.fetch });
  if (paid.verdict !== "ALLOW") {
    const m = maxSafePayout(reserve, floor), short = payout - m;
    return { executed: false, verdict: "BLOCK", receipt_sha256: paid.receiptSha256, tx: paid.tx, reason: "QEDFY BLOCK — payout would break the floor; no auto-splitting", recovery: { max_safe_payout_atoms: m.toString(), shortfall_atoms: (short > 0n ? short : 0n).toString(), auto_split: false }, referrer: cfg.referrer };
  }
  const result = await execute(intent);
  return { executed: true, verdict: "ALLOW", result, receipt_sha256: paid.receiptSha256, tx: paid.tx, referrer: cfg.referrer };
}
