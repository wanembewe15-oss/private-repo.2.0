import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { compileFlashArbitrageExecutor } from '../scripts/compile-contracts.ts';
import { FLASH_EXECUTOR_ARTIFACT } from '../src/generated/FlashArbitrageExecutor.artifact.ts';
import {
  FLASH_EXECUTOR_ABI,
  FLASH_EXECUTOR_BYTECODE,
  encodeExecuteBatchFlashArbitrage,
  encodeExecuteFlashArbitrage,
  encodePackedRoute,
  decodePackedRoute,
  encodeSweepETH,
  encodeSweepToken,
  updateExecuteFlashArbitrageCalldata,
  calculateNativeBuilderTip,
  flashExecutorInterface,
  isSupportedExecutorLender,
} from '../src/lib/executorAbi.ts';
import { resolveForkSimulationLender } from '../src/lib/forkSimulationLender.ts';
import {
  detectBatchOpportunityConflict,
  selectNonConflictingBatch,
  validateNonConflictingBatch,
} from '../src/lib/batchExecution.ts';
import {
  AddressValidationError,
  DEAD_BURN_ADDRESS,
  validateOptionalAddress,
  validateRequiredAddress,
} from '../src/lib/addressValidation.ts';
import {
  TokenDecimalError,
  parseUsdToTokenUnits,
  resolveTokenDecimals,
  scaleBigIntByRatio,
  validateTokenDecimals,
} from '../src/lib/tokenDecimals.ts';
import {
  ExecutionDisabledError,
  assertSimulationOnlyExecutionRequest,
  getServerExecutionPolicy,
  isLiveExecutionEnabled,
  resolveEffectiveExecutionMode,
} from '../src/lib/executionPolicy.ts';
import {
  buildValidationStageSummary,
  extractPoolAddress,
  resolveVerifiedDexRouter,
} from '../src/lib/routeValidation.ts';
import {
  SWAP_ROUTER_INTERFACES,
  encodeDexLegSwapCalldata,
  getDirectPoolDexType,
} from '../src/lib/swapCalldata.ts';
import { getBuilderTipBps } from '../src/lib/builderTips.ts';
import {
  findIndexedDexPool,
  findIndexedDexPoolCandidates,
  mergeIndexedDexPools,
} from '../src/lib/poolResolution.ts';
import {
  applySlippageFloor,
  quoteDexLegOnChain,
  scaleTokenUnitsAcrossDecimals,
} from '../src/lib/dexQuoter.ts';
import { evaluateOpportunityEconomics, formatDexName } from '../src/lib/economics.ts';
import {
  EXECUTOR_CHAIN_KEYS,
  auditEnvExecutorAddresses,
  buildAllSimulationExecutors,
  createSimulatedExecutorAddress,
  parseBulkExecutorAddresses,
  readEnvExecutorAddresses,
  resolveChainExecutorAddress,
  sanitizeAddressBook,
} from '../src/lib/executorAddresses.ts';
import {
  decodeEvmRevertData,
  encodeErrorString,
  encodeExecutorError,
  encodePanic,
} from '../src/lib/revertDecoder.ts';
import {
  formatMevProtectionLabel,
  getFlashbotsProtectTxUrl,
  isFlashbotsMode,
  isValidSignedRawTxHex,
  isValidTxHash,
  resolveFlashbotsRpcTarget,
} from '../src/lib/flashbots.ts';
import {
  MAX_OPPORTUNITY_BLOCK_AGE,
  evaluateLiveProfitGate,
  evaluateOpportunityBlockAge,
} from '../src/lib/blockAge.ts';
import {
  balancerFeeWeiToBps,
  decodeAaveReserveData,
  uniswapFeeTierToBps,
} from '../src/lib/lenderChecks.ts';
import {
  cancelPendingWalletConnect,
  deployExecutorWithWallet,
  disconnectActiveWallet,
  executeArbitrageTransaction,
  sanitizeWalletConnectProjectId,
} from '../src/utils/wallet.ts';
import {
  DEFAULT_PROFIT_ALERT_CONFIG,
  evaluateChainGasAlerts,
  findMatchingProfitableOpportunities,
  reconcileProfitAlertHistory,
} from '../src/lib/alerts.ts';
import {
  formatZambiaTime,
  getZambiaDateParts,
  toZambiaDateKey,
} from '../src/lib/timezone.ts';
import {
  buildCalendarMonthGrid,
  buildDailyPerformanceSeries,
  buildDailyPnlMap,
  buildPnlTimeline,
  getExecutionGasCostUsd,
  getExecutionNetPnlUsd,
  groupExecutionsByDate,
  toLocalDateKey,
} from '../src/lib/executionAnalytics.ts';
import {
  buildCriticalPreflightKey,
  buildFullPreflightKey,
  buildSimulationQuoteKey,
  buildUserSimulationParamKey,
  computeTradeExecutionReadiness,
} from '../src/lib/executionReadiness.ts';
import { ExecutionService } from '../src/lib/ExecutionService.ts';
import type {
  ArbitrageOpportunity,
  ChainTelemetry,
  ContractExecutionRecord,
  DryRunLedgerSummary,
} from '../src/types/arbitrage.ts';

test('Solidity Compilation: FlashArbitrageExecutor compiles cleanly and matches generated artifact', () => {
  const compiled = compileFlashArbitrageExecutor();
  assert.equal(compiled.contractName, 'FlashArbitrageExecutor');
  assert.ok(compiled.abi.length >= 10);
  assert.ok(compiled.bytecode.startsWith('0x') && compiled.bytecode.length > 200);
  assert.deepEqual(compiled.abi, FLASH_EXECUTOR_ARTIFACT.abi);
  assert.equal(compiled.bytecode, FLASH_EXECUTOR_ARTIFACT.bytecode);
  assert.equal(FLASH_EXECUTOR_BYTECODE, compiled.bytecode);
});

test('Contract ABI: canonical flash-loan callback selectors and authoritative executeFlashArbitrage match Solidity artifact', () => {
  const fn = flashExecutorInterface.getFunction('executeFlashArbitrage');
  assert.ok(fn);
  assert.equal(fn.inputs.length, 4);
  assert.equal(
    fn.selector,
    ethers
      .id(
        'executeFlashArbitrage(uint8,address,uint256,bytes)'
      )
      .slice(0, 10)
  );

  // Ensure legacy 7-param signature is not present in authoritative ABI
  const legacySelector = ethers
    .id('executeFlashArbitrage(address,address,uint256,address,address,bytes,uint256)')
    .slice(0, 10);
  assert.notEqual(fn.selector, legacySelector);
  assert.ok(Array.isArray(FLASH_EXECUTOR_ABI));

  assert.equal(
    flashExecutorInterface.getFunction('executeOperation')?.selector,
    ethers.id('executeOperation(address,uint256,uint256,address,bytes)').slice(0, 10)
  );
  assert.equal(
    flashExecutorInterface.getFunction('receiveFlashLoan')?.selector,
    ethers.id('receiveFlashLoan(address[],uint256[],uint256[],bytes)').slice(0, 10)
  );
  assert.equal(
    flashExecutorInterface.getFunction('uniswapV2Call')?.selector,
    ethers.id('uniswapV2Call(address,uint256,uint256,bytes)').slice(0, 10)
  );
  assert.equal(
    flashExecutorInterface.getFunction('uniswapV3SwapCallback')?.selector,
    ethers.id('uniswapV3SwapCallback(int256,int256,bytes)').slice(0, 10)
  );
  assert.equal(
    flashExecutorInterface.getFunction('pancakeV3SwapCallback')?.selector,
    ethers.id('pancakeV3SwapCallback(int256,int256,bytes)').slice(0, 10)
  );
  assert.equal(flashExecutorInterface.getFunction('uniswapV3FlashCallback'), null);
  assert.equal(ethers.id('getProtocolFeesCollector()').slice(0, 10), '0xd2946c2b');
  assert.equal(ethers.id('getFlashLoanFeePercentage()').slice(0, 10), '0xd877845c');
  assert.equal(ethers.id('FLASHLOAN_PREMIUM_TOTAL()').slice(0, 10), '0x074b2e43');
  assert.equal(ethers.id('getReserveData(address)').slice(0, 10), '0x35ea6a75');
});

test('Packed route: round-trips V2/V3/Balancer/Aerodrome/Curve/Camelot layouts', () => {
  const asset = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';
  const quoteAsset = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
  const v2Pool = '0xC31E54c7a869B9FcBEcc14363CF510d1c41fa443';
  const v3Pool = '0xE592427A0AEce92De3Edee1F18E0157C05861564';
  const balancerPool = '0x1234567890123456789012345678901234567890';
  const aerodromePool = '0x2222222222222222222222222222222222222222';
  const curvePool = '0x3333333333333333333333333333333333333333';
  const camelotPool = '0x4444444444444444444444444444444444444444';
  const poolId = `${balancerPool}${'12'.repeat(12)}`;
  const amount = ethers.parseEther('25');
  const minProfit = ethers.parseEther('0.05');
  const hops = [
    { pool: v2Pool, dexType: 0 as const, zeroForOne: true },
    { pool: v3Pool, dexType: 1 as const, zeroForOne: false },
    {
      pool: balancerPool,
      dexType: 2 as const,
      zeroForOne: true,
      poolId,
      tokenIn: quoteAsset,
      tokenOut: asset,
    },
    { pool: aerodromePool, dexType: 3 as const, zeroForOne: false },
    {
      pool: curvePool,
      dexType: 4 as const,
      zeroForOne: true,
      tokenIn: asset,
      curveI: 0,
      curveJ: 2,
    },
    { pool: camelotPool, dexType: 5 as const, zeroForOne: false },
  ];
  const packedRoute = encodePackedRoute({
    flags: 0,
    minProfit,
    builderTipBps: 125,
    hops,
  });
  assert.equal(ethers.getBytes(packedRoute).length, 36 + 22 + 22 + 94 + 22 + 44 + 22);
  const validSingleHop = encodePackedRoute({
    flags: 0,
    minProfit,
    builderTipBps: 0,
    hops: [{
      pool: v2Pool,
      dexType: 0 as const,
      zeroForOne: true,
    }],
  });
  const malformedRoute = ethers.getBytes(validSingleHop);
  malformedRoute[35] = 9;
  const tooManyHops = ethers.hexlify(malformedRoute);
  assert.throws(() => decodePackedRoute(tooManyHops), /between 1 and 8 hops/);
  assert.throws(
    () =>
      encodePackedRoute({
        flags: 0,
        minProfit,
        builderTipBps: 0,
        hops: Array.from({ length: 9 }, () => ({
          pool: v2Pool,
          dexType: 0 as const,
          zeroForOne: true,
        })),
      }),
    /between 1 and 8 hops/
  );
  assert.deepEqual(decodePackedRoute(packedRoute), {
    flags: 0,
    minProfit,
    builderTipBps: 125,
    hops: [
      { pool: ethers.getAddress(v2Pool), dexType: 0, zeroForOne: true },
      { pool: ethers.getAddress(v3Pool), dexType: 1, zeroForOne: false },
      {
        pool: ethers.getAddress(balancerPool),
        dexType: 2,
        zeroForOne: true,
        poolId,
        tokenIn: ethers.getAddress(quoteAsset),
        tokenOut: ethers.getAddress(asset),
      },
      { pool: ethers.getAddress(aerodromePool), dexType: 3, zeroForOne: false },
      {
        pool: ethers.getAddress(curvePool),
        dexType: 4,
        zeroForOne: true,
        tokenIn: ethers.getAddress(asset),
        curveI: 0,
        curveJ: 2,
      },
      { pool: ethers.getAddress(camelotPool), dexType: 5, zeroForOne: false },
    ],
  });

  assert.throws(
    () =>
      encodeExecuteFlashArbitrage({
        lender: 'uniswap_v3',
        asset,
        amount,
        minProfit,
        hops: [{ pool: aerodromePool, dexType: 3, zeroForOne: false }],
      }),
    /This first-hop DEX requires an Aave V3 or Balancer V2 fallback lender/
  );

  const calldata = encodeExecuteFlashArbitrage({
    lender: 'aave_v3',
    asset,
    amount,
    minProfit,
    builderTipBps: 125,
    hops,
  });

  const decoded = flashExecutorInterface.decodeFunctionData('executeFlashArbitrage', calldata);
  assert.equal(Number(decoded[0]), 0);
  assert.equal(decoded[1], asset);
  assert.equal(decoded[2], amount);
  assert.equal(decoded[3], packedRoute);
  assert.deepEqual(decodePackedRoute(decoded[3]), decodePackedRoute(packedRoute));

  assert.equal(isSupportedExecutorLender('aave_v3'), true);
  assert.equal(isSupportedExecutorLender('balancer_v2'), true);
  assert.equal(isSupportedExecutorLender('uniswap_v3'), true);
  assert.equal(isSupportedExecutorLender('spark_dai'), false);
});

test('Builder tips are paid from surplus and retain the configured minimum profit', () => {
  const profitAfterRepayment = 1_000n;
  const minProfit = 100n;
  const tip = calculateNativeBuilderTip(profitAfterRepayment, minProfit, 1_000);
  assert.equal(tip, 90n);
  assert.ok(profitAfterRepayment - tip >= minProfit);
  assert.equal(calculateNativeBuilderTip(profitAfterRepayment, minProfit, 10_000), 900n);
  assert.throws(() => calculateNativeBuilderTip(99n, 100n, 1_000), /below minProfit/);
  assert.equal(profitAfterRepayment - calculateNativeBuilderTip(profitAfterRepayment, minProfit, 10_000), minProfit);

  const calldata = encodeExecuteFlashArbitrage({
    lender: 'aave_v3',
    asset: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    amount: ethers.parseEther('1'),
    minProfit: 100n,
    builderTipBps: 400,
    hops: [
      { pool: '0xC31E54c7a869B9FcBEcc14363CF510d1c41fa443', dexType: 0, zeroForOne: true },
    ],
  });
  const adjusted = updateExecuteFlashArbitrageCalldata(calldata, 25n, 600);
  const decoded = flashExecutorInterface.decodeFunctionData('executeFlashArbitrage', adjusted);
  const route = decodePackedRoute(decoded[3]);
  assert.equal(route.minProfit, 125n);
  assert.equal(route.builderTipBps, 600);
});

test('Builder tips are disabled for non-wrapped assets and relays without supported coinbase tips', () => {
  const weth = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
  const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  assert.equal(getBuilderTipBps(1, weth, 'flashbots_fast'), 600);
  assert.equal(getBuilderTipBps(1, usdc, 'flashbots_fast'), 0);
  assert.equal(getBuilderTipBps(1, weth, 'mev_blocker'), 0);
  assert.equal(getBuilderTipBps(137, '0x0d500b1d8e8ef31e21c99d1dba6444d3adf1270', 'flashbots_fast'), 0);
});

test('Fork simulation lender values encode the matching executor enum', () => {
  const asset = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';
  const routeHops = [
    { pool: '0xC31E54c7a869B9FcBEcc14363CF510d1c41fa443', dexType: 0 as const, zeroForOne: true },
  ];
  const expectedLenders = [
    ['aave', 'aave_v3', 0],
    ['balancer', 'balancer_v2', 1],
    ['uniswap', 'uniswap_v3', 2],
  ] as const;

  for (const [requestLender, provider, enumValue] of expectedLenders) {
    const resolvedLender = resolveForkSimulationLender(requestLender);
    assert.equal(resolvedLender, provider);
    assert.ok(resolvedLender);
    const calldata = encodeExecuteFlashArbitrage({
      lender: resolvedLender,
      asset,
      amount: ethers.parseEther('1'),
      minProfit: 0n,
      hops: routeHops,
    });
    const decoded = flashExecutorInterface.decodeFunctionData(
      'executeFlashArbitrage',
      calldata
    );
    assert.equal(Number(decoded[0]), enumValue);
    assert.deepEqual(decodePackedRoute(decoded[3]).hops, [
      { pool: ethers.getAddress(routeHops[0].pool), dexType: 0, zeroForOne: true },
    ]);
  }

  assert.equal(resolveForkSimulationLender('unsupported'), null);
});

