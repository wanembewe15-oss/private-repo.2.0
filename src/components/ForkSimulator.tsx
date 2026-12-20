import { useEffect, useState } from 'react';
import { ethers } from 'ethers';
import {
  Clock,
  Play,
} from 'lucide-react';
import type {
  ArbitrageOpportunity,
  ChainKey,
  ContractExecutionRecord,
  ForkSimulationRequest,
  ForkSimulationResult,
} from '../types/arbitrage.ts';
import { decodeEvmRevertData } from '../lib/revertDecoder.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { authFetch } from '../utils/wallet.ts';
import { getMevProtectionModeForChain, resolveMevRoute } from '../utils/mevRouter.ts';
import type { MevProtectionMode } from '../types/arbitrage.ts';
import { CANONICAL_TOKENS } from '../lib/tokenDecimals.ts';
import { isZeroOrBurnAddress } from '../lib/addressValidation.ts';
import { FORK_SIMULATION_LENDER_PROVIDER } from '../lib/forkSimulationLender.ts';
import type { OptimalBorrowAmountResult } from '../lib/arbitrage.ts';
import type { TradeWorkflowStepId } from '../lib/workflowPrompts.ts';
import { TradeWorkflowPrompts } from './TradeWorkflowPrompts.tsx';
import { evaluateProfitGate, FORK_PREFILLS_STORAGE_KEY, type SavedForkPrefill } from '../lib/forkPrefills.ts';

const CUSTOM_ASSET = '__custom__';
const SEPOLIA_DEFAULT_EXECUTOR = '0x275F6B0bbd83cb2B27dd39212aD3e2cA8a8A3676';
const CHAIN_ID_NUMBERS: Record<ChainKey, number> = {
  ethereum: 1,
  ethereum_sepolia: 11155111,
  arbitrum: 42161,
  base: 8453,
  base_sepolia: 84532,
  optimism: 10,
  polygon: 137,
  bsc: 56,
  avalanche: 43114,
  celo: 42220,
  linea: 59144,
  zksync: 324,
  sonic: 146,
  unichain: 130,
  world: 480,
  xlayer: 196,
  ink: 57073,
};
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
  ethereum_sepolia: ['Uniswap V3'],
  base_sepolia: ['Uniswap V3'],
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
  quoteAssetAddress?: string;
  quoteAssetDecimals?: number;
  buyPairAddress?: string;
  sellPairAddress?: string;
  optimalLoanUsd: number;
  assetPriceUsd: number | null;
  buyPriceUsd?: number;
  sellPriceUsd?: number;
  expectedNetUsd?: number;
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
  ) => Promise<ContractExecutionRecord>;
  onExecuteLive?: (opportunity: ArbitrageOpportunity, optimalLoanUsd: number, effectiveNetUsd: number) => Promise<void>;
  liveExecutionEnabled?: boolean;
  executionMode?: 'simulation' | 'live';
  isAuthenticated?: boolean;
  onRequestAuth?: () => void;
  prefill?: ForkSimulatorPrefill | null;
  customPrivateRpcUrls: Partial<Record<ChainKey, string>>;
  mevProtectionDefault: MevProtectionMode;
  onNavigateWorkflowStep?: (step: TradeWorkflowStepId) => void;
  onOpenFullGuide?: () => void;
}

type BorrowOptimizationResponse = OptimalBorrowAmountResult & {
  minBorrowAmountUsd: number;
  maxBorrowAmountUsd: number;
  estimatedGasCostUsd: number;
  flashLoanFeeBps: number;
  quoteBlockNumber: number;
};

function bpsToPercentString(bps: number): string { return `${(Number.isFinite(bps) ? bps / 100 : 0).toFixed(2)}%`; }

const MIN_SLIPPAGE_BPS = 1;
const MAX_SLIPPAGE_BPS = 500;
function clampSlippageBps(val: unknown, fallback = 25): number { const n = typeof val === "number" ? val : Number(val); return Number.isFinite(n) && String(val ?? "").trim() !== "" ? Math.min(MAX_SLIPPAGE_BPS, Math.max(MIN_SLIPPAGE_BPS, Math.round(n))) : fallback; }

