import { useCallback, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";

type Touch = {
  id: number;
  x: number;
  y: number;
  started: number;
  width: number;
  dragging: boolean;
};

/** Drag the phone's left sheet itself. Never navigate or remount the thread underneath. */
export function useSidebarSwipe(open: boolean, close: () => void) {
  const overlay = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const touch = useRef<Touch | null>(null);
  const skipClick = useRef(false);

  const reset = useCallback((panel: HTMLDivElement) => {
    touch.current = null;
    panel.removeAttribute("data-swiping");
    panel.style.removeProperty("transform");
    if (overlay.current) {
      overlay.current.removeAttribute("data-swiping");
      overlay.current.style.removeProperty("opacity");
    }
  }, []);

  // A fast reopen can reuse the same nodes before the exit animation ends.
  useLayoutEffect(() => {
    if (!open) return;
    skipClick.current = false;
    touch.current = null;
    if (sheet.current) reset(sheet.current);
  }, [open, reset]);

  function start(e: PointerEvent<HTMLDivElement>) {
    const panel = e.currentTarget;
    if (!panel.contains(e.target as Node)) return; // Radix portals also bubble to the sheet.
    skipClick.current = false;
    if (touch.current) reset(panel);
    if (!e.isPrimary || e.pointerType !== "touch" || !(e.target instanceof Element)) return;
    if (e.target.closest("[data-drag-handle], input, textarea, select, [contenteditable=true], [aria-haspopup=menu]")) return;
    touch.current = {
      id: e.pointerId, x: e.clientX, y: e.clientY, started: e.timeStamp,
      width: panel.offsetWidth, dragging: false,
    };
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const t = touch.current;
    if (!t || t.id !== e.pointerId) return;
    const panel = e.currentTarget;
    const dx = t.x - e.clientX;
    if (!t.dragging) {
      const dy = Math.abs(e.clientY - t.y);
      if (Math.max(Math.abs(dx), dy) < 9) return;
      // Lock the direction once. A scroll that later veers left must stay a scroll.
      if (dx <= dy * 1.3) {
        touch.current = null;
        return;
      }
      t.dragging = true;
      skipClick.current = true;
      panel.setPointerCapture(e.pointerId);
      panel.setAttribute("data-swiping", "");
      overlay.current?.setAttribute("data-swiping", "");
    }
    const distance = Math.min(t.width, Math.max(0, dx));
    panel.style.transform = `translate3d(-${distance}px, 0, 0)`;
    if (overlay.current) overlay.current.style.opacity = String(1 - distance / t.width);
  }

  function finish(e: PointerEvent<HTMLDivElement>) {
    const t = touch.current;
    if (!t || t.id !== e.pointerId) return;
    touch.current = null;
    if (!t.dragging) return;
    const distance = t.x - e.clientX;
    const flick = distance >= 50 && distance >= (e.timeStamp - t.started) * 0.55;
    if (distance >= t.width * 0.28 || flick) close();
    else reset(e.currentTarget);
  }

  function cancel(e: PointerEvent<HTMLDivElement>) {
    if (touch.current?.id === e.pointerId) reset(e.currentTarget);
  }

  return {
    overlay,
    handlers: {
      ref: sheet,
      onPointerDownCapture: start,
      onPointerMove: move,
      onPointerUp: finish,
      onPointerCancel: cancel,
      onLostPointerCapture: (e: PointerEvent<HTMLDivElement>) => {
        if (e.target === e.currentTarget) cancel(e);
      },
      onClickCapture: (e: MouseEvent<HTMLDivElement>) => {
        if (!skipClick.current || !e.detail) return;
        skipClick.current = false;
        e.preventDefault();
        e.stopPropagation();
      },
    },
  };
}