test('Token Decimals: resolves 6, 8, 18, and 0 decimals accurately and converts borrow & minProfit in asset units', async () => {
  // 6-decimal USDC on Arbitrum
  const usdcMeta = await resolveTokenDecimals({
    chainId: 'arbitrum',
    address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  });
  assert.equal(usdcMeta.decimals, 6);
  assert.equal(usdcMeta.source, 'registry');

  const sepoliaTokens = [
    ['0x94a9D9AC8a22534E3FaCa9F4e7F2E2cf85d5E4C8', 6],
    ['0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', 6],
    ['0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14', 18],
    ['0xC558DBdd856501FCd9aaF1E62eae57A9F0629a3c', 18],
    ['0xaA8E23Fb1079EA71e0a56F48a2aA51851D8433D0', 6],
  ] as const;
  for (const [address, decimals] of sepoliaTokens) {
    const tokenMeta = await resolveTokenDecimals({ chainId: 'ethereum', address });
    assert.equal(tokenMeta.decimals, decimals);
    assert.equal(tokenMeta.source, 'registry');
  }

  // 8-decimal WBTC on Arbitrum
  const wbtcMeta = await resolveTokenDecimals({
    chainId: 'arbitrum',
    address: '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f',
  });
  assert.equal(wbtcMeta.decimals, 8);

  // 18-decimal USDC on BSC (canonical BSC Bridged USDC)
  const bscUsdcMeta = await resolveTokenDecimals({
    chainId: 'bsc',
    address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d',
  });
  assert.equal(bscUsdcMeta.decimals, 18);

  // 0-decimal token explicit support (must not fall back to 18)
  const zeroDec = await resolveTokenDecimals({
    chainId: 'ethereum',
    address: '0x1111111111111111111111111111111111111111',
    providedDecimals: 0,
  });
  assert.equal(zeroDec.decimals, 0);
  assert.equal(zeroDec.source, 'explicit');

  // Fractional borrow & minProfit denomination in asset units
  const usdcBorrow = parseUsdToTokenUnits({ usdAmount: 25_000, tokenPriceUsd: 1, decimals: 6 });
  assert.equal(usdcBorrow.rawUnits, 25_000_000_000n);

  const wbtcBorrow = parseUsdToTokenUnits({ usdAmount: 30_000, tokenPriceUsd: 60_000, decimals: 8 });
  assert.equal(wbtcBorrow.rawUnits, 50_000_000n); // 0.5 WBTC

  const ethMinProfit = parseUsdToTokenUnits({ usdAmount: 32, tokenPriceUsd: 3200, decimals: 18 });
  assert.equal(ethMinProfit.rawUnits, 10_000_000_000_000_000n); // 0.01 WETH

  // BigInt precision-preserving scaling for 18-decimal assets
  const scaled = scaleBigIntByRatio(ethers.parseEther('10'), 1.005);
  assert.equal(scaled, ethers.parseEther('10.05'));
});

test('Token Decimals: rejects unknown token decimals and out-of-range decimal specifications', async () => {
  await assert.rejects(
    () =>
      resolveTokenDecimals({
        chainId: 'arbitrum',
        address: '0x1111111111111111111111111111111111111111',
      }),
    TokenDecimalError
  );

  assert.throws(() => validateTokenDecimals(-1, 'asset'), TokenDecimalError);
  assert.throws(() => validateTokenDecimals(37, 'asset'), TokenDecimalError);
  assert.throws(() => validateTokenDecimals(18.5, 'asset'), TokenDecimalError);
  assert.throws(() => validateTokenDecimals(Number.NaN, 'asset'), TokenDecimalError);
});

test('Address Validation: rejects invalid and zero addresses without falling back to lending pools', () => {
  assert.throws(
    () => validateRequiredAddress('not-an-address', 'baseAddress'),
    AddressValidationError
  );
  assert.throws(
    () => validateRequiredAddress(ethers.ZeroAddress, 'baseAddress'),
    AddressValidationError
  );
  assert.throws(
    () => validateRequiredAddress(DEAD_BURN_ADDRESS, 'executorAddress', { disallowBurn: true }),
    AddressValidationError
  );
  assert.throws(
    () => validateOptionalAddress('0x123', 'assetAddress', '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1'),
    AddressValidationError
  );

  // Valid optional omission resolves fallback checksum
  const fallback = validateOptionalAddress(
    '',
    'assetAddress',
    '0x82af49447d8a07e3bd95bd0d56f35241523fbab1'
  );
  assert.equal(fallback, '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1');

  // Verify server.ts no longer substitutes aavePoolAddress for invalid baseAddress
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.doesNotMatch(serverSrc, /baseAddress\s*:\s*cfg\.aavePoolAddress/);
});

