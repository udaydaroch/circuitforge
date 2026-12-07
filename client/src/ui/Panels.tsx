import { useEffect, useRef, useState } from 'react';
import { CATALOG, Part, PartDef, PartType, Wire, formatOhms, splitRef } from '../sim/catalog';
import { ldrResistance } from '../sim/circuit';
import type { Engine } from '../sim/engine';
import type { RadioLogEntry, RadioStatus } from '../net/radio';
import { PartView } from './PartView';

export const WIRE_COLORS = ['#ef4444', '#1f2937', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#a855f7', '#f8fafc'];

// ---------------------------------------------------------------- palette
const BLURBS: Partial<Record<PartType, string>> = {
  battery: 'Power without the board',
  resistor: 'Limits current (use with LEDs)',
  diode: 'One-way valve for current',
  led: 'Lights up',
  servo: 'Turns to an angle',
  robotArm: '3 servos: shoulder, elbow, gripper',
  screen: '128×64 display: text, shapes, games',
  joystick: 'Thumb stick (X, Y) + button',
  motor: 'Spins',
  buzzer: 'Beeps and plays notes',
  button: 'Pressed while held',
  switch: 'Click to flip on/off',
  potentiometer: 'A turnable knob',
  ldr: 'Senses light',
  tempSensor: 'Senses temperature',
};

export function Palette({ onAdd }: { onAdd(type: PartType): void }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const groups = new Map<string, PartDef[]>();
  for (const def of Object.values(CATALOG)) {
    if (def.type === 'board') continue;
    if (q && !`${def.label} ${def.category} ${def.description}`.toLowerCase().includes(q)) continue;
    if (!groups.has(def.category)) groups.set(def.category, []);
    groups.get(def.category)!.push(def);
  }
  return (
    <aside className="palette">
      <h3>Parts</h3>
      <input className="palette-search" placeholder="Search parts…" value={query} onChange={(e) => setQuery(e.target.value)} />
      <p className="palette-tip">Click a part to add it, or drag it onto the bench.</p>
      {groups.size === 0 && <p className="muted small">No parts match “{query}”.</p>}
      {[...groups].map(([cat, defs]) => (
        <div key={cat} className="palette-group">
          <h4>{cat}</h4>
          {defs.map((def) => {
            const scale = Math.min(1, 40 / Math.max(def.w, def.h));
            return (
              <button
                key={def.type}
                className="palette-item"
                draggable
                onDragStart={(e) => { e.dataTransfer.setData('application/x-part', def.type); e.dataTransfer.effectAllowed = 'copy'; }}
                onClick={() => onAdd(def.type)}
                title={def.description}
              >
                <svg width={44} height={44} viewBox={`${-(44 / scale - def.w) / 2} ${-(44 / scale - def.h) / 2} ${44 / scale} ${44 / scale}`}>
                  <PartView part={{ id: 'p', type: def.type, x: 0, y: 0, rot: 0, props: { ...def.defaults } }} />
                </svg>
                <span className="palette-text">
                  <span>{def.label}</span>
                  <span className="palette-blurb">{BLURBS[def.type]}</span>
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </aside>
  );
}

// ---------------------------------------------------------------- inspector
interface InspectorProps {
  part?: Part;
  wire?: Wire;
  parts: Part[];
  engine: Engine;
  onPatchProps(id: string, patch: Record<string, any>, commit?: boolean): void;
  onRotate(id: string): void;
  onDelete(): void;
  onWireColor(id: string, color: string): void;
  onClose(): void;
}

export function Inspector({ part, wire, parts, engine, onPatchProps, onRotate, onDelete, onWireColor, onClose }: InspectorProps) {
  const close = <button className="insp-close" onClick={onClose} title="Close (Esc)">✕</button>;
  if (wire) {
    const label = (ref: string) => {
      const { partId, pin } = splitRef(ref);
      const p = parts.find((x) => x.id === partId);
      return `${p ? CATALOG[p.type].label : partId} · ${pin}`;
    };
    const v = engine.result.netVoltage[engine.result.netOf.get(wire.a) ?? -1] ?? 0;
    return (
      <div className="inspector">
        <div className="insp-head"><b>Wire</b><span className="muted">{v.toFixed(2)} V</span>{close}</div>
        <div className="muted small">{label(wire.a)} → {label(wire.b)}</div>
        <div className="swatches"><span className="muted small">Colour</span>
          {WIRE_COLORS.map((c) => (
            <button key={c} className={`swatch ${c === wire.color ? 'on' : ''}`} style={{ background: c }} onClick={() => onWireColor(wire.id, c)} />
          ))}
        </div>
        <div className="insp-actions"><button className="danger" onClick={onDelete}>Delete wire</button></div>
      </div>
    );
  }
  if (!part) return null;
  const def = CATALOG[part.type];
  const sim = engine.result.parts.get(part.id);
  const readout: string[] = [];
  if (sim?.current !== undefined && part.type !== 'board') readout.push(`${(Math.abs(sim.current) * 1000).toFixed(1)} mA`);
  if (sim?.voltage !== undefined) readout.push(`${sim.voltage.toFixed(2)} V`);
  if (part.type === 'ldr') readout.push(formatOhms(Math.round(ldrResistance(part.props.light))));
  if (part.type === 'servo') readout.push(sim?.powered ? (sim.servoTarget == null ? 'no signal' : `target ${Math.round(sim.servoTarget)}°`) : 'not powered');
  if (part.type === 'screen') readout.push(!sim?.powered ? 'not powered' : sim.linked ? 'connected (SDA→A4, SCL→A5)' : 'wire SDA → A4 and SCL → A5');
  if (part.type === 'joystick') readout.push('drag the stick, or use the arrow keys / WASD and Space while running');
  if (part.type === 'robotArm') readout.push(sim?.powered ? (sim.jointTargets?.some((t) => t != null) ? 'receiving signals' : 'no signal yet') : 'not powered');
  if (part.type === 'tempSensor') readout.push(sim?.powered ? 'powered' : 'not powered');

  return (
    <div className="inspector">
      <div className="insp-head"><b>{def.label}</b><span className="muted">{readout.join(' · ')}</span>{close}</div>
      <div className="muted small">{def.description}</div>
      {def.fields.map((f) => (
        <label key={f.key} className="field">
          <span>{f.label}</span>
          {f.kind === 'select' ? (
            <select value={part.props[f.key]} onChange={(e) => onPatchProps(part.id, { [f.key]: isNaN(Number(e.target.value)) ? e.target.value : Number(e.target.value) })}>
              {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          ) : (
            <>
              <input type="range" min={f.min} max={f.max} step={f.step} value={part.props[f.key]}
                onChange={(e) => onPatchProps(part.id, { [f.key]: Number(e.target.value) }, false)} />
              <span className="val">{f.key === 'light' || f.key === 'position' ? `${Math.round(part.props[f.key] * 100)}%` : `${part.props[f.key]}${f.unit ?? ''}`}</span>
            </>
          )}
        </label>
      ))}
      {part.type === 'led' && part.props.burnt && (
        <div className="burnt">This LED burnt out. <button onClick={() => onPatchProps(part.id, { burnt: false })}>Replace LED</button></div>
      )}
      {part.type !== 'board' && (
        <div className="insp-actions">
          <button onClick={() => onRotate(part.id)} title="R">⟳ Rotate</button>
          <button className="danger" onClick={onDelete} title="Delete">Delete</button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- serial monitor
export function SerialMonitor({ text, onClear, onSend, running }: { text: string; onClear(): void; onSend(s: string): void; running: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const [input, setInput] = useState('');
  const [autoscroll, setAutoscroll] = useState(true);
  useEffect(() => { if (autoscroll && ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [text, autoscroll]);
  return (
    <div className="serial">
      <pre ref={ref}>{text || <span className="muted">Serial output appears here. Use Serial.println(...) or printf(...).</span>}</pre>
      <form className="serial-input" onSubmit={(e) => { e.preventDefault(); onSend(input + '\n'); setInput(''); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={running ? 'Send to board (Serial.read / Serial.parseInt)…' : 'Run the program to send input'} disabled={!running} />
        <label className="small"><input type="checkbox" checked={autoscroll} onChange={(e) => setAutoscroll(e.target.checked)} /> autoscroll</label>
        <button type="button" onClick={onClear}>Clear</button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------- radio
interface RadioPanelProps {
  status: RadioStatus;
  log: RadioLogEntry[];
  room: string;
  name: string;
  onRoom(s: string): void;
  onName(s: string): void;
  onJoin(): void;
  onLeave(): void;
}

export function RadioPanel({ status, log, room, name, onRoom, onName, onJoin, onLeave }: RadioPanelProps) {
  const [net, setNet] = useState<{ hosted: boolean; addresses: string[] } | null>(null);
  useEffect(() => { fetch('/api/network').then((r) => r.json()).then(setNet).catch(() => {}); }, []);
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [log]);
  const port = location.port ? `:${location.port}` : '';
  return (
    <div className="radio">
      <div className="radio-left">
        <div className="radio-status">
          <span className={`dot ${status.connected ? (status.room ? 'on' : 'idle') : 'off'}`} />
          {!status.connected ? 'Connecting to server…' : status.room ? <>In room <b>{status.room}</b> · {status.peers.length} board{status.peers.length === 1 ? '' : 's'}</> : 'Not in a room'}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); onJoin(); }} className="radio-form">
          <label>Room <input value={room} onChange={(e) => onRoom(e.target.value)} maxLength={40} /></label>
          <label>Board name <input value={name} onChange={(e) => onName(e.target.value)} maxLength={30} /></label>
          <div>
            <button type="submit" className="primary" disabled={!status.connected || !room.trim()}>{status.room ? 'Switch room' : 'Join room'}</button>
            {status.room && <button type="button" onClick={onLeave}>Leave</button>}
          </div>
        </form>
        {status.peers.length > 0 && (
          <ul className="peers">
            {status.peers.map((p) => <li key={p.id}>{p.name}{p.id === status.selfId ? ' (this board)' : ''}</li>)}
          </ul>
        )}
        <div className="muted small help">
          <b>Link two computers:</b> on the other computer open{' '}
          {net?.hosted ? <code>{location.origin}</code>
            : net?.addresses?.length ? net.addresses.map((a) => <code key={a}>http://{a}{port}</code>)
            : <code>http://&lt;this-computer's-IP&gt;{port}</code>}
          {net?.hosted ? ' (from anywhere)' : ' (same Wi-Fi)'}, join the same room, and use <code>radioSend(id, value)</code> on one board and <code>radioRead(id)</code> on the other.
          Try the “Remote: controller” and “Remote: receiver” examples.
        </div>
      </div>
      <div className="radio-log" ref={logRef}>
        {log.length === 0 && <div className="muted">Radio traffic will appear here.</div>}
        {log.map((e, i) => (
          <div key={i} className={e.dir}>
            <span className="muted">{new Date(e.t).toLocaleTimeString()}</span>{' '}
            {e.dir === 'out' ? '→ sent' : `← ${e.from}`} ch {e.id} = <b>{Number.isInteger(e.value) ? e.value : e.value.toFixed(3)}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- reference
const REF: [string, [string, string][]][] = [
  ['Program structure', [
    ['void setup() { … }  void loop() { … }', 'setup runs once, then loop repeats forever'],
    ['int main(void) { … }', 'or write a plain C program; it ends when main returns'],
  ]],
  ['Pins', [
    ['pinMode(pin, OUTPUT | INPUT | INPUT_PULLUP)', 'configure a pin (0-13, A0-A5)'],
    ['digitalWrite(pin, HIGH | LOW)', 'set an output pin to 5 V or 0 V'],
    ['int digitalRead(pin)', 'HIGH (1) if the pin is above 2.5 V'],
    ['int analogRead(A0..A5)', '0-1023 for 0-5 V'],
    ['analogWrite(pin, 0..255)', 'PWM output on pins 3, 5, 6, 9, 10, 11'],
  ]],
  ['Time', [
    ['delay(ms)  delayMicroseconds(us)', 'pause the program'],
    ['unsigned long millis()  micros()', 'time since the program started'],
  ]],
  ['Motors & sound', [
    ['servoWrite(pin, angle)', 'move a servo on that pin to 0-180°'],
    ['int servoRead(pin)', 'last angle written'],
    ['tone(pin, freq [, ms])  noTone(pin)', 'play a frequency on a buzzer'],
  ]],
  ['Display (OLED screen)', [
    ['screenClear()  screenShow()', 'clear the drawing; show it on the screen (call once per frame)'],
    ['screenText(x, y, text)  screenTextSize(1..4)', 'draw text, a number or a char array (6×8 px per letter at size 1)'],
    ['screenPixel(x, y [, c])  int screenGetPixel(x, y)', 'set / read one pixel; x 0-127, y 0-63'],
    ['screenLine(x0, y0, x1, y1 [, c])', 'draw a line'],
    ['screenRect / screenFillRect(x, y, w, h [, c])', 'outline / filled rectangle'],
    ['screenCircle / screenFillCircle(x, y, r [, c])', 'outline / filled circle'],
    ['c: WHITE (1)  BLACK (0)  INVERT (2)', 'colour; SCREEN_WIDTH = 128, SCREEN_HEIGHT = 64'],
  ]],
  ['Radio (between computers)', [
    ['radioSend(channel, value)', 'send a number to all other boards in the room'],
    ['int radioRead(channel)  float radioReadFloat(channel)', 'latest value received on a channel (0 if none)'],
    ['int radioAvailable(channel)', '1 if a new value arrived since the last radioRead'],
    ['int radioConnected()', '1 if at least one other board is in the room'],
  ]],
  ['Serial / output', [
    ['Serial.begin(baud)', 'optional, for compatibility'],
    ['Serial.print(x)  Serial.println(x [, digits|HEX|BIN])', 'print values to the serial monitor'],
    ['printf("%d %f %s %c %x", …)', 'C formatted output, e.g. %5.2f'],
    ['int Serial.available()  Serial.read()  Serial.parseInt()', 'read text typed into the monitor'],
  ]],
  ['Math', [
    ['map(x, inLo, inHi, outLo, outHi)  constrain(x, lo, hi)', 'scale and clamp numbers'],
    ['min  max  abs  random(max)  random(lo, hi)  randomSeed(n)', ''],
    ['sqrt  pow  sin  cos  tan  atan2  floor  ceil  round  fabs  log  exp', 'return float'],
  ]],
  ['C language support', [
    ['int long short char float double bool byte unsigned const', 'types (char* / String for text)'],
    ['arrays  int a[5] = {1,2,3};  int g[2][3];  char s[] = "hi";', 'bounds are checked at run time'],
    ['if/else  while  do/while  for  switch  break  continue  return', ''],
    ['#define NAME value   #include (ignored)', 'object-like macros'],
    ['not supported: pointers, structs, goto, function-like macros', ''],
  ]],
];

export function Reference() {
  return (
    <div className="reference">
      {REF.map(([title, rows]) => (
        <section key={title}>
          <h4>{title}</h4>
          {rows.map(([sig, desc]) => (
            <div key={sig} className="ref-row"><code>{sig}</code>{desc && <span className="muted"> — {desc}</span>}</div>
          ))}
        </section>
      ))}
    </div>
  );
}
