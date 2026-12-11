import { describe, expect, it } from "@effect/vitest";
import { DateTime } from "effect";

import {
  BOARD_ATTENTION_SETTLE_MS,
  BOARD_SEED_STAGE_IDS,
  BOARD_SEED_STAGES,
  BoardCardId,
  CommandId,
  ProjectId,
  ThreadId,
  withBoardStepParkStamp,
  type BoardCard,
  type BoardCardShell,
  type BoardCardStepState,
  type BoardInboxState,
} from "./index.ts";
import {
  BOARD_INBOX_REVIEW_INTERVAL_MS,
  BOARD_INBOX_THREAD_STALL_MS,
  boardCardFocusActive,
  boardCardInboxItem,
  boardCardInboxWorking,
  boardCardStallNeedsHuman,
  boardInboxFocusCardIds,
  boardInboxReviewClock,
  boardInboxReviewStates,
  boardParkedCards,
  decideBoardInboxCommand,
  normalizeBoardInboxState,
  boardInboxClockPass,
  boardInboxOlderThreadCount,
  boardInboxRecommendedOption,
  boardInboxWaitingSince,
  boardThreadInboxItem,
  rankBoardInboxItems,
  type BoardCardInboxContext,
  type BoardInboxItem,
  type BoardInboxThreadShell,
} from "./boardInbox.ts";

const EPOCH = "2026-06-01T00:00:00.000Z";
const LATER = "2026-06-02T00:00:00.000Z";
const EARLIER = "2026-05-01T00:00:00.000Z";

const shell = (overrides: Partial<BoardCardShell> = {}): BoardCardShell => ({
  cardId: BoardCardId.make("card-1"),
  key: "T3O-1",
  projectId: ProjectId.make("project-1"),
  labelIds: [],
  stage: BOARD_SEED_STAGE_IDS.building,
  orderKey: "m",
  title: "A card",
  blocked: false,
  dependencyCount: 0,
  hasBrief: true,
  archivedAt: null,
  hasPr: false,
  attachmentCount: 0,
  queued: false,
  stalled: false,
  stepRunning: false,
  held: false,
  stepAwaiting: null,
  stepConflictFix: false,
  threadState: "stopped",
  awaitingInput: false,
  activeThreadId: ThreadId.make("thread-1"),
  ...overrides,
});

const ctx = (overrides: Partial<BoardCardInboxContext> = {}): BoardCardInboxContext => ({
  stages: BOARD_SEED_STAGES,
  autoMergeArmed: false,
  isGroup: false,
  threadIdleSince: null,
  epoch: EPOCH,
  acknowledged: new Set(),
  ...overrides,
});

