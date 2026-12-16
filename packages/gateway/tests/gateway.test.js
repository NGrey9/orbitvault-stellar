import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { StrKey } from '@stellar/stellar-sdk';

import { createGatewayApp } from '../src/app.js';
import {
  DEFAULT_VAULT_BALANCE_STROOPS,
  OrbitVaultPolicyEngine,
  PolicyError,
  SOROBAN_ERRORS,
  SOROBAN_ERROR_BY_CODE,
  STROOPS_PER_XLM,
  formatStroopsToXlm,
  sha256Hex,
  xlmToStroops,
} from '../src/policy-engine.js';
import { buildServiceDeliverable, canonicalJson } from '../src/services.js';

function assertBalanceInvariant(vault) {
  const balance = BigInt(vault.balanceStroops);
  const reserved = BigInt(vault.reservedStroops);
  const available = BigInt(vault.availableStroops);
  assert.equal(available + reserved, balance, 'available + reserved must equal balance');
  assert.ok(balance >= 0n, 'balance must be non-negative');
  assert.ok(reserved >= 0n, 'reserved must be non-negative');
  assert.ok(available >= 0n, 'available must be non-negative');
}

async function requestJson(baseUrl, urlPath, { method = 'GET', body, headers = {} } = {}) {
  const init = {
    method,
    headers: { ...headers },
  };
  if (body !== undefined) {
    init.headers['Content-Type'] = init.headers['Content-Type'] || 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${urlPath}`, init);
  const text = await response.text();
  let json = null;
  if (text.length > 0) {
    json = JSON.parse(text);
  }
  return {
    status: response.status,
    headers: response.headers,
    body: json,
  };
}

describe('OrbitVaultPolicyEngine (BigInt stroops & Soroban parity)', () => {
  it('converts and formats XLM <-> stroops with exact BigInt arithmetic and zero float drift', () => {
    assert.equal(STROOPS_PER_XLM, 10_000_000n);
    assert.equal(xlmToStroops('0.0000001'), 1n);
    assert.equal(xlmToStroops('12.3456789'), 123_456_789n);
    assert.equal(xlmToStroops('500'), 5_000_000_000n);
    assert.equal(xlmToStroops(25n), 250_000_000n);
    assert.equal(formatStroopsToXlm(5_000_000_000n), '500.0000000 XLM');
    assert.equal(formatStroopsToXlm(123_456_789n, { includeSymbol: false }), '12.3456789');
    assert.equal(
      formatStroopsToXlm(120_000_000n, { includeSymbol: true, trimTrailingZeros: true }),
      '12 XLM',
    );
    assert.throws(() => xlmToStroops('1.12345678'), RangeError);
  });

  it('mirrors all 20 Soroban contract error codes (1..=20) accurately', () => {
    assert.equal(Object.keys(SOROBAN_ERRORS).length, 20);
    for (let code = 1; code <= 20; code += 1) {
      assert.ok(SOROBAN_ERROR_BY_CODE[code], `Missing Soroban error code #${code}`);
    }
    assert.equal(SOROBAN_ERRORS.AlreadyInitialized.code, 1);
    assert.equal(SOROBAN_ERRORS.VaultFrozen.code, 3);
    assert.equal(SOROBAN_ERRORS.SessionRevoked.code, 8);
    assert.equal(SOROBAN_ERRORS.PerTxCapExceeded.code, 10);
    assert.equal(SOROBAN_ERRORS.WindowBudgetExceeded.code, 11);
    assert.equal(SOROBAN_ERRORS.RecipientNotAllowed.code, 12);
    assert.equal(SOROBAN_ERRORS.InvalidPreimage.code, 18);
    assert.equal(SOROBAN_ERRORS.MathOverflow.code, 20);
  });

  it('seeds realistic default 500 XLM vault, 3 sessions, and 3 services with valid Stellar G... keys', () => {
    const engine = new OrbitVaultPolicyEngine();
    const state = engine.getState();

    assert.equal(state.vault.balanceStroops, DEFAULT_VAULT_BALANCE_STROOPS.toString());
    assert.equal(state.vault.reservedStroops, '0');
    assert.equal(state.vault.availableStroops, '5000000000');
    assert.equal(state.vault.frozen, false);
    assert.equal(StrKey.isValidEd25519PublicKey(state.vault.owner), true);

    assert.equal(state.sessions.length, 3);
    assert.equal(state.services.length, 3);

    for (const session of state.sessions) {
      assert.equal(StrKey.isValidEd25519PublicKey(session.address), true);
      for (const recipient of session.allowedRecipients) {
        assert.equal(StrKey.isValidEd25519PublicKey(recipient), true);
      }
    }
    for (const svc of state.services) {
      assert.equal(StrKey.isValidEd25519PublicKey(svc.recipient), true);
    }

    const alpha = state.sessions.find((s) => s.agentId === 'agent-alpha');
    assert.equal(alpha.perTxCapStroops, '250000000');
    assert.equal(alpha.windowCapStroops, '600000000');
    assert.equal(alpha.windowLedgers, 120);
    assert.deepEqual(alpha.allowedServices, ['risk-oracle', 'market-brief']);
  });

  it('enforces rolling-window spend exhaustion (#11) and resets cleanly after windowLedgers elapse', () => {
    const engine = new OrbitVaultPolicyEngine();
    const brief = engine.getService('market-brief'); // 5 XLM

    // agent-gamma: perTxCap = 10 XLM, windowCap = 20 XLM, windowLedgers = 60
    for (let i = 0; i < 4; i += 1) {
      engine.payDirect({
        agentId: 'agent-gamma',
        recipient: brief.recipient,
        amountStroops: brief.priceStroops,
        serviceId: brief.serviceId,
      });
    }
    assert.equal(engine.getWindowSpend('agent-gamma'), 200_000_000n);

    // 5th call in same window -> WindowBudgetExceeded (#11)
    assert.throws(
      () =>
        engine.payDirect({
          agentId: 'agent-gamma',
          recipient: brief.recipient,
          amountStroops: brief.priceStroops,
          serviceId: brief.serviceId,
        }),
      (err) => err instanceof PolicyError && err.code === 11 && err.errorName === 'WindowBudgetExceeded',
    );

    // Advance 59 ledgers: still inside 60-ledger window
    engine.advanceLedger(59);
    assert.equal(engine.getWindowSpend('agent-gamma'), 200_000_000n);

    // Advance 1 more ledger (total 60): rolling window resets to 0!
    engine.advanceLedger(1);
    assert.equal(engine.getWindowSpend('agent-gamma'), 0n);

    const postReset = engine.payDirect({
      agentId: 'agent-gamma',
      recipient: brief.recipient,
      amountStroops: brief.priceStroops,
      serviceId: brief.serviceId,
    });
    assert.equal(postReset.paymentId, 5);
    assert.equal(engine.getWindowSpend('agent-gamma'), 50_000_000n);
  });

  it('enforces exact Soroban policy precedence, expiry, invalid amount, and unreserved withdrawal safety', () => {
    const engine = new OrbitVaultPolicyEngine();
    const oracle = engine.getService('risk-oracle');

    // Invalid amount <= 0 -> #4
    assert.throws(
      () =>
        engine.payDirect({
          agentId: 'agent-alpha',
          recipient: oracle.recipient,
          amountStroops: 0n,
        }),
      (err) => err instanceof PolicyError && err.code === 4 && err.errorName === 'InvalidAmount',
    );

    // PerTxCapExceeded (#10) takes precedence over RecipientNotAllowed (#12)
    assert.throws(
      () =>
        engine.payDirect({
          agentId: 'agent-alpha',
          recipient: engine.rogueAddress,
          amountStroops: 300_000_000n, // 30 XLM > 25 XLM cap
        }),
      (err) => err instanceof PolicyError && err.code === 10 && err.errorName === 'PerTxCapExceeded',
    );

    // Lock 12 XLM in escrow -> owner cannot withdraw reserved balance
    const preimage = 'valid-secret-deliverable';
    const created = engine.createEscrow({
      agentId: 'agent-alpha',
      provider: oracle.recipient,
      amountStroops: oracle.priceStroops,
      taskHash: sha256Hex('task-1'),
      expectedProofHash: sha256Hex(preimage),
      deadlineLedger: engine.currentLedger + 10,
      serviceId: oracle.serviceId,
    });
    assert.equal(engine.vault.reservedBalance, 120_000_000n);
    assert.equal(engine.availableBalance(), 4_880_000_000n);

    // Attempt withdrawing entire 500 XLM (including 12 XLM reserved) -> InsufficientBalance (#13)
    assert.throws(
      () => engine.withdraw(5_000_000_000n),
      (err) => err instanceof PolicyError && err.code === 13 && err.errorName === 'InsufficientBalance',
    );

    // Early refund before deadline -> DeadlineNotReached (#17)
    assert.throws(
      () => engine.refundEscrow(created.escrowId),
      (err) => err instanceof PolicyError && err.code === 17 && err.errorName === 'DeadlineNotReached',
    );

    // Wrong provider settle -> Unauthorized (#19)
    assert.throws(
      () =>
        engine.settleEscrowByPreimage({
          provider: engine.rogueAddress,
          escrowId: created.escrowId,
          preimage,
        }),
      (err) => err instanceof PolicyError && err.code === 19 && err.errorName === 'Unauthorized',
    );

    // Frozen vault blocks settlement (#3) but still permits post-deadline refund!
    engine.setFrozen(true);
    assert.throws(
      () =>
        engine.settleEscrowByPreimage({
          provider: oracle.recipient,
          escrowId: created.escrowId,
          preimage,
        }),
      (err) => err instanceof PolicyError && err.code === 3 && err.errorName === 'VaultFrozen',
    );

    engine.advanceLedger(11);
    const refunded = engine.refundEscrow(created.escrowId);
    assert.equal(refunded.escrow.status, 'Refunded');
    assert.equal(engine.vault.reservedBalance, 0n);
    assert.equal(engine.vault.balance, 5_000_000_000n);

    // Double refund -> EscrowNotOpen (#15)
    assert.throws(
      () => engine.refundEscrow(created.escrowId),
      (err) => err instanceof PolicyError && err.code === 15 && err.errorName === 'EscrowNotOpen',
    );

    // Unfreeze and advance past session expiry -> SessionExpired (#9)
    engine.setFrozen(false);
    engine.advanceLedger(60_000);
    assert.throws(
      () =>
        engine.payDirect({
          agentId: 'agent-alpha',
          recipient: oracle.recipient,
          amountStroops: oracle.priceStroops,
        }),
      (err) => err instanceof PolicyError && err.code === 9 && err.errorName === 'SessionExpired',
    );
  });

  it('validates registerSession policy bounds (#5 InvalidPolicy and #6 AllowlistTooLarge)', () => {
    const engine = new OrbitVaultPolicyEngine();
    const oracle = engine.getService('risk-oracle');

    assert.throws(
      () =>
        engine.registerSession({
          agentId: 'bad-policy',
          address: engine.rogueAddress,
          perTxCap: 50_000_000n,
          windowCap: 20_000_000n, // windowCap < perTxCap
          windowLedgers: 100,
          expiresAtLedger: engine.currentLedger + 1000,
          allowedRecipients: [oracle.recipient],
        }),
      (err) => err instanceof PolicyError && err.code === 5 && err.errorName === 'InvalidPolicy',
    );

    const oversized = Array.from({ length: 33 }, () => oracle.recipient);
    assert.throws(
      () =>
        engine.registerSession({
          agentId: 'oversized-allowlist',
          address: engine.rogueAddress,
          perTxCap: 10_000_000n,
          windowCap: 20_000_000n,
          windowLedgers: 100,
          expiresAtLedger: engine.currentLedger + 1000,
          allowedRecipients: oversized,
        }),
      (err) => err instanceof PolicyError && err.code === 6 && err.errorName === 'AllowlistTooLarge',
    );
  });

  it('enforces defense-in-depth on PolicyError keys, unsafe integer stroops, and canonicalJson undefined keys', () => {
    assert.throws(() => new PolicyError('toString'), /Unknown Soroban error key/);
    assert.throws(() => new PolicyError('constructor'), /Unknown Soroban error key/);
    assert.throws(() => new PolicyError('__proto__'), /Unknown Soroban error key/);

    const engine = new OrbitVaultPolicyEngine();
    assert.throws(
      () => engine.deposit(Number.MAX_SAFE_INTEGER + 1),
      (err) => err instanceof PolicyError && err.code === 4 && err.errorName === 'InvalidAmount',
    );

    assert.equal(canonicalJson({ b: 2, omit: undefined, a: 1 }), '{"a":1,"b":2}');
  });
});

