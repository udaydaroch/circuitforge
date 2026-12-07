// Geometry of the robot arm part and the little world around it (a block, a shelf and a table),
// shared by the drawing code and the engine so what you see is what the gripper can grab.

export const ARM = { px: 115, py: 138, upper: 62, fore: 50, finger: 22, grab: 16 };
export const BLOCK = 14; // block size (px)

/** Surfaces a dropped block can land on, in the arm part's local coordinates. */
export const SURFACES = [
  { name: 'A', x0: 18, x1: 62, y: 67 }, // shelf on the left
  { name: 'B', x0: 184, x1: 240, y: 150 }, // table on the right
  { name: 'base', x0: 60, x1: 170, y: 160 },
  { name: 'floor', x0: -1e9, x1: 1e9, y: 190 },
];

const rad = (d: number) => (d * Math.PI) / 180;

/** Joint positions for shoulder/elbow servo angles (90/90 = pointing straight up). */
export function armPose(shoulder: number, elbow: number) {
  const a1 = 180 - shoulder;
  const a2 = a1 + (90 - elbow);
  const p1 = { x: ARM.px + ARM.upper * Math.cos(rad(a1)), y: ARM.py - ARM.upper * Math.sin(rad(a1)) };
  const p2 = { x: p1.x + ARM.fore * Math.cos(rad(a2)), y: p1.y - ARM.fore * Math.sin(rad(a2)) };
  const grip = { x: p2.x + ARM.grab * Math.cos(rad(a2)), y: p2.y - ARM.grab * Math.sin(rad(a2)) };
  return { a1, a2, p1, p2, grip };
}

export interface BlockState { x: number; y: number; held: boolean; vy: number }

export const newBlock = (): BlockState => ({ x: 40, y: SURFACES[0].y - BLOCK / 2, held: false, vy: 0 });

/** Advance the block one step. Returns true if it moved. */
export function stepBlock(b: BlockState, angles: [number, number, number], powered: boolean, dt: number): boolean {
  const { grip } = armPose(angles[0], angles[1]);
  const closed = powered && angles[2] >= 120;
  const ox = b.x, oy = b.y;
  if (b.held) {
    if (!closed) { b.held = false; b.vy = 0; }
    else { b.x = grip.x; b.y = grip.y; }
  } else if (closed && angles[2] < 175 && Math.hypot(grip.x - b.x, grip.y - b.y) < 11) {
    // Only a closing gripper catches the block (one already shut just bumps past it).
    b.held = true;
    b.x = grip.x; b.y = grip.y;
  }
  if (!b.held) {
    // Fall onto whatever is underneath.
    const bottom = b.y + BLOCK / 2;
    let rest = Infinity;
    for (const s of SURFACES) if (b.x >= s.x0 && b.x <= s.x1 && s.y >= bottom - 0.5 && s.y < rest) rest = s.y;
    if (bottom < rest - 0.01) {
      b.vy = Math.min(900, b.vy + 1400 * dt);
      b.y = Math.min(rest - BLOCK / 2, b.y + b.vy * dt);
    } else b.vy = 0;
  }
  return b.x !== ox || b.y !== oy;
}

/** Which named surface the block is resting on, if any. */
export function blockSpot(b: BlockState): string | null {
  if (b.held) return null;
  for (const s of SURFACES) if (b.x >= s.x0 && b.x <= s.x1 && Math.abs(b.y + BLOCK / 2 - s.y) < 1) return s.name;
  return null;
}
