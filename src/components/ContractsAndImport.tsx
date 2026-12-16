import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Coins,
  Copy,
  ExternalLink,
  FileCode2,
  FlaskConical,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Upload,
  Wallet,
  XCircle,
} from 'lucide-react';
import type {
  BacktestRequest,
  ChainKey,
  EnvExecutorAddressWarning,
  EnvRpcWarning,
  ExecutorBalancesReport,
  ExecutorDeployArtifactResult,
  ExecutorDeploymentVerifyResult,
  ImportedStrategyConfig,
  MultiChainDeployReadinessItem,
  MultiChainDeployReadinessReport,
} from '../types/arbitrage.ts';
import {
  EXECUTOR_CHAIN_KEYS,
  buildAllSimulationExecutors,
  createSimulatedExecutorAddress,
  parseBulkExecutorAddresses,
  type ExecutorAddressBook,
} from '../lib/executorAddresses.ts';
import { DEAD_BURN_ADDRESS, isZeroOrBurnAddress } from '../lib/addressValidation.ts';
import { readApiJson } from '../lib/apiResponse.ts';
import {
  authFetch,
  deployExecutorWithWallet,
  sweepExecutorProfit,
  type ContractDeployReceipt,
  type ExecutionReceipt,
  type WalletState,
} from '../utils/wallet.ts';

interface ContractsAndImportProps {
  executorAddress: string;
  initialChainId?: ChainKey;
  simExecutorAddresses?: ExecutorAddressBook;
  liveExecutorAddresses?: ExecutorAddressBook;
  envExecutorAddresses?: ExecutorAddressBook;
  envExecutorWarnings?: EnvExecutorAddressWarning[];
  envRpcWarnings?: EnvRpcWarning[];
  onSetChainExecutorAddress?: (
    chainId: ChainKey,
    addr: string,
    mode?: 'simulation' | 'live'
  ) => void;
  onBulkSetChainExecutorAddresses?: (
    updates: ExecutorAddressBook,
    mode?: 'simulation' | 'live'
  ) => void;
  onChangeExecutorAddress: (addr: string) => void;
  onApplyImportedConfig: (config: Partial<BacktestRequest>, executor?: string) => void;
  wallet?: WalletState;
  onConnectWallet?: () => Promise<void>;
  liveExecutionEnabled?: boolean;
  serverLiveAllowed?: boolean;
  executionMode?: 'simulation' | 'live';
  onChangeExecutionMode?: (mode: 'simulation' | 'live') => void;
  onWalletExecuted?: () => void;
  onRequestAuth?: () => void;
}

