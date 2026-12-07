import { describe, it, expect } from 'vitest';
import { compile } from './compiler';
import { Runtime, formatPrintf } from '../sim/runtime';
import { BoardState } from '../sim/board';
import { solveCircuit } from '../sim/circuit';
import { CATALOG, Part, Wire } from '../sim/catalog';

/** Compile and run a main() program, returning everything it printed. */
async function run(src: string, pinVoltage: (p: number) => number = () => 0) {
  const res = compile(src);
  if (!res.ok) throw new Error(`compile error line ${res.errors[0].line}: ${res.errors[0].message}`);
  let out = '';
  let error = '';
  const board = new BoardState();
  const rt = new Runtime({
    board,
    pinVoltage,
    serialOut: (s) => (out += s),
    radio: { send() {}, read: () => 0, available: () => false, connected: () => false },
  });
  await rt.run(res.js, res.entry, (msg, line) => (error = `${line}: ${msg}`));
  return { out: out.replace('\n[program finished]\n', ''), error, board };
}

const errorOf = (src: string) => {
  const r = compile(src);
  return r.ok ? null : r.errors[0];
};

describe('C compiler', () => {
  it('does integer and float arithmetic like C', async () => {
    const { out } = await run(`
      int main() {
        int a = 7, b = 2;
        float f = 7 / 2;      // integer division happens first
        float g = 7.0 / 2;
        int t = 3.99;         // truncation
        printf("%d %d %d %.2f %.1f %d %d\\n", a / b, a % b, -7 / 2, f, g, t, (int)-2.7);
        return 0;
      }`);
    expect(out).toBe('3 1 -3 3.00 3.5 3 -2\n');
  });

  it('supports loops, arrays, functions and recursion', async () => {
    const { out } = await run(`
      #define N 6
      int fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
      void fill(int arr[], int n) { for (int i = 0; i < n; i++) arr[i] = fib(i) * 2; }
      int main(void) {
        int data[N];
        fill(data, N);
        int sum = 0, i = 0;
        while (i < N) { sum += data[i]; i++; }
        int grid[2][3] = {{1, 2, 3}, {4, 5, 6}};
        grid[1][2] *= 10;
        grid[0][0] /= 2;
        do { sum++; } while (sum < 0);
        printf("%d %d %d %d\\n", sum, grid[1][2], grid[0][0], sizeof(data) / sizeof(data[0]));
        return 0;
      }`);
    // data = 0,2,2,4,6,10 -> 24, +1 from do-while
    expect(out).toBe('25 60 0 6\n');
  });

  it('handles switch with fallthrough, break and continue', async () => {
    const { out } = await run(`
      int main() {
        for (int i = 0; i < 5; i++) {
          if (i == 1) continue;
          switch (i) {
            case 0: printf("zero "); break;
            case 2:
            case 3: printf("two-three "); break;
            default: printf("other ");
          }
        }
        return 0;
      }`);
    expect(out).toBe('zero two-three two-three other ');
  });

  it('formats Serial output like a board does', async () => {
    const { out } = await run(`
      int main() {
        float v = 3.14159;
        char c = 'A';
        char name[] = "core";
        bool ok = 5 > 3;
        Serial.print("v="); Serial.println(v);
        Serial.println(v, 4);
        Serial.println(c);
        Serial.println(255, HEX);
        Serial.println(name);
        Serial.println(ok);
        String s = "n=" + String(1);
        return 0;
      }`).catch((e) => ({ out: String(e), error: '' }));
    expect(out).toContain('compile error'); // String(1) constructor isn't C
    const ok = await run(`
      int main() {
        float v = 3.14159; char c = 'A'; char name[] = "core"; bool ok = 5 > 3;
        Serial.print("v="); Serial.println(v); Serial.println(v, 4); Serial.println(c);
        Serial.println(255, HEX); Serial.println(name); Serial.println(ok);
        return 0;
      }`);
    expect(ok.out).toBe('v=3.14\n3.1416\nA\nFF\ncore\n1\n');
  });

  it('reports runtime errors with line numbers', async () => {
    const { error } = await run(`int main() {
      int a[3];
      int i = 3;
      a[i] = 1;
      return 0;
    }`);
    expect(error).toBe('4: Array index 3 is out of bounds (array size is 3)');
    const div = await run(`int main() {\n int z = 0;\n int x = 5 / z;\n return 0; }`);
    expect(div.error).toBe('3: Division by zero');
  });

  it('gives helpful compile errors', () => {
    expect(errorOf('int main() { int x = 5 return 0; }')?.message).toMatch(/missing semicolon/);
    expect(errorOf('int main() { y = 2; return 0; }')?.message).toBe("'y' is not declared");
    expect(errorOf('int main() { int *p; return 0; }')?.message).toMatch(/Pointers are not supported/);
    expect(errorOf('void setup() {}')?.message).toMatch(/main\(\), or both setup\(\) and loop\(\)/);
    expect(errorOf('int main() { const int k = 1; k = 2; return 0; }')?.message).toMatch(/const/);
    expect(errorOf('int main() { foo(1); return 0; }')?.message).toBe("Unknown function 'foo'");
    expect(errorOf('int f(int a); int main() { f(1, 2); return 0; } int f(int a) { return a; }')?.message).toMatch(/expects 1/);
    const e = errorOf('int main() {\n  int x = 1;\n  x = ;\n}');
    expect(e?.line).toBe(3);
  });

  it('drives pins through the board API', async () => {
    const { board } = await run(`
      int main() {
        pinMode(13, OUTPUT);
        digitalWrite(13, HIGH);
        analogWrite(9, 128);
        servoWrite(6, 45);
        pinMode(2, INPUT_PULLUP);
        return 0;
      }`);
    expect(board.mode[13]).toBe(1);
    expect(board.level[13]).toBe(1);
    expect(board.kind[9]).toBe('pwm');
    expect(board.servoAngle[6]).toBe(45);
    expect(board.mode[2]).toBe(2);
  });

  it('reads analog voltages', async () => {
    const { out } = await run(`int main() { printf("%d %d", analogRead(A0), digitalRead(2)); return 0; }`, (p) => (p === 14 ? 2.5 : p === 2 ? 4.9 : 0));
    expect(out).toBe('512 1');
  });

  it('stops infinite loops when asked', async () => {
    const res = compile('void setup() {} void loop() { while (1) { } }');
    if (!res.ok) throw new Error('compile');
    const rt = new Runtime({ board: new BoardState(), pinVoltage: () => 0, serialOut: () => {}, radio: { send() {}, read: () => 0, available: () => false, connected: () => false } });
    const done = rt.run(res.js, res.entry, () => {});
    setTimeout(() => rt.stop(), 50);
    await done; // resolves instead of hanging
    expect(rt.running).toBe(false);
  });
});

