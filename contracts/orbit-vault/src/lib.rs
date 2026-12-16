#![no_std]

pub mod events;
pub mod storage;
pub mod types;

#[cfg(test)]
mod tests;

use soroban_sdk::{contract, contractimpl, token, Address, Bytes, BytesN, Env, Vec};

use crate::events::{
    EscrowCreated, EscrowRefunded, EscrowSettled, PaymentSettled, SessionRegistered,
    SessionRevoked, VaultDeposited, VaultFreezeChanged, VaultInitialized, VaultWithdrawn,
};
use crate::storage::{
    extend_instance_ttl, has_vault_state, load_escrow, load_session, load_vault_state, save_escrow,
    save_session, save_vault_state,
};
use crate::types::{
    AgentSession, Error, EscrowRecord, EscrowStatus, VaultState, MAX_ALLOWLIST_LEN,
    MAX_ESCROW_DURATION_LEDGERS,
};

#[contract]
pub struct OrbitVault;

#[contractimpl]
impl OrbitVault {
    /// Initializes the vault with its controlling `owner` and SEP-41 asset `token`.
    /// Can only be called once.
    pub fn initialize(env: Env, owner: Address, token: Address) -> Result<(), Error> {
        if has_vault_state(&env) {
            return Err(Error::AlreadyInitialized);
        }

        let self_addr = env.current_contract_address();
        if owner == self_addr || token == self_addr || owner == token {
            return Err(Error::InvalidPolicy);
        }

        owner.require_auth();

        let state = VaultState {
            owner: owner.clone(),
            token: token.clone(),
            balance: 0,
            reserved_balance: 0,
            frozen: false,
            payment_count: 0,
            escrow_count: 0,
        };

        save_vault_state(&env, &state);
        VaultInitialized { owner, token }.publish(&env);

        Ok(())
    }

    /// Deposits `amount` of the configured SEP-41 token from `from` into the vault.
    /// Returns the updated tracked vault balance.
    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<i128, Error> {
        let mut vault = load_vault_state(&env)?;
        let contract_addr = env.current_contract_address();
        if from == contract_addr {
            return Err(Error::Unauthorized);
        }
        from.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let new_balance = vault
            .balance
            .checked_add(amount)
            .ok_or(Error::MathOverflow)?;

        vault.balance = new_balance;
        save_vault_state(&env, &vault);

        let token_client = token::Client::new(&env, &vault.token);
        token_client.transfer(&from, contract_addr, &amount);

        VaultDeposited {
            from,
            amount,
            new_balance,
        }
        .publish(&env);

        Ok(new_balance)
    }

    /// Withdraws `amount` of unreserved vault funds to the vault `owner`.
    /// Locked escrow funds (`reserved_balance`) can never be withdrawn.
    /// Returns the updated tracked vault balance.
    pub fn withdraw(env: Env, amount: i128) -> Result<i128, Error> {
        let mut vault = load_vault_state(&env)?;
        vault.owner.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }

        let available = vault.available_balance()?;
        if available < amount {
            return Err(Error::InsufficientBalance);
        }

        let new_balance = vault
            .balance
            .checked_sub(amount)
            .ok_or(Error::MathOverflow)?;

        vault.balance = new_balance;
        save_vault_state(&env, &vault);

        let token_client = token::Client::new(&env, &vault.token);
        token_client.transfer(&env.current_contract_address(), &vault.owner, &amount);

        VaultWithdrawn {
            owner: vault.owner,
            amount,
            new_balance,
        }
        .publish(&env);

