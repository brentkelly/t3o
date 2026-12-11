/**
 * T3o: how the inbox words and times things. Pure, so the page stays dumb and these are tested
 * without rendering.
 */
import type { BoardInboxCardReason, BoardInboxItem, BoardInboxItemType } from "@t3tools/contracts";

export const BOARD_INBOX_TYPE_LABELS: Record<BoardInboxItemType, string> = {
  question: "Question",
  approval: "Approval",
  plan: "Plan",
  "sign-off": "Sign-off",
  failed: "Failed",
  stalled: "Stalled",
  info: "Info",
};

/** The prompt line a card item shows when its thread's own words are not to hand. */
const CARD_REASON_PROMPTS: Record<BoardInboxCardReason, string> = {
  input: "The agent asked a question",
  permission: "The agent needs permission",
  split: "Approve the split into child cards",
  plan: "Review and approve the plan",
  ready: "Ready for merge: sign it off",
  "merge-gave-up": "Auto-merge gave up: decide what happens",
  "ci-stopped": "CI stopped and needs you",
  stalled: "The step stalled and the board cannot recover it",
  "no-pr": "At merge with no pull request",
  held: "Held for a human",
  stopped: "The step stopped",
  "review-held": "The review loop is held",
  "review-stuck": "The review loop needs your call",
  done: "Done",
};

export function boardInboxPrompt(item: BoardInboxItem): string {
  if (item.kind === "card") return CARD_REASON_PROMPTS[item.reason];
  switch (item.reason) {
    case "request":
      return item.type === "question" ? "The agent asked a question" : "The agent needs approval";
    case "question":
      return "The agent ended its turn with a question";
    case "failed":
      return "The run failed";
    case "completed":
      return "The run finished";
  }
}

/** The row's second line: the thread's own words, else the reason. */
export function boardInboxRowPreview(item: BoardInboxItem, threadPreview: string | null): string {
  if (item.kind === "thread") return item.preview ?? boardInboxPrompt(item);
  return threadPreview ?? (item.detail === "" ? boardInboxPrompt(item) : item.detail);
}

/** A compact age: `45s`, `12m`, `5h`, `3d`. */
export function boardInboxAge(sinceMs: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - sinceMs) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function boardInboxWait(item: BoardInboxItem, now: number): string | null {
  if (item.waitingSince === null) return null;
  const since = Date.parse(item.waitingSince);
  return Number.isNaN(since) ? null : boardInboxAge(since, now);
}

export interface BoardInboxSnoozePreset {
  readonly id: "hour" | "evening" | "tomorrow" | "next-week";
  readonly label: string;
  readonly until: number;
}

const EVENING_HOUR = 18;
const MORNING_HOUR = 9;

/**
 * The snooze menu's presets in local time: an hour, this evening (dropped once evening has
 * begun), tomorrow morning and next Monday morning.
 */
export function boardInboxSnoozePresets(now: number): ReadonlyArray<BoardInboxSnoozePreset> {
  const at = (days: number, hour: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(hour, 0, 0, 0);
    return date.getTime();
  };
  const daysToMonday = (1 - new Date(now).getDay() + 7) % 7 || 7;
  const presets: Array<BoardInboxSnoozePreset> = [
    { id: "hour", label: "In 1 hour", until: now + 60 * 60 * 1000 },
  ];
  const evening = at(0, EVENING_HOUR);
  if (evening > now + 30 * 60 * 1000) {
    presets.push({ id: "evening", label: "This evening", until: evening });
  }
  presets.push({ id: "tomorrow", label: "Tomorrow morning", until: at(1, MORNING_HOUR) });
  presets.push({
    id: "next-week",
    label: "Next week",
    until: at(daysToMonday, MORNING_HOUR),
  });
  return presets;
}

/** A local `datetime-local` value as epoch millis, or null when empty or in the past. */
export function boardInboxCustomSnooze(value: string, now: number): number | null {
  if (value === "") return null;
  const until = new Date(value).getTime();
  return Number.isNaN(until) || until <= now ? null : until;
}

/** The return time as the Snoozed list shows it. */
export function boardInboxReturnLabel(until: number, now: number): string {
  const date = new Date(until);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sameDay = new Date(now).toDateString() === date.toDateString();
  if (sameDay) return time;
  return `${date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}, ${time}`;
}
