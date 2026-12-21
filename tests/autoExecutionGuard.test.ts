import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_AUTO_EXECUTION_RULES, evaluateAutoExecutionGuard } from '../src/lib/autoExecutionGuard.ts';
import { encodeSetOperator, flashExecutorInterface } from '../src/lib/executorAbi.ts';

const OWNER = '0x34bcBB17BA0A2F7F4723b7a3eFBE801068a0b091';
const OP = '0x1111111111111111111111111111111111111111';

test('evaluateAutoExecutionGuard blocks same-as-owner key, revert limit, gas ceiling, and low profit', () => {
  const rules = { ...DEFAULT_AUTO_EXECUTION_RULES, enabled: true };
  assert.equal(evaluateAutoExecutionGuard({ rules, chainId: 'base', pair: 'WETH/USDC', netProfitUsd: 5, gasGwei: 0.05, consecutiveReverts: 0, todayLiveLossUsd: 0, operatorAddress: OWNER, ownerAddress: OWNER }).allowed, false);
  assert.equal(evaluateAutoExecutionGuard({ rules, chainId: 'base', pair: 'WETH/USDC', netProfitUsd: 5, gasGwei: 0.05, consecutiveReverts: 3, todayLiveLossUsd: 0, operatorAddress: OP, ownerAddress: OWNER }).allowed, false);
  assert.equal(evaluateAutoExecutionGuard({ rules, chainId: 'base', pair: 'WETH/USDC', netProfitUsd: 5, gasGwei: 0.5, consecutiveReverts: 0, todayLiveLossUsd: 0, operatorAddress: OP, ownerAddress: OWNER }).allowed, false);
  assert.equal(evaluateAutoExecutionGuard({ rules, chainId: 'base', pair: 'WETH/USDC', netProfitUsd: 0.05, gasGwei: 0.05, consecutiveReverts: 0, todayLiveLossUsd: 0, operatorAddress: OP, ownerAddress: OWNER }).allowed, false);
});

test('evaluateAutoExecutionGuard approves valid isolated operator execution and encodes setOperator', () => {
  const rules = { ...DEFAULT_AUTO_EXECUTION_RULES, enabled: true };
  const res = evaluateAutoExecutionGuard({ rules, chainId: 'base', pair: 'WETH/USDC', netProfitUsd: 3.5, gasGwei: 0.04, consecutiveReverts: 0, todayLiveLossUsd: 0, operatorAddress: OP, ownerAddress: OWNER });
  assert.equal(res.allowed, true);
  const cd = encodeSetOperator(OP, true);
  const decoded = flashExecutorInterface.decodeFunctionData('setOperator', cd);
  assert.equal(decoded[0], OP);
  assert.equal(decoded[1], true);
});
