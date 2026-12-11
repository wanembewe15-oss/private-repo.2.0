import type { FlashLoanProviderKey, ForkSimulationLender } from '../types/arbitrage.ts';

export const FORK_SIMULATION_LENDER_PROVIDER = {
  aave: 'aave_v3',
  balancer: 'balancer_v2',
  uniswap: 'uniswap_v3',
} as const satisfies Record<ForkSimulationLender, FlashLoanProviderKey>;

export function resolveForkSimulationLender(
  lender: unknown
): Exclude<FlashLoanProviderKey, 'spark_dai'> | null {
  switch (lender) {
    case 'aave':
    case 'aave_v3':
      return FORK_SIMULATION_LENDER_PROVIDER.aave;
    case 'balancer':
    case 'balancer_v2':
      return FORK_SIMULATION_LENDER_PROVIDER.balancer;
    case 'uniswap':
    case 'uniswap_v3':
      return FORK_SIMULATION_LENDER_PROVIDER.uniswap;
    default:
      return null;
  }
}
