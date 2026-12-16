import type { ChainKey, FlashLoanProviderKey } from '../types/arbitrage.ts';

const TOKEN_STYLE_MAP: Record<string, { bg: string; fg: string; label: string }> = {
  WETH: { bg: '#627EEA', fg: '#FFFFFF', label: 'Ξ' },
  ETH: { bg: '#627EEA', fg: '#FFFFFF', label: 'Ξ' },
  WBTC: { bg: '#F7931A', fg: '#FFFFFF', label: '₿' },
  BTC: { bg: '#F7931A', fg: '#FFFFFF', label: '₿' },
  USDC: { bg: '#2775CA', fg: '#FFFFFF', label: '$' },
  'USDC.E': { bg: '#2775CA', fg: '#FFFFFF', label: '$' },
  USDBC: { bg: '#2775CA', fg: '#FFFFFF', label: '$' },
  USDT: { bg: '#26A17B', fg: '#FFFFFF', label: '₮' },
  DAI: { bg: '#F5AC37', fg: '#0F172A', label: '◈' },
  ARB: { bg: '#28A0F0', fg: '#FFFFFF', label: 'A' },
  OP: { bg: '#FF0420', fg: '#FFFFFF', label: 'OP' },
  MATIC: { bg: '#8247E5', fg: '#FFFFFF', label: 'M' },
  POL: { bg: '#8247E5', fg: '#FFFFFF', label: 'P' },
  BNB: { bg: '#F0B90B', fg: '#0F172A', label: 'B' },
  WBNB: { bg: '#F0B90B', fg: '#0F172A', label: 'B' },
  AVAX: { bg: '#E84142', fg: '#FFFFFF', label: '▲' },
  WAVAX: { bg: '#E84142', fg: '#FFFFFF', label: '▲' },
  LINK: { bg: '#375BD2', fg: '#FFFFFF', label: '⬡' },
  UNI: { bg: '#FF007A', fg: '#FFFFFF', label: 'U' },
  AAVE: { bg: '#B6509E', fg: '#FFFFFF', label: 'A' },
  GMX: { bg: '#2D42FC', fg: '#FFFFFF', label: 'G' },
  PENDLE: { bg: '#15B2A2', fg: '#FFFFFF', label: 'P' },
  AERO: { bg: '#0052FF', fg: '#FFFFFF', label: '✈' },
};

const CHAIN_META_MAP: Partial<
  Record<ChainKey, { label: string; short: string; color: string; bg: string }>
> = {
  ethereum: { label: 'Ethereum', short: 'ETH', color: '#627EEA', bg: 'rgba(98,126,234,0.16)' },
  ethereum_sepolia: { label: 'Ethereum Sepolia', short: 'SEP', color: '#627EEA', bg: 'rgba(98,126,234,0.16)' },
  arbitrum: { label: 'Arbitrum', short: 'ARB', color: '#28A0F0', bg: 'rgba(40,160,240,0.16)' },
  base: { label: 'Base', short: 'BASE', color: '#0052FF', bg: 'rgba(0,82,255,0.16)' },
  base_sepolia: { label: 'Base Sepolia', short: 'BSEP', color: '#0052FF', bg: 'rgba(0,82,255,0.16)' },
  optimism: { label: 'Optimism', short: 'OP', color: '#FF0420', bg: 'rgba(255,4,32,0.15)' },
  polygon: { label: 'Polygon', short: 'MATIC', color: '#8247E5', bg: 'rgba(130,71,229,0.16)' },
  bsc: { label: 'BSC', short: 'BSC', color: '#F0B90B', bg: 'rgba(240,185,11,0.16)' },
  avalanche: { label: 'Avalanche', short: 'AVAX', color: '#E84142', bg: 'rgba(232,65,66,0.16)' },
};

function hashColor(input: string): string {
  const palette = ['#0284C7', '#7C3AED', '#059669', '#D97706', '#DB2777', '#4F46E5'];
  let sum = 0;
  for (let i = 0; i < input.length; i += 1) {
    sum = (sum * 31 + input.charCodeAt(i)) % 997;
  }
  return palette[sum % palette.length];
}

export function TokenIcon({
  symbol,
  size = 'md',
}: {
  symbol: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}) {
  const clean = symbol.trim().toUpperCase();
  const meta = TOKEN_STYLE_MAP[clean];
  const bg = meta?.bg ?? hashColor(clean);
  const fg = meta?.fg ?? '#FFFFFF';
  const glyph = meta?.label ?? clean.slice(0, 2);

  const dims =
    size === 'xs'
      ? 'w-4 h-4 text-[9px]'
      : size === 'sm'
        ? 'w-5 h-5 text-[10px]'
        : size === 'lg'
          ? 'w-8 h-8 text-xs'
          : 'w-6 h-6 text-[11px]';

  return (
    <span
      title={clean}
      className={`${dims} rounded-full inline-flex items-center justify-center font-bold shrink-0 ring-2 ring-white dark:ring-[#111724] select-none`}
      style={{ backgroundColor: bg, color: fg }}
    >
      {glyph}
    </span>
  );
}

export function PairIcons({
  baseSymbol,
  quoteSymbol,
  size = 'md',
}: {
  baseSymbol: string;
  quoteSymbol: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}) {
  return (
    <span className="inline-flex items-center shrink-0">
      <TokenIcon symbol={baseSymbol} size={size} />
      <span className="-ml-1.5 inline-flex">
        <TokenIcon symbol={quoteSymbol} size={size} />
      </span>
    </span>
  );
}

