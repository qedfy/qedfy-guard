/** Coinbase AgentKit adapter (structural — no @coinbase/agentkit dependency). Wraps a payout action so every
 * transfer/payout passes the QEDFY guard first: 0.25 USDC check in the QEDFY TDX enclave, executes only on ALLOW. Non-custodial. */
import { guardedPayout, type QedfyGuardConfig, type PayoutIntent, type GuardedOutcome } from "./guard-core.js";

/** Minimal structural interface matching a Coinbase AgentKit action. */
export interface AgentKitAction<A, R> { name: string; description: string; invoke: (args: A) => Promise<R>; }

/** Wrap a Coinbase AgentKit payout action with a pre-execution QEDFY solvency check over x402. */
export function qedfyGuardAgentKitAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: AgentKitAction<A, R>): AgentKitAction<A, GuardedOutcome<R>> {
  return {
    name: "qedfy_guarded_" + inner.name,
    description: "QEDFY pre-execution solvency guard around: " + inner.description + ". Pays 0.25 USDC to the QEDFY TDX enclave, executes the inner action only on ALLOW; on BLOCK returns max_safe_payout (no auto-splitting).",
    invoke: (args: A) => guardedPayout(cfg, args, (a) => inner.invoke(a)),
  };
}
