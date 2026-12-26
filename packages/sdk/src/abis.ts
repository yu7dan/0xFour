import { parseAbi, type Abi } from "viem";

function parseHumanAbi(signatures: readonly string[]): Abi {
  return parseAbi(signatures as never);
}

export const POOL_ABI: Abi = parseHumanAbi([
  "function registry() view returns (address)",
  "function core() view returns (address)",
  "function wrappedNative() view returns (address)",
  "function trustedPresetId() view returns (uint256)",
  "function treasury() view returns (address)",
  "function emptyRoot() view returns (uint256)",
  "function isSettling(address token) view returns (bool)",
  "function isSettled(address token) view returns (bool)",
  "function hasJoined(address token, address participant) view returns (bool)",
  "function hasRefunded(address token, address participant) view returns (bool)",
  "function spent(uint256 domainLaunch, uint256 nullifier) view returns (bool)",
  "function getLaunch(address token) view returns ((uint8 status, address validator, address tokenModule, address vault, address curveModule, address tradeModule, address migrateModule, address customData, bytes32 presetSnapshotHash, uint256 launchId, uint256 domainLaunch, uint256 initialSaleAmount, uint256 denomination, uint8 tier, uint256 capWei, uint16 maxParticipants, uint64 startTime, uint64 endTime, uint64 deadline, uint256 maxPriceWeiPerToken, uint16 maxFeeBps, uint16 participantCount, uint256 currentRoot, uint256 finalRoot, uint256 totalDeposited, uint256 netSpent, uint256 curveQuote, uint256 tokensAcquired, uint256 tokenPerTicket, uint256 refundPerTicket, uint256 claimedTokens, uint256 unclaimedTokens, uint256 paidRefunds, uint256 dueRefunds, uint256 dustToken, uint256 dustBnb, uint256 unpaidDustToken, uint256 unpaidDustBnb, uint256 settledBlock))",
  "function bind(address token)",
  "function join(address token, uint256 commitment) payable",
  "function finalize(address token) returns (uint256 netSpent, uint256 tokensAcquired)",
  "function zkClaim(address token, uint256[2] pA, uint256[2][2] pB, uint256[2] pC, uint256[7] pubSignals)",
  "function cancelExpired(address token)",
  "function refundFor(address token, address participant)",
  "function collectDust(address token)",
  "event Bound(address indexed token, uint256 indexed launchId, uint256 domainLaunch, address customData, address vault)",
  "event Joined(address indexed token, uint256 indexed launchId, address indexed participant, uint16 index, uint256 commitment, uint256 leaf, uint256 root, uint256 denomination)",
  "event Settled(address indexed token, uint256 indexed launchId, uint256 finalRoot, uint16 participantCount, uint256 totalDeposited, uint256 netSpent, uint256 curveQuote, uint256 tokensAcquired, uint256 tokenPerTicket, uint256 refundPerTicket, uint256 dustBnb, uint256 dustToken)",
  "event Cancelled(address indexed token, uint256 indexed launchId, string reason, uint16 participantCount, uint256 totalDeposited)",
  "event Refunded(address indexed token, uint256 indexed launchId, address indexed participant, uint256 amount, address asset)",
  "event Claimed(address indexed token, uint256 indexed launchId, uint256 indexed nullifier, address recipient, uint256 amount, address submitter)",
  "event DustPaid(address indexed token, uint256 indexed launchId, address asset, uint256 amount)",
  "error ZeroAddress()",
  "error UntrustedToken(string reason)",
  "error NotOpen()",
  "error LaunchFull()",
  "error WrongDenomination(uint256 sent, uint256 expected)",
  "error AlreadyJoined()",
  "error InvalidCommitment()",
  "error ZeroLeaf()",
  "error NotEnded()",
  "error AlreadyFinalized()",
  "error DeadlinePassed()",
  "error DeadlineNotReached()",
  "error NotSettled()",
  "error NotTerminal()",
  "error NotParticipant()",
  "error AlreadyRefunded()",
  "error NoRefundDue()",
  "error SettlementReconciliationFailed(string reason)",
  "error FeeCapExceeded(uint256 fee, uint256 maxFee)",
  "error MinOutNotMet(uint256 received, uint256 minOut)",
  "error UnexpectedNativeReceive()",
  "error NoDust()",
  "error NonCanonicalSignal(uint256 index, uint256 value)",
  "error RootMismatch()",
  "error DomainMismatch()",
  "error TierMismatch()",
  "error InvalidRecipient()",
  "error InvalidRelayerPacked()",
  "error InvalidPayoutBind()",
  "error AlreadySpent()",
  "error InvalidProof()",
]);

export const REGISTRY_ABI: Abi = parseHumanAbi([
  "function openFourCore() view returns (address)",
  "function openFourTool() view returns (address)",
  "function isPresetActive(uint256 presetId) view returns (bool)",
  "function isPresetCreateEnabled(uint256 presetId) view returns (bool)",
  "function resolvePresetImplementations(uint256 presetId) view returns ((uint256 id, string name, string description, string version, bool active, bool createEnabled, address validator, bytes32 tokenModuleId, bytes32 vaultModuleId, bytes32 curveModuleId, bytes32 tradeModuleId, bytes32 migrateModuleId, bytes32 tokenImplId, bytes32 customDataId, address author) preset, address tokenModule, address vaultModule, address curveModule, address tradeModule, address migrateModule, address customDataModule)",
]);

