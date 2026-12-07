// CircuitForge server
// - REST API to save / load projects
// - WebSocket "radio" hub: boards in the same room can send values to each other,
//   even when they run on different computers.
// Runs locally with `node src/index.js`, and on Vercel as a function that exports
// the HTTP server (Vercel handles listening and WebSocket upgrades).
import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createBackends } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3001;
const ON_VERCEL = !!process.env.VERCEL;
const CLIENT_DIST = path.join(__dirname, '..', '..', 'client', 'dist');

const { kind, projects, bus } = createBackends();

function validateProject(body) {
  if (!body || typeof body !== 'object') return 'Body must be a JSON object';
  if (typeof body.name !== 'string' || !body.name.trim()) return 'name is required';
  if (body.name.length > 100) return 'name is too long';
  if (typeof body.code !== 'string') return 'code must be a string';
  if (!Array.isArray(body.parts) || !Array.isArray(body.wires)) return 'parts and wires must be arrays';
  return null;
}

// ---------------------------------------------------------------- http
const app = express();
app.use(express.json({ limit: '2mb' }));

// Pass async errors (e.g. storage unavailable) to Express instead of crashing.
const route = (fn) => (req, res, next) => fn(req, res).catch(next);

app.get('/api/health', (_req, res) => res.json({ ok: true, storage: kind }));

app.get('/api/projects', route(async (_req, res) => {
  const list = (await projects.list())
    .map(({ id, name, updatedAt }) => ({ id, name, updatedAt }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json(list);
}));

app.get('/api/projects/:id', route(async (req, res) => {
  const p = await projects.get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Project not found' });
  res.json(p);
}));

app.post('/api/projects', route(async (req, res) => {
  const err = validateProject(req.body);
  if (err) return res.status(400).json({ error: err });
  const { name, code, parts, wires } = req.body;
  const p = { id: randomUUID(), name: name.trim(), code, parts, wires, updatedAt: new Date().toISOString() };
  await projects.put(p);
  res.status(201).json(p);
}));

app.put('/api/projects/:id', route(async (req, res) => {
  const err = validateProject(req.body);
  if (err) return res.status(400).json({ error: err });
  if (!(await projects.get(req.params.id))) return res.status(404).json({ error: 'Project not found' });
  const { name, code, parts, wires } = req.body;
  const p = { id: req.params.id, name: name.trim(), code, parts, wires, updatedAt: new Date().toISOString() };
  await projects.put(p);
  res.json(p);
}));

app.delete('/api/projects/:id', route(async (req, res) => {
  if (!(await projects.remove(req.params.id))) return res.status(404).json({ error: 'Project not found' });
  res.status(204).end();
}));

// Tell the UI how other computers can reach this server. When hosted (Vercel),
// the page's own URL works from anywhere, so no LAN addresses are listed.
app.get('/api/network', (_req, res) => {
  const addresses = ON_VERCEL ? [] : Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  res.json({ hosted: ON_VERCEL, addresses, port: PORT });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Server error, please try again' });
});

if (!ON_VERCEL && existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get(/^\/(?!api|ws).*/, (_req, res) => res.sendFile(path.join(CLIENT_DIST, 'index.html')));
}

// ---------------------------------------------------------------- radio hub
// Every room is a pub/sub channel. A board's messages are published to the room;
// each server instance forwards them to its own connected boards in that room.
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const sendJson = (ws, msg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };

async function announcePeers(room) {
  await bus.publish(room, { type: 'peers-changed' });
}

async function leave(ws) {
  const room = ws.room;
  if (!room) return;
  ws.room = null;
  bus.unsubscribe(room, ws.onRoomMessage);
  try {
    await bus.removePeer(room, ws.clientId);
    await announcePeers(room);
  } catch (e) { console.error('leave', e.message); }
}

wss.on('connection', (ws) => {
  ws.clientId = randomUUID().slice(0, 8);
  ws.clientName = 'board-' + ws.clientId.slice(0, 4);
  ws.room = null;
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  // Messages from the room's channel (published by any instance).
  ws.onRoomMessage = async (msg) => {
    if (msg.type === 'recv') {
      if (msg.senderId !== ws.clientId) sendJson(ws, { type: 'recv', id: msg.id, value: msg.value, from: msg.from });
    } else if (msg.type === 'peers-changed' && ws.room) {
      try { sendJson(ws, { type: 'peers', peers: await bus.getPeers(ws.room) }); } catch (e) { console.error('peers', e.message); }
    }
  };

  sendJson(ws, { type: 'hello', id: ws.clientId });

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    try {
      switch (msg.type) {
        case 'join': {
          const room = String(msg.room ?? '').trim().slice(0, 40);
          if (!room) return;
          await leave(ws);
          if (typeof msg.name === 'string' && msg.name.trim()) ws.clientName = msg.name.trim().slice(0, 30);
          ws.room = room;
          bus.subscribe(room, ws.onRoomMessage);
          await bus.setPeer(room, ws.clientId, ws.clientName);
          sendJson(ws, { type: 'joined', room });
          await announcePeers(room);
          break;
        }
        case 'leave':
          await leave(ws);
          sendJson(ws, { type: 'left' });
          break;
        case 'send': {
          if (!ws.room) return;
          const id = Number(msg.id);
          const value = Number(msg.value);
          if (!Number.isFinite(id) || !Number.isFinite(value)) return;
          await bus.publish(ws.room, { type: 'recv', id, value, from: ws.clientName, senderId: ws.clientId });
          break;
        }
      }
    } catch (e) {
      console.error('radio', e.message);
      sendJson(ws, { type: 'error', message: 'Radio is temporarily unavailable' });
    }
  });

  ws.on('close', () => { void leave(ws); });
});

// Ping boards to drop dead connections, and refresh room membership so boards on
// instances that disappeared age out of the peer list.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
    if (ws.room) bus.setPeer(ws.room, ws.clientId, ws.clientName).catch(() => {});
  }
}, 15000);
heartbeat.unref();

if (!ON_VERCEL) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`CircuitForge server on http://localhost:${PORT} (storage: ${kind})`);
  });
}

export default server;
