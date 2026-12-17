// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
}

interface IWETH {
    function withdraw(uint256 amount) external;
}

interface IAavePool {
    function flashLoanSimple(address receiver, address asset, uint256 amount, bytes calldata params, uint16 referralCode) external;
}

interface IBalancerVault {
    function flashLoan(address recipient, address[] calldata tokens, uint256[] calldata amounts, bytes calldata userData) external;
}

interface IBalancerVaultSwap {
    struct SingleSwap { bytes32 poolId; uint8 kind; address assetIn; address assetOut; uint256 amount; bytes userData; }
    struct Funds { address sender; bool fromInternalBalance; address recipient; bool toInternalBalance; }
    function swap(SingleSwap calldata singleSwap, Funds calldata funds, uint256 limit, uint256 deadline) external returns (uint256 amountCalculated);
}

interface IUniswapV2Pair {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
    function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external;
}

interface IUniV3Pool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data) external;
}

interface IAlgebraPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 limitSqrtPrice, bytes calldata data) external;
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

contract FlashArbitrageExecutor {
    uint8 public constant FLAG_AUTO_SWEEP = 0x01;
    uint8 public constant FLAG_INVENTORY_ONLY = 0x02;

    enum LenderType { AaveV3, BalancerV2, UniswapV3, UniswapV2 }
    enum DexType { UniswapV2, UniswapV3, BalancerV2, Aerodrome, Curve, CamelotV3 }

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
        uint40 deadline;
        uint64 maxBaseFee;
        uint256 minProfit;
        uint16 builderTipBps;
        Hop[] hops;
    }

    struct BatchArbCall { LenderType lender; address asset; uint256 amount; bytes route; }

    address public immutable owner;
    address public immutable aavePool;
    address public immutable balancerVault;

    mapping(address => bool) public isOperator;

    uint256 private constant REENTRANCY_SLOT = 0;
    uint256 private constant CALLBACK_SENDER_SLOT = 1;
    uint256 private constant ACTIVE_HASH_SLOT = 2;
    uint256 private constant BEFORE_BALANCE_SLOT = 3;
    uint256 private constant BORROWED_AMOUNT_SLOT = 4;
    uint256 private constant V3_FLASH_SLOT = 5;

    error UnauthorizedOwner();
    error UnauthorizedOperator();
    error UnauthorizedCallback(address caller, address expected);
    error InvalidInitiator(address initiator);
    error InvalidZeroAddress();
    error ZeroAmount();
    error InvalidArbParams();
    error InvalidHopCount(uint256 hopCount);
    error InvalidPoolAsset(address pool, address asset);
    error ReentrancyBlocked();
    error ExpiredDeadline();
    error BaseFeeTooHigh();
    error InventoryOnlyRequired(address asset, uint256 available, uint256 required);
    error InactiveFlashLoan();
    error InvalidSwapDelta();
    error InsufficientArbitrageProfit(uint256 balance, uint256 required);
    error NativeBuilderTipUnavailable(address asset);
    error BuilderTipPaymentFailed(address coinbase, uint256 amount);
    error SafeTransferFailed(address token);
    error SafeApproveFailed(address token, address spender);
    error SafeEthTransferFailed(address to);
    error SwapLegFailed(uint8 legIndex, bytes reason);
    error InvalidBatchLength();

    event OperatorSet(address indexed operator, bool allowed);
    event TokensSwept(address indexed token, address indexed to, uint256 amount);
    event EthSwept(address indexed to, uint256 amount);
    event ArbitrageExecuted(LenderType indexed lender, address indexed asset, uint256 borrowedAmount, uint256 feePaid, uint256 netProfit);
    event BatchArbitrageExecuted(uint256 indexed count, uint256[] profits);

    modifier onlyOwner() {
        if (msg.sender != owner) revert UnauthorizedOwner();
        _;
    }

    modifier onlyOperator() {
        if (!isOperator[msg.sender]) revert UnauthorizedOperator();
        _;
    }

    modifier nonReentrant() {
        uint256 lock;
        assembly { lock := tload(REENTRANCY_SLOT) }
        if (lock != 0) revert ReentrancyBlocked();
        assembly { tstore(REENTRANCY_SLOT, 1) }
        _;
        assembly { tstore(REENTRANCY_SLOT, 0) }
    }

    constructor(address _aavePool, address _balancerVault) {
        owner = msg.sender;
        aavePool = _aavePool;
        balancerVault = _balancerVault;
        isOperator[msg.sender] = true;
    }

    receive() external payable {}

    function setOperator(address operator, bool allowed) external onlyOwner {
        if (operator == address(0)) revert InvalidZeroAddress();
        isOperator[operator] = allowed;
        emit OperatorSet(operator, allowed);
    }

    function sweepToken(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (token == address(0) || to == address(0)) revert InvalidZeroAddress();
        uint256 balance = IERC20(token).balanceOf(address(this));
        if (amount > balance) revert InsufficientArbitrageProfit(balance, amount);
        _safeTransfer(token, to, amount);
        emit TokensSwept(token, to, amount);
    }

    function sweepETH(address payable to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert InvalidZeroAddress();
        if (amount > address(this).balance) revert InsufficientArbitrageProfit(address(this).balance, amount);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SafeEthTransferFailed(to);
        emit EthSwept(to, amount);
    }

    function sweepToken(address token, address to) external onlyOwner nonReentrant {
        if (token == address(0) || to == address(0)) revert InvalidZeroAddress();
        uint256 balance = IERC20(token).balanceOf(address(this));
        if (balance == 0) revert ZeroAmount();
        _safeTransfer(token, to, balance);
        emit TokensSwept(token, to, balance);
    }

    function sweepETH(address payable to) external onlyOwner nonReentrant {
        if (to == address(0)) revert InvalidZeroAddress();
        uint256 balance = address(this).balance;
        if (balance == 0) revert ZeroAmount();
        (bool ok,) = to.call{value: balance}("");
        if (!ok) revert SafeEthTransferFailed(to);
        emit EthSwept(to, balance);
    }

    function rescueCall(address target, bytes calldata data) external onlyOwner nonReentrant returns (bytes memory result) {
        if (target == address(0)) revert InvalidZeroAddress();
        (bool ok, bytes memory returned) = target.call(data);
        if (!ok) assembly { revert(add(returned, 32), mload(returned)) }
        return returned;
    }

    function executeFlashArbitrage(LenderType lender, address asset, uint256 amount, bytes calldata packedRoute)
        external onlyOperator nonReentrant returns (uint256 netProfit)
    {
        if (amount == 0) revert ZeroAmount();
        if (asset == address(0)) revert InvalidZeroAddress();
        PackedRoute memory route = _decodePackedRoute(packedRoute);
        route.asset = asset;
        if (route.deadline != 0 && block.timestamp > route.deadline) revert ExpiredDeadline();
        if (route.maxBaseFee != 0 && block.basefee > route.maxBaseFee) revert BaseFeeTooHigh();
        if ((route.flags & FLAG_INVENTORY_ONLY) != 0) {
            uint256 inventory = IERC20(asset).balanceOf(address(this));
            if (inventory < amount) revert InventoryOnlyRequired(asset, inventory, amount);
        }

        uint256 beforeBalance = IERC20(asset).balanceOf(address(this));
        bytes32 contextHash = keccak256(abi.encode(lender, asset, amount, keccak256(packedRoute)));
        assembly {
            tstore(ACTIVE_HASH_SLOT, contextHash)
            tstore(BEFORE_BALANCE_SLOT, beforeBalance)
            tstore(BORROWED_AMOUNT_SLOT, amount)
        }

        bool inventoryAvailable = beforeBalance >= amount;
        if ((route.flags & FLAG_INVENTORY_ONLY) != 0) inventoryAvailable = true;

        if (inventoryAvailable) {
            netProfit = _runInventoryRoute(route, amount);
            _clearTransientContext();
            emit ArbitrageExecuted(lender, asset, amount, 0, netProfit);
            return netProfit;
        }

        if (lender == LenderType.AaveV3) {
            if (aavePool == address(0)) revert InvalidZeroAddress();
            IAavePool(aavePool).flashLoanSimple(address(this), asset, amount, packedRoute, 0);
        } else if (lender == LenderType.BalancerV2) {
            if (balancerVault == address(0)) revert InvalidZeroAddress();
            address[] memory tokens = new address[](1);
            uint256[] memory amounts = new uint256[](1);
            tokens[0] = asset;
            amounts[0] = amount;
            IBalancerVault(balancerVault).flashLoan(address(this), tokens, amounts, abi.encodePacked(address(this), packedRoute));
        } else if (lender == LenderType.UniswapV3 && route.hops.length > 0 && route.hops[0].dexType == DexType.UniswapV3) {
            Hop memory firstHop = route.hops[0];
            if (firstHop.tokenIn != asset) revert InvalidPoolAsset(firstHop.pool, asset);
            address firstPool = firstHop.pool;
            assembly { tstore(CALLBACK_SENDER_SLOT, firstPool) tstore(V3_FLASH_SLOT, 1) }
            IUniV3Pool(firstHop.pool).swap(address(this), firstHop.zeroForOne, -int256(amount), firstHop.zeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341, packedRoute);
        } else if (lender == LenderType.UniswapV2 && route.hops.length > 0 && route.hops[0].dexType == DexType.UniswapV2) {
            Hop memory firstHop = route.hops[0];
            address firstPool = firstHop.pool;
            assembly { tstore(CALLBACK_SENDER_SLOT, firstPool) }
            IUniswapV2Pair(firstHop.pool).swap(firstHop.zeroForOne ? 0 : amount, firstHop.zeroForOne ? amount : 0, address(this), packedRoute);
        } else {
            revert InvalidArbParams();
        }

        netProfit = IERC20(asset).balanceOf(address(this)) - beforeBalance;
        _clearTransientContext();
        uint256 required = beforeBalance + route.minProfit;
        if (IERC20(asset).balanceOf(address(this)) < required) revert InsufficientArbitrageProfit(IERC20(asset).balanceOf(address(this)), required);
        emit ArbitrageExecuted(lender, asset, amount, 0, netProfit);
    }

    function executeBatchFlashArbitrage(BatchArbCall[] calldata calls) external onlyOperator nonReentrant returns (uint256[] memory profits) {
        uint256 len = calls.length;
        if (len == 0 || len > 10) revert InvalidBatchLength();
        profits = new uint256[](len);
        for (uint256 i; i < len;) {
            PackedRoute memory route = _decodePackedRoute(calls[i].route);
            if (route.deadline != 0 && block.timestamp > route.deadline) revert ExpiredDeadline();
            if (route.maxBaseFee != 0 && block.basefee > route.maxBaseFee) revert BaseFeeTooHigh();
            BatchArbCall calldata item = calls[i];
            if (item.amount == 0 || item.asset == address(0)) revert InvalidArbParams();
            if ((route.flags & FLAG_INVENTORY_ONLY) != 0 && IERC20(item.asset).balanceOf(address(this)) < item.amount) {
                revert InventoryOnlyRequired(item.asset, IERC20(item.asset).balanceOf(address(this)), item.amount);
            }
            unchecked { ++i; }
        }
        revert InvalidArbParams();
    }

    function _decodePackedRoute(bytes calldata packedRoute) internal view returns (PackedRoute memory route) {
        if (packedRoute.length < 49) revert InvalidArbParams();
        uint256 flags;
        uint256 deadline;
        uint256 maxBaseFee;
        uint256 minProfit;
        uint256 tip;
        uint256 hopCount;
        assembly {
            let start := packedRoute.offset
            let word := calldataload(start)
            flags := byte(0, word)
            deadline := shr(216, calldataload(add(start, 1)))
            maxBaseFee := shr(192, calldataload(add(start, 6)))
            minProfit := calldataload(add(start, 14))
            tip := shr(240, calldataload(add(start, 46)))
            hopCount := byte(0, calldataload(add(start, 48)))
        }
        if (hopCount < 1 || hopCount > 8) revert InvalidHopCount(hopCount);
        if ((flags & ~(FLAG_AUTO_SWEEP | FLAG_INVENTORY_ONLY)) != 0 || tip > 10_000) revert InvalidArbParams();

        route.flags = uint8(flags);
        route.deadline = uint40(deadline);
        route.maxBaseFee = uint64(maxBaseFee);
        route.minProfit = minProfit;
        route.builderTipBps = uint16(tip);
        route.hops = new Hop[](hopCount);

        uint256 cursor = 49;
        for (uint256 i; i < hopCount;) {
            if (cursor + 22 > packedRoute.length) revert InvalidArbParams();
            uint8 dexType;
            uint8 direction;
            address poolAddress;
            assembly {
                let start := add(packedRoute.offset, cursor)
                let word := calldataload(start)
                dexType := byte(0, word)
                direction := byte(1, word)
                poolAddress := shr(96, calldataload(add(start, 2)))
            }
            if (dexType > uint8(DexType.CamelotV3) || direction > 1 || poolAddress == address(0)) revert InvalidArbParams();
            Hop memory hop;
            hop.pool = poolAddress;
            hop.dexType = DexType(dexType);
            hop.zeroForOne = direction == 1;

            if (hop.dexType == DexType.BalancerV2) {
                if (cursor + 94 > packedRoute.length || balancerVault == address(0)) revert InvalidArbParams();
                address tokenIn;
                address tokenOut;
                bytes32 poolId;
                assembly {
                    let start := add(packedRoute.offset, cursor)
                    poolId := calldataload(add(start, 22))
                    tokenIn := shr(96, calldataload(add(start, 54)))
                    tokenOut := shr(96, calldataload(add(start, 74)))
                }
                if (poolId == bytes32(0) || address(uint160(uint256(poolId >> 96))) != poolAddress || tokenIn == address(0) || tokenOut == address(0) || tokenIn == tokenOut) revert InvalidArbParams();
                hop.poolId = poolId;
                hop.tokenIn = tokenIn;
                hop.tokenOut = tokenOut;
                cursor += 94;
            } else if (hop.dexType == DexType.Curve) {
                if (cursor + 44 > packedRoute.length) revert InvalidArbParams();
                uint8 curveI;
                uint8 curveJ;
                address tokenIn;
                assembly {
                    let start := add(packedRoute.offset, cursor)
                    let word := calldataload(add(start, 22))
                    curveI := byte(0, word)
                    curveJ := byte(1, word)
                    tokenIn := shr(96, calldataload(add(start, 24)))
                }
                if (curveI == curveJ || tokenIn == address(0)) revert InvalidArbParams();
                address tokenOut = _curveCoin(poolAddress, curveJ);
                if (_curveCoin(poolAddress, curveI) != tokenIn || tokenOut == address(0) || tokenOut == tokenIn) revert InvalidPoolAsset(poolAddress, tokenIn);
                hop.tokenIn = tokenIn;
                hop.tokenOut = tokenOut;
                hop.curveI = curveI;
                hop.curveJ = curveJ;
                cursor += 44;
            } else {
                address token0;
                address token1;
                if (hop.dexType == DexType.UniswapV2) (token0, token1) = (IUniswapV2Pair(poolAddress).token0(), IUniswapV2Pair(poolAddress).token1());
                else if (hop.dexType == DexType.Aerodrome) (token0, token1) = (IAerodromePool(poolAddress).token0(), IAerodromePool(poolAddress).token1());
                else if (hop.dexType == DexType.CamelotV3) (token0, token1) = (IAlgebraPool(poolAddress).token0(), IAlgebraPool(poolAddress).token1());
                else (token0, token1) = (IUniV3Pool(poolAddress).token0(), IUniV3Pool(poolAddress).token1());
                if (token0 == address(0) || token1 == address(0) || token0 == token1) revert InvalidPoolAsset(poolAddress, address(0));
                hop.tokenIn = hop.zeroForOne ? token0 : token1;
                hop.tokenOut = hop.zeroForOne ? token1 : token0;
                cursor += 22;
            }
            route.hops[i] = hop;
            unchecked { ++i; }
        }
        if (cursor != packedRoute.length) revert InvalidArbParams();
    }

    function executeOperation(address asset, uint256 amount, uint256 premium, address initiator, bytes calldata params) external returns (bool) {
        if (msg.sender != aavePool) revert UnauthorizedCallback(msg.sender, aavePool);
        if (initiator != address(this)) revert InvalidInitiator(initiator);
        bytes32 activeHash;
        uint256 beforeBalance;
        assembly { activeHash := tload(ACTIVE_HASH_SLOT)  beforeBalance := tload(BEFORE_BALANCE_SLOT) }
        PackedRoute memory route = _decodePackedRoute(params);
        route.asset = asset;
        if (activeHash != keccak256(abi.encode(LenderType.AaveV3, asset, amount, keccak256(params)))) revert InactiveFlashLoan();
        uint256 tradeProfit = _runInventoryRoute(route, amount);
        uint256 repay = amount + premium;
        uint256 netProfit = _settle(asset, repay, beforeBalance, route);
        _safeApprove(asset, aavePool, repay);
        emit ArbitrageExecuted(LenderType.AaveV3, asset, amount, premium, netProfit);
        return true;
    }

    function receiveFlashLoan(address[] calldata tokens, uint256[] calldata amounts, uint256[] calldata feeAmounts, bytes calldata userData) external {
        if (msg.sender != balancerVault) revert UnauthorizedCallback(msg.sender, balancerVault);
        if (tokens.length != 1 || amounts.length != 1 || feeAmounts.length != 1 || userData.length < 20) revert InvalidArbParams();
        address initiator;
        assembly { initiator := shr(96, calldataload(userData.offset)) }
        if (initiator != address(this)) revert InvalidInitiator(initiator);
        bytes calldata packedRoute = userData[20:];
        PackedRoute memory route = _decodePackedRoute(packedRoute);
        route.asset = tokens[0];
        bytes32 activeHash;
        uint256 beforeBalance;
        assembly { activeHash := tload(ACTIVE_HASH_SLOT)  beforeBalance := tload(BEFORE_BALANCE_SLOT) }
        if (activeHash != keccak256(abi.encode(LenderType.BalancerV2, tokens[0], amounts[0], keccak256(packedRoute)))) revert InactiveFlashLoan();
        _runInventoryRoute(route, amounts[0]);
        uint256 repay = amounts[0] + feeAmounts[0];
        uint256 netProfit = _settle(tokens[0], repay, beforeBalance, route);
        _safeTransfer(tokens[0], balancerVault, repay);
        emit ArbitrageExecuted(LenderType.BalancerV2, tokens[0], amounts[0], feeAmounts[0], netProfit);
    }

    function uniswapV2Call(address sender, uint256 amount0, uint256 amount1, bytes calldata data) external {
        address expected;
        assembly { expected := tload(CALLBACK_SENDER_SLOT) }
        if (msg.sender != expected) revert UnauthorizedCallback(msg.sender, expected);
        if (sender != address(this)) revert InvalidInitiator(sender);
        PackedRoute memory route = _decodePackedRoute(data);
        if (route.hops.length == 0) revert InvalidArbParams();
        Hop memory first = route.hops[0];
        if (first.pool != msg.sender || first.dexType != DexType.UniswapV2) revert InactiveFlashLoan();
        route.asset = first.tokenIn;
        uint256 borrowed = first.zeroForOne ? amount1 : amount0;
        if (borrowed == 0) revert InvalidSwapDelta();
        (uint112 reserve0, uint112 reserve1,) = IUniswapV2Pair(msg.sender).getReserves();
        uint256 reserveIn = first.zeroForOne ? reserve0 : reserve1;
        uint256 reserveOut = first.zeroForOne ? reserve1 : reserve0;
        uint256 repayNumerator = reserveIn * borrowed * 1000;
        uint256 repayDenominator = (reserveOut - borrowed) * 997;
        uint256 repay = repayNumerator / repayDenominator;
        if (repayNumerator % repayDenominator != 0) ++repay;
        uint256 beforeBalance;
        assembly { beforeBalance := tload(BEFORE_BALANCE_SLOT) }
        _runFlashSwapRoute(route, borrowed);
        uint256 netProfit = _settle(route.asset, repay, beforeBalance, route);
        _safeTransfer(route.asset, msg.sender, repay);
        emit ArbitrageExecuted(LenderType.UniswapV2, route.asset, borrowed, 0, netProfit);
    }

    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        _handleV3Callback(amount0Delta, amount1Delta, data, false);
    }

    function pancakeV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        _handleV3Callback(amount0Delta, amount1Delta, data, false);
    }

    function algebraSwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external {
        _handleV3Callback(amount0Delta, amount1Delta, data, true);
    }

    function _handleV3Callback(int256 amount0Delta, int256 amount1Delta, bytes calldata data, bool isAlgebra) internal {
        address expected;
        bytes32 activeHash;
        uint256 flash;
        assembly { expected := tload(CALLBACK_SENDER_SLOT)  activeHash := tload(ACTIVE_HASH_SLOT)  flash := tload(V3_FLASH_SLOT) }
        if (msg.sender != expected) revert UnauthorizedCallback(msg.sender, expected);
        if (activeHash == bytes32(0)) revert InactiveFlashLoan();

        if (flash != 0) {
            PackedRoute memory route = _decodePackedRoute(data);
            if (route.hops.length == 0) revert InvalidArbParams();
            Hop memory first = route.hops[0];
            route.asset = first.tokenIn;
            int256 inputDelta = first.zeroForOne ? amount0Delta : amount1Delta;
            int256 outputDelta = first.zeroForOne ? amount1Delta : amount0Delta;
            if (inputDelta <= 0 || outputDelta >= 0) revert InvalidSwapDelta();
            uint256 borrowed = uint256(-outputDelta);
            uint256 repay = uint256(inputDelta);
            uint256 beforeBalance;
            assembly { beforeBalance := tload(BEFORE_BALANCE_SLOT) }
            _runFlashSwapRoute(route, borrowed);
            uint256 netProfit = _settle(route.asset, repay, beforeBalance, route);
            _safeTransfer(route.asset, msg.sender, repay);
            emit ArbitrageExecuted(LenderType.UniswapV3, route.asset, borrowed, 0, netProfit);
            return;
        }

        if (data.length != 32) revert InvalidArbParams();
        bytes32 callbackHash;
        assembly { callbackHash := calldataload(data.offset) }
        if (callbackHash != activeHash) revert InactiveFlashLoan();
        if (isAlgebra) {
            IAlgebraPool pool = IAlgebraPool(msg.sender);
            if (amount0Delta > 0 && amount1Delta <= 0) _safeTransfer(pool.token0(), msg.sender, uint256(amount0Delta));
            else if (amount1Delta > 0 && amount0Delta <= 0) _safeTransfer(pool.token1(), msg.sender, uint256(amount1Delta));
            else revert InvalidSwapDelta();
        } else {
            IUniV3Pool pool = IUniV3Pool(msg.sender);
            if (amount0Delta > 0 && amount1Delta <= 0) _safeTransfer(pool.token0(), msg.sender, uint256(amount0Delta));
            else if (amount1Delta > 0 && amount0Delta <= 0) _safeTransfer(pool.token1(), msg.sender, uint256(amount1Delta));
            else revert InvalidSwapDelta();
        }
    }

    function _runInventoryRoute(PackedRoute memory route, uint256 amountIn) internal returns (uint256) {
        uint256 beforeBalance;
        assembly { beforeBalance := tload(BEFORE_BALANCE_SLOT) }
        address output = _executeHops(route, 0, route.asset, amountIn);
        if (output != route.asset) revert InvalidArbParams();
        return _settle(route.asset, 0, beforeBalance, route);
    }

    function _runFlashSwapRoute(PackedRoute memory route, uint256 borrowed) internal {
        if (route.hops.length < 1) revert InvalidArbParams();
        Hop memory first = route.hops[0];
        address output = _executeHops(route, 1, first.tokenOut, borrowed);
        if (output != route.asset) revert InvalidArbParams();
    }

    function _settle(address asset, uint256 repayRequired, uint256 beforeBalance, PackedRoute memory route) internal returns (uint256 netProfit) {
        uint256 ending = IERC20(asset).balanceOf(address(this));
        uint256 required = beforeBalance + repayRequired + route.minProfit;
        if (ending < required) revert InsufficientArbitrageProfit(ending, required);
        uint256 realized = ending - beforeBalance - repayRequired;
        if (realized < route.minProfit) revert InsufficientArbitrageProfit(realized, route.minProfit);

        uint256 surplus = realized - route.minProfit;
        uint256 tip = (surplus * route.builderTipBps) / 10_000;
        if (tip != 0) {
            if (block.coinbase == address(0) || block.coinbase == address(this)) revert NativeBuilderTipUnavailable(asset);
            uint256 ethBefore = address(this).balance;
            (bool ok,) = asset.call(abi.encodeWithSignature("withdraw(uint256)", tip));
            if (!ok || address(this).balance != ethBefore + tip) revert NativeBuilderTipUnavailable(asset);
            (bool paid,) = payable(block.coinbase).call{value: tip}("");
            if (!paid) revert BuilderTipPaymentFailed(block.coinbase, tip);
            realized -= tip;
        }

        netProfit = realized;
        if ((route.flags & FLAG_AUTO_SWEEP) != 0) {
            _safeTransfer(asset, owner, netProfit);
        }
        if (IERC20(asset).balanceOf(address(this)) < beforeBalance + repayRequired + route.minProfit) {
            revert InsufficientArbitrageProfit(IERC20(asset).balanceOf(address(this)), beforeBalance + repayRequired + route.minProfit);
        }
    }

    function _executeHops(PackedRoute memory route, uint256 start, address inputToken, uint256 amountIn) internal returns (address outputToken) {
        if (start > route.hops.length) revert InvalidArbParams();
        for (uint256 i = start; i < route.hops.length;) {
            Hop memory hop = route.hops[i];
            if (hop.tokenIn == address(0) || hop.tokenOut == address(0) || inputToken != hop.tokenIn) revert InvalidArbParams();
            address recipient = i + 1 < route.hops.length
                && (hop.dexType == DexType.UniswapV2 || hop.dexType == DexType.UniswapV3 || hop.dexType == DexType.Aerodrome)
                ? route.hops[i + 1].pool
                : address(this);
            uint256 amountOut;
            if (hop.dexType == DexType.UniswapV2) amountOut = _executeV2(hop, inputToken, amountIn, recipient);
            else if (hop.dexType == DexType.UniswapV3) amountOut = _executeV3(hop, inputToken, amountIn, recipient);
            else if (hop.dexType == DexType.BalancerV2) amountOut = _executeBalancer(hop, amountIn, recipient);
            else if (hop.dexType == DexType.Aerodrome) amountOut = _executeAerodrome(hop, inputToken, amountIn, recipient);
            else if (hop.dexType == DexType.Curve) amountOut = _executeCurve(hop, amountIn, recipient);
            else amountOut = _executeAlgebra(hop, inputToken, amountIn, recipient);
            if (amountOut == 0) revert InvalidSwapDelta();
            inputToken = hop.tokenOut;
            amountIn = amountOut;
            unchecked { ++i; }
        }
        return inputToken;
    }

    function _executeV2(Hop memory hop, address inputToken, uint256 amountIn, address recipient) internal returns (uint256 amountOut) {
        IUniswapV2Pair pair = IUniswapV2Pair(hop.pool);
        address token0 = pair.token0();
        address token1 = pair.token1();
        if (inputToken != token0 && inputToken != token1) revert InvalidArbParams();
        bool zeroForOne = inputToken == token0;
        if (zeroForOne != hop.zeroForOne) revert InvalidArbParams();
        (uint112 reserve0, uint112 reserve1,) = pair.getReserves();
        uint256 reserveIn = zeroForOne ? reserve0 : reserve1;
        uint256 reserveOut = zeroForOne ? reserve1 : reserve0;
        if (reserveIn == 0 || reserveOut == 0) revert InvalidArbParams();
        uint256 amountInWithFee = amountIn * 997;
        amountOut = amountInWithFee * reserveOut / (reserveIn * 1000 + amountInWithFee);
        if (IERC20(inputToken).balanceOf(address(this)) >= amountIn) _safeTransfer(inputToken, hop.pool, amountIn);
        if (zeroForOne) pair.swap(0, amountOut, recipient, "");
        else pair.swap(amountOut, 0, recipient, "");
    }

    function _executeV3(Hop memory hop, address inputToken, uint256 amountIn, address recipient) internal returns (uint256 amountOut) {
        IUniV3Pool pool = IUniV3Pool(hop.pool);
        address token0 = pool.token0();
        address token1 = pool.token1();
        bool zeroForOne = inputToken == token0;
        if ((inputToken != token0 && inputToken != token1) || zeroForOne != hop.zeroForOne || amountIn > uint256(type(int256).max)) revert InvalidArbParams();
        uint256 before = IERC20(hop.tokenOut).balanceOf(recipient);
        bytes32 activeHash;
        address targetPool = hop.pool;
        assembly { activeHash := tload(ACTIVE_HASH_SLOT)  tstore(CALLBACK_SENDER_SLOT, targetPool)  tstore(V3_FLASH_SLOT, 0) }
        pool.swap(recipient, zeroForOne, int256(amountIn), zeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341, abi.encode(activeHash));
        uint256 afterBalance = IERC20(hop.tokenOut).balanceOf(recipient);
        if (afterBalance <= before) revert InvalidSwapDelta();
        amountOut = afterBalance - before;
    }

    function _executeAlgebra(Hop memory hop, address inputToken, uint256 amountIn, address recipient) internal returns (uint256 amountOut) {
        IAlgebraPool pool = IAlgebraPool(hop.pool);
        address token0 = pool.token0();
        address token1 = pool.token1();
        bool zeroForOne = inputToken == token0;
        if ((inputToken != token0 && inputToken != token1) || zeroForOne != hop.zeroForOne || amountIn > uint256(type(int256).max)) revert InvalidArbParams();
        uint256 before = IERC20(hop.tokenOut).balanceOf(recipient);
        bytes32 activeHash;
        address targetPool = hop.pool;
        assembly { activeHash := tload(ACTIVE_HASH_SLOT)  tstore(CALLBACK_SENDER_SLOT, targetPool)  tstore(V3_FLASH_SLOT, 0) }
        pool.swap(recipient, zeroForOne, int256(amountIn), zeroForOne ? 4295128740 : 1461446703485210103287273052203988822378723970341, abi.encode(activeHash));
        uint256 afterBalance = IERC20(hop.tokenOut).balanceOf(recipient);
        if (afterBalance <= before) revert InvalidSwapDelta();
        amountOut = afterBalance - before;
    }

    function _executeAerodrome(Hop memory hop, address inputToken, uint256 amountIn, address recipient) internal returns (uint256 amountOut) {
        IAerodromePool pool = IAerodromePool(hop.pool);
        address token0 = pool.token0();
        address token1 = pool.token1();
        bool zeroForOne = inputToken == token0;
        if ((inputToken != token0 && inputToken != token1) || zeroForOne != hop.zeroForOne) revert InvalidArbParams();
        amountOut = pool.getAmountOut(amountIn, inputToken);
        if (amountOut == 0) revert InvalidSwapDelta();
        if (IERC20(inputToken).balanceOf(address(this)) >= amountIn) _safeTransfer(inputToken, hop.pool, amountIn);
        if (zeroForOne) pool.swap(0, amountOut, recipient, "");
        else pool.swap(amountOut, 0, recipient, "");
    }

    function _executeCurve(Hop memory hop, uint256 amountIn, address recipient) internal returns (uint256 amountOut) {
        uint256 before = IERC20(hop.tokenOut).balanceOf(recipient);
        _forceApprove(hop.tokenIn, hop.pool, amountIn);
        (bool ok,) = hop.pool.call(abi.encodeWithSelector(ICurvePool.exchange.selector, int128(uint128(hop.curveI)), int128(uint128(hop.curveJ)), amountIn, 0));
        _safeClearAllowance(hop.tokenIn, hop.pool);
        if (!ok) revert SwapLegFailed(uint8(DexType.Curve), "");
        uint256 afterBalance = IERC20(hop.tokenOut).balanceOf(recipient);
        if (afterBalance <= before) revert InvalidSwapDelta();
        amountOut = afterBalance - before;
    }

    function _executeBalancer(Hop memory hop, uint256 amountIn, address recipient) internal returns (uint256 amountOut) {
        if (balancerVault == address(0) || hop.poolId == bytes32(0)) revert InvalidArbParams();
        _forceApprove(hop.tokenIn, balancerVault, amountIn);
        uint256 before = IERC20(hop.tokenOut).balanceOf(recipient);
        IBalancerVaultSwap.SingleSwap memory singleSwap = IBalancerVaultSwap.SingleSwap(hop.poolId, 0, hop.tokenIn, hop.tokenOut, amountIn, "");
        IBalancerVaultSwap.Funds memory funds = IBalancerVaultSwap.Funds(address(this), false, recipient, false);
        uint256 calculated = IBalancerVaultSwap(balancerVault).swap(singleSwap, funds, 0, block.timestamp);
        _safeClearAllowance(hop.tokenIn, balancerVault);
        if (calculated == 0) revert InvalidSwapDelta();
        uint256 afterBalance = IERC20(hop.tokenOut).balanceOf(recipient);
        amountOut = afterBalance > before ? afterBalance - before : calculated;
    }

    function _curveCoin(address pool, uint8 index) internal view returns (address coin) {
        (bool ok, bytes memory result) = pool.staticcall(abi.encodeWithSignature("coins(int128)", int128(uint128(index))));
        if (!ok || result.length < 32) (ok, result) = pool.staticcall(abi.encodeWithSignature("coins(uint256)", uint256(index)));
        if (!ok || result.length < 32) revert InvalidPoolAsset(pool, address(0));
        assembly { coin := mload(add(result, 32)) }
    }

    function _safeTransfer(address token, address to, uint256 value) internal {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, value));
        if (!ok || (data.length != 0 && !_decodeBool(data))) revert SafeTransferFailed(token);
    }

    function _safeApprove(address token, address spender, uint256 value) internal {
        _forceApprove(token, spender, value);
    }

    function _forceApprove(address token, address spender, uint256 value) internal {
        uint256 current = IERC20(token).allowance(address(this), spender);
        if (current != 0) {
            (bool resetOk, bytes memory resetData) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, 0));
            if (!resetOk || (resetData.length != 0 && !_decodeBool(resetData))) revert SafeApproveFailed(token, spender);
        }
        if (value != 0) {
            (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, value));
            if (!ok || (data.length != 0 && !_decodeBool(data))) revert SafeApproveFailed(token, spender);
        }
    }

    function _safeClearAllowance(address token, address spender) internal {
        _forceApprove(token, spender, 0);
    }

    function _decodeBool(bytes memory data) private pure returns (bool decoded) {
        if (data.length >= 32) assembly { decoded := iszero(iszero(mload(add(data, 32)))) }
    }

    function _clearTransientContext() internal {
        assembly {
            tstore(CALLBACK_SENDER_SLOT, 0)
            tstore(ACTIVE_HASH_SLOT, 0)
            tstore(BEFORE_BALANCE_SLOT, 0)
            tstore(BORROWED_AMOUNT_SLOT, 0)
            tstore(V3_FLASH_SLOT, 0)
        }
    }
}
