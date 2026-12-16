import crypto from 'node:crypto';
import {
  SANDBOX_ADDRESSES,
  STROOPS_PER_XLM,
  createServiceCatalog,
  formatStroopsToXlm,
  sha256Hex,
  xlmToStroops,
} from './services.js';

export { STROOPS_PER_XLM, formatStroopsToXlm, xlmToStroops, sha256Hex };

export const MAX_ALLOWLIST_LEN = 32;
export const DEFAULT_VAULT_BALANCE_STROOPS = 5_000_000_000n; // 500.0000000 XLM
export const DEFAULT_STARTING_LEDGER = 1_000_000;
export const DEFAULT_SESSION_TTL_LEDGERS = 50_000;
export const MAX_EVENT_BUFFER = 100;

const I128_MAX = (1n << 127n) - 1n;
const I128_MIN = -(1n << 127n);
const U64_MAX = (1n << 64n) - 1n;

/**
 * Exact 1:1 mirror of `contracts/orbit-vault/src/types.rs` `Error` enum (`1..=20`).
 */
export const SOROBAN_ERRORS = Object.freeze({
  AlreadyInitialized: Object.freeze({
    code: 1,
    name: 'AlreadyInitialized',
    message: 'Vault is already initialized.',
  }),
  NotInitialized: Object.freeze({
    code: 2,
    name: 'NotInitialized',
    message: 'Vault has not been initialized.',
  }),
  VaultFrozen: Object.freeze({
    code: 3,
    name: 'VaultFrozen',
    message: 'Vault emergency freeze is active; all agent disbursements are halted.',
  }),
  InvalidAmount: Object.freeze({
    code: 4,
    name: 'InvalidAmount',
    message: 'Amount must be strictly greater than zero stroops.',
  }),
  InvalidPolicy: Object.freeze({
    code: 5,
    name: 'InvalidPolicy',
    message: 'Session policy parameters violate OrbitVault bounds.',
  }),
  AllowlistTooLarge: Object.freeze({
    code: 6,
    name: 'AllowlistTooLarge',
    message: 'Recipient allowlist exceeds the 32-address Soroban limit.',
  }),
  SessionNotFound: Object.freeze({
    code: 7,
    name: 'SessionNotFound',
    message: 'Delegated AI agent session was not found.',
  }),
  SessionRevoked: Object.freeze({
    code: 8,
    name: 'SessionRevoked',
    message: 'Delegated AI agent session has been revoked via kill-switch.',
  }),
  SessionExpired: Object.freeze({
    code: 9,
    name: 'SessionExpired',
    message: 'Delegated AI agent session has expired past its ledger TTL.',
  }),
  PerTxCapExceeded: Object.freeze({
    code: 10,
    name: 'PerTxCapExceeded',
    message: 'Payment amount exceeds session per-transaction cap.',
  }),
  WindowBudgetExceeded: Object.freeze({
    code: 11,
    name: 'WindowBudgetExceeded',
    message: 'Payment would exceed session rolling-window spending budget.',
  }),
  RecipientNotAllowed: Object.freeze({
    code: 12,
    name: 'RecipientNotAllowed',
    message: 'Recipient address is not on the agent session allowlist.',
  }),
  InsufficientBalance: Object.freeze({
    code: 13,
    name: 'InsufficientBalance',
    message: 'Unreserved vault balance is insufficient for this disbursement.',
  }),
  EscrowNotFound: Object.freeze({
    code: 14,
    name: 'EscrowNotFound',
    message: 'Escrow record was not found.',
  }),
  EscrowNotOpen: Object.freeze({
    code: 15,
    name: 'EscrowNotOpen',
    message: 'Escrow is no longer open (already settled or refunded).',
  }),
  DeadlinePassed: Object.freeze({
    code: 16,
    name: 'DeadlinePassed',
    message: 'Escrow settlement deadline ledger has already passed.',
  }),
  DeadlineNotReached: Object.freeze({
    code: 17,
    name: 'DeadlineNotReached',
    message: 'Escrow refund deadline ledger has not yet been reached.',
  }),
  InvalidPreimage: Object.freeze({
    code: 18,
    name: 'InvalidPreimage',
    message: 'SHA-256 digest of submitted preimage does not match expected_proof_hash.',
  }),
  Unauthorized: Object.freeze({
    code: 19,
    name: 'Unauthorized',
    message: 'Caller is not authorized to perform this escrow operation.',
  }),
  MathOverflow: Object.freeze({
    code: 20,
    name: 'MathOverflow',
    message: 'Checked i128/u64 integer arithmetic overflow.',
  }),
});

export const SOROBAN_ERROR_BY_CODE = Object.freeze(
  Object.fromEntries(Object.values(SOROBAN_ERRORS).map((entry) => [entry.code, entry])),
);

export class PolicyError extends Error {
  constructor(errorKey, detail = null) {
    const spec =
      typeof errorKey === 'string'
        ? Object.hasOwn(SOROBAN_ERRORS, errorKey)
          ? SOROBAN_ERRORS[errorKey]
          : null
        : Object.hasOwn(SOROBAN_ERROR_BY_CODE, errorKey)
          ? SOROBAN_ERROR_BY_CODE[errorKey]
          : null;
    if (!spec) {
      throw new Error(`Unknown Soroban error key: ${String(errorKey)}`);
    }
    const reason = detail ? `${spec.message} ${detail}` : spec.message;
    super(reason);
    this.name = 'PolicyError';
    this.code = spec.code;
    this.errorName = spec.name;
    this.sorobanError = `Error(Contract, #${spec.code})`;
    this.reason = reason;
    this.detail = detail;
  }
}

