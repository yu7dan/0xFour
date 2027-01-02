// Sakuga Command Palette (⌘K): slams onto the page framed by tapered radial manga focus lines (集中線) + バシッ!,
// slices the selected row with a sweeping hot-pink crescent slash + crystal chips (スパッ!), and executes with an inverted impact hit (ドン!).
(() => {
function component(fx) {
const { Spring, later, at, esc, squashy, focusLines, slashWrap, inkBurst, smokePlume, puff, donut, sfx } = fx;

class SakugaCommand extends fx.Base {
  static delegates = true;
  static css = `
    :host { display: inline-block; width: 100%; max-width: 310px; }
    .stage { display: flex; flex-direction: column; align-items: center; gap: 12px; width: 100%; }
    .trig { display: inline-flex; align-items: center; gap: 10px; padding: 9px 15px; border: var(--sk-bw) solid var(--sk-ink); border-radius: 13px; background: var(--sk-card); color: var(--sk-ink); font: 700 14px/1.1 -apple-system, "Segoe UI", system-ui, sans-serif; box-shadow: 4px 5px 0 var(--sk-soft); cursor: pointer; user-select: none; will-change: transform; }
    .kbd { display: inline-flex; align-items: center; justify-content: center; padding: 3px 7px; border: 2px solid var(--sk-ink); border-radius: 7px; background: var(--sk-card); font: 800 12px/1 -apple-system, "Segoe UI", system-ui, sans-serif; }
    .pal { position: relative; width: 100%; border: var(--sk-bw) solid var(--sk-ink); border-radius: 15px; background: var(--sk-card); box-shadow: var(--sk-sh); overflow: visible; will-change: transform; }
    .pal.closed { display: none; }
    .bar { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 2.2px solid var(--sk-ink); }
    .bar .k { font: 800 13px/1 -apple-system, "Segoe UI", system-ui, sans-serif; color: var(--sk-ink); flex: none; }
    .bar input { width: 100%; border: 0; outline: 0; background: transparent; font: 600 14px/1.2 -apple-system, "Segoe UI", system-ui, sans-serif; color: var(--sk-ink); }
    .bar input::placeholder { color: var(--sk-dim); }
    .list { display:flex;flex-direction:column;padding:4px 0;max-height:50dvh;overflow:auto;overflow-wrap:anywhere }
    .list:empty::before { content:'未找到匹配代币'; padding:20px; color:var(--sk-dim) }
    .stage .trig { display:none }
    .stage .bar input { font-size:16px }
    .row { position: relative; display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 10px 14px; border: 0; border-top: 1.5px solid rgba(29,26,74,.14); background: transparent; color: var(--sk-ink); font: 700 14.5px/1.2 -apple-system, "Segoe UI", system-ui, sans-serif; text-align: left; cursor: pointer; }
    .row:first-child { border-top: 0; }
    .row[aria-selected="true"] { background: var(--tint); color: var(--sk-ink); }
    .row.exec { background: var(--sk-ink); color: var(--sk-card); }
    .ret { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 22px; border: 2px solid var(--sk-ink); border-radius: 6px; font: 800 12px/1 sans-serif; opacity: 0; transform: scale(.8); transition: transform .12s; }
    .row[aria-selected="true"] .ret { opacity: 1; transform: scale(1); background: var(--sk-card); color: var(--sk-ink); }
    .row.exec .ret { opacity: 1; background: var(--sk-acc); border-color: var(--sk-card); color: #fff; }
  `;

  render() {
    return `<div class="stage">
      <div class="pal" aria-label="代币搜索">
        <div class="bar"><span class="k">⌘K</span><input type="search" autocomplete="off" placeholder="搜索代币或粘贴合约地址" aria-label="搜索代币"></div>
        <div class="list" role="listbox"></div>
      </div>
      <button class="trig" type="button"><span class="kbd">⌘K</span><span>Re-trigger Cut-In</span></button>
    </div>`;
  }

  setup() {
    this.trig = this.$('.trig');
    this.pal = this.$('.pal');
    this.inp = this.$('.bar input');
    this.listEl = this.$('.list');
    this.back = this.backLayer();
    this.tsq = squashy(this.trig, { low: 0.78, wide: 0.28 });
    this.ps = new Spring(1, 460, 17);
    this.ppop = new Spring(1, 340, 14);
    this.ptilt = new Spring(0, 280, 12);
    this.items = [];
    this.filtered = [...this.items];
    this.idx = 0;
    this.execIdx = -1;
    this.open = true;
    this.seq = 0;

    this.renderRows();
    this.trig.addEventListener('click', () => this.cutIn());
    this.inp.addEventListener('input', () => {
      const q = this.inp.value.trim().toLowerCase();
      this.filtered = this.items.filter(it => !q || (it.label+' '+it.id).toLowerCase().includes(q)).slice(0,8);
      if (!this.filtered.length) {
        const direct = this.direct?.(this.inp.value.trim());
        if (direct) this.filtered.push(direct);
      }
      this.idx = 0; this.execIdx = -1;
      this.renderRows();
    });
    this.inp.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); this.select((this.idx + 1) % Math.max(1, this.filtered.length), true); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); this.select((this.idx - 1 + this.filtered.length) % Math.max(1, this.filtered.length), true); }
      else if (e.key === 'Enter') { e.preventDefault(); this.execute(this.idx); }
    });
    this._onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); this.cutIn(); }
    };
    window.addEventListener('keydown', this._onKey);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('keydown', this._onKey);
  }

  renderRows() {
    this.listEl.innerHTML = this.filtered.map((it, i) => {
      const isExec = i === this.execIdx;
      const sel = i === this.idx;
      return `<button type="button" class="row${isExec ? ' exec' : ''}" role="option" aria-selected="${sel}" data-i="${i}"><span>${esc(isExec ? it.activeText : it.label)}</span><span class="ret" aria-hidden="true">↵</span></button>`;
    }).join('');
    this.$$('.row').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = +btn.dataset.i;
        this.execute(i);
      });
    });
  }

  // Beat 1: ⌘K Manga Focus-Line Cut-In + twin sculpted corner Yoshinari smoke plumes (matching concept-b!)
  cutIn() {
    this.open = true;
    this.execIdx = -1;
    this.pal.classList.remove('closed');
    this.renderRows();
    if (fx.calm) { this.inp.focus({ preventScroll: true }); return; }
    this.ps.x = 0.72; this.ps.to = 1;
    this.ppop.x = 1.18; this.ppop.to = 1;
    this.ptilt.x = -3.2; this.ptilt.to = 0;

    const c = at(this.pal);
    focusLines(c.x, c.y, { rx: c.w * 0.56, ry: c.h * 0.60, outer: Math.max(c.w, c.h) * 1.48, n: 56, life: 0.38 });
    smokePlume(c.x - c.w * 0.42, c.y + c.h * 0.36, { ang: 2.52, startR: 8, len: 92, headR: 26, life: 0.44 });
    smokePlume(c.x + c.w * 0.42, c.y + c.h * 0.36, { ang: 0.62, startR: 8, len: 92, headR: 26, life: 0.44 });
    puff(c.x - c.w * 0.56, c.y + c.h * 0.08, { size: 9, n: 3, vx: -26, vy: -12, life: 0.42 });
    puff(c.x + c.w * 0.56, c.y + c.h * 0.08, { size: 9, n: 3, vx:  26, vy: -12, life: 0.42 });
    sfx('bashi', c.x, c.y - c.h / 2 - 44, { size: 152, rot: -0.07, life: 0.38 });
    this.inp.focus({ preventScroll: true });
  }

  close() {
    const c = at(this.pal);
    puff(c.x, c.y, { size: 12, n: 4, vy: -14, life: 0.5 });
    this.open = false;
    this.pal.classList.add('closed');
  }

  // Beat 2: 360° Wrapping Hot-Pink Anime Slash Ribbon + Faceted Diamond Crystal Shards outside perimeter (matching concept-b!)
  select(i, withSlash = true) {
    if (!this.filtered.length) return;
    this.idx = Math.max(0, Math.min(this.filtered.length - 1, i));
    this.execIdx = -1;
    this.renderRows();
    if (!withSlash || fx.calm) return;
    const row = this.$$('.row')[this.idx];
    row?.scrollIntoView({ block:'nearest' });
    if (!row) return;
    const c = at(this.pal);
    this.ptilt.x = 2.6; this.ptilt.to = 0;
    this.ps.x = 0.9; this.ps.to = 1;
    slashWrap(c.x, c.y, c.w, c.h, { life: 0.38, backLayer: this.back });
    sfx('supa', c.x + c.w * 0.28, c.y - c.h / 2 - 48, { size: 146, rot: -0.14, life: 0.42 });
  }

  // Beat 3: Execute Hit (inverted dark navy row + bold heavy-inked alternating pink/lavender starburst + twin tilted smoke rings + ドン!)
  execute(i) {
    if (!this.filtered[i]) return;
    if (fx.calm) { this.emit('execute', { item: this.filtered[i] }); return; }
    const n = ++this.seq;
    this.idx = i;
    this.execIdx = i;
    this.renderRows();
    const c = at(this.pal);
    this.ps.x = 0.78; this.ps.to = 1;
    this.ppop.x = 1.16; this.ppop.to = 1;
    this.ptilt.x = -3.8; this.ptilt.to = 0;
    inkBurst(c.x, c.y, { r: c.w * 0.70, spikes: 14, life: 0.46, doubleLayer: false, layer: this.back });
    sfx('don', c.x + c.w * 0.36, c.y + c.h * 0.32, { size: 146, rot: -0.09, life: 0.68 });
    later(90, () => {
      if (n !== this.seq) return;
      donut(c.x + c.w * 0.42, c.y - c.h / 2 - 34, { r: 24, vx: 18, vy: -26, life: 0.85, tilt: 0.16 });
      later(60, () => donut(c.x + c.w * 0.22, c.y - c.h / 2 - 14, { r: 14, vx: 12, vy: -18, life: 0.75, tilt: 0.12 }));
    });
    later(1300, () => {
      if (n !== this.seq) return;
      this.execIdx = -1;
      this.renderRows();
    });
    this.emit('execute', { item: this.filtered[i] });
  }

  frame(dt) {
    this.tsq.step(dt);
    const y = this.ps.step(dt), p = this.ppop.step(dt), r = this.ptilt.step(dt);
    const still = Math.abs(y - 1) < 0.001 && Math.abs(this.ps.v) < 0.01 && Math.abs(p - 1) < 0.001 && Math.abs(r) < 0.02;
    this.pal.style.transform = still ? '' : `rotate(${r.toFixed(2)}deg) scale(${((1 + (1 - y) * 0.2) * p).toFixed(3)}, ${(y * p).toFixed(3)})`;
  }
}
fx.define('sakuga-command', SakugaCommand);
}
component(window.SakugaFX);
})();
