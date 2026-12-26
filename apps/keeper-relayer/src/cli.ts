import { resolve } from "node:path";
import { mkdirSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import { POOL_ABI, TOOLS_ABI, REGISTRY_ABI, decodeGroth16ProofForSolidity } from "@0xfour/sdk";
import { deriveAesKey } from "./crypto.js";
import { SlidingWindowLimiter } from "./rate-limit.js";
import { DurableJobStore } from "./store.js";
import { RelayerService } from "./relayer.js";
import { KeeperService } from "./keeper.js";
import { CreationSignerService } from "./issuer.js";
import { createServiceHttpServer } from "./server.js";

function envOrDefault(key: string, fallback: string): string {
  return process.env[key] && process.env[key]!.trim().length > 0 ? process.env[key]!.trim() : fallback;
}

async function main() {
  const port = Number(envOrDefault("PORT", "8787"));
  const chainId = Number(envOrDefault("CHAIN_ID", "97"));
  const rpcUrl = envOrDefault("RPC_URL", "https://97.rpc.thirdweb.com");
  const pool = envOrDefault("POOL_ADDRESS", "0x0000000000000000000000000000000000001004") as Address;
  const registry = envOrDefault("REGISTRY_ADDRESS", "0x0000000000000000000000000000000000001001") as Address;
  const wrappedNative = envOrDefault("WBNB_ADDRESS", "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd") as Address;
  const presetId = BigInt(envOrDefault("PRESET_ID", "9004001"));
  const dataDir = resolve(envOrDefault("DATA_DIR", ".tmp/keeper-relayer"));
  mkdirSync(dataDir, { recursive: true });

  const dbPath = resolve(dataDir, "jobs.sqlite");
  const encKey = deriveAesKey(process.env.STORE_ENCRYPTION_KEY);
  const store = new DurableJobStore({ dbPath, encryptionKey: encKey });
  const limiter = new SlidingWindowLimiter();

  const publicClient = createPublicClient({
    chain: bscTestnet,
    transport: http(rpcUrl),
  });

  const relayerKey = (process.env.RELAYER_PRIVATE_KEY ??
    "0x0000000000000000000000000000000000000000000000000000000000000001") as Hex;
  const keeperKey = (process.env.KEEPER_PRIVATE_KEY ??
    "0x0000000000000000000000000000000000000000000000000000000000000002") as Hex;
  const issuerKey = (process.env.ISSUER_PRIVATE_KEY ??
    "0x0000000000000000000000000000000000000000000000000000000000000003") as Hex;

  const relayerAccount = privateKeyToAccount(relayerKey);
  const keeperAccount = privateKeyToAccount(keeperKey);
  const issuerAccount = privateKeyToAccount(issuerKey);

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
            fromBlock: 0n,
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
    signer: {
      signCreateTokenPayload: async (p) => {
        const toolsAddr = (await publicClient.readContract({
          address: registry,
          abi: REGISTRY_ABI,
          functionName: "openFourTool",
        })) as Address;
        const payload = (await publicClient.readContract({
          address: toolsAddr,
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

  // Startup crash reconciliation
  await relayer.reconcileInFlight();
  await keeper.reconcileInFlight();

  const server = createServiceHttpServer({ store, relayer, issuer });
  server.listen(port, () => {
    console.log(
      `[0xFour keeper-relayer] listening on http://127.0.0.1:${port} (chainId=${chainId}, relayer=${relayerAccount.address}, keeper=${keeperAccount.address})`
    );
  });
}

void main();
