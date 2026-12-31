import { useId } from "react";

function Glint({ x, y, size }: { x: number; y: number; size: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${size / 20})`}>
      <path className="mb-glint" fill="currentColor" stroke="none" d="M0-12Q1-1 10 0Q1 1 0 12Q-1 1-10 0Q-1-1 0-12Z" />
    </g>
  );
}

function BnbCoin() {
  return (
    <g stroke="currentColor" strokeWidth="1.5">
      <circle cx="-4" r="23" fill="#495a24" />
      <circle r="23" fill="#1b2417" />
      <circle r="19" fill="currentColor" fillOpacity=".1" strokeOpacity=".4" />
      <path fill="currentColor" stroke="none" d="m-9-5 9-9 9 9-3 3-6-6-6 6Zm0 10 3-3 6 6 6-6 3 3-9 9Zm-5-5 3-3 3 3-3 3Zm10 0 4-4 4 4-4 4Zm12 0 3-3 3 3-3 3Z" />
    </g>
  );
}

export function Orbit() {
  const glow = useId();
  return (
    <svg className="mb-orbit" viewBox="0 0 550 240" aria-hidden="true">
      <defs>
        <radialGradient id={glow}>
          <stop offset=".4" stopColor="currentColor" stopOpacity=".7" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g transform="translate(288 119) rotate(-14)" fill="none" stroke="currentColor">
        <circle r="170" fill={`url(#${glow})`} strokeOpacity=".12" />
        <circle r="101" strokeOpacity=".42" strokeDasharray="1 6" strokeWidth="4" />
        <circle r="94" fill="currentColor" fillOpacity=".84" />
        <ellipse rx="266" ry="71" strokeOpacity=".22" />
        <ellipse rx="235" ry="56" strokeOpacity=".48" />
        <ellipse rx="220" ry="48" strokeOpacity=".23" strokeDasharray="3 6" />
        <path d="M-248-8h36M-230-26v36M162-43h26M175-56v26" strokeOpacity=".45" />
        <g fill="currentColor">
          <circle cx="-133" cy="-46" r="3" /><circle cx="161" cy="41" r="3" />
          <circle cx="-158" cy="57" r="2" /><circle cx="223" cy="-18" r="2" />
        </g>
      </g>
      <image className="mb-mascot" href="/brand/cat-logo.png" x="148" y="15" width="270" height="180" />
      <g transform="translate(288 119) rotate(-14)" fill="none" stroke="currentColor">
        <path d="M-235 0a235 56 0 0 0 470 0" strokeWidth="2" />
        <path d="M-220 0a220 48 0 0 0 440 0" strokeDasharray="2 5" strokeOpacity=".7" />
      </g>
      <g className="mb-satellite"><g transform="translate(113 196) rotate(24) scale(.85 1.04)"><BnbCoin /></g></g>
      <g className="mb-satellite mb-far"><g transform="translate(458 44) rotate(-26) scale(-.55 .75)"><BnbCoin /></g></g>
      <Glint x={130} y={67} size={22} /><Glint x={422} y={159} size={32} /><Glint x={444} y={144} size={11} />
    </svg>
  );
}

function Rocket() {
  return (
    <g className="mb-rocket">
      <path className="mb-jet" fill="currentColor" fillOpacity=".32" d="M41 56Q24 55 17 79Q41 74 41 56Z" />
      <path fill="#1e2c15" d="M43 37Q27 34 20 51L37 50ZM58 52Q61 68 44 75L45 58Z" />
      <path fill="currentColor" d="M34 47Q46 18 78 17Q77 49 48 61Z" />
      <path fill="#19220f" stroke="none" d="M57 22Q66 30 73 37L72 40L54 23ZM44 57Q62 50 76 25Q71 49 48 60Z" />
      <circle cx="55" cy="40" r="7" fill="#172111" stroke="#718f31" />
      <path d="M32 52l11 11M13 62l6-6M32 82l6-6" />
    </g>
  );
}

