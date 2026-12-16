#![cfg(test)]

use soroban_sdk::{
    testutils::{Address as _, EnvTestConfig, Events, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    vec, Address, Bytes, BytesN, Env, Vec,
};

use crate::types::{Error, EscrowStatus, MAX_ALLOWLIST_LEN, MAX_ESCROW_DURATION_LEDGERS};
use crate::{OrbitVault, OrbitVaultClient};

struct TestCtx {
    env: Env,
    vault_id: Address,
    token_id: Address,
    owner: Address,
    agent: Address,
    agent_b: Address,
    provider: Address,
    provider_b: Address,
    rogue: Address,
}

impl TestCtx {
    fn new() -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.sequence_number = 100;
        });

        let token_admin = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(token_admin);
        let token_id = sac.address();
        let vault_id = env.register(OrbitVault, ());

        let owner = Address::generate(&env);
        let agent = Address::generate(&env);
        let agent_b = Address::generate(&env);
        let provider = Address::generate(&env);
        let provider_b = Address::generate(&env);
        let rogue = Address::generate(&env);

        Self {
            env,
            vault_id,
            token_id,
            owner,
            agent,
            agent_b,
            provider,
            provider_b,
            rogue,
        }
    }

    fn client(&self) -> OrbitVaultClient<'_> {
        OrbitVaultClient::new(&self.env, &self.vault_id)
    }

    fn token(&self) -> TokenClient<'_> {
        TokenClient::new(&self.env, &self.token_id)
    }

    fn token_admin(&self) -> StellarAssetClient<'_> {
        StellarAssetClient::new(&self.env, &self.token_id)
    }

    fn set_ledger(&self, seq: u32) {
        self.env.ledger().with_mut(|li| {
            li.sequence_number = seq;
        });
    }

    fn init_and_fund(&self, initial_deposit: i128) {
        self.client().initialize(&self.owner, &self.token_id);
        if initial_deposit > 0 {
            self.token_admin().mint(&self.owner, &initial_deposit);
            self.client().deposit(&self.owner, &initial_deposit);
        }
    }

    fn register_default_session(&self) {
        let allowlist = vec![&self.env, self.provider.clone(), self.provider_b.clone()];
        self.client()
            .register_session(&self.agent, &100, &250, &20, &500, &allowlist);
    }

    fn hash_bytes(&self, data: &[u8]) -> BytesN<32> {
        let bytes = Bytes::from_slice(&self.env, data);
        self.env.crypto().sha256(&bytes).into()
    }

    fn assert_invariants(&self) {
        let state = self.client().get_vault_state();
        let onchain_balance = self.token().balance(&self.vault_id);
        assert_eq!(onchain_balance, state.balance);
        assert!(state.reserved_balance >= 0);
        assert!(state.balance >= state.reserved_balance);
        assert_eq!(
            state.available_balance().unwrap(),
            state.balance - state.reserved_balance
        );
    }

    fn vault_event_count(&self) -> usize {
        self.env
            .events()
            .all()
            .iter()
            .filter(|(contract, _, _)| contract == &self.vault_id)
            .count()
    }
}

#[test]
fn test_initialize_and_get_vault_state() {
    let ctx = TestCtx::new();
    ctx.client().initialize(&ctx.owner, &ctx.token_id);
    assert_eq!(ctx.env.events().all().len(), 1);

    let state = ctx.client().get_vault_state();
    assert_eq!(state.owner, ctx.owner);
    assert_eq!(state.token, ctx.token_id);
    assert_eq!(state.balance, 0);
    assert_eq!(state.reserved_balance, 0);
    assert!(!state.frozen);
    assert_eq!(state.payment_count, 0);
    assert_eq!(state.escrow_count, 0);
    ctx.assert_invariants();
}

#[test]
fn test_uninitialized_views_and_mutations_fail() {
    let ctx = TestCtx::new();
    let allowlist = vec![&ctx.env, ctx.provider.clone()];
    let h = ctx.hash_bytes(b"memo");

    assert_eq!(
        ctx.client().try_get_vault_state(),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_get_session(&ctx.agent),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_get_escrow(&1),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_get_window_spend(&ctx.agent),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_deposit(&ctx.owner, &100),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_withdraw(&100),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_set_frozen(&true),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &100, &200, &10, &500, &allowlist),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_revoke_session(&ctx.agent),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &50, &h),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &50, &h, &h, &200),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_settle_escrow_by_preimage(
            &ctx.provider,
            &1,
            &Bytes::from_slice(&ctx.env, b"secret")
        ),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_release_escrow(&1),
        Err(Ok(Error::NotInitialized))
    );
    assert_eq!(
        ctx.client().try_refund_escrow(&1),
        Err(Ok(Error::NotInitialized))
    );
}

#[test]
fn test_double_initialize_rejected() {
    let ctx = TestCtx::new();
    ctx.client().initialize(&ctx.owner, &ctx.token_id);

    assert_eq!(
        ctx.client().try_initialize(&ctx.owner, &ctx.token_id),
        Err(Ok(Error::AlreadyInitialized))
    );
}

#[test]
fn test_deposit_and_withdraw_lifecycle() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(0);
    ctx.token_admin().mint(&ctx.owner, &1_000);

    let bal1 = ctx.client().deposit(&ctx.owner, &600);
    assert_eq!(bal1, 600);
    assert_eq!(ctx.token().balance(&ctx.owner), 400);
    ctx.assert_invariants();

    let bal2 = ctx.client().deposit(&ctx.owner, &400);
    assert_eq!(bal2, 1_000);
    assert_eq!(ctx.token().balance(&ctx.owner), 0);
    ctx.assert_invariants();

    let bal3 = ctx.client().withdraw(&350);
    assert_eq!(bal3, 650);
    assert_eq!(ctx.token().balance(&ctx.owner), 350);
    ctx.assert_invariants();

    let bal4 = ctx.client().withdraw(&650);
    assert_eq!(bal4, 0);
    assert_eq!(ctx.token().balance(&ctx.owner), 1_000);
    ctx.assert_invariants();
}

