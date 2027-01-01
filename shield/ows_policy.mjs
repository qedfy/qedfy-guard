// Исполняемая политика Open Wallet Standard: Base USDC и Solana USDC, отказ по умолчанию.
import { QEDFY, fail, hexBytes, isRecord, normAddress, parseStrictJson, toInt, verifyReceipt } from './m4call01_codec.mjs';
import { buildRequest } from './domain_compilers.mjs';
import { withDeadline } from './rpc_quorum.mjs';

export const SOLANA_MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
export const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
export const MAX_TIMEOUT_MS = 4500;

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = BigInt(`0x0${Buffer.from(bytes).toString('hex')}`);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = `1${s}`; }
  return s;
}

// Расширения Token-2022: разрешены только метаданные (18, 19), остальное — отказ.
const ALLOWED_EXTENSIONS = new Set([18, 19]);
export function assertCleanToken2022Mint(data) {
  const b = Buffer.from(data);
  if (b.length < 82) fail('TOKEN2022_MINT_SHAPE');
  if (b.length === 82) return;
  if (b.length < 166 || b[165] !== 1) fail('TOKEN2022_MINT_SHAPE');
  for (let i = 166; i + 4 <= b.length;) {
    const type = b.readUInt16LE(i);
    const len = b.readUInt16LE(i + 2);
    if (type === 0) return;
    if (i + 4 + len > b.length) fail('TOKEN2022_MINT_SHAPE');
    i += 4 + len;
    if (ALLOWED_EXTENSIONS.has(type)) continue;
    if (type === 1) fail('TOKEN2022_TRANSFER_FEE');
    if (type === 12) fail('TOKEN2022_PERMANENT_DELEGATE');
    fail('TOKEN2022_EXTENSION', String(type));
  }
}

export function parseSolanaTransaction(bytes) {
  const b = Buffer.from(bytes);
  let i = 0;
  const take = (n) => { if (i + n > b.length) fail('SOLANA_TX_SHAPE'); i += n; return b.subarray(i - n, i); };
  const u8 = () => take(1)[0];
  const compact = () => { let v = 0; for (let k = 0; k < 3; k++) { const x = u8(); v |= (x & 0x7f) << (7 * k); if (!(x & 0x80)) return v; } return fail('SOLANA_TX_SHAPE'); };
  take(64 * compact());
  const versioned = (b[i] & 0x80) !== 0;
  if (versioned && u8() !== 0x80) fail('SOLANA_TX_SHAPE', 'version');
  take(3);
  const keys = Array.from({ length: compact() }, () => base58(take(32)));
  take(32);
  const at = (k) => keys[k] ?? fail('SOLANA_TX_SHAPE', 'account index');
  const instructions = Array.from({ length: compact() }, () => {
    const program = at(u8());
    const accounts = [...take(compact())].map(at);
    return { program, accounts, data: Buffer.from(take(compact())) };
  });
  // Таблицы адресов прячут получателя от политики.
  if (versioned && compact() !== 0) fail('SOLANA_LOOKUP_TABLE');
  if (i !== b.length) fail('SOLANA_TX_SHAPE', 'trailing bytes');
  return instructions;
}
function solanaPayment(ctx, cfg) {
  const all = parseSolanaTransaction(hexBytes(ctx.transaction.raw_hex, String(ctx.transaction.raw_hex).replace(/^0x/, '').length / 2, 'SOLANA_TX_SHAPE'));
  const ins = all.filter((x) => x.program !== COMPUTE_BUDGET);
  if (ins.length !== 1) fail('SOLANA_INSTRUCTIONS');
  const [{ program, accounts, data }] = ins;
  if (program !== TOKEN_PROGRAM && program !== TOKEN_2022) fail('SOLANA_PROGRAM', program);
  if (program === TOKEN_2022 && data[0] === 26) fail('TOKEN2022_TRANSFER_FEE');
  if (data.length !== 10 || data[0] !== 12 || accounts.length !== 4) fail('SOLANA_INSTRUCTIONS', 'TransferChecked only');
  const [, mint, destination, authority] = accounts;
  if (program === TOKEN_2022) {
    const raw = cfg.solana.mint_accounts?.[mint];
    if (!raw) fail('TOKEN2022_MINT_UNKNOWN');
    assertCleanToken2022Mint(Buffer.from(raw, 'base64'));
  }
  if (!(cfg.solana.allowed_mints ?? [SOLANA_USDC]).includes(mint)) fail('MINT_NOT_ALLOWED');
  if (data[9] !== 6) fail('MINT_DECIMALS');
  if (authority !== cfg.solana.authority) fail('AUTHORITY_MISMATCH');
  return { to: destination, amount: toInt(data.readBigUInt64LE(1), 1n) };
}

