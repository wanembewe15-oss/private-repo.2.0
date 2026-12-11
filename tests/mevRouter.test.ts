import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMevRoute, sendMevProtectedTransaction } from '../src/utils/mevRouter.ts';

const noCustomRpc = {};
const signedTx = `0x${'ab'.repeat(32)}`;
const txHash = `0x${'cd'.repeat(32)}`;

test('resolves Ethereum Flashbots and MEV Blocker routes', () => {
  const flashbots = resolveMevRoute(1, noCustomRpc, 'flashbots_fast');
  assert.equal(flashbots.protected, true);
  assert.equal(flashbots.providerLabel, 'Flashbots Protect Fast');
  assert.equal(flashbots.revertProtection, true);
  assert.equal(flashbots.endpointUrl, 'https://rpc.flashbots.net/fast');

  const mevBlocker = resolveMevRoute(1, noCustomRpc, 'mev_blocker');
  assert.equal(mevBlocker.providerLabel, 'MEV Blocker');
  assert.equal(mevBlocker.revertProtection, true);
  assert.equal(mevBlocker.endpointUrl, 'https://rpc.mevblocker.io/noreverts');
});

test('resolves sequencer-direct and custom/private versus public routes', () => {
  const sequencer = resolveMevRoute(42161, noCustomRpc, 'public_mempool');
  assert.equal(sequencer.status, 'sequencer_direct');
  assert.equal(sequencer.protected, true);
  assert.equal(sequencer.providerLabel, 'Sequencer Direct');

  const privatePolygon = resolveMevRoute(137, { polygon: 'https://rpc.example.test' }, true);
  assert.equal(privatePolygon.protected, true);
  assert.equal(privatePolygon.providerLabel, 'Custom Private RPC');

  const publicPolygon = resolveMevRoute(137, noCustomRpc, false);
  assert.equal(publicPolygon.protected, false);
  assert.equal(publicPolygon.status, 'public_mempool');
  assert.equal(publicPolygon.providerLabel, 'Public RPC (Unprotected)');
});

test('blocks a signed transaction before broadcasting when protection is required', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('The sender must not reach public RPC.');
  };
  try {
    await assert.rejects(
      sendMevProtectedTransaction({
        chainId: 137,
        signedTx,
        customPrivateRpcUrls: noCustomRpc,
        mevProtectionDefault: true,
      }),
      /MEV protection is required/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('broadcasts through the resolved custom private RPC', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: txHash }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const result = await sendMevProtectedTransaction({
      chainId: 'polygon',
      signedTx,
      customPrivateRpcUrls: { polygon: 'https://rpc.example.test' },
      mevProtectionDefault: true,
    });
    assert.equal(requestedUrl, 'https://rpc.example.test/');
    assert.equal(result.txHash, txHash);
    assert.equal(result.protected, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
