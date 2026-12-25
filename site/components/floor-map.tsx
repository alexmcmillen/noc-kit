import { event } from "../../event/config";

/**
 * The tracker's floor map, drawn from `floors` in the event settings. Rooms
 * and access points share one 1000 by 800 grid per floor.
 */

export type ApMarker = {
  sn: string;
  name: string;
  /** Shorter name for the map, where markers sit close together. */
  label?: string;
  room: string;
  floor: string;
  x: number;
  y: number;
};

export type PathNode = {
  step: number; // 1-based global order across all floors
  sn: string;
  floor: string;
  x: number;
  y: number;
  ap_name: string;
  room: string;
};

export default function FloorMap({
  floor,
  aps,
  path,
  activeStep,
  reduceMotion,
}: {
  floor: string;
  aps: ApMarker[];
  path: PathNode[];
  activeStep: number; // reveal path up to and including this step
  reduceMotion: boolean;
}) {
  const plan = event.floors.find((f) => f.id === floor) ?? event.floors[0];
  const floorAps = aps.filter((a) => a.floor === floor);
  const visitedSns = new Set(path.filter((p) => p.step <= activeStep).map((p) => p.sn));

  // Draw a line only between consecutive path nodes that are both on this
  // floor, so a leg that crosses to the other floor leaves a gap instead of a
  // false straight line across the map.
  const revealed = path.filter((p) => p.step <= activeStep);
  const legs: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  for (let i = 1; i < revealed.length; i++) {
    const a = revealed[i - 1];
    const b = revealed[i];
    if (a.floor === floor && b.floor === floor) {
      legs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
  }

  const current = revealed[revealed.length - 1];
  const currentHere = current && current.floor === floor ? current : null;
  // Step badges: label each visited AP with the step numbers seen there.
  const stepsBySn = new Map<string, number[]>();
  for (const p of revealed.filter((p) => p.floor === floor)) {
    const arr = stepsBySn.get(p.sn) ?? [];
    arr.push(p.step);
    stepsBySn.set(p.sn, arr);
  }

  return (
    <svg
      viewBox="0 0 1000 800"
      className="h-auto w-full select-none"
      role="img"
      aria-label={`Map of the ${plan.label} with the device path`}
    >
      <rect x="0" y="0" width="1000" height="800" fill="#050a06" />
      {plan.rooms.map((r) => (
        <g key={`${r.x},${r.y}`}>
          <rect
            x={r.x}
            y={r.y}
            width={r.w}
            height={r.h}
            fill={r.context ? "rgba(6,20,12,0.35)" : "rgba(6,32,20,0.45)"}
            stroke={r.context ? "rgba(6,78,59,0.5)" : "rgba(16,185,129,0.55)"}
            strokeWidth={r.context ? 1 : 1.5}
          />
          <text
            x={r.x + r.w / 2}
            y={r.y + 18}
            textAnchor="middle"
            className="font-mono"
            fontSize="13"
            fill={r.context ? "rgba(6,95,70,0.8)" : "rgba(52,211,153,0.85)"}
          >
            {r.label}
          </text>
        </g>
      ))}

      {/* path legs on this floor */}
      {legs.map((l, i) => (
        <line
          key={i}
          x1={l.x1}
          y1={l.y1}
          x2={l.x2}
          y2={l.y2}
          stroke="rgba(52,211,153,0.75)"
          strokeWidth="2.5"
          strokeDasharray="6 5"
          strokeLinecap="round"
        >
          {!reduceMotion && (
            <animate
              attributeName="stroke-dashoffset"
              from="22"
              to="0"
              dur="0.9s"
              repeatCount="indefinite"
            />
          )}
        </line>
      ))}

      {/* AP markers */}
      {floorAps.map((a, i) => {
        const visited = visitedSns.has(a.sn);
        const steps = stepsBySn.get(a.sn);
        // Stagger labels above/below by index so tightly packed rows (the five
        // balcony APs) do not overprint each other.
        const labelBelow = a.y <= 720 && i % 2 === 0;
        const labelDy = labelBelow ? 22 : -14;
        const stepText =
          steps && steps.length > 3
            ? `${steps.slice(0, 3).join(",")} +${steps.length - 3}`
            : steps?.join(",");
        return (
          <g key={a.sn}>
            <circle
              cx={a.x}
              cy={a.y}
              r={visited ? 9 : 5}
              fill={visited ? "rgba(52,211,153,0.95)" : "rgba(6,78,59,0.35)"}
              stroke={visited ? "rgba(167,243,208,0.9)" : "rgba(6,95,70,0.7)"}
              strokeWidth={visited ? 2 : 1}
            />
            {visited && !reduceMotion && (
              <circle cx={a.x} cy={a.y} r="9" fill="none" stroke="rgba(52,211,153,0.7)" strokeWidth="1.5">
                <animate attributeName="r" from="9" to="20" dur="1.6s" repeatCount="indefinite" />
                <animate attributeName="opacity" from="0.7" to="0" dur="1.6s" repeatCount="indefinite" />
              </circle>
            )}
            <text
              x={a.x}
              y={a.y + labelDy}
              textAnchor="middle"
              className="font-mono"
              fontSize="10"
              fill={visited ? "rgba(167,243,208,0.95)" : "rgba(6,95,70,0.75)"}
            >
              {a.label ?? a.name}
            </text>
            {stepText && (
              <text
                x={a.x + 12}
                y={a.y - 8}
                className="font-mono"
                fontSize="12"
                fontWeight="bold"
                fill="rgba(251,191,36,0.95)"
              >
                {stepText}
              </text>
            )}
          </g>
        );
      })}

      {/* current position halo */}
      {currentHere && (
        <circle
          cx={currentHere.x}
          cy={currentHere.y}
          r="14"
          fill="none"
          stroke="rgba(251,191,36,0.95)"
          strokeWidth="2.5"
        />
      )}
    </svg>
  );
}