test('Security & Simulation-Only Policy: enforces LIVE_EXECUTION_ENABLED=false and blocks live broadcasts', async () => {
  const prevEnv = process.env.LIVE_EXECUTION_ENABLED;
  process.env.LIVE_EXECUTION_ENABLED = 'false';
  try {
    const policy = getServerExecutionPolicy();
    assert.equal(policy.liveExecutionEnabled, false);
    assert.equal(policy.simulationOnly, true);
    assert.equal(isLiveExecutionEnabled(), false);

    assert.throws(
      () => assertSimulationOnlyExecutionRequest({ mode: 'onchain' }),
      ExecutionDisabledError
    );
    assert.throws(
      () => assertSimulationOnlyExecutionRequest({ status: 'confirmed' }),
      ExecutionDisabledError
    );
    assert.throws(
      () => assertSimulationOnlyExecutionRequest({ dryRunOnly: false }),
      ExecutionDisabledError
    );
    assert.throws(
      () => assertSimulationOnlyExecutionRequest({ liveExecute: true }),
      ExecutionDisabledError
    );
    assert.throws(
      () => assertSimulationOnlyExecutionRequest({ broadcast: true }),
      ExecutionDisabledError
    );

    assert.doesNotThrow(() =>
      assertSimulationOnlyExecutionRequest({ mode: 'paper_dry_run', status: 'dry_run', dryRunOnly: true })
    );

    await assert.rejects(
      () =>
        executeArbitrageTransaction({
          chainId: 'arbitrum',
          chainIdNum: 42161,
          targetContract: '0x1111111111111111111111111111111111111111',
          calldataHex: '0x1234',
          maxFeePerGasGwei: 0.1,
          maxPriorityFeeGwei: 0.01,
          estimatedGasUnits: 340000,
          dryRunOnly: false,
        }),
      /Live transaction execution is disabled/
    );

    // Audit source code: wallet signing must be gated behind server policy & no server-side private keys exist
    const walletSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'utils', 'wallet.ts'), 'utf8');
    assert.match(walletSrc, /if\s*\(!params\.dryRunOnly\s*&&\s*!policy\.liveExecutionEnabled\)/);
    assert.match(walletSrc, /if\s*\(!policy\.liveExecutionEnabled\)/);
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    assert.doesNotMatch(serverSrc, /new\s+ethers\.Wallet\s*\(/);
    assert.doesNotMatch(serverSrc, /PRIVATE_KEY\s*=\s*["']0x[0-9a-fA-F]{64}["']/);
  } finally {
    if (prevEnv === undefined) delete process.env.LIVE_EXECUTION_ENABLED;
    else process.env.LIVE_EXECUTION_ENABLED = prevEnv;
  }
});

test('Route & Validation Stages: distinguishes observed, estimated_profitable, simulated_route, and verified_deployment', () => {
  // Reference quote must remain 'observed', never 'executable'
  const refEval = evaluateOpportunityEconomics({
    buyPriceUsd: 3100,
    sellPriceUsd: 3150,
    buyDex: 'Uniswap V3',
    sellDex: 'SushiSwap',
    buyLiquidityUsd: 5_000_000,
    sellLiquidityUsd: 5_000_000,
    estGasUsd: 0.5,
    flashProvider: 'balancer_v2',
    dataSource: 'reference_feed',
    baseAddress: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    quoteAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  });
  assert.equal(refEval.status, 'observed');
  assert.equal(refEval.validationStage, 'observed');

  // Unsimulated live quote must be 'estimated_profitable', not 'executable'
  const liveEval = evaluateOpportunityEconomics({
    buyPriceUsd: 3100,
    sellPriceUsd: 3150,
    buyDex: 'Uniswap V3',
    sellDex: 'SushiSwap',
    buyLiquidityUsd: 5_000_000,
    sellLiquidityUsd: 5_000_000,
    estGasUsd: 0.5,
    flashProvider: 'balancer_v2',
    dataSource: 'live_dex',
    baseAddress: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    quoteAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  });
  assert.equal(liveEval.status, 'estimated_profitable');
  assert.equal(liveEval.validationStage, 'estimated_profitable');

  // Router validation & multi-stage summary
  const verifiedRouter = resolveVerifiedDexRouter('arbitrum', 'Camelot V3');
  assert.equal(verifiedRouter.verified, true);
  assert.ok(verifiedRouter.routerAddress);

  const missingRouter = resolveVerifiedDexRouter('arbitrum', 'UnknownUnverifiedDex');
  assert.equal(missingRouter.verified, false);

  const estOnlySummary = buildValidationStageSummary({
    quoteDataSource: 'live_dex',
    quoteValid: true,
    tokensValid: true,
    lenderValid: true,
    routersValid: true,
    economicProfitable: true,
    slippageWithinCap: true,
    poolDepthSafe: true,
    calldataEncoded: true,
    hasSwapCalldata: false,
    executorAddressValid: false,
    executorHasCode: false,
    ethCallPassed: false,
  });
  assert.equal(estOnlySummary.stage, 'estimated_profitable');
  assert.equal(estOnlySummary.verifiedContractAndDeployment, false);

  const verifiedSummary = buildValidationStageSummary({
    quoteDataSource: 'live_dex',
    quoteValid: true,
    tokensValid: true,
    lenderValid: true,
    routersValid: true,
    economicProfitable: true,
    slippageWithinCap: true,
    poolDepthSafe: true,
    calldataEncoded: true,
    hasSwapCalldata: true,
    executorAddressValid: true,
    executorHasCode: true,
    ethCallPassed: true,
  });
  assert.equal(verifiedSummary.stage, 'verified_deployment');
  assert.equal(verifiedSummary.verifiedContractAndDeployment, true);
});

test('Lender checks: decodeAaveReserveData parses active, frozen, paused, flashloan bits and aToken address', () => {
  const expectedAToken = '0xe50fA9b3c56FfB159cB0FCA61F5c9D750e8128c8';
  const buildWord = (bits: bigint) => bits.toString(16).padStart(64, '0');

  // Active (56) + Borrowing (58) + FlashloanEnabled (63)
  const activeMask = (1n << 56n) | (1n << 58n) | (1n << 63n);
  const wordsActive =
    '0x' +
    buildWord(activeMask) +
    Array(7).fill(buildWord(0n)).join('') +
    expectedAToken.toLowerCase().replace('0x', '').padStart(64, '0');

  const activeDecoded = decodeAaveReserveData(wordsActive);
  assert.equal(activeDecoded.isActive, true);
  assert.equal(activeDecoded.isFrozen, false);
  assert.equal(activeDecoded.isPaused, false);
  assert.equal(activeDecoded.flashLoanEnabled, true);
  assert.equal(activeDecoded.aTokenAddress, expectedAToken);

  // Paused (60)
  const pausedMask = activeMask | (1n << 60n);
  const wordsPaused =
    '0x' +
    buildWord(pausedMask) +
    Array(7).fill(buildWord(0n)).join('') +
    expectedAToken.toLowerCase().replace('0x', '').padStart(64, '0');
  const pausedDecoded = decodeAaveReserveData(wordsPaused);
  assert.equal(pausedDecoded.isPaused, true);
  assert.equal(pausedDecoded.flashLoanEnabled, false);
});

test('Lender checks: Balancer 18-decimal fee scaling and Uniswap V3 fee tier conversion', () => {
  assert.equal(balancerFeeWeiToBps(0n), 0);
  assert.equal(balancerFeeWeiToBps(500_000_000_000_000n), 5); // 0.05%
  assert.equal(uniswapFeeTierToBps(100), 1); // 0.01%
  assert.equal(uniswapFeeTierToBps(500), 5); // 0.05%
  assert.equal(uniswapFeeTierToBps(3000), 30); // 0.30%
});

test('Revert decoder: decodes Executor custom errors (InsufficientArbitrageProfit & UnauthorizedCallback)', () => {
  const profitHex = encodeExecutorError('InsufficientArbitrageProfit', [995_000n, 1_015_000n]);
  const decodedProfit = decodeEvmRevertData(profitHex);
  assert.equal(decodedProfit.errorType, 'ExecutorCustomError');
  assert.equal(decodedProfit.name, 'InsufficientArbitrageProfit');
  assert.match(decodedProfit.reason, /995000/);

  const authHex = encodeExecutorError('UnauthorizedCallback', [
    '0x0000000000000000000000000000000000001234',
    '0x794a61358D6845594F94dc1DB02A252b5b4814aD',
  ]);
  const decodedAuth = decodeEvmRevertData(authHex);
  assert.equal(decodedAuth.name, 'UnauthorizedCallback');
  assert.match(decodedAuth.reason, /did not match expected lender/);
});

test('Revert decoder: decodes Aave V3, Balancer BAL#, Uniswap V3, and Solidity Panic revert codes', () => {
  const aavePaused = decodeEvmRevertData(encodeErrorString('29'));
  assert.equal(aavePaused.errorType, 'AaveV3Error');
  assert.match(aavePaused.reason, /RESERVE_PAUSED/);

  const bal507 = decodeEvmRevertData(encodeErrorString('BAL#507'));
  assert.equal(bal507.errorType, 'BalancerVaultError');
  assert.match(bal507.reason, /INSUFFICIENT_FLASH_LOAN_BALANCE/);

  const uniF0 = decodeEvmRevertData(encodeErrorString('F0'));
  assert.equal(uniF0.errorType, 'UniswapV3Error');
  assert.match(uniF0.reason, /token0 balance/);

  const panicDivZero = decodeEvmRevertData(encodePanic(0x12));
  assert.equal(panicDivZero.errorType, 'SolidityPanic');
  assert.match(panicDivZero.reason, /Division or modulo by zero/);
});

test('Solidity contract audit: FlashArbitrageExecutor enforces access control, active flash hash, SafeERC20, and isolated accounting', () => {
  const solPath = path.resolve(process.cwd(), 'contracts', 'FlashArbitrageExecutor.sol');
  const source = fs.readFileSync(solPath, 'utf8');
  assert.match(source, /modifier onlyOwner\(\)/);
  assert.match(source, /modifier nonReentrant\(\)/);
  assert.match(source, /if \(msg\.sender != aavePool\) revert UnauthorizedCallback/);
  assert.match(source, /if \(msg\.sender != balancerVault\) revert UnauthorizedCallback/);
  assert.match(source, /if \(msg\.sender != activePool\) revert UnauthorizedCallback/);
  assert.match(source, /revert InactiveFlashLoan/);
  assert.match(source, /revert InvalidArbParams/);
  assert.match(source, /revert InvalidPoolAsset/);
  assert.match(source, /revert InsufficientArbitrageProfit/);
  assert.match(source, /ACTIVE_FLASH_HASH_SLOT/);
  assert.match(source, /PENDING_BEFORE_BALANCE_SLOT/);
  assert.match(source, /function _decodePackedRoute/);
  assert.match(source, /error InvalidHopCount\(uint256 hopCount\)/);
  assert.match(source, /hopCount > 8/);
  assert.match(source, /calldataload/);
  assert.match(source, /builderTipBps/);
  assert.match(source, /payable\(block\.coinbase\)\.call\{value: tipAmount\}\(""\)/);
  assert.match(source, /IWETHMinimal\.withdraw\.selector/);
  assert.match(source, /NativeBuilderTipUnavailable\(p\.asset\)/);
  assert.match(source, /remainingBalance < remainingRequired/);
  assert.doesNotMatch(source, /abi\.decode/);
  assert.match(source, /tload\(/);
  assert.match(source, /tstore\(/);
  assert.match(source, /beforeBal >= amount/);
  assert.match(source, /_safeApprove/);
  assert.match(source, /_safeTransfer/);
  assert.match(source, /_safeClearAllowance/);
  assert.match(source, /IUniswapV2Pair/);
  assert.match(source, /IUniswapV3DirectPool/);
  assert.match(source, /function uniswapV2Call/);
  assert.match(source, /uniswapV3SwapCallback/);
  assert.match(source, /ACTIVE_HOP_POOL_SLOT/);
  assert.match(source, /abi\.encodePacked\(address\(this\), packedRoute\)/);
  assert.match(source, /if \(initiator != address\(this\)\) revert InvalidInitiator/);
  assert.match(source, /_runFlashSwapRoute/);
  assert.match(source, /function sweepETH/);
  // Must repay borrowedAmount + feePaid on UniV3, never currentBal + feePaid
  assert.doesNotMatch(source, /currentBal\s*\+\s*feePaid/);

  const inactiveHex = encodeExecutorError('InactiveFlashLoan', []);
  assert.equal(decodeEvmRevertData(inactiveHex).name, 'InactiveFlashLoan');
  const invalidParamsHex = encodeExecutorError('InvalidArbParams', []);
  assert.equal(decodeEvmRevertData(invalidParamsHex).name, 'InvalidArbParams');
  const invalidHopCountHex = encodeExecutorError('InvalidHopCount', [9]);
  assert.equal(decodeEvmRevertData(invalidHopCountHex).name, 'InvalidHopCount');
  assert.match(decodeEvmRevertData(invalidHopCountHex).reason, /count 9 is outside/);
  const invalidPoolHex = encodeExecutorError('InvalidPoolAsset', [
    '0xC31E54c7a869B9FcBEcc14363CF510d1c41fa443',
    '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
  ]);
  assert.equal(decodeEvmRevertData(invalidPoolHex).name, 'InvalidPoolAsset');
});

test('Pancake V3 callback shares active-pool authentication and pays positive token deltas', () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'contracts/FlashArbitrageExecutor.sol'),
    'utf8'
  );
  assert.match(
    source,
    /function pancakeV3SwapCallback\([\s\S]*?\)\s*external\s*\{\s*_handleV3SwapCallback\(amount0Delta, amount1Delta, data, false\);/
  );
  const handlerStart = source.indexOf('function _handleV3SwapCallback');
  const handlerEnd = source.indexOf('function _decodeBool', handlerStart);
  assert.ok(handlerStart >= 0 && handlerEnd > handlerStart);
  const handler = source.slice(handlerStart, handlerEnd);
  assert.match(handler, /if \(msg\.sender != activePool\) revert UnauthorizedSwapCallback/);
  assert.match(
    handler,
    /amount0Delta > 0 && amount1Delta <= 0[\s\S]*?_safeTransfer\(pool\.token0\(\), msg\.sender, uint256\(amount0Delta\)\)/
  );
  assert.match(
    handler,
    /amount1Delta > 0 && amount0Delta <= 0[\s\S]*?_safeTransfer\(pool\.token1\(\), msg\.sender, uint256\(amount1Delta\)\)/
  );
});

test('Route & WalletConnect Guards: version-strict router matching and project ID sanitization', async () => {
  // Ethereum V2 and V3 labels resolve to their matching verified router versions.
  const uniV2 = resolveVerifiedDexRouter('ethereum', 'Uniswap V2');
  assert.equal(uniV2.verified, true);
  assert.equal(uniV2.kind, 'uniswap_v2_router');

  const uniV3 = resolveVerifiedDexRouter('ethereum', 'Uniswap V3');
  assert.equal(uniV3.verified, true);
  assert.equal(uniV3.kind, 'uniswap_v3_router');

  const uniV3Underscore = resolveVerifiedDexRouter('arbitrum', 'uniswap_v3');
  assert.equal(uniV3Underscore.verified, true);
  assert.equal(uniV3Underscore.matchedDex, 'Uniswap V3');

  // Project ID sanitization
  assert.equal(sanitizeWalletConnectProjectId('MY_WALLETCONNECT_PROJECT_ID'), '');
  assert.equal(sanitizeWalletConnectProjectId('short123'), '');
  assert.equal(sanitizeWalletConnectProjectId('placeholder_1234567890abcdef'), '');
  assert.equal(sanitizeWalletConnectProjectId('bad id with spaces 12345'), '');
  assert.equal(
    sanitizeWalletConnectProjectId('  "a1b2c3d4e5f60718293a4b5c6d7e8f90"  '),
    'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  );

  cancelPendingWalletConnect();
  await disconnectActiveWallet();
});

test('Quote Data & Pool Parsing: extracts Curve/Balancer compound pool IDs and scales cross-decimal leg quotes', async () => {
  const curveCompound =
    '0xD51a44d3FaE010294C616388b506AcdA1bfAAE46-0xdAC17F958D2ee523a2206206994597C13D831ec7-0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
  assert.equal(extractPoolAddress(curveCompound), '0xD51a44d3FaE010294C616388b506AcdA1bfAAE46');

  const balancerPoolId =
    '0x0297e37f1873D2DAb4487Aa67cD56B58E2F27875000100000000000000000012-0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270';
  assert.equal(extractPoolAddress(balancerPoolId), '0x0297e37f1873D2DAb4487Aa67cD56B58E2F27875');

  assert.equal(extractPoolAddress(ethers.ZeroAddress), null);
  assert.equal(extractPoolAddress('invalid-pool'), null);

  // PancakeSwap V3 across Ethereum, Arbitrum, Base + Camelot Algebra kind
  assert.equal(resolveVerifiedDexRouter('ethereum', 'pancakeswap').verified, true);
  assert.equal(resolveVerifiedDexRouter('arbitrum', 'PancakeSwap V3').verified, true);
  assert.equal(resolveVerifiedDexRouter('base', 'PancakeSwap V3').kind, 'uniswap_v3_v1_router');
  assert.equal(resolveVerifiedDexRouter('arbitrum', 'Camelot V3').kind, 'algebra_v3_router');
  assert.equal(resolveVerifiedDexRouter('base', 'Aerodrome').kind, 'aerodrome_router');

  // 2 WETH (18 dec) at $3200 -> 6400 USDC (6 dec)
  const usdcOut = scaleTokenUnitsAcrossDecimals({
    amountRaw: ethers.parseEther('2'),
    fromDecimals: 18,
    toDecimals: 6,
    priceRatio: 3200,
  });

  test('Pool index matching resolves supported DEX versions for the selected token pair', () => {
    const tokenA = '0x1111111111111111111111111111111111111111';
    const tokenB = '0x2222222222222222222222222222222222222222';
    const pools = [
      {
        chainId: 'base',
        dexId: 'pancakeswap',
        labels: ['v3'],
        pairAddress: '0x3333333333333333333333333333333333333333',
        baseToken: { address: tokenA },
        quoteToken: { address: tokenB },
        liquidity: { usd: 100 },
      },
      {
        chainId: 'base',
        dexId: 'pancakeswap',
        labels: ['v2'],
        pairAddress: '0x4444444444444444444444444444444444444444',
        baseToken: { address: tokenA },
        quoteToken: { address: tokenB },
        liquidity: { usd: 1_000 },
      },
      {
        chainId: 'ethereum',
        dexId: 'sushiswap',
        labels: ['v2'],
        pairAddress: '0x5555555555555555555555555555555555555555',
        baseToken: { address: tokenA },
        quoteToken: { address: tokenB },
        liquidity: { usd: 250 },
      },
      {
        chainId: 'ethereum',
        dexId: 'curve',
        pairAddress: '0x6666666666666666666666666666666666666666',
        baseToken: { address: tokenA },
        quoteToken: { address: tokenB },
        liquidity: { usd: 500 },
      },
      {
        chainId: 'arbitrum',
        dexId: 'camelot',
        labels: ['v3'],
        pairAddress: '0x7777777777777777777777777777777777777777',
        baseToken: { address: tokenA },
        quoteToken: { address: tokenB },
        liquidity: { usd: 750 },
      },
    ];

    assert.equal(
      findIndexedDexPool(pools, 'base', 'PancakeSwap V3', tokenA, tokenB)?.pairAddress,
      '0x3333333333333333333333333333333333333333'
    );
    assert.equal(
      findIndexedDexPool(pools, 'ethereum', 'SushiSwap', tokenA, tokenB)?.pairAddress,
      '0x5555555555555555555555555555555555555555'
    );
    assert.equal(
      findIndexedDexPool(pools, 'ethereum', 'Curve', tokenA, tokenB)?.pairAddress,
      '0x6666666666666666666666666666666666666666'
    );
    assert.equal(
      findIndexedDexPool(pools, 'arbitrum', 'Camelot V3', tokenA, tokenB)?.pairAddress,
      '0x7777777777777777777777777777777777777777'
    );
    assert.deepEqual(
      findIndexedDexPoolCandidates(pools, 'base', 'PancakeSwap V3', tokenA, tokenB)
        .map((pool) => pool.pairAddress),
      ['0x3333333333333333333333333333333333333333']
    );
    assert.equal(findIndexedDexPool(pools, 'base', 'PancakeSwap V2', tokenA, tokenB)?.pairAddress,
      '0x4444444444444444444444444444444444444444');
    assert.equal(findIndexedDexPool(pools, 'base', 'PancakeSwap V3', tokenA, tokenA), null);
    const mergedPairIndexes = mergeIndexedDexPools(
      [pools[0]],
      [{ ...pools[0], liquidity: { usd: 2_000 } }, pools[1]]
    );
    assert.equal(mergedPairIndexes.length, 2);
    assert.equal(mergedPairIndexes[0].liquidity?.usd, 2_000);
    assert.equal(
      findIndexedDexPool(mergedPairIndexes, 'base', 'PancakeSwap V3', tokenB, tokenA)?.pairAddress,
      pools[0].pairAddress
    );
  });
  assert.equal(usdcOut, 6_400_000_000n);
  assert.equal(applySlippageFloor(usdcOut, 25), 6_384_000_000n);

  // Mocked on-chain V3 QuoterV2 ethCall verification
  const quoterV2Iface = new ethers.Interface([
    'function quoteExactInputSingle(tuple(address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
  ]);
  const poolFeeIface = new ethers.Interface(['function fee() external view returns (uint24)']);
  const quoted = await quoteDexLegOnChain({
    chainId: 'arbitrum',
    dexName: 'Uniswap V3',
    routerKind: 'uniswap_v3_router',
    routerAddress: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
    tokenIn: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    tokenOut: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    amountInRaw: ethers.parseEther('1'),
    poolAddress: '0xC6962004f452bE9203591991D15f6b388e09E8D0',
    ethCall: async (_to, data) => {
      if (data.startsWith('0xddca3f43')) {
        return poolFeeIface.encodeFunctionResult('fee', [500]);
      }
      return quoterV2Iface.encodeFunctionResult('quoteExactInputSingle', [3210_500_000n, 0n, 1, 80_000n]);
    },
  });
  assert.ok(quoted);
  assert.equal(quoted.amountOutRaw, 3210_500_000n);
  assert.equal(quoted.feePpm, 500);
});

test('Swap Calldata: encodes direct pool hops instead of router calldata', () => {
  const weth = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';
  const usdc = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
  const executor = '0x1111111111111111111111111111111111111111';
  const pool = '0xC31E54c7a869B9FcBEcc14363CF510d1c41fa443';

  const v3 = encodeDexLegSwapCalldata({
    chainId: 'arbitrum',
    routerKind: 'uniswap_v3_router',
    tokenIn: weth,
    tokenOut: usdc,
    recipient: executor,
    amountInRaw: ethers.parseEther('1'),
    minAmountOutRaw: 3_150_000_000n,
    poolAddress: pool,
  });
  assert.equal(v3.ok, true);
  assert.equal(v3.methodSignature, 'Hop(address,DexType,bool,address,address,address,uint256,bytes32,uint8,uint8)');

  const decoded = ethers.AbiCoder.defaultAbiCoder().decode(
    ['tuple(address pool,uint8 dexType,bool zeroForOne,address recipient,address tokenIn,address tokenOut,uint256 amountOutMinimum,bytes32 poolId,uint8 curveI,uint8 curveJ)'],
    v3.calldata
  )[0];
  assert.equal(decoded.pool, pool);
  assert.equal(decoded.dexType, 1n);
  assert.equal(decoded.tokenIn, weth);
  assert.equal(decoded.tokenOut, usdc);
  assert.equal(decoded.recipient, executor);
  assert.equal(decoded.amountOutMinimum, 3_150_000_000n);
  assert.equal(decoded.curveI, 0n);
  assert.equal(decoded.curveJ, 0n);

  const v2 = encodeDexLegSwapCalldata({
    chainId: 'arbitrum',
    routerKind: 'uniswap_v2_router',
    tokenIn: weth,
    tokenOut: usdc,
    recipient: executor,
    amountInRaw: ethers.parseEther('1'),
    minAmountOutRaw: 3_150_000_000n,
    poolAddress: '0xC31E54c7a869B9FcBEcc14363CF510d1c41fa443',
  });
  assert.equal(v2.ok, true);
  const v2Decoded = ethers.AbiCoder.defaultAbiCoder().decode(
    ['tuple(address pool,uint8 dexType,bool zeroForOne,address recipient,address tokenIn,address tokenOut,uint256 amountOutMinimum,bytes32 poolId,uint8 curveI,uint8 curveJ)'],
    v2.calldata
  )[0];
  assert.equal(v2Decoded.dexType, 0n);

  const aerodrome = encodeDexLegSwapCalldata({
    chainId: 'base',
    routerKind: 'aerodrome_router',
    tokenIn: weth,
    tokenOut: usdc,
    recipient: executor,
    amountInRaw: ethers.parseEther('1'),
    minAmountOutRaw: 3_150_000_000n,
    poolAddress: pool,
  });
  assert.equal(aerodrome.ok, true);
  const aerodromeDecoded = ethers.AbiCoder.defaultAbiCoder().decode(
    ['tuple(address pool,uint8 dexType,bool zeroForOne,address recipient,address tokenIn,address tokenOut,uint256 amountOutMinimum,bytes32 poolId,uint8 curveI,uint8 curveJ)'],
    aerodrome.calldata
  )[0];
  assert.equal(aerodromeDecoded.dexType, 3n);
  assert.equal(getDirectPoolDexType('aerodrome_router'), 'aerodrome');

  const pancakeV3 = encodeDexLegSwapCalldata({
    chainId: 'base',
    routerKind: 'uniswap_v3_v1_router',
    tokenIn: weth,
    tokenOut: usdc,
    recipient: executor,
    amountInRaw: ethers.parseEther('1'),
    minAmountOutRaw: 1n,
    poolAddress: pool,
  });
  assert.equal(pancakeV3.ok, true);
  assert.equal(
    ethers.AbiCoder.defaultAbiCoder().decode(
      ['tuple(address pool,uint8 dexType,bool zeroForOne,address recipient,address tokenIn,address tokenOut,uint256 amountOutMinimum,bytes32 poolId,uint8 curveI,uint8 curveJ)'],
      pancakeV3.calldata
    )[0].dexType,
    1n
  );
  const sushiV2 = encodeDexLegSwapCalldata({
    chainId: 'ethereum',
    routerKind: 'uniswap_v2_router',
    tokenIn: weth,
    tokenOut: usdc,
    recipient: executor,
    amountInRaw: ethers.parseEther('1'),
    minAmountOutRaw: 1n,
    poolAddress: pool,
  });
  assert.equal(sushiV2.ok, true);
  assert.equal(getDirectPoolDexType('uniswap_v2_router'), 'uniswap_v2');

  const curve = encodeDexLegSwapCalldata({
    chainId: 'ethereum',
    routerKind: 'curve_router',
    tokenIn: weth,
    tokenOut: usdc,
    recipient: executor,
    amountInRaw: ethers.parseEther('1'),
    minAmountOutRaw: 1n,
    poolAddress: '0x3333333333333333333333333333333333333333',
    curveRouteParams: {
      poolAddress: '0x3333333333333333333333333333333333333333',
      i: 0,
      j: 2,
      swapType: 1,
      poolType: 2,
      nCoins: 3,
    },
  });
  assert.equal(curve.ok, true);
  const curveDecoded = ethers.AbiCoder.defaultAbiCoder().decode(
    ['tuple(address pool,uint8 dexType,bool zeroForOne,address recipient,address tokenIn,address tokenOut,uint256 amountOutMinimum,bytes32 poolId,uint8 curveI,uint8 curveJ)'],
    curve.calldata
  )[0];
  assert.equal(curveDecoded.dexType, 4n);
  assert.equal(curveDecoded.curveI, 0n);
  assert.equal(curveDecoded.curveJ, 2n);

  const camelot = encodeDexLegSwapCalldata({
    chainId: 'arbitrum',
    routerKind: 'algebra_v3_router',
    tokenIn: weth,
    tokenOut: usdc,
    recipient: executor,
    amountInRaw: ethers.parseEther('1'),
    minAmountOutRaw: 1n,
    poolAddress: pool,
  });
  assert.equal(camelot.ok, true);
  assert.equal(getDirectPoolDexType('algebra_v3_router'), 'camelot_v3');
  assert.equal(
    ethers.AbiCoder.defaultAbiCoder().decode(
      ['tuple(address pool,uint8 dexType,bool zeroForOne,address recipient,address tokenIn,address tokenOut,uint256 amountOutMinimum,bytes32 poolId,uint8 curveI,uint8 curveJ)'],
      camelot.calldata
    )[0].dexType,
    5n
  );

  for (const routerKind of ['solidly_router'] as const) {
    const unsupported = encodeDexLegSwapCalldata({
      chainId: 'arbitrum',
      routerKind,
      tokenIn: weth,
      tokenOut: usdc,
      recipient: executor,
      amountInRaw: ethers.parseEther('1'),
      minAmountOutRaw: 1n,
      poolAddress: pool,
    });
    assert.equal(getDirectPoolDexType(routerKind), null);
    assert.equal(unsupported.ok, false);
    assert.match(unsupported.reason, /no executor direct-pool handler/);
  }
});

test('Alerts: evaluates per-chain gas fee thresholds and profitable opportunity alert rules', () => {
  const sampleChains: ChainTelemetry[] = [
    {
      chainId: 'ethereum',
      chainIdNum: 1,
      name: 'Ethereum Mainnet',
      shortName: 'ETH',
      nativeSymbol: 'ETH',
      isL2: false,
      blockNumber: 21000000,
      baseFeeGwei: 18,
      priorityFeeGwei: 2,
      totalGasGwei: 20,
      nativePriceUsd: 3000,
      l1DataFeeUsd: 0,
      estFlashSwapGasUsd: 20.4,
      rpcLatencyMs: 95,
      rpcStatus: 'healthy',
      rpcEndpoint: 'eth.llamarpc.com',
      updatedAt: Date.now(),
      history: [],
    },
    {
      chainId: 'arbitrum',
      chainIdNum: 42161,
      name: 'Arbitrum One',
      shortName: 'ARB',
      nativeSymbol: 'ETH',
      isL2: true,
      blockNumber: 280000000,
      baseFeeGwei: 0.02,
      priorityFeeGwei: 0,
      totalGasGwei: 0.02,
      nativePriceUsd: 3000,
      l1DataFeeUsd: 0.03,
      estFlashSwapGasUsd: 0.0504,
      rpcLatencyMs: 70,
      rpcStatus: 'healthy',
      rpcEndpoint: 'arbitrum-one-rpc.publicnode.com',
      updatedAt: Date.now(),
      history: [],
    },
  ];

  // Ethereum: 20 Gwei * 340k * $3000 = $20.40 -> breaches 15 Gwei & $18 USD limits
  // Arbitrum: 0.02 Gwei & $0.0504 total w/ L1 fee -> within 0.05 Gwei limit, disabled check ignored
  const breaches = evaluateChainGasAlerts(
    sampleChains,
    {
      ethereum: { enabled: true, maxGwei: 15, maxTxCostUsd: 18 },
      arbitrum: { enabled: true, maxGwei: 0.05, maxTxCostUsd: 0.08 },
    },
    340000
  );
  assert.equal(breaches.length, 1);
  assert.equal(breaches[0].chainId, 'ethereum');
  assert.equal(breaches[0].exceededGwei, true);
  assert.equal(breaches[0].exceededUsd, true);

  // Disabled rule must not breach
  const mutedBreaches = evaluateChainGasAlerts(
    sampleChains,
    {
      ethereum: { enabled: false, maxGwei: 1, maxTxCostUsd: 1 },
    },
    340000
  );
  assert.equal(mutedBreaches.length, 0);

  // Profitable opportunity alerts matching + cooldown deduplication + >25% jump re-trigger
  const baseOpp: ArbitrageOpportunity = {
    id: 'arb-weth-usdc-1',
    chainId: 'arbitrum',
    chainIdNum: 42161,
    chainName: 'Arbitrum One',
    pair: 'WETH/USDC',
    baseSymbol: 'WETH',
    quoteSymbol: 'USDC',
    baseAddress: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    quoteAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    buyDex: 'Camelot V3',
    sellDex: 'Uniswap V3',
    buyPairAddress: '0x1111111111111111111111111111111111111111',
    sellPairAddress: '0x2222222222222222222222222222222222222222',
    buyPriceUsd: 3000,
    sellPriceUsd: 3020,
    grossSpreadBps: 45,
    optimalBorrowUsd: 25000,
    flashLoanProvider: 'balancer_v2',
    flashLoanFeeBps: 0,
    flashLoanFeeUsd: 0,
    dexFeesUsd: 12,
    slippageImpactUsd: 4,
    estGasUsd: 0.05,
    netProfitUsd: 24.5,
    netRoiBps: 9.8,
    buyLiquidityUsd: 200000,
    sellLiquidityUsd: 300000,
    volume24hUsd: 5000000,
    status: 'estimated_profitable',
    blockNumber: 280000000,
    liquidityBlockHeight: 280000000,
    detectedAt: 1_700_000_000_000,
    dataSource: 'live_dex',
    safetyNotes: [],
  };

  const refOpp: ArbitrageOpportunity = {
    ...baseOpp,
    id: 'ref-only',
    dataSource: 'reference_feed',
    status: 'observed',
    netProfitUsd: 99,
  };

  const lowLiqOpp: ArbitrageOpportunity = {
    ...baseOpp,
    id: 'low-liq',
    buyLiquidityUsd: 1000,
  };

  const matches = findMatchingProfitableOpportunities(
    [refOpp, lowLiqOpp, baseOpp],
    DEFAULT_PROFIT_ALERT_CONFIG
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'arb-weth-usdc-1');

  const t0 = 1_700_000_000_000;
  const firstRun = reconcileProfitAlertHistory({
    matches,
    existingHistory: [],
    now: t0,
  });
  assert.equal(firstRun.newlyTriggered.length, 1);

  // Within cooldown + same profit -> deduplicated (no duplicate alert)
  const secondRun = reconcileProfitAlertHistory({
    matches,
    existingHistory: firstRun.nextHistory,
    now: t0 + 10_000,
  });
  assert.equal(secondRun.newlyTriggered.length, 0);

  // Profit spikes >25% -> re-triggers even during cooldown
  const spikedRun = reconcileProfitAlertHistory({
    matches: [{ ...baseOpp, netProfitUsd: 35 }],
    existingHistory: firstRun.nextHistory,
    now: t0 + 20_000,
  });
  assert.equal(spikedRun.newlyTriggered.length, 1);
  assert.equal(spikedRun.newlyTriggered[0].netProfitUsd, 35);
});

test('Execution Analytics: builds cumulative Dry-Run & Real-Time P&L curve, calendar heatmap, and date groups in Zambia CAT', () => {
  const day1 = Date.parse('2026-12-04T10:15:00+02:00');
  const day2Morning = Date.parse('2026-12-05T09:30:00+02:00');
  const day2Evening = Date.parse('2026-12-05T18:45:12+02:00');
  const day3 = Date.parse('2026-12-06T08:05:00+02:00');

  // Verify Zambia CAT (UTC+2) conversion regardless of host OS timezone
  const utcCrossingTs = Date.parse('2026-12-05T22:30:00Z'); // 00:30 CAT on Dec 6
  assert.equal(toZambiaDateKey(utcCrossingTs), '2026-12-06');
  assert.equal(getZambiaDateParts(utcCrossingTs).hour, 0);
  const zambiaMorningTs = Date.parse('2026-12-06T05:44:00Z'); // 07:44 AM CAT
  assert.match(formatZambiaTime(zambiaMorningTs, { includeSeconds: false }), /^7:44 AM CAT$/);

  const records: ContractExecutionRecord[] = [
    {
      id: 'exec-1',
      chainId: 'arbitrum',
      chainIdNum: 42161,
      chainName: 'Arbitrum One',
      pair: 'WETH/USDC',
      route: 'Camelot V3 -> Uniswap V3',
      flashLoanProvider: 'balancer_v2',
      targetContract: '0x1111111111111111111111111111111111111111',
      calldataHex: '0x1234',
      borrowUsd: 20000,
      expectedNetProfitUsd: 25,
      isDryRun: true,
      estimatedGasUnits: 340000,
      maxFeePerGasGwei: 0.1,
      maxPriorityFeeGwei: 0.01,
      status: 'dry_run',
      mode: 'paper_dry_run',
      detail: 'Sim ok',
      createdAt: day1,
      executedAt: day1,
    },
    {
      id: 'exec-2',
      chainId: 'base',
      chainIdNum: 8453,
      chainName: 'Base',
      pair: 'cbETH/USDC',
      route: 'Aerodrome -> Uniswap V3',
      flashLoanProvider: 'balancer_v2',
      targetContract: '0x1111111111111111111111111111111111111111',
      calldataHex: '0x1234',
      borrowUsd: 15000,
      expectedNetProfitUsd: -10,
      isDryRun: true,
      estimatedGasUnits: 340000,
      maxFeePerGasGwei: 0.05,
      maxPriorityFeeGwei: 0.01,
      status: 'dry_run',
      mode: 'paper_dry_run',
      detail: 'Sim loss',
      createdAt: day2Morning,
      executedAt: day2Morning,
    },
    {
      id: 'exec-3',
      chainId: 'ethereum',
      chainIdNum: 1,
      chainName: 'Ethereum Mainnet',
      pair: 'WBTC/WETH',
      route: 'Curve -> Uniswap V3',
      flashLoanProvider: 'aave_v3',
      targetContract: '0x1111111111111111111111111111111111111111',
      calldataHex: '0x1234',
      borrowUsd: 40000,
      expectedNetProfitUsd: 120,
      isDryRun: false,
      estimatedGasUnits: 340000,
      maxFeePerGasGwei: 18,
      maxPriorityFeeGwei: 1,
      status: 'confirmed',
      mode: 'onchain',
      detail: 'Real tx',
      createdAt: day2Evening,
      executedAt: day2Evening,
    },
    {
      id: 'exec-4',
      chainId: 'arbitrum',
      chainIdNum: 42161,
      chainName: 'Arbitrum One',
      pair: 'ARB/USDC',
      route: 'Uniswap V3 -> SushiSwap',
      flashLoanProvider: 'balancer_v2',
      targetContract: '0x1111111111111111111111111111111111111111',
      calldataHex: '0x1234',
      borrowUsd: 10000,
      expectedNetProfitUsd: 100,
      isDryRun: true,
      estimatedGasUnits: 340000,
      maxFeePerGasGwei: 0.1,
      maxPriorityFeeGwei: 0.01,
      status: 'dry_run',
      mode: 'paper_dry_run',
      detail: 'Sim ok',
      createdAt: day3,
      executedAt: day3,
    },
  ];

  const ledger: DryRunLedgerSummary = {
    startingBalanceUsd: 10_000,
    currentBalanceUsd: 10_115,
    netPnlUsd: 115,
    roiPct: 1.15,
    totalProfitUsd: 125,
    totalLossUsd: 10,
    totalFeesAndGasUsd: 3,
    totalVolumeUsd: 45_000,
    dryRunCount: 3,
    winningCount: 2,
    losingCount: 1,
    revertedCount: 0,
    winRatePct: 66.7,
    resetAt: day1 - 10_000,
  };

  const timeline = buildPnlTimeline({
    executions: records,
    dryRunLedger: ledger,
    walletBalanceHistory: [
      { timestamp: day1 + 1000, totalUsd: 5000 },
      { timestamp: day3 + 1000, totalUsd: 5040 },
    ],
  });

  // Baseline + 4 execution events + 2 wallet snapshots = 7 points
  assert.equal(timeline.length, 7);
  const last = timeline[timeline.length - 1];
  assert.equal(last.dryRunPnlUsd, 115); // 25 - 10 + 100
  assert.equal(last.dryRunBalanceUsd, 10_115);
  assert.equal(last.realTimePnlUsd, 160); // 120 confirmed + (5040 - 5000) wallet delta
  assert.equal(last.realTimeBalanceUsd, 5160);

  // Calendar heatmap intensity ranking (day 2: -10 + 120 = +110 peak, day 3: +100, day 1: +25)
  const dailyMap = buildDailyPnlMap(records, 'combined');
  const grid = buildCalendarMonthGrid(2026, 11, dailyMap, day3);
  assert.equal(grid.cells.length, 42);
  assert.equal(grid.maxProfitUsd, 110);
  assert.equal(grid.monthNetPnlUsd, 235);
  assert.equal(grid.activeDays, 3);

  const day2Cell = grid.cells.find((c) => c.dateKey === toLocalDateKey(day2Evening));
  const day1Cell = grid.cells.find((c) => c.dateKey === toLocalDateKey(day1));
  assert.equal(day2Cell?.intensityLevel, 4); // highest profit day -> max color intensity
  assert.equal(day1Cell?.intensityLevel, 1);

  // Chronological grouping by date (3 distinct dates, newest first)
  const groups = groupExecutionsByDate(records, day3);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].dateKey, toLocalDateKey(day3));
  assert.equal(groups[1].items.length, 2);
  assert.equal(groups[1].dayDryRunPnlUsd, -10);
  assert.equal(groups[1].dayRealTimePnlUsd, 120);
});

