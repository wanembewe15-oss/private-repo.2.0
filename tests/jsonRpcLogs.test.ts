import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonRpcCallError, jsonRpcCallResult } from '../src/lib/jsonRpc.ts';

const respond = (result: unknown) =>
  (async () =>
    new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 })) as unknown as typeof fetch;

const goodLog = {
  address: '0x' + '33'.repeat(20),
  topics: ['0x' + 'aa'.repeat(32), '0x' + 'bb'.repeat(32)],
  data: '0x' + '00'.repeat(64),
  blockNumber: '0x10',
  transactionHash: '0x' + 'cd'.repeat(32),
  logIndex: '0x3',
};
const malformed = (e: unknown) => e instanceof JsonRpcCallError && e.kind === 'malformed';

test('eth_getLogs accepts a well-formed log array and an empty array', async () => {
  const logs = await jsonRpcCallResult('http://rpc.test', 'eth_getLogs', [{}], respond([goodLog]));
  assert.deepEqual(logs, [goodLog]);
  assert.deepEqual(await jsonRpcCallResult('http://rpc.test', 'eth_getLogs', [{}], respond([])), []);
});

test('eth_getLogs accepts empty event data (0x)', async () => {
  const out = await jsonRpcCallResult('http://rpc.test', 'eth_getLogs', [{}], respond([{ ...goodLog, data: '0x' }]));
  assert.equal(Array.isArray(out), true);
});

test('eth_getLogs rejects entries with bad address, topics, data or block number', async () => {
  const bad = [
    { ...goodLog, address: '0x1234' },
    { ...goodLog, topics: ['0x1234'] },
    { ...goodLog, topics: 'nope' },
    { ...goodLog, data: 'not-hex' },
    { ...goodLog, blockNumber: null },
    'a string, not a log',
  ];
  for (const entry of bad) {
    await assert.rejects(jsonRpcCallResult('http://rpc.test', 'eth_getLogs', [{}], respond([entry])), malformed);
  }
});

test('eth_getLogs rejects a non-array result', async () => {
  await assert.rejects(jsonRpcCallResult('http://rpc.test', 'eth_getLogs', [{}], respond('0x1')), malformed);
  await assert.rejects(jsonRpcCallResult('http://rpc.test', 'eth_getLogs', [{}], respond({})), malformed);
});

test('the log validator does not leak to other methods: arrays are still rejected there', async () => {
  await assert.rejects(jsonRpcCallResult('http://rpc.test', 'eth_blockNumber', [], respond([goodLog])), malformed);
  await assert.rejects(jsonRpcCallResult('http://rpc.test', 'eth_call', [], respond([])), malformed);
});
