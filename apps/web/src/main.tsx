import { reviewMode } from "./lib/review.js";
import React, { lazy, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { usePageHash } from "./studio/browser";
import { Spot } from "./Spot.js";

// Keep recovery outside the React tree: failed imports may unmount it, or
// leave a third-party modal in front of it. Never auto-refresh a pending order.
function showAssetRecovery() {
  const dialog = document.querySelector<HTMLDialogElement>("#asset-recovery");
  if (dialog && !dialog.open) dialog.showModal();
}
document.getElementById("reload-app")?.addEventListener("click", () => location.reload());
window.addEventListener("vite:preloadError", showAssetRecovery);
if (import.meta.env.DEV && typeof PerformanceObserver !== "undefined") {
  // Dev imports bypass Vite's production preload handler.
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      if (
        entry.responseStatus >= 400 &&
        entry.name.startsWith(location.origin + "/node_modules/.vite-0xcat-")
      ) {
        showAssetRecovery();
        break;
      }
    }
  }).observe({ type: "resource" });
}

const v3LegacyEnabled = import.meta.env.DEV || import.meta.env.VITE_ENABLE_V3_LEGACY === "1";
const Legacy = reviewMode || !v3LegacyEnabled ? null : lazy(async () => {
  const [{ App }, { default: styles }] = await Promise.all([import("./App.js"), import("./styles.css?inline")]);
  return { default: () => <><style>{styles}</style><App /></> };
});

function Root() {
  const hash = usePageHash();
  const legacy = v3LegacyEnabled && !reviewMode && /^#\/(legacy|portfolio|claim|token|verify|launch|create)(?:\/|$)/.test(hash);
  useEffect(() => {
    if (legacy) document.title = "0xFour · 旧版测试网";
  }, [legacy]);
  if (legacy && Legacy)
    return (
      <Suspense fallback={<p>加载旧版测试网…</p>}>
        <Legacy />
      </Suspense>
    );
  return <Spot hash={hash} />;
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
