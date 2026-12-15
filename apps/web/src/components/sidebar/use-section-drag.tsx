"use client";

import type { Bot, BotSection } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "@/lib/api";
import { qk, upsertBot } from "@/lib/queries";
import { BotAvatar } from "../ui/avatar";
import { useToast } from "../ui/toast";

export const NO_SECTION = "none";

type Drag = {
  link: HTMLAnchorElement;
  bot: Bot;
  pointer: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  moving: boolean;
  target?: string;
  frame?: number;
};

/** Pointer capture keeps a drag local to this sidebar. Never accept a file, URL or bot id from a drop. */
export function useSectionDrag(bots: Bot[], sections: BotSection[], reveal: (id: string) => void) {
  const toast = useToast();
  const qc = useQueryClient();
  const area = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const skipClick = useRef(false);
  const [moving, setMoving] = useState<Bot | null>(null);
  const [target, setTarget] = useState<string>();
  // A local projection keeps live bot status updates intact, even if saving the move fails.
  const [pending, setPending] = useState(new Map<string, string | null>());
  const visible = pending.size ? bots.map((b) => pending.has(b.id) ? { ...b, sectionId: pending.get(b.id)! } : b) : bots;

  async function save(bot: Bot, id: string) {
    const sectionId = id === NO_SECTION ? null : id;
    if (pending.has(bot.id) || sectionId === bot.sectionId || (sectionId && !sections.some((s) => s.id === sectionId))) return;
    if (sectionId) reveal(sectionId);
    setPending((old) => new Map(old).set(bot.id, sectionId));
    try {
      const result = await api.updateBot(bot.id, { sectionId });
      upsertBot(qc, result.bot);
    } catch (error) {
      toast.error(error);
      void qc.invalidateQueries({ queryKey: qk.sections });
      void qc.invalidateQueries({ queryKey: qk.bots });
    } finally {
      setPending((old) => {
        const next = new Map(old);
        next.delete(bot.id);
        return next;
      });
    }
  }

  function stop() {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.frame != null) cancelAnimationFrame(d.frame);
    if (d.link.hasPointerCapture(d.pointer)) d.link.releasePointerCapture(d.pointer);
    setMoving(null);
    setTarget(undefined);
  }

  useEffect(() => {
    if (!moving) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        stop();
      }
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", stop);
      if (drag.current?.frame != null) cancelAnimationFrame(drag.current.frame);
    };
  }, [moving]);

  function destination(d: Drag) {
    const el = document.elementFromPoint(d.x, d.y)?.closest<HTMLElement>("[data-section-drop]");
    if (!el || !area.current?.contains(el)) return;
    const id = el.dataset.sectionDrop;
    return id !== (d.bot.sectionId ?? NO_SECTION) ? id : undefined;
  }

  // Scroll a long list at its edges, including when a finger stays still.
  function paint(d: Drag) {
    if (drag.current !== d) return;
    if (!d.link.isConnected) return stop();
    if (preview.current) {
      const x = Math.max(6, Math.min(d.x + 10, window.innerWidth - preview.current.offsetWidth - 6));
      const y = d.y < 64 ? d.y + 14 : d.y - 56;
      preview.current.style.transform = "translate3d(" + x + "px," + y + "px,0)";
      preview.current.style.visibility = "visible";
    }
    const nav = area.current?.closest("nav");
    const box = nav?.getBoundingClientRect();
    let scroll = false;
    if (nav && box && d.x >= box.left && d.x < box.right && d.y >= box.top && d.y < box.bottom) {
      const speed = Math.max(0, d.y - box.bottom + 44) - Math.max(0, box.top + 44 - d.y);
      if (speed) {
        const before = nav.scrollTop;
        nav.scrollTop += Math.sign(speed) * Math.ceil(Math.abs(speed) / 4);
        scroll = nav.scrollTop !== before;
      }
    }
    const id = destination(d);
    if (id !== d.target) {
      d.target = id;
      setTarget(id);
    }
    d.frame = scroll || !preview.current ? requestAnimationFrame(() => paint(d)) : undefined;
  }

  function start(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    skipClick.current = false;
    if (!(e.target instanceof Element) || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const link = e.target.closest<HTMLAnchorElement>("a[data-drag-bot]");
    if (!link || !e.currentTarget.contains(link)) return;
    const bot = bots.find((b) => b.id === link.dataset.dragBot);
    if (!bot || pending.has(bot.id)) return;
    if (e.pointerType !== "mouse") {
      // The rest of the row still scrolls, navigates and offers the long press menu.
      if (!e.target.closest("[data-drag-handle]")) return;
      e.stopPropagation();
    }
    link.setPointerCapture(e.pointerId);
    drag.current = { link, bot, pointer: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, moving: false };
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!d.moving) {
      if (Math.hypot(d.x - d.startX, d.y - d.startY) < 7) return;
      d.moving = true;
      skipClick.current = true;
      setMoving(d.bot);
    }
    if (d.frame == null) d.frame = requestAnimationFrame(() => paint(d));
  }

  function finish(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const id = d.moving ? destination({ ...d, x: e.clientX, y: e.clientY }) : undefined;
    stop();
    if (id && bots.some((b) => b.id === d.bot.id && b.sectionId === d.bot.sectionId)) void save(d.bot, id);
  }

  const cancel = (e: PointerEvent<HTMLDivElement>) => { if (drag.current?.pointer === e.pointerId) stop(); };
  return {
    visible,
    target,
    bindings: {
      ref: area,
      onPointerDownCapture: start, onPointerMove: move, onPointerUp: finish,
      onPointerCancel: cancel, onLostPointerCapture: cancel,
      onClickCapture: (e: React.MouseEvent) => {
        if (!skipClick.current || !e.detail) return;
        skipClick.current = false;
        e.preventDefault();
        e.stopPropagation();
      },
    },
    preview: moving && createPortal(
      <div ref={preview} aria-hidden="true" className="pointer-events-none invisible fixed top-0 left-0 z-[100] flex max-w-[220px] items-center gap-2 rounded-xl border border-accent bg-surface px-3 py-2 text-sm font-medium shadow-pop">
        <BotAvatar avatar={moving.avatar} size={24} />
        <span className="truncate">{moving.name}</span>
      </div>, document.body),
  };
}
