"use client";

import type { Bot } from "@redaktionen/shared";
import { Check, ChevronRight, MoreHorizontal } from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { useBotActions } from "./bot-actions";

const CONTENT =
  "z-50 min-w-[190px] rounded-lg border border-line bg-surface p-1 text-[13.5px] shadow-pop focus:outline-none";
const ITEM =
  "flex h-8 cursor-default items-center rounded-md px-2.5 outline-none select-none data-[highlighted]:bg-surface-2";
const SEP = "my-1 h-px bg-line";

export function BotDropdown({ bot, triggerClassName = "", testId }: { bot: Bot; triggerClassName?: string; testId?: string }) {
  const actions = useBotActions(bot);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={`Fler val för ${bot.name}`}
        data-testid={testId}
        className={`inline-flex size-7 items-center justify-center rounded-md text-text-2 hover:bg-surface-3 hover:text-text data-[state=open]:bg-surface-3 ${triggerClassName}`}
      >
        <MoreHorizontal className="size-4" aria-hidden />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={CONTENT} align="end" sideOffset={4}>
          {actions.map((a) => (
            <div key={a.key}>
              {a.separatorBefore && <DropdownMenu.Separator className={SEP} />}
              {a.children ? (
                <DropdownMenu.Sub>
                  <DropdownMenu.SubTrigger className={`${ITEM} data-[state=open]:bg-surface-2`} data-testid={`bot-menu-${a.key}`}>
                    {a.label}
                    <ChevronRight className="ml-auto size-3.5 text-text-3" aria-hidden />
                  </DropdownMenu.SubTrigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.SubContent className={CONTENT} sideOffset={4}>
                      {a.children.map((c) => (
                        <div key={c.key}>
                          {c.separatorBefore && <DropdownMenu.Separator className={SEP} />}
                          <DropdownMenu.Item className={ITEM} onSelect={c.onSelect}>
                            <span className="truncate">{c.label}</span>
                            {c.checked && <Check className="ml-auto size-3.5 shrink-0" aria-label="vald" />}
                          </DropdownMenu.Item>
                        </div>
                      ))}
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
              ) : (
                <DropdownMenu.Item className={`${ITEM} ${a.danger ? "text-danger" : ""}`} onSelect={a.onSelect}>
                  {a.label}
                </DropdownMenu.Item>
              )}
            </div>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function BotContextMenu({ bot, children }: { bot: Bot; children: React.ReactNode }) {
  const actions = useBotActions(bot);
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={CONTENT}>
          {actions.map((a) => (
            <div key={a.key}>
              {a.separatorBefore && <ContextMenu.Separator className={SEP} />}
              {a.children ? (
                <ContextMenu.Sub>
                  <ContextMenu.SubTrigger className={`${ITEM} data-[state=open]:bg-surface-2`} data-testid={`bot-menu-${a.key}`}>
                    {a.label}
                    <ChevronRight className="ml-auto size-3.5 text-text-3" aria-hidden />
                  </ContextMenu.SubTrigger>
                  <ContextMenu.Portal>
                    <ContextMenu.SubContent className={CONTENT} sideOffset={4}>
                      {a.children.map((c) => (
                        <div key={c.key}>
                          {c.separatorBefore && <ContextMenu.Separator className={SEP} />}
                          <ContextMenu.Item className={ITEM} onSelect={c.onSelect}>
                            <span className="truncate">{c.label}</span>
                            {c.checked && <Check className="ml-auto size-3.5 shrink-0" aria-label="vald" />}
                          </ContextMenu.Item>
                        </div>
                      ))}
                    </ContextMenu.SubContent>
                  </ContextMenu.Portal>
                </ContextMenu.Sub>
              ) : (
                <ContextMenu.Item className={`${ITEM} ${a.danger ? "text-danger" : ""}`} onSelect={a.onSelect}>
                  {a.label}
                </ContextMenu.Item>
              )}
            </div>
          ))}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