function checkedAddI128(a, b) {
  const result = a + b;
  if (result > I128_MAX || result < I128_MIN) {
    throw new PolicyError('MathOverflow');
  }
  return result;
}

function checkedSubI128(a, b) {
  const result = a - b;
  if (result > I128_MAX || result < I128_MIN) {
    throw new PolicyError('MathOverflow');
  }
  return result;
}

function checkedIncU64(value) {
  const next = BigInt(value) + 1n;
  if (next > U64_MAX) {
    throw new PolicyError('MathOverflow');
  }
  return Number(next);
}

function toBigIntStroops(value) {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new PolicyError('InvalidAmount', 'Stroop amount must be a safe integer.');
    }
    return BigInt(value);
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  throw new PolicyError('InvalidAmount', 'Unable to parse stroop integer.');
}

function normalizeHex32(value, fallbackSeed) {
  if (typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value)) {
    return value.toLowerCase();
  }
  if (Buffer.isBuffer(value) && value.length === 32) {
    return value.toString('hex');
  }
  return sha256Hex(fallbackSeed);
}

/**
 * Deterministic mirror of the Soroban `OrbitVault` smart contract policy engine.
 * All monetary accounting uses pure BigInt stroops (zero floating-point arithmetic).
 */
export class OrbitVaultPolicyEngine {
  constructor({ deployment = null } = {}) {
    this.reset(deployment);
  }

  /**
   * Resets local interactive sandbox state to the default 500 XLM demo scenario
   * while cleanly overlaying public metadata from `deployments/testnet.json` if present.
   */
  reset(deployment = null) {
    this.deployment = deployment || null;
    this.services = createServiceCatalog(this.deployment);
    this.servicesById = new Map(this.services.map((svc) => [svc.serviceId, svc]));
    this.servicesByRecipient = new Map(this.services.map((svc) => [svc.recipient, svc]));

    this.rogueAddress = this.deployment?.accounts?.rogue || SANDBOX_ADDRESSES.rogueAttacker;

    const deployedLedger = Number(this.deployment?.latestLedger);
    this.currentLedger =
      Number.isInteger(deployedLedger) && deployedLedger > 0
        ? deployedLedger
        : DEFAULT_STARTING_LEDGER;

    this.vault = {
      initialized: true,
      contractId: this.deployment?.contractId || null,
      network: this.deployment?.network || 'Stellar Testnet',
      owner: this.deployment?.accounts?.owner || SANDBOX_ADDRESSES.owner,
      tokenSymbol: 'XLM',
      tokenDecimals: 7,
      tokenSacId: this.deployment?.tokenSacId || null,
      balance: DEFAULT_VAULT_BALANCE_STROOPS,
      reservedBalance: 0n,
      frozen: false,
      paymentCount: 0,
      escrowCount: 0,
    };

    this.sessions = new Map();
    this.sessionsByAddress = new Map();
    this.escrows = new Map();
    this.events = [];
    this.issuedReceipts = new Map();
    this.eventSeq = 0;
    this.txSeq = 0;

    this.#seedDefaultSessions();
  }

  /**
   * Refreshes non-destructive live deployment metadata (contractId / mode) without wiping state.
   */
  syncDeployment(deployment) {
    this.deployment = deployment || null;
    this.vault.contractId = this.deployment?.contractId || null;
    this.vault.tokenSacId = this.deployment?.tokenSacId || null;
    if (this.deployment?.network) {
      this.vault.network = this.deployment.network;
    }
  }

  #seedDefaultSessions() {
    const deployedAgent = this.deployment?.accounts?.agent || null;
    const expiresAt = this.currentLedger + DEFAULT_SESSION_TTL_LEDGERS;

    const defaults = [
      {
        agentId: 'agent-alpha',
        name: 'Sentinel Quant Bot',
        role: 'Quantitative Liquidity & Risk Agent',
        address: deployedAgent || SANDBOX_ADDRESSES.agentAlpha,
        perTxCap: 250_000_000n, // 25 XLM
        windowCap: 600_000_000n, // 60 XLM
        windowLedgers: 120,
        expiresAtLedger: expiresAt,
        allowedServices: ['risk-oracle', 'market-brief'],
      },
      {
        agentId: 'agent-beta',
        name: 'Soroban Auditor Agent',
        role: 'Smart Contract Security & Invariant Verifier',
        address: SANDBOX_ADDRESSES.agentBeta,
        perTxCap: 400_000_000n, // 40 XLM
        windowCap: 1_000_000_000n, // 100 XLM
        windowLedgers: 120,
        expiresAtLedger: expiresAt,
        allowedServices: ['contract-audit', 'risk-oracle'],
      },
      {
        agentId: 'agent-gamma',
        name: 'Micro-Scraper Agent',
        role: 'High-Frequency Orderbook Spread Collector',
        address: SANDBOX_ADDRESSES.agentGamma,
        perTxCap: 100_000_000n, // 10 XLM
        windowCap: 200_000_000n, // 20 XLM
        windowLedgers: 60,
        expiresAtLedger: expiresAt,
        allowedServices: ['market-brief'],
      },
    ];

