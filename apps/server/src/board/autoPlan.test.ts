/**
 * Auto-planning through the live reactor. Alone, the plan waits at the human gate; with Auto
 * sign-off a single plan is approved (unclear decisions included), and Auto-build then builds it.
 * A split always waits for a human. A group's toggles reach children that set
 * none, and the card's current planning thread is steered, never replaced.
 */
import {
  BOARD_AUTO_PLAN_INSTRUCTION,
  BOARD_AUTO_PLAN_OFF_INSTRUCTION,
  boardAutoPlanInstruction,
  boardAutoPlanOffInstruction,
  ThreadId,
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  boardCardStepState,
  boardPlanId,
  type BoardCard,
  type BoardCardGroup,
  type BoardCardStepState,
  type BoardPlan,
  type BoardState,
  type BoardStepCompletion,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { BoardCommandInvariantError } from "./errors.ts";
import { ThreadCommandRefusedError, UNKNOWN_THREAD_STATE } from "./ThreadGateway.ts";
import type {
  BoardThreadState,
  LocalThreadGatewayShape,
  ThreadGatewayShape,
} from "./ThreadGateway.ts";
import { aliveThread, fakeThreadState } from "./threadGateway.testkit.ts";

import {
  cardMoved,
  cardStage,
  codexStep,
  makeBoardCard,
  NOW,
  setAutomation,
  settingsWith,
  stepCompleted,
  turnCompleted,
  turnInterruptRequested,
  userInputRequested,
  userInputResolved,
  withGovernor,
  type Harness,
  type HarnessCommand,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";

const PLANNING = String(BOARD_SEED_STAGE_IDS.planning);
const settings = settingsWith({
  building: [codexStep],
  planning: codexStep,
  // The real planning interview is human-in-the-loop.
  planningHumanInLoop: true,
  globalMaxConcurrent: 3,
});

const plan = (cardId: string, key: string, ordinal: number): BoardPlan => ({
  planId: boardPlanId(BoardCardId.make(cardId), key),
  cardId: BoardCardId.make(cardId),
  title: `Plan ${key}`,
  summary: key,
  dependsOn: [],
  ordinal,
  locked: false,
  createdAt: NOW,
  updatedAt: NOW,
});

/** Every planning gate on: the plan is approved and built when it arrives. */
const autoPlanBuild = {
  autoPlanSetting: true,
  autoSignOffSetting: true,
  autoBuildSetting: true,
} as const;

const planningCard = (id: string, overrides?: Partial<BoardCard>): BoardCard => ({
  ...makeBoardCard({ id, stage: "planning", orderKey: "m" }),
  ...overrides,
});

const cardOf = (cards: ReadonlyArray<BoardCard>, id: string) =>
  cards.find((candidate) => candidate.id === BoardCardId.make(id));

const autoPlanNotes = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.flatMap((command) =>
    command.type === "board.card.record-note" && command.kind === "card-auto-planned"
      ? [command.detail]
      : [],
  );

const priorPlanning = (cardId: string): BoardStepCompletion => ({
  cardId: BoardCardId.make(cardId),
  stepId: PLANNING,
  outcome: "succeeded",
  summary: "planned once already",
  payload: null,
  threadId: null,
  completedAt: NOW,
});

it.effect(
  "Auto-plan + Auto sign-off + Auto-build approves the plan, unclear decisions and all, and moves the card to Building",
  () => {
    const card = planningCard("auto", autoPlanBuild);
    return withGovernor(
      {
        board: { cards: [card], plans: [plan("auto", "one", 0)], nextCardNumberByProject: {} },
        settings,
      },
      ({ pumpDomain, board, commands }) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("auto");
          yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
          // Planning is forced human-in-the-loop, except for an auto-plan run.
          assert.isFalse(boardCardStepState(yield* board, id)?.humanInLoop);
          const spawn = (yield* commands).find((command) => command.type === "thread.spawn");
          assert.ok(spawn?.type === "thread.spawn");
          assert.include(spawn.text, boardAutoPlanInstruction(true));

          yield* pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));

          const after = yield* board;
          assert.strictEqual(cardStage(after, id), BOARD_SEED_STAGE_IDS.building);
          // The run record is spent by the move out of planning.
          assert.isString(cardOf(after.cards, "auto")?.autoPlan?.endedAt);
        }),
    );
  },
);

it.effect("Auto-plan alone plans unattended and leaves the plan at the approval gate", () => {
  const card = planningCard("gated", { autoPlanSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("gated", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("gated");
        yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
        assert.isFalse(boardCardStepState(yield* h.board, id)?.humanInLoop);
        const spawn = (yield* h.commands).find((command) => command.type === "thread.spawn");
        assert.ok(spawn?.type === "thread.spawn");
        assert.include(spawn.text, boardAutoPlanInstruction(false));

        yield* h.pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));
        const after = yield* h.board;
        // Not approved, and not auto-advanced either: the plan waits for a human.
        assert.strictEqual(cardStage(after, id), BOARD_SEED_STAGE_IDS.planning);
        assert.strictEqual(cardOf(after.cards, "gated")?.autoPlan?.endedAt, null);

        // Auto-build never approves a plan.
        yield* setAutomation(h, id, { autoBuild: true }, 3);
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.planning);

        // Turning Auto sign-off on is the approval, and Auto-build then builds it.
        yield* setAutomation(h, id, { autoSignOff: true }, 4);
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.building);
      }),
  );
});

it.effect("Auto-plan + Auto-build without Auto sign-off leaves the plan at the gate", () => {
  const card = planningCard("unsigned", { autoPlanSetting: true, autoBuildSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("unsigned", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("unsigned");
        yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const spawn = (yield* h.commands).find((command) => command.type === "thread.spawn");
        assert.ok(spawn?.type === "thread.spawn");
        assert.include(spawn.text, boardAutoPlanInstruction(false));

        yield* h.pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));
        const after = yield* h.board;
        assert.strictEqual(cardStage(after, id), BOARD_SEED_STAGE_IDS.planning);
        assert.strictEqual(cardOf(after.cards, "unsigned")?.autoPlan?.endedAt, null);
        assert.ok(
          autoPlanNotes(yield* h.commands).includes(
            "Auto-plan finished. The plan waits for your approval.",
          ),
        );
      }),
  );
});

it.effect("Auto sign-off without Auto-build approves the plan into Ready, where it waits", () => {
  const card = planningCard("signed", { autoPlanSetting: true, autoSignOffSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("signed", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("signed");
        yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const spawn = (yield* h.commands).find((command) => command.type === "thread.spawn");
        assert.ok(spawn?.type === "thread.spawn");
        assert.include(spawn.text, boardAutoPlanInstruction(true));

        yield* h.pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.ready);
        assert.ok(
          autoPlanNotes(yield* h.commands).includes(
            "Auto sign-off approved the plan. It waits in Ready for you to start it.",
          ),
        );
      }),
  );
});

it.effect("a planning run that was not unattended is never auto-approved", () => {
  const card = planningCard("attended");
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("attended", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("attended");
        yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
        yield* h.pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));
        // Planning is finished, so turning both on afterwards approves nothing.
        yield* setAutomation(h, id, { autoPlan: true, autoBuild: true }, 3);
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.planning);
      }),
  );
});

it.effect("steers a live planning thread and approves the plan it then proposes", () => {
  const card = planningCard("steer");
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("steer", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const { pumpDomain, board, commands } = h;
        const id = BoardCardId.make("steer");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const interview = boardCardStepState(yield* board, id);
        assert.isTrue(interview?.humanInLoop);
        assert.ok(interview?.threadId != null);

        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true, autoBuild: true }, 2);

        const sent = (yield* commands).filter((command) => command.type === "thread.send");
        assert.ok(
          sent.some(
            (command) =>
              command.type === "thread.send" &&
              command.threadId === interview.threadId &&
              command.text === boardAutoPlanInstruction(true),
          ),
        );
        const steered = yield* board;
        // Supervised as unattended from here on, on the same thread.
        assert.isFalse(boardCardStepState(steered, id)?.humanInLoop);
        assert.strictEqual(boardCardStepState(steered, id)?.threadId, interview.threadId);
        assert.strictEqual(cardOf(steered.cards, "steer")?.autoPlan?.endedAt, null);

        yield* pumpDomain(stepCompleted(id, "succeeded", 3, PLANNING));
        assert.strictEqual(cardStage(yield* board, id), BOARD_SEED_STAGE_IDS.building);
      }),
  );
});

