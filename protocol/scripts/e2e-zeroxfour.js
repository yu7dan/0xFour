const fs = require("node:fs");
const path = require("node:path");
const hre = require("hardhat");
const {
  ERC20_ABI,
  FEE_ROUTER_ABI,
  VAULT_ABI,
  connectFork,
  parseCreatedToken,
  signCreate,
} = require("./lib/demo");
const { encodeCreateArgs, fetchPresetSchemas } = require("./lib/schema");
const zk = require(path.resolve(__dirname, "../../../../circuits/zk-helper.js"));

const E18 = 10n ** 18n;

async function advanceTime(provider, seconds) {
  await provider.send("evm_increaseTime", [seconds]);
  await provider.send("evm_mine", []);
}

async function main() {
  const { ethers } = hre;
  if (hre.network.name !== "localhost" || new URL(hre.network.config.url).hostname !== "127.0.0.1" ||
      (await ethers.provider.getNetwork()).chainId !== 31337n) {
    throw Error("Local Hardhat fork required");
  }
  const ctx = await connectFork(hre);
  const { fork, signer, registry, tools, addresses, overrides } = ctx;
  const core = await ethers.getContractAt("IOpenFourCore", addresses.core, signer);
  const provider = ethers.provider;

  const signers = await ethers.getSigners();
  const [, aliceFresh, bobFresh, sniperBot, stealthA, stealthB, treasury] = signers;

  console.log("=== [1/6] Deploying 0xFour Verifier, Router & Custom OpenFour Modules ===");
  const verifier = await ethers.deployContract("EligibilityGroth16Verifier", [], signer);
  await verifier.waitForDeployment();
  const verifierAddr = await verifier.getAddress();

  const router = await ethers.deployContract("ZeroXFourRouter", [addresses.core, treasury.address], signer);
  await router.waitForDeployment();
  const routerAddr = await router.getAddress();

  const curveImpl = await ethers.deployContract("ZeroXFourHybridCurveModule", [], signer);
  await curveImpl.waitForDeployment();
  const tradeImpl = await ethers.deployContract("ZeroXFourTradeModule", [], signer);
  await tradeImpl.waitForDeployment();
  const migrateImpl = await ethers.deployContract("ZeroXFourMigrateModule", [], signer);
  await migrateImpl.waitForDeployment();
  const dataImpl = await ethers.deployContract("ZeroXFourCustomDataModule", [], signer);
  await dataImpl.waitForDeployment();

  const validator = await ethers.deployContract(
    "ZeroXFourPresetValidator",
    [
      {
        expectedPresetId: 0n,
        requiredRouter: routerAddr,
        requiredVerifier: verifierAddr,
        minRaiseAmount: ethers.parseEther("0.1"),
      },
    ],
    signer,
  );
  await validator.waitForDeployment();

  // Upsert our 3 custom modules on the developer-owned Fork Registry
  const curveKey = ethers.keccak256(ethers.toUtf8Bytes("module.curve.zeroxfour_hybrid"));
  const tradeKey = ethers.keccak256(ethers.toUtf8Bytes("module.trade.zeroxfour_privacy"));
  const migrateKey = ethers.keccak256(ethers.toUtf8Bytes("module.migrate.zeroxfour_pcs_v2"));
  const dataKey = ethers.keccak256(ethers.toUtf8Bytes("module.data.zeroxfour_privacy"));

  const upserts = [
    [curveKey, await curveImpl.getAddress(), 2, "ZeroXFourHybridCurveModule"],
    [tradeKey, await tradeImpl.getAddress(), 3, "ZeroXFourTradeModule"],
    [migrateKey, await migrateImpl.getAddress(), 4, "ZeroXFourMigrateModule"],
    [dataKey, await dataImpl.getAddress(), 5, "ZeroXFourCustomDataModule"],
  ];
  for (const [key, impl, kind, name] of upserts) {
    const tx = await registry.upsertModule(
      key,
      impl,
      kind,
      {
        moduleId: key,
        version: "1.0.0",
        name,
        description: `0xFour ${name}`,
        author: signer.address,
        feeShareBps: 0,
      },
      true,
      overrides,
    );
    await tx.wait();
  }

  // Reuse official TOKEN_STANDARD, VAULT_BASIC, MIGRATE_BONDING and tokenImplId from bondingV1
  const bondingPreset = await registry.getPreset(fork.presets.bondingV1);
  const presetId = 900040001n;

  const upsertPresetTx = await registry.upsertPreset(
    {
      id: presetId,
      name: "0xFour Privacy FairLaunch",
      description: "Sealed Commit-Reveal + Groth16 ZK Allowlist + ERC-5564 Stealth + Hybrid Fair-to-Bonding Curve",
      version: "1.0.0",
      active: true,
      createEnabled: true,
      validator: await validator.getAddress(),
      tokenModuleId: bondingPreset.tokenModuleId,
      vaultModuleId: bondingPreset.vaultModuleId,
      curveModuleId: curveKey,
      tradeModuleId: tradeKey,
      migrateModuleId: migrateKey,
      tokenImplId: bondingPreset.tokenImplId,
      customDataId: dataKey,
      author: signer.address,
    },
    overrides,
  );
  await upsertPresetTx.wait();

  // Copy FeeRouter preset config from bondingV1
  const feeRouter = await ethers.getContractAt(FEE_ROUTER_ABI, addresses.feeRouter, signer);
  const feeCfg = await feeRouter.presetFeeConfig(fork.presets.bondingV1);
  if (feeCfg.active) {
    await (
      await feeRouter.setPresetFeeConfig(
        presetId,
        {
          protocolFeeBps: feeCfg.protocolFeeBps,
          developerFeePoolBps: feeCfg.developerFeePoolBps,
          maxProtocolDevFeeBps: feeCfg.maxProtocolDevFeeBps,
          maxTaxBps: feeCfg.maxTaxBps,
          maxTaxTiers: feeCfg.maxTaxTiers,
          active: true,
          partnerProtocolShareBps: feeCfg.partnerProtocolShareBps,
        },
        overrides,
      )
    ).wait();
  }

  console.log("Registered 0xFour Preset ID:", presetId.toString());

  // Save deployment manifest for Backend & Frontend (Single Source of Truth)
  const deployBlock = await provider.getBlockNumber();
  const manifestPath = path.resolve(__dirname, "../../../../deployments/local-fork.json");
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  const manifest = {
    network: "local-bsc-fork",
    chainId: ctx.chainId,
    rpcUrl: "http://127.0.0.1:8545",
    deployBlock,
    presetId: presetId.toString(),
    addresses: {
      registry: addresses.registry,
      core: addresses.core,
      tools: addresses.tools,
      feeRouter: addresses.feeRouter,
      wrappedNative: await core.wrappedNative(),
      router: routerAddr,
      zkVerifier: verifierAddr,
      validator: await validator.getAddress(),
      curveImpl: await curveImpl.getAddress(),
      tradeImpl: await tradeImpl.getAddress(),
      migrateImpl: await migrateImpl.getAddress(),
      customDataImpl: await dataImpl.getAddress(),
    },
    signerAddress: signer.address,
    deployedAt: new Date().toISOString(),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log("Wrote deployment manifest ->", manifestPath, "| deployBlock:", deployBlock);

  // Write real seeded metadata JSON files so backend /api/metadata/:file serves rich token profiles
  const metaDir = path.resolve(__dirname, "../../../../backend/data/metadata");
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(
    path.join(metaDir, "obsd.json"),
    JSON.stringify(
      {
        name: "Obsidian Frog",
        symbol: "OBSD",
        description:
          "First ZK-gated fair-launch meme graduated natively from 0xFour Sealed Commit-Reveal to PancakeSwap V2 with burned LP.",
        image: "",
        website: "https://github.com/yu7dan/0xFour",
        twitter: "",
        telegram: "",
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(metaDir, "veil.json"),
    JSON.stringify(
      {
        name: "Veil Protocol",
        symbol: "VEIL",
        description:
          "Active public sealed launch with standardized native BNB buckets, uniform fair-floor settlement, and gasless EIP-712 stealth exit.",
        image: "",
        website: "https://github.com/yu7dan/0xFour",
        twitter: "",
        telegram: "",
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(
    path.join(metaDir, "shdw.json"),
    JSON.stringify(
      {
        name: "Shadow Pepe",
        symbol: "SHDW",
        description:
          "Live Open Curve bonding market on OpenFour Hub. Supports instant native BNB swaps and 0-BNB gasless Stealth Vault exits.",
        image: "",
        website: "https://github.com/yu7dan/0xFour",
        twitter: "",
        telegram: "",
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );

  console.log("\n=== [2/6] Creating 0xFour Token on REAL OpenFourCore ===");
  const aliceSecret = 7777777777777777777777n;
  const bobSecret = 8888888888888888888888n;
  const leaves = [await zk.computeLeaf(aliceSecret), await zk.computeLeaf(bobSecret)];
  const tree = await zk.createMerkleTree(leaves);

  const schemas = await fetchPresetSchemas(tools, presetId);
  const wrappedNative = await core.wrappedNative();
  const now = BigInt(await provider.getBlock("latest").then((b) => b.timestamp));

  // Small 1.0 BNB total raise for fast E2E graduation test (1,000,000 maxSupply, 800,000 saleAmount)
  // Average price = 1.0 / 800,000 = 0.00000125 BNB/token -> fairPrice = 0.000001 BNB/token (< avg -> rising curve!)
  const form = {
    name: "Obsidian Frog",
    symbol: "OBSD",
    tokenUri: "http://127.0.0.1:4000/api/metadata/obsd.json",
    maxSupply: "1000000",
    saleAmount: "800000",
    raiseAmount: "1",
    antiSniperEnabled: false,
    // curve
    sealedSupplyCap: "320000",
    fairPrice: "0.000001",
    minPurchase: "100",
    maxPurchase: "800000",
    // trade
    maxBuyAmount: "800000",
    maxSellAmount: "0",
    buyFeeBps: "0",
    sellFeeBps: "0",
    feeRecipient: ethers.ZeroAddress,
    // customData
    commitDuration: "300",
    revealDuration: "300",
    zkMerkleRoot: tree.rootHex,
    maxPerParticipant: "320000",
    authorizedRouter: routerAddr,
    zkVerifier: verifierAddr,
  };

  const createArgs = encodeCreateArgs({
    requestId: BigInt(Date.now()),
    presetId,
    validTimestamp: now + 3600n,
    createFee: 0n,
    presaleQuote: 0n,
    quoteAsset: wrappedNative,
    form,
    schemas,
  });

  const { signature } = await signCreate(signer, ctx.chainId, createArgs);
  const createTx = await core.createToken(createArgs, signature, { ...overrides, value: 0n });
  const createRec = await createTx.wait();
  const tokenAddress = parseCreatedToken(createRec, core);
  const runtime = await core.tokens(tokenAddress);
  const vault = await ethers.getContractAt(VAULT_ABI, runtime.vault, signer);
  const customData = await ethers.getContractAt("ZeroXFourCustomDataModule", runtime.customData, signer);
  const token = await ethers.getContractAt(ERC20_ABI, tokenAddress, signer);

  console.log("Created token:", tokenAddress, "| vault phase:", Number(await vault.phase()));

  console.log("\n=== [3/6] Phase 1 (Sealed Commit) — Block Sniper & Escrow Blind Bucket ===");
  let sniperBlocked = false;
  try {
    await core
      .connect(sniperBot)
      .buyByBudget.staticCall(tokenAddress, ethers.parseEther("0.2"), 1n, 0n, "0x", {
        value: ethers.parseEther("0.2"),
      });
  } catch (err) {
    sniperBlocked = true;
    console.log("PASS: 0-block sniper rejected by real OpenFourCore:", err.shortMessage || err.message.slice(0, 80));
  }
  if (!sniperBlocked) throw new Error("FAIL: sniper was NOT blocked during Commit Window!");

  const zeroStealthA = ethers.Wallet.createRandom(); // 0 BNB EOA for real gasless EIP-712 exit testing!
  const aliceSpend = ethers.parseEther("0.2"); // buys ~200,000 tokens (minus ~1% protocol fee -> ~198k tokens)
  const aliceSalt = ethers.keccak256(ethers.toUtf8Bytes("fork-e2e-salt"));
  const commitHash = await router.computeCommitHash(tokenAddress, zeroStealthA.address, aliceSpend, 1n, aliceSalt);

  const commitTx = await router
    .connect(aliceFresh)
    .commitOrder(tokenAddress, commitHash, { value: ethers.parseEther("0.5") });
  const commitRec = await commitTx.wait();
  const commitId = commitRec.logs.find((l) => l.fragment?.name === "SealedCommitted").args.commitId;
  console.log("Alice committed 0.50 BNB standardized bucket, commitId:", commitId);

  console.log("\n=== [4/6] Phase 2 (ZK Reveal) — Real Groth16 Proof on Real OpenFourCore ===");
  await advanceTime(provider, 305);

  const aliceZk = await zk.generateEligibilityProof({
    identitySecret: aliceSecret,
    leaves,
    leafIndex: 0,
    tokenAddress,
    stealthRecipient: zeroStealthA.address,
  });

  const aliceBefore = await provider.getBalance(aliceFresh.address);
  const revealTx = await router.connect(bobFresh).revealAndBuy(
    commitId,
    zeroStealthA.address,
    aliceSpend,
    1n,
    aliceSalt,
    { nullifierHash: aliceZk.nullifierHash, pA: aliceZk.pA, pB: aliceZk.pB, pC: aliceZk.pC },
    "0x02deadbeef",
    "0x5a",
  );
  await revealTx.wait();

  const stealthABal = await router.stealthBalances(tokenAddress, zeroStealthA.address);
  const aliceRefunded = (await provider.getBalance(aliceFresh.address)) - aliceBefore;
  const nullPurchased = await customData.purchasedByNullifier(aliceZk.nullifierHash);
  console.log("PASS: Zero-BNB StealthA Vault credited:", ethers.formatUnits(stealthABal, 18), "OBSD");
  console.log("PASS: AliceFresh refunded excess BNB:", ethers.formatEther(aliceRefunded), "BNB");
  console.log("PASS: Nullifier allocation tracked on-chain:", ethers.formatUnits(nullPurchased, 18), "OBSD");
  if (stealthABal === 0n || nullPurchased === 0n || aliceRefunded < ethers.parseEther("0.29")) {
    throw new Error("FAIL: Reveal accounting mismatch!");
  }

  console.log("\n=== [5/6] Phase 3 (Open Curve) — Direct Buy, Stealth Buy & Gasless EIP-712 Stealth Exit ===");
  await advanceTime(provider, 305);

  // Direct OpenFourCore buy (standard Four.meme / GMGN path)
  await (
    await core
      .connect(sniperBot)
      .buyByBudget(tokenAddress, ethers.parseEther("0.1"), 1n, 0n, "0x", { value: ethers.parseEther("0.1") })
  ).wait();
  const directBal = await token.balanceOf(sniperBot.address);
  console.log("PASS: Direct OpenFourCore buy received:", ethers.formatUnits(directBal, 18), "OBSD");

  // Optional Stealth Buy via ZeroXFourRouter into 0-BNB Stealth Vault
  const zeroStealthB = ethers.Wallet.createRandom();
  await (
    await router
      .connect(bobFresh)
      .stealthBuy(tokenAddress, zeroStealthB.address, 1n, "0x03cafebabe", "0x19", { value: ethers.parseEther("0.1") })
  ).wait();
  const stealthBBal = await router.stealthBalances(tokenAddress, zeroStealthB.address);
  console.log("PASS: Open Curve Stealth buy vaulted:", ethers.formatUnits(stealthBBal, 18), "OBSD");

  // Gasless EIP-712 Stealth Exit (Open Curve): 0-BNB zeroStealthA sells 25% via Relayer to fresh payout address!
  const exitDomain = {
    name: "ZeroXFourRouter",
    version: "1",
    chainId: BigInt(ctx.chainId),
    verifyingContract: routerAddr,
  };
  const exitTypes = {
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
  const freshPayoutCurve = ethers.Wallet.createRandom().address;
  const latestTsCurve = BigInt((await provider.getBlock("latest")).timestamp);
  const curveExitOrder = {
    token: tokenAddress,
    stealthOwner: zeroStealthA.address,
    amount: stealthABal / 4n,
    minBnbOut: 1n,
    payoutRecipient: freshPayoutCurve,
    relayerFeeBps: 50,
    nonce: 0n,
    deadline: latestTsCurve + 600n,
    withdrawRawTokens: false,
  };
  const curveExitSig = await zeroStealthA.signTypedData(exitDomain, exitTypes, curveExitOrder);
  await (await router.connect(signer).stealthExit(curveExitOrder, curveExitSig)).wait();
  const curvePayoutBal = await provider.getBalance(freshPayoutCurve);
  console.log("PASS: 0-BNB Gasless EIP-712 Stealth Exit (Open Curve) paid:", ethers.formatEther(curvePayoutBal), "BNB");
  if (curvePayoutBal === 0n) throw new Error("FAIL: Open Curve gasless stealth exit paid 0 BNB!");

  // Sell half of directBal back to OpenFourCore -> receives native BNB
  const sellAmt = directBal / 2n;
  await (await token.connect(sniperBot).approve(addresses.core, sellAmt)).wait();
  await (await core.connect(sniperBot).sell(tokenAddress, sellAmt, 1n, 0n, "0x")).wait();
  console.log("PASS: Open Curve Direct Sell succeeded!");

  console.log("\n=== [6/6] Phase 4 (Auto-Graduation to PancakeSwap V2 + Post-Grad Gasless Stealth Exit!) ===");
  // Buy out remaining supply to trigger ZeroXFourMigrateModule -> PCS V2!
  const remaining = await vault.remainingForSale();
  const estAll = await tools.estimateBuy.staticCall(tokenAddress, bobFresh.address, remaining, 0n, "0x");
  const payAll = (estAll.userPays * 102n) / 100n;
  await (
    await core.connect(bobFresh).buy(tokenAddress, remaining, payAll, 0n, "0x", { value: payAll })
  ).wait();

  const finalPhase = Number(await vault.phase());
  const migratedFlag = await customData.migrated();
  console.log("FINAL Vault Phase:", finalPhase, "(3 = Migrated) | CustomData.migrated():", migratedFlag);
  if (finalPhase !== 3 || !migratedFlag) {
    throw new Error(`Expected phase=3 & migrated=true, got phase=${finalPhase}, migrated=${migratedFlag}`);
  }

  // Test 0-BNB Gasless EIP-712 Stealth Exit AFTER Graduation via real PancakeSwap V2 Router!
  const freshPayoutDex = ethers.Wallet.createRandom().address;
  const latestTsDex = BigInt((await provider.getBlock("latest")).timestamp);
  const dexExitOrder = {
    token: tokenAddress,
    stealthOwner: zeroStealthB.address,
    amount: stealthBBal / 2n,
    minBnbOut: 1n,
    payoutRecipient: freshPayoutDex,
    relayerFeeBps: 50,
    nonce: 0n,
    deadline: latestTsDex + 600n,
    withdrawRawTokens: false,
  };
  const dexExitSig = await zeroStealthB.signTypedData(exitDomain, exitTypes, dexExitOrder);
  await (await router.connect(signer).stealthExit(dexExitOrder, dexExitSig)).wait();
  const dexPayoutBal = await provider.getBalance(freshPayoutDex);
  console.log("PASS: 0-BNB Gasless EIP-712 Stealth Exit (Post-Graduation PCS V2) paid:", ethers.formatEther(dexPayoutBal), "BNB");
  if (dexPayoutBal === 0n) throw new Error("FAIL: Post-graduation PCS V2 gasless stealth exit paid 0 BNB!");

  // Seed live Open Curve token (SHDW) with initial activity so Markets displays Open Curve trading right away
  const nowShdw = BigInt(await provider.getBlock("latest").then((b) => b.timestamp));
  const shdwArgs = encodeCreateArgs({
    requestId: BigInt(Date.now() + 77),
    presetId,
    validTimestamp: nowShdw + 3600n,
    createFee: 0n,
    presaleQuote: 0n,
    quoteAsset: wrappedNative,
    form: {
      ...form,
      name: "Shadow Pepe",
      symbol: "SHDW",
      tokenUri: "http://127.0.0.1:4000/api/metadata/shdw.json",
      commitDuration: "10",
      revealDuration: "10",
      zkMerkleRoot: ethers.ZeroHash,
    },
    schemas,
  });
  const { signature: shdwSig } = await signCreate(signer, ctx.chainId, shdwArgs);
  const shdwRec = await (await core.createToken(shdwArgs, shdwSig, { ...overrides, value: 0n })).wait();
  const shdwAddr = parseCreatedToken(shdwRec, core);
  await advanceTime(provider, 25);
  await (
    await core
      .connect(bobFresh)
      .buyByBudget(shdwAddr, ethers.parseEther("0.25"), 1n, 0n, "0x", { value: ethers.parseEther("0.25") })
  ).wait();
  console.log("Seeded live Open Curve token:", shdwAddr, "(SHDW)");

  // Also seed one live Sealed Commit token (VEIL) so Markets immediately displays an active Sealed Launch!
  const now2 = BigInt(await provider.getBlock("latest").then((b) => b.timestamp));
  const liveArgs = encodeCreateArgs({
    requestId: BigInt(Date.now() + 99),
    presetId,
    validTimestamp: now2 + 3600n,
    createFee: 0n,
    presaleQuote: 0n,
    quoteAsset: wrappedNative,
    form: {
      ...form,
      name: "Veil Protocol",
      symbol: "VEIL",
      tokenUri: "http://127.0.0.1:4000/api/metadata/veil.json",
      commitDuration: "3600",
      revealDuration: "1800",
      zkMerkleRoot: ethers.ZeroHash, // public sealed launch for instant browser testing
    },
    schemas,
  });
  const { signature: liveSig } = await signCreate(signer, ctx.chainId, liveArgs);
  const liveRec = await (await core.createToken(liveArgs, liveSig, { ...overrides, value: 0n })).wait();
  const liveTokenAddr = parseCreatedToken(liveRec, core);
  console.log("Seeded live Sealed Commit token:", liveTokenAddr, "(VEIL)");

  console.log("\n✅ FULL END-TO-END 0xFour LIFECYCLE ON REAL OPENFOURCORE PASSED 100%!");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