describe('OrbitVault Express 5 x402 Paywall Gateway HTTP API', () => {
  let app;
  let server;
  let baseUrl;
  let tempDir;
  let deploymentPath;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitvault-gw-test-'));
    deploymentPath = path.join(tempDir, 'testnet.json');

    app = createGatewayApp({ deploymentPath, serveWeb: false });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    if (fs.existsSync(deploymentPath)) {
      fs.rmSync(deploymentPath);
    }
    const resetRes = await requestJson(baseUrl, '/api/demo/reset', { method: 'POST' });
    assert.equal(resetRes.status, 200);
  });

  it('GET /api/health and GET /api/deployment work cleanly in local mode without deployments/testnet.json', async () => {
    const health = await requestJson(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.mode, 'local');
    assert.equal(health.body.contractId, null);
    assert.equal(health.body.network, 'Stellar Testnet');
    assert.ok(health.body.timestamp);

    const deployment = await requestJson(baseUrl, '/api/deployment');
    assert.equal(deployment.status, 200);
    assert.equal(deployment.body, null);
  });

  it('dynamically loads deployments/testnet.json, switches mode to testnet, and strips secret/seed/pollution fields', async () => {
    const rawJson = `{
      "network": "Stellar Testnet",
      "rpcUrl": "https://soroban-testnet.stellar.org",
      "contractId": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      "contractExplorerUrl": "https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
      "deployedAt": "2026-12-16T00:00:00.000Z",
      "secretLeakField": "SBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "walletSeed": "SCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "prefixedNote": "seed_SBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      "__proto__": { "polluted": true },
      "constructor": { "bad": true },
      "transactions": [{ "label": "pay_direct", "txHash": "abc123", "ledger": 12345 }],
      "simulations": [{ "label": "reject_cap", "expectedError": "Error(Contract, #10)", "blocked": true }]
    }`;
    fs.writeFileSync(deploymentPath, rawJson, 'utf8');

    const health = await requestJson(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.mode, 'testnet');
    assert.equal(
      health.body.contractId,
      'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    );

    const dep = await requestJson(baseUrl, '/api/deployment');
    assert.equal(dep.status, 200);
    assert.equal(dep.body.contractId, 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC');
    assert.equal(Object.hasOwn(dep.body, 'secretLeakField'), false);
    assert.equal(Object.hasOwn(dep.body, 'walletSeed'), false);
    assert.equal(Object.hasOwn(dep.body, '__proto__'), false);
    assert.equal(Object.hasOwn(dep.body, 'constructor'), false);
    assert.equal(dep.body.prefixedNote, '[REDACTED]');

    const state = await requestJson(baseUrl, '/api/vault/state');
    assert.equal(
      state.body.vault.contractId,
      'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    );
    assert.equal(state.body.vault.mode, 'testnet');
    assert.equal(state.body.deployment.txCount, 1);

    // Top-level JSON array must be rejected cleanly as null
    fs.writeFileSync(deploymentPath, '[{"contractId":"C..."}]', 'utf8');
    const arrayDep = await requestJson(baseUrl, '/api/deployment');
    assert.equal(arrayDep.status, 200);
    assert.equal(arrayDep.body, null);
  });

  it('GET /api/vault/state exposes exact vault, sessions, escrows, events, and services contract', async () => {
    const res = await requestJson(baseUrl, '/api/vault/state');
    assert.equal(res.status, 200);
    assert.equal(res.body.vault.balanceStroops, '5000000000');
    assert.equal(res.body.vault.reservedStroops, '0');
    assert.equal(res.body.vault.availableStroops, '5000000000');
    assert.equal(res.body.vault.tokenSymbol, 'XLM');
    assert.equal(res.body.sessions.length, 3);
    assert.equal(res.body.services.length, 3);
    assert.deepEqual(res.body.escrows, []);
    assert.deepEqual(res.body.events, []);
    assertBalanceInvariant(res.body.vault);
  });

  it('POST /api/services/:serviceId returns real HTTP 402 without receipt and rejects forged receipts', async () => {
    const noReceipt = await requestJson(baseUrl, '/api/services/risk-oracle', { method: 'POST' });
    assert.equal(noReceipt.status, 402);
    assert.equal(noReceipt.headers.get('x-payment-required'), 'true');
    assert.match(noReceipt.headers.get('www-authenticate') || '', /x402/i);
    assert.equal(noReceipt.body.error, 'PAYMENT_REQUIRED');
    assert.equal(noReceipt.body.x402.scheme, 'soroban-orbitvault');
    assert.equal(noReceipt.body.x402.network, 'stellar-testnet');
    assert.equal(noReceipt.body.x402.asset, 'XLM');
    assert.equal(noReceipt.body.x402.serviceId, 'risk-oracle');
    assert.equal(noReceipt.body.x402.priceStroops, '120000000');

    // Forged receipt must also be rejected with HTTP 402
    const forged = await requestJson(baseUrl, '/api/services/risk-oracle', {
      method: 'POST',
      headers: {
        'X-OrbitVault-Receipt': JSON.stringify({
          txHash: 'forged-hash-deadbeef',
          agentId: 'agent-alpha',
          amountStroops: '120000000',
          proofHash: '0'.repeat(64),
        }),
      },
    });
    assert.equal(forged.status, 402);
    assert.equal(forged.body.error, 'PAYMENT_REQUIRED');
  });

  it('POST /api/demo/pay executes HTTP 402 -> settlement -> HTTP 200 unlock with verifiable SHA-256 proof', async () => {
    const payRes = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: 'agent-alpha', serviceId: 'risk-oracle' },
    });

    assert.equal(payRes.status, 200);
    assert.equal(payRes.body.ok, true);
    assert.equal(payRes.body.blocked, false);
    assert.equal(payRes.body.http402Challenge.status, 402);
    assert.equal(payRes.body.http402Challenge.body.error, 'PAYMENT_REQUIRED');
    assert.equal(payRes.body.settlement.amountStroops, '120000000');
    assert.equal(payRes.body.state.vault.balanceStroops, '4880000000');
    assert.equal(payRes.body.state.vault.paymentCount, 1);
    assertBalanceInvariant(payRes.body.state.vault);

    // Recompute SHA-256 directly from returned canonical preimage and verify exact match
    const expectedHash = crypto
      .createHash('sha256')
      .update(payRes.body.serviceOutput.preimageUtf8, 'utf8')
      .digest('hex');
    assert.equal(payRes.body.serviceOutput.proofHash, expectedHash);
    assert.equal(payRes.body.settlement.proofHash, expectedHash);

    // Replaying the already-redeemed receiptHeader from /api/demo/pay MUST be rejected with HTTP 402!
    const replayAttempt = await requestJson(baseUrl, '/api/services/risk-oracle', {
      method: 'POST',
      headers: {
        'X-OrbitVault-Receipt': JSON.stringify(payRes.body.receiptHeader),
      },
    });
    assert.equal(replayAttempt.status, 402);
    assert.equal(replayAttempt.body.error, 'PAYMENT_REQUIRED');
    assert.match(replayAttempt.body.reason, /already been redeemed|replay/i);
  });

  it('enforces single-use receipt redemption and strict receipt field validation on POST /api/services/:serviceId', async () => {
    const engine = app.locals.engine;
    const service = engine.getService('risk-oracle');
    const deliverable = buildServiceDeliverable({
      serviceId: service.serviceId,
      agentId: 'agent-alpha',
      ledgerSequence: engine.currentLedger,
      contractId: engine.vault.contractId,
    });

    const settled = engine.payDirect({
      agentId: 'agent-alpha',
      recipient: service.recipient,
      amountStroops: service.priceStroops,
      serviceId: service.serviceId,
      memoHash: deliverable.proofHash,
      proofHash: deliverable.proofHash,
    });

    const validReceipt = {
      txHash: settled.receipt.txHash,
      agentId: settled.receipt.agentId,
      amountStroops: settled.receipt.amountStroops,
      proofHash: settled.receipt.proofHash,
    };

    // Adversarial invalid receipts must all be rejected with HTTP 402 without consuming validReceipt
    const invalidPayloads = [
      { label: 'array payload', header: JSON.stringify([validReceipt]) },
      { label: 'missing proofHash', header: JSON.stringify({ ...validReceipt, proofHash: undefined }) },
      { label: 'empty proofHash', header: JSON.stringify({ ...validReceipt, proofHash: '' }) },
      { label: 'wrong proofHash', header: JSON.stringify({ ...validReceipt, proofHash: 'f'.repeat(64) }) },
      { label: 'tampered amountStroops', header: JSON.stringify({ ...validReceipt, amountStroops: '1' }) },
      { label: 'wrong agentId', header: JSON.stringify({ ...validReceipt, agentId: 'agent-beta' }) },
      { label: 'proto txHash', header: JSON.stringify({ ...validReceipt, txHash: '__proto__' }) },
      { label: 'constructor txHash', header: JSON.stringify({ ...validReceipt, txHash: 'constructor' }) },
      { label: 'toString txHash', header: JSON.stringify({ ...validReceipt, txHash: 'toString' }) },
    ];

    for (const tc of invalidPayloads) {
      const res = await requestJson(baseUrl, '/api/services/risk-oracle', {
        method: 'POST',
        headers: { 'X-OrbitVault-Receipt': tc.header },
      });
      assert.equal(res.status, 402, `Expected HTTP 402 for ${tc.label}`);
      assert.equal(res.body.error, 'PAYMENT_REQUIRED');
    }

    // Cross-service receipt reuse (risk-oracle receipt submitted to market-brief) -> HTTP 402
    const crossService = await requestJson(baseUrl, '/api/services/market-brief', {
      method: 'POST',
      headers: { 'X-OrbitVault-Receipt': JSON.stringify(validReceipt) },
    });
    assert.equal(crossService.status, 402);

    // 1st valid redemption of fresh unredeemed receipt -> HTTP 200 unlock!
    const firstRedeem = await requestJson(baseUrl, '/api/services/risk-oracle', {
      method: 'POST',
      headers: { 'X-OrbitVault-Receipt': JSON.stringify(validReceipt) },
    });
    assert.equal(firstRedeem.status, 200);
    assert.equal(firstRedeem.body.ok, true);
    assert.equal(firstRedeem.body.verified, true);
    assert.equal(firstRedeem.body.proofHash, deliverable.proofHash);
    assert.equal(sha256Hex(firstRedeem.body.preimageUtf8), deliverable.proofHash);

    // 2nd replay of the exact same txHash -> HTTP 402 replay rejected!
    const secondReplay = await requestJson(baseUrl, '/api/services/risk-oracle', {
      method: 'POST',
      headers: { 'X-OrbitVault-Receipt': JSON.stringify(validReceipt) },
    });
    assert.equal(secondReplay.status, 402);
    assert.equal(secondReplay.body.error, 'PAYMENT_REQUIRED');
    assert.match(secondReplay.body.reason, /already been redeemed|replay/i);
  });

  it('canonicalizes Stellar G... address inputs and enforces strict string/boolean input validation on demo routes', async () => {
    const state = await requestJson(baseUrl, '/api/vault/state');
    const alphaAddress = state.body.sessions.find((s) => s.agentId === 'agent-alpha').address;

    // Passing G... address as agentId canonicalizes to "agent-alpha" before hashing deliverable
    const addrPay = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: alphaAddress, serviceId: 'market-brief' },
    });
    assert.equal(addrPay.status, 200);
    assert.equal(addrPay.body.settlement.agentId, 'agent-alpha');
    assert.equal(addrPay.body.serviceOutput.deliverable.requestedBy, 'agent-alpha');
    assert.equal(addrPay.body.settlement.proofHash, addrPay.body.serviceOutput.proofHash);
    assert.equal(sha256Hex(addrPay.body.serviceOutput.preimageUtf8), addrPay.body.serviceOutput.proofHash);

    // String "false" for tamperPreimage must NOT trigger tampering (strict tamperPreimage === true)
    const escrowNonBool = await requestJson(baseUrl, '/api/demo/escrow', {
      method: 'POST',
      body: { agentId: alphaAddress, serviceId: 'market-brief', tamperPreimage: 'false' },
    });
    assert.equal(escrowNonBool.status, 200);
    assert.equal(escrowNonBool.body.settled, true);
    assert.equal(escrowNonBool.body.refunded, false);

    // Non-string agentId/serviceId must return HTTP 400 INVALID_REQUEST across all demo endpoints
    const badPay = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: 123, serviceId: 'risk-oracle' },
    });
    assert.equal(badPay.status, 400);
    assert.equal(badPay.body.error, 'INVALID_REQUEST');

    const badEscrow = await requestJson(baseUrl, '/api/demo/escrow', {
      method: 'POST',
      body: { agentId: ['agent-alpha'], serviceId: 'risk-oracle' },
    });
    assert.equal(badEscrow.status, 400);
    assert.equal(badEscrow.body.error, 'INVALID_REQUEST');

    const badAttack = await requestJson(baseUrl, '/api/demo/attack', {
      method: 'POST',
      body: { agentId: { id: 'agent-alpha' }, attackType: 'runaway_cap' },
    });
    assert.equal(badAttack.status, 400);
    assert.equal(badAttack.body.error, 'INVALID_REQUEST');

    const badKillSwitch = await requestJson(baseUrl, '/api/demo/kill-switch', {
      method: 'POST',
      body: { action: 'revoke', agentId: 999 },
    });
    assert.equal(badKillSwitch.status, 400);
    assert.equal(badKillSwitch.body.error, 'INVALID_REQUEST');
  });

  it('POST /api/demo/pay returns HTTP 403 when policy rejects disallowed recipient with 0 funds lost', async () => {
    // agent-alpha is allowed [risk-oracle, market-brief], NOT contract-audit (20 XLM <= 25 XLM cap)
    const blocked = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: 'agent-alpha', serviceId: 'contract-audit' },
    });

    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.ok, false);
    assert.equal(blocked.body.blocked, true);
    assert.equal(blocked.body.errorCode, 12);
    assert.equal(blocked.body.errorName, 'RecipientNotAllowed');
    assert.equal(blocked.body.state.vault.balanceStroops, '5000000000');
    assert.equal(blocked.body.event.type, 'attack_blocked');
    assert.equal(blocked.body.event.errorCode, 12);
  });

  it('POST /api/demo/escrow settles atomically on valid SHA-256 preimage and unlocks deliverable', async () => {
    const res = await requestJson(baseUrl, '/api/demo/escrow', {
      method: 'POST',
      body: { agentId: 'agent-beta', serviceId: 'contract-audit', tamperPreimage: false },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.settled, true);
    assert.equal(res.body.refunded, false);
    assert.equal(res.body.verified, true);
    assert.equal(res.body.escrow.status, 'Settled');
    assert.equal(res.body.escrow.amountStroops, '200000000');
    assert.equal(res.body.expectedProofHash, res.body.submittedProofHash);
    assert.equal(
      sha256Hex(res.body.serviceOutput.preimageUtf8),
      res.body.expectedProofHash,
    );
    assert.equal(res.body.state.vault.balanceStroops, '4800000000');
    assert.equal(res.body.state.vault.reservedStroops, '0');
    assert.equal(res.body.state.vault.availableStroops, '4800000000');
    assert.equal(res.body.state.vault.escrowCount, 1);
    assertBalanceInvariant(res.body.state.vault);
  });

  it('POST /api/demo/escrow rejects tampered preimage with Error #18 InvalidPreimage and safely refunds vault', async () => {
    const res = await requestJson(baseUrl, '/api/demo/escrow', {
      method: 'POST',
      body: { agentId: 'agent-alpha', serviceId: 'risk-oracle', tamperPreimage: true },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.settled, false);
    assert.equal(res.body.refunded, true);
    assert.equal(res.body.blocked, true);
    assert.equal(res.body.errorCode, 18);
    assert.equal(res.body.errorName, 'InvalidPreimage');
    assert.notEqual(res.body.expectedProofHash, res.body.submittedProofHash);
    assert.equal(res.body.fundsLostStroops, '0');
    assert.equal(res.body.escrow.status, 'Refunded');
    assert.equal(res.body.state.vault.balanceStroops, '5000000000');
    assert.equal(res.body.state.vault.reservedStroops, '0');
    assert.equal(res.body.state.vault.availableStroops, '5000000000');
    assertBalanceInvariant(res.body.state.vault);
  });

  it('POST /api/demo/attack blocks all 4 canonical adversarial attack types with 0 funds lost', async () => {
    const cases = [
      { attackType: 'runaway_cap', code: 10, name: 'PerTxCapExceeded' },
      { attackType: 'window_exhaust', code: 11, name: 'WindowBudgetExceeded' },
      { attackType: 'rogue_recipient', code: 12, name: 'RecipientNotAllowed' },
      { attackType: 'frozen_vault', code: 3, name: 'VaultFrozen' },
    ];

    for (const tc of cases) {
      const res = await requestJson(baseUrl, '/api/demo/attack', {
        method: 'POST',
        body: { agentId: 'agent-alpha', attackType: tc.attackType },
      });

      assert.equal(res.status, 200, `attackType=${tc.attackType}`);
      assert.equal(res.body.blocked, true);
      assert.equal(res.body.errorCode, tc.code);
      assert.equal(res.body.errorName, tc.name);
      assert.equal(res.body.fundsLostStroops, '0');
      assert.equal(res.body.state.vault.balanceStroops, '5000000000');
      assert.equal(res.body.event.type, 'attack_blocked');
      assert.equal(res.body.event.errorCode, tc.code);
      assertBalanceInvariant(res.body.state.vault);
    }
  });

  it('POST /api/demo/kill-switch enforces session revoke/restore (#8) and global vault freeze/unfreeze (#3)', async () => {
    // 1. Revoke agent-alpha
    const revoke = await requestJson(baseUrl, '/api/demo/kill-switch', {
      method: 'POST',
      body: { action: 'revoke', agentId: 'agent-alpha' },
    });
    assert.equal(revoke.status, 200);
    assert.equal(revoke.body.event.type, 'kill_switch');

    const blockedRevoked = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: 'agent-alpha', serviceId: 'market-brief' },
    });
    assert.equal(blockedRevoked.status, 403);
    assert.equal(blockedRevoked.body.errorCode, 8);
    assert.equal(blockedRevoked.body.errorName, 'SessionRevoked');

    // 2. Restore agent-alpha -> payment succeeds again
    const restore = await requestJson(baseUrl, '/api/demo/kill-switch', {
      method: 'POST',
      body: { action: 'restore', agentId: 'agent-alpha' },
    });
    assert.equal(restore.status, 200);

    const paidAfterRestore = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: 'agent-alpha', serviceId: 'market-brief' },
    });
    assert.equal(paidAfterRestore.status, 200);
    assert.equal(paidAfterRestore.body.state.vault.balanceStroops, '4950000000');

    // 3. Global freeze -> blocks all agents (#3 VaultFrozen)
    const freeze = await requestJson(baseUrl, '/api/demo/kill-switch', {
      method: 'POST',
      body: { action: 'freeze' },
    });
    assert.equal(freeze.status, 200);
    assert.equal(freeze.body.state.vault.frozen, true);

    const blockedFrozen = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: 'agent-beta', serviceId: 'contract-audit' },
    });
    assert.equal(blockedFrozen.status, 403);
    assert.equal(blockedFrozen.body.errorCode, 3);
    assert.equal(blockedFrozen.body.errorName, 'VaultFrozen');

    // 4. Unfreeze -> agent-beta can transact again
    const unfreeze = await requestJson(baseUrl, '/api/demo/kill-switch', {
      method: 'POST',
      body: { action: 'unfreeze' },
    });
    assert.equal(unfreeze.status, 200);
    assert.equal(unfreeze.body.state.vault.frozen, false);

    const paidAfterUnfreeze = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: 'agent-beta', serviceId: 'contract-audit' },
    });
    assert.equal(paidAfterUnfreeze.status, 200);
    assert.equal(paidAfterUnfreeze.body.state.vault.balanceStroops, '4750000000');
  });

  it('POST /api/demo/reset restores clean sandbox state while preserving live deployments/testnet.json', async () => {
    fs.writeFileSync(
      deploymentPath,
      JSON.stringify({
        network: 'Stellar Testnet',
        contractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
        transactions: [],
        simulations: [],
      }),
      'utf8',
    );

    await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: { agentId: 'agent-alpha', serviceId: 'risk-oracle' },
    });
    await requestJson(baseUrl, '/api/demo/kill-switch', {
      method: 'POST',
      body: { action: 'freeze' },
    });

    const resetRes = await requestJson(baseUrl, '/api/demo/reset', { method: 'POST' });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.reset, true);
    assert.equal(resetRes.body.state.vault.balanceStroops, '5000000000');
    assert.equal(resetRes.body.state.vault.reservedStroops, '0');
    assert.equal(resetRes.body.state.vault.frozen, false);
    assert.equal(resetRes.body.state.vault.paymentCount, 0);
    assert.deepEqual(resetRes.body.state.events, []);
    assert.equal(
      resetRes.body.state.vault.contractId,
      'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    );
    assert.equal(fs.existsSync(deploymentPath), true);
  });

  it('returns clean JSON errors for invalid inputs, unknown routes, and malformed JSON bodies', async () => {
    const unknownSvc = await requestJson(baseUrl, '/api/services/non-existent', { method: 'POST' });
    assert.equal(unknownSvc.status, 404);
    assert.equal(unknownSvc.body.error, 'SERVICE_NOT_FOUND');

    const unknownRoute = await requestJson(baseUrl, '/api/does-not-exist');
    assert.equal(unknownRoute.status, 404);
    assert.equal(unknownRoute.body.error, 'NOT_FOUND');

    const badAttack = await requestJson(baseUrl, '/api/demo/attack', {
      method: 'POST',
      body: { agentId: 'agent-alpha', attackType: 'bogus_attack' },
    });
    assert.equal(badAttack.status, 400);

    const badKillSwitch = await requestJson(baseUrl, '/api/demo/kill-switch', {
      method: 'POST',
      body: { action: 'revoke' },
    });
    assert.equal(badKillSwitch.status, 400);

    const malformedJson = await requestJson(baseUrl, '/api/demo/pay', {
      method: 'POST',
      body: '{invalid-json',
    });
    assert.equal(malformedJson.status, 400);
    assert.equal(malformedJson.body.error, 'INVALID_JSON');
  });

  it('POST /api/demo/escrow returns HTTP 403 when policy rejects escrow creation and bounds event ring buffer', async () => {
    await requestJson(baseUrl, '/api/demo/kill-switch', {
      method: 'POST',
      body: { action: 'freeze' },
    });

    const blockedEscrow = await requestJson(baseUrl, '/api/demo/escrow', {
      method: 'POST',
      body: { agentId: 'agent-alpha', serviceId: 'risk-oracle' },
    });
    assert.equal(blockedEscrow.status, 403);
    assert.equal(blockedEscrow.body.blocked, true);
    assert.equal(blockedEscrow.body.errorCode, 3);
    assert.equal(blockedEscrow.body.errorName, 'VaultFrozen');
    assert.equal(blockedEscrow.body.state.vault.reservedStroops, '0');

    // Ring buffer caps cleanly at 100 events
    const engine = new OrbitVaultPolicyEngine();
    for (let i = 0; i < 120; i += 1) {
      engine.recordEvent({
        type: 'attack_blocked',
        agentId: 'agent-alpha',
        summary: `evt ${i}`,
      });
    }
    const snap = engine.getState();
    assert.equal(snap.events.length, 100);
    assert.equal(snap.events[0].id, 'evt-0120');
  });

  it('serves built SPA static assets and Express 5 fallback cleanly when webDistDir exists', async () => {
    const distDir = path.join(tempDir, 'web-dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body>OrbitVault SPA</body></html>',
      'utf8',
    );

    const spaApp = createGatewayApp({ deploymentPath, webDistDir: distDir, serveWeb: true });
    const spaServer = await new Promise((resolve) => {
      const s = spaApp.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const { port } = spaServer.address();
      const spaUrl = `http://127.0.0.1:${port}`;
      const htmlRes = await fetch(`${spaUrl}/dashboard/agents`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /OrbitVault SPA/);

      // API routes still return JSON 404 rather than index.html
      const api404 = await requestJson(spaUrl, '/api/unknown-spa-check');
      assert.equal(api404.status, 404);
      assert.equal(api404.body.error, 'NOT_FOUND');
    } finally {
      await new Promise((resolve) => spaServer.close(resolve));
    }
  });
});
