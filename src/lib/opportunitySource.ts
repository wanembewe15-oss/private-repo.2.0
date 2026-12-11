import type { OpportunityDataSource } from '../types/arbitrage.ts';

export type OpportunityFeedMode = 'live' | 'demo';
export type OpportunityExecutionMode = 'simulation' | 'live';

export function isOpportunityDataSource(value: unknown): value is OpportunityDataSource {
  return value === 'live_dex' || value === 'reference_feed' || value === 'demo';
}

export function selectOpportunityFeed<T extends { dataSource: OpportunityDataSource }>(
  liveOpportunities: readonly T[],
  demoOpportunities: readonly T[],
  mode: OpportunityFeedMode
): T[] {
  if (mode === 'demo') {
    return demoOpportunities.filter((opportunity) => opportunity.dataSource === 'demo');
  }
  return liveOpportunities.filter((opportunity) => opportunity.dataSource !== 'demo');
}

export function canUseOpportunityInMode(
  dataSource: OpportunityDataSource,
  mode: OpportunityExecutionMode
): boolean {
  return dataSource !== 'demo' || mode === 'simulation';
}