#[test]
fn test_deposit_and_withdraw_non_positive_amounts_rejected() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);

    assert_eq!(
        ctx.client().try_deposit(&ctx.owner, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        ctx.client().try_deposit(&ctx.owner, &-10),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(ctx.client().try_withdraw(&0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(
        ctx.client().try_withdraw(&-1),
        Err(Ok(Error::InvalidAmount))
    );
    ctx.assert_invariants();
}

#[test]
fn test_withdraw_exceeding_balance_rejected() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);

    assert_eq!(
        ctx.client().try_withdraw(&501),
        Err(Ok(Error::InsufficientBalance))
    );
    ctx.assert_invariants();
}

#[test]
fn test_withdraw_cannot_steal_reserved_escrow_funds() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.register_default_session();

    let task = ctx.hash_bytes(b"audit-task");
    let proof = ctx.hash_bytes(b"audit-report-v1");
    ctx.client()
        .create_escrow(&ctx.agent, &ctx.provider, &100, &task, &proof, &200);

    // Available is 400; attempting to withdraw 401 must fail.
    assert_eq!(
        ctx.client().try_withdraw(&401),
        Err(Ok(Error::InsufficientBalance))
    );

    // Exact available amount (400) succeeds; 100 remains safely reserved.
    let new_bal = ctx.client().withdraw(&400);
    assert_eq!(new_bal, 100);

    // Any further withdrawal must fail while escrow is open.
    assert_eq!(
        ctx.client().try_withdraw(&1),
        Err(Ok(Error::InsufficientBalance))
    );
    ctx.assert_invariants();
}

#[test]
fn test_withdraw_allowed_when_vault_frozen() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.client().set_frozen(&true);

    let state = ctx.client().get_vault_state();
    assert!(state.frozen);

    // Owner emergency escape hatch for unreserved funds still works while frozen.
    let remaining = ctx.client().withdraw(&200);
    assert_eq!(remaining, 300);
    assert_eq!(ctx.token().balance(&ctx.owner), 200);
    ctx.assert_invariants();
}

#[test]
fn test_direct_unsolicited_token_donation_does_not_corrupt_invariants() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.register_default_session();

    // Unsolicited direct transfer straight to contract address bypassing deposit().
    let donor = Address::generate(&ctx.env);
    ctx.token_admin().mint(&donor, &999);
    ctx.token().transfer(&donor, &ctx.vault_id, &999);

    // Tracked vault.balance stays strictly 500; owner cannot withdraw untracked donation.
    let state = ctx.client().get_vault_state();
    assert_eq!(state.balance, 500);
    assert_eq!(ctx.token().balance(&ctx.vault_id), 1_499);
    assert_eq!(
        ctx.client().try_withdraw(&501),
        Err(Ok(Error::InsufficientBalance))
    );

    let task = ctx.hash_bytes(b"t");
    let proof = ctx.hash_bytes(b"p");
    ctx.client()
        .create_escrow(&ctx.agent, &ctx.provider, &100, &task, &proof, &200);
    assert_eq!(ctx.client().get_vault_state().reserved_balance, 100);
    assert_eq!(
        ctx.client().try_withdraw(&401),
        Err(Ok(Error::InsufficientBalance))
    );
}

#[test]
fn test_register_session_success_and_getters() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session();

    let session = ctx.client().get_session(&ctx.agent);
    assert_eq!(session.agent, ctx.agent);
    assert_eq!(session.per_tx_cap, 100);
    assert_eq!(session.window_cap, 250);
    assert_eq!(session.window_ledgers, 20);
    assert_eq!(session.window_start_ledger, 100);
    assert_eq!(session.window_spent, 0);
    assert_eq!(session.expires_at_ledger, 500);
    assert_eq!(session.allowed_recipients.len(), 2);
    assert!(!session.revoked);
    assert_eq!(session.tx_count, 0);
    assert_eq!(session.total_spent, 0);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 0);
}

#[test]
fn test_register_session_invalid_policy_rejected() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);

    let valid_allowlist = vec![&ctx.env, ctx.provider.clone()];
    let empty_allowlist: Vec<Address> = Vec::new(&ctx.env);

    // Empty allowlist
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &100, &200, &20, &500, &empty_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    // Non-positive per_tx_cap
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &0, &200, &20, &500, &valid_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &-5, &200, &20, &500, &valid_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    // window_cap < per_tx_cap
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &100, &99, &20, &500, &valid_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    // window_ledgers == 0
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &100, &200, &0, &500, &valid_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    // expires_at_ledger <= current_ledger (100)
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &100, &200, &20, &100, &valid_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &100, &200, &20, &50, &valid_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
}

#[test]
fn test_register_session_allowlist_boundary_32_allowed_33_rejected() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);

    let mut list_32: Vec<Address> = Vec::new(&ctx.env);
    for _ in 0..MAX_ALLOWLIST_LEN {
        list_32.push_back(Address::generate(&ctx.env));
    }
    ctx.client()
        .register_session(&ctx.agent, &50, &100, &10, &500, &list_32);
    assert_eq!(
        ctx.client()
            .get_session(&ctx.agent)
            .allowed_recipients
            .len(),
        32
    );

    let mut list_33 = list_32.clone();
    list_33.push_back(Address::generate(&ctx.env));
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &50, &100, &10, &500, &list_33),
        Err(Ok(Error::AllowlistTooLarge))
    );
}

#[test]
fn test_revoke_session_and_reregister_restores_session() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);

    // Revoking unknown session fails
    assert_eq!(
        ctx.client().try_revoke_session(&ctx.agent),
        Err(Ok(Error::SessionNotFound))
    );

    ctx.register_default_session();
    let memo = ctx.hash_bytes(b"first-pay");
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &50, &memo);

    // Revoke session
    ctx.client().revoke_session(&ctx.agent);
    assert!(ctx.client().get_session(&ctx.agent).revoked);
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &10, &memo),
        Err(Ok(Error::SessionRevoked))
    );

    // Re-registering restores session and resets counters & window
    ctx.set_ledger(150);
    let allowlist = vec![&ctx.env, ctx.provider.clone()];
    ctx.client()
        .register_session(&ctx.agent, &75, &150, &30, &600, &allowlist);

    let restored = ctx.client().get_session(&ctx.agent);
    assert!(!restored.revoked);
    assert_eq!(restored.per_tx_cap, 75);
    assert_eq!(restored.window_cap, 150);
    assert_eq!(restored.window_start_ledger, 150);
    assert_eq!(restored.window_spent, 0);
    assert_eq!(restored.tx_count, 0);
    assert_eq!(restored.total_spent, 0);

    let pay_id = ctx
        .client()
        .pay_direct(&ctx.agent, &ctx.provider, &75, &memo);
    assert_eq!(pay_id, 2);
    ctx.assert_invariants();
}

