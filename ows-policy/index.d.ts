export const SOLANA_MAINNET: string;
export const SOLANA_USDC: string;
export const TOKEN_PROGRAM: string;
export const TOKEN_2022: string;
export const MAX_TIMEOUT_MS: number;
export function base58(bytes: Uint8Array): string;
export function assertCleanToken2022Mint(data: Uint8Array): void;
export function evaluateOwsPolicy(
  ctx: Record<string, unknown>,
  opts: {
    config: Record<string, unknown>;
    precheck: (req: { requestBytes: Uint8Array; sha256: string }, signal: AbortSignal) => Promise<{ receipt: Uint8Array | string; resultBytes?: Uint8Array }>;
    timeoutMs?: number;
  }
): Promise<{ allow: boolean; reason: string }>;
