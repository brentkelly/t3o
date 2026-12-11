/**
 * T3o: how a parked card reads (T3O-160). Parking is a card suspension kind; these turn its shell
 * pair (`park: [at, until]`) into the words the mark, the lists and the review view show.
 */
import type { BoardCardShell, BoardCardSuspensionChange, BoardParkList } from "@t3tools/contracts";

export const BOARD_PARK_LIST_LABELS: Readonly<Record<BoardParkList, string>> = {
  later: "Later",
  someday: "Someday/Maybe",
};

/** The card's park as the client reads it, or null when it is not parked. */
export function boardCardShellPark(card: Pick<BoardCardShell, "suspension" | "park">): {
  readonly list: BoardParkList;
  readonly at: string;
  readonly until: string | null;
} | null {
  if (card.suspension !== "later" && card.suspension !== "someday") return null;
  if (card.park === undefined) return null;
  return { list: card.suspension, at: card.park[0], until: card.park[1] };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A short absolute date, "Mar 3": absolute, so a label never needs a clock to repaint. */
export function boardParkDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** How long ago a card was parked: "today", "1 day ago", "12 days ago". */
export function boardParkedAgo(at: string, now: number): string {
  const days = Math.max(0, Math.floor((now - Date.parse(at)) / DAY_MS));
  return days === 0 ? "today" : days === 1 ? "1 day ago" : `${String(days)} days ago`;
}

/** The face's mark: "Parked · Later", with its return date when it has one. */
export function boardParkMarkLabel(park: {
  readonly list: BoardParkList;
  readonly until: string | null;
}): string {
  const base = `Parked · ${park.list === "later" ? "Later" : "Someday"}`;
  return park.until === null ? base : `${base} · until ${boardParkDate(park.until)}`;
}

/** Days from `now` until local 9am that many days on: the park-until presets. */
export function boardParkUntilPreset(now: number, days: number): string {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  date.setHours(9, 0, 0, 0);
  return date.toISOString();
}

/** The Activity rail's words for a park's change: what happened to the card, in the past tense. */
export function boardParkActivityLabel(
  change: Pick<BoardCardSuspensionChange, "kind" | "change">,
): string {
  const list =
    change.kind === "someday" ? BOARD_PARK_LIST_LABELS.someday : BOARD_PARK_LIST_LABELS.later;
  switch (change.change) {
    case "started":
      return `parked the card in ${list}`;
    case "changed":
      return `changed the card's park: now ${list}`;
    case "returned":
      return "returned the card to Later: its date came";
    case "promoted":
      return `promoted the card from ${list}`;
    case "stage-change":
      return `unparked the card from ${list}: it moved stage`;
    case "human-turn":
      return `unparked the card from ${list}: a person took over its thread`;
    case "undone":
      return `unparked the card from ${list}`;
  }
}
