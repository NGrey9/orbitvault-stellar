use soroban_sdk::{contracterror, contracttype, Address, BytesN, Vec};

/// Maximum number of allowlisted recipient addresses permitted on a single agent session.
pub const MAX_ALLOWLIST_LEN: u32 = 32;

/// Maximum duration in ledgers (~30 days at ~5s/ledger) allowed for any escrow deadline.
pub const MAX_ESCROW_DURATION_LEDGERS: u32 = 518_400;

/// Typed Soroban contract errors for OrbitVault (`1..=20`).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    VaultFrozen = 3,
    InvalidAmount = 4,
    InvalidPolicy = 5,
    AllowlistTooLarge = 6,
    SessionNotFound = 7,
    SessionRevoked = 8,
    SessionExpired = 9,
    PerTxCapExceeded = 10,
    WindowBudgetExceeded = 11,
    RecipientNotAllowed = 12,
    InsufficientBalance = 13,
    EscrowNotFound = 14,
    EscrowNotOpen = 15,
    DeadlinePassed = 16,
    DeadlineNotReached = 17,
    InvalidPreimage = 18,
    Unauthorized = 19,
    MathOverflow = 20,
}

/// Core vault accounting and configuration stored in contract instance storage.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultState {
    pub owner: Address,
    pub token: Address,
    pub balance: i128,
    pub reserved_balance: i128,
    pub frozen: bool,
    pub payment_count: u64,
    pub escrow_count: u64,
}

impl VaultState {
    /// Returns the unreserved balance available for agent spending, escrows, or owner withdrawal.
    pub fn available_balance(&self) -> Result<i128, Error> {
        self.balance
            .checked_sub(self.reserved_balance)
            .ok_or(Error::MathOverflow)
    }
}

/// Policy-enforced delegated AI agent session stored in persistent storage.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentSession {
    pub agent: Address,
    pub per_tx_cap: i128,
    pub window_cap: i128,
    pub window_ledgers: u32,
    pub window_start_ledger: u32,
    pub window_spent: i128,
    pub expires_at_ledger: u32,
    pub allowed_recipients: Vec<Address>,
    pub revoked: bool,
    pub tx_count: u64,
    pub total_spent: i128,
}

/// Lifecycle status of a SHA-256 hash-locked delivery escrow.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum EscrowStatus {
    Open,
    Settled,
    Refunded,
}

/// On-chain record for a SHA-256 hash-locked x402 delivery escrow.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowRecord {
    pub id: u64,
    pub agent: Address,
    pub provider: Address,
    pub amount: i128,
    pub task_hash: BytesN<32>,
    pub expected_proof_hash: BytesN<32>,
    pub created_at_ledger: u32,
    pub deadline_ledger: u32,
    pub settled_at_ledger: u32,
    pub status: EscrowStatus,
}

/// Storage key namespace for OrbitVault instance and persistent ledger entries.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    VaultState,
    Session(Address),
    Escrow(u64),
}
