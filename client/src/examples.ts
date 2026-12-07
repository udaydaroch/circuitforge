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

/** Screen below the board: GND, VCC (5V), SCL → A5, SDA → A4. */
function addScreen(b: Builder, x = 470, y = 620) {
  const scr = b.add('screen', x, y);
  b.wire('board:GND2', `${scr}:gnd`, '#1f2937');
  b.wire('board:5V', `${scr}:vcc`, '#ef4444');
  b.wire('board:A5', `${scr}:scl`, '#3b82f6');
  b.wire('board:A4', `${scr}:sda`, '#22c55e');
  return scr;
}

/** Joystick to the lower left: X → A0, Y → A1, SW → A2 (used as a digital input). */
function addJoystick(b: Builder) {
  const js = b.add('joystick', 230, 620);
  b.wire('board:GND1', `${js}:gnd`, '#1f2937');
  b.wire('board:5V', `${js}:vcc`, '#ef4444');
  b.wire('board:A0', `${js}:vrx`, '#a855f7');
  b.wire('board:A1', `${js}:vry`, '#eab308');
  b.wire('board:A2', `${js}:sw`, '#f97316');
  return js;
}

function addBuzzer(b: Builder, pin = 5) {
  const bz = b.add('buzzer', pinX(pin) - 17, 180);
  b.wire(`board:D${pin}`, `${bz}:+`, '#f97316');
  b.wire(`${bz}:-`, 'board:GND3', '#1f2937');
}

function pickAndPlace() {
  const b = new Builder();
  const arm = b.add('robotArm', 770, 330);
  b.wire('board:GND2', `${arm}:gnd`, '#7c4a1e');
  b.wire('board:5V', `${arm}:vcc`, '#ef4444');
  b.wire('board:D9', `${arm}:shoulder`, '#f97316');
  b.wire('board:D10', `${arm}:elbow`, '#eab308');
  b.wire('board:D11', `${arm}:claw`, '#22c55e');
  addScreen(b, 780, 580);
  addBuzzer(b);
  return b.build('Pick & place robot', 'A robot arm moves a block between shelf A and table B, forever. The screen shows its program and which step it is on.', `
// PICK & PLACE ROBOT
// The arm carries a block from shelf A to table B, then back again, forever.
// The screen shows the robot's plan and the step it is working on.
//
//   D9 = shoulder   D10 = elbow   D11 = gripper (0 open, 180 closed)
//   Screen: SDA -> A4, SCL -> A5     Buzzer: D5
#define SHOULDER 9
#define ELBOW    10
#define CLAW     11

// Arm poses (shoulder, elbow), measured by hand:
#define A_ABOVE_S  80
#define A_ABOVE_E  40
#define A_S        80     // gripper right at the block on shelf A
#define A_E        25
#define B_ABOVE_S 118
#define B_ABOVE_E 176
#define B_S       136     // gripper right at the block on table B
#define B_E       180

String planAB[4] = {"Reach shelf A", "Grab the block", "Carry it to B", "Put it down"};
String planBA[4] = {"Reach table B", "Grab the block", "Carry it to A", "Put it down"};

int shoulder = 90, elbow = 90;   // where the arm is right now
int step = 0;                    // which step of the plan we're on
int goingToB = 1;                // 1 = moving A -> B, 0 = moving B -> A
int delivered = 0;               // blocks moved so far

void drawScreen(int progress) {
  screenClear();
  screenText(2, 2, "PICK&PLACE BOT");
  screenText(110, 2, delivered);
  screenFillRect(0, 0, 128, 11, INVERT);          // header bar

  for (int i = 0; i < 4; i++) {
    int y = 14 + i * 10;
    if (goingToB) screenText(14, y, planAB[i]);
    else          screenText(14, y, planBA[i]);
    if (i < step)  screenText(2, y, "+");             // done
    if (i == step) screenFillRect(0, y - 1, 128, 9, INVERT);
  }

  screenRect(0, 55, 128, 9);                       // progress of this step
  screenFillRect(2, 57, progress * 124 / 100, 5);
  screenShow();
}

// Glide smoothly to a pose, updating the screen as we go.
void moveTo(int s, int e, int ms) {
  int s0 = shoulder, e0 = elbow;
  int n = ms / 20;
  for (int i = 1; i <= n; i++) {
    shoulder = s0 + (s - s0) * i / n;
    elbow    = e0 + (e - e0) * i / n;
    servoWrite(SHOULDER, shoulder);
    servoWrite(ELBOW, elbow);
    drawScreen(i * 100 / n);
    delay(20);
  }
}

void gripper(int close) {
  for (int i = 1; i <= 10; i++) {
    servoWrite(CLAW, close ? i * 18 : 180 - i * 18);
    drawScreen(i * 10);
    delay(50);
  }
}

void setup() {
  servoWrite(SHOULDER, 90);
  servoWrite(ELBOW, 90);
  servoWrite(CLAW, 0);
  Serial.begin(9600);
  Serial.println("Pick & place robot starting...");
  drawScreen(0);
  delay(800);
}

void loop() {
  step = 0;                                             // 1. reach the block
  Serial.println(goingToB ? "Reaching shelf A" : "Reaching table B");
  if (goingToB) { moveTo(A_ABOVE_S, A_ABOVE_E, 1200); moveTo(A_S, A_E, 700); }
  else          { moveTo(B_ABOVE_S, B_ABOVE_E, 1200); moveTo(B_S, B_E, 700); }

  step = 1;                                             // 2. grab it
  gripper(1);
  tone(5, 1400, 60);

  step = 2;                                             // 3. carry it over
  if (goingToB) moveTo(A_ABOVE_S, A_ABOVE_E, 600);
  else          moveTo(B_ABOVE_S, B_ABOVE_E, 600);
  moveTo(90, 90, 1000);                                 // lift it high
  if (goingToB) { moveTo(B_ABOVE_S, B_ABOVE_E, 1000); moveTo(B_S, B_E, 700); }
  else          { moveTo(A_ABOVE_S, A_ABOVE_E, 1000); moveTo(A_S, A_E, 700); }

  step = 3;                                             // 4. put it down
  gripper(0);
  delivered++;
  tone(5, 900, 80);
  Serial.print("Delivered! Total: ");
  Serial.println(delivered);
  if (goingToB) moveTo(B_ABOVE_S, B_ABOVE_E, 600);
  else          moveTo(A_ABOVE_S, A_ABOVE_E, 600);

  step = 4;                                             // all done, swap direction
  drawScreen(100);
  delay(600);
  goingToB = !goingToB;
}`);
}

