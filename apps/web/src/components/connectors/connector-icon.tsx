import type { ConnectorIcon as Icon } from "@redaktionen/shared";
import { BotAvatar } from "../ui/avatar";

/** A connector's icon: the same tile as a bot's initial avatar, so the two read as one family. */
export function ConnectorIcon({ icon, size = 32, className }: { icon: Icon; size?: number; className?: string }) {
  return <BotAvatar avatar={{ kind: "initial", initial: icon.initial, color: icon.color }} size={size} className={className} />;
}
