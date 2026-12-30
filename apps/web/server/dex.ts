import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getAddress, isAddress, type Address } from "viem";
import { wbnb } from "../src/lib/bsc.ts";
import type { DexBoard, DexListing, Listing, Snapshot } from "../src/lib/spot.ts";
import { freshnessSec } from "./telemetry.ts";

type Point = Pick<DexListing, "pairId" | "usd" | "volume24" | "change24" | "cap" | "liquidity" | "image"> & {
  address: Address;
  pool: boolean;
};
const metric = (v: unknown, signed = false) =>
  typeof v === "number" && Number.isFinite(v) && (signed || v >= 0) ? v : null;
export function parsePoint(data: unknown): Point | undefined {
  if (!data || typeof data !== "object") return;
  const p = data as {
    chainId?: string;
    dexId?: string;
    labels?: unknown;
    baseToken?: { address?: string };
    quoteToken?: { address?: string };
    pairAddress?: string;
    priceUsd?: string;
    volume?: { h24?: unknown };
    priceChange?: { h24?: unknown };
    marketCap?: unknown;
    liquidity?: { usd?: unknown };
    info?: { imageUrl?: string };
  };
  const a = p.baseToken?.address,
    id = p.pairAddress;
  if (
    p.chainId !== "bsc" ||
    typeof a !== "string" ||
    !isAddress(a) ||
    typeof id !== "string" ||
    typeof p.quoteToken?.address !== "string" ||
    p.quoteToken.address.toLowerCase() !== wbnb.toLowerCase()
  )
    return;
  const pool =
    p.dexId === "pancakeswap" && Array.isArray(p.labels) && p.labels.includes("v2") && isAddress(id);
  if (!pool && !(p.dexId === "fourmeme" && id.toLowerCase() === a.toLowerCase() + ":4meme")) return;
  const usd = Number(p.priceUsd);
  if (!Number.isFinite(usd) || usd <= 0) return;
  const url = p.info?.imageUrl;
  const image =
    typeof url === "string"
      ? url.match(/^https:\/\/cdn\.dexscreener\.com\/cms\/images\/[a-zA-Z0-9_-]{8,100}(?=\?|$)/)?.[0]
      : undefined;
  return {
    address: getAddress(a),
    pool,
    pairId: id.toLowerCase(),
    usd,
    volume24: metric(p.volume?.h24),
    change24: metric(p.priceChange?.h24, true),
    cap: metric(p.marketCap),
    liquidity: metric(p.liquidity?.usd),
    image: image?.split("/").at(-1),
  };
}
export function matchPoints(points: Point[], tokens: Listing[], pairs: Map<Address, Address>): DexListing[] {
  const known = new Map(tokens.map((t) => [t.address, t]));
  const selected = new Map<Address, DexListing>();
  for (const { address, pool, ...stats } of points) {
    const t = known.get(address);
    if (!t || t.graduated !== pool || (pool && pairs.get(address)?.toLowerCase() !== stats.pairId)) continue;
    if (!selected.has(address))
      selected.set(address, { ...t, ...stats, image: stats.image && iconPath(stats.image) });
  }
  return [...selected.values()].sort((a, b) => (b.volume24 ?? -1) - (a.volume24 ?? -1));
}
async function read(path: string) {
  const res = await fetch("https://api.dexscreener.com/" + path, {
    signal: AbortSignal.timeout(5500),
    redirect: "error",
  });
  if (!res.ok) throw Error("dex_unavailable");
  const body = await res.json();
  const rows = Array.isArray(body) ? body : body?.pairs;
  if (!Array.isArray(rows)) throw Error("invalid_dex");
  return rows
    .slice(0, 100)
    .map(parsePoint)
    .filter((p): p is Point => !!p);
}
export function createBoard(
  feed: () => Promise<Snapshot>,
  verify: (candidates: Address[], block: bigint) => Promise<Listing[]>,
  pairMap: (tokens: Address[], block: bigint) => Promise<Map<Address, Address>>,
) {
  async function collect(): Promise<DexBoard> {
    const { listings, to } = await feed();
    const paths: string[] = [];
    for (let i = 0; i < listings.length; i += 30)
      paths.push(
        "tokens/v1/bsc/" +
          listings
            .slice(i, i + 30)
            .map((t) => t.address)
            .join(","),
      );
    // Discovery hints only. Membership and graduation are verified on BSC.
    paths.push("latest/dex/search?q=4444", "latest/dex/search?q=ffff");
    const batches = await Promise.allSettled(paths.map(read));
    if (!batches.some((b) => b.status === "fulfilled")) throw Error("dex_unavailable");
    const points = batches.flatMap((b) => (b.status === "fulfilled" ? b.value : []));
    const known = new Set(listings.map((t) => t.address));
    const extras = [...new Set(points.map((p) => p.address))].filter((a) => !known.has(a));
    let partial = batches.some((b) => b.status === "rejected");
    const block = BigInt(to);
    const added = extras.length
      ? await verify(extras, block).catch(() => {
          partial = true;
          return [];
        })
      : [];
    const tokens = [...listings, ...added];
    const pools = tokens.filter((t) => t.graduated).map((t) => t.address);
    const pairs = pools.length
      ? await pairMap(pools, block).catch(() => {
          partial = true;
          return new Map<Address, Address>();
        })
      : new Map<Address, Address>();
    return { fetched: Math.floor(Date.now() / 1000), listings: matchPoints(points, tokens, pairs), partial };
  }
  // One bounded batch per server, independent of viewers, wallets and typed searches.
  let until = 0,
    task: Promise<DexBoard> | undefined;
  return () => {
    if (!task || Date.now() >= until) {
      until = Infinity;
      task = collect().then(
        (board) => {
          until = Date.now() + freshnessSec.dex * 1000;
          return board;
        },
        (error) => {
          // Bound upstream traffic during an outage without holding failures for the full board TTL.
          until = Date.now() + 2000;
          throw error;
        },
      );
    }
    return task;
  };
}

