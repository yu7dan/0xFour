import { ethers } from "ethers";
import type { Profile } from "./deployment";

function origin(value?: string) {
  if (value) {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      value === url.origin &&
      url.hostname.includes(".") &&
      !url.hostname.endsWith(".localhost") &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
    )
      return value;
  }
  throw Error("Expected a bare HTTPS origin");
}

export function configuration(env: NodeJS.ProcessEnv) {
  const profile = env.ZEROXFOUR_PROFILE ?? "local";
  if (profile !== "testnet" && profile !== "local")
    throw Error("Unknown deployment profile");
  if (env.HOST && env.HOST !== "127.0.0.1")
    throw Error("Loopback host required");
  const testnet = profile === "testnet";
  const port = Number(env.PORT || 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid API port");
  const api = testnet
    ? origin(env.PUBLIC_BASE_URL)
    : env.PUBLIC_BASE_URL || "http://127.0.0.1:" + port;
  const origins = testnet
    ? [origin(env.ZEROXFOUR_WEB_ORIGIN)]
    : ["http://127.0.0.1:3000", "http://localhost:3000"];
  if (
    testnet &&
    (env.CORE_SIGNER_PRIVATE_KEY ||
      env.RELAYER_PRIVATE_KEY ||
      env.DEPLOYER_PRIVATE_KEY ||
      env.ZEROXFOUR_TESTNET_DEPLOYER_KEY ||
      env.ZEROXFOUR_TESTNET_OWNER_KEY ||
      env.ZEROXFOUR_ACCESS_HASH)
  )
    throw Error(
      "Remove development, administrator and gateway credentials from testnet API environment",
    );
  return {
    profile: profile as Profile,
    testnet,
    port,
    api,
    origins,
    chainId: testnet ? (97 as const) : (31337 as const),
    manifest: testnet ? "bsc-testnet.json" : "local-fork.json",
  };
}

export function testnetKeys(
  env: NodeJS.ProcessEnv,
  manifest: {
    signerAddress: string;
    ownerAddress?: string;
    treasury?: string;
    deployer?: string;
  },
) {
  const core = env.ZEROXFOUR_TESTNET_SIGNER_KEY;
  const relay = env.ZEROXFOUR_TESTNET_RELAYER_KEY;
  if (!core || !relay) throw Error("Dedicated testnet credentials required");
  try {
    const signer = new ethers.Wallet(core).address;
    const relayer = new ethers.Wallet(relay).address;
    const owner = ethers.getAddress(manifest.ownerAddress ?? manifest.signerAddress);
    const offline = new Set([owner]);
    for (const role of [manifest.treasury, manifest.deployer]) {
      if (role !== undefined) offline.add(ethers.getAddress(role));
    }
    // Only allow the original shared-role deployment for local .test rehearsals.
    const web = origin(env.ZEROXFOUR_WEB_ORIGIN);
    const rehearsal =
      !manifest.ownerAddress &&
      new URL(web).hostname.endsWith(".test") &&
      (env.PUBLIC_BASE_URL ?? web) === web;
    if (
      signer === ethers.getAddress(manifest.signerAddress) &&
      (rehearsal || !offline.has(signer)) &&
      relayer !== signer &&
      !offline.has(relayer)
    )
      return { core, relay };
  } catch {}
  throw Error("Testnet account mismatch or duplicate");
}

// Closed beta ceiling for the single API process. Does not trust proxy-supplied IPs.
export function budget(max: number, windowMs = 60_000) {
  let start = 0,
    used = 0;
  return (now = Date.now()) => {
    if (now - start >= windowMs) {
      start = now;
      used = 0;
    }
    return ++used <= max;
  };
}

export function imageExt(data: Buffer) {
  if (
    data.length > 12 &&
    data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  )
    return ".png";
  if (data.length > 4 && data[0] === 255 && data[1] === 216 && data[2] === 255)
    return ".jpg";
  if (
    data.length > 12 &&
    data.toString("ascii", 0, 4) === "RIFF" &&
    data.toString("ascii", 8, 12) === "WEBP"
  )
    return ".webp";
  return null;
}
