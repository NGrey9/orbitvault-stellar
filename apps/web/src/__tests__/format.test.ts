import { describe, expect, it } from 'vitest';
import {
  buildStellarExpertContractUrl,
  buildStellarExpertTxUrl,
  computeUsagePercent,
  formatXlm,
  isSafeExplorerUrl,
  parseStroops,
  truncateMiddle,
} from '../lib/format';

describe('format.ts — pure BigInt stroop arithmetic & security guards', () => {
  it('formats standard stroop values to XLM without floating-point drift', () => {
    expect(formatXlm(120000000)).toBe('12.00 XLM');
    expect(formatXlm('120000000')).toBe('12.00 XLM');
    expect(formatXlm(120000000n)).toBe('12.00 XLM');
    expect(formatXlm(0)).toBe('0.00 XLM');
    expect(formatXlm(15000000)).toBe('1.50 XLM');
    expect(formatXlm(10000000000n)).toBe('1,000.00 XLM');
  });

  it('preserves full 7-decimal stroop precision and handles negatives cleanly', () => {
    expect(formatXlm(1)).toBe('0.0000001 XLM');
    expect(formatXlm(123456789)).toBe('12.3456789 XLM');
    expect(formatXlm(12550000)).toBe('1.255 XLM');
    expect(formatXlm(-50000000)).toBe('-5.00 XLM');
    expect(formatXlm(-500000)).toBe('-0.05 XLM');
    expect(formatXlm(-1)).toBe('-0.0000001 XLM');
  });

  it('handles huge BigInt amounts beyond Number.MAX_SAFE_INTEGER accurately', () => {
    expect(formatXlm('90071992547409930000000')).toBe('9,007,199,254,740,993.00 XLM');
    expect(formatXlm('90071992547409930000001')).toBe('9,007,199,254,740,993.0000001 XLM');
  });

  it('supports fixed decimals rounding, guards NaN/Infinity decimals, and omits symbol when requested', () => {
    expect(formatXlm(123456789, { decimals: 2 })).toBe('12.35 XLM');
    expect(formatXlm(120000000, { decimals: 0, includeSymbol: false })).toBe('12');
    expect(formatXlm(25000000, { showSign: true })).toBe('+2.50 XLM');
    expect(formatXlm(0, { showSign: true })).toBe('0.00 XLM');
    expect(formatXlm(120000000, { decimals: Number.NaN })).toBe('12.00 XLM');
    expect(formatXlm(123456789, { decimals: Number.POSITIVE_INFINITY })).toBe('12.3456789 XLM');
  });

  it('safely parses malformed stroop inputs as 0n', () => {
    expect(parseStroops('not-a-number')).toBe(0n);
    expect(parseStroops(Number.NaN)).toBe(0n);
    expect(parseStroops(null)).toBe(0n);
    expect(parseStroops(undefined)).toBe(0n);
  });

  it('computes rolling window usage percentage via BigInt cleanly including short-circuit >= cap', () => {
    expect(computeUsagePercent('250000000', '1000000000')).toBe(25);
    expect(computeUsagePercent('1000000000', '1000000000')).toBe(100);
    expect(computeUsagePercent('1500000000', '1000000000')).toBe(100);
    expect(computeUsagePercent('99999999999999999999999999999', '1000000000')).toBe(100);
    expect(computeUsagePercent('0', '1000000000')).toBe(0);
    expect(computeUsagePercent('50000000', '0')).toBe(0);
  });

  it('truncates long hashes and addresses while leaving short strings intact', () => {
    expect(truncateMiddle(null)).toBe('—');
    expect(truncateMiddle('SHORT_ID', 6, 6)).toBe('SHORT_ID');
    expect(
      truncateMiddle('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC', 6, 5),
    ).toBe('CDLZFC...GCYSC');
  });

  it('strictly allows only allowlisted https:// Stellar explorers and blocks phishing/userinfo/unsafe schemes', () => {
    expect(isSafeExplorerUrl('https://stellar.expert/explorer/testnet/tx/abcdef123456')).toBe(true);
    expect(isSafeExplorerUrl('https://www.stellar.expert/explorer/testnet/contract/CABC')).toBe(true);
    expect(isSafeExplorerUrl('https://lab.stellar.org/transactions/tx/abc')).toBe(true);
    expect(isSafeExplorerUrl('https://testnet.steexp.com/tx/abc')).toBe(true);
    // Reject phishing hosts, subdomains, and userinfo spoofing
    expect(isSafeExplorerUrl('https://stellar.expert@evil.com/tx/abc')).toBe(false);
    expect(isSafeExplorerUrl('https://user:pass@stellar.expert/tx/abc')).toBe(false);
    expect(isSafeExplorerUrl('https://evil.com/phish')).toBe(false);
    expect(isSafeExplorerUrl('https://stellar.expert.evil.com/tx/abc')).toBe(false);
    // Reject non-https schemes & control chars
    expect(isSafeExplorerUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExplorerUrl('JAVASCRIPT:alert(document.cookie)')).toBe(false);
    expect(isSafeExplorerUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeExplorerUrl('http://stellar.expert/explorer/testnet/tx/abc')).toBe(false);
    expect(isSafeExplorerUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeExplorerUrl('')).toBe(false);
    expect(isSafeExplorerUrl('https://stellar.expert/tx/abc\nfoo')).toBe(false);
  });

  it('constructs validated Stellar Expert URLs only for well-formed IDs', () => {
    expect(
      buildStellarExpertTxUrl('a'.repeat(64)),
    ).toBe(`https://stellar.expert/explorer/testnet/tx/${'a'.repeat(64)}`);
    expect(buildStellarExpertTxUrl('javascript:alert(1)')).toBeNull();
    expect(
      buildStellarExpertContractUrl('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'),
    ).toBe(
      'https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    );
    expect(buildStellarExpertContractUrl('not-a-contract')).toBeNull();
  });
});
