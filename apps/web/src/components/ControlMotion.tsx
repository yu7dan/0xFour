import { useEffect, useRef, useState, type CSSProperties } from "react";
import "./ControlMotion.css";

// Sakuga VFX, star-rating/star-rating.js · starNova. The two 16-point
// silhouettes use the original vertical, horizontal, diagonal and waist radii.
function cross(v: number, h: number, d: number, w: number) {
  const x = w * 1.15, y = w * 0.45;
  return `M0 ${-v} L${w} ${-w} ${d} ${-d} ${x} ${-y} ${h} 0 ${x} ${y} ${d} ${d} ${w} ${w}
    0 ${v} ${-w} ${w} ${-d} ${d} ${-x} ${y} ${-h} 0 ${-x} ${-y} ${-d} ${-d} ${-w} ${-w} Z`;
}
const flare = cross(112, 90, 46, 16);
const core = cross(68, 54, 24, 9);

export function StarNova({ finish }: { finish: () => void }) {
  return (
    <span aria-hidden className="cat-nova" onAnimationEnd={finish}>
      <svg viewBox="-130 -130 260 260" width="100%" height="100%">
        <path d={flare} fill="currentColor" />
        <path d={core} fill="#ffffe8" />
        <path d="M-76 -97l5 12 13 1-10 9 3 13-11-7-11 7 3-13-10-9 13-1z M86 46l5 13 14 1-11 9 4 14-12-8-12 8 4-14-11-9 14-1z" fill="var(--lime)" />
      </svg>
    </span>
  );
}

