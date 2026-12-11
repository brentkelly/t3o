/**
 * T3o: the snooze presets (an hour, this evening, tomorrow, next week) and a date and time.
 * Controlled, so Alt+S opens it from the keyboard.
 */
import { useState } from "react";
import { AlarmClockIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Popover, PopoverTrigger } from "../../components/ui/popover";
import { BoardPopoverPopup } from "../ui/BoardPopoverPopup";
import { boardInboxCustomSnooze, boardInboxSnoozePresets } from "./boardInboxPresentation";

export function BoardInboxSnoozePopover({
  openedAt,
  onOpenChange,
  onSnooze,
  className,
  shortcut,
}: {
  /** When it opened, by any route (trigger, Alt+S, a swipe): the presets count from it. Null
      while closed. */
  readonly openedAt: number | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSnooze: (until: number) => void;
  readonly className?: string;
  readonly shortcut: string | null;
}) {
  const open = openedAt !== null;
  const nowMs = openedAt ?? 0;
  const [custom, setCustom] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) setCustom("");
  }
  const customUntil = boardInboxCustomSnooze(custom, nowMs);
  const choose = (until: number) => {
    onOpenChange(false);
    onSnooze(until);
  };
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <button
            className={cn(
              "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-input px-2.5 font-medium text-board-12-5 text-foreground hover:bg-accent max-sm:min-h-11",
              className,
            )}
            type="button"
          />
        }
        title={shortcut === null ? "Snooze" : `Snooze (${shortcut})`}
      >
        <AlarmClockIcon aria-hidden className="size-3.5" />
        Snooze
      </PopoverTrigger>
      <BoardPopoverPopup align="start" className="w-[240px]" inset="2.5">
        <div className="text-board-11 font-semibold uppercase tracking-board-6 text-muted-foreground">
          Snooze until
        </div>
        <div className="mt-1.5 flex flex-col">
          {boardInboxSnoozePresets(nowMs).map((preset) => (
            <button
              className="flex min-h-8 items-center rounded-md px-2 text-left text-board-12-5 text-foreground hover:bg-accent max-sm:min-h-11"
              key={preset.id}
              onClick={() => choose(preset.until)}
              type="button"
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <input
            aria-label="Snooze until a date and time"
            className="h-[30px] min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-board-12-5 text-foreground outline-none focus-visible:border-ring"
            onChange={(event) => setCustom(event.target.value)}
            type="datetime-local"
            value={custom}
          />
          <button
            className="h-[30px] shrink-0 rounded-md border border-input px-2 font-medium text-board-12 text-foreground hover:bg-accent disabled:opacity-50"
            disabled={customUntil === null}
            onClick={() => {
              if (customUntil !== null) choose(customUntil);
            }}
            type="button"
          >
            Set
          </button>
        </div>
      </BoardPopoverPopup>
    </Popover>
  );
}
