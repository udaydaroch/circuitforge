// DC circuit solver using nodal analysis.
// Every element is a conductance, optionally with a current source (Norton form),
// so voltage sources (batteries, board pins) carry a small internal resistance.
// Diodes/LEDs are piecewise-linear and solved iteratively.

import { CATALOG, Part, Wire, pinRef, pinName } from './catalog';
import { BoardState, MODE_OUTPUT, MODE_PULLUP, PIN_COUNT } from './board';

const GMIN = 1e-9; // tiny leak to ground so floating nodes stay solvable
const PIN_R = 25; // output pin internal resistance (Ω)
const PIN_MAX_A = 0.04;
const LED_BURN_A = 0.05;

export interface PartSim {
  brightness?: number; // LEDs 0..1
  current?: number; // A through the part
  burnt?: boolean;
  speed?: number; // motors, -1..1
  servoTarget?: number | null; // degrees, null = no valid signal
  jointTargets?: (number | null)[]; // robot arm: shoulder, elbow, claw
  linked?: boolean; // screen: data lines wired to the board's A4/A5
  powered?: boolean;
  buzzing?: number; // frequency (Hz) or 0
  voltage?: number; // across the part
}

export interface SimResult {
  netOf: Map<string, number>; // pinRef -> net id
  netVoltage: number[]; // per net
  parts: Map<string, PartSim>;
  pinVoltage: Float64Array; // per board pin number
  warnings: string[];
  newlyBurnt: string[];
}

type El =
  | { k: 'G'; a: number; b: number; g: number }
  | { k: 'S'; a: number; b: number; v: number; r: number; tag?: string } // a = +, b = −
  | { k: 'D'; a: number; b: number; vf: number; rs: number; id: string; on: boolean };

class UnionFind {
  parent = new Map<string, string>();
  find(x: string): string {
    let p = this.parent.get(x);
    if (p === undefined) { this.parent.set(x, x); return x; }
    if (p === x) return x;
    p = this.find(p);
    this.parent.set(x, p);
    return p;
  }
  union(a: string, b: string) { this.parent.set(this.find(a), this.find(b)); }
}

const LED_VF: Record<string, number> = { red: 1.8, yellow: 2.0, green: 2.1, blue: 3.0, white: 3.0 };
export const ldrResistance = (light: number) => Math.pow(10, 5.3 - 2.3 * Math.max(0, Math.min(1, light)));

/** Solve G·v = i with Gaussian elimination (partial pivoting). */
function solveLinear(G: Float64Array[], I: Float64Array): Float64Array {
  const n = I.length;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(G[r][c]) > Math.abs(G[piv][c])) piv = r;
    if (piv !== c) { [G[c], G[piv]] = [G[piv], G[c]]; [I[c], I[piv]] = [I[piv], I[c]]; }
    const d = G[c][c];
    if (Math.abs(d) < 1e-18) continue;
    for (let r = c + 1; r < n; r++) {
      const f = G[r][c] / d;
      if (!f) continue;
      const Gr = G[r], Gc = G[c];
      for (let k = c; k < n; k++) Gr[k] -= f * Gc[k];
      I[r] -= f * I[c];
    }
  }
  const v = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = I[r];
    for (let k = r + 1; k < n; k++) s -= G[r][k] * v[k];
    v[r] = Math.abs(G[r][r]) < 1e-18 ? 0 : s / G[r][r];
  }
  return v;
}

