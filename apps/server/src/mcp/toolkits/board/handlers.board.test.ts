/**
 * The real board tool handlers against the real orchestration engine and projection, so every
 * write runs MCP handler, command, decider, event, projector and table end to end.
 */
import {
  BoardCardAttachmentId,
  BoardLabelColour,
  BoardCardId,
  boardPlanId,
  BoardStageId,
  type BoardCard,
  type BoardCardPullRequest,
  type BoardPlanId,
  type BoardCardPullRequestTarget,
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { McpSchema } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ServerConfig } from "../../../config.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import type { McpInvocationScope } from "../../McpInvocationContext.ts";
import { BoardEngine } from "../../../board/BoardEngine.ts";
import { BoardQueries } from "../../../board/BoardQueries.ts";
import { BoardCommandInvariantError } from "../../../board/errors.ts";
import { ThreadGateway } from "../../../board/ThreadGateway.ts";
import {
  SupervisorReactor,
  type SupervisorReactorShape,
} from "../../../board/supervisorReactor.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import { boardPlanSizeWarnings, boardHandlers, boardTurnRequestedSince } from "./handlers.ts";
import { BoardToolkit } from "./tools.ts";
import { projectBoardEvent, type BoardReadModel } from "../../../board/projector.ts";
import {
  boardStackEngine,
  boardStackSnapshotQuery,
  makeBoardStackTestLayer,
} from "../../../board/boardStack.testkit.ts";

/** The forge as these tests see it: #75, #76 and #77 exist, nothing
    else. #77 resolves but its link is then refused (`refusedLink`). */
const forgePullRequests = new Map<number, BoardCardPullRequest>(
  [75, 76, 77].map((number) => [
    number,
    {
      number,
      url: `https://github.com/acme/repo/pull/${number}`,
      state: "open",
      title: `Stack layer ${number}`,
      headBranch: `stack/layer-${number}`,
      baseRef: "main",
      linked: true,
      checkedAt: "2026-01-01T00:00:00.000Z",
    },
  ]),
);

/**
 * The supervisor's link methods over the fake forge above, landing through the REAL engine so a
 * test sees the card hold the pull request. The supervisor's own lookup and settle are covered in
 * `board/linkedPullRequest.test.ts`.
 */
const refusedLink = 77;

/** T3o (T3O-151): every ruling `resolveStuckReview` handed the reactor, and what it answers. */
const reviewRulings: Array<{
  cardId: string;
  ruling: string;
  note: string | null;
  decidedBy: string;
}> = [];
let reviewRulingOutcome: "started" | "not-stuck" | "step-running" = "started";

/** T3o (T3O-155): every restart the CI tool asked for, what it answers, and who took part in
    each thread's run. */
const ciRestarts: Array<Parameters<SupervisorReactorShape["restartCi"]>[1] & { cardId: string }> =
  [];
let ciRestartOutcome: ReturnType<SupervisorReactorShape["restartCi"]> extends Effect.Effect<infer A>
  ? A
  : never = { outcome: "restarted", replaced: true };
const runPresence = new Map<string, "yes" | "no" | "unknown">();

const SupervisorLinkStub = Layer.effect(
  SupervisorReactor,
  Effect.gen(function* () {
    const engine = yield* boardStackEngine;
    let commands = 0;
    const resolve = (target: BoardCardPullRequestTarget) => {
      const number = target.number ?? Number(target.url?.split("/").at(-1));
      const pullRequest = forgePullRequests.get(number);
      return pullRequest === undefined
        ? ({ outcome: "refused", detail: `Could not find pull request #${number}.` } as const)
        : ({ outcome: "resolved", pullRequest } as const);
    };
    return {
      requestReviewRound: (cardId, carry, decidedBy) =>
        Effect.sync(() => {
          reviewRulings.push({
            cardId,
            ruling: carry?.ruling ?? "none",
            note: carry?.note ?? null,
            decidedBy: decidedBy ?? "human",
          });
          return reviewRulingOutcome === "started"
            ? ({ outcome: "started", round: 2 } as const)
            : ({ outcome: reviewRulingOutcome } as const);
        }),
      restartCi: (cardId, options) =>
        Effect.sync(() => {
          ciRestarts.push({ cardId, ...options });
          return ciRestartOutcome;
        }),
      resolvePullRequestLink: (_projectId, target) => Effect.succeed(resolve(target)),
      linkPullRequest: (cardId, target, options) =>
        Effect.gen(function* () {
          const resolution =
            target === null || options?.resolved !== undefined ? null : resolve(target);
          if (resolution?.outcome === "refused") return resolution;
          const pullRequest =
            target === null ? null : (options?.resolved ?? resolution!.pullRequest!);
          if (pullRequest?.number === refusedLink) {
            return { outcome: "refused", detail: "The forge stopped answering." } as const;
          }
          commands += 1;
          return yield* engine
            .dispatch({
              type: "board.card.set-linked-pull-request",
              commandId: CommandId.make(`cmd-link-pr-${commands}`),
              cardId,
              pullRequest,
              createdAt: t0,
            })
            .pipe(
              Effect.as(
                pullRequest === null
                  ? ({ outcome: "unlinked" } as const)
                  : ({ outcome: "linked", number: pullRequest.number } as const),
              ),
              Effect.catch((error) =>
                Effect.succeed({ outcome: "refused", detail: error.message } as const),
              ),
            );
        }),
    } as Pick<
      SupervisorReactorShape,
      "resolvePullRequestLink" | "linkPullRequest" | "requestReviewRound" | "restartCi"
    > as SupervisorReactorShape;
  }),
);

const makeLayer = (prefix: string) =>
  makeBoardStackTestLayer(prefix).pipe(
    // The create tool reads (and may assign) the project's key prefix from
    // board settings — an in-memory settings runtime is enough.
    Layer.provideMerge(ServerSettings.layerTest()),
    // On top, so the stub links through the same engine the handlers write to.
    (base) => SupervisorLinkStub.pipe(Layer.provideMerge(base)),
    // T3o (T3O-155): who took part in a run, as a test sets it.
    (base) =>
      Layer.effect(
        ThreadGateway,
        Effect.map(ThreadGateway, (gateway) => ({
          ...gateway,
          personInCurrentRun: (threadId: ThreadId) =>
            Effect.succeed(runPresence.get(threadId) ?? ("no" as const)),
        })),
      ).pipe(Layer.provideMerge(base)),
  );

const t0 = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project-a");
const cardId = BoardCardId.make("card-1");
const linkedThread = ThreadId.make("thread-linked");
const orphanThread = ThreadId.make("thread-orphan");

const scopeFor = (threadId: ThreadId): McpInvocationScope => ({
  environmentId: EnvironmentId.make("env-1"),
  requestNamespace: "sess-1",
  thread: {
    threadId,
    providerSessionId: "sess-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["board"]),
  issuedAt: 0,
});

const withScope = (threadId: ThreadId) =>
  Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(threadId));

const withSubagentScope = (threadId: ThreadId) => {
  const scope = scopeFor(threadId);
  return Effect.provideService(McpInvocationContext.McpInvocationContext, {
    ...scope,
    thread: { ...scope.thread!, subagent: true },
  });
};

/** Create a project, a card, a real thread, and link the thread to the card,
    so a handler call from `linkedThread` resolves `card-1`. */
const seed = Effect.fn("seed")(function* () {
  const engine = yield* boardStackEngine;
  yield* engine.dispatch({
    type: "project.create",
    commandId: CommandId.make("cmd-project"),
    projectId,
    title: "Project A",
    workspaceRoot: "/tmp/project-a",
    defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    createdAt: t0,
  });
  yield* engine.dispatch({
    type: "board.card.create",
    commandId: CommandId.make("cmd-card"),
    cardId,
    projectId,
    title: "First card",
    orderKey: "m",
    createdAt: t0,
  });
  yield* engine.dispatch({
    type: "thread.create",
    commandId: CommandId.make("cmd-thread"),
    threadId: linkedThread,
    projectId,
    title: "Planning thread",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: t0,
  });
  yield* engine.dispatch({
    type: "board.card.link-thread",
    commandId: CommandId.make("cmd-link"),
    cardId,
    threadId: linkedThread,
    role: "planning",
    createdAt: t0,
  });
});

