import crypto from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';

export const STROOPS_PER_XLM = 10_000_000n;

/**
 * Converts a whole or decimal XLM amount (string, integer number, or bigint)
 * into exact BigInt stroops (1 XLM = 10_000_000 stroops) without floating-point math.
 */
export function xlmToStroops(amount) {
  if (typeof amount === 'bigint') {
    return amount * STROOPS_PER_XLM;
  }
  const raw = String(amount).trim();
  if (!/^-?\d+(?:\.\d{1,7})?$/.test(raw)) {
    throw new RangeError(`Invalid XLM amount: "${raw}"`);
  }
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = fracPart.padEnd(7, '0');
  const stroops = BigInt(wholePart) * STROOPS_PER_XLM + BigInt(paddedFrac);
  return negative ? -stroops : stroops;
}

/**
 * Formats a BigInt stroop value to an exact XLM string using pure integer arithmetic.
 */
export function formatStroopsToXlm(
  stroops,
  { includeSymbol = true, trimTrailingZeros = false } = {},
) {
  const value = BigInt(stroops);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / STROOPS_PER_XLM;
  const frac = (abs % STROOPS_PER_XLM).toString().padStart(7, '0');
  let body;
  if (trimTrailingZeros) {
    const trimmed = frac.replace(/0+$/, '');
    body = trimmed.length > 0 ? `${whole}.${trimmed}` : `${whole}`;
  } else {
    body = `${whole}.${frac}`;
  }
  const signed = negative ? `-${body}` : body;
  return includeSymbol ? `${signed} XLM` : signed;
}

/**
 * Computes a deterministic, cryptographically valid Stellar Ed25519 G... public key
 * for local sandbox entities without storing or exposing any secret key.
 */
export function deriveSandboxPublicKey(label) {
  const seed = crypto
    .createHash('sha256')
    .update(`orbitvault:sandbox:v1:${label}`, 'utf8')
    .digest();
  return Keypair.fromRawEd25519Seed(seed).publicKey();
}

/**
 * Computes lowercase hex SHA-256 digest (64 chars = 32 bytes / Soroban BytesN<32>).
 */
export function sha256Hex(input) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Deterministic canonical JSON serialization (sorted object keys recursively).
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const entries = keys
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  return `{${entries.join(',')}}`;
}

export const SANDBOX_ADDRESSES = Object.freeze({
  owner: deriveSandboxPublicKey('vault-owner'),
  agentAlpha: deriveSandboxPublicKey('agent-alpha'),
  agentBeta: deriveSandboxPublicKey('agent-beta'),
  agentGamma: deriveSandboxPublicKey('agent-gamma'),
  riskOracle: deriveSandboxPublicKey('service-risk-oracle'),
  contractAudit: deriveSandboxPublicKey('service-contract-audit'),
  marketBrief: deriveSandboxPublicKey('service-market-brief'),
  rogueAttacker: deriveSandboxPublicKey('rogue-attacker'),
});

/**
 * Builds the 3 default x402 metered services.
 * If a live Testnet deployment exists, overlays the deployed provider address onto `risk-oracle`
 * while keeping distinct valid G... addresses for the other two services.
 */
export function createServiceCatalog(deployment = null) {
  const deployedProvider = deployment?.accounts?.provider || null;

  const definitions = [
    {
      serviceId: 'risk-oracle',
      name: 'Liquidity & Volatility Risk Oracle',
      category: 'Risk Telemetry',
      description:
        'Real-time Stellar DEX liquidity depth, 24h realized volatility, and Soroban pool slippage guardrails.',
      recipient: deployedProvider || SANDBOX_ADDRESSES.riskOracle,
      priceStroops: 120_000_000n, // 12 XLM
      endpoint: '/api/services/risk-oracle',
    },
    {
      serviceId: 'contract-audit',
      name: 'Soroban Static Invariant & TTL Auditor',
      category: 'Security Verification',
      description:
        'Deterministic static analysis of Soroban checked arithmetic, require_auth coverage, and ledger TTL safety.',
      recipient: SANDBOX_ADDRESSES.contractAudit,
      priceStroops: 200_000_000n, // 20 XLM
      endpoint: '/api/services/contract-audit',
    },
    {
      serviceId: 'market-brief',
      name: 'Stellar DEX Orderbook Spread Synthesizer',
      category: 'Market Intelligence',
      description:
        'Compact multi-hop Stellar SDEX and Soroban AMM spread brief with median execution quote and fee telemetry.',
      recipient: SANDBOX_ADDRESSES.marketBrief,
      priceStroops: 50_000_000n, // 5 XLM
      endpoint: '/api/services/market-brief',
    },
  ];

  return definitions.map((svc) => ({
    ...svc,
    priceDisplay: formatStroopsToXlm(svc.priceStroops),
  }));
}

/**
 * Produces a deterministic structured deliverable and its real SHA-256 preimage proof
 * for a given x402 service invocation.
 */
export function buildServiceDeliverable({
  serviceId,
  agentId = 'external-caller',
  ledgerSequence = 1_000_000,
  contractId = null,
}) {
  let deliverable;

  if (serviceId === 'risk-oracle') {
    deliverable = {
      serviceId: 'risk-oracle',
      reportType: 'STELLAR_LIQUIDITY_RISK_ORACLE_V1',
      requestedBy: agentId,
      ledgerSequence,
      pair: 'XLM/USDC',
      metrics: {
        realizedVolatility24hBps: 284,
        sdexBidDepth2PctXlm: '1425000.0000000',
        sdexAskDepth2PctXlm: '1398400.0000000',
        recommendedMaxSlippageBps: 35,
        liquidityHealthScore: 94,
        riskTier: 'LOW',
      },
      guardrailRecommendation: {
        safePerTxCapXlm: '25.0000000',
        haltCondition: 'realizedVolatility24hBps > 800',
      },
    };
  } else if (serviceId === 'contract-audit') {
    deliverable = {
      serviceId: 'contract-audit',
      reportType: 'SOROBAN_STATIC_INVARIANT_AUDIT_V1',
      requestedBy: agentId,
      ledgerSequence,
      targetContract: contractId || 'orbit-vault-wasm32v1',
      invariantsVerified: [
        'balance >= reserved_balance',
        'checked_add / checked_sub overflow protection',
        'require_auth enforced on all privileged & spending entrypoints',
        'rolling ledger window budget <= window_cap',
        'SHA-256 preimage verification before escrow release',
        'instance and persistent storage TTL extension enabled',
      ],
      findings: {
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        informational: 2,
      },
      verdict: 'PASS',
    };
  } else if (serviceId === 'market-brief') {
    deliverable = {
      serviceId: 'market-brief',
      reportType: 'STELLAR_DEX_SPREAD_BRIEF_V1',
      requestedBy: agentId,
      ledgerSequence,
      venues: ['Stellar SDEX', 'Soroban AMM Pool'],
      quotes: {
        xlmUsdcBestBid: '0.1184200',
        xlmUsdcBestAsk: '0.1185100',
        topOfBookSpreadBps: 8,
        medianBaseFeeStroops: '100',
        recommendedRoute: 'SDEX_DIRECT',
      },
      summary: 'Tight top-of-book spread (8 bps) with normal Soroban resource fee pressure.',
    };
  } else {
    throw new Error(`Unknown serviceId: ${serviceId}`);
  }

  const preimageUtf8 = canonicalJson(deliverable);
  const proofHash = sha256Hex(preimageUtf8);

  return {
    deliverable,
    preimageUtf8,
    proofHash,
    hashAlgorithm: 'sha256',
  };
}