describe("boardCardInboxItem", () => {
  it("maps each wait to its type", () => {
    const cases: ReadonlyArray<[Partial<BoardCardShell>, string | null, string | null]> = [
      [{ awaitingInput: true, threadState: "waiting" }, "question", "input"],
      [{ stepAwaiting: "question" }, "question", "input"],
      [{ threadState: "waiting" }, "approval", "permission"],
      [{ stage: BOARD_SEED_STAGE_IDS.planning, planCount: 3 }, "plan", "split"],
      [{ stage: BOARD_SEED_STAGE_IDS.planning, held: true }, "plan", "plan"],
      [{ stage: BOARD_SEED_STAGE_IDS.merge, hasPr: true }, "sign-off", "ready"],
      [
        { stage: BOARD_SEED_STAGE_IDS.merge, hasPr: true, autoMergeGaveUp: true },
        "sign-off",
        "merge-gave-up",
      ],
      [{ stage: BOARD_SEED_STAGE_IDS.merge }, "failed", "no-pr"],
      [{ stalled: true }, "failed", "stalled"],
      [{ stalled: true, stalledReason: "worker-removed" }, "failed", "stalled"],
      [{ stalled: true, stalledReason: "usage-limit" }, null, null],
      [{ stalled: true, stalledReason: "waiting-retry" }, null, null],
      [{ held: true }, "stalled", "held"],
      [{ stepAwaiting: "stopped" }, "stalled", "stopped"],
      [{ stepAwaiting: "paused" }, null, null],
      [{ stepRunning: true }, null, null],
      [{ queued: true }, null, null],
      [{ blocked: true, dependencyCount: 1 }, null, null],
      [{}, null, null],
    ];
    for (const [overrides, type, reason] of cases) {
      const item = boardCardInboxItem(shell(overrides), ctx());
      expect([item?.type ?? null, item?.reason ?? null], JSON.stringify(overrides)).toEqual([
        type,
        reason,
      ]);
    }
  });

  it("raises a CI stop as Failed", () => {
    const item = boardCardInboxItem(
      shell({
        stage: BOARD_SEED_STAGE_IDS.ci,
        ci: {
          runId: "run",
          entry: 1,
          fixAttempts: 0,
          maxFixAttempts: 2,
          phase: "stopped",
          steps: [],
          stopReason: "Tests failed twice",
        },
      }),
      ctx(),
    );
    expect(item).toMatchObject({
      type: "failed",
      reason: "ci-stopped",
      detail: "Tests failed twice",
    });
  });

  it("ranks Question over every other wait on the same card", () => {
    const item = boardCardInboxItem(
      shell({ awaitingInput: true, threadState: "waiting", stalled: true, held: true }),
      ctx(),
    );
    expect(item?.type).toBe("question");
    expect(boardCardInboxItem(shell({ threadState: "waiting", stalled: true }), ctx())?.type).toBe(
      "approval",
    );
    expect(
      boardCardInboxItem(
        shell({
          stage: BOARD_SEED_STAGE_IDS.merge,
          hasPr: true,
          autoMergeGaveUp: true,
          stalled: true,
        }),
        ctx(),
      )?.type,
    ).toBe("sign-off");
  });

  it("keys items by card, type and stage, never by a label", () => {
    expect(boardCardInboxItem(shell({ held: true }), ctx())?.key).toBe(
      "card:card-1:stalled:building",
    );
  });

  it("raises nothing for a suspended card", () => {
    const card = shell({ awaitingInput: true, suspension: "eliminating" });
    expect(boardCardInboxItem(card, ctx())).toBeNull();
  });

  it("raises no sign-off while auto-merge is armed or for a group parent", () => {
    const card = shell({ stage: BOARD_SEED_STAGE_IDS.merge, hasPr: true });
    expect(boardCardInboxItem(card, ctx({ autoMergeArmed: true }))).toBeNull();
    expect(boardCardInboxItem(card, ctx({ isGroup: true }))).toBeNull();
  });

  it("never rolls up a parent's live children", () => {
    const parent = shell({ held: true, planTotal: 3, planDone: 1, awaitingInput: true });
    expect(boardCardInboxItem(parent, ctx({ isGroup: true }))).toBeNull();
    // Once the children are done its own gates raise again.
    expect(
      boardCardInboxItem(shell({ held: true, planTotal: 3, planDone: 3 }), ctx({ isGroup: true }))
        ?.type,
    ).toBe("stalled");
  });

  it("carries the settle grace as data instead of reading the clock", () => {
    const idle = "2026-06-02T10:00:00.000Z";
    const item = boardCardInboxItem(shell({ held: true }), ctx({ threadIdleSince: idle }));
    expect(item?.settleUntil).toBe(Date.parse(idle) + BOARD_ATTENTION_SETTLE_MS);
    const question = boardCardInboxItem(
      shell({ awaitingInput: true, threadState: "waiting" }),
      ctx({ threadIdleSince: idle }),
    );
    expect(question?.settleUntil).toBeNull();
  });

  describe("Done info", () => {
    const done = (overrides: Partial<BoardCardShell> = {}) =>
      shell({ stage: BOARD_SEED_STAGE_IDS.done, stageEnteredAt: LATER, ...overrides });

    it("raises Info for a leaf that finished after the epoch", () => {
      expect(boardCardInboxItem(done(), ctx())).toMatchObject({
        type: "info",
        reason: "done",
        detail: "Done: A card",
      });
    });

    it("stays out before the epoch, once acknowledged, and for a group's children", () => {
      expect(boardCardInboxItem(done({ stageEnteredAt: EARLIER }), ctx())).toBeNull();
      expect(boardCardInboxItem(done(), ctx({ epoch: null }))).toBeNull();
      const key = boardCardInboxItem(done(), ctx())?.key as string;
      expect(boardCardInboxItem(done(), ctx({ acknowledged: new Set([key]) }))).toBeNull();
      expect(
        boardCardInboxItem(done({ parentCardId: BoardCardId.make("parent") }), ctx()),
      ).toBeNull();
      expect(boardCardInboxItem(done(), ctx({ isGroup: true }))?.type).toBe("info");
    });
  });
});

describe("boardInboxWaitingSince", () => {
  it("uses the park stamp only when it belongs to the current stage", () => {
    expect(boardInboxWaitingSince({ parkedAt: LATER, stageEnteredAt: EPOCH })).toBe(LATER);
    expect(boardInboxWaitingSince({ parkedAt: EARLIER, stageEnteredAt: EPOCH })).toBe(EPOCH);
    expect(boardInboxWaitingSince({ stageEnteredAt: EPOCH })).toBe(EPOCH);
    expect(boardInboxWaitingSince({})).toBeNull();
  });
});

describe("boardCardInboxWorking", () => {
  it("holds running, queued, retrying and dependency-blocked cards", () => {
    expect(boardCardInboxWorking(shell({ stepRunning: true }))).toBe(true);
    expect(boardCardInboxWorking(shell({ queued: true }))).toBe(true);
    expect(boardCardInboxWorking(shell({ stalled: true, stalledReason: "waiting-retry" }))).toBe(
      true,
    );
    expect(boardCardInboxWorking(shell({ blocked: true, dependencyCount: 2 }))).toBe(true);
    expect(boardCardInboxWorking(shell({ stalled: true }))).toBe(false);
    expect(boardCardInboxWorking(shell())).toBe(false);
  });
});

