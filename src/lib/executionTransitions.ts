import type { ContractExecutionStatus } from '../types/arbitrage.ts';

const ALLOWED_EXECUTION_STATUS_TRANSITIONS: Record<
  ContractExecutionStatus,
  readonly ContractExecutionStatus[]
> = {
  waiting: ['waiting', 'confirmed', 'dry_run', 'failed'],
  confirmed: [],
  dry_run: [],
  failed: [],
};

export function canTransitionExecutionStatus(
  current: ContractExecutionStatus,
  next: ContractExecutionStatus
): boolean {
  return ALLOWED_EXECUTION_STATUS_TRANSITIONS[current].some((status) => status === next);
}
