import {
  BoardCardId,
  type BoardCardShell,
  type BoardInboxCardItem,
  type BoardInboxThreadItem,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  boardInboxAge,
  boardInboxAnsweredPhases,
  boardInboxAskedBeforePark,
  boardInboxCanPark,
  boardInboxParkEffect,
  boardInboxParkedBlocker,
  boardInboxWorkingRows,
  boardInboxCustomSnooze,
  boardInboxMeasuresLabel,
  boardInboxLastNudgeAt,
  boardInboxNudgeable,
  boardInboxEliminateCopy,
  boardInboxRetryAction,
  boardInboxSnoozePresets,
  boardInboxThreadRef,
} from "./boardInboxPresentation";

const local = (y: number, mo: number, d: number, h: number, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime();

describe("boardInboxSnoozePresets", () => {
  it("offers this evening only before evening begins, and next Monday morning", () => {
    // Wednesday 2026-11-11, 10:00 local.
    const morning = boardInboxSnoozePresets(local(2026, 11, 11, 10));
    expect(morning.map((preset) => preset.id)).toEqual([
      "hour",
      "evening",
      "tomorrow",
      "next-week",
    ]);
    expect(morning.find((p) => p.id === "evening")?.until).toBe(local(2026, 11, 11, 18));
    expect(morning.find((p) => p.id === "tomorrow")?.until).toBe(local(2026, 11, 12, 9));
    expect(morning.find((p) => p.id === "next-week")?.until).toBe(local(2026, 11, 16, 9));

    const evening = boardInboxSnoozePresets(local(2026, 11, 11, 19));
    expect(evening.map((preset) => preset.id)).toEqual(["hour", "tomorrow", "next-week"]);
  });

  it("sends a Monday's next week to the following Monday", () => {
    const monday = boardInboxSnoozePresets(local(2026, 11, 16, 8));
    expect(monday.find((p) => p.id === "next-week")?.until).toBe(local(2026, 11, 23, 9));
  });
});

describe("boardInboxCustomSnooze", () => {
  it("takes a future local date and time only", () => {
    const now = local(2026, 11, 11, 10);
    expect(boardInboxCustomSnooze("2026-11-12T08:30", now)).toBe(local(2026, 11, 12, 8, 30));
    expect(boardInboxCustomSnooze("2026-11-10T08:30", now)).toBeNull();
    expect(boardInboxCustomSnooze("", now)).toBeNull();
  });
});

describe("boardInboxAge", () => {
  it("rounds to the largest whole unit", () => {
    expect(boardInboxAge(0, 45_000)).toBe("45s");
    expect(boardInboxAge(0, 12 * 60_000)).toBe("12m");
    expect(boardInboxAge(0, 5 * 3_600_000)).toBe("5h");
    expect(boardInboxAge(0, 3 * 86_400_000)).toBe("3d");
  });
});

describe("boardInboxAnsweredPhases", () => {
  it("marks an answered item left once it goes, and forgets it when it comes back", () => {
    const pending = new Map([["a", "pending" as const]]);
    expect(boardInboxAnsweredPhases(pending, new Set(["a"]))).toBe(pending);
    const left = boardInboxAnsweredPhases(pending, new Set());
    expect(left.get("a")).toBe("left");
    expect(boardInboxAnsweredPhases(left, new Set())).toBe(left);
    expect(boardInboxAnsweredPhases(left, new Set(["a"])).has("a")).toBe(false);
  });
});

describe("boardInboxWorkingRows", () => {
  it("puts the quietest card first, by its thread's last output, not its stage entry", () => {
    const card = (id: string, stageEnteredAt: string) =>
      ({ cardId: id, activeThreadId: `t-${id}`, stageEnteredAt }) as unknown as BoardCardShell;
    const updatedAt: Record<string, string> = {
      "t-a": "2026-11-11T10:00:00.000Z",
      "t-b": "2026-11-11T09:00:00.000Z",
    };
    const rows = boardInboxWorkingRows({
      // a entered its stage first, but b's agent has been quiet longer.
      cards: [
        card("a", "2026-11-10T00:00:00.000Z"),
        card("b", "2026-11-11T00:00:00.000Z"),
        card("c", "2026-11-09T00:00:00.000Z"),
      ],
      threadOf: (threadId) =>
        updatedAt[threadId] === undefined ? null : { updatedAt: updatedAt[threadId]!, source: {} },
      todoOf: () => null,
      stageTimeoutMsOf: () => null,
    });
    expect(rows.map((row) => row.card.cardId)).toEqual(["b", "a", "c"]);
  });

  it("turns amber past half the stage's timeout, or 15 minutes when it is unknown", () => {
    const card = (id: string) =>
      ({ cardId: id, activeThreadId: null, stageEnteredAt: "" }) as unknown as BoardCardShell;
    const rows = boardInboxWorkingRows({
      cards: [card("timed"), card("unknown")],
      threadOf: () => null,
      todoOf: () => null,
      stageTimeoutMsOf: (c) => (c.cardId === "timed" ? 2 * 60 * 60_000 : null),
    });
    expect(Object.fromEntries(rows.map((row) => [row.card.cardId, row.quietWarnMs]))).toEqual({
      timed: 60 * 60_000,
      unknown: 15 * 60_000,
    });
  });

  it("never flags a card waiting on a dependency as quiet", () => {
    const waiting = {
      cardId: "waiting",
      activeThreadId: null,
      blocked: true,
      dependencyCount: 1,
    } as unknown as BoardCardShell;
    const [row] = boardInboxWorkingRows({
      cards: [waiting],
      threadOf: () => null,
      todoOf: () => null,
      stageTimeoutMsOf: () => 60_000,
    });
    expect(row?.quietWarnMs).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("boardInboxRetryAction", () => {
  it("continues only a parked step and restarts a settled one", () => {
    const retry = (reason: BoardInboxCardItem["reason"]) =>
      boardInboxRetryAction({ reason } as BoardInboxCardItem);
    expect(retry("ci-stopped")).toBe("retry-ci");
    expect(retry("stalled")).toBe("continue-step");
    expect(retry("stopped")).toBe("continue-step");
    // `held` follows a terminal settle, which the server refuses to requeue.
    expect(retry("held")).toBe("restart-stage");
    expect(retry("no-pr")).toBeNull();
    expect(retry("review-stuck")).toBeNull();
  });
});

describe("boardInboxThreadRef", () => {
  const board = "board-env" as EnvironmentId;
  const worker = "worker-env" as EnvironmentId;
  const cardItem = { kind: "card", cardId: "card-1", threadId: "thread-1" } as BoardInboxCardItem;

  it("scopes a card's thread to the worker its link names", () => {
    const links = new Map([["card-1", [{ threadId: "thread-1", workerId: worker }]]]) as never;
    expect(boardInboxThreadRef(cardItem, board, links)?.environmentId).toBe(worker);
  });

  it("falls back to the board's own server for a local or unlinked thread", () => {
    const local = new Map([["card-1", [{ threadId: "thread-1" }]]]) as never;
    expect(boardInboxThreadRef(cardItem, board, local)?.environmentId).toBe(board);
    expect(boardInboxThreadRef(cardItem, board, new Map())?.environmentId).toBe(board);
    expect(
      boardInboxThreadRef({ ...cardItem, threadId: null } as BoardInboxCardItem, board, new Map()),
    ).toBeNull();
  });

  it("keeps a plain thread on its own environment", () => {
    const item = {
      kind: "thread",
      environmentId: worker,
      threadId: "t",
    } as unknown as BoardInboxThreadItem;
    expect(boardInboxThreadRef(item, board, new Map())?.environmentId).toBe(worker);
  });
});

describe("stall episodes and measures (T3O-161)", () => {
  const card = (overrides: Partial<BoardInboxCardItem>): BoardInboxCardItem =>
    ({
      kind: "card",
      key: "card:c:stalled:building",
      type: "stalled",
      reason: "stalled",
      waitingSince: "2026-11-11T00:00:00.000Z",
      ...overrides,
    }) as BoardInboxCardItem;

  it("nudges a stall episode and a silent thread, never a stall recovery gave up on", () => {
    expect(boardInboxNudgeable(card({}))).toBe(true);
    expect(boardInboxNudgeable(card({ type: "failed" }))).toBe(false);
    expect(boardInboxNudgeable(card({ reason: "held" }))).toBe(false);
    expect(
      boardInboxNudgeable({
        kind: "thread",
        type: "stalled",
        reason: "stalled",
      } as BoardInboxThreadItem),
    ).toBe(true);
  });

  it("reads the last nudge from the thread, inside this wait only", () => {
    const at = (iso: string) => DateTime.makeUnsafe(Date.parse(iso));
    const messages = [
      { role: "user", createdAt: at("2026-11-11T00:30:00.000Z") },
      { role: "assistant", createdAt: at("2026-11-11T00:31:00.000Z") },
    ];
    const since = "2026-11-11T00:10:00.000Z";
    expect(boardInboxLastNudgeAt(messages, { waitingSince: since })).toBe(
      Date.parse("2026-11-11T00:30:00.000Z"),
    );
    // The next episode starts after that turn: no note until it is nudged too.
    expect(
      boardInboxLastNudgeAt(messages, { waitingSince: "2026-11-11T01:00:00.000Z" }),
    ).toBeNull();
    expect(boardInboxLastNudgeAt([], { waitingSince: since })).toBeNull();
  });

  it("labels the week's card requests, and says nothing before one closes", () => {
    expect(boardInboxMeasuresLabel(null)).toBeNull();
    expect(
      boardInboxMeasuresLabel({ windowDays: 7, count: 0, medianWaitMs: null, totalWaitMs: 0 }),
    ).toBeNull();
    expect(
      boardInboxMeasuresLabel({
        windowDays: 7,
        count: 3,
        medianWaitMs: 12 * 60_000,
        totalWaitMs: 3 * 3_600_000,
      }),
    ).toBe("median 12m · 3h total");
  });
});

describe("boardInboxEliminateCopy", () => {
  it("says what is deleted and what is kept, then what else it touches", () => {
    expect(
      boardInboxEliminateCopy({
        cardKey: "T3O-141",
        prNumber: 12,
        otherItems: ["Question"],
        dependents: ["T3O-150", "T3O-151"],
      }),
    ).toEqual([
      "Archives T3O-141, stops its agents, closes PR #12 and deletes its worktree. The branch is kept. Uncommitted changes are saved to a recovery ref first; if they can't all be saved, the worktree is kept.",
      "Also clears its other open items: Question.",
      "T3O-150, T3O-151 will stop waiting on it.",
    ]);
  });

  it("names no pull request when the card has none", () => {
    const [lead] = boardInboxEliminateCopy({
      cardKey: "T3O-9",
      prNumber: null,
      otherItems: [],
      dependents: [],
    });
    expect(lead).toMatch(/^Archives T3O-9, stops its agents and deletes its worktree\./);
  });
});

describe("parking from the inbox (T3O-160)", () => {
  const card = (type: BoardInboxCardItem["type"]) => ({ kind: "card", type }) as BoardInboxCardItem;

  it("parks requests, failures and stalls, never a plan or a plain thread", () => {
    expect(
      ["question", "approval", "failed", "stalled"].map((t) => boardInboxCanPark(card(t as never))),
    ).toEqual([true, true, true, true]);
    expect(boardInboxCanPark(card("plan"))).toBe(false);
    expect(boardInboxCanPark({ kind: "thread", type: "question" } as BoardInboxThreadItem)).toBe(
      false,
    );
  });

  it("says which other requests go with the card", () => {
    expect(boardInboxParkEffect("T3-1", "later", 0)).toBe(
      "Parks T3-1 in Later: it stops where it stands until promoted",
    );
    expect(boardInboxParkEffect("T3-1", "someday", 2)).toContain(
      "T3-1 and its 2 other open requests in Someday/Maybe",
    );
  });

  it("knows a question was asked before the last park", () => {
    const promoted = (since: string, createdAt = "2026-11-10T00:00:00.000Z") => ({
      kind: "card-suspension" as const,
      payload: { suspension: { kind: "later" as const, change: "promoted" as const, since } },
      createdAt,
    });
    const activity = [promoted("2026-11-01T00:00:00.000Z"), promoted("2026-11-05T00:00:00.000Z")];
    expect(boardInboxAskedBeforePark(activity as never, "2026-11-03T00:00:00.000Z")).toBe(
      "2026-11-05T00:00:00.000Z",
    );
    expect(boardInboxAskedBeforePark(activity as never, "2026-11-06T00:00:00.000Z")).toBeNull();
    expect(boardInboxAskedBeforePark([], "2026-11-06T00:00:00.000Z")).toBeNull();
  });

  it("does not count a park undone from its toast as asked before parking", () => {
    const undone = {
      kind: "card-suspension" as const,
      payload: {
        suspension: {
          kind: "later" as const,
          change: "promoted" as const,
          since: "2026-11-05T00:00:00.000Z",
        },
      },
      createdAt: "2026-11-05T00:00:05.000Z",
    };
    expect(boardInboxAskedBeforePark([undone] as never, "2026-11-03T00:00:00.000Z")).toBeNull();
  });

  it("names the parked dependency a card waits on, skipping live and archived ones", () => {
    const id = (value: string) => BoardCardId.make(value);
    const shells: Record<string, Pick<BoardCardShell, "archivedAt" | "suspension">> = {
      live: { archivedAt: null },
      gone: { archivedAt: "2026-11-01T00:00:00.000Z", suspension: "later" },
      parked: { archivedAt: null, suspension: "someday" },
    };
    const blocker = (keys: ReadonlyArray<string>) =>
      boardInboxParkedBlocker({
        dependencies: keys.map((key) => ({ cardId: id(key), key: key.toUpperCase() })),
        shellOf: (cardId) => shells[cardId],
      });
    expect(blocker(["live", "gone", "missing", "parked"])).toEqual({
      cardId: "parked",
      key: "PARKED",
      list: "someday",
    });
    expect(blocker(["live", "gone"])).toBeNull();
  });
});