const utc = (iso: string) => DateTime.makeUnsafe(iso);
const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const thread = (overrides: Partial<BoardInboxThreadShell> = {}): BoardInboxThreadShell => ({
  id: ThreadId.make("thread-a"),
  projectId: ProjectId.make("project-1"),
  title: "Plain thread",
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("thread-a"),
  },
  archivedAt: null,
  deletedAt: null,
  settledOverride: null,
  settledAt: null,
  status: "completed",
  latestRunId: "run-1" as BoardInboxThreadShell["latestRunId"],
  latestRunCompletedAt: utc(LATER),
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  lastVisitedAt: utc(EPOCH),
  updatedAt: utc(LATER),
  ...overrides,
});

const threadCtx = {
  environmentId: "env-1",
  cardThreadIds: new Set<string>(),
  cardThreadIdsComplete: true,
  epoch: EPOCH,
};

describe("boardThreadInboxItem", () => {
  it("raises Info for an unvisited completed run, and nothing once visited", () => {
    expect(boardThreadInboxItem(thread(), threadCtx)).toMatchObject({
      type: "info",
      key: "thread:env-1:thread-a:run-1",
    });
    expect(boardThreadInboxItem(thread({ lastVisitedAt: utc(LATER) }), threadCtx)).toBeNull();
    // Unknown visit or completion raises nothing.
    expect(boardThreadInboxItem(thread({ lastVisitedAt: undefined }), threadCtx)).toBeNull();
  });

  it("raises a Question when the reply ends with one", () => {
    const item = boardThreadInboxItem(
      thread({
        latestVisibleMessage: {
          id: "m" as never,
          role: "assistant",
          text: "Done. Should I also update the docs?",
          updatedAt: utc(LATER),
        },
        lastVisitedAt: utc(LATER),
      }),
      threadCtx,
    );
    expect(item).toMatchObject({ type: "question", reason: "question" });
  });

  it("raises pending requests as Question or Approval, keyed by request", () => {
    const request = (kind: "user_input" | "command") =>
      thread({
        status: "waiting",
        pendingRuntimeRequest: { id: "req-1" as never, kind, createdAt: utc(EARLIER) },
      });
    expect(boardThreadInboxItem(request("user_input"), threadCtx)).toMatchObject({
      type: "question",
      key: "thread:env-1:thread-a:req-1",
      waitingSince: EARLIER,
    });
    expect(boardThreadInboxItem(request("command"), threadCtx)?.type).toBe("approval");
  });

  it("raises Failed for a failed run, before or after the epoch", () => {
    expect(
      boardThreadInboxItem(
        thread({ status: "failed", latestRunCompletedAt: utc(EARLIER) }),
        threadCtx,
      )?.type,
    ).toBe("failed");
  });

  it("raises nothing for an interrupted run, a card's thread, a subagent or a settled thread", () => {
    expect(boardThreadInboxItem(thread({ status: "interrupted" }), threadCtx)).toBeNull();
    expect(boardThreadInboxItem(thread({ status: "cancelled" }), threadCtx)).toBeNull();
    expect(
      boardThreadInboxItem(thread(), { ...threadCtx, cardThreadIds: new Set(["thread-a"]) }),
    ).toBeNull();
    expect(
      boardThreadInboxItem(
        thread({
          lineage: {
            parentThreadId: ThreadId.make("p"),
            relationshipToParent: "subagent",
            rootThreadId: ThreadId.make("p"),
          },
        }),
        threadCtx,
      ),
    ).toBeNull();
    expect(boardThreadInboxItem(thread({ settledOverride: "settled" }), threadCtx)).toBeNull();
    expect(boardThreadInboxItem(thread({ archivedAt: utc(LATER) }), threadCtx)).toBeNull();
  });

  it("hides runs that completed before the epoch and counts them", () => {
    const old = thread({ latestRunCompletedAt: utc(EARLIER), lastVisitedAt: null });
    expect(boardThreadInboxItem(old, threadCtx)).toBeNull();
    expect(boardInboxOlderThreadCount([old, thread()], threadCtx)).toBe(1);
  });

  it("shows only pending requests while the card-thread set is incomplete", () => {
    const unknown = { ...threadCtx, cardThreadIdsComplete: false };
    expect(boardThreadInboxItem(thread(), unknown)).toBeNull();
    expect(boardThreadInboxItem(thread({ status: "failed" }), unknown)).toBeNull();
    expect(
      boardThreadInboxItem(
        thread({
          status: "waiting",
          pendingRuntimeRequest: { id: "req" as never, kind: "permission", createdAt: utc(LATER) },
        }),
        unknown,
      )?.type,
    ).toBe("approval");
  });

  it("never lists a known card thread's request, even while the set is incomplete", () => {
    const waiting = thread({
      status: "waiting",
      pendingRuntimeRequest: { id: "req" as never, kind: "user_input", createdAt: utc(LATER) },
    });
    const linkedOnly = {
      ...threadCtx,
      cardThreadIds: new Set(["thread-a"]),
      cardThreadIdsComplete: false,
    };
    expect(boardThreadInboxItem(waiting, linkedOnly)).toBeNull();
  });

  it("drops a snooze that newer activity woke", () => {
    const snoozed = thread({
      snoozedUntil: utc("2027-01-01T00:00:00.000Z"),
      snoozedAt: utc(EPOCH),
    });
    expect(boardThreadInboxItem(snoozed, threadCtx)?.snoozedUntil).toBeNull();
    const still = thread({
      snoozedUntil: utc("2027-01-01T00:00:00.000Z"),
      snoozedAt: utc("2026-06-03T00:00:00.000Z"),
    });
    expect(boardThreadInboxItem(still, threadCtx)?.snoozedUntil).toBe(
      Date.parse("2027-01-01T00:00:00.000Z"),
    );
  });
});

