import { describe, expect, it } from 'vitest';
import {
  normalizeActionResult,
  normalizeDeployment,
  normalizeVaultState,
} from '../lib/api';

const CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const XLM_SAC_ID = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const TX_INIT = 'a'.repeat(64);
const TX_PAY = 'b'.repeat(64);

describe('api.ts — schema alignment with scripts/deploy-testnet.mjs & packages/gateway/src/', () => {
  it('normalizes exact verbatim scripts/deploy-testnet.mjs deployment artifact', () => {
    const rawDeployment = {
      network: 'Stellar Testnet',
      networkPassphrase: 'Test SDF Network ; September 2015',
      rpcUrl: 'https://soroban-testnet.stellar.org',
      contractId: CONTRACT_ID,
      contractExplorerUrl: `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`,
      wasmHash: 'c'.repeat(64),
      tokenId: XLM_SAC_ID,
      xlmSacId: XLM_SAC_ID,
      tokenSacId: XLM_SAC_ID,
      latestLedger: 1234567,
      deployedAt: '2026-12-16T04:30:00.000Z',
      accounts: {
        owner: 'GOWNERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        agent: 'GAGENTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        provider: 'GPROVIDERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        rogue: 'GROGUEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
      },
      transactions: [
        {
          label: 'initialize',
          action: 'initialize',
          status: 'CONFIRMED',
          txHash: TX_INIT,
          ledger: 1234500,
          explorerUrl: `https://stellar.expert/explorer/testnet/tx/${TX_INIT}`,
        },
        {
          label: 'proof_1_pay_direct_5_xlm',
          action: 'proof_1_pay_direct_5_xlm',
          status: 'CONFIRMED',
          txHash: TX_PAY,
          ledger: 1234510,
          explorerUrl: 'https://stellar.expert@evil.com/tx/spoofed',
        },
      ],
      simulations: [
        {
          label: 'proof_4a_reject_per_tx_cap_50_xlm',
          expectedError: 'Error(Contract, #10) (PerTxCapExceeded)',
          errorCode: 10,
          errorName: 'PerTxCapExceeded',
          expectedErrorCode: 10,
          expectedErrorName: 'PerTxCapExceeded',
          description: 'Soroban RPC rejected invocation with Error(Contract, #10) (PerTxCapExceeded)',
          rpcError: 'HostError: Error(Contract, #10)',
          blocked: true,
          ledger: 1234520,
        },
        {
          label: 'proof_5_reject_revoked_session',
          errorCode: '',
          expectedErrorCode: 8,
          expectedErrorName: 'SessionRevoked',
          description: 'Soroban RPC rejected invocation with Error(Contract, #8)',
          rpcError: 'HostError: Error(Contract, #8)',
        },
      ],
    };

    const normalized = normalizeDeployment(rawDeployment);
    expect(normalized).not.toBeNull();
    expect(normalized?.contractId).toBe(CONTRACT_ID);
    expect(normalized?.contractUrl).toBe(
      `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`,
    );
    expect(normalized?.tokenId).toBe(XLM_SAC_ID);
    expect(normalized?.owner).toBe(rawDeployment.accounts.owner);
    expect(normalized?.agentPublicKey).toBe(rawDeployment.accounts.agent);
    expect(normalized?.providerPublicKey).toBe(rawDeployment.accounts.provider);

    expect(normalized?.transactions).toHaveLength(2);
    expect(normalized?.transactions[0].ledger).toBe(1234500);
    // Spoofed userinfo URL rejected and rebuilt safely to stellar.expert
    expect(normalized?.transactions[1].explorerUrl).toBe(
      `https://stellar.expert/explorer/testnet/tx/${TX_PAY}`,
    );

    expect(normalized?.simulatedRejections).toHaveLength(2);
    expect(normalized?.simulatedRejections[0]).toMatchObject({
      label: 'proof_4a_reject_per_tx_cap_50_xlm',
      errorCode: 10,
      errorName: 'PerTxCapExceeded',
      rawError: 'HostError: Error(Contract, #10)',
    });
    // Empty errorCode string does NOT coerce to 0
    expect(normalized?.simulatedRejections[1].errorCode).toBeUndefined();
    expect(normalized?.simulatedRejections[1].rawError).toBe('HostError: Error(Contract, #8)');
  });

  it('normalizes object-keyed simulatedRejections with rpcError/raw_error fallbacks', () => {
    const normalized = normalizeDeployment({
      contractId: CONTRACT_ID,
      simulations: {
        rogueCheck: {
          errorCode: 12,
          rpcError: 'HostError: Error(Contract, #12)',
          reason: 'Not in allowlist',
        },
      },
    });
    expect(normalized?.simulatedRejections).toEqual([
      {
        label: 'rogueCheck',
        errorCode: 12,
        errorName: 'RecipientNotAllowed',
        rawError: 'HostError: Error(Contract, #12)',
        description: 'Not in allowlist',
      },
    ]);
  });

  it('normalizes exact verbatim packages/gateway/src/app.js vault state, kill_switch severities, escrows[].id, and events[].summary', () => {
    const gatewayState = {
      vault: {
        contractId: CONTRACT_ID,
        network: 'Stellar Testnet',
        tokenSymbol: 'XLM',
        tokenSacId: XLM_SAC_ID,
        balanceStroops: '5000000000',
        reservedStroops: '120000000',
        availableStroops: '4880000000',
        frozen: true,
        currentLedger: 1000005,
        paymentCount: 1,
        escrowCount: 1,
      },
      sessions: [
        {
          agentId: 'agent-alpha',
          name: 'Sentinel Quant Bot',
          role: 'Quantitative Liquidity & Risk Agent',
          address: 'GAGENTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
          perTxCapStroops: '250000000',
          windowCapStroops: '600000000',
          windowLedgers: 120,
          windowSpentStroops: '120000000',
          expiresAtLedger: 1050000,
          allowedServices: ['risk-oracle', 'market-brief'],
          allowedServiceIds: ['risk-oracle', 'market-brief'],
          allowedRecipients: ['GPROV1', 'GPROV3'],
          revoked: true,
          status: 'revoked',
        },
      ],
      escrows: [
        {
          id: 7,
          agentId: 'agent-alpha',
          serviceId: 'risk-oracle',
          provider: 'GPROV1',
          amountStroops: '120000000',
          taskHash: '1'.repeat(64),
          expectedProofHash: '2'.repeat(64),
          deadlineLedger: 1000010,
          status: 'Open',
          txHash: '3'.repeat(64),
        },
      ],
      events: [
        {
          id: 'evt-0003',
          timestamp: '2026-12-16T04:40:00.000Z',
          type: 'kill_switch',
          agentId: null,
          serviceId: null,
          amountStroops: '0',
          status: 'frozen',
          errorCode: null,
          errorName: null,
          summary: 'EMERGENCY CIRCUIT BREAKER ENGAGED: Global vault freeze active',
        },
        {
          id: 'evt-0002',
          timestamp: '2026-12-16T04:39:00.000Z',
          type: 'kill_switch',
          agentId: 'agent-alpha',
          serviceId: null,
          amountStroops: '0',
          status: 'revoked',
          errorCode: '',
          errorName: null,
          summary: 'KILL-SWITCH TRIGGERED: Delegated session "Sentinel Quant Bot" immediately revoked',
        },
        {
          id: 'evt-0001',
          timestamp: '2026-12-16T04:38:00.000Z',
          type: 'kill_switch',
          agentId: 'agent-alpha',
          serviceId: null,
          amountStroops: '0',
          status: 'active',
          summary: 'Delegated session "Sentinel Quant Bot" restored by vault owner',
        },
      ],
      services: [
        {
          serviceId: 'risk-oracle',
          name: 'Liquidity & Volatility Risk Oracle',
          category: 'Risk Telemetry',
          description: 'Real-time Stellar DEX liquidity depth',
          recipient: 'GPROV1',
          priceStroops: '120000000',
          priceDisplay: '12.0000000 XLM',
          endpoint: '/api/services/risk-oracle',
        },
      ],
    };

    const state = normalizeVaultState(gatewayState);
    expect(state.escrows[0].escrowId).toBe(7);
    expect(state.escrows[0].deadlineLedger).toBe(1000010);

    // kill_switch freeze & revoke must classify as warning, restore/active as info
    expect(state.events[0].category).toBe('kill_switch');
    expect(state.events[0].severity).toBe('warning');
    expect(state.events[0].message).toContain('Global vault freeze active');
    expect(state.events[0].errorCode).toBeUndefined();

    expect(state.events[1].category).toBe('kill_switch');
    expect(state.events[1].severity).toBe('warning');
    expect(state.events[1].errorCode).toBeUndefined();

    expect(state.events[2].category).toBe('kill_switch');
    expect(state.events[2].severity).toBe('info');
  });

  it('normalizes action results cleanly without coercing malformed errorCode to 0', () => {
    const result = normalizeActionResult({
      ok: false,
      blocked: true,
      errorCode: 'not-a-code',
      reason: 'Policy blocked request',
      explorerUrl: 'https://evil.com/phish',
      state: {
        vault: {
          contractId: null,
          network: 'Stellar Testnet',
          tokenSymbol: 'XLM',
          balanceStroops: '5000000000',
          reservedStroops: '0',
          availableStroops: '5000000000',
          frozen: false,
          paymentCount: 0,
          escrowCount: 0,
        },
        sessions: [],
        escrows: [],
        events: [],
        services: [],
      },
    });

    expect(result.blocked).toBe(true);
    expect(result.errorCode).toBeUndefined();
    expect(result.explorerUrl).toBeUndefined();
  });
});
