import { test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { canonical } from "@qedfy/verify";
import { qedfyPaidCall, USDC_BASE, QEDFY_SAFE } from "../dist/esm/index.js";

const enc = new TextEncoder();
const toHex = (b) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
const sha = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const FEEPAYER = "0x7be2e8df9b7da4f70362b4be3914e7229c884060";
const BODY = JSON.stringify({ kind: "time_reserve_netting", graph: { unit: "USDC_micro", reserve: 100, floor: 10, scenarios: [[20]] } });

// gateway-style offer (extra fields, checksummed addresses) — the client must normalise it
const OFFER = { x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", asset: USDC_BASE, payTo: "0x06FF39B10aC09d48F391aAdec277B6E093676826", amount: "250000",
  resource: "https://api.qedfy.com/v1/call", description: "x", mimeType: "application/json", maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } }] };

async function frameFor(sk, raw) {
  const result = { verdict: "ALLOW" };
  const b = new Uint8Array(268);
  b.set(enc.encode("M4-CALL-v1"), 0); new DataView(b.buffer).setBigUint64(16, 8453n, false);
  b.set((await sha(enc.encode(raw))).slice(0, 32), 56); b.set((await sha(enc.encode(canonical(result)))).slice(0, 32), 88);
  b.set(Uint8Array.from(FEEPAYER.slice(2).match(/../g).map((h) => parseInt(h, 16))), 120);
  new DataView(b.buffer).setBigUint64(212, 250000n, false); new DataView(b.buffer).setBigUint64(220, BigInt(Math.floor(Date.now() / 1000)), false);
  b[228] = 1; b[229] = 1;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, sk, b));
  const fr = new Uint8Array(332); fr.set(b, 0); fr.set(sig, 268);
  return JSON.stringify({ m4call01: toHex(fr), result });
}
// scripted server: list of behaviours per paid POST; records every payment-signature it sees
async function server(sk, paidPlan, opts = {}) {
  const seen = []; let i = 0;
  const srv = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const ps = req.headers["payment-signature"];
    if (!ps) {
      if (opts.offer === "503") { res.writeHead(503).end("{}"); return; }
      res.writeHead(402, { "payment-required": Buffer.from(JSON.stringify(OFFER)).toString("base64") }).end("{}"); return;
    }
    seen.push({ ps, raw });
    const step = paidPlan[Math.min(i++, paidPlan.length - 1)];
    if (step === "drop") { req.socket.destroy(); return; }
    if (step === 200) { res.writeHead(200, { "content-type": "application/json" }).end(await frameFor(sk, raw)); return; }
    res.writeHead(step).end(JSON.stringify({ status: "TEMPORARILY_UNAVAILABLE", error: "ENCLAVE_UPSTREAM_UNAVAILABLE" }));
  });
  await new Promise((r) => srv.listen(0, r));
  return { srv, seen, url: "http://127.0.0.1:" + srv.address().port, close() { srv.closeAllConnections?.(); srv.close(); } };
}
async function keys() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return { sk: kp.privateKey, pub: toHex(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))) };
}
const signer = () => { const p = { address: FEEPAYER, n: 0, async signTypedData() { p.n++; return "0x" + "11".repeat(65); } }; return p; };

test("gateway 503 after signing → SAME payment-signature re-sent to the direct enclave, signed exactly once", async () => {
  const k = await keys();
  const gw = await server(k.sk, [503]), node = await server(k.sk, [200]);
  const fp = signer();
  const r = await qedfyPaidCall(BODY, { feePayer: fp, nodeUrl: gw.url, fallbackUrl: node.url, trustedKeys: [k.pub], waitSec: 5 });
  assert.strictEqual(r.verdict, "ALLOW");
  assert.strictEqual(fp.n, 1, "must sign exactly once");
  assert.strictEqual(gw.seen.length, 1); assert.strictEqual(node.seen.length, 1);
  assert.strictEqual(node.seen[0].ps, gw.seen[0].ps, "same payment-signature");
  assert.strictEqual(node.seen[0].raw, BODY, "same body bytes");
  const hdr = JSON.parse(Buffer.from(node.seen[0].ps, "base64").toString());
  assert.deepStrictEqual(Object.keys(hdr.accepted).sort(), ["amount", "asset", "extra", "maxTimeoutSeconds", "network", "payTo", "scheme"]);
  assert.strictEqual(hdr.accepted.payTo, QEDFY_SAFE); assert.strictEqual(hdr.accepted.asset, USDC_BASE.toLowerCase());
  gw.close(); node.close();
});

test("network drop after signing → same signature re-sent to fallback, never re-signed", async () => {
  const k = await keys();
  const gw = await server(k.sk, ["drop"]), node = await server(k.sk, [200]);
  const fp = signer();
  const r = await qedfyPaidCall(BODY, { feePayer: fp, nodeUrl: gw.url, fallbackUrl: node.url, trustedKeys: [k.pub], waitSec: 5 });
  assert.strictEqual(r.verdict, "ALLOW"); assert.strictEqual(fp.n, 1);
  assert.strictEqual(node.seen[0].ps, gw.seen[0].ps);
  gw.close(); node.close();
});

test("no fallback: 503 then 200 on the same endpoint → same signature re-sent, signed once", async () => {
  const k = await keys();
  const one = await server(k.sk, [503, 200]);
  const fp = signer();
  const r = await qedfyPaidCall(BODY, { feePayer: fp, nodeUrl: one.url, trustedKeys: [k.pub], waitSec: 20 });
  assert.strictEqual(r.verdict, "ALLOW"); assert.strictEqual(fp.n, 1);
  assert.strictEqual(one.seen.length, 2); assert.strictEqual(one.seen[0].ps, one.seen[1].ps);
  one.close();
});

