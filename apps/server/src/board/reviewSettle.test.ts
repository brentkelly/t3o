/**
 * T3O-151: the adjudicator settles a deadlocked review round by itself. Drives the assembled
 * reactor's tick (the gate sweep's certainty path) and the shared ruling function an agent's
 * `resolveStuckReview` reaches.
 */
import {
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  boardCardStepState,
  type BoardCard,
  type BoardCardReviewOverrides,
  type BoardCardStepState,
  type BoardStepCompletion,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { aliveThread } from "./threadGateway.testkit.ts";
import {
  NOW,
  codexStep,
  makeBoardCard,
  readyWorktree,
  settingsWith,
  withGovernor,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";

const cardId = BoardCardId.make("card-1");

const card = (overrides: Partial<BoardCardReviewOverrides> | null = null): BoardCard => ({
  ...makeBoardCard({
    id: "card-1",
    stage: String(BOARD_SEED_STAGE_IDS.review),
    orderKey: "m",
    worktree: readyWorktree("card-1"),
  }),
  reviewOverrides:
    overrides === null
      ? null
      : {
          rounds: null,
          stopAfterRound: null,
          roundModels: {},
          runThroughRound: null,
          carriedFindings: {},
          stuckWaivedThrough: null,
          roundModes: {},
          ...overrides,
        },
});

const settled = (stepId: string): BoardCardStepState => ({
  cardId,
  stepId,
  stepLabel: stepId,
  stageLabel: "Code review",
  attempt: 1,
  stallCount: 0,
  stageEntryRecoveries: 0,
  humanTurnAt: null,
  lastNudgeAt: null,
  baseTipAtRoundStart: "main",
  lastError: null,
  awaitingReason: "question" as const,
  stalledReason: "gave-up" as const,
  retryAt: null,
  prompt: "adjudicate it",
  providerInstanceId: codexStep.providerInstanceId,
  model: "gpt-5-codex",
  mode: "build" as const,
  runtimeMode: "auto" as const,
  humanInLoop: false,
  maxAttempts: 3,
  timeoutMs: 600_000,
  threadId: null,
  status: "succeeded" as const,
  slotHeld: false,
  forceStart: false,
  queuedBy: null,
  queuedDetail: null,
  startedAt: null,
  updatedAt: NOW,
});

const done = (stepId: string, payload: unknown): BoardStepCompletion => ({
  cardId,
  stepId,
  outcome: "succeeded",
  summary: stepId,
  payload: JSON.stringify(payload),
  threadId: null,
  completedAt: NOW,
});

/** A legacy round that ran every phase and continues. */
const ranOn = (round: number) => [
  done(`review@${round}`, {
    reviewedSha: "sha-reviewed",
    findings: [{ id: `r${round}`, severity: "critical", title: "Old", file: "a.ts", line: 1 }],
  }),
  done(`triage@${round}`, { fixedSha: "sha-reviewed", dispositions: [] }),
  done(`adjudicate@${round}`, { verdicts: [] }),
];

/** Round `round`: triage and the adjudicator still disagree after the second pass. */
const deadlocked = (round: number) => [
  ...Array.from({ length: round - 1 }, (_, index) => ranOn(index + 1)).flat(),
  done(`review@${round}`, {
    reviewedSha: "sha-reviewed",
    findings: [{ id: "f1", severity: "critical", title: "Broken", file: "a.ts", line: 2 }],
  }),
  done(`triage@${round}`, {
    fixedSha: "sha-reviewed",
    dispositions: [{ findingId: "f1", action: "rejected", note: "not a bug" }],
  }),
  done(`adjudicate@${round}`, {
    verdicts: [{ findingId: "f1", verdict: "rejection-unjustified", note: "it is" }],
    anotherRound: true,
  }),
  done(`retriage@${round}`, {
    fixedSha: "sha-reviewed",
    dispositions: [{ findingId: "f1", action: "rejected", note: "still not" }],
  }),
  done(`readjudicate@${round}`, {
    verdicts: [{ findingId: "f1", verdict: "rejection-unjustified", note: "still is" }],
    anotherRound: true,
  }),
];

const board = (input: {
  readonly round?: number;
  readonly overrides?: Partial<BoardCardReviewOverrides> | null;
  readonly disagreements?: "adjudicator" | "human";
  readonly rounds?: number;
}) => ({
  board: {
    cards: [card(input.overrides ?? null)],
    stepStates: [settled(`readjudicate@${input.round ?? 1}`)],
    stepCompletions: deadlocked(input.round ?? 1),
    nextCardNumberByProject: {},
  },
  settings: settingsWith({
    building: [codexStep],
    globalMaxConcurrent: 3,
    review: {
      ...(input.disagreements === undefined ? {} : { disagreements: input.disagreements }),
      ...(input.rounds === undefined ? {} : { rounds: input.rounds }),
    },
  }),
});

const cardOf = (state: { readonly cards: ReadonlyArray<BoardCard> }): BoardCard =>
  state.cards.find((candidate) => candidate.id === cardId)!;

const cardUpdated = (updated: BoardCard, sequence: number): HarnessEvent =>
  ({
    type: "board.card-updated",
    sequence,
    payload: { cardId: updated.id, card: updated },
  }) as unknown as HarnessEvent;

it.effect("a deadlocked round gets the adjudicator's Fix it on the tick, with no human", () =>
  withGovernor(board({}), ({ reactor, board: read, commands, pumpDomain }) =>
    Effect.gen(function* () {
      yield* reactor.tick;
      yield* reactor.drain;
      const overrides = cardOf(yield* read).reviewOverrides;
      assert.strictEqual(overrides?.stuckWaivedThrough, 1);
      assert.strictEqual(overrides?.runThroughRound, 2);
      const carried = overrides?.carriedFindings["2"];
      assert.strictEqual(carried?.ruling, "fix");
      assert.strictEqual(carried?.decidedBy, "adjudicator");
      assert.deepStrictEqual(
        carried?.findings.map((f) => f.findingId),
        ["carried:r1:f1"],
      );
      // The card stays in review: a ruling never moves it.
      assert.strictEqual(cardOf(yield* read).stage, String(BOARD_SEED_STAGE_IDS.review));

      const sent = yield* commands;
      const note = sent.find(
        (c) =>
          c.type === "board.card.record-note" &&
          (c as { kind?: string }).kind === "card-review-round-requested",
      ) as { detail?: string } | undefined;
      assert.strictEqual(
        note?.detail,
        "Triage and the adjudicator still disagreed on 1 finding in round 1; the adjudicator's ruling stands, so it is fixed in round 2.",
      );
      const decisions = sent.find((c) => c.type === "board.card.record-decisions") as
        | {
            decisions: ReadonlyArray<{ flag: string; decidedBy: string; decision: string }>;
            stepId: string | null;
          }
        | undefined;
      assert.strictEqual(decisions?.stepId, "readjudicate@1");
      assert.strictEqual(decisions?.decisions[0]?.flag, "important");
      assert.strictEqual(decisions?.decisions[0]?.decidedBy, "agent");
      // The gate's entry is the deadlock's only log entry, so it carries the adjudicator's reason.
      assert.match(decisions?.decisions[0]?.decision ?? "", /Broken \(a\.ts:2\) \(still is\)/);

      // The write's arrival runs round 2.
      yield* pumpDomain(cardUpdated(cardOf(yield* read), 20));
      assert.strictEqual(boardCardStepState(yield* read, cardId)?.stepId, "review@2");

      // A second tick finds nothing to settle.
      const before = (yield* commands).length;
      yield* reactor.tick;
      yield* reactor.drain;
      assert.isFalse(
        (yield* commands).slice(before).some((c) => c.type === "board.card.set-review-carry"),
      );
    }),
  ),
);

it.effect("the round's final completion settles the deadlock on the event, with no tick", () => {
  const stuck = deadlocked(1);
  const last = stuck.at(-1)!;
  const initial = board({});
  return withGovernor(
    {
      ...initial,
      board: {
        ...initial.board,
        stepStates: [
          {
            ...settled("readjudicate@1"),
            status: "running" as const,
            threadId: ThreadId.make("thread-readjudicate"),
          },
        ],
        stepCompletions: stuck.slice(0, -1),
      },
      // A live thread, so boot reconcile leaves the step to the completion event.
      initialShells: new Map([["thread-readjudicate", aliveThread("thread-readjudicate")]]),
    },
    ({ reactor, board: read, commands, pumpDomain }) =>
      Effect.gen(function* () {
        // Boot finishes first, so only the completion's event can settle the deadlock.
        yield* reactor.drain;
        assert.isFalse((yield* commands).some((c) => c.type === "board.card.set-review-carry"));
        yield* pumpDomain({
          type: "board.card-step-completed",
          sequence: 10,
          payload: { cardId, completion: last },
        } as unknown as HarnessEvent);
        yield* reactor.drain;
        const carry = (yield* commands).find((c) => c.type === "board.card.set-review-carry") as
          | { carry?: { round: number; entry: { decidedBy?: string } } }
          | undefined;
        assert.strictEqual(carry?.carry?.round, 2);
        assert.strictEqual(carry?.carry?.entry.decidedBy, "adjudicator");
        assert.strictEqual(
          cardOf(yield* read).reviewOverrides?.carriedFindings["2"]?.decidedBy,
          "adjudicator",
        );
      }),
  );
});

it.effect("with A human settling disagreements, the deadlock stays stuck", () =>
  withGovernor(board({ disagreements: "human" }), ({ reactor, board: read, commands }) =>
    Effect.gen(function* () {
      yield* reactor.tick;
      yield* reactor.drain;
      assert.strictEqual(cardOf(yield* read).reviewOverrides, null);
      assert.isFalse((yield* commands).some((c) => c.type === "board.card.set-review-carry"));
    }),
  ),
);

it.effect("a deadlock in the last budgeted round settles once", () =>
  withGovernor(board({ round: 2, rounds: 2 }), ({ reactor, board: read }) =>
    Effect.gen(function* () {
      yield* reactor.tick;
      yield* reactor.drain;
      assert.strictEqual(cardOf(yield* read).reviewOverrides?.runThroughRound, 3);
    }),
  ),
);

it.effect("a deadlock above the requested budget stays stuck", () =>
  withGovernor(board({ round: 2, rounds: 1 }), ({ reactor, board: read }) =>
    Effect.gen(function* () {
      yield* reactor.tick;
      yield* reactor.drain;
      assert.strictEqual(cardOf(yield* read).reviewOverrides, null);
    }),
  ),
);

it.effect("a pending Advance after this round is never overridden", () =>
  withGovernor(board({ overrides: { stopAfterRound: 1 } }), ({ reactor, board: read }) =>
    Effect.gen(function* () {
      yield* reactor.tick;
      yield* reactor.drain;
      const overrides = cardOf(yield* read).reviewOverrides;
      assert.strictEqual(overrides?.stopAfterRound, 1);
      assert.deepStrictEqual(overrides?.carriedFindings, {});
    }),
  ),
);

it.effect("an agent's ruling is carried as the agent's and logged", () =>
  withGovernor(board({ disagreements: "human" }), ({ reactor, board: read, commands }) =>
    Effect.gen(function* () {
      const result = yield* reactor.requestReviewRound(
        cardId,
        { ruling: "dismiss", note: "the owner says it is fine" },
        "agent",
      );
      yield* reactor.drain;
      assert.deepStrictEqual(result, { outcome: "started", round: 2 });
      const carried = cardOf(yield* read).reviewOverrides?.carriedFindings["2"];
      assert.strictEqual(carried?.ruling, "dismiss");
      assert.strictEqual(carried?.decidedBy, "agent");
      const sent = yield* commands;
      const note = sent.find(
        (c) =>
          c.type === "board.card.record-note" &&
          (c as { kind?: string }).kind === "card-review-round-requested",
      ) as { detail?: string } | undefined;
      assert.strictEqual(
        note?.detail,
        "An agent ruled the 1 finding stuck in round 1 not issues and started round 2: the owner says it is fine",
      );
      assert.isTrue(sent.some((c) => c.type === "board.card.record-decisions"));
    }),
  ),
);

it.effect("a human's ruling writes no decidedBy and no decision entry", () =>
  withGovernor(board({ disagreements: "human" }), ({ reactor, board: read, commands }) =>
    Effect.gen(function* () {
      yield* reactor.requestReviewRound(cardId, { ruling: "fix", note: null });
      yield* reactor.drain;
      const carried = cardOf(yield* read).reviewOverrides?.carriedFindings["2"];
      assert.strictEqual(carried?.decidedBy, undefined);
      assert.isFalse((yield* commands).some((c) => c.type === "board.card.record-decisions"));
    }),
  ),
);
