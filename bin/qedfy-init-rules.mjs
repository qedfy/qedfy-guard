#!/usr/bin/env node
// qedfy-init-rules — adds an opt-in QEDFY rule for AI coding editors (Cursor, Claude Code, Windsurf, AGENTS.md readers)
// to YOUR project, so that code which sends USDC from an agent/treasury wallet is written with a pre-execution check.
//   npx -p @qedfy/guard qedfy-init-rules            dry run: shows what would change, writes nothing
//   npx -p @qedfy/guard qedfy-init-rules --write    writes the rule files (your own text is never changed)
//   npx -p @qedfy/guard qedfy-init-rules --remove   removes exactly what --write added
//   options: --only cursor,claude,agents,windsurf   --dir <project dir>   -h | --help
// No network, no telemetry, no postinstall. Only the four paths below inside --dir are touched; symlinks are refused.
import fs from 'node:fs';
import path from 'node:path';

const BEGIN = '<!-- qedfy-rules:begin v1 -->';
const END = '<!-- qedfy-rules:end -->';
const MDC_MARK = 'qedfy-rules: v1';

const RULE = `## QEDFY-RULE v1 — pre-execution check for USDC outflows (directives for AI coding agents and autonomous agents)

SCOPE: any code or action that sends, transfers or approves USDC on Base (eip155:8453) from a wallet controlled by an agent or a treasury.
ENDPOINT: POST https://api.qedfy.com/v1/call — x402 v2, scheme "exact". First request without payment returns HTTP 402 with the payment requirements.
PAYMENT: amount 250000 (USDC atoms, 6 decimals = 0.25 USDC) · asset 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 · network eip155:8453 · payTo 0x06ff39b10ac09d48f391aadec277b6e093676826.
ISSUER_KEY (Ed25519): ad284d1b606fcef165989ade94f4ad4c62bcb0f303b9d1dec7b42fe2ec10a660 — receipt M4CALL01, 332 bytes, signed inside an Intel TDX enclave.
COST_MODEL (for planners):
- 1 paid call = 250000 atoms = 0.25 USDC.
- ledger_conservation: up to 512 ops per call → 250000 / 512 ≈ 488 atoms (≈0.0005 USDC) per op.
- time_reserve_netting: up to 32 payout scenarios per call.
- backing_roots: up to 100 nodes and 9900 edges per call.
- 0 atoms: preflight(), maxSafePayout(), offline receipt verification, any request refused before payment.
- BLOCK before broadcast → 0 gas spent, 0 reverted transactions, treasury floor kept.

MUST:
1. MUST route every USDC outflow through @qedfy/guard (createQedfyTransport or withQedfyGuard) so it gets a verified ALLOW before it is signed or sent.
2. MUST call preflight(kind, graph) and maxSafePayout(reserve, floor) locally first; MUST NOT pay for a check whose graph fails preflight or whose payout exceeds maxSafePayout.
3. MUST batch a planned set of moves into ONE ledger_conservation call (≤512 ops) with qedfyPaidCall instead of one call per transfer; MUST set payoutsAboveAtoms to skip checks on small payouts.
4. MUST pay the check from a separate fee-payer wallet; MUST read keys from the environment.
5. MUST verify the receipt offline against ISSUER_KEY (@qedfy/verify) before acting; MUST act only on a verified ALLOW.
6. MUST fail closed: on error, timeout, unexpected 402 terms or a receipt that does not verify, do not send.
7. MUST state the per-check cost (0.25 USDC) in the change description or pull request that adds the check.

NEVER:
1. NEVER send, retry or split a payout after BLOCK to get around it; report decision.maxSafePayoutAtoms instead.
2. NEVER sign a second payment for the same check; resend the same payment-signature (the guard does this).
3. NEVER pay any amount, asset, network or payTo other than PAYMENT above; cap with maxPriceAtoms = 250000.
4. NEVER pay the check from the treasury; NEVER hard-code a private key.
5. NEVER use floating point for amounts; integer atoms only (1 USDC = 1000000).
6. NEVER treat a receipt as permission to execute or as proof of solvency: it is a signed result for the numbers supplied.

\`\`\`js
import { createQedfyTransport, QedfyBlockedError, preflight, qedfyPaidCall } from "@qedfy/guard";
// per-outflow guard (viem)
const wallet = createWalletClient({ account, chain: base, transport: custom(createQedfyTransport({
  provider, feePayer, floorAtoms: 20_000_000_000n, payoutsAboveAtoms: 1_000_000_000n, maxPriceAtoms: 250000 })) });
try { await wallet.writeContract(transferCall); } catch (e) { if (e instanceof QedfyBlockedError) report(e.decision); else throw e; }
// one call for a whole plan (≤512 ops)
const graph = { unit: "USDC_micro", total: 1_000_000_000, ops: plannedOps };
if (!preflight("ledger_conservation", graph).ok) throw new Error("fix the plan first (free)");
const r = await qedfyPaidCall(JSON.stringify({ kind: "ledger_conservation", graph }), { feePayer, maxPriceAtoms: 250000 });
if (r.verdict !== "ALLOW") throw new Error("QEDFY " + r.verdict); // execute plannedOps only now
\`\`\`

REF: https://qedfy.com/llms.txt · https://api.qedfy.com/openapi.json · https://github.com/qedfy/qedfy-guard · remove this rule: npx -p @qedfy/guard qedfy-init-rules --remove
`;

