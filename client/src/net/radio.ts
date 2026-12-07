// WebSocket client for the board "radio". Boards in the same room exchange
// numbered values: radioSend(id, value) on one computer -> radioRead(id) on the others.
import type { RadioLink } from '../sim/runtime';

export interface Peer { id: string; name: string }
export interface RadioLogEntry { dir: 'in' | 'out'; id: number; value: number; from?: string; t: number }
export interface RadioStatus { connected: boolean; room: string | null; peers: Peer[]; selfId: string | null }

type Listener = () => void;

export class Radio implements RadioLink {
  private ws: WebSocket | null = null;
  private values = new Map<number, number>();
  private fresh = new Set<number>();
  private listeners = new Set<Listener>();
  private retry = 0;
  private wantRoom: string | null = null;
  private wantName = '';
  private lastSent = new Map<number, { value: number; t: number }>();
  status: RadioStatus = { connected: false, room: null, peers: [], selfId: null };
  log: RadioLogEntry[] = [];

  constructor() { this.connect(); }

  subscribe(fn: Listener) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private notify() { for (const l of this.listeners) l(); }

  private connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.status = { ...this.status, connected: true };
      if (this.wantRoom) ws.send(JSON.stringify({ type: 'join', room: this.wantRoom, name: this.wantName }));
      this.notify();
    };
    ws.onclose = () => {
      this.status = { ...this.status, connected: false, room: null, peers: [] };
      this.notify();
      const delay = Math.min(10000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
    ws.onmessage = (ev) => {
      let msg: any;
      try { msg = JSON.parse(ev.data); } catch { return; }
      switch (msg.type) {
        case 'hello': this.status = { ...this.status, selfId: msg.id }; break;
        case 'joined': this.status = { ...this.status, room: msg.room }; break;
        case 'left': this.status = { ...this.status, room: null, peers: [] }; break;
        case 'peers': this.status = { ...this.status, peers: msg.peers }; break;
        case 'recv':
          this.values.set(msg.id, msg.value);
          this.fresh.add(msg.id);
          this.pushLog({ dir: 'in', id: msg.id, value: msg.value, from: msg.from, t: Date.now() });
          break;
      }
      this.notify();
    };
  }

  private pushLog(e: RadioLogEntry) {
    this.log = [...this.log.slice(-199), e];
  }

  join(room: string, name: string) {
    this.wantRoom = room.trim() || null;
    this.wantName = name;
    if (this.ws?.readyState === WebSocket.OPEN) {
      if (this.wantRoom) this.ws.send(JSON.stringify({ type: 'join', room: this.wantRoom, name }));
      else this.ws.send(JSON.stringify({ type: 'leave' }));
    }
  }

  leave() { this.join('', this.wantName); }

  // ---- RadioLink (called from running programs)
  send(id: number, value: number) {
    if (!Number.isFinite(value)) return;
    // Programs often send in a tight loop; skip unchanged values sent within 250 ms
    // and cap the rate per id so the network isn't flooded.
    const now = performance.now();
    const last = this.lastSent.get(id);
    if (last && ((last.value === value && now - last.t < 250) || now - last.t < 15)) return;
    this.lastSent.set(id, { value, t: now });
    if (this.ws?.readyState === WebSocket.OPEN && this.status.room) {
      this.ws.send(JSON.stringify({ type: 'send', id, value }));
      this.pushLog({ dir: 'out', id, value, t: Date.now() });
      this.notify();
    }
  }
  read(id: number) { this.fresh.delete(id); return this.values.get(id) ?? 0; }
  available(id: number) { return this.fresh.has(id); }
  connected() { return this.status.connected && !!this.status.room && this.status.peers.length > 1; }

  clearValues() { this.values.clear(); this.fresh.clear(); this.lastSent.clear(); }
}

export const radio = new Radio();
