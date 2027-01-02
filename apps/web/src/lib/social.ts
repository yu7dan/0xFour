export type SocialProfile = {
  website?: string;
  twitter?: string;
  telegram?: string;
  debox?: string;
};

export const socialFields = [
  ["website", "webUrl"],
  ["twitter", "twitterUrl"],
  ["telegram", "telegramUrl"],
  ["debox", "deboxUrl"],
] as const;

const hosts: Record<Exclude<keyof SocialProfile, "website">, readonly string[]> = {
  twitter: ["x.com", "www.x.com", "twitter.com", "www.twitter.com"],
  telegram: ["t.me", "telegram.me", "telegram.org"],
  debox: ["debox.pro", "www.debox.pro", "m.debox.pro", "app.debox.pro"],
};

export function socialUrl(key: keyof SocialProfile, value: unknown): string | undefined {
  // Check the literal authority first. URL accepts extra slashes and drops empty credentials.
  if (typeof value !== "string" || value.length > 200 || /[\s\\\p{Cc}\p{Cf}]/u.test(value) ||
      !/^https:\/\/[^/?#@:%]+(?::443)?(?:[/?#]|$)/i.test(value)) return;
  let url: URL;
  try { url = new URL(value); } catch { return; }
  const { hostname, href } = url;
  if (href.length > 200) return;
  if (key === "website") {
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname) ||
        /(?:^|\.)(?:localhost|local|internal|lan|home|home\.arpa|localdomain)$/.test(hostname)) return;
  } else if (!hosts[key].includes(hostname)) return;
  return href;
}

// Drafts and external token metadata use the same upstream field names.
export function socialProfile(data: Partial<Record<typeof socialFields[number][1], unknown>>): SocialProfile {
  const result: SocialProfile = {};
  for (const [key, field] of socialFields) {
    const url = socialUrl(key, data[field]);
    if (url) result[key] = url;
  }
  return result;
}

// Previously stored or fetched profiles may have passed a less restrictive policy.
export function sanitizeSocials(profile: SocialProfile) {
  for (const [key] of socialFields) {
    if (profile[key] === undefined) continue;
    const url = socialUrl(key, profile[key]);
    if (url) profile[key] = url;
    else delete profile[key];
  }
}
