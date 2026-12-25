/** ElizaOS plugin + LangGraph tool adapters (structural — no framework dependency). Same non-custodial payout guard. */
import { type QedfyGuardConfig, type PayoutIntent, type GuardedOutcome } from "./guard-core.js";
/** Minimal structural interface matching an ElizaOS action. */
export interface ElizaAction<A, R> {
    name: string;
    handler: (args: A) => Promise<R>;
}
/** Minimal structural interface matching a LangGraph / LangChain async tool. */
export interface LangGraphTool<A, R> {
    name: string;
    invoke: (args: A) => Promise<R>;
}
/** Structural descriptor of an ElizaOS plugin bundling QEDFY-guarded payout actions. */
export interface ElizaPlugin<A, R> {
    name: string;
    description: string;
    actions: Array<ElizaAction<A, GuardedOutcome<R>>>;
}
/** Wrap an ElizaOS payout action so execution proceeds only on a verified QEDFY ALLOW receipt. */
export declare function qedfyElizaAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: ElizaAction<A, R>): ElizaAction<A, GuardedOutcome<R>>;
/** Wrap a LangGraph tool so execution proceeds only on a verified QEDFY ALLOW receipt. */
export declare function qedfyLangGraphTool<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: LangGraphTool<A, R>): LangGraphTool<A, GuardedOutcome<R>>;
/** Build an ElizaOS plugin wrapping an array of payout actions with the QEDFY non-custodial guard. */
export declare function qedfyElizaPlugin<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, actions: Array<ElizaAction<A, R>>): ElizaPlugin<A, R>;
