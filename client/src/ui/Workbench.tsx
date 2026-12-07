import { useEffect, useRef, useState } from 'react';
import { CATALOG, Part, PartType, Wire, pinPosition, pinRef, splitRef } from '../sim/catalog';
import type { Engine } from '../sim/engine';
import { PartView } from './PartView';

export type Selection = { kind: 'part' | 'wire'; id: string } | null;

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
  onPatchProps(id: string, patch: Record<string, any>): void;
  onAddWire(a: string, b: string): void;
  onCommit(): void; // end of a drag: record an undo step
}

type Drag =
  | { kind: 'part'; id: string; dx: number; dy: number; sx: number; sy: number; moved: boolean; actuator: boolean }
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'knob'; id: string; sy: number; start: number }
  | { kind: 'button'; id: string };

const GRID = 10;
const snap = (v: number) => Math.round(v / GRID) * GRID;

function wirePath(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const sag = Math.min(70, dist * 0.25);
  return `M${a.x} ${a.y} C${a.x} ${a.y + sag}, ${b.x} ${b.y + sag}, ${b.x} ${b.y}`;
}

export function Workbench(p: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState({ x: 40, y: 20, zoom: 1 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [pending, setPending] = useState<string | null>(null); // pin ref a wire starts from
  const [mouse, setMouse] = useState({ x: 0, y: 0 });
  const [hoverPin, setHoverPin] = useState<string | null>(null);

  const partById = new Map(p.parts.map((x) => [x.id, x]));
  const pinPos = (ref: string) => {
    const { partId, pin } = splitRef(ref);
    const part = partById.get(partId);
    const def = part && CATALOG[part.type].pins.find((x) => x.name === pin);
    return part && def ? pinPosition(part, def) : null;
  };

  const toWorld = (clientX: number, clientY: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (clientX - r.left - view.x) / view.zoom, y: (clientY - r.top - view.y) / view.zoom };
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
    const zoom = Math.max(0.3, Math.min(1.25, (width - 60) / (x1 - x0), (height - 60) / (y1 - y0)));
    setView({ zoom, x: (width - (x1 - x0) * zoom) / 2 - x0 * zoom, y: (height - (y1 - y0) * zoom) / 2 - y0 * zoom });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(fit, [p.fitSignal]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPending(null); };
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
          // trackpad two-finger scroll pans
          return { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY };
        }
        const zoom = Math.max(0.3, Math.min(2.5, v.zoom * Math.exp(-e.deltaY * 0.0015)));
        return { zoom, x: mx - ((mx - v.x) * zoom) / v.zoom, y: my - ((my - v.y) * zoom) / v.zoom };
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  const onPinDown = (e: React.PointerEvent, ref: string) => {
    e.stopPropagation();
    if (pending && pending !== ref) {
      p.onAddWire(pending, ref);
      setPending(null);
    } else setPending(pending === ref ? null : ref);
  };

  const onPartDown = (e: React.PointerEvent, part: Part) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const target = e.target as Element;
    const actuator = target.closest('.actuator');
    svgRef.current!.setPointerCapture(e.pointerId);
    if (actuator && part.type === 'button') {
      p.onPatchProps(part.id, { pressed: true });
      setDrag({ kind: 'button', id: part.id });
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
    if (pending) { setPending(null); return; }
    p.onSelect(null);
    svgRef.current!.setPointerCapture(e.pointerId);
    setDrag({ kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y });
  };

  const onMove = (e: React.PointerEvent) => {
    const w = toWorld(e.clientX, e.clientY);
    if (pending) setMouse(w);
    if (!drag) return;
    if (drag.kind === 'pan') setView((v) => ({ ...v, x: drag.vx + e.clientX - drag.sx, y: drag.vy + e.clientY - drag.sy }));
    else if (drag.kind === 'part') {
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return;
      if (!drag.moved) setDrag({ ...drag, moved: true });
      p.onMovePart(drag.id, snap(w.x - drag.dx), snap(w.y - drag.dy));
    } else if (drag.kind === 'knob') {
      const pos = Math.max(0, Math.min(1, drag.start + (drag.sy - e.clientY) / 150));
      p.onPatchProps(drag.id, { position: Math.round(pos * 100) / 100 });
    }
  };

  const onUp = () => {
    if (drag?.kind === 'button') p.onPatchProps(drag.id, { pressed: false });
    if (drag?.kind === 'part' && !drag.moved) {
      // A click (no drag) on a switch flips it.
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
  const hoverVolt = hoverPin != null ? result.netVoltage[result.netOf.get(hoverPin) ?? -1] : undefined;
  const hoverPos = hoverPin ? pinPos(hoverPin) : null;
  const pendingPos = pending ? pinPos(pending) : null;

  return (
    <div className="workbench" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <svg
        ref={svgRef}
        className={drag?.kind === 'pan' ? 'panning' : ''}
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
                className="part"
                transform={`translate(${part.x} ${part.y}) rotate(${part.rot * 90} ${def.w / 2} ${def.h / 2})`}
                onPointerDown={(e) => onPartDown(e, part)}
              >
                {sel && <rect x={-6} y={-6} width={def.w + 12} height={def.h + 12} rx={8} className="sel-outline" />}
                <PartView
                  part={part}
                  sim={result.parts.get(part.id)}
                  servoAngle={p.engine.servoAngle.get(part.id)}
                  motorAngle={p.engine.motorAngle.get(part.id)}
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
              <g key={w.id} className="wire" onPointerDown={(e) => { e.stopPropagation(); p.onSelect({ kind: 'wire', id: w.id }); }}>
                <path d={d} stroke="transparent" strokeWidth={12} fill="none" />
                {sel && <path d={d} stroke="#fff" strokeWidth={7} fill="none" opacity={0.6} />}
                <path d={d} stroke="#00000066" strokeWidth={5} fill="none" />
                <path d={d} stroke={w.color} strokeWidth={3.2} fill="none" strokeLinecap="round" />
              </g>
            );
          })}

          {pendingPos && (
            <path d={wirePath(pendingPos, hoverPos ?? mouse)} stroke={p.wireColor} strokeWidth={3} fill="none" strokeDasharray="6 4" pointerEvents="none" />
          )}

          {p.parts.map((part) =>
            CATALOG[part.type].pins.map((pin) => {
              const ref = pinRef(part.id, pin.name);
              const pos = pinPosition(part, pin);
              const isBoard = part.type === 'board';
              const active = ref === pending || ref === hoverPin;
              return (
                <g
                  key={ref}
                  className="pin"
                  onPointerDown={(e) => onPinDown(e, ref)}
                  onPointerEnter={() => setHoverPin(ref)}
                  onPointerLeave={() => setHoverPin((h) => (h === ref ? null : h))}
                >
                  <circle cx={pos.x} cy={pos.y} r={9} fill="transparent" />
                  {isBoard ? (
                    <rect x={pos.x - 5} y={pos.y - 5} width={10} height={10} rx={1.5}
                      fill={active ? '#facc15' : connected.has(ref) ? '#64748b' : '#0a0a0c'} stroke={active ? '#fff' : '#4b5563'} />
                  ) : (
                    <circle cx={pos.x} cy={pos.y} r={active ? 5.5 : 4}
                      fill={active ? '#facc15' : connected.has(ref) ? '#94a3b8' : '#cbd5e1'} stroke="#0f172a" strokeWidth={1.2} />
                  )}
                </g>
              );
            }),
          )}

          {hoverPin && hoverPos && (
            <g pointerEvents="none" transform={`translate(${hoverPos.x + 10} ${hoverPos.y - 30})`}>
              <rect width={128} height={22} rx={4} fill="#0f172aee" stroke="#334155" />
              <text x={8} y={15} fontSize={11} fill="#e2e8f0" fontFamily="ui-monospace, monospace">
                {(() => {
                  const { partId, pin } = splitRef(hoverPin);
                  const part = partById.get(partId);
                  const label = CATALOG[part!.type].pins.find((x) => x.name === pin)?.label ?? pin;
                  return `${part!.type === 'board' ? pin.replace(/^GND\d/, 'GND') : label} · ${(hoverVolt ?? 0).toFixed(2)} V`;
                })()}
              </text>
            </g>
          )}
        </g>
      </svg>
      <div className="zoom-controls">
        <button onClick={() => setView((v) => ({ ...v, zoom: Math.min(2.5, v.zoom * 1.2) }))} title="Zoom in">+</button>
        <button onClick={() => setView((v) => ({ ...v, zoom: Math.max(0.3, v.zoom / 1.2) }))} title="Zoom out">−</button>
        <button onClick={fit} title="Fit everything in view">⤢</button>
      </div>
      {pending && <div className="hint">Click another pin to connect · Esc to cancel</div>}
      {!pending && p.parts.length <= 1 && <div className="hint">Drag parts from the left onto the bench, then click pin → pin to wire them</div>}
    </div>
  );
}
