// Browser presentation preferences. No private keys, wallet addresses or email addresses.
export interface Prefs {
  primary?: number;
  hidden: number[];
  aliases: Record<number, string>;
}
export function readPrefs(raw: string | null): Prefs {
  const empty: Prefs = { hidden: [], aliases: {} };
  try {
    const parsed = JSON.parse(raw ?? "{}");
    const valid = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    if (!Array.isArray(parsed.hidden) || !parsed.hidden.every(valid)) return empty;
    for (const [k, v] of Object.entries(parsed.aliases ?? {})) {
      if (valid(Number(k)) && typeof v === "string") empty.aliases[Number(k)] = v.slice(0, 30);
    }
    return { ...empty, hidden: parsed.hidden, primary: valid(parsed.primary) ? parsed.primary : undefined };
  } catch {
    return empty;
  }
}
export function primaryIndex(indexes: number[], prefs: Prefs) {
  const visible = indexes.filter((i) => !prefs.hidden.includes(i));
  return prefs.primary !== undefined && visible.includes(prefs.primary) ? prefs.primary : visible[0];
}
export function setHidden(prefs: Prefs, index: number, hide: boolean): Prefs {
  const hidden = prefs.hidden.filter((i) => i !== index);
  if (hide) hidden.push(index);
  return { ...prefs, hidden, primary: hide && prefs.primary === index ? undefined : prefs.primary };
}
