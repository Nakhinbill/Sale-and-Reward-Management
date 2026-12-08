import { sectors } from "../lib/wheel";
import type { PoolEntry } from "../lib/types";

const C = 200;
const R = 188;

function point(angle: number, r: number) {
  const rad = (angle * Math.PI) / 180;
  return [C + r * Math.sin(rad), C - r * Math.cos(rad)];
}

function arc(start: number, end: number) {
  const [x1, y1] = point(start, R);
  const [x2, y2] = point(end, R);
  const large = end - start > 180 ? 1 : 0;
  return `M ${C} ${C} L ${x1} ${y1} A ${R} ${R} 0 ${large} 1 ${x2} ${y2} Z`;
}

/** Clip by grapheme so Thai vowels and tone marks are never split from their consonant. */
export function clipName(name: string, max: number): string {
  const seg = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("th", { granularity: "grapheme" }) : null;
  const parts = seg ? [...seg.segment(name)].map((s) => s.segment) : [...name];
  return parts.length <= max ? name : parts.slice(0, Math.max(1, max - 1)).join("") + "…";
}

type Props = {
  pool: PoolEntry[];
  rotation: number;
  restRotation: number;
  winnerId: string;
  revealed: boolean;
  /** Showcase only: turn slowly forever (CSS animation) and light up bulbs on the rim. */
  idle?: boolean;
};

const BULBS = 24;

export function Wheel({ pool, rotation, restRotation, winnerId, revealed, idle = false }: Props) {
  const secs = sectors(pool);
  const fontSize = pool.length > 16 ? 11 : pool.length > 8 ? 13 : 16;
  return (
    <svg className="wheel" viewBox="0 0 400 400" role="img" aria-label={`วงล้อ ${pool.length} คน`}>
      <circle cx={C} cy={C} r={R + 8} className="wheel-rim" />
      {idle &&
        Array.from({ length: BULBS }, (_, i) => {
          const [x, y] = point((i * 360) / BULBS, R + 4);
          return <circle key={i} cx={x} cy={y} r={3.2} className={`wheel-bulb ${i % 2 ? "odd" : "even"}`} />;
        })}
      <g className={idle ? "wheel-idle" : undefined} style={{ transform: `rotate(${rotation}deg)`, transformOrigin: `${C}px ${C}px` }}>
        {secs.map((s) => {
          const sweep = s.end - s.start;
          const mid = s.start + sweep / 2;
          const dim = revealed && s.user_id !== winnerId;
          const maxChars = Math.max(3, Math.min(18, Math.floor(sweep / 3.2)));
          // Labels run along the radius; flip those that would rest on the left half upside down,
          // so every name is upright when the wheel stops at the saved result.
          const restAngle = (((mid + restRotation) % 360) + 360) % 360;
          const flip = restAngle > 180 && restAngle < 360;
          return (
            <g key={s.user_id} opacity={dim ? 0.35 : 1}>
              {secs.length === 1 ? (
                <circle cx={C} cy={C} r={R} fill={s.color} className="wheel-sector" />
              ) : (
                <path d={arc(s.start, s.end)} fill={s.color} className="wheel-sector" />
              )}
              {sweep >= 7 && (
                <text
                  className="wheel-label"
                  transform={`rotate(${flip ? mid + 90 : mid - 90} ${C} ${C})`}
                  x={flip ? C - R * 0.58 : C + R * 0.58}
                  y={C}
                  fontSize={fontSize}
                  textAnchor="middle"
                  dominantBaseline="central"
                >
                  {clipName(s.name, maxChars)}
                </text>
              )}
            </g>
          );
        })}
      </g>
      <circle cx={C} cy={C} r={26} className="wheel-hub" />
      <path d={`M ${C - 16} 2 L ${C + 16} 2 L ${C} 36 Z`} className="wheel-pointer" />
    </svg>
  );
}