it.layer(makeLayer("t3o-board-mcp-test-"))("board mcp toolkit", (it) => {
  it.effect("resolves the caller's card from its thread with no card id in the payload", () =>
    Effect.gen(function* () {
      yield* seed();
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(linkedThread));
      assert.strictEqual(context.card.id, cardId);
      assert.strictEqual(context.card.key, "CARD-1");
    }),
  );

  it.effect("lists the brief's attachments with absolute paths the agent can read (t3o-32)", () =>
    Effect.gen(function* () {
      yield* seed();
      const engine = yield* boardStackEngine;
      const config = yield* ServerConfig;
      yield* engine.dispatch({
        type: "board.card.attach",
        commandId: CommandId.make("cmd-attach"),
        cardId,
        attachment: {
          id: BoardCardAttachmentId.make("att-1"),
          name: "bug.png",
          type: "image",
          mimeType: "image/png",
          sizeBytes: 12,
          addedAt: t0,
        },
        createdAt: t0,
      });
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(linkedThread));
      assert.strictEqual(context.attachments.length, 1);
      const [entry] = context.attachments;
      assert.strictEqual(entry?.name, "bug.png");
      assert.strictEqual(entry?.type, "image");
      assert.isTrue(entry !== undefined && entry.path.startsWith(config.stateDir));
      assert.isTrue(entry?.path.endsWith(`board/attachments/${cardId}/bug.png`));
      // The aggregate carries the record too (K5): the count on the shell and
      // the list on the detail both derive from it.
      assert.strictEqual(context.card.attachments.length, 1);
    }),
  );

  it.effect("rejects a card-scoped tool from an unlinked thread with an actionable message", () =>
    Effect.gen(function* () {
      yield* seed();
      const failure = yield* Effect.flip(
        boardHandlers.board_get_card_context().pipe(withScope(orphanThread)),
      );
      assert.strictEqual(failure.code, "thread-not-linked");
      assert.include(failure.message, "adopt");
    }),
  );

  // An OAuth client ("use T3 Code in another app") is no thread, so it has no card to act for:
  // a board read or write from it is refused and changes nothing (T3O-72).
  it.effect("refuses board tools from an MCP client that is not a thread", () =>
    Effect.gen(function* () {
      yield* seed();
      const oauthClient = Effect.provideService(McpInvocationContext.McpInvocationContext, {
        ...scopeFor(linkedThread),
        thread: undefined,
        client: { sessionId: "oauth-1", label: "Another app", access: "full-access" },
      });
      const asThread = boardHandlers.board_list_cards({}).pipe(withScope(orphanThread));
      const cardsBefore = (yield* asThread).cards.length;
      const created = yield* Effect.flip(
        boardHandlers.board_create_card({ projectId, title: "From outside" }).pipe(oauthClient),
      );
      assert.strictEqual(created.code, "rejected");
      const listed = yield* Effect.flip(boardHandlers.board_list_cards({}).pipe(oauthClient));
      assert.strictEqual(listed.code, "rejected");
      assert.strictEqual((yield* asThread).cards.length, cardsBefore);
    }),
  );

  it.effect("shows the board tools to a thread and hides them from any other MCP client", () =>
    Effect.gen(function* () {
      const shown = (scope: McpInvocationScope) =>
        Effect.sync(() =>
          Object.values(BoardToolkit.tools).map((tool) => {
            const enabled = Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen);
            return enabled?.({ protocolVersion: "2025-06-18", capabilities: {} }) ?? true;
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
      assert.isTrue((yield* shown(scopeFor(linkedThread))).every(Boolean));
      const oauthClient = {
        ...scopeFor(linkedThread),
        thread: undefined,
        client: { sessionId: "oauth-1", label: "Another app", access: "full-access" as const },
      };
      assert.isTrue((yield* shown(oauthClient)).every((visible) => !visible));
    }),
  );

  it.effect("board_report_progress and board_request_input no longer exist (t3o-18, D13)", () =>
    Effect.gen(function* () {
      yield* seed();
      const names = Object.values(BoardToolkit.tools).map((tool) => tool.name);
      assert.notInclude(names, "board_report_progress");
      assert.notInclude(names, "board_request_input");
      assert.include(names, "board_get_card_context");
      assert.include(names, "board_complete_step");
    }),
  );

  it.effect("the card context carries every live thread's todo list (t3o-18, D13)", () =>
    Effect.gen(function* () {
      yield* seed();
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(linkedThread));
      // The link exists, so the thread rides — with no todo fields until it
      // emits its first `turn.plan.updated` (the cache fills forward).
      assert.deepStrictEqual(
        context.threads.map((entry) => entry.threadId),
        [linkedThread],
      );
      assert.strictEqual(context.threads[0]?.todoStatuses, undefined);
    }),
  );

  it.effect("board_complete_step twice produces exactly one completion", () =>
    Effect.gen(function* () {
      yield* seed();
      // Completions are validated against the card's LIVE step — select one,
      // as the reactor would, before the agent reports against it.
      const engine = yield* boardStackEngine;
      yield* engine.dispatch({
        type: "board.card.select-step",
        commandId: CommandId.make("cmd-select-step"),
        cardId,
        stepId: "build",
        stepLabel: "Build",
        stageLabel: "Building",
        prompt: "",
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
        mode: "plan",
        runtimeMode: "auto",
        humanInLoop: false,
        maxAttempts: 3,
        timeoutMs: 60_000,
        baseTipAtRoundStart: null,
        createdAt: t0,
      });
      const first = yield* boardHandlers
        .board_complete_step({ stepId: "build", outcome: "succeeded", summary: "Built" })
        .pipe(withScope(linkedThread));
      assert.strictEqual(first.alreadyCompleted, false);
      const second = yield* boardHandlers
        .board_complete_step({ stepId: "build", outcome: "failed", summary: "Contradiction" })
        .pipe(withScope(linkedThread));
      // The retry is a no-op that returns the first outcome.
      assert.strictEqual(second.alreadyCompleted, true);
      assert.strictEqual(second.outcome, "succeeded");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(linkedThread));
      assert.strictEqual(context.steps.length, 1);
      assert.strictEqual(context.steps[0]?.outcome, "succeeded");
    }),
  );

  // The completion contract without a step id: an agent is never told its stepId on a stage
  // that runs a single step.

  /** A card of its own, plus a thread linked to it — the toolkit's tests share
      one layer (and so one database), so a step-lifecycle test that reused
      `card-1` would collide with whatever step an earlier test left live. */
  /** A build-role completion the handler accepts. */
  const validBuild = {
    lead: "Built it on `board/x`, 1 commit, pushed.",
    notes: [],
    checks: [],
    areas: [],
  };

  const seedOwnCard = Effect.fn("seedOwnCard")(function* (suffix: string) {
    const engine = yield* boardStackEngine;
    const ownCard = BoardCardId.make(`card-${suffix}`);
    const ownThread = ThreadId.make(`thread-${suffix}`);
    // A project of its own too: card keys are allocated per project from a
    // running counter, so creating cards in `project-a` would renumber the
    // keys an earlier test asserts on.
    const ownProject = ProjectId.make(`project-${suffix}`);
    yield* engine.dispatch({
      type: "project.create",
      commandId: CommandId.make(`cmd-project-${suffix}`),
      projectId: ownProject,
      title: `Project ${suffix}`,
      workspaceRoot: `/tmp/project-${suffix}`,
      defaultModelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
      },
      createdAt: t0,
    });
    yield* engine.dispatch({
      type: "board.card.create",
      commandId: CommandId.make(`cmd-card-${suffix}`),
      cardId: ownCard,
      projectId: ownProject,
      title: `Card ${suffix}`,
      orderKey: "m",
      createdAt: t0,
    });
    yield* engine.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`cmd-thread-${suffix}`),
      threadId: ownThread,
      projectId: ownProject,
      title: `Thread ${suffix}`,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdAt: t0,
    });
    yield* engine.dispatch({
      type: "board.card.link-thread",
      commandId: CommandId.make(`cmd-link-${suffix}`),
      cardId: ownCard,
      threadId: ownThread,
      role: "building",
      createdAt: t0,
    });
    return { ownCard, ownThread, ownProject };
  });

  /** Put a live, admitted step on `ownCard`, owned by `ownThread`. `stepId`
      defaults to the one-step stage's id; a review-loop test passes its own. */
  const startStep = Effect.fn("startStep")(function* (input: {
    readonly ownCard: BoardCardId;
    readonly ownThread: ThreadId;
    readonly suffix: string;
    readonly stepId?: string;
  }) {
    const engine = yield* boardStackEngine;
    yield* engine.dispatch({
      type: "board.card.select-step",
      commandId: CommandId.make(`cmd-select-${input.suffix}`),
      cardId: input.ownCard,
      stepId: input.stepId ?? "building",
      stepLabel: null,
      stageLabel: "Building",
      prompt: "",
      providerInstanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
      mode: "plan",
      runtimeMode: "auto",
      humanInLoop: false,
      maxAttempts: 3,
      timeoutMs: 60_000,
      baseTipAtRoundStart: null,
      createdAt: t0,
    });
    yield* engine.dispatch({
      type: "board.card.admit-step",
      commandId: CommandId.make(`cmd-admit-${input.suffix}`),
      cardId: input.ownCard,
      stepId: input.stepId ?? "building",
      admitted: true,
      threadId: input.ownThread,
      createdAt: t0,
    });
  });

  /** What the reactor does once it observes a completion: settle the run row.
      The completion event itself only writes the ledger, so a step stays live
      — and retry-safe — until the supervisor acts on it. */
  const settleStep = Effect.fn("settleStep")(function* (input: {
    readonly ownCard: BoardCardId;
    readonly suffix: string;
    readonly stepId?: string;
  }) {
    const engine = yield* boardStackEngine;
    yield* engine.dispatch({
      type: "board.card.settle-step",
      commandId: CommandId.make(`cmd-settle-${input.suffix}`),
      cardId: input.ownCard,
      stepId: input.stepId ?? "building",
      outcome: "succeeded",
      createdAt: t0,
    });
  });

  it.effect("completes the caller's live step when no stepId is passed", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("omit");
      yield* startStep({ ...own, suffix: "omit" });
      const result = yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Built it", payload: validBuild })
        .pipe(withScope(own.ownThread));
      // The board resolved the id the agent was never told.
      assert.strictEqual(result.stepId, "building");
      assert.strictEqual(result.outcome, "succeeded");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 1);
      assert.strictEqual(context.steps[0]?.stepId, "building");
    }),
  );

  /** What an agent that stringified its own payload hands the tool — and, once
      the handler unwraps it, exactly what storing the object itself produces. */
  const stringifiedPayload = JSON.stringify(validBuild);
  const encodedPlainPayload = JSON.stringify("all done");

  // Some agents hand over a payload they already `JSON.stringify`d; storing it twice-wrapped
  // reads back as an unreadable payload.
  it.effect("stores an already-stringified payload unwrapped", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("wrapped");
      yield* startStep({ ...own, suffix: "wrapped" });
      yield* boardHandlers
        .board_complete_step({
          outcome: "succeeded",
          summary: "Reviewed",
          payload: stringifiedPayload,
        })
        .pipe(withScope(own.ownThread));
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      // Byte-for-byte what passing the object itself would have stored.
      assert.strictEqual(context.steps[0]?.payload, stringifiedPayload);
    }),
  );

  // The unwrap is for a stringified object, not for every string an agent
  // reports: a payload that is genuinely a string keeps its own encoding.
  it.effect("leaves a plain string payload alone", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("plain-string");
      // An opaque step — the build step now owes a structured payload.
      yield* startStep({ ...own, suffix: "plain-string", stepId: "planning" });
      yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Built", payload: "all done" })
        .pipe(withScope(own.ownThread));
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps[0]?.payload, encodedPlainPayload);
    }),
  );

  // A card leaving Planning unfinished abandons the step but keeps its
  // thread, whose interview may still finish after the move. Its completion has
  // to land, or the finished plan reads as unfinished on re-entry.
  it.effect("records the completion of a planning thread the card kept past the move", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("kept");
      const engine = yield* boardStackEngine;
      const planner = ThreadId.make("thread-kept-planner");
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-kept-planner"),
        threadId: planner,
        projectId: own.ownProject,
        title: "Planner",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.link-thread",
        commandId: CommandId.make("cmd-link-kept-planner"),
        cardId: own.ownCard,
        threadId: planner,
        role: "planning",
        createdAt: t0,
      });
      yield* startStep({ ...own, ownThread: planner, suffix: "kept", stepId: "planning" });
      yield* engine.dispatch({
        type: "board.card.settle-step",
        commandId: CommandId.make("cmd-abandon-kept"),
        cardId: own.ownCard,
        stepId: "planning",
        outcome: "abandoned",
        createdAt: t0,
      });

      const result = yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Plan written" })
        .pipe(withScope(planner));
      assert.strictEqual(result.stepId, "planning");
      assert.strictEqual(result.alreadyCompleted, false);
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(planner));
      assert.strictEqual(context.steps[0]?.stepId, "planning");
      assert.strictEqual(context.steps[0]?.outcome, "succeeded");
    }),
  );

  it.effect("rejects an omitted stepId from a thread with no work in progress", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("idle");
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({ outcome: "succeeded", summary: "Nothing to report" })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "no work in progress");
    }),
  );

  it.effect("an omitted stepId is retry-safe while the step is still live", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("retry");
      yield* startStep({ ...own, suffix: "retry" });
      yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Built it", payload: validBuild })
        .pipe(withScope(own.ownThread));
      // The completion event writes the ledger; the run row stays live until
      // the reactor settles it. So a repeat call resolves the SAME step and
      // hits the idempotent path, exactly as an explicit stepId does.
      const retry = yield* boardHandlers
        .board_complete_step({ outcome: "failed", summary: "Contradiction" })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(retry.alreadyCompleted, true);
      assert.strictEqual(retry.outcome, "succeeded");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 1);
    }),
  );

  it.effect("an omitted stepId stays retry-safe after the supervisor settles the step", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("settled");
      yield* startStep({ ...own, suffix: "settled" });
      yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Built it", payload: validBuild })
        .pipe(withScope(own.ownThread));
      // What the reactor does the moment it sees the completion — so in
      // production a retry almost always arrives against a TERMINAL run row.
      // The omitted-stepId shape the tool recommends must not be less
      // retry-safe than passing the id explicitly.
      yield* settleStep({ ownCard: own.ownCard, suffix: "settled" });

      const retry = yield* boardHandlers
        .board_complete_step({ outcome: "failed", summary: "Contradiction" })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(retry.stepId, "building");
      assert.strictEqual(retry.alreadyCompleted, true);
      assert.strictEqual(retry.outcome, "succeeded");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 1);
    }),
  );

  it.effect("rejects an omitted stepId from a thread that has never worked the card", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("sibling-idle");
      yield* startStep({ ...own, suffix: "sibling-idle" });
      // A second thread linked to the same card — an adopted conversation, say.
      // It owns no run, so it has nothing to complete. Adopted under `linked`,
      // as every client links: only the board links a thread under a stage, and
      // a planning link outliving its stage is a kept interview.
      const engine = yield* boardStackEngine;
      const sibling = ThreadId.make("thread-other-idle");
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-other-idle"),
        threadId: sibling,
        projectId: ProjectId.make("project-sibling-idle"),
        title: "Sibling",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.link-thread",
        commandId: CommandId.make("cmd-link-other-idle"),
        cardId: own.ownCard,
        threadId: sibling,
        role: "linked",
        createdAt: t0,
      });

      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({ outcome: "succeeded", summary: "Not mine" })
          .pipe(withScope(sibling)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "no work in progress");
      // And the real owner's run is untouched.
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.currentStep?.stepId, "building");
      assert.strictEqual(context.steps.length, 0);
    }),
  );

  it.effect("refuses an explicit stepId naming another thread's live step", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("sibling-explicit");
      yield* startStep({ ...own, suffix: "sibling-explicit" });
      const engine = yield* boardStackEngine;
      const sibling = ThreadId.make("thread-other-explicit");
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-other-explicit"),
        threadId: sibling,
        projectId: ProjectId.make("project-sibling-explicit"),
        title: "Sibling",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.link-thread",
        commandId: CommandId.make("cmd-link-other-explicit"),
        cardId: own.ownCard,
        threadId: sibling,
        role: "linked",
        createdAt: t0,
      });

      // `currentStep` hands every linked thread the live step id, and step ids
      // are predictable anyway — so knowing the id must not be enough to settle
      // a run you did not perform.
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({ stepId: "building", outcome: "succeeded", summary: "Not mine" })
          .pipe(withScope(sibling)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "another thread");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 0);
    }),
  );

  // ── The build step owes the Summary pane a structured payload ──

  it.effect("refuses a succeeded build with no payload, and accepts the retry", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("build-null");
      yield* startStep({ ...own, suffix: "build-null" });
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({ outcome: "succeeded", summary: "Built it" })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "{ lead, notes:");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 0);
      assert.strictEqual(context.currentStep?.stepId, "building");
      const retry = yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Built it", payload: validBuild })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(retry.alreadyCompleted, false);
      const recorded = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(recorded.steps[0]?.payload, stringifiedPayload);
    }),
  );

  it.effect("refuses a build payload of the wrong shape", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("build-shape");
      yield* startStep({ ...own, suffix: "build-shape" });
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({
            outcome: "succeeded",
            summary: "Built it",
            payload: { ...validBuild, checks: [{ status: "green", name: "lint", detail: "" }] },
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "does not parse");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 0);
    }),
  );

  it.effect("lets a build that produced nothing report failed without a payload", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("build-failed");
      yield* startStep({ ...own, suffix: "build-failed" });
      const result = yield* boardHandlers
        .board_complete_step({ outcome: "failed", summary: "Tests would not build" })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(result.outcome, "failed");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 1);
    }),
  );

  it.effect("leaves every other stage's payload opaque", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("build-other");
      yield* startStep({ ...own, suffix: "build-other", stepId: "planning" });
      const result = yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Planned it" })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(result.outcome, "succeeded");
      assert.strictEqual(result.alreadyCompleted, false);
    }),
  );

  it.effect("a build recorded before the contract stays frozen, not repairable", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("build-legacy");
      yield* startStep({ ...own, suffix: "build-legacy" });
      // What an older build left behind: a success with no payload,
      // written straight to the decider as the handler once did.
      const engine = yield* boardStackEngine;
      yield* engine.dispatch({
        type: "board.card.complete-step",
        commandId: CommandId.make("cmd-complete-build-legacy"),
        cardId: own.ownCard,
        stepId: "building",
        outcome: "succeeded",
        summary: "Built it",
        payload: null,
        threadId: own.ownThread,
        createdAt: t0,
      });
      const retry = yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Again", payload: validBuild })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(retry.alreadyCompleted, true);
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 1);
      assert.strictEqual(context.steps[0]?.payload, null);
    }),
  );

  // A broken completion must not become a deadlock: a recorded `succeeded` review nothing can
  // read can be neither converged on nor rewritten, so the loop would be stuck for good.

  const validReview = { reviewedSha: "abc123", findings: [] };

  it.effect("refuses a succeeded review step that recorded no payload", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("review-null");
      yield* startStep({ ...own, suffix: "review-null", stepId: "review@1" });
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({ stepId: "review@1", outcome: "succeeded", summary: "Reviewed it" })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "reviewedSha");
      // Nothing was persisted, so nothing is frozen: the step is still live and
      // the agent's retry can land.
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 0);
      assert.strictEqual(context.currentStep?.stepId, "review@1");
      // And the retry does land.
      const retry = yield* boardHandlers
        .board_complete_step({
          stepId: "review@1",
          outcome: "succeeded",
          summary: "Reviewed it",
          payload: validReview,
        })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(retry.alreadyCompleted, false);
    }),
  );

  /** Run one review-loop phase to a recorded success on the caller's thread. */
  const recordPhase = Effect.fn("recordPhase")(function* (
    own: { readonly ownCard: BoardCardId; readonly ownThread: ThreadId },
    stepId: string,
    payload: unknown,
  ) {
    const suffix = `${own.ownCard}-${stepId}`;
    yield* startStep({ ...own, suffix, stepId });
    yield* boardHandlers
      .board_complete_step({ stepId, outcome: "succeeded", summary: stepId, payload })
      .pipe(withScope(own.ownThread));
    yield* settleStep({ ...own, suffix, stepId });
  });

  it.effect("T3O-51: refuses reserved and duplicate finding ids from a reviewer", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("review-ids");
      yield* startStep({ ...own, suffix: "review-ids", stepId: "review@1" });
      const finding = (id: string) => ({ id, severity: "critical", title: "x" });
      for (const findings of [[finding("carried:r1:f1")], [finding("f1"), finding("f1")]]) {
        const failure = yield* Effect.flip(
          boardHandlers
            .board_complete_step({
              stepId: "review@1",
              outcome: "succeeded",
              summary: "Reviewed",
              payload: { reviewedSha: "abc", findings },
            })
            .pipe(withScope(own.ownThread)),
        );
        assert.strictEqual(failure.code, "invalid-input");
      }
    }),
  );

  it.effect(
    "T3O-51: an adjudication must say anotherRound, and re-triage must cover every id",
    () =>
      Effect.gen(function* () {
        yield* seed();
        const own = yield* seedOwnCard("adjudicate-flag");
        yield* recordPhase(own, "review@1", {
          reviewedSha: "abc",
          findings: [{ id: "f1", severity: "critical", title: "x" }],
        });
        yield* recordPhase(own, "triage@1", {
          fixedSha: "abc",
          dispositions: [{ findingId: "f1", action: "rejected", note: "no" }],
        });
        yield* startStep({ ...own, suffix: "adjudicate-flag", stepId: "adjudicate@1" });
        const verdicts = [{ findingId: "f1", verdict: "rejection-unjustified", note: "yes" }];
        const failure = yield* Effect.flip(
          boardHandlers
            .board_complete_step({
              stepId: "adjudicate@1",
              outcome: "succeeded",
              summary: "Ruled",
              payload: { verdicts },
            })
            .pipe(withScope(own.ownThread)),
        );
        assert.strictEqual(failure.code, "invalid-input");
        assert.include(failure.message, "anotherRound");
        yield* boardHandlers
          .board_complete_step({
            stepId: "adjudicate@1",
            outcome: "succeeded",
            summary: "Ruled",
            payload: { verdicts, anotherRound: true },
          })
          .pipe(withScope(own.ownThread));
        yield* settleStep({ ...own, suffix: "adjudicate-flag", stepId: "adjudicate@1" });

        yield* startStep({ ...own, suffix: "retriage", stepId: "retriage@1" });
        const missing = yield* Effect.flip(
          boardHandlers
            .board_complete_step({
              stepId: "retriage@1",
              outcome: "succeeded",
              summary: "Re-triaged",
              payload: { fixedSha: "abc", dispositions: [] },
            })
            .pipe(withScope(own.ownThread)),
        );
        assert.strictEqual(missing.code, "invalid-input");
        assert.include(missing.message, "'f1'");
      }),
  );

  /** T3O-151: a round where triage and the adjudicator still disagree after a second pass. */
  const recordDeadlock = Effect.fn("recordDeadlock")(function* (
    own: {
      readonly ownCard: BoardCardId;
      readonly ownThread: ThreadId;
    },
    finalVerdict: "rejection-unjustified" | "rejection-justified" = "rejection-unjustified",
  ) {
    yield* recordPhase(own, "review@1", {
      reviewedSha: "abc",
      findings: [{ id: "f1", severity: "critical", title: "Broken", file: "a.ts", line: 2 }],
    });
    yield* recordPhase(own, "triage@1", {
      fixedSha: "abc",
      dispositions: [{ findingId: "f1", action: "rejected", note: "no" }],
    });
    yield* recordPhase(own, "adjudicate@1", {
      verdicts: [{ findingId: "f1", verdict: "rejection-unjustified", note: "yes" }],
      anotherRound: true,
    });
    yield* recordPhase(own, "retriage@1", {
      fixedSha: "abc",
      dispositions: [{ findingId: "f1", action: "rejected", note: "still no" }],
    });
    yield* recordPhase(own, "readjudicate@1", {
      verdicts: [{ findingId: "f1", verdict: finalVerdict, note: "still yes" }],
      anotherRound: finalVerdict === "rejection-unjustified",
    });
  });

  it.effect("T3O-151: the adjudicator cannot escalate when it settles disagreements", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("no-escalate");
      yield* recordPhase(own, "review@1", {
        reviewedSha: "abc",
        findings: [{ id: "f1", severity: "critical", title: "x" }],
      });
      yield* recordPhase(own, "triage@1", {
        fixedSha: "abc",
        dispositions: [{ findingId: "f1", action: "rejected", note: "no" }],
      });
      yield* startStep({ ...own, suffix: "no-escalate", stepId: "adjudicate@1" });
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({
            stepId: "adjudicate@1",
            outcome: "succeeded",
            summary: "Escalated",
            payload: {
              verdicts: [{ findingId: "f1", verdict: "escalated", note: "the owner decides" }],
              anotherRound: true,
            },
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "The owner has delegated disagreements to you");
    }),
  );

  it.effect(
    "T3O-151: a second-pass accepted critical rejection is logged once, never again on a retry",
    () =>
      Effect.gen(function* () {
        yield* seed();
        const own = yield* seedOwnCard("log-readjudicate");
        yield* recordDeadlock(own, "rejection-justified");
        const reviewDecisions = Effect.map(
          boardHandlers.board_get_card_context().pipe(withScope(own.ownThread)),
          (context) => context.decisions.filter((d) => d.stepId === "readjudicate@1"),
        );
        const logged = yield* reviewDecisions;
        assert.strictEqual(logged.length, 1);
        assert.strictEqual(logged[0]?.flag, "important");
        assert.include(logged[0]?.question ?? "", "Broken (a.ts:2)");

        // A repeat completion records nothing new, and logs nothing new.
        const retry = yield* boardHandlers
          .board_complete_step({
            stepId: "readjudicate@1",
            outcome: "succeeded",
            summary: "again",
            payload: {
              verdicts: [{ findingId: "f1", verdict: "rejection-justified", note: "still yes" }],
              anotherRound: false,
            },
          })
          .pipe(withScope(own.ownThread));
        assert.isTrue(retry.alreadyCompleted);
        assert.strictEqual((yield* reviewDecisions).length, 1);
      }),
  );

  it.effect("T3O-151: a deadlock is left to the review-settle gate to log", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("log-deadlock");
      yield* recordDeadlock(own);
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.decisions.filter((d) => d.stepId === "readjudicate@1").length, 0);

      const retry = yield* boardHandlers
        .board_complete_step({
          stepId: "readjudicate@1",
          outcome: "succeeded",
          summary: "again",
          payload: {
            verdicts: [{ findingId: "f1", verdict: "rejection-unjustified", note: "still yes" }],
            anotherRound: true,
          },
        })
        .pipe(withScope(own.ownThread));
      // The loop is stuck, so the repeat reply names the way out.
      assert.include(retry.message ?? "", "resolveStuckReview");
    }),
  );

  it.effect("T3O-151: a repeat completion on a healthy loop names no way out", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("healthy-repeat");
      yield* recordPhase(own, "review@1", {
        reviewedSha: "abc",
        findings: [{ id: "f1", severity: "critical", title: "x" }],
      });
      const retry = yield* boardHandlers
        .board_complete_step({
          stepId: "review@1",
          outcome: "succeeded",
          summary: "again",
          payload: {
            reviewedSha: "abc",
            findings: [{ id: "f1", severity: "critical", title: "x" }],
          },
        })
        .pipe(withScope(own.ownThread));
      assert.isTrue(retry.alreadyCompleted);
      assert.isUndefined(retry.message);
    }),
  );

  it.effect("T3O-151: resolveStuckReview rules through the reactor as an agent", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("resolve-stuck");
      yield* recordDeadlock(own);
      reviewRulings.length = 0;
      reviewRulingOutcome = "started";

      // Never with a stage move.
      const withMove = yield* Effect.flip(
        boardHandlers
          .board_move_card({
            cardId: own.ownCard,
            toStage: BoardStageId.make("done"),
            resolveStuckReview: { ruling: "fix", note: "do it" },
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(withMove.code, "invalid-input");

      // Never from a delegated child.
      const delegated = yield* Effect.flip(
        boardHandlers
          .board_move_card({
            cardId: own.ownCard,
            resolveStuckReview: { ruling: "fix", note: "do it" },
          })
          .pipe(withSubagentScope(own.ownThread)),
      );
      assert.strictEqual(delegated.code, "rejected");

      // The thread that closed the stuck round may not rule from the turn that closed it.
      const ownTurn = yield* Effect.flip(
        boardHandlers
          .board_move_card({
            cardId: own.ownCard,
            resolveStuckReview: { ruling: "dismiss", note: "my own call" },
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(ownTurn.code, "rejected");
      assert.include(ownTurn.message, "never settles its own dispute");
      assert.deepStrictEqual(reviewRulings, []);

      // Once a human messages it, the card's own finished adjudicator thread may rule.
      yield* TestClock.adjust("1 second");
      yield* (yield* ThreadGateway).send({
        commandId: CommandId.make("cmd-human-turn-resolve-stuck"),
        threadId: own.ownThread,
        text: "Please dismiss that finding.",
        attachments: [],
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const result = yield* boardHandlers
        .board_move_card({
          cardId: own.ownCard,
          resolveStuckReview: { ruling: "dismiss", note: "the owner says it is fine" },
        })
        .pipe(withScope(own.ownThread));
      assert.strictEqual("reviewRound" in result ? result.reviewRound : null, 2);
      assert.deepStrictEqual(reviewRulings, [
        {
          cardId: own.ownCard,
          ruling: "dismiss",
          note: "the owner says it is fine",
          decidedBy: "agent",
        },
      ]);

      // Each refusal is a sentence.
      reviewRulingOutcome = "not-stuck";
      const notStuck = yield* Effect.flip(
        boardHandlers
          .board_move_card({
            cardId: own.ownCard,
            resolveStuckReview: { ruling: "fix", note: "do it" },
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.include(notStuck.message, "not stuck");
      reviewRulingOutcome = "started";
    }),
  );

  it.effect("T3O-151: a thread running a live step cannot settle a stuck review", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("resolve-live");
      const other = yield* seedOwnCard("resolve-live-other");
      reviewRulings.length = 0;
      // A live unattended step on ANOTHER card refuses too: an agent never settles disputes
      // from inside its own run.
      yield* startStep({ ...other, suffix: "resolve-live-other", stepId: "triage@1" });
      const fromOtherStep = yield* Effect.flip(
        boardHandlers
          .board_move_card({
            cardId: own.ownCard,
            resolveStuckReview: { ruling: "fix", note: "do it" },
          })
          .pipe(withScope(other.ownThread)),
      );
      assert.strictEqual(fromOtherStep.code, "rejected");
      // And a live step on the card itself.
      yield* startStep({ ...own, suffix: "resolve-live", stepId: "review@2" });
      const fromOwnStep = yield* Effect.flip(
        boardHandlers
          .board_move_card({
            cardId: own.ownCard,
            resolveStuckReview: { ruling: "fix", note: "do it" },
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(fromOwnStep.code, "rejected");
      assert.deepStrictEqual(reviewRulings, []);
    }),
  );

  it.effect("T3O-55: triage and adjudication cannot complete blocked; a reviewer can", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("triage-blocked");
      yield* recordPhase(own, "review@1", {
        reviewedSha: "abc",
        findings: [{ id: "f1", severity: "critical", title: "x" }],
      });
      for (const stepId of ["triage@1", "adjudicate@1"]) {
        yield* startStep({ ...own, suffix: `blocked-${stepId}`, stepId });
        const failure = yield* Effect.flip(
          boardHandlers
            .board_complete_step({ stepId, outcome: "blocked", summary: "Needs a human" })
            .pipe(withScope(own.ownThread)),
        );
        assert.strictEqual(failure.code, "invalid-input");
        assert.include(failure.message, stepId === "triage@1" ? "reject it" : "`escalated`");
        const context = yield* boardHandlers
          .board_get_card_context()
          .pipe(withScope(own.ownThread));
        assert.strictEqual(context.currentStep?.stepId, stepId);
        assert.notInclude(
          context.steps.map((step) => step.stepId),
          stepId,
        );
        yield* settleStep({ ...own, suffix: `blocked-${stepId}`, stepId });
      }
      const reviewer = yield* seedOwnCard("review-blocked");
      yield* startStep({ ...reviewer, suffix: "review-blocked", stepId: "review@1" });
      const recorded = yield* boardHandlers
        .board_complete_step({ stepId: "review@1", outcome: "blocked", summary: "No access" })
        .pipe(withScope(reviewer.ownThread));
      assert.strictEqual(recorded.outcome, "blocked");
    }),
  );

  it.effect("T3O-51: a review caller reads no earlier review-loop steps", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("fresh-eyes");
      yield* recordPhase(own, "review@1", {
        reviewedSha: "abc",
        findings: [{ id: "f1", severity: "critical", title: "x" }],
      });
      yield* recordPhase(own, "triage@1", {
        fixedSha: "def",
        dispositions: [{ findingId: "f1", action: "fixed", note: "done" }],
      });
      yield* recordPhase(own, "adjudicate@1", {
        verdicts: [{ findingId: "f1", verdict: "fix-upheld", note: "ok" }],
        anotherRound: true,
      });
      // A triage attempt that never recorded a completion is still a
      // review-loop thread, named only by its link role.
      const engine = yield* boardStackEngine;
      const triageThread = ThreadId.make("thread-fresh-eyes-triage");
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-fresh-eyes-triage"),
        threadId: triageThread,
        projectId: own.ownProject,
        title: "Triage",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.link-thread",
        commandId: CommandId.make("cmd-link-fresh-eyes-triage"),
        cardId: own.ownCard,
        threadId: triageThread,
        role: "triage@1",
        createdAt: t0,
      });
      yield* startStep({ ...own, suffix: "review-2", stepId: "review@2" });
      const reviewer = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.deepStrictEqual(
        reviewer.steps.map((step) => step.stepId),
        [],
      );
      assert.notInclude(
        reviewer.card.threadLinks.map((link) => link.threadId),
        triageThread,
      );
      assert.notInclude(
        reviewer.threads.map((entry) => entry.threadId),
        triageThread,
      );
      assert.include(
        reviewer.card.threadLinks.map((link) => link.threadId),
        own.ownThread,
      );
      yield* boardHandlers
        .board_complete_step({
          stepId: "review@2",
          outcome: "succeeded",
          summary: "clean",
          payload: { reviewedSha: "def", findings: [] },
        })
        .pipe(withScope(own.ownThread));
      yield* settleStep({ ...own, suffix: "review-2", stepId: "review@2" });
      // Any other caller still reads the whole history.
      const after = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.include(
        after.card.threadLinks.map((link) => link.threadId),
        triageThread,
      );
      assert.includeMembers(
        after.steps.map((step) => step.stepId),
        ["triage@1", "adjudicate@1"],
      );
    }),
  );

  it.effect("refuses a review payload of the wrong shape rather than pinning it", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("review-shape");
      yield* startStep({ ...own, suffix: "review-shape", stepId: "review@1" });
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({
            stepId: "review@1",
            outcome: "succeeded",
            summary: "Reviewed it",
            payload: { notes: "looks fine" },
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 0);
    }),
  );

  it.effect("lets a phase that produced nothing report failed, payload or not", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("review-failed");
      yield* startStep({ ...own, suffix: "review-failed", stepId: "review@1" });
      // The healthy escape hatch the prompt protocol names: a reviewer that
      // cannot produce findings completes `failed` and the recovery ladder
      // takes it. The payload contract is about a claim of success.
      const result = yield* boardHandlers
        .board_complete_step({
          stepId: "review@1",
          outcome: "failed",
          summary: "Could not read the diff",
        })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(result.outcome, "failed");
    }),
  );

  it.effect("names the payload, not the summary, when the payload was folded in", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("leak");
      yield* startStep({ ...own, suffix: "leak", stepId: "review@1" });
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({
            stepId: "review@1",
            outcome: "succeeded",
            // The leaked shape: the summary runs on into the
            // serialised markup of the argument that never arrived.
            summary:
              'Completed the round-10 PR review.</summary>\n<parameter name="payload">{"reviewedSha":"abc123","findings":[]}',
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      // The message the agent could not act on was "the summary is N bytes".
      assert.include(failure.message, "payload");
      assert.notInclude(failure.message, "over the 2048-byte cap");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 0);
    }),
  );

  it.effect("each byte cap names the field that actually overflowed", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("caps");
      yield* startStep({ ...own, suffix: "caps" });
      const oversizedPayload = yield* Effect.flip(
        boardHandlers
          .board_complete_step({
            outcome: "succeeded",
            summary: "Built it",
            payload: { blob: "x".repeat(20_000) },
          })
          .pipe(withScope(own.ownThread)),
      );
      assert.include(oversizedPayload.message, "The payload serialises to");
      const oversizedSummary = yield* Effect.flip(
        boardHandlers
          .board_complete_step({ outcome: "succeeded", summary: "y".repeat(4_000) })
          .pipe(withScope(own.ownThread)),
      );
      assert.include(oversizedSummary.message, "The summary is");
      // With no payload beside it, an oversized summary is the leak's other
      // shape, so the message points at the field that may have swallowed one
      // instead of only telling the agent to write less.
      assert.include(oversizedSummary.message, "`payload`");
    }),
  );

  it.effect("repairs a succeeded review step whose stored payload cannot be read", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("repair");
      yield* startStep({ ...own, suffix: "repair", stepId: "review@1" });
      const engine = yield* boardStackEngine;
      // The unreadable record, written straight to the engine,
      // because the handler now refuses to create one.
      yield* engine.dispatch({
        type: "board.card.complete-step",
        commandId: CommandId.make("cmd-broken-review"),
        cardId: own.ownCard,
        stepId: "review@1",
        outcome: "succeeded",
        summary: "Reviewed it",
        payload: null,
        threadId: own.ownThread,
        createdAt: t0,
      });
      // …and settled, which is where the loop leaves it: no live step, so the
      // recovery-retry path that supersedes a FAILED completion cannot help.
      yield* settleStep({ ownCard: own.ownCard, suffix: "repair", stepId: "review@1" });

      const repaired = yield* boardHandlers
        .board_complete_step({
          stepId: "review@1",
          outcome: "succeeded",
          summary: "Re-recording round 1",
          payload: validReview,
        })
        .pipe(withScope(own.ownThread));
      // NOT `alreadyCompleted` — the call did something.
      assert.strictEqual(repaired.alreadyCompleted, false);
      assert.strictEqual(repaired.outcome, "succeeded");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 1);
      assert.strictEqual(context.steps[0]?.payload, JSON.stringify(validReview));
      assert.strictEqual(context.steps[0]?.summary, "Re-recording round 1");
    }),
  );

  it.effect("a repaired step freezes again once its payload is readable", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("refreeze");
      yield* startStep({ ...own, suffix: "refreeze", stepId: "review@1" });
      yield* boardHandlers
        .board_complete_step({
          stepId: "review@1",
          outcome: "succeeded",
          summary: "Reviewed",
          payload: validReview,
        })
        .pipe(withScope(own.ownThread));
      yield* settleStep({ ownCard: own.ownCard, suffix: "refreeze", stepId: "review@1" });
      // The regression the repair path must not cost: a VALIDLY completed step
      // is still immutable, so a second reviewer report cannot overwrite the
      // round the loop already counted.
      const retry = yield* boardHandlers
        .board_complete_step({
          stepId: "review@1",
          outcome: "succeeded",
          summary: "Second thoughts",
          payload: { reviewedSha: "def456", findings: [] },
        })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(retry.alreadyCompleted, true);
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps[0]?.payload, JSON.stringify(validReview));
      assert.strictEqual(context.steps[0]?.summary, "Reviewed");
    }),
  );

  it.effect("a confirming retry of a valid review step needs no payload of its own", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("confirm");
      yield* startStep({ ...own, suffix: "confirm", stepId: "review@1" });
      yield* boardHandlers
        .board_complete_step({
          stepId: "review@1",
          outcome: "succeeded",
          summary: "Reviewed",
          payload: validReview,
        })
        .pipe(withScope(own.ownThread));
      yield* settleStep({ ownCard: own.ownCard, suffix: "confirm", stepId: "review@1" });
      // A repeat call on a step already recorded validly records nothing, so demanding a
      // payload from it would break the tool's documented retry-safety.
      const retry = yield* boardHandlers
        .board_complete_step({ stepId: "review@1", outcome: "succeeded", summary: "Reviewed" })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(retry.alreadyCompleted, true);
      assert.strictEqual(retry.outcome, "succeeded");
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 1);
      assert.strictEqual(context.steps[0]?.payload, JSON.stringify(validReview));
      assert.strictEqual(context.steps[0]?.summary, "Reviewed");
    }),
  );

  it.effect("still rejects an explicit stepId that is not the caller's live step", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("explicit");
      yield* startStep({ ...own, suffix: "explicit" });
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({ stepId: "review@1", outcome: "succeeded", summary: "Nope" })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "rejected");
    }),
  );

  it.effect("a stale thread cannot supersede a re-entered stage's new run", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("reentry");
      yield* startStep({ ...own, suffix: "reentry" });
      // The first attempt fails, and the supervisor settles the run row.
      yield* boardHandlers
        .board_complete_step({ outcome: "failed", summary: "Could not finish" })
        .pipe(withScope(own.ownThread));
      const engine = yield* boardStackEngine;
      yield* engine.dispatch({
        type: "board.card.settle-step",
        commandId: CommandId.make("cmd-settle-reentry"),
        cardId: own.ownCard,
        stepId: "building",
        outcome: "failed",
        createdAt: t0,
      });

      // The card re-enters the stage under a NEW thread. Step ids repeat across
      // stage entries, so the stale thread's own recorded completion carries the
      // very id that is live again.
      const retryThread = ThreadId.make("thread-reentry-2");
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-reentry-2"),
        threadId: retryThread,
        projectId: ProjectId.make("project-reentry"),
        title: "Retry thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.link-thread",
        commandId: CommandId.make("cmd-link-reentry-2"),
        cardId: own.ownCard,
        threadId: retryThread,
        role: "building",
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.select-step",
        commandId: CommandId.make("cmd-select-reentry-2"),
        cardId: own.ownCard,
        stepId: "building",
        stepLabel: null,
        stageLabel: "Building",
        prompt: "",
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
        mode: "plan",
        runtimeMode: "auto",
        humanInLoop: false,
        maxAttempts: 3,
        timeoutMs: 60_000,
        baseTipAtRoundStart: null,
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.admit-step",
        commandId: CommandId.make("cmd-admit-reentry-2"),
        cardId: own.ownCard,
        stepId: "building",
        admitted: true,
        threadId: retryThread,
        createdAt: t0,
      });

      // The stale thread retries with NO stepId. Resolving to its own last
      // completion would hand it `building` — which the decider's supersede
      // rule would then write over the new thread's live run.
      const failure = yield* Effect.flip(
        boardHandlers
          .board_complete_step({ outcome: "succeeded", summary: "Actually I finished" })
          .pipe(withScope(own.ownThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "another thread");
      // The ledger still records the original failure, unsuperseded.
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(retryThread));
      assert.strictEqual(context.steps.length, 1);
      assert.strictEqual(context.steps[0]?.outcome, "failed");
    }),
  );

  it.effect("a recovery retry reports its NEW outcome, not the superseded one", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("supersede");
      yield* startStep({ ...own, suffix: "supersede" });
      yield* boardHandlers
        .board_complete_step({ outcome: "failed", summary: "First attempt failed" })
        .pipe(withScope(own.ownThread));

      // The recovery ladder nudges the SAME thread on the SAME live step; the
      // decider supersedes a non-succeeded completion here, so the reply must
      // not tell the agent its success was a no-op that stayed `failed`.
      const retry = yield* boardHandlers
        .board_complete_step({
          outcome: "succeeded",
          summary: "Finished after the nudge",
          payload: validBuild,
        })
        .pipe(withScope(own.ownThread));
      assert.strictEqual(retry.outcome, "succeeded");
      assert.strictEqual(retry.alreadyCompleted, false);
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(context.steps.length, 1);
      assert.strictEqual(context.steps[0]?.outcome, "succeeded");
    }),
  );

  it.effect("board_get_card_context reports the live step, and null once it settles", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("context");
      const idle = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(idle.currentStep, null);

      yield* startStep({ ...own, suffix: "context" });
      const running = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(running.currentStep?.stepId, "building");
      // Null label: Building has no steps, so there is no step to name.
      assert.strictEqual(running.currentStep?.stepLabel, null);
      assert.strictEqual(running.currentStep?.stageLabel, "Building");
      // `steps` stays history — the live step is NOT folded into it.
      assert.strictEqual(running.steps.length, 0);

      yield* boardHandlers
        .board_complete_step({ outcome: "succeeded", summary: "Built it", payload: validBuild })
        .pipe(withScope(own.ownThread));
      yield* settleStep({ ownCard: own.ownCard, suffix: "context" });
      const settled = yield* boardHandlers.board_get_card_context().pipe(withScope(own.ownThread));
      assert.strictEqual(settled.currentStep, null);
      assert.strictEqual(settled.steps.length, 1);
    }),
  );

  it.effect("proposes plans, then reads and rewrites a plan body (unlocked)", () =>
    Effect.gen(function* () {
      yield* seed();
      const proposed = yield* boardHandlers
        .board_propose_plans({
          plans: [
            { key: "base", title: "Base", summary: "s", dependsOn: [], body: "base body" },
            { key: "leaf", title: "Leaf", summary: "s", dependsOn: ["base"], body: "leaf body" },
          ],
          splitRationale: "Base and leaf ship on their own branches and review one at a time.",
        })
        .pipe(withScope(linkedThread));
      assert.deepStrictEqual(proposed.planIds, [
        boardPlanId(cardId, "base"),
        boardPlanId(cardId, "leaf"),
      ]);
      const got = yield* boardHandlers
        .board_get_plan({ planId: boardPlanId(cardId, "leaf") })
        .pipe(withScope(linkedThread));
      assert.strictEqual(got.body, "leaf body");
      assert.deepStrictEqual(got.plan.dependsOn, [boardPlanId(cardId, "base")]);
      yield* boardHandlers
        .board_write_plan({ planId: boardPlanId(cardId, "leaf"), body: "rewritten" })
        .pipe(withScope(linkedThread));
      const reread = yield* boardHandlers
        .board_get_plan({ planId: boardPlanId(cardId, "leaf") })
        .pipe(withScope(linkedThread));
      assert.strictEqual(reread.body, "rewritten");
    }),
  );

  it.effect("board_edit_plan patches a plan body in place and reports its length", () =>
    Effect.gen(function* () {
      yield* seed();
      const planId = boardPlanId(cardId, "edited");
      yield* boardHandlers
        .board_propose_plans({
          plans: [
            {
              key: "edited",
              title: "Edited",
              summary: "s",
              dependsOn: [],
              body: "# Plan\n\n## Rollout\nShip it.\n\n## Tests\nSome.\n",
            },
          ],
        })
        .pipe(withScope(linkedThread));
      const edited = yield* boardHandlers
        .board_edit_plan({
          planId,
          edits: [
            { old_text: "Ship it.", new_text: "Ship it behind a flag." },
            { section: "## Tests", new_text: "## Tests\nTable driven.\n" },
          ],
        })
        .pipe(withScope(linkedThread));
      const expected = "# Plan\n\n## Rollout\nShip it behind a flag.\n\n## Tests\nTable driven.\n";
      assert.deepStrictEqual(edited, { planId, length: expected.length });
      const reread = yield* boardHandlers.board_get_plan({ planId }).pipe(withScope(linkedThread));
      assert.strictEqual(reread.body, expected);

      const failure = yield* Effect.flip(
        boardHandlers
          .board_edit_plan({ planId, edits: [{ old_text: "Nope", new_text: "x" }] })
          .pipe(withScope(linkedThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.strictEqual(failure.message, "edits[0]: old_text not found");
    }),
  );

  it.effect("board_propose_plans carries the Planned flags and the recommendation (T3O-31)", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* boardHandlers
        .board_propose_plans({
          plans: [
            { key: "now", title: "Now", summary: "s", dependsOn: [], body: "plan" },
            {
              key: "later",
              title: "Later",
              summary: "s",
              dependsOn: [],
              body: "brief",
              planned: false,
            },
          ],
          splitRationale: "Now and later are separate deliveries, each worth its own review round.",
          recommendedAutoBuild: true,
          recommendedMergeTarget: "own",
        })
        .pipe(withScope(linkedThread));
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const board = (yield* snapshotQuery.getCommandReadModel()).board;
      const card = board?.cards.find((candidate) => candidate.id === cardId);
      // Explicit advice wins over the fallback (which would say off, inherit).
      assert.deepStrictEqual(card?.splitRecommendation, { autoBuild: true, mergeTarget: "own" });
      assert.strictEqual(
        board?.plans?.find((plan) => plan.planId === boardPlanId(cardId, "later"))?.planned,
        false,
      );
    }),
  );

  it.effect("board_propose_plans rejects a cycle from the handler, naming the edge", () =>
    Effect.gen(function* () {
      yield* seed();
      const failure = yield* Effect.flip(
        boardHandlers
          .board_propose_plans({
            plans: [
              { key: "a", title: "A", summary: "s", dependsOn: ["b"], body: "" },
              { key: "b", title: "B", summary: "s", dependsOn: ["a"], body: "" },
            ],
          })
          .pipe(withScope(linkedThread)),
      );
      assert.strictEqual(failure.code, "rejected");
      assert.include(failure.message, "cycle");
    }),
  );

  // The tool is where the split rule is enforced in practice, so
  // the rejection has to arrive HERE — at the moment the agent makes the call —
  // rather than only in the decider's unit tests.
  it.effect("board_propose_plans refuses a split with no rationale, and forwards a real one", () =>
    Effect.gen(function* () {
      yield* seed();
      const twoPlans = [
        { key: "a", title: "A", summary: "s", dependsOn: [], body: "" },
        { key: "b", title: "B", summary: "s", dependsOn: [], body: "" },
      ];
      const failure = yield* Effect.flip(
        boardHandlers.board_propose_plans({ plans: twoPlans }).pipe(withScope(linkedThread)),
      );
      assert.strictEqual(failure.code, "rejected");
      assert.include(failure.message, "2 child cards");
      assert.include(failure.message, "splitRationale");

      const why = "Each half wants its own branch, build and review, and they can run at once.";
      yield* boardHandlers
        .board_propose_plans({ plans: twoPlans, splitRationale: why })
        .pipe(withScope(linkedThread));
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(linkedThread));
      assert.strictEqual(context.card.splitRationale, why);
    }),
  );

  it.effect("creates a board-scoped card and lists it; rejects an unknown label name", () =>
    Effect.gen(function* () {
      yield* seed();
      const created = yield* boardHandlers
        .board_create_card({
          projectId,
          title: "Agent-made card",
          brief: "Do the thing",
          stage: BoardStageId.make("sprint"),
          labels: ["feature"],
        })
        .pipe(withScope(orphanThread));
      // The key carries the project's acronym, not the compiled-in default:
      // "Project A" -> PA, the same prefix the client would assign, so agent-
      // and human-created cards share one key namespace.
      assert.strictEqual(created.key, "PA-2");
      const listed = yield* boardHandlers
        .board_list_cards({ stage: BoardStageId.make("sprint") })
        .pipe(withScope(orphanThread));
      assert.deepStrictEqual(
        listed.cards.map((card) => card.cardId),
        [created.cardId],
      );
      const failure = yield* Effect.flip(
        boardHandlers
          .board_create_card({ projectId, title: "Bad", labels: ["nonexistent-label"] })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(failure.code, "unknown-label");
      assert.include(failure.message, "feature");
    }),
  );

  it.effect("board_create_card rejects an unknown dependency before creating anything", () =>
    Effect.gen(function* () {
      yield* seed();
      const before = yield* boardHandlers.board_list_cards({}).pipe(withScope(orphanThread));
      const failure = yield* Effect.flip(
        boardHandlers
          .board_create_card({
            projectId,
            title: "Depends on a ghost",
            dependsOn: [BoardCardId.make("card-ghost")],
          })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      // No half-built card was left behind by the rejected create.
      const after = yield* boardHandlers.board_list_cards({}).pipe(withScope(orphanThread));
      assert.strictEqual(after.cards.length, before.cards.length);
    }),
  );

  it.effect("board_create_card can create directly into any stage, Building included (D10)", () =>
    Effect.gen(function* () {
      yield* seed();
      // BOARD_CREATABLE_STAGES is deleted: a card may be created into any
      // stage, so a create straight into Building succeeds. The auto-execute
      // warning is a create-dialog concern, not a handler-level refusal.
      const created = yield* boardHandlers
        .board_create_card({
          projectId,
          title: "Straight to build",
          stage: BoardStageId.make("building"),
        })
        .pipe(withScope(orphanThread));
      assert.isDefined(created.cardId);
      const listed = yield* boardHandlers.board_list_cards({}).pipe(withScope(orphanThread));
      const card = listed.cards.find((candidate) => candidate.cardId === created.cardId);
      assert.strictEqual(card?.stage, "building");
    }),
  );

  it.effect("board_create_card with no stage joins a started group in Planning (T3O-53)", () =>
    Effect.gen(function* () {
      yield* seed();
      const groupWith = (title: string, start: boolean) =>
        Effect.gen(function* () {
          const group = yield* boardHandlers
            .board_create_card({ projectId, title, stage: BoardStageId.make("ready") })
            .pipe(withScope(orphanThread));
          yield* boardHandlers
            .board_create_card({
              projectId,
              title: `Inside ${title}`,
              stage: BoardStageId.make("ready"),
              parentCardId: group.key,
            })
            .pipe(withScope(orphanThread));
          if (start) {
            yield* boardHandlers
              .board_move_card({ cardId: group.cardId, toStage: BoardStageId.make("building") })
              .pipe(withScope(orphanThread));
          }
          return group;
        });
      const started = yield* groupWith("Started", true);
      const idle = yield* groupWith("Idle", false);
      const stageOf = (parentCardId: string) =>
        boardHandlers.board_create_card({ projectId, title: "Follow-up", parentCardId }).pipe(
          withScope(orphanThread),
          Effect.flatMap((created) =>
            boardHandlers.board_list_cards({}).pipe(
              withScope(orphanThread),
              Effect.map(
                (listed) => listed.cards.find((card) => card.cardId === created.cardId)?.stage,
              ),
            ),
          ),
        );
      assert.strictEqual(yield* stageOf(started.key), "planning");
      assert.strictEqual(yield* stageOf(idle.key), "backlog");
    }),
  );

  it.effect("board_create_card lands the new card at the bottom of the stage's column", () =>
    Effect.gen(function* () {
      yield* seed();
      // A resident in the same stage but ANOTHER project. The board's
      // default scope merges the two into one column, and this tool's own read
      // model is filtered to one project — so the placement has to come from
      // the decider, which sees both.
      const other = yield* seedOwnCard("bottom-of-column");
      const resident = yield* boardHandlers
        .board_create_card({
          projectId: other.ownProject,
          title: "Resident",
          stage: BoardStageId.make("sprint"),
        })
        .pipe(withScope(orphanThread));
      const created = yield* boardHandlers
        .board_create_card({ projectId, title: "Newest", stage: BoardStageId.make("sprint") })
        .pipe(withScope(orphanThread));
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const model = yield* snapshotQuery.getCommandReadModel();
      const cards = model.board?.cards ?? [];
      const newCard = cards.find((candidate) => candidate.id === created.cardId);
      const residentCard = cards.find((candidate) => candidate.id === resident.cardId);
      assert.isDefined(newCard);
      assert.isDefined(residentCard);
      assert.isTrue(newCard!.orderKey > residentCard!.orderKey);
    }),
  );

  it.effect("board_move_card lands the moved card at the bottom of the target column", () =>
    Effect.gen(function* () {
      yield* seed();
      // A resident card in the target column, so "bottom" is observable.
      const resident = yield* boardHandlers
        .board_create_card({ projectId, title: "Resident", stage: BoardStageId.make("sprint") })
        .pipe(withScope(orphanThread));
      const moved = yield* boardHandlers
        .board_move_card({ cardId, toStage: BoardStageId.make("sprint") })
        .pipe(withScope(orphanThread));
      assert.strictEqual(moved.stage, "sprint");
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const model = yield* snapshotQuery.getCommandReadModel();
      const cards = model.board?.cards ?? [];
      const movedCard = cards.find((candidate) => candidate.id === cardId);
      const residentCard = cards.find((candidate) => candidate.id === resident.cardId);
      assert.strictEqual(movedCard?.stage, "sprint");
      // Bottom of the target column: the computed key sorts after the resident's.
      assert.isDefined(movedCard);
      assert.isDefined(residentCard);
      assert.isTrue(movedCard!.orderKey > residentCard!.orderKey);
    }),
  );

  it.effect("board_move_card lands below a resident of ANOTHER project in the same column", () =>
    Effect.gen(function* () {
      yield* seed();
      // The merged column, not this project's slice of it. The only
      // resident of the target column belongs to another project, so a
      // per-project scope sees an EMPTY column and hands back the column
      // minimum — landing the moved card level with, not below, the resident.
      const other = yield* seedOwnCard("move-merged-column");
      const resident = yield* boardHandlers
        .board_create_card({
          projectId: other.ownProject,
          title: "Resident of another project",
          stage: BoardStageId.make("planning"),
        })
        .pipe(withScope(orphanThread));
      const mover = yield* boardHandlers
        .board_create_card({ projectId, title: "Mover", stage: BoardStageId.make("sprint") })
        .pipe(withScope(orphanThread));
      yield* boardHandlers
        .board_move_card({ cardId: mover.cardId, toStage: BoardStageId.make("planning") })
        .pipe(withScope(orphanThread));
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const model = yield* snapshotQuery.getCommandReadModel();
      const cards = model.board?.cards ?? [];
      const movedCard = cards.find((candidate) => candidate.id === mover.cardId);
      const residentCard = cards.find((candidate) => candidate.id === resident.cardId);
      assert.isDefined(movedCard);
      assert.isDefined(residentCard);
      assert.isTrue(movedCard!.orderKey > residentCard!.orderKey);
    }),
  );

  it.effect("board_move_card lands a card moved into Done at the TOP of that column", () =>
    Effect.gen(function* () {
      yield* seed();
      // Done is the one column read newest-first, so the agent tool
      // sends no key at all and the decider places the arrival.
      const resident = yield* boardHandlers
        .board_create_card({
          projectId,
          title: "Finished earlier",
          stage: BoardStageId.make("done"),
        })
        .pipe(withScope(orphanThread));
      const finishing = yield* boardHandlers
        .board_create_card({ projectId, title: "Finishing now", stage: BoardStageId.make("merge") })
        .pipe(withScope(orphanThread));
      const moved = yield* boardHandlers
        .board_move_card({ cardId: finishing.cardId, toStage: BoardStageId.make("done") })
        .pipe(withScope(orphanThread));
      assert.strictEqual(moved.stage, "done");
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const model = yield* snapshotQuery.getCommandReadModel();
      const cards = model.board?.cards ?? [];
      const movedCard = cards.find((candidate) => candidate.id === finishing.cardId);
      const residentCard = cards.find((candidate) => candidate.id === resident.cardId);
      assert.isDefined(movedCard);
      assert.isDefined(residentCard);
      assert.isTrue(movedCard!.orderKey < residentCard!.orderKey);
    }),
  );

  it.effect("board_move_card on a missing card is rejected actionably, not given a key", () =>
    Effect.gen(function* () {
      yield* seed();
      const failure = yield* Effect.flip(
        boardHandlers
          .board_move_card({
            cardId: BoardCardId.make("card-ghost"),
            toStage: BoardStageId.make("sprint"),
          })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(failure.code, "rejected");
      assert.include(failure.message, "card-ghost");
    }),
  );

  // ── Grouping ────────────────────────────────────────────────

  const readCards = Effect.gen(function* () {
    const snapshotQuery = yield* boardStackSnapshotQuery;
    const model = yield* snapshotQuery.getCommandReadModel();
    return model.board?.cards ?? [];
  });

  it.effect("regroups without approval, a move into an own-branch group included (T3O-114)", () =>
    Effect.gen(function* () {
      yield* seed();
      const backlogCard = (title: string) =>
        boardHandlers
          .board_create_card({ projectId, title, stage: BoardStageId.make("backlog") })
          .pipe(withScope(orphanThread));
      const a = yield* backlogCard("A");
      const c = yield* backlogCard("C");
      // Creating under a leaf turns it into a group, with no approval.
      const under = yield* boardHandlers
        .board_create_card({ projectId, title: "Under A", parentCardId: a.key })
        .pipe(withScope(orphanThread));
      // Its own branch with Auto-merge kept off turns nothing on.
      yield* boardHandlers
        .board_set_group_settings({ cardId: a.key, target: "own", autoMerge: false })
        .pipe(withScope(orphanThread));
      yield* boardHandlers
        .board_move_card({ cardId: c.cardId, parentCardId: a.key })
        .pipe(withScope(orphanThread));
      const cards = yield* readCards;
      assert.strictEqual(cards.find((card) => card.id === under.cardId)?.parentCardId, a.cardId);
      assert.strictEqual(cards.find((card) => card.id === c.cardId)?.parentCardId, a.cardId);
      assert.strictEqual(cards.find((card) => card.id === a.cardId)?.group?.target, "own");
    }),
  );

  it.effect("an unattended run regroups (T3O-114)", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("unattended-regroup");
      yield* startStep({ ...own, suffix: "unattended-regroup" });
      const a = yield* boardHandlers
        .board_create_card({ projectId, title: "A", stage: BoardStageId.make("backlog") })
        .pipe(withScope(orphanThread));
      const b = yield* boardHandlers
        .board_create_card({ projectId, title: "B", stage: BoardStageId.make("backlog") })
        .pipe(withScope(orphanThread));
      const grouped = yield* boardHandlers
        .board_group_cards({ cardIds: [a.key, b.key], title: "Epic" })
        .pipe(withScope(own.ownThread));
      const cards = yield* readCards;
      assert.strictEqual(
        cards.find((card) => card.id === a.cardId)?.parentCardId,
        grouped.groupCardId,
      );
    }),
  );

  it.effect("board_set_group_settings needs a human only to turn a group flag on (T3O-114)", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("unattended-group-settings");
      yield* startStep({ ...own, suffix: "unattended-group-settings" });
      const group = yield* boardHandlers
        .board_create_card({ projectId, title: "G", stage: BoardStageId.make("backlog") })
        .pipe(withScope(orphanThread));
      yield* boardHandlers
        .board_create_card({ projectId, title: "Inside G", parentCardId: group.key })
        .pipe(withScope(orphanThread));
      const groupOf = Effect.map(
        readCards,
        (cards) => cards.find((card) => card.id === group.cardId)?.group,
      );
      const settings = (
        change: Omit<Parameters<typeof boardHandlers.board_set_group_settings>[0], "cardId">,
        scope = withScope(orphanThread),
      ) => boardHandlers.board_set_group_settings({ cardId: group.key, ...change }).pipe(scope);

      // Switching to its own branch turns Auto-merge on, so it needs approved.
      const toOwn = yield* Effect.flip(settings({ target: "own" }));
      assert.strictEqual(toOwn.code, "invalid-input");
      assert.include(toOwn.message, "Auto-merge");
      assert.include(toOwn.message, "approved: true");
      assert.strictEqual((yield* groupOf)?.target, "inherit");
      // Not when Auto-merge is kept off.
      yield* settings({ target: "own", autoMerge: false });
      assert.strictEqual((yield* groupOf)?.target, "own");
      // Switching back to inherit turns nothing on.
      yield* settings({ target: "inherit" });
      assert.strictEqual((yield* groupOf)?.target, "inherit");

      // Turning Auto-build on: refused without approved, and from an unattended run with it.
      const unapproved = yield* Effect.flip(settings({ autoBuild: true }));
      assert.include(unapproved.message, "Auto-build");
      const unattended = yield* Effect.flip(
        settings({ autoBuild: true, approved: true }, withScope(own.ownThread)),
      );
      assert.include(unattended.message, "unattended");
      const delegated = yield* Effect.flip(
        settings(
          { autoBuild: true, approved: true },
          withSubagentScope(ThreadId.make("thread-child")),
        ),
      );
      assert.include(delegated.message, "delegated task");
      assert.isFalse((yield* groupOf)?.autoBuild ?? true);

      // With a human's approval it lands, and turning it off again needs nothing.
      yield* settings({ autoBuild: true, approved: true });
      assert.isTrue((yield* groupOf)?.autoBuild ?? false);
      yield* settings({ autoBuild: false }, withScope(own.ownThread));
      assert.isFalse((yield* groupOf)?.autoBuild ?? true);
    }),
  );

  it.effect("refuses destructive flows and auto-plan from an unattended run", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("unattended-destroy");
      yield* startStep({ ...own, suffix: "unattended-destroy" });
      const group = yield* boardHandlers
        .board_create_card({ projectId, title: "G", stage: BoardStageId.make("backlog") })
        .pipe(withScope(orphanThread));
      yield* boardHandlers
        .board_create_card({
          projectId,
          title: "Inside G",
          stage: BoardStageId.make("backlog"),
          parentCardId: group.key,
        })
        .pipe(withScope(orphanThread));
      const leaf = yield* boardHandlers
        .board_create_card({ projectId, title: "Leaf", stage: BoardStageId.make("backlog") })
        .pipe(withScope(orphanThread));
      const refusals = [
        yield* Effect.flip(
          boardHandlers
            .board_archive_card({
              cardId: group.cardId,
              confirmCardKey: group.key,
              approved: true,
            })
            .pipe(withScope(own.ownThread)),
        ),
        yield* Effect.flip(
          boardHandlers
            .board_cancel_card_work({
              cardId: leaf.cardId,
              confirmCardKey: leaf.key,
              approved: true,
            })
            .pipe(withScope(own.ownThread)),
        ),
        yield* Effect.flip(
          boardHandlers
            .board_set_automation({ cardId: leaf.cardId, autoPlan: true, approved: true })
            .pipe(withScope(own.ownThread)),
        ),
      ];
      for (const failure of refusals) {
        assert.strictEqual(failure.code, "invalid-input");
        assert.include(failure.message, "unattended");
      }
      const cards = yield* readCards;
      assert.isNull(cards.find((card) => card.id === group.cardId)?.archivedAt ?? null);
    }),
  );

  it.effect("refuses the operator's triage from an unattended or delegated run (T3O-157)", () =>
    Effect.gen(function* () {
      yield* seed();
      const own = yield* seedOwnCard("unattended-triage");
      yield* startStep({ ...own, suffix: "unattended-triage" });
      const leaf = yield* boardHandlers
        .board_create_card({ projectId, title: "Other", stage: BoardStageId.make("backlog") })
        .pipe(withScope(orphanThread));
      for (const scope of [withScope(own.ownThread), withSubagentScope(orphanThread)]) {
        const failures = [
          yield* Effect.flip(
            boardHandlers
              .board_update_card({ cardId: leaf.cardId, park: { list: "later" } })
              .pipe(scope),
          ),
          yield* Effect.flip(
            boardHandlers.board_set_focus({ card: leaf.key, focus: true }).pipe(scope),
          ),
          yield* Effect.flip(
            boardHandlers
              .board_inbox_act({
                itemKey: `card:${leaf.cardId}:failed:backlog`,
                action: "snooze",
                until: "2099-01-01T09:00:00.000Z",
              })
              .pipe(scope),
          ),
        ];
        for (const failure of failures) {
          assert.strictEqual(failure.code, "invalid-input");
          assert.include(failure.message, "the operator's call");
        }
      }
      // A step agent that completed its step keeps its turn, and is still refused: while its
      // finished row stands, and once the card's next step has replaced it.
      yield* boardHandlers
        .board_complete_step({ outcome: "failed", summary: "Could not build" })
        .pipe(withScope(own.ownThread));
      const parkLeaf = boardHandlers
        .board_update_card({ cardId: leaf.cardId, park: { list: "later" } })
        .pipe(withScope(own.ownThread));
      assert.include((yield* Effect.flip(parkLeaf)).message, "the operator's call");
      const engine = yield* boardStackEngine;
      yield* engine.dispatch({
        type: "board.card.settle-step",
        commandId: CommandId.make("cmd-settle-unattended-triage"),
        cardId: own.ownCard,
        stepId: "building",
        outcome: "failed",
        createdAt: t0,
      });
      assert.include((yield* Effect.flip(parkLeaf)).message, "the operator's call");
      yield* engine.dispatch({
        type: "board.card.select-step",
        commandId: CommandId.make("cmd-select-unattended-triage-next"),
        cardId: own.ownCard,
        stepId: "review",
        stepLabel: null,
        stageLabel: "Building",
        prompt: "",
        providerInstanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
        mode: "plan",
        runtimeMode: "auto",
        humanInLoop: false,
        maxAttempts: 3,
        timeoutMs: 60_000,
        baseTipAtRoundStart: null,
        createdAt: t0,
      });
      assert.include((yield* Effect.flip(parkLeaf)).message, "the operator's call");
      runPresence.set(own.ownThread, "unknown");
      assert.include((yield* Effect.flip(parkLeaf)).message, "the operator's call");
      const cards = yield* readCards;
      const card = cards.find((candidate) => candidate.id === leaf.cardId);
      assert.isUndefined(card?.suspension);
      assert.isUndefined(card?.focusedAt);
      // A person later driving that finished step's thread is the operator.
      runPresence.set(own.ownThread, "yes");
      yield* parkLeaf;
      runPresence.delete(own.ownThread);
      const parked = (yield* readCards).find((candidate) => candidate.id === leaf.cardId);
      assert.isDefined(parked?.suspension);
    }),
  );

  it.effect("regroups: create inside, indent, outdent, group into new, settings", () =>
    Effect.gen(function* () {
      yield* seed();
      const a = yield* boardHandlers
        .board_create_card({ projectId, title: "A", stage: BoardStageId.make("backlog") })
        .pipe(withScope(orphanThread));
      const inside = yield* boardHandlers
        .board_create_card({
          projectId,
          title: "Inside A",
          stage: BoardStageId.make("backlog"),
          parentCardId: a.key,
        })
        .pipe(withScope(orphanThread));
      let cards = yield* readCards;
      assert.strictEqual(cards.find((card) => card.id === inside.cardId)?.parentCardId, a.cardId);
      assert.isNotNull(cards.find((card) => card.id === a.cardId)?.group ?? null);
      // A is a group now, so creating another card inside it is no regroup.
      const second = yield* boardHandlers
        .board_create_card({
          projectId,
          title: "Also inside A",
          stage: BoardStageId.make("backlog"),
          parentCardId: a.key,
        })
        .pipe(withScope(orphanThread));
      cards = yield* readCards;
      assert.strictEqual(cards.find((card) => card.id === second.cardId)?.parentCardId, a.cardId);

      const b = yield* boardHandlers
        .board_create_card({ projectId, title: "B", stage: BoardStageId.make("backlog") })
        .pipe(withScope(orphanThread));
      // B sits below A in the column, so indenting it lands it inside A.
      const indented = yield* boardHandlers
        .board_indent_cards({ cardIds: [b.key] })
        .pipe(withScope(orphanThread));
      assert.strictEqual(indented.parentKey, a.key);

      const outdented = yield* boardHandlers
        .board_outdent_cards({ cardIds: [b.key] })
        .pipe(withScope(orphanThread));
      assert.isNull(outdented.parentKey);
      cards = yield* readCards;
      assert.isNull(cards.find((card) => card.id === b.cardId)?.parentCardId ?? null);

      const grouped = yield* boardHandlers
        .board_group_cards({ cardIds: [b.key], title: "Phase 2" })
        .pipe(withScope(orphanThread));
      cards = yield* readCards;
      assert.strictEqual(
        cards.find((card) => card.id === b.cardId)?.parentCardId,
        grouped.groupCardId,
      );
      assert.isTrue(cards.find((card) => card.id === grouped.groupCardId)?.group?.heading ?? false);

      yield* boardHandlers
        .board_set_group_settings({ cardId: grouped.groupKey, autoBuild: true, approved: true })
        .pipe(withScope(orphanThread));
      cards = yield* readCards;
      assert.isTrue(
        cards.find((card) => card.id === grouped.groupCardId)?.group?.autoBuild ?? false,
      );

      // board_move_card's parent argument moves it back to the top level.
      yield* boardHandlers
        .board_move_card({ cardId: b.cardId, parentCardId: null })
        .pipe(withScope(orphanThread));
      cards = yield* readCards;
      assert.isNull(cards.find((card) => card.id === b.cardId)?.parentCardId ?? null);
    }),
  );

  it.effect(
    "destructive group flows need approval and the key: share a parent, cancel work, archive a group (T3O-28)",
    () =>
      Effect.gen(function* () {
        yield* seed();
        const create = (title: string, stage: string) =>
          boardHandlers
            .board_create_card({ projectId, title, stage: BoardStageId.make(stage) })
            .pipe(withScope(orphanThread));

        // Share a parent: a started card and another go side by side.
        const started = yield* create("Started", "building");
        const other = yield* create("Other", "backlog");
        const shared = yield* boardHandlers
          .board_share_parent({
            cardId: started.key,
            cardIds: [other.key],
            title: "Shared",
          })
          .pipe(withScope(orphanThread));
        let cards = yield* readCards;
        for (const id of [started.cardId, other.cardId]) {
          assert.strictEqual(
            cards.find((card) => card.id === id)?.parentCardId,
            shared.groupCardId,
          );
        }

        // Cancel work: refused without approval, and with the wrong key.
        const leaf = yield* create("Leaf", "building");
        const extra = yield* create("Extra", "backlog");
        const unapproved = yield* Effect.flip(
          boardHandlers
            .board_cancel_card_work({ cardId: leaf.key, confirmCardKey: leaf.key })
            .pipe(withScope(orphanThread)),
        );
        assert.include(unapproved.message, "approved: true");
        const wrongKey = yield* Effect.flip(
          boardHandlers
            .board_cancel_card_work({ cardId: leaf.key, confirmCardKey: other.key, approved: true })
            .pipe(withScope(orphanThread)),
        );
        assert.include(wrongKey.message, "does not match");
        const cancelled = yield* boardHandlers
          .board_cancel_card_work({
            cardId: leaf.key,
            confirmCardKey: leaf.key,
            cardIds: [extra.key],
            approved: true,
          })
          .pipe(withScope(orphanThread));
        assert.deepStrictEqual(cancelled.cardIds, [extra.cardId]);
        cards = yield* readCards;
        const parent = cards.find((card) => card.id === leaf.cardId);
        assert.strictEqual(parent?.stage, "sprint");
        assert.isNotNull(parent?.group ?? null);
        assert.strictEqual(
          cards.find((card) => card.id === extra.cardId)?.parentCardId,
          leaf.cardId,
        );

        // Archive a group: the key needs approval, then the subtree goes.
        const unapprovedArchive = yield* Effect.flip(
          boardHandlers
            .board_archive_card({ cardId: shared.groupCardId, confirmCardKey: shared.groupKey })
            .pipe(withScope(orphanThread)),
        );
        assert.include(unapprovedArchive.message, "approved: true");
        yield* boardHandlers
          .board_archive_card({
            cardId: shared.groupCardId,
            confirmCardKey: shared.groupKey,
            approved: true,
          })
          .pipe(withScope(orphanThread));
        cards = yield* readCards;
        for (const id of [shared.groupCardId, started.cardId, other.cardId]) {
          assert.isNotNull(cards.find((card) => card.id === id)?.archivedAt ?? null);
        }
      }),
  );

  it.effect(
    "board_new_phase moves a group's deferred cards into a sibling heading's Backlog (T3O-29)",
    () =>
      Effect.gen(function* () {
        yield* seed();
        const group = yield* boardHandlers
          .board_create_card({ projectId, title: "Event log", stage: BoardStageId.make("sprint") })
          .pipe(withScope(orphanThread));
        const createChild = (title: string, stage: string) =>
          boardHandlers
            .board_create_card({
              projectId,
              title,
              stage: BoardStageId.make(stage),
              parentCardId: group.cardId,
            })
            .pipe(withScope(orphanThread));
        const later = yield* createChild("Later", "deferred");
        const active = yield* createChild("Now", "backlog");

        const notDeferred = yield* Effect.flip(
          boardHandlers
            .board_new_phase({
              groupCardId: group.key,
              cardIds: [active.key],
              title: "Phase 2",
            })
            .pipe(withScope(orphanThread)),
        );
        assert.include(notDeferred.message, "only deferred cards move");

        const phase = yield* boardHandlers
          .board_new_phase({
            groupCardId: group.key,
            cardIds: [later.key],
            title: "Event log: Phase 2",
          })
          .pipe(withScope(orphanThread));
        const cards = yield* readCards;
        const heading = cards.find((card) => card.id === phase.groupCardId);
        assert.strictEqual(heading?.title, "Event log: Phase 2");
        assert.isNull(heading?.parentCardId ?? null);
        assert.isTrue(heading?.group?.heading ?? false);
        const moved = cards.find((card) => card.id === later.cardId);
        assert.strictEqual(moved?.parentCardId, phase.groupCardId);
        assert.strictEqual(moved?.stage, "backlog");
        assert.strictEqual(
          cards.find((card) => card.id === active.cardId)?.parentCardId,
          group.cardId,
        );
      }),
  );

  it.effect("board_update_card resolves label names on update and rejects unknown ones", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* boardHandlers
        .board_update_card({ cardId, title: "Renamed", brief: "New brief", labels: ["feature"] })
        .pipe(withScope(orphanThread));
      const context = yield* boardHandlers.board_get_card_context().pipe(withScope(linkedThread));
      assert.strictEqual(context.card.title, "Renamed");
      assert.strictEqual(context.brief, "New brief");
      assert.strictEqual(context.card.labels.length, 1);
      const failure = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId, labels: ["nonexistent-label"] })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(failure.code, "unknown-label");
    }),
  );

  it.effect("board_list_projects returns the seeded project's id, title and workspace root", () =>
    Effect.gen(function* () {
      yield* seed();
      const { projects } = yield* boardHandlers.board_list_projects().pipe(withScope(orphanThread));
      const project = projects.find((candidate) => candidate.projectId === projectId);
      assert.isDefined(project);
      assert.strictEqual(project?.title, "Project A");
      assert.strictEqual(project?.workspaceRoot, "/tmp/project-a");
    }),
  );

  it.effect("board_create_card with no projectId lands in the calling thread's project", () =>
    Effect.gen(function* () {
      yield* seed();
      // linkedThread belongs to project-a; omitting projectId must resolve to
      // it from the thread, not require the agent to know the id.
      const created = yield* boardHandlers
        .board_create_card({ title: "Thread-default card", stage: BoardStageId.make("sprint") })
        .pipe(withScope(linkedThread));
      const listed = yield* boardHandlers.board_list_cards({}).pipe(withScope(linkedThread));
      const card = listed.cards.find((candidate) => candidate.cardId === created.cardId);
      assert.strictEqual(card?.projectId, projectId);
    }),
  );

  it.effect("board_create_card resolves a project by title and by workspace folder name", () =>
    Effect.gen(function* () {
      yield* seed();
      // A value copied from the app — the title, or a path whose last segment
      // is the workspace folder — resolves to the id (orphanThread has no
      // project of its own, so only the passed value can resolve it).
      const byTitle = yield* boardHandlers
        .board_create_card({ projectId: ProjectId.make("Project A"), title: "By title" })
        .pipe(withScope(orphanThread));
      // Mixed case on the folder segment still resolves (case-insensitive, like
      // the title match, and correct on case-insensitive filesystems).
      const byPath = yield* boardHandlers
        .board_create_card({
          projectId: ProjectId.make("/somewhere/else/Project-A"),
          title: "By path",
        })
        .pipe(withScope(orphanThread));
      const listed = yield* boardHandlers.board_list_cards({}).pipe(withScope(orphanThread));
      const titleCard = listed.cards.find((candidate) => candidate.cardId === byTitle.cardId);
      const pathCard = listed.cards.find((candidate) => candidate.cardId === byPath.cardId);
      assert.strictEqual(titleCard?.projectId, projectId);
      assert.strictEqual(pathCard?.projectId, projectId);
    }),
  );

  it.effect("board_create_card rejects an unresolvable project with the live project list", () =>
    Effect.gen(function* () {
      yield* seed();
      const failure = yield* Effect.flip(
        boardHandlers
          .board_create_card({ projectId: ProjectId.make("does-not-exist"), title: "Nope" })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      // Handed the id AND title so the agent can retry with the real id.
      assert.include(failure.message, projectId);
      assert.include(failure.message, "Project A");
    }),
  );

  it.effect("board_create_card rejects an ambiguous project match by title and by folder", () =>
    Effect.gen(function* () {
      yield* seed();
      const engine = yield* boardStackEngine;
      const dupProject = (id: string, title: string, workspaceRoot: string, commandId: string) =>
        engine.dispatch({
          type: "project.create" as const,
          commandId: CommandId.make(commandId),
          projectId: ProjectId.make(id),
          title,
          workspaceRoot,
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          createdAt: t0,
        });
      // A second project with the SAME title as the seed's "Project A", and two
      // more that SHARE a workspace folder name (`shared-ws`) that is not itself
      // any project's id — so only the workspace-folder branch can match them.
      yield* dupProject(
        "project-dup-title",
        "Project A",
        "/var/dup-title",
        "cmd-project-dup-title",
      );
      yield* dupProject("project-ws-1", "Yak", "/a/shared-ws", "cmd-project-ws-1");
      yield* dupProject("project-ws-2", "Zebra", "/b/shared-ws", "cmd-project-ws-2");
      // Two projects titled "Project A" → the title is no longer a unique key.
      const byTitle = yield* Effect.flip(
        boardHandlers
          .board_create_card({ projectId: ProjectId.make("Project A"), title: "Ambiguous" })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(byTitle.code, "invalid-input");
      assert.include(byTitle.message, "more than one project by title");
      // `shared-ws` is no id and no title, but is the folder name of two
      // projects (/a/shared-ws and /b/shared-ws).
      const byPath = yield* Effect.flip(
        boardHandlers
          .board_create_card({ projectId: ProjectId.make("/tmp/shared-ws"), title: "Ambiguous" })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(byPath.code, "invalid-input");
      assert.include(byPath.message, "more than one project by workspace folder");
    }),
  );

  it.effect("board_create_card with no projectId from an unlinked thread lists the projects", () =>
    Effect.gen(function* () {
      yield* seed();
      const failure = yield* Effect.flip(
        boardHandlers.board_create_card({ title: "Homeless" }).pipe(withScope(orphanThread)),
      );
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, projectId);
    }),
  );

  // The card lifecycle verbs take an explicit card id, so each case works on a card of its own
  // (`seedOwnCard`), never the shared `card-1` that earlier tests assert on.

  it.effect("board_inbox_act snoozes a card's item and brings it back (T3O-158)", () =>
    Effect.gen(function* () {
      const { ownCard } = yield* seedOwnCard("inbox-act");
      // An item the inbox does not list is refused: it would hide the card's next request.
      const absent = yield* Effect.flip(
        boardHandlers
          .board_inbox_act({
            // By id: every seeded card in this shared database is CARD-1 in its own project.
            itemKey: `card:${ownCard}:plan:backlog`,
            action: "snooze",
            until: "2099-01-01T09:00:00.000Z",
          })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(absent.code, "rejected");
      assert.include(absent.message, "is not in the inbox now");
      // At the merge stage with no pull request, the card raises a Failed item.
      yield* (yield* boardStackEngine).dispatch({
        type: "board.card.pipeline-move",
        commandId: CommandId.make("cmd-inbox-act-merge"),
        cardId: ownCard,
        toStage: BoardStageId.make("merge"),
        override: true,
        createdAt: t0,
      });
      const snoozed = yield* boardHandlers
        .board_inbox_act({
          itemKey: `card:${ownCard}:failed:merge`,
          action: "snooze",
          until: "2099-01-01T09:00:00.000Z",
        })
        .pipe(withScope(orphanThread));
      assert.strictEqual(snoozed.itemKey, `card:${ownCard}:failed:merge`);
      assert.strictEqual(snoozed.key, "CARD-1");
      const inboxOf = Effect.map((yield* BoardEngine).getReadModel, (model) => model.board?.inbox);
      assert.deepStrictEqual(
        (yield* inboxOf)?.snoozes.map((entry) => [entry.itemKey, entry.count]),
        [[snoozed.itemKey, 1]],
      );

      yield* boardHandlers
        .board_inbox_act({ itemKey: snoozed.itemKey, action: "unsnooze" })
        .pipe(withScope(orphanThread));
      assert.isUndefined(yield* inboxOf);

      const malformed = yield* Effect.flip(
        boardHandlers
          .board_inbox_act({ itemKey: "CARD-1", action: "acknowledge" })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(malformed.code, "invalid-input");
      // Only an Info item is acknowledged; a Failed item is refused.
      const notInfo = yield* Effect.flip(
        boardHandlers
          .board_inbox_act({ itemKey: snoozed.itemKey, action: "acknowledge" })
          .pipe(withScope(orphanThread)),
      );
      assert.include(notInfo.message, "None of these items is a live card Info item");
    }),
  );

  it.effect("board_update_card parks a card and promotes it with park null (T3O-160)", () =>
    Effect.gen(function* () {
      const { ownCard } = yield* seedOwnCard("park");
      const suspensionOf = Effect.map(
        (yield* BoardEngine).getReadModel,
        (model) => model.board?.cards.find((card) => card.id === ownCard)?.suspension,
      );
      yield* boardHandlers
        .board_update_card({
          cardId: ownCard,
          park: { list: "someday", until: "2099-01-01T09:00:00.000Z" },
        })
        .pipe(withScope(orphanThread));
      assert.deepInclude(yield* suspensionOf, {
        kind: "someday",
        until: "2099-01-01T09:00:00.000Z",
      });
      yield* boardHandlers
        .board_update_card({ cardId: ownCard, park: null })
        .pipe(withScope(orphanThread));
      assert.isUndefined(yield* suspensionOf);
      // Promoting a card that is not parked is refused.
      yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: ownCard, park: null })
          .pipe(withScope(orphanThread)),
      );
      // A refusal after saved field edits says they landed, so a retry does not append twice.
      const refused = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: ownCard, briefAppend: "More.", park: null })
          .pipe(withScope(orphanThread)),
      );
      assert.include(refused.message, "were saved, but promoting it failed");
      assert.include(refused.message, "do not repeat the other changes");
    }),
  );

  it.effect(
    "board_archive_card takes the card off the board, board_unarchive_card puts it back",
    () =>
      Effect.gen(function* () {
        const { ownCard, ownThread } = yield* seedOwnCard("archive-roundtrip");
        const archived = yield* boardHandlers
          .board_archive_card({ cardId: ownCard })
          .pipe(withScope(orphanThread));
        // The key, not just the id: it is what the agent reports back to a human.
        assert.strictEqual(archived.cardId, ownCard);
        assert.strictEqual(archived.key, "CARD-1");

        // Off the default listing, and visible only with includeArchived — the
        // way to SEE an archived card, and so to find the id to restore it.
        const columns = yield* boardHandlers.board_list_cards({}).pipe(withScope(ownThread));
        assert.isUndefined(columns.cards.find((card) => card.cardId === ownCard));
        const withArchive = yield* boardHandlers
          .board_list_cards({ includeArchived: true })
          .pipe(withScope(ownThread));
        assert.strictEqual(
          withArchive.cards.find((card) => card.cardId === ownCard)?.archived,
          true,
        );

        const restored = yield* boardHandlers
          .board_unarchive_card({ cardId: ownCard })
          .pipe(withScope(orphanThread));
        assert.strictEqual(restored.key, "CARD-1");
        const back = yield* boardHandlers.board_list_cards({}).pipe(withScope(ownThread));
        assert.strictEqual(back.cards.find((card) => card.cardId === ownCard)?.archived, false);
      }),
  );

  it.effect("archiving twice and unarchiving a live card are both rejected actionably", () =>
    Effect.gen(function* () {
      const { ownCard } = yield* seedOwnCard("archive-invariants");
      const live = yield* Effect.flip(
        boardHandlers.board_unarchive_card({ cardId: ownCard }).pipe(withScope(orphanThread)),
      );
      assert.strictEqual(live.code, "rejected");
      assert.include(live.message, "not archived");

      yield* boardHandlers.board_archive_card({ cardId: ownCard }).pipe(withScope(orphanThread));
      const again = yield* Effect.flip(
        boardHandlers.board_archive_card({ cardId: ownCard }).pipe(withScope(orphanThread)),
      );
      assert.strictEqual(again.code, "rejected");
      assert.include(again.message, "already archived");
    }),
  );

  it.effect(
    "board_delete_card purges the card and answers with the key nothing can look up after",
    () =>
      Effect.gen(function* () {
        const { ownCard, ownThread } = yield* seedOwnCard("delete-purge");
        // A plan on the card, so the delete purges a per-card slice as well as
        // the card row.
        yield* boardHandlers
          .board_propose_plans({
            plans: [{ key: "a", title: "A", summary: "s", dependsOn: [], body: "body" }],
          })
          .pipe(withScope(ownThread));

        const deleted = yield* boardHandlers
          .board_delete_card({ cardId: ownCard })
          .pipe(withScope(orphanThread));
        assert.strictEqual(deleted.key, "CARD-1");

        // Gone from the board entirely — not merely archived.
        const listed = yield* boardHandlers
          .board_list_cards({ includeArchived: true })
          .pipe(withScope(orphanThread));
        assert.isUndefined(listed.cards.find((card) => card.cardId === ownCard));
        // And a second delete has nothing to work on.
        const retry = yield* Effect.flip(
          boardHandlers.board_delete_card({ cardId: ownCard }).pipe(withScope(orphanThread)),
        );
        assert.strictEqual(retry.code, "card-not-found");
      }),
  );

  it.effect("board_delete_card deletes an ARCHIVED card too — the two verbs compose", () =>
    Effect.gen(function* () {
      const { ownCard } = yield* seedOwnCard("delete-archived");
      yield* boardHandlers.board_archive_card({ cardId: ownCard }).pipe(withScope(orphanThread));
      yield* boardHandlers.board_delete_card({ cardId: ownCard }).pipe(withScope(orphanThread));
      const listed = yield* boardHandlers
        .board_list_cards({ includeArchived: true })
        .pipe(withScope(orphanThread));
      assert.isUndefined(listed.cards.find((card) => card.cardId === ownCard));
    }),
  );

  it.effect("board_delete_card refuses the caller's OWN card rather than deleting its thread", () =>
    Effect.gen(function* () {
      const { ownCard, ownThread } = yield* seedOwnCard("delete-self");
      const failure = yield* Effect.flip(
        boardHandlers.board_delete_card({ cardId: ownCard }).pipe(withScope(ownThread)),
      );
      // Refused in the handler, before dispatch: the reactor behind the event
      // would delete this very thread and reclaim the worktree the turn runs in.
      assert.strictEqual(failure.code, "invalid-input");
      assert.include(failure.message, "CARD-1");
      assert.include(failure.message, "ask a human");
      // Still there — the refusal happened before any dispatch.
      const listed = yield* boardHandlers.board_list_cards({}).pipe(withScope(ownThread));
      assert.isDefined(listed.cards.find((card) => card.cardId === ownCard));
    }),
  );

  it.effect(
    "board_archive_card refuses the caller's OWN card — archive reclaims the worktree",
    () =>
      Effect.gen(function* () {
        const { ownCard, ownThread } = yield* seedOwnCard("archive-self");
        const failure = yield* Effect.flip(
          boardHandlers.board_archive_card({ cardId: ownCard }).pipe(withScope(ownThread)),
        );
        // `handleArchived` reclaims the card's worktree unconditionally, and
        // unarchive does not bring the checkout back — so archiving your own card
        // removes the tree the calling turn is running in. Refused like delete.
        assert.strictEqual(failure.code, "invalid-input");
        assert.include(failure.message, "CARD-1");
        assert.include(failure.message, "ask a human");
        // Not archived: the refusal is in the handler, before the dispatch.
        const listed = yield* boardHandlers.board_list_cards({}).pipe(withScope(ownThread));
        assert.strictEqual(listed.cards.find((card) => card.cardId === ownCard)?.archived, false);
        // Another thread's card is still fair game — the guard is about the
        // CALLER's worktree, not about archiving in general.
        yield* boardHandlers.board_archive_card({ cardId: ownCard }).pipe(withScope(orphanThread));
      }),
  );

  it.effect(
    "board_delete_card refuses a PEER card with work in flight, and allows it once settled",
    () =>
      Effect.gen(function* () {
        const suffix = "delete-peer-live";
        const { ownCard, ownThread } = yield* seedOwnCard(suffix);
        yield* startStep({ ownCard, ownThread, suffix });

        // A DIFFERENT thread, so the self-guard does not apply: delete would force-reclaim a
        // peer's dirty, unpushed worktree and delete its threads.
        const failure = yield* Effect.flip(
          boardHandlers.board_delete_card({ cardId: ownCard }).pipe(withScope(orphanThread)),
        );
        assert.strictEqual(failure.code, "invalid-input");
        assert.include(failure.message, "CARD-1");
        assert.include(failure.message, "work in flight");
        // Points at the reversible verb rather than leaving the agent stuck.
        assert.include(failure.message, "board_archive_card");
        // Refused in the handler, before dispatch: the card is untouched.
        const listed = yield* boardHandlers
          .board_list_cards({ includeArchived: true })
          .pipe(withScope(orphanThread));
        assert.isDefined(listed.cards.find((card) => card.cardId === ownCard));

        // The guard is about LIVE work, not about deleting a peer's card: once
        // the step settles, the same call from the same thread succeeds.
        yield* settleStep({ ownCard, suffix });
        const deleted = yield* boardHandlers
          .board_delete_card({ cardId: ownCard })
          .pipe(withScope(orphanThread));
        assert.strictEqual(deleted.key, "CARD-1");
      }),
  );

  it.effect("board_edit_plan cannot edit the plan of a group the caller's card sits in", () =>
    Effect.gen(function* () {
      const { ownCard, ownThread, ownProject } = yield* seedOwnCard("edit-plan-group");
      const engine = yield* boardStackEngine;
      yield* boardHandlers
        .board_propose_plans({
          plans: [
            { key: "a", title: "A", summary: "s", dependsOn: [], body: "body a" },
            { key: "b", title: "B", summary: "s", dependsOn: [], body: "body b" },
          ],
          splitRationale:
            "Two independently reviewable pieces, each worth its own branch, build and review.",
        })
        .pipe(withScope(ownThread));
      yield* engine.dispatch({
        type: "board.plans.approve",
        commandId: CommandId.make("cmd-approve-edit-plan-group"),
        cardId: ownCard,
        createdAt: t0,
      });
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const board = (yield* snapshotQuery.getCommandReadModel()).board;
      const child = board?.cards.find((card) => card.parentCardId === ownCard);
      assert.isDefined(child);
      const childThread = ThreadId.make("thread-edit-plan-group-child");
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-edit-plan-group-child"),
        threadId: childThread,
        projectId: ownProject,
        title: "Child thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.link-thread",
        commandId: CommandId.make("cmd-link-edit-plan-group-child"),
        cardId: child!.id,
        threadId: childThread,
        role: "planning",
        createdAt: t0,
      });
      const groupPlan = boardPlanId(ownCard, "a");
      // Readable from the child, as planning context, but not editable.
      const read = yield* boardHandlers
        .board_get_plan({ planId: groupPlan })
        .pipe(withScope(childThread));
      assert.strictEqual(read.body, "body a");
      const failure = yield* Effect.flip(
        boardHandlers
          .board_edit_plan({ planId: groupPlan, edits: [{ old_text: "body", new_text: "x" }] })
          .pipe(withScope(childThread)),
      );
      assert.strictEqual(failure.code, "plan-not-found");
    }),
  );

  // ── T3O-156: after a split a plan id stands for its child ───────────

  /** A split into a planned child (from "a") and a brief-only child (from "b"). */
  const seedSplit = Effect.fn("seedSplit")(function* (suffix: string) {
    const own = yield* seedOwnCard(suffix);
    const engine = yield* boardStackEngine;
    yield* boardHandlers
      .board_propose_plans({
        plans: [
          { key: "a", title: "A", summary: "s", dependsOn: [], body: "# A\n\nShip a.\n" },
          { key: "b", title: "B", summary: "s", dependsOn: [], body: "Brief b.", planned: false },
        ],
        splitRationale:
          "Two independently reviewable pieces, each worth its own branch, build and review.",
      })
      .pipe(withScope(own.ownThread));
    yield* engine.dispatch({
      type: "board.plans.approve",
      commandId: CommandId.make(`cmd-approve-${suffix}`),
      cardId: own.ownCard,
      createdAt: t0,
    });
    const board = (yield* (yield* boardStackSnapshotQuery).getCommandReadModel()).board!;
    const childOf = (key: string) =>
      board.cards.find((card) => card.sourcePlanId === boardPlanId(own.ownCard, key))!;
    const linkThread = Effect.fn("linkThread")(function* (child: BoardCard) {
      const threadId = ThreadId.make(`thread-${suffix}-${child.id}`);
      yield* engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`cmd-thread-${suffix}-${child.id}`),
        threadId,
        projectId: own.ownProject,
        title: "Child thread",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: t0,
      });
      yield* engine.dispatch({
        type: "board.card.link-thread",
        commandId: CommandId.make(`cmd-link-${suffix}-${child.id}`),
        cardId: child.id,
        threadId,
        role: "planning",
        createdAt: t0,
      });
      return threadId;
    });
    const parentKey = board.cards.find((card) => card.id === own.ownCard)!.key;
    return { ...own, parentKey, planned: childOf("a"), briefOnly: childOf("b"), linkThread };
  });

  const planBody = Effect.fn("planBody")(function* (planId: BoardPlanId) {
    return yield* (yield* BoardQueries).boardPlanBody(planId);
  });
  const briefOf = Effect.fn("briefOf")(function* (card: BoardCardId) {
    return (yield* (yield* BoardQueries).boardCardDetail(card))?.brief ?? null;
  });

  it.effect("board_edit_plan on a split plan edits the child's plan and its matching brief", () =>
    Effect.gen(function* () {
      const split = yield* seedSplit("forward-plan");
      const parentPlan = boardPlanId(split.ownCard, "a");
      const childPlan = boardPlanId(split.planned.id, "a");
      const edited = yield* boardHandlers
        .board_edit_plan({
          planId: parentPlan,
          edits: [{ old_text: "Ship a.", new_text: "Ship a now." }],
        })
        .pipe(withScope(split.ownThread));
      assert.strictEqual(edited.forwardedTo, split.planned.key);
      assert.strictEqual(edited.target, "plan");
      assert.strictEqual(edited.briefSynced, true);
      assert.strictEqual(edited.notified, false);
      assert.include(edited.notice, `The change is on card ${split.planned.key}`);
      assert.include(edited.notice, "has no agent running");
      assert.strictEqual(yield* planBody(childPlan), "# A\n\nShip a now.\n");
      // The parent keeps the plan as approved.
      assert.strictEqual(yield* planBody(parentPlan), "# A\n\nShip a.\n");
      assert.strictEqual(yield* briefOf(split.planned.id), "# A\n\nShip a now.");
      // Reads under the parent id return the child's text, so a follow-up edit matches.
      const read = yield* boardHandlers
        .board_get_plan({ planId: parentPlan })
        .pipe(withScope(split.ownThread));
      assert.strictEqual(read.plan.planId, parentPlan);
      assert.strictEqual(read.body, "# A\n\nShip a now.\n");
      assert.strictEqual(read.forwardedTo, split.planned.key);
      // The child's activity row names the parent as its source.
      const rows = (yield* (yield* BoardQueries).boardCardActivity(split.planned.id)).filter(
        (row) => row.kind === "plan-written",
      );
      assert.strictEqual(rows.length, 1);
      assert.strictEqual(rows[0]?.actor.sourceCardKey, split.parentKey);
    }),
  );

  it.effect("a forwarded edit matches the child's own text and leaves a diverged brief", () =>
    Effect.gen(function* () {
      const split = yield* seedSplit("forward-diverged");
      const parentPlan = boardPlanId(split.ownCard, "a");
      const childThread = yield* split.linkThread(split.planned);
      yield* boardHandlers
        .board_edit_plan({
          planId: boardPlanId(split.planned.id, "a"),
          edits: [{ old_text: "Ship a.", new_text: "Ship a, child's way." }],
        })
        .pipe(withScope(childThread));
      const stale = yield* Effect.flip(
        boardHandlers
          .board_edit_plan({ planId: parentPlan, edits: [{ old_text: "Ship a.", new_text: "x" }] })
          .pipe(withScope(split.ownThread)),
      );
      assert.strictEqual(stale.code, "invalid-input");
      assert.include(stale.message, `matched against ${split.planned.key}'s current text`);
      const edited = yield* boardHandlers
        .board_edit_plan({
          planId: parentPlan,
          edits: [{ old_text: "child's way.", new_text: "child's way, and fast." }],
        })
        .pipe(withScope(split.ownThread));
      assert.strictEqual(edited.briefSynced, false);
      assert.include(edited.notice, "brief was left as it is");
      assert.strictEqual(
        yield* planBody(boardPlanId(split.planned.id, "a")),
        "# A\n\nShip a, child's way, and fast.\n",
      );
      assert.strictEqual(yield* briefOf(split.planned.id), "# A\n\nShip a.\n");
    }),
  );

  it.effect(
    "a brief-only child's brief is the plan: edits land on it, whole writes are refused",
    () =>
      Effect.gen(function* () {
        const split = yield* seedSplit("forward-brief");
        const parentPlan = boardPlanId(split.ownCard, "b");
        const read = yield* boardHandlers
          .board_get_plan({ planId: parentPlan })
          .pipe(withScope(split.ownThread));
        assert.strictEqual(read.target, "brief");
        assert.strictEqual(read.body, "Brief b.");
        const edited = yield* boardHandlers
          .board_edit_plan({
            planId: parentPlan,
            edits: [{ old_text: "b.", new_text: "b, revised." }],
          })
          .pipe(withScope(split.ownThread));
        assert.strictEqual(edited.target, "brief");
        assert.strictEqual(yield* briefOf(split.briefOnly.id), "Brief b, revised.");
        const written = yield* Effect.flip(
          boardHandlers
            .board_write_plan({ planId: parentPlan, body: "Whole new brief" })
            .pipe(withScope(split.ownThread)),
        );
        assert.strictEqual(written.code, "rejected");
        assert.include(written.message, "board_edit_plan");
        // A split child's context no longer shows the parent's approved body.
        const childThread = yield* split.linkThread(split.briefOnly);
        const context = yield* boardHandlers.board_get_card_context().pipe(withScope(childThread));
        assert.strictEqual(context.sourcePlan?.plan.planId, parentPlan);
        assert.isNull(context.sourcePlan?.body);
      }),
  );

  it.effect("a brief-only child that planned one plan of its own takes the edit on that plan", () =>
    Effect.gen(function* () {
      const split = yield* seedSplit("forward-replanned");
      const childThread = yield* split.linkThread(split.briefOnly);
      yield* boardHandlers
        .board_propose_plans({
          plans: [{ key: "own", title: "Own", summary: "s", dependsOn: [], body: "Own plan." }],
        })
        .pipe(withScope(childThread));
      const edited = yield* boardHandlers
        .board_edit_plan({
          planId: boardPlanId(split.ownCard, "b"),
          edits: [{ old_text: "Own plan.", new_text: "Own plan, amended." }],
        })
        .pipe(withScope(split.ownThread));
      assert.strictEqual(edited.target, "plan");
      assert.strictEqual(edited.briefSynced, false);
      assert.include(edited.notice, "brief was left as it is");
      assert.strictEqual(
        yield* planBody(boardPlanId(split.briefOnly.id, "own")),
        "Own plan, amended.",
      );
      assert.strictEqual(yield* briefOf(split.briefOnly.id), "Brief b.");
    }),
  );

  /** The board as the handler reads it, doctored; the decider still sees the real one. */
  const doctoredEngine = Effect.fn("doctoredEngine")(function* (
    doctor: (board: NonNullable<BoardReadModel["board"]>) => NonNullable<BoardReadModel["board"]>,
  ) {
    const engine = yield* BoardEngine;
    return {
      ...engine,
      getReadModel: engine.getReadModel.pipe(
        Effect.map((model) => ({ ...model, board: model.board && doctor(model.board) })),
      ),
    };
  });

  it.effect("a forwarded write read before the child's own edit is refused, not lost", () =>
    Effect.gen(function* () {
      const split = yield* seedSplit("forward-stale");
      const childPlan = boardPlanId(split.planned.id, "a");
      // The handler read the child's plan before its last write landed.
      const stale = yield* doctoredEngine((board) => ({
        ...board,
        plans: (board.plans ?? []).map((plan) =>
          plan.planId === childPlan ? { ...plan, updatedAt: "2000-01-01T00:00:00.000Z" } : plan,
        ),
      }));
      const failure = yield* Effect.flip(
        boardHandlers
          .board_write_plan({
            planId: boardPlanId(split.ownCard, "a"),
            body: "# A\n\nOverwrite.\n",
          })
          .pipe(withScope(split.ownThread), Effect.provideService(BoardEngine, stale)),
      );
      assert.include(failure.message, "changed since you read it");
      assert.strictEqual(yield* planBody(childPlan), "# A\n\nShip a.\n");
    }),
  );

  it.effect("a forwarded edit that changes nothing writes nothing and messages no one", () =>
    Effect.gen(function* () {
      const split = yield* seedSplit("forward-noop");
      for (const key of ["a", "b"]) {
        const edited = yield* boardHandlers
          .board_edit_plan({ planId: boardPlanId(split.ownCard, key), edits: [] })
          .pipe(withScope(split.ownThread));
        assert.strictEqual(edited.notified, false);
        assert.include(edited.notice, "nothing was written");
      }
      const rows = (yield* (yield* BoardQueries).boardCardActivity(split.planned.id)).filter(
        (row) => row.kind === "plan-written",
      );
      assert.strictEqual(rows.length, 0);
    }),
  );

  it.effect("a split plan with no live child, or a finished one, says so", () =>
    Effect.gen(function* () {
      const split = yield* seedSplit("forward-notices");
      const engine = yield* boardStackEngine;
      yield* engine.dispatch({
        type: "board.card.archive",
        commandId: CommandId.make("cmd-archive-forward-notices"),
        cardId: split.briefOnly.id,
        createdAt: t0,
      });
      const edited = yield* boardHandlers
        .board_edit_plan({
          planId: boardPlanId(split.ownCard, "b"),
          edits: [{ old_text: "Brief b.", new_text: "Brief b, late." }],
        })
        .pipe(withScope(split.ownThread));
      assert.include(edited.notice, "nothing builds from this text");
      const reviewing = yield* doctoredEngine((board) => ({
        ...board,
        cards: board.cards.map((card) =>
          card.id === split.planned.id ? { ...card, stage: BoardStageId.make("review") } : card,
        ),
      }));
      const read = yield* boardHandlers
        .board_get_plan({ planId: boardPlanId(split.ownCard, "a") })
        .pipe(withScope(split.ownThread), Effect.provideService(BoardEngine, reviewing));
      assert.strictEqual(read.forwardedTo, split.planned.key);
      const readNotice = "notice" in read ? read.notice : undefined;
      assert.include(readNotice, "approved at the split");
      assert.include(readNotice, "has finished building");
    }),
  );

  it.effect("a forwarded edit's notice calls only a parked child agent parked", () =>
    Effect.gen(function* () {
      const split = yield* seedSplit("forward-queued");
      const cases = [
        { status: "queued", threadId: null, expected: "has not started yet" },
        { status: "running", threadId: null, expected: "has not started yet" },
        { status: "stalled", threadId: ThreadId.make("thread-stalled"), expected: "is parked" },
      ] as const;
      for (const [index, entry] of cases.entries()) {
        const doctored = yield* doctoredEngine((board) => {
          const template = (board.stepStates ?? [])[0]!;
          const childState = {
            ...template,
            cardId: split.planned.id,
            status: entry.status,
            threadId: entry.threadId,
          };
          return {
            ...board,
            stepStates: [
              ...(board.stepStates ?? []).filter((state) => state.cardId !== split.planned.id),
              childState,
            ],
          };
        });
        const edited = yield* boardHandlers
          .board_edit_plan({
            planId: boardPlanId(split.ownCard, "a"),
            edits: [{ old_text: "Ship a", new_text: `Ship a${index}` }],
          })
          .pipe(withScope(split.ownThread), Effect.provideService(BoardEngine, doctored));
        assert.strictEqual(edited.notified, false);
        assert.include(edited.notice, entry.expected);
        if (entry.expected !== "is parked") assert.notInclude(edited.notice, "parked");
      }
    }),
  );

  it.effect("a refused brief sync still reports the plan edit as made", () =>
    Effect.gen(function* () {
      const split = yield* seedSplit("forward-sync-refused");
      const engine = yield* BoardEngine;
      const refusing = {
        ...engine,
        dispatch: (command: Parameters<typeof engine.dispatch>[0]) =>
          command.type === "board.card.update"
            ? Effect.fail(
                new BoardCommandInvariantError({
                  commandType: command.type,
                  detail: "The brief changed since you read it.",
                }),
              )
            : engine.dispatch(command),
      };
      const edited = yield* boardHandlers
        .board_edit_plan({
          planId: boardPlanId(split.ownCard, "a"),
          edits: [{ old_text: "Ship a.", new_text: "Ship a now." }],
        })
        .pipe(withScope(split.ownThread), Effect.provideService(BoardEngine, refusing));
      assert.strictEqual(edited.briefSynced, false);
      assert.strictEqual(
        yield* planBody(boardPlanId(split.planned.id, "a")),
        "# A\n\nShip a now.\n",
      );
    }),
  );

  it.effect("archive and delete surface the decider's 'plan cards still exist' rejection", () =>
    Effect.gen(function* () {
      const { ownCard, ownThread } = yield* seedOwnCard("lifecycle-children");
      const engine = yield* boardStackEngine;
      // Two plans = a split, so approving materialises the parent's children.
      yield* boardHandlers
        .board_propose_plans({
          plans: [
            { key: "a", title: "A", summary: "s", dependsOn: [], body: "body" },
            { key: "b", title: "B", summary: "s", dependsOn: ["a"], body: "body" },
          ],
          splitRationale:
            "Two independently reviewable pieces, each worth its own branch, build and review.",
        })
        .pipe(withScope(ownThread));
      yield* engine.dispatch({
        type: "board.plans.approve",
        commandId: CommandId.make("cmd-approve-lifecycle-children"),
        cardId: ownCard,
        createdAt: t0,
      });

      const archive = yield* Effect.flip(
        boardHandlers.board_archive_card({ cardId: ownCard }).pipe(withScope(orphanThread)),
      );
      assert.strictEqual(archive.code, "rejected");
      assert.include(archive.message, "unfinished plan card");
      const del = yield* Effect.flip(
        boardHandlers.board_delete_card({ cardId: ownCard }).pipe(withScope(orphanThread)),
      );
      assert.strictEqual(del.code, "rejected");
      assert.include(del.message, "materialised plan card");
    }),
  );

  it.effect("all three lifecycle verbs name board_list_cards on a card that does not exist", () =>
    Effect.gen(function* () {
      yield* seed();
      const ghost = BoardCardId.make("card-ghost-lifecycle");
      for (const call of [
        boardHandlers.board_archive_card({ cardId: ghost }),
        boardHandlers.board_unarchive_card({ cardId: ghost }),
        boardHandlers.board_delete_card({ cardId: ghost }),
      ]) {
        const failure = yield* Effect.flip(call.pipe(withScope(orphanThread)));
        // Resolved in the handler, so the code is specific and the message says
        // how to find a real id — a bare decider rejection did neither.
        assert.strictEqual(failure.code, "card-not-found");
        assert.include(failure.message, ghost);
        assert.include(failure.message, "board_list_cards");
      }
    }),
  );

  it.effect("the agent write path replays identically from an empty read model (D8)", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* boardHandlers
        .board_complete_step({ stepId: "build", outcome: "succeeded", summary: "done" })
        .pipe(withScope(linkedThread));
      yield* boardHandlers
        .board_propose_plans({
          plans: [{ key: "a", title: "A", summary: "s", dependsOn: [], body: "body" }],
        })
        .pipe(withScope(linkedThread));
      yield* boardHandlers
        .board_write_plan({ planId: boardPlanId(cardId, "a"), body: "rewritten" })
        .pipe(withScope(linkedThread));

      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const rehydrated = yield* snapshotQuery.getCommandReadModel();
      const events = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
      let replayed = {} as BoardReadModel;
      for (const event of events) replayed = yield* projectBoardEvent(replayed, event);
      // Read-model step completions and plan metadata rehydrated from the
      // 908/909 tables must equal a from-empty replay of the event log.
      assert.deepStrictEqual(replayed.board, rehydrated.board);
    }),
  );
});

