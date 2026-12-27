# FAQ — @qedfy/guard

## Questions about @qedfy/guard

### How do I add the guard to a viem wallet?
Wrap your EIP-1193 provider with `createQedfyTransport({ provider, feePayer, floorAtoms })` and pass it to `custom(...)` in `createWalletClient`. Read-only calls pass through untouched; USDC outflows are checked before they reach the signer. See the README example.

### Which transactions are checked?
USDC `transfer`, `transferFrom` and `approve` (approve is counted in full). Anything the guard cannot read — other contracts, native ETH, raw signed transactions — is blocked by default; set `unknown: "allow"` to let it through unchecked.

### How do I check only large payouts?
Set `payoutsAboveAtoms` (for example `1_000_000_000n` = 1,000 USDC). Smaller outflows return `NOT_REQUIRED` and go straight through.

### Where does the reserve number come from?
By default from USDC `balanceOf(from)` read through the same provider. Override with `reserveAtoms: async (from) => …` if your treasury is elsewhere.

### What happens on BLOCK?
The request never reaches the signer; the guard throws `QedfyBlockedError`. `err.decision.maxSafePayoutAtoms` and `err.decision.recovery` give the largest payout that keeps the floor (client-computed, no automatic splitting).

### How do I keep an audit trail?
Pass `onDecision: (d) => …`. Every check emits a `GuardDecision` with the decision, reason, amounts, verdict and receipt (`hex`, `sha256`, settlement `tx`). Receipts chain automatically through `prev_receipt_sha256` (`chain: true` by default).

### How do I use it with Coinbase AgentKit, ElizaOS or LangGraph?
Use the structural adapters: `qedfyGuardAgentKitAction(cfg, action)`, `qedfyElizaAction(cfg, action)`, `qedfyElizaPlugin(cfg, actions)`, `qedfyLangGraphTool(cfg, tool)`. They run a free `preflight`, one paid check, and call your action only on ALLOW (`GuardedOutcome`).

### How do I pass a counterparty's HTTP 428 gate?
Use `fetchWithQedfy428(url, init, { feePayer, expectedRequest })` as a drop-in `fetch`. It verifies the challenge hash, pays only for a request rebuilt from your own order, verifies the receipt with your pinned keys and replays with `X-QEDFY-Receipt`. On BLOCK it throws and never replays. `maxPaidCalls` caps spending (default 4).

### Can I validate a request for free before paying?
Yes: `preflight(kind, graph)`, `validateGraph(kind, graph)` and `backingLoop(edges)` run offline with the same public input rules as the node.

### Which endpoint does it call?
`resolveNode()`: `QEDFY_NODE` if set; else `QEDFY_GATEWAY` with the direct enclave as fallback; else the direct enclave. You can also pass `nodeUrl` / `fallbackUrl` explicitly.

### Can an agent bypass the guard?
A client-side wrapper protects honest code from mistakes and prompt injection. Code with direct access to the private key can bypass any wrapper; on-chain enforcement is planned (requires audit).

## General questions

### What is QEDFY?
QEDFY is a pre-execution check for AI agents that move money. Before an agent sends a payout, it submits the numbers (reserve, floor, planned outflows) and gets back a signed **ALLOW** or **BLOCK** verdict. The verdict is computed inside an Intel TDX enclave (Oasis ROFL) on Base mainnet and comes with a 332-byte Ed25519 receipt (`M4CALL01`) that anyone can verify offline.

### How much does a check cost and how is it paid?
One paid check costs **0.25 USDC** (250000 atoms), paid per call over **x402 v2** on Base (chain ID 8453) with an EIP-3009 `TransferWithAuthorization` signed by a small separate fee-payer wallet. No account, no API key, no KYC. The payee is the QEDFY Safe `0x06ff39b10ac09d48f391aadec277b6e093676826`; the asset is native USDC `0x833589fcd6edb6e08f4c7c32d4f71b54bda02913`. Clients refuse any offer with another network, asset, recipient or a price above their cap (`maxPriceAtoms` / `QEDFY_MAX_PRICE_ATOMS`, default 250000).

### Do I need ETH for gas?
No. The fee is a signed USDC authorization; the node settles it. The fee-payer wallet only needs a little USDC on Base.

### What exactly is checked?
Three public request kinds:
- `time_reserve_netting` — does the reserve stay at or above the floor across every scenario of planned outflows/inflows? (single payouts, payout + obligation schedule, inflow haircuts)
- `backing_roots` — is every demand covered by root reserves through the declared backing edges, with no asset backing itself?
- `ledger_conservation` — does a set of ledger operations conserve totals?

