import { setTimeout as sleep } from "node:timers/promises";
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import type { Listing } from "../src/lib/spot.ts";
import { SingleFlightCache } from "./cache.ts";
import { fourIconPath, readBounded } from "./icons.ts";

const endpoint = "https://four.meme/meme-api/v1/private/token/get/v2?address=";
const cache = new SingleFlightCache<Partial<Listing>>({ maxEntries: 512, ttlMs: 1_800_000 });
const workers = Array.from({ length: 3 }, () => ({ pending: 0, ready: Promise.resolve() }));
let nextStart = 0, failures = 0, pausedUntil = 0;

function link(value: unknown, hosts?: string[]) {
  if (typeof value !== "string" || value.length > 200 || !/^https:\/\//i.test(value) || /[\s\\\p{Cc}\p{Cf}]/u.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || url.port || url.href.length > 512) return;
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(url.hostname) || /\.(localhost|local|internal)$/.test(url.hostname)) return;
  if (hosts && !hosts.includes(url.hostname)) return;
  return url.href;
}

function parse(body: unknown, address: string) {
  const { code, data } = body as { code?: unknown; data?: Record<string, unknown> };
  if (
    (code !== 0 && code !== "0") || data?.networkCode !== "BSC" ||
    typeof data.address !== "string" || data.address.toLowerCase() !== address
  ) throw Error("invalid_metadata");

  const result: Partial<Listing> = {};
  if (typeof data.image === "string" && data.image.length <= 160) result.image = data.image;
  if (typeof data.launchTime === "number" && Number.isSafeInteger(data.launchTime) &&
      data.launchTime >= 1_577_836_800_000 && data.launchTime <= Date.now() + 86_400_000)
    result.launchedAt = Math.floor(data.launchTime / 1000);
  if (typeof data.userAddress === "string" && isAddress(data.userAddress) && data.userAddress !== zeroAddress)
    result.creator = getAddress(data.userAddress);
  if (typeof data.descr === "string") {
    const text = data.descr.replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Bidi_Control}\u200b\ufeff]/gu, "").trim();
    if (text) result.description = text.slice(0, 500).replace(/[\ud800-\udbff]$/, "");
  }
  const website = link(data.webUrl);
  const twitter = link(data.twitterUrl, ["x.com", "www.x.com", "twitter.com", "www.twitter.com"]);
  const telegram = link(data.telegramUrl, ["t.me", "telegram.me", "telegram.org"]);
  if (website) result.website = website;
  if (twitter) result.twitter = twitter;
  if (telegram) result.telegram = telegram;
  return result;
}

// Coalesce before reserving a slot. Keep both work and request starts bounded
// even if several viewers open different tokens during a feed refresh.
async function load(address: string): Promise<Partial<Listing>> {
  const worker = workers.reduce((a, b) => a.pending <= b.pending ? a : b);
  if (worker.pending >= 9 || Date.now() < pausedUntil) return {};
  worker.pending++;
  const result = worker.ready.then(() => request(address));
  worker.ready = result.then(() => { worker.pending--; });
  return result;
}

async function request(address: string): Promise<Partial<Listing>> {
  try {
    if (Date.now() < pausedUntil) return {};
    const now = Date.now();
    const delay = Math.max(0, nextStart - now);
    nextStart = now + delay + 200;
    if (delay) await sleep(delay);
    if (Date.now() < pausedUntil) return {};
    const response = await fetch(endpoint + address, {
      headers: { Accept: "application/json", "meme-network-code": "0" },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      if (response.status === 429 || response.status === 403) pausedUntil = Date.now() + 60_000;
      await response.body?.cancel();
      throw Error("metadata_unavailable");
    }
    const result = parse(JSON.parse((await readBounded(response, 65536)).toString("utf8")), address);
    failures = 0;
    cache.set(address, result);
    return result;
  } catch {
    if (++failures >= 3) {
      pausedUntil = Math.max(pausedUntil, Date.now() + 30_000);
      failures = 0;
    }
    cache.set(address, {}, 60_000);
    return {};
  }
}

// Keep signatures out of the metadata cache and never return a remote image URL.
function display({ image, ...fields }: Partial<Listing>): Partial<Listing> {
  const path = image && fourIconPath(image);
  return path ? { ...fields, image: path } : fields;
}

export function peekMetadata(address: Address): Partial<Listing> {
  const entry = cache.get(address.toLowerCase());
  return entry ? display(entry) : {};
}

// Call only after on-chain membership verification. Never pass a viewer address.
export async function metadata(address: Address): Promise<Partial<Listing>> {
  if (!isAddress(address) || address === zeroAddress) return {};
  const key = address.toLowerCase();
  return display(await cache.getOrLoad(key, () => load(key), 0));
}
