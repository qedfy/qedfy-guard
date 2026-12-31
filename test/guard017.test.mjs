// @qedfy/guard 0.1.7 — приёмка. Без сети: локальные серверы 127.0.0.1 и подменённый fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PKG = new URL('../', import.meta.url);
const G = await import(new URL('dist/esm/index.js', PKG));
const S = await import(new URL('shield/index.mjs', PKG));

const SAFE = '0x06ff39b10ac09d48f391aadec277b6e093676826', USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const offerHdr = (o = {}) => Buffer.from(JSON.stringify({ x402Version: 2, accepts: [{ scheme: 'exact', network: 'eip155:8453', amount: '250000', payTo: SAFE, asset: USDC, maxTimeoutSeconds: 300, extra: { name: 'USD Coin', version: '2' }, ...o }] })).toString('base64');
const r402 = () => new Response('{}', { status: 402, headers: { 'payment-required': offerHdr() } });
const r503 = (ra = '5') => new Response('{"error":"ENCLAVE_UPSTREAM_UNAVAILABLE","status":"WAIT","charged":false,"retryable":true,"retry_after_seconds":5}', { status: 503, headers: { 'content-type': 'application/json', 'retry-after': ra } });
const payer = () => { const p = { address: '0x' + 'a1'.repeat(20), signs: 0, async signTypedData() { p.signs++; return '0x' + '11'.repeat(65); } }; return p; };
const NODE = 'https://api.qedfy.com';

// ---------- 503 charged:false до подписи ----------
test('1. оферта: 503 charged:false дважды → повтор → 402 → подпись ровно один раз', async () => {
  const calls = []; const fp = payer();
  const f = async (u, init) => { calls.push(init.headers['payment-signature'] ? 'paid' : 'offer'); const n = calls.filter((c) => c === 'offer').length;
    if (!init.headers['payment-signature']) return n <= 2 ? r503() : r402();
    return new Response('stop', { status: 400 }); };
  await assert.rejects(G.qedfyPaidCall('{}', { feePayer: fp, nodeUrl: NODE, fetch: f, waitSec: 0, offerRetryCapMs: 5 }), /NOT re-signed/);
  assert.deepEqual(calls, ['offer', 'offer', 'offer', 'paid']);
  assert.equal(fp.signs, 1);
});
test('2. оферта: 503 все попытки → честный отказ, подписант не тронут, попыток = OFFER_ATTEMPTS', async () => {
  let n = 0; const fp = payer();
  await assert.rejects(G.qedfyPaidCall('{}', { feePayer: fp, nodeUrl: NODE, fetch: async () => { n++; return r503(); }, offerRetryCapMs: 5 }), /expected 402 offer, got 503/);
  assert.equal(n, G.OFFER_ATTEMPTS); assert.equal(G.OFFER_ATTEMPTS, 3); assert.equal(fp.signs, 0);
});
test('3. оферта: обрыв сети тоже повторяется; 400 не повторяется', async () => {
  let n = 0; const fp = payer();
  const f = async (u, init) => { if (init.headers['payment-signature']) return new Response('stop', { status: 400 }); n++; if (n === 1) throw new TypeError('fetch failed'); return r402(); };
  await assert.rejects(G.qedfyPaidCall('{}', { feePayer: fp, nodeUrl: NODE, fetch: f, waitSec: 0, offerRetryCapMs: 5 }), /NOT re-signed/);
  assert.equal(n, 2);
  let m = 0;
  await assert.rejects(G.qedfyPaidCall('{}', { feePayer: fp, nodeUrl: NODE, fetch: async () => { m++; return new Response('bad', { status: 400 }); }, offerRetryCapMs: 5 }), /expected 402 offer, got 400/);
  assert.equal(m, 1);
});
test('4. с fallbackUrl поведение 0.1.6: одна попытка на основной, затем прямой анклав', async () => {
  const urls = []; const fp = payer();
  const f = async (u, init) => { urls.push(String(u)); if (init.headers['payment-signature']) return new Response('stop', { status: 400 }); return String(u).startsWith(NODE) ? r503() : r402(); };
  await assert.rejects(G.qedfyPaidCall('{}', { feePayer: fp, nodeUrl: NODE, fallbackUrl: 'https://enclave.example', fetch: f, waitSec: 0 }), /NOT re-signed/);
  assert.deepEqual(urls.slice(0, 2), [NODE + '/v1/call', 'https://enclave.example/v1/call']);
});
test('5. Retry-After ограничен потолком (не ждём 5 с в тесте), плохие условия оплаты — без подписи', async () => {
  const t0 = Date.now(); const fp = payer(); let n = 0;
  await assert.rejects(G.qedfyPaidCall('{}', { feePayer: fp, nodeUrl: NODE, fetch: async () => (++n < 3 ? r503('5') : new Response('{}', { status: 402, headers: { 'payment-required': offerHdr({ payTo: '0x' + 'b2'.repeat(20) }) } })), offerRetryCapMs: 20 }), /unexpected payment terms/);
  assert.ok(Date.now() - t0 < 1500, 'ждали слишком долго'); assert.equal(fp.signs, 0);
});