#[test]
fn test_get_session_and_window_spend_missing_session() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(100);

    assert_eq!(
        ctx.client().try_get_session(&ctx.agent),
        Err(Ok(Error::SessionNotFound))
    );
    assert_eq!(
        ctx.client().try_get_window_spend(&ctx.agent),
        Err(Ok(Error::SessionNotFound))
    );
}

#[test]
fn test_pay_direct_success_updates_balances_and_counters() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session();

    let memo1 = ctx.hash_bytes(b"risk-oracle-call-1");
    let memo2 = ctx.hash_bytes(b"market-brief-call-2");

    let id1 = ctx
        .client()
        .pay_direct(&ctx.agent, &ctx.provider, &80, &memo1);
    let id2 = ctx
        .client()
        .pay_direct(&ctx.agent, &ctx.provider_b, &100, &memo2);

    assert_eq!(id1, 1);
    assert_eq!(id2, 2);
    assert_eq!(ctx.token().balance(&ctx.provider), 80);
    assert_eq!(ctx.token().balance(&ctx.provider_b), 100);

    let vault = ctx.client().get_vault_state();
    assert_eq!(vault.balance, 820);
    assert_eq!(vault.reserved_balance, 0);
    assert_eq!(vault.payment_count, 2);

    let session = ctx.client().get_session(&ctx.agent);
    assert_eq!(session.tx_count, 2);
    assert_eq!(session.total_spent, 180);
    assert_eq!(session.window_spent, 180);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 180);
    ctx.assert_invariants();
}

#[test]
fn test_pay_direct_rejected_when_vault_frozen_and_works_after_unfreeze() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session();
    let memo = ctx.hash_bytes(b"call");

    ctx.client().set_frozen(&true);
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &50, &memo),
        Err(Ok(Error::VaultFrozen))
    );

    ctx.client().set_frozen(&false);
    let id = ctx
        .client()
        .pay_direct(&ctx.agent, &ctx.provider, &50, &memo);
    assert_eq!(id, 1);
    ctx.assert_invariants();
}

#[test]
fn test_pay_direct_rejected_when_session_not_found() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    let memo = ctx.hash_bytes(b"call");

    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &50, &memo),
        Err(Ok(Error::SessionNotFound))
    );
}

#[test]
fn test_pay_direct_rejected_at_and_after_expiry_ledger() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session(); // expires_at_ledger = 500
    let memo = ctx.hash_bytes(b"call");

    // Active at ledger 499
    ctx.set_ledger(499);
    let id = ctx
        .client()
        .pay_direct(&ctx.agent, &ctx.provider, &50, &memo);
    assert_eq!(id, 1);

    // Expired at exact ledger 500
    ctx.set_ledger(500);
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &50, &memo),
        Err(Ok(Error::SessionExpired))
    );

    // Expired after 500
    ctx.set_ledger(550);
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &50, &memo),
        Err(Ok(Error::SessionExpired))
    );
    ctx.assert_invariants();
}

#[test]
fn test_pay_direct_non_positive_amount_rejected() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session();
    let memo = ctx.hash_bytes(b"call");

    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &0, &memo),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &-25, &memo),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn test_pay_direct_per_tx_cap_exceeded() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session(); // per_tx_cap = 100
    let memo = ctx.hash_bytes(b"call");

    // Exact cap succeeds
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);

    // Cap + 1 fails
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &101, &memo),
        Err(Ok(Error::PerTxCapExceeded))
    );
    ctx.assert_invariants();
}

#[test]
fn test_pay_direct_recipient_not_allowed() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session();
    let memo = ctx.hash_bytes(b"drain-attempt");

    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.rogue, &50, &memo),
        Err(Ok(Error::RecipientNotAllowed))
    );
    assert_eq!(ctx.token().balance(&ctx.rogue), 0);
    ctx.assert_invariants();
}

#[test]
fn test_pay_direct_window_budget_exceeded_and_rolling_reset() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session(); // start=100, window=20, per_tx=100, window_cap=250
    let memo = ctx.hash_bytes(b"burst");

    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &50, &memo);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 250);

    // Still inside window at ledger 119 (119 - 100 = 19 < 20)
    ctx.set_ledger(119);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 250);
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &1, &memo),
        Err(Ok(Error::WindowBudgetExceeded))
    );

    // At ledger 120 (120 - 100 = 20 >= 20), window resets cleanly
    ctx.set_ledger(120);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 0);

    let pay_id = ctx
        .client()
        .pay_direct(&ctx.agent, &ctx.provider, &90, &memo);
    assert_eq!(pay_id, 4);

    let session = ctx.client().get_session(&ctx.agent);
    assert_eq!(session.window_start_ledger, 120);
    assert_eq!(session.window_spent, 90);
    assert_eq!(session.total_spent, 340);
    assert_eq!(session.tx_count, 4);
    ctx.assert_invariants();
}

#[test]
fn test_pay_direct_insufficient_available_balance() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(120);
    ctx.register_default_session();
    let memo = ctx.hash_bytes(b"pay");

    // Lock 80 in escrow so available is 40
    let task = ctx.hash_bytes(b"t");
    let proof = ctx.hash_bytes(b"p");
    ctx.client()
        .create_escrow(&ctx.agent, &ctx.provider, &80, &task, &proof, &200);

    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &41, &memo),
        Err(Ok(Error::InsufficientBalance))
    );

    // Exact available 40 succeeds
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &40, &memo);
    assert_eq!(ctx.client().get_vault_state().balance, 80);
    assert_eq!(ctx.client().get_vault_state().reserved_balance, 80);
    ctx.assert_invariants();
}

