/**
 * Auto-merge through the live reactor and the stateful engine double, which
 * decides every command with the production decider. The sweep runs through
 * the reactor's `fireAutoMerges` hook and rungs come due via `TestClock`.
 */
import {
  BOARD_CHECKS_FIX_STEP_LABEL,
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  defaultBoardCardGroup,
  emptyBoardCardMergeStay,
  EMPTY_BOARD_STATE,
  ProviderInstanceId,
  ThreadId,
  type BoardCard,
  type BoardCardAutoMergeHold,
  type BoardCardPullRequest,
  type BoardCardStepState,
  type BoardState,
  type VcsStatusChangeRequest,
} from "@t3tools/contracts";

import type { BoardMergeState } from "./boardMergeState.ts";
import { assert, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import {
  cardAutoMergeUpdated,
  cardMoved,
  codexStep,
  makeBoardCard,
  NOW,
  readyWorktree,
  settingsWith,
  withGovernor,
  type Harness,
  type HarnessCommand,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";
import { fakeThreadState } from "./threadGateway.testkit.ts";

/** Enough to clear the ladder's first rung (3 minutes) past its ±60s jitter,
    and not enough to reach the second. The rung is DELIVERED by the existing
    30s supervisor tick, so advancing the clock is the whole of the drive. */
const RUNG_ONE = Duration.minutes(4);

const READY = String(BOARD_SEED_STAGE_IDS.ready);
const REVIEW = String(BOARD_SEED_STAGE_IDS.review);
const BUILDING = String(BOARD_SEED_STAGE_IDS.building);
const MERGE = String(BOARD_SEED_STAGE_IDS.merge);
const DONE = String(BOARD_SEED_STAGE_IDS.done);

const openPr: VcsStatusChangeRequest = {
  number: 284,
  title: "Services index page",
  url: "https://example.test/pull/284",
  baseRef: "main",
  headRef: "board/card-one",
  state: "open",
};

/** A top-level card sitting at the merge stage with a ready worktree. */
const cardAtMerge = (input: { readonly autoMerge?: boolean; readonly id?: string } = {}) =>
  makeBoardCard({
    id: input.id ?? "card-one",
    stage: MERGE,
    orderKey: "m",
    worktree: readyWorktree(input.id ?? "card-one"),
    ...(input.autoMerge === undefined ? {} : { autoMerge: input.autoMerge }),
  });

const probe = (input: {
  readonly passed?: number;
  readonly pending?: number;
  readonly failed?: number;
  readonly mergeable?: "mergeable" | "blocked" | "unknown";
  readonly blockedReason?: BoardMergeState["blockedReason"];
  readonly headSha?: string;
  readonly updateRequired?: boolean;
}): BoardMergeState => {
  const passed = input.passed ?? 0;
  const pending = input.pending ?? 0;
  const failed = input.failed ?? 0;
  return {
    mergeable: input.mergeable ?? "blocked",
    blockedReason: input.blockedReason ?? null,
    checks: {
      total: passed + pending + failed,
      passed,
      pending,
      failed,
      failing: failed > 0 ? ["ci/test"] : [],
      running: pending > 0 ? ["ci/build"] : [],
    },
    headSha: input.headSha ?? "sha-one",
    checksUnread: false,
    ...(input.updateRequired === undefined ? {} : { updateRequired: input.updateRequired }),
  };
};

/** A converged review round's settled step, carrying the tip its round
    started from. Recorded anywhere but "main" — which is what
    the harness's git stub answers — it is STALE. */
const settledReviewStep = (tip: string): BoardCardStepState => ({
  cardId: BoardCardId.make("card-one"),
  stepId: "review@1",
  stepLabel: "Review · round 1",
  stageLabel: "Code review",
  attempt: 1,
  stallCount: 0,
  stageEntryRecoveries: 0,
  humanTurnAt: null,
  lastNudgeAt: null,
  baseTipAtRoundStart: tip,
  lastError: null,
  awaitingReason: "question" as const,
  stalledReason: "gave-up" as const,
  retryAt: null,
  prompt: "review it",
  providerInstanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-codex",
  mode: "build",
  runtimeMode: "auto",
  humanInLoop: false,
  maxAttempts: 3,
  timeoutMs: 600_000,
  threadId: null,
  status: "succeeded",
  slotHeld: false,
  forceStart: false,
  queuedBy: null,
  queuedDetail: null,
  startedAt: null,
  updatedAt: NOW,
});

/** That round's recorded completion, so a re-entry into review plans the sync
    step rather than re-running round 1. */
const convergedRound = {
  cardId: BoardCardId.make("card-one"),
  stepId: "review@1",
  outcome: "succeeded",
  summary: "clean",
  payload: JSON.stringify({ reviewedSha: "sha-reviewed", findings: [] }),
  threadId: null,
  completedAt: NOW,
} as const;

const setup = (input: {
  readonly cards: ReadonlyArray<BoardCard>;
  readonly boardWideAutoMerge?: boolean;
  readonly mergeFailure?: string;
  readonly mergeOutcomes?: ReadonlyArray<string | null>;
  readonly mergeState?: BoardMergeState;
  readonly mergeRefusal?: "host" | "blocked" | "unavailable";
}) => ({
  board: { cards: input.cards, nextCardNumberByProject: {} },
  settings: settingsWith({
    building: [codexStep],
    globalMaxConcurrent: 3,
    ...(input.boardWideAutoMerge === undefined
      ? {}
      : { merge: { autoMerge: input.boardWideAutoMerge } }),
  }),
  pullRequest: openPr,
  ...(input.mergeFailure === undefined ? {} : { mergeFailure: input.mergeFailure }),
  ...(input.mergeOutcomes === undefined ? {} : { mergeOutcomes: input.mergeOutcomes }),
  ...(input.mergeState === undefined ? {} : { mergeState: input.mergeState }),
  ...(input.mergeRefusal === undefined ? {} : { mergeRefusal: input.mergeRefusal }),
});

/** A pull request link the forge reports merged. */
const mergedLink: BoardCardPullRequest = {
  number: 284,
  url: "https://example.test/pull/284",
  state: "merged",
  title: "Services index page",
  headBranch: "board/card-one",
  baseRef: "main",
  closedAt: NOW,
  checkedAt: NOW,
};

/** The same pull request, open. */
const openLink: BoardCardPullRequest = { ...mergedLink, state: "open", closedAt: null };

/** A stopped ladder: only a human or someone else's push revives it. */
const hardHold = (patch: Partial<BoardCardAutoMergeHold> = {}): BoardCardAutoMergeHold => ({
  reason: "Required status check 'test' has not passed.",
  classification: "soft",
  detail: null,
  attempt: 8,
  heldSince: NOW,
  retryAt: null,
  headSha: "sha-one",
  ...patch,
});

const holdOf = (board: BoardState, id = "card-one"): BoardCardAutoMergeHold | null =>
  board.cards.find((card) => card.id === BoardCardId.make(id))?.autoMergeHold ?? null;

const stageOf = (board: BoardState, id = "card-one"): string | null =>
  String(board.cards.find((card) => card.id === BoardCardId.make(id))?.stage ?? "") || null;

const mergeRefusedNotes = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter(
    (command) => command.type === "board.card.record-note" && command.kind === "card-merge-refused",
  );

// ── Arming ────────────────────────────────────────────────────────────────

it.effect("merges a per-card-armed card on its ordinary arrival at the merge stage", () =>
  withGovernor(setup({ cards: [cardAtMerge({ autoMerge: true })] }), (h) =>
    Effect.gen(function* () {
      yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
      // The happy path costs ONE forge call: the probe is only ever asked
      // after a refusal.
      assert.deepStrictEqual(yield* h.mergeStateProbes, []);
    }),
  ),
);

it.effect("leaves an UNARMED card parked for a human click", () =>
  withGovernor(setup({ cards: [cardAtMerge()] }), (h) =>
    Effect.gen(function* () {
      yield* h.pumpDomain(cardMoved(cardAtMerge(), REVIEW, MERGE, 1));
      assert.deepStrictEqual(yield* h.mergeAttempts, []);
      assert.strictEqual(stageOf(yield* h.board), MERGE);
    }),
  ),
);

it.effect("merges an unflagged card when the BOARD-WIDE setting is on", () =>
  withGovernor(setup({ cards: [cardAtMerge()], boardWideAutoMerge: true }), (h) =>
    Effect.gen(function* () {
      yield* h.pumpDomain(cardMoved(cardAtMerge(), REVIEW, MERGE, 1));
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
    }),
  ),
);

it.effect("a card already waiting when the board-wide setting is on merges on the boot pass", () =>
  withGovernor(setup({ cards: [cardAtMerge()], boardWideAutoMerge: true }), (h) =>
    Effect.gen(function* () {
      // T3o: no arrival event at all. The merge gate asks the same question of the card at rest
      // that the arrival would have, so a restart or a toggle turned on late costs one pass
      // (T3O-116).
      yield* h.reactor.drain;
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
    }),
  ),
);

it.effect("merges a card DRAGGED non-adjacently onto the merge stage (T3O-116)", () =>
  withGovernor(setup({ cards: [cardAtMerge()], boardWideAutoMerge: true }), (h) =>
    Effect.gen(function* () {
      // T3o: the contract merges every card that reaches Ready for merge with Auto-merge on,
      // however it got there; the gate cannot tell a drag from a review round.
      yield* h.pumpDomain(cardMoved(cardAtMerge(), BUILDING, MERGE, 1));
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
    }),
  ),
);

it.effect("a card pulled BACK out of Done whose pull request merged goes straight back", () =>
  withGovernor(
    {
      ...setup({ cards: [{ ...cardAtMerge({ autoMerge: true }), pullRequest: mergedLink }] }),
      pullRequest: { ...openPr, state: "merged" },
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(
          cardMoved(
            { ...cardAtMerge({ autoMerge: true }), pullRequest: mergedLink },
            DONE,
            MERGE,
            1,
          ),
        );
        // Merged is merged: never merged again, and the card does not sit in Ready for merge.
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  ),
);

it.effect("merges IMMEDIATELY when the arm is toggled on for a card already parked (D3)", () =>
  withGovernor(setup({ cards: [cardAtMerge()] }), (h) =>
    Effect.gen(function* () {
      // Morally identical to clicking Merge. A control that visibly does
      // nothing to the card in front of you is the complaint this fixes — and
      // it deliberately bypasses the adjacency guard, because a human pointing
      // at one card is not a blanket policy.
      yield* h.pumpDomain(cardAutoMergeUpdated(cardAtMerge(), true, 1));
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
    }),
  ),
);

it.effect("does not merge on an unrelated edit to an armed card that is HELD", () =>
  withGovernor(
    setup({ cards: [{ ...cardAtMerge({ autoMerge: true }), autoMergeHold: hardHold() }] }),
    (h) =>
      Effect.gen(function* () {
        // T3o: an armed card resting with no hold is the merge gate's on the next pass anyway
        // (T3O-116); what an edit must never do is jump a hold the ladder put there.
        const card = { ...cardAtMerge({ autoMerge: true }), autoMergeHold: hardHold() };
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 1,
          payload: { cardId: card.id, card: { ...card, title: "Renamed" } },
        } as never);
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
      }),
  ),
);

it.effect("skips a BLOCKED card silently — no attempt, no rung, no hold (D8)", () =>
  withGovernor(
    setup({
      cards: [
        {
          ...cardAtMerge({ autoMerge: true }),
          blocked: true,
          dependsOn: [BoardCardId.make("dep")],
        },
        makeBoardCard({ id: "dep", stage: BUILDING, orderKey: "b" }),
      ],
    }),
    (h) =>
      Effect.gen(function* () {
        const card = {
          ...cardAtMerge({ autoMerge: true }),
          blocked: true,
          dependsOn: [BoardCardId.make("dep")],
        };
        yield* h.pumpDomain(cardMoved(card, REVIEW, MERGE, 1));
        // The card already wears the amber blocked callout naming the unmet
        // dependency; a second amber pill making a different claim about the
        // same card is worse than nothing.
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        assert.strictEqual(holdOf(yield* h.board), null);
      }),
  ),
);

// ── The ladder ────────────────────────────────────────────────────────────

it.effect("holds soft on a pending check and merges on the rung where the forge accepts", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      // Refused twice, then accepted.
      mergeOutcomes: ["Required status check 'test' has not passed.", "Still not passed."],
      mergeState: probe({ passed: 3, pending: 2 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        const first = holdOf(yield* h.board);
        assert.strictEqual(first?.classification, "soft");
        assert.strictEqual(first?.attempt, 1);
        assert.strictEqual(first?.detail, "3 of 5 checks green · ci/build still running");
        assert.notStrictEqual(first?.retryAt, null);
        assert.strictEqual(stageOf(yield* h.board), MERGE);

        // Rung one is three minutes out (jittered by up to a minute), and it
        // is DELIVERED by the existing 30s supervisor tick — no new fiber, and
        // no hook a test has to call that production does not.
        yield* h.reactor.fireAutoMerges;
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 1);

        yield* TestClock.adjust(RUNG_ONE);
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 2);
        const second = holdOf(yield* h.board);
        assert.strictEqual(second?.attempt, 2);
        // The clock measures the WHOLE wait, not the time since the last try.
        assert.strictEqual(second?.heldSince, first?.heldSince);

        yield* TestClock.adjust(RUNG_ONE);
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 3);
        assert.strictEqual(stageOf(yield* h.board), DONE);
        // The hold is cleared by the merge that landed: a hold about a merge
        // that already happened is a stale label.
        assert.strictEqual(holdOf(yield* h.board), null);
      }),
  ),
);

