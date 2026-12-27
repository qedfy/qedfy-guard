/** Coinbase AgentKit adapter (structural — no @coinbase/agentkit dependency). Wraps a payout action so every
 * transfer/payout passes the QEDFY guard first: 0.25 USDC check in the QEDFY TDX enclave, executes only on ALLOW. Non-custodial. */
import { type QedfyGuardConfig, type PayoutIntent, type GuardedOutcome } from "./guard-core.js";
/** Minimal structural interface matching a Coinbase AgentKit action. */
export interface AgentKitAction<A, R> {
    name: string;
    description: string;
    invoke: (args: A) => Promise<R>;
}
/** Wrap a Coinbase AgentKit payout action with a pre-execution QEDFY solvency check over x402. */
export declare function qedfyGuardAgentKitAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: AgentKitAction<A, R>): AgentKitAction<A, GuardedOutcome<R>>;