it.effect("a suspended card's Auto-plan steer waits for the lift (T3O-159)", () => {
  const card = planningCard("held");
  return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("held");
      yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
      const threadId = boardCardStepState(yield* h.board, id)!.threadId!;
      // Waiting on a question, which the suspension leaves unpaused.
      yield* parkStep(h.model, id, "awaiting-input");
      yield* Ref.update(h.shells, (map) =>
        new Map(map).set(
          String(threadId),
          aliveThread(String(threadId), { awaitingUserInput: true }),
        ),
      );
      const suspension = {
        kind: "eliminating",
        at: NOW,
        commitAt: "2099-01-01T00:00:00.000Z",
        resumeStep: false,
      } as const;
      const edit = (change: (current: BoardCard) => BoardCard) =>
        Ref.update(h.model, (current) => ({
          ...current,
          board: {
            ...current.board!,
            cards: current.board!.cards.map((entry) => (entry.id === id ? change(entry) : entry)),
          },
        }));
      yield* edit((current) => ({ ...current, suspension }));
      yield* setAutomation(h, id, { autoPlan: true }, 2);
      const instructions = (commands: ReadonlyArray<HarnessCommand>) =>
        commands.filter(
          (command) =>
            (command.type === "thread.send" || command.type === "thread.answer-pending-input") &&
            command.threadId === threadId &&
            command.text === boardAutoPlanInstruction(false),
        );
      assert.lengthOf(instructions(yield* h.commands), 0);
      // Held, not refused: Auto-plan stays on, and the step keeps its stance until the steer runs.
      assert.strictEqual(cardOf((yield* h.board).cards, "held")?.autoPlan?.endedAt, null);
      assert.isTrue(boardCardStepState(yield* h.board, id)!.humanInLoop);

      yield* edit(({ suspension: _lifted, ...rest }) => rest);
      const lifted = cardOf((yield* h.board).cards, "held")!;
      yield* h.pumpDomain({
        type: "board.card-updated",
        sequence: 3,
        payload: {
          cardId: id,
          card: lifted,
          suspensionChange: { kind: "eliminating", change: "undone" },
        },
      } as unknown as HarnessEvent);
      // The whole steer runs on the lift: retuned, and the pending question answered, not talked over.
      const delivered = instructions(yield* h.commands);
      assert.deepStrictEqual(
        delivered.map((command) => command.type),
        ["thread.answer-pending-input"],
      );
      assert.isFalse(boardCardStepState(yield* h.board, id)!.humanInLoop);
    }),
  );
});

it.effect(
  "turning Auto-plan off mid-run hands planning back to the user on the same thread",
  () => {
    const card = planningCard("back", { autoPlanSetting: true });
    return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("back");
        yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const run = boardCardStepState(yield* h.board, id);
        assert.isFalse(run?.humanInLoop);

        yield* setAutomation(h, id, { autoPlan: false }, 2);
        const after = yield* h.board;
        assert.isTrue(boardCardStepState(after, id)?.humanInLoop);
        assert.strictEqual(boardCardStepState(after, id)?.threadId, run?.threadId);
        assert.isString(cardOf(after.cards, "back")?.autoPlan?.endedAt);
        assert.ok(
          (yield* h.commands).some(
            (command) =>
              command.type === "thread.send" &&
              command.text === BOARD_AUTO_PLAN_OFF_INSTRUCTION &&
              command.delivery === "steer",
          ),
        );
      }),
    );
  },
);

it.effect("a human pressing Stop on an unattended planning run turns Auto-plan off", () => {
  const card = planningCard("stopped", { autoPlanSetting: true });
  return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("stopped");
      yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
      const threadId = boardCardStepState(yield* h.board, id)!.threadId!;
      yield* h.pumpRuntime(turnInterruptRequested(threadId));
      const after = yield* h.board;
      assert.strictEqual(boardCardStepState(after, id)?.status, "paused");
      assert.isFalse(cardOf(after.cards, "stopped")?.autoPlanSetting);
      assert.isString(cardOf(after.cards, "stopped")?.autoPlan?.endedAt);
    }),
  );
});

it.effect("only a human's answer turns Auto-plan off; the board's own answer does not", () => {
  const card = planningCard("answered", { autoPlanSetting: true });
  return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
    Effect.gen(function* () {
      const id = BoardCardId.make("answered");
      yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
      const threadId = boardCardStepState(yield* h.board, id)!.threadId!;
      // Carried on the signal, so it holds across a restart that lost every
      // in-memory note of the board's answer.
      yield* h.pumpRuntime({ type: "input-resolved", threadId, answered: true, byBoard: true });
      assert.isTrue(cardOf((yield* h.board).cards, "answered")?.autoPlanSetting);
      yield* h.pumpRuntime(userInputResolved(threadId));
      assert.isFalse(cardOf((yield* h.board).cards, "answered")?.autoPlanSetting);
    }),
  );
});

it.effect(
  "without a live thread starts a fresh unattended planning run, even on a card planned before",
  () => {
    const card = planningCard("fresh");
    return withGovernor(
      {
        board: {
          cards: [card],
          stepCompletions: [priorPlanning("fresh")],
          nextCardNumberByProject: {},
        },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const { pumpDomain, board } = h;
          const id = BoardCardId.make("fresh");
          assert.strictEqual(boardCardStepState(yield* board, id), null);

          yield* setAutomation(h, id, { autoPlan: true }, 1);
          // The plan gate may start it directly (T3O-115); either way a fresh run is asked for.
          assert.ok(
            (yield* h.commands).some(
              (command) =>
                command.type === "board.card.start-stage-thread" ||
                command.type === "board.card.select-step",
            ),
          );

          // The harness does not loop the reactor's own events back into it,
          // so the start request it dispatched is delivered here.
          yield* pumpDomain({
            type: "board.card-stage-thread-requested",
            sequence: 1,
            payload: { cardId: id, stageId: BOARD_SEED_STAGE_IDS.planning },
          } as never);
          const state = boardCardStepState(yield* board, id);
          assert.isFalse(state?.humanInLoop);
          // A real planning prompt, not the empty re-entry conversation.
          assert.notStrictEqual(state?.prompt, "");
        }),
    );
  },
);

it.effect("leaves a card whose split is waiting for approval alone", () => {
  const card = planningCard("pending", {
    splitRationale: "Two parts that review separately and ship one at a time.",
  });
  return withGovernor(
    {
      board: {
        cards: [card],
        plans: [plan("pending", "a", 0), plan("pending", "b", 1)],
        nextCardNumberByProject: {},
      },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        yield* setAutomation(h, BoardCardId.make("pending"), { autoPlan: true }, 1);
        const after = yield* h.board;
        // Nothing is marked or steered: the split is the human's to approve.
        assert.strictEqual(cardOf(after.cards, "pending")?.autoPlan, undefined);
        assert.isFalse((yield* h.commands).some((command) => command.type === "thread.send"));
      }),
  );
});

/** A split card whose unattended run was stamped before it proposed — the
    fixture holds the plans from the start, and a pending split is never
    stamped afresh. */
const splitCard = (id: string, autoBuild: boolean) =>
  planningCard(id, {
    autoPlan: { requestedAt: NOW, endedAt: null },
    autoPlanSetting: true,
    autoBuildSetting: autoBuild ? true : null,
    splitRationale: "Two parts that review separately and ship one at a time.",
    // The agent recommends Auto-build off: the card's own toggle overrides it.
    splitRecommendation: { autoBuild: false, mergeTarget: "own" },
  });

const splitPlans = (id: string) => [plan(id, "a", 0), plan(id, "b", 1)];

it.effect("Auto sign-off approves a split with the parent's own toggles (T3O-115)", () => {
  const card = { ...splitCard("split", true), autoSignOffSetting: true };
  return withGovernor(
    {
      board: { cards: [card], plans: splitPlans("split"), nextCardNumberByProject: {} },
      settings,
    },
    ({ pumpDomain, board, commands }) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("split");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        yield* pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));

        const sent = yield* commands;
        const approval = sent.find((command) => command.type === "board.plans.approve");
        // The card's own Auto-build wins over the planner's recommendation; the merge target is
        // the planner's.
        assert.deepInclude(approval, {
          autoBuild: true,
          mergeTarget: "own",
          autoPlan: true,
          autoSignOff: true,
        });
        assert.ok(autoPlanNotes(sent).includes("Split auto-approved (Auto sign-off)."));
        const after = yield* board;
        const parent = cardOf(after.cards, "split");
        assert.strictEqual(after.cards.filter((c) => c.parentCardId === id).length, 2);
        assert.notStrictEqual(parent?.group, null);
        // Its planning is finished: the group waits in Ready, not Planning.
        assert.strictEqual(parent?.stage, BOARD_SEED_STAGE_IDS.ready);
      }),
  );
});

it.effect(
  "Auto sign-off arms Auto-merge children for an Auto-build Inherit split (T3O-154)",
  () => {
    const card = {
      ...splitCard("overnight", true),
      autoSignOffSetting: true,
      splitRecommendation: { autoBuild: true, mergeTarget: "inherit" as const },
    };
    return withGovernor(
      {
        board: { cards: [card], plans: splitPlans("overnight"), nextCardNumberByProject: {} },
        settings,
      },
      ({ pumpDomain, board, commands }) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("overnight");
          yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
          yield* pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));

          const approval = (yield* commands).find(
            (command) => command.type === "board.plans.approve",
          );
          assert.ok(approval !== undefined && !("autoMerge" in approval));
          const parent = cardOf((yield* board).cards, "overnight");
          assert.deepInclude(parent?.group, {
            target: "inherit",
            autoBuild: true,
            autoMerge: true,
          });
        }),
    );
  },
);

