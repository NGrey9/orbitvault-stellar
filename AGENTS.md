# AGENTS.md — OrbitVault Build, Test & Verification Guide

This file documents exact build, test, and verification commands for automated evaluation and contributors.

## Quick Verification Commands

1. **Install Node dependencies:**
   ```bash
   npm install
   ```
2. **Run Rust/Soroban contract tests (46 tests) and strict Clippy:**
   ```bash
   cargo test --workspace
   cargo clippy --workspace --all-targets -- -D warnings
   cargo fmt --all -- --check
   ```
3. **Build release Soroban WASM (`wasm32v1-none`):**
   ```bash
   cargo build --target wasm32v1-none --release -p orbit-vault
   ```
   Output artifact: `target/wasm32v1-none/release/orbit_vault.wasm`.
4. **Run Gateway (23 tests) and Web UI (19 tests) + production build:**
   ```bash
   npm run test:gateway
   npm run test:web
   npm run build
   ```
5. **Run all verification suites together:**
   ```bash
   npm run verify:all
   ```
6. **Start local interactive app (1 command):**
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173`
   - Gateway API: `http://localhost:4020` (`/api/health`, `/api/deployment`, `/api/vault/state`)
7. **Re-run live Stellar Testnet deployment & on-chain proofs (optional, requires internet access to `soroban-testnet.stellar.org` and `friendbot.stellar.org`):**
   ```bash
   npm run deploy:testnet
   ```

## Environment Variables

No environment variables or API keys are required to run tests or start the local dashboard (`npm run dev`). Optional overrides are listed in `.env.example` (`PORT`, `STELLAR_RPC_URL`, `STELLAR_NETWORK_PASSPHRASE`). Never commit `.env` or secret keys (`S...`).

## Live Stellar Testnet Proof Reference

See `deployments/testnet.json` for the live Testnet contract (`CAZH7AMCADTSOJXQOBJPBFK2COLWDWFVJE6I4BISAXZOWLRHZEN2PAJ6`), 9 confirmed Testnet transaction hashes, and 3 RPC simulation rejection proofs (`Error(Contract, #10)`, `#12`, `#8`).
