// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

struct BalancerSingleSwap {
    bytes32 poolId;
    uint8 kind;
    address assetIn;
    address assetOut;
    uint256 amount;
    bytes userData;
}

struct BalancerFunds {
    address sender;
    bool fromInternalBalance;
    address recipient;
    bool toInternalBalance;
}

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
}

interface IWETHMinimal {
    function withdraw(uint256 amount) external;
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
    function swap(
        BalancerSingleSwap calldata singleSwap,
        BalancerFunds calldata funds,
        uint256 limit,
        uint256 deadline
    ) external payable returns (uint256 amountCalculated);
}

interface IUniswapV2Pair {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function getReserves()
        external
        view
        returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
    function swap(
        uint256 amount0Out,
        uint256 amount1Out,
        address to,
        bytes calldata data
    ) external;
}

interface IUniswapV3DirectPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
}

interface IAerodromePool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function getAmountOut(uint256 amountIn, address tokenIn) external view returns (uint256 amountOut);
    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external;
}

interface ICurvePool {
    function coins(int128 index) external view returns (address);
    function exchange(int128 i, int128 j, uint256 dx, uint256 minDy) external returns (uint256);
}

interface IAlgebraPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 limitSqrtPrice,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
}

/**
 * @title FlashArbitrageExecutor
 * @notice Atomic multi-lender arbitrage receiver supporting Uniswap V2/V3 flash swaps,
 *         with Aave V3 and Balancer V2 Vault fallback borrowing,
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
    error InvalidHopLength();
    error InvalidHopCount(uint256 hopCount);
    error UnauthorizedSwapCallback(address caller, address expected);
    error InvalidSwapDelta();
    error NativeBuilderTipUnavailable(address asset);
    error BuilderTipPaymentFailed(address coinbase, uint256 amount);
    error CurveExchangeFailed(address pool, bytes reason);

    enum LenderType {
        AaveV3,
        BalancerV2,
        UniswapV3,
        UniswapV2
    }

    enum DexType {
        UniswapV2,
        UniswapV3,
        Balancer,
        Aerodrome,
        Curve,
        CamelotV3
    }

    struct Hop {
        address pool;
        DexType dexType;
        bool zeroForOne;
        address tokenIn;
        address tokenOut;
        bytes32 poolId;
        uint8 curveI;
        uint8 curveJ;
    }

    struct PackedRoute {
        address asset;
        uint8 flags;
        uint256 minProfit;
        uint16 builderTipBps;
        Hop[] hops;
    }

    struct BatchArbCall {
        LenderType lender;
        address asset;
        uint256 amount;
        bytes route;
    }

    address public immutable owner;
    address public immutable aavePool;
    address public immutable balancerVault;

    uint256 private constant REENTRANCY_SLOT = 0;
    uint256 private constant ACTIVE_FLASH_HASH_SLOT = 1;
    uint256 private constant PENDING_BORROWED_AMOUNT_SLOT = 2;
    uint256 private constant PENDING_BEFORE_BALANCE_SLOT = 3;
    uint256 private constant ACTIVE_HOP_POOL_SLOT = 5;
    uint256 private constant ACTIVE_V3_FLASH_SWAP_SLOT = 6;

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
        uint256 lock;
        assembly {
            lock := tload(REENTRANCY_SLOT)
        }
        if (lock == 2) revert ReentrancyBlocked();
        assembly {
            tstore(REENTRANCY_SLOT, 2)
        }
        _;
        assembly {
            tstore(REENTRANCY_SLOT, 0)
        }
    }

    constructor(address _aavePool, address _balancerVault) {
        owner = msg.sender;
        aavePool = _aavePool;
        balancerVault = _balancerVault;
    }

    receive() external payable {}

    function executeFlashArbitrage(
        LenderType lender,
        address asset,
        uint256 amount,
        bytes calldata packedRoute
    ) external onlyOwner nonReentrant returns (uint256 netProfit) {
        netProfit = _executeSingleFlashArbitrage(lender, asset, amount, packedRoute);
    }

    function executeBatchFlashArbitrage(
        BatchArbCall[] calldata calls
    ) external onlyOwner nonReentrant returns (uint256[] memory profits) {
        uint256 len = calls.length;
        if (len == 0 || len > 10) revert InvalidBatchLength();
        profits = new uint256[](len);
        for (uint256 i = 0; i < len;) {
            BatchArbCall calldata callItem = calls[i];
            profits[i] = _executeSingleFlashArbitrage(
                callItem.lender,
                callItem.asset,
                callItem.amount,
                callItem.route
            );
            unchecked {
                ++i;
            }
        }
        emit BatchArbitrageExecuted(len, profits);
    }

    function _decodePackedRoute(bytes calldata packedRoute) internal view returns (PackedRoute memory route) {
        // Header: flags[1] | minProfit[32] | builderTipBps[2] | hopCount[1].
        // Balancer appends poolId[32] | tokenIn[20] | tokenOut[20].
        // Curve appends i[1] | j[1] | tokenIn[20] after the common 22-byte prefix.
        uint256 packedLength = packedRoute.length;
        if (packedLength < 36) revert InvalidArbParams();

        uint256 flags;
        uint256 minProfit;
        uint256 builderTipBps;
        uint256 hopCount;
        assembly {
            let start := packedRoute.offset
            flags := byte(0, calldataload(start))
            minProfit := calldataload(add(start, 1))
            builderTipBps := shr(240, calldataload(add(start, 33)))
            hopCount := byte(0, calldataload(add(start, 35)))
        }
        if (hopCount == 0 || hopCount > 8) revert InvalidHopCount(hopCount);
        if (flags != 0 || builderTipBps > 10_000) {
            revert InvalidArbParams();
        }

        route.flags = uint8(flags);
        route.minProfit = minProfit;
        route.builderTipBps = uint16(builderTipBps);
        route.hops = new Hop[](hopCount);

        uint256 cursor = 36;
        for (uint256 i = 0; i < hopCount;) {
            if (cursor + 22 > packedLength) revert InvalidArbParams();
            uint8 dexType;
            uint8 direction;
            address poolAddress;
            assembly {
                let start := add(packedRoute.offset, cursor)
                let header := calldataload(start)
                dexType := byte(0, header)
                direction := byte(1, header)
                poolAddress := shr(96, calldataload(add(start, 2)))
            }
            if (dexType > uint8(DexType.CamelotV3) || direction > 1 || poolAddress == address(0)) {
                revert InvalidArbParams();
            }

            Hop memory hop;
            hop.pool = poolAddress;
            hop.dexType = DexType(dexType);
            hop.zeroForOne = direction == 1;
            if (hop.dexType == DexType.Balancer) {
                if (cursor + 94 > packedLength || balancerVault == address(0)) {
                    revert InvalidArbParams();
                }
                address tokenIn;
                address tokenOut;
                bytes32 poolId;
                assembly {
                    let start := add(packedRoute.offset, cursor)
                    poolId := calldataload(add(start, 22))
                    tokenIn := shr(96, calldataload(add(start, 54)))
                    tokenOut := shr(96, calldataload(add(start, 74)))
                }
                if (
                    poolId == bytes32(0) ||
                    address(uint160(uint256(poolId >> 96))) != poolAddress ||
                    tokenIn == address(0) ||
                    tokenOut == address(0) ||
                    tokenIn == tokenOut
                ) {
                    revert InvalidArbParams();
                }
                hop.poolId = poolId;
                hop.tokenIn = tokenIn;
                hop.tokenOut = tokenOut;
                cursor += 94;
            } else if (hop.dexType == DexType.Curve) {
                if (cursor + 44 > packedLength) revert InvalidArbParams();
                uint8 curveI;
                uint8 curveJ;
                address tokenIn;
                assembly {
                    let start := add(packedRoute.offset, cursor)
                    let metadata := calldataload(add(start, 22))
                    curveI := byte(0, metadata)
                    curveJ := byte(1, metadata)
                    tokenIn := shr(96, calldataload(add(start, 24)))
                }
                if (curveI == curveJ || tokenIn == address(0)) revert InvalidArbParams();
                address curveTokenIn = _curveCoin(poolAddress, curveI);
                address curveTokenOut = _curveCoin(poolAddress, curveJ);
                if (curveTokenIn != tokenIn || curveTokenOut == address(0) || curveTokenOut == tokenIn) {
                    revert InvalidPoolAsset(poolAddress, tokenIn);
                }
                hop.tokenIn = tokenIn;
                hop.tokenOut = curveTokenOut;
                hop.curveI = curveI;
                hop.curveJ = curveJ;
                cursor += 44;
            } else {
                address token0;
                address token1;
                if (hop.dexType == DexType.UniswapV2) {
                    token0 = IUniswapV2Pair(poolAddress).token0();
                    token1 = IUniswapV2Pair(poolAddress).token1();
                } else if (hop.dexType == DexType.Aerodrome) {
                    token0 = IAerodromePool(poolAddress).token0();
                    token1 = IAerodromePool(poolAddress).token1();
                } else if (hop.dexType == DexType.CamelotV3) {
                    token0 = IAlgebraPool(poolAddress).token0();
                    token1 = IAlgebraPool(poolAddress).token1();
                } else {
                    token0 = IUniswapV3DirectPool(poolAddress).token0();
                    token1 = IUniswapV3DirectPool(poolAddress).token1();
                }
                if (token0 == address(0) || token1 == address(0) || token0 == token1) {
                    revert InvalidPoolAsset(poolAddress, address(0));
                }
                hop.tokenIn = hop.zeroForOne ? token0 : token1;
                hop.tokenOut = hop.zeroForOne ? token1 : token0;
                cursor += 22;
            }
            route.hops[i] = hop;
            unchecked {
                ++i;
            }
        }
        if (cursor != packedLength) revert InvalidArbParams();
    }

    function _executeSingleFlashArbitrage(
        LenderType lender,
        address asset,
        uint256 amount,
        bytes calldata packedRoute
    ) internal returns (uint256 netProfit) {
        if (amount == 0) revert ZeroAmount();
        if (asset == address(0)) revert InvalidZeroAddress();

        PackedRoute memory params = _decodePackedRoute(packedRoute);
        params.asset = asset;
        uint256 hopCount = params.hops.length;

        IERC20Minimal borrowToken = IERC20Minimal(asset);
        uint256 beforeBal = borrowToken.balanceOf(address(this));

        if (
            hopCount > 0 &&
            (params.hops[0].dexType == DexType.UniswapV2 ||
                params.hops[0].dexType == DexType.UniswapV3)
        ) {
            Hop memory firstHop = params.hops[0];
            if (
                hopCount < 2 ||
                firstHop.pool == address(0) ||
                firstHop.tokenIn != asset ||
                params.hops[1].tokenIn != firstHop.tokenOut
            ) {
                revert InvalidArbParams();
            }

            LenderType flashSwapLender =
                firstHop.dexType == DexType.UniswapV2 ? LenderType.UniswapV2 : LenderType.UniswapV3;
            bytes32 flashSwapHash = keccak256(
                abi.encode(flashSwapLender, asset, amount, keccak256(packedRoute))
            );
            assembly {
                tstore(PENDING_BEFORE_BALANCE_SLOT, beforeBal)
                tstore(PENDING_BORROWED_AMOUNT_SLOT, amount)
                tstore(ACTIVE_FLASH_HASH_SLOT, flashSwapHash)
            }

            if (firstHop.dexType == DexType.UniswapV2) {
                address firstHopPool = firstHop.pool;
                assembly {
                    tstore(ACTIVE_HOP_POOL_SLOT, firstHopPool)
                }
                IUniswapV2Pair pair = IUniswapV2Pair(firstHop.pool);
                address token0 = pair.token0();
                address token1 = pair.token1();
                if (
                    (firstHop.zeroForOne && (firstHop.tokenIn != token0 || firstHop.tokenOut != token1)) ||
                    (!firstHop.zeroForOne && (firstHop.tokenIn != token1 || firstHop.tokenOut != token0))
                ) {
                    revert InvalidPoolAsset(firstHop.pool, asset);
                }

                if (firstHop.zeroForOne) {
                    pair.swap(0, amount, address(this), packedRoute);
                } else {
                    pair.swap(amount, 0, address(this), packedRoute);
                }
            } else {
                IUniswapV3DirectPool pool = IUniswapV3DirectPool(firstHop.pool);
                address token0 = pool.token0();
                address token1 = pool.token1();
                if (
                    (firstHop.zeroForOne && (firstHop.tokenIn != token0 || firstHop.tokenOut != token1)) ||
                    (!firstHop.zeroForOne && (firstHop.tokenIn != token1 || firstHop.tokenOut != token0))
                ) {
                    revert InvalidPoolAsset(firstHop.pool, asset);
                }
                if (amount > uint256(type(int256).max)) revert InvalidArbParams();
                address firstHopPool = firstHop.pool;
                assembly {
                    tstore(ACTIVE_HOP_POOL_SLOT, firstHopPool)
                    tstore(ACTIVE_V3_FLASH_SWAP_SLOT, 1)
                }
                pool.swap(
                    address(this),
                    firstHop.zeroForOne,
                    -int256(amount),
                    firstHop.zeroForOne
                        ? 4295128740
                        : 1461446703485210103287273052203988822378723970341,
                    packedRoute
                );
            }

            _clearTransientFlashContext();
            uint256 afterFlashSwapBalance = borrowToken.balanceOf(address(this));
            if (afterFlashSwapBalance < beforeBal + params.minProfit) {
                revert InsufficientArbitrageProfit(afterFlashSwapBalance, beforeBal + params.minProfit);
            }
            return afterFlashSwapBalance - beforeBal;
        }

        if (beforeBal >= amount) {
            bytes32 prefundedExecutionHash = keccak256(
                abi.encode(lender, asset, amount, keccak256(packedRoute))
            );
            assembly {
                tstore(PENDING_BEFORE_BALANCE_SLOT, beforeBal)
                tstore(PENDING_BORROWED_AMOUNT_SLOT, amount)
                tstore(ACTIVE_FLASH_HASH_SLOT, prefundedExecutionHash)
            }

            uint256 tradeProfit = _runSwapsAndVerify(params, amount, 0, beforeBal);
            uint256 afterBal = borrowToken.balanceOf(address(this));
            uint256 minProfit = params.minProfit;
            if (afterBal < beforeBal + minProfit) {
                revert InsufficientArbitrageProfit(afterBal, beforeBal + minProfit);
            }

            _clearTransientFlashContext();
            netProfit = afterBal - beforeBal;
            emit ArbitrageExecuted(lender, asset, amount, 0, tradeProfit);
            return netProfit;
        }

        bytes32 activeFlashHash = keccak256(
            abi.encode(lender, asset, amount, keccak256(packedRoute))
        );
        assembly {
            tstore(PENDING_BEFORE_BALANCE_SLOT, beforeBal)
            tstore(PENDING_BORROWED_AMOUNT_SLOT, amount)
            tstore(ACTIVE_FLASH_HASH_SLOT, activeFlashHash)
        }

        if (lender == LenderType.AaveV3) {
            if (aavePool == address(0)) revert InvalidZeroAddress();
            IAaveV3Pool(aavePool).flashLoanSimple(address(this), asset, amount, packedRoute, 0);
        } else if (lender == LenderType.BalancerV2) {
            if (balancerVault == address(0)) revert InvalidZeroAddress();
            address[] memory tokens = new address[](1);
            uint256[] memory amounts = new uint256[](1);
            tokens[0] = asset;
            amounts[0] = amount;
            IBalancerVault(balancerVault).flashLoan(
                address(this),
                tokens,
                amounts,
                abi.encodePacked(address(this), packedRoute)
            );
        } else {
            revert InvalidArbParams();
        }

        _clearTransientFlashContext();

        uint256 afterBal = borrowToken.balanceOf(address(this));
        uint256 minProfit = params.minProfit;
        if (afterBal < beforeBal + minProfit) {
            revert InsufficientArbitrageProfit(afterBal, beforeBal + minProfit);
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

        bytes32 activeHash;
        uint256 beforeBalance;
        assembly {
            activeHash := tload(ACTIVE_FLASH_HASH_SLOT)
            beforeBalance := tload(PENDING_BEFORE_BALANCE_SLOT)
        }
        if (activeHash == bytes32(0)) revert InactiveFlashLoan();
        PackedRoute memory p = _decodePackedRoute(params);
        p.asset = asset;
        bytes32 expectedHash = keccak256(
            abi.encode(LenderType.AaveV3, asset, amount, keccak256(params))
        );
        if (activeHash != expectedHash) revert InactiveFlashLoan();
        uint256 repayAmount = amount + premium;
        uint256 tradeProfit = _runSwapsAndVerify(p, amount, repayAmount, beforeBalance);

        _clearTransientFlashContext();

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
        bytes32 activeHash;
        uint256 beforeBalance;
        assembly {
            activeHash := tload(ACTIVE_FLASH_HASH_SLOT)
            beforeBalance := tload(PENDING_BEFORE_BALANCE_SLOT)
        }
        if (activeHash == bytes32(0)) revert InactiveFlashLoan();
        if (tokens.length != 1 || amounts.length != 1 || feeAmounts.length != 1) {
            revert InvalidArbParams();
        }

        if (userData.length < 20) revert InvalidArbParams();
        address initiator;
        assembly {
            initiator := shr(96, calldataload(userData.offset))
        }
        if (initiator != address(this)) revert InvalidInitiator(initiator);
        bytes calldata packedRoute = userData[20:];
        PackedRoute memory p = _decodePackedRoute(packedRoute);
        p.asset = tokens[0];
        bytes32 expectedHash = keccak256(
            abi.encode(LenderType.BalancerV2, tokens[0], amounts[0], keccak256(packedRoute))
        );
        if (activeHash != expectedHash) revert InactiveFlashLoan();

        uint256 repayAmount = amounts[0] + feeAmounts[0];
        uint256 tradeProfit = _runSwapsAndVerify(p, amounts[0], repayAmount, beforeBalance);

        _clearTransientFlashContext();
        _safeTransfer(tokens[0], balancerVault, repayAmount);
        emit ArbitrageExecuted(LenderType.BalancerV2, tokens[0], amounts[0], feeAmounts[0], tradeProfit);
    }

    /// @notice Uniswap V2 flash-swap callback
    function uniswapV2Call(
        address sender,
        uint256 amount0,
        uint256 amount1,
        bytes calldata data
    ) external {
        address activePool;
        bytes32 activeHash;
        assembly {
            activePool := tload(ACTIVE_HOP_POOL_SLOT)
            activeHash := tload(ACTIVE_FLASH_HASH_SLOT)
        }
        if (msg.sender != activePool) revert UnauthorizedCallback(msg.sender, activePool);
        if (activeHash == bytes32(0)) revert InactiveFlashLoan();

        PackedRoute memory p = _decodePackedRoute(data);
        if (p.hops.length < 2) revert InvalidHopLength();
        Hop memory firstHop = p.hops[0];
        if (firstHop.pool != activePool) revert InactiveFlashLoan();
        if (sender != address(this)) revert InvalidInitiator(sender);
        p.asset = firstHop.tokenIn;

        uint256 borrowedAmount = firstHop.zeroForOne ? amount1 : amount0;
        if (
            (firstHop.zeroForOne && (amount0 != 0 || amount1 == 0)) ||
            (!firstHop.zeroForOne && (amount1 != 0 || amount0 == 0))
        ) {
            revert InvalidSwapDelta();
        }

        uint256 beforeBalance;
        uint256 expectedBorrowedAmount;
        assembly {
            beforeBalance := tload(PENDING_BEFORE_BALANCE_SLOT)
            expectedBorrowedAmount := tload(PENDING_BORROWED_AMOUNT_SLOT)
        }
        bytes32 expectedHash = keccak256(
            abi.encode(LenderType.UniswapV2, p.asset, borrowedAmount, keccak256(data))
        );
        if (
            activeHash == bytes32(0) ||
            activeHash != expectedHash ||
            borrowedAmount != expectedBorrowedAmount
        ) {
            revert InactiveFlashLoan();
        }

        IUniswapV2Pair pair = IUniswapV2Pair(msg.sender);
        (uint112 reserve0, uint112 reserve1, ) = pair.getReserves();
        uint256 reserveIn = firstHop.zeroForOne ? reserve0 : reserve1;
        uint256 reserveOut = firstHop.zeroForOne ? reserve1 : reserve0;
        if (reserveIn == 0 || borrowedAmount >= reserveOut) revert InvalidSwapDelta();
        uint256 repaymentNumerator = reserveIn * borrowedAmount * 1000;
        uint256 repaymentDenominator = (reserveOut - borrowedAmount) * 997;
        uint256 repayAmount = repaymentNumerator / repaymentDenominator;
        if (repaymentNumerator % repaymentDenominator != 0) ++repayAmount;
        uint256 tradeProfit = _runFlashSwapRoute(p, borrowedAmount, repayAmount, beforeBalance);

        _safeTransfer(firstHop.tokenIn, msg.sender, repayAmount);
        emit ArbitrageExecuted(LenderType.UniswapV2, firstHop.tokenOut, borrowedAmount, 0, tradeProfit);
    }

    function _runSwapsAndVerify(
        PackedRoute memory p,
        uint256 borrowedAmount,
        uint256 repayRequired,
        uint256 beforeBalance
    ) internal returns (uint256 tradeProfit) {
        address asset = p.asset;
        uint256 hopCount = p.hops.length;
        if (hopCount == 0) revert InvalidHopLength();

        address outputToken = _executeHops(p, 0, asset, borrowedAmount);
        if (outputToken != asset) revert InvalidArbParams();

        tradeProfit = _settleProfit(p, repayRequired, beforeBalance);
    }

    function _runFlashSwapRoute(
        PackedRoute memory p,
        uint256 borrowedAmount,
        uint256 repayRequired,
        uint256 beforeBalance
    ) internal returns (uint256 tradeProfit) {
        Hop memory firstHop = p.hops[0];
        if (firstHop.tokenIn != p.asset) revert InvalidArbParams();

        address outputToken = _executeHops(p, 1, firstHop.tokenOut, borrowedAmount);
        if (outputToken != p.asset) revert InvalidArbParams();

        tradeProfit = _settleProfit(p, repayRequired, beforeBalance);
    }

    function _settleProfit(
        PackedRoute memory p,
        uint256 repayRequired,
        uint256 beforeBalance
    ) internal returns (uint256 tradeProfit) {
        uint256 endingBal = IERC20Minimal(p.asset).balanceOf(address(this));
        uint256 requiredBal = beforeBalance + repayRequired + p.minProfit;
        if (endingBal < requiredBal) {
            revert InsufficientArbitrageProfit(endingBal, requiredBal);
        }
        tradeProfit = endingBal - beforeBalance - repayRequired;
        uint256 tipBase = tradeProfit - p.minProfit;
        uint256 tipAmount =
            (tipBase / 10_000) * p.builderTipBps +
            ((tipBase % 10_000) * p.builderTipBps) / 10_000;
        if (tipAmount > 0) {
            if (block.coinbase == address(0) || block.coinbase == address(this)) {
                revert InvalidZeroAddress();
            }
            uint256 ethBalanceBefore = address(this).balance;
            (bool unwrapSuccess, ) = p.asset.call(
                abi.encodeWithSelector(IWETHMinimal.withdraw.selector, tipAmount)
            );
            if (!unwrapSuccess || address(this).balance != ethBalanceBefore + tipAmount) {
                revert NativeBuilderTipUnavailable(p.asset);
            }
            (bool paid, ) = payable(block.coinbase).call{value: tipAmount}("");
            if (!paid) revert BuilderTipPaymentFailed(block.coinbase, tipAmount);

            uint256 remainingBalance = IERC20Minimal(p.asset).balanceOf(address(this));
            uint256 remainingRequired = beforeBalance + repayRequired + p.minProfit;
            if (remainingBalance < remainingRequired) {
                revert InsufficientArbitrageProfit(remainingBalance, remainingRequired);
            }
            tradeProfit -= tipAmount;
        }
    }

    function _executeHops(
        PackedRoute memory p,
        uint256 startIndex,
        address inputToken,
        uint256 amountIn
    ) internal returns (address outputToken) {
        uint256 hopCount = p.hops.length;
        if (startIndex >= hopCount) revert InvalidHopLength();
        for (uint256 i = startIndex; i < hopCount;) {
            Hop memory hop = p.hops[i];
            if (hop.pool == address(0) || hop.tokenIn == address(0) || hop.tokenOut == address(0)) {
                revert InvalidZeroAddress();
            }
            if (inputToken != hop.tokenIn) revert InvalidArbParams();

            address recipient = address(this);

            if (hop.dexType == DexType.UniswapV2) {
                amountIn = _executeV2Hop(hop, inputToken, amountIn, recipient);
            } else if (hop.dexType == DexType.UniswapV3) {
                amountIn = _executeV3Hop(hop, inputToken, amountIn, recipient);
            } else if (hop.dexType == DexType.Balancer) {
                amountIn = _executeBalancerHop(hop, amountIn, recipient);
            } else if (hop.dexType == DexType.Aerodrome) {
                amountIn = _executeAerodromeHop(hop, inputToken, amountIn, recipient);
            } else if (hop.dexType == DexType.Curve) {
                amountIn = _executeCurveHop(hop, amountIn, recipient);
            } else if (hop.dexType == DexType.CamelotV3) {
                amountIn = _executeCamelotV3Hop(hop, inputToken, amountIn, recipient);
            } else {
                revert InvalidArbParams();
            }

            inputToken = hop.tokenOut;
            unchecked {
                ++i;
            }
        }
        return inputToken;
    }


    function _safeTransfer(address token, address to, uint256 value) internal {
        (bool success, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transfer.selector, to, value)
        );
        if (!success || (data.length != 0 && !_decodeBool(data))) {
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
        if (!success || (data.length != 0 && !_decodeBool(data))) {
            (bool resetOk, bytes memory resetData) = token.call(
                abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, 0)
            );
            if (!resetOk || (resetData.length != 0 && !_decodeBool(resetData))) {
                revert SafeApproveFailed(token, spender);
            }
            (bool retryOk, bytes memory retryData) = token.call(
                abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, value)
            );
            if (!retryOk || (retryData.length != 0 && !_decodeBool(retryData))) {
                revert SafeApproveFailed(token, spender);
            }
        }
    }

    function _safeClearAllowance(address token, address spender) internal {
        (bool success, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, 0)
        );
        if (!success || (data.length != 0 && !_decodeBool(data))) {
            revert SafeApproveFailed(token, spender);
        }
    }

    function _executeV2Hop(
        Hop memory hop,
        address inputToken,
        uint256 amountIn,
        address recipient
    ) internal returns (uint256 amountOut) {
        IUniswapV2Pair pair = IUniswapV2Pair(hop.pool);
        address token0 = pair.token0();
        address token1 = pair.token1();
        if (inputToken != token0 && inputToken != token1) revert InvalidArbParams();
        bool isZeroForOne = inputToken == token0;
        if (isZeroForOne != hop.zeroForOne) revert InvalidArbParams();

        (uint112 reserve0, uint112 reserve1, ) = pair.getReserves();
        uint256 reserveIn = isZeroForOne ? reserve0 : reserve1;
        uint256 reserveOut = isZeroForOne ? reserve1 : reserve0;
        if (reserveIn == 0 || reserveOut == 0) revert InvalidArbParams();

        uint256 amountInWithFee = amountIn * 997;
        uint256 numerator = amountInWithFee * reserveOut;
        uint256 denominator = reserveIn * 1000 + amountInWithFee;
        amountOut = numerator / denominator;

        _safeTransfer(inputToken, hop.pool, amountIn);
        if (isZeroForOne) {
            pair.swap(0, amountOut, recipient, "");
        } else {
            pair.swap(amountOut, 0, recipient, "");
        }
    }

    function _executeV3Hop(
        Hop memory hop,
        address inputToken,
        uint256 amountIn,
        address recipient
    ) internal returns (uint256 amountOut) {
        IUniswapV3DirectPool pool = IUniswapV3DirectPool(hop.pool);
        address token0 = pool.token0();
        address token1 = pool.token1();
        bool isZeroForOne = inputToken == token0;
        if (hop.zeroForOne != isZeroForOne) revert InvalidArbParams();
        if (inputToken != token0 && inputToken != token1) revert InvalidArbParams();
        if (amountIn > uint256(type(int256).max)) revert InvalidArbParams();

        uint256 balanceBefore = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        address activePool = hop.pool;
        bytes32 activeHash;
        assembly {
            activeHash := tload(ACTIVE_FLASH_HASH_SLOT)
        }
        if (activeHash == bytes32(0)) revert InactiveFlashLoan();
        assembly {
            tstore(ACTIVE_HOP_POOL_SLOT, activePool)
            tstore(ACTIVE_V3_FLASH_SWAP_SLOT, 0)
        }
        pool.swap(
            recipient,
            isZeroForOne,
            int256(amountIn),
            isZeroForOne
                ? 4295128740
                : 1461446703485210103287273052203988822378723970341,
            abi.encode(activeHash)
        );
        assembly {
            tstore(ACTIVE_HOP_POOL_SLOT, 0)
            tstore(ACTIVE_V3_FLASH_SWAP_SLOT, 0)
        }
        uint256 balanceAfter = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        amountOut = balanceAfter > balanceBefore ? balanceAfter - balanceBefore : 0;
    }

    function _executeCamelotV3Hop(
        Hop memory hop,
        address inputToken,
        uint256 amountIn,
        address recipient
    ) internal returns (uint256 amountOut) {
        IAlgebraPool pool = IAlgebraPool(hop.pool);
        address token0 = pool.token0();
        address token1 = pool.token1();
        bool isZeroForOne = inputToken == token0;
        if (
            (inputToken != token0 && inputToken != token1) ||
            isZeroForOne != hop.zeroForOne ||
            amountIn > uint256(type(int256).max)
        ) {
            revert InvalidArbParams();
        }

        uint256 balanceBefore = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        address activePool = hop.pool;
        bytes32 activeHash;
        assembly {
            activeHash := tload(ACTIVE_FLASH_HASH_SLOT)
        }
        if (activeHash == bytes32(0)) revert InactiveFlashLoan();
        assembly {
            tstore(ACTIVE_HOP_POOL_SLOT, activePool)
            tstore(ACTIVE_V3_FLASH_SWAP_SLOT, 0)
        }
        pool.swap(
            recipient,
            isZeroForOne,
            int256(amountIn),
            isZeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341,
            abi.encode(activeHash)
        );
        assembly {
            tstore(ACTIVE_HOP_POOL_SLOT, 0)
            tstore(ACTIVE_V3_FLASH_SWAP_SLOT, 0)
        }
        uint256 balanceAfter = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        amountOut = balanceAfter > balanceBefore ? balanceAfter - balanceBefore : 0;
    }

    function _executeCurveHop(
        Hop memory hop,
        uint256 amountIn,
        address recipient
    ) internal returns (uint256 amountOut) {
        uint256 balanceBefore = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        _safeApprove(hop.tokenIn, hop.pool, amountIn);
        (bool success, bytes memory reason) = hop.pool.call(
            abi.encodeWithSelector(
                ICurvePool.exchange.selector,
                int128(uint128(hop.curveI)),
                int128(uint128(hop.curveJ)),
                amountIn,
                0
            )
        );
        _safeClearAllowance(hop.tokenIn, hop.pool);
        if (!success) revert CurveExchangeFailed(hop.pool, reason);
        uint256 balanceAfter = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        if (balanceAfter <= balanceBefore) revert InvalidSwapDelta();
        amountOut = balanceAfter - balanceBefore;
    }

    function _curveCoin(address pool, uint8 index) internal view returns (address coin) {
        (bool success, bytes memory result) = pool.staticcall(
            abi.encodeWithSignature("coins(int128)", int128(uint128(index)))
        );
        if (!success || result.length < 32) {
            (success, result) = pool.staticcall(
                abi.encodeWithSignature("coins(uint256)", uint256(index))
            );
        }
        if (!success || result.length < 32) revert InvalidPoolAsset(pool, address(0));
        assembly {
            coin := mload(add(result, 32))
        }
    }

    function _executeAerodromeHop(
        Hop memory hop,
        address inputToken,
        uint256 amountIn,
        address recipient
    ) internal returns (uint256 amountOut) {
        IAerodromePool pool = IAerodromePool(hop.pool);
        address token0 = pool.token0();
        address token1 = pool.token1();
        bool isZeroForOne = inputToken == token0;
        if (
            (inputToken != token0 && inputToken != token1) ||
            isZeroForOne != hop.zeroForOne
        ) {
            revert InvalidArbParams();
        }

        amountOut = pool.getAmountOut(amountIn, inputToken);
        if (amountOut == 0) revert InvalidSwapDelta();
        uint256 balanceBefore = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        _safeTransfer(inputToken, hop.pool, amountIn);
        if (isZeroForOne) {
            pool.swap(0, amountOut, recipient, "");
        } else {
            pool.swap(amountOut, 0, recipient, "");
        }
        uint256 balanceAfter = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        if (balanceAfter < balanceBefore || balanceAfter - balanceBefore != amountOut) {
            revert InvalidSwapDelta();
        }
    }

    function _executeBalancerHop(
        Hop memory hop,
        uint256 amountIn,
        address recipient
    ) internal returns (uint256 amountOut) {
        if (hop.poolId == bytes32(0)) revert InvalidArbParams();
        _safeApprove(hop.tokenIn, balancerVault, amountIn);
        uint256 balanceBefore = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        BalancerSingleSwap memory singleSwap = BalancerSingleSwap({
            poolId: hop.poolId,
            kind: 0,
            assetIn: hop.tokenIn,
            assetOut: hop.tokenOut,
            amount: amountIn,
            userData: ""
        });
        BalancerFunds memory funds = BalancerFunds({
            sender: address(this),
            fromInternalBalance: false,
            recipient: recipient,
            toInternalBalance: false
        });

        uint256 amountCalculated = IBalancerVault(balancerVault).swap(
            singleSwap,
            funds,
            0,
            block.timestamp
        );
        _safeClearAllowance(hop.tokenIn, balancerVault);
        if (amountCalculated == 0) revert InvalidSwapDelta();

        uint256 balanceAfter = IERC20Minimal(hop.tokenOut).balanceOf(recipient);
        amountOut = balanceAfter > balanceBefore ? balanceAfter - balanceBefore : amountCalculated;
    }

    function uniswapV3SwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata data
    ) external {
        _handleV3SwapCallback(amount0Delta, amount1Delta, data, false);
    }

    function pancakeV3SwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata data
    ) external {
        _handleV3SwapCallback(amount0Delta, amount1Delta, data, false);
    }

    function algebraSwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata data
    ) external {
        _handleV3SwapCallback(amount0Delta, amount1Delta, data, true);
    }

    function _handleV3SwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata data,
        bool isAlgebra
    ) internal {
        address activePool;
        bytes32 activeHash;
        uint256 isFlashSwap;
        assembly {
            activePool := tload(ACTIVE_HOP_POOL_SLOT)
            activeHash := tload(ACTIVE_FLASH_HASH_SLOT)
            isFlashSwap := tload(ACTIVE_V3_FLASH_SWAP_SLOT)
        }
        if (msg.sender != activePool) revert UnauthorizedSwapCallback(msg.sender, activePool);
        if (activeHash == bytes32(0)) revert InactiveFlashLoan();

        if (isFlashSwap != 0) {
            PackedRoute memory p = _decodePackedRoute(data);
            if (p.hops.length < 2) revert InvalidHopLength();
            Hop memory firstHop = p.hops[0];
            p.asset = firstHop.tokenIn;
            int256 outputDelta = firstHop.zeroForOne ? amount1Delta : amount0Delta;
            if (outputDelta >= 0 || outputDelta == type(int256).min) revert InvalidSwapDelta();
            uint256 borrowedAmount = uint256(-outputDelta);
            int256 inputDelta = firstHop.zeroForOne ? amount0Delta : amount1Delta;
            uint256 expectedBorrowedAmount;
            uint256 beforeBalance;
            assembly {
                expectedBorrowedAmount := tload(PENDING_BORROWED_AMOUNT_SLOT)
                beforeBalance := tload(PENDING_BEFORE_BALANCE_SLOT)
            }
            bytes32 expectedHash = keccak256(
                abi.encode(LenderType.UniswapV3, p.asset, borrowedAmount, keccak256(data))
            );
            if (
                firstHop.pool != msg.sender ||
                firstHop.dexType != DexType.UniswapV3 ||
                firstHop.tokenOut != p.hops[1].tokenIn ||
                activeHash != expectedHash ||
                borrowedAmount != expectedBorrowedAmount ||
                inputDelta <= 0
            ) {
                revert InactiveFlashLoan();
            }

            uint256 repayAmount = uint256(inputDelta);
            uint256 tradeProfit = _runFlashSwapRoute(p, borrowedAmount, repayAmount, beforeBalance);
            _safeTransfer(firstHop.tokenIn, msg.sender, repayAmount);
            emit ArbitrageExecuted(
                LenderType.UniswapV3,
                firstHop.tokenOut,
                borrowedAmount,
                0,
                tradeProfit
            );
            return;
        }

        if (data.length != 32) revert InvalidArbParams();
        bytes32 callbackHash;
        assembly {
            callbackHash := calldataload(data.offset)
        }
        if (callbackHash != activeHash) revert InactiveFlashLoan();
        if (isAlgebra) {
            if (amount0Delta > 0 && amount1Delta <= 0) {
                IAlgebraPool pool = IAlgebraPool(msg.sender);
                _safeTransfer(pool.token0(), msg.sender, uint256(amount0Delta));
            } else if (amount1Delta > 0 && amount0Delta <= 0) {
                IAlgebraPool pool = IAlgebraPool(msg.sender);
                _safeTransfer(pool.token1(), msg.sender, uint256(amount1Delta));
            } else {
                revert InvalidSwapDelta();
            }
        } else if (amount0Delta > 0 && amount1Delta <= 0) {
            IUniswapV3DirectPool pool = IUniswapV3DirectPool(msg.sender);
            _safeTransfer(pool.token0(), msg.sender, uint256(amount0Delta));
        } else if (amount1Delta > 0 && amount0Delta <= 0) {
            IUniswapV3DirectPool pool = IUniswapV3DirectPool(msg.sender);
            _safeTransfer(pool.token1(), msg.sender, uint256(amount1Delta));
        } else {
            revert InvalidSwapDelta();
        }
    }

    function _decodeBool(bytes memory data) internal pure returns (bool decoded) {
        if (data.length < 32) return false;
        assembly {
            decoded := iszero(iszero(mload(add(data, 32))))
        }
    }

    function _clearTransientFlashContext() internal {
        assembly {
            tstore(ACTIVE_FLASH_HASH_SLOT, 0)
            tstore(PENDING_BORROWED_AMOUNT_SLOT, 0)
            tstore(PENDING_BEFORE_BALANCE_SLOT, 0)
            tstore(ACTIVE_HOP_POOL_SLOT, 0)
            tstore(ACTIVE_V3_FLASH_SWAP_SLOT, 0)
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
