import { Link, useParams } from "react-router-dom";
import type { Address } from "viem";
import type { SDK } from "@0xfour/sdk";
import { ZeroXFourLaunchCard } from "@0xfour/openfour-widget";
import { MAIN_COPY, type AppLocale, type AppTheme } from "../copy.js";

export function LaunchPage({
  sdk,
  locale,
  theme,
}: {
  sdk: SDK;
  locale: AppLocale;
  theme: AppTheme;
}) {
  const { token } = useParams<{ token: string }>();
  const t = MAIN_COPY[locale];

  const valid = Boolean(token && /^0x[0-9a-fA-F]{40}$/.test(token));
  if (!valid || !token) {
    return (
      <div className="card">
        <div className="pill" data-tone="danger">
          {t.jumpInvalid}
        </div>
      </div>
    );
  }

  return (
    <>
      <ZeroXFourLaunchCard sdk={sdk} token={token as Address} locale={locale} theme={theme} />
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <Link className="btn" to={`/verify/${token}`}>
          {t.launchVerifyLink}
        </Link>
      </div>
    </>
  );
}