#[test]
fn test_create_escrow_enforces_all_policy_guardrails() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(180);
    ctx.register_default_session(); // per_tx=100, window=250, expires=500

    let task = ctx.hash_bytes(b"task");
    let proof = ctx.hash_bytes(b"proof");

    // Frozen vault
    ctx.client().set_frozen(&true);
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &50, &task, &proof, &200),
        Err(Ok(Error::VaultFrozen))
    );
    ctx.client().set_frozen(&false);

    // Non-positive amount
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &0, &task, &proof, &200),
        Err(Ok(Error::InvalidAmount))
    );

    // Per-tx cap exceeded
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &101, &task, &proof, &200),
        Err(Ok(Error::PerTxCapExceeded))
    );

    // Disallowed provider
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.rogue, &50, &task, &proof, &200),
        Err(Ok(Error::RecipientNotAllowed))
    );

    // Deadline <= current_ledger (100)
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &50, &task, &proof, &100),
        Err(Ok(Error::DeadlinePassed))
    );
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &50, &task, &proof, &99),
        Err(Ok(Error::DeadlinePassed))
    );
    // Verify failed create_escrow did not mutate session spend or escrow count
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 0);
    assert_eq!(ctx.client().get_vault_state().escrow_count, 0);

    // Insufficient available balance after reserving 100 (80 left)
    ctx.client()
        .create_escrow(&ctx.agent, &ctx.provider, &100, &task, &proof, &200);
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &81, &task, &proof, &200),
        Err(Ok(Error::InsufficientBalance))
    );

    // Fund more, then trigger window budget exceeded (100 + 100 + 51 > 250)
    ctx.token_admin().mint(&ctx.owner, &500);
    ctx.client().deposit(&ctx.owner, &500);
    ctx.client()
        .create_escrow(&ctx.agent, &ctx.provider, &100, &task, &proof, &200);
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &51, &task, &proof, &200),
        Err(Ok(Error::WindowBudgetExceeded))
    );

    // Revoked session
    ctx.client().revoke_session(&ctx.agent);
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &10, &task, &proof, &200),
        Err(Ok(Error::SessionRevoked))
    );

    ctx.assert_invariants();
}

#[test]
fn test_escrow_sha256_preimage_full_lifecycle() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session();

    let deliverable = Bytes::from_slice(&ctx.env, b"orbitvault-x402-audit-result-2026");
    let tampered = Bytes::from_slice(&ctx.env, b"orbitvault-x402-audit-result-TAMPERED");
    let expected_proof_hash: BytesN<32> = ctx.env.crypto().sha256(&deliverable).into();
    let task_hash = ctx.hash_bytes(b"contract-audit-job-42");

    let escrow_id = ctx.client().create_escrow(
        &ctx.agent,
        &ctx.provider,
        &100,
        &task_hash,
        &expected_proof_hash,
        &150,
    );
    assert_eq!(escrow_id, 1);

    let record = ctx.client().get_escrow(&escrow_id);
    assert_eq!(record.id, 1);
    assert_eq!(record.agent, ctx.agent);
    assert_eq!(record.provider, ctx.provider);
    assert_eq!(record.amount, 100);
    assert_eq!(record.task_hash, task_hash);
    assert_eq!(record.expected_proof_hash, expected_proof_hash);
    assert_eq!(record.created_at_ledger, 100);
    assert_eq!(record.deadline_ledger, 150);
    assert_eq!(record.settled_at_ledger, 0);
    assert_eq!(record.status, EscrowStatus::Open);

    // Wrong preimage rejected
    assert_eq!(
        ctx.client()
            .try_settle_escrow_by_preimage(&ctx.provider, &escrow_id, &tampered),
        Err(Ok(Error::InvalidPreimage))
    );

    // Wrong provider rejected even with valid preimage
    assert_eq!(
        ctx.client()
            .try_settle_escrow_by_preimage(&ctx.provider_b, &escrow_id, &deliverable),
        Err(Ok(Error::Unauthorized))
    );

    // Valid preimage at exact deadline_ledger (150) settles atomically!
    ctx.set_ledger(150);
    ctx.client()
        .settle_escrow_by_preimage(&ctx.provider, &escrow_id, &deliverable);

    let settled = ctx.client().get_escrow(&escrow_id);
    assert_eq!(settled.status, EscrowStatus::Settled);
    assert_eq!(settled.settled_at_ledger, 150);
    assert_eq!(ctx.token().balance(&ctx.provider), 100);

    let vault = ctx.client().get_vault_state();
    assert_eq!(vault.balance, 900);
    assert_eq!(vault.reserved_balance, 0);

    // Double settle rejected
    assert_eq!(
        ctx.client()
            .try_settle_escrow_by_preimage(&ctx.provider, &escrow_id, &deliverable),
        Err(Ok(Error::EscrowNotOpen))
    );

    // Refund after settlement rejected even past deadline
    ctx.set_ledger(200);
    assert_eq!(
        ctx.client().try_refund_escrow(&escrow_id),
        Err(Ok(Error::EscrowNotOpen))
    );

    ctx.assert_invariants();
}

#[test]
fn test_escrow_settle_by_preimage_blocked_after_deadline() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.register_default_session();

    let preimage = Bytes::from_slice(&ctx.env, b"deliverable");
    let proof_hash: BytesN<32> = ctx.env.crypto().sha256(&preimage).into();
    let task_hash = ctx.hash_bytes(b"task");

    let escrow_id = ctx.client().create_escrow(
        &ctx.agent,
        &ctx.provider,
        &75,
        &task_hash,
        &proof_hash,
        &140,
    );

    ctx.set_ledger(141);
    assert_eq!(
        ctx.client()
            .try_settle_escrow_by_preimage(&ctx.provider, &escrow_id, &preimage),
        Err(Ok(Error::DeadlinePassed))
    );
    ctx.assert_invariants();
}

#[test]
fn test_escrow_settle_by_preimage_blocked_when_frozen() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.register_default_session();

    let preimage = Bytes::from_slice(&ctx.env, b"deliverable");
    let proof_hash: BytesN<32> = ctx.env.crypto().sha256(&preimage).into();
    let task_hash = ctx.hash_bytes(b"task");

    let escrow_id = ctx.client().create_escrow(
        &ctx.agent,
        &ctx.provider,
        &75,
        &task_hash,
        &proof_hash,
        &200,
    );

    ctx.client().set_frozen(&true);
    assert_eq!(
        ctx.client()
            .try_settle_escrow_by_preimage(&ctx.provider, &escrow_id, &preimage),
        Err(Ok(Error::VaultFrozen))
    );

    ctx.client().set_frozen(&false);
    ctx.client()
        .settle_escrow_by_preimage(&ctx.provider, &escrow_id, &preimage);
    assert_eq!(ctx.token().balance(&ctx.provider), 75);
    ctx.assert_invariants();
}