describe("boardInboxRecommendedOption", () => {
  it("finds the recommended option and strips its suffix", () => {
    expect(boardInboxRecommendedOption(["Keep it", "Split it (Recommended)", "Drop"])).toEqual({
      index: 1,
      label: "Split it",
    });
    expect(boardInboxRecommendedOption(["A (recommended) later", "B"])).toBeNull();
    expect(boardInboxRecommendedOption([])).toBeNull();
  });
});

describe("rankBoardInboxItems", () => {
  const card = (id: string, overrides: Partial<BoardCardShell>) =>
    boardCardInboxItem(shell({ cardId: BoardCardId.make(id), held: true, ...overrides }), ctx());

  it("orders tiers, then priority, stage, drag order and wait", () => {
    const items = [
      card("info", { stage: BOARD_SEED_STAGE_IDS.done, held: false, stageEnteredAt: LATER }),
      card("low", { priority: "low" }),
      card("normal-review", { stage: BOARD_SEED_STAGE_IDS.review }),
      card("normal-b", { orderKey: "b" }),
      card("normal-a-new", { orderKey: "a", parkedAt: LATER }),
      card("normal-a-old", { orderKey: "a", parkedAt: EPOCH }),
      card("high", { priority: "high" }),
      card("urgent-info", {
        priority: "urgent",
        stage: BOARD_SEED_STAGE_IDS.done,
        held: false,
        stageEnteredAt: LATER,
      }),
      boardThreadInboxItem(thread({ status: "failed" }), threadCtx),
    ].filter((item): item is BoardInboxItem => item !== null);
    const ranked = rankBoardInboxItems(items, { stages: BOARD_SEED_STAGES });
    // A "for information" item blocks no work, so even an Urgent card's ranks with the others.
    expect(ranked.map((item) => (item.kind === "card" ? item.cardId : "thread"))).toEqual([
      "high",
      "normal-review",
      "normal-a-old",
      "normal-a-new",
      "normal-b",
      "thread",
      "low",
      "urgent-info",
      "info",
    ]);
  });

  it("puts focus cards in their own tier", () => {
    const a = card("a", { priority: "high" });
    const b = card("b", { priority: "low" });
    const ranked = rankBoardInboxItems([a, b] as BoardInboxItem[], {
      stages: BOARD_SEED_STAGES,
      focusCardIds: new Set(["b"]),
    });
    expect(ranked.map((item) => (item.kind === "card" ? item.cardId : ""))).toEqual(["b", "a"]);
  });
});

