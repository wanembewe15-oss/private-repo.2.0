import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Play,
  Terminal,
  XCircle,
} from 'lucide-react';
import type {
  ChainKey,
  ContractExecutionRecord,
  ForkSimulationRequest,
  ForkSimulationResult,
} from '../types/arbitrage.ts';
import { decodeEvmRevertData } from '../lib/revertDecoder.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { authFetch } from '../utils/wallet.ts';
import { resolveMevRoute } from '../utils/mevRouter.ts';
import type { MevProtectionMode } from '../types/arbitrage.ts';
import { CANONICAL_TOKENS } from '../lib/tokenDecimals.ts';
import { isZeroOrBurnAddress } from '../lib/addressValidation.ts';
import { FORK_SIMULATION_LENDER_PROVIDER } from '../lib/forkSimulationLender.ts';

const CUSTOM_ASSET = '__custom__';
const SEPOLIA_DEFAULT_EXECUTOR = '0x275F6B0bbd83cb2B27dd39212aD3e2cA8a8A3676';
const DEFAULT_LOAN_TOKEN_AMOUNTS: Partial<Record<string, number>> = {
  WETH: 1,
  WBTC: 0.05,
  USDC: 1_000,
  USDT: 1_000,
};
const SEPOLIA_ASSETS: LoanAssetOption[] = [
  {
    symbol: 'WETH',
    address: '0xC558DBdd856501FCd9aaF1E62eae57A9F0629a3c',
    decimals: 18,
    approximatePriceUsd: 3_170,
  },
  {
    symbol: 'USDC',
    address: '0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8',
    decimals: 6,
    approximatePriceUsd: 1,
  },
];
const APPROXIMATE_ASSET_PRICES_USD: Record<string, number> = {
  WETH: 3_170,
  WBTC: 95_000,
  USDC: 1,
  USDT: 1,
  ARB: 0.75,
  wstETH: 3_300,
  cbBTC: 95_000,
  AERO: 0.7,
};
const ASSET_ORDER = ['WETH', 'USDC', 'USDT', 'WBTC', 'ARB', 'wstETH', 'cbBTC', 'AERO'];
const DEX_OPTIONS_BY_CHAIN: Partial<Record<ChainKey, string[]>> = {
  base: ['Aerodrome', 'Uniswap V3', 'BaseSwap', 'PancakeSwap V3', 'Curve'],
  arbitrum: ['Camelot V3', 'Uniswap V3', 'SushiSwap', 'Curve', 'Balancer V2'],
  ethereum: ['Uniswap V3', 'Curve', 'SushiSwap', 'Balancer V2'],
  avalanche: ['Trader Joe', 'Pangolin', 'Uniswap V3', 'Curve'],
  polygon: ['QuickSwap', 'Uniswap V3', 'Curve'],
  optimism: ['Velodrome', 'Uniswap V3', 'Curve'],
  bsc: ['PancakeSwap V3', 'Uniswap V3', 'Curve'],
};
const SEPOLIA_DEX_OPTIONS = ['Uniswap V3', 'SushiSwap', 'Curve'];
const CHAIN_SPECIFIC_ASSETS: Partial<
  Record<ChainKey, Array<{ symbol: string; address: string; decimals: number }>>