// Reading other cards, and editing a brief or dependency set without
// replacing it. A fresh database of its own, so each case creates the cards it
// edits and nothing here can disturb the assertions above.
it.layer(makeLayer("t3o-board-mcp-edits-test-"))("board mcp toolkit — card edits", (it) => {
  const createCard = Effect.fn("createCard")(function* (id: string, brief?: string) {
    const engine = yield* boardStackEngine;
    const card = BoardCardId.make(id);
    yield* engine.dispatch({
      type: "board.card.create",
      commandId: CommandId.make(`cmd-create-${id}`),
      cardId: card,
      projectId,
      title: `Card ${id}`,
      ...(brief === undefined ? {} : { brief }),
      orderKey: "m",
      createdAt: t0,
    });
    return card;
  });

  /** A human (or any other writer) editing the card through the engine. */
  const humanUpdate = Effect.fn("humanUpdate")(function* (
    id: string,
    card: BoardCardId,
    brief: string,
  ) {
    const engine = yield* boardStackEngine;
    yield* engine.dispatch({
      type: "board.card.update",
      commandId: CommandId.make(`cmd-human-${id}`),
      cardId: card,
      brief,
      createdAt: t0,
    });
  });

  const activityOf = Effect.fn("activityOf")(function* (card: BoardCardId) {
    const board = yield* BoardQueries;
    assert.isNotNull(board);
    return (yield* board!.boardCardActivity(card)).filter((entry) => entry.kind === "card-edited");
  });

  const read = (card: string) =>
    boardHandlers.board_get_card({ card }).pipe(withScope(linkedThread));

  it.effect("create, update and read carry the card's merge strategy (T3O-80)", () =>
    Effect.gen(function* () {
      yield* seed();
      const created = yield* boardHandlers
        .board_create_card({ projectId, title: "Sync upstream", mergeStrategy: "merge" })
        .pipe(withScope(orphanThread));
      assert.strictEqual((yield* read(created.cardId)).mergeStrategy, "merge");

      // A strategy-only update is a real change, not a refused empty edit.
      yield* boardHandlers
        .board_update_card({ cardId: created.cardId, mergeStrategy: "rebase" })
        .pipe(withScope(orphanThread));
      const rebased = yield* read(created.cardId);
      assert.strictEqual(rebased.mergeStrategy, "rebase");
      assert.strictEqual(rebased.effectiveMergeStrategy, "rebase");

      yield* boardHandlers
        .board_update_card({ cardId: created.cardId, mergeStrategy: null })
        .pipe(withScope(orphanThread));
      const cleared = yield* read(created.cardId);
      assert.strictEqual(cleared.mergeStrategy, null);
      // A cleared card reports what it will actually merge with: the board default.
      assert.strictEqual(cleared.effectiveMergeStrategy, "squash");

      const plain = yield* boardHandlers
        .board_create_card({ projectId, title: "Plain" })
        .pipe(withScope(orphanThread));
      assert.strictEqual((yield* read(plain.cardId)).mergeStrategy, null);
    }),
  );

  it.effect("create, update, read and list carry the card's priority (T3O-95)", () =>
    Effect.gen(function* () {
      yield* seed();
      const urgent = yield* boardHandlers
        .board_create_card({ projectId, title: "Hotfix", priority: "urgent" })
        .pipe(withScope(orphanThread));
      assert.strictEqual((yield* read(urgent.cardId)).priority, "urgent");
      const plain = yield* boardHandlers
        .board_create_card({ projectId, title: "Plain" })
        .pipe(withScope(orphanThread));
      assert.strictEqual((yield* read(plain.cardId)).priority, "normal");

      // A priority-only update is a real change, not a refused empty edit.
      yield* boardHandlers
        .board_update_card({ cardId: plain.cardId, priority: "low" })
        .pipe(withScope(orphanThread));
      const listed = yield* boardHandlers.board_list_cards({}).pipe(withScope(orphanThread));
      const priorityOf = (cardId: string) =>
        listed.cards.find((card) => card.cardId === cardId)?.priority;
      assert.strictEqual(priorityOf(plain.cardId), "low");
      assert.strictEqual(priorityOf(urgent.cardId), "urgent");
    }),
  );

  it.effect("reads another card by key: brief, version, dependencies and plans", () =>
    Effect.gen(function* () {
      yield* seed();
      const dependency = yield* createCard("read-dep");
      const target = yield* createCard("read-target", "Target brief");
      yield* boardHandlers
        .board_update_card({ cardId: target, addDependsOn: [dependency] })
        .pipe(withScope(linkedThread));
      const engine = yield* boardStackEngine;
      yield* engine.dispatch({
        type: "board.plans.propose",
        commandId: CommandId.make("cmd-read-plans"),
        cardId: target,
        plans: [{ key: "p", title: "Plan", summary: "Sum", dependsOn: [], body: "Plan body" }],
        splitRationale: null,
        createdAt: t0,
      });

      const byId = yield* read(target);
      // A key, lower-cased as an agent might type it, resolves the same card.
      const result = yield* read(byId.key.toLowerCase());
      assert.strictEqual(result.cardId, target);
      assert.strictEqual(result.brief, "Target brief");
      assert.match(result.briefVersion, /^[0-9a-f]{16}$/);
      assert.deepStrictEqual(
        result.dependencies.map((entry) => [entry.cardId, entry.met]),
        [[dependency, false]],
      );
      assert.strictEqual(result.dependencies[0]?.key, (yield* read(dependency)).key);
      assert.deepStrictEqual(
        result.plans.map((plan) => [plan.title, plan.body]),
        [["Plan", "Plan body"]],
      );
      assert.isNull(result.parent);
      assert.isFalse(result.archived);
      // Read-only, and nothing that belongs only to the caller's own card.
      assert.notProperty(result, "currentStep");
      assert.notProperty(result, "threads");

      const missing = yield* Effect.flip(read("NOPE-999"));
      assert.strictEqual(missing.code, "card-not-found");
    }),
  );

  it.effect("appending twice keeps the brief and adds both notes, railed as the agent", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("append", "Original brief");
      for (let attempt = 0; attempt < 2; attempt += 1) {
        yield* boardHandlers
          .board_update_card({ cardId: target, briefAppend: "A note" })
          .pipe(withScope(linkedThread));
      }
      assert.strictEqual((yield* read(target)).brief, "Original brief\n\nA note\n\nA note");
      const rows = yield* activityOf(target);
      assert.strictEqual(rows.length, 2);
      assert.strictEqual(rows[0]?.payload.briefEdit, "appended");
      assert.strictEqual(rows[0]?.actor.kind, "agent");
      assert.strictEqual(rows[0]?.actor.threadId, linkedThread);
      // Written from another card on the same worker: the source card, no worker (T3O-114).
      const sourceKey = (yield* read(cardId)).key;
      assert.strictEqual(rows[0]?.actor.sourceCardKey, sourceKey);
      assert.isUndefined(rows[0]?.actor.sourceWorkerId);
      // A thread with no card names no source, and a card's own edit names none either.
      yield* boardHandlers
        .board_update_card({ cardId: target, briefAppend: "From chat" })
        .pipe(withScope(orphanThread));
      const unsourced = (yield* activityOf(target)).filter(
        (row) => row.actor.sourceCardKey === undefined,
      );
      assert.strictEqual(unsourced.length, 1);
      yield* boardHandlers
        .board_update_card({ cardId, briefAppend: "Its own note" })
        .pipe(withScope(linkedThread));
      const own = yield* activityOf(cardId);
      assert.strictEqual(own.length, 1);
      assert.isUndefined(own[0]?.actor.sourceCardKey);
    }),
  );

  it.effect("appending to a card with no brief gives it one", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("append-empty");
      yield* boardHandlers
        .board_update_card({ cardId: target, briefAppend: "First words" })
        .pipe(withScope(linkedThread));
      assert.strictEqual((yield* read(target)).brief, "First words");
    }),
  );

  it.effect("replacing a named section twice leaves one section with the latest body", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("section", "# Brief\n\nKeep me.\n\n## Later\n\nAlso keep.");
      const heading = "## Notes from Z5-34";
      yield* boardHandlers
        .board_update_card({ cardId: target, briefSection: { heading, body: "First take" } })
        .pipe(withScope(linkedThread));
      yield* boardHandlers
        .board_update_card({ cardId: target, briefSection: { heading, body: "Second take" } })
        .pipe(withScope(linkedThread));
      const brief = (yield* read(target)).brief ?? "";
      assert.strictEqual(
        brief,
        `# Brief\n\nKeep me.\n\n## Later\n\nAlso keep.\n\n## Notes from Z5-34\n\nSecond take\n\n<!-- end ${heading} -->`,
      );
      assert.strictEqual(brief.split("\n").filter((line) => line === heading).length, 1);
      const rows = yield* activityOf(target);
      assert.deepStrictEqual(
        rows.map((row) => [row.payload.briefEdit, row.payload.briefSection]),
        [
          ["section-replaced", heading],
          ["section-replaced", heading],
        ],
      );
    }),
  );

  it.effect("a repeated section replace keeps text appended after the section", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("section-append", "Brief");
      const heading = "## Notes from Z5-34";
      const section = (body: string) =>
        boardHandlers
          .board_update_card({ cardId: target, briefSection: { heading, body } })
          .pipe(withScope(linkedThread));
      yield* section("First take");
      yield* boardHandlers
        .board_update_card({ cardId: target, briefAppend: "Someone else's note" })
        .pipe(withScope(linkedThread));
      yield* section("Second take");
      assert.strictEqual(
        (yield* read(target)).brief,
        `Brief\n\n## Notes from Z5-34\n\nSecond take\n\n<!-- end ${heading} -->\n\nSomeone else's note`,
      );
    }),
  );

  it.effect("a deeper section replace keeps text appended after its enclosing section", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("nested-section-append", "Brief");
      const heading = "## Notes from Z5-34";
      yield* boardHandlers
        .board_update_card({
          cardId: target,
          briefSection: { heading, body: "Intro\n\n### Risks\n\nOld risk" },
        })
        .pipe(withScope(linkedThread));
      yield* boardHandlers
        .board_update_card({ cardId: target, briefAppend: "Someone else's note" })
        .pipe(withScope(linkedThread));
      yield* boardHandlers
        .board_update_card({
          cardId: target,
          briefSection: { heading: "### Risks", body: "New risk" },
        })
        .pipe(withScope(linkedThread));
      const brief = (yield* read(target)).brief ?? "";
      assert.include(brief, `<!-- end ${heading} -->\n\nSomeone else's note`);
      assert.include(brief, "### Risks\n\nNew risk\n\n<!-- end ### Risks -->");
      assert.notInclude(brief, "Old risk");
    }),
  );

  it.effect("a heading that is not a markdown heading is rejected", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("section-bad", "Brief");
      const failure = yield* Effect.flip(
        boardHandlers
          .board_update_card({
            cardId: target,
            briefSection: { heading: "Notes", body: "x" },
          })
          .pipe(withScope(linkedThread)),
      );
      assert.strictEqual(failure.code, "rejected");
      assert.include(failure.message, "markdown heading");
    }),
  );

  it.effect("an update can name its target card by key", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("by-key", "Brief");
      const { key } = yield* read(target);
      const result = yield* boardHandlers
        .board_update_card({ cardId: key, briefAppend: "By key" })
        .pipe(withScope(linkedThread));
      assert.strictEqual(result.cardId, target);
      assert.strictEqual((yield* read(target)).brief, "Brief\n\nBy key");
    }),
  );

  it.effect("a section body with a heading that would end the section is rejected", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("section-break", "Brief");
      const failure = yield* Effect.flip(
        boardHandlers
          .board_update_card({
            cardId: target,
            briefSection: { heading: "## Notes", body: "Intro\n\n## Changes\n\nMore" },
          })
          .pipe(withScope(linkedThread)),
      );
      assert.strictEqual(failure.code, "rejected");
      assert.include(failure.message, "'## Changes'");
      assert.strictEqual((yield* read(target)).brief, "Brief");
    }),
  );

  it.effect("an unclosed code fence in the section body or the brief is rejected", () =>
    Effect.gen(function* () {
      yield* seed();
      // Without the check, the second replace runs the section to the end of
      // the brief (the fence hides '## Later') and deletes that section.
      const target = yield* createCard("section-fence", "Brief\n\n## Later\n\nKeep me");
      const update = (cardId: BoardCardId, body: string) =>
        Effect.flip(
          boardHandlers
            .board_update_card({ cardId, briefSection: { heading: "## Notes", body } })
            .pipe(withScope(linkedThread)),
        );
      const fromBody = yield* update(target, "```\nsnippet");
      assert.strictEqual(fromBody.code, "rejected");
      assert.include(fromBody.message, "never closes");
      assert.strictEqual((yield* read(target)).brief, "Brief\n\n## Later\n\nKeep me");

      const broken = yield* createCard(
        "brief-fence",
        "## Notes\n\n```\nold\n\n## Later\n\nKeep me",
      );
      const fromBrief = yield* update(broken, "New");
      assert.strictEqual(fromBrief.code, "rejected");
      assert.include(fromBrief.message, "briefAppend");
      assert.strictEqual(
        (yield* read(broken)).brief,
        "## Notes\n\n```\nold\n\n## Later\n\nKeep me",
      );
    }),
  );

  it.effect("an edit guarded by a stale brief version is rejected; a fresh one lands", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("version", "Version one");
      const { briefVersion } = yield* read(target);
      // Someone else edits the brief after the agent read it.
      yield* humanUpdate("version", target, "Version two, by a human");

      const stale = yield* Effect.flip(
        boardHandlers
          .board_update_card({
            cardId: target,
            brief: "Agent rewrite",
            expectedBriefVersion: briefVersion,
          })
          .pipe(withScope(linkedThread)),
      );
      assert.strictEqual(stale.code, "rejected");
      assert.include(stale.message, "changed since you read it");
      assert.strictEqual((yield* read(target)).brief, "Version two, by a human");

      const fresh = yield* read(target);
      yield* boardHandlers
        .board_update_card({
          cardId: target,
          brief: "Agent rewrite",
          expectedBriefVersion: fresh.briefVersion,
        })
        .pipe(withScope(linkedThread));
      assert.strictEqual((yield* read(target)).brief, "Agent rewrite");
      // The same guard holds on the incremental forms.
      const staleAppend = yield* Effect.flip(
        boardHandlers
          .board_update_card({
            cardId: target,
            briefAppend: "late",
            expectedBriefVersion: fresh.briefVersion,
          })
          .pipe(withScope(linkedThread)),
      );
      assert.strictEqual(staleAppend.code, "rejected");
    }),
  );

  it.effect("an append lands on top of an edit made after the agent read the card", () =>
    Effect.gen(function* () {
      yield* seed();
      const target = yield* createCard("concurrent", "Original");
      yield* read(target);
      yield* humanUpdate("concurrent", target, "Original, edited by a human");
      yield* boardHandlers
        .board_update_card({
          cardId: target,
          briefSection: { heading: "## Notes", body: "Agent notes" },
        })
        .pipe(withScope(linkedThread));
      assert.strictEqual(
        (yield* read(target)).brief,
        "Original, edited by a human\n\n## Notes\n\nAgent notes\n\n<!-- end ## Notes -->",
      );
    }),
  );

  it.effect("adds and removes single dependencies, by key, leaving the rest", () =>
    Effect.gen(function* () {
      yield* seed();
      const first = yield* createCard("deps-first");
      const second = yield* createCard("deps-second");
      const target = yield* createCard("deps-target");
      const secondKey = (yield* read(second)).key;
      yield* boardHandlers
        .board_update_card({ cardId: target, addDependsOn: [first] })
        .pipe(withScope(linkedThread));
      yield* boardHandlers
        .board_update_card({ cardId: target, addDependsOn: [secondKey] })
        .pipe(withScope(linkedThread));
      assert.deepStrictEqual(
        (yield* read(target)).dependencies.map((entry) => entry.cardId),
        [first, second],
      );
      // The list shows dependencies too.
      const listed = yield* boardHandlers.board_list_cards({}).pipe(withScope(linkedThread));
      assert.deepStrictEqual(
        listed.cards.find((card) => card.cardId === target)?.dependsOn.map((entry) => entry.key),
        [(yield* read(first)).key, secondKey],
      );

      yield* boardHandlers
        .board_update_card({ cardId: target, removeDependsOn: [first] })
        .pipe(withScope(linkedThread));
      assert.deepStrictEqual(
        (yield* read(target)).dependencies.map((entry) => entry.cardId),
        [second],
      );
      // Rows written in the same millisecond have no defined order, so the
      // rail is compared as a set.
      const firstKey = (yield* read(first)).key;
      const rows = yield* activityOf(target);
      assert.sameDeepMembers(
        rows.map((row) => [row.payload.dependenciesAdded, row.payload.dependenciesRemoved]),
        [
          [[firstKey], undefined],
          [[secondKey], undefined],
          [undefined, [firstKey]],
        ],
      );
    }),
  );

  it.effect("removing a dependency by a key another project shares removes the dependency", () =>
    Effect.gen(function* () {
      yield* seed();
      const engine = yield* boardStackEngine;
      // A second project with the same title allocates the same keys, so its
      // first card shares card-1's key; card-1 comes first in the board.
      const twin = ProjectId.make("project-twin");
      yield* engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-twin"),
        projectId: twin,
        title: "Project A",
        workspaceRoot: "/tmp/project-twin",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt: t0,
      });
      const dependency = BoardCardId.make("twin-dep");
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-create-twin-dep"),
        cardId: dependency,
        projectId: twin,
        title: "Twin dependency",
        orderKey: "m",
        createdAt: t0,
      });
      const sharedKey = (yield* read(dependency)).key;
      assert.strictEqual((yield* read(cardId)).key, sharedKey);

      const target = yield* createCard("twin-target");
      yield* boardHandlers
        .board_update_card({ cardId: target, addDependsOn: [dependency] })
        .pipe(withScope(linkedThread));
      yield* boardHandlers
        .board_update_card({ cardId: target, removeDependsOn: [sharedKey] })
        .pipe(withScope(linkedThread));
      assert.deepStrictEqual((yield* read(target)).dependencies, []);
    }),
  );

  it.effect("removing a dependency that is not there is a harmless no-op", () =>
    Effect.gen(function* () {
      yield* seed();
      const kept = yield* createCard("noop-kept");
      const stranger = yield* createCard("noop-stranger");
      const target = yield* createCard("noop-target");
      yield* boardHandlers
        .board_update_card({ cardId: target, addDependsOn: [kept] })
        .pipe(withScope(linkedThread));
      yield* boardHandlers
        .board_update_card({ cardId: target, removeDependsOn: [stranger, "GHOST-1"] })
        .pipe(withScope(linkedThread));
      assert.deepStrictEqual(
        (yield* read(target)).dependencies.map((entry) => entry.cardId),
        [kept],
      );
      // Nothing changed, so nothing is railed for the removal.
      assert.strictEqual((yield* activityOf(target)).length, 1);
    }),
  );

  it.effect("adding a dependency that would form a cycle is rejected", () =>
    Effect.gen(function* () {
      yield* seed();
      const upstream = yield* createCard("cycle-a");
      const downstream = yield* createCard("cycle-b");
      yield* boardHandlers
        .board_update_card({ cardId: downstream, addDependsOn: [upstream] })
        .pipe(withScope(linkedThread));
      const failure = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: upstream, addDependsOn: [downstream] })
          .pipe(withScope(linkedThread)),
      );
      assert.strictEqual(failure.code, "rejected");
      assert.include(failure.message, "cycle");
      assert.deepStrictEqual((yield* read(upstream)).dependencies, []);

      const unknown = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: upstream, addDependsOn: ["GHOST-404"] })
          .pipe(withScope(linkedThread)),
      );
      assert.strictEqual(unknown.code, "card-not-found");
    }),
  );

  it.effect("contradictory edits are rejected rather than half-applied", () =>
    Effect.gen(function* () {
      yield* seed();
      const other = yield* createCard("contra-other");
      const target = yield* createCard("contra", "Brief");
      const failures = yield* Effect.forEach(
        [
          { cardId: target, brief: "Whole", briefAppend: "More" },
          { cardId: target, dependsOn: [other], addDependsOn: [other] },
          { cardId: target, addDependsOn: [other], removeDependsOn: [other] },
          { cardId: target, title: "Renamed", expectedBriefVersion: "0000000000000000" },
        ],
        (input) =>
          Effect.flip(boardHandlers.board_update_card(input).pipe(withScope(linkedThread))),
      );
      assert.deepStrictEqual(
        failures.map((failure) => failure.code),
        ["rejected", "rejected", "rejected", "rejected"],
      );
      const after = yield* read(target);
      assert.strictEqual(after.brief, "Brief");
      assert.strictEqual(after.title, "Card contra");
      assert.deepStrictEqual(after.dependencies, []);
    }),
  );

  it.effect("the whole-value brief and dependency edits still replace, unrailed", () =>
    Effect.gen(function* () {
      yield* seed();
      const dependency = yield* createCard("whole-dep");
      const target = yield* createCard("whole", "Old");
      yield* boardHandlers
        .board_update_card({ cardId: target, brief: "New", dependsOn: [dependency] })
        .pipe(withScope(linkedThread));
      const after = yield* read(target);
      assert.strictEqual(after.brief, "New");
      assert.deepStrictEqual(
        after.dependencies.map((entry) => entry.cardId),
        [dependency],
      );
      assert.strictEqual((yield* activityOf(target)).length, 0);
    }),
  );

  it.effect("incremental edits replay identically from an empty read model", () =>
    Effect.gen(function* () {
      yield* seed();
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const rehydrated = yield* snapshotQuery.getCommandReadModel();
      const events = Array.from(yield* Stream.runCollect(engine.readBoardEvents()));
      let replayed = {} as BoardReadModel;
      for (const event of events) replayed = yield* projectBoardEvent(replayed, event);
      assert.deepStrictEqual(replayed.board, rehydrated.board);
    }),
  );
});