        Ok(new_balance)
    }

    /// Toggles the global emergency freeze switch on the vault.
    pub fn set_frozen(env: Env, frozen: bool) -> Result<(), Error> {
        let mut vault = load_vault_state(&env)?;
        vault.owner.require_auth();

        vault.frozen = frozen;
        save_vault_state(&env, &vault);

        VaultFreezeChanged {
            owner: vault.owner,
            frozen,
        }
        .publish(&env);

        Ok(())
    }

    /// Registers (or re-registers) a policy-bounded delegated session key for an AI `agent`.
    /// Resets the rolling window and counters for the session.
    pub fn register_session(
        env: Env,
        agent: Address,
        per_tx_cap: i128,
        window_cap: i128,
        window_ledgers: u32,
        expires_at_ledger: u32,
        allowed_recipients: Vec<Address>,
    ) -> Result<(), Error> {
        let vault = load_vault_state(&env)?;
        vault.owner.require_auth();

        let allowlist_len = allowed_recipients.len();
        if allowlist_len > MAX_ALLOWLIST_LEN {
            return Err(Error::AllowlistTooLarge);
        }

        let contract_addr = env.current_contract_address();
        let current_ledger = env.ledger().sequence();
        if agent == vault.owner
            || agent == contract_addr
            || allowlist_len == 0
            || per_tx_cap <= 0
            || window_cap < per_tx_cap
            || window_ledgers == 0
            || expires_at_ledger <= current_ledger
        {
            return Err(Error::InvalidPolicy);
        }

        for i in 0..allowlist_len {
            let Some(entry) = allowed_recipients.get(i) else {
                return Err(Error::InvalidPolicy);
            };
            if entry == contract_addr {
                return Err(Error::InvalidPolicy);
            }
            for j in (i + 1)..allowlist_len {
                let Some(other) = allowed_recipients.get(j) else {
                    return Err(Error::InvalidPolicy);
                };
                if entry == other {
                    return Err(Error::InvalidPolicy);
                }
            }
        }

        let session = AgentSession {
            agent: agent.clone(),
            per_tx_cap,
            window_cap,
            window_ledgers,
            window_start_ledger: current_ledger,
            window_spent: 0,
            expires_at_ledger,
            allowed_recipients,
            revoked: false,
            tx_count: 0,
            total_spent: 0,
        };

        save_session(&env, &session);
        extend_instance_ttl(&env);

        SessionRegistered {
            agent,
            per_tx_cap,
            window_cap,
            window_ledgers,
            expires_at_ledger,
            allowlist_len,
        }
        .publish(&env);

        Ok(())
    }

    /// Immediately revokes an existing delegated AI agent session.
    pub fn revoke_session(env: Env, agent: Address) -> Result<(), Error> {
        let vault = load_vault_state(&env)?;
        vault.owner.require_auth();

        let mut session = load_session(&env, &agent)?;
        session.revoked = true;

        save_session(&env, &session);
        extend_instance_ttl(&env);

        SessionRevoked {
            agent,
            revoked_at_ledger: env.ledger().sequence(),
        }
        .publish(&env);

        Ok(())
    }

    /// Executes an immediate policy-enforced direct SEP-41 payment from the vault to `recipient`.
    /// Returns the sequential `payment_id`.
    pub fn pay_direct(
        env: Env,
        agent: Address,
        recipient: Address,
        amount: i128,
        memo_hash: BytesN<32>,
    ) -> Result<u64, Error> {
        let mut vault = load_vault_state(&env)?;
        let session = evaluate_agent_policy(&env, &vault, &agent, &recipient, amount)?;

        let new_balance = vault
            .balance
            .checked_sub(amount)
            .ok_or(Error::MathOverflow)?;
        let payment_id = vault
            .payment_count
            .checked_add(1)
            .ok_or(Error::MathOverflow)?;

        vault.balance = new_balance;
        vault.payment_count = payment_id;

        save_session(&env, &session);
        save_vault_state(&env, &vault);

        let token_client = token::Client::new(&env, &vault.token);
        token_client.transfer(&env.current_contract_address(), &recipient, &amount);

        PaymentSettled {
            payment_id,
            agent,
            recipient,
            amount,
            memo_hash,
        }
        .publish(&env);

        Ok(payment_id)
    }

    /// Locks `amount` inside the vault in a SHA-256 hash-locked x402 delivery escrow for `provider`.
    /// Subject to the exact same agent session policy guardrails as `pay_direct`.
    /// Returns the sequential `escrow_id`.
    pub fn create_escrow(
        env: Env,
        agent: Address,
        provider: Address,
        amount: i128,
        task_hash: BytesN<32>,
        expected_proof_hash: BytesN<32>,
        deadline_ledger: u32,
    ) -> Result<u64, Error> {
        let mut vault = load_vault_state(&env)?;
        let session = evaluate_agent_policy(&env, &vault, &agent, &provider, amount)?;

        let current_ledger = env.ledger().sequence();
        if deadline_ledger <= current_ledger {
            return Err(Error::DeadlinePassed);
        }
        if deadline_ledger == u32::MAX
            || deadline_ledger.saturating_sub(current_ledger) > MAX_ESCROW_DURATION_LEDGERS
        {
            return Err(Error::InvalidPolicy);
        }

        let new_reserved = vault
            .reserved_balance
            .checked_add(amount)
            .ok_or(Error::MathOverflow)?;
        let escrow_id = vault
            .escrow_count
            .checked_add(1)
            .ok_or(Error::MathOverflow)?;

        let escrow = EscrowRecord {
            id: escrow_id,
            agent: agent.clone(),
            provider: provider.clone(),
            amount,
            task_hash: task_hash.clone(),
            expected_proof_hash: expected_proof_hash.clone(),
            created_at_ledger: current_ledger,
            deadline_ledger,
            settled_at_ledger: 0,
            status: EscrowStatus::Open,
        };

        vault.reserved_balance = new_reserved;
        vault.escrow_count = escrow_id;

        save_session(&env, &session);
        save_vault_state(&env, &vault);
        save_escrow(&env, &escrow);

        EscrowCreated {
            escrow_id,
            agent,
            provider,
            amount,
            task_hash,
            expected_proof_hash,
            deadline_ledger,
        }
        .publish(&env);

        Ok(escrow_id)
    }

    /// Trustlessly settles an open escrow when `provider` submits the exact SHA-256 `preimage`
    /// matching `expected_proof_hash` on or before `deadline_ledger`.
    pub fn settle_escrow_by_preimage(
        env: Env,
        provider: Address,
        escrow_id: u64,
        preimage: Bytes,
    ) -> Result<(), Error> {
        let mut vault = load_vault_state(&env)?;
        provider.require_auth();

        if vault.frozen {
            return Err(Error::VaultFrozen);
        }

        let mut escrow = load_escrow(&env, escrow_id)?;
        if escrow.provider != provider {
            return Err(Error::Unauthorized);
        }
        if escrow.status != EscrowStatus::Open {
            return Err(Error::EscrowNotOpen);
        }

        let current_ledger = env.ledger().sequence();
        if current_ledger > escrow.deadline_ledger {
            return Err(Error::DeadlinePassed);
        }

        let digest: BytesN<32> = env.crypto().sha256(&preimage).into();
        if digest != escrow.expected_proof_hash {
            return Err(Error::InvalidPreimage);
        }

        settle_open_escrow(&env, &mut vault, &mut escrow, current_ledger, true)
    }

    /// Allows the vault `owner` to manually release an open escrow to `provider`.
    pub fn release_escrow(env: Env, escrow_id: u64) -> Result<(), Error> {
        let mut vault = load_vault_state(&env)?;
        vault.owner.require_auth();

        if vault.frozen {
            return Err(Error::VaultFrozen);
        }

        let mut escrow = load_escrow(&env, escrow_id)?;
        if escrow.status != EscrowStatus::Open {
            return Err(Error::EscrowNotOpen);
        }

        let current_ledger = env.ledger().sequence();
        settle_open_escrow(&env, &mut vault, &mut escrow, current_ledger, false)
    }

    /// Permissionlessly refunds an expired open escrow (`current_ledger > deadline_ledger`),
    /// unlocking its reserved amount back into the vault's available balance.
    /// Intentionally permitted while frozen so stuck funds can always unlock safely.
    pub fn refund_escrow(env: Env, escrow_id: u64) -> Result<(), Error> {
        let mut vault = load_vault_state(&env)?;
        let mut escrow = load_escrow(&env, escrow_id)?;

        if escrow.status != EscrowStatus::Open {
            return Err(Error::EscrowNotOpen);
        }

        let current_ledger = env.ledger().sequence();
        if current_ledger <= escrow.deadline_ledger {
            return Err(Error::DeadlineNotReached);
        }

        let new_reserved = vault
            .reserved_balance
            .checked_sub(escrow.amount)
            .ok_or(Error::MathOverflow)?;

        vault.reserved_balance = new_reserved;
        escrow.status = EscrowStatus::Refunded;

        save_vault_state(&env, &vault);
        save_escrow(&env, &escrow);

        EscrowRefunded {
            escrow_id,
            provider: escrow.provider,
            amount: escrow.amount,
            refunded_at_ledger: current_ledger,
        }
        .publish(&env);

        Ok(())
    }

    /// Returns the current vault configuration and aggregate balances.
    pub fn get_vault_state(env: Env) -> Result<VaultState, Error> {
        load_vault_state(&env)
    }

    /// Returns the stored delegated session for `agent`.
    pub fn get_session(env: Env, agent: Address) -> Result<AgentSession, Error> {
        let _ = load_vault_state(&env)?;
        load_session(&env, &agent)
    }

    /// Returns the stored escrow record for `escrow_id`.
    pub fn get_escrow(env: Env, escrow_id: u64) -> Result<EscrowRecord, Error> {
        let _ = load_vault_state(&env)?;
        load_escrow(&env, escrow_id)
    }

    /// Returns the agent's effective spent amount in the current rolling ledger window.
    pub fn get_window_spend(env: Env, agent: Address) -> Result<i128, Error> {
        let _ = load_vault_state(&env)?;
        let session = load_session(&env, &agent)?;
        let current_ledger = env.ledger().sequence();
        Ok(effective_window_spend(&session, current_ledger).1)
    }
}

