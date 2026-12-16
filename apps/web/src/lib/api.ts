import {
  buildStellarExpertContractUrl,
  buildStellarExpertTxUrl,
  formatXlm,
  isSafeExplorerUrl,
  parseStroops,
} from './format';
import type {
  AgentSessionView,
  AttackType,
  DemoActionResult,
  DeploymentProof,
  DeploymentTransactionProof,
  EscrowStatus,
  EscrowView,
  KillSwitchAction,
  ServiceCatalogItem,
  SimulatedRejectionProof,
  TelemetryEvent,
  TelemetryEventCategory,
  TelemetrySeverity,
  VaultStateResponse,
  VaultSummary,
  X402ChallengeView,
} from './types';

export const SOROBAN_ERRORS: Record<number, string> = {
  1: 'AlreadyInitialized',
  2: 'NotInitialized',
  3: 'VaultFrozen',
  4: 'InvalidAmount',
  5: 'InvalidPolicy',
  6: 'AllowlistTooLarge',
  7: 'SessionNotFound',
  8: 'SessionRevoked',
  9: 'SessionExpired',
  10: 'PerTxCapExceeded',
  11: 'WindowBudgetExceeded',
  12: 'RecipientNotAllowed',
  13: 'InsufficientBalance',
  14: 'EscrowNotFound',
  15: 'EscrowNotOpen',
  16: 'DeadlinePassed',
  17: 'DeadlineNotReached',
  18: 'InvalidPreimage',
  19: 'Unauthorized',
  20: 'MathOverflow',
};

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as JsonRecord;
  }
  return {};
}

function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  return fallback;
}

function asOptionalString(value: unknown): string | undefined {
  const str = asString(value).trim();
  return str.length > 0 ? str : undefined;
}

function asNumber(value: unknown, fallback = 0): number {
  const parsed = asOptionalNumber(value);
  return parsed !== undefined ? parsed : fallback;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed !== '') {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return undefined;
}

function asStroopString(value: unknown, fallback = '0'): string {
  if (value === undefined || value === null) {
    return fallback;
  }
  return parseStroops(asString(value, fallback)).toString();
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => asString(item)).filter((item) => item.length > 0);
}

function normalizeX402Challenge(raw: unknown): X402ChallengeView | undefined {
  const r = asRecord(raw);
  if (Object.keys(r).length === 0) {
    return undefined;
  }
  const priceStroops = asStroopString(r.priceStroops ?? r.price_stroops ?? r.amountStroops);
  return {
    scheme: asString(r.scheme, 'soroban-orbitvault'),
    network: asString(r.network, 'stellar-testnet'),
    contractId: asOptionalString(r.contractId ?? r.contract_id) ?? null,
    asset: asString(r.asset, 'XLM'),
    recipient: asString(r.recipient),
    priceStroops,
    priceDisplay: asString(r.priceDisplay ?? r.price_display, formatXlm(priceStroops)),
    serviceId: asString(r.serviceId ?? r.service_id),
  };
}

function classifyEvent(
  type: string,
  errorCode?: number,
  status?: string,
): {
  category: TelemetryEventCategory;
  severity: TelemetrySeverity;
} {
  const lower = type.toLowerCase();
  const lowerStatus = (status ?? '').toLowerCase();
  if (
    lower.includes('attack') ||
    lower.includes('block') ||
    lower.includes('reject') ||
    lower.includes('tamper') ||
    typeof errorCode === 'number'
  ) {
    return { category: 'attack', severity: 'error' };
  }
  if (
    lower.includes('revoke') ||
    lower.includes('restore') ||
    lower.includes('freeze') ||
    lower.includes('kill')
  ) {
    const isAlertState =
      lower.includes('revoke') ||
      lower.includes('freeze') ||
      lowerStatus === 'frozen' ||
      lowerStatus === 'revoked';
    return {
      category: 'kill_switch',
      severity: isAlertState ? 'warning' : 'info',
    };
  }
  if (lower.includes('escrow')) {
    return {
      category: 'escrow',
      severity: lower.includes('refund') || lowerStatus === 'refunded' ? 'warning' : 'success',
    };
  }
  if (lower.includes('pay') || lower.includes('settle') || lower.includes('x402')) {
    return { category: 'payment', severity: 'success' };
  }
  return { category: 'system', severity: 'info' };
}

