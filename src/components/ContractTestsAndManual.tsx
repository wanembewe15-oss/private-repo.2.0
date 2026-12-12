import { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Play,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { ContractTestSuiteResult } from '../types/arbitrage.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { authFetch } from '../utils/wallet.ts';
import {
  FULL_TRADE_LIFECYCLE_PROMPT,
  TRADE_WORKFLOW_PROMPTS,
  type TradeWorkflowStepId,
} from '../lib/workflowPrompts.ts';

export function ContractTestsAndManual({
  onRequestAuth,
  onNavigateWorkflowStep,
}: {
  onRequestAuth?: () => void;
  onNavigateWorkflowStep?: (step: TradeWorkflowStepId) => void;
}) {
  const [suite, setSuite] = useState<ContractTestSuiteResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedSol, setCopiedSol] = useState<boolean>(false);
  const [copiedPromptId, setCopiedPromptId] = useState<string | null>(null);

  const loadTests = async (forceRun = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = forceRun
        ? await authFetch('/api/contract-tests/run', { method: 'POST' })
        : await fetch('/api/contract-tests', { method: 'GET' });
      if (res.status === 401) {
        onRequestAuth?.();
        throw new Error('Sign in with Google to re-run contract test suite.');
      }
      const endpoint = forceRun ? '/api/contract-tests/run' : '/api/contract-tests';
      const json = await readApiJson<ContractTestSuiteResult>(res, endpoint);
      setSuite(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Test runner failed');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTests(false);
  }, []);

  const handleCopySolidity = async () => {
    if (!suite?.soliditySource) return;
    await navigator.clipboard.writeText(suite.soliditySource);
    setCopiedSol(true);
    setTimeout(() => setCopiedSol(false), 1600);
  };

  const handleDownloadSolidity = () => {
    if (!suite?.soliditySource) return;
    const blob = new Blob([suite.soliditySource], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'FlashArbitrageExecutor.sol';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyPromptBlock = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPromptId(id);
      window.setTimeout(() => setCopiedPromptId(null), 1600);
    } catch {
      // ignore clipboard blocked in sandbox
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Contract Test Suite &amp; Stage 4 Operator Manual
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Live verification of `FlashArbitrageExecutor.sol` ABI callbacks, lender bitmap decoders, revert decoding, and security invariants, paired with the full Stage 4 operational manual.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadTests(true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs rounded-md vektor-tricolor-btn disabled:opacity-50 cursor-pointer whitespace-nowrap self-start"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{loading ? 'Running Suite...' : 'Re-Run Contract Tests'}</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
          {error}
        </div>
      )}

      {/* Test Results + Solidity Source */}
      {suite && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Test Execution Report ({suite.passedCount}/{suite.total} Passed)
                </h3>
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                  {suite.command} · {suite.durationMs} ms
                </p>
              </div>
              <span
                className={`text-xs font-semibold ${
                  suite.passed
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {suite.passed ? 'ALL PASSING' : 'FAILING'}
              </span>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {suite.tests.map((t, idx) => (
                <div key={idx} className="px-5 py-3 flex items-start justify-between gap-3 text-xs">
                  <div className="flex items-start gap-2.5 min-w-0">
                    {t.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                        {t.suite}
                      </div>
                      <div className="text-slate-900 dark:text-slate-100 font-medium mt-0.5">
                        {t.name}
                      </div>
                    </div>
                  </div>
                  <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                    {t.durationMs.toFixed(1)} ms
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-6 bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  FlashArbitrageExecutor.sol
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Multi-lender atomic receiver (Aave V3 · Balancer V2 · Uniswap V3)
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopySolidity}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {copiedSol ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedSol ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSolidity}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>.sol</span>
                </button>
              </div>
            </div>
            <pre className="p-4 text-[11px] font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-[#0B0F17] overflow-auto max-h-96 leading-relaxed flex-1">
              {suite.soliditySource}
            </pre>
          </div>
        </div>
      )}

      {/* Stage 4 Operator Manual */}
      <section className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-6">
        <div className="flex items-center gap-2.5 border-b border-slate-200 dark:border-slate-800 pb-4">
          <BookOpen className="w-5 h-5 text-amber-400" />
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Stage 4 Operator Manual — Pre-Flight Verification &amp; Execution Protocol
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Follow steps 01–06 in order before committing gas or signing an on-chain flash-loan transaction.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          <div className="space-y-3">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              01. Live Lender Verification (Zero Assumed Fees)
            </h4>
            <p>
              Open the <strong>Live Lenders</strong> tab and select your target EVM network and asset. Vektor pins a single block number and queries Aave V3 (<code>FLASHLOAN_PREMIUM_TOTAL()</code> and <code>getReserveData()</code> bitmap + aToken balance), Balancer V2 Vault (<code>getFlashLoanFeePercentage()</code> + vault balance), and Uniswap V3 (1/5/30/100 bps pools). Never size a flash borrow above 50% of verified on-chain lender liquidity.
            </p>

            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 pt-2">
              02. Opportunity Sizing &amp; Realistic Net Profit
            </h4>
            <p>
              In <strong>Opportunities</strong>, a positive spot spread is never assumed to be net profit. Click any route to inspect the pre-trade waterfall: DEX swap fees on both legs, live flash-loan fee, quadratic AMM price impact, real-time gas + L2 calldata posting fee, and private MEV builder tip. Use <em>Break-even borrow</em> to confirm your loan size clears fixed gas overhead.
            </p>

            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 pt-2">
              03. Fork-Based Full Simulation &amp; Revert Decoding
            </h4>
            <p>
              Before signing, run <strong>Fork Simulation</strong>. The engine checks whether your executor address has deployed bytecode, runs an <code>eth_call</code> against pinned block state, and walks all 6 atomic frames (Borrow → Callback Auth → Buy Swap → Sell Swap → Repay → MinProfit). Any revert hex (<code>Error(string)</code>, <code>Panic(uint256)</code>, Aave codes 27/29/36/50, Balancer <code>BAL#507</code>, Uniswap <code>F0/LOK</code>, or <code>InsufficientArbitrageProfit</code>) is decoded with exact remediation steps.
            </p>
          </div>

          <div className="space-y-3">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              04. Contract Safety &amp; Deployment Checklist
            </h4>
            <p>
              Deploy <code>FlashArbitrageExecutor.sol</code> on your target network with the verified Aave V3 Pool and Balancer V2 Vault constructor addresses, then paste the deployed address into <strong>Contracts &amp; Import</strong>. All flash callbacks verify <code>msg.sender</code> against immutable lender addresses and enforce <code>nonReentrant</code> + <code>onlyOwner</code> + <code>minProfit</code> invariants.
            </p>

            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 pt-2">
              05. Latency &amp; Private Orderflow Rules
            </h4>
            <p>
              Check <strong>Gas &amp; Latency</strong> before trading fast rollups. Arbitrum sequences blocks every ~250 ms; if public RPC latency exceeds 200 ms, stale-state reverts rise sharply. On Ethereum Mainnet, route transactions through Flashbots Protect or MEV Blocker to avoid sandwich extraction in the public mempool.
            </p>

            <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100 pt-2">
              06. Strategy Backtesting &amp; Continuous Audits
            </h4>
            <p>
              Use <strong>Backtester</strong> to stress-test your gas ceiling (Gwei), slippage cap (bps), and latency assumptions across 7–90 day historical volatility windows, and re-run <code>npx tsx --test tests/flashArbitrage.test.ts</code> whenever modifying executor calldata or revert decoders.
            </p>
          </div>
        </div>
      </section>

      {/* End-to-End Trade Prompts (Spot -> Fork Sim -> Execute -> Withdrawal) */}
      <section className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                End-to-End Trade Prompts (Spot Opportunity → Fork Sim → Final Withdrawal)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Follow or copy each stage prompt in sequence to run a full arbitrage trade safely from discovery through final profit withdrawal.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyPromptBlock('all', FULL_TRADE_LIFECYCLE_PROMPT)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-amber-400/50 bg-gradient-to-r from-red-500/15 via-amber-400/15 to-emerald-500/15 text-amber-200 hover:border-amber-400 cursor-pointer"
          >
            {copiedPromptId === 'all' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedPromptId === 'all' ? 'Copied All 4 Prompts' : 'Copy Full 4-Step Playbook'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {TRADE_WORKFLOW_PROMPTS.map((step) => (
            <article
              key={step.id}
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono text-xs font-bold text-amber-400">
                  STEP {step.stepNumber} · {step.title}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyPromptBlock(step.id, step.copyPrompt)}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-700 text-slate-300 hover:border-amber-400 cursor-pointer"
                  >
                    {copiedPromptId === step.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedPromptId === step.id ? 'Copied' : 'Copy'}</span>
                  </button>
                  {onNavigateWorkflowStep && (
                    <button
                      type="button"
                      onClick={() => onNavigateWorkflowStep(step.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded border border-emerald-400/35 bg-emerald-400/10 text-emerald-300 hover:bg-emerald-400/20 cursor-pointer"
                    >
                      <span>Open {step.tabLabel}</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <pre className="whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-slate-300 bg-[#090D16] border border-slate-800/80 rounded p-2.5">
                {step.copyPrompt}
              </pre>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