/** The CI fix running on the merge stage — the state its completion arrives
    in. The step id IS the stage id, as for the conflict fix. */
const runningChecksFix = (): BoardCardStepState => ({
  ...settledReviewStep("main"),
  stepId: MERGE,
  stepLabel: BOARD_CHECKS_FIX_STEP_LABEL,
  stageLabel: "Ready for merge",
  baseTipAtRoundStart: null,
  prompt: "fix the CI",
  threadId: ThreadId.make("thread-ci"),
  status: "running",
  slotHeld: true,
  startedAt: NOW,
});

const checksFixCompleted = (sequence: number): HarnessEvent =>
  ({
    type: "board.card-step-completed",
    sequence,
    payload: {
      cardId: BoardCardId.make("card-one"),
      completion: {
        cardId: BoardCardId.make("card-one"),
        stepId: MERGE,
        outcome: "succeeded",
        summary: "fixed the failing test",
        payload: null,
        threadId: ThreadId.make("thread-ci"),
        completedAt: NOW,
      },
    },
  }) as unknown as HarnessEvent;

it.effect("a failed required check starts ONE CI fix, then stops the ladder (T3O-12, D6)", () =>
  withGovernor(
    {
      ...setup({
        cards: [cardAtMerge({ autoMerge: true })],
        mergeFailure: "Required status check 'test' is failing.",
        mergeState: probe({ passed: 3, failed: 1 }),
      }),
      initialShells: new Map([
        ["thread-ci", fakeThreadState("thread-ci", { sessionStatus: "none" })],
      ]),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        // More CI will not happen without a new commit, so the board writes
        // one: a CI-fix step on the merge stage, not a rung on the ladder.
        assert.strictEqual(holdOf(yield* h.board), null);
        const started = (yield* h.commands).filter(
          (command) => command.type === "board.card.start-stage-thread",
        );
        assert.strictEqual(started.length, 1);

        // The fix runs and reports success; its re-attempt finds the checks
        // STILL failing. That is the hard stop the ladder always made it.
        yield* Ref.update(h.model, (model) => ({
          ...model,
          board: { ...(model.board ?? EMPTY_BOARD_STATE), stepStates: [runningChecksFix()] },
        }));
        yield* h.pumpDomain(checksFixCompleted(2));
        assert.strictEqual((yield* h.mergeAttempts).length, 2);
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.classification, "checks-failed");
        assert.strictEqual(hold?.retryAt, null);
        // No second fix, and nothing polls again however far the clock runs.
        yield* TestClock.adjust(Duration.hours(4));
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 2);
        assert.strictEqual(
          (yield* h.commands).filter((command) => command.type === "board.card.start-stage-thread")
            .length,
          1,
        );
        // One rail row, at the moment the ladder actually stopped.
        assert.strictEqual(mergeRefusedNotes(yield* h.commands).length, 1);
      }),
  ),
);

it.effect("an UNARMED card's CI fix waits for the checks its push re-ran, then merges", () => {
  // The fix's push turns the failed check into a pending one.
  let checks = probe({ passed: 3, failed: 1 });
  return withGovernor(
    {
      ...setup({
        cards: [cardAtMerge()],
        // Refused for the failed check, refused again on the pending re-run,
        // then accepted once CI passes.
        mergeOutcomes: ["Required status check 'test' is failing.", "Checks pending.", null],
      }),
      mergeStateOf: () => checks,
      initialShells: new Map([
        ["thread-ci", fakeThreadState("thread-ci", { sessionStatus: "none" })],
      ]),
    },
    (h) =>
      Effect.gen(function* () {
        // Boot reconcile first. It is queued at start and runs lazily, so left
        // behind the completion pumped below it would read that completion as a
        // step that finished while the server was down, and settle it itself.
        yield* h.reactor.drain;
        // A human clicks Merge on a card nobody armed.
        assert.strictEqual(
          (yield* h.reactor.mergePullRequest(BoardCardId.make("card-one"))).outcome,
          "checks-fix",
        );
        yield* Ref.update(h.model, (model) => ({
          ...model,
          board: { ...(model.board ?? EMPTY_BOARD_STATE), stepStates: [runningChecksFix()] },
        }));
        checks = probe({ passed: 3, pending: 1 });
        yield* h.pumpDomain(checksFixCompleted(2));
        assert.strictEqual((yield* h.mergeAttempts).length, 2);
        // Not a refusal the human has to act on: the merge they asked for is
        // waiting on CI, exactly as an armed card's would.
        assert.strictEqual(mergeRefusedNotes(yield* h.commands).length, 0);
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.classification, "soft");
        assert.notStrictEqual(hold?.retryAt, null);

        yield* TestClock.adjust(RUNG_ONE);
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 3);
        assert.strictEqual(stageOf(yield* h.board), DONE);
        assert.strictEqual(holdOf(yield* h.board), null);
      }),
  );
});

// A clean pull request the host refused anyway. This used to be read
// by elimination as a missing approval and stop the card at once. The real
// cause was a token that could read the pull request but not merge it. Now the
// refusal waits on the soft ladder and the card shows the forge's own words.
it.effect("keeps climbing on a refusal with every check green, showing the forge's words", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "GitHub returned an error: Resource not accessible by personal access token",
      mergeState: probe({ passed: 4, mergeable: "mergeable" }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.classification, "soft");
        assert.notStrictEqual(hold?.retryAt, null);
        assert.strictEqual(
          hold?.reason,
          "The forge refused the merge: GitHub returned an error: Resource not accessible by personal access token",
        );
        // Still waiting, so not yet news on the rail.
        assert.strictEqual(mergeRefusedNotes(yield* h.commands).length, 0);
      }),
  ),
);

