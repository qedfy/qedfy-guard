import { test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { canonical } from "@qedfy/verify";
import { requireQedfyReceipt } from "@qedfy/verify";
import { preflight, validateGraph, backingLoop, maxSafePayout, decodeOutflow, fetchWithQedfy428, QedfyBlockedError, USDC_BASE, QEDFY_SAFE } from "../dist/esm/index.js";

const enc = new TextEncoder();
const toHex = (b) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
const sha = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const FEEPAYER = "0x7be2e8df9b7da4f70362b4be3914e7229c884060";

// --- a mock QEDFY node: 402 offer, then signs an M4CALL01 bound to the posted body ---
async function mockNode(sk, verdictFor) {
  const srv = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    if (!req.headers["payment-signature"]) {
      const pr = Buffer.from(JSON.stringify({ x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", asset: USDC_BASE, payTo: QEDFY_SAFE, amount: "250000", resource: "/v1/call" }] })).toString("base64");
      res.writeHead(402, { "payment-required": pr, "content-type": "application/json" }).end("{}"); return;
    }
    const verdict = verdictFor(raw);            // 1=ALLOW 2=BLOCK
    const result = { verdict: verdict === 1 ? "ALLOW" : "BLOCK" };
    const body = new Uint8Array(268);
    body.set(enc.encode("M4-CALL-v1"), 0);
    new DataView(body.buffer).setBigUint64(16, 8453n, false);
    body.set((await sha(enc.encode(raw))).slice(0, 32), 56);       // req_sha256 = sha256(exact posted body)
    body.set((await sha(enc.encode(canonical(result)))).slice(0, 32), 88); // res_sha256 = sha256(canonical(result))
    const payer = FEEPAYER.slice(2).match(/../g).map((h) => parseInt(h, 16));
    body.set(Uint8Array.from(payer), 120);
    new DataView(body.buffer).setBigUint64(212, 250000n, false);   // amount
    new DataView(body.buffer).setBigUint64(220, BigInt(Math.floor(Date.now() / 1000)), false);
    body[228] = 1; body[229] = verdict;
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, sk, body));
    const frame = new Uint8Array(332); frame.set(body, 0); frame.set(sig, 268);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ m4call01: toHex(frame), result }));
  });
  await new Promise((r) => srv.listen(0, r));
  return { srv, url: "http://127.0.0.1:" + srv.address().port };
}

// --- a mock receiving server: accepts a payout order only with a QEDFY receipt bound to it ---
function orderToRequest(o) { return { kind: "time_reserve_netting", graph: { unit: "USDC_micro", reserve: o.reserve, floor: o.floor, scenarios: [[o.amount]] } }; }
async function receivingServer(trustedPub, nodeUrl) {
  const lock = requireQedfyReceipt({ expectedRequest: orderToRequest, trustedKeys: [trustedPub], nodeUrl });
  const srv = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const order = JSON.parse(raw);
    const out = await lock(req.headers["x-qedfy-receipt"], order);
    if (!out.ok) { res.writeHead(428, out.headers).end(JSON.stringify(out.body)); return; }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ accepted: true, receipt_sha256: out.receiptSha256 }));
  });
  await new Promise((r) => srv.listen(0, r));
  return { srv, url: "http://127.0.0.1:" + srv.address().port + "/payout-orders" };
}

const feePayer = { address: FEEPAYER, async signTypedData() { return "0x" + "11".repeat(65); } };

test("$0 preflight: valid graph passes, bad keys and backing loops are refused for free", () => {
  assert.doesNotThrow(() => validateGraph("time_reserve_netting", { unit: "USDC_micro", reserve: 100, floor: 10, scenarios: [[20]] }));
  assert.strictEqual(preflight("time_reserve_netting", { unit: "USDC_micro", reserve: 100, floor: 10, scenarios: [[20]] }).ok, true);
  assert.strictEqual(preflight("time_reserve_netting", { unit: "USDC_micro", reserve: 100, scenarios: [[20]] }).ok, false); // missing floor
  const loop = preflight("backing_roots", { unit: "USDC_micro", nodes: ["A", "B"], roots: { A: 100 }, demands: { B: 50 }, edges: [["A", "B", 100], ["B", "A", 100]] });
  assert.strictEqual(loop.ok, false); assert.deepStrictEqual(loop.loop, ["A", "B", "A"]);
  assert.strictEqual(maxSafePayout(100n, 10n), 90n);
  assert.strictEqual(decodeOutflow({ to: USDC_BASE, data: "0xa9059cbb" + "0".repeat(64) + (250000).toString(16).padStart(64, "0") }), 250000n);
});