describe('printf', () => {
  it('handles widths and flags', () => {
    expect(formatPrintf('[%5d|%-4d|%05.1f|%x|%c|%s|%%]', [42, 7, 3.14159, 255, 66, 'hi'])).toBe('[   42|7   |003.1|ff|B|hi|%]');
  });
});

describe('circuit solver', () => {
  const part = (id: string, type: Part['type'], props: Record<string, any> = {}): Part => ({ id, type, x: 0, y: 0, rot: 0, props: { ...CATALOG[type].defaults, ...props } });
  const wire = (a: string, b: string): Wire => ({ id: a + b, a, b, color: 'red' });

  it('lights an LED through a resistor from a battery', () => {
    const parts = [part('bat', 'battery', { voltage: 9 }), part('r', 'resistor', { resistance: 470 }), part('led', 'led', { color: 'red' })];
    const wires = [wire('bat:+', 'r:a'), wire('r:b', 'led:anode'), wire('led:cathode', 'bat:-')];
    const res = solveCircuit(parts, wires, new BoardState(), new Map());
    const led = res.parts.get('led')!;
    // (9 - 1.8) / (470 + 15 + 0.3) ≈ 14.8 mA
    expect(led.current!).toBeGreaterThan(0.014);
    expect(led.current!).toBeLessThan(0.0155);
    expect(res.newlyBurnt).toEqual([]);
  });

  it('burns an LED without a resistor and warns', () => {
    const parts = [part('bat', 'battery', { voltage: 9 }), part('led', 'led')];
    const res = solveCircuit(parts, [wire('bat:+', 'led:anode'), wire('led:cathode', 'bat:-')], new BoardState(), new Map());
    expect(res.newlyBurnt).toEqual(['led']);
  });

  it('blocks current through a reversed LED', () => {
    const parts = [part('bat', 'battery'), part('r', 'resistor'), part('led', 'led')];
    const wires = [wire('bat:+', 'r:a'), wire('r:b', 'led:cathode'), wire('led:anode', 'bat:-')];
    const res = solveCircuit(parts, wires, new BoardState(), new Map());
    expect(res.parts.get('led')!.current).toBe(0);
  });

  it('reads a potentiometer voltage divider on A0', () => {
    const parts = [part('board', 'board'), part('pot', 'potentiometer', { position: 0.25 })];
    const wires = [wire('board:5V', 'pot:right'), wire('pot:left', 'board:GND1'), wire('pot:wiper', 'board:A0')];
    const res = solveCircuit(parts, wires, new BoardState(), new Map());
    expect(res.pinVoltage[14]).toBeCloseTo(1.25, 1);
  });

  it('reads a button with INPUT_PULLUP', () => {
    const board = new BoardState();
    board.mode[2] = 2;
    const parts = [part('board', 'board'), part('btn', 'button', { pressed: false })];
    const wires = [wire('board:D2', 'btn:a'), wire('btn:b', 'board:GND2')];
    expect(solveCircuit(parts, wires, board, new Map()).pinVoltage[2]).toBeGreaterThan(4.9);
    parts[1].props.pressed = true;
    expect(solveCircuit(parts, wires, board, new Map()).pinVoltage[2]).toBeLessThan(0.1);
  });

  it('warns about shorting 5V to GND', () => {
    const parts = [part('board', 'board')];
    const res = solveCircuit(parts, [wire('board:5V', 'board:GND1')], new BoardState(), new Map());
    expect(res.warnings.join()).toMatch(/Short circuit/);
  });

  it('powers a temperature sensor and outputs 0.5V + 10mV/°C', () => {
    const parts = [part('board', 'board'), part('t', 'tempSensor', { temperature: 25 })];
    const wires = [wire('t:vcc', 'board:5V'), wire('t:gnd', 'board:GND1'), wire('t:out', 'board:A1')];
    expect(solveCircuit(parts, wires, new BoardState(), new Map()).pinVoltage[15]).toBeCloseTo(0.75, 2);
  });
});

