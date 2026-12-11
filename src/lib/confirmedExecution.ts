import type { ContractExecutionRecord } from '../types/arbitrage.ts';
import type { VerifiedTransactionReceipt } from './jsonRpc.ts';

export function buildConfirmedReceiptFields(
  receipt: VerifiedTransactionReceipt
): Pick<ContractExecutionRecord, 'status' | 'mode' | 'isDryRun' | 'txHash' | 'blockNumber'> {
  return {
    status: 'confirmed',
    mode: 'onchain',
    isDryRun: false,
    txHash: receipt.transactionHash,
    blockNumber: receipt.blockNumber,
  };
}