/// Computes the effective `(window_start_ledger, window_spent)` for `session` at `current_ledger`.
fn effective_window_spend(session: &AgentSession, current_ledger: u32) -> (u32, i128) {
    if current_ledger.saturating_sub(session.window_start_ledger) >= session.window_ledgers {
        (current_ledger, 0)
    } else {
        (session.window_start_ledger, session.window_spent)
    }
}

/// Shared rolling-window policy enforcement helper used by both `pay_direct` and `create_escrow`.
/// Validates all guardrails without mutating storage and returns the updated `AgentSession`.
fn evaluate_agent_policy(
    env: &Env,
    vault: &VaultState,
    agent: &Address,
    recipient: &Address,
    amount: i128,
) -> Result<AgentSession, Error> {
    if vault.frozen {
        return Err(Error::VaultFrozen);
    }

    agent.require_auth();

    let mut session = load_session(env, agent)?;
    if session.revoked {
        return Err(Error::SessionRevoked);
    }

    let current_ledger = env.ledger().sequence();
    if current_ledger >= session.expires_at_ledger {
        return Err(Error::SessionExpired);
    }

    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }
    if amount > session.per_tx_cap {
        return Err(Error::PerTxCapExceeded);
    }

    if recipient == &env.current_contract_address()
        || !session.allowed_recipients.contains(recipient)
    {
        return Err(Error::RecipientNotAllowed);
    }

    let (window_start_ledger, current_window_spent) =
        effective_window_spend(&session, current_ledger);
    let next_window_spent = current_window_spent
        .checked_add(amount)
        .ok_or(Error::MathOverflow)?;
    if next_window_spent > session.window_cap {
        return Err(Error::WindowBudgetExceeded);
    }

    let available = vault.available_balance()?;
    if available < amount {
        return Err(Error::InsufficientBalance);
    }

    let next_total_spent = session
        .total_spent
        .checked_add(amount)
        .ok_or(Error::MathOverflow)?;
    let next_tx_count = session.tx_count.checked_add(1).ok_or(Error::MathOverflow)?;

    session.window_start_ledger = window_start_ledger;
    session.window_spent = next_window_spent;
    session.total_spent = next_total_spent;
    session.tx_count = next_tx_count;

    Ok(session)
}

