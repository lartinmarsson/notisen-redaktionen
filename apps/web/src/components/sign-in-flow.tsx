/**
 * The picture beside the sign-in box: what comes in (mail, calendar, the web …), the bots that work
 * on it, the people who decide and what goes out, with dots travelling along the lines.
 *
 * Kept light on purpose. It is a server component: plain SVG in the page's HTML, no script and no
 * outside files. The lines and the nodes stand still; only the dots move (SMIL), in a layer of
 * their own. They stand still for people who asked for less motion and stop by themselves after
 * three minutes (see .flow-motion in globals.css). On small screens the picture is not shown.
 */

const INK = "#15140f";
const PAPER = "#f3f1ea";
const BRONZE = "#e0ac5c";
const BLUE = "#a9c1ee";
const GREEN = "#86cfa0";

type Icon = keyof typeof ICONS;

/** 24×24 line icons. */
const ICONS = {
  mail: (
    <>
      <rect x="4.5" y="6.5" width="15" height="11" rx="1.5" />
      <path d="M5 7.5l7 5 7-5" />
    </>
  ),
  calendar: (
    <>
      <rect x="5" y="6" width="14" height="13" rx="1.5" />
      <path d="M5 10h14M9 4v3M15 4v3" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="7" />
      <path d="M5 12h14M12 5c2.2 2.2 2.2 11.8 0 14M12 5c-2.2 2.2-2.2 11.8 0 14" />
    </>
  ),
  doc: (
    <>
      <path d="M7 4h7l4 4v12H7z" />
      <path d="M14 4v4h4M9.5 12h5M9.5 15h5" />
    </>
  ),
  ledger: (
    <>
      <ellipse cx="12" cy="6.5" rx="6" ry="2.5" />
      <path d="M6 6.5v11c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-11M6 12c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5" />
    </>
  ),
  chat: <path d="M5 6h14v9h-8l-4 3v-3H5z" />,
  phone: (
    <>
      <rect x="8" y="4" width="8" height="16" rx="1.5" />
      <path d="M11 17h2" />
    </>
  ),
  plug: (
    <>
      <rect x="5" y="5" width="14" height="6" rx="1.5" />
      <rect x="5" y="13" width="14" height="6" rx="1.5" />
      <path d="M8 8h.01M8 16h.01" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="7" />
      <path d="M12 8v4l3 2" />
    </>
  ),
  bot: (
    <>
      <rect x="5" y="8" width="14" height="10" rx="2" />
      <path d="M12 5v3M9.5 13h.01M14.5 13h.01" />
    </>
  ),
  shield: (
    <>
      <path d="M12 4l6.5 2.5V11c0 4-2.8 7-6.5 8.5C8.3 18 5.5 15 5.5 11V6.5z" />
      <path d="M9.2 11.8l2 2 3.8-4" />
    </>
  ),
  person: (
    <>
      <circle cx="12" cy="9" r="3.2" />
      <path d="M6 19a6 6 0 0 1 12 0" />
    </>
  ),
  check: (
    <>
      <circle cx="12" cy="12" r="7" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  list: <path d="M6 7h12M6 12h12M6 17h12" />,
};

/** x, y (the node's middle), label, colour, icon; people are round. */
const NODES: [number, number, string, string, Icon, boolean?][] = [
  // What comes in.
  [118, 147, "E-POST", PAPER, "mail"],
  [64, 250, "KALENDER", PAPER, "calendar"],
  [126, 351, "WEBBEN", PAPER, "globe"],
  [66, 452, "DOKUMENT", PAPER, "doc"],
  [128, 554, "BOKFÖRING", PAPER, "ledger"],
  [316, 100, "CHATT", PAPER, "chat"],
  [300, 630, "TELEFONI", PAPER, "phone"],
  // The work.
  [298, 249, "KOPPLINGAR", BRONZE, "plug"],
  [296, 490, "RUTINER", BRONZE, "clock"],
  [430, 369, "DIN BOT", BRONZE, "bot"],
  [540, 245, "GRANSKNING", BRONZE, "shield"],
  [540, 503, "MINNE", BRONZE, "ledger"],
  // The people.
  [650, 141, "DU", BLUE, "person", true],
  [790, 178, "KOLLEGA", BLUE, "person", true],
  [676, 606, "KOLLEGA", BLUE, "person", true],
  // What goes out.
  [826, 301, "SAMARBETE", GREEN, "plug"],
  [832, 439, "GODKÄNT", GREEN, "check"],
  [928, 478, "SKICKAT", GREEN, "mail"],
  [892, 578, "MORGONBRIEF", GREEN, "doc"],
  [520, 636, "LOGG", PAPER, "list"],
];

const HUB = "664 369";

/** The lines, drawn once and never repainted. */
const LINES = [
  "M118 147Q199 214 298 249",
  "M64 250Q181 236 298 249",
  "M66 452Q202 373 298 249",
  "M126 351Q277 382 430 369",
  "M128 554Q265 439 430 369",
  "M316 100Q317 176 298 249",
  "M316 100Q186 289 296 490",
  "M300 630Q310 560 296 490",
  "M66 452Q184 451 296 490",
  "M298 249Q353 321 430 369",
  "M296 490Q352 418 430 369",
  "M430 369Q500 320 540 245",
  "M430 369Q500 423 540 503",
  `M540 245Q589 320 ${HUB}`,
  `M540 503Q589 424 ${HUB}`,
  `M430 369Q547 369 ${HUB}`,
  `M${HUB}Q671 254 650 141`,
  `M${HUB}Q714 265 790 178`,
  `M${HUB}Q654 488 676 606`,
  `M${HUB}Q740 324 826 301`,
  `M${HUB}Q743 415 832 439`,
  "M832 439Q884 449 928 478",
  `M${HUB}Q758 496 892 578`,
];
const DASHED = [`M520 636Q557 484 ${HUB}`, "M892 578Q697 548 520 636"];

/** The team's bots: thirty small dots in six rows. */
const TEAM = Array.from({ length: 30 }, (_, i) => {
  const row = Math.floor(i / 5);
  return [(row % 2 ? 913 : 906) + 15 * (i % 5), 196 + 15 * row] as const;
});
/** Lines from Samarbete to some of them, with the control point pulled up a little. */
const TEAM_LINES = [0, 3, 6, 9, 12, 15, 18, 21, 24, 27].map((i) => {
  const [x, y] = TEAM[i]!;
  return `M826 301Q${Math.round((826 + x) / 2 + 8)} ${Math.round((301 + y) / 2 - 14)} ${x} ${y}`;
});

/** The moving dots: colour, seconds for one trip, how far into the trip they start, the line, backwards. */
const DOTS: [string, number, number, string, boolean?][] = [
  [PAPER, 6.5, 3.2, LINES[0]!],
  [PAPER, 7.2, 4, LINES[1]!],
  [PAPER, 8.4, 1, LINES[2]!],
  [PAPER, 6, 1.5, LINES[3]!],
  [PAPER, 8.8, 3.9, LINES[4]!],
  [PAPER, 5.6, 2.8, LINES[5]!],
  [PAPER, 5.2, 0.4, LINES[7]!],
  [BRONZE, 4.4, 3.9, LINES[9]!],
  [BRONZE, 4.4, 2.6, LINES[9]!],
  [BRONZE, 4.8, 2, LINES[10]!],
  [BRONZE, 4, 1.1, LINES[11]!],
  [BRONZE, 4.6, 3.6, LINES[12]!],
  [BRONZE, 3.8, 2.5, LINES[13]!],
  [BRONZE, 3.8, 0.3, LINES[13]!],
  [BRONZE, 4.2, 2.1, LINES[14]!],
  [BRONZE, 5, 1.2, LINES[15]!],
  [BLUE, 4.6, 3.1, LINES[16]!],
  [BLUE, 5.4, 0.7, LINES[16]!, true],
  [BLUE, 5.2, 2.9, LINES[17]!],
  [BLUE, 6, 2.5, LINES[17]!, true],
  [BLUE, 5.6, 1, LINES[18]!],
  [BLUE, 6.4, 0.3, LINES[18]!, true],
  [GREEN, 3.6, 3.4, LINES[19]!],
  [GREEN, 3.6, 1.7, LINES[19]!],
  [GREEN, 4, 0.5, LINES[20]!],
  [GREEN, 3.4, 1.5, LINES[21]!],
  [GREEN, 6.4, 6.1, LINES[22]!],
  ["#c9b48a", 7, 1.3, DASHED[0]!],
  [GREEN, 3, 1.3, TEAM_LINES[1]!],
  [GREEN, 3.8, 2.1, TEAM_LINES[3]!],
  [GREEN, 3, 2, TEAM_LINES[5]!],
  [GREEN, 3.8, 1.1, TEAM_LINES[7]!],
  [GREEN, 3, 0.5, TEAM_LINES[9]!],
];

const layer = { position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" } as const;
const svg = { viewBox: "0 0 1000 900", preserveAspectRatio: "xMidYMin meet", "aria-hidden": true, style: layer } as const;
const label = { textAnchor: "middle", fontSize: 9.5, letterSpacing: 1.2, fill: "#a9a69b", stroke: INK, strokeWidth: 3.5, paintOrder: "stroke" } as const;

export function SignInFlow() {
  return (
    <section
      aria-label="Så arbetar Redaktionen"
      className="relative hidden min-h-dvh flex-1 overflow-hidden lg:block"
      style={{
        color: PAPER,
        backgroundColor: INK,
        backgroundImage:
          "radial-gradient(ellipse at 62% 48%, rgba(224,172,92,.10), transparent 58%), radial-gradient(rgba(243,241,234,.07) 1px, transparent 1.2px)",
        backgroundSize: "100% 100%, 22px 22px",
      }}
      data-testid="sign-in-flow"
    >
      <svg {...svg}>
        <g fill="none" stroke={PAPER}>
          <g strokeOpacity={0.13}>
            {LINES.map((d) => (
              <path key={d} d={d} />
            ))}
          </g>
          <g strokeOpacity={0.1} strokeDasharray="3 5">
            {DASHED.map((d) => (
              <path key={d} d={d} />
            ))}
          </g>
          <g strokeOpacity={0.08} strokeWidth={0.8}>
            {TEAM_LINES.map((d) => (
              <path key={d} d={d} />
            ))}
          </g>
        </g>
        <g fill={GREEN} fillOpacity={0.28}>
          {TEAM.map(([x, y]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r={2.6} />
          ))}
        </g>
        <text x={940} y={296} {...label} fill={PAPER} fillOpacity={0.42} stroke="none" letterSpacing={1.4}>
          TEAMETS BOTS
        </text>
      </svg>

      <svg {...svg} className="flow-motion">
        {DOTS.map(([fill, dur, into, path, back], i) => (
          <circle key={i} r={2.6} fill={fill}>
            <animateMotion
              dur={`${dur}s`}
              begin={`-${into}s`}
              repeatCount="indefinite"
              path={path}
              {...(back ? { keyPoints: "1;0", keyTimes: "0;1", calcMode: "linear" } : {})}
            />
          </circle>
        ))}
        <circle cx={664} cy={369} r={38} fill="none" stroke={BRONZE} strokeWidth={1.2}>
          <animate attributeName="r" values="38;74" dur="4s" repeatCount="indefinite" />
          <animate attributeName="stroke-opacity" values="0.45;0" dur="4s" repeatCount="indefinite" />
        </circle>
      </svg>

      <svg {...svg}>
        {NODES.map(([x, y, text, color, icon, round], i) => (
          <g key={i}>
            <g transform={`translate(${x - 15} ${y - 15})`}>
              <rect width={30} height={30} rx={round ? 15 : 8} fill="#1f1d18" stroke={color} strokeOpacity={0.38} />
              <g transform="translate(3 3)" fill="none" stroke={color} strokeOpacity={0.85} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
                {ICONS[icon]}
              </g>
            </g>
            <text x={x} y={y + 30} {...label}>
              {text}
            </text>
          </g>
        ))}
        <circle cx={664} cy={369} r={54} fill="none" stroke={BRONZE} strokeOpacity={0.16} />
        <circle cx={664} cy={369} r={36} fill={PAPER} />
        <text x={664} y={381} textAnchor="middle" fontSize={32} fontWeight={600} fill="#1b1a17">
          R
        </text>
        <text x={664} y={441} textAnchor="middle" fontSize={10} letterSpacing={1.6} fontWeight={600} fill={PAPER} fillOpacity={0.7}>
          REDAKTIONEN
        </text>
      </svg>

      <div
        className="absolute inset-x-0 bottom-0 px-8 pt-12 pb-8 xl:px-10 xl:pb-9"
        style={{ background: "linear-gradient(180deg, rgba(21,20,15,0), rgba(21,20,15,.9) 40%)" }}
      >
        <p className="max-w-xl text-[clamp(28px,3.1vw,46px)] leading-[1.06] font-semibold tracking-tight">
          Dina bots. Dina verktyg.
          <br />
          En redaktion.
        </p>
        <p className="mt-3 max-w-lg text-[clamp(13px,1.05vw,15px)] leading-normal" style={{ color: "rgba(243,241,234,.66)" }}>
          Mejl, kalender, bokföring och webben kommer in från vänster. Dina bots läser, minns och hjälps åt. Du bestämmer vad som går ut.
        </p>
      </div>
    </section>
  );
}
