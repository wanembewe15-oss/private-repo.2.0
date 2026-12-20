export type ChainKey =
  | 'ethereum'
  | 'ethereum_sepolia'
  | 'arbitrum'
  | 'optimism'
  | 'base'
  | 'base_sepolia'
  | 'polygon'
  | 'bsc'
  | 'avalanche'
  | 'celo'
  | 'linea'
  | 'zksync'
  | 'sonic'
  | 'unichain'
  | 'world'
  | 'xlayer'
  | 'ink';

export type OpportunityStatus =
  | 'observed'
  | 'estimated_profitable'
  | 'executable'
  | 'gas_unprofitable'
  | 'slippage_risk'
  | 'low_liquidity';

export type ValidationStage =
  | 'observed'
  | 'estimated_profitable'
  | 'simulated_route'
  | 'verified_deployment';

export interface ValidationStageSummary {
  stage: ValidationStage;
  observedOpportunity: boolean;
  estimatedProfitability: boolean;
  simulatedExecutableRoute: boolean;
  verifiedContractAndDeployment: boolean;
  reasons: string[];
}

export type FlashLoanProviderKey =
  | 'aave_v3'
  | 'balancer_v2'
  | 'uniswap_v3'
  | 'spark_dai';

export type ForkSimulationLender = 'aave' | 'balancer' | 'uniswap';

export type PriorityBoostTier = 1 | 1.25 | 1.5;

export type PriorityBoostCapReason =
  | 'none'
  | 'max_gas_ceiling'
  | 'min_profit_floor'
  | 'base_exceeds_max_gas';

export type OpportunityDataSource = 'live_dex' | 'reference_feed' | 'demo';

export interface ChainConfig {
  id: ChainKey;
  chainIdNum: number;
  name: string;
  shortName: string;
  nativeSymbol: string;
  blockTimeSec: number;
  explorerUrl: string;
  isL2: boolean;
  usdcAddress: string;
  usdcDecimals: number;
  uniswapV3Factory: string;
  aavePoolAddress: string;
  balancerVaultAddress: string;
}

export interface LatencyGasSample {
  timestamp: number;
  latencyMs: number;
  gasGwei: number;
  gasUsd: number;
}

export interface ChainTelemetry {
  chainId: ChainKey;
  chainIdNum: number;
  name: string;
  shortName: string;
  nativeSymbol: string;
  isL2: boolean;
  blockNumber: number;
  baseFeeGwei: number;
  priorityFeeGwei: number;
  totalGasGwei: number;
  nativePriceUsd: number;
  l1DataFeeUsd: number;
  estFlashSwapGasUsd: number;
  rpcLatencyMs: number;
  rpcStatus: 'healthy' | 'degraded' | 'offline';
  rpcEndpoint: string;
  wsConnected?: boolean;
  lastBlockAt?: number;
  latestBlockTimestamp?: number;
  updatedAt: number;
  history: LatencyGasSample[];
}

export interface ArbitrageOpportunity {
  id: string;
  chainId: ChainKey;
  chainIdNum: number;
  chainName: string;
  pair: string;
  baseSymbol: string;
  quoteSymbol: string;
  baseAddress: string;
  quoteAddress: string;
  baseDecimals?: number;
  quoteDecimals?: number;
  buyDex: string;
  sellDex: string;
  buyPairAddress: string;
  sellPairAddress: string;
  buyPriceUsd: number;
  sellPriceUsd: number;
  grossSpreadBps: number;
  optimalBorrowUsd: number;
  flashLoanProvider: FlashLoanProviderKey;
  flashLoanFeeBps: number;
  flashLoanFeeUsd: number;
  dexFeesUsd: number;
  slippageImpactUsd: number;
  estGasUsd: number;
  netProfitUsd: number;
  netRoiBps: number;
  buyLiquidityUsd: number;
  sellLiquidityUsd: number;
  volume24hUsd: number;
  status: OpportunityStatus;
  validationStage?: ValidationStage;
  blockNumber: number;
  liquidityBlockHeight: number;
  blockAge?: number;
  wsConnected?: boolean;
  /** 'event_requote' = re-read on-chain by the swap-event strategy; absent or 'scanner' = normal scan. */
  verifiedBy?: 'scanner' | 'event_requote' | 'periodic_requote';
  verifiedAtBlock?: number;
  unverifiedReason?: string;
  detectedAt: number;
  dataSource: OpportunityDataSource;
  balancerVerifiedLiquidityUsd?: number | null;
  lenderRoutingReason?: string;
  safetyNotes: string[];
}

