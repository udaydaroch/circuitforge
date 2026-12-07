import { BoardState, MODE_OUTPUT, SCREEN_H, SCREEN_W } from './board';
import { Part, Wire } from './catalog';
import { solveCircuit, SimResult } from './circuit';
import { BlockState, newBlock, stepBlock } from './arm';

/** Glues the circuit, the board's pin state and per-part animation together. */
export class Engine {
  board = new BoardState();
  parts: Part[] = [];
  wires: Wire[] = [];
  private circuitVersion = 0;
  private solvedAt = { circuit: -1, board: -1 };
  private diodeMemory = new Map<string, boolean>();
  private _result: SimResult | null = null;
  servoAngle = new Map<string, number>();
  motorAngle = new Map<string, number>();
  onBurnt: (ids: string[]) => void = () => {};
  blocks = new Map<string, BlockState>(); // the block each robot arm can pick up

  /** Put every robot arm's block back on its shelf (done when a program starts). */
  resetWorld() { this.blocks.clear(); }

  block(id: string): BlockState {
    let b = this.blocks.get(id);
    if (!b) { b = newBlock(); this.blocks.set(id, b); }
    return b;
  }
  private screenSeen = -1;
  private screenUrl = { version: -1, url: '' };
  private canvas: HTMLCanvasElement | null = null;

  /** The display's current frame as an image URL (pixel-art sized, scaled up by the view). */
  screenImage(): string {
    const b = this.board;
    if (this.screenUrl.version === b.screenVersion) return this.screenUrl.url;
    if (!this.canvas) { this.canvas = document.createElement('canvas'); this.canvas.width = SCREEN_W; this.canvas.height = SCREEN_H; }
    const ctx = this.canvas.getContext('2d')!;
    const img = ctx.createImageData(SCREEN_W, SCREEN_H);
    for (let i = 0; i < b.shown.length; i++) {
      const on = b.shown[i];
      img.data[i * 4] = on ? 0x7d : 0x06;
      img.data[i * 4 + 1] = on ? 0xe9 : 0x0d;
      img.data[i * 4 + 2] = on ? 0xff : 0x16;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    this.screenUrl = { version: b.screenVersion, url: this.canvas.toDataURL() };
    return this.screenUrl.url;
  }

  setCircuit(parts: Part[], wires: Wire[]) {
    this.parts = parts;
    this.wires = wires;
    this.circuitVersion++;
  }

  get result(): SimResult {
    if (this._result && this.solvedAt.circuit === this.circuitVersion && this.solvedAt.board === this.board.version) return this._result;
    this._result = solveCircuit(this.parts, this.wires, this.board, this.diodeMemory);
    this.solvedAt = { circuit: this.circuitVersion, board: this.board.version };
    if (this._result.newlyBurnt.length) {
      const ids = this._result.newlyBurnt;
      queueMicrotask(() => this.onBurnt(ids));
    }
    return this._result;
  }

  pinVoltage(pin: number) { return this.result.pinVoltage[pin]; }

  /** Current (animated) joint angles of a robot arm: shoulder, elbow, claw. */
  armAngles(id: string): [number, number, number] {
    return [this.servoAngle.get(`${id}:0`) ?? 90, this.servoAngle.get(`${id}:1`) ?? 90, this.servoAngle.get(`${id}:2`) ?? 0];
  }

  builtinLed() {
    return this.board.mode[13] === MODE_OUTPUT ? this.board.outputVoltage(13) / 5 : 0;
  }

  /** Advance animations; returns true if anything visible moved. */
  animate(dt: number): boolean {
    const r = this.result;
    let moved = false;
    if (this.board.screenVersion !== this.screenSeen) { this.screenSeen = this.board.screenVersion; moved = true; }
    for (const p of this.parts) {
      const s = r.parts.get(p.id);
      if (p.type === 'servo') {
        const cur = this.servoAngle.get(p.id) ?? 90;
        const target = s?.servoTarget;
        if (target != null && Math.abs(target - cur) > 0.05) {
          const step = 400 * dt; // degrees/second, roughly a hobby servo
          const next = Math.abs(target - cur) <= step ? target : cur + Math.sign(target - cur) * step;
          this.servoAngle.set(p.id, next);
          moved = true;
        }
      } else if (p.type === 'robotArm') {
        s?.jointTargets?.forEach((target, j) => {
          const key = `${p.id}:${j}`;
          const cur = this.servoAngle.get(key) ?? (j === 2 ? 0 : 90);
          if (target != null && Math.abs(target - cur) > 0.05) {
            const step = 300 * dt;
            this.servoAngle.set(key, Math.abs(target - cur) <= step ? target : cur + Math.sign(target - cur) * step);
            moved = true;
          }
        });
        if (stepBlock(this.block(p.id), this.armAngles(p.id), !!s?.powered, dt)) moved = true;
      } else if (p.type === 'motor' && s?.speed && Math.abs(s.speed) > 0.02) {
        this.motorAngle.set(p.id, ((this.motorAngle.get(p.id) ?? 0) + s.speed * 900 * dt) % 360);
        moved = true;
      }
    }
    return moved;
  }
}
