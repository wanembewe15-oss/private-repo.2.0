import { ethers } from 'ethers';
import { FLASH_EXECUTOR_ARTIFACT } from '../generated/FlashArbitrageExecutor.artifact.ts';
import type { FlashLoanProviderKey } from '../types/arbitrage.ts';

export const FLASH_EXECUTOR_ABI = FLASH_EXECUTOR_ARTIFACT.abi;
export const FLASH_EXECUTOR_BYTECODE = FLASH_EXECUTOR_ARTIFACT.bytecode;
export const FLASH_EXECUTOR_SOLC_VERSION = FLASH_EXECUTOR_ARTIFACT.solcVersion;

export const flashExecutorInterface = new ethers.Interface(FLASH_EXECUTOR_ABI);

export const LENDER_TYPE_INDEX = {
  aave_v3: 0,
  balancer_v2: 1,
  uniswap_v3: 2,
} as const;

export type SupportedExecutorLender = keyof typeof LENDER_TYPE_INDEX;

export function isSupportedExecutorLender(
  provider: FlashLoanProviderKey | string
): provider is SupportedExecutorLender {
  return provider === 'aave_v3' || provider === 'balancer_v2' || provider === 'uniswap_v3';
}

export interface EncodeFlashArbitrageParams {
  lender: FlashLoanProviderKey;
  asset: string;
  quoteAsset: string;
  amount: bigint;
  buyRouter: string;
  sellRouter: string;
  buyCalldata: string;
  sellCalldata: string;
  minProfit: bigint;
  expectedPool: string;
}

/**
 * Encodes `FlashArbitrageExecutor.executeFlashArbitrage(LenderType, address, uint256, ArbParams)`
 * strictly using the compiled Solidity artifact ABI.
 */
export function encodeExecuteFlashArbitrage(params: EncodeFlashArbitrageParams): string {
  if (!isSupportedExecutorLender(params.lender)) {
    throw new Error(
      `Flash-loan provider "${params.lender}" is not supported by FlashArbitrageExecutor.sol (supported: aave_v3, balancer_v2, uniswap_v3).`
    );
  }

  if (!ethers.isAddress(params.asset) || ethers.getAddress(params.asset) === ethers.ZeroAddress) {
    throw new Error('Invalid or zero borrowed asset address.');
  }
  if (
    !ethers.isAddress(params.quoteAsset) ||
    ethers.getAddress(params.quoteAsset) === ethers.ZeroAddress
  ) {
    throw new Error('Invalid or zero quoteAsset address.');
  }
  if (
    !ethers.isAddress(params.buyRouter) ||
    ethers.getAddress(params.buyRouter) === ethers.ZeroAddress
  ) {
    throw new Error('Invalid or zero buyRouter address.');
  }
  if (
    !ethers.isAddress(params.sellRouter) ||
    ethers.getAddress(params.sellRouter) === ethers.ZeroAddress
  ) {
    throw new Error('Invalid or zero sellRouter address.');
  }
  if (!ethers.isAddress(params.expectedPool)) {
    throw new Error('Invalid expectedPool address.');
  }
  if (
    params.lender === 'uniswap_v3' &&
    ethers.getAddress(params.expectedPool) === ethers.ZeroAddress
  ) {
    throw new Error('Uniswap V3 flash loan requires a non-zero expectedPool address.');
  }
  if (params.amount <= 0n) {
    throw new Error('Flash borrow amount must be greater than 0.');
  }
  if (params.minProfit < 0n) {
    throw new Error('minProfit cannot be negative.');
  }

  const hexBytesRe = /^0x([0-9a-fA-F]{2})*$/;
  if (!hexBytesRe.test(params.buyCalldata)) {
    throw new Error('buyCalldata must be an even-length 0x-prefixed hex string.');
  }
  if (!hexBytesRe.test(params.sellCalldata)) {
    throw new Error('sellCalldata must be an even-length 0x-prefixed hex string.');
  }

  const lenderEnumIndex = LENDER_TYPE_INDEX[params.lender];
  const asset = ethers.getAddress(params.asset);
  const quoteAsset = ethers.getAddress(params.quoteAsset);
  const buyRouter = ethers.getAddress(params.buyRouter);
  const sellRouter = ethers.getAddress(params.sellRouter);
  const expectedPool = ethers.getAddress(params.expectedPool);

  return flashExecutorInterface.encodeFunctionData('executeFlashArbitrage', [
    lenderEnumIndex,
    asset,
    params.amount,
    {
      lender: lenderEnumIndex,
      asset,
      quoteAsset,
      buyRouter,
      sellRouter,
      buyCalldata: params.buyCalldata,
      sellCalldata: params.sellCalldata,
      minProfit: params.minProfit,
      expectedPool,
    },
  ]);
}

