import { parseAbi } from "viem";

// Pinned BSC mainnet venues shared by the market reader and the local order builder.
export const manager = "0x5c952063c7fc8610FFDB798152D69F0B9550762b";
export const helper = "0xF251F83e40a78868FcfA3FA4599Dad6494E46034";
export const core = "0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3";
export const tools = "0x97da82f56fef1a0b974587a48135fa9da2a4e905";
export const wbnb = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
export const router = "0x10ed43c718714eb63d5aa57b78b54704e256024e";
export const factory = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
export const abi = parseAbi([
  "function _tokenInfos(address token) view returns (address,address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256)",
  "function feeRateBuy() view returns (uint256)",
  "function feeRateSell() view returns (uint256)",
  "function getTokenInfo(address token) view returns (uint256,address,address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,bool)",
  "function tryBuy(address token,uint256 amount,uint256 funds) view returns (address,address,uint256,uint256,uint256,uint256,uint256,uint256)",
  "function trySell(address token,uint256 amount) view returns (address,address,uint256,uint256)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function phase() view returns (uint8)",
  "function totalRaised() view returns (uint256)",
  "function getPair(address tokenA,address tokenB) view returns (address)",
  "function getReserves() view returns (uint112,uint112,uint32)",
  "function getAmountsOut(uint256 amountIn,address[] path) view returns (uint256[])",
  "function estimateBuyByBudget(address token, address trader, uint256 maxQuotePayAmount, uint256 options, bytes proof) returns ((uint256 curveQuote, uint256 totalFee, uint256 userPays, uint256 userReceives, uint256 tokenAmount, uint256 executionPrice))",
  "function estimateSell(address token, address trader, uint256 amount, uint256 options, bytes proof) returns ((uint256 curveQuote, uint256 totalFee, uint256 userPays, uint256 userReceives, uint256 tokenAmount, uint256 executionPrice))",
  "function tokens(address token) view returns (uint32 version, address creator, uint256 presetId, address tokenAddr, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address tokenModule, address customData, uint256 createBlock, bool exists, bool paused, bool antiSniperEnabled)",
]);

export const classicEvents = parseAbi([
  "event TokenCreate(address creator,address token,uint256 requestId,string name,string symbol,uint256 totalSupply,uint256 launchTime,uint256 launchFee)",
  "event TokenPurchase(address token,address account,uint256 price,uint256 amount,uint256 cost,uint256 fee,uint256 offers,uint256 funds)",
  "event TokenSale(address token,address account,uint256 price,uint256 amount,uint256 cost,uint256 fee,uint256 offers,uint256 funds)",
]);
export const openEvents = parseAbi([
  "event TokenCreated(uint256 requestId, uint256 indexed presetId, address indexed creator, address indexed token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, uint256 initialPrice, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address customData, address tokenModule, string tokenMetaUri, uint256 flags, bytes encodedTags)",
  "event TradeExecuted(address indexed token, address indexed trader, uint256 indexed presetId, bool isBuy, address quoteAsset, address vault, uint256 requestedTokenAmount, uint256 tokenAmount, uint256 curveQuoteAmount, uint256 traderQuoteAmount, uint256 lastPrice, uint256 slippageLimit, uint256 protocolFee, uint256 taxFee, uint256 devFee, uint256 antiSniperFee, uint256 totalRaised, uint256 remainingForSale)",
]);