function humanizeEventTitle(type: string, errorName?: string): string {
  switch (type.toLowerCase()) {
    case 'payment':
      return 'x402 Payment Settled';
    case 'escrow_created':
      return 'SHA-256 Escrow Hash-Locked';
    case 'escrow_settled':
      return 'SHA-256 Escrow Settled';
    case 'escrow_refunded':
      return 'Escrow Refunded Safely';
    case 'attack_blocked':
      return errorName ? `Policy Shield Blocked (${errorName})` : 'Policy Shield Blocked Attack';
    case 'kill_switch':
      return 'Kill-Switch Triggered';
    default:
      return type.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
  }
}

function normalizeEvent(raw: unknown, index: number): TelemetryEvent {
  const r = asRecord(raw);
  const type = asString(r.type ?? r.kind ?? r.action, 'system');
  const errorCode = asOptionalNumber(r.errorCode ?? r.error_code);
  const status = asOptionalString(r.status);
  const derived = classifyEvent(type, errorCode, status);

  const rawSeverity = asOptionalString(r.severity)?.toLowerCase();
  const severity: TelemetrySeverity =
    rawSeverity === 'success' ||
    rawSeverity === 'warning' ||
    rawSeverity === 'error' ||
    rawSeverity === 'info'
      ? rawSeverity
      : derived.severity;

  const txHash = asOptionalString(r.txHash ?? r.tx_hash);
  const candidateUrl = asOptionalString(r.explorerUrl ?? r.explorer_url);
  const explorerUrl =
    candidateUrl && isSafeExplorerUrl(candidateUrl) ? candidateUrl : undefined;

  const errorName =
    asOptionalString(r.errorName ?? r.error_name) ??
    (typeof errorCode === 'number' ? SOROBAN_ERRORS[errorCode] : undefined);

  const rawAmount = r.amountStroops ?? r.amount_stroops;
  const parsedAmount =
    rawAmount !== undefined && rawAmount !== null ? asStroopString(rawAmount) : undefined;

  return {
    id: asString(r.id, `evt-${index}-${asString(r.timestamp, String(Date.now()))}`),
    timestamp: asString(r.timestamp ?? r.createdAt ?? r.created_at, new Date().toISOString()),
    type,
    category: derived.category,
    severity,
    title: asOptionalString(r.title ?? r.label) ?? humanizeEventTitle(type, errorName),
    message: asString(r.message ?? r.summary ?? r.reason ?? r.detail, ''),
    agentId: asOptionalString(r.agentId ?? r.agent_id),
    serviceId: asOptionalString(r.serviceId ?? r.service_id),
    amountStroops: parsedAmount && parsedAmount !== '0' ? parsedAmount : undefined,
    txHash,
    explorerUrl,
    proofHash: asOptionalString(r.proofHash ?? r.proof_hash ?? r.expectedProofHash),
    deliverableHash: asOptionalString(r.deliverableHash ?? r.deliverable_hash),
    preimage: asOptionalString(r.preimage),
    errorCode,
    errorName,
    deliverable: r.deliverable ?? r.payload ?? r.output,
    x402Challenge: normalizeX402Challenge(r.x402Challenge ?? r.x402),
  };
}

function normalizeService(raw: unknown, index: number): ServiceCatalogItem {
  const r = asRecord(raw);
  const serviceId = asString(r.serviceId ?? r.id, `service-${index}`);
  const priceStroops = asStroopString(r.priceStroops ?? r.price_stroops ?? r.price);
  return {
    serviceId,
    name: asString(r.name ?? r.title, serviceId),
    description: asString(r.description, ''),
    category: asString(r.category, 'x402 Oracle'),
    recipient: asString(r.recipient ?? r.providerAddress ?? r.provider ?? r.address),
    priceStroops,
    priceDisplay: asString(r.priceDisplay ?? r.price_display, formatXlm(priceStroops)),
    endpoint: asString(r.endpoint, `/api/services/${serviceId}`),
  };
}

