// Three Wide online server: serves the start page and both games, and relays race data between players in a room.
// Started from the original game's server. Classic pages talk to it exactly as before; 3D pages connect to /ws?game=3d.
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

TYPES['.jpg'] = 'image/jpeg'; TYPES['.json'] = 'application/json';
const GAMES = { classic: '/classic/', '3d': '/3d/' };
const packed = new Map(); // file -> { mtime, data }: text files squeezed once, since the 3D game is a big download

const server = http.createServer((req, res) => {
  const [raw, query = ''] = (req.url || '/').split('?');
  let url; try { url = decodeURIComponent(raw); } catch { res.writeHead(400); return res.end(); }
  const go = to => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end(); };
  if (url === '/health') { res.writeHead(200); return res.end('ok'); }
  if (url === '/classic' || url === '/3d') return go(url + '/' + (query ? '?' + query : ''));
  // A room link opens the game that room is playing. Links made before the 3D game existed point at the start page: those are Classic.
  const code = (new URLSearchParams(query).get('room') || '').toUpperCase(), room = /^[A-Z]{4}$/.test(code) && rooms.get(code);
  if (url === '/find') { res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ game: room ? room.game : null })); }
  if (/^[A-Z]{4}$/.test(code) && (url === '/' || url === GAMES.classic || url === GAMES['3d'])) {
    const want = room ? GAMES[room.game] : url === '/' ? GAMES.classic : url;
    if (want !== url) return go(want + '?room=' + code);
  }
  const file = path.normalize(path.join(PUBLIC, url.endsWith('/') ? url + 'index.html' : url));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(file), tag = '"' + st.size.toString(36) + '-' + Math.floor(st.mtimeMs).toString(36) + '"';
    // Built files carry a fingerprint in their name, so browsers may keep them. Everything else is checked every time.
    const head = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': url.startsWith('/3d/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache', ETag: tag };
    if (req.headers['if-none-match'] === tag) { res.writeHead(304, head); return res.end(); }
    const out = data => { res.writeHead(200, head); res.end(req.method === 'HEAD' ? undefined : data); };
    const squeeze = /^\.(html|js|css|svg|json)$/.test(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (squeeze) { head['Content-Encoding'] = 'gzip'; head.Vary = 'Accept-Encoding'; const had = packed.get(file); if (had && had.tag === tag) return out(had.data); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      if (!squeeze) return out(data);
      zlib.gzip(data, (bad, z) => { if (bad) { delete head['Content-Encoding']; return out(data); } packed.set(file, { tag, data: z }); out(z); });
    });
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
const rooms = new Map(); // code -> room, see newRoom()
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_PLAYERS = 8;
const GRACE_MS = +process.env.GRACE_MS || 5 * 60 * 1000; // how long a dropped player keeps their spot
const HANDBACK_MS = 3000; // a host returning mid-race catches up on AI car positions before driving them again
// Car colours players can pick. Keep in step with PAL in public/index.html.
const COLORS = ['#ffd23f', '#22d3ee', '#f472b6', '#a3e635', '#fb923c', '#c084fc', '#e63946', '#2563eb', '#16a34a', '#f8fafc', '#9ca3af', '#8b5e3c'];
let nextId = 1;

const newCode = () => { let c; do { c = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join(''); } while (rooms.has(c)); return c; };
const cleanName = n => String(n || '').replace(/[^\p{L}\p{N} .\-_]/gu, '').trim().slice(0, 14) || 'Driver';
const cleanToken = t => (typeof t === 'string' && /^[\w-]{8,64}$/.test(t) ? t : null);
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const broadcast = (room, msg, except) => { const s = JSON.stringify(msg); for (const p of room.players.values()) if (p !== except && p.ws && p.ws.readyState === 1) p.ws.send(s); };
const sendPlayers = room => broadcast(room, { t: 'players', host: room.host, players: [...room.players.values()].map(p => ({ id: p.id, name: p.name, col: p.col, away: !p.ws })) });

// players: id -> { id, name, col, token, ws (null while disconnected), timer }
// owner: token of the player who should be host whenever they are around
// race: number of the current race; racing: ids of players still driving in it
// game: 'classic' or '3d'. Everyone in a room plays the same one, because the cars drive differently.
function newRoom(code, game) {
  const room = { code, game, host: null, owner: null, revived: false, players: new Map(), settings: null, race: 0, racing: new Set(), handback: null };
  rooms.set(code, room);
  return room;
}

function freeColor(room, player, want) {
  const used = new Set([...room.players.values()].filter(p => p !== player).map(p => p.col));
  if (COLORS.includes(want) && !used.has(want)) return want;
  return player.col || COLORS.find(c => !used.has(c));
}

// Decide who is host. The host's device drives the AI cars, so during a race it must be someone connected
// and racing. In the lobby the owner keeps the role, even while briefly disconnected.
function settleHost(room) {
  clearTimeout(room.handback); room.handback = null;
  const all = [...room.players.values()], owner = all.find(p => room.owner && p.token === room.owner);
  const on = all.filter(p => p.ws && room.racing.has(p.id)), awake = on.filter(p => !p.hidden), racers = awake.length ? awake : on; // a 3D page says when it is out of sight, since its game then stands still
  if (racers.length) {
    if (!racers.some(p => p.id === room.host)) room.host = racers[0].id;
    if (owner && racers.includes(owner) && room.host !== owner.id) {
      room.handback = setTimeout(() => { room.handback = null; if (owner.ws && !owner.hidden && room.racing.has(owner.id)) { room.host = owner.id; sendPlayers(room); } }, HANDBACK_MS);
    }
  } else if (owner) room.host = owner.id;
  else if (!room.players.has(room.host)) room.host = (all.find(p => p.ws) || all[0]).id;
}