// A merge refused before the host was asked: the pull request was never the
// problem, so the attempt's own sentence is the answer and no retry helps.
it.effect("reports a refusal upstream made itself, without probing the pull request", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "This host cannot merge with the squash strategy.",
      mergeRefusal: "blocked",
      // A probe here WOULD answer, and would describe a pull request that was
      // never the problem. It must never be asked.
      mergeState: probe({ passed: 4 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.deepStrictEqual(yield* h.mergeStateProbes, []);
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.reason, "This host cannot merge with the squash strategy.");
        assert.strictEqual(hold?.classification, "other");
        assert.strictEqual(hold?.retryAt, null);
      }),
  ),
);

// The other half of the same split: a rate limit or a missing credential also
// never reached the host, and its words are also the answer — but a retry can
// clear it, so the ladder keeps climbing.
it.effect("keeps climbing when the merge could not be attempted at all", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "API rate limit exceeded.",
      mergeRefusal: "unavailable",
      mergeState: probe({ passed: 4 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.deepStrictEqual(yield* h.mergeStateProbes, []);
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.reason, "API rate limit exceeded.");
        assert.strictEqual(hold?.classification, "soft");
        assert.notStrictEqual(hold?.retryAt, null);
      }),
  ),
);

it.effect("gives a provider with NO probe the plain ladder rather than an error (D7)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "Pull request is not mergeable.",
      // No `mergeState`: the probe FAILS, exactly as an unsupported provider
      // does. Unclassifiable must degrade to soft, never to a hard verdict.
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.classification, "soft");
        assert.notStrictEqual(hold?.retryAt, null);
        assert.strictEqual(hold?.detail, null);
      }),
  ),
);

it.effect("walks all eight attempts and then keeps the exhausted hold (D5/D10)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "Required status check 'test' has not passed.",
      mergeState: probe({ passed: 1, pending: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        // The whole ladder is 3+3+5+5+10+20+40 = 86 minutes, jittered by up to
        // a minute each way; two hours clears every rung with room to spare.
        yield* TestClock.adjust(Duration.hours(2));
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 8);
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.attempt, 8);
        // KEPT, not cleared: the card must go on saying why it stopped.
        assert.strictEqual(hold?.retryAt, null);
        assert.strictEqual(hold?.classification, "soft");
        assert.strictEqual(mergeRefusedNotes(yield* h.commands).length, 1);

        // And it stays stopped.
        yield* TestClock.adjust(Duration.hours(6));
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 8);
      }),
  ),
);

it.effect("climbs the ladder on the SAME head sha, recording it each rung (D9)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "Required status check 'test' has not passed.",
      mergeState: probe({ passed: 1, pending: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        // The reset itself is a pure decision, exercised exhaustively in
        // `autoMergeClassification.test.ts`; what the reactor has to get right
        // is that it records the sha every probe answers, so the next rung has
        // something to compare against.
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.strictEqual(holdOf(yield* h.board)?.headSha, "sha-one");
        yield* TestClock.adjust(RUNG_ONE);
        yield* h.reactor.drain;
        assert.strictEqual(holdOf(yield* h.board)?.attempt, 2);
        assert.strictEqual(holdOf(yield* h.board)?.headSha, "sha-one");
      }),
  ),
);

it.effect("sends a CONFLICT to the conflict-fix step, never to the ladder (D8)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "the host refused",
      // T3o: a conflict is read off the host's structured merge state
      // rather than out of the refusal's prose, which upstream's process layer
      // no longer carries out of a subprocess.
      mergeState: probe({ mergeable: "blocked", blockedReason: "conflict", passed: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        // The existing one-shot fix owns this, and its success finishes the
        // merge. A hold would be describing something that is happening.
        assert.strictEqual(holdOf(yield* h.board), null);
        yield* TestClock.adjust(Duration.hours(2));
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 1);
        // ONE probe: the one that identified the conflict. The ladder never
        // drives it, so there is no second.
        assert.strictEqual((yield* h.mergeStateProbes).length, 1);
        // The stage's conflict-resolution step was requested.
        assert.isTrue(
          (yield* h.commands).some((command) => command.type === "board.card.start-stage-thread"),
        );
      }),
  ),
);

it.effect("records NO hold when a stale base sends the card back to review (D8)", () =>
  withGovernor(
    {
      board: {
        cards: [
          makeBoardCard({ id: "card-parent", stage: BUILDING, orderKey: "a" }),
          {
            ...cardAtMerge(),
            parentCardId: BoardCardId.make("card-parent"),
          },
        ],
        // A converged review round whose recorded cut point is BEHIND the
        // base's live tip (the git stub answers "main"), which is what
        // `resolveBaseStale` measures.
        stepStates: [settledReviewStep("sha-before-sibling-merged")],
        stepCompletions: [convergedRound],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
      pullRequest: openPr,
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(
          cardMoved(
            { ...cardAtMerge(), parentCardId: BoardCardId.make("card-parent") },
            REVIEW,
            MERGE,
            1,
          ),
        );
        // The card walks back through review for a sync-base step and one gate
        // round; a "Merge held" pill on a card sitting in review is a lie.
        assert.strictEqual(stageOf(yield* h.board), REVIEW);
        assert.strictEqual(holdOf(yield* h.board), null);
        // Nothing merged, and nothing probed: this is not a refusal.
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        assert.deepStrictEqual(yield* h.mergeStateProbes, []);
      }),
  ),
);

// ── Reverse states ────────────────────────────────────────────────────────

it.effect("clears the hold when the arm is switched off (D10)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "Required status check 'test' has not passed.",
      mergeState: probe({ passed: 1, pending: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.notStrictEqual(holdOf(yield* h.board), null);
        const held = (yield* h.board).cards.find(
          (card) => card.id === BoardCardId.make("card-one"),
        );
        assert.isDefined(held);
        // The clear itself is the DECIDER's (asserted in `decider.board.test`);
        // what the reactor owes is that a disarmed card stops retrying. The
        // event carries the card exactly as the decider leaves it.
        yield* h.pumpDomain(cardAutoMergeUpdated({ ...held!, autoMergeHold: null }, false, 2));
        assert.strictEqual(holdOf(yield* h.board), null);
        yield* TestClock.adjust(Duration.hours(2));
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 1);
      }),
  ),
);

// The strategy change clears the hold, and the hold was the retry.
it.effect("re-attempts a held card at once when its merge strategy changes", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeOutcomes: ["This host cannot merge with the squash strategy.", null],
      mergeRefusal: "blocked",
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.strictEqual(holdOf(yield* h.board)?.retryAt, null);
        const held = (yield* h.board).cards.find(
          (card) => card.id === BoardCardId.make("card-one"),
        );
        assert.isDefined(held);
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 2,
          payload: {
            cardId: held!.id,
            card: { ...held!, mergeStrategy: "merge", autoMergeHold: null },
            autoMergeHoldReleased: true,
          },
        } as never);
        assert.deepStrictEqual(yield* h.mergeMethods, ["squash", "merge"]);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  ),
);

// A child with no strategy of its own merges with its parent's, so the
// parent's change is the change that has to release the child's hold.
it.effect("re-attempts a held child at once when its parent's merge strategy changes", () => {
  const parent = makeBoardCard({ id: "card-parent", stage: BUILDING, orderKey: "a" });
  const child = { ...cardAtMerge(), parentCardId: parent.id };
  return withGovernor(
    setup({
      cards: [parent, child],
      mergeOutcomes: ["This host cannot merge with the squash strategy.", null],
      mergeRefusal: "blocked",
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(child, REVIEW, MERGE, 1));
        assert.strictEqual(holdOf(yield* h.board)?.retryAt, null);
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 2,
          payload: {
            cardId: parent.id,
            card: { ...parent, mergeStrategy: "merge" },
            mergeStrategyEdited: true,
          },
        } as never);
        assert.deepStrictEqual(yield* h.mergeMethods, ["squash", "merge"]);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  );
});

// Groups nest: the nearest ancestor with a strategy governs, so a
// grandparent's change reaches a held grandchild through a group with none.
it.effect("re-attempts a held grandchild when a grandparent's merge strategy changes", () => {
  const grandparent = makeBoardCard({ id: "card-grandparent", stage: BUILDING, orderKey: "a" });
  const parent = {
    ...makeBoardCard({ id: "card-parent", stage: BUILDING, orderKey: "b" }),
    parentCardId: grandparent.id,
  };
  const child = { ...cardAtMerge(), parentCardId: parent.id };
  return withGovernor(
    setup({
      cards: [grandparent, parent, child],
      mergeOutcomes: ["This host cannot merge with the squash strategy.", null],
      mergeRefusal: "blocked",
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(child, REVIEW, MERGE, 1));
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 2,
          payload: {
            cardId: grandparent.id,
            card: { ...grandparent, mergeStrategy: "merge" },
            mergeStrategyEdited: true,
          },
        } as never);
        assert.deepStrictEqual(yield* h.mergeMethods, ["squash", "merge"]);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  );
});

it.effect("a parent's strategy change leaves a child with its own strategy held", () => {
  const parent = makeBoardCard({ id: "card-parent", stage: BUILDING, orderKey: "a" });
  const child = { ...cardAtMerge(), parentCardId: parent.id, mergeStrategy: "squash" as const };
  return withGovernor(
    setup({
      cards: [parent, child],
      mergeOutcomes: ["This host cannot merge with the squash strategy.", null],
      mergeRefusal: "blocked",
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(child, REVIEW, MERGE, 1));
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 2,
          payload: {
            cardId: parent.id,
            card: { ...parent, mergeStrategy: "merge" },
            mergeStrategyEdited: true,
          },
        } as never);
        assert.deepStrictEqual(yield* h.mergeMethods, ["squash"]);
        assert.notStrictEqual(holdOf(yield* h.board), null);
      }),
  );
});