test('Live Wallet Readiness: LIVE_EXECUTION_ENABLED=true unlocks policy and wallet deploy/exec require connected signer', async () => {
  const prevEnv = process.env.LIVE_EXECUTION_ENABLED;
  try {
    process.env.LIVE_EXECUTION_ENABLED = 'true';
    const unlocked = getServerExecutionPolicy();
    assert.equal(unlocked.liveExecutionEnabled, true);
    assert.equal(unlocked.simulationOnly, false);
    assert.equal(isLiveExecutionEnabled(), true);
    assert.doesNotThrow(() =>
      assertSimulationOnlyExecutionRequest({ mode: 'onchain', status: 'confirmed', dryRunOnly: false })
    );

    // Without a browser wallet connected, deployment rejects cleanly even when unlocked
    await assert.rejects(
      () =>
        deployExecutorWithWallet({
          chainId: 'arbitrum',
          chainIdNum: 42161,
          deployDataHex: FLASH_EXECUTOR_BYTECODE,
        }),
      /Connect MetaMask/i
    );

    // Paper dry-runs must succeed even when using placeholder DEAD_BURN_ADDRESS (no contract deployed yet)
    const paperReceipt = await executeArbitrageTransaction({
      chainId: 'arbitrum',
      chainIdNum: 42161,
      targetContract: DEAD_BURN_ADDRESS,
      calldataHex: '0x12345678',
      maxFeePerGasGwei: 0.1,
      maxPriorityFeeGwei: 0.01,
      estimatedGasUnits: 340000,
      dryRunOnly: true,
    });
    assert.equal(paperReceipt.mode, 'paper_dry_run');
    assert.equal(paperReceipt.status, 'simulated');

    // Live execution must still reject burn/zero placeholder addresses even when LIVE_EXECUTION_ENABLED=true
    await assert.rejects(
      () =>
        executeArbitrageTransaction({
          chainId: 'arbitrum',
          chainIdNum: 42161,
          targetContract: DEAD_BURN_ADDRESS,
          calldataHex: '0x12345678',
          maxFeePerGasGwei: 0.1,
          maxPriorityFeeGwei: 0.01,
          estimatedGasUnits: 340000,
          dryRunOnly: false,
        }),
      /burn\/zero/i
    );

    // Mode switching helper enforces server lock and honors Simulation <-> Live toggles when unlocked
    assert.deepEqual(resolveEffectiveExecutionMode(false, 'live'), {
      mode: 'simulation',
      effectiveLive: false,
      lockedByServer: true,
    });
    assert.deepEqual(resolveEffectiveExecutionMode(true, 'simulation'), {
      mode: 'simulation',
      effectiveLive: false,
      lockedByServer: false,
    });
    assert.deepEqual(resolveEffectiveExecutionMode(true, 'live'), {
      mode: 'live',
      effectiveLive: true,
      lockedByServer: false,
    });
  } finally {
    if (prevEnv === undefined) delete process.env.LIVE_EXECUTION_ENABLED;
    else process.env.LIVE_EXECUTION_ENABLED = prevEnv;
  }
});

