# Corny_Unc

A browser party game of cops and thieves in a museum. Up to 4 big-bellied **uncles** hunt for the real
**thieves**, who look exactly like the AI visitors in the crowd. Uncles grab suspects, carry them on their
bellies and lock them in the jail cell. Thieves blend in, pickpocket the jail key, break their friends out
and swap masterpieces for snack-built fakes.

Built with three.js (loaded from a CDN). No build step, no npm install.

## Play

**Solo** (you can switch between Uncle Bobo and Dex with **C**; whoever you don't control is AI):

```
python -m http.server 8123
```

Then open http://localhost:8123/ (add `?uncles=4` for more AI uncles).

**Multiplayer on the same Wi-Fi** (needs Node.js):

```
node server.mjs
```

Open the printed link on every device. The first player to join is the host. Pick roles and settings in the
lobby, then press START. Empty uncle slots are filled by AI.

**Over the internet:** run `play-online.ps1` (needs `cloudflared`) and share the https link it prints.

## Controls

| Key | Action |
|---|---|
| WASD / arrows | walk (Shift to run) |
| Mouse (click to lock) | look around |
| E | grab / jail / pickpocket / unlock / interact (hold for some actions) |
| Q | drop |
| Space / E | wriggle free when carried |
| C | switch character (solo) |

Phones and tablets get an on-screen joystick and buttons.

## Files

- `index.html`: the whole game (models, museum, physics, crowd, rules, networking)
- `server.mjs`: tiny WebSocket relay and static file server for multiplayer
- `js/`: gameplay plugins (snack heist, suspicion and panic, cell escape games), see `PLUGINS.md`
- `play-online.ps1`: opens a public tunnel for internet play
- `backyard.html`: the original Uncle Bobo character showcase