function pong() {
  const b = new Builder();
  addScreen(b);
  addJoystick(b);
  addBuzzer(b);
  return b.build('Pong (screen + joystick)', 'Classic Pong on the OLED screen. Move your paddle with the joystick (or the arrow keys) and beat the computer.', `
// PONG on the screen.
// Joystick Y (A1) moves your paddle on the left. Arrow keys / W S work too.
// The computer plays the right paddle. First to 5 wins; press the stick (A2) or Space to play again.
#define PADDLE 16

float bx = 64, by = 32;     // ball position
float vx = 1.5, vy = 0.8;   // ball speed
int me = 0, cpu = 0;        // scores
int py = 24, cy = 24;       // paddle tops

void serve(int dir) {
  bx = 64; by = random(16, 48);
  vx = 1.5 * dir; vy = random(-10, 11) / 10.0;
}

void setup() {
  pinMode(A2, INPUT_PULLUP);
  serve(1);
}

void loop() {
  if (me == 5 || cpu == 5) {                     // game over screen
    screenClear();
    screenTextSize(2);
    screenText(10, 14, me == 5 ? "YOU WIN!" : "CPU WINS");
    screenTextSize(1);
    screenText(16, 44, "press the stick");
    screenShow();
    if (digitalRead(A2) == LOW) { me = 0; cpu = 0; serve(1); }
    delay(30);
    return;
  }

  // Your paddle: joystick is 0 (up) .. 1023 (down), ~512 in the middle.
  py = constrain(py + (analogRead(A1) - 512) / 110, 0, 64 - PADDLE);
  // Computer paddle chases the ball, a little slower than the ball can move.
  if (cy + PADDLE / 2 < by - 2) cy++;
  else if (cy + PADDLE / 2 > by + 2) cy--;

  bx += vx; by += vy;
  if (by < 1)  { by = 1;  vy = -vy; tone(5, 500, 15); }
  if (by > 62) { by = 62; vy = -vy; tone(5, 500, 15); }
  if (vx < 0 && bx <= 7 && bx >= 3 && by >= py - 1 && by <= py + PADDLE) {
    vx = min(-vx * 1.08, 4.0);
    vy = (by - (py + PADDLE / 2)) / 4.0;         // edges of the paddle angle the ball
    tone(5, 880, 25);
  }
  if (vx > 0 && bx >= 120 && bx <= 124 && by >= cy - 1 && by <= cy + PADDLE) {
    vx = -min(vx * 1.08, 4.0);
    tone(5, 880, 25);
  }
  if (bx < 0)   { cpu++; tone(5, 200, 200); serve(1); }
  if (bx > 127) { me++;  tone(5, 1200, 200); serve(-1); }

  screenClear();
  for (int y = 0; y < 64; y += 6) screenLine(64, y, 64, y + 2);   // the net
  screenText(52, 2, me);
  screenText(72, 2, cpu);
  screenFillRect(3, py, 3, PADDLE);
  screenFillRect(122, cy, 3, PADDLE);
  screenFillRect(bx - 1, by - 1, 3, 3);
  screenShow();
  delay(16);
}`);
}