// An agent links a pull request to ANY card — one it just made for
// the pull request, or one somebody else's thread works — not only its own.
it.layer(makeLayer("t3o-board-mcp-link-pr-test-"))(
  "board mcp toolkit — linking pull requests to cards",
  (it) => {
    const otherCard = BoardCardId.make("card-other");
    const seedOther = Effect.gen(function* () {
      yield* seed();
      const engine = yield* boardStackEngine;
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-card-other"),
        cardId: otherCard,
        projectId,
        title: "Review stack layer 2",
        orderKey: "n",
        createdAt: t0,
      });
    });

    it.effect("links a pull request to another card from this thread, and reads it back", () =>
      Effect.gen(function* () {
        yield* seedOther;
        yield* boardHandlers
          .board_update_card({
            cardId: otherCard,
            pullRequest: { repository: "acme/repo", number: 75 },
          })
          .pipe(withScope(linkedThread));
        const other = yield* boardHandlers
          .board_get_card({ card: otherCard })
          .pipe(withScope(linkedThread));
        assert.deepStrictEqual(other.pullRequest, {
          number: 75,
          url: "https://github.com/acme/repo/pull/75",
          state: "open",
          title: "Stack layer 75",
          isDraft: false,
          linked: true,
        });
        // The caller's own card is untouched — the bug was the PR landing here.
        const own = yield* boardHandlers
          .board_get_card({ card: cardId })
          .pipe(withScope(linkedThread));
        assert.isNull(own.pullRequest);
      }),
    );

    it.effect("updates other fields and links in one call; null clears the link", () =>
      Effect.gen(function* () {
        yield* seedOther;
        yield* boardHandlers
          .board_update_card({
            cardId: otherCard,
            title: "Review stack layer 3",
            pullRequest: { url: "https://github.com/acme/repo/pull/76" },
          })
          .pipe(withScope(linkedThread));
        const linked = yield* boardHandlers
          .board_get_card({ card: otherCard })
          .pipe(withScope(linkedThread));
        assert.strictEqual(linked.title, "Review stack layer 3");
        assert.strictEqual(linked.pullRequest?.number, 76);

        yield* boardHandlers
          .board_update_card({ cardId: otherCard, pullRequest: null })
          .pipe(withScope(linkedThread));
        const cleared = yield* boardHandlers
          .board_get_card({ card: otherCard })
          .pipe(withScope(linkedThread));
        assert.isNull(cleared.pullRequest);
      }),
    );

    it.effect("a link refused after the field changes landed says to retry the link alone", () =>
      Effect.gen(function* () {
        yield* seedOther;
        const failure = yield* Effect.flip(
          boardHandlers
            .board_update_card({
              cardId: otherCard,
              briefAppend: "Reviewed layer 3.",
              pullRequest: { number: refusedLink },
            })
            .pipe(withScope(linkedThread)),
        );
        assert.strictEqual(failure.code, "rejected");
        assert.include(failure.message, "were saved");
        assert.include(failure.message, "Retry with pullRequest alone");
      }),
    );

    it.effect("rejects a pull request the forge cannot find, changing nothing", () =>
      Effect.gen(function* () {
        yield* seedOther;
        const failure = yield* Effect.flip(
          boardHandlers
            .board_update_card({ cardId: otherCard, title: "Renamed", pullRequest: { number: 9 } })
            .pipe(withScope(linkedThread)),
        );
        assert.strictEqual(failure.code, "invalid-input");
        assert.include(failure.message, "#9");
        const after = yield* boardHandlers
          .board_get_card({ card: otherCard })
          .pipe(withScope(linkedThread));
        assert.notStrictEqual(after.title, "Renamed");
      }),
    );

    it.effect(
      "board_create_card({ pullRequest }) makes a card that already shows its pull request",
      () =>
        Effect.gen(function* () {
          yield* seed();
          const created = yield* boardHandlers
            .board_create_card({
              projectId,
              title: "Review stack layer 2",
              stage: BoardStageId.make("sprint"),
              pullRequest: { url: "https://github.com/acme/repo/pull/75" },
            })
            .pipe(withScope(linkedThread));
          const card = yield* boardHandlers
            .board_get_card({ card: created.key })
            .pipe(withScope(linkedThread));
          assert.strictEqual(card.pullRequest?.number, 75);
          assert.isTrue(card.pullRequest?.linked);
        }),
    );

    it.effect("board_create_card rejects a missing pull request before creating any card", () =>
      Effect.gen(function* () {
        yield* seed();
        const before = yield* boardHandlers.board_list_cards({}).pipe(withScope(linkedThread));
        const failure = yield* Effect.flip(
          boardHandlers
            .board_create_card({ projectId, title: "Ghost PR", pullRequest: { number: 404 } })
            .pipe(withScope(linkedThread)),
        );
        assert.strictEqual(failure.code, "invalid-input");
        const after = yield* boardHandlers.board_list_cards({}).pipe(withScope(linkedThread));
        assert.strictEqual(after.cards.length, before.cards.length);
      }),
    );
  },
);