it.effect("a strategy change on an UNARMED held card does not merge it", () =>
  withGovernor(setup({ cards: [cardAtMerge()] }), (h) =>
    Effect.gen(function* () {
      const card = cardAtMerge();
      yield* h.pumpDomain({
        type: "board.card-updated",
        sequence: 1,
        payload: {
          cardId: card.id,
          card: { ...card, mergeStrategy: "merge" },
          autoMergeHoldReleased: true,
        },
      } as never);
      assert.deepStrictEqual(yield* h.mergeAttempts, []);
    }),
  ),
);

it.effect("clears the hold when the card leaves the merge stage (D10)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "Required status check 'test' has not passed.",
      mergeState: probe({ passed: 1, pending: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.notStrictEqual(holdOf(yield* h.board), null);
        const held = (yield* h.board).cards.find(
          (card) => card.id === BoardCardId.make("card-one"),
        );
        assert.isDefined(held);
        // A card sitting in review wearing "Merge held" is a stale label.
        yield* h.pumpDomain(
          cardMoved({ ...held!, stage: BOARD_SEED_STAGE_IDS.review }, MERGE, REVIEW, 2),
        );
        assert.strictEqual(holdOf(yield* h.board), null);
      }),
  ),
);

it.effect("merges a card deferred as BLOCKED once its dependency lands (D8)", () =>
  withGovernor(
    setup({
      cards: [
        {
          ...cardAtMerge({ autoMerge: true }),
          blocked: true,
          dependsOn: [BoardCardId.make("dep")],
        },
        makeBoardCard({ id: "dep", stage: BUILDING, orderKey: "b" }),
      ],
    }),
    (h) =>
      Effect.gen(function* () {
        const card = {
          ...cardAtMerge({ autoMerge: true }),
          blocked: true,
          dependsOn: [BoardCardId.make("dep")],
        };
        yield* h.pumpDomain(cardMoved(card, REVIEW, MERGE, 1));
        assert.deepStrictEqual(yield* h.mergeAttempts, []);

        // The dependency reaching Done re-flags the dependent with a plain
        // `card-updated` and the arrival recorded no hold, so only the
        // deferral lets the sweep revisit the card.
        const dep = (yield* h.board).cards.find((entry) => entry.id === BoardCardId.make("dep"));
        assert.isDefined(dep);
        yield* h.pumpDomain(
          cardMoved({ ...dep!, stage: BOARD_SEED_STAGE_IDS.done }, BUILDING, DONE, 2),
        );
        const held = (yield* h.board).cards.find(
          (entry) => entry.id === BoardCardId.make("card-one"),
        );
        assert.isDefined(held);
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 3,
          payload: { cardId: held!.id, card: { ...held!, blocked: false } },
        } as never);

        yield* h.reactor.fireAutoMerges;
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  ),
);

it.effect("leaves a deferred card alone while it is still blocked (D8)", () =>
  withGovernor(
    setup({
      cards: [
        {
          ...cardAtMerge({ autoMerge: true }),
          blocked: true,
          dependsOn: [BoardCardId.make("dep")],
        },
        makeBoardCard({ id: "dep", stage: BUILDING, orderKey: "b" }),
      ],
    }),
    (h) =>
      Effect.gen(function* () {
        const card = {
          ...cardAtMerge({ autoMerge: true }),
          blocked: true,
          dependsOn: [BoardCardId.make("dep")],
        };
        yield* h.pumpDomain(cardMoved(card, REVIEW, MERGE, 1));
        // The deferral is a wait on the DEPENDENCY, not a rung: no clock
        // advance may turn it into an attempt.
        yield* TestClock.adjust(Duration.hours(2));
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        assert.strictEqual(holdOf(yield* h.board), null);
        assert.strictEqual(stageOf(yield* h.board), MERGE);
      }),
  ),
);

it.effect("clears a hold held solely by the BOARD-WIDE setting when it goes off (D10)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge()],
      boardWideAutoMerge: true,
      mergeFailure: "Required status check 'test' has not passed.",
      mergeState: probe({ passed: 1, pending: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge(), REVIEW, MERGE, 1));
        assert.notStrictEqual(holdOf(yield* h.board), null);

        // The board-wide setting is not a card command, so switching it off
        // touches no card and the decider's per-card hold-clear never runs.
        // The sweep then skips the now-unarmed card for ever while the pill
        // goes on saying "the board is retrying — nothing is needed from you".
        h.setBoardSettings(
          settingsWith({
            building: [codexStep],
            globalMaxConcurrent: 3,
            merge: { autoMerge: false },
          }),
        );
        yield* h.reactor.fireAutoMerges;
        yield* h.reactor.drain;
        assert.strictEqual(holdOf(yield* h.board), null);
        // Cleared, not merged: disarming stops the automation.
        assert.strictEqual((yield* h.mergeAttempts).length, 1);
        assert.strictEqual(stageOf(yield* h.board), MERGE);
      }),
  ),
);

it.effect("keeps the hold when the card has its OWN arm as well (D2/D10)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      boardWideAutoMerge: true,
      mergeFailure: "Required status check 'test' has not passed.",
      mergeState: probe({ passed: 1, pending: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.notStrictEqual(holdOf(yield* h.board), null);
        // Per-card arms are PRESERVED while the board-wide default is on and
        // become effective again when it goes off — so this card is still
        // armed, still retrying, and its hold is still true.
        h.setBoardSettings(
          settingsWith({
            building: [codexStep],
            globalMaxConcurrent: 3,
            merge: { autoMerge: false },
          }),
        );
        yield* h.reactor.fireAutoMerges;
        yield* h.reactor.drain;
        assert.notStrictEqual(holdOf(yield* h.board), null);
      }),
  ),
);

it.effect("a human Merge click resets the ladder to rung 0 (D10/D11)", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "Required status check 'test' has not passed.",
      mergeState: probe({ passed: 1, pending: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        yield* TestClock.adjust(RUNG_ONE);
        yield* h.reactor.drain;
        assert.strictEqual(holdOf(yield* h.board)?.attempt, 2);

        // The button is live throughout a hold — nothing is running, and
        // clicking is the escape hatch.
        const outcome = yield* h.reactor.mergePullRequest(BoardCardId.make("card-one"));
        assert.strictEqual(outcome.outcome, "refused");
        yield* h.reactor.drain;
        assert.strictEqual(holdOf(yield* h.board)?.attempt, 1);
      }),
  ),
);

// ── The whole point: an unattended dependency clears itself ──────────

it.effect("an armed dependency merges itself and starts its armed dependent", () =>
  withGovernor(
    {
      board: {
        cards: [
          cardAtMerge({ autoMerge: true }),
          makeBoardCard({
            id: "dependent",
            stage: READY,
            orderKey: "n",
            autoStart: true,
            dependsOn: ["card-one"],
          }),
        ],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
      pullRequest: openPr,
    },
    (h) =>
      Effect.gen(function* () {
        // The card this whole feature exists for: you arm the dependency, go
        // to bed, and the chain resolves without you.
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.strictEqual(stageOf(yield* h.board), DONE);

        // Read before the Done arrival is delivered: the base branch must
        // already be fast-forwarded, so whatever Done starts (the armed
        // dependent) cuts from history containing the dependency's commits.
        const gitBeforeDone = yield* h.gitInvocations;
        assert.isTrue(
          gitBeforeDone.some(
            (args) => args[0] === "fetch" || (args[0] === "pull" && args[1] === "--ff-only"),
          ),
          `the merged base branch was not synced before Done: ${gitBeforeDone
            .map((args) => args.join(" "))
            .join(" | ")}`,
        );

        // The engine double does not feed its events back into the domain
        // queue, so the Done arrival is handed over here.
        const merged = (yield* h.board).cards.find(
          (card) => card.id === BoardCardId.make("card-one"),
        );
        assert.isDefined(merged);
        yield* h.pumpDomain(cardMoved(merged!, MERGE, DONE, 2));
        assert.strictEqual(stageOf(yield* h.board, "dependent"), BUILDING);
      }),
  ),
);

// ── Merge gates (T3O-116) ─────────────────────────────────────────────────

/** Far past the merge-stage refresh cadence (2 minutes), carried by the 30s tick. */
const REFRESH = Duration.minutes(3);

/** A running fix step on the merge stage, as a conflict fix or branch update leaves it. */
const runningMergeFix = (patch: Partial<BoardCardStepState> = {}): BoardCardStepState => ({
  ...runningChecksFix(),
  stepLabel: null,
  prompt: "merge the base in",
  ...patch,
});

const mergeFixCompleted = (sequence: number, outcome: "succeeded" | "failed" = "succeeded") =>
  ({
    type: "board.card-step-completed",
    sequence,
    payload: {
      cardId: BoardCardId.make("card-one"),
      completion: {
        cardId: BoardCardId.make("card-one"),
        stepId: MERGE,
        outcome,
        summary: "merged the base in",
        payload: null,
        threadId: ThreadId.make("thread-ci"),
        completedAt: NOW,
      },
    },
  }) as unknown as HarnessEvent;

/** Put a running fix step on the card, as the start-stage-thread the reactor asked for would. */
const withRunningFix = (h: Harness) =>
  Ref.update(h.model, (model) => ({
    ...model,
    board: { ...(model.board ?? EMPTY_BOARD_STATE), stepStates: [runningMergeFix()] },
  }));

const startedFixes = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter((command) => command.type === "board.card.start-stage-thread");

const cardOf = (board: BoardState, id = "card-one") =>
  board.cards.find((card) => card.id === BoardCardId.make(id));

it.effect("lose the event: an armed card at merge across a restart merges on the boot pass", () =>
  withGovernor(setup({ cards: [cardAtMerge({ autoMerge: true })] }), (h) =>
    Effect.gen(function* () {
      // Never told it arrived. `beginStageRun` used to return before the armed check because the
      // merge stage never auto-executes, so only an arrival event could merge it.
      yield* h.reactor.drain;
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
    }),
  ),
);

/** An armed group parked at the merge stage, and its one child, already done. */
const groupAtMerge = (): BoardCard => ({
  ...cardAtMerge({ autoMerge: true }),
  group: defaultBoardCardGroup(EMPTY_BOARD_STATE, { stage: BOARD_SEED_STAGE_IDS.merge }),
});
const doneChild = (): BoardCard =>
  makeBoardCard({ id: "child-one", stage: DONE, orderKey: "c", parentCardId: "card-one" });

it.effect("an armed group merges on its arrival once its children are done", () =>
  withGovernor(setup({ cards: [groupAtMerge(), doneChild()] }), (h) =>
    Effect.gen(function* () {
      yield* h.pumpDomain(cardMoved(groupAtMerge(), REVIEW, MERGE, 1));
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
    }),
  ),
);

it.effect("an armed group parked at merge across a restart merges on the boot pass", () =>
  withGovernor(setup({ cards: [groupAtMerge(), doneChild()] }), (h) =>
    Effect.gen(function* () {
      yield* h.reactor.drain;
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
    }),
  ),
);

it.effect("idempotent: the arrival event and then the tick make ONE merge attempt", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "Required status check 'test' has not passed.",
      mergeState: probe({ passed: 1, pending: 1 }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        yield* h.reactor.tick;
        yield* h.reactor.tick;
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 1);
        assert.strictEqual(holdOf(yield* h.board)?.attempt, 1);
      }),
  ),
);

