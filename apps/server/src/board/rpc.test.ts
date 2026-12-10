/**
 * T3o board RPC handlers: `board.subscribeCard` against the real
 * engine and projection tables — scope rejection, initial detail frame,
 * re-emission on card change without any shell snapshot involvement, and
 * the missing-card failure.
 */
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  AuthSettingsWriteScope,
  EnvironmentId,
  BoardCardId,
  BoardStageId,
  CommandId,
  ProjectId,
  ProviderInstanceId,
  type BoardCardDetailStreamItem,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import type { SupervisorReactorShape } from "./supervisorReactor.ts";
import { boardClientOrigin, boardRpcHandlers } from "./rpc.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { boardStackEngine, makeBoardStackTestLayer } from "./boardStack.testkit.ts";
import { BoardCardMoverLive } from "./workers/BoardCardMove.ts";
import { BoardPlacementLocalOnlyTest } from "./workers/boardWorkers.testkit.ts";
import { localGitOnlyBoardWorkspaces } from "./workspace/boardWorkspaces.testkit.ts";

/** The human-actor stamp asks git for the project's `user.name`. */
const gitStub = Layer.succeed(GitVcsDriver, {
  execute: () =>
    Effect.succeed({
      exitCode: 0,
      stdout: "Rpc Tester\n",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
    }),
} as unknown as GitVcsDriver["Service"]);

const makeBoardRpcTestLayer = (prefix: string) =>
  BoardCardMoverLive.pipe(
    Layer.provideMerge(BoardPlacementLocalOnlyTest),
    Layer.provideMerge(localGitOnlyBoardWorkspaces),
    Layer.provideMerge(makeBoardStackTestLayer(prefix)),
    Layer.provideMerge(gitStub),
  );

const t0 = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project-rpc");
const cardId = BoardCardId.make("card-rpc");

const session = (scopes: ReadonlyArray<AuthenticatedSession["scopes"][number]>) =>
  ({
    sessionId: AuthSessionId.make("session-rpc-test"),
    subject: "rpc-test",
    method: "bearer-access-token",
    scopes,
  }) as AuthenticatedSession;

const seedCard = Effect.gen(function* () {
  const engine = yield* boardStackEngine;
  yield* engine.dispatch({
    type: "project.create",
    commandId: CommandId.make("cmd-rpc-project"),
    projectId,
    title: "RPC Project",
    workspaceRoot: "/tmp/project-rpc",
    defaultModelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
    },
    createdAt: t0,
  });
  yield* engine.dispatch({
    type: "board.card.create",
    commandId: CommandId.make("cmd-rpc-card"),
    cardId,
    projectId,
    title: "RPC card",
    orderKey: "m",
    createdAt: t0,
  });
});

/** Records what the RPC handlers asked the supervisor to do, so the
    authorization tests can assert that an unauthorized call reached it not at
    all — a scope check that runs but still performs the action is worse than
    no check. */
const supervisorCalls: {
  refresh: Array<string>;
  merge: Array<string>;
  submit: Array<string>;
  requestRound: Array<string>;
  removeWorktree: Array<string>;
  checkWorktree: Array<string>;
  link: Array<string>;
  ciAction: Array<string>;
  skipStep: Array<string>;
} = {
  refresh: [],
  merge: [],
  submit: [],
  requestRound: [],
  removeWorktree: [],
  checkWorktree: [],
  link: [],
  ciAction: [],
  skipStep: [],
};