describe("boardInboxClockPass", () => {
  const now = Date.parse("2026-06-02T10:00:00.000Z");

  it("hides settling and snoozed items and reports the next boundary", () => {
    const settling = boardCardInboxItem(
      shell({ cardId: BoardCardId.make("settling"), held: true }),
      ctx({ threadIdleSince: isoAt(now - 1_000) }),
    );
    const snoozed = boardCardInboxItem(
      shell({ cardId: BoardCardId.make("snoozed"), held: true }),
      ctx(),
    );
    const back = boardCardInboxItem(shell({ cardId: BoardCardId.make("back"), held: true }), ctx());
    const items = [settling, snoozed, back].filter((i): i is NonNullable<typeof i> => i !== null);
    const result = boardInboxClockPass(items, {
      now,
      cardSnoozes: [
        {
          itemKey: snoozed?.key as string,
          until: isoAt(now + 60_000),
          count: 1,
        },
        {
          itemKey: back?.key as string,
          until: isoAt(now - 60_000),
          count: 2,
        },
      ],
    });
    expect(result.needsYou.map((item) => item.cardId)).toEqual(["back"]);
    expect(result.snoozed.map((entry) => [entry.item.cardId, entry.count])).toEqual([
      ["snoozed", 1],
    ]);
    expect(result.returnCounts.get(back?.key as string)).toBe(2);
    expect(result.nextBoundary).toBe(now + 4_000);
  });

  it("a snooze holds the wait it was set on; the card's next request shows", () => {
    const question = (parkedAt: string) =>
      boardCardInboxItem(
        shell({ stepAwaiting: "question", parkedAt, stageEnteredAt: EARLIER }),
        ctx(),
      )!;
    const cardSnoozes = [
      { itemKey: question(EPOCH).key, until: isoAt(now + 60_000), count: 1, waitingSince: EPOCH },
    ];
    expect(boardInboxClockPass([question(EPOCH)], { now, cardSnoozes }).needsYou).toEqual([]);
    expect(boardInboxClockPass([question(LATER)], { now, cardSnoozes }).needsYou).toHaveLength(1);
  });

  it("a snooze records the item's wait, and a new wait restarts its count", () => {
    const cardId = BoardCardId.make("asker");
    const itemKey = `card:${cardId}:question:${BOARD_SEED_STAGE_IDS.building}`;
    const board = (parkedAt: string, snoozes: BoardInboxState["snoozes"]) => ({
      cards: [
        {
          id: cardId,
          archivedAt: null,
          stage: BOARD_SEED_STAGE_IDS.building,
          stageEnteredAt: EARLIER,
        } as unknown as BoardCard,
      ],
      stepStates: [{ cardId, parkedAt } as unknown as BoardCardStepState],
      inbox: { snoozes, acknowledged: [] },
    });
    const snooze = (parkedAt: string, snoozes: BoardInboxState["snoozes"]) => {
      const decided = decideBoardInboxCommand(board(parkedAt, snoozes), {
        type: "board.inbox.snooze",
        commandId: CommandId.make("cmd-snooze"),
        itemKey,
        until: "2099-01-01T00:00:00.000Z",
        createdAt: LATER,
      });
      if ("error" in decided) throw new Error(decided.error);
      return decided.state.snoozes[0]!;
    };
    const first = snooze(EPOCH, []);
    expect(first).toMatchObject({ waitingSince: EPOCH, count: 1 });
    expect(snooze(EPOCH, [first]).count).toBe(2);
    expect(snooze(LATER, [first])).toMatchObject({ waitingSince: LATER, count: 1 });
  });

  it("a stalled item's snooze holds its stall, which the snooze command records", () => {
    const cardId = BoardCardId.make("staller");
    const stalled = boardCardInboxItem(
      shell({ cardId, stallSince: EPOCH, parkedAt: LATER, stageEnteredAt: EARLIER }),
      ctx(),
    )!;
    expect(stalled).toMatchObject({ type: "stalled", waitingSince: EPOCH });
    const board = {
      cards: [
        {
          id: cardId,
          archivedAt: null,
          stage: BOARD_SEED_STAGE_IDS.building,
          stageEnteredAt: EARLIER,
        } as unknown as BoardCard,
      ],
      stepStates: [{ cardId, parkedAt: LATER, stallSince: EPOCH } as unknown as BoardCardStepState],
      inbox: { snoozes: [], acknowledged: [] },
    };
    const command = {
      type: "board.inbox.snooze" as const,
      commandId: CommandId.make("cmd-snooze"),
      itemKey: stalled.key,
      until: isoAt(now + 60_000),
      createdAt: LATER,
    };
    for (const decided of [
      decideBoardInboxCommand(board, command),
      decideBoardInboxCommand(board, { ...command, waitingSince: stalled.waitingSince! }),
    ]) {
      if ("error" in decided) throw new Error(decided.error);
      const pass = boardInboxClockPass([stalled], { now, cardSnoozes: decided.state.snoozes });
      expect(pass.needsYou).toEqual([]);
    }
  });

  it("an approval waits from its own request, so a snooze on one does not hide the next", () => {
    const approval = (raisedAt: string) =>
      boardCardInboxItem(
        shell({ threadState: "waiting", awaitingSince: raisedAt, stageEnteredAt: EARLIER }),
        ctx(),
      )!;
    expect(approval(EPOCH)).toMatchObject({ type: "approval", waitingSince: EPOCH });
    const cardSnoozes = [
      { itemKey: approval(EPOCH).key, until: isoAt(now + 60_000), count: 1, waitingSince: EPOCH },
    ];
    expect(boardInboxClockPass([approval(EPOCH)], { now, cardSnoozes }).needsYou).toEqual([]);
    expect(boardInboxClockPass([approval(LATER)], { now, cardSnoozes }).needsYou).toHaveLength(1);
  });

  it("applies a thread's own snooze", () => {
    const item = boardThreadInboxItem(
      thread({ snoozedUntil: utc("2026-06-02T11:00:00.000Z"), snoozedAt: utc(LATER) }),
      threadCtx,
    );
    const result = boardInboxClockPass([item as BoardInboxItem], { now, cardSnoozes: [] });
    expect(result.needsYou).toEqual([]);
    expect(result.snoozed[0]?.count).toBeNull();
  });
});

describe("withBoardStepParkStamp", () => {
  const step = (status: BoardCardStepState["status"], parkedAt?: string) =>
    ({ status, ...(parkedAt === undefined ? {} : { parkedAt }) }) as BoardCardStepState;

  it("stamps the first park and keeps it across a re-park and a settle", () => {
    const parked = withBoardStepParkStamp(step("running"), step("awaiting-input"), EARLIER);
    expect(parked.parkedAt).toBe(EARLIER);
    const reparked = withBoardStepParkStamp(parked, step("stalled"), EPOCH);
    expect(reparked.parkedAt).toBe(EARLIER);
    const settled = withBoardStepParkStamp(reparked, step("succeeded"), LATER);
    expect(settled.parkedAt).toBe(EARLIER);
  });

  it("drops the stamp when the step is back at work, and restamps the next park", () => {
    const resumed = withBoardStepParkStamp(
      step("paused", EARLIER),
      step("running", EARLIER),
      EPOCH,
    );
    expect(resumed.parkedAt).toBeUndefined();
    expect(withBoardStepParkStamp(resumed, step("paused"), LATER).parkedAt).toBe(LATER);
  });
});

