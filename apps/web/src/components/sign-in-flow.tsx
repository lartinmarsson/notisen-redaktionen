import styles from "./sign-in-flow.module.css";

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

// Percentages keep the links attached to the icons at every aspect ratio. Only the paths stretch.
// The centre of each scene is the sign-in card itself.
type Point = readonly [number, number] | Node;
type Node = readonly [number, number, string, string, Icon | "team"];
type Link = readonly [Point, Point, number, string?];

const center = [50, 50] as const;
const mail = [8, 18, "E-post", PAPER, "mail"] as const;
const calendar = [5.5, 37, "Kalender", PAPER, "calendar"] as const;
const web = [14, 47, "Webben", PAPER, "globe"] as const;
const docs = [7, 62, "Dokument", PAPER, "doc"] as const;
const ledger = [18, 68, "Bokföring", PAPER, "ledger"] as const;
const chat = [21, 10, "Chatt", PAPER, "chat"] as const;
const phone = [31, 74, "Telefoni", PAPER, "phone"] as const;
const apps = [20.5, 29, "Kopplingar", BRONZE, "plug"] as const;
const tasks = [26, 60, "Rutiner", BRONZE, "clock"] as const;
const bot = [26.5, 45, "Din bot", BRONZE, "bot"] as const;
const review = [34, 22, "Granskning", BRONZE, "shield"] as const;
const memory = [42, 78, "Minne", BRONZE, "ledger"] as const;
const owner = [48, 12, "Du", BLUE, "person"] as const;
const colleague = [63, 17, "Kollega", BLUE, "person"] as const;
const team = [89, 21, "Teamets bots", GREEN, "team"] as const;
const work = [75, 35, "Samarbete", GREEN, "plug"] as const;
const approved = [76, 56, "Godkänt", GREEN, "check"] as const;
const sent = [92, 63, "Skickat", GREEN, "mail"] as const;
const brief = [85, 84, "Morgonbrief", GREEN, "doc"] as const;
const editor = [68, 75, "Kollega", BLUE, "person"] as const;
const log = [55, 88, "Logg", PAPER, "list"] as const;

const desktop = {
  nodes: [mail, calendar, web, docs, ledger, chat, phone, apps, tasks, bot, review, memory,
    owner, colleague, team, work, approved, sent, brief, editor, log],
  links: [
    [mail, apps, 2, PAPER], [chat, apps, -1.5, PAPER], [calendar, apps, -2.2, PAPER],
    [docs, apps, -2], [web, bot, 1.6, PAPER], [docs, tasks, -2, PAPER],
    [ledger, tasks, -1, PAPER], [phone, tasks, 2], [tasks, bot, -2, BRONZE],
    [apps, bot, 1, BRONZE], [apps, review, -3], [bot, review, 3, BRONZE],
    [review, center, 2, BRONZE], [bot, center, -2, BRONZE], [tasks, center, 4, BRONZE],
    [memory, center, -5, BRONZE], [owner, center, -4, BLUE], [colleague, center, 4, BLUE],
    [center, editor, 3, BLUE], [center, work, -3, GREEN], [work, team, -3, GREEN],
    [center, approved, 2, GREEN], [approved, sent, -2, GREEN], [center, brief, 6, GREEN],
    [center, log, 3], [log, brief, 2],
  ],
} as const;

// On phones the flow enters from above and leaves below. Keep the centre clear for longer text.
const inbox = [15, 15, "E-post", PAPER, "mail"] as const;
const conversation = [50, 8, "Chatt", PAPER, "chat"] as const;
const search = [85, 17, "Webben", PAPER, "globe"] as const;
const reporter = [35, 22, "Din bot", BRONZE, "bot"] as const;
const check = [65, 77, "Godkänt", GREEN, "check"] as const;
const friend = [14, 81, "Kollega", BLUE, "person"] as const;
const summary = [47, 91, "Morgonbrief", GREEN, "doc"] as const;
const outgoing = [86, 87, "Skickat", GREEN, "mail"] as const;
const portrait = {
  nodes: [inbox, conversation, search, reporter, check, friend, summary, outgoing],
  links: [
    [inbox, reporter, -2, PAPER], [conversation, reporter, 2, PAPER], [search, center, -2, PAPER],
    [reporter, center, 3, BRONZE], [center, check, -2, GREEN], [center, friend, 4, BLUE],
    [center, summary, -3, GREEN], [check, outgoing, -2, GREEN],
  ],
} as const;

// Separate the static links and moving dots so the background and labels are never repainted.
function Network({ scene, compact = false }: {
  scene: { nodes: readonly Node[]; links: readonly Link[] }; compact?: boolean;
}) {
  const scale = compact ? 4 : 16;
  const height = compact ? 8 : 9;
  const paths = scene.links.map(([[x, y], [toX, toY], bend, color]) => {
    const cx = (x + toX) / 2 + (Math.abs(toX - x) < 6 ? bend : 0);
    const cy = (y + toY) / 2 + (Math.abs(toX - x) < 6 ? 0 : bend);
    return { color, d: `M${x * scale} ${y * height}Q${cx * scale} ${cy * height} ${toX * scale} ${toY * height}` };
  });
  const canvas = {
    viewBox: `0 0 ${100 * scale} ${100 * height}`,
    preserveAspectRatio: "none", width: "100%", height: "100%",
  } as const;

  return (
    <div className={compact ? styles.portrait : styles.desktop}>
      <svg {...canvas} className="absolute inset-0" fill="none" stroke={PAPER} strokeOpacity={0.16}>
        {paths.map(({ d, color }) => (
          <path key={d} d={d} vectorEffect="non-scaling-stroke" strokeDasharray={color ? undefined : "3 5"} />
        ))}
      </svg>
      <svg {...canvas} className="flow-motion absolute inset-0">
        {paths.map(({ d, color }, i) => color && (
          <circle key={d} r={2.25} fill={color}>
            <animateMotion dur={`${4.5 + (i % 5) * 0.8}s`} begin={`-${(i * 13) % 37 / 5}s`} repeatCount="indefinite" path={d} />
          </circle>
        ))}
      </svg>
      {scene.nodes.map(([x, y, name, color, icon]) => (
        <div key={x + "-" + y} style={{ left: x + "%", top: y + "%", color }} className={styles.node}>
          {icon === "team" ? (
            <div className={styles.team} />
          ) : (
            <svg viewBox="0 0 32 32" width={34} height={34}>
              <rect x={1} y={1} width={30} height={30} rx={icon === "person" ? 15 : 8}
                fill="#211f1a" stroke="currentColor" strokeOpacity={0.38} />
              <g transform="translate(4 4)" fill="none" stroke="currentColor" strokeOpacity={0.9} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
                {ICONS[icon]}
              </g>
            </svg>
          )}
          <span>{name}</span>
        </div>
      ))}
    </div>
  );
}

export function SignInFlow({ decorative = false }: { decorative?: boolean }) {
  return (
    <section aria-label="Så arbetar Stringer" aria-hidden={decorative || undefined}
      className={decorative ? `${styles.background} ${styles.decorative}` : styles.background} data-testid="sign-in-flow">
      <div aria-hidden>
        <Network scene={desktop} />
        <Network scene={portrait} compact />
      </div>
      <div className={styles.caption}>
        <p>Dina bots. Dina verktyg.<br />En redaktion.</p>
        <p>Mejl, kalender, bokföring och webben kommer in från vänster. Dina bots läser, minns och hjälps åt. Du bestämmer vad som går ut.</p>
      </div>
    </section>
  );
}
