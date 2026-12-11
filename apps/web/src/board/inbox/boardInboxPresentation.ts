/**
 * T3o: how the inbox words and times things. Pure, so the page stays dumb and these are tested
 * without rendering.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { boardPromoteIsParkUndo } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type {
  BoardCardActivityEntry,
  BoardCardId,
  BoardParkList,
  BoardCardShell,
  BoardCardThreadShell,
  BoardInboxCardItem,
  BoardInboxCardReason,
  BoardInboxItem,
  BoardInboxItemType,
  BoardInboxMeasures,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";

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
    case "stalled":
      return "Still running with no new output for 30 minutes";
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

export type BoardInboxAnsweredPhase = "pending" | "left";

/**
 * Advances the items this device answered against the live list: a pending item that left is
 * marked left, and a left item that is listed again (an undone snooze) is forgotten, so a later
 * answer from elsewhere shows "Answered elsewhere". Returns the same map when nothing moved.
 */
export function boardInboxAnsweredPhases(
  answered: ReadonlyMap<string, BoardInboxAnsweredPhase>,
  liveKeys: ReadonlySet<string>,
): ReadonlyMap<string, BoardInboxAnsweredPhase> {
  let next: Map<string, BoardInboxAnsweredPhase> | null = null;
  for (const [key, phase] of answered) {
    const listed = liveKeys.has(key);
    if (phase === "pending" && !listed) (next ??= new Map(answered)).set(key, "left");
    else if (phase === "left" && listed) (next ??= new Map(answered)).delete(key);
  }
  return next ?? answered;
}

export interface BoardInboxWorkingRow {
  readonly card: BoardCardShell;
  /** Epoch millis of the active thread's last output; null when its shell is not to hand. */
  readonly lastOutputAt: number | null;
  /** Quiet longer than this turns amber: half the stage's timeout; never for a dependency wait. */
  readonly quietWarnMs: number;
  readonly preview: string | null;
  readonly todo: {
    readonly done: number;
    readonly total: number;
    readonly current: string | null;
  } | null;
}

interface WorkingThread {
  readonly updatedAt: string;
  readonly source: { readonly latestVisibleMessage?: { readonly text: string } | null | undefined };
}

/**
 * The first of a card's dependencies that is parked, which is why it waits: the Working row names
 * it instead of a generic dependency wait. Shells carry the park; the detail carries the edges.
 */
export function boardInboxParkedBlocker(input: {
  readonly dependencies: ReadonlyArray<{ readonly cardId: BoardCardId; readonly key: string }>;
  readonly shellOf: (
    cardId: BoardCardId,
  ) => Pick<BoardCardShell, "archivedAt" | "suspension"> | undefined;
}): { readonly cardId: BoardCardId; readonly key: string; readonly list: BoardParkList } | null {
  for (const dependency of input.dependencies) {
    const shell = input.shellOf(dependency.cardId);
    if (shell === undefined || shell.archivedAt != null) continue;
    if (shell.suspension === "later" || shell.suspension === "someday") {
      return { cardId: dependency.cardId, key: dependency.key, list: shell.suspension };
    }
  }
  return null;
}

/** Used when a card's stage timeout is unknown, e.g. a stage missing from the settings. */
const BOARD_INBOX_QUIET_WARN_FALLBACK_MS = 15 * 60_000;

/** The Working list's rows, quietest first: the longest since its agent's last output leads. */
export function boardInboxWorkingRows(input: {
  readonly cards: ReadonlyArray<BoardCardShell>;
  readonly threadOf: (threadId: ThreadId) => WorkingThread | null;
  readonly todoOf: (
    threadId: ThreadId,
  ) => Pick<BoardCardThreadShell, "todoDone" | "todoTotal" | "todoCurrent"> | null;
  readonly stageTimeoutMsOf: (card: BoardCardShell) => number | null;
}): ReadonlyArray<BoardInboxWorkingRow> {
  const rows = input.cards.map((card): BoardInboxWorkingRow => {
    const thread = card.activeThreadId === null ? null : input.threadOf(card.activeThreadId);
    const link = card.activeThreadId === null ? null : input.todoOf(card.activeThreadId);
    const parsed = thread === null ? Number.NaN : Date.parse(thread.updatedAt);
    const total = link?.todoTotal ?? 0;
    const timeoutMs = input.stageTimeoutMsOf(card);
    return {
      card,
      lastOutputAt: Number.isFinite(parsed) ? parsed : null,
      // A card waiting on a dependency has no agent to go quiet: it is never flagged as stalled.
      quietWarnMs:
        card.blocked && card.dependencyCount > 0
          ? Number.POSITIVE_INFINITY
          : timeoutMs === null || timeoutMs <= 0
            ? BOARD_INBOX_QUIET_WARN_FALLBACK_MS
            : timeoutMs / 2,
      preview: thread?.source.latestVisibleMessage?.text.replace(/\s+/g, " ").trim() || null,
      todo:
        link === null || total === 0
          ? null
          : { done: link.todoDone ?? 0, total, current: link.todoCurrent ?? null },
    };
  });
  // Unknown quiet times sort last: nothing says they are quiet.
  return rows.sort(
    (a, b) =>
      (a.lastOutputAt ?? Number.POSITIVE_INFINITY) - (b.lastOutputAt ?? Number.POSITIVE_INFINITY),
  );
}

/**
 * What Retry runs for a card: what the card's own recovery would choose. A parked step (a
 * stall, or an agent that stopped without asking) is continued; `held` follows a terminal
 * settle, which the server refuses to requeue, so its stage restarts.
 */
