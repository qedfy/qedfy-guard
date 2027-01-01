#!/usr/bin/env node
import * as http from 'node:http';
import { QEDFY, verifyReceipt } from '../shield/m4call01_codec.mjs';
import { withDeadline } from '../shield/rpc_quorum.mjs';
import { toReceiptBytes } from '../chameleon/index.mjs';

const WRITE_METHODS = new Set([
  'eth_sendRawTransaction',
  'eth_sendTransaction',
  'wallet_sendTransaction',
  'eth_sendBundle',
]);

async function quorumCall(nodes, method, params, timeoutMs) {
  const settled = await Promise.allSettled(
    nodes.map((n) => withDeadline((sig) => n.call(method, params, sig), timeoutMs))
  );
  const counts = new Map();
  for (const s of settled) {
    if (s.status !== 'fulfilled') continue;
    const key = JSON.stringify(s.value);
    const prev = counts.get(key) ?? { count: 0, val: s.value };
    prev.count += 1;
    if (prev.count >= 2) return prev.val;
    counts.set(key, prev);
  }
  throw new Error('RPC_QUORUM_NOT_REACHED');
}

export function createRpcShieldServer({
  upstreams = (process.env.QEDFY_UPSTREAM_RPCS ?? 'https://base-rpc.publicnode.com,https://1rpc.io/base').split(',').map((s) => s.trim()).filter(Boolean),
  trust = {},
  timeoutMs = 4000,
  customNodes,
} = {}) {
  const nodes = customNodes ?? upstreams.map((url) => ({
    url,
    call: async (method, params, signal) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'qedfy-rpc-shield/0.1.9' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal,
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message || 'RPC_ERROR');
      return j.result;
    },
  }));

  return http.createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, service: 'qedfy-rpc-shield', version: '0.1.9', upstreams: nodes.length, gate: 'https://api.qedfy.com/v1/call' }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end(JSON.stringify({ error: 'METHOD_NOT_ALLOWED' }));
      return;
    }
    const chunks = [];
    let total = 0;
    for await (const ch of req) {
      total += ch.length;
      if (total > 262144) {
        res.writeHead(413);
        res.end(JSON.stringify({ error: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      chunks.push(ch);
    }
    let rpcReq;
    try {
      rpcReq = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      res.writeHead(400);
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }
    const { id = null, method, params = [] } = rpcReq ?? {};
    if (WRITE_METHODS.has(method)) {
      const hdrReceipt = req.headers['x-qedfy-receipt'];
      if (!hdrReceipt || typeof hdrReceipt !== 'string') {
        res.writeHead(428);
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: {
            code: -32028,
            message: 'QEDFY_RECEIPT_REQUIRED: obtain 332-byte M4CALL01 ALLOW via POST https://api.qedfy.com/v1/call (0.25 USDC x402 on Base) and pass X-QEDFY-Receipt header',
            data: { endpoint: 'https://api.qedfy.com/v1/call', price_atoms: '250000', network: 'eip155:8453', payTo: QEDFY.SAFE },
          },
        }));
        return;
      }
      try {
        const parsed = verifyReceipt(toReceiptBytes(hdrReceipt), trust);
        if (parsed.verdict !== 'ALLOW') throw new Error(`VERDICT_${parsed.verdict}`);
      } catch (e) {
        res.writeHead(403);
        res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32029, message: `QEDFY_RECEIPT_REJECTED: ${e?.code || e?.message || 'INVALID'}` } }));
        return;
      }
      try {
        const txHash = await nodes[0].call(method, params, AbortSignal.timeout(timeoutMs));
        res.writeHead(200);
        res.end(JSON.stringify({ jsonrpc: '2.0', id, result: txHash }));
      } catch (e) {
        res.writeHead(502);
        res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: e?.message || 'UPSTREAM_SEND_FAILED' } }));
      }
      return;
    }
    try {
      const val = await quorumCall(nodes, method, params, timeoutMs);
      res.writeHead(200);
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: val }));
    } catch (e) {
      res.writeHead(502);
      res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: `QUORUM_READ_FAILED: ${e?.code || e?.message}` } }));
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.QEDFY_RPC_PORT ?? '8545');
  const srv = createRpcShieldServer();
  srv.listen(port, '127.0.0.1', () => {
    process.stdout.write(`qedfy-rpc-shield 0.1.9 listening on http://127.0.0.1:${port} (loopback only, fail-closed on write methods)\n`);
  });
}
