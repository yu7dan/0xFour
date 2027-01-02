// Sakuga Overdrive Tachometer Dial, Justin Finkelman (MIT, /brand/sakuga-vfx-LICENSE.txt).
// Adapted from sakuga-vfx/dial/dial.js. Each new trade drives one short sweep.
import './core.js';
const fx = window.SakugaFX;
const { clamp, lerp, out } = fx;
const MIN_ANG = -124, MAX_ANG = 124; // degrees from 12 o'clock (-124° lower-left → +124° lower-right)
const degToRad = (d) => ((d - 90) * Math.PI) / 180;
const arcD = (cx, cy, r, a0, a1) => {
  if (Math.abs(a1 - a0) < 1) return '';
  const r0 = degToRad(a0), r1 = degToRad(a1);
  const x0 = cx + Math.cos(r0) * r, y0 = cy + Math.sin(r0) * r;
  const x1 = cx + Math.cos(r1) * r, y1 = cy + Math.sin(r1) * r;
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${large} ${a1 >= a0 ? 1 : 0} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
};
const wedgeD = (cx, cy, r, a0, a1) => {
  if (Math.abs(a1 - a0) < 2) return '';
  const r0 = degToRad(a0), r1 = degToRad(a1);
  const x0 = cx + Math.cos(r0) * r, y0 = cy + Math.sin(r0) * r;
  const x1 = cx + Math.cos(r1) * r, y1 = cy + Math.sin(r1) * r;
  const large = Math.abs(a1 - a0) > 180 ? 1 : 0;
  return `M${cx} ${cy} L${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${large} ${a1 >= a0 ? 1 : 0} ${x1.toFixed(1)} ${y1.toFixed(1)} Z`;
};

// The needle loads, strikes as the row lands, holds, then recoils to the 30s reading.
const LOAD = .045, HIT = .20, RELEASE = .30, END = .82;
const smooth = t => t * t * (3 - 2 * t);
const reading = count => MIN_ANG + 178 * clamp(count / 16);
function pose(t, start, peak, rest) {
  const windup = Math.max(MIN_ANG, start - 9);
  if (t <= LOAD) return lerp(start, windup, smooth(clamp(t / LOAD)));
  if (t <= HIT) return lerp(windup, peak, out((t - LOAD) / (HIT - LOAD)));
  if (t <= RELEASE) return peak;
  const u = clamp((t - RELEASE) / (END - RELEASE));
  const spring = Math.cos(6.3 * u) * Math.exp(-4 * u * u) * (1 - smooth(u));
  return Math.max(MIN_ANG, lerp(rest, peak, spring));
}

class SakugaDial extends fx.Base {
  static observedAttributes = ['count', 'latest', 'inactive'];
  static css = `
    :host { width: 46px; height: 40px; pointer-events: none; }
    :host([inactive]) { opacity: .55; }
    .dial { display: block; width: 100%; height: 100%; overflow: visible; transform-origin: 50% 58%; }
    .track, .arc-out, .redline, .arc-red, .smear-lines, .sparks { fill: none; }
    .track { stroke: var(--sk-soft); stroke-width: 15; }
    .arc-out { stroke: var(--sk-ink); stroke-width: 6; stroke-linecap: round; }
    .redline, .arc-red { stroke: var(--sk-acc); stroke-width: 16; }
    .arc-red.show { stroke-width: 19; }
    .ticks { stroke: var(--sk-ink); stroke-linecap: round; }
    .smear { fill: var(--sk-soft); opacity: .8; }
    .smear-lines { stroke: var(--sk-ink); stroke-width: 3; stroke-linecap: round; }
    .needle { fill: var(--sk-ink); stroke: var(--sk-card); stroke-width: 2.5; stroke-linejoin: round; }
    .hub { fill: var(--sk-acc); stroke: var(--sk-ink); stroke-width: 5; }
    .sparks { stroke: var(--sk-acc); stroke-width: 6; stroke-linecap: round; stroke-linejoin: round; }
    .sparks .bolt { stroke: var(--sk-ink); stroke-width: 4; }
  `;

