import { CircleAlert } from "lucide-react";
import { cn } from "@/lib/cn";
import { forwardRef } from "react";

const INPUT =
  "w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm transition-shadow text-text placeholder:text-text-3 focus:border-accent focus:outline-none focus-visible:outline-none focus:ring-4 focus:ring-accent/15 disabled:opacity-60";


export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: React.ReactNode;
  htmlFor: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-[13.5px] font-medium text-text">
        {label}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-text-3">{hint}</p>}
      {error && (
        <p role="alert" className="flex items-start gap-1 text-xs text-danger">
          <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

export const TextInput = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function TextInput({ className = "", ...rest }, ref) {
    return <input ref={ref} className={cn(INPUT, "h-9 py-0", className)} {...rest} />;
  },
);

export const TextArea = forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function TextArea({ className = "", ...rest }, ref) {
    return <textarea ref={ref} className={cn(INPUT, "resize-y leading-relaxed", className)} {...rest} />;
  },
);

export function Select({ className = "", ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(INPUT, "h-9 py-0 pr-8", className)} {...rest} />;
}


export function ErrorText({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return (
    <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-[13.5px] text-text">
      <CircleAlert className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <span>{error}</span>
    </p>
  );
}
