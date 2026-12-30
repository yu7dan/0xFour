// Read-only release check. No wallet, credentials, order or signature is required.
import { setTimeout as delay } from "node:timers/promises";
import { creatorPreset } from "../src/lib/openIssue.ts";

const url = new URL(process.argv[2] || "http://127.0.0.1:8790");
if (
  url.username ||
  url.password ||
  (url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))
)
  throw Error("Use an HTTPS deployment origin or a local HTTP origin");
const token = process.argv[3] || "0x2C9355b92C0e2d6B3C0E1EA6bFD7e5E5e0f34444";
if (!/^0x[0-9a-fA-F]{40}$/.test(token)) throw Error("Invalid test token");
const fresh = (time, ttl = 60) => {
  const age = Date.now() / 1000 - time;
  return Number.isInteger(time) && age >= -30 && age < ttl;
};
const positive = (n) => Number.isFinite(Number(n)) && Number(n) > 0;
const checks = [
  ["health", (v) => v.ok === true],
  ["status", (v) => v.ok === true && v.chainId === 56 && typeof v.uptimeSec === "number" && Boolean(v.dependencies)],
  ["markets", (v) => fresh(v.timestamp) && v.to > v.from && Array.isArray(v.listings)],
  ["dex", (v) => fresh(v.fetched, 90) && Array.isArray(v.listings) && v.partial === false],
  ["issue", (v) => positive(v.target) && Number(v.feeBuy) >= 0 && Number(v.feeSell) >= 0],
  [
    "issue/openfour",
    (v) =>
      v.presetId === creatorPreset &&
      positive(v.target) &&
      Number(v.supply) > Number(v.sale) &&
      positive(v.sale),
  ],
  [
    "token/" + token,
    (v) =>
      fresh(v.timestamp) &&
      v.listing.address.toLowerCase() === token.toLowerCase() &&
      v.venue !== "Unavailable",
  ],
  [
    "quote/" + token + "?side=buy&amount=0.002",
    (v) => fresh(v.timestamp, 45) && positive(v.output) && v.input === "0.002",
  ],
];
async function probe([path, verify]) {
  const name = path.replace(token, "sample").split("?")[0];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const start = Date.now();
    try {
      const response = await fetch(new URL("/api/spot/" + path, url.origin), {
        signal: AbortSignal.timeout(22000),
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!verify(data)) throw Error("stale, incomplete or unexpected data");
      console.log("PASS", name, Date.now() - start, "ms", attempt === 2 ? "after retry" : "");
      return;
    } catch (e) {
      console.warn(attempt === 2 ? "FAIL" : "RETRY", name, e.message.slice(0, 100));
      if (attempt === 2) process.exitCode = 1;
      else await delay(1500);
    }
  }
}
await Promise.all(checks.map(probe));