it.effect("an auto-plan-only split waits at the gate, unapproved", () => {
  const card = splitCard("epic", false);
  return withGovernor(
    {
      board: { cards: [card], plans: splitPlans("epic"), nextCardNumberByProject: {} },
      settings,
    },
    ({ pumpDomain, board, commands }) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("epic");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        yield* pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));

        const after = yield* board;
        const parent = cardOf(after.cards, "epic");
        assert.strictEqual(after.cards.filter((c) => c.parentCardId === id).length, 0);
        assert.strictEqual(parent?.group, null);
        assert.strictEqual(parent?.stage, BOARD_SEED_STAGE_IDS.planning);
        assert.ok(
          autoPlanNotes(yield* commands).includes(
            "Auto-plan finished. The proposed split waits for your approval.",
          ),
        );
      }),
  );
});

const autoPlanGroup: BoardCardGroup = {
  target: "inherit",
  autoBuild: false,
  autoMerge: false,
  autoPlan: true,
  autoSignOff: false,
  started: false,
  placed: BOARD_SEED_STAGE_IDS.planning,
  prevStage: null,
  heading: true,
  integrated: false,
};

it.effect("a group with auto-plan plans a child unattended and its plan waits for approval", () => {
  const group = planningCard("group", { group: autoPlanGroup });
  const child = planningCard("child", { parentCardId: BoardCardId.make("group") });
  return withGovernor(
    {
      board: {
        cards: [group, child],
        plans: [plan("child", "one", 0)],
        nextCardNumberByProject: {},
      },
      settings,
    },
    ({ pumpDomain, board }) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("child");
        yield* pumpDomain(cardMoved(child, "sprint", "planning", 1));
        const marked = yield* board;
        assert.strictEqual(cardOf(marked.cards, "child")?.autoPlan?.endedAt, null);
        assert.isFalse(boardCardStepState(marked, id)?.humanInLoop);

        yield* pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));
        assert.strictEqual(cardStage(yield* board, id), BOARD_SEED_STAGE_IDS.planning);
      }),
  );
});

it.effect(
  "a child outdented from an auto-plan group mid-run goes back to planning with you",
  () => {
    const group = planningCard("group", { group: autoPlanGroup });
    const child = planningCard("child", { parentCardId: BoardCardId.make("group") });
    return withGovernor(
      { board: { cards: [group, child], nextCardNumberByProject: {} }, settings },
      ({ pumpDomain, board, model }) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("child");
          yield* pumpDomain(cardMoved(child, "sprint", "planning", 1));
          assert.strictEqual(cardOf((yield* board).cards, "child")?.autoPlan?.endedAt, null);

          let outdented: BoardCard | undefined;
          yield* Ref.update(model, (current) => ({
            ...current,
            board: {
              ...current.board!,
              cards: current.board!.cards.map((card) => {
                if (card.id !== id) return card;
                outdented = { ...card, parentCardId: null };
                return outdented;
              }),
            },
          }));
          yield* pumpDomain({
            type: "board.card-updated",
            sequence: 2,
            payload: { cardId: id, card: outdented, regrouped: true },
          } as unknown as HarnessEvent);

          const after = yield* board;
          assert.isString(cardOf(after.cards, "child")?.autoPlan?.endedAt);
          assert.isTrue(boardCardStepState(after, id)?.humanInLoop);
        }),
    );
  },
);

it.effect("an unstarted group's sign-off approves a child's plan and builds it (T3O-115)", () => {
  const group = planningCard("group", {
    group: { ...autoPlanGroup, autoSignOff: true, autoBuild: true },
  });
  const child = planningCard("child", { parentCardId: BoardCardId.make("group") });
  return withGovernor(
    {
      board: {
        cards: [group, child],
        plans: [plan("child", "one", 0)],
        nextCardNumberByProject: {},
      },
      settings,
    },
    ({ pumpDomain, board }) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("child");
        yield* pumpDomain(cardMoved(child, "sprint", "planning", 1));
        yield* pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));
        // Signed off, then built by the inherited Auto-build: the group never had to start.
        assert.strictEqual(cardStage(yield* board, id), BOARD_SEED_STAGE_IDS.building);
      }),
  );
});

it.effect("a child created straight into an auto-plan group's Planning is auto-planned", () => {
  const group = planningCard("group", { group: autoPlanGroup });
  const child = planningCard("child", { parentCardId: BoardCardId.make("group") });
  return withGovernor(
    { board: { cards: [group, child], nextCardNumberByProject: {} }, settings },
    ({ pumpDomain, board }) =>
      Effect.gen(function* () {
        // The reactor re-reads the card, so the payload needs only its id.
        yield* pumpDomain({
          type: "board.card-created",
          sequence: 1,
          payload: { cardId: child.id },
        } as unknown as HarnessEvent);
        const after = yield* board;
        assert.strictEqual(cardOf(after.cards, "child")?.autoPlan?.endedAt, null);
        assert.isFalse(boardCardStepState(after, BoardCardId.make("child"))?.humanInLoop);
      }),
  );
});

it.effect("a child of a group without auto-plan keeps the planning interview", () => {
  const group = planningCard("plain", { group: { ...autoPlanGroup, autoPlan: false } });
  const child = planningCard("kid", { parentCardId: BoardCardId.make("plain") });
  return withGovernor(
    { board: { cards: [group, child], nextCardNumberByProject: {} }, settings },
    ({ pumpDomain, board }) =>
      Effect.gen(function* () {
        yield* pumpDomain(cardMoved(child, "sprint", "planning", 1));
        const after = yield* board;
        assert.strictEqual(cardOf(after.cards, "kid")?.autoPlan, undefined);
        assert.isTrue(boardCardStepState(after, BoardCardId.make("kid"))?.humanInLoop);
      }),
  );
});

it.effect("an auto-plan run that proposed nothing approves nothing and says so", () => {
  const card = planningCard("empty", autoPlanBuild);
  return withGovernor(
    { board: { cards: [card], nextCardNumberByProject: {} }, settings },
    ({ pumpDomain, board, commands }) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("empty");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        yield* pumpDomain(stepCompleted(id, "succeeded", 2, PLANNING));
        assert.strictEqual(cardStage(yield* board, id), BOARD_SEED_STAGE_IDS.planning);
        const note = (yield* commands).find(
          (command) =>
            command.type === "board.card.record-note" && command.kind === "card-auto-planned",
        );
        assert.ok(note !== undefined);
      }),
  );
});

/** The step event the decider emits once the reactor parks or settles a step;
    the harness does not loop it back, so a test delivers it with the live row. */
const stepEvent = (
  type: "board.card-step-awaiting-input",
  state: BoardCardStepState,
  sequence: number,
) => ({ type, sequence, payload: { cardId: state.cardId, state } }) as never;

it.effect("an auto-plan run parked on a human keeps Auto-plan and its run record (T3O-115)", () => {
  const card = planningCard("parked", autoPlanBuild);
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("parked", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const { pumpDomain, board } = h;
        const id = BoardCardId.make("parked");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        yield* pumpDomain(stepCompleted(id, "blocked", 2, PLANNING));
        const parked = boardCardStepState(yield* board, id);
        assert.strictEqual(parked?.status, "awaiting-input");
        yield* pumpDomain(stepEvent("board.card-step-awaiting-input", parked!, 3));

        // A park, pause or failure no longer disarms anything: the toggle is the automation.
        const after = yield* board;
        assert.strictEqual(cardOf(after.cards, "parked")?.autoPlan?.endedAt, null);
        assert.isTrue(cardOf(after.cards, "parked")?.autoPlanSetting);
        // Re-asserting it steers the same thread.
        yield* setAutomation(h, id, { autoPlan: true }, 4);
        const again = yield* board;
        assert.strictEqual(cardOf(again.cards, "parked")?.autoPlan?.endedAt, null);
        assert.strictEqual(boardCardStepState(again, id)?.threadId, parked?.threadId);
        assert.strictEqual(boardCardStepState(again, id)?.status, "running");
      }),
  );
});

/** Park the live planning step as `status`, the way a question, a Stop or an
    escalation leaves it. */
const parkStep = (
  model: Harness["model"],
  cardId: BoardCardId,
  status: "awaiting-input" | "paused" | "stalled",
) =>
  Ref.update(model, (current) => ({
    ...current,
    board: {
      ...current.board!,
      stepStates: (current.board!.stepStates ?? []).map((state) =>
        state.cardId === cardId
          ? {
              ...state,
              status,
              slotHeld: false,
              ...(status === "stalled" ? { stalledReason: "gave-up" as const, retryAt: null } : {}),
            }
          : state,
      ),
    },
  }));

it.effect.each(["awaiting-input", "paused", "stalled"] as const)(
  "a planning step that is %s is steered in place, never replaced",
  (status) => {
    const card = planningCard(`parked-${status}`);
    return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
      Effect.gen(function* () {
        const { pumpDomain, board, commands, model } = h;
        const id = BoardCardId.make(`parked-${status}`);
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const interview = boardCardStepState(yield* board, id);
        assert.ok(interview?.threadId != null);
        const threadId = interview.threadId;
        yield* parkStep(model, id, status);
        assert.strictEqual(boardCardStepState(yield* board, id)?.status, status);

        yield* setAutomation(h, id, { autoPlan: true }, 2);

        const calls = yield* commands;
        assert.isFalse(
          calls.some((command) => command.type === "board.card.start-stage-thread"),
          "no replacement planning run is started",
        );
        assert.isTrue(
          calls.some(
            (command) =>
              (command.type === "thread.send" || command.type === "thread.answer-pending-input") &&
              command.threadId === threadId &&
              command.text.includes(BOARD_AUTO_PLAN_INSTRUCTION),
          ),
          "the instruction goes to the current planning thread",
        );
        const after = yield* board;
        const link = cardOf(after.cards, `parked-${status}`)?.threadLinks.find(
          (candidate) => candidate.threadId === threadId,
        );
        assert.ok(link !== undefined);
        assert.strictEqual(link.tombstonedAt, null);
        const state = boardCardStepState(after, id);
        assert.strictEqual(state?.threadId, threadId);
        assert.strictEqual(state?.status, "running");
        assert.isFalse(state?.humanInLoop);
      }),
    );
  },
);

