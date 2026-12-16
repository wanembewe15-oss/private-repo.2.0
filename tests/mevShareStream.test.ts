import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MevShareStreamClient,
  parseMevShareHint,
  resolveMevShareSseUrl,
} from '../src/lib/mevShareStream.ts';

const trackedPool = '0x1234567890abcdef1234567890abcdef12345678';

test('parses transaction and log hint types while only counting tracked pool logs', () => {
  const parsed = parseMevShareHint({
    txs: [{ to: trackedPool }],
    logs: [
      { address: trackedPool, topics: ['0xabc'] },
      { address: trackedPool.toUpperCase(), topics: ['0xdef'] },
      { address: '0x0000000000000000000000000000000000000001' },
      { data: '0x1234' },
    ],
  }, [trackedPool]);

  assert.deepEqual(parsed, { hintTypes: ['txs', 'logs'], matchedPoolCount: 1 });
});

test('accepts JSON SSE payloads and ignores malformed or unrelated payloads', () => {
  assert.deepEqual(
    parseMevShareHint(JSON.stringify({ logs: [{ address: trackedPool }] }), [trackedPool]),
    { hintTypes: ['logs'], matchedPoolCount: 1 }
  );
  assert.equal(parseMevShareHint('not-json', [trackedPool]), null);
  assert.equal(parseMevShareHint({ logs: [{ address: trackedPool }] }, [] )?.matchedPoolCount, 0);
  assert.equal(parseMevShareHint({ hash: '0x123' }, [trackedPool]), null);
});

test('uses HTTPS defaults for Ethereum mainnet and Sepolia and rejects insecure overrides', () => {
  assert.equal(
    resolveMevShareSseUrl(undefined, 'mainnet'),
    'https://mev-share.flashbots.net/'
  );
  assert.equal(
    resolveMevShareSseUrl(undefined, 'sepolia'),
    'https://mev-share-sepolia.flashbots.net/'
  );
  assert.throws(() => resolveMevShareSseUrl('http://example.test/events'), /must use HTTPS/);
});

test('does not expose configured SSE URL credentials or query tokens in status', () => {
  const client = new MevShareStreamClient({
    endpoint: 'https://user:password@stream.example.test/events?token=secret',
    onHint: () => undefined,
  });
  assert.equal(client.getStatus().endpoint, 'https://stream.example.test');
});
