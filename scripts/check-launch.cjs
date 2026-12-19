// Deterministic format and guard checks. Signing uses ephemeral test identities only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ethers: e } = require("../web/node_modules/ethers");
const {
  checkCreation,
  createdToken,
  normalizedEntries,
  checkMetadata,
} = require("../web/src/lib/launchCheck.ts");
const {
  launchRules,
  projectLinkInput,
} = require("../web/src/lib/launchRules.ts");
const defaults = {
  maxSupply: "1000000",
  saleAmount: "800000",
  raiseAmount: "1",
  fairPrice: "0.000001",
  sealedPct: "40",
  maxPerUserPct: "50",
};
test("launch amounts match integer curve initialization", () => {
  assert.deepEqual(launchRules(defaults), {
    sealedSupply: "320000",
    maxPerParticipant: "160000",
    endPrice: "0.000001833333333333",
    fixedQuote: "0.32",
    error: null,
  });
  assert.equal(
    launchRules({ ...defaults, sealedPct: "39.999999999999999999" })
      .sealedSupply,
    "319999",
  );
  for (const change of [
    { fairPrice: "1e-6" },
    { maxSupply: "-1" },
    { fairPrice: "0.00000125" },
    { saleAmount: "800000.0000000000000000001" },
    { maxSupply: "800000" },
    { saleAmount: "499" },
    { raiseAmount: "0.099999999999999999" },
    { sealedPct: "4.999" },
    { maxPerUserPct: "100.00001" },
  ])
    assert.ok(launchRules({ ...defaults, ...change }).error);
});
test("project links normalize the service and reject credentials or invalid prefixes", () => {
  assert.equal(
    projectLinkInput("https://twitter.com/launch", "x.com/"),
    "https://x.com/launch",
  );
  assert.equal(projectLinkInput("@project", "t.me/"), "https://t.me/project");
  assert.equal(projectLinkInput("example.org", ""), "https://example.org/");
  for (const url of [
    "name@example.org",
    "javascript:foo",
    "https://user:pass@example.org",
    "ftp://example.org",
  ])
    assert.throws(() => projectLinkInput(url, ""));
  assert.throws(() => projectLinkInput("https://example.org/x", "x.com/"));
});
test("allowlist converts decimal and hex once, rejecting addresses and invalid fields", () => {
  assert.deepEqual(normalizedEntries("12,0x0c\n1 2", 31n), ["12", "1", "2"]);
  for (const s of ["0", "", e.ZeroAddress, "31", "-1", "1 ".repeat(4097)])
    assert.throws(() => normalizedEntries(s, 31n));
});
const id = (n) => e.getAddress(e.toBeHex(n, 20)),
  base = "https://test.example.org",
  uri = base + "/api/metadata/1234567890abcdef.json";
