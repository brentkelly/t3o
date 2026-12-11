/**
 * Plan review in the supervisor: turned on after the plan was posted,
 * the review's instructions go to the planning thread as a turn, even on a
 * step the decider reopened or resumed for it. The review policy (rounds target,
 * unattended) is delivered once from its stored fingerprint, never mid-turn.
 */
import {
  BOARD_PLAN_REVIEW_LATE_START_LEAD,
  BOARD_PLAN_REVIEW_STOP_INSTRUCTION,
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  boardCardStepState,
  boardPlanId,
  boardSplitFingerprint,
  type BoardCard,
  type BoardCardStepState,
  type BoardPlan,
  type BoardState,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { aliveThread, fakeThreadState } from "./threadGateway.testkit.ts";

import {
  NOW,
  cardMoved,
  cardScheduleUpdated,
  codexStep,
  makeBoardCard,
  settingsWith,
  stepCompleted,
  turnCompleted,
  turnInterruptRequested,
  withGovernor,
  type HarnessCommand,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";

/** One hour after the TestClock epoch: not yet due. */
const FUTURE = "1970-01-01T01:00:00.000Z";

const settings = settingsWith({
  building: [codexStep],
  planning: codexStep,
  planningHumanInLoop: true,
  globalMaxConcurrent: 3,
});

const planningCard = (id: string): BoardCard => ({
  ...makeBoardCard({ id, stage: "planning", orderKey: "m" }),
  planReview: { enabled: true, rounds: 2 },
});

const plan = (cardId: string): BoardPlan => ({
  planId: boardPlanId(BoardCardId.make(cardId), "one"),
  cardId: BoardCardId.make(cardId),
  title: "Plan",
  summary: "one",
  dependsOn: [],
  ordinal: 0,
  locked: false,
  createdAt: NOW,
  updatedAt: NOW,
});

const fixture = (id: string) => ({
  board: { cards: [planningCard(id)], plans: [plan(id)], nextCardNumberByProject: {} },
  settings,
});

const reviewStarted = (
  state: BoardCardStepState,
  sequence: number,
  turnedOnLate: boolean,
  startedAt: string = NOW,
): HarnessEvent =>
  ({
    type: "board.plan-review-started",
    sequence,
    payload: {
      cardId: state.cardId,
      state: { ...state, planReviewStartedAt: startedAt, planReviewRounds: 2 },
      ...(turnedOnLate ? { turnedOnLate: true } : {}),
    },
  }) as unknown as HarnessEvent;

const sends = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter(
    (command): command is Extract<HarnessCommand, { type: "thread.send" }> =>
      command.type === "thread.send",
  );

it.effect("turned on after the plan was posted, the review instructions go to the thread", () =>
  withGovernor(fixture("late"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("late");
      yield* pumpDomain(cardMoved(planningCard("late"), "sprint", "planning", 1));
      const state = boardCardStepState(yield* board, id);
      assert.strictEqual(state?.stepId, String(BOARD_SEED_STAGE_IDS.planning));
      const before = sends(yield* commands).length;

      yield* pumpDomain(reviewStarted(state!, 2, true));

      const after = sends(yield* commands);
      assert.strictEqual(after.length, before + 1);
      assert.strictEqual(after.at(-1)?.threadId, state!.threadId);
      assert.isTrue(after.at(-1)?.text.startsWith(BOARD_PLAN_REVIEW_LATE_START_LEAD));
      assert.include(after.at(-1)?.text, "up to 2 rounds");
    }),
  ),
);

it.effect("a review started by a tool call sends nothing: the tool result carries it", () =>
  withGovernor(fixture("tool"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      yield* pumpDomain(cardMoved(planningCard("tool"), "sprint", "planning", 1));
      const state = boardCardStepState(yield* board, BoardCardId.make("tool"));
      const before = sends(yield* commands).length;

      yield* pumpDomain(reviewStarted(state!, 2, false));

      assert.strictEqual(sends(yield* commands).length, before);
    }),
  ),
);

it.effect("a paused step the toggle resumed is told", () =>
  withGovernor(fixture("paused"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("paused");
      yield* pumpDomain(cardMoved(planningCard("paused"), "sprint", "planning", 1));
      const state = boardCardStepState(yield* board, id);
      yield* pumpDomain(turnInterruptRequested(state!.threadId!, 2));
      const paused = boardCardStepState(yield* board, id);
      assert.strictEqual(paused?.status, "paused");
      const before = sends(yield* commands).length;

      // The decider resumes the step on the same event.
      yield* pumpDomain(reviewStarted({ ...paused!, status: "running" }, 3, true));

      const after = sends(yield* commands);
      assert.strictEqual(after.length, before + 1);
      assert.isTrue(after.at(-1)?.text.startsWith(BOARD_PLAN_REVIEW_LATE_START_LEAD));
      assert.strictEqual(boardCardStepState(yield* board, id)?.status, "running");
    }),
  ),
);

