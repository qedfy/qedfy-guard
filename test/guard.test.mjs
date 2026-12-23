import test from 'node:test'; import assert from 'node:assert/strict'; import crypto from 'node:crypto';
import * as G from '../dist/esm/index.js'; import { canonical } from '@qedfy/verify';
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519'); const PIN = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
const PAYER = '0x' + 'ab'.repeat(20), FROM = '0x' + '11'.repeat(20), TO = '0x' + '22'.repeat(20);
const sha = (s) => crypto.createHash('sha256').update(s).digest();
function frame(body, result, verdict) { const b = Buffer.alloc(268); b.write('M4-CALL-v1', 0); b.writeBigUInt64BE(8453n, 16); sha(body).copy(b, 56); sha(canonical(result)).copy(b, 88);
  Buffer.from(PAYER.slice(2), 'hex').copy(b, 120); Buffer.alloc(32, 0xcd).copy(b, 140); b.writeBigUInt64BE(1n, 172); b.writeBigUInt64BE(250000n, 212); b.writeBigUInt64BE(1798000000n, 220); b[228] = 1; b[229] = verdict;
  return Buffer.concat([b, crypto.sign(null, b, privateKey)]).toString('hex'); }
function node({ price = '250000', payTo = G.QEDFY_SAFE } = {}) { const calls = []; return { calls, fetch: async (url, init) => { calls.push(init);
  const acc = { scheme: 'exact', network: 'eip155:8453', amount: price, asset: G.USDC_BASE, payTo };
  if (!init.headers['payment-signature']) return new Response('{}', { status: 402, headers: { 'payment-required': Buffer.from(JSON.stringify({ x402Version: 2, accepts: [acc] })).toString('base64') } });
  const p = JSON.parse(Buffer.from(init.headers['payment-signature'], 'base64').toString()); assert.equal(p.payload.authorization.from, PAYER); assert.equal(p.x402Version, 2);
  const g = JSON.parse(init.body).graph; const ok = g.reserve - g.scenarios[0][0] >= g.floor; const result = { kind: 'time_reserve_netting', verdict: ok ? 'ALLOW' : 'BLOCK' };
  return new Response(JSON.stringify({ m4call01: frame(init.body, result, ok ? 1 : 2), result }), { status: 200 }); } }; }
function wallet(balance) { const sent = []; return { sent, request: async ({ method, params }) => { if (method === 'eth_call') return '0x' + balance.toString(16); sent.push(method); return '0xhash'; } }; }
const feePayer = { address: PAYER, signTypedData: async (td) => { assert.equal(td.domain.name, 'USD Coin'); assert.equal(typeof td.message.value, 'bigint'); return '0x' + '01'.repeat(65); } };
const transfer = (amt) => ({ from: FROM, to: G.USDC_BASE, data: '0xa9059cbb' + TO.slice(2).padStart(64, '0') + amt.toString(16).padStart(64, '0') });
const opts = (w, n, extra = {}) => ({ provider: w, feePayer, floorAtoms: 20_000_000_000n, trustedKeys: [PIN], fetch: n.fetch, ...extra });

