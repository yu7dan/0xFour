import { useCallback, useEffect, useState } from "react";
import type { HealthInfo, StealthPosition, TokenItem } from "./api";
import {
  beginPortfolio,
  loadPortfolio,
  portfolioErrorText,
  portfolioScope,
  settlePortfolio,
  type PortfolioView,
} from "./portfolio";

// Shared wallet balance reader for the portfolio page and project detail.
// `status` separates idle, loading, confirmed (ready), partial and unavailable
// readings. Switching account, chain, deployment or locking changes the scope;
// any late reply from the previous scope is dropped instead of overwriting it.
export function usePortfolio(
  health: HealthInfo | null,
  account: string,
  tokens: Pick<TokenItem, "address">[],
  positions: Pick<StealthPosition, "id" | "tokenAddress" | "stealthAddress">[],
) {
  const scope = portfolioScope(health, account, tokens, positions);
  const [request, setRequest] = useState(0);
  const [view, setView] = useState<PortfolioView>(() =>
    beginPortfolio(scope, 0),
  );
  useEffect(() => {
    setView(beginPortfolio(scope, request));
    if (!scope) return;
    const controller = new AbortController();
    let active = true;
    loadPortfolio(scope, controller.signal).then(
      (portfolio) => {
        if (active)
          setView((current) =>
            settlePortfolio(current, scope, request, { portfolio }),
          );
      },
      (error) => {
        if (!active || controller.signal.aborted) return;
        setView((current) =>
          settlePortfolio(current, scope, request, {
            error: portfolioErrorText(error),
          }),
        );
      },
    );
    return () => {
      active = false;
      controller.abort();
    };
  }, [scope, request]);
  const reload = useCallback(() => setRequest((n) => n + 1), []);
  const current =
    view.scope === scope && view.request === request
      ? view
      : beginPortfolio(scope, request);
  return { ...current, reload };
}
