import { memo } from 'react';
import { CATALOG, Part, formatOhms } from '../sim/catalog';
import type { PartSim } from '../sim/circuit';
import { ARM, BLOCK, BlockState, armPose } from '../sim/arm';

const LED_RGB: Record<string, [string, string]> = {
  red: ['#ff3b30', '#5a1512'],
  green: ['#34e36a', '#11401f'],
  blue: ['#3b82ff', '#142a55'],
  yellow: ['#ffd60a', '#544611'],
  white: ['#ffffff', '#55585e'],
};

const BAND = ['#000', '#7a4a1f', '#e02020', '#ff8a00', '#ffd400', '#1ea44b', '#2563eb', '#7c3aed', '#9ca3af', '#fff'];
function resistorBands(ohms: number): string[] {
  const exp = Math.max(0, Math.floor(Math.log10(Math.max(10, ohms))) - 1);
  const digits = Math.round(ohms / 10 ** exp);
  return [BAND[Math.floor(digits / 10) % 10], BAND[digits % 10], BAND[Math.min(9, exp)], '#c9a227'];
}

/** Text that stays upright when its part is rotated. */
function Txt({ r, x = 0, y = 0, ...rest }: React.SVGProps<SVGTextElement> & { r: number; x?: number; y?: number }) {
  if (!r) return <text x={x} y={y} {...rest} />;
  // Rotate about the text's visual centre (roughly 4px above the baseline).
  return <text x={x} y={y} transform={`rotate(${-r} ${x} ${Number(y) - 4})`} {...rest} />;
}

interface Props {
  part: Part;
  sim?: PartSim;
  servoAngle?: number;
  motorAngle?: number;
  arm?: [number, number, number]; // robot arm joint angles: shoulder, elbow, claw
  screen?: string; // display frame (image URL)
  block?: BlockState; // robot arm's block
  builtinLed?: number;
  radioOnline?: boolean;
  running?: boolean;
}