test("offer 503 at gateway (nothing signed) → fresh offer from the direct enclave", async () => {
  const k = await keys();
  const gw = await server(k.sk, [200], { offer: "503" }), node = await server(k.sk, [200]);
  const fp = signer();
  const r = await qedfyPaidCall(BODY, { feePayer: fp, nodeUrl: gw.url, fallbackUrl: node.url, trustedKeys: [k.pub], waitSec: 5 });
  assert.strictEqual(r.verdict, "ALLOW"); assert.strictEqual(fp.n, 1);
  assert.strictEqual(gw.seen.length, 0); assert.strictEqual(node.seen.length, 1);
  gw.close(); node.close();
});

test("persistent 503 everywhere → error says NOT re-signed; one signature total", async () => {
  const k = await keys();
  const gw = await server(k.sk, [503]), node = await server(k.sk, [503]);
  const fp = signer();
  await assert.rejects(qedfyPaidCall(BODY, { feePayer: fp, nodeUrl: gw.url, fallbackUrl: node.url, trustedKeys: [k.pub], waitSec: 6 }), /NOT re-signed/);
  assert.strictEqual(fp.n, 1);
  const all = [...gw.seen, ...node.seen].map((x) => x.ps);
  assert.ok(all.length >= 2 && all.every((p) => p === all[0]), "only one distinct payment-signature ever sent");
  gw.close(); node.close();
});

test("wrong scheme in offer → refused before signing (nothing charged)", async () => {
  const k = await keys();
  const bad = JSON.parse(JSON.stringify(OFFER)); bad.accepts[0].scheme = "upto";
  const srv = http.createServer((req, res) => { res.writeHead(402, { "payment-required": Buffer.from(JSON.stringify(bad)).toString("base64") }).end("{}"); });
  await new Promise((r) => srv.listen(0, r));
  const fp = signer();
  await assert.rejects(qedfyPaidCall(BODY, { feePayer: fp, nodeUrl: "http://127.0.0.1:" + srv.address().port, trustedKeys: [k.pub] }), /nothing charged/);
  assert.strictEqual(fp.n, 0);
  srv.closeAllConnections?.(); srv.close();
});

// ---- 0.1.6: agent-side binding of the 428 challenge to its own order (Х45) ----
import { fetchWithQedfy428 } from "../dist/esm/index.js";
import { requireQedfyReceipt } from "@qedfy/verify";
async function door(pub, nodeUrl, expectedRequest) {
  const lock = requireQedfyReceipt({ expectedRequest, trustedKeys: [pub], nodeUrl });
  const srv = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const out = await lock(req.headers["x-qedfy-receipt"], JSON.parse(raw));
    if (!out.ok) { res.writeHead(428, out.headers).end(JSON.stringify(out.body)); return; }
    res.writeHead(200).end('{"accepted":true}');
  });
  await new Promise((r) => srv.listen(0, r));
  return { srv, url: "http://127.0.0.1:" + srv.address().port + "/orders", close() { srv.closeAllConnections?.(); srv.close(); } };
}
const RECV = (o) => ({ kind: "time_reserve_netting", graph: { unit: "USDC_micro", reserve: 100, floor: 10, scenarios: [[o.amount]] } });

test("expectedRequest: challenge matches the agent's own order → pays once → 200", async () => {
  const k = await keys(); const node = await server(k.sk, [200]);
  const d = await door(k.pub, node.url, RECV); const fp = signer();
  const res = await fetchWithQedfy428(d.url, { method: "POST", body: JSON.stringify({ amount: 20 }) },
    { feePayer: fp, nodeUrl: node.url, trustedKeys: [k.pub], expectedRequest: RECV });
  assert.strictEqual(res.status, 200); assert.strictEqual(fp.n, 1);
  d.close(); node.close();
});

test("expectedRequest: receiver asks to pay for a DIFFERENT request → refused, nothing signed", async () => {
  const k = await keys(); const node = await server(k.sk, [200]);
  const evil = (o) => ({ kind: "time_reserve_netting", graph: { unit: "USDC_micro", reserve: 999999, floor: 0, scenarios: [[1]] } });
  const d = await door(k.pub, node.url, evil); const fp = signer();
  await assert.rejects(fetchWithQedfy428(d.url, { method: "POST", body: JSON.stringify({ amount: 20 }) },
    { feePayer: fp, nodeUrl: node.url, trustedKeys: [k.pub], expectedRequest: RECV }), /does not match/);
  assert.strictEqual(fp.n, 0); assert.strictEqual(node.seen.length, 0);
  d.close(); node.close();
});

test("challenge integrity: canonical_request that does not hash to expected_req_sha256 → refused, nothing signed", async () => {
  const srv = http.createServer((req, res) => {
    const ch = { v: "QEDFY-CHALLENGE-v1", node_url: "http://127.0.0.1:1/v1/call", canonical_request: '{"kind":"x"}', expected_req_sha256: "00".repeat(32) };
    res.writeHead(428, { "X-QEDFY-Challenge": JSON.stringify(ch) }).end("{}");
  });
  await new Promise((r) => srv.listen(0, r)); const fp = signer();
  await assert.rejects(fetchWithQedfy428("http://127.0.0.1:" + srv.address().port, { method: "POST", body: "{}" }, { feePayer: fp }), /does not hash/);
  assert.strictEqual(fp.n, 0); srv.closeAllConnections?.(); srv.close();
});