Inputs are integers only, in one of the units `USDC_micro`, `token_budget`, `tool_call_quota`. Public limits: up to 100 nodes, 9,900 edges, 32 scenarios, 100 steps per path, 512 operations.

### What do ALLOW, BLOCK and INVALID mean?
- **ALLOW** — the invariant holds for the numbers you submitted. Execute only if your own policy also allows the transaction.
- **BLOCK** — the invariant fails. Do not execute; reduce the amount or fix the inputs and check again. Clients return a client-computed `max_safe_payout` to help (no automatic splitting).
- **INVALID** — the node could not evaluate the request as submitted (signed verdict code 3). Treat it as BLOCK.

Separately, a verifier returns `valid: false` when the receipt itself does not check out (wrong key, request/result not bound, malformed frame). Never act on a receipt with `valid: false`, whatever verdict it shows.

### Is ALLOW a permission to execute, or proof of solvency?
No. A receipt is a signed result for the numbers supplied: not permission to execute, not proof of solvency, not proof that the numbers are true, and not financial, legal or investment advice.

### What is in the receipt?
`M4CALL01` is 332 bytes: an Ed25519 signature over the first 268 bytes by the node key `ad284d1b606fcef165989ade94f4ad4c62bcb0f303b9d1dec7b42fe2ec10a660`, bound to the request hash, result hash, payer, payment transaction, block, amount, time and the verdict. Receipts can be chained with `prev_receipt_sha256` (up to 64 links).

### How do I verify a receipt?
Offline, with no network call: `@qedfy/verify` (JavaScript/TypeScript, npm and JSR) or `qedfy-verify` (Python, PyPI). Live demo: https://qedfy.com/verify.html

### Can I be charged twice? ("Signed once, never twice")
No. The EIP-3009 authorization is signed exactly once per check. If the answer is `202` (payment settling), `502`/`503`/`504` or the connection drops, the client re-sends the **same** payment signature (same nonce, same body). A USDC nonce settles at most once, so a retry cannot charge twice. If there is still no receipt, do **not** sign a new payment for the same request; re-send the same one later.

### Am I charged if my request is refused?
No. Requests that fail the public input rules are refused before payment. Clients also validate locally for free (`preflight` / `validateGraph` / `qedfy_validate`) so a malformed request is never paid for.

### How long does a check take?
Usually seconds; up to about 60–90 seconds while the payment settles on Base (three confirmations). During settling the node answers `202` and the client re-sends the same payment.

### Is it custodial? Does QEDFY keep my data?
Non-custodial: QEDFY never holds your funds and only receives the fee. The request is evaluated and a verdict plus receipt is returned; request data is not stored or sold.

### Where are the endpoints?
- Paid calls: the enclave `https://p8090.m357.opf-mainnet-rofl-35.rofl.app/v1/call` (default in all QEDFY clients).
- Free status: `GET /v1/stats` on the same node (signed, checked against the pinned key).
- Remote MCP server: `https://api.qedfy.com/mcp`.
- Spec for agents: https://qedfy.com/llms-full.txt · OpenAPI: https://qedfy.com/openapi.json

### Which QEDFY package should I use?
| You have | Use |
|---|---|
| A viem / EIP-1193 wallet in JS/TS | [`@qedfy/guard`](https://github.com/qedfy/qedfy-guard) |
| An MCP client (Claude, Cursor, VS Code) | [`qedfy-mcp`](https://github.com/qedfy/qedfy-mcp) |
| An ElizaOS agent | [`@qedfy/plugin-qedfy`](https://github.com/qedfy/plugin-qedfy) |
| A Coinbase AgentKit (Python) agent | [`qedfy-agentkit`](https://github.com/qedfy/qedfy-agentkit) |
| A server that must accept only checked orders (HTTP 428) | [`@qedfy/verify`](https://github.com/qedfy/qedfy-verify) or [`qedfy-verify`](https://github.com/qedfy/qedfy-verify-py) |
| A coding agent that needs the rules | [`qedfy/skills`](https://github.com/qedfy/skills) |
| A ready project to copy | [`safe-treasury-agent-starter`](https://github.com/qedfy/safe-treasury-agent-starter) |

### Where are the terms, refunds and security contact?
Terms and refunds: https://qedfy.com/terms.html · Business: 402@qedfy.com · Security: security@qedfy.com