const supervisorStub: SupervisorReactorShape = {
  start: () => Effect.void,
  reconcile: Effect.void,
  sweep: Effect.void,
  refreshHolds: Effect.void,
  readyWorkerCapacity: () => Effect.succeed([]),
  fireSchedules: Effect.void,
  fireAutoArchives: Effect.void,
  startArmed: Effect.void,
  tick: Effect.void,
  fireRetries: Effect.void,
  fireAutoMerges: Effect.void,
  releaseThreads: Effect.void,
  drain: Effect.void,
  drainScheduling: Effect.void,
  sweepWorktrees: () => Effect.void,
  drainWorktreeSweep: Effect.void,
  forceRemoveWorktree: (cardId) =>
    Effect.sync(() => {
      supervisorCalls.removeWorktree.push(String(cardId));
      return { outcome: "removed" } as const;
    }),
  checkWorktree: (cardId) =>
    Effect.sync(() => {
      supervisorCalls.checkWorktree.push(String(cardId));
      return { outcome: "kept", reason: "Uncommitted changes" } as const;
    }),
  resolvePullRequestLink: () =>
    Effect.succeed({ outcome: "refused", detail: "Not used by the RPC." } as const),
  // T3o: number 404 stands in for a pull request the forge does not
  // know, so a test can see the refusal travel back unchanged.
  linkPullRequest: (cardId, target) =>
    Effect.sync(() => {
      supervisorCalls.link.push(`${String(cardId)}:${target?.url ?? `#${target?.number}`}`);
      return target?.number === 404
        ? ({ outcome: "refused", detail: "Could not find pull request #404: Not Found" } as const)
        : ({
            outcome: "linked",
            number: target?.number ?? Number(target?.url?.split("/").at(-1)),
          } as const);
    }),
  refreshPullRequest: (cardId, options) =>
    Effect.sync(() => {
      // T3o: the forced re-check is recorded distinctly, so a test can
      // tell a human's "Check again" from the automatic on-open refresh.
      supervisorCalls.refresh.push(
        options?.force === true ? `${String(cardId)}:force` : String(cardId),
      );
      return { outcome: "none" as const };
    }),
  mergePullRequest: (cardId) =>
    Effect.sync(() => {
      supervisorCalls.merge.push(String(cardId));
      return { outcome: "merged", number: 284 } as const;
    }),
  mergeQueueStartNow: () => Effect.succeed({ outcome: "merged", number: 284 } as const),
  submitForMerge: (cardId) =>
    Effect.sync(() => {
      supervisorCalls.submit.push(String(cardId));
      return { outcome: "started" } as const;
    }),
  requestReviewRound: (cardId) =>
    Effect.sync(() => {
      supervisorCalls.requestRound.push(String(cardId));
      return { outcome: "started", round: 2 } as const;
    }),
  skipCi: () => Effect.succeed({ outcome: "not-in-ci" } as const),
  retryCi: (cardId, action) =>
    Effect.sync(() => {
      supervisorCalls.ciAction.push(`${String(cardId)}:${action ?? "none"}`);
      return action === "stop"
        ? ({ outcome: "stopped" } as const)
        : ({ outcome: "retried" } as const);
    }),
  ciSendBack: () => Effect.succeed({ outcome: "not-in-ci" } as const),
  restartCi: () => Effect.succeed({ outcome: "not-in-ci" } as const),
  skipCiStep: (input) =>
    Effect.sync(() => {
      supervisorCalls.skipStep.push(`${String(input.cardId)}:${input.stepIndex}:${input.skip}`);
      return { outcome: "marked" } as const;
    }),
  drainCi: Effect.void,
};

const makeHandlers = (scopes: ReadonlyArray<AuthenticatedSession["scopes"][number]>) =>
  boardRpcHandlers({
    currentSession: session(scopes),
    boardSupervisor: supervisorStub,
    clientAnalyticsProps: {},
  });

it.layer(makeBoardRpcTestLayer("t3o-board-rpc-test-"))("board.subscribeCard", (it) => {
  it.effect("rejects a session without the orchestration read scope", () =>
    Effect.gen(function* () {
      yield* seedCard;
      const handlers = yield* makeHandlers([]);
      const failure = yield* Effect.flip(
        Stream.runHead(handlers["board.subscribeCard"]({ cardId })).pipe(Effect.scoped),
      );
      assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
    }),
  );

  it.effect("fails for a card that does not exist", () =>
    Effect.gen(function* () {
      const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);
      const failure = yield* Effect.flip(
        Stream.runHead(
          handlers["board.subscribeCard"]({ cardId: BoardCardId.make("card-missing") }),
        ).pipe(Effect.scoped),
      );
      assert.strictEqual(failure._tag, "BoardSubscribeCardError");
    }),
  );

  it.effect("emits the full detail on subscribe and re-emits it on card change", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);

      const collected = yield* Deferred.make<ReadonlyArray<BoardCardDetailStreamItem>>();
      const firstFrame = yield* Deferred.make<void>();
      yield* Effect.forkScoped(
        handlers["board.subscribeCard"]({ cardId }).pipe(
          Stream.tap(() => Deferred.succeed(firstFrame, undefined)),
          Stream.take(2),
          Stream.runCollect,
          Effect.flatMap((items) => Deferred.succeed(collected, Array.from(items))),
          Effect.scoped,
        ),
      );

      // Dispatch the update only after the initial frame arrived, so the
      // second frame is unambiguously the live re-emission.
      yield* Deferred.await(firstFrame);
      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-rpc-brief"),
        cardId,
        brief: "The brief body.",
        createdAt: t0,
      });

      const items = yield* Deferred.await(collected);
      assert.lengthOf(items, 2);
      const [initial, updated] = items;
      assert.strictEqual(initial?.kind, "card-detail");
      assert.strictEqual(initial?.detail.card.id, cardId);
      assert.strictEqual(initial?.detail.brief, null);
      // The re-emitted frame carries the post-change aggregate and body.
      assert.strictEqual(updated?.detail.card.briefRef, "brief");
      assert.strictEqual(updated?.detail.brief, "The brief body.");
    }),
  );

  it.effect("re-emits only for related cards, and never an unchanged frame", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      yield* seedCard;
      const create = (id: BoardCardId, title: string, orderKey: string) =>
        engine.dispatch({
          type: "board.card.create",
          commandId: CommandId.make(`cmd-rel-create-${id}`),
          cardId: id,
          projectId,
          title,
          orderKey,
          createdAt: t0,
        });
      const subject = BoardCardId.make("card-rel-subject");
      const dependency = BoardCardId.make("card-rel-dependency");
      const unrelated = BoardCardId.make("card-rel-unrelated");
      yield* create(dependency, "Dependency", "a");
      yield* create(unrelated, "Unrelated", "b");
      yield* create(subject, "Subject", "c");
      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-rel-depends"),
        cardId: subject,
        dependsOn: [dependency],
        createdAt: t0,
      });
      const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);

      const frames = yield* Queue.unbounded<BoardCardDetailStreamItem>();
      yield* Effect.forkScoped(
        handlers["board.subscribeCard"]({ cardId: subject }).pipe(
          Stream.runForEach((item) => Queue.offer(frames, item)),
          Effect.scoped,
        ),
      );
      const initial = yield* Queue.take(frames);
      // A related card changing nothing the detail shows: a re-read, but no frame.
      yield* engine.dispatch({
        type: "board.card.reorder",
        commandId: CommandId.make("cmd-rel-reorder-dependency"),
        cardId: dependency,
        orderKey: "d",
        createdAt: t0,
      });
      // An unrelated card: no frame.
      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-rel-unrelated-title"),
        cardId: unrelated,
        title: "Unrelated renamed",
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-rel-dependency-title"),
        cardId: dependency,
        title: "Dependency renamed",
        createdAt: t0,
      });
      // Taken before the next dispatch, so the frames cannot coalesce. Had the
      // reorder or the unrelated rename emitted, that frame would arrive here.
      const dependencyFrame = yield* Queue.take(frames);
      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-rel-subject-brief"),
        cardId: subject,
        brief: "Subject brief.",
        createdAt: t0,
      });

      const subjectFrame = yield* Queue.take(frames);
      assert.strictEqual(initial.detail.dependencies[0]?.title, "Dependency");
      assert.strictEqual(dependencyFrame.detail.dependencies[0]?.title, "Dependency renamed");
      assert.strictEqual(dependencyFrame.detail.brief, null);
      assert.strictEqual(subjectFrame.detail.brief, "Subject brief.");
    }),
  );
});

