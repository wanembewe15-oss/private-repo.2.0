import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, RefreshCw, Wallet } from 'lucide-react';
import { ethers } from 'ethers';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import type {
  ChainTelemetry,
  DryRunLedgerSummary,
  ExecutorBalancesReport,
  RealtimeWalletBalance,
} from '../types/arbitrage.ts';
import type { WalletState } from '../utils/wallet.ts';
import { authFetch, sweepExecutorProfit } from '../utils/wallet.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import { evaluateAutoSweep } from '../utils/autoSweepRule.ts';
import type { TradeWorkflowStepId } from '../lib/workflowPrompts.ts';
import { TradeWorkflowPrompts } from './TradeWorkflowPrompts.tsx';

interface Props {
  wallet: WalletState;
  liveBalance: RealtimeWalletBalance | null;
  chains: ChainTelemetry[];
  dryRunLedger: DryRunLedgerSummary;
  executorAddress: string;
  getExecutorAddress: (chainId: 'ethereum' | 'arbitrum' | 'base' | 'ethereum_sepolia' | 'base_sepolia') => string;
  isLiveMode: boolean;
  emergencyPaused: boolean;
  isSignedIn: boolean;
  authUserEmail: string | null;
  onRequestAuth?: () => void;
  onDisconnect: () => void;
  onConnect: () => void;
  onNavigateWorkflowStep?: (step: TradeWorkflowStepId) => void;
  onOpenFullGuide?: () => void;
  onManageExecutors?: (chainId: 'ethereum' | 'arbitrum' | 'base' | 'ethereum_sepolia' | 'base_sepolia') => void;
}

interface TransactionReceiptRequest {
  type: 'withdrawal' | 'deposit';
  chainName: string;
  chainId: number;
  asset: 'ETH' | 'USDC';
  amount: string;
  usdValue: number;
  executorAddress: string;
  walletAddress: string;
  txHash: string;
  explorerUrl: string;
  recipientEmail: string | null;
  timestamp: number;
}

interface TransactionReceiptResponse {
  sent: boolean;
  queued: boolean;
  reason?: string;
  recipientEmail?: string;
}

interface DepositBalanceSnapshot {
  nativeBalance: number;
  nativeBalanceRaw?: string;
  usdcBalance: number;
  usdcBalanceRaw?: string;
  usdcDecimals?: number;
}

