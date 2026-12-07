import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { CATALOG, Part, PartType, Wire, describePin, pinPosition, pinRef, splitRef } from '../sim/catalog';
import type { Engine } from '../sim/engine';
import { PartView } from './PartView';

export type Selection = { kind: 'part' | 'wire'; id: string } | null;

export interface WorkbenchHandle {
  /** Centre of the visible area, in workbench coordinates. */
  viewCenter(): { x: number; y: number };
}

interface Props {
  parts: Part[];
  wires: Wire[];
  engine: Engine;
  selection: Selection;
  running: boolean;
  radioOnline: boolean;
  wireColor: string;
  fitSignal: number; // change to zoom the view to fit all parts
  onSelect(sel: Selection): void;
  onAddPart(type: PartType, x: number, y: number): void;
  onMovePart(id: string, x: number, y: number): void;
  onPatchProps(id: string, patch: Record<string, any>, doCommit?: boolean): void;
  onAddWire(a: string, b: string): void;
  onCommit(): void; // end of a drag: record an undo step
  onOpenExamples(): void;
}

type Drag =
  | { kind: 'part'; id: string; dx: number; dy: number; sx: number; sy: number; moved: boolean; actuator: boolean }
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'knob'; id: string; sy: number; start: number }
  | { kind: 'button'; id: string }
  | { kind: 'stick'; id: string; sx: number; sy: number; moved: boolean }
  | { kind: 'wire'; sx: number; sy: number; moved: boolean };

const GRID = 10;
const snap = (v: number) => Math.round(v / GRID) * GRID;

function wirePath(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const sag = Math.min(70, dist * 0.25);
  return `M${a.x} ${a.y} C${a.x} ${a.y + sag}, ${b.x} ${b.y + sag}, ${b.x} ${b.y}`;
}

const PART_HINTS: Partial<Record<PartType, string>> = {
  button: 'Push button: hold the mouse on the red cap to press it. Drag the grey base to move it.',
  switch: 'Toggle switch: click it to flip it on or off. Drag to move it.',
  potentiometer: 'Potentiometer: drag the knob up or down to turn it. Drag the blue base to move it.',
  ldr: 'Light sensor: select it, then change the light level in the panel at the top right.',
  tempSensor: 'Temperature sensor: select it, then change the temperature in the panel at the top right.',
  board: 'The board: drag from any pin to start a wire. Hover a pin to see what it is and its voltage.',
  led: 'LED: wire + (long leg) towards power through a resistor, and − (short leg) to GND.',
  robotArm: 'Robot arm: GND → GND, 5V → 5V, S1/S2/CLAW → digital pins. Move each joint with servoWrite(pin, angle).',
  screen: 'Display: GND → GND, VCC → 5V, SCL → A5, SDA → A4. Draw in code, then call screenShow().',
  joystick: 'Joystick: drag the stick (it springs back), click it to press. While running, arrow keys / WASD move it and Space presses it.',
  servo: 'Servo: GND → GND, 5V → 5V, SIG → a digital pin. Move it in code with servoWrite(pin, angle).',
};

