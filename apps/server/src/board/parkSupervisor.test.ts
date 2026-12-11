/**
 * T3o: the supervisor's half of parking (T3O-160), driven through the live reactor. A promote
 * re-checks a question asked in prose before the park, as the board; a structured request is left
 * to its pane. A park whose date has passed returns to Later without resuming.
 */
import {
  BoardCardId,
  boardCardStepState,
  type BoardCard,
  type BoardCardStepState,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { boardParkRecheckNudge } from "./supervisor.ts";
import type { BoardThreadState } from "./ThreadGateway.ts";
import {
  buildingCard,
  codexStep,
  idleThreadShell,
  movedToBuilding,
  settingsWith,
  withGovernor,
  type Harness,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";
import type { BoardReadModel } from "./projector.ts";

const EPOCH = "1970-01-01T00:00:00.000Z";
// The harness clock starts at the epoch, so a park begun at it and promoted now is an Undo.
const HOUR_BEFORE = "1969-12-31T23:00:00.000Z";
const CARD = BoardCardId.make("card-1");
const settings = settingsWith({ building: [codexStep], globalMaxConcurrent: 3 });
const oneBuildCard = {
  board: { cards: [buildingCard("card-1", "m")], nextCardNumberByProject: {} },
};

const editBoard = (
  model: Ref.Ref<BoardReadModel>,
  edit: {
    readonly card?: (card: BoardCard) => BoardCard;
    readonly step?: (state: BoardCardStepState) => BoardCardStepState;
  },
) =>
  Ref.update(model, (current) => ({
    ...current,
    board: {
      ...current.board!,
      cards: current.board!.cards.map((card) =>
        card.id === CARD && edit.card ? edit.card(card) : card,
      ),
      stepStates: (current.board!.stepStates ?? []).map((state) =>
        state.cardId === CARD && edit.step ? edit.step(state) : state,
      ),
    },
  }));

const currentCard = (h: Pick<Harness, "board">) =>
  Effect.map(h.board, (board) => board.cards.find((card) => card.id === CARD)!);

const turnTexts = (h: Harness, threadId: string) =>
  Effect.map(h.commands, (commands) =>
    commands.flatMap((command) =>
      command.type === "thread.send" && command.threadId === threadId ? [command.text] : [],
    ),
  );

/** A started build whose step has parked on a question, then been parked in Later. */
const askedThenParked = (h: Harness) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(movedToBuilding(buildingCard("card-1", "m"), 1));
    const threadId = boardCardStepState(yield* h.board, CARD)!.threadId!;
    yield* editBoard(h.model, {
      step: (state) => ({
        ...state,
        status: "awaiting-input",
        awaitingReason: "question",
        slotHeld: false,
      }),
      card: (card) => ({
        ...card,
        suspension: { kind: "later", at: EPOCH, until: null, resumeStep: false },
      }),
    });
    return threadId;
  });

const promoted = (h: Harness, sequence: number, since = HOUR_BEFORE) =>
  Effect.gen(function* () {
    yield* editBoard(h.model, {
      card: (card) => {
        const { suspension: _lifted, ...rest } = card;
        return rest;
      },
    });
    yield* h.pumpDomain({
      type: "board.card-updated",
      sequence,
      payload: {
        cardId: CARD,
        card: yield* currentCard(h),
        suspensionChange: { kind: "later", change: "promoted", since },
      },
    } as unknown as HarnessEvent);
  });

const setShell = (h: Harness, threadId: string, shell: BoardThreadState) =>
  Ref.update(h.shells, (current) => new Map([...current, [threadId, shell]]));

describe("parking in the supervisor", () => {
  it.effect("a promote re-checks a question asked in prose, as the board", () =>
    withGovernor({ ...oneBuildCard, settings }, (h) =>
      Effect.gen(function* () {
        const threadId = yield* askedThenParked(h);
        yield* setShell(h, threadId, idleThreadShell(threadId));
        yield* promoted(h, 2);
        const texts = yield* turnTexts(h, threadId);
        assert.include(texts, boardParkRecheckNudge(0));
        // The step goes back to work, and nothing lifted counts as a person's turn.
        assert.strictEqual(boardCardStepState(yield* h.board, CARD)?.status, "running");
      }),
    ),
  );

  it.effect("a park's Undo leaves the question waiting, with no re-check turn", () =>
    withGovernor({ ...oneBuildCard, settings }, (h) =>
      Effect.gen(function* () {
        const threadId = yield* askedThenParked(h);
        yield* setShell(h, threadId, idleThreadShell(threadId));
        yield* promoted(h, 2, EPOCH);
        assert.deepStrictEqual(yield* turnTexts(h, threadId), []);
        assert.strictEqual(boardCardStepState(yield* h.board, CARD)?.status, "awaiting-input");
      }),
    ),
  );

  it.effect("a promote leaves a structured request pending for its pane", () =>
    withGovernor({ ...oneBuildCard, settings }, (h) =>
      Effect.gen(function* () {
        const threadId = yield* askedThenParked(h);
        yield* setShell(h, threadId, { ...idleThreadShell(threadId), awaitingUserInput: true });
        yield* promoted(h, 2);
        assert.deepStrictEqual(yield* turnTexts(h, threadId), []);
        assert.strictEqual(boardCardStepState(yield* h.board, CARD)?.status, "awaiting-input");
      }),
    ),
  );

  it.effect("the tick returns a park whose date passed to Later, without resuming", () =>
    withGovernor(
      {
        board: {
          cards: [
            {
              ...buildingCard("card-1", "m"),
              suspension: { kind: "someday", at: EPOCH, until: EPOCH, resumeStep: true },
            },
          ],
          nextCardNumberByProject: {},
        },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.tick;
          const card = yield* currentCard(h);
          assert.deepStrictEqual(card.suspension, {
            kind: "later",
            at: EPOCH,
            until: null,
            resumeStep: true,
          });
          const step = boardCardStepState(yield* h.board, CARD);
          assert.notStrictEqual(step?.status, "running");
        }),
    ),
  );

  it.effect("the tick leaves a park whose date is still ahead", () =>
    withGovernor(
      {
        board: {
          cards: [
            {
              ...buildingCard("card-1", "m"),
              suspension: {
                kind: "someday",
                at: EPOCH,
                until: "2099-01-01T00:00:00.000Z",
                resumeStep: false,
              },
            },
          ],
          nextCardNumberByProject: {},
        },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.tick;
          assert.strictEqual((yield* currentCard(h)).suspension?.kind, "someday");
        }),
    ),
  );
});
