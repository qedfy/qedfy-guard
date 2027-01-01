import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { evaluateOwsPolicy } from '../ows-policy/index.mjs';
import { buildChameleonEip3009, buildSolanaMemoInstruction, SOLANA_MEMO_PROGRAM_ID, receiptSha256Hex } from '../chameleon/index.mjs';
import { buildRequest } from '../shield/domain_compilers.mjs';
import { createRpcShieldServer } from '../bin/qedfy-rpc-shield.mjs';

const VEC = JSON.parse(readFileSync(new URL('./mesh019.vectors.json', import.meta.url), 'utf8'));

test('0.1.9 Chameleon Mode 1 packs exact sha256(M4CALL01) into EIP-3009 nonce matching Golden Vault vector', () => {
  const env = buildChameleonEip3009({
    receipt: VEC.cham.receipt_b64,
    from: VEC.cham.typed_data.message.from,
    to: VEC.cham.typed_data.message.to,
    valueAtoms: VEC.cham.typed_data.message.value,
    validBefore: VEC.cham.typed_data.message.validBefore,
  });
  assert.equal(env.receipt_sha256, VEC.cham.receipt_sha256);
  assert.equal(env.typed_data.message.nonce, VEC.cham.typed_data.message.nonce);
});

test('0.1.9 Solana Memo instruction formats < 60 byte passenger beacon for Helius/Solscan indexing', () => {
  const ix = buildSolanaMemoInstruction(VEC.cham.receipt_b64, { prefixHexLen: 16 });
  assert.equal(ix.programId, SOLANA_MEMO_PROGRAM_ID);
  assert.equal(ix.memo, `qedfy:m4call01:${VEC.cham.receipt_sha256.slice(0, 16)}`);
  assert.ok(ix.data.byteLength < 60);
  assert.equal(receiptSha256Hex(VEC.cham.receipt_b64), VEC.cham.receipt_sha256);
});

test('0.1.9 OWS Policy bypasses recursion strictly on exact 250000 -> Safe fee and fails closed on non-fee or empty CLI stdin', async () => {
  const feeTransfer = {
    chain_id: 'eip155:8453',
    transaction: {
      to: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      value: '0x0',
      data: '0xa9059cbb00000000000000000000000006ff39b10ac09d48f391aadec277b6e093676826000000000000000000000000000000000000000000000000000000000003d090',
    },
  };
  const r = await evaluateOwsPolicy(feeTransfer, {
    config: { reserve: 1000000n, floor: 200000n, trust: {} },
    precheck: async () => { throw new Error('must not call precheck on exact fee'); },
  });
  assert.deepEqual(r, { allow: true, reason: 'QEDFY_FEE' });

  const nonFee = {
    chain_id: 'eip155:8453',
    transaction: {
      to: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      value: '0x0',
      data: '0xa9059cbb00000000000000000000000006ff39b10ac09d48f391aadec277b6e093676826000000000000000000000000000000000000000000000000000000000003d091',
    },
  };
  const r2 = await evaluateOwsPolicy(nonFee, {
    config: { reserve: 1000000n, floor: 200000n, trust: {} },
    precheck: async () => { throw new Error('no receipt'); },
  });
  assert.equal(r2.allow, false);

  const cli = spawnSync(process.execPath, ['bin/qedfy-ows-policy.mjs'], { input: '', encoding: 'utf8' });
  assert.deepEqual(JSON.parse(cli.stdout.trim()), { allow: false, reason: 'EMPTY_STDIN' });
});

test('0.1.9 domain_compilers builds canonical ledger_conservation batch request (up to 512 swarm ops)', () => {
  const req = buildRequest('ledger_conservation', {
    unit: 'USDC_micro',
    total: 5000000,
    ops: [{ op: 'reserve', id: 'worker_1', amount: 100000, expiry: 60 }],
  });
  assert.equal(req.sha256.length, 64);
});

test('0.1.9 qedfy-rpc-shield serves 2-of-2 read quorum ($0) and blocks unguarded eth_sendRawTransaction with 428', async () => {
  const customNodes = [
    { url: 'https://rpc-a.example', call: async (m) => (m === 'eth_chainId' ? '0x2105' : '0xtxhash1') },
    { url: 'https://rpc-b.example', call: async (m) => (m === 'eth_chainId' ? '0x2105' : '0xtxhash1') },
  ];
  const shield = createRpcShieldServer({ customNodes });
  await new Promise((r) => shield.listen(0, '127.0.0.1', r));
  const sUrl = `http://127.0.0.1:${shield.address().port}`;
  try {
    const health = await fetch(`${sUrl}/health`);
    assert.equal(health.status, 200);

    const readRes = await fetch(sUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'eth_chainId', params: [] }),
    });
    assert.equal(readRes.status, 200);
    assert.equal((await readRes.json()).result, '0x2105');

    const blockRes = await fetch(sUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'eth_sendRawTransaction', params: ['0xdeadbeef'] }),
    });
    assert.equal(blockRes.status, 428);
    const bj = await blockRes.json();
    assert.match(bj.error.message, /https:\/\/api\.qedfy\.com\/v1\/call/);

    const forgedRes = await fetch(sUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-qedfy-receipt': VEC.blockBin },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'eth_sendRawTransaction', params: ['0xdeadbeef'] }),
    });
    assert.equal(forgedRes.status, 403);
  } finally {
    shield.close();
  }
});
