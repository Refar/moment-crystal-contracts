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
 * @dev BTC-style immutability: the owner may call `freezeRules()` exactly once.
 *      After that, mint price, base URI, treasury, community treasury and
 *      royalty are permanently locked. Claiming, Genesis marking, transfers and treasury withdrawals
 *      keep working after the freeze. There is no unfreeze, admin mint, burn
 *      or pause.
 */
contract MomentCrystalNFT is ERC721, ERC2981, Ownable, ReentrancyGuard {
    using Strings for uint256;

    uint256 public constant GENESIS_EPOCH_CAP = 10_000;
    uint96 public constant MAX_ROYALTY_BPS = 500; // 5% hard cap for collector trust
    uint96 public constant DEFAULT_ROYALTY_BPS = 500; // 5% ERC-2981 resale royalty
    uint256 public constant DEFAULT_MINT_PRICE = 0.0045 ether;

    uint256 public mintPrice;
    uint256 public totalMinted;
    /// @notice Receives primary mint proceeds via `withdraw()`.
    address public treasury;
    /// @notice ERC-2981 resale royalty receiver (contributor grants and bounties).
    address public communityTreasury;
    uint96 public royaltyBps;
    string private _baseTokenURI;

    /// @notice True once the owner has permanently frozen all mutable rules.
    bool public rulesFrozen;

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
    event CommunityTreasuryUpdated(
        address indexed previousCommunityTreasury,
        address indexed newCommunityTreasury
    );
    event RoyaltyUpdated(uint96 previousBps, uint96 newBps);
    event BaseURIUpdated(string newBaseURI);
    event TreasuryWithdrawal(address indexed treasury, uint256 amount);
    /// @notice Emitted once, when the rules are permanently frozen at these values.
    event RulesFrozen(
        uint256 mintPrice,
        string baseTokenURI,
        address treasury,
        address communityTreasury,
        uint96 royaltyBps
    );

    error InvalidTimestamp(uint256 timestampSec);
    error SecondAlreadyClaimed(uint256 timestampSec);
    error InsufficientPayment(uint256 sent, uint256 required);
    error ZeroAddress();
    error RoyaltyTooHigh(uint96 requestedBps, uint96 maxBps);
    error UnauthorizedWithdrawal(address caller);
    error NothingToWithdraw();
    error TransferFailed();
    error RefundFailed();
    error RulesAreFrozen();

    modifier whenRulesNotFrozen() {
        if (rulesFrozen) revert RulesAreFrozen();
        _;
    }

    constructor(
        address initialOwner,
        address treasury_,
        address _communityTreasury,
        string memory baseURI_
    ) ERC721("Moment Crystal", "MCRYSTAL") Ownable(initialOwner) {
        if (treasury_ == address(0)) revert ZeroAddress();
        if (_communityTreasury == address(0)) revert ZeroAddress();
        treasury = treasury_;
        communityTreasury = _communityTreasury;
        mintPrice = DEFAULT_MINT_PRICE;
        royaltyBps = DEFAULT_ROYALTY_BPS;
        _baseTokenURI = baseURI_;
        _setDefaultRoyalty(_communityTreasury, DEFAULT_ROYALTY_BPS);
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

    /**
     * @notice Permanently and irreversibly lock mint price, base URI, treasury,
     *         community treasury and royalty.
     * @dev One-way: can only succeed once. Ownership transfer/renounce is also locked
     *      by the freeze. `claim`, transfers and `withdraw` (to the locked treasury)
     *      continue to work.
     */
    function freezeRules() external onlyOwner whenRulesNotFrozen {
        rulesFrozen = true;
        emit RulesFrozen(mintPrice, _baseTokenURI, treasury, communityTreasury, royaltyBps);
    }

    function setMintPrice(uint256 newPrice) external onlyOwner whenRulesNotFrozen {
        uint256 prev = mintPrice;
        mintPrice = newPrice;
        emit MintPriceUpdated(prev, newPrice);
    }

    function setBaseURI(string calldata newBaseURI) external onlyOwner whenRulesNotFrozen {
        _baseTokenURI = newBaseURI;
        emit BaseURIUpdated(newBaseURI);
    }

    /// @notice Update the primary mint proceeds recipient. Does not change the royalty receiver.
    function setTreasury(address newTreasury) external onlyOwner whenRulesNotFrozen {
        if (newTreasury == address(0)) revert ZeroAddress();
        address prev = treasury;
        treasury = newTreasury;
        emit TreasuryUpdated(prev, newTreasury);
    }

    /// @notice Update the ERC-2981 resale royalty receiver. Does not change `treasury`.
    function setCommunityTreasury(address newCommunityTreasury) external onlyOwner whenRulesNotFrozen {
        if (newCommunityTreasury == address(0)) revert ZeroAddress();
        address prev = communityTreasury;
        communityTreasury = newCommunityTreasury;
        _setDefaultRoyalty(newCommunityTreasury, royaltyBps);
        emit CommunityTreasuryUpdated(prev, newCommunityTreasury);
    }

    function setRoyalty(uint96 feeNumerator) external onlyOwner whenRulesNotFrozen {
        if (feeNumerator > MAX_ROYALTY_BPS) {
            revert RoyaltyTooHigh(feeNumerator, MAX_ROYALTY_BPS);
        }
        uint96 prev = royaltyBps;
        royaltyBps = feeNumerator;
        _setDefaultRoyalty(communityTreasury, feeNumerator);
        emit RoyaltyUpdated(prev, feeNumerator);
    }

    /**
     * @notice Send the full contract balance to `treasury`. Works after `freezeRules()`.
     */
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

    /// @dev After the freeze, ownership itself is locked so no future owner change is possible.
    function transferOwnership(address newOwner) public override onlyOwner whenRulesNotFrozen {
        super.transferOwnership(newOwner);
    }

    /// @dev After the freeze, ownership cannot be renounced.
    function renounceOwnership() public override onlyOwner whenRulesNotFrozen {
        super.renounceOwnership();
    }

    function supportsInterface(bytes4 interfaceId) public view override(ERC721, ERC2981) returns (bool) {
        return super.supportsInterface(interfaceId);
    }
}