function normalizeSession(
  raw: unknown,
  services: ServiceCatalogItem[],
  index: number,
): AgentSessionView {
  const r = asRecord(raw);
  const agentId = asString(r.agentId ?? r.id, `agent-${index}`);
  const allowedRecipients = asStringArray(r.allowedRecipients ?? r.allowed_recipients);
  const explicitServiceIds = asStringArray(r.allowedServiceIds ?? r.allowed_service_ids);

  const allowedServiceIds =
    explicitServiceIds.length > 0
      ? explicitServiceIds
      : services
          .filter(
            (svc) =>
              allowedRecipients.includes(svc.recipient) ||
              allowedRecipients.includes(svc.serviceId),
          )
          .map((svc) => svc.serviceId);

  const revoked =
    typeof r.revoked === 'boolean'
      ? r.revoked
      : typeof r.active === 'boolean'
        ? !r.active
        : asString(r.status).toLowerCase() === 'revoked';

  return {
    agentId,
    name: asString(r.name ?? r.label, agentId),
    role: asString(r.role ?? r.description ?? r.specialty, 'Autonomous Agent'),
    address: asString(r.address ?? r.publicKey ?? r.agentAddress),
    perTxCapStroops: asStroopString(r.perTxCapStroops ?? r.per_tx_cap ?? r.perTxCap),
    windowCapStroops: asStroopString(r.windowCapStroops ?? r.window_cap ?? r.windowCap),
    windowSpentStroops: asStroopString(r.windowSpentStroops ?? r.window_spent ?? r.windowSpent),
    windowLedgers: asNumber(r.windowLedgers ?? r.window_ledgers, 100),
    expiresAtLedger: asNumber(r.expiresAtLedger ?? r.expires_at_ledger, 999_999),
    allowedRecipients,
    allowedServiceIds,
    revoked,
  };
}

function normalizeEscrow(raw: unknown, index: number): EscrowView {
  const r = asRecord(raw);
  const rawStatus = asString(r.status, 'Open').toLowerCase();
  const status: EscrowStatus =
    rawStatus === 'settled' ? 'Settled' : rawStatus === 'refunded' ? 'Refunded' : 'Open';
  return {
    escrowId: (r.escrowId ?? r.id ?? index + 1) as number | string,
    agentId: asString(r.agentId ?? r.agent_id ?? r.agent),
    serviceId: asOptionalString(r.serviceId ?? r.service_id),
    provider: asString(r.provider ?? r.recipient),
    amountStroops: asStroopString(r.amountStroops ?? r.amount_stroops ?? r.amount),
    taskHash: asString(r.taskHash ?? r.task_hash),
    expectedProofHash: asString(r.expectedProofHash ?? r.expected_proof_hash ?? r.proofHash),
    preimage: asOptionalString(r.preimage),
    deadlineLedger: asOptionalNumber(r.deadlineLedger ?? r.deadline_ledger),
    status,
    txHash: asOptionalString(r.txHash ?? r.tx_hash),
    createdAt: asOptionalString(r.createdAt ?? r.created_at),
    settledAt: asOptionalString(r.settledAt ?? r.settled_at),
  };
}