  render() {
    const ticks = [];
    for (let i = 0; i <= 16; i++) {
      const major = i % 4 === 0;
      const angle = lerp(MIN_ANG, MAX_ANG, i / 16);
      ticks.push(`<path transform="rotate(${angle})" d="M0 -72 V${major ? -52 : -61}" stroke-width="${major ? 5 : 3}"/>`);
    }
    return `<svg class="dial" viewBox="0 0 176 152" aria-hidden="true">
      <path class="track" d="${arcD(88, 88, 66, MIN_ANG, MAX_ANG)}"/>
      <path class="redline" d="${arcD(88, 88, 66, 62, MAX_ANG)}"/>
      <path class="arc-red"/>
      <path class="smear"/>
      <path class="smear-lines"/>
      <g class="ticks" transform="translate(88 88)">${ticks.join('')}</g>
      <path class="arc-out" d="${arcD(88, 88, 75, MIN_ANG, MAX_ANG)}"/>
      <g class="ptr">
        <path class="needle" d="M-9 13 L-6 -39 L0 -70 L6 -39 L9 13 Z"/>
        <circle class="hub" r="11"/>
      </g>
      <g class="sparks" opacity="0">
        <path d="M-12 -1 l-13 -12 M1 -5 l3 -17 M14 0 l13 -9"/>
        <path class="bolt" d="M-4 0 l-7 -12 6 1 -4 -13"/>
      </g>
    </svg>`;
  }

  setup() {
    this.gauge = this.$('.dial');
    this.ptr = this.$('.ptr');
    this.arcRed = this.$('.arc-red');
    this.smear = this.$('.smear');
    this.lines = this.$('.smear-lines');
    this.sparks = this.$('.sparks');
    this.observer = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      if (!this.visible) this.settle();
    });
    this.onVisibility = () => { if (document.hidden) this.settle(); };
  }

  connectedCallback() {
    super.connectedCallback();
    this.settle();
    this.observer.observe(this);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  disconnectedCallback() {
    this.observer.disconnect();
    document.removeEventListener('visibilitychange', this.onVisibility);
    super.disconnectedCallback();
  }

  attributeChangedCallback(name, previous, next) {
    if (name === 'count') this.rest = reading(Number(next));
    if (!this.isConnected || !this.ready || next === previous) return;
    if (name !== 'latest') {
      if (name === 'inactive' || !this.sweep || this.rest === MIN_ANG) this.settle();
      return;
    }
    if (!next || !this.visible || document.hidden || fx.calm || this.hasAttribute('inactive')) return;
    const count = Number(this.getAttribute('count'));
    if (!count) return;
    const heat = clamp(count / 16);
    this.sweep = { time: fx.now, start: this.angle, heat, peak: lerp(23, MAX_ANG, heat) };
  }

  point(angle) {
    this.angle = angle;
    this.ptr.setAttribute('transform', `translate(88 88) rotate(${angle.toFixed(2)})`);
  }

  settle() {
    this.sweep = null;
    this.point(this.rest ?? MIN_ANG);
    this.arcRed.removeAttribute('d');
    this.arcRed.classList.remove('show');
    this.smear.removeAttribute('d');
    this.lines.removeAttribute('d');
    this.sparks.setAttribute('opacity', '0');
    this.gauge.style.transform = '';
  }

  frame() {
    if (!this.sweep) return;
    const { time, start, heat, peak } = this.sweep;
    const t = fx.now - time;
    if (fx.calm || document.documentElement.dataset.motion === 'reduced' || t >= END) return this.settle();
    const angle = pose(t, start, peak, this.rest);
    const trail = pose(t - .055, start, peak, this.rest);
    this.point(angle);

    // Drag ink along the actual arc, never across the stationary pointer.
    const moving = Math.abs(angle - trail) > 7;
    this.smear.setAttribute('d', moving ? wedgeD(88, 88, 55, trail, angle) : '');
    this.lines.setAttribute('d', moving ? arcD(88, 88, 84, trail, angle) : '');
    const overdrive = heat === 1 && angle > 104;
    this.arcRed.classList.toggle('show', overdrive);
    this.arcRed.setAttribute('d', angle > 0 ? arcD(88, 88, 66, overdrive ? MIN_ANG : 0, angle) : '');

    // Short compression at contact, then a delayed spray from the needle tip.
    const impact = Math.sin(Math.PI * clamp((t - HIT + .055) / .15)) ** 2 * (.055 + heat * .06);
    this.gauge.style.transform = impact ? `scale(${1 + impact}, ${1 - impact * .55})` : '';
    const spark = clamp((t - HIT) / .32);
    if (spark > 0 && spark < 1) {
      const reach = 78 + out(spark) * (7 + 8 * heat);
      const scale = (.65 + .35 * heat) * (1 - spark * .6);
      this.sparks.setAttribute('transform', `translate(88 88) rotate(${peak}) translate(0 -${reach}) scale(${scale})`);
      this.sparks.setAttribute('opacity', String(1 - smooth(spark)));
    } else this.sparks.setAttribute('opacity', '0');
  }
}
fx.define('sakuga-dial', SakugaDial);