// ---------- shield (эталон сейфа) ----------
class Cdp extends S.ManagedWalletSigner { constructor() { super(); this.reqs = []; } async getAddress() { return '0x' + 'a1'.repeat(20); } async signTypedData(td) { this.reqs.push(td); return '0x' + '22'.repeat(65); } }
const offer = (o = {}) => ({ scheme: 'exact', network: 'eip155:8453', asset: USDC, payTo: SAFE, amount: '250000', ...o });
const auth = (signer, o, url = S.QEDFY.CALL_URL) => S.authorizeX402Payment({ signer, offer: o, url, maxPriceAtoms: 250000n, nonce: '0x' + '33'.repeat(32), validAfter: 0n, validBefore: 1798000600n });
test('6. ManagedWalletSigner: подкласс подписывает, сырой ключ и чужой объект — отказ до подписи', async () => {
  const s = new Cdp(); const r = await auth(s, offer());
  assert.equal(r.typedData.message.value, 250000n); assert.equal(s.reqs.length, 1);
  const raw = new Cdp(); raw.privateKey = '0x01';
  await assert.rejects(auth(raw, offer()), (e) => e.code === 'SIGNER_RAW_KEY');
  await assert.rejects(auth({ getAddress: async () => '0x', signTypedData: async () => '0x' }, offer()), (e) => e.code === 'SIGNER_NOT_MANAGED');
  assert.throws(() => new S.ManagedWalletSigner(), (e) => e.code === 'SIGNER_ABSTRACT');
});
test('7. allowlist https://api.qedfy.com и maxValue >= 250000n', async () => {
  const s = new Cdp();
  for (const u of ['https://qedfy.com/v1/call', 'http://api.qedfy.com/v1/call', 'https://api.qedfy.com/v1/call/']) await assert.rejects(auth(s, offer(), u), (e) => e.code === 'CALL_URL_REFUSED');
  await assert.rejects(auth(s, offer({ amount: '250001' })), (e) => e.code === 'OFFER_PRICE_TOO_HIGH');
  assert.equal(s.reqs.length, 0);
  assert.equal(S.legacyV1MaxValueHint(250000n).ok, true);
  assert.equal(S.legacyV1MaxValueHint(249999n).code, 'X402_V1_MAXVALUE_TOO_LOW');
});

