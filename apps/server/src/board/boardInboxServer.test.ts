/**
 * T3o: operator inbox C (T3O-161) on the server: the builder reads a card's step and thread the
 * way the client's snapshot does, the stall episode and focus survive a restart, and the wait log
 * opens and closes one row per wait and reads back as measures.
 */
import { DateTime } from "effect";
import {
  BOARD_SEED_STAGES,
  BoardCardId,
  BoardStageId,
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type BoardCard,
  type BoardCardStepState,
  type BoardEvent,
  type BoardState,
  type BoardThreadStateSource,
} from "@t3tools/contracts";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { BoardQueries } from "./BoardQueries.ts";
import {
  boardInboxMeasuresFromRows,
  diffBoardInboxLog,
  inboxLogSetAside,
} from "./boardInboxLog.ts";
import {
  boardCardInboxItemsForServer,
  boardCardInboxShellsForServer,
  boardThreadStateSource,
} from "./boardInboxServer.ts";
import {
  boardStackEngine,
  boardStackSnapshotQuery,
  makeBoardStackTestLayer,
} from "./boardStack.testkit.ts";
import { projectBoardEvent, type BoardReadModel } from "./projector.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-01T01:00:00.000Z";
const projectId = ProjectId.make("project-1");

function makeCard(id: string, overrides: Partial<BoardCard> = {}): BoardCard {
  return {
    id: BoardCardId.make(id),
    key: `T3-${id}`,
    cardNumber: 1,
    projectId,
    labels: [],
    stage: BoardStageId.make("building"),
    orderKey: "m",
    title: id,
    briefRef: null,
    dependsOn: [],
    parentCardId: null,
    sourcePlanId: null,
    group: null,
    threadLinks: [
      { threadId: ThreadId.make(`thread-${id}`), role: "stage", linkedAt: NOW, tombstonedAt: null },
    ],
    attachments: [],
    externalRef: null,
    humanInLoop: null,
    reviewOverrides: null,
    modelOverrides: null,
    splitRationale: null,
    baseBranch: null,
    scheduledStartAt: null,
    autoPlanSetting: null,
    autoSignOffSetting: null,
    autoBuildSetting: null,
    autoMergeSetting: null,
    autoMergeHold: null,
    mergeStrategy: null,
    priority: "normal",
    pinnedWorkerId: null,
    placedWorkerId: null,
    workerMove: null,
    placementOrphaned: null,
    ci: null,
    ciLastOutcome: null,
    ciRoundTrips: 0,
    resources: null,
    worktree: null,
    pullRequest: null,
    pullRequestHistory: [],
    pullRequestFloor: null,
    blocked: false,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as BoardCard;
}

function makeStep(id: string, overrides: Partial<BoardCardStepState> = {}): BoardCardStepState {
  return {
    cardId: BoardCardId.make(id),
    stepId: "building",
    stepLabel: null,
    stageLabel: "Building",
    attempt: 1,
    stallCount: 0,
    stageEntryRecoveries: 0,
    humanTurnAt: null,
    lastNudgeAt: null,
    baseTipAtRoundStart: null,
    lastError: null,
    awaitingReason: "question",
    stalledReason: "gave-up",
    retryAt: null,
    prompt: "do it",
    providerInstanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    mode: "build",
    runtimeMode: "auto",
    humanInLoop: false,
    maxAttempts: 3,
    timeoutMs: 600_000,
    threadId: ThreadId.make(`thread-${id}`),
    status: "running",
    slotHeld: true,
    forceStart: false,
    queuedBy: null,
    queuedDetail: null,
    startedAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const board = (
  cards: ReadonlyArray<BoardCard>,
  stepStates: ReadonlyArray<BoardCardStepState>,
): BoardState => ({
  cards: [...cards],
  stages: BOARD_SEED_STAGES,
  stepStates: [...stepStates],
  nextCardNumberByProject: {},
});

const idleThread: BoardThreadStateSource = {
  hasPendingUserInput: false,
  hasPendingApprovals: false,
  session: { status: "idle" },
};

const itemsFor = (
  state: BoardState,
  threadOf: (card: BoardCard) => BoardThreadStateSource | null = () => null,
) =>
  boardCardInboxItemsForServer({
    board: state,
    boardWideAutoMerge: false,
    epoch: null,
    acknowledged: new Set(),
    threadOf,
  });

describe("boardCardInboxItemsForServer", () => {
  it("sees Question and Approval through the thread-state join", () => {
    const state = board(
      [makeCard("asks"), makeCard("approves"), makeCard("works")],
      [makeStep("asks"), makeStep("approves"), makeStep("works")],
    );
    const items = itemsFor(state, (card) =>
      card.id === "asks"
        ? { ...idleThread, hasPendingUserInput: true, session: { status: "running" } }
        : card.id === "approves"
          ? { ...idleThread, hasPendingApprovals: true, session: { status: "running" } }
          : { ...idleThread, session: { status: "running" } },
    );
    expect(items.map((item) => [item.cardId, item.type])).toEqual([
      ["approves", "approval"],
      ["asks", "question"],
    ]);
  });

  it("maps the gateway's thread state onto the shell's thread source", () => {
    expect(
      boardThreadStateSource({
        awaitingUserInput: true,
        awaitingPermission: false,
        sessionStatus: "running",
        backgroundWork: null,
        pendingRequestAt: "2026-06-01T00:00:00.000Z",
      } as never),
    ).toEqual({
      hasPendingUserInput: true,
      hasPendingApprovals: false,
      session: { status: "running" },
      backgroundLiveness: null,
      pendingRequestAt: "2026-06-01T00:00:00.000Z",
    });
  });

  it("classifies each step state as the client's agreement fixtures do", () => {
    const state = board(
      [
        makeCard("parked", { stage: BoardStageId.make("building") }),
        makeCard("plan", { stage: BoardStageId.make("planning") }),
        makeCard("gave-up"),
        makeCard("retrying"),
        makeCard("running"),
        makeCard("queued"),
        makeCard("backlog", { stage: BoardStageId.make("backlog"), threadLinks: [] }),
      ],
      [
        makeStep("parked", { status: "awaiting-input", awaitingReason: "question" }),
        makeStep("plan", { stepId: "planning", mode: "plan", status: "succeeded" }),
        makeStep("gave-up", { status: "stalled", stalledReason: "gave-up" }),
        makeStep("retrying", {
          status: "stalled",
          stalledReason: "waiting-retry",
          retryAt: LATER,
          stallSince: NOW,
        }),
        makeStep("running"),
        makeStep("queued", { status: "queued" }),
      ],
    );
    const types = new Map(itemsFor(state).map((item) => [String(item.cardId), item.type]));
    expect(Object.fromEntries(types)).toEqual({
      parked: "question",
      plan: "plan",
      "gave-up": "failed",
      retrying: "stalled",
    });
  });

  it("holds a running step's stall back until silence passes the step's timeout", () => {
    const state = board([makeCard("quiet")], [makeStep("quiet", { stallSince: NOW })]);
    const [item] = boardCardInboxItemsForServer({
      board: state,
      boardWideAutoMerge: false,
      epoch: null,
      acknowledged: new Set(),
      threadOf: () => null,
      silenceOf: () => ({ lastActivityAt: NOW, timeoutMs: 600_000 }),
    });
    expect(item?.type).toBe("stalled");
    expect(item?.settleUntil).toBe(Date.parse(NOW) + 600_000);
  });

  it("ranks a focus card's item above the rest, below urgent", () => {
    const state = board(
      [
        makeCard("plain", { priority: "high" }),
        makeCard("focus", { focusedAt: NOW }),
        makeCard("urgent", { priority: "urgent" }),
      ],
      ["plain", "focus", "urgent"].map((id) =>
        makeStep(id, { status: "stalled", stalledReason: "gave-up" }),
      ),
    );
    expect(itemsFor(state).map((item) => item.cardId)).toEqual(["urgent", "focus", "plain"]);
  });
});

const parkedLater: NonNullable<BoardCard["suspension"]> = {
  kind: "later",
  at: NOW,
  until: null,
  resumeStep: false,
};

describe("wait log", () => {
  it("opens new items, closes gone ones, and leaves an unreadable card's rows open", () => {
    const open = [
      { id: 1, itemKey: "card:a:question:building" },
      { id: 2, itemKey: "card:b:stalled:building" },
      { id: 3, itemKey: "card:c:approval:building" },
    ];
    const diff = diffBoardInboxLog(
      open,
      [
        { itemKey: "card:a:question:building", cardId: "a", type: "question" },
        { itemKey: "card:d:failed:building", cardId: "d", type: "failed" },
      ],
      new Set(["c"]),
    );
    expect(diff.opened.map((item) => item.itemKey)).toEqual(["card:d:failed:building"]);
    expect(diff.closedIds).toEqual([2]);
    expect(diff.closedBy.get(2)).toBe("resolved");
  });

  it("closes a set-aside card's waits by how it was set aside", () => {
    const setAside = inboxLogSetAside([
      { id: BoardCardId.make("p"), archivedAt: null, suspension: parkedLater },
      { id: BoardCardId.make("a"), archivedAt: NOW as BoardCard["archivedAt"] },
      { id: BoardCardId.make("l"), archivedAt: null },
    ]);
    expect([...setAside]).toEqual([
      ["p", "parked"],
      ["a", "archived"],
    ]);
    const diff = diffBoardInboxLog(
      [
        { id: 1, itemKey: "card:p:question:building" },
        { id: 2, itemKey: "card:l:question:building" },
        { id: 3, itemKey: "card:gone:question:building" },
      ],
      [],
      new Set(),
      setAside,
      new Set(["p", "a", "l"]),
    );
    // A deleted card's wait ended unanswered, so it is not counted either.
    expect([...diff.closedBy]).toEqual([
      [1, "parked"],
      [2, "resolved"],
      [3, "archived"],
    ]);
  });

  it("measures the median and total of the waits that ended", () => {
    const at = (minutes: number) =>
      DateTime.formatIso(DateTime.makeUnsafe(Date.parse(NOW) + minutes * 60_000));
    expect(
      boardInboxMeasuresFromRows([
        { openedAt: at(0), closedAt: at(10) },
        { openedAt: at(0), closedAt: at(30) },
        { openedAt: at(5), closedAt: at(25) },
      ]),
    ).toEqual({ windowDays: 7, count: 3, medianWaitMs: 20 * 60_000, totalWaitMs: 60 * 60_000 });
    expect(boardInboxMeasuresFromRows([])).toMatchObject({ count: 0, medianWaitMs: null });
  });
});

it.layer(makeBoardStackTestLayer("t3o-board-inbox-c-test-"))("inbox C on the stack", (it) => {
  const cardId = BoardCardId.make("card-stall");
  const frozen = {
    prompt: "Do the work.",
    providerInstanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5-codex",
    mode: "build",
    runtimeMode: "auto",
    humanInLoop: false,
    maxAttempts: 3,
    timeoutMs: 60_000,
    baseTipAtRoundStart: null,
  } as const;

  it.effect(
    "the builder's step fields match the snapshot, and stallSince and focus survive a restart",
    () =>
      Effect.gen(function* () {
        const engine = yield* boardStackEngine;
        const snapshotQuery = yield* boardStackSnapshotQuery;
        yield* engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("cmd-project"),
          projectId,
          title: "Inbox project",
          workspaceRoot: "/tmp/inbox-project",
          createdAt: NOW,
        });
        yield* engine.dispatch({
          type: "board.card.create",
          commandId: CommandId.make("cmd-card"),
          cardId,
          projectId,
          title: "Stalls",
          orderKey: "m",
          createdAt: NOW,
        });
        yield* engine.dispatch({
          type: "board.card.select-step",
          commandId: CommandId.make("cmd-select"),
          cardId,
          stepId: "backlog",
          stepLabel: null,
          stageLabel: "Backlog",
          ...frozen,
          createdAt: NOW,
        });
        yield* engine.dispatch({
          type: "board.card.recover-step",
          commandId: CommandId.make("cmd-stall"),
          cardId,
          stepId: "backlog",
          threadId: null,
          escalateToHuman: true,
          progressed: false,
          stalledReason: "waiting-retry",
          retryAt: LATER,
          createdAt: NOW,
        });
        yield* engine.dispatch({
          type: "board.card.set-focus",
          commandId: CommandId.make("cmd-focus"),
          cardId,
          createdAt: NOW,
        });

        const rehydrated = yield* snapshotQuery.getCommandReadModel();
        const step = rehydrated.board?.stepStates?.[0];
        assert.strictEqual(step?.stallSince, NOW);
        assert.strictEqual(rehydrated.board?.cards[0]?.focusedAt, NOW);

        const snapshot = yield* snapshotQuery.getBoardSnapshot();
        const fromSnapshot = snapshot.cards[0]!;
        const [fromBuilder] = boardCardInboxShellsForServer({
          board: rehydrated.board!,
          threadOf: () => null,
        });
        const STEP_FIELDS = [
          "queued",
          "stalled",
          "stepRunning",
          "held",
          "stepAwaiting",
          "stalledReason",
          "retryAt",
          "stepConflictFix",
          "stepChecksFix",
          "parkedAt",
          "stallSince",
          "focusedAt",
        ] as const;
        for (const field of STEP_FIELDS) {
          assert.deepStrictEqual(fromBuilder?.[field], fromSnapshot[field], field);
        }
        assert.strictEqual(fromSnapshot.stallSince, NOW);

        let replayed = {} as BoardReadModel;
        for (const event of Array.from(
          yield* Stream.runCollect(engine.readBoardEvents()),
        ) as BoardEvent[]) {
          replayed = yield* projectBoardEvent(replayed, event);
        }
        assert.deepStrictEqual(replayed.board?.stepStates, rehydrated.board?.stepStates);
        assert.deepStrictEqual(replayed.board?.cards, rehydrated.board?.cards);
      }),
  );

  it.effect("the wait log keeps one row per wait and reads back as measures", () =>
    Effect.gen(function* () {
      const queries = yield* BoardQueries;
      const item = { itemKey: "card:x:stalled:building", cardId: "x", type: "stalled" };
      const opened = yield* queries.boardInboxLogSync({ items: [item], now: NOW });
      expect(opened.opened).toHaveLength(1);
      // Listed again (a snooze, the silence cycles of one stall): the same row stays open.
      const again = yield* queries.boardInboxLogSync({ items: [item], now: NOW });
      expect(again).toEqual({ opened: [], closedIds: [], closedBy: new Map() });
      const closed = yield* queries.boardInboxLogSync({ items: [], now: LATER });
      expect(closed.closedIds).toHaveLength(1);
      const measures = yield* queries.boardInboxMeasures(Date.parse(LATER));
      expect(measures).toMatchObject({ count: 1, medianWaitMs: 3_600_000, totalWaitMs: 3_600_000 });
      // Outside the window, nothing counts.
      const later = yield* queries.boardInboxMeasures(Date.parse(LATER) + 8 * 86_400_000);
      expect(later.count).toBe(0);

      // A wait a person set aside closes as such and is no answered wait.
      const parked = { itemKey: "card:y:question:building", cardId: "y", type: "question" };
      yield* queries.boardInboxLogSync({ items: [parked], now: NOW });
      const setAside = yield* queries.boardInboxLogSync({
        items: [],
        now: LATER,
        setAside: new Map([["y", "parked"]]),
      });
      expect([...setAside.closedBy.values()]).toEqual(["parked"]);
      expect((yield* queries.boardInboxMeasures(Date.parse(LATER))).count).toBe(1);

      // A sync past the window drops the closed rows, so the log stays bounded.
      const pastWindow = DateTime.formatIso(
        DateTime.makeUnsafe(Date.parse(LATER) + 8 * 86_400_000),
      );
      yield* queries.boardInboxLogSync({ items: [], now: pastWindow });
      expect((yield* queries.boardInboxMeasures(Date.parse(LATER))).count).toBe(0);
    }),
  );
});
