/**
 * A dispatched `board.card.create` flows through decider, event store, projector, persisted
 * projection and snapshot queries, and replaying the persisted events from empty reproduces
 * exactly the state the engine rehydrates from the projection tables.
 */
import {
  BOARD_SEED_LABEL_IDS,
  BOARD_SEED_LABELS,
  BOARD_SEED_STAGES,
  BoardStageId,
  BoardCardId,
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type BoardEvent,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { projectBoardEvent, type BoardReadModel } from "./projector.ts";
import {
  boardStackEngine,
  boardStackSnapshotQuery,
  makeBoardStackTestLayer,
} from "./boardStack.testkit.ts";

const makeBoardSkeletonTestLayer = makeBoardStackTestLayer;

const createdAt = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project-board");
const cardId = BoardCardId.make("card-1");

const createProjectCommand = {
  type: "project.create",
  commandId: CommandId.make("cmd-project-create"),
  projectId,
  title: "Board Project",
  workspaceRoot: "/tmp/project-board",
  defaultModelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5-codex",
  },
  createdAt,
} as const;

const createCardCommand = {
  type: "board.card.create",
  commandId: CommandId.make("cmd-card-create"),
  cardId,
  projectId,
  title: "First card",
  orderKey: "m",
  createdAt,
} as const;

const expectedCard = {
  id: cardId,
  key: "CARD-1",
  cardNumber: 1,
  projectId,
  labels: [],
  stage: BoardStageId.make("backlog"),
  orderKey: "m",
  title: "First card",
  briefRef: null,
  dependsOn: [],
  parentCardId: null,
  sourcePlanId: null,
  group: null,
  threadLinks: [],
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
  // T3o: a card enters its first stage when it is created (T3O-115).
  stageEnteredAt: createdAt,
  createdAt,
  updatedAt: createdAt,
} as const;

// The shell carries the bounded BoardCardShell, never the full
// aggregate above. Spelled out literally — building it through
// makeBoardCardShell would make the assertion tautological.
const expectedCardShell = {
  cardId,
  key: "CARD-1",
  projectId,
  labelIds: [],
  stage: BoardStageId.make("backlog"),
  orderKey: "m",
  title: "First card",
  blocked: false,
  dependencyCount: 0,
  hasBrief: false,
  // Null on every live shell — archived cards leave the snapshot.
  archivedAt: null,
  hasPr: false,
  attachmentCount: 0,
  queued: false,
  stalled: false,
  stepRunning: false,
  held: false,
  stepAwaiting: null,
  stepConflictFix: false,
  threadState: "none",
  awaitingInput: false,
  activeThreadId: null,
  // The SNAPSHOT producer holds the brief bodies and the plan slice, so it
  // asserts their real values — false and zero for a bare card — unlike the
  // card-carrying deltas, which omit the keys (absent-means-preserve).
  briefHasImage: false,
  planCount: 0,
  // T3o: the inbox's wait anchor rides both producers (T3O-158).
  stageEnteredAt: "2026-01-01T00:00:00.000Z",
  // planTotal / planDone stay absent: derived client-side from the children
  // the shell already carries, never produced by the server.
} as const;

