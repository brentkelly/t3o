/**
 * T3o: operator inbox C (T3O-161): a step's stall episode (`stallSince`) opens at the first
 * charged stall, survives nudges and resumes, resets after progress and ends on `clear-stall` or
 * a settle; a card's focus is set and cleared, and ends on its own at Done and archive.
 */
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
const LATER = "2026-01-02T00:00:00.000Z";
const EARLIER_EPISODE = "2025-12-31T00:00:00.000Z";
const projectId = ProjectId.make("project-1");

function makeCard(
  overrides: Omit<Partial<BoardCard>, "id" | "stage"> & {
    readonly id: string;
    readonly stage?: string;
  },
): BoardCard {
  const { id, stage, ...rest } = overrides;
  return {
    key: `T3-${id.replace(/\D/g, "") || "1"}`,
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
    worktree: null,
    pullRequest: null,
    pullRequestHistory: [],
    pullRequestFloor: null,
    blocked: false,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...rest,
    stage: BoardStageId.make(stage ?? "planning"),
    id: BoardCardId.make(id),
  };
}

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

const LATEST = "2026-01-03T00:00:00.000Z";

function makeStep(overrides: Partial<BoardCardStepState> = {}): BoardCardStepState {
  return {
    cardId: BoardCardId.make("card-1"),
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
    timeoutMs: 1000,
    threadId: ThreadId.make("thread-1"),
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

const boardWith = (step: BoardCardStepState, card: Partial<BoardCard> = {}): BoardReadModel => ({
  board: {
    cards: [makeCard({ id: "card-1", stage: "building", ...card })],
    stages: BOARD_SEED_STAGES,
    stepStates: [step],
    nextCardNumberByProject: {},
  },
});

let commandNumber = 0;
const nextId = (tag: string) => CommandId.make(`cmd-${tag}-${String((commandNumber += 1))}`);

const stall = (
  createdAt: string,
  input: { readonly progressed?: boolean; readonly chargeBudget?: boolean } = {},
): BoardCommand => ({
  type: "board.card.recover-step",
  commandId: nextId("recover"),
  cardId: BoardCardId.make("card-1"),
  stepId: "building",
  threadId: ThreadId.make("thread-1"),
  escalateToHuman: true,
  progressed: input.progressed ?? false,
  stalledReason: input.chargeBudget === false ? "usage-limit" : "waiting-retry",
  retryAt: LATEST,
  ...(input.chargeBudget === undefined ? {} : { chargeBudget: input.chargeBudget }),
  createdAt,
});

const stepOf = (model: BoardReadModel) => model.board?.stepStates?.[0] as BoardCardStepState;
const cardOf = (model: BoardReadModel) => model.board?.cards[0] as BoardCard;

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("operator inbox C", (it) => {
  describe("stall episode", () => {
    it.effect("opens at the first stall and survives an unprogressed re-stall", () =>
      Effect.gen(function* () {
        const first = yield* run(boardWith(makeStep()), stall(NOW));
        expect(stepOf(first.model).stallSince).toBe(NOW);
        const resumed = yield* run(first.model, {
          type: "board.card.resume-step",
          commandId: nextId("resume"),
          cardId: BoardCardId.make("card-1"),
          stepId: "building",
          createdAt: LATER,
        });
        // An operator nudge clears the board's own pending retry, and keeps the episode.
        expect(stepOf(resumed.model)).toMatchObject({
          status: "running",
          retryAt: null,
          stallSince: NOW,
        });
        const again = yield* run(resumed.model, stall(LATEST));
        expect(stepOf(again.model).stallSince).toBe(NOW);
      }),
    );

    it.effect("starts a new episode at a stall after progress", () =>
      Effect.gen(function* () {
        const first = yield* run(boardWith(makeStep()), stall(NOW));
        const progressed = yield* run(
          {
            board: {
              ...first.model.board!,
              stepStates: [{ ...stepOf(first.model), status: "running" }],
            },
          },
          stall(LATER, { progressed: true }),
        );
        expect(stepOf(progressed.model).stallSince).toBe(LATER);
      }),
    );

    it.effect("is kept through the board's requeue", () =>
      Effect.gen(function* () {
        const first = yield* run(boardWith(makeStep()), stall(NOW));
        const requeued = yield* run(first.model, {
          type: "board.card.requeue-step",
          commandId: nextId("requeue"),
          cardId: BoardCardId.make("card-1"),
          preserveBudget: true,
          createdAt: LATER,
        });
        expect(stepOf(requeued.model)).toMatchObject({ status: "queued", stallSince: NOW });
      }),
    );

    it.effect("is never opened by a usage-limit wait", () =>
      Effect.gen(function* () {
        const parked = yield* run(boardWith(makeStep()), stall(NOW, { chargeBudget: false }));
        expect(stepOf(parked.model).status).toBe("stalled");
        expect(stepOf(parked.model).stallSince).toBeUndefined();
      }),
    );

    it.effect("ends on clear-stall, which rides the card-stalled delta's absence", () =>
      Effect.gen(function* () {
        const model = boardWith(makeStep({ stallSince: NOW }));
        // A tick that saw progress in an earlier episode leaves this one alone.
        const stale = yield* Effect.flip(
          run(model, {
            type: "board.card.clear-stall",
            commandId: nextId("clear"),
            cardId: BoardCardId.make("card-1"),
            stepId: "building",
            stallSince: EARLIER_EPISODE,
            createdAt: LATER,
          }),
        );
        assert.strictEqual(stale._tag, "BoardCommandInvariantError");
        const cleared = yield* run(model, {
          type: "board.card.clear-stall",
          commandId: nextId("clear"),
          cardId: BoardCardId.make("card-1"),
          stepId: "building",
          stallSince: NOW,
          createdAt: LATER,
        });
        expect(cleared.events.map((event) => event.type)).toEqual(["board.card-step-recovered"]);
        expect(stepOf(cleared.model).stallSince).toBeUndefined();
        expect(stepOf(cleared.model).status).toBe("running");
        const refused = yield* Effect.flip(
          run(cleared.model, {
            type: "board.card.clear-stall",
            commandId: nextId("clear"),
            cardId: BoardCardId.make("card-1"),
            stepId: "building",
            stallSince: NOW,
            createdAt: LATEST,
          }),
        );
        assert.strictEqual(refused._tag, "BoardCommandInvariantError");
      }),
    );

    it.effect("ends when the step settles", () =>
      Effect.gen(function* () {
        const settled = yield* run(boardWith(makeStep({ stallSince: NOW })), {
          type: "board.card.settle-step",
          commandId: nextId("settle"),
          cardId: BoardCardId.make("card-1"),
          stepId: "building",
          outcome: "succeeded",
          createdAt: LATER,
        });
        expect(stepOf(settled.model).stallSince).toBeUndefined();
      }),
    );

    it.effect("a restart is a new wait: the abandoned step settles and a fresh row has none", () =>
      Effect.gen(function* () {
        const abandoned = yield* run(boardWith(makeStep({ stallSince: NOW, status: "stalled" })), {
          type: "board.card.settle-step",
          commandId: nextId("settle"),
          cardId: BoardCardId.make("card-1"),
          stepId: "building",
          outcome: "abandoned",
          createdAt: LATER,
        });
        const selected = yield* run(abandoned.model, {
          type: "board.card.select-step",
          commandId: nextId("select"),
          cardId: BoardCardId.make("card-1"),
          stepId: "building",
          stepLabel: null,
          stageLabel: "Building",
          prompt: "do it",
          providerInstanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
          runtimeMode: "auto",
          mode: "build",
          humanInLoop: false,
          maxAttempts: 3,
          timeoutMs: 1000,
          baseTipAtRoundStart: null,
          createdAt: LATEST,
        });
        expect(stepOf(selected.model).status).toBe("pending");
        expect(stepOf(selected.model).stallSince).toBeUndefined();
      }),
    );
  });

  describe("focus", () => {
    const setFocus = (type: "board.card.set-focus" | "board.card.clear-focus"): BoardCommand => ({
      type,
      commandId: nextId("focus"),
      cardId: BoardCardId.make("card-1"),
      createdAt: LATER,
    });

    it.effect("sets and clears, refusing a no-op either way", () =>
      Effect.gen(function* () {
        const set = yield* run(boardWith(makeStep()), setFocus("board.card.set-focus"));
        expect(set.events.map((event) => event.type)).toEqual(["board.card-updated"]);
        expect(cardOf(set.model).focusedAt).toBe(LATER);
        const twice = yield* Effect.flip(run(set.model, setFocus("board.card.set-focus")));
        assert.strictEqual(twice._tag, "BoardCommandInvariantError");
        const cleared = yield* run(set.model, setFocus("board.card.clear-focus"));
        expect(cardOf(cleared.model).focusedAt).toBeUndefined();
        const again = yield* Effect.flip(run(cleared.model, setFocus("board.card.clear-focus")));
        assert.strictEqual(again._tag, "BoardCommandInvariantError");
      }),
    );

    it.effect(
      "is refused while the card is being eliminated, and survives an undone Eliminate",
      () =>
        Effect.gen(function* () {
          const focused = yield* run(boardWith(makeStep()), setFocus("board.card.set-focus"));
          const key = cardOf(focused.model).key;
          const eliminating = yield* run(focused.model, {
            type: "board.card.eliminate",
            commandId: nextId("eliminate"),
            cardId: BoardCardId.make("card-1"),
            confirmCardKey: key,
            createdAt: LATER,
          });
          expect(cardOf(eliminating.model).focusedAt).toBe(LATER);
          const cleared = yield* run(eliminating.model, setFocus("board.card.clear-focus"));
          const refused = yield* Effect.flip(run(cleared.model, setFocus("board.card.set-focus")));
          assert.strictEqual(refused._tag, "BoardCommandInvariantError");
          assert.include(String(refused), "Being eliminated, undo first.");
          const undone = yield* run(eliminating.model, {
            type: "board.card.uneliminate",
            commandId: nextId("uneliminate"),
            cardId: BoardCardId.make("card-1"),
            createdAt: LATEST,
          });
          expect(cardOf(undone.model).suspension).toBeUndefined();
          expect(cardOf(undone.model).focusedAt).toBe(LATER);
        }),
    );

    it.effect("ends on its own when the card reaches Done", () =>
      Effect.gen(function* () {
        const moved = yield* run(
          boardWith(makeStep({ status: "succeeded", slotHeld: false }), {
            stage: BoardStageId.make("review"),
            focusedAt: NOW,
          }),
          {
            type: "board.card.move",
            commandId: nextId("move"),
            cardId: BoardCardId.make("card-1"),
            toStage: BoardStageId.make("done"),
            override: true,
            createdAt: LATER,
          },
        );
        expect(cardOf(moved.model).stage).toBe("done");
        expect(cardOf(moved.model).focusedAt).toBeUndefined();
        const refused = yield* Effect.flip(run(moved.model, setFocus("board.card.set-focus")));
        assert.strictEqual(refused._tag, "BoardCommandInvariantError");
      }),
    );

    it.effect("ends on its own when the card is archived", () =>
      Effect.gen(function* () {
        const archived = yield* run(
          boardWith(makeStep({ status: "succeeded", slotHeld: false }), { focusedAt: NOW }),
          {
            type: "board.card.archive",
            commandId: nextId("archive"),
            cardId: BoardCardId.make("card-1"),
            createdAt: LATER,
          },
        );
        expect(cardOf(archived.model).archivedAt).not.toBeNull();
        expect(cardOf(archived.model).focusedAt).toBeUndefined();
      }),
    );
  });
});
