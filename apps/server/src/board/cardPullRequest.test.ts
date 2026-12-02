/**
 * The card's pull request link, the Merge button, and branch cleanup at Done, through the live
 * reactor and the stateful engine double (`withGovernor`). The forge is stubbed through
 * `BoardPullRequestGateway`; why a merge was refused comes from a `mergeState` fixture, not prose.
 */
import { assert, it, describe } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";

import {
  BOARD_CHECKS_FIX_STEP_LABEL,
  BOARD_CONFLICT_STEP_LABEL,
  DEFAULT_BOARD_CHECKS_FIX_PROMPT,
  DEFAULT_BOARD_BRANCH_UPDATE_PROMPT,
  BOARD_BRANCH_UPDATE_STEP_LABEL,
  BOARD_SEED_STAGE_IDS,
  EMPTY_BOARD_STATE,
  ProviderInstanceId,
  ThreadId,
  type BoardCard,
  BoardCardId,
  type BoardCardStepState,
  type VcsStatusChangeRequest,
} from "@t3tools/contracts";

import {
  cardMoved,
  codexStep,
  makeBoardCard,
  readyWorktree,
  settingsWith,
  withGovernor,
  type HarnessCommand,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";
import { fakeThreadState } from "./threadGateway.testkit.ts";
import type { BoardMergeState } from "./boardMergeState.ts";

const openPr: VcsStatusChangeRequest = {
  number: 284,
  title: "Pre-commit format and lint gate",
  url: "https://github.com/acme/repo/pull/284",
  baseRef: "main",
  headRef: "board/card-1",
  state: "open",
};

/** A refused merge, as the host reports it afterwards. `mergeFailure`
    only makes the merge fail; this is what the board reads to decide what to do
    about it. */
const refusal = (input: {
  readonly blockedReason?: BoardMergeState["blockedReason"];
  readonly failed?: number;
  readonly updateRequired?: boolean;
}): BoardMergeState => {
  const failed = input.failed ?? 0;
  return {
    mergeable: input.blockedReason === undefined ? "mergeable" : "blocked",
    blockedReason: input.blockedReason ?? null,
    checks: {
      total: failed + 1,
      passed: 1,
      pending: 0,
      failed,
      failing: failed > 0 ? ["ci"] : [],
      running: [],
    },
    headSha: "sha-one",
    checksUnread: false,
    ...(input.updateRequired === undefined ? {} : { updateRequired: input.updateRequired }),
  };
};

const settings = (
  merge?: Parameters<typeof settingsWith>[0]["merge"],
  worktreeAtDone?: Parameters<typeof settingsWith>[0]["worktreeAtDone"],
) =>
  settingsWith({
    building: [codexStep],
    globalMaxConcurrent: 4,
    ...(merge === undefined ? {} : { merge }),
    ...(worktreeAtDone === undefined ? {} : { worktreeAtDone }),
  });

const cardInMerge = (): BoardCard =>
  makeBoardCard({
    id: "card-1",
    stage: String(BOARD_SEED_STAGE_IDS.merge),
    orderKey: "m",
    worktree: readyWorktree("card-1"),
  });

/** A running step in the merge stage — what a human gets by restarting the
    stage thread by hand. The step id IS the stage id. */
const runningMergeStep = (cardId: BoardCardId): BoardCardStepState => ({
  cardId,
  stepId: String(BOARD_SEED_STAGE_IDS.merge),
  stepLabel: "Ready for merge",
  stageLabel: "Ready for merge",
  attempt: 1,
  stallCount: 0,
  stageEntryRecoveries: 0,
  humanTurnAt: null,
  lastNudgeAt: null,
  baseTipAtRoundStart: null,
  lastError: null,
  awaitingReason: "question" as const,
  stalledReason: "gave-up" as const,
  retryAt: null,
  prompt: "resolve the conflicts",
  providerInstanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-codex",
  mode: "build",
  runtimeMode: "auto",
  humanInLoop: false,
  maxAttempts: 3,
  timeoutMs: 1_000,
  threadId: ThreadId.make("thread-1"),
  status: "running",
  slotHeld: true,
  forceStart: false,
  queuedBy: null,
  queuedDetail: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

/** The on-demand kickoff signal a Merge-click conflict dispatches. */
const stageThreadRequested = (card: BoardCard, sequence: number): HarnessEvent =>
  ({
    type: "board.card-stage-thread-requested",
    sequence,
    payload: { cardId: card.id, stage: card.stage },
  }) as unknown as HarnessEvent;

const mergeStepCompleted = (cardId: BoardCardId, sequence: number): HarnessEvent =>
  ({
    type: "board.card-step-completed",
    sequence,
    payload: {
      cardId,
      completion: {
        cardId,
        stepId: String(BOARD_SEED_STAGE_IDS.merge),
        outcome: "succeeded",
        summary: "resolved the conflicts",
        payload: null,
        threadId: ThreadId.make("thread-1"),
        completedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  }) as unknown as HarnessEvent;

const recordedPullRequests = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter((command) => command.type === "board.card.record-pull-request");

/** The activity-rail notes branch cleanup reports — its only observable. */
const branchCleanupNotes = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter(
    (command) =>
      command.type === "board.card.record-note" && command.kind === "card-branch-deleted",
  );

const movesTo = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.flatMap((command) =>
    command.type === "board.card.move" ? [String(command.toStage)] : [],
  );

describe("card ↔ pull request link", () => {
  it.effect("records the pull request a branch lookup finds", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.refreshPullRequest(cardInMerge().id);
          const board = yield* h.board;
          const card = board.cards[0]!;
          assert.equal(card.pullRequest?.number, 284);
          assert.equal(card.pullRequest?.state, "open");
          assert.equal(card.pullRequest?.url, openPr.url);
          assert.equal(card.pullRequest?.title, openPr.title);
        }),
    ),
  );

  // A refresh that found no pull request and one that could not reach the forge are different
  // facts, and only the second is worth retrying.
  describe("what the refresh reports", () => {
    it.effect("names the pull request it found", () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            const outcome = yield* h.reactor.refreshPullRequest(cardInMerge().id);
            assert.deepEqual(outcome, { outcome: "linked", number: 284 });
          }),
      ),
    );

    it.effect("reports a branch the forge has no pull request for", () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: null,
        },
        (h) =>
          Effect.gen(function* () {
            const outcome = yield* h.reactor.refreshPullRequest(cardInMerge().id);
            assert.deepEqual(outcome, { outcome: "none" });
          }),
      ),
    );

    it.effect("reports a lookup failure in the forge's own words, keeping the link", () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: { failWith: "GitHub API rate limit exceeded." },
        },
        (h) =>
          Effect.gen(function* () {
            const outcome = yield* h.reactor.refreshPullRequest(cardInMerge().id);
            assert.deepEqual(outcome, {
              outcome: "lookup-failed",
              detail: "GitHub API rate limit exceeded.",
            });
            // Unchanged behaviour: a failure records nothing, so a rate limit
            // cannot blank a card's badge.
            assert.equal(recordedPullRequests(yield* h.commands).length, 0);
          }),
      ),
    );

    it.effect("reports a card with no worktree as having no branch to look up", () =>
      withGovernor(
        {
          board: {
            nextCardNumberByProject: {},
            cards: [{ ...cardInMerge(), worktree: null }],
          },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            const outcome = yield* h.reactor.refreshPullRequest(cardInMerge().id);
            assert.deepEqual(outcome, { outcome: "no-branch" });
            assert.deepEqual(yield* h.pullRequestLookups, []);
          }),
      ),
    );

    it.effect("reports an unknown card rather than pretending it looked", () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            const outcome = yield* h.reactor.refreshPullRequest(
              "card-does-not-exist" as BoardCardId,
            );
            assert.deepEqual(outcome, { outcome: "unknown-card" });
          }),
      ),
    );
  });

  describe("a cached none against an open link (T3O-148)", () => {
    const linkedCard = (): BoardCard => ({
      ...cardInMerge(),
      pullRequest: {
        number: 284,
        url: openPr.url,
        state: "open",
        title: openPr.title,
        headBranch: openPr.headRef,
        baseRef: openPr.baseRef,
        checkedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    it.effect.each([
      ["a forced hit keeps it", openPr, 284, "linked"],
      ["a forced none clears it", null, undefined, "none"],
      ["a forced failure keeps it", { failWith: "unknown host" }, 284, "lookup-failed"],
    ] as const)("%s", ([, forced, number, outcome]) =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [linkedCard()] },
          settings: settings(),
          pullRequestOf: (lookup) => (lookup?.forced === true ? forced : null),
        },
        (h) =>
          Effect.gen(function* () {
            const result = yield* h.reactor.refreshPullRequest(linkedCard().id);
            assert.equal(result.outcome, outcome);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.number, number);
            assert.deepEqual(yield* h.pullRequestLookups, [{ forced: false }, { forced: true }]);
          }),
      ),
    );

    it.effect("a failed lookup keeps it, without asking twice", () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [linkedCard()] },
          settings: settings(),
          pullRequest: { failWith: "unknown host" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(linkedCard().id);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.number, 284);
            assert.deepEqual(yield* h.pullRequestLookups, [{ forced: false }]);
          }),
      ),
    );

    it.effect("a card with no link makes one lookup", () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: null,
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(cardInMerge().id);
            assert.deepEqual(yield* h.pullRequestLookups, [{ forced: false }]);
          }),
      ),
    );
  });

  // T3o: "Check again" is a human asking whether the answer they were
  // just given is still true. Answering that out of the cache that produced it
  // — or out of the failure backoff — is a button that does nothing.
  describe("the forced re-check", () => {
    it.effect("bypasses the cache when a human asks again", () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: null,
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(cardInMerge().id);
            yield* h.reactor.refreshPullRequest(cardInMerge().id, { force: true });
            assert.deepEqual(yield* h.pullRequestLookups, [{ forced: false }, { forced: true }]);
          }),
      ),
    );

    it.effect("leaves the automatic refresh on the cached path", () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: null,
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(cardInMerge().id);
            yield* h.reactor.refreshPullRequest(cardInMerge().id);
            assert.deepEqual(yield* h.pullRequestLookups, [{ forced: false }, { forced: false }]);
          }),
      ),
    );

    it.effect("finds the pull request a forced re-check turns up", () =>
      Effect.gen(function* () {
        // The shape this card was actually filed about: the board looked, was
        // told there was no pull request, and the human can now make it look
        // again and get a link.
        let found: VcsStatusChangeRequest | null = null;
        yield* withGovernor(
          {
            board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
            settings: settings(),
            pullRequestOf: () => found,
          },
          (h) =>
            Effect.gen(function* () {
              assert.deepEqual(yield* h.reactor.refreshPullRequest(cardInMerge().id), {
                outcome: "none",
              });
              found = openPr;
              assert.deepEqual(
                yield* h.reactor.refreshPullRequest(cardInMerge().id, { force: true }),
                { outcome: "linked", number: 284 },
              );
              assert.equal((yield* h.board).cards[0]!.pullRequest?.number, 284);
            }),
        );
      }),
    );
  });

  it.effect("records a title-only change from a later lookup", () =>
    Effect.gen(function* () {
      const untitled = {
        ...cardInMerge(),
        pullRequest: {
          number: openPr.number,
          url: openPr.url,
          state: openPr.state,
          title: null,
          headBranch: openPr.headRef,
          baseRef: openPr.baseRef,
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [untitled] },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(untitled.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 1);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.title, openPr.title);
            yield* h.reactor.refreshPullRequest(untitled.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 1);
          }),
      );
    }),
  );

  it.effect("records nothing when a second lookup finds the same pull request", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
      },
      (h) =>
        Effect.gen(function* () {
          // The refresh triggers fire on every step boundary, stage move and
          // card open; the overwhelming majority find exactly what the card
          // already holds. Landing an event for each would bloat the log and
          // republish a shell delta per card open for no change at all.
          yield* h.reactor.refreshPullRequest(cardInMerge().id);
          yield* h.reactor.refreshPullRequest(cardInMerge().id);
          yield* h.reactor.refreshPullRequest(cardInMerge().id);
          assert.equal(recordedPullRequests(yield* h.commands).length, 1);
        }),
    ),
  );

  it.effect("records nothing when the link lands WHILE the lookup is in flight", () =>
    Effect.gen(function* () {
      // Two refreshes can overlap across the forge round trip, and only one can record. The refresh
      // re-reads the card after the lookup, so the loser sees its answer already recorded instead of
      // dispatching a command the decider can only refuse.
      let duringLookup: Effect.Effect<void> = Effect.void;
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: openPr,
          onPullRequestLookup: Effect.suspend(() => duringLookup),
        },
        (h) =>
          Effect.gen(function* () {
            // Stand in for the trigger that got there first: the link is on the
            // card by the time our lookup answers. Fires once — the refresh
            // path may look up again, and a hook that kept re-writing would be
            // asserting about the hook rather than the reactor.
            duringLookup = Ref.update(h.model, (model) => ({
              ...model,
              board: {
                ...model.board!,
                cards: model.board!.cards.map((card) => ({
                  ...card,
                  pullRequest: {
                    number: openPr.number,
                    url: openPr.url,
                    state: openPr.state,
                    title: openPr.title,
                    headBranch: openPr.headRef,
                    baseRef: openPr.baseRef,
                    checkedAt: "2026-01-01T00:00:00.000Z",
                  },
                })),
              },
            })).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  duringLookup = Effect.void;
                }),
              ),
            );
            yield* h.reactor.refreshPullRequest(cardInMerge().id);
            assert.deepEqual(recordedPullRequests(yield* h.commands), []);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.number, openPr.number);
          }),
      );
    }),
  );

  it.effect("keeps the last known link when the lookup FAILS", () =>
    Effect.gen(function* () {
      // First establish a link, then re-run with a failing gateway. A rate
      // limit or a network blip must leave the badge alone: "we looked and
      // there is none" and "we could not look" are different answers, and
      // recording the first over an existing link would blank a card's PR.
      const linked = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "open" as const,
          title: openPr.title,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [linked] },
          settings: settings(),
          pullRequest: { failWith: "API rate limit exceeded" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(linked.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 0);
            const board = yield* h.board;
            assert.equal(board.cards[0]!.pullRequest?.number, 284);
          }),
      );
    }),
  );

  it.effect("still refreshes a card whose worktree was reclaimed", () =>
    Effect.gen(function* () {
      // Reclaim nulls `path`, not `branch`, and such a card can still be
      // merged — so freezing its PR link at whatever it last said would leave
      // a Merge button acting on stale state.
      const reclaimed = {
        ...cardInMerge(),
        worktree: {
          branch: "board/card-1",
          baseRefName: "main",
          path: null,
          status: "reclaimed" as const,
          attempts: 1,
          lastError: null,
          reclaimBlockedReason: null,
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [reclaimed] },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(reclaimed.id);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.number, 284);
          }),
      );
    }),
  );

  it.effect("never looks up a card with no worktree", () =>
    Effect.gen(function* () {
      const branchless = makeBoardCard({
        id: "card-1",
        stage: String(BOARD_SEED_STAGE_IDS.ready),
        orderKey: "m",
      });
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [branchless] },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            // No branch pushed means nothing to look up — the first of the
            // cheap refusals that keep the lookup set bounded by cards
            // actually in flight.
            yield* h.reactor.refreshPullRequest(branchless.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 0);
          }),
      );
    }),
  );

  it.effect("stops looking up a card whose pull request is merged", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: openPr.title,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          // A gateway that would answer with something DIFFERENT if asked, so
          // an absent record proves the lookup was skipped rather than that it
          // ran and found no change.
          pullRequest: { ...openPr, number: 999 },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(merged.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 0);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.number, 284);
          }),
      );
    }),
  );

  it.effect("keeps a merged pull request when a title backfill lookup fails", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          // Branch is gone (Done reclaimed the worktree, cleanup deleted
          // board/<key>), so a branch lookup answers "there is none". That is
          // not permission to unlink a merge that already landed.
          pullRequest: null,
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(merged.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 0);
            assert.equal((yield* h.pullRequestLookups).length, 0);
            assert.deepEqual(yield* h.pullRequestGets, [{ number: 284, forced: false }]);
            const card = (yield* h.board).cards[0]!;
            assert.equal(card.pullRequest?.number, 284);
            assert.equal(card.pullRequest?.state, "merged");
          }),
      );
    }),
  );

  it.effect("keeps a merged pull request when a title backfill finds a different number", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          pullRequestByNumber: { ...openPr, number: 999, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(merged.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 0);
            const card = (yield* h.board).cards[0]!;
            assert.equal(card.pullRequest?.number, 284);
            assert.equal(card.pullRequest?.state, "merged");
          }),
      );
    }),
  );

  it.effect("keeps a merged pull request when a title backfill finds the same number closed", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          pullRequestByNumber: { ...openPr, state: "closed" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(merged.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 0);
            const card = (yield* h.board).cards[0]!;
            assert.equal(card.pullRequest?.number, 284);
            assert.equal(card.pullRequest?.state, "merged");
          }),
      );
    }),
  );

  it.effect(
    "keeps a merged pull request when a title backfill finds the same number still open",
    () =>
      Effect.gen(function* () {
        const merged = {
          ...cardInMerge(),
          pullRequest: {
            number: 284,
            url: openPr.url,
            state: "merged" as const,
            title: null,
            headBranch: "board/card-1",
            baseRef: "main",
            checkedAt: "2026-01-01T00:00:00.000Z",
          },
        };
        yield* withGovernor(
          {
            board: { nextCardNumberByProject: {}, cards: [merged] },
            settings: settings(),
            // lastGoodSummary can still say "open" after the merge landed.
            // Writing that over the recorded merge would let the next branch
            // lookup unlink it.
            pullRequestByNumber: openPr,
          },
          (h) =>
            Effect.gen(function* () {
              yield* h.reactor.refreshPullRequest(merged.id);
              assert.equal(recordedPullRequests(yield* h.commands).length, 0);
              assert.deepEqual(yield* h.pullRequestGets, [{ number: 284, forced: false }]);
              const card = (yield* h.board).cards[0]!;
              assert.equal(card.pullRequest?.number, 284);
              assert.equal(card.pullRequest?.state, "merged");
              assert.equal(card.pullRequest?.title, null);
            }),
        );
      }),
  );

  it.effect(
    "keeps a merged pull request when a stale same-number branch lookup finds it still open",
    () =>
      Effect.gen(function* () {
        // The lookup started while the link was still open. A second refresh
        // records merged (and Done may delete board/<key>) before this find
        // answers with the held open summary. Writing that over the merge
        // would let the next branch lookup — which then finds none — unlink it.
        const linked = {
          ...cardInMerge(),
          pullRequest: {
            number: 284,
            url: openPr.url,
            state: "open" as const,
            title: openPr.title,
            headBranch: "board/card-1",
            baseRef: "main",
            checkedAt: "2026-01-01T00:00:00.000Z",
          },
        };
        let duringLookup: Effect.Effect<void> = Effect.void;
        let findAnswer: VcsStatusChangeRequest | null = openPr;
        yield* withGovernor(
          {
            board: { nextCardNumberByProject: {}, cards: [linked] },
            settings: settings(),
            pullRequestOf: () => findAnswer,
            onPullRequestLookup: Effect.suspend(() => duringLookup),
          },
          (h) =>
            Effect.gen(function* () {
              duringLookup = Ref.update(h.model, (model) => ({
                ...model,
                board: {
                  ...model.board!,
                  cards: model.board!.cards.map((card) => ({
                    ...card,
                    pullRequest: {
                      number: 284,
                      url: openPr.url,
                      state: "merged" as const,
                      title: openPr.title,
                      headBranch: "board/card-1",
                      baseRef: "main",
                      checkedAt: "2026-01-01T00:00:00.000Z",
                    },
                  })),
                },
              })).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    duringLookup = Effect.void;
                  }),
                ),
              );
              yield* h.reactor.refreshPullRequest(linked.id);
              assert.equal(recordedPullRequests(yield* h.commands).length, 0);
              assert.equal((yield* h.board).cards[0]!.pullRequest?.state, "merged");
              findAnswer = null;
              yield* h.reactor.refreshPullRequest(linked.id);
              assert.equal(recordedPullRequests(yield* h.commands).length, 0);
              const card = (yield* h.board).cards[0]!;
              assert.equal(card.pullRequest?.number, 284);
              assert.equal(card.pullRequest?.state, "merged");
            }),
        );
      }),
  );

  it.effect(
    "keeps a merged pull request when a stale same-number branch lookup finds it closed",
    () =>
      Effect.gen(function* () {
        const linked = {
          ...cardInMerge(),
          pullRequest: {
            number: 284,
            url: openPr.url,
            state: "open" as const,
            title: openPr.title,
            headBranch: "board/card-1",
            baseRef: "main",
            checkedAt: "2026-01-01T00:00:00.000Z",
          },
        };
        let duringLookup: Effect.Effect<void> = Effect.void;
        yield* withGovernor(
          {
            board: { nextCardNumberByProject: {}, cards: [linked] },
            settings: settings(),
            pullRequest: { ...openPr, state: "closed" },
            onPullRequestLookup: Effect.suspend(() => duringLookup),
          },
          (h) =>
            Effect.gen(function* () {
              duringLookup = Ref.update(h.model, (model) => ({
                ...model,
                board: {
                  ...model.board!,
                  cards: model.board!.cards.map((card) => ({
                    ...card,
                    pullRequest: {
                      number: 284,
                      url: openPr.url,
                      state: "merged" as const,
                      title: openPr.title,
                      headBranch: "board/card-1",
                      baseRef: "main",
                      checkedAt: "2026-01-01T00:00:00.000Z",
                    },
                  })),
                },
              })).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    duringLookup = Effect.void;
                  }),
                ),
              );
              yield* h.reactor.refreshPullRequest(linked.id);
              assert.equal(recordedPullRequests(yield* h.commands).length, 0);
              const card = (yield* h.board).cards[0]!;
              assert.equal(card.pullRequest?.number, 284);
              assert.equal(card.pullRequest?.state, "merged");
            }),
        );
      }),
  );

  it.effect("keeps a merged pull request when an overlapping open dispatch lands last", () =>
    Effect.gen(function* () {
      // Two refreshes both pass the reactor's post-lookup re-read while the
      // link is still open. The merged command is applied first; the open
      // snapshot is still sitting in the other command. The decider must
      // refuse that demotion, or the next null find unlinks the badge.
      const linked = cardInMerge();
      const openArrived = yield* Deferred.make<void>();
      const openHeld = yield* Deferred.make<void>();
      let firstFind = true;
      let later: VcsStatusChangeRequest | null = { ...openPr, state: "merged" };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [linked] },
          settings: settings(),
          pullRequestOf: () => {
            if (firstFind) {
              firstFind = false;
              return openPr;
            }
            return later;
          },
          onDispatch: (command) =>
            command.type === "board.card.record-pull-request" &&
            command.pullRequest?.state === "open"
              ? Deferred.succeed(openArrived, undefined).pipe(
                  Effect.andThen(Deferred.await(openHeld)),
                )
              : Effect.void,
        },
        (h) =>
          Effect.gen(function* () {
            const first = yield* h.reactor.refreshPullRequest(linked.id).pipe(Effect.forkChild);
            yield* Deferred.await(openArrived);
            yield* h.reactor.refreshPullRequest(linked.id);
            yield* Deferred.succeed(openHeld, undefined);
            yield* Fiber.join(first);
            const afterOverlap = (yield* h.board).cards[0]!;
            assert.equal(afterOverlap.pullRequest?.number, 284);
            assert.equal(afterOverlap.pullRequest?.state, "merged");
            later = null;
            yield* h.reactor.refreshPullRequest(linked.id);
            const card = (yield* h.board).cards[0]!;
            assert.equal(card.pullRequest?.number, 284);
            assert.equal(card.pullRequest?.state, "merged");
          }),
      );
    }),
  );

  it.effect("does not unlink a merged pull request after a stale open title backfill", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          pullRequest: null,
          pullRequestByNumber: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(merged.id);
            yield* h.reactor.refreshPullRequest(merged.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 0);
            assert.equal((yield* h.pullRequestLookups).length, 0);
            assert.deepEqual(yield* h.pullRequestGets, [
              { number: 284, forced: false },
              { number: 284, forced: false },
            ]);
            const card = (yield* h.board).cards[0]!;
            assert.equal(card.pullRequest?.number, 284);
            assert.equal(card.pullRequest?.state, "merged");
          }),
      );
    }),
  );

  it.effect("fills a missing merged title by number when the branch lookup would find none", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          pullRequest: null,
          pullRequestByNumber: { ...openPr, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(merged.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 1);
            assert.equal((yield* h.pullRequestLookups).length, 0);
            assert.deepEqual(yield* h.pullRequestGets, [{ number: 284, forced: false }]);
            const card = (yield* h.board).cards[0]!;
            assert.equal(card.pullRequest?.title, openPr.title);
            assert.equal(card.pullRequest?.state, "merged");
            assert.equal(card.pullRequest?.number, 284);
          }),
      );
    }),
  );

  it.effect("fills a missing title on a merged pull request", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          pullRequest: { ...openPr, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(merged.id);
            assert.equal(recordedPullRequests(yield* h.commands).length, 1);
            assert.equal((yield* h.pullRequestLookups).length, 0);
            assert.deepEqual(yield* h.pullRequestGets, [{ number: 284, forced: false }]);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.title, openPr.title);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.state, "merged");
          }),
      );
    }),
  );

  it.effect("forces a merged title backfill only for a human's re-check", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          // A forge that keeps failing leaves the title null, so every trigger
          // asks again. Automatic triggers must stay on the cached read.
          pullRequestByNumber: { failWith: "rate limited" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(merged.id);
            yield* h.reactor.refreshPullRequest(merged.id, { force: true });
            assert.deepEqual(yield* h.pullRequestGets, [
              { number: 284, forced: false },
              { number: 284, forced: true },
            ]);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.state, "merged");
          }),
      );
    }),
  );
});

