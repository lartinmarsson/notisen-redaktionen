type Tone = "neutral" | "accent" | "attention" | "danger" | "ok";

const TONES: Record<Tone, string> = {
  neutral: "bg-surface-2 text-text-2 border-line",
  accent: "bg-accent-soft text-accent-text border-transparent",
  attention: "bg-attention-soft text-attention border-attention-line/60",
  danger: "bg-danger-soft text-danger border-danger/30",
  ok: "bg-surface-2 text-ok border-line",
};

export function Badge({
  tone = "neutral",
  children,
  className = "",
}: {
  tone?: Tone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[11.5px] font-medium whitespace-nowrap ${TONES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
