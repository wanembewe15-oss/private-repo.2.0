import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  assertLiveMevRoute,
  getMevProtectionModeForChain,
  resolveMevRoute,
  sendMevProtectedTransaction,
} from '../src/utils/mevRouter.ts';

const noCustomRpc = {};
const signedTx = `0x${'ab'.repeat(32)}`;
const txHash = `0x${'cd'.repeat(32)}`;

test('selects a chain-compatible MEV default when changing networks', () => {
  assert.equal(getMevProtectionModeForChain(1, 'flashbots_fast'), 'flashbots_fast');
  assert.equal(getMevProtectionModeForChain(11155111, 'mev_blocker'), 'flashbots_fast');
  for (const chainId of [56, 137, 42161, 8453]) {
    assert.equal(getMevProtectionModeForChain(chainId, 'flashbots_fast'), 'public_mempool');
    assert.equal(resolveMevRoute(chainId, noCustomRpc, 'flashbots_fast').status,
      chainId === 42161 || chainId === 8453 ? 'sequencer_direct' : 'public_mempool');
  }
  assert.equal(
    resolveMevRoute(56, { bsc: 'https://private-rpc.example.test' }, 'flashbots_fast').providerLabel,
    'Custom Private RPC'
  );
});

test('fork simulation does not require a live private relay', () => {
  const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  const routeStart = serverSource.indexOf("app.post('/api/fork-simulate'");
  assert.notEqual(routeStart, -1);
  const nextRoute = serverSource.indexOf('\napp.', routeStart + 1);
  const routeSource = serverSource.slice(routeStart, nextRoute === -1 ? undefined : nextRoute);
  assert.doesNotMatch(routeSource, /assertLiveMevRoute/);
});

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

  const sepolia = resolveMevRoute(11155111, noCustomRpc, 'flashbots_fast');
  assert.equal(sepolia.protected, true);
  assert.equal(sepolia.endpointUrl, 'https://rpc-sepolia.flashbots.net');
});

test('resolves sequencer-direct and custom/private versus public routes', () => {
  const sequencer = resolveMevRoute(42161, noCustomRpc, 'public_mempool');
  assert.equal(sequencer.status, 'sequencer_direct');
  assert.equal(sequencer.protected, true);
  assert.equal(sequencer.providerLabel, 'Sequencer Direct');
  assert.doesNotThrow(() => assertLiveMevRoute(sequencer, 42161, 'flashbots_fast'));

  const privatePolygon = resolveMevRoute(137, { polygon: 'https://rpc.example.test' }, true);
  assert.equal(privatePolygon.protected, true);
  assert.equal(privatePolygon.providerLabel, 'Custom Private RPC');

  const publicPolygon = resolveMevRoute(137, noCustomRpc, false);
  assert.equal(publicPolygon.protected, false);
  assert.equal(publicPolygon.status, 'public_mempool');
  assert.equal(publicPolygon.providerLabel, 'Public RPC (Unprotected)');
  assert.throws(
    () => assertLiveMevRoute(publicPolygon, 137, 'flashbots_fast'),
    /No private relay is available for chain 137/
  );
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
      /requires a private relay or sequencer route/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('rejects public-mempool live routing unless explicitly enabled for a test chain', () => {
  const previous = process.env.ALLOW_PUBLIC_MEMPOOL;
  try {
    delete process.env.ALLOW_PUBLIC_MEMPOOL;
    const publicMainnet = resolveMevRoute(1, noCustomRpc, 'public_mempool');
    assert.throws(() => assertLiveMevRoute(publicMainnet, 1), /requires a private relay or sequencer route/);

    process.env.ALLOW_PUBLIC_MEMPOOL = 'true';
    const publicSepolia = resolveMevRoute(11155111, noCustomRpc, 'public_mempool');
    assert.doesNotThrow(() => assertLiveMevRoute(publicSepolia, 11155111));
    assert.throws(() => assertLiveMevRoute(publicMainnet, 1), /local\/testnet testing/);
  } finally {
    if (previous === undefined) delete process.env.ALLOW_PUBLIC_MEMPOOL;
    else process.env.ALLOW_PUBLIC_MEMPOOL = previous;
  }
});

test('public-mempool transactions are rejected before network submission by default', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('Public submission should never be reached.');
  };
  const previous = process.env.ALLOW_PUBLIC_MEMPOOL;
  delete process.env.ALLOW_PUBLIC_MEMPOOL;
  try {
    await assert.rejects(
      sendMevProtectedTransaction({
        chainId: 1,
        signedTx,
        customPrivateRpcUrls: noCustomRpc,
        mevProtectionDefault: 'public_mempool',
      }),
      /requires a private relay or sequencer route/
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) delete process.env.ALLOW_PUBLIC_MEMPOOL;
    else process.env.ALLOW_PUBLIC_MEMPOOL = previous;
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
