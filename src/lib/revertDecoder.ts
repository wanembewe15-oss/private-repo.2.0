import { ethers } from 'ethers';
import { flashExecutorInterface } from './executorAbi.ts';

const executorErrorInterface = flashExecutorInterface;

const PANIC_CODES: Record<number, string> = {
  0x00: 'Generic compiler panic',
  0x01: 'Assertion failed (assert)',
  0x11: 'Arithmetic overflow or underflow',
  0x12: 'Division or modulo by zero',
  0x21: 'Invalid enum conversion',
  0x31: 'Pop on empty storage array',
  0x32: 'Array index out of bounds',
  0x41: 'Out of memory allocation',
  0x51: 'Called zero-initialized internal function',
};

const AAVE_V3_ERROR_CODES: Record<string, string> = {
  '26': 'CALLER_NOT_POOL_ADMIN',
  '27': 'RESERVE_INACTIVE — Aave reserve is inactive on this market',
  '28': 'RESERVE_FROZEN — Aave reserve is frozen',
  '29': 'RESERVE_PAUSED — Aave reserve is paused',
  '30': 'BORROWING_NOT_ENABLED',
  '36': 'NOT_ENOUGH_AVAILABLE_USER_BALANCE / INSUFFICIENT_LIQUIDITY',
  '50': 'FLASHLOAN_DISABLED — Flash loans are disabled for this Aave reserve',
  '90': 'FLASHLOAN_PREMIUM_INVALID',
};

const BALANCER_ERROR_CODES: Record<string, string> = {
  '500': 'BAL#500: REENTRANCY — Balancer Vault reentrancy guard triggered',
  '507': 'BAL#507: INSUFFICIENT_FLASH_LOAN_BALANCE — Vault lacks requested token liquidity',
  '515': 'BAL#515: FLASH_LOAN_REPAY_FAILED — Post-callback vault balance below principal + fee',
  '401': 'BAL#401: SENDER_NOT_ALLOWED',
};

const UNISWAP_V3_ERROR_CODES: Record<string, string> = {
  LOK: 'Uniswap V3 LOK: Pool reentrancy lock active',
  T: 'Uniswap V3 T: Token transfer failed during swap or flash callback',
  SPL: 'Uniswap V3 SPL: Zero sqrtPriceLimitX96',
  IIA: 'Uniswap V3 IIA: Insufficient input amount',
  AS: 'Uniswap V3 AS: Swap amount must be non-zero',
  F0: 'Uniswap V3 F0: Pool token0 balance after flash callback is below principal + fee0',
  F1: 'Uniswap V3 F1: Pool token1 balance after flash callback is below principal + fee1',
};

export interface DecodedRevertResult {
  rawHex: string;
  errorType:
    | 'ExecutorCustomError'
    | 'StandardErrorString'
    | 'SolidityPanic'
    | 'AaveV3Error'
    | 'BalancerVaultError'
    | 'UniswapV3Error'
    | 'UnknownRevert';
  name: string;
  reason: string;
  remediation: string;
}