it.layer(makeBoardSkeletonTestLayer("t3o-board-skeleton-test-"))("board walking skeleton", (it) => {
  it.effect(
    "projects a dispatched board.card.create everywhere and replays it identically from an empty read model",
    () =>
      Effect.gen(function* () {
        const engine = yield* boardStackEngine;
        const snapshotQuery = yield* boardStackSnapshotQuery;

        yield* engine.dispatch(createProjectCommand);
        yield* engine.dispatch(createCardCommand);

        // Engine-facing read model, rehydrated from the projection tables
        // the same way a server restart bootstraps (getCommandReadModel).
        const rehydrated = yield* snapshotQuery.getCommandReadModel();
        assert.deepStrictEqual(rehydrated.board, {
          cards: [expectedCard],
          // The migration seeds the catalogue on every board; a card created
          // without labels carries none, but the seeds are present.
          labels: BOARD_SEED_LABELS,
          // The eight compiled stages are seeded too, and a from-empty
          // replay reproduces the same list.
          stages: BOARD_SEED_STAGES,
          nextCardNumberByProject: { [projectId]: 2 },
        });

        // Shell snapshot carries the bounded card shell to every connecting
        // client — never the full aggregate.
        const shell = yield* snapshotQuery.getBoardSnapshot();
        assert.deepStrictEqual(shell.cards, [expectedCardShell]);

        // Replaying the board's own log from a truly empty read model must land
        // on the same board state. The project's event is in upstream's log; the
        // board log holds board events and nothing else.
        const events: BoardEvent[] = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
        assert.deepStrictEqual(
          events.map((event) => event.type),
          ["board.card-created"],
        );
        const cardEvent = events[0]!;
        assert.strictEqual(cardEvent.aggregateKind, "card");
        assert.strictEqual(cardEvent.aggregateId, cardId);

        let replayed = {} as BoardReadModel;
        for (const event of events) {
          replayed = yield* projectBoardEvent(replayed, event);
        }
        assert.deepStrictEqual(replayed.board, rehydrated.board);
        // And upstream's log carries no board event at all.
        const upstreamTypes = Array.from(yield* Stream.runCollect(engine.readEvents(0))).map(
          (stored) => stored.event.type as string,
        );
        assert.isFalse(upstreamTypes.some((type) => type.startsWith("board.")));
      }),
  );

  // `step_label` is nullable and pre-migration-020 rows keep a non-null one, so both shapes
  // must round-trip identically or table rehydration diverges from a from-empty replay.
  it.effect("rehydration equals replay for both stepped and unstepped run rows", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;

      const frozen = {
        prompt: "Do the work.",
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
        mode: "plan",
        runtimeMode: "auto",
        humanInLoop: false,
        maxAttempts: 3,
        timeoutMs: 60_000,
        baseTipAtRoundStart: null,
        lastError: null,
        createdAt,
      } as const;

      for (const [suffix, title] of [
        ["unstepped", "Unstepped card"],
        ["stepped", "Stepped card"],
        ["legacy", "Legacy card"],
      ] as const) {
        yield* engine.dispatch({
          type: "board.card.create",
          commandId: CommandId.make(`cmd-card-${suffix}`),
          cardId: BoardCardId.make(`card-${suffix}`),
          projectId,
          title,
          orderKey: `order-${suffix}`,
          createdAt,
        });
      }

      // A stage with no steps.
      yield* engine.dispatch({
        type: "board.card.select-step",
        commandId: CommandId.make("cmd-select-unstepped"),
        cardId: BoardCardId.make("card-unstepped"),
        stepId: "planning",
        stepLabel: null,
        stageLabel: "Planning",
        ...frozen,
      });
      // The review loop, which genuinely has steps, and a recorded
      // round-start base tip (the tip must
      // survive replay/rehydration identically, which the deep-equality below
      // pins for both the null and the recorded shape).
      yield* engine.dispatch({
        type: "board.card.select-step",
        commandId: CommandId.make("cmd-select-stepped"),
        cardId: BoardCardId.make("card-stepped"),
        stepId: "review@1",
        stepLabel: "Review · round 1",
        stageLabel: "Code review",
        ...frozen,
        baseTipAtRoundStart: "tip-abc123",
      });
      // The shape migration 020 leaves behind: a label, but no frozen stage
      // label, because the row predates the freeze.
      yield* engine.dispatch({
        type: "board.card.select-step",
        commandId: CommandId.make("cmd-select-legacy"),
        cardId: BoardCardId.make("card-legacy"),
        stepId: "building",
        stepLabel: "Building",
        stageLabel: null,
        ...frozen,
      });

      const rehydrated = yield* snapshotQuery.getCommandReadModel();
      const labels = (rehydrated.board?.stepStates ?? []).map((state) => ({
        stepId: state.stepId,
        stepLabel: state.stepLabel,
        stageLabel: state.stageLabel,
      }));
      assert.includeDeepMembers(labels, [
        { stepId: "planning", stepLabel: null, stageLabel: "Planning" },
        { stepId: "review@1", stepLabel: "Review · round 1", stageLabel: "Code review" },
        { stepId: "building", stepLabel: "Building", stageLabel: null },
      ]);
      // The recorded round-start tip rehydrates from its column;
      // the rows that recorded none stay null.
      const tips = new Map(
        (rehydrated.board?.stepStates ?? []).map((state) => [
          state.stepId,
          state.baseTipAtRoundStart,
        ]),
      );
      assert.strictEqual(tips.get("review@1"), "tip-abc123");
      assert.strictEqual(tips.get("planning"), null);

      const events: BoardEvent[] = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
      let replayed = {} as BoardReadModel;
      for (const event of events) {
        replayed = yield* projectBoardEvent(replayed, event);
      }
      assert.deepStrictEqual(replayed.board?.stepStates, rehydrated.board?.stepStates);
    }),
  );

  // The force-start override is a column, not memory: a server bounced before the next
  // scheduling pass must still admit the card.
  it.effect("a force-started step rehydrates carrying its override", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-card-forced"),
        cardId: BoardCardId.make("card-forced"),
        projectId,
        title: "Forced card",
        orderKey: "y",
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.select-step",
        commandId: CommandId.make("cmd-select-forced"),
        cardId: BoardCardId.make("card-forced"),
        stepId: "building",
        stepLabel: "Building",
        stageLabel: "Building",
        prompt: "Do the work.",
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
        mode: "build",
        runtimeMode: "auto",
        humanInLoop: false,
        maxAttempts: 3,
        timeoutMs: 60_000,
        baseTipAtRoundStart: null,
        createdAt,
      });
      // No slot was free, so the step is queued — the only state a force start
      // applies to.
      yield* engine.dispatch({
        type: "board.card.admit-step",
        commandId: CommandId.make("cmd-admit-forced"),
        cardId: BoardCardId.make("card-forced"),
        stepId: "building",
        admitted: false,
        threadId: null,
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.force-start-step",
        commandId: CommandId.make("cmd-force-forced"),
        cardId: BoardCardId.make("card-forced"),
        createdAt,
      });

      const rehydrated = yield* snapshotQuery.getCommandReadModel();
      const state = (rehydrated.board?.stepStates ?? []).find(
        (candidate) => candidate.cardId === "card-forced",
      );
      assert.strictEqual(state?.status, "queued");
      assert.strictEqual(state?.forceStart, true);

      const events: BoardEvent[] = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
      let replayed = {} as BoardReadModel;
      for (const event of events) {
        replayed = yield* projectBoardEvent(replayed, event);
      }
      assert.deepStrictEqual(
        (replayed.board?.stepStates ?? []).find((candidate) => candidate.cardId === "card-forced"),
        state,
      );
    }),
  );

  // The steer signal is a column, not memory: a server killed between a human's message and
  // the turn ending must still owe that turn its free ending.
  it.effect("a steered step rehydrates carrying the instant the human typed", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const typedAt = "2026-01-01T00:05:00.000Z";
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-card-steered"),
        cardId: BoardCardId.make("card-steered"),
        projectId,
        title: "Steered card",
        orderKey: "z",
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.select-step",
        commandId: CommandId.make("cmd-select-steered"),
        cardId: BoardCardId.make("card-steered"),
        stepId: "building",
        stepLabel: "Building",
        stageLabel: "Building",
        prompt: "Do the work.",
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
        mode: "build",
        runtimeMode: "auto",
        humanInLoop: false,
        maxAttempts: 3,
        timeoutMs: 60_000,
        baseTipAtRoundStart: null,
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.admit-step",
        commandId: CommandId.make("cmd-admit-steered"),
        cardId: BoardCardId.make("card-steered"),
        stepId: "building",
        admitted: true,
        threadId: ThreadId.make("thread-steered"),
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.note-human-turn",
        commandId: CommandId.make("cmd-steer"),
        cardId: BoardCardId.make("card-steered"),
        stepId: "building",
        at: typedAt,
        createdAt,
      });

      const rehydrated = yield* snapshotQuery.getCommandReadModel();
      const state = (rehydrated.board?.stepStates ?? []).find(
        (candidate) => candidate.cardId === "card-steered",
      );
      assert.strictEqual(state?.humanTurnAt, typedAt);
      assert.strictEqual(state?.lastNudgeAt, typedAt);
      assert.strictEqual(state?.status, "running");

      const events: BoardEvent[] = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
      let replayed = {} as BoardReadModel;
      for (const event of events) {
        replayed = yield* projectBoardEvent(replayed, event);
      }
      assert.deepStrictEqual(
        (replayed.board?.stepStates ?? []).find((candidate) => candidate.cardId === "card-steered"),
        state,
      );
    }),
  );

  // Labels round-trip through the join table and the shell, and a from-empty
  // replay reproduces them identically. The decider sees the seeded
  // catalogue (the migration seeds it), so a create tagged with the feature
  // seed label validates.
  it.effect("persists card labels through the join and replays them identically", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-card-create-labelled"),
        cardId: BoardCardId.make("card-labelled"),
        projectId,
        title: "Labelled card",
        labels: [BOARD_SEED_LABEL_IDS.feature],
        orderKey: "z",
        createdAt,
      });

      const rehydrated = yield* snapshotQuery.getCommandReadModel();
      const rehydratedCard = rehydrated.board?.cards.find((card) => card.id === "card-labelled");
      assert.deepStrictEqual(rehydratedCard?.labels, [BOARD_SEED_LABEL_IDS.feature]);

      const shell = yield* snapshotQuery.getBoardSnapshot();
      const shellCard = shell.cards?.find((card) => card.cardId === "card-labelled");
      assert.deepStrictEqual(shellCard?.labelIds, [BOARD_SEED_LABEL_IDS.feature]);
      // The catalogue rides the shell once, as a top-level array.
      assert.isTrue((shell.labels?.length ?? 0) >= 3);

      const events: BoardEvent[] = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
      let replayed = {} as BoardReadModel;
      for (const event of events) replayed = yield* projectBoardEvent(replayed, event);
      assert.deepStrictEqual(replayed.board, rehydrated.board);
    }),
  );

  // The auto-merge arm and its hold: two columns migration 043 adds,
  // whose decoding defaults must match the column defaults or a from-empty
  // replay of a log written before this spec diverges from a rehydration.
  it.effect("persists the auto-merge arm and hold, and replays them identically", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-card-create-auto-merge"),
        cardId: BoardCardId.make("card-auto-merge"),
        projectId,
        title: "A card that merges itself",
        orderKey: "y",
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.set-automation",
        commandId: CommandId.make("cmd-card-arm-auto-merge"),
        cardId: BoardCardId.make("card-auto-merge"),
        autoMerge: true,
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.record-auto-merge-hold",
        commandId: CommandId.make("cmd-card-hold-auto-merge"),
        cardId: BoardCardId.make("card-auto-merge"),
        hold: {
          reason: "Required status check 'test' has not passed.",
          classification: "soft",
          detail: "3 of 5 checks green",
          attempt: 2,
          heldSince: createdAt,
          retryAt: "2026-01-01T00:03:00.000Z",
          headSha: "sha-one",
        },
        createdAt,
      });

      const rehydrated = yield* snapshotQuery.getCommandReadModel();
      const rehydratedCard = rehydrated.board?.cards.find((card) => card.id === "card-auto-merge");
      assert.isTrue(rehydratedCard?.autoMergeSetting);
      assert.strictEqual(rehydratedCard?.autoMergeHold?.attempt, 2);

      const events: BoardEvent[] = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
      let replayed = {} as BoardReadModel;
      for (const event of events) replayed = yield* projectBoardEvent(replayed, event);
      assert.deepStrictEqual(replayed.board, rehydrated.board);
    }),
  );

  // Runs against the same store as the test above: project-board and card-1
  // already exist here by design.
  it.effect("rejects a duplicate card id", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const failure = yield* Effect.flip(
        engine.dispatch({
          ...createCardCommand,
          commandId: CommandId.make("cmd-card-create-duplicate"),
        }),
      );
      assert.strictEqual(failure._tag, "BoardCommandInvariantError");
      assert.include(String(failure), "already exists");
    }),
  );

  it.effect("rejects a card for a project that does not exist", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const failure = yield* Effect.flip(
        engine.dispatch({
          type: "board.card.create",
          commandId: CommandId.make("cmd-card-create-orphan"),
          cardId: BoardCardId.make("card-orphan"),
          projectId: ProjectId.make("project-missing"),
          title: "Orphan card",
          orderKey: "m",
          createdAt,
        }),
      );
      assert.strictEqual(failure._tag, "BoardCommandInvariantError");
      assert.include(String(failure), "does not exist");
    }),
  );
});

