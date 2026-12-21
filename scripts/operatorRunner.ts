import dotenv from 'dotenv';
import { ethers } from 'ethers';
import { evaluateAutoExecutionGuard, type AutoExecutionRules } from '../src/lib/autoExecutionGuard.ts';
import { encodeExecuteFlashArbitrage, FLAG_AUTO_SWEEP } from '../src/lib/executorAbi.ts';
import type { ArbitrageOpportunity, ChainKey } from '../src/types/arbitrage.ts';

dotenv.config();

const APP_URL = (process.env.VEKTOR_APP_URL || 'https://onrender.com').replace(/\/$/, '');
const OP_KEY = (process.env.OPERATOR_PRIVATE_KEY || '').replace(/^["']+|["']+$/g, '').trim();
const OWNER_ADDR = (process.env.OWNER_ADDRESS || '0x34bcBB17BA0A2F7F4723b7a3eFBE801068a0b091').trim();
const EXECUTORS: Record<'base' | 'arbitrum', string> = {
  base: process.env.EXECUTOR_ADDRESS_BASE || '0x99Cd221088E91E6144A7A66a62AC6Da168303931',
  arbitrum: process.env.EXECUTOR_ADDRESS_ARBITRUM || '0xd812286701322445a67a278321d2b22C2007EaD8',
};
const RPCS: Record<'base' | 'arbitrum', string> = {
  base: process.env.RPC_URL_BASE || 'https://base.org',
  arbitrum: process.env.RPC_URL_ARBITRUM || 'https://arbitrum.io',
};

const dexCode = (d: string): 0 | 1 | 2 | 3 | 4 | 5 =>
  /camelot/i.test(d) ? 5 : /curve/i.test(d) ? 4 : /aerodrome/i.test(d) ? 3 : /balancer/i.test(d) ? 2 : /v2/i.test(d) ? 0 : 1;

let consecutiveReverts = 0;
let todayLossUsd = 0;

async function tick(): Promise<void> {
  if (!OP_KEY) { console.error('[operator] Set OPERATOR_PRIVATE_KEY in environment to run.'); return; }
  let opWallet: ethers.Wallet;
  try {
    const norm = OP_KEY.startsWith('0x') ? OP_KEY : `0x${OP_KEY}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(norm)) { console.error('[operator] OPERATOR_PRIVATE_KEY must be 64 hex chars (got length ' + norm.length + ').'); return; }
    opWallet = new ethers.Wallet(norm);
  } catch (e) { console.error('[operator] Invalid OPERATOR_PRIVATE_KEY:', e instanceof Error ? e.message : e); return; }
  const [gRes, oRes] = await Promise.all([fetch(`${APP_URL}/api/operator/guard`), fetch(`${APP_URL}/api/opportunities`)]);
  const guard = (await gRes.json()) as { rules: AutoExecutionRules };
  const { opportunities = [] } = (await oRes.json()) as { opportunities: ArbitrageOpportunity[] };

  for (const opp of opportunities) {
    if ((opp.chainId !== 'base' && opp.chainId !== 'arbitrum') || !ethers.isAddress(opp.buyPairAddress) || !ethers.isAddress(opp.sellPairAddress)) continue;
    const provider = new ethers.JsonRpcProvider(RPCS[opp.chainId]);
    const feeData = await provider.getFeeData();
    const gasGwei = Number(ethers.formatUnits(feeData.gasPrice ?? 0n, 'gwei'));
    const check = evaluateAutoExecutionGuard({
      rules: guard.rules, chainId: opp.chainId as ChainKey, pair: opp.pair,
      netProfitUsd: opp.netProfitUsd, gasGwei, consecutiveReverts, todayLiveLossUsd: todayLossUsd,
      operatorAddress: opWallet.address, ownerAddress: OWNER_ADDR,
    });
    if (!check.allowed) { console.log(`[skip] ${opp.chainId} ${opp.pair}: ${check.reason}`); continue; }
    const dec = opp.baseDecimals ?? 18;
    const amount = ethers.parseUnits((opp.optimalBorrowUsd / Math.max(opp.buyPriceUsd, 1)).toFixed(Math.min(dec, 6)), dec);
    const minProfit = ethers.parseUnits((guard.rules.minNetProfitUsd / Math.max(opp.buyPriceUsd, 1)).toFixed(Math.min(dec, 6)), dec);
    const calldata = encodeExecuteFlashArbitrage({
      lender: opp.flashLoanProvider, asset: opp.baseAddress, amount, minProfit, flags: FLAG_AUTO_SWEEP,
      hops: [
        { pool: opp.sellPairAddress, dexType: dexCode(opp.sellDex), zeroForOne: opp.baseAddress.toLowerCase() < opp.quoteAddress.toLowerCase(), tokenIn: opp.baseAddress, tokenOut: opp.quoteAddress },
        { pool: opp.buyPairAddress, dexType: dexCode(opp.buyDex), zeroForOne: opp.quoteAddress.toLowerCase() < opp.baseAddress.toLowerCase(), tokenIn: opp.quoteAddress, tokenOut: opp.baseAddress },
      ],
    });
    const executor = EXECUTORS[opp.chainId];
    try {
      await provider.call({ from: opWallet.address, to: executor, data: calldata });
      const tx = await opWallet.connect(provider).sendTransaction({ to: executor, data: calldata });
      console.log(`[exec] Broadcast ${opp.chainId} ${opp.pair} tx=${tx.hash}`);
      const receipt = await tx.wait();
      if (receipt?.status === 1) { consecutiveReverts = 0; console.log(`[confirmed] +$${opp.netProfitUsd.toFixed(2)} swept to ${OWNER_ADDR}`); }
      else { consecutiveReverts += 1; todayLossUsd += opp.estGasUsd; }
    } catch (err) {
      consecutiveReverts += 1;
      console.warn(`[revert-guard] ${opp.chainId} ${opp.pair} blocked before send:`, err instanceof Error ? err.message : err);
    }
  }
}

console.log(`[operator] Starting 24/7 loop against ${APP_URL} (poll every 8s)...`);
setInterval(() => { void tick().catch((e) => console.error('[operator-err]', e)); }, 8_000);
void tick();
