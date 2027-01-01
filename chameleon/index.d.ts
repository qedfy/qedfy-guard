export const SOLANA_MEMO_PROGRAM_ID: string;
export function toReceiptBytes(receiptInput: Uint8Array | string): Uint8Array;
export function receiptSha256Hex(receiptInput: Uint8Array | string): string;
export function buildChameleonEip3009(opts: {
  receipt: Uint8Array | string;
  from: string;
  to: string;
  valueAtoms: bigint | number | string;
  validAfter?: number;
  validBefore: number;
  trust?: Record<string, unknown>;
}): Record<string, unknown>;
export function formatSolanaReceiptMemo(
  receipt: Uint8Array | string,
  opts?: { prefixHexLen?: number; trust?: Record<string, unknown> }
): { memo: string; receipt_sha256: string; programId: string };
export function buildSolanaMemoInstruction(
  receipt: Uint8Array | string,
  opts?: { prefixHexLen?: number; trust?: Record<string, unknown> }
): { programId: string; keys: never[]; data: Buffer; memo: string; receipt_sha256: string };