it.effect("a pending question is answered with the instruction instead of a new turn", () => {
  const card = planningCard("question");
  return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
    Effect.gen(function* () {
      const { pumpDomain, board, commands, model, shells } = h;
      const id = BoardCardId.make("question");
      yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
      const threadId = boardCardStepState(yield* board, id)!.threadId!;
      yield* parkStep(model, id, "awaiting-input");
      yield* Ref.update(shells, (map) =>
        new Map(map).set(
          String(threadId),
          aliveThread(String(threadId), { awaitingUserInput: true }),
        ),
      );

      yield* setAutomation(h, id, { autoPlan: true }, 2);
      const calls = yield* commands;
      const answered = calls.find((command) => command.type === "thread.answer-pending-input");
      assert.ok(answered?.type === "thread.answer-pending-input");
      assert.strictEqual(answered.text, boardAutoPlanInstruction(false));
      assert.isFalse(
        calls.some(
          (command) =>
            command.type === "thread.send" && command.text.includes(BOARD_AUTO_PLAN_INSTRUCTION),
        ),
        "the answer is the instruction; no second turn is queued behind it",
      );
      assert.strictEqual(boardCardStepState(yield* board, id)?.status, "running");
    }),
  );
});

it.effect("a steering turn that does not land ends the request and starts no new thread", () => {
  const card = planningCard("deaf");
  return withGovernor(
    {
      board: { cards: [card], nextCardNumberByProject: {} },
      settings,
      gateway: (local) => ({
        ...local,
        send: (input) =>
          input.text.includes(BOARD_AUTO_PLAN_INSTRUCTION)
            ? Effect.fail(
                new ThreadCommandRefusedError({
                  command: "send",
                  threadId: input.threadId,
                  detail: "The session is gone.",
                }),
              )
            : local.send(input),
      }),
    },
    (h) =>
      Effect.gen(function* () {
        const { pumpDomain, board, commands } = h;
        const id = BoardCardId.make("deaf");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const interview = boardCardStepState(yield* board, id);
        assert.strictEqual(interview?.status, "running");

        yield* setAutomation(h, id, { autoPlan: true }, 2);
        const calls = yield* commands;
        assert.isFalse(calls.some((command) => command.type === "board.card.start-stage-thread"));
        assert.strictEqual(
          calls.filter((command) => command.type === "thread.spawn").length,
          1,
          "only the original interview thread was ever spawned",
        );
        const after = yield* board;
        assert.isString(cardOf(after.cards, "deaf")?.autoPlan?.endedAt);
        // A machine failure: the toggle stays on.
        assert.isTrue(cardOf(after.cards, "deaf")?.autoPlanSetting);
        // The interview's stance is restored: nobody is driving it unattended.
        assert.isTrue(boardCardStepState(after, id)?.humanInLoop);
        assert.ok(
          calls.some(
            (command) =>
              command.type === "board.card.record-note" && command.kind === "card-auto-planned",
          ),
        );
      }),
  );
});

it.effect(
  "steering interrupts the in-flight interview turn, so its question does not end the request",
  () => {
    const card = planningCard("midturn");
    return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
      Effect.gen(function* () {
        const { pumpDomain, pumpRuntime, board, commands, shells } = h;
        const id = BoardCardId.make("midturn");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const interview = boardCardStepState(yield* board, id);
        assert.ok(interview?.threadId != null);
        const threadId = interview.threadId;
        yield* Ref.update(shells, (map) =>
          new Map(map).set(
            String(threadId),
            aliveThread(String(threadId), { activeTurnRef: "turn-interview" }),
          ),
        );

        yield* setAutomation(h, id, { autoPlan: true }, 2);
        const calls = yield* commands;
        const interrupted = calls.findIndex(
          (command) => command.type === "thread.interrupt" && command.threadId === threadId,
        );
        const steered = calls.findIndex(
          (command) =>
            command.type === "thread.send" && command.text.includes(BOARD_AUTO_PLAN_INSTRUCTION),
        );
        assert.isAtLeast(interrupted, 0);
        assert.isAbove(steered, interrupted);

        // The interrupted turn's own question, its interrupt and its end.
        yield* pumpRuntime(userInputRequested(threadId));
        yield* pumpRuntime(turnInterruptRequested(threadId));
        yield* Ref.update(shells, (map) =>
          new Map(map).set(
            String(threadId),
            aliveThread(String(threadId), { activeTurnRef: "turn-interview" }),
          ),
        );
        yield* pumpRuntime(turnCompleted(threadId, "turn-interview"));

        const after = yield* board;
        assert.strictEqual(boardCardStepState(after, id)?.status, "running");
        assert.isFalse(boardCardStepState(after, id)?.humanInLoop);
        assert.strictEqual(cardOf(after.cards, "midturn")?.autoPlan?.endedAt, null);
      }),
    );
  },
);

it.effect(
  "a steer behind an interview run that had already ended still parks on the steer turn's own question",
  () => {
    const card = planningCard("staleturn");
    return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
      Effect.gen(function* () {
        const { pumpDomain, pumpRuntime, board, shells } = h;
        const id = BoardCardId.make("staleturn");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const interview = boardCardStepState(yield* board, id);
        assert.ok(interview?.threadId != null);
        const threadId = interview.threadId;
        const showRun = (activeTurnRef: string | null) =>
          Ref.update(shells, (map) =>
            new Map(map).set(String(threadId), aliveThread(String(threadId), { activeTurnRef })),
          );
        // The interview run has ended, and its end has been read, but the
        // projection still names it when auto-plan looks.
        yield* showRun("turn-interview");
        yield* setAutomation(h, id, { autoPlan: true }, 2);

        // The steer turn runs and asks a question: that is a real park.
        yield* showRun("turn-steer");
        yield* pumpRuntime(userInputRequested(threadId));
        assert.strictEqual(boardCardStepState(yield* board, id)?.status, "awaiting-input");
      }),
    );
  },
);

it.effect(
  "the steer turn's own end is read, even when the interrupted run's end never arrives",
  () => {
    const card = planningCard("steerend");
    return withGovernor({ board: { cards: [card], nextCardNumberByProject: {} }, settings }, (h) =>
      Effect.gen(function* () {
        const { pumpDomain, pumpRuntime, board, shells } = h;
        const id = BoardCardId.make("steerend");
        yield* pumpDomain(cardMoved(card, "sprint", "planning", 1));
        const interview = boardCardStepState(yield* board, id);
        assert.ok(interview?.threadId != null);
        const threadId = interview.threadId;
        yield* Ref.update(shells, (map) =>
          new Map(map).set(
            String(threadId),
            aliveThread(String(threadId), { activeTurnRef: "turn-interview" }),
          ),
        );
        yield* setAutomation(h, id, { autoPlan: true }, 2);

        // The steer turn ends without completing the step: death detection runs.
        yield* Ref.update(shells, (map) =>
          new Map(map).set(
            String(threadId),
            aliveThread(String(threadId), { activeTurnRef: null }),
          ),
        );
        yield* pumpRuntime(turnCompleted(threadId, "turn-steer"));
        const after = boardCardStepState(yield* board, id);
        assert.strictEqual(after?.status, "stalled");
        assert.strictEqual(after?.stallCount, 1);
      }),
    );
  },
);

// ── Auto-plan after the agent marked planning finished (T3O-80) ──────

/** The test clock starts at the epoch, so the agent's first completion predates it and its
    second one follows the reopen stamp. */
const FIRST_FINISH = "1969-12-31T00:00:00.000Z";
const SECOND_FINISH = "1970-01-02T00:00:00.000Z";

const planningCompleted = (id: BoardCardId, sequence: number, completedAt: string) =>
  ({
    type: "board.card-step-completed",
    sequence,
    payload: {
      cardId: id,
      completion: {
        cardId: id,
        stepId: PLANNING,
        outcome: "succeeded",
        summary: "planned",
        payload: null,
        threadId: null,
        completedAt,
      },
    },
  }) as unknown as HarnessEvent;

/**
 * A card whose planning agent marked the step finished and kept working: the step is
 * `succeeded`, the card still in Planning, and the thread shell is whatever `shell` says.
 */
const finishedPlanning = (
  h: Harness,
  id: BoardCardId,
  card: BoardCard,
  shell: (threadId: string) => BoardThreadState,
) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
    const threadId = boardCardStepState(yield* h.board, id)!.threadId!;
    yield* Ref.update(h.shells, (shells) => new Map([...shells, [threadId, shell(threadId)]]));
    yield* h.pumpDomain(planningCompleted(id, 2, FIRST_FINISH));
    const finished = yield* h.board;
    assert.strictEqual(boardCardStepState(finished, id)?.status, "succeeded");
    assert.strictEqual(cardStage(finished, id), BOARD_SEED_STAGE_IDS.planning);
    return threadId;
  });