// ---------- preload + qedfy-run ----------
async function rpcServer(t) {
  const seen = [];
  const srv = createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push(JSON.parse(b).method); res.setHeader('content-type', 'application/json'); res.end('{"jsonrpc":"2.0","id":1,"result":"0xabc"}'); }); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  return { url: `http://127.0.0.1:${srv.address().port}`, seen };
}
const rpc = (url, method) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: ['0x02'] }) });
const P = await import(new URL('preload/index.mjs', PKG));
test('8. preload: strict режет неохраняемую отправку ДО сети, чтение проходит, установка одна', async (t) => {
  const s = await rpcServer(t); process.env.QEDFY_GUARD = 'strict'; t.after(() => { delete process.env.QEDFY_GUARD; });
  await assert.rejects(rpc(s.url, 'eth_sendRawTransaction'), (e) => e.code === 'UNGUARDED_SEND');
  await assert.rejects(rpc(s.url, 'eth_sendBundle'), (e) => e.code === 'UNGUARDED_SEND');
  assert.equal((await rpc(s.url, 'eth_blockNumber')).status, 200);
  assert.deepEqual(s.seen, ['eth_blockNumber']);
  assert.equal(P.install(), false, 'повторная установка');
});
test('9. preload: /v1/call на qedfy.com только через api. — отказ без сети', async () => {
  await assert.rejects(fetch('https://qedfy.com/v1/call', { method: 'POST', body: '{}' }), (e) => e.code === 'CALL_URL_REFUSED');
  await assert.rejects(fetch('http://api.qedfy.com/v1/call', { method: 'POST', body: '{}' }), (e) => e.code === 'CALL_URL_REFUSED');
});
test('10. preload strict + withQedfyGuard: решённая гвардом отправка проходит, мимо гварда — нет', async (t) => {
  const s = await rpcServer(t); process.env.QEDFY_GUARD = 'strict'; t.after(() => { delete process.env.QEDFY_GUARD; });
  const provider = { request: async ({ method, params }) => (await (await fetch(s.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result };
  const guarded = G.withQedfyGuard(provider, { feePayer: payer(), floorAtoms: 0, unknown: 'allow' });
  assert.equal(await guarded.request({ method: 'eth_sendRawTransaction', params: ['0x02'] }), '0xabc');
  await assert.rejects(provider.request({ method: 'eth_sendRawTransaction', params: ['0x02'] }), (e) => e.code === 'UNGUARDED_SEND');
  const blocking = G.withQedfyGuard(provider, { feePayer: payer(), floorAtoms: 0 });
  await assert.rejects(blocking.request({ method: 'eth_sendRawTransaction', params: ['0x02'] }), (e) => e.name === 'QedfyBlockedError');
  assert.deepEqual(s.seen, ['eth_sendRawTransaction']);
});
test('11. preload audit (по умолчанию): пропускает и пишет одну строку JSON', async (t) => {
  const s = await rpcServer(t); const lines = []; const w = process.stderr.write; process.stderr.write = (x) => (lines.push(String(x)), true);
  try { assert.equal((await rpc(s.url, 'eth_sendRawTransaction')).status, 200); } finally { process.stderr.write = w; }
  assert.equal(lines.length, 1); assert.deepEqual(JSON.parse(lines[0]).unguarded, ['eth_sendRawTransaction']);
});
test('12. qedfy-run: дочерний процесс получает preload; strict режет отправку, код выхода дочернего', async (t) => {
  const s = await rpcServer(t);
  const bin = fileURLToPath(new URL('bin/qedfy-run.mjs', PKG));
  const code = `fetch(${JSON.stringify(s.url)},{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_sendRawTransaction',params:['0x02']})}).then(()=>process.exit(0),e=>{console.error(e.code);process.exit(3)})`;
  const r = await new Promise((ok) => { const c = spawn(process.execPath, [bin, process.execPath, '-e', code], { env: { ...process.env, QEDFY_GUARD: 'strict', NODE_OPTIONS: '' } }); let err = ''; c.stderr.on('data', (d) => (err += d)); c.on('exit', (st) => ok({ st, err })); });
  assert.equal(r.st, 3); assert.match(r.err, /UNGUARDED_SEND/); assert.deepEqual(s.seen, []);
  const h = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
  assert.equal(h.status, 0); assert.match(h.stdout, /QEDFY_GUARD=strict\|audit\|off/);
});
