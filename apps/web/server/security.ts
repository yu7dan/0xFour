// Security response headers for standalone static + API serving.
// Uses COOP same-origin-allow-popups so Privy/wallet extension popups remain intact.
import type { ServerResponse } from "node:http";

export function applySecurityHeaders(res: ServerResponse, isHtml = false): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  if (isHtml) {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  }
}