it.effect("a soft hold whose rung is still ahead is not merged early by the tick", () => {
  // The harness clock starts at the epoch.
  const rungAt = "1970-01-01T00:10:00.000Z";
  return withGovernor(
    setup({
      cards: [
        {
          ...cardAtMerge({ autoMerge: true }),
          autoMergeHold: hardHold({ attempt: 1, retryAt: rungAt }),
        },
      ],
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.tick;
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        yield* TestClock.adjust(Duration.minutes(15));
        yield* h.reactor.tick;
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      }),
  );
});

it.effect("a PR already merged in Ready for merge goes to Done; no merge is attempted", () =>
  withGovernor(
    {
      ...setup({ cards: [{ ...cardAtMerge({ autoMerge: true }), pullRequest: mergedLink }] }),
      pullRequest: { ...openPr, state: "merged" },
    },
    (h) =>
      Effect.gen(function* () {
        // Also the crash between `mergePullRequest` and `merge-advance`: the merged state was
        // recorded, the move never landed, and the boot pass finishes it.
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  ),
);

it.effect("a crash after the forge merged but before anything was recorded settles at boot", () =>
  withGovernor(
    {
      // The cached link still says open; the forge says merged. A retry finds it merged.
      ...setup({ cards: [{ ...cardAtMerge({ autoMerge: true }), pullRequest: openLink }] }),
      pullRequest: { ...openPr, state: "merged" },
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        yield* h.reactor.tick;
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        assert.strictEqual(stageOf(yield* h.board), DONE);
        assert.strictEqual(holdOf(yield* h.board), null);
      }),
  ),
);

it.effect("a PR merged on the forge while held moves the card to Done after a refresh", () => {
  let forge: VcsStatusChangeRequest = openPr;
  return withGovernor(
    {
      ...setup({
        cards: [
          {
            ...cardAtMerge({ autoMerge: true }),
            pullRequest: openLink,
            autoMergeHold: hardHold(),
          },
        ],
        mergeState: probe({ passed: 1, pending: 1 }),
      }),
      pullRequestOf: () => forge,
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(stageOf(yield* h.board), MERGE);
        // Someone merged it on GitHub. Nothing tells the board but the refresh.
        forge = { ...openPr, state: "merged" };
        yield* TestClock.adjust(REFRESH);
        yield* h.reactor.drain;
        yield* h.reactor.tick;
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  );
});

it.effect("behind its base (no conflict): the branch is updated once, then the merge lands", () =>
  withGovernor(
    {
      ...setup({
        cards: [cardAtMerge({ autoMerge: true })],
        mergeOutcomes: ["The head branch is not up to date with the base branch.", null],
        mergeState: probe({ blockedReason: "behind", passed: 2, updateRequired: true }),
      }),
      initialShells: new Map([
        ["thread-ci", fakeThreadState("thread-ci", { sessionStatus: "none" })],
      ]),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        const started = startedFixes(yield* h.commands);
        assert.strictEqual(started.length, 1);
        assert.include(String(started[0]?.commandId), "merge-branch-update");
        // The update owns the merge now: no hold describing a wait that is not happening.
        assert.strictEqual(holdOf(yield* h.board), null);
        assert.strictEqual(cardOf(yield* h.board)?.mergeStay?.branchUpdates, 1);

        yield* withRunningFix(h);
        yield* h.pumpDomain(mergeFixCompleted(2));
        assert.strictEqual((yield* h.mergeAttempts).length, 2);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  ),
);

it.effect("behind again after the update (a busy base) holds; no second update", () =>
  withGovernor(
    {
      ...setup({
        // A soft hold from an earlier rung is cleared by the update, like a conflict fix.
        cards: [
          {
            ...cardAtMerge({ autoMerge: true }),
            autoMergeHold: hardHold({ attempt: 2, retryAt: "1970-01-01T00:00:00.000Z" }),
          },
        ],
        mergeFailure: "The head branch is not up to date with the base branch.",
        mergeState: probe({ blockedReason: "behind", passed: 2, updateRequired: true }),
      }),
      initialShells: new Map([
        ["thread-ci", fakeThreadState("thread-ci", { sessionStatus: "none" })],
      ]),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(startedFixes(yield* h.commands).length, 1);
        yield* withRunningFix(h);
        yield* h.pumpDomain(mergeFixCompleted(2));
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.classification, "behind");
        assert.strictEqual(hold?.retryAt, null);
        // The update's own push is not someone else's: refreshes neither revive nor reset it.
        yield* TestClock.adjust(Duration.hours(1));
        yield* h.reactor.drain;
        assert.strictEqual(startedFixes(yield* h.commands).length, 1);
        assert.strictEqual((yield* h.mergeAttempts).length, 2);
        assert.strictEqual(cardOf(yield* h.board)?.mergeStay?.branchUpdates, 1);
      }),
  ),
);

it.effect("behind with checks still running waits on the checks; no branch update", () =>
  withGovernor(
    setup({
      cards: [cardAtMerge({ autoMerge: true })],
      mergeFailure: "The head branch is not up to date with the base branch.",
      mergeState: probe({ blockedReason: "behind", passed: 1, pending: 1, updateRequired: true }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(startedFixes(yield* h.commands).length, 0);
        assert.strictEqual(cardOf(yield* h.board)?.mergeStay?.branchUpdates ?? 0, 0);
        assert.notStrictEqual(holdOf(yield* h.board)?.retryAt ?? null, null);
      }),
  ),
);

it.effect.each(["behind", "conflict"] as const)(
  "a %s fix whose start is refused does not spend the stay's fix",
  (blockedReason) =>
    withGovernor(
      {
        ...setup({
          cards: [cardAtMerge({ autoMerge: true })],
          mergeFailure: "the host refused",
          mergeState: probe({ blockedReason, passed: 2, updateRequired: true }),
        }),
        onDispatch: (command) =>
          command.type === "board.card.start-stage-thread"
            ? Effect.die("start refused")
            : Effect.void,
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.drain;
          assert.strictEqual((yield* h.mergeAttempts).length, 1);
          const stay = cardOf(yield* h.board)?.mergeStay ?? null;
          assert.strictEqual(stay?.conflictFixes ?? 0, 0);
          assert.strictEqual(stay?.branchUpdates ?? 0, 0);
        }),
    ),
);

it.effect("one conflict fix per stay: a second conflict after a restart is a hard stop", () =>
  withGovernor(
    setup({
      cards: [
        {
          ...cardAtMerge({ autoMerge: true }),
          // The stay's fix already ran before the restart. Its push made a new head, which reset
          // the ladder's attempt, so only the per-stay count remembers it.
          mergeStay: { ...emptyBoardCardMergeStay(null), conflictFixes: 1 },
        },
      ],
      mergeFailure: "the host refused",
      mergeState: probe({ blockedReason: "conflict", passed: 1, headSha: "sha-fixed" }),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 1);
        assert.strictEqual(startedFixes(yield* h.commands).length, 0);
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.retryAt, null);
        assert.strictEqual(hold?.headSha, "sha-fixed");
        yield* TestClock.adjust(Duration.hours(1));
        yield* h.reactor.drain;
        assert.strictEqual((yield* h.mergeAttempts).length, 1);
      }),
  ),
);

it.effect("a conflict fix that pushes a new head, then conflicts again, stops", () => {
  let head = "sha-one";
  return withGovernor(
    {
      ...setup({
        cards: [cardAtMerge({ autoMerge: true })],
        mergeFailure: "the host refused",
      }),
      mergeStateOf: () => probe({ blockedReason: "conflict", passed: 1, headSha: head }),
      initialShells: new Map([
        ["thread-ci", fakeThreadState("thread-ci", { sessionStatus: "none" })],
      ]),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.strictEqual(startedFixes(yield* h.commands).length, 1);
        assert.strictEqual(cardOf(yield* h.board)?.mergeStay?.conflictFixes, 1);
        head = "sha-fixed";
        yield* withRunningFix(h);
        yield* h.pumpDomain(mergeFixCompleted(2));
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.retryAt, null);
        assert.strictEqual(hold?.headSha, "sha-fixed");
        yield* TestClock.adjust(Duration.hours(1));
        yield* h.reactor.drain;
        assert.strictEqual(startedFixes(yield* h.commands).length, 1);
      }),
  );
});

