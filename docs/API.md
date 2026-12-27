# API reference — @qedfy/guard

Generated from the published type declarations / source. Every exported symbol is listed with its signature and doc comment.

## `index.d.ts`

### `USDC_BASE`

Canonical native USDC contract address on Base mainnet (chain ID 8453).

```ts
export declare const USDC_BASE: string;
```

### `QEDFY_SAFE`

QEDFY Safe treasury address on Base verified before signing any x402 EIP-3009 fee authorization.

```ts
export declare const QEDFY_SAFE: string;
```

### `DEFAULT_MAX_PRICE_ATOMS`

Default maximum x402 check fee in USDC atomic units (250,000 = 0.25 USDC).

```ts
export declare const DEFAULT_MAX_PRICE_ATOMS: number;
```

### `Eip1193`

Minimal EIP-1193 JSON-RPC provider interface (`request({ method, params })`).

```ts
export interface Eip1193 {
    request(args: {
        method: string;
        params?: unknown[] | object;
    }): Promise<any>;
}
```

### `FeePayer`

The wallet that pays the 0.25 USDC fee. Keep it separate from the treasury (Burner Payer Wallet).

```ts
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
```

### `GuardOptions`

Configuration options for `createQedfyTransport` and `withQedfyGuard`.

```ts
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
```

### `GuardDecision`

Audit record emitted on every guarded transaction check (`EXECUTE`, `DO_NOT_EXECUTE`, or `NOT_REQUIRED`).

```ts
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
```

### `QedfyBlockedError`

Error thrown when QEDFY blocks an outflow or fails closed on an unreadable/unverified transaction.

```ts
export declare class QedfyBlockedError extends Error {
    decision: GuardDecision;
    constructor(decision: GuardDecision);
}
```

### `decodeOutflow`

USDC outflow of an eth_sendTransaction-style object, 0n if none, null if unreadable. Approve counts in full (conservative).

```ts
export declare function decodeOutflow(tx: {
    from?: string;
    to?: string;
    data?: string;
    input?: string;
    value?: string | number | bigint;
}): bigint | null;
```

### `maxSafePayout`

Largest payout that keeps the floor (client-computed, not a node verdict).

```ts
export declare const maxSafePayout: (reserve: bigint, floor: bigint) => bigint;
```

### `payoutRequest`

Build canonical `time_reserve_netting` JSON request payload for a single USDC payout check.

```ts
export declare function payoutRequest(reserve: bigint, floor: bigint, payout: bigint, prev?: string): string;
```

### `PaidCallResult`

Verified M4CALL01 verdict, hex frame, SHA-256 hash, and settlement tx returned by `qedfyPaidCall`.

```ts
export interface PaidCallResult {
    verdict: Verdict;
    receiptHex: string;
    receiptSha256: string;
    tx: string;
    result: unknown;
}
```

### `qedfyPaidCall`

One paid QEDFY call over x402 v2 (exact, EIP-3009 USDC on Base). Returns the verified receipt. Never signs twice: the EIP-3009 authorization is signed ONCE. After signing, a network error or 502/503/504 re-sends the SAME payment-signature (same nonce, same body bytes): to the same endpoint, or to `fallbackUrl` (the direct enclave) if given. A USDC nonce settles at most once, so a retry can never charge twice. Before signing (the 402 offer) the client may freely ask `fallbackUrl` for a fresh offer.

```ts
export declare function qedfyPaidCall(body: string, o: {
    feePayer: FeePayer;
    maxPriceAtoms?: number;
    nodeUrl?: string;
    fallbackUrl?: string;
    trustedKeys?: readonly string[];
    fetch?: typeof fetch;
    waitSec?: number;
}): Promise<PaidCallResult>;
```

### `createQedfyTransport`

createQedfyTransport: returns an EIP-1193 provider. Read-only calls pass through untouched. viem:   createWalletClient({ account, chain: base, transport: custom(createQedfyTransport({ provider: window.ethereum, feePayer, floorAtoms })) })

```ts
export declare function createQedfyTransport(opts: GuardOptions): Eip1193;
```

### `withQedfyGuard`

Same guard for a wallet object with `.request` (alias kept for the docs: withQedfyGuard(wallet, options)).

```ts
export declare const withQedfyGuard: (provider: Eip1193, o: Omit<GuardOptions, "provider">) => Eip1193;
```

### `validateGraph`

Throw if the node would refuse this graph (public input rules, V<=100/E<=9900/scenarios<=32/path<=100/ops<=512). Free, offline.

```ts
export declare function validateGraph(kind: string, g: any): void;
```

### `backingLoop`

A directed loop in a backing graph (an asset that ends up backing itself), or null. Free, offline.

```ts
export declare function backingLoop(edges: Array<[string, string, number]>): string[] | null;
```

