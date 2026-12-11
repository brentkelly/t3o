/**
 * T3o: the supervisor's half of card suspension and Eliminate (T3O-159), driven through the live
 * reactor against the stateful engine double. A suspension pauses the card's work, holds its
 * queued step whatever asks, and only a person lifts it; Eliminate's commit closes the pull request
 * and removes the worktree once its work is saved, keeping the branch.
 */
import {
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  BoardWorkerGitError,
  boardCardStepState,
  type BoardCard,
  type BoardCardPullRequest,
  type BoardCardSuspension,
  type BoardWorktreeAtDone,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import {
  boardTurnStartRequested,
  buildingCard,
  codexStep,
  forceStartRequested,
  humanTurnStartRequested,
  makeBoardCard,
  movedToBuilding,
  readyWorktree,
  settingsWith,
  stepCompleted,
  userInputResolved,
  withGovernor,
  type Harness,
  type HarnessCommand,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";
import type { BoardReadModel } from "./projector.ts";
import type { BoardCardWorkspace, BoardWorkspacesShape } from "./workspace/BoardWorkspace.ts";
import { makeBoardWorkspaces } from "./workspace/workspaceLayer.ts";

const EPOCH = "1970-01-01T00:00:00.000Z";
const CARD = BoardCardId.make("card-1");

/** The harness clock starts at the epoch, so an epoch `commitAt` has already passed. */
const eliminating = (resumeStep: boolean, commitAt = EPOCH): BoardCardSuspension => ({
  kind: "eliminating",
  at: EPOCH,
  commitAt,
  resumeStep,
});
const OPEN_WINDOW = "2099-01-01T00:00:00.000Z";

const settings = (worktreeAtDone: BoardWorktreeAtDone = "keep") =>
  settingsWith({ building: [codexStep], globalMaxConcurrent: 3, worktreeAtDone });

const editCard = (model: Ref.Ref<BoardReadModel>, edit: (card: BoardCard) => BoardCard) =>
  Ref.update(model, (current) => ({
    ...current,
    board:
      current.board === undefined
        ? current.board
        : {
            ...current.board,
            cards: current.board.cards.map((card) => (card.id === CARD ? edit(card) : card)),
          },
  }));

const currentCard = (h: Pick<Harness, "board">) =>
  Effect.map(h.board, (board) => board.cards.find((card) => card.id === CARD)!);

/** A suspension as the decider records it, delivered as the event the reactor reacts to. */
const suspend = (h: Harness, change: "started" | "undone", sequence: number, since?: string) =>
  Effect.gen(function* () {
    const state = boardCardStepState(yield* h.board, CARD);
    const resumeStep = state?.status === "running";
    yield* editCard(h.model, (card) => {
      if (change === "started") {
        return { ...card, suspension: eliminating(resumeStep, OPEN_WINDOW) };
      }
      const { suspension: _lifted, ...rest } = card;
      return rest;
    });
    const card = yield* currentCard(h);
    yield* h.pumpDomain({
      type: "board.card-updated",
      sequence,
      payload: {
        cardId: CARD,
        card,
        suspensionChange: {
          kind: "eliminating",
          change,
          ...(since === undefined ? {} : { since }),
        },
      },
    } as unknown as HarnessEvent);
  });

const startBuild = (h: Harness) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(movedToBuilding(buildingCard("card-1", "m"), 1));
    const state = boardCardStepState(yield* h.board, CARD);
    assert.strictEqual(state?.status, "running");
    return state!.threadId!;
  });

const oneBuildCard = {
  board: { cards: [buildingCard("card-1", "m")], nextCardNumberByProject: {} },
};

