import { person } from "../../../packages/contracts/model.ts";
export function Face({ id, size = 46 }: { id: string; size?: number }) {
  const col = person(id)?.color || "#afa1f9",
    girl = ["nila", "maya"].includes(id),
    skin = id === "farhan" ? "#BD7856" : girl ? "#F1B385" : "#DF976A";
  const hair = "#30212e";
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 72 72"
      className="face"
    >
      <rect width="72" height="72" fill={col} />
      {girl && <path d="M12 65V32Q12 8 36 8T60 32V65" fill={hair} />}
      <ellipse
        cx="36"
        cy="74"
        rx="28"
        ry="19"
        fill={id === "rokib" ? "#383271" : girl ? "#993854" : "#20586a"}
      />
      <rect x="30" y="48" width="12" height="14" rx="6" fill={skin} />
      <path
        fill={skin}
        d="M18 29Q18 11 36 11T54 29V40Q54 55 36 56Q18 55 18 40Z"
      />
      <circle cx="18" cy="36" r="4" fill={skin} />
      <circle cx="54" cy="36" r="4" fill={skin} />
      <path
        fill={hair}
        d={
          girl
            ? id === "nila"
              ? "M14 38V24Q17 4 40 8Q61 9 57 36Q41 31 37 18Q28 28 14 38"
              : "M13 36Q10 7 36 8Q62 7 58 35L50 26L43 28L41 20L38 28H21L17 36Z"
            : id === "farhan"
              ? "M16 35Q4 26 14 20Q11 12 23 12Q25 3 37 8Q48 1 52 13Q64 17 56 33L50 25Q28 29 22 23Z"
              : "M16 34Q9 21 15 15L9 13Q23 4 38 9Q56 5 57 21L54 35L49 22Q35 30 20 24Z"
        }
      />
      {id === "farhan" && (
        <path
          d="M18 39Q30 54 36 48Q42 54 54 39Q53 58 36 58Q19 58 18 39"
          fill={hair}
        />
      )}
      {[28, 44].map((x) => (
        <g key={x}>
          <ellipse cx={x} cy="35" rx="1.85" ry="2.5" fill={hair} />
          <path
            d={"M" + (x - 3) + " 30q3 -2 6 0"}
            fill="none"
            stroke={hair}
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          {(id === "rokib" || id === "maya") && (
            <circle
              cx={x}
              cy="35"
              r="7"
              fill="none"
              stroke={hair}
              strokeWidth="2"
            />
          )}
        </g>
      ))}
      <path
        d="M32 45Q36 49 40 45"
        fill="none"
        stroke="#672637"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      stroke="var(--mint)"
      strokeWidth="3.3"
    >
      <circle cx="24" cy="24" r="15" />
      <ellipse cx="24" cy="24" rx="24" ry="6" transform="rotate(-32 24 24)" />
      <circle cx="37" cy="9" r="3.5" fill="var(--mint)" stroke="none" />
    </svg>
  );
}
export function Lake() {
  return (
    <svg
      role="img"
      aria-label="Amber sunset with boats and distant hills on the lake"
      viewBox="0 0 520 210"
      className="lake"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id="horizon" x2="0" y2="1">
          <stop stopColor="#6455ab" />
          <stop offset=".31" stopColor="#E9909B" />
          <stop offset=".54" stopColor="#FFB56C" />
          <stop offset=".71" stopColor="#b96583" />
          <stop offset="1" stopColor="#342e64" />
        </linearGradient>
      </defs>
      <rect width="520" height="210" fill="url(#horizon)" />
      <circle fill="#ffe7a8" cx="330" cy="84" r="36" />
      {[0, 1, 2].map((j) => (
        <path
          key={j}
          fill={["#ac6584", "#734b78", "#413560"][j]}
          d={
            "M0 128 " +
            Array.from(
              { length: 107 },
              (_, i) =>
                "L" +
                i * 5 +
                " " +
                (74 +
                  18 * j +
                  Math.sin(i * 0.184 + j * 4) * 11 +
                  Math.sin(i * 0.459) * 4 +
                  Math.sin(i * 0.033) * 24),
            ).join(" ") +
            "L520 132H0Z"
          }
        />
      ))}
      <path d="M0 125H520V210H0Z" fill="#f79492" opacity=".28" />
      {Array.from({ length: 90 }, (_, i) => (
        <rect
          key={i}
          x={(i * 137.45) % 520}
          y={128 + ((i * 12.371) % 78)}
          width={8 + (i % 7) * 5}
          height="1.6"
          fill="#fec08e"
          opacity=".46"
        />
      ))}
      {Array.from({ length: 18 }, (_, i) => (
        <path
          key={i}
          d={
            "M" +
            (290 + i * 1.9 + 9 * Math.cos(i)) +
            " " +
            (127 + i * 4.6) +
            "h" +
            (71 - i * 3.6)
          }
          stroke="#ffde88"
          opacity=".83"
          strokeWidth="2.3"
        />
      ))}
      {[0, 1, 2, 3, 4].map((i) => (
        <path
          key={i}
          transform={
            "translate(" + (180 + i * 18) + " " + (46 + Math.sin(i) * 10) + ")"
          }
          d="M0 0q6 0 8 5q5 -6 10 -5"
          stroke="#392d54"
          strokeWidth="2"
          fill="none"
        />
      ))}
      <path
        d="M132 161q43 8 104 -4l-19 13h-67Z M189 159v-59l-4 59Z"
        fill="#211d46"
      />
      <path d="M183 105l-36 48h36Z" fill="#ffe6ba" />
      <path d="M192 119l22 34h-22Z" fill="#e7846e" />
      <path
        fill="#201d43"
        d="M0 129Q81 145 135 210H0ZM520 163Q448 164 389 210H520Z"
      />
      {[12, 37, 63, 462, 494, 509].map((x, i) => (
        <g key={i} fill="#211e44">
          <rect x={x - 3} y={85 + (i % 3) * 20} width="6" height="115" />
          <circle cx={x} cy={76 + (i % 3) * 20} r={30 - (i % 3) * 3} />
        </g>
      ))}
    </svg>
  );
}
