// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;
import {Institution, ITreasuryBinding} from "./SelectiveAuditRegistry.sol";
import {
    FHE,
    euint64,
    externalEuint64,
    ebool,
    eaddress
} from "@fhevm/solidity/lib/FHE.sol";

contract VaultVeilAuction is Institution {
    struct Lot {
        uint64 deadline;
        bool closed;
        euint64 ceiling;
        euint64 price;
        eaddress winner;
    }
    mapping(bytes32 => Lot) public lots;
    mapping(bytes32 => mapping(address => bool)) public entered;
    mapping(bytes32 => bool) private used;
    event Opened(bytes32 indexed lot, uint64 deadline, bytes32 ceiling);
    event Sealed(bytes32 indexed lot, address indexed vendor, bytes32 handle);
    event Closed(bytes32 indexed lot, bytes32 amount, bytes32 beneficiary);

    function take(
        externalEuint64 input,
        bytes calldata proof
    ) private returns (euint64) {
        bytes32 h = externalEuint64.unwrap(input);
        require(
            h != 0 && !used[h] && proof.length != 0,
            "fresh proof required"
        );
        used[h] = true;
        return FHE.fromExternal(input, proof);
    }
    function open(
        bytes32 id,
        uint64 deadline,
        externalEuint64 cap,
        bytes calldata proof
    ) external onlyOwner guarded {
        require(
            id != 0 && lots[id].deadline == 0 && deadline > block.timestamp,
            "invalid lot"
        );
        Lot storage l = lots[id];
        l.deadline = deadline;
        l.ceiling = FHE.allowThis(take(cap, proof));
        l.price = FHE.allowThis(FHE.asEuint64(0));
        l.winner = FHE.allowThis(FHE.asEaddress(address(0)));
        emit Opened(id, deadline, euint64.unwrap(l.ceiling));
    }
    function bid(
        bytes32 id,
        externalEuint64 input,
        bytes calldata proof
    ) external guarded {
        Lot storage l = lots[id];
        require(
            accredited[msg.sender] &&
                !l.closed &&
                block.timestamp < l.deadline &&
                !entered[id][msg.sender] &&
                msg.sender != owner,
            "bid not eligible"
        );
        entered[id][msg.sender] = true;
        euint64 offer = take(input, proof);
        ebool valid = FHE.and(FHE.gt(offer, 0), FHE.le(offer, l.ceiling));
        ebool improves = FHE.or(FHE.eq(l.price, 0), FHE.lt(offer, l.price));
        ebool wins = FHE.and(valid, improves);
        l.price = FHE.allowThis(FHE.select(wins, offer, l.price));
        l.winner = FHE.allowThis(
            FHE.select(wins, FHE.asEaddress(msg.sender), l.winner)
        );
        emit Sealed(id, msg.sender, euint64.unwrap(offer));
    }
    function close(bytes32 id) external guarded {
        Lot storage l = lots[id];
        require(
            l.deadline != 0 && block.timestamp >= l.deadline && !l.closed,
            "not closable"
        );
        l.closed = true;
        FHE.allow(l.price, owner);
        FHE.allow(l.winner, owner);
        emit Closed(id, euint64.unwrap(l.price), eaddress.unwrap(l.winner));
    }

    mapping(address => bool) public accredited;
    event Accreditation(address indexed supplier, bool eligible);
    function accredit(
        address supplier,
        bool eligible
    ) external onlyOwner guarded {
        require(supplier != address(0) && supplier != owner, "supplier");
        accredited[supplier] = eligible;
        emit Accreditation(supplier, eligible);
    }
    address public treasury;
    function bind(address account) external onlyOwner guarded {
        require(treasury == address(0) && account.code.length > 0, "binding");
        ITreasuryBinding candidate = ITreasuryBinding(account);
        require(
            candidate.owner() == owner && candidate.auction() == address(this),
            "auction mismatch"
        );
        treasury = account;
        emit Bound(account);
    }
    // Process every participant, even if no bid qualified. No public winner flag.
    function allocation(
        bytes32 id,
        address vendor
    ) external guarded returns (euint64 due) {
        Lot storage l = lots[id];
        require(
            msg.sender == treasury && l.closed && entered[id][vendor],
            "unavailable"
        );
        due = FHE.select(FHE.eq(l.winner, vendor), l.price, FHE.asEuint64(0));
        FHE.allowTransient(due, msg.sender);
    }
}