describe("suspension in the supervisor", () => {
  it.effect("a suspension pauses the running step and gives its slot back", () =>
    withGovernor({ ...oneBuildCard, settings: settings() }, (h) =>
      Effect.gen(function* () {
        yield* startBuild(h);
        assert.strictEqual(yield* h.slots.heldTotal, 1);
        yield* suspend(h, "started", 2);
        const paused = boardCardStepState(yield* h.board, CARD);
        assert.strictEqual(paused?.status, "paused");
        assert.strictEqual(yield* h.slots.heldTotal, 0);
      }),
    ),
  );

  it.effect("only a person's turn or answer lifts it; the board's own turns do not", () =>
    withGovernor({ ...oneBuildCard, settings: settings() }, (h) =>
      Effect.gen(function* () {
        const threadId = yield* startBuild(h);
        yield* suspend(h, "started", 2);
        // The board's own nudge, and board-answered input, wake nothing.
        yield* h.pumpRuntime(boardTurnStartRequested(threadId));
        yield* h.pumpRuntime({
          type: "input-resolved",
          threadId,
          answered: true,
          byBoard: true,
        });
        // Nor does another agent's turn or answer over MCP.
        yield* h.pumpRuntime({
          type: "turn-requested",
          threadId,
          byBoard: false,
          byAgent: true,
          at: EPOCH,
        });
        yield* h.pumpRuntime({
          type: "input-resolved",
          threadId,
          answered: true,
          byBoard: false,
          byAgent: true,
        });
        assert.strictEqual(boardCardStepState(yield* h.board, CARD)?.status, "paused");
        assert.isDefined((yield* currentCard(h)).suspension);
        // A person typing into the thread resumes the step and lifts the suspension with it.
        yield* h.pumpRuntime(humanTurnStartRequested(threadId));
        assert.strictEqual(boardCardStepState(yield* h.board, CARD)?.status, "running");
        assert.isUndefined((yield* currentCard(h)).suspension);
      }),
    ),
  );

  it.effect("a person's answer to a structured question lifts it", () =>
    withGovernor({ ...oneBuildCard, settings: settings() }, (h) =>
      Effect.gen(function* () {
        const threadId = yield* startBuild(h);
        yield* suspend(h, "started", 2);
        yield* h.pumpRuntime(userInputResolved(threadId));
        assert.strictEqual(boardCardStepState(yield* h.board, CARD)?.status, "running");
        assert.isUndefined((yield* currentCard(h)).suspension);
      }),
    ),
  );

  it.effect("a person's turn into a queued step's thread lifts it too", () =>
    withGovernor({ ...oneBuildCard, settings: settings() }, (h) =>
      Effect.gen(function* () {
        const threadId = yield* startBuild(h);
        yield* suspend(h, "started", 2);
        // Undo's requeue already landed, or the pause never did: the step is not parked.
        yield* Ref.update(h.model, (current) => ({
          ...current,
          board: {
            ...current.board!,
            stepStates: (current.board!.stepStates ?? []).map((state) =>
              state.cardId === CARD
                ? { ...state, status: "queued" as const, slotHeld: false }
                : state,
            ),
          },
        }));
        yield* h.pumpRuntime(humanTurnStartRequested(threadId));
        assert.isUndefined((yield* currentCard(h)).suspension);
      }),
    ),
  );

  it.effect("a step that finishes while suspended moves the card only on the lift", () =>
    withGovernor({ ...oneBuildCard, settings: settings() }, (h) =>
      Effect.gen(function* () {
        yield* startBuild(h);
        yield* suspend(h, "started", 2);
        // The agent's in-flight report lands after the suspension paused its step.
        yield* h.pumpDomain(stepCompleted(CARD, "succeeded", 3));
        const held = yield* currentCard(h);
        assert.strictEqual(boardCardStepState(yield* h.board, CARD)?.status, "succeeded");
        assert.strictEqual(held.stage, BOARD_SEED_STAGE_IDS.building);
        assert.isDefined(held.suspension);
        yield* suspend(h, "undone", 4, EPOCH);
        assert.strictEqual((yield* currentCard(h)).stage, BOARD_SEED_STAGE_IDS.review);
      }),
    ),
  );

  it.effect("a queued step is never admitted while suspended, Force start included", () =>
    withGovernor({ ...oneBuildCard, settings: settings() }, (h) =>
      Effect.gen(function* () {
        yield* startBuild(h);
        yield* suspend(h, "started", 2);
        // Undo's requeue, but with the suspension still on: what Force start meets.
        yield* Ref.update(h.model, (current) => ({
          ...current,
          board: {
            ...current.board!,
            stepStates: (current.board!.stepStates ?? []).map((state) =>
              state.cardId === CARD
                ? { ...state, status: "queued" as const, slotHeld: false, forceStart: true }
                : state,
            ),
          },
        }));
        const queued = boardCardStepState(yield* h.board, CARD)!;
        yield* h.pumpDomain(forceStartRequested(queued, 3));
        yield* h.reactor.tick;
        assert.strictEqual(boardCardStepState(yield* h.board, CARD)?.status, "queued");
        assert.strictEqual(yield* h.slots.heldTotal, 0);
        // Lifted, the same step is admitted.
        yield* suspend(h, "undone", 4);
        yield* h.reactor.tick;
        const admitted = boardCardStepState(yield* h.board, CARD);
        assert.strictEqual(admitted?.status, "running");
      }),
    ),
  );
});

