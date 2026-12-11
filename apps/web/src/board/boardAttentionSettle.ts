/**
 * The settle grace behind the "Needs a human" chips: when each card's thread went
 * quiet, and a clock that ticks when a grace expires. Joined from thread shells,
 * so it survives a reload and only a genuinely fresh stop waits.
 */
import {
  BOARD_ATTENTION_SETTLE_MS,
  boardCardStallNeedsHuman,
  boardCardStallNeedsHumanAt,
  resolveBoardStageExecution,
} from "@t3tools/contracts";
import type {
  BoardCardAttention,
  BoardCardShell,
  BoardCardStallSilence,
  BoardSettings,
  OrchestrationV2ThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { useEffect, useState } from "react";

/**
 * When each card's active thread last finished a turn. The active thread is the
 * one the shell's `threadState` comes from. Cards with no completed turn are
 * absent: nothing to wait out.
 */
export function deriveBoardThreadIdleSince(input: {
  readonly cards: ReadonlyArray<Pick<BoardCardShell, "cardId" | "activeThreadId">>;
  readonly threadOf: (
    threadId: ThreadId,
  ) => Pick<OrchestrationV2ThreadShell, "latestRunCompletedAt"> | undefined;
}): ReadonlyMap<string, string> {
  const idleSince = new Map<string, string>();
  for (const card of input.cards) {
    if (card.activeThreadId === null) continue;
    const completedAt = input.threadOf(card.activeThreadId)?.latestRunCompletedAt;
    if (completedAt != null) idleSince.set(String(card.cardId), DateTime.formatIso(completedAt));
  }
  return idleSince;
}

/**
 * The next moment a grace expires, or null when none is outstanding — the one
 * timer the board sets, rather than a repeating clock. Graces that have already
 * expired at `now` are not scheduled again, which is what makes the tick
 * terminate: each firing advances `now` past at least the deadline it woke for.
 */
export function nextBoardAttentionSettleAt(
  idleSince: Iterable<string>,
  now: number,
): number | null {
  let soonest: number | null = null;
  for (const iso of idleSince) {
    const expiry = Date.parse(iso) + BOARD_ATTENTION_SETTLE_MS;
    if (!Number.isFinite(expiry) || expiry <= now) continue;
    if (soonest === null || expiry < soonest) soonest = expiry;
  }
  return soonest;
}

type StallCard = Pick<
  BoardCardShell,
  | "cardId"
  | "activeThreadId"
  | "stage"
  | "stallSince"
  | "stepRunning"
  | "stalled"
  | "stalledReason"
  | "stepAwaiting"
  | "blocked"
  | "dependencyCount"
>;

/** A running stalled step's thread silence and its stage's timeout; null when not needed. */
export function boardCardStallSilence(
  card: StallCard,
  threadOf: (
    threadId: ThreadId,
  ) => Partial<Pick<OrchestrationV2ThreadShell, "updatedAt">> | undefined,
  boardSettings: BoardSettings,
): BoardCardStallSilence | null {
  if (card.stallSince == null || !card.stepRunning) return null;
  const thread = card.activeThreadId === null ? undefined : threadOf(card.activeThreadId);
  const execution = resolveBoardStageExecution(boardSettings, card.stage);
  return {
    lastActivityAt: thread?.updatedAt === undefined ? null : DateTime.formatIso(thread.updatedAt),
    timeoutMs: "timeoutMs" in execution ? execution.timeoutMs : null,
  };
}

/**
 * The card face's attention with the shared stall rule (`boardCardStallNeedsHuman`) folded in,
 * so a stall episode the inbox and notifications raise is never a plain card on the board.
 */
export function boardCardAttentionWithStall(
  attention: BoardCardAttention | null,
  card: StallCard,
  silence: BoardCardStallSilence | null,
  now: number,
): BoardCardAttention | null {
  if (attention !== null) return attention;
  if (card.blocked && card.dependencyCount > 0) return null;
  if (!boardCardStallNeedsHuman(card, silence, now)) return null;
  return {
    reason: "stalled",
    tone: "warning",
    label: "Stalled",
    detail: "The step has stalled and isn't making progress",
  };
}

/** The instants running steps' stalls come to need a human, for the board's clock. */
export function boardStallDeadlines<Card extends StallCard>(
  cards: ReadonlyArray<Card>,
  silenceOf: (card: Card) => BoardCardStallSilence | null,
): ReadonlyArray<number> {
  const deadlines: Array<number> = [];
  for (const card of cards) {
    if (card.stallSince == null || !card.stepRunning) continue;
    const at = boardCardStallNeedsHumanAt(card, silenceOf(card));
    if (at !== null) deadlines.push(at);
  }
  return deadlines;
}

/**
 * The per-card idle timestamps and the `now` to measure them against. `now`
 * advances only when a grace expires, never on an interval, because nothing on
 * the wire changes at that moment.
 */
export function useBoardAttentionSettle(input: {
  readonly cards: ReadonlyArray<Pick<BoardCardShell, "cardId" | "activeThreadId">>;
  readonly threadOf: (
    threadId: ThreadId,
  ) => Pick<OrchestrationV2ThreadShell, "latestRunCompletedAt"> | undefined;
  /** When given, `now` also ticks when a running step's stall comes to need a human. */
  readonly stallDeadlines?: ReadonlyArray<number>;
}): {
  readonly threadIdleSinceByCard: ReadonlyMap<string, string>;
  readonly now: number;
} {
  const { cards, threadOf, stallDeadlines } = input;
  const threadIdleSinceByCard = deriveBoardThreadIdleSince({ cards, threadOf });
  const [now, setNow] = useState(() => Date.now());
  const stallKey = stallDeadlines?.join(",") ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one timer that ticks `now` when the next settle grace or stall deadline passes.
  useEffect(() => {
    let next = nextBoardAttentionSettleAt(threadIdleSinceByCard.values(), now);
    for (const at of stallKey === "" ? [] : stallKey.split(",").map(Number)) {
      if (at > now && (next === null || at < next)) next = at;
    }
    if (next === null) return;
    // `+ 1` so the timer cannot land a millisecond short of the deadline and
    // re-arm itself for the same one.
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [threadIdleSinceByCard, now, stallKey]);
  return { threadIdleSinceByCard, now };
}