export interface QuoteDataSummary {
  quoteSource: 'onchain_quoter' | 'spot_derived' | 'manual_calldata';
  onChainQuoteVerified: boolean;
  buyPoolAddress: string | null;
  sellPoolAddress: string | null;
  buyPoolId?: string | null;
  sellPoolId?: string | null;
  buyCurveI?: number | null;
  buyCurveJ?: number | null;
  sellCurveI?: number | null;
  sellCurveJ?: number | null;
  buyFeePpm?: number | null;
  sellFeePpm?: number | null;
  expectedQuoteOut: string;
  minQuoteOut: string;
  expectedBaseBack: string;
  minBaseBack: string;
  detail: string;
}

export type MevProtectionMode = 'flashbots_fast' | 'flashbots' | 'mev_blocker' | 'public_mempool';

export interface FlashbotsEndpointStatus {
  id: 'flashbots_fast' | 'flashbots' | 'flashbots_sepolia' | 'mev_blocker';
  label: string;
  rpcUrl: string;
  chainIdNum: number;
  healthy: boolean;
  latencyMs: number | null;
  blockNumber: number | null;
}

export interface FlashbotsStatusReport {
  checkedAt: number;
  endpoints: FlashbotsEndpointStatus[];
}

export interface FlashbotsTxStatus {
  txHash: string;
  chainIdNum: number;
  status: 'PENDING' | 'INCLUDED' | 'FAILED' | 'CANCELLED' | 'UNKNOWN';
  fastMode?: boolean;
  maxBlockNumber?: number;
  seenInMempool?: boolean;
  statusUrl: string;
}

export interface SimulationRequest {
  opportunityId?: string;
  chainId: ChainKey;
  pair: string;
  baseAddress: string;
  quoteAddress: string;
  baseDecimals?: number;
  quoteDecimals?: number;
  buyDex: string;
  sellDex: string;
  buyPairAddress?: string;
  sellPairAddress?: string;
  midAssetAddress?: string;
  midAssetSymbol?: string;
  hop3Dex?: string;
  hop3PairAddress?: string;
  hop3PoolId?: string;
  buyPoolId?: string;
  sellPoolId?: string;
  buyCurveI?: number;
  buyCurveJ?: number;
  sellCurveI?: number;
  sellCurveJ?: number;
  buyPoolFeePpm?: number;
  sellPoolFeePpm?: number;
  dataSource?: OpportunityDataSource;
  buyPriceUsd: number;
  sellPriceUsd: number;
  buyLiquidityUsd: number;
  sellLiquidityUsd: number;
  borrowUsd: number;
  flashLoanProvider: FlashLoanProviderKey;
  slippageBps: number;
  mevProtection: MevProtectionMode;
  gasMultiplier: number;
  priorityBoost?: PriorityBoostTier;
  maxGasGwei?: number | null;
  minProfitUsd?: number;
  executorAddress: string;
  executionMode?: 'simulation' | 'live';
  callerAddress?: string;
  buyCalldata?: string;
  sellCalldata?: string;
}