function attach(room, player, ws) {
  const old = player.ws;
  if (old && old !== ws) { old.player = null; old.room = null; send(old, { t: 'replaced' }); old.close(); }
  clearTimeout(player.timer); player.timer = null;
  player.ws = ws; ws.player = player; ws.room = room.code; player.hidden = false;
  settleHost(room);
  send(ws, { t: 'room', code: room.code, you: player.id, settings: room.settings, race: room.race, racing: room.racing.has(player.id) });
  sendPlayers(room);
}

function addToRoom(room, ws, m) {
  const player = { id: 'p' + (nextId++), name: cleanName(m.name), col: null, token: cleanToken(m.token), ws: null, timer: null };
  player.col = freeColor(room, player, m.col);
  room.players.set(player.id, player);
  attach(room, player, ws);
}

function removePlayer(room, player) {
  clearTimeout(player.timer);
  room.players.delete(player.id); room.racing.delete(player.id);
  if (!room.players.size) { clearTimeout(room.handback); rooms.delete(room.code); return; }
  settleHost(room);
  broadcast(room, { t: 'left', id: player.id });
  sendPlayers(room);
}

// The player chose to go.
function leaveRoom(ws) {
  const room = rooms.get(ws.room), player = ws.player;
  ws.room = null; ws.player = null;
  if (!room || !player) return;
  if (room.owner && room.owner === player.token) room.owner = null;
  removePlayer(room, player);
}

// The connection dropped (phone in the background, bad signal): hold their spot for a while.
function dropped(ws) {
  const room = rooms.get(ws.room), player = ws.player;
  if (!room || !player || player.ws !== ws) return;
  player.ws = null;
  player.timer = setTimeout(() => removePlayer(room, player), GRACE_MS);
  settleHost(room);
  sendPlayers(room);
}

function join(ws, m) {
  const code = String(m.code || '').toUpperCase(), token = cleanToken(m.token);
  let room = rooms.get(code);
  // A server restart forgets every room. Players reconnecting to one bring it back under the same code.
  if (!room && m.resume && token && /^[A-Z]{4}$/.test(code)) { room = newRoom(code, ws.game); room.revived = true; }
  if (!room) return send(ws, { t: 'err', m: 'No race found with that code. Check it with the host.' });
  if (room.game !== ws.game) return send(ws, { t: 'err', game: room.game, code, m: room.game === '3d' ? 'That code is for a 3D race. Go back to the start page and choose 3D.' : 'That code is for a Classic race. Go back to the start page and choose Classic.' });
  const back = token && [...room.players.values()].find(p => p.token === token);
  if (!back && room.players.size >= MAX_PLAYERS) return send(ws, { t: 'err', m: 'That race is full (8 drivers).' });
  if (ws.player && ws.player !== back) leaveRoom(ws);
  if (!rooms.has(code)) rooms.set(code, room);
  if (room.revived && !room.owner && m.resume && m.owner) room.owner = token;
  if (back) { back.name = cleanName(m.name); attach(room, back, ws); } else addToRoom(room, ws, m);
}

wss.on('connection', (ws, req) => {
  ws.game = /[?&]game=3d\b/.test(req.url || '') ? '3d' : 'classic';
  ws.alive = true; ws.room = null; ws.player = null;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('close', () => dropped(ws));
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'ping') return send(ws, { t: 'pong' });
    if (m.t === 'join') return join(ws, m);
    if (m.t === 'create') { leaveRoom(ws); const r = newRoom(newCode(), ws.game); r.owner = cleanToken(m.token); return addToRoom(r, ws, m); }
    const room = rooms.get(ws.room), me = ws.player;
    if (!room || !me) return;
    const isHost = room.host === me.id;
    switch (m.t) {
      case 'leave': leaveRoom(ws); break;
      case 'color': me.col = freeColor(room, me, m.col); sendPlayers(room); break;
      case 'settings': if (isHost) { room.settings = m.S; broadcast(room, { t: 'settings', S: m.S }, me); } break;
      case 'start': // to everyone, host included
        if (isHost && m.spec) {
          room.race++; room.racing = new Set([...room.players.values()].filter(p => p.ws).map(p => p.id));
          broadcast(room, { t: 'start', spec: m.spec, race: room.race });
        }
        break;
      case 'st': broadcast(room, { t: 'st', id: me.id, d: m.d }, me); break;
      case 'ai': if (isHost) broadcast(room, { t: 'ai', d: m.d }, me); break;
      case 'hidden': { const was = room.host; me.hidden = m.v === true; settleHost(room); if (room.host !== was) sendPlayers(room); break; }
      case 'over': // reached the results screen
      case 'leftrace': {
        const was = room.host;
        room.racing.delete(me.id); settleHost(room);
        if (m.t === 'leftrace') broadcast(room, { t: 'left', id: me.id }, me);
        if (room.host !== was) sendPlayers(room);
        break;
      }
    }
  });
});

// Drop dead connections so rooms clean up.
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch {} } }, 25000);

server.listen(PORT, process.env.LISTEN_ON, () => console.log(`Three Wide running on port ${PORT}`));
