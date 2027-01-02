// Sakuga Flash-Step Segmented Bar: aerodynamic bullet launch + twin heel puffs (シュンッ!)
// → 3-step flat lavender cel Shunpo afterimages + bold pink shark-fin speed wedges & razor navy needles
// → dramatic anime heel-dig skid-brake tilt + curling spiral brake dust wave + 3D perspective mini-cubes (キュッ!) → pink sparkle lock
(() => {
function component(fx) {
const { Spring, clamp, later, at, esc, afterimageDash, brakeDust, yutaponCubes, puff, kira, sfx } = fx;

class SakugaSegmented extends fx.Base {
  static delegates = true;
  static observedAttributes = ['value'];
  static css = `
    :host { display: inline-block; }
    .bar { position: relative; display: inline-flex; align-items: center; gap: 4px; padding: 5px; border: var(--sk-bw) solid var(--sk-ink); border-radius: 999px; background: var(--sk-card); box-shadow: 5px 6px 0 var(--sk-soft); user-select: none; -webkit-user-select: none; }
    .ghost { position: absolute; z-index: 1; top: 5px; left: 5px; height: calc(100% - 10px); border-radius: 999px; pointer-events: none; opacity: 0; will-change: transform; }
    .ghost.g0 { background: #e3e0ff; }
    .ghost.g1 { background: #c5c0ff; }
    .ghost.g2 { background: #9892f7; }
    .thumb { position: absolute; z-index: 2; top: 5px; left: 5px; height: calc(100% - 10px); pointer-events: none; will-change: transform; transform-origin: 50% 85%; transition: opacity .03s; }
    .thumb.vanish { opacity: 0; }
    .thumb svg { display: block; width: 100%; height: 100%; overflow: visible; }
    .thumb path { fill: var(--sk-ink); }
    button { position: relative; z-index: 3; border: 0; background: transparent; padding: 8px 15px; border-radius: 999px; font: 800 13.5px/1 -apple-system, "Segoe UI", system-ui, sans-serif; color: var(--sk-ink); cursor: pointer; touch-action: manipulation; transition: color .08s; white-space: nowrap; }
    button[aria-pressed="true"] { color: var(--sk-card); }
    .bar.dashing button[aria-pressed="true"] { color: var(--sk-ink); }
    @media(max-width:440px) { button { padding:9px clamp(6px,calc(10vw - 28px),13px); font-size:13px } }
  `;

  get items() {
    const raw = this.getAttribute('options') || 'All,FX,Genga,UI';
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
  }

  render() {
    const opts = this.items;
    return `<div class="bar" part="bar" role="tablist">
      <div class="ghost g0" aria-hidden="true"></div>
      <div class="ghost g1" aria-hidden="true"></div>
      <div class="ghost g2" aria-hidden="true"></div>
      <div class="thumb" part="thumb" aria-hidden="true">
        <svg viewBox="0 0 100 32" preserveAspectRatio="none"><path class="thumb-p" d=""/></svg>
      </div>
      ${opts.map((label, i) => `<button type="button" role="tab" data-i="${i}" aria-pressed="${i === 0}">${esc(label)}</button>`).join('')}
    </div>`;
  }

  setup() {
    this.bar = this.$('.bar');
    this.thumb = this.$('.thumb');
    this.thumbSvg = this.$('.thumb svg');
    this.thumbP = this.$('.thumb-p');
    this.ghosts = this.$$('.ghost');
    this.btns = this.$$('button');
    this.back = this.backLayer();

    this.idx = 0;
    this.seq = 0;
    this.dash = null;
    this.bulletMode = 0; // 0 = pill, +1 = bullet right, -1 = bullet left
    this.tx = new Spring(0, 360, 18);
    this.tw = new Spring(52, 360, 18);
    this.ty = new Spring(0, 380, 14);
    this.sx = new Spring(1, 460, 14);
    this.sy = new Spring(1, 460, 14);
    this.rot = new Spring(0, 320, 12); // dramatic anime heel-dig skid-brake tilt!

    this.btns.forEach((b, i) => b.addEventListener('click', () => this.select(i)));

    this.resize = new ResizeObserver(() => this.snapThumb(this.idx));
    this.snapThumb(0);
  }

  connectedCallback() {
    super.connectedCallback();
    this.resize.observe(this.bar);
  }

  disconnectedCallback() {
    this.resize.disconnect();
    super.disconnectedCallback();
  }

  metrics(i) {
    const b = this.btns[i];
    if (!b) return { x: 0, w: 52 };
    return { x: b.offsetLeft - 5, w: b.offsetWidth || 52 };
  }

  // Draw crisp rounded pill OR aerodynamic pointed bullet torpedo facing dir (+1 right, -1 left)!
  drawThumbShape(w, mode) {
    const h = 32, r = 16;
    this.thumbSvg.setAttribute('viewBox', `0 0 ${w.toFixed(1)} ${h}`);
    if (!mode) {
      const rr = Math.min(r, w * 0.5);
      this.thumbP.setAttribute('d',
        `M${rr} 0 L${(w - rr).toFixed(1)} 0 A${rr} ${rr} 0 0 1 ${(w - rr).toFixed(1)} ${h} ` +
        `L${rr} ${h} A${rr} ${rr} 0 0 1 ${rr} 0 Z`);
    } else if (mode > 0) {
      // Pointed aerodynamic bullet nose pointing RIGHT (matching concept-i Frame 2!)
      const nose = Math.min(w * 0.44, 38), bodyEnd = w - nose;
      this.thumbP.setAttribute('d',
        `M${r} 1 L${bodyEnd.toFixed(1)} 1 ` +
        `Q${(w - nose * 0.28).toFixed(1)} 2 ${w.toFixed(1)} ${(h * 0.5).toFixed(1)} ` +
        `Q${(w - nose * 0.28).toFixed(1)} ${(h - 2).toFixed(1)} ${bodyEnd.toFixed(1)} ${(h - 1).toFixed(1)} ` +
        `L${r} ${(h - 1).toFixed(1)} A${r - 1} ${r - 1} 0 0 1 ${r} 1 Z`);
    } else {
      // Pointed aerodynamic bullet nose pointing LEFT
      const nose = Math.min(w * 0.44, 38);
      this.thumbP.setAttribute('d',
        `M${(w - r).toFixed(1)} 1 L${nose.toFixed(1)} 1 ` +
        `Q${(nose * 0.28).toFixed(1)} 2 0 ${(h * 0.5).toFixed(1)} ` +
        `Q${(nose * 0.28).toFixed(1)} ${(h - 2).toFixed(1)} ${nose.toFixed(1)} ${(h - 1).toFixed(1)} ` +
        `L${(w - r).toFixed(1)} ${(h - 1).toFixed(1)} A${r - 1} ${r - 1} 0 0 0 ${(w - r).toFixed(1)} 1 Z`);
    }
  }

  snapThumb(i) {
    const m = this.metrics(i);
    this.tx.x = this.tx.to = m.x;
    this.tw.x = this.tw.to = m.w;
    this.thumb.style.width = `${m.w}px`;
    this.thumb.style.transform = `translateX(${m.x}px)`;
    this.drawThumbShape(m.w, 0);
  }

  select(i) {
    if (i < 0 || i >= this.btns.length || i === this.idx) return;
    const prev = this.idx;
    const n = ++this.seq;
    this.idx = i;
    const dir = i > prev ? 1 : -1;
    const fromRect = at(this.btns[prev]);
    const toRect = at(this.btns[i]);
    const mFrom = this.metrics(prev);
    const mTo = this.metrics(i);
    this.btns.forEach((b, q) => b.setAttribute('aria-pressed', String(q === i)));

    // Beat 2: AERODYNAMIC BULLET LAUNCH! Pointed torpedo silhouette + twin crisp heel dust puffs + シュンッ!
    this.bulletMode = dir;
    this.bar.classList.add('dashing');
    this.thumb.classList.remove('vanish');
    this.tx.x = mFrom.x; this.tx.to = mFrom.x + dir * 24;
    this.tw.x = mFrom.w * 1.58; this.tw.to = mFrom.w * 1.65;
    this.sx.x = 1.06; this.sx.to = 1;
    this.sy.x = 0.78; this.sy.to = 0.84;
    this.rot.x = 0; this.rot.to = 0;
    this.ty.x = 0; this.ty.to = 0;
    const heelX = fromRect.x - dir * (fromRect.w * 0.48);
    puff(heelX, fromRect.y - 14, { size: 9.0, n: 3, vx: -dir * 38, vy: -14, life: 0.11 });
    puff(heelX, fromRect.y + 14, { size: 9.0, n: 3, vx: -dir * 38, vy:  14, life: 0.11 });
    sfx('shun', fromRect.x + dir * 20, fromRect.y - 54, { size: 108, rot: -0.10 * dir, life: 0.095 });

    // Beat 3: SHUNPO FLASH-STEP! Hide dark thumb briefly so 3 bold overlapping flat-lavender capsules + wide pink shark-fin wedges & stacked navy speed needles shine cleanly!
    later(72, () => {
      if (n !== this.seq) return;
      this.thumb.classList.add('vanish');
      this.bulletMode = 0;
      this.tx.x = mTo.x; this.tx.to = mTo.x;
      this.tw.x = mTo.w; this.tw.to = mTo.w;
      this.dash = { t: 0, dur: 0.11, x0: mFrom.x, x1: mTo.x, w0: Math.max(mFrom.w, 56), w1: Math.max(mTo.w, 64) };
      afterimageDash(fromRect.x, toRect.x, fromRect.y, { w: Math.max(mFrom.w, mTo.w), h: 36, r: 18, steps: 0, life: 0.105 });
    });

    // Beat 4: SKID BRAKE! Dark pill snaps back leaning dramatically back into a heel-dig brake (46° tilt rising slightly over the track) + giant curling spiral brake dust wave + 3 crisp 3D cubes + キュッ!
    later(172, () => {
      if (n !== this.seq) return;
      this.thumb.classList.remove('vanish');
      this.bar.classList.remove('dashing');
      this.dash = null;
      this.ghosts.forEach((el) => { el.style.opacity = '0'; });
      this.thumb.style.transformOrigin = dir > 0 ? '85% 92%' : '15% 92%';
      this.rot.x = dir * 48; this.rot.to = 0;
      this.ty.x = -12; this.ty.to = 0;
      this.sx.x = 0.88; this.sx.to = 1;
      this.sy.x = 1.12; this.sy.to = 1;

      const heelBrakeX = toRect.x - dir * (toRect.w * 0.42);
      const toeX = toRect.x + dir * (toRect.w * 0.48);
      brakeDust(heelBrakeX, toRect.y + 7, { dir, scale: 1.24, life: 0.22 });
      yutaponCubes(toeX + dir * 12, toRect.y, { n: 3, speed: 155, size: 9.8, life: 0.22, grav: 210, spread: 24, dir: dir > 0 ? -0.25 : Math.PI + 0.25, arc: 1.25, focal: 155 });
      sfx('kyu', toRect.x + dir * 8, toRect.y - 60, { size: 106, rot: 0.08 * dir, life: 0.21 });
    });

    // Beat 5: LOCKED! Clean crisp pill + twin hot-pink sparkles on the shoulder!
    later(375, () => {
      if (n !== this.seq) return;
      kira(toRect.x + toRect.w * 0.38, toRect.y - 16, { r: 16, life: 0.76 });
      later(55, () => kira(toRect.x + toRect.w * 0.54, toRect.y - 28, { r: 9.5, life: 0.62 }));
    });

    this.emit('change', { index: i, value: this.items[i] });
  }

  frame(dt) {
    const x = this.tx.step(dt), w = Math.max(28, this.tw.step(dt)), y = this.ty.step(dt);
    const sx = this.sx.step(dt), sy = this.sy.step(dt), rot = this.rot.step(dt);
    this.thumb.style.width = `${w.toFixed(1)}px`;
    this.drawThumbShape(w, this.bulletMode);
    const still = Math.abs(y) < 0.2 && Math.abs(rot) < 0.15 && Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002;
    this.thumb.style.transform = still
      ? `translateX(${x.toFixed(1)}px)`
      : `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rot.toFixed(2)}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;

    if (this.dash) {
      this.dash.t += dt;
      const k = clamp(this.dash.t / this.dash.dur);
      const shrink = 1 - Math.max(0, (k - 0.72) / 0.28) ** 2;
      this.ghosts.forEach((el, i) => {
        const u = i / 2; // 0.0, 0.5, 1.0 — 3 bold overlapping stepped lavender capsules spanning full travel!
        const alive = shrink > 0.08;
        el.style.opacity = alive ? '1' : '0';
        if (!alive) return;
        const gx = this.dash.x0 + (this.dash.x1 - this.dash.x0) * u;
        const gw = (this.dash.w0 + (this.dash.w1 - this.dash.w0) * u) * 1.18;
        el.style.width = `${gw.toFixed(1)}px`;
        el.style.transform = `translateX(${gx.toFixed(1)}px) scaleY(${shrink.toFixed(3)})`;
      });
      if (k >= 1) { this.dash = null; this.ghosts.forEach((el) => { el.style.opacity = '0'; }); }
    }
  }
}
fx.define('sakuga-segmented', SakugaSegmented);
}
component(window.SakugaFX);
})();
