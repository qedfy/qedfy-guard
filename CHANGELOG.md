# Changelog — qedfy-guard

All notable changes to this project. Versions follow [Semantic Versioning](https://semver.org/). Releases are published to npm (@qedfy/guard) and JSR from version tags by GitHub Actions with OIDC provenance.

## Unreleased

## 0.1.8 — 2027-01-01
- `qedfy-init-rules`: opt-in rule for AI coding editors (Cursor `.cursor/rules/qedfy-treasury.mdc`, Claude Code `CLAUDE.md`, `AGENTS.md`, Windsurf `.windsurfrules`): dry run by default, `--write` adds a marked block without touching your own text, `--remove` restores the files exactly; foreign files and symlinks are never touched; no network
- test: init-rules.test.mjs (9 tests)

## 0.1.7 — 2027-01-01
- Offer retry before signing: a transient answer to the unsigned 402 request (network error, 502/503/504 such as `{"charged":false,"retryable":true}`) is asked again up to `OFFER_ATTEMPTS = 3`, honouring Retry-After (capped at 5 s); after signing the behaviour is unchanged (same payment-signature, never re-signed)
- `@qedfy/guard/shield`: golden-vault reference modules shipped byte-for-byte — `ManagedWalletSigner` (no raw key), strict x402 offer check before any signer call (`/v1/call` only on https://api.qedfy.com), `legacyV1MaxValueHint` (maxValue >= 250000n), offline M4CALL01 codec, finalized-block RPC quorum
- Opt-in runtime preload `@qedfy/guard/preload` and `qedfy-run`: K07 call-URL rule and, with `QEDFY_GUARD=strict`, refusal of mutating JSON-RPC that the guard did not decide (no .pth, no postinstall)
- test: guard017.test.mjs (12 acceptance tests; 5 of them fail on 0.1.6 by design)
- test: property-based fuzz tests with fast-check (thousands of random and adversarial inputs per CI run; fail-closed invariants)
- ci: CodeQL (SAST), Dependabot, pin all actions by SHA, least-privilege token
- ci(scorecard): pin scorecard-action v2.5.0 by SHA (image moved to ghcr.io), allow manual run
- docs: FAQ, API reference and troubleshooting for agents and developers; star call-out in README
- chore: context7.json ownership file; DeepWiki and OpenSSF Scorecard badges; Scorecard workflow

## 0.1.6 — 2026-12-27
- Sign the fee authorization once; on 502/503/504 or network error re-send the same payment-signature (fallback to the direct enclave), never re-sign

## 0.1.5 — 2026-12-27
- First release through npm Trusted Publishing (OIDC, provenance)

## 0.1.4 — 2026-12-27
- Npm package with Trusted Publishing (OIDC) alongside JSR

## 0.1.3 — 2026-12-25
- Explicit return types, full JSDoc coverage, OIDC release

## 0.1.2 — 2026-12-24
- ResolveNode + transparent gateway->enclave fallback

## 0.1.1 — 2026-12-23
- JSR, AGENTS.md, explicit types

## 0.1.0 — 2026-12-23
- Initial release

Security fixes, if any, are listed under the release that contains them. Report vulnerabilities privately: https://github.com/qedfy/.github/blob/main/SECURITY.md
