import { CATALOG, Part, PartType, Wire } from './sim/catalog';

export interface Project { name: string; code: string; parts: Part[]; wires: Wire[] }
export interface Example extends Project { description: string }

// Board sits at (260, 300); these helpers give the absolute x of its header pins.
const BOARD: Part = { id: 'board', type: 'board', x: 260, y: 300, rot: 0, props: {} };
const pinX = (n: number) => 410 + (13 - n) * 22;

class Builder {
  parts: Part[] = [{ ...BOARD }];
  wires: Wire[] = [];
  private n = 0;
  add(type: PartType, x: number, y: number, props: Record<string, any> = {}, rot = 0) {
    const id = `${type}${++this.n}`;
    this.parts.push({ id, type, x, y, rot, props: { ...CATALOG[type].defaults, ...props } });
    return id;
  }
  wire(a: string, b: string, color = '#ef4444') {
    this.wires.push({ id: `w${this.wires.length + 1}`, a, b, color });
  }
  /** Pin -> vertical resistor -> LED -> GND, stacked above the board's digital header. */
  led(pin: number, color = 'red', ohms = 220) {
    const cx = pinX(pin);
    const r = this.add('resistor', cx - 40, 230, { resistance: ohms }, 1);
    const led = this.add('led', cx - 14, 110, { color });
    this.wire(`board:D${pin}`, `${r}:b`, '#f97316');
    this.wire(`${r}:a`, `${led}:anode`, '#f97316');
    this.wire(`${led}:cathode`, 'board:GND3', '#1f2937');
    return led;
  }
  build(name: string, description: string, code: string): Example {
    return { name, description, code: code.trim() + '\n', parts: this.parts, wires: this.wires };
  }
}

function blink() {
  const b = new Builder();
  b.led(8, 'red');
  return b.build('Blink', 'The "hello world" of electronics: flash an LED once a second.', `
// Blink: flash an LED on pin 8 and the built-in LED on pin 13.
#define LED_PIN 8

void setup() {
  pinMode(LED_PIN, OUTPUT);
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  digitalWrite(LED_PIN, HIGH);
  digitalWrite(LED_BUILTIN, HIGH);
  Serial.println("LED on");
  delay(500);

  digitalWrite(LED_PIN, LOW);
  digitalWrite(LED_BUILTIN, LOW);
  Serial.println("LED off");
  delay(500);
}`);
}

function fade() {
  const b = new Builder();
  b.led(9, 'blue');
  return b.build('Fade (PWM)', 'Smoothly brighten and dim an LED with analogWrite on a PWM pin.', `
// Fade an LED using PWM (pulse-width modulation).
// Only pins marked ~ (3, 5, 6, 9, 10, 11) support analogWrite.
const int LED = 9;
int brightness = 0;
int step = 5;

void setup() {
  pinMode(LED, OUTPUT);
}

void loop() {
  analogWrite(LED, brightness);
  brightness = brightness + step;
  if (brightness <= 0 || brightness >= 255) {
    step = -step;   // reverse direction at the ends
  }
  delay(20);
}`);
}

function button() {
  const b = new Builder();
  b.led(8, 'green');
  const btn = b.add('button', pinX(2) - 25, 160);
  b.wire('board:D2', `${btn}:b`, '#3b82f6');
  b.wire(`${btn}:a`, 'board:GND3', '#1f2937');
  return b.build('Button toggles LED', 'Read a push button with the internal pull-up resistor and toggle an LED.', `
// Press the button (hold the mouse on the red cap) to toggle the LED.
// INPUT_PULLUP keeps the pin HIGH; pressing the button connects it to GND (LOW).
#define BUTTON 2
#define LED 8

int ledOn = 0;
int lastState = HIGH;

void setup() {
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(LED, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int state = digitalRead(BUTTON);
  if (state == LOW && lastState == HIGH) {   // just pressed
    ledOn = !ledOn;
    digitalWrite(LED, ledOn);
    printf("Button pressed, LED is now %s\\n", ledOn ? "ON" : "OFF");
  }
  lastState = state;
  delay(10);  // simple debounce
}`);
}