// T3o: the forced re-check has to survive the wire. The automatic
// triggers must stay on the cached path — a burst of card opens costing one
// forge call is what makes the refresh free — and a human's "Check again" must
// not be answered out of that same cache.
it.layer(makeBoardRpcTestLayer("t3o-board-rpc-refresh-test-"))(
  "board.refreshCardPullRequest",
  (it) => {
    it.effect("rejects a session without the orchestration read scope", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([]);
        const failure = yield* Effect.flip(
          handlers["board.refreshCardPullRequest"]({ cardId, force: true }),
        );
        assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
        assert.deepStrictEqual(supervisorCalls.refresh, []);
      }),
    );

    it.effect("passes a human's force through, and omits it for the automatic refresh", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);
        supervisorCalls.refresh.length = 0;

        yield* handlers["board.refreshCardPullRequest"]({ cardId });
        yield* handlers["board.refreshCardPullRequest"]({ cardId, force: false });
        yield* handlers["board.refreshCardPullRequest"]({ cardId, force: true });

        assert.deepStrictEqual(supervisorCalls.refresh, [
          String(cardId),
          String(cardId),
          `${String(cardId)}:force`,
        ]);
      }),
    );

    it.effect("returns the outcome rather than silence", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);
        const outcome = yield* handlers["board.refreshCardPullRequest"]({ cardId, force: true });
        assert.deepStrictEqual(outcome, { outcome: "none" });
      }),
    );
  },
);

