export type AttackType =
  | 'runaway_cap'
  | 'window_exhaust'
  | 'rogue_recipient'
  | 'frozen_vault';

export type KillSwitchAction = 'revoke' | 'restore' | 'freeze' | 'unfreeze';

export interface VaultSummary {
  contractId: string | null;
  network: string;
  tokenSymbol: string;
  balanceStroops: string;
  reservedStroops: string;
  availableStroops: string;
  frozen: boolean;
  paymentCount: number;
  escrowCount: number;
  owner?: string;
  tokenId?: string;
  currentLedger?: number;
}

export interface AgentSessionView {
  agentId: string;
  name: string;
  role: string;
  address: string;
  perTxCapStroops: string;
  windowCapStroops: string;
  windowSpentStroops: string;
  windowLedgers: number;
  expiresAtLedger: number;
  allowedRecipients: string[];
  allowedServiceIds: string[];
  revoked: boolean;
}

export interface ServiceCatalogItem {
  serviceId: string;
  name: string;
  description: string;
  category: string;
  recipient: string;
  priceStroops: string;
  priceDisplay: string;
  endpoint: string;
}

export type EscrowStatus = 'Open' | 'Settled' | 'Refunded';

export interface EscrowView {
  escrowId: number | string;
  agentId: string;
  serviceId?: string;
  provider: string;
  amountStroops: string;
  taskHash: string;
  expectedProofHash: string;
  preimage?: string;
  deadlineLedger?: number;
  status: EscrowStatus;
  txHash?: string;
  createdAt?: string;
  settledAt?: string;
}

export type TelemetryEventCategory =
  | 'payment'
  | 'escrow'
  | 'attack'
  | 'kill_switch'
  | 'system';

export type TelemetrySeverity = 'success' | 'warning' | 'error' | 'info';

export interface X402ChallengeView {
  scheme: string;
  network: string;
  contractId: string | null;
  asset: string;
  recipient: string;
  priceStroops: string;
  priceDisplay: string;
  serviceId: string;
}

export interface TelemetryEvent {
  id: string;
  timestamp: string;
  type: string;
  category: TelemetryEventCategory;
  severity: TelemetrySeverity;
  title: string;
  message: string;
  agentId?: string;
  serviceId?: string;
  amountStroops?: string;
  txHash?: string;
  explorerUrl?: string;
  proofHash?: string;
  deliverableHash?: string;
  preimage?: string;
  errorCode?: number;
  errorName?: string;
  deliverable?: unknown;
  x402Challenge?: X402ChallengeView;
}

export interface VaultStateResponse {
  vault: VaultSummary;
  sessions: AgentSessionView[];
  escrows: EscrowView[];
  events: TelemetryEvent[];
  services: ServiceCatalogItem[];
}

export interface DeploymentTransactionProof {
  label: string;
  action: string;
  txHash: string;
  explorerUrl: string;
  status: string;
  ledger?: number;
  details?: string;
}

export interface SimulatedRejectionProof {
  label: string;
  errorCode?: number;
  errorName: string;
  rawError?: string;
  description: string;
}

export interface DeploymentProof {
  network: string;
  contractId: string;
  contractUrl: string;
  tokenId: string | null;
  tokenUrl: string | null;
  deployedAt?: string;
  owner?: string;
  agentPublicKey?: string;
  providerPublicKey?: string;
  transactions: DeploymentTransactionProof[];
  simulatedRejections: SimulatedRejectionProof[];
}

export interface DemoActionResult {
  ok: boolean;
  blocked: boolean;
  errorCode?: number;
  errorName?: string;
  reason?: string;
  deliverable?: unknown;
  deliverableHash?: string;
  proofHash?: string;
  txHash?: string;
  explorerUrl?: string;
  x402Challenge?: X402ChallengeView;
  state: VaultStateResponse;
  event?: TelemetryEvent;
}

export interface OrbitalImpulse {
  id: number;
  kind: 'payment' | 'escrow' | 'blocked';
  agentId?: string;
  serviceId?: string;
  label: string;
  detail?: string;
}

export interface ActionFeedback {
  id: number;
  tone: 'success' | 'warning' | 'error' | 'info';
  headline: string;
  detail: string;
  errorCode?: number;
  errorName?: string;
  txHash?: string;
  explorerUrl?: string;
  proofHash?: string;
  deliverableHash?: string;
  deliverable?: unknown;
  x402Challenge?: X402ChallengeView;
}
