import { DIGITAL_PINS, ANALOG_PINS } from './catalog';

export const PIN_COUNT = DIGITAL_PINS + ANALOG_PINS;
export const MODE_INPUT = 0, MODE_OUTPUT = 1, MODE_PULLUP = 2;
export const SCREEN_W = 128, SCREEN_H = 64;
export type DriveKind = 'digital' | 'pwm' | 'servo' | 'tone';

/** Electrical state of the microcontroller's pins, written by the running program. */
export class BoardState {
  mode = new Int8Array(PIN_COUNT);
  level = new Float64Array(PIN_COUNT); // 0..1 (duty cycle for PWM)
  kind: DriveKind[] = Array(PIN_COUNT).fill('digital');
  servoAngle = new Float64Array(PIN_COUNT);
  toneFreq = new Float64Array(PIN_COUNT);
  version = 0; // bumps whenever anything changes, so the solver knows to re-run
  /** Display: the program draws into `draw`; screenShow() copies it to `shown`, which the screen part displays. */
  draw = new Uint8Array(SCREEN_W * SCREEN_H);
  shown = new Uint8Array(SCREEN_W * SCREEN_H);
  screenVersion = 0;

  reset() {
    this.mode.fill(0);
    this.level.fill(0);
    this.kind.fill('digital');
    this.servoAngle.fill(0);
    this.toneFreq.fill(0);
    this.draw.fill(0);
    this.shown.fill(0);
    this.screenVersion++;
    this.version++;
  }

  /** Voltage the pin tries to drive when it's an output (average for PWM-like signals). */
  outputVoltage(pin: number): number {
    switch (this.kind[pin]) {
      case 'pwm': return 5 * this.level[pin];
      case 'tone': return 2.5;
      case 'servo': return 5 * ((1 + this.servoAngle[pin] / 180) / 20); // 1-2 ms pulse every 20 ms
      default: return this.level[pin] ? 5 : 0;
    }
  }
}
