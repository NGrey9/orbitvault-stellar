use soroban_sdk::{contractevent, Address, BytesN};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultInitialized {
    #[topic]
    pub owner: Address,
    #[topic]
    pub token: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultDeposited {
    #[topic]
    pub from: Address,
    pub amount: i128,
    pub new_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultWithdrawn {
    #[topic]
    pub owner: Address,
    pub amount: i128,
    pub new_balance: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultFreezeChanged {
    #[topic]
    pub owner: Address,
    pub frozen: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionRegistered {
    #[topic]
    pub agent: Address,
    pub per_tx_cap: i128,
    pub window_cap: i128,
    pub window_ledgers: u32,
    pub expires_at_ledger: u32,
    pub allowlist_len: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionRevoked {
    #[topic]
    pub agent: Address,
    pub revoked_at_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentSettled {
    #[topic]
    pub payment_id: u64,
    #[topic]
    pub agent: Address,
    #[topic]
    pub recipient: Address,
    pub amount: i128,
    pub memo_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowCreated {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub agent: Address,
    #[topic]
    pub provider: Address,
    pub amount: i128,
    pub task_hash: BytesN<32>,
    pub expected_proof_hash: BytesN<32>,
    pub deadline_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowSettled {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub provider: Address,
    pub amount: i128,
    pub by_preimage: bool,
    pub settled_at_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowRefunded {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub provider: Address,
    pub amount: i128,
    pub refunded_at_ledger: u32,
}
