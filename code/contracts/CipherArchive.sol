// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/// Session archive for client-key ciphertexts. It never receives the key.
contract CipherArchive {
    address public immutable custodian = msg.sender;
    mapping(bytes32 => bytes) public payload;
    mapping(bytes32 => mapping(address => bool)) public granted;
    mapping(bytes32 => bool) public auditable;
    event Stored(bytes32 indexed id, bytes32 digest, bool receipt);
    event Granted(bytes32 indexed id, address indexed account);
    modifier restricted() {
        require(msg.sender == custodian, "custodian");
        _;
    }
    function commit(
        bytes32[] calldata ids,
        bytes[] calldata data,
        bool[] calldata receipts
    ) external restricted {
        require(
            ids.length != 0 &&
                ids.length <= 4 &&
                ids.length == data.length &&
                ids.length == receipts.length,
            "batch"
        );
        for (uint i = 0; i < ids.length; i++) {
            bytes32 id = ids[i];
            require(
                id != 0 &&
                    data[i].length > 0 &&
                    data[i].length <= 4096 &&
                    payload[id].length == 0,
                "duplicate or empty"
            );
            payload[id] = data[i];
            auditable[id] = receipts[i];
            emit Stored(id, keccak256(data[i]), receipts[i]);
        }
    }
    function grant(bytes32 id, address auditor) external restricted {
        require(
            auditable[id] && auditor != address(0) && !granted[id][auditor],
            "scope"
        );
        granted[id][auditor] = true;
        emit Granted(id, auditor);
    }
}
