# OrbitVault

**On-Chain Policy-Enforced AI Agent Treasury, Delegated Session Keys, and SHA-256 Hash-Locked x402 Delivery Escrow on Stellar Soroban**

Built for **Stellar Hacks: Full Orbit** (Dec 2026).

![OrbitVault 3D Orbital Treasury Mission Control & Live Soroban Policy Shield](docs/orbitvault-mission-control.png)

---

## Why OrbitVault Exists

Autonomous AI agents are beginning to pay for APIs, data feeds, and compute via **HTTP 402 (x402)** micropayments on Stellar. Two unsolved problems block real adoption:

1. **Treasury Drain Risk:** Giving an autonomous AI agent a raw Stellar secret key means a single prompt injection or runaway loop can drain the entire treasury.
2. **Delivery Counterparty Risk:** Paying an untrusted external service upfront gives the payer no cryptographic guarantee that the requested deliverable actually arrived.

**OrbitVault** solves both directly inside a **`#![no_std]` Rust/Soroban (`soroban-sdk 23.0.2`) smart contract**:

- **Delegated Agent Session Keys (On-Chain Guardrails):** The vault owner registers bounded agent session keys enforced atomically on-chain:
  - Per-transaction spend cap (`per_tx_cap` -> `Error::PerTxCapExceeded #10`)
  - Rolling ledger-window spend budget (`window_cap` / `window_ledgers` -> `Error::WindowBudgetExceeded #11`)
  - Strict recipient allowlist (`<= 32` verified providers -> `Error::RecipientNotAllowed #12`)
  - Ledger expiration (`expires_at_ledger` -> `Error::SessionExpired #9`), instant per-agent `revoke_session` kill-switch (`Error::SessionRevoked #8`), and global `set_frozen` circuit breaker (`Error::VaultFrozen #3`).
- **Trustless SHA-256 Hash-Locked x402 Delivery Escrow:** An agent locks payment into a bounded-deadline Soroban escrow (`create_escrow`, reserving `reserved_balance` so even the owner cannot withdraw locked funds). The provider settles trustlessly by submitting the matching deliverable preimage (`settle_escrow_by_preimage`), verified via `env.crypto().sha256(&preimage)` on-chain (`Error::InvalidPreimage #18` on tampered bytes), or anyone can trigger a post-deadline `refund_escrow` (even while frozen) to safely return locked capital to the vault.
- **3D WebGL Mission Control + Live HTTP 402 Paywall Gateway:** Real Express 5 x402 paywall enforcing single-use settlement receipts (`402 Payment Required` -> policy check -> `200 OK` + SHA-256 deliverable proof) paired with a 60fps Three.js WebGL orbital telemetry dashboard and Red Team attack simulator.

---

## Verified Live Stellar Testnet Deployment

All contract deployments and on-chain proofs were executed directly on **Stellar Testnet (`https://soroban-testnet.stellar.org`)** via [`scripts/deploy-testnet.mjs`](scripts/deploy-testnet.mjs) and recorded in [`deployments/testnet.json`](deployments/testnet.json):

