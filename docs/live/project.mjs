// Read the preset's public Core, vault and privacy module at the same block.
// No wallet, private API, token-provided URL or external ABI fetch is needed.
import { registration } from "../verify-testnet.mjs";
import { projectSnapshot } from "./chain.mjs";

export const pilotToken = "0x2deb7e2ebe5caca487bfd329987617abd7fb68e5";
const wrapped = "0xae13d989dac2f0debff460ac112a837c89baa7cd";
const verifier = "0x55ed59ce6913135441ba5f706734cab2ef1c5343";
function check(ok) {
  if (!ok) throw Error("Unsupported or incomplete project");
}
function words(raw, count) {
  check(typeof raw === "string" && raw.length <= 8194 &&
    /^0x(?:[0-9a-f]{64})+$/i.test(raw));
  const list = raw.slice(2).match(/.{64}/g);
  if (count) check(list.length === count);
  return list;
}
function uint(word) {
  return BigInt("0x" + word);
}
function number(word) {
  const n = Number(uint(word));
  check(Number.isSafeInteger(n));
  return n;
}
function addressOf(word) {
  check(/^0{24}/.test(word) && uint(word) !== 0n);
  return "0x" + word.slice(24).toLowerCase();
}
function units(n) {
  const s = n.toString().padStart(19, "0");
  return (s.slice(0, -18) + "." + s.slice(-18)).replace(/\.?0+$/, "");
}
function text(words, pointer, max) {
  const start = number(pointer) / 32;
  check(Number.isInteger(start) && start >= 20 && start < words.length);
  const length = number(words[start]);
  check(length > 0 && length <= max && start + Math.ceil(length / 32) < words.length);
  const data = words.slice(start + 1).join("").slice(0, length * 2);
  const bytes = Uint8Array.from(data.match(/../g), (byte) => parseInt(byte, 16));
  const label = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  check(label.trim() && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(label));
  return label;
}

export async function readProject(input, snapshot = projectSnapshot) {
  check(typeof input === "string" && /^0x[0-9a-f]{40}$/i.test(input));
  const address = input.toLowerCase();
  return snapshot(async (call, block, timestamp) => {
    // OpenFourCore.tokens(address) is a flat return with two dynamic strings.
    const token = words(await call(registration.core,
      "0xe4860339" + address.slice(2).padStart(64, "0")));
    check(token.length >= 24 && uint(token[2]) === BigInt(registration.preset) &&
      addressOf(token[3]) === address && uint(token[17]) === 1n &&
      addressOf(token[9]) === wrapped && number(token[16]) >= registration.block &&
      number(token[16]) <= block);
    const creator = addressOf(token[1]), vault = addressOf(token[10]);
    const custom = addressOf(token[15]);
    const sale = uint(token[7]), target = uint(token[8]);
    check(sale > 0n && sale < uint(token[6]) && target > 0n);
    const name = text(token, token[4], 256), symbol = text(token, token[5], 64);
    const scalar = async (to, selector) => uint(words(await call(to, selector), 1)[0]);
    const [cfg, phase, remaining, raised, migrated, reveals, trades] = await Promise.all([
      call(custom, "0x9d398b92").then(raw => words(raw, 6)), // getPrivacyConfig
      scalar(vault, "0xb1c9fe6e"), // phase
      scalar(vault, "0x13e4930d"), // remainingForSale
      scalar(vault, "0xc5c4744c"), // totalRaised
      scalar(custom, "0x2c678c64"), // migrated
      scalar(custom, "0xaed5be35"), // revealCount
      scalar(custom, "0xe16bf057"), // openTradeCount
    ]);
    const commitEnd = number(cfg[0]), revealEnd = number(cfg[1]);
    const cap = uint(cfg[3]);
    check(commitEnd > 0 && commitEnd < revealEnd && cap > 0n && cap <= sale &&
      addressOf(cfg[4]) === registration.router && addressOf(cfg[5]) === verifier &&
      remaining <= sale && phase <= 3n && migrated <= 1n);
    const stage = phase === 3n || migrated === 1n ? "pool"
      : timestamp < commitEnd ? "commit" : timestamp < revealEnd ? "reveal" : "curve";
    return {
      address, name, symbol, creator, vault, stage, block, timestamp,
      commitEnd, revealEnd, gated: uint(cfg[2]) !== 0n,
      sale: units(sale), remaining: units(remaining), raised: units(raised),
      target: units(target), cap: units(cap),
      reveals: String(reveals), trades: String(trades),
      soldBps: Number((sale - remaining) * 10000n / sale),
    };
  });
}