function nightLight() {
  const b = new Builder();
  b.led(9, 'yellow');
  const ldr = b.add('ldr', 430, 610, { light: 0.7 }, 2); // pins at (458,610) and (442,610)
  const r = b.add('resistor', 500, 640, { resistance: 10000 });
  b.wire('board:5V', `${ldr}:b`, '#ef4444');
  b.wire(`${ldr}:a`, 'board:A0', '#22c55e');
  b.wire('board:A0', `${r}:a`, '#22c55e');
  b.wire(`${r}:b`, 'board:GND2', '#1f2937');
  return b.build('Night light (LDR)', 'A light sensor in a voltage divider: the LED gets brighter as it gets darker.', `
// Night light: drag the "Light level" slider of the sensor (select it first).
// LDR + 10k resistor form a voltage divider: more light -> higher voltage on A0.
const int SENSOR = A0;
const int LED = 9;

void setup() {
  Serial.begin(9600);
  pinMode(LED, OUTPUT);
}

void loop() {
  int light = analogRead(SENSOR);              // 0..1023
  int brightness = map(light, 0, 1023, 255, 0); // darker -> brighter
  brightness = constrain(brightness, 0, 255);
  analogWrite(LED, brightness);

  float volts = light * 5.0 / 1023;
  printf("light=%4d  (%.2f V)  led=%3d\\n", light, volts, brightness);
  delay(200);
}`);
}

function thermometer() {
  const b = new Builder();
  const t = b.add('tempSensor', 440, 600, { temperature: 24 }, 2); // vcc 480, out 465, gnd 450
  b.wire('board:5V', `${t}:vcc`, '#ef4444');
  b.wire(`${t}:out`, 'board:A1', '#22c55e');
  b.wire(`${t}:gnd`, 'board:GND1', '#1f2937');
  b.led(8, 'red');
  b.led(6, 'blue');
  return b.build('Thermometer', 'Read an analog temperature sensor, print °C/°F and light a red or blue LED.', `
// Thermometer: select the sensor and drag its temperature slider.
// The sensor outputs 0.5 V at 0 °C and 10 mV more per °C.
#define HOT_LED 8
#define COLD_LED 6

float readCelsius(int pin) {
  int raw = analogRead(pin);
  float volts = raw * (5.0 / 1023.0);
  return (volts - 0.5) * 100.0;
}

float toFahrenheit(float c) {
  return c * 9.0 / 5.0 + 32.0;
}

void setup() {
  Serial.begin(9600);
  pinMode(HOT_LED, OUTPUT);
  pinMode(COLD_LED, OUTPUT);
}

void loop() {
  float c = readCelsius(A1);
  printf("Temperature: %.1f C / %.1f F\\n", c, toFahrenheit(c));
  digitalWrite(HOT_LED, c > 30);
  digitalWrite(COLD_LED, c < 10);
  delay(500);
}`);
}

function knobServo() {
  const b = new Builder();
  const pot = b.add('potentiometer', 430, 610, { position: 0.5 }, 2); // left 480, wiper 460, right 440
  b.wire('board:5V', `${pot}:right`, '#ef4444');
  b.wire(`${pot}:wiper`, 'board:A0', '#22c55e');
  b.wire(`${pot}:left`, 'board:GND1', '#1f2937');
  const servo = b.add('servo', 790, 370);
  b.wire('board:GND2', `${servo}:gnd`, '#7c4a1e');
  b.wire('board:5V', `${servo}:vcc`, '#ef4444');
  b.wire('board:D9', `${servo}:sig`, '#f97316');
  return b.build('Knob controls servo', 'Turn a potentiometer (drag its knob up/down) to steer a servo motor.', `
// Drag the potentiometer knob up/down to move the servo.
void setup() {
  Serial.begin(9600);
}

void loop() {
  int value = analogRead(A0);              // 0..1023
  int angle = map(value, 0, 1023, 0, 180); // 0..180 degrees
  servoWrite(9, angle);
  printf("pot=%d angle=%d\\n", value, angle);
  delay(50);
}`);
}

