// Uncle Patrol plugin: SUSPICION METER + MUSEUM PANIC  (contract: ../PLUGINS.md)
//
// A) Suspicion (host-simulated, per real boy 0..1): rises when the uncle could notice odd behaviour
//    (running, jumping, bumping into people, lurking right behind him); decays when acting casual.
//    The uncle sees a floating "!" above suspicious boys; each boy sees only his own meter.
// B) Museum Panic: jailing an innocent visitor makes every AI visitor flee at a run for 15 s —
//    running is normal then, so it's the thieves' chance.

const VIEW_DIST = 9;                    // m — the uncle notices things this close…
const VIEW_HALF = 100 * Math.PI / 180;  // …within ±100° of where he faces…
const RUN_SPEED = 1.9;                  // m/s — faster than this counts as running
const GAIN_RUN = 0.35;                  // /s while running in view (not during panic)
const GAIN_JUMP = 0.6;                  // per jump in view
const GAIN_BUMP = 0.15;                 // /s while bumping people (< 0.5 m, speed > 1 m/s) in view
const BUMP_DIST = 0.5, BUMP_SPEED = 1.0;
const GAIN_BEHIND = 0.1;                // /s lurking < 1.3 m behind the uncle (he can "feel" it, no view needed)
const BEHIND_DIST = 1.3, BEHIND_ANG = 110 * Math.PI / 180;
const DECAY = 0.08, DECAY_CASUAL = 0.2; // /s; casual = sitting or barely moving (looking at art)
const CASUAL_SPEED = 0.6;
const SHOW_AT = 0.6, RED_AT = 0.85;     // uncle's marker thresholds
const PANIC_TIME = 15;
const PANIC_MSG = 'An innocent visitor was jailed — the museum PANICS!';
const PATHS_PER_FRAME = 3;              // panic re-path budget (spreads NAV.path cost)

