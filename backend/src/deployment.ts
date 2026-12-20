import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ethers } from "ethers";

const modules = [
  ["curveModuleId", "curveImpl", "curve.zeroxfour_hybrid"],
  ["tradeModuleId", "tradeImpl", "trade.zeroxfour_privacy"],
  ["migrateModuleId", "migrateImpl", "migrate.zeroxfour_pcs_v2"],
  ["customDataId", "customDataImpl", "data.zeroxfour_privacy"],
] as const;

const registryAbi = [
  "function owner() view returns (address)",
  "function openFourCore() view returns (address)",
  "function openFourTool() view returns (address)",
  "function getModuleImplementation(bytes32) view returns (address)",
  "function getPreset(uint256) view returns (tuple(uint256 id, string name, string description, string version, bool active, bool createEnabled, address validator, bytes32 tokenModuleId, bytes32 vaultModuleId, bytes32 curveModuleId, bytes32 tradeModuleId, bytes32 migrateModuleId, bytes32 tokenImplId, bytes32 customDataId, address author))",
];

export type Profile = "local" | "testnet";
export class ConfigError extends Error {}
function requireCheck(ok: unknown, message: string): asserts ok {
  if (!ok) throw new ConfigError(message);
}
function address(value: string, field: string) {
  requireCheck(
    ethers.isAddress(value) && value !== ethers.ZeroAddress,
    "Invalid " + field,
  );
  return ethers.getAddress(value);
}

export function validateManifest(m: any, profile: Profile) {
  const local = profile === "local";
  requireCheck(local || profile === "testnet", "Unknown profile");
  requireCheck(
    m?.chainId === (local ? 31337 : 97),
    "Unexpected manifest chain",
  );
  const urls = local
    ? ["http://127.0.0.1:8545"]
    : [
        "https://bsc-testnet.publicnode.com",
        "https://bsc-testnet-rpc.publicnode.com",
      "https://bsc-testnet-dataseed.bnbchain.org",
      ];
  requireCheck(urls.includes(m.rpcUrl), "Unexpected RPC endpoint");
  requireCheck(
    Number.isSafeInteger(m.deployBlock) && m.deployBlock > 0,
    "Invalid deployBlock",
  );
  requireCheck(String(m.presetId) === "900040001", "Wrong preset");
  const signer = address(m.signerAddress, "signer");
  if (m.ownerAddress !== undefined) {
    const owner = address(m.ownerAddress, "owner");
    requireCheck(!local && owner !== signer, "Expected independent testnet signer");
    for (const role of ["deployer", "treasury"]) {
      if (m[role] !== undefined)
        requireCheck(address(m[role], role) !== signer, "Signer role conflict");
    }
  }
  const fields = [
    "registry",
    "core",
    "router",
    "tools",
    "feeRouter",
    "wrappedNative",
    "validator",
    "zkVerifier",
    "curveImpl",
    "tradeImpl",
    "customDataImpl",
  ];
  // Early local manifests predate the migration implementation field.
  if (!local || m.addresses?.migrateImpl !== undefined)
    fields.push("migrateImpl");
  const addresses = Object.fromEntries(
    fields.map((k) => [k, address(m.addresses?.[k], k)]),
  );
  requireCheck(
    new Set(Object.values(addresses)).size === fields.length,
    "Duplicate contract address",
  );
  return addresses;
}

export async function assertChain(
  provider: Pick<ethers.JsonRpcProvider, "send">,
  expected: 97 | 31337,
) {
  const chain = await provider.send("eth_chainId", []);
  requireCheck(
    typeof chain === "string" &&
      /^0x[0-9a-f]+$/i.test(chain) &&
      BigInt(chain) === BigInt(expected),
    "RPC chain mismatch",
  );
}

export function proofFiles(dir: string) {
  const wasm = fs.readFileSync(
    path.join(dir, "eligibility_js/eligibility.wasm"),
  );
  const zkey = fs.readFileSync(path.join(dir, "eligibility_final.zkey"));
  const sha256 = (buf: Buffer) =>
    createHash("sha256").update(buf).digest("hex");
  return { wasm, zkey, hashes: { wasm: sha256(wasm), zkey: sha256(zkey) } };
}

export function verifyProofFiles(dir: string, proof: any) {
  const loaded = proofFiles(dir);
  requireCheck(
    proof?.wasm === loaded.hashes.wasm && proof?.zkey === loaded.hashes.zkey,
    "Proof files differ from deployment",
  );
  return loaded;
}

type Issuer = {
  signerAddress: string;
  ownerAddress?: string;
  addresses: { registry: string; core: string };
};

function verifyRoles(m: Issuer, owner: string, coreOwner: string, signer: string) {
  requireCheck(
    owner === coreOwner &&
      owner === ethers.getAddress(m.ownerAddress ?? m.signerAddress) &&
      signer === ethers.getAddress(m.signerAddress),
    "Owner or signer mismatch",
  );
}

