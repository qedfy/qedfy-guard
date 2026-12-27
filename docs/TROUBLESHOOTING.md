# Troubleshooting — @qedfy/guard

## Common situations

| What you see | What it means | What to do |
|---|---|---|
| `402 Payment Required` on the first call | Normal: the node returns its x402 offer (price, network, asset, payee). | Let the client sign once and send `PAYMENT-SIGNATURE`. Nothing is charged until you sign. |
| `unexpected payment terms (nothing charged)` / offer refused | The offer's network, asset, recipient or price did not match what the client accepts. | Nothing was paid. Check you are talking to the QEDFY node; raise the price cap only if you intend to. |
| `202` / `payment_state: pending` / `pending: true` | The payment is on Base and waiting for confirmations. | Call again with the **same input**: the client re-sends the same payment. Never sign a new one. |
| `502` / `503` / `504` or a dropped connection after signing | Transport problem; the payment may still settle. | The client re-sends the same signature (to `fallbackUrl` if set). If it still fails: wait and re-send the same payment, do not re-sign. |
| `no receipt (… payment signed once, NOT re-signed)` | The client gave up waiting for a receipt. | Do not sign a new payment for this request. Retry later with the same input; contact 402@qedfy.com with the payer address if a charge has no receipt. |
| `receipt check failed: …` | The receipt did not verify (key, request hash, result hash, payer or amount). | Do not execute. Make sure `trustedKeys` contains `ad284d1b…0a660` and you pass the exact request that was paid for. |
| `QEDFY preflight: …` / `qedfy_validate` errors | The request breaks the public input rules (unit, integers, ids, limits). | Fix the input; this check is free and nothing was charged. |
| Verdict `BLOCK` | The invariant fails for your numbers. | Do not execute. Use `max_safe_payout` (client-computed) or reduce the outflow and check again. |
| Verdict `INVALID` | The node could not evaluate the request as submitted. | Treat as BLOCK and fix the input. |
| `HTTP 428` + `X-QEDFY-Challenge` from a counterparty | The receiving service requires a QEDFY receipt covering this order. | Rebuild the request from your own order, compare the hash with `expected_req_sha256`, then pay and replay with `X-QEDFY-Receipt`. |
| `paid-check budget reached` / `QEDFY_MAX_PAID_CALLS` | A local spending cap stopped further paid calls. | Raise the cap deliberately or start a new process/options object. |
| Insufficient USDC on the fee-payer | The authorization cannot settle. | Top up the separate fee-payer wallet with a little USDC on Base (no ETH needed). |

## Exact messages from this package

These are the messages this package can return, taken from the source. Messages that start with or mention *nothing paid / nothing charged* were produced **before** any payment was signed.

- `amount out of range`
- `amounts above 2^53 atoms are not supported by this client`
- `expected 402 offer, got`
- `unexpected payment terms (nothing charged):`
- `no receipt (network, payment signed once, NOT re-signed):`
- `no receipt (`
- `receipt check failed:`
- `QEDFY preflight:`
- `HTTP 428 without X-QEDFY-Challenge header; cannot auto-pay`
- `X-QEDFY-Challenge is not JSON`
- `challenge has no canonical_request; nothing safe to pay for`
- `challenge canonical_request does not hash to expected_req_sha256; nothing paid`
- `expectedRequest set but no order to rebuild from (pass opts.order); nothing paid`
- `challenge does not match the request rebuilt from your own order; nothing paid`
- `paid-check budget reached (`
- `graph.unit must be USDC_micro | token_budget | tool_call_quota`
- `reserve and floor: integers >= 0`
- `scenarios: 1..32 paths`
- `each path: at most 100 integers`
- `nodes: 1..100 unique ids [A-Za-z0-9_-]`
- `roots and demands: non-empty objects`
- `roots and demands: disjoint`
- `roots/demands: known node ids with integer amounts`
- `edges: at most 9900`
- `edge: [from, to, capacity]`
- `edge " + JSON.stringify(it) + ": known distinct nodes, integer capacity, no duplicate`
- `op " + o.op + " keys: " + keys.join(",`
- `advance.now: integer`
- `op id: [A-Za-z0-9_-], 1..64`
- `reserve: amount >= 1, expiry >= 1`
- `raw signed transaction cannot be checked before signing; send through eth_sendTransaction or set unknown: 'allow'`
- `transaction not readable as a USDC outflow (unknown: block)`
- `unknown transaction allowed by policy`
- `reserve unreadable:`
- `no valid QEDFY receipt (fail-closed):`
- `LOOP_DETECTED:`
- `QEDFY BLOCK — payout would break the floor; no auto-splitting`
