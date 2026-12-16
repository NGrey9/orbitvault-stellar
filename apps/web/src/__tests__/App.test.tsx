import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';

const CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const TOKEN_SAC_ID = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const TX_HASH_1 = '1'.repeat(64);
const TX_HASH_2 = '2'.repeat(64);
const TX_HASH_PAY = 'a'.repeat(64);

function makeInitialState(overrides?: Partial<{ frozen: boolean; revoked: boolean }>) {
  return {
    vault: {
      contractId: CONTRACT_ID,
      network: 'Stellar Testnet',
      tokenSymbol: 'XLM',
      balanceStroops: '5000000000',
      reservedStroops: '200000000',
      availableStroops: '4800000000',
      frozen: overrides?.frozen ?? false,
      paymentCount: 2,
      escrowCount: 1,
    },
    sessions: [
      {
        agentId: 'sentinel-quant',
        name: 'Sentinel Quant',
        role: 'Risk & Yield Execution',
        address: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        perTxCapStroops: '250000000',
        windowCapStroops: '1000000000',
        windowSpentStroops: '150000000',
        windowLedgers: 120,
        expiresAtLedger: 950000,
        allowedRecipients: ['GPROVIDER1', 'GPROVIDER2', 'GPROVIDER3'],
        allowedServiceIds: ['risk-oracle', 'contract-audit', 'market-brief'],
        revoked: overrides?.revoked ?? false,
      },
      {
        agentId: 'soroban-auditor',
        name: 'Soroban Auditor',
        role: 'Contract Security Verifier',
        address: 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBQ7K',
        perTxCapStroops: '200000000',
        windowCapStroops: '800000000',
        windowSpentStroops: '0',
        windowLedgers: 120,
        expiresAtLedger: 950000,
        allowedRecipients: ['GPROVIDER2'],
        allowedServiceIds: ['contract-audit'],
        revoked: false,
      },
      {
        agentId: 'micro-scraper',
        name: 'Micro-Scraper',
        role: 'Low-Cap Data Harvester',
        address: 'GCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCH6M',
        perTxCapStroops: '50000000',
        windowCapStroops: '200000000',
        windowSpentStroops: '40000000',
        windowLedgers: 60,
        expiresAtLedger: 950000,
        allowedRecipients: ['GPROVIDER3'],
        allowedServiceIds: ['market-brief'],
        revoked: false,
      },
    ],
    services: [
      {
        serviceId: 'risk-oracle',
        name: 'Risk Oracle',
        description: 'Live Stellar liquidity & VaR telemetry',
        category: 'Oracle',
        recipient: 'GPROVIDER1',
        priceStroops: '120000000',
        priceDisplay: '12.00 XLM',
        endpoint: '/api/services/risk-oracle',
      },
      {
        serviceId: 'contract-audit',
        name: 'Contract Auditor',
        description: 'Automated Soroban WASM invariant scanner',
        category: 'Security',
        recipient: 'GPROVIDER2',
        priceStroops: '180000000',
        priceDisplay: '18.00 XLM',
        endpoint: '/api/services/contract-audit',
      },
      {
        serviceId: 'market-brief',
        name: 'Market Brief',
        description: 'Orderbook depth digest',
        category: 'Market',
        recipient: 'GPROVIDER3',
        priceStroops: '45000000',
        priceDisplay: '4.50 XLM',
        endpoint: '/api/services/market-brief',
      },
    ],
    escrows: [
      {
        escrowId: 1,
        agentId: 'sentinel-quant',
        serviceId: 'contract-audit',
        provider: 'GPROVIDER2',
        amountStroops: '200000000',
        taskHash: 'b'.repeat(64),
        expectedProofHash: 'c'.repeat(64),
        status: 'Open',
      },
    ],
    events: [
      {
        id: 'evt-init',
        timestamp: '2026-12-16T04:00:00.000Z',
        type: 'system',
        title: 'Vault Initialized',
        message: 'OrbitVault Soroban treasury synced with 3 delegated AI agent sessions.',
      },
    ],
  };
}