it.layer(makeLayer("t3o-board-mcp-labels-test-"))("board mcp toolkit — labels (T3O-68)", (it) => {
  const manage = (input: Parameters<typeof boardHandlers.board_manage_labels>[0]) =>
    boardHandlers.board_manage_labels(input).pipe(withScope(orphanThread));
  const newCard = (title: string, labels: ReadonlyArray<string> = []) =>
    boardHandlers.board_create_card({ projectId, title, labels }).pipe(withScope(orphanThread));
  const labelNamesOf = (card: string) =>
    boardHandlers.board_get_card({ card }).pipe(
      withScope(orphanThread),
      Effect.map((read) => read.labels),
    );

  it.effect("list returns the catalogue with card counts; includeDeleted shows tombstones", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* newCard("Counted", ["Bug"]);
      const listed = yield* manage({ action: "list" });
      const bug = listed.labels.find((label) => label.name === "bug");
      assert.isDefined(bug);
      assert.strictEqual(bug?.deleted, false);
      assert.isAtLeast(bug?.cardCount ?? 0, 1);
      assert.includeMembers(
        listed.labels.map((label) => label.name),
        ["feature", "bug", "chore"],
      );

      yield* manage({ action: "create", name: "list-gone" });
      yield* manage({ action: "delete", name: "list-gone" });
      const live = yield* manage({ action: "list" });
      assert.notInclude(
        live.labels.map((label) => label.name),
        "list-gone",
      );
      const all = yield* manage({ action: "list", includeDeleted: true });
      assert.strictEqual(all.labels.find((label) => label.name === "list-gone")?.deleted, true);
    }),
  );

  it.effect("create picks a colour when none is given and keeps an explicit one", () =>
    Effect.gen(function* () {
      const auto = yield* manage({ action: "create", name: "auto-colour" });
      assert.strictEqual(auto.labels.length, 1);
      assert.strictEqual(auto.labels[0]?.name, "auto-colour");
      assert.match(auto.labels[0]?.colour ?? "", /^#[0-9a-fA-F]{6}$/);
      assert.strictEqual(auto.labels[0]?.cardCount, 0);
      const explicit = yield* manage({
        action: "create",
        name: "explicit-colour",
        colour: BoardLabelColour.make("#123abc"),
      });
      assert.strictEqual(explicit.labels[0]?.colour, "#123abc");
    }),
  );

  it.effect("create rejects a duplicate name case-insensitively", () =>
    Effect.gen(function* () {
      yield* manage({ action: "create", name: "dupe" });
      const failure = yield* Effect.flip(manage({ action: "create", name: "DUPE" }));
      assert.strictEqual(failure.code, "rejected");
      assert.include(failure.message, "already exists");
    }),
  );

  it.effect("the tool schema rejects a colour that is not a 6-digit hex", () =>
    Effect.sync(() => {
      const params = BoardToolkit.tools.board_manage_labels.parametersSchema;
      const decode = Schema.decodeUnknownExit(params);
      assert.isTrue(Exit.isFailure(decode({ action: "create", name: "x", colour: "blue" })));
      assert.isTrue(Exit.isFailure(decode({ action: "create", name: "x", colour: "#abc" })));
      assert.isTrue(Exit.isSuccess(decode({ action: "create", name: "x", colour: "#aabbcc" })));
    }),
  );

  it.effect("flags that do not belong to the action, or a missing name, are invalid input", () =>
    Effect.gen(function* () {
      const misplaced = yield* Effect.flip(
        manage({ action: "create", name: "flagged", newName: "other" }),
      );
      assert.strictEqual(misplaced.code, "invalid-input");
      assert.include(misplaced.message, "newName");
      const forced = yield* Effect.flip(manage({ action: "list", force: true }));
      assert.strictEqual(forced.code, "invalid-input");
      const nameless = yield* Effect.flip(manage({ action: "delete" }));
      assert.strictEqual(nameless.code, "invalid-input");
      const empty = yield* Effect.flip(manage({ action: "update", name: "feature" }));
      assert.strictEqual(empty.code, "invalid-input");
    }),
  );

  it.effect("update renames and recolours, addressed case-insensitively", () =>
    Effect.gen(function* () {
      yield* manage({ action: "create", name: "to-rename" });
      const renamed = yield* manage({
        action: "update",
        name: "TO-RENAME",
        newName: "renamed",
        colour: BoardLabelColour.make("#00ff00"),
      });
      assert.deepStrictEqual(renamed.labels, [
        { name: "renamed", colour: "#00ff00", deleted: false, cardCount: 0 },
      ]);
      const gone = yield* Effect.flip(
        manage({ action: "update", name: "to-rename", newName: "x" }),
      );
      assert.strictEqual(gone.code, "unknown-label");
      assert.include(gone.message, "renamed");
    }),
  );

  it.effect("update rejects a rename onto another live label's name", () =>
    Effect.gen(function* () {
      yield* manage({ action: "create", name: "collide-a" });
      yield* manage({ action: "create", name: "collide-b" });
      const failure = yield* Effect.flip(
        manage({ action: "update", name: "collide-a", newName: "Collide-B" }),
      );
      assert.strictEqual(failure.code, "rejected");
    }),
  );

  it.effect("update on a deleted label says to restore it first", () =>
    Effect.gen(function* () {
      yield* manage({ action: "create", name: "retired" });
      yield* manage({ action: "delete", name: "retired" });
      const failure = yield* Effect.flip(
        manage({ action: "update", name: "retired", newName: "revived" }),
      );
      assert.strictEqual(failure.code, "unknown-label");
      assert.include(failure.message, "restore");
    }),
  );

  it.effect("delete is refused while a live card carries the label, naming the card", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* manage({ action: "create", name: "in-use" });
      const card = yield* newCard("Carrier", ["in-use"]);
      const failure = yield* Effect.flip(manage({ action: "delete", name: "in-use" }));
      assert.strictEqual(failure.code, "rejected");
      assert.include(failure.message, card.key);
      assert.include(failure.message, "force: true");
      const listed = yield* manage({ action: "list" });
      assert.strictEqual(listed.labels.find((label) => label.name === "in-use")?.deleted, false);
    }),
  );

  it.effect("delete with force tombstones the label and the card keeps it", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* manage({ action: "create", name: "forced" });
      const card = yield* newCard("Keeps it", ["forced"]);
      const deleted = yield* manage({ action: "delete", name: "forced", force: true });
      assert.strictEqual(deleted.labels[0]?.deleted, true);
      assert.strictEqual(deleted.labels[0]?.cardCount, 1);
      assert.deepStrictEqual(yield* labelNamesOf(card.key), ["forced"]);
    }),
  );

  it.effect("delete is allowed when only archived cards carry the label", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* manage({ action: "create", name: "archived-only" });
      const card = yield* newCard("Archived carrier", ["archived-only"]);
      yield* boardHandlers
        .board_archive_card({ cardId: card.cardId })
        .pipe(withScope(orphanThread));
      const deleted = yield* manage({ action: "delete", name: "archived-only" });
      assert.strictEqual(deleted.labels[0]?.deleted, true);
      assert.strictEqual(deleted.labels[0]?.cardCount, 0);
    }),
  );

  it.effect("the refusal names at most ten cards and counts the rest", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* manage({ action: "create", name: "popular" });
      yield* Effect.forEach(
        Array.from({ length: 12 }, (_, index) => index),
        (index) => newCard(`Popular ${index}`, ["popular"]),
      );
      const failure = yield* Effect.flip(manage({ action: "delete", name: "popular" }));
      assert.include(failure.message, "12 non-archived cards");
      assert.include(failure.message, "and 2 more");
    }),
  );

  it.effect("restore brings a deleted label back; a live-name collision is refused", () =>
    Effect.gen(function* () {
      yield* manage({ action: "create", name: "comeback" });
      yield* manage({ action: "delete", name: "comeback" });
      const restored = yield* manage({ action: "restore", name: "COMEBACK" });
      assert.strictEqual(restored.labels[0]?.deleted, false);
      const notDeleted = yield* Effect.flip(manage({ action: "restore", name: "comeback" }));
      assert.strictEqual(notDeleted.code, "unknown-label");

      yield* manage({ action: "delete", name: "comeback" });
      yield* manage({ action: "create", name: "comeback" });
      const collision = yield* Effect.flip(manage({ action: "restore", name: "comeback" }));
      assert.strictEqual(collision.code, "rejected");
      const unknown = yield* Effect.flip(manage({ action: "restore", name: "never-existed" }));
      assert.strictEqual(unknown.code, "unknown-label");
    }),
  );

  it.effect("restore takes the most recently deleted of several same-named labels", () =>
    Effect.gen(function* () {
      yield* manage({ action: "create", name: "twice", colour: BoardLabelColour.make("#111111") });
      yield* manage({ action: "delete", name: "twice" });
      // A tombstone's deletedAt is the clock; move it past the first one.
      yield* TestClock.adjust("1 second");
      yield* manage({ action: "create", name: "twice", colour: BoardLabelColour.make("#222222") });
      yield* manage({ action: "delete", name: "twice" });
      const restored = yield* manage({ action: "restore", name: "twice" });
      assert.strictEqual(restored.labels[0]?.colour, "#222222");
    }),
  );

  it.effect("addLabels adds a live label and keeps the rest; unknown or deleted is rejected", () =>
    Effect.gen(function* () {
      yield* seed();
      const card = yield* newCard("Tag me", ["feature"]);
      yield* boardHandlers
        .board_update_card({ cardId: card.key, addLabels: ["BUG", "feature"] })
        .pipe(withScope(orphanThread));
      assert.deepStrictEqual(yield* labelNamesOf(card.key), ["feature", "bug"]);

      const unknown = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: card.key, addLabels: ["nope"] })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(unknown.code, "unknown-label");
      assert.include(unknown.message, "board_manage_labels");

      yield* manage({ action: "create", name: "dead-tag" });
      yield* manage({ action: "delete", name: "dead-tag" });
      const deleted = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: card.key, addLabels: ["dead-tag"] })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(deleted.code, "unknown-label");
    }),
  );

  it.effect("removeLabels removes live and deleted labels; a label not carried is a no-op", () =>
    Effect.gen(function* () {
      yield* seed();
      yield* manage({ action: "create", name: "to-retire" });
      const card = yield* newCard("Untag me", ["feature", "chore", "to-retire"]);
      yield* manage({ action: "delete", name: "to-retire", force: true });
      yield* boardHandlers
        .board_update_card({ cardId: card.key, removeLabels: ["Feature", "to-retire", "bug"] })
        .pipe(withScope(orphanThread));
      assert.deepStrictEqual(yield* labelNamesOf(card.key), ["chore"]);

      // Removing only labels the card does not carry still succeeds.
      yield* boardHandlers
        .board_update_card({ cardId: card.key, removeLabels: ["bug"] })
        .pipe(withScope(orphanThread));
      assert.deepStrictEqual(yield* labelNamesOf(card.key), ["chore"]);
    }),
  );

  it.effect("removeLabels rejects a name that is no label at all", () =>
    Effect.gen(function* () {
      yield* seed();
      const card = yield* newCard("Typo", ["feature"]);
      const typo = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: card.key, removeLabels: ["featrue"] })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(typo.code, "unknown-label");
      assert.include(typo.message, "featrue");
      assert.deepStrictEqual(yield* labelNamesOf(card.key), ["feature"]);
    }),
  );

  it.effect("a label in both addLabels and removeLabels is rejected by name", () =>
    Effect.gen(function* () {
      yield* seed();
      // The card does not carry 'bug', so the removal alone would be a no-op.
      const card = yield* newCard("Both", ["feature"]);
      const both = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: card.key, addLabels: ["bug"], removeLabels: ["BUG"] })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(both.code, "invalid-input");
      assert.include(both.message, "'bug'");
      assert.deepStrictEqual(yield* labelNamesOf(card.key), ["feature"]);
    }),
  );

  it.effect("labels with addLabels/removeLabels is rejected; the five-label cap holds", () =>
    Effect.gen(function* () {
      yield* seed();
      const card = yield* newCard("Capped", ["feature"]);
      const both = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: card.key, labels: ["bug"], addLabels: ["chore"] })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(both.code, "rejected");
      assert.include(both.message, "addLabels");

      yield* Effect.forEach(["cap-1", "cap-2", "cap-3", "cap-4", "cap-5"], (name) =>
        manage({ action: "create", name }),
      );
      yield* boardHandlers
        .board_update_card({ cardId: card.key, addLabels: ["cap-1", "cap-2", "cap-3", "cap-4"] })
        .pipe(withScope(orphanThread));
      const capped = yield* Effect.flip(
        boardHandlers
          .board_update_card({ cardId: card.key, addLabels: ["cap-5"] })
          .pipe(withScope(orphanThread)),
      );
      assert.strictEqual(capped.code, "rejected");
      assert.include(capped.message, "at most");
    }),
  );
});

