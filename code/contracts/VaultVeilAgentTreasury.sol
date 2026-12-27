// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;
import {
    Institution,
    SelectiveAuditRegistry
} from "./SelectiveAuditRegistry.sol";
import {VaultVeilAuction} from "./VaultVeilAuction.sol";
import {
    FHE,
    euint64,
    externalEuint64,
    ebool
} from "@fhevm/solidity/lib/FHE.sol";

/// @dev Only the ERC-7984 method used by the treasury. Its argument and
/// return value are ciphertext handles. The underlying ERC-20 is not accepted.
interface IERC7984Settlement {
    function confidentialTransfer(
        address to,
        euint64 amount
    ) external returns (euint64 transferred);
}

/// @notice BSC testnet only. Settle in the official six-decimal cUSDCMock
/// wrapper. USDCMock is its public ERC-20 underlying. Neither is mainnet USDC.
contract VaultVeilAgentTreasury is Institution {
    address private constant TESTNET_ERC7984 =
        0xbD875FBC6048461f703691793049Da082CeF9e78;
    VaultVeilAuction public immutable auction;
    SelectiveAuditRegistry public immutable audit;
    IERC7984Settlement public immutable token;
    address public agent;
    mapping(address => bool) public approved;
    mapping(bytes32 => bool) public consumed;
    mapping(bytes32 => bool) private inputs;
    mapping(uint256 => euint64) public spent;
    euint64 public single;
    euint64 public daily;
    event Recovery(bytes32 transferred);
    event Policy(address indexed agent);
    event Vendor(address indexed vendor, bool enabled);
    event Processed(
        bytes32 indexed id,
        address indexed vendor,
        bytes32 receipt
    );

    constructor(
        VaultVeilAuction a,
        SelectiveAuditRegistry r,
        IERC7984Settlement t
    ) {
        require(
            address(a) != address(r) &&
                a.treasury() == address(0) &&
                r.issuer() == address(0) &&
                a.owner() == owner &&
                r.owner() == owner &&
                address(t) == TESTNET_ERC7984 &&
                address(t).code.length > 0,
            "deployment"
        );
        auction = a;
        audit = r;
        token = t;
    }
    modifier delegated() {
        require(msg.sender == agent, "agent only");
        _;
    }
    function approveVendor(
        address vendor,
        bool enabled
    ) external onlyOwner guarded {
        require(vendor != address(0) && vendor != address(this), "vendor");
        approved[vendor] = enabled;
        emit Vendor(vendor, enabled);
    }
    function pause() external onlyOwner guarded {
        agent = address(0);
        emit Policy(agent);
    }
    function fresh(
        externalEuint64 h,
        bytes calldata proof
    ) private returns (euint64) {
        bytes32 key = externalEuint64.unwrap(h);
        require(key != 0 && !inputs[key] && proof.length != 0, "input replay");
        inputs[key] = true;
        return FHE.fromExternal(h, proof);
    }
    function configure(
        address delegate,
        externalEuint64 perPayment,
        externalEuint64 perDay,
        bytes calldata proof
    ) external onlyOwner guarded {
        require(delegate != address(0), "agent");
        require(
            auction.treasury() == address(this) &&
                audit.issuer() == address(this),
            "bind first"
        );
        single = FHE.allowThis(fresh(perPayment, proof));
        daily = FHE.allowThis(fresh(perDay, proof));
        agent = delegate;
        emit Policy(agent);
    }
    /// Recover idle funds only to the institution, after explicitly pausing delegation.
    function recover(
        externalEuint64 h,
        bytes calldata proof
    ) external onlyOwner guarded {
        require(agent == address(0), "pause first");
        euint64 amount = fresh(h, proof);
        FHE.allowTransient(amount, address(token));
        euint64 actual = token.confidentialTransfer(owner, amount);
        require(FHE.isInitialized(actual), "missing transfer");
        emit Recovery(euint64.unwrap(actual));
    }
    function spend(
        bytes32 invoice,
        address vendor,
        externalEuint64 h,
        bytes calldata proof
    ) external delegated guarded {
        require(approved[vendor] && invoice != 0, "unapproved");
        execute(
            keccak256(abi.encode("invoice", invoice)),
            vendor,
            fresh(h, proof)
        );
    }
    function settle(bytes32 lot, address vendor) external delegated guarded {
        execute(
            keccak256(abi.encode("award", lot, vendor)),
            vendor,
            auction.allocation(lot, vendor)
        );
    }
    function execute(bytes32 id, address vendor, euint64 amount) private {
        require(!consumed[id], "duplicate");
        consumed[id] = true;
        uint256 date = block.timestamp / 1 days;
        euint64 prior = spent[date];
        euint64 zero = FHE.asEuint64(0);
        if (euint64.unwrap(prior) == 0) prior = zero;
        // Check both sides of subtraction in case the day's limit was reduced.
        ebool room = FHE.and(
            FHE.le(prior, daily),
            FHE.le(amount, FHE.sub(daily, prior))
        );
        // A zero request already selects zero on either branch. No positive
        // status is emitted. The transfer and receipt still execute for all.
        ebool ok = FHE.and(room, FHE.le(amount, single));
        euint64 permitted = FHE.select(ok, amount, zero);
        FHE.allowTransient(permitted, address(token));
        euint64 actual = token.confidentialTransfer(vendor, permitted);
        require(
            FHE.isInitialized(actual) && FHE.isAllowed(actual, address(this)),
            "transfer handle"
        );
        spent[date] = FHE.allowThis(FHE.add(prior, actual));
        // Isolate audit capability from the token's original transfer handle.
        euint64 isolated = FHE.add(actual, uint64(0));
        FHE.allowTransient(isolated, address(audit));
        audit.record(id, isolated);
        emit Processed(id, vendor, euint64.unwrap(isolated));
    }
}
