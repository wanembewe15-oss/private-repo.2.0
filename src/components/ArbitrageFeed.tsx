import { useEffect, useMemo, useState } from 'react';
import { Activity, ArrowRight, Info, X, Zap } from 'lucide-react';
import type {
  ArbitrageOpportunity,
  ChainKey,
  ChainTelemetry,
  DryRunLedgerSummary,
  MevProtectionMode,
  PriorityBoostTier,
  RealtimeWalletBalance,
} from '../types/arbitrage.ts';
import type { WalletState } from '../utils/wallet.ts';
import { selectOptimalFlashLoanProvider } from '../utils/optimalLoanSolver.ts';
import { resolveMevRoute } from '../utils/mevRouter.ts';
import { evaluateCircuitBreakers } from '../utils/circuitBreaker.ts';
import { isZeroOrBurnAddress } from '../lib/addressValidation.ts';
import {
  canUseOpportunityInMode,
  selectOpportunityFeed,
  type OpportunityFeedMode,
} from '../lib/opportunitySource.ts';
import {
  L2_MIDCAP_PRIORITY_TOKENS,
  isL2MidCapOpportunity,
  prioritizeL2MidCapOpportunities,
} from '../lib/opportunityFilters.ts';
import {
  PRIORITY_BOOST_OPTIONS,
  normalizePriorityBoost,
} from '../lib/priorityBoost.ts';
import type { TradeWorkflowStepId } from '../lib/workflowPrompts.ts';
import { TradeWorkflowPrompts } from './TradeWorkflowPrompts.tsx';
import { PriceBoard } from './PriceBoard.tsx';
import type { LoadRoutePreset } from './PriceBoard.tsx';
import { CustomTradeBuilder } from './CustomTradeBuilder.tsx';

export { L2_MIDCAP_PRIORITY_TOKENS, isL2MidCapOpportunity, prioritizeL2MidCapOpportunities };

interface Props {
  opportunities: ArbitrageOpportunity[];
  chains: ChainTelemetry[];
  loading: boolean;
  autoScan: boolean;
  onToggleAutoScan: () => void;
  onRefresh: () => void;
  executionMode: 'simulation' | 'live';
  onChangeExecutionMode: (mode: 'simulation' | 'live') => void;
  maxGasGwei: number | null;
  onChangeMaxGas: (value: number | null) => void;
  priorityBoost?: PriorityBoostTier;
  onChangePriorityBoost?: (boost: PriorityBoostTier) => void;
  dailyLossLimitUsd: number | null;
  onChangeLossLimit: (value: number | null) => void;
  lastUpdated: number | null;
  liveChainBlocks: Partial<Record<ChainKey, number>>;
  wallet: WalletState;
  liveBalance: RealtimeWalletBalance | null;
  dryRunLedger: DryRunLedgerSummary;
  emergencyPaused: boolean;
  onToggleEmergencyPause: () => void;
  selectedOpportunityId?: string | null;
  onSelectOpportunity?: (id: string | null) => void;
  onSimulate: (opportunity: ArbitrageOpportunity, optimalLoanUsd: number) => void;
  onFastExec?: (
    opportunity: ArbitrageOpportunity,
    optimalLoanUsd: number,
    effectiveNetUsd: number
  ) => Promise<void>;
  getExecutorAddress?: (chainId: ChainKey) => string;
  customPrivateRpcUrls: Partial<Record<ChainKey, string>>;
  mevProtectionDefault: MevProtectionMode;
  todayLiveLossUsd: number;
  consecutiveReverts: number;
  cooldownStartedAt: number | null;
  onNavigateWorkflowStep?: (step: TradeWorkflowStepId) => void;
  onOpenFullGuide?: () => void;
}

