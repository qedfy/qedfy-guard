/**
 * @qedfy/guard — pre-sign guard for agent wallets. Wrap any EIP-1193 provider (viem `custom(...)`, ethers BrowserProvider,
 * a wallet SDK) so that a USDC outflow on Base is checked by QEDFY BEFORE it is signed or sent: one paid x402 call
 * (0.25 USDC from a separate fee-payer wallet), a verified M4CALL01 receipt, and only then the original request.
 * On BLOCK the transaction never reaches the signer. Fail-closed: errors block.
 */
import { type Verdict, type ReceiptInput } from "@qedfy/verify";
/** Canonical native USDC contract address on Base mainnet (chain ID 8453). */
export declare const USDC_BASE: string;
/** QEDFY Safe treasury address on Base verified before signing any x402 EIP-3009 fee authorization. */
export declare const QEDFY_SAFE: string;
/** Default maximum x402 check fee in USDC atomic units (250,000 = 0.25 USDC). */
export declare const DEFAULT_MAX_PRICE_ATOMS: number;
/** Minimal EIP-1193 JSON-RPC provider interface (`request({ method, params })`). */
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
    /** Minimal Repair: present on BLOCK. The largest payout that would keep the floor — client-computed, NO auto-splitting. */
    recovery?: {
        maxSafePayoutAtoms: string;
        note: string;
    };
}
/** Error thrown when QEDFY blocks an outflow or fails closed on an unreadable/unverified transaction. */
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
/** Build canonical `time_reserve_netting` JSON request payload for a single USDC payout check. */
export declare function payoutRequest(reserve: bigint, floor: bigint, payout: bigint, prev?: string): string;
/** Verified M4CALL01 verdict, hex frame, SHA-256 hash, and settlement tx returned by `qedfyPaidCall`. */
export interface PaidCallResult {
    verdict: Verdict;
    receiptHex: string;
    receiptSha256: string;
    tx: string;
    result: unknown;
}
/** Offer (unsigned) attempts on a transient answer; nothing is signed or charged before the offer is read. */
export declare const OFFER_ATTEMPTS = 3;
/**
 * One paid QEDFY call over x402 v2 (exact, EIP-3009 USDC on Base). Returns the verified receipt.
 * Never signs twice: the EIP-3009 authorization is signed ONCE. After signing, a network error or 502/503/504
 * re-sends the SAME payment-signature (same nonce, same body bytes): to the same endpoint, or to `fallbackUrl`
 * (the direct enclave) if given. A USDC nonce settles at most once, so a retry can never charge twice.
 * Before signing (the 402 offer) the client may freely ask `fallbackUrl` for a fresh offer.
 */
export declare function qedfyPaidCall(body: string, o: {
    feePayer: FeePayer;
    maxPriceAtoms?: number;
    nodeUrl?: string;
    fallbackUrl?: string;
    trustedKeys?: readonly string[];
    fetch?: typeof fetch;
    waitSec?: number;
    offerAttempts?: number;
    offerRetryCapMs?: number;
}): Promise<PaidCallResult>;
/**
 * createQedfyTransport: returns an EIP-1193 provider. Read-only calls pass through untouched.
 * viem:   createWalletClient({ account, chain: base, transport: custom(createQedfyTransport({ provider: window.ethereum, feePayer, floorAtoms })) })
 */
export declare function createQedfyTransport(opts: GuardOptions): Eip1193;
/** Same guard for a wallet object with `.request` (alias kept for the docs: withQedfyGuard(wallet, options)). */
export declare const withQedfyGuard: (provider: Eip1193, o: Omit<GuardOptions, "provider">) => Eip1193;
/** Throw if the node would refuse this graph (public input rules, V<=100/E<=9900/scenarios<=32/path<=100/ops<=512). Free, offline. */
export declare function validateGraph(kind: string, g: any): void;
/** A directed loop in a backing graph (an asset that ends up backing itself), or null. Free, offline. */
export declare function backingLoop(edges: Array<[string, string, number]>): string[] | null;
/** $0 preflight: validateGraph + (for backing_roots) a loop check, before any network call or EIP-3009 authorization. */
export declare function preflight(kind: string, graph: any): {
    ok: boolean;
    reason?: string;
    loop?: string[];
};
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
/**
 * fetchWithQedfy428: a drop-in fetch that auto-passes an HTTP 428 "QEDFY receipt required" gate.
 * On 428 it reads X-QEDFY-Challenge, pays for EXACTLY challenge.canonical_request (one 0.25 USDC x402 call from the
 * fee-payer), verifies the M4CALL01 offline, and replays the original request with X-QEDFY-Receipt. On BLOCK it throws
 * QedfyBlockedError and never replays. Fail-closed.
 */
export declare function fetchWithQedfy428(input: string | URL | Request, init: RequestInit | undefined, opts: Fetch428Options): Promise<Response>;
/** Resolve the node endpoint. QEDFY_NODE wins (explicit). Else, if QEDFY_GATEWAY is set, use it with the
 * direct enclave as transparent fallback. Else the direct enclave. Lets a published package talk to
 * https://api.qedfy.com and fall back to the direct enclave, with zero change to the default. */
export declare function resolveNode(): {
    url: string;
    fallbackUrl?: string;
};
export * from "./adapters/guard-core.js";
export * from "./adapters/coinbase-agentkit.js";
export * from "./adapters/elizaos-plugin.js";