describe('examples', async () => {
  const { EXAMPLES } = await import('../examples');
  for (const ex of EXAMPLES) {
    it(`"${ex.name}" compiles and its circuit solves without warnings`, () => {
      const res = compile(ex.code);
      expect(res.ok ? null : res.errors).toBeNull();
      for (const w of ex.wires) {
        for (const ref of [w.a, w.b]) {
          const [id, pin] = [ref.slice(0, ref.lastIndexOf(':')), ref.slice(ref.lastIndexOf(':') + 1)];
          const part = ex.parts.find((p) => p.id === id);
          expect(part, ref).toBeTruthy();
          expect(CATALOG[part!.type].pins.some((p) => p.name === pin), ref).toBe(true);
        }
      }
      const sim = solveCircuit(ex.parts, ex.wires, new BoardState(), new Map());
      expect(sim.warnings).toEqual([]);
    });
  }
});

describe('display', () => {
  const ascii = (board: BoardState, x0: number, y0: number, w: number, h: number) => {
    const rows: string[] = [];
    for (let y = y0; y < y0 + h; y++) {
      let r = '';
      for (let x = x0; x < x0 + w; x++) r += board.shown[y * 128 + x] ? '#' : '.';
      rows.push(r);
    }
    return rows.join('\n');
  };

  it('draws shapes and text into the frame shown by screenShow()', async () => {
    const { board, error } = await run(`
      int main() {
        char name[] = "Hi";
        screenFillRect(0, 0, 3, 2);
        screenPixel(5, 0);
        screenText(10, 0, name);
        screenText(30, 0, 42);
        screenLine(0, 10, 4, 14);
        screenRect(10, 10, 4, 3);
        screenShow();
        screenClear();                // not shown until the next screenShow()
        printf("%d %d", screenGetPixel(0, 0), SCREEN_WIDTH);
        return 0;
      }`);
    expect(error).toBe('');
    expect(ascii(board, 0, 0, 7, 2)).toBe('###..#.\n###....');
    // "H" is 5 columns: first column of the H at x=10 is fully lit for 7 rows
    for (let y = 0; y < 7; y++) expect(board.shown[y * 128 + 10]).toBe(1);
    expect(ascii(board, 0, 10, 5, 5)).toBe('#....\n.#...\n..#..\n...#.\n....#');
    expect(ascii(board, 10, 10, 4, 3)).toBe('####\n#..#\n####');
    expect(board.draw.every((v) => v === 0)).toBe(true);
  });

  it('INVERT flips pixels and clipping ignores off-screen drawing', async () => {
    const { board, error } = await run(`
      int main() {
        screenFillRect(-5, -5, 8, 7);
        screenFillRect(0, 0, 4, 1, INVERT);
        screenCircle(200, 200, 5);
        screenShow();
        return 0;
      }`);
    expect(error).toBe('');
    expect(ascii(board, 0, 0, 4, 2)).toBe('...#\n###.');
  });

  it('rejects drawing a whole int array as text', () => {
    expect(errorOf('int a[3]; void setup(){ screenText(0,0,a); } void loop(){}')?.message).toMatch(/whole array/);
  });
});

describe('examples', () => {
  it('only read input pins that are wired to something', async () => {
    const { EXAMPLES } = await import('../examples');
    for (const ex of EXAMPLES) {
      const wired = new Set(ex.wires.flatMap((w) => [w.a, w.b]).filter((r) => r.startsWith('board:')).map((r) => r.slice(6)));
      for (const m of ex.code.matchAll(/(?:digitalRead|analogRead)\((A?\d+)\)|pinMode\((A?\d+), INPUT/g)) {
        const p = m[1] ?? m[2];
        const name = p.startsWith('A') ? p : `D${p}`;
        expect(wired.has(name), `${ex.name}: reads ${name} but nothing is wired to it`).toBe(true);
      }
    }
  });
});
