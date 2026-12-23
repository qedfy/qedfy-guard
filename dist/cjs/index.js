"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withQedfyGuard = exports.maxSafePayout = exports.QedfyBlockedError = exports.DEFAULT_MAX_PRICE_ATOMS = exports.QEDFY_SAFE = exports.USDC_BASE = void 0;
exports.decodeOutflow = decodeOutflow;
exports.payoutRequest = payoutRequest;
exports.qedfyPaidCall = qedfyPaidCall;
exports.createQedfyTransport = createQedfyTransport;
/**
 * @qedfy/guard — pre-sign guard for agent wallets. Wrap any EIP-1193 provider (viem `custom(...)`, ethers BrowserProvider,
 * a wallet SDK) so that a USDC outflow on Base is checked by QEDFY BEFORE it is signed or sent: one paid x402 call
 * (0.25 USDC from a separate fee-payer wallet), a verified M4CALL01 receipt, and only then the original request.
 * On BLOCK the transaction never reaches the signer. Fail-closed: errors block.
 */
const verify_1 = require("@qedfy/verify");
exports.USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
exports.QEDFY_SAFE = "0x06ff39b10ac09d48f391aadec277b6e093676826";
exports.DEFAULT_MAX_PRICE_ATOMS = 250000;
class QedfyBlockedError extends Error {
    decision;
    constructor(decision) {
        super("QEDFY: " + decision.reason);
        this.decision = decision;
        this.name = "QedfyBlockedError";
    }
}
exports.QedfyBlockedError = QedfyBlockedError;
const SEL = { transfer: "a9059cbb", transferFrom: "23b872dd", approve: "095ea7b3" };
const MAXI = (1n << 62n) - 1n;
const lower = (s) => (s ?? "").toLowerCase();
/** USDC outflow of an eth_sendTransaction-style object, 0n if none, null if unreadable. Approve counts in full (conservative). */
function decodeOutflow(tx) {
    const data = lower(tx.data ?? tx.input ?? "0x").replace(/^0x/, "");
    const value = BigInt(tx.value ?? 0);
    if (lower(tx.to) !== lower(exports.USDC_BASE))
        return value === 0n && data === "" ? 0n : null;
    if (value !== 0n)
        return null;
    const sel = data.slice(0, 8), w = (i) => data.slice(8 + 64 * i, 8 + 64 * (i + 1));
    if (sel === SEL.transfer && data.length >= 8 + 128)
        return BigInt("0x" + w(1));
    if (sel === SEL.approve && data.length >= 8 + 128)
        return BigInt("0x" + w(1));
    if (sel === SEL.transferFrom && data.length >= 8 + 192)
        return BigInt("0x" + w(2));
    return null;
}
/** Largest payout that keeps the floor (client-computed, not a node verdict). */
const maxSafePayout = (reserve, floor) => (reserve > floor ? reserve - floor : 0n);
exports.maxSafePayout = maxSafePayout;
function payoutRequest(reserve, floor, payout, prev) {
    for (const v of [reserve, floor, payout])
        if (v < 0n || v > MAXI)
            throw new Error("amount out of range");
    const r = { kind: "time_reserve_netting", graph: { unit: "USDC_micro", reserve: Number(reserve), floor: Number(floor), scenarios: [[Number(payout)]] } };
    if ([reserve, floor, payout].some((v) => v > BigInt(Number.MAX_SAFE_INTEGER)))
        throw new Error("amounts above 2^53 atoms are not supported by this client");
    if (prev)
        r.prev_receipt_sha256 = prev;
    return (0, verify_1.canonical)(r);
}
const b64 = (s) => { const b = new TextEncoder().encode(s); let x = ""; b.forEach((c) => (x += String.fromCharCode(c))); return btoa(x); };
const unb64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
const rand32 = () => "0x" + Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, "0")).join("");
/** One paid QEDFY call over x402 v2 (exact, EIP-3009 USDC on Base). Returns the verified receipt. */
async function qedfyPaidCall(body, o) {
    const f = o.fetch ?? fetch, url = (o.nodeUrl ?? verify_1.QEDFY_NODE_URL) + "/v1/call", max = o.maxPriceAtoms ?? exports.DEFAULT_MAX_PRICE_ATOMS;
    const r1 = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body });
    if (r1.status !== 402)
        throw new Error("expected 402 offer, got " + r1.status + " " + (await r1.text()).slice(0, 200));
    const acc = JSON.parse(unb64(r1.headers.get("payment-required") ?? "")).accepts[0];
    if (lower(acc.payTo) !== exports.QEDFY_SAFE || acc.network !== "eip155:8453" || lower(acc.asset) !== lower(exports.USDC_BASE) || !/^\d+$/.test(acc.amount) || +acc.amount <= 0 || +acc.amount > max)
        throw new Error("unexpected payment terms (nothing charged): " + JSON.stringify(acc));
    const vb = Math.floor(Date.now() / 1000) + 240, nonce = rand32();
    const auth = { from: o.feePayer.address, to: acc.payTo, value: acc.amount, validAfter: "0", validBefore: String(vb), nonce };
    const domain = { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: exports.USDC_BASE };
    const TWA = [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }];
    let signature;
    if ("signTypedData" in o.feePayer) {
        signature = await o.feePayer.signTypedData({ domain, types: { TransferWithAuthorization: TWA }, primaryType: "TransferWithAuthorization",
            message: { ...auth, value: BigInt(auth.value), validAfter: 0n, validBefore: BigInt(vb) } });
    }
    else {
        const EIP712Domain = [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }];
        signature = await o.feePayer.request({ method: "eth_signTypedData_v4", params: [o.feePayer.address, JSON.stringify({ domain, types: { EIP712Domain, TransferWithAuthorization: TWA }, primaryType: "TransferWithAuthorization", message: auth })] });
    }
    const pay = b64(JSON.stringify({ x402Version: 2, accepted: acc, payload: { signature, authorization: auth }, extensions: { "payment-identifier": { info: { id: "guard-" + rand32().slice(2, 26) } } } }));
    const t0 = Date.now();
    let st = 0, text = "";
    for (;;) {
        const r = await f(url, { method: "POST", headers: { "content-type": "application/json", "payment-signature": pay }, body });
        st = r.status;
        text = await r.text();
        if (st !== 202 || Date.now() - t0 > (o.waitSec ?? 90) * 1000)
            break;
        await new Promise((x) => setTimeout(x, 5000));
    }
    if (st !== 200)
        throw new Error("no receipt (" + st + "): " + text.slice(0, 200));
    const d = JSON.parse(text);
    const v = await (0, verify_1.verifyReceipt)({ receipt_hex: d.m4call01, request: body, result: d.result }, { trustedKeys: o.trustedKeys ?? verify_1.QEDFY_NODE_KEYS, expectedAmountAtoms: +acc.amount, expectedPayer: o.feePayer.address });
    if (!v.valid)
        throw new Error("receipt check failed: " + v.reasons.join("; "));
    return { verdict: v.verdict, receiptHex: d.m4call01, receiptSha256: v.receiptSha256, tx: v.fields.tx, result: d.result };
}
const SEND = new Set(["eth_sendTransaction", "eth_signTransaction", "wallet_sendTransaction"]);
const RAW = new Set(["eth_sendRawTransaction", "eth_sendRawTransactionSync"]);
/**
 * createQedfyTransport: returns an EIP-1193 provider. Read-only calls pass through untouched.
 * viem:   createWalletClient({ account, chain: base, transport: custom(createQedfyTransport({ provider: window.ethereum, feePayer, floorAtoms })) })
 */
