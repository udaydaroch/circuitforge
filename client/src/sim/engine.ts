import { BoardState, MODE_OUTPUT } from './board';
import { Part, Wire } from './catalog';
import { solveCircuit, SimResult } from './circuit';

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
      } else if (p.type === 'motor' && s?.speed && Math.abs(s.speed) > 0.02) {
        this.motorAngle.set(p.id, ((this.motorAngle.get(p.id) ?? 0) + s.speed * 900 * dt) % 360);
        moved = true;
      }
    }
    return moved;
  }
}