/** The agent finishing again, after the reopen. */
const completedAgain = (id: BoardCardId, sequence: number) =>
  planningCompleted(id, sequence, SECOND_FINISH);

const reopenedText = (autoSignOff: boolean) =>
  boardAutoPlanInstruction(autoSignOff, { reopened: true });

const sendsOf = (commands: ReadonlyArray<HarnessCommand>, text: string) =>
  commands.filter((command) => command.type === "thread.send" && command.text === text);

const answersOf = (commands: ReadonlyArray<HarnessCommand>, text: string) =>
  commands.filter(
    (command) => command.type === "thread.answer-pending-input" && command.text === text,
  );

it.effect(
  "Auto-plan turned on after planning was marked finished waits for the turn, then approves and builds",
  () => {
    const card = planningCard("late", { autoBuildSetting: true });
    return withGovernor(
      {
        board: { cards: [card], plans: [plan("late", "one", 0)], nextCardNumberByProject: {} },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("late");
          const threadId = yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));

          yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
          const reopened = yield* h.board;
          const state = boardCardStepState(reopened, id)!;
          assert.strictEqual(state.status, "running");
          assert.isString(state.reopenedAt);
          // The settle's park stamp does not ride a running step (the inbox's wait anchor).
          assert.isUndefined(state.parkedAt);
          assert.isUndefined(state.reopenedPromptAt);
          assert.isFalse(state.humanInLoop);
          assert.strictEqual(cardOf(reopened.cards, "late")?.autoPlan?.endedAt, null);
          // Nothing mid-turn: no send, no answer, no interrupt, and no approval yet.
          const midTurn = yield* h.commands;
          assert.isFalse(
            midTurn.some(
              (command) =>
                command.type === "thread.send" ||
                command.type === "thread.answer-pending-input" ||
                command.type === "thread.interrupt",
            ),
          );
          assert.strictEqual(cardStage(reopened, id), BOARD_SEED_STAGE_IDS.planning);

          // The turn ends without a completion: the reopened prompt is the nudge, sent once.
          yield* Ref.update(
            h.shells,
            (shells) => new Map([...shells, [threadId, fakeThreadState(threadId)]]),
          );
          yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-live"));
          assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 1);
          const delivered = boardCardStepState(yield* h.board, id)!;
          assert.strictEqual(delivered.status, "running");
          assert.isString(delivered.reopenedPromptAt);
          assert.strictEqual(delivered.stallCount, 0);

          // The agent finishes again: that is the real finish, approved and built.
          yield* h.pumpDomain(completedAgain(id, 4));
          assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.building);
        }),
    );
  },
);

it.effect("a reopened prompt whose send fails stays pending, so recovery sends it", () => {
  const card = planningCard("flaky", { autoBuildSetting: true });
  let failures = 1;
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("flaky", "one", 0)], nextCardNumberByProject: {} },
      settings,
      gateway: (local) => ({
        ...local,
        send: (input) => {
          if (input.text !== reopenedText(true) || failures === 0) return local.send(input);
          failures -= 1;
          return Effect.fail(
            new ThreadCommandRefusedError({
              command: "send",
              threadId: input.threadId,
              detail: "The worker dropped the send.",
            }),
          );
        },
      }),
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("flaky");
        const threadId = yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        yield* Ref.update(
          h.shells,
          (shells) => new Map([...shells, [threadId, fakeThreadState(threadId)]]),
        );

        // The turn-end handover's send fails; recovery, reached on the same turn end, retries it.
        yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-one"));
        assert.strictEqual(failures, 0);
        assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 1);
        assert.isString(boardCardStepState(yield* h.board, id)!.reopenedPromptAt);
      }),
  );
});

it.effect("a reopened step whose turn hits a usage limit parks with its prompt pending", () => {
  const card = planningCard("limited", { autoBuildSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("limited", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("limited");
        const threadId = yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        yield* Ref.update(
          h.shells,
          (shells) =>
            new Map([
              ...shells,
              [
                threadId,
                {
                  ...fakeThreadState(threadId),
                  usageLimit: {
                    resetAt: "1970-01-01T01:00:00.000Z",
                    message: "Usage limit reached.",
                    resumeArmed: false,
                  },
                },
              ],
            ]),
        );
        yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-limited"));
        assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 0);
        const parked = boardCardStepState(yield* h.board, id)!;
        assert.strictEqual(parked.stalledReason, "usage-limit");
        assert.isUndefined(parked.reopenedPromptAt);
      }),
  );
});

it.effect("a refused reopen says so on the card's rail", () => {
  const card = planningCard("refused", { autoBuildSetting: true });
  let beforeReopen: Effect.Effect<void> = Effect.void;
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("refused", "one", 0)], nextCardNumberByProject: {} },
      settings,
      gateway: (local) => ({
        ...local,
        pendingTurnStartAt: (threadId) =>
          Effect.suspend(() => {
            const hook = beforeReopen;
            beforeReopen = Effect.void;
            return hook;
          }).pipe(Effect.andThen(local.pendingTurnStartAt(threadId))),
      }),
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("refused");
        yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        // Another path marks the run between the reopen's reads and its dispatch.
        beforeReopen = Ref.update(h.model, (model) => ({
          ...model,
          board: {
            ...model.board!,
            cards: model.board!.cards.map((entry) =>
              entry.id === id
                ? { ...entry, autoPlan: { requestedAt: "1970-01-01T00:00:00.000Z", endedAt: null } }
                : entry,
            ),
          },
        }));
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        const notes = autoPlanNotes(yield* h.commands);
        assert.isTrue(
          notes.some((note) =>
            note.startsWith("Auto-plan is on, but planning could not be reopened"),
          ),
        );
        assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 0);
      }),
  );
});

it.effect("a re-completion in the same turn is approved with nothing sent", () => {
  const card = planningCard("quick", { autoBuildSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("quick", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("quick");
        yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        yield* h.pumpDomain(completedAgain(id, 4));
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.building);
        assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 0);
      }),
  );
});

it.effect("with Auto sign-off off the re-completed plan waits at the gate", () => {
  const card = planningCard("gate");
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("gate", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("gate");
        yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        yield* setAutomation(h, id, { autoPlan: true }, 3);
        yield* h.pumpDomain(completedAgain(id, 4));
        const after = yield* h.board;
        assert.strictEqual(cardStage(after, id), BOARD_SEED_STAGE_IDS.planning);
        assert.strictEqual(cardOf(after.cards, "gate")?.autoPlan?.endedAt, null);
      }),
  );
});

it.effect("a pending question is answered with the prompt at once, and not sent again", () => {
  const card = planningCard("asking", { autoBuildSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("asking", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("asking");
        const threadId = yield* finishedPlanning(h, id, card, (thread) =>
          aliveThread(thread, { awaitingUserInput: true }),
        );
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        assert.lengthOf(answersOf(yield* h.commands, reopenedText(true)), 1);
        const answered = boardCardStepState(yield* h.board, id)!;
        assert.isString(answered.reopenedPromptAt);

        yield* Ref.update(
          h.shells,
          (shells) => new Map([...shells, [threadId, fakeThreadState(threadId)]]),
        );
        yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-live"));
        assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 0);
      }),
  );
});

it.effect("a question before the reopened prompt is answered; a second one parks", () => {
  const card = planningCard("later", { autoBuildSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("later", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("later");
        const threadId = yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        yield* Ref.update(
          h.shells,
          (shells) =>
            new Map([...shells, [threadId, aliveThread(threadId, { awaitingUserInput: true })]]),
        );
        yield* h.pumpRuntime(userInputRequested(ThreadId.make(threadId)));
        assert.lengthOf(answersOf(yield* h.commands, reopenedText(true)), 1);
        const after = yield* h.board;
        assert.strictEqual(boardCardStepState(after, id)?.status, "running");
        assert.strictEqual(cardOf(after.cards, "later")?.autoPlan?.endedAt, null);

        // The prompt is out: asking again waits on a human instead of looping unattended.
        yield* h.pumpRuntime(userInputRequested(ThreadId.make(threadId)));
        assert.lengthOf(answersOf(yield* h.commands, reopenedText(true)), 1);
        assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "awaiting-input");
      }),
  );
});

it.effect("a reopen during a background wait gets its prompt after the check-ins, once", () => {
  const card = planningCard("bg");
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("bg", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("bg");
        const threadId = yield* finishedPlanning(h, id, card, (thread) =>
          fakeThreadState(thread, { backgroundWork: "working" }),
        );
        yield* setAutomation(h, id, { autoPlan: true }, 3);
        const state = boardCardStepState(yield* h.board, id)!;
        assert.strictEqual(state.status, "running");
        assert.isString(state.reopenedAt);

        // The turn ends waiting on its subagents and a check-in goes out: the prompt still waits.
        yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-bg"));
        yield* TestClock.adjust(Duration.minutes(30));
        yield* h.reactor.sweep;
        yield* h.reactor.drain;
        const checkedIn = yield* h.commands;
        assert.isTrue(
          checkedIn.some(
            (command) =>
              command.type === "thread.send" && command.text.includes("scheduled check-in"),
          ),
        );
        assert.lengthOf(sendsOf(checkedIn, reopenedText(false)), 0);

        // The background work is done: that turn end hands the prompt over, once.
        yield* Ref.update(
          h.shells,
          (shells) => new Map([...shells, [threadId, fakeThreadState(threadId)]]),
        );
        yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-done"));
        yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-after"));
        assert.lengthOf(sendsOf(yield* h.commands, reopenedText(false)), 1);
      }),
  );
});

