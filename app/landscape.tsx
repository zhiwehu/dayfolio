import { Entry, clock, labels } from "../lib/model";

// A printed timeline. Marks are placed by local time, not by event order.
export default function Landscape({
  events,
  selected,
  onPick,
}: {
  events: Entry[];
  selected?: string[];
  onPick: (e: Entry) => void;
}) {
  const timed = events.filter((e) => e.occurred_at);
  const groups = Array.from(
    new Set(timed.map((e) => clock(e.occurred_at))),
  ).map((t) => timed.filter((e) => clock(e.occurred_at) === t));
  const position = (t: string) =>
    46 + (588 * (Number(t.slice(0, 2)) * 60 + Number(t.slice(3)))) / 1440;
  return (
    <div className="landscape">
      <svg
        viewBox="0 0 680 450"
        role="img"
        aria-label="山与河流的装饰画，下方刻度表示实际记录时间"
      >
        <defs>
          <linearGradient id="sky" x2="0" y2="1">
            <stop stopColor="#a6c1be" />
            <stop offset=".48" stopColor="#f7dda9" />
            <stop offset=".75" stopColor="#efd49a" />
          </linearGradient>
          <filter id="grain">
            <feTurbulence
              type="fractalNoise"
              baseFrequency=".58"
              numOctaves="3"
              stitchTiles="stitch"
            />
          </filter>
          <g id="pine">
            <path d="M0 0L-9 25L-5 23L-13 39L-7 36L-17 55L-2 51L-2 65L2 65L2 52L18 55L7 35L14 39L5 22L10 25Z" />
          </g>
        </defs>
        <rect width="680" height="450" fill="url(#sky)" />
        <circle cx="457" cy="147" r="87" fill="#d85433" />
        <g fill="#fff1cf" opacity=".9">
          <path d="M0 103Q50 96 84 97Q95 82 135 89Q152 57 197 74Q217 68 228 93L319 100Z" />
          <path d="M377 123L479 117Q501 109 523 115Q553 88 591 104Q615 92 640 115L680 114V121Z" />
          <path d="M275 50L350 47Q361 37 378 42Q396 29 427 47L481 49Z" />
        </g>
        <path
          fill="#9fae95"
          d="M0 161L58 131L82 143L145 118L192 160L219 152L259 180L319 160L358 186L401 191L430 215L531 163L572 175L638 147L680 178V302H0Z"
        />
        <path
          fill="#678e83"
          d="M0 172L44 164L96 190L120 177L187 190L241 223L307 211L353 230L398 220L426 224L498 190L534 198L622 159L680 164V300H0Z"
        />
        <path fill="#f6dca1" d="M0 232H680V410H0Z" />
        {Array.from({ length: 36 }, (_, i) => (
          <path
            key={i}
            d={
              "M" +
              (260 + Math.sin(i * 51) * 132) +
              " " +
              (234 + i * 3) +
              "h" +
              (23 + (i % 9) * 9)
            }
            stroke="#dc9b5b"
            opacity=".7"
          />
        ))}
        <path
          fill="#39695f"
          d="M0 160Q141 183 304 248L112 261L363 313L0 388ZM680 160Q584 168 467 240L564 252L360 278Q528 286 680 337Z"
        />
        <g fill="#285c54">
          {Array.from({ length: 78 }, (_, i) => (
            <use
              key={i}
              href="#pine"
              transform={
                "translate(" +
                (i < 40 ? i * 7 : 680 - (i - 40) * 5) +
                " " +
                (i < 40 ? 135 + i * 2.55 : 136 + (i - 40) * 2.5) +
                ") scale(" +
                (0.5 + Math.sin(i * 4) * 0.3) +
                ")"
              }
            />
          ))}
        </g>
        <path
          fill="#143e39"
          d="M0 253Q162 254 360 369Q543 288 680 266V450H0Z"
        />
        <g fill="#143e39">
          {Array.from({ length: 22 }, (_, i) => (
            <use
              key={i}
              href="#pine"
              transform={
                "translate(" +
                (i < 11 ? i * 17 : 680 - (i - 11) * 15) +
                " " +
                (i < 11 ? 165 + i * 12 : 168 + (i - 11) * 14) +
                ") scale(" +
                (1.7 - (i % 11) * 0.12) +
                ")"
              }
            />
          ))}
        </g>
        <path
          d="M219 114q11 -4 22 4q6 -11 17 -12M267 93q9 -3 16 4q5 -8 13 -8M278 132q6 -2 13 4q4 -8 10 -8"
          stroke="#264841"
          strokeWidth="2.5"
          fill="none"
        />
        <rect
          width="680"
          height="450"
          filter="url(#grain)"
          opacity=".18"
          style={{ mixBlendMode: "multiply" }}
        />
        <g
          fill="#fff5d7"
          fontFamily="Georgia"
          fontSize="15"
          textAnchor="middle"
        >
          <path d="M46 392H634" stroke="#fdf6de" opacity=".6" />
          {Array.from({ length: 25 }, (_, i) => (
            <g key={i}>
              <path
                d={"M" + (46 + 24.5 * i) + " 392v" + (i % 6 ? 4 : 10)}
                stroke="#fdf6de"
              />
              {i % 6 === 0 && (
                <text x={46 + 24.5 * i} y="423">
                  {String(i).padStart(2, "0")}:00
                </text>
              )}
            </g>
          ))}
          {groups.map((g, i) => {
            const x = position(clock(g[0].occurred_at)),
              active = g.some((e) => selected?.includes(e.id)),
              y = active ? 341 : 385 - (i % 3) * 11;
            return (
              <g
                key={i}
                style={{ cursor: "pointer" }}
                onClick={() => onPick(g[0])}
              >
                <title>
                  {clock(g[0].occurred_at)} ·{" "}
                  {g.map((e) => labels[e.kind]).join("、")}
                </title>
                <path d={"M" + x + " 392V" + y} stroke="#f9d391" />
                <circle
                  cx={x}
                  cy={y}
                  r={active ? 7 : 4}
                  fill={active ? "#ef6b42" : "#ffdd83"}
                />
                <circle cx={x} cy={y} r="10" fill="transparent" />
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
