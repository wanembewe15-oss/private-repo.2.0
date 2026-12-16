import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ethers } from 'ethers';
import solc from 'solc';
import { FLASH_EXECUTOR_ARTIFACT } from '../src/generated/FlashArbitrageExecutor.artifact.ts';
import { encodePackedRoute, flashExecutorInterface } from '../src/lib/executorAbi.ts';

const ANVIL_PATH =
  process.env.ANVIL_BIN ??
  (fs.existsSync(path.join(os.homedir(), '.foundry', 'bin', 'anvil'))
    ? path.join(os.homedir(), '.foundry', 'bin', 'anvil')
    : 'anvil');
const ANVIL_AVAILABLE = spawnSync(ANVIL_PATH, ['--version'], { stdio: 'ignore' }).status === 0;

const MOCK_SOURCE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IMockToken {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IExecutorSwapCallback {
    function uniswapV2Call(address sender, uint256 amount0, uint256 amount1, bytes calldata data) external;
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external;
    function pancakeV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external;
    function algebraSwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external;
}

contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }
    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount && allowance[from][msg.sender] >= amount, "allowance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract MockV2Pool {
    address public immutable token0;
    address public immutable token1;
    uint112 private immutable reserve0;
    uint112 private immutable reserve1;
    uint256 public swapCalls;

    constructor(address token0_, address token1_, uint112 reserve0_, uint112 reserve1_) {
        token0 = token0_;
        token1 = token1_;
        reserve0 = reserve0_;
        reserve1 = reserve1_;
    }
    function getReserves() external view returns (uint112, uint112, uint32) {
        return (reserve0, reserve1, 0);
    }
    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external {
        require((amount0Out == 0) != (amount1Out == 0), "swap");
        require(IMockToken(amount0Out == 0 ? token1 : token0).transfer(
            to, amount0Out == 0 ? amount1Out : amount0Out
        ), "output");
        if (data.length != 0) {
            IExecutorSwapCallback(to).uniswapV2Call(msg.sender, amount0Out, amount1Out, data);
        }
        swapCalls += 1;
    }
}

contract MockV3StylePool {
    address public immutable token0;
    address public immutable token1;
    bool public immutable algebra;
    bool public immutable pancake;
    uint256 public swapCalls;

    constructor(address token0_, address token1_, bool algebra_, bool pancake_) {
        token0 = token0_;
        token1 = token1_;
        algebra = algebra_;
        pancake = pancake_;
    }
    function fee() external pure returns (uint24) { return 500; }
    function globalState() external pure returns (uint160,int24,uint16,uint16,uint16,uint8,bool) {
        return (0, 0, 0, 0, 0, 0, true);
    }
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160, bytes calldata data)
        external returns (int256 amount0, int256 amount1)
    {
        require(amountSpecified != 0 && (!algebra || amountSpecified > 0), "amount");
        uint256 amountIn = uint256(amountSpecified > 0 ? amountSpecified : -amountSpecified);
        uint256 amountOut = algebra ? amountIn * 10 : amountIn;
        address input = zeroForOne ? token0 : token1;
        address output = zeroForOne ? token1 : token0;
        require(IMockToken(output).transfer(recipient, amountOut), "output");
        if (algebra) {
            IExecutorSwapCallback(msg.sender).algebraSwapCallback(
                zeroForOne ? int256(amountIn) : -int256(amountOut),
                zeroForOne ? -int256(amountOut) : int256(amountIn),
                data
            );
        } else if (pancake) {
            IExecutorSwapCallback(msg.sender).pancakeV3SwapCallback(
                zeroForOne ? int256(amountIn) : -int256(amountOut),
                zeroForOne ? -int256(amountOut) : int256(amountIn),
                data
            );
        } else {
            IExecutorSwapCallback(msg.sender).uniswapV3SwapCallback(
                zeroForOne ? int256(amountIn) : -int256(amountOut),
                zeroForOne ? -int256(amountOut) : int256(amountIn),
                data
            );
        }
        require(input != output, "tokens");
        swapCalls += 1;
        return zeroForOne
            ? (int256(amountIn), -int256(amountOut))
            : (-int256(amountOut), int256(amountIn));
    }
}