function melody() {
  const b = new Builder();
  const bz = b.add('buzzer', pinX(8) - 17, 180);
  b.wire('board:D8', `${bz}:+`, '#f97316');
  b.wire(`${bz}:-`, 'board:GND3', '#1f2937');
  return b.build('Melody (tone)', 'Play a tune on a buzzer using arrays and tone(). Turn your sound on!', `
// Play a melody with tone(pin, frequency). Uses arrays and a for loop.
#define BUZZER 8

int notes[] = { 262, 294, 330, 262, 262, 294, 330, 262, 330, 349, 392, 0, 330, 349, 392 };
int beats[] = {   1,   1,   1,   1,   1,   1,   1,   1,   1,   1,   2, 1,   1,   1,   2 };

void setup() {
  Serial.begin(9600);
  int count = sizeof(notes) / sizeof(notes[0]);
  for (int i = 0; i < count; i++) {
    int ms = beats[i] * 250;
    if (notes[i] == 0) {
      noTone(BUZZER);
    } else {
      tone(BUZZER, notes[i]);
      printf("note %2d: %d Hz\\n", i + 1, notes[i]);
    }
    delay(ms);
    noTone(BUZZER);
    delay(40);
  }
  Serial.println("Done!");
}

void loop() {
}`);
}

function binaryCounter() {
  const b = new Builder();
  for (const pin of [8, 6, 4, 2]) b.led(pin, 'green');
  return b.build('Binary counter (pure C)', 'Plain C with main(): count 0-15 in binary on four LEDs using bitwise operators.', `
// A plain C program with main() instead of setup()/loop().
// The four LEDs show the bits of a counter: pins 8, 6, 4, 2 = bits 3, 2, 1, 0.
#include <stdio.h>

const int pins[4] = { 2, 4, 6, 8 };

void showBinary(int value) {
  for (int bit = 0; bit < 4; bit++) {
    digitalWrite(pins[bit], (value >> bit) & 1);
  }
}

int main(void) {
  for (int i = 0; i < 4; i++) {
    pinMode(pins[i], OUTPUT);
  }
  while (1) {
    for (int n = 0; n < 16; n++) {
      showBinary(n);
      printf("%2d = %d%d%d%d\\n", n, (n >> 3) & 1, (n >> 2) & 1, (n >> 1) & 1, n & 1);
      delay(400);
    }
  }
  return 0;
}`);
}

function batteryCircuit() {
  const b = new Builder();
  const bat = b.add('battery', 60, 60, { voltage: 9 });
  const sw = b.add('switch', 160, 40);
  const r = b.add('resistor', 260, 50, { resistance: 470 });
  const led = b.add('led', 380, 20, { color: 'red' });
  b.wire(`${bat}:+`, `${sw}:a`, '#ef4444');
  b.wire(`${sw}:b`, `${r}:a`, '#ef4444');
  b.wire(`${r}:b`, `${led}:anode`, '#ef4444');
  b.wire(`${led}:cathode`, `${bat}:-`, '#1f2937');
  const bat2 = b.add('battery', 60, 620, { voltage: 3 });
  const sw2 = b.add('switch', 160, 600);
  const motor = b.add('motor', 160, 680);
  b.wire(`${bat2}:+`, `${sw2}:a`, '#ef4444');
  b.wire(`${sw2}:b`, `${motor}:a`, '#ef4444');
  b.wire(`${motor}:b`, `${bat2}:-`, '#1f2937');
  return b.build('Battery circuits (no code)', 'Circuits work even without a program. Click the switches! Try removing the resistor to see what happens.', `
// These circuits don't need any code - they're powered by batteries.
// Click a switch to turn it on. Try changing the resistor or battery voltage
// in the inspector, or delete the resistor and wire the LED directly (it burns!).
int main() {
  printf("No code needed for battery circuits.\\n");
  return 0;
}`);
}

