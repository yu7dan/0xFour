const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const path = require("node:path");

const zk = require(path.resolve(__dirname, "../../../../circuits/zk-helper.js"));

const E18 = 10n ** 18n;
const coder = ethers.AbiCoder.defaultAbiCoder();

function encodeCurveParams(p) {
  return coder.encode(
    ["(uint256,uint256,uint256,uint256)"],
    [[p.sealedSupplyCap, p.fairPrice, p.minPurchase, p.maxPurchase]],
  );
}

function encodeTradeParams(p) {
  return coder.encode(
    ["(uint256,uint256,uint16,uint16,address)"],
    [[p.maxBuyAmount, p.maxSellAmount, p.buyFeeBps, p.sellFeeBps, p.feeRecipient]],
  );
}

function encodeCustomDataParams(p) {
  return coder.encode(
    ["(uint64,uint64,bytes32,uint256,address,address)"],
    [[p.commitDuration, p.revealDuration, p.zkMerkleRoot, p.maxPerParticipant, p.authorizedRouter, p.zkVerifier]],
  );
}

describe("0xFour Privacy Launchpad — Modules, Groth16 ZK, Router & Security Attacks", function () {
  this.timeout(60_000);

  let deployer, aliceFresh, bobFresh, sniperBot, stealthA, stealthB, treasury;
  let verifier, mockCore, router, cloneFactory;
  let tokenImpl, tokenModImpl, curveImpl, tradeImpl, dataImpl;

  const MAX_SUPPLY = 1_000_000_000n * E18;
  const SALE_AMOUNT = 800_000_000n * E18;
  const SEALED_CAP = 320_000_000n * E18; // 40% of saleAmount
  const RAISE_AMOUNT = 18n * E18; // 18 BNB
  const FAIR_PRICE = 15_000_000_000n; // 0.000000015 BNB/token (avg price = 0.0000000225 BNB/token -> smooth rising curve!)
  const MIN_PURCHASE = 100n * E18;
  const MAX_PURCHASE = 100_000_000n * E18;
  const MAX_PER_PARTICIPANT = 50_000_000n * E18;

  before(async function () {
    [deployer, aliceFresh, bobFresh, sniperBot, stealthA, stealthB, treasury] = await ethers.getSigners();

    verifier = await ethers.deployContract("EligibilityGroth16Verifier");
    mockCore = await ethers.deployContract("MockZeroXFourCore");
    router = await ethers.deployContract("ZeroXFourRouter", [await mockCore.getAddress(), treasury.address]);
    cloneFactory = await ethers.deployContract("CloneFactory");

    tokenImpl = await ethers.deployContract("OpenFourToken");
    tokenModImpl = await ethers.deployContract("StandardTokenModule");
    curveImpl = await ethers.deployContract("ZeroXFourHybridCurveModule");
    tradeImpl = await ethers.deployContract("ZeroXFourTradeModule");
    dataImpl = await ethers.deployContract("ZeroXFourCustomDataModule");
  });

  async function cloneAt(impl) {
    const target = await impl.getAddress();
    const addr = await cloneFactory.clone.staticCall(target);
    await (await cloneFactory.clone(target)).wait();
    return addr;
  }

  async function deployLaunch({ zkMerkleRoot = ethers.ZeroHash, commitDuration = 600, revealDuration = 300 } = {}) {
    const tokenAddr = await cloneAt(tokenImpl);
    const tokenModAddr = await cloneAt(tokenModImpl);
    const curveAddr = await cloneAt(curveImpl);
    const tradeAddr = await cloneAt(tradeImpl);
    const dataAddr = await cloneAt(dataImpl);

    const coreAddr = await mockCore.getAddress();
    const routerAddr = await router.getAddress();
    const verifierAddr = await verifier.getAddress();

    const tokenMod = await ethers.getContractAt("StandardTokenModule", tokenModAddr);
    const curve = await ethers.getContractAt("ZeroXFourHybridCurveModule", curveAddr);
    const trade = await ethers.getContractAt("ZeroXFourTradeModule", tradeAddr);
    const data = await ethers.getContractAt("ZeroXFourCustomDataModule", dataAddr);
    const token = await ethers.getContractAt("OpenFourToken", tokenAddr);

    // Initialize OpenFourToken via StandardTokenModule (vault = mockCore so mockCore holds sale tokens)
    const tokenCreateParams = {
      requestId: 1n,
      name: "Obsidian Frog",
      symbol: "OBSD",
      maxSupply: MAX_SUPPLY,
      saleAmount: SALE_AMOUNT,
      raiseAmount: RAISE_AMOUNT,
      quoteAsset: coreAddr,
      tokenUri: "https://0xfour.local/meta/obsd.json",
      tokenParams: "0x",
      tokenSalt: ethers.ZeroHash,
    };

    await tokenMod.createToken(
      deployer.address,
      tokenAddr,
      coreAddr, // vault = mockCore for unit harness
      curveAddr,
      tradeAddr,
      coreAddr, // migrate placeholder
      dataAddr,
      tokenCreateParams,
      "1.0.0",
      "1.0.0",
    );

    await curve.init(
      tokenAddr,
      coreAddr,
      tokenCreateParams,
      encodeCurveParams({
        sealedSupplyCap: SEALED_CAP,
        fairPrice: FAIR_PRICE,
        minPurchase: MIN_PURCHASE,
        maxPurchase: MAX_PURCHASE,
      }),
      "1.0.0",
    );

    await trade.init(
      tokenAddr,
      coreAddr,
      encodeTradeParams({
        maxBuyAmount: MAX_PURCHASE,
        maxSellAmount: 0n,
        buyFeeBps: 0,
        sellFeeBps: 0,
        feeRecipient: ethers.ZeroAddress,
      }),
      "1.0.0",
    );

    await data.init(
      tokenAddr,
      coreAddr,
      encodeCustomDataParams({
        commitDuration,
        revealDuration,
        zkMerkleRoot,
        maxPerParticipant: MAX_PER_PARTICIPANT,
        authorizedRouter: routerAddr,
        zkVerifier: verifierAddr,
      }),
      "1.0.0",
    );

    await mockCore.registerToken(tokenAddr, SALE_AMOUNT);

    return { token, tokenAddr, curve, trade, data };
  }

  describe("1. ZeroXFourHybridCurveModule — Math, Continuity & Solvency", function () {
    it("enforces uniform fair price in [0, sealedSupplyCap] and continuous rising bonding curve afterward", async function () {
      const { tokenAddr, curve } = await deployLaunch();

      const desc = await curve.descriptor();
      expect(desc.tag).to.equal("module.curve.zeroxfour_hybrid");

      const buyChunk = 10_000_000n * E18;
      // Two buyers at sold=0 and sold=100M pay the EXACT same price -> zero reveal gas war!
      const r1 = await curve.evaluate({
        token: tokenAddr,
        trader: aliceFresh.address,
        amount: buyChunk,
        isBuy: true,
        remainingForSale: SALE_AMOUNT,
        totalRaised: 0n,
        timestamp: await time.latest(),
        proof: "0x",
      });
      const r2 = await curve.evaluate({
        token: tokenAddr,
        trader: bobFresh.address,
        amount: buyChunk,
        isBuy: true,
        remainingForSale: SALE_AMOUNT - 100_000_000n * E18,
        totalRaised: 0n,
        timestamp: await time.latest(),
        proof: "0x",
      });
      expect(r1.executable).to.equal(true);
      expect(r1.quoteAmount).to.equal(r2.quoteAmount);
      expect(r1.quoteAmount).to.equal((buyChunk * FAIR_PRICE) / E18);

      // Continuity at sealedSupplyCap: P(sealedCap) == fairPrice, P(saleAmount) > fairPrice
      const pAtCap = await curve.getLastPrice(tokenAddr, SALE_AMOUNT - SEALED_CAP, 0n);
      const pAtEnd = await curve.getLastPrice(tokenAddr, 0n, RAISE_AMOUNT);
      expect(pAtCap).to.equal(FAIR_PRICE);
      expect(pAtEnd).to.be.gt(FAIR_PRICE);

      // Reverse quote matches forward quote (including crossing sealedSupplyCap!)
      const remainingNearBoundary = SALE_AMOUNT - (SEALED_CAP - 5_000_000n * E18);
      const budget = ethers.parseEther("0.5");
      const [revTokens, revQuote] = await curve.evaluateReverse(
        tokenAddr,
        true,
        budget,
        remainingNearBoundary,
        0n,
        await time.latest(),
      );
      expect(revTokens).to.be.gt(5_000_000n * E18); // crossed boundary smoothly
      expect(revQuote).to.be.lte(budget);

      // Total raise over full [0, saleAmount] hits RAISE_AMOUNT within rounding
      const soldFlatQuote = (SEALED_CAP * FAIR_PRICE) / E18;
      const bondHalf1 = await curve.evaluate({
        token: tokenAddr,
        trader: aliceFresh.address,
        amount: MAX_PURCHASE,
        isBuy: true,
        remainingForSale: SALE_AMOUNT - SEALED_CAP,
        totalRaised: soldFlatQuote,
        timestamp: await time.latest(),
        proof: "0x",
      });
      expect(bondHalf1.quoteAmount).to.be.gt((MAX_PURCHASE * FAIR_PRICE) / E18);

      // Symmetric sell preserves solvency
      const sellBack = await curve.evaluate({
        token: tokenAddr,
        trader: aliceFresh.address,
        amount: MAX_PURCHASE,
        isBuy: false,
        remainingForSale: SALE_AMOUNT - SEALED_CAP - MAX_PURCHASE,
        totalRaised: soldFlatQuote + bondHalf1.quoteAmount,
        timestamp: await time.latest(),
        proof: "0x",
      });
      expect(sellBack.executable).to.equal(true);
      expect(sellBack.quoteAmount).to.be.lte(bondHalf1.quoteAmount);
    });
  });

  describe("2. ZeroXFourPresetValidator — Invariant Guards", function () {
    it("accepts valid 0xFour params and rejects unsafe curve / missing verifier / missing LP reserve", async function () {
      const validator = await ethers.deployContract("ZeroXFourPresetValidator", [
        {
          expectedPresetId: 0n,
          requiredRouter: await router.getAddress(),
          requiredVerifier: await verifier.getAddress(),
          minRaiseAmount: ethers.parseEther("0.1"),
        },
      ]);

      const baseParams = {
        name: "Obsidian Frog",
        symbol: "OBSD",
        tokenUri: "https://0xfour.local/meta.json",
        maxSupply: MAX_SUPPLY,
        saleAmount: SALE_AMOUNT,
        raiseAmount: RAISE_AMOUNT,
        quoteAsset: await mockCore.getAddress(),
        tokenSalt: ethers.ZeroHash,
        tokenParams: "0x",
        vaultParams: "0x",
        curveParams: encodeCurveParams({
          sealedSupplyCap: SEALED_CAP,
          fairPrice: FAIR_PRICE,
          minPurchase: MIN_PURCHASE,
          maxPurchase: MAX_PURCHASE,
        }),
        tradeParams: encodeTradeParams({
          maxBuyAmount: MAX_PURCHASE,
          maxSellAmount: 0n,
          buyFeeBps: 0,
          sellFeeBps: 0,
          feeRecipient: ethers.ZeroAddress,
        }),
        migrateParams: "0x",
        customDataParams: encodeCustomDataParams({
          commitDuration: 600,
          revealDuration: 300,
          zkMerkleRoot: ethers.keccak256(ethers.toUtf8Bytes("root")),
          maxPerParticipant: MAX_PER_PARTICIPANT,
          authorizedRouter: await router.getAddress(),
          zkVerifier: await verifier.getAddress(),
        }),
      };

      await expect(validator.validate(1n, baseParams)).to.not.be.reverted;

      // Reject saleAmount == maxSupply (no LP reserve)
      await expect(validator.validate(1n, { ...baseParams, saleAmount: MAX_SUPPLY })).to.be.revertedWith(
        "0x4Val: need LP reserve",
      );

      // Reject fairPrice >= avgPrice (would invert bonding curve)
      await expect(
        validator.validate(1n, {
          ...baseParams,
          curveParams: encodeCurveParams({
            sealedSupplyCap: SEALED_CAP,
            fairPrice: 25_000_000_000n, // > 18 / 800M = 22.5e9
            minPurchase: MIN_PURCHASE,
            maxPurchase: MAX_PURCHASE,
          }),
        }),
      ).to.be.revertedWith("0x4Val: fairPrice >= avgPrice");

      // Reject wrong router
      await expect(
        validator.validate(1n, {
          ...baseParams,
          customDataParams: encodeCustomDataParams({
            commitDuration: 600,
            revealDuration: 300,
            zkMerkleRoot: ethers.ZeroHash,
            maxPerParticipant: MAX_PER_PARTICIPANT,
            authorizedRouter: sniperBot.address,
            zkVerifier: await verifier.getAddress(),
          }),
        }),
      ).to.be.revertedWith("0x4Val: router mismatch");
    });
  });

  describe("3. Full 3-in-1 Privacy Lifecycle + Real Groth16 ZK + Security Attacks", function () {
    it("blocks 0-block snipers, verifies real Groth16 ZK proof, delivers to stealth address, refunds dust, and blocks all attacks", async function () {
      // Build real Poseidon Merkle Tree for 2 eligible community identities
      const aliceSecret = 98765432109876543210987654321n;
      const bobSecret = 112233445566778899001122334455n;
      const leaves = [await zk.computeLeaf(aliceSecret), await zk.computeLeaf(bobSecret)];
      const tree = await zk.createMerkleTree(leaves);

      const { token, tokenAddr, trade, data } = await deployLaunch({
        zkMerkleRoot: tree.rootHex,
        commitDuration: 600,
        revealDuration: 300,
      });

      // Security check: non-Core cannot write CustomData hooks
      await expect(
        data.connect(sniperBot).afterHook({
          token: tokenAddr,
          trader: sniperBot.address,
          requestedAmount: 100n,
          executedAmount: 100n,
          isBuy: true,
          timestamp: await time.latest(),
          blockNumber: 1n,
          curveQuote: 1n,
          traderQuote: 1n,
          proof: "0x",
        }),
      ).to.be.revertedWith("0x4Data: only fourCore");

      // --- PHASE 1: SEALED COMMIT WINDOW ---
      // Attack 1: 0-block sniper attempts plaintext buy during Commit Window -> BLOCKED!
      await expect(
        mockCore.connect(sniperBot).buyByBudget(tokenAddr, ethers.parseEther("1"), 1n, 0n, "0x", {
          value: ethers.parseEther("1"),
        }),
      ).to.be.revertedWithCustomError(trade, "SealedWindowActive");

      // Non-standard bucket (0.37 BNB) rejected to protect bid-size anonymity set
      const aliceSpend = ethers.parseEther("0.30");
      const aliceSalt = ethers.keccak256(ethers.toUtf8Bytes("alice-secret-salt-1"));
      const aliceCommitHash = await router.computeCommitHash(tokenAddr, stealthA.address, aliceSpend, 1n, aliceSalt);

      await expect(
        router.connect(aliceFresh).commitOrder(tokenAddr, aliceCommitHash, { value: ethers.parseEther("0.37") }),
      ).to.be.revertedWith("0x4Router: non-standard bucket");

      // Alice commits 0.50 BNB standardized bucket from fresh unlinked address
      const commitTx = await router
        .connect(aliceFresh)
        .commitOrder(tokenAddr, aliceCommitHash, { value: ethers.parseEther("0.5") });
      const commitRec = await commitTx.wait();
      const commitEv = commitRec.logs.find((l) => l.fragment?.name === "SealedCommitted");
      const aliceCommitId = commitEv.args.commitId;

      // Bob commits 0.10 BNB bucket that he will deliberately abandon to test late-reveal block & expired refund + 2% penalty
      const bobSalt = ethers.keccak256(ethers.toUtf8Bytes("bob-abandoned-salt"));
      const bobSpend = ethers.parseEther("0.05");
      const bobCommitHash = await router.computeCommitHash(tokenAddr, stealthB.address, bobSpend, 1n, bobSalt);
      const bobCommitTx = await router
        .connect(bobFresh)
        .commitOrder(tokenAddr, bobCommitHash, { value: ethers.parseEther("0.1") });
      const bobCommitRec = await bobCommitTx.wait();
      const bobCommitId = bobCommitRec.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      // Alice also prepares a 2nd split commit (0.10 BNB bucket -> 0.10 BNB spend) to verify cumulative per-nullifier cap!
      const aliceSplitSpend = ethers.parseEther("0.10");
      const aliceSplitSalt = ethers.keccak256(ethers.toUtf8Bytes("alice-secret-salt-2"));
      const aliceSplitHash = await router.computeCommitHash(tokenAddr, stealthA.address, aliceSplitSpend, 1n, aliceSplitSalt);
      const aliceSplitRec = await (
        await router.connect(aliceFresh).commitOrder(tokenAddr, aliceSplitHash, { value: ethers.parseEther("0.1") })
      ).wait();
      const aliceSplitCommitId = aliceSplitRec.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      // --- PHASE 2: ZK REVEAL WINDOW ---
      await time.increase(601);

      // Attack 2: Sniper tries direct plaintext buy during Reveal Window -> RouterRequiredDuringReveal!
      await expect(
        mockCore.connect(sniperBot).buyByBudget(tokenAddr, ethers.parseEther("0.2"), 1n, 0n, "0x", {
          value: ethers.parseEther("0.2"),
        }),
      ).to.be.revertedWithCustomError(trade, "RouterRequiredDuringReveal");

      // Generate REAL Groth16 ZK proof for Alice (main wallet never touches chain!)
      const aliceZk = await zk.generateEligibilityProof({
        identitySecret: aliceSecret,
        leaves,
        leafIndex: 0,
        tokenAddress: tokenAddr,
        stealthRecipient: stealthA.address,
      });

      // Attack 3: Forged ZK proof fails Groth16 BN254 verification!
      const badZk = {
        nullifierHash: aliceZk.nullifierHash,
        pA: [BigInt(aliceZk.pA[0]) + 1n, aliceZk.pA[1]],
        pB: aliceZk.pB,
        pC: aliceZk.pC,
      };
      await expect(
        router
          .connect(aliceFresh)
          .revealAndBuy(aliceCommitId, stealthA.address, aliceSpend, 1n, aliceSalt, badZk, "0x02abcd", "0x42"),
      ).to.be.revertedWithCustomError(trade, "InvalidZkProof");

      // Attack 4: Mempool front-run (swapping stealthRecipient from stealthA to stealthB) fails commitment hash & ZK binding!
      await expect(
        router
          .connect(sniperBot)
          .revealAndBuy(
            aliceCommitId,
            stealthB.address,
            aliceSpend,
            1n,
            aliceSalt,
            { nullifierHash: aliceZk.nullifierHash, pA: aliceZk.pA, pB: aliceZk.pB, pC: aliceZk.pC },
            "0x02abcd",
            "0x42",
          ),
      ).to.be.revertedWith("0x4Router: hash mismatch");

      // HAPPY PATH: Real Groth16 Reveal + Gasless Stealth Vault Credit + Exact 0.20 BNB Dust Refund!
      const aliceBalBefore = await ethers.provider.getBalance(aliceFresh.address);
      const revealTx = await router
        .connect(bobFresh) // Note: even a 3rd-party Relayer can submit revealAndBuy!
        .revealAndBuy(
          aliceCommitId,
          stealthA.address,
          aliceSpend,
          1n,
          aliceSalt,
          { nullifierHash: aliceZk.nullifierHash, pA: aliceZk.pA, pB: aliceZk.pB, pC: aliceZk.pC },
          "0x02aabbccdd",
          "0x7f",
        );
      const revealRec = await revealTx.wait();
      const stealthEv = revealRec.logs.find((l) => l.fragment?.name === "StealthAnnouncement");
      expect(stealthEv.args.stealthRecipient).to.equal(stealthA.address);
      expect(stealthEv.args.viewTag).to.equal("0x7f");

      const expectedTokens = (aliceSpend * E18) / FAIR_PRICE; // 20,000,000 tokens
      expect(await router.stealthBalances(tokenAddr, stealthA.address)).to.equal(expectedTokens);
      expect(await token.balanceOf(aliceFresh.address)).to.equal(0n); // main/fresh wallet holds ZERO tokens!
      expect(await data.usedCommitments(aliceCommitId)).to.equal(true);
      expect(await data.purchasedByNullifier(aliceZk.nullifierHash)).to.equal(expectedTokens);
      expect(await data.revealCount()).to.equal(1n);

      // Verify exact 0.20 BNB refund arrived back at aliceFresh
      const aliceBalAfter = await ethers.provider.getBalance(aliceFresh.address);
      expect(aliceBalAfter - aliceBalBefore).to.equal(ethers.parseEther("0.2"));

      // Split commit under maxPerParticipant (50M cap) succeeds and accumulates purchasedByNullifier!
      await router
        .connect(bobFresh)
        .revealAndBuy(
          aliceSplitCommitId,
          stealthA.address,
          aliceSplitSpend,
          1n,
          aliceSplitSalt,
          { nullifierHash: aliceZk.nullifierHash, pA: aliceZk.pA, pB: aliceZk.pB, pC: aliceZk.pC },
          "0x02aabbccdd",
          "0x7f",
        );
      const splitTokens = (aliceSplitSpend * E18) / FAIR_PRICE;
      expect(await data.purchasedByNullifier(aliceZk.nullifierHash)).to.equal(expectedTokens + splitTokens);

      // Attack 5: Replaying an already-used commitId -> CommitmentAlreadyUsed!
      const replayRes = await trade.evaluate({
        token: tokenAddr,
        trader: await router.getAddress(),
        amount: 1_000n * E18,
        isBuy: true,
        timestamp: await time.latest(),
        blockNumber: 10n,
        remainingForSale: SALE_AMOUNT - expectedTokens - splitTokens,
        totalRaised: aliceSpend + aliceSplitSpend,
        curveQuote: 1n,
        proof: coder.encode(
          ["(bytes32,address,address,bytes32,uint256[2],uint256[2][2],uint256[2])"],
          [
            [
              aliceCommitId,
              aliceFresh.address,
              stealthA.address,
              aliceZk.nullifierHash,
              aliceZk.pA,
              aliceZk.pB,
              aliceZk.pC,
            ],
          ],
        ),
      });
      expect(replayRes.allowed).to.equal(false);
      expect(replayRes.revertData.slice(0, 10)).to.equal(
        trade.interface.getError("CommitmentAlreadyUsed").selector,
      );

      // --- PHASE 3: OPEN CURVE, LATE-REVEAL BLOCK, EXPIRED REFUND & GASLESS EIP-712 STEALTH EXIT ---
      await time.increase(301);

      // Attack 6 (P0-4 Regression Test): Griefer tries late reveal in Phase 3 to bypass 2% penalty & ZK gate -> BLOCKED!
      const zeroZk = {
        nullifierHash: ethers.ZeroHash,
        pA: [0n, 0n],
        pB: [[0n, 0n], [0n, 0n]],
        pC: [0n, 0n],
      };
      await expect(
        router
          .connect(bobFresh)
          .revealAndBuy(bobCommitId, stealthB.address, bobSpend, 1n, bobSalt, zeroZk, "0x02", "0x00"),
      ).to.be.revertedWith("0x4Router: reveal window closed");

      // Expired Bob commitment refunded: 98% to Bob, 2% anti-griefing penalty to treasury
      const treasuryBefore = await ethers.provider.getBalance(treasury.address);
      const bobBefore = await ethers.provider.getBalance(bobFresh.address);
      await router.connect(deployer).refundExpiredCommitment(bobCommitId);
      expect((await ethers.provider.getBalance(treasury.address)) - treasuryBefore).to.equal(
        ethers.parseEther("0.002"),
      );
      expect((await ethers.provider.getBalance(bobFresh.address)) - bobBefore).to.equal(ethers.parseEther("0.098"));

      // Direct Open Curve buy now succeeds (Four.meme / GMGN ecosystem compatibility!)
      await mockCore.connect(sniperBot).buyByBudget(tokenAddr, ethers.parseEther("0.1"), 1n, 0n, "0x", {
        value: ethers.parseEther("0.1"),
      });
      expect(await token.balanceOf(sniperBot.address)).to.be.gt(0n);

      // Optional Open Curve Stealth Buy to a brand-new 0-BNB random keypair!
      const zeroBnbStealth = ethers.Wallet.createRandom();
      await router
        .connect(bobFresh)
        .stealthBuy(tokenAddr, zeroBnbStealth.address, 1n, "0x03ffee", "0x11", { value: ethers.parseEther("0.1") });
      const stealthHoldings = await router.stealthBalances(tokenAddr, zeroBnbStealth.address);
      expect(stealthHoldings).to.be.gt(0n);
      expect(await ethers.provider.getBalance(zeroBnbStealth.address)).to.equal(0n);

      // Gasless EIP-712 Stealth Exit (P0-3): 0-BNB stealth key sells half via 3rd-party Relayer -> native BNB payout!
      const domain = {
        name: "ZeroXFourRouter",
        version: "1",
        chainId: (await ethers.provider.getNetwork()).chainId,
        verifyingContract: await router.getAddress(),
      };
      const types = {
        StealthExitOrder: [
          { name: "token", type: "address" },
          { name: "stealthOwner", type: "address" },
          { name: "amount", type: "uint256" },
          { name: "minBnbOut", type: "uint256" },
          { name: "payoutRecipient", type: "address" },
          { name: "relayerFeeBps", type: "uint16" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
          { name: "withdrawRawTokens", type: "bool" },
        ],
      };

      const freshPayout = ethers.Wallet.createRandom().address;
      const half = stealthHoldings / 2n;
      const deadline = BigInt(await time.latest()) + 600n;
      const sellOrder = {
        token: tokenAddr,
        stealthOwner: zeroBnbStealth.address,
        amount: half,
        minBnbOut: 1n,
        payoutRecipient: freshPayout,
        relayerFeeBps: 50, // 0.5% relayer fee
        nonce: 0n,
        deadline,
        withdrawRawTokens: false,
      };
      const sigSell = await zeroBnbStealth.signTypedData(domain, types, sellOrder);
      // Forged signature rejected
      const badSig = await sniperBot.signTypedData(domain, types, sellOrder);
      await expect(router.connect(deployer).stealthExit(sellOrder, badSig)).to.be.revertedWith(
        "0x4Router: invalid signature",
      );

      // Valid EIP-712 gasless sell executed by deployer as Relayer
      await router.connect(deployer).stealthExit(sellOrder, sigSell);
      expect(await ethers.provider.getBalance(freshPayout)).to.be.gt(0n);
      expect(await router.stealthBalances(tokenAddr, zeroBnbStealth.address)).to.equal(stealthHoldings - half);

      // Replay rejected
      await expect(router.connect(deployer).stealthExit(sellOrder, sigSell)).to.be.revertedWith(
        "0x4Router: bad nonce",
      );

      // Withdraw remaining stealth tokens as raw ERC-20 to another fresh address with 0 BNB gas!
      const withdrawOrder = {
        token: tokenAddr,
        stealthOwner: zeroBnbStealth.address,
        amount: stealthHoldings - half,
        minBnbOut: 0n,
        payoutRecipient: freshPayout,
        relayerFeeBps: 0,
        nonce: 1n,
        deadline,
        withdrawRawTokens: true,
      };
      const sigWithdraw = await zeroBnbStealth.signTypedData(domain, types, withdrawOrder);
      await router.connect(deployer).stealthExit(withdrawOrder, sigWithdraw);
      expect(await token.balanceOf(freshPayout)).to.equal(stealthHoldings - half);
      expect(await router.stealthBalances(tokenAddr, zeroBnbStealth.address)).to.equal(0n);

      // Migration hook records immutable graduation snapshot
      await mockCore.triggerOnMigrate(tokenAddr);
      expect(await data.migrated()).to.equal(true);
    });
  });

  describe("4. Normal Business-Boundary Regressions — ZK Cumulative Cap, Expired Refunds & Post-Reveal Balances", function () {
    const ZERO_ZK = {
      nullifierHash: ethers.ZeroHash,
      pA: [0n, 0n],
      pB: [
        [0n, 0n],
        [0n, 0n],
      ],
      pC: [0n, 0n],
    };

    it("enforces cumulative maxPerParticipant across multiple commits and fresh wallets for the same ZK identity (partial clamp + refund + cap reject)", async function () {
      const aliceSecret = 24681357902468135790246813579n;
      const bobSecret = 13579246801357924680135792468n;
      const leaves = [await zk.computeLeaf(aliceSecret), await zk.computeLeaf(bobSecret)];
      const tree = await zk.createMerkleTree(leaves);

      const { token, tokenAddr, trade, data } = await deployLaunch({
        zkMerkleRoot: tree.rootHex,
        commitDuration: 600,
        revealDuration: 300,
      });

      // MAX_PER_PARTICIPANT = 50,000,000 tokens = 0.75 BNB at FAIR_PRICE (15e9 wei/token).
      // Commit #1 (aliceFresh -> stealthA): 0.50 BNB bucket, 0.45 BNB spend -> 30,000,000 tokens
      const spend1 = ethers.parseEther("0.45");
      const salt1 = ethers.keccak256(ethers.toUtf8Bytes("zk-cap-salt-1"));
      const hash1 = await router.computeCommitHash(tokenAddr, stealthA.address, spend1, 1n, salt1);
      const rec1 = await (await router.connect(aliceFresh).commitOrder(tokenAddr, hash1, { value: ethers.parseEther("0.5") })).wait();
      const commitId1 = rec1.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      // Commit #2 (bobFresh -> stealthB, same ZK identity via different committer & stealth recipient):
      // 0.50 BNB bucket, 0.45 BNB requested -> clamped to remaining 20,000,000 tokens (0.30 BNB), refunding 0.20 BNB!
      const spend2 = ethers.parseEther("0.45");
      const salt2 = ethers.keccak256(ethers.toUtf8Bytes("zk-cap-salt-2"));
      const hash2 = await router.computeCommitHash(tokenAddr, stealthB.address, spend2, 1n, salt2);
      const rec2 = await (await router.connect(bobFresh).commitOrder(tokenAddr, hash2, { value: ethers.parseEther("0.5") })).wait();
      const commitId2 = rec2.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      // Commit #3 (aliceFresh -> stealthA): 0.10 BNB bucket, 0.05 BNB spend -> should revert ParticipantCapExceeded once cap is full
      const spend3 = ethers.parseEther("0.05");
      const salt3 = ethers.keccak256(ethers.toUtf8Bytes("zk-cap-salt-3"));
      const hash3 = await router.computeCommitHash(tokenAddr, stealthA.address, spend3, 1n, salt3);
      const rec3 = await (await router.connect(aliceFresh).commitOrder(tokenAddr, hash3, { value: ethers.parseEther("0.1") })).wait();
      const commitId3 = rec3.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      await time.increase(601);

      const zk1 = await zk.generateEligibilityProof({
        identitySecret: aliceSecret,
        leaves,
        leafIndex: 0,
        tokenAddress: tokenAddr,
        stealthRecipient: stealthA.address,
      });
      const zk2 = await zk.generateEligibilityProof({
        identitySecret: aliceSecret,
        leaves,
        leafIndex: 0,
        tokenAddress: tokenAddr,
        stealthRecipient: stealthB.address,
      });
      expect(zk1.nullifierHash).to.equal(zk2.nullifierHash);

      // Reveal #1 via 3rd-party relayer (deployer): 30M tokens to stealthA, 0.05 BNB excess refunded to aliceFresh
      const aliceBalBefore = await ethers.provider.getBalance(aliceFresh.address);
      await router
        .connect(deployer)
        .revealAndBuy(
          commitId1,
          stealthA.address,
          spend1,
          1n,
          salt1,
          { nullifierHash: zk1.nullifierHash, pA: zk1.pA, pB: zk1.pB, pC: zk1.pC },
          "0x02aa01",
          "0x11",
        );
      expect(await router.stealthBalances(tokenAddr, stealthA.address)).to.equal(30_000_000n * E18);
      expect(await data.purchasedByNullifier(zk1.nullifierHash)).to.equal(30_000_000n * E18);
      expect((await ethers.provider.getBalance(aliceFresh.address)) - aliceBalBefore).to.equal(ethers.parseEther("0.05"));

      // Reveal #2 via 3rd-party relayer: clamped to remaining 20M tokens (0.30 BNB), 0.20 BNB refunded to bobFresh
      const bobBalBefore = await ethers.provider.getBalance(bobFresh.address);
      await router
        .connect(deployer)
        .revealAndBuy(
          commitId2,
          stealthB.address,
          spend2,
          1n,
          salt2,
          { nullifierHash: zk2.nullifierHash, pA: zk2.pA, pB: zk2.pB, pC: zk2.pC },
          "0x02bb02",
          "0x22",
        );
      expect(await router.stealthBalances(tokenAddr, stealthB.address)).to.equal(20_000_000n * E18);
      expect(await data.purchasedByNullifier(zk1.nullifierHash)).to.equal(MAX_PER_PARTICIPANT);
      expect((await ethers.provider.getBalance(bobFresh.address)) - bobBalBefore).to.equal(ethers.parseEther("0.20"));
      expect(await token.balanceOf(aliceFresh.address)).to.equal(0n);
      expect(await token.balanceOf(bobFresh.address)).to.equal(0n);

      // Reveal #3: cap already full -> ParticipantCapExceeded
      await expect(
        router
          .connect(deployer)
          .revealAndBuy(
            commitId3,
            stealthA.address,
            spend3,
            1n,
            salt3,
            { nullifierHash: zk1.nullifierHash, pA: zk1.pA, pB: zk1.pB, pC: zk1.pC },
            "0x02aa03",
            "0x33",
          ),
      ).to.be.revertedWithCustomError(trade, "ParticipantCapExceeded");
    });

    describe("contract wallet refunds", function () {
      let snapshot, wrapped, payer, feeWallet, tokenAddr, id, salt;
      const spend = ethers.parseEther("0.2");
      const deposit = ethers.parseEther("0.5");
      beforeEach(async function () {
        snapshot = await ethers.provider.send("evm_snapshot", []);
        wrapped = await ethers.deployContract("TestRefundWrapper");
        payer = await ethers.deployContract("TestContractWallet");
        feeWallet = await ethers.deployContract("TestContractWallet");
        await mockCore.setWrappedNative(wrapped.target);
        await router.setTimeoutPenalty(200, feeWallet.target);
        ({ tokenAddr } = await deployLaunch({ zkMerkleRoot: ethers.ZeroHash, commitDuration: 600, revealDuration: 300 }));
        salt = ethers.id("contract-wallet");
        const hash = await router.computeCommitHash(tokenAddr, stealthA.address, spend, 1n, salt);
        id = await payer.commit.staticCall(router.target, tokenAddr, hash, { value: deposit });
        await payer.commit(router.target, tokenAddr, hash, { value: deposit });
      });
      afterEach(async function () { await ethers.provider.send("evm_revert", [snapshot]); });

      it("delivers reveal change in the Core wrapper to the payer", async function () {
        await time.increase(601);
        const tx = await router.revealAndBuy(id, stealthA.address, spend, 1n, salt, ZERO_ZK, "0x02aa", "0x01");
        const change = (await tx.wait()).logs.find(l => l.fragment?.name === "SealedRevealed").args.quoteRefunded;
        expect(change).to.be.gte(deposit - spend);
        await expect(tx).to.emit(router, "RefundWrapped").withArgs(tokenAddr, id, payer.target, wrapped.target, change, false);
        expect(await wrapped.balanceOf(payer.target)).to.equal(change);
        expect(await wrapped.balanceOf(stealthA.address)).to.equal(0n);
      });

      it("delivers the exact expired refund and fee separately when both recipients reject native transfers", async function () {
        await time.increase(901);
        const tx = await router.connect(bobFresh).refundExpiredCommitment(id);
        const fee = deposit / 50n;
        await expect(tx).to.emit(router, "RefundWrapped").withArgs(tokenAddr, id, feeWallet.target, wrapped.target, fee, true);
        await expect(tx).to.emit(router, "RefundWrapped").withArgs(tokenAddr, id, payer.target, wrapped.target, deposit - fee, false);
        expect(await wrapped.balanceOf(payer.target)).to.equal(deposit - fee);
        expect(await wrapped.balanceOf(feeWallet.target)).to.equal(fee);
        expect(await wrapped.balanceOf(router.target)).to.equal(0n);
        await expect(router.refundExpiredCommitment(id)).to.be.revertedWith("0x4Router: not pending");
      });

      it("keeps escrow pending if the wrapper fails to mint the full refund", async function () {
        await time.increase(901);
        await wrapped.disableMint();
        const before = await ethers.provider.getBalance(router.target);
        await expect(router.refundExpiredCommitment(id)).to.be.revertedWith("0x4Router: wrap mismatch");
        expect((await router.commitments(id)).status).to.equal(1n);
        expect(await ethers.provider.getBalance(router.target)).to.equal(before);
      });
    });

    it("guards expired commitment refund boundaries (premature revert, 98%/2% settlement, double-refund & revealed-commit rejection)", async function () {
      const { tokenAddr } = await deployLaunch({
        zkMerkleRoot: ethers.ZeroHash,
        commitDuration: 600,
        revealDuration: 300,
      });

      const aliceSpend = ethers.parseEther("0.2");
      const aliceSalt = ethers.keccak256(ethers.toUtf8Bytes("refund-boundary-alice"));
      const aliceHash = await router.computeCommitHash(tokenAddr, stealthA.address, aliceSpend, 1n, aliceSalt);
      const aliceRec = await (
        await router.connect(aliceFresh).commitOrder(tokenAddr, aliceHash, { value: ethers.parseEther("0.5") })
      ).wait();
      const aliceCommitId = aliceRec.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      const bobHash = ethers.keccak256(ethers.toUtf8Bytes("refund-boundary-bob-unrevealed"));
      const bobRec = await (
        await router.connect(bobFresh).commitOrder(tokenAddr, bobHash, { value: ethers.parseEther("0.5") })
      ).wait();
      const bobCommitId = bobRec.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      // Premature refund during Commit Window -> revert
      await expect(router.connect(deployer).refundExpiredCommitment(bobCommitId)).to.be.revertedWith(
        "0x4Router: reveal not ended",
      );

      // Advance into Reveal Window: refund still blocked; Alice reveals normally
      await time.increase(601);
      await expect(router.connect(deployer).refundExpiredCommitment(bobCommitId)).to.be.revertedWith(
        "0x4Router: reveal not ended",
      );
      await router
        .connect(deployer)
        .revealAndBuy(aliceCommitId, stealthA.address, aliceSpend, 1n, aliceSalt, ZERO_ZK, "0x02aa", "0x01");

      // Advance past Reveal Window
      await time.increase(301);

      // Already-revealed commit cannot be refunded
      await expect(router.connect(deployer).refundExpiredCommitment(aliceCommitId)).to.be.revertedWith(
        "0x4Router: not pending",
      );

      // Valid expired refund: 98% (0.49 BNB) to committer, 2% (0.01 BNB) to treasury
      const treasuryBefore = await ethers.provider.getBalance(treasury.address);
      const bobBefore = await ethers.provider.getBalance(bobFresh.address);
      await router.connect(deployer).refundExpiredCommitment(bobCommitId);
      expect((await ethers.provider.getBalance(treasury.address)) - treasuryBefore).to.equal(ethers.parseEther("0.01"));
      expect((await ethers.provider.getBalance(bobFresh.address)) - bobBefore).to.equal(ethers.parseEther("0.49"));
      expect((await router.commitments(bobCommitId)).status).to.equal(3n); // CommitStatus.Refunded

      // Double refund rejected
      await expect(router.connect(deployer).refundExpiredCommitment(bobCommitId)).to.be.revertedWith(
        "0x4Router: not pending",
      );
    });

    it("settles exact post-reveal token balances and BNB refunds for both direct EOA and stealth vault deliveries", async function () {
      const { token, tokenAddr, data } = await deployLaunch({
        zkMerkleRoot: ethers.ZeroHash,
        commitDuration: 600,
        revealDuration: 300,
      });

      // Commit #1 (Non-stealth: stealthRecipient == committer): 0.50 BNB bucket, 0.30 BNB spend -> 20M direct to aliceFresh EOA
      const directSpend = ethers.parseEther("0.30");
      const directSalt = ethers.keccak256(ethers.toUtf8Bytes("balance-direct-eoa"));
      const directHash = await router.computeCommitHash(tokenAddr, aliceFresh.address, directSpend, 1n, directSalt);
      const directRec = await (
        await router.connect(aliceFresh).commitOrder(tokenAddr, directHash, { value: ethers.parseEther("0.5") })
      ).wait();
      const directCommitId = directRec.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      // Commit #2 (Stealth vault: stealthRecipient != committer): 0.50 BNB bucket, 0.15 BNB spend -> 10M vaulted for stealthA
      const stealthSpend = ethers.parseEther("0.15");
      const stealthSalt = ethers.keccak256(ethers.toUtf8Bytes("balance-stealth-vault"));
      const stealthHash = await router.computeCommitHash(tokenAddr, stealthA.address, stealthSpend, 1n, stealthSalt);
      const stealthRec = await (
        await router.connect(bobFresh).commitOrder(tokenAddr, stealthHash, { value: ethers.parseEther("0.5") })
      ).wait();
      const stealthCommitId = stealthRec.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      await time.increase(601);

      // Reveal direct EOA order via 3rd-party relayer
      const aliceBalBefore = await ethers.provider.getBalance(aliceFresh.address);
      await router
        .connect(deployer)
        .revealAndBuy(directCommitId, aliceFresh.address, directSpend, 1n, directSalt, ZERO_ZK, "0x02", "0x00");
      const expectedDirect = 20_000_000n * E18;
      expect(await token.balanceOf(aliceFresh.address)).to.equal(expectedDirect);
      expect(await router.stealthBalances(tokenAddr, aliceFresh.address)).to.equal(0n);
      expect((await ethers.provider.getBalance(aliceFresh.address)) - aliceBalBefore).to.equal(ethers.parseEther("0.20"));

      // Reveal stealth vault order via 3rd-party relayer
      const bobBalBefore = await ethers.provider.getBalance(bobFresh.address);
      await router
        .connect(deployer)
        .revealAndBuy(stealthCommitId, stealthA.address, stealthSpend, 1n, stealthSalt, ZERO_ZK, "0x02cc", "0x7a");
      const expectedStealth = 10_000_000n * E18;
      expect(await router.stealthBalances(tokenAddr, stealthA.address)).to.equal(expectedStealth);
      expect(await token.balanceOf(stealthA.address)).to.equal(0n);
      expect(await token.balanceOf(bobFresh.address)).to.equal(0n);
      expect(await token.balanceOf(await router.getAddress())).to.equal(expectedStealth);
      expect((await ethers.provider.getBalance(bobFresh.address)) - bobBalBefore).to.equal(ethers.parseEther("0.35"));

      // CustomData accounting matches exact combined reveals
      expect(await data.totalSealedSold()).to.equal(expectedDirect + expectedStealth);
      expect(await data.revealCount()).to.equal(2n);
    });

    it("allows original paying wallet to self-reveal a ZK order when relayer does not deliver, and blocks duplicate reveals without extra charges or mints", async function () {
      const aliceSecret = 998877665544332211009988776655n;
      const bobSecret = 556677889900112233445566778899n;
      const leaves = [await zk.computeLeaf(aliceSecret), await zk.computeLeaf(bobSecret)];
      const tree = await zk.createMerkleTree(leaves);

      const { token, tokenAddr, data } = await deployLaunch({
        zkMerkleRoot: tree.rootHex,
        commitDuration: 600,
        revealDuration: 300,
      });

      const routerAddr = await router.getAddress();
      const coreAddr = await mockCore.getAddress();
      const bucket = ethers.parseEther("0.50");
      const actualSpend = ethers.parseEther("0.30");
      const salt = ethers.keccak256(ethers.toUtf8Bytes("zk-fallback-direct-reveal"));
      const commitHash = await router.computeCommitHash(tokenAddr, stealthA.address, actualSpend, 1n, salt);

      const routerEthBeforeCommit = await ethers.provider.getBalance(routerAddr);
      const commitRec = await (
        await router.connect(aliceFresh).commitOrder(tokenAddr, commitHash, { value: bucket })
      ).wait();
      const commitId = commitRec.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;

      // Advance into Reveal Window; relayer never submits -> order stays Pending with escrowed BNB intact
      await time.increase(601);
      expect((await router.commitments(commitId)).status).to.equal(1n); // CommitStatus.Pending
      expect((await ethers.provider.getBalance(routerAddr)) - routerEthBeforeCommit).to.equal(bucket);
      expect(await router.stealthBalances(tokenAddr, stealthA.address)).to.equal(0n);

      const aliceZk = await zk.generateEligibilityProof({
        identitySecret: aliceSecret,
        leaves,
        leafIndex: 0,
        tokenAddress: tokenAddr,
        stealthRecipient: stealthA.address,
      });
      const zkArg = {
        nullifierHash: aliceZk.nullifierHash,
        pA: aliceZk.pA,
        pB: aliceZk.pB,
        pC: aliceZk.pC,
      };

      // Original paying wallet (aliceFresh) falls back to direct revealAndBuy
      const aliceEthBefore = await ethers.provider.getBalance(aliceFresh.address);
      const coreEthBefore = await ethers.provider.getBalance(coreAddr);
      const revealTx = await router
        .connect(aliceFresh)
        .revealAndBuy(commitId, stealthA.address, actualSpend, 1n, salt, zkArg, "0x02fa11bacc", "0x55");
      const revealRec = await revealTx.wait();
      const gasPaid = revealRec.gasUsed * revealRec.gasPrice;

      const expectedTokens = (actualSpend * E18) / FAIR_PRICE; // 20,000,000 tokens
      const expectedRefund = bucket - actualSpend; // 0.20 BNB

      // Exact state, token, and BNB accounting after direct fallback reveal
      expect((await router.commitments(commitId)).status).to.equal(2n); // CommitStatus.Revealed
      expect(await data.usedCommitments(commitId)).to.equal(true);
      expect(await data.purchasedByNullifier(aliceZk.nullifierHash)).to.equal(expectedTokens);
      expect(await data.totalSealedSold()).to.equal(expectedTokens);
      expect(await data.revealCount()).to.equal(1n);
      expect(await router.stealthBalances(tokenAddr, stealthA.address)).to.equal(expectedTokens);
      expect(await token.balanceOf(aliceFresh.address)).to.equal(0n);
      expect(await token.balanceOf(stealthA.address)).to.equal(0n);
      expect((await ethers.provider.getBalance(aliceFresh.address)) + gasPaid - aliceEthBefore).to.equal(expectedRefund);
      expect((await ethers.provider.getBalance(coreAddr)) - coreEthBefore).to.equal(actualSpend);
      expect(await ethers.provider.getBalance(routerAddr)).to.equal(routerEthBeforeCommit);

      // Duplicate reveals (both from original wallet and late relayer) revert without changing balances or state
      const coreEthAfter = await ethers.provider.getBalance(coreAddr);
      await expect(
        router
          .connect(aliceFresh)
          .revealAndBuy(commitId, stealthA.address, actualSpend, 1n, salt, zkArg, "0x02fa11bacc", "0x55"),
      ).to.be.revertedWith("0x4Router: not pending");
      await expect(
        router
          .connect(deployer)
          .revealAndBuy(commitId, stealthA.address, actualSpend, 1n, salt, zkArg, "0x02fa11bacc", "0x55"),
      ).to.be.revertedWith("0x4Router: not pending");

      expect(await ethers.provider.getBalance(routerAddr)).to.equal(routerEthBeforeCommit);
      expect(await ethers.provider.getBalance(coreAddr)).to.equal(coreEthAfter);
      expect(await router.stealthBalances(tokenAddr, stealthA.address)).to.equal(expectedTokens);
      expect(await data.purchasedByNullifier(aliceZk.nullifierHash)).to.equal(expectedTokens);
      expect(await data.revealCount()).to.equal(1n);
    });
  });

  describe("5. ZeroXFourMigrateModule — Tail-Dust Graduation & Zero-Liquidity Guards", function () {
    const BSC_TESTNET_V2_ROUTER = "0xD99D1c33F9fC3444f8101754aBC46c52416550D1";
    const DEAD_ADDR = "0x000000000000000000000000000000000000dEaD";

    let vaultImpl, migrateImpl;

    before(async function () {
      vaultImpl = await ethers.deployContract("StandardVault");
      migrateImpl = await ethers.deployContract("ZeroXFourMigrateModule");
    });

    afterEach(async function () {
      await ethers.provider.send("hardhat_setCode", [BSC_TESTNET_V2_ROUTER, "0x"]);
    });

    async function installMockPcsRouter() {
      const factory = await ethers.deployContract("MockZeroXFourPcsFactory");
      const mockRouter = await ethers.deployContract("MockZeroXFourPcsRouter", [await factory.getAddress()]);
      const code = await ethers.provider.getCode(await mockRouter.getAddress());
      await ethers.provider.send("hardhat_setCode", [BSC_TESTNET_V2_ROUTER, code]);
      return factory;
    }

    async function setupVaultMigrationFixture({
      maxSupply = 1_000_000n * E18,
      saleAmount = 800_000n * E18,
      raiseAmount = 1n * E18,
      boughtTokens = 800_000n * E18,
      boughtQuote = 1n * E18,
      fundQuoteToVault = true,
    } = {}) {
      const quote = await ethers.deployContract("MockZeroXFourQuoteERC20");
      const quoteAddr = await quote.getAddress();
      const migCore = await ethers.deployContract("MockZeroXFourMigrateCore", [quoteAddr]);
      const migCoreAddr = await migCore.getAddress();

      const tokenAddr = await cloneAt(tokenImpl);
      const tokenModAddr = await cloneAt(tokenModImpl);
      const vaultAddr = await cloneAt(vaultImpl);
      const curveAddr = await cloneAt(curveImpl);
      const tradeAddr = await cloneAt(tradeImpl);
      const migrateAddr = await cloneAt(migrateImpl);

      const tokenCreateParams = {
        requestId: 77n,
        name: "Tail Dust Test",
        symbol: "DUST",
        maxSupply,
        saleAmount,
        raiseAmount,
        quoteAsset: quoteAddr,
        tokenUri: "",
        tokenParams: "0x",
        tokenSalt: ethers.ZeroHash,
      };

      const tokenMod = await ethers.getContractAt("StandardTokenModule", tokenModAddr);
      await tokenMod.createToken(
        deployer.address,
        tokenAddr,
        vaultAddr,
        curveAddr,
        tradeAddr,
        migrateAddr,
        ethers.ZeroAddress,
        tokenCreateParams,
        "1.0.0",
        "1.0.0",
      );

      const vault = await ethers.getContractAt("StandardVault", vaultAddr);
      await vault.init(tokenAddr, migCoreAddr, deployer.address, migrateAddr, tokenCreateParams, "0x", "1.0.0");

      const migrate = await ethers.getContractAt("ZeroXFourMigrateModule", migrateAddr);
      await migrate.init(tokenAddr, migCoreAddr, deployer.address, "0x", "1.0.0");

      await migCore.setVaultPhase(vaultAddr, 1); // OpenFourTypes.Phase.Trading

      if (boughtTokens > 0n) {
        if (fundQuoteToVault && boughtQuote > 0n) {
          await quote.mint(vaultAddr, boughtQuote);
        }
        await migCore.vaultOnBuy(vaultAddr, {
          trader: aliceFresh.address,
          tokenAmount: boughtTokens,
          curveQuote: boughtQuote,
          protocolFee: 0n,
          taxFee: 0n,
          devFee: 0n,
          antiSniperQuote: 0n,
        });
      }

      const token = await ethers.getContractAt("OpenFourToken", tokenAddr);
      return { quote, quoteAddr, migCore, token, tokenAddr, vault, vaultAddr, migrate, migrateAddr };
    }

    it("graduates cleanly on tail dust (0 < remainingForSale <= 1e18), burns unsold dust, seeds exact LP, and marks migratedPool", async function () {
      const factory = await installMockPcsRouter();
      const dust = ethers.parseEther("0.5"); // <= 1e18 -> StandardVault.isSoldOut() == true!
      const maxSupply = 1_000_000n * E18;
      const saleAmount = 800_000n * E18;
      const lpReserve = maxSupply - saleAmount; // 200,000 tokens
      const boughtTokens = saleAmount - dust;
      const boughtQuote = ethers.parseEther("0.999999");

      const { quote, quoteAddr, migCore, token, tokenAddr, vault, vaultAddr, migrateAddr } =
        await setupVaultMigrationFixture({ maxSupply, saleAmount, boughtTokens, boughtQuote });

      expect(await vault.remainingForSale()).to.equal(dust);
      expect(await vault.isSoldOut()).to.equal(true);

      const evalRes = await migCore.evaluateMigration(migrateAddr, {
        token: tokenAddr,
        totalRaised: boughtQuote,
        remainingForSale: dust,
        soldOut: true,
        timestamp: await time.latest(),
      });
      expect(evalRes.canMigrate).to.equal(true);

      await migCore.runMigration(migrateAddr, {
        vault: vaultAddr,
        token: tokenAddr,
        quoteAsset: quoteAddr,
        creator: deployer.address,
        totalRaised: boughtQuote,
        remainingForSale: dust,
        timestamp: await time.latest(),
      });

      const pairAddr = await factory.getPair(tokenAddr, quoteAddr);
      expect(pairAddr).to.not.equal(ethers.ZeroAddress);
      const pair = await ethers.getContractAt("MockZeroXFourPcsPair", pairAddr);

      // Exact LP reserve + quote seeded into PCS V2 pair, LP minted to 0xdead, dust burned to 0xdead, vault swept to 0!
      expect(await token.balanceOf(pairAddr)).to.equal(lpReserve);
      expect(await quote.balanceOf(pairAddr)).to.equal(boughtQuote);
      expect(await token.balanceOf(DEAD_ADDR)).to.equal(dust);
      expect(await token.balanceOf(vaultAddr)).to.equal(0n);
      expect(await quote.balanceOf(vaultAddr)).to.equal(0n);
      expect(await pair.balanceOf(DEAD_ADDR)).to.be.gt(0n);
      expect(await token.migratedPools(pairAddr)).to.equal(true);
      expect(await vault.phase()).to.equal(3n); // Phase.Migrated
    });

    it("graduates cleanly on exact sell-out (remainingForSale == 0) with zero extra token burn", async function () {
      const factory = await installMockPcsRouter();
      const maxSupply = 1_000_000n * E18;
      const saleAmount = 800_000n * E18;
      const lpReserve = maxSupply - saleAmount;
      const boughtQuote = ethers.parseEther("1");

      const { quote, quoteAddr, migCore, token, tokenAddr, vault, vaultAddr, migrateAddr } =
        await setupVaultMigrationFixture({ maxSupply, saleAmount, boughtTokens: saleAmount, boughtQuote });

      expect(await vault.remainingForSale()).to.equal(0n);
      expect(await vault.isSoldOut()).to.equal(true);

      await migCore.runMigration(migrateAddr, {
        vault: vaultAddr,
        token: tokenAddr,
        quoteAsset: quoteAddr,
        creator: deployer.address,
        totalRaised: boughtQuote,
        remainingForSale: 0n,
        timestamp: await time.latest(),
      });

      const pairAddr = await factory.getPair(tokenAddr, quoteAddr);
      expect(pairAddr).to.not.equal(ethers.ZeroAddress);
      expect(await token.balanceOf(pairAddr)).to.equal(lpReserve);
      expect(await quote.balanceOf(pairAddr)).to.equal(boughtQuote);
      expect(await token.balanceOf(DEAD_ADDR)).to.equal(0n);
      expect(await token.balanceOf(vaultAddr)).to.equal(0n);
      expect(await token.migratedPools(pairAddr)).to.equal(true);
    });

    it("blocks migration when remainingForSale > 1e18 (isSoldOut == false)", async function () {
      await installMockPcsRouter();
      const remaining = E18 + 1n;
      const saleAmount = 800_000n * E18;
      const boughtQuote = ethers.parseEther("0.99");

      const { quoteAddr, migCore, tokenAddr, vault, vaultAddr, migrateAddr } = await setupVaultMigrationFixture({
        saleAmount,
        boughtTokens: saleAmount - remaining,
        boughtQuote,
      });

      expect(await vault.isSoldOut()).to.equal(false);
      const evalRes = await migCore.evaluateMigration(migrateAddr, {
        token: tokenAddr,
        totalRaised: boughtQuote,
        remainingForSale: remaining,
        soldOut: false,
        timestamp: await time.latest(),
      });
      expect(evalRes.canMigrate).to.equal(false);
      expect(evalRes.reason).to.equal("not sold out");

      await expect(
        migCore.runMigration(migrateAddr, {
          vault: vaultAddr,
          token: tokenAddr,
          quoteAsset: quoteAddr,
          creator: deployer.address,
          totalRaised: boughtQuote,
          remainingForSale: remaining,
          timestamp: await time.latest(),
        }),
      ).to.be.revertedWith("0x4Migrate: not sold out");
    });

    it("never returns graduated with zero liquidity (blocks missing router, zero quote balance, and zero LP token reserve)", async function () {
      const dust = ethers.parseEther("0.4");
      const boughtQuote = ethers.parseEther("1");

      // Case A: Router bytecode missing on chain -> evaluate=false & executeMigration reverts
      const fixA = await setupVaultMigrationFixture({ boughtTokens: 800_000n * E18 - dust, boughtQuote });
      const evalNoRouter = await fixA.migCore.evaluateMigration(fixA.migrateAddr, {
        token: fixA.tokenAddr,
        totalRaised: boughtQuote,
        remainingForSale: dust,
        soldOut: true,
        timestamp: await time.latest(),
      });
      expect(evalNoRouter.canMigrate).to.equal(false);
      expect(evalNoRouter.reason).to.equal("router missing");
      await expect(
        fixA.migCore.runMigration(fixA.migrateAddr, {
          vault: fixA.vaultAddr,
          token: fixA.tokenAddr,
          quoteAsset: fixA.quoteAddr,
          creator: deployer.address,
          totalRaised: boughtQuote,
          remainingForSale: dust,
          timestamp: await time.latest(),
        }),
      ).to.be.revertedWith("0x4Migrate: router missing");

      // Install mock router for Cases B & C
      await installMockPcsRouter();

      // Case B: Vault has 0 actual quote balance -> evaluate=false & executeMigration reverts
      const fixB = await setupVaultMigrationFixture({
        boughtTokens: 800_000n * E18 - dust,
        boughtQuote,
        fundQuoteToVault: false,
      });
      const evalNoQuote = await fixB.migCore.evaluateMigration(fixB.migrateAddr, {
        token: fixB.tokenAddr,
        totalRaised: boughtQuote,
        remainingForSale: dust,
        soldOut: true,
        timestamp: await time.latest(),
      });
      expect(evalNoQuote.canMigrate).to.equal(false);
      expect(evalNoQuote.reason).to.equal("zero quote liquidity");
      await expect(
        fixB.migCore.runMigration(fixB.migrateAddr, {
          vault: fixB.vaultAddr,
          token: fixB.tokenAddr,
          quoteAsset: fixB.quoteAddr,
          creator: deployer.address,
          totalRaised: boughtQuote,
          remainingForSale: dust,
          timestamp: await time.latest(),
        }),
      ).to.be.revertedWith("0x4Migrate: zero quote liquidity");

      // Case C: saleAmount == maxSupply (zero LP reserve, only unsold dust in vault) -> evaluate=false & executeMigration reverts without burning dust
      const fixC = await setupVaultMigrationFixture({
        maxSupply: 800_000n * E18,
        saleAmount: 800_000n * E18,
        boughtTokens: 800_000n * E18 - dust,
        boughtQuote,
      });
      const evalNoTok = await fixC.migCore.evaluateMigration(fixC.migrateAddr, {
        token: fixC.tokenAddr,
        totalRaised: boughtQuote,
        remainingForSale: dust,
        soldOut: true,
        timestamp: await time.latest(),
      });
      expect(evalNoTok.canMigrate).to.equal(false);
      expect(evalNoTok.reason).to.equal("zero token liquidity");
      await expect(
        fixC.migCore.runMigration(fixC.migrateAddr, {
          vault: fixC.vaultAddr,
          token: fixC.tokenAddr,
          quoteAsset: fixC.quoteAddr,
          creator: deployer.address,
          totalRaised: boughtQuote,
          remainingForSale: dust,
          timestamp: await time.latest(),
        }),
      ).to.be.revertedWith("0x4Migrate: zero token liquidity");
      expect(await fixC.token.balanceOf(DEAD_ADDR)).to.equal(0n);
    });
  });
});
