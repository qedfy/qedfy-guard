/**
 * @qedfy/guard — pre-sign guard for agent wallets. Wrap any EIP-1193 provider (viem `custom(...)`, ethers BrowserProvider,
 * a wallet SDK) so that a USDC outflow on Base is checked by QEDFY BEFORE it is signed or sent: one paid x402 call
 * (0.25 USDC from a separate fee-payer wallet), a verified M4CALL01 receipt, and only then the original request.
 * On BLOCK the transaction never reaches the signer. Fail-closed: errors block.
 */
import { type Verdict } from "@qedfy/verify";
export declare const USDC_BASE: string;
export declare const QEDFY_SAFE: string;
export declare const DEFAULT_MAX_PRICE_ATOMS: number;
export interface Eip1193 {
    request(args: {
        method: string;
        params?: unknown[] | object;
    }): Promise<any>;
}
/** The wallet that pays the 0.25 USDC fee. Keep it separate from the treasury (Burner Payer Wallet). */
export type FeePayer = {
    address: string;
    signTypedData(td: {
        domain: any;
        types: any;
        primaryType: string;
        message: any;
    }): Promise<string>;
} | {
    address: string;
    request: Eip1193["request"];
};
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
    reason: string;
    outflowAtoms?: string;
    reserveAtoms?: string;
    verdict?: string;
    receipt?: {
        hex: string;
        sha256: string;
        tx: string;
    };
    maxSafePayoutAtoms?: string;
    result?: unknown;
}
export declare class QedfyBlockedError extends Error {
    decision: GuardDecision;
    constructor(decision: GuardDecision);
}
/** USDC outflow of an eth_sendTransaction-style object, 0n if none, null if unreadable. Approve counts in full (conservative). */
export declare function decodeOutflow(tx: {
    from?: string;
    to?: string;
    data?: string;
    input?: string;
    value?: string | number | bigint;
}): bigint | null;
/** Largest payout that keeps the floor (client-computed, not a node verdict). */
export declare const maxSafePayout: (reserve: bigint, floor: bigint) => bigint;
export declare function payoutRequest(reserve: bigint, floor: bigint, payout: bigint, prev?: string): string;
export interface PaidCallResult {
    verdict: Verdict;
    receiptHex: string;
    receiptSha256: string;
    tx: string;
    result: unknown;
}
/** One paid QEDFY call over x402 v2 (exact, EIP-3009 USDC on Base). Returns the verified receipt. */
export declare function qedfyPaidCall(body: string, o: {
    feePayer: FeePayer;
    maxPriceAtoms?: number;
    nodeUrl?: string;
    trustedKeys?: readonly string[];
    fetch?: typeof fetch;
    waitSec?: number;
}): Promise<PaidCallResult>;
/**
 * createQedfyTransport: returns an EIP-1193 provider. Read-only calls pass through untouched.
 * viem:   createWalletClient({ account, chain: base, transport: custom(createQedfyTransport({ provider: window.ethereum, feePayer, floorAtoms })) })
 */
export declare function createQedfyTransport(opts: GuardOptions): Eip1193;
/** Same guard for a wallet object with `.request` (alias kept for the docs: withQedfyGuard(wallet, options)). */
export declare const withQedfyGuard: (provider: Eip1193, o: Omit<GuardOptions, "provider">) => Eip1193;