#[test]
fn test_escrow_manual_release_by_owner() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.register_default_session();

    let task_hash = ctx.hash_bytes(b"manual-review-task");
    let proof_hash = ctx.hash_bytes(b"offchain-proof");

    let escrow_id = ctx.client().create_escrow(
        &ctx.agent,
        &ctx.provider,
        &90,
        &task_hash,
        &proof_hash,
        &200,
    );

    // Blocked while frozen
    ctx.client().set_frozen(&true);
    assert_eq!(
        ctx.client().try_release_escrow(&escrow_id),
        Err(Ok(Error::VaultFrozen))
    );
    ctx.client().set_frozen(&false);

    ctx.set_ledger(125);
    ctx.client().release_escrow(&escrow_id);

    let settled = ctx.client().get_escrow(&escrow_id);
    assert_eq!(settled.status, EscrowStatus::Settled);
    assert_eq!(settled.settled_at_ledger, 125);
    assert_eq!(ctx.token().balance(&ctx.provider), 90);
    assert_eq!(ctx.client().get_vault_state().balance, 410);
    assert_eq!(ctx.client().get_vault_state().reserved_balance, 0);

    // Double release fails
    assert_eq!(
        ctx.client().try_release_escrow(&escrow_id),
        Err(Ok(Error::EscrowNotOpen))
    );
    ctx.assert_invariants();
}

#[test]
fn test_escrow_refund_before_and_after_deadline() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.register_default_session();

    let preimage = Bytes::from_slice(&ctx.env, b"secret");
    let proof_hash: BytesN<32> = ctx.env.crypto().sha256(&preimage).into();
    let task_hash = ctx.hash_bytes(b"task");

    let escrow_id = ctx.client().create_escrow(
        &ctx.agent,
        &ctx.provider,
        &100,
        &task_hash,
        &proof_hash,
        &150,
    );

    // Blocked before deadline
    ctx.set_ledger(149);
    assert_eq!(
        ctx.client().try_refund_escrow(&escrow_id),
        Err(Ok(Error::DeadlineNotReached))
    );

    // Blocked at exact deadline (provider still has inclusive window at deadline)
    ctx.set_ledger(150);
    assert_eq!(
        ctx.client().try_refund_escrow(&escrow_id),
        Err(Ok(Error::DeadlineNotReached))
    );

    // Succeeds permissionlessly at deadline + 1
    ctx.set_ledger(151);
    ctx.client().refund_escrow(&escrow_id);

    let refunded = ctx.client().get_escrow(&escrow_id);
    assert_eq!(refunded.status, EscrowStatus::Refunded);
    assert_eq!(refunded.settled_at_ledger, 0);

    let vault = ctx.client().get_vault_state();
    assert_eq!(vault.balance, 500);
    assert_eq!(vault.reserved_balance, 0);
    assert_eq!(ctx.token().balance(&ctx.provider), 0);

    // Double refund, release, and settle all rejected
    assert_eq!(
        ctx.client().try_refund_escrow(&escrow_id),
        Err(Ok(Error::EscrowNotOpen))
    );
    assert_eq!(
        ctx.client().try_release_escrow(&escrow_id),
        Err(Ok(Error::EscrowNotOpen))
    );
    assert_eq!(
        ctx.client()
            .try_settle_escrow_by_preimage(&ctx.provider, &escrow_id, &preimage),
        Err(Ok(Error::EscrowNotOpen))
    );

    ctx.assert_invariants();
}

#[test]
fn test_escrow_refund_works_while_vault_frozen() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(300);
    ctx.register_default_session();

    let task_hash = ctx.hash_bytes(b"frozen-refund-task");
    let proof_hash = ctx.hash_bytes(b"proof");

    let escrow_id = ctx.client().create_escrow(
        &ctx.agent,
        &ctx.provider,
        &100,
        &task_hash,
        &proof_hash,
        &150,
    );

    ctx.client().set_frozen(&true);
    ctx.set_ledger(151);

    // Refund succeeds even when vault is frozen
    ctx.client().refund_escrow(&escrow_id);
    assert_eq!(ctx.client().get_vault_state().reserved_balance, 0);

    // Owner can now withdraw the full 300 safely
    let remaining = ctx.client().withdraw(&300);
    assert_eq!(remaining, 0);
    assert_eq!(ctx.token().balance(&ctx.owner), 300);
    ctx.assert_invariants();
}

#[test]
fn test_escrow_not_found_errors() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);

    assert_eq!(
        ctx.client().try_get_escrow(&999),
        Err(Ok(Error::EscrowNotFound))
    );
    assert_eq!(
        ctx.client().try_settle_escrow_by_preimage(
            &ctx.provider,
            &999,
            &Bytes::from_slice(&ctx.env, b"x")
        ),
        Err(Ok(Error::EscrowNotFound))
    );
    assert_eq!(
        ctx.client().try_release_escrow(&999),
        Err(Ok(Error::EscrowNotFound))
    );
    assert_eq!(
        ctx.client().try_refund_escrow(&999),
        Err(Ok(Error::EscrowNotFound))
    );
}

#[test]
fn test_shared_window_budget_between_pay_direct_and_create_escrow() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session(); // per_tx=100, window_cap=250, window_ledgers=20

    let memo = ctx.hash_bytes(b"direct");
    let task = ctx.hash_bytes(b"escrow");
    let proof = ctx.hash_bytes(b"proof");

    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);
    ctx.client()
        .create_escrow(&ctx.agent, &ctx.provider, &100, &task, &proof, &200);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 200);

    // Remaining window budget is 50; neither pay_direct nor create_escrow may spend 51
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &51, &memo),
        Err(Ok(Error::WindowBudgetExceeded))
    );
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &51, &task, &proof, &200),
        Err(Ok(Error::WindowBudgetExceeded))
    );

    // Spending exact remaining 50 succeeds
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider_b, &50, &memo);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 250);
    ctx.assert_invariants();
}