export function normalizeVaultState(raw: unknown): VaultStateResponse {
  const r = asRecord(raw);
  const v = asRecord(r.vault);

  const balanceStroops = asStroopString(v.balanceStroops ?? v.balance_stroops ?? v.balance);
  const reservedStroops = asStroopString(v.reservedStroops ?? v.reserved_stroops ?? v.reserved);
  const computedAvailable = (parseStroops(balanceStroops) - parseStroops(reservedStroops)).toString();
  const availableStroops =
    v.availableStroops !== undefined || v.available_stroops !== undefined
      ? asStroopString(v.availableStroops ?? v.available_stroops)
      : computedAvailable;

  const vault: VaultSummary = {
    contractId: asOptionalString(v.contractId ?? v.contract_id) ?? null,
    network: asString(v.network, 'Stellar Testnet'),
    tokenSymbol: asString(v.tokenSymbol ?? v.token_symbol, 'XLM'),
    balanceStroops,
    reservedStroops,
    availableStroops,
    frozen: Boolean(v.frozen),
    paymentCount: asNumber(v.paymentCount ?? v.payment_count, 0),
    escrowCount: asNumber(v.escrowCount ?? v.escrow_count, 0),
    owner: asOptionalString(v.owner),
    tokenId: asOptionalString(v.tokenId ?? v.token_id),
    currentLedger: asOptionalNumber(v.currentLedger ?? v.current_ledger),
  };

  const services = Array.isArray(r.services)
    ? r.services.map((item, idx) => normalizeService(item, idx))
    : [];
  const sessions = Array.isArray(r.sessions)
    ? r.sessions.map((item, idx) => normalizeSession(item, services, idx))
    : [];
  const escrows = Array.isArray(r.escrows)
    ? r.escrows.map((item, idx) => normalizeEscrow(item, idx))
    : [];
  const events = Array.isArray(r.events)
    ? r.events.map((item, idx) => normalizeEvent(item, idx))
    : [];

  return { vault, sessions, escrows, events, services };
}