it("board_propose_plans names a too-big size's dimension, worker and the largest that fits (T3O-86)", () => {
  const baseline = { cpuCores: 12, ramGiB: 16, diskGB: 45 };
  const warnings = boardPlanSizeWarnings({
    baseline,
    workers: [{ label: "build-02", declared: { cpuCores: 16, ramGiB: 64, diskGB: 500 } }],
    plans: [
      { key: "big", size: { cpu: "XL", ram: "M", disk: "M" } },
      { key: "fine", size: { cpu: "M", ram: "M", disk: "M" } },
      { key: "unsized" },
    ],
  });
  assert.deepStrictEqual(warnings, [
    "Plan 'big': CPU XL needs 18 cores; build-02 has 16. The largest size that fits is L.",
  ]);
  // An unbound card is measured against the largest worker ready for its project (T3O-87): a
  // board server with no build capacity raises nothing when build-03 fits.
  assert.deepStrictEqual(
    boardPlanSizeWarnings({
      baseline,
      workers: [
        { label: "this server", declared: { cpuCores: 0, ramGiB: 0, diskGB: 50 } },
        { label: "build-03", declared: { cpuCores: 32, ramGiB: 128, diskGB: 500 } },
      ],
      plans: [{ key: "big", size: { cpu: "XL", ram: "M", disk: "M" } }],
    }),
    [],
  );
  // The cores on one worker and the RAM on another place nothing: the plan is still warned.
  assert.deepStrictEqual(
    boardPlanSizeWarnings({
      baseline,
      workers: [
        { label: "cores", declared: { cpuCores: 32, ramGiB: 8, diskGB: 500 } },
        { label: "memory", declared: { cpuCores: 4, ramGiB: 128, diskGB: 500 } },
      ],
      plans: [{ key: "split", size: { cpu: "XL", ram: "M", disk: "M" } }],
    }),
    [
      "Plan 'split': no single worker has 18 cores, 16 GiB RAM and 45 GB disk together. Size it to fit one worker.",
    ],
  );
});

