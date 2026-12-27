/** ElizaOS plugin + LangGraph tool adapters (structural — no framework dependency). Same non-custodial payout guard. */
import { guardedPayout } from "./guard-core.js";
/** Wrap an ElizaOS payout action so execution proceeds only on a verified QEDFY ALLOW receipt. */
export function qedfyElizaAction(cfg, inner) {
    return { name: "QEDFY_GUARDED_" + inner.name, handler: (args) => guardedPayout(cfg, args, (a) => inner.handler(a)) };
}
/** Wrap a LangGraph tool so execution proceeds only on a verified QEDFY ALLOW receipt. */
export function qedfyLangGraphTool(cfg, inner) {
    return { name: "qedfy_guarded_" + inner.name, invoke: (args) => guardedPayout(cfg, args, (a) => inner.invoke(a)) };
}
/** Build an ElizaOS plugin wrapping an array of payout actions with the QEDFY non-custodial guard. */
export function qedfyElizaPlugin(cfg, actions) {
    return { name: "qedfy", description: "Pre-execution solvency guard for agent payouts (non-custodial; 0.25 USDC check in the QEDFY TDX enclave).", actions: actions.map((a) => qedfyElizaAction(cfg, a)) };
}