it.effect("a paused step the toggle resumed drops its scheduled start, as a resume does", () =>
  withGovernor(fixture("scheduled"), ({ pumpDomain, board }) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("scheduled");
      yield* pumpDomain(cardMoved(planningCard("scheduled"), "sprint", "planning", 1));
      const state = boardCardStepState(yield* board, id);
      yield* pumpDomain(turnInterruptRequested(state!.threadId!, 2));
      yield* pumpDomain(cardScheduleUpdated(planningCard("scheduled"), FUTURE, 3));
      const paused = boardCardStepState(yield* board, id);
      assert.strictEqual(paused?.status, "paused");

      yield* pumpDomain(reviewStarted({ ...paused!, status: "running" }, 4, true));

      const card = (yield* board).cards.find((candidate) => candidate.id === id);
      assert.isNull(card?.scheduledStartAt ?? null);
    }),
  ),
);

it.effect("a finished planning step the toggle reopened is told, and settles again", () =>
  withGovernor(fixture("reopen"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("reopen");
      const planning = String(BOARD_SEED_STAGE_IDS.planning);
      yield* pumpDomain(cardMoved(planningCard("reopen"), "sprint", "planning", 1));
      yield* pumpDomain(stepCompleted(id, "succeeded", 2, planning));
      const settled = boardCardStepState(yield* board, id);
      assert.strictEqual(settled?.status, "succeeded");
      const before = sends(yield* commands).length;

      // The decider reopens the step on the same event.
      yield* pumpDomain(reviewStarted({ ...settled!, status: "running" }, 3, true));

      const after = sends(yield* commands);
      assert.strictEqual(after.length, before + 1);
      assert.strictEqual(after.at(-1)?.threadId, settled!.threadId);
      assert.isTrue(after.at(-1)?.text.startsWith(BOARD_PLAN_REVIEW_LATE_START_LEAD));

      // The review's own completion settles the step again, still in Planning
      // awaiting sign-off, as the first one did.
      yield* pumpDomain(stepCompleted(id, "succeeded", 4, planning));
      const resettled = yield* board;
      assert.strictEqual(boardCardStepState(resettled, id)?.status, "succeeded");
      assert.strictEqual(
        String(resettled.cards.find((card) => card.id === id)?.stage),
        String(BOARD_SEED_STAGE_IDS.planning),
      );
    }),
  ),
);

it.effect("a reopened review can still be turned off", () =>
  withGovernor(fixture("reopen-stop"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("reopen-stop");
      const planning = String(BOARD_SEED_STAGE_IDS.planning);
      yield* pumpDomain(cardMoved(planningCard("reopen-stop"), "sprint", "planning", 1));
      yield* pumpDomain(stepCompleted(id, "succeeded", 2, planning));
      const settled = boardCardStepState(yield* board, id);
      yield* pumpDomain(reviewStarted({ ...settled!, status: "running" }, 3, true));
      const reopened = boardCardStepState(yield* board, id)!;
      const before = sends(yield* commands).length;

      yield* pumpDomain({
        type: "board.plan-review-stopped",
        sequence: 4,
        payload: {
          cardId: id,
          stepId: reopened.stepId,
          threadId: reopened.threadId,
          state: reopened,
        },
      } as unknown as HarnessEvent);

      const after = sends(yield* commands);
      assert.strictEqual(after.length, before + 1);
      assert.strictEqual(after.at(-1)?.text, BOARD_PLAN_REVIEW_STOP_INSTRUCTION);
    }),
  ),
);

/** After the first finish (`NOW`), so the review's start supersedes that completion. */
const AFTER_FINISH = "2026-01-01T00:05:00.000Z";

/** A finished planning step that a late plan review reopened, its thread now idle. */
const reopenedByLateReview = (
  h: Parameters<Parameters<typeof withGovernor>[1]>[0],
  id: BoardCardId,
) =>
  Effect.gen(function* () {
    const planning = String(BOARD_SEED_STAGE_IDS.planning);
    yield* h.pumpDomain(cardMoved(planningCard(String(id)), "sprint", "planning", 1));
    yield* h.pumpDomain(stepCompleted(id, "succeeded", 2, planning));
    const settled = boardCardStepState(yield* h.board, id)!;
    yield* h.pumpDomain(reviewStarted({ ...settled, status: "running" }, 3, true, AFTER_FINISH));
    const threadId = settled.threadId!;
    yield* Ref.update(
      h.shells,
      (shells) => new Map([...shells, [threadId, fakeThreadState(threadId)]]),
    );
    return threadId;
  });

it.effect(
  "a reopened review whose turn ends without finishing is supervised, not left running",
  () =>
    withGovernor(fixture("review-turn"), (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("review-turn");
        const threadId = yield* reopenedByLateReview(h, id);

        yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-review"));

        // A human-in-the-loop planning run that stopped waits on the human.
        assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");
      }),
    ),
);