// Keep a viewer's IP and referrer away from the third-party logo CDN.
// The board and image may land on different instances. Sign only keys from
// verified listings and keep the CDN origin fixed. Local dev uses one process.
const localKey = randomBytes(32);
function iconSignature(key: string) {
  return createHmac("sha256", process.env.CAT_ICON_SIGNING_KEY || localKey)
    .update("0xcat:dex-icon:v1:" + key)
    .digest("base64url");
}
function iconPath(key: string) {
  return "/api/spot/icon/" + key + "?sig=" + iconSignature(key);
}
const icons = new Map<string, Promise<{ type: string; bytes: Uint8Array }>>();
export async function getIcon(key: string, sig?: string | null) {
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(key) || !sig || !/^[a-zA-Z0-9_-]{43}$/.test(sig)) return;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(iconSignature(key)))) return;
  let task = icons.get(key);
  if (!task) {
    task = (async () => {
      const r = await fetch(
        "https://cdn.dexscreener.com/cms/images/" + key + "?width=128&height=128&quality=95&format=auto",
        { signal: AbortSignal.timeout(5000), redirect: "error" },
      );
      const type = r.headers.get("content-type")?.split(";")[0];
      if (
        !r.ok ||
        !type ||
        !["image/png", "image/webp", "image/jpeg", "image/avif"].includes(type) ||
        !r.body
      )
        throw Error();
      const reader = r.body.getReader(),
        parts: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 256000) {
          await reader.cancel();
          throw Error();
        }
        parts.push(value);
      }
      return { type, bytes: Buffer.concat(parts) };
    })();
    if (icons.size >= 120) icons.delete(icons.keys().next().value!);
    icons.set(key, task);
  }
  return task.catch(() => {
    icons.delete(key);
    return undefined;
  });
}