- **Contract ID:** [`CAZH7AMCADTSOJXQOBJPBFK2COLWDWFVJE6I4BISAXZOWLRHZEN2PAJ6`](https://stellar.expert/explorer/testnet/contract/CAZH7AMCADTSOJXQOBJPBFK2COLWDWFVJE6I4BISAXZOWLRHZEN2PAJ6)
- **WASM SHA-256:** `7d6d1a7227acb1a547966b2c1d3a826d76cf0b43bc8d447339b78374bdc4cda8` (`36,396 bytes`, `wasm32v1-none` release)
- **Token (Native XLM SAC):** `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- **Final Verified On-Chain Vault State:** `38.0000000 XLM` (`380000000` stroops = `50 XLM deposit - 5 XLM pay_direct - 7 XLM settled escrow`), `reserved_balance = 0`, `payment_count = 1`, `escrow_count = 1`

### Confirmed On-Chain Transactions (9/9 Verified)

| Step | Operation | Ledger | Transaction Hash (Stellar Expert) |
|---|---|---:|---|
| 1 | `upload_wasm` | `6274754` | [`4eab496d...ad76c0f16`](https://stellar.expert/explorer/testnet/tx/4eab496d47e97891bfb2a4e92aa52ae2926ae6703e886a86de48241ad76c0f16) |
| 2 | `create_contract` | `6274755` | [`2fdf8d1b...03e32ae97a`](https://stellar.expert/explorer/testnet/tx/2fdf8d1b65d59cb21579ab36370358c6827eb96459960c1965535c03e32ae97a) |
| 3 | `initialize` (Owner + XLM SAC) | `6274756` | [`5cf10c50...06c3c674bc`](https://stellar.expert/explorer/testnet/tx/5cf10c50f1b33844f34175b39a982735972a6a7bfd660e50f8271406c3c674bc) |
| 4 | `deposit` (`50 XLM`) | `6274757` | [`4fd48cee...fc23569b478`](https://stellar.expert/explorer/testnet/tx/4fd48cee425285514636f731c76073b8ff709fb63db418cd004d3fc23569b478) |
| 5 | `register_session` (`10 XLM/tx`, `25 XLM/window`) | `6274758` | [`46437eef...aaf4e64f430`](https://stellar.expert/explorer/testnet/tx/46437eef1a30e11d3f65829dee96d75eaaf2d27c4c4acf402f956aaf4e64f430) |
| 6 | `pay_direct` (`5 XLM` x402 payment) | `6274759` | [`9edd67b2...b44665664b6`](https://stellar.expert/explorer/testnet/tx/9edd67b2583a125962114ba17deb39dcfb71000891682c9c7b0fcb44665664b6) |
| 7 | `create_escrow` (`7 XLM` SHA-256 hash-lock) | `6274760` | [`61a9f3bc...ca06c2c5a4d`](https://stellar.expert/explorer/testnet/tx/61a9f3bc8c203c413670ce9c4b4e3cb5af679506cdc5016900c53ca06c2c5a4d) |
| 8 | `settle_escrow_by_preimage` (on-chain SHA-256 verify) | `6274761` | [`b164c1ab...7dd3996af7c`](https://stellar.expert/explorer/testnet/tx/b164c1abb6bfe8fd683bfb4300491dc3be4acecf3476a8ad7dda97dd3996af7c) |
| 9 | `revoke_session` (instant kill-switch) | `6274762` | [`9843bfad...01d6c96dee4`](https://stellar.expert/explorer/testnet/tx/9843bfadac9393b8a4206d24f5803093832eaf93bf6c5fd836c8f01d6c96dee4) |

### Verified Live Soroban RPC On-Chain Policy Rejection Proofs (3/3 Blocked)

- **Runaway Drain Attempt (`50 XLM > 10 XLM per_tx_cap`):** Rejected on-chain by Soroban RPC simulation with `Error(Contract, #10)` (`PerTxCapExceeded`).
- **Rogue Unallowlisted Recipient Attempt:** Rejected on-chain with `Error(Contract, #12)` (`RecipientNotAllowed`).
- **Post-Revocation Spend Attempt:** Rejected on-chain with `Error(Contract, #8)` (`SessionRevoked`).

---

## How to Run Locally

### Prerequisites
- **Node.js `>= 20`** (`npm`)
- **Rust toolchain + `wasm32v1-none`** (only required to recompile or run Soroban contract tests; the JS gateway + 3D Mission Control UI run with Node.js alone)

### 1. Install Dependencies
```bash
npm install
```

### 2. Start Mission Control + x402 Gateway (1 Command)
```bash
npm run dev
```
- **3D WebGL Mission Control UI:** `http://localhost:5173`
- **x402 Paywall Gateway API:** `http://localhost:4020`

Alternatively, build once and serve both API and static UI from a single port (`http://localhost:4020`):
```bash
npm run build
npm --workspace packages/gateway run start
```

### 3. Run All Verification Suites (`88` Tests + Clippy + Production Build)
```bash
npm run verify:all
```
Individual commands:
- `npm run test:contract` — **46** Rust/Soroban unit & adversarial security tests (`cargo test --workspace`)
- `npm run clippy:contract` — `cargo clippy --workspace --all-targets -- -D warnings`
- `npm run build:contract` — Release `wasm32v1-none` WASM (`target/wasm32v1-none/release/orbit_vault.wasm`)
- `npm run test:gateway` — **23** Gateway, HTTP 402 single-use receipt, escrow, and attack tests
- `npm run test:web` — **19** Vitest BigInt formatting, API normalization, and React UI tests

### 4. Re-Deploy Fresh Contract & Run Live Stellar Testnet Proofs (`$0.00`)
```bash
npm run build:contract
npm run deploy:testnet
```
`scripts/deploy-testnet.mjs` generates ephemeral Testnet accounts, funds them via Stellar Friendbot, uploads and deploys `orbit_vault.wasm`, runs all 9 transactions and 3 policy-rejection simulations, asserts exact final on-chain vault balances, and writes public-only proof metadata to `deployments/testnet.json` (never writing secret keys to disk or stdout).

---

## Honest Scope Disclosure

- **What runs live on Stellar Testnet:** The complete Rust/Soroban `OrbitVault` smart contract (`CAZH7AMCADTSOJXQOBJPBFK2COLWDWFVJE6I4BISAXZOWLRHZEN2PAJ6`), native XLM SAC transfers, delegated session key policy enforcement, SHA-256 hash-locked escrow creation/preimage settlement, kill-switch revocation, and live RPC rejection simulations (`scripts/deploy-testnet.mjs`, verified in `deployments/testnet.json`).
- **What runs locally in the interactive dashboard sandbox:** Clicking buttons in the web UI (`Execute x402 Payment`, `Run SHA-256 Escrow`, `Red Team Simulator`, `Kill-Switch`) executes against `packages/gateway/src/policy-engine.js`, an exact BigInt mirror of all 20 Soroban contract errors and HTTP 402 single-use receipt checks, so judges can test every success, tamper, and attack scenario instantaneously without waiting 5 seconds per ledger or managing Testnet secret keys in a browser. The **Live Stellar Testnet On-Chain Verification Proof Card** displays the real deployed contract and links directly to all 9 live Stellar Expert transactions.

---

## Architecture

```text
orbitvault-stellar/
├── contracts/orbit-vault/      # #![no_std] Rust/Soroban smart contract (soroban-sdk 23.0.2, 46 tests)
├── packages/gateway/           # Express 5 HTTP 402 paywall + BigInt policy engine (23 tests)
├── apps/web/                   # React 19 + TypeScript + Three.js 60fps 3D Mission Control (19 tests)
├── scripts/
│   ├── deploy-testnet.mjs      # Live Stellar Testnet WASM deployer & 9-tx on-chain prover
│   └── dev.mjs                 # Cross-platform 1-command launcher (Gateway :4020 + Web :5173)
├── deployments/testnet.json    # Public-only verified Stellar Testnet Contract ID & TX proofs
└── docs/API_CONTRACT.md        # Shared Soroban contract error table & HTTP API contract
```

## License

MIT — see [`LICENSE`](LICENSE).
