/**
 * The settle grace's two inputs: when each card's thread went quiet,
 * and when the board next has to repaint because a grace expired.
 */
import {
  BOARD_ATTENTION_SETTLE_MS,
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  ThreadId,
} from "@t3tools/contracts";
import type { BoardCardShell, OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  boardCardAttentionWithStall,
  boardStallDeadlines,
  deriveBoardThreadIdleSince,
  nextBoardAttentionSettleAt,
} from "./boardAttentionSettle";

const cardOf = (id: string, threadId: string | null) => ({
  cardId: BoardCardId.make(id),
  activeThreadId: threadId === null ? null : ThreadId.make(threadId),
});

const threadOf = (
  completedAt: string | null,
): Pick<OrchestrationV2ThreadShell, "latestRunCompletedAt"> => ({
  latestRunCompletedAt: completedAt === null ? null : DateTime.makeUnsafe(completedAt),
});

describe("deriveBoardThreadIdleSince", () => {
  it("reads the active thread's last completed turn, and nothing else", () => {
    const idle = deriveBoardThreadIdleSince({
      cards: [cardOf("card-quiet", "thread-quiet"), cardOf("card-none", null)],
      threadOf: (threadId) =>
        threadId === "thread-quiet" ? threadOf("2026-09-09T12:00:00.000Z") : undefined,
    });
    expect(idle.get("card-quiet")).toBe("2026-09-09T12:00:00.000Z");
    // A card with no linked thread has no stop to wait out.
    expect(idle.has("card-none")).toBe(false);
  });

  it("omits a card whose thread has never finished a turn", () => {
    // Mid-turn, or a thread that has not started one: there is no evidence the
    // card just went quiet, so the chips are not held back at all. The working
    // dot is what covers a card that is mid-turn.
    const idle = deriveBoardThreadIdleSince({
      cards: [cardOf("card-running", "thread-running"), cardOf("card-fresh", "thread-fresh")],
      threadOf: (threadId) =>
        threadId === "thread-running" ? threadOf(null) : { latestRunCompletedAt: null },
    });
    expect(idle.size).toBe(0);
  });

  it("omits a card whose thread shell the client does not hold", () => {
    const idle = deriveBoardThreadIdleSince({
      cards: [cardOf("card-1", "thread-gone")],
      threadOf: () => undefined,
    });
    expect(idle.size).toBe(0);
  });
});

describe("nextBoardAttentionSettleAt", () => {
  const at = (iso: string) => Date.parse(iso);
  const noon = at("2026-09-09T12:00:00.000Z");

  it("wakes for the soonest grace that is still outstanding", () => {
    const soonest = nextBoardAttentionSettleAt(
      ["2026-09-09T12:00:04.000Z", "2026-09-09T12:00:01.000Z", "2026-09-09T12:00:09.000Z"],
      noon,
    );
    expect(soonest).toBe(at("2026-09-09T12:00:01.000Z") + BOARD_ATTENTION_SETTLE_MS);
  });

  it("sets no timer when nothing is waiting", () => {
    expect(nextBoardAttentionSettleAt([], noon)).toBeNull();
    // Expired graces are not scheduled again — a board of long-quiet cards
    // paints once and then sets no timer at all.
    expect(nextBoardAttentionSettleAt(["2026-09-09T11:00:00.000Z"], noon)).toBeNull();
    // …nor is a timestamp nothing can parse.
    expect(nextBoardAttentionSettleAt(["whenever"], noon)).toBeNull();
  });

  it("terminates: each firing clears at least the deadline it woke for", () => {
    // The property that stops the tick becoming an interval. Feeding the
    // returned deadline back in as `now` must always make progress, and the
    // sequence must end.
    const idle = ["2026-09-09T12:00:01.000Z", "2026-09-09T12:00:04.000Z"];
    const woken: Array<number> = [];
    let now = noon;
    for (let guard = 0; guard < 10; guard++) {
      const next = nextBoardAttentionSettleAt(idle, now);
      if (next === null) break;
      expect(next).toBeGreaterThan(now);
      woken.push(next);
      now = next;
    }
    expect(woken).toEqual([
      at("2026-09-09T12:00:01.000Z") + BOARD_ATTENTION_SETTLE_MS,
      at("2026-09-09T12:00:04.000Z") + BOARD_ATTENTION_SETTLE_MS,
    ]);
  });
});

// T3o (T3O-161): the card face reads the inbox's stall rule.
describe("boardCardAttentionWithStall", () => {
  const since = "2026-01-01T00:00:00.000Z";
  const sinceMs = Date.parse(since);
  const stallCard = (overrides: Partial<BoardCardShell> = {}) => ({
    ...cardOf("card-1", "thread-1"),
    stage: BOARD_SEED_STAGE_IDS.building,
    stallSince: since,
    stepRunning: false,
    stalled: false,
    stepAwaiting: null,
    blocked: false,
    dependencyCount: 0,
    ...overrides,
  });
  const silence = { lastActivityAt: since, timeoutMs: 60_000 };

  it("shows Stalled for a queued step inside an episode, which the inbox raises", () => {
    expect(boardCardAttentionWithStall(null, stallCard(), null, sinceMs)?.reason).toBe("stalled");
  });

  it("shows a running step's stall only once its thread is silent past the timeout", () => {
    const card = stallCard({ stepRunning: true });
    expect(boardCardAttentionWithStall(null, card, silence, sinceMs + 30_000)).toBeNull();
    expect(boardCardAttentionWithStall(null, card, silence, sinceMs + 60_000)?.label).toBe(
      "Stalled",
    );
    expect(boardStallDeadlines([card], () => silence)).toEqual([sinceMs + 60_000]);
  });

  it("keeps the face's own attention, a pause and a dependency block", () => {
    const held = { reason: "held", tone: "warning", label: "Needs a human", detail: "" } as const;
    expect(boardCardAttentionWithStall(held, stallCard(), null, sinceMs)).toBe(held);
    expect(
      boardCardAttentionWithStall(null, stallCard({ stepAwaiting: "paused" }), null, sinceMs),
    ).toBeNull();
    expect(
      boardCardAttentionWithStall(
        null,
        stallCard({ blocked: true, dependencyCount: 1 }),
        null,
        sinceMs,
      ),
    ).toBeNull();
    const { stallSince: _none, ...noEpisode } = stallCard();
    expect(boardCardAttentionWithStall(null, noEpisode, null, sinceMs)).toBeNull();
  });
});
