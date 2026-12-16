use soroban_sdk::{Address, Env};

use crate::types::{AgentSession, DataKey, Error, EscrowRecord, VaultState};

/// ~15 days in ledgers (assuming ~5s ledger close time).
pub const INSTANCE_TTL_THRESHOLD: u32 = 259_200;
/// ~30 days in ledgers.
pub const INSTANCE_TTL_BUMP: u32 = 518_400;

/// ~15 days in ledgers for persistent session and escrow records.
pub const PERSISTENT_TTL_THRESHOLD: u32 = 259_200;
/// ~30 days in ledgers for persistent session and escrow records.
pub const PERSISTENT_TTL_BUMP: u32 = 518_400;

/// Clamps `(threshold, bump)` dynamically against the network's `max_ttl()`.
fn clamped_ttl(env: &Env, threshold: u32, bump: u32) -> (u32, u32) {
    let max_ttl = env.storage().max_ttl();
    let extend_to = bump.min(max_ttl);
    let clamped_threshold = threshold.min(extend_to);
    (clamped_threshold, extend_to)
}

/// Extends the contract instance storage TTL.
pub fn extend_instance_ttl(env: &Env) {
    let (threshold, extend_to) = clamped_ttl(env, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);
    env.storage().instance().extend_ttl(threshold, extend_to);
}

/// Returns true if the vault has already been initialized.
pub fn has_vault_state(env: &Env) -> bool {
    env.storage().instance().has(&DataKey::VaultState)
}

/// Loads `VaultState` from instance storage or returns `Error::NotInitialized`.
pub fn load_vault_state(env: &Env) -> Result<VaultState, Error> {
    env.storage()
        .instance()
        .get(&DataKey::VaultState)
        .ok_or(Error::NotInitialized)
}

/// Saves `VaultState` to instance storage and extends instance TTL.
pub fn save_vault_state(env: &Env, state: &VaultState) {
    env.storage().instance().set(&DataKey::VaultState, state);
    extend_instance_ttl(env);
}

/// Loads an `AgentSession` from persistent storage or returns `Error::SessionNotFound`.
pub fn load_session(env: &Env, agent: &Address) -> Result<AgentSession, Error> {
    let key = DataKey::Session(agent.clone());
    env.storage()
        .persistent()
        .get(&key)
        .ok_or(Error::SessionNotFound)
}

/// Saves an `AgentSession` to persistent storage and extends its TTL.
pub fn save_session(env: &Env, session: &AgentSession) {
    let key = DataKey::Session(session.agent.clone());
    let (threshold, extend_to) = clamped_ttl(env, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_BUMP);
    env.storage().persistent().set(&key, session);
    env.storage()
        .persistent()
        .extend_ttl(&key, threshold, extend_to);
}

/// Loads an `EscrowRecord` from persistent storage or returns `Error::EscrowNotFound`.
pub fn load_escrow(env: &Env, escrow_id: u64) -> Result<EscrowRecord, Error> {
    let key = DataKey::Escrow(escrow_id);
    env.storage()
        .persistent()
        .get(&key)
        .ok_or(Error::EscrowNotFound)
}

/// Saves an `EscrowRecord` to persistent storage and extends its TTL.
pub fn save_escrow(env: &Env, escrow: &EscrowRecord) {
    let key = DataKey::Escrow(escrow.id);
    let (threshold, extend_to) = clamped_ttl(env, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_BUMP);
    env.storage().persistent().set(&key, escrow);
    env.storage()
        .persistent()
        .extend_ttl(&key, threshold, extend_to);
}
