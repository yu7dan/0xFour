import { ethers } from "ethers";
import type { HealthInfo } from "./api";

export type Creation = {
  caller: string;
  name: string;
  symbol: string;
  tokenUri: string;
  maxSupply: string;
  saleAmount: string;
  raiseAmount: string;
  sealedSupplyCap: string;
  fairPrice: string;
  commitDuration: number;
  revealDuration: number;
  zkMerkleRoot: string;
  maxPerParticipant: string;
};
export type SignedCreation = {
  coreAddress: string;
  presetId: string;
  createArgs: string;
  signature: string;
  value: string;
  createFee: string;
  presaleQuote: string;
};
export class LaunchMismatch extends Error {}
function check(condition: unknown): asserts condition {
  if (!condition) throw new LaunchMismatch("Launch verification failed");
}
const coder = ethers.AbiCoder.defaultAbiCoder();
const tuple =
  "(uint256 requestId,uint256 presetId,uint256 validTimestamp,uint256 createFee,uint256 presaleQuote,bool antiSniperEnabled,address partner,(string name,string symbol,string tokenUri,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,bytes32 tokenSalt,bytes tokenParams,bytes vaultParams,bytes curveParams,bytes tradeParams,bytes migrateParams,bytes customDataParams) initParams)";
const created = new ethers.Interface([
  "event TokenCreated(uint256 requestId,uint256 indexed presetId,address indexed creator,address indexed token,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,uint256 initialPrice,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address customData,address tokenModule,string tokenMetaUri,uint256 flags,bytes encodedTags)",
]);
export function checkMetadata(
  base: string,
  uri: string,
  submitted: Record<string, string>,
  actual: Record<string, unknown>,
) {
  const start = base + "/api/metadata/";
  check(
    uri.startsWith(start) &&
      /^[a-f0-9]{16}\.json$/.test(uri.slice(start.length)),
  );
  check(Object.entries(submitted).every(([k, v]) => actual?.[k] === v));
}
export function normalizedEntries(text: string, field: bigint) {
  const raw = text
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  check(raw.length && raw.length <= 4096);
  return [
    ...new Set(
      raw.map((item) => {
        check(
          /^\d{1,77}$/.test(item) ||
            (/^0x[a-f0-9]{1,64}$/i.test(item) && item.length !== 42),
        );
        const n = BigInt(item);
        check(n > 0n && n < field);
        return String(n);
      }),
    ),
  ];
}
export function checkCreation(
  h: HealthInfo,
  req: Creation,
  s: SignedCreation,
  now: number,
  signer: string,
  wrapped: string,
) {
  const a = h.addresses;
  check(
    ethers.getAddress(s.coreAddress) === ethers.getAddress(a.core) &&
      ethers.getAddress(wrapped) === ethers.getAddress(a.wrappedNative),
  );
  check(
    String(h.presetId) === "900040001" &&
      String(s.presetId) === String(h.presetId),
  );
  check(s.value === "0" && s.createFee === "0" && s.presaleQuote === "0");
  check(ethers.isHexString(s.createArgs) && s.createArgs.length <= 65536);
  const [{ requestId, validTimestamp }] = coder.decode([tuple], s.createArgs);
  check(validTimestamp > BigInt(now) && validTimestamp <= BigInt(now) + 3600n);
  const units = ethers.parseEther;
  const sale = units(req.saleAmount);
  const curve = coder.encode(
    ["uint256", "uint256", "uint256", "uint256"],
    [units(req.sealedSupplyCap), units(req.fairPrice), units("100"), sale],
  );
  const trade = coder.encode(
    ["uint256", "uint256", "uint16", "uint16", "address"],
    [sale, 0, 0, 0, ethers.ZeroAddress],
  );
  const privacy = coder.encode(
    ["uint64", "uint64", "bytes32", "uint256", "address", "address"],
    [
      req.commitDuration,
      req.revealDuration,
      req.zkMerkleRoot,
      units(req.maxPerParticipant),
      a.router,
      a.zkVerifier,
    ],
  );
  const args = coder.encode(
    [tuple],
    [
      [
        requestId,
        h.presetId,
        validTimestamp,
        0,
        0,
        false,
        ethers.ZeroAddress,
        [
          req.name,
          req.symbol,
          req.tokenUri,
          units(req.maxSupply),
          sale,
          units(req.raiseAmount),
          wrapped,
          ethers.ZeroHash,
          "0x",
          "0x",
          curve,
          trade,
          "0x",
          privacy,
        ],
      ],
    ],
  );
  check(args === s.createArgs);
  const digest = ethers.solidityPackedKeccak256(
    ["string", "uint256", "address", "bytes32"],
    ["createOpenFourToken", h.chainId, req.caller, ethers.keccak256(args)],
  );
  check(
    ethers.verifyMessage(ethers.getBytes(digest), s.signature) ===
      ethers.getAddress(signer),
  );
  return requestId as bigint;
}
type EventFields = Pick<
  Creation,
  | "caller"
  | "name"
  | "symbol"
  | "tokenUri"
  | "maxSupply"
  | "saleAmount"
  | "raiseAmount"
  | "fairPrice"
