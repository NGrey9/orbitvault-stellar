import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import {
  DEFAULT_DEPLOYMENT_PATH,
  DEFAULT_REPO_ROOT,
  DEFAULT_RPC_URL,
  loadDeployment,
  probeSorobanRpc,
} from './deployment.js';
import {
  OrbitVaultPolicyEngine,
  PolicyError,
  formatStroopsToXlm,
  sha256Hex,
} from './policy-engine.js';
import { buildServiceDeliverable } from './services.js';

const DEFAULT_WEB_DIST_DIR = path.join(DEFAULT_REPO_ROOT, 'apps', 'web', 'dist');
const VALID_ATTACK_TYPES = new Set([
  'runaway_cap',
  'window_exhaust',
  'rogue_recipient',
  'frozen_vault',
]);
const VALID_KILL_SWITCH_ACTIONS = new Set(['revoke', 'restore', 'freeze', 'unfreeze']);

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function build402Challenge({ service, contractId, reason }) {
  return {
    status: 402,
    headers: {
      'WWW-Authenticate': `x402 scheme="soroban-orbitvault", network="stellar-testnet", asset="XLM", price="${service.priceStroops.toString()}"`,
      'X-Payment-Required': 'true',
    },
    body: {
      error: 'PAYMENT_REQUIRED',
      reason,
      x402: {
        scheme: 'soroban-orbitvault',
        network: 'stellar-testnet',
        contractId: contractId || null,
        asset: 'XLM',
        recipient: service.recipient,
        priceStroops: service.priceStroops.toString(),
        priceDisplay: service.priceDisplay,
        serviceId: service.serviceId,
      },
    },
  };
}

/**
 * Shared real x402 paywall evaluator used by both `POST /api/services/:serviceId`
 * and the internal HTTP 402 -> settlement -> HTTP 200 demo flow.
 */
function evaluateServicePaywall({ serviceId, receiptHeader, engine, deployment }) {
  const service = engine.getService(serviceId);
  if (!service) {
    return {
      status: 404,
      headers: {},
      body: {
        ok: false,
        error: 'SERVICE_NOT_FOUND',
        message: `Unknown x402 service "${serviceId}".`,
      },
    };
  }

  const contractId = deployment?.contractId || engine.vault.contractId || null;

  if (!receiptHeader) {
    return build402Challenge({
      service,
      contractId,
      reason: 'Missing X-OrbitVault-Receipt header. Settle via OrbitVault to unlock this x402 endpoint.',
    });
  }

  let parsedReceipt;
  if (typeof receiptHeader === 'string') {
    try {
      parsedReceipt = JSON.parse(receiptHeader);
    } catch {
      return build402Challenge({
        service,
        contractId,
        reason: 'Malformed X-OrbitVault-Receipt JSON header.',
      });
    }
  } else if (typeof receiptHeader === 'object') {
    parsedReceipt = receiptHeader;
  } else {
    return build402Challenge({
      service,
      contractId,
      reason: 'Invalid X-OrbitVault-Receipt header format.',
    });
  }

  const verification = engine.verifyReceipt(parsedReceipt, service);
  if (!verification.valid) {
    return build402Challenge({
      service,
      contractId,
      reason: verification.reason,
    });
  }

  const { record } = verification;
  const output = buildServiceDeliverable({
    serviceId: service.serviceId,
    agentId: record.agentId,
    ledgerSequence: record.ledger,
    contractId: record.contractId ?? contractId,
  });

  return {
    status: 200,
    headers: {
      'X-OrbitVault-Verified': 'true',
      'X-OrbitVault-Proof-Hash': output.proofHash,
    },
    body: {
      ok: true,
      verified: true,
      serviceId: service.serviceId,
      serviceName: service.name,
      receipt: {
        txHash: record.txHash,
        agentId: record.agentId,
        amountStroops: record.amountStroops,
        amountDisplay: record.amountDisplay,
        proofHash: output.proofHash,
      },
      deliverable: output.deliverable,
      preimageUtf8: output.preimageUtf8,
      proofHash: output.proofHash,
      hashAlgorithm: output.hashAlgorithm,
    },
  };
}

/**
 * Factory creating a clean, self-contained Express 5 x402 Paywall Gateway app.
 * Exported for both production startup (`server.js`) and zero-port-conflict tests.
 */
