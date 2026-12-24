/** ElizaOS plugin + LangGraph tool adapters (structural — no framework dependency). Same non-custodial payout guard. */
import { guardedPayout, type QedfyGuardConfig, type PayoutIntent, type GuardedOutcome } from "./guard-core.js";

export interface ElizaAction<A, R> { name: string; handler: (args: A) => Promise<R>; }
export interface LangGraphTool<A, R> { name: string; invoke: (args: A) => Promise<R>; }

export function qedfyElizaAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: ElizaAction<A, R>): ElizaAction<A, GuardedOutcome<R>> {
  return { name: "QEDFY_GUARDED_" + inner.name, handler: (args: A) => guardedPayout(cfg, args, (a) => inner.handler(a)) };
}
export function qedfyLangGraphTool<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: LangGraphTool<A, R>): LangGraphTool<A, GuardedOutcome<R>> {
  return { name: "qedfy_guarded_" + inner.name, invoke: (args: A) => guardedPayout(cfg, args, (a) => inner.invoke(a)) };
}
export function qedfyElizaPlugin<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, actions: Array<ElizaAction<A, R>>) {
  return { name: "qedfy", description: "Pre-execution solvency guard for agent payouts (non-custodial; 0.25 USDC check via K8-r2).", actions: actions.map((a) => qedfyElizaAction(cfg, a)) };
}
