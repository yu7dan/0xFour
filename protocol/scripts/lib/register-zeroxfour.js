const { FEE_ROUTER_ABI } = require("./demo");
const { fetchPresetSchemas } = require("./schema");
const { assertRegistration } = require("./registration-guard");

async function registerZeroXFour(hre, ctx, treasury) {
  const { ethers } = hre;
  const { signer, registry, fork, addresses, overrides, core, tools } = ctx;
  const rpcUrl = hre.network.config.url;
  const isLocal = hre.network.name === "localhost";
  const presetId = 900040001n;
  const chain = Number(BigInt(await ethers.provider.send("eth_chainId", [])));
  assertRegistration(ethers, {
    chain,
    name: hre.network.name,
    rpcUrl,
    fork,
    signer: signer.address,
    treasury,
    expected: process.env.ZEROXFOUR_OPERATOR,
    apply: process.env.ZEROXFOUR_REGISTER,
    source: require("../../../fork-deploy/source/bsctestnet.json").addresses,
  });
  const linked = await Promise.all([
    registry.openFourCore(),
    registry.openFourTool(),
    core.registry(),
    new ethers.Contract(
      addresses.core,
      ["function feeRouter() view returns(address)"],
      ethers.provider,
    ).feeRouter(),
  ]);
  for (const [i, key] of ["core", "tools", "registry", "feeRouter"].entries()) {
    if (linked[i] !== ethers.getAddress(fork.addresses[key]))
      throw Error("Mismatched fork " + key);
  }
  const view = new ethers.Contract(
    addresses.registry,
    [
      "function getPresetIds() view returns(uint256[])",
      "function getModuleBeacon(bytes32) view returns(address)",
    ],
    ethers.provider,
  );
  if ((await view.getPresetIds()).includes(presetId))
    throw Error("Existing 0xFour preset. Inspect it before continuing.");
  const curveKey = ethers.keccak256(
    ethers.toUtf8Bytes("module.curve.zeroxfour_hybrid"),
  );
  const tradeKey = ethers.keccak256(
    ethers.toUtf8Bytes("module.trade.zeroxfour_privacy"),
  );
  const migrateKey = ethers.keccak256(
    ethers.toUtf8Bytes("module.migrate.zeroxfour_pcs_v2"),
  );
  const dataKey = ethers.keccak256(
    ethers.toUtf8Bytes("module.data.zeroxfour_privacy"),
  );

  for (const key of [curveKey, tradeKey, migrateKey, dataKey]) {
    if ((await view.getModuleBeacon(key)) !== ethers.ZeroAddress)
      throw Error("Existing 0xFour module. Inspect the prior run.");
  }
  const verifier = await ethers.deployContract(
    "EligibilityGroth16Verifier",
    [],
    signer,
  );
  await verifier.waitForDeployment();
  const verifierAddr = await verifier.getAddress();

  const router = await ethers.deployContract(
    "ZeroXFourRouter",
    [addresses.core, treasury],
    signer,
  );
  await router.waitForDeployment();
  const routerAddr = await router.getAddress();

  const curveImpl = await ethers.deployContract(
    "ZeroXFourHybridCurveModule",
    [],
    signer,
  );
  await curveImpl.waitForDeployment();
  const tradeImpl = await ethers.deployContract(
    "ZeroXFourTradeModule",
    [],
    signer,
  );
  await tradeImpl.waitForDeployment();
  const migrateImpl = await ethers.deployContract(
    "ZeroXFourMigrateModule",
    [],
    signer,
  );
  await migrateImpl.waitForDeployment();
  const dataImpl = await ethers.deployContract(
    "ZeroXFourCustomDataModule",
    [],
    signer,
  );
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

  // Retain the standard token, vault and token implementation from bondingV1.
  const bondingPreset = await registry.getPreset(fork.presets.bondingV1);

  const upsertPresetTx = await registry.upsertPreset(
    {
      id: presetId,
      name: "0xFour Privacy FairLaunch",
      description:
        "Sealed Commit-Reveal + Groth16 ZK Allowlist + ERC-5564 Stealth + Hybrid Fair-to-Bonding Curve",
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
  const { blockNumber: deployBlock } = await upsertPresetTx.wait();

  // Copy FeeRouter preset config from bondingV1
  const feeRouter = await ethers.getContractAt(
    FEE_ROUTER_ABI,
    addresses.feeRouter,
    signer,
  );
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

  const manifest = {
    network: isLocal ? "local-bsc-fork" : "bsc-testnet",
    chainId: ctx.chainId,
    rpcUrl,
    treasury,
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

  const schemas = await fetchPresetSchemas(tools, presetId);
  for (const slot of ["curve", "trade", "customData"]) {
    if (!schemas[slot]?.params?.length)
      throw Error("Missing schema for " + slot);
  }
  return { manifest, router, routerAddr, verifierAddr, presetId };
}
module.exports = { registerZeroXFour };
