// Hinkal Private Send. User wallet signs each individual order. No server key,
// reusable spending approval, signing material or address pair is persisted.
import { secp256k1 } from "@noble/curves/secp256k1";
import { p256 } from "@noble/curves/p256";
import {
  bytesToHex,
  fromRlp,
  getAddress,
  hexToBigInt,
  isAddress,
  isAddressEqual,
  isHash,
  sha256,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type Hash,
} from "viem";
import { checkAccount, reader, OrderError, type Session } from "./orders.ts";
import { transferAmount } from "./funds.ts";

const api = "https://api.hinkal.io";
export const pool = getAddress("0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4");
// Hinkal-Protocol/Hinkal-API-Enclave production/digest.txt at 9d83069b (image source, reviewed 2026-12-30).
const imageDigest = "sha256:a0d915f290b654c8de4ff5fe2b59db36082934254af68882464f8cb0143dd751";
const issuer = "https://confidentialcomputing.googleapis.com";
const keysUrl =
  "https://www.googleapis.com/service_accounts/v1/metadata/jwk/signer@confidentialspace-sign.iam.gserviceaccount.com";
const error = "Hinkal 返回的数据未通过核对，已停止。";
function ensure(test: unknown, message = error): asserts test {
  if (!test) throw new OrderError(message);
}
const base64 = (v: string) =>
  Uint8Array.from(atob(v.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const json64 = (v: string) => JSON.parse(new TextDecoder().decode(base64(v)));
const sha = (raw: string) => sha256(new TextEncoder().encode(raw), "bytes");
const common = {
  redirect: "error",
  credentials: "omit",
  referrerPolicy: "no-referrer",
  cache: "no-store",
} as const;

// Check the Confidential Space JWT against Google's keys before using the
// attested P-256 key to verify the exact bytes of every authenticated reply.
export async function attest(signal: AbortSignal) {
  const nonce = crypto.randomUUID();
  const opts = { ...common, signal: AbortSignal.any([signal, AbortSignal.timeout(16000)]) };
  const [att, google] = await Promise.all([
    fetch(api + "/attestation?nonce=" + nonce, opts),
    fetch(keysUrl, opts),
  ]);
  ensure(att.ok && google.ok);
  const a = await att.json();
  ensure(typeof a.jwt === "string" && a.jwt.split(".").length === 3);
  const [h, p, s] = a.jwt.split(".");
  const header = json64(h);
  const key = (await google.json()).keys.find((k: { kid: string }) => k.kid === header.kid);
  ensure(header.alg === "RS256" && key?.kty === "RSA");
  const rsa = await crypto.subtle.importKey(
    "jwk",
    key,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  ensure(
    await crypto.subtle.verify("RSASSA-PKCS1-v1_5", rsa, base64(s), new TextEncoder().encode(h + "." + p)),
  );
  const jwt = json64(p),
    now = Math.floor(Date.now() / 1000);
  ensure(
    jwt.iss === issuer &&
      jwt.eat_nonce === nonce &&
      jwt.aud === a.verificationPublicKey &&
      jwt.secboot === true &&
      jwt.dbgstat === "disabled-since-boot" &&
      ["GCP_AMD_SEV", "GCP_AMD_SEV_SNP"].includes(jwt.hwmodel) &&
      jwt.swname === "CONFIDENTIAL_SPACE" &&
      jwt.exp > now + 30 &&
      jwt.iat <= now + 90 &&
      jwt.submods?.container?.image_digest === imageDigest,
    "Hinkal 服务版本或安全证明已变化，暂停操作。",
  );
  const pem = a.verificationPublicKey.replace(/-----[A-Z ]+-----|\s/g, "");
  const spki = await crypto.subtle.importKey(
    "spki",
    base64(pem),
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  return { key: new Uint8Array(await crypto.subtle.exportKey("raw", spki)), expires: jwt.exp * 1000 };
}
type Authority = Awaited<ReturnType<typeof attest>>;
async function request(
  auth: Authority,
  path: string,
  nonce: string,
  signal: AbortSignal,
  body?: string,
  signature?: string,
) {
  ensure(auth.expires > Date.now(), "安全证明已过期，请重新验证。");
  const response = await fetch(api + path, {
    ...common,
    method: body ? "POST" : "GET",
    headers: {
      ...(body && { "content-type": "application/json" }),
      ...(signature && { "x-hinkal-request-signature": signature }),
    },
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
  });
  if (!response.ok)
    throw new OrderError(
      response.status === 429
        ? "请求频繁，请稍后再试。"
        : response.status === 401
          ? "授权失效，请重新验证。"
          : "Hinkal 暂无法处理请求，请检查金额或稍后再试。",
    );
  const raw = await response.text(),
    signature64 = response.headers.get("x-hinkal-response-signature");
  ensure(
    signature64 && p256.verify(base64(signature64), sha(raw), auth.key, { lowS: false, format: "compact" }),
    "无法确认 Hinkal 响应来源，已停止。",
  );
  const reply = JSON.parse(raw);
  ensure(reply.nonce === nonce && reply.success === true);
  return reply;
}

export interface Access {
  sessionId: string;
  expires: number;
  auth: Authority;
  sign: (text: string) => string;
  account: Address;
}
export async function authorize(s: Session, signal: AbortSignal): Promise<Access> {
  await checkAccount(s);
  const auth = await attest(signal);
  const sessionId = crypto.randomUUID(),
    nonce = crypto.randomUUID();
  const secret = secp256k1.utils.randomPrivateKey();
  const clientPublicKey = bytesToHex(secp256k1.getPublicKey(secret, true)).slice(2);
  const sign = (text: string) => bytesToHex(secp256k1.sign(sha(text), secret).toCompactRawBytes()).slice(2);
  const message = [
    "Authorize Hinkal session",
    "Session ID: " + sessionId,
    "Public Key: " + clientPublicKey,
  ].join("\n");
  signal.throwIfAborted();
  const signature = await s.provider.request({
    method: "personal_sign",
    params: [toHex(message), s.account],
  });
  await checkAccount(s);
  const expiry = Date.now() + 15 * 60 * 1000;
  const body = JSON.stringify({
    signature,
    address: s.account,
    sessionId,
    clientPublicKey,
    nonce,
    useEIP712: true,
    expiresAt: new Date(expiry).toISOString(),
  });
  const reply = await request(auth, "/create-session", nonce, signal, body, sign(body));
  ensure(Date.parse(reply.expiresAt) > Date.now());
  return {
    auth,
    account: s.account,
    sessionId,
    sign,
    expires: Math.min(expiry, Date.parse(reply.expiresAt), auth.expires),
  };
}
export const validId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
export type Quote = {
  orderId: string;
  recipient: Address;
  account: Address;
  amount: bigint;
  fee: bigint;
  value: bigint;
  data: Hex;
  created: number;
};
function uint(v: unknown) {
  ensure(typeof v === "string" && /^(0|[1-9]\d{0,77})$/.test(v));
  return BigInt(v);
}
export function parseQuote(
  reply: Record<string, unknown>,
  account: Address,
  recipient: Address,
  amount: bigint,
): Quote {
  const { orderId, approvalAddress, serializedTx } = reply;
  const fee = uint(reply.fee),
    value = uint(reply.amountIn);
  ensure(amount > 0n && uint(reply.amountOut) === amount && amount + fee === value && validId(orderId));
  ensure(typeof approvalAddress === "string" && getAddress(approvalAddress) === pool);
  const tx = reply.txData as Record<string, unknown>;
  ensure(typeof tx.to === "string" && getAddress(tx.to) === pool && uint(tx.value) === value);
  const data = tx.data;
  ensure(typeof data === "string" && /^0xbb3b5d78([0-9a-fA-F]{64})+$/.test(data) && data.length < 32000);
  ensure(typeof serializedTx === "string" && serializedTx.length < 32000);
  const encoded = base64(serializedTx);
  ensure(encoded[0] === 2);
  const fields = fromRlp(bytesToHex(encoded.slice(1)));
  // Hinkal leaves chain ID empty for the wallet to supply. Never forward the raw envelope.
  ensure(
    Array.isArray(fields) &&
      fields.length === 9 &&
      (fields[0] === "0x" || fields[0] === "0x38") &&
      typeof fields[5] === "string" &&
      getAddress(fields[5]) === pool &&
      typeof fields[6] === "string" &&
      hexToBigInt(fields[6] as Hex) === value &&
      fields[7] === data &&
      Array.isArray(fields[8]) &&
      fields[8].length === 0,
  );
  return { account, recipient, orderId, amount, fee, value, data: data as Hex, created: Date.now() };
}
export function destination(s: Session, address: string, input: string) {
  ensure(
    isAddress(address) &&
      address !== zeroAddress &&
      !isAddressEqual(address, s.account) &&
      !isAddressEqual(address, pool),
    "请使用不同的有效 BSC 个人收款地址。",
  );
  const amount = transferAmount(input, 18);
  ensure(amount < 2n ** 255n, "金额超出范围。");
  return { recipient: getAddress(address), amount };
}
export async function quote(
  s: Session,
  access: Access,
  recipient: Address,
  amount: bigint,
  signal: AbortSignal,
) {
  await checkAccount(s);
  ensure(access.account === s.account && Date.now() < access.expires, "请重新验证付款钱包。");
  const nonce = crypto.randomUUID();
  const base = { nonce, sessionId: access.sessionId, chainId: 56, tokenAddress: zeroAddress };
  const typed = {
    domain: { name: "Hinkal Enclave", chainId: 56 },
    primaryType: "PrivateSend",
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "chainId", type: "uint256" },
      ],
      RecipientAmount: [
        { name: "recipient", type: "address" },
        { name: "amount", type: "int256" },
      ],
      PrivateSend: [
        { name: "nonce", type: "string" },
        { name: "sessionId", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "tokenAddress", type: "address" },
        { name: "recipients", type: "RecipientAmount[]" },
      ],
    },
    message: { ...base, recipients: [{ recipient, amount: String(amount) }] },
  };
  signal.throwIfAborted();
  const signature = await s.provider.request({
    method: "eth_signTypedData_v4",
    params: [s.account, JSON.stringify(typed)],
  });
  await checkAccount(s);
  const json = JSON.stringify({
    ...base,
    recipients: [{ address: recipient, amount: String(amount) }],
    timestamp: Date.now(),
    signature,
  });
  const response = await request(access.auth, "/private-send", nonce, signal, json);
  return parseQuote(response, s.account, recipient, amount);
}
export async function preview(s: Session, r: Quote) {
  await checkAccount(s);
  ensure(
    r.account === s.account && Date.now() >= r.created && Date.now() - r.created < 90000,
    "报价已过期，请重新核对。",
  );
  const c = reader(s);
  const tx = { account: s.account, to: pool, data: r.data, value: r.value };
  const balance = await c.getBalance({ address: s.account });
  ensure(balance > r.value, "付款钱包 BNB 不足，请预留网络费。");
  const [gas, price] = await Promise.all([c.estimateGas(tx), c.getGasPrice(), c.call(tx)]);
  ensure(balance >= r.value + gas * price, "请预留足够的 BNB 支付网络费。");
  return gas * price;
}
export async function broadcast(
  s: Session,
  r: Quote,
  gas: bigint,
  signal: AbortSignal,
  onSubmit: () => void = () => {},
): Promise<Hash> {
  ensure((await preview(s, r)) <= gas, "网络费已变化，请重新核对。");
  await checkAccount(s);
  signal.throwIfAborted();
  ensure(Date.now() - r.created < 90000, "订单已过期，请重新核对。");
  onSubmit();
  const hash = await s.provider.request({
    method: "eth_sendTransaction",
    params: [{ chainId: 56, from: s.account, to: pool, data: r.data, value: toHex(r.value) }],
  });
  ensure(isHash(hash) && BigInt(hash) !== 0n, "无法确认提交结果，请检查钱包记录，切勿重复付款。");
  return hash;
}
export type Stage = "processing" | "scheduled" | "sent_on_chain" | "completed" | "failed";
export function payout(reply: {
  status: string;
  scheduledTransactions?: { status: string; txHash?: string }[];
}): { stage: Stage; hash?: Hash } {
  if (reply.status === "failed" || reply.status === "processing") return { stage: reply.status };
  ensure(
    reply.status === "scheduled" &&
      Array.isArray(reply.scheduledTransactions) &&
      reply.scheduledTransactions.length === 1,
  );
  const tx = reply.scheduledTransactions[0]!;
  if (["failed", "deposit_failed"].includes(tx.status)) return { stage: "failed" };
  if (tx.status === "sent_on_chain" || tx.status === "completed") {
    ensure(tx.txHash && isHash(tx.txHash) && BigInt(tx.txHash) !== 0n);
    return { stage: tx.status, hash: tx.txHash };
  }
  ensure(["pending", "processing", "waiting_for_relayer"].includes(tx.status));
  return { stage: "scheduled" };
}
export async function status(access: Access, id: string, signal: AbortSignal) {
  ensure(validId(id) && Date.now() < access.expires, "请重新验证付款钱包。");
  const nonce = crypto.randomUUID();
  const params = new URLSearchParams({ sessionId: access.sessionId, nonce }).toString();
  const sig = access.sign("GET /private-send/:orderId\n" + params);
  const reply = await request(
    access.auth,
    "/private-send/" + id + "?" + params,
    nonce,
    signal,
    undefined,
    sig,
  );
  ensure(reply.orderId === undefined || reply.orderId === id);
  return payout(reply);
}
