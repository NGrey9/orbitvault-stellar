const STROOPS_PER_XLM = 10_000_000n;
const MAX_DECIMALS = 7;

const ALLOWED_EXPLORER_HOSTS = new Set([
  'stellar.expert',
  'www.stellar.expert',
  'lab.stellar.org',
  'testnet.steexp.com',
]);

export interface FormatXlmOptions {
  /** Fixed decimal places (0..7). When omitted, displays at least 2 decimals and preserves full significant stroop precision up to 7 decimals. */
  decimals?: number;
  /** Appends symbol (e.g. " XLM") when true. Defaults to true. */
  includeSymbol?: boolean;
  /** Currency symbol suffix. Defaults to "XLM". */
  symbol?: string;
  /** Prefixes positive non-zero values with "+" when true. */
  showSign?: boolean;
}

export function parseStroops(value: string | number | bigint | null | undefined): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return 0n;
    }
    return BigInt(Math.trunc(value));
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed)) {
      return BigInt(trimmed);
    }
  }
  return 0n;
}

function formatWithCommas(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatXlm(
  stroops: string | number | bigint | null | undefined,
  options: FormatXlmOptions = {},
): string {
  const { includeSymbol = true, symbol = 'XLM', showSign = false } = options;
  const raw = parseStroops(stroops);
  const isNegative = raw < 0n;
  const absRaw = isNegative ? -raw : raw;

  let whole: bigint;
  let fracStr: string;

  if (typeof options.decimals === 'number' && Number.isFinite(options.decimals)) {
    const decimals = Math.max(0, Math.min(MAX_DECIMALS, Math.trunc(options.decimals)));
    const dropDigits = MAX_DECIMALS - decimals;
    const scale = 10n ** BigInt(dropDigits);
    const half = scale / 2n;
    const rounded = dropDigits > 0 ? (absRaw + half) / scale : absRaw;
    const fracScale = 10n ** BigInt(decimals);
    whole = rounded / fracScale;
    const remainder = rounded % fracScale;
    fracStr = decimals > 0 ? remainder.toString().padStart(decimals, '0') : '';
  } else {
    whole = absRaw / STROOPS_PER_XLM;
    const remainder = absRaw % STROOPS_PER_XLM;
    const fullFrac = remainder.toString().padStart(MAX_DECIMALS, '0');
    const trimmedFrac = fullFrac.replace(/0+$/, '');
    fracStr = trimmedFrac.length >= 2 ? trimmedFrac : fullFrac.slice(0, 2);
  }

  const isEffectiveZero = whole === 0n && (fracStr === '' || /^0+$/.test(fracStr));
  const signPrefix =
    isNegative && !isEffectiveZero ? '-' : showSign && !isEffectiveZero ? '+' : '';
  const wholeFormatted = formatWithCommas(whole.toString());
  const numberPart = fracStr.length > 0 ? `${wholeFormatted}.${fracStr}` : wholeFormatted;

  return includeSymbol ? `${signPrefix}${numberPart} ${symbol}` : `${signPrefix}${numberPart}`;
}

export function computeUsagePercent(
  spentStroops: string | number | bigint | null | undefined,
  capStroops: string | number | bigint | null | undefined,
): number {
  const spent = parseStroops(spentStroops);
  const cap = parseStroops(capStroops);
  if (cap <= 0n || spent <= 0n) {
    return 0;
  }
  if (spent >= cap) {
    return 100;
  }
  const scaled = (spent * 1000n) / cap;
  const pct = Number(scaled) / 10;
  return Math.max(0, Math.min(100, pct));
}

export function truncateMiddle(
  value: string | null | undefined,
  head = 6,
  tail = 6,
): string {
  if (!value) {
    return '—';
  }
  const trimmed = value.trim();
  if (trimmed.length <= head + tail + 3) {
    return trimmed;
  }
  return `${trimmed.slice(0, head)}...${trimmed.slice(-tail)}`;
}

export function isSafeExplorerUrl(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username !== '' || parsed.password !== '') {
      return false;
    }
    return ALLOWED_EXPLORER_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function buildStellarExpertTxUrl(txHash: string | null | undefined): string | null {
  if (!txHash || !/^[0-9a-fA-F]{16,128}$/.test(txHash.trim())) {
    return null;
  }
  return `https://stellar.expert/explorer/testnet/tx/${txHash.trim()}`;
}

export function buildStellarExpertContractUrl(contractId: string | null | undefined): string | null {
  if (!contractId || !/^C[A-Z2-7]{20,64}$/.test(contractId.trim())) {
    return null;
  }
  return `https://stellar.expert/explorer/testnet/contract/${contractId.trim()}`;
}

export function formatTelemetryTime(iso: string | null | undefined): string {
  if (!iso) {
    return '--:--:--';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '--:--:--';
  }
  return date.toLocaleTimeString(undefined, {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
