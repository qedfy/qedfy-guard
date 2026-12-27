// Property-based fuzz tests (fast-check): thousands of random, malformed and adversarial inputs per run.
// Invariants: fail closed (never a free pass on garbage), never under-report a USDC outflow, never throw from the $0 preflight.
import { test } from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { preflight, backingLoop, maxSafePayout, decodeOutflow, payoutRequest, USDC_BASE } from "../dist/esm/index.js";

const RUNS = Number(process.env.FUZZ_RUNS || 2000);
const KINDS = ["time_reserve_netting", "backing_roots", "ledger_conservation"];
const hexWord = (n) => n.toString(16).padStart(64, "0");
const addr = fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => "0x" + Buffer.from(b).toString("hex"));

test("fuzz: preflight never throws and never passes arbitrary junk", () => {
  fc.assert(fc.property(fc.oneof(fc.constantFrom(...KINDS), fc.string()), fc.anything(), (kind, g) => {
    const r = preflight(kind, g);
    assert.equal(typeof r.ok, "boolean");
    if (!KINDS.includes(kind)) assert.equal(r.ok, false);
  }), { numRuns: RUNS });
});

test("fuzz: USDC transfer/approve/transferFrom amounts are decoded exactly (no under-reporting)", () => {
  fc.assert(fc.property(fc.bigInt({ min: 0n, max: (1n << 256n) - 1n }), addr, addr, fc.constantFrom("a9059cbb", "095ea7b3", "23b872dd"), (amt, a, b, sel) => {
    const args = sel === "23b872dd" ? hexWord(BigInt(a)) + hexWord(BigInt(b)) + hexWord(amt) : hexWord(BigInt(a)) + hexWord(amt);
    assert.equal(decodeOutflow({ to: USDC_BASE, data: "0x" + sel + args }), amt);
  }), { numRuns: RUNS });
});

test("fuzz: unreadable calls to USDC are never reported as a zero outflow", () => {
  fc.assert(fc.property(fc.uint8Array({ maxLength: 200 }), fc.bigInt({ min: 0n, max: 10n ** 30n }), (data, value) => {
    const hex = Buffer.from(data).toString("hex");
    let out; try { out = decodeOutflow({ to: USDC_BASE, data: "0x" + hex, value }); } catch { return; } // a throw also stops the payout (fail closed)
    const sel = hex.slice(0, 8), known = ["a9059cbb", "095ea7b3", "23b872dd"].includes(sel);
    if (value !== 0n || !known) assert.equal(out, null);
  }), { numRuns: RUNS });
});

test("fuzz: maxSafePayout never breaks the floor and never goes negative", () => {
  fc.assert(fc.property(fc.bigInt({ min: 0n, max: 1n << 62n }), fc.bigInt({ min: 0n, max: 1n << 62n }), (reserve, floor) => {
    const m = maxSafePayout(reserve, floor);
    assert.ok(m >= 0n);
    if (reserve >= floor) assert.equal(reserve - m, floor); else assert.equal(m, 0n);
  }), { numRuns: RUNS });
});

test("fuzz: backingLoop finds a real cycle whenever it reports one, and none in acyclic graphs", () => {
  const edges = fc.array(fc.tuple(fc.integer({ min: 0, max: 7 }), fc.integer({ min: 0, max: 7 }), fc.nat(1000)), { maxLength: 30 });
  fc.assert(fc.property(edges, (es) => {
    const named = es.filter(([a, b]) => a !== b).map(([a, b, c]) => ["n" + a, "n" + b, c]);
    const set = new Set(named.map(([a, b]) => a + ">" + b));
    const loop = backingLoop(named);
    if (loop) { assert.equal(loop[0], loop[loop.length - 1]); for (let i = 0; i + 1 < loop.length; i++) assert.ok(set.has(loop[i] + ">" + loop[i + 1])); }
    const dag = named.filter(([a, b]) => a < b);
    assert.equal(backingLoop(dag), null);
  }), { numRuns: RUNS });
});

test("fuzz: payoutRequest rejects out-of-range amounts and is canonical JSON otherwise", () => {
  fc.assert(fc.property(fc.bigInt({ min: -(1n << 70n), max: 1n << 70n }), fc.bigInt({ min: 0n, max: 1n << 53n }), fc.bigInt({ min: 0n, max: 1n << 53n }), (r, f, p) => {
    let s; try { s = payoutRequest(r, f, p); } catch { assert.ok(r < 0n || r > BigInt(Number.MAX_SAFE_INTEGER) || f > BigInt(Number.MAX_SAFE_INTEGER) || p > BigInt(Number.MAX_SAFE_INTEGER)); return; }
    const o = JSON.parse(s); assert.equal(BigInt(o.graph.reserve), r); assert.equal(o.kind, "time_reserve_netting");
  }), { numRuns: RUNS });
});