export function normalizeDeployment(raw: unknown): DeploymentProof | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = asRecord(raw);
  const contractId = asOptionalString(r.contractId ?? r.contract_id);
  if (!contractId) {
    return null;
  }

  const candidateContractUrl = asOptionalString(
    r.contractUrl ?? r.contract_url ?? r.explorerUrl ?? r.contractExplorerUrl,
  );
  const contractUrl =
    candidateContractUrl && isSafeExplorerUrl(candidateContractUrl)
      ? candidateContractUrl
      : (buildStellarExpertContractUrl(contractId) ?? '');

  const tokenId =
    asOptionalString(
      r.tokenSacId ?? r.tokenId ?? r.token_id ?? r.nativeSacId ?? r.xlmSacId ?? r.tokenAddress,
    ) ?? null;
  const candidateTokenUrl = asOptionalString(r.tokenUrl ?? r.token_url);
  const tokenUrl =
    candidateTokenUrl && isSafeExplorerUrl(candidateTokenUrl)
      ? candidateTokenUrl
      : tokenId
        ? buildStellarExpertContractUrl(tokenId)
        : null;

  const transactions: DeploymentTransactionProof[] = [];
  const rawTxs = r.transactions ?? r.verifiedTransactions ?? r.txs;

  if (Array.isArray(rawTxs)) {
    for (const item of rawTxs) {
      const tx = asRecord(item);
      const txHash = asOptionalString(tx.txHash ?? tx.hash ?? tx.tx_hash);
      if (!txHash) {
        continue;
      }
      const rawUrl = asOptionalString(tx.explorerUrl ?? tx.explorer_url ?? tx.url);
      const explorerUrl =
        rawUrl && isSafeExplorerUrl(rawUrl)
          ? rawUrl
          : (buildStellarExpertTxUrl(txHash) ?? '');
      transactions.push({
        label: asString(tx.label ?? tx.name ?? tx.action, 'Contract Call'),
        action: asString(tx.action ?? tx.method ?? tx.label, 'invoke'),
        txHash,
        explorerUrl,
        status: asString(tx.status, 'CONFIRMED'),
        ledger: asOptionalNumber(tx.ledger),
        details: asOptionalString(tx.details ?? tx.summary),
      });
    }
  } else if (rawTxs && typeof rawTxs === 'object') {
    for (const [key, val] of Object.entries(asRecord(rawTxs))) {
      if (typeof val === 'string') {
        const explorerUrl = buildStellarExpertTxUrl(val) ?? '';
        transactions.push({
          label: key,
          action: key,
          txHash: val,
          explorerUrl,
          status: 'CONFIRMED',
        });
      } else {
        const tx = asRecord(val);
        const txHash = asOptionalString(tx.txHash ?? tx.hash ?? tx.tx_hash);
        if (!txHash) {
          continue;
        }
        const rawUrl = asOptionalString(tx.explorerUrl ?? tx.explorer_url ?? tx.url);
        transactions.push({
          label: asString(tx.label ?? tx.name, key),
          action: asString(tx.action ?? tx.method, key),
          txHash,
          explorerUrl:
            rawUrl && isSafeExplorerUrl(rawUrl)
              ? rawUrl
              : (buildStellarExpertTxUrl(txHash) ?? ''),
          status: asString(tx.status, 'CONFIRMED'),
          ledger: asOptionalNumber(tx.ledger),
          details: asOptionalString(tx.details ?? tx.summary),
        });
      }
    }
  }

  const simulatedRejections: SimulatedRejectionProof[] = [];
  const rawRej =
    r.simulatedRejections ?? r.rejectionProofs ?? r.simulations ?? r.policyRejectionProofs;

  if (Array.isArray(rawRej)) {
    for (const item of rawRej) {
      const rej = asRecord(item);
      const errorCode = asOptionalNumber(
        rej.errorCode ?? rej.error_code ?? rej.code ?? rej.expectedErrorCode,
      );
      const errorName =
        asOptionalString(rej.errorName ?? rej.error_name ?? rej.expectedErrorName) ??
        (typeof errorCode === 'number' ? SOROBAN_ERRORS[errorCode] : undefined) ??
        'ContractError';
      simulatedRejections.push({
        label: asString(rej.label ?? rej.scenario ?? rej.name, errorName),
        errorCode,
        errorName,
        rawError: asOptionalString(rej.rawError ?? rej.raw_error ?? rej.rpcError ?? rej.error),
        description: asString(rej.description ?? rej.reason ?? rej.expected, 'Rejected by Soroban VM'),
      });
    }
  } else if (rawRej && typeof rawRej === 'object') {
    for (const [key, val] of Object.entries(asRecord(rawRej))) {
      const rej = asRecord(val);
      const errorCode = asOptionalNumber(
        rej.errorCode ?? rej.error_code ?? rej.code ?? rej.expectedErrorCode,
      );
      simulatedRejections.push({
        label: asString(rej.label ?? rej.name, key),
        errorCode,
        errorName:
          asOptionalString(rej.errorName ?? rej.error_name ?? rej.expectedErrorName) ??
          (typeof errorCode === 'number' ? SOROBAN_ERRORS[errorCode] : undefined) ??
          'ContractError',
        rawError: asOptionalString(rej.rawError ?? rej.raw_error ?? rej.rpcError ?? rej.error),
        description: asString(rej.description ?? rej.reason ?? rej.expected, 'Rejected by Soroban VM'),
      });
    }
  }

  const accounts = asRecord(r.accounts ?? r.identities);
  return {
    network: asString(r.network, 'Stellar Testnet'),
    contractId,
    contractUrl,
    tokenId,
    tokenUrl,
    deployedAt: asOptionalString(r.deployedAt ?? r.deployed_at ?? r.timestamp),
    owner: asOptionalString(r.owner ?? accounts.owner),
    agentPublicKey: asOptionalString(r.agent ?? r.agentPublicKey ?? accounts.agent),
    providerPublicKey: asOptionalString(r.provider ?? r.providerPublicKey ?? accounts.provider),
    transactions,
    simulatedRejections,
  };
}

async function readJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text.trim()) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { error: text };
  }
}