it.effect("an exhausted ladder re-arms when someone else pushes, and only then", () => {
  let head = "sha-one";
  return withGovernor(
    {
      ...setup({
        cards: [
          { ...cardAtMerge({ autoMerge: true }), pullRequest: openLink, autoMergeHold: hardHold() },
        ],
        mergeFailure: "Required status check 'test' has not passed.",
      }),
      mergeStateOf: () => probe({ passed: 1, pending: 1, headSha: head }),
    },
    (h) =>
      Effect.gen(function* () {
        // No change on the forge: it stays held, however long.
        yield* TestClock.adjust(Duration.minutes(10));
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.mergeAttempts, []);
        assert.strictEqual(holdOf(yield* h.board)?.retryAt, null);

        head = "sha-theirs";
        yield* TestClock.adjust(REFRESH);
        yield* h.reactor.drain;
        yield* h.reactor.tick;
        yield* h.reactor.drain;
        // Revived: a fresh ladder on the new head.
        assert.strictEqual((yield* h.mergeAttempts).length, 1);
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.attempt, 1);
        assert.strictEqual(hold?.headSha, "sha-theirs");
      }),
  );
});

it.effect("a fix that starts while the refresh reads the head keeps its spent fix", () => {
  let head = "sha-one";
  let duringProbe: Effect.Effect<void> = Effect.void;
  return withGovernor(
    {
      ...setup({
        cards: [
          {
            ...cardAtMerge({ autoMerge: true }),
            pullRequest: openLink,
            autoMergeHold: hardHold(),
            mergeStay: { ...emptyBoardCardMergeStay(null), conflictFixes: 1 },
          },
        ],
        mergeFailure: "Required status check 'test' has not passed.",
      }),
      mergeStateOf: () => probe({ passed: 1, pending: 1, headSha: head }),
      mergeStateGate: Effect.suspend(() => duringProbe),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        // The board's own fix starts in the window between the refresh's read and its write.
        head = "sha-theirs";
        duringProbe = withRunningFix(h);
        yield* TestClock.adjust(REFRESH);
        yield* h.reactor.drain;
        assert.strictEqual(holdOf(yield* h.board)?.headSha, "sha-one");
        assert.strictEqual(cardOf(yield* h.board)?.mergeStay?.conflictFixes, 1);
      }),
  );
});

it.effect("a fix agent that pushed and then failed leaves a hold on the post-push head", () => {
  let head = "sha-one";
  return withGovernor(
    {
      ...setup({
        cards: [cardAtMerge({ autoMerge: true })],
        mergeFailure: "the host refused",
      }),
      mergeStateOf: () => probe({ blockedReason: "conflict", passed: 1, headSha: head }),
      initialShells: new Map([
        ["thread-ci", fakeThreadState("thread-ci", { sessionStatus: "none" })],
      ]),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(cardMoved(cardAtMerge({ autoMerge: true }), REVIEW, MERGE, 1));
        assert.strictEqual(startedFixes(yield* h.commands).length, 1);
        // The agent pushed, then gave up on its last attempt.
        head = "sha-pushed";
        yield* Ref.update(h.model, (model) => ({
          ...model,
          board: {
            ...(model.board ?? EMPTY_BOARD_STATE),
            // Recovery has nothing left: this failure escalates rather than parking a retry.
            stepStates: [runningMergeFix({ stallCount: 99, stageEntryRecoveries: 99 })],
          },
        }));
        yield* h.pumpDomain(mergeFixCompleted(2, "failed"));
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.stop, "fix-failed");
        assert.strictEqual(hold?.retryAt, null);
        assert.strictEqual(hold?.headSha, "sha-pushed");
        // The next refresh reads the same head: no revival, and the fix stays spent.
        yield* TestClock.adjust(REFRESH);
        yield* h.reactor.drain;
        assert.strictEqual(holdOf(yield* h.board)?.stop, "fix-failed");
        assert.strictEqual(cardOf(yield* h.board)?.mergeStay?.conflictFixes, 1);
        assert.strictEqual((yield* h.mergeAttempts).length, 1);
      }),
  );
});

it.effect("a card with no pull request holds, and linking one clears the hold and merges", () => {
  let forge: VcsStatusChangeRequest | null = null;
  return withGovernor(
    {
      ...setup({ cards: [cardAtMerge({ autoMerge: true })] }),
      pullRequest: null,
      pullRequestOf: () => forge,
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.stop, "no-pull-request");
        assert.strictEqual(hold?.retryAt, null);
        assert.deepStrictEqual(yield* h.mergeAttempts, []);

        forge = openPr;
        yield* h.reactor.refreshPullRequest(BoardCardId.make("card-one"), { force: true });
        // The link event is what re-evaluates the gate (the tick would too, within 30s).
        const linked = (yield* h.decided).findLast(
          (event) => event.type === "board.card-pull-request-recorded",
        );
        assert.isDefined(linked);
        if (linked !== undefined) yield* h.pumpDomain(linked);
        assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
        assert.strictEqual(stageOf(yield* h.board), DONE);
      }),
  );
});

it.effect("the no-pull-request hold says why the lookup failed (T3O-148)", () =>
  withGovernor(
    {
      ...setup({ cards: [cardAtMerge({ autoMerge: true })] }),
      pullRequest: { failWith: "Unknown host" },
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const hold = holdOf(yield* h.board);
        assert.strictEqual(hold?.stop, "no-pull-request");
        assert.strictEqual(hold?.retryAt, null);
        assert.strictEqual(
          hold?.reason,
          "It has no pull request to merge: Unknown host. Auto-merge tries again once one is linked.",
        );
      }),
  ),
);

it.effect("the board-wide setting turned on late picks up a card already waiting", () =>
  withGovernor(setup({ cards: [cardAtMerge()] }), (h) =>
    Effect.gen(function* () {
      yield* h.reactor.drain;
      assert.deepStrictEqual(yield* h.mergeAttempts, []);
      h.setBoardSettings(
        settingsWith({ building: [codexStep], globalMaxConcurrent: 3, merge: { autoMerge: true } }),
      );
      yield* h.reactor.tick;
      yield* h.reactor.drain;
      assert.deepStrictEqual(yield* h.mergeAttempts, [{ number: 284 }]);
      assert.strictEqual(stageOf(yield* h.board), DONE);
    }),
  ),
);

// ── The merge queue (T3O-128) ─────────────────────────────────────────────

const QUEUED_AT = "2026-01-01T00:00:00.000Z";

/** Each card's own open pull request, numbered from 284, all into `main` unless named. */
const queuePullRequest = (id: string, number: number, baseRef = "main") => ({
  number,
  title: `Card ${id}`,
  url: `https://example.test/pull/${number}`,
  baseRef,
  headRef: `board/${id}`,
  state: "open" as const,
});

const QUEUE_CARDS = ["card-one", "card-two", "card-three"] as const;
const numberOf = (id: string) => 284 + QUEUE_CARDS.indexOf(id as (typeof QUEUE_CARDS)[number]);

/** Several armed cards in Ready for merge, each refused for whatever `states` says of its number:
    absent merges cleanly. Mutate `states` to change the forge's mind mid-test. */
const queueSetup = (input: {
  readonly cards: ReadonlyArray<BoardCard>;
  readonly states: Map<number, BoardMergeState>;
  readonly bases?: ReadonlyMap<string, string>;
}) => ({
  ...setup({ cards: input.cards }),
  pullRequestsByBranch: new Map(
    input.cards.map((card) => [
      `board/${card.id}`,
      queuePullRequest(
        String(card.id),
        numberOf(String(card.id)),
        input.bases?.get(String(card.id)),
      ),
    ]),
  ),
  mergeFailureOf: (number: number) => (input.states.has(number) ? "the host refused" : undefined),
  mergeStateOf: (request: { readonly number: number }) =>
    input.states.get(request.number) ?? probe({ mergeable: "mergeable", passed: 2 }),
});

const conflictState = () => probe({ blockedReason: "conflict", passed: 1 });
const behindState = () => probe({ blockedReason: "behind", passed: 2, updateRequired: true });

const queueCard = (id: string, patch: Partial<BoardCard> = {}): BoardCard => ({
  ...cardAtMerge({ autoMerge: true, id }),
  orderKey: `m${QUEUE_CARDS.indexOf(id as (typeof QUEUE_CARDS)[number])}`,
  ...patch,
});

const stayOf = (board: BoardState, id: string) => {
  const card = cardOf(board, id);
  return card?.mergeStay ?? null;
};

const fixesStartedFor = (commands: ReadonlyArray<HarnessCommand>, id: string) =>
  startedFixes(commands).filter((command) => String(command.cardId) === id);

const attemptsOn = (attempts: ReadonlyArray<{ readonly number: number }>, id: string) =>
  attempts.filter((attempt) => attempt.number === numberOf(id)).length;

/** A live fix step on one card, as `withRunningFix` puts one on card-one. */
const withFixStep = (h: Harness, id: string, status: BoardCardStepState["status"] = "running") =>
  Ref.update(h.model, (model) => {
    const board = model.board ?? EMPTY_BOARD_STATE;
    return {
      ...model,
      board: {
        ...board,
        stepStates: [
          ...(board.stepStates ?? []).filter((state) => String(state.cardId) !== id),
          runningMergeFix({
            cardId: BoardCardId.make(id),
            threadId: ThreadId.make(`thread-${id}`),
            status,
          }),
        ],
      },
    };
  });

const fixCompletedOn = (id: string, sequence: number) =>
  ({
    type: "board.card-step-completed",
    sequence,
    payload: {
      cardId: BoardCardId.make(id),
      completion: {
        cardId: BoardCardId.make(id),
        stepId: MERGE,
        outcome: "succeeded",
        summary: "merged the base in",
        payload: null,
        threadId: ThreadId.make(`thread-${id}`),
        completedAt: NOW,
      },
    },
  }) as unknown as HarnessEvent;

const queueShells = (ids: ReadonlyArray<string>) =>
  new Map(
    ids.map((id) => [`thread-${id}`, fakeThreadState(`thread-${id}`, { sessionStatus: "none" })]),
  );