export function encodeExecuteBatchFlashArbitrage(
  calls: readonly EncodeFlashArbitrageParams[]
): string {
  if (!Array.isArray(calls) || calls.length === 0 || calls.length > 10) {
    throw new Error('Batch arbitrage transaction must contain between 1 and 10 calls.');
  }

  const hexBytesRe = /^0x([0-9a-fA-F]{2})*$/;
  const formattedCalls = calls.map((params, idx) => {
    const lender = params.lender;
    if (!isSupportedExecutorLender(lender)) {
      throw new Error(
        `Batch item #${idx + 1}: provider "${lender}" is not supported by FlashArbitrageExecutor.sol.`
      );
    }
    if (!ethers.isAddress(params.asset) || ethers.getAddress(params.asset) === ethers.ZeroAddress) {
      throw new Error(`Batch item #${idx + 1}: invalid or zero borrowed asset address.`);
    }
    if (
      !ethers.isAddress(params.quoteAsset) ||
      ethers.getAddress(params.quoteAsset) === ethers.ZeroAddress
    ) {
      throw new Error(`Batch item #${idx + 1}: invalid or zero quoteAsset address.`);
    }
    if (
      !ethers.isAddress(params.buyRouter) ||
      ethers.getAddress(params.buyRouter) === ethers.ZeroAddress
    ) {
      throw new Error(`Batch item #${idx + 1}: invalid or zero buyRouter address.`);
    }
    if (
      !ethers.isAddress(params.sellRouter) ||
      ethers.getAddress(params.sellRouter) === ethers.ZeroAddress
    ) {
      throw new Error(`Batch item #${idx + 1}: invalid or zero sellRouter address.`);
    }
    if (!ethers.isAddress(params.expectedPool)) {
      throw new Error(`Batch item #${idx + 1}: invalid expectedPool address.`);
    }
    if (
      lender === 'uniswap_v3' &&
      ethers.getAddress(params.expectedPool) === ethers.ZeroAddress
    ) {
      throw new Error(
        `Batch item #${idx + 1}: Uniswap V3 flash loan requires a non-zero expectedPool address.`
      );
    }
    if (params.amount <= 0n) {
      throw new Error(`Batch item #${idx + 1}: flash borrow amount must be greater than 0.`);
    }
    if (params.minProfit < 0n) {
      throw new Error(`Batch item #${idx + 1}: minProfit cannot be negative.`);
    }
    if (!hexBytesRe.test(params.buyCalldata) || !hexBytesRe.test(params.sellCalldata)) {
      throw new Error(`Batch item #${idx + 1}: swap calldata must be valid 0x-prefixed hex.`);
    }

    const lenderEnumIndex = LENDER_TYPE_INDEX[lender];
    const asset = ethers.getAddress(params.asset);
    const quoteAsset = ethers.getAddress(params.quoteAsset);
    const buyRouter = ethers.getAddress(params.buyRouter);
    const sellRouter = ethers.getAddress(params.sellRouter);
    const expectedPool = ethers.getAddress(params.expectedPool);

    return {
      lender: lenderEnumIndex,
      asset,
      amount: params.amount,
      params: {
        lender: lenderEnumIndex,
        asset,
        quoteAsset,
        buyRouter,
        sellRouter,
        buyCalldata: params.buyCalldata,
        sellCalldata: params.sellCalldata,
        minProfit: params.minProfit,
        expectedPool,
      },
    };
  });

  return flashExecutorInterface.encodeFunctionData('executeBatchFlashArbitrage', [formattedCalls]);
}

/**
 * Encodes `FlashArbitrageExecutor.sweepToken(address token, address to)`
 * strictly using the compiled Solidity artifact ABI.
 */
export function encodeSweepToken(tokenAddress: string, recipientAddress: string): string {
  if (!ethers.isAddress(tokenAddress) || ethers.getAddress(tokenAddress) === ethers.ZeroAddress) {
    throw new Error('Invalid or zero ERC-20 token address to sweep.');
  }
  if (
    !ethers.isAddress(recipientAddress) ||
    ethers.getAddress(recipientAddress) === ethers.ZeroAddress
  ) {
    throw new Error('Invalid or zero recipient wallet address.');
  }

  return flashExecutorInterface.encodeFunctionData('sweepToken', [
    ethers.getAddress(tokenAddress),
    ethers.getAddress(recipientAddress),
  ]);
}

/**
 * Encodes `FlashArbitrageExecutor.sweepETH(address payable to)`
 * strictly using the compiled Solidity artifact ABI.
 */
export function encodeSweepETH(recipientAddress: string): string {
  if (
    !ethers.isAddress(recipientAddress) ||
    ethers.getAddress(recipientAddress) === ethers.ZeroAddress
  ) {
    throw new Error('Invalid or zero recipient wallet address.');
  }

  return flashExecutorInterface.encodeFunctionData('sweepETH', [
    ethers.getAddress(recipientAddress),
  ]);
}