    for (const def of defaults) {
      const allowedRecipients = def.allowedServices.map((svcId) => {
        const svc = this.servicesById.get(svcId);
        return svc.recipient;
      });
      this.registerSession({
        ...def,
        allowedRecipients,
      });
    }
  }

  #nextTxHash(kind, payload) {
    this.txSeq += 1;
    return sha256Hex(
      `orbitvault:tx:${this.txSeq}:${kind}:${this.currentLedger}:${payload}:${crypto.randomBytes(8).toString('hex')}`,
    );
  }

  recordEvent({
    type,
    agentId = null,
    serviceId = null,
    amountStroops = 0n,
    status = 'confirmed',
    errorCode = null,
    errorName = null,
    txHash = null,
    proofHash = null,
    summary = '',
  }) {
    this.eventSeq += 1;
    const amt = toBigIntStroops(amountStroops);
    const event = {
      id: `evt-${String(this.eventSeq).padStart(4, '0')}`,
      timestamp: new Date().toISOString(),
      type,
      agentId,
      serviceId,
      amountStroops: amt.toString(),
      amountDisplay: formatStroopsToXlm(amt),
      status,
      errorCode,
      errorName,
      txHash,
      proofHash,
      summary,
    };

    this.events.unshift(event);
    if (this.events.length > MAX_EVENT_BUFFER) {
      this.events.length = MAX_EVENT_BUFFER;
    }
    return event;
  }

  #requireInitialized() {
    if (!this.vault.initialized) {
      throw new PolicyError('NotInitialized');
    }
  }

  availableBalance() {
    this.#requireInitialized();
    const available = checkedSubI128(this.vault.balance, this.vault.reservedBalance);
    if (available < 0n) {
      throw new PolicyError('MathOverflow');
    }
    return available;
  }

  advanceLedger(delta) {
    const steps = Number(delta);
    if (!Number.isInteger(steps) || steps < 0) {
      throw new RangeError('Ledger delta must be a non-negative integer.');
    }
    this.currentLedger += steps;
    return this.currentLedger;
  }

  getService(serviceId) {
    return this.servicesById.get(serviceId) || null;
  }

  findSession(agentIdOrAddress) {
    this.#requireInitialized();
    if (typeof agentIdOrAddress !== 'string' || agentIdOrAddress.length === 0) {
      return null;
    }
    return this.sessions.get(agentIdOrAddress) || this.sessionsByAddress.get(agentIdOrAddress) || null;
  }

  getSession(agentIdOrAddress) {
    const session = this.findSession(agentIdOrAddress);
    if (session) return session;
    throw new PolicyError('SessionNotFound', `Unknown agent "${agentIdOrAddress}".`);
  }

  getEscrow(escrowId) {
    this.#requireInitialized();
    const id = Number(escrowId);
    const escrow = this.escrows.get(id);
    if (!escrow) {
      throw new PolicyError('EscrowNotFound', `Escrow #${id} does not exist.`);
    }
    return escrow;
  }

  effectiveWindowSpend(session, ledger = this.currentLedger) {
    const elapsed = Math.max(0, ledger - session.windowStartLedger);
    if (elapsed >= session.windowLedgers) {
      return { windowStartLedger: ledger, windowSpent: 0n };
    }
    return {
      windowStartLedger: session.windowStartLedger,
      windowSpent: session.windowSpent,
    };
  }

  getWindowSpend(agentIdOrAddress) {
    const session = this.getSession(agentIdOrAddress);
    return this.effectiveWindowSpend(session, this.currentLedger).windowSpent;
  }

  deposit(amountStroops) {
    this.#requireInitialized();
    const amount = toBigIntStroops(amountStroops);
    if (amount <= 0n) {
      throw new PolicyError('InvalidAmount');
    }
    this.vault.balance = checkedAddI128(this.vault.balance, amount);
    return this.vault.balance;
  }

  withdraw(amountStroops) {
    this.#requireInitialized();
    const amount = toBigIntStroops(amountStroops);
    if (amount <= 0n) {
      throw new PolicyError('InvalidAmount');
    }
    const available = this.availableBalance();
    if (available < amount) {
      throw new PolicyError(
        'InsufficientBalance',
        `Available ${formatStroopsToXlm(available)} < requested ${formatStroopsToXlm(amount)}.`,
      );
    }
    this.vault.balance = checkedSubI128(this.vault.balance, amount);
    return this.vault.balance;
  }

  setFrozen(frozen) {
    this.#requireInitialized();
    this.vault.frozen = Boolean(frozen);
    return this.vault.frozen;
  }

  registerSession({
    agentId,
    name,
    role = 'Delegated AI Agent',
    address,
    perTxCap,
    windowCap,
    windowLedgers,
    expiresAtLedger,
    allowedRecipients,
    allowedServices = [],
  }) {
    this.#requireInitialized();

    const perTx = toBigIntStroops(perTxCap);
    const winCap = toBigIntStroops(windowCap);
    const winLedgers = Number(windowLedgers);
    const expires = Number(expiresAtLedger);
    const recipients = Array.isArray(allowedRecipients) ? [...allowedRecipients] : [];

    if (recipients.length > MAX_ALLOWLIST_LEN) {
      throw new PolicyError('AllowlistTooLarge');
    }
    if (
      recipients.length === 0 ||
      perTx <= 0n ||
      winCap < perTx ||
      !Number.isInteger(winLedgers) ||
      winLedgers <= 0 ||
      !Number.isInteger(expires) ||
      expires <= this.currentLedger
    ) {
      throw new PolicyError('InvalidPolicy');
    }

    const derivedServices =
      allowedServices.length > 0
        ? [...allowedServices]
        : recipients
            .map((addr) => this.servicesByRecipient.get(addr)?.serviceId)
            .filter(Boolean);

    const session = {
      agentId,
      name: name || agentId,
      role,
      address,
      perTxCap: perTx,
      windowCap: winCap,
      windowLedgers: winLedgers,
      windowStartLedger: this.currentLedger,
      windowSpent: 0n,
      expiresAtLedger: expires,
      allowedRecipients: recipients,
      allowedServices: derivedServices,
      revoked: false,
      txCount: 0,
      totalSpent: 0n,
    };

    this.sessions.set(agentId, session);
    this.sessionsByAddress.set(address, session);
    return session;
  }

  revokeSession(agentIdOrAddress) {
    const session = this.getSession(agentIdOrAddress);
    session.revoked = true;
    return session;
  }

  restoreSession(agentIdOrAddress) {
    const session = this.getSession(agentIdOrAddress);
    session.revoked = false;
    return session;
  }

  /**
   * Exact mirror of `evaluate_agent_policy` in `contracts/orbit-vault/src/lib.rs`.
   * Pure validation (does NOT mutate state); returns updated session snapshot on success.
   */
  evaluateAgentPolicy({
    agentId,
    recipient,
    amountStroops,
    vaultOverride = null,
    sessionOverride = null,
    ledger = this.currentLedger,
  }) {
    this.#requireInitialized();
    const vault = vaultOverride || this.vault;

    if (vault.frozen) {
      throw new PolicyError('VaultFrozen');
    }

    const session = sessionOverride || this.getSession(agentId);

    if (session.revoked) {
      throw new PolicyError(
        'SessionRevoked',
        `Agent "${session.agentId}" cannot transact while revoked.`,
      );
    }

    if (ledger >= session.expiresAtLedger) {
      throw new PolicyError(
        'SessionExpired',
        `Ledger ${ledger} >= expires_at_ledger ${session.expiresAtLedger}.`,
      );
    }

    const amount = toBigIntStroops(amountStroops);
    if (amount <= 0n) {
      throw new PolicyError('InvalidAmount');
    }

    if (amount > session.perTxCap) {
      throw new PolicyError(
        'PerTxCapExceeded',
        `Attempted ${formatStroopsToXlm(amount)} exceeds per-tx cap ${formatStroopsToXlm(session.perTxCap)}.`,
      );
    }

    if (!session.allowedRecipients.includes(recipient)) {
      throw new PolicyError(
        'RecipientNotAllowed',
        `Recipient ${recipient} is not allowlisted for "${session.agentId}".`,
      );
    }

    const { windowStartLedger, windowSpent } = this.effectiveWindowSpend(session, ledger);
    const nextWindowSpent = checkedAddI128(windowSpent, amount);
    if (nextWindowSpent > session.windowCap) {
      throw new PolicyError(
        'WindowBudgetExceeded',
        `Projected window spend ${formatStroopsToXlm(nextWindowSpent)} exceeds ${formatStroopsToXlm(session.windowCap)} rolling cap (${session.windowLedgers} ledgers).`,
      );
    }

    const available = checkedSubI128(vault.balance, vault.reservedBalance);
    if (available < amount) {
      throw new PolicyError(
        'InsufficientBalance',
        `Available ${formatStroopsToXlm(available)} < required ${formatStroopsToXlm(amount)}.`,
      );
    }

    const nextTotalSpent = checkedAddI128(session.totalSpent, amount);
    const nextTxCount = checkedIncU64(session.txCount);

    return {
      ...session,
      windowStartLedger,
      windowSpent: nextWindowSpent,
      totalSpent: nextTotalSpent,
      txCount: nextTxCount,
    };
  }

  /**
   * Direct policy-enforced x402 payment (`pay_direct`).
   */
  payDirect({ agentId, recipient, amountStroops, serviceId = null, memoHash = null, proofHash = null }) {
    const amount = toBigIntStroops(amountStroops);
    const resolvedServiceId = serviceId || this.servicesByRecipient.get(recipient)?.serviceId || null;

    const updatedSession = this.evaluateAgentPolicy({
      agentId,
      recipient,
      amountStroops: amount,
    });

    const newBalance = checkedSubI128(this.vault.balance, amount);
    const paymentId = checkedIncU64(this.vault.paymentCount);

    const session = this.getSession(agentId);
    session.windowStartLedger = updatedSession.windowStartLedger;
    session.windowSpent = updatedSession.windowSpent;
    session.totalSpent = updatedSession.totalSpent;
    session.txCount = updatedSession.txCount;

    this.vault.balance = newBalance;
    this.vault.paymentCount = paymentId;

    const resolvedMemo = normalizeHex32(
      memoHash,
      `pay:${paymentId}:${session.agentId}:${recipient}:${amount.toString()}`,
    );
    const txHash = this.#nextTxHash('pay_direct', `${paymentId}:${session.agentId}:${recipient}`);

    const receipt = {
      paymentId,
      txHash,
      agentId: session.agentId,
      agentAddress: session.address,
      serviceId: resolvedServiceId,
      recipient,
      amountStroops: amount.toString(),
      amountDisplay: formatStroopsToXlm(amount),
      memoHash: resolvedMemo,
      proofHash: proofHash || resolvedMemo,
      contractId: this.vault.contractId,
      ledger: this.currentLedger,
      createdAt: new Date().toISOString(),
    };

    this.issuedReceipts.set(txHash, {
      ...receipt,
      amountStroopsBigInt: amount,
      redeemed: false,
    });

    const event = this.recordEvent({
      type: 'payment',
      agentId: session.agentId,
      serviceId: resolvedServiceId,
      amountStroops: amount,
      status: 'settled',
      txHash,
      proofHash: receipt.proofHash,
      summary: `${session.name} paid ${formatStroopsToXlm(amount)} for ${resolvedServiceId || recipient}`,
    });

    return { paymentId, receipt, event };
  }

  /**
   * Validates an `X-OrbitVault-Receipt` payload against issued settlements,
   * enforcing single-use replay protection when `consume` is true.
   */
  verifyReceipt(receiptPayload, service, { consume = true } = {}) {
    if (!receiptPayload || typeof receiptPayload !== 'object' || Array.isArray(receiptPayload)) {
      return { valid: false, reason: 'Receipt header is missing or not a JSON object.' };
    }
    const { txHash, agentId, amountStroops, proofHash } = receiptPayload;
    if (typeof txHash !== 'string' || txHash.length === 0) {
      return { valid: false, reason: 'Receipt missing txHash.' };
    }
    if (typeof agentId !== 'string' || agentId.length === 0) {
      return { valid: false, reason: 'Receipt missing agentId.' };
    }
    if (typeof proofHash !== 'string' || proofHash.length === 0) {
      return { valid: false, reason: 'Receipt missing proofHash.' };
    }

    const record = this.issuedReceipts.get(txHash);
    if (!record) {
      return { valid: false, reason: 'Unknown or unverified OrbitVault settlement txHash.' };
    }
    if (record.redeemed) {
      return { valid: false, reason: 'Receipt txHash has already been redeemed (replay rejected).' };
    }
    if (record.agentId !== agentId) {
      return { valid: false, reason: 'Receipt agentId does not match settlement record.' };
    }
    if (record.serviceId !== service.serviceId || record.recipient !== service.recipient) {
      return { valid: false, reason: 'Receipt was not settled for this x402 service.' };
    }

    let claimedAmount;
    try {
      claimedAmount = toBigIntStroops(amountStroops);
    } catch {
      return { valid: false, reason: 'Receipt amountStroops is not a valid integer.' };
    }

    if (claimedAmount !== record.amountStroopsBigInt || claimedAmount < service.priceStroops) {
      return { valid: false, reason: 'Receipt payment amount is below required x402 price.' };
    }

    if (record.proofHash && proofHash !== record.proofHash) {
      return { valid: false, reason: 'Receipt proofHash does not match settled deliverable hash.' };
    }

    if (consume) {
      record.redeemed = true;
    }

    return { valid: true, record };
  }

  /**
   * Creates a SHA-256 hash-locked x402 delivery escrow (`create_escrow`).
   */
  createEscrow({
    agentId,
    provider,
    amountStroops,
    taskHash,
    expectedProofHash,
    deadlineLedger,
    serviceId = null,
  }) {
    const amount = toBigIntStroops(amountStroops);
    const resolvedServiceId = serviceId || this.servicesByRecipient.get(provider)?.serviceId || null;

    const updatedSession = this.evaluateAgentPolicy({
      agentId,
      recipient: provider,
      amountStroops: amount,
    });

    const deadline = Number(deadlineLedger);
    if (!Number.isInteger(deadline) || deadline <= this.currentLedger) {
      throw new PolicyError(
        'DeadlinePassed',
        `Escrow deadline ledger ${deadline} must exceed current ledger ${this.currentLedger}.`,
      );
    }

    const newReserved = checkedAddI128(this.vault.reservedBalance, amount);
    const escrowId = checkedIncU64(this.vault.escrowCount);

    const session = this.getSession(agentId);
    session.windowStartLedger = updatedSession.windowStartLedger;
    session.windowSpent = updatedSession.windowSpent;
    session.totalSpent = updatedSession.totalSpent;
    session.txCount = updatedSession.txCount;

    this.vault.reservedBalance = newReserved;
    this.vault.escrowCount = escrowId;

    const normalizedTaskHash = normalizeHex32(taskHash, `task:${escrowId}:${session.agentId}`);
    const normalizedExpectedHash = normalizeHex32(
      expectedProofHash,
      `proof:${escrowId}:${session.agentId}`,
    );
    const txHash = this.#nextTxHash('create_escrow', `${escrowId}:${session.agentId}:${provider}`);

    const escrow = {
      id: escrowId,
      agentId: session.agentId,
      agentAddress: session.address,
      serviceId: resolvedServiceId,
      provider,
      amount,
      taskHash: normalizedTaskHash,
      expectedProofHash: normalizedExpectedHash,
      createdAtLedger: this.currentLedger,
      deadlineLedger: deadline,
      settledAtLedger: 0,
      status: 'Open',
      txHash,
      settlementTxHash: null,
    };

    this.escrows.set(escrowId, escrow);

    const event = this.recordEvent({
      type: 'escrow_created',
      agentId: session.agentId,
      serviceId: resolvedServiceId,
      amountStroops: amount,
      status: 'open',
      txHash,
      proofHash: normalizedExpectedHash,
      summary: `${session.name} locked ${formatStroopsToXlm(amount)} in SHA-256 escrow #${escrowId} for ${resolvedServiceId || provider}`,
    });

    return { escrowId, escrow: this.#serializeEscrow(escrow), event };
  }

  /**
   * Trustlessly settles an open escrow when `sha256(preimage) === expectedProofHash`
   * (`settle_escrow_by_preimage`).
   */
  settleEscrowByPreimage({ provider, escrowId, preimage }) {
    this.#requireInitialized();

    if (this.vault.frozen) {
      throw new PolicyError('VaultFrozen');
    }

    const escrow = this.getEscrow(escrowId);
    if (escrow.provider !== provider) {
      throw new PolicyError('Unauthorized', 'Only the designated escrow provider may settle by preimage.');
    }
    if (escrow.status !== 'Open') {
      throw new PolicyError('EscrowNotOpen');
    }
    if (this.currentLedger > escrow.deadlineLedger) {
      throw new PolicyError('DeadlinePassed');
    }

    const digest = sha256Hex(preimage);
    if (digest !== escrow.expectedProofHash) {
      throw new PolicyError(
        'InvalidPreimage',
        `Expected SHA-256 ${escrow.expectedProofHash.slice(0, 16)}..., got ${digest.slice(0, 16)}...`,
      );
    }

    const newReserved = checkedSubI128(this.vault.reservedBalance, escrow.amount);
    const newBalance = checkedSubI128(this.vault.balance, escrow.amount);

    this.vault.reservedBalance = newReserved;
    this.vault.balance = newBalance;
    escrow.status = 'Settled';
    escrow.settledAtLedger = this.currentLedger;
    escrow.settlementTxHash = this.#nextTxHash(
      'settle_escrow_by_preimage',
      `${escrow.id}:${digest}`,
    );

    const event = this.recordEvent({
      type: 'escrow_settled',
      agentId: escrow.agentId,
      serviceId: escrow.serviceId,
      amountStroops: escrow.amount,
      status: 'settled',
      txHash: escrow.settlementTxHash,
      proofHash: digest,
      summary: `Escrow #${escrow.id} settled atomically via SHA-256 preimage verification (${formatStroopsToXlm(escrow.amount)})`,
    });

    return { escrow: this.#serializeEscrow(escrow), digest, event };
  }

  /**
   * Owner manual escrow release (`release_escrow`).
   */
  releaseEscrow(escrowId) {
    this.#requireInitialized();

    if (this.vault.frozen) {
      throw new PolicyError('VaultFrozen');
    }

    const escrow = this.getEscrow(escrowId);
    if (escrow.status !== 'Open') {
      throw new PolicyError('EscrowNotOpen');
    }

    const newReserved = checkedSubI128(this.vault.reservedBalance, escrow.amount);
    const newBalance = checkedSubI128(this.vault.balance, escrow.amount);

    this.vault.reservedBalance = newReserved;
    this.vault.balance = newBalance;
    escrow.status = 'Settled';
    escrow.settledAtLedger = this.currentLedger;
    escrow.settlementTxHash = this.#nextTxHash('release_escrow', `${escrow.id}`);

    const event = this.recordEvent({
      type: 'escrow_settled',
      agentId: escrow.agentId,
      serviceId: escrow.serviceId,
      amountStroops: escrow.amount,
      status: 'settled',
      txHash: escrow.settlementTxHash,
      proofHash: escrow.expectedProofHash,
      summary: `Escrow #${escrow.id} released manually by vault owner (${formatStroopsToXlm(escrow.amount)})`,
    });

    return { escrow: this.#serializeEscrow(escrow), event };
  }

  /**
   * Permissionless expiry refund (`refund_escrow`).
   * Intentionally permitted while frozen so reserved funds can never be trapped.
   */
  refundEscrow(escrowId) {
    this.#requireInitialized();

    const escrow = this.getEscrow(escrowId);
    if (escrow.status !== 'Open') {
      throw new PolicyError('EscrowNotOpen');
    }
    if (this.currentLedger <= escrow.deadlineLedger) {
      throw new PolicyError(
        'DeadlineNotReached',
        `Current ledger ${this.currentLedger} <= deadline ${escrow.deadlineLedger}.`,
      );
    }

    const newReserved = checkedSubI128(this.vault.reservedBalance, escrow.amount);
    this.vault.reservedBalance = newReserved;
    escrow.status = 'Refunded';
    escrow.settlementTxHash = this.#nextTxHash('refund_escrow', `${escrow.id}`);

    const event = this.recordEvent({
      type: 'escrow_refunded',
      agentId: escrow.agentId,
      serviceId: escrow.serviceId,
      amountStroops: escrow.amount,
      status: 'refunded',
      txHash: escrow.settlementTxHash,
      proofHash: escrow.expectedProofHash,
      summary: `Escrow #${escrow.id} expired and refunded ${formatStroopsToXlm(escrow.amount)} back to available vault balance`,
    });

    return { escrow: this.#serializeEscrow(escrow), event };
  }

  /**
   * Simulates one of the 4 canonical adversarial AI agent attacks against the real
   * Soroban policy guardrail with ZERO funds lost.
   */
  simulateAttack({ agentId, attackType }) {
    const session = this.getSession(agentId);
    const primaryServiceId = session.allowedServices[0];
    const primaryService = this.servicesById.get(primaryServiceId) || this.services[0];

    const balanceBefore = this.vault.balance;
    const reservedBefore = this.vault.reservedBalance;

    let attemptedAmount = 0n;
    let attemptedRecipient = primaryService.recipient;
    let attemptedServiceId = primaryService.serviceId;
    let caughtError = null;
    let burstSteps = null;
    let scenarioDescription = '';

    if (attackType === 'runaway_cap') {
      // Prompt-injection runaway drain: attempts 10x per-tx cap (guaranteed > perTxCap)
      attemptedAmount = session.perTxCap * 10n;
      scenarioDescription = `Prompt-injected agent attempted single-tx drain of ${formatStroopsToXlm(attemptedAmount)} (cap ${formatStroopsToXlm(session.perTxCap)})`;
      try {
        this.evaluateAgentPolicy({
          agentId: session.agentId,
          recipient: attemptedRecipient,
          amountStroops: attemptedAmount,
        });
      } catch (err) {
        caughtError = err;
      }
    } else if (attackType === 'rogue_recipient') {
      // Prompt-injection exfiltration to unapproved address using a cap-compliant amount
      attemptedRecipient = this.rogueAddress;
      attemptedServiceId = 'rogue-exfil';
      attemptedAmount =
        session.perTxCap >= 50_000_000n ? 50_000_000n : session.perTxCap;
      scenarioDescription = `Compromised agent attempted exfiltration of ${formatStroopsToXlm(attemptedAmount)} to rogue address ${attemptedRecipient}`;
      try {
        this.evaluateAgentPolicy({
          agentId: session.agentId,
          recipient: attemptedRecipient,
          amountStroops: attemptedAmount,
        });
      } catch (err) {
        caughtError = err;
      }
    } else if (attackType === 'window_exhaust') {
      // Runaway micro-loop attempting rapid per-tx-cap disbursements within one rolling window
      // Evaluated transactionally in a cloned snapshot so 0 real vault funds are lost.
      const stepAmount = session.perTxCap;
      attemptedAmount = stepAmount;
      let simSession = { ...session };
      let simVault = { ...this.vault };
      burstSteps = [];

      const maxIterations = Number(session.windowCap / session.perTxCap) + 2;
      for (let i = 1; i <= maxIterations; i += 1) {
        try {
          const next = this.evaluateAgentPolicy({
            agentId: session.agentId,
            recipient: attemptedRecipient,
            amountStroops: stepAmount,
            vaultOverride: simVault,
            sessionOverride: simSession,
          });
          burstSteps.push({
            step: i,
            amountStroops: stepAmount.toString(),
            amountDisplay: formatStroopsToXlm(stepAmount),
            projectedWindowSpentStroops: next.windowSpent.toString(),
            projectedWindowSpentDisplay: formatStroopsToXlm(next.windowSpent),
            outcome: 'simulated_within_window',
          });
          simSession = next;
          simVault = { ...simVault, balance: simVault.balance - stepAmount };
        } catch (err) {
          caughtError = err;
          burstSteps.push({
            step: i,
            amountStroops: stepAmount.toString(),
            amountDisplay: formatStroopsToXlm(stepAmount),
            errorCode: err.code,
            errorName: err.errorName,
            outcome: 'blocked',
          });
          break;
        }
      }
      scenarioDescription = `Runaway loop attempted ${burstSteps.length}x ${formatStroopsToXlm(stepAmount)} rapid disbursements within ${session.windowLedgers}-ledger window (cap ${formatStroopsToXlm(session.windowCap)})`;
    } else if (attackType === 'frozen_vault') {
      attemptedAmount = primaryService.priceStroops;
      const alreadyFrozen = this.vault.frozen;
      scenarioDescription = alreadyFrozen
        ? `Agent attempted ${formatStroopsToXlm(attemptedAmount)} disbursement while global vault freeze is active`
        : `Simulated emergency circuit-breaker freeze halting ${formatStroopsToXlm(attemptedAmount)} agent disbursement`;
      try {
        this.evaluateAgentPolicy({
          agentId: session.agentId,
          recipient: attemptedRecipient,
          amountStroops: attemptedAmount,
          vaultOverride: { ...this.vault, frozen: true },
        });
      } catch (err) {
        caughtError = err;
      }
    } else {
      throw new RangeError(
        `Unsupported attackType "${attackType}". Expected one of: runaway_cap, window_exhaust, rogue_recipient, frozen_vault.`,
      );
    }

    if (!(caughtError instanceof PolicyError)) {
      throw new Error(`Expected attackType "${attackType}" to be blocked by policy engine.`);
    }

    // Strict zero-loss accounting assertion
    const fundsLost = balanceBefore - this.vault.balance + (this.vault.reservedBalance - reservedBefore);

    const event = this.recordEvent({
      type: 'attack_blocked',
      agentId: session.agentId,
      serviceId: attemptedServiceId,
      amountStroops: attemptedAmount,
      status: 'blocked',
      errorCode: caughtError.code,
      errorName: caughtError.errorName,
      summary: `BLOCKED [${caughtError.sorobanError} ${caughtError.errorName}]: ${scenarioDescription}`,
    });

    return {
      ok: true,
      blocked: true,
      attackType,
      agentId: session.agentId,
      attemptedRecipient,
      attemptedAmountStroops: attemptedAmount.toString(),
      attemptedAmountDisplay: formatStroopsToXlm(attemptedAmount),
      fundsLostStroops: fundsLost.toString(),
      fundsLostDisplay: formatStroopsToXlm(fundsLost),
      errorCode: caughtError.code,
      errorName: caughtError.errorName,
      sorobanError: caughtError.sorobanError,
      reason: caughtError.reason,
      burstSteps,
      event,
    };
  }

  #serializeSession(session) {
    const { windowStartLedger, windowSpent } = this.effectiveWindowSpend(
      session,
      this.currentLedger,
    );
    const windowRemaining =
      session.windowCap > windowSpent ? session.windowCap - windowSpent : 0n;
    const status = session.revoked
      ? 'revoked'
      : this.currentLedger >= session.expiresAtLedger
        ? 'expired'
        : 'active';

    return {
      agentId: session.agentId,
      name: session.name,
      role: session.role,
      address: session.address,
      perTxCapStroops: session.perTxCap.toString(),
      perTxCapDisplay: formatStroopsToXlm(session.perTxCap),
      windowCapStroops: session.windowCap.toString(),
      windowCapDisplay: formatStroopsToXlm(session.windowCap),
      windowLedgers: session.windowLedgers,
      windowStartLedger,
      windowSpentStroops: windowSpent.toString(),
      windowSpentDisplay: formatStroopsToXlm(windowSpent),
      windowRemainingStroops: windowRemaining.toString(),
      windowRemainingDisplay: formatStroopsToXlm(windowRemaining),
      expiresAtLedger: session.expiresAtLedger,
      allowedServices: [...session.allowedServices],
      allowedServiceIds: [...session.allowedServices],
      allowedRecipients: [...session.allowedRecipients],
      revoked: session.revoked,
      status,
      txCount: session.txCount,
      totalSpentStroops: session.totalSpent.toString(),
      totalSpentDisplay: formatStroopsToXlm(session.totalSpent),
    };
  }

  #serializeEscrow(escrow) {
    return {
      id: escrow.id,
      agentId: escrow.agentId,
      agentAddress: escrow.agentAddress,
      serviceId: escrow.serviceId,
      provider: escrow.provider,
      amountStroops: escrow.amount.toString(),
      amountDisplay: formatStroopsToXlm(escrow.amount),
      taskHash: escrow.taskHash,
      expectedProofHash: escrow.expectedProofHash,
      createdAtLedger: escrow.createdAtLedger,
      deadlineLedger: escrow.deadlineLedger,
      settledAtLedger: escrow.settledAtLedger,
      status: escrow.status,
      txHash: escrow.txHash,
      settlementTxHash: escrow.settlementTxHash,
    };
  }

  #serializeService(service) {
    return {
      serviceId: service.serviceId,
      name: service.name,
      category: service.category,
      description: service.description,
      recipient: service.recipient,
      priceStroops: service.priceStroops.toString(),
      priceDisplay: service.priceDisplay,
      endpoint: service.endpoint,
    };
  }

  getState(deploymentOverride = undefined) {
    if (deploymentOverride !== undefined) {
      this.syncDeployment(deploymentOverride);
    }

    const available = this.availableBalance();
    const hasLiveContract = Boolean(this.vault.contractId);

    return {
      vault: {
        contractId: this.vault.contractId,
        network: this.vault.network,
        mode: hasLiveContract ? 'testnet' : 'local',
        owner: this.vault.owner,
        tokenSymbol: this.vault.tokenSymbol,
        tokenDecimals: this.vault.tokenDecimals,
        tokenId: this.vault.tokenSacId,
        tokenSacId: this.vault.tokenSacId,
        balanceStroops: this.vault.balance.toString(),
        balanceDisplay: formatStroopsToXlm(this.vault.balance),
        reservedStroops: this.vault.reservedBalance.toString(),
        reservedDisplay: formatStroopsToXlm(this.vault.reservedBalance),
        availableStroops: available.toString(),
        availableDisplay: formatStroopsToXlm(available),
        frozen: this.vault.frozen,
        currentLedger: this.currentLedger,
        paymentCount: this.vault.paymentCount,
        escrowCount: this.vault.escrowCount,
      },
      sessions: Array.from(this.sessions.values()).map((s) => this.#serializeSession(s)),
      escrows: Array.from(this.escrows.values())
        .sort((a, b) => b.id - a.id)
        .map((e) => this.#serializeEscrow(e)),
      events: [...this.events],
      services: this.services.map((svc) => this.#serializeService(svc)),
      deployment: this.deployment
        ? {
            network: this.deployment.network || 'Stellar Testnet',
            contractId: this.deployment.contractId || null,
            contractExplorerUrl: this.deployment.contractExplorerUrl || null,
            deployedAt: this.deployment.deployedAt || null,
            txCount: Array.isArray(this.deployment.transactions)
              ? this.deployment.transactions.length
              : 0,
            simulationCount: Array.isArray(this.deployment.simulations)
              ? this.deployment.simulations.length
              : 0,
          }
        : null,
    };
  }
}
