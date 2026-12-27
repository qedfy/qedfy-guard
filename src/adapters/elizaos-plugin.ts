/** ElizaOS plugin + LangGraph tool adapters (structural — no framework dependency). Same non-custodial payout guard. */
import { guardedPayout, type QedfyGuardConfig, type PayoutIntent, type GuardedOutcome } from "./guard-core.js";

/** Minimal structural interface matching an ElizaOS action. */
export interface ElizaAction<A, R> { name: string; handler: (args: A) => Promise<R>; }
/** Minimal structural interface matching a LangGraph / LangChain async tool. */
export interface LangGraphTool<A, R> { name: string; invoke: (args: A) => Promise<R>; }
/** Structural descriptor of an ElizaOS plugin bundling QEDFY-guarded payout actions. */
export interface ElizaPlugin<A, R> { name: string; description: string; actions: Array<ElizaAction<A, GuardedOutcome<R>>>; }

/** Wrap an ElizaOS payout action so execution proceeds only on a verified QEDFY ALLOW receipt. */
export function qedfyElizaAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: ElizaAction<A, R>): ElizaAction<A, GuardedOutcome<R>> {
  return { name: "QEDFY_GUARDED_" + inner.name, handler: (args: A) => guardedPayout(cfg, args, (a) => inner.handler(a)) };
}
/** Wrap a LangGraph tool so execution proceeds only on a verified QEDFY ALLOW receipt. */
export function qedfyLangGraphTool<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: LangGraphTool<A, R>): LangGraphTool<A, GuardedOutcome<R>> {
  return { name: "qedfy_guarded_" + inner.name, invoke: (args: A) => guardedPayout(cfg, args, (a) => inner.invoke(a)) };
}
/** Build an ElizaOS plugin wrapping an array of payout actions with the QEDFY non-custodial guard. */
export function qedfyElizaPlugin<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, actions: Array<ElizaAction<A, R>>): ElizaPlugin<A, R> {
  return { name: "qedfy", description: "Pre-execution solvency guard for agent payouts (non-custodial; 0.25 USDC check in the QEDFY TDX enclave).", actions: actions.map((a) => qedfyElizaAction(cfg, a)) };
}