export function ChainIcon({
  chainId,
  size = 'sm',
}: {
  chainId: ChainKey;
  size?: 'xs' | 'sm' | 'md';
}) {
  const meta = CHAIN_META_MAP[chainId] ?? {
    label: chainId.toUpperCase(),
    short: chainId.slice(0, 4).toUpperCase(),
    color: '#FACC15',
    bg: 'rgba(250,204,21,0.16)',
  };
  const knownSvg =
    chainId === 'ethereum' ||
    chainId === 'arbitrum' ||
    chainId === 'base' ||
    chainId === 'optimism' ||
    chainId === 'polygon' ||
    chainId === 'bsc' ||
    chainId === 'avalanche';
  const dims =
    size === 'xs' ? 'w-3.5 h-3.5' : size === 'md' ? 'w-5 h-5' : 'w-4 h-4';

  return (
    <span
      title={meta.label}
      className={`${dims} rounded-full inline-flex items-center justify-center shrink-0`}
      style={{ backgroundColor: meta.bg, border: `1px solid ${meta.color}55` }}
    >
      <svg viewBox="0 0 16 16" className="w-2.5 h-2.5" aria-hidden="true">
        {chainId === 'ethereum' && (
          <path fill={meta.color} d="M8 1.5L3.5 8.2 8 10.8l4.5-2.6L8 1.5zm0 10.2L3.5 9.1 8 14.5l4.5-5.4L8 11.7z" />
        )}
        {chainId === 'arbitrum' && (
          <path fill={meta.color} d="M8 1.5L2.5 4.7v6.6L8 14.5l5.5-3.2V4.7L8 1.5zm-.6 9.8l-1.9-3.3 1.4-.8 1.9 3.3-1.4.8zm2.8-1.6L8.3 6.4l1.4-.8 1.9 3.3-1.4.8z" />
        )}
        {chainId === 'base' && (
          <circle cx="8" cy="8" r="5" fill={meta.color} />
        )}
        {chainId === 'optimism' && (
          <rect x="3" y="4.5" width="10" height="7" rx="3.5" fill={meta.color} />
        )}
        {chainId === 'polygon' && (
          <path fill={meta.color} d="M11 5.2L8 3.5 5 5.2v3.6l3 1.7 3-1.7V5.2z" />
        )}
        {chainId === 'bsc' && (
          <path fill={meta.color} d="M8 2.2l2.1 2.1L8 6.4 5.9 4.3 8 2.2zm-3.7 3.7L6.4 8 4.3 10.1 2.2 8l2.1-2.1zm7.4 0L13.8 8l-2.1 2.1L9.6 8l2.1-2.1zM8 9.6l2.1 2.1L8 13.8l-2.1-2.1L8 9.6z" />
        )}
        {chainId === 'avalanche' && (
          <path fill={meta.color} d="M8 2.5L2.5 12.8h3.1l2.4-4.6 2.4 4.6h3.1L8 2.5z" />
        )}
        {!knownSvg && <circle cx="8" cy="8" r="4" fill={meta.color} />}
      </svg>
    </span>
  );
}

export function DexIcon({
  dexName,
  size = 'sm',
}: {
  dexName: string;
  size?: 'xs' | 'sm' | 'md';
}) {
  const lower = dexName.toLowerCase();
  let bg = hashColor(lower);
  let label = dexName.slice(0, 1).toUpperCase();

  if (lower.includes('uniswap')) {
    bg = '#FF007A';
    label = 'U';
  } else if (lower.includes('sushi')) {
    bg = '#FA52A0';
    label = 'S';
  } else if (lower.includes('camelot')) {
    bg = '#E6A117';
    label = 'C';
  } else if (lower.includes('aerodrome')) {
    bg = '#0052FF';
    label = 'A';
  } else if (lower.includes('curve')) {
    bg = '#3B82F6';
    label = '∿';
  } else if (lower.includes('balancer')) {
    bg = '#6366F1';
    label = 'B';
  } else if (lower.includes('pancake')) {
    bg = '#1FC7D4';
    label = 'P';
  } else if (lower.includes('quick')) {
    bg = '#448AFF';
    label = 'Q';
  } else if (lower.includes('trader') || lower.includes('joe')) {
    bg = '#EF4444';
    label = 'J';
  } else if (lower.includes('velodrome')) {
    bg = '#E11D48';
    label = 'V';
  }

  const dims =
    size === 'xs'
      ? 'w-4 h-4 text-[9px]'
      : size === 'md'
        ? 'w-6 h-6 text-[11px]'
        : 'w-5 h-5 text-[10px]';

  return (
    <span
      title={dexName}
      className={`${dims} rounded-md inline-flex items-center justify-center font-bold text-white shrink-0 select-none`}
      style={{ backgroundColor: bg }}
    >
      {label}
    </span>
  );
}

export function getProviderLabel(provider: FlashLoanProviderKey): string {
  switch (provider) {
    case 'balancer_v2':
      return 'Balancer V2';
    case 'aave_v3':
      return 'Aave V3';
    case 'uniswap_v3':
      return 'Uniswap V3';
    case 'spark_dai':
      return 'Spark DAI';
    default:
      return 'Aave V3';
  }
}
