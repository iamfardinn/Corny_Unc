# Uncle Patrol — gameplay plugin contract

The game is `npc/index.html` (three.js r187, one ES-module script). Gameplay features are **plugins**:
`npc/js/<name>.js`, loaded with `import()` and started with `init(API)`. **Plugins never edit index.html.**
Loaded names (in order): `heist`, `suspicion`, `cellgames`. A plugin that throws on load is skipped.

```js
// npc/js/example.js
export function init(API) {
  // build meshes / DOM once here
  return {
    onStart() {},                      // EVERY machine: a round starts (solo: once after load; multiplayer: when the
                                       //   host presses START — API.SETTINGS and API.ACTORS are final now). Reset per-round state here.
    update(dt, t) {},                  // HOST or SOLO only, every frame, game running (not over). Simulation + rules.
    render(dt, t) {},                  // EVERY machine (host, solo, client), every frame. Visuals / local UI only.
    uncleAction(U, inp, dt, t) {},     // HOST/SOLO: uncle has free hands & isn't dazed. Return {text, prog?} to own the
                                       //   uncle's prompt this frame (you may act on inp), or null to pass.
    boyAction(B, inp, dt, t) {},       // HOST/SOLO: a real boy who is NOT carried (may be jailed — check B.body.jailed).
                                       //   Return {text, prog?} to own his prompt this frame, or null to pass.
                                       //   Called before the built-in pickpocket / unlock checks.
    onGrab(victimActor|null, body) {}, // HOST/SOLO: the uncle just grabbed `body` (victimActor null = innocent visitor)
    onJail(victimActor|null, body) {}, // HOST/SOLO: `body` was just locked in the cell
    onAction(actor, action) {},        // HOST/SOLO: a player sent API.sendAction(action) (JSON-able object)
    crowdThink(agent, dt) {},          // HOST/SOLO: return true to take over this AI visitor's brain this frame
    snapshot() {},                     // HOST: small JSON-able state for clients (~20×/s). Keep it tiny.
    apply(data) {},                    // CLIENT: receive snapshot() data; update local mirror state for render()
  };
}
```

## Multiplayer model (important)
- The **host** (or solo player) runs all rules (`update`, `*Action`, `on*`). **Clients** only run `render()` and
  `apply()`; they send inputs. Anything a client must *see* has to go through `snapshot()` → `apply()`.
- A client's own UI (mini-game overlay etc.) runs in `render()` on that client; results go to the host with
  `API.sendAction({...})` → host's `onAction(actor, action)`. In solo/host it is delivered immediately.
- Which player is this machine? `API.localActor()` → actor or null. `API.NET.mode` is `'solo' | 'host' | 'client'`.
  `API.NET.id` is this client id; `actor.cid` is `null` for the host's/solo player and the client id otherwise.

## API (read-only references to live game objects; mutate only as described)
- three.js: `THREE, scene, camera, renderer, RoundedBoxGeometry`.
- Materials/surfaces: `pbr({color, surf, metal, rough, ns, sss:{color,strength}, rim:{color,strength,power}})`,
  `SURF` (procedural maps: skin, plaster, nylon, leather, rubber, metal, marble, wood, rib, weave, hair, …),
  material sets `M` (Bobo), `MG` (gallery: plinth, gold, marble, bronze, frameWood, frameBlack, pot, yellow, grey…), `MB` (Dex).
  Helpers `sh(mesh)` (cast+receive shadows), `displace(geo, fn)`, `fbm, noise3, lerp, smooth, rand, wrapA, TAU`.
- Units: metres; +Y up; yaw 0 faces +Z (`yaw = atan2(dx, dz)`). Characters are drawn at `CHAR_SCALE` (0.85).
- Map: `ROOM {w:48, d:32, h:4.2}`, `RX=24, RZ=16`, wall thickness `WT`, Portrait Hall half-size `HX=9, HZ=6`.
  Colliders `COLL {boxes:[{x,z,hw,hd}], circles:[{x,z,r}]}`, add with `addBox(x,z,w,d)`, `addCircle(x,z,r)`
  (only during init). `NAV.clear(x,z)` walkable?, `NAV.path(ax,az,bx,bz)` → `[{x,z}]` waypoints (string-pulled).
- Areas: Portrait Hall x −9..9 z −6..6 · Long Gallery z −16..−6 · Sculpture Court x −24..−9 z −16..6 ·
  Security+Jail x −24..−9 z 6..16 · Grand Lobby x −9..9 z 6..16 (entrance doors at z≈16) ·
  Modern Wing x 9..24 z −16..6 · Gift Shop & Café x 9..24 z 6..16 (counter ≈(12,14.6), tables `API.cafe.tables`).
- `JAIL {x0,x1,z0,z1, doorX, open, setOpen(bool), inside(x,z), gate}`; `jailSpot()` → random {x,z} inside.
- `LOOT`: stealable sculptures `{ id, name, x, z, top, objs:[Object3D] }` (sausage, knot, flop, mug, spheres, ring).
  `objs` are real separate meshes — hide/show/replace them freely. `top` = plinth top height.
- `POIS` (places visitors go: `{kind:'art'|'sculpture'|'seat', x, z, face, taken}`), `SEATS`.
- People:
  - `player` = the uncle's physics body (Bobo). Body fields: `pos, vel (Vector3), yaw, onGround, walk, run,
    carrying (body|null), stun (s), sitting, jailed, carried, remote`.
  - `crowd[i]` = visitor agents `{ i, body, state, human (client id | null), root, W (walker), sitK, poi }`.
    `body.wish (Vector3, unit)` + `body.wishSpeed` steer AI visitors. Real boys are crowd agents with `human` set.
  - `ACTORS = { uncle: {role:'uncle', body: player, cid, local}, boys: [{role:'boy', body, a (agent), tag, cid, local, name}] }`.
    In SOLO the only boy is Dex (`tag 'dex'`, `body = dexBody`, no agent).
- Rules/state: `GAME { time (s left), over, key ('bobo'|'used'|<boy tag>), jailed, innocents, keySteals, jailbreaks, escapes }`,
  `SETTINGS { uncles, loot (1..5), minutes, fussy (0..1), randomRoles }`, `endGame('uncle'|'boys', why)`.
- Messages: `toast(text, kind?, toActor?)` ('good'|'bad'|'key'|'' — omit toActor for everyone; works across network),
  `showToast(text, kind)` (this machine only), `setPrompt(actor, text, prog)` (prefer returning from *Action hooks).
- Input: `inputOf(actor)` → `{E (held), Epress, drop, wriggle}` (already supplied to *Action hooks as `inp`).
  `keys` = Set of held `KeyboardEvent.code` on THIS machine (for local mini-game UIs only).
- Other: `grab(p), release(stun), jailIt(), setKey(tag), initFeet(W), releasePoi(agent), unsit(agent)`, `API.hudRoot` (append DOM here).

## Style
Same look as the game: procedural PBR (`pbr` + `SURF`), soft shadows, chunky rounded shapes, funny tone.
UI: dark translucent panels `rgba(20,14,30,0.8)`, warm gold `#ffcf7a`, purple `#c49aff`, neon yellow `#ffe21a`,
font `system-ui` bold, big touch-friendly buttons. Keep it light: a plugin should cost < 0.5 ms/frame.