contract MockCurvePool {
    address public immutable coin0;
    address public immutable coin1;
    uint256 public exchangeCalls;

    constructor(address coin0_, address coin1_) {
        coin0 = coin0_;
        coin1 = coin1_;
    }
    function coins(int128 index) external view returns (address) {
        require(index == 0 || index == 1, "index");
        return index == 0 ? coin0 : coin1;
    }
    function exchange(int128 i, int128 j, uint256 dx, uint256 minDy) external returns (uint256 dy) {
        require(i == 0 && j == 1, "indices");
        address input = coin0;
        address output = coin1;
        require(IMockToken(input).transferFrom(msg.sender, address(this), dx), "input");
        dy = dx * 10;
        require(dy >= minDy && IMockToken(output).transfer(msg.sender, dy), "output");
        exchangeCalls += 1;
    }
}`;

function compileMocks(): Record<string, { abi: ethers.InterfaceAbi; bytecode: string }> {
  const input = {
    language: 'Solidity',
    sources: { 'DirectDexMocks.sol': { content: MOCK_SOURCE } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input))) as {
    errors?: Array<{ severity: string; formattedMessage: string }>;
    contracts?: Record<
      string,
      Record<string, { abi: ethers.InterfaceAbi; evm: { bytecode: { object: string } } }>
    >;
  };
  const errors = (output.errors ?? []).filter((entry) => entry.severity === 'error');
  if (errors.length) throw new Error(errors.map((entry) => entry.formattedMessage).join('\n'));
  const contracts = output.contracts?.['DirectDexMocks.sol'];
  if (!contracts) throw new Error('Direct DEX mock contracts did not compile.');
  return Object.fromEntries(
    Object.entries(contracts).map(([name, artifact]) => [
      name,
      { abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}` },
    ])
  );
}