export function init(API) {
  const THREE = API.THREE;
  const hasDoc = typeof document !== 'undefined' && !!document.createElement;
  const host = () => !API.NET || API.NET.mode !== 'client';

  // ---------------- state ----------------
  const S = {
    sus: Object.create(null),      // tag → 0..1   (host: authoritative; client: mirror)
    idx: Object.create(null),      // tag → crowd index (client mirror; -1 = no agent)
    air: Object.create(null),      // tag → was airborne last frame (jump edge)
    panic: 0,                      // seconds left
    panicId: 0,                    // increments every panic start
    lastInn: (API.GAME && API.GAME.innocents) || 0,
  };
  let pathBudget = PATHS_PER_FRAME;

  function reset() {
    S.sus = Object.create(null); S.idx = Object.create(null); S.air = Object.create(null);
    S.panic = 0; S.lastInn = (API.GAME && API.GAME.innocents) || 0;
    for (const a of API.crowd || []) if (a && a._pnk) { a._pnk = 0; if (a.state === 'panic') { a.state = 'pick'; a.timer = rand(); } }
  }

  // ---------------- geometry helpers ----------------
  // 2D segment (ax,az)->(bx,bz) vs axis-aligned box {x,z,hw,hd}: slab test on t ∈ [0,1]
  function segHitsBox(ax, az, bx, bz, o) {
    const dx = bx - ax, dz = bz - az;
    let t0 = 0, t1 = 1;
    // x slab
    if (Math.abs(dx) < 1e-9) { if (ax < o.x - o.hw || ax > o.x + o.hw) return false; }
    else {
      let ta = (o.x - o.hw - ax) / dx, tb = (o.x + o.hw - ax) / dx;
      if (ta > tb) { const s = ta; ta = tb; tb = s; }
      if (ta > t0) t0 = ta; if (tb < t1) t1 = tb; if (t0 > t1) return false;
    }
    if (Math.abs(dz) < 1e-9) { if (az < o.z - o.hd || az > o.z + o.hd) return false; }
    else {
      let ta = (o.z - o.hd - az) / dz, tb = (o.z + o.hd - az) / dz;
      if (ta > tb) { const s = ta; ta = tb; tb = s; }
      if (ta > t0) t0 = ta; if (tb < t1) t1 = tb; if (t0 > t1) return false;
    }
    return true;
  }
  function losClear(ax, az, bx, bz) {
    const T = API.TALL; if (!T) return true;
    const minX = Math.min(ax, bx), maxX = Math.max(ax, bx), minZ = Math.min(az, bz), maxZ = Math.max(az, bz);
    for (let i = 0; i < T.length; i++) {
      const o = T[i];
      if (o.x + o.hw < minX || o.x - o.hw > maxX || o.z + o.hd < minZ || o.z - o.hd > maxZ) continue;   // cheap reject
      if (segHitsBox(ax, az, bx, bz, o)) return false;
    }
    return true;
  }
  const wrapA = API.wrapA || ((a) => Math.atan2(Math.sin(a), Math.cos(a)));
  const rand = API.rand || Math.random;

  // ---------------- suspicion simulation (host) ----------------
  function updateSuspicion(dt) {
    const Us = (API.uncleBodies ? API.uncleBodies() : [API.player]).filter(u => u && u.pos), boys = (API.ACTORS && API.ACTORS.boys) || [];
    if (!Us.length) return;
    const crowd = API.crowd || [];
    for (let k = 0; k < boys.length; k++) {
      const B = boys[k]; if (!B || !B.body || !B.tag) continue;
      const b = B.body, tag = B.tag;
      let s = S.sus[tag] || 0;
      const vx = b.vel ? b.vel.x : 0, vz = b.vel ? b.vel.z : 0, vy = b.vel ? b.vel.y : 0;
      const speed = Math.hypot(vx, vz);
      const airborne = b.onGround === false || Math.abs(vy) > 0.5;
      const jumped = airborne && !S.air[tag];
      S.air[tag] = airborne;
      let gain = 0;
      if (!b.jailed && !b.carried) {
        for (const U of Us) {
          const ux = U.pos.x, uz = U.pos.z, uyaw = U.yaw || 0; let g = 0;
          const dx = b.pos.x - ux, dz = b.pos.z - uz, d = Math.hypot(dx, dz);
          const ang = d > 1e-4 ? Math.abs(wrapA(Math.atan2(dx, dz) - uyaw)) : 0;
          if (d < VIEW_DIST && ang < VIEW_HALF && losClear(ux, uz, b.pos.x, b.pos.z)) {
            if (speed > RUN_SPEED && S.panic <= 0) g += GAIN_RUN * dt;
            if (jumped) g += GAIN_JUMP;
            if (speed > BUMP_SPEED) {
              let bump = d < BUMP_DIST;
              for (let i = 0; !bump && i < crowd.length; i++) {
                const o = crowd[i] && crowd[i].body; if (!o || o === b || o.jailed || o.carried) continue;
                const ox = o.pos.x - b.pos.x, oz = o.pos.z - b.pos.z;
                if (ox * ox + oz * oz < BUMP_DIST * BUMP_DIST) bump = true;
              }
              if (bump) g += GAIN_BUMP * dt;
            }
          }
          if (d < BEHIND_DIST && ang > BEHIND_ANG) g += GAIN_BEHIND * dt;
          if (g > gain) gain = g;
        }
      }
      if (gain > 0) s += gain;
      else s -= (b.sitting || speed < CASUAL_SPEED ? DECAY_CASUAL : DECAY) * dt;
      S.sus[tag] = Math.min(1, Math.max(0, s));
      S.idx[tag] = B.a && B.a.i != null ? B.a.i : -1;
    }
  }

  // ---------------- panic ----------------
  function startPanic() {
    const fresh = S.panic <= 0;
    S.panic = PANIC_TIME; S.panicId++;
    S.lastInn = (API.GAME && API.GAME.innocents) || 0;
    if (fresh) { try { API.toast && API.toast(PANIC_MSG, 'bad'); } catch (e) { /* ignore */ } }
  }

  function farPoi(x, z) {
    const P = API.POIS || []; if (!P.length) return null;
    for (let tries = 0; tries < 8; tries++) {
      const p = P[(rand() * P.length) | 0];
      if (p && Math.hypot(p.x - x, p.z - z) >= 10) return p;
    }
    let best = null, bd = -1;                                   // fallback: the farthest one
    for (const p of P) { const d = Math.hypot(p.x - x, p.z - z); if (d > bd) { bd = d; best = p; } }
    return best;
  }

  function panicThink(a, dt) {
    const b = a.body;
    if (a.human || b.carried || b.jailed || a.state === 'carried' || a.state === 'jailed' || a.state === 'escape') { a._pnk = 0; return false; }
    if (S.panic <= 0) {                                         // panic over: hand back to the normal brain
      if (a._pnk) { a._pnk = 0; a.path = null; a.state = 'pick'; a.timer = rand(); if (b.wish) b.wish.set(0, 0, 0); b.wishSpeed = 0; }
      return false;
    }
    if (a._pnk !== S.panicId) {                                 // first frame of this panic for this visitor
      if (b.sitting || a.sitK > 0) { try { API.unsit(a); } catch (e) { b.sitting = false; } }
      else if (a.poi) { try { API.releasePoi(a); } catch (e) { /* ignore */ } }
      a._pnk = S.panicId; a._pPath = null; a._pT = 0; a._pSpd = 0.8 + rand() * 0.2;
      a.state = 'panic';
    }
    a._pT += dt;
    let path = a._pPath;
    // arrived / no path / taking forever → new far target (budgeted per frame)
    if (path && path.length) {
      while (path.length > 1 && Math.hypot(path[0].x - b.pos.x, path[0].z - b.pos.z) < 0.6) path.shift();
      if (path.length === 1 && Math.hypot(path[0].x - b.pos.x, path[0].z - b.pos.z) < 0.8) path = a._pPath = null;
    }
    if ((!path || !path.length || a._pT > 9) && pathBudget > 0) {
      pathBudget--; a._pT = 0;
      const p = farPoi(b.pos.x, b.pos.z);
      let np = null;
      if (p) { try { np = API.NAV.path(b.pos.x, b.pos.z, p.x, p.z); } catch (e) { np = null; } }
      path = a._pPath = np && np.length ? np.slice() : null;
    }
    const run = (b.run || (b.walk || 1.3) * 2.5) * a._pSpd;
    if (path && path.length) {
      const dx = path[0].x - b.pos.x, dz = path[0].z - b.pos.z, d = Math.hypot(dx, dz) || 1;
      b.wish.set(dx / d, 0, dz / d); b.wishSpeed = run;
    } else {                                                    // waiting for a path: scramble away from the uncle
      const U = API.player;
      let dx = U ? b.pos.x - U.pos.x : 1, dz = U ? b.pos.z - U.pos.z : 0; const d = Math.hypot(dx, dz) || 1;
      b.wish.set(dx / d, 0, dz / d); b.wishSpeed = run * 0.7;
    }
    if (b.wish.x || b.wish.z) b.face = Math.atan2(b.wish.x, b.wish.z);
    return true;
  }

  // ---------------- visuals ----------------
  const ui = {};
  function buildUI() {
    if (!hasDoc || ui.built) return; ui.built = true;
    try {
      const root = API.hudRoot || document.body;
      const st = document.createElement('style');
      st.textContent = `
#susPanic{position:fixed;inset:0;pointer-events:none;z-index:40;display:none;
  background:radial-gradient(ellipse at center,rgba(255,0,0,0) 45%,rgba(255,20,40,0.55) 100%);}
#susBanner{position:fixed;top:64px;left:50%;transform:translateX(-50%);pointer-events:none;z-index:41;display:none;
  font:900 clamp(20px,4vw,38px) system-ui,sans-serif;color:#fff;background:rgba(150,0,20,0.85);padding:8px 22px;border-radius:14px;
  border:2px solid #ffe21a;text-shadow:0 2px 0 #000;letter-spacing:.5px;white-space:nowrap}
#susMeter{position:fixed;left:16px;bottom:120px;pointer-events:none;z-index:30;display:none;width:170px;
  background:rgba(20,14,30,0.8);border-radius:12px;padding:7px 10px;font:700 14px system-ui,sans-serif;color:#ffcf7a}
#susMeter .bar{height:9px;border-radius:5px;background:rgba(255,255,255,0.12);margin-top:5px;overflow:hidden}
#susMeter .bar i{display:block;height:100%;width:0;border-radius:5px;background:#6ee07a;transition:width .15s linear}`;
      document.head && document.head.appendChild(st);
      ui.vig = document.createElement('div'); ui.vig.id = 'susPanic'; root.appendChild(ui.vig);
      ui.ban = document.createElement('div'); ui.ban.id = 'susBanner'; root.appendChild(ui.ban);
      ui.meter = document.createElement('div'); ui.meter.id = 'susMeter';
      ui.meter.innerHTML = '<span>👀 Suspicion</span><div class="bar"><i></i></div>'; root.appendChild(ui.meter);
      ui.fill = ui.meter.querySelector('i'); ui.label = ui.meter.querySelector('span');
      ui.lastBan = ''; ui.lastW = -1;
    } catch (e) { ui.vig = ui.ban = ui.meter = null; }
  }

  // "!" badge texture (white, tinted by material colour)
  let badgeTex = null;
  function makeBadge() {
    if (badgeTex || !hasDoc) return badgeTex;
    try {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const g = c.getContext('2d'); if (!g) return null;
      g.fillStyle = '#ffffff'; g.beginPath(); g.arc(64, 64, 56, 0, Math.PI * 2); g.fill();
      g.lineWidth = 8; g.strokeStyle = '#222'; g.stroke();
      g.fillStyle = '#222'; g.font = '900 96px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('!', 64, 70);
      badgeTex = new THREE.CanvasTexture(c); if ('colorSpace' in badgeTex && THREE.SRGBColorSpace) badgeTex.colorSpace = THREE.SRGBColorSpace;
    } catch (e) { badgeTex = null; }
    return badgeTex;
  }
  const markers = [];   // pooled sprites
  const COL_Y = THREE.Color ? new THREE.Color('#ffe21a') : null, COL_R = THREE.Color ? new THREE.Color('#ff2a2a') : null;
  function marker(i) {
    if (markers[i]) return markers[i];
    try {
      const mat = new THREE.SpriteMaterial({ map: makeBadge(), color: 0xffe21a, depthTest: false, transparent: true });
      const sp = new THREE.Sprite(mat); sp.renderOrder = 999; sp.visible = false; sp.scale.set(0.35, 0.35, 0.35);
      API.scene && API.scene.add(sp); markers[i] = sp; return sp;
    } catch (e) { return null; }
  }

  // gentle two-tone siren (WebAudio, only after a user gesture)
  const snd = { ctx: null, osc: null, gain: null, armed: false };
  if (typeof addEventListener === 'function') {
    const arm = () => { snd.armed = true; removeEventListener('pointerdown', arm); removeEventListener('keydown', arm); };
    addEventListener('pointerdown', arm); addEventListener('keydown', arm);
  }
  function siren(on, t) {
    try {
      if (on && !snd.ctx && snd.armed) {
        const AC = globalThis.AudioContext || globalThis.webkitAudioContext; if (!AC) return;
        snd.ctx = new AC(); snd.osc = snd.ctx.createOscillator(); snd.gain = snd.ctx.createGain();
        snd.osc.type = 'triangle'; snd.gain.gain.value = 0; snd.osc.connect(snd.gain).connect(snd.ctx.destination); snd.osc.start();
      }
      if (!snd.ctx) return;
      const now = snd.ctx.currentTime;
      snd.osc.frequency.setTargetAtTime(Math.sin(t * Math.PI * 1.25) > 0 ? 880 : 660, now, 0.03);
      snd.gain.gain.setTargetAtTime(on ? 0.035 : 0, now, 0.08);
    } catch (e) { /* ignore */ }
  }

  function boyPos(tag, i, out) {
    // host/solo: live bodies via ACTORS (agent root = rendered pos); client: crowd[i].root
    const boys = (API.ACTORS && API.ACTORS.boys) || [];
    for (let k = 0; k < boys.length; k++) {
      const B = boys[k]; if (B && B.tag === tag) {
        if (B.body && (B.body.jailed || B.body.carried)) return false;
        const r = B.a && B.a.root; const p = r ? r.position : B.body && B.body.pos; if (!p) return false;
        out.x = p.x; out.y = r ? p.y : 0; out.z = p.z; return true;
      }
    }
    const a = i >= 0 && API.crowd ? API.crowd[i] : null; if (!a || !a.root) return false;
    if (a.body && (a.body.jailed || a.body.carried)) return false;
    out.x = a.root.position.x; out.y = a.root.position.y; out.z = a.root.position.z; return true;
  }
  const _p = { x: 0, y: 0, z: 0 };

  function render(dt, t) {
    buildUI();
    const over = !!(API.GAME && API.GAME.over);
    const me = API.localActor ? API.localActor() : null;
    // --- uncle: markers above suspicious boys
    let used = 0;
    if (me && me.role === 'uncle' && !over) {
      for (const tag in S.sus) {
        const v = S.sus[tag]; if (!(v > SHOW_AT)) continue;
        if (!boyPos(tag, S.idx[tag] != null ? S.idx[tag] : -1, _p)) continue;
        const m = marker(used); if (!m) break; used++;
        const k = (v - SHOW_AT) / (1 - SHOW_AT), pulse = 1 + Math.sin(t * (6 + k * 6)) * 0.08 * (0.5 + k);
        const sc = (0.26 + k * 0.22) * pulse;
        m.scale.set(sc, sc, sc); m.position.set(_p.x, _p.y + 1.6 + sc * 0.5, _p.z);
        if (m.material && m.material.color && COL_Y) m.material.color.copy(v > RED_AT ? COL_R : COL_Y);
        m.visible = true;
      }
    }
    for (let i = used; i < markers.length; i++) if (markers[i]) markers[i].visible = false;
    // --- boy: own meter
    if (ui.meter) {
      const mine = me && me.role === 'boy' && !over ? S.sus[me.tag] : undefined;
      if (mine === undefined) { if (ui.meter.style.display !== 'none') ui.meter.style.display = 'none'; }
      else {
        if (ui.meter.style.display !== 'block') ui.meter.style.display = 'block';
        const w = Math.round(mine * 100);
        if (w !== ui.lastW) {
          ui.lastW = w; ui.fill.style.width = w + '%';
          ui.fill.style.background = mine > RED_AT ? '#ff3b3b' : mine > SHOW_AT ? '#ffe21a' : '#6ee07a';
          ui.label.textContent = mine > SHOW_AT ? '👀 Suspicion — act casual!' : '👀 Suspicion';
        }
      }
    }
    // --- panic overlay (everyone)
    const pan = S.panic > 0 && !over;
    if (ui.vig) {
      if (pan) {
        ui.vig.style.display = 'block'; ui.vig.style.opacity = (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 9))).toFixed(2);
        const txt = `🚨 MUSEUM PANIC! (${Math.ceil(S.panic)}s)`;
        if (txt !== ui.lastBan) { ui.lastBan = txt; ui.ban.textContent = txt; }
        ui.ban.style.display = 'block';
      } else if (ui.vig.style.display !== 'none') { ui.vig.style.display = 'none'; ui.ban.style.display = 'none'; ui.lastBan = ''; }
    }
    siren(pan, t);
    // clients: count down locally between snapshots so the banner ticks smoothly
    if (!host() && S.panic > 0) S.panic = Math.max(0, S.panic - dt);
  }

  return {
    onStart() { reset(); },
    update(dt) {
      try {
        pathBudget = PATHS_PER_FRAME;
        const G = API.GAME || {};
        if ((G.innocents || 0) < S.lastInn) S.lastInn = G.innocents || 0;           // round reset
        if ((G.innocents || 0) > S.lastInn) { if (S.panic < PANIC_TIME - 0.5) startPanic(); else S.lastInn = G.innocents; }
        if (S.panic > 0) S.panic = Math.max(0, S.panic - dt);
        updateSuspicion(dt);
      } catch (e) { /* never throw */ }
    },
    render(dt, t) { try { render(dt, t); } catch (e) { /* never throw */ } },
    onJail(victim) { try { if (victim === null) startPanic(); } catch (e) { /* ignore */ } },
    crowdThink(a, dt) { try { return !!(a && a.body && panicThink(a, dt)); } catch (e) { return false; } },
    snapshot() {
      const s = {}, i = {};
      for (const tag in S.sus) { s[tag] = Math.round(S.sus[tag] * 100) / 100; i[tag] = S.idx[tag] != null ? S.idx[tag] : -1; }
      return { p: Math.ceil(S.panic), s, i };
    },
    apply(d) {
      try {
        if (!d) return;
        const p = +d.p || 0;
        if (p <= 0) S.panic = 0; else if (Math.abs(p - S.panic) > 1) S.panic = p;   // keep the local countdown smooth
        if (d.s) S.sus = Object.assign(Object.create(null), d.s);
        if (d.i) S.idx = Object.assign(Object.create(null), d.i);
      } catch (e) { /* ignore */ }
    },
    _state: S,   // debug
  };
}
