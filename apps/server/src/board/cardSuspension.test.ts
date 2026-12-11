/**
 * T3o: card suspension and Eliminate in the decider (T3O-159). One suspension lifecycle: it is
 * recorded once, held through the undo window, and ended by its own command, a stage change, an
 * archive or a person's turn, never by the board's own resumes. B's parks (T3O-160) share it.
 */
import {
  BOARD_SEED_STAGES,
  BoardCardId,
  BoardStageId,
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  boardCardStepState,
  type BoardCard,
  type BoardCardStepState,
  type BoardEvent,
  type BoardState,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { boardDecidedEvents, type BoardCommand } from "./decider.ts";
import { decideBoardCommandOnModel } from "./decisionContext.testkit.ts";
import { projectBoardEvent, type BoardReadModel } from "./projector.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const IN_WINDOW = "2026-01-01T00:00:05.000Z";
const AFTER_WINDOW = "2026-01-01T00:00:09.000Z";
const projectId = ProjectId.make("project-1");

function makeCard(
  overrides: Omit<Partial<BoardCard>, "id" | "stage"> & {
    readonly id: string;
    readonly stage?: string;
  },
): BoardCard {
  const { id, stage, ...rest } = overrides;
  return {
    key: "T3-1",
    cardNumber: 1,
    projectId,
    labels: [],
    orderKey: "m",
    title: "Card",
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
    worktree: {
      branch: "board/t3-1",
      baseRefName: "main",
      path: "/wt/t3-1",
      status: "ready",
      attempts: 1,
      lastError: null,
      reclaimBlockedReason: null,
    },
    pullRequest: null,
    pullRequestHistory: [],
    pullRequestFloor: null,
    blocked: false,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...rest,
    stage: BoardStageId.make(stage ?? "building"),
    id: BoardCardId.make(id),
  };
}

const step = (
  status: BoardCardStepState["status"],
  overrides: Partial<BoardCardStepState> = {},
): BoardCardStepState => ({
  cardId: BoardCardId.make("card-1"),
  stepId: "building",
  stepLabel: "Build",
  stageLabel: "Building",
  attempt: 1,
  stallCount: 0,
  stageEntryRecoveries: 0,
  humanTurnAt: null,
  awaitingReason: "question",
  stalledReason: "gave-up",
  retryAt: null,
  lastNudgeAt: null,
  prompt: "do it",
  providerInstanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
  mode: "build",
  runtimeMode: "auto",
  humanInLoop: false,
  maxAttempts: 3,
  timeoutMs: 1000,
  baseTipAtRoundStart: null,
  lastError: null,
  threadId: ThreadId.make("thread-1"),
  status,
  slotHeld: status === "running",
  forceStart: false,
  queuedBy: null,
  queuedDetail: null,
  startedAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const board = (input: {
  readonly cards?: ReadonlyArray<BoardCard>;
  readonly step?: BoardCardStepState;
}): BoardReadModel => ({
  board: {
    cards: input.cards ?? [makeCard({ id: "card-1" })],
    stages: BOARD_SEED_STAGES,
    stepStates: input.step === undefined ? [] : [input.step],
    nextCardNumberByProject: {},
  } satisfies BoardState,
});

let sequence = 0;
/** Decides `command` and folds its events, as the engine would. */
const run = (model: BoardReadModel, command: BoardCommand) =>
  Effect.gen(function* () {
    const decided = boardDecidedEvents(
      yield* decideBoardCommandOnModel({
        command,
        readModel: { ...model, projects: [], threads: [] },
      }),
    );
    let next = model;
    for (const event of decided) {
      sequence += 1;
      next = yield* projectBoardEvent(next, { ...event, sequence } as BoardEvent);
    }
    return { model: next, events: decided };
  });

const refused = (model: BoardReadModel, command: BoardCommand) =>
  Effect.flip(run(model, command)).pipe(Effect.map((error) => String(error)));

const command = <T extends BoardCommand["type"]>(
  type: T,
  fields: Omit<Extract<BoardCommand, { type: T }>, "type" | "commandId" | "createdAt"> & {
    readonly createdAt?: string;
  },
): BoardCommand =>
  ({
    type,
    commandId: CommandId.make(`cmd-${type}-${String((sequence += 1))}`),
    createdAt: NOW,
    ...fields,
  }) as unknown as BoardCommand;

const cardId = BoardCardId.make("card-1");
const eliminate = (createdAt = NOW) =>
  command("board.card.eliminate", { cardId, confirmCardKey: "T3-1", createdAt });
const uneliminate = (createdAt = IN_WINDOW) =>
  command("board.card.uneliminate", { cardId, createdAt });
const park = (
  list: "later" | "someday",
  fields: { until?: string; parkedAt?: string; createdAt?: string } = {},
) => command("board.card.park", { cardId, list, ...fields });
const promote = (createdAt = IN_WINDOW) => command("board.card.promote", { cardId, createdAt });
/** Each kind of suspension, started on a card: the lifecycle tests run once per kind. */
const SUSPENSIONS = [
  ["eliminating", () => eliminate()],
  ["later", () => park("later")],
  ["someday", () => park("someday")],
] as const;
const commit = (createdAt = AFTER_WINDOW) =>
  command("board.card.archive", { cardId, eliminate: true, createdAt });

const cardOf = (model: BoardReadModel) =>
  model.board?.cards.find((candidate) => candidate.id === cardId) as BoardCard;
const stepOf = (model: BoardReadModel) => boardCardStepState(model.board!, cardId);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("card suspension", (it) => {
  describe("eliminate", () => {
    it.effect("suspends the card for at least eight seconds, recording the start", () =>
      Effect.gen(function* () {
        const { model, events } = yield* run(board({ step: step("running") }), eliminate());
        expect(cardOf(model).suspension).toEqual({
          kind: "eliminating",
          at: NOW,
          commitAt: "2026-01-01T00:00:08.000Z",
          resumeStep: true,
        });
        const [updated] = events;
        assert.strictEqual(updated?.type, "board.card-updated");
        if (updated?.type === "board.card-updated") {
          expect(updated.payload.suspensionChange).toEqual({
            kind: "eliminating",
            change: "started",
          });
        }
        // The supervisor pauses the step; the decider leaves the row alone.
        assert.strictEqual(stepOf(model)?.status, "running");
      }),
    );

    it.effect("marks a step to resume only when the suspension pauses it", () =>
      Effect.gen(function* () {
        const cases = [
          [step("running"), true],
          [step("stalled", { stalledReason: "waiting-retry" }), true],
          [step("stalled", { stalledReason: "usage-limit" }), true],
          [step("stalled", { stalledReason: "gave-up" }), false],
          // Its question would become a bare "continue" if it were paused.
          [step("awaiting-input"), false],
          // Held by the schedule skip instead, and admissible again after the lift.
          [step("queued", { slotHeld: false }), false],
          [undefined, false],
        ] as const;
        for (const [state, resumeStep] of cases) {
          const { model } = yield* run(board(state ? { step: state } : {}), eliminate());
          assert.strictEqual(cardOf(model).suspension?.resumeStep, resumeStep, state?.status);
        }
      }),
    );

    it.effect("is refused on a wrong key, a group, a split parent and a card already going", () =>
      Effect.gen(function* () {
        expect(
          yield* refused(
            board({}),
            command("board.card.eliminate", { cardId, confirmCardKey: "X" }),
          ),
        ).toContain("does not match");
        const group = makeCard({ id: "card-1", group: { target: "own" } as BoardCard["group"] });
        expect(yield* refused(board({ cards: [group] }), eliminate())).toContain("group");
        const parent = makeCard({ id: "card-1" });
        const child = makeCard({ id: "card-2", key: "T3-2", parentCardId: cardId });
        expect(yield* refused(board({ cards: [parent, child] }), eliminate())).toContain("group");
        const { model } = yield* run(board({}), eliminate());
        expect(yield* refused(model, eliminate(IN_WINDOW))).toContain("already being eliminated");
      }),
    );

    it.effect("refuses gate approvals while eliminating", () =>
      Effect.gen(function* () {
        const planning = makeCard({ id: "card-1", stage: "planning" });
        const { model } = yield* run(board({ cards: [planning] }), eliminate());
        expect(
          yield* refused(model, command("board.plans.approve", { cardId, createdAt: IN_WINDOW })),
        ).toContain("Being eliminated, undo first");
        expect(
          yield* refused(
            model,
            command("board.split.approve-after-review", { cardId, createdAt: IN_WINDOW }),
          ),
        ).toContain("Being eliminated, undo first");
      }),
    );
  });

  describe("uneliminate", () => {
    it.effect("lifts the suspension and requeues the step it paused, on the same thread", () =>
      Effect.gen(function* () {
        const started = yield* run(board({ step: step("running") }), eliminate());
        // What the supervisor does when it sees the start.
        const paused = yield* run(
          started.model,
          command("board.card.pause-step", { cardId, stepId: "building" }),
        );
        assert.strictEqual(stepOf(paused.model)?.status, "paused");
        const { model, events } = yield* run(paused.model, uneliminate());
        expect(events.map((event) => event.type)).toEqual([
          "board.card-updated",
          "board.card-step-recovered",
        ]);
        assert.isUndefined(cardOf(model).suspension);
        const requeued = stepOf(model);
        assert.strictEqual(requeued?.status, "queued");
        assert.strictEqual(requeued?.threadId, "thread-1");
        assert.isFalse(requeued?.slotHeld);
      }),
    );

    it.effect("leaves a step it never paused as it was", () =>
      Effect.gen(function* () {
        const asked = yield* run(board({ step: step("awaiting-input") }), eliminate());
        const undone = yield* run(asked.model, uneliminate());
        expect(undone.events.map((event) => event.type)).toEqual(["board.card-updated"]);
        assert.strictEqual(stepOf(undone.model)?.status, "awaiting-input");
      }),
    );

    it.effect("is refused once committed, and when nothing is being eliminated", () =>
      Effect.gen(function* () {
        expect(yield* refused(board({}), uneliminate())).toContain("not being eliminated");
        const started = yield* run(board({}), eliminate());
        const committed = yield* run(started.model, commit());
        expect(yield* refused(committed.model, uneliminate("2026-01-01T00:00:10.000Z"))).toContain(
          "Too late to undo: restore it from the archive",
        );
      }),
    );
  });

  describe("commit", () => {
    it.effect("archives with the eliminate flag and marks the worktree for removal", () =>
      Effect.gen(function* () {
        const started = yield* run(board({}), eliminate());
        const { model, events } = yield* run(started.model, commit());
        const archived = events.find((event) => event.type === "board.card-archived");
        assert.isDefined(archived);
        if (archived?.type === "board.card-archived") {
          assert.strictEqual(archived.payload.eliminate, true);
        }
        const card = cardOf(model);
        assert.strictEqual(card.archivedAt, AFTER_WINDOW);
        assert.isUndefined(card.suspension);
        assert.strictEqual(card.worktree?.removal, "eliminate");
        // The branch stays: nothing marks it for discard.
        assert.isUndefined(card.worktree?.discardPending);
      }),
    );

    it.effect("is refused inside the window and after an Undo", () =>
      Effect.gen(function* () {
        const started = yield* run(board({}), eliminate());
        expect(yield* refused(started.model, commit(IN_WINDOW))).toContain(
          "not due to be eliminated",
        );
        const undone = yield* run(started.model, uneliminate());
        expect(yield* refused(undone.model, commit())).toContain("not due to be eliminated");
        // An ordinary archive is never mistaken for one.
        expect(yield* refused(board({}), commit())).toContain("not due to be eliminated");
      }),
    );

    it.effect("commits after a restart, from the persisted suspension alone", () =>
      Effect.gen(function* () {
        const started = yield* run(board({}), eliminate());
        // A fresh read model built from the card row, as rehydration builds it.
        const rehydrated = board({ cards: [cardOf(started.model)] });
        const { model } = yield* run(rehydrated, commit("2026-01-01T00:05:00.000Z"));
        assert.strictEqual(cardOf(model).worktree?.removal, "eliminate");
      }),
    );

    it.effect("keeps snoozes through the window and drops them at the commit", () =>
      Effect.gen(function* () {
        const key = "card:card-1:stalled:building";
        const snoozed = yield* run(
          board({ step: step("stalled") }),
          command("board.inbox.snooze", { itemKey: key, until: "2026-01-02T00:00:00.000Z" }),
        );
        const started = yield* run(snoozed.model, eliminate());
        expect(started.model.board?.inbox?.snoozes.map((entry) => entry.itemKey)).toEqual([key]);
        const undone = yield* run(started.model, uneliminate());
        expect(undone.model.board?.inbox?.snoozes).toHaveLength(1);
        const again = yield* run(undone.model, eliminate("2026-01-01T00:00:06.000Z"));
        const committed = yield* run(again.model, commit("2026-01-01T00:00:15.000Z"));
        assert.isUndefined(committed.model.board?.inbox);
      }),
    );

    it.effect("unarchive drops the removal marker, so the setting decides again", () =>
      Effect.gen(function* () {
        const started = yield* run(board({}), eliminate());
        const committed = yield* run(started.model, commit());
        const { model } = yield* run(
          committed.model,
          command("board.card.unarchive", { cardId, createdAt: "2026-01-01T00:01:00.000Z" }),
        );
        const card = cardOf(model);
        assert.isNull(card.archivedAt);
        assert.isUndefined(card.worktree?.removal);
        assert.isUndefined(card.suspension);
      }),
    );
  });

  describe.each(SUSPENSIONS)("ending a suspension (%s)", (_kind, suspend) => {
    it.effect("a person's turn or answer lifts it with the resume; the board's own does not", () =>
      Effect.gen(function* () {
        const asked = yield* run(board({ step: step("awaiting-input") }), suspend());
        // Board-answered input, a limit resume, a policy delivery: none of them lift it.
        expect(
          yield* refused(
            asked.model,
            command("board.card.resume-step", { cardId, stepId: "building", createdAt: IN_WINDOW }),
          ),
        ).toContain("suspended");
        const { model, events } = yield* run(
          asked.model,
          command("board.card.resume-step", {
            cardId,
            stepId: "building",
            byHuman: true,
            createdAt: IN_WINDOW,
          }),
        );
        expect(events.map((event) => event.type)).toEqual([
          "board.card-updated",
          "board.card-step-recovered",
        ]);
        const [updated] = events;
        if (updated?.type === "board.card-updated") {
          expect(updated.payload.suspensionChange?.change).toBe("human-turn");
        }
        assert.isUndefined(cardOf(model).suspension);
        assert.strictEqual(stepOf(model)?.status, "running");
      }),
    );

    it.effect("a person's turn into the paused step lifts it too", () =>
      Effect.gen(function* () {
        const started = yield* run(board({ step: step("running") }), suspend());
        const paused = yield* run(
          started.model,
          command("board.card.pause-step", { cardId, stepId: "building" }),
        );
        const { model } = yield* run(
          paused.model,
          command("board.card.resume-step", {
            cardId,
            stepId: "building",
            byHuman: true,
            createdAt: IN_WINDOW,
          }),
        );
        assert.isUndefined(cardOf(model).suspension);
        assert.strictEqual(stepOf(model)?.status, "running");
      }),
    );

    it.effect("every stage-changing path clears it", () =>
      Effect.gen(function* () {
        const paths: ReadonlyArray<readonly [string, BoardCommand]> = [
          ["move", command("board.card.move", { cardId, toStage: BoardStageId.make("review") })],
          [
            "pipeline-move",
            command("board.card.pipeline-move", { cardId, toStage: BoardStageId.make("review") }),
          ],
          ["cancel-work", command("board.card.cancel-work", { cardId, confirmCardKey: "T3-1" })],
        ];
        for (const [label, path] of paths) {
          const started = yield* run(board({}), suspend());
          const { model, events } = yield* run(started.model, {
            ...path,
            createdAt: IN_WINDOW,
          } as BoardCommand);
          assert.isUndefined(cardOf(model).suspension, label);
          const marked = events.find(
            (event) =>
              (event.type === "board.card-moved" || event.type === "board.card-updated") &&
              event.payload.suspensionChange !== undefined,
          );
          assert.isDefined(marked, `${label} records the clearing`);
        }
      }),
    );

    it.effect("an ordinary archive clears it", () =>
      Effect.gen(function* () {
        const started = yield* run(board({}), suspend());
        const { model } = yield* run(
          started.model,
          command("board.card.archive", { cardId, createdAt: IN_WINDOW }),
        );
        assert.isUndefined(cardOf(model).suspension);
        assert.isUndefined(cardOf(model).worktree?.removal);
      }),
    );
  });

  describe("park (T3O-160)", () => {
    const LATER_ON = "2026-01-08T00:00:00.000Z";
    const snooze = (id: string) => ({
      itemKey: `card:${id}:question:building`,
      cardId: BoardCardId.make(id),
      stageId: BoardStageId.make("building"),
      until: LATER_ON,
      count: 1,
    });

    it.effect("parks where the card stands, clearing its scheduled start and its snoozes", () =>
      Effect.gen(function* () {
        const start = board({
          cards: [
            makeCard({ id: "card-1", scheduledStartAt: LATER_ON }),
            makeCard({ id: "card-2" }),
          ],
          step: step("running"),
        });
        const withSnoozes: BoardReadModel = {
          board: {
            ...start.board!,
            inbox: { snoozes: [snooze("card-1"), snooze("card-2")], acknowledged: [] },
          },
        };
        const { model, events } = yield* run(withSnoozes, park("someday", { until: LATER_ON }));
        expect(cardOf(model).suspension).toEqual({
          kind: "someday",
          at: NOW,
          until: LATER_ON,
          resumeStep: true,
        });
        assert.strictEqual(cardOf(model).stage, "building");
        assert.strictEqual(cardOf(model).scheduledStartAt, null);
        expect(model.board?.inbox?.snoozes.map((entry) => entry.cardId)).toEqual(["card-2"]);
        expect(events.map((event) => event.type)).toEqual([
          "board.card-updated",
          "board.inbox-changed",
        ]);
        const [updated] = events;
        if (updated?.type === "board.card-updated") {
          expect(updated.payload.suspensionChange).toEqual({ kind: "someday", change: "started" });
        }
      }),
    );

    it.effect("eliminating a parked card, then undoing it, parks it again", () =>
      Effect.gen(function* () {
        const parked = yield* run(
          board({ step: step("running") }),
          park("someday", { until: LATER_ON }),
        );
        const eliminated = yield* run(parked.model, eliminate());
        expect(cardOf(eliminated.model).suspension).toMatchObject({
          kind: "eliminating",
          resumeStep: true,
          parked: { list: "someday", at: NOW, until: LATER_ON },
        });
        const { model, events } = yield* run(eliminated.model, uneliminate());
        expect(cardOf(model).suspension).toEqual({
          kind: "someday",
          at: NOW,
          until: LATER_ON,
          resumeStep: true,
        });
        expect(events.map((event) => event.type)).toEqual(["board.card-updated"]);
      }),
    );

    it.effect("a park replaces a park, keeping the first one's resume", () =>
      Effect.gen(function* () {
        const first = yield* run(board({ step: step("running") }), park("later"));
        const paused = yield* run(
          first.model,
          command("board.card.pause-step", { cardId, stepId: "building" }),
        );
        const { model, events } = yield* run(
          paused.model,
          park("someday", { createdAt: IN_WINDOW }),
        );
        expect(cardOf(model).suspension).toEqual({
          kind: "someday",
          at: IN_WINDOW,
          until: null,
          resumeStep: true,
        });
        const [updated] = events;
        if (updated?.type === "board.card-updated") {
          expect(updated.payload.suspensionChange?.change).toBe("changed");
        }
      }),
    );

    it.effect(
      "is refused while eliminating, on a parent with live children, and for a past date",
      () =>
        Effect.gen(function* () {
          const going = yield* run(board({}), eliminate());
          expect(yield* refused(going.model, park("later"))).toContain("eliminated");
          const parent = board({
            cards: [
              makeCard({ id: "card-1" }),
              makeCard({ id: "card-child", parentCardId: cardId }),
            ],
          });
          expect(yield* refused(parent, park("later"))).toContain("park the children instead");
          expect(yield* refused(board({}), park("later", { until: NOW }))).toContain("future");
        }),
    );

    it.effect("is refused on a done card, and a parked card takes no scheduled start", () =>
      Effect.gen(function* () {
        const done = board({ cards: [makeCard({ id: "card-1", stage: "done" })] });
        expect(yield* refused(done, park("later"))).toContain("is done");
        const parked = yield* run(board({}), park("later"));
        expect(
          yield* refused(
            parked.model,
            command("board.card.update", { cardId, scheduledStartAt: LATER_ON }),
          ),
        ).toContain("is parked");
        const cleared = yield* run(
          parked.model,
          command("board.card.update", { cardId, scheduledStartAt: null }),
        );
        assert.strictEqual(cardOf(cleared.model).scheduledStartAt, null);
      }),
    );

    it.effect("an Undo re-park keeps the park's original time, never a future one", () =>
      Effect.gen(function* () {
        const earlier = "2025-12-01T00:00:00.000Z";
        const { model } = yield* run(board({}), park("later", { parkedAt: earlier }));
        expect(cardOf(model).suspension).toMatchObject({ kind: "later", at: earlier });
        expect(yield* refused(board({}), park("later", { parkedAt: LATER_ON }))).toContain(
          "in the future",
        );
      }),
    );

    it.effect("promote requeues the step the park paused, on the same thread", () =>
      Effect.gen(function* () {
        const parked = yield* run(board({ step: step("running") }), park("later"));
        const paused = yield* run(
          parked.model,
          command("board.card.pause-step", { cardId, stepId: "building" }),
        );
        const { model, events } = yield* run(paused.model, promote());
        assert.isUndefined(cardOf(model).suspension);
        assert.strictEqual(stepOf(model)?.status, "queued");
        assert.strictEqual(stepOf(model)?.threadId, "thread-1");
        const [updated] = events;
        if (updated?.type === "board.card-updated") {
          expect(updated.payload.suspensionChange).toEqual({
            kind: "later",
            change: "promoted",
            since: NOW,
          });
        }
      }),
    );

    it.effect("promote leaves a queued or awaiting-input step as it was", () =>
      Effect.gen(function* () {
        for (const state of [step("queued", { slotHeld: false }), step("awaiting-input")]) {
          const parked = yield* run(board({ step: state }), park("someday"));
          const { model, events } = yield* run(parked.model, promote());
          assert.isUndefined(cardOf(model).suspension);
          // Queued: the schedule skip no longer holds it, so it is simply admitted.
          assert.strictEqual(stepOf(model)?.status, state.status);
          expect(events.map((event) => event.type)).toEqual(["board.card-updated"]);
        }
      }),
    );

    it.effect(
      "a step paused by a scheduled start is requeued by promote, as the schedule would",
      () =>
        Effect.gen(function* () {
          const scheduled = board({
            cards: [makeCard({ id: "card-1", scheduledStartAt: LATER_ON })],
            step: step("paused", { slotHeld: false }),
          });
          const parked = yield* run(scheduled, park("later"));
          expect(cardOf(parked.model)).toMatchObject({
            scheduledStartAt: null,
            suspension: { kind: "later", resumeStep: true },
          });
          const { model } = yield* run(parked.model, promote());
          assert.strictEqual(stepOf(model)?.status, "queued");
          assert.strictEqual(stepOf(model)?.threadId, "thread-1");
        }),
    );

    it.effect("a suspended card's step is never admitted, so it waits queued for the lift", () =>
      Effect.gen(function* () {
        const parked = yield* run(
          board({ step: step("queued", { slotHeld: false, threadId: null }) }),
          park("later"),
        );
        const admit = command("board.card.admit-step", {
          cardId,
          stepId: "building",
          admitted: true,
          threadId: ThreadId.make("thread-2"),
        });
        expect(yield* refused(parked.model, admit)).toContain("suspended");
        const promoted = yield* run(parked.model, promote());
        const { model } = yield* run(promoted.model, admit);
        assert.strictEqual(stepOf(model)?.status, "running");
      }),
    );

    it.effect("promote is refused on a card that is not parked", () =>
      Effect.gen(function* () {
        expect(yield* refused(board({}), promote())).toContain("not parked");
        const going = yield* run(board({}), eliminate());
        expect(yield* refused(going.model, promote())).toContain("not parked");
      }),
    );

    it.effect("set-park moves between lists and changes or clears the date", () =>
      Effect.gen(function* () {
        const parked = yield* run(board({}), park("later"));
        const moved = yield* run(
          parked.model,
          command("board.card.set-park", { cardId, list: "someday", until: LATER_ON }),
        );
        expect(cardOf(moved.model).suspension).toMatchObject({
          kind: "someday",
          at: NOW,
          until: LATER_ON,
        });
        const cleared = yield* run(
          moved.model,
          command("board.card.set-park", { cardId, until: null }),
        );
        expect(cardOf(cleared.model).suspension).toMatchObject({ kind: "someday", until: null });
        expect(
          yield* refused(board({}), command("board.card.set-park", { cardId, list: "later" })),
        ).toContain("not parked");
      }),
    );

    it.effect("once its date passes, the card returns to Later without resuming", () =>
      Effect.gen(function* () {
        const parked = yield* run(
          board({ step: step("running") }),
          park("someday", { until: LATER_ON }),
        );
        const paused = yield* run(
          parked.model,
          command("board.card.pause-step", { cardId, stepId: "building" }),
        );
        const returned = (createdAt: string) =>
          command("board.card.set-park", { cardId, returned: true, createdAt });
        expect(yield* refused(paused.model, returned(IN_WINDOW))).toContain("not due back");
        const { model, events } = yield* run(paused.model, returned(LATER_ON));
        // Its park time restarts at the return, so Later's review clock does not count the wait.
        expect(cardOf(model).suspension).toEqual({
          kind: "later",
          at: LATER_ON,
          until: null,
          resumeStep: true,
        });
        assert.strictEqual(stepOf(model)?.status, "paused");
        const [updated] = events;
        if (updated?.type === "board.card-updated") {
          expect(updated.payload.suspensionChange?.change).toBe("returned");
        }
      }),
    );
  });
});
