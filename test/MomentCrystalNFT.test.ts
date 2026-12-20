import { expect } from "chai";
import hre from "hardhat";

const { ethers } = hre;

async function latestTimestamp(): Promise<number> {
  const block = await ethers.provider.getBlock("latest");
  if (!block) throw new Error("Missing latest block");
  return block.timestamp;
}

describe("MomentCrystalNFT", function () {
  const BASE_URI = "https://www.momentcrystal.com/api/nft/";
  const MINT_PRICE = ethers.parseEther("0.0045");

  async function deployFixture() {
    const [owner, treasury, alice, bob, community] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("MomentCrystalNFT");
    const nft = await Factory.deploy(owner.address, treasury.address, community.address, BASE_URI);
    await nft.waitForDeployment();
    return { nft, owner, treasury, alice, bob, community };
  }

  it("mints an exact second 1-of-1, marks genesis, stores provenance, and emits MomentClaimed", async function () {
    const { nft, alice } = await deployFixture();
    const latest = await latestTimestamp();
    const ts = latest - 60;
    const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("first snow midnight"));

    expect(await nft.isClaimed(ts)).to.equal(false);

    const tx = await nft.connect(alice).claim(ts, wordsHash, { value: MINT_PRICE });
    const receipt = await tx.wait();

    expect(await nft.ownerOf(ts)).to.equal(alice.address);
    expect(await nft.isClaimed(ts)).to.equal(true);
    expect(await nft.isGenesis(ts)).to.equal(true);
    expect(await nft.totalMinted()).to.equal(BigInt(1));
    expect(await nft.wordsHashes(ts)).to.equal(wordsHash);
    expect(await nft.tokenURI(ts)).to.equal(BASE_URI + ts.toString());

    const storedHash = await nft.momentHash(ts);
    expect(storedHash).to.not.equal(ethers.ZeroHash);

    await expect(tx)
      .to.emit(nft, "MomentClaimed")
      .withArgs(ts, alice.address, wordsHash, storedHash, true);
    expect(receipt?.status).to.equal(1);
  });

  it("reverts on duplicate claim of the same exact second", async function () {
    const { nft, alice, bob } = await deployFixture();
    const ts = (await latestTimestamp()) - 120;
    const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("echoes of dawn"));

    await nft.connect(alice).claim(ts, wordsHash, { value: MINT_PRICE });

    await expect(
      nft.connect(bob).claim(ts, wordsHash, { value: MINT_PRICE })
    ).to.be.revertedWithCustomError(nft, "SecondAlreadyClaimed").withArgs(ts);
  });

  it("reverts on timestamp zero or future timestamp", async function () {
    const { nft, alice } = await deployFixture();
    const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("future dream"));

    await expect(
      nft.connect(alice).claim(0, wordsHash, { value: MINT_PRICE })
    ).to.be.revertedWithCustomError(nft, "InvalidTimestamp").withArgs(0);

    const futureTs = (await latestTimestamp()) + 3600;
    await expect(
      nft.connect(alice).claim(futureTs, wordsHash, { value: MINT_PRICE })
    ).to.be.revertedWithCustomError(nft, "InvalidTimestamp").withArgs(futureTs);
  });

  it("reverts on insufficient fee and refunds excess ETH cleanly", async function () {
    const { nft, alice } = await deployFixture();
    const ts = (await latestTimestamp()) - 30;
    const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("golden hour sky"));

    const low = ethers.parseEther("0.001");
    await expect(
      nft.connect(alice).claim(ts, wordsHash, { value: low })
    ).to.be.revertedWithCustomError(nft, "InsufficientPayment").withArgs(low, MINT_PRICE);

    const overpay = ethers.parseEther("0.01");
    const balBefore = await ethers.provider.getBalance(alice.address);
    const tx = await nft.connect(alice).claim(ts, wordsHash, { value: overpay });
    const receipt = await tx.wait();
    const gasCost = (receipt!.gasUsed) * (receipt!.gasPrice);
    const balAfter = await ethers.provider.getBalance(alice.address);

    // Contract keeps exactly MINT_PRICE; excess was refunded to alice.
    expect(await ethers.provider.getBalance(await nft.getAddress())).to.equal(MINT_PRICE);
    expect(balBefore - balAfter - gasCost).to.equal(MINT_PRICE);
  });

  it("returns 5% ERC-2981 royalty to communityTreasury and supports ERC-721 + ERC-2981 interfaces", async function () {
    const { nft, community } = await deployFixture();
    const salePrice = ethers.parseEther("1.0");
    const [receiver, royaltyAmount] = await nft.royaltyInfo(123456, salePrice);

    expect(receiver).to.equal(community.address);
    expect(royaltyAmount).to.equal(ethers.parseEther("0.05"));
    // ERC-721 = 0x80ac58cd, ERC-2981 = 0x2a55205a
    expect(await nft.supportsInterface("0x80ac58cd")).to.equal(true);
    expect(await nft.supportsInterface("0x2a55205a")).to.equal(true);
  });

  it("allows standard ERC-721 transfer to a new owner", async function () {
    const { nft, alice, bob } = await deployFixture();
    const ts = (await latestTimestamp()) - 45;
    const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("quiet starlight"));

    await nft.connect(alice).claim(ts, wordsHash, { value: MINT_PRICE });
    await nft.connect(alice).transferFrom(alice.address, bob.address, ts);

    expect(await nft.ownerOf(ts)).to.equal(bob.address);
    expect(await nft.isClaimed(ts)).to.equal(true);
  });

  it("withdraws accumulated ETH strictly to treasury and restricts admin setters to owner", async function () {
    const { nft, owner, treasury, alice, bob } = await deployFixture();
    const ts1 = (await latestTimestamp()) - 90;
    const ts2 = ts1 + 1;
    const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("twin stars"));

    await nft.connect(alice).claim(ts1, wordsHash, { value: MINT_PRICE });
    await nft.connect(bob).claim(ts2, wordsHash, { value: MINT_PRICE });

    // Non-owner / non-treasury cannot withdraw
    await expect(nft.connect(alice).withdraw())
      .to.be.revertedWithCustomError(nft, "UnauthorizedWithdrawal")
      .withArgs(alice.address);

    // Non-owner cannot call admin setters
    await expect(nft.connect(alice).setMintPrice(0)).to.be.revertedWithCustomError(
      nft,
      "OwnableUnauthorizedAccount"
    );
    await expect(nft.connect(alice).setTreasury(alice.address)).to.be.revertedWithCustomError(
      nft,
      "OwnableUnauthorizedAccount"
    );
    await expect(nft.connect(alice).setBaseURI("https://evil.test/")).to.be.revertedWithCustomError(
      nft,
      "OwnableUnauthorizedAccount"
    );

    // Royalty > 5% reverts even for owner
    await expect(nft.connect(owner).setRoyalty(501))
      .to.be.revertedWithCustomError(nft, "RoyaltyTooHigh")
      .withArgs(501, 500);

    // Owner triggers withdraw -> funds go to treasury
    const treasuryBefore = await ethers.provider.getBalance(treasury.address);
    await expect(nft.connect(owner).withdraw())
      .to.emit(nft, "TreasuryWithdrawal")
      .withArgs(treasury.address, MINT_PRICE * BigInt(2));
    const treasuryAfter = await ethers.provider.getBalance(treasury.address);

    expect(treasuryAfter - treasuryBefore).to.equal(MINT_PRICE * BigInt(2));
    expect(await ethers.provider.getBalance(await nft.getAddress())).to.equal(BigInt(0));
  });
  describe("royalty hard cap (5%)", function () {
    it("exposes MAX_ROYALTY_BPS = 500 and defaults to 5%", async function () {
      const { nft } = await deployFixture();
      expect(await nft.MAX_ROYALTY_BPS()).to.equal(500n);
      expect(await nft.royaltyBps()).to.equal(500n);
    });

    it("lets the owner lower the royalty and set it to exactly 500 bps, but never above 500", async function () {
      const { nft, owner, community } = await deployFixture();

      await expect(nft.connect(owner).setRoyalty(250))
        .to.emit(nft, "RoyaltyUpdated")
        .withArgs(500, 250);
      expect(await nft.royaltyBps()).to.equal(250n);

      await nft.connect(owner).setRoyalty(500);
      expect(await nft.royaltyBps()).to.equal(500n);

      for (const bps of [501, 750, 1000, 10000]) {
        await expect(nft.connect(owner).setRoyalty(bps))
          .to.be.revertedWithCustomError(nft, "RoyaltyTooHigh")
          .withArgs(bps, 500);
      }
      expect(await nft.royaltyBps()).to.equal(500n);

      const [receiver, amount] = await nft.royaltyInfo(1, ethers.parseEther("1"));
      expect(receiver).to.equal(community.address);
      expect(amount).to.equal(ethers.parseEther("0.05"));
    });

    it("reverts setRoyalty for non-owners", async function () {
      const { nft, alice } = await deployFixture();
      await expect(nft.connect(alice).setRoyalty(100)).to.be.revertedWithCustomError(
        nft,
        "OwnableUnauthorizedAccount"
      );
    });
  });

  describe("freezeRules (BTC-style immutability)", function () {
    it("starts unfrozen", async function () {
      const { nft } = await deployFixture();
      expect(await nft.rulesFrozen()).to.equal(false);
    });

    it("emits RulesFrozen with the locked values, sets rulesFrozen, and reverts on a second call", async function () {
      const { nft, owner, treasury, community } = await deployFixture();

      await expect(nft.connect(owner).freezeRules())
        .to.emit(nft, "RulesFrozen")
        .withArgs(MINT_PRICE, BASE_URI, treasury.address, community.address, 500);
      expect(await nft.rulesFrozen()).to.equal(true);

      await expect(nft.connect(owner).freezeRules()).to.be.revertedWithCustomError(
        nft,
        "RulesAreFrozen"
      );
      expect(await nft.rulesFrozen()).to.equal(true);
    });

    it("records the values in force at freeze time (after pre-freeze tuning)", async function () {
      const { nft, owner, alice, community } = await deployFixture();
      const newPrice = ethers.parseEther("0.005");
      await nft.connect(owner).setMintPrice(newPrice);
      await nft.connect(owner).setBaseURI("ipfs://final/");
      await nft.connect(owner).setTreasury(alice.address);
      await nft.connect(owner).setRoyalty(300);

      await expect(nft.connect(owner).freezeRules())
        .to.emit(nft, "RulesFrozen")
        .withArgs(newPrice, "ipfs://final/", alice.address, community.address, 300);
    });

    it("reverts freezeRules for non-owners", async function () {
      const { nft, treasury, alice } = await deployFixture();
      await expect(nft.connect(alice).freezeRules())
        .to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount")
        .withArgs(alice.address);
      await expect(nft.connect(treasury).freezeRules())
        .to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount")
        .withArgs(treasury.address);
      expect(await nft.rulesFrozen()).to.equal(false);
    });

    it("still allows every setter before the freeze", async function () {
      const { nft, owner, alice, bob } = await deployFixture();
      await nft.connect(owner).setMintPrice(ethers.parseEther("0.01"));
      await nft.connect(owner).setBaseURI("https://example.test/");
      await nft.connect(owner).setTreasury(alice.address);
      await nft.connect(owner).setCommunityTreasury(bob.address);
      await nft.connect(owner).setRoyalty(100);
      expect(await nft.mintPrice()).to.equal(ethers.parseEther("0.01"));
      expect(await nft.baseURI()).to.equal("https://example.test/");
      expect(await nft.treasury()).to.equal(alice.address);
      expect(await nft.communityTreasury()).to.equal(bob.address);
      expect(await nft.royaltyBps()).to.equal(100n);
    });

    it("reverts every mutable setter with RulesAreFrozen once frozen", async function () {
      const { nft, owner, treasury, alice, community } = await deployFixture();
      await nft.connect(owner).freezeRules();

      await expect(nft.connect(owner).setMintPrice(0)).to.be.revertedWithCustomError(
        nft,
        "RulesAreFrozen"
      );
      await expect(
        nft.connect(owner).setBaseURI("https://evil.test/")
      ).to.be.revertedWithCustomError(nft, "RulesAreFrozen");
      await expect(nft.connect(owner).setTreasury(alice.address)).to.be.revertedWithCustomError(
        nft,
        "RulesAreFrozen"
      );
      await expect(nft.connect(owner).setRoyalty(0)).to.be.revertedWithCustomError(
        nft,
        "RulesAreFrozen"
      );
      await expect(
        nft.connect(owner).setCommunityTreasury(alice.address)
      ).to.be.revertedWithCustomError(nft, "RulesAreFrozen");
      // Royalty above the cap is also rejected by the freeze.
      await expect(nft.connect(owner).setRoyalty(501)).to.be.revertedWithCustomError(
        nft,
        "RulesAreFrozen"
      );

      // State is unchanged.
      expect(await nft.mintPrice()).to.equal(MINT_PRICE);
      expect(await nft.baseURI()).to.equal(BASE_URI);
      expect(await nft.treasury()).to.equal(treasury.address);
      expect(await nft.communityTreasury()).to.equal(community.address);
      expect(await nft.royaltyBps()).to.equal(500n);
    });

    it("locks ownership transfer and renounce once frozen", async function () {
      const { nft, owner, alice } = await deployFixture();
      await nft.connect(owner).freezeRules();

      await expect(
        nft.connect(owner).transferOwnership(alice.address)
      ).to.be.revertedWithCustomError(nft, "RulesAreFrozen");
      await expect(nft.connect(owner).renounceOwnership()).to.be.revertedWithCustomError(
        nft,
        "RulesAreFrozen"
      );
      expect(await nft.owner()).to.equal(owner.address);
    });

    it("keeps minting new seconds, Genesis marking, and duplicate-second rejection after freeze", async function () {
      const { nft, owner, alice, bob } = await deployFixture();
      const ts1 = (await latestTimestamp()) - 300;
      const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("after the freeze"));

      // Claim one second before the freeze.
      await nft.connect(alice).claim(ts1, wordsHash, { value: MINT_PRICE });
      await nft.connect(owner).freezeRules();

      // New seconds can still be claimed after the freeze.
      const ts2 = ts1 + 1;
      const tx = await nft.connect(bob).claim(ts2, wordsHash, { value: MINT_PRICE });
      await expect(tx).to.emit(nft, "MomentClaimed");
      expect(await nft.ownerOf(ts2)).to.equal(bob.address);
      expect(await nft.isGenesis(ts2)).to.equal(true);
      expect(await nft.totalMinted()).to.equal(2n);
      expect(await nft.GENESIS_EPOCH_CAP()).to.equal(10_000n);
      expect(await nft.tokenURI(ts2)).to.equal(BASE_URI + ts2.toString());

      // An already-claimed second (claimed before or after the freeze) can never be re-minted.
      await expect(
        nft.connect(bob).claim(ts1, wordsHash, { value: MINT_PRICE })
      ).to.be.revertedWithCustomError(nft, "SecondAlreadyClaimed").withArgs(ts1);
      await expect(
        nft.connect(alice).claim(ts2, wordsHash, { value: MINT_PRICE })
      ).to.be.revertedWithCustomError(nft, "SecondAlreadyClaimed").withArgs(ts2);

      // Transfers still work after the freeze; the second stays claimed.
      await nft.connect(alice).transferFrom(alice.address, bob.address, ts1);
      expect(await nft.ownerOf(ts1)).to.equal(bob.address);
      await expect(
        nft.connect(alice).claim(ts1, wordsHash, { value: MINT_PRICE })
      ).to.be.revertedWithCustomError(nft, "SecondAlreadyClaimed").withArgs(ts1);
    });

    it("withdraws to the now-immutable treasury after freeze, callable by owner or treasury", async function () {
      const { nft, owner, treasury, alice, bob } = await deployFixture();
      await nft.connect(owner).freezeRules();

      const ts = (await latestTimestamp()) - 400;
      const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("treasury after freeze"));
      await nft.connect(alice).claim(ts, wordsHash, { value: MINT_PRICE });

      // Outsiders still cannot withdraw.
      await expect(nft.connect(bob).withdraw())
        .to.be.revertedWithCustomError(nft, "UnauthorizedWithdrawal")
        .withArgs(bob.address);

      let before = await ethers.provider.getBalance(treasury.address);
      await expect(nft.connect(owner).withdraw())
        .to.emit(nft, "TreasuryWithdrawal")
        .withArgs(treasury.address, MINT_PRICE);
      expect((await ethers.provider.getBalance(treasury.address)) - before).to.equal(MINT_PRICE);

      // Treasury itself can also withdraw after the freeze.
      await nft.connect(bob).claim(ts + 1, wordsHash, { value: MINT_PRICE });
      before = await ethers.provider.getBalance(treasury.address);
      const tx = await nft.connect(treasury).withdraw();
      const receipt = await tx.wait();
      const gas = receipt!.gasUsed * receipt!.gasPrice;
      const after = await ethers.provider.getBalance(treasury.address);
      expect(after - before + gas).to.equal(MINT_PRICE);
      expect(await ethers.provider.getBalance(await nft.getAddress())).to.equal(0n);

      // Royalty receiver remains the locked communityTreasury.
      const [, , , , communitySigner] = await ethers.getSigners();
      const [receiver, amount] = await nft.royaltyInfo(ts, ethers.parseEther("1"));
      expect(receiver).to.equal(communitySigner.address);
      expect(amount).to.equal(ethers.parseEther("0.05"));
    });

    it("exposes no admin mint, burn, or pause functions", async function () {
      const { nft } = await deployFixture();
      const names = nft.interface.fragments
        .filter((f) => f.type === "function")
        .map((f) => (f as { name: string }).name.toLowerCase());
      for (const forbidden of ["mint", "ownermint", "adminmint", "safemint", "burn", "pause", "unpause", "unfreezerules", "unfreeze"]) {
        expect(names).to.not.include(forbidden);
      }
    });
  });

  describe("communityTreasury split (ERC-2981 royalty receiver)", function () {
    it("stores communityTreasury separately from treasury at deployment", async function () {
      const { nft, treasury, community } = await deployFixture();
      expect(community.address).to.not.equal(treasury.address);
      expect(await nft.treasury()).to.equal(treasury.address);
      expect(await nft.communityTreasury()).to.equal(community.address);
    });

    it("constructor rejects a zero communityTreasury", async function () {
      const [owner, treasury] = await ethers.getSigners();
      const Factory = await ethers.getContractFactory("MomentCrystalNFT");
      await expect(
        Factory.deploy(owner.address, treasury.address, ethers.ZeroAddress, BASE_URI)
      ).to.be.revertedWithCustomError(Factory, "ZeroAddress");
    });

    it("royaltyInfo returns communityTreasury, distinct from treasury", async function () {
      const { nft, treasury, community } = await deployFixture();
      const [receiver, amount] = await nft.royaltyInfo(42, ethers.parseEther("2"));
      expect(receiver).to.equal(community.address);
      expect(receiver).to.not.equal(treasury.address);
      expect(amount).to.equal(ethers.parseEther("0.1"));
    });

    it("setTreasury changes the withdraw() recipient without changing the royaltyInfo receiver", async function () {
      const { nft, owner, treasury, alice, bob, community } = await deployFixture();
      const ts = (await latestTimestamp()) - 500;
      const wordsHash = ethers.keccak256(ethers.toUtf8Bytes("split treasuries"));
      await nft.connect(alice).claim(ts, wordsHash, { value: MINT_PRICE });

      await expect(nft.connect(owner).setTreasury(bob.address))
        .to.emit(nft, "TreasuryUpdated")
        .withArgs(treasury.address, bob.address);
      expect(await nft.treasury()).to.equal(bob.address);
      expect(await nft.communityTreasury()).to.equal(community.address);

      const [receiver] = await nft.royaltyInfo(ts, ethers.parseEther("1"));
      expect(receiver).to.equal(community.address);

      // withdraw() now pays the new primary treasury, not the old one or communityTreasury.
      const oldBefore = await ethers.provider.getBalance(treasury.address);
      const communityBefore = await ethers.provider.getBalance(community.address);
      const newBefore = await ethers.provider.getBalance(bob.address);
      await expect(nft.connect(owner).withdraw())
        .to.emit(nft, "TreasuryWithdrawal")
        .withArgs(bob.address, MINT_PRICE);
      expect((await ethers.provider.getBalance(bob.address)) - newBefore).to.equal(MINT_PRICE);
      expect(await ethers.provider.getBalance(treasury.address)).to.equal(oldBefore);
      expect(await ethers.provider.getBalance(community.address)).to.equal(communityBefore);
    });

    it("setCommunityTreasury changes the royaltyInfo receiver without changing treasury", async function () {
      const { nft, owner, treasury, alice, bob, community } = await deployFixture();

      await expect(nft.connect(owner).setCommunityTreasury(bob.address))
        .to.emit(nft, "CommunityTreasuryUpdated")
        .withArgs(community.address, bob.address);
      expect(await nft.communityTreasury()).to.equal(bob.address);
      expect(await nft.treasury()).to.equal(treasury.address);

      const [receiver, amount] = await nft.royaltyInfo(7, ethers.parseEther("1"));
      expect(receiver).to.equal(bob.address);
      expect(amount).to.equal(ethers.parseEther("0.05"));

      // withdraw() still pays the unchanged primary treasury.
      const ts = (await latestTimestamp()) - 600;
      await nft.connect(alice).claim(ts, ethers.keccak256(ethers.toUtf8Bytes("still treasury")), { value: MINT_PRICE });
      const before = await ethers.provider.getBalance(treasury.address);
      await expect(nft.connect(owner).withdraw())
        .to.emit(nft, "TreasuryWithdrawal")
        .withArgs(treasury.address, MINT_PRICE);
      expect((await ethers.provider.getBalance(treasury.address)) - before).to.equal(MINT_PRICE);
    });

    it("setCommunityTreasury rejects zero address and non-owners", async function () {
      const { nft, owner, alice, community } = await deployFixture();
      await expect(nft.connect(owner).setCommunityTreasury(ethers.ZeroAddress))
        .to.be.revertedWithCustomError(nft, "ZeroAddress");
      await expect(nft.connect(alice).setCommunityTreasury(alice.address))
        .to.be.revertedWithCustomError(nft, "OwnableUnauthorizedAccount")
        .withArgs(alice.address);
      expect(await nft.communityTreasury()).to.equal(community.address);
    });

    it("setRoyalty preserves communityTreasury as the royalty receiver", async function () {
      const { nft, owner, treasury, community } = await deployFixture();
      await nft.connect(owner).setRoyalty(250);
      let [receiver, amount] = await nft.royaltyInfo(9, ethers.parseEther("1"));
      expect(receiver).to.equal(community.address);
      expect(amount).to.equal(ethers.parseEther("0.025"));

      // Also after the community treasury was changed.
      await nft.connect(owner).setCommunityTreasury(treasury.address);
      await nft.connect(owner).setCommunityTreasury(community.address);
      await nft.connect(owner).setRoyalty(400);
      [receiver, amount] = await nft.royaltyInfo(9, ethers.parseEther("1"));
      expect(receiver).to.equal(community.address);
      expect(amount).to.equal(ethers.parseEther("0.04"));
    });

    it("freezeRules emits communityTreasury in RulesFrozen and locks setCommunityTreasury", async function () {
      const { nft, owner, treasury, alice, bob, community } = await deployFixture();
      await nft.connect(owner).setCommunityTreasury(bob.address);

      await expect(nft.connect(owner).freezeRules())
        .to.emit(nft, "RulesFrozen")
        .withArgs(MINT_PRICE, BASE_URI, treasury.address, bob.address, 500);

      await expect(nft.connect(owner).setCommunityTreasury(alice.address))
        .to.be.revertedWithCustomError(nft, "RulesAreFrozen");
      expect(await nft.communityTreasury()).to.equal(bob.address);
      const [receiver] = await nft.royaltyInfo(1, ethers.parseEther("1"));
      expect(receiver).to.equal(bob.address);
      expect(community.address).to.not.equal(bob.address);
    });
  });
});
