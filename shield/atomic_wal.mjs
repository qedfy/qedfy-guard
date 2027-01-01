// Журнал намерений: wal.jsonl + внешний якорь wal.head, межпроцессный замок, расчёт только по доказательству.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { QEDFY, canonicalJson, fail, isRecord, parseCanonicalJson, sha256Hex, toInt, verifyReceipt } from './m4call01_codec.mjs';
import { isQuorumAttestation } from './rpc_quorum.mjs';

export const ZERO_HASH = '0'.repeat(64);
const PROOFS = new WeakSet();
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const RESERVED_TYPES = new Set(['PENDING', 'SETTLED']);

function pause(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function fsyncDir(dir) { const d = fs.openSync(dir, 'r'); try { fs.fsyncSync(d); } finally { fs.closeSync(d); } }

export function parsePid(text) {
  const t = String(text).replace(/\n$/, '');
  const pid = /^-?[0-9]+$/.test(t) ? Number(t) : NaN;
  if (!Number.isSafeInteger(pid)) fail('WAL_BAD_PID', JSON.stringify(t.slice(0, 32)));
  if (pid < 1) fail('WAL_BAD_PID', t);
  return pid;
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

// Токен расчёта рождается только из квитанции 332 B и кворума на финализированном блоке.
export function mintReconcileProof({ receipt, requestBytes, resultBytes, quorum, trust = {} }) {
  if (!isQuorumAttestation(quorum)) fail('QUORUM_NOT_ATTESTED');
  const r = verifyReceipt(receipt, { ...trust, requestBytes, resultBytes });
  if (r.settlement_tx_hash !== quorum.tx_hash) fail('RECONCILE_TX_MISMATCH');
  if (r.block_number > quorum.finalized_number) fail('RECEIPT_BLOCK_NOT_FINALIZED', `${r.block_number} > ${quorum.finalized_number}`);
  if (r.block_number !== quorum.tx_block_number || r.block_hash !== quorum.tx_block_hash) fail('RECONCILE_BLOCK_MISMATCH');
  if (!quorum.tx_ok) fail('RECONCILE_TX_FAILED');
  if (!quorum.transfers.some((t) => t.payer === r.payer_evm && t.amount === QEDFY.PRICE_ATOMS)) fail('RECONCILE_TRANSFER_MISSING');
  const proof = Object.freeze({ req_sha256: r.req_sha256, receipt_sha256: r.receipt_sha256, tx_hash: r.settlement_tx_hash, finalized_number: quorum.finalized_number });
  PROOFS.add(proof);
  return proof;
}

export class AtomicWal {
  #seen = 0;
  constructor(dir, { create = false, lockAttempts = 400, lockPauseMs = 5 } = {}) {
    this.dir = dir;
    this.log = join(dir, 'wal.jsonl');
    this.head = join(dir, 'wal.head');
    this.lock = join(dir, 'wal.lock');
    this.recoverLock = join(dir, 'wal.recover.lock');
    this.lockAttempts = lockAttempts;
    this.lockPauseMs = lockPauseMs;
    if (create) this.withLock(() => {
      if (fs.existsSync(this.log) || fs.existsSync(this.head)) return;
      const fd = fs.openSync(this.log, 'wx', 0o600);
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      this.#writeHead(0, ZERO_HASH);
    });
  }

  #tryLock(path) {
    let fd;
    try { fd = fs.openSync(path, 'wx', 0o600); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
    try { fs.writeSync(fd, `${process.pid}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    return true;
  }
  #readPid(path) {
    let text;
    try { text = fs.readFileSync(path, 'latin1'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    return text === '' ? undefined : parsePid(text);
  }
  withLock(fn) {
    for (let attempt = 0; ; attempt++) {
      if (this.#tryLock(this.lock)) break;
      const pid = this.#readPid(this.lock);
      // Мёртвый владелец: снимаем замок только под wal.recover.lock и после повторного чтения.
      if (pid && !pidAlive(pid) && this.#tryLock(this.recoverLock)) {
        try { if (this.#readPid(this.lock) === pid) fs.unlinkSync(this.lock); } finally { fs.unlinkSync(this.recoverLock); }
        continue;
      }
      if (attempt >= this.lockAttempts) {
        if (pid === undefined) fail('WAL_BAD_PID', 'empty lock');
        fail('WAL_LOCK_BUSY');
      }
      pause(this.lockPauseMs);
    }
    try { return fn(); } finally { fs.unlinkSync(this.lock); }
  }

  #writeHead(seq, hash) {
    const tmp = `${this.head}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeSync(fd, `${canonicalJson({ head_sha256: hash, last_seq: seq })}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.head);
    fsyncDir(this.dir);
  }
  #appendRecord(state, { type, id, data }) {
    const body = { data, id, prev: state.head_sha256, seq: state.last_seq + 1, type };
    const hash = sha256Hex(canonicalJson(body));
    const line = Buffer.from(`${canonicalJson({ ...body, hash })}\n`, 'latin1');
    const fd = fs.openSync(this.log, 'a', 0o600);
    try {
      for (let off = 0; off < line.length;) off += fs.writeSync(fd, line, off);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    this.#writeHead(body.seq, hash);
    this.#seen = body.seq;
    return { ...body, hash };
  }

  // Каждый вызов перечитывает оба файла с диска; кэшу не верим.
  #load() {
    if (!fs.existsSync(this.log) || !fs.existsSync(this.head)) fail('WAL_TRUNCATED', 'file missing');
    let anchor;
    try {
      anchor = parseCanonicalJson(fs.readFileSync(this.head, 'latin1').replace(/\n$/, ''));
      if (!isRecord(anchor) || Object.keys(anchor).sort().join() !== 'head_sha256,last_seq' || !HASH_RE.test(anchor.head_sha256)) fail('WAL_HEAD_CORRUPT');
      anchor = { last_seq: Number(toInt(anchor.last_seq)), head_sha256: anchor.head_sha256 };
    } catch { fail('WAL_HEAD_CORRUPT'); }
    const parts = fs.readFileSync(this.log, 'latin1').split('\n');
    const tail = parts.pop();
    const records = [];
    let prev = ZERO_HASH;
    for (const line of parts) {
      let rec;
      try { rec = parseCanonicalJson(line); } catch { fail('WAL_CHAIN_BROKEN', `line ${records.length + 1}`); }
      const { hash, ...body } = rec;
      if (body.seq !== BigInt(records.length + 1) || body.prev !== prev || hash !== sha256Hex(canonicalJson(body))) fail('WAL_CHAIN_BROKEN', `line ${records.length + 1}`);
      records.push({ ...rec, seq: Number(rec.seq) });
      prev = hash;
    }
    return { anchor, tail, records, last_seq: records.length, head_sha256: prev };
  }
  #assertAnchored(s) {
    if (s.last_seq < s.anchor.last_seq || s.last_seq < this.#seen) fail('WAL_TRUNCATED', `${s.last_seq} < ${Math.max(s.anchor.last_seq, this.#seen)}`);
    const at = s.anchor.last_seq === 0 ? ZERO_HASH : s.records[s.anchor.last_seq - 1].hash;
    if (at !== s.anchor.head_sha256) fail('WAL_HEAD_MISMATCH');
    if (s.last_seq > s.anchor.last_seq) fail('WAL_HEAD_BEHIND', 'run recover()');
    if (s.tail !== '') fail('WAL_TORN_TAIL', 'run recover()');
  }
  #verified() {
    const s = this.#load();
    this.#assertAnchored(s);
    this.#seen = s.last_seq;
    const open = new Map();
    const closed = new Set();
    const receipts = new Set();
    for (const r of s.records) {
      if (r.type === 'PENDING') open.set(r.id, r);
      if (r.type === 'SETTLED') { open.delete(r.id); closed.add(r.id); receipts.add(r.data.receipt_sha256); }
    }
    return { records: s.records, last_seq: s.last_seq, head_sha256: s.head_sha256, open, closed, receipts };
  }

  verify() {
    return this.withLock(() => {
      const s = this.#verified();
      return { last_seq: s.last_seq, head_sha256: s.head_sha256, open: [...s.open.keys()] };
    });
  }
  mayStartNew() {
    const s = this.verify();
    if (s.open.length) fail('WAL_PENDING_OPEN', s.open[0]);
    return true;
  }
  // fn видит проверенное состояние; вернула { record } — запись фиксируется под тем же замком.
  transact(fn) {
    return this.withLock(() => {
      const s = this.#verified();
      const out = fn(s) ?? {};
      if (!out.record) return out.value;
      const { type, id } = out.record;
      if (RESERVED_TYPES.has(type)) fail('WAL_TYPE_RESERVED', type);
      if (!/^[A-Z_]{1,32}$/.test(type) || !ID_RE.test(id)) fail('WAL_RECORD_SHAPE');
      const rec = this.#appendRecord(s, out.record);
      return typeof out.value === 'function' ? out.value(rec) : out.value ?? rec;
    });
  }
  // Запись намерения строго ДО обращения к подписанту.
  begin(id, data) {
    if (typeof id !== 'string' || !ID_RE.test(id)) fail('WAL_RECORD_SHAPE', 'id');
    if (!isRecord(data) || !HASH_RE.test(data.req_sha256)) fail('WAL_RECORD_SHAPE', 'req_sha256');
    return this.withLock(() => {
      const s = this.#verified();
      if (s.open.size) fail('WAL_PENDING_OPEN', [...s.open.keys()][0]);
      if (s.closed.has(id)) fail('WAL_DUPLICATE_ID', id);
      return this.#appendRecord(s, { type: 'PENDING', id, data });
    });
  }
  settle(id, reconcileProof) {
    if (typeof reconcileProof !== 'object' || reconcileProof === null || !PROOFS.has(reconcileProof)) fail('RECONCILE_PROOF_REQUIRED');
    return this.withLock(() => {
      const s = this.#verified();
      const pending = s.open.get(id);
      if (!pending) fail('WAL_NOT_PENDING', String(id));
      if (pending.data.req_sha256 !== reconcileProof.req_sha256) fail('RECONCILE_REQ_MISMATCH');
      if (s.receipts.has(reconcileProof.receipt_sha256)) fail('RECONCILE_RECEIPT_REUSED');
      return this.#appendRecord(s, { type: 'SETTLED', id, data: { ...reconcileProof } });
    });
  }
  // Лечит только след обрыва питания: оборванный хвост либо ровно одну запись впереди якоря.
  recover() {
    return this.withLock(() => {
      const s = this.#load();
      if (s.last_seq < s.anchor.last_seq || s.last_seq < this.#seen) fail('WAL_TRUNCATED');
      const at = s.anchor.last_seq === 0 ? ZERO_HASH : s.records[s.anchor.last_seq - 1].hash;
      if (at !== s.anchor.head_sha256) fail('WAL_HEAD_MISMATCH');
      if (s.last_seq > s.anchor.last_seq + 1) fail('WAL_HEAD_BEHIND', 'more than one record');
      if (s.tail !== '') {
        const fd = fs.openSync(this.log, 'r+');
        try { fs.ftruncateSync(fd, fs.fstatSync(fd).size - s.tail.length); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      }
      if (s.last_seq > s.anchor.last_seq) this.#writeHead(s.last_seq, s.head_sha256);
      return this.#verified().last_seq;
    });
  }
}
