// The proxy toolkit and Hardhat registration share one operator and one
// sequence of nonces. Reserve each signed transaction before it leaves the
// machine. Never write the raw envelope, secret or constructor data to disk.
const fs = require("node:fs");
const path = require("node:path");
const { publicRpc } = require("./registration-guard");

function deploymentWallet(ethers, provider, key, env = process.env) {
  const { ZEROXFOUR_OPERATOR: operator, ZEROXFOUR_JOURNAL: dir } = env;
  const wallet = new ethers.Wallet(key, provider);
  if (
    !dir ||
    !path.isAbsolute(dir) ||
    wallet.address !== operator ||
    provider._getConnection().url !== publicRpc
  )
    throw Error("Expected a dedicated deployment wallet on BSC testnet");

  wallet.sendTransaction = async (request) => {
    const [chain, nonce, price, estimate] = await Promise.all([
      provider.send("eth_chainId", []),
      provider.getTransactionCount(operator, "pending"),
      provider.send("eth_gasPrice", []),
      provider.estimateGas({
        from: operator,
        to: request.to,
        data: request.data,
        value: request.value,
      }),
    ]);
    const { startNonce } = JSON.parse(
      fs.readFileSync(path.join(dir, "start.json"), "utf8"),
    );
    const gasPrice = BigInt(price);
    const gasLimit = (estimate * 12n + 9n) / 10n;
    if (
      chain !== "0x61" ||
      !Number.isSafeInteger(startNonce) ||
      nonce < startNonce ||
      nonce >= startNonce + 80 ||
      gasPrice <= 0n ||
      gasPrice > 150_000_000n ||
      gasLimit > 8_000_000n ||
      BigInt(request.value ?? 0) > 1_000_000_000n
    )
      throw Error("Unexpected deployment terms");
    if (
      nonce > startNonce &&
      !fs.existsSync(path.join(dir, nonce - 1 + ".confirmed"))
    )
      throw Error("Unconfirmed prior nonce");
    const signed = await wallet.signTransaction({
      chainId: 97,
      type: 0,
      nonce,
      gasLimit,
      gasPrice,
      to: request.to,
      data: request.data,
      value: request.value,
    });
    const hash = ethers.keccak256(signed);
    const save = (suffix, data) =>
      fs.writeFileSync(path.join(dir, nonce + suffix), JSON.stringify(data), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    save(".json", {
      hash,
      nonce,
      operator,
      to: request.to ?? null,
      gasPrice: String(gasPrice),
      gasLimit: String(gasLimit),
    });
    let tx;
    try {
      tx = await provider.broadcastTransaction(signed);
    } catch {
      // The RPC may have accepted the transaction before losing the response.
      tx = await provider.getTransaction(hash);
    }
    if (tx?.hash !== hash) throw Error("Broadcast unconfirmed");
    const receipt = await tx.wait(2, 90000);
    if (
      receipt?.status !== 1 ||
      receipt.hash !== hash ||
      receipt.from !== operator
    )
      throw Error("Unexpected deployment receipt");
    save(".confirmed", {
      hash,
      block: receipt.blockNumber,
      gasUsed: String(receipt.gasUsed),
    });
    return tx;
  };
  return wallet;
}
module.exports = { deploymentWallet };