it.effect("boot reconcile does not settle a reopened review as already succeeded", () =>
  Effect.gen(function* () {
    let seeded: { board: BoardState; threadId: string } | undefined;
    yield* withGovernor(fixture("review-boot"), (h) =>
      Effect.gen(function* () {
        const threadId = yield* reopenedByLateReview(h, BoardCardId.make("review-boot"));
        seeded = { board: yield* h.board, threadId };
      }),
    );
    const { board, threadId } = seeded!;
    yield* withGovernor(
      { board, settings, initialShells: new Map([[threadId, fakeThreadState(threadId)]]) },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.drain;
          // Parked for the human, not settled `succeeded` on the superseded completion.
          assert.strictEqual(
            boardCardStepState(yield* h.board, BoardCardId.make("review-boot"))?.status,
            "awaiting-input",
          );
        }),
    );
  }),
);

const roundsChanged = (state: BoardCardStepState, rounds: number, sequence: number) =>
  ({
    type: "board.plan-review-rounds-changed",
    sequence,
    payload: { cardId: state.cardId, state: { ...state, planReviewRounds: rounds } },
  }) as unknown as HarnessEvent;

const setShell = (
  h: Parameters<Parameters<typeof withGovernor>[1]>[0],
  threadId: string,
  shell: ReturnType<typeof fakeThreadState>,
) => Ref.update(h.shells, (shells) => new Map([...shells, [threadId, shell]]));

it.effect("a rounds change mid-turn sends nothing; the next turn end delivers it once", () =>
  withGovernor(fixture("rounds"), (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("rounds");
      yield* h.pumpDomain(cardMoved(planningCard("rounds"), "sprint", "planning", 1));
      yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
      const running = boardCardStepState(yield* h.board, id)!;
      // The review's instructions carried the starting policy.
      assert.strictEqual(running.planReviewPolicySent, "rounds=2;unattended=false;split=false");
      const threadId = running.threadId!;
      yield* setShell(h, threadId, aliveThread(threadId));
      const before = sends(yield* h.commands).length;

      yield* h.pumpDomain(roundsChanged(running, 4, 3));
      yield* h.pumpDomain(roundsChanged({ ...running, planReviewRounds: 4 }, 5, 4));
      assert.strictEqual(sends(yield* h.commands).length, before);

      yield* setShell(h, threadId, fakeThreadState(threadId));
      yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-1"));
      const after = sends(yield* h.commands);
      assert.strictEqual(after.length, before + 1);
      assert.include(after.at(-1)?.text, "5 rounds in total");
      assert.strictEqual(
        boardCardStepState(yield* h.board, id)?.planReviewPolicySent,
        "rounds=5;unattended=false;split=false",
      );

      // Delivered once: the next turn end owes nothing.
      yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-2"));
      assert.strictEqual(sends(yield* h.commands).length, before + 1);
    }),
  ),
);

it.effect("a policy change still owed at a restart is delivered once to the idle thread", () =>
  Effect.gen(function* () {
    let seeded: { board: BoardState; threadId: string } | undefined;
    yield* withGovernor(fixture("rounds-boot"), (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("rounds-boot");
        yield* h.pumpDomain(cardMoved(planningCard("rounds-boot"), "sprint", "planning", 1));
        yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
        const running = boardCardStepState(yield* h.board, id)!;
        yield* setShell(h, running.threadId!, aliveThread(running.threadId!));
        yield* h.pumpDomain(roundsChanged(running, 6, 3));
        seeded = { board: yield* h.board, threadId: running.threadId! };
      }),
    );
    const { board, threadId } = seeded!;
    yield* withGovernor(
      {
        board,
        settings,
        initialShells: new Map([[threadId, fakeThreadState(threadId)]]),
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.drain;
          const delivered = sends(yield* h.commands).filter((send) =>
            send.text.includes("6 rounds in total"),
          );
          assert.strictEqual(delivered.length, 1);
        }),
    );
  }),
);

/** A planning thread with a running review, carried over a restart with `edit` applied to its
    step row: what boot finds after an upgrade or once the review has ended. */
const bootWithReview = (
  id: string,
  edit: (state: BoardCardStepState) => BoardCardStepState,
  shells: (threadId: string) => ReadonlyMap<string, ReturnType<typeof fakeThreadState>>,
  body: (h: Parameters<Parameters<typeof withGovernor>[1]>[0]) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    let seeded: { board: BoardState; threadId: string } | undefined;
    yield* withGovernor(fixture(id), (h) =>
      Effect.gen(function* () {
        const cardId = BoardCardId.make(id);
        yield* h.pumpDomain(cardMoved(planningCard(id), "sprint", "planning", 1));
        yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, cardId)!, 2, false));
        const board = yield* h.board;
        seeded = {
          board: {
            ...board,
            stepStates: (board.stepStates ?? []).map((state) =>
              state.cardId === cardId ? edit(state) : state,
            ),
          },
          threadId: boardCardStepState(board, cardId)!.threadId!,
        };
      }),
    );
    const { board, threadId } = seeded!;
    yield* withGovernor({ board, settings, initialShells: shells(threadId) }, body);
  });

