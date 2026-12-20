const publicRpc = "https://bsc-testnet-dataseed.bnbchain.org";
function assertRegistration(
  ethers,
  { chain, name, rpcUrl, fork, signer, treasury, expected, apply, source },
) {
  const local =
    name === "localhost" &&
    chain === 31337 &&
    rpcUrl === "http://127.0.0.1:8545";
  const testnet = name === "bsctestnet" && chain === 97 && rpcUrl === publicRpc;
  if (!local && !testnet) throw Error("Unexpected deployment network");
  if (
    testnet &&
    (apply !== "97" || !expected || ethers.getAddress(expected) !== signer)
  )
    throw Error("Explicit testnet operator required");
  if (fork.chainId !== chain || ethers.getAddress(fork.deployer) !== signer)
    throw Error("Unexpected fork or owner");
  if (ethers.getAddress(treasury) === ethers.ZeroAddress)
    throw Error("Invalid treasury");
  const protectedSet = new Set(
    Object.values(source).map((a) => a.toLowerCase()),
  );
  const targets = ["core", "registry", "tools", "feeRouter"].map((key) =>
    ethers.getAddress(fork.addresses[key]).toLowerCase(),
  );
  if (
    new Set(targets).size !== targets.length ||
    targets.some((t) => t === ethers.ZeroAddress || protectedSet.has(t))
  )
    throw Error("Invalid or protected fork target");
}
module.exports = { assertRegistration, publicRpc };
