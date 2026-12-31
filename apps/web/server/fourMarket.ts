import { getAddress, isAddress, type Address } from "viem";
import { SingleFlightCache } from "./cache.ts";
import { fourIconPath, readBounded } from "./dex.ts";

const base = "https://four.meme/meme-api/v1/";
const imageOrigin = "https://static.four.meme";
const imagePath = /^\/market\/[a-z0-9_-]{1,89}\.(?:webp|png|jpe?g|gif|avif)$/i;

export interface FourCandidate {
  address: Address;
  name: string;
  symbol: string;
  image?: string;
  launchedAt?: number;
}

export interface FourDiscovery {
  candidates: FourCandidate[];
  partial: boolean;
  fetched: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

export function parseFourRows(body: unknown): FourCandidate[] {
  const rows = isRecord(body) && Array.isArray(body.data) ? body.data : [];
  const parsed: FourCandidate[] = [];
  for (const item of rows) {
    if (!isRecord(item) || typeof item.tokenAddress !== "string" || !isAddress(item.tokenAddress)) continue;
    const name = text(item.name, 80);
    const symbol = text(item.shortName, 40);
    if (!name || !symbol) continue;
    const candidate: FourCandidate = { address: getAddress(item.tokenAddress), name, symbol };
    const image = typeof item.img === "string" && imagePath.test(item.img) ? fourIconPath(imageOrigin + item.img) : undefined;
    if (image) candidate.image = image;
    if (typeof item.createDate === "string" && /^\d{10,13}$/.test(item.createDate)) {
      const millis = Number(item.createDate);
      if (Number.isSafeInteger(millis) && millis >= 1_577_836_800_000 && millis <= Date.now() + 86_400_000)
        candidate.launchedAt = Math.floor(millis / 1000);
    }
    parsed.push(candidate);
  }
  return parsed;
}

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, limit) : "";
}

async function request(path: string, body: Record<string, unknown>) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("four_api_unavailable");
  }
  return JSON.parse((await readBounded(response, 2 * 1024 * 1024)).toString("utf8")) as unknown;
}

const cache = new SingleFlightCache<FourDiscovery>({ maxEntries: 1, ttlMs: 30_000 });

export async function discoverFour(): Promise<FourDiscovery> {
  return cache.getOrLoad("market", async () => {
    const pages = await Promise.allSettled([
      request("public/token/search", { type: "NEW", listType: "NOR", pageIndex: 1, pageSize: 80, status: "ALL", sort: "DESC", symbol: "BNB" }),
      request("public/token/search", { type: "HOT", listType: "NOR", pageIndex: 1, pageSize: 80, status: "ALL", sort: "DESC", symbol: "BNB" }),
      request("public/token/ranking", { type: "VOL_DAY_1", pageSize: 80, symbol: "BNB" }),
    ]);
    const partial = pages.some((page) => page.status === "rejected");
    const seen = new Set<string>();
    const candidates: FourCandidate[] = [];
    for (const page of pages) {
      if (page.status !== "fulfilled") continue;
      for (const candidate of parseFourRows(page.value)) {
        const key = candidate.address.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(candidate);
      }
    }
    return { candidates, partial, fetched: Math.floor(Date.now() / 1000) };
  });
}

export function peekFour(address: Address) {
  return cache.get("market")?.candidates.find((candidate) => candidate.address.toLowerCase() === address.toLowerCase());
}

export function resetFourDiscovery() {
  cache.clear();
}