>;
export type PendingLaunch = {
  hash: string;
  requestId: bigint;
  req: EventFields;
};

export function launchScope(h: HealthInfo, caller: string) {
  return [
    "four-launch-v1",
    h.chainId,
    h.deployedAt ?? h.deployBlock,
    h.addresses.core.toLowerCase(),
    caller.toLowerCase(),
  ].join(":");
}

// Persist only public creation event fields needed to recheck the receipt.
// No signature, form, eligibility entries, buyer record or wallet secret.
export function packLaunch({ hash, requestId, req }: PendingLaunch) {
  const {
    caller,
    name,
    symbol,
    tokenUri,
    maxSupply,
    saleAmount,
    raiseAmount,
    fairPrice,
  } = req;
  return JSON.stringify({
    hash,
    requestId: String(requestId),
    req: {
      caller,
      name,
      symbol,
      tokenUri,
      maxSupply,
      saleAmount,
      raiseAmount,
      fairPrice,
    },
  });
}
export function readLaunch(
  raw: string | null,
  caller: string,
): PendingLaunch | null {
  if (!raw || raw.length > 16384) return null;
  try {
    const { hash, requestId, req } = JSON.parse(raw);
    check(
      ethers.isHexString(hash, 32) &&
        typeof requestId === "string" &&
        /^\d{1,78}$/.test(requestId) &&
        BigInt(requestId) <= ethers.MaxUint256,
    );
    check(ethers.getAddress(req.caller) === ethers.getAddress(caller));
    check(
      [req.name, req.symbol, req.tokenUri].every(
        (x) => typeof x === "string" && x.length > 0,
      ),
    );
    for (const amount of [
      req.maxSupply,
      req.saleAmount,
      req.raiseAmount,
      req.fairPrice,
    ]) {
      check(
        typeof amount === "string" &&
          amount.length <= 96 &&
          ethers.parseEther(amount) > 0n,
      );
    }
    return { hash, requestId: BigInt(requestId), req };
  } catch {
    return null;
  }
}

export function createdToken(
  h: HealthInfo,
  req: EventFields,
  requestId: bigint,
  receipt: ethers.TransactionReceipt | null,
  hash: string,
) {
  const core = ethers.getAddress(h.addresses.core),
    caller = ethers.getAddress(req.caller);
  check(
    receipt &&
      receipt.status === 1 &&
      receipt.hash === hash &&
      receipt.to === core &&
      receipt.from === caller,
  );
  const logs = receipt.logs.filter(
    (log) =>
      log.address === core &&
      log.topics[0] === created.getEvent("TokenCreated")!.topicHash,
  );
  check(logs.length === 1);
  const event = created.parseLog(logs[0])?.args;
  check(
    event &&
      event.requestId === requestId &&
      event.presetId === BigInt(h.presetId) &&
      event.creator === caller &&
      event.token !== ethers.ZeroAddress &&
      event.name === req.name &&
      event.symbol === req.symbol &&
      event.tokenMetaUri === req.tokenUri &&
      event.maxSupply === ethers.parseEther(req.maxSupply) &&
      event.saleAmount === ethers.parseEther(req.saleAmount) &&
      event.raiseAmount === ethers.parseEther(req.raiseAmount) &&
      event.initialPrice === ethers.parseEther(req.fairPrice) &&
      event.quoteAsset === ethers.getAddress(h.addresses.wrappedNative),
  );
  return String(event.token);
}