export interface SafetyCheckItem {
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface SimulationResult {
  executable: boolean;
  simulationOnly: boolean;
  executionMode?: 'simulation' | 'live';
  chainId: ChainKey;
  chainIdNum: number;
  baseDecimals: number;
  quoteDecimals: number;
  assetPriceUsd?: number;
  borrowAmountTokens: number;
  minProfitTokens: number;
  borrowUsd: number;
  grossReturnUsd: number;
  grossSpreadUsd: number;
  grossSpreadBps: number;
  dexFeeUsd: number;
  flashLoanFeeUsd: number;
  slippageImpactUsd: number;
  gasCostUsd: number;
  l1DataFeeUsd: number;
  mevBribeUsd: number;
  builderTipBps?: number;
  netProfitUsd: number;
  netRoiBps: number;
  breakEvenBorrowUsd: number;
  priceImpactBps: number;
  slippageBps?: number;
  slippageBufferUsd?: number;
  estimatedGasUnits: number;
  maxFeePerGasGwei: number;
  maxPriorityFeeGwei: number;
  priorityBoostRequested?: PriorityBoostTier;
  effectivePriorityBoost?: number;
  priorityBoostCapReason?: PriorityBoostCapReason;
  priorityBoostAllowed?: boolean;
  flashLoanProvider?: FlashLoanProviderKey;
  balancerVerifiedLiquidityUsd?: number | null;
  lenderRoutingReason?: string;
  blockNumber: number;
  calldataHex: string;
  buyCalldata: string;
  sellCalldata: string;
  quoteData: QuoteDataSummary;
  ethCallRevertReason?: string | null;
  targetContract: string;
  checks: SafetyCheckItem[];
  validationSummary: ValidationStageSummary;
  simulatedAt: number;
}

export interface LiveLenderItem {
  provider: 'aave_v3' | 'balancer_v2' | 'uniswap_v3';
  providerLabel: string;
  status: 'verified' | 'unconfigured' | 'inactive_or_paused' | 'insufficient_liquidity' | 'rpc_error';
  contractAddress: string;
  detailAddressLabel?: string;
  detailAddress?: string;
  feeBps: number | null;
  feePctLabel: string;
  availableLiquidityTokens: number | null;
  availableLiquidityUsd: number | null;
  reserveActive: boolean | null;
  reserveFrozen: boolean | null;
  reservePaused: boolean | null;
  flashLoanEnabled: boolean | null;
  notes: string[];
}

export interface LiveLenderReport {
  chainId: ChainKey;
  chainIdNum: number;
  chainName: string;
  assetAddress: string;
  assetSymbol: string;
  assetDecimals: number;
  assetPriceUsd: number;
  quoteAddress: string;
  blockNumber: number;
  rpcEndpoint: string;
  checkedAt: number;
  lenders: LiveLenderItem[];
}

export interface ForkTraceStep {
  step: number;
  operation: string;
  contract: string;
  status: 'ok' | 'reverted' | 'skipped';
  gasUsed: number;
  detail: string;
}

export interface ForkSimulationRequest {
  chainId: ChainKey;
  chainIdNum?: number;
  forkRpcUrl?: string;
  dataSource?: OpportunityDataSource;
  lender: ForkSimulationLender;
  assetAddress: string;
  assetSymbol: string;
  assetDecimals?: number;
  quoteAddress: string;
  quoteDecimals?: number;
  borrowUsd: number;
  buyDex: string;
  sellDex: string;
  buyPairAddress?: string;
  sellPairAddress?: string;
  midAssetAddress?: string;
  midAssetSymbol?: string;
  hop3Dex?: string;
  hop3PairAddress?: string;
  hop3PoolId?: string;
  buyPoolId?: string;
  sellPoolId?: string;
  buyCurveI?: number;
  buyCurveJ?: number;
  sellCurveI?: number;
  sellCurveJ?: number;
  buyPoolFeePpm?: number;
  sellPoolFeePpm?: number;
  buyPriceUsd: number;
  sellPriceUsd: number;
  buyLiquidityUsd: number;
  sellLiquidityUsd: number;
  slippageBps: number;
  minProfitUsd: number;
  executorAddress: string;
  executionMode?: 'simulation' | 'live';
  mevProtection?: MevProtectionMode;
  callerAddress?: string;
  buyCalldata?: string;
  sellCalldata?: string;
  faultInjection?:
    | 'none'
    | 'insufficient_profit'
    | 'unauthorized_callback'
    | 'insufficient_lender_liquidity'
    | 'slippage_exceeded'
    | 'aave_reserve_paused';
}

export interface ForkSimulationResult {
  success: boolean;
  simulationOnly: boolean;
  executionMode?: 'simulation' | 'live';
  simulationMode: 'custom_fork_rpc' | 'pinned_block_rpc_eth_call';
  chainId: ChainKey;
  chainIdNum: number;
  assetDecimals: number;
  pinnedBlock: number;
  rpcEndpoint: string;
  rpcLatencyMs: number;
  executorAddress?: string;
  executorHasCode: boolean;
  isSimulatedExecutor?: boolean;
  ethCallResult: 'passed' | 'reverted' | 'no_deployed_executor';
  lenderVerifiedLiquidityUsd: number | null;
  lenderFeeBps: number;
  estimatedGasUsed: number;
  netProfitUsd: number;
  balanceDeltaTokens: number;
  calldataHex: string;
  buyCalldata: string;
  sellCalldata: string;
  quoteData: QuoteDataSummary;
  trace: ForkTraceStep[];
  validationSummary: ValidationStageSummary;
  revertInfo: {
    rawHex: string;
    errorType: string;
    name: string;
    reason: string;
    remediation: string;
  } | null;
  simulatedAt: number;
}

export interface ExecutorDeploymentVerifyResult {
  chainId: ChainKey;
  chainIdNum: number;
  chainName: string;
  address: string;
  isValidFormat: boolean;
  isBurnOrZero: boolean;
  hasCode: boolean;
  bytecodeSizeBytes: number;
  ownerAddress: string | null;
  aavePoolAddress: string | null;
  balancerVaultAddress: string | null;
  expectedAavePoolAddress: string;
  expectedBalancerVaultAddress: string;
  aavePoolMatches: boolean;
  balancerVaultMatches: boolean;
  verified: boolean;
  rpcEndpoint: string;
  blockNumber: number;
  notes: string[];
}

export interface ExecutorDeployArtifactResult {
  contractName: string;
  solcVersion: string;
  chainId: ChainKey;
  chainIdNum: number;
  chainName: string;
  explorerUrl: string;
  constructorArgs: {
    aavePool: string;
    balancerVault: string;
  };
  encodedConstructorArgsHex: string;
  deployDataHex: string;
  creationBytecodeBytes: number;
  estimatedDeployGas: number | null;
  abiJson: string;
  forgeCommand: string;
  simulationOnly: boolean;
}

export interface ContractTestCaseResult {
  name: string;
  suite: string;
  passed: boolean;
  durationMs: number;
  error?: string;
}

export interface ContractTestSuiteResult {
  passed: boolean;
  total: number;
  passedCount: number;
  failedCount: number;
  durationMs: number;
  ranAt: number;
  command: string;
  tests: ContractTestCaseResult[];
  soliditySource: string;
}

export type BacktestStrategyType =
  | 'cross_dex_spatial'
  | 'triangular_cycle'
  | 'stablecoin_depeg'
  | 'liquidation_backrun';

export interface BacktestCostModel {
  failedTxGasPct: number;
  competitionRatePct: number;
  latencyDriftBps: number;
  peakPriorityFeeMultiplier: number;
}

export interface BacktestRequest {
  chains: ChainKey[];
  pair: string;
  strategyType: BacktestStrategyType;
  lookbackDays: 7 | 30 | 90;
  maxBorrowUsd: number;
  minNetProfitUsd: number;
  maxSlippageBps: number;
  gasCeilingGwei: number;
  executionLatencyMs: number;
  flashLoanProvider: FlashLoanProviderKey;
  costModel?: BacktestCostModel;
}

export interface BacktestEquityPoint {
  timestamp: number;
  label: string;
  cumulativeNetUsd: number;
  cumulativeGasUsd: number;
  drawdownPct: number;
  assetPriceUsd: number;
}

export interface BacktestTradeRecord {
  id: string;
  timestamp: number;
  chainId: ChainKey;
  pair: string;
  route: string;
  borrowUsd: number;
  grossSpreadBps: number;
  flashFeeUsd: number;
  gasUsd: number;
  slippageUsd: number;
  netProfitUsd: number;
  latencyMs: number;
  outcome: 'filled' | 'reverted_slippage' | 'skipped_gas' | 'missed_latency';
}

export interface BacktestResult {
  request: BacktestRequest;
  dataSource: 'historical_market' | 'calibrated_replay';
  totalNetProfitUsd: number;
  totalGrossProfitUsd: number;
  totalGasSpentUsd: number;
  totalFlashFeesUsd: number;
  totalTradesAttempted: number;
  filledTrades: number;
  winRatePct: number;
  profitFactor: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  missedByLatency: number;
  skippedByGas: number;
  avgNetPerTradeUsd: number;
  equityCurve: BacktestEquityPoint[];
  trades: BacktestTradeRecord[];
}

export interface ImportedStrategyConfig {
  fileName: string;
  fileType: string;
  detectedChains: ChainKey[];
  detectedPairs: string[];
  minNetProfitUsd?: number;
  maxBorrowUsd?: number;
  maxSlippageBps?: number;
  gasCeilingGwei?: number;
  flashLoanProvider?: FlashLoanProviderKey;
  executorAddress?: string;
  strategyType?: BacktestStrategyType;
  contractFunctions: string[];
  rawSummary: string;
}

export interface ChainWalletBalance {
  chainId: ChainKey;
  chainIdNum: number;
  chainName: string;
  shortName: string;
  nativeSymbol: string;
  nativeBalance: number;
  nativeBalanceRaw?: string;
  nativePriceUsd: number;
  nativeUsd: number;
  usdcBalance: number;
  usdcBalanceRaw?: string;
  usdcDecimals?: number;
  totalUsd: number;
  blockNumber: number;
  rpcLatencyMs: number;
  status: 'ok' | 'rpc_error';
}

export interface RealtimeWalletBalance {
  address: string;
  activeChainIdNum: number;
  activeChain: ChainWalletBalance | null;
  chains: ChainWalletBalance[];
  totalPortfolioUsd: number;
  updatedAt: number;
}

export type ContractExecutionStatus = 'waiting' | 'confirmed' | 'dry_run' | 'failed';

export interface ContractExecutionRecord {
  id: string;
  chainId: ChainKey;
  chainIdNum: number;
  chainName: string;
  pair: string;
  route: string;
  flashLoanProvider: FlashLoanProviderKey;
  targetContract: string;
  calldataHex: string;
  borrowUsd: number;
  expectedNetProfitUsd: number;
  grossProfitUsd?: number;
  feesAndGasUsd?: number;
  gasPaidUsd?: number;
  estimatedGasUsd?: number;
  expectedSlippageUsd?: number;
  actualSlippageUsd?: number;
  netPnlUsd?: number;
  isDryRun?: boolean;
  estimatedGasUnits: number;
  maxFeePerGasGwei: number;
  maxPriorityFeeGwei: number;
  status: ContractExecutionStatus;
  mode: 'onchain' | 'paper_dry_run' | 'queued';
  txHash?: string;
  blockNumber?: number | null;
  liquidityBlockHeight?: number | null;
  blockAgeAtExecution?: number | null;
  blockDelayMs?: number | null;
  mevProtection?: MevProtectionMode;
  explorerUrl?: string;
  detail: string;
  dataSource?: OpportunityDataSource;
  walletAddress?: string | null;
  createdAt: number;
  executedAt?: number | null;
}

export interface DryRunLedgerSummary {
  startingBalanceUsd: number;
  currentBalanceUsd: number;
  netPnlUsd: number;
  roiPct: number;
  totalProfitUsd: number;
  totalLossUsd: number;
  totalFeesAndGasUsd: number;
  totalVolumeUsd: number;
  dryRunCount: number;
  winningCount: number;
  losingCount: number;
  revertedCount: number;
  winRatePct: number;
  resetAt: number;
}

export interface GasThresholdRule {
  enabled: boolean;
  maxGwei: number | null;
  maxTxCostUsd: number | null;
}

export type ChainGasThresholds = Partial<Record<ChainKey, GasThresholdRule>>;

export interface GasThresholdBreach {
  chainId: ChainKey;
  chainName: string;
  shortName: string;
  totalGasGwei: number;
  maxGwei: number | null;
  estTxCostUsd: number;
  maxTxCostUsd: number | null;
  exceededGwei: boolean;
  exceededUsd: boolean;
  reasons: string[];
}

export interface ProfitAlertConfig {
  enabled: boolean;
  minNetProfitUsd: number;
  minSpreadBps: number;
  minLiquidityUsd: number;
  liveDexOnly: boolean;
  chains: ChainKey[];
  soundEnabled: boolean;
  browserNotifications: boolean;
}

export interface ProfitAlertEvent {
  id: string;
  opportunityId: string;
  chainId: ChainKey;
  chainName: string;
  pair: string;
  buyDex: string;
  sellDex: string;
  netProfitUsd: number;
  grossSpreadBps: number;
  optimalBorrowUsd: number;
  dataSource: OpportunityDataSource;
  triggeredAt: number;
  acknowledged: boolean;
}

export interface ExecutorTokenBalance {
  address: string;
  symbol: string;
  decimals: number;
  rawBalance: string;
  formattedBalance: string;
  balanceNum: number;
  usdValue: number | null;
  source: 'canonical' | 'custom';
}

export interface ExecutorBalancesReport {
  chainId: ChainKey;
  chainIdNum: number;
  effectiveChainIdNum: number;
  chainName: string;
  explorerUrl: string;
  executorAddress: string;
  isValidFormat: boolean;
  isBurnOrZero: boolean;
  hasCode: boolean;
  ownerAddress: string | null;
  nativeSymbol: string;
  nativeBalanceRaw: string;
  nativeBalance: number;
  nativeBalanceUsd: number;
  tokens: ExecutorTokenBalance[];
  rpcEndpoint: string;
  blockNumber: number;
  updatedAt: number;
}

export interface LivePreflightRequest {
  chainId: ChainKey;
  dataSource?: OpportunityDataSource;
  executorAddress: string;
  callerAddress: string;
  calldataHex: string;
  borrowUsd: number;
  grossSpreadUsd: number;
  dexFeeUsd: number;
  flashLoanFeeUsd: number;
  slippageBps: number;
  mevProtection?: MevProtectionMode;
  mevBribeUsd?: number;
  customRpcUrl?: string | null;
  maxGasGwei?: number | null;
  priorityBoost?: PriorityBoostTier;
  minProfitUsd?: number;
  dailyLossLimitUsd?: number | null;
  todayLiveLossUsd?: number;
  emergencyPaused?: boolean;
}

export interface LivePreflightCheck {
  id:
    | 'kill_switch'
    | 'server_policy'
    | 'executor_bytecode'
    | 'rpc_synced'
    | 'signer_gas_balance'
    | 'max_gas_ceiling'
    | 'slippage_protection'
    | 'daily_loss_limit'
    | 'eth_call_simulation'
    | 'profit_gate';
  label: string;
  passed: boolean;
  detail: string;
}

export interface LivePreflightReport {
  ready: boolean;
  chainId: ChainKey;
  chainIdNum: number;
  rpcEndpoint: string;
  blockNumber: number;
  syncing: boolean;
  executorHasCode: boolean;
  bytecodeSizeBytes: number;
  signerBalanceNative: number;
  signerBalanceWei: string;
  estimatedGasUnits: string;
  maxFeePerGasGwei: number;
  maxPriorityFeeGwei?: number;
  effectivePriorityBoost?: number;
  priorityBoostCapReason?: PriorityBoostCapReason;
  estimatedGasCostUsd: number;
  expectedProfitBeforeGasUsd: number;
  slippageBufferUsd: number;
  expectedNetAfterGasAndSlippageUsd: number;
  ethCallPassed: boolean;
  ethCallRevertReason: string | null;
  blockingReason: string | null;
  checks: LivePreflightCheck[];
  checkedAt: number;
}

export interface ScanAuditLog {
  id: string;
  scannedAt: number;
  totalScanned: number;
  eligibleCount: number;
  filteredBlockAgeCount: number;
  filteredLowProfitCount: number;
  topPair?: string;
  topChainId?: ChainKey;
  topNetProfitUsd?: number;
  avgRpcLatencyMs?: number;
}

export interface UserPreferences {
  executionMode: 'simulation' | 'live';
  simExecutorAddresses: Partial<Record<ChainKey, string>>;
  liveExecutorAddresses: Partial<Record<ChainKey, string>>;
  customPrivateRpcUrls: Partial<Record<ChainKey, string>>;
  mevProtectionDefault: MevProtectionMode;
  emergencyPaused: boolean;
  maxGasGwei: number | null;
  dailyLossLimitUsd: number | null;
  gasUnits: number;
  gasThresholds: ChainGasThresholds;
  profitAlertConfig: ProfitAlertConfig;
  blockAgeFeatureSeen: boolean;
  dryRunStartingBalanceUsd: number;
  dryRunResetAt: number;
}

export interface BatchSimulationItemInput {
  opportunityId: string;
  pair: string;
  baseSymbol: string;
  quoteSymbol: string;
  baseAddress: string;
  quoteAddress: string;
  baseDecimals?: number;
  quoteDecimals?: number;
  buyDex: string;
  sellDex: string;
  buyPairAddress?: string;
  sellPairAddress?: string;
  midAssetAddress?: string;
  midAssetSymbol?: string;
  hop3Dex?: string;
  hop3PairAddress?: string;
  hop3PoolId?: string;
  buyPoolId?: string;
  sellPoolId?: string;
  buyCurveI?: number;
  buyCurveJ?: number;
  sellCurveI?: number;
  sellCurveJ?: number;
  buyPoolFeePpm?: number;
  sellPoolFeePpm?: number;
  buyPriceUsd: number;
  sellPriceUsd: number;
  borrowUsd: number;
  buyLiquidityUsd?: number;
  sellLiquidityUsd?: number;
  dataSource?: OpportunityDataSource;
  liquidityBlockHeight?: number;
  blockNumber?: number;
}

export interface BatchSimulationRequest {
  chainId: ChainKey;
  executorAddress?: string;
  callerAddress?: string;
  flashLoanProvider: FlashLoanProviderKey;
  slippageBps: number;
  gasMultiplier: number;
  priorityBoost?: PriorityBoostTier;
  maxGasGwei?: number | null;
  minProfitUsd?: number;
  mevProtection: MevProtectionMode;
  executionMode?: 'simulation' | 'live';
  items: BatchSimulationItemInput[];
}

export interface BatchSimulationItemSummary {
  opportunityId: string;
  pair: string;
  route: string;
  borrowUsd: number;
  grossSpreadUsd: number;
  dexFeeUsd: number;
  flashLoanFeeUsd: number;
  slippageImpactUsd: number;
  mevBribeUsd: number;
  netBeforeGasUsd: number;
  estimatedNetContributionUsd: number;
  calldataEncoded: boolean;
  hasSwapCalldata: boolean;
  onChainQuoteVerified: boolean;
  validationStage: ValidationStage;
  liquidityBlockHeight: number | null;
  errorReason: string | null;
}

export interface BatchSimulationResult {
  chainId: ChainKey;
  chainIdNum: number;
  chainName: string;
  executionMode: 'simulation' | 'live';
  targetContract: string;
  flashLoanProvider: FlashLoanProviderKey;
  itemCount: number;
  items: BatchSimulationItemSummary[];
  batchCalldataHex: string;
  batchCalldataEncoded: boolean;
  totalBorrowUsd: number;
  totalGrossSpreadUsd: number;
  totalDexFeesUsd: number;
  totalFlashLoanFeesUsd: number;
  totalSlippageImpactUsd: number;
  totalMevBribeUsd: number;
  estimatedGasUnits: number;
  individualGasUnitsBaseline: number;
  gasSavingsPct: number;
  gasSavingsUsd: number;
  baseGasGwei: number;
  priorityGasGwei: number;
  maxFeePerGasGwei: number;
  priorityBoostRequested?: PriorityBoostTier;
  effectivePriorityBoost?: number;
  priorityBoostCapReason?: PriorityBoostCapReason;
  priorityBoostAllowed?: boolean;
  nativePriceUsd: number;
  l1DataFeeUsd: number;
  gasCostUsd: number;
  netProfitUsd: number;
  slippageBufferUsd: number;
  executorHasCode: boolean;
  supportsBatchMethod: boolean;
  ethCallPassed: boolean;
  ethCallRevertReason: string | null;
  executable: boolean;
  blockNumber: number | null;
  earliestLiquidityBlockHeight: number | null;
  safetyChecks: SafetyCheckItem[];
  simulatedAt: number;
}

export interface EnvExecutorAddressWarning {
  chainId: ChainKey;
  envKey: string;
  rawValue: string;
  reason: string;
}

export interface EnvRpcWarning {
  chainId: ChainKey;
  envKey: string;
  ignoredUrlHost: string;
  reason: string;
}

export interface MultiChainDeployReadinessItem {
  chainId: ChainKey;
  chainIdNum: number;
  chainName: string;
  shortName: string;
  nativeSymbol: string;
  explorerUrl: string;
  address: string;
  isValidFormat: boolean;
  isBurnOrZero: boolean;
  hasCode: boolean;
  verified: boolean;
  bytecodeSizeBytes: number;
  ownerAddress: string | null;
  aavePoolAddress: string | null;
  balancerVaultAddress: string | null;
  expectedAavePoolAddress: string;
  expectedBalancerVaultAddress: string;
  aavePoolMatches: boolean;
  balancerVaultMatches: boolean;
  deployDataHex: string;
  estimatedDeployGas: number;
  gasPriceGwei: number;
  requiredGasWei: string;
  requiredGasNative: number;
  estimatedDeployCostUsd: number;
  walletBalanceWei: string | null;
  walletBalanceNative: number | null;
  hasEnoughGas: boolean | null;
  rpcEndpoint: string;
  blockNumber: number;
  rpcWarning: string | null;
  notes: string[];
}

export interface MultiChainDeployReadinessReport {
  walletAddress: string | null;
  liveExecutionEnabled: boolean;
  checkedAt: number;
  chains: MultiChainDeployReadinessItem[];
}