function remoteController() {
  const b = new Builder();
  const pot = b.add('potentiometer', 430, 610, { position: 0.5 }, 2);
  b.wire('board:5V', `${pot}:right`, '#ef4444');
  b.wire(`${pot}:wiper`, 'board:A0', '#22c55e');
  b.wire(`${pot}:left`, 'board:GND1', '#1f2937');
  const btn = b.add('button', pinX(2) - 25, 160);
  b.wire('board:D2', `${btn}:b`, '#3b82f6');
  b.wire(`${btn}:a`, 'board:GND3', '#1f2937');
  b.led(8, 'green');
  return b.build('Remote: controller (sender)', 'Computer 1 of 2. Sends the knob position and button over the network. Join the same room on both computers.', `
// REMOTE CONTROLLER - run this on computer #1.
// Open the "Radio" tab and join the same room on both computers,
// then run "Remote: receiver" on computer #2.
//
//   radioSend(id, value)  sends a number on channel 'id' to every other board in the room.
#define KNOB_CHANNEL 1
#define BUTTON_CHANNEL 2

void setup() {
  pinMode(2, INPUT_PULLUP);
  pinMode(8, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  int knob = analogRead(A0);
  int pressed = digitalRead(2) == LOW;

  radioSend(KNOB_CHANNEL, knob);
  radioSend(BUTTON_CHANNEL, pressed);

  digitalWrite(8, radioConnected());   // green LED = another board is listening
  printf("sent knob=%d button=%d\\n", knob, pressed);
  delay(50);
}`);
}

function remoteReceiver() {
  const b = new Builder();
  const servo = b.add('servo', 790, 370);
  b.wire('board:GND2', `${servo}:gnd`, '#7c4a1e');
  b.wire('board:5V', `${servo}:vcc`, '#ef4444');
  b.wire('board:D9', `${servo}:sig`, '#f97316');
  b.led(8, 'red');
  const bz = b.add('buzzer', pinX(5) - 17, 180);
  b.wire('board:D5', `${bz}:+`, '#f97316');
  b.wire(`${bz}:-`, 'board:GND3', '#1f2937');
  return b.build('Remote: receiver', 'Computer 2 of 2. Moves a servo and lights an LED from values sent by the controller.', `
// REMOTE RECEIVER - run this on computer #2 (same Radio room as the controller).
//
//   radioAvailable(id)  1 if a new value arrived on channel 'id'
//   radioRead(id)       the latest value received on channel 'id'
#define KNOB_CHANNEL 1
#define BUTTON_CHANNEL 2

void setup() {
  pinMode(8, OUTPUT);
  Serial.begin(9600);
  Serial.println("Waiting for the controller...");
}

void loop() {
  if (radioAvailable(KNOB_CHANNEL)) {
    int knob = radioRead(KNOB_CHANNEL);
    int angle = map(knob, 0, 1023, 0, 180);
    servoWrite(9, angle);
    printf("knob=%d -> servo %d deg\\n", knob, angle);
  }
  if (radioAvailable(BUTTON_CHANNEL)) {
    int pressed = radioRead(BUTTON_CHANNEL);
    digitalWrite(8, pressed);
    if (pressed) tone(5, 880); else noTone(5);
  }
  delay(10);
}`);
}

function robotController() {
  const b = new Builder();
  const pot1 = b.add('potentiometer', 430, 610, { position: 0.5 }, 2); // wiper 460 = A0
  b.wire('board:5V', `${pot1}:right`, '#ef4444');
  b.wire(`${pot1}:wiper`, 'board:A0', '#22c55e');
  b.wire(`${pot1}:left`, 'board:GND1', '#1f2937');
  const pot2 = b.add('potentiometer', 540, 610, { position: 0.5 }, 2); // wiper 570
  b.wire('board:5V', `${pot2}:right`, '#ef4444');
  b.wire(`${pot2}:wiper`, 'board:A1', '#3b82f6');
  b.wire(`${pot2}:left`, 'board:GND2', '#1f2937');
  const btn = b.add('button', 780, 190);
  b.wire('board:D2', `${btn}:a`, '#a855f7');
  b.wire(`${btn}:b`, 'board:GND3', '#1f2937');
  const sw = b.add('switch', 775, 90);
  b.wire('board:D4', `${sw}:a`, '#eab308');
  b.wire(`${sw}:b`, 'board:GND3', '#1f2937');
  b.led(8, 'green');
  return b.build('Robot arm: controller', 'Computer 1 of 2. Two knobs steer the shoulder and elbow, the button grabs, and the switch turns on Autopilot. Pair with "Robot arm: robot".', `
// ROBOT ARM REMOTE CONTROL - run this on computer #1.
// Join the same room in the Radio tab on both computers, then run
// "Robot arm: robot" on computer #2.
//
//   knob 1 (A0) -> shoulder     knob 2 (A1) -> elbow
//   button (D2) -> grab         switch (D4) -> autopilot dance
#define SHOULDER 1
#define ELBOW    2
#define CLAW     3

void setup() {
  pinMode(2, INPUT_PULLUP);   // button
  pinMode(4, INPUT_PULLUP);   // autopilot switch
  pinMode(8, OUTPUT);         // "link" LED
  Serial.begin(9600);
}

void loop() {
  int shoulder, elbow, claw;

  if (digitalRead(4) == LOW) {
    // Autopilot: smooth wave motion, grabbing every second.
    float t = millis() / 1000.0;
    shoulder = 90 + 45 * sin(t * 1.3);
    elbow    = 90 + 60 * sin(t * 2.6 + 1.0);
    claw     = ((int)t % 2 == 0) ? 180 : 0;
  } else {
    shoulder = map(analogRead(A0), 0, 1023, 10, 170);
    elbow    = map(analogRead(A1), 0, 1023, 10, 170);
    claw     = digitalRead(2) == LOW ? 180 : 0;
  }

  radioSend(SHOULDER, shoulder);
  radioSend(ELBOW, elbow);
  radioSend(CLAW, claw);

  digitalWrite(8, radioConnected());   // green = robot is listening
  delay(30);
}`);
}

