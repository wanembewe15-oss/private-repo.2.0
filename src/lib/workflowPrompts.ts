export type TradeWorkflowStepId = 'spot' | 'fork_sim' | 'execute' | 'withdraw';

export interface TradeWorkflowStepPrompt {
  id: TradeWorkflowStepId;
  stepNumber: string;
  shortTitle: string;
  title: string;
  tabLabel: string;
  summaryPrompt: string;
  checklist: string[];
  copyPrompt: string;
  nextStepId: TradeWorkflowStepId;
  nextActionLabel: string;
}

export const TRADE_WORKFLOW_PROMPTS: readonly TradeWorkflowStepPrompt[] = [
  {
    id: 'spot',
    stepNumber: '01',
    shortTitle: 'Spot Opportunity',
    title: 'Spot & Size a Flash-Loan Opportunity',
    tabLabel: 'Arbitrage Feed',
    summaryPrompt:
      'Use "L2 Mid-Cap Focus" or "> 20 bps" to surface high-win-rate pairs (AERO, cbBTC, ARB, GMX, wstETH, OP), verify BAL 0% and Q* loan size in Route Inspector, set Max gas & L2 Priority (1.0x–1.5x), then click Simulate.',
    checklist: [
      'Click "L2 Mid-Cap Focus" to prioritize lower-competition Base/Arbitrum/Optimism mid-cap pairs ahead of WETH/USDC majors.',
      'Check Route Inspector for Balancer V2 (0.00% fee) routing, Q* optimal borrow size, and positive net profit after gas & impact.',
      'Set Max gas (Gwei), Loss cap ($), and L2 Priority Boost (1.0x Normal / 1.25x Fast / 1.5x Aggressive) before simulating.',
      'Click "Simulate" on a row or "Simulate this route" to carry exact pair, DEXs, and Q* borrow size into Fork Sim.',
    ],
    copyPrompt: [
      'STEP 1 — SPOT OPPORTUNITY (Arbitrage Feed):',
      '1. Filter feed using "L2 Mid-Cap Focus" (AERO, cbBTC, ARB, GMX, wstETH, OP) or "> 20 bps".',
      '2. Verify flash lender shows BAL 0% (Balancer V2) with verified depth >= Q* (or clean Aave V3 5 bps fallback).',
      '3. Confirm Route Inspector Net > $0 after DEX fees, quadratic price impact, and gas.',
      '4. Set Max gas (Gwei), Loss cap ($), and L2 Priority Boost (1.0x / 1.25x / 1.5x).',
      '5. Click "Simulate this route" to open Fork Sim prefilled with this route.',
    ].join('\n'),
    nextStepId: 'fork_sim',
    nextActionLabel: 'Next: Open Fork Sim',
  },
  {
    id: 'fork_sim',
    stepNumber: '02',
    shortTitle: 'Run Fork Sim',
    title: 'Validate Atomic 6-Frame Fork Simulation',
    tabLabel: 'Fork Sim',
    summaryPrompt:
      'Review prefilled network, Balancer V2 0% lender, and Q* loan size, then click "Run fork simulation". Confirm all 6 frames pass pinned-block eth_call with zero revert errors before queueing or executing.',
    checklist: [
      'Verify Network, Buy/Sell DEXs, Borrow Asset, and Loan size match the Route Inspector Q* recommendation.',
      'Keep Fault scenario on "Normal execution" and check Balancer V2 Vault (or fallback lender) has liquidity above borrow amount.',
      'Click "Run fork simulation" and verify all 6 frames (Borrow → Callback → Buy → Sell → Repay → MinProfit) pass pinned eth_call.',
      'Inspect Revert decoder if a simulation fails (e.g., BAL#507 insufficient vault liquidity or InsufficientArbitrageProfit) before moving to My Trades.',
    ],
    copyPrompt: [
      'STEP 2 — FORK SIMULATION (Fork Sim):',
      '1. Confirm prefilled Network, Buy/Sell DEX route, Borrowed Asset, and Q* loan size.',
      '2. Prefer Balancer V2 Vault (0 bps) when token liquidity >= Q*; verify no BAL#507 liquidity shortage.',
      '3. Click "Run fork simulation" to execute eth_call against the pinned block.',
      '4. Confirm "Passed", positive Net result after loan fee + gas, and 0 reverted frames.',
      '5. Test edge resilience with fault scenarios if needed, then proceed to My Trades / Pre-Trade execution.',
    ].join('\n'),
    nextStepId: 'execute',
    nextActionLabel: 'Next: My Trades & Execute',
  },
  {
    id: 'execute',
    stepNumber: '03',
    shortTitle: 'Execute Trade',
    title: 'Run Pre-Trade Safety & Broadcast Trade',
    tabLabel: 'My Trades',
    summaryPrompt:
      'Confirm MEV Shield (Flashbots Protect on L1 or private L2 sequencer), deployed FlashArbitrageExecutor address, slippage cap, and net profit gate. Run Simulation dry-run first; switch to Live only when ready to sign.',
    checklist: [
      'Open any queued/selected route in Pre-Trade Simulator or review settled/queued runs in My Trades.',
      'Verify MEV Shield is green, Kill switch is inactive, and your chain executor bytecode is verified in Contracts & Import.',
      'Run a Paper Dry-Run in Simulation Mode to confirm 0 revert risk and healthy post-boost net margin.',
      'When LIVE_EXECUTION_ENABLED=true and signer wallet is connected, click Execute in Live Mode and wait for block confirmation.',
    ],
    copyPrompt: [
      'STEP 3 — PRE-TRADE SAFETY & EXECUTION (My Trades / Pre-Trade):',
      '1. Confirm deployed FlashArbitrageExecutor address for the target chain and verify bytecode.',
      '2. Ensure MEV Shield is active (Flashbots Protect / MEV Blocker on Ethereum, Sequencer Direct on L2).',
      '3. Set Max Slippage (25–50 bps), Min Profit Floor ($), and L2 Priority Boost (with Max Gas ceiling active).',
      '4. Execute in Simulation Mode first; verify dry-run status and pre-flight checks clear.',
      '5. Switch to Live Mode (requires LIVE_EXECUTION_ENABLED=true + connected non-watch wallet) and sign transaction.',
    ].join('\n'),
    nextStepId: 'withdraw',
    nextActionLabel: 'Next: Wallet & Final Withdrawal',
  },
  {
    id: 'withdraw',
    stepNumber: '04',
    shortTitle: 'Final Withdrawal',
    title: 'Verify Executor Profits & Sweep to Wallet',
    tabLabel: 'Wallet & Funds',
    summaryPrompt:
      'Disable "Preview with sample funds", click Refresh to load on-chain executor balances, then run "Review withdrawal" (or arm Auto-sweep rules) to execute sweepETH / sweepToken strictly to your allowlisted connected wallet.',
    checklist: [
      'Toggle off "Preview with sample funds" and verify your connected wallet + allowlisted withdrawal address.',
      'Select Ethereum, Arbitrum, or Base and click Refresh to inspect real on-chain Executor Profit (ETH / USDC).',
      'Use "Review withdrawal" to dry-run sweep calldata safely before signing a live sweep.',
      'Enable "Auto-sweep rules" or click "Queue sweep now" (sweepETH / sweepToken) once executor profit exceeds your gas-safe threshold.',
    ],
    copyPrompt: [
      'STEP 4 — FINAL WITHDRAWAL (Wallet & Funds):',
      '1. Confirm your target signer wallet is connected and matches the allowlisted recipient address.',
      '2. Toggle OFF "Preview with sample funds" and click Refresh to query live executor contract balances.',
      '3. Select the target chain (Ethereum / Arbitrum / Base) and asset (ETH or USDC).',
      '4. Click "Review withdrawal" to simulate sweepETH / sweepToken calldata cleanly.',
      '5. Click "Queue sweep now" (or arm Auto-sweep threshold) in Live Mode to withdraw profits to your wallet.',
    ].join('\n'),
    nextStepId: 'spot',
    nextActionLabel: 'Restart: Arbitrage Feed',
  },
] as const;

export const FULL_TRADE_LIFECYCLE_PROMPT: string = TRADE_WORKFLOW_PROMPTS.map(
  (step) => step.copyPrompt
).join('\n\n');

export function getTradeWorkflowPrompt(stepId: TradeWorkflowStepId): TradeWorkflowStepPrompt {
  return (
    TRADE_WORKFLOW_PROMPTS.find((step) => step.id === stepId) ?? TRADE_WORKFLOW_PROMPTS[0]
  );
}
