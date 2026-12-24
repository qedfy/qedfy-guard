/** Shared non-custodial payout-guard engine used by the framework adapters. $0 preflight → one paid K8-r2 check →
 * execute() only on ALLOW; Minimal Repair (max_safe_payout, no auto-splitting) on BLOCK. Honest: no hidden steps. */
import { type FeePayer } from "../index.js";
export interface QedfyGuardConfig {
    feePayer: FeePayer;
    nodeUrl?: string;
    trustedKeys?: readonly string[];
    referrer?: string;
    maxPriceAtoms?: number;
    fetch?: typeof fetch;
}
export interface PayoutIntent {
    reserve: bigint | number;
    floor: bigint | number;
    payout: bigint | number;
}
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
export declare function guardedPayout<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, intent: A, execute: (intent: A) => Promise<R>): Promise<GuardedOutcome<R>>;
