import test from 'node:test';
import assert from 'node:assert/strict';
import {
  JsonRpcCallError,
  ReceiptVerificationError,
  jsonRpcCall,
  jsonRpcCallResult,
  verifyConfirmedTransactionOnChain,
} from '../src/lib/jsonRpc.ts';
import { buildConfirmedReceiptFields } from '../src/lib/confirmedExecution.ts';

const txHash = `0x${'a'.repeat(64)}`;
const otherTxHash = `0x${'b'.repeat(64)}`;
const target = `0x${'1'.repeat(40)}`;
const otherTarget = `0x${'2'.repeat(40)}`;

function rpcResponse(result: unknown, status = 200): Response {
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', id: 1, result }),
    { status, headers: { 'Content-Type': 'application/json' } }
  );
}

function successfulReceipt(overrides: Record<string, unknown> = {}) {
  return {
    transactionHash: txHash,
    to: target,
    status: '0x1',
    blockNumber: '0x10',
    ...overrides,
  };
}

test('JSON-RPC validates method-specific hex and receipt results', async () => {
  const receipt = successfulReceipt();
  const objectFetcher: typeof fetch = async () => rpcResponse(receipt);
  const nullFetcher: typeof fetch = async () => rpcResponse(null);
  assert.deepEqual(await jsonRpcCallResult('https://rpc.invalid', 'eth_getTransactionReceipt', [], objectFetcher), receipt);
  assert.equal(await jsonRpcCallResult('https://rpc.invalid', 'eth_getTransactionReceipt', [], nullFetcher), null);
  await assert.rejects(
    jsonRpcCall('https://rpc.invalid', 'eth_blockNumber', [], async () => rpcResponse('not-hex')),
    (error: unknown) => error instanceof JsonRpcCallError && error.kind === 'malformed'
  );
  assert.equal(
    await jsonRpcCall('https://rpc.invalid', 'eth_blockNumber', [], async () => rpcResponse('0x10')),
    '0x10'
  );
  assert.equal(await jsonRpcCall('https://rpc.invalid', 'eth_getCode', [], async () => rpcResponse('0x')), '0x');
  assert.equal(await jsonRpcCall('https://rpc.invalid', 'eth_call', [], async () => rpcResponse('0xabcd')), '0xabcd');
  await assert.rejects(
    jsonRpcCall('https://rpc.invalid', 'eth_getCode', [], async () => rpcResponse('0x1')),
    (error: unknown) => error instanceof JsonRpcCallError && error.kind === 'malformed'
  );
  await assert.rejects(
    jsonRpcCall('https://rpc.invalid', 'eth_getTransactionReceipt', [], async () => rpcResponse('0x')),
    (error: unknown) => error instanceof JsonRpcCallError && error.kind === 'malformed'
  );
});

test('JSON-RPC distinguishes transport, JSON-RPC, and malformed responses', async () => {
  const privateTransportDetail = 'rpc-key-should-not-leak';
  await assert.rejects(
    jsonRpcCallResult('https://rpc.invalid', 'eth_blockNumber', [], async () => {
      throw new Error(privateTransportDetail);
    }),
    (error: unknown) =>
      error instanceof JsonRpcCallError &&
      error.kind === 'transport' &&
      !error.message.includes(privateTransportDetail)
  );
  await assert.rejects(
    jsonRpcCallResult('https://rpc.invalid', 'eth_blockNumber', [], async () =>
      new Response('unavailable', { status: 503 })
    ),
    (error: unknown) => error instanceof JsonRpcCallError && error.kind === 'transport'
  );
  await assert.rejects(
    jsonRpcCallResult('https://rpc.invalid', 'eth_blockNumber', [], async () =>
      new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32000, message: privateTransportDetail },
      }))
    ),
    (error: unknown) =>
      error instanceof JsonRpcCallError &&
      error.kind === 'json_rpc' &&
      !error.message.includes(privateTransportDetail)
  );
  await assert.rejects(
    jsonRpcCallResult('https://rpc.invalid', 'eth_blockNumber', [], async () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { message: 'invalid' } }))
    ),
    (error: unknown) => error instanceof JsonRpcCallError && error.kind === 'malformed'
  );
  await assert.rejects(
    jsonRpcCallResult('https://rpc.invalid', 'eth_blockNumber', [], async () =>
      new Response('{not json')
    ),
    (error: unknown) => error instanceof JsonRpcCallError && error.kind === 'malformed'
  );
});