export const Workbench = forwardRef<WorkbenchHandle, Props>(function Workbench(p, ref) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState({ x: 40, y: 20, zoom: 1 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [pending, setPending] = useState<string | null>(null); // pin a wire starts from
  const [target, setTarget] = useState<string | null>(null); // pin the pending wire would connect to
  const [mouse, setMouse] = useState({ x: 0, y: 0 });
  const [hoverPin, setHoverPin] = useState<string | null>(null);
  const [hoverPart, setHoverPart] = useState<string | null>(null);
  const [hoverWire, setHoverWire] = useState(false);
  const [introDismissed, setIntroDismissed] = useState(() => localStorage.getItem('circuitforge.intro') === 'done');

  const partById = new Map(p.parts.map((x) => [x.id, x]));
  const pinPos = (r: string) => {
    const { partId, pin } = splitRef(r);
    const part = partById.get(partId);
    const def = part && CATALOG[part.type].pins.find((x) => x.name === pin);
    return part && def ? pinPosition(part, def) : null;
  };
  const pinLabel = (r: string) => {
    const { partId, pin } = splitRef(r);
    const part = partById.get(partId);
    return part ? describePin(part, pin) : r;
  };

  const toWorld = (clientX: number, clientY: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (clientX - r.left - view.x) / view.zoom, y: (clientY - r.top - view.y) / view.zoom };
  };

  useImperativeHandle(ref, () => ({
    viewCenter() {
      const r = svgRef.current?.getBoundingClientRect();
      if (!r) return { x: 200, y: 200 };
      return { x: (r.width / 2 - view.x) / view.zoom, y: (r.height / 2 - view.y) / view.zoom };
    },
  }), [view]);

  /** Nearest pin to a point (within a few screen pixels), so wires are easy to drop. */
  const pinNear = (w: { x: number; y: number }, exclude: string | null) => {
    let best: string | null = null;
    let bestD = 16 / view.zoom;
    for (const part of p.parts) {
      for (const pin of CATALOG[part.type].pins) {
        const r = pinRef(part.id, pin.name);
        if (r === exclude) continue;
        const pos = pinPosition(part, pin);
        const d = Math.hypot(pos.x - w.x, pos.y - w.y);
        if (d < bestD) { bestD = d; best = r; }
      }
    }
    return best;
  };

  const fit = () => {
    const svg = svgRef.current;
    if (!svg || !p.parts.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const part of p.parts) {
      const def = CATALOG[part.type];
      const cx = part.x + def.w / 2, cy = part.y + def.h / 2;
      const [hw, hh] = part.rot % 2 ? [def.h / 2, def.w / 2] : [def.w / 2, def.h / 2];
      x0 = Math.min(x0, cx - hw); x1 = Math.max(x1, cx + hw);
      y0 = Math.min(y0, cy - hh - 20); y1 = Math.max(y1, cy + hh + 20);
    }
    const { width, height } = svg.getBoundingClientRect();
    const zoom = Math.max(0.3, Math.min(1.25, (width - 60) / (x1 - x0), (height - 100) / (y1 - y0)));
    setView({ zoom, x: (width - (x1 - x0) * zoom) / 2 - x0 * zoom, y: (height - 40 - (y1 - y0) * zoom) / 2 - y0 * zoom });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(fit, [p.fitSignal]);

  const cancelWire = () => { setPending(null); setTarget(null); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') cancelWire(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Zoom with the wheel (towards the cursor). Non-passive so we can preventDefault.
  useEffect(() => {
    const svg = svgRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      setView((v) => {
        if (!(e.ctrlKey || e.metaKey) && Math.abs(e.deltaX) + Math.abs(e.deltaY) < 40 && !e.deltaMode) {
          return { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }; // trackpad two-finger scroll pans
        }
        const zoom = Math.max(0.3, Math.min(2.5, v.zoom * Math.exp(-e.deltaY * 0.0015)));
        return { zoom, x: mx - ((mx - v.x) * zoom) / v.zoom, y: my - ((my - v.y) * zoom) / v.zoom };
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  // ---- wiring: drag from a pin and release on another, or click one pin then another
  const onPinDown = (e: React.PointerEvent, r: string) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (pending && pending !== r) {
      p.onAddWire(pending, r);
      cancelWire();
      return;
    }
    if (pending === r) { cancelWire(); return; }
    svgRef.current!.setPointerCapture(e.pointerId);
    setPending(r);
    setTarget(null);
    setMouse(toWorld(e.clientX, e.clientY));
    setDrag({ kind: 'wire', sx: e.clientX, sy: e.clientY, moved: false });
  };

  const onPartDown = (e: React.PointerEvent, part: Part) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (pending) { cancelWire(); return; }
    const actuator = (e.target as Element).closest('.actuator');
    svgRef.current!.setPointerCapture(e.pointerId);
    if (actuator && part.type === 'button') {
      p.onPatchProps(part.id, { pressed: true });
      setDrag({ kind: 'button', id: part.id });
      return;
    }
    if (actuator && part.type === 'joystick') {
      setDrag({ kind: 'stick', id: part.id, sx: e.clientX, sy: e.clientY, moved: false });
      p.onSelect({ kind: 'part', id: part.id });
      return;
    }
    if (actuator && part.type === 'potentiometer') {
      setDrag({ kind: 'knob', id: part.id, sy: e.clientY, start: Number(part.props.position) });
      p.onSelect({ kind: 'part', id: part.id });
      return;
    }
    const w = toWorld(e.clientX, e.clientY);
    setDrag({ kind: 'part', id: part.id, dx: w.x - part.x, dy: w.y - part.y, sx: e.clientX, sy: e.clientY, moved: false, actuator: !!actuator });
    p.onSelect({ kind: 'part', id: part.id });
  };

  const onBgDown = (e: React.PointerEvent) => {
    if (pending) { cancelWire(); return; }
    p.onSelect(null);
    svgRef.current!.setPointerCapture(e.pointerId);
    setDrag({ kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y });
  };

  const onMove = (e: React.PointerEvent) => {
    const w = toWorld(e.clientX, e.clientY);
    if (pending) {
      setMouse(w);
      setTarget(pinNear(w, pending));
    }
    if (!drag) return;
    if (drag.kind === 'pan') setView((v) => ({ ...v, x: drag.vx + e.clientX - drag.sx, y: drag.vy + e.clientY - drag.sy }));
    else if (drag.kind === 'wire') {
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) setDrag({ ...drag, moved: true });
    } else if (drag.kind === 'part') {
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return;
      if (!drag.moved) setDrag({ ...drag, moved: true });
      p.onMovePart(drag.id, snap(w.x - drag.dx), snap(w.y - drag.dy));
    } else if (drag.kind === 'stick') {
      const part = partById.get(drag.id);
      if (!part) return;
      // Screen-space drag, turned into the part's own (possibly rotated) axes.
      let dx = (e.clientX - drag.sx) / view.zoom, dy = (e.clientY - drag.sy) / view.zoom;
      for (let r = 0; r < ((4 - (part.rot & 3)) & 3); r++) [dx, dy] = [-dy, dx];
      if (!drag.moved && Math.hypot(dx, dy) > 3) setDrag({ ...drag, moved: true });
      const c = (v: number) => Math.round(Math.max(0, Math.min(1, 0.5 + v / 40)) * 100) / 100;
      p.onPatchProps(drag.id, { jx: c(dx), jy: c(dy) }, false);
    } else if (drag.kind === 'knob') {
      const pos = Math.max(0, Math.min(1, drag.start + (drag.sy - e.clientY) / 150));
      p.onPatchProps(drag.id, { position: Math.round(pos * 100) / 100 });
    }
  };

  const onUp = (e: React.PointerEvent) => {
    if (drag?.kind === 'wire') {
      if (drag.moved) {
        // Dragged a wire out: connect if released on a pin, otherwise drop it.
        const t = pinNear(toWorld(e.clientX, e.clientY), pending);
        if (pending && t) p.onAddWire(pending, t);
        cancelWire();
      }
      // A plain click on a pin keeps the wire attached to the mouse until the next pin click.
      setDrag(null);
      return;
    }
    if (drag?.kind === 'button') p.onPatchProps(drag.id, { pressed: false });
    if (drag?.kind === 'stick') {
      // Springs back to the centre; a click without dragging presses the stick's button.
      p.onPatchProps(drag.id, { jx: 0.5, jy: 0.5 }, false);
      if (!drag.moved) {
        const id = drag.id;
        p.onPatchProps(id, { pressed: true });
        setTimeout(() => p.onPatchProps(id, { pressed: false }), 180);
      }
      setDrag(null);
      return;
    }
    if (drag?.kind === 'part' && !drag.moved) {
      const part = partById.get(drag.id);
      if (part?.type === 'switch' && drag.actuator) p.onPatchProps(part.id, { on: !part.props.on });
    }
    if (drag && drag.kind !== 'pan' && drag.kind !== 'button' && (drag.kind !== 'part' || drag.moved)) p.onCommit();
    setDrag(null);
  };

  const onDrop = (e: React.DragEvent) => {
    const type = e.dataTransfer.getData('application/x-part') as PartType;
    if (!type || !CATALOG[type]) return;
    e.preventDefault();
    const w = toWorld(e.clientX, e.clientY);
    const def = CATALOG[type];
    p.onAddPart(type, snap(w.x - def.w / 2), snap(w.y - def.h / 2));
  };

  const result = p.engine.result;
  const connected = new Set<string>();
  for (const w of p.wires) { connected.add(w.a); connected.add(w.b); }
  const tipPin = pending ? target : hoverPin;
  const tipPos = tipPin ? pinPos(tipPin) : null;
  const tipVolt = tipPin ? result.netVoltage[result.netOf.get(tipPin) ?? -1] ?? 0 : 0;
  const pendingPos = pending ? pinPos(pending) : null;
  const targetPos = target ? pinPos(target) : null;

  // Context-sensitive help shown at the bottom of the bench.
  let help: string;
  if (pending) help = `Wiring from ${pinLabel(pending)}. ${drag?.kind === 'wire' ? 'Release' : 'Click'} on another pin to connect it · Esc cancels`;
  else if (drag?.kind === 'part' && drag.moved) help = 'Moving. Release to drop it.';
  else if (hoverPin) help = `${pinLabel(hoverPin)}. Drag from here (or click) to start a wire.`;
  else if (hoverWire) help = 'Wire: click to select it, then press Delete to remove it or pick a new colour.';
  else if (hoverPart) {
    const part = partById.get(hoverPart);
    help = (part && PART_HINTS[part.type]) ?? 'Drag to move · R rotates the selected part · Delete removes it.';
  } else help = 'Drag parts in from the left · drag from a pin to wire it · drag empty space to pan · scroll to zoom';

  const showIntro = !introDismissed && p.parts.length <= 1 && p.wires.length === 0;
  const dismissIntro = () => { setIntroDismissed(true); localStorage.setItem('circuitforge.intro', 'done'); };

  return (
    <div className="workbench" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <svg
        ref={svgRef}
        className={[drag?.kind === 'pan' ? 'panning' : '', pending ? 'wiring' : ''].join(' ')}
        onPointerDown={onBgDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <defs>
          <pattern id="grid" width={20} height={20} patternUnits="userSpaceOnUse">
            <circle cx={1} cy={1} r={1} fill="#2a3441" />
          </pattern>
          <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation={6} />
          </filter>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
          <rect x={-3000} y={-3000} width={6000} height={6000} fill="url(#grid)" />

          {p.parts.map((part) => {
            const def = CATALOG[part.type];
            const sel = p.selection?.kind === 'part' && p.selection.id === part.id;
            return (
              <g
                key={part.id}
                className={`part part-${part.type}`}
                transform={`translate(${part.x} ${part.y}) rotate(${part.rot * 90} ${def.w / 2} ${def.h / 2})`}
                onPointerDown={(e) => onPartDown(e, part)}
                onPointerEnter={() => setHoverPart(part.id)}
                onPointerLeave={() => setHoverPart((h) => (h === part.id ? null : h))}
              >
                {sel && <rect x={-6} y={-6} width={def.w + 12} height={def.h + 12} rx={8} className="sel-outline" />}
                <PartView
                  part={part}
                  sim={result.parts.get(part.id)}
                  servoAngle={p.engine.servoAngle.get(part.id)}
                  motorAngle={p.engine.motorAngle.get(part.id)}
                  arm={part.type === 'robotArm' ? p.engine.armAngles(part.id) : undefined}
                  block={part.type === 'robotArm' ? { ...p.engine.block(part.id) } : undefined}
                  screen={part.type === 'screen' ? p.engine.screenImage() : undefined}
                  builtinLed={part.type === 'board' ? p.engine.builtinLed() : 0}
                  radioOnline={p.radioOnline}
                  running={p.running}
                />
              </g>
            );
          })}

          {p.wires.map((w) => {
            const a = pinPos(w.a), b = pinPos(w.b);
            if (!a || !b) return null;
            const sel = p.selection?.kind === 'wire' && p.selection.id === w.id;
            const d = wirePath(a, b);
            return (
              <g
                key={w.id}
                className="wire"
                onPointerDown={(e) => { e.stopPropagation(); if (pending) { cancelWire(); return; } p.onSelect({ kind: 'wire', id: w.id }); }}
                onPointerEnter={() => setHoverWire(true)}
                onPointerLeave={() => setHoverWire(false)}
              >
                <path d={d} stroke="transparent" strokeWidth={12} fill="none" />
                {sel && <path d={d} stroke="#fff" strokeWidth={7} fill="none" opacity={0.6} />}
                <path d={d} stroke="#00000066" strokeWidth={5} fill="none" />
                <path className="wire-core" d={d} stroke={w.color} strokeWidth={3.2} fill="none" strokeLinecap="round" />
              </g>
            );
          })}

          {pendingPos && (
            <path d={wirePath(pendingPos, targetPos ?? mouse)} stroke={p.wireColor} strokeWidth={3} fill="none"
              strokeDasharray={targetPos ? undefined : '6 4'} strokeLinecap="round" pointerEvents="none" />
          )}

          {p.parts.map((part) => {
            const def = CATALOG[part.type];
            const center = pinPosition(part, { name: '', x: def.w / 2, y: def.h / 2 });
            return def.pins.map((pin) => {
              const r = pinRef(part.id, pin.name);
              const pos = pinPosition(part, pin);
              const isBoard = part.type === 'board';
              const active = r === pending || r === target || (!pending && r === hoverPin);
              const candidate = !!pending && r !== pending;
              // Label sits just outside the part, in the direction of the pin.
              const dx = pos.x - center.x, dy = pos.y - center.y;
              const len = Math.hypot(dx, dy) || 1;
              const lx = pos.x + (dx / len) * 11, ly = pos.y + (dy / len) * 11 + 3;
              return (
                <g
                  key={r}
                  className="pin"
                  onPointerDown={(e) => onPinDown(e, r)}
                  onPointerEnter={() => setHoverPin(r)}
                  onPointerLeave={() => setHoverPin((h) => (h === r ? null : h))}
                >
                  <circle cx={pos.x} cy={pos.y} r={10} fill="transparent" />
                  {candidate && !active && <circle className="pin-target" cx={pos.x} cy={pos.y} r={8} />}
                  {isBoard ? (
                    <rect x={pos.x - 5} y={pos.y - 5} width={10} height={10} rx={1.5}
                      fill={active ? '#facc15' : connected.has(r) ? '#64748b' : '#0a0a0c'} stroke={active ? '#fff' : '#4b5563'} />
                  ) : (
                    <circle cx={pos.x} cy={pos.y} r={active ? 5.5 : 4}
                      fill={active ? '#facc15' : connected.has(r) ? '#94a3b8' : '#cbd5e1'} stroke="#0f172a" strokeWidth={1.2} />
                  )}
                  {!isBoard && pin.label && (
                    <text x={lx} y={ly} className="pin-label" textAnchor="middle">{pin.label}</text>
                  )}
                </g>
              );
            });
          })}

          {tipPin && tipPos && (
            <g pointerEvents="none" transform={`translate(${tipPos.x + 12} ${tipPos.y - 32})`}>
              {(() => {
                const text = `${pinLabel(tipPin)} · ${tipVolt.toFixed(2)} V`;
                return (
                  <>
                    <rect width={text.length * 6.4 + 16} height={22} rx={4} fill="#0f172aee" stroke="#334155" />
                    <text x={8} y={15} fontSize={11} fill="#e2e8f0" fontFamily="ui-monospace, monospace">{text}</text>
                  </>
                );
              })()}
            </g>
          )}
        </g>
      </svg>

      <div className="zoom-controls">
        <button onClick={() => setView((v) => ({ ...v, zoom: Math.min(2.5, v.zoom * 1.2) }))} title="Zoom in">+</button>
        <button onClick={() => setView((v) => ({ ...v, zoom: Math.max(0.3, v.zoom / 1.2) }))} title="Zoom out">−</button>
        <button onClick={fit} title="Fit everything in view">⤢</button>
      </div>

      <div className={`help-bar ${pending ? 'wiring' : ''}`}>{help}</div>

      {showIntro && (
        <div className="intro" onPointerDown={(e) => e.stopPropagation()}>
          <h3>Build your first circuit</h3>
          <ol>
            <li><b>Add parts:</b> drag an <b>LED</b> and a <b>Resistor</b> from the list on the left (or just click them).</li>
            <li><b>Wire them:</b> drag from a pin to another pin, e.g. board <b>8</b> → resistor → LED <b>+</b>, then LED <b>−</b> → <b>GND</b>.</li>
            <li><b>Program it:</b> write C on the right and press <b>▶ Run</b>.</li>
          </ol>
          <div className="intro-actions">
            <button className="primary" onClick={() => { dismissIntro(); p.onOpenExamples(); }}>Start from an example</button>
            <button onClick={dismissIntro}>Got it</button>
          </div>
        </div>
      )}
    </div>
  );
});
