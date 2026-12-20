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
    const [owner, treasury, alice, bob] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("MomentCrystalNFT");
    const nft = await Factory.deploy(owner.address, treasury.address, BASE_URI);
    await nft.waitForDeployment();
    return { nft, owner, treasury, alice, bob };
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

  it("returns 5% ERC-2981 royalty to treasury and supports ERC-721 + ERC-2981 interfaces", async function () {
    const { nft, treasury } = await deployFixture();
    const salePrice = ethers.parseEther("1.0");
    const [receiver, royaltyAmount] = await nft.royaltyInfo(123456, salePrice);

    expect(receiver).to.equal(treasury.address);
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

    // Royalty > 10% reverts even for owner
    await expect(nft.connect(owner).setRoyalty(1001))
      .to.be.revertedWithCustomError(nft, "RoyaltyTooHigh")
      .withArgs(1001, 1000);

    // Owner triggers withdraw -> funds go to treasury
    const treasuryBefore = await ethers.provider.getBalance(treasury.address);
    await expect(nft.connect(owner).withdraw())
      .to.emit(nft, "TreasuryWithdrawal")
      .withArgs(treasury.address, MINT_PRICE * BigInt(2));
    const treasuryAfter = await ethers.provider.getBalance(treasury.address);

    expect(treasuryAfter - treasuryBefore).to.equal(MINT_PRICE * BigInt(2));
    expect(await ethers.provider.getBalance(await nft.getAddress())).to.equal(BigInt(0));
  });
});