> = {
  arbitrum: [
    { symbol: 'wstETH', address: '0x5979D7b546E38E414F7E9822514be443A4800529', decimals: 18 },
  ],
  base: [
    { symbol: 'cbBTC', address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', decimals: 8 },
    { symbol: 'AERO', address: '0x940181a94A35A4569E4529A3CDfB74e38FD98631', decimals: 18 },
  ],
};

interface LoanAssetOption {
  symbol: string;
  address: string;
  decimals: number;
  approximatePriceUsd: number;
}

function getLoanAssetOptions(chainId: ChainKey, isSepolia = false): LoanAssetOption[] {
  if (isSepolia) return SEPOLIA_ASSETS;

  const canonicalOptions = Object.entries(CANONICAL_TOKENS[chainId] ?? [])
    .filter(([, token]) => token.symbol in APPROXIMATE_ASSET_PRICES_USD)
    .map(([address, token]) => ({
      symbol: token.symbol,
      address,
      decimals: token.decimals,
      approximatePriceUsd: APPROXIMATE_ASSET_PRICES_USD[token.symbol],
    }));
  const chainSpecificOptions = (CHAIN_SPECIFIC_ASSETS[chainId] ?? []).map((token) => ({
    ...token,
    approximatePriceUsd: APPROXIMATE_ASSET_PRICES_USD[token.symbol],
  }));
  const bySymbol = new Map(
    [...canonicalOptions, ...chainSpecificOptions].map((token) => [token.symbol, token])
  );
  return ASSET_ORDER.flatMap((symbol) => {
    const token = bySymbol.get(symbol);
    return token ? [token] : [];
  });
}

function getDexOptions(chainId: ChainKey, isSepolia = false): string[] {
  if (isSepolia) return SEPOLIA_DEX_OPTIONS;
  return DEX_OPTIONS_BY_CHAIN[chainId] ?? ['Uniswap V3', 'Curve'];
}

interface ForkSimulatorPrefill {
  chainId: ChainKey;
  chainIdNum: number;
  baseAsset: string;
  baseAssetAddress: string;
  baseAssetDecimals?: number;
  quoteAsset: string;
  optimalLoanUsd: number;
  assetPriceUsd: number | null;
  buyDex: string;
  sellDex: string;
  dataSource: 'live_dex' | 'reference_feed' | 'demo';
}

interface ForkSimulatorProps {
  executorAddress: string;
  getExecutorAddress?: (chainId: ChainKey) => string;
  onSetChainExecutorAddress?: (chainId: ChainKey, addr: string) => void;
  onChangeExecutorAddress?: (addr: string) => void;
  onOpenExecutorSetup?: (chainId?: ChainKey) => void;
  onQueueExecution?: (
    payload: Omit<ContractExecutionRecord, 'id' | 'chainIdNum' | 'chainName' | 'createdAt' | 'executedAt'>
  ) => Promise<void>;
  liveExecutionEnabled?: boolean;
  executionMode?: 'simulation' | 'live';
  isAuthenticated?: boolean;
  onRequestAuth?: () => void;
  prefill?: ForkSimulatorPrefill | null;
  customPrivateRpcUrls: Partial<Record<ChainKey, string>>;
  mevProtectionDefault: MevProtectionMode;
}

export function ForkSimulator({
  executorAddress,
  getExecutorAddress,
  onSetChainExecutorAddress,
  onChangeExecutorAddress,
  onOpenExecutorSetup,
  onQueueExecution,
  liveExecutionEnabled = false,
  executionMode = 'simulation',
  isAuthenticated = true,
  onRequestAuth,
  prefill = null,
  customPrivateRpcUrls,
  mevProtectionDefault,
}: ForkSimulatorProps) {
  const [chainId, setChainId] = useState<ChainKey>('arbitrum');
  const [isSepolia, setIsSepolia] = useState(false);
  const [lender, setLender] = useState<ForkSimulationRequest['lender']>('balancer');
  const [assetAddress, setAssetAddress] = useState<string>('0x82af49447d8a07e3bd95bd0d56f35241523fbab1');
  const [assetSymbol, setAssetSymbol] = useState<string>('WETH');
  const [assetDecimalsInput, setAssetDecimalsInput] = useState<string>('18');
  const [selectedAsset, setSelectedAsset] = useState<string>('WETH');
  const [prefillBaseAsset, setPrefillBaseAsset] = useState<string | null>(null);
  const [prefillChainId, setPrefillChainId] = useState<ChainKey | null>(null);
  const [prefillIsSepolia, setPrefillIsSepolia] = useState(false);
  const [prefillAssetPriceUsd, setPrefillAssetPriceUsd] = useState<number | null>(null);
  const [quoteAssetSymbol, setQuoteAssetSymbol] = useState('USDC');
  const [isCustomOverride, setIsCustomOverride] = useState(false);
  const defaultLoanAssetPriceUsd = APPROXIMATE_ASSET_PRICES_USD.WETH;
  const defaultLoanTokenAmount = 1;
  const [borrowUsd, setBorrowUsd] = useState<number>(
    defaultLoanTokenAmount * defaultLoanAssetPriceUsd
  );
  const [loanAssetPriceUsd, setLoanAssetPriceUsd] = useState<number | null>(
    defaultLoanAssetPriceUsd
  );
  const [loanAmountTokenInput, setLoanAmountTokenInput] = useState<string>(
    String(defaultLoanTokenAmount)
  );
  const [buyDex, setBuyDex] = useState<string>('Camelot V3');
  const [sellDex, setSellDex] = useState<string>('Uniswap V3');
  const [buyPriceUsd, setBuyPriceUsd] = useState<number>(3170.0);
  const [sellPriceUsd, setSellPriceUsd] = useState<number>(3198.0);
  const [slippageBps, setSlippageBps] = useState<number>(30);
  const [minProfitUsd, setMinProfitUsd] = useState<number>(15);
  const [buyCalldataOverride, setBuyCalldataOverride] = useState<string>('');
  const [sellCalldataOverride, setSellCalldataOverride] = useState<string>('');
  const [faultInjection, setFaultInjection] =
    useState<NonNullable<ForkSimulationRequest['faultInjection']>>('none');

  const [result, setResult] = useState<ForkSimulationResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [queuedOk, setQueuedOk] = useState<boolean>(false);

  // Standalone Raw Revert Hex Decoder
  const [rawHexInput, setRawHexInput] = useState<string>(
    '0x08c379a00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000742414c2335303700000000000000000000000000000000000000000000000000'
  );
  const decodedCustomHex = rawHexInput.trim() ? decodeEvmRevertData(rawHexInput.trim()) : null;

  const selectLoanAsset = (
    symbol: string,
    targetChainId = chainId,
    isManualSelection = true,
    targetIsSepolia = isSepolia
  ) => {
    if (symbol === CUSTOM_ASSET) {
      setSelectedAsset(CUSTOM_ASSET);
      setAssetAddress('');
      setAssetSymbol('');
      setAssetDecimalsInput('');
      setLoanAssetPriceUsd(null);
      setLoanAmountTokenInput('');
      if (isManualSelection) setIsCustomOverride(true);
      return;
    }

    const asset = getLoanAssetOptions(targetChainId, targetIsSepolia)
      .find((option) => option.symbol === symbol);
    if (!asset) return;

    const priceUsd =
      symbol === prefillBaseAsset &&
      targetChainId === prefillChainId &&
      targetIsSepolia === prefillIsSepolia &&
      prefillAssetPriceUsd !== null
        ? prefillAssetPriceUsd
        : symbol === assetSymbol && loanAssetPriceUsd
          ? loanAssetPriceUsd
          : asset.approximatePriceUsd;
    const loanAmount =
      DEFAULT_LOAN_TOKEN_AMOUNTS[symbol] ?? Number((borrowUsd / priceUsd).toFixed(4));
    setSelectedAsset(asset.symbol);
    setAssetAddress(asset.address);
    setAssetSymbol(asset.symbol);
    setAssetDecimalsInput(String(asset.decimals));
    setLoanAssetPriceUsd(priceUsd);
    setLoanAmountTokenInput(String(loanAmount));
    setBorrowUsd(loanAmount * priceUsd);
    if (isManualSelection) {
      setIsCustomOverride(
        targetChainId !== prefillChainId ||
          targetIsSepolia !== prefillIsSepolia ||
          asset.symbol !== prefillBaseAsset
      );
    }
  };

  useEffect(() => {
    if (!prefill) return;

    const requestedBaseAsset = prefill.baseAsset.trim();
    const isSepoliaPrefill = prefill.chainIdNum === 11155111;
    const tokenOption = getLoanAssetOptions(prefill.chainId, isSepoliaPrefill).find(
      (option) => option.symbol.toLowerCase() === requestedBaseAsset.toLowerCase()
    );
    const baseAsset = tokenOption?.symbol ?? requestedBaseAsset;
    const suppliedAddress = /^0x[0-9a-fA-F]{40}$/.test(prefill.baseAssetAddress)
      ? prefill.baseAssetAddress
      : '';
    const tokenPriceUsd =
      Number.isFinite(prefill.assetPriceUsd) && (prefill.assetPriceUsd ?? 0) > 0
        ? prefill.assetPriceUsd
        : tokenOption?.approximatePriceUsd ?? null;

    setChainId(prefill.chainId);
    setIsSepolia(isSepoliaPrefill);
    setSelectedAsset(baseAsset || CUSTOM_ASSET);
    setPrefillBaseAsset(baseAsset || null);
    setPrefillChainId(prefill.chainId);
    setPrefillIsSepolia(isSepoliaPrefill);
    setPrefillAssetPriceUsd(tokenPriceUsd);
    setQuoteAssetSymbol(prefill.quoteAsset || 'USDC');
    setIsCustomOverride(false);
    setAssetSymbol(baseAsset);
    setBuyDex(prefill.buyDex);
    setSellDex(prefill.sellDex);
    setAssetAddress(suppliedAddress || tokenOption?.address || '');
    setAssetDecimalsInput(
      prefill.baseAssetDecimals !== undefined
        ? String(prefill.baseAssetDecimals)
        : tokenOption
          ? String(tokenOption.decimals)
          : ''
    );

    if (isSepoliaPrefill) {
      setLender('aave');
    }

    if (
      tokenPriceUsd !== null &&
      tokenPriceUsd > 0 &&
      Number.isFinite(prefill.optimalLoanUsd) &&
      prefill.optimalLoanUsd >= 0
    ) {
      const loanAmount = Number((prefill.optimalLoanUsd / tokenPriceUsd).toFixed(4));
      setLoanAssetPriceUsd(tokenPriceUsd);
      setLoanAmountTokenInput(String(loanAmount));
      setBorrowUsd(loanAmount * tokenPriceUsd);
    } else {
      setLoanAssetPriceUsd(null);
      setLoanAmountTokenInput('');
      setBorrowUsd(prefill.optimalLoanUsd);
    }
  }, [prefill]);

  const configuredExecutor = getExecutorAddress ? getExecutorAddress(chainId) : executorAddress;
  const activeExecutor =
    isSepolia && isZeroOrBurnAddress(configuredExecutor)
      ? SEPOLIA_DEFAULT_EXECUTOR
      : configuredExecutor;
  const buyDexOptions = [
    ...new Set([
      ...(prefill?.chainId === chainId &&
      (prefill.chainIdNum === 11155111) === isSepolia
        ? [prefill.buyDex]
        : []),
      ...getDexOptions(chainId, isSepolia),
    ]),
  ];
  const sellDexOptions = [
    ...new Set([
      ...(prefill?.chainId === chainId &&
      (prefill.chainIdNum === 11155111) === isSepolia
        ? [prefill.sellDex]
        : []),
      ...getDexOptions(chainId, isSepolia),
    ]),
  ];
  const mevRoute = resolveMevRoute(
    isSepolia ? 11155111 : chainId,
    customPrivateRpcUrls,
    mevProtectionDefault
  );
  const effectiveMode: 'simulation' | 'live' =
    executionMode === 'live' && liveExecutionEnabled && prefill?.dataSource !== 'demo'
      ? 'live'
      : 'simulation';

  const runSimulation = async () => {
    if (!isAuthenticated) {
      setError('Sign in with Google to run server-side fork simulations.');
      onRequestAuth?.();
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const parsedDecimals =
        assetDecimalsInput.trim() !== '' ? Number(assetDecimalsInput.trim()) : undefined;
      const explicitAssetDecimals =
        parsedDecimals ??
        ({ WETH: 18, USDC: 6, USDT: 6, WBTC: 8 } as Record<string, number>)[assetSymbol.toUpperCase()] ??
        18;
      const res = await authFetch('/api/fork-simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId,
          ...(isSepolia ? { chainIdNum: 11155111 } : {}),
          ...(prefill ? { dataSource: prefill.dataSource } : {}),
          lender,
          assetAddress: assetAddress.trim(),
          assetSymbol: assetSymbol.trim(),
          assetDecimals: explicitAssetDecimals,
          quoteAddress: isSepolia ? SEPOLIA_ASSETS[1].address : '',
          quoteDecimals: 6,
          borrowUsd,
          buyDex,
          sellDex,
          buyPriceUsd,
          sellPriceUsd,
          buyLiquidityUsd: 8_000_000,
          sellLiquidityUsd: 12_000_000,
          slippageBps,
          minProfitUsd,
          executorAddress: activeExecutor,
          executionMode: effectiveMode,
          ...(buyCalldataOverride.trim() ? { buyCalldata: buyCalldataOverride.trim() } : {}),
          ...(sellCalldataOverride.trim() ? { sellCalldata: sellCalldataOverride.trim() } : {}),
          faultInjection,
        }),
      });
      if (res.status === 401) {
        onRequestAuth?.();
        throw new Error('Sign in with Google to run fork simulations.');
      }
      const json = await readApiJson<ForkSimulationResult>(res, '/api/fork-simulate');
      setResult(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fork simulation failed');
    } finally {
      setLoading(false);
    }
  };

  const traceSteps = [
    ['Flash loan', result?.success ? 'Loan received from Balancer' : 'Request rejected by Vault'],
    ['Swap leg 1', 'WETH -> USDC at detected DEX quote'],
    ['Swap leg 2', 'USDC -> WETH at sell-leg quote'],
    ['Repay', result?.success ? 'Principal + flash fee returned' : 'Repay check not reached'],
    ['Profit check', result?.success ? 'Net profit guard passed' : 'Guard reverted'],
    ['Transfer', result?.success ? 'Net profit returned to owner' : 'Skipped after revert'],
  ];
  const faultLabels: Array<{ key: NonNullable<ForkSimulationRequest['faultInjection']>; label: string }> = [
    { key: 'none', label: 'Normal execution' },
    { key: 'insufficient_lender_liquidity', label: 'Insufficient lender liquidity' },
    { key: 'slippage_exceeded', label: 'Slippage breach on leg 2' },
    { key: 'insufficient_profit', label: 'Unprofitable after gas' },
  ];

  return (
    <>
    <div className="font-mono text-[11px] text-slate-300">
      <div className="mb-3">
        <h1 className="font-sans text-lg font-semibold text-slate-100">Fork Sim</h1>
        <p className="mt-0.5 text-[10px] text-slate-500">Run the full 6-frame flash-loan transaction against chain state before you risk a cent.</p>
      </div>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[250px_1fr]">
        <aside className="h-fit rounded-md border border-slate-800 bg-[#0F1622] p-3">
          {prefill?.dataSource === 'demo' && <div className="mb-2 rounded border border-amber-400/30 bg-amber-400/10 px-2 py-1.5 text-[9px] text-amber-300">DEMO SAMPLE — illustrative data only. This route is forced to simulation and cannot be queued as live execution.</div>}
          <div className="mb-3 flex items-center gap-2 rounded border border-slate-800 bg-[#111A27] px-2 py-1.5">
            <span className="grid h-5 w-5 place-items-center rounded-full bg-cyan-400/15 text-cyan-300">⌁</span>
            <div><span className="block text-slate-300">{isCustomOverride ? 'Custom override' : prefill ? 'Prefilled from feed' : 'Default asset'}</span><span className="text-[9px] text-slate-500">{assetSymbol || 'Custom ERC-20'}/{quoteAssetSymbol} · {buyDex} &rarr; {sellDex}</span></div>
          </div>
          <label className="block text-[9px] text-slate-500">Fault scenario</label>
          <div className="mt-1 grid grid-cols-2 gap-1.5">
            {faultLabels.map((fault) => (
              <button key={fault.key} type="button" onClick={() => setFaultInjection(fault.key)} className={`h-[34px] rounded px-2 text-left text-[9px] ${faultInjection === fault.key ? 'border border-cyan-400/60 bg-cyan-400/10 text-cyan-300' : 'border border-slate-800 text-slate-500'}`}>{fault.label}</button>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-500">Network<select value={isSepolia ? 'sepolia' : chainId} onChange={(event) => {
              const nextIsSepolia = event.target.value === 'sepolia';
              const nextChainId = nextIsSepolia ? 'ethereum' : event.target.value as ChainKey;
              setChainId(nextChainId);
              setIsSepolia(nextIsSepolia);
              setLender(nextIsSepolia ? 'aave' : 'balancer');
              const nextDexOptions = getDexOptions(nextChainId, nextIsSepolia);
              const matchingPrefill =
                prefill?.chainId === nextChainId &&
                (prefill.chainIdNum === 11155111) === nextIsSepolia
                  ? prefill
                  : null;
              setBuyDex(matchingPrefill?.buyDex ?? nextDexOptions[0]);
              setSellDex(matchingPrefill?.sellDex ?? nextDexOptions[1] ?? nextDexOptions[0]);
              const assets = getLoanAssetOptions(nextChainId, nextIsSepolia);
              const nextAsset = assets.find((asset) => asset.symbol === selectedAsset) ?? assets[0];
              if (nextAsset) {
                selectLoanAsset(nextAsset.symbol, nextChainId, true, nextIsSepolia);
              } else {
                selectLoanAsset(CUSTOM_ASSET, nextChainId, true, nextIsSepolia);
              }
            }} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300"><option value="ethereum">Ethereum Mainnet</option><option value="sepolia">Sepolia (Testnet)</option><option value="arbitrum">Arbitrum One</option><option value="base">Base</option><option value="optimism">Optimism</option><option value="polygon">Polygon</option><option value="bsc">BNB Chain</option><option value="avalanche">Avalanche</option></select></label>
            <label className="text-[9px] text-slate-500">Lender<select value={lender} onChange={(event) => setLender(event.target.value as typeof lender)} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300"><option value="aave">Aave V3 Pool</option><option value="balancer">Balancer V2 Vault</option><option value="uniswap">Uniswap V3 Flash</option></select></label>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-500">Buy<select value={buyDex} onChange={(event) => setBuyDex(event.target.value)} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300">{buyDexOptions.map((dex) => <option key={dex} value={dex}>{dex}</option>)}</select></label>
            <label className="text-[9px] text-slate-500">Sell<select value={sellDex} onChange={(event) => setSellDex(event.target.value)} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300">{sellDexOptions.map((dex) => <option key={dex} value={dex}>{dex}</option>)}</select></label>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-500">
              Loan size · {loanAssetPriceUsd ? assetSymbol : 'USD'}
              <span className="mt-1 flex rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300">
                <input
                  type="number"
                  step="any"
                  min="0.0001"
                  value={loanAssetPriceUsd ? loanAmountTokenInput : borrowUsd}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (loanAssetPriceUsd) {
                      setLoanAmountTokenInput(value);
                      const amount = Number(value);
                      if (value === '' || Number.isFinite(amount)) {
                        setBorrowUsd(value === '' ? 0 : amount * loanAssetPriceUsd);
                      }
                    } else {
                      setBorrowUsd(Number(value));
                    }
                  }}
                  className="min-w-0 flex-1 bg-transparent outline-none"
                />
                <select
                  aria-label="Borrowed asset"
                  value={selectedAsset}
                  onChange={(event) => selectLoanAsset(event.target.value)}
                  className="ml-2 max-w-[105px] shrink-0 bg-transparent text-slate-300 outline-none"
                  title={loanAssetPriceUsd ? `Conversion price: $${loanAssetPriceUsd.toLocaleString()} per ${assetSymbol}` : 'Loan amount shown in USD until a token price is available'}
                >
                  {selectedAsset !== CUSTOM_ASSET &&
                    !getLoanAssetOptions(chainId, isSepolia).some((asset) => asset.symbol === selectedAsset) && (
                      <option value={selectedAsset}>{selectedAsset}</option>
                    )}
                  {getLoanAssetOptions(chainId, isSepolia).map((asset) => (
                    <option key={asset.symbol} value={asset.symbol}>{asset.symbol}</option>
                  ))}
                  <option value={CUSTOM_ASSET}>Custom ERC-20...</option>
                </select>
              </span>
            </label>
            <label className="text-[9px] text-slate-500">Max slippage (bps)<input type="number" value={slippageBps} onChange={(event) => setSlippageBps(Number(event.target.value))} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300" /></label>
          </div>
          {selectedAsset === CUSTOM_ASSET && (
            <details open className="mt-2 rounded border border-slate-800 bg-[#111A27] px-2 py-1.5">
              <summary className="cursor-pointer text-[9px] text-slate-400">Advanced custom token</summary>
              <label className="mt-2 block text-[9px] text-slate-500">
                Token address
                <input
                  type="text"
                  value={assetAddress}
                  onChange={(event) => {
                    const address = event.target.value;
                    const knownAsset = getLoanAssetOptions(chainId, isSepolia).find(
                      (asset) => asset.address.toLowerCase() === address.trim().toLowerCase()
                    );
                    if (knownAsset) {
                      selectLoanAsset(knownAsset.symbol);
                    } else {
                      setAssetAddress(address);
                      setAssetSymbol('');
                      setAssetDecimalsInput('');
                      setLoanAssetPriceUsd(null);
                      setLoanAmountTokenInput('');
                      setIsCustomOverride(true);
                    }
                  }}
                  placeholder="0x..."
                  className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 font-mono text-slate-300"
                />
              </label>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="text-[9px] text-slate-500">
                  Token symbol
                  <input
                    type="text"
                    value={assetSymbol}
                    onChange={(event) => {
                      const symbol = event.target.value;
                      const knownAsset = getLoanAssetOptions(chainId, isSepolia).find(
                        (asset) => asset.symbol.toLowerCase() === symbol.trim().toLowerCase()
                      );
                      if (knownAsset) {
                        selectLoanAsset(knownAsset.symbol);
                      } else {
                        setAssetSymbol(symbol);
                        setSelectedAsset(CUSTOM_ASSET);
                        setIsCustomOverride(true);
                      }
                    }}
                    className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300"
                  />
                </label>
                <label className="text-[9px] text-slate-500">
                  Decimals
                  <input
                    type="number"
                    min={0}
                    max={36}
                    value={assetDecimalsInput}
                    onChange={(event) => setAssetDecimalsInput(event.target.value)}
                    className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300"
                  />
                </label>
              </div>
            </details>
          )}
          <input value={buyCalldataOverride} onChange={(event) => setBuyCalldataOverride(event.target.value)} placeholder="Advanced: token, executor, custom calldata" className="mt-2 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-[9px] text-slate-300 placeholder:text-slate-600" />
          <div title={mevRoute.warning ?? mevRoute.endpointUrl} className={`mt-2 rounded border px-2 py-1.5 text-[9px] ${mevRoute.protected ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-300' : 'border-amber-500/25 bg-amber-500/[0.06] text-amber-300'}`}>
            <span className="text-slate-500">MEV route · </span>
            {mevRoute.status === 'sequencer_direct' ? 'Sequencer Direct' : mevRoute.protected && mevRoute.revertProtection ? `${mevRoute.providerLabel.startsWith('Flashbots Protect') ? 'Flashbots Protect' : mevRoute.providerLabel} · Revert-Safe` : mevRoute.protected ? mevRoute.providerLabel : 'Public RPC Warning'}
          </div>
          <button type="button" onClick={() => void runSimulation()} disabled={loading} className="mt-3 h-9 w-full rounded bg-cyan-400 font-sans text-xs font-bold text-slate-950 disabled:opacity-50">▶ {loading ? 'Running fork simulation...' : 'Run fork simulation'}</button>
          {error && <div className="mt-2 text-[9px] text-red-400">{error}</div>}
        </aside>
        <section className="rounded-md border border-slate-800 bg-[#0F1622] p-3">
          <div className="mb-2 flex items-center justify-between"><div><span className="font-sans text-sm font-semibold text-slate-200">Execution trace</span><span className="ml-2 text-[9px] text-slate-500">{result ? `pinned block #${result.pinnedBlock.toLocaleString()}` : 'pinned block 1532,452,911'}</span></div>{!result?.success && <span className="rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-[9px] text-red-300">{result ? 'Reverted at frame 1' : 'Reverted at frame 1'}</span>}</div>
          <div className="space-y-1.5">
            {traceSteps.map(([name, detail], index) => (
              <div key={name} className="grid grid-cols-[1.05fr_1fr_80px] items-center gap-3 rounded border border-slate-800/70 px-3 py-2">
                <div className="flex items-center gap-2"><span className={`grid h-5 w-5 place-items-center rounded-full ${index === 0 && faultInjection !== 'none' ? 'bg-red-400/20 text-red-300' : 'bg-cyan-400/15 text-cyan-300'}`}>{index === 0 && faultInjection !== 'none' ? '×' : index + 1}</span><span className="text-slate-300">{name}</span></div>
                <span className="text-[9px] text-slate-500">{detail}</span>
                <div><span className="block h-1 rounded bg-slate-800"><span className={`block h-full rounded ${index === 0 && faultInjection !== 'none' ? 'bg-red-400' : 'bg-cyan-400'}`} style={{ width: `${35 + index * 8}%` }} /></span><span className="mt-1 block text-right text-[9px] text-slate-500">{[12400, 8600, 9200, 3100, 4200, 1600][index].toLocaleString()} gas</span></div>
              </div>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-4 border-t border-slate-800 pt-3">
            <div><span className="text-[9px] text-slate-500">Gross spread</span><span className="mt-1 block text-slate-100">{prefill?.dataSource === 'demo' ? 'DEMO · ' : ''}$61,200</span></div>
            <div><span className="text-[9px] text-slate-500">Gas used</span><span className="mt-1 block text-slate-100">{prefill?.dataSource === 'demo' ? 'DEMO · ' : ''}{result ? result.estimatedGasUsed.toLocaleString() : '61,200'} gas · $1.08</span></div>
            <div><span className="text-[9px] text-slate-500">Loan fee</span><span className="mt-1 block text-slate-100">{prefill?.dataSource === 'demo' ? 'DEMO · ' : ''}${result ? (borrowUsd * result.lenderFeeBps / 10000).toFixed(2) : '0.00'}</span></div>
            <div><span className="text-[9px] text-slate-500">Net result</span><span className={`mt-1 block ${result?.success ? 'text-cyan-300' : 'text-red-400'}`}>{prefill?.dataSource === 'demo' ? 'DEMO · ' : ''}{result?.success ? `+$${result.netProfitUsd.toFixed(2)}` : 'Reverted · $0 loss'}</span></div>
          </div>
          <div className="mt-4"><div className="font-sans text-sm font-semibold text-slate-200">Revert decoder</div><label className="mt-2 block text-[9px] text-slate-500">Revert payload (hex)<textarea value={rawHexInput} onChange={(event) => setRawHexInput(event.target.value)} rows={3} className="mt-1 w-full resize-none rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-[9px] text-slate-400" /></label><div className="mt-2 rounded border border-amber-500/20 bg-amber-500/[0.08] px-3 py-2"><div className="text-[9px] text-amber-300">{decodedCustomHex?.errorType ?? 'BALANCER'} · BalancerVaultError</div><div className="mt-1 text-[9px] text-slate-300">{decodedCustomHex?.name ? `${decodedCustomHex.name}: ${decodedCustomHex.reason}` : 'INSUFFICIENT_FLASHLOAN_BALANCE: The Vault holds less of the requested loan asset.'}</div></div></div>
        </section>
      </div>
    </div>
    <div className="space-y-6">
      {false && (
      <>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Fork-Based Full Simulation &amp; Revert Decoder
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Simulate the atomic 6-frame flash-loan transaction against pinned chain state and live lender reserves, inspect gas per frame, and decode Solidity / Aave / Balancer / Uniswap revert payloads.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          {result?.success && onQueueExecution && prefill?.dataSource !== 'demo' && (
            <button
              type="button"
              onClick={async () => {
                await onQueueExecution({
                  chainId,
                  pair: `${assetSymbol.trim().toUpperCase() || 'WETH'}/USDC`,
                  route: `${buyDex} -> ${sellDex}`,
                  flashLoanProvider: FORK_SIMULATION_LENDER_PROVIDER[lender],
                  targetContract: activeExecutor,
                  calldataHex: result.calldataHex,
                  borrowUsd,
                  expectedNetProfitUsd: result.netProfitUsd,
                  estimatedGasUnits: result.estimatedGasUsed,
                  maxFeePerGasGwei: 1.5,
                  maxPriorityFeeGwei: 0.1,
                  status: 'waiting',
                  mode: 'queued',
                  detail: `Queued from Fork Sim (Block #${result.pinnedBlock.toLocaleString()}).`,
                  walletAddress: null,
                });
                setQueuedOk(true);
                setTimeout(() => setQueuedOk(false), 2000);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111724] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Clock className="w-3.5 h-3.5" />
              <span>{queuedOk ? 'Queued to History' : 'Queue Contract'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={runSimulation}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{loading ? 'Simulating Fork...' : 'Run Fork Simulation'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Simulation Inputs */}
        <div className="lg:col-span-4 bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Execution &amp; Fault Scenario
          </h3>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="fk-chain" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Network
              </label>
              <select
                id="fk-chain"
                value={chainId}
                onChange={(e) => setChainId(e.target.value as ChainKey)}
                className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="ethereum">Ethereum</option>
                <option value="arbitrum">Arbitrum</option>
                <option value="base">Base</option>
                <option value="optimism">Optimism</option>
                <option value="polygon">Polygon</option>
                <option value="bsc">BNB Chain</option>
                <option value="avalanche">Avalanche</option>
              </select>
            </div>

            <div>
              <label htmlFor="fk-lender" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Lender
              </label>
              <select
                id="fk-lender"
                value={lender}
                onChange={(e) =>
                  setLender(e.target.value as ForkSimulationRequest['lender'])
                }
                className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="aave">Aave V3 Pool</option>
                <option value="balancer">Balancer V2 Vault</option>
                <option value="uniswap">Uniswap V3 Flash</option>
              </select>
            </div>

            <div>
              <label htmlFor="fk-borrow" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Borrow Size (USD)
              </label>
              <input
                id="fk-borrow"
                type="number"
                min={500}
                step={1000}
                value={borrowUsd}
                onChange={(e) => setBorrowUsd(Number(e.target.value))}
                className="w-full px-2.5 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="fk-minp" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Min Profit Guard ($)
              </label>
              <input
                id="fk-minp"
                type="number"
                min={0}
                step={1}
                value={minProfitUsd}
                onChange={(e) => setMinProfitUsd(Number(e.target.value))}
                className="w-full px-2.5 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="fk-buy" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Buy Leg Price ($)
              </label>
              <input
                id="fk-buy"
                type="number"
                step={0.5}
                value={buyPriceUsd}
                onChange={(e) => setBuyPriceUsd(Number(e.target.value))}
                className="w-full px-2.5 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="fk-sell" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Sell Leg Price ($)
              </label>
              <input
                id="fk-sell"
                type="number"
                step={0.5}
                value={sellPriceUsd}
                onChange={(e) => setSellPriceUsd(Number(e.target.value))}
                className="w-full px-2.5 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="fk-buydex" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Buy DEX
              </label>
              <input
                id="fk-buydex"
                type="text"
                value={buyDex}
                onChange={(e) => setBuyDex(e.target.value)}
                className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="fk-selldex" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Sell DEX
              </label>
              <input
                id="fk-selldex"
                type="text"
                value={sellDex}
                onChange={(e) => setSellDex(e.target.value)}
                className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label htmlFor="fk-slip" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Max Slippage Cap (bps)
            </label>
            <input
              id="fk-slip"
              type="number"
              min={1}
              max={500}
              value={slippageBps}
              onChange={(e) => setSlippageBps(Number(e.target.value))}
              className="w-full px-2.5 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="grid grid-cols-1 gap-3">
            <div>
              <label htmlFor="fk-asset-addr" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Asset Token Address (optional)
              </label>
              <input
                id="fk-asset-addr"
                type="text"
                value={assetAddress}
                onChange={(e) => setAssetAddress(e.target.value)}
                placeholder="Auto (chain default WETH / wrapped native)"
                className="w-full px-2.5 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="fk-asset-sym" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Asset Symbol
                </label>
                <input
                  id="fk-asset-sym"
                  type="text"
                  value={assetSymbol}
                  onChange={(e) => setAssetSymbol(e.target.value)}
                  placeholder="Auto"
                  className="w-full px-2.5 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="fk-asset-dec" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Token Decimals
                </label>
                <input
                  id="fk-asset-dec"
                  type="number"
                  min={0}
                  max={36}
                  value={assetDecimalsInput}
                  onChange={(e) => setAssetDecimalsInput(e.target.value)}
                  placeholder="Auto-resolve"
                  className="w-full px-2.5 py-2 text-xs font-mono tabular-nums rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="fk-executor" className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Executor Contract ({effectiveMode === 'live' ? 'Live' : 'Simulation'})
                </label>
                {onOpenExecutorSetup && (
                  <button
                    type="button"
                    onClick={() => onOpenExecutorSetup(chainId)}
                    className="text-[11px] font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                  >
                    {effectiveMode === 'live' ? 'Verify / Deploy Live' : 'Deploy Sim / Verify'}
                  </button>
                )}
              </div>
              <input
                id="fk-executor"
                type="text"
                value={activeExecutor}
                onChange={(e) => {
                  if (onSetChainExecutorAddress) {
                    onSetChainExecutorAddress(chainId, e.target.value);
                  } else {
                    onChangeExecutorAddress?.(e.target.value);
                  }
                }}
                readOnly={!onSetChainExecutorAddress && !onChangeExecutorAddress}
                placeholder="0x..."
                className="w-full px-2.5 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="fk-buycall" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Custom Leg 1 Calldata (Base → Quote, optional — auto-encoded if blank)
              </label>
              <input
                id="fk-buycall"
                type="text"
                value={buyCalldataOverride}
                onChange={(e) => setBuyCalldataOverride(e.target.value)}
                placeholder="Auto-encoded via verified DEX router"
                className="w-full px-2.5 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div>
              <label htmlFor="fk-sellcall" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Custom Leg 2 Calldata (Quote → Base, optional — auto-encoded if blank)
              </label>
              <input
                id="fk-sellcall"
                type="text"
                value={sellCalldataOverride}
                onChange={(e) => setSellCalldataOverride(e.target.value)}
                placeholder="Auto-encoded via verified DEX router"
                className="w-full px-2.5 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div>
            <label htmlFor="fk-fault" className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
              Revert Fault Scenario Test
            </label>
            <select
              id="fk-fault"
              value={faultInjection}
              onChange={(e) =>
                setFaultInjection(
                  e.target.value as NonNullable<ForkSimulationRequest['faultInjection']>
                )
              }
              className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            >
              <option value="none">Normal Execution (Real State Checks)</option>
              <option value="insufficient_profit">Test InsufficientArbitrageProfit Revert</option>
              <option value="unauthorized_callback">Test UnauthorizedCallback Revert</option>
              <option value="insufficient_lender_liquidity">Test Insufficient Lender Liquidity</option>
              <option value="slippage_exceeded">Test Slippage Exceeded Revert</option>
              <option value="aave_reserve_paused">Test Aave Reserve Paused (Error 29)</option>
            </select>
          </div>

          {error && (
            <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}
        </div>

        {/* Right: Fork Trace & Revert Reason Output */}
        <div className="lg:col-span-8 space-y-5">
          {!result ? (
            <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-10 text-center space-y-3">
              <Terminal className="w-6 h-6 text-sky-500 mx-auto" />
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                Ready to simulate atomic flash-loan execution
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Click Run Fork Simulation to verify live lender liquidity at the pinned block, run eth_call against any deployed executor bytecode, and inspect frame-by-frame gas &amp; revert decoding.
              </p>
              <button
                type="button"
                onClick={runSimulation}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 transition-colors cursor-pointer"
              >
                Run Fork Simulation
              </button>
            </div>
          ) : (
            <>
              {/* Outcome Banner */}
              <div
                className={`p-4 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                  result.success
                    ? 'border-emerald-500/30 bg-emerald-500/10'
                    : result.revertInfo
                      ? 'border-red-500/30 bg-red-500/10'
                      : 'border-amber-500/30 bg-amber-500/10'
                }`}
              >
                <div className="flex items-start gap-3">
                  {result.success ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                  ) : result.revertInfo ? (
                    <XCircle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {prefill?.dataSource === 'demo' ? 'DEMO SAMPLE · ' : ''}{result.success
                        ? `Verified Simulation Succeeded · Net +$${result.netProfitUsd.toFixed(2)}`
                        : result.revertInfo
                          ? `Simulation Reverted · ${result.revertInfo.name}`
                          : result.isSimulatedExecutor && result.executionMode === 'simulation'
                            ? `Simulation Ready (${result.assetDecimals} dec) · Simulated Executor (Est. Net +$${result.netProfitUsd.toFixed(2)})`
                            : `ABI Trace Simulated (${result.assetDecimals} dec) · Deployment Unverified`}
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 font-mono tabular-nums">
                      Block #{result.pinnedBlock.toLocaleString()} · {result.rpcEndpoint} ({result.rpcLatencyMs} ms) · {result.estimatedGasUsed.toLocaleString()} gas · Stage: {result.validationSummary.stage}
                    </div>
                  </div>
                </div>
                <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
                  {result.executorHasCode
                    ? `eth_call: ${result.ethCallResult}`
                    : result.isSimulatedExecutor && result.executionMode === 'simulation'
                      ? 'Executor: Simulated (No On-Chain Code)'
                      : 'Executor: no deployed bytecode'}
                </div>
              </div>

              {/* 4-Stage Validation Breakdown */}
              <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2.5">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                  <div
                    className={`px-2.5 py-1.5 rounded border ${
                      result.validationSummary.observedOpportunity
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                    }`}
                  >
                    1. Observed: {result.validationSummary.observedOpportunity ? 'PASS' : 'FAIL'}
                  </div>
                  <div
                    className={`px-2.5 py-1.5 rounded border ${
                      result.validationSummary.estimatedProfitability
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    2. Est. Profit: {result.validationSummary.estimatedProfitability ? 'PASS' : 'FAIL'}
                  </div>
                  <div
                    className={`px-2.5 py-1.5 rounded border ${
                      result.validationSummary.simulatedExecutableRoute
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    3. Sim. Route: {result.validationSummary.simulatedExecutableRoute ? 'PASS' : 'NO'}
                  </div>
                  <div
                    className={`px-2.5 py-1.5 rounded border ${
                      result.validationSummary.verifiedContractAndDeployment
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    4. Verified Deploy: {result.validationSummary.verifiedContractAndDeployment ? 'PASS' : 'NO'}
                  </div>
                </div>
                {result.validationSummary.reasons.length > 0 && (
                  <ul className="text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5 list-disc list-inside">
                    {result.validationSummary.reasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                )}
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                  <div>Quote Source: {result.quoteData.quoteSource}</div>
                  <div>Leg 1 Calldata ({sellDex} · Base→Quote): {Math.max(0, (result.buyCalldata.length - 2) / 2)}B</div>
                  <div>Leg 2 Calldata ({buyDex} · Quote→Base): {Math.max(0, (result.sellCalldata.length - 2) / 2)}B</div>
                </div>
              </div>

              {/* Decoded Revert Card if failed */}
              {result.revertInfo && (
                <div className="bg-white dark:bg-[#111724] border border-red-500/40 rounded-lg p-5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-red-600 dark:text-red-400">
                      Decoded Revert Reason · {result.revertInfo.errorType}
                    </span>
                    <span className="text-xs font-mono text-slate-500">
                      {result.revertInfo.name}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {result.revertInfo.reason}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    <strong>Remediation:</strong> {result.revertInfo.remediation}
                  </p>
                  <div className="p-2.5 rounded bg-slate-100 dark:bg-[#0B0F17] font-mono text-[11px] text-slate-500 break-all">
                    Raw Revert Hex: {result.revertInfo.rawHex}
                  </div>
                </div>
              )}

              {/* 6-Step Execution Trace Table */}
              <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Atomic Call-Frame Trace
                  </h3>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    Lender liquidity:{' '}
                    {result.lenderVerifiedLiquidityUsd != null
                      ? `$${result.lenderVerifiedLiquidityUsd.toLocaleString()}`
                      : 'N/A'}{' '}
                    · Fee: {result.lenderFeeBps} bps
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-4">Frame</th>
                        <th className="py-2.5 px-3">Contract</th>
                        <th className="py-2.5 px-3 text-right">Gas</th>
                        <th className="py-2.5 px-3">State</th>
                        <th className="py-2.5 px-4">Trace Detail</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                      {result.trace.map((step) => (
                        <tr key={step.step} className="h-11">
                          <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {step.operation}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                            {step.contract.slice(0, 8)}...{step.contract.slice(-4)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {step.gasUsed.toLocaleString()}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {step.status === 'ok' ? (
                              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>OK</span>
                              </span>
                            ) : step.status === 'reverted' ? (
                              <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium">
                                <XCircle className="w-3.5 h-3.5" />
                                <span>REVERTED</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-slate-400 font-medium">
                                <AlertTriangle className="w-3.5 h-3.5" />
                                <span>SKIPPED</span>
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">
                            {step.detail}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {/* Standalone Raw EVM Revert Hex Decoder */}
          <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Standalone EVM Revert Payload Decoder
            </h3>
            <input
              type="text"
              value={rawHexInput}
              onChange={(e) => setRawHexInput(e.target.value)}
              placeholder="Paste raw revert bytes (0x08c379a0..., 0x4e487b71..., or custom error selector)"
              className="w-full px-3 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
            />
            {decodedCustomHex && (
              <div className="text-xs space-y-1 text-slate-600 dark:text-slate-300">
                <div>
                  <strong className="text-slate-900 dark:text-slate-100">
                    {decodedCustomHex.errorType} · {decodedCustomHex.name}:
                  </strong>{' '}
                  {decodedCustomHex.reason}
                </div>
                <div className="text-slate-500 dark:text-slate-400">
                  {decodedCustomHex.remediation}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      </>)}
    </div>
    </>
  );
}