function snake() {
  const b = new Builder();
  addScreen(b);
  addJoystick(b);
  addBuzzer(b);
  return b.build('Snake (screen + joystick)', 'Snake on the OLED screen. Steer with the joystick or the arrow keys, eat the food, don\'t hit the walls or yourself.', `
// SNAKE on the screen.
// Steer with the joystick (A0 = X, A1 = Y) or the arrow keys / WASD.
// Eat the food to grow. Press the stick (A2) or Space to restart.
#define W 32          // grid is 32 x 14 cells of 4x4 pixels
#define H 14
#define TOP 8         // the grid starts below the score line

int sx[448], sy[448];  // snake body, head first
int len, dir, nextDir, fx, fy, score, best = 0, alive;
unsigned long lastStep = 0;

int onSnake(int x, int y) {
  for (int i = 0; i < len; i++) if (sx[i] == x && sy[i] == y) return 1;
  return 0;
}

void placeFood() {
  do { fx = random(W); fy = random(H); } while (onSnake(fx, fy));
}

void newGame() {
  len = 4;
  for (int i = 0; i < len; i++) { sx[i] = 10 - i; sy[i] = 7; }
  dir = 0; nextDir = 0;            // 0 right, 1 down, 2 left, 3 up
  score = 0; alive = 1;
  placeFood();
}

void setup() {
  pinMode(A2, INPUT_PULLUP);
  newGame();
}

void readStick() {
  int jx = analogRead(A0), jy = analogRead(A1);
  if (jx < 300 && dir != 0) nextDir = 2;          // can't turn straight back
  else if (jx > 700 && dir != 2) nextDir = 0;
  else if (jy < 300 && dir != 1) nextDir = 3;
  else if (jy > 700 && dir != 3) nextDir = 1;
}

void draw() {
  screenClear();
  screenText(0, 0, "SNAKE");
  screenText(46, 0, "score");
  screenText(80, 0, score);
  screenText(98, 0, "hi");
  screenText(112, 0, best);
  screenRect(0, TOP - 1, 128, H * 4 + 2);
  screenFillCircle(fx * 4 + 1, TOP + fy * 4 + 1, 1);
  for (int i = 0; i < len; i++) screenFillRect(sx[i] * 4, TOP + sy[i] * 4, 3, 3);
  if (!alive) {
    screenFillRect(14, 22, 100, 22, BLACK);
    screenRect(14, 22, 100, 22);
    screenText(37, 26, "GAME OVER");
    screenText(22, 35, "press the stick");
  }
  screenShow();
}

void loop() {
  readStick();
  if (!alive) {
    if (digitalRead(A2) == LOW) newGame();
    delay(20);
    return;
  }
  if (millis() - lastStep < 110) { delay(5); return; }
  lastStep = millis();

  dir = nextDir;
  int nx = sx[0], ny = sy[0];
  if (dir == 0) nx++; else if (dir == 1) ny++; else if (dir == 2) nx--; else ny--;

  if (nx < 0 || nx >= W || ny < 0 || ny >= H || onSnake(nx, ny)) {
    alive = 0;
    if (score > best) best = score;
    tone(5, 150, 400);
    draw();
    return;
  }
  int grow = (nx == fx && ny == fy);
  if (grow) { len++; score++; tone(5, 1500, 40); }
  for (int i = len - 1; i > 0; i--) { sx[i] = sx[i - 1]; sy[i] = sy[i - 1]; }
  sx[0] = nx; sy[0] = ny;
  if (grow) placeFood();
  draw();
}`);
}