it.effect("a finished thread keeps the setting, gets no prompt, and the plan waits", () => {
  const card = planningCard("done", { autoBuildSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("done", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("done");
        yield* finishedPlanning(h, id, card, (thread) => fakeThreadState(thread));
        const before = (yield* h.commands).length;
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        const after = yield* h.board;
        assert.strictEqual(boardCardStepState(after, id)?.status, "succeeded");
        assert.strictEqual(cardStage(after, id), BOARD_SEED_STAGE_IDS.planning);
        assert.isTrue(cardOf(after.cards, "done")?.autoPlanSetting);
        assert.isUndefined(cardOf(after.cards, "done")?.autoPlan);
        const issued = (yield* h.commands).slice(before);
        assert.isFalse(
          issued.some(
            (command) =>
              command.type === "thread.send" ||
              command.type === "thread.answer-pending-input" ||
              command.type === "board.card.mark-auto-plan",
          ),
        );
        assert.deepStrictEqual(autoPlanNotes(issued), [
          "Auto-plan is on, but planning had already finished, so nothing was sent. The plan waits for your approval.",
        ]);
      }),
  );
});

it.effect("an unreachable planning thread is left alone, not read as finished", () => {
  const card = planningCard("away", { autoBuildSetting: true });
  let unreachable = false;
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("away", "one", 0)], nextCardNumberByProject: {} },
      settings,
      gateway: (local) => ({
        ...local,
        threadState: (id) =>
          unreachable ? Effect.succeed(UNKNOWN_THREAD_STATE) : local.threadState(id),
      }),
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("away");
        yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        unreachable = true;
        const before = (yield* h.commands).length;
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        const after = yield* h.board;
        assert.strictEqual(boardCardStepState(after, id)?.status, "succeeded");
        assert.isTrue(cardOf(after.cards, "away")?.autoPlanSetting);
        const issued = (yield* h.commands).slice(before);
        assert.isFalse(
          issued.some(
            (command) =>
              command.type === "thread.send" ||
              command.type === "thread.interrupt" ||
              command.type === "board.card.mark-auto-plan",
          ),
        );
        assert.deepStrictEqual(autoPlanNotes(issued), [
          "Auto-plan is on, but the planning thread could not be reached, so nothing was changed. Turn Auto-plan off and on again once its machine is back.",
        ]);
      }),
  );
});

/** The policy an attended two-round review's agent was last told, from its round tool. */
const ATTENDED_POLICY = "rounds=2;unattended=false;split=false";

/** The review-policy steer telling the agent its review is now unattended. */
const NOW_UNATTENDED = "The review is now unattended";
const HUMAN_IS_BACK = "The human is back";

const sendsContaining = (commands: ReadonlyArray<HarnessCommand>, text: string) =>
  commands.filter((command) => command.type === "thread.send" && command.text.includes(text));

/** The production engine feeds the supervisor's own card edits back to it; the harness does not,
    so a test replays them, in order, to exercise their stance and policy arms. */
const loopBackCardUpdates = (h: Harness, from: number) =>
  Effect.gen(function* () {
    const events = (yield* h.decided).slice(from);
    for (const event of events) {
      if (event.type === "board.card-updated") yield* h.pumpDomain(event);
    }
    return (yield* h.decided).length;
  });

/** A late plan review reopening the finished step, as the decider records it. */
const lateReviewStarted = (state: BoardCardStepState, sequence: number) =>
  ({
    type: "board.plan-review-started",
    sequence,
    payload: {
      cardId: state.cardId,
      state: {
        ...state,
        status: "running",
        planReviewStartedAt: "1969-12-31T12:00:00.000Z",
        planReviewRounds: 2,
        planReviewPolicySent: ATTENDED_POLICY,
      },
    },
  }) as unknown as HarnessEvent;

const failingAnswer = (local: LocalThreadGatewayShape): ThreadGatewayShape => ({
  ...local,
  answerPendingInput: (input) =>
    Effect.fail(
      new ThreadCommandRefusedError({
        command: "answerPendingInput",
        threadId: input.threadId,
        detail: "The worker dropped the answer.",
      }),
    ),
});

it.effect(
  "Auto-plan turned on during a late plan review makes it unattended, no interrupt and no Auto-plan text (T3O-141)",
  () => {
    const card = planningCard("review", { autoBuildSetting: true });
    return withGovernor(
      {
        board: { cards: [card], plans: [plan("review", "one", 0)], nextCardNumberByProject: {} },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("review");
          const threadId = yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
          yield* h.pumpDomain(lateReviewStarted(boardCardStepState(yield* h.board, id)!, 3));
          assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "running");
          const decided = (yield* h.decided).length;

          yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 4);
          yield* loopBackCardUpdates(h, decided);
          const commands = yield* h.commands;
          assert.isFalse(commands.some((command) => command.type === "thread.interrupt"));
          assert.isFalse(commands.some((command) => command.type === "thread.send"));
          const marked = yield* h.board;
          assert.isUndefined(boardCardStepState(marked, id)?.reopenedAt);
          assert.isTrue(cardOf(marked.cards, "review")?.planReview?.unattended);
          assert.strictEqual(cardOf(marked.cards, "review")?.autoPlan?.endedAt, null);

          yield* Ref.update(
            h.shells,
            (shells) => new Map([...shells, [threadId, fakeThreadState(threadId)]]),
          );
          yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-live"));
          const ended = yield* h.commands;
          assert.lengthOf(sendsOf(ended, reopenedText(true)), 0);
          assert.lengthOf(sendsContaining(ended, BOARD_AUTO_PLAN_INSTRUCTION), 0);
          assert.lengthOf(sendsContaining(ended, NOW_UNATTENDED), 1);
          yield* h.pumpDomain(completedAgain(id, 5));
          assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.building);
        }),
    );
  },
);

it.effect("a reopen whose answer fails ends Auto-plan and settles the finish back", () => {
  const card = planningCard("lost", { autoBuildSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("lost", "one", 0)], nextCardNumberByProject: {} },
      settings,
      gateway: failingAnswer,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("lost");
        yield* finishedPlanning(h, id, card, (thread) =>
          aliveThread(thread, { awaitingUserInput: true }),
        );
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        const after = yield* h.board;
        assert.strictEqual(boardCardStepState(after, id)?.status, "succeeded");
        assert.isNotNull(cardOf(after.cards, "lost")?.autoPlan?.endedAt ?? null);
        assert.strictEqual(cardStage(after, id), BOARD_SEED_STAGE_IDS.planning);
      }),
  );
});

it.effect("a re-armed reopen whose answer fails keeps the step running with a human", () => {
  const card = planningCard("rearm", { autoBuildSetting: true });
  let failAnswers = false;
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("rearm", "one", 0)], nextCardNumberByProject: {} },
      settings,
      gateway: (local) => {
        const failing = failingAnswer(local);
        return {
          ...local,
          answerPendingInput: (input) =>
            failAnswers ? failing.answerPendingInput(input) : local.answerPendingInput(input),
        };
      },
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("rearm");
        const threadId = yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        yield* setAutomation(h, id, { autoPlan: false }, 4);
        yield* Ref.update(
          h.shells,
          (shells) =>
            new Map([...shells, [threadId, aliveThread(threadId, { awaitingUserInput: true })]]),
        );
        failAnswers = true;
        yield* setAutomation(h, id, { autoPlan: true }, 5);
        const after = yield* h.board;
        const state = boardCardStepState(after, id)!;
        assert.strictEqual(state.status, "running");
        assert.isTrue(state.humanInLoop);
        assert.isNotNull(cardOf(after.cards, "rearm")?.autoPlan?.endedAt ?? null);
      }),
  );
});

it.effect("the timeout sweep holds the reopened prompt while the turn is live", () => {
  const card = planningCard("sweep", { autoBuildSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("sweep", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("sweep");
        yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
        yield* TestClock.adjust(Duration.hours(6));
        yield* h.reactor.sweep;
        yield* h.reactor.drain;
        assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 0);
      }),
  );
});

it.effect("turning Auto-plan off while reopened sends the reopened off text", () => {
  const card = planningCard("off");
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("off", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("off");
        yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
        yield* setAutomation(h, id, { autoPlan: true }, 3);
        yield* setAutomation(h, id, { autoPlan: false }, 4);
        const offSends = sendsOf(
          yield* h.commands,
          boardAutoPlanOffInstruction({ reopened: true }),
        );
        assert.lengthOf(offSends, 1);
        // Queued, not steered: the reopened turn may be running plan-review subagents.
        assert.notStrictEqual(
          offSends[0]?.type === "thread.send" ? offSends[0].delivery : undefined,
          "steer",
        );
        assert.isTrue(boardCardStepState(yield* h.board, id)?.humanInLoop);
      }),
  );
});