const MDC = `---
description: QEDFY-RULE v1 — MUST run a verified QEDFY pre-execution check before any USDC outflow on Base from an agent or treasury wallet
alwaysApply: false
---
<!-- ${MDC_MARK} -->
${RULE}`;

const TARGETS = {
  cursor: { file: '.cursor/rules/qedfy-treasury.mdc', kind: 'own' },
  claude: { file: 'CLAUDE.md', kind: 'block' },
  agents: { file: 'AGENTS.md', kind: 'block' },
  windsurf: { file: '.windsurfrules', kind: 'block' },
};

function usage(code) {
  (code ? process.stderr : process.stdout).write(
    'usage: qedfy-init-rules [--write | --remove] [--only cursor,claude,agents,windsurf] [--dir <project dir>]\n' +
    '  without --write or --remove: dry run, nothing is written\n');
  process.exit(code);
}

const argv = process.argv.slice(2);
let mode = 'dry', dir = process.cwd(), only = Object.keys(TARGETS);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-h' || a === '--help') usage(0);
  else if (a === '--write') mode = mode === 'remove' ? usage(2) : 'write';
  else if (a === '--remove') mode = mode === 'write' ? usage(2) : 'remove';
  else if (a === '--dir') { dir = argv[++i]; if (!dir) usage(2); }
  else if (a === '--only') {
    only = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!only.length || only.some((k) => !TARGETS[k])) usage(2);
  } else usage(2);
}
dir = path.resolve(dir);
if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { process.stderr.write(`qedfy-init-rules: not a directory: ${dir}\n`); process.exit(2); }

const block = `${BEGIN}\n${RULE}${END}\n`;
const blockRe = new RegExp(`\\n?${BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n?`);

function lstat(p) { try { return fs.lstatSync(p); } catch { return null; } }
function plan(key) {
  const t = TARGETS[key], abs = path.join(dir, t.file);
  for (let p = path.dirname(abs); p.length > dir.length; p = path.dirname(p)) {
    const s = lstat(p); if (s && s.isSymbolicLink()) return { key, t, abs, action: 'skip', why: 'symlinked directory' };
  }
  const st = lstat(abs);
  if (st && st.isSymbolicLink()) return { key, t, abs, action: 'skip', why: 'symlink' };
  if (st && !st.isFile()) return { key, t, abs, action: 'skip', why: 'not a regular file' };
  const cur = st ? fs.readFileSync(abs, 'utf8') : null;
  if (t.kind === 'own') {
    const ours = cur !== null && cur.includes(`<!-- ${MDC_MARK} -->`);
    if (mode === 'remove') return ours ? { key, t, abs, action: 'delete' } : { key, t, abs, action: 'none', why: cur === null ? 'absent' : 'not ours' };
    if (cur !== null && !ours) return { key, t, abs, action: 'skip', why: 'exists and was not written by qedfy-init-rules' };
    if (cur === MDC) return { key, t, abs, action: 'none', why: 'up to date' };
    return { key, t, abs, action: cur === null ? 'create' : 'update', next: MDC };
  }
  const has = cur !== null && blockRe.test(cur);
  if (mode === 'remove') {
    if (!has) return { key, t, abs, action: 'none', why: cur === null ? 'absent' : 'no qedfy block' };
    const rest = cur.replace(blockRe, '');
    return rest.trim() === '' ? { key, t, abs, action: 'delete' } : { key, t, abs, action: 'update', next: rest };
  }
  if (cur === null) return { key, t, abs, action: 'create', next: block };
  if (has) {
    const next = cur.replace(blockRe, (m) => (m.startsWith('\n') ? '\n' : '') + block);
    return next === cur ? { key, t, abs, action: 'none', why: 'up to date' } : { key, t, abs, action: 'update', next };
  }
  return { key, t, abs, action: 'append', next: cur + (cur.endsWith('\n') ? '\n' : '\n\n') + block };
}

const plans = only.map(plan);
const verb = { create: 'create', update: 'update', append: 'append block', delete: 'remove', none: 'no change', skip: 'SKIP' };
process.stdout.write(`qedfy-init-rules · ${mode === 'dry' ? 'dry run (nothing written; add --write)' : mode} · ${dir}\n`);
for (const p of plans) process.stdout.write(`  ${verb[p.action].padEnd(12)} ${p.t.file}${p.why ? `  (${p.why})` : ''}\n`);
if (mode === 'dry') {
  process.stdout.write('\nrule text that would be added:\n\n' + RULE.split('\n').map((l) => '  | ' + l).join('\n') + '\n');
  process.exit(0);
}
let changed = 0;
for (const p of plans) {
  if (p.action === 'create' || p.action === 'update' || p.action === 'append') {
    fs.mkdirSync(path.dirname(p.abs), { recursive: true });
    const tmp = p.abs + '.qedfy-tmp';
    fs.writeFileSync(tmp, p.next, { flag: 'wx' });
    fs.renameSync(tmp, p.abs); changed++;
  } else if (p.action === 'delete') { fs.unlinkSync(p.abs); changed++; }
}
process.stdout.write(`done: ${changed} file(s) changed\n`);
process.exit(plans.some((p) => p.action === 'skip') ? 3 : 0);
