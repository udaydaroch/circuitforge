// Storage and messaging backends.
//
// On Vercel, many server instances run at once and none keeps its memory or disk,
// so projects and radio rooms live in Redis (REDIS_URL / KV_URL from the Upstash
// Marketplace integration). Locally, with no Redis configured, everything stays in
// this process and projects are saved to a JSON file, so `npm run dev` needs no setup.
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Redis from 'ioredis';

const REDIS_URL = process.env.REDIS_URL || process.env.KV_URL || '';
const PEER_TTL_MS = 45_000; // a board not refreshed for this long is considered gone

// ---------------------------------------------------------------- projects
function fileProjectStore() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  const file = path.join(dir, 'projects.json');
  const load = async () => {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return {}; }
  };
  let queue = Promise.resolve();
  const save = (all) => (queue = queue.then(async () => {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file + '.tmp', JSON.stringify(all, null, 2));
    await fs.rename(file + '.tmp', file);
  }));
  return {
    async list() { return Object.values(await load()); },
    async get(id) { return (await load())[id] ?? null; },
    async put(p) { const all = await load(); all[p.id] = p; await save(all); },
    async remove(id) { const all = await load(); const had = id in all; delete all[id]; await save(all); return had; },
  };
}

function redisProjectStore(redis) {
  const KEY = 'cf:projects';
  return {
    async list() { return Object.values(await redis.hgetall(KEY)).map((v) => JSON.parse(v)); },
    async get(id) { const v = await redis.hget(KEY, id); return v ? JSON.parse(v) : null; },
    async put(p) { await redis.hset(KEY, p.id, JSON.stringify(p)); },
    async remove(id) { return (await redis.hdel(KEY, id)) > 0; },
  };
}

// ---------------------------------------------------------------- radio bus
// publish(room, msg) reaches every subscriber of that room on every instance.
// Peers (who is in a room) are stored with a timestamp so dead instances age out.

function localBus() {
  const ee = new EventEmitter();
  ee.setMaxListeners(0);
  const peers = new Map(); // room -> Map(id -> {name, ts})
  return {
    async publish(room, msg) { ee.emit(room, msg); },
    subscribe(room, fn) { ee.on(room, fn); },
    unsubscribe(room, fn) { ee.off(room, fn); },
    async setPeer(room, id, name) {
      if (!peers.has(room)) peers.set(room, new Map());
      peers.get(room).set(id, { name, ts: Date.now() });
    },
    async removePeer(room, id) {
      peers.get(room)?.delete(id);
      if (peers.get(room)?.size === 0) peers.delete(room);
    },
    async getPeers(room) {
      return [...(peers.get(room) ?? [])].map(([id, p]) => ({ id, name: p.name }));
    },
  };
}

function redisBus(redis) {
  const sub = redis.duplicate();
  sub.on('error', (e) => console.error('redis subscriber error:', e.message));
  const handlers = new Map(); // channel -> Set(fn)
  sub.on('message', (channel, raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    for (const fn of handlers.get(channel) ?? []) fn(msg);
  });
  const ch = (room) => `cf:room:${room}`;
  const peersKey = (room) => `cf:peers:${room}`;
  return {
    async publish(room, msg) { await redis.publish(ch(room), JSON.stringify(msg)); },
    subscribe(room, fn) {
      const c = ch(room);
      if (!handlers.has(c)) { handlers.set(c, new Set()); sub.subscribe(c).catch((e) => console.error('subscribe', e)); }
      handlers.get(c).add(fn);
    },
    unsubscribe(room, fn) {
      const c = ch(room);
      const set = handlers.get(c);
      if (!set) return;
      set.delete(fn);
      if (set.size === 0) { handlers.delete(c); sub.unsubscribe(c).catch(() => {}); }
    },
    async setPeer(room, id, name) {
      await redis.multi()
        .hset(peersKey(room), id, JSON.stringify({ name, ts: Date.now() }))
        .pexpire(peersKey(room), PEER_TTL_MS * 4)
        .exec();
    },
    async removePeer(room, id) { await redis.hdel(peersKey(room), id); },
    async getPeers(room) {
      const all = await redis.hgetall(peersKey(room));
      const now = Date.now();
      const out = [];
      const stale = [];
      for (const [id, raw] of Object.entries(all)) {
        const p = JSON.parse(raw);
        if (now - p.ts > PEER_TTL_MS) stale.push(id);
        else out.push({ id, name: p.name });
      }
      if (stale.length) await redis.hdel(peersKey(room), ...stale);
      return out;
    },
  };
}

// ---------------------------------------------------------------- setup
export function createBackends() {
  if (!REDIS_URL) {
    return { kind: 'local', projects: fileProjectStore(), bus: localBus() };
  }
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: false });
  redis.on('error', (e) => console.error('redis error:', e.message));
  // (the subscriber connection created in redisBus logs its own errors)
  return { kind: 'redis', projects: redisProjectStore(redis), bus: redisBus(redis) };
}