async function findAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate an Anvil port.');
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function waitForAnvil(child: ChildProcess, rpcUrl: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Anvil exited early (${child.exitCode}).`);
    try {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok && (await response.json() as { result?: string }).result === '0x7a69') return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error('Timed out waiting for local Anvil.');
}

test(
  'Pancake V3, Sushi V2, Curve, and Camelot V3 packed hops execute against local mocks',
  { skip: ANVIL_AVAILABLE ? false : 'Anvil is not installed; skipping local EVM execution test.' },
  async (t) => {
    const port = await findAvailablePort();
    const rpcUrl = `http://127.0.0.1:${port}`;
    const child = spawn(
      ANVIL_PATH,
      ['--hardfork', 'cancun', '--chain-id', '31337', '--host', '127.0.0.1', '--port', String(port)],
      { stdio: 'ignore' }
    );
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

    await waitForAnvil(child, rpcUrl);
    provider = new ethers.JsonRpcProvider(rpcUrl);
    const signer = await provider.getSigner(0);
    const mocks = compileMocks();
    const deploy = async (name: string, args: unknown[] = []): Promise<ethers.BaseContract> => {
      const artifact = mocks[name];
      if (!artifact) throw new Error(`Missing mock artifact ${name}.`);
      const instance = await new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer)
        .deploy(...args);
      await instance.waitForDeployment();
      return instance;
    };
    const asset = await deploy('MockToken');
    const quote = await deploy('MockToken');
    const assetAddress = await asset.getAddress();
    const quoteAddress = await quote.getAddress();
    const token0 = assetAddress.toLowerCase() < quoteAddress.toLowerCase() ? assetAddress : quoteAddress;
    const token1 = token0 === assetAddress ? quoteAddress : assetAddress;
    const assetIsToken0 = assetAddress.toLowerCase() < quoteAddress.toLowerCase();
    const zeroForOneAssetToQuote = assetIsToken0;
    const zeroForOneQuoteToAsset = !assetIsToken0;
    const amount = ethers.parseEther('1');
    const amountOutLiquidity = ethers.parseEther('100000');

    const scenarios = [
      { name: 'PancakeSwap V3 flash hop', dexType: 1, pool: 'MockV3StylePool', algebra: false, pancake: true },
      { name: 'SushiSwap', dexType: 0, pool: 'MockV2Pool', algebra: false, pancake: false },
      { name: 'Curve', dexType: 4, pool: 'MockCurvePool', algebra: false, pancake: false },
      { name: 'Camelot V3', dexType: 5, pool: 'MockV3StylePool', algebra: true, pancake: false },
      { name: 'PancakeSwap V3 route hop', dexType: 0, pool: 'MockV2Pool', algebra: false, pancake: false, secondHopPancake: true },
    ] as const;

    for (const scenario of scenarios) {
      const hasSecondPancakeHop =
        'secondHopPancake' in scenario && scenario.secondHopPancake;
      const executor = await new ethers.ContractFactory(
        FLASH_EXECUTOR_ARTIFACT.abi,
        FLASH_EXECUTOR_ARTIFACT.bytecode,
        signer
      ).deploy(ethers.ZeroAddress, ethers.ZeroAddress);
      await executor.waitForDeployment();
      const executorAddress = await executor.getAddress();
      if (scenario.name === 'PancakeSwap V3 flash hop') {
        await assert.rejects(
          executor
            .getFunction('pancakeV3SwapCallback')
            .staticCall(1n, 0n, '0x'),
          (error: unknown) => {
            if (
              typeof error !== 'object' ||
              error === null ||
              !('revert' in error) ||
              typeof error.revert !== 'object' ||
              error.revert === null ||
              !('name' in error.revert)
            ) {
              return false;
            }
            return error.revert.name === 'UnauthorizedSwapCallback';
          }
        );
      }
      let firstPool: ethers.BaseContract;
      let firstPoolAddress: string;

      if (scenario.pool === 'MockV2Pool') {
        const reserves = assetIsToken0
          ? [ethers.parseEther('1000'), ethers.parseEther('10000')]
          : [ethers.parseEther('10000'), ethers.parseEther('1000')];
        firstPool = await deploy('MockV2Pool', [token0, token1, ...reserves]);
      } else if (scenario.pool === 'MockCurvePool') {
        firstPool = await deploy('MockCurvePool', [assetAddress, quoteAddress]);
      } else {
        firstPool = await deploy('MockV3StylePool', [
          token0,
          token1,
          scenario.algebra,
          scenario.pancake,
        ]);
      }
      firstPoolAddress = await firstPool.getAddress();

      const secondPoolReserves = assetIsToken0
        ? [ethers.parseEther('10000'), ethers.parseEther('1000')]
        : [ethers.parseEther('1000'), ethers.parseEther('10000')];
      const secondPool = hasSecondPancakeHop
        ? await deploy('MockV3StylePool', [token0, token1, false, true])
        : await deploy('MockV2Pool', [token0, token1, ...secondPoolReserves]);
      const secondPoolAddress = await secondPool.getAddress();
      await (await quote.getFunction('mint')(firstPoolAddress, amountOutLiquidity)).wait();
      await (await asset.getFunction('mint')(firstPoolAddress, amountOutLiquidity)).wait();
      await (await quote.getFunction('mint')(secondPoolAddress, amountOutLiquidity)).wait();
      await (await asset.getFunction('mint')(secondPoolAddress, amountOutLiquidity)).wait();
      await (await quote.getFunction('mint')(executorAddress, amountOutLiquidity)).wait();
      await (await asset.getFunction('mint')(executorAddress, amount)).wait();

      const firstHop = {
        pool: firstPoolAddress,
        dexType: scenario.dexType as 0 | 1 | 4 | 5,
        zeroForOne: scenario.dexType === 4 ? true : zeroForOneAssetToQuote,
        ...(scenario.dexType === 4
          ? { tokenIn: assetAddress, curveI: 0, curveJ: 1 }
          : {}),
      };
      const packedRoute = encodePackedRoute({
        minProfit: ethers.parseEther('0.1'),
        hops: [
          firstHop,
          {
            pool: secondPoolAddress,
            dexType: hasSecondPancakeHop ? 1 : 0,
            zeroForOne: zeroForOneQuoteToAsset,
          },
        ],
      });
      const calldata = flashExecutorInterface.encodeFunctionData('executeFlashArbitrage', [
        0,
        assetAddress,
        amount,
        packedRoute,
      ]);
      await provider.call({ to: executorAddress, from: await signer.getAddress(), data: calldata });
      await (await signer.sendTransaction({
        to: executorAddress,
        data: calldata,
        gasLimit: 2_500_000n,
      })).wait();

      if (scenario.dexType === 4) {
        assert.equal(await firstPool.getFunction('exchangeCalls')(), 1n, scenario.name);
      } else {
        assert.equal(await firstPool.getFunction('swapCalls')(), 1n, scenario.name);
      }
      assert.equal(await secondPool.getFunction('swapCalls')(), 1n, scenario.name);
      assert.ok(
        (await asset.getFunction('balanceOf')(executorAddress) as bigint) > amount,
        `${scenario.name} must leave positive arbitrage profit`
      );
    }
  }
);