it.effect("a review running before the policy was stored is recorded at boot, not steered", () =>
  bootWithReview(
    "upgraded",
    ({ planReviewPolicySent: _sent, ...state }) => state,
    (threadId) => new Map([[threadId, fakeThreadState(threadId)]]),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const steered = sends(yield* h.commands).filter((send) =>
          send.text.startsWith("Plan review update"),
        );
        assert.lengthOf(steered, 0);
        assert.strictEqual(
          boardCardStepState(yield* h.board, BoardCardId.make("upgraded"))?.planReviewPolicySent,
          "rounds=2;unattended=false;split=false",
        );
      }),
  ),
);

it.effect("a respawned planning thread is not told to run a review that has ended", () =>
  bootWithReview(
    "ended",
    (state) => ({ ...state, planReviewRound: 3, planReviewDoneAt: NOW }),
    () => new Map(),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        yield* TestClock.adjust(Duration.minutes(5));
        yield* h.reactor.fireRetries;
        yield* h.reactor.drain;
        const spawn = (yield* h.commands).find((command) => command.type === "thread.spawn");
        assert.isDefined(spawn);
        assert.notInclude(spawn?.text ?? "", "up to 2 rounds");
      }),
  ),
);

const unattendedCard = (id: string): BoardCard => ({
  ...planningCard(id),
  planReview: { enabled: true, rounds: 2, unattended: true },
});

it.effect("an unattended review runs without a human: its turn end never parks", () =>
  withGovernor(
    {
      board: {
        cards: [unattendedCard("solo")],
        plans: [plan("solo")],
        nextCardNumberByProject: {},
      },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("solo");
        yield* h.pumpDomain(cardMoved(unattendedCard("solo"), "sprint", "planning", 1));
        assert.isTrue(boardCardStepState(yield* h.board, id)?.humanInLoop);
        yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
        const running = boardCardStepState(yield* h.board, id)!;
        // Retuned on start: nobody answers an unattended review.
        assert.isFalse(running.humanInLoop);
        assert.include(running.planReviewPolicySent ?? "", "unattended=true");
        const threadId = running.threadId!;
        yield* setShell(h, threadId, fakeThreadState(threadId));
        yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-1"));
        assert.notStrictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");
      }),
  ),
);

const cardUpdated = (card: BoardCard, sequence: number): HarnessEvent =>
  ({
    type: "board.card-updated",
    sequence,
    payload: { cardId: card.id, card },
  }) as unknown as HarnessEvent;

it.effect.each([false, true])(
  "Unattended turned off mid-review hands back the stance the plan step would hold (Auto-plan: %s)",
  (autoPlanSetting) => {
    const card: BoardCard = { ...unattendedCard("handback"), autoPlanSetting };
    return withGovernor(
      {
        board: { cards: [card], plans: [plan("handback")], nextCardNumberByProject: {} },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("handback");
          yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
          yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
          const running = boardCardStepState(yield* h.board, id)!;
          assert.isFalse(running.humanInLoop);
          yield* setShell(h, running.threadId!, fakeThreadState(running.threadId!));

          const live = (yield* h.board).cards.find((candidate) => candidate.id === id)!;
          yield* h.pumpDomain(
            // Auto-plan's request answered by the posted plan: planning stays unattended.
            cardUpdated(
              {
                ...live,
                ...(autoPlanSetting ? { autoPlan: { requestedAt: NOW, endedAt: NOW } } : {}),
                planReview: { enabled: true, rounds: 2, unattended: false },
              },
              3,
            ),
          );

          assert.strictEqual(boardCardStepState(yield* h.board, id)?.humanInLoop, !autoPlanSetting);
        }),
    );
  },
);