/// Atomically settles an open escrow, updating vault accounting, persisting state,
/// transferring SEP-41 tokens to `provider`, and publishing `EscrowSettled`.
fn settle_open_escrow(
    env: &Env,
    vault: &mut VaultState,
    escrow: &mut EscrowRecord,
    current_ledger: u32,
    by_preimage: bool,
) -> Result<(), Error> {
    let new_reserved = vault
        .reserved_balance
        .checked_sub(escrow.amount)
        .ok_or(Error::MathOverflow)?;
    let new_balance = vault
        .balance
        .checked_sub(escrow.amount)
        .ok_or(Error::MathOverflow)?;

    vault.reserved_balance = new_reserved;
    vault.balance = new_balance;
    escrow.status = EscrowStatus::Settled;
    escrow.settled_at_ledger = current_ledger;

    save_vault_state(env, vault);
    save_escrow(env, escrow);

    let token_client = token::Client::new(env, &vault.token);
    token_client.transfer(
        &env.current_contract_address(),
        &escrow.provider,
        &escrow.amount,
    );

    EscrowSettled {
        escrow_id: escrow.id,
        provider: escrow.provider.clone(),
        amount: escrow.amount,
        by_preimage,
        settled_at_ledger: current_ledger,
    }
    .publish(env);

    Ok(())
}
