"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.guardedPayout = guardedPayout;
/** Shared non-custodial payout-guard engine used by the framework adapters. $0 preflight → one paid QEDFY check →
 * execute() only on ALLOW; Minimal Repair (max_safe_payout, no auto-splitting) on BLOCK. Honest: no hidden steps. */
const index_js_1 = require("../index.js");
const big = (x) => (typeof x === "bigint" ? x : BigInt(Math.trunc(x)));
/** Run free offline preflight, perform one paid x402 check, and execute the payout callback strictly on ALLOW. */
async function guardedPayout(cfg, intent, execute) {
    const reserve = big(intent.reserve), floor = big(intent.floor), payout = big(intent.payout);
    const graph = { unit: "USDC_micro", reserve: Number(reserve), floor: Number(floor), scenarios: [[Number(payout)]] };
    const pf = (0, index_js_1.preflight)("time_reserve_netting", graph);
    if (!pf.ok)
        return { executed: false, verdict: "PREFLIGHT_FAIL", reason: pf.reason, referrer: cfg.referrer };
    const paid = await (0, index_js_1.qedfyPaidCall)((0, index_js_1.payoutRequest)(reserve, floor, payout), { feePayer: cfg.feePayer, nodeUrl: cfg.nodeUrl, fallbackUrl: cfg.fallbackUrl, trustedKeys: cfg.trustedKeys, maxPriceAtoms: cfg.maxPriceAtoms, fetch: cfg.fetch });
    if (paid.verdict !== "ALLOW") {
        const m = (0, index_js_1.maxSafePayout)(reserve, floor), short = payout - m;
        return { executed: false, verdict: "BLOCK", receipt_sha256: paid.receiptSha256, tx: paid.tx, reason: "QEDFY BLOCK — payout would break the floor; no auto-splitting", recovery: { max_safe_payout_atoms: m.toString(), shortfall_atoms: (short > 0n ? short : 0n).toString(), auto_split: false }, referrer: cfg.referrer };
    }
    const result = await execute(intent);
    return { executed: true, verdict: "ALLOW", result, receipt_sha256: paid.receiptSha256, tx: paid.tx, referrer: cfg.referrer };
}