it.effect("turning an unattended review off hands the step back to the human", () =>
  withGovernor(
    {
      board: { cards: [unattendedCard("off")], plans: [plan("off")], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("off");
        yield* h.pumpDomain(cardMoved(unattendedCard("off"), "sprint", "planning", 1));
        yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
        const running = boardCardStepState(yield* h.board, id)!;
        assert.isFalse(running.humanInLoop);
        yield* setShell(h, running.threadId!, fakeThreadState(running.threadId!));
        const before = sends(yield* h.commands).length;
        // The decider emits both in one decision; the stopped state has already cleared the
        // review's start and its delivered policy when the card update is handled.
        const {
          planReviewStartedAt: _startedAt,
          planReviewRounds: _rounds,
          planReviewPolicySent: _policy,
          ...cleared
        } = running;
        yield* h.pumpDomain({
          type: "board.plan-review-stopped",
          sequence: 3,
          payload: {
            cardId: id,
            stepId: running.stepId,
            threadId: running.threadId,
            state: cleared,
          },
        } as unknown as HarnessEvent);
        const live = (yield* h.board).cards.find((candidate) => candidate.id === id)!;
        yield* h.pumpDomain(
          cardUpdated({ ...live, planReview: { enabled: false, rounds: 2, unattended: true } }, 4),
        );

        const after = sends(yield* h.commands);
        assert.isTrue(boardCardStepState(yield* h.board, id)?.humanInLoop);
        assert.strictEqual(after.length, before + 1);
        assert.include(after.at(-1)?.text ?? "", BOARD_PLAN_REVIEW_STOP_INSTRUCTION);
        assert.include(after.at(-1)?.text ?? "", "human-in-the-loop");
      }),
  ),
);

it.effect("Unattended turned on while parked on a question answers it once and resumes", () =>
  withGovernor(fixture("handover"), (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("handover");
      yield* h.pumpDomain(cardMoved(planningCard("handover"), "sprint", "planning", 1));
      yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
      const threadId = boardCardStepState(yield* h.board, id)!.threadId!;
      // The agent asks the human about a finding and the step parks.
      yield* setShell(h, threadId, fakeThreadState(threadId, { awaitingUserInput: true }));
      yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-1"));
      assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");
      const answersBefore = (yield* h.commands).filter(
        (command) => command.type === "thread.answer-pending-input",
      ).length;

      const card = (yield* h.board).cards.find((candidate) => candidate.id === id)!;
      yield* h.pumpDomain({
        type: "board.card-updated",
        sequence: 4,
        payload: {
          cardId: id,
          card: { ...card, planReview: { enabled: true, rounds: 2, unattended: true } },
        },
      } as unknown as HarnessEvent);

      const answers = (yield* h.commands).filter(
        (command) => command.type === "thread.answer-pending-input",
      );
      assert.strictEqual(answers.length, answersBefore + 1);
      const after = boardCardStepState(yield* h.board, id)!;
      assert.strictEqual(after.status, "running");
      assert.include(after.planReviewPolicySent ?? "", "unattended=true");
    }),
  ),
);

it.effect("Unattended turned on while parked in prose sends the policy and resumes", () =>
  withGovernor(fixture("prose"), (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("prose");
      yield* h.pumpDomain(cardMoved(planningCard("prose"), "sprint", "planning", 1));
      yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
      const threadId = boardCardStepState(yield* h.board, id)!.threadId!;
      // The agent ends its turn on a question in prose: no runtime request is pending.
      yield* setShell(h, threadId, fakeThreadState(threadId));
      yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-1"));
      assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");
      const before = sends(yield* h.commands).length;

      const card = (yield* h.board).cards.find((candidate) => candidate.id === id)!;
      yield* h.pumpDomain(
        cardUpdated({ ...card, planReview: { enabled: true, rounds: 2, unattended: true } }, 4),
      );

      const after = sends(yield* h.commands);
      assert.strictEqual(after.length, before + 1);
      assert.include(after.at(-1)?.text, "The review is now unattended");
      const state = boardCardStepState(yield* h.board, id)!;
      assert.strictEqual(state.status, "running");
      assert.include(state.planReviewPolicySent ?? "", "unattended=true");
    }),
  ),
);

it.effect("the card's own stance toggle mid-review still gets the stance turn", () =>
  withGovernor(fixture("own-stance"), (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("own-stance");
      yield* h.pumpDomain(cardMoved(planningCard("own-stance"), "sprint", "planning", 1));
      yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
      const running = boardCardStepState(yield* h.board, id)!;
      assert.isTrue(running.humanInLoop);
      yield* setShell(h, running.threadId!, fakeThreadState(running.threadId!));
      const before = sends(yield* h.commands).length;

      const card = (yield* h.board).cards.find((candidate) => candidate.id === id)!;
      yield* h.pumpDomain(cardUpdated({ ...card, humanInLoop: false }, 3));

      const after = sends(yield* h.commands);
      assert.strictEqual(after.length, before + 1);
      assert.include(after.at(-1)?.text, "Switching to unattended");
      assert.isFalse(boardCardStepState(yield* h.board, id)?.humanInLoop);
    }),
  ),
);

it.effect("an attended review never answers the human's pending question about a finding", () =>
  withGovernor(fixture("attended"), (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("attended");
      yield* h.pumpDomain(cardMoved(planningCard("attended"), "sprint", "planning", 1));
      yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
      const running = boardCardStepState(yield* h.board, id)!;
      const threadId = running.threadId!;
      yield* setShell(h, threadId, fakeThreadState(threadId, { awaitingUserInput: true }));
      yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-1"));
      yield* h.pumpDomain(roundsChanged(boardCardStepState(yield* h.board, id)!, 4, 4));
      assert.strictEqual(
        (yield* h.commands).filter((command) => command.type === "thread.answer-pending-input")
          .length,
        0,
      );
      assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");
    }),
  ),
);