/** Draws a part in its own (unrotated) coordinate space. Pins are drawn by the workbench. */
export const PartView = memo(function PartView({ part, sim, servoAngle = 90, motorAngle = 0, arm = [90, 90, 0], screen, block, builtinLed = 0, radioOnline, running }: Props) {
  const def = CATALOG[part.type];
  const R = (part.rot & 3) * 90;
  switch (part.type) {
    case 'board':
      return (
        <g>
          <rect x={0} y={0} width={def.w} height={def.h} rx={12} fill="#0b5d6b" stroke="#063a43" strokeWidth={2} />
          <rect x={6} y={6} width={def.w - 12} height={def.h - 12} rx={9} fill="none" stroke="#0e7384" strokeWidth={1} />
          {/* headers */}
          <rect x={108} y={2} width={332} height={20} rx={3} fill="#1b1b1f" />
          <rect x={58} y={238} width={90} height={20} rx={3} fill="#1b1b1f" />
          <rect x={188} y={238} width={134} height={20} rx={3} fill="#1b1b1f" />
          {/* USB + power jack */}
          <rect x={-8} y={40} width={48} height={44} rx={3} fill="#b8bec6" stroke="#7b828c" />
          <rect x={-6} y={150} width={40} height={50} rx={4} fill="#202125" />
          {/* MCU */}
          <rect x={210} y={110} width={150} height={56} rx={4} fill="#17181c" />
          {Array.from({ length: 14 }, (_, i) => (
            <g key={i}>
              <rect x={216 + i * 10} y={104} width={4} height={6} fill="#c0c4c9" />
              <rect x={216 + i * 10} y={166} width={4} height={6} fill="#c0c4c9" />
            </g>
          ))}
          <text x={285} y={143} textAnchor="middle" fill="#9aa3ad" fontSize={13} fontFamily="monospace">CORE-1 MCU</text>
          <text x={70} y={130} fill="#e6f6f8" fontSize={18} fontWeight={700} fontFamily="system-ui">CircuitForge</text>
          <text x={70} y={148} fill="#8fd3de" fontSize={11} fontFamily="system-ui">Core-1 · 16 MHz · 5 V</text>
          {/* radio module */}
          <rect x={380} y={88} width={70} height={92} rx={4} fill="#1d3557" stroke="#457b9d" />
          <path d="M392 102 h46 M392 110 h46 M392 118 h46" stroke="#e9c46a" strokeWidth={2} />
          <text x={415} y={140} textAnchor="middle" fill="#cfe3f5" fontSize={10} fontFamily="system-ui">RADIO</text>
          <circle cx={415} cy={160} r={5} fill={radioOnline ? '#4ade80' : '#3a4250'} stroke="#111" />
          {/* status LEDs */}
          <rect x={120} y={60} width={12} height={8} rx={2} fill={running ? '#4ade80' : '#2a3d2f'} />
          <text x={137} y={68} fill="#bfe9ef" fontSize={9}>RUN</text>
          <rect x={120} y={76} width={12} height={8} rx={2} fill="#ff9f1c" opacity={0.25 + 0.75 * builtinLed} />
          <text x={137} y={84} fill="#bfe9ef" fontSize={9}>L (13)</text>
          {builtinLed > 0.05 && <circle cx={126} cy={80} r={10} fill="#ff9f1c" opacity={0.35 * builtinLed} />}
          <rect x={120} y={92} width={12} height={8} rx={2} fill="#4ade80" />
          <text x={137} y={100} fill="#bfe9ef" fontSize={9}>PWR</text>
          <text x={150} y={50} fill="#bfe9ef" fontSize={9}>DIGITAL (~PWM 3,5,6,9,10,11)</text>
          <text x={62} y={218} fill="#bfe9ef" fontSize={9}>POWER</text>
          <text x={200} y={218} fill="#bfe9ef" fontSize={9}>ANALOG IN</text>
          {def.pins.map((p) => (
            <text key={p.name} x={p.x} y={p.y < 100 ? p.y + 22 : p.y - 14} textAnchor="middle" fill="#e6f6f8" fontSize={8} fontFamily="monospace">
              {p.label}
            </text>
          ))}
        </g>
      );

    case 'battery': {
      const v = part.props.voltage;
      return (
        <g>
          <rect x={10} y={4} width={16} height={8} fill="#999" />
          <rect x={34} y={4} width={16} height={8} fill="#999" />
          <rect x={0} y={10} width={60} height={90} rx={6} fill={v >= 9 ? '#1f2937' : '#b45309'} stroke="#111" />
          <rect x={0} y={10} width={60} height={30} rx={6} fill={v >= 9 ? '#f59e0b' : '#facc15'} />
          <Txt r={R} x={30} y={74} textAnchor="middle" fill="#fff" fontSize={16} fontWeight={700}>{v}V</Txt>
          <Txt r={R} x={18} y={30} textAnchor="middle" fontSize={14} fontWeight={700}>+</Txt>
          <Txt r={R} x={42} y={30} textAnchor="middle" fontSize={14} fontWeight={700}>−</Txt>
        </g>
      );
    }

    case 'resistor': {
      const bands = resistorBands(Number(part.props.resistance));
      return (
        <g>
          <line x1={0} y1={10} x2={80} y2={10} stroke="#9ca3af" strokeWidth={2} />
          <rect x={16} y={2} width={48} height={16} rx={7} fill="#e8c98f" stroke="#a08050" />
          {bands.map((c, i) => <rect key={i} x={22 + i * 9 + (i === 3 ? 6 : 0)} y={2} width={4} height={16} fill={c} />)}
          <title>{formatOhms(Number(part.props.resistance))}</title>
          <Txt r={R} x={40} y={32} textAnchor="middle" fontSize={10} fill="#cbd5e1">{formatOhms(Number(part.props.resistance))}</Txt>
        </g>
      );
    }

    case 'led': {
      const [on, off] = LED_RGB[part.props.color] ?? LED_RGB.red;
      const b = sim?.brightness ?? 0;
      const burnt = part.props.burnt;
      return (
        <g>
          <line x1={14} y1={44} x2={14} y2={70} stroke="#9ca3af" strokeWidth={2} />
          <line x1={26} y1={44} x2={26} y2={64} stroke="#9ca3af" strokeWidth={2} />
          {b > 0.02 && !burnt && <circle cx={20} cy={22} r={18 + 14 * b} fill={on} opacity={0.35 * b} filter="url(#glow)" />}
          <path d="M6 44 V22 A14 14 0 0 1 34 22 V44 Z" fill={burnt ? '#2b2b2b' : off} stroke={burnt ? '#000' : on} strokeWidth={1.5} />
          {!burnt && <path d="M6 44 V22 A14 14 0 0 1 34 22 V44 Z" fill={on} opacity={b} />}
          <rect x={4} y={42} width={32} height={4} rx={1} fill={burnt ? '#222' : off} />
          {burnt && <Txt r={R} x={20} y={28} textAnchor="middle" fontSize={14}>💥</Txt>}
        </g>
      );
    }

    case 'diode':
      return (
        <g>
          <line x1={0} y1={10} x2={70} y2={10} stroke="#9ca3af" strokeWidth={2} />
          <rect x={18} y={4} width={34} height={12} rx={3} fill="#1f2937" />
          <rect x={44} y={4} width={5} height={12} fill="#d1d5db" />
        </g>
      );

    case 'button': {
      const pressed = part.props.pressed;
      return (
        <g>
          <line x1={0} y1={25} x2={8} y2={25} stroke="#9ca3af" strokeWidth={2} />
          <line x1={42} y1={25} x2={50} y2={25} stroke="#9ca3af" strokeWidth={2} />
          <rect x={6} y={6} width={38} height={38} rx={4} fill="#374151" stroke="#111" />
          <circle className="actuator" cx={25} cy={25} r={pressed ? 11 : 13} fill={pressed ? '#7f1d1d' : '#dc2626'} stroke="#450a0a" style={{ cursor: 'pointer' }} />
        </g>
      );
    }

    case 'switch': {
      const on = part.props.on;
      return (
        <g className="actuator" style={{ cursor: 'pointer' }}>
          <line x1={0} y1={26} x2={10} y2={26} stroke="#9ca3af" strokeWidth={2} />
          <line x1={50} y1={26} x2={60} y2={26} stroke="#9ca3af" strokeWidth={2} />
          <rect x={8} y={14} width={44} height={20} rx={4} fill="#1f2937" stroke="#111" />
          <rect x={on ? 30 : 12} y={8} width={18} height={20} rx={3} fill={on ? '#22c55e' : '#9ca3af'} stroke="#111" />
          <Txt r={R} x={30} y={46} textAnchor="middle" fontSize={9} fill="#cbd5e1">{on ? 'ON' : 'OFF'}</Txt>
        </g>
      );
    }

    case 'potentiometer': {
      const pos = Number(part.props.position);
      const angle = -135 + pos * 270;
      return (
        <g>
          {[10, 30, 50].map((x) => <line key={x} x1={x} y1={44} x2={x} y2={66} stroke="#9ca3af" strokeWidth={2} />)}
          <rect x={2} y={8} width={56} height={40} rx={4} fill="#1e3a8a" stroke="#0b1d4d" />
          <g className="actuator knob" transform={`rotate(${angle} 30 26)`} style={{ cursor: 'ns-resize' }}>
            <circle cx={30} cy={26} r={15} fill="#d1d5db" stroke="#6b7280" />
            <rect x={28.5} y={12} width={3} height={10} fill="#111" />
          </g>
          <Txt r={R} x={30} y={6} textAnchor="middle" fontSize={9} fill="#cbd5e1">{Math.round(pos * 100)}%</Txt>
        </g>
      );
    }

    case 'ldr': {
      const light = Number(part.props.light);
      return (
        <g>
          <line x1={12} y1={34} x2={12} y2={56} stroke="#9ca3af" strokeWidth={2} />
          <line x1={28} y1={34} x2={28} y2={56} stroke="#9ca3af" strokeWidth={2} />
          <circle cx={20} cy={20} r={16} fill="#f5e6c8" stroke="#a16207" />
          <path d="M10 14 h20 M10 20 h20 M10 26 h20 M14 14 v6 M26 20 v6" stroke="#b45309" strokeWidth={1.5} fill="none" />
          <Txt r={R} x={20} y={-4} textAnchor="middle" fontSize={11}>{light > 0.66 ? '☀️' : light > 0.33 ? '⛅' : '🌙'}</Txt>
        </g>
      );
    }

    case 'tempSensor': {
      return (
        <g>
          {[10, 25, 40].map((x) => <line key={x} x1={x} y1={36} x2={x} y2={60} stroke="#9ca3af" strokeWidth={2} />)}
          <path d="M4 36 V16 A21 21 0 0 1 46 16 V36 Z" fill="#111827" stroke="#000" />
          <Txt r={R} x={25} y={28} textAnchor="middle" fill={sim?.powered ? '#fca5a5' : '#6b7280'} fontSize={11} fontWeight={700}>{part.props.temperature}°</Txt>
        </g>
      );
    }

    case 'servo': {
      const powered = sim?.powered;
      return (
        <g>
          <line x1={0} y1={28} x2={14} y2={28} stroke="#7c4a1e" strokeWidth={3} />
          <line x1={0} y1={40} x2={14} y2={40} stroke="#dc2626" strokeWidth={3} />
          <line x1={0} y1={52} x2={14} y2={52} stroke="#f97316" strokeWidth={3} />
          <rect x={12} y={14} width={72} height={48} rx={4} fill="#2563eb" stroke="#1e3a8a" />
          <rect x={4} y={30} width={88} height={14} rx={3} fill="#1d4ed8" opacity={0.6} />
          <circle cx={58} cy={38} r={12} fill="#f1f5f9" stroke="#94a3b8" />
          <g transform={`rotate(${180 - servoAngle} 58 38)`}>
            <path d="M58 33 L94 36 Q97 38 94 40 L58 43 Z" fill="#f8fafc" stroke="#64748b" />
          </g>
          <circle cx={58} cy={38} r={3} fill="#64748b" />
          <Txt r={R} x={34} y={74} fontSize={10} fill={powered ? '#93c5fd' : '#6b7280'}>{powered ? `${Math.round(servoAngle)}°` : 'no power'}</Txt>
        </g>
      );
    }

    case 'robotArm': {
      const powered = sim?.powered;
      const rad = (d: number) => (d * Math.PI) / 180;
      const P = { x: ARM.px, y: ARM.py };
      const { p1, p2, a2 } = armPose(arm[0], arm[1]);
      let spread = 6 + (1 - Math.min(180, Math.max(0, arm[2])) / 180) * 30; // claw: 0 open, 180 closed
      if (block?.held) spread = Math.max(spread, 21); // fingers stop at the block
      const finger = (sign: number) => {
        const a = a2 + sign * spread;
        const tip = { x: p2.x + ARM.finger * Math.cos(rad(a)), y: p2.y - ARM.finger * Math.sin(rad(a)) };
        const hook = { x: tip.x + 7 * Math.cos(rad(a2 - sign * 70)), y: tip.y - 7 * Math.sin(rad(a2 - sign * 70)) };
        return `M${p2.x} ${p2.y} L${tip.x} ${tip.y} L${hook.x} ${hook.y}`;
      };
      const seg = (a: { x: number; y: number }, b: { x: number; y: number }) => (
        <>
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#7c2d12" strokeWidth={15} strokeLinecap="round" />
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={powered ? '#f97316' : '#9a5b32'} strokeWidth={11} strokeLinecap="round" />
          <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#fdba74" strokeWidth={2} strokeLinecap="round" opacity={0.6} />
        </>
      );
      const blk = block && (
        <g transform={`rotate(${block.held ? -a2 - 90 : 0} ${block.x} ${block.y})`}>
          <rect x={block.x - BLOCK / 2} y={block.y - BLOCK / 2} width={BLOCK} height={BLOCK} rx={2} fill="#a855f7" stroke="#581c87" strokeWidth={1.5} />
          <rect x={block.x - BLOCK / 2 + 3} y={block.y - BLOCK / 2 + 3} width={4} height={4} fill="#e9d5ff" opacity={0.8} />
        </g>
      );
      return (
        <g>
          {/* shelf A (left) and table B (right) */}
          <rect x={18} y={67} width={44} height={6} rx={1} fill="#64748b" stroke="#1e293b" />
          <path d="M22 73 L22 83 L32 73" fill="none" stroke="#475569" strokeWidth={2} />
          <Txt r={R} x={40} y={88} textAnchor="middle" fontSize={11} fontWeight={700} fill="#94a3b8">A</Txt>
          <rect x={184} y={150} width={56} height={6} rx={1} fill="#64748b" stroke="#1e293b" />
          <rect x={190} y={156} width={4} height={32} fill="#475569" />
          <rect x={230} y={156} width={4} height={32} fill="#475569" />
          <Txt r={R} x={212} y={176} textAnchor="middle" fontSize={11} fontWeight={700} fill="#94a3b8">B</Txt>
          {/* ribbon cable from the pins into the base */}
          {[120, 136, 152, 168, 184].map((y, i) => (
            <path key={y} d={`M0 ${y} C 30 ${y}, 40 ${166 + i * 3}, 70 ${166 + i * 3}`} fill="none"
              stroke={['#7c4a1e', '#dc2626', '#f97316', '#eab308', '#22c55e'][i]} strokeWidth={2.5} />
          ))}
          <rect x={60} y={160} width={110} height={28} rx={6} fill="#334155" stroke="#0f172a" />
          <rect x={86} y={146} width={58} height={18} rx={4} fill="#475569" stroke="#0f172a" />
          <text x={115} y={180} textAnchor="middle" fontSize={9} fill={powered ? '#93c5fd' : '#94a3b8'} fontFamily="ui-monospace, monospace">
            {powered ? `${Math.round(arm[0])}° ${Math.round(arm[1])}° ${arm[2] > 90 ? 'GRIP' : 'OPEN'}` : 'NO POWER'}
          </text>
          {!block?.held && blk}
          {seg(P, p1)}
          {seg(p1, p2)}
          {block?.held && blk}
          <path d={finger(1)} fill="none" stroke="#1f2937" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
          <path d={finger(-1)} fill="none" stroke="#1f2937" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" />
          <circle cx={P.x} cy={P.y} r={11} fill="#1f2937" stroke="#0f172a" />
          <circle cx={P.x} cy={P.y} r={4} fill="#94a3b8" />
          <circle cx={p1.x} cy={p1.y} r={9} fill="#1f2937" />
          <circle cx={p1.x} cy={p1.y} r={3.5} fill="#94a3b8" />
          <circle cx={p2.x} cy={p2.y} r={7} fill="#1f2937" />
          <circle cx={P.x + 30} cy={155} r={3} fill={powered ? '#4ade80' : '#3f3f46'} />
        </g>
      );
    }

    case 'screen': {
      const on = sim?.powered && sim?.linked;
      return (
        <g>
          {[73, 103, 133, 163].map((x) => <line key={x} x1={x} y1={0} x2={x} y2={16} stroke="#9ca3af" strokeWidth={2} />)}
          <rect x={0} y={8} width={236} height={142} rx={8} fill="#1e3a8a" stroke="#0b1d4d" strokeWidth={2} />
          {[[8, 16], [228, 16], [8, 142], [228, 142]].map(([cx, cy]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={3.5} fill="#0b1d4d" stroke="#94a3b8" strokeWidth={1} />)}
          {['GND', 'VCC', 'SCL', 'SDA'].map((t, i) => (
            <Txt key={t} r={R} x={73 + i * 30} y={25} textAnchor="middle" fontSize={8} fill="#cbd5e1">{t}</Txt>
          ))}
          <rect x={14} y={30} width={208} height={110} rx={3} fill="#020617" stroke="#000" />
          {on && screen
            ? <image href={screen} x={22} y={37} width={192} height={96} style={{ imageRendering: 'pixelated' }} preserveAspectRatio="none" />
            : <rect x={22} y={37} width={192} height={96} fill="#060d16" />}
          {!on && (
            <Txt r={R} x={118} y={89} textAnchor="middle" fontSize={10} fill="#475569" fontFamily="ui-monospace, monospace">
              {!sim?.powered ? 'NO POWER' : 'wire SDA→A4, SCL→A5'}
            </Txt>
          )}
        </g>
      );
    }

    case 'joystick': {
      const jx = Number(part.props.jx ?? 0.5), jy = Number(part.props.jy ?? 0.5);
      const cx = 50 + (jx - 0.5) * 40, cy = 70 + (jy - 0.5) * 40;
      const pressed = part.props.pressed;
      return (
        <g>
          {[14, 32, 50, 68, 86].map((x) => <line key={x} x1={x} y1={0} x2={x} y2={14} stroke="#9ca3af" strokeWidth={2} />)}
          <rect x={0} y={8} width={100} height={112} rx={6} fill="#14532d" stroke="#052e16" strokeWidth={2} />
          {['GND', '5V', 'X', 'Y', 'SW'].map((t, i) => (
            <Txt key={t} r={R} x={14 + i * 18} y={23} textAnchor="middle" fontSize={7} fill="#bbf7d0">{t}</Txt>
          ))}
          <circle cx={50} cy={70} r={38} fill="#1f2937" stroke="#030712" strokeWidth={2} />
          <circle cx={50} cy={70} r={28} fill="#111827" />
          <line x1={50} y1={70} x2={cx} y2={cy} stroke="#4b5563" strokeWidth={9} strokeLinecap="round" />
          <g className="actuator stick" style={{ cursor: 'grab' }}>
            <circle cx={cx} cy={cy} r={pressed ? 15 : 17} fill={pressed ? '#4b5563' : '#6b7280'} stroke="#030712" strokeWidth={2} />
            <circle cx={cx} cy={cy} r={pressed ? 10 : 12} fill="none" stroke="#9ca3af" strokeWidth={1.5} strokeDasharray="2 3" />
          </g>
        </g>
      );
    }

    case 'motor':
      return (
        <g>
          <line x1={18} y1={46} x2={18} y2={60} stroke="#9ca3af" strokeWidth={2} />
          <line x1={42} y1={46} x2={42} y2={60} stroke="#9ca3af" strokeWidth={2} />
          <rect x={4} y={6} width={52} height={42} rx={8} fill="#9ca3af" stroke="#4b5563" />
          <circle cx={30} cy={27} r={16} fill="#e5e7eb" stroke="#6b7280" />
          <g transform={`rotate(${motorAngle} 30 27)`}>
            <path d="M30 27 L30 12 A15 15 0 0 1 43 20 Z" fill="#ef4444" />
            <path d="M30 27 L30 42 A15 15 0 0 1 17 34 Z" fill="#ef4444" />
          </g>
          <circle cx={30} cy={27} r={3} fill="#374151" />
        </g>
      );

    case 'buzzer': {
      const on = (sim?.buzzing ?? 0) > 0;
      return (
        <g>
          <line x1={17} y1={44} x2={17} y2={56} stroke="#9ca3af" strokeWidth={2} />
          <line x1={33} y1={44} x2={33} y2={56} stroke="#9ca3af" strokeWidth={2} />
          <circle cx={25} cy={24} r={21} fill="#111827" stroke="#000" />
          <circle cx={25} cy={24} r={4} fill="#374151" />
          {on && (
            <g stroke="#facc15" strokeWidth={2} fill="none" className="pulse">
              <path d="M48 12 Q54 24 48 36" />
              <path d="M2 12 Q-4 24 2 36" />
            </g>
          )}
          {on && <Txt r={R} x={25} y={-4} textAnchor="middle" fontSize={9} fill="#facc15">{Math.round(sim!.buzzing!)} Hz</Txt>}
          <Txt r={R} x={10} y={10} fontSize={10} fill="#e5e7eb">+</Txt>
        </g>
      );
    }
  }
  return null;
});
