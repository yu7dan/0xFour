import type { NextConfig } from "next";

const profile = process.env.NEXT_PUBLIC_ZEROXFOUR_PROFILE ?? "local";
if (profile !== "local" && profile !== "testnet")
  throw Error("Unknown market profile");
if (profile === "testnet") {
  const api = new URL(process.env.NEXT_PUBLIC_API_BASE || "");
  const core = process.env.NEXT_PUBLIC_ZEROXFOUR_CORE;
  const router = process.env.NEXT_PUBLIC_ZEROXFOUR_ROUTER;
  if (
    api.protocol !== "https:" ||
    api.origin !== process.env.NEXT_PUBLIC_API_BASE ||
    ![core, router].every((value) =>
      /^0x(?!0{40}$)[a-f0-9]{40}$/i.test(value || ""),
    ) ||
    core?.toLowerCase() === router?.toLowerCase()
  )
    throw Error(
      "Expected a testnet HTTPS API and distinct Core and Router addresses",
    );
}

const nextConfig: NextConfig = {
  ...(profile === "testnet" && process.env.ZEROXFOUR_STATIC_BUILD === "1"
    ? { output: "export" as const }
    : {}),
  devIndicators: false,
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      path: false,
      os: false,
      crypto: false,
    };
    return config;
  },
};

export default nextConfig;