it.effect("a rounds change on a paused review is recorded but sends nothing", () =>
  withGovernor(fixture("rounds-paused"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("rounds-paused");
      yield* pumpDomain(cardMoved(planningCard("rounds-paused"), "sprint", "planning", 1));
      yield* pumpDomain(reviewStarted(boardCardStepState(yield* board, id)!, 2, false));
      yield* pumpDomain(turnInterruptRequested(boardCardStepState(yield* board, id)!.threadId!, 3));
      const paused = boardCardStepState(yield* board, id)!;
      assert.strictEqual(paused.status, "paused");
      const before = sends(yield* commands).length;

      yield* pumpDomain(roundsChanged(paused, 4, 4));

      assert.strictEqual(sends(yield* commands).length, before);
      const after = boardCardStepState(yield* board, id);
      assert.strictEqual(after?.status, "paused");
      assert.strictEqual(after?.planReviewRounds, 4);
    }),
  ),
);

// ── T3O-105: a split approved after review ──────────────────────────

const splitPlan = (cardId: string, key: string, ordinal: number, dependsOn: string[] = []) => ({
  ...plan(cardId),
  planId: boardPlanId(BoardCardId.make(cardId), key),
  title: `Plan ${key}`,
  dependsOn: dependsOn.map((dependency) => boardPlanId(BoardCardId.make(cardId), dependency)),
  ordinal,
});

const splitFixture = (id: string, plans?: ReadonlyArray<BoardPlan>) => ({
  board: {
    cards: [{ ...planningCard(id), splitRationale: "Two parts that ship and review apart." }],
    plans: plans ?? [splitPlan(id, "a", 0), splitPlan(id, "b", 1)],
    nextCardNumberByProject: {},
  },
  settings,
});

/** The card as `board.split.approve-after-review` leaves it. */
const splitApproved = (card: BoardCard, plans: ReadonlyArray<BoardPlan>, sequence: number) =>
  ({
    type: "board.split-approval-changed",
    sequence,
    payload: {
      cardId: card.id,
      change: "approved",
      card: {
        ...card,
        pendingSplitApproval: {
          autoBuild: false,
          mergeTarget: "inherit",
          fingerprint: boardSplitFingerprint(plans),
          approvedAt: NOW,
        },
      },
    },
  }) as unknown as HarnessEvent;

const cardOf = (board: BoardState, id: string) =>
  board.cards.find((candidate) => candidate.id === BoardCardId.make(id));

/** Into Planning with a review running, the split approved after review; idle unless `busy`. */
const approvedDuringReview = (
  h: Parameters<Parameters<typeof withGovernor>[1]>[0],
  id: string,
  busy = false,
) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(cardMoved(planningCard(id), "sprint", "planning", 1));
    const cardId = BoardCardId.make(id);
    yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, cardId)!, 2, false));
    const threadId = boardCardStepState(yield* h.board, cardId)!.threadId!;
    yield* setShell(h, threadId, busy ? aliveThread(threadId) : fakeThreadState(threadId));
    const board = yield* h.board;
    yield* h.pumpDomain(
      splitApproved(
        cardOf(board, id)!,
        (board.plans ?? []).filter((candidate) => candidate.cardId === cardId),
        3,
      ),
    );
    return threadId;
  });

const children = (board: BoardState, id: string) =>
  board.cards.filter((candidate) => candidate.parentCardId === BoardCardId.make(id));

it.effect("a split approved after review creates its cards when the planning step completes", () =>
  withGovernor(splitFixture("deferred"), (h) =>
    Effect.gen(function* () {
      yield* approvedDuringReview(h, "deferred");
      assert.strictEqual(children(yield* h.board, "deferred").length, 0);

      yield* h.pumpDomain(stepCompleted(BoardCardId.make("deferred"), "succeeded", 4, "planning"));

      const board = yield* h.board;
      assert.strictEqual(children(board, "deferred").length, 2);
      const card = cardOf(board, "deferred");
      assert.isUndefined(card?.pendingSplitApproval);
      // The stored gate settings, not the recommendation.
      assert.strictEqual(card?.group?.target, "inherit");
      assert.isFalse(card?.group?.autoBuild);
    }),
  ),
);

it.effect("a failed planning step leaves the approval waiting", () =>
  withGovernor(splitFixture("deferred-failed"), (h) =>
    Effect.gen(function* () {
      yield* approvedDuringReview(h, "deferred-failed");
      yield* h.pumpDomain(
        stepCompleted(BoardCardId.make("deferred-failed"), "failed", 4, "planning"),
      );
      const board = yield* h.board;
      assert.strictEqual(children(board, "deferred-failed").length, 0);
      assert.isDefined(cardOf(board, "deferred-failed")?.pendingSplitApproval);
    }),
  ),
);