describe("parked lists and their reviews (T3O-160)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const at = isoAt;
  const epochMs = Date.parse(EPOCH);
  const parked = (
    id: string,
    list: "later" | "someday",
    parkedAt: number,
    until: number | null = null,
  ): BoardCardShell =>
    shell({
      cardId: BoardCardId.make(id),
      key: id,
      suspension: list,
      park: [at(parkedAt), until === null ? null : at(until)],
    });

  it("a parked card raises no item and is not Working", () => {
    const card = parked("c-1", "later", epochMs);
    expect(boardCardInboxItem({ ...card, awaitingInput: true }, ctx())).toBe(null);
    expect(boardCardInboxWorking({ ...card, queued: true })).toBe(false);
  });

  it("lists a list's cards oldest first, keeping dated ones apart", () => {
    const cards = [
      parked("new", "later", epochMs + 2 * DAY),
      parked("old", "later", epochMs),
      parked("dated", "later", epochMs + DAY, epochMs + 9 * DAY),
      parked("other", "someday", epochMs),
      shell({ cardId: BoardCardId.make("plain") }),
    ];
    const { undated, dated } = boardParkedCards(cards, "later");
    expect(undated.map((card) => card.cardId)).toEqual(["old", "new"]);
    expect(dated.map((card) => card.cardId)).toEqual(["dated"]);
  });

  it("Later falls due a week after the last review and is overdue at two", () => {
    const cards = [parked("c-1", "later", epochMs), parked("c-2", "later", epochMs + DAY)];
    const states = boardInboxReviewStates({ cards, reviews: undefined, epoch: EPOCH });
    expect(states).toHaveLength(1);
    const [state] = states;
    expect(state!.dueAt).toBe(epochMs + BOARD_INBOX_REVIEW_INTERVAL_MS.later);
    const before = boardInboxReviewClock(states, epochMs + 6 * DAY);
    expect(before.items).toEqual([]);
    expect(before.nextBoundary).toBe(epochMs + 7 * DAY);
    const due = boardInboxReviewClock(states, epochMs + 7 * DAY);
    expect(due.items.map((item) => [item.key, item.count, item.overdue])).toEqual([
      ["review:later", 2, false],
    ]);
    expect(due.overdue).toEqual([]);
    expect(due.nextBoundary).toBe(epochMs + 14 * DAY);
    const overdue = boardInboxReviewClock(states, epochMs + 14 * DAY);
    expect(overdue.items[0]?.overdue).toBe(true);
    expect(overdue.overdue.map((item) => item.oldestAt)).toEqual([at(epochMs)]);
  });

  it("counts from the oldest park when that is later than the last review", () => {
    // The epoch is 20 days old when the first card is parked: no reminder, no overdue chip.
    const parkedAt = epochMs + 20 * DAY;
    const states = boardInboxReviewStates({
      cards: [parked("c-1", "later", parkedAt)],
      reviews: undefined,
      epoch: EPOCH,
    });
    const atPark = boardInboxReviewClock(states, parkedAt);
    expect(atPark.items).toEqual([]);
    expect(atPark.overdue).toEqual([]);
    expect(atPark.nextBoundary).toBe(parkedAt + 7 * DAY);
    expect(boardInboxReviewClock(states, parkedAt + 7 * DAY).items).toHaveLength(1);
    expect(boardInboxReviewClock(states, parkedAt + 14 * DAY).overdue).toHaveLength(1);
  });

  it("Someday/Maybe falls due at 30 days, counted from its last review", () => {
    const cards = [parked("c-1", "someday", epochMs)];
    const doneAt = epochMs + 40 * DAY;
    const states = boardInboxReviewStates({
      cards,
      reviews: [{ list: "someday", doneAt: at(doneAt), snoozedUntil: null }],
      epoch: EPOCH,
    });
    expect(boardInboxReviewClock(states, doneAt + 29 * DAY).items).toEqual([]);
    expect(boardInboxReviewClock(states, doneAt + 30 * DAY).items).toHaveLength(1);
    expect(boardInboxReviewClock(states, doneAt + 60 * DAY).overdue).toHaveLength(1);
  });

  it("raises no reminder while the list has nothing reviewable", () => {
    const dated = [parked("c-1", "later", epochMs, epochMs + 30 * DAY)];
    expect(boardInboxReviewStates({ cards: dated, reviews: undefined, epoch: EPOCH })).toEqual([]);
    expect(boardInboxReviewStates({ cards: [], reviews: undefined, epoch: EPOCH })).toEqual([]);
  });

  it("a snooze hides a due reminder until it ends, but not the overdue chip", () => {
    const cards = [parked("c-1", "later", epochMs)];
    const now = epochMs + 15 * DAY;
    const states = boardInboxReviewStates({
      cards,
      reviews: [{ list: "later", doneAt: null, snoozedUntil: at(now + DAY) }],
      epoch: EPOCH,
    });
    const snoozed = boardInboxReviewClock(states, now);
    expect(snoozed.items).toEqual([]);
    expect(snoozed.overdue).toHaveLength(1);
    expect(snoozed.nextBoundary).toBe(now + DAY);
    expect(boardInboxReviewClock(states, now + DAY).items).toHaveLength(1);
  });

  const board = { cards: [], inbox: { snoozes: [], acknowledged: [] } };

  it("review-done records now and clears a snooze; other inbox commands keep it", () => {
    const done = decideBoardInboxCommand(board, {
      type: "board.inbox.review-done",
      commandId: CommandId.make("cmd-1"),
      list: "someday",
      createdAt: LATER,
    });
    if ("error" in done) throw new Error(done.error);
    expect(done.state.reviews).toEqual([{ list: "someday", doneAt: LATER, snoozedUntil: null }]);
    expect(normalizeBoardInboxState(done.state)).toEqual(done.state);
    const acknowledged = {
      ...done.state,
      acknowledged: [
        {
          itemKey: "card:x:info:done",
          cardId: BoardCardId.make("x"),
          stageId: BOARD_SEED_STAGE_IDS.done,
        },
      ],
    };
    const unacknowledged = decideBoardInboxCommand(
      { cards: [], inbox: acknowledged },
      {
        type: "board.inbox.unacknowledge",
        commandId: CommandId.make("cmd-2"),
        itemKeys: ["card:x:info:done"],
        createdAt: LATER,
      },
    );
    if ("error" in unacknowledged) throw new Error(unacknowledged.error);
    expect(unacknowledged.state.acknowledged).toEqual([]);
    expect(unacknowledged.state.reviews).toEqual(done.state.reviews);
  });

  it("a review snooze caps at a day and must end in the future", () => {
    const now = Date.parse(LATER);
    const capped = decideBoardInboxCommand(board, {
      type: "board.inbox.snooze-review",
      commandId: CommandId.make("cmd-1"),
      list: "later",
      until: at(now + 3 * DAY),
      createdAt: LATER,
    });
    if ("error" in capped) throw new Error(capped.error);
    expect(capped.state.reviews).toEqual([
      { list: "later", doneAt: null, snoozedUntil: at(now + DAY) },
    ]);
    const past = decideBoardInboxCommand(board, {
      type: "board.inbox.snooze-review",
      commandId: CommandId.make("cmd-2"),
      list: "later",
      until: EARLIER,
      createdAt: LATER,
    });
    expect("error" in past).toBe(true);
  });
});

