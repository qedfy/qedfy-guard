#!/usr/bin/env node
// qedfy-run <command> [args...] — runs the command with the opt-in preload: NODE_OPTIONS += --import <this package>/preload.
// The preload is referenced by absolute file URL, so it works from any working directory. Exit code is the child's.
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const [cmd, ...args] = process.argv.slice(2);
if (!cmd || cmd === '-h' || cmd === '--help') {
  process.stdout.write('usage: qedfy-run <command> [args...]\n  QEDFY_GUARD=strict|audit|off (default audit)\n');
  process.exit(cmd ? 0 : 2);
}
const preload = pathToFileURL(fileURLToPath(new URL('../preload/index.mjs', import.meta.url))).href;
const flag = `--import=${preload}`;
const prev = process.env.NODE_OPTIONS ?? '';
const env = { ...process.env, NODE_OPTIONS: prev.includes(flag) ? prev : `${prev} ${flag}`.trim() };
const child = spawn(cmd, args, { stdio: 'inherit', env });
child.on('error', (e) => { process.stderr.write(`qedfy-run: ${e.message}\n`); process.exit(127); });
child.on('exit', (code, sig) => { if (sig) process.kill(process.pid, sig); else process.exit(code ?? 1); });
