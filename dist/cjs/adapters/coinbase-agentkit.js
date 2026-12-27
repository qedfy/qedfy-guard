"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.qedfyGuardAgentKitAction = qedfyGuardAgentKitAction;
/** Coinbase AgentKit adapter (structural — no @coinbase/agentkit dependency). Wraps a payout action so every
 * transfer/payout passes the QEDFY guard first: 0.25 USDC check in the QEDFY TDX enclave, executes only on ALLOW. Non-custodial. */
const guard_core_js_1 = require("./guard-core.js");
/** Wrap a Coinbase AgentKit payout action with a pre-execution QEDFY solvency check over x402. */
function qedfyGuardAgentKitAction(cfg, inner) {
    return {
        name: "qedfy_guarded_" + inner.name,
        description: "QEDFY pre-execution solvency guard around: " + inner.description + ". Pays 0.25 USDC to the QEDFY TDX enclave, executes the inner action only on ALLOW; on BLOCK returns max_safe_payout (no auto-splitting).",
        invoke: (args) => (0, guard_core_js_1.guardedPayout)(cfg, args, (a) => inner.invoke(a)),
    };
}
