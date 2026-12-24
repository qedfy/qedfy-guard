/** Coinbase AgentKit adapter (structural — no @coinbase/agentkit dependency). Wraps a payout action so every
 * transfer/payout passes the QEDFY guard first: 0.25 USDC check via K8-r2, executes only on ALLOW. Non-custodial. */
import { type QedfyGuardConfig, type PayoutIntent, type GuardedOutcome } from "./guard-core.js";
export interface AgentKitAction<A, R> {
    name: string;
    description: string;
    invoke: (args: A) => Promise<R>;
}
export declare function qedfyGuardAgentKitAction<A extends PayoutIntent, R>(cfg: QedfyGuardConfig, inner: AgentKitAction<A, R>): AgentKitAction<A, GuardedOutcome<R>>;
