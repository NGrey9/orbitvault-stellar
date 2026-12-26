# OrbitVault — Stellar Hacks: Full Orbit Submission Dossier

## Project Title
**OrbitVault — On-Chain Policy-Enforced AI Agent Treasury, Delegated Session Keys & SHA-256 x402 Delivery Escrow on Stellar Soroban**

## Tagline (One-Liner)
Zero-trust Soroban smart contract guardrails and SHA-256 hash-locked HTTP 402 (x402) delivery escrow for autonomous AI agents paying with XLM.

## Links
- **GitHub Repository:** https://github.com/NGrey9/orbitvault-stellar
- **Live Stellar Testnet Contract:** https://stellar.expert/explorer/testnet/contract/CAZH7AMCADTSOJXQOBJPBFK2COLWDWFVJE6I4BISAXZOWLRHZEN2PAJ6
- **WASM SHA-256:** `7d6d1a7227acb1a547966b2c1d3a826d76cf0b43bc8d447339b78374bdc4cda8` (`36,396 bytes`, `wasm32v1-none`)
- **Native XLM SAC Token:** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- **Verification Proof Manifest:** [`deployments/testnet.json`](deployments/testnet.json)

## The Problem
Autonomous AI agents are rapidly adopting **HTTP 402 (x402)** micropayments to purchase market data, audits, and compute on Stellar. Today, giving an AI agent autonomous payment capability creates two fatal risks:
1. **Unbounded Treasury Drain:** Handing an agent a raw Stellar secret key means a single prompt injection or loop drains the entire account.
2. **Delivery Counterparty Risk:** Paying an external API provider upfront gives the agent zero cryptographic guarantee that valid, untampered output was delivered.

## Our Solution on Stellar Soroban (`soroban-sdk 23.0.2`, `#![no_std]`)
1. **Delegated Agent Session Keys (Enforced Atomically On-Chain):**
   - Per-transaction spend cap (`Error::PerTxCapExceeded #10`)
   - Rolling ledger-window spend budget (`Error::WindowBudgetExceeded #11`)
   - Strict recipient allowlist (`<= 32` verified providers -> `Error::RecipientNotAllowed #12`)
   - Ledger expiry (`Error::SessionExpired #9`), instant per-agent `revoke_session` kill-switch (`Error::SessionRevoked #8`), and global `set_frozen` emergency circuit breaker (`Error::VaultFrozen #3`).
2. **Trustless SHA-256 Hash-Locked x402 Delivery Escrow:**
   - Agent locks payment into a bounded-deadline Soroban escrow (`create_escrow`, reserving `reserved_balance` so even the vault owner cannot withdraw locked escrow funds).
   - Provider settles atomically by revealing the matching deliverable preimage (`settle_escrow_by_preimage`), verified on-chain via `env.crypto().sha256(&preimage)` (`Error::InvalidPreimage #18` on tampered bytes).
   - Post-deadline permissionless `refund_escrow` works even if the vault is globally frozen.
3. **Express 5 x402 Paywall Gateway + 3D WebGL Mission Control:**
   - Real HTTP `402 Payment Required` paywall with single-use receipt enforcement (`402` -> Soroban policy check -> `200 OK` + SHA-256 deliverable proof).
   - 60fps Three.js orbital vault visualizer + adversarial Red Team Policy Guardrail Simulator.

## Live Stellar Testnet Proofs (9/9 Confirmed + 3/3 On-Chain Policy Rejections)
All transactions executed live on `https://soroban-testnet.stellar.org` (ledgers `6274754–6274762`, verified active on Testnet at ledger `6444609+`):
- `upload_wasm`: `4eab496d47e97891bfb2a4e92aa52ae2926ae6703e886a86de48241ad76c0f16`
- `create_contract`: `2fdf8d1b65d59cb21579ab36370358c6827eb96459960c1965535c03e32ae97a`
- `initialize`: `5cf10c50f1b33844f34175b39a982735972a6a7bfd660e50f8271406c3c674bc`
- `deposit` (`50 XLM`): `4fd48cee425285514636f731c76073b8ff709fb63db418cd004d3fc23569b478`
- `register_session` (`10 XLM/tx`, `25 XLM/window`): `46437eef1a30e11d3f65829dee96d75eaaf2d27c4c4acf402f956aaf4e64f430`
- `pay_direct` (`5 XLM`): `9edd67b2583a125962114ba17deb39dcfb71000891682c9c7b0fcb44665664b6`
- `create_escrow` (`7 XLM` SHA-256 hash-lock): `61a9f3bc8c203c413670ce9c4b4e3cb5af679506cdc5016900c53ca06c2c5a4d`
- `settle_escrow_by_preimage` (on-chain SHA-256 verify): `b164c1abb6bfe8fd683bfb4300491dc3be4acecf3476a8ad7dda97dd3996af7c`
- `revoke_session` (kill-switch): `9843bfadac9393b8a4206d24f5803093832eaf93bf6c5fd836c8f01d6c96dee4`
- **3/3 Live Soroban RPC Rejections:** `Error(Contract, #10)` (`PerTxCapExceeded`), `Error(Contract, #12)` (`RecipientNotAllowed`), `Error(Contract, #8)` (`SessionRevoked`).

## Automated Verification (`88/88` Tests + Strict Clippy + Zero Console Errors)
```bash
npm install
npm run verify:all   # 46 Rust/Soroban tests + clippy -D warnings + 23 Gateway tests + 19 Web Vitest + Vite build
npm run dev          # Gateway :4020 + 3D Mission Control :5173
```

## Honest Scope Disclosure
- Live Stellar Testnet runs the real `OrbitVault` Rust/Soroban contract, native XLM SAC transfers, SHA-256 escrow preimage verification, and live RPC rejection proofs (`scripts/deploy-testnet.mjs` -> `deployments/testnet.json`).
- Interactive browser sandbox buttons execute against `packages/gateway/src/policy-engine.js` (exact BigInt stroop mirror of all 20 Soroban contract error codes + HTTP 402 single-use receipt checks) for instant judge exploration without requiring browser secret keys.
