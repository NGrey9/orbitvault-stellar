import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { isSafeExplorerUrl, truncateMiddle } from '../lib/format';
import type { DeploymentProof } from '../lib/types';

interface TestnetProofCardProps {
  deployment: DeploymentProof | null;
}

export function TestnetProofCard({ deployment }: TestnetProofCardProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard unavailable in restricted browser context
    }
  };

  const safeContractUrl =
    deployment?.contractUrl && isSafeExplorerUrl(deployment.contractUrl)
      ? deployment.contractUrl
      : null;
  const safeTokenUrl =
    deployment?.tokenUrl && isSafeExplorerUrl(deployment.tokenUrl)
      ? deployment.tokenUrl
      : null;

  return (
    <section className="dock-panel" aria-label="Stellar Testnet On-Chain Verification Proofs">
      <div className="panel-header">
        <div className="panel-title-wrap">
          <Globe size={17} className="icon-cyan" />
          <div>
            <h2>Stellar Testnet On-Chain Proof</h2>
            <p className="panel-subtitle">
              Real Soroban contract deployment, verified TXs &amp; RPC rejection proofs
            </p>
          </div>
        </div>
        <span
          className={`status-pill mono ${
            deployment ? 'pill-emerald' : 'pill-amber'
          }`}
        >
          {deployment ? 'VERIFIED ON TESTNET' : 'LOCAL ENGINE MODE'}
        </span>
      </div>

      {!deployment ? (
        <div className="empty-proof-state">
          <ShieldCheck size={24} className="icon-cyan" />
          <h3>Live Testnet Proof Pending Deployment</h3>
          <p>
            Run <code className="mono">npm run deploy:testnet</code> to deploy the Soroban WASM
            contract to Stellar Testnet and populate <code className="mono">deployments/testnet.json</code>{' '}
            with clickable Stellar Expert transaction proofs. The interactive policy &amp; x402
            escrow engine above is fully live right now.
          </p>
        </div>
      ) : (
        <div className="proof-content">
          <div className="contract-id-grid">
            <div className="id-box">
              <span className="meta-label">ORBITVAULT CONTRACT ID</span>
              <div className="id-row">
                {safeContractUrl ? (
                  <a
                    href={safeContractUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="contract-link mono"
                    title={deployment.contractId}
                  >
                    {truncateMiddle(deployment.contractId, 10, 8)}
                    <ExternalLink size={12} />
                  </a>
                ) : (
                  <span className="mono">{truncateMiddle(deployment.contractId, 10, 8)}</span>
                )}
                <button
                  type="button"
                  className="btn-icon-copy"
                  onClick={() => handleCopy('contract', deployment.contractId)}
                  aria-label="Copy Contract ID"
                  title="Copy full Contract ID"
                >
                  {copiedKey === 'contract' ? <Check size={13} /> : <Copy size={13} />}
                </button>
              </div>
            </div>

            {deployment.tokenId && (
              <div className="id-box">
                <span className="meta-label">NATIVE XLM SAC TOKEN ID</span>
                <div className="id-row">
                  {safeTokenUrl ? (
                    <a
                      href={safeTokenUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="contract-link mono"
                      title={deployment.tokenId}
                    >
                      {truncateMiddle(deployment.tokenId, 10, 8)}
                      <ExternalLink size={12} />
                    </a>
                  ) : (
                    <span className="mono">{truncateMiddle(deployment.tokenId, 10, 8)}</span>
                  )}
                  <button
                    type="button"
                    className="btn-icon-copy"
                    onClick={() => handleCopy('token', deployment.tokenId ?? '')}
                    aria-label="Copy Native XLM SAC ID"
                    title="Copy full XLM SAC ID"
                  >
                    {copiedKey === 'token' ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Verified On-Chain Transactions Table */}
          <div className="proof-subblock">
            <h3 className="subblock-title">Verified On-Chain Transactions</h3>
            {deployment.transactions.length === 0 ? (
              <p className="muted-note">No transaction proofs recorded yet.</p>
            ) : (
              <div className="tx-table-wrap">
                <table className="tx-table">
                  <thead>
                    <tr>
                      <th>Operation</th>
                      <th>Status</th>
                      <th>Transaction Hash</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deployment.transactions.map((tx) => {
                      const safeUrl = isSafeExplorerUrl(tx.explorerUrl) ? tx.explorerUrl : null;
                      return (
                        <tr key={`${tx.action}-${tx.txHash}`}>
                          <td>
                            <div className="tx-op-cell">
                              <span className="tx-op-name">{tx.label}</span>
                              {tx.details && <span className="tx-op-detail">{tx.details}</span>}
                            </div>
                          </td>
                          <td>
                            <span className="tx-status-chip">
                              <CheckCircle2 size={12} />
                              <span>{tx.status}</span>
                            </span>
                          </td>
                          <td className="mono">
                            {safeUrl ? (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-explorer-link"
                                title={tx.txHash}
                              >
                                {truncateMiddle(tx.txHash, 8, 8)}
                                <ExternalLink size={11} />
                              </a>
                            ) : (
                              <span>{truncateMiddle(tx.txHash, 8, 8)}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Live Soroban RPC Simulated Rejection Proofs */}
          {deployment.simulatedRejections.length > 0 && (
            <div className="proof-subblock">
              <h3 className="subblock-title">Soroban RPC Simulated Rejection Proofs</h3>
              <div className="rejection-list">
                {deployment.simulatedRejections.map((rej, idx) => (
                  <div key={`${rej.label}-${idx}`} className="rejection-row">
                    <div className="rejection-head">
                      <span className="rejection-label">
                        <ShieldAlert size={13} className="icon-crimson" />
                        {rej.label}
                      </span>
                      <span className="error-code-pill mono">
                        {typeof rej.errorCode === 'number'
                          ? `Error(Contract, #${rej.errorCode})`
                          : rej.errorName}
                        {typeof rej.errorCode === 'number' ? ` · ${rej.errorName}` : ''}
                      </span>
                    </div>
                    <p className="rejection-desc">{rej.description}</p>
                    {rej.rawError && (
                      <code className="rejection-raw mono">{rej.rawError}</code>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
