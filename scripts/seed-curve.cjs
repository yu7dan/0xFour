// Exercise the local SHDW market to provide actual candles on a fresh demo fork.
const { ethers } = require("../backend/node_modules/ethers");
const deployment = require("../deployments/local-fork.json");
async function main() {
  const provider = new ethers.JsonRpcProvider(
    "http://127.0.0.1:8545",
    undefined,
    { cacheTimeout: -1, pollingInterval: 100 },
  );
  if (
    (await provider.getNetwork()).chainId !== 31337n ||
    deployment.chainId !== 31337 ||
    !(await provider.send("web3_clientVersion", []))
      .toLowerCase()
      .includes("hardhat")
  )
    throw Error("Expected a local Hardhat chain");
  const { tokens } = await (
    await fetch("http://127.0.0.1:4000/api/tokens")
  ).json();
  const target = tokens.find(
    (t) => t.symbol === "SHDW" && t.privacy?.lifecyclePhase === 2,
  );
  if (
    !target ||
    tokens.length !== 3 ||
    target.priceHistory?.length !== 1 ||
    tokens.some((t) => t.symbol === "VEIL" && t.commitCount)
  )
    throw Error("Expected a fresh demo deployment");
  const signer = await provider.getSigner(8);
  const core = new ethers.Contract(
    deployment.addresses.core,
    [
      "function createToken(bytes,bytes) payable",
      "function buyByBudget(address,uint256,uint256,uint256,bytes) payable",
      "function sell(address,uint256,uint256,uint256,bytes)",
    ],
    signer,
  );
  const erc20 = new ethers.Contract(
    target.address,
    [
      "function approve(address,uint256) returns (bool)",
      "function balanceOf(address) view returns (uint256)",
    ],
    signer,
  );
  await (
    await erc20.approve(deployment.addresses.core, ethers.parseEther("250000"))
  ).wait();
  // Positive sizes in milli-BNB, negative sizes in thousands of SHDW.
  for (const size of [
    122, 34, -17, 48, -9, -16, 11, 26, 55, -24, 13, 20, -13, 35, -21, 19, 43,
    -12, 16, 31,
  ]) {
    await provider.send("evm_increaseTime", [61]);
    const amount = ethers.parseEther(
      String(size > 0 ? size / 1000 : -size * 1000),
    );
    const tx =
      size > 0
        ? await core.buyByBudget(target.address, amount, 1n, 0n, "0x", {
            value: amount,
          })
        : await core.sell(target.address, amount, 1n, 0n, "0x");
    await tx.wait();
  }
  // V2 charts must use pool swaps after migration, independently of the curve.
  const obsd = tokens.find((t) => t.symbol === "OBSD" && t.pcsPair);
  const owner = await signer.getAddress();
  const router = new ethers.Contract(
    "0xD99D1c33F9fC3444f8101754aBC46c52416550D1",
    [
      "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256,address[],address,uint256) payable",
      "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)",
    ],
    signer,
  );
  const path = [deployment.addresses.wrappedNative, obsd.address];
  await (
    await erc20
      .attach(obsd.address)
      .approve(router.target, ethers.parseEther("60000"))
  ).wait();
  const deadline = (await provider.getBlock("latest")).timestamp + 3600;
  for (const size of [
    21, 15, -4, 12, 17, -9, 6, -3, -5, 9, 14, -7, 25, 8, -4, 13,
  ]) {
    await provider.send("evm_increaseTime", [61]);
    const tx =
      size > 0
        ? await router.swapExactETHForTokensSupportingFeeOnTransferTokens(
            1n,
            path,
            owner,
            deadline,
            { value: ethers.parseEther(String(size / 1000)) },
          )
        : await router.swapExactTokensForETHSupportingFeeOnTransferTokens(
            ((await erc20.attach(obsd.address).balanceOf(owner)) *
              BigInt(-size)) /
              20n,
            1n,
            [...path].reverse(),
            owner,
            deadline,
          );
    await tx.wait();
  }

  // Leave a longer public order window alongside the short VEIL walkthrough.
  async function post(route, body) {
    const response = await fetch("http://127.0.0.1:4000/api/" + route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error || route);
    return data;
  }
  const project = { name: "Orbit Cat", symbol: "ORBT" };
  const { tokenUri } = await post("metadata", {
    ...project,
    description:
      "Public sealed launch on the local demo fork. Place an order during the first 24 hours and reveal it in the next two hours.",
  });
  const signed = await post("create-sign", {
    ...project,
    caller: owner,
    tokenUri,
    commitDuration: 86400,
    revealDuration: 7200,
  });
  if (signed.coreAddress !== core.target || BigInt(signed.value) !== 0n)
    throw Error("Unexpected contract or creation fee");
  await (await core.createToken(signed.createArgs, signed.signature)).wait();
  provider.destroy();
}
main().catch((e) => {
  console.error(e.shortMessage || e.message);
  process.exitCode = 1;
});
