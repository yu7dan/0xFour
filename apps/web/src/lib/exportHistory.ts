// Privacy-safe CSV exporter for public wallet activity reconciliation.
// Never includes private Hinkal order references, counterparty addresses or signing credentials.
import { formatEther, type Address } from "viem";
import { actionLabel, stateLabel, type Activity } from "./history.ts";

function csvCell(raw: string): string {
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR).
  const safe = /^[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

function fmtWei(raw?: string): string {
  if (!raw || !/^\d+$/.test(raw)) return "";
  try {
    return formatEther(BigInt(raw));
  } catch {
    return "";
  }
}

export function formatActivityCsv(account: Address, rows: Activity[]): string {
  const header = [
    "Account",
    "TimeISO",
    "Action",
    "Status",
    "Venue",
    "Token",
    "TaxPct",
    "TokenQuantity",
    "BnbAmount",
    "Block",
    "TxHash",
    "ExplorerUrl",
    "NetworkFeeBNB",
    "ReplacementTxHash",
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    const line = [
      account,
      new Date(r.time).toISOString(),
      actionLabel[r.action] ?? r.action,
      stateLabel[r.status] ?? r.status,
      r.source ?? "",
      r.token || "",
      r.tax !== undefined ? String(r.tax) : "",
      fmtWei(r.fill?.quantity),
      fmtWei(r.fill?.bnb),
      r.fill?.block ?? "",
      r.hash,
      "https://bscscan.com/tx/" + r.hash,
      fmtWei(r.networkFee),
      r.replacement ?? "",
    ].map(csvCell);
    lines.push(line.join(","));
  }
  return "\uFEFF" + lines.join("\n") + "\n";
}
