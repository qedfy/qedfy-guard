// Непробиваемое намерение выплаты и абстрактный управляемый подписант (без сырого ключа).
import { QEDFY, assertCallUrl, fail, hexBytes, normAddress, parseCanonicalJson, toInt, verifyReceipt } from './m4call01_codec.mjs';

const BRAND = Symbol('qedfy.verified-payout-intent');
const LIVE = new WeakSet();
const SPENT = new WeakSet();

export class VerifiedPayoutIntent {
  #brand;
  constructor(token, fields) {
    if (token !== BRAND) fail('INTENT_CONSTRUCTOR_PRIVATE');
    this.#brand = BRAND;
    Object.assign(this, fields);
    Object.freeze(this);
    LIVE.add(this);
  }
  static isLive(x) { return typeof x === 'object' && x !== null && #brand in x && x.#brand === BRAND && LIVE.has(x); }
}
export function assertVerifiedIntent(x) {
  if (!VerifiedPayoutIntent.isLive(x)) fail('INTENT_NOT_VERIFIED');
  return x;
}

// Какую наибольшую выплату реально покрывает проверенный запрос.
export function coveredAtoms(request) {
  const g = request.graph;
  if (g.unit !== 'USDC_micro') fail('INTENT_UNIT', String(g.unit));
  let best = 0n;
  if (request.kind === 'time_reserve_netting') {
    for (const branch of g.scenarios) {
      let sum = 0n;
      for (const step of branch) { sum += step; if (sum > best) best = sum; }
    }
  } else if (request.kind === 'backing_roots') {
    for (const v of Object.values(g.demands)) if (v > best) best = v;
  } else if (request.kind === 'ledger_conservation') {
    for (const op of g.ops) if (op.op === 'reserve' && op.amount > best) best = op.amount;
  } else fail('INTENT_KIND', String(request.kind));
  return best;
}

export function mintVerifiedIntent({ receipt, requestBytes, resultBytes, payTo, amountAtoms, trust = {} }) {
  const r = verifyReceipt(receipt, { ...trust, requestBytes, resultBytes });
  const amount = toInt(amountAtoms, 1n);
  if (amount > coveredAtoms(parseCanonicalJson(requestBytes))) fail('INTENT_AMOUNT_NOT_COVERED', String(amount));
  return new VerifiedPayoutIntent(BRAND, {
    pay_to: normAddress(payTo),
    amount_atoms: amount,
    network: QEDFY.NETWORK,
    asset: QEDFY.USDC,
    nonce: `0x${r.receipt_sha256}`,
    receipt_sha256: r.receipt_sha256,
    req_sha256: r.req_sha256,
  });
}

// Контракт для Coinbase CDP / Privy / Turnkey / Crossmint: реализация держит ключ у себя.
export class ManagedWalletSigner {
  constructor() { if (new.target === ManagedWalletSigner) fail('SIGNER_ABSTRACT'); }
  async getAddress() { return fail('SIGNER_ABSTRACT', 'getAddress'); }
  async signTypedData(_typedData) { return fail('SIGNER_ABSTRACT', 'signTypedData'); }
}
export function assertManagedSigner(s) {
  if (!(s instanceof ManagedWalletSigner)) fail('SIGNER_NOT_MANAGED');
  for (const k of ['privateKey', 'private_key', 'secretKey', 'mnemonic', 'seed']) if (k in s) fail('SIGNER_RAW_KEY', k);
  return s;
}

export function buildTransferTypedData({ from, to, value, validAfter, validBefore, nonce }) {
  const after = toInt(validAfter);
  const before = toInt(validBefore);
  if (before <= after) fail('AUTH_WINDOW');
  return {
    domain: { name: 'USD Coin', version: '2', chainId: QEDFY.CHAIN_ID, verifyingContract: QEDFY.USDC },
    types: { TransferWithAuthorization: [
      { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
    ] },
    primaryType: 'TransferWithAuthorization',
    message: {
      from: normAddress(from), to: normAddress(to), value: toInt(value, 1n),
      validAfter: after, validBefore: before, nonce: `0x${hexBytes(nonce, 32, 'NONCE_INVALID').toString('hex')}`,
    },
  };
}
async function requestSignature(signer, build) {
  assertManagedSigner(signer);
  const typedData = build(normAddress(await signer.getAddress()));
  const signature = await signer.signTypedData(typedData);
  hexBytes(signature, 65, 'SIGNATURE_FORMAT');
  return Object.freeze({ typedData, signature });
}

// Оферта x402 v1/v2 проверяется целиком ДО обращения к подписанту.
export function checkOffer(offer, { url, maxPriceAtoms = QEDFY.PRICE_ATOMS } = {}) {
  assertCallUrl(url);
  if (offer === null || typeof offer !== 'object') fail('OFFER_SHAPE');
  if (offer.resource !== undefined) assertCallUrl(typeof offer.resource === 'string' ? offer.resource : offer.resource?.url);
  if (offer.scheme !== 'exact') fail('OFFER_SCHEME');
  if (offer.network !== QEDFY.NETWORK && offer.network !== 'base') fail('OFFER_NETWORK', String(offer.network));
  if (normAddress(offer.asset) !== QEDFY.USDC) fail('OFFER_ASSET');
  if (normAddress(offer.payTo) !== QEDFY.SAFE) fail('OFFER_PAY_TO');
  if ((offer.amount === undefined) === (offer.maxAmountRequired === undefined)) fail('OFFER_SHAPE', 'amount');
  const raw = offer.amount ?? offer.maxAmountRequired;
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,18}$/.test(raw)) fail('OFFER_AMOUNT_FORMAT', String(raw));
  const amount = toInt(BigInt(raw), 1n);
  if (amount > toInt(maxPriceAtoms, 1n)) fail('OFFER_PRICE_TOO_HIGH', raw);
  return amount;
}
export async function authorizeX402Payment({ signer, offer, url, maxPriceAtoms, nonce, validAfter, validBefore }) {
  const value = checkOffer(offer, { url, maxPriceAtoms });
  return requestSignature(signer, (from) => buildTransferTypedData({ from, to: QEDFY.SAFE, value, validAfter, validBefore, nonce }));
}
export async function signVerifiedPayout({ signer, intent, validAfter, validBefore }) {
  assertVerifiedIntent(intent);
  if (SPENT.has(intent)) fail('INTENT_ALREADY_USED');
  SPENT.add(intent);
  return requestSignature(signer, (from) => buildTransferTypedData({
    from, to: intent.pay_to, value: intent.amount_atoms, validAfter, validBefore, nonce: intent.nonce,
  }));
}
// Старые клиенты x402 v1 режут цену своим потолком maxValue: подсказка до платежа.
export function legacyV1MaxValueHint(maxValue) {
  if (typeof maxValue === 'bigint' && maxValue >= QEDFY.PRICE_ATOMS) return { ok: true };
  return { ok: false, code: 'X402_V1_MAXVALUE_TOO_LOW', hint: 'set maxValue >= 250000n' };
}
