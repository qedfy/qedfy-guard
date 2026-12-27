# @qedfy/guard

[![npm](https://img.shields.io/npm/v/@qedfy/guard)](https://www.npmjs.com/package/@qedfy/guard) [![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/qedfy/qedfy-guard) [![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/qedfy/qedfy-guard/badge)](https://scorecard.dev/viewer/?uri=github.com/qedfy/qedfy-guard)

⭐ **If QEDFY is useful to you, please star this repository** — it helps other agent builders find it. Try a receipt check in your browser: https://qedfy.com/verify.html

Pre-sign guard for AI-agent wallets on Base. A USDC outflow gets a signed QEDFY **ALLOW** before it is signed or sent; on **BLOCK** the transaction never reaches the signer. Fail-closed.

```bash
npm i @qedfy/guard                   # npm (provenance)
npx jsr add @qedfy/guard             # JSR
```

```js
import { createWalletClient, custom } from "viem";
import { base } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { createQedfyTransport, QedfyBlockedError } from "@qedfy/guard";

const feePayer = privateKeyToAccount(process.env.QEDFY_FEE_PAYER_KEY); // small separate wallet with a little USDC, no ETH needed
const wallet = createWalletClient({ chain: base, transport: custom(createQedfyTransport({
  provider: window.ethereum,          // or any EIP-1193 provider your agent signs with
  feePayer,
  floorAtoms: 20_000_000_000n,        // keep at least 20,000 USDC in the treasury
  payoutsAboveAtoms: 1_000_000_000n,  // optional: check only payouts above 1,000 USDC
})) });
```

- Each check is a **paid call: 0.25 USDC on Base via x402**, from `feePayer` (keep it separate from the treasury). Price cap `maxPriceAtoms` (default 250000); the guard refuses other terms or another recipient.
- Reads USDC `balanceOf(from)` through the same provider as the reserve, asks QEDFY whether `reserve − payout ≥ floor`, verifies the M4CALL01 receipt (`@qedfy/verify`), and only then forwards the request.
- Recognised: USDC `transfer`, `transferFrom`, `approve` (counted in full). Anything else — other contracts, native ETH, raw signed transactions — is blocked by default (`unknown: "allow"` to let it through unchecked).
- Receipts chain automatically (`prev_receipt_sha256`). `onDecision` gives an audit trail.
- On BLOCK: `QedfyBlockedError` with `maxSafePayoutAtoms` (client-computed).

## Passing an HTTP 428 door (`fetchWithQedfy428`)

```js
import { fetchWithQedfy428 } from "@qedfy/guard";
const res = await fetchWithQedfy428("https://pool.example/execute-order",
  { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order) },
  { feePayer, maxPriceAtoms: 250_000, maxPaidCalls: 2,
    // pay only if the 428 challenge matches the request rebuilt from YOUR order:
    expectedRequest: (o) => ({ kind: "time_reserve_netting", graph: { unit: "USDC_micro", reserve: MY_RESERVE, floor: MY_FLOOR, scenarios: [[o.amount]] } }) });
```

On `428 Precondition Required` it checks that `canonical_request` hashes to `expected_req_sha256` and, with `expectedRequest`, that it equals the request rebuilt from your own order; only then it pays for exactly that request, verifies the receipt against its own pinned keys, and replays the order with `X-QEDFY-Receipt`. On BLOCK it throws and never replays.

**Signed once, never twice (0.1.6).** The EIP-3009 fee authorization is signed exactly once per check. After signing, a network error or `502/503/504` re-sends the **same** `payment-signature` (same nonce, same body) — to the same endpoint, or to `fallbackUrl` (the direct enclave) if set. A USDC nonce settles at most once, so a retry cannot charge twice. Before signing, a failed offer may be re-asked from `fallbackUrl` for free.

Not in this version: simulation of arbitrary contract calls, Solana (planned). The guard protects honest code from mistakes and prompt injection; an agent with direct key access can bypass any client-side wrapper (on-chain enforcement is planned, requires audit).

https://qedfy.com · Terms: https://qedfy.com/terms.html · MIT

## Documentation

- [FAQ](docs/FAQ.md) — what QEDFY checks, price, verdicts, receipts, “signed once, never twice”
- [API reference](docs/API.md) — every exported function, type and option
- [Troubleshooting](docs/TROUBLESHOOTING.md) — every error message and what to do
- Spec for agents: https://qedfy.com/llms-full.txt · OpenAPI: https://qedfy.com/openapi.json
