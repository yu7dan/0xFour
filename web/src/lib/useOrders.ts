import { useEffect, useState } from "react";
import { ethers } from "ethers";
import {
  HealthInfo,
  LocalReceipt,
  ZEROXFOUR_ROUTER_ABI,
  TokenDetailResponse,
  apiGet,
} from "./api";
import type { DeviceVault } from "./deviceVault";
import { recoverDeposit } from "./orderCheck";
import { StatusMap, verifiedStatus } from "./lifecycle";

interface Book {
  scope: string;
  statuses: StatusMap;
  penaltyBps?: bigint;
}
const empty: Book = { scope: "", statuses: {} };

// One verified view of the connected wallet's commitments across all pages.
// Never infer a pending order from a failed RPC read.
export function useOrders(
  health: HealthInfo | null,
  receipts: LocalReceipt[],
  wallet: string,
  vault: DeviceVault | null,
) {
  const [book, setBook] = useState<Book>(empty);
  const rpc = health?.rpcUrl,
    routerAddress = health?.addresses.router;
  const scope = [
    health?.chainId,
    health?.deployedAt,
    routerAddress,
    wallet,
  ].join("/");
  useEffect(() => {
    if (!vault || !rpc || !routerAddress || !wallet) {
      setBook(empty);
      return;
    }
    let cancelled = false;
    const provider = new ethers.JsonRpcProvider(rpc, health?.chainId, {
      cacheTimeout: -1,
    });
    const router = new ethers.Contract(
      routerAddress,
      ZEROXFOUR_ROUTER_ABI,
      provider,
    );
    async function read() {
      const statuses: StatusMap = {};
      const drafts = new Map<string, Promise<TokenDetailResponse>>();
      const recovered: LocalReceipt[] = [];
      const fee = router.timeoutPenaltyBps().catch(() => undefined);
      await Promise.all(
        receipts.map(async (r) => {
          try {
            let id = r.commitId;
            let tx = r.depositTx;
            if (id === r.commitHash) {
              if (!ethers.isAddress(r.tokenAddress))
                throw Error("Invalid token");
              if (r.declined && !r.depositTx) {
                statuses[id] = -3;
                return;
              }
              const result = await recoverDeposit(
                routerAddress!,
                r,
                provider,
                async () => {
                  if (!drafts.has(r.tokenAddress))
                    drafts.set(
                      r.tokenAddress,
                      apiGet<TokenDetailResponse>(
                        "/api/tokens/" + r.tokenAddress,
                      ),
                    );
                  const detail = await drafts.get(r.tokenAddress)!;
                  return detail.commits.find(
                    (c) => c.commitHash === r.commitHash,
                  )?.txHash;
                },
              );
              if (result.state !== "confirmed") {
                statuses[id] = result.state === "reverted" ? -2 : 0;
                return;
              }
              id = result.id;
              tx = result.hash;
            }
            const c = await router.commitments(id);
            const status =
              Number(c.status) > 0 &&
              ethers.parseEther(r.bucketBnb) !== c.bucketAmount
                ? -1
                : verifiedStatus(r, c);
            statuses[r.commitId] = status;
            if (id !== r.commitId && status > 0) {
              statuses[id] = status;
              recovered.push({ ...r, commitId: id, depositTx: tx });
            }
          } catch {
            statuses[r.commitId] = -1;
          }
        }),
      );
      const penaltyBps = await fee;
      if (cancelled) return;
      if (recovered.length) {
        for (const receipt of recovered) await vault!.saveReceipt(receipt);
        if (cancelled) return;
      }
      setBook({ scope, statuses, penaltyBps });
    }
    read().catch(() => {
      if (!cancelled) setBook(empty);
    });
    return () => {
      cancelled = true;
      provider.destroy();
    };
  }, [rpc, routerAddress, health?.blockNumber, scope, receipts, vault, wallet]);
  return book.scope === scope ? book : empty;
}
