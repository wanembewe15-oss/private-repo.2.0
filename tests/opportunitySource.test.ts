import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canUseOpportunityInMode,
  selectOpportunityFeed,
} from '../src/lib/opportunitySource.ts';

type FeedRow = { id: string; dataSource: 'live_dex' | 'reference_feed' | 'demo' };

const liveRows: FeedRow[] = [
  { id: 'live-1', dataSource: 'live_dex' },
  { id: 'reference-1', dataSource: 'reference_feed' },
  { id: 'sample-injected', dataSource: 'demo' },
];
const demoRows: FeedRow[] = [{ id: 'demo-1', dataSource: 'demo' }];

test('live feed is honest when empty and excludes demo rows from mixed input', () => {
  assert.deepEqual(selectOpportunityFeed([], demoRows, 'live'), []);
  assert.deepEqual(
    selectOpportunityFeed(liveRows, demoRows, 'live').map((row) => row.id),
    ['live-1', 'reference-1']
  );
});

test('demo feed shows only explicitly classified sample rows', () => {
  assert.deepEqual(
    selectOpportunityFeed(liveRows, demoRows, 'demo').map((row) => row.id),
    ['demo-1']
  );
  assert.deepEqual(selectOpportunityFeed(liveRows, [], 'demo'), []);
});

test('demo opportunities are rejected in live mode but allowed in simulation', () => {
  assert.equal(canUseOpportunityInMode('demo', 'live'), false);
  assert.equal(canUseOpportunityInMode('demo', 'simulation'), true);
  assert.equal(canUseOpportunityInMode('live_dex', 'live'), true);
});