it.effect("an approval refused when it fires is cleared with the refusal", () =>
  withGovernor(
    // A dependency cycle: the gate re-validates the graph and refuses it.
    splitFixture("deferred-refused", [
      splitPlan("deferred-refused", "a", 0, ["b"]),
      splitPlan("deferred-refused", "b", 1, ["a"]),
    ]),
    (h) =>
      Effect.gen(function* () {
        yield* approvedDuringReview(h, "deferred-refused");
        yield* h.pumpDomain(
          stepCompleted(BoardCardId.make("deferred-refused"), "succeeded", 4, "planning"),
        );
        const board = yield* h.board;
        assert.strictEqual(children(board, "deferred-refused").length, 0);
        assert.isUndefined(cardOf(board, "deferred-refused")?.pendingSplitApproval);
        const refused = (yield* h.commands).find(
          (command) => command.type === "board.split.record-approval-refused",
        );
        assert.include(
          (refused as { readonly detail?: string } | undefined)?.detail ?? "",
          "cycle",
        );
      }),
  ),
);

it.effect("the attended planner is told once that the split is approved after review", () =>
  withGovernor(splitFixture("deferred-told"), (h) =>
    Effect.gen(function* () {
      yield* approvedDuringReview(h, "deferred-told");
      const told = sends(yield* h.commands).filter((send) =>
        send.text.includes("The split is approved to take effect when the review finishes"),
      );
      assert.strictEqual(told.length, 1);
      assert.notInclude(told[0]?.text ?? "", "wait for sign-off");
      assert.include(
        boardCardStepState(yield* h.board, BoardCardId.make("deferred-told"))
          ?.planReviewPolicySent ?? "",
        "split=true",
      );

      // Undo before it fires: the next steer hands the split back to the human's gate.
      const card = cardOf(yield* h.board, "deferred-told")!;
      const { pendingSplitApproval: _undone, ...undone } = card;
      yield* h.pumpDomain({
        type: "board.split-approval-changed",
        sequence: 5,
        payload: { cardId: card.id, change: "undone", card: undone },
      } as unknown as HarnessEvent);
      assert.include(sends(yield* h.commands).at(-1)?.text ?? "", "split approval was undone");
      yield* h.pumpDomain(
        stepCompleted(BoardCardId.make("deferred-told"), "succeeded", 6, "planning"),
      );
      assert.strictEqual(children(yield* h.board, "deferred-told").length, 0);
    }),
  ),
);

it.effect("an approval owed at a restart is told once, and fires when the review ends", () =>
  Effect.gen(function* () {
    let seeded: { board: BoardState; threadId: string } | undefined;
    yield* withGovernor(splitFixture("deferred-boot"), (h) =>
      Effect.gen(function* () {
        // Busy: the steer waits for the turn end, which the restart cuts off.
        const threadId = yield* approvedDuringReview(h, "deferred-boot", true);
        seeded = { board: yield* h.board, threadId };
      }),
    );
    const { board, threadId } = seeded!;
    assert.notInclude(
      boardCardStepState(board, BoardCardId.make("deferred-boot"))?.planReviewPolicySent ?? "",
      "split=true",
    );
    yield* withGovernor(
      { board, settings, initialShells: new Map([[threadId, fakeThreadState(threadId)]]) },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.drain;
          const told = sends(yield* h.commands).filter((send) =>
            send.text.includes("The split is approved to take effect"),
          );
          assert.strictEqual(told.length, 1);
          yield* h.pumpDomain(
            stepCompleted(BoardCardId.make("deferred-boot"), "succeeded", 10, "planning"),
          );
          assert.strictEqual(children(yield* h.board, "deferred-boot").length, 2);
        }),
    );
  }),
);

it.effect("an approval a restart cut off after the step settled fires at boot", () =>
  Effect.gen(function* () {
    let seeded: BoardState | undefined;
    yield* withGovernor(splitFixture("deferred-missed"), (h) =>
      Effect.gen(function* () {
        yield* approvedDuringReview(h, "deferred-missed");
        seeded = yield* h.board;
      }),
    );
    // The step settled succeeded, and the stop landed before the approval fired.
    const board: BoardState = {
      ...seeded!,
      stepStates: (seeded!.stepStates ?? []).map((state) =>
        state.cardId === BoardCardId.make("deferred-missed")
          ? { ...state, status: "succeeded" as const }
          : state,
      ),
    };
    assert.isDefined(cardOf(board, "deferred-missed")?.pendingSplitApproval);
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const after = yield* h.board;
        assert.strictEqual(children(after, "deferred-missed").length, 2);
        assert.isUndefined(cardOf(after, "deferred-missed")?.pendingSplitApproval);
      }),
    );
  }),
);

