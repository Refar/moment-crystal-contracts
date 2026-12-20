// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC2981} from "@openzeppelin/contracts/token/common/ERC2981.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/**
 * @title MomentCrystalNFT
 * @notice 1-of-1 per second ERC-721 + ERC-2981 collection on Base.
 *         Each tokenId is a Unix timestamp in seconds (uint256). Once claimed,
 *         that exact second can never be minted again by anyone.
 */
contract MomentCrystalNFT is ERC721, ERC2981, Ownable, ReentrancyGuard {
    using Strings for uint256;

    uint256 public constant GENESIS_EPOCH_CAP = 10_000;
    uint96 public constant MAX_ROYALTY_BPS = 1000; // 10% hard cap for collector trust
    uint96 public constant DEFAULT_ROYALTY_BPS = 500; // 5% ERC-2981 resale royalty
    uint256 public constant DEFAULT_MINT_PRICE = 0.0045 ether;

    uint256 public mintPrice;
    uint256 public totalMinted;
    address public treasury;
    uint96 public royaltyBps;
    string private _baseTokenURI;

    mapping(uint256 => bool) public isGenesis;
    mapping(uint256 => bytes32) public momentHash;
    mapping(uint256 => bytes32) public wordsHashes;

    event MomentClaimed(
        uint256 indexed tokenId,
        address indexed owner,
        bytes32 wordsHash,
        bytes32 momentHash,
        bool genesis
    );
    event MintPriceUpdated(uint256 previousPrice, uint256 newPrice);
    event TreasuryUpdated(address indexed previousTreasury, address indexed newTreasury);
    event RoyaltyUpdated(uint96 previousBps, uint96 newBps);
    event BaseURIUpdated(string newBaseURI);
    event TreasuryWithdrawal(address indexed treasury, uint256 amount);

    error InvalidTimestamp(uint256 timestampSec);
    error SecondAlreadyClaimed(uint256 timestampSec);
    error InsufficientPayment(uint256 sent, uint256 required);
    error ZeroAddress();
    error RoyaltyTooHigh(uint96 requestedBps, uint96 maxBps);
    error UnauthorizedWithdrawal(address caller);
    error NothingToWithdraw();
    error TransferFailed();
    error RefundFailed();

    constructor(
        address initialOwner,
        address treasury_,
        string memory baseURI_
    ) ERC721("Moment Crystal", "MCRYSTAL") Ownable(initialOwner) {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        mintPrice = DEFAULT_MINT_PRICE;
        royaltyBps = DEFAULT_ROYALTY_BPS;
        _baseTokenURI = baseURI_;
        _setDefaultRoyalty(treasury_, DEFAULT_ROYALTY_BPS);
    }

    /**
     * @notice Claim an exact Unix second as a permanent 1-of-1 ERC-721 crystal.
     * @param timestampSec Unix timestamp in seconds (>= 1 and <= block.timestamp).
     * @param wordsHash Keccak-256 hash of the moment's three words (privacy-preserving).
     */
    function claim(uint256 timestampSec, bytes32 wordsHash) external payable nonReentrant {
        if (timestampSec == 0 || timestampSec > block.timestamp) {
            revert InvalidTimestamp(timestampSec);
        }
        if (_ownerOf(timestampSec) != address(0)) {
            revert SecondAlreadyClaimed(timestampSec);
        }
        if (msg.value < mintPrice) {
            revert InsufficientPayment(msg.value, mintPrice);
        }

        uint256 nextCount = totalMinted + 1;
        totalMinted = nextCount;
        bool genesis = nextCount <= GENESIS_EPOCH_CAP;
        if (genesis) {
            isGenesis[timestampSec] = true;
        }

        bytes32 computedHash = keccak256(
            abi.encodePacked(timestampSec, wordsHash, block.prevrandao, msg.sender, block.number)
        );
        momentHash[timestampSec] = computedHash;
        wordsHashes[timestampSec] = wordsHash;

        _safeMint(msg.sender, timestampSec);

        emit MomentClaimed(timestampSec, msg.sender, wordsHash, computedHash, genesis);

        uint256 excess = msg.value - mintPrice;
        if (excess > 0) {
            (bool refunded, ) = msg.sender.call{value: excess}("");
            if (!refunded) revert RefundFailed();
        }
    }

    function isClaimed(uint256 timestampSec) external view returns (bool) {
        return _ownerOf(timestampSec) != address(0);
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return string.concat(_baseTokenURI, tokenId.toString());
    }

    function baseURI() external view returns (string memory) {
        return _baseTokenURI;
    }

    function setMintPrice(uint256 newPrice) external onlyOwner {
        uint256 prev = mintPrice;
        mintPrice = newPrice;
        emit MintPriceUpdated(prev, newPrice);
    }

    function setBaseURI(string calldata newBaseURI) external onlyOwner {
        _baseTokenURI = newBaseURI;
        emit BaseURIUpdated(newBaseURI);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert ZeroAddress();
        address prev = treasury;
        treasury = newTreasury;
        _setDefaultRoyalty(newTreasury, royaltyBps);
        emit TreasuryUpdated(prev, newTreasury);
    }

    function setRoyalty(uint96 feeNumerator) external onlyOwner {
        if (feeNumerator > MAX_ROYALTY_BPS) {
            revert RoyaltyTooHigh(feeNumerator, MAX_ROYALTY_BPS);
        }
        uint96 prev = royaltyBps;
        royaltyBps = feeNumerator;
        _setDefaultRoyalty(treasury, feeNumerator);
        emit RoyaltyUpdated(prev, feeNumerator);
    }

    function withdraw() external nonReentrant {
        if (msg.sender != owner() && msg.sender != treasury) {
            revert UnauthorizedWithdrawal(msg.sender);
        }
        uint256 balance = address(this).balance;
        if (balance == 0) revert NothingToWithdraw();

        (bool sent, ) = treasury.call{value: balance}("");
        if (!sent) revert TransferFailed();

        emit TreasuryWithdrawal(treasury, balance);
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC721, ERC2981) returns (bool) {
        return super.supportsInterface(interfaceId);
    }
}
