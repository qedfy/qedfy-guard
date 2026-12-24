import { test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { canonical } from "@qedfy/verify";
import { qedfyGuardAgentKitAction, qedfyElizaAction, qedfyLangGraphTool, qedfyElizaPlugin } from "../dist/esm/index.js";

const enc = new TextEncoder();
const toHex = (b) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
const sha = async (x) => new Uint8Array(await crypto.subtle.digest("SHA-256", x));
const FEEPAYER = "0x7be2e8df9b7da4f70362b4be3914e7229c884060";
const feePayer = { address: FEEPAYER, async signTypedData() { return "0x" + "11".repeat(65); } };

async function mockNode(sk, verdict) {
  const srv = http.createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    if (!req.headers["payment-signature"]) {
      const pr = Buffer.from(JSON.stringify({ x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: "0x06ff39b10ac09d48f391aadec277b6e093676826", amount: "250000", resource: "/v1/call" }] })).toString("base64");
      res.writeHead(402, { "payment-required": pr }).end("{}"); return;
    }
    const result = { verdict: verdict === 1 ? "ALLOW" : "BLOCK" };
    const body = new Uint8Array(268); body.set(enc.encode("M4-CALL-v1"), 0);
    new DataView(body.buffer).setBigUint64(16, 8453n, false);
    body.set((await sha(enc.encode(raw))).slice(0, 32), 56);
    body.set((await sha(enc.encode(canonical(result)))).slice(0, 32), 88);
    body.set(Uint8Array.from(FEEPAYER.slice(2).match(/../g).map((h) => parseInt(h, 16))), 120);
    new DataView(body.buffer).setBigUint64(212, 250000n, false);
    new DataView(body.buffer).setBigUint64(220, BigInt(Math.floor(Date.now() / 1000)), false);
    body[228] = 1; body[229] = verdict;
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, sk, body));
    const frame = new Uint8Array(332); frame.set(body, 0); frame.set(sig, 268);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ m4call01: toHex(frame), result }));
  });
  await new Promise((r) => srv.listen(0, r));
  return { srv, url: "http://127.0.0.1:" + srv.address().port, pub: null };
}
async function keypair() { const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]); return { kp, pub: toHex(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey))) }; }

test("AgentKit adapter: ALLOW → inner action runs; BLOCK → not run, recovery returned (no auto-split)", async () => {
  const { kp, pub } = await keypair();
  const nodeA = await mockNode(kp.privateKey, 1);
  let ran = false;
  const inner = { name: "transfer", description: "send USDC from the Safe", invoke: async () => { ran = true; return { txHash: "0xabc" }; } };
  const allow = qedfyGuardAgentKitAction({ feePayer, nodeUrl: nodeA.url, trustedKeys: [pub], referrer: "agentkit-1" }, inner);
  const o1 = await allow.invoke({ reserve: 100, floor: 10, payout: 20 });
  assert.ok(o1.executed && o1.verdict === "ALLOW" && ran && o1.result.txHash === "0xabc" && o1.referrer === "agentkit-1");
  nodeA.srv.closeAllConnections?.(); nodeA.srv.close();

  const nodeB = await mockNode(kp.privateKey, 2); ran = false;
  const block = qedfyGuardAgentKitAction({ feePayer, nodeUrl: nodeB.url, trustedKeys: [pub] }, inner);
  const o2 = await block.invoke({ reserve: 100, floor: 10, payout: 95 });
  assert.ok(!o2.executed && o2.verdict === "BLOCK" && ran === false);
  assert.strictEqual(o2.recovery.max_safe_payout_atoms, "90");
  assert.strictEqual(o2.recovery.shortfall_atoms, "5");
  assert.strictEqual(o2.recovery.auto_split, false);
  nodeB.srv.closeAllConnections?.(); nodeB.srv.close();
});

test("ElizaOS action + LangGraph tool + plugin: same guard; preflight refuses a bad graph for $0 (no network)", async () => {
  const { kp, pub } = await keypair();
  const node = await mockNode(kp.privateKey, 1);
  const cfg = { feePayer, nodeUrl: node.url, trustedKeys: [pub] };
  const eliza = qedfyElizaAction(cfg, { name: "PAYOUT", handler: async () => ({ ok: true }) });
  assert.strictEqual(eliza.name, "QEDFY_GUARDED_PAYOUT");
  assert.ok((await eliza.handler({ reserve: 100, floor: 10, payout: 20 })).executed);
  const lg = qedfyLangGraphTool(cfg, { name: "payout", invoke: async () => ({ ok: true }) });
  assert.ok((await lg.invoke({ reserve: 100, floor: 10, payout: 20 })).executed);
  const plugin = qedfyElizaPlugin(cfg, [{ name: "PAYOUT", handler: async () => ({ ok: true }) }]);
  assert.ok(plugin.name === "qedfy" && plugin.actions[0].name === "QEDFY_GUARDED_PAYOUT");
  // preflight refusal for free (negative floor is invalid) — no paid call, no network
  const pf = await eliza.handler({ reserve: -5, floor: 10, payout: 20 });
  assert.ok(!pf.executed && pf.verdict === "PREFLIGHT_FAIL");
  node.srv.closeAllConnections?.(); node.srv.close();
});
