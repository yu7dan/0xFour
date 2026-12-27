/**
 * Framework-agnostic localization entry (no React, no CSS).
 * Hosts that only need consumer-safe text for SDK machine codes import this
 * subpath instead of the full widget bundle.
 */
export type { WidgetLocale } from "./i18n.js";
export {
  hygieneReasonText,
  hygieneUnknownText,
  hygieneCoverageText,
  isHygieneCodeTranslated,
} from "./hygiene-copy.js";
