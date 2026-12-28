// Uncle Patrol — LAN game server. No dependencies: `node server.mjs` (needs Node 18+).
// Serves the game files from this folder and relays multiplayer messages over a WebSocket at /ws.
// The first browser to connect is the HOST: it runs the whole simulation and streams snapshots;
// everyone else sends inputs to the host through this relay.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8124;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  let url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/') url = '/index.html';
  const file = path.normalize(path.join(ROOT, url));
  if (!file.startsWith(ROOT) || path.basename(file).startsWith('.') || file.endsWith('.mjs')) { res.writeHead(404); return res.end('not found'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

// ---------------------------------------------------------------- minimal WebSocket (RFC 6455, text frames)
const clients = new Map();          // id -> { sock, name, role, buf }
let nextId = 1, hostId = null;
function send(sock, text) {
  const payload = Buffer.from(text), n = payload.length;
  const head = n < 126 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x81, 126, n >> 8, n & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); return h; })();
  try { sock.write(Buffer.concat([head, payload])); } catch { /* socket gone */ }
}
const sendTo = (id, obj) => { const c = clients.get(id); if (c) send(c.sock, JSON.stringify(obj)); };
const broadcast = (obj, except = null) => { const s = JSON.stringify(obj); for (const [id, c] of clients) if (id !== except) send(c.sock, s); };
const playerList = () => [...clients.entries()].map(([id, c]) => ({ id, name: c.name, role: c.role, host: id === hostId }));
function parseFrames(c) {
  for (;;) {
    const b = c.buf; if (b.length < 2) return;
    const op = b[0] & 15, masked = b[1] & 128; let len = b[1] & 127, off = 2;
    if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
    const mask = masked ? b.subarray(off, off + 4) : null; if (masked) off += 4;
    if (b.length < off + len) return;
    const data = Buffer.from(b.subarray(off, off + len)); c.buf = b.subarray(off + len);
    if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
    if (op === 8) { c.sock.end(); return; }
    if (op === 9) { c.sock.write(Buffer.concat([Buffer.from([0x8a, data.length]), data])); continue; }
    if (op === 1) onMessage(c, data.toString('utf8'));
  }
}
function onMessage(c, text) {
  let m; try { m = JSON.parse(text); } catch { return; }
  if (m.t === 'ping') { sendTo(c.id, { t: 'pong', ts: m.ts }); return; }
  if (m.t === 'set') { c.name = String(m.name || 'Player').slice(0, 16); c.role = m.role === 'uncle' ? 'uncle' : 'boy'; broadcast({ t: 'players', list: playerList() }); return; }
  if (c.id === hostId) {
    if (m.t === 'start' || m.t === 'lobby') broadcast(m, hostId);        // host → everyone
    else if (m.t === 's') broadcast(m, hostId);                           // snapshots
    return;
  }
  if (m.t === 'in') { m.from = c.id; sendTo(hostId, m); }                 // client input → host
}
server.on('upgrade', (req, sock) => {
  if ((req.url || '').split('?')[0] !== '/ws') return sock.destroy();
  const key = req.headers['sec-websocket-key'];
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock.setNoDelay(true);
  const id = nextId++, c = { id, sock, name: 'Player ' + id, role: 'boy', buf: Buffer.alloc(0) };
  clients.set(id, c);
  if (hostId === null) hostId = id;
  sendTo(id, { t: 'hello', id, host: id === hostId });
  broadcast({ t: 'players', list: playerList() });
  console.log(`+ player ${id}${id === hostId ? ' (host)' : ''} — ${clients.size} connected`);
  sock.on('data', d => { c.buf = Buffer.concat([c.buf, d]); parseFrames(c); });
  const gone = () => {
    if (!clients.has(id)) return;
    clients.delete(id);
    console.log(`- player ${id} left — ${clients.size} connected`);
    if (id === hostId) {                                                  // host left: next player hosts, everyone back to the lobby
      hostId = clients.size ? clients.keys().next().value : null;
      for (const [cid] of clients) sendTo(cid, { t: 'hello', id: cid, host: cid === hostId, reset: true });
    }
    broadcast({ t: 'players', list: playerList() });
  };
  sock.on('close', gone); sock.on('error', gone);
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log('\n  UNCLE PATROL server running.');
  console.log(`  You:      http://localhost:${PORT}/`);
  for (const ip of ips) console.log(`  Friends:  http://${ip}:${PORT}/   (same Wi-Fi)`);
  console.log('  Over the internet: run play-online.ps1 (free Cloudflare tunnel) and share the https link it prints.');
  console.log('\n  The first browser to join is the host. Ctrl+C to stop.\n');
});