function evmPayment(ctx) {
  const td = ctx.typed_data;
  if (td) {
    if (normAddress(td.verifying_contract) !== QEDFY.USDC || BigInt(td.domain_chain_id ?? 0) !== QEDFY.CHAIN_ID) fail('EVM_ASSET');
    const full = parseStrictJson(td.raw_json);
    const d = full.domain ?? {};
    if (td.primary_type !== 'TransferWithAuthorization' || full.primaryType !== td.primary_type) fail('EVM_TYPED_DATA');
    if (normAddress(d.verifyingContract) !== QEDFY.USDC || String(d.chainId) !== '8453') fail('EVM_ASSET');
    const v = full.message?.value;
    return { to: normAddress(full.message?.to), amount: toInt(typeof v === 'string' && /^[0-9]{1,19}$/.test(v) ? BigInt(v) : v, 1n) };
  }
  const tx = ctx.transaction;
  if (!['0', '0x0', '', undefined, null].includes(tx.value)) fail('EVM_NATIVE_VALUE');
  if (normAddress(tx.to) !== QEDFY.USDC) fail('EVM_ASSET');
  const m = /^0xa9059cbb0{24}([0-9a-f]{40})([0-9a-f]{64})$/.exec(String(tx.data).toLowerCase());
  if (!m) fail('EVM_CALLDATA');
  return { to: `0x${m[1]}`, amount: toInt(BigInt(`0x${m[2]}`), 1n) };
}

// precheck({ requestBytes, sha256 }, signal) -> { receipt, resultBytes }. Любой сбой = allow:false.
export async function evaluateOwsPolicy(ctx, { config, precheck, timeoutMs = 4000 }) {
  try {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs >= MAX_TIMEOUT_MS) fail('POLICY_TIMEOUT_CONFIG');
    if (!isRecord(ctx) || !isRecord(ctx.transaction)) fail('OWS_CONTEXT');
    let pay;
    if (ctx.chain_id === QEDFY.NETWORK) pay = evmPayment(ctx);
    else if (ctx.chain_id === SOLANA_MAINNET) pay = solanaPayment(ctx, config);
    else fail('CHAIN_NOT_ALLOWED');
    // Оплата самой проверки (ровно 250000 -> Safe) не требует новой проверки: иначе рекурсия.
    if (ctx.chain_id === QEDFY.NETWORK && pay.to === QEDFY.SAFE && pay.amount === QEDFY.PRICE_ATOMS) return { allow: true, reason: 'QEDFY_FEE' };
    const req = buildRequest('time_reserve_netting', { unit: 'USDC_micro', reserve: config.reserve, floor: config.floor, scenarios: [[pay.amount]] });
    const proof = await withDeadline((signal) => precheck({ requestBytes: req.bytes, sha256: req.sha256 }, signal), timeoutMs);
    verifyReceipt(proof.receipt, { ...config.trust, requestBytes: req.bytes, resultBytes: proof.resultBytes });
    return { allow: true, reason: 'M4_ALLOW' };
  } catch (e) {
    // Наружу уходит только код: ни контекст, ни идентификаторы кошелька и ключа не раскрываются.
    if (e?.code === 'RPC_TIMEOUT') return { allow: false, reason: 'PRECHECK_TIMEOUT' };
    return { allow: false, reason: e?.name === 'M4Error' ? e.code : 'PRECHECK_FAILED' };
  }
}
