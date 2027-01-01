# @qedfy/guard — instructions for coding agents

Install (pick one):
- `npm i @qedfy/guard` (npm, provenance)
- `npx jsr add @qedfy/guard`

Editor rules for this project: `npx -p @qedfy/guard qedfy-init-rules --write` (opt-in; `--remove` undoes it).

Use it when code sends USDC on Base from a wallet an agent controls. Wrap the provider before signing:

```js
import { createQedfyTransport, QedfyBlockedError } from "@qedfy/guard";
const transport = custom(createQedfyTransport({ provider, feePayer, floorAtoms: 20_000_000_000n })); // viem
const wallet = createWalletClient({ account, chain: base, transport });
try { await wallet.writeContract(transferCall); } catch (e) { if (e instanceof QedfyBlockedError) report(e.decision); else throw e; }
```

Rules:
- Amounts: integer atoms, unit `USDC_micro` (1 USDC = 1,000,000). No floats.
- Each check is a paid call: **0.25 USDC on Base via x402**, signed by `feePayer`, a separate small wallet (no ETH needed). Never the treasury.
- On BLOCK do not execute and do not split the payout to get around it. `e.decision.maxSafePayoutAtoms` is the largest payout that keeps the floor (client-computed).
- Unreadable transactions (other contracts, native ETH, raw signed transactions) are blocked by default.
- Request sent to the node: `{"kind":"time_reserve_netting","graph":{"unit":"USDC_micro","reserve":R,"floor":F,"scenarios":[[P]]}}`.
- A receipt is a signed result for the numbers supplied: not permission to execute, not proof of solvency.

Not in this version: Solana, simulation of arbitrary contract calls, on-chain enforcement (planned, requires audit). Starter: https://github.com/qedfy/safe-treasury-agent-starter

## QEDFY install (one-liners)
- MCP (agents): `claude mcp add qedfy -- uvx qedfy-mcp`
- Python verify: `pip install qedfy-verify`
- JS verify (JSR): `npx jsr add @qedfy/verify` · guard: `npx jsr add @qedfy/guard`
- Framework adapters: `qedfyGuardAgentKitAction` (Coinbase AgentKit), `qedfyElizaAction` / `qedfyLangGraphTool` (ElizaOS / LangGraph)
- Receiving-side input lock: `expressRequireQedfyReceipt` (JS) / `verify_qedfy_header` (Py)
Non-custodial: 0.25 USDC per check via the K8-r2 enclave, straight to the Treasury Safe. No custody, no hidden steps.