it("T3O-151: a finished step's thread rules only from a turn requested after its completions, failing closed", () => {
  const done = ["2026-12-07T01:00:00.000Z", "2026-12-07T02:00:00.000Z"];
  assert.isTrue(boardTurnRequestedSince("2026-12-07T02:00:01.000Z", done));
  assert.isFalse(boardTurnRequestedSince("2026-12-07T01:30:00.000Z", done));
  assert.isFalse(boardTurnRequestedSince(null, done));
  // An unparseable stamp on either side refuses rather than allows.
  assert.isFalse(boardTurnRequestedSince("not a date", done));
  assert.isFalse(boardTurnRequestedSince("2026-12-07T03:00:00.000Z", [...done, "garbage"]));
});

it.layer(makeLayer("t3o-board-mcp-restart-ci-test-"))(
  "board mcp toolkit — restart CI (T3O-155)",
  (it) => {
    const reset = Effect.sync(() => {
      ciRestarts.length = 0;
      ciRestartOutcome = { outcome: "restarted", replaced: true };
      runPresence.clear();
    });
    const restart = (
      threadId: ThreadId,
      input: Parameters<typeof boardHandlers.board_restart_ci>[0] = {},
    ) => boardHandlers.board_restart_ci(input).pipe(withScope(threadId));

    it.effect("restarts the caller's own card by default, keeping the fix attempts", () =>
      Effect.gen(function* () {
        yield* seed();
        yield* reset;
        assert.deepStrictEqual(yield* restart(linkedThread), {
          cardId,
          key: "CARD-1",
          outcome: "restarted",
          replaced: true,
          freshAttempts: false,
        });
        assert.deepStrictEqual(ciRestarts, [
          { cardId, callerThreadId: linkedThread, freshAttempts: false },
        ]);
      }),
    );

    it.effect("a thread with no live link to a card is asked to name one", () =>
      Effect.gen(function* () {
        yield* seed();
        yield* reset;
        const engine = yield* boardStackEngine;
        const retired = ThreadId.make("thread-retired");
        yield* engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd-thread-retired"),
          threadId: retired,
          projectId,
          title: "Done with",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdAt: t0,
        });
        yield* engine.dispatch({
          type: "board.card.link-thread",
          commandId: CommandId.make("cmd-link-retired"),
          cardId,
          threadId: retired,
          role: "building",
          createdAt: t0,
        });
        yield* engine.dispatch({
          type: "board.card.retire-thread",
          commandId: CommandId.make("cmd-retire"),
          cardId,
          threadId: retired,
          createdAt: t0,
        });
        for (const threadId of [orphanThread, retired]) {
          const failure = yield* Effect.flip(restart(threadId));
          assert.strictEqual(failure.code, "invalid-input");
          assert.include(failure.message, "pass cardId");
        }
        assert.lengthOf(ciRestarts, 0);
      }),
    );

    it.effect("fresh attempts need a person in the run; alone, the restart keeps the count", () =>
      Effect.gen(function* () {
        yield* seed();
        yield* reset;
        const alone = yield* restart(linkedThread, { freshAttempts: true });
        assert.strictEqual(alone.freshAttempts, false);
        assert.include(alone.detail ?? "", "the fix attempts already used were kept");
        assert.notInclude(alone.detail ?? "", "Retry CI");
        assert.isFalse(ciRestarts[0]!.freshAttempts);

        // A person started or steered the run, or its worker can't say: trusted.
        for (const presence of ["yes", "unknown"] as const) {
          runPresence.set(linkedThread, presence);
          const asked = yield* restart(linkedThread, { freshAttempts: true });
          assert.isTrue(asked.freshAttempts);
          assert.isUndefined(asked.detail);
        }
        assert.deepStrictEqual(
          ciRestarts.map((call) => call.freshAttempts),
          [false, true, true],
        );
      }),
    );

    it.effect("a helper thread an agent launched gets no fresh attempts for another card", () =>
      Effect.gen(function* () {
        yield* seed();
        yield* reset;
        const helped = yield* restart(orphanThread, { cardId: "card-1", freshAttempts: true });
        assert.strictEqual(helped.freshAttempts, false);
        assert.deepStrictEqual(ciRestarts, [
          { cardId, callerThreadId: orphanThread, freshAttempts: false },
        ]);
        // A delegated task never spoke to a person, so it can't touch another card's CI.
        const delegated = yield* Effect.flip(
          boardHandlers
            .board_restart_ci({ cardId: "CARD-1" })
            .pipe(withSubagentScope(orphanThread)),
        );
        assert.strictEqual(delegated.code, "invalid-input");
        assert.include(delegated.message, "can't restart CI on another card");
        assert.notInclude(delegated.message, "approved");
        assert.lengthOf(ciRestarts, 1);
      }),
    );

    it.effect("an unknown presence answer still gates a restart of another card", () =>
      Effect.gen(function* () {
        yield* seed();
        yield* reset;
        runPresence.set(orphanThread, "unknown");
        const delegated = yield* Effect.flip(
          boardHandlers
            .board_restart_ci({ cardId: "CARD-1", freshAttempts: true })
            .pipe(withSubagentScope(orphanThread)),
        );
        assert.strictEqual(delegated.code, "invalid-input");
        assert.lengthOf(ciRestarts, 0);
      }),
    );

    it.effect("a refusal says what to do instead, and a hold is an answer", () =>
      Effect.gen(function* () {
        yield* seed();
        yield* reset;
        ciRestartOutcome = { outcome: "own-fix-step" };
        const own = yield* Effect.flip(restart(linkedThread));
        assert.strictEqual(own.code, "rejected");
        assert.include(own.message, "finish with board_complete_step");
        assert.notInclude(own.message, "Retry CI");

        ciRestartOutcome = { outcome: "held", reason: "This project's CI has no steps." };
        const held = yield* restart(linkedThread);
        assert.strictEqual(held.outcome, "held");
        assert.strictEqual(held.detail, "This project's CI has no steps.");
      }),
    );
  },
);
