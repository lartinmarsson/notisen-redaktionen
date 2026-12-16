"use client";

import { Check, Monitor, Moon, Sun } from "lucide-react";
import { type ThemeChoice, setThemeChoice, useThemeChoice } from "@/lib/theme";
import { setLiveReplies, useLiveReplies } from "@/lib/live-replies";
import { Switch } from "../ui/switch";

const OPTIONS: { value: ThemeChoice; label: string; hint: string; Icon: typeof Sun }[] = [
  { value: "light", label: "Ljust", hint: "Alltid ljust", Icon: Sun },
  { value: "dark", label: "Mörkt", hint: "Alltid mörkt", Icon: Moon },
  { value: "system", label: "Följ datorn", hint: "Byter när datorn eller telefonen byter", Icon: Monitor },
];

/** A small picture of the app in each mode, drawn with fixed colours so it shows that mode whatever is active. */
function Preview({ mode }: { mode: "light" | "dark" | "split" }) {
  const pane = (dark: boolean) => (
    <div className={`flex h-full flex-1 gap-1 p-1.5 ${dark ? "bg-[#151413]" : "bg-[#f6f4f1]"}`}>
      <div className={`w-1/3 rounded-[3px] ${dark ? "bg-[#1d1c1a]" : "bg-white"}`}>
        <div className={`m-1 h-1.5 rounded-full ${dark ? "bg-[#3a1d1b]" : "bg-[#fbeceb]"}`} />
        <div className={`m-1 h-1 w-2/3 rounded-full ${dark ? "bg-[#2f2d2a]" : "bg-[#e9e5df]"}`} />
      </div>
      <div className="flex flex-1 flex-col justify-end gap-1">
        <div className={`ml-auto h-1.5 w-1/2 rounded-full ${dark ? "bg-[#2a2825]" : "bg-[#eee9e2]"}`} />
        <div className={`h-1.5 w-2/3 rounded-full ${dark ? "bg-[#2f2d2a]" : "bg-[#e9e5df]"}`} />
        <div className={`flex h-2.5 items-center justify-end rounded-full px-0.5 ${dark ? "bg-[#1d1c1a]" : "bg-white"}`}>
          <div className={`size-1.5 rounded-full ${dark ? "bg-[#f2665f]" : "bg-[#d42a24]"}`} />
        </div>
      </div>
    </div>
  );
  return (
    <div className="flex h-[72px] overflow-hidden rounded-md border border-line" aria-hidden>
      {mode === "light" && pane(false)}
      {mode === "dark" && pane(true)}
      {mode === "split" && (
        <>
          {pane(false)}
          {pane(true)}
        </>
      )}
    </div>
  );
}

export function DesignSection() {
  const choice = useThemeChoice();
  const live = useLiveReplies();
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <section>
        <h3 className="text-[15px] font-semibold">Utseende</h3>
        <p className="mt-1 text-[13.5px] text-text-2">Gäller den här datorn eller telefonen.</p>
        <div role="radiogroup" aria-label="Utseende" className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {OPTIONS.map(({ value, label, hint, Icon }) => {
            const on = choice === value;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setThemeChoice(value)}
                data-testid={`theme-${value}`}
                className={`flex flex-col gap-2.5 rounded-xl border p-2.5 text-left transition-colors ${
                  on ? "border-accent bg-accent-soft/60 ring-1 ring-accent" : "border-line hover:border-line-strong hover:bg-surface-2"
                }`}
              >
                <Preview mode={value === "system" ? "split" : value} />
                <span className="flex items-center gap-2 px-0.5">
                  <Icon className={`size-4 shrink-0 ${on ? "text-accent-text" : "text-text-2"}`} aria-hidden />
                  <span className="flex-1 text-[14px] font-medium">{label}</span>
                  {on && <Check className="size-4 text-accent-text" aria-hidden />}
                </span>
                <span className="px-0.5 text-[12.5px] leading-snug text-text-3">{hint}</span>
              </button>
            );
          })}
        </div>
      </section>
      <section className="flex items-center justify-between gap-5 border-t border-line pt-5">
        <div>
          <h3 className="text-[15px] font-semibold">Visa svaret medan det skrivs</h3>
          <p className="mt-1 text-[13.5px] text-text-2">Som standard visas tre punkter tills hela svaret är klart.</p>
        </div>
        <Switch label="Visa svaret medan det skrivs" checked={live} onCheckedChange={setLiveReplies} />
      </section>
    </div>
  );
}