#[test]
fn test_multi_agent_multi_escrow_exact_balance_invariants() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(2_000);

    // Agent A: allowlist [provider, provider_b], per_tx 150, window 400 / 15 ledgers
    ctx.client().register_session(
        &ctx.agent,
        &150,
        &400,
        &15,
        &1_000,
        &vec![&ctx.env, ctx.provider.clone(), ctx.provider_b.clone()],
    );
    // Agent B: allowlist [provider_b], per_tx 200, window 500 / 30 ledgers
    ctx.client().register_session(
        &ctx.agent_b,
        &200,
        &500,
        &30,
        &1_000,
        &vec![&ctx.env, ctx.provider_b.clone()],
    );

    // Agent B cannot pay provider (only provider_b is allowlisted)
    let memo = ctx.hash_bytes(b"m");
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent_b, &ctx.provider, &50, &memo),
        Err(Ok(Error::RecipientNotAllowed))
    );

    // Step 1: Agent A direct pay 120 to provider
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &120, &memo);
    ctx.assert_invariants();

    // Step 2: Agent A opens escrow #1 (150 to provider, deadline 130)
    let preimage1 = Bytes::from_slice(&ctx.env, b"proof-1");
    let proof1: BytesN<32> = ctx.env.crypto().sha256(&preimage1).into();
    let e1 = ctx
        .client()
        .create_escrow(&ctx.agent, &ctx.provider, &150, &memo, &proof1, &130);
    ctx.assert_invariants();

    // Step 3: Agent B opens escrow #2 (200 to provider_b, deadline 120)
    let proof2 = ctx.hash_bytes(b"proof-2");
    let e2 = ctx
        .client()
        .create_escrow(&ctx.agent_b, &ctx.provider_b, &200, &memo, &proof2, &120);
    ctx.assert_invariants();

    // Step 4: Agent B opens escrow #3 (180 to provider_b, deadline 160)
    let proof3 = ctx.hash_bytes(b"proof-3");
    let e3 = ctx
        .client()
        .create_escrow(&ctx.agent_b, &ctx.provider_b, &180, &memo, &proof3, &160);
    ctx.assert_invariants();

    // Vault state check: balance 1880, reserved 530 (150+200+180), available 1350
    let s = ctx.client().get_vault_state();
    assert_eq!(s.balance, 1_880);
    assert_eq!(s.reserved_balance, 530);
    assert_eq!(s.available_balance().unwrap(), 1_350);

    // Step 5: Settle e1 by preimage at ledger 125
    ctx.set_ledger(125);
    ctx.client()
        .settle_escrow_by_preimage(&ctx.provider, &e1, &preimage1);
    ctx.assert_invariants();

    // Step 6: Refund expired e2 (deadline 120 < 125)
    ctx.client().refund_escrow(&e2);
    ctx.assert_invariants();

    // Step 7: Owner manually releases e3
    ctx.client().release_escrow(&e3);
    ctx.assert_invariants();

    // Final accounting check:
    // Initial 2000 - 120 (direct) - 150 (e1 settled) - 180 (e3 released) = 1550
    // e2 (200) refunded -> reserved == 0
    let final_state = ctx.client().get_vault_state();
    assert_eq!(final_state.balance, 1_550);
    assert_eq!(final_state.reserved_balance, 0);
    assert_eq!(final_state.payment_count, 1);
    assert_eq!(final_state.escrow_count, 3);
    assert_eq!(ctx.token().balance(&ctx.provider), 270);
    assert_eq!(ctx.token().balance(&ctx.provider_b), 180);
    assert_eq!(ctx.token().balance(&ctx.vault_id), 1_550);

    // Owner withdraws entire remaining 1550
    let zero_bal = ctx.client().withdraw(&1_550);
    assert_eq!(zero_bal, 0);
    assert_eq!(ctx.token().balance(&ctx.owner), 1_550);
    ctx.assert_invariants();
}

#[test]
fn test_explicit_auth_verification_on_key_entrypoints() {
    let ctx = TestCtx::new();
    let preimage = Bytes::from_slice(&ctx.env, b"verified-output");
    let proof_hash: BytesN<32> = ctx.env.crypto().sha256(&preimage).into();
    let memo = ctx.hash_bytes(b"memo");

    // 1. initialize requires owner auth
    ctx.client().initialize(&ctx.owner, &ctx.token_id);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.owner);

    // 2. deposit requires depositor auth
    ctx.token_admin().mint(&ctx.owner, &500);
    ctx.client().deposit(&ctx.owner, &500);
    assert_eq!(ctx.env.auths()[0].0, ctx.owner);

    // 3. register_session requires owner auth
    let allowlist = vec![&ctx.env, ctx.provider.clone()];
    ctx.client()
        .register_session(&ctx.agent, &100, &300, &20, &500, &allowlist);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.owner);

    // 4. pay_direct requires agent auth
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &40, &memo);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.agent);

    // 5. create_escrow requires agent auth
    let e1 = ctx
        .client()
        .create_escrow(&ctx.agent, &ctx.provider, &50, &memo, &proof_hash, &150);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.agent);

    // 6. settle_escrow_by_preimage requires provider auth
    ctx.client()
        .settle_escrow_by_preimage(&ctx.provider, &e1, &preimage);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.provider);

    // 7. release_escrow requires owner auth
    let e2 = ctx
        .client()
        .create_escrow(&ctx.agent, &ctx.provider, &50, &memo, &proof_hash, &150);
    ctx.client().release_escrow(&e2);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.owner);

    // 8. refund_escrow is permissionless after deadline (0 auths required!)
    let e3 = ctx
        .client()
        .create_escrow(&ctx.agent, &ctx.provider, &50, &memo, &proof_hash, &150);
    ctx.set_ledger(151);
    ctx.client().refund_escrow(&e3);
    assert!(ctx.env.auths().is_empty());

    // 9. withdraw requires owner auth
    ctx.client().withdraw(&100);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.owner);

    // 10. revoke_session requires owner auth
    ctx.client().revoke_session(&ctx.agent);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.owner);

    // 11. set_frozen requires owner auth
    ctx.client().set_frozen(&true);
    assert_eq!(ctx.env.auths().len(), 1);
    assert_eq!(ctx.env.auths()[0].0, ctx.owner);
}

#[test]
fn test_math_overflow_protection() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(0);

    // Mint i128::MAX to owner and deposit i128::MAX -> succeeds
    ctx.token_admin().mint(&ctx.owner, &i128::MAX);
    let bal = ctx.client().deposit(&ctx.owner, &i128::MAX);
    assert_eq!(bal, i128::MAX);

    // Depositing 1 more overflows i128 cleanly -> Error::MathOverflow (no panic!)
    let other = Address::generate(&ctx.env);
    ctx.token_admin().mint(&other, &1);
    assert_eq!(
        ctx.client().try_deposit(&other, &1),
        Err(Ok(Error::MathOverflow))
    );

    // Window spend addition overflow -> Error::MathOverflow (no panic!)
    let allowlist = vec![&ctx.env, ctx.provider.clone()];
    ctx.client()
        .register_session(&ctx.agent, &i128::MAX, &i128::MAX, &20, &500, &allowlist);
    let memo = ctx.hash_bytes(b"max-spend");
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &10, &memo);
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &i128::MAX, &memo),
        Err(Ok(Error::MathOverflow))
    );
}

#[test]
fn test_expired_session_blocks_create_escrow() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.register_default_session(); // expires_at_ledger = 500
    let task = ctx.hash_bytes(b"task");
    let proof = ctx.hash_bytes(b"proof");

    ctx.set_ledger(500);
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &50, &task, &proof, &600),
        Err(Ok(Error::SessionExpired))
    );
}