function Cap() {
  return (
    <g className="mb-cap">
      <path d="M29 43v21q21 12 42-2V42Z" fill="#453477" />
      <path d="M49 46v23q-14-1-20-6V43Z" fill="currentColor" fillOpacity=".55" stroke="none" />
      <path d="m12 37 39-16 37 16v5L49 59 12 42Z" fill="#37295b" />
      <path d="M12 37 51 21 88 37 49 54Z" fill="currentColor" />
      <path d="M50 37 23 47" stroke="#4a386f" strokeWidth="2" />
      <ellipse cx="50" cy="37" rx="4" ry="2.5" fill="#3a285c" />
      <g className="mb-tassel">
        <path d="M23 47V66" /><path d="M20 74l3-11 3 11Z" fill="currentColor" />
        <circle cx="23" cy="62" r="2" fill="#44306f" />
      </g>
    </g>
  );
}

function Exchange() {
  return (
    <g transform="rotate(-16 50 48)">
      <g className="mb-out">
        <path d="M22 30h41V19l20 16v5L63 55v-9H22Z" fill="#204466" />
        <path d="M22 30h41V19l20 16-20 15v-9H22Z" fill="currentColor" />
        <path d="M8 34h8m-4 6h4" />
      </g>
      <g className="mb-in">
        <path d="M78 56H37V45L17 61v5l20 15v-9h41Z" fill="#183457" />
        <path d="M78 56H37V45L17 61l20 15v-9h41Z" fill="#388ab4" />
        <path d="M92 60h-8m4 6h-4" />
      </g>
    </g>
  );
}

function Coins() {
  return (
    <>
      {[65, 56, 47].map((y) => (
        <g transform={`translate(39 ${y})`} key={y}>
          <path d="M-23 0V8a23 8 0 0 0 46 0V0" fill="#654115" />
          <path d="M-17 5v7m4-5v7m4-6v7m4-6v7" strokeOpacity=".7" />
          <ellipse rx="23" ry="8" fill="#956026" />
        </g>
      ))}
      <g className="mb-coin"><g transform="translate(62 35) rotate(19) scale(.95 1)"><BnbCoin /></g></g>
    </>
  );
}

const art = { launches: Rocket, graduated: Cap, trades: Exchange, volume: Coins };
export function MetricArt({ metric }: { metric: keyof typeof art }) {
  const Drawing = art[metric];
  return (
    <svg className="mb-metric-art" viewBox="0 0 100 96" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      <ellipse cx="50" cy="78" rx="32" ry="8" strokeOpacity=".16" fill="currentColor" fillOpacity=".05" />
      <Drawing />
      <Glint x={23} y={22} size={11} /><Glint x={82} y={66} size={13} />
    </svg>
  );
}

export function EmptyLaunch() {
  return (
    <svg className="mb-empty-art" viewBox="0 0 216 110" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <ellipse cx="108" cy="84" rx="76" ry="19" strokeOpacity=".14" />
      <ellipse cx="108" cy="84" rx="57" ry="13" strokeOpacity=".42" strokeDasharray="2 5" />
      <ellipse cx="108" cy="84" rx="38" ry="7" fill="currentColor" fillOpacity=".12" strokeOpacity=".55" />
      <g className="mb-seed">
        <g transform="translate(108 44) rotate(-15)">
          <rect x="-35" y="-32" width="62" height="64" rx="21" fill="#2e3c1e" />
          <rect x="-29" y="-32" width="62" height="64" rx="21" fill="#202919" />
          <rect x="-24" y="-27" width="52" height="54" rx="17" strokeOpacity=".45" strokeDasharray="3 3" />
          <path d="M-10 0h24M2-12v24" strokeWidth="5" strokeLinecap="round" />
        </g>
      </g>
      <Glint x={48} y={53} size={15} /><Glint x={160} y={29} size={22} /><Glint x={176} y={48} size={9} />
    </svg>
  );
}
