// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
}

interface IAaveV3Pool {
    function flashLoanSimple(
        address receiverAddress,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16 referralCode
    ) external;
}

interface IBalancerVault {
    function flashLoan(
        address recipient,
        address[] calldata tokens,
        uint256[] calldata amounts,
        bytes calldata userData
    ) external;
}

interface IUniswapV3Pool {
    function flash(
        address recipient,
        uint256 amount0,
        uint256 amount1,
        bytes calldata data
    ) external;
    function token0() external view returns (address);
    function token1() external view returns (address);
}

/**
 * @title FlashArbitrageExecutor
 * @notice Atomic multi-lender flash-loan arbitrage receiver supporting Aave V3,
 *         Balancer V2 Vault, and Uniswap V3 pools with active flash-context binding,
 *         USDT-safe ERC-20 helpers, isolated profit accounting, and minProfit guards.
 */
contract FlashArbitrageExecutor {
    error UnauthorizedOwner();
    error UnauthorizedCallback(address caller, address expected);
    error InvalidInitiator(address initiator);
    error InactiveFlashLoan();
    error ZeroAmount();
    error InvalidZeroAddress();
    error InvalidArbParams();
    error InvalidPoolAsset(address pool, address asset);
    error ReentrancyBlocked();
    error SafeTransferFailed(address token);
    error SafeApproveFailed(address token, address spender);
    error SafeEthTransferFailed(address to);
    error SwapLegFailed(uint8 legIndex, bytes reason);
    error InsufficientArbitrageProfit(uint256 finalBalance, uint256 requiredAmount);
    error InvalidBatchLength();

    enum LenderType {
        AaveV3,
        BalancerV2,
        UniswapV3
    }

    struct ArbParams {
        LenderType lender;
        address asset;
        address quoteAsset;
        address buyRouter;
        address sellRouter;
        bytes buyCalldata;
        bytes sellCalldata;
        uint256 minProfit;
        address expectedPool;
    }

    struct BatchArbCall {
        LenderType lender;
        address asset;
        uint256 amount;
        ArbParams params;
    }

    address public immutable owner;
    address public immutable aavePool;
    address public immutable balancerVault;

    uint256 private _locked = 1;
    bytes32 private _activeFlashHash;
    uint256 private _pendingBorrowedAmount;
    uint256 private _pendingBeforeBalance;
    bool private _pendingUniIsToken0;

    event ArbitrageExecuted(
        LenderType indexed lender,
        address indexed asset,
        uint256 borrowedAmount,
        uint256 feePaid,
        uint256 netProfit
    );
    event BatchArbitrageExecuted(uint256 indexed count, uint256[] profits);
    event TokensSwept(address indexed token, address indexed to, uint256 amount);
    event EthSwept(address indexed to, uint256 amount);

    modifier onlyOwner() {
        if (msg.sender != owner) revert UnauthorizedOwner();
        _;
    }

    modifier nonReentrant() {
        if (_locked != 1) revert ReentrancyBlocked();
        _locked = 2;
        _;
        _locked = 1;
    }

    constructor(address _aavePool, address _balancerVault) {
        if (_aavePool == address(0) && _balancerVault == address(0)) {
            revert InvalidZeroAddress();
        }
        owner = msg.sender;
        aavePool = _aavePool;
        balancerVault = _balancerVault;
    }

    function executeFlashArbitrage(
        LenderType lender,
        address asset,
        uint256 amount,
        ArbParams calldata params
    ) external onlyOwner nonReentrant returns (uint256 netProfit) {
        netProfit = _executeSingleFlashArbitrage(lender, asset, amount, params);
    }

    function executeBatchFlashArbitrage(
        BatchArbCall[] calldata calls
    ) external onlyOwner nonReentrant returns (uint256[] memory profits) {
        uint256 len = calls.length;
        if (len == 0 || len > 10) revert InvalidBatchLength();
        profits = new uint256[](len);
        for (uint256 i = 0; i < len; i++) {
            BatchArbCall calldata callItem = calls[i];
            profits[i] = _executeSingleFlashArbitrage(
                callItem.lender,
                callItem.asset,
                callItem.amount,
                callItem.params
            );
        }
        emit BatchArbitrageExecuted(len, profits);
    }

    function _executeSingleFlashArbitrage(
        LenderType lender,
        address asset,
        uint256 amount,
        ArbParams calldata params
    ) internal returns (uint256 netProfit) {
        if (amount == 0) revert ZeroAmount();
        if (
            asset == address(0) ||
            params.quoteAsset == address(0) ||
            params.buyRouter == address(0) ||
            params.sellRouter == address(0)
        ) {
            revert InvalidZeroAddress();
        }
        if (
            lender != params.lender ||
            asset != params.asset ||
            asset == params.quoteAsset ||
            params.buyRouter == address(this) ||
            params.sellRouter == address(this)
        ) {
            revert InvalidArbParams();
        }

        uint256 beforeBal = IERC20Minimal(asset).balanceOf(address(this));
        bytes memory encoded = abi.encode(params);

        _pendingBeforeBalance = beforeBal;
        _pendingBorrowedAmount = amount;
        _activeFlashHash = keccak256(abi.encode(lender, asset, amount, params));

        if (lender == LenderType.AaveV3) {
            if (aavePool == address(0)) revert InvalidZeroAddress();
            IAaveV3Pool(aavePool).flashLoanSimple(address(this), asset, amount, encoded, 0);
        } else if (lender == LenderType.BalancerV2) {
            if (balancerVault == address(0)) revert InvalidZeroAddress();
            address[] memory tokens = new address[](1);
            uint256[] memory amounts = new uint256[](1);
            tokens[0] = asset;
            amounts[0] = amount;
            IBalancerVault(balancerVault).flashLoan(address(this), tokens, amounts, encoded);
        } else {
            if (params.expectedPool == address(0)) revert InvalidZeroAddress();
            IUniswapV3Pool pool = IUniswapV3Pool(params.expectedPool);
            bool isToken0 = pool.token0() == asset;
            bool isToken1 = pool.token1() == asset;
            if (!isToken0 && !isToken1) revert InvalidPoolAsset(params.expectedPool, asset);
            _pendingUniIsToken0 = isToken0;
            uint256 amount0 = isToken0 ? amount : 0;
            uint256 amount1 = isToken1 ? amount : 0;
            pool.flash(address(this), amount0, amount1, encoded);
        }

        _activeFlashHash = bytes32(0);
        _pendingBorrowedAmount = 0;
        _pendingBeforeBalance = 0;
        _pendingUniIsToken0 = false;

        uint256 afterBal = IERC20Minimal(asset).balanceOf(address(this));
        if (afterBal < beforeBal + params.minProfit) {
            revert InsufficientArbitrageProfit(afterBal, beforeBal + params.minProfit);
        }
        netProfit = afterBal - beforeBal;
    }

    /// @notice Aave V3 flashLoanSimple callback
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external returns (bool) {
        if (msg.sender != aavePool) revert UnauthorizedCallback(msg.sender, aavePool);
        if (initiator != address(this)) revert InvalidInitiator(initiator);

        ArbParams memory p = abi.decode(params, (ArbParams));
        bytes32 expectedHash = keccak256(abi.encode(LenderType.AaveV3, asset, amount, p));
        if (_activeFlashHash == bytes32(0) || _activeFlashHash != expectedHash) {
            revert InactiveFlashLoan();
        }
        _activeFlashHash = bytes32(0);

        uint256 repayAmount = amount + premium;
        uint256 tradeProfit = _runSwapsAndVerify(p, amount, repayAmount);

        _safeApprove(asset, aavePool, repayAmount);
        emit ArbitrageExecuted(LenderType.AaveV3, asset, amount, premium, tradeProfit);
        return true;
    }

    /// @notice Balancer V2 Vault flashLoan callback
    function receiveFlashLoan(
        address[] calldata tokens,
        uint256[] calldata amounts,
        uint256[] calldata feeAmounts,
        bytes calldata userData
    ) external {
        if (msg.sender != balancerVault) revert UnauthorizedCallback(msg.sender, balancerVault);
        if (tokens.length != 1 || amounts.length != 1 || feeAmounts.length != 1) {
            revert InvalidArbParams();
        }

        ArbParams memory p = abi.decode(userData, (ArbParams));
        bytes32 expectedHash = keccak256(abi.encode(LenderType.BalancerV2, tokens[0], amounts[0], p));
        if (_activeFlashHash == bytes32(0) || _activeFlashHash != expectedHash) {
            revert InactiveFlashLoan();
        }
        _activeFlashHash = bytes32(0);

        uint256 repayAmount = amounts[0] + feeAmounts[0];
        uint256 tradeProfit = _runSwapsAndVerify(p, amounts[0], repayAmount);

        _safeTransfer(tokens[0], balancerVault, repayAmount);
        emit ArbitrageExecuted(LenderType.BalancerV2, tokens[0], amounts[0], feeAmounts[0], tradeProfit);
    }

    /// @notice Uniswap V3 pool flash callback
    function uniswapV3FlashCallback(
        uint256 fee0,
        uint256 fee1,
        bytes calldata data
    ) external {
        ArbParams memory p = abi.decode(data, (ArbParams));
        if (msg.sender != p.expectedPool) revert UnauthorizedCallback(msg.sender, p.expectedPool);

        uint256 borrowedAmount = _pendingBorrowedAmount;
        bytes32 expectedHash = keccak256(abi.encode(LenderType.UniswapV3, p.asset, borrowedAmount, p));
        if (_activeFlashHash == bytes32(0) || _activeFlashHash != expectedHash) {
            revert InactiveFlashLoan();
        }
        _activeFlashHash = bytes32(0);

        uint256 feePaid = _pendingUniIsToken0 ? fee0 : fee1;
        uint256 repayAmount = borrowedAmount + feePaid;
        uint256 tradeProfit = _runSwapsAndVerify(p, borrowedAmount, repayAmount);

        _safeTransfer(p.asset, p.expectedPool, repayAmount);
        emit ArbitrageExecuted(LenderType.UniswapV3, p.asset, borrowedAmount, feePaid, tradeProfit);
    }

    function _runSwapsAndVerify(
        ArbParams memory p,
        uint256 borrowedAmount,
        uint256 repayRequired
    ) internal returns (uint256 tradeProfit) {
        uint256 quoteBefore = IERC20Minimal(p.quoteAsset).balanceOf(address(this));

        _safeApprove(p.asset, p.buyRouter, borrowedAmount);
        (bool okBuy, bytes memory buyRet) = p.buyRouter.call(p.buyCalldata);
        if (!okBuy) revert SwapLegFailed(0, buyRet);
        _safeClearAllowance(p.asset, p.buyRouter);

        uint256 quoteAfter = IERC20Minimal(p.quoteAsset).balanceOf(address(this));
        uint256 quoteReceived = quoteAfter > quoteBefore ? quoteAfter - quoteBefore : 0;

        bytes memory sellCalldata = _patchSwapAmountIn(p.sellCalldata, quoteReceived);
        _safeApprove(p.quoteAsset, p.sellRouter, quoteReceived);
        (bool okSell, bytes memory sellRet) = p.sellRouter.call(sellCalldata);
        if (!okSell) revert SwapLegFailed(1, sellRet);
        _safeClearAllowance(p.quoteAsset, p.sellRouter);

        uint256 endingBal = IERC20Minimal(p.asset).balanceOf(address(this));
        uint256 requiredBal = _pendingBeforeBalance + repayRequired + p.minProfit;
        if (endingBal < requiredBal) {
            revert InsufficientArbitrageProfit(endingBal, requiredBal);
        }
        tradeProfit = endingBal - _pendingBeforeBalance - repayRequired;
    }

    /**
     * @dev Rewrites `amountIn` in canonical DEX router calldata to match actual leg-1 output
     *      so slight positive/negative leg-1 slippage neither strands tokens nor under-delivers.
     *      Custom aggregator calldata selectors are passed through unmodified.
     */
    function _patchSwapAmountIn(bytes memory data, uint256 amountIn)
        internal
        pure
        returns (bytes memory patched)
    {
        patched = data;
        if (patched.length < 4 || amountIn == 0) return patched;

        uint32 rawSel =
            (uint32(uint8(patched[0])) << 24) |
            (uint32(uint8(patched[1])) << 16) |
            (uint32(uint8(patched[2])) << 8) |
            uint32(uint8(patched[3]));
        bytes4 sel = bytes4(rawSel);

        if (sel == 0x04e45aaf || sel == 0xbc651188) {
            // SwapRouter02 exactInputSingle & Algebra exactInputSingle: amountIn at byte offset 132
            if (patched.length >= 228) {
                assembly {
                    mstore(add(patched, 164), amountIn)
                }
            }
        } else if (sel == 0x414bf389) {
            // SwapRouter V1 exactInputSingle: amountIn at byte offset 164
            if (patched.length >= 260) {
                assembly {
                    mstore(add(patched, 196), amountIn)
                }
            }
        } else if (sel == 0x38ed1739 || sel == 0xcac88ea9) {
            // Uniswap V2 & Solidly swapExactTokensForTokens: amountIn at byte offset 4
            if (patched.length >= 164) {
                assembly {
                    mstore(add(patched, 36), amountIn)
                }
            }
        } else if (sel == 0x52bbbe29) {
            // Balancer V2 Vault.swap: SingleSwap.amount at byte offset 356 (when SingleSwap offset == 0xe0)
            if (patched.length >= 420) {
                assembly {
                    mstore(add(patched, 388), amountIn)
                }
            }
        } else if (sel == 0xc872a3c5) {
            // CurveRouterNG.exchange: _amount at byte offset 1156
            if (patched.length >= 1412) {
                assembly {
                    mstore(add(patched, 1188), amountIn)
                }
            }
        }
    }

    function _safeTransfer(address token, address to, uint256 value) internal {
        (bool success, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transfer.selector, to, value)
        );
        if (!success || (data.length != 0 && !abi.decode(data, (bool)))) {
            revert SafeTransferFailed(token);
        }
    }

    function _safeApprove(address token, address spender, uint256 value) internal {
        if (value == 0) {
            _safeClearAllowance(token, spender);
            return;
        }
        (bool success, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, value)
        );
        if (!success || (data.length != 0 && !abi.decode(data, (bool)))) {
            (bool resetOk, bytes memory resetData) = token.call(
                abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, 0)
            );
            if (!resetOk || (resetData.length != 0 && !abi.decode(resetData, (bool)))) {
                revert SafeApproveFailed(token, spender);
            }
            (bool retryOk, bytes memory retryData) = token.call(
                abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, value)
            );
            if (!retryOk || (retryData.length != 0 && !abi.decode(retryData, (bool)))) {
                revert SafeApproveFailed(token, spender);
            }
        }
    }

    function _safeClearAllowance(address token, address spender) internal {
        (bool success, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, 0)
        );
        if (!success || (data.length != 0 && !abi.decode(data, (bool)))) {
            revert SafeApproveFailed(token, spender);
        }
    }

    function sweepToken(address token, address to) external onlyOwner {
        if (token == address(0) || to == address(0)) revert InvalidZeroAddress();
        uint256 bal = IERC20Minimal(token).balanceOf(address(this));
        if (bal > 0) {
            _safeTransfer(token, to, bal);
            emit TokensSwept(token, to, bal);
        }
    }

    function sweepETH(address payable to) external onlyOwner {
        if (to == address(0)) revert InvalidZeroAddress();
        uint256 bal = address(this).balance;
        if (bal > 0) {
            (bool ok, ) = to.call{value: bal}("");
            if (!ok) revert SafeEthTransferFailed(to);
            emit EthSwept(to, bal);
        }
    }
}
