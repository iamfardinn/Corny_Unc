// THE SNACK HEIST — the thieves' real objective.
// Grab snacks at the café counter → build a snack fake at a target plinth (stacking mini-game) → the real piece is
// swapped and carried (85 % speed) → load it into the laundry cart by the Gift Shop loading door. Swap every target = boys win.
// Host/solo runs the rules; clients mirror snapshot() state for visuals and their own mini-game. See PLUGINS.md.

export function init(API) {
  const { THREE } = API;
  const LOOT = API.LOOT || [];
  const isClient = () => API.NET && API.NET.mode === 'client';

  // ---------------------------------------------------------------- tuning
  const SNACK_HOLD = 1.2, CART_HOLD = 1.0;          // seconds of holding E
  const LOOT_R = 1.5, SAUSAGE_BOX = 1.75;           // reach to a plinth (sausage: square around the velvet ropes)
  const MG_CANCEL_R = 2.6;                          // walking this far from the plinth cancels the mini-game
  const CARRY_SPEED = 0.85;
  const COUNTER = (API.cafe && API.cafe.counter) || { x: 12, z: 14.6 };
  const CART = { x: 23.3, z: 14.95, w: 0.75, d: 0.95 };   // laundry cart, east wall of the Gift Shop, just south of the shelves
  const DROP = { x: 22.2, z: 14.95 };                     // where the thief stands to load it

  // ---------------------------------------------------------------- state (host writes; clients overwrite from apply)
  let targets = [];                 // loot objects
  const LS = new Map();             // loot id → { state 0|1|2, q, by (tag|null) }
  const TS = new Map();             // boy tag → { snacks, carry (id|null), mg (id|null), prog, act }
  let escaped = 0, started = false, won = false, sweepT = 0;
  const lootById = new Map(); for (const L of LOOT) lootById.set(L.id, L);
  const tagState = (tag) => { let s = TS.get(tag); if (!s) { s = { snacks: false, carry: null, mg: null, prog: 0, act: null }; TS.set(tag, s); } return s; };
  const lootState = (id) => { let s = LS.get(id); if (!s) { s = { state: 0, q: 0, by: null }; LS.set(id, s); } return s; };
  const isTarget = (id) => { for (let i = 0; i < targets.length; i++) if (targets[i].id === id) return true; return false; };

  function areaName(x, z) {
    if (x < -9) return z < 6 ? 'the Sculpture Court' : 'the Security office';
    if (x > 9) return z < 6 ? 'the Modern Wing' : 'the Gift Shop';
    if (z < -6) return 'the Long Gallery';
    return z < 6 ? 'the Portrait Hall' : 'the Grand Lobby';
  }
  function nearLoot(L, x, z) {
    if (L.id === 'sausage') return Math.max(Math.abs(x - L.x), Math.abs(z - L.z)) <= SAUSAGE_BOX;
    return Math.hypot(x - L.x, z - L.z) <= LOOT_R;
  }
  function nearCounter(x, z) {
    const dx = Math.max(0, Math.abs(x - COUNTER.x) - 1.6), dz = Math.max(0, Math.abs(z - COUNTER.z) - 0.4);
    return dx * dx + dz * dz < 0.95 * 0.95;
  }
  const nearCart = (x, z) => Math.hypot(x - DROP.x, z - DROP.z) < 1.3 || Math.hypot(x - CART.x, z - CART.z) < 1.5;

  // ---------------------------------------------------------------- materials (guarded: pbr may be missing in tests)
  function mat(color, surf, extra) {
    try { if (API.pbr) return API.pbr(Object.assign({ color, surf: surf || undefined, rough: 0.7, ns: 0.5 }, extra || {})); } catch (e) { /* fall through */ }
    return new THREE.MeshStandardMaterial({ color, roughness: 0.7 });
  }
  const S = API.SURF || {};
  const shd = (m) => { try { return API.sh ? API.sh(m) : m; } catch (e) { return m; } };
  let MAT = null;
  function mats() {
    if (MAT) return MAT;
    MAT = {
      bun: mat(0xd99a52, S.plaster, { rough: 0.8, sss: { color: 0xffc080, strength: 0.25 }, rim: { color: 0xffe0b0, strength: 0.25, power: 3 } }),
      bunTop: mat(0xb8702e, S.leather, { rough: 0.45, rim: { color: 0xffd090, strength: 0.3, power: 3 } }),
      sausage: mat(0xa8452a, S.skin || S.leather, { rough: 0.35, sss: { color: 0xff5030, strength: 0.35 } }),
      mustard: mat(0xffd21a, S.rubber || S.leather, { rough: 0.3, rim: { color: 0xfff0a0, strength: 0.3, power: 2.5 } }),
      lettuce: mat(0x6cc23a, S.leather, { rough: 0.5, sss: { color: 0x9aff60, strength: 0.3 } }),
      sprinkle: [0xff4f9a, 0x4fc3ff, 0xffe21a, 0x8cff5a, 0xc49aff].map(c => mat(c, S.rubber || S.leather, { rough: 0.35 })),
      metal: mat(0xb8bcc4, S.metal, { metal: 1, rough: 0.35 }),
      cloth: mat(0x5a7fb0, S.weave || S.nylon, { rough: 0.9, ns: 0.8 }),
      laundry: [0xf4f1ec, 0xff9a9a, 0x9ad0ff, 0xfff0a0].map(c => mat(c, S.weave || S.nylon, { rough: 0.95, ns: 0.9 })),
      rubber: mat(0x1d1d22, S.rubber, { rough: 0.6 }),
      door: mat(0x4a5560, S.metal, { metal: 0.4, rough: 0.5 }),
      stripe: mat(0xffcc14, S.leather, { rough: 0.45 }),
    };
    return MAT;
  }

  // ---------------------------------------------------------------- the snack fakes (one per loot, hidden until swapped)
  const FAKES = new Map();          // id → Group
  function buildFake(L) {
    const M = mats(), g = new THREE.Group(), unit = new THREE.Group(); g.add(unit);
    // a hot-dog "sculpture" ~1 m long along X, centred, bottom at y = 0
    const bunGeo = new THREE.CapsuleGeometry(0.13, 0.62, 6, 16);
    for (const s of [-1, 1]) { const b = shd(new THREE.Mesh(bunGeo, M.bun)); b.rotation.z = Math.PI / 2; b.position.set(0, 0.13, s * 0.1); unit.add(b); }
    const saus = shd(new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.78, 6, 16), M.sausage)); saus.rotation.z = Math.PI / 2; saus.position.set(0, 0.22, 0); unit.add(saus);
    const pts = []; for (let k = 0; k <= 24; k++) { const t = k / 24; pts.push(new THREE.Vector3(-0.38 + t * 0.76, 0.31, Math.sin(t * Math.PI * 6) * 0.05)); }
    unit.add(shd(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 48, 0.018, 6, false), M.mustard)));
    const leaf = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.03, 6, 20, Math.PI), M.lettuce); leaf.position.set(-0.3, 0.2, 0); leaf.rotation.set(0, Math.PI / 2, 0); unit.add(leaf);
    const spGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.05, 5);
    for (let i = 0; i < 14; i++) {
      const sp = new THREE.Mesh(spGeo, M.sprinkle[i % M.sprinkle.length]);
      sp.position.set(-0.34 + (i / 13) * 0.68, 0.335 + ((i * 7) % 3) * 0.008, (((i * 37) % 11) / 11 - 0.5) * 0.12);
      sp.rotation.set(1.2 + i, i * 0.7, 0.9 * i); unit.add(sp);
    }
    // a tiny cocktail-stick flag, so it is obviously a work of genius
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.22, 5), M.bun); stick.position.set(0.25, 0.4, 0); unit.add(stick);
    const flag = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.055, 0.004), M.sprinkle[0]); flag.position.set(0.295, 0.48, 0); unit.add(flag);
    // fit to the real piece's size
    let w = 0.6, h = 0.6, cx = L.x, cz = L.z, top = L.top || 0.9;
    try {
      const box = new THREE.Box3(), tmp = new THREE.Box3();
      for (const o of L.objs || []) { o.updateWorldMatrix?.(true, true); tmp.setFromObject(o); box.union(tmp); }
      if (!box.isEmpty()) { const sz = box.getSize(new THREE.Vector3()); w = Math.max(sz.x, sz.z); h = sz.y; cx = (box.min.x + box.max.x) / 2; cz = (box.min.z + box.max.z) / 2; }
    } catch (e) { /* keep defaults */ }
    const upright = h > w * 1.25;
    const len = Math.max(0.35, Math.min(1.1, upright ? h : w));
    unit.scale.setScalar(len);
    if (upright) { unit.rotation.z = Math.PI / 2; unit.position.set(0.22 * len, len / 2, 0); }   // stood on its end, like a proud statue
    else unit.position.set(0, 0, 0);
    g.position.set(cx, top, cz); g.rotation.y = 0.4;
    g.visible = false;
    API.scene.add(g);
    return g;
  }

  // ---------------------------------------------------------------- sparkles (only thieves see them)
  const SPARK = new Map();          // id → Group with 4 glints
  let sparkMat = null, sparkGeo = null;
  function buildSpark(L) {
    if (!sparkMat) {
      sparkMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe9a0).multiplyScalar(2.2), transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending });
      sparkGeo = new THREE.OctahedronGeometry(0.035, 0);
    }
    const g = new THREE.Group(); g.position.set(L.x, (L.top || 0.9) + 0.35, L.z);
    for (let i = 0; i < 4; i++) { const m = new THREE.Mesh(sparkGeo, sparkMat); const a = i / 4 * Math.PI * 2; m.position.set(Math.cos(a) * 0.42, (i % 2) * 0.25, Math.sin(a) * 0.42); g.add(m); }
    g.visible = false; API.scene.add(g); return g;
  }

  // ---------------------------------------------------------------- laundry cart + loading door (built once, collider at init)
  function buildCart() {
    const M = mats(), g = new THREE.Group(); g.position.set(CART.x, 0, CART.z); g.rotation.y = 0;
    const RB = API.RoundedBoxGeometry;
    const box = (w, h, d, m, x, y, z) => { const geo = RB ? new RB(w, h, d, 2, Math.min(w, h, d) * 0.3) : new THREE.BoxGeometry(w, h, d); const o = shd(new THREE.Mesh(geo, m)); o.position.set(x, y, z); g.add(o); return o; };
    const W = CART.w, D = CART.d, H = 0.78, y0 = 0.14;
    box(W, 0.04, D, M.cloth, 0, y0 + 0.02, 0);                              // floor
    box(0.03, H - y0, D, M.cloth, -W / 2, (H + y0) / 2, 0); box(0.03, H - y0, D, M.cloth, W / 2, (H + y0) / 2, 0);
    box(W, H - y0, 0.03, M.cloth, 0, (H + y0) / 2, -D / 2); box(W, H - y0, 0.03, M.cloth, 0, (H + y0) / 2, D / 2);
    const rail = new THREE.CylinderGeometry(0.014, 0.014, 1, 8);
    for (const [x, z, len, rz, rx] of [[-W / 2, 0, D, 0, Math.PI / 2], [W / 2, 0, D, 0, Math.PI / 2], [0, -D / 2, W, Math.PI / 2, 0], [0, D / 2, W, Math.PI / 2, 0]]) {
      const r = new THREE.Mesh(rail, M.metal); r.scale.y = len; r.rotation.set(rx, 0, rz); r.position.set(x, H + 0.01, z); g.add(r);
    }
    const wheel = new THREE.CylinderGeometry(0.06, 0.06, 0.04, 14);
    for (const [x, z] of [[-W / 2 + 0.07, -D / 2 + 0.07], [W / 2 - 0.07, -D / 2 + 0.07], [-W / 2 + 0.07, D / 2 - 0.07], [W / 2 - 0.07, D / 2 - 0.07]]) {
      const wh = shd(new THREE.Mesh(wheel, M.rubber)); wh.rotation.z = Math.PI / 2; wh.position.set(x, 0.06, z); g.add(wh);
    }
    const lump = new THREE.SphereGeometry(0.2, 14, 10);
    [[-0.15, 0.62, -0.2], [0.12, 0.66, 0.1], [-0.05, 0.7, 0.28], [0.15, 0.6, -0.28]].forEach(([x, y, z], i) => { const l = shd(new THREE.Mesh(lump, M.laundry[i % M.laundry.length])); l.position.set(x, y, z); l.scale.set(1, 0.55, 1.1); g.add(l); });
    API.scene.add(g);
    // the loading door on the east wall behind the cart
    const E = (API.RX || 24) - (API.WT || 0.3) / 2 - 0.02;
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.05, 2.4, 1.5), M.door); door.position.set(E - 0.02, 1.2, CART.z); door.receiveShadow = true; API.scene.add(door);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 1.2), M.metal); bar.position.set(E - 0.07, 1.05, CART.z); API.scene.add(bar);
    for (let i = 0; i < 4; i++) { const s = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.12, 0.3), M.stripe); s.position.set(E - 0.025, 0.12, CART.z - 0.55 + i * 0.37); API.scene.add(s); }
  }

  // ---------------------------------------------------------------- HUD chip + mini-game DOM
  const doc = typeof document !== 'undefined' ? document : null;
  const root = API.hudRoot || (doc && doc.body);
  let chip = null, chipTxt = '';
  const css = (el, s) => { if (el && el.style) el.style.cssText = s; return el; };
  const PANEL = 'rgba(20,14,30,0.8)', GOLD = '#ffcf7a', PURPLE = '#c49aff', NEON = '#ffe21a';
  if (doc && root) {
    try {
      chip = css(doc.createElement('div'), `position:fixed;left:50%;top:126px;transform:translateX(-50%);white-space:nowrap;z-index:6;padding:7px 14px;border-radius:999px;background:${PANEL};color:#fff4e6;font:800 14px system-ui,sans-serif;border:1px solid rgba(255,207,122,0.4);pointer-events:none;display:none`);
      root.appendChild(chip);
    } catch (e) { chip = null; }
  }

  // "SNACK STACKER": 5 layers slide across the plinth; drop each one dead centre (E / F / Enter / tap). Wobble = bad fake.
  const LAYERS = [
    { name: 'Bottom bun', color: '#d99a52', h: 18, w: 150, period: 1.5 },
    { name: 'Lettuce', color: '#6cc23a', h: 10, w: 160, period: 1.35 },
    { name: 'Sausage', color: '#a8452a', h: 16, w: 170, period: 1.2 },
    { name: 'Mustard swirl', color: NEON, h: 8, w: 140, period: 1.1 },
    { name: 'Top bun + sprinkles', color: '#b8702e', h: 22, w: 150, period: 1.0 },
  ];
  const TRACK = 130;                // px: half travel of the moving layer
  const MG = { open: false, loot: null, phase: 'off', t: 0, i: 0, x: 0, ph: 0, scores: [], q: 0, el: null, mover: null, stack: null, label: null, msg: null, sentAt: -99, sentFor: null, press: false };
  function mgBuild() {
    if (MG.el || !doc || !root) return;
    const el = css(doc.createElement('div'), `position:fixed;left:50%;bottom:190px;transform:translateX(-50%);z-index:8;width:340px;max-width:92vw;padding:14px 14px 12px;border-radius:16px;background:${PANEL};border:1px solid rgba(196,154,255,0.5);color:#fff4e6;font:800 14px system-ui,sans-serif;text-align:center;display:none;user-select:none;touch-action:manipulation`);
    const title = css(doc.createElement('div'), `color:${GOLD};font-size:16px;letter-spacing:0.06em`); title.textContent = '🥪 SNACK STACKER — build the fake!';
    const label = css(doc.createElement('div'), `color:${PURPLE};margin-top:4px;min-height:18px`);
    const stage = css(doc.createElement('div'), 'position:relative;height:120px;margin:8px auto 6px;width:320px;max-width:100%;overflow:hidden;border-radius:10px;background:rgba(255,255,255,0.05)');
    const guide = css(doc.createElement('div'), `position:absolute;left:50%;top:0;bottom:0;width:2px;margin-left:-1px;background:${NEON};opacity:0.5`);
    const plinth = css(doc.createElement('div'), 'position:absolute;left:50%;bottom:0;width:180px;margin-left:-90px;height:10px;background:#f4f1ec;border-radius:3px 3px 0 0');
    const stack = css(doc.createElement('div'), 'position:absolute;left:0;right:0;bottom:10px;height:0');
    const mover = css(doc.createElement('div'), 'position:absolute;left:50%;top:8px;height:16px;width:150px;margin-left:-75px;border-radius:9px;box-shadow:0 2px 0 rgba(0,0,0,0.35)');
    stage.appendChild(guide); stage.appendChild(plinth); stage.appendChild(stack); stage.appendChild(mover);
    const msg = css(doc.createElement('div'), 'min-height:18px;color:#fff4e6');
    const btn = css(doc.createElement('button'), `margin-top:8px;width:100%;padding:14px;border:0;border-radius:999px;background:${NEON};color:#1d1a26;font:900 18px system-ui,sans-serif;cursor:pointer;touch-action:manipulation`);
    btn.textContent = 'DROP! [E / F / tap]';
    const hint = css(doc.createElement('div'), 'margin-top:6px;font-size:11px;opacity:0.65'); hint.textContent = 'Walk away or press Esc to cancel';
    const press = (e) => { try { e.preventDefault(); e.stopPropagation(); } catch (_) { /* */ } MG.press = true; };
    btn.addEventListener?.('pointerdown', press); stage.addEventListener?.('pointerdown', press);
    for (const c of [title, label, stage, msg, btn, hint]) el.appendChild(c);
    root.appendChild(el);
    Object.assign(MG, { el, mover, stack, label, msg });
  }
  if (typeof addEventListener === 'function') addEventListener('keydown', (e) => {
    if (!MG.open || e.repeat) return;
    if (e.code === 'KeyF' || e.code === 'Enter' || e.code === 'KeyE') MG.press = true;
    else if (e.code === 'Escape') MG.cancel = true;
  });
  function mgOpen(lootId) {
    mgBuild(); if (!MG.el) return;
    Object.assign(MG, { open: true, loot: lootId, phase: 'intro', t: 0, i: 0, x: 0, ph: Math.random() * 6, scores: [], q: 0, press: false, cancel: false });
    MG.stack.innerHTML = ''; MG.el.style.display = 'block';
    MG.label.textContent = 'Get ready…'; MG.msg.textContent = 'Line every layer up with the yellow line';
    mgStyleMover();
  }
  function mgClose() { MG.open = false; MG.phase = 'off'; if (MG.el) MG.el.style.display = 'none'; }
  function mgStyleMover() {
    const L = LAYERS[Math.min(MG.i, LAYERS.length - 1)], s = MG.mover.style;
    s.background = L.color; s.height = L.h + 'px'; s.width = L.w + 'px'; s.marginLeft = (-L.w / 2) + 'px'; s.display = MG.i < LAYERS.length ? 'block' : 'none';
  }
  function mgDrop() {
    const L = LAYERS[MG.i], err = Math.abs(MG.x), score = Math.max(0, Math.min(1, 1 - err / 0.55));
    MG.scores.push(score);
    const piece = css(doc.createElement('div'), `position:absolute;left:50%;height:${L.h}px;width:${L.w}px;margin-left:${-L.w / 2}px;border-radius:9px;background:${L.color};box-shadow:0 2px 0 rgba(0,0,0,0.3)`);
    let y = 0; for (let k = 0; k < MG.i; k++) y += LAYERS[k].h - 2;
    piece.style.bottom = y + 'px'; piece.style.transform = `translateX(${Math.round(MG.x * TRACK)}px) rotate(${(MG.x * 10).toFixed(1)}deg)`;
    MG.stack.appendChild(piece);
    MG.msg.textContent = score > 0.85 ? 'PERFECT!' : score > 0.6 ? 'Nice!' : score > 0.3 ? 'Wobbly…' : 'SPLAT. Very modern.';
    MG.i++; MG.t = 0; MG.ph = Math.random() * 6;
    if (MG.i >= LAYERS.length) {
      let s = 0; for (const v of MG.scores) s += v; MG.q = s / MG.scores.length;
      MG.phase = 'done'; MG.label.textContent = `Fake quality ${Math.round(MG.q * 100)}%`;
      const fussy = API.SETTINGS && typeof API.SETTINGS.fussy === 'number' ? API.SETTINGS.fussy : 0.6;
      MG.msg.textContent = MG.q >= fussy ? 'Looks legit. Nobody will ever know.' : 'Hmm… the plinth sensor might notice!';
    } else MG.label.textContent = `Layer ${MG.i + 1}/${LAYERS.length}: ${LAYERS[MG.i].name}`;
    mgStyleMover();
  }
  function mgTick(dt, t) {
    MG.t += dt;
    const press = MG.press; MG.press = false;
    if (MG.phase === 'intro') { if (MG.t > 0.7) { MG.phase = 'play'; MG.t = 0; MG.label.textContent = `Layer 1/${LAYERS.length}: ${LAYERS[0].name}`; } return; }
    if (MG.phase === 'play') {
      const L = LAYERS[MG.i];
      MG.ph += dt * Math.PI * 2 / L.period; MG.x = Math.sin(MG.ph);
      MG.mover.style.transform = `translateX(${Math.round(MG.x * TRACK)}px)`;
      if ((press && MG.t > 0.12) || MG.t > 2.4) mgDrop();       // auto-drops if you dither
      return;
    }
    if (MG.phase === 'done' && MG.t > 0.9) {
      MG.sentAt = t; MG.sentFor = MG.loot;
      API.sendAction({ t: 'heist:swap', loot: MG.loot, q: Math.round(MG.q * 100) / 100 });
      mgClose();
    }
  }

  // ---------------------------------------------------------------- round lifecycle
  function resetVisuals() {
    for (const L of LOOT) { for (const o of L.objs || []) if (o) o.visible = true; const f = FAKES.get(L.id); if (f) f.visible = false; }
  }
  function onStart() {
    try {
      started = true; won = false; escaped = 0; LS.clear(); TS.clear(); targets = [];
      resetVisuals(); restoreAllSpeeds(); mgClose(); MG.sentFor = null;
      if (!isClient()) {
        const n = Math.max(1, Math.min(5, Math.round((API.SETTINGS && API.SETTINGS.loot) || 3), LOOT.length));
        const pool = LOOT.filter(L => L.id !== 'sausage');
        for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp; }
        const saus = lootById.get('sausage');
        if (saus) targets.push(saus);
        while (targets.length < n && pool.length) targets.push(pool.pop());
        for (const L of targets) lootState(L.id);
      }
    } catch (e) { console.warn('heist onStart', e); }
  }

  function restoreLoot(id) {
    const s = LS.get(id); if (!s) return;
    if (s.by) { const ts = TS.get(s.by); if (ts && ts.carry === id) ts.carry = null; }
    s.state = 0; s.by = null; s.q = 0;
  }
  function swap(actor, id, q) {
    const s = lootState(id), ts = tagState(actor.tag);
    s.state = 1; s.by = actor.tag; s.q = q; ts.carry = id; ts.snacks = false; ts.mg = null;
    const L = lootById.get(id);
    const fussy = API.SETTINGS && typeof API.SETTINGS.fussy === 'number' ? API.SETTINGS.fussy : 0.6;
    if (q < fussy && L && API.GAME) API.GAME.alarm = { x: L.x, z: L.z, at: API.GAME.time };
    if (q < fussy && L) API.toast(`A plinth alarm beeped in ${areaName(L.x, L.z)}!`, 'bad');
    API.toast(`Swapped! You're carrying ${L ? L.name : 'the loot'} — get it to the laundry cart (Gift Shop, east wall).`, 'good', actor);
  }
  function deliver(actor, st) {
    const id = st.carry, s = LS.get(id); st.carry = null;
    if (!s) return;
    s.state = 2; s.by = null; escaped++;
    API.toast(`A masterpiece just left the building! (${escaped}/${targets.length})`, 'good');
    checkWin();
  }
  function checkWin() {
    if (won || !targets.length || escaped < targets.length) return;
    won = true; API.endGame('boys', 'The thieves swapped every masterpiece for a snack!');
  }

  // ---------------------------------------------------------------- carry speed (every machine: host for authority, client for prediction)
  const slowed = new Set();         // bodies currently slowed
  function setSlow(body, on) {
    if (!body) return;
    if (on && !body._heistBase) { body._heistBase = { walk: body.walk, run: body.run }; body.walk *= CARRY_SPEED; body.run *= CARRY_SPEED; slowed.add(body); }
    else if (!on && body._heistBase) { body.walk = body._heistBase.walk; body.run = body._heistBase.run; body._heistBase = null; slowed.delete(body); }
  }
  function restoreAllSpeeds() { for (const b of Array.from(slowed)) setSlow(b, false); }

  // ---------------------------------------------------------------- init-time world building
  try { for (const L of LOOT) { FAKES.set(L.id, buildFake(L)); SPARK.set(L.id, buildSpark(L)); } } catch (e) { console.warn('heist fakes', e); }
  try { buildCart(); } catch (e) { console.warn('heist cart', e); }
  try { if (API.addBox) API.addBox(CART.x, CART.z, CART.w, CART.d); } catch (e) { /* */ }
  try { // make sure the drop-off spot is walkable (NAV was rasterised before plugins load; physics uses COLL live)
    if (API.NAV && API.NAV.clear && !API.NAV.clear(DROP.x, DROP.z)) {
      for (const [x, z] of [[22.0, 14.9], [22.3, 14.6], [21.8, 15.0], [22.4, 15.2]]) if (API.NAV.clear(x, z)) { DROP.x = x; DROP.z = z; break; }
    }
  } catch (e) { /* */ }

  // ---------------------------------------------------------------- hooks
  const R = (text, prog) => ({ text, prog: prog == null ? null : prog });
  function hold(st, inp, key, dur, dt) {
    st.prog = inp.E && st.act === key ? st.prog + dt / dur : (inp.E ? dt / dur : 0);
    st.act = inp.E ? key : null; return st.prog;
  }

  return {
    onStart,

    update(dt, t) {
      try {
        if (!started) onStart();
        sweepT -= dt;
        if (sweepT <= 0) {           // once a second: drop loot held by players who left
          sweepT = 1;
          for (const [id, s] of LS) if (s.state === 1 && s.by && !(API.ACTORS.boys || []).some(b => b.tag === s.by)) restoreLoot(id);
        }
        checkWin();
      } catch (e) { /* never throw */ }
    },

    boyAction(B, inp, dt, t) {
      try {
        if (!B || !B.body || !B.tag || !started) return null;
        const b = B.body; if (b.jailed || b.carried) return null;
        const st = tagState(B.tag), x = b.pos.x, z = b.pos.z;
        if (st.carry) {
          if (nearCart(x, z)) {
            const p = hold(st, inp, 'cart', CART_HOLD, dt);
            if (p >= 1) { st.prog = 0; st.act = null; deliver(B, st); return R('Loaded! Into the laundry it goes…', 1); }
            return R('Hold [E] to load the cart', p);
          }
          if (API.GAME && API.GAME.key === B.tag) return null;     // let him use the key to unlock the cell
          st.prog = 0; st.act = null;
          return R('Get the loot to the laundry cart (Gift Shop, east wall)');
        }
        if (st.mg) {
          const L = lootById.get(st.mg), s = LS.get(st.mg);
          if (!L || !s || s.state !== 0 || Math.hypot(x - L.x, z - L.z) > MG_CANCEL_R || !st.snacks) { st.mg = null; return null; }
          return R('Assembling the fake… (walk away to cancel)');
        }
        if (st.snacks) {
          for (const L of targets) {
            const s = LS.get(L.id); if (!s || s.state !== 0 || !nearLoot(L, x, z)) continue;
            if (inp.Epress) { st.mg = L.id; return R('Assembling the fake… (walk away to cancel)'); }
            return R(`Press [E] to assemble the fake ${L.name}`);
          }
          st.prog = 0; st.act = null;
          return null;
        }
        if (nearCounter(x, z)) {
          const p = hold(st, inp, 'snack', SNACK_HOLD, dt);
          if (p >= 1) { st.prog = 0; st.act = null; st.snacks = true; API.toast('Snacks acquired! Build a fake at a sparkling masterpiece.', 'good', B); return R('Got the snacks!', 1); }
          return R('Hold [E] to grab snacks', p);
        }
        if (st.act) { st.prog = 0; st.act = null; }
        return null;
      } catch (e) { return null; }
    },

    onAction(actor, a) {
      try {
        if (!a || typeof a.t !== 'string' || !actor || actor.role !== 'boy' || !actor.tag) return;
        const st = tagState(actor.tag);
        if (a.t === 'heist:cancel') { st.mg = null; return; }
        if (a.t !== 'heist:swap') return;
        const b = actor.body, L = lootById.get(a.loot), s = LS.get(a.loot);
        st.mg = null;
        if (!b || !L || !s || !isTarget(L.id) || s.state !== 0 || b.carried || b.jailed || !st.snacks || st.carry) return;
        if (Math.hypot(b.pos.x - L.x, b.pos.z - L.z) > MG_CANCEL_R) return;
        let q = Number(a.q); if (!isFinite(q)) q = 0; q = Math.max(0, Math.min(1, q));
        swap(actor, L.id, q);
      } catch (e) { /* */ }
    },

    onGrab(victim, body) {
      try {
        if (!victim || !victim.tag) return;
        const st = TS.get(victim.tag); if (!st) return;
        st.mg = null; st.prog = 0; st.act = null;
        if (st.carry) {
          const L = lootById.get(st.carry); restoreLoot(st.carry);
          API.toast(`The uncle shook the loot loose! ${L ? L.name : 'The piece'} is back on its plinth.`, 'bad');
        }
      } catch (e) { /* */ }
    },

    onJail(victim, body) {
      try { if (victim && victim.tag) { const st = TS.get(victim.tag); if (st) { st.snacks = false; st.mg = null; } } } catch (e) { /* */ }
    },

    snapshot() {
      try {
        const b = {};
        for (const [tag, st] of TS) if (st.snacks || st.carry || st.mg) b[tag] = [st.snacks ? 1 : 0, st.carry || 0, st.mg || 0];
        return { g: targets.map(L => L.id), s: targets.map(L => (LS.get(L.id) || {}).state || 0), q: targets.map(L => (LS.get(L.id) || {}).q || 0), by: targets.map(L => (LS.get(L.id) || {}).by || 0), e: escaped, b };
      } catch (e) { return null; }
    },

    apply(d) {
      try {
        if (!d || !Array.isArray(d.g)) return;
        started = true;
        targets = []; LS.clear();
        d.g.forEach((id, i) => { const L = lootById.get(id); if (!L) return; targets.push(L); LS.set(id, { state: d.s[i] | 0, q: +d.q[i] || 0, by: d.by && d.by[i] ? d.by[i] : null }); });
        escaped = d.e | 0;
        TS.clear();
        for (const tag in (d.b || {})) { const v = d.b[tag]; TS.set(tag, { snacks: !!v[0], carry: v[1] || null, mg: v[2] || null, prog: 0, act: null }); }
      } catch (e) { /* */ }
    },

    render(dt, t) {
      try {
        const me = API.localActor ? API.localActor() : null;
        const thief = !!(me && me.role === 'boy');
        // real pieces vs fakes, sparkles on untouched targets (thieves only)
        for (let i = 0; i < LOOT.length; i++) {
          const L = LOOT[i], s = LS.get(L.id), state = s ? s.state : 0, f = FAKES.get(L.id), sp = SPARK.get(L.id);
          const realOn = state === 0;
          if (L.objs && L.objs[0] && L.objs[0].visible !== realOn) for (const o of L.objs) o.visible = realOn;
          if (f && f.visible !== !realOn) f.visible = !realOn;
          if (sp) {
            const on = thief && started && !!s && state === 0 && isTarget(L.id);
            if (sp.visible !== on) sp.visible = on;
            if (on) { sp.rotation.y = t * 0.8 + i; const k = 0.6 + 0.4 * Math.abs(Math.sin(t * 3 + i)); sp.scale.setScalar(k); sp.position.y = (L.top || 0.9) + 0.35 + Math.sin(t * 1.7 + i) * 0.05; }
          }
        }
        // carry slow-down
        const boys = (API.ACTORS && API.ACTORS.boys) || [];
        for (let i = 0; i < boys.length; i++) { const B = boys[i], st = TS.get(B.tag); setSlow(B.body, !!(st && st.carry)); }
        // HUD chip
        if (chip) {
          let txt = '';
          if (started && targets.length) {
            txt = `🥪 Loot ${escaped}/${targets.length}`;
            if (thief) { const st = TS.get(me.tag); if (st && st.carry) txt += ' · carrying!'; else if (st && st.snacks) txt += ' · snacks ready'; }
          }
          if (txt !== chipTxt) { chipTxt = txt; chip.textContent = txt; chip.style.display = txt ? 'block' : 'none'; }
        }
        // local mini-game
        const st = thief ? TS.get(me.tag) : null;
        if (MG.open) {
          const L = lootById.get(MG.loot), b = me && me.body;
          const far = !b || !L || Math.hypot(b.pos.x - L.x, b.pos.z - L.z) > MG_CANCEL_R;
          if (!thief || far || MG.cancel || b.carried || b.jailed || (API.GAME && API.GAME.over) || (MG.phase !== 'done' && st && st.mg !== MG.loot && t - MG.openAt > 0.6)) {
            if (thief && st && st.mg) API.sendAction({ t: 'heist:cancel' });
            mgClose(); MG.sentFor = MG.loot; MG.sentAt = t;     // do not reopen from a stale snapshot
          } else mgTick(dt, t);
        } else if (st && st.mg && !(MG.sentFor === st.mg && t - MG.sentAt < 1.0)) { mgOpen(st.mg); MG.openAt = t; }
      } catch (e) { /* never throw */ }
    },
  };
}