const PONG2_SHARED = `
#define PADDLE 16
// Radio channels
#define CH_LEFT   1   // left paddle (player 1)
#define CH_RIGHT  2   // right paddle (player 2)
#define CH_BX     3   // ball x
#define CH_BY     4   // ball y
#define CH_SL     5   // left score
#define CH_SR     6   // right score

void drawCourt(int lp, int rp, int bx, int by, int sl, int sr, int waiting) {
  screenClear();
  for (int y = 0; y < 64; y += 6) screenLine(64, y, 64, y + 2);
  screenText(52, 2, sl);
  screenText(72, 2, sr);
  screenFillRect(3, lp, 3, PADDLE);
  screenFillRect(122, rp, 3, PADDLE);
  if (waiting) {
    screenFillRect(14, 22, 100, 20, BLACK);
    screenRect(14, 22, 100, 20);
    screenText(20, 28, "waiting for P2..");
  } else screenFillRect(bx - 1, by - 1, 3, 3);
  screenShow();
}`;

function pongPlayer1() {
  const b = new Builder();
  addScreen(b);
  addJoystick(b);
  addBuzzer(b);
  return b.build('Pong 2-player: player 1', 'Computer 1 of 2. Two-computer Pong over the radio: this board runs the ball and plays the left paddle. Join the same Radio room as player 2.', `
// PONG FOR TWO COMPUTERS - player 1 (left paddle). Run "Pong 2-player: player 2"
// on the other computer, in the same Radio room. This board runs the ball and the
// score and radios them over; player 2 sends back their paddle position.
// Joystick Y (A1) or the arrow keys move your paddle.
` + PONG2_SHARED + `

float bx = 64, by = 32, vx = 1.6, vy = 0.8;
int lp = 24, sl = 0, sr = 0;

void serve(int dir) {
  bx = 64; by = random(16, 48);
  vx = 1.6 * dir; vy = random(-10, 11) / 10.0;
}

void setup() { serve(1); }

void loop() {
  lp = constrain(lp + (analogRead(A1) - 512) / 110, 0, 64 - PADDLE);
  int rp = radioRead(CH_RIGHT);
  int waiting = !radioConnected();

  if (!waiting) {
    bx += vx; by += vy;
    if (by < 1)  { by = 1;  vy = -vy; }
    if (by > 62) { by = 62; vy = -vy; }
    if (vx < 0 && bx <= 7 && bx >= 3 && by >= lp - 1 && by <= lp + PADDLE) {
      vx = min(-vx * 1.06, 4.0); vy = (by - (lp + PADDLE / 2)) / 4.0; tone(5, 880, 25);
    }
    if (vx > 0 && bx >= 120 && bx <= 124 && by >= rp - 1 && by <= rp + PADDLE) {
      vx = -min(vx * 1.06, 4.0); vy = (by - (rp + PADDLE / 2)) / 4.0; tone(5, 660, 25);
    }
    if (bx < 0)   { sr++; tone(5, 200, 200); serve(1); }
    if (bx > 127) { sl++; tone(5, 1200, 200); serve(-1); }
    if (sl == 7 || sr == 7) { sl = 0; sr = 0; }
  }

  radioSend(CH_LEFT, lp);
  radioSend(CH_BX, bx);
  radioSend(CH_BY, by);
  radioSend(CH_SL, sl);
  radioSend(CH_SR, sr);
  drawCourt(lp, rp, bx, by, sl, sr, waiting);
  delay(30);
}`);
}

function pongPlayer2() {
  const b = new Builder();
  addScreen(b);
  addJoystick(b);
  addBuzzer(b);
  return b.build('Pong 2-player: player 2', 'Computer 2 of 2. Plays the right paddle; the ball and score arrive over the radio from player 1.', `
// PONG FOR TWO COMPUTERS - player 2 (right paddle). Run "Pong 2-player: player 1"
// on the other computer, in the same Radio room.
// Joystick Y (A1) or the arrow keys move your paddle.
` + PONG2_SHARED + `

int rp = 24;

void setup() { }

void loop() {
  rp = constrain(rp + (analogRead(A1) - 512) / 110, 0, 64 - PADDLE);
  radioSend(CH_RIGHT, rp);

  drawCourt(radioRead(CH_LEFT), rp, radioRead(CH_BX), radioRead(CH_BY), radioRead(CH_SL), radioRead(CH_SR), !radioConnected());
  delay(30);
}`);
}

export const EXAMPLES: Example[] = [
  blink(), fade(), button(), nightLight(), thermometer(), knobServo(), melody(), binaryCounter(), batteryCircuit(), remoteController(), remoteReceiver(), robotController(), robotArm(),
  pickAndPlace(), pong(), snake(), pongPlayer1(), pongPlayer2(),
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
