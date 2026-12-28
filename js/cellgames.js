// npc/js/cellgames.js — CELL GAMES: jailed thieves get three quick, risky ways to break out themselves.
//   a) BEND THE BARS  – alternate two keys to fill a bar against decay      → squeeze out on the x1 side
//   b) AIR VENT       – top-down dodge through a scrolling vent for 8 s     → pop out of a vent far away
//   c) BRIBE THE DOG  – remember which snack is where after a shuffle (×2)  → the gate opens for 3 s
// Failure → 6 s cooldown and a vague warning to the uncle. Host validates everything (see PLUGINS.md).

/* ------------------------------------------------------------------ *
 *  Tuning + pure game logic (exported for tests)
 * ------------------------------------------------------------------ */
export const COOLDOWN = 6, FRESH = 8, BRIBE_OPEN = 3;
export const MIN_TIME = { bars: 2, vent: 7, bribe: 4 };          // host rejects results faster than this
export const BARS = { gain: 0.035, wrongPenalty: 0.015, decayBase: 0.08, decayFill: 0.08, limit: 22 };
export const VENT = { W: 240, H: 300, pr: 8, speed: 210, dur: 8, spawn: 0.5, v0: 110, v1: 70, calm: 1.2 };
export const BRIBE = { rounds: 2, show: 1.2, swapT: 0.42, swaps: [3, 4], pickT: 4.5 };
export const SNACKS = [['🌭', 'hot dog'], ['🍩', 'donut'], ['🧀', 'cheese'], ['🍪', 'cookie'], ['🥨', 'pretzel'], ['🍗', 'drumstick']];
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

export function barsNew() { return { fill: 0, last: null, t: 0, presses: 0, done: false, ok: false }; }
/** side 'L' | 'R'. Alternating sides fills; pressing the same side twice slips a little. */
export function barsPress(s, side) {
  if (s.done || (side !== 'L' && side !== 'R')) return s;
  if (s.last === side) s.fill = Math.max(0, s.fill - BARS.wrongPenalty);
  else { s.fill = Math.min(1, s.fill + BARS.gain); s.presses++; }
  s.last = side;
  if (s.fill >= 1) { s.done = true; s.ok = true; }
  return s;
}
/** decay grows as the bars bend further (they want to spring back) */
export function barsTick(s, dt) {
  if (s.done) return s;
  s.t += dt; s.fill = Math.max(0, s.fill - (BARS.decayBase + BARS.decayFill * s.fill) * dt);
  if (s.t >= BARS.limit) { s.done = true; s.ok = false; }
  return s;
}

export function ventNew(rng = Math.random) { return { x: VENT.W / 2, t: 0, next: 0.35, fans: [], done: false, ok: false, rng }; }
export const ventPlayerY = () => VENT.H - 40;
/** dir −1 | 0 | +1 (left/right). Fans fall from the top; touching one = fail; survive VENT.dur = win. */
export function ventTick(s, dt, dir) {
  if (s.done) return s;
  s.t += dt;
  s.x = clamp(s.x + (dir || 0) * VENT.speed * dt, VENT.pr + 6, VENT.W - VENT.pr - 6);
  const v = VENT.v0 + VENT.v1 * Math.min(1, s.t / VENT.dur);
  for (const f of s.fans) { f.y += v * dt; f.a += dt * 9; }
  if (s.fans.length && s.fans[0].y > VENT.H + 30) s.fans = s.fans.filter(f => f.y < VENT.H + 30);
  if (s.t < VENT.dur - VENT.calm && (s.next -= dt) <= 0) {
    s.next = VENT.spawn * (0.8 + 0.4 * s.rng());
    const r = 14 + s.rng() * 8;
    s.fans.push({ x: r + 8 + s.rng() * (VENT.W - 2 * r - 16), y: -r, r, a: 0 });
  }
  const py = ventPlayerY();
  for (const f of s.fans) if (Math.hypot(f.x - s.x, f.y - py) < f.r + VENT.pr - 3) { s.done = true; s.ok = false; s.hit = f; return s; }
  if (s.t >= VENT.dur) { s.done = true; s.ok = true; }
  return s;
}

/** one round: 3 distinct snacks on cards 0..2, a target card, and slot swaps */
export function bribeRound(rng = Math.random, nSwaps = 3) {
  const pool = SNACKS.map((_, i) => i);
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const swaps = [];
  for (let k = 0; k < nSwaps; k++) { const i = Math.floor(rng() * 3) % 3, j = (i + 1 + Math.floor(rng() * 2)) % 3; swaps.push([i, j]); }
  return { cards: pool.slice(0, 3), target: Math.floor(rng() * 3) % 3, swaps };
}
/** order[slot] = card after applying swaps (slot pairs) */
export function bribeOrder(swaps) {
  const o = [0, 1, 2];
  for (const [i, j] of swaps) { const tmp = o[i]; o[i] = o[j]; o[j] = tmp; }
  return o;
}
export function bribePick(round, slot) { return bribeOrder(round.swaps)[slot] === round.target; }

