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
  // Every slice is one ticket, so they all have the same width: size the labels and divider lines from it.
  const sweepRad = secs.length ? (2 * Math.PI) / secs.length : 0;
  const fontSize = Math.min(16, R * 0.58 * sweepRad * 0.8);
  const showLabels = fontSize >= 8;
  const maxChars = Math.max(3, Math.min(18, Math.floor(150 / (fontSize * 0.62))));
  const divider = Math.min(2, Math.max(0.4, R * sweepRad * 0.12));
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
          // Labels run along the radius; flip those that would rest on the left half upside down,
          // so every name is upright when the wheel stops at the saved result.
          const restAngle = (((mid + restRotation) % 360) + 360) % 360;
          const flip = restAngle > 180 && restAngle < 360;
          return (
            <g key={`${s.user_id}-${s.ticket}`} opacity={dim ? 0.35 : 1}>
              {secs.length === 1 ? (
                <circle cx={C} cy={C} r={R} fill={s.color} className="wheel-sector" />
              ) : (
                // The stroke is the dividing line, also between two slices of the same person.
                <path d={arc(s.start, s.end)} fill={s.color} className="wheel-sector" style={{ strokeWidth: divider }} />
              )}
              {showLabels && (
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
