import { resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  getAddress,
  http,
  isAddress,
  keccak256,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import {
  CORE_ABI,
  POOL_ABI,
  REGISTRY_ABI,
  TOOLS_ABI,
  decodeGroth16ProofForSolidity,
} from "@0xfour/sdk";
import { deriveAesKey } from "./crypto.js";
import { SlidingWindowLimiter } from "./rate-limit.js";
import { DurableJobStore } from "./store.js";
import { RelayerService } from "./relayer.js";
import { KeeperService } from "./keeper.js";
import { CreationSignerService } from "./issuer.js";
import { MediaStore } from "./media.js";
import { MarketIndexer } from "./indexer.js";
import { createServiceHttpServer } from "./server.js";

function sanitizeLogMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/https?:\/\/[^\s"'`]+/gi, "[redacted-url]").slice(0, 200);
}

function envOrDefault(key: string, fallback: string): string {
  return process.env[key] && process.env[key]!.trim().length > 0 ? process.env[key]!.trim() : fallback;
}

function requireAddressEnv(key: string): Address {
  const val = process.env[key]?.trim();
  if (!val || !isAddress(val) || val.toLowerCase() === zeroAddress) {
    throw new Error(`Missing or invalid required address env var: ${key}`);
  }
  return getAddress(val);
}

function requirePrivateKeyEnv(key: string): Hex {
  const val = process.env[key]?.trim();
  if (!val || !/^0x[0-9a-fA-F]{64}$/.test(val)) {
    throw new Error(`Missing or invalid required private key env var: ${key}`);
  }
  return val as Hex;
}

function loadOrCreatePersistentStoreSecret(dataDir: string): string {
  const fromEnv = process.env.STORE_ENCRYPTION_KEY?.trim();
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  const keyFile = resolve(dataDir, ".store-key");
  if (existsSync(keyFile)) {
    return readFileSync(keyFile, "utf8").trim();
  }
  const generated = randomBytes(32).toString("hex");
  writeFileSync(keyFile, generated + "\n", { mode: 0o600 });
  return generated;
}

async function main() {
  const port = Number(envOrDefault("PORT", "8787"));
  const chainId = Number(envOrDefault("CHAIN_ID", "97"));
  const rpcUrl = envOrDefault("RPC_URL", "https://bsc-testnet-rpc.publicnode.com");
  const archiveRpcUrl = envOrDefault("ARCHIVE_RPC_URL", "https://97.rpc.thirdweb.com");
  const seedTokens = envOrDefault("SEED_TOKENS", "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => isAddress(s));
  const pool = requireAddressEnv("POOL_ADDRESS");
  const registry = requireAddressEnv("REGISTRY_ADDRESS");
  const wrappedNative = getAddress(
    envOrDefault("WBNB_ADDRESS", "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd") as Address
  );
  const pcsFactory = getAddress(
    envOrDefault("PCS_V2_FACTORY", "0x6725F303b657a9451d8BA641348b6761A6CC7a17") as Address
  );
  const pcsRouter = getAddress(
    envOrDefault("PCS_V2_ROUTER", "0xD99D1c33F9fC3444f8101754aBC46c52416550D1") as Address
  );
  const presetId = BigInt(envOrDefault("PRESET_ID", "9004001"));
  const deployBlock = BigInt(envOrDefault("DEPLOY_BLOCK", "150682007"));
  const publicBase = envOrDefault("PUBLIC_BASE", `http://127.0.0.1:${port}`);
  const dataDir = resolve(envOrDefault("DATA_DIR", ".tmp/keeper-relayer"));
  mkdirSync(dataDir, { recursive: true });

  const relayerKey = requirePrivateKeyEnv("RELAYER_PRIVATE_KEY");
  const keeperKey = requirePrivateKeyEnv("KEEPER_PRIVATE_KEY");
  const issuerKey = requirePrivateKeyEnv("ISSUER_PRIVATE_KEY");

  const relayerAccount = privateKeyToAccount(relayerKey);
  const keeperAccount = privateKeyToAccount(keeperKey);
  const issuerAccount = privateKeyToAccount(issuerKey);

  // Enforce strict role separation: all 3 operational addresses MUST be pairwise distinct
  const uniqueAddrs = new Set([
    relayerAccount.address.toLowerCase(),
    keeperAccount.address.toLowerCase(),
    issuerAccount.address.toLowerCase(),
  ]);
  if (uniqueAddrs.size !== 3) {
    throw new Error("Role isolation violation: RELAYER_PRIVATE_KEY, KEEPER_PRIVATE_KEY, and ISSUER_PRIVATE_KEY must derive 3 distinct addresses");
  }

  const dbPath = resolve(dataDir, "jobs.sqlite");
  const marketDbPath = resolve(dataDir, "market.sqlite");
  const encKey = deriveAesKey(loadOrCreatePersistentStoreSecret(dataDir));
  const store = new DurableJobStore({ dbPath, encryptionKey: encKey });
  const limiter = new SlidingWindowLimiter();
  const media = new MediaStore({
    dataDir,
    publicBase,
    strictUploadOrigin: true,
  });

  const publicClient = createPublicClient({
    chain: bscTestnet,
    transport: http(rpcUrl),
  });

  const archiveClient =
    archiveRpcUrl && archiveRpcUrl !== rpcUrl
      ? createPublicClient({
          chain: bscTestnet,
          transport: http(archiveRpcUrl),
        })
      : undefined;

  // Startup on-chain provenance & signer self-check
  const [actualChainId, coreAddr, toolsAddr, relayerBal, keeperBal] = await Promise.all([
    publicClient.getChainId(),
    publicClient.readContract({ address: registry, abi: REGISTRY_ABI, functionName: "openFourCore" }) as Promise<Address>,
    publicClient.readContract({ address: registry, abi: REGISTRY_ABI, functionName: "openFourTool" }) as Promise<Address>,
    publicClient.getBalance({ address: relayerAccount.address }),
    publicClient.getBalance({ address: keeperAccount.address }),
  ]);

  if (actualChainId !== chainId) {
    throw new Error(`RPC chainId mismatch: expected ${chainId}, got ${actualChainId}`);
  }

  let issuerVerified = false;
  let issuerDisableReason = "";
  try {
    const onChainSigner = getAddress(
      (await publicClient.readContract({
        address: getAddress(coreAddr),
        abi: CORE_ABI,
        functionName: "signer",
      })) as Address
    );
    if (onChainSigner.toLowerCase() === issuerAccount.address.toLowerCase()) {
      issuerVerified = true;
    } else {
      issuerDisableReason = `ISSUER_PRIVATE_KEY (${issuerAccount.address}) != OpenFourCore.signer() (${onChainSigner})`;
    }
  } catch (err) {
    issuerDisableReason = `Failed to verify OpenFourCore.signer(): ${sanitizeLogMessage(err)}`;
  }

  const relayerWallet = createWalletClient({
    account: relayerAccount,
    chain: bscTestnet,
    transport: http(rpcUrl),
  });

  const keeperWallet = createWalletClient({
    account: keeperAccount,
    chain: bscTestnet,
    transport: http(rpcUrl),
  });

  const relayer = new RelayerService({
    chainId,
    pool,
    store,
    limiter,
    instanceId: `relayer-${process.pid}`,
    chain: {
      senderAddress: relayerAccount.address,
      getPendingNonce: (s) => publicClient.getTransactionCount({ address: s, blockTag: "pending" }),
      getLatestNonce: (s) => publicClient.getTransactionCount({ address: s, blockTag: "latest" }),
      verifyAndSimulateClaim: async ({ token, proof, signals }) => {
        try {
          const decoded = decodeGroth16ProofForSolidity(proof);
          await publicClient.simulateContract({
            address: pool,
            abi: POOL_ABI,
            functionName: "zkClaim",
            args: [token, decoded.pA, decoded.pB, decoded.pC, signals],
            account: relayerAccount,
          });
          return { ok: true };
        } catch (err) {
          const msg = err instanceof Error ? err.message.toLowerCase() : "";
          if (msg.includes("alreadyspent")) return { ok: false, reason: "alreadySpent" };
          if (msg.includes("notsettled")) return { ok: false, reason: "notReady" };
          return { ok: false, reason: "invalidProof" };
        }
      },
      signTransaction: async ({ to, data, value, nonce, gasBumpLevel }) => {
        const gasPrice = await publicClient.getGasPrice();
        const bumped = gasPrice + (gasPrice * BigInt(gasBumpLevel * 20)) / 100n;
        const signedTx = await relayerWallet.signTransaction({
          to,
          data,
          value,
          nonce,
          gas: 600_000n,
          gasPrice: bumped,
        });
        return { signedTx, txHash: keccak256(signedTx) };
      },
      broadcastRawTransaction: (signedTx) =>
        publicClient.sendRawTransaction({ serializedTransaction: signedTx }),
      getReceiptStatus: async (txHash: Hash) => {
        try {
          const r = await publicClient.getTransactionReceipt({ hash: txHash });
          return r.status === "success" ? "confirmed" : "reverted";
        } catch {
          return "pending";
        }
      },
      findClaimedByNullifier: async (token, nullifier) => {
        try {
          const logs = await publicClient.getLogs({
            address: pool,
            event: POOL_ABI.find((i) => i.type === "event" && i.name === "Claimed") as never,
            args: { token, nullifier } as never,
            fromBlock: deployBlock,
            toBlock: "latest",
          });
          const first = logs[0] as unknown as {
            transactionHash?: Hash;
            args?: { recipient?: Address };
          } | undefined;
          if (first?.transactionHash && first.args?.recipient) {
            return { txHash: first.transactionHash, recipient: first.args.recipient };
          }
          return null;
        } catch {
          return null;
        }
      },
    },
  });

  const keeper = new KeeperService({
    chainId,
    pool,
    store,
    instanceId: `keeper-${process.pid}`,
    chain: {
      senderAddress: keeperAccount.address,
      getPendingNonce: (s) => publicClient.getTransactionCount({ address: s, blockTag: "pending" }),
      signTransaction: async ({ to, data, value, nonce, gasBumpLevel }) => {
        const gasPrice = await publicClient.getGasPrice();
        const bumped = gasPrice + (gasPrice * BigInt(gasBumpLevel * 20)) / 100n;
        const signedTx = await keeperWallet.signTransaction({
          to,
          data,
          value,
          nonce,
          gas: 2_500_000n,
          gasPrice: bumped,
        });
        return { signedTx, txHash: keccak256(signedTx) };
      },
      broadcastRawTransaction: (signedTx) =>
        publicClient.sendRawTransaction({ serializedTransaction: signedTx }),
      getReceiptStatus: async (txHash: Hash) => {
        try {
          const r = await publicClient.getTransactionReceipt({ hash: txHash });
          return r.status === "success" ? "confirmed" : "reverted";
        } catch {
          return "pending";
        }
      },
    },
  });

  const issuer = new CreationSignerService({
    presetId,
    wrappedNative,
    poolAddress: pool,
    media,
    allowLocalUri: chainId === 97 || chainId === 31337,
    signer: {
      signCreateTokenPayload: async (p) => {
        const payload = (await publicClient.readContract({
          address: getAddress(toolsAddr),
          abi: TOOLS_ABI,
          functionName: "getCreateTokenSigningPayload",
          args: [
            p.caller,
            p.requestId,
            p.presetId,
            p.validTimestamp,
            p.createFee,
            p.presaleQuote,
            p.antiSniperEnabled,
            p.partner,
            p.initParamsTuple,
          ],
        })) as Hex;
        return issuerAccount.signMessage({ message: { raw: keccak256(payload) } });
      },
    },
  });

  if (!issuerVerified) {
    issuer.setEnabled(false);
    console.error(`[0xFour issuer] DISABLED (returning 503 while keeper/relayer stay active): ${issuerDisableReason}`);
  }

  const indexer = new MarketIndexer({
    dbPath: marketDbPath,
    client: publicClient,
    archiveClient,
    core: getAddress(coreAddr),
    pool,
    wbnb: wrappedNative,
    pcsFactory,
    presetId,
    deployBlock,
    confirmations: 3n,
    media,
  });

  // Startup crash reconciliation
  await relayer.reconcileInFlight();
  await keeper.reconcileInFlight();

  const server = createServiceHttpServer({
    store,
    relayer,
    issuer,
    media,
    indexer,
    healthContext: {
      chainId,
      network: chainId === 97 ? "bsc-testnet" : `chain-${chainId}`,
      deployBlock: deployBlock.toString(),
      presetId: presetId.toString(),
      relayerAddress: relayerAccount.address,
      keeperAddress: keeperAccount.address,
      issuerAddress: issuerAccount.address,
      addresses: {
        registry,
        core: getAddress(coreAddr),
        tools: getAddress(toolsAddr),
        pool,
        wrappedNative,
        pcsFactory,
        pcsRouter,
      },
    },
  });

  server.listen(port, () => {
    console.log(
      `[0xFour keeper-relayer] listening on http://127.0.0.1:${port} ` +
        `(chainId=${chainId}, pool=${pool}, relayer=${relayerAccount.address} [${formatEther(relayerBal)} BNB], ` +
        `keeper=${keeperAccount.address} [${formatEther(keeperBal)} BNB], issuer=${issuerAccount.address})`
    );
  });

  void (async () => {
    for (const t of seedTokens) {
      await indexer.ensureTokenIndexed(t).catch(() => {});
    }
    const res = await indexer.syncOnce();
    console.log(`[0xFour indexer] synced to block ${res.indexedBlock}/${res.headBlock} (${res.tokenCount} tokens)`);
  })().catch((err) => {
    console.warn("[0xFour indexer] initial sync warning:", sanitizeLogMessage(err));
  });

  setInterval(() => {
    void indexer.syncOnce().catch(() => {});
  }, 6000);
}

void main();