/* ------------------------------------------------------------------ *
 *  Plugin
 * ------------------------------------------------------------------ */
export function init(API) {
  const HAS_DOM = typeof document !== 'undefined' && !!document.createElement;
  const JAIL = API.JAIL, GAME = API.GAME || {};
  const isHost = () => { try { return API.NET?.mode !== 'client'; } catch { return true; } };
  const boys = () => (API.ACTORS && API.ACTORS.boys) || [];
  const tagOf = (a) => (a && a.tag) || '?';

  // ---- host state
  const S = { cd: {}, fresh: {}, starts: {}, op: {}, puff: [0, 0, 0], bribeUntil: 0, now: 0 };
  // ---- client mirror
  const MIR = { cd: {}, fr: {}, op: {}, p: null };
  // ---- local UI state
  const ui = { open: false, mode: 'menu', game: null, how: null, resT: 0, resOk: false, localCd: 0, opSeen: {}, prevE: false, hold: 0, cdTxt: '' };
  const R = {};                                          // DOM refs (built lazily)

  try { API.cellgames = { fresh: (tag) => (isHost() ? S.fresh[tag] : MIR.fr[tag]) || 0, cooldown: (tag) => (isHost() ? S.cd[tag] : MIR.cd[tag]) || 0 }; } catch { /* read-only API */ }

  /* ---------- host helpers ---------- */
  const clearAt = (x, z) => { try { return (!API.NAV?.clear || API.NAV.clear(x, z)) && !(JAIL?.inside && JAIL.inside(x, z)); } catch { return true; } };
  function findClear(x, z, outward = 1) {
    const offs = [[0, 0], [0.3, 0], [0.6, 0], [0, 0.4], [0, -0.4], [0.9, 0], [0.5, 0.6], [0.5, -0.6], [1.2, 0], [0.9, 0.9], [0.9, -0.9], [1.6, 0], [1.2, 1.2], [1.2, -1.2], [2.0, 0]];
    for (const [dx, dz] of offs) if (clearAt(x + dx * outward, z + dz)) return { x: x + dx * outward, z: z + dz };
    return null;
  }
  function ventSpot() {
    const cx = (JAIL.x0 + JAIL.x1) / 2, cz = (JAIL.z0 + JAIL.z1) / 2, P = API.player?.pos;
    let c = (API.POIS || []).filter(p => p && p.kind !== 'seat' && Math.hypot(p.x - cx, p.z - cz) >= 15);
    c = c.concat([{ x: 0, z: 0 }, { x: 15, z: -5 }, { x: -15, z: -10 }, { x: 0, z: -11 }, { x: 5, z: 10 }, { x: 18, z: 2 }]
      .filter(p => Math.hypot(p.x - cx, p.z - cz) >= 15));
    for (let i = c.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [c[i], c[j]] = [c[j], c[i]]; }
    c.sort((a, b) => (P && Math.hypot(a.x - P.x, a.z - P.z) < 6 ? 1 : 0) - (P && Math.hypot(b.x - P.x, b.z - P.z) < 6 ? 1 : 0));  // away from the uncle first
    for (const p of c) {
      const a = Math.random() * Math.PI * 2, x = p.x + Math.sin(a) * 0.4, z = p.z + Math.cos(a) * 0.4;
      if (clearAt(x, z)) return { x, z };
      if (clearAt(p.x, p.z)) return { x: p.x, z: p.z };
    }
    return { x: 0, z: 0 };
  }
  function placeBody(actor, x, z) {
    const b = actor.body;
    b.pos.set(x, 0, z); if (b.prev) b.prev.copy(b.pos); if (b.vel) b.vel.set(0, 0, 0);
    try { if (actor.a && actor.a.W) API.initFeet(actor.a.W); else if (API.feetFor) API.feetFor(actor.body); } catch { /* ignore */ }
  }
  function markFresh(actor) {
    S.fresh[tagOf(actor)] = FRESH; if (actor.body) actor.body.freshEscapee = true;
  }
  function puffAt(x, z) { S.puff = [S.puff[0] + 1, Math.round(x * 100) / 100, Math.round(z * 100) / 100]; }

  function performEscape(actor, how) {
    const b = actor.body;
    let spot;
    if (how === 'bars') {
      const z = clamp(b.pos.z, JAIL.z0 + 0.35, JAIL.z1 - 0.35);
      spot = findClear(JAIL.x1 + 0.6, z, 1) || findClear(JAIL.x1 + 0.6, (JAIL.z0 + JAIL.z1) / 2, 1) || { x: JAIL.x1 + 0.6, z };
    } else if (how === 'vent') {
      spot = ventSpot();
    } else {                                              // bribe: gate opens briefly, he's nudged to the doorway
      try { JAIL.setOpen(true); } catch { JAIL.open = true; }
      GAME.closeAt = Math.max(GAME.closeAt || 0, S.now + BRIBE_OPEN);
      S.bribeUntil = S.now + BRIBE_OPEN;
      spot = { x: JAIL.doorX, z: JAIL.z0 + 0.45 };
    }
    b.jailed = false;
    placeBody(actor, spot.x, spot.z);
    markFresh(actor);
    puffAt(how === 'bribe' ? JAIL.doorX : spot.x, how === 'bribe' ? JAIL.z0 : spot.z);
    GAME.escapes = (GAME.escapes || 0) + 1;
    API.toast(how === 'bribe' ? 'The dog took the snack — the gate is open! GO GO GO (3 s)' : 'You broke out! Blend in fast!', 'good', actor);
    API.toast(how === 'bribe' ? 'The cell gate creaked open!' : 'Someone escaped the cell!', 'bad');
  }

  /* ---------- local UI ---------- */
  const css = {
    panel: 'pointer-events:auto;background:rgba(20,14,30,0.88);border:2px solid #c49aff;border-radius:18px;padding:14px 18px 18px;width:min(92vw,400px);box-shadow:0 10px 40px rgba(0,0,0,.55);text-align:center;user-select:none;-webkit-user-select:none;touch-action:none;position:relative',
    btn: 'display:block;width:100%;margin:8px 0;padding:12px 14px;font:inherit;font-size:16px;border-radius:14px;border:2px solid #ffcf7a;background:rgba(255,207,122,0.12);color:#fff;cursor:pointer;text-align:left',
    big: 'flex:1;height:86px;font:inherit;font-size:26px;border-radius:16px;border:2px solid #c49aff;background:rgba(196,154,255,0.18);color:#fff;cursor:pointer;touch-action:none',
  };
  function mk(tag, style, html) { const e = document.createElement(tag); if (style) e.style.cssText = style; if (html != null) e.innerHTML = html; return e; }
  function buildUI() {
    if (R.root || !HAS_DOM) return !!R.root;
    const host = API.hudRoot || document.body; if (!host) return false;
    R.root = mk('div', 'position:fixed;inset:0;display:none;place-items:center;z-index:60;pointer-events:none;font-family:system-ui,sans-serif;font-weight:700;color:#fff');
    R.panel = mk('div', css.panel);
    for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'wheel']) R.panel.addEventListener(ev, e => e.stopPropagation(), { passive: true });
    const x = mk('button', 'position:absolute;right:10px;top:8px;width:36px;height:36px;border-radius:50%;border:2px solid #c49aff;background:transparent;color:#fff;font:inherit;font-size:16px;cursor:pointer', '✕');
    x.title = 'Close (Esc)'; x.addEventListener('click', closeUI);
    R.body = mk('div', '');
    R.panel.append(x, R.body); R.root.append(R.panel); host.append(R.root);
    // floating "escape" button for touch / mouse players while jailed
    R.escBtn = mk('button', 'position:fixed;left:50%;bottom:150px;transform:translateX(-50%);z-index:55;display:none;padding:14px 22px;font:700 17px system-ui,sans-serif;border-radius:16px;border:2px solid #ffe21a;background:rgba(20,14,30,0.85);color:#ffe21a;cursor:pointer;pointer-events:auto', '🔓 ESCAPE [E]');
    R.escBtn.addEventListener('pointerdown', e => { e.stopPropagation(); e.preventDefault(); openUI(); });
    host.append(R.escBtn);
    return true;
  }
  function myTag() { try { const me = API.localActor?.(); return me && me.role === 'boy' ? me.tag : null; } catch { return null; } }
  function cdLeft() { const tag = myTag(); const m = tag ? ((isHost() ? S.cd[tag] : MIR.cd[tag]) || 0) : 0; return Math.max(ui.localCd, m); }

  function openUI() {
    if (ui.open || !buildUI()) return;
    ui.open = true; R.root.style.display = 'grid'; R.escBtn.style.display = 'none';
    try { if (document.pointerLockElement) document.exitPointerLock(); } catch { /* ignore */ }
    showMenu();
  }
  function closeUI() {
    if (!ui.open) return;
    ui.open = false; ui.game = null; ui.how = null; ui.hold = 0; ui.mode = 'menu';
    if (R.root) { R.root.style.display = 'none'; R.body.innerHTML = ''; }
  }
  function showMenu() {
    ui.mode = 'menu'; ui.game = null; ui.how = null; ui.cdTxt = '';
    R.body.innerHTML = '';
    R.body.append(mk('div', 'color:#ffcf7a;font-size:22px;letter-spacing:1px;margin:2px 0 2px', 'CELL GAMES'),
      mk('div', 'font-size:13px;opacity:.8;margin-bottom:6px', 'Bust yourself out — but fail and the uncle hears you'));
    const games = [['bars', '🔩 BEND THE BARS', 'Mash A / D (or ◀ ▶) in turns · ~10 s'], ['vent', '🌀 AIR VENT', 'Dodge the fans for 8 s · pop out far away'], ['bribe', '🦴 BRIBE THE GUARD DOG', 'Remember the snack · gate opens for 3 s']];
    R.menuBtns = games.map(([how, title, sub], i) => {
      const b = mk('button', css.btn, `<span style="color:#ffe21a">${i + 1}</span> ${title}<div style="font-size:12px;font-weight:600;opacity:.75;margin-top:3px">${sub}</div>`);
      b.addEventListener('click', () => startGame(how)); R.body.append(b); return b;
    });
    R.cd = mk('div', 'min-height:22px;margin-top:6px;color:#ffe21a;font-size:15px', '');
    R.body.append(R.cd, mk('div', 'font-size:11px;opacity:.55;margin-top:4px', 'Esc to close · a friend with the key can still free you'));
    menuTick();
  }
  function menuTick() {
    const cd = cdLeft(), txt = cd > 0 ? `⏳ The guards are watching… try again in ${Math.ceil(cd)} s` : '';
    if (txt !== ui.cdTxt) {
      ui.cdTxt = txt; R.cd.textContent = txt;
      for (const b of R.menuBtns || []) { b.disabled = cd > 0; b.style.opacity = cd > 0 ? '0.45' : '1'; }
    }
  }
  function startGame(how) {
    if (!ui.open || ui.mode !== 'menu' || cdLeft() > 0) return;
    ui.how = how; ui.mode = how; R.body.innerHTML = '';
    try { API.sendAction({ t: 'cell:start', how }); } catch { /* ignore */ }
    if (how === 'bars') buildBars(); else if (how === 'vent') buildVent(); else buildBribe();
  }
  function finish(ok) {
    if (ui.mode === 'result') return;
    const how = ui.how;
    ui.mode = 'result'; ui.resOk = ok; ui.resT = ok ? 2.5 : 1.8; ui.game = null;
    if (!ok) ui.localCd = COOLDOWN;
    const msg = ok ? { bars: 'You squeezed through the bars!', vent: 'Whoosh — into the vent!', bribe: 'Good doggo! The gate is opening…' }[how]
                   : { bars: 'The bars sprang back. CLANG!', vent: 'Bonk! A fan got you.', bribe: 'Wrong snack. The dog barks!' }[how];
    R.body.innerHTML = '';
    R.body.append(mk('div', `font-size:30px;margin:18px 0 6px;color:${ok ? '#ffe21a' : '#ff7a7a'}`, ok ? 'SUCCESS!' : 'FAILED'), mk('div', 'font-size:15px;margin-bottom:14px', msg || ''));
    try { API.sendAction({ t: 'cell:escape', how, ok: !!ok }); } catch { /* ignore */ }
  }

  // --- bars view
  function buildBars() {
    ui.game = barsNew();
    R.body.append(mk('div', 'color:#ffcf7a;font-size:20px;margin:4px 0', '🔩 BEND THE BARS'),
      mk('div', 'font-size:13px;opacity:.85;margin-bottom:10px', 'Alternate <b style="color:#ffe21a">A</b> and <b style="color:#ffe21a">D</b> (or tap ◀ ▶ in turns). Same key twice = slip!'));
    const outer = mk('div', 'height:26px;border-radius:13px;background:rgba(255,255,255,.12);overflow:hidden;border:2px solid #ffcf7a');
    R.fill = mk('div', 'height:100%;width:0%;background:linear-gradient(90deg,#c49aff,#ffe21a)');
    outer.append(R.fill);
    R.timer = mk('div', 'font-size:13px;opacity:.8;margin:6px 0 10px', '');
    const row = mk('div', 'display:flex;gap:12px');
    const l = mk('button', css.big, '◀ A'), r = mk('button', css.big, 'D ▶');
    l.addEventListener('pointerdown', e => { e.preventDefault(); barsHit('L'); });
    r.addEventListener('pointerdown', e => { e.preventDefault(); barsHit('R'); });
    R.bl = l; R.br = r; row.append(l, r);
    R.body.append(outer, R.timer, row);
  }
  function barsHit(side) {
    if (ui.mode !== 'bars' || !ui.game) return;
    barsPress(ui.game, side);
    const b = side === 'L' ? R.bl : R.br; if (b) { b.style.transform = 'scale(0.93)'; setTimeout(() => { b.style.transform = ''; }, 70); }
    if (ui.game.done) finish(ui.game.ok);
  }
  function barsTickUI(dt) {
    const g = ui.game; barsTick(g, dt);
    R.fill.style.width = (g.fill * 100).toFixed(1) + '%';
    R.panel.style.transform = g.fill > 0.6 ? `translateX(${(Math.random() - 0.5) * 4 * g.fill}px)` : '';
    const left = Math.max(0, BARS.limit - g.t), txt = `${Math.ceil(left)} s before the guard looks over`;
    if (R.timer.textContent !== txt) R.timer.textContent = txt;
    if (g.done) { R.panel.style.transform = ''; finish(g.ok); }
  }

  // --- vent view
  function buildVent() {
    ui.game = ventNew(); ui.hold = 0;
    R.body.append(mk('div', 'color:#ffcf7a;font-size:20px;margin:4px 0', '🌀 AIR VENT'), mk('div', 'font-size:13px;opacity:.85;margin-bottom:8px', 'Crawl! Dodge the fans with A / D (or hold ◀ ▶) for 8 s'));
    R.cv = mk('canvas', 'display:block;margin:0 auto;border-radius:12px;border:2px solid #c49aff;background:#141019;max-width:100%;touch-action:none');
    R.cv.width = VENT.W; R.cv.height = VENT.H; R.ctx = R.cv.getContext ? R.cv.getContext('2d') : null;
    const holdAt = (e) => { const r = R.cv.getBoundingClientRect(); ui.hold = (e.clientX - r.left) < r.width / 2 ? -1 : 1; };
    R.cv.addEventListener('pointerdown', e => { e.preventDefault(); holdAt(e); });
    R.cv.addEventListener('pointermove', e => { if (ui.hold) holdAt(e); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) R.cv.addEventListener(ev, () => { ui.hold = 0; });
    const row = mk('div', 'display:flex;gap:12px;margin-top:10px');
    for (const [txt, d] of [['◀', -1], ['▶', 1]]) {
      const b = mk('button', css.big + ';height:64px', txt);
      b.addEventListener('pointerdown', e => { e.preventDefault(); ui.hold = d; });
      for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(ev, () => { if (ui.hold === d) ui.hold = 0; });
      row.append(b);
    }
    R.body.append(R.cv, row);
  }
  function ventTickUI(dt) {
    const g = ui.game, k = API.keys;
    let dir = ui.hold;
    if (k && k.has) { if (k.has('KeyA') || k.has('ArrowLeft')) dir -= 1; if (k.has('KeyD') || k.has('ArrowRight')) dir += 1; }
    ventTick(g, dt, clamp(dir, -1, 1));
    drawVent(g);
    if (g.done) finish(g.ok);
  }
  function drawVent(g) {
    const c = R.ctx; if (!c) return;
    const W = VENT.W, H = VENT.H;
    c.fillStyle = '#17121f'; c.fillRect(0, 0, W, H);
    c.strokeStyle = 'rgba(196,154,255,0.18)'; c.lineWidth = 2;
    const off = (g.t * 90) % 30;
    for (let y = -30 + off; y < H; y += 30) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); }
    c.fillStyle = '#2a2236'; c.fillRect(0, 0, 6, H); c.fillRect(W - 6, 0, 6, H);
    for (const f of g.fans) {
      c.save(); c.translate(f.x, f.y);
      c.fillStyle = 'rgba(255,120,120,0.18)'; c.beginPath(); c.arc(0, 0, f.r, 0, Math.PI * 2); c.fill();
      c.rotate(f.a); c.fillStyle = '#c9c4d6';
      for (let i = 0; i < 3; i++) { c.rotate(Math.PI * 2 / 3); c.beginPath(); c.ellipse(f.r * 0.5, 0, f.r * 0.5, f.r * 0.2, 0, 0, Math.PI * 2); c.fill(); }
      c.fillStyle = '#6d6680'; c.beginPath(); c.arc(0, 0, 3.5, 0, Math.PI * 2); c.fill();
      c.restore();
    }
    const py = ventPlayerY();
    c.fillStyle = '#ffe21a'; c.beginPath(); c.arc(g.x, py, VENT.pr, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#20180a'; c.fillRect(g.x - 4, py - 3, 2, 2); c.fillRect(g.x + 2, py - 3, 2, 2);
    c.fillStyle = 'rgba(255,255,255,0.15)'; c.fillRect(10, 8, W - 20, 6);
    c.fillStyle = '#ffcf7a'; c.fillRect(10, 8, (W - 20) * Math.min(1, g.t / VENT.dur), 6);
  }

  // --- bribe view
  function buildBribe() {
    ui.game = { round: 0, rounds: BRIBE.swaps.map(n => bribeRound(Math.random, n)), phase: 'show', t: 0, step: 0, done: false, ok: false };
    R.body.append(mk('div', 'color:#ffcf7a;font-size:20px;margin:4px 0', '🦴 BRIBE THE GUARD DOG'));
    R.msg = mk('div', 'font-size:15px;min-height:22px;margin:4px 0 10px', '');
    R.area = mk('div', 'position:relative;width:300px;max-width:100%;height:108px;margin:0 auto');
    R.cards = [0, 1, 2].map(k => {
      const c = mk('button', 'position:absolute;top:4px;width:86px;height:100px;border-radius:14px;border:2px solid #ffcf7a;font:inherit;font-size:40px;cursor:pointer;transition:left .3s ease,background .2s;color:#20180a');
      c.addEventListener('pointerdown', e => { e.preventDefault(); bribeClickCard(k); });
      R.area.append(c); return c;
    });
    R.round = mk('div', 'font-size:12px;opacity:.7;margin-top:8px', '');
    R.body.append(R.msg, R.area, R.round);
    bribeLayout(); bribeFaces(true);
    R.msg.textContent = 'Remember the snacks…';
  }
  function bribeLayout() {
    const g = ui.game, rd = g.rounds[g.round], order = bribeOrder(rd.swaps.slice(0, g.step));
    for (let k = 0; k < 3; k++) R.cards[k].style.left = (7 + order.indexOf(k) * 100) + 'px';
    R.round.textContent = `Round ${g.round + 1} / ${BRIBE.rounds}`;
  }
  function bribeFaces(up) {
    const rd = ui.game.rounds[ui.game.round];
    for (let k = 0; k < 3; k++) { R.cards[k].textContent = up ? SNACKS[rd.cards[k]][0] : '?'; R.cards[k].style.background = up ? '#ffcf7a' : '#c49aff'; }
  }
  function bribeSlotPick(slot) {
    const g = ui.game; if (!g || g.phase !== 'pick') return;
    const rd = g.rounds[g.round];
    bribeFaces(true);
    if (!bribePick(rd, slot)) { g.done = true; g.ok = false; g.phase = 'end'; return; }
    if (g.round + 1 >= BRIBE.rounds) { g.done = true; g.ok = true; g.phase = 'end'; return; }
    g.phase = 'between'; g.t = 0; R.msg.textContent = 'Woof! One more…';
  }
  function bribeClickCard(k) {
    const g = ui.game; if (!g || g.phase !== 'pick') return;
    const order = bribeOrder(g.rounds[g.round].swaps); bribeSlotPick(order.indexOf(k));
  }
  function bribeTickUI(dt) {
    const g = ui.game; g.t += dt;
    const rd = g.rounds[g.round];
    if (g.phase === 'show' && g.t >= BRIBE.show) { g.phase = 'shuffle'; g.t = 0; g.step = 0; bribeFaces(false); R.msg.textContent = 'Shuffle shuffle…'; }
    else if (g.phase === 'shuffle' && g.t >= BRIBE.swapT) {
      g.t = 0; g.step++; bribeLayout();
      if (g.step >= rd.swaps.length) { g.phase = 'pick'; g.t = 0; R.msg.innerHTML = `The dog wants the <span style="color:#ffe21a">${SNACKS[rd.cards[rd.target]][0]} ${SNACKS[rd.cards[rd.target]][1]}</span>! (click or 1/2/3)`; }
    } else if (g.phase === 'pick' && g.t >= BRIBE.pickT) { g.done = true; g.ok = false; g.phase = 'end'; R.msg.textContent = 'Too slow! The dog got bored.'; }
    else if (g.phase === 'between' && g.t >= 0.7) { g.round++; g.phase = 'show'; g.t = 0; g.step = 0; bribeLayout(); bribeFaces(true); R.msg.textContent = 'Remember the snacks…'; }
    if (g.done) finish(g.ok);
  }

  function tickUI(dt) {
    if (ui.mode === 'menu') menuTick();
    else if (ui.mode === 'bars' && ui.game) barsTickUI(dt);
    else if (ui.mode === 'vent' && ui.game) ventTickUI(dt);
    else if (ui.mode === 'bribe' && ui.game) bribeTickUI(dt);
    else if (ui.mode === 'result') { if ((ui.resT -= dt) <= 0) { if (ui.resOk) closeUI(); else showMenu(); } }
  }
  function onKey(e) {
    try {
      if (!ui.open) return;
      if (e.code === 'Escape') { closeUI(); return; }
      if (e.repeat) return;
      const n = e.code === 'Digit1' || e.code === 'Numpad1' ? 0 : e.code === 'Digit2' || e.code === 'Numpad2' ? 1 : e.code === 'Digit3' || e.code === 'Numpad3' ? 2 : -1;
      if (ui.mode === 'menu' && n >= 0) startGame(['bars', 'vent', 'bribe'][n]);
      else if (ui.mode === 'bars') { if (e.code === 'KeyA' || e.code === 'ArrowLeft') barsHit('L'); else if (e.code === 'KeyD' || e.code === 'ArrowRight') barsHit('R'); }
      else if (ui.mode === 'bribe' && n >= 0) bribeSlotPick(n);
    } catch { /* never throw */ }
  }
  if (typeof addEventListener === 'function') addEventListener('keydown', onKey);

  /* ---------- dust puff (all machines) ---------- */
  const puff = { obj: null, mat: null, parts: [], t: 0, active: false, seen: 0 };
  function spawnPuff(x, z) {
    try {
      const T = API.THREE; if (!T || !API.scene) return;
      if (!puff.obj) {
        puff.obj = new T.Group(); puff.mat = new T.MeshBasicMaterial({ color: 0xd8ccb6, transparent: true, opacity: 0.5, depthWrite: false });
        const g = new T.SphereGeometry(0.16, 8, 6);
        for (let i = 0; i < 7; i++) { const m = new T.Mesh(g, puff.mat); const a = i / 7 * Math.PI * 2; m.userData.d = [Math.sin(a), 0.35 + (i % 3) * 0.2, Math.cos(a)]; puff.obj.add(m); puff.parts.push(m); }
        puff.obj.visible = false; API.scene.add(puff.obj);
      }
      puff.obj.position.set(x, 0.15, z); puff.t = 0; puff.active = true; puff.obj.visible = true;
    } catch { /* ignore */ }
  }
  function puffTick(dt) {
    puff.t += dt; const k = puff.t / 0.9;
    if (k >= 1) { puff.active = false; puff.obj.visible = false; return; }
    for (const m of puff.parts) { const d = m.userData.d; m.position.set(d[0] * k * 0.9, d[1] * k, d[2] * k * 0.9); m.scale.setScalar(1 + k * 2.2); }
    puff.mat.opacity = 0.5 * (1 - k);
  }

  function resetAll() {
    S.cd = {}; S.fresh = {}; S.starts = {}; S.op = {}; S.bribeUntil = 0;
    MIR.cd = {}; MIR.fr = {}; MIR.op = {};
    ui.localCd = 0; ui.opSeen = {};
    for (const B of boys()) if (B.body) B.body.freshEscapee = false;
    closeUI(); if (R.escBtn) R.escBtn.style.display = 'none';
  }

  return {
    onStart() { try { resetAll(); } catch { /* ignore */ } },

    update(dt, t) {
      try {
        S.now = t;
        for (const k in S.cd) if ((S.cd[k] -= dt) <= 0) delete S.cd[k];
        for (const k in S.fresh) if ((S.fresh[k] -= dt) <= 0) { delete S.fresh[k]; const B = boys().find(b => b.tag === k); if (B && B.body) B.body.freshEscapee = false; }
        if (S.bribeUntil) {
          for (const B of boys()) {                         // anyone else who slips out while the gate is open is free
            const b = B.body; if (!b || !b.jailed || b.carried) continue;
            if (!JAIL.inside(b.pos.x, b.pos.z)) { b.jailed = false; markFresh(B); API.toast('You slipped out behind the dog!', 'good', B); }
          }
          if (t >= S.bribeUntil) {
            S.bribeUntil = 0;
            if (JAIL.open && (GAME.closeAt || 0) <= t + 1e-3) { JAIL.setOpen(false); API.toast('The cell gate swung shut.'); }
            if (!JAIL.open) for (const B of boys()) {        // dawdlers still inside get locked back in
              const b = B.body; if (!b || b.jailed || b.carried) continue;
              if (JAIL.inside(b.pos.x, b.pos.z)) { b.jailed = true; delete S.fresh[B.tag]; b.freshEscapee = false; API.toast('Too slow! The gate shut on you.', 'bad', B); }
            }
          }
        }
      } catch { /* never throw */ }
    },

    boyAction(B, inp, dt, t) {
      try {
        const b = B && B.body; if (!b || !b.jailed || b.carried || GAME.over) return null;
        if (inp && inp.Epress) { if (B.local) openUI(); else S.op[B.tag] = (S.op[B.tag] || 0) + 1; }
        const cd = S.cd[B.tag] || 0;
        if (cd > 0) return { text: `Escape cooldown ${Math.ceil(cd)}s… (or wait for a friend with the key)`, prog: 1 - cd / COOLDOWN };
        return { text: 'Press [E] to try an escape (3 ways) — or wait for a friend with the key' };
      } catch { return null; }
    },

    onJail(victim) { try { if (victim && victim.tag) { delete S.fresh[victim.tag]; delete S.starts[victim.tag]; if (victim.body) victim.body.freshEscapee = false; } } catch { /* ignore */ } },

    onAction(actor, a) {
      try {
        if (!a || typeof a.t !== 'string' || a.t.slice(0, 5) !== 'cell:') return;
        if (!actor || actor.role !== 'boy' || !actor.body) return;
        const tag = actor.tag, b = actor.body, how = a.how;
        if (how !== 'bars' && how !== 'vent' && how !== 'bribe') return;
        if (!b.jailed || b.carried || GAME.over) return;
        if (a.t === 'cell:start') { if (!(S.cd[tag] > 0)) S.starts[tag] = { how, t: S.now }; return; }
        if (a.t !== 'cell:escape') return;
        const st = S.starts[tag]; delete S.starts[tag];
        if (S.cd[tag] > 0) return;                           // still on cooldown: ignore
        if (!a.ok) {
          S.cd[tag] = COOLDOWN;
          API.toast('Someone is rattling the cell bars!', 'bad', API.ACTORS && API.ACTORS.uncle);
          return;
        }
        if (!st || st.how !== how || S.now - st.t < MIN_TIME[how] - 0.05) { API.toast('The guard dog sniffed you out — try again.', 'bad', actor); return; }
        performEscape(actor, how);
      } catch { /* never throw */ }
    },

    snapshot() {
      const o = {}, r1 = v => Math.round(v * 10) / 10;
      let n = 0; const cd = {}; for (const k in S.cd) { cd[k] = r1(S.cd[k]); n++; } if (n) o.cd = cd;
      n = 0; const fr = {}; for (const k in S.fresh) { fr[k] = r1(S.fresh[k]); n++; } if (n) o.fr = fr;
      n = 0; for (const k in S.op) n++; if (n) o.op = S.op;
      if (S.puff[0]) o.p = S.puff;
      return o;
    },

    apply(d) {
      try {
        if (!d || typeof d !== 'object') return;
        MIR.cd = d.cd || {}; MIR.fr = d.fr || {}; MIR.op = d.op || {}; if (Array.isArray(d.p)) MIR.p = d.p;
        for (const B of boys()) if (B.body) B.body.freshEscapee = (MIR.fr[B.tag] || 0) > 0;
      } catch { /* ignore */ }
    },

    render(dt, t) {
      try {
        dt = Math.min(dt || 0, 0.1);
        // dust puffs where someone popped out
        const p = isHost() ? S.puff : MIR.p;
        if (p && p[0] && p[0] !== puff.seen) { puff.seen = p[0]; spawnPuff(p[1], p[2]); }
        if (puff.active) puffTick(dt);
        if (ui.localCd > 0) ui.localCd = Math.max(0, ui.localCd - dt);

        const me = API.localActor ? API.localActor() : null;
        const jailedMe = !!(me && me.role === 'boy' && me.body && me.body.jailed && !me.body.carried && !GAME.over);
        if (!jailedMe) {
          if (ui.open) closeUI();
          if (R.escBtn && R.escBtn.style.display !== 'none') R.escBtn.style.display = 'none';
          ui.prevE = false;
          return;
        }
        if (!buildUI()) return;
        // open requests: local E key edge, or (clients) the host saw our E press / action button
        const e = !!(API.keys && API.keys.has && API.keys.has('KeyE'));
        if (e && !ui.prevE && !ui.open) openUI();
        ui.prevE = e;
        if (!isHost()) {
          const n = MIR.op[me.tag] || 0, seen = ui.opSeen[me.tag];
          if (seen === undefined) ui.opSeen[me.tag] = n;
          else if (n > seen) { ui.opSeen[me.tag] = n; openUI(); }
        }
        const want = ui.open ? 'none' : 'block';
        if (R.escBtn.style.display !== want) R.escBtn.style.display = want;
        if (ui.open) tickUI(dt);
      } catch { /* never throw */ }
    },
  };
}