const REFERENCE_SOLIDITY = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IFlashArbitrageExecutor {
    // LenderType: AaveV3=0, BalancerV2=1, UniswapV3=2.
    function executeFlashArbitrage(
        uint8 lender,
        address asset,
        uint256 amount,
        bytes calldata packedRoute
    ) external returns (uint256 netProfit);

    error UnauthorizedOwner();
    error UnauthorizedCallback(address caller, address expected);
    error InvalidInitiator(address initiator);
    error InactiveFlashLoan();
    error ZeroAmount();
    error InvalidZeroAddress();
    error InvalidArbParams();
    error InvalidPoolAsset(address pool, address asset);
    error ReentrancyBlocked();
    error SafeTransferFailed(address token);
    error SafeApproveFailed(address token, address spender);
    error SafeEthTransferFailed(address to);
    error SwapLegFailed(uint8 legIndex, bytes reason);
    error InsufficientArbitrageProfit(uint256 finalBalance, uint256 requiredAmount);
    error InvalidBatchLength();
    error InvalidHopLength();
    error InvalidHopCount(uint256 hopCount);
    error UnauthorizedSwapCallback(address caller, address expected);
    error InvalidSwapDelta();
    error NativeBuilderTipUnavailable(address asset);
    error BuilderTipPaymentFailed(address coinbase, uint256 amount);
}`;

const DEPLOY_CHAINS: Array<{ id: ChainKey; label: string; chainIdNum: number }> = [
  { id: 'arbitrum', label: 'Arbitrum One', chainIdNum: 42161 },
  { id: 'base', label: 'Base', chainIdNum: 8453 },
  { id: 'base_sepolia', label: 'Base Sepolia', chainIdNum: 84532 },
  { id: 'ethereum', label: 'Ethereum', chainIdNum: 1 },
  { id: 'ethereum_sepolia', label: 'Ethereum Sepolia', chainIdNum: 11155111 },
  { id: 'optimism', label: 'Optimism', chainIdNum: 10 },
  { id: 'polygon', label: 'Polygon PoS', chainIdNum: 137 },
  { id: 'bsc', label: 'BNB Chain', chainIdNum: 56 },
  { id: 'avalanche', label: 'Avalanche C-Chain', chainIdNum: 43114 },
];

type WizardRowStatus =
  | 'idle'
  | 'switching_chain'
  | 'deploying'
  | 'verifying'
  | 'deployed'
  | 'error';

export function ContractsAndImport({
  executorAddress,
  initialChainId,
  simExecutorAddresses,
  liveExecutorAddresses,
  envExecutorAddresses,
  envExecutorWarnings = [],
  envRpcWarnings = [],
  onSetChainExecutorAddress,
  onBulkSetChainExecutorAddresses,
  onChangeExecutorAddress,
  onApplyImportedConfig,
  wallet,
  onConnectWallet,
  liveExecutionEnabled = false,
  serverLiveAllowed = false,
  executionMode = 'simulation',
  onChangeExecutionMode,
  onWalletExecuted,
  onRequestAuth,
}: ContractsAndImportProps) {
  const [rawCode, setRawCode] = useState<string>('');
  const [fileName, setFileName] = useState<string>('strategy-config.json');
  const [parsed, setParsed] = useState<ImportedStrategyConfig | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [appliedBanner, setAppliedBanner] = useState<boolean>(false);

  const [verifyChainId, setVerifyChainId] = useState<ChainKey>(initialChainId ?? 'arbitrum');
  const [verifyResult, setVerifyResult] = useState<ExecutorDeploymentVerifyResult | null>(null);
  const [verifyLoading, setVerifyLoading] = useState<boolean>(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [bulkVerifyResults, setBulkVerifyResults] = useState<
    Partial<Record<ChainKey, ExecutorDeploymentVerifyResult>>
  >({});
  const [bulkVerifyLoading, setBulkVerifyLoading] = useState<boolean>(false);

  const [readinessReport, setReadinessReport] = useState<MultiChainDeployReadinessReport | null>(
    null
  );
  const [readinessLoading, setReadinessLoading] = useState<boolean>(false);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [wizardSelected, setWizardSelected] = useState<Partial<Record<ChainKey, boolean>>>({});
  const [wizardStatus, setWizardStatus] = useState<
    Partial<Record<ChainKey, { state: WizardRowStatus; detail?: string; txHash?: string; explorerUrl?: string }>>
  >({});
  const [wizardDeploying, setWizardDeploying] = useState<boolean>(false);
  const [simBulkNotice, setSimBulkNotice] = useState<string | null>(null);

  const [bulkImportText, setBulkImportText] = useState<string>('');
  const [bulkImportTarget, setBulkImportTarget] = useState<'live' | 'simulation'>('live');
  const [bulkImportNotice, setBulkImportNotice] = useState<string | null>(null);
  const [bulkImportErrors, setBulkImportErrors] = useState<string[]>([]);

  const [artifact, setArtifact] = useState<ExecutorDeployArtifactResult | null>(null);
  const [artifactLoading, setArtifactLoading] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [deployBusy, setDeployBusy] = useState<boolean>(false);
  const [deployReceipt, setDeployReceipt] = useState<ContractDeployReceipt | null>(null);
  const [simDeployNonceOffset, setSimDeployNonceOffset] = useState<number>(0);
  const [simDeployReceipt, setSimDeployReceipt] = useState<{
    chainId: ChainKey;
    chainName: string;
    contractAddress: string;
    deployerAddress: string;
    nonce: number;
  } | null>(null);

  const [balancesReport, setBalancesReport] = useState<ExecutorBalancesReport | null>(null);
  const [balancesLoading, setBalancesLoading] = useState<boolean>(false);
  const [balancesError, setBalancesError] = useState<string | null>(null);
  const [extraTokenInput, setExtraTokenInput] = useState<string>('');
  const [customTokens, setCustomTokens] = useState<string[]>([]);
  const [sweepRecipient, setSweepRecipient] = useState<string>(wallet?.address ?? '');
  const [sweepingAssetKey, setSweepingAssetKey] = useState<string | null>(null);
  const [sweepReceipt, setSweepReceipt] = useState<ExecutionReceipt | null>(null);
  const [sweepError, setSweepError] = useState<string | null>(null);

  useEffect(() => {
    if (initialChainId) {
      setVerifyChainId(initialChainId);
      setVerifyResult(null);
      setSimDeployReceipt(null);
      setDeployReceipt(null);
    }
  }, [initialChainId]);

  const isLiveMode = executionMode === 'live' && liveExecutionEnabled;
  const activeMode: 'simulation' | 'live' = isLiveMode ? 'live' : 'simulation';
  const activeBook = activeMode === 'live' ? liveExecutorAddresses : simExecutorAddresses;
  const activeAddress =
    activeBook?.[verifyChainId] ||
    envExecutorAddresses?.[verifyChainId] ||
    (activeBook ? DEAD_BURN_ADDRESS : executorAddress);

  const updateActiveExecutor = (addr: string, modeOverride?: 'simulation' | 'live') => {
    const targetMode = modeOverride ?? activeMode;
    if (onSetChainExecutorAddress) {
      onSetChainExecutorAddress(verifyChainId, addr, targetMode);
    } else {
      onChangeExecutorAddress(addr);
    }
  };

  const loadArtifact = useCallback(async (chain: ChainKey) => {
    setArtifactLoading(true);
    try {
      const res = await fetch(`/api/executor/artifact?chainId=${encodeURIComponent(chain)}`);
      const json = await readApiJson<ExecutorDeployArtifactResult>(res, '/api/executor/artifact');
      setArtifact(json);
    } catch {
      // non-fatal
    } finally {
      setArtifactLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadArtifact(verifyChainId);
  }, [verifyChainId, loadArtifact]);

  useEffect(() => {
    if (wallet?.address && !sweepRecipient) {
      setSweepRecipient(wallet.address);
    }
  }, [wallet?.address, sweepRecipient]);

  const fetchExecutorBalances = useCallback(
    async (extraList?: string[]) => {
      const addr = activeAddress.trim();
      if (!addr || isZeroOrBurnAddress(addr) || !/^0x[0-9a-fA-F]{40}$/.test(addr)) {
        setBalancesReport(null);
        setBalancesError(null);
        return;
      }
      setBalancesLoading(true);
      setBalancesError(null);
      try {
        const list = extraList ?? customTokens;
        const qs = new URLSearchParams({
          chainId: verifyChainId,
          address: addr,
        });
        if (list.length > 0) {
          qs.set('extraTokens', list.join(','));
        }
        const res = await fetch(`/api/executor/balances?${qs.toString()}`);
        const json = await readApiJson<ExecutorBalancesReport>(res, '/api/executor/balances');
        setBalancesReport(json);
      } catch (err) {
        setBalancesError(err instanceof Error ? err.message : 'Failed to load executor balances');
      } finally {
        setBalancesLoading(false);
      }
    },
    [activeAddress, verifyChainId, customTokens]
  );

  useEffect(() => {
    void fetchExecutorBalances();
  }, [fetchExecutorBalances]);

  const handleAddCustomToken = () => {
    const trimmed = extraTokenInput.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
      setBalancesError('Enter a valid 42-character ERC-20 token address (0x...).');
      return;
    }
    if (!customTokens.some((t) => t.toLowerCase() === trimmed.toLowerCase())) {
      const updated = [...customTokens, trimmed];
      setCustomTokens(updated);
      setExtraTokenInput('');
      void fetchExecutorBalances(updated);
    } else {
      setExtraTokenInput('');
    }
  };

  const handleSweepAsset = async (params: {
    kind: 'token' | 'native';
    tokenAddress?: string;
    assetSymbol: string;
  }) => {
    const recipient = (sweepRecipient || wallet?.address || '').trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(recipient) || isZeroOrBurnAddress(recipient)) {
      setSweepError('Enter or connect a valid recipient wallet address (0x...).');
      return;
    }
    const assetKey = params.kind === 'native' ? 'native' : params.tokenAddress ?? params.assetSymbol;
    setSweepingAssetKey(assetKey);
    setSweepError(null);
    setSweepReceipt(null);
    try {
      const fallbackChainIdNum =
        DEPLOY_CHAINS.find((c) => c.id === verifyChainId)?.chainIdNum ?? 1;
      const chainIdNum =
        balancesReport?.effectiveChainIdNum ??
        balancesReport?.chainIdNum ??
        artifact?.chainIdNum ??
        fallbackChainIdNum;
      const receipt = await sweepExecutorProfit({
        chainId: verifyChainId,
        chainIdNum,
        executorAddress: activeAddress,
        recipientAddress: recipient,
        kind: params.kind,
        tokenAddress: params.tokenAddress,
        assetSymbol: params.assetSymbol,
        dryRunOnly: !isLiveMode,
      });
      setSweepReceipt(receipt);
      if (receipt.status === 'confirmed') {
        onWalletExecuted?.();
        void fetchExecutorBalances();
      }
    } catch (err) {
      setSweepError(err instanceof Error ? err.message : 'Sweep transaction failed');
    } finally {
      setSweepingAssetKey(null);
    }
  };

  const verifyExecutorDeployment = async (overrideAddress?: string) => {
    const addrToCheck = (overrideAddress ?? activeAddress).trim();
    setVerifyLoading(true);
    setVerifyError(null);
    try {
      const qs = new URLSearchParams({
        chainId: verifyChainId,
        address: addrToCheck,
      });
      const res = await fetch(`/api/executor/verify?${qs.toString()}`);
      const json = await readApiJson<ExecutorDeploymentVerifyResult>(res, '/api/executor/verify');
      setVerifyResult(json);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Deployment verification failed');
    } finally {
      setVerifyLoading(false);
    }
  };

  const verifyAllExecutors = async (
    overrideBook?: ExecutorAddressBook,
    overrideMode?: 'simulation' | 'live'
  ) => {
    setBulkVerifyLoading(true);
    setVerifyError(null);
    const checkBook =
      overrideBook ??
      (overrideMode === 'live'
        ? liveExecutorAddresses
        : overrideMode === 'simulation'
          ? simExecutorAddresses
          : activeBook);
    try {
      const entries = await Promise.all(
        DEPLOY_CHAINS.map(async (ch) => {
          const addr = (
            checkBook?.[ch.id] ||
            envExecutorAddresses?.[ch.id] ||
            DEAD_BURN_ADDRESS
          ).trim();
          try {
            const qs = new URLSearchParams({ chainId: ch.id, address: addr });
            const res = await fetch(`/api/executor/verify?${qs.toString()}`);
            const json = await readApiJson<ExecutorDeploymentVerifyResult>(res, '/api/executor/verify');
            return [ch.id, json] as const;
          } catch (err) {
            return [
              ch.id,
              {
                chainId: ch.id,
                chainIdNum: 0,
                chainName: ch.label,
                address: addr,
                isValidFormat: false,
                isBurnOrZero: isZeroOrBurnAddress(addr),
                hasCode: false,
                bytecodeSizeBytes: 0,
                ownerAddress: null,
                aavePoolAddress: null,
                balancerVaultAddress: null,
                expectedAavePoolAddress: '',
                expectedBalancerVaultAddress: '',
                aavePoolMatches: false,
                balancerVaultMatches: false,
                verified: false,
                rpcEndpoint: 'unreachable',
                blockNumber: 0,
                notes: [err instanceof Error ? err.message : 'RPC verification failed'],
              } satisfies ExecutorDeploymentVerifyResult,
            ] as const;
          }
        })
      );
      const next: Partial<Record<ChainKey, ExecutorDeploymentVerifyResult>> = {};
      for (const [chainId, res] of entries) {
        next[chainId] = res;
      }
      setBulkVerifyResults(next);
      if (next[verifyChainId]) {
        setVerifyResult(next[verifyChainId]);
      }
    } finally {
      setBulkVerifyLoading(false);
    }
  };

  const handleSetupAllSimulationExecutors = () => {
    const nextBook = buildAllSimulationExecutors(
      simExecutorAddresses ?? {},
      wallet?.address
    );
    if (onBulkSetChainExecutorAddresses) {
      onBulkSetChainExecutorAddresses(nextBook, 'simulation');
    } else if (onSetChainExecutorAddress) {
      for (const chainId of EXECUTOR_CHAIN_KEYS) {
        const addr = nextBook[chainId];
        if (addr) onSetChainExecutorAddress(chainId, addr, 'simulation');
      }
    }
    setSimBulkNotice(
      `Provisioned deterministic Simulation Mode executors for all 7 networks (0 gas spent).`
    );
    setVerifyError(null);
  };

  const scanMultiChainReadiness = useCallback(
    async (overrideLiveBook?: ExecutorAddressBook) => {
      setReadinessLoading(true);
      setReadinessError(null);
      try {
        const mergedAddresses: ExecutorAddressBook = {};
        for (const ch of EXECUTOR_CHAIN_KEYS) {
          const liveCandidate =
            overrideLiveBook?.[ch] || liveExecutorAddresses?.[ch] || envExecutorAddresses?.[ch];
          if (liveCandidate) mergedAddresses[ch] = liveCandidate;
        }
        const res = await fetch('/api/executor/readiness', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            walletAddress: wallet?.address ?? null,
            addresses: mergedAddresses,
          }),
        });
        const report = await readApiJson<MultiChainDeployReadinessReport>(
          res,
          '/api/executor/readiness'
        );
        setReadinessReport(report);

        const defaultChecks: Partial<Record<ChainKey, boolean>> = {};
        for (const item of report.chains) {
          defaultChecks[item.chainId] =
            !item.verified && item.hasEnoughGas !== false;
        }
        setWizardSelected(defaultChecks);
      } catch (err) {
        setReadinessError(
          err instanceof Error ? err.message : 'Failed to scan multi-chain deployment readiness'
        );
      } finally {
        setReadinessLoading(false);
      }
    },
    [wallet?.address, liveExecutorAddresses, envExecutorAddresses]
  );

  const deployWizardChain = async (item: MultiChainDeployReadinessItem): Promise<boolean> => {
    setWizardStatus((prev) => ({
      ...prev,
      [item.chainId]: {
        state: 'switching_chain',
        detail: `Switching wallet to ${item.chainName} (#${item.chainIdNum}) & checking ${item.nativeSymbol} gas...`,
      },
    }));
    try {
      const receipt = await deployExecutorWithWallet({
        chainId: item.chainId,
        chainIdNum: item.chainIdNum,
        deployDataHex: item.deployDataHex,
      });
      if (onSetChainExecutorAddress) {
        onSetChainExecutorAddress(item.chainId, receipt.contractAddress, 'live');
      } else {
        onChangeExecutorAddress(receipt.contractAddress);
      }
      setWizardStatus((prev) => ({
        ...prev,
        [item.chainId]: {
          state: 'verifying',
          detail: `Deployed ${receipt.contractAddress.slice(0, 10)}… — verifying bytecode on-chain...`,
          txHash: receipt.txHash,
          explorerUrl: receipt.explorerUrl,
        },
      }));

      const verifyRes = await fetch(
        `/api/executor/verify?chainId=${encodeURIComponent(item.chainId)}&address=${encodeURIComponent(
          receipt.contractAddress
        )}`
      );
      const verifyJson = await readApiJson<ExecutorDeploymentVerifyResult>(
        verifyRes,
        '/api/executor/verify'
      );
      setBulkVerifyResults((prev) => ({ ...prev, [item.chainId]: verifyJson }));
      if (verifyChainId === item.chainId) {
        setVerifyResult(verifyJson);
      }
      setWizardSelected((prev) => ({ ...prev, [item.chainId]: false }));
      setWizardStatus((prev) => ({
        ...prev,
        [item.chainId]: {
          state: 'deployed',
          detail: `Verified Live at ${receipt.contractAddress}`,
          txHash: receipt.txHash,
          explorerUrl: receipt.explorerUrl,
        },
      }));
      return true;
    } catch (err) {
      setWizardStatus((prev) => ({
        ...prev,
        [item.chainId]: {
          state: 'error',
          detail: err instanceof Error ? err.message : 'Deployment failed.',
        },
      }));
      return false;
    }
  };

  const handleRunDeployWizard = async () => {
    if (!readinessReport) return;
    const queue = readinessReport.chains.filter((c) => wizardSelected[c.chainId]);
    if (queue.length === 0) return;

    setWizardDeploying(true);
    setReadinessError(null);
    try {
      for (const item of queue) {
        const ok = await deployWizardChain(item);
        if (!ok) {
          // Keep remaining selections unchecked/retryable without wiping progress
          continue;
        }
      }
    } finally {
      setWizardDeploying(false);
    }
  };

  const handleBulkAddressImport = async () => {
    const { parsed: importedBook, invalidLines } = parseBulkExecutorAddresses(bulkImportText);
    setBulkImportErrors(invalidLines);
    const count = Object.keys(importedBook).length;
    if (count === 0) {
      setBulkImportNotice(null);
      if (invalidLines.length === 0) {
        setBulkImportErrors(['Paste at least one "chain: 0x..." line or JSON map first.']);
      }
      return;
    }

    if (onBulkSetChainExecutorAddresses) {
      onBulkSetChainExecutorAddresses(importedBook, bulkImportTarget);
    } else if (onSetChainExecutorAddress) {
      for (const [ch, addr] of Object.entries(importedBook) as Array<[ChainKey, string]>) {
        onSetChainExecutorAddress(ch, addr, bulkImportTarget);
      }
    }

    setBulkImportNotice(
      `Imported ${count} ${bulkImportTarget === 'live' ? 'Live' : 'Simulation'} executor address${count === 1 ? '' : 'es'}.`
    );

    const mergedBook: ExecutorAddressBook = {
      ...(bulkImportTarget === 'live' ? liveExecutorAddresses : simExecutorAddresses),
      ...importedBook,
    };
    if (bulkImportTarget === 'live') {
      await Promise.all([
        verifyAllExecutors(mergedBook, 'live'),
        scanMultiChainReadiness(mergedBook),
      ]);
    } else {
      await verifyAllExecutors(mergedBook, 'simulation');
    }
  };

  const handleDeploySimulatedExecutor = () => {
    const sim = createSimulatedExecutorAddress({
      chainId: verifyChainId,
      deployerAddress: wallet?.address,
      nonceOffset: simDeployNonceOffset,
    });
    setSimDeployNonceOffset((prev) => prev + 1);
    updateActiveExecutor(sim.contractAddress, 'simulation');
    setVerifyError(null);
    setVerifyResult(null);
    setDeployReceipt(null);
    setSimDeployReceipt({
      chainId: verifyChainId,
      chainName:
        DEPLOY_CHAINS.find((c) => c.id === verifyChainId)?.label ?? verifyChainId,
      contractAddress: sim.contractAddress,
      deployerAddress: sim.deployerAddress,
      nonce: sim.nonce,
    });
  };

  const handleDeployWithWallet = async () => {
    if (!artifact) return;
    setVerifyError(null);
    setDeployReceipt(null);
    setSimDeployReceipt(null);
    setDeployBusy(true);
    try {
      const receipt = await deployExecutorWithWallet({
        chainId: artifact.chainId,
        chainIdNum: artifact.chainIdNum,
        deployDataHex: artifact.deployDataHex,
      });
      setDeployReceipt(receipt);
      if (onSetChainExecutorAddress) {
        onSetChainExecutorAddress(artifact.chainId, receipt.contractAddress, 'live');
      } else {
        onChangeExecutorAddress(receipt.contractAddress);
      }
      await verifyExecutorDeployment(receipt.contractAddress);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Wallet deployment failed.');
    } finally {
      setDeployBusy(false);
    }
  };

  const handleCopyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setVerifyError('Clipboard access blocked in preview frame.');
    }
  };

  const parseContent = async (name: string, content: string) => {
    setLoading(true);
    setError(null);
    setAppliedBanner(false);
    try {
      const res = await authFetch('/api/strategy/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: name, content }),
      });
      if (res.status === 401) {
        onRequestAuth?.();
        throw new Error('Sign in with Google to parse and import strategies.');
      }
      const json = await readApiJson<ImportedStrategyConfig>(res, '/api/strategy/parse');
      setParsed(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse file');
    } finally {
      setLoading(false);
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512_000) {
      setError('File size exceeds 512 KB limit.');
      return;
    }
    const text = await file.text();
    setFileName(file.name);
    setRawCode(text);
    await parseContent(file.name, text);
  };

  const handleApply = () => {
    if (!parsed) return;
    onApplyImportedConfig(
      {
        chains: parsed.detectedChains,
        pair: parsed.detectedPairs[0] || 'WETH/USDC',
        minNetProfitUsd: parsed.minNetProfitUsd,
        maxBorrowUsd: parsed.maxBorrowUsd,
        maxSlippageBps: parsed.maxSlippageBps,
        gasCeilingGwei: parsed.gasCeilingGwei,
        flashLoanProvider: parsed.flashLoanProvider,
        strategyType: parsed.strategyType,
      },
      parsed.executorAddress
    );
    setAppliedBanner(true);
  };

  const selectedWizardCount = DEPLOY_CHAINS.filter((c) => wizardSelected[c.id]).length;
  const activeTrimmed = activeAddress.trim();
  const isMalformedLocalAddress =
    activeTrimmed.length > 0 &&
    !isZeroOrBurnAddress(activeTrimmed) &&
    !/^0x[0-9a-fA-F]{40}$/.test(activeTrimmed);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          Executor Contracts &amp; Strategy Import
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
          Verify your deployed FlashArbitrageExecutor.sol contract on-chain, deploy across all 7 EVM networks, or import an existing strategy file.
        </p>
      </div>

      {(envExecutorWarnings.length > 0 || envRpcWarnings.length > 0) && (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 space-y-2 text-xs text-amber-800 dark:text-amber-200"
        >
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
            <span>Environment Configuration Diagnostics Detected</span>
          </div>
          <ul className="space-y-1 font-mono text-[11px] pl-6 list-disc">
            {envExecutorWarnings.map((w) => (
              <li key={`${w.envKey}-${w.rawValue}`}>
                <span className="font-semibold">{w.envKey}</span> ({w.rawValue.slice(0, 10)}…):{' '}
                {w.reason} Cleared from Live configuration so Ethereum is not falsely marked deployed.
              </li>
            ))}
            {envRpcWarnings.map((w) => (
              <li key={`${w.envKey}-${w.ignoredUrlHost}`}>
                <span className="font-semibold">{w.envKey}</span>: {w.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Upload & Parse Existing Strategy */}
        <div className="lg:col-span-6 bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Import Existing Strategy or Contract File
            </h3>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md vektor-tricolor-btn transition-all cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Upload File</span>
              <input
                type="file"
                accept=".json,.sol,.abi,.ts,.js,.py,.txt"
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>
          </div>

          <div>
            <label
              htmlFor="strategy-paste"
              className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
            >
              Or paste existing code / JSON config ({fileName})
            </label>
            <textarea
              id="strategy-paste"
              rows={8}
              value={rawCode}
              onChange={(e) => setRawCode(e.target.value)}
              placeholder='Paste JSON, Solidity (.sol), ABI, or TS/Python bot parameters here... e.g. {"chains":["arbitrum","base"],"minNetProfitUsd":15,"maxBorrowUsd":75000,"maxSlippageBps":20}'
              className="w-full p-3 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Parsed in memory on server · No private keys stored
            </span>
            <button
              type="button"
              disabled={!rawCode.trim() || loading}
              onClick={() => parseContent(fileName, rawCode)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>{loading ? 'Analyzing...' : 'Extract Parameters'}</span>
            </button>
          </div>

          {error && (
            <div className="p-3 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}

          {parsed && (
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Extracted Configuration · {parsed.fileName}
                </div>
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {parsed.rawSummary}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Chains</div>
                  <div className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {parsed.detectedChains.join(', ')}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Pairs</div>
                  <div className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {parsed.detectedPairs.join(', ')}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Flash Provider</div>
                  <div className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {parsed.flashLoanProvider ?? 'balancer_v2'}
                  </div>
                </div>
                {parsed.maxBorrowUsd !== undefined && (
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Max Borrow</div>
                    <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                      ${parsed.maxBorrowUsd.toLocaleString()}
                    </div>
                  </div>
                )}
                {parsed.minNetProfitUsd !== undefined && (
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Min Net Profit</div>
                    <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                      ${parsed.minNetProfitUsd}
                    </div>
                  </div>
                )}
                {parsed.maxSlippageBps !== undefined && (
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Slippage Cap</div>
                    <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                      {parsed.maxSlippageBps} bps
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between pt-2">
                {appliedBanner ? (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Parameters loaded into Backtester &amp; Executor</span>
                  </span>
                ) : (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Review extracted fields, then apply to workspace.
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleApply}
                  className="px-4 py-2 text-xs rounded-md vektor-tricolor-btn transition-all cursor-pointer"
                >
                  Apply to Backtester
                </button>
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
            <div className="text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
              Expected Solidity Interface
            </div>
            <pre className="p-3 rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 overflow-x-auto leading-relaxed">
              {REFERENCE_SOLIDITY}
            </pre>
          </div>
        </div>

        {/* Target Executor Deployment Verifier & Constructor Builder */}
        <div className="lg:col-span-6 bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Executor Contract Deployment &amp; Verifier
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Deploy FlashArbitrageExecutor directly from your connected wallet (when LIVE_EXECUTION_ENABLED=true), verify on-chain bytecode &amp; immutables, or copy Forge deployment artifacts.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
            <div
              className={`px-2.5 py-2 rounded border flex items-center gap-2 ${
                serverLiveAllowed
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
            >
              {serverLiveAllowed ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <XCircle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="font-medium">
                {serverLiveAllowed ? 'Live Policy Unlocked' : 'Live Policy Locked'}
              </span>
            </div>

            <div
              className={`px-2.5 py-2 rounded border flex items-center gap-2 ${
                wallet?.connected && wallet.connectionMethod !== 'watch'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
            >
              {wallet?.connected && wallet.connectionMethod !== 'watch' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Wallet className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="font-medium">
                {wallet?.connected && wallet.connectionMethod !== 'watch'
                  ? 'Signer Connected'
                  : 'Connect Signer Wallet'}
              </span>
            </div>

            <div
              className={`px-2.5 py-2 rounded border flex items-center gap-2 ${
                !isZeroOrBurnAddress(activeAddress)
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
            >
              {!isZeroOrBurnAddress(activeAddress) ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Rocket className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="font-medium">
                {!isZeroOrBurnAddress(activeAddress)
                  ? 'Executor Configured'
                  : 'Deploy Executor Needed'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-4">
              <label
                htmlFor="exec-chain"
                className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
              >
                Target Network
              </label>
              <select
                id="exec-chain"
                value={verifyChainId}
                onChange={(e) => {
                  setVerifyChainId(e.target.value as ChainKey);
                  setVerifyResult(null);
                  setSimDeployReceipt(null);
                }}
                className="w-full px-2.5 py-2 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
              >
                {DEPLOY_CHAINS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-8">
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="executor-address"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                >
                  {isLiveMode ? 'Live Executor Address (EVM)' : 'Simulation Executor Address (EVM)'}
                </label>
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  {isLiveMode
                    ? 'Active: Live Mode'
                    : isZeroOrBurnAddress(activeAddress)
                      ? 'Unconfigured (Burn Placeholder)'
                      : 'Active: Sim Mode'}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  id="executor-address"
                  type="text"
                  value={activeAddress}
                  onChange={(e) => {
                    updateActiveExecutor(e.target.value);
                    setVerifyResult(null);
                    setSimDeployReceipt(null);
                  }}
                  placeholder="0x..."
                  className="flex-1 px-3 py-2 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
                <button
                  type="button"
                  disabled={verifyLoading}
                  onClick={() => void verifyExecutorDeployment()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs rounded-md vektor-tricolor-btn disabled:opacity-50 transition-all cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${verifyLoading ? 'animate-spin' : ''}`} />
                  <span>{verifyLoading ? 'Checking...' : 'Verify On-Chain'}</span>
                </button>
              </div>
              {isMalformedLocalAddress && (
                <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-amber-600 dark:text-amber-400">
                  <span className="font-mono">
                    Invalid address length ({activeTrimmed.length}/42 chars). Expected valid 42-char 0x hex EVM address.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      updateActiveExecutor('');
                      setVerifyResult(null);
                    }}
                    className="font-semibold underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Clear Invalid Address
                  </button>
                </div>
              )}
            </div>
          </div>

          {verifyError && (
            <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
              {verifyError}
            </div>
          )}

          {verifyResult && (
            <div
              className={`p-3.5 rounded-md border text-xs space-y-2 ${
                verifyResult.verified
                  ? 'border-emerald-500/30 bg-emerald-500/10'
                  : 'border-amber-500/30 bg-amber-500/10'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    verifyResult.verified
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : 'text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {verifyResult.verified ? (
                    <ShieldCheck className="w-4 h-4" />
                  ) : (
                    <XCircle className="w-4 h-4" />
                  )}
                  <span>
                    {verifyResult.verified
                      ? `Verified FlashArbitrageExecutor on ${verifyResult.chainName}`
                      : verifyResult.hasCode
                        ? `Bytecode found (${verifyResult.bytecodeSizeBytes}B) — immutable mismatch`
                        : `Unverified / No Deployment on ${verifyResult.chainName}`}
                  </span>
                </span>
                {verifyResult.blockNumber > 0 && (
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    #{verifyResult.blockNumber.toLocaleString()} · {verifyResult.rpcEndpoint}
                  </span>
                )}
              </div>

              {verifyResult.hasCode && (
                <div className="grid grid-cols-1 gap-1 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                  <div>owner(): {verifyResult.ownerAddress ?? 'unreadable'}</div>
                  <div>
                    aavePool(): {verifyResult.aavePoolAddress ?? 'unreadable'}{' '}
                    {verifyResult.aavePoolMatches ? '(MATCH)' : `(expected ${verifyResult.expectedAavePoolAddress})`}
                  </div>
                  <div>
                    balancerVault(): {verifyResult.balancerVaultAddress ?? 'unreadable'}{' '}
                    {verifyResult.balancerVaultMatches
                      ? '(MATCH)'
                      : `(expected ${verifyResult.expectedBalancerVaultAddress})`}
                  </div>
                </div>
              )}

              <ul className="list-disc list-inside text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
                {verifyResult.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Compiled Deployment Artifact & Constructor Encoder */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Compiled Deployment Bytecode &amp; Constructor Args
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {artifactLoading
                    ? 'Loading compiled Solidity artifact...'
                    : artifact
                      ? `${artifact.contractName} · solc ${artifact.solcVersion.split('+')[0]} · ${artifact.creationBytecodeBytes.toLocaleString()} bytes · est. ${artifact.estimatedDeployGas?.toLocaleString() ?? '—'} gas`
                      : 'Select network to inspect constructor arguments'}
                </div>
              </div>
            </div>

            {artifact && (
              <div className="space-y-2.5 text-xs">
                <div className="p-3 rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800 font-mono text-[11px] space-y-1 text-slate-700 dark:text-slate-300">
                  <div>_aavePool: {artifact.constructorArgs.aavePool}</div>
                  <div>_balancerVault: {artifact.constructorArgs.balancerVault}</div>
                  <div className="truncate text-slate-500 dark:text-slate-400">
                    ABI-Encoded Args: {artifact.encodedConstructorArgsHex}
                  </div>
                </div>

                {simDeployReceipt && (
                  <div className="p-3 rounded-md border border-amber-400/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <FlaskConical className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Simulation Mode Executor Deployed ({simDeployReceipt.chainName}) — Dry-Run Only, 0 Gas Spent
                      </span>
                    </div>
                    <div className="font-mono text-[11px] break-all">
                      Simulated Contract: {simDeployReceipt.contractAddress} · CREATE({simDeployReceipt.deployerAddress.slice(0, 8)}…, nonce {simDeployReceipt.nonce})
                    </div>
                  </div>
                )}

                {deployReceipt && (
                  <div className="p-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 space-y-1">
                    <div className="font-semibold">
                      Deployed FlashArbitrageExecutor to {deployReceipt.contractAddress}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                      <span>Block #{deployReceipt.blockNumber ?? '—'}</span>
                      <a
                        href={deployReceipt.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 underline hover:opacity-80"
                      >
                        <span>View Deployment Tx</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {!isLiveMode && (
                    <button
                      type="button"
                      onClick={handleDeploySimulatedExecutor}
                      title="Generate and bind a deterministic FlashArbitrageExecutor address for Simulation Mode dry-runs on this network."
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md vektor-tricolor-btn cursor-pointer"
                    >
                      <FlaskConical className="w-3.5 h-3.5" />
                      <span>Deploy Simulated Executor</span>
                    </button>
                  )}

                  {isLiveMode && wallet && !wallet.connected && onConnectWallet ? (
                    <button
                      type="button"
                      onClick={() => void onConnectWallet()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-500 cursor-pointer"
                    >
                      <Wallet className="w-3.5 h-3.5" />
                      <span>Connect Wallet to Deploy</span>
                    </button>
                  ) : !isLiveMode && serverLiveAllowed && onChangeExecutionMode ? (
                    <button
                      type="button"
                      onClick={() => onChangeExecutionMode('live')}
                      title="Simulation Mode is active. Switch to Live Wallet Mode to deploy on-chain."
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      <span>Switch to Live Mode to Deploy</span>
                    </button>
                  ) : isLiveMode ? (
                    <button
                      type="button"
                      disabled={deployBusy || !liveExecutionEnabled || wallet?.connectionMethod === 'watch'}
                      title={
                        !liveExecutionEnabled
                          ? 'Set LIVE_EXECUTION_ENABLED="true" in server Secrets to unlock wallet deployment.'
                          : wallet?.connectionMethod === 'watch'
                            ? 'Switch from read-only address watch to MetaMask/Rabby/WalletConnect to sign deployment.'
                            : `Deploy FlashArbitrageExecutor on ${artifact.chainName} from connected wallet`
                      }
                      onClick={() => void handleDeployWithWallet()}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                        liveExecutionEnabled && wallet?.connectionMethod !== 'watch'
                          ? 'bg-emerald-600 text-white hover:bg-emerald-500 cursor-pointer'
                          : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                      }`}
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      <span>
                        {deployBusy
                          ? 'Deploying...'
                          : `Deploy Live on ${artifact.chainName}`}
                      </span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => void handleCopyText('deployData', artifact.deployDataHex)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {copiedKey === 'deployData' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'deployData' ? 'Copied Creation Tx Data' : 'Copy Creation Tx Data'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyText('forgeCmd', artifact.forgeCommand)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {copiedKey === 'forgeCmd' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'forgeCmd' ? 'Copied Forge CLI' : 'Copy Forge Deploy CLI'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyText('abi', artifact.abiJson)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    {copiedKey === 'abi' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'abi' ? 'Copied ABI JSON' : 'Copy ABI JSON'}</span>
                  </button>
                </div>

                {/* Per-Network Sim & Live Executor Directory */}
                {(simExecutorAddresses || liveExecutorAddresses || envExecutorAddresses) && (
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                      <div>
                        <span>Configured Executors by Network</span>
                        <span className="ml-2 font-normal text-slate-500 dark:text-slate-400">
                          Click a network to edit or deploy
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleSetupAllSimulationExecutors}
                          title="Bind deterministic CREATE simulation executor addresses across all 7 networks for dry-runs (0 gas)."
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-md border vektor-tricolor-pill text-amber-800 dark:text-amber-200 hover:brightness-110 transition-all cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <FlaskConical className="w-3 h-3" />
                          <span>Setup All 7 Sim Executors</span>
                        </button>
                        <button
                          type="button"
                          disabled={bulkVerifyLoading}
                          onClick={() => void verifyAllExecutors()}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] rounded-md vektor-tricolor-btn disabled:opacity-50 transition-all cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className={`w-3 h-3 ${bulkVerifyLoading ? 'animate-spin' : ''}`} />
                          <span>
                            {bulkVerifyLoading
                              ? 'Confirming All 7...'
                              : `Confirm All 7 (${isLiveMode ? 'Live' : 'Sim'})`}
                          </span>
                        </button>
                      </div>
                    </div>

                    {simBulkNotice && (
                      <div className="p-2.5 rounded-md border border-amber-400/40 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
                        <span>{simBulkNotice}</span>
                        <button
                          type="button"
                          onClick={() => setSimBulkNotice(null)}
                          className="underline font-medium shrink-0 cursor-pointer"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {DEPLOY_CHAINS.map((ch) => {
                        const envAddr = envExecutorAddresses?.[ch.id];
                        const simAddr = simExecutorAddresses?.[ch.id] || envAddr;
                        const liveAddr = liveExecutorAddresses?.[ch.id] || envAddr;
                        const isSelected = ch.id === verifyChainId;
                        const check = bulkVerifyResults[ch.id];
                        const fmt = (addr?: string) =>
                          addr && addr !== DEAD_BURN_ADDRESS && !/^0x0+$/i.test(addr)
                            ? `${addr.slice(0, 8)}…${addr.slice(-4)}`
                            : 'Unset';
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            onClick={() => {
                              setVerifyChainId(ch.id);
                              setVerifyResult(check ?? null);
                              setSimDeployReceipt(null);
                            }}
                            className={`text-left px-2.5 py-2 rounded border text-[11px] transition-colors cursor-pointer ${
                              isSelected
                                ? 'vektor-tricolor-pill'
                                : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] hover:border-slate-300 dark:hover:border-slate-700'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                {ch.label}
                              </span>
                              {check && (
                                <span
                                  className={`font-mono text-[10px] font-semibold whitespace-nowrap ${
                                    check.verified
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : !check.isValidFormat
                                        ? 'text-red-600 dark:text-red-400'
                                        : check.isBurnOrZero
                                          ? 'text-slate-400 dark:text-slate-500'
                                          : 'text-amber-600 dark:text-amber-400'
                                  }`}
                                >
                                  {check.verified
                                    ? 'Verified'
                                    : check.hasCode
                                      ? 'ABI Mismatch'
                                      : !check.isValidFormat
                                        ? `Invalid (${check.address.length}c)`
                                        : check.isBurnOrZero
                                          ? 'Unset'
                                          : 'No Bytecode'}
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              Sim: {fmt(simAddr)} · Live: {fmt(liveAddr)}
                            </div>
                            {check && check.rpcEndpoint && (
                              <div className="font-mono text-[10px] text-slate-400 dark:text-slate-500 truncate mt-0.5">
                                RPC: {check.rpcEndpoint}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Multi-Chain Live Deploy Wizard & Bulk Import */}
      <div className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Rocket className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Multi-Chain Live Deploy Wizard &amp; Bulk Address Import
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Scan live RPC endpoints &amp; wallet gas balances across all 7 EVM networks, deploy <span className="font-mono">FlashArbitrageExecutor</span> sequentially with automatic wallet network switching, or bulk-import existing deployed addresses.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isLiveMode && serverLiveAllowed && onChangeExecutionMode && (
              <button
                type="button"
                onClick={() => onChangeExecutionMode('live')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Rocket className="w-3.5 h-3.5" />
                <span>Switch to Live Mode</span>
              </button>
            )}
            {wallet && !wallet.connected && onConnectWallet && (
              <button
                type="button"
                onClick={() => void onConnectWallet()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Wallet className="w-3.5 h-3.5" />
                <span>Connect Signer Wallet</span>
              </button>
            )}
            <button
              type="button"
              disabled={readinessLoading}
              onClick={() => void scanMultiChainReadiness()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md vektor-tricolor-btn disabled:opacity-50 transition-all cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${readinessLoading ? 'animate-spin' : ''}`} />
              <span>{readinessLoading ? 'Scanning 7 Chains...' : 'Scan Gas & Readiness (All 7)'}</span>
            </button>
            {readinessReport && (
              <button
                type="button"
                disabled={
                  wizardDeploying ||
                  selectedWizardCount === 0 ||
                  !isLiveMode ||
                  !liveExecutionEnabled ||
                  !wallet?.connected ||
                  wallet.connectionMethod === 'watch'
                }
                title={
                  !isLiveMode
                    ? 'Switch to Live Mode to broadcast contract deployments.'
                    : !wallet?.connected || wallet.connectionMethod === 'watch'
                      ? 'Connect a signing wallet (MetaMask/Rabby/WalletConnect) to deploy.'
                      : `Deploy selected ${selectedWizardCount} network(s) with automatic network switching`
                }
                onClick={() => void handleRunDeployWizard()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Rocket className="w-3.5 h-3.5" />
                <span>
                  {wizardDeploying
                    ? 'Deploying Queue...'
                    : `Deploy Selected (${selectedWizardCount})`}
                </span>
              </button>
            )}
          </div>
        </div>

        {readinessError && (
          <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
            {readinessError}
          </div>
        )}

        {readinessReport ? (
          <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-[#0B0F17] text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-3 py-2 font-semibold w-10">Deploy</th>
                  <th className="px-3 py-2 font-semibold">Network</th>
                  <th className="px-3 py-2 font-semibold">Mainnet RPC &amp; Block</th>
                  <th className="px-3 py-2 font-semibold text-right">Est. Deploy Gas</th>
                  <th className="px-3 py-2 font-semibold text-right">Wallet Balance</th>
                  <th className="px-3 py-2 font-semibold">Configured Live Address</th>
                  <th className="px-3 py-2 font-semibold text-right">Status / Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                {readinessReport.chains.map((item) => {
                  const rowState = wizardStatus[item.chainId];
                  const isChecked = Boolean(wizardSelected[item.chainId]);
                  const insufficientGas = item.hasEnoughGas === false;
                  return (
                    <tr
                      key={item.chainId}
                      className="hover:bg-slate-50/70 dark:hover:bg-[#0B0F17]/60 align-top"
                    >
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={wizardDeploying || item.verified}
                          aria-label={`Select ${item.chainName} for deployment`}
                          onChange={(e) =>
                            setWizardSelected((prev) => ({
                              ...prev,
                              [item.chainId]: e.target.checked,
                            }))
                          }
                          className="h-3.5 w-3.5 rounded border-slate-300 dark:border-slate-600 text-amber-500 accent-amber-400 focus:ring-amber-400 cursor-pointer"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {item.chainName}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                          Chain #{item.chainIdNum}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px]">
                        <div className="text-slate-700 dark:text-slate-300">{item.rpcEndpoint}</div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                          #{item.blockNumber > 0 ? item.blockNumber.toLocaleString() : '—'} ·{' '}
                          {item.gasPriceGwei.toFixed(3)} Gwei
                        </div>
                        {item.rpcWarning && (
                          <div className="text-[10px] text-amber-600 dark:text-amber-400 mt-0.5">
                            {item.rpcWarning}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-right text-[11px]">
                        <div className="text-slate-900 dark:text-slate-100">
                          {item.requiredGasNative.toFixed(5)} {item.nativeSymbol}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400">
                          ~${item.estimatedDeployCostUsd.toFixed(2)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-right text-[11px]">
                        {item.walletBalanceNative !== null ? (
                          <span
                            className={
                              insufficientGas
                                ? 'font-semibold text-red-600 dark:text-red-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }
                          >
                            {item.walletBalanceNative.toFixed(5)} {item.nativeSymbol}
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">Connect wallet</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px]">
                        <div className="text-slate-700 dark:text-slate-300">
                          {item.isBurnOrZero || !item.isValidFormat
                            ? item.isValidFormat
                              ? 'Unset'
                              : `Invalid (${item.address.length}c)`
                            : `${item.address.slice(0, 8)}…${item.address.slice(-6)}`}
                        </div>
                        {rowState?.detail && (
                          <div
                            className={`text-[10px] mt-0.5 ${
                              rowState.state === 'error'
                                ? 'text-red-600 dark:text-red-400'
                                : rowState.state === 'deployed'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {rowState.detail}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        {item.verified || rowState?.state === 'deployed' ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Verified Live</span>
                          </span>
                        ) : rowState?.state === 'error' ? (
                          <button
                            type="button"
                            disabled={wizardDeploying || !isLiveMode}
                            onClick={() => void deployWizardChain(item)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold rounded border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                          >
                            Retry
                          </button>
                        ) : rowState?.state === 'switching_chain' ||
                          rowState?.state === 'deploying' ||
                          rowState?.state === 'verifying' ? (
                          <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400">
                            {rowState.state === 'verifying' ? 'Verifying...' : 'In Wallet...'}
                          </span>
                        ) : insufficientGas ? (
                          <span className="font-mono text-[11px] text-red-600 dark:text-red-400">
                            Low {item.nativeSymbol} Gas
                          </span>
                        ) : (
                          <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400">
                            Needs Deploy
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-600 dark:text-slate-300">
            Click <strong>Scan Gas &amp; Readiness (All 7)</strong> to verify Mainnet RPCs, estimate deployment gas, and check your connected wallet&apos;s native gas balances across Arbitrum, Base, Ethereum, Optimism, Polygon, BNB Chain, and Avalanche.
          </div>
        )}

        {/* Bulk Live / Simulation Address Import */}
        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                Bulk Import Existing Deployed Addresses (All 7 Networks)
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Already deployed via Foundry or another wallet? Paste <span className="font-mono">chain: 0x...</span> lines or a JSON map to bind &amp; verify all 7 networks at once.
              </div>
            </div>
            <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px]">
              <button
                type="button"
                onClick={() => setBulkImportTarget('live')}
                className={`px-2.5 py-1 font-medium cursor-pointer ${
                  bulkImportTarget === 'live'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-50 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300'
                }`}
              >
                Live Book
              </button>
              <button
                type="button"
                onClick={() => setBulkImportTarget('simulation')}
                className={`px-2.5 py-1 font-medium cursor-pointer ${
                  bulkImportTarget === 'simulation'
                    ? 'vektor-tricolor-btn'
                    : 'bg-slate-50 dark:bg-[#0B0F17] text-slate-600 dark:text-slate-300'
                }`}
              >
                Sim Book
              </button>
            </div>
          </div>

          <textarea
            rows={4}
            value={bulkImportText}
            onChange={(e) => setBulkImportText(e.target.value)}
            placeholder={`arbitrum: 0x...\nbase: 0x...\nethereum: 0x...\noptimism: 0x...\npolygon: 0x...\nbsc: 0x...\navalanche: 0x...`}
            className="w-full p-3 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
          />

          {bulkImportErrors.length > 0 && (
            <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400 space-y-0.5">
              {bulkImportErrors.map((msg, idx) => (
                <div key={idx}>{msg}</div>
              ))}
            </div>
          )}

          {bulkImportNotice && (
            <div className="p-2.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300">
              {bulkImportNotice}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              disabled={!bulkImportText.trim() || bulkVerifyLoading}
              onClick={() => void handleBulkAddressImport()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs rounded-md vektor-tricolor-btn disabled:opacity-50 transition-all cursor-pointer whitespace-nowrap shrink-0"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{bulkVerifyLoading ? 'Verifying All 7...' : 'Import & Verify All 7'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Executor Profit Vault & Sweep to Wallet */}
      <div
        id="executor-profit-vault"
        className="bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-800 rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Coins className="w-4 h-4 text-emerald-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Executor Profit Vault &amp; Withdrawal (Sweep to Wallet)
              </h3>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Flash-loan net profits stay inside your <span className="font-mono">FlashArbitrageExecutor</span> contract until the contract <span className="font-mono">owner()</span> calls <span className="font-mono">sweepToken</span> or <span className="font-mono">sweepETH</span> to transfer them to your wallet.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!isLiveMode && serverLiveAllowed && onChangeExecutionMode && (
              <button
                type="button"
                onClick={() => onChangeExecutionMode('live')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
              >
                <Rocket className="w-3.5 h-3.5" />
                <span>Switch to Live Mode to Sweep</span>
              </button>
            )}
            <button
              type="button"
              disabled={balancesLoading || isZeroOrBurnAddress(activeAddress)}
              onClick={() => void fetchExecutorBalances()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${balancesLoading ? 'animate-spin' : ''}`} />
              <span>{balancesLoading ? 'Scanning...' : 'Refresh Contract Balances'}</span>
            </button>
          </div>
        </div>

        {isZeroOrBurnAddress(activeAddress) ? (
          <div className="p-3.5 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] text-xs text-slate-500 dark:text-slate-400">
            Select a network with a deployed or configured <span className="font-mono">FlashArbitrageExecutor</span> address above to inspect held profits and sweep them to your wallet.
          </div>
        ) : (
          <div className="space-y-4">
            {/* Ownership & Contract Summary Bar */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17]">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Executor Contract ({balancesReport?.chainName ?? verifyChainId})
                </div>
                <div className="font-mono text-[11px] text-slate-900 dark:text-slate-100 mt-1 break-all">
                  {activeAddress}
                </div>
                {balancesReport && (
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                    {balancesReport.hasCode
                      ? `Live bytecode verified · Chain ID ${balancesReport.effectiveChainIdNum} · Block #${balancesReport.blockNumber.toLocaleString()}`
                      : 'No on-chain bytecode detected on this RPC'}
                  </div>
                )}
              </div>

              <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17]">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Authorized Contract Owner
                </div>
                <div className="font-mono text-[11px] text-slate-900 dark:text-slate-100 mt-1 break-all">
                  {balancesReport?.ownerAddress ?? 'Unreadable / Deploy first'}
                </div>
                {wallet?.connected && wallet.address && balancesReport?.ownerAddress && (
                  <div
                    className={`mt-1 text-[10px] font-medium flex items-center gap-1 ${
                      wallet.address.toLowerCase() === balancesReport.ownerAddress.toLowerCase()
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {wallet.address.toLowerCase() === balancesReport.ownerAddress.toLowerCase() ? (
                      <>
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                        <span>Connected wallet matches owner()</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Connected wallet is NOT owner() — sweep will revert with UnauthorizedOwner</span>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="sweep-recipient-input"
                    className="text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400"
                  >
                    Recipient Wallet
                  </label>
                  {wallet?.address && (
                    <button
                      type="button"
                      onClick={() => setSweepRecipient(wallet.address ?? '')}
                      className="text-[10px] font-medium text-amber-600 dark:text-amber-400 hover:underline cursor-pointer"
                    >
                      Use Connected
                    </button>
                  )}
                </div>
                <input
                  id="sweep-recipient-input"
                  type="text"
                  value={sweepRecipient}
                  onChange={(e) => setSweepRecipient(e.target.value)}
                  placeholder={wallet?.address || '0xYourWalletAddress...'}
                  className="w-full px-2.5 py-1.5 text-[11px] font-mono rounded bg-white dark:bg-[#111724] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
              </div>
            </div>

            {/* Add Custom ERC-20 Token */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={extraTokenInput}
                onChange={(e) => setExtraTokenInput(e.target.value)}
                placeholder="Paste any custom ERC-20 token address to inspect & sweep (0x...)"
                className="flex-1 min-w-[260px] px-3 py-1.5 text-xs font-mono rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
              <button
                type="button"
                onClick={handleAddCustomToken}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Check Custom Token
              </button>
            </div>

            {balancesError && (
              <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
                {balancesError}
              </div>
            )}

            {sweepError && (
              <div className="p-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
                {sweepError}
              </div>
            )}

            {sweepReceipt && (
              <div
                className={`p-3 rounded-md border text-xs space-y-1.5 ${
                  sweepReceipt.status === 'failed'
                    ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                    : sweepReceipt.status === 'confirmed'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-400/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                }`}
              >
                <div className="font-semibold flex items-center justify-between gap-2">
                  <span>{sweepReceipt.detail}</span>
                  {sweepReceipt.explorerUrl && (
                    <a
                      href={sweepReceipt.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 underline shrink-0"
                    >
                      <span>Explorer</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
                {sweepReceipt.txHash && sweepReceipt.txHash !== '0x0000000000000000000000000000000000000000000000000000000000000000' && (
                  <div className="flex items-center gap-2 font-mono text-[11px] break-all">
                    <span>Tx: {sweepReceipt.txHash}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopyText('sweepTx', sweepReceipt.txHash)}
                      className="inline-flex items-center gap-1 text-[10px] underline cursor-pointer"
                    >
                      {copiedKey === 'sweepTx' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Held Asset Balances Table */}
            <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-[#0B0F17] text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Asset</th>
                    <th className="px-3 py-2 font-semibold">Contract</th>
                    <th className="px-3 py-2 font-semibold text-right">Held in Executor</th>
                    <th className="px-3 py-2 font-semibold text-right">Est. USD</th>
                    <th className="px-3 py-2 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                  {/* Native ETH / Gas Token Row */}
                  <tr className="hover:bg-slate-50/70 dark:hover:bg-[#0B0F17]/60">
                    <td className="px-3 py-2.5 font-semibold text-slate-900 dark:text-slate-100">
                      {balancesReport?.nativeSymbol ?? 'ETH'}{' '}
                      <span className="ml-1 text-[10px] font-normal text-slate-500 dark:text-slate-400">
                        (Native)
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      sweepETH(to)
                    </td>
                    <td className="px-3 py-2.5 font-mono text-right text-slate-900 dark:text-slate-100">
                      {balancesReport ? balancesReport.nativeBalance.toFixed(6) : '0.000000'}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-right text-emerald-600 dark:text-emerald-400">
                      {balancesReport ? `$${balancesReport.nativeBalanceUsd.toFixed(2)}` : '$0.00'}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        disabled={
                          sweepingAssetKey !== null ||
                          (isLiveMode &&
                            (!liveExecutionEnabled ||
                              !wallet?.connected ||
                              wallet?.connectionMethod === 'watch' ||
                              balancesReport?.hasCode === false))
                        }
                        onClick={() =>
                          void handleSweepAsset({
                            kind: 'native',
                            assetSymbol: balancesReport?.nativeSymbol ?? 'ETH',
                          })
                        }
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                          isLiveMode
                            ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                            : 'border vektor-tricolor-pill text-amber-800 dark:text-amber-200 hover:brightness-110'
                        }`}
                      >
                        <ArrowUpRight className="w-3 h-3" />
                        <span>
                          {sweepingAssetKey === 'native'
                            ? 'Sweeping...'
                            : isLiveMode
                              ? `Sweep ${balancesReport?.nativeSymbol ?? 'ETH'}`
                              : `Dry-Run Sweep`}
                        </span>
                      </button>
                    </td>
                  </tr>

                  {/* ERC-20 Token Rows */}
                  {(balancesReport?.tokens ?? []).map((tok) => {
                    const hasPositive = BigInt(tok.rawBalance) > 0n;
                    return (
                      <tr
                        key={tok.address}
                        className={`hover:bg-slate-50/70 dark:hover:bg-[#0B0F17]/60 ${
                          hasPositive ? 'bg-emerald-500/5' : ''
                        }`}
                      >
                        <td className="px-3 py-2.5 font-semibold text-slate-900 dark:text-slate-100">
                          {tok.symbol}
                          {tok.source === 'custom' && (
                            <span className="ml-1.5 text-[10px] font-normal px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
                              Custom
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {tok.address.slice(0, 8)}…{tok.address.slice(-6)}
                        </td>
                        <td
                          className={`px-3 py-2.5 font-mono text-right ${
                            hasPositive
                              ? 'font-bold text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {tok.balanceNum > 0
                            ? tok.balanceNum.toLocaleString(undefined, { maximumFractionDigits: 6 })
                            : '0'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-right text-slate-700 dark:text-slate-300">
                          {tok.usdValue !== null ? `$${tok.usdValue.toFixed(2)}` : '—'}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            disabled={
                              sweepingAssetKey !== null ||
                              (isLiveMode &&
                                (!liveExecutionEnabled ||
                                  !wallet?.connected ||
                                  wallet?.connectionMethod === 'watch' ||
                                  balancesReport?.hasCode === false))
                            }
                            onClick={() =>
                              void handleSweepAsset({
                                kind: 'token',
                                tokenAddress: tok.address,
                                assetSymbol: tok.symbol,
                              })
                            }
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                              isLiveMode
                                ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                                : 'border vektor-tricolor-pill text-amber-800 dark:text-amber-200 hover:brightness-110'
                            }`}
                          >
                            <ArrowUpRight className="w-3 h-3" />
                            <span>
                              {sweepingAssetKey === tok.address
                                ? 'Sweeping...'
                                : isLiveMode
                                  ? `Sweep ${tok.symbol}`
                                  : `Dry-Run Sweep`}
                            </span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}

                  {balancesReport && balancesReport.tokens.length === 0 && (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-3 py-4 text-center text-xs text-slate-500 dark:text-slate-400"
                      >
                        No canonical ERC-20 tokens matched on this RPC. Paste any custom ERC-20 token address above to check &amp; sweep it.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
