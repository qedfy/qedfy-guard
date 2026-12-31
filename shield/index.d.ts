// Types for @qedfy/guard/shield (golden-vault reference modules, plain ESM; Node >= 20).
export declare class M4Error extends Error { code: string; detail?: string; constructor(code: string, detail?: string); }
export declare function fail(code: string, detail?: string): never;
export declare const MAX_INT: bigint;
export declare const BODY_LEN: number;
export declare const RECEIPT_LEN: number;
export declare const SIGN_DOMAIN: Uint8Array;
export declare const UNITS: readonly string[];
export declare const VERDICT: Readonly<Record<string, number>>;
export declare const QEDFY: Readonly<{ CALL_URL: string; SITE_URL: string; SAFE: string; USDC: string; NETWORK: string; CHAIN_ID: bigint; PRICE_ATOMS: bigint; ISSUER_HEX: string; [k: string]: unknown }>;

export interface TypedData { domain: Record<string, unknown>; types: Record<string, Array<{ name: string; type: string }>>; primaryType: string; message: Record<string, unknown>; }
/** Abstract signer: CDP / Privy / Turnkey / Crossmint keep the key. Subclass it; an object carrying privateKey/mnemonic/seed is refused. */
export declare abstract class ManagedWalletSigner {
  getAddress(): Promise<string>;
  signTypedData(typedData: TypedData): Promise<string>;
}
export declare function assertManagedSigner<T extends ManagedWalletSigner>(s: T): T;
export interface X402Offer { scheme?: string; network?: string; asset?: string; payTo?: string; amount?: string; maxAmountRequired?: string; resource?: string | { url?: string }; [k: string]: unknown }
/** Whole offer checked BEFORE any signer call; /v1/call only on https://api.qedfy.com. Returns the price in atoms. */
export declare function checkOffer(offer: X402Offer, o?: { url?: string; maxPriceAtoms?: bigint }): bigint;
export declare function authorizeX402Payment(a: { signer: ManagedWalletSigner; offer: X402Offer; url: string; maxPriceAtoms?: bigint; nonce: string; validAfter: bigint; validBefore: bigint }): Promise<Readonly<{ typedData: TypedData; signature: string }>>;
export declare function buildTransferTypedData(a: { from: string; to: string; value: bigint; validAfter: bigint; validBefore: bigint; nonce: string }): TypedData;
/** Legacy x402 v1 clients cap the price with maxValue: ok only for a bigint >= 250000n. */
export declare function legacyV1MaxValueHint(maxValue: unknown): { ok: true } | { ok: false; code: "X402_V1_MAXVALUE_TOO_LOW"; hint: string };
export declare class VerifiedPayoutIntent { static isLive(x: unknown): boolean; readonly pay_to: string; readonly amount_atoms: bigint; readonly nonce: string; readonly receipt_sha256: string; readonly req_sha256: string; }
export declare function assertVerifiedIntent(x: unknown): VerifiedPayoutIntent;
export declare function coveredAtoms(request: unknown): bigint;
export declare function mintVerifiedIntent(a: { receipt: Uint8Array; requestBytes: Uint8Array; resultBytes: Uint8Array; payTo: string; amountAtoms: bigint; trust?: object }): VerifiedPayoutIntent;
export declare function signVerifiedPayout(a: { signer: ManagedWalletSigner; intent: VerifiedPayoutIntent; validAfter: bigint; validBefore: bigint }): Promise<Readonly<{ typedData: TypedData; signature: string }>>;

export declare function assertCallUrl(url: unknown): string;
export declare function sha256(bytes: Uint8Array): Uint8Array;
export declare function sha256Hex(bytes: Uint8Array): string;
export declare function hexBytes(hex: string, len: number, code?: string): Uint8Array;
export declare function normAddress(a: string): string;
export declare function toInt(v: unknown, lo?: bigint, hi?: bigint, code?: string): bigint;
export declare function isRecord(v: unknown): boolean;
export declare function canonicalJson(v: unknown, depth?: number): string;
export declare function canonicalBytes(v: unknown): Uint8Array;
export declare function parseStrictJson(input: string | Uint8Array): any;
export declare function parseCanonicalJson(input: string | Uint8Array): any;
export declare function encodeReceiptBody(fields: Record<string, unknown>): Uint8Array;
export declare function decodeReceipt(bytes: Uint8Array): Record<string, any>;
export declare function ed25519Verify(pubHex: string, message: Uint8Array, signature: Uint8Array): boolean;
export declare function assertTrustedIssuer(pubHex: string, o?: { trustedIssuers?: string[]; allowSyntheticIssuer?: boolean }): void;
export declare function verifyReceipt(bytes: Uint8Array, opts?: { requestBytes?: Uint8Array; resultBytes?: Uint8Array; trustedIssuers?: string[]; allowSyntheticIssuer?: boolean }): Record<string, any>;

export interface RpcProvider { url: string; request(method: string, params: unknown[], signal?: AbortSignal): Promise<any>; }
export declare function isQuorumAttestation(x: unknown): boolean;
export declare function withDeadline<T>(task: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T>;
export declare function operatorKey(url: string): string;
export declare function httpProvider(url: string): RpcProvider;
/** Finalized-block quorum: two independent operators (one host = one vote) must agree; hung nodes are cut off by deadline. */
export declare function queryFinalizedQuorum(providers: RpcProvider[], o: { txHash: string; timeoutMs?: number }): Promise<Record<string, any>>;
