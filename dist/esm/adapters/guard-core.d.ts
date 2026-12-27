/** Shared non-custodial payout-guard engine used by the framework adapters. $0 preflight → one paid QEDFY check →
 * execute() only on ALLOW; Minimal Repair (max_safe_payout, no auto-splitting) on BLOCK. Honest: no hidden steps. */
import { type FeePayer } from "../index.js";
/** Shared configuration for framework payout-guard adapters (fee-payer wallet, node endpoint, trusted keys). */
export interface QedfyGuardConfig {
    feePayer: FeePayer;
    nodeUrl?: string;
    fallbackUrl?: string;
    trustedKeys?: readonly string[];
    referrer?: string;
    maxPriceAtoms?: number;
    fetch?: typeof fetch;
}
/** Payout parameters in atomic USDC units (`reserve`, `floor`, `payout`). */
export interface PayoutIntent {
    reserve: bigint | number;
    floor: bigint | number;
    payout: bigint | number;
}
/** Structured outcome of a QEDFY-guarded payout attempt, including Minimal Repair recovery hints on BLOCK. */
export interface GuardedOutcome<R> {
    executed: boolean;
    verdict: "ALLOW" | "BLOCK" | "PREFLIGHT_FAIL";
    result?: R;
    receipt_sha256?: string;
    tx?: string;
    recovery?: {
        max_safe_payout_atoms: string;
        shortfall_atoms: string;
        auto_split: false;
    };
    reason?: string;
    referrer?: string;
}
/** Run free offline preflight, perform one paid x402 check, and execute the payout callback strictly on ALLOW. */
export declare function guardedPayout<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, intent: A, execute: (intent: A) => Promise<R>): Promise<GuardedOutcome<R>>;