it.effect(
  "conflicts on one base resolve one at a time; the queue wakes on the head's merge",
  () => {
    const states = new Map<number, BoardMergeState>([
      [284, conflictState()],
      [285, conflictState()],
      [286, conflictState()],
    ]);
    return withGovernor(
      {
        ...queueSetup({ cards: QUEUE_CARDS.map((id) => queueCard(id)), states }),
        initialShells: queueShells(QUEUE_CARDS),
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.drain;
          let board = yield* h.board;
          // The head is card-one, board order. The others wait: no fix, nothing spent, no hold.
          assert.strictEqual(fixesStartedFor(yield* h.commands, "card-one").length, 1);
          assert.strictEqual(stayOf(board, "card-one")?.conflictFixes, 1);
          assert.strictEqual(stayOf(board, "card-one")?.fixBaseTip, "main");
          for (const id of ["card-two", "card-three"]) {
            assert.strictEqual(fixesStartedFor(yield* h.commands, id).length, 0, id);
            assert.strictEqual(stayOf(board, id)?.conflictFixes ?? 0, 0, id);
            assert.isNotNull(stayOf(board, id)?.queuedAt ?? null, id);
            assert.strictEqual(holdOf(board, id), null, id);
          }

          // The head's fix pushes; its merge now waits on the CI that push re-ran. Still the head.
          yield* withFixStep(h, "card-one");
          states.set(284, probe({ pending: 1, passed: 1 }));
          yield* h.pumpDomain(fixCompletedOn("card-one", 2));
          assert.notStrictEqual(holdOf(yield* h.board, "card-one")?.retryAt ?? null, null);
          yield* h.reactor.tick;
          yield* h.reactor.drain;
          assert.strictEqual(attemptsOn(yield* h.mergeAttempts, "card-two"), 1);
          assert.strictEqual(fixesStartedFor(yield* h.commands, "card-two").length, 0);

          // CI passes on the ladder's next rung: the head merges and exactly one card wakes.
          states.delete(284);
          yield* TestClock.adjust(RUNG_ONE);
          yield* h.reactor.drain;
          board = yield* h.board;
          assert.strictEqual(stageOf(board, "card-one"), DONE);
          assert.strictEqual(fixesStartedFor(yield* h.commands, "card-two").length, 1);
          assert.strictEqual(stayOf(board, "card-two")?.queuedAt, null);
          assert.strictEqual(fixesStartedFor(yield* h.commands, "card-three").length, 0);
          assert.isNotNull(stayOf(board, "card-three")?.queuedAt ?? null);
        }),
    );
  },
);

it.effect("cards on different bases fix their conflicts at once", () =>
  withGovernor(
    queueSetup({
      cards: [
        queueCard("card-one"),
        queueCard("card-two", {
          worktree: { ...readyWorktree("card-two"), baseRefName: "develop" },
          baseBranch: "develop",
        }),
      ],
      states: new Map([
        [284, conflictState()],
        [285, conflictState()],
      ]),
      bases: new Map([["card-two", "develop"]]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(startedFixes(yield* h.commands).length, 2);
        assert.strictEqual(stayOf(yield* h.board, "card-two")?.queuedAt, null);
      }),
  ),
);

it.effect("a branch update queues like a conflict fix; a CI fix never queues", () =>
  withGovernor(
    queueSetup({
      cards: [queueCard("card-one"), queueCard("card-two"), queueCard("card-three")],
      states: new Map([
        [284, behindState()],
        [285, behindState()],
        [286, probe({ passed: 1, failed: 1 })],
      ]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const commands = yield* h.commands;
        assert.include(
          String(fixesStartedFor(commands, "card-one")[0]?.commandId),
          "branch-update",
        );
        assert.strictEqual(fixesStartedFor(commands, "card-two").length, 0);
        assert.isNotNull(stayOf(yield* h.board, "card-two")?.queuedAt ?? null);
        assert.include(String(fixesStartedFor(commands, "card-three")[0]?.commandId), "checks-fix");
      }),
  ),
);

it.effect(
  "Start now fixes alongside the head, and its merge wakes nobody while the head holds",
  () => {
    const states = new Map<number, BoardMergeState>([
      [284, conflictState()],
      [285, conflictState()],
      [286, conflictState()],
    ]);
    return withGovernor(
      {
        ...queueSetup({ cards: QUEUE_CARDS.map((id) => queueCard(id)), states }),
        initialShells: queueShells(QUEUE_CARDS),
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.drain;
          const result = yield* h.reactor.mergeQueueStartNow(BoardCardId.make("card-two"));
          assert.strictEqual(result.outcome, "conflict");
          assert.strictEqual(fixesStartedFor(yield* h.commands, "card-two").length, 1);
          assert.strictEqual(stayOf(yield* h.board, "card-two")?.queuedAt, null);

          yield* withFixStep(h, "card-two");
          states.delete(285);
          yield* h.pumpDomain(fixCompletedOn("card-two", 2));
          assert.strictEqual(stageOf(yield* h.board, "card-two"), DONE);
          // card-one still holds the base, so card-three keeps waiting.
          assert.strictEqual(fixesStartedFor(yield* h.commands, "card-three").length, 0);
          assert.isNotNull(stayOf(yield* h.board, "card-three")?.queuedAt ?? null);
        }),
    );
  },
);

it.effect("a Merge click on a queued card keeps its place and restarts its follow-up count", () =>
  withGovernor(
    queueSetup({
      cards: [
        // The head: its fix ran this stay, and its merge waits on CI.
        queueCard("card-one", {
          mergeStay: { ...emptyBoardCardMergeStay(null), conflictFixes: 1, fixBaseTip: "main" },
        }),
        queueCard("card-two", {
          mergeStay: { ...emptyBoardCardMergeStay(null), baseFollowUps: 3, queuedAt: QUEUED_AT },
        }),
      ],
      states: new Map([
        [284, probe({ pending: 1, passed: 1 })],
        [285, conflictState()],
      ]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const result = yield* h.reactor.mergePullRequest(BoardCardId.make("card-two"));
        assert.deepStrictEqual(result, {
          outcome: "queued",
          behindCardId: BoardCardId.make("card-one"),
        });
        const stay = stayOf(yield* h.board, "card-two");
        assert.strictEqual(stay?.queuedAt, QUEUED_AT);
        assert.strictEqual(stay?.baseFollowUps, 0);
        assert.strictEqual(attemptsOn(yield* h.mergeAttempts, "card-two"), 0);
      }),
  ),
);

it.effect("a card that let go of its base waits behind the head for its follow-up fix", () =>
  withGovernor(
    queueSetup({
      cards: [
        // The head: its fix ran this stay, and its merge waits on CI.
        queueCard("card-one", {
          mergeStay: { ...emptyBoardCardMergeStay(null), conflictFixes: 1, fixBaseTip: "main" },
        }),
        // Fixed against an older base, then held for a human: it no longer holds the base.
        queueCard("card-two", {
          mergeStay: { ...emptyBoardCardMergeStay(null), conflictFixes: 1, fixBaseTip: "tip-old" },
          autoMergeHold: hardHold({ stop: "fix-failed", headSha: null }),
        }),
      ],
      states: new Map([
        [284, probe({ pending: 1, passed: 1 })],
        [285, conflictState()],
      ]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const result = yield* h.reactor.mergePullRequest(BoardCardId.make("card-two"));
        assert.deepStrictEqual(result, {
          outcome: "queued",
          behindCardId: BoardCardId.make("card-one"),
        });
        yield* h.reactor.drain;
        assert.strictEqual(fixesStartedFor(yield* h.commands, "card-two").length, 0);
        const stay = stayOf(yield* h.board, "card-two");
        assert.isNotNull(stay?.queuedAt ?? null);
        assert.strictEqual(stay?.baseFollowUps, 0);
      }),
  ),
);

it.effect("a fix the base moved under runs again, without spending a fix", () => {
  const states = new Map<number, BoardMergeState>([[284, conflictState()]]);
  return withGovernor(
    {
      ...queueSetup({ cards: [queueCard("card-one")], states }),
      initialShells: queueShells(["card-one"]),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(startedFixes(yield* h.commands).length, 1);
        // Another merge landed on the base while the fix ran, and it conflicts again.
        h.setBaseTip("main", "tip-two");
        yield* withFixStep(h, "card-one");
        yield* h.pumpDomain(fixCompletedOn("card-one", 2));
        const started = startedFixes(yield* h.commands);
        assert.strictEqual(started.length, 2);
        assert.include(String(started[1]?.commandId), "merge-base-follow-up");
        const stay = stayOf(yield* h.board, "card-one");
        assert.strictEqual(stay?.conflictFixes, 1);
        assert.strictEqual(stay?.baseFollowUps, 1);
        assert.strictEqual(stay?.fixBaseTip, "tip-two");
        assert.strictEqual(holdOf(yield* h.board), null);
      }),
  );
});

it.effect("a moved base with no proven conflict runs no follow-up", () => {
  const states = new Map<number, BoardMergeState>([[284, conflictState()]]);
  return withGovernor(
    {
      ...queueSetup({ cards: [queueCard("card-one")], states }),
      initialShells: queueShells(["card-one"]),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        h.setBaseTip("main", "tip-two");
        // A stale refusal right after the agent's push: the probe no longer says conflict.
        states.set(284, probe({ passed: 2 }));
        yield* withFixStep(h, "card-one");
        yield* h.pumpDomain(fixCompletedOn("card-one", 2));
        assert.strictEqual(startedFixes(yield* h.commands).length, 1);
        assert.strictEqual(stayOf(yield* h.board, "card-one")?.baseFollowUps, 0);
      }),
  );
});

it.effect("after 10 follow-ups the merge holds for a human, and the queue moves on", () =>
  withGovernor(
    {
      ...queueSetup({
        cards: [
          queueCard("card-one", {
            mergeStay: {
              ...emptyBoardCardMergeStay(null),
              conflictFixes: 1,
              fixBaseTip: "tip-before",
              baseFollowUps: 10,
            },
          }),
          queueCard("card-two", {
            mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: QUEUED_AT },
          }),
        ],
        states: new Map([
          [284, conflictState()],
          [285, conflictState()],
        ]),
      }),
    },
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const hold = holdOf(yield* h.board, "card-one");
        assert.strictEqual(hold?.retryAt, null);
        assert.include(hold?.reason ?? "", "10 follow-ups");
        assert.strictEqual(fixesStartedFor(yield* h.commands, "card-one").length, 0);
        assert.strictEqual(fixesStartedFor(yield* h.commands, "card-two").length, 1);
      }),
  ),
);

