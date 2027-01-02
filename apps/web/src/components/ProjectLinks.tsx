import { socialUrl, type SocialProfile } from "../lib/social.ts";
import { Icon } from "./UI.js";
import "./ProjectLinks.css";

const channels = [
  ["website", "官网"], ["twitter", "X"], ["telegram", "Telegram"], ["debox", "DeBox"],
] as const;

function Mark({ channel }: { channel: keyof SocialProfile }) {
  if (channel === "website") return <Icon name="globe" size={18} />;
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
    {channel === "twitter" ? <path d="M18.9 2H22l-7.24 8.28L23.3 22h-6.7l-5.25-7.12L5.1 22H2l7.92-9.05L1.73 2h6.88l4.75 6.4L18.9 2Zm-1.18 18h1.84L7.61 3.88H5.63L17.72 20Z" />
      : channel === "telegram" ? <path d="M21.8 3.7c.35-1.4-.85-1.68-1.71-1.33L2.04 9.5c-1.25.5-1.21 1.2-.24 1.5l4.7 1.47 10.98-6.8c.55-.35 1.04-.16.63.21l-8.9 8.03-.34 4.77c.51 0 .73-.23 1.01-.5l2.28-2.22 4.74 3.5c.87.48 1.48.23 1.7-.8z" />
      : <path fillRule="evenodd" d="M3 3h9a9 9 0 1 1 0 18H3V3Zm5 4v10h4a5 5 0 0 0 0-10H8Zm2 2 5 3-5 3z" />}
  </svg>;
}

export function ProjectLinks({ profile, variant = "compact" }: {
  profile: SocialProfile;
  variant?: "compact" | "details" | "preview" | "demo";
}) {
  const links = [];
  for (const [key, label] of channels) {
    const href = socialUrl(key, profile[key]);
    if (!href) continue;
    const title = `${label} · ${new URL(href).hostname}`;
    links.push(<a key={key} href={href} title={title} aria-label={title} target="_blank" rel="noopener noreferrer nofollow">
      <Mark channel={key} />
      {variant === "details" && <span>{label} <Icon name="arrow-up-right" size={12} /></span>}
      {variant === "preview" && <bdi>{profile[key]}</bdi>}
    </a>);
  }
  if (!links.length) return null;
  return <>
    {variant === "details" && <small>外部链接由发行者提供，请自行核实。</small>}
    <div className={`project-links is-${variant}`} role="group" aria-label="项目外部链接">
      {links}
      {variant === "demo" && <small>演示链接 · 平台首页</small>}
    </div>
  </>;
}