// ── T3o: operator inbox C (T3O-161) ────────────────────────────────────────

describe("boardCardStallNeedsHuman", () => {
  const since = Date.parse(EPOCH);
  const silence = { lastActivityAt: isoAt(since + 60_000), timeoutMs: 600_000 };

  it("needs a human at once while the step is not running", () => {
    const card = shell({ stallSince: EPOCH, stepRunning: false, stalled: true });
    expect(boardCardStallNeedsHuman(card, null, since)).toBe(true);
    expect(boardCardStallNeedsHuman(shell({ stepRunning: false }), null, since)).toBe(false);
  });

  it("needs one for a running step only once its thread is silent past the timeout", () => {
    const card = shell({ stallSince: EPOCH, stepRunning: true });
    expect(boardCardStallNeedsHuman(card, silence, since + 600_000)).toBe(false);
    expect(boardCardStallNeedsHuman(card, silence, since + 660_000)).toBe(true);
    // No known timeout: a running step is never flagged.
    expect(boardCardStallNeedsHuman(card, { ...silence, timeoutMs: null }, since * 2)).toBe(false);
    // Silence counts from the episode's start when the thread's last output is older.
    const old = { lastActivityAt: isoAt(since - 60_000), timeoutMs: 600_000 };
    expect(boardCardStallNeedsHuman(card, old, since + 599_000)).toBe(false);
  });
});

