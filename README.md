# CircuitForge — virtual electronics lab

Build circuits around a programmable microcontroller board, program it in **C**, and link
boards running on **different computers** over the network (controller ↔ receiver).

- **Frontend:** React + TypeScript (Vite), CodeMirror editor, SVG workbench
- **Backend:** Node.js + Express (project storage API) + WebSocket radio hub (`ws`)

## Quick start

```bash
npm run install:all   # installs root, server and client dependencies
npm run dev           # server on :3001, client on :5173
```

Open http://localhost:5173.

Production build, served by Express on a single port:

```bash
npm start             # builds the client, then serves everything on http://localhost:3001
```

## What's in the box

**Parts:** Core-1 board (14 digital pins with PWM on 3/5/6/9/10/11, A0–A5, 5V, 3V3, GND,
built-in LED on 13, radio), battery, resistor, LED (5 colours), diode, push button,
toggle switch, potentiometer, joystick, light sensor (LDR), temperature sensor, servo, DC motor, buzzer,
a 3-joint robot arm (with a block it can pick up and put down), and a 128×64 OLED display.

**Screen and games.** Wire the display to A4 (SDA) and A5 (SCL), draw with `screenText`,
`screenFillRect`, `screenLine`, `screenCircle` and friends, then call `screenShow()` to put the
frame on screen. The examples include Pong, Snake, two-computer Pong over the radio, and a
pick-and-place robot whose screen shows its plan step by step. While a program runs, the arrow
keys / WASD steer the joystick and Space presses it.

**Real circuit simulation.** A DC nodal-analysis solver computes every voltage and current, so:
- an LED with no resistor burns out, and a reversed LED stays dark
- voltage dividers, pull-ups and sensors give realistic `analogRead` values
- shorts and pin overcurrent (> 40 mA) raise warnings
- battery-only circuits work with no code at all

**C compiler.** Your C is compiled to JavaScript in the browser and run against the
simulated board. It supports types, arrays (multi-dimensional, with bounds checking),
functions, recursion, all control flow, `#define`, `printf`, and either `setup()`/`loop()`
or `int main(void)`. Pointers and structs are not supported. See the **Reference** tab in
the app for the full API.

**Editing:** drag parts from the left, click pin → pin to wire, `R` rotates, `Delete`
removes, `Ctrl/Cmd+Z` undoes, `Ctrl/Cmd+Enter` runs, `Ctrl/Cmd+S` saves to the server.
Hold the mouse on a button to press it, click a switch to flip it, and drag a knob up or down.

## Linking two computers (controller → receiver)

1. Run the app on one machine (`npm run dev`). Both servers listen on your LAN.
2. On the second computer (same network), open `http://<first-computer-IP>:5173`.
   The **Radio** tab lists this machine's addresses.
3. On both computers, open **Radio**, enter the same room name, and click **Join room**.
4. Load **Remote: controller** on one and **Remote: receiver** on the other, then press **Run** on both.
   Turning the knob on the controller moves the servo on the receiver.

The radio API in C:

```c
radioSend(channel, value);      // send to every other board in the room
int v = radioRead(channel);     // latest value received on that channel
if (radioAvailable(channel))    // 1 if a new value arrived since the last read
radioConnected();               // 1 if another board is in the room
```

You can also test with two browser tabs on one computer.

## Deploying to Vercel

`vercel.json` deploys the app as one project with two [Services](https://vercel.com/docs/services) (beta):
`client` (the Vite build) serves the site, and `server` (Express) handles `/api/*` and the `/ws` radio WebSocket.

On Vercel, several server instances run at once and none keeps memory or disk between requests,
so radio rooms and saved projects use **Redis** (Upstash, from the Vercel Marketplace). The server
picks it up from `REDIS_URL`. Without `REDIS_URL`, as in local development, it keeps rooms in memory
and saves projects to `server/data/projects.json`.

To run the server locally against the project's Redis: `vercel env pull`, then
`node --env-file=../.env.local src/index.js` in `server/`.

## Project layout

```
server/src/index.js        Express API (/api/projects, /api/network) + WebSocket radio hub (/ws)
server/src/store.js        project storage + room messaging: Redis, or in-memory/file locally
client/src/lang/           C compiler (lexer, parser, type-checking code generator) + tests
client/src/sim/            parts catalog, circuit solver, board state, runtime, audio
client/src/net/radio.ts    WebSocket radio client
client/src/ui/             workbench, part drawings, panels, editor
client/src/examples.ts     ready-made example projects (LEDs, sensors, radio, robot arm, games)
```

Run the tests with `npm test`.