test('ALLOW: original transaction goes through after one paid check', async () => {
  const w = wallet(100_000_000_000n), n = node(), ds = [];
  const t = G.createQedfyTransport(opts(w, n, { onDecision: (d) => ds.push(d) }));
  assert.equal(await t.request({ method: 'eth_sendTransaction', params: [transfer(30_000_000_000n)] }), '0xhash');
  assert.deepEqual(w.sent, ['eth_sendTransaction']); assert.equal(ds[0].decision, 'EXECUTE'); assert.equal(n.calls.length, 2);
});
test('BLOCK: transaction never reaches the signer, max safe payout reported', async () => {
  const w = wallet(100_000_000_000n), n = node();
  const t = G.createQedfyTransport(opts(w, n));
  await assert.rejects(t.request({ method: 'eth_sendTransaction', params: [transfer(90_000_000_000n)] }), (e) => e instanceof G.QedfyBlockedError && e.decision.maxSafePayoutAtoms === '80000000000');
  assert.deepEqual(w.sent, []);
});
test('chain: second request carries prev_receipt_sha256 of the first', async () => {
  const w = wallet(100_000_000_000n), n = node(); const t = G.createQedfyTransport(opts(w, n));
  await t.request({ method: 'eth_sendTransaction', params: [transfer(1_000_000n)] }); await t.request({ method: 'eth_sendTransaction', params: [transfer(2_000_000n)] });
  assert.match(JSON.parse(n.calls[3].body).prev_receipt_sha256, /^[0-9a-f]{64}$/);
});
test('fail-closed: bad terms, forged receipt, unreadable and raw transactions are blocked', async () => {
  const w = wallet(100_000_000_000n);
  await assert.rejects(G.createQedfyTransport(opts(w, node({ price: '5000000' }))).request({ method: 'eth_sendTransaction', params: [transfer(1n)] }), G.QedfyBlockedError);
  await assert.rejects(G.createQedfyTransport(opts(w, node({ payTo: '0x' + '99'.repeat(20) }))).request({ method: 'eth_sendTransaction', params: [transfer(1n)] }), G.QedfyBlockedError);
  await assert.rejects(G.createQedfyTransport(opts(w, node(), { trustedKeys: ['11'.repeat(32)] })).request({ method: 'eth_sendTransaction', params: [transfer(1n)] }), G.QedfyBlockedError);
  await assert.rejects(G.createQedfyTransport(opts(w, node())).request({ method: 'eth_sendTransaction', params: [{ from: FROM, to: TO, value: '0x1' }] }), G.QedfyBlockedError);
  await assert.rejects(G.createQedfyTransport(opts(w, node())).request({ method: 'eth_sendRawTransaction', params: ['0x02'] }), G.QedfyBlockedError);
  assert.deepEqual(w.sent, []);
});
test('pass-through: reads, zero outflow, below threshold, allowed unknown', async () => {
  const w = wallet(5n), n = node();
  const t = G.createQedfyTransport(opts(w, n, { payoutsAboveAtoms: 1_000_000n, unknown: 'allow' }));
  assert.equal(await t.request({ method: 'eth_call', params: [{}] }), '0x5');
  await t.request({ method: 'eth_sendTransaction', params: [transfer(1_000_000n)] });
  await t.request({ method: 'eth_sendTransaction', params: [{ from: FROM, to: TO, value: '0x1' }] });
  assert.equal(n.calls.length, 0); assert.deepEqual(w.sent, ['eth_sendTransaction', 'eth_sendTransaction']);
});
test('decodeOutflow and payoutRequest match the node format', () => {
  assert.equal(G.decodeOutflow(transfer(7n)), 7n);
  assert.equal(G.decodeOutflow({ to: G.USDC_BASE, data: '0x095ea7b3' + '0'.repeat(64) + (9n).toString(16).padStart(64, '0') }), 9n);
  assert.equal(G.decodeOutflow({ to: TO, data: '0x' }), 0n); assert.equal(G.decodeOutflow({ to: TO, data: '0x1234' }), null);
  assert.equal(G.payoutRequest(100000000000n, 20000000000n, 90000000000n), '{"graph":{"floor":20000000000,"reserve":100000000000,"scenarios":[[90000000000]],"unit":"USDC_micro"},"kind":"time_reserve_netting"}');
});
test('EIP-1193 fee payer signs with eth_signTypedData_v4', async () => {
  const w = wallet(100_000_000_000n), n = node(); let seen;
  const fp = { address: PAYER, request: async ({ method, params }) => { seen = method; JSON.parse(params[1]); return '0x' + '02'.repeat(65); } };
  await G.createQedfyTransport({ ...opts(w, n), feePayer: fp }).request({ method: 'eth_sendTransaction', params: [transfer(1_000_000n)] });
  assert.equal(seen, 'eth_signTypedData_v4');
});
