# OrbitVault Shared API & Contract Specification

## 1. Soroban Smart Contract (`contracts/orbit-vault`, `soroban-sdk 23.0.2`)

### Typed Errors (`#[contracterror]`, `u32` starting at `1`)
1. `AlreadyInitialized = 1`
2. `NotInitialized = 2`
3. `VaultFrozen = 3`
4. `InvalidAmount = 4`
5. `InvalidPolicy = 5`
6. `AllowlistTooLarge = 6`
7. `SessionNotFound = 7`
8. `SessionRevoked = 8`
9. `SessionExpired = 9`
10. `PerTxCapExceeded = 10`
11. `WindowBudgetExceeded = 11`
12. `RecipientNotAllowed = 12`
13. `InsufficientBalance = 13`
14. `EscrowNotFound = 14`
15. `EscrowNotOpen = 15`
16. `DeadlinePassed = 16`
17. `DeadlineNotReached = 17`
18. `InvalidPreimage = 18`
19. `Unauthorized = 19`
20. `MathOverflow = 20`

### Public Contract Entry Points
- `initialize(env, owner: Address, token: Address) -> Result<(), Error>`
- `deposit(env, from: Address, amount: i128) -> Result<i128, Error>`
- `withdraw(env, amount: i128) -> Result<i128, Error>` (owner auth; cannot withdraw reserved escrow funds!)
- `set_frozen(env, frozen: bool) -> Result<(), Error>` (owner auth)
- `register_session(env, agent: Address, per_tx_cap: i128, window_cap: i128, window_ledgers: u32, expires_at_ledger: u32, allowed_recipients: Vec<Address>) -> Result<(), Error>` (owner auth; `per_tx_cap > 0`, `window_cap >= per_tx_cap`, `window_ledgers > 0`, `expires_at_ledger > current_ledger`, `1 <= allowed_recipients.len() <= 32`)
- `revoke_session(env, agent: Address) -> Result<(), Error>` (owner auth)
- `pay_direct(env, agent: Address, recipient: Address, amount: i128, memo_hash: BytesN<32>) -> Result<u64, Error>` (agent auth; enforces `!frozen`, active & unexpired session, `0 < amount <= per_tx_cap`, rolling-window spend `<= window_cap`, recipient in allowlist, `available_balance >= amount`; transfers SAC token directly to `recipient`, increments `payment_count`, emits `PaymentSettled`)
- `create_escrow(env, agent: Address, provider: Address, amount: i128, task_hash: BytesN<32>, expected_proof_hash: BytesN<32>, deadline_ledger: u32) -> Result<u64, Error>` (agent auth; enforces ALL policy guardrails + `deadline_ledger > current_ledger`, reserves `amount` in `reserved_balance`, stores `Escrow` with status `Open`, emits `EscrowCreated`)
- `settle_escrow_by_preimage(env, provider: Address, escrow_id: u64, preimage: Bytes) -> Result<(), Error>` (provider auth; requires `Open`, `current_ledger <= deadline_ledger`, `env.crypto().sha256(&preimage) == expected_proof_hash`; decrements `reserved_balance`, transfers SAC token to `provider`, sets status `Settled`, emits `EscrowSettled`)
- `release_escrow(env, escrow_id: u64) -> Result<(), Error>` (owner auth manual approval release while `Open`; decrements `reserved_balance`, transfers SAC token to `provider`, sets status `Settled`, emits `EscrowSettled`)
- `refund_escrow(env, escrow_id: u64) -> Result<(), Error>` (requires `Open` and `current_ledger > deadline_ledger` — permissionless post-deadline expiry refund OR owner/agent auth before/after? Strictly permissionless after `deadline_ledger` OR provider voluntary cancel; decrements `reserved_balance`, unlocks funds back to vault available balance, sets status `Refunded`, emits `EscrowRefunded`)
- Views: `get_vault_state(env) -> Result<VaultState, Error>`, `get_session(env, agent: Address) -> Result<AgentSession, Error>`, `get_escrow(env, escrow_id: u64) -> Result<EscrowRecord, Error>`, `get_window_spend(env, agent: Address) -> Result<i128, Error>`

## 2. Gateway HTTP API (`packages/gateway`, default port `4020`)
- `GET /api/health` -> `{ ok: true, mode: "testnet" | "local", contractId: string | null, network: "Stellar Testnet", timestamp }`
- `GET /api/deployment` -> contents of `deployments/testnet.json` (real deployed Testnet Contract ID, owner/agent/provider public keys, verified TX hashes + Stellar Expert URLs, policy specs, or `null` if not yet deployed)
- `GET /api/vault/state` -> `{ vault: { contractId, network, tokenSymbol, balanceStroops, reservedStroops, availableStroops, frozen, paymentCount, escrowCount }, sessions: AgentSessionView[], escrows: EscrowView[], events: TelemetryEvent[], services: ServiceCatalogItem[] }`
- `POST /api/services/:serviceId` (Real HTTP 402 Paywall — `risk-oracle`, `contract-audit`, `market-brief`):
  - Without `X-OrbitVault-Receipt`: returns HTTP `402 Payment Required` with `{ error: "PAYMENT_REQUIRED", x402: { scheme: "soroban-orbitvault", network: "stellar-testnet", contractId, asset: "XLM", recipient, priceStroops, priceDisplay, serviceId } }`
  - With valid `X-OrbitVault-Receipt` (JSON `{ txHash, agentId, amountStroops, proofHash }`): verifies settlement and returns HTTP `200` with deterministic service output + SHA-256 deliverable hash!
- `POST /api/demo/pay` `{ agentId, serviceId }` -> executes full HTTP 402 challenge -> OrbitVault policy check -> payment settlement -> 200 service unlock -> returns updated state + telemetry event!
- `POST /api/demo/escrow` `{ agentId, serviceId, tamperPreimage?: boolean }` -> creates SHA-256 hash-locked escrow -> tests preimage verification (either settles atomically on matching SHA-256 preimage OR rejects tampered preimage with `Error::InvalidPreimage` and refunds cleanly!)
- `POST /api/demo/attack` `{ agentId, attackType: "runaway_cap" | "window_exhaust" | "rogue_recipient" | "frozen_vault" }` -> runs real adversarial attack attempt against OrbitVault policy engine -> returns `{ blocked: true, errorCode, errorName, reason, state, event }`!
- `POST /api/demo/kill-switch` `{ action: "revoke" | "restore" | "freeze" | "unfreeze", agentId? }` -> toggles session kill-switch or global vault freeze!
- `POST /api/demo/reset` -> resets local interactive sandbox state cleanly (preserving live `deployments/testnet.json` proof records!).