it.effect("a re-delivered planning success fires an approval the first delivery missed", () =>
  withGovernor(splitFixture("deferred-redelivered"), (h) =>
    Effect.gen(function* () {
      yield* approvedDuringReview(h, "deferred-redelivered");
      const cardId = BoardCardId.make("deferred-redelivered");
      // The first delivery settled the step and stopped before the approval fired.
      yield* Ref.update(h.model, (model) => ({
        ...model,
        board: {
          ...model.board!,
          stepStates: (model.board!.stepStates ?? []).map((state) =>
            state.cardId === cardId ? { ...state, status: "succeeded" as const } : state,
          ),
        },
      }));
      yield* h.pumpDomain(stepCompleted(cardId, "succeeded", 4, "planning"));
      assert.strictEqual(children(yield* h.board, "deferred-redelivered").length, 2);
    }),
  ),
);

// T3O-150: a step parked by its own `blocked` report is left parked at its turn end, but a review
// policy that turn held back is still delivered there.
it.effect("Unattended turned on mid-turn reaches a step that then parked itself blocked", () =>
  withGovernor(fixture("blocked-handover"), (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("blocked-handover");
      yield* h.pumpDomain(cardMoved(planningCard("blocked-handover"), "sprint", "planning", 1));
      yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
      const running = boardCardStepState(yield* h.board, id)!;
      const threadId = running.threadId!;
      yield* setShell(h, threadId, aliveThread(threadId));
      const before = sends(yield* h.commands).length;

      const card = (yield* h.board).cards.find((candidate) => candidate.id === id)!;
      yield* h.pumpDomain(
        cardUpdated({ ...card, planReview: { enabled: true, rounds: 2, unattended: true } }, 4),
      );
      assert.strictEqual(sends(yield* h.commands).length, before, "mid-turn: held");

      yield* h.pumpDomain(
        stepCompleted(id, "blocked", 5, "planning", {
          threadId: ThreadId.make(threadId),
          completedAt: DateTime.formatIso(
            DateTime.add(DateTime.makeUnsafe(running.startedAt!), { seconds: 1 }),
          ),
        }),
      );
      assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");

      yield* setShell(h, threadId, fakeThreadState(threadId));
      yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-1"));
      const after = sends(yield* h.commands);
      assert.strictEqual(after.length, before + 1);
      assert.include(after.at(-1)?.text, "The review is now unattended");
      const state = boardCardStepState(yield* h.board, id)!;
      assert.strictEqual(state.status, "running");
      assert.include(state.planReviewPolicySent ?? "", "unattended=true");
    }),
  ),
);

it.effect("a suspended card is sent no policy; the lift delivers it once (T3O-159)", () =>
  withGovernor(fixture("suspended"), (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("suspended");
      yield* h.pumpDomain(cardMoved(planningCard("suspended"), "sprint", "planning", 1));
      yield* h.pumpDomain(reviewStarted(boardCardStepState(yield* h.board, id)!, 2, false));
      const threadId = boardCardStepState(yield* h.board, id)!.threadId!;
      yield* setShell(h, threadId, fakeThreadState(threadId, { awaitingUserInput: true }));
      yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-1"));
      assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");
      const answersOf = (commands: ReadonlyArray<HarnessCommand>) =>
        commands.filter((command) => command.type === "thread.answer-pending-input").length;
      const before = answersOf(yield* h.commands);

      // Eliminate lands, then the human hands the review over to run unattended.
      const card = (yield* h.board).cards.find((candidate) => candidate.id === id)!;
      const unattended: BoardCard = {
        ...card,
        planReview: { enabled: true, rounds: 2, unattended: true },
      };
      const suspended: BoardCard = {
        ...unattended,
        suspension: { kind: "eliminating", at: NOW, commitAt: FUTURE, resumeStep: false },
      };
      const write = (next: BoardCard) =>
        Ref.update(h.model, (current) => ({
          ...current,
          board: {
            ...current.board!,
            cards: current.board!.cards.map((entry) => (entry.id === id ? next : entry)),
          },
        }));
      yield* write(suspended);
      yield* h.pumpDomain({
        type: "board.card-updated",
        sequence: 4,
        payload: { cardId: id, card: suspended },
      } as unknown as HarnessEvent);
      assert.strictEqual(answersOf(yield* h.commands), before);
      assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");

      // Undo: the owed policy goes out once, and the step resumes.
      yield* write(unattended);
      yield* h.pumpDomain({
        type: "board.card-updated",
        sequence: 5,
        payload: {
          cardId: id,
          card: unattended,
          suspensionChange: { kind: "eliminating", change: "undone" },
        },
      } as unknown as HarnessEvent);
      assert.strictEqual(answersOf(yield* h.commands), before + 1);
      assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "running");
    }),
  ),
);
