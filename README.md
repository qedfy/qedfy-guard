# @qedfy/guard

Pre-sign guard for AI-agent wallets on Base. A USDC outflow gets a signed QEDFY **ALLOW** before it is signed or sent; on **BLOCK** the transaction never reaches the signer. Fail-closed.

```bash
npx jsr add @qedfy/guard            # JSR
npm install github:qedfy/qedfy-guard   # or straight from GitHub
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

Not in this version: simulation of arbitrary contract calls, Solana (planned). The guard protects honest code from mistakes and prompt injection; an agent with direct key access can bypass any client-side wrapper (on-chain enforcement is planned, requires audit).

https://qedfy.com · Terms: https://qedfy.com/terms.html · MIT