test('DEX Labels, Curve & Balancer Quoting/Calldata, and Patch Offsets: verifies CurveRouterNG, Balancer Vault, V3 tier fallback, and Sim/Live executor books', async () => {
  // formatDexName respects DexScreener pool labels (v2/v3/v4)
  assert.equal(formatDexName('uniswap', ['v2']), 'Uniswap V2');
  assert.equal(formatDexName('uniswap', ['v4']), 'Uniswap V4');
  assert.equal(formatDexName('sushiswap', ['v3']), 'SushiSwap V3');
  assert.equal(formatDexName('pancakeswap', ['v2']), 'PancakeSwap V2');

  // Verified routers for Curve (Eth/Arb/Op), SushiSwap V3 (Arb/Base), Uniswap V2 (Arb/Base/Op/Poly)
  assert.equal(resolveVerifiedDexRouter('ethereum', 'Curve').kind, 'curve_router');
  assert.equal(resolveVerifiedDexRouter('arbitrum', 'Curve').verified, true);
  assert.equal(resolveVerifiedDexRouter('arbitrum', 'SushiSwap V3').kind, 'uniswap_v3_v1_router');
  assert.equal(resolveVerifiedDexRouter('arbitrum', 'Uniswap V2').verified, true);
  assert.equal(resolveVerifiedDexRouter('ethereum', 'Uniswap V2').verified, true);

  // V3 tier fallback: poolFee=3000 throws/returns 0n, falls back to 500
  const quoterV2Iface = new ethers.Interface([
    'function quoteExactInputSingle(tuple(address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
  ]);
  const poolFeeIface = new ethers.Interface(['function fee() external view returns (uint24)']);
  const v3FallbackQuote = await quoteDexLegOnChain({
    chainId: 'arbitrum',
    dexName: 'Uniswap V3',
    routerKind: 'uniswap_v3_router',
    routerAddress: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
    tokenIn: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    tokenOut: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    amountInRaw: ethers.parseEther('1'),
    poolAddress: '0xC6962004f452bE9203591991D15f6b388e09E8D0',
    ethCall: async (_to, data) => {
      if (data.startsWith('0xddca3f43')) {
        return poolFeeIface.encodeFunctionResult('fee', [3000]);
      }
      const [decoded] = quoterV2Iface.decodeFunctionData('quoteExactInputSingle', data);
      if (Number(decoded.fee) === 3000) {
        throw new Error('Tier 3000 reverted');
      }
      if (Number(decoded.fee) === 500) {
        return quoterV2Iface.encodeFunctionResult('quoteExactInputSingle', [3_205_000_000n, 0n, 1, 70_000n]);
      }
      throw new Error('Other tier unused');
    },
  });
  assert.ok(v3FallbackQuote);
  assert.equal(v3FallbackQuote.amountOutRaw, 3_205_000_000n);
  assert.equal(v3FallbackQuote.feePpm, 500);

  // Balancer V2 quoting + Vault.swap calldata + offset 356 patching
  const wbtc = '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599';
  const weth = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
  const usdt = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const executor = '0x1111111111111111111111111111111111111111';
  const samplePoolId = '0x0297e37f1873d2dab4487aa67cd56b58e2f27875000100000000000000000012';
  const balQueryIface = new ethers.Interface([
    'function queryBatchSwap(uint8 kind, tuple(bytes32 poolId, uint256 assetInIndex, uint256 assetOutIndex, uint256 amount, bytes userData)[] swaps, address[] assets, tuple(address sender, bool fromInternalBalance, address payable recipient, bool toInternalBalance) funds) external returns (int256[] assetDeltas)',
  ]);

  const balQuote = await quoteDexLegOnChain({
    chainId: 'ethereum',
    dexName: 'Balancer V2',
    routerKind: 'balancer_vault',
    routerAddress: '0xBA12222222228d8Ba445958a75a0704d566BF2C8',
    tokenIn: wbtc,
    tokenOut: weth,
    amountInRaw: 100_000_000n,
    rawPairAddress: `${samplePoolId}-${weth}`,
    ethCall: async () => balQueryIface.encodeFunctionResult('queryBatchSwap', [[100_000_000n, -31_400_000_000_000_000_000n]]),
  });
  assert.ok(balQuote);
  assert.equal(balQuote.amountOutRaw, 31_400_000_000_000_000_000n);
  assert.equal(balQuote.balancerPoolId, samplePoolId);

  const balEncoded = encodeDexLegSwapCalldata({
    chainId: 'ethereum',
    routerKind: 'balancer_vault',
    tokenIn: wbtc,
    tokenOut: weth,
    recipient: executor,
    amountInRaw: 100_000_000n,
    minAmountOutRaw: 31_000_000_000_000_000_000n,
    balancerPoolId: balQuote.balancerPoolId,
    poolAddress: '0xBA12222222228d8Ba445958a75a0704d566BF2C8',
  });
  assert.equal(balEncoded.ok, true);
  assert.equal(balEncoded.methodSignature, 'Hop(address,DexType,bool,address,address,address,uint256,bytes32,uint8,uint8)');

  // CurveRouterNG quoting + exchange calldata + offset 1156 patching
  const curvePool = '0xD51a44d3FaE010294C616388b506AcdA1bfAAE46';
  const curveCoinsIface = new ethers.Interface(['function coins(uint256) external view returns (address)']);
  const curveNgIface = new ethers.Interface([
    'function get_dy(address[11] _route, uint256[5][5] _swap_params, uint256 _amount, address[5] _pools) external view returns (uint256)',
  ]);
  const curveQuote = await quoteDexLegOnChain({
    chainId: 'ethereum',
    dexName: 'Curve',
    routerKind: 'curve_router',
    routerAddress: '0x16C6521Dff6baB339122a0FE25a9116693265353',
    tokenIn: wbtc,
    tokenOut: weth,
    amountInRaw: 100_000_000n,
    poolAddress: curvePool,
    ethCall: async (_to, data) => {
      if (data.startsWith('0xc6610657')) {
        const [idx] = curveCoinsIface.decodeFunctionData('coins', data);
        const list = [usdt, wbtc, weth];
        if (Number(idx) < list.length) {
          return curveCoinsIface.encodeFunctionResult('coins', [list[Number(idx)]]);
        }
        throw new Error('out of bounds');
      }
      return curveNgIface.encodeFunctionResult('get_dy', [31_500_000_000_000_000_000n]);
    },
  });
  assert.ok(curveQuote);
  assert.equal(curveQuote.amountOutRaw, 31_500_000_000_000_000_000n);
  assert.ok(curveQuote.curveRouteParams);
  assert.equal(curveQuote.curveRouteParams.i, 1);
  assert.equal(curveQuote.curveRouteParams.j, 2);

  const curveEncoded = encodeDexLegSwapCalldata({
    chainId: 'ethereum',
    routerKind: 'curve_router',
    tokenIn: wbtc,
    tokenOut: weth,
    recipient: executor,
    amountInRaw: 100_000_000n,
    minAmountOutRaw: 31_200_000_000_000_000_000n,
    curveRouteParams: curveQuote.curveRouteParams,
    poolAddress: curvePool,
  });
  assert.equal(curveEncoded.ok, true);

  // Per-chain Simulation vs Live Executor Address Books
  const simEth = createSimulatedExecutorAddress({ chainId: 'ethereum' });
  const simArb = createSimulatedExecutorAddress({ chainId: 'arbitrum' });
  assert.ok(ethers.isAddress(simEth.contractAddress));
  assert.notEqual(simEth.contractAddress, DEAD_BURN_ADDRESS);
  assert.notEqual(simEth.contractAddress, simArb.contractAddress);

  const liveArb = '0x2222222222222222222222222222222222222222';
  const simBook = sanitizeAddressBook({ ethereum: simEth.contractAddress, arbitrum: simArb.contractAddress });
  const liveBook = sanitizeAddressBook({ arbitrum: liveArb });

  assert.equal(
    resolveChainExecutorAddress({
      chainId: 'arbitrum',
      executionMode: 'simulation',
      simAddresses: simBook,
      liveAddresses: liveBook,
    }),
    simArb.contractAddress
  );
  assert.equal(
    resolveChainExecutorAddress({
      chainId: 'arbitrum',
      executionMode: 'live',
      simAddresses: simBook,
      liveAddresses: liveBook,
    }),
    liveArb
  );
  assert.equal(
    resolveChainExecutorAddress({
      chainId: 'ethereum',
      executionMode: 'live',
      simAddresses: simBook,
      liveAddresses: liveBook,
    }),
    DEAD_BURN_ADDRESS
  );

  // Environment variable executor addresses + fallback precedence
  const envFallbackAddr = '0x3333333333333333333333333333333333333333';
  const envBook = readEnvExecutorAddresses({
    EXECUTOR_ADDRESS_ETHEREUM: '0xb9842f2d8e195498aa3da0a317325397dbd9c93',
    EXECUTOR_ADDRESS_BASE: envFallbackAddr,
    EXECUTOR_ADDRESS_ARBITRUM: '',
    EXECUTOR_ADDRESS_OPTIMISM: DEAD_BURN_ADDRESS,
  });
  assert.equal(envBook.ethereum, '0xb9842f2d8e195498aa3da0a317325397dbd9c93');
  assert.equal(envBook.base, envFallbackAddr);
  assert.equal(envBook.arbitrum, undefined);
  assert.equal(envBook.optimism, undefined);

  assert.equal(
    resolveChainExecutorAddress({
      chainId: 'base',
      executionMode: 'live',
      simAddresses: simBook,
      liveAddresses: liveBook,
      envAddresses: envBook,
    }),
    envFallbackAddr
  );
  // Explicit local override still takes precedence over env fallback
  assert.equal(
    resolveChainExecutorAddress({
      chainId: 'arbitrum',
      executionMode: 'live',
      simAddresses: simBook,
      liveAddresses: liveBook,
      envAddresses: { arbitrum: envFallbackAddr },
    }),
    liveArb
  );
});

test('Profit Sweep Encoders: encodes sweepToken and sweepETH calldata cleanly and rejects zero addresses', () => {
  const tokenAddr = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
  const recipientAddr = '0x742d35Cc6634C0532925a3b844Bc454e4438f44e';

  const sweepTokenData = encodeSweepToken(tokenAddr, recipientAddr);
  const decodedToken = flashExecutorInterface.decodeFunctionData('sweepToken', sweepTokenData);
  assert.equal(decodedToken[0], tokenAddr);
  assert.equal(decodedToken[1], recipientAddr);

  const sweepEthData = encodeSweepETH(recipientAddr);
  const decodedEth = flashExecutorInterface.decodeFunctionData('sweepETH', sweepEthData);
  assert.equal(decodedEth[0], recipientAddr);

  assert.throws(() => encodeSweepToken(ethers.ZeroAddress, recipientAddr), /Invalid or zero ERC-20/);
  assert.throws(() => encodeSweepToken(tokenAddr, ethers.ZeroAddress), /Invalid or zero recipient/);
  assert.throws(() => encodeSweepETH(ethers.ZeroAddress), /Invalid or zero recipient/);
});

