"use client";

import { useEffect, useRef, useState } from "react";
import { useUpdateGuard } from "@/lib/update-guard";

/**
 * Local edit state for a server value. When the server value changes (another tab, the
 * menu, realtime) the draft follows it — unless the person has started editing.
 */
export function useSyncedDraft<T>(value: T): [T, (v: T) => void, boolean] {
  const [draft, setDraft] = useState(value);
  const prev = useRef(value);
  useEffect(() => {
    if (JSON.stringify(prev.current) === JSON.stringify(value)) return;
    setDraft((d) => (JSON.stringify(d) === JSON.stringify(prev.current) ? value : d));
    prev.current = value;
  }, [value]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(value);
  useUpdateGuard(dirty ? "edit" : null);
  return [draft, setDraft, dirty];
}