it.effect(
  "turning Auto-plan on again while still reopened waits for the turn, no interrupt",
  () => {
    const card = planningCard("again", { autoBuildSetting: true });
    return withGovernor(
      {
        board: { cards: [card], plans: [plan("again", "one", 0)], nextCardNumberByProject: {} },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("again");
          const threadId = yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
          yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
          yield* setAutomation(h, id, { autoPlan: false }, 4);
          yield* setAutomation(h, id, { autoPlan: true }, 5);
          const commands = yield* h.commands;
          assert.isFalse(commands.some((command) => command.type === "thread.interrupt"));
          assert.lengthOf(sendsOf(commands, reopenedText(true)), 0);
          const state = boardCardStepState(yield* h.board, id)!;
          assert.strictEqual(state.status, "running");
          assert.isFalse(state.humanInLoop);

          yield* Ref.update(
            h.shells,
            (shells) => new Map([...shells, [threadId, fakeThreadState(threadId)]]),
          );
          yield* h.pumpRuntime(turnCompleted(ThreadId.make(threadId), "turn-live"));
          assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 1);
          yield* h.pumpDomain(completedAgain(id, 6));
          assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.building);
        }),
    );
  },
);

it.effect("a group turning Auto-plan on never reopens a child's finished planning", () => {
  const group = planningCard("grp", { group: { ...autoPlanGroup, autoPlan: false } });
  const child = planningCard("kid", { parentCardId: BoardCardId.make("grp") });
  return withGovernor(
    {
      board: { cards: [group, child], plans: [plan("kid", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("kid");
        yield* finishedPlanning(h, id, child, (thread) => aliveThread(thread));
        let updated: BoardCard | undefined;
        yield* Ref.update(h.model, (current) => ({
          ...current,
          board: {
            ...current.board!,
            cards: current.board!.cards.map((card) => {
              if (card.id !== BoardCardId.make("grp")) return card;
              updated = { ...card, group: { ...card.group!, autoPlan: true } };
              return updated;
            }),
          },
        }));
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 3,
          payload: { cardId: updated!.id, card: updated!, automationChanged: { group: true } },
        } as unknown as HarnessEvent);
        const after = yield* h.board;
        assert.strictEqual(boardCardStepState(after, id)?.status, "succeeded");
        assert.isUndefined(cardOf(after.cards, "kid")?.autoPlan);
      }),
  );
});

it.effect("boot reconcile hands a reopened step its prompt instead of settling it", () =>
  Effect.gen(function* () {
    const card = planningCard("boot", { autoBuildSetting: true });
    let seeded: { board: BoardState; threadId: string } | undefined;
    yield* withGovernor(
      {
        board: { cards: [card], plans: [plan("boot", "one", 0)], nextCardNumberByProject: {} },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("boot");
          const threadId = yield* finishedPlanning(h, id, card, (thread) => aliveThread(thread));
          yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 3);
          seeded = { board: yield* h.board, threadId };
        }),
    );
    const { board, threadId } = seeded!;
    // The server restarts while the reopened turn had ended undelivered.
    yield* withGovernor(
      {
        board,
        settings,
        initialShells: new Map([[threadId, fakeThreadState(threadId)]]),
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("boot");
          yield* h.reactor.drain;
          const after = yield* h.board;
          assert.strictEqual(boardCardStepState(after, id)?.status, "running");
          assert.strictEqual(cardStage(after, id), BOARD_SEED_STAGE_IDS.planning);
          assert.lengthOf(sendsOf(yield* h.commands, reopenedText(true)), 1);
        }),
    );
  }),
);

// ── Unattended plan review and the Sign-off gate (T3O-104) ─────────────

const unattendedReview = { enabled: true, rounds: 2, unattended: true } as const;

const toolReviewStarted = (state: BoardCardStepState, sequence: number): HarnessEvent =>
  ({
    type: "board.plan-review-started",
    sequence,
    payload: {
      cardId: state.cardId,
      state: { ...state, planReviewStartedAt: NOW, planReviewRounds: 2 },
    },
  }) as unknown as HarnessEvent;

/** A card reviewed unattended to completion: started by the tool, then finished. */
const reviewedUnattended = (h: Harness, id: BoardCardId, card: BoardCard) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
    yield* h.pumpDomain(toolReviewStarted(boardCardStepState(yield* h.board, id)!, 2));
    yield* h.pumpDomain(stepCompleted(id, "succeeded", 3, PLANNING));
  });

it.effect("an unattended review with Auto sign-off on approves its single plan", () => {
  const card = planningCard("reviewed", { planReview: unattendedReview, autoSignOffSetting: true });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("reviewed", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("reviewed");
        yield* reviewedUnattended(h, id, card);
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.ready);
      }),
  );
});

it.effect("an unattended review's plan waits without sign-off; turning it on approves", () => {
  const card = planningCard("waiting", { planReview: unattendedReview });
  return withGovernor(
    {
      board: { cards: [card], plans: [plan("waiting", "one", 0)], nextCardNumberByProject: {} },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("waiting");
        yield* reviewedUnattended(h, id, card);
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.planning);
        assert.ok(
          autoPlanNotes(yield* h.commands).includes(
            "Plan review finished. The plan waits for your approval.",
          ),
        );
        yield* setAutomation(h, id, { autoSignOff: true }, 4);
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.ready);
      }),
  );
});

it.effect("a refused approval after an unattended review leaves a note on the card", () => {
  const card = planningCard("refused-review", {
    planReview: unattendedReview,
    autoSignOffSetting: true,
  });
  let moveAttempts = 0;
  return withGovernor(
    {
      board: {
        cards: [card],
        plans: [plan("refused-review", "one", 0)],
        nextCardNumberByProject: {},
      },
      settings,
      onDispatch: (command) =>
        command.type === "board.card.move" && command.cardId === card.id
          ? (Effect.sync(() => moveAttempts++).pipe(
              Effect.andThen(
                Effect.fail(
                  new BoardCommandInvariantError({
                    commandType: command.type,
                    detail: "Ready is full.",
                  }),
                ),
              ),
            ) as unknown as Effect.Effect<void>)
          : Effect.void,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("refused-review");
        yield* reviewedUnattended(h, id, card);
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.planning);
        // T3o: the refusal is recorded once as the card's gate block, and the tick retries it
        // without writing it again (T3O-115).
        assert.deepStrictEqual(cardOf((yield* h.board).cards, "refused-review")?.gateBlock, {
          gate: "sign-off",
          reason: "move-refused",
          detail: "Ready is full.",
        });
        // Recording the block is the supervisor's own write: its event must not re-fire the gate.
        const recorded = (yield* h.decided).findLast(
          (event) =>
            event.type === "board.card-updated" && event.payload.card.gateBlock !== undefined,
        );
        assert.isDefined(recorded);
        const before = moveAttempts;
        if (recorded !== undefined) yield* h.pumpDomain(recorded);
        assert.strictEqual(moveAttempts, before);
        yield* h.reactor.startArmed;
        yield* h.reactor.startArmed;
        const blocks = (yield* h.commands).filter(
          (command) => command.type === "board.card.update" && command.gateBlock != null,
        );
        assert.lengthOf(blocks, 1);
      }),
  );
});

it.effect("an unattended review's split is approved by Auto sign-off once it finishes", () => {
  const card = planningCard("split-review", {
    planReview: unattendedReview,
    autoSignOffSetting: true,
  });
  return withGovernor(
    {
      board: {
        cards: [card],
        plans: [plan("split-review", "one", 0), plan("split-review", "two", 1)],
        nextCardNumberByProject: {},
      },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("split-review");
        yield* reviewedUnattended(h, id, card);
        assert.ok((yield* h.commands).some((command) => command.type === "board.plans.approve"));
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.ready);
      }),
  );
});

it.effect("an attended review is approved by Auto sign-off once it finishes (T3O-115)", () => {
  const card = planningCard("attended-review", {
    planReview: { enabled: true, rounds: 2 },
    autoSignOffSetting: true,
  });
  return withGovernor(
    {
      board: {
        cards: [card],
        plans: [plan("attended-review", "one", 0)],
        nextCardNumberByProject: {},
      },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("attended-review");
        yield* reviewedUnattended(h, id, card);
        assert.strictEqual(cardStage(yield* h.board, id), BOARD_SEED_STAGE_IDS.ready);
      }),
  );
});

// ── Auto-plan turned on while a plan review runs (T3O-141) ─────────────

/** An attended two-round review the agent started from its first complete-step: the step is
    still running, no success is recorded, and its thread is mid-turn running the reviewers. */
const reviewUnderway = (
  h: Harness,
  id: BoardCardId,
  card: BoardCard,
  options: { readonly done?: boolean; readonly activeTurnRef?: string | null } = {},
) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
    const state = boardCardStepState(yield* h.board, id)!;
    yield* h.pumpDomain({
      type: "board.plan-review-started",
      sequence: 2,
      payload: {
        cardId: state.cardId,
        state: {
          ...state,
          planReviewStartedAt: NOW,
          planReviewRounds: 2,
          planReviewPolicySent:
            card.planReview?.unattended === true
              ? "rounds=2;unattended=true;split=false"
              : ATTENDED_POLICY,
          ...(options.done === true ? { planReviewDoneAt: NOW } : {}),
        },
      },
    } as unknown as HarnessEvent);
    const threadId = state.threadId!;
    yield* Ref.update(
      h.shells,
      (shells) =>
        new Map([
          ...shells,
          [
            String(threadId),
            aliveThread(String(threadId), {
              activeTurnRef:
                options.activeTurnRef === undefined ? "turn-review" : options.activeTurnRef,
            }),
          ],
        ]),
    );
    assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "running");
    return threadId;
  });

