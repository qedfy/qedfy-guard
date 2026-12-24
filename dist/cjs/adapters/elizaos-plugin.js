"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.qedfyElizaAction = qedfyElizaAction;
exports.qedfyLangGraphTool = qedfyLangGraphTool;
exports.qedfyElizaPlugin = qedfyElizaPlugin;
/** ElizaOS plugin + LangGraph tool adapters (structural — no framework dependency). Same non-custodial payout guard. */
const guard_core_js_1 = require("./guard-core.js");
function qedfyElizaAction(cfg, inner) {
    return { name: "QEDFY_GUARDED_" + inner.name, handler: (args) => (0, guard_core_js_1.guardedPayout)(cfg, args, (a) => inner.handler(a)) };
}
function qedfyLangGraphTool(cfg, inner) {
    return { name: "qedfy_guarded_" + inner.name, invoke: (args) => (0, guard_core_js_1.guardedPayout)(cfg, args, (a) => inner.invoke(a)) };
}
function qedfyElizaPlugin(cfg, actions) {
    return { name: "qedfy", description: "Pre-execution solvency guard for agent payouts (non-custodial; 0.25 USDC check via K8-r2).", actions: actions.map((a) => qedfyElizaAction(cfg, a)) };
}
