import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ethers } from 'ethers';
import { FLASH_EXECUTOR_ARTIFACT } from '../../src/generated/FlashArbitrageExecutor.artifact.ts';
import { encodePackedRoute, flashExecutorInterface } from '../../src/lib/executorAbi.ts';

const MAINNET_RPC_URL = getConfiguredRpcUrl();
const ANVIL_PATH =
  process.env.ANVIL_BIN ??
  (fs.existsSync(path.join(os.homedir(), '.foundry', 'bin', 'anvil'))
    ? path.join(os.homedir(), '.foundry', 'bin', 'anvil')
    : 'anvil');

const ANVIL_ACCOUNT_MNEMONIC = 'test test test test test test test test test test test junk';
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const UNISWAP_V2_WETH_USDC = '0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc';
const UNISWAP_V3_WETH_USDC_005 = '0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640';
const UNISWAP_V3_SWAP_ROUTER_02 = '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45';
const BUILDER_TIP_BPS = 1_000;

const erc20Interface = new ethers.Interface([
  'function approve(address spender,uint256 amount) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
  'function deposit() payable',
]);
const pairInterface = new ethers.Interface([
  'event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function getReserves() view returns (uint112 reserve0,uint112 reserve1,uint32 blockTimestampLast)',
]);
const v3PoolInterface = new ethers.Interface([
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
  'function token0() view returns (address)',
  'function token1() view returns (address)',
]);
const swapRouterInterface = new ethers.Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
]);

