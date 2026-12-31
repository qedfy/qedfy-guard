// @qedfy/guard/shield — reference modules from the QEDFY golden vault, shipped byte-for-byte (see shield/VAULT.sha256).
// ManagedWalletSigner (CDP / Privy / Turnkey / Crossmint keep the key; a raw key on the object is refused),
// strict x402 offer check before any signer call (payTo / asset / network / amount / resource; /v1/call only on
// https://api.qedfy.com), legacy x402 v1 maxValue >= 250000n hint, offline M4CALL01 codec, and a finalized-block
// RPC quorum (two independent operators must agree). Node >= 20 (node:crypto).
export * from './m4call01_codec.mjs';
export * from './branded_intent.mjs';
export * from './rpc_quorum.mjs';
