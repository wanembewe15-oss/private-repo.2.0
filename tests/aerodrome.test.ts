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
}

contract MockAerodromeToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract MockAerodromePool {
    address public immutable token0;
    address public immutable token1;
    bool public immutable stable;
    uint256 public reserve0;
    uint256 public reserve1;
    uint256 public swapCalls;
    uint256 public lastAmountIn;
    uint256 public lastAmountOut;
    address public lastTokenIn;

    constructor(address token0_, address token1_, bool stable_) {
        require(token0_ < token1_, "token order");
        token0 = token0_;
        token1 = token1_;
        stable = stable_;
    }

    function sync() public {
        reserve0 = IMockToken(token0).balanceOf(address(this));
        reserve1 = IMockToken(token1).balanceOf(address(this));
    }

    function getAmountOut(uint256 amountIn, address tokenIn) public view returns (uint256) {
        require(tokenIn == token0 || tokenIn == token1, "token");
        return amountIn * (stable ? 105 : 110) / 100;
    }

    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external {
        require(data.length == 0 && (amount0Out == 0) != (amount1Out == 0), "swap args");
        address inputToken = amount0Out == 0 ? token0 : token1;
        address outputToken = amount0Out == 0 ? token1 : token0;
        uint256 inputBalance = IMockToken(inputToken).balanceOf(address(this));
        uint256 inputReserve = inputToken == token0 ? reserve0 : reserve1;
        require(inputBalance > inputReserve, "input");
        uint256 amountIn = inputBalance - inputReserve;
        uint256 amountOut = getAmountOut(amountIn, inputToken);
        require(amountOut == amount0Out + amount1Out, "quoted output mismatch");
        require(IMockToken(outputToken).transfer(to, amountOut), "transfer");

        lastAmountIn = amountIn;
        lastAmountOut = amountOut;
        lastTokenIn = inputToken;
        swapCalls += 1;
        sync();
    }
}`;

function compileMocks(): Record<string, { abi: ethers.InterfaceAbi; bytecode: string }> {
  const input = {
    language: 'Solidity',
    sources: { 'AerodromeMocks.sol': { content: MOCK_SOURCE } },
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

  const contracts = output.contracts?.['AerodromeMocks.sol'];
  if (!contracts) throw new Error('Aerodrome mock contracts did not compile.');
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
  if (!address || typeof address === 'string') throw new Error('Could not allocate a local Anvil port.');
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function waitForAnvil(child: ChildProcess, rpcUrl: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Anvil exited before becoming ready (${child.exitCode}).`);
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
  'Aerodrome volatile and stable mock pools execute getAmountOut and swap in packed routes',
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
    const mockArtifacts = compileMocks();
    const deploy = async (name: string, args: unknown[] = []) => {
      const artifact = mockArtifacts[name];
      if (!artifact) throw new Error(`Missing mock artifact ${name}.`);
      const contract = await new ethers.ContractFactory(
        artifact.abi,
        artifact.bytecode,
        signer
      ).deploy(...args);
      await contract.waitForDeployment();
      return contract;
    };

    const asset = await deploy('MockAerodromeToken');
    const quote = await deploy('MockAerodromeToken');
    const assetAddress = await asset.getAddress();
    const quoteAddress = await quote.getAddress();
    const token0 = assetAddress.toLowerCase() < quoteAddress.toLowerCase() ? assetAddress : quoteAddress;
    const token1 = token0 === assetAddress ? quoteAddress : assetAddress;
    const zeroForOne = assetAddress.toLowerCase() < quoteAddress.toLowerCase();
    const amount = ethers.parseEther('1000');

    for (const stable of [false, true]) {
      const executor = await new ethers.ContractFactory(
        FLASH_EXECUTOR_ARTIFACT.abi,
        FLASH_EXECUTOR_ARTIFACT.bytecode,
        signer
      ).deploy(ethers.ZeroAddress, ethers.ZeroAddress);
      await executor.waitForDeployment();
      const executorAddress = await executor.getAddress();
      const firstPool = await deploy('MockAerodromePool', [token0, token1, stable]);
      const secondPool = await deploy('MockAerodromePool', [token0, token1, stable]);
      const firstPoolAddress = await firstPool.getAddress();
      const secondPoolAddress = await secondPool.getAddress();

      await (await quote.getFunction('mint')(firstPoolAddress, ethers.parseEther('10000'))).wait();
      await (await asset.getFunction('mint')(secondPoolAddress, ethers.parseEther('10000'))).wait();
      await (await firstPool.getFunction('sync')()).wait();
      await (await secondPool.getFunction('sync')()).wait();
      await (await asset.getFunction('mint')(executorAddress, amount)).wait();

      const packedRoute = encodePackedRoute({
        minProfit: ethers.parseEther('100'),
        hops: [
          { pool: firstPoolAddress, dexType: 3, zeroForOne },
          { pool: secondPoolAddress, dexType: 3, zeroForOne: !zeroForOne },
        ],
      });
      const callData = flashExecutorInterface.encodeFunctionData('executeFlashArbitrage', [
        0,
        assetAddress,
        amount,
        packedRoute,
      ]);
      await (await signer.sendTransaction({
        to: executorAddress,
        data: callData,
        gasLimit: 2_000_000n,
      })).wait();

      assert.equal(await firstPool.getFunction('swapCalls')(), 1n);
      assert.equal(await secondPool.getFunction('swapCalls')(), 1n);
      assert.equal(await firstPool.getFunction('stable')(), stable);
      assert.equal(await secondPool.getFunction('stable')(), stable);
      for (const pool of [firstPool, secondPool]) {
        const lastAmountIn = await pool.getFunction('lastAmountIn')() as bigint;
        const lastAmountOut = await pool.getFunction('lastAmountOut')() as bigint;
        const lastTokenIn = await pool.getFunction('lastTokenIn')() as string;
        assert.equal(
          await pool.getFunction('getAmountOut')(lastAmountIn, lastTokenIn),
          lastAmountOut
        );
      }
      assert.ok((await asset.getFunction('balanceOf')(executorAddress) as bigint) > amount);
    }
  }
);
