// qedfy-init-rules (0.1.8): opt-in editor rules — dry run writes nothing, --write is idempotent and never changes the user's
// own text, --remove restores the files exactly, foreign files and symlinks are never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/qedfy-init-rules.mjs', import.meta.url));
const run = (dir, ...args) => spawnSync(process.execPath, [BIN, '--dir', dir, ...args], { encoding: 'utf8' });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qir-'));
const files = ['.cursor/rules/qedfy-treasury.mdc', 'CLAUDE.md', 'AGENTS.md', '.windsurfrules'];
const snap = (d) => Object.fromEntries(files.map((f) => [f, fs.existsSync(path.join(d, f)) ? fs.readFileSync(path.join(d, f), 'utf8') : null]));

test('1. dry run writes nothing and shows the rule text', () => {
  const d = tmp(); const r = run(d);
  assert.equal(r.status, 0); assert.match(r.stdout, /dry run/); assert.match(r.stdout, /0\.25 USDC/);
  assert.deepEqual(fs.readdirSync(d), []);
});

test('2. --write creates the four files; second --write changes nothing', () => {
  const d = tmp(); const r = run(d, '--write');
  assert.equal(r.status, 0); assert.match(r.stdout, /4 file\(s\) changed/);
  const s1 = snap(d); for (const f of files) assert.ok(s1[f] && s1[f].includes('QEDFY-RULE v1'), f);
  assert.match(s1['.cursor/rules/qedfy-treasury.mdc'], /^---\ndescription: .+\nalwaysApply: false\n---\n/);
  const r2 = run(d, '--write'); assert.equal(r2.status, 0); assert.match(r2.stdout, /0 file\(s\) changed/);
  assert.deepEqual(snap(d), s1);
});

test('3. existing CLAUDE.md / AGENTS.md text is kept; --remove restores them byte for byte', () => {
  const d = tmp(); const own = '# My project\n\nUse pnpm.\n';
  fs.writeFileSync(path.join(d, 'CLAUDE.md'), own); fs.writeFileSync(path.join(d, 'AGENTS.md'), own);
  assert.equal(run(d, '--write', '--only', 'claude,agents').status, 0);
  const c = fs.readFileSync(path.join(d, 'CLAUDE.md'), 'utf8'); assert.ok(c.startsWith(own)); assert.match(c, /qedfy-rules:begin v1/);
  assert.equal(run(d, '--remove').status, 0);
  assert.equal(fs.readFileSync(path.join(d, 'CLAUDE.md'), 'utf8'), own);
  assert.equal(fs.readFileSync(path.join(d, 'AGENTS.md'), 'utf8'), own);
  assert.equal(fs.existsSync(path.join(d, '.cursor/rules/qedfy-treasury.mdc')), false);
});

test('4. --remove on files created by --write deletes them; nothing else is left', () => {
  const d = tmp(); run(d, '--write'); assert.equal(run(d, '--remove').status, 0);
  for (const f of files) assert.equal(fs.existsSync(path.join(d, f)), false, f);
});

test('5. a foreign .cursor/rules/qedfy-treasury.mdc is never overwritten (exit 3)', () => {
  const d = tmp(); fs.mkdirSync(path.join(d, '.cursor/rules'), { recursive: true });
  fs.writeFileSync(path.join(d, '.cursor/rules/qedfy-treasury.mdc'), 'mine\n');
  const r = run(d, '--write', '--only', 'cursor'); assert.equal(r.status, 3); assert.match(r.stdout, /SKIP/);
  assert.equal(fs.readFileSync(path.join(d, '.cursor/rules/qedfy-treasury.mdc'), 'utf8'), 'mine\n');
  assert.equal(run(d, '--remove', '--only', 'cursor').status, 0);
  assert.equal(fs.readFileSync(path.join(d, '.cursor/rules/qedfy-treasury.mdc'), 'utf8'), 'mine\n');
});

test('6. symlinks are refused (file and directory)', () => {
  const d = tmp(), outside = tmp(); fs.writeFileSync(path.join(outside, 'x.md'), 'outside\n');
  fs.symlinkSync(path.join(outside, 'x.md'), path.join(d, 'CLAUDE.md'));
  fs.symlinkSync(outside, path.join(d, '.cursor'));
  const r = run(d, '--write', '--only', 'claude,cursor'); assert.equal(r.status, 3);
  assert.equal(fs.readFileSync(path.join(outside, 'x.md'), 'utf8'), 'outside\n');
  assert.equal(fs.existsSync(path.join(outside, 'rules')), false);
});

test('7. a changed qedfy block is refreshed in place, user text around it untouched', () => {
  const d = tmp(); fs.writeFileSync(path.join(d, 'AGENTS.md'), 'top\n');
  run(d, '--write', '--only', 'agents');
  const p = path.join(d, 'AGENTS.md'); const s = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, s.replaceAll('0.25 USDC', '9.99 USDC') + 'bottom\n');
  assert.equal(run(d, '--write', '--only', 'agents').status, 0);
  const t = fs.readFileSync(p, 'utf8'); assert.ok(t.startsWith('top\n')); assert.ok(t.endsWith('bottom\n'));
  assert.ok(!t.includes('9.99')); assert.equal((t.match(/qedfy-rules:begin/g) || []).length, 1);
});

test('8. bad arguments exit 2 and write nothing', () => {
  const d = tmp();
  for (const a of [['--bogus'], ['--only', 'vim'], ['--write', '--remove']]) assert.equal(run(d, ...a).status, 2, a.join(' '));
  assert.deepEqual(fs.readdirSync(d), []);
});

test('9. no network and no child processes in the tool source', () => {
  const src = fs.readFileSync(BIN, 'utf8');
  assert.doesNotMatch(src, /\bfetch\(|node:https?|node:net|child_process|XMLHttpRequest/);
});