test("creator metadata must match the published resource", () => {
  const data = {
    name: "Sample",
    symbol: "DEMO",
    website: "https://example.org/",
  };
  checkMetadata(base, uri, data, { ...data, createdAt: "today" });
  for (const bad of [
    uri + "?a",
    uri.replace("test", "another"),
    base + "/uploads/1.png",
  ])
    assert.throws(() => checkMetadata(base, bad, data, data));
  assert.throws(() => checkMetadata(base, uri, data, { ...data, website: "" }));
});
const a = {
  core: id(1),
  wrappedNative: id(2),
  router: id(3),
  zkVerifier: id(4),
};
const h = { addresses: a, chainId: 31337, presetId: "900040001" };
const req = {
  ...defaults,
  caller: id(5),
  name: "Sample",
  symbol: "DEMO",
  tokenUri: uri,
  commitDuration: 600,
  revealDuration: 300,
  zkMerkleRoot: e.id("test-root"),
  sealedSupplyCap: "320000",
  maxPerParticipant: "160000",
};
const u = e.parseEther;
test("signing binds the complete preset, creator, deadline, chain and transaction value", async () => {
  const auth = e.Wallet.createRandom(),
    coder = e.AbiCoder.defaultAbiCoder();
  const curve = coder.encode(
    ["(uint256,uint256,uint256,uint256)"],
    [[u("320000"), u("0.000001"), u("100"), u("800000")]],
  );
  const trade = coder.encode(
    ["(uint256,uint256,uint16,uint16,address)"],
    [[u("800000"), 0, 0, 0, e.ZeroAddress]],
  );
  const privacy = coder.encode(
    ["(uint64,uint64,bytes32,uint256,address,address)"],
    [[600, 300, req.zkMerkleRoot, u("160000"), a.router, a.zkVerifier]],
  );
  const args = coder.encode(
    [
      "(uint256,uint256,uint256,uint256,uint256,bool,address,(string,string,string,uint256,uint256,uint256,address,bytes32,bytes,bytes,bytes,bytes,bytes,bytes))",
    ],
    [
      [
        11,
        h.presetId,
        4000,
        0,
        0,
        false,
        e.ZeroAddress,
        [
          "Sample",
          "DEMO",
          uri,
          u("1000000"),
          u("800000"),
          u("1"),
          a.wrappedNative,
          e.ZeroHash,
          "0x",
          "0x",
          curve,
          trade,
          "0x",
          privacy,
        ],
      ],
    ],
  );
  const signature = await auth.signMessage(
    e.getBytes(
      e.keccak256(
        e.solidityPacked(
          ["string", "uint256", "address", "bytes32"],
          ["createOpenFourToken", 31337, req.caller, e.keccak256(args)],
        ),
      ),
    ),
  );
  const signed = {
    createArgs: args,
    signature,
    value: "0",
    createFee: "0",
    presaleQuote: "0",
    coreAddress: a.core,
    presetId: h.presetId,
  };
  const verify = (
    request = req,
    s = signed,
    now = 500,
    health = h,
    signer = auth.address,
  ) => checkCreation(health, request, s, now, signer, a.wrappedNative);
  assert.equal(verify(), 11n);
  for (const change of [
    { caller: id(7) },
    { tokenUri: uri + "1" },
    { name: "Changed" },
    { symbol: "XXX" },
    { maxSupply: "1000001" },
    { saleAmount: "700000" },
    { fairPrice: "0.000002" },
    { sealedSupplyCap: "319999" },
    { maxPerParticipant: "159999" },
    { zkMerkleRoot: e.ZeroHash },
    { commitDuration: 601 },
    { revealDuration: 301 },
  ])
    assert.throws(() => verify({ ...req, ...change }));
  for (const change of [
    { value: "1" },
    { createFee: "1" },
    { presaleQuote: "1" },
    { coreAddress: id(8) },
    { createArgs: args + "00" },
    { signature: "0x" },
  ])
    assert.throws(() => verify(req, { ...signed, ...change }));
  for (const t of [399, 4000]) assert.throws(() => verify(req, signed, t));
  assert.throws(() => verify(req, signed, 500, { ...h, chainId: 97 }));
  assert.throws(() => verify(req, signed, 500, h, id(7)));
});
test("a successful receipt must contain a single matching creation from Core", () => {
  const abi = new e.Interface([
    "event TokenCreated(uint256,uint256 indexed,address indexed,address indexed,string,string,uint256,uint256,uint256,uint256,address,address,address,address,address,address,address,string,uint256,bytes)",
  ]);
  const log = {
    ...abi.encodeEventLog("TokenCreated", [
      11,
      h.presetId,
      req.caller,
      id(9),
      req.name,
      req.symbol,
      u(req.maxSupply),
      u(req.saleAmount),
      u(req.raiseAmount),
      u(req.fairPrice),
      a.wrappedNative,
      id(10),
      id(11),
      id(12),
      id(13),
      id(14),
      id(15),
      uri,
      0,
      "0x",
    ]),
    address: a.core,
  };
  const hash = e.id("hash"),
    receipt = { status: 1, hash, from: req.caller, to: a.core, logs: [log] };
  assert.equal(createdToken(h, req, 11n, receipt, hash), id(9));
  for (const change of [
    { status: 0 },
    { logs: [log, log] },
    { logs: [] },
    { logs: [{ ...log, address: id(7) }] },
    { hash: e.ZeroHash },
    { from: id(12) },
  ])
    assert.throws(() =>
      createdToken(h, req, 11n, { ...receipt, ...change }, hash),
    );
  assert.throws(() => createdToken(h, req, 12n, receipt, hash));
});

test("launch recovery is scoped to the deployment and creator and only stores public receipt fields", () => {
  const {
    launchScope,
    packLaunch,
    readLaunch,
  } = require("../web/src/lib/launchCheck.ts");
  const scope = launchScope(h, req.caller);
  assert.notEqual(
    launchScope({ ...h, deployedAt: "fresh-fork" }, req.caller),
    scope,
  );
  assert.notEqual(launchScope({ ...h, chainId: 97 }, req.caller), scope);
  assert.notEqual(
    launchScope({ ...h, addresses: { ...a, core: id(11) } }, req.caller),
    scope,
  );
  assert.notEqual(launchScope(h, id(7)), scope);
  const hash = e.id("test");
  const raw = packLaunch({
    hash,
    requestId: e.MaxUint256,
    req: { ...req, signature: "sensitive", leaves: ["sensitive"] },
  });
  assert.doesNotMatch(
    raw,
    /signature|leaves|sensitive|zkMerkleRoot|commitDuration/,
  );
  const item = readLaunch(raw, req.caller);
  assert.equal(item.requestId, e.MaxUint256);
  assert.equal(item.hash, hash);
  assert.equal(item.req.tokenUri, uri);
  assert.equal(readLaunch(raw, id(7)), null);
  for (const bad of [
    null,
    "{}",
    raw.slice(0, -1),
    raw.replace(hash, "bad"),
    raw.replace("DEMO", ""),
    raw.replace("1000000", "x"),
    raw.replace(String(e.MaxUint256), "-1"),
  ])
    assert.equal(readLaunch(bad, req.caller), null);
});