function getConfiguredRpcUrl(): string | undefined {
  const fromEnvironment = process.env.EVM_RPC_URL?.trim();
  if (fromEnvironment) return fromEnvironment;

  try {
    const envFile = fs.readFileSync(path.resolve(process.cwd(), '.env'), 'utf8');
    for (const line of envFile.split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?EVM_RPC_URL\s*=\s*(.*?)\s*$/);
      if (!match?.[1]) continue;
      const value = match[1].trim();
      const unquoted = value.match(/^(['"])(.*)\1$/)?.[2] ?? value;
      if (unquoted) return unquoted;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function findAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Could not allocate a local Anvil port.');
  }
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function waitForAnvil(
  child: ChildProcess,
  rpcUrl: string,
  getSpawnError: () => Error | undefined
): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (getSpawnError()) throw new Error(`Could not start Anvil: ${getSpawnError()!.message}`);
    if (child.exitCode !== null) throw new Error(`Anvil exited before becoming ready (${child.exitCode}).`);
    try {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) {
        const result = (await response.json()) as { result?: string };
        if (result.result === '0x7a69') return;
      }
    } catch {
      // The local process may still be starting or the fork RPC may be initializing.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Timed out waiting for the Cancun Anvil mainnet fork to start.');
}

function findRevertData(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as {
    data?: unknown;
    error?: { data?: unknown };
    info?: { error?: { data?: unknown } };
  };
  for (const value of [candidate.data, candidate.error?.data, candidate.info?.error?.data]) {
    if (typeof value === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(value)) return value;
  }
  return undefined;
}

test(
  'mainnet fork executes a Uniswap V2 flash swap through a dislocated Uniswap V3 pool',
  { skip: MAINNET_RPC_URL ? false : 'Set EVM_RPC_URL to a mainnet RPC to run the Anvil fork test.' },
  async (t) => {
    const port = await findAvailablePort();
    const localRpcUrl = `http://127.0.0.1:${port}`;
    const child = spawn(
      ANVIL_PATH,
      [
        '--fork-url',
        MAINNET_RPC_URL!,
        '--hardfork',
        'cancun',
        '--chain-id',
        '31337',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--block-base-fee-per-gas',
        '0',
      ],
      { stdio: 'ignore' }
    );
    let spawnError: Error | undefined;
    child.once('error', (error) => {
      spawnError = error;
    });

    let provider: ethers.JsonRpcProvider | undefined;
    t.after(async () => {
      provider?.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await Promise.race([
          new Promise<void>((resolve) => child.once('exit', () => resolve())),
          new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    });

    await waitForAnvil(child, localRpcUrl, () => spawnError);
    provider = new ethers.JsonRpcProvider(localRpcUrl);
    const owner = ethers.HDNodeWallet.fromPhrase(ANVIL_ACCOUNT_MNEMONIC).connect(provider);
    const coinbase = ethers.Wallet.createRandom().address;
    await provider.send('anvil_setCoinbase', [coinbase]);

    for (const address of [
      WETH,
      USDC,
      UNISWAP_V2_WETH_USDC,
      UNISWAP_V3_WETH_USDC_005,
      UNISWAP_V3_SWAP_ROUTER_02,
    ]) {
      assert.notEqual(await provider.getCode(address), '0x', `Missing mainnet contract at ${address}`);
    }

    const pair = new ethers.Contract(UNISWAP_V2_WETH_USDC, pairInterface, provider);
    const v3Pool = new ethers.Contract(UNISWAP_V3_WETH_USDC_005, v3PoolInterface, provider);
    assert.equal((await pair.token0()).toLowerCase(), USDC.toLowerCase());
    assert.equal((await pair.token1()).toLowerCase(), WETH.toLowerCase());
    assert.equal((await v3Pool.token0()).toLowerCase(), USDC.toLowerCase());
    assert.equal((await v3Pool.token1()).toLowerCase(), WETH.toLowerCase());

    const factory = new ethers.ContractFactory(
      FLASH_EXECUTOR_ARTIFACT.abi,
      FLASH_EXECUTOR_ARTIFACT.bytecode,
      owner
    );
    const executor = await factory.deploy(ethers.ZeroAddress, ethers.ZeroAddress, {
      gasPrice: 0n,
      gasLimit: 8_000_000n,
    });
    await executor.waitForDeployment();

    const weth = new ethers.Contract(WETH, erc20Interface, owner);
    const manipulationAmount = ethers.parseEther('1000');
    await (
      await weth.getFunction('deposit')({
        value: manipulationAmount,
        gasPrice: 0n,
        gasLimit: 200_000n,
      })
    ).wait();
    await (
      await weth.getFunction('approve')(UNISWAP_V3_SWAP_ROUTER_02, manipulationAmount, {
        gasPrice: 0n,
        gasLimit: 200_000n,
      })
    ).wait();

    const manipulationCall = swapRouterInterface.encodeFunctionData('exactInputSingle', [
      {
        tokenIn: WETH,
        tokenOut: USDC,
        fee: 500,
        recipient: owner.address,
        amountIn: manipulationAmount,
        amountOutMinimum: 1n,
        sqrtPriceLimitX96: 0n,
      },
    ]);
    const manipulationTransaction = {
      to: UNISWAP_V3_SWAP_ROUTER_02,
      data: manipulationCall,
      gasPrice: 0n,
      gasLimit: 6_000_000n,
    };
    await owner.call(manipulationTransaction);
    await (await owner.sendTransaction(manipulationTransaction)).wait();

    const reserves = await pair.getReserves();
    const borrowAmount = BigInt(reserves.reserve0) / 1_000n;
    assert.ok(borrowAmount > 0n, 'The V2 pair must have USDC liquidity for the flash swap.');

    const minProfit = ethers.parseEther('0.001');
    const packedRoute = encodePackedRoute({
      flags: 0,
      minProfit,
      builderTipBps: BUILDER_TIP_BPS,
      hops: [
        { pool: UNISWAP_V2_WETH_USDC, dexType: 0, zeroForOne: false },
        { pool: UNISWAP_V3_WETH_USDC_005, dexType: 1, zeroForOne: true },
      ],
    });
    const executeFlashArbitrage = executor.getFunction('executeFlashArbitrage');
    const lender = 3;
    const expectedProfitErrorSelector =
      flashExecutorInterface.getError('InsufficientArbitrageProfit')?.selector;
    assert.ok(expectedProfitErrorSelector);

    const ownerWethBefore = BigInt(await weth.balanceOf(owner.address));
    const coinbaseBalanceBefore = await provider.getBalance(coinbase);
    const receipt = await (
      await executeFlashArbitrage(lender, WETH, borrowAmount, packedRoute, {
        gasPrice: 0n,
        gasLimit: 8_000_000n,
      })
    ).wait();
    assert.equal(receipt?.status, 1, 'The packed direct-pool flash-swap route should succeed.');

    const arbitrageEvent = receipt!.logs
      .map((log) => {
        try {
          return flashExecutorInterface.parseLog(log);
        } catch {
          return null;
        }
      })
      .find((event) => event?.name === 'ArbitrageExecuted');
    assert.ok(arbitrageEvent, 'The Uniswap V2 flash-swap callback should emit ArbitrageExecuted.');
    const pairSwapEvent = receipt!.logs
      .filter((log) => log.address.toLowerCase() === UNISWAP_V2_WETH_USDC.toLowerCase())
      .map((log) => {
        try {
          return pairInterface.parseLog(log);
        } catch {
          return null;
        }
      })
      .find((event) => event?.name === 'Swap');
    const v3SwapEvent = receipt!.logs
      .filter((log) => log.address.toLowerCase() === UNISWAP_V3_WETH_USDC_005.toLowerCase())
      .map((log) => {
        try {
          return v3PoolInterface.parseLog(log);
        } catch {
          return null;
        }
      })
      .find((event) => event?.name === 'Swap');
    assert.ok(pairSwapEvent, 'The V2 pair should emit its repayment swap event.');
    assert.ok(v3SwapEvent, 'The V3 pool should emit its WETH output swap event.');
    const v3WethOutput = -BigInt(v3SwapEvent.args.amount1);
    const v2WethRepayment = BigInt(pairSwapEvent.args.amount1In);
    const grossProfit = v3WethOutput - v2WethRepayment;
    assert.ok(grossProfit > minProfit, 'The dislocated route must exceed minProfit.');
    const netProfitAfterTip = BigInt(arbitrageEvent.args.netProfit);
    const tipBase = grossProfit - minProfit;
    const expectedTip =
      (tipBase / 10_000n) * BigInt(BUILDER_TIP_BPS) +
      ((tipBase % 10_000n) * BigInt(BUILDER_TIP_BPS)) / 10_000n;
    assert.ok(expectedTip > 0n, 'The route must generate a non-zero native builder tip.');
    assert.equal(netProfitAfterTip, grossProfit - expectedTip);

    const coinbaseBalanceAfter = await provider.getBalance(coinbase);
    const minedBlock = await provider.getBlock(receipt!.blockNumber);
    const baseFeePerGas = minedBlock?.baseFeePerGas ?? 0n;
    const effectiveGasPrice = receipt!.gasPrice ?? 0n;
    const coinbaseGasReward =
      receipt!.gasUsed *
      (effectiveGasPrice > baseFeePerGas ? effectiveGasPrice - baseFeePerGas : 0n);
    assert.equal(
      coinbaseBalanceAfter - coinbaseBalanceBefore,
      expectedTip + coinbaseGasReward,
      `Coinbase payout mismatch (tip=${expectedTip}, gasReward=${coinbaseGasReward}, gasUsed=${receipt!.gasUsed}, gasPrice=${effectiveGasPrice}, baseFee=${baseFeePerGas}).`
    );
    const executorWethAfter = BigInt(await weth.balanceOf(await executor.getAddress()));
    assert.equal(executorWethAfter, netProfitAfterTip);
    assert.equal(BigInt(await weth.balanceOf(owner.address)), ownerWethBefore);

    const unprofitableRoute = encodePackedRoute({
      flags: 0,
      minProfit: ethers.parseEther('1000000'),
      builderTipBps: 0,
      hops: [
        { pool: UNISWAP_V2_WETH_USDC, dexType: 0, zeroForOne: false },
        { pool: UNISWAP_V3_WETH_USDC_005, dexType: 1, zeroForOne: true },
      ],
    });
    let revertError: unknown;
    try {
      await executeFlashArbitrage.staticCall(lender, WETH, borrowAmount, unprofitableRoute);
    } catch (error) {
      revertError = error;
    }
    assert.ok(revertError, 'An impossible minProfit must revert on-chain.');
    const revertData = findRevertData(revertError);
    assert.ok(revertData, 'The unprofitable route should return custom-error revert data.');
    assert.equal(revertData.slice(0, 10), expectedProfitErrorSelector);
  }
);