// One short-lived local canvas per interaction. No global RAF, sound, screenshake or canvas over the page.
function Accent({ distance }: { distance?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = Math.ceil(Math.abs(distance ?? 0)) + 88;
  useEffect(() => {
    const c = canvas.current?.getContext("2d");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    if (!c || reduced.matches) return;
    const start = performance.now();
    const duration = distance == null ? 900 : 290;
    let frame: number;
    const draw = (now: number) => {
      c.clearRect(0, 0, width * 2, 176);
      if (reduced.matches || now - start >= duration) return;
      c.save();
      c.scale(2, 2);
      c.translate(distance && distance < 0 ? width - 44 : 44, 44);
      const elapsed = Math.max(0, now - start);
      if (distance == null) copyFlash(c, elapsed);
      else slash(c, distance, elapsed / duration);
      c.restore();
      frame = requestAnimationFrame(draw);
    }
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [distance, width]);
  return <canvas ref={canvas} aria-hidden width={width * 2} height={176} style={{
    position: "absolute", pointerEvents: "none", zIndex: 2, width, height: 88, top: "calc(50% - 44px)",
    left: `calc(50% - ${44 + Math.max(distance ?? 0, 0)}px)`,
  }} />;
}

// Aura Clash UI src/engine/vfx-engine.js · slash. Tapered quadratic ribbon, local tab coordinates.
function slash(c: CanvasRenderingContext2D, dx: number, k: number) {
  const head = Math.min(1, (k * 1.45) ** .55), tail = Math.max(0, (k - .16) / .84);
  if (head - tail < .02) return;
  const bend = -Math.sign(dx) * 34;
  const length = Math.hypot(dx, -8);
  const cx = dx / 2 + 8 / length * bend, cy = dx / length * bend;
  const blade = (width: number, fill: string) => {
    c.beginPath();
    for (const side of [1, -1]) for (let i = 0; i <= 18; i++) {
      const f = side === 1 ? i / 18 : 1 - i / 18;
      const u = tail + (head - tail) * f, iu = 1 - u;
      const x = 2 * iu * u * cx + u * u * dx, y = 4 * (iu * iu - u * u) + 2 * iu * u * cy;
      const tx = iu * cx + u * (dx - cx), ty = iu * (cy - 4) + u * (-4 - cy);
      const profile = Math.sin(f * Math.PI) ** .72 * (.65 + .55 * f);
      const hw = side * width * profile * .5 / (Math.hypot(tx, ty) || 1);
      c.lineTo(x - ty * hw, y + tx * hw);
    }
    c.closePath();
    c.fillStyle = fill;
    c.fill();
  };
  const w = 9 * (1 - k * .45), fade = Math.min(1, (1 - k) / .4);
  c.globalAlpha = fade * .35;
  blade(w * 2.1, "#25e7b0");
  c.globalAlpha = fade;
  blade(w, "#adff4e");
  blade(w * .62, "#ebff92");
  blade(w * .32, "#fff");
}

// Sakuga VFX copy/copy.js · impactFlash and kira. Fixed radii keep successive clicks consistent.
function copyFlash(c: CanvasRenderingContext2D, ms: number) {
  const k = (ms - 95) / 140;
  if (k >= 0 && k < 1) {
    const enter = Math.min(1, k / .24) - 1;
    const exit = Math.max(0, (k - .38) / .62) ** 2;
    const r = 26 * (1 + 2.7 * enter ** 3 + 1.7 * enter ** 2) * (1 - exit * .92);
    c.beginPath();
    for (let i = 0; i < 24; i++) {
      const a = i * Math.PI / 12;
      const rr = r * (i % 2 ? .38 * (1 + exit * .85) : 1 + .2 * Math.sin(i * 5));
      c.lineTo(Math.cos(a) * rr * 1.15, Math.sin(a) * rr * .86);
    }
    c.closePath();
    c.fillStyle = "#d4ff4e";
    c.fill();
    c.rotate(-.78);
    c.fillStyle = "#101718";
    for (const y of [-5, 0, 5]) {
      c.beginPath(); c.moveTo(-r * 1.5, y); c.lineTo(0, y - 1.4); c.lineTo(r * 1.5, y); c.lineTo(0, y + 1.4); c.fill();
    }
  }
  for (const [x, y, size, start] of [[-13, -10, 9, 240], [14, 6, 6, 295]] as const) {
    const t = (ms - start) / 600;
    if (t <= 0 || t >= 1) continue;
    const s = size * Math.sin(t * Math.PI) ** .6, q = s * .16;
    c.save(); c.translate(x, y); c.rotate(Math.sin(t * 3) * .18);
    c.beginPath(); c.moveTo(0, -s); c.quadraticCurveTo(q, -q, s * .72, 0);
    c.quadraticCurveTo(q, q, 0, s); c.quadraticCurveTo(-q, q, -s * .72, 0); c.quadraticCurveTo(-q, -q, 0, -s);
    c.fillStyle = "#edffa7"; c.fill(); c.restore();
  }
}

export function CopyImpact() { return <Accent />; }

// Aura Clash UI, src/controls/tabs.js · spawnTabGhosts and arrow navigation.
// Keep the three afterimages on the active button so they never intercept taps.
export function MotionTabs({ names, label, active, select, panelId }: {
  names: readonly string[];
  label: string;
  active: string;
  select: (next: string) => void;
  panelId: string;
}) {
  const [trail, setTrail] = useState<{ dx: number; dw: number }>();
  const index = names.indexOf(active);
  return (
    <div className="cat-trade-filters cat-motion-tabs" role="tablist" aria-label={label}>
      {names.map((name, i) => (
        <button key={name} type="button" role="tab" id={`${panelId}-${name}`} aria-controls={panelId}
          aria-selected={i === index} tabIndex={i === index ? 0 : -1}
          onKeyDown={(event) => {
            const next = event.key === "Home" ? 0 : event.key === "End" ? names.length - 1
              : event.key === "ArrowRight" ? (i + 1) % names.length
              : event.key === "ArrowLeft" ? (i + names.length - 1) % names.length : null;
            if (next === null) return;
            event.preventDefault();
            const target = event.currentTarget.parentElement!.querySelectorAll("button")[next]!;
            target.focus();
            target.click();
          }}
          onClick={({ currentTarget: to }) => {
            if (i === index) return;
            const from = to.parentElement!.querySelector<HTMLButtonElement>('[aria-selected="true"]')!;
            setTrail(!matchMedia("(prefers-reduced-motion: reduce)").matches && from.offsetTop === to.offsetTop
              ? { dx: from.offsetLeft - to.offsetLeft, dw: from.offsetWidth - to.offsetWidth } : undefined);
            select(name);
          }}>
          {name}
          {i === index && trail && <Accent distance={-trail.dx - trail.dw / 2} />}
          {i === index && trail && [0, 1, 2].map((g) => {
            const fraction = (3 - g) / 4;
            return <span key={g} aria-hidden className="cat-tab-ghost" style={{
              left: trail.dx * fraction, width: `calc(100% + ${trail.dw * fraction}px)`,
              "--shift": `${Math.sign(trail.dx) * 6 * (3 - g)}px`, "--strength": .72 - g * .14,
              animationDuration: `${280 + g * 55}ms`, animationDelay: `${g * 24}ms`,
            } as CSSProperties} />;
          })}
        </button>
      ))}
    </div>
  );
}
