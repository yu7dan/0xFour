import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ProjectLinks } from "../src/components/ProjectLinks.js";

it("keeps a shared website and X destination distinct and labels every destination", () => {
  const html = renderToStaticMarkup(<ProjectLinks profile={{
    website: "https://x.com/cat", twitter: "https://x.com/cat", telegram: "https://t.me/cat", debox: "https://app.debox.pro/cat",
  }} />);
  expect(html.match(/href="https:\/\/x.com\/cat"/g)).toHaveLength(2);
  expect(html).toContain('aria-label="DeBox · app.debox.pro"');
  expect(html).toContain('aria-label="Telegram · t.me"');
  expect(html.match(/rel="noopener noreferrer nofollow"/g)).toHaveLength(4);
});

it("omits invalid external targets even on direct reads and unfinished drafts", () => {
  for (const variant of ["compact", "details", "preview"] as const) {
    expect(renderToStaticMarkup(<ProjectLinks variant={variant} profile={{
      website: "javascript:alert(1)", twitter: "https://x.com.evil.example/cat", telegram: "https://t.me@evil.example", debox: "http://debox.pro/",
    }} />)).toBe("");
  }
});