#[test]
fn test_third_party_deposit_succeeds_and_updates_vault_balance() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(100);

    let sponsor = Address::generate(&ctx.env);
    ctx.token_admin().mint(&sponsor, &250);
    let new_balance = ctx.client().deposit(&sponsor, &250);

    assert_eq!(new_balance, 350);
    assert_eq!(ctx.token().balance(&sponsor), 0);
    assert_eq!(ctx.client().get_vault_state().balance, 350);
    ctx.assert_invariants();
}

#[test]
fn test_rolling_window_advances_across_multiple_windows() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(2_000);
    ctx.register_default_session(); // start=100, window=20, cap=250, expires=500
    let memo = ctx.hash_bytes(b"recurring");

    // Window 1 (100..120): spend 200
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 200);

    // Window 2 starts when first tx happens at ledger 125 (125 - 100 >= 20)
    ctx.set_ledger(125);
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);
    let s2 = ctx.client().get_session(&ctx.agent);
    assert_eq!(s2.window_start_ledger, 125);
    assert_eq!(s2.window_spent, 100);

    // At ledger 144 (144 - 125 = 19 < 20), still in window 2!
    ctx.set_ledger(144);
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 200);
    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.provider, &51, &memo),
        Err(Ok(Error::WindowBudgetExceeded))
    );

    // At ledger 145 (145 - 125 = 20 >= 20), window 3 opens
    ctx.set_ledger(145);
    assert_eq!(ctx.client().get_window_spend(&ctx.agent), 0);
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &100, &memo);
    assert_eq!(ctx.client().get_session(&ctx.agent).total_spent, 500);
    assert_eq!(ctx.client().get_session(&ctx.agent).tx_count, 5);
    ctx.assert_invariants();
}

#[test]
fn test_error_discriminants_match_api_contract() {
    assert_eq!(Error::AlreadyInitialized as u32, 1);
    assert_eq!(Error::NotInitialized as u32, 2);
    assert_eq!(Error::VaultFrozen as u32, 3);
    assert_eq!(Error::InvalidAmount as u32, 4);
    assert_eq!(Error::InvalidPolicy as u32, 5);
    assert_eq!(Error::AllowlistTooLarge as u32, 6);
    assert_eq!(Error::SessionNotFound as u32, 7);
    assert_eq!(Error::SessionRevoked as u32, 8);
    assert_eq!(Error::SessionExpired as u32, 9);
    assert_eq!(Error::PerTxCapExceeded as u32, 10);
    assert_eq!(Error::WindowBudgetExceeded as u32, 11);
    assert_eq!(Error::RecipientNotAllowed as u32, 12);
    assert_eq!(Error::InsufficientBalance as u32, 13);
    assert_eq!(Error::EscrowNotFound as u32, 14);
    assert_eq!(Error::EscrowNotOpen as u32, 15);
    assert_eq!(Error::DeadlinePassed as u32, 16);
    assert_eq!(Error::DeadlineNotReached as u32, 17);
    assert_eq!(Error::InvalidPreimage as u32, 18);
    assert_eq!(Error::Unauthorized as u32, 19);
    assert_eq!(Error::MathOverflow as u32, 20);
}

#[test]
fn test_all_lifecycle_events_emitted() {
    let ctx = TestCtx::new();
    let preimage = Bytes::from_slice(&ctx.env, b"deliverable-payload");
    let proof_hash: BytesN<32> = ctx.env.crypto().sha256(&preimage).into();
    let memo = ctx.hash_bytes(b"memo");

    // 1. VaultInitialized
    ctx.client().initialize(&ctx.owner, &ctx.token_id);
    assert_eq!(ctx.vault_event_count(), 1);

    // 2. VaultDeposited
    ctx.token_admin().mint(&ctx.owner, &1_000);
    ctx.client().deposit(&ctx.owner, &1_000);
    assert_eq!(ctx.vault_event_count(), 1);

    // 3. VaultWithdrawn
    ctx.client().withdraw(&100);
    assert_eq!(ctx.vault_event_count(), 1);

    // 4. VaultFreezeChanged
    ctx.client().set_frozen(&true);
    assert_eq!(ctx.vault_event_count(), 1);
    ctx.client().set_frozen(&false);

    // 5. SessionRegistered
    let allowlist = vec![&ctx.env, ctx.provider.clone()];
    ctx.client()
        .register_session(&ctx.agent, &100, &400, &20, &500, &allowlist);
    assert_eq!(ctx.vault_event_count(), 1);

    // 6. PaymentSettled
    ctx.client()
        .pay_direct(&ctx.agent, &ctx.provider, &50, &memo);
    assert_eq!(ctx.vault_event_count(), 1);

    // 7. EscrowCreated
    let e1 = ctx
        .client()
        .create_escrow(&ctx.agent, &ctx.provider, &60, &memo, &proof_hash, &150);
    assert_eq!(ctx.vault_event_count(), 1);

    // 8. EscrowSettled (by preimage)
    ctx.client()
        .settle_escrow_by_preimage(&ctx.provider, &e1, &preimage);
    assert_eq!(ctx.vault_event_count(), 1);

    // 9. EscrowSettled (by manual release)
    let e2 = ctx
        .client()
        .create_escrow(&ctx.agent, &ctx.provider, &60, &memo, &proof_hash, &150);
    ctx.client().release_escrow(&e2);
    assert_eq!(ctx.vault_event_count(), 1);

    // 10. EscrowRefunded
    let e3 = ctx
        .client()
        .create_escrow(&ctx.agent, &ctx.provider, &60, &memo, &proof_hash, &150);
    ctx.set_ledger(151);
    ctx.client().refund_escrow(&e3);
    assert_eq!(ctx.vault_event_count(), 1);

    // 11. SessionRevoked
    ctx.client().revoke_session(&ctx.agent);
    assert_eq!(ctx.vault_event_count(), 1);
}