### `preflight`

$0 preflight: validateGraph + (for backing_roots) a loop check, before any network call or EIP-3009 authorization.

```ts
export declare function preflight(kind: string, graph: any): {
    ok: boolean;
    reason?: string;
    loop?: string[];
};
```

### `Fetch428Options`

Options for the client-side 428 auto-pass.

```ts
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
```

### `fetchWithQedfy428`

fetchWithQedfy428: a drop-in fetch that auto-passes an HTTP 428 "QEDFY receipt required" gate. On 428 it reads X-QEDFY-Challenge, pays for EXACTLY challenge.canonical_request (one 0.25 USDC x402 call from the fee-payer), verifies the M4CALL01 offline, and replays the original request with X-QEDFY-Receipt. On BLOCK it throws QedfyBlockedError and never replays. Fail-closed.

```ts
export declare function fetchWithQedfy428(input: string | URL | Request, init: RequestInit | undefined, opts: Fetch428Options): Promise<Response>;
```

### `resolveNode`

Resolve the node endpoint. QEDFY_NODE wins (explicit). Else, if QEDFY_GATEWAY is set, use it with the direct enclave as transparent fallback. Else the direct enclave. Lets a published package talk to https://api.qedfy.com and fall back to the direct enclave, with zero change to the default.

```ts
export declare function resolveNode(): {
    url: string;
    fallbackUrl?: string;
};
```

## `guard-core.d.ts`

### `QedfyGuardConfig`

Shared configuration for framework payout-guard adapters (fee-payer wallet, node endpoint, trusted keys).

```ts
export interface QedfyGuardConfig {
    feePayer: FeePayer;
    nodeUrl?: string;
    fallbackUrl?: string;
    trustedKeys?: readonly string[];
    referrer?: string;
    maxPriceAtoms?: number;
    fetch?: typeof fetch;
}
```

### `PayoutIntent`

Payout parameters in atomic USDC units (`reserve`, `floor`, `payout`).

```ts
export interface PayoutIntent {
    reserve: bigint | number;
    floor: bigint | number;
    payout: bigint | number;
}
```

### `GuardedOutcome`

Structured outcome of a QEDFY-guarded payout attempt, including Minimal Repair recovery hints on BLOCK.

```ts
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
```

### `guardedPayout`

Run free offline preflight, perform one paid x402 check, and execute the payout callback strictly on ALLOW.

```ts
export declare function guardedPayout<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, intent: A, execute: (intent: A) => Promise<R>): Promise<GuardedOutcome<R>>;
```

## `coinbase-agentkit.d.ts`

### `AgentKitAction`

Minimal structural interface matching a Coinbase AgentKit action.

```ts
export interface AgentKitAction<A, R> {
    name: string;
    description: string;
    invoke: (args: A) => Promise<R>;
}
```

### `qedfyGuardAgentKitAction`

Wrap a Coinbase AgentKit payout action with a pre-execution QEDFY solvency check over x402.

```ts
export declare function qedfyGuardAgentKitAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: AgentKitAction<A, R>): AgentKitAction<A, GuardedOutcome<R>>;
```

## `elizaos-plugin.d.ts`

### `ElizaAction`

Minimal structural interface matching an ElizaOS action.

```ts
export interface ElizaAction<A, R> {
    name: string;
    handler: (args: A) => Promise<R>;
}
```

### `LangGraphTool`

Minimal structural interface matching a LangGraph / LangChain async tool.

```ts
export interface LangGraphTool<A, R> {
    name: string;
    invoke: (args: A) => Promise<R>;
}
```

### `ElizaPlugin`

Structural descriptor of an ElizaOS plugin bundling QEDFY-guarded payout actions.

```ts
export interface ElizaPlugin<A, R> {
    name: string;
    description: string;
    actions: Array<ElizaAction<A, GuardedOutcome<R>>>;
}
```

### `qedfyElizaAction`

Wrap an ElizaOS payout action so execution proceeds only on a verified QEDFY ALLOW receipt.

```ts
export declare function qedfyElizaAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: ElizaAction<A, R>): ElizaAction<A, GuardedOutcome<R>>;
```

### `qedfyLangGraphTool`

Wrap a LangGraph tool so execution proceeds only on a verified QEDFY ALLOW receipt.

```ts
export declare function qedfyLangGraphTool<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: LangGraphTool<A, R>): LangGraphTool<A, GuardedOutcome<R>>;
```

### `qedfyElizaPlugin`

Build an ElizaOS plugin wrapping an array of payout actions with the QEDFY non-custodial guard.

```ts
export declare function qedfyElizaPlugin<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, actions: Array<ElizaAction<A, R>>): ElizaPlugin<A, R>;
```
