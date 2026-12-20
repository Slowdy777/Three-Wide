// Three Wide online server: serves the game and relays race data between players in a room.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  const file = path.normalize(path.join(PUBLIC, url === '/' ? 'index.html' : url));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
const rooms = new Map(); // code -> { code, host, players: Map<id, ws>, settings }
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_PLAYERS = 8;
let nextId = 1;

const newCode = () => { let c; do { c = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join(''); } while (rooms.has(c)); return c; };
const cleanName = n => String(n || '').replace(/[^\p{L}\p{N} .\-_]/gu, '').trim().slice(0, 14) || 'Driver';
const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const broadcast = (room, msg, except) => { const s = JSON.stringify(msg); for (const p of room.players.values()) if (p !== except && p.readyState === 1) p.send(s); };
const sendPlayers = room => broadcast(room, { t: 'players', host: room.host, players: [...room.players.values()].map(p => ({ id: p.id, name: p.name })) });

function addToRoom(room, ws, name) {
  ws.room = room.code; ws.name = cleanName(name);
  room.players.set(ws.id, ws);
  send(ws, { t: 'room', code: room.code, you: ws.id, settings: room.settings });
  sendPlayers(room);
}

function leaveRoom(ws) {
  const room = rooms.get(ws.room);
  ws.room = null;
  if (!room) return;
  room.players.delete(ws.id);
  if (!room.players.size) { rooms.delete(room.code); return; }
  if (room.host === ws.id) room.host = room.players.keys().next().value; // next player becomes host
  broadcast(room, { t: 'left', id: ws.id });
  sendPlayers(room);
}

wss.on('connection', ws => {
  ws.id = 'p' + (nextId++);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('close', () => leaveRoom(ws));
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    const room = rooms.get(ws.room);
    const isHost = room && room.host === ws.id;
    switch (m.t) {
      case 'create': { leaveRoom(ws); const r = { code: newCode(), host: ws.id, players: new Map(), settings: null }; rooms.set(r.code, r); addToRoom(r, ws, m.name); break; }
      case 'join': {
        const r = rooms.get(String(m.code || '').toUpperCase());
        if (!r) return send(ws, { t: 'err', m: 'No race found with that code. Check it with the host.' });
        if (r.players.size >= MAX_PLAYERS && !r.players.has(ws.id)) return send(ws, { t: 'err', m: 'That race is full (8 drivers).' });
        leaveRoom(ws); addToRoom(r, ws, m.name); break;
      }
      case 'leave': leaveRoom(ws); break;
      case 'settings': if (isHost) { room.settings = m.S; broadcast(room, { t: 'settings', S: m.S }, ws); } break;
      case 'start': if (isHost && m.spec) broadcast(room, { t: 'start', spec: m.spec }); break; // to everyone, host included
      case 'st': if (room) broadcast(room, { t: 'st', id: ws.id, d: m.d }, ws); break;
      case 'ai': if (isHost) broadcast(room, { t: 'ai', d: m.d }, ws); break;
      case 'leftrace': if (room) broadcast(room, { t: 'left', id: ws.id }, ws); break;
    }
  });
});

// Drop dead connections so rooms clean up.
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch {} } }, 25000);

server.listen(PORT, () => console.log(`Three Wide running on port ${PORT}`));