export function solveCircuit(parts: Part[], wires: Wire[], board: BoardState, diodeMemory: Map<string, boolean>): SimResult {
  // 1. Build nets from wires.
  const uf = new UnionFind();
  for (const p of parts) for (const pin of CATALOG[p.type].pins) uf.find(pinRef(p.id, pin.name));
  for (const w of wires) uf.union(w.a, w.b);
  const boardPart = parts.find((p) => p.type === 'board');
  if (boardPart) {
    uf.union(pinRef(boardPart.id, 'GND1'), pinRef(boardPart.id, 'GND2'));
    uf.union(pinRef(boardPart.id, 'GND1'), pinRef(boardPart.id, 'GND3'));
  }
  const netIds = new Map<string, number>();
  const netOf = new Map<string, number>();
  for (const ref of uf.parent.keys()) {
    const root = uf.find(ref);
    if (!netIds.has(root)) netIds.set(root, netIds.size);
    netOf.set(ref, netIds.get(root)!);
  }
  const netCount = netIds.size;
  const net = (partId: string, pin: string) => netOf.get(pinRef(partId, pin))!;
  // Ground reference: the board's GND, otherwise the first battery's negative terminal.
  let ground = -1;
  if (boardPart) ground = net(boardPart.id, 'GND1');
  else {
    const bat = parts.find((p) => p.type === 'battery');
    if (bat) ground = net(bat.id, '-');
  }

  // 2. Elements.
  const els: El[] = [];
  const sensors: { part: Part; vcc: number; out: number; gnd: number }[] = [];
  const G = (a: number, b: number, g: number) => els.push({ k: 'G', a, b, g });
  const S = (a: number, b: number, v: number, r: number, tag?: string) => els.push({ k: 'S', a, b, v, r, tag });
  const D = (a: number, b: number, vf: number, rs: number, id: string) =>
    els.push({ k: 'D', a, b, vf, rs, id, on: diodeMemory.get(id) ?? false });

  for (const p of parts) {
    const n = (pin: string) => net(p.id, pin);
    switch (p.type) {
      case 'board': {
        S(n('5V'), ground, 5, 0.05, 'pin:5V');
        S(n('3V3'), ground, 3.3, 0.1, 'pin:3V3');
        for (let pin = 0; pin < PIN_COUNT; pin++) {
          const node = n(pinName(pin));
          if (board.mode[pin] === MODE_OUTPUT) S(node, ground, board.outputVoltage(pin), PIN_R, `pin:${pin}`);
          else if (board.mode[pin] === MODE_PULLUP) S(node, ground, 5, 20000);
        }
        break;
      }
      case 'battery': S(n('+'), n('-'), Number(p.props.voltage) || 9, 0.3, `bat:${p.id}`); break;
      case 'resistor': G(n('a'), n('b'), 1 / Math.max(0.01, Number(p.props.resistance) || 220)); break;
      case 'led': if (!p.props.burnt) D(n('anode'), n('cathode'), LED_VF[p.props.color] ?? 2, 15, p.id); break;
      case 'diode': D(n('anode'), n('cathode'), 0.7, 0.5, p.id); break;
      case 'button': if (p.props.pressed) G(n('a'), n('b'), 100); break;
      case 'switch': if (p.props.on) G(n('a'), n('b'), 100); break;
      case 'potentiometer': {
        const R = Number(p.props.resistance) || 10000;
        const pos = Math.max(0, Math.min(1, Number(p.props.position)));
        G(n('left'), n('wiper'), 1 / (R * pos + 0.5));
        G(n('wiper'), n('right'), 1 / (R * (1 - pos) + 0.5));
        break;
      }
      case 'ldr': G(n('a'), n('b'), 1 / ldrResistance(Number(p.props.light))); break;
      case 'tempSensor':
        G(n('vcc'), n('gnd'), 1 / 50000);
        sensors.push({ part: p, vcc: n('vcc'), out: n('out'), gnd: n('gnd') });
        break;
      case 'servo': G(n('vcc'), n('gnd'), 1 / 300); break;
      case 'robotArm': G(n('vcc'), n('gnd'), 1 / 150); break;
      case 'screen': G(n('vcc'), n('gnd'), 1 / 2000); break;
      case 'joystick': {
        // Each axis is a 10 kΩ pot between VCC and GND; the wiper sits at the stick position.
        const R = 10000;
        for (const [axis, key] of [['vrx', 'jx'], ['vry', 'jy']] as const) {
          const pos = Math.max(0, Math.min(1, Number(p.props[key] ?? 0.5)));
          G(n('gnd'), n(axis), 1 / (R * pos + 0.5));
          G(n(axis), n('vcc'), 1 / (R * (1 - pos) + 0.5));
        }
        if (p.props.pressed) G(n('sw'), n('gnd'), 100);
        break;
      }
      case 'motor': G(n('a'), n('b'), 1 / 25); break;
      case 'buzzer': G(n('+'), n('-'), 1 / 400); break;
    }
  }

  // 3. Map nets to matrix rows (ground is the reference and has no row).
  const row = new Int32Array(netCount).fill(-1);
  let size = 0;
  for (let i = 0; i < netCount; i++) if (i !== ground) row[i] = size++;

  let V = new Float64Array(netCount);
  const sensorOn = new Map<string, boolean>();
  const diodes = els.filter((e): e is Extract<El, { k: 'D' }> => e.k === 'D');

  for (let iter = 0; iter < 40; iter++) {
    const Gm = Array.from({ length: size }, () => new Float64Array(size));
    const Iv = new Float64Array(size);
    const stampG = (a: number, b: number, g: number) => {
      const ra = row[a], rb = row[b];
      if (ra >= 0) Gm[ra][ra] += g;
      if (rb >= 0) Gm[rb][rb] += g;
      if (ra >= 0 && rb >= 0) { Gm[ra][rb] -= g; Gm[rb][ra] -= g; }
    };
    const stampI = (a: number, b: number, i: number) => { // current i injected into a, drawn from b
      if (row[a] >= 0) Iv[row[a]] += i;
      if (row[b] >= 0) Iv[row[b]] -= i;
    };
    for (let r = 0; r < size; r++) Gm[r][r] += GMIN;
    for (const e of els) {
      if (e.k === 'G') stampG(e.a, e.b, e.g);
      else if (e.k === 'S') { stampG(e.a, e.b, 1 / e.r); stampI(e.a, e.b, e.v / e.r); }
      else if (e.on) { stampG(e.a, e.b, 1 / e.rs); stampI(e.a, e.b, e.vf / e.rs); }
      else stampG(e.a, e.b, 1e-10);
    }
    for (const s of sensors) {
      if (sensorOn.get(s.part.id)) {
        const vout = 0.5 + Number(s.part.props.temperature) * 0.01;
        stampG(s.out, s.gnd, 1 / 100);
        stampI(s.out, s.gnd, Math.max(0, vout) / 100);
      }
    }
    const sol = solveLinear(Gm, Iv);
    V = new Float64Array(netCount);
    for (let i = 0; i < netCount; i++) V[i] = row[i] >= 0 ? sol[row[i]] : 0;

    let changed = false;
    for (const d of diodes) {
      const vd = V[d.a] - V[d.b];
      const cur = (vd - d.vf) / d.rs;
      if (!d.on && vd > d.vf + 1e-6) { d.on = true; changed = true; }
      else if (d.on && cur < -1e-9) { d.on = false; changed = true; }
    }
    for (const s of sensors) {
      const on = V[s.vcc] - V[s.gnd] > 2.7;
      if (on !== (sensorOn.get(s.part.id) ?? false)) { sensorOn.set(s.part.id, on); changed = true; }
    }
    if (!changed) break;
  }
  for (const d of diodes) diodeMemory.set(d.id, d.on);

  // 4. Interpret the solution.
  const warnings: string[] = [];
  const newlyBurnt: string[] = [];
  const partSim = new Map<string, PartSim>();
  const diodeById = new Map(diodes.map((d) => [d.id, d]));

  for (const e of els) {
    if (e.k !== 'S' || !e.tag) continue;
    const current = (e.v - (V[e.a] - V[e.b])) / e.r; // current delivered out of + terminal
    if (e.tag.startsWith('pin:')) {
      const what = e.tag.slice(4);
      if (what === '5V' || what === '3V3') {
        if (current > 0.8) warnings.push(`Short circuit on the board's ${what} pin! (${current.toFixed(1)} A) Something connects ${what} straight to GND.`);
      } else if (Math.abs(current) > PIN_MAX_A) {
        warnings.push(`Pin ${pinName(Number(what))} is carrying ${(Math.abs(current) * 1000).toFixed(0)} mA (max 40 mA). Add a resistor${Math.abs(current) > 0.15 ? ' — this looks like a short circuit' : ''}.`);
      }
    } else if (e.tag.startsWith('bat:') && current > 2) {
      warnings.push(`Battery is short-circuited (${current.toFixed(1)} A)! It would get very hot.`);
    }
  }

  const pinsOnNet = (n: number) => {
    const out: number[] = [];
    if (!boardPart) return out;
    for (let pin = 0; pin < PIN_COUNT; pin++) if (net(boardPart.id, pinName(pin)) === n) out.push(pin);
    return out;
  };

  for (const p of parts) {
    const n = (pin: string) => net(p.id, pin);
    switch (p.type) {
      case 'led': {
        if (p.props.burnt) { partSim.set(p.id, { burnt: true, brightness: 0, current: 0 }); break; }
        const d = diodeById.get(p.id)!;
        const current = d.on ? Math.max(0, (V[d.a] - V[d.b] - d.vf) / d.rs) : 0;
        if (current > LED_BURN_A) {
          newlyBurnt.push(p.id);
          warnings.push(`An LED burnt out (${(current * 1000).toFixed(0)} mA). LEDs need a series resistor, e.g. 220 Ω.`);
        }
        partSim.set(p.id, { current, brightness: Math.min(1, Math.pow(current / 0.015, 0.6)) });
        break;
      }
      case 'diode': {
        const d = diodeById.get(p.id)!;
        partSim.set(p.id, { current: d.on ? Math.max(0, (V[d.a] - V[d.b] - d.vf) / d.rs) : 0 });
        break;
      }
      case 'motor': {
        const v = V[n('a')] - V[n('b')];
        partSim.set(p.id, { voltage: v, current: v / 25, speed: Math.max(-1.5, Math.min(1.5, v / 5)) });
        break;
      }
      case 'buzzer': {
        const v = V[n('+')] - V[n('-')];
        let freq = 0;
        if (v > 1.2) {
          freq = 2300;
          for (const pin of pinsOnNet(n('+'))) if (board.kind[pin] === 'tone' && board.mode[pin] === MODE_OUTPUT) freq = board.toneFreq[pin];
        }
        partSim.set(p.id, { voltage: v, buzzing: freq });
        break;
      }
      case 'servo': {
        const powered = V[n('vcc')] - V[n('gnd')] > 4;
        let target: number | null = null;
        for (const pin of pinsOnNet(n('sig'))) {
          if (board.kind[pin] === 'servo' && board.mode[pin] === MODE_OUTPUT) target = board.servoAngle[pin];
        }
        partSim.set(p.id, { powered, servoTarget: powered ? target : null });
        break;
      }
      case 'robotArm': {
        const powered = V[n('vcc')] - V[n('gnd')] > 4;
        const jointTargets = ['shoulder', 'elbow', 'claw'].map((j) => {
          if (!powered) return null;
          let t: number | null = null;
          for (const pin of pinsOnNet(n(j))) {
            if (board.kind[pin] === 'servo' && board.mode[pin] === MODE_OUTPUT) t = board.servoAngle[pin];
          }
          return t;
        });
        partSim.set(p.id, { powered, jointTargets });
        break;
      }
      case 'screen': {
        const powered = V[n('vcc')] - V[n('gnd')] > 3;
        const linked = pinsOnNet(n('sda')).includes(18) && pinsOnNet(n('scl')).includes(19);
        partSim.set(p.id, { powered, linked });
        break;
      }
      case 'tempSensor':
        partSim.set(p.id, { powered: sensorOn.get(p.id) ?? false });
        break;
      case 'resistor':
      case 'ldr': {
        const r = p.type === 'resistor' ? Number(p.props.resistance) : ldrResistance(Number(p.props.light));
        const v = V[n('a')] - V[n('b')];
        partSim.set(p.id, { voltage: v, current: v / r });
        if (p.type === 'resistor' && (v * v) / r > 0.5) warnings.push(`A ${r} Ω resistor is dissipating ${((v * v) / r).toFixed(1)} W and would overheat (rated 0.25 W).`);
        break;
      }
    }
  }

  const pinVoltage = new Float64Array(PIN_COUNT);
  if (boardPart) for (let pin = 0; pin < PIN_COUNT; pin++) pinVoltage[pin] = V[net(boardPart.id, pinName(pin))];

  return { netOf, netVoltage: Array.from(V), parts: partSim, pinVoltage, warnings: [...new Set(warnings)], newlyBurnt };
}

