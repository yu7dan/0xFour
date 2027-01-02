import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "../spot.css";
import "./pages.css";
import "./theme.css";
import "./layout.css";
import "./launch.css";
import "./market.css";
import "./shell.css";
import "./sakuga/core.js";
import "./sakuga/button.js";
import "./sakuga/segmented.js";
import "./sakuga/toggle.js";
import "./sakuga/progress.js";
import "./sakuga/command.js";
import "./sakuga/dial.js";

export function usePageHash() {
  const [hash, setHash] = useState(location.hash);
  const marketY = useRef(0);
  useEffect(() => {
    const restoration = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const update = () => {
      if (!hash || hash === "#/") marketY.current = scrollY;
      setHash(location.hash);
    };
    window.addEventListener("hashchange", update);
    return () => {
      history.scrollRestoration = restoration;
      window.removeEventListener("hashchange", update);
    };
  }, [hash]);
  useLayoutEffect(() => {
    window.scrollTo(0, !hash || hash === "#/" ? marketY.current : 0);
  }, [hash]);
  return hash;
}