const attendedReview = { enabled: true, rounds: 2 } as const;

const interruptsOrSends = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter(
    (command) =>
      command.type === "thread.interrupt" ||
      command.type === "thread.send" ||
      command.type === "thread.answer-pending-input",
  );

it.effect(
  "Auto-plan on mid-review makes the review unattended without interrupting it; off again sends nothing",
  () => {
    const card = planningCard("busy-review", { planReview: attendedReview });
    return withGovernor(
      {
        board: {
          cards: [card],
          plans: [plan("busy-review", "one", 0)],
          nextCardNumberByProject: {},
        },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("busy-review");
          const threadId = yield* reviewUnderway(h, id, card);
          assert.isTrue(boardCardStepState(yield* h.board, id)?.humanInLoop);
          let decided = (yield* h.decided).length;

          yield* setAutomation(h, id, { autoPlan: true }, 3);
          decided = yield* loopBackCardUpdates(h, decided);
          assert.deepStrictEqual(interruptsOrSends(yield* h.commands), []);
          const on = yield* h.board;
          assert.deepStrictEqual(cardOf(on.cards, "busy-review")?.planReview, {
            enabled: true,
            rounds: 2,
            unattended: true,
          });
          assert.strictEqual(cardOf(on.cards, "busy-review")?.autoPlan?.endedAt, null);
          assert.isFalse(boardCardStepState(on, id)?.humanInLoop);
          assert.include(
            autoPlanNotes(yield* h.commands),
            "Auto-plan is on: the plan review carries on, now unattended.",
          );

          // The turn ends: the review's own policy message goes out once, never the Auto-plan text.
          yield* Ref.update(
            h.shells,
            (shells) => new Map([...shells, [String(threadId), fakeThreadState(String(threadId))]]),
          );
          yield* h.pumpRuntime(turnCompleted(threadId, "turn-review"));
          const ended = yield* h.commands;
          assert.lengthOf(sendsContaining(ended, NOW_UNATTENDED), 1);
          assert.lengthOf(sendsContaining(ended, BOARD_AUTO_PLAN_INSTRUCTION), 0);
          assert.lengthOf(sendsContaining(ended, "Switching to unattended"), 0);

          const before = (yield* h.commands).length;
          yield* setAutomation(h, id, { autoPlan: false }, 4);
          yield* loopBackCardUpdates(h, decided);
          const off = (yield* h.commands).slice(before);
          assert.isFalse(off.some((command) => command.type === "thread.send"));
          const after = yield* h.board;
          assert.isTrue(cardOf(after.cards, "busy-review")?.planReview?.unattended);
          assert.isString(cardOf(after.cards, "busy-review")?.autoPlan?.endedAt);
          assert.isFalse(boardCardStepState(after, id)?.humanInLoop);
        }),
    );
  },
);

it.effect(
  "Auto-plan on while a finished review's agent is still summarising does not interrupt",
  () => {
    // The human raised the rounds after the review finished: that edit is the card's to keep.
    const card = planningCard("summarising", { planReview: { enabled: true, rounds: 3 } });
    return withGovernor(
      {
        board: {
          cards: [card],
          plans: [plan("summarising", "one", 0)],
          nextCardNumberByProject: {},
        },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("summarising");
          yield* reviewUnderway(h, id, card, { done: true });
          const decided = (yield* h.decided).length;
          yield* setAutomation(h, id, { autoPlan: true }, 3);
          yield* loopBackCardUpdates(h, decided);
          assert.deepStrictEqual(interruptsOrSends(yield* h.commands), []);
          assert.deepStrictEqual(cardOf((yield* h.board).cards, "summarising")?.planReview, {
            enabled: true,
            rounds: 3,
            unattended: true,
          });
        }),
    );
  },
);

it.effect(
  "Auto-plan on after a reviewed plan was marked finished reopens it with the reopened prompt",
  () => {
    const card = planningCard("reviewed", { planReview: attendedReview, autoBuildSetting: true });
    return withGovernor(
      {
        board: { cards: [card], plans: [plan("reviewed", "one", 0)], nextCardNumberByProject: {} },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("reviewed");
          yield* h.pumpDomain(cardMoved(card, "sprint", "planning", 1));
          const state = boardCardStepState(yield* h.board, id)!;
          const threadId = state.threadId!;
          // The review ran and finished before the agent completed the step.
          yield* h.pumpDomain({
            type: "board.plan-review-started",
            sequence: 2,
            payload: {
              cardId: id,
              state: {
                ...state,
                planReviewStartedAt: "1969-12-30T00:00:00.000Z",
                planReviewDoneAt: "1969-12-30T12:00:00.000Z",
                planReviewRounds: 2,
                planReviewPolicySent: ATTENDED_POLICY,
              },
            },
          } as unknown as HarnessEvent);
          yield* Ref.update(
            h.shells,
            (shells) => new Map([...shells, [String(threadId), aliveThread(String(threadId))]]),
          );
          yield* h.pumpDomain(planningCompleted(id, 3, FIRST_FINISH));
          assert.strictEqual(boardCardStepState(yield* h.board, id)?.status, "succeeded");

          const decided = (yield* h.decided).length;
          yield* setAutomation(h, id, { autoPlan: true, autoSignOff: true }, 4);
          yield* loopBackCardUpdates(h, decided);
          assert.isString(boardCardStepState(yield* h.board, id)?.reopenedAt);

          yield* Ref.update(
            h.shells,
            (shells) => new Map([...shells, [String(threadId), fakeThreadState(String(threadId))]]),
          );
          yield* h.pumpRuntime(turnCompleted(threadId, "turn-live"));
          // A later turn end without a completion: the finished review owes no policy message.
          yield* h.pumpRuntime(turnCompleted(threadId, "turn-later"));
          const commands = yield* h.commands;
          assert.lengthOf(sendsOf(commands, reopenedText(true)), 1);
          assert.lengthOf(sendsContaining(commands, NOW_UNATTENDED), 0);
        }),
    );
  },
);

it.effect("Auto-plan on during an already unattended review sends nothing at all", () => {
  const card = planningCard("quiet-review", { planReview: unattendedReview });
  return withGovernor(
    {
      board: {
        cards: [card],
        plans: [plan("quiet-review", "one", 0)],
        nextCardNumberByProject: {},
      },
      settings,
    },
    (h) =>
      Effect.gen(function* () {
        const id = BoardCardId.make("quiet-review");
        yield* reviewUnderway(h, id, card, { activeTurnRef: null });
        const decided = (yield* h.decided).length;
        yield* setAutomation(h, id, { autoPlan: true }, 3);
        yield* loopBackCardUpdates(h, decided);
        assert.deepStrictEqual(interruptsOrSends(yield* h.commands), []);
        assert.include(
          autoPlanNotes(yield* h.commands),
          "Auto-plan is on: the plan review carries on, already unattended.",
        );
        assert.isFalse(boardCardStepState(yield* h.board, id)?.humanInLoop);
      }),
  );
});

it.effect(
  "Unattended turned off while Auto-plan is on waits for Auto-plan to end before the human is back",
  () => {
    const card = planningCard("handback", { planReview: attendedReview });
    return withGovernor(
      {
        board: { cards: [card], plans: [plan("handback", "one", 0)], nextCardNumberByProject: {} },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          const id = BoardCardId.make("handback");
          yield* reviewUnderway(h, id, card, { activeTurnRef: null });
          let decided = (yield* h.decided).length;
          yield* setAutomation(h, id, { autoPlan: true }, 3);
          decided = yield* loopBackCardUpdates(h, decided);
          // Idle thread: the policy message goes out right away.
          assert.lengthOf(sendsContaining(yield* h.commands, NOW_UNATTENDED), 1);

          // The human turns the review's Unattended off while Auto-plan is still on.
          let attended: BoardCard | undefined;
          yield* Ref.update(h.model, (current) => ({
            ...current,
            board: {
              ...current.board!,
              cards: current.board!.cards.map((candidate) => {
                if (candidate.id !== id) return candidate;
                attended = { ...candidate, planReview: { ...attendedReview, unattended: false } };
                return attended;
              }),
            },
          }));
          yield* h.pumpDomain({
            type: "board.card-updated",
            sequence: 4,
            payload: { cardId: id, card: attended! },
          } as unknown as HarnessEvent);
          decided = (yield* h.decided).length;
          assert.lengthOf(sendsContaining(yield* h.commands, HUMAN_IS_BACK), 0);

          yield* setAutomation(h, id, { autoPlan: false }, 5);
          yield* loopBackCardUpdates(h, decided);
          const commands = yield* h.commands;
          assert.lengthOf(sendsContaining(commands, HUMAN_IS_BACK), 1);
          assert.lengthOf(sendsContaining(commands, "Switching"), 0);
          assert.lengthOf(sendsOf(commands, boardAutoPlanOffInstruction({ reopened: false })), 0);
          assert.isTrue(boardCardStepState(yield* h.board, id)?.humanInLoop);
        }),
    );
  },
);
