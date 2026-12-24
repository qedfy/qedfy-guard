/** ElizaOS plugin + LangGraph tool adapters (structural — no framework dependency). Same non-custodial payout guard. */
import { type QedfyGuardConfig, type PayoutIntent, type GuardedOutcome } from "./guard-core.js";
export interface ElizaAction<A, R> {
    name: string;
    handler: (args: A) => Promise<R>;
}
export interface LangGraphTool<A, R> {
    name: string;
    invoke: (args: A) => Promise<R>;
}
export declare function qedfyElizaAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: ElizaAction<A, R>): ElizaAction<A, GuardedOutcome<R>>;
export declare function qedfyLangGraphTool<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: LangGraphTool<A, R>): LangGraphTool<A, GuardedOutcome<R>>;
export declare function qedfyElizaPlugin<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, actions: Array<ElizaAction<A, R>>): {
    name: string;
    description: string;
    actions: ElizaAction<A, GuardedOutcome<R>>[];
};