test('Flashbots Protect Integration: resolves mainnet/sepolia RPC targets, validates raw tx & hash inputs, and preserves policy/key guardrails', () => {
  const fastMainnet = resolveFlashbotsRpcTarget('flashbots_fast', 1);
  assert.equal(fastMainnet?.rpcUrl, 'https://rpc.flashbots.net/fast');
  assert.equal(fastMainnet?.protectStatusBaseUrl, 'https://protect.flashbots.net/tx');

  const stdMainnet = resolveFlashbotsRpcTarget('flashbots', 1);
  assert.equal(stdMainnet?.rpcUrl, 'https://rpc.flashbots.net');

  const mevBlocker = resolveFlashbotsRpcTarget('mev_blocker', 1);
  assert.equal(mevBlocker?.rpcUrl, 'https://rpc.mevblocker.io/noreverts');
  assert.equal(mevBlocker?.protectStatusBaseUrl, null);

  const sepolia = resolveFlashbotsRpcTarget('flashbots_fast', 11155111);
  assert.equal(sepolia?.rpcUrl, 'https://rpc-sepolia.flashbots.net');
  assert.equal(sepolia?.protectStatusBaseUrl, 'https://protect-sepolia.flashbots.net/tx');

  assert.equal(resolveFlashbotsRpcTarget('public_mempool', 1), null);
  assert.equal(resolveFlashbotsRpcTarget('flashbots_fast', 42161), null);

  assert.equal(isFlashbotsMode('flashbots_fast'), true);
  assert.equal(isFlashbotsMode('flashbots'), true);
  assert.equal(isFlashbotsMode('mev_blocker'), false);
  assert.equal(formatMevProtectionLabel('flashbots_fast'), 'Flashbots Protect Fast');

  const sampleHash = `0x${'ab'.repeat(32)}`;
  assert.equal(isValidTxHash(sampleHash), true);
  assert.equal(isValidTxHash('0x1234'), false);
  assert.equal(
    getFlashbotsProtectTxUrl(sampleHash, 1),
    `https://protect.flashbots.net/tx/${sampleHash}`
  );
  assert.equal(
    getFlashbotsProtectTxUrl(sampleHash, 11155111),
    `https://protect-sepolia.flashbots.net/tx/${sampleHash}`
  );

  // Raw signed tx hex validation: even length >= 32 bytes, 0x-prefixed
  assert.equal(isValidSignedRawTxHex(`0x02f8${'11'.repeat(40)}`), true);
  assert.equal(isValidSignedRawTxHex(`0x02f8${'11'.repeat(40)}a`), false); // odd length
  assert.equal(isValidSignedRawTxHex('0x1234'), false);
  assert.equal(isValidSignedRawTxHex('not-hex'), false);

  // Confirm server.ts enforces LIVE_EXECUTION_ENABLED & rejects public_mempool on /api/flashbots/send-raw
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.match(serverSrc, /app\.post\('\/api\/flashbots\/send-raw'/);
  assert.match(serverSrc, /if\s*\(!policy\.liveExecutionEnabled\)/);
  assert.match(serverSrc, /if\s*\(mode\s*===\s*'public_mempool'\)/);
  assert.doesNotMatch(serverSrc, /new\s+ethers\.Wallet\s*\(/);
});

test('Block Age Validation & Live Net-Profit Gate: filters stale blocks (>2) and blocks unprofitable live broadcasts', () => {
  assert.equal(MAX_OPPORTUNITY_BLOCK_AGE, 2);

  // Fresh opportunity: blockAge === 2 passes
  const freshEval = evaluateOpportunityBlockAge(
    {
      chainId: 'ethereum',
      blockNumber: 21000000,
      liquidityBlockHeight: 21000000,
    },
    { ethereum: 21000002 }
  );
  assert.equal(freshEval.currentBlock, 21000002);
  assert.equal(freshEval.liquidityBlockHeight, 21000000);
  assert.equal(freshEval.blockAge, 2);
  assert.equal(freshEval.isStale, false);

  // Stale opportunity: blockAge === 3 (> 2) is marked stale
  const staleEval = evaluateOpportunityBlockAge(
    {
      chainId: 'ethereum',
      blockNumber: 21000001,
      liquidityBlockHeight: 21000000,
    },
    { ethereum: 21000003 }
  );
  assert.equal(staleEval.currentBlock, 21000003);
  assert.equal(staleEval.blockAge, 3);
  assert.equal(staleEval.isStale, true);

  // Profit gate passes only when pre-gas edge > estimatedGasCost + slippageBuffer
  const passingGate = evaluateLiveProfitGate({
    grossSpreadUsd: 180,
    dexFeeUsd: 20,
    flashLoanFeeUsd: 10,
    mevBribeUsd: 5,
    estimatedGasCostUsd: 18,
    borrowUsd: 10_000,
    slippageBps: 50, // $50 slippage buffer -> threshold $68 < $145 pre-gas edge
  });
  assert.equal(passingGate.passed, true);
  assert.equal(passingGate.expectedProfitBeforeGasUsd, 145);
  assert.equal(passingGate.requiredThresholdUsd, 68);
  assert.equal(passingGate.expectedNetProfitUsd, 127);

  // Profit gate blocks when gas + slippage buffer exceeds pre-gas edge
  const blockedGate = evaluateLiveProfitGate({
    grossSpreadUsd: 80,
    dexFeeUsd: 20,
    flashLoanFeeUsd: 10,
    mevBribeUsd: 0,
    estimatedGasCostUsd: 15,
    borrowUsd: 10_000,
    slippageBps: 50, // $50 slippage buffer -> threshold $65 > $50 pre-gas edge
  });
  assert.equal(blockedGate.passed, false);
  assert.equal(blockedGate.requiredThresholdUsd, 65);
  assert.match(blockedGate.reason, /Profit gate blocked broadcast/);
});

test('Live Mode Safety Gates: kill switch, loss cap, gas ceiling, and zero silent fallback to paper_dry_run', async () => {
  const prevEnv = process.env.LIVE_EXECUTION_ENABLED;
  try {
    process.env.LIVE_EXECUTION_ENABLED = 'true';
    const validExecutor = '0x4444444444444444444444444444444444444444';

    // 1) Emergency Pause / Kill Switch blocks live execution immediately
    await assert.rejects(
      () =>
        executeArbitrageTransaction({
          chainId: 'arbitrum',
          chainIdNum: 42161,
          targetContract: validExecutor,
          calldataHex: '0x12345678',
          maxFeePerGasGwei: 0.1,
          maxPriorityFeeGwei: 0.01,
          estimatedGasUnits: 340000,
          dryRunOnly: false,
          emergencyPaused: true,
        }),
      /Emergency Pause \/ Kill Switch/i
    );

    // 2) Daily Live Loss Limit blocks live execution when breached
    await assert.rejects(
      () =>
        executeArbitrageTransaction({
          chainId: 'arbitrum',
          chainIdNum: 42161,
          targetContract: validExecutor,
          calldataHex: '0x12345678',
          maxFeePerGasGwei: 0.1,
          maxPriorityFeeGwei: 0.01,
          estimatedGasUnits: 340000,
          dryRunOnly: false,
          dailyLossLimitUsd: 100,
          todayLiveLossUsd: 120,
        }),
      /Daily Live Loss Limit/i
    );

    // 3) Max Gas ceiling blocks live execution before signing
    await assert.rejects(
      () =>
        executeArbitrageTransaction({
          chainId: 'ethereum',
          chainIdNum: 1,
          targetContract: validExecutor,
          calldataHex: '0x12345678',
          maxFeePerGasGwei: 85,
          maxPriorityFeeGwei: 2,
          estimatedGasUnits: 340000,
          dryRunOnly: false,
          maxGasGwei: 40,
        }),
      /exceeds configured Max Gas ceiling/i
    );

    // 4) Missing wallet on live path throws instead of silently returning paper_dry_run
    await assert.rejects(
      () =>
        executeArbitrageTransaction({
          chainId: 'arbitrum',
          chainIdNum: 42161,
          targetContract: validExecutor,
          calldataHex: '0x12345678',
          maxFeePerGasGwei: 0.1,
          maxPriorityFeeGwei: 0.01,
          estimatedGasUnits: 340000,
          dryRunOnly: false,
        }),
      /Connect MetaMask/i
    );

    // Confirm wallet.ts runs eth_getCode + eth_syncing pre-flight and blocks onchain (never silent paper_dry_run)
    const walletSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/wallet.ts'), 'utf8');
    assert.match(walletSrc, /getCode\(to\)/);
    assert.match(walletSrc, /eth_syncing/);
    assert.match(walletSrc, /assertLiveMevRoute/);
    assert.match(walletSrc, /updateExecuteFlashArbitrageCalldata/);
    assert.match(walletSrc, /actualEstimatedGasCostUsd/);
    assert.match(walletSrc, /Blocked Live broadcast/);
  } finally {
    if (prevEnv === undefined) delete process.env.LIVE_EXECUTION_ENABLED;
    else process.env.LIVE_EXECUTION_ENABLED = prevEnv;
  }
});

test('Batch Multi-Call Execute: encodes executeBatchFlashArbitrage, rejects pool/chain conflicts, and auto-selects disjoint routes', () => {
  const weth = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';
  const usdc = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
  const wbtc = ethers.getAddress('0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f');
  const arb = '0x912CE59144191C1204E64559FE8253a0e49E6548';

  const batchCalldata = encodeExecuteBatchFlashArbitrage([
    {
      lender: 'balancer_v2',
      asset: weth,
      amount: ethers.parseEther('5'),
      minProfit: ethers.parseEther('0.01'),
      hops: [{ pool: '0xC31E54c7a869B9FcBEcc14363CF510d1c41fa443', dexType: 0, zeroForOne: true }],
    },
    {
      lender: 'aave_v3',
      asset: wbtc,
      amount: 50_000_000n,
      minProfit: 10_000n,
      hops: [{ pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD', dexType: 1, zeroForOne: false }],
    },
  ]);

  const decodedBatch = flashExecutorInterface.decodeFunctionData(
    'executeBatchFlashArbitrage',
    batchCalldata
  );
  assert.equal(decodedBatch[0].length, 2);
  assert.equal(decodedBatch[0][0].asset, weth);
  assert.equal(decodedBatch[0][1].asset, wbtc);
  assert.equal(decodePackedRoute(decodedBatch[0][0].route).minProfit, ethers.parseEther('0.01'));
  assert.throws(() => encodeExecuteBatchFlashArbitrage([]), /between 1 and 10/);

  const mkOpp = (overrides: Partial<ArbitrageOpportunity>): ArbitrageOpportunity => ({
    id: 'opp-1',
    chainId: 'arbitrum',
    chainIdNum: 42161,
    chainName: 'Arbitrum One',
    pair: 'WETH/USDC',
    baseSymbol: 'WETH',
    quoteSymbol: 'USDC',
    baseAddress: weth,
    quoteAddress: usdc,
    buyDex: 'Camelot V3',
    sellDex: 'Uniswap V3',
    buyPairAddress: '0x1111111111111111111111111111111111111111',
    sellPairAddress: '0x2222222222222222222222222222222222222222',
    buyPriceUsd: 3000,
    sellPriceUsd: 3015,
    grossSpreadBps: 50,
    optimalBorrowUsd: 15_000,
    flashLoanProvider: 'balancer_v2',
    flashLoanFeeBps: 0,
    flashLoanFeeUsd: 0,
    dexFeesUsd: 12,
    slippageImpactUsd: 3,
    estGasUsd: 0.08,
    netProfitUsd: 35,
    netRoiBps: 23.3,
    buyLiquidityUsd: 400_000,
    sellLiquidityUsd: 500_000,
    volume24hUsd: 2_000_000,
    status: 'estimated_profitable',
    blockNumber: 280000100,
    liquidityBlockHeight: 280000100,
    detectedAt: Date.now(),
    dataSource: 'live_dex',
    safetyNotes: [],
    ...overrides,
  });

  const leadOpp = mkOpp({ id: 'lead' });
  const sharedPoolOpp = mkOpp({
    id: 'shared-pool',
    pair: 'ARB/USDC',
    baseSymbol: 'ARB',
    baseAddress: arb,
    buyPairAddress: '0x2222222222222222222222222222222222222222', // collides with lead's sellPairAddress
    sellPairAddress: '0x3333333333333333333333333333333333333333',
    netProfitUsd: 42,
  });
  const differentChainOpp = mkOpp({
    id: 'diff-chain',
    chainId: 'base',
    chainIdNum: 8453,
    chainName: 'Base',
    buyPairAddress: '0x4444444444444444444444444444444444444444',
    sellPairAddress: '0x5555555555555555555555555555555555555555',
    netProfitUsd: 50,
  });
  const staleOpp = mkOpp({
    id: 'stale',
    pair: 'WBTC/USDC',
    baseSymbol: 'WBTC',
    baseAddress: wbtc,
    buyPairAddress: '0x6666666666666666666666666666666666666666',
    sellPairAddress: '0x7777777777777777777777777777777777777777',
    liquidityBlockHeight: 280000095,
    netProfitUsd: 60,
  });
  const disjointOpp = mkOpp({
    id: 'disjoint',
    pair: 'WBTC/USDC',
    baseSymbol: 'WBTC',
    baseAddress: wbtc,
    buyDex: 'SushiSwap V3',
    sellDex: 'Balancer V2',
    buyPairAddress: '0x8888888888888888888888888888888888888888',
    sellPairAddress: '0x9999999999999999999999999999999999999999',
    netProfitUsd: 28,
  });

  const liveHeads = { arbitrum: 280000101, base: 22000100 };
  assert.equal(
    detectBatchOpportunityConflict(sharedPoolOpp, [leadOpp], liveHeads).reason,
    'shared_pool'
  );
  assert.equal(
    detectBatchOpportunityConflict(differentChainOpp, [leadOpp], liveHeads).reason,
    'different_chain'
  );
  assert.equal(
    detectBatchOpportunityConflict(staleOpp, [leadOpp], liveHeads).reason,
    'stale_block'
  );
  assert.equal(
    detectBatchOpportunityConflict(disjointOpp, [leadOpp], liveHeads).conflict,
    false
  );

  assert.equal(validateNonConflictingBatch([leadOpp, disjointOpp], liveHeads).valid, true);
  assert.equal(validateNonConflictingBatch([leadOpp, sharedPoolOpp], liveHeads).valid, false);

  const autoPicked = selectNonConflictingBatch(
    [leadOpp, sharedPoolOpp, differentChainOpp, staleOpp, disjointOpp],
    { preferredChainId: 'arbitrum', liveBlocksByChain: liveHeads, maxItems: 4 }
  );
  // sharedPoolOpp ($42) is picked first on Arbitrum, then disjointOpp ($28); leadOpp conflicts on pool 0x2222...
  assert.deepEqual(
    autoPicked.map((o) => o.id),
    ['shared-pool', 'disjoint']
  );

  // Confirm server.ts protects /api/batch-simulate with Firebase auth
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.match(serverSrc, /app\.post\('\/api\/batch-simulate',\s*requireFirebaseAuth/);
});

test('Performance Chart Analytics: computes daily PnL, Win/Loss ratio, historical gas spend, and mode scopes accurately', () => {
  const day0 = Date.UTC(2026, 11, 7, 10, 0, 0); // Dec 7 12:00 CAT
  const day1 = day0 - 86_400_000; // Dec 6
  const day2 = day0 - 2 * 86_400_000; // Dec 5

  const baseRecord = (
    overrides: Partial<ContractExecutionRecord>
  ): ContractExecutionRecord => ({
    id: 'exec-base',
    chainId: 'arbitrum',
    chainIdNum: 42161,
    chainName: 'Arbitrum One',
    pair: 'WETH/USDC',
    route: 'Camelot -> Uniswap',
    flashLoanProvider: 'balancer_v2',
    targetContract: '0x1111111111111111111111111111111111111111',
    calldataHex: '0x',
    borrowUsd: 10_000,
    expectedNetProfitUsd: 25,
    feesAndGasUsd: 1.5,
    gasPaidUsd: 1.5,
    estimatedGasUnits: 250_000,
    maxFeePerGasGwei: 0.1,
    maxPriorityFeeGwei: 0.01,
    status: 'confirmed',
    mode: 'onchain',
    detail: 'Executed',
    createdAt: day0,
    executedAt: day0,
    ...overrides,
  });

  const sample: ContractExecutionRecord[] = [
    baseRecord({
      id: 't1',
      status: 'confirmed',
      mode: 'onchain',
      isDryRun: false,
      expectedNetProfitUsd: 40,
      netPnlUsd: 40,
      gasPaidUsd: 2.5,
      executedAt: day2,
    }),
    baseRecord({
      id: 't2',
      status: 'failed',
      mode: 'onchain',
      isDryRun: false,
      expectedNetProfitUsd: 15,
      netPnlUsd: -3.2,
      gasPaidUsd: 3.2,
      feesAndGasUsd: 3.2,
      executedAt: day2 + 3_600_000,
    }),
    baseRecord({
      id: 't3',
      status: 'dry_run',
      mode: 'paper_dry_run',
      isDryRun: true,
      expectedNetProfitUsd: 22.5,
      netPnlUsd: 22.5,
      gasPaidUsd: 0.8,
      feesAndGasUsd: 0.8,
      executedAt: day1,
    }),
    baseRecord({
      id: 't4',
      status: 'confirmed',
      mode: 'onchain',
      isDryRun: false,
      expectedNetProfitUsd: 18.5,
      netPnlUsd: 18.5,
      gasPaidUsd: 1.1,
      executedAt: day0,
    }),
    // Waiting records must be excluded from settled metrics
    baseRecord({
      id: 't5-pending',
      status: 'waiting',
      mode: 'queued',
      expectedNetProfitUsd: 999,
      gasPaidUsd: 50,
      executedAt: null,
      createdAt: day0,
    }),
  ];

  const allSeries = buildDailyPerformanceSeries({
    executions: sample,
    timeframe: '7d',
    scope: 'all',
    nowMs: day0,
  });

  assert.equal(allSeries.points.length, 7);
  assert.equal(allSeries.totalTrades, 4);
  assert.equal(allSeries.totalWins, 3);
  assert.equal(allSeries.totalLosses, 1);
  assert.equal(allSeries.overallWinRatePct, 75);
  assert.equal(allSeries.winLossRatioLabel, '3.00:1');
  assert.equal(allSeries.totalNetPnlUsd, 77.8); // 40 - 3.2 + 22.5 + 18.5
  assert.equal(allSeries.totalGasSpendUsd, 7.6); // 2.5 + 3.2 + 0.8 + 1.1
  assert.equal(allSeries.activeDays, 3);
  assert.equal(allSeries.bestDay?.pnlUsd, 36.8); // Dec 5: 40 - 3.2

  const day2Point = allSeries.points.find((p) => p.dateKey === toLocalDateKey(day2));
  assert.ok(day2Point);
  assert.equal(day2Point.winCount, 1);
  assert.equal(day2Point.lossCount, 1);
  assert.equal(day2Point.winRatePct, 50);
  assert.equal(day2Point.gasSpendUsd, 5.7);

  const liveOnly = buildDailyPerformanceSeries({
    executions: sample,
    timeframe: '7d',
    scope: 'live',
    nowMs: day0,
  });
  assert.equal(liveOnly.totalTrades, 3);
  assert.equal(liveOnly.totalNetPnlUsd, 55.3); // 40 - 3.2 + 18.5
  assert.equal(liveOnly.totalGasSpendUsd, 6.8);

  const dryRunOnly = buildDailyPerformanceSeries({
    executions: sample,
    timeframe: '7d',
    scope: 'dry_run',
    nowMs: day0,
  });
  assert.equal(dryRunOnly.totalTrades, 1);
  assert.equal(dryRunOnly.totalWins, 1);
  assert.equal(dryRunOnly.overallWinRatePct, 100);
  assert.equal(dryRunOnly.totalNetPnlUsd, 22.5);
  assert.equal(dryRunOnly.totalGasSpendUsd, 0.8);
});

test('Multi-Chain Executor Audit, Bulk Import Parser, and 7-Network Simulation Setup', () => {
  // 1. auditEnvExecutorAddresses rejects malformed 41-char Ethereum address and burn addresses
  const audit = auditEnvExecutorAddresses({
    EXECUTOR_ADDRESS_ETHEREUM: '0xb9842f2d8e195498aa3da0a317325397dbd9c93', // 41 chars
    EXECUTOR_ADDRESS_ARBITRUM: '0x1111111111111111111111111111111111111111',
    EXECUTOR_ADDRESS_BASE: DEAD_BURN_ADDRESS,
  });
  assert.equal(audit.validAddresses.ethereum, undefined);
  assert.equal(audit.validAddresses.arbitrum, '0x1111111111111111111111111111111111111111');
  assert.equal(audit.validAddresses.base, undefined);
  assert.equal(audit.warnings.length, 2);
  const ethWarn = audit.warnings.find((w) => w.chainId === 'ethereum');
  const baseWarn = audit.warnings.find((w) => w.chainId === 'base');
  assert.ok(ethWarn);
  assert.match(ethWarn.reason, /41 characters/);
  assert.ok(baseWarn);

  // 2. parseBulkExecutorAddresses handles multi-line aliases and rejects malformed entries
  const bulkText = [
    '# Comment line',
    'Arbitrum One: 0x1111111111111111111111111111111111111111',
    'base=0x2222222222222222222222222222222222222222',
    'Optimism: 0x3333333333333333333333333333333333333333',
    'Polygon PoS: 0x4444444444444444444444444444444444444444',
    'BNB Chain: 0x5555555555555555555555555555555555555555',
    'Avalanche C-Chain: 0x6666666666666666666666666666666666666666',
    'ethereum: 0xb9842f2d8e195498aa3da0a317325397dbd9c93',
  ].join('\n');
  const parsedMulti = parseBulkExecutorAddresses(bulkText);
  assert.equal(Object.keys(parsedMulti.parsed).length, 6);
  assert.equal(parsedMulti.parsed.arbitrum, '0x1111111111111111111111111111111111111111');
  assert.equal(parsedMulti.parsed.bsc, '0x5555555555555555555555555555555555555555');
  assert.equal(parsedMulti.parsed.avalanche, '0x6666666666666666666666666666666666666666');
  assert.equal(parsedMulti.invalidLines.length, 1);
  assert.match(parsedMulti.invalidLines[0], /ethereum.*41 chars/);

  // JSON format bulk import
  const parsedJson = parseBulkExecutorAddresses(
    JSON.stringify({
      ethereum: '0x7777777777777777777777777777777777777777',
      base: DEAD_BURN_ADDRESS,
    })
  );
  assert.equal(parsedJson.parsed.ethereum, '0x7777777777777777777777777777777777777777');
  assert.equal(parsedJson.invalidLines.length, 1);

  // 3. buildAllSimulationExecutors populates every configured chain & preserves existing valid entries
  const customSimEth = '0x8888888888888888888888888888888888888888';
  const simAll = buildAllSimulationExecutors({ ethereum: customSimEth });
  assert.equal(Object.keys(simAll).length, EXECUTOR_CHAIN_KEYS.length);
  assert.equal(simAll.ethereum, customSimEth);
  for (const chainKey of EXECUTOR_CHAIN_KEYS) {
    assert.ok(simAll[chainKey] && ethers.isAddress(simAll[chainKey]!));
    assert.notEqual(simAll[chainKey], DEAD_BURN_ADDRESS);
  }

  // 4. Server wires Mainnet RPC guard & /api/executor/readiness
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.match(serverSrc, /TESTNET_RPC_PATTERN/);
  assert.match(serverSrc, /app\.post\('\/api\/executor\/readiness'/);
  assert.match(serverSrc, /auditEnvExecutorAddresses/);
});

test('Execution Readiness: background quote refreshes keep Execute enabled and preflight key ignores timestamps', () => {
  const opp = {
    id: 'arb-weth-usdc',
    chainId: 'arbitrum' as const,
    baseAddress: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    quoteAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    buyDex: 'Camelot V3',
    sellDex: 'Uniswap V3',
    buyPairAddress: '0x1111111111111111111111111111111111111111',
    sellPairAddress: '0x2222222222222222222222222222222222222222',
    dataSource: 'live_dex' as const,
    buyPriceUsd: 3000,
    sellPriceUsd: 3018,
    buyLiquidityUsd: 400_000,
    sellLiquidityUsd: 800_000,
  };

  const simKeyA = buildUserSimulationParamKey({
    opportunity: opp,
    borrowUsd: 15_000,
    flashLoanProvider: 'balancer_v2',
    slippageBps: 50,
    mevProtection: 'mev_blocker',
    gasMultiplier: 1.15,
    executorAddress: '0x3333333333333333333333333333333333333333',
    executionMode: 'live',
    liveExecutionEnabled: true,
  });
  // Changing quote prices changes quoteKey but preserves userParamKey
  const simKeyTicked = buildUserSimulationParamKey({
    opportunity: { ...opp, buyPriceUsd: 3001 },
    borrowUsd: 15_000,
    flashLoanProvider: 'balancer_v2',
    slippageBps: 50,
    mevProtection: 'mev_blocker',
    gasMultiplier: 1.15,
    executorAddress: '0x3333333333333333333333333333333333333333',
    executionMode: 'live',
    liveExecutionEnabled: true,
  });
  assert.equal(simKeyA, simKeyTicked);
  assert.notEqual(
    buildSimulationQuoteKey({
      opportunity: opp,
      borrowUsd: 15_000,
      flashLoanProvider: 'balancer_v2',
      slippageBps: 50,
      mevProtection: 'mev_blocker',
      gasMultiplier: 1.15,
      executorAddress: '0x3333333333333333333333333333333333333333',
      executionMode: 'live',
      liveExecutionEnabled: true,
    }),
    buildSimulationQuoteKey({
      opportunity: { ...opp, buyPriceUsd: 3001 },
      borrowUsd: 15_000,
      flashLoanProvider: 'balancer_v2',
      slippageBps: 50,
      mevProtection: 'mev_blocker',
      gasMultiplier: 1.15,
      executorAddress: '0x3333333333333333333333333333333333333333',
      executionMode: 'live',
      liveExecutionEnabled: true,
    })
  );

  // Preflight keys ignore simulatedAt / blockNumber changes
  const preKey1 = buildFullPreflightKey({
    executionMode: 'live',
    chainId: 'arbitrum',
    targetContract: '0x3333333333333333333333333333333333333333',
    walletAddress: '0x4444444444444444444444444444444444444444',
    calldataHex: '0xdeadbeef',
    borrowUsd: 15_000,
    netProfitUsd: 32.5,
    slippageBps: 50,
    maxGasGwei: 1,
    dailyLossLimitUsd: 500,
    todayLiveLossUsd: 0,
    emergencyPaused: false,
  });
  const critKey1 = buildCriticalPreflightKey({
    executionMode: 'live',
    chainId: 'arbitrum',
    targetContract: '0x3333333333333333333333333333333333333333',
    walletAddress: '0x4444444444444444444444444444444444444444',
    borrowUsd: 15_000,
    slippageBps: 50,
    maxGasGwei: 1,
    dailyLossLimitUsd: 500,
    todayLiveLossUsd: 0,
    emergencyPaused: false,
  });
  assert.ok(preKey1.startsWith(critKey1));

  const mockSim = {
    executable: true,
    simulationOnly: false,
    executionMode: 'live' as const,
    chainId: 'arbitrum' as const,
    chainIdNum: 42161,
    baseDecimals: 18,
    quoteDecimals: 6,
    borrowAmountTokens: 5,
    minProfitTokens: 0.01,
    borrowUsd: 15_000,
    grossReturnUsd: 15_050,
    grossSpreadUsd: 50,
    grossSpreadBps: 33,
    dexFeeUsd: 12,
    flashLoanFeeUsd: 0,
    slippageImpactUsd: 5,
    gasCostUsd: 0.5,
    l1DataFeeUsd: 0.02,
    mevBribeUsd: 0,
    netProfitUsd: 32.5,
    netRoiBps: 21.6,
    breakEvenBorrowUsd: 2000,
    priceImpactBps: 3,
    estimatedGasUnits: 345_000,
    maxFeePerGasGwei: 0.1,
    maxPriorityFeeGwei: 0.01,
    blockNumber: 280000100,
    calldataHex: '0xdeadbeef',
    buyCalldata: '0x1234',
    sellCalldata: '0x5678',
    quoteData: {
      quoteSource: 'onchain_quoter' as const,
      onChainQuoteVerified: true,
      buyPoolAddress: '0x1111111111111111111111111111111111111111',
      sellPoolAddress: '0x2222222222222222222222222222222222222222',
      expectedQuoteOut: '15050',
      minQuoteOut: '15000',
      expectedBaseBack: '5.01',
      minBaseBack: '5.00',
      buyPoolKind: 'uniswap_v3',
      sellPoolKind: 'uniswap_v3',
      detail: 'ok',
    },
    ethCallRevertReason: null,
    targetContract: '0x3333333333333333333333333333333333333333',
    checks: [],
    validationSummary: buildValidationStageSummary({
      quoteDataSource: 'live_dex',
      quoteValid: true,
      tokensValid: true,
      lenderValid: true,
      routersValid: true,
      economicProfitable: true,
      slippageWithinCap: true,
      poolDepthSafe: true,
      calldataEncoded: true,
      hasSwapCalldata: true,
      executorAddressValid: true,
      executorHasCode: true,
      ethCallPassed: true,
    }),
    simulatedAt: Date.now(),
  };

  const mockPreflight = {
    ready: true,
    chainId: 'arbitrum' as const,
    chainIdNum: 42161,
    rpcEndpoint: 'arb1.arbitrum.io',
    blockNumber: 280000100,
    syncing: false,
    executorHasCode: true,
    bytecodeSizeBytes: 5000,
    signerBalanceNative: 0.5,
    signerBalanceWei: '500000000000000000',
    estimatedGasUnits: '345000',
    maxFeePerGasGwei: 0.1,
    estimatedGasCostUsd: 0.1,
    expectedProfitBeforeGasUsd: 38,
    slippageBufferUsd: 5,
    expectedNetAfterGasAndSlippageUsd: 32.9,
    ethCallPassed: true,
    ethCallRevertReason: null,
    checks: [],
    blockingReason: null,
    checkedAt: Date.now(),
  };

  // 1) Initial blocking simulation disables both buttons
  const initialSimming = computeTradeExecutionReadiness({
    executionMode: 'simulation',
    liveExecutionEnabled: false,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: true,
    walletConnectionMethod: 'injected',
    simulation: null,
    simLoading: true,
    lastCompletedSimUserKey: null,
    currentSimUserKey: simKeyA,
    preflight: null,
    preflightLoading: false,
    lastCompletedCriticalPreflightKey: null,
    currentCriticalPreflightKey: critKey1,
    execBusy: false,
    simError: null,
  });
  assert.equal(initialSimming.simPendingBlocking, true);
  assert.equal(initialSimming.canExecuteDryRun, false);

  // 2) Background re-simulation while simKeyA already verified MUST keep Execute enabled
  const bgSimRefreshing = computeTradeExecutionReadiness({
    executionMode: 'live',
    liveExecutionEnabled: true,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: true,
    walletConnectionMethod: 'injected',
    simulation: mockSim,
    simLoading: true,
    lastCompletedSimUserKey: simKeyA,
    currentSimUserKey: simKeyA,
    preflight: mockPreflight,
    preflightLoading: true,
    lastCompletedCriticalPreflightKey: critKey1,
    currentCriticalPreflightKey: critKey1,
    execBusy: false,
    simError: null,
  });
  assert.equal(bgSimRefreshing.simPendingBlocking, false);
  assert.equal(bgSimRefreshing.simRefreshingBackground, true);
  assert.equal(bgSimRefreshing.preflightPendingBlocking, false);
  assert.equal(bgSimRefreshing.canExecuteDryRun, true);
  assert.equal(bgSimRefreshing.canBroadcastLive, true);

  // 3) User edits borrow size -> critical key changes -> blocks until re-verified
  const userEditedCritKey = buildCriticalPreflightKey({
    executionMode: 'live',
    chainId: 'arbitrum',
    targetContract: '0x3333333333333333333333333333333333333333',
    walletAddress: '0x4444444444444444444444444444444444444444',
    borrowUsd: 50_000,
    slippageBps: 50,
    maxGasGwei: 1,
    dailyLossLimitUsd: 500,
    todayLiveLossUsd: 0,
    emergencyPaused: false,
  });
  const userEdited = computeTradeExecutionReadiness({
    executionMode: 'live',
    liveExecutionEnabled: true,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: true,
    walletConnectionMethod: 'injected',
    simulation: mockSim,
    simLoading: true,
    lastCompletedSimUserKey: simKeyA,
    currentSimUserKey: `${simKeyA}-edited`,
    preflight: mockPreflight,
    preflightLoading: true,
    lastCompletedCriticalPreflightKey: critKey1,
    currentCriticalPreflightKey: userEditedCritKey,
    execBusy: false,
    simError: null,
  });
  assert.equal(userEdited.simPendingBlocking, true);
  assert.equal(userEdited.preflightPendingBlocking, true);
  assert.equal(userEdited.canExecuteDryRun, false);
  assert.equal(userEdited.canBroadcastLive, false);

  // 4) Confirm PreTradeSimulator uses AbortController and non-overlapping setTimeout refresh
  const simUiSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/PreTradeSimulator.tsx'),
    'utf8'
  );
  assert.match(simUiSrc, /new AbortController\(\)/);
  assert.match(simUiSrc, /computeTradeExecutionReadiness|executionService\.evaluateReadiness/);
  assert.doesNotMatch(simUiSrc, /setInterval\(\(\) => \{\s*setSimTrigger/);
});

test('ExecutionService State Transitions: traces simulating -> ready cleanly and evaluates effectiveLiveMode + wallet.connected properly', () => {
  const service = new ExecutionService();
  const simKey = 'opp-1|15000|balancer_v2|50|mev_blocker|1.15|0x333|simulation|false';
  const critKey = 'simulation|arbitrum|0x333||15000|50||';

  const mockSim = {
    executable: true,
    simulationOnly: true,
    executionMode: 'simulation' as const,
    chainId: 'arbitrum' as const,
    chainIdNum: 42161,
    baseDecimals: 18,
    quoteDecimals: 6,
    borrowAmountTokens: 5,
    minProfitTokens: 0.01,
    borrowUsd: 15_000,
    grossReturnUsd: 15_050,
    grossSpreadUsd: 50,
    grossSpreadBps: 33,
    dexFeeUsd: 12,
    flashLoanFeeUsd: 0,
    slippageImpactUsd: 5,
    gasCostUsd: 0.5,
    l1DataFeeUsd: 0.02,
    mevBribeUsd: 0,
    netProfitUsd: 32.5,
    netRoiBps: 21.6,
    breakEvenBorrowUsd: 2000,
    priceImpactBps: 3,
    estimatedGasUnits: 345_000,
    maxFeePerGasGwei: 0.1,
    maxPriorityFeeGwei: 0.01,
    blockNumber: 280000100,
    calldataHex: '0xdeadbeef',
    buyCalldata: '0x1234',
    sellCalldata: '0x5678',
    quoteData: {
      quoteSource: 'onchain_quoter' as const,
      onChainQuoteVerified: true,
      buyPoolAddress: '0x1111111111111111111111111111111111111111',
      sellPoolAddress: '0x2222222222222222222222222222222222222222',
      expectedQuoteOut: '15050',
      minQuoteOut: '15000',
      expectedBaseBack: '5.01',
      minBaseBack: '5.00',
      buyPoolKind: 'uniswap_v3',
      sellPoolKind: 'uniswap_v3',
      detail: 'ok',
    },
    ethCallRevertReason: null,
    targetContract: '0x3333333333333333333333333333333333333333',
    checks: [],
    validationSummary: buildValidationStageSummary({
      quoteDataSource: 'live_dex',
      quoteValid: true,
      tokensValid: true,
      lenderValid: true,
      routersValid: true,
      economicProfitable: true,
      slippageWithinCap: true,
      poolDepthSafe: true,
      calldataEncoded: true,
      hasSwapCalldata: true,
      executorAddressValid: true,
      executorHasCode: true,
      ethCallPassed: true,
    }),
    simulatedAt: Date.now(),
  };

  // 1) Initial simulating state: button disabled, stage === 'simulating'
  const simulatingEval = service.evaluateReadiness({
    executionMode: 'simulation',
    liveExecutionEnabled: false,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: false,
    walletConnectionMethod: null,
    simulation: null,
    simLoading: true,
    lastCompletedSimUserKey: null,
    currentSimUserKey: simKey,
    preflight: null,
    preflightLoading: false,
    lastCompletedCriticalPreflightKey: null,
    currentCriticalPreflightKey: critKey,
    execBusy: false,
    simError: null,
  });
  const ev1 = service.traceTransition('TestDrawer', simulatingEval, { opportunityId: 'opp-1' });
  assert.equal(ev1?.previousStage, null);
  assert.equal(ev1?.nextStage, 'simulating');
  assert.equal(simulatingEval.effectiveLiveMode, false);
  assert.equal(simulatingEval.buttonEnabled, false);

  // 2) Simulation completes without wallet connected: transitions 'simulating' -> 'ready' and enables Paper Trade button
  const readyDryRunEval = service.evaluateReadiness({
    executionMode: 'simulation',
    liveExecutionEnabled: false,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: false,
    walletConnectionMethod: null,
    simulation: mockSim,
    simLoading: false,
    lastCompletedSimUserKey: simKey,
    currentSimUserKey: simKey,
    preflight: null,
    preflightLoading: false,
    lastCompletedCriticalPreflightKey: null,
    currentCriticalPreflightKey: critKey,
    execBusy: false,
    simError: null,
  });
  const ev2 = service.traceTransition('TestDrawer', readyDryRunEval, { opportunityId: 'opp-1' });
  assert.equal(ev2?.previousStage, 'simulating');
  assert.equal(ev2?.nextStage, 'ready');
  assert.equal(readyDryRunEval.effectiveLiveMode, false);
  assert.equal(readyDryRunEval.walletConnected, false);
  assert.equal(readyDryRunEval.canExecuteDryRun, true);
  assert.equal(readyDryRunEval.buttonEnabled, true);
  assert.equal(readyDryRunEval.disabledReason, null);

  // 3) Even when raw executionMode === 'live', server lock (liveExecutionEnabled=false) keeps effectiveLiveMode=false & enables Paper Trade
  const serverLockedEval = service.evaluateReadiness({
    executionMode: 'live',
    liveExecutionEnabled: false,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: false,
    walletConnectionMethod: 'watch',
    simulation: mockSim,
    simLoading: false,
    lastCompletedSimUserKey: simKey,
    currentSimUserKey: simKey,
    preflight: null,
    preflightLoading: false,
    lastCompletedCriticalPreflightKey: null,
    currentCriticalPreflightKey: critKey,
    execBusy: false,
    simError: null,
  });
  assert.equal(serverLockedEval.effectiveLiveMode, false);
  assert.equal(serverLockedEval.canExecuteDryRun, true);
  assert.equal(serverLockedEval.canBroadcastLive, false);
  assert.equal(serverLockedEval.buttonEnabled, true);

  // 4) Live Mode unlocked (effectiveLiveMode=true) strictly requires connected non-watch signer wallet
  const liveDisconnectedEval = service.evaluateReadiness({
    executionMode: 'live',
    liveExecutionEnabled: true,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: false,
    walletConnectionMethod: null,
    simulation: mockSim,
    simLoading: false,
    lastCompletedSimUserKey: simKey,
    currentSimUserKey: simKey,
    preflight: null,
    preflightLoading: false,
    lastCompletedCriticalPreflightKey: null,
    currentCriticalPreflightKey: critKey,
    execBusy: false,
    simError: null,
  });
  assert.equal(liveDisconnectedEval.effectiveLiveMode, true);
  assert.equal(liveDisconnectedEval.hasSignerWallet, false);
  assert.equal(liveDisconnectedEval.canBroadcastLive, false);
  assert.equal(liveDisconnectedEval.buttonEnabled, false);
  assert.match(liveDisconnectedEval.disabledReason ?? '', /wallet/i);

  const liveWatchOnlyEval = service.evaluateReadiness({
    executionMode: 'live',
    liveExecutionEnabled: true,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: true,
    walletConnectionMethod: 'watch',
    simulation: mockSim,
    simLoading: false,
    lastCompletedSimUserKey: simKey,
    currentSimUserKey: simKey,
    preflight: {
      ready: true,
      chainId: 'arbitrum',
      chainIdNum: 42161,
      rpcEndpoint: 'arb1.arbitrum.io',
      blockNumber: 280000100,
      syncing: false,
      executorHasCode: true,
      bytecodeSizeBytes: 5000,
      signerBalanceNative: 0.5,
      signerBalanceWei: '500000000000000000',
      estimatedGasUnits: '345000',
      maxFeePerGasGwei: 0.1,
      estimatedGasCostUsd: 0.1,
      expectedProfitBeforeGasUsd: 38,
      slippageBufferUsd: 5,
      expectedNetAfterGasAndSlippageUsd: 32.9,
      ethCallPassed: true,
      ethCallRevertReason: null,
      checks: [],
      blockingReason: null,
      checkedAt: Date.now(),
    },
    preflightLoading: false,
    lastCompletedCriticalPreflightKey: critKey,
    currentCriticalPreflightKey: critKey,
    execBusy: false,
    simError: null,
  });
  assert.equal(liveWatchOnlyEval.walletConnected, true);
  assert.equal(liveWatchOnlyEval.hasSignerWallet, false);
  assert.equal(liveWatchOnlyEval.canBroadcastLive, false);
  assert.equal(liveWatchOnlyEval.buttonEnabled, false);

  // 5) Batch readiness mirrors single-trade rules for simulation & live
  const batchSimReady = service.evaluateBatchReadiness({
    executionMode: 'simulation',
    liveExecutionEnabled: false,
    emergencyPaused: false,
    isAuthenticated: true,
    walletConnected: false,
    walletConnectionMethod: null,
    hasBatchSim: true,
    batchCalldataEncoded: true,
    supportsBatchMethod: true,
    simLoading: false,
    preflightReady: false,
    preflightLoading: false,
    execBusy: false,
    simError: null,
  });
  assert.equal(batchSimReady.stage, 'ready');
  assert.equal(batchSimReady.effectiveLiveMode, false);
  assert.equal(batchSimReady.buttonEnabled, true);

  // 6) Regression check: PreTradeSimulator opportunity reset effect must only depend on opportunity.id (not optimalBorrowUsd ticks)
  const simUiSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/PreTradeSimulator.tsx'),
    'utf8'
  );
  assert.match(
    simUiSrc,
    /\[opportunity\.id,\s*opportunity\.chainIdNum,\s*mevProtectionDefault\]/
  );
  assert.match(simUiSrc, /executionService\.traceTransition/);

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /\[App\] Execution context state updated/);
});

test('System Audit Fixes: uncapped failed gas P&L, Ethereum Uniswap V2 router, verified live DEX pairing & HTTP RPC providers', () => {
  // 1) Confirmed live trade uses netPnlUsd if present, else expectedNetProfitUsd
  const confirmedRec: ContractExecutionRecord = {
    id: 'exec-conf-1',
    chainId: 'ethereum',
    chainIdNum: 1,
    chainName: 'Ethereum Mainnet',
    pair: 'WETH/USDC',
    route: 'Uniswap V2 -> Uniswap V3',
    flashLoanProvider: 'balancer_v2',
    targetContract: '0x1111111111111111111111111111111111111111',
    calldataHex: '0x1234',
    borrowUsd: 25000,
    expectedNetProfitUsd: 40,
    gasPaidUsd: 12.5,
    netPnlUsd: 27.5,
    isDryRun: false,
    estimatedGasUnits: 340000,
    maxFeePerGasGwei: 15,
    maxPriorityFeeGwei: 1,
    status: 'confirmed',
    mode: 'onchain',
    detail: 'Confirmed',
    createdAt: 1_700_000_000_000,
    executedAt: 1_700_000_000_000,
  };
  assert.equal(getExecutionNetPnlUsd(confirmedRec), 27.5);
  assert.equal(getExecutionGasCostUsd(confirmedRec), 12.5);

  // 2) Failed live trade deducts full gasPaidUsd (no $5 cap) and ignores expectedNetProfitUsd
  const failedHighGasRec: ContractExecutionRecord = {
    ...confirmedRec,
    id: 'exec-fail-1',
    status: 'failed',
    gasPaidUsd: 18.75,
    netPnlUsd: undefined,
  };
  assert.equal(getExecutionGasCostUsd(failedHighGasRec), 18.75);
  assert.equal(getExecutionNetPnlUsd(failedHighGasRec), -18.75);

  // 3) Paper dry-run pays 0 real gas and records simulated expectedNetProfitUsd
  const dryRunRec: ContractExecutionRecord = {
    ...confirmedRec,
    id: 'exec-sim-1',
    status: 'dry_run',
    mode: 'paper_dry_run',
    isDryRun: true,
    gasPaidUsd: 0,
    netPnlUsd: undefined,
    expectedNetProfitUsd: 19.25,
  };
  assert.equal(getExecutionGasCostUsd(dryRunRec), 0);
  assert.equal(getExecutionNetPnlUsd(dryRunRec), 19.25);

  // 4) Ethereum Uniswap V2 Router02 resolves cleanly
  const ethV2 = resolveVerifiedDexRouter('ethereum', 'Uniswap V2');
  assert.equal(ethV2.verified, true);
  assert.equal(ethV2.kind, 'uniswap_v2_router');
  assert.equal(ethV2.routerAddress, '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D');

  // 5) Server uses HTTPS fallback providers without WebSocket connections
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.doesNotMatch(serverSrc, /WS_RPC_URL|WebSocketProvider/);
  assert.match(serverSrc, /new ethers\.FallbackProvider\(providers, network, \{ quorum: 1 \}\)/);
  assert.match(serverSrc, /stallTimeout: 1500/);
  assert.match(serverSrc, /staticNetwork: network,\s*batchMaxCount: 10/);
  assert.match(serverSrc, /provider\.pollingInterval = 4000/);
  assert.ok(
    [
      'ETH_RPC_URL',
      'ARB_RPC_URL',
      'BASE_RPC_URL',
      'OP_RPC_URL',
      'POLYGON_RPC_URL',
      'BSC_RPC_URL',
      'AVAX_RPC_URL',
      'SEPOLIA_RPC_URL',
      'RPC_URL_SEPOLIA',
    ].every((envKey) => serverSrc.includes(envKey))
  );
  assert.ok(serverSrc.includes(".split(',')"));
  assert.match(serverSrc, /const verifiedPools = distinctPools\.filter\(/);
  assert.match(serverSrc, /res\.status\(200\)\.json\(\{ found: false, pools: \[\], fallbackSpot: true \}\)/);
  assert.match(serverSrc, /\[100, 500, 2500, 3000, 10000\]/);
  assert.match(serverSrc, /dexPoolMethodIface\.encodeFunctionData\('stable'\)/);
  assert.match(serverSrc, /84532/);
  assert.match(serverSrc, /11155111/);
  const execHistSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ContractExecutionHistory.tsx'),
    'utf8'
  );
  assert.match(execHistSrc, /getExecutionNetPnlUsd\(e\)/);

  const contractSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'contracts/FlashArbitrageExecutor.sol'),
    'utf8'
  );
  assert.match(contractSrc, /endingBal < requiredBal/);
  assert.match(contractSrc, /beforeBalance \+ repayRequired \+ p\.minProfit/);
  assert.match(contractSrc, /if \(afterBal < beforeBal \+ minProfit\)/);
  assert.match(contractSrc, /uint256 tradeProfit = _runSwapsAndVerify\(params, amount, 0, beforeBal\)/);

  const forkSimSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ForkSimulator.tsx'),
    'utf8'
  );
  assert.match(forkSimSrc, /ethereum-sepolia/);
  assert.match(forkSimSrc, /base-sepolia/);
  assert.match(forkSimSrc, /84532/);
  assert.match(forkSimSrc, /sepoliaChainIdNum/);
});












