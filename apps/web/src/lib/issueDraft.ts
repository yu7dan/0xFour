import { keccak256, toBytes, type Address } from "viem";
import type { Draft } from "./issue.ts";
import { tags, taxProblem, taxPayload } from "./launchSettings.ts";

export type IssueEngine = "Classic" | "OpenFour";
export const draftKey = (wallet?: Address) =>
  "0xcat.issue.tab.v1." + (wallet ? keccak256(toBytes(wallet.toLowerCase())) : "guest");

// Allow unfinished form fields but never serialize a response, signature, nonce or review.
export function draftFields(engine: IssueEngine, draft: Draft) {
  if (
    (engine !== "Classic" && engine !== "OpenFour") ||
    !draft ||
    !tags.includes(draft.label) ||
    typeof draft.feePlan !== "boolean"
  )
    throw Error("invalid draft");
  const field = (value: string, max: number) => {
    if (typeof value !== "string" || value.length > max) throw Error("invalid field");
    return value;
  };
  if (draft.logo && !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(draft.logo))
    throw Error("invalid image");
  let tax = null;
  if (engine === "Classic" && draft.tax !== null) {
    if (taxProblem(draft.tax)) throw Error("invalid tax");
    tax = taxPayload(draft.tax);
  }
  return {
    engine,
    draft: {
      name: field(draft.name, 48),
      symbol: field(draft.symbol, 24),
      desc: field(draft.desc, 500),
      webUrl: field(draft.webUrl, 200),
      twitterUrl: field(draft.twitterUrl, 200),
      telegramUrl: field(draft.telegramUrl, 200),
      deboxUrl: field(draft.deboxUrl, 200),
      preSale: field(draft.preSale, 32),
      logo: field(draft.logo, 1600000),
      label: draft.label,
      feePlan: draft.feePlan,
      tax,
    } satisfies Draft,
  };
}
