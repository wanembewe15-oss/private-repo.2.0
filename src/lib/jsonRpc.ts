export type JsonRpcCallErrorKind = 'transport' | 'json_rpc' | 'malformed';

export class JsonRpcCallError extends Error {
  constructor(
    readonly kind: JsonRpcCallErrorKind,
    message: string,
    readonly data?: string
  ) {
    super(message);
    this.name = 'JsonRpcCallError';
  }
}

function isHexBytes(value: string): boolean {
  return /^0x(?:[0-9a-fA-F]{2})*$/.test(value);
}

function isHexQuantity(value: string): boolean {
  return /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(value);
}

function isValidMethodResult(method: string, value: unknown): boolean {
  if (method === 'eth_getLogs') {
    return Array.isArray(value) && value.every(isValidLogEntry);
  }
  if (method === 'eth_getTransactionReceipt') {
    return value === null || isRecord(value);
  }
  if (typeof value !== 'string') return false;
  if (method === 'eth_call' || method === 'eth_getCode') return isHexBytes(value);
  if (method === 'eth_sendRawTransaction') return /^0x[0-9a-fA-F]{64}$/.test(value);
  return isHexQuantity(value);
}

function isValidLogEntry(entry: unknown): boolean {
  return (
    isRecord(entry) &&
    typeof entry.address === 'string' &&
    /^0x[0-9a-fA-F]{40}$/.test(entry.address) &&
    Array.isArray(entry.topics) &&
    entry.topics.every((t) => typeof t === 'string' && /^0x[0-9a-fA-F]{64}$/.test(t)) &&
    typeof entry.data === 'string' &&
    /^0x(?:[0-9a-fA-F]{2})*$/.test(entry.data) &&
    typeof entry.blockNumber === 'string' &&
    /^0x[0-9a-fA-F]+$/.test(entry.blockNumber)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractRevertData(value: unknown): string | undefined {
  const pending: unknown[] = [value];
  const visited = new Set<object>();
  const nestedErrorKeys = ['data', 'error', 'info', 'originalError', 'cause', 'result', 'return'];

  while (pending.length > 0) {
    const current = pending.shift();
    if (typeof current === 'string') {
      const text = current.trim();
      if (/^0x(?:[a-fA-F0-9]{2})*$/.test(text)) return text;
      const embeddedHex = text.match(/0x(?:[a-fA-F0-9]{2}){4,}/);
      if (embeddedHex) return embeddedHex[0];
      continue;
    }
    if (!isRecord(current) || visited.has(current)) continue;
    visited.add(current);
    for (const key of nestedErrorKeys) {
      if (key in current) pending.push(current[key]);
    }
  }
  return undefined;
}

export async function jsonRpcCallResult(
  rpcUrl: string,
  method: string,
  params: unknown[] = [],
  fetcher: typeof fetch = fetch
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(
      rpcUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(3_200),
      }
    );
  } catch {
    throw new JsonRpcCallError(
      'transport',
      'RPC transport failed.'
    );
  }

  if (!response.ok) {
    throw new JsonRpcCallError('transport', `RPC HTTP ${response.status}`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new JsonRpcCallError('malformed', 'RPC returned invalid JSON.');
  }

  if (
    !isRecord(payload) ||
    payload.jsonrpc !== '2.0' ||
    payload.id !== 1
  ) {
    throw new JsonRpcCallError('malformed', 'RPC returned an invalid JSON-RPC envelope.');
  }

  if (Object.hasOwn(payload, 'error')) {
    const rpcError = payload.error;
    if (
      isRecord(rpcError) &&
      typeof rpcError.code === 'number' &&
      typeof rpcError.message === 'string'
    ) {
      const revertData = extractRevertData(rpcError);
      throw new JsonRpcCallError('json_rpc', 'RPC endpoint returned a JSON-RPC error.', revertData);
    }
    throw new JsonRpcCallError('malformed', 'RPC returned an invalid JSON-RPC error.');
  }

  if (!Object.hasOwn(payload, 'result')) {
    throw new JsonRpcCallError('malformed', 'RPC response is missing its result.');
  }

  if (!isValidMethodResult(method, payload.result)) {
    throw new JsonRpcCallError(
      'malformed',
      `RPC method ${method} returned a result with an invalid shape.`
    );
  }
  return payload.result;
}

export async function jsonRpcCall(
  rpcUrl: string,
  method: string,
  params: unknown[] = [],
  fetcher: typeof fetch = fetch
): Promise<string> {
  const result = await jsonRpcCallResult(rpcUrl, method, params, fetcher);
  if (typeof result !== 'string') {
    throw new JsonRpcCallError(
      'malformed',
      `RPC method ${method} returned a non-string result.`
    );
  }
  return result;
}

export type ReceiptVerificationErrorKind =
  | 'invalid_tx_hash'
  | 'pending'
  | 'reverted'
  | 'target_mismatch'
  | 'malformed_receipt';

export class ReceiptVerificationError extends Error {
  constructor(
    readonly kind: ReceiptVerificationErrorKind,
    message: string
  ) {
    super(message);
    this.name = 'ReceiptVerificationError';
  }
}

export interface VerifiedTransactionReceipt {
  transactionHash: string;
  to: string;
  blockNumber: number;
}

type JsonRpcCaller = (
  rpcUrl: string,
  method: string,
  params?: unknown[]
) => Promise<unknown>;

function validateReceipt(
  value: unknown,
  txHash: string,
  expectedTargetContract: string
): VerifiedTransactionReceipt {
  if (!isRecord(value)) {
    throw new ReceiptVerificationError('malformed_receipt', 'RPC returned a malformed transaction receipt.');
  }

  const receiptHash = value.transactionHash;
  const recipient = value.to;
  const status = value.status;
  const rawBlockNumber = value.blockNumber;
  if (
    typeof receiptHash !== 'string' ||
    !/^0x[0-9a-fA-F]{64}$/.test(receiptHash) ||
    typeof status !== 'string' ||
    (status !== '0x0' && status !== '0x1') ||
    typeof rawBlockNumber !== 'string' ||
    !isHexQuantity(rawBlockNumber) ||
    typeof recipient !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(recipient)
  ) {
    throw new ReceiptVerificationError('malformed_receipt', 'RPC returned a receipt with invalid fields.');
  }

  if (receiptHash.toLowerCase() !== txHash.toLowerCase()) {
    throw new ReceiptVerificationError('malformed_receipt', 'RPC receipt transaction hash does not match the requested transaction.');
  }
  if (recipient.toLowerCase() !== expectedTargetContract.toLowerCase()) {
    throw new ReceiptVerificationError(
      'target_mismatch',
      'Transaction recipient does not match the expected executor contract.'
    );
  }

  if (status === '0x0') {
    throw new ReceiptVerificationError('reverted', 'On-chain transaction receipt has reverted status.');
  }

  const blockValue = BigInt(rawBlockNumber);
  if (blockValue === 0n || blockValue > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ReceiptVerificationError('malformed_receipt', 'RPC receipt block number is out of range.');
  }

  return {
    transactionHash: receiptHash,
    to: recipient,
    blockNumber: Number(blockValue),
  };
}

export async function verifyConfirmedTransactionOnChain(
  rpcUrls: string[],
  txHash: string,
  expectedTargetContract: string,
  rpcCall: JsonRpcCaller = jsonRpcCallResult
): Promise<VerifiedTransactionReceipt> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new ReceiptVerificationError(
      'invalid_tx_hash',
      'Confirmed execution requires a valid 0x-prefixed 32-byte txHash.'
    );
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(expectedTargetContract)) {
    throw new ReceiptVerificationError(
      'target_mismatch',
      'Confirmed execution requires a valid executor contract address.'
    );
  }

  let pending = false;
  let lastError: unknown = null;
  for (const url of rpcUrls) {
    try {
      const result = await rpcCall(url, 'eth_getTransactionReceipt', [txHash]);
      if (result === null) {
        pending = true;
        continue;
      }
      return validateReceipt(result, txHash, expectedTargetContract);
    } catch (error) {
      if (
        error instanceof ReceiptVerificationError &&
        (error.kind === 'reverted' || error.kind === 'target_mismatch')
      ) {
        throw error;
      }
      lastError = error;
    }
  }

  if (pending) {
    throw new ReceiptVerificationError(
      'pending',
      'Transaction receipt is not available yet; the transaction may still be pending.'
    );
  }
  if (lastError instanceof Error) throw lastError;
  throw new JsonRpcCallError('transport', 'No RPC endpoint could verify the transaction receipt.');
}
