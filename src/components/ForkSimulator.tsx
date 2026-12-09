import { useState } from 'react';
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
}: ForkSimulatorProps) {
  const [chainId, setChainId] = useState<ChainKey>('arbitrum');
  const [lender, setLender] = useState<'aave_v3' | 'balancer_v2' | 'uniswap_v3'>('balancer_v2');
  const [assetAddress, setAssetAddress] = useState<string>('');
  const [assetSymbol, setAssetSymbol] = useState<string>('');
  const [assetDecimalsInput, setAssetDecimalsInput] = useState<string>('');
  const [borrowUsd, setBorrowUsd] = useState<number>(20000);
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

  const activeExecutor = getExecutorAddress ? getExecutorAddress(chainId) : executorAddress;
  const effectiveMode: 'simulation' | 'live' =
    executionMode === 'live' && liveExecutionEnabled ? 'live' : 'simulation';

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
      const res = await authFetch('/api/fork-simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chainId,
          lender,
          assetAddress: assetAddress.trim(),
          assetSymbol: assetSymbol.trim(),
          ...(parsedDecimals !== undefined ? { assetDecimals: parsedDecimals } : {}),
          quoteAddress: '',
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

  return (
    <div className="space-y-6">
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
          {result?.success && onQueueExecution && (
            <button
              type="button"
              onClick={async () => {
                await onQueueExecution({
                  chainId,
                  pair: `${assetSymbol.trim().toUpperCase() || 'WETH'}/USDC`,
                  route: `${buyDex} -> ${sellDex}`,
                  flashLoanProvider: lender,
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
                  setLender(e.target.value as 'aave_v3' | 'balancer_v2' | 'uniswap_v3')
                }
                className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100"
              >
                <option value="balancer_v2">Balancer V2 Vault</option>
                <option value="aave_v3">Aave V3 Pool</option>
                <option value="uniswap_v3">Uniswap V3 Flash</option>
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
                      {result.success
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
    </div>
  );
}