function createQedfyTransport(opts) {
    let prev;
    const floor = BigInt(opts.floorAtoms), above = opts.payoutsAboveAtoms === undefined ? -1n : BigInt(opts.payoutsAboveAtoms);
    const decide = (d) => { opts.onDecision?.(d); if (d.decision === "DO_NOT_EXECUTE")
        throw new QedfyBlockedError(d); };
    const reserveOf = opts.reserveAtoms ?? (async (from) => BigInt(await opts.provider.request({ method: "eth_call", params: [{ to: exports.USDC_BASE, data: "0x70a08231" + lower(from).replace(/^0x/, "").padStart(64, "0") }, "latest"] })));
    return {
        async request(args) {
            if (RAW.has(args.method) && (opts.unknown ?? "block") === "block")
                decide({ decision: "DO_NOT_EXECUTE", reason: "raw signed transaction cannot be checked before signing; send through eth_sendTransaction or set unknown: 'allow'" });
            if (!SEND.has(args.method))
                return opts.provider.request(args);
            const tx = (Array.isArray(args.params) ? args.params[0] : args.params);
            const out = decodeOutflow(tx ?? {});
            if (out === null) {
                if ((opts.unknown ?? "block") === "block")
                    decide({ decision: "DO_NOT_EXECUTE", reason: "transaction not readable as a USDC outflow (unknown: block)" });
                opts.onDecision?.({ decision: "NOT_REQUIRED", reason: "unknown transaction allowed by policy" });
                return opts.provider.request(args);
            }
            if (out === 0n || out <= above) {
                opts.onDecision?.({ decision: "NOT_REQUIRED", reason: out === 0n ? "no USDC outflow" : "below payoutsAboveAtoms", outflowAtoms: String(out) });
                return opts.provider.request(args);
            }
            let reserve;
            try {
                reserve = await reserveOf(tx.from);
            }
            catch (e) {
                decide({ decision: "DO_NOT_EXECUTE", reason: "reserve unreadable: " + e.message });
                throw e;
            }
            const base = { outflowAtoms: String(out), reserveAtoms: String(reserve), maxSafePayoutAtoms: String((0, exports.maxSafePayout)(reserve, floor)) };
            let r;
            try {
                r = await qedfyPaidCall(payoutRequest(reserve, floor, out, opts.chain === false ? undefined : prev), opts);
            }
            catch (e) {
                decide({ decision: "DO_NOT_EXECUTE", reason: "no valid QEDFY receipt (fail-closed): " + e.message, ...base });
                throw e;
            }
            if (opts.chain !== false)
                prev = r.receiptSha256;
            const d = { decision: r.verdict === "ALLOW" ? "EXECUTE" : "DO_NOT_EXECUTE", reason: "QEDFY " + r.verdict, verdict: r.verdict, receipt: { hex: r.receiptHex, sha256: r.receiptSha256, tx: r.tx }, result: r.result, ...base };
            decide(d);
            return opts.provider.request(args);
        },
    };
}
/** Same guard for a wallet object with `.request` (alias kept for the docs: withQedfyGuard(wallet, options)). */
const withQedfyGuard = (provider, o) => createQedfyTransport({ ...o, provider });
exports.withQedfyGuard = withQedfyGuard;