// A forced removal destroys uncommitted work, so it needs the
// operate scope — reading a board must never be enough to empty a checkout.
it.layer(makeBoardRpcTestLayer("t3o-board-rpc-remove-worktree-test-"))(
  "board.removeCardWorktree",
  (it) => {
    it.effect("rejects a session with only the read scope", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);
        const failure = yield* Effect.flip(handlers["board.removeCardWorktree"]({ cardId }));
        assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
        assert.deepStrictEqual(supervisorCalls.removeWorktree, []);
      }),
    );

    it.effect("reaches the supervisor with the operate scope and returns its outcome", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([AuthOrchestrationOperateScope]);
        const outcome = yield* handlers["board.removeCardWorktree"]({ cardId });
        assert.deepStrictEqual(outcome, { outcome: "removed" });
        assert.deepStrictEqual(supervisorCalls.removeWorktree, [String(cardId)]);
      }),
    );
  },
);

// Stop CI rides Retry CI's method, so it is human-only and needs the
// operate scope the same way; an old client's bare `{ cardId }` is a retry.
it.layer(makeBoardRpcTestLayer("t3o-board-rpc-ci-action-test-"))("board.retryCi", (it) => {
  it.effect("rejects Stop CI from a session with only the read scope", () =>
    Effect.gen(function* () {
      yield* seedCard;
      const before = supervisorCalls.ciAction.length;
      const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);
      const failure = yield* Effect.flip(handlers["board.retryCi"]({ cardId, action: "stop" }));
      assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
      assert.strictEqual(supervisorCalls.ciAction.length, before);
    }),
  );

  it.effect("passes Stop through with the operate scope, and a bare call retries", () =>
    Effect.gen(function* () {
      yield* seedCard;
      const handlers = yield* makeHandlers([AuthOrchestrationOperateScope]);
      assert.deepStrictEqual(yield* handlers["board.retryCi"]({ cardId, action: "stop" }), {
        outcome: "stopped",
      });
      assert.deepStrictEqual(yield* handlers["board.retryCi"]({ cardId }), {
        outcome: "retried",
      });
      assert.deepStrictEqual(supervisorCalls.ciAction.slice(-2), [
        `${String(cardId)}:stop`,
        `${String(cardId)}:retry`,
      ]);
    }),
  );
});

// A step skip is human-only like Skip CI, so it needs the operate scope.
it.layer(makeBoardRpcTestLayer("t3o-board-rpc-ci-skip-step-test-"))("board.ciSkipStep", (it) => {
  it.effect("rejects a session with only the read scope, and passes the operate scope", () =>
    Effect.gen(function* () {
      yield* seedCard;
      const input = { cardId, runId: "ci-run", stepIndex: 1, skip: true };
      const readOnly = yield* makeHandlers([AuthOrchestrationReadScope]);
      const failure = yield* Effect.flip(readOnly["board.ciSkipStep"](input));
      assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
      assert.deepStrictEqual(supervisorCalls.skipStep, []);
      const operate = yield* makeHandlers([AuthOrchestrationOperateScope]);
      assert.deepStrictEqual(yield* operate["board.ciSkipStep"](input), { outcome: "marked" });
      assert.deepStrictEqual(supervisorCalls.skipStep, [`${String(cardId)}:1:true`]);
    }),
  );
});

