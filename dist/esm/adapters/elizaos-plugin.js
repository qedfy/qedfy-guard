/** ElizaOS plugin + LangGraph tool adapters (structural — no framework dependency). Same non-custodial payout guard. */
import { guardedPayout } from "./guard-core.js";
export function qedfyElizaAction(cfg, inner) {
    return { name: "QEDFY_GUARDED_" + inner.name, handler: (args) => guardedPayout(cfg, args, (a) => inner.handler(a)) };
}
export function qedfyLangGraphTool(cfg, inner) {
    return { name: "qedfy_guarded_" + inner.name, invoke: (args) => guardedPayout(cfg, args, (a) => inner.invoke(a)) };
}
export function qedfyElizaPlugin(cfg, actions) {
    return { name: "qedfy", description: "Pre-execution solvency guard for agent payouts (non-custodial; 0.25 USDC check via K8-r2).", actions: actions.map((a) => qedfyElizaAction(cfg, a)) };
}