const demoRows: ArbitrageOpportunity[] = [
  { id: 'wavax-usdc', chainId: 'avalanche', chainIdNum: 43114, chainName: 'Avalanche', pair: 'WAVAX/USDC', baseSymbol: 'WAVAX', quoteSymbol: 'USDC', baseAddress: '', quoteAddress: '', buyDex: 'Trader Joe', sellDex: 'Pangolin', buyPairAddress: '', sellPairAddress: '', buyPriceUsd: 25.1, sellPriceUsd: 25.74, grossSpreadBps: 25.9, optimalBorrowUsd: 18000, flashLoanProvider: 'aave_v3', flashLoanFeeBps: 9, flashLoanFeeUsd: 16.2, dexFeesUsd: 31.1, slippageImpactUsd: 2.5, estGasUsd: 5.62, netProfitUsd: 9.26, netRoiBps: 51, buyLiquidityUsd: 710000, sellLiquidityUsd: 640000, volume24hUsd: 1800000, status: 'estimated_profitable', blockNumber: 0, liquidityBlockHeight: 0, detectedAt: Date.now(), dataSource: 'demo', safetyNotes: [] },
  { id: 'weth-usdc', chainId: 'ethereum', chainIdNum: 1, chainName: 'Ethereum', pair: 'WETH/USDC', baseSymbol: 'WETH', quoteSymbol: 'USDC', baseAddress: '', quoteAddress: '', buyDex: 'Uniswap V3', sellDex: 'Curve', buyPairAddress: '', sellPairAddress: '', buyPriceUsd: 3488, sellPriceUsd: 3501, grossSpreadBps: 37.1, optimalBorrowUsd: 20000, flashLoanProvider: 'aave_v3', flashLoanFeeBps: 9, flashLoanFeeUsd: 18, dexFeesUsd: 38.4, slippageImpactUsd: 3.1, estGasUsd: 6.33, netProfitUsd: 6.27, netRoiBps: 31, buyLiquidityUsd: 2400000, sellLiquidityUsd: 2100000, volume24hUsd: 9200000, status: 'estimated_profitable', blockNumber: 0, liquidityBlockHeight: 0, detectedAt: Date.now(), dataSource: 'demo', safetyNotes: [] },
  { id: 'meth-usdc', chainId: 'base', chainIdNum: 8453, chainName: 'Base', pair: 'METH/USDC', quoteSymbol: 'USDC', baseSymbol: 'METH', baseAddress: '', quoteAddress: '', buyDex: 'Aerodrome', sellDex: 'Uniswap V3', buyPairAddress: '', sellPairAddress: '', buyPriceUsd: 3500, sellPriceUsd: 3509, grossSpreadBps: 25.3, optimalBorrowUsd: 18000, flashLoanProvider: 'aave_v3', flashLoanFeeBps: 9, flashLoanFeeUsd: 16.2, dexFeesUsd: 27.1, slippageImpactUsd: 2.1, estGasUsd: 3.08, netProfitUsd: 6.29, netRoiBps: 35, buyLiquidityUsd: 900000, sellLiquidityUsd: 850000, volume24hUsd: 3100000, status: 'estimated_profitable', blockNumber: 0, liquidityBlockHeight: 0, detectedAt: Date.now(), dataSource: 'demo', safetyNotes: [] },
];

