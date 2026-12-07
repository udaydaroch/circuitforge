// CircuitForge server
// - REST API to save / load projects (stored as JSON on disk)
// - WebSocket "radio" hub: boards in the same room can send values to each other,
//   even when they run on different computers.
import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3001;
const DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_FILE = path.join(DATA_DIR, 'projects.json');
const CLIENT_DIST = path.join(__dirname, '..', '..', 'client', 'dist');

// ---------------------------------------------------------------- storage
async function loadProjects() {
  try {
    return JSON.parse(await fs.readFile(DATA_FILE, 'utf8'));
  } catch {
    return {};
  }
}

let writeQueue = Promise.resolve();
function saveProjects(projects) {
  // Serialise writes so concurrent requests can't interleave a half-written file.
  writeQueue = writeQueue.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(projects, null, 2));
    await fs.rename(tmp, DATA_FILE);
  });
  return writeQueue;
}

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

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/projects', async (_req, res) => {
  const projects = await loadProjects();
  const list = Object.values(projects)
    .map(({ id, name, updatedAt }) => ({ id, name, updatedAt }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json(list);
});

app.get('/api/projects/:id', async (req, res) => {
  const projects = await loadProjects();
  const p = projects[req.params.id];
  if (!p) return res.status(404).json({ error: 'Project not found' });
  res.json(p);
});

app.post('/api/projects', async (req, res) => {
  const err = validateProject(req.body);
  if (err) return res.status(400).json({ error: err });
  const projects = await loadProjects();
  const id = randomUUID();
  const { name, code, parts, wires } = req.body;
  projects[id] = { id, name: name.trim(), code, parts, wires, updatedAt: new Date().toISOString() };
  await saveProjects(projects);
  res.status(201).json(projects[id]);
});

app.put('/api/projects/:id', async (req, res) => {
  const err = validateProject(req.body);
  if (err) return res.status(400).json({ error: err });
  const projects = await loadProjects();
  if (!projects[req.params.id]) return res.status(404).json({ error: 'Project not found' });
  const { name, code, parts, wires } = req.body;
  projects[req.params.id] = {
    id: req.params.id, name: name.trim(), code, parts, wires, updatedAt: new Date().toISOString(),
  };
  await saveProjects(projects);
  res.json(projects[req.params.id]);
});

app.delete('/api/projects/:id', async (req, res) => {
  const projects = await loadProjects();
  if (!projects[req.params.id]) return res.status(404).json({ error: 'Project not found' });
  delete projects[req.params.id];
  await saveProjects(projects);
  res.status(204).end();
});

// Tell the UI which addresses other computers on the LAN can use to reach us.
app.get('/api/network', (_req, res) => {
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  res.json({ addresses, port: PORT, rooms: [...rooms.keys()].map((r) => ({ room: r, members: rooms.get(r).size })) });
});

if (existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get(/^\/(?!api|ws).*/, (_req, res) => res.sendFile(path.join(CLIENT_DIST, 'index.html')));
}

// ---------------------------------------------------------------- radio hub
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

/** @type {Map<string, Set<import('ws').WebSocket>>} */
const rooms = new Map();

function roomPeers(room) {
  return [...(rooms.get(room) ?? [])].map((c) => ({ id: c.clientId, name: c.clientName }));
}

function broadcast(room, msg, except) {
  const data = JSON.stringify(msg);
  for (const client of rooms.get(room) ?? []) {
    if (client !== except && client.readyState === client.OPEN) client.send(data);
  }
}

function leave(ws) {
  const room = ws.room;
  if (!room || !rooms.has(room)) return;
  rooms.get(room).delete(ws);
  if (rooms.get(room).size === 0) rooms.delete(room);
  else broadcast(room, { type: 'peers', peers: roomPeers(room) });
  ws.room = null;
}

wss.on('connection', (ws) => {
  ws.clientId = randomUUID().slice(0, 8);
  ws.clientName = 'board-' + ws.clientId.slice(0, 4);
  ws.room = null;
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  ws.send(JSON.stringify({ type: 'hello', id: ws.clientId }));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    switch (msg.type) {
      case 'join': {
        const room = String(msg.room ?? '').trim().slice(0, 40);
        if (!room) return;
        leave(ws);
        if (typeof msg.name === 'string' && msg.name.trim()) ws.clientName = msg.name.trim().slice(0, 30);
        ws.room = room;
        if (!rooms.has(room)) rooms.set(room, new Set());
        rooms.get(room).add(ws);
        ws.send(JSON.stringify({ type: 'joined', room }));
        broadcast(room, { type: 'peers', peers: roomPeers(room) });
        break;
      }
      case 'leave':
        leave(ws);
        ws.send(JSON.stringify({ type: 'left' }));
        break;
      case 'send': {
        if (!ws.room) return;
        const id = Number(msg.id);
        const value = Number(msg.value);
        if (!Number.isFinite(id) || !Number.isFinite(value)) return;
        broadcast(ws.room, { type: 'recv', id, value, from: ws.clientName }, ws);
        break;
      }
    }
  });

  ws.on('close', () => leave(ws));
});

// Drop dead connections so room member counts stay accurate.
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);
wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`CircuitForge server on http://localhost:${PORT}`);
});