// ── Eliminate's commit ──────────────────────────────────────────────────

const openPr: BoardCardPullRequest = {
  number: 41 as BoardCardPullRequest["number"],
  url: "https://github.com/acme/repo/pull/41",
  state: "open",
  title: null,
  headBranch: "board/card-1",
  baseRef: "main",
  checkedAt: EPOCH as BoardCardPullRequest["checkedAt"],
};

/** The card as the decider left it at the commit: archived, its worktree marked for removal. */
const eliminatedCard = (): BoardCard => ({
  ...makeBoardCard({
    id: "card-1",
    stage: String(BOARD_SEED_STAGE_IDS.building),
    orderKey: "m",
    worktree: { ...readyWorktree("card-1"), removal: "eliminate" },
    pullRequest: openPr,
  }),
  archivedAt: EPOCH as BoardCard["archivedAt"],
});

type WorktreeOps = Partial<
  Pick<BoardCardWorkspace, "snapshotWorktree" | "retireWorktree" | "closePullRequest">
>;

const withWorktreeOps =
  (ops: WorktreeOps) =>
  (local: Parameters<typeof makeBoardWorkspaces>[0]): BoardWorkspacesShape => {
    const workspaces = makeBoardWorkspaces(local);
    const wrap = (workspace: BoardCardWorkspace): BoardCardWorkspace => ({ ...workspace, ...ops });
    return {
      ...workspaces,
      forCard: (card) => Effect.map(workspaces.forCard(card), wrap),
      localProject: (projectId) => Effect.map(workspaces.localProject(projectId), wrap),
      forWorker: (workerId, projectId) =>
        Effect.map(workspaces.forWorker(workerId, projectId), wrap),
      groupByWorkspace: (cards) =>
        Effect.map(workspaces.groupByWorkspace(cards), (groups) =>
          groups.map((group) => ({ ...group, workspace: wrap(group.workspace) })),
        ),
    };
  };

const recordingRetires = (retires: Array<string>, snapshot: WorktreeOps["snapshotWorktree"]) =>
  withWorktreeOps({
    ...(snapshot === undefined ? {} : { snapshotWorktree: snapshot }),
    retireWorktree: (input) =>
      Effect.sync(() => {
        retires.push(`${input.worktreePath} ${input.kind}`);
        return { outcome: "removed", hookWarning: null } as const;
      }),
  });

const SNAPSHOT_REF = "refs/t3o/discarded/CARD-1-19700101T000000";
const snapshotted = () =>
  Effect.succeed({ outcome: "snapshotted", ref: SNAPSHOT_REF, sha: "a".repeat(40) } as const);

const archivedEvent = (card: BoardCard, sequence: number): HarnessEvent =>
  ({
    type: "board.card-archived",
    sequence,
    payload: { cardId: card.id, archivedAt: EPOCH, card, eliminate: true },
  }) as unknown as HarnessEvent;

const branchDeletions = (invocations: ReadonlyArray<ReadonlyArray<string>>) =>
  invocations.filter(
    (args) =>
      (args[0] === "branch" && (args.includes("-D") || args.includes("-d"))) ||
      (args[0] === "push" && args.includes("--delete")),
  );

const cleanupNotes = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.flatMap((command) =>
    command.type === "board.card.record-note" && command.kind === "card-worktree-cleanup"
      ? [command.detail]
      : [],
  );

