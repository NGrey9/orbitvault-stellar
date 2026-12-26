import {
  ExternalLink,
  Lock,
  Orbit,
  Radio,
  RotateCcw,
  ShieldAlert,
  Unlock,
} from 'lucide-react';
import {
  buildStellarExpertContractUrl,
  formatXlm,
  isSafeExplorerUrl,
  truncateMiddle,
} from '../lib/format';
import type { DeploymentProof, VaultSummary } from '../lib/types';

interface TopTelemetryHeaderProps {
  vault: VaultSummary;
  deployment: DeploymentProof | null;
  busyAction: string | null;
  onToggleFreeze: () => void;
  onResetSandbox: () => void;
}

export function TopTelemetryHeader({
  vault,
  deployment,
  busyAction,
  onToggleFreeze,
  onResetSandbox,
}: TopTelemetryHeaderProps) {
  const contractId = deployment?.contractId ?? vault.contractId;
  const rawExplorerUrl =
    deployment?.contractUrl || (contractId ? buildStellarExpertContractUrl(contractId) : null);
  const safeContractUrl = rawExplorerUrl && isSafeExplorerUrl(rawExplorerUrl) ? rawExplorerUrl : null;
  const isLiveTestnet = Boolean(contractId);

  return (
    <header className="telemetry-header">
      <div className="brand-cluster">
        <div className="brand-identity">
          <div className="brand-badge" aria-hidden="true">
            <Orbit size={22} />
          </div>
          <div className="brand-copy">
            <div className="brand-title-row">
              <h1>OrbitVault</h1>
              <span className="version-tag mono">SOROBAN v23</span>
            </div>
            <p className="brand-subtitle">
              AI Agent Policy Treasury &amp; SHA-256 x402 Delivery Escrow
            </p>
          </div>
        </div>

        <div className="network-pill-wrap">
          {isLiveTestnet ? (
            <div className="network-pill network-pill-live">
              <Radio size={13} className="pulse-icon" />
              <span>Stellar Testnet</span>
              {safeContractUrl ? (
                <a
                  href={safeContractUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="network-contract-link mono"
                  title={contractId ?? undefined}
                >
                  {truncateMiddle(contractId, 6, 5)}
                  <ExternalLink size={11} />
                </a>
              ) : (
                <span className="mono">{truncateMiddle(contractId, 6, 5)}</span>
              )}
            </div>
          ) : (
            <div className="network-pill network-pill-local">
              <Radio size={13} />
              <span>Local Policy Engine</span>
            </div>
          )}
        </div>
      </div>

      <div className="kpi-cluster" aria-label="Vault Treasury Balances">
        <div className="kpi-card">
          <span className="kpi-label">VAULT TOTAL</span>
          <strong className="kpi-value mono">{formatXlm(vault.balanceStroops)}</strong>
        </div>
        <div className="kpi-card kpi-available">
          <span className="kpi-label">AVAILABLE</span>
          <strong className="kpi-value mono">{formatXlm(vault.availableStroops)}</strong>
        </div>
        <div className="kpi-card kpi-escrow">
          <span className="kpi-label">ESCROWED</span>
          <strong className="kpi-value mono">{formatXlm(vault.reservedStroops)}</strong>
        </div>
      </div>

      <div className="header-actions">
        <button
          type="button"
          className={`btn-killswitch ${vault.frozen ? 'btn-killswitch-frozen' : ''}`}
          onClick={onToggleFreeze}
          disabled={busyAction !== null}
          aria-pressed={vault.frozen}
        >
          {vault.frozen ? (
            <>
              <Unlock size={15} />
              <span>Unfreeze Vault</span>
            </>
          ) : (
            <>
              <ShieldAlert size={15} />
              <span>Global Freeze</span>
            </>
          )}
        </button>

        <button
          type="button"
          className="btn-secondary"
          onClick={onResetSandbox}
          disabled={busyAction !== null}
          title="Reset local sandbox balances, budgets, and telemetry feed"
        >
          {busyAction === 'reset' ? <Lock size={14} /> : <RotateCcw size={14} />}
          <span>Reset Sandbox</span>
        </button>
      </div>
    </header>
  );
}
