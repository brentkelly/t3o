/**
 * T3o: the operator inbox's board state (T3O-158): snoozes count and survive the card
 * flickering in its stage, a stage change or archive prunes them, and acknowledgements
 * follow the same rules.
 */
import {
  BOARD_SEED_STAGES,
  BoardCardId,
  BoardStageId,
  CommandId,
  ProjectId,
  type BoardCard,
  type BoardEvent,
  type BoardState,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { boardInboxShellFromRows } from "./boardInboxStore.ts";
import { boardDecidedEvents, type BoardCommand } from "./decider.ts";
import { decideBoardCommandOnModel } from "./decisionContext.testkit.ts";
import { projectBoardEvent, type BoardReadModel } from "./projector.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-02T00:00:00.000Z";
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

const KEY = "card:card-1:stalled:building";
const INFO = "card:card-done:info:done";

const baseBoard = (): BoardState => ({
  cards: [
    makeCard({ id: "card-1", stage: "building" }),
    makeCard({ id: "card-done", stage: "done" }),
  ],
  stages: BOARD_SEED_STAGES,
  nextCardNumberByProject: {},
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

const snooze = (itemKey: string, until = LATER): BoardCommand => ({
  type: "board.inbox.snooze",
  commandId: CommandId.make(`cmd-snooze-${String((sequence += 1))}`),
  itemKey,
  until,
  createdAt: NOW,
});

/** Folds a card-carrying event: the card as the next stage or flicker left it. */
const foldCard = (
  model: BoardReadModel,
  card: BoardCard,
  type: "board.card-moved" | "board.card-updated" | "board.card-archived",
) =>
  projectBoardEvent(model, {
    eventId: `event-${String((sequence += 1))}`,
    sequence,
    aggregateKind: "card",
    aggregateId: card.id,
    occurredAt: NOW,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type,
    payload:
      type === "board.card-moved"
        ? { cardId: card.id, fromStage: BoardStageId.make("building"), toStage: card.stage, card }
        : type === "board.card-archived"
          ? { cardId: card.id, archivedAt: card.archivedAt, card }
          : { cardId: card.id, card },
  } as unknown as BoardEvent);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("operator inbox state", (it) => {
  describe("snooze", () => {
    it.effect("records the item's card and stage, and counts repeat snoozes", () =>
      Effect.gen(function* () {
        const first = yield* run({ board: baseBoard() }, snooze(KEY));
        expect(first.events.map((event) => event.type)).toEqual(["board.inbox-changed"]);
        expect(first.model.board?.inbox?.snoozes).toEqual([
          { itemKey: KEY, cardId: "card-1", stageId: "building", until: LATER, count: 1 },
        ]);
        const second = yield* run(first.model, snooze(KEY, "2026-01-03T00:00:00.000Z"));
        expect(second.model.board?.inbox?.snoozes[0]).toMatchObject({
          count: 2,
          until: "2026-01-03T00:00:00.000Z",
        });
      }),
    );

    it.effect("survives the card flickering in its stage and drops on a stage change", () =>
      Effect.gen(function* () {
        const { model } = yield* run({ board: baseBoard() }, snooze(KEY));
        const card = model.board?.cards.find((entry) => entry.id === "card-1") as BoardCard;
        const flickered = yield* foldCard(
          model,
          { ...card, updatedAt: LATER },
          "board.card-updated",
        );
        expect(flickered.board?.inbox?.snoozes).toHaveLength(1);
        const moved = yield* foldCard(
          flickered,
          { ...card, stage: BoardStageId.make("review") },
          "board.card-moved",
        );
        // The empty slice is absent, matching rehydration.
        expect(moved.board?.inbox).toBeUndefined();
      }),
    );

    it.effect("drops on archive", () =>
      Effect.gen(function* () {
        const { model } = yield* run({ board: baseBoard() }, snooze(KEY));
        const card = model.board?.cards.find((entry) => entry.id === "card-1") as BoardCard;
        const archived = yield* foldCard(
          model,
          { ...card, archivedAt: LATER },
          "board.card-archived",
        );
        expect(archived.board?.inbox).toBeUndefined();
      }),
    );

    it.effect("refuses a past time, a stale stage and a thread key; unsnooze undoes it", () =>
      Effect.gen(function* () {
        const board = { board: baseBoard() };
        for (const command of [
          snooze(KEY, NOW),
          snooze("card:card-1:stalled:review"),
          snooze("thread:env:thread-1:run-1"),
        ]) {
          const refused = yield* Effect.flip(run(board, command));
          assert.strictEqual(refused._tag, "BoardCommandInvariantError");
        }
        const { model } = yield* run(board, snooze(KEY));
        const undone = yield* run(model, {
          type: "board.inbox.unsnooze",
          commandId: CommandId.make("cmd-unsnooze"),
          itemKey: KEY,
          createdAt: NOW,
        });
        expect(undone.model.board?.inbox).toBeUndefined();
      }),
    );
  });

  describe("acknowledge", () => {
    it.effect("acknowledges Info items, skipping keys whose card moved on, and undoes", () =>
      Effect.gen(function* () {
        const acked = yield* run(
          { board: baseBoard() },
          {
            type: "board.inbox.acknowledge",
            commandId: CommandId.make("cmd-ack"),
            itemKeys: [INFO, "card:card-1:info:review", KEY],
            createdAt: NOW,
          },
        );
        expect(acked.model.board?.inbox?.acknowledged).toEqual([
          { itemKey: INFO, cardId: "card-done", stageId: "done" },
        ]);
        const undone = yield* run(acked.model, {
          type: "board.inbox.unacknowledge",
          commandId: CommandId.make("cmd-unack"),
          itemKeys: [INFO],
          createdAt: NOW,
        });
        expect(undone.model.board?.inbox).toBeUndefined();
      }),
    );

    it.effect("refuses when no key is a live Info item", () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          run(
            { board: baseBoard() },
            {
              type: "board.inbox.acknowledge",
              commandId: CommandId.make("cmd-ack-none"),
              itemKeys: [KEY],
              createdAt: NOW,
            },
          ),
        );
        assert.strictEqual(refused._tag, "BoardCommandInvariantError");
      }),
    );
  });

  describe("review reminders (T3O-160)", () => {
    it.effect("review-done is kept through a card's stage change and read back from its rows", () =>
      Effect.gen(function* () {
        const { model } = yield* run({ board: baseBoard() }, snooze(KEY));
        const reviewed = yield* run(model, {
          type: "board.inbox.review-done",
          commandId: CommandId.make("cmd-review-done"),
          list: "later",
          createdAt: NOW,
        });
        const review = { list: "later", doneAt: NOW, snoozedUntil: null };
        expect(reviewed.model.board?.inbox?.reviews).toEqual([review]);
        const card = reviewed.model.board?.cards.find(
          (entry) => entry.id === "card-1",
        ) as BoardCard;
        const moved = yield* foldCard(
          reviewed.model,
          { ...card, stage: BoardStageId.make("review") },
          "board.card-moved",
        );
        expect(moved.board?.inbox).toEqual({ snoozes: [], acknowledged: [], reviews: [review] });
        expect(
          boardInboxShellFromRows([
            { key: "epoch", value: JSON.stringify(NOW) },
            { key: "review:later", value: JSON.stringify(review) },
            { key: "review:someday", value: "not json" },
          ]),
        ).toEqual({ epoch: NOW, snoozes: [], acknowledged: [], reviews: [review] });
      }),
    );
  });
});
