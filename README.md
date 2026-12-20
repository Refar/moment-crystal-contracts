# Moment Crystal — Smart Contracts

Open, auditable Solidity contracts for [Moment Crystal](https://www.momentcrystal.com), a project that seals moments in time as 1-of-1 crystals on Base.

- Website: https://www.momentcrystal.com
- Community: https://www.reddit.com/r/MomentCrystal/

This repository contains **only** the smart contracts, their contract tests, and documentation. Anyone can read the rules that govern ownership, scarcity, pricing, royalties, and provenance before interacting with them.

## Contents

| File | Description |
| --- | --- |
| [`contracts/MomentCrystalNFT.sol`](contracts/MomentCrystalNFT.sol) | ERC-721 + ERC-2981 collection: one token per exact Unix second. |
| [`contracts/ChronovoreOracle.sol`](contracts/ChronovoreOracle.sol) | Commit–reveal oracle that anchors crystal seals on Base Mainnet. |
| [`test/MomentCrystalNFT.test.ts`](test/MomentCrystalNFT.test.ts) | Hardhat + Chai tests for `MomentCrystalNFT`. |
| [`LICENSE`](LICENSE) | MIT License. |

## `MomentCrystalNFT.sol`

`pragma solidity ^0.8.24`. Built on OpenZeppelin Contracts v5 (`ERC721`, `ERC2981`, `Ownable`, `ReentrancyGuard`, `Strings`). Token name `Moment Crystal`, symbol `MCRYSTAL`.

**Status:** ready for Base Mainnet (chain ID 8453) deployment and BaseScan verification. It is not deployed yet; the deployed address will be published here and on the website once deployment and verification are complete.

### Rules

- **1-of-1 per exact Unix second.** `claim(uint256 timestampSec, bytes32 wordsHash)` mints a token whose `tokenId` is the Unix timestamp in seconds. The timestamp must be at least `1` and no later than `block.timestamp`; a second that has already been claimed reverts with `SecondAlreadyClaimed`.
- **Genesis Epoch cap.** `GENESIS_EPOCH_CAP = 10_000`. The first 10,000 tokens minted are marked in `isGenesis`. This flag marks Genesis status only; it does not stop minting after 10,000 tokens.
- **Mint price.** `DEFAULT_MINT_PRICE = 0.0045 ether`. Underpayment reverts with `InsufficientPayment`; any overpayment is refunded to the caller in the same transaction.
- **Privacy-preserving words.** Only `wordsHash`, the Keccak-256 hash of the moment's words, is submitted and stored (`wordsHashes`). The words themselves are never written on-chain by this contract.
- **Provenance hash.** `momentHash[tokenId] = keccak256(abi.encodePacked(timestampSec, wordsHash, block.prevrandao, msg.sender, block.number))`.
- **Resale royalty.** `DEFAULT_ROYALTY_BPS = 500` (5%) under ERC-2981, paid to `communityTreasury`. The owner can change it with `setRoyalty` until the rules are frozen, but never above `MAX_ROYALTY_BPS = 500` (5%). The royalty can therefore only stay at or be lowered below its 5% default.
- **Treasury and withdrawals.** `withdraw()` can be called by the owner or the treasury and always sends the full contract balance (primary mint proceeds) to `treasury`.
- **Metadata.** `tokenURI(tokenId)` returns the base URI concatenated with the token ID.
- **Constructor.** `constructor(address initialOwner, address treasury_, address _communityTreasury, string baseURI_)`. It reverts with `ZeroAddress` if `treasury_` or `_communityTreasury` is the zero address.

### Two treasuries: `treasury` and `communityTreasury`

Primary mint proceeds and resale royalties go to separate addresses:

| | `treasury` | `communityTreasury` |
| --- | --- | --- |
| Receives | Primary mint proceeds (ETH paid through `claim`) | 100% of the collected 5% ERC-2981 resale royalties, for transparent contributor grants and bounties |
| Paid out by | `withdraw()`, which always sends the contract balance to `treasury` | Marketplaces that honour ERC-2981 pay the royalty directly to the receiver returned by `royaltyInfo` |
| Changed by | `setTreasury(address newTreasury)` (does not change the royalty receiver) | `setCommunityTreasury(address newCommunityTreasury)` (does not change `treasury`) |

The two addresses can be the same or different. `setRoyalty` changes only the royalty percentage and keeps `communityTreasury` as the receiver.

### Rule freezing: `freezeRules()`

The contract has a permanent, one-way lock for its configurable rules:

- `bool public rulesFrozen` starts as `false`.
- `freezeRules()` can be called **only by the owner**, and **only once**. It sets `rulesFrozen = true` and emits `RulesFrozen(uint256 mintPrice, string baseTokenURI, address treasury, address communityTreasury, uint96 royaltyBps)` with the values in force at that moment. A second call reverts with `RulesAreFrozen`. There is no unfreeze function.
- Once `rulesFrozen` is `true`, `setMintPrice`, `setBaseURI`, `setTreasury`, `setCommunityTreasury`, `setRoyalty`, `transferOwnership` and `renounceOwnership` all revert with `RulesAreFrozen`. From then on the mint price, metadata base URI, treasury, community treasury, royalty and owner address are fixed forever.
- These keep working after the freeze: `claim` (minting new seconds, including Genesis marking), ERC-721 transfers and approvals, and `withdraw()`, which still sends the full contract balance strictly to the now-immutable `treasury`.

Note: `rulesFrozen` is `false` at deployment. The lock only takes effect when the owner actually calls `freezeRules()`.

### Admin functions (owner only)

| Function | Effect | After `freezeRules()` |
| --- | --- | --- |
| `setMintPrice(uint256 newPrice)` | Changes the mint price. | Blocked |
| `setBaseURI(string newBaseURI)` | Changes the metadata base URI. | Blocked |
| `setTreasury(address newTreasury)` | Changes `treasury`, the recipient of primary mint proceeds and of `withdraw()`. Does not change the royalty receiver. | Blocked |
| `setCommunityTreasury(address newCommunityTreasury)` | Changes `communityTreasury`, the ERC-2981 resale royalty receiver. Does not change `treasury`. Rejects the zero address. | Blocked |
| `setRoyalty(uint96 feeNumerator)` | Changes the royalty, capped at 5% (500 bps). | Blocked |
| `freezeRules()` | Permanently locks every rule listed above, plus ownership. Can only succeed once. | Reverts (`RulesAreFrozen`) |
| `transferOwnership(address newOwner)` | Transfers contract ownership (inherited from OpenZeppelin `Ownable`). | Blocked |
| `renounceOwnership()` | Renounces contract ownership (inherited from OpenZeppelin `Ownable`). | Blocked |

Intended owner and treasury at deployment: `0xB32293bD69c18634693BC1dC304077a8DD4b41a8`.

`withdraw()` is callable by the owner or the treasury, is not an owner-only setter, and keeps working after the freeze.

These owner powers are part of the contract and are listed here so collectors can evaluate them. Until `freezeRules()` is called, the owner can still change them; after it is called, none of them can change. Each change emits an event (`MintPriceUpdated`, `BaseURIUpdated`, `TreasuryUpdated`, `CommunityTreasuryUpdated`, `RoyaltyUpdated`), so it is publicly visible on-chain.

### Events

`MomentClaimed`, `MintPriceUpdated`, `TreasuryUpdated`, `CommunityTreasuryUpdated`, `RoyaltyUpdated`, `BaseURIUpdated`, `TreasuryWithdrawal`, `RulesFrozen`, plus OpenZeppelin `OwnershipTransferred`.

## `ChronovoreOracle.sol`

`pragma solidity ^0.8.19`. No external dependencies.

**Deployed on Base Mainnet:** [`0x537A54b875345dB81E1cD625483FEb9154e59b6B`](https://basescan.org/address/0x537A54b875345dB81E1cD625483FEb9154e59b6B#code) (source verified on BaseScan, compiler v0.8.19).

A commit–reveal contract. The oracle first records a commitment for a crystal ID, and later reveals the values behind it so anyone can check that the revealed values match what was committed.

| Function | Access | Behaviour |
| --- | --- | --- |
| `sealCommit(string crystalId, bytes32 commitHash)` | oracle only | Stores `commitHash` for `crystalId`; reverts if that ID is already sealed. Emits `CrystalSealed`. |
| `revealRC(string crystalId, uint256 rc, string nonce)` | oracle only | Requires the ID to be sealed and not yet revealed, and requires `keccak256(abi.encodePacked(rc, nonce, crystalId))` to equal the stored commitment. Stores `rc` and `nonce`. Emits `CrystalRevealed`. |
| `verify(string crystalId, uint256 rc, string nonce)` | anyone (view) | Returns whether `keccak256(abi.encodePacked(rc, nonce, crystalId))` matches the stored commitment. |
| `setOracle(address newOracle)` | owner only | Changes the oracle address. |

State: `oracle`, `owner`, and the mappings `sealedCommits`, `revealed`, `revealedRC`, `revealedNonce`. The constructor sets both `owner` and `oracle` to the deployer. Note that `owner` cannot be transferred in this contract.

## Security model

- **Immutability guarantees.**
  - **One token per second, forever.** A claimed second can never be minted again: `claim` reverts with `SecondAlreadyClaimed` if the token already exists, and the contract has no burn function that could free it.
  - **No admin mint.** The only way a token comes into existence is a public `claim` paid at the mint price.
  - **No pause.** There is no pause or unpause function, so claiming cannot be halted by an admin.
  - **Royalty never above 5%.** `MAX_ROYALTY_BPS = 500` is a constant enforced even before freezing.
  - **One-way freeze.** After `freezeRules()`, mint price, base URI, treasury, community treasury, royalty and ownership are permanently locked; claiming, transfers and treasury withdrawals continue.
  - **Withdrawals only to the treasury.** `withdraw()` always pays `treasury`, never the caller.
  - **Not upgradeable.** The contract is a plain deployment with no proxy, so its code cannot be swapped.
  - **Honest limits.** `GENESIS_EPOCH_CAP = 10_000` marks the first 10,000 tokens as Genesis; it does **not** cap total supply. Until the owner calls `freezeRules()`, the owner can still change the mint price, base URI, treasury, community treasury and royalty (royalty at most 5%).
- **Rules and provenance are public.** Scarcity (one token per second), pricing, royalties, treasury flows, and provenance hashes are enforced by contract code and recorded on Base. Publishing the source lets anyone check those rules independently and compare them with the verified bytecode on BaseScan, rather than trusting claims made off-chain.
- **The 3D optical renderer stays server-side.** The renderer that produces a crystal's visual is not part of this repository and is not published. Keeping it private prevents third parties from generating look-alike crystal images that could be passed off as genuine Moment Crystal artwork. Ownership and provenance are proven by the on-chain token and its stored hashes, not by possession of an image.
- **No secrets in this repository.** It contains no private keys, environment files, or API credentials, and none are needed to read or audit the contracts.

## Tests

`test/MomentCrystalNFT.test.ts` is a Hardhat + Chai test suite covering: 1-of-1 minting and Genesis marking, duplicate-second rejection, zero/future timestamp rejection, underpayment and excess refunds, the 5% ERC-2981 royalty and interface support, ERC-721 transfers, and treasury-only withdrawals plus owner-only admin setters, the 5% hard royalty cap, and the one-way `freezeRules()` lock (event and state, second-call and non-owner rejection, every setter plus ownership transfer/renounce blocked after freezing, and minting, Genesis marking, duplicate-second rejection and treasury withdrawals still working after freezing). the split between `treasury` (primary mints) and `communityTreasury` (ERC-2981 royalty receiver), including zero-address rejection, independent updates, and `setCommunityTreasury` being locked by `freezeRules()`. The suite has 28 tests.

The tests depend on OpenZeppelin Contracts v5 and the Hardhat toolbox, which are not vendored here. To run them, place the files in a Hardhat project with `@openzeppelin/contracts` ^5.6 and `@nomicfoundation/hardhat-toolbox` installed, using Solidity 0.8.26 (the private build compiles with the optimizer enabled, 200 runs, EVM version `cancun`).

## License

[MIT](LICENSE) © 2026 Refar Rahat / Moment Crystal