// "Check again" on a kept worktree removes a durable checkout, so it needs the
// operate scope like "Remove worktree" does.
it.layer(makeBoardRpcTestLayer("t3o-board-rpc-check-worktree-test-"))(
  "board.checkCardWorktree",
  (it) => {
    it.effect("rejects a session with only the read scope", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);
        const failure = yield* Effect.flip(handlers["board.checkCardWorktree"]({ cardId }));
        assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
        assert.deepStrictEqual(supervisorCalls.checkWorktree, []);
      }),
    );

    it.effect("reaches the supervisor with the operate scope and returns its outcome", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([AuthOrchestrationOperateScope]);
        const outcome = yield* handlers["board.checkCardWorktree"]({ cardId });
        assert.deepStrictEqual(outcome, { outcome: "kept", reason: "Uncommitted changes" });
        assert.deepStrictEqual(supervisorCalls.checkWorktree, [String(cardId)]);
      }),
    );
  },
);

// "Link one" writes the card's pull request, so it needs the operate
// scope; the server parses what was typed, and a refusal reaches the card as
// the supervisor worded it.
it.layer(makeBoardRpcTestLayer("t3o-board-rpc-link-pr-test-"))(
  "board.linkCardPullRequest",
  (it) => {
    it.effect("rejects a session with only the read scope", () =>
      Effect.gen(function* () {
        yield* seedCard;
        supervisorCalls.link.length = 0;
        const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);
        const failure = yield* Effect.flip(
          handlers["board.linkCardPullRequest"]({ cardId, target: "#75" }),
        );
        assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
        assert.deepStrictEqual(supervisorCalls.link, []);
      }),
    );

    it.effect("parses what was typed and links it", () =>
      Effect.gen(function* () {
        yield* seedCard;
        supervisorCalls.link.length = 0;
        const handlers = yield* makeHandlers([AuthOrchestrationOperateScope]);
        const outcome = yield* handlers["board.linkCardPullRequest"]({
          cardId,
          target: "https://github.com/acme/repo/pull/75",
        });
        assert.deepStrictEqual(outcome, { outcome: "linked", number: 75 });
        yield* handlers["board.linkCardPullRequest"]({ cardId, target: "#76" });
        assert.deepStrictEqual(supervisorCalls.link, [
          `${String(cardId)}:https://github.com/acme/repo/pull/75`,
          `${String(cardId)}:#76`,
        ]);
      }),
    );

    it.effect("passes the supervisor's refusal through in its own words", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([AuthOrchestrationOperateScope]);
        const outcome = yield* handlers["board.linkCardPullRequest"]({ cardId, target: "404" });
        assert.deepStrictEqual(outcome, {
          outcome: "refused",
          detail: "Could not find pull request #404: Not Found",
        });
      }),
    );

    it.effect("refuses text that names no pull request without asking the forge", () =>
      Effect.gen(function* () {
        yield* seedCard;
        supervisorCalls.link.length = 0;
        const handlers = yield* makeHandlers([AuthOrchestrationOperateScope]);
        const outcome = yield* handlers["board.linkCardPullRequest"]({
          cardId,
          target: "the auth fix",
        });
        assert.strictEqual(outcome.outcome, "refused");
        assert.deepStrictEqual(supervisorCalls.link, []);
      }),
    );
  },
);

