// Executes compiled C programs against the simulated board.
import { BoardState, MODE_INPUT, MODE_OUTPUT, MODE_PULLUP, PIN_COUNT, SCREEN_H, SCREEN_W } from './board';
import { glyph } from './font5x7';
import { PWM_PINS, pinName } from './catalog';

export class StopSignal extends Error {}
class RuntimeError extends Error {}

export interface RadioLink {
  send(id: number, value: number): void;
  read(id: number): number;
  available(id: number): boolean;
  connected(): boolean;
}

export interface RuntimeHost {
  board: BoardState;
  /** Voltage on a board pin, re-solving the circuit if needed. */
  pinVoltage(pin: number): number;
  serialOut(text: string): void;
  radio: RadioLink;
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (...args: string[]) => (...a: any[]) => Promise<any>;

export function formatFloat(v: number, digits: number) {
  if (!Number.isFinite(v)) return Number.isNaN(v) ? 'nan' : v > 0 ? 'inf' : '-inf';
  return v.toFixed(Math.max(0, Math.min(20, digits)));
}

function cString(arr: ArrayLike<number>) {
  let s = '';
  for (let i = 0; i < arr.length && arr[i] !== 0; i++) s += String.fromCharCode(arr[i]);
  return s;
}

/** C-style printf formatting: %d %i %u %ld %f %.2f %e %s %c %x %X %o %%, with flags/width. */
export function formatPrintf(fmt: string, args: any[]): string {
  let ai = 0;
  return fmt.replace(/%([-+ 0#]*)(\d+|\*)?(?:\.(\d+))?(hh|h|ll|l|z)?([diufFeEgGxXoscp%])/g, (_m, flags: string, width, prec, _len, conv: string) => {
    if (conv === '%') return '%';
    if (width === '*') width = String(args[ai++]);
    let v = args[ai++];
    let s: string;
    switch (conv) {
      case 'd': case 'i': s = String(Math.trunc(Number(v) || 0)); break;
      case 'u': s = String(Math.trunc(Number(v) || 0) >>> 0); break;
      case 'f': case 'F': s = formatFloat(Number(v), prec === undefined ? 6 : Number(prec)); break;
      case 'e': case 'E': s = Number(v).toExponential(prec === undefined ? 6 : Number(prec)); if (conv === 'E') s = s.toUpperCase(); break;
      case 'g': case 'G': s = String(Number(Number(v).toPrecision(prec === undefined ? 6 : Number(prec) || 1))); break;
      case 'x': s = (Math.trunc(Number(v)) >>> 0).toString(16); break;
      case 'X': s = (Math.trunc(Number(v)) >>> 0).toString(16).toUpperCase(); break;
      case 'o': s = (Math.trunc(Number(v)) >>> 0).toString(8); break;
      case 'c': s = String.fromCharCode(Number(v) || 0); break;
      case 's': s = v == null ? '(null)' : typeof v === 'string' ? v : ArrayBuffer.isView(v) ? cString(v as any) : String(v); if (prec !== undefined) s = s.slice(0, Number(prec)); break;
      default: s = String(v);
    }
    if (flags.includes('+') && /^[0-9]/.test(s) && 'difFeEgG'.includes(conv)) s = '+' + s;
    const w = Number(width) || 0;
    if (s.length < w) {
      if (flags.includes('-')) s = s.padEnd(w);
      else if (flags.includes('0') && 'diufFeExXo'.includes(conv)) {
        const sign = /^[+-]/.test(s) ? s[0] : '';
        s = sign + s.slice(sign.length).padStart(w - sign.length, '0');
      } else s = s.padStart(w);
    }
    return s;
  });
}

export class Runtime {
  private stopped = false;
  private sleepTimers = new Set<{ timer: ReturnType<typeof setTimeout>; reject: (e: Error) => void }>();
  private serialIn: number[] = [];
  private seed = 1;

  constructor(private host: RuntimeHost) {}

  get running() { return !this.stopped; }

  serialInput(text: string) {
    for (const ch of text) this.serialIn.push(ch.charCodeAt(0));
  }

  stop() {
    this.stopped = true;
    for (const s of this.sleepTimers) { clearTimeout(s.timer); s.reject(new StopSignal()); }
    this.sleepTimers.clear();
  }

  /** Run a compiled program until it ends, errors, or is stopped. */
  async run(js: string, entry: 'arduino' | 'main', onError: (msg: string, line: number) => void) {
    const $ = this.makeApi();
    try {
      const program = new AsyncFunction('$', js);
      const fns = await program($);
      if (entry === 'main') {
        await fns.main();
        this.host.serialOut('\n[program finished]\n');
      } else {
        await fns.setup();
        for (;;) {
          await fns.loop();
          await $.yield(true);
        }
      }
    } catch (e) {
      if (e instanceof StopSignal) return;
      const msg = e instanceof RuntimeError ? e.message : e instanceof RangeError ? 'Stack overflow (infinite recursion?)' : String((e as Error)?.message ?? e);
      onError(msg, $.ln);
    } finally {
      this.stopped = true;
    }
  }

  private sleep(ms: number): Promise<void> {
    if (this.stopped) return Promise.reject(new StopSignal());
    return new Promise((resolve, reject) => {
      const entry = {
        timer: setTimeout(() => { this.sleepTimers.delete(entry); resolve(); }, Math.max(0, ms)),
        reject,
      };
      this.sleepTimers.add(entry);
    });
  }

  private makeApi() {
    const host = this.host;
    const board = host.board;
    const t0 = performance.now();
    let lastYield = performance.now();
    const self = this;
    const fail = (msg: string): never => { throw new RuntimeError(msg); };

    const checkPin = (pin: number, fn: string) => {
      pin = Math.trunc(pin);
      if (!(pin >= 0 && pin < PIN_COUNT)) fail(`${fn}: pin ${pin} does not exist (use 0-13 or A0-A5)`);
      return pin;
    };
    const setOut = (pin: number, kind: typeof board.kind[number], level: number) => {
      if (board.kind[pin] !== kind || board.level[pin] !== level) {
        board.kind[pin] = kind;
        board.level[pin] = level;
        board.version++;
      }
    };
    const random = () => {
      // Small LCG so randomSeed() gives repeatable sequences, like on a real board.
      self.seed = (Math.imul(self.seed, 1103515245) + 12345) >>> 0;
      return (self.seed >>> 1) / 0x80000000;
    };
    self.seed = (Math.random() * 0xffffffff) >>> 0;

    const print = (s: string) => host.serialOut(s);

    // ---- display drawing (colour: 0 = off, 1 = on, 2 = invert)
    const fb = board.draw;
    const px = (x: number, y: number, c: number) => {
      x = Math.round(x); y = Math.round(y);
      if (x < 0 || y < 0 || x >= SCREEN_W || y >= SCREEN_H) return;
      const i = y * SCREEN_W + x;
      fb[i] = c === 2 ? fb[i] ^ 1 : c ? 1 : 0;
    };
    const col = (c: number | undefined) => (c === undefined ? 1 : Math.trunc(c));
    const hline = (x0: number, x1: number, y: number, c: number) => {
      if (x1 < x0) [x0, x1] = [x1, x0];
      for (let x = Math.max(0, Math.round(x0)); x <= Math.min(SCREEN_W - 1, Math.round(x1)); x++) px(x, y, c);
    };
    let textSize = 1;
    const drawText = (x: number, y: number, s: string, size: number) => {
      const z = Math.max(1, Math.min(4, Math.trunc(size) || 1));
      let cx = Math.round(x), cy = Math.round(y);
      for (const ch of s) {
        if (ch === '\n') { cx = Math.round(x); cy += 8 * z; continue; }
        const g = glyph(ch.charCodeAt(0));
        for (let gx = 0; gx < 5; gx++) for (let gy = 0; gy < 7; gy++) {
          if (!((g[gx] >> gy) & 1)) continue;
          for (let a = 0; a < z; a++) for (let b = 0; b < z; b++) px(cx + gx * z + a, cy + gy * z + b, 1);
        }
        cx += 6 * z;
      }
    };
    const screen = {
      text: (x: number, y: number, s: string) => drawText(x, y, s, textSize),
    };

    const lib: Record<string, (...a: number[]) => any> = {
      pinMode(pin, mode) {
        pin = checkPin(pin, 'pinMode');
        const m = mode === 1 ? MODE_OUTPUT : mode === 2 ? MODE_PULLUP : MODE_INPUT;
        if (board.mode[pin] !== m) { board.mode[pin] = m; board.version++; }
      },
      digitalWrite(pin, v) {
        pin = checkPin(pin, 'digitalWrite');
        if (board.mode[pin] !== MODE_OUTPUT) {
          // Like real hardware: writing HIGH to an input enables the pull-up.
          const m = v ? MODE_PULLUP : MODE_INPUT;
          if (board.mode[pin] !== m) { board.mode[pin] = m; board.version++; }
          return;
        }
        setOut(pin, 'digital', v ? 1 : 0);
      },
      digitalRead(pin) {
        pin = checkPin(pin, 'digitalRead');
        return host.pinVoltage(pin) > 2.5 ? 1 : 0;
      },
      analogRead(pin) {
        pin = Math.trunc(pin);
        if (pin >= 0 && pin < 6) pin += 14; // analogRead(0) means A0
        if (pin < 14 || pin >= PIN_COUNT) fail(`analogRead: pin ${pinName(Math.max(0, Math.min(PIN_COUNT - 1, pin)))} is not an analog input (use A0-A5)`);
        const v = host.pinVoltage(pin);
        return Math.max(0, Math.min(1023, Math.round((v / 5) * 1023)));
      },
      analogWrite(pin, v) {
        pin = checkPin(pin, 'analogWrite');
        if (board.mode[pin] !== MODE_OUTPUT) { board.mode[pin] = MODE_OUTPUT; board.version++; }
        const duty = Math.max(0, Math.min(255, Math.trunc(v)));
        if (!PWM_PINS.has(pin)) setOut(pin, 'digital', duty >= 128 ? 1 : 0); // non-PWM pins can only do on/off
        else setOut(pin, 'pwm', duty / 255);
      },
      delay: (ms) => self.sleep(ms),
      delayMicroseconds: (us) => (us >= 1000 ? self.sleep(us / 1000) : $.yield()),
      millis: () => Math.floor(performance.now() - t0),
      micros: () => Math.floor((performance.now() - t0) * 1000) | 0,
      servoWrite(pin, angle) {
        pin = checkPin(pin, 'servoWrite');
        const a = Math.max(0, Math.min(180, angle));
        if (board.mode[pin] !== MODE_OUTPUT) { board.mode[pin] = MODE_OUTPUT; board.version++; }
        if (board.kind[pin] !== 'servo' || board.servoAngle[pin] !== a) {
          board.kind[pin] = 'servo';
          board.servoAngle[pin] = a;
          board.version++;
        }
      },
      servoRead: (pin) => board.servoAngle[checkPin(pin, 'servoRead')],
      servoDetach(pin) { pin = checkPin(pin, 'servoDetach'); setOut(pin, 'digital', 0); },
      tone(pin, freq, duration) {
        pin = checkPin(pin, 'tone');
        if (board.mode[pin] !== MODE_OUTPUT) { board.mode[pin] = MODE_OUTPUT; board.version++; }
        if (board.kind[pin] !== 'tone' || board.toneFreq[pin] !== freq) {
          board.kind[pin] = 'tone';
          board.toneFreq[pin] = freq;
          board.version++;
        }
        if (duration && duration > 0) {
          const f = freq;
          setTimeout(() => { if (board.kind[pin] === 'tone' && board.toneFreq[pin] === f) lib.noTone(pin); }, duration);
        }
      },
      noTone(pin) {
        pin = checkPin(pin, 'noTone');
        if (board.kind[pin] === 'tone') { board.kind[pin] = 'digital'; board.level[pin] = 0; board.toneFreq[pin] = 0; board.version++; }
      },
      map(x, inMin, inMax, outMin, outMax) {
        if (inMax === inMin) fail('map: in_min and in_max must be different');
        return Math.trunc(((x - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin);
      },
      mapf: (x, inMin, inMax, outMin, outMax) => ((x - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin,
      constrain: (x, a, b) => (x < a ? a : x > b ? b : x),
      min: (a, b) => (a < b ? a : b),
      max: (a, b) => (a > b ? a : b),
      abs: (a) => (a < 0 ? -a : a),
      random(a, b) {
        if (b === undefined) return a <= 0 ? 0 : Math.floor(random() * a);
        return b <= a ? a : a + Math.floor(random() * (b - a));
      },
      rand: () => Math.floor(random() * 32768),
      randomSeed(s) { self.seed = s >>> 0; },
      srand(s) { self.seed = s >>> 0; },
      'Serial.begin': () => {},
      'Serial.available': () => self.serialIn.length,
      'Serial.read': () => (self.serialIn.length ? self.serialIn.shift()! : -1),
      'Serial.parseInt'() {
        while (self.serialIn.length && !/[-0-9]/.test(String.fromCharCode(self.serialIn[0]))) self.serialIn.shift();
        let s = '';
        while (self.serialIn.length && /[-0-9]/.test(String.fromCharCode(self.serialIn[0]))) s += String.fromCharCode(self.serialIn.shift()!);
        return parseInt(s, 10) || 0;
      },
      putchar(c) { print(String.fromCharCode(c)); },
      radioSend(id, value) { host.radio.send(Math.trunc(id), value); },
      radioRead: (id) => Math.trunc(host.radio.read(Math.trunc(id))),
      radioReadFloat: (id) => host.radio.read(Math.trunc(id)),
      radioAvailable: (id) => (host.radio.available(Math.trunc(id)) ? 1 : 0),
      radioConnected: () => (host.radio.connected() ? 1 : 0),
      screenClear() { fb.fill(0); },
      screenFill(c) { fb.fill(c ? 1 : 0); },
      screenPixel(x, y, c) { px(x, y, col(c)); },
      screenGetPixel(x, y) {
        x = Math.round(x); y = Math.round(y);
        return x < 0 || y < 0 || x >= SCREEN_W || y >= SCREEN_H ? 0 : fb[y * SCREEN_W + x];
      },
      screenLine(x0, y0, x1, y1, c) {
        c = col(c);
        x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
        const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
        let err = dx + dy;
        for (let n = 0; n < 4096; n++) {
          px(x0, y0, c);
          if (x0 === x1 && y0 === y1) break;
          const e2 = 2 * err;
          if (e2 >= dy) { err += dy; x0 += sx; }
          if (e2 <= dx) { err += dx; y0 += sy; }
        }
      },
      screenRect(x, y, w, h, c) {
        c = col(c); x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
        if (w <= 0 || h <= 0) return;
        hline(x, x + w - 1, y, c);
        if (h > 1) hline(x, x + w - 1, y + h - 1, c);
        for (let j = y + 1; j < y + h - 1; j++) { px(x, j, c); if (w > 1) px(x + w - 1, j, c); }
      },
      screenFillRect(x, y, w, h, c) {
        c = col(c); x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
        for (let j = Math.max(0, y); j < Math.min(SCREEN_H, y + h); j++) hline(x, x + w - 1, j, c);
      },
      screenCircle(cx, cy, r, c) {
        c = col(c); r = Math.round(Math.abs(r));
        let x = r, y = 0, err = 1 - r;
        const seen = new Set<number>();
        const put = (a: number, b: number) => { const k = (b + 512) * 2048 + a + 512; if (!seen.has(k)) { seen.add(k); px(cx + a, cy + b, c); } };
        while (x >= y) {
          put(x, y); put(y, x); put(-y, x); put(-x, y); put(-x, -y); put(-y, -x); put(y, -x); put(x, -y);
          y++;
          if (err < 0) err += 2 * y + 1; else { x--; err += 2 * (y - x) + 1; }
        }
      },
      screenFillCircle(cx, cy, r, c) {
        c = col(c); r = Math.abs(r);
        for (let dy = -Math.floor(r); dy <= Math.floor(r); dy++) {
          const half = Math.floor(Math.sqrt(r * r - dy * dy) + 0.3);
          hline(cx - half, cx + half, Math.round(cy) + dy, c);
        }
      },
      screenTextSize(z) { textSize = Math.max(1, Math.min(4, Math.trunc(z) || 1)); },
      screenShow() { board.shown.set(fb); board.screenVersion++; },
    };

    const checkIndex = (arr: any, i: number) => {
      if (!(i >= 0 && i < arr.length)) fail(`Array index ${i} is out of bounds (array size is ${arr.length})`);
    };

    const $ = {
      c: 0,
      ln: 0,
      lib,
      screen,
      async yield(force = false) {
        $.c = 0;
        if (self.stopped) throw new StopSignal();
        const now = performance.now();
        if (force ? now - lastYield > 4 : now - lastYield > 12) {
          await new Promise((r) => setTimeout(r, 0));
          lastYield = performance.now();
          if (self.stopped) throw new StopSignal();
        }
      },
      idiv(a: number, b: number) {
        if (b === 0) fail('Division by zero');
        return (a / b) | 0;
      },
      imod(a: number, b: number) {
        if (b === 0) fail('Modulo by zero');
        return a % b | 0;
      },
      toInt: (v: number) => (Number.isFinite(v) ? Math.trunc(v) | 0 : 0),
      toChar: (v: number) => ((Math.trunc(v) << 24) >> 24),
      arr(base: string, sizes: number[], init: any) {
        const make = (d: number, init: any): any => {
          const n = sizes[d];
          if (!(n > 0 && n <= 1_000_000)) fail(`Invalid array size ${n}`);
          if (d === sizes.length - 1) {
            const a = base === 'float' ? new Float64Array(n) : base === 'string' ? new Array(n).fill('') : new Int32Array(n);
            if (init) {
              if (init.length > n) fail(`Too many initialisers for array of size ${n}`);
              for (let i = 0; i < init.length; i++) a[i] = init[i];
            }
            return a;
          }
          const out = [];
          for (let i = 0; i < n; i++) out.push(make(d + 1, init?.[i]));
          return out;
        };
        return make(0, init);
      },
      get(arr: any, i: number) { checkIndex(arr, i); return arr[i]; },
      set(arr: any, i: number, v: number) { checkIndex(arr, i); arr[i] = v; return arr[i]; },
      upd(arr: any, i: number, v: number, fn: (a: number, b: number) => number) { checkIndex(arr, i); arr[i] = fn(arr[i], v); return arr[i]; },
      inc(arr: any, i: number, d: number, prefix: number) { checkIndex(arr, i); const old = arr[i]; arr[i] = old + d; return prefix ? arr[i] : old; },
      charAt(s: string, i: number) { if (!(i >= 0 && i <= s.length)) fail(`String index ${i} out of range`); return i === s.length ? 0 : s.charCodeAt(i); },
      sizeofArr(arr: any, elem: number) {
        let n = 1, a = arr;
        while (Array.isArray(a)) { n *= a.length; a = a[0]; }
        return n * a.length * elem;
      },
      fmt: formatFloat,
      str: (a: ArrayLike<number>) => cString(a),
      print: (s: string, nl: number) => print(s + (nl ? '\n' : '')),
      printv(v: any, kind: string, opt: number | undefined, nl: number) {
        let s: string;
        if (kind === 'float') s = formatFloat(v, opt ?? 2);
        else if (kind === 'char') s = String.fromCharCode(v);
        else if (kind === 'cstr') s = cString(v);
        else if (kind === 'string') s = v;
        else if (opt === 16) s = (v >>> 0).toString(16).toUpperCase();
        else if (opt === 2) s = (v >>> 0).toString(2);
        else if (opt === 8) s = (v >>> 0).toString(8);
        else s = String(v);
        print(s + (nl ? '\n' : ''));
      },
      printf(fmt: string, ...args: any[]) { print(formatPrintf(fmt, args)); },
    };
    return $;
  }
}
