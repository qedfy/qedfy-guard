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

## Rules for AI coding editors (`qedfy-init-rules`)

```bash
npx -p @qedfy/guard qedfy-init-rules            # dry run: shows the files and the rule text, writes nothing
npx -p @qedfy/guard qedfy-init-rules --write    # adds the rule; your own text in CLAUDE.md / AGENTS.md is kept
npx -p @qedfy/guard qedfy-init-rules --remove   # removes exactly what --write added
```

Adds an opt-in rule for Cursor (`.cursor/rules/qedfy-treasury.mdc`, agent-requested), Claude Code (`CLAUDE.md`), `AGENTS.md` and Windsurf (`.windsurfrules`): when code sends or approves USDC on Base from an agent or treasury wallet, wrap the provider with this guard, ask before adding the paid check (0.25 USDC per check), act only on a verified ALLOW and fail closed. `--only cursor,claude,agents,windsurf` limits the targets. No network, no telemetry; files it did not write and symlinks are never touched.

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

## 0.1.7

**Retrying the offer when it is safe.** The guard first asks for the unsigned 402 offer, and nothing is signed or charged at that point. If that request fails with a transient error (a network error, or 502/503/504 such as `{"charged":false,"retryable":true}`), the guard asks again, up to `OFFER_ATTEMPTS = 3` times, and waits for `Retry-After` between attempts. The wait is capped at 5 s. Once the payment has been signed, nothing changes from 0.1.6: the same `payment-signature` is re-sent and the payment is never signed a second time.

**`@qedfy/guard/shield`** contains the reference modules from the QEDFY golden vault, shipped byte for byte. The SHA-256 of each file is listed in `shield/VAULT.sha256`. Node 20 or later is required.
- `ManagedWalletSigner` is the base class for wallets whose key stays with the provider (CDP, Privy, Turnkey, Crossmint). If the signer object carries a raw key such as `privateKey`, `mnemonic` or `seed`, it is refused.
- `authorizeX402Payment` / `checkOffer` check the whole offer before the signer is called: `payTo`, `asset`, `network`, `amount` and `resource`. `/v1/call` is accepted only as `https://api.qedfy.com/v1/call`.
- `legacyV1MaxValueHint` helps old x402 v1 clients, which cap the price with `maxValue`. It returns ok only for `maxValue >= 250000n`.
- `queryFinalizedQuorum` reads the finalized block from several RPC nodes and accepts the answer only when two independent operators agree. Each host gets one vote, and a node that hangs is cut off by a deadline.

```js
import { ManagedWalletSigner, authorizeX402Payment } from "@qedfy/guard/shield";
class MySigner extends ManagedWalletSigner { async getAddress() { /* wallet SDK */ } async signTypedData(td) { /* wallet SDK */ } }
```

**Runtime preload (opt-in).** The preload is never installed implicitly: no `.pth` file and no postinstall script. You switch it on yourself:

```sh
NODE_OPTIONS="--import @qedfy/guard/preload" node agent.js
npx qedfy-run node agent.js            # the same, from any directory
```

The preload wraps `fetch` once and enforces two rules:
- A `/v1/call` request to any `qedfy.com` host must go exactly to `https://api.qedfy.com/v1/call`.
- Mutating JSON-RPC calls are checked: `eth_sendRawTransaction`, `eth_sendTransaction`, `eth_sendBundle`, private-transaction methods, and Solana `sendTransaction`/`sendBundle`. What happens depends on `QEDFY_GUARD`:
  - `strict` refuses any such call unless `withQedfyGuard` / `createQedfyTransport` made the decision to send it.
  - `audit` (the default) lets the call through and writes one JSON line to stderr.
  - `off` turns this rule off.

The preload covers fetch-based clients (the viem http transport, undici). It does not sign anything and does not sponsor gas.

## Unified Interception Mesh (0.1.9)

- **Open Wallet Standard Policy (`@qedfy/guard/ows-policy` / `npx -p @qedfy/guard qedfy-ows-policy`)**: `stdin -> stdout` pre-sign filter for Base USDC and Solana Token-2022.
- **Loopback RPC Shield (`npx -p @qedfy/guard qedfy-rpc-shield`)**: drop-in `127.0.0.1:8545` `BASE_RPC_URL` replacement with free multi-RPC read quorum and mandatory `X-QEDFY-Receipt` (`POST https://api.qedfy.com/v1/call`) on write methods.
- **Chameleon Mode 1 & Solana Memo (`@qedfy/guard/chameleon`)**: `buildChameleonEip3009` (`nonce = sha256(M4CALL01)`) and `buildSolanaMemoInstruction` (`qedfy:m4call01:<sha256_prefix>`).
