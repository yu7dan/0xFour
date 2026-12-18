import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ethers } from "ethers";
import { assertChain } from "./deployment";

export class RelayPending extends Error {}
type Entry = { hash: string; nonce: number };
type RelayStatus = "ready" | "busy" | "paused" | "unfunded" | "unknown";

// Keep only the hash of the signed envelope and the account nonce. In particular,
// neither the reveal preimage nor the signed exit may be recovered from this file.
// A single queue must own each relayer; the exclusive file guards the crash window
// between handing a signed transaction to the RPC and observing a receipt.
export class RelayJournal {
  private file: string;
  private active = false;
  constructor(
    dir: string,
    private rpc: ethers.JsonRpcProvider,
    private wallet: ethers.Wallet,
    private chain: 97 | 31337,
    private router: string,
    private timeout = 18000,
  ) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, chain + "-" + wallet.address + ".json");
  }
  private read(): Entry | undefined {
    let raw;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (e: any) {
      if (e.code === "ENOENT") return;
      throw new RelayPending();
    }
    try {
      const { hash, nonce } = JSON.parse(raw);
      if (
        ethers.isHexString(hash, 32) &&
        Number.isSafeInteger(nonce) &&
        nonce >= 0
      )
        return { hash, nonce };
    } catch {}
    throw new RelayPending();
  }
  private reserve(entry: Entry) {
    const tmp = this.file + "." + randomUUID();
    try {
      fs.writeFileSync(tmp, JSON.stringify(entry), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      fs.linkSync(tmp, this.file);
      const dir = fs.openSync(path.dirname(this.file), "r");
      try {
        fs.fsyncSync(dir);
      } finally {
        fs.closeSync(dir);
      }
    } catch {
      throw new RelayPending();
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  private clear(entry: Entry) {
    if (this.read()?.hash !== entry.hash) throw new RelayPending();
    fs.unlinkSync(this.file);
  }
  private async confirmed(entry: Entry) {
    const receipt = await this.rpc.getTransactionReceipt(entry.hash);
    if (!receipt) return null;
    const block = await this.rpc.getBlock(receipt.blockNumber);
    if (
      !block ||
      block.hash !== receipt.blockHash ||
      receipt.hash !== entry.hash ||
      receipt.from.toLowerCase() !== this.wallet.address.toLowerCase() ||
      receipt.to?.toLowerCase() !== this.router.toLowerCase() ||
      (receipt.status !== 0 && receipt.status !== 1)
    )
      throw new RelayPending();
    return receipt;
  }
  private async available() {
    const saved = this.read();
    if (saved) {
      const receipt = await this.confirmed(saved);
      // A changed/missing receipt is not proof that a submission was dropped.
      // Never clear the journal based solely on elapsed time.
      if (!receipt) throw new RelayPending();
    }
    const [latest, pending] = await Promise.all(
      ["latest", "pending"].map((tag) =>
        this.rpc.getTransactionCount(this.wallet.address, tag),
      ),
    );
    if (latest !== pending || (saved && latest <= saved.nonce))
      throw new RelayPending();
    return { saved, nonce: latest };
  }
  async status(): Promise<RelayStatus> {
    if (this.active) return "busy";
    try {
      await this.available();
      return (await this.rpc.getBalance(this.wallet.address)) === 0n
        ? "unfunded"
        : "ready";
    } catch (e) {
      return e instanceof RelayPending ? "paused" : "unknown";
    }
  }
  // Called inside RelayQueue, after deduplication and static simulation.
  async send(data: string) {
    if (this.active) throw new RelayPending();
    this.active = true;
    try {
      await assertChain(this.rpc, this.chain);
      const { saved, nonce } = await this.available();
      if (saved) this.clear(saved);
      const tx = await this.wallet.populateTransaction({
        to: this.router,
        data,
        nonce,
        chainId: this.chain,
      });
      const maxFee = tx.maxFeePerGas ?? tx.gasPrice;
      if (
        !maxFee ||
        !tx.gasLimit ||
        (await this.rpc.getBalance(this.wallet.address)) <
          BigInt(maxFee) * BigInt(tx.gasLimit)
      )
        throw new Error("Relay budget");
      const signed = await this.wallet.signTransaction(tx);
      const entry = { hash: ethers.keccak256(signed), nonce };
      this.reserve(entry);
      let receipt;
      try {
        const sent = await this.rpc.broadcastTransaction(signed);
        if (sent.hash !== entry.hash) throw new RelayPending();
        // Bound every queue slot. A timeout never triggers a second send.
        await this.rpc.waitForTransaction(entry.hash, 1, this.timeout);
        receipt = await this.confirmed(entry);
        if (!receipt) throw new RelayPending();
        this.clear(entry);
      } catch {
        throw new RelayPending();
      }
      if (receipt.status !== 1) throw new Error("Relay reverted");
      return receipt;
    } finally {
      this.active = false;
    }
  }
}