test('JSON-RPC errors preserve nested EVM revert data, including empty reverts', async () => {
  const customErrorData = `0x${'a1b2c3d4'}${'00'.repeat(32)}`;
  for (const data of [
    customErrorData,
    { originalError: { data: customErrorData } },
    '0x',
  ]) {
    await assert.rejects(
      jsonRpcCall('https://rpc.invalid', 'eth_call', [], async () =>
        new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32000, message: 'execution reverted', data },
        }))
      ),
      (error: unknown) =>
        error instanceof JsonRpcCallError &&
        error.kind === 'json_rpc' &&
        error.data === (data === '0x' ? '0x' : customErrorData)
    );
  }
});

test('receipt verification marks null as pending and accepts a mined successful receipt', async () => {
  await assert.rejects(
    verifyConfirmedTransactionOnChain(['rpc'], txHash, target, async () => null),
    (error: unknown) => error instanceof ReceiptVerificationError && error.kind === 'pending'
  );

  const verified = await verifyConfirmedTransactionOnChain(
    ['rpc'],
    txHash,
    target,
    async () => successfulReceipt()
  );
  assert.deepEqual(verified, { transactionHash: txHash, to: target, blockNumber: 16 });
  assert.deepEqual(buildConfirmedReceiptFields(verified), {
    status: 'confirmed',
    mode: 'onchain',
    isDryRun: false,
    txHash,
    blockNumber: 16,
  });
});

test('receipt verification rejects malformed, mismatched, and reverted receipts', async () => {
  await assert.rejects(
    verifyConfirmedTransactionOnChain(['rpc'], txHash, target, async () => ({ status: '0x1' })),
    (error: unknown) => error instanceof ReceiptVerificationError && error.kind === 'malformed_receipt'
  );
  await assert.rejects(
    verifyConfirmedTransactionOnChain(
      ['rpc'],
      txHash,
      target,
      async () => successfulReceipt({ transactionHash: otherTxHash })
    ),
    (error: unknown) => error instanceof ReceiptVerificationError && error.kind === 'malformed_receipt'
  );
  await assert.rejects(
    verifyConfirmedTransactionOnChain(
      ['rpc'],
      txHash,
      target,
      async () => successfulReceipt({ to: otherTarget })
    ),
    (error: unknown) => error instanceof ReceiptVerificationError && error.kind === 'target_mismatch'
  );
  await assert.rejects(
    verifyConfirmedTransactionOnChain(
      ['rpc'],
      txHash,
      target,
      async () => successfulReceipt({ status: '0x0' })
    ),
    (error: unknown) => error instanceof ReceiptVerificationError && error.kind === 'reverted'
  );
  for (const status of ['0x00', '0x2', '1']) {
    await assert.rejects(
      verifyConfirmedTransactionOnChain(
        ['rpc'],
        txHash,
        target,
        async () => successfulReceipt({ status })
      ),
      (error: unknown) => error instanceof ReceiptVerificationError && error.kind === 'malformed_receipt'
    );
  }
  await assert.rejects(
    verifyConfirmedTransactionOnChain(
      ['rpc'],
      txHash,
      target,
      async () => successfulReceipt({ blockNumber: '0x0' })
    ),
    (error: unknown) => error instanceof ReceiptVerificationError && error.kind === 'malformed_receipt'
  );
});

test('receipt verification preserves RPC error categories and tries fallback endpoints', async () => {
  await assert.rejects(
    verifyConfirmedTransactionOnChain(
      ['rpc'],
      txHash,
      target,
      async () => {
        throw new JsonRpcCallError('json_rpc', 'provider error');
      }
    ),
    (error: unknown) => error instanceof JsonRpcCallError && error.kind === 'json_rpc'
  );
  await assert.rejects(
    verifyConfirmedTransactionOnChain(
      ['rpc'],
      txHash,
      target,
      async () => {
        throw new JsonRpcCallError('transport', 'connection failed');
      }
    ),
    (error: unknown) => error instanceof JsonRpcCallError && error.kind === 'transport'
  );

  let calls = 0;
  const verified = await verifyConfirmedTransactionOnChain(
    ['first', 'second'],
    txHash,
    target,
    async () => {
      calls += 1;
      if (calls === 1) throw new JsonRpcCallError('transport', 'connection failed');
      return successfulReceipt();
    }
  );
  assert.equal(calls, 2);
  assert.equal(verified.blockNumber, 16);
});
