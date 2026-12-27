// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";

interface ITreasuryBinding {
    function owner() external view returns (address);
    function auction() external view returns (address);
    function audit() external view returns (address);
}

abstract contract Institution is ZamaBscConfig {
    address public immutable owner = msg.sender;
    constructor() {
        require(block.chainid == 97, "BSC testnet only");
    }
    // Per-contract Cancun transient storage. Clear on every successful exit
    // so sequential calls within a transaction remain independent.
    bool transient private enteredCall;
    modifier guarded() {
        require(!enteredCall, "operation pending");
        enteredCall = true;
        _;
        enteredCall = false;
    }
    event Bound(address indexed treasury);
    modifier onlyOwner() {
        require(msg.sender == owner, "institution only");
        _;
    }
}

/// Only settlement outputs can enter the registry. Grants are permanent.
contract SelectiveAuditRegistry is Institution {
    address public issuer;
    mapping(bytes32 => euint64) public receipt;
    mapping(bytes32 => mapping(address => bool)) public disclosed;
    event Recorded(bytes32 indexed id, bytes32 handle);
    event Disclosed(bytes32 indexed id, address indexed auditor);

    function bind(address treasury) external onlyOwner guarded {
        require(issuer == address(0) && treasury.code.length > 0, "binding");
        ITreasuryBinding candidate = ITreasuryBinding(treasury);
        require(
            candidate.owner() == owner && candidate.audit() == address(this),
            "registry mismatch"
        );
        issuer = treasury;
        emit Bound(treasury);
    }
    function record(bytes32 id, euint64 amount) external guarded {
        require(
            msg.sender == issuer && id != 0 && euint64.unwrap(receipt[id]) == 0,
            "issuer or duplicate"
        );
        require(
            FHE.isInitialized(amount) && FHE.isAllowed(amount, address(this)),
            "no grant"
        );
        receipt[id] = FHE.allowThis(amount);
        FHE.allow(amount, owner);
        emit Recorded(id, euint64.unwrap(amount));
    }
    function disclose(bytes32 id, address auditor) external onlyOwner guarded {
        euint64 value = receipt[id];
        require(
            euint64.unwrap(value) != 0 &&
                auditor != address(0) &&
                !disclosed[id][auditor],
            "invalid disclosure"
        );
        disclosed[id][auditor] = true;
        FHE.allow(value, auditor);
        emit Disclosed(id, auditor);
    }
}