export function createGatewayApp({
  deploymentPath = DEFAULT_DEPLOYMENT_PATH,
  webDistDir = DEFAULT_WEB_DIST_DIR,
  serveWeb = true,
  rpcUrl = DEFAULT_RPC_URL,
} = {}) {
  const app = express();
  const getDeployment = () => loadDeployment(deploymentPath);
  const engine = new OrbitVaultPolicyEngine({ deployment: getDeployment() });

  app.locals.engine = engine;
  app.locals.getDeployment = getDeployment;

  app.use(cors());
  app.use(express.json({ limit: '64kb' }));

  // 1. Health endpoint (+ optional live Soroban RPC health probe)
  app.get('/api/health', async (req, res) => {
    const deployment = getDeployment();
    engine.syncDeployment(deployment);
    const contractId = deployment?.contractId || null;
    const payload = {
      ok: true,
      mode: contractId ? 'testnet' : 'local',
      contractId,
      network: deployment?.network || 'Stellar Testnet',
      rpcUrl: deployment?.rpcUrl || rpcUrl,
      timestamp: new Date().toISOString(),
    };

    if (req.query.probeRpc === 'true') {
      payload.rpcStatus = await probeSorobanRpc(payload.rpcUrl);
    }

    res.json(payload);
  });

  // 2. Live Testnet deployment metadata (null if not yet deployed)
  app.get('/api/deployment', (_req, res) => {
    const deployment = getDeployment();
    engine.syncDeployment(deployment);
    res.json(deployment);
  });

  // 3. Full vault, delegated sessions, escrows, telemetry events, and x402 services
  app.get('/api/vault/state', (_req, res) => {
    const deployment = getDeployment();
    res.json(engine.getState(deployment));
  });

  // 4. Real HTTP 402 Paywall for x402 metered services
  app.post('/api/services/:serviceId', (req, res) => {
    const deployment = getDeployment();
    engine.syncDeployment(deployment);
    const receiptHeader = req.get('X-OrbitVault-Receipt') || null;
    const outcome = evaluateServicePaywall({
      serviceId: req.params.serviceId,
      receiptHeader,
      engine,
      deployment,
    });

    for (const [headerName, headerValue] of Object.entries(outcome.headers)) {
      res.setHeader(headerName, headerValue);
    }
    res.status(outcome.status).json(outcome.body);
  });

  // 5. Interactive x402 pay flow: HTTP 402 challenge -> Policy check -> Settlement -> HTTP 200 unlock
  app.post('/api/demo/pay', (req, res) => {
    const deployment = getDeployment();
    engine.syncDeployment(deployment);
    const { agentId, serviceId } = req.body || {};

    if (!isNonEmptyString(agentId) || !isNonEmptyString(serviceId)) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_REQUEST',
        reason: 'Both agentId and serviceId must be non-empty strings.',
      });
    }

    const trimmedAgentId = agentId.trim();
    const trimmedServiceId = serviceId.trim();
    const service = engine.getService(trimmedServiceId);
    if (!service) {
      return res.status(404).json({
        ok: false,
        error: 'SERVICE_NOT_FOUND',
        reason: `Unknown x402 service "${trimmedServiceId}".`,
      });
    }

    // Step 1: Real HTTP 402 payment challenge (no receipt)
    const challenge = evaluateServicePaywall({
      serviceId: service.serviceId,
      receiptHeader: null,
      engine,
      deployment,
    });

    const resolvedSession = engine.findSession(trimmedAgentId);
    const canonicalAgentId = resolvedSession ? resolvedSession.agentId : trimmedAgentId;
    const contractId = deployment?.contractId || engine.vault.contractId || null;
    const plannedDeliverable = buildServiceDeliverable({
      serviceId: service.serviceId,
      agentId: canonicalAgentId,
      ledgerSequence: engine.currentLedger,
      contractId,
    });

    // Step 2: OrbitVault policy enforcement & atomic settlement
    let settlementResult;
    try {
      settlementResult = engine.payDirect({
        agentId: canonicalAgentId,
        recipient: service.recipient,
        amountStroops: service.priceStroops,
        serviceId: service.serviceId,
        memoHash: plannedDeliverable.proofHash,
        proofHash: plannedDeliverable.proofHash,
      });
    } catch (err) {
      if (err instanceof PolicyError) {
        const event = engine.recordEvent({
          type: 'attack_blocked',
          agentId: canonicalAgentId,
          serviceId: service.serviceId,
          amountStroops: service.priceStroops,
          status: 'blocked',
          errorCode: err.code,
          errorName: err.errorName,
          summary: `Policy rejected ${canonicalAgentId} -> ${service.serviceId} (${formatStroopsToXlm(service.priceStroops)}): ${err.sorobanError} ${err.errorName}`,
        });
        return res.status(403).json({
          ok: false,
          blocked: true,
          errorCode: err.code,
          errorName: err.errorName,
          sorobanError: err.sorobanError,
          reason: err.reason,
          x402Challenge: challenge.body.x402,
          http402Challenge: {
            status: challenge.status,
            headers: challenge.headers,
            body: challenge.body,
          },
          state: engine.getState(deployment),
          event,
        });
      }
      throw err;
    }

    // Step 3: Unlock x402 service via real X-OrbitVault-Receipt verification (HTTP 200)
    const receiptHeader = {
      txHash: settlementResult.receipt.txHash,
      agentId: settlementResult.receipt.agentId,
      amountStroops: settlementResult.receipt.amountStroops,
      proofHash: settlementResult.receipt.proofHash,
    };

    const unlock = evaluateServicePaywall({
      serviceId: service.serviceId,
      receiptHeader: JSON.stringify(receiptHeader),
      engine,
      deployment,
    });

    if (unlock.status !== 200) {
      return res.status(500).json({
        ok: false,
        error: 'UNLOCK_VERIFICATION_FAILED',
        reason: unlock.body?.reason || 'Failed to verify newly settled receipt.',
      });
    }

    return res.status(200).json({
      ok: true,
      blocked: false,
      txHash: settlementResult.receipt.txHash,
      proofHash: unlock.body.proofHash,
      deliverableHash: unlock.body.proofHash,
      deliverable: unlock.body.deliverable,
      x402Challenge: challenge.body.x402,
      http402Challenge: {
        status: challenge.status,
        headers: challenge.headers,
        body: challenge.body,
      },
      settlement: settlementResult.receipt,
      receiptHeader,
      serviceOutput: unlock.body,
      state: engine.getState(deployment),
      event: settlementResult.event,
    });
  });

  // 6. SHA-256 hash-locked x402 delivery escrow flow (valid settlement OR tampered preimage rejection + safe refund)
  app.post('/api/demo/escrow', (req, res) => {
    const deployment = getDeployment();
    engine.syncDeployment(deployment);
    const { agentId, serviceId, tamperPreimage = false } = req.body || {};

    if (!isNonEmptyString(agentId) || !isNonEmptyString(serviceId)) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_REQUEST',
        reason: 'Both agentId and serviceId must be non-empty strings.',
      });
    }

    const trimmedAgentId = agentId.trim();
    const trimmedServiceId = serviceId.trim();
    const service = engine.getService(trimmedServiceId);
    if (!service) {
      return res.status(404).json({
        ok: false,
        error: 'SERVICE_NOT_FOUND',
        reason: `Unknown x402 service "${trimmedServiceId}".`,
      });
    }

    const resolvedSession = engine.findSession(trimmedAgentId);
    const canonicalAgentId = resolvedSession ? resolvedSession.agentId : trimmedAgentId;
    const contractId = deployment?.contractId || engine.vault.contractId || null;
    const output = buildServiceDeliverable({
      serviceId: service.serviceId,
      agentId: canonicalAgentId,
      ledgerSequence: engine.currentLedger,
      contractId,
    });
    const taskHash = sha256Hex(
      `orbitvault:escrow:task:${canonicalAgentId}:${service.serviceId}:${engine.currentLedger}:${engine.vault.escrowCount + 1}`,
    );

    const balanceBefore = engine.vault.balance;
    const reservedBefore = engine.vault.reservedBalance;

    // Step 1: Lock funds into SHA-256 hash-locked escrow under full policy guardrails
    let created;
    try {
      created = engine.createEscrow({
        agentId: canonicalAgentId,
        provider: service.recipient,
        amountStroops: service.priceStroops,
        taskHash,
        expectedProofHash: output.proofHash,
        deadlineLedger: engine.currentLedger + 1,
        serviceId: service.serviceId,
      });
    } catch (err) {
      if (err instanceof PolicyError) {
        const event = engine.recordEvent({
          type: 'attack_blocked',
          agentId: canonicalAgentId,
          serviceId: service.serviceId,
          amountStroops: service.priceStroops,
          status: 'blocked',
          errorCode: err.code,
          errorName: err.errorName,
          summary: `Escrow creation blocked for ${canonicalAgentId} -> ${service.serviceId}: ${err.sorobanError} ${err.errorName}`,
        });
        return res.status(403).json({
          ok: false,
          blocked: true,
          errorCode: err.code,
          errorName: err.errorName,
          sorobanError: err.sorobanError,
          reason: err.reason,
          state: engine.getState(deployment),
          event,
        });
      }
      throw err;
    }

    // Step 2A: Tampered deliverable preimage -> Error::InvalidPreimage (#18) -> safe deadline refund
    if (tamperPreimage === true) {
      const tamperedPreimage = `${output.preimageUtf8}::TAMPERED_PAYLOAD`;
      const submittedProofHash = sha256Hex(tamperedPreimage);
      let preimageError = null;

      try {
        engine.settleEscrowByPreimage({
          provider: service.recipient,
          escrowId: created.escrowId,
          preimage: tamperedPreimage,
        });
      } catch (err) {
        preimageError = err;
      }

      if (!(preimageError instanceof PolicyError)) {
        throw new Error('Expected tampered preimage verification to throw PolicyError.');
      }

      const rejectEvent = engine.recordEvent({
        type: 'attack_blocked',
        agentId: canonicalAgentId,
        serviceId: service.serviceId,
        amountStroops: service.priceStroops,
        status: 'blocked',
        errorCode: preimageError.code,
        errorName: preimageError.errorName,
        proofHash: submittedProofHash,
        summary: `BLOCKED [${preimageError.sorobanError} ${preimageError.errorName}]: Tampered deliverable SHA-256 did not match escrow #${created.escrowId}; unlocking refund`,
      });

      // Advance past deadline_ledger and execute permissionless refund back to available balance
      engine.advanceLedger(2);
      const refunded = engine.refundEscrow(created.escrowId);
      const fundsLost =
        balanceBefore - engine.vault.balance + (engine.vault.reservedBalance - reservedBefore);

      return res.status(200).json({
        ok: true,
        settled: false,
        refunded: true,
        blocked: true,
        verified: false,
        errorCode: preimageError.code,
        errorName: preimageError.errorName,
        sorobanError: preimageError.sorobanError,
        reason: preimageError.reason,
        proofHash: output.proofHash,
        deliverableHash: submittedProofHash,
        expectedProofHash: output.proofHash,
        submittedProofHash,
        txHash: refunded.escrow.settlementTxHash,
        fundsLostStroops: fundsLost.toString(),
        fundsLostDisplay: formatStroopsToXlm(fundsLost),
        escrow: refunded.escrow,
        state: engine.getState(deployment),
        event: refunded.event,
        events: [created.event, rejectEvent, refunded.event],
      });
    }

    // Step 2B: Valid deliverable preimage -> atomic SHA-256 verification & provider settlement
    const settled = engine.settleEscrowByPreimage({
      provider: service.recipient,
      escrowId: created.escrowId,
      preimage: output.preimageUtf8,
    });

    return res.status(200).json({
      ok: true,
      settled: true,
      refunded: false,
      blocked: false,
      verified: true,
      txHash: settled.escrow.settlementTxHash,
      proofHash: output.proofHash,
      deliverableHash: settled.digest,
      deliverable: output.deliverable,
      expectedProofHash: output.proofHash,
      submittedProofHash: settled.digest,
      escrow: settled.escrow,
      serviceOutput: {
        ok: true,
        verified: true,
        serviceId: service.serviceId,
        serviceName: service.name,
        deliverable: output.deliverable,
        preimageUtf8: output.preimageUtf8,
        proofHash: output.proofHash,
        hashAlgorithm: output.hashAlgorithm,
      },
      state: engine.getState(deployment),
      event: settled.event,
      events: [created.event, settled.event],
    });
  });

  // 7. Adversarial attack simulator
  app.post('/api/demo/attack', (req, res) => {
    const deployment = getDeployment();
    engine.syncDeployment(deployment);
    const { agentId, attackType } = req.body || {};

    if (!isNonEmptyString(agentId) || typeof attackType !== 'string' || !VALID_ATTACK_TYPES.has(attackType)) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_REQUEST',
        reason:
          'Provide non-empty string agentId and attackType ("runaway_cap" | "window_exhaust" | "rogue_recipient" | "frozen_vault").',
      });
    }

    try {
      const result = engine.simulateAttack({ agentId: agentId.trim(), attackType });
      return res.status(200).json({
        ...result,
        state: engine.getState(deployment),
      });
    } catch (err) {
      if (err instanceof PolicyError && err.errorName === 'SessionNotFound') {
        return res.status(404).json({
          ok: false,
          errorCode: err.code,
          errorName: err.errorName,
          reason: err.reason,
        });
      }
      throw err;
    }
  });

  // 8. Instant kill-switch (per-agent session revoke/restore + global vault freeze/unfreeze)
  app.post('/api/demo/kill-switch', (req, res) => {
    const deployment = getDeployment();
    engine.syncDeployment(deployment);
    const { action, agentId = null } = req.body || {};

    if (typeof action !== 'string' || !VALID_KILL_SWITCH_ACTIONS.has(action)) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_REQUEST',
        reason: 'action must be one of: "revoke", "restore", "freeze", "unfreeze".',
      });
    }

    let event;
    let resolvedAgentId = null;
    if (action === 'freeze' || action === 'unfreeze') {
      const frozen = action === 'freeze';
      engine.setFrozen(frozen);
      event = engine.recordEvent({
        type: 'kill_switch',
        agentId: null,
        serviceId: null,
        amountStroops: 0n,
        status: frozen ? 'frozen' : 'active',
        summary: frozen
          ? 'EMERGENCY CIRCUIT BREAKER ENGAGED: Global vault freeze active'
          : 'Global vault freeze lifted; delegated agent sessions resumed',
      });
    } else {
      if (!isNonEmptyString(agentId)) {
        return res.status(400).json({
          ok: false,
          error: 'INVALID_REQUEST',
          reason: `Non-empty string agentId is required for kill-switch action "${action}".`,
        });
      }
      try {
        const session =
          action === 'revoke'
            ? engine.revokeSession(agentId.trim())
            : engine.restoreSession(agentId.trim());
        resolvedAgentId = session.agentId;
        event = engine.recordEvent({
          type: 'kill_switch',
          agentId: session.agentId,
          serviceId: null,
          amountStroops: 0n,
          status: session.revoked ? 'revoked' : 'active',
          summary: session.revoked
            ? `KILL-SWITCH TRIGGERED: Delegated session "${session.name}" immediately revoked`
            : `Delegated session "${session.name}" restored by vault owner`,
        });
      } catch (err) {
        if (err instanceof PolicyError && err.errorName === 'SessionNotFound') {
          return res.status(404).json({
            ok: false,
            errorCode: err.code,
            errorName: err.errorName,
            reason: err.reason,
          });
        }
        throw err;
      }
    }

    return res.status(200).json({
      ok: true,
      action,
      agentId: resolvedAgentId,
      state: engine.getState(deployment),
      event,
    });
  });

  // 9. Reset local interactive sandbox state (preserves live deployments/testnet.json!)
  app.post('/api/demo/reset', (_req, res) => {
    const deployment = getDeployment();
    engine.reset(deployment);
    return res.status(200).json({
      ok: true,
      reset: true,
      state: engine.getState(deployment),
    });
  });

  // JSON 404 for unknown /api/* routes
  app.use('/api', (req, res) => {
    res.status(404).json({
      ok: false,
      error: 'NOT_FOUND',
      path: req.originalUrl,
    });
  });

  // Optional static SPA serving when apps/web/dist is built (single-port judge mode)
  const indexHtmlPath = path.join(webDistDir, 'index.html');
  if (serveWeb && fs.existsSync(indexHtmlPath)) {
    app.use(express.static(webDistDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) {
        return next();
      }
      return res.sendFile(indexHtmlPath);
    });
  }

  // Clean JSON error handler (handles malformed JSON payloads gracefully)
  app.use((err, _req, res, _next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      return res.status(400).json({
        ok: false,
        error: 'INVALID_JSON',
        reason: 'Request body must be valid JSON.',
      });
    }
    return res.status(500).json({
      ok: false,
      error: 'INTERNAL_ERROR',
      reason: err?.message || 'Unexpected gateway error.',
    });
  });

  return app;
}
