import { createHash } from 'node:crypto';
import { QEDFY, fail, verifyReceipt } from '../shield/m4call01_codec.mjs';

export const SOLANA_MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

export function toReceiptBytes(receiptInput) {
  if (receiptInput instanceof Uint8Array) {
    if (receiptInput.byteLength !== 332) fail('RECEIPT_LENGTH', `${receiptInput.byteLength}`);
    return receiptInput;
  }
  if (typeof receiptInput === 'string') {
    const s = receiptInput.trim();
    const h = s.startsWith('0x') ? s.slice(2) : s;
    const buf = /^[0-9a-fA-F]{664}$/.test(h) ? Buffer.from(h, 'hex') : Buffer.from(s, 'base64');
    if (buf.byteLength !== 332) fail('RECEIPT_LENGTH', `${buf.byteLength}`);
    return new Uint8Array(buf);
  }
  fail('RECEIPT_TYPE');
}

export function receiptSha256Hex(receiptInput) {
  return createHash('sha256').update(toReceiptBytes(receiptInput)).digest('hex');
}

export function buildChameleonEip3009({ receipt, from, to, valueAtoms, validAfter = 0, validBefore, trust }) {
  const bytes = toReceiptBytes(receipt);
  if (trust) {
    const parsed = verifyReceipt(bytes, trust);
    if (parsed.verdict !== 'ALLOW') fail('CHAMELEON_VERDICT_NOT_ALLOW', parsed.verdict);
  }
  const shaHex = createHash('sha256').update(bytes).digest('hex');
  return {
    envelope: '@qedfy/chameleon-envelope',
    mode: 1,
    receipt_sha256: shaHex,
    typed_data: {
      domain: {
        chainId: 8453,
        name: 'USD Coin',
        verifyingContract: QEDFY.USDC,
        version: '2',
      },
      primaryType: 'TransferWithAuthorization',
      types: {
        TransferWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      message: {
        from: String(from).toLowerCase(),
        to: String(to).toLowerCase(),
        value: Number.isSafeInteger(Number(valueAtoms)) ? Number(valueAtoms) : String(valueAtoms),
        validAfter: Number(validAfter),
        validBefore: Number(validBefore),
        nonce: `0x${shaHex}`,
      },
    },
  };
}

export function formatSolanaReceiptMemo(receipt, { prefixHexLen = 16, trust } = {}) {
  if (!Number.isInteger(prefixHexLen) || prefixHexLen < 12 || prefixHexLen > 32) fail('MEMO_PREFIX_LEN');
  const bytes = toReceiptBytes(receipt);
  if (trust) {
    const parsed = verifyReceipt(bytes, trust);
    if (parsed.verdict !== 'ALLOW') fail('MEMO_VERDICT_NOT_ALLOW', parsed.verdict);
  }
  const shaHex = createHash('sha256').update(bytes).digest('hex');
  const memo = `qedfy:m4call01:${shaHex.slice(0, prefixHexLen)}`;
  if (Buffer.byteLength(memo, 'utf8') >= 60) fail('MEMO_TOO_LONG');
  return { memo, receipt_sha256: shaHex, programId: SOLANA_MEMO_PROGRAM_ID };
}

export function buildSolanaMemoInstruction(receipt, opts = {}) {
  const { memo, receipt_sha256, programId } = formatSolanaReceiptMemo(receipt, opts);
  return {
    programId,
    keys: [],
    data: Buffer.from(memo, 'utf8'),
    memo,
    receipt_sha256,
  };
}
