import { reviewMode } from "./lib/review.js";
import React, { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./spot.css";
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

const Legacy = reviewMode ? null : lazy(() => import("./App.js").then((m) => ({ default: m.App })));
const marketTitle = reviewMode ? "0xcat · Four.meme 行情预览" : document.title;

function Root() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => {
      setHash(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const legacy = !reviewMode && /^#\/(legacy|portfolio|claim|token|verify|launch|create)(?:\/|$)/.test(hash);
  useEffect(() => {
    document.title = legacy ? "0xFour · 旧版测试网" : marketTitle;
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