#[test]
fn test_initialize_rejects_self_and_identical_addresses() {
    let ctx = TestCtx::new();

    // owner == contract self
    assert_eq!(
        ctx.client().try_initialize(&ctx.vault_id, &ctx.token_id),
        Err(Ok(Error::InvalidPolicy))
    );
    // token == contract self
    assert_eq!(
        ctx.client().try_initialize(&ctx.owner, &ctx.vault_id),
        Err(Ok(Error::InvalidPolicy))
    );
    // owner == token
    assert_eq!(
        ctx.client().try_initialize(&ctx.owner, &ctx.owner),
        Err(Ok(Error::InvalidPolicy))
    );

    // Vault remains uninitialized and can still be initialized cleanly with valid addresses
    ctx.client().initialize(&ctx.owner, &ctx.token_id);
    assert_eq!(ctx.client().get_vault_state().owner, ctx.owner);
}

#[test]
fn test_self_deposit_rejected_unauthorized() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);

    // Attempt to inflate accounting by depositing from the contract's own address
    assert_eq!(
        ctx.client().try_deposit(&ctx.vault_id, &100),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(ctx.client().get_vault_state().balance, 500);
    ctx.assert_invariants();
}

#[test]
fn test_register_session_rejects_owner_self_and_duplicate_allowlist() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    let valid_allowlist = vec![&ctx.env, ctx.provider.clone()];

    // agent == owner rejected
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.owner, &100, &200, &20, &500, &valid_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    // agent == vault self rejected
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.vault_id, &100, &200, &20, &500, &valid_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    // allowlist containing vault self rejected
    let self_allowlist = vec![&ctx.env, ctx.provider.clone(), ctx.vault_id.clone()];
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &100, &200, &20, &500, &self_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
    // allowlist containing duplicates rejected
    let dup_allowlist = vec![
        &ctx.env,
        ctx.provider.clone(),
        ctx.provider_b.clone(),
        ctx.provider.clone(),
    ];
    assert_eq!(
        ctx.client()
            .try_register_session(&ctx.agent, &100, &200, &20, &500, &dup_allowlist),
        Err(Ok(Error::InvalidPolicy))
    );
}

#[test]
fn test_create_escrow_rejects_unbounded_and_u32_max_deadlines() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(1_000);
    ctx.register_default_session();

    let task = ctx.hash_bytes(b"bounded-task");
    let proof = ctx.hash_bytes(b"bounded-proof");

    // current_ledger = 100; deadline == u32::MAX must fail with InvalidPolicy
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &50, &task, &proof, &u32::MAX),
        Err(Ok(Error::InvalidPolicy))
    );

    // deadline == current_ledger + MAX_ESCROW_DURATION_LEDGERS + 1 fails with InvalidPolicy
    let over_max = 100 + MAX_ESCROW_DURATION_LEDGERS + 1;
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.provider, &50, &task, &proof, &over_max),
        Err(Ok(Error::InvalidPolicy))
    );

    // Exact upper boundary (current_ledger + MAX_ESCROW_DURATION_LEDGERS) succeeds
    let exact_max = 100 + MAX_ESCROW_DURATION_LEDGERS;
    let id = ctx
        .client()
        .create_escrow(&ctx.agent, &ctx.provider, &50, &task, &proof, &exact_max);
    assert_eq!(id, 1);

    // Even when current_ledger is within MAX_ESCROW_DURATION_LEDGERS of u32::MAX,
    // deadline == u32::MAX is still rejected so refund_escrow (`current_ledger > deadline_ledger`)
    // is always reachable.
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    env.ledger().with_mut(|li| {
        li.min_persistent_entry_ttl = 10;
        li.max_entry_ttl = 100;
        li.sequence_number = u32::MAX - 500;
    });
    let vault_id = env.register(OrbitVault, ());
    let owner = Address::generate(&env);
    let token_id = Address::generate(&env);
    let agent = Address::generate(&env);
    let provider = Address::generate(&env);

    env.as_contract(&vault_id, || {
        crate::storage::save_vault_state(
            &env,
            &crate::types::VaultState {
                owner: owner.clone(),
                token: token_id.clone(),
                balance: 500,
                reserved_balance: 0,
                frozen: false,
                payment_count: 0,
                escrow_count: 0,
            },
        );
        crate::storage::save_session(
            &env,
            &crate::types::AgentSession {
                agent: agent.clone(),
                per_tx_cap: 100,
                window_cap: 200,
                window_ledgers: 20,
                window_start_ledger: u32::MAX - 500,
                window_spent: 0,
                expires_at_ledger: u32::MAX,
                allowed_recipients: vec![&env, provider.clone()],
                revoked: false,
                tx_count: 0,
                total_spent: 0,
            },
        );
    });

    let client = OrbitVaultClient::new(&env, &vault_id);
    let t2: BytesN<32> = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"near-max-task"))
        .into();
    let p2: BytesN<32> = env
        .crypto()
        .sha256(&Bytes::from_slice(&env, b"near-max-proof"))
        .into();
    assert_eq!(
        client.try_create_escrow(&agent, &provider, &50, &t2, &p2, &u32::MAX),
        Err(Ok(Error::InvalidPolicy))
    );
    ctx.assert_invariants();
}

#[test]
fn test_pay_direct_and_create_escrow_reject_self_as_recipient() {
    let ctx = TestCtx::new();
    ctx.init_and_fund(500);
    ctx.register_default_session();
    let h = ctx.hash_bytes(b"self-target");

    assert_eq!(
        ctx.client()
            .try_pay_direct(&ctx.agent, &ctx.vault_id, &50, &h),
        Err(Ok(Error::RecipientNotAllowed))
    );
    assert_eq!(
        ctx.client()
            .try_create_escrow(&ctx.agent, &ctx.vault_id, &50, &h, &h, &200),
        Err(Ok(Error::RecipientNotAllowed))
    );
    ctx.assert_invariants();
}

#[test]
fn test_ttl_clamping_with_constrained_network_max_entry_ttl() {
    let ctx = TestCtx::new();
    // Constrain network max_entry_ttl below PERSISTENT_TTL_BUMP (518_400)
    ctx.env.ledger().with_mut(|li| {
        li.max_entry_ttl = 100_000;
    });

    ctx.init_and_fund(500);
    ctx.register_default_session();

    let preimage = Bytes::from_slice(&ctx.env, b"ttl-safe-output");
    let proof: BytesN<32> = ctx.env.crypto().sha256(&preimage).into();
    let task = ctx.hash_bytes(b"ttl-safe-task");

    let escrow_id =
        ctx.client()
            .create_escrow(&ctx.agent, &ctx.provider, &100, &task, &proof, &200);
    ctx.client()
        .settle_escrow_by_preimage(&ctx.provider, &escrow_id, &preimage);
    assert_eq!(ctx.token().balance(&ctx.provider), 100);
    ctx.assert_invariants();
}