it.layer(makeBoardRpcTestLayer("t3o-board-rpc-dispatch-test-"))(
  "board.dispatchCommand (T3O-57)",
  (it) => {
    const move = (commandId: string) =>
      ({
        type: "board.card.move",
        commandId: CommandId.make(commandId),
        cardId,
        toStage: BoardStageId.make("sprint"),
        createdAt: t0,
      }) as const;

    it.effect("rejects a session with only the read scope, before the engine sees it", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const engine = yield* boardStackEngine;
        const before = yield* engine.boardEngine.latestSequence;
        const handlers = yield* makeHandlers([AuthOrchestrationReadScope]);
        const failure = yield* Effect.flip(handlers["board.dispatchCommand"](move("cmd-denied")));
        assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
        assert.strictEqual(yield* engine.boardEngine.latestSequence, before);
      }),
    );

    it.effect("decides the command on the board engine and stamps the human actor", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const engine = yield* boardStackEngine;
        const handlers = yield* makeHandlers([
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
        ]);
        const result = yield* handlers["board.dispatchCommand"](move("cmd-move-sprint"));
        assert.strictEqual(result.sequence, yield* engine.boardEngine.latestSequence);
        const model = yield* engine.boardEngine.getReadModel;
        assert.strictEqual(model.board?.cards.find((card) => card.id === cardId)?.stage, "sprint");
        const detail = Stream.runHead(handlers["board.subscribeCard"]({ cardId })).pipe(
          Effect.scoped,
        );
        const activity = (yield* detail).pipe((item) =>
          item._tag === "Some" ? item.value.detail.activity : [],
        );
        assert.isTrue(activity.some((entry) => entry.actor.name === "Rpc Tester"));
      }),
    );

    it.effect("returns a refusal in the decider's own words", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([AuthOrchestrationOperateScope]);
        const failure = yield* Effect.flip(
          handlers["board.dispatchCommand"]({
            ...move("cmd-move-missing"),
            cardId: BoardCardId.make("card-missing"),
          }),
        );
        assert.strictEqual(failure._tag, "BoardDispatchCommandError");
        assert.include(failure.message, "card-missing");
      }),
    );
  },
);

it.layer(makeBoardRpcTestLayer("t3o-board-rpc-archived-test-"))(
  "board.getArchivedCards (T3O-57)",
  (it) => {
    it.effect("lists an archived card, which the live board no longer carries", () =>
      Effect.gen(function* () {
        yield* seedCard;
        const handlers = yield* makeHandlers([
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
        ]);
        assert.deepStrictEqual((yield* handlers["board.getArchivedCards"]({})).cards, []);
        yield* handlers["board.dispatchCommand"]({
          type: "board.card.archive",
          commandId: CommandId.make("cmd-archive"),
          cardId,
          createdAt: t0,
        });
        const archived = yield* handlers["board.getArchivedCards"]({});
        assert.deepStrictEqual(
          archived.cards.map((card) => card.cardId),
          [cardId],
        );
      }),
    );

    it.effect("rejects a session without the read scope", () =>
      Effect.gen(function* () {
        const handlers = yield* makeHandlers([]);
        const failure = yield* Effect.flip(handlers["board.getArchivedCards"]({}));
        assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
      }),
    );
  },
);

// T3o: an import that places a schedule creates an unattended full-access agent (T3O-117).
it.layer(makeBoardRpcTestLayer("t3o-board-rpc-import-schedules-test-"))(
  "board.projectConfig.import",
  (it) => {
    it.effect("refuses schedule placements from a settings-only session", () =>
      Effect.gen(function* () {
        const handlers = yield* makeHandlers([AuthSettingsWriteScope]);
        const failure = yield* Effect.flip(
          handlers["board.projectConfig.import"]({
            projectId,
            blobSha: "blob-1",
            expectedConfigVersion: "v1",
            schedulePlacements: { nightly: EnvironmentId.make("env-board") },
          }),
        );
        assert.strictEqual(failure._tag, "EnvironmentAuthorizationError");
        assert.strictEqual(
          failure._tag === "EnvironmentAuthorizationError" ? failure.requiredScope : null,
          AuthOrchestrationOperateScope,
        );
      }),
    );
  },
);

it("boardClientOrigin keeps only a valid surface and app version", () => {
  assert.deepStrictEqual(
    boardClientOrigin({
      surface: "desktop",
      appVersion: "0.1.6",
      clientAppVersion: "0.1.6",
      deviceType: "laptop",
    }),
    { surface: "desktop", appVersion: "0.1.6" },
  );
  assert.deepStrictEqual(boardClientOrigin({ surface: "toaster", appVersion: "0.1.6" }), {
    appVersion: "0.1.6",
  });
  assert.strictEqual(boardClientOrigin({}), undefined);
  assert.strictEqual(boardClientOrigin({ surface: 7, appVersion: "" }), undefined);
});