export function WalletFunds({
  wallet,
  liveBalance,
  chains,
  dryRunLedger,
  executorAddress,
  getExecutorAddress,
  isLiveMode,
  emergencyPaused,
  isSignedIn,
  authUserEmail,
  onRequestAuth,
  onDisconnect,
  onConnect,
  onNavigateWorkflowStep,
  onOpenFullGuide,
  onManageExecutors,
}: Props) {
  const [sampleMode, setSampleMode] = useState(true);
  const [selectedChain, setSelectedChain] = useState<'ethereum' | 'arbitrum' | 'base' | 'ethereum_sepolia' | 'base_sepolia'>('ethereum');
  const [asset, setAsset] = useState<'ETH' | 'USDC'>('ETH');
  const [amount, setAmount] = useState('6.1279');
  const [reviewing, setReviewing] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [withdrawalNotice, setWithdrawalNotice] = useState<{ kind: 'info' | 'success' | 'error'; message: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [autoSweepEnabled, setAutoSweepEnabled] = useState(false);
  const [autoSweepThresholdUsd, setAutoSweepThresholdUsd] = useState(250);
  const [autoSweepAsset, setAutoSweepAsset] = useState<'ETH' | 'USDC'>('ETH');
  const [executorBalanceReport, setExecutorBalanceReport] = useState<ExecutorBalancesReport | null>(null);
  const [executorBalanceLoading, setExecutorBalanceLoading] = useState(false);
  const [executorBalanceError, setExecutorBalanceError] = useState<string | null>(null);
  const [autoSweepBusy, setAutoSweepBusy] = useState(false);
  const [autoSweepMessage, setAutoSweepMessage] = useState<string | null>(null);
  const [receiptNotice, setReceiptNotice] = useState<{
    kind: 'sent' | 'queued' | 'error';
    message: string;
  } | null>(null);
  const [testReceiptStatus, setTestReceiptStatus] = useState<
    'idle' | 'sending' | 'sent' | 'error'
  >('idle');
  const [testReceiptMessage, setTestReceiptMessage] = useState('');
  const depositSnapshotsRef = useRef<{
    walletAddress: string | null;
    balances: Map<string, DepositBalanceSnapshot>;
  }>({ walletAddress: null, balances: new Map() });
  const pendingSweepCreditsRef = useRef(
    new Map<string, { amount: number; createdAt: number }>()
  );

  const address = wallet.address ?? '0x2aaF3c91d27fB4';
  const displayAddress = wallet.address
    ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-6)}`
    : '0x2aaF3c…91d27fB4';
  const allowlistedAddress = wallet.address
    ? `${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}`
    : '0x2aaF…7fB4';
  const executorAddressForSelectedChain = getExecutorAddress(selectedChain);

  const refreshExecutorBalance = useCallback(async () => {
    if (sampleMode) return;
    if (!/^0x[0-9a-fA-F]{40}$/.test(executorAddressForSelectedChain)) {
      setExecutorBalanceReport(null);
      setExecutorBalanceError('A valid executor address is not configured for this chain.');
      return;
    }

    setExecutorBalanceLoading(true);
    setExecutorBalanceError(null);
    try {
      const query = new URLSearchParams({
        chainId: selectedChain,
        address: executorAddressForSelectedChain,
      });
      const response = await fetch(`/api/executor/balances?${query.toString()}`);
      const report = await readApiJson<ExecutorBalancesReport>(response, '/api/executor/balances');
      setExecutorBalanceReport(report);
    } catch (error) {
      setExecutorBalanceReport(null);
      setExecutorBalanceError(
        error instanceof Error ? error.message : 'Failed to refresh executor balance'
      );
    } finally {
      setExecutorBalanceLoading(false);
    }
  }, [executorAddressForSelectedChain, sampleMode, selectedChain]);

  const sendTransactionReceipt = useCallback(
    async (receipt: TransactionReceiptRequest) => {
      try {
        const response = await authFetch('/api/notifications/tx-receipt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(receipt),
        });
        const result = await readApiJson<TransactionReceiptResponse>(
          response,
          '/api/notifications/tx-receipt'
        );
        if (result.sent) {
          const email = result.recipientEmail || authUserEmail || 'configured alert address';
          setReceiptNotice({ kind: 'sent', message: `Receipt emailed to ${email}` });
        } else if (result.queued) {
          setReceiptNotice({
            kind: 'queued',
            message: result.reason
              ? `Receipt queued · ${result.reason}`
              : 'Receipt queued for email delivery',
          });
        } else {
          setReceiptNotice({
            kind: 'error',
            message: result.reason || 'Receipt email could not be sent',
          });
        }
      } catch (error) {
        setReceiptNotice({
          kind: 'error',
          message: error instanceof Error ? `Receipt not sent · ${error.message}` : 'Receipt not sent',
        });
      }
    },
    [authUserEmail]
  );

  const sendTestReceipt = async () => {
    setTestReceiptStatus('sending');
    setTestReceiptMessage('');
    try {
      const idToken = await getFirebaseIdToken();
      if (!idToken) {
        throw new Error('Your Google sign-in session is unavailable. Sign in again and retry.');
      }

      const response = await fetch('/api/notifications/tx-receipt', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: 'withdrawal',
          chainName: 'Sepolia',
          chainId: 11155111,
          asset: 'ETH',
          amount: '0.0150',
          usdValue: 48.5,
          executorAddress: '0x275F6B0bbd83cb2B27dd39212aD3e2cA8a8A3676',
          walletAddress: '0x2aaF0720000000000000000000000006F1dd7fb4',
          txHash: '0x0000000000000000000000000000000000000000000000000000000000000001',
          isTest: true,
          explorerUrl: 'https://sepolia.etherscan.io',
          recipientEmail: authUserEmail,
          timestamp: Date.now(),
        }),
      });
      const result = await readApiJson<TransactionReceiptResponse>(
        response,
        '/api/notifications/tx-receipt'
      );
      if (!result.sent) {
        throw new Error(result.reason || 'Test receipt was not delivered.');
      }
      const email = result.recipientEmail || authUserEmail || 'configured alert address';
      setTestReceiptStatus('sent');
      setTestReceiptMessage(`Receipt sent to ${email}`);
    } catch (error) {
      setTestReceiptStatus('error');
      setTestReceiptMessage(
        error instanceof Error ? error.message : 'Test receipt could not be sent.'
      );
    }
  };

  const handleTestReceiptClick = () => {
    if (!isSignedIn) {
      if (onRequestAuth) {
        onRequestAuth();
      } else {
        setTestReceiptStatus('error');
        setTestReceiptMessage('Sign in with Google first to send test receipt.');
      }
      return;
    }
    void sendTestReceipt();
  };

  useEffect(() => {
    if (sampleMode) {
      setExecutorBalanceReport(null);
      setExecutorBalanceError(null);
      return;
    }

    void refreshExecutorBalance();
    const intervalId = window.setInterval(() => {
      void refreshExecutorBalance();
    }, 30_000);
    return () => window.clearInterval(intervalId);
  }, [refreshExecutorBalance, sampleMode]);

  useEffect(() => {
    if (!wallet.connected || !wallet.address || !liveBalance) {
      depositSnapshotsRef.current = { walletAddress: null, balances: new Map() };
      return;
    }

    const previous = depositSnapshotsRef.current;
    const currentAddress = wallet.address.toLowerCase();
    const validBalances = liveBalance.chains.filter((chain) => chain.status === 'ok');
    if (previous.walletAddress !== currentAddress) {
      const initialBalances = new Map<string, DepositBalanceSnapshot>();
      for (const chain of validBalances) {
        initialBalances.set(`${chain.chainIdNum}`, {
          nativeBalance: chain.nativeBalance,
          nativeBalanceRaw: chain.nativeBalanceRaw,
          usdcBalance: chain.usdcBalance,
          usdcBalanceRaw: chain.usdcBalanceRaw,
          usdcDecimals: chain.usdcDecimals,
        });
      }
      depositSnapshotsRef.current = {
        walletAddress: currentAddress,
        balances: initialBalances,
      };
      return;
    }

    const nextBalances = new Map(previous.balances);
    const detectedDeposits: TransactionReceiptRequest[] = [];
    const observedAt = liveBalance.updatedAt || Date.now();
    for (const chain of validBalances) {
      const chainKey = `${chain.chainIdNum}`;
      const oldBalance = nextBalances.get(chainKey);
      nextBalances.set(chainKey, {
        nativeBalance: chain.nativeBalance,
        nativeBalanceRaw: chain.nativeBalanceRaw,
        usdcBalance: chain.usdcBalance,
        usdcBalanceRaw: chain.usdcBalanceRaw,
        usdcDecimals: chain.usdcDecimals,
      });
      if (!oldBalance) continue;

      const pendingNativeSweep = pendingSweepCreditsRef.current.get(`${chain.chainIdNum}:ETH`);
      const nativeDeltaWei =
        chain.nativeBalanceRaw &&
        oldBalance.nativeBalanceRaw &&
        /^\d+$/.test(chain.nativeBalanceRaw) &&
        /^\d+$/.test(oldBalance.nativeBalanceRaw)
          ? BigInt(chain.nativeBalanceRaw) - BigInt(oldBalance.nativeBalanceRaw)
          : null;
      const nativeAmount =
        nativeDeltaWei !== null && nativeDeltaWei > 0n
          ? ethers.formatEther(nativeDeltaWei)
          : '';
      const nativeDelta =
        nativeDeltaWei !== null
          ? nativeDeltaWei > 0n
            ? Number(nativeAmount)
            : 0
          : chain.nativeBalance - oldBalance.nativeBalance;
      const nativeSweepMatches =
        pendingNativeSweep &&
        observedAt - pendingNativeSweep.createdAt < 120_000 &&
        nativeDelta > 0 &&
        nativeDelta >= pendingNativeSweep.amount * 0.9 &&
        nativeDelta <= pendingNativeSweep.amount * 1.1;
      if (chain.nativeSymbol === 'ETH' && nativeDelta > 0.00000001 && !nativeSweepMatches) {
        const amount =
          nativeAmount || nativeDelta.toFixed(8).replace(/\.?0+$/, '');
        detectedDeposits.push({
          type: 'deposit',
          chainName: chain.chainName,
          chainId: chain.chainIdNum,
          asset: 'ETH',
          amount,
          usdValue: Number((nativeDelta * chain.nativePriceUsd).toFixed(2)),
          executorAddress: '',
          walletAddress: wallet.address,
          txHash: '',
          explorerUrl: '',
          recipientEmail: authUserEmail,
          timestamp: observedAt,
        });
      }
      if (nativeSweepMatches) {
        pendingSweepCreditsRef.current.delete(`${chain.chainIdNum}:ETH`);
      }

      const pendingUsdcSweep = pendingSweepCreditsRef.current.get(`${chain.chainIdNum}:USDC`);
      const usdcDecimals = chain.usdcDecimals ?? oldBalance.usdcDecimals ?? 6;
      const usdcDeltaRaw =
        chain.usdcBalanceRaw &&
        oldBalance.usdcBalanceRaw &&
        /^\d+$/.test(chain.usdcBalanceRaw) &&
        /^\d+$/.test(oldBalance.usdcBalanceRaw)
          ? BigInt(chain.usdcBalanceRaw) - BigInt(oldBalance.usdcBalanceRaw)
          : null;
      const usdcAmount =
        usdcDeltaRaw !== null && usdcDeltaRaw > 0n
          ? ethers.formatUnits(usdcDeltaRaw, usdcDecimals)
          : '';
      const usdcDelta =
        usdcDeltaRaw !== null
          ? usdcDeltaRaw > 0n
            ? Number(usdcAmount)
            : 0
          : chain.usdcBalance - oldBalance.usdcBalance;
      const usdcSweepMatches =
        pendingUsdcSweep &&
        observedAt - pendingUsdcSweep.createdAt < 120_000 &&
        usdcDelta > 0 &&
        usdcDelta >= pendingUsdcSweep.amount * 0.9 &&
        usdcDelta <= pendingUsdcSweep.amount * 1.1;
      if (usdcDelta > 0.0001 && !usdcSweepMatches) {
        const amount =
          usdcAmount || usdcDelta.toFixed(usdcDecimals).replace(/\.?0+$/, '');
        detectedDeposits.push({
          type: 'deposit',
          chainName: chain.chainName,
          chainId: chain.chainIdNum,
          asset: 'USDC',
          amount,
          usdValue: Number(usdcDelta.toFixed(2)),
          executorAddress: '',
          walletAddress: wallet.address,
          txHash: '',
          explorerUrl: '',
          recipientEmail: authUserEmail,
          timestamp: observedAt,
        });
      }
      if (usdcSweepMatches) {
        pendingSweepCreditsRef.current.delete(`${chain.chainIdNum}:USDC`);
      }
    }
    depositSnapshotsRef.current = {
      walletAddress: currentAddress,
      balances: nextBalances,
    };
    for (const deposit of detectedDeposits) {
      void sendTransactionReceipt(deposit);
    }
    for (const [key, pending] of pendingSweepCreditsRef.current) {
      if (observedAt - pending.createdAt >= 120_000) {
        pendingSweepCreditsRef.current.delete(key);
      }
    }
  }, [authUserEmail, liveBalance, sendTransactionReceipt, wallet.address, wallet.connected]);

  const sampleBalances: Record<'ethereum' | 'arbitrum' | 'base' | 'ethereum_sepolia' | 'base_sepolia', { eth: number; usdc: number }> = {
    ethereum: { eth: 0.1597, usdc: 125 },
    arbitrum: { eth: 0.1279, usdc: 0 },
    base: { eth: 0.0002, usdc: 45 },
    ethereum_sepolia: { eth: 0.0460, usdc: 0 },
    base_sepolia: { eth: 0.0100, usdc: 0 },
  };

  const selectedChainTelemetryForPct = chains.find((c) => c.chainId === selectedChain);
  const isExecutorReportMatch = Boolean(
    executorBalanceReport &&
      executorBalanceReport.chainId === selectedChain &&
      executorBalanceReport.executorAddress.toLowerCase() === executorAddressForSelectedChain.toLowerCase()
  );
  const matchedExecutorUsdc = isExecutorReportMatch
    ? executorBalanceReport?.tokens.find((t) => t.symbol.toUpperCase() === 'USDC')?.balanceNum ?? 0
    : 0;
  const maxWithdrawAmount = sampleMode
    ? asset === 'ETH'
      ? sampleBalances[selectedChain].eth
      : sampleBalances[selectedChain].usdc
    : asset === 'ETH'
      ? isExecutorReportMatch
        ? executorBalanceReport?.nativeBalance ?? 0
        : liveBalance?.chains.find((c) => c.chainId === selectedChain)?.nativeBalance ?? 0
      : isExecutorReportMatch
        ? matchedExecutorUsdc
        : liveBalance?.chains.find((c) => c.chainId === selectedChain)?.usdcBalance ?? 0;

  const chainRows = useMemo(() => {
    if (sampleMode) {
      return [
        { chain: 'Ethereum', native: '0.0412 ETH', usdc: '125.00', profit: '$507.20', value: '$588.96', highlight: true },
        { chain: 'Arbitrum', native: '0.0150 ETH', usdc: '0.00', profit: '$210.35', value: '$210.35', highlight: true },
        { chain: 'Base', native: '0.0080 ETH', usdc: '45.00', profit: '$0.00', value: '$56.78', highlight: false },
        { chain: 'Optimism', native: '0.0100 ETH', usdc: '0.00', profit: '$0.00', value: '$0.00', highlight: false },
        { chain: 'Polygon', native: '12.4000 POL', usdc: '0.00', profit: '$0.00', value: '$46.45', highlight: false },
        { chain: 'Avalanche', native: '0.5000 AVAX', usdc: '0.00', profit: '$0.00', value: '$0.00', highlight: false },
      ];
    }
    const targetChains = ['ethereum', 'arbitrum', 'base', 'ethereum_sepolia', 'base_sepolia', 'optimism'] as const;
    return targetChains.map((cKey) => {
      const liveChain = liveBalance?.chains.find((c) => c.chainId === cKey);
      const execMatches =
        executorBalanceReport &&
        executorBalanceReport.chainId === cKey &&
        executorBalanceReport.executorAddress.toLowerCase() ===
          (cKey === 'ethereum' || cKey === 'arbitrum' || cKey === 'base' || cKey === 'ethereum_sepolia' || cKey === 'base_sepolia'
            ? getExecutorAddress(cKey).toLowerCase()
            : '');
      const execUsd =
        execMatches && executorBalanceReport
          ? executorBalanceReport.nativeBalanceUsd +
            executorBalanceReport.tokens.reduce((sum, t) => sum + (t.usdValue ?? 0), 0)
          : 0;
      const label = cKey === 'ethereum_sepolia' ? 'Ethereum Sepolia' : cKey === 'base_sepolia' ? 'Base Sepolia' : cKey.charAt(0).toUpperCase() + cKey.slice(1);
      return {
        chain: label,
        native: liveChain ? `${liveChain.nativeBalance.toFixed(4)} ${liveChain.nativeSymbol}` : '0.0000 ETH',
        usdc: liveChain ? liveChain.usdcBalance.toFixed(2) : '0.00',
        profit: `$${execUsd.toFixed(2)}`,
        value: liveChain ? `$${liveChain.totalUsd.toFixed(2)}` : '$0.00',
        highlight: execUsd > 0,
      };
    });
  }, [sampleMode, liveBalance, executorBalanceReport, getExecutorAddress]);

  const copyAddress = async () => {
    await navigator.clipboard?.writeText(address);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const selectPercent = (percent: '25%' | '50%' | '75%' | 'Max') => {
    const ratio = percent === '25%' ? 0.25 : percent === '50%' ? 0.5 : percent === '75%' ? 0.75 : 1;
    const computed = maxWithdrawAmount * ratio;
    const decimals = asset === 'ETH' ? 4 : 2;
    setAmount(computed.toFixed(decimals));
    setReviewed(false);
    setWithdrawalNotice(null);
  };

  const reviewWithdrawal = async () => {
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setWithdrawalNotice({ kind: 'error', message: 'Enter a valid withdrawal amount greater than 0.' });
      return;
    }
    setReviewing(true);
    setReviewed(false);
    setWithdrawalNotice(null);
    try {
      const chainIdNum =
        selectedChain === 'ethereum' ? 1 :
        selectedChain === 'arbitrum' ? 42161 :
        selectedChain === 'base' ? 8453 :
        selectedChain === 'ethereum_sepolia' ? 11155111 : 84532;
      const usdcAddresses: Record<typeof selectedChain, string> = {
        ethereum: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        arbitrum: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
        base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bDa02913',
        ethereum_sepolia: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
        base_sepolia: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      };
      const dryRunOnly = sampleMode || !isLiveMode || emergencyPaused || !wallet.connected;
      const receipt = await sweepExecutorProfit({
        chainId: selectedChain,
        chainIdNum,
        executorAddress: getExecutorAddress(selectedChain),
        recipientAddress: wallet.address ?? '0x2aaF3c91d27fB4912F7000000000000000007fB4',
        kind: asset === 'ETH' ? 'native' : 'token',
        tokenAddress: asset === 'USDC' ? usdcAddresses[selectedChain] : undefined,
        assetSymbol: asset,
        dryRunOnly,
      });
      setReviewed(true);
      setWithdrawalNotice({
        kind: receipt.status === 'confirmed' ? 'success' : 'info',
        message: dryRunOnly
          ? `Prepared ${numericAmount} ${asset} ${asset === 'ETH' ? 'sweepETH' : 'sweepToken'} dry-run from ${selectedChain} executor (${receipt.detail}).${selectedChainTelemetryForPct ? ` Est. gas ~$${(95_000 * selectedChainTelemetryForPct.totalGasGwei * 1e-9 * (selectedChainTelemetryForPct.nativePriceUsd || 3000)).toFixed(2)}.` : ''}`
          : receipt.detail,
      });
    } catch (err) {
      setWithdrawalNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to prepare withdrawal.',
      });
    } finally {
      setReviewing(false);
    }
  };

  const selectedChainTelemetry = chains.find((chain) => chain.chainId === selectedChain);
  const isExecutorReportCurrent = Boolean(
    executorBalanceReport &&
      executorBalanceReport.chainId === selectedChain &&
      executorBalanceReport.executorAddress.toLowerCase() ===
        executorAddressForSelectedChain.toLowerCase() &&
      Date.now() - executorBalanceReport.updatedAt < 60_000
  );
  const currentExecutorBalanceReport = isExecutorReportCurrent ? executorBalanceReport : null;
  const nativePriceUsd = selectedChainTelemetry?.nativePriceUsd ?? 0;
  const estimatedSweepGasUsd =
    selectedChainTelemetry &&
    Number.isFinite(selectedChainTelemetry.totalGasGwei) &&
    selectedChainTelemetry.totalGasGwei > 0 &&
    nativePriceUsd > 0
      ? (95_000 * selectedChainTelemetry.totalGasGwei * 1e-9 * nativePriceUsd)
      : Number.POSITIVE_INFINITY;
  const sampleExecutorProfitUsd =
    selectedChain === 'ethereum' ? 507.2 : selectedChain === 'arbitrum' ? 210.35 : 0;
  const usdcExecutorBalance =
    currentExecutorBalanceReport?.tokens.find((token) => token.symbol.toUpperCase() === 'USDC') ?? null;
  const executorBalanceUsd = sampleMode
    ? autoSweepAsset === 'ETH'
      ? sampleExecutorProfitUsd
      : Math.min(sampleExecutorProfitUsd, 125)
    : autoSweepAsset === 'ETH'
      ? currentExecutorBalanceReport?.nativeBalanceUsd ?? 0
      : usdcExecutorBalance?.usdValue ?? 0;
  const executorBalanceNative = sampleMode
    ? autoSweepAsset === 'ETH'
      ? sampleExecutorProfitUsd / (nativePriceUsd > 0 ? nativePriceUsd : 3180)
      : Math.min(sampleExecutorProfitUsd, 125)
    : autoSweepAsset === 'ETH'
      ? currentExecutorBalanceReport?.nativeBalance ?? 0
      : usdcExecutorBalance?.balanceNum ?? 0;
  const sweepEvaluation = evaluateAutoSweep({
    enabled: autoSweepEnabled,
    asset: autoSweepAsset,
    executorBalanceUsd,
    executorBalanceNative,
    minThresholdUsd: autoSweepThresholdUsd,
    estimatedSweepGasUsd,
    isLiveMode,
    emergencyPaused,
  });
  const previewEvaluation = sampleMode
    ? evaluateAutoSweep({
        enabled: true,
        asset: autoSweepAsset,
        executorBalanceUsd,
        executorBalanceNative,
        minThresholdUsd: autoSweepThresholdUsd,
        estimatedSweepGasUsd,
        isLiveMode: true,
        emergencyPaused: false,
      })
    : null;
  const hasLiveExecutor = Boolean(
    currentExecutorBalanceReport?.isValidFormat &&
      currentExecutorBalanceReport.hasCode &&
      !currentExecutorBalanceReport.isBurnOrZero
  );
  const canQueueSweep =
    sweepEvaluation.shouldTrigger &&
    !sampleMode &&
    hasLiveExecutor &&
    wallet.connected &&
    Boolean(wallet.address);

  const queueAutoSweep = async () => {
    const reevaluated = evaluateAutoSweep({
      enabled: autoSweepEnabled,
      asset: autoSweepAsset,
      executorBalanceUsd,
      executorBalanceNative,
      minThresholdUsd: autoSweepThresholdUsd,
      estimatedSweepGasUsd,
      isLiveMode,
      emergencyPaused,
    });
    if (!reevaluated.shouldTrigger || !canQueueSweep || !wallet.address) {
      setAutoSweepMessage(
        emergencyPaused
          ? 'Sweep blocked by the kill switch.'
          : !isLiveMode
            ? 'Switch to live mode to submit a real sweep.'
            : sampleMode
              ? 'Sample balances are preview-only.'
              : !hasLiveExecutor
                ? 'A deployed executor contract is required.'
                : reevaluated.reason
      );
      return;
    }

    setAutoSweepBusy(true);
    setAutoSweepMessage(null);
    try {
      const chainIdNum =
        selectedChain === 'ethereum' ? 1 :
        selectedChain === 'arbitrum' ? 42161 :
        selectedChain === 'base' ? 8453 :
        selectedChain === 'ethereum_sepolia' ? 11155111 : 84532;
      const usdcAddresses: Record<typeof selectedChain, string> = {
        ethereum: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        arbitrum: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
        base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bDa02913',
        ethereum_sepolia: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
        base_sepolia: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      };
      const amountForReceipt =
        autoSweepAsset === 'ETH'
          ? ethers.formatEther(BigInt(currentExecutorBalanceReport?.nativeBalanceRaw ?? '0'))
          : usdcExecutorBalance?.formattedBalance ?? '0';
      const sweepCreditKey = `${chainIdNum}:${autoSweepAsset}`;
      pendingSweepCreditsRef.current.set(sweepCreditKey, {
        amount: Number(amountForReceipt),
        createdAt: Date.now(),
      });
      const receipt = await sweepExecutorProfit({
        chainId: selectedChain,
        chainIdNum,
        executorAddress: executorAddressForSelectedChain,
        recipientAddress: wallet.address,
        kind: autoSweepAsset === 'ETH' ? 'native' : 'token',
        tokenAddress: autoSweepAsset === 'USDC' ? usdcAddresses[selectedChain] : undefined,
        assetSymbol: autoSweepAsset,
        dryRunOnly: false,
      });
      setAutoSweepMessage(receipt.detail);
      if (receipt.status === 'confirmed') {
        void sendTransactionReceipt({
          type: 'withdrawal',
          chainName: currentExecutorBalanceReport?.chainName ?? selectedChain,
          chainId: chainIdNum,
          asset: autoSweepAsset,
          amount: amountForReceipt,
          usdValue: executorBalanceUsd,
          executorAddress: executorAddressForSelectedChain,
          walletAddress: wallet.address,
          txHash: receipt.txHash,
          explorerUrl: receipt.explorerUrl ?? '',
          recipientEmail: authUserEmail,
          timestamp: receipt.timestamp,
        });
        await refreshExecutorBalance();
      } else {
        pendingSweepCreditsRef.current.delete(sweepCreditKey);
      }
    } catch (error) {
      const chainIdNum = selectedChain === 'ethereum' ? 1 : selectedChain === 'arbitrum' ? 42161 : selectedChain === 'base' ? 8453 : selectedChain === 'ethereum_sepolia' ? 11155111 : 84532;
      pendingSweepCreditsRef.current.delete(`${chainIdNum}:${autoSweepAsset}`);
      setAutoSweepMessage(error instanceof Error ? error.message : 'Sweep transaction failed');
    } finally {
      setAutoSweepBusy(false);
    }
  };

  const dryRunPnl = dryRunLedger.netPnlUsd || 650.20;
  const autoSweepStatus = emergencyPaused
    ? 'Paused by Kill switch'
    : sampleMode || !isLiveMode
      ? 'Simulated preview'
      : !autoSweepEnabled
        ? 'Disabled'
        : hasLiveExecutor
          ? 'Armed · Monitoring executor'
          : 'Executor unavailable';

  return (
    <div className="font-mono text-[11px] text-slate-300">
      <div className="mb-3 flex items-start justify-between gap-4">
        <div>
          <h1 className="font-sans text-lg font-semibold text-slate-100">Wallet &amp; Funds</h1>
          <p className="mt-0.5 text-[10px] text-slate-500">Your connected wallet, what each executor holds, and moving real profit out.</p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-[9px] text-slate-400">
          <button type="button" onClick={() => setSampleMode((value) => !value)} className={`h-4 w-8 rounded-full p-0.5 cursor-pointer ${sampleMode ? 'bg-gradient-to-r from-red-500 via-amber-400 to-emerald-500' : 'bg-slate-700'}`}>
            <span className={`block h-3 w-3 rounded-full bg-white transition ${sampleMode ? 'translate-x-4' : ''}`} />
          </button>
          Preview with sample funds
        </label>
      </div>

      <TradeWorkflowPrompts
        currentStep="withdraw"
        onNavigateStep={onNavigateWorkflowStep}
        onOpenFullGuide={onOpenFullGuide}
      />

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-8">
          <section className="rounded-md border border-slate-800 bg-[#0F1622] p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-slate-700 font-sans text-sm font-bold text-slate-100">
                  {(wallet.walletName?.[0] ?? 'R').toUpperCase()}
                </span>
                <div>
                  <div className="text-slate-100">
                    {wallet.connected ? wallet.walletName || 'Connected Wallet' : 'Sample Wallet Preview'}{' '}
                    <span className={`ml-1 rounded border px-1.5 py-0.5 text-[8px] ${wallet.connected ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'}`}>
                      {wallet.connected ? '● Connected' : '○ Disconnected'}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[9px] text-slate-500">{displayAddress}</div>
                </div>
              </div>
              <div className="flex gap-1.5">
                <button type="button" onClick={() => void copyAddress()} className="rounded border border-slate-800 px-2 py-1.5 text-[9px] text-slate-300 hover:border-slate-700 cursor-pointer"><Copy className="mr-1 inline h-3 w-3" />{copied ? 'Copied' : 'Copy address'}</button>
                <a href={`https://etherscan.io/address/${address}`} target="_blank" rel="noreferrer" className="rounded border border-slate-800 px-2 py-1.5 text-[9px] text-slate-300 hover:border-slate-700">Explorer <ExternalLink className="inline h-3 w-3" /></a>
                <button type="button" onClick={wallet.connected ? onDisconnect : onConnect} className="rounded border border-slate-800 px-2 py-1.5 text-[9px] text-slate-200 hover:border-amber-400/60 cursor-pointer">{wallet.connected ? 'Disconnect' : 'Connect'}</button>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-3 divide-x divide-slate-800 border-t border-slate-800 pt-3">
              <div><span className="text-[9px] text-slate-500">Network</span><span className="mt-1 block text-slate-300">{wallet.connected && liveBalance?.activeChain ? liveBalance.activeChain.chainName : 'Ethereum Mainnet'}</span></div>
              <div className="pl-3"><span className="text-[9px] text-slate-500">Total across chains</span><span className="mt-1 block text-slate-100">{sampleMode ? '$588.96' : liveBalance ? `$${liveBalance.totalPortfolioUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '$0.00'}</span></div>
              <div className="pl-3"><span className="text-[9px] text-slate-500">Gas for live trading</span><span className="mt-1 block text-emerald-400">{sampleMode ? 'Ready on 4 chains' : liveBalance ? `Ready on ${liveBalance.chains.filter((c) => c.nativeBalance > 0).length} chains` : 'Connect wallet'}</span></div>
            </div>
          </section>

          <section className="rounded-md border border-slate-800 bg-[#0F1622]">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
              <div><span className="font-sans text-xs font-semibold text-slate-200">Balances by chain</span><span className="ml-2 text-[9px] text-slate-500">wallet + executor</span></div>
              <button type="button" onClick={() => void refreshExecutorBalance()} disabled={executorBalanceLoading || sampleMode} className="flex items-center gap-1 text-[9px] text-slate-400 hover:text-slate-200 disabled:opacity-40 cursor-pointer"><RefreshCw className={`h-3 w-3 ${executorBalanceLoading ? 'animate-spin' : ''}`} />Refresh</button>
            </div>
            <div className="grid grid-cols-[1.2fr_1fr_1fr_1.2fr_.7fr] px-3 py-2 text-[8px] text-slate-500">
              <span>CHAIN</span><span>WALLET NATIVE</span><span>WALLET USDC</span><span>EXECUTOR PROFIT</span><span>VALUE</span>
            </div>
            {chainRows.map((row) => (
              <div key={row.chain} className="grid grid-cols-[1.2fr_1fr_1fr_1.2fr_.7fr] border-t border-slate-800/70 px-3 py-2 text-[9px]">
                <span className="text-slate-300">{row.chain}</span>
                <span>{row.native}</span>
                <span>{row.usdc}</span>
                <span className={row.highlight ? 'text-emerald-300' : 'text-slate-500'}>{row.profit}</span>
                <span>{row.value}</span>
              </div>
            ))}
            <div className="border-t border-slate-800 px-3 py-2 text-[9px] text-slate-500">
              Dry-run P&amp;L ({dryRunPnl >= 0 ? '+' : '-'}${Math.abs(dryRunPnl).toFixed(2)} <span className="text-amber-300">SIM</span>) is simulated and never appears here. Only real on-chain funds are shown.
            </div>
          </section>

          <section className="rounded-md border border-slate-800 bg-[#0F1622] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-sans text-xs font-semibold text-slate-200">Executor contracts</span>
              <button
                type="button"
                onClick={() => onManageExecutors?.(selectedChain)}
                className="rounded border border-amber-400/40 bg-amber-400/10 px-2 py-1 text-[9px] text-amber-300 hover:bg-amber-400/20 cursor-pointer"
              >
                Manage executors
              </button>
            </div>
            {(['ethereum', 'arbitrum', 'base', 'ethereum_sepolia', 'base_sepolia'] as const).map((chKey) => {
              const addr = getExecutorAddress(chKey);
              const label = chKey === 'ethereum' ? 'Ethereum' : chKey === 'arbitrum' ? 'Arbitrum' : chKey === 'base' ? 'Base' : chKey === 'ethereum_sepolia' ? 'Sepolia' : 'Base Sepolia';
              const isConfigured = /^0x[0-9a-fA-F]{40}$/.test(addr) && !/^0x0+$/i.test(addr) && !addr.toLowerCase().endsWith('dead');
              return (
                <div key={chKey} className="grid grid-cols-[1.2fr_1.3fr_1fr] border-t border-slate-800 py-2">
                  <span className="text-slate-300">{label}</span>
                  <span className="text-slate-400">{addr ? `${addr.slice(0, 8)}…${addr.slice(-6)}` : 'Not set'}</span>
                  <span className={`text-right ${isLiveMode && isConfigured ? 'text-emerald-400' : 'text-slate-400'}`}>
                    {isLiveMode && isConfigured ? 'Configured · Live' : 'Simulation mode'}
                  </span>
                </div>
              );
            })}
            <div className="border-t border-slate-800 pt-2 text-[9px] text-slate-500">Owner: your wallet ({allowlistedAddress})</div>
          </section>
        </div>

        <aside className="h-fit rounded-md border border-slate-800 bg-[#0F1622] p-3 lg:col-span-4">
          <div className="mb-3 flex items-center justify-between"><span className="font-sans text-xs font-semibold text-slate-200">Withdraw profits</span>{sampleMode && <span className="rounded bg-amber-400/10 px-1.5 py-0.5 text-[8px] text-amber-300">SAMPLE</span>}</div>
          <div className="text-[9px] text-slate-500">1 · From executor</div>
          <div className="mt-1 grid grid-cols-3 gap-1">
            {([
              ['ethereum', 'Ethereum', '0.1597 ETH', '125 USDC'],
              ['arbitrum', 'Arbitrum', '0.1279 ETH', '0 USDC'],
              ['base', 'Base', '0.0002 ETH', '45 USDC'],
              ['ethereum_sepolia', 'Sepolia', '0.0460 ETH', '0 USDC'],
              ['base_sepolia', 'Base Sepolia', '0.0100 ETH', '0 USDC'],
            ] as const).map(([key, label, sampleEth, sampleUsdc]) => {
              const liveMatch =
                !sampleMode && executorBalanceReport?.chainId === key ? executorBalanceReport : null;
              const liveEthText = liveMatch
                ? `${liveMatch.nativeBalance.toFixed(4)} ETH`
                : `${(liveBalance?.chains.find((c) => c.chainId === key)?.nativeBalance ?? 0).toFixed(4)} ETH`;
              const liveUsdcText = liveMatch
                ? `${(liveMatch.tokens.find((t) => t.symbol.toUpperCase() === 'USDC')?.balanceNum ?? 0).toFixed(2)} USDC`
                : `${(liveBalance?.chains.find((c) => c.chainId === key)?.usdcBalance ?? 0).toFixed(2)} USDC`;
              return (
                <button key={key} type="button" onClick={() => { setSelectedChain(key); setReviewed(false); setWithdrawalNotice(null); }} className={`rounded border px-2 py-2 text-left cursor-pointer ${selectedChain === key ? 'vektor-tricolor-pill border-amber-400/60' : 'border-slate-800 hover:border-slate-700'}`}>
                  <span className="block text-[9px] text-slate-200">{label}</span>
                  <span className="text-[8px] text-slate-500">{asset === 'ETH' ? (sampleMode ? sampleEth : liveEthText) : (sampleMode ? sampleUsdc : liveUsdcText)}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-3 text-[9px] text-slate-500">2 · Amount</div>
          <div className="mt-1 flex items-center rounded border border-slate-800 bg-[#090D16] px-2">
            <input value={amount} onChange={(event) => { setAmount(event.target.value); setReviewed(false); }} className="w-full bg-transparent py-2 text-slate-100 outline-none" />
            <div className="flex">
              <button type="button" onClick={() => { setAsset('ETH'); setReviewed(false); }} className={`border-l border-slate-800 px-2 py-1 cursor-pointer ${asset === 'ETH' ? 'text-amber-300 font-semibold' : 'text-slate-500'}`}>ETH</button>
              <button type="button" onClick={() => { setAsset('USDC'); setReviewed(false); }} className={`px-2 py-1 cursor-pointer ${asset === 'USDC' ? 'text-emerald-300 font-semibold' : 'text-slate-500'}`}>USDC</button>
            </div>
          </div>
          <div className="mt-1.5 grid grid-cols-4 gap-1">
            {(['25%', '50%', '75%', 'Max'] as const).map((percent) => <button key={percent} type="button" onClick={() => selectPercent(percent)} className="rounded border border-slate-800 py-1 text-[8px] text-slate-300 hover:border-amber-400/60 cursor-pointer">{percent}</button>)}
          </div>

          <div className="mt-3 text-[9px] text-slate-500">3 · To</div>
          <div className="mt-1 rounded border border-slate-800 bg-[#090D16] px-2 py-2">
            <div className="flex items-center gap-2"><Wallet className="h-3.5 w-3.5 text-slate-500" /><span>{allowlistedAddress}</span></div>
            <div className="mt-1 text-[8px] text-slate-500">Connected wallet · only allowlisted address</div>
          </div>

          <div className="mt-2 flex justify-between text-[9px]"><span className="text-slate-500">Network fee</span><span className="text-slate-300">~0.0002 ETH</span></div>
          <div className="mt-1 flex justify-between text-[9px]"><span className="text-slate-500">You receive</span><span className="text-slate-100">{amount} {asset}</span></div>
          <button type="button" onClick={() => void reviewWithdrawal()} disabled={reviewing} className="mt-3 h-9 w-full rounded vektor-tricolor-btn font-sans text-xs disabled:opacity-50 cursor-pointer">
            {reviewing ? 'Preparing withdrawal...' : reviewed ? 'Withdrawal prepared ✓' : 'Review withdrawal'}
          </button>
          {withdrawalNotice && (
            <div
              role={withdrawalNotice.kind === 'error' ? 'alert' : 'status'}
              className={`mt-2 rounded border px-2 py-1.5 text-[9px] ${
                withdrawalNotice.kind === 'error'
                  ? 'border-red-500/30 bg-red-500/10 text-red-300'
                  : withdrawalNotice.kind === 'success'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              }`}
            >
              {withdrawalNotice.message}
            </div>
          )}

          <div className="mt-3 border-t border-slate-800 pt-2">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="font-sans text-[10px] text-slate-300">Recent activity</span>
              <button
                type="button"
                onClick={handleTestReceiptClick}
                disabled={testReceiptStatus === 'sending'}
                className="rounded border border-slate-700 bg-[#111724] px-1.5 py-1 text-[8px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"
              >
                Send test receipt
              </button>
            </div>
            <div className="flex justify-between text-[8px] text-slate-600"><span>Deposit · Ethereum</span><span>+0.1598 ETH</span></div>
            <div className="mt-1 flex justify-between text-[8px] text-slate-600"><span>Withdrawal · Arbitrum</span><span>-0.0500 ETH</span></div>
            {testReceiptStatus !== 'idle' && (
              <div
                role={testReceiptStatus === 'error' ? 'alert' : 'status'}
                className={`mt-2 inline-flex max-w-full rounded border px-1.5 py-1 text-[8px] ${
                  testReceiptStatus === 'sent'
                    ? 'border-emerald-500/25 bg-emerald-500/5 text-emerald-300'
                    : testReceiptStatus === 'sending'
                      ? 'border-amber-500/25 bg-amber-500/5 text-amber-300'
                      : 'border-rose-500/25 bg-rose-500/5 text-rose-300'
                }`}
              >
                {testReceiptStatus === 'sending' ? 'Sending...' : testReceiptMessage}
              </div>
            )}
            {receiptNotice && (
              <div
                role={receiptNotice.kind === 'error' ? 'alert' : 'status'}
                className={`mt-2 inline-flex max-w-full rounded border px-1.5 py-1 text-[8px] ${
                  receiptNotice.kind === 'sent'
                    ? 'border-emerald-500/25 bg-emerald-500/5 text-emerald-300'
                    : receiptNotice.kind === 'queued'
                      ? 'border-amber-500/25 bg-amber-500/5 text-amber-300'
                      : 'border-rose-500/25 bg-rose-500/5 text-rose-300'
                }`}
              >
                {receiptNotice.message}
              </div>
            )}
          </div>

          <section className="mt-3 border-t border-slate-800 pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-sans text-[10px] font-semibold text-slate-200">Auto-sweep rules</span>
              <span className={`rounded border px-1.5 py-0.5 text-[8px] ${
                emergencyPaused
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                  : autoSweepStatus === 'Armed · Monitoring executor'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              }`}>{autoSweepStatus}</span>
            </div>
            <label className="mt-2 flex items-center justify-between gap-2 text-[9px] text-slate-400">
              <span>Auto-sweep enabled</span>
              <button
                type="button"
                role="switch"
                aria-checked={autoSweepEnabled}
                onClick={() => setAutoSweepEnabled((enabled) => !enabled)}
                className={`h-4 w-8 rounded-full p-0.5 cursor-pointer ${autoSweepEnabled ? 'bg-gradient-to-r from-red-500 via-amber-400 to-emerald-500' : 'bg-slate-700'}`}
              >
                <span className={`block h-3 w-3 rounded-full bg-white transition ${autoSweepEnabled ? 'translate-x-4' : ''}`} />
              </button>
            </label>
            <div className="mt-2 grid grid-cols-[1fr_auto] gap-2">
              <label className="text-[8px] text-slate-500">
                Sweep when profit ≥ $
                <input
                  type="number"
                  min="0"
                  value={autoSweepThresholdUsd}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isFinite(value) && value >= 0) setAutoSweepThresholdUsd(value);
                  }}
                  className="mt-1 w-full rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
                />
              </label>
              <label className="text-[8px] text-slate-500">
                Asset
                <select
                  value={autoSweepAsset}
                  onChange={(event) => {
                    if (event.target.value === 'ETH' || event.target.value === 'USDC') {
                      setAutoSweepAsset(event.target.value);
                    }
                  }}
                  className="mt-1 block rounded border border-slate-800 bg-[#090D16] px-2 py-1.5 text-slate-200"
                >
                  <option value="ETH">ETH</option>
                  <option value="USDC">USDC</option>
                </select>
              </label>
            </div>
            <div className="mt-2 text-[8px] text-slate-500">Skips sweep if gas &gt; 5% of profit · Est. gas ${Number.isFinite(estimatedSweepGasUsd) ? estimatedSweepGasUsd.toFixed(2) : '—'}</div>
            <div className="mt-1 flex justify-between text-[8px] text-slate-500">
              <span>{sampleMode ? 'Sample executor profit' : 'Executor profit'}</span>
              <span>{executorBalanceUsd.toFixed(2)} USD · {executorBalanceNative.toFixed(5)} {autoSweepAsset}</span>
            </div>
            <div className="mt-1 flex justify-between text-[8px] text-slate-500">
              <span>Estimated net after gas</span>
              <span>${sweepEvaluation.estimatedNetAfterGasUsd.toFixed(2)}</span>
            </div>
            {!sampleMode && executorBalanceError && <p role="alert" className="mt-1 text-[8px] text-rose-300">{executorBalanceError}</p>}
            {!sampleMode && currentExecutorBalanceReport && !currentExecutorBalanceReport.hasCode && (
              <p className="mt-1 text-[8px] text-amber-300">No deployed executor contract found at this address.</p>
            )}
            {autoSweepMessage && <p role="status" className="mt-1 break-words text-[8px] text-slate-400">{autoSweepMessage}</p>}
            {sampleMode && previewEvaluation?.shouldTrigger && (
              <p className="mt-1 text-[8px] text-amber-300">Preview meets the rule; sample funds cannot be swept.</p>
            )}
            <button
              type="button"
              onClick={() => void queueAutoSweep()}
              disabled={!canQueueSweep || autoSweepBusy}
              className="mt-2 h-8 w-full rounded vektor-tricolor-btn font-sans text-[10px] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              {autoSweepBusy
                ? 'Submitting sweep...'
                : emergencyPaused
                  ? 'Paused by Kill switch'
                  : sampleMode || !isLiveMode
                    ? 'Simulated preview · no transaction'
                    : !wallet.connected
                      ? 'Connect wallet to sweep'
                      : !hasLiveExecutor
                        ? 'Executor unavailable'
                    : !sweepEvaluation.shouldTrigger
                      ? 'Queue sweep now · threshold not met'
                      : `Queue sweep now · ${autoSweepAsset === 'ETH' ? 'sweepETH' : 'sweepToken'}`}
            </button>
          </section>
        </aside>
      </div>
    </div>
  );
}
