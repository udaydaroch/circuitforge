// Definitions of every part that can be placed on the workbench.
// Pin coordinates are local to the part's unrotated bounding box.

export type PartType =
  | 'board' | 'battery' | 'resistor' | 'led' | 'diode' | 'button' | 'switch' | 'potentiometer'
  | 'ldr' | 'tempSensor' | 'servo' | 'motor' | 'buzzer' | 'robotArm' | 'screen' | 'joystick';

export interface Part {
  id: string;
  type: PartType;
  x: number;
  y: number;
  rot: number; // quarter turns, 0-3
  props: Record<string, any>;
}

export interface Wire {
  id: string;
  a: string; // "partId:pinName"
  b: string;
  color: string;
}

export interface PinDef { name: string; x: number; y: number; label?: string; desc?: string }

export interface PropField {
  key: string;
  label: string;
  kind: 'number' | 'select' | 'slider';
  options?: { value: string | number; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  live?: boolean; // can be changed while the simulation runs (sensors, knobs)
}

export interface PartDef {
  type: PartType;
  label: string;
  category: 'Board' | 'Power' | 'Passive' | 'Input' | 'Sensor' | 'Output';
  description: string;
  w: number;
  h: number;
  pins: PinDef[];
  defaults: Record<string, any>;
  fields: PropField[];
}

// ---- the microcontroller board
export const DIGITAL_PINS = 14;
export const ANALOG_PINS = 6;
export const PWM_PINS = new Set([3, 5, 6, 9, 10, 11]);
export const pinName = (n: number) => (n < DIGITAL_PINS ? `D${n}` : `A${n - DIGITAL_PINS}`);
export const pinNumber = (name: string): number | null => {
  const m = /^([DA])(\d+)$/.exec(name);
  if (!m) return null;
  const n = Number(m[2]);
  return m[1] === 'D' ? (n < DIGITAL_PINS ? n : null) : n < ANALOG_PINS ? n + DIGITAL_PINS : null;
};

const boardPins: PinDef[] = [
  ...Array.from({ length: DIGITAL_PINS }, (_, i) => ({ name: `D${13 - i}`, x: 150 + i * 22, y: 12, label: String(13 - i) })),
  { name: 'GND3', x: 120, y: 12, label: 'GND' },
  { name: '3V3', x: 70, y: 248, label: '3V3' },
  { name: '5V', x: 92, y: 248, label: '5V' },
  { name: 'GND1', x: 114, y: 248, label: 'GND' },
  { name: 'GND2', x: 136, y: 248, label: 'GND' },
  ...Array.from({ length: ANALOG_PINS }, (_, i) => ({ name: `A${i}`, x: 200 + i * 22, y: 248, label: `A${i}` })),
];

const ledColors = [
  { value: 'red', label: 'Red' }, { value: 'green', label: 'Green' }, { value: 'blue', label: 'Blue' },
  { value: 'yellow', label: 'Yellow' }, { value: 'white', label: 'White' },
];

export const CATALOG: Record<PartType, PartDef> = {
  board: {
    type: 'board', label: 'Core-1 board', category: 'Board',
    description: 'Programmable microcontroller board. 14 digital pins (PWM on ~3,5,6,9,10,11), 6 analog inputs, 5V/3.3V power, a built-in LED on pin 13 and a network radio.',
    w: 470, h: 260, pins: boardPins, defaults: {}, fields: [],
  },
  battery: {
    type: 'battery', label: 'Battery', category: 'Power',
    description: 'DC power source. Long terminal (+) is positive.',
    w: 60, h: 100,
    pins: [{ name: '+', x: 18, y: 0, label: '+', desc: '+ positive terminal' }, { name: '-', x: 42, y: 0, label: '−', desc: '− negative terminal' }],
    defaults: { voltage: 9 },
    fields: [{ key: 'voltage', label: 'Voltage', kind: 'select', options: [1.5, 3, 3.7, 5, 9, 12].map((v) => ({ value: v, label: `${v} V` })) }],
  },
  resistor: {
    type: 'resistor', label: 'Resistor', category: 'Passive',
    description: 'Limits current. Put one (e.g. 220 Ω) in series with every LED.',
    w: 80, h: 20,
    pins: [{ name: 'a', x: 0, y: 10, desc: 'leg 1 (either way round)' }, { name: 'b', x: 80, y: 10, desc: 'leg 2 (either way round)' }],
    defaults: { resistance: 220 },
    fields: [{
      key: 'resistance', label: 'Resistance', kind: 'select',
      options: [10, 100, 220, 330, 470, 1000, 2200, 4700, 10000, 47000, 100000, 1000000].map((v) => ({ value: v, label: formatOhms(v) })),
    }],
  },
  led: {
    type: 'led', label: 'LED', category: 'Output',
    description: 'Light-emitting diode. Current flows from the long leg (+, anode) to the short leg (−, cathode). Burns out above ~50 mA.',
    w: 40, h: 70,
    pins: [{ name: 'anode', x: 14, y: 70, label: '+', desc: '+ anode (long leg) → towards power' }, { name: 'cathode', x: 26, y: 70, label: '−', desc: '− cathode (short leg) → towards GND' }],
    defaults: { color: 'red', burnt: false },
    fields: [{ key: 'color', label: 'Color', kind: 'select', options: ledColors }],
  },
  diode: {
    type: 'diode', label: 'Diode', category: 'Passive',
    description: 'Lets current flow one way only (anode → cathode, stripe side). 0.7 V drop.',
    w: 70, h: 20,
    pins: [{ name: 'anode', x: 0, y: 10, label: '+', desc: '+ anode' }, { name: 'cathode', x: 70, y: 10, label: '−', desc: '− cathode (stripe side)' }],
    defaults: {}, fields: [],
  },
  button: {
    type: 'button', label: 'Push button', category: 'Input',
    description: 'Momentary switch. Hold the mouse on it to press. Connects its two pins while pressed.',
    w: 50, h: 50,
    pins: [{ name: 'a', x: 0, y: 25, desc: 'pin 1' }, { name: 'b', x: 50, y: 25, desc: 'pin 2' }],
    defaults: { pressed: false }, fields: [],
  },
  switch: {
    type: 'switch', label: 'Toggle switch', category: 'Input',
    description: 'Click to flip on/off. Connects its two pins when on.',
    w: 60, h: 36,
    pins: [{ name: 'a', x: 0, y: 26, desc: 'pin 1' }, { name: 'b', x: 60, y: 26, desc: 'pin 2' }],
    defaults: { on: false }, fields: [],
  },
  potentiometer: {
    type: 'potentiometer', label: 'Potentiometer', category: 'Input',
    description: 'Variable resistor / knob. Outer pins to 5V and GND, middle pin (wiper) to an analog input.',
    w: 60, h: 66,
    pins: [{ name: 'left', x: 10, y: 66, label: 'L', desc: 'outer pin → GND (or 5V)' }, { name: 'wiper', x: 30, y: 66, label: 'W', desc: 'wiper → an analog pin (A0-A5)' }, { name: 'right', x: 50, y: 66, label: 'R', desc: 'outer pin → 5V (or GND)' }],
    defaults: { resistance: 10000, position: 0.5 },
    fields: [
      { key: 'position', label: 'Knob', kind: 'slider', min: 0, max: 1, step: 0.01, live: true },
      { key: 'resistance', label: 'Total', kind: 'select', options: [1000, 10000, 100000].map((v) => ({ value: v, label: formatOhms(v) })) },
    ],
  },
  ldr: {
    type: 'ldr', label: 'Light sensor (LDR)', category: 'Sensor',
    description: 'Photoresistor: ~200 kΩ in the dark, ~1 kΩ in bright light. Use with a 10 kΩ resistor as a voltage divider.',
    w: 40, h: 56,
    pins: [{ name: 'a', x: 12, y: 56, desc: 'leg 1 (either way round)' }, { name: 'b', x: 28, y: 56, desc: 'leg 2 (either way round)' }],
    defaults: { light: 0.6 },
    fields: [{ key: 'light', label: 'Light level', kind: 'slider', min: 0, max: 1, step: 0.01, live: true }],
  },
  tempSensor: {
    type: 'tempSensor', label: 'Temperature sensor', category: 'Sensor',
    description: 'Analog temperature sensor. Output = 0.5 V + 10 mV per °C. Needs 2.7–5.5 V on VCC.',
    w: 50, h: 60,
    pins: [{ name: 'vcc', x: 10, y: 60, label: '+', desc: '+ power → 5V' }, { name: 'out', x: 25, y: 60, label: 'OUT', desc: 'output → an analog pin (A0-A5)' }, { name: 'gnd', x: 40, y: 60, label: '−', desc: '− → GND' }],
    defaults: { temperature: 22 },
    fields: [{ key: 'temperature', label: 'Temperature', kind: 'slider', min: -40, max: 125, step: 1, unit: '°C', live: true }],
  },
  servo: {
    type: 'servo', label: 'Servo motor', category: 'Output',
    description: 'Rotates to an angle 0–180°. Brown = GND, red = 5V, orange = signal (any digital pin). Program with servoWrite(pin, angle).',
    w: 90, h: 70,
    pins: [{ name: 'gnd', x: 0, y: 28, label: 'GND', desc: 'brown wire → GND' }, { name: 'vcc', x: 0, y: 40, label: '5V', desc: 'red wire → 5V' }, { name: 'sig', x: 0, y: 52, label: 'SIG', desc: 'orange signal wire → any digital pin' }],
    defaults: {}, fields: [],
  },
  robotArm: {
    type: 'robotArm', label: 'Robot arm', category: 'Output',
    description: 'A 3-joint robot arm with a block to pick up: shoulder, elbow and gripper are each a servo. Power it from 5V/GND and drive each joint with servoWrite(pin, angle). Gripper: 0 = open, 180 = closed. Close it around the block to pick it up, open it to let go. Reach shelf A with shoulder 80, elbow 25; table B with shoulder 136, elbow 180.',
    w: 250, h: 190,
    pins: [
      { name: 'gnd', x: 0, y: 0, label: 'GND', desc: 'ground → GND' },
      { name: 'vcc', x: 0, y: 136, label: '5V', desc: 'power → 5V' },
      { name: 'shoulder', x: 0, y: 152, label: 'S1', desc: 'shoulder servo signal → a digital pin' },
      { name: 'elbow', x: 0, y: 168, label: 'S2', desc: 'elbow servo signal → a digital pin' },
      { name: 'claw', x: 0, y: 184, label: 'CLAW', desc: 'gripper servo signal → a digital pin (0 open, 180 closed)' },
    ],
    defaults: {}, fields: [],
  },
  screen: {
    type: 'screen', label: 'Display (OLED)', category: 'Output',
    description: '128×64 pixel screen. Wire GND → GND, VCC → 5V, SCL → A5, SDA → A4. Draw with screenClear(), screenText(), screenFillRect(), screenCircle()… then call screenShow() to put the frame on screen.',
    w: 236, h: 150,
    pins: [
      { name: 'gnd', x: 73, y: 0, desc: 'ground → GND' },
      { name: 'vcc', x: 103, y: 0, desc: 'power → 5V' },
      { name: 'scl', x: 133, y: 0, desc: 'clock → A5' },
      { name: 'sda', x: 163, y: 0, desc: 'data → A4' },
    ],
    defaults: {}, fields: [],
  },
  joystick: {
    type: 'joystick', label: 'Joystick', category: 'Input',
    description: 'Thumb joystick: two knobs (X and Y) and a push button. VRx/VRy → analog pins (0 = left/up, 1023 = right/down, ~512 centred), SW → a digital pin with INPUT_PULLUP (LOW when pressed). Drag the stick, or use the arrow keys / WASD and Space while running.',
    w: 100, h: 120,
    pins: [
      { name: 'gnd', x: 14, y: 0, desc: 'ground → GND' },
      { name: 'vcc', x: 32, y: 0, desc: 'power → 5V' },
      { name: 'vrx', x: 50, y: 0, desc: 'X axis → an analog pin (A0-A5)' },
      { name: 'vry', x: 68, y: 0, desc: 'Y axis → an analog pin (A0-A5)' },
      { name: 'sw', x: 86, y: 0, desc: 'button → a digital pin (INPUT_PULLUP, LOW = pressed)' },
    ],
    defaults: { jx: 0.5, jy: 0.5, pressed: false },
    fields: [
      { key: 'jx', label: 'X', kind: 'slider', min: 0, max: 1, step: 0.01, live: true },
      { key: 'jy', label: 'Y', kind: 'slider', min: 0, max: 1, step: 0.01, live: true },
    ],
  },
  motor: {
    type: 'motor', label: 'DC motor', category: 'Output',
    description: 'Spins when current flows; speed follows voltage, direction follows polarity. Draws a lot of current.',
    w: 60, h: 60,
    pins: [{ name: 'a', x: 18, y: 60, label: '+', desc: '+ terminal' }, { name: 'b', x: 42, y: 60, label: '−', desc: '− terminal' }],
    defaults: {}, fields: [],
  },
  buzzer: {
    type: 'buzzer', label: 'Buzzer', category: 'Output',
    description: 'Beeps when powered. Use tone(pin, frequency) to play notes.',
    w: 50, h: 56,
    pins: [{ name: '+', x: 17, y: 56, label: '+', desc: '+ → a digital pin' }, { name: '-', x: 33, y: 56, label: '−', desc: '− → GND' }],
    defaults: {}, fields: [],
  },
};

export function formatOhms(v: number) {
  if (v >= 1e6) return `${v / 1e6} MΩ`;
  if (v >= 1e3) return `${v / 1e3} kΩ`;
  return `${v} Ω`;
}

/** Absolute position of a pin, taking position and rotation into account. */
export function pinPosition(part: Part, pin: PinDef): { x: number; y: number } {
  const def = CATALOG[part.type];
  const cx = def.w / 2, cy = def.h / 2;
  let dx = pin.x - cx, dy = pin.y - cy;
  for (let r = 0; r < (part.rot & 3); r++) [dx, dy] = [-dy, dx];
  return { x: part.x + cx + dx, y: part.y + cy + dy };
}

export const pinRef = (partId: string, pin: string) => `${partId}:${pin}`;
export const splitRef = (ref: string) => {
  const i = ref.lastIndexOf(':');
  return { partId: ref.slice(0, i), pin: ref.slice(i + 1) };
};

/** Human-friendly description of a pin, used in tooltips and hints. */
export function describePin(part: Part, pinNameStr: string): string {
  const def = CATALOG[part.type];
  if (part.type === 'board') {
    const n = pinNumber(pinNameStr);
    if (n !== null) {
      if (n >= DIGITAL_PINS) return `${pinNameStr} · analog input (or digital ${n})`;
      return `D${n} · digital pin${PWM_PINS.has(n) ? ' (PWM ~)' : ''}`;
    }
    if (pinNameStr.startsWith('GND')) return 'GND · ground (0 V)';
    if (pinNameStr === '5V') return '5V · power out';
    if (pinNameStr === '3V3') return '3.3V · power out';
  }
  const pin = def.pins.find((p) => p.name === pinNameStr);
  return `${def.label} · ${pin?.desc ?? pin?.label ?? pinNameStr}`;
}
