import { useNavigate } from "react-router-dom";
import type { SDK } from "@0xfour/sdk";
import { ZeroXFourCreatePanel } from "@0xfour/openfour-widget";
import type { AppLocale, AppTheme } from "../copy.js";

export function CreatePage({
  sdk,
  locale,
  theme,
}: {
  sdk: SDK;
  locale: AppLocale;
  theme: AppTheme;
}) {
  const navigate = useNavigate();

  return (
    <ZeroXFourCreatePanel
      sdk={sdk}
      locale={locale}
      theme={theme}
      onCreated={(token) => navigate(`/launch/${token}`)}
    />
  );
}
