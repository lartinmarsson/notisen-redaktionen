import { ACCESSORY_COLORS, type Avatar, type AvatarAccessory, type BotCompetency } from "@redaktionen/shared";

export const ACCESSORY_NAMES: Record<AvatarAccessory, string> = {
  glasses: "Glasögon", headset: "Headset", magnifier: "Förstoringsglas", antenna: "Antenn",
  hardhat: "Skyddshjälm", camera: "Kamera", tie: "Slips",
};

const TEMPLATE_LOOK: Record<BotCompetency, AvatarAccessory> = {
  editor: "glasses", inbox: "headset", reporter: "magnifier", monitor: "antenna", operations: "tie",
};

export function professionAvatar(accessory: AvatarAccessory): Avatar {
  return { kind: "shape", shape: "circle", accessory, color: ACCESSORY_COLORS[accessory] };
}

export function templateAvatar(id: BotCompetency): Avatar {
  return professionAvatar(TEMPLATE_LOOK[id]);
}

const ink = "#262232";

/** A single flat detail. The face stays still, including when a progress arc is shown. */
export function ProfessionFace({ accessory, color, size, lightInk }: {
  accessory: AvatarAccessory; color: string; size: number; lightInk: boolean;
}) {
  const small = size < 32;
  const eye = (x: number, y: number) => <ellipse cx={x} cy={y} rx={small ? 3.3 : 2.8} ry={small ? 4.8 : 4.15} />;
  const smile = (x: number, y: number) => (
    <path d={`M${x - 5.3} ${y}q5.3 5.35 10.6 0`} fill="none" stroke="currentColor" strokeWidth={small ? 3.9 : 3.3} />
  );
  const head = (y: number, r: number) => <circle cx="32" cy={y} r={r} fill={color} />;
  const lens = (x: number) => (
    <g fill={ink}>
      <circle cx={x} cy="31.5" r="11.3" />
      <circle cx={x} cy="31.5" r={small ? 7 : 7.8} fill="#FFEEC5" />
      <ellipse cx={x} cy="31.5" rx={small ? 3 : 2.45} ry="3.8" />
    </g>
  );
  const face = () => {
    if (size < 24) return <>{head(32, 27.5)}{eye(24, 30)}{eye(40, 30)}{smile(32, 41)}</>;
    switch (accessory) {
      case "glasses": return <>
        {head(33, 26.8)}
        <path d="M6.5 28l5.5 1M52 29l5.5-1M29 30q3-2.8 6 0" fill="none" stroke={ink} strokeWidth="3.8" />
        {lens(20.3)}{lens(43.7)}{smile(32, 45)}
      </>;
      case "headset": return <>
        {head(35, 25.5)}
        <path d="M7 35v-4C7 -2 57 -2 57 31v4" fill="none" stroke="#433448" strokeWidth="6.5" />
        <path d="M8 32v-2C9 0 55 0 56 30v2" fill="none" stroke="#775A68" strokeWidth="1.8" />
        <g fill="#453348">
          <rect x="2" y="26" width="10.5" height="19" rx="5" />
          <rect x="51.5" y="26" width="10.5" height="19" rx="5" />
          <path d="M56 40Q56 52 42 51" fill="none" stroke="#453348" strokeWidth="3.8" />
          <rect x="36.8" y="47" width="10" height="7.3" rx="3.65" />
        </g>
        <path d="M4.8 31v8M59.2 31v8" stroke="#765973" strokeWidth="3.6" />
        {eye(23, 32)}{eye(39, 32)}{smile(30, 42)}
      </>;
      case "magnifier": return <>
        {head(34, 26)}{eye(42, 32)}{smile(32, 44)}
        <path d="M13 36L5.7 44.6" stroke="#42315D" strokeWidth="7.4" />
        <circle cx="21.3" cy="27.8" r="14.4" fill="#382951" />
        <circle cx="21.3" cy="27.8" r="10.45" fill="#EDE5FF" />
        <ellipse cx="22.7" cy="28.6" rx="3.9" ry="5.8" fill={ink} />
        <path d="M14.4 25.9Q15.3 22.9 18.5 21.6" fill="none" stroke="white" strokeWidth="2.45" />
      </>;
      case "antenna": return <>
        {head(38, 23.4)}
        <path d="M32 20V9" stroke="#33675C" strokeWidth="3.7" />
        <path d="M22.3 5Q17.8 10.6 22.3 16M41.7 5Q46.2 10.6 41.7 16" stroke="#57BFA1" fill="none" strokeWidth="3.25" />
        <circle cx="32" cy="10.4" r="5.5" fill="#F16D58" />
        {eye(24, 36)}{eye(40, 36)}{smile(32, 46)}
      </>;
      case "hardhat": return <>
        {head(35.4, 25)}
        <path d="M7 23C8.5 10 17 4 32 4C47 4 55.5 10 57 23Z" fill="#EF9C2E" />
        <path d="M12 22C13 11 23 5 32 5C41 5 49 12 50 22Z" fill="#FFC441" />
        <rect x="26.5" y="2" width="11" height="20" rx="3.2" fill="#FFDB65" />
        <path d="M22 9l-1.5 7m21-7 1.5 7" stroke="#EA9625" strokeWidth="2.7" />
        <rect x="3.2" y="19.5" width="57.6" height="7.8" rx="3.9" fill="#E4932A" />
        <rect x="3.2" y="18.3" width="57.6" height="6.1" rx="3" fill="#FFD153" />
        {eye(24, 36)}{eye(40, 36)}{smile(32, 46.6)}
      </>;
      case "camera": return <>
        {head(34, 26)}{eye(20.5, 32.5)}{smile(30, 45)}
        <rect x="34.8" y="15.2" width="15" height="8.5" rx="2.4" fill="#413346" />
        <rect x="27.5" y="19.3" width="33.7" height="22.2" rx="4.6" fill="#3A303F" />
        <rect x="29.3" y="21.2" width="29.7" height="3.8" rx="1.3" fill="#65546A" />
        <circle cx="44.3" cy="31.4" r="10.3" fill="#2E2634" />
        <circle cx="44.3" cy="31.4" r="8.3" fill="#D6E4FF" />
        <circle cx="44.3" cy="31.4" r="5.9" fill="#3B4461" />
        <circle cx="42" cy="29" r="2.1" fill="white" />
        <circle cx="55.8" cy="23" r="1.5" fill="#FF958A" />
      </>;
      case "tie": return <>
        {head(29.5, 25.8)}{eye(23.8, 26.5)}{eye(40.2, 26.5)}{smile(32, 37)}
        <path d="m18 46 14 3-7 8Z M46 46l-14 3 7 8Z" fill="#FAFAFF" />
        <path d="M27 48h10l-2.5 5 2.5 6-5 4-5-4 2.5-6Z" fill="#42356D" />
      </>;
    }
  };
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden color={lightInk ? "#fff" : ink}
      strokeLinecap="round" strokeLinejoin="round" fill="currentColor">{face()}</svg>
  );
}
