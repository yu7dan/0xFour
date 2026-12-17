"use client";
import React, { useState } from "react";
import { fmtPrice } from "@/lib/api";

interface Props {
  initialPrice: number;
  endPrice: number;
  saleAmount: number;
  sealedCap: number;
  remainingForSale: number;
  quoteSymbol: string;
  sealedZoneLabel: string;
  openZoneLabel: string;
}

export function HybridCurveChart({
  initialPrice,
  endPrice,
  saleAmount,
  sealedCap,
  remainingForSale,
  quoteSymbol,
  sealedZoneLabel,
  openZoneLabel,
}: Props) {
  const [hoverPct, setHoverPct] = useState<number | null>(null);

  const safeSale = saleAmount > 0 ? saleAmount : 800_000;
  // P2-4 Fix: Accurate unclamped sealedPct within (0, 100)
  const sealedPct = Math.min(99, Math.max(1, (sealedCap / safeSale) * 100));
  const sold = Math.max(0, safeSale - remainingForSale);
  const currentPct = Math.min(100, Math.max(0, (sold / safeSale) * 100));

  const p0 = initialPrice > 0 ? initialPrice : 0.000001;
  const pEnd = endPrice > p0 ? endPrice : p0 * 1.85;

  const priceAt = (pct: number) => {
    if (pct <= sealedPct) return p0;
    const t = (pct - sealedPct) / (100 - sealedPct);
    return p0 + (pEnd - p0) * t;
  };

  const W = 760, H = 264, padL = 18, padR = 94, padT = 26, padB = 34;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const minP = p0 * 0.78, maxP = pEnd * 1.12;
  const xOf = (p: number) => padL + (p / 100) * plotW;
  const yOf = (price: number) => padT + plotH - ((price - minP) / Math.max(1e-18, maxP - minP)) * plotH;

  // P2-4 Fix: Explicitly include exact `sealedPct` corner vertex so kink is razor-sharp!
  const samplePcts = Array.from(
    new Set([0, sealedPct, 100, ...Array.from({ length: 51 }, (_, i) => i * 2)]),
  ).sort((a, b) => a - b);

  const lineD = samplePcts
    .map((pct, idx) => `${idx === 0 ? "M" : "L"} ${xOf(pct).toFixed(1)} ${yOf(priceAt(pct)).toFixed(1)}`)
    .join(" ");

  const areaD = `${lineD} L ${xOf(100).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${xOf(0).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

  // Progress highlight line from 0 to currentPct
  const progPcts = samplePcts.filter((p) => p <= currentPct);
  if (progPcts[progPcts.length - 1] !== currentPct) progPcts.push(currentPct);
  const progD = progPcts
    .map((pct, idx) => `${idx === 0 ? "M" : "L"} ${xOf(pct).toFixed(1)} ${yOf(priceAt(pct)).toFixed(1)}`)
    .join(" ");

  const xSealed = xOf(sealedPct);
  const cx = xOf(currentPct);
  const cy = yOf(priceAt(currentPct));
  const tickVals = [p0, p0 + (pEnd - p0) * 0.5, pEnd];

  const onMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const pct = Math.max(0, Math.min(100, ((relX - padL / W) / (plotW / W)) * 100));
    setHoverPct(pct);
  };

  return (
    <div className="chart-frame" onMouseMove={onMove} onMouseLeave={() => setHoverPct(null)}>
      {hoverPct !== null && (
        <div className="chart-hud">
          <span className="mono num"><strong>{hoverPct.toFixed(1)}%</strong></span>
          <span className="mono num" style={{ color: "var(--emerald-ink)", fontWeight: 600 }}>
            {fmtPrice(priceAt(hoverPct))} {quoteSymbol}
          </span>
          <span style={{ color: "var(--ink-3)" }}>
            {hoverPct <= sealedPct ? sealedZoneLabel : openZoneLabel}
          </span>
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} style={{ display: "block" }}>
        <defs>
          <linearGradient id="curveAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--emerald)" stopOpacity="0.18" />
            <stop offset="100%" stopColor="var(--emerald)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {tickVals.map((v, i) => {
          const y = yOf(v);
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--border-subtle)" strokeDasharray="2 3" />
              <text x={W - padR + 8} y={y + 3.5} fill="var(--ink-3)" fontSize="10" fontFamily="JetBrains Mono">
                {fmtPrice(v)}
              </text>
            </g>
          );
        })}

        <rect x={padL} y={padT} width={Math.max(0, xSealed - padL)} height={plotH} fill="var(--emerald-soft)" opacity="0.55" />
        <line x1={xSealed} y1={padT} x2={xSealed} y2={padT + plotH} stroke="var(--emerald)" strokeDasharray="4 4" opacity="0.55" />

        <text x={padL + 10} y={padT + 14} fill="var(--emerald-ink)" fontSize="10" fontWeight="600" fontFamily="JetBrains Mono">
          {sealedZoneLabel.toUpperCase()}
        </text>
        {xSealed + 160 < W - padR && (
          <text x={xSealed + 10} y={padT + 14} fill="var(--ink-3)" fontSize="10" fontFamily="JetBrains Mono">
            {openZoneLabel.toUpperCase()} → PCS V2
          </text>
        )}

        <path d={areaD} fill="url(#curveAreaGrad)" />
        <path d={lineD} fill="none" stroke="var(--emerald)" strokeWidth="1.75" strokeOpacity="0.4" strokeLinecap="round" />
        <path d={progD} fill="none" stroke="var(--emerald)" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx={cx} cy={cy} r="5.5" fill="var(--emerald)" stroke="var(--surface)" strokeWidth="2.5" />

        {hoverPct !== null && (
          <g>
            <line x1={xOf(hoverPct)} y1={padT} x2={xOf(hoverPct)} y2={padT + plotH} stroke="var(--ink-3)" strokeDasharray="3 3" />
            <circle cx={xOf(hoverPct)} cy={yOf(priceAt(hoverPct))} r="4.5" fill="var(--ink)" stroke="var(--surface)" strokeWidth="2" />
          </g>
        )}

        <line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} stroke="var(--border)" />
        <text x={padL} y={H - 11} fill="var(--ink-3)" fontSize="10" fontFamily="JetBrains Mono">0%</text>
        <text x={Math.max(padL + 36, xSealed - 30)} y={H - 11} fill="var(--emerald-ink)" fontSize="10" fontFamily="JetBrains Mono">
          {sealedPct.toFixed(0)}% Cap
        </text>
        <text x={W - padR - 58} y={H - 11} fill="var(--ink-3)" fontSize="10" fontFamily="JetBrains Mono">100% LP</text>
      </svg>
    </div>
  );
}