export const TOOLS_ABI: Abi = parseHumanAbi([
  "function getTokenBaseSchema() pure returns ((string name, string abiType, uint8 decimals, bool optional, string title, string defaultValue, string hint, string minValue, string maxValue)[])",
  "function getPresetEncodeSchemas(uint256 presetId) view returns ((string kind, uint8 version, (string name, string abiType, uint8 decimals, bool optional, string title, string defaultValue, string hint, string minValue, string maxValue)[] params) tokenSchema, (string kind, uint8 version, (string name, string abiType, uint8 decimals, bool optional, string title, string defaultValue, string hint, string minValue, string maxValue)[] params) vaultSchema, (string kind, uint8 version, (string name, string abiType, uint8 decimals, bool optional, string title, string defaultValue, string hint, string minValue, string maxValue)[] params) curveSchema, (string kind, uint8 version, (string name, string abiType, uint8 decimals, bool optional, string title, string defaultValue, string hint, string minValue, string maxValue)[] params) tradeSchema, (string kind, uint8 version, (string name, string abiType, uint8 decimals, bool optional, string title, string defaultValue, string hint, string minValue, string maxValue)[] params) migrateSchema, (string kind, uint8 version, (string name, string abiType, uint8 decimals, bool optional, string title, string defaultValue, string hint, string minValue, string maxValue)[] params) customDataSchema)",
  "function getCreateTokenSigningPayload(address caller, uint256 requestId, uint256 presetId, uint256 validTimestamp, uint256 createFee, uint256 presaleQuote, bool antiSniperEnabled, address partner, (string name, string symbol, string tokenUri, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, address quoteAsset, bytes32 tokenSalt, bytes tokenParams, bytes vaultParams, bytes curveParams, bytes tradeParams, bytes migrateParams, bytes customDataParams) initParams) view returns (bytes)",
  "function estimateBuyByBudget(address token, address trader, uint256 maxQuotePayAmount, uint256 options, bytes proof) returns ((uint256 curveQuote, uint256 totalFee, uint256 userPays, uint256 userReceives, uint256 tokenAmount, uint256 executionPrice))",
  "function estimateSell(address token, address trader, uint256 amount, uint256 options, bytes proof) returns ((uint256 curveQuote, uint256 totalFee, uint256 userPays, uint256 userReceives, uint256 tokenAmount, uint256 executionPrice))",
]);

export const CORE_ABI: Abi = parseHumanAbi([
  "function wrappedNative() view returns (address)",
  "function registry() view returns (address)",
  "function signer() view returns (address)",
  "function createToken(bytes createArgs, bytes signature) payable returns (address token)",
  "function buy(address token, uint256 amount, uint256 maxPayAmount, uint256 options, bytes proof) payable",
  "function buyByBudget(address token, uint256 maxPayAmount, uint256 minAmountOut, uint256 options, bytes proof) payable",
  "function sell(address token, uint256 amount, uint256 minReceiveAmount, uint256 options, bytes proof)",
  "function tokens(address token) view returns (uint32 version, address creator, uint256 presetId, address tokenAddr, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address tokenModule, address customData, uint256 createBlock, bool exists, bool paused, bool antiSniperEnabled)",
  "event TokenCreated(uint256 requestId, uint256 indexed presetId, address indexed creator, address indexed token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, uint256 initialPrice, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address customData, address tokenModule, string tokenMetaUri, uint256 flags, bytes encodedTags)",
  "event TradeExecuted(address indexed token, address indexed trader, uint256 indexed presetId, bool isBuy, address quoteAsset, address vault, uint256 requestedTokenAmount, uint256 tokenAmount, uint256 curveQuoteAmount, uint256 traderQuoteAmount, uint256 lastPrice, uint256 slippageLimit, uint256 protocolFee, uint256 taxFee, uint256 devFee, uint256 antiSniperFee, uint256 totalRaised, uint256 remainingForSale)",
  "event MigrateExecuted(uint256 indexed presetId, address indexed caller, address indexed token, address vault, address migrateModule, bytes8 migrateTagId, uint256 totalRaised, uint256 remainingForSale, bytes32 hookDataHash, uint8 migratedDataVersion, bytes encodedMigratedData)",
  "event PhaseTransition(address indexed token, uint8 from, uint8 to, address operator)",
]);

export const VAULT_ABI: Abi = parseHumanAbi([
  "function phase() view returns (uint8)",
  "function isSoldOut() view returns (bool)",
  "function totalRaised() view returns (uint256)",
  "function initialSaleAmount() view returns (uint256)",
  "function remainingForSale() view returns (uint256)",
]);

export const CUSTOM_DATA_ABI: Abi = parseHumanAbi([
  "function token() view returns (address)",
  "function core() view returns (address)",
  "function pool() view returns (address)",
  "function denomination() view returns (uint256)",
  "function tier() view returns (uint8)",
  "function capWei() view returns (uint256)",
  "function maxParticipants() view returns (uint16)",
  "function startTime() view returns (uint64)",
  "function endTime() view returns (uint64)",
  "function deadline() view returns (uint64)",
  "function maxPriceWeiPerToken() view returns (uint256)",
  "function maxFeeBps() view returns (uint16)",
  "function batchExecuted() view returns (bool)",
  "function batchExecutedAmount() view returns (uint256)",
  "function batchTraderQuote() view returns (uint256)",
  "function batchCurveQuote() view returns (uint256)",
  "function migrated() view returns (bool)",
]);

export const ERC20_ABI: Abi = parseHumanAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function name() view returns (string)",
  "function requestId() view returns (uint256)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
]);

export const PCS_V2_FACTORY_ABI: Abi = parseHumanAbi([
  "function getPair(address tokenA, address tokenB) view returns (address pair)",
]);

export const PCS_V2_PAIR_ABI: Abi = parseHumanAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
  "event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)",
]);

export const PCS_V2_ROUTER_ABI: Abi = parseHumanAbi([
  "function WETH() view returns (address)",
  "function factory() view returns (address)",
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
]);