describe("Eliminate's commit", () => {
  it.effect("the tick archives an eliminating card whose window passed, marking its worktree", () =>
    withGovernor(
      {
        board: {
          cards: [
            {
              ...makeBoardCard({
                id: "card-1",
                stage: String(BOARD_SEED_STAGE_IDS.building),
                orderKey: "m",
                worktree: readyWorktree("card-1"),
              }),
              suspension: eliminating(false),
            },
          ],
          nextCardNumberByProject: {},
        },
        settings: settings(),
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.reactor.tick;
          const archive = (yield* h.commands).find(
            (command) => command.type === "board.card.archive",
          );
          assert.isDefined(archive);
          assert.strictEqual(
            archive?.type === "board.card.archive" ? archive.eliminate : undefined,
            true,
          );
          const card = yield* currentCard(h);
          assert.isNotNull(card.archivedAt);
          assert.strictEqual(card.worktree?.removal, "eliminate");
        }),
    ),
  );

  it.effect(
    "closes the pull request and removes the worktree under keep, keeping the branch",
    () => {
      const retires: Array<string> = [];
      return withGovernor(
        {
          board: { cards: [eliminatedCard()], nextCardNumberByProject: {} },
          settings: settings("keep"),
          pullRequest: null,
          worktreeDirty: true,
          worktreeUndurable: true,
          workspaces: recordingRetires(retires, snapshotted),
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.pumpDomain(archivedEvent(eliminatedCard(), 1));
            yield* h.reactor.drainWorktreeSweep;
            assert.deepEqual(
              (yield* h.closePullRequestCalls).map((call) => call.number),
              [41],
            );
            assert.deepEqual(retires, ["/tmp/wt/card-1 forced"]);
            assert.strictEqual((yield* currentCard(h)).worktree?.status, "reclaimed");
            assert.deepEqual(branchDeletions(yield* h.gitInvocations), []);
            // The recovery ref is named in the card's activity.
            assert.include(cleanupNotes(yield* h.commands)[0], SNAPSHOT_REF);
          }),
      );
    },
  );

  it.effect("a pull request close that failed is retried by the sweep and recorded", () => {
    const attempts = { count: 0 };
    return withGovernor(
      {
        board: { cards: [eliminatedCard()], nextCardNumberByProject: {} },
        settings: settings("keep"),
        pullRequest: null,
        workspaces: withWorktreeOps({
          snapshotWorktree: snapshotted,
          retireWorktree: () => Effect.succeed({ outcome: "removed", hookWarning: null } as const),
          closePullRequest: () =>
            Effect.suspend(() =>
              ++attempts.count === 1
                ? Effect.fail(
                    new BoardWorkerGitError({
                      operation: "closePullRequest",
                      detail: "forge unreachable",
                      refusal: "unavailable",
                    }),
                  )
                : Effect.succeed("closed" as const),
            ),
        }),
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.pumpDomain(archivedEvent(eliminatedCard(), 1));
          yield* h.reactor.drainWorktreeSweep;
          // The archive's attempt failed; the sweep's retry landed and the card records it.
          assert.strictEqual(attempts.count, 2);
          assert.strictEqual((yield* currentCard(h)).pullRequest?.state, "closed");
          // Recorded closed, so no later pass asks the forge again.
          yield* h.reactor.drainWorktreeSweep;
          assert.strictEqual(attempts.count, 2);
        }),
    );
  });

  it.effect(
    "a close that keeps failing on a pull request merged elsewhere records it and stops",
    () => {
      const attempts = { count: 0 };
      return withGovernor(
        {
          board: { cards: [eliminatedCard()], nextCardNumberByProject: {} },
          settings: settings("keep"),
          pullRequest: null,
          pullRequestByNumber: {
            number: 41,
            title: "Card 1",
            url: openPr.url,
            baseRef: "main",
            headRef: "board/card-1",
            state: "merged",
            mergedAt: "2026-01-02T00:00:00.000Z",
          },
          workspaces: withWorktreeOps({
            snapshotWorktree: snapshotted,
            retireWorktree: () =>
              Effect.succeed({ outcome: "removed", hookWarning: null } as const),
            closePullRequest: () =>
              Effect.suspend(() => {
                attempts.count += 1;
                return Effect.fail(
                  new BoardWorkerGitError({
                    operation: "closePullRequest",
                    detail: "pull request is already merged",
                    refusal: "unavailable",
                  }),
                );
              }),
          }),
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.pumpDomain(archivedEvent(eliminatedCard(), 1));
            yield* h.reactor.drainWorktreeSweep;
            const pullRequest = (yield* currentCard(h)).pullRequest;
            assert.strictEqual(pullRequest?.state, "merged");
            assert.strictEqual(pullRequest?.closedAt, "2026-01-02T00:00:00.000Z");
            const tried = attempts.count;
            yield* h.reactor.drainWorktreeSweep;
            assert.strictEqual(attempts.count, tried);
          }),
      );
    },
  );

  it.effect("a card with no worktree record still records its pull request's close", () => {
    const card: BoardCard = { ...eliminatedCard(), worktree: null };
    return withGovernor(
      {
        board: { cards: [card], nextCardNumberByProject: {} },
        settings: settings("keep"),
        pullRequest: null,
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.pumpDomain(archivedEvent(card, 1));
          yield* h.reactor.drainWorktreeSweep;
          assert.deepEqual(
            (yield* h.closePullRequestCalls).map((call) => call.number),
            [41],
          );
          assert.strictEqual((yield* currentCard(h)).pullRequest?.state, "closed");
        }),
    );
  });

  it.effect("a restart between the commit and the removal still removes it", () => {
    const retires: Array<string> = [];
    return withGovernor(
      {
        board: { cards: [eliminatedCard()], nextCardNumberByProject: {} },
        settings: settings("keep"),
        pullRequest: null,
        workspaces: recordingRetires(retires, snapshotted),
      },
      (h) =>
        Effect.gen(function* () {
          // No archive event: the boot sweep finds the marker on its own.
          yield* h.reactor.drainWorktreeSweep;
          assert.deepEqual(retires, ["/tmp/wt/card-1 forced"]);
          assert.strictEqual((yield* currentCard(h)).worktree?.status, "reclaimed");
        }),
    );
  });

  const unsaved: ReadonlyArray<readonly [string, WorktreeOps["snapshotWorktree"]]> = [
    [
      "a failed snapshot",
      () =>
        Effect.fail(
          new BoardWorkerGitError({ operation: "snapshotWorktree", detail: "git stash failed" }),
        ),
    ],
    [
      "an over-cap snapshot",
      () =>
        Effect.succeed({
          outcome: "over-cap",
          bytes: 4 * 1024 ** 3,
        } as const),
    ],
    [
      "a nested repository",
      () =>
        Effect.succeed({
          outcome: "nested-repository",
          path: "vendor/lib",
        } as const),
    ],
  ];
  it.effect.each(unsaved)(
    "%s keeps the worktree and records why, on every later pass",
    ([, snapshot]) => {
      const retires: Array<string> = [];
      return withGovernor(
        {
          board: { cards: [eliminatedCard()], nextCardNumberByProject: {} },
          settings: settings("keep"),
          pullRequest: null,
          worktreeDirty: true,
          worktreeUndurable: true,
          workspaces: recordingRetires(retires, snapshot),
        },
        (h) =>
          Effect.gen(function* () {
            yield* h.pumpDomain(archivedEvent(eliminatedCard(), 1));
            yield* h.reactor.drainWorktreeSweep;
            const kept = yield* currentCard(h);
            assert.strictEqual(kept.worktree?.status, "ready");
            assert.include(kept.worktree?.reclaimBlockedReason ?? "", "could not be saved");
            // The boot sweep and a re-probe ask with `requireSaved` again: never a forced remove.
            yield* h.reactor.drainWorktreeSweep;
            yield* h.reactor.checkWorktree(CARD);
            assert.deepEqual(
              retires.filter((retire) => retire.endsWith("forced")),
              [],
            );
            assert.strictEqual((yield* currentCard(h)).worktree?.status, "ready");
          }),
      );
    },
  );
});