function robotArm() {
  const b = new Builder();
  const arm = b.add('robotArm', 770, 330);
  b.wire('board:GND2', `${arm}:gnd`, '#7c4a1e');
  b.wire('board:5V', `${arm}:vcc`, '#ef4444');
  b.wire('board:D9', `${arm}:shoulder`, '#f97316');
  b.wire('board:D10', `${arm}:elbow`, '#eab308');
  b.wire('board:D11', `${arm}:claw`, '#22c55e');
  b.led(8, 'blue');
  const bz = b.add('buzzer', pinX(5) - 17, 180);
  b.wire('board:D5', `${bz}:+`, '#f97316');
  b.wire(`${bz}:-`, 'board:GND3', '#1f2937');
  return b.build('Robot arm: robot', 'Computer 2 of 2. A 3-joint robot arm that obeys the controller over the network, and beeps when it grabs.', `
// ROBOT ARM - run this on computer #2, in the same Radio room as the controller.
// Each joint of the arm is a servo:
//   D9 = shoulder, D10 = elbow, D11 = gripper (0 open, 180 closed)
#define SHOULDER 1
#define ELBOW    2
#define CLAW     3

int gripping = 0;

void setup() {
  pinMode(8, OUTPUT);
  servoWrite(9, 90);     // start standing up straight
  servoWrite(10, 90);
  servoWrite(11, 0);     // gripper open
  Serial.begin(9600);
  Serial.println("Robot ready. Waiting for the controller...");
}

void loop() {
  if (radioAvailable(SHOULDER)) servoWrite(9, radioRead(SHOULDER));
  if (radioAvailable(ELBOW))    servoWrite(10, radioRead(ELBOW));
  if (radioAvailable(CLAW)) {
    int claw = radioRead(CLAW);
    servoWrite(11, claw);
    if (claw > 90 && !gripping) {
      tone(5, 1400, 60);           // beep on grab
      Serial.println("Grab!");
    }
    gripping = claw > 90;
  }
  digitalWrite(8, radioConnected());   // blue eye = controller connected
  delay(10);
}`);
}

export const EXAMPLES: Example[] = [
  blink(), fade(), button(), nightLight(), thermometer(), knobServo(), melody(), binaryCounter(), batteryCircuit(), remoteController(), remoteReceiver(), robotController(), robotArm(),
];

export const blankProject = (): Project => ({
  name: 'Untitled project',
  parts: [{ ...BOARD }],
  wires: [],
  code: `// Write C code for the Core-1 board.
// setup() runs once, then loop() runs forever.
// (Or write a plain int main(void) { ... } instead.)

void setup() {
  Serial.begin(9600);
  pinMode(LED_BUILTIN, OUTPUT);
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(1000);
  digitalWrite(LED_BUILTIN, LOW);
  delay(1000);
}
`,
});