describe("Stalled card items", () => {
  const since = Date.parse(EPOCH);

  it("raises Stalled from the stall episode, waiting since it began", () => {
    // The board's own retry is Working's; the episode is the operator's once it is queued again.
    const retrying = shell({
      stallSince: EPOCH,
      stalled: true,
      stalledReason: "waiting-retry",
      retryAt: LATER,
    });
    expect(boardCardInboxItem(retrying, ctx())).toBeNull();
    expect(boardCardInboxWorking(retrying)).toBe(true);
    const item = boardCardInboxItem(shell({ stallSince: EPOCH, queued: true }), ctx());
    expect(item).toMatchObject({
      type: "stalled",
      reason: "stalled",
      waitingSince: EPOCH,
      settleUntil: null,
      key: `card:card-1:stalled:${BOARD_SEED_STAGE_IDS.building}`,
    });
  });

  it("holds a running step's stall back until silence passes the timeout", () => {
    const card = shell({ stallSince: EPOCH, stepRunning: true });
    const item = boardCardInboxItem(
      card,
      ctx({ stallSilence: { lastActivityAt: isoAt(since + 1_000), timeoutMs: 60_000 } }),
    );
    expect(item?.settleUntil).toBe(since + 61_000);
    const recent = boardInboxClockPass([item as BoardInboxItem], {
      now: since + 30_000,
      cardSnoozes: [],
    });
    expect(recent.needsYou).toEqual([]);
    expect(recent.nextBoundary).toBe(since + 61_000);
    const silent = boardInboxClockPass([item as BoardInboxItem], {
      now: since + 61_000,
      cardSnoozes: [],
    });
    expect(silent.needsYou).toHaveLength(1);
    // A running step stays in Working meanwhile.
    expect(boardCardInboxWorking(card)).toBe(true);
  });

  it("never sets a timer for a running stall with no known timeout", () => {
    const item = boardCardInboxItem(shell({ stallSince: EPOCH, stepRunning: true }), ctx());
    expect(item?.settleUntil).toBe(Number.POSITIVE_INFINITY);
    const result = boardInboxClockPass([item as BoardInboxItem], { now: since, cardSnoozes: [] });
    expect(result.needsYou).toEqual([]);
    expect(result.nextBoundary).toBeNull();
  });

  it("raises one item per card: a gate or a failure outranks the stall", () => {
    const question = boardCardInboxItem(
      shell({ stallSince: EPOCH, stepAwaiting: "question", stepRunning: false }),
      ctx(),
    );
    expect(question?.type).toBe("question");
    const gaveUp = boardCardInboxItem(
      shell({ stallSince: EPOCH, stalled: true, stalledReason: "gave-up" }),
      ctx(),
    );
    expect(gaveUp?.type).toBe("failed");
  });

  it("leaves a usage-limit wait inside an episode to the board", () => {
    const card = shell({
      stallSince: EPOCH,
      stalled: true,
      stalledReason: "usage-limit",
      retryAt: LATER,
    });
    expect(boardCardStallNeedsHuman(card, null, since)).toBe(false);
    expect(boardCardInboxItem(card, ctx())).toBeNull();
    expect(boardCardInboxWorking(card)).toBe(true);
  });

  it("raises nothing while a human has paused the step inside an episode", () => {
    const card = shell({ stallSince: EPOCH, stepRunning: false, stepAwaiting: "paused" });
    expect(boardCardStallNeedsHuman(card, null, since)).toBe(false);
    expect(boardCardInboxItem(card, ctx())).toBeNull();
  });

  it("raises nothing for a suspended card or a dependency block", () => {
    expect(
      boardCardInboxItem(
        shell({ stallSince: EPOCH, stalled: true, suspension: "eliminating" }),
        ctx(),
      ),
    ).toBeNull();
    expect(
      boardCardInboxItem(
        shell({ stallSince: EPOCH, queued: true, blocked: true, dependencyCount: 1 }),
        ctx(),
      ),
    ).toBeNull();
  });
});

describe("plain thread stalls", () => {
  const last = Date.parse(LATER);

  it("raises Stalled for a running thread silent past the stall time", () => {
    const item = boardThreadInboxItem(thread({ status: "running" }), threadCtx);
    expect(item).toMatchObject({
      type: "stalled",
      reason: "stalled",
      key: "thread:env-1:thread-a:run-1:stalled",
      waitingSince: LATER,
      settleUntil: last + BOARD_INBOX_THREAD_STALL_MS,
    });
    const early = boardInboxClockPass([item as BoardInboxItem], {
      now: last + 60_000,
      cardSnoozes: [],
    });
    expect(early.needsYou).toEqual([]);
    expect(early.nextBoundary).toBe(last + BOARD_INBOX_THREAD_STALL_MS);
    const late = boardInboxClockPass([item as BoardInboxItem], {
      now: last + BOARD_INBOX_THREAD_STALL_MS,
      cardSnoozes: [],
    });
    expect(late.needsYou).toHaveLength(1);
  });

  it("raises nothing for a card's running thread", () => {
    expect(
      boardThreadInboxItem(thread({ status: "running" }), {
        ...threadCtx,
        cardThreadIds: new Set(["thread-a"]),
      }),
    ).toBeNull();
  });
});

describe("focus", () => {
  it("is active only while set and not parked; eliminating keeps it", () => {
    expect(boardCardFocusActive({ focusedAt: EPOCH })).toBe(true);
    expect(boardCardFocusActive({})).toBe(false);
    expect(boardCardFocusActive({ focusedAt: EPOCH, suspension: { kind: "later" } })).toBe(false);
    expect(boardCardFocusActive({ focusedAt: EPOCH, suspension: { kind: "eliminating" } })).toBe(
      true,
    );
    expect(boardCardFocusActive({ focusedAt: EPOCH, suspension: "eliminating" })).toBe(true);
  });

  it("collects live focus cards, which rank below Urgent and above the rest", () => {
    const cards = [
      shell({ cardId: BoardCardId.make("focus"), focusedAt: EPOCH, held: true, priority: "low" }),
      shell({ cardId: BoardCardId.make("urgent"), held: true, priority: "urgent" }),
      shell({ cardId: BoardCardId.make("high"), held: true, priority: "high" }),
      shell({ cardId: BoardCardId.make("gone"), focusedAt: EPOCH, archivedAt: LATER }),
    ];
    const focusCardIds = boardInboxFocusCardIds(cards);
    expect([...focusCardIds]).toEqual(["focus"]);
    const items = cards
      .map((card) => boardCardInboxItem(card, ctx()))
      .filter((item): item is NonNullable<typeof item> => item !== null);
    const ranked = rankBoardInboxItems(items, { stages: BOARD_SEED_STAGES, focusCardIds });
    expect(ranked.map((item) => item.cardId)).toEqual(["urgent", "focus", "high"]);
  });
});
