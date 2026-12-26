import { useState } from "react";
import { createPublicClient, http, type Address } from "viem";
import { createClient } from "@0xfour/sdk";
import { ZeroXFourCreatePanel, ZeroXFourLaunchCard } from "@0xfour/openfour-widget";
import { HOST_ENV } from "./env";

const rpc = (u: string) => createPublicClient({ transport: http(u) });
const post = (u: string, b: unknown) => fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
const sdk = createClient({
  ...HOST_ENV.network,
  rpc: [rpc(HOST_ENV.rpcA), rpc(HOST_ENV.rpcB)],
  worker: () => new Worker(new URL("@0xfour/sdk/worker", import.meta.url), { type: "module" }),
  issue: (caller, request, initParams) => post(HOST_ENV.issuer, { caller, request, initParams }),
  relays: [(req) => post(HOST_ENV.relay, req).then((d) => d.txHash)],
});
export function App() {
  const [token, setToken] = useState<Address>(HOST_ENV.token);
  return <main className="host-shell"><ZeroXFourCreatePanel sdk={sdk} theme="four" onCreated={setToken} /><ZeroXFourLaunchCard sdk={sdk} token={token} theme="four" /></main>;
}