export function boardInboxRetryAction(
  item: BoardInboxCardItem,
): "retry-ci" | "continue-step" | "restart-stage" | null {
  if (item.reason === "ci-stopped") return "retry-ci";
  if (item.reason === "stalled" || item.reason === "stopped") return "continue-step";
  if (item.reason === "held") return "restart-stage";
  return null;
}

/**
 * A stall episode the operator can nudge (T3O-161): a card step making no progress, or a plain
 * thread silent for 30 minutes. A stall recovery gave up on is Failed, and Retry's.
 */
export function boardInboxNudgeable(item: BoardInboxItem): boolean {
  return item.type === "stalled" && item.reason === "stalled";
}

/** The turn Nudge sends when the operator wrote nothing. */
export const BOARD_INBOX_NUDGE_TEXT =
  "You seem to have stopped making progress. Continue the task, or say what is blocking you.";

/**
 * When the step's thread last took a turn inside this wait (epoch millis), or null. A turn
 * before the wait began belongs to an earlier episode, so the next episode starts without the
 * note. Read from the thread itself, so it survives a reload and shows on every device.
 */
export function boardInboxLastNudgeAt(
  messages: ReadonlyArray<{ readonly role: string; readonly createdAt: DateTime.Utc }>,
  item: Pick<BoardInboxItem, "waitingSince">,
): number | null {
  const sinceMs = item.waitingSince === null ? Number.NaN : Date.parse(item.waitingSince);
  if (!Number.isFinite(sinceMs)) return null;
  const last = messages.findLast((message) => message.role === "user");
  if (last === undefined) return null;
  const at = DateTime.toEpochMillis(last.createdAt);
  return at >= sinceMs ? at : null;
}

/** A card item's thread lives on the worker its link names, else on the board's own server. */
export function boardInboxThreadRef(
  item: BoardInboxItem,
  boardEnvironmentId: EnvironmentId,
  cardThreads: ReadonlyMap<
    BoardCardId,
    ReadonlyArray<Pick<BoardCardThreadShell, "threadId" | "workerId">>
  >,
) {
  if (item.kind === "thread") {
    return scopeThreadRef(item.environmentId as EnvironmentId, item.threadId as ThreadId);
  }
  if (item.threadId === null) return null;
  const link = cardThreads
    .get(item.cardId as BoardCardId)
    ?.find((entry) => entry.threadId === item.threadId);
  return scopeThreadRef(link?.workerId ?? boardEnvironmentId, item.threadId as ThreadId);
}

/** `median 12m · 3h total`, or null before any request has closed in the window. */
export function boardInboxMeasuresLabel(measures: BoardInboxMeasures | null): string | null {
  if (measures === null || measures.count === 0 || measures.medianWaitMs === null) return null;
  return `median ${boardInboxAge(0, measures.medianWaitMs)} · ${boardInboxAge(0, measures.totalWaitMs)} total`;
}

/** What an armed Eliminate on a card item says it will do, before the second press commits. */
export function boardInboxEliminateCopy(input: {
  readonly cardKey: string;
  readonly prNumber: number | null;
  /** The card's other open items, as their type labels. */
  readonly otherItems: ReadonlyArray<string>;
  /** Keys of live cards that depend on this one. */
  readonly dependents: ReadonlyArray<string>;
}): ReadonlyArray<string> {
  const pr = input.prNumber === null ? "" : `, closes PR #${input.prNumber}`;
  const lines = [
    `Archives ${input.cardKey}, stops its agents${pr} and deletes its worktree. The branch is kept. Uncommitted changes are saved to a recovery ref first; if they can't all be saved, the worktree is kept.`,
  ];
  if (input.otherItems.length > 0) {
    lines.push(`Also clears its other open items: ${input.otherItems.join(", ")}.`);
  }
  if (input.dependents.length > 0) {
    lines.push(`${input.dependents.join(", ")} will stop waiting on it.`);
  }
  return lines;
}

// ── Parking (T3O-160) ──────────────────────────────────────────────────────

/** The items that can be parked from the inbox: requests, failures and stalls. */
export function boardInboxCanPark(item: BoardInboxItem): item is BoardInboxCardItem {
  return (
    item.kind === "card" &&
    (item.type === "question" ||
      item.type === "approval" ||
      item.type === "failed" ||
      item.type === "stalled")
  );
}

/** What a park button does, said on the button's hint. */
export function boardInboxParkEffect(
  cardKey: string,
  list: BoardParkList,
  otherItemCount: number,
): string {
  const others =
    otherItemCount === 0
      ? ""
      : ` and its ${String(otherItemCount)} other open ${otherItemCount === 1 ? "request" : "requests"}`;
  return `Parks ${cardKey}${others} in ${list === "later" ? "Later" : "Someday/Maybe"}: it stops where it stands until promoted`;
}

/** The turn "Ask agent to re-check" sends into a question asked before a park. */
export const BOARD_INBOX_RECHECK_TEXT =
  "This card was parked after you asked this, and has now been promoted. Before I answer: does the question still stand? If it does, ask it again; if it no longer applies, withdraw it and continue.";

/**
 * When the card was last parked, if the open request was asked before that park: the pane then
 * says so and offers the re-check. Read from the card's Activity rail, newest last.
 */
export function boardInboxAskedBeforePark(
  activity: ReadonlyArray<Pick<BoardCardActivityEntry, "kind" | "payload" | "createdAt">>,
  askedAt: string,
): string | null {
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index]!;
    if (entry.kind !== "card-suspension") continue;
    const change = entry.payload.suspension;
    if (change?.change !== "promoted" || change.since === undefined) continue;
    if (boardPromoteIsParkUndo(change.since, entry.createdAt)) continue;
    return Date.parse(askedAt) < Date.parse(change.since) ? change.since : null;
  }
  return null;
}
