import { isAddressEqual, zeroAddress, type Address, type PublicClient } from "viem";
import { abi, helper, manager, router, wbnb } from "./bsc.ts";

type Reader = Pick<PublicClient, "readContract">;
export async function projectTax(client: Reader, token: Address, buy: boolean, blockNumber: bigint) {
  const info = await client.readContract({
    address: manager,
    abi,
    functionName: "_tokenInfos",
    args: [token],
    blockNumber,
  });
  if (!isAddressEqual(info[0], token) || info[1] !== zeroAddress) throw Error("Classic market changed");
  const creator = Number((info[2] >> 10n) & 63n);
  if (creator !== 8 && creator !== 9) return undefined;
  const rate = await client.readContract({
    address: token,
    abi,
    functionName: buy ? "feeRateBuy" : "feeRateSell",
    blockNumber,
  });
  if (rate >= 100n) throw Error("Invalid project tax");
  return Number(rate);
}
function requireMarket(target: Address, currency: Address) {
  if (!isAddressEqual(target, manager) || currency !== zeroAddress)
    throw Error("Wrong Classic manager or quote asset");
}
export async function classicBuy(client: Reader, token: Address, amount: bigint, blockNumber: bigint) {
  const estimate = (budget: bigint) =>
    client.readContract({
      address: helper,
      abi,
      functionName: "tryBuy",
      args: [token, 0n, budget],
      blockNumber,
    });
  const [[target, currency, out, cost, fee, value, , funds], tax] = await Promise.all([
    estimate(amount),
    projectTax(client, token, true, blockNumber),
  ]);
  requireMarket(target, currency);
  // In the replayed TaxToken9 deployment, the helper spends the whole
  // budget on curve + protocol fee, ignoring the project tax. Re-quote the
  // smaller curve budget. Never change msg.value or the user's slippage.
  if (tax) {
    const projectFee = (cost * BigInt(tax)) / 100n;
    if (value < cost + fee + projectFee) {
      const budget = (value * (cost + fee)) / (cost + fee + projectFee);
      const [issuer, quote, net, , netFee] = await estimate(budget);
      requireMarket(issuer, quote);
      if (net > out || net <= 0n) throw Error("Invalid tax quote");
      return { output: net, fee: netFee, value, funds, tax };
    }
  }
  return { output: out, fee, value, funds, tax };
}
export async function classicSell(client: Reader, token: Address, amount: bigint, blockNumber: bigint) {
  const [[target, currency, out, fee], tax] = await Promise.all([
    client.readContract({
      address: helper,
      abi,
      functionName: "trySell",
      args: [token, amount],
      blockNumber,
    }),
    projectTax(client, token, false, blockNumber),
  ]);
  requireMarket(target, currency);
  let gross = out + fee;
  if (!tax) return { output: out, gross, fee, tax };
  const info = await client.readContract({
    address: helper,
    abi,
    functionName: "getTokenInfo",
    args: [token],
    blockNumber,
  });
  const rate = info[4];
  // Different helper versions can report either pre- or post-project tax.
  // Check against the independently reported protocol fee before deducting.
  if (rate === 0n || fee <= info[5]) throw Error("Cannot verify curve fee");
  const feeFor = (base: bigint) => (base * rate) / 10000n;
  if (feeFor(gross) === fee) return { output: out - (gross * BigInt(tax)) / 100n, gross, fee, tax };
  const reconstructed = (gross * 100n) / (100n - BigInt(tax));
  if (feeFor(reconstructed) !== fee && feeFor(reconstructed - 1n) !== fee)
    throw Error("Inconsistent curve fee");
  gross = reconstructed;
  return { output: out, gross, fee, tax };
}

// TaxToken8/9 switch from quote-side tax to pair transfers after migration.
export async function pcsQuote(
  client: Reader,
  token: Address,
  classic: boolean,
  buy: boolean,
  amount: bigint,
  blockNumber: bigint,
) {
  const tax = classic ? await projectTax(client, token, buy, blockNumber) : undefined;
  const credit = (n: bigint) => n - (n * BigInt(tax ?? 0)) / 100n;
  const path: Address[] = buy ? [wbnb, token] : [token, wbnb];
  const [, out] = await client.readContract({
    address: router,
    abi,
    functionName: "getAmountsOut",
    args: [buy ? amount : credit(amount), path],
    blockNumber,
  });
  if (!out) throw Error("Empty PCS quote");
  return { output: buy ? credit(out) : out, tax, path };
}