// The service can outlive a signer rotation or rollback. Check both owners
// and the authorized signer at the same block used for the launch deadline.
export async function checkLaunchRoles(
  m: Issuer,
  provider: ethers.ContractRunner,
  blockTag: number,
) {
  const ownerView = "function owner() view returns (address)";
  const registry = new ethers.Contract(m.addresses.registry, [ownerView], provider);
  const core = new ethers.Contract(m.addresses.core, [
    ownerView, "function signer() view returns (address)",
  ], provider);
  const [owner, coreOwner, signer] = await Promise.all([
    registry.owner({ blockTag }),
    core.owner({ blockTag }),
    core.signer({ blockTag }),
  ]);
  verifyRoles(m, owner, coreOwner, signer);
}

export async function inspectDeployment(
  m: any,
  profile: Profile,
  provider: ethers.JsonRpcProvider,
) {
  const a = validateManifest(m, profile);
  await assertChain(provider, profile === "local" ? 31337 : 97);
  const blockTag = await provider.getBlockNumber();
  requireCheck(blockTag >= m.deployBlock, "Deployment ahead of chain");
  const opts = { blockTag };
  const registry = new ethers.Contract(a.registry, registryAbi, provider);
  const core = new ethers.Contract(
    a.core,
    ["signer", "registry", "wrappedNative", "feeRouter", "owner"].map(
      (name) => "function " + name + "() view returns (address)",
    ),
    provider,
  );
  const router = new ethers.Contract(
    a.router,
    [
      "function fourCore() view returns (address)",
      "function treasury() view returns (address)",
      "function allowedBuckets(uint256) view returns (bool)",
    ],
    provider,
  );
  const validator = new ethers.Contract(
    a.validator,
    ["function bounds() view returns(uint256,address,address,uint256)"],
    provider,
  );
  const fees = new ethers.Contract(
    a.feeRouter,
    [
      "function presetFeeConfig(uint256) view returns(uint16,uint16,uint16,uint16,uint8,bool,uint256)",
      "function feeConfig() view returns(uint16,uint16,uint16,uint16,uint8,uint256,uint256,uint256,uint256,uint256,uint256)",
    ],
    provider,
  );
  async function checkCode(field: string, target: string) {
    requireCheck(
      (await provider.getCode(target, blockTag)) !== "0x",
      "Missing bytecode for " + field,
    );
  }
  await Promise.all(
    Object.entries(a).map(([field, target]) => checkCode(field, target)),
  );
  if (profile === "testnet") {
    const code = await provider.getCode(a.zkVerifier, blockTag);
    requireCheck(
      m.proof?.verifier === ethers.keccak256(code),
      "Unexpected proof verifier code",
    );
  }
  if (profile === "testnet" || m.treasury) {
    requireCheck(
      (await router.treasury(opts)) === address(m.treasury, "treasury"),
      "Treasury mismatch",
    );
    const tiers = await Promise.all(
      ["0.01", "0.05", "0.1", "0.5", "1", "2"].map((v) =>
        router.allowedBuckets(ethers.parseEther(v), opts),
      ),
    );
    requireCheck(tiers.every(Boolean), "Expected deposit tier unavailable");
  }
  const [
    owner,
    coreOwner,
    signer,
    reg,
    linkedCore,
    tools,
    wrapped,
    target,
    preset,
    bounds,
    fee,
    feeRouter,
  ] = await Promise.all([
    registry.owner(opts),
    core.owner(opts),
    core.signer(opts),
    core.registry(opts),
    registry.openFourCore(opts),
    registry.openFourTool(opts),
    core.wrappedNative(opts),
    router.fourCore(opts),
    registry.getPreset(m.presetId, opts),
    validator.bounds(opts),
    fees.presetFeeConfig(m.presetId, opts),
    core.feeRouter(opts),
  ]);
  verifyRoles(m, owner, coreOwner, signer);
  requireCheck(
    reg === a.registry &&
      linkedCore === a.core &&
      tools === a.tools &&
      wrapped === a.wrappedNative &&
      target === a.core,
    "Contract links mismatch",
  );
  requireCheck(
    preset.id === BigInt(m.presetId) &&
      preset.active &&
      preset.createEnabled &&
      preset.validator === a.validator,
    "Preset disabled or mismatched",
  );
  requireCheck(
    (!bounds[0] || bounds[0] === preset.id) &&
      bounds[1] === a.router &&
      bounds[2] === a.zkVerifier &&
      bounds[3] === ethers.parseEther("0.1"),
    "Validator bounds mismatch",
  );
  requireCheck(feeRouter === a.feeRouter, "Fee router mismatch");
  const rates = fee[5] ? fee : await fees.feeConfig(opts);
  await Promise.all(
    modules.map(async ([key, field, name]) => {
      requireCheck(preset[key] === ethers.id("module." + name), "Wrong " + key);
      const impl = await registry.getModuleImplementation(preset[key], opts);
      if (a[field]) requireCheck(impl === a[field], "Wrong " + field);
      else await checkCode(field, impl);
    }),
  );
  return {
    chainId: m.chainId,
    blockNumber: blockTag,
    independentSigner: owner !== signer,
    presetId: String(m.presetId),
    feeSource: fee[5] ? "preset" : "global",
    protocolFeeBps: Number(rates[0]),
  };
}
