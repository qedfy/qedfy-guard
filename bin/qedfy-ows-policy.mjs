#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { evaluateOwsPolicy } from '../shield/ows_policy.mjs';
import { toReceiptBytes } from '../chameleon/index.mjs';

async function main() {
  try {
    const rawStdin = readFileSync(0, 'utf8').trim();
    if (!rawStdin) {
      process.stdout.write(JSON.stringify({ allow: false, reason: 'EMPTY_STDIN' }) + '\n');
      return;
    }
    const ctx = JSON.parse(rawStdin);
    const reserve = BigInt(process.env.QEDFY_RESERVE_MICRO ?? '0');
    const floor = BigInt(process.env.QEDFY_FLOOR_MICRO ?? '0');
    const receiptRaw = ctx.qedfy_receipt ?? process.env.QEDFY_RECEIPT ?? '';
    const resultJson = ctx.qedfy_result_json ?? process.env.QEDFY_RESULT_JSON ?? '';

    const res = await evaluateOwsPolicy(ctx, {
      config: {
        reserve,
        floor,
        trust: {},
        solana: {
          authority: process.env.QEDFY_SOLANA_AUTHORITY ?? '',
          allowed_mints: process.env.QEDFY_SOLANA_MINTS ? process.env.QEDFY_SOLANA_MINTS.split(',') : undefined,
        },
      },
      precheck: async () => {
        if (!receiptRaw) throw new Error('MISSING_RECEIPT');
        return {
          receipt: toReceiptBytes(receiptRaw),
          resultBytes: resultJson ? new Uint8Array(Buffer.from(resultJson, 'utf8')) : undefined,
        };
      },
      timeoutMs: Number(process.env.QEDFY_OWS_TIMEOUT_MS ?? '4000'),
    });
    process.stdout.write(JSON.stringify(res) + '\n');
  } catch {
    process.stdout.write(JSON.stringify({ allow: false, reason: 'POLICY_PARSE_ERROR' }) + '\n');
  }
}
main();