describe("merging a card's pull request", () => {
  describe("merge strategy (T3O-80)", () => {
    const parent = (mergeStrategy: BoardCard["mergeStrategy"]) =>
      makeBoardCard({
        id: "card-parent",
        stage: String(BOARD_SEED_STAGE_IDS.building),
        orderKey: "a",
        mergeStrategy,
      });
    const child = (mergeStrategy: BoardCard["mergeStrategy"]): BoardCard => ({
      ...cardInMerge(),
      parentCardId: BoardCardId.make("card-parent"),
      mergeStrategy,
    });

    const mergesWith = (
      expected: string,
      input: {
        readonly cards: ReadonlyArray<BoardCard>;
        readonly stageStrategy?: BoardCard["mergeStrategy"];
      },
    ) =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [...input.cards] },
          settings: settings(
            input.stageStrategy == null ? undefined : { strategy: input.stageStrategy },
          ),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
            assert.equal(result.outcome, "merged");
            assert.deepStrictEqual(yield* h.mergeMethods, [expected]);
          }),
      );

    it.effect("merges with the merge stage's strategy when the card has none", () =>
      mergesWith("rebase", { cards: [cardInMerge()], stageStrategy: "rebase" }),
    );

    it.effect("falls back to squash when nothing is configured", () =>
      mergesWith("squash", { cards: [cardInMerge()] }),
    );

    it.effect("the card's own strategy wins over the merge stage's", () =>
      mergesWith("merge", {
        cards: [{ ...cardInMerge(), mergeStrategy: "merge" }],
        stageStrategy: "squash",
      }),
    );

    it.effect("a sub-board child inherits its parent's", () =>
      mergesWith("merge", { cards: [parent("merge"), child(null)], stageStrategy: "squash" }),
    );

    it.effect("a sub-board child's own strategy wins over its parent's", () =>
      mergesWith("rebase", {
        cards: [parent("merge"), child("rebase")],
        stageStrategy: "squash",
      }),
    );
  });

  it.effect("merges and advances the card to the next stage", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "merged");
          assert.deepStrictEqual(movesTo(yield* h.commands), [String(BOARD_SEED_STAGE_IDS.done)]);
          assert.equal((yield* h.mergeAttempts).length, 1);
        }),
    ),
  );

  it.effect("lands the merged card at the TOP of Done, above what finished before it", () =>
    withGovernor(
      {
        board: {
          nextCardNumberByProject: {},
          cards: [
            cardInMerge(),
            makeBoardCard({
              id: "card-finished-earlier",
              stage: String(BOARD_SEED_STAGE_IDS.done),
              orderKey: "m",
            }),
          ],
        },
        settings: settings(),
        pullRequest: openPr,
      },
      (h) =>
        Effect.gen(function* () {
          // The advance names no position, so the decider gives it the top of
          // Done — the card that just merged is the one you read
          // first, not one buried under a month of finished work.
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "merged");
          const cards = (yield* h.board).cards;
          const merged = cards.find((card) => card.id === cardInMerge().id);
          const earlier = cards.find((card) => card.id === "card-finished-earlier");
          assert.equal(merged?.stage, String(BOARD_SEED_STAGE_IDS.done));
          assert.isTrue(merged!.orderKey < earlier!.orderKey);
        }),
    ),
  );

  it.effect("reports a refusal, leaves the card put, and does NOT retry", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
        mergeFailure: "GitHub returned an error: At least 1 approving review is required.",
        // A refusal the detail cannot explain; failing CI starts a fix of its
        // own.
        mergeState: refusal({}),
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "refused");
          // The user reads the forge's own reason, not one the board guessed.
          assert.strictEqual(
            result.outcome === "refused" ? result.detail : "",
            "The forge refused the merge: GitHub returned an error: At least 1 approving review is required.",
          );
          // A block only a human can clear: the card stays where it is, and
          // nothing tries again on its own.
          assert.deepStrictEqual(movesTo(yield* h.commands), []);
          assert.equal((yield* h.mergeAttempts).length, 1);
        }),
    ),
  );

  it.effect("starts the conflict-resolution step when the merge conflicts", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
        mergeFailure: "the host refused",
        mergeState: refusal({ blockedReason: "conflict" }),
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "conflict");
          // The stage's own thread: the merge stage resolves to the
          // conflict-resolution prompt in build mode, so this starts that step
          // and nothing else — the stage auto-executes nothing.
          const started = (yield* h.commands).filter(
            (command) => command.type === "board.card.start-stage-thread",
          );
          assert.equal(started.length, 1);
          // …and the step it starts is STAMPED as a conflict fix, which
          // is what makes "this card's merge is held" a persisted fact rather
          // than a client-side guess at a running merge-stage step.
          yield* h.pumpDomain(stageThreadRequested(cardInMerge(), 1));
          const selected = (yield* h.commands).filter(
            (command) => command.type === "board.card.select-step",
          );
          assert.equal(selected.length, 1, "a step should have been selected");
          assert.strictEqual(
            (selected[0] as { readonly stepLabel: string | null }).stepLabel,
            BOARD_CONFLICT_STEP_LABEL,
          );
          // Not merged, so the card does not move.
          assert.deepStrictEqual(movesTo(yield* h.commands), []);
        }),
    ),
  );

  it.effect(
    "starts ONE CI-fix step when the checks fail, stamped and prompted as one (T3O-12)",
    () =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: openPr,
          mergeFailure: "the host refused",
          mergeState: refusal({ failed: 1 }),
        },
        (h) =>
          Effect.gen(function* () {
            const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
            assert.equal(result.outcome, "checks-fix");
            yield* h.pumpDomain(stageThreadRequested(cardInMerge(), 1));
            const selected = (yield* h.commands).filter(
              (command) => command.type === "board.card.select-step",
            ) as ReadonlyArray<{
              readonly prompt: string;
              readonly humanInLoop: boolean;
              readonly stepLabel: string | null;
            }>;
            assert.equal(selected.length, 1, "a step should have been selected");
            assert.strictEqual(selected[0]!.stepLabel, BOARD_CHECKS_FIX_STEP_LABEL);
            assert.include(selected[0]!.prompt, DEFAULT_BOARD_CHECKS_FIX_PROMPT);
            assert.notInclude(selected[0]!.prompt, "conflicts with the base branch");
            assert.strictEqual(selected[0]!.humanInLoop, false);
            assert.deepStrictEqual(movesTo(yield* h.commands), []);
          }),
      ),
  );

  it.effect("re-attempts the merge when the CI fix succeeds, and merges", () =>
    Effect.gen(function* () {
      const card = cardInMerge();
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: openPr,
          // Refused for the failing check, then accepted after the fix.
          mergeOutcomes: ["the host refused", null],
          mergeState: refusal({ failed: 1 }),
          initialShells: new Map([
            ["thread-1", fakeThreadState("thread-1", { sessionStatus: "none" })],
          ]),
        },
        (h) =>
          Effect.gen(function* () {
            // Boot reconcile first. It is queued at start and runs lazily, so left
            // behind the completion pumped below it would read that completion as a
            // step that finished while the server was down, and settle it itself.
            yield* h.reactor.drain;
            assert.equal((yield* h.reactor.mergePullRequest(card.id)).outcome, "checks-fix");
            yield* Ref.update(h.model, (model) => ({
              ...model,
              board: {
                ...(model.board ?? EMPTY_BOARD_STATE),
                stepStates: [runningMergeStep(card.id)],
              },
            }));
            yield* h.pumpDomain(mergeStepCompleted(card.id, 2));
            assert.equal((yield* h.mergeAttempts).length, 2);
            assert.deepStrictEqual(movesTo(yield* h.commands), [String(BOARD_SEED_STAGE_IDS.done)]);
          }),
      );
    }),
  );

  it.effect("stops after ONE CI fix when the checks fail again, until a human clicks Merge", () =>
    Effect.gen(function* () {
      const card = cardInMerge();
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: openPr,
          mergeFailure: "the host refused",
          mergeState: refusal({ failed: 1 }),
          initialShells: new Map([
            ["thread-1", fakeThreadState("thread-1", { sessionStatus: "none" })],
          ]),
        },
        (h) =>
          Effect.gen(function* () {
            // Boot reconcile first. It is queued at start and runs lazily, so left
            // behind the completion pumped below it would read that completion as a
            // step that finished while the server was down, and settle it itself.
            yield* h.reactor.drain;
            const startedFixes = Effect.map(
              h.commands,
              (commands) =>
                commands.filter((command) => command.type === "board.card.start-stage-thread")
                  .length,
            );
            assert.equal((yield* h.reactor.mergePullRequest(card.id)).outcome, "checks-fix");
            yield* Ref.update(h.model, (model) => ({
              ...model,
              board: {
                ...(model.board ?? EMPTY_BOARD_STATE),
                stepStates: [runningMergeStep(card.id)],
              },
            }));
            yield* h.pumpDomain(mergeStepCompleted(card.id, 2));
            // The re-attempt failed the same way: no second automatic fix, and
            // the ladder stops the card saying why — armed or not.
            assert.equal(yield* startedFixes, 1);
            const notes = (yield* h.commands).flatMap((command) =>
              command.type === "board.card.record-note" && command.kind === "card-merge-refused"
                ? [command.detail ?? ""]
                : [],
            );
            assert.equal(notes.length, 1);
            assert.include(notes[0], "Held the merge. Its checks are failing.");

            // A human's click is a new decision, and buys one more fix.
            yield* Ref.update(h.model, (model) => ({
              ...model,
              board: { ...(model.board ?? EMPTY_BOARD_STATE), stepStates: [] },
            }));
            assert.equal((yield* h.reactor.mergePullRequest(card.id)).outcome, "checks-fix");
            assert.equal(yield* startedFixes, 2);
          }),
      );
    }),
  );

  it.effect("never starts a CI fix for checks the token could not read", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
        mergeFailure: "the host refused",
        mergeState: { ...refusal({ failed: 1 }), checksUnread: true },
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "refused");
        }),
    ),
  );

  it.effect("never starts a CI fix when the forge pins the refusal on a draft", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
        mergeFailure: "the host refused",
        // A pushed fix does not clear a draft, so the one CI fix must not be spent on it.
        mergeState: refusal({ blockedReason: "draft", failed: 1 }),
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "refused");
          const started = (yield* h.commands).filter(
            (command) => command.type === "board.card.start-stage-thread",
          );
          assert.equal(started.length, 0);
        }),
    ),
  );

  it.effect("a branch behind its base is brought up to date, not handed a CI fix (T3O-116)", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
        mergeFailure: "the host refused",
        mergeState: refusal({ blockedReason: "behind", failed: 1, updateRequired: true }),
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "conflict");
          const started = (yield* h.commands).filter(
            (command) => command.type === "board.card.start-stage-thread",
          );
          assert.equal(started.length, 1);
          assert.include(String(started[0]?.commandId), "merge-branch-update");
          const card = (yield* h.board).cards.find((c) => c.id === cardInMerge().id);
          assert.equal(card?.mergeStay?.branchUpdates, 1);
          // Its own step and prompt: not a conflict fix told there are conflicts.
          yield* h.pumpDomain(stageThreadRequested(cardInMerge(), 1));
          const selected = (yield* h.commands).filter(
            (command) => command.type === "board.card.select-step",
          ) as ReadonlyArray<{ readonly prompt: string; readonly stepLabel: string | null }>;
          assert.equal(selected.length, 1);
          assert.strictEqual(selected[0]!.stepLabel, BOARD_BRANCH_UPDATE_STEP_LABEL);
          assert.include(selected[0]!.prompt, DEFAULT_BOARD_BRANCH_UPDATE_PROMPT);
          assert.notInclude(selected[0]!.prompt, "conflicts with the base branch");
        }),
    ),
  );

  it.effect("an unarmed card's branch update waits for its re-run checks, not a refusal note", () =>
    Effect.gen(function* () {
      const card = cardInMerge();
      let updated = false;
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: openPr,
          mergeFailure: "the host refused",
          // The update's push restarts CI, so the re-attempt meets pending checks.
          mergeStateOf: () =>
            updated
              ? {
                  ...refusal({}),
                  checks: {
                    total: 1,
                    passed: 0,
                    pending: 1,
                    failed: 0,
                    failing: [],
                    running: ["ci"],
                  },
                }
              : refusal({ blockedReason: "behind", updateRequired: true }),
          initialShells: new Map([
            ["thread-1", fakeThreadState("thread-1", { sessionStatus: "none" })],
          ]),
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.drain;
            assert.equal((yield* h.reactor.mergePullRequest(card.id)).outcome, "conflict");
            updated = true;
            yield* Ref.update(h.model, (model) => ({
              ...model,
              board: {
                ...(model.board ?? EMPTY_BOARD_STATE),
                stepStates: [runningMergeStep(card.id)],
              },
            }));
            yield* h.pumpDomain(mergeStepCompleted(card.id, 2));
            const notes = (yield* h.commands).filter(
              (command) =>
                command.type === "board.card.record-note" && command.kind === "card-merge-refused",
            );
            assert.deepStrictEqual(notes, []);
            const held = (yield* h.board).cards.find((c) => c.id === card.id);
            assert.equal(held?.autoMergeHold?.classification, "soft");
          }),
      );
    }),
  );

  it.effect.each([false, undefined])(
    "a behind branch the forge refuses for something else too is not updated: updateRequired %s",
    (updateRequired) =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: openPr,
          mergeFailure: "At least 1 approving review is required.",
          mergeState: refusal({
            blockedReason: "behind",
            ...(updateRequired === undefined ? {} : { updateRequired }),
          }),
        },
        (h) =>
          Effect.gen(function* () {
            const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
            assert.equal(result.outcome, "refused");
            const started = (yield* h.commands).filter(
              (command) => command.type === "board.card.start-stage-thread",
            );
            assert.equal(started.length, 0);
            const card = (yield* h.board).cards.find((c) => c.id === cardInMerge().id);
            assert.equal(card?.mergeStay?.branchUpdates ?? 0, 0);
          }),
      ),
  );

  it.effect("does not claim a conflict fix that never started", () =>
    Effect.gen(function* () {
      // An archived card is the reachable "kickoff dropped" case: the decider refuses
      // `start-stage-thread` for one. The seeded link already matches the lookup, so the pre-merge
      // refresh is a no-op.
      const archived = {
        ...cardInMerge(),
        archivedAt: "2026-01-01T00:00:00.000Z",
        pullRequest: {
          number: openPr.number,
          url: openPr.url,
          state: "open" as const,
          title: openPr.title,
          headBranch: openPr.headRef,
          baseRef: openPr.baseRef,
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [archived] },
          settings: settings(),
          pullRequest: openPr,
          mergeFailure: "the host refused",
          mergeState: refusal({ blockedReason: "conflict" }),
        },
        (h) =>
          Effect.gen(function* () {
            // Reporting `conflict` disables the Merge button. If the fix never
            // started, that leaves the card claiming work that does not exist
            // with its only retry greyed out — so the outcome must be
            // `refused`, which keeps the button live.
            const result = yield* h.reactor.mergePullRequest(archived.id);
            assert.equal(result.outcome, "refused");
          }),
      );
    }),
  );

  it.effect("refuses rather than claiming a fix when a thread already holds the stage", () =>
    Effect.gen(function* () {
      // `beginStageRun` bails at `hasLiveStageThread` AFTER the kickoff command lands, which no
      // downstream signal reports. Unchecked, a hand-started merge-stage thread would read as
      // `conflict` while nothing ran.
      const held = {
        ...cardInMerge(),
        threadLinks: [
          {
            threadId: ThreadId.make("thread-human"),
            role: String(BOARD_SEED_STAGE_IDS.merge),
            linkedAt: "2026-01-01T00:00:00.000Z",
            tombstonedAt: null,
          },
        ],
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [held] },
          settings: settings(),
          pullRequest: openPr,
          mergeFailure: "the host refused",
          mergeState: refusal({ blockedReason: "conflict" }),
          initialShells: new Map([
            ["thread-human", fakeThreadState("thread-human", { sessionStatus: "none" })],
          ]),
        },
        (h) =>
          Effect.gen(function* () {
            const result = yield* h.reactor.mergePullRequest(held.id);
            assert.equal(result.outcome, "refused");
            assert.include(
              result.outcome === "refused" ? result.detail : "",
              "A thread is already open on this stage",
            );
            // And no kickoff was requested, so nothing is left half-started.
            const started = (yield* h.commands).filter(
              (command) => command.type === "board.card.start-stage-thread",
            );
            assert.deepStrictEqual(started, []);
          }),
      );
    }),
  );

  it.effect("does NOT read a probe it could not run as a conflict (T3O-47)", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
        // No `mergeState`, so the probe itself fails. The two mistakes are very
        // asymmetric: reading an unknown refusal as a policy block costs the
        // user a second click, while reading it as a conflict starts an agent
        // to "fix" a branch with nothing wrong with it, and pushes the result.
        mergeFailure: "the host refused",
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "refused");
          // The probe's failure is passed on, not dressed up as a forge that
          // gave no reason.
          assert.equal(
            result.outcome === "refused" ? result.detail : "",
            "The forge refused the merge, and asking it why failed: No provider is registered. The forge said: the host refused",
          );
          const started = (yield* h.commands).filter(
            (command) => command.type === "board.card.start-stage-thread",
          );
          assert.deepStrictEqual(started, []);
        }),
    ),
  );

  it.effect("starts the conflict fix when the probe failed but git proves a conflict (T3O-8)", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
        // No `mergeState`: the forge could not say why. A conflict is the one
        // refusal git can prove without it, and a card must not stop on a
        // conflict just because a token could not read the pull request.
        mergeFailure: "the host refused",
        localMergeConflict: "conflict",
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "conflict");
          assert.equal(
            result.outcome === "conflict" ? result.detail : "",
            "Its pull request conflicts with its base branch. The forge said: the host refused",
          );
          const started = (yield* h.commands).filter(
            (command) => command.type === "board.card.start-stage-thread",
          );
          assert.equal(started.length, 1);
        }),
    ),
  );

  it.effect.each(["unresolvable", "unfetched"] as const)(
    "does NOT start a conflict fix when git could not look (%s)",
    (localMergeConflict) =>
      withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
          settings: settings(),
          pullRequest: openPr,
          // `merge-tree` exits 1 for a ref it cannot resolve as well as for a
          // conflict, and a failed fetch leaves nothing current to compare.
          // Neither is evidence, and a fix agent started on a guess rewrites a
          // branch with nothing wrong with it.
          mergeFailure: "the host refused",
          localMergeConflict,
        },
        (h) =>
          Effect.gen(function* () {
            const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
            assert.equal(result.outcome, "refused");
            const started = (yield* h.commands).filter(
              (command) => command.type === "board.card.start-stage-thread",
            );
            assert.deepStrictEqual(started, []);
          }),
      ),
  );

  it.effect("does NOT read a missing approval as a conflict", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: openPr,
        // Everything green and the host still says no: an approval, a
        // protection rule, an unresolved conversation. Starting a conflict fix
        // here would merge base into a branch that has nothing wrong with it.
        mergeFailure: "GitHub returned an error: At least 1 approving review is required.",
        mergeState: refusal({}),
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "refused");
          assert.include(
            result.outcome === "refused" ? result.detail : "",
            "approving review is required",
          );
          const started = (yield* h.commands).filter(
            (command) => command.type === "board.card.start-stage-thread",
          );
          assert.deepStrictEqual(started, []);
        }),
    ),
  );

  it.effect("does NOT merge when a merge-stage step succeeds without a merge request", () =>
    withGovernor(
      {
        board: {
          nextCardNumberByProject: {},
          cards: [cardInMerge()],
          stepStates: [runningMergeStep(cardInMerge().id)],
        },
        settings: settings(),
        pullRequest: openPr,
        initialShells: new Map([
          ["thread-1", fakeThreadState("thread-1", { sessionStatus: "none" })],
        ]),
      },
      (h) =>
        Effect.gen(function* () {
          // A merge-stage thread started by hand must NOT merge the pull request on success. Only a
          // Merge click that hit a conflict arms the completion path.
          yield* h.pumpDomain(mergeStepCompleted(cardInMerge().id, 1));
          assert.equal((yield* h.mergeAttempts).length, 0);
          assert.deepStrictEqual(movesTo(yield* h.commands), []);
        }),
    ),
  );

  it.effect("runs the conflict prompt on a SECOND conflict fix, not a blank thread", () =>
    Effect.gen(function* () {
      // A card on its SECOND Merge click already has a merge-stage completion, which the re-entry
      // rule answers with a blank human-in-the-loop thread. The fixture carries the prior fix's live
      // link too, because `hasLiveStageThread` is the guard that fires first in production.
      const card = {
        ...cardInMerge(),
        threadLinks: [
          {
            threadId: ThreadId.make("thread-prior-fix"),
            role: String(BOARD_SEED_STAGE_IDS.merge),
            linkedAt: "2026-01-01T00:00:00.000Z",
            tombstonedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      };
      const priorCompletion = {
        cardId: card.id,
        stepId: String(BOARD_SEED_STAGE_IDS.merge),
        outcome: "succeeded" as const,
        summary: "resolved the conflicts",
        payload: null,
        threadId: null,
        completedAt: "2026-01-01T00:00:00.000Z",
      };
      yield* withGovernor(
        {
          board: {
            nextCardNumberByProject: {},
            cards: [card],
            stepCompletions: [priorCompletion],
          },
          settings: settings(),
          pullRequest: openPr,
          mergeFailure: "the host refused",
          mergeState: refusal({ blockedReason: "conflict" }),
        },
        (h) =>
          Effect.gen(function* () {
            // Arm the card the only way a human can — a Merge click that
            // conflicts — then deliver the kickoff it requested.
            yield* h.reactor.mergePullRequest(card.id);
            yield* h.pumpDomain(stageThreadRequested(card, 1));
            const selected = (yield* h.commands).filter(
              (command) => command.type === "board.card.select-step",
            );
            assert.equal(selected.length, 1, "a step should have been selected");
            const step = selected[0] as {
              readonly prompt: string;
              readonly humanInLoop: boolean;
              readonly stepLabel: string | null;
            };
            assert.isAbove(
              step.prompt.trim().length,
              0,
              "the conflict step must carry its prompt, not an empty re-entry one",
            );
            assert.strictEqual(
              step.humanInLoop,
              false,
              "the conflict fix runs unattended so its success can complete the merge",
            );
            // A SECOND fix wears the label as well — the stamp is per
            // conflict, not per stage entry, so the pill and the modal banner
            // come back for it exactly as they did the first time.
            assert.strictEqual(step.stepLabel, BOARD_CONFLICT_STEP_LABEL);
          }),
      );
    }),
  );

  it.effect("gives a HUMAN restarting the merge stage a conversation, not an agent", () =>
    Effect.gen(function* () {
      // The other side of the same exemption. A person restarting this stage's
      // thread by hand wants to talk about the merge — not an unattended agent
      // that merges base into their branch and pushes it. The card is NOT
      // armed here (no Merge click), which is what tells the two apart.
      const card = cardInMerge();
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.pumpDomain(stageThreadRequested(card, 1));
            const selected = (yield* h.commands).filter(
              (command) => command.type === "board.card.select-step",
            );
            assert.equal(selected.length, 1, "a step should have been selected");
            const step = selected[0] as {
              readonly prompt: string;
              readonly humanInLoop: boolean;
              readonly stepLabel: string | null;
            };
            assert.strictEqual(
              step.humanInLoop,
              true,
              "a hand-started merge-stage thread must stay human-in-the-loop",
            );
            // …and it carries NO step identity, so nothing derives
            // a live conflict fix from it. This is the case the old
            // `stepRunning` inference called a conflict fix: a running step at
            // the merge stage that is a conversation, not a fix.
            assert.strictEqual(step.stepLabel, null);
          }),
      );
    }),
  );

  it.effect("releases the conflict fix's thread so a second Merge click can run", () =>
    Effect.gen(function* () {
      // The trap: the fix's thread link has role === the stage id, which is
      // exactly what `hasLiveStageThread` refuses to trample. Left live, the
      // next Merge click on a branch that conflicts again opens nothing while
      // the card still says it is resolving conflicts.
      const card = cardInMerge();
      yield* withGovernor(
        {
          // The stage starts FREE, which is the only state a Merge click can
          // legitimately act on — the fix's own thread and step come into
          // existence because of that click, so seeding them up front would
          // encode a state that cannot occur.
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: openPr,
          mergeFailure: "the host refused",
          mergeState: refusal({ blockedReason: "conflict" }),
          initialShells: new Map([
            ["thread-1", fakeThreadState("thread-1", { sessionStatus: "none" })],
          ]),
        },
        (h) =>
          Effect.gen(function* () {
            // Boot reconcile first. It is queued at start and runs lazily, so left
            // behind the completion pumped below it would read that completion as a
            // step that finished while the server was down, and settle it itself.
            yield* h.reactor.drain;
            // Arm the card the only way a human can: a Merge click that
            // conflicts.
            const clicked = yield* h.reactor.mergePullRequest(card.id);
            assert.equal(clicked.outcome, "conflict");
            // Now the fix is running — the state the completion arrives in.
            yield* Ref.update(h.model, (model) => ({
              ...model,
              board: {
                ...(model.board ?? EMPTY_BOARD_STATE),
                stepStates: [runningMergeStep(card.id)],
              },
            }));
            // The fix reports success; the merge is retried and conflicts
            // again, so the card stays put — and the thread must be released.
            yield* h.pumpDomain(mergeStepCompleted(card.id, 1));

            // Retired, not unlinked: it stays on the card as history.
            const retired = (yield* h.commands).filter(
              (command) =>
                command.type === "board.card.retire-thread" &&
                String(command.threadId) === "thread-1",
            );
            assert.equal(retired.length, 1, "the conflict fix's thread must be retired");
          }),
      );
    }),
  );

  it.effect("refuses to merge a pull request that is already merged", () =>
    Effect.gen(function* () {
      const merged = {
        ...cardInMerge(),
        pullRequest: {
          number: 284,
          url: openPr.url,
          state: "merged" as const,
          title: openPr.title,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: "2026-01-01T00:00:00.000Z",
        },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [merged] },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            const result = yield* h.reactor.mergePullRequest(merged.id);
            assert.equal(result.outcome, "not-open");
            // Never reached the forge: a merged PR is terminal, so there is
            // nothing to ask and nothing to do.
            assert.equal((yield* h.mergeAttempts).length, 0);
          }),
      );
    }),
  );

  it.effect("says why no pull request is known when it could not be looked up (T3O-148)", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: { failWith: "unknown host" },
      },
      (h) =>
        Effect.gen(function* () {
          assert.deepEqual(yield* h.reactor.mergePullRequest(cardInMerge().id), {
            outcome: "no-pull-request",
            detail: "unknown host",
          });
        }),
    ),
  );

  it.effect("reports no-pull-request rather than merging blind", () =>
    withGovernor(
      {
        board: { nextCardNumberByProject: {}, cards: [cardInMerge()] },
        settings: settings(),
        pullRequest: null,
      },
      (h) =>
        Effect.gen(function* () {
          const result = yield* h.reactor.mergePullRequest(cardInMerge().id);
          assert.equal(result.outcome, "no-pull-request");
          assert.equal((yield* h.mergeAttempts).length, 0);
        }),
    ),
  );
});