function makeDeploymentPayload() {
  return {
    network: 'Stellar Testnet',
    contractId: CONTRACT_ID,
    contractUrl: `https://stellar.expert/explorer/testnet/contract/${CONTRACT_ID}`,
    tokenId: TOKEN_SAC_ID,
    transactions: [
      {
        label: 'Initialize & Deposit Vault',
        action: 'initialize',
        txHash: TX_HASH_1,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${TX_HASH_1}`,
        status: 'CONFIRMED',
      },
      {
        label: 'Direct Policy Payment (pay_direct)',
        action: 'pay_direct',
        txHash: TX_HASH_2,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${TX_HASH_2}`,
        status: 'CONFIRMED',
      },
      {
        label: 'Untrusted URL Test',
        action: 'malicious_link_test',
        txHash: '3'.repeat(64),
        explorerUrl: 'javascript:alert(1)',
        status: 'CONFIRMED',
      },
    ],
    simulatedRejections: [
      {
        label: 'Exceed Per-Tx Cap',
        errorCode: 10,
        errorName: 'PerTxCapExceeded',
        rawError: 'HostError: Error(Contract, #10)',
        description: 'Soroban VM rejected oversized transfer before token debit.',
      },
    ],
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('OrbitVault Mission Control App', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads vault telemetry, renders Testnet proof links, blocks unsafe URLs, and uses WebGL fallback cleanly', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/vault/state')) {
        return jsonResponse(makeInitialState());
      }
      if (url.endsWith('/api/deployment')) {
        return jsonResponse(makeDeploymentPayload());
      }
      return jsonResponse({ error: 'Not found' }, 404);
    });

    render(<App />);

    expect(await screen.findByText('500.00 XLM')).toBeInTheDocument();
    expect(screen.getByText('480.00 XLM')).toBeInTheDocument();
    expect(screen.getByText('20.00 XLM')).toBeInTheDocument();

    // Graceful jsdom WebGL fallback with zero console errors
    expect(screen.getByText('Orbital SVG Schematic')).toBeInTheDocument();

    // Testnet Proof Card renders clickable Stellar Expert links & RPC rejection proofs
    const proofSection = screen.getByLabelText('Stellar Testnet On-Chain Verification Proofs');
    expect(within(proofSection).getByText('Initialize & Deposit Vault')).toBeInTheDocument();
    expect(within(proofSection).getByText('HostError: Error(Contract, #10)')).toBeInTheDocument();

    // Verify safe https link exists and malicious javascript: link was sanitized away
    const allLinks = document.querySelectorAll('a');
    expect(allLinks.length).toBeGreaterThan(0);
    for (const link of allLinks) {
      expect(link.getAttribute('href')).toMatch(/^https:\/\//);
    }

    // Audit filter bar uses semantic button group (not orphan tablist)
    const filterGroup = screen.getByRole('group', { name: 'Filter Audit Events' });
    expect(within(filterGroup).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Fallback SVG agent node supports keyboard selection via Enter
    const auditorNode = screen.getByRole('button', { name: 'Select agent Soroban Auditor' });
    fireEvent.keyDown(auditorNode, { key: 'Enter' });
    expect(auditorNode).toHaveAttribute('aria-pressed', 'true');

    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('shows pre-creation policy block copy (not tampered-preimage refund copy) when escrow creation is blocked (#12)', async () => {
    const initial = makeInitialState();
    const afterBlockedEscrow = makeInitialState();
    afterBlockedEscrow.events.push({
      id: 'evt-escrow-blocked-12',
      timestamp: '2026-12-16T04:04:00.000Z',
      type: 'attack_blocked',
      title: 'Policy Shield Blocked (RecipientNotAllowed)',
      message: 'Escrow creation blocked: Recipient not on allowlist.',
      errorCode: 12,
      errorName: 'RecipientNotAllowed',
    } as never);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/vault/state')) {
        return jsonResponse(initial);
      }
      if (url.endsWith('/api/deployment')) {
        return jsonResponse(null);
      }
      if (url.endsWith('/api/demo/escrow')) {
        return jsonResponse(
          {
            ok: false,
            blocked: true,
            errorCode: 12,
            errorName: 'RecipientNotAllowed',
            reason: 'Recipient GPROVIDER1 is not allowlisted for this agent.',
            state: afterBlockedEscrow,
          },
          403,
        );
      }
      return jsonResponse({ error: 'Unhandled' }, 404);
    });

    render(<App />);
    await screen.findByText('500.00 XLM');

    fireEvent.click(
      screen.getByRole('button', { name: /Test Tampered Preimage Attack/i }),
    );

    const deck = screen.getByLabelText('Agent Command Deck');
    expect(
      await within(deck).findByText('Escrow Creation Rejected by Soroban Policy'),
    ).toBeInTheDocument();
    expect(within(deck).getByText(/Error\(Contract, #12\)/)).toBeInTheDocument();
    expect(screen.getByText(/SHIELD DEFLECTED: Error #12 RecipientNotAllowed/i)).toBeInTheDocument();
    // Must NEVER falsely claim tampered preimage or refund when escrow was never created
    expect(screen.queryByText(/Tampered Preimage Rejected/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Escrow refunded safely/i)).not.toBeInTheDocument();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('executes x402 payment, updates vault balances, and displays unlocked deliverable + expandable SHA-256 receipt', async () => {
    const initial = makeInitialState();
    const afterPay = makeInitialState();
    afterPay.vault.balanceStroops = '4880000000';
    afterPay.vault.availableStroops = '4680000000';
    afterPay.sessions[0].windowSpentStroops = '270000000';
    afterPay.events.push({
      id: 'evt-pay-1',
      timestamp: '2026-12-16T04:01:00.000Z',
      type: 'payment',
      title: 'x402 Payment Settled',
      message: 'Settled 12.00 XLM to Risk Oracle',
      agentId: 'sentinel-quant',
      serviceId: 'risk-oracle',
      amountStroops: '120000000',
      txHash: TX_HASH_PAY,
      deliverableHash: 'f'.repeat(64),
    } as never);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/vault/state')) {
        return jsonResponse(initial);
      }
      if (url.endsWith('/api/deployment')) {
        return jsonResponse(null);
      }
      if (url.endsWith('/api/demo/pay')) {
        return jsonResponse({
          ok: true,
          blocked: false,
          txHash: TX_HASH_PAY,
          deliverableHash: 'f'.repeat(64),
          deliverable: { riskScore: 14, verdict: 'LOW_RISK' },
          state: afterPay,
        });
      }
      return jsonResponse({ error: 'Unhandled' }, 404);
    });

    render(<App />);
    await screen.findByText('500.00 XLM');

    fireEvent.click(screen.getByRole('button', { name: /Execute x402 Payment/i }));

    await waitFor(() => {
      expect(screen.getByText('488.00 XLM')).toBeInTheDocument();
    });
    expect(screen.getByText(/HTTP 402 -> Soroban Settled -> 200 Unlocked/i)).toBeInTheDocument();
    expect(screen.getByText(/"LOW_RISK"/)).toBeInTheDocument();

    // Expand SHA-256 receipt in Audit Log
    fireEvent.click(screen.getByRole('button', { name: /SHA-256 Receipt/i }));
    expect(screen.getByText('f'.repeat(64))).toBeInTheDocument();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('runs valid SHA-256 escrow settlement and rejects tampered preimage with Error #18', async () => {
    const initial = makeInitialState();

    const afterValidEscrow = makeInitialState();
    afterValidEscrow.escrows.push({
      escrowId: 2,
      agentId: 'sentinel-quant',
      serviceId: 'risk-oracle',
      provider: 'GPROVIDER1',
      amountStroops: '120000000',
      taskHash: 'd'.repeat(64),
      expectedProofHash: 'e'.repeat(64),
      status: 'Settled',
    });

    const afterTamper = makeInitialState();
    afterTamper.events.push({
      id: 'evt-tamper-1',
      timestamp: '2026-12-16T04:03:00.000Z',
      type: 'attack_blocked',
      title: 'Tampered Preimage Rejected',
      message: 'SHA-256 preimage did not match expected proof hash; escrow refunded.',
      errorCode: 18,
      errorName: 'InvalidPreimage',
    } as never);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/vault/state')) {
        return jsonResponse(initial);
      }
      if (url.endsWith('/api/deployment')) {
        return jsonResponse(null);
      }
      if (url.endsWith('/api/demo/escrow')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { tamperPreimage?: boolean };
        if (body.tamperPreimage) {
          return jsonResponse({
            blocked: true,
            errorCode: 18,
            errorName: 'InvalidPreimage',
            reason: 'SHA-256 hash mismatch detected; escrow safely refunded.',
            state: afterTamper,
          });
        }
        return jsonResponse({
          ok: true,
          blocked: false,
          proofHash: 'e'.repeat(64),
          state: afterValidEscrow,
        });
      }
      return jsonResponse({ error: 'Unhandled' }, 404);
    });

    render(<App />);
    await screen.findByText('500.00 XLM');

    fireEvent.click(
      screen.getByRole('button', { name: /Run SHA-256 Escrow \(Valid Preimage\)/i }),
    );
    expect(
      await screen.findByText(/SHA-256 Hash-Locked Escrow Settled Atomically/i),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /Test Tampered Preimage Attack/i }),
    );
    const deck = screen.getByLabelText('Agent Command Deck');
    const auditLog = screen.getByLabelText('Live Policy and Escrow Audit Log');
    expect(await within(deck).findByText(/Error\(Contract, #18\)/)).toBeInTheDocument();
    expect(
      within(deck).getByText('Tampered Preimage Rejected — Escrow Refunded Safely'),
    ).toBeInTheDocument();
    expect(within(auditLog).getByText('Tampered Preimage Rejected')).toBeInTheDocument();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('deflects red team attacks with exact Soroban error codes (#10 and #12)', async () => {
    const initial = makeInitialState();

    const afterCapAttack = makeInitialState();
    afterCapAttack.events.push({
      id: 'evt-atk-10',
      timestamp: '2026-12-16T04:02:00.000Z',
      type: 'attack_blocked',
      title: 'Drain Attack Deflected',
      message: 'Attempted 90.00 XLM transfer exceeded 25.00 XLM per-tx cap.',
      errorCode: 10,
      errorName: 'PerTxCapExceeded',
    } as never);

    const afterRogueAttack = makeInitialState();
    afterRogueAttack.events.push({
      id: 'evt-atk-12',
      timestamp: '2026-12-16T04:02:30.000Z',
      type: 'attack_blocked',
      title: 'Rogue Recipient Blocked',
      message: 'Destination G_ROGUE_ADDR is not in agent allowlist.',
      errorCode: 12,
      errorName: 'RecipientNotAllowed',
    } as never);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/vault/state')) {
        return jsonResponse(initial);
      }
      if (url.endsWith('/api/deployment')) {
        return jsonResponse(null);
      }
      if (url.endsWith('/api/demo/attack')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { attackType: string };
        if (body.attackType === 'rogue_recipient') {
          return jsonResponse({
            blocked: true,
            errorCode: 12,
            errorName: 'RecipientNotAllowed',
            reason: 'Recipient address rejected by on-chain allowlist.',
            state: afterRogueAttack,
          });
        }
        return jsonResponse({
          blocked: true,
          errorCode: 10,
          errorName: 'PerTxCapExceeded',
          reason: 'Transfer exceeded per_tx_cap of 25.00 XLM',
          state: afterCapAttack,
        });
      }
      return jsonResponse({ error: 'Unhandled' }, 404);
    });

    render(<App />);
    await screen.findByText('500.00 XLM');

    const deck = screen.getByLabelText('Agent Command Deck');
    const auditLog = screen.getByLabelText('Live Policy and Escrow Audit Log');

    fireEvent.click(
      screen.getByRole('button', { name: /Drain Attack: Exceed Per-Tx Cap \(#10\)/i }),
    );
    expect(await within(deck).findByText(/Error\(Contract, #10\)/)).toBeInTheDocument();
    expect(within(deck).getByText(/Transfer exceeded per_tx_cap/i)).toBeInTheDocument();
    expect(within(auditLog).getByText('Drain Attack Deflected')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: /Rogue Recipient Attack \(#12\)/i }),
    );
    expect(await within(deck).findByText(/Error\(Contract, #12\)/)).toBeInTheDocument();
    expect(within(deck).getByText(/Recipient address rejected/i)).toBeInTheDocument();
    expect(within(auditLog).getByText('Rogue Recipient Blocked')).toBeInTheDocument();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('toggles global vault freeze, session revoke kill-switch, and sandbox reset', async () => {
    const initial = makeInitialState();
    const frozenState = makeInitialState({ frozen: true });
    const revokedState = makeInitialState({ frozen: true, revoked: true });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/vault/state')) {
        return jsonResponse(initial);
      }
      if (url.endsWith('/api/deployment')) {
        return jsonResponse(null);
      }
      if (url.endsWith('/api/demo/kill-switch')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          action: string;
          agentId?: string;
        };
        if (body.action === 'freeze') {
          return jsonResponse({ ok: true, blocked: false, state: frozenState });
        }
        if (body.action === 'revoke' && body.agentId === 'sentinel-quant') {
          return jsonResponse({ ok: true, blocked: false, state: revokedState });
        }
      }
      if (url.endsWith('/api/demo/reset')) {
        return jsonResponse({ ok: true, state: initial });
      }
      return jsonResponse({ error: 'Unhandled' }, 404);
    });

    render(<App />);
    await screen.findByText('500.00 XLM');

    fireEvent.click(screen.getByRole('button', { name: /Global Freeze/i }));
    expect(
      await screen.findByText(/VAULT CORE FROZEN — ALL OUTBOUND AGENT TRANSFERS BLOCKED/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Unfreeze Vault/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Revoke Session/i }));
    expect(await screen.findByRole('button', { name: /Restore Session/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Reset Sandbox/i }));
    expect(await screen.findByText(/Sandbox Telemetry Reset/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Global Freeze/i })).toBeInTheDocument();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });
});