// Separate layer = a pristine empty database. Two cards created OUT of
// timestamp order (the second dispatched carries an earlier createdAt) would
// expose any divergence between the in-memory projector's ordering and the
// table's `ORDER BY created_at, card_id` — the single-card happy path cannot.
it.layer(makeBoardSkeletonTestLayer("t3o-board-skeleton-order-test-"))(
  "board walking skeleton (out-of-order cards)",
  (it) => {
    it.effect("replay equals rehydration when cards are created out of timestamp order", () =>
      Effect.gen(function* () {
        const engine = yield* boardStackEngine;
        const snapshotQuery = yield* boardStackSnapshotQuery;

        yield* engine.dispatch(createProjectCommand);
        // Dispatched first, but LATER timestamp.
        yield* engine.dispatch({
          type: "board.card.create",
          commandId: CommandId.make("cmd-card-late"),
          cardId: BoardCardId.make("card-late"),
          projectId,
          title: "Later card",
          orderKey: "m",
          createdAt: "2026-01-02T00:00:00.000Z",
        });
        // Dispatched second, but EARLIER timestamp — so dispatch order and
        // canonical (createdAt) order disagree.
        yield* engine.dispatch({
          type: "board.card.create",
          commandId: CommandId.make("cmd-card-early"),
          cardId: BoardCardId.make("card-early"),
          projectId,
          title: "Earlier card",
          orderKey: "t",
          createdAt: "2026-01-01T00:00:00.000Z",
        });

        const rehydrated = yield* snapshotQuery.getCommandReadModel();
        // Canonical order is by createdAt: the earlier card sorts first even
        // though it was dispatched second.
        assert.deepStrictEqual(
          rehydrated.board?.cards.map((card) => card.id),
          [BoardCardId.make("card-early"), BoardCardId.make("card-late")],
        );

        const events: BoardEvent[] = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
        let replayed = {} as BoardReadModel;
        for (const event of events) {
          replayed = yield* projectBoardEvent(replayed, event);
        }
        // The order-sensitive equality must hold for ≥2 out-of-order cards.
        assert.deepStrictEqual(replayed.board, rehydrated.board);
      }),
    );
  },
);

// Separate layer = a pristine empty database, so the zero-card case is not
// contaminated by the card the shared-layer block above creates.
it.layer(makeBoardSkeletonTestLayer("t3o-board-skeleton-empty-test-"))(
  "board walking skeleton (empty database)",
  (it) => {
    it.effect("an empty board rehydrates to the same read model a from-empty replay produces", () =>
      Effect.gen(function* () {
        const snapshotQuery = yield* boardStackSnapshotQuery;

        // The replay-equality invariant must hold for zero cards too: an
        // empty board is an *absent* field on both sides, never `{cards:[]}`
        // on one and `undefined` on the other.
        const rehydrated = yield* snapshotQuery.getCommandReadModel();
        const replayed = {} as BoardReadModel;
        assert.strictEqual(rehydrated.board, undefined);
        assert.deepStrictEqual(rehydrated.board, replayed.board);

        // And the orchestration shell carries nothing board-shaped at all: the
        // board rides its own subscription.
        const shell = yield* snapshotQuery.getShellSnapshot();
        assert.isFalse("cards" in shell);
        assert.isFalse("boardLabels" in shell);
      }),
    );
  },
);