export function normalizeActionResult(raw: unknown): DemoActionResult {
  const r = asRecord(raw);
  const blocked = Boolean(r.blocked);
  const errorCode = asOptionalNumber(r.errorCode ?? r.error_code);
  const errorName =
    asOptionalString(r.errorName ?? r.error_name) ??
    (typeof errorCode === 'number' ? SOROBAN_ERRORS[errorCode] : undefined);

  const event = r.event ? normalizeEvent(r.event, 0) : undefined;
  const stateSource = r.state ?? (r.vault ? r : null);
  if (!stateSource) {
    throw new Error(asString(r.reason ?? r.error, 'Gateway response missing updated vault state'));
  }

  const txHash = asOptionalString(r.txHash ?? r.tx_hash ?? event?.txHash);
  const candidateUrl = asOptionalString(r.explorerUrl ?? r.explorer_url ?? event?.explorerUrl);
  const explorerUrl =
    candidateUrl && isSafeExplorerUrl(candidateUrl) ? candidateUrl : undefined;

  return {
    ok: r.ok !== undefined ? Boolean(r.ok) : !blocked,
    blocked,
    errorCode: errorCode ?? event?.errorCode,
    errorName: errorName ?? event?.errorName,
    reason: asOptionalString(r.reason ?? r.message ?? r.error ?? event?.message),
    deliverable: r.deliverable ?? r.output ?? event?.deliverable,
    deliverableHash: asOptionalString(
      r.deliverableHash ?? r.deliverable_hash ?? event?.deliverableHash,
    ),
    proofHash: asOptionalString(r.proofHash ?? r.proof_hash ?? event?.proofHash),
    txHash,
    explorerUrl,
    x402Challenge: normalizeX402Challenge(r.x402Challenge ?? r.x402 ?? event?.x402Challenge),
    state: normalizeVaultState(stateSource),
    event,
  };
}

async function postDemoEndpoint(path: string, body?: Record<string, unknown>): Promise<DemoActionResult> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });

  const payload = await readJsonSafe(response);
  const record = asRecord(payload);

  // Blocked policy actions may return 200 or 4xx with structured `{ blocked: true, state, ... }`
  if (record.blocked === true && (record.state || record.vault)) {
    return normalizeActionResult(payload);
  }

  if (!response.ok) {
    const errMsg = asString(
      record.reason ?? record.error ?? record.message,
      `Gateway request failed (${response.status})`,
    );
    throw new Error(errMsg);
  }

  return normalizeActionResult(payload);
}

export async function fetchVaultState(): Promise<VaultStateResponse> {
  const response = await fetch('/api/vault/state');
  const payload = await readJsonSafe(response);
  if (!response.ok) {
    const rec = asRecord(payload);
    throw new Error(asString(rec.error ?? rec.message, `Failed to load vault state (${response.status})`));
  }
  return normalizeVaultState(payload);
}

export async function fetchDeployment(): Promise<DeploymentProof | null> {
  const response = await fetch('/api/deployment');
  if (response.status === 404) {
    return null;
  }
  const payload = await readJsonSafe(response);
  if (!response.ok) {
    return null;
  }
  return normalizeDeployment(payload);
}

export function executeDemoPay(agentId: string, serviceId: string): Promise<DemoActionResult> {
  return postDemoEndpoint('/api/demo/pay', { agentId, serviceId });
}

export function executeDemoEscrow(
  agentId: string,
  serviceId: string,
  tamperPreimage = false,
): Promise<DemoActionResult> {
  return postDemoEndpoint('/api/demo/escrow', { agentId, serviceId, tamperPreimage });
}

export function executeDemoAttack(
  agentId: string,
  attackType: AttackType,
): Promise<DemoActionResult> {
  return postDemoEndpoint('/api/demo/attack', { agentId, attackType });
}

export function executeKillSwitch(
  action: KillSwitchAction,
  agentId?: string,
): Promise<DemoActionResult> {
  return postDemoEndpoint('/api/demo/kill-switch', agentId ? { action, agentId } : { action });
}

export async function executeReset(): Promise<VaultStateResponse> {
  const response = await fetch('/api/demo/reset', { method: 'POST' });
  const payload = await readJsonSafe(response);
  if (!response.ok) {
    const rec = asRecord(payload);
    throw new Error(asString(rec.error ?? rec.message, `Failed to reset sandbox (${response.status})`));
  }
  const rec = asRecord(payload);
  return normalizeVaultState(rec.state ?? payload);
}