export function ForkSimulator({
  executorAddress,
  getExecutorAddress,
  onSetChainExecutorAddress,
  onChangeExecutorAddress,
  onOpenExecutorSetup,
  onQueueExecution,
  onExecuteLive,
  liveExecutionEnabled = false,
  executionMode = 'simulation',
  isAuthenticated = true,
  onRequestAuth,
  prefill = null,
  customPrivateRpcUrls,
  mevProtectionDefault,
  onNavigateWorkflowStep,
  onOpenFullGuide,
}: ForkSimulatorProps) {
  const [chainId, setChainId] = useState<ChainKey>('arbitrum');
  const [isSepolia, setIsSepolia] = useState(false);
  const [sepoliaChainIdNum, setSepoliaChainIdNum] = useState(11155111);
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
  const [quoteAssetAddress, setQuoteAssetAddress] = useState(
    getLoanAssetOptions('arbitrum').find((asset) => asset.symbol === 'USDC')?.address ??
      SEPOLIA_ASSETS[1].address
  );
  const [quoteAssetDecimals, setQuoteAssetDecimals] = useState(6);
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
  const [minProfitUsd, setMinProfitUsd] = useState<number>(0.5);
  const [buyCalldataOverride, setBuyCalldataOverride] = useState<string>('');
  const [sellCalldataOverride, setSellCalldataOverride] = useState<string>('');
  const [buyPoolAddressInput, setBuyPoolAddressInput] = useState<string>('');
  const [sellPoolAddressInput, setSellPoolAddressInput] = useState<string>('');
  const [buyPoolIdInput, setBuyPoolIdInput] = useState<string>('');
  const [sellPoolIdInput, setSellPoolIdInput] = useState<string>('');
  const [buyCurveIInput, setBuyCurveIInput] = useState<string>('');
  const [buyCurveJInput, setBuyCurveJInput] = useState<string>('');
  const [sellCurveIInput, setSellCurveIInput] = useState<string>('');
  const [sellCurveJInput, setSellCurveJInput] = useState<string>('');
  const [manualBuyPool, setManualBuyPool] = useState(false);
  const [manualSellPool, setManualSellPool] = useState(false);
  const [manualBuyPoolId, setManualBuyPoolId] = useState(false);
  const [manualSellPoolId, setManualSellPoolId] = useState(false);
  const [poolResolutionLoading, setPoolResolutionLoading] = useState(false);
  const [poolResolutionError, setPoolResolutionError] = useState<string | null>(null);
  const [poolResolutionFallback, setPoolResolutionFallback] = useState(false);
  const [buyPoolLiquidityUsd, setBuyPoolLiquidityUsd] = useState<number | null>(null);
  const [sellPoolLiquidityUsd, setSellPoolLiquidityUsd] = useState<number | null>(null);
  const [buyPoolFeePpm, setBuyPoolFeePpm] = useState<number | null>(null);
  const [sellPoolFeePpm, setSellPoolFeePpm] = useState<number | null>(null);
  const [borrowOptimization, setBorrowOptimization] =
    useState<BorrowOptimizationResponse | null>(null);
  const [optimizationLoading, setOptimizationLoading] = useState(false);
  const [faultInjection, setFaultInjection] =
    useState<NonNullable<ForkSimulationRequest['faultInjection']>>('none');

  const [result, setResult] = useState<ForkSimulationResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [queuedOk, setQueuedOk] = useState<boolean>(false);
  const [liveExecPending, setLiveExecPending] = useState(false);
  const [liveExecNotice, setLiveExecNotice] = useState<string | null>(null);
  const [prefillNameInput, setPrefillNameInput] = useState<string>(''); const [triEnabled, setTriEnabled] = useState(false); const [midAssetSymbolInput, setMidAssetSymbolInput] = useState('cbBTC'); const [midAssetAddressInput, setMidAssetAddressInput] = useState('0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf'); const [hop3DexInput, setHop3DexInput] = useState('Uniswap V3'); const [hop3PoolAddressInput, setHop3PoolAddressInput] = useState('');
  const [selectedSavedId, setSelectedSavedId] = useState<string>('');
  const [savedPrefills, setSavedPrefills] = useState<SavedForkPrefill[]>(() => {
    try { return JSON.parse(localStorage.getItem(FORK_PREFILLS_STORAGE_KEY) || '[]'); } catch { return []; }
  });

  // Standalone Raw Revert Hex Decoder
  const [rawHexInput, setRawHexInput] = useState<string>('');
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
      setIsCustomOverride(true);
    }
  };

  const manualBuyPoolAddress = manualBuyPool ? buyPoolAddressInput.trim() : '';
  const manualSellPoolAddress = manualSellPool ? sellPoolAddressInput.trim() : '';
  const manualBuyPoolIdValue = manualBuyPoolId ? buyPoolIdInput.trim() : '';
  const manualSellPoolIdValue = manualSellPoolId ? sellPoolIdInput.trim() : '';

  useEffect(() => {
    if (!prefill) return;

    const requestedBaseAsset = prefill.baseAsset.trim();
    const isSepoliaPrefill = prefill.chainIdNum === 11155111 || prefill.chainIdNum === 84532;
    const tokenOption = getLoanAssetOptions(prefill.chainId, isSepoliaPrefill).find(
      (option) => option.symbol.toLowerCase() === requestedBaseAsset.toLowerCase()
    );
    const baseAsset = tokenOption?.symbol ?? requestedBaseAsset;
    const requestedQuoteAsset = prefill.quoteAsset?.trim() || 'USDC';
    const quoteOption = getLoanAssetOptions(prefill.chainId, isSepoliaPrefill).find(
      (option) => option.symbol.toLowerCase() === requestedQuoteAsset.toLowerCase()
    );
    const suppliedAddress = /^0x[0-9a-fA-F]{40}$/.test(prefill.baseAssetAddress)
      ? prefill.baseAssetAddress
      : '';
    const tokenPriceUsd =
      Number.isFinite(prefill.assetPriceUsd) && (prefill.assetPriceUsd ?? 0) > 0
        ? prefill.assetPriceUsd
        : tokenOption?.approximatePriceUsd ?? null;

    setChainId(prefill.chainId);
    setIsSepolia(isSepoliaPrefill);
    if (isSepoliaPrefill) setSepoliaChainIdNum(prefill.chainIdNum);
    setSelectedAsset(baseAsset || CUSTOM_ASSET);
    setPrefillBaseAsset(baseAsset || null);
    setPrefillChainId(prefill.chainId);
    setPrefillIsSepolia(isSepoliaPrefill);
    setPrefillAssetPriceUsd(tokenPriceUsd);
    setQuoteAssetSymbol(quoteOption?.symbol ?? requestedQuoteAsset);
    setQuoteAssetAddress(
      /^0x[0-9a-fA-F]{40}$/.test(prefill.quoteAssetAddress ?? '')
        ? prefill.quoteAssetAddress!
        : quoteOption?.address ?? ''
    );
    setQuoteAssetDecimals(prefill.quoteAssetDecimals ?? quoteOption?.decimals ?? 6);
    setIsCustomOverride(false);
    setAssetSymbol(baseAsset);
    setBuyDex(prefill.buyDex);
    setSellDex(prefill.sellDex);
    setBuyPoolAddressInput(prefill.buyPairAddress ?? '');
    setSellPoolAddressInput(prefill.sellPairAddress ?? '');
    setManualBuyPool(false);
    setManualSellPool(false);
    setBuyPoolIdInput('');
    setSellPoolIdInput('');
    setManualBuyPoolId(false);
    setManualSellPoolId(false);
    setBuyCurveIInput('');
    setBuyCurveJInput('');
    setSellCurveIInput('');
    setSellCurveJInput('');
    if (
      typeof prefill.buyPriceUsd === "number" &&
      Number.isFinite(prefill.buyPriceUsd) &&
      prefill.buyPriceUsd > 0 &&
      typeof prefill.sellPriceUsd === "number" &&
      Number.isFinite(prefill.sellPriceUsd) &&
      prefill.sellPriceUsd > 0
    ) {
      setBuyPriceUsd(prefill.buyPriceUsd);
      setSellPriceUsd(prefill.sellPriceUsd);
    }
    if (typeof prefill.expectedNetUsd === "number" && Number.isFinite(prefill.expectedNetUsd) && prefill.expectedNetUsd > 0) {
      setMinProfitUsd(Math.max(0.5, Number((prefill.expectedNetUsd * 0.4).toFixed(2))));
    } else {
      setMinProfitUsd(0.5);
    }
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
      prefill.optimalLoanUsd > 0
    ) {
      const loanAmount = Number((prefill.optimalLoanUsd / tokenPriceUsd).toFixed(4));
      setLoanAssetPriceUsd(tokenPriceUsd);
      setLoanAmountTokenInput(String(loanAmount));
      setBorrowUsd(loanAmount * tokenPriceUsd);
    } else if (tokenPriceUsd !== null && tokenPriceUsd > 0) {
      const fallbackAmount = 1;
      setLoanAssetPriceUsd(tokenPriceUsd);
      setLoanAmountTokenInput(String(fallbackAmount));
      setBorrowUsd(fallbackAmount * tokenPriceUsd);
    } else {
      setLoanAssetPriceUsd(null);
      setLoanAmountTokenInput('');
      setBorrowUsd(prefill.optimalLoanUsd > 0 ? prefill.optimalLoanUsd : 1000);
    }
  }, [prefill]);

  useEffect(() => {
    let cancelled = false;
    if (!ethers.isAddress(assetAddress) || !ethers.isAddress(quoteAssetAddress)) {
      setPoolResolutionLoading(false);
      setPoolResolutionError('Select a valid base/quote token pair before resolving pools.');
      setBorrowOptimization(null);
      setBuyPoolLiquidityUsd(null);
      setSellPoolLiquidityUsd(null);
      setBuyPoolFeePpm(null);
      setSellPoolFeePpm(null);
      if (!manualBuyPool) setBuyPoolAddressInput('');
      if (!manualSellPool) setSellPoolAddressInput('');
      return () => {
        cancelled = true;
      };
    }

    setPoolResolutionLoading(true);
    setPoolResolutionError(null);
    setPoolResolutionFallback(false);
    setBorrowOptimization(null);
    setBuyPoolLiquidityUsd(null);
    setSellPoolLiquidityUsd(null);
    setBuyPoolFeePpm(null);
    setSellPoolFeePpm(null);
    if (!manualBuyPool) setBuyPoolAddressInput('');
    if (!manualSellPool) setSellPoolAddressInput('');
    if (!manualBuyPoolId) setBuyPoolIdInput('');
    if (!manualSellPoolId) setSellPoolIdInput('');
    setBuyCurveIInput('');
    setBuyCurveJInput('');
    setSellCurveIInput('');
    setSellCurveJInput('');

    void (async () => {
      try {
        const response = await authFetch('/api/fork-resolve-pools', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chainId,
            ...(isSepolia ? { chainIdNum: sepoliaChainIdNum } : {}),
            assetAddress,
            quoteAddress: quoteAssetAddress,
            buyDex,
            sellDex,
            ...(manualBuyPoolAddress
              ? { buyPairAddress: manualBuyPoolAddress }
              : {}),
            ...(manualSellPoolAddress
              ? { sellPairAddress: manualSellPoolAddress }
              : {}),
            ...(manualBuyPoolIdValue
              ? { buyPoolId: manualBuyPoolIdValue }
              : {}),
            ...(manualSellPoolIdValue
              ? { sellPoolId: manualSellPoolIdValue }
              : {}),
          }),
        });
        const resolved = await readApiJson<
          | { pools: []; fallbackSpot: true }
          | {
              fallbackSpot?: false;
              buyPool: {
                poolAddress: string;
                poolId: string | null;
                curveI: number | null;
                curveJ: number | null;
                liquidityUsd: number | null;
                feePpm: number | null;
              };
              sellPool: {
                poolAddress: string;
                poolId: string | null;
                curveI: number | null;
                curveJ: number | null;
                liquidityUsd: number | null;
                feePpm: number | null;
              };
            }
        >(response, '/api/fork-resolve-pools');
        if (cancelled) return;
        if (!('buyPool' in resolved)) {
          setPoolResolutionFallback(true);
          setError(null);
          return;
        }
        if (!manualBuyPool) setBuyPoolAddressInput(resolved.buyPool.poolAddress);
        if (!manualSellPool) setSellPoolAddressInput(resolved.sellPool.poolAddress);
        if (!manualBuyPoolId) setBuyPoolIdInput(resolved.buyPool.poolId ?? '');
        if (!manualSellPoolId) setSellPoolIdInput(resolved.sellPool.poolId ?? '');
        setBuyPoolLiquidityUsd(resolved.buyPool.liquidityUsd);
        setSellPoolLiquidityUsd(resolved.sellPool.liquidityUsd);
        setBuyPoolFeePpm(resolved.buyPool.feePpm);
        setSellPoolFeePpm(resolved.sellPool.feePpm);
        setBuyCurveIInput(resolved.buyPool.curveI === null ? '' : String(resolved.buyPool.curveI));
        setBuyCurveJInput(resolved.buyPool.curveJ === null ? '' : String(resolved.buyPool.curveJ));
        setSellCurveIInput(resolved.sellPool.curveI === null ? '' : String(resolved.sellPool.curveI));
        setSellCurveJInput(resolved.sellPool.curveJ === null ? '' : String(resolved.sellPool.curveJ));
      } catch (error) {
        if (cancelled) return;
        setPoolResolutionError(error instanceof Error ? error.message : 'Pool resolution failed.');
      } finally {
        if (!cancelled) setPoolResolutionLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    assetAddress,
    quoteAssetAddress,
    chainId,
    isSepolia,
    buyDex,
    sellDex,
    manualBuyPool,
    manualSellPool,
    manualBuyPoolId,
    manualSellPoolId,
    manualBuyPoolAddress,
    manualSellPoolAddress,
    manualBuyPoolIdValue,
    manualSellPoolIdValue,
  ]);

  const configuredExecutor = getExecutorAddress ? getExecutorAddress(chainId) : executorAddress;
  const activeExecutor =
    isSepolia && isZeroOrBurnAddress(configuredExecutor)
      ? SEPOLIA_DEFAULT_EXECUTOR
      : configuredExecutor;
  const selectedChainIdNum = isSepolia ? sepoliaChainIdNum : CHAIN_ID_NUMBERS[chainId];
  useEffect(() => {
    setResult(null);
    setRawHexInput('');
  }, [chainId, isSepolia, activeExecutor]);
  const currentResult =
    result &&
    result.chainId === chainId &&
    result.chainIdNum === selectedChainIdNum &&
    result.executorAddress?.toLowerCase() === activeExecutor.toLowerCase()
      ? result
      : null;
  const buyDexOptions = [
    ...new Set([
      ...(prefill?.chainId === chainId &&
      ([11155111, 84532].includes(prefill.chainIdNum)) === isSepolia
        ? [prefill.buyDex]
        : []),
      ...getDexOptions(chainId, isSepolia),
    ]),
  ];
  const sellDexOptions = [
    ...new Set([
      ...(prefill?.chainId === chainId &&
      ([11155111, 84532].includes(prefill.chainIdNum)) === isSepolia
        ? [prefill.sellDex]
        : []),
      ...getDexOptions(chainId, isSepolia),
    ]),
  ];
  const mevChainId = isSepolia ? sepoliaChainIdNum : chainId;
  const forkMevProtection = getMevProtectionModeForChain(
    mevChainId,
    mevProtectionDefault
  );
  const mevRoute = resolveMevRoute(
    mevChainId,
    customPrivateRpcUrls,
    forkMevProtection
  );
  const effectiveMode: 'simulation' | 'live' =
    executionMode === 'live' && liveExecutionEnabled && prefill?.dataSource !== 'demo'
      ? 'live'
      : 'simulation';
  const knownPoolLiquidity = [buyPoolLiquidityUsd, sellPoolLiquidityUsd]
    .filter((value): value is number => value !== null && Number.isFinite(value) && value > 0);
  const borrowSliderMaxUsd = Math.max(
    1,
    Math.min(
      1_000_000,
      knownPoolLiquidity.length > 0
        ? Math.min(...knownPoolLiquidity.map((liquidityUsd) => liquidityUsd * 0.1))
        : Math.max(10_000, borrowUsd * 4)
    )
  );
  const optimizationCurve = borrowOptimization?.profitCurve ?? [];
  const curveMinProfit = Math.min(0, ...optimizationCurve.map((point) => point.netProfitUsd));
  const curveMaxProfit = Math.max(0, ...optimizationCurve.map((point) => point.netProfitUsd));
  const curveRange = Math.max(curveMaxProfit - curveMinProfit, 1);
  const curvePolyline = optimizationCurve
    .map((point, index) => {
      const x = optimizationCurve.length > 1
        ? (index / (optimizationCurve.length - 1)) * 220
        : 110;
      const y = 52 - ((point.netProfitUsd - curveMinProfit) / curveRange) * 44;
      return `${x},${y}`;
    })
    .join(' ');

  const setBorrowAmountUsd = (amountUsd: number) => {
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) return;
    setBorrowUsd(amountUsd);
    if (loanAssetPriceUsd && loanAssetPriceUsd > 0) {
      setLoanAmountTokenInput(String(Number((amountUsd / loanAssetPriceUsd).toFixed(8))));
    }
  };

  const optimizeBorrowSize = async () => {
    if (!isAuthenticated) {
      setError('Sign in with Google to quote an optimal borrow amount.');
      onRequestAuth?.();
      return;
    }
    if (
      poolResolutionLoading ||
      poolResolutionFallback ||
      !ethers.isAddress(buyPoolAddressInput) ||
      !ethers.isAddress(sellPoolAddressInput) ||
      !loanAssetPriceUsd ||
      loanAssetPriceUsd <= 0
    ) {
      setError('Resolve verified Buy and Sell pools and a base-token USD price before optimizing.');
      return;
    }
    setOptimizationLoading(true);
    setError(null);
    try {
      const parsedDecimals =
        assetDecimalsInput.trim() !== '' ? Number(assetDecimalsInput.trim()) : undefined;
      const assetDecimals =
        parsedDecimals ??
        ({ WETH: 18, USDC: 6, USDT: 6, WBTC: 8 } as Record<string, number>)[assetSymbol.toUpperCase()] ??
        18;
      const response = await authFetch('/api/fork-optimize-borrow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId,
          ...(isSepolia ? { chainIdNum: sepoliaChainIdNum } : {}),
          lender,
          assetAddress: assetAddress.trim(),
          assetDecimals,
          quoteAddress: quoteAssetAddress,
          quoteDecimals: quoteAssetDecimals,
          assetPriceUsd: loanAssetPriceUsd,
          borrowUsd,
          minBorrowAmountUsd: Math.min(100, borrowSliderMaxUsd * 0.01),
          maxBorrowUsd: borrowSliderMaxUsd,
          buyDex,
          sellDex,
          buyPairAddress: buyPoolAddressInput.trim(),
          sellPairAddress: sellPoolAddressInput.trim(), ...(triEnabled && ethers.isAddress(hop3PoolAddressInput.trim().toLowerCase()) && ethers.isAddress(midAssetAddressInput.trim().toLowerCase()) ? { midAssetAddress: midAssetAddressInput.trim(), midAssetSymbol: midAssetSymbolInput.trim() || 'MID', hop3Dex: hop3DexInput, hop3PairAddress: hop3PoolAddressInput.trim() } : {}),
          ...(buyPoolIdInput.trim() ? { buyPoolId: buyPoolIdInput.trim() } : {}),
          ...(sellPoolIdInput.trim() ? { sellPoolId: sellPoolIdInput.trim() } : {}),
        }),
      });
      if (response.status === 401) {
        onRequestAuth?.();
        throw new Error('Sign in with Google to quote an optimal borrow amount.');
      }
      const optimized = await readApiJson<BorrowOptimizationResponse>(
        response,
        '/api/fork-optimize-borrow'
      );
      setBorrowOptimization(optimized);
      setBorrowAmountUsd(optimized.optimalBorrowAmountUsd);
    } catch (optimizationError) {
      setError(
        optimizationError instanceof Error
          ? optimizationError.message
          : 'Borrow-size optimization failed.'
      );
    } finally {
      setOptimizationLoading(false);
    }
  };

  const runSimulation = async (): Promise<ForkSimulationResult | null> => {
    if (poolResolutionFallback) {
      setError(null);
      return null;
    }
    if (!isAuthenticated) {
      setError('Sign in with Google to run server-side fork simulations.');
      onRequestAuth?.();
      return null;
    }
    if (!Number.isFinite(borrowUsd) || borrowUsd <= 0) {
      setError('Enter a loan amount greater than 0 before running Fork Sim.');
      return null;
    }
    if (!Number.isFinite(buyPriceUsd) || buyPriceUsd <= 0 || !Number.isFinite(sellPriceUsd) || sellPriceUsd <= 0) {
      setError('Buy price and sell price must both be greater than $0.');
      return null;
    }
    if (poolResolutionLoading) {
      setError('Wait for Buy and Sell pool resolution to finish before simulating.');
      return null;
    }
    if (
      poolResolutionError ||
      !ethers.isAddress(buyPoolAddressInput) ||
      !ethers.isAddress(sellPoolAddressInput)
    ) {
      setError(poolResolutionError ?? 'A verified Buy and Sell pool is required before simulation.');
      return null;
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
          ...(isSepolia ? { chainIdNum: sepoliaChainIdNum } : {}),
          ...(prefill ? { dataSource: prefill.dataSource } : {}),
          lender,
          assetAddress: assetAddress.trim(),
          assetSymbol: assetSymbol.trim(),
          assetDecimals: explicitAssetDecimals,
          quoteAddress: quoteAssetAddress,
          quoteDecimals: quoteAssetDecimals,
          borrowUsd,
          buyDex,
          sellDex,
          buyPairAddress: buyPoolAddressInput.trim(),
          sellPairAddress: sellPoolAddressInput.trim(), ...(triEnabled && ethers.isAddress(hop3PoolAddressInput.trim().toLowerCase()) && ethers.isAddress(midAssetAddressInput.trim().toLowerCase()) ? { midAssetAddress: midAssetAddressInput.trim(), midAssetSymbol: midAssetSymbolInput.trim() || 'MID', hop3Dex: hop3DexInput, hop3PairAddress: hop3PoolAddressInput.trim() } : {}),
          ...(buyPoolIdInput.trim() ? { buyPoolId: buyPoolIdInput.trim() } : {}),
          ...(sellPoolIdInput.trim() ? { sellPoolId: sellPoolIdInput.trim() } : {}),
          ...(Number.isInteger(Number(buyCurveIInput)) && buyCurveIInput !== ''
            ? { buyCurveI: Number(buyCurveIInput) }
            : {}),
          ...(Number.isInteger(Number(buyCurveJInput)) && buyCurveJInput !== ''
            ? { buyCurveJ: Number(buyCurveJInput) }
            : {}),
          ...(Number.isInteger(Number(sellCurveIInput)) && sellCurveIInput !== ''
            ? { sellCurveI: Number(sellCurveIInput) }
            : {}),
          ...(Number.isInteger(Number(sellCurveJInput)) && sellCurveJInput !== ''
            ? { sellCurveJ: Number(sellCurveJInput) }
            : {}),
          buyPriceUsd,
          sellPriceUsd,
          buyLiquidityUsd: 8_000_000,
          sellLiquidityUsd: 12_000_000,
          slippageBps,
          minProfitUsd,
          executorAddress: activeExecutor,
          executionMode: effectiveMode,
          mevProtection: forkMevProtection,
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
      setRawHexInput(json.revertInfo?.rawHex ?? '');
      return json;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fork simulation failed');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const lenderDisplayLabel =
    lender === 'aave' ? 'Aave V3 Pool' : lender === 'balancer' ? 'Balancer V2 Vault' : 'Uniswap V3 Flash';
  const defaultTraceSteps = [
    { step: 1, operation: '1. FlashBorrow', detail: `Borrow ${assetSymbol || 'asset'} from ${lenderDisplayLabel}`, gasUsed: 64_200, status: 'pending' as const },
    { step: 2, operation: '2. CallbackAuth', detail: 'Verify lender callback & reentrancy lock', gasUsed: 18_400, status: 'pending' as const },
    { step: 3, operation: `3. Leg 1 SellBase (${sellDex})`, detail: `${assetSymbol || 'Base'} -> ${quoteAssetSymbol} via ${sellDex}`, gasUsed: 112_800, status: 'pending' as const },
    { step: 4, operation: `4. Leg 2 BuyBase (${buyDex})`, detail: `${quoteAssetSymbol} -> ${assetSymbol || 'Base'} via ${buyDex}`, gasUsed: 108_500, status: 'pending' as const },
    { step: 5, operation: '5. RepayLender', detail: 'Return principal + flash-loan fee', gasUsed: 28_100, status: 'pending' as const },
    { step: 6, operation: '6. MinProfitInvariant', detail: `Require net profit >= $${minProfitUsd.toFixed(2)}`, gasUsed: 13_400, status: 'pending' as const },
  ];
  const displayedSteps = currentResult?.trace ?? defaultTraceSteps;
  const revertedStep = currentResult?.trace.find((step) => step.status === 'reverted');
  const estimatedGrossSpreadUsd = (borrowUsd * Math.max(0, sellPriceUsd - buyPriceUsd)) / Math.max(buyPriceUsd, 0.0001);
  const activeRevert = decodedCustomHex ?? currentResult?.revertInfo ?? null;
  const formattedRevertReason = activeRevert
    ? activeRevert.reason.startsWith(`${activeRevert.name}:`)
      ? activeRevert.reason
      : `${activeRevert.name}: ${activeRevert.reason}`
    : null;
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
      <TradeWorkflowPrompts
        currentStep="fork_sim"
        onNavigateStep={onNavigateWorkflowStep}
        onOpenFullGuide={onOpenFullGuide}
      />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[250px_1fr]">
        <aside className="h-fit rounded-md border border-slate-800 bg-[#0F1622] p-3">
          {prefill?.dataSource === 'demo' && <div className="mb-2 rounded border border-amber-400/30 bg-amber-400/10 px-2 py-1.5 text-[9px] text-amber-300">DEMO SAMPLE — illustrative data only. This route is forced to simulation and cannot be queued as live execution.</div>}
          <div className="mb-3 flex items-center gap-2 rounded border border-slate-800 bg-[#111A27] px-2 py-1.5">
            <span className="grid h-5 w-5 place-items-center rounded-full bg-amber-400/20 text-amber-300">⌁</span>
            <div><span className="block text-slate-300">{isCustomOverride ? 'Custom override' : prefill ? 'Prefilled from feed' : 'Default asset'}</span><span className="text-[9px] text-slate-500">{assetSymbol || 'Custom ERC-20'}/{quoteAssetSymbol} · {buyDex} &rarr; {sellDex}</span></div>
          </div>
          <div className="mb-3 rounded border border-slate-800 bg-[#111A27] p-2">
            <div className="flex items-center justify-between text-[9px] text-slate-400">
              <span className="font-semibold text-slate-200">Saved Custom Prefills</span>
              <span>{savedPrefills.length} saved</span>
            </div>
            {savedPrefills.length > 0 && (
              <div className="mt-1.5 flex gap-1">
                <select value={selectedSavedId} onChange={(e) => {
                  const id = e.target.value;
                  setSelectedSavedId(id);
                  const item = savedPrefills.find((x) => x.id === id);
                  if (!item) return;
                  setChainId(item.chainId); setIsSepolia(item.chainIdNum === 11155111 || item.chainIdNum === 84532);
                  setAssetSymbol(item.baseAsset); setAssetAddress(item.baseAssetAddress); setAssetDecimalsInput(String(item.baseAssetDecimals));
                  setQuoteAssetSymbol(item.quoteAsset); setQuoteAssetAddress(item.quoteAssetAddress); setQuoteAssetDecimals(item.quoteAssetDecimals);
                  setBuyDex(item.buyDex); setSellDex(item.sellDex);
                  setBuyPoolAddressInput(item.buyPairAddress); setSellPoolAddressInput(item.sellPairAddress);
                  setBorrowUsd(item.optimalLoanUsd); setMinProfitUsd(item.minProfitUsd); setSlippageBps(item.slippageBps); setLender(item.lender);
                  setIsCustomOverride(true); setLiveExecNotice(`Loaded prefill "${item.name}"`);
                }} className="h-7 flex-1 rounded border border-slate-700 bg-[#090D16] px-1.5 text-[10px] text-slate-100">
                  <option value="">Select saved prefill...</option>
                  {savedPrefills.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.chainId} · {item.baseAsset}/{item.quoteAsset})</option>)}
                </select>
                {selectedSavedId && <button type="button" onClick={() => {
                  const next = savedPrefills.filter((x) => x.id !== selectedSavedId);
                  setSavedPrefills(next); setSelectedSavedId('');
                  try { localStorage.setItem(FORK_PREFILLS_STORAGE_KEY, JSON.stringify(next)); } catch {}
                }} className="h-7 rounded border border-red-500/40 px-2 text-[9px] text-red-300 hover:bg-red-500/10">Del</button>}
              </div>
            )}
            <div className="mt-1.5 flex gap-1">
              <input type="text" placeholder="Preset name (e.g. Base WETH 5k)" value={prefillNameInput} onChange={(e) => setPrefillNameInput(e.target.value)} className="h-7 flex-1 rounded border border-slate-700 bg-[#090D16] px-1.5 text-[10px] text-slate-100 outline-none focus:border-amber-400" />
              <button type="button" onClick={() => {
                const name = prefillNameInput.trim() || `${chainId.toUpperCase()} ${assetSymbol}/${quoteAssetSymbol}`;
                const entry: SavedForkPrefill = {
                  id: `pf-${Date.now()}`, name, chainId, chainIdNum: CHAIN_ID_NUMBERS[chainId] ?? 8453,
                  baseAsset: assetSymbol.trim() || 'WETH', baseAssetAddress: assetAddress.trim(), baseAssetDecimals: Number(assetDecimalsInput) || 18,
                  quoteAsset: quoteAssetSymbol, quoteAssetAddress, quoteAssetDecimals,
                  buyDex, sellDex, buyPairAddress: buyPoolAddressInput.trim(), sellPairAddress: sellPoolAddressInput.trim(), ...(triEnabled && ethers.isAddress(hop3PoolAddressInput.trim().toLowerCase()) && ethers.isAddress(midAssetAddressInput.trim().toLowerCase()) ? { midAssetAddress: midAssetAddressInput.trim(), midAssetSymbol: midAssetSymbolInput.trim() || 'MID', hop3Dex: hop3DexInput, hop3PairAddress: hop3PoolAddressInput.trim() } : {}),
                  optimalLoanUsd: borrowUsd, minProfitUsd, slippageBps, lender, savedAt: Date.now(),
                };
                const next = [entry, ...savedPrefills.filter((x) => x.name !== name)].slice(0, 15);
                setSavedPrefills(next); setSelectedSavedId(entry.id); setPrefillNameInput('');
                try { localStorage.setItem(FORK_PREFILLS_STORAGE_KEY, JSON.stringify(next)); } catch {}
              }} className="h-7 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 text-[9px] font-semibold text-emerald-300 hover:bg-emerald-500/20">Save</button>
            </div>
          </div>
          <label className="block text-[9px] text-slate-500">Fault scenario</label>
          <div className="mt-1 grid grid-cols-2 gap-1.5">
            {faultLabels.map((fault) => (
              <button key={fault.key} type="button" onClick={() => setFaultInjection(fault.key)} className={`h-[34px] rounded px-2 text-left text-[9px] cursor-pointer ${faultInjection === fault.key ? 'vektor-tricolor-pill border text-amber-200 font-semibold' : 'border border-slate-800 text-slate-500'}`}>{fault.label}</button>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-500">Network<select value={isSepolia ? (sepoliaChainIdNum === 84532 ? 'base-sepolia' : 'ethereum-sepolia') : chainId} onChange={(event) => {
              const nextIsEthereumSepolia = event.target.value === 'ethereum-sepolia';
              const nextIsBaseSepolia = event.target.value === 'base-sepolia';
              const nextIsSepolia = nextIsEthereumSepolia || nextIsBaseSepolia;
              const nextChainId = nextIsBaseSepolia
                ? 'base'
                : nextIsEthereumSepolia
                  ? 'ethereum'
                  : event.target.value as ChainKey;
              setSepoliaChainIdNum(nextIsBaseSepolia ? 84532 : 11155111);
              setChainId(nextChainId);
              setIsSepolia(nextIsSepolia);
              if (!manualBuyPool) setBuyPoolAddressInput('');
              if (!manualSellPool) setSellPoolAddressInput('');
              if (!manualBuyPoolId) setBuyPoolIdInput('');
              if (!manualSellPoolId) setSellPoolIdInput('');
              setLender(nextIsSepolia ? 'aave' : 'balancer');
              const nextDexOptions = getDexOptions(nextChainId, nextIsSepolia);
              const matchingPrefill =
                prefill?.chainId === nextChainId &&
                ([11155111, 84532].includes(prefill.chainIdNum)) === nextIsSepolia
                  ? prefill
                  : null;
              setBuyDex(matchingPrefill?.buyDex ?? nextDexOptions[0]);
              setSellDex(matchingPrefill?.sellDex ?? nextDexOptions[1] ?? nextDexOptions[0]);
              const nextQuoteSymbol = matchingPrefill?.quoteAsset ?? 'USDC';
              const nextQuoteOption = getLoanAssetOptions(nextChainId, nextIsSepolia).find(
                (asset) => asset.symbol.toLowerCase() === nextQuoteSymbol.toLowerCase()
              );
              setQuoteAssetSymbol(nextQuoteOption?.symbol ?? nextQuoteSymbol);
              setQuoteAssetAddress(
                matchingPrefill?.quoteAssetAddress ??
                  nextQuoteOption?.address ??
                  (nextIsSepolia ? SEPOLIA_ASSETS[1].address : '')
              );
              setQuoteAssetDecimals(
                matchingPrefill?.quoteAssetDecimals ?? nextQuoteOption?.decimals ?? 6
              );
              setIsCustomOverride(true);
              const assets = getLoanAssetOptions(nextChainId, nextIsSepolia);
              const nextAsset = assets.find((asset) => asset.symbol === selectedAsset) ?? assets[0];
              if (nextAsset) {
                selectLoanAsset(nextAsset.symbol, nextChainId, true, nextIsSepolia);
              } else {
                selectLoanAsset(CUSTOM_ASSET, nextChainId, true, nextIsSepolia);
              }
            }} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300"><option value="ethereum">Ethereum Mainnet</option><option value="ethereum-sepolia">Ethereum Sepolia (Testnet)</option><option value="base-sepolia">Base Sepolia (Testnet)</option><option value="arbitrum">Arbitrum One</option><option value="base">Base</option><option value="optimism">Optimism</option><option value="polygon">Polygon</option><option value="bsc">BNB Chain</option><option value="avalanche">Avalanche</option></select></label>
            <label className="text-[9px] text-slate-500">Lender<select value={lender} onChange={(event) => setLender(event.target.value as typeof lender)} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300"><option value="aave">Aave V3 Pool</option><option value="balancer">Balancer V2 Vault</option><option value="uniswap">Uniswap V3 Flash</option></select></label>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="text-[9px] text-slate-500">Buy<select value={buyDex} onChange={(event) => { setBuyDex(event.target.value); setIsCustomOverride(true); }} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300">{buyDexOptions.map((dex) => <option key={dex} value={dex}>{dex}</option>)}</select></label>
            <label className="text-[9px] text-slate-500">Sell<select value={sellDex} onChange={(event) => { setSellDex(event.target.value); setIsCustomOverride(true); }} className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300">{sellDexOptions.map((dex) => <option key={dex} value={dex}>{dex}</option>)}</select></label>
          </div>
          <label className="mt-2 block text-[9px] text-slate-500">
            Pair quote asset
            <select
              value={quoteAssetSymbol}
              onChange={(event) => {
                const nextSymbol = event.target.value;
                const nextAsset = getLoanAssetOptions(chainId, isSepolia)
                  .find((asset) => asset.symbol === nextSymbol);
                if (!nextAsset) return;
                setQuoteAssetSymbol(nextAsset.symbol);
                setQuoteAssetAddress(nextAsset.address);
                setQuoteAssetDecimals(nextAsset.decimals);
                setIsCustomOverride(true);
              }}
              className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300"
            >
              {!getLoanAssetOptions(chainId, isSepolia).some(
                (asset) => asset.symbol === quoteAssetSymbol
              ) && <option value={quoteAssetSymbol}>{quoteAssetSymbol}</option>}
              {getLoanAssetOptions(chainId, isSepolia)
                .filter((asset) => asset.symbol !== assetSymbol)
                .map((asset) => (
                  <option key={asset.symbol} value={asset.symbol}>{asset.symbol}</option>
                ))}
            </select>
          </label>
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
            <label className="text-[9px] text-slate-500">
              Max slippage (bps · {bpsToPercentString(slippageBps)}%)
              <input
                aria-label="Max slippage bps"
                type="number"
                min={MIN_SLIPPAGE_BPS}
                max={MAX_SLIPPAGE_BPS}
                step={5}
                value={slippageBps}
                onChange={(event) => {
                  const raw = event.target.value;
                  if (raw.trim() === '') return;
                  setSlippageBps(clampSlippageBps(raw, 25));
                }}
                className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-300 font-mono tabular-nums"
              />
            </label>
          </div>
          <div className="mt-2 rounded border border-slate-800 bg-[#111A27] p-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="borrow-amount-usd" className="text-[9px] text-slate-400">
                Borrow amount · USD
              </label>
              <input
                id="borrow-amount-usd"
                aria-label="Borrow amount in USD"
                type="number"
                min="0.01"
                step="any"
                value={borrowUsd}
                onChange={(event) => setBorrowAmountUsd(Number(event.target.value))}
                className="w-24 rounded border border-slate-700 bg-[#090D16] px-1.5 py-1 text-right text-[10px] text-slate-200 tabular-nums"
              />
            </div>
            <input
              aria-label="Borrow amount slider"
              type="range"
              min="1"
              max={borrowSliderMaxUsd}
              step={Math.max(0.01, borrowSliderMaxUsd / 1000)}
              value={Math.min(borrowUsd, borrowSliderMaxUsd)}
              onChange={(event) => setBorrowAmountUsd(Number(event.target.value))}
              className="mt-2 w-full accent-amber-400"
            />
            <div className="flex justify-between text-[8px] text-slate-600">
              <span>$1</span>
              <span>
                {knownPoolLiquidity.length > 0 ? 'Pool-liquidity cap' : 'Sizing limit'} · max $
                {borrowSliderMaxUsd.toLocaleString()}
              </span>
            </div>
            <div className="mt-1 text-[8px] text-slate-600">
              {buyDex} fee {buyPoolFeePpm === null ? '—' : `${(buyPoolFeePpm / 10_000).toFixed(2)}%`}
              {' · '}
              {sellDex} fee {sellPoolFeePpm === null ? '—' : `${(sellPoolFeePpm / 10_000).toFixed(2)}%`}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {[
                { label: '0.25x', multiplier: 0.25, optimalOnly: false },
                { label: '0.5x', multiplier: 0.5, optimalOnly: false },
                { label: 'Optimal', multiplier: 1, optimalOnly: true },
                { label: '2x', multiplier: 2, optimalOnly: false },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={preset.optimalOnly && !borrowOptimization}
                  onClick={() => {
                    const base = borrowOptimization?.optimalBorrowAmountUsd ?? borrowUsd;
                    setBorrowAmountUsd(base * preset.multiplier);
                  }}
                  className="rounded border border-slate-700 px-2 py-1 text-[8px] text-slate-400 enabled:hover:border-amber-400/50 enabled:hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void optimizeBorrowSize()}
                disabled={optimizationLoading || poolResolutionLoading}
                className="ml-auto rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[8px] font-semibold text-amber-200 hover:bg-amber-400/20 disabled:cursor-wait disabled:opacity-50"
              >
                {optimizationLoading ? 'Quoting sizes…' : 'Find Optimal Borrow Size'}
              </button>
            </div>
            {borrowOptimization && (
              <div className="mt-2 border-t border-slate-800 pt-2">
                <div className="flex items-center justify-between text-[8px] text-slate-500">
                  <span>On-chain quote curve · block {borrowOptimization.quoteBlockNumber.toLocaleString()}</span>
                  <span>
                    Peak ${borrowOptimization.maxNetProfitUsd.toFixed(2)} net
                  </span>
                </div>
                <svg
                  viewBox="0 0 220 58"
                  role="img"
                  aria-label="Estimated net profit by borrow amount"
                  className="mt-1 h-14 w-full overflow-visible"
                >
                  <line
                    x1="0"
                    x2="220"
                    y1={52 - ((0 - curveMinProfit) / curveRange) * 44}
                    y2={52 - ((0 - curveMinProfit) / curveRange) * 44}
                    stroke="#475569"
                    strokeDasharray="3 3"
                  />
                  <polyline
                    points={curvePolyline}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth="2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </svg>
                <div className="flex justify-between text-[8px] text-slate-500">
                  <span>${borrowOptimization.minBorrowAmountUsd.toLocaleString()}</span>
                  <span>
                    Optimal ${borrowOptimization.optimalBorrowAmountUsd.toLocaleString(undefined, {
                      maximumFractionDigits: 2,
                    })}
                  </span>
                  <span>${borrowOptimization.maxBorrowAmountUsd.toLocaleString()}</span>
                </div>
                <div className="mt-1 text-[8px] text-slate-600">
                  Pool quotes include swap fees; estimate subtracts flash-loan fee and $
                  {borrowOptimization.estimatedGasCostUsd.toFixed(2)} gas.
                  Net declines after the peak as price impact overtakes the spread.
                </div>
              </div>
            )}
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
          <details className="mt-2 rounded border border-slate-800 bg-[#111A27] px-2 py-1.5">
            <summary className="cursor-pointer text-[9px] text-amber-300">
              3rd Hop (Triangular Cycle: {assetSymbol || 'WETH'} &rarr; {quoteAssetSymbol} &rarr; {midAssetSymbolInput || 'MID'} &rarr; {assetSymbol || 'WETH'})
            </summary>
            <div className="mt-2 space-y-1.5 text-[9px]">
              <label className="flex items-center gap-1.5 text-slate-200 cursor-pointer">
                <input type="checkbox" checked={triEnabled} onChange={(e) => setTriEnabled(e.target.checked)} />
                <span>Enable 3-hop packed triangular route</span>
              </label>
              <div className="flex flex-wrap gap-1">
                {([
                  ['cbBTC', '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf'],
                  ['AERO', '0x940181a94A35A4569E4529A3CDfB74e38FD98631'],
                  ['ARB', '0x912CE59144191C1204E64559FE8253a0e49E6548'],
                  ['wstETH', '0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452'],
                ] as const).map(([sym, addr]) => (
                  <button key={sym} type="button" onClick={() => { setMidAssetSymbolInput(sym); setMidAssetAddressInput(addr); setTriEnabled(true); }} className="rounded border border-slate-700 px-1.5 py-0.5 text-[8px] text-slate-300 hover:border-amber-400">
                    {sym}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="text-slate-500">Mid Symbol
                  <input value={midAssetSymbolInput} onChange={(e) => setMidAssetSymbolInput(e.target.value)} className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 text-slate-200" />
                </label>
                <label className="text-slate-500">Hop 3 DEX
                  <select value={hop3DexInput} onChange={(e) => setHop3DexInput(e.target.value)} className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1 py-1 text-slate-200">
                    {['Uniswap V3', 'Aerodrome', 'Camelot V3', 'Uniswap V2', 'Curve', 'Balancer V2'].map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </label>
              </div>
              <label className="block text-slate-500">Mid Token Address (0x...)
                <input value={midAssetAddressInput} onChange={(e) => setMidAssetAddressInput(e.target.value)} className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 font-mono text-slate-200" />
              </label>
              <label className="block text-slate-500">Hop 3 Pool Address ({midAssetSymbolInput || 'MID'} &rarr; {assetSymbol || 'WETH'})
                <input placeholder="0x..." value={hop3PoolAddressInput} onChange={(e) => setHop3PoolAddressInput(e.target.value)} className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 font-mono text-slate-200" />
              </label>
            </div>
          </details>
          <details className="mt-2 rounded border border-slate-800 bg-[#111A27] px-2 py-1.5">
            <summary className="cursor-pointer text-[9px] text-slate-400">
              Advanced: prices, min profit, executor &amp; calldata
            </summary>
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              <label className="text-[8px] text-slate-500">
                Buy price ($)
                <input
                  type="number"
                  step="any"
                  min={0.0001}
                  value={buyPriceUsd}
                  onChange={(e) => setBuyPriceUsd(Number(e.target.value) || 0)}
                  className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 text-[9px] text-slate-200"
                />
              </label>
              <label className="text-[8px] text-slate-500">
                Sell price ($)
                <input
                  type="number"
                  step="any"
                  min={0.0001}
                  value={sellPriceUsd}
                  onChange={(e) => setSellPriceUsd(Number(e.target.value) || 0)}
                  className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 text-[9px] text-slate-200"
                />
              </label>
              <label className="text-[8px] text-slate-500">
                Min profit ($)
                <input
                  type="number"
                  step="1"
                  value={minProfitUsd}
                  onChange={(e) => setMinProfitUsd(Number(e.target.value) || 0)}
                  className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 text-[9px] text-slate-200"
                />
              </label>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <label className="text-[8px] text-slate-500">
                Sell pool (base to quote)
                <input
                  value={sellPoolAddressInput}
                  onChange={(event) => {
                    setSellPoolAddressInput(event.target.value);
                    setManualSellPool(event.target.value.trim() !== '');
                  }}
                  placeholder="Pool address (0x...)"
                  className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 font-mono text-[9px] text-slate-200"
                />
              </label>
              <label className="text-[8px] text-slate-500">
                Buy pool (quote to base)
                <input
                  value={buyPoolAddressInput}
                  onChange={(event) => {
                    setBuyPoolAddressInput(event.target.value);
                    setManualBuyPool(event.target.value.trim() !== '');
                  }}
                  placeholder="Pool address (0x...)"
                  className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 font-mono text-[9px] text-slate-200"
                />
              </label>
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5">
              <label className="text-[8px] text-slate-500">
                Sell Balancer poolId
                <input
                  value={sellPoolIdInput}
                  onChange={(event) => {
                    setSellPoolIdInput(event.target.value);
                    setManualSellPoolId(event.target.value.trim() !== '');
                  }}
                  placeholder="Auto-resolved for Balancer"
                  className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 font-mono text-[9px] text-slate-200"
                />
              </label>
              <label className="text-[8px] text-slate-500">
                Buy Balancer poolId
                <input
                  value={buyPoolIdInput}
                  onChange={(event) => {
                    setBuyPoolIdInput(event.target.value);
                    setManualBuyPoolId(event.target.value.trim() !== '');
                  }}
                  placeholder="Auto-resolved for Balancer"
                  className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 font-mono text-[9px] text-slate-200"
                />
              </label>
            </div>
            <div className="mt-1.5 grid grid-cols-4 gap-1.5">
              {[
                ['Sell Curve i', sellCurveIInput, setSellCurveIInput],
                ['Sell Curve j', sellCurveJInput, setSellCurveJInput],
                ['Buy Curve i', buyCurveIInput, setBuyCurveIInput],
                ['Buy Curve j', buyCurveJInput, setBuyCurveJInput],
              ].map(([label, value, setValue]) => (
                <label key={String(label)} className="text-[8px] text-slate-500">
                  {String(label)}
                  <input
                    type="number"
                    min={0}
                    max={127}
                    value={String(value)}
                    onChange={(event) => (setValue as (next: string) => void)(event.target.value)}
                    placeholder="Auto"
                    className="mt-0.5 w-full rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 text-[9px] text-slate-200"
                  />
                </label>
              ))}
            </div>
            <div className={`mt-1 text-[8px] ${poolResolutionError ? 'text-red-300' : 'text-slate-500'}`}>
              {poolResolutionLoading
                ? 'Resolving and verifying both pools on-chain...'
                : poolResolutionError ?? (poolResolutionFallback
                  ? 'No verified pools found; spot fallback is active, but simulation requires verified pool addresses.'
                  : 'Pool addresses and DEX metadata are resolved for the selected pair.')}
            </div>
            <input
              value={buyCalldataOverride}
              onChange={(event) => setBuyCalldataOverride(event.target.value)}
              placeholder="Custom buy calldata (0x...)"
              className="mt-1.5 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1 text-[9px] text-slate-300 placeholder:text-slate-600"
            />
            <input
              value={sellCalldataOverride}
              onChange={(event) => setSellCalldataOverride(event.target.value)}
              placeholder="Custom sell calldata (0x...)"
              className="mt-1.5 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1 text-[9px] text-slate-300 placeholder:text-slate-600"
            />
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[8px] text-slate-500">
              <span className="truncate">
                Executor: {isZeroOrBurnAddress(activeExecutor) ? 'Unset' : `${activeExecutor.slice(0, 8)}...${activeExecutor.slice(-6)}`}
              </span>
              {onOpenExecutorSetup && (
                <button
                  type="button"
                  onClick={() => onOpenExecutorSetup(chainId)}
                  className="shrink-0 text-amber-300 hover:underline cursor-pointer"
                >
                  Configure executor
                </button>
              )}
            </div>
          </details>
          <div title={mevRoute.warning ?? mevRoute.endpointUrl} className={`mt-2 rounded border px-2 py-1.5 text-[9px] ${mevRoute.protected ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-300' : 'border-amber-500/25 bg-amber-500/[0.06] text-amber-300'}`}>
            <span className="text-slate-500">MEV route · </span>
            {mevRoute.status === 'sequencer_direct' ? 'Sequencer Direct' : mevRoute.protected && mevRoute.revertProtection ? `${mevRoute.providerLabel.startsWith('Flashbots Protect') ? 'Flashbots Protect' : mevRoute.providerLabel} · Revert-Safe` : mevRoute.protected ? mevRoute.providerLabel : 'Public RPC Warning'}
          </div>
          <div className="mt-3 space-y-2">
            <button type="button" onClick={() => void runSimulation()} disabled={loading || poolResolutionLoading || poolResolutionFallback || Boolean(poolResolutionError) || !ethers.isAddress(buyPoolAddressInput) || !ethers.isAddress(sellPoolAddressInput)} className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded vektor-tricolor-btn font-sans text-xs disabled:opacity-50 cursor-pointer">
              <Play className="h-3.5 w-3.5" />
              <span>{loading ? 'Running fork simulation...' : 'Run fork simulation'}</span>
            </button>
            {onExecuteLive && prefill?.dataSource !== 'demo' && (
              <button type="button" disabled={loading || liveExecPending || poolResolutionLoading || !ethers.isAddress(buyPoolAddressInput) || !ethers.isAddress(sellPoolAddressInput)} onClick={async () => {
                setLiveExecNotice(null);
                const sim = await runSimulation();
                const gate = evaluateProfitGate({ result: sim, minProfitUsd, liveExecutionEnabled, hasExecutor: !isZeroOrBurnAddress(activeExecutor) });
                if (!gate.allowed || !sim) { setLiveExecNotice(`Gate blocked: ${gate.reason}`); return; }
                setLiveExecPending(true);
                try {
                  const baseSym = assetSymbol.trim().toUpperCase() || 'WETH';
                  await onExecuteLive({
                    id: `fork-gated-${Date.now()}`, chainId, chainIdNum: CHAIN_ID_NUMBERS[chainId] ?? 8453,
                    chainName: chainId === 'base' ? 'Base' : chainId === 'arbitrum' ? 'Arbitrum One' : chainId,
                    pair: `${baseSym}/${quoteAssetSymbol}`, baseSymbol: baseSym, quoteSymbol: quoteAssetSymbol,
                    baseAddress: assetAddress, quoteAddress: quoteAssetAddress, baseDecimals: Number(assetDecimalsInput) || 18, quoteDecimals: quoteAssetDecimals,
                    buyDex, sellDex, buyPairAddress: buyPoolAddressInput.trim(), sellPairAddress: sellPoolAddressInput.trim(), ...(triEnabled && ethers.isAddress(hop3PoolAddressInput.trim().toLowerCase()) && ethers.isAddress(midAssetAddressInput.trim().toLowerCase()) ? { midAssetAddress: midAssetAddressInput.trim(), midAssetSymbol: midAssetSymbolInput.trim() || 'MID', hop3Dex: hop3DexInput, hop3PairAddress: hop3PoolAddressInput.trim() } : {}),
                    buyPriceUsd, sellPriceUsd, grossSpreadBps: buyPriceUsd > 0 ? ((sellPriceUsd - buyPriceUsd) / buyPriceUsd) * 10_000 : 25,
                    optimalBorrowUsd: borrowUsd, flashLoanProvider: FORK_SIMULATION_LENDER_PROVIDER[lender],
                    flashLoanFeeBps: 0, flashLoanFeeUsd: 0, dexFeesUsd: 0, slippageImpactUsd: 0, estGasUsd: 0.05,
                    netProfitUsd: sim.netProfitUsd, netRoiBps: borrowUsd > 0 ? (sim.netProfitUsd / borrowUsd) * 10_000 : 0,
                    buyLiquidityUsd: Math.max(100_000, borrowUsd * 5), sellLiquidityUsd: Math.max(100_000, borrowUsd * 5), volume24hUsd: Math.max(250_000, borrowUsd * 10),
                    status: 'executable', blockNumber: sim.pinnedBlock, liquidityBlockHeight: sim.pinnedBlock, blockAge: 0, detectedAt: Date.now(), dataSource: 'live_dex',
                    safetyNotes: ['Profit-gated Fork Sim execution'],
                  }, borrowUsd, sim.netProfitUsd);
                  setLiveExecNotice(`Gate passed (+$${sim.netProfitUsd.toFixed(2)}) — live wallet execution triggered ✓`);
                } catch (err) { setLiveExecNotice(err instanceof Error ? err.message : 'Gated execution failed'); }
                finally { setLiveExecPending(false); }
              }} className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border border-emerald-400/50 bg-emerald-500/15 font-sans text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40 cursor-pointer">
                <Play className="h-3.5 w-3.5" />
                <span>{liveExecPending ? 'Executing Live...' : 'Test & Auto-Execute if Profitable ⚡'}</span>
              </button>
            )}
            {currentResult?.success && onQueueExecution && prefill?.dataSource !== 'demo' && (
              <button
                type="button"
                onClick={async () => {
                  await onQueueExecution({
                    chainId,
                    pair: `${assetSymbol.trim().toUpperCase() || 'WETH'}/${quoteAssetSymbol}`,
                    route: `${buyDex} -> ${sellDex}`,
                    flashLoanProvider: FORK_SIMULATION_LENDER_PROVIDER[lender],
                    targetContract: activeExecutor,
                    calldataHex: currentResult.calldataHex,
                    borrowUsd,
                    expectedNetProfitUsd: currentResult.netProfitUsd,
                    estimatedGasUnits: currentResult.estimatedGasUsed,
                    maxFeePerGasGwei: 1.5,
                    maxPriorityFeeGwei: 0.1,
                    status: 'waiting',
                    mode: 'queued',
                    detail: `Queued from Fork Sim (Block #${currentResult.pinnedBlock.toLocaleString()}).`,
                    walletAddress: null,
                  });
                  setQueuedOk(true);
                  setTimeout(() => setQueuedOk(false), 2000);
                }}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 font-sans text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
              >
                <Clock className="h-3.5 w-3.5" />
                <span>{queuedOk ? 'Queued to My Trades ✓' : 'Queue Contract to My Trades'}</span>
              </button>
            )}
            {currentResult && liveExecutionEnabled && onExecuteLive && currentResult.netProfitUsd > 0 && (
              <button
                type="button"
                disabled={liveExecPending}
                onClick={async () => {
                  setLiveExecPending(true);
                  setLiveExecNotice(null);
                  try {
                    const baseSym = assetSymbol.trim().toUpperCase() || 'WETH';
                    const spreadBps = buyPriceUsd > 0 ? ((sellPriceUsd - buyPriceUsd) / buyPriceUsd) * 10_000 : 25;
                    const customOpp: ArbitrageOpportunity = {
                      id: `fork-custom-${Date.now()}`,
                      chainId,
                      chainIdNum: CHAIN_ID_NUMBERS[chainId] ?? 8453,
                      chainName: chainId === 'base' ? 'Base' : chainId === 'arbitrum' ? 'Arbitrum One' : chainId,
                      pair: `${baseSym}/${quoteAssetSymbol}`,
                      baseSymbol: baseSym,
                      quoteSymbol: quoteAssetSymbol,
                      baseAddress: assetAddress,
                      quoteAddress: quoteAssetAddress,
                      baseDecimals: Number(assetDecimalsInput) || 18,
                      quoteDecimals: quoteAssetDecimals,
                      buyDex,
                      sellDex,
                      buyPairAddress: buyPoolAddressInput.trim() || ethers.ZeroAddress,
                      sellPairAddress: sellPoolAddressInput.trim() || ethers.ZeroAddress,
                      buyPriceUsd,
                      sellPriceUsd,
                      grossSpreadBps: spreadBps,
                      optimalBorrowUsd: borrowUsd,
                      flashLoanProvider: FORK_SIMULATION_LENDER_PROVIDER[lender],
                      flashLoanFeeBps: 0,
                      flashLoanFeeUsd: 0,
                      dexFeesUsd: 0,
                      slippageImpactUsd: 0,
                      estGasUsd: 0.05,
                      netProfitUsd: currentResult.netProfitUsd,
                      netRoiBps: borrowUsd > 0 ? (currentResult.netProfitUsd / borrowUsd) * 10_000 : 0,
                      buyLiquidityUsd: Math.max(100_000, borrowUsd * 5),
                      sellLiquidityUsd: Math.max(100_000, borrowUsd * 5),
                      volume24hUsd: Math.max(250_000, borrowUsd * 10),
                      status: 'executable',
                      blockNumber: currentResult.pinnedBlock,
                      liquidityBlockHeight: currentResult.pinnedBlock,
                      blockAge: 1,
                      detectedAt: Date.now(),
                      dataSource: 'live_dex',
                      safetyNotes: ['Custom Fork Sim verified route'],
                    };
                    await onExecuteLive(customOpp, borrowUsd, currentResult.netProfitUsd);
                    setLiveExecNotice('Live wallet execution triggered ✓');
                  } catch (err) {
                    setLiveExecNotice(err instanceof Error ? err.message : 'Live execution failed');
                  } finally {
                    setLiveExecPending(false);
                  }
                }}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border border-amber-400/60 bg-amber-400/15 font-sans text-[11px] font-semibold text-amber-200 hover:bg-amber-400/25 disabled:opacity-50 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{liveExecPending ? 'Sending Live Tx...' : 'Execute Live Trade ⚡'}</span>
              </button>
            )}
            {liveExecNotice && <div className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[9px] text-emerald-200">{liveExecNotice}</div>}
          </div>
          {error && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[9px] text-red-300">
              <span>{error}</span>
              {!isAuthenticated && onRequestAuth && (
                <button
                  type="button"
                  onClick={onRequestAuth}
                  className="rounded vektor-tricolor-btn px-2 py-0.5 font-sans text-[9px] cursor-pointer"
                >
                  Sign In
                </button>
              )}
            </div>
          )}
        </aside>
        <section className="rounded-md border border-slate-800 bg-[#0F1622] p-3">
          <div className="mb-2 flex items-center justify-between">
            <div>
              <span className="font-sans text-sm font-semibold text-slate-200">Execution trace</span>
              <span className="ml-2 text-[9px] text-slate-500">
                {currentResult
                  ? `pinned block #${currentResult.pinnedBlock.toLocaleString()} · ${currentResult.rpcEndpoint}`
                  : 'Ready to simulate against pinned chain state'}
              </span>
            </div>
            {currentResult ? (
              currentResult.success ? (
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[9px] text-emerald-300">
                  Passed · {currentResult.ethCallResult}
                </span>
              ) : currentResult.revertInfo ? (
                <span className="rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-[9px] text-red-300">
                  Reverted at frame {revertedStep?.step ?? 1}
                </span>
              ) : (
                <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[9px] text-amber-300">
                  {isZeroOrBurnAddress(activeExecutor)
                    ? 'No executor configured for this network'
                    : currentResult.executorHasCode
                      ? 'Deployment detected; execution unverified'
                      : 'No deployment at the selected executor'}
                </span>
              )
            ) : (
              <span className="rounded border border-slate-700 bg-slate-800/60 px-2 py-1 text-[9px] text-slate-400">
                Awaiting run
              </span>
            )}
          </div>
          <div className="space-y-1.5">
            {displayedSteps.map((step) => {
              const isReverted = step.status === 'reverted';
              const isSkipped = step.status === 'skipped';
              const isOk = step.status === 'ok';
              return (
                <div key={step.step} className="grid grid-cols-[1.05fr_1fr_80px] items-center gap-3 rounded border border-slate-800/70 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`grid h-5 w-5 shrink-0 place-items-center rounded-full ${
                        isReverted
                          ? 'bg-red-400/20 text-red-300'
                          : isSkipped
                            ? 'bg-slate-700/40 text-slate-500'
                            : isOk
                              ? 'bg-emerald-400/15 text-emerald-300'
                              : 'bg-amber-400/15 text-amber-300'
                      }`}
                    >
                      {isReverted ? '×' : step.step}
                    </span>
                    <span className={isSkipped ? 'text-slate-500' : 'text-slate-300'}>{step.operation}</span>
                  </div>
                  <span className="text-[9px] text-slate-500">{step.detail}</span>
                  <div>
                    <span className="block h-1 rounded bg-slate-800">
                      <span
                        className={`block h-full rounded ${
                          isReverted ? 'bg-red-400' : isSkipped ? 'bg-slate-700' : isOk ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                        style={{ width: isSkipped ? '0%' : `${Math.min(100, Math.max(15, Math.round((step.gasUsed / 120000) * 100)))}%` }}
                      />
                    </span>
                    <span className="mt-1 block text-right text-[9px] text-slate-500">{step.gasUsed.toLocaleString()} gas</span>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-3 grid grid-cols-4 border-t border-slate-800 pt-3">
            <div>
              <span className="text-[9px] text-slate-500">Gross spread</span>
              <span className="mt-1 block text-slate-100">
                {prefill?.dataSource === 'demo' ? 'DEMO · ' : ''}${estimatedGrossSpreadUsd.toFixed(2)}
              </span>
            </div>
            <div>
              <span className="text-[9px] text-slate-500">Gas used</span>
              <span className="mt-1 block text-slate-100">
                {prefill?.dataSource === 'demo' ? 'DEMO · ' : ''}{currentResult ? `${currentResult.estimatedGasUsed.toLocaleString()} gas` : '—'}
              </span>
            </div>
            <div>
              <span className="text-[9px] text-slate-500">Loan fee</span>
              <span className="mt-1 block text-slate-100">
                {prefill?.dataSource === 'demo' ? 'DEMO · ' : ''}${currentResult ? ((borrowUsd * currentResult.lenderFeeBps) / 10000).toFixed(2) : '0.00'}
              </span>
            </div>
            <div>
              <span className="text-[9px] text-slate-500">Net result</span>
              <span className={`mt-1 block ${currentResult?.success ? 'text-emerald-300' : currentResult?.revertInfo ? 'text-red-400' : 'text-slate-300'}`}>
                {prefill?.dataSource === 'demo' ? 'DEMO · ' : ''}
                {!currentResult
                  ? '—'
                  : currentResult.revertInfo
                    ? 'Reverted · $0 loss'
                    : `${currentResult.netProfitUsd >= 0 ? '+' : '-'}$${Math.abs(currentResult.netProfitUsd).toFixed(2)}`}
              </span>
            </div>
          </div>
          <div className="mt-4">
            <div className="font-sans text-sm font-semibold text-slate-200">Revert decoder</div>
            <label className="mt-2 block text-[9px] text-slate-500">
              Revert payload (hex)
              <textarea
                value={rawHexInput}
                onChange={(event) => setRawHexInput(event.target.value)}
                placeholder="Paste raw revert hex (0x08c379a0..., 0x4e487b71..., or custom selector) or run a simulation..."
                rows={3}
                className="mt-1 w-full resize-none rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-[9px] text-slate-300 placeholder:text-slate-600"
              />
            </label>
            {activeRevert ? (
              <div className="mt-2 rounded border border-amber-500/20 bg-amber-500/[0.08] px-3 py-2">
                <div className="text-[9px] text-amber-300">
                  {activeRevert.errorType} · {activeRevert.name}
                </div>
                <div className="mt-1 text-[9px] text-slate-200">{formattedRevertReason}</div>
                <div className="mt-1 text-[9px] text-slate-400">Remediation: {activeRevert.remediation}</div>
              </div>
            ) : (
              <div className="mt-2 rounded border border-slate-800 bg-[#090D16] px-3 py-2 text-[9px] text-slate-500">
                {result
                  ? 'No revert payload returned by this simulation.'
                  : 'No revert payload — run a simulation or paste EVM revert hex (0x...) above to decode.'}
              </div>
            )}
            {currentResult?.calldataHex && (
              <div className="mt-3 rounded border border-slate-800 bg-[#090D16] px-3 py-2">
                <div className="text-[9px] text-slate-500">Generated executeFlashArbitrage calldata</div>
                <div className="mt-1 break-all text-[9px] text-slate-300 max-h-20 overflow-y-auto">{currentResult.calldataHex}</div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
    </>
  );
}
