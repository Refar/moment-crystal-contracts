// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

contract ChronovoreOracle {
    address public oracle;
    address public owner;

    mapping(string => bytes32) public sealedCommits;
    mapping(string => bool) public revealed;
    mapping(string => uint256) public revealedRC;
    mapping(string => string) public revealedNonce;

    event CrystalSealed(string indexed crystalId, bytes32 commitHash);
    event CrystalRevealed(string indexed crystalId, uint256 rc, string nonce);

    constructor() {
        owner = msg.sender;
        oracle = msg.sender;
    }

    function sealCommit(string memory crystalId, bytes32 commitHash) external onlyOracle {
        require(sealedCommits[crystalId] == bytes32(0), "Already sealed");
        sealedCommits[crystalId] = commitHash;
        emit CrystalSealed(crystalId, commitHash);
    }

    function revealRC(string memory crystalId, uint256 rc, string memory nonce) external onlyOracle {
        require(sealedCommits[crystalId] != bytes32(0), "Not sealed");
        require(!revealed[crystalId], "Already revealed");

        bytes32 verifyHash = keccak256(abi.encodePacked(rc, nonce, crystalId));
        require(verifyHash == sealedCommits[crystalId], "Verification failed");

        revealed[crystalId] = true;
        revealedRC[crystalId] = rc;
        revealedNonce[crystalId] = nonce;
        emit CrystalRevealed(crystalId, rc, nonce);
    }

    function verify(string memory crystalId, uint256 rc, string memory nonce) external view returns (bool) {
        bytes32 verifyHash = keccak256(abi.encodePacked(rc, nonce, crystalId));
        return verifyHash == sealedCommits[crystalId];
    }

    modifier onlyOracle() {
        require(msg.sender == oracle, "Not oracle");
        _;
    }

    function setOracle(address newOracle) external {
        require(msg.sender == owner, "Not owner");
        oracle = newOracle;
    }
}