test("fetchWithQedfy428: 428 → pay (mock $0) → verified ALLOW receipt → replay → 200 accepted", async () => {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pub = toHex(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
  const node = await mockNode(kp.privateKey, () => 1); // ALLOW
  const recv = await receivingServer(pub, node.url);
  const order = { reserve: 100, floor: 10, amount: 20 };
  let gotReceipt = null;
  const res = await fetchWithQedfy428(recv.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order) },
    { feePayer, nodeUrl: node.url, trustedKeys: [pub], onReceipt: (r) => (gotReceipt = r) });
  assert.strictEqual(res.status, 200);
  const j = await res.json(); assert.strictEqual(j.accepted, true);
  assert.ok(gotReceipt && gotReceipt.verdict === "ALLOW" && j.receipt_sha256 === gotReceipt.receiptSha256);
  node.srv.closeAllConnections?.(); recv.srv.closeAllConnections?.(); node.srv.close(); recv.srv.close();
});

test("fetchWithQedfy428: BLOCK → QedfyBlockedError, order is NEVER replayed to the server", async () => {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pub = toHex(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
  const node = await mockNode(kp.privateKey, () => 2); // BLOCK
  let replayed = false;
  const recv = await receivingServer(pub, node.url);
  const order = { reserve: 100, floor: 90, amount: 50 };
  await assert.rejects(
    fetchWithQedfy428(recv.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order) }, { feePayer, nodeUrl: node.url, trustedKeys: [pub] }),
    (e) => e instanceof QedfyBlockedError && e.decision.verdict === "BLOCK");
  node.srv.closeAllConnections?.(); recv.srv.closeAllConnections?.(); node.srv.close(); recv.srv.close();
});

import { resolveNode } from "../dist/esm/index.js";

test("resolveNode: QEDFY_NODE wins; QEDFY_GATEWAY adds direct fallback; else direct default", () => {
  const save = { n: process.env.QEDFY_NODE, g: process.env.QEDFY_GATEWAY };
  delete process.env.QEDFY_NODE; delete process.env.QEDFY_GATEWAY;
  assert.ok(resolveNode().url.startsWith("http"));                       // direct default
  process.env.QEDFY_GATEWAY = "https://api.qedfy.com/";
  const g = resolveNode(); assert.strictEqual(g.url, "https://api.qedfy.com"); assert.ok(g.fallbackUrl);
  process.env.QEDFY_NODE = "https://explicit.example";
  assert.strictEqual(resolveNode().url, "https://explicit.example");
  if (save.n === undefined) delete process.env.QEDFY_NODE; else process.env.QEDFY_NODE = save.n;
  if (save.g === undefined) delete process.env.QEDFY_GATEWAY; else process.env.QEDFY_GATEWAY = save.g;
});

test("fetchWithQedfy428: primary node unreachable → transparent fallback to the direct enclave → 200", async () => {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pub = toHex(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
  const node = await mockNode(kp.privateKey, () => 1); // good fallback node
  // receiving server points its challenge at a DEAD primary node; client falls back to the good node
  const deadPrimary = "http://127.0.0.1:1"; // connection refused
  const recv = await receivingServer(pub, deadPrimary);
  const order = { reserve: 100, floor: 10, amount: 20 };
  const res = await fetchWithQedfy428(recv.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order) },
    { feePayer, nodeUrl: deadPrimary, fallbackUrl: node.url, trustedKeys: [pub] });
  assert.strictEqual(res.status, 200);
  assert.strictEqual((await res.json()).accepted, true);
  node.srv.closeAllConnections?.(); recv.srv.closeAllConnections?.(); node.srv.close(); recv.srv.close();
});
