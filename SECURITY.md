# Security Policy & Cryptographic Verification

## Non-Custodial & Fail-Closed Architecture
QEDFY packages (`@qedfy/verify`, `@qedfy/guard`, `qedfy-agentkit`) operate strictly non-custodially:
- Treasury private keys remain strictly within the caller's environment.
- Pre-execution checks fail closed (`DO_NOT_EXECUTE` / `BLOCK`) on network, signature, chain, or schema mismatch.
- `@qedfy/verify` maintains **zero runtime dependencies** and verifies 332-byte `M4CALL01` receipts offline via standard WebCrypto Ed25519.

## Live Enclave & Settlement Anchors
- **Base Mainnet Chain ID:** `8453`
- **QEDFY Safe (x402 Settlement):** `0x06ff39b10ac09d48f391aadec277b6e093676826`
- **Active Intel TDX Enclave Ed25519 Public Key:** `ad284d1b606fcef165989ade94f4ad4c62bcb0f303b9d1dec7b42fe2ec10a660`
- **Build Provenance:** Official JSR releases are built on isolated GitHub Actions runners via OIDC and logged in Sigstore Rekor.

## Offline Verification of Mainnet Test Vectors
Run the deterministic test suite offline (no network calls required): `npm test`

## Reporting a Vulnerability
Please report security issues privately via **GitHub Private Vulnerability Reporting** on the repository's `Security` tab (`Report a vulnerability`) or to `security@qedfy.com`. Do not open public issues for undisclosed vulnerabilities.