describe("branch cleanup at Done", () => {
  const doneMove = (card: BoardCard, sequence: number) =>
    cardMoved(
      card,
      String(BOARD_SEED_STAGE_IDS.merge),
      String(BOARD_SEED_STAGE_IDS.done),
      sequence,
    );

  it.effect("refreshes the pull request as the card enters Done", () =>
    Effect.gen(function* () {
      const card = cardInMerge();
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: { ...openPr, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            // The decision to delete a branch is made against what the forge
            // says NOW, not a cached `open` from before someone merged the PR
            // on GitHub while the card sat in the merge stage.
            const done = { ...card, stage: BOARD_SEED_STAGE_IDS.done };
            yield* h.pumpDomain(doneMove(done, 1));
            const recorded = recordedPullRequests(yield* h.commands);
            assert.equal(recorded.length, 1);
            assert.equal((yield* h.board).cards[0]!.pullRequest?.state, "merged");
          }),
      );
    }),
  );

  it.effect("leaves an UNMERGED pull request's branch alone at Done", () =>
    Effect.gen(function* () {
      const card = cardInMerge();
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: openPr,
        },
        (h) =>
          Effect.gen(function* () {
            const done = { ...card, stage: BOARD_SEED_STAGE_IDS.done };
            yield* h.pumpDomain(doneMove(done, 1));
            // Still open: the commits do not live in the base branch, so the
            // branch is the only place the work exists. It is not deleted.
            assert.equal((yield* h.board).cards[0]!.pullRequest?.state, "open");
            assert.equal(branchCleanupNotes(yield* h.commands).length, 0);
            // The CHECKOUT may go, though: the open pull request's
            // branch is on the remote, so removing it loses nothing.
            assert.deepEqual(yield* h.removedWorktrees, ["/tmp/wt/card-1"]);
          }),
      );
    }),
  );

  it.effect("reclaims the worktree of a card that reaches Done merged", () =>
    Effect.gen(function* () {
      const card = cardInMerge();
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: { ...openPr, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            const done = { ...card, stage: BOARD_SEED_STAGE_IDS.done };
            yield* h.pumpDomain(doneMove(done, 1));
            // The whole point: a finished card gives its checkout back instead
            // of holding a full dependency install for as long as it sits in
            // Done. Nothing auto-archives it, so without this it holds it
            // forever.
            assert.deepEqual(yield* h.removedWorktrees, ["/tmp/wt/card-1"]);
            const settled = (yield* h.board).cards[0]!;
            assert.equal(settled.worktree?.status, "reclaimed");
            assert.equal(settled.worktree?.path, null);
            // The branch NAME survives the reclaim, which is what lets the card
            // still be looked up on the forge afterwards.
            assert.equal(settled.worktree?.branch, "board/card-1");
            // And the branches actually went. Asserted through the note the
            // cleanup reports on the card, which is the only observable it
            // produces — nothing else in the suite covered that it fires at all.
            assert.equal(branchCleanupNotes(yield* h.commands).length, 1);
          }),
      );
    }),
  );

  it.effect("keeps the worktree of a card whose tree is dirty, and says why", () =>
    Effect.gen(function* () {
      const card = cardInMerge();
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(undefined, "remove-if-clean"),
          pullRequest: { ...openPr, state: "merged" },
          worktreeDirty: true,
        },
        (h) =>
          Effect.gen(function* () {
            const done = { ...card, stage: BOARD_SEED_STAGE_IDS.done };
            yield* h.pumpDomain(doneMove(done, 1));
            // Uncommitted work exists nowhere else. Disk is never worth it.
            assert.deepEqual(yield* h.removedWorktrees, []);
            const settled = (yield* h.board).cards[0]!;
            assert.equal(settled.worktree?.status, "ready");
            assert.equal(
              settled.worktree?.reclaimBlockedReason,
              "1 uncommitted change (README.md)",
            );
          }),
      );
    }),
  );

  it.effect("respects worktreeAtDone keep", () =>
    Effect.gen(function* () {
      const card = cardInMerge();
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settingsWith({
            building: [codexStep],
            globalMaxConcurrent: 4,
            worktreeAtDone: "keep",
          }),
          pullRequest: { ...openPr, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            const done = { ...card, stage: BOARD_SEED_STAGE_IDS.done };
            yield* h.pumpDomain(doneMove(done, 1));
            // Opted out: the card waits for archive, which reclaims
            // unconditionally whatever this setting says.
            assert.deepEqual(yield* h.removedWorktrees, []);
            assert.equal((yield* h.board).cards[0]!.worktree?.status, "ready");
          }),
      );
    }),
  );

  it.effect("settles a card ONCE, however many times it is refreshed", () =>
    Effect.gen(function* () {
      // Settling hangs off the pull-request refresh, and a refresh fires every
      // time anyone OPENS the card. Without a guard, a card sitting in Done
      // would re-run `git push --delete` on an already-deleted branch and
      // append another "Deleted branch…" row to its rail on every open.
      const card = { ...cardInMerge(), stage: BOARD_SEED_STAGE_IDS.done };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: { ...openPr, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(card.id);
            yield* h.reactor.refreshPullRequest(card.id);
            yield* h.reactor.refreshPullRequest(card.id);
            assert.deepEqual(yield* h.removedWorktrees, ["/tmp/wt/card-1"]);
            assert.equal(branchCleanupNotes(yield* h.commands).length, 1);
          }),
      );
    }),
  );

  it.effect("still deletes the branches when the worktree was reclaimed earlier", () =>
    Effect.gen(function* () {
      // A card reclaimed at archive and then unarchived arrives at Done with a
      // worktree that is no longer `ready`. Gating the whole settle on `ready`
      // would silently drop its branch cleanup — the branch is exactly as
      // spent, and exactly as safe to delete, as any other merged card's.
      const card = {
        ...cardInMerge(),
        worktree: { ...readyWorktree("card-1"), status: "reclaimed" as const, path: null },
      };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: { ...openPr, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            const done = { ...card, stage: BOARD_SEED_STAGE_IDS.done };
            yield* h.pumpDomain(doneMove(done, 1));
            assert.deepEqual(yield* h.removedWorktrees, []);
            assert.equal(branchCleanupNotes(yield* h.commands).length, 1);
          }),
      );
    }),
  );

  it.effect(
    "re-attempts a refused reclaim at boot, and says nothing new if it is refused again",
    () =>
      Effect.gen(function* () {
        // A refusal no longer retires a card from the boot sweep —
        // a tree that has since become clean or durable must be collected. A
        // repeat of the SAME refusal dispatches nothing, so a kept card costs
        // no event and no rail row per boot.
        const card = {
          ...cardInMerge(),
          stage: BOARD_SEED_STAGE_IDS.done,
          worktree: {
            ...readyWorktree("card-1"),
            reclaimBlockedReason: "1 uncommitted change (README.md)",
          },
        };
        yield* withGovernor(
          {
            board: { nextCardNumberByProject: {}, cards: [card] },
            settings: settings(undefined, "remove-if-clean"),
            pullRequest: { ...openPr, state: "merged" },
            worktreeDirty: true,
          },
          (h) =>
            Effect.gen(function* () {
              yield* h.reactor.drainWorktreeSweep;
              assert.deepEqual(yield* h.removedWorktrees, []);
              assert.equal(branchCleanupNotes(yield* h.commands).length, 0);
              const reclaims = (yield* h.commands).filter(
                (command) => command.type === "board.card.reclaim-worktree",
              );
              assert.equal(reclaims.length, 0);
            }),
        );
      }),
  );

  it.effect("settles a card whose pull request is merged while it SITS in Done", () =>
    Effect.gen(function* () {
      // "In Done" and "merged" can become true in either order; here the pull request merges after
      // the card arrives. Settling off the refresh, not the stage move, catches it without polling.
      const card = { ...cardInMerge(), stage: BOARD_SEED_STAGE_IDS.done };
      yield* withGovernor(
        {
          board: { nextCardNumberByProject: {}, cards: [card] },
          settings: settings(),
          pullRequest: { ...openPr, state: "merged" },
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.reactor.refreshPullRequest(card.id);
            assert.deepEqual(yield* h.removedWorktrees, ["/tmp/wt/card-1"]);
            assert.equal((yield* h.board).cards[0]!.worktree?.status, "reclaimed");
          }),
      );
    }),
  );
});