export function decodeEvmRevertData(rawHex: string): DecodedRevertResult {
  const clean = (rawHex || '').trim();
  if (!clean || clean === '0x') {
    return {
      rawHex: clean || '0x',
      errorType: 'UnknownRevert',
      name: 'EmptyRevertData',
      reason: 'EVM execution reverted without revert payload (out-of-gas, missing fallback, or low-level call failure).',
      remediation: 'Verify target contract exists at address, check gas limit, and inspect caller ETH/token balances.',
    };
  }

  // 1. Standard Error(string) selector 0x08c379a0
  if (clean.startsWith('0x08c379a0') && clean.length >= 138) {
    try {
      const [msg] = ethers.AbiCoder.defaultAbiCoder().decode(['string'], '0x' + clean.slice(10));
      const str = String(msg);

      if (AAVE_V3_ERROR_CODES[str]) {
        return {
          rawHex: clean,
          errorType: 'AaveV3Error',
          name: `AaveError(${str})`,
          reason: AAVE_V3_ERROR_CODES[str],
          remediation: 'Switch flash-loan source to Balancer V2 or Uniswap V3, or reduce borrow amount below reserve liquidity.',
        };
      }

      if (str.startsWith('BAL#')) {
        const code = str.slice(4);
        return {
          rawHex: clean,
          errorType: 'BalancerVaultError',
          name: str,
          reason: BALANCER_ERROR_CODES[code] || `Balancer Vault error ${str}`,
          remediation: 'Verify Balancer Vault holds sufficient token balance and callback repays principal + fee.',
        };
      }

      if (UNISWAP_V3_ERROR_CODES[str]) {
        return {
          rawHex: clean,
          errorType: 'UniswapV3Error',
          name: `UniswapV3(${str})`,
          reason: UNISWAP_V3_ERROR_CODES[str],
          remediation: 'Check Uniswap V3 pool liquidity and verify flash callback transfers exact principal + fee.',
        };
      }

      return {
        rawHex: clean,
        errorType: 'StandardErrorString',
        name: 'Error(string)',
        reason: str,
        remediation: 'Inspect the revert string against DEX router slippage deadlines or token transfer rules.',
      };
    } catch {
      // Fall through
    }
  }

  // 2. Solidity Panic(uint256) selector 0x4e487b71
  if (clean.startsWith('0x4e487b71') && clean.length >= 74) {
    try {
      const [code] = ethers.AbiCoder.defaultAbiCoder().decode(['uint256'], '0x' + clean.slice(10));
      const num = Number(code);
      return {
        rawHex: clean,
        errorType: 'SolidityPanic',
        name: `Panic(0x${num.toString(16)})`,
        reason: PANIC_CODES[num] || `Compiler panic code 0x${num.toString(16)}`,
        remediation: 'Check arithmetic bounds, pool reserve non-zero checks, and array indices before swap math.',
      };
    } catch {
      // Fall through
    }
  }

  // 3. Executor Typed Custom Errors
  try {
    const parsed = executorErrorInterface.parseError(clean);
    if (parsed) {
      if (parsed.name === 'InsufficientArbitrageProfit') {
        const finalBal = parsed.args[0] as bigint;
        const required = parsed.args[1] as bigint;
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: 'InsufficientArbitrageProfit',
          reason: `Post-swap balance (${finalBal.toString()} raw units) is below required repayment + minProfit (${required.toString()} raw units).`,
          remediation: 'Reduce borrow size to lower AMM slippage, lower minProfit, or wait for a wider cross-DEX spread.',
        };
      }
      if (parsed.name === 'UnauthorizedCallback') {
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: 'UnauthorizedCallback',
          reason: `Flash callback caller ${parsed.args[0]} did not match expected lender ${parsed.args[1]}.`,
          remediation: 'Ensure the executor contract is initialized with the official lender pool/vault for this chain.',
        };
      }
      if (parsed.name === 'InvalidInitiator') {
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: 'InvalidInitiator',
          reason: `Aave flashLoanSimple initiator ${parsed.args[0]} is not this executor contract.`,
          remediation: 'Invoke flashLoanSimple exclusively from inside executeFlashArbitrage().',
        };
      }
      if (parsed.name === 'SwapLegFailed') {
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: 'SwapLegFailed',
          reason: `DEX swap leg ${Number(parsed.args[0]) + 1} reverted during router call.`,
          remediation: 'Refresh pool quotes, check router allowance/deadline, and verify token does not charge transfer tax.',
        };
      }
      if (parsed.name === 'InactiveFlashLoan') {
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: 'InactiveFlashLoan',
          reason: 'Flash callback rejected because no matching active flash loan was initiated by executeFlashArbitrage().',
          remediation: 'Trigger flash loans exclusively through executeFlashArbitrage() with matching ArbParams.',
        };
      }
      if (parsed.name === 'InvalidArbParams') {
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: 'InvalidArbParams',
          reason: 'ArbParams failed consistency checks (lender/asset mismatch, identical base/quote token, or invalid router).',
          remediation: 'Ensure top-level lender & asset match ArbParams and buyRouter/sellRouter are external DEX routers.',
        };
      }
      if (parsed.name === 'InvalidHopCount') {
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: 'InvalidHopCount',
          reason: `Packed route hop count ${parsed.args[0]} is outside the supported range of 1 to 8.`,
          remediation: 'Submit a route containing between one and eight hops.',
        };
      }
      if (parsed.name === 'InvalidPoolAsset') {
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: 'InvalidPoolAsset',
          reason: `Pool ${parsed.args[0]} does not contain requested flash asset ${parsed.args[1]}.`,
          remediation: 'Supply a Uniswap V3 pool whose token0() or token1() matches the borrowed asset.',
        };
      }
      if (parsed.name === 'SafeTransferFailed' || parsed.name === 'SafeApproveFailed') {
        return {
          rawHex: clean,
          errorType: 'ExecutorCustomError',
          name: parsed.name,
          reason: `SafeERC20 operation failed on token ${parsed.args[0]}.`,
          remediation: 'Verify executor balance covers repayment and the token implements standard or USDT-style approve/transfer.',
        };
      }
      return {
        rawHex: clean,
        errorType: 'ExecutorCustomError',
        name: parsed.name,
        reason: `Executor reverted with custom error ${parsed.name}.`,
        remediation: 'Check input parameters and caller ownership before submitting transaction.',
      };
    }
  } catch {
    // Unknown 4-byte selector
  }

  return {
    rawHex: clean,
    errorType: 'UnknownRevert',
    name: `Selector(${clean.slice(0, 10)})`,
    reason: `Unrecognized custom error selector ${clean.slice(0, 10)}.`,
    remediation: 'Look up the 4-byte selector against the target DEX router or token contract ABI.',
  };
}

export function encodeExecutorError(
  errorName:
    | 'InsufficientArbitrageProfit'
    | 'UnauthorizedCallback'
    | 'SwapLegFailed'
    | 'InvalidInitiator'
    | 'InactiveFlashLoan'
    | 'InvalidArbParams'
    | 'InvalidPoolAsset'
    | 'InvalidHopCount',
  args: unknown[]
): string {
  return executorErrorInterface.encodeErrorResult(errorName, args);
}

export function encodeErrorString(message: string): string {
  return '0x08c379a0' + ethers.AbiCoder.defaultAbiCoder().encode(['string'], [message]).slice(2);
}

export function encodePanic(code: number): string {
  return '0x4e487b71' + ethers.AbiCoder.defaultAbiCoder().encode(['uint256'], [BigInt(code)]).slice(2);
}