it.effect(
  "a board merge steers a running fix on the same base, and a steer failure is harmless",
  () =>
    withGovernor(
      {
        ...queueSetup({
          cards: [
            queueCard("card-one"),
            // Unarmed and clean: it merges only when clicked.
            { ...cardAtMerge({ id: "card-two" }), orderKey: "card-two" },
            queueCard("card-three", {
              worktree: { ...readyWorktree("card-three"), baseRefName: "develop" },
              baseBranch: "develop",
            }),
          ],
          states: new Map([
            [284, conflictState()],
            [286, conflictState()],
          ]),
          bases: new Map([["card-three", "develop"]]),
        }),
        // card-one's thread is gone, so the steer itself fails.
        initialShells: queueShells(["card-three"]),
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.drain;
          yield* withFixStep(h, "card-one");
          yield* withFixStep(h, "card-three");
          const result = yield* h.reactor.mergePullRequest(BoardCardId.make("card-two"));
          assert.strictEqual(result.outcome, "merged");
          const steers = (yield* h.commands).flatMap((command) =>
            command.type === "thread.send" && command.delivery === "steer" ? [command] : [],
          );
          assert.deepStrictEqual(
            steers.map((command) => String(command.threadId)),
            ["thread-card-one"],
          );
          assert.include(String(steers[0]?.text), "just moved (CARD-TWO merged)");
        }),
    ),
);

it.effect("a fix waiting on a human does not get the base-moved steer", () =>
  withGovernor(
    queueSetup({
      cards: [queueCard("card-one"), { ...cardAtMerge({ id: "card-two" }), orderKey: "card-two" }],
      states: new Map([[284, conflictState()]]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        yield* withFixStep(h, "card-one", "awaiting-input");
        yield* h.reactor.mergePullRequest(BoardCardId.make("card-two"));
        assert.isFalse(
          (yield* h.commands).some(
            (command) => command.type === "thread.send" && command.delivery === "steer",
          ),
        );
      }),
  ),
);

it.effect("a head waiting on a human lets the next card start", () =>
  withGovernor(
    queueSetup({
      cards: [queueCard("card-one"), queueCard("card-two")],
      states: new Map([
        [284, conflictState()],
        [285, conflictState()],
      ]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(fixesStartedFor(yield* h.commands, "card-two").length, 0);
        // The fix step landed and then stopped to ask: `beginStageRun` consumed the arm.
        yield* withFixStep(h, "card-one", "awaiting-input");
        yield* h.reactor.tick;
        yield* h.reactor.drain;
        assert.strictEqual(fixesStartedFor(yield* h.commands, "card-two").length, 1);
      }),
  ),
);

it.effect("a queue place survives a restart and is woken on boot when nothing holds the base", () =>
  withGovernor(
    queueSetup({
      cards: [
        queueCard("card-two", {
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: QUEUED_AT },
        }),
      ],
      states: new Map(),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(attemptsOn(yield* h.mergeAttempts, "card-two"), 1);
        assert.strictEqual(stageOf(yield* h.board, "card-two"), DONE);
      }),
  ),
);

it.effect("switching Auto-merge off gives up its queue place; a person's place stays", () =>
  withGovernor(
    queueSetup({
      cards: [
        // Queued by Auto-merge, which was then switched off.
        queueCard("card-one", {
          ...cardAtMerge({ autoMerge: false, id: "card-one" }),
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: QUEUED_AT },
        }),
        // Queued by a person's Merge click on an unarmed card.
        queueCard("card-two", {
          ...cardAtMerge({ autoMerge: false, id: "card-two" }),
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: QUEUED_AT, queuedByHand: true },
        }),
      ],
      states: new Map(),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(attemptsOn(yield* h.mergeAttempts, "card-one"), 0);
        assert.strictEqual(stayOf(yield* h.board, "card-one")?.queuedAt, null);
        assert.strictEqual(stageOf(yield* h.board, "card-one"), MERGE);
        assert.strictEqual(stageOf(yield* h.board, "card-two"), DONE);
      }),
  ),
);

it.effect("a blocked queued card keeps its place, and the next card is woken instead", () =>
  withGovernor(
    queueSetup({
      cards: [
        queueCard("card-one", {
          blocked: true,
          dependsOn: [BoardCardId.make("dep")],
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: QUEUED_AT },
        }),
        queueCard("card-two", {
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: "2026-01-02T00:00:00.000Z" },
        }),
        makeBoardCard({ id: "dep", stage: BUILDING, orderKey: "b" }),
      ],
      states: new Map(),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(attemptsOn(yield* h.mergeAttempts, "card-one"), 0);
        assert.strictEqual(stayOf(yield* h.board, "card-one")?.queuedAt, QUEUED_AT);
        assert.strictEqual(stageOf(yield* h.board, "card-two"), DONE);
      }),
  ),
);

// T3O-159: a card eliminated while queued must not merge inside the undo window.
it.effect("a suspended queued card keeps its place and is not merged; the next card is woken", () =>
  withGovernor(
    queueSetup({
      cards: [
        queueCard("card-one", {
          suspension: {
            kind: "eliminating",
            at: QUEUED_AT,
            commitAt: "2099-01-01T00:00:00.000Z",
            resumeStep: false,
          },
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: QUEUED_AT },
        }),
        queueCard("card-two", {
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: "2026-01-02T00:00:00.000Z" },
        }),
      ],
      states: new Map(),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        yield* h.reactor.tick;
        yield* h.reactor.drain;
        assert.strictEqual(attemptsOn(yield* h.mergeAttempts, "card-one"), 0);
        assert.strictEqual(stayOf(yield* h.board, "card-one")?.queuedAt, QUEUED_AT);
        assert.strictEqual(stageOf(yield* h.board, "card-one"), MERGE);
        assert.strictEqual(stageOf(yield* h.board, "card-two"), DONE);
      }),
  ),
);

it.effect("Start now on a card that is not queued queues it behind the head", () =>
  withGovernor(
    queueSetup({
      cards: [
        queueCard("card-one", {
          mergeStay: { ...emptyBoardCardMergeStay(null), conflictFixes: 1, fixBaseTip: "main" },
        }),
        // Unarmed, so only the click asks for its merge.
        queueCard("card-two", cardAtMerge({ autoMerge: false, id: "card-two" })),
      ],
      states: new Map([
        [284, probe({ pending: 1, passed: 1 })],
        [285, conflictState()],
      ]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        const result = yield* h.reactor.mergeQueueStartNow(BoardCardId.make("card-two"));
        assert.deepStrictEqual(result, {
          outcome: "queued",
          behindCardId: BoardCardId.make("card-one"),
        });
        assert.strictEqual(fixesStartedFor(yield* h.commands, "card-two").length, 0);
        assert.isTrue(stayOf(yield* h.board, "card-two")?.queuedByHand ?? false);
      }),
  ),
);

it.effect("a queue place left from an earlier stay is not a queue place", () =>
  withGovernor(
    queueSetup({
      cards: [
        queueCard("card-two", {
          stageEnteredAt: NOW,
          mergeStay: {
            ...emptyBoardCardMergeStay("1999-01-01T00:00:00.000Z"),
            fixBaseTip: "main",
            queuedAt: QUEUED_AT,
          },
        }),
      ],
      states: new Map(),
    }),
    (h) =>
      Effect.gen(function* () {
        // The merge gate attempts it like any armed card: the old stay neither queues it nor
        // makes it a head.
        yield* h.reactor.drain;
        assert.strictEqual(stageOf(yield* h.board, "card-two"), DONE);
      }),
  ),
);

it.effect("a queued card whose pull request merged elsewhere moves on to Done", () =>
  withGovernor(
    queueSetup({
      cards: [
        queueCard("card-one", {
          mergeStay: { ...emptyBoardCardMergeStay(null), conflictFixes: 1, fixBaseTip: "main" },
        }),
        queueCard("card-two", {
          pullRequest: { ...mergedLink, number: 285, headBranch: "board/card-two" },
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: QUEUED_AT },
        }),
      ],
      states: new Map([[284, probe({ pending: 1, passed: 1 })]]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(stageOf(yield* h.board, "card-two"), DONE);
        assert.strictEqual(attemptsOn(yield* h.mergeAttempts, "card-two"), 0);
      }),
  ),
);

it.effect("an unarmed card refused when its turn comes says so on the card", () =>
  withGovernor(
    queueSetup({
      cards: [
        {
          ...cardAtMerge({ id: "card-two" }),
          orderKey: "card-two",
          mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: QUEUED_AT, queuedByHand: true },
        },
      ],
      states: new Map([[285, probe({ passed: 2 })]]),
    }),
    (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.strictEqual(attemptsOn(yield* h.mergeAttempts, "card-two"), 1);
        assert.isTrue(
          (yield* h.commands).some(
            (command) =>
              command.type === "board.card.record-note" &&
              command.detail.includes("Its turn in the merge queue came"),
          ),
        );
      }),
  ),
);