export function ArbitrageFeed(props: Props) {
  const [chainFilter, setChainFilter] = useState<'all' | 'l2_midcap' | 'profitable' | '20bps'>('all');
  const [feedMode, setFeedMode] = useState<OpportunityFeedMode>('live');
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
  const [customBorrowById, setCustomBorrowById] = useState<Record<string, string>>({});
  const [customBuyDexById, setCustomBuyDexById] = useState<Record<string, string>>({});
  const [customSellDexById, setCustomSellDexById] = useState<Record<string, string>>({});
  const [builderPreset, setBuilderPreset] = useState<(LoadRoutePreset & { nonce: number }) | null>(null);
  const [toastVisible, setToastVisible] = useState(true);
  const [scanCountdown, setScanCountdown] = useState(48);
  const [now, setNow] = useState(Date.now());
  const [circuitBreakerMessage, setCircuitBreakerMessage] = useState<string | null>(null);
  const [fastExecPendingId, setFastExecPendingId] = useState<string | null>(null);
  const [fastExecMessage, setFastExecMessage] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
      setScanCountdown((value) => (value <= 1 ? 60 : value - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const source = useMemo(
    () => selectOpportunityFeed(props.opportunities, demoRows, feedMode),
    [props.opportunities, feedMode]
  );
  const loanSolutions = useMemo(() => {
    return new Map(source.map((opportunity) => {
      const hasVerifiedBalDepth = typeof opportunity.balancerVerifiedLiquidityUsd === 'number';
      const routing = selectOptimalFlashLoanProvider({
        spreadBps: opportunity.grossSpreadBps,
        buyPoolLiquidityUsd: opportunity.buyLiquidityUsd,
        sellPoolLiquidityUsd: opportunity.sellLiquidityUsd,
        gasCostUsd: opportunity.estGasUsd,
        balancerConfigured:
          opportunity.flashLoanProvider === 'balancer_v2' || hasVerifiedBalDepth,
        balancerLiquidityUsd: hasVerifiedBalDepth
          ? opportunity.balancerVerifiedLiquidityUsd
          : opportunity.flashLoanProvider === 'balancer_v2'
            ? null
            : 0,
      });
      return [opportunity.id, routing.solution] as const;
    }));
  }, [source]);
  const filtered = useMemo(() => {
    if (chainFilter === 'l2_midcap') return prioritizeL2MidCapOpportunities(source);
    if (chainFilter === 'profitable') return source.filter((item) => (loanSolutions.get(item.id)?.expectedNetUsd ?? item.netProfitUsd) > 0);
    if (chainFilter === '20bps') return source.filter((item) => item.grossSpreadBps >= 20);
    return source;
  }, [source, chainFilter]);

  const selected = useMemo(() => {
    const id = props.selectedOpportunityId ?? localSelectedId;
    return filtered.find((item) => item.id === id) ?? filtered[0] ?? source[0];
  }, [filtered, props.selectedOpportunityId, localSelectedId, source]);
  const selectedLoan = selected ? loanSolutions.get(selected.id) : undefined;
  const selectedMevRoute = selected
    ? resolveMevRoute(selected.chainIdNum, props.customPrivateRpcUrls, props.mevProtectionDefault)
    : null;

  const simulate = (opportunity: ArbitrageOpportunity, optimalLoanUsd: number) => {
    if (!canUseOpportunityInMode(opportunity.dataSource, props.executionMode)) {
      setCircuitBreakerMessage('Demo sample routes are simulation-only. Select Simulation mode to continue.');
      return;
    }
    const chain = props.chains.find((candidate) => candidate.chainId === opportunity.chainId);
    const breaker = evaluateCircuitBreakers({
      todayLiveLossUsd: props.todayLiveLossUsd,
      dailyLossLimitUsd: props.dailyLossLimitUsd,
      consecutiveReverts: props.consecutiveReverts,
      cooldownStartedAt: props.cooldownStartedAt,
      chainId: opportunity.chainId,
      latestBlockTimestamp: chain?.latestBlockTimestamp ?? null,
      currentGasGwei: chain?.totalGasGwei ?? null,
      maxGasGwei: props.maxGasGwei,
      now: Date.now(),
    });
    if (!breaker.allowed) {
      setCircuitBreakerMessage(breaker.reason ?? 'Circuit breaker blocked this simulation.');
      return;
    }
    setCircuitBreakerMessage(null);
    props.onSimulate(opportunity, optimalLoanUsd);
  };

  const fastExec = async (
    opportunity: ArbitrageOpportunity,
    optimalLoanUsd: number,
    effectiveNetUsd: number
  ) => {
    if (!props.onFastExec) return;
    if (!canUseOpportunityInMode(opportunity.dataSource, props.executionMode)) {
      setFastExecMessage('Demo sample routes are simulation-only. Select Simulation mode to continue.');
      return;
    }
    const chain = props.chains.find((candidate) => candidate.chainId === opportunity.chainId);
    const breaker = evaluateCircuitBreakers({
      todayLiveLossUsd: props.todayLiveLossUsd,
      dailyLossLimitUsd: props.dailyLossLimitUsd,
      consecutiveReverts: props.consecutiveReverts,
      cooldownStartedAt: props.cooldownStartedAt,
      chainId: opportunity.chainId,
      latestBlockTimestamp: chain?.latestBlockTimestamp ?? null,
      currentGasGwei: chain?.totalGasGwei ?? null,
      maxGasGwei: props.maxGasGwei,
      now: Date.now(),
    });
    if (!breaker.allowed) {
      setFastExecMessage(breaker.reason ?? 'Circuit breaker blocked Fast Exec.');
      return;
    }
    setFastExecPendingId(opportunity.id);
    setFastExecMessage(null);
    try {
      await props.onFastExec(opportunity, optimalLoanUsd, effectiveNetUsd);
      setFastExecMessage('Fast Exec queued and live wallet flow started.');
    } catch (err) {
      setFastExecMessage(err instanceof Error ? err.message : 'Fast Exec failed.');
    } finally {
      setFastExecPendingId(null);
    }
  };

  const select = (id: string) => {
    setLocalSelectedId(id);
    props.onSelectOpportunity?.(id);
  };

  const updatedSec = props.lastUpdated ? Math.max(0, Math.floor((now - props.lastUpdated) / 1000)) : 30;
  const ethereum = props.chains.find((item) => item.chainId === 'ethereum');
  const gasGwei = ethereum?.totalGasGwei ?? 0.08;
  const walletNative = props.liveBalance?.activeChain?.nativeBalance ?? Number(props.wallet.balanceNative ?? 0);
  const walletUsd = props.liveBalance?.totalPortfolioUsd ?? 0;
  const netToday = props.dryRunLedger.netPnlUsd;
  const winRate = props.dryRunLedger.winRatePct;

  const latencies = ['Ethereum', 'Arbitrum', 'Base', 'Polygon', 'Avalanche'].map((name) => {
    const chain = props.chains.find((item) => item.shortName === name || item.name === name);
    return { name, latency: chain?.rpcLatencyMs ?? ({ Ethereum: 82, Arbitrum: 173, Base: 122, Polygon: 398, Avalanche: 850 } as Record<string, number>)[name] };
  });

  const samplePnl = [-5, 18, -12, 30, 4, 27, -18, 14, 36, -8, 22, -12, 32, 16];
  const samplePnlTotal = samplePnl.reduce((sum, value) => sum + value, 0);

  return (
    <div className="font-mono text-[11px] text-slate-300 space-y-2.5">
      <TradeWorkflowPrompts
        currentStep="spot"
        onNavigateStep={props.onNavigateWorkflowStep}
        onOpenFullGuide={props.onOpenFullGuide}
      />
      <div className="min-h-10 py-1 flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 bg-[#0F1622] px-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border border-slate-800 bg-[#090D16] p-0.5">
            <button type="button" onClick={() => props.onChangeExecutionMode('simulation')} className={`px-2.5 py-1.5 rounded cursor-pointer ${props.executionMode === 'simulation' ? 'vektor-tricolor-btn' : 'text-slate-400'}`}>Simulation</button>
            <button type="button" onClick={() => props.onChangeExecutionMode('live')} className={`px-2.5 py-1.5 rounded cursor-pointer ${props.executionMode === 'live' ? 'bg-emerald-500 text-slate-950 font-bold' : 'text-slate-400'}`}>Live</button>
          </div>
          <label className="text-slate-400">Max gas <input aria-label="Max gas" type="number" value={props.maxGasGwei ?? ''} placeholder="40" onChange={(event) => props.onChangeMaxGas(event.target.value ? Number(event.target.value) : null)} className="ml-1 w-12 rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 text-slate-100" /> gwei</label>
          <label className="text-slate-400">
            L2 Priority
            <select
              aria-label="L2 Priority Boost"
              title="Dynamic Priority Fee Boost for Base (8453) & Arbitrum One (42161) — strictly enforces Max Gas and Min Profit Floor"
              value={props.priorityBoost ?? 1}
              onChange={(event) => props.onChangePriorityBoost?.(normalizePriorityBoost(event.target.value))}
              className="ml-1 rounded border border-amber-400/40 bg-[#090D16] px-1.5 py-1 text-amber-300 font-semibold"
            >
              {PRIORITY_BOOST_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-slate-400">Loss cap $ <input aria-label="Loss cap" type="number" value={props.dailyLossLimitUsd ?? ''} placeholder="Not set" onChange={(event) => props.onChangeLossLimit(event.target.value ? Number(event.target.value) : null)} className="ml-1 w-20 rounded border border-slate-800 bg-[#090D16] px-1.5 py-1 text-slate-100 placeholder:text-slate-500" /></label>
        </div>
        <span className="text-slate-500">Updated {updatedSec}s ago</span>
      </div>

      <PriceBoard onLoadRoute={(p) => setBuilderPreset({ ...p, nonce: Date.now() })} />
      <CustomTradeBuilder opportunities={props.opportunities} onSimulate={simulate} preset={builderPreset} />

      <section className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
        {[
          ['Net profit today', `${netToday >= 0 ? '+' : '-'}$${Math.abs(netToday).toFixed(2)}`, 'SIM', 'Recorded dry-run ledger'],
          ['Win rate', `${winRate}%`, 'SIM', 'Recorded simulated trades'],
          ['Gas (Ethereum)', `${gasGwei.toFixed(2)}`, 'LIVE', 'Network telemetry'],
          ['Dry-run balance', `$${props.dryRunLedger.currentBalanceUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}`, 'SIM', 'Current simulated balance'],
          ['Wallet balance', `$${walletUsd.toFixed(2)}`, 'LIVE', `${walletNative.toFixed(4)} ETH available`],
        ].map((card, index) => (
          <article key={card[0]} className="relative h-[76px] overflow-hidden rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
            <div className="flex items-center justify-between"><span className="text-slate-400">{card[0]}</span><span className={`text-[9px] px-1.5 py-0.5 rounded ${card[2] === 'LIVE' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-400/10 text-amber-300'}`}>{card[2]}</span></div>
            <div className="mt-1 text-[17px] leading-none font-bold text-slate-100">{card[1]}</div>
            {(index === 1 || index === 2) && (
              <svg className="absolute bottom-1 right-2 h-7 w-24" viewBox="0 0 96 28" fill="none"><polyline points={index === 1 ? '2,20 10,23 18,14 28,18 38,12 48,20 58,15 68,10 78,15 94,8' : '2,18 12,14 22,20 32,10 44,16 54,12 66,20 78,13 94,18'} stroke="#64748b" strokeWidth="1.2" /></svg>
            )}
            <div className="mt-1.5 text-[9px] text-slate-500">{card[3]}</div>
          </article>
        ))}
      </section>

      <section className="grid grid-cols-[2fr_1fr] gap-2.5">
        <div className="min-w-0 rounded-md border border-slate-800 bg-[#0F1622]">
          <div className="h-9 flex items-center justify-between border-b border-slate-800 px-3">
          <div className="flex items-center gap-2"><span className="font-sans font-semibold text-slate-200">{feedMode === 'demo' ? 'Demo sample opportunities' : 'Live opportunities'}</span><span className={`flex items-center gap-1 ${feedMode === 'demo' ? 'text-amber-300' : 'text-emerald-400'}`}><Activity className="h-3 w-3" />{feedMode === 'demo' ? 'DEMO SAMPLE' : props.loading ? 'Scanning' : 'Streaming'}</span></div>
            <div className="flex flex-wrap items-center gap-1">
            <button type="button" onClick={() => setFeedMode('live')} className={`rounded px-2 py-1 border cursor-pointer ${feedMode === 'live' ? 'vektor-tricolor-pill text-amber-200 font-semibold' : 'border-transparent text-slate-500'}`}>Live</button>
            <button type="button" onClick={() => setFeedMode('demo')} className={`rounded px-2 py-1 border cursor-pointer ${feedMode === 'demo' ? 'border-amber-400/50 bg-amber-400/15 text-amber-300 font-semibold' : 'border-transparent text-slate-500'}`}>Demo samples</button>
              {[['all', 'All chains'], ['l2_midcap', 'L2 Mid-Cap Focus'], ['profitable', 'Profitable only'], ['20bps', '> 20 bps']].map(([key, label]) => <button key={key} type="button" onClick={() => setChainFilter(key as typeof chainFilter)} className={`rounded px-2 py-1 border cursor-pointer ${chainFilter === key ? 'vektor-tricolor-pill text-amber-200 font-semibold' : 'border-transparent text-slate-500'}`}>{label}</button>)}
            </div>
          </div>
          <div className="grid grid-cols-[1.55fr_1.15fr_.9fr_.55fr_.55fr_.7fr] border-b border-slate-800 px-3 py-2 text-[9px] text-slate-500">
            <span>PAIR · CHAIN</span><span>ROUTE</span><span>SPREAD</span><span>GAS</span><span>NET</span><span></span>
          </div>
          {filtered.length === 0 && <div className="px-3 py-6 text-center text-slate-500">{feedMode === 'demo' ? 'No demo samples are available.' : props.loading ? 'Scanning for live opportunities…' : 'No live opportunities are currently available.'}</div>}
          {filtered.slice(0, 8).map((item) => {
            const isMidCap = isL2MidCapOpportunity(item);
            const itemLoan = loanSolutions.get(item.id);
            const effectiveNetUsd = itemLoan ? itemLoan.expectedNetUsd : item.netProfitUsd;
            const lenderBadge = item.flashLoanProvider === 'balancer_v2' ? 'BAL 0%' : item.flashLoanProvider === 'uniswap_v3' ? 'UNI 5bps' : 'AAVE 5bps';
            const executorAddress = props.getExecutorAddress?.(item.chainId) ?? '';
            const canFastExec =
              props.executionMode === 'live' &&
              effectiveNetUsd > 0 &&
              !isZeroOrBurnAddress(executorAddress);
            return (
            <div
              key={item.id}
              role="button"
              tabIndex={0}
              onClick={() => select(item.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  select(item.id);
                }
              }}
              className={`grid w-full cursor-pointer grid-cols-[1.55fr_1.15fr_.9fr_.55fr_.55fr_.7fr] items-center border-b border-slate-800/70 px-3 py-2 text-left last:border-b-0 hover:bg-slate-800/30 ${selected?.id === item.id ? 'bg-gradient-to-r from-red-500/[0.06] via-amber-400/[0.06] to-emerald-500/[0.06]' : ''}`}
            >
              <span>
                <span className="flex flex-wrap items-center gap-1.5 font-bold text-slate-100">
                  <span>{item.pair}</span>
                  {isMidCap && <span className="whitespace-nowrap rounded bg-emerald-500/15 px-1 py-0.5 text-[8px] font-semibold text-emerald-300">L2 MID-CAP</span>}
                  {(item.verifiedBy === 'event_requote' || item.verifiedBy === 'periodic_requote') ? (
                    <span
                      title={`Prices re-read on-chain at block ${item.verifiedAtBlock ?? '?'} (${item.blockAge ?? 0} blocks old)`}
                      className={`whitespace-nowrap rounded px-1 py-0.5 text-[8px] font-semibold ${(item.blockAge ?? 0) > 20 ? 'bg-amber-400/15 text-amber-300' : item.verifiedBy === 'event_requote' ? 'bg-sky-500/15 text-sky-300' : 'bg-emerald-500/15 text-emerald-300'}`}
                    >
                      {item.verifiedBy === 'event_requote' ? 'EVENT-VERIFIED' : 'ON-CHAIN'} · {item.blockAge ?? 0}b
                    </span>
                  ) : (
                    <span
                      title={item.unverifiedReason ?? 'Scanner data only — verify in Fork Sim before executing'}
                      className="whitespace-nowrap rounded bg-slate-800 px-1 py-0.5 text-[8px] font-semibold text-slate-400"
                    >
                      UNVERIFIED
                    </span>
                  )}
                </span>
                <span className="text-[9px] text-slate-500">{item.chainName} · {lenderBadge} · {item.dataSource === 'demo' ? 'DEMO SAMPLE' : item.dataSource === 'live_dex' ? 'live DEX' : 'reference'}</span>
              </span>
              <span className="text-slate-400">{item.buyDex} <span className="text-slate-600">→</span> {item.sellDex}</span>
              <span><span className="block">{item.dataSource === 'demo' ? 'DEMO · ' : ''}{item.grossSpreadBps.toFixed(1)} bps</span><span className="mt-1 block h-1 w-20 rounded bg-slate-800"><span className={`block h-full rounded ${effectiveNetUsd > 0 ? 'bg-gradient-to-r from-red-400 via-amber-400 to-emerald-400' : 'bg-red-400'}`} style={{ width: `${Math.min(100, item.grossSpreadBps * 2)}%` }} /></span></span>
              <span className="text-slate-400">{item.dataSource === 'demo' ? 'DEMO · ' : ''}${item.estGasUsd.toFixed(2)}</span>
              <span className={effectiveNetUsd > 0 ? 'text-emerald-400' : 'text-red-400'}>{item.dataSource === 'demo' ? 'DEMO · ' : ''}{effectiveNetUsd > 0 ? '+' : effectiveNetUsd < 0 ? '-' : ''}${Math.abs(effectiveNetUsd).toFixed(2)}</span>
              <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} className="flex items-center gap-1">
                <button type="button" onClick={() => simulate(item, loanSolutions.get(item.id)?.optimalLoanUsd ?? 0)} className="rounded border border-slate-700 px-2 py-1 text-slate-300 hover:border-amber-400 hover:text-amber-300 cursor-pointer">Simulate</button>
                {canFastExec && props.onFastExec && (
                  <button
                    type="button"
                    disabled={fastExecPendingId === item.id}
                    onClick={() => void fastExec(item, loanSolutions.get(item.id)?.optimalLoanUsd ?? 0, effectiveNetUsd)}
                    className="rounded border border-emerald-500/50 bg-emerald-500/10 px-2 py-1 font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer"
                  >
                    {fastExecPendingId === item.id ? 'Running...' : 'Fast Exec ⚡'}
                  </button>
                )}
              </span>
            </div>
            );
          })}
        </div>

        <aside className="space-y-2.5">
          <div className="rounded-md border border-slate-800 bg-[#0F1622]">
            <div className="h-9 flex items-center border-b border-slate-800 px-3 font-sans font-semibold text-slate-200">Route Inspector</div>
            {selected && <div className="px-3 py-2.5">
              {(selected.verifiedBy === 'event_requote' || selected.verifiedBy === 'periodic_requote') ? (
                <div className={`mb-2 rounded border px-2 py-1 text-[9px] ${selected.verifiedBy === 'event_requote' ? 'border-sky-400/30 bg-sky-400/10 text-sky-300' : 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300'}`}>
                  {selected.verifiedBy === 'event_requote' ? 'Event-verified' : 'On-chain sweep verified'} · prices re-read on-chain at block {selected.verifiedAtBlock ?? '?'} · {selected.blockAge ?? 0} blocks old
                </div>
              ) : selected.unverifiedReason && (
                <div className="mb-2 rounded border border-slate-700 bg-slate-800/60 px-2 py-1 text-[9px] text-slate-400">
                  Unverified scanner quote · {selected.unverifiedReason}
                </div>
              )}
              {selected.dataSource === 'demo' && <div className="mb-2 rounded border border-amber-400/30 bg-amber-400/10 px-2 py-1 text-[9px] text-amber-300">DEMO SAMPLE — prices, liquidity, and profit are illustrative, not live quotes.</div>}
              <div className="flex items-center gap-2"><span className="grid h-5 w-5 place-items-center rounded-full bg-red-500/20 text-red-300">1</span><div><span className="text-slate-200">Buy on {selected.buyDex}</span><span className="ml-2 text-slate-500">{selected.dataSource === 'demo' ? 'DEMO · ' : ''}{selected.buyPriceUsd.toFixed(4)}</span></div></div>
              <div className="my-1 ml-2 h-3 border-l border-slate-700" />
              <div className="flex items-center gap-2"><span className="grid h-5 w-5 place-items-center rounded-full bg-emerald-500/20 text-emerald-300">2</span><div><span className="text-slate-200">Sell on {selected.sellDex}</span><span className="ml-2 text-slate-500">{selected.grossSpreadBps.toFixed(1)} bps</span></div></div>
              <div className="mt-2 grid grid-cols-3 gap-1.5 border-t border-slate-800 pt-2">
                <div>
                  <label className="block text-[8px] text-slate-500">Custom Borrow ($)</label>
                  <input
                    type="number"
                    min={10}
                    step={50}
                    placeholder={String(Math.round(selectedLoan?.optimalLoanUsd ?? 1000))}
                    value={customBorrowById[selected.id] ?? ''}
                    onChange={(e) => setCustomBorrowById((prev) => ({ ...prev, [selected.id]: e.target.value }))}
                    className="mt-0.5 h-7 w-full rounded border border-slate-700 bg-[#090D16] px-1.5 text-[10px] text-slate-100 outline-none focus:border-amber-400"
                  />
                </div>
                <div>
                  <label className="block text-[8px] text-slate-500">Buy DEX</label>
                  <select
                    value={customBuyDexById[selected.id] ?? selected.buyDex}
                    onChange={(e) => setCustomBuyDexById((prev) => ({ ...prev, [selected.id]: e.target.value }))}
                    className="mt-0.5 h-7 w-full rounded border border-slate-700 bg-[#090D16] px-1 text-[10px] text-slate-100 outline-none focus:border-amber-400"
                  >
                    {['Uniswap V3', 'PancakeSwap V3', 'Aerodrome', 'Camelot V3', 'Uniswap V2', 'SushiSwap', 'Curve'].map((d) => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[8px] text-slate-500">Sell DEX</label>
                  <select
                    value={customSellDexById[selected.id] ?? selected.sellDex}
                    onChange={(e) => setCustomSellDexById((prev) => ({ ...prev, [selected.id]: e.target.value }))}
                    className="mt-0.5 h-7 w-full rounded border border-slate-700 bg-[#090D16] px-1 text-[10px] text-slate-100 outline-none focus:border-amber-400"
                  >
                    {['Uniswap V3', 'PancakeSwap V3', 'Aerodrome', 'Camelot V3', 'Uniswap V2', 'SushiSwap', 'Curve'].map((d) => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="mt-2 flex items-center justify-between border-t border-slate-800 pt-2">
                <span className="rounded border vektor-tricolor-pill px-2 py-1 text-[9px] text-amber-200">Q* Loan Size · {selectedLoan?.optimalLoanFormatted ?? '$0.00'} · {selectedLoan?.lenderUsed ?? 'Balancer V2'}</span>
                <span className="text-[9px] text-slate-500">Price impact {selectedLoan?.priceImpactBps.toFixed(2) ?? '0.00'} bps</span>
              </div>
              <div className="mt-2 grid grid-cols-3">
                <div><span className="block text-slate-500">Gross</span><span>{selected.dataSource === 'demo' ? 'DEMO · ' : ''}${selectedLoan?.expectedGrossUsd.toFixed(2) ?? '0.00'}</span></div>
                <div><span className="block text-slate-500">Gas + fees</span><span>${selectedLoan?.expectedFeesUsd.toFixed(2) ?? '0.00'}</span></div>
                <div><span className="block text-slate-500">Net</span><span className={(selectedLoan?.expectedNetUsd ?? 0) > 0 ? "text-emerald-400" : "text-red-400"}>{selected.dataSource === 'demo' ? 'DEMO · ' : ''}{(selectedLoan?.expectedNetUsd ?? 0) > 0 ? "+" : (selectedLoan?.expectedNetUsd ?? 0) < 0 ? "-" : ""}${Math.abs(selectedLoan?.expectedNetUsd ?? 0).toFixed(2)}</span></div>
              </div>
              {circuitBreakerMessage && <div role="alert" className="mt-2 rounded border border-amber-500/30 bg-amber-500/[0.08] px-2 py-1.5 text-[9px] text-amber-300">{circuitBreakerMessage}</div>}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {selectedMevRoute && <span title={`${selectedMevRoute.providerLabel} · ${selectedMevRoute.warning ?? selectedMevRoute.endpointUrl}`} className={`max-w-[180px] shrink truncate rounded border px-2 py-1 text-[9px] ${selectedMevRoute.protected ? 'border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-300' : 'border-amber-500/25 bg-amber-500/[0.06] text-amber-300'}`}>
                  {selectedMevRoute.endpointUrl || selectedMevRoute.providerLabel}
                </span>}
                <button type="button" onClick={() => { const b = Number(customBorrowById[selected.id]); const loan = Number.isFinite(b) && b > 0 ? b : (selectedLoan?.optimalLoanUsd ?? 0); simulate({ ...selected, buyDex: customBuyDexById[selected.id] ?? selected.buyDex, sellDex: customSellDexById[selected.id] ?? selected.sellDex }, loan); }} className="h-8 shrink-0 rounded vektor-tricolor-btn px-3 font-sans cursor-pointer">Simulate this route</button>
              </div>
            </div>}
          </div>
          <div className="h-[118px] rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
            <div className="flex items-center justify-between"><div className="grid h-10 w-10 place-items-center rounded-full border-4 border-amber-400/75 text-xs font-bold text-slate-100"><span>{scanCountdown}</span></div><div><span className="block text-slate-300">Next scan in {scanCountdown}s</span><span className="text-[9px] text-slate-500">HTTP fallback</span></div></div>
            <div className="mt-2 space-y-1">{latencies.map((item) => <div key={item.name} className="grid grid-cols-[62px_1fr_34px] items-center gap-1"><span className="text-slate-500">{item.name}</span><span className="h-1 rounded bg-slate-800"><span className={`block h-full rounded ${item.latency > 500 ? 'bg-red-400' : item.latency > 300 ? 'bg-amber-400' : 'bg-emerald-400'}`} style={{ width: `${Math.max(8, Math.min(100, item.latency / 8))}%` }} /></span><span className="text-right text-slate-500">{item.latency} ms</span></div>)}</div>
          </div>
        </aside>
      </section>

      <section className="relative h-[142px] rounded-md border border-slate-800 bg-[#0F1622] px-3 py-2">
        <div className="flex items-center justify-between"><div className="flex items-center gap-2 font-sans font-semibold text-slate-200">{feedMode === 'demo' ? 'Demo sample P&L' : 'Recorded dry-run P&L'} <span className="rounded bg-amber-400/10 px-1.5 py-0.5 text-[9px] font-mono text-amber-300">{feedMode === 'demo' ? 'DEMO SAMPLE' : 'SIM'}</span></div>{feedMode === 'demo' && <span className="text-[9px] text-slate-500">Illustrative total +${samplePnlTotal.toFixed(2)}</span>}</div>
        {feedMode === 'demo' ? <div className="absolute inset-x-3 bottom-3 top-9 flex items-end justify-between gap-2">
          {samplePnl.map((value, index) => <div key={index} className="flex h-full flex-1 flex-col items-center justify-end"><span className={`mb-1 text-[8px] ${value >= 0 ? 'text-emerald-300' : 'text-red-400'}`}>{value >= 0 ? '+' : ''}${value}</span><span className={`w-full max-w-5 ${value >= 0 ? 'bg-emerald-400' : 'bg-red-400/80'}`} style={{ height: `${Math.max(14, Math.abs(value) * 2.2)}px` }} /><span className="mt-1 text-[8px] text-slate-600">{index + 1}</span></div>)}
        </div> : <div className="absolute inset-x-3 bottom-3 top-9 grid place-items-center text-[10px] text-slate-500">No live realized P&L series available.</div>}
      </section>

      {fastExecMessage && <div role="alert" className="fixed bottom-5 right-5 z-50 max-w-sm rounded-md border border-amber-500/40 bg-[#111A27] p-3 text-[10px] text-amber-200 shadow-2xl">{fastExecMessage}</div>}
      {feedMode === 'demo' && toastVisible && <div className="fixed bottom-5 right-5 z-50 max-w-xs rounded-md border border-slate-700 bg-[#111A27] p-3 shadow-2xl">
        <div className="flex items-start justify-between gap-2"><div><div className="text-amber-300">DEMO SAMPLE route</div><div className="mt-1 text-[9px] text-slate-400">Illustrative WAVAX/USDC prices and profit; not a live opportunity.</div></div><button type="button" aria-label="Dismiss" onClick={() => setToastVisible(false)} className="text-slate-500"><X className="h-3.5 w-3.5" /></button></div>
        <div className="mt-2 flex gap-2"><button type="button" onClick={() => simulate(demoRows[0], loanSolutions.get(demoRows[0].id)?.optimalLoanUsd ?? 0)} className="rounded vektor-tricolor-btn px-3 py-1.5 text-[9px] cursor-pointer">Simulate</button><button type="button" onClick={() => setToastVisible(false)} className="text-[9px] text-slate-400">Dismiss</button></div>
      </div>}
    </div>
  );
}
