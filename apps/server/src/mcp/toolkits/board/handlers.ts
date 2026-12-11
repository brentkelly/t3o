/**
 * Board MCP handlers. Authorization lives here, not in capability gating: each card-scoped tool
 * resolves the calling thread to its card and rejects an unlinked caller with an actionable
 * message. Every write dispatches a board command; nothing writes a table directly.
 */
import {
  boardCardUsageSummaryFromRows,
  boardCardActualsSummary,
  type BoardCardDetail,
  boardAppendOrderKey,
  boardBuildStepPayloadDefect,
  boardReviewBlockedOutcomeRefusal,
  boardReviewCompletionDefect,
  boardReviewAdjudicationDecisions,
  boardReviewStuckState,
  resolveBoardReviewDisagreements,
  BOARD_STUCK_REVIEW_HINT,
  type BoardReviewCarryRuling,
  parseReviewStepId,
  boardCardEffectivePriority,
  boardCardLiveChildren,
  boardCardPlans,
  boardCardStepCompletions,
  boardCardStepState,
  boardColumnOrderKeys,
  boardLabelCatalogue,
  boardCardLiveDescendants,
  boardStageWithRole,
  boardStepPayloadDefect,
  DEFAULT_BOARD_SETTINGS,
  isBoardMergeStageExecution,
  resolveBoardCardMergeStrategy,
  resolveBoardStageExecution,
  isBoardTerminalStepStatus,
  isBoardParkedStepStatus,
  type BoardCardStepState,
  isBoardPlanReviewRunning,
  boardPlanId,
  BoardCardId,
  CommandId,
  EMPTY_BOARD_STATE,
  resolveBoardCardForThread,
  boardCardBoundWorkerId,
  boardCardEffectiveWorkerId,
  boardCardPlacementTarget,
  unwrapStringifiedBoardStepPayload,
  type BoardCardArchiveCommand,
  type BoardCardCreateCommand,
  type BoardCardCompleteStepCommand,
  type BoardCardDeleteCommand,
  type BoardCardMoveCommand,
  type BoardCardMoveCardsCommand,
  type BoardCardSetGroupSettingsCommand,
  type BoardCardSetAutomationCommand,
  boardWideAutoMergeOn,
  // T3o: the operator inbox for agents (T3O-161).
  activeBoardCardThreadId,
  boardInboxClockPass,
  boardInboxFocusCardIds,
  type BoardThreadStateSource,
  boardAutomationTogglesTurnedOn,
  resolveBoardCardAutomationIn,
  type BoardCardCancelWorkCommand,
  type BoardCardUnarchiveCommand,
  type BoardCardUpdateCommand,
  type BoardCard,
  type BoardPlan,
  type BoardCardPullRequest,
  type BoardCardPullRequestTarget,
  BoardLabelId,
  type BoardLabel,
  type BoardLabelCreateCommand,
  type BoardLabelDeleteCommand,
  type BoardLabelUndeleteCommand,
  type BoardLabelUpdateCommand,
  type BoardPlansProposeCommand,
  type BoardPlanWriteCommand,
  BOARD_SEED_STAGE_IDS,
  type BoardSettings,
  type BoardState,
  unmetBoardCardDependencies,
  boardCardGroupOf,
  boardGroupFlagsTurnedOn,
  boardCardAncestors,
  sortBoardCardDecisions,
  type BoardCardRecordDecisionsCommand,
  type BoardPlanReviewRoundStartedCommand,
  boardNewPhaseBrief,
  boardNewPhasePlan,
  type BoardCommand,
  type ProjectId,
  BOARD_CARD_SIZE_LETTERS,
  BOARD_CARD_SIZE_MULTIPLIERS,
  BOARD_RESOURCE_DIMENSIONS,
  boardCardCapacityView,
  boardResourceProfile,
  boardResourceProfileValue,
  resolveBoardProjectBaseline,
  type BoardCardSize,
  type BoardResourceProfile,
  type BoardWorkerId,
  BOARD_LOCAL_WORKER_ID,
  boardProjectStageConfig,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type { McpThreadInvocationScope } from "../../McpInvocationContext.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  ThreadGateway,
  UNKNOWN_THREAD_STATE,
  type BoardProject,
  type ThreadGatewayShape,
} from "../../../board/ThreadGateway.ts";
import { BoardCapacityClient } from "../../../board/capacity/BoardCapacityClient.ts";
import { BoardWorkers, resolveBoardWorkerRef } from "../../../board/workers/BoardWorkers.ts";
import { BoardEngine, type BoardEngineShape } from "../../../board/BoardEngine.ts";
import { boardPlansProposalProblem } from "../../../board/decider.ts";
import {
  boardCardInboxItemsForServer,
  boardThreadStateSource,
} from "../../../board/boardInboxServer.ts";
import { BoardQueries } from "../../../board/BoardQueries.ts";
import type { BoardDispatchError } from "../../../board/errors.ts";
import type { BoardQueriesShape } from "../../../board/projection.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ServerConfig from "../../../config.ts";
import { boardCardAttachmentManifest } from "../../../board/attachments.ts";
import {
  boardAgentActor,
  stampBoardActivityActor,
  stampBoardActivitySource,
  type BoardActivitySource,
} from "../../../board/activityActors.ts";
import { boardBriefVersion } from "../../../board/briefEdits.ts";
import { createBoardCard, resolveBoardCardKeyPrefix } from "../../../board/createCard.ts";
import { isKeptStepThread, keptPlanningStepId } from "../../../board/planningThreadKeep.ts";
import { applyBoardPlanEdits } from "../../../board/planEdits.ts";
import {
  boardPlanChangeNotifies,
  resolveBoardPlanTarget,
  type BoardPlanTarget,
} from "../../../board/planWriteTarget.ts";
import { stripAttachedFilesFooter } from "../../../board/shareableFiles.ts";
import {
  boardCompletionReopened,
  planReviewInstructions,
  planReviewPolicy,
  planReviewPolicyFingerprint,
  resolveCardPlanReview,
  runningPlanReviewStep,
} from "../../../board/planReview.ts";
import { SupervisorReactor } from "../../../board/supervisorReactor.ts";
import {
  boardGroupIntoNewPlan,
  boardSharedParentPlan,
  boardIndentPlan,
  boardOutdentPlan,
} from "../../../board/groupOperations.ts";
import { BoardRelayInvocation, relayable } from "./relay.ts";
// T3o: plan files reach the builder as card attachments (T3O-138).
import {
  attachSharedFiles,
  boardFileSource,
  scanPlanFiles,
  type PlanFilesScan,
} from "./planFiles.ts";
import { BoardToolError, BoardToolkit } from "./tools.ts";
// T3o: a schedule run's board tools are limited to its own cards (T3O-117).
import { BoardScheduleStore } from "../../../board/schedules/BoardScheduleStore.ts";
import {
  createdCardRefusal,
  findBoardCardRef,
  scheduleThreadPolicy,
} from "../../../board/schedules/scheduleThreadPolicy.ts";

/** How much of an ancestor's brief the context carries: enough to
    plan against, while a deep tree of long briefs stays bounded. */
const ANCESTOR_BRIEF_MAX_CHARS = 6_000;
/** How many decisions per card ride the context, flagged first. */
const CONTEXT_DECISIONS_MAX = 40;

const nonEmpty = (value: string | undefined, fallback: string): string =>
  value !== undefined && value.trim().length > 0 ? value : fallback;

// Byte caps on what a completion writes into the event log / read model /
// every future detail frame (matched to the contracts file's
// bounded-payload stance — label names 64 bytes, shell titles 200).
const BOARD_STEP_PAYLOAD_MAX_BYTES = 16_384;
const BOARD_STEP_SUMMARY_MAX_BYTES = 2_048;
const utf8ByteLength = (value: string): number => new TextEncoder().encode(value).length;

/**
 * Markup from a serialised tool call, found in a summary when the caller's arguments were not
 * parsed into fields. `</summary>` is deliberately not a marker: a summary quoting a `<details>`
 * block legitimately contains it, and a false positive would block a valid completion.
 */
const LEAKED_ARGUMENT_MARKERS = ["<parameter name=", "</parameter>"] as const;

const leaksSerialisedArguments = (summary: string): boolean =>
  LEAKED_ARGUMENT_MARKERS.some((marker) => summary.includes(marker));

const internalError = (cause: { readonly message?: string }): BoardToolError =>
  new BoardToolError({ code: "internal", message: nonEmpty(cause.message, "Board tool failed.") });

/** Map a dispatch failure to an agent-facing tool error: an invariant
    rejection carries the decider's own actionable detail; anything else is an
    internal failure. */
const dispatchError = (error: BoardDispatchError): BoardToolError =>
  error._tag === "BoardCommandInvariantError" ||
  error._tag === "BoardCommandPreviouslyRejectedError"
    ? new BoardToolError({ code: "rejected", message: nonEmpty(error.detail, "Command rejected.") })
    : internalError(error);

interface BoardToolDeps {
  readonly scope: McpThreadInvocationScope;
  readonly boardEngine: BoardEngineShape;
  readonly threads: ThreadGatewayShape;
  readonly board: BoardQueriesShape;
  /** For the brief-attachment manifest's absolute paths. */
  readonly stateDir: string;
  readonly path: Path.Path;
  /** The worker the calling thread runs on: the relay's, else this server. */
  readonly workerId: BoardWorkerId;
}

/** T3o: a card's size, reservation, worker and queue reason, for an agent (T3O-86). */
const boardCardCapacityFor = (board: BoardState, card: BoardCard) => {
  const state = boardCardStepState(board, card.id);
  const queued = state?.status === "queued";
  return boardCardCapacityView({
    resources: card.resources,
    projectResources: boardProjectStageConfig(board, card.projectId)?.resources ?? null,
    workerId: boardCardPlacementTarget(card) ?? boardCardEffectiveWorkerId(card),
    queuedBy: queued ? (state.queuedBy ?? null) : null,
    queuedDetail: queued ? (state.queuedDetail ?? null) : null,
  });
};

const SIZE_UNITS = { cpu: "cores", ram: "GiB", disk: "GB" } as const;
const SIZE_NAMES = { cpu: "CPU", ram: "RAM", disk: "Disk" } as const;

/** T3o: whether a thread's latest turn was requested after every one of its step completions
    (T3O-151). Fails closed: a missing or unparseable stamp on either side counts as not since. */
export function boardTurnRequestedSince(
  turnRequestedAt: string | null,
  completedAt: ReadonlyArray<string>,
): boolean {
  if (turnRequestedAt === null) return false;
  const requested = Date.parse(turnRequestedAt);
  return completedAt.every((at) => requested > Date.parse(at));
}

/**
 * T3o: a planned size no worker the card could run on can take whole: per dimension too big for
 * the largest worker, naming it and the largest size that fits (T3O-86), or else a plan whose
 * dimensions fit only on different workers (T3O-87). The size is still accepted. Empty with no
 * capacity yet.
 */
export function boardPlanSizeWarnings(input: {
  readonly baseline: BoardResourceProfile;
  readonly workers: ReadonlyArray<{
    readonly label: string;
    readonly declared: BoardResourceProfile;
  }>;
  readonly plans: ReadonlyArray<{
    readonly key: string;
    readonly size?: BoardCardSize | undefined;
  }>;
}): ReadonlyArray<string> {
  const warnings: Array<string> = [];
  for (const plan of input.plans) {
    if (plan.size === undefined) continue;
    const profile = boardResourceProfile(input.baseline, plan.size);
    const fitsOn = (declared: BoardResourceProfile) =>
      BOARD_RESOURCE_DIMENSIONS.every(
        (dimension) =>
          boardResourceProfileValue(profile, dimension) <=
          boardResourceProfileValue(declared, dimension),
      );
    if (input.workers.length === 0 || input.workers.some((worker) => fitsOn(worker.declared))) {
      continue;
    }
    const before = warnings.length;
    for (const dimension of BOARD_RESOURCE_DIMENSIONS) {
      const largest = input.workers.reduce<(typeof input.workers)[number] | null>(
        (best, worker) =>
          best === null ||
          boardResourceProfileValue(worker.declared, dimension) >
            boardResourceProfileValue(best.declared, dimension)
            ? worker
            : best,
        null,
      );
      if (largest === null) continue;
      const need = boardResourceProfileValue(profile, dimension);
      const has = boardResourceProfileValue(largest.declared, dimension);
      if (need <= has) continue;
      const base = boardResourceProfileValue(input.baseline, dimension);
      const fit = [...BOARD_CARD_SIZE_LETTERS]
        .reverse()
        .find((letter) => base * BOARD_CARD_SIZE_MULTIPLIERS[letter] <= has);
      warnings.push(
        `Plan '${plan.key}': ${SIZE_NAMES[dimension]} ${plan.size[dimension]} needs ${need} ${SIZE_UNITS[dimension]}; ${largest.label} has ${has}. ${
          fit === undefined
            ? "No size fits: lower the project's baseline."
            : `The largest size that fits is ${fit}.`
        }`,
      );
    }
    // Every dimension fits some worker, but no one worker has them all together.
    if (warnings.length === before) {
      warnings.push(
        `Plan '${plan.key}': no single worker has ${profile.cpuCores} cores, ${profile.ramGiB} GiB RAM and ${profile.diskGB} GB disk together. Size it to fit one worker.`,
      );
    }
  }
  return warnings;
}

/** A card bound to a worker (pinned, or holding a worktree) is measured against that worker; an
    unbound one against every worker ready for its project (T3O-87). */
const planSizeWarnings = Effect.fn("board_propose_plans.sizeWarnings")(function* (
  board: BoardState,
  card: BoardCard,
  plans: ReadonlyArray<{ readonly key: string; readonly size?: BoardCardSize | undefined }>,
) {
  const client = yield* Effect.serviceOption(BoardCapacityClient);
  if (Option.isNone(client)) return [];
  const label = (workerId: BoardWorkerId) =>
    workerId === BOARD_LOCAL_WORKER_ID
      ? "this server"
      : ((board.workers ?? []).find((worker) => worker.id === workerId)?.label ?? workerId);
  const bound = boardCardBoundWorkerId(card);
  let candidates: ReadonlyArray<{
    readonly workerId: BoardWorkerId;
    readonly declared: BoardResourceProfile;
  }>;
  if (bound === null) {
    const supervisor = yield* SupervisorReactor;
    candidates = yield* supervisor.readyWorkerCapacity(card.projectId);
  } else {
    const snapshot = yield* client.value.latest(bound);
    candidates = snapshot === null ? [] : [{ workerId: bound, declared: snapshot.declared }];
  }
  return boardPlanSizeWarnings({
    baseline: resolveBoardProjectBaseline(
      boardProjectStageConfig(board, card.projectId)?.resources ?? null,
    ),
    workers: candidates.map((worker) => ({
      label: label(worker.workerId),
      declared: worker.declared,
    })),
    plans,
  });
});

/** The strategy the card's pull request would merge with now, so an
    agent reading an inherited or board-default card sees the real answer. */
const effectiveMergeStrategy = Effect.fn("board_get_card.effectiveMergeStrategy")(function* (
  board: BoardState,
  card: BoardCard,
) {
  const settings = yield* ServerSettings.ServerSettingsService;
  const boardSettings = yield* settings.getSettings.pipe(
    Effect.map((current) => current.board ?? DEFAULT_BOARD_SETTINGS),
    Effect.mapError(internalError),
  );
  const mergeStage = boardStageWithRole(board, "merge");
  const exec =
    mergeStage === null ? null : resolveBoardStageExecution(boardSettings, mergeStage.stageId);
  return resolveBoardCardMergeStrategy({
    card,
    ancestors: boardCardAncestors(board, card),
    stageStrategy: exec !== null && isBoardMergeStageExecution(exec) ? exec.strategy : null,
  }).strategy;
});

/** Resolve the services every board tool needs. */
const boardToolDeps = Effect.gen(function* () {
  // Every board tool acts for the calling thread's card; `McpToolAccess`
  // has already refused a caller that is not a T3 thread.
  const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
    Effect.flatMap((current) => McpInvocationContext.requireThreadScope(current, "Board tools")),
    Effect.mapError(
      (failure) => new BoardToolError({ code: "rejected", message: failure.message }),
    ),
  );
  const boardEngine = yield* BoardEngine;
  const threads = yield* ThreadGateway;
  const board = yield* BoardQueries;
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  // A call relayed from a worker hands out paths on the worker.
  const relayed = yield* Effect.serviceOption(BoardRelayInvocation);
  return {
    scope,
    boardEngine,
    threads,
    board,
    stateDir: Option.isSome(relayed) ? relayed.value.stateDir : config.stateDir,
    path,
    workerId: Option.isSome(relayed) ? relayed.value.workerId : BOARD_LOCAL_WORKER_ID,
  } satisfies BoardToolDeps;
});

const readBoardState = (deps: BoardToolDeps): Effect.Effect<BoardState> =>
  deps.boardEngine.getReadModel.pipe(Effect.map((model) => model.board ?? EMPTY_BOARD_STATE));

/** The shared key-prefix resolution, as a tool error. */
const resolveCardKeyPrefix = (projectId: ProjectId, projectTitle: string) =>
  resolveBoardCardKeyPrefix(projectId, projectTitle).pipe(Effect.mapError(internalError));

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/** The board's settings, for resolving a card's plan review. */
const readBoardSettings = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  return (yield* settings.getSettings.pipe(Effect.mapError(internalError))).board;
});

/** The card's plan review for a command: present only when it is on, since
    the decider reads an absent one as off. */
const planReviewForCommand = (board: BoardState, card: BoardCard, settings: BoardSettings) => {
  const planReview = resolveCardPlanReview({ board, card, settings });
  return planReview.enabled ? { planReview } : {};
};

/** The instructions of a plan review this command started, or null: the
    review was not started before the call and is after it. Board
    commands are serialised, so nothing else starts one in between. */
const planReviewStartedBy = Effect.fn("BoardToolkit.planReviewStartedBy")(function* (
  deps: BoardToolDeps,
  input: {
    readonly card: BoardCard;
    readonly settings: BoardSettings;
    readonly before: BoardState;
  },
) {
  if (boardCardStepState(input.before, input.card.id)?.planReviewStartedAt !== undefined) {
    return null;
  }
  const after = yield* readBoardState(deps);
  const state = boardCardStepState(after, input.card.id);
  if (state === null || state.planReviewStartedAt === undefined) return null;
  const card = after.cards.find((candidate) => candidate.id === input.card.id) ?? input.card;
  return planReviewInstructions({ board: after, card, settings: input.settings, state });
});

/** Mint a command id (server-dispatched board command, like ws.ts). Yields
    Crypto from context, so callers need only list it as a tool dependency. */
const mintCommandId: Effect.Effect<CommandId, never, SecureRandom.SecureRandom> =
  SecureRandom.SecureRandom.pipe(
    Effect.flatMap((crypto) => crypto.uuidV4()),
    Effect.map((uuid) => CommandId.make(`mcp:board:${uuid}`)),
    Effect.orDie,
  );

const mintUuid: Effect.Effect<string, never, SecureRandom.SecureRandom> =
  SecureRandom.SecureRandom.pipe(
    Effect.flatMap((crypto) => crypto.uuidV4()),
    Effect.orDie,
  );

/** Check a pull request can be linked to a card in `projectId` —
    on the project's repository and known to the forge — or reject the call
    with the reason. Records nothing, so a create can check before it writes. */
const resolveLinkablePullRequest = Effect.fn("BoardToolkit.resolveLinkablePullRequest")(function* (
  projectId: ProjectId,
  target: BoardCardPullRequestTarget,
) {
  const supervisor = yield* SupervisorReactor;
  const resolution = yield* supervisor.resolvePullRequestLink(projectId, target);
  if (resolution.outcome === "refused") {
    return yield* new BoardToolError({ code: "invalid-input", message: resolution.detail });
  }
  return resolution.pullRequest;
});

/** Link `resolved` to the card, or clear its explicit link when null. */
const linkCardPullRequest = Effect.fn("BoardToolkit.linkCardPullRequest")(function* (
  deps: BoardToolDeps,
  card: Pick<BoardCard, "id" | "key">,
  resolved: BoardCardPullRequest | null,
) {
  const supervisor = yield* SupervisorReactor;
  const commandId = yield* mintCommandId;
  stampBoardActivityActor(commandId, agentActor(deps));
  yield* stampActivitySource(deps, { commandId }, [card.id], "details");
  const result = yield* supervisor.linkPullRequest(
    card.id,
    resolved === null ? null : { number: resolved.number },
    resolved === null ? { commandId } : { resolved, commandId },
  );
  if (result.outcome === "refused") {
    return yield* new BoardToolError({ code: "rejected", message: result.detail });
  }
  if (result.outcome === "unknown-card") {
    return yield* new BoardToolError({
      code: "card-not-found",
      message: `Card '${card.key}' no longer exists.`,
    });
  }
});

/** The card the calling thread owns, or an actionable rejection telling the
    agent how to be adopted (unlinked callers get more than a bare error). */
const requireCallerCard = (
  board: BoardState,
  scope: McpThreadInvocationScope,
): Effect.Effect<BoardCard, BoardToolError> => {
  const card = resolveBoardCardForThread(board, scope.thread.threadId);
  return card === null
    ? Effect.fail(
        new BoardToolError({
          code: "thread-not-linked",
          message:
            "This thread is not linked to a board card, so card-scoped tools cannot resolve your card. Ask a human to adopt this thread into a card (from the card's thread area), then retry.",
        }),
      )
    : Effect.succeed(card);
};

/** The card's usage total as the read tools report it (T3O-77). */
const describeUsageSummary = (
  detail: Pick<BoardCardDetail, "usage" | "usageHistoryPartial"> | null,
) => ({
  summary:
    detail === null
      ? null
      : boardCardUsageSummaryFromRows(detail.usage, detail.usageHistoryPartial),
});

/** The total with its rows, for board_get_card. */
const describeUsage = (detail: Pick<BoardCardDetail, "usage" | "usageHistoryPartial"> | null) => ({
  ...describeUsageSummary(detail),
  rows: detail?.usage ?? [],
});

/**
 * A card named by a caller acting on a card other than its own. Resolved here so the caller
 * gets `card-not-found`, and the handler still has the key to answer with after a delete.
 */
const requireTargetCard = (
  board: BoardState,
  cardId: BoardCardId,
): Effect.Effect<BoardCard, BoardToolError> => {
  const card = board.cards.find((candidate) => candidate.id === cardId);
  return card === undefined
    ? Effect.fail(
        new BoardToolError({
          code: "card-not-found",
          message: `No card '${cardId}' on this server. Call board_list_cards (with includeArchived to see the archive) for the ids that exist.`,
        }),
      )
    : Effect.succeed(card);
};

/**
 * Refuse a lifecycle write aimed at the caller's own card. Archive and delete can both reclaim
 * the worktree the calling turn runs in (unarchive does not bring it back), and delete also
 * deletes this thread, so the call could never report its own result.
 */
const refuseOwnCard = (
  board: BoardState,
  scope: McpThreadInvocationScope,
  card: BoardCard,
  consequence: string,
): Effect.Effect<void, BoardToolError> => {
  const own = resolveBoardCardForThread(board, scope.thread.threadId);
  if (own === null || own.id !== card.id) return Effect.void;
  return Effect.fail(
    new BoardToolError({
      code: "invalid-input",
      message: `'${card.key}' is the card you are working on. ${consequence}, so it cannot be done from here: ask a human to do it from the app.`,
    }),
  );
};

/**
 * Refuse a relayed DESTRUCTIVE act on a card that runs on another worker: delete, cancel-work and
 * whole-group archive throw that machine's work away for good. Every other write may name a card
 * on any worker (T3O-114). Calls from this server's own threads are not relayed and pass.
 */
const refuseOtherWorkersDestructive = Effect.fn("BoardToolkit.refuseOtherWorkersDestructive")(
  function* (
    board: BoardState,
    scope: McpThreadInvocationScope,
    card: BoardCard,
    act: string,
  ): Effect.fn.Return<void, BoardToolError> {
    const relayed = yield* Effect.serviceOption(BoardRelayInvocation);
    if (Option.isNone(relayed)) return;
    if (resolveBoardCardForThread(board, scope.thread.threadId)?.id === card.id) return;
    // T3o: only a card placed on another worker is refused; an unplaced card and every group
    // card belong to no worker (T3O-87).
    const target = card.group !== null ? null : boardCardPlacementTarget(card);
    if (target === null || target === relayed.value.workerId) return;
    return yield* new BoardToolError({
      code: "rejected",
      message: `'${card.key}' runs on another worker, and ${act} there can't be done from this one: ask a human to do it from the app.`,
    });
  },
);

/**
 * Refuse a delete aimed at a card another agent is still working on: it force-reclaims the
 * worktree (dirty and unpushed included) and deletes busy threads. Any non-terminal step counts,
 * parked or stalled included. Archive is the way through, and the message points at it.
 */
const refuseLiveWork = (
  board: BoardState,
  card: BoardCard,
): Effect.Effect<void, BoardToolError> => {
  const state = boardCardStepState(board, card.id);
  if (state === null || isBoardTerminalStepStatus(state.status)) return Effect.void;
  return Effect.fail(
    new BoardToolError({
      code: "invalid-input",
      message: `'${card.key}' has work in flight: its ${
        state.stepLabel ?? state.stageLabel ?? state.stepId
      } step is ${state.status}. Deleting it would delete that thread mid-turn and force-remove its worktree, unpushed commits included. Archive it with board_archive_card instead (reversible, and it leaves a dirty checkout alone), or wait for the step to settle.`,
    }),
  );
};

/**
 * Which step a completion applies to: the caller's own LIVE step (the thread match stops a
 * sibling thread settling a run it did not perform; a planning thread kept after leaving Planning
 * owns its abandoned step), else the caller's own SETTLED completion so a retry stays idempotent,
 * else reject. An explicit `stepId` is refused when it names another thread's live step.
 */
const resolveCompletionStepId = (
  board: BoardState,
  card: BoardCard,
  scope: McpThreadInvocationScope,
  stepId: string | undefined,
): Effect.Effect<string, BoardToolError> => {
  const state = boardCardStepState(board, card.id);
  const live = state !== null && !isBoardTerminalStepStatus(state.status) ? state : null;
  const kept = keptPlanningStepId(board, card, scope.thread.threadId);
  const ownCompletions = boardCardStepCompletions(board, card.id).filter(
    (completion) => completion.threadId === scope.thread.threadId,
  );

  const candidate =
    stepId !== undefined
      ? stepId
      : live !== null && live.threadId === scope.thread.threadId
        ? live.stepId
        : (kept ?? ownCompletions[ownCompletions.length - 1]?.stepId);

  if (candidate === undefined) {
    return Effect.fail(
      new BoardToolError({
        code: "invalid-input",
        message: `This thread has no work in progress on card '${card.key}', so there is nothing to complete. If your prompt gave you a stepId, pass it explicitly.`,
      }),
    );
  }

  // Guard the RESOLVED id, not just an explicit one: step ids repeat across stage entries, so a
  // stale thread could resolve to a step a NEW thread is now running and overwrite its live run.
  if (
    live !== null &&
    live.stepId === candidate &&
    live.threadId !== null &&
    live.threadId !== scope.thread.threadId
  ) {
    return Effect.fail(
      new BoardToolError({
        code: "invalid-input",
        message: `Step '${candidate}' on card '${card.key}' is being run by another thread. Complete only the work you were assigned; omit stepId and the board will resolve yours.`,
      }),
    );
  }

  return Effect.succeed(candidate);
};

/** Resolve label NAMES against the live catalogue to ids; an unknown name is
    rejected with the live list: tagging never creates labels. */
const resolveLabelIds = (
  board: BoardState,
  names: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<BoardLabelId>, BoardToolError> => {
  const live = boardLabelCatalogue(board).filter((label) => label.deletedAt === null);
  const ids: BoardLabelId[] = [];
  for (const name of names) {
    const match = live.find((label) => label.name.toLowerCase() === name.toLowerCase());
    if (match === undefined) {
      const catalogue = live.map((label) => label.name).join(", ") || "(none)";
      return Effect.fail(
        new BoardToolError({
          code: "unknown-label",
          message: `No label named '${name}'. Existing labels: ${catalogue}. Create it with board_manage_labels (action 'create') first. Tagging does not create labels.`,
        }),
      );
    }
    ids.push(match.labelId);
  }
  return Effect.succeed(ids);
};

/** The non-archived cards carrying a label. */
const labelCarriers = (board: BoardState, labelId: BoardLabelId): ReadonlyArray<BoardCard> =>
  board.cards.filter((card) => card.archivedAt === null && card.labels.includes(labelId));

/** A catalogue entry as `board_manage_labels` returns it: by name, never id. */
const managedLabel = (board: BoardState, label: BoardLabel) => ({
  name: label.name,
  colour: label.colour,
  deleted: label.deletedAt !== null,
  cardCount: labelCarriers(board, label.labelId).length,
});

const sameLabelName = (label: BoardLabel, name: string): boolean =>
  label.name.toLowerCase() === name.toLowerCase();

const formatLabelNames = (labels: ReadonlyArray<BoardLabel>): string =>
  labels.map((label) => label.name).join(", ") || "(none)";

/**
 * Resolve a `board_manage_labels` target by case-insensitive name. Restore acts on the most
 * recently deleted label of that name; every other action on a live one. A live-only miss that
 * matches a deleted label says so, since the fix is restore rather than a typo.
 */
const resolveManagedLabel = (
  board: BoardState,
  name: string,
  deleted: boolean,
): Effect.Effect<BoardLabel, BoardToolError> => {
  const catalogue = boardLabelCatalogue(board);
  const live = catalogue.filter((label) => label.deletedAt === null);
  const tombstones = catalogue.filter((label) => label.deletedAt !== null);
  if (deleted) {
    // Catalogue order is creation order, so `>=` breaks a deletedAt tie
    // toward the newer label.
    const match = tombstones
      .filter((label) => sameLabelName(label, name))
      .reduce<BoardLabel | undefined>(
        (latest, label) =>
          latest === undefined || (label.deletedAt ?? "") >= (latest.deletedAt ?? "")
            ? label
            : latest,
        undefined,
      );
    if (match !== undefined) return Effect.succeed(match);
    return Effect.fail(
      new BoardToolError({
        code: "unknown-label",
        message: live.some((label) => sameLabelName(label, name))
          ? `Label '${name}' is not deleted, so there is nothing to restore.`
          : `No deleted label named '${name}'. Deleted labels: ${formatLabelNames(tombstones)}.`,
      }),
    );
  }
  const match = live.find((label) => sameLabelName(label, name));
  if (match !== undefined) return Effect.succeed(match);
  return Effect.fail(
    new BoardToolError({
      code: "unknown-label",
      message: tombstones.some((label) => sameLabelName(label, name))
        ? `Label '${name}' is deleted. Restore it with action 'restore' first.`
        : `No label named '${name}'. Existing labels: ${formatLabelNames(live)}.`,
    }),
  );
};

type BoardLabelCommand =
  | BoardLabelCreateCommand
  | BoardLabelUpdateCommand
  | BoardLabelDeleteCommand
  | BoardLabelUndeleteCommand;

/** At most this many carrying cards are named when a delete is refused. */
const LABEL_CARRIERS_NAMED_MAX = 10;

/** The non-deleted projects the caller can target. */
const listProjects = (
  deps: BoardToolDeps,
): Effect.Effect<ReadonlyArray<BoardProject>, BoardToolError> =>
  deps.threads.projects().pipe(
    Effect.map((projects) => projects.filter((project) => !project.deleted)),
    Effect.mapError(internalError),
  );

/** The trailing path segment, so `~/projects/t3o-test` and
    `/home/ai1/projects/t3o-test` both compare as `t3o-test`. */
const workspaceBasename = (value: string): string => {
  const trimmed = value.replace(/[/\\]+$/, "");
  const segments = trimmed.split(/[/\\]/);
  return segments[segments.length - 1] ?? trimmed;
};

/** Available projects as `id — title`, the same "rejected with the live list"
    shape unknown labels use, so an agent that guessed wrong is handed the exact
    ids to retry with. */
const formatProjectList = (projects: ReadonlyArray<BoardProject>): string =>
  projects.map((project) => `${project.id} (${project.title})`).join("; ") || "(none)";

/**
 * The project a card is created in. With no `projectId`, the calling thread's own project. A
 * given one matches as an id, then leniently by title or workspace-root folder name, since agents
 * guess names. Anything unresolvable is rejected with the live project list.
 */
const resolveProjectId = Effect.fn("BoardToolkit.resolveProjectId")(function* (
  deps: BoardToolDeps,
  projects: ReadonlyArray<BoardProject>,
  input: string | undefined,
): Effect.fn.Return<ProjectId, BoardToolError> {
  if (input === undefined) {
    const thread = yield* deps.threads
      .threadState(deps.scope.thread.threadId)
      .pipe(Effect.mapError(internalError));
    const owned =
      thread !== null && thread !== UNKNOWN_THREAD_STATE
        ? projects.find((project) => project.id === thread.projectId)
        : undefined;
    if (owned !== undefined) {
      return owned.id;
    }
    // Either the thread has no project row, or its project was deleted — both
    // leave nothing to default to, so name the projects that CAN be targeted.
    return yield* new BoardToolError({
      code: "invalid-input",
      message: `No project given, and this thread has no active project to default to. Pass projectId (call board_list_projects for the ids). Available projects: ${formatProjectList(projects)}.`,
    });
  }
  const byId = projects.find((project) => project.id === input);
  if (byId !== undefined) {
    return byId.id;
  }
  const lowered = input.toLowerCase();
  const byTitle = projects.filter((project) => project.title.toLowerCase() === lowered);
  if (byTitle.length === 1) {
    return byTitle[0]!.id;
  }
  if (byTitle.length > 1) {
    return yield* new BoardToolError({
      code: "invalid-input",
      message: `'${input}' matches more than one project by title. Pass an id instead. Matching projects: ${formatProjectList(byTitle)}.`,
    });
  }
  // Case-insensitive like the title match above — friendly to a guessed
  // folder name and correct on case-insensitive filesystems (macOS). Two
  // folders differing only in case fall through to the ambiguity branch
  // rather than silently mismatching.
  const inputBasename = workspaceBasename(input).toLowerCase();
  const byPath = projects.filter(
    (project) => workspaceBasename(project.workspaceRoot).toLowerCase() === inputBasename,
  );
  if (byPath.length === 1) {
    return byPath[0]!.id;
  }
  if (byPath.length > 1) {
    return yield* new BoardToolError({
      code: "invalid-input",
      message: `'${input}' matches more than one project by workspace folder. Pass an id instead. Matching projects: ${formatProjectList(byPath)}.`,
    });
  }
  return yield* new BoardToolError({
    code: "invalid-input",
    message: `No project matches '${input}' by id, title, or workspace folder. Available projects: ${formatProjectList(projects)}.`,
  });
});

/**
 * A card named by key or id. An id match wins; otherwise the key is
 * matched case-insensitively, because agents copy keys out of prose. Keys are
 * unique per project prefix, so two projects sharing a prefix could collide —
 * that is reported with both ids rather than guessed between.
 */
const findCardByKeyOrId = (
  board: BoardState,
  value: string,
): Effect.Effect<BoardCard, BoardToolError> => {
  const byId = board.cards.find((card) => card.id === value);
  if (byId !== undefined) return Effect.succeed(byId);
  const lowered = value.toLowerCase();
  const byKey = board.cards.filter((card) => card.key.toLowerCase() === lowered);
  if (byKey.length === 1) return Effect.succeed(byKey[0]!);
  return Effect.fail(
    new BoardToolError(
      byKey.length === 0
        ? {
            code: "card-not-found",
            message: `No card with key or id '${value}'. Call board_list_cards (with includeArchived to see the archive) for the cards that exist.`,
          }
        : {
            code: "invalid-input",
            message: `'${value}' matches more than one card by key; pass an id instead: ${byKey.map((card) => `${card.id} (project ${card.projectId})`).join(", ")}.`,
          },
    ),
  );
};

/** A card's dependencies with keys, titles and whether each is met, by the board's one shared
    gating rule (`unmetBoardCardDependencies`): an archived dependency no longer gates. */
const describeDependencies = (board: BoardState, card: BoardCard) => {
  const unmet = new Set(
    unmetBoardCardDependencies({ board, dependsOn: card.dependsOn, cards: board.cards }),
  );
  return card.dependsOn.map((dependencyId) => {
    const dependency = board.cards.find((candidate) => candidate.id === dependencyId);
    return {
      cardId: dependencyId,
      key: dependency?.key ?? dependencyId,
      title: dependency?.title ?? dependencyId,
      stage: dependency?.stage ?? BOARD_SEED_STAGE_IDS.backlog,
      met: !unmet.has(dependencyId),
    };
  });
};

/** The actor an MCP tool call is recorded as. */
const agentActor = (deps: BoardToolDeps) =>
  boardAgentActor({
    providerInstanceId: deps.scope.thread.providerInstanceId,
    threadId: deps.scope.thread.threadId,
  });

/** The cards a command names, the ones it adopts included; cascades are not named. */
const commandTargetCardIds = (command: BoardCommand): ReadonlyArray<BoardCardId> => {
  const ids = new Set<BoardCardId>();
  if ("cardId" in command && typeof command.cardId === "string") ids.add(command.cardId);
  if ("cardIds" in command) for (const id of command.cardIds) ids.add(id);
  if ("adoptCardIds" in command) for (const id of command.adoptCardIds ?? []) ids.add(id);
  return [...ids];
};

/** The parent a command lands cards under, when that parent is a leaf it turns into a group. */
const convertedParentOf = (
  board: BoardState,
  command: { readonly parentCardId?: BoardCardId | null | undefined },
): BoardCardId | null => {
  if (command.parentCardId === undefined || command.parentCardId === null) return null;
  const parent = board.cards.find((card) => card.id === command.parentCardId);
  return parent !== undefined && boardCardGroupOf(board, parent) === null ? parent.id : null;
};

/**
 * Stamp where a write comes from, so each target card's activity names the source card and,
 * across workers, the source worker (T3O-114). Only a caller with a card, or a schedule run,
 * has a source; a plain chat thread is just the agent.
 */
const stampActivitySource = Effect.fn("BoardToolkit.stampActivitySource")(function* (
  deps: BoardToolDeps,
  command: Pick<BoardCommand, "commandId"> & {
    readonly parentCardId?: BoardCardId | null | undefined;
  },
  named: ReadonlyArray<BoardCardId>,
  editKind: BoardActivitySource["editKind"],
) {
  const board = yield* readBoardState(deps);
  const own = resolveBoardCardForThread(board, deps.scope.thread.threadId);
  if (own === null && !(yield* isScheduleRun(deps.scope.thread.threadId))) return;
  // A leaf that takes its first child is changed too: it becomes a group.
  const converted = convertedParentOf(board, command);
  const targetCardIds =
    converted === null || named.includes(converted) ? named : [...named, converted];
  // An unplaced card, a group and a card not yet created belong to no worker: the board server.
  const workerOf = (id: BoardCardId): BoardWorkerId => {
    const card = board.cards.find((candidate) => candidate.id === id);
    if (card === undefined || card.group !== null) return BOARD_LOCAL_WORKER_ID;
    return boardCardPlacementTarget(card) ?? BOARD_LOCAL_WORKER_ID;
  };
  stampBoardActivitySource(command.commandId, {
    sourceCardId: own?.id ?? null,
    sourceCardKey: own?.key ?? null,
    sourceWorkerId: deps.workerId,
    targetCardIds,
    crossWorkerCardIds: targetCardIds.filter((id) => workerOf(id) !== deps.workerId),
    ...(editKind === undefined ? {} : { editKind }),
  });
});

/**
 * Dispatch a board command stamped with the AGENT actor, which the projector reads back for
 * Activity. The provider instance and thread come from the invocation scope, never tool input,
 * so an agent cannot misreport itself. `editKind` is how a cross-worker write that records no
 * row of its own shows on the target's rail.
 */
const dispatch = Effect.fn("BoardToolkit.dispatch")(function* (
  deps: BoardToolDeps,
  command: BoardCommand,
  editKind?: BoardActivitySource["editKind"],
  /** Cards the command lands on beyond the one it names: a forwarded plan write's child. */
  alsoTargets: ReadonlyArray<BoardCardId> = [],
): Effect.fn.Return<{ readonly sequence: number }, BoardToolError> {
  stampBoardActivityActor(command.commandId, agentActor(deps));
  yield* stampActivitySource(
    deps,
    command,
    [...commandTargetCardIds(command), ...alsoTargets],
    editKind,
  );
  return yield* deps.boardEngine.dispatch(command).pipe(Effect.mapError(dispatchError));
});

/** `approved` is the agent's own word; a run with no human in the loop has
    nobody who could have given it, and a delegated child never spoke to one. */
const refuseUnattendedApproval = Effect.fn("BoardToolkit.refuseUnattendedApproval")(function* (
  deps: BoardToolDeps,
  message: string,
  /** The card the approval is for; a schedule run may approve only on its own cards. */
  card?: BoardCard,
  /** A delegated task's refusal, for a tool that takes no `approved`. */
  subagentMessage = "A delegated task cannot pass approved: true, because it never spoke to the human. Report the change back to the thread that delegated you instead.",
) {
  const schedule = yield* scheduleCaller(deps.scope.thread.threadId);
  if (schedule !== null && (card === undefined || !schedule.cards.has(card.id))) {
    return yield* new BoardToolError({ code: "invalid-input", message });
  }
  if (deps.scope.thread.subagent === true) {
    return yield* new BoardToolError({ code: "invalid-input", message: subagentMessage });
  }
  const board = yield* readBoardState(deps);
  const own = resolveBoardCardForThread(board, deps.scope.thread.threadId);
  const state = own === null ? null : boardCardStepState(board, own.id);
  if (
    state !== null &&
    !state.humanInLoop &&
    !isBoardTerminalStepStatus(state.status) &&
    state.threadId === deps.scope.thread.threadId
  ) {
    return yield* new BoardToolError({ code: "invalid-input", message });
  }
});

/** T3o: the operator's triage (park, promote, focus, snooze) is a person's call (T3O-157). */
const UNATTENDED_TRIAGE_REFUSAL =
  "This run is unattended or delegated, and parking, promoting, focusing or snoozing is the operator's call. Leave it and mention it in your summary for a human to do.";

/**
 * T3o: refuse the operator's triage from a run with no person (T3O-157): everything
 * `refuseUnattendedApproval` refuses, plus a thread that ran an unattended step on the card and has
 * finished it, unless a person took part in its in-flight run. The board's own turn that completed
 * the step has none; a person later driving that thread does.
 */
const refuseUnattendedTriage = Effect.fn("BoardToolkit.refuseUnattendedTriage")(function* (
  deps: BoardToolDeps,
  card: BoardCard,
) {
  yield* refuseUnattendedApproval(deps, UNATTENDED_TRIAGE_REFUSAL, card, UNATTENDED_TRIAGE_REFUSAL);
  const board = yield* readBoardState(deps);
  const threadId = deps.scope.thread.threadId;
  const own = resolveBoardCardForThread(board, threadId);
  if (own === null) return;
  const state = boardCardStepState(board, own.id);
  const liveStep = state !== null && state.threadId === threadId;
  const ranStep = liveStep
    ? !state.humanInLoop
    : (board.stepCompletions ?? []).some(
        (completion) => completion.cardId === own.id && completion.threadId === threadId,
      );
  if (!ranStep) return;
  const person = yield* deps.threads
    .personInCurrentRun(threadId)
    .pipe(Effect.orElseSucceed(() => "unknown" as const));
  if (person !== "yes") {
    return yield* new BoardToolError({ code: "invalid-input", message: UNATTENDED_TRIAGE_REFUSAL });
  }
});

const GROUP_FLAG_LABELS = {
  autoPlan: "Auto-plan",
  autoSignOff: "Auto sign-off",
  autoBuild: "Auto-build",
  autoMerge: "Auto-merge",
} as const;

/** A destructive group flow needs a human's explicit say-so. */
const requireDestructiveApproval = (
  deps: BoardToolDeps,
  approved: boolean | undefined,
  what: string,
) =>
  approved === true
    ? refuseUnattendedApproval(
        deps,
        `This run is unattended, so nobody can confirm this. ${what} cannot be undone; leave it alone and mention it in your summary for a human to do.`,
      )
    : Effect.fail(
        new BoardToolError({
          code: "invalid-input",
          message: `${what} cannot be undone. Describe exactly what will be lost to the user, ask them to confirm it, and once they have, call again with approved: true.`,
        }),
      );

const resolveCardRefs = (board: BoardState, refs: ReadonlyArray<string>) =>
  Effect.forEach(refs, (ref) => findCardByKeyOrId(board, ref));

const regroupRefused = (reason: string) =>
  new BoardToolError({ code: "invalid-input", message: reason });

/** Dispatch one move-cards command and answer with where the cards landed. */
const dispatchMoveCards = Effect.fn("BoardToolkit.dispatchMoveCards")(function* (
  deps: BoardToolDeps,
  input: {
    readonly cardIds: ReadonlyArray<BoardCardId>;
    readonly parentCardId: BoardCardId | null;
    readonly afterCardId?: BoardCardId | undefined;
    readonly beforeCardId?: BoardCardId | undefined;
  },
) {
  const command: BoardCardMoveCardsCommand = {
    type: "board.card.move-cards",
    commandId: yield* mintCommandId,
    cardId: input.cardIds[0]!,
    cardIds: input.cardIds,
    parentCardId: input.parentCardId,
    ...(input.afterCardId === undefined ? {} : { afterCardId: input.afterCardId }),
    ...(input.beforeCardId === undefined ? {} : { beforeCardId: input.beforeCardId }),
    createdAt: yield* nowIso,
  };
  // A move that keeps every card in its group is a reorder, not a regroup.
  const before = yield* readBoardState(deps);
  const reorder = input.cardIds.every(
    (id) =>
      (before.cards.find((card) => card.id === id)?.parentCardId ?? null) === input.parentCardId,
  );
  yield* dispatch(deps, command, reorder ? "moved" : "regrouped");
  const after = yield* readBoardState(deps);
  const parentKey =
    input.parentCardId === null
      ? null
      : (after.cards.find((card) => card.id === input.parentCardId)?.key ?? input.parentCardId);
  return { cardIds: input.cardIds, parentKey };
});

/** The groups a card sits in, nearest first. */
const describeAncestors = (deps: BoardToolDeps, board: BoardState, card: BoardCard) =>
  Effect.forEach(boardCardAncestors(board, card), (ancestor) =>
    Effect.gen(function* () {
      const brief = yield* deps.board.boardCardBrief(ancestor.id);
      const decisions = yield* deps.board.boardCardDecisions(ancestor.id);
      const truncated = brief !== null && brief.length > ANCESTOR_BRIEF_MAX_CHARS;
      return {
        cardId: ancestor.id,
        key: ancestor.key,
        title: ancestor.title,
        brief: truncated ? `${brief.slice(0, ANCESTOR_BRIEF_MAX_CHARS)}…` : brief,
        briefTruncated: truncated,
        plans: boardCardPlans(board, ancestor.id),
        decisions: sortBoardCardDecisions(decisions).slice(0, CONTEXT_DECISIONS_MAX),
      };
    }).pipe(Effect.mapError(internalError)),
  );

/**
 * The plan a card was cut from. Its body is omitted for a split child, whose own plan or brief
 * is current: the parent's stays as approved while forwarded edits change the child (T3O-156).
 */
const describeSourcePlan = (board: BoardState, card: BoardCard) => {
  if (card.sourcePlanId === null) return null;
  const planId = card.sourcePlanId;
  const plan = (board.plans ?? []).find((candidate) => candidate.planId === planId);
  if (plan === undefined) return null;
  return { plan, body: null };
};

/**
 * T3o: attach files for the caller's card (T3O-138). Read where the thread runs, stored on this
 * server. Paths under the thread's own checkout are the repository's, so they are skipped.
 */
const planFilesAttacher = Effect.fn("BoardToolkit.planFilesAttacher")(function* (
  deps: BoardToolDeps,
  card: BoardCard,
) {
  const config = yield* ServerConfig.ServerConfig;
  const state = yield* deps.threads
    .threadState(deps.scope.thread.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  const worktree = state !== null && state !== UNKNOWN_THREAD_STATE ? state.worktreePath : null;
  const checkoutRoot =
    worktree ??
    (yield* deps.threads.project(card.projectId).pipe(
      Effect.map((project) => project?.workspaceRoot ?? null),
      Effect.orElseSucceed(() => null),
    ));
  const source = yield* boardFileSource({
    threadId: String(deps.scope.thread.threadId),
    checkoutRoot,
  });
  const readCard = readBoardState(deps).pipe(
    Effect.map((board) => board.cards.find((candidate) => candidate.id === card.id) ?? null),
  );
  const attach = (paths: ReadonlyArray<string>, mode: "scan" | "explicit") =>
    attachSharedFiles({
      cardId: card.id,
      paths,
      mode,
      source,
      stateDir: config.stateDir,
      readCard,
      dispatch: (command) => dispatch(deps, command),
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("board: plan files were not attached", { cause }).pipe(
          Effect.as({
            attached: [],
            refused: [],
            unreachable:
              "The plan's files could not be attached this time. Re-run board_edit_plan with `edits: []` to retry (or board_attach_files).",
          }),
        ),
      ),
    );
  return { attach, readCard };
});

/**
 * The scan a plan write runs, as the result fields it adds. `holder` is the card whose text is
 * written when it isn't the caller's (a forwarded edit, T3O-156): new files still attach to the
 * caller, which the holder inherits, and earlier ones are looked up from the holder down.
 */
const scanPlanBodies = Effect.fn("BoardToolkit.scanPlanBodies")(function* (
  deps: BoardToolDeps,
  card: BoardCard,
  bodies: ReadonlyArray<string>,
  options?: { readonly onCardKey?: string; readonly holder?: BoardCard },
) {
  const files = yield* planFilesAttacher(deps, card);
  const board = yield* readBoardState(deps);
  const holder = options?.holder;
  return yield* scanPlanFiles({
    bodies,
    onCardKey: options?.onCardKey ?? (holder === undefined ? undefined : card.key),
    attach: (paths) => files.attach(paths, "scan"),
    readCard:
      holder === undefined
        ? files.readCard
        : readBoardState(deps).pipe(
            Effect.map(
              (latest) => latest.cards.find((candidate) => candidate.id === holder.id) ?? null,
            ),
          ),
    ancestors: boardCardAncestors(board, holder ?? card),
  });
});

const planFileFields = (scan: {
  readonly attachedFiles: PlanFilesScan["attachedFiles"];
  readonly fileWarnings: ReadonlyArray<string>;
}) => ({
  ...(scan.attachedFiles.length === 0 ? {} : { attachedFiles: scan.attachedFiles }),
  ...(scan.fileWarnings.length === 0 ? {} : { fileWarnings: scan.fileWarnings }),
});

/** A plain or forwarded `board.plan.write` on the caller's plan id. */
const planWriteCommand = (
  card: BoardCard,
  planId: BoardPlanWriteCommand["planId"],
  body: string,
  commandId: BoardPlanWriteCommand["commandId"],
  createdAt: BoardPlanWriteCommand["createdAt"],
  forwarded?: { readonly expectedUpdatedAt: BoardPlan["updatedAt"] },
): BoardPlanWriteCommand => ({
  type: "board.plan.write",
  commandId,
  cardId: card.id,
  planId,
  body,
  ...(forwarded === undefined
    ? {}
    : { expectedTarget: "plan" as const, expectedUpdatedAt: forwarded.expectedUpdatedAt }),
  createdAt,
});

type ForwardedPlanTarget = Extract<BoardPlanTarget, { readonly kind: "plan" | "brief" }>;

/** T3o: a plan id the caller may write: its own, or one that now stands for a child (T3O-156). */
const requireWritablePlanTarget = Effect.fn("BoardToolkit.requireWritablePlanTarget")(function* (
  board: BoardState,
  card: BoardCard,
  planId: BoardPlanWriteCommand["planId"],
) {
  const target = resolveBoardPlanTarget(board, card.id, planId);
  if (target === null) {
    return yield* new BoardToolError({
      code: "plan-not-found",
      message: `No plan '${planId}' on your card.`,
    });
  }
  if (target.kind === "refused") {
    return yield* new BoardToolError({ code: "rejected", message: target.message });
  }
  return target;
});

/** The text a forwarded plan id stands for: the child's single plan, or its brief. */
const forwardedTargetBody = Effect.fn("BoardToolkit.forwardedTargetBody")(function* (
  deps: BoardToolDeps,
  target: ForwardedPlanTarget,
) {
  if (target.kind === "plan") {
    return (yield* deps.board.boardPlanBody(target.childPlan.planId)) ?? "";
  }
  return (yield* deps.board.boardCardDetail(target.child.id))?.brief ?? "";
}, Effect.mapError(internalError));

/** Why a forwarded change's child agent was not messaged, by what its step is doing. */
const unnotifiedChildNotice = (key: string, state: BoardCardStepState | null): string => {
  if (state === null || isBoardTerminalStepStatus(state.status)) {
    return `${key} has no agent running; its next run reads the updated text.`;
  }
  if (isBoardParkedStepStatus(state.status)) {
    return `${key}'s agent is parked and was not messaged; if it resumes in its current thread it will not see this change unless told. Tell the user, or post the change in its thread.`;
  }
  if (state.threadId === null) {
    return `${key}'s agent has not started yet; it reads the updated text when it does.`;
  }
  return `${key}'s agent is not planning or building, so it was not messaged; post the change in its thread if its current work needs it.`;
};

/** The result fields that tell the editing agent where a forwarded change landed. */
const forwardedNotice = (
  board: BoardState,
  target: ForwardedPlanTarget,
  briefSynced: boolean | null | "unchanged",
) => {
  const key = target.child.key;
  if (briefSynced === "unchanged") {
    return {
      notified: false,
      notice: `${key}'s text already reads like this; nothing was written and its agent was not messaged.`,
    };
  }
  const notified = boardPlanChangeNotifies(board, target.child);
  const state = boardCardStepState(board, target.child.id);
  const parts = [
    `The change is on card ${key}; this card's Plans pane keeps the plan as approved at the split.`,
  ];
  if (briefSynced === false) {
    parts.push(
      `${key}'s brief was left as it is; if it also needs the change, update it with board_update_card.`,
    );
  }
  if (!notified) parts.push(unnotifiedChildNotice(key, state));
  return {
    notified,
    ...(briefSynced === null ? {} : { briefSynced }),
    notice: parts.join(" "),
  };
};

/** T3o: a plan on a split card whose own child is gone; nothing builds from its text (T3O-156). */
const ownPlanNotice = (board: BoardState, plan: BoardPlan): { readonly notice?: string } =>
  boardCardLiveChildren(board, plan.cardId).length === 0
    ? {}
    : {
        notice: `Plan '${plan.title}' has no live card made from it (its child was archived or never created), so nothing builds from this text.`,
      };

/**
 * T3o: write a parent plan's new body onto the child's single plan (T3O-156). The child's
 * brief follows only while it is still the plan's old text; a failed sync never fails the
 * call, because the plan edit has landed and a retry would no longer match.
 */
const writeForwardedPlan = Effect.fn("BoardToolkit.writeForwardedPlan")(function* (
  deps: BoardToolDeps,
  board: BoardState,
  card: BoardCard,
  target: Extract<BoardPlanTarget, { readonly kind: "plan" }>,
  body: string,
) {
  const previousPlan = yield* forwardedTargetBody(deps, target);
  if (previousPlan === body) {
    return {
      forwardedTo: target.child.key,
      target: "plan" as const,
      ...forwardedNotice(board, target, "unchanged"),
    };
  }
  const detail = yield* deps.board
    .boardCardDetail(target.child.id)
    .pipe(Effect.mapError(internalError));
  const previousBrief = detail?.brief ?? null;
  const command = planWriteCommand(
    card,
    target.plan.planId,
    body,
    yield* mintCommandId,
    yield* nowIso,
    { expectedUpdatedAt: target.childPlan.updatedAt },
  );
  yield* dispatch(deps, command, undefined, [target.child.id]);
  const briefMatched =
    previousBrief !== null &&
    stripAttachedFilesFooter(previousBrief).trim() ===
      stripAttachedFilesFooter(previousPlan).trim();
  let briefSynced = false;
  const nextBrief = body.trim();
  if (briefMatched && nextBrief !== "") {
    const update: BoardCardUpdateCommand = {
      type: "board.card.update",
      commandId: yield* mintCommandId,
      cardId: target.child.id,
      brief: nextBrief,
      expectedBriefVersion: boardBriefVersion(previousBrief),
      createdAt: yield* nowIso,
    };
    briefSynced = yield* dispatch(deps, update).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("board: forwarded plan edit left the child's brief", { error }).pipe(
          Effect.as(false),
        ),
      ),
    );
  }
  return {
    forwardedTo: target.child.key,
    target: "plan" as const,
    ...forwardedNotice(board, target, briefSynced),
  };
});

// T3o (T3O-161): the card items as the server derives them, before snoozes and the settle grace.
const serverInboxItems = Effect.fnUntraced(function* (
  deps: BoardToolDeps,
  board: BoardState,
  epoch: string | null,
  acknowledged: ReadonlyArray<{ readonly itemKey: string }>,
) {
  const settings = yield* readBoardSettings;
  const threadByCard = new Map<string, BoardThreadStateSource>();
  const signalByThread = new Map<string, string | null>();
  // As the wait log reads them: only a running step's thread can raise a request or go silent.
  yield* Effect.forEach(
    board.cards,
    (card) =>
      Effect.gen(function* () {
        if (card.archivedAt !== null) return;
        const step = boardCardStepState(board, card.id);
        if (step?.status !== "running") return;
        const threadId = activeBoardCardThreadId(card.threadLinks);
        if (threadId === null) return;
        const state = yield* deps.threads
          .threadState(threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (state !== null && state !== "unknown") {
          threadByCard.set(card.id, boardThreadStateSource(state));
        }
        if (step.stallSince !== undefined && step.threadId !== null) {
          signalByThread.set(
            step.threadId,
            yield* deps.threads.lastSignalAt(step.threadId).pipe(Effect.orElseSucceed(() => null)),
          );
        }
      }),
    { concurrency: 4, discard: true },
  );
  return boardCardInboxItemsForServer({
    board,
    boardWideAutoMerge: boardWideAutoMergeOn(board, settings),
    epoch,
    acknowledged: new Set(acknowledged.map((entry) => entry.itemKey)),
    threadOf: (card) => threadByCard.get(card.id) ?? null,
    silenceOf: (step) => ({
      lastActivityAt: step.threadId === null ? null : (signalByThread.get(step.threadId) ?? null),
      timeoutMs: step.timeoutMs,
    }),
  });
});

const rawBoardHandlers = {
  board_get_card_context: Effect.fn("BoardToolkit.board_get_card_context")(function* () {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    const detail = yield* deps.board.boardCardDetail(card.id).pipe(Effect.mapError(internalError));
    const activity = yield* deps.board
      .boardCardActivity(card.id)
      .pipe(Effect.mapError(internalError));
    // Per-thread todo summaries: what a restarted agent — or a
    // second thread on the same card — actually wanted from the progress notes
    // this replaces.
    const threads = yield* deps.board
      .boardCardThreads(card.id)
      .pipe(Effect.mapError(internalError));
    const dependencies = describeDependencies(board, card);
    // A reviewer reads with fresh eyes: when the caller is the
    // card's live `review@N` step, earlier review-loop steps and their
    // threads are left out. A caller the board cannot place gets it all.
    const liveStep = boardCardStepState(board, card.id);
    const reviewCaller =
      liveStep !== null &&
      !isBoardTerminalStepStatus(liveStep.status) &&
      liveStep.threadId === deps.scope.thread.threadId &&
      parseReviewStepId(liveStep.stepId)?.phase === "review";
    // Link roles name every review-loop thread, including attempts that
    // never recorded a completion; completions cover links since dropped.
    const reviewLoopThreadIds = new Set<string>(
      [
        ...card.threadLinks
          .filter((link) => parseReviewStepId(link.role) !== null)
          .map((link) => link.threadId),
        ...boardCardStepCompletions(board, card.id)
          .filter((completion) => parseReviewStepId(completion.stepId) !== null)
          .map((completion) => completion.threadId),
      ].filter(
        (threadId): threadId is NonNullable<typeof threadId> =>
          threadId !== null && threadId !== deps.scope.thread.threadId,
      ),
    );
    // A running plan review's instructions, so a re-orienting agent
    // picks the review up where it was.
    const settings = yield* readBoardSettings;
    const reviewStep = runningPlanReviewStep({ board, card, settings });
    const planReview = (() => {
      if (reviewStep === null || reviewStep.planReviewDoneAt !== undefined) return null;
      const review = planReviewInstructions({ board, card, settings, state: reviewStep });
      if (review === null || reviewStep.planReviewRound === undefined) return review;
      return { ...review, round: reviewStep.planReviewRound };
    })();
    // A relayed call hands out paths on the worker, so the
    // card's files go there first — staging at spawn misses later ones.
    const relayed = yield* Effect.serviceOption(BoardRelayInvocation);
    // T3o: a split child reads the files its planner attached to the group (T3O-138).
    const fileAncestors = boardCardAncestors(board, card).filter(
      (ancestor) => ancestor.attachments.length > 0,
    );
    if (Option.isSome(relayed)) {
      const config = yield* ServerConfig.ServerConfig;
      // Each card staged with its whole list: staging removes the files a card no longer lists.
      for (const owner of [card, ...fileAncestors]) {
        if (owner.attachments.length === 0) continue;
        const files = boardCardAttachmentManifest({
          path: deps.path,
          stateDir: config.stateDir,
          card: owner,
        }).map((entry) => ({ name: entry.name, path: entry.path }));
        yield* relayed.value.stageCardFiles({ cardId: String(owner.id), files }).pipe(
          Effect.mapError(
            () =>
              new BoardToolError({
                code: "board-unreachable",
                message:
                  "Couldn't copy the card's files to the machine this thread runs on. This is temporary: retry the call.",
              }),
          ),
        );
      }
    }
    return {
      capacity: boardCardCapacityFor(board, card),
      card: reviewCaller
        ? {
            ...card,
            threadLinks: card.threadLinks.filter((link) => !reviewLoopThreadIds.has(link.threadId)),
          }
        : card,
      brief: detail?.brief ?? null,
      briefVersion: boardBriefVersion(detail?.brief ?? null),
      // Pull, not push (K3): every linked thread lists the brief's files
      // with a path it can read; added-later files show on the next call.
      attachments: boardCardAttachmentManifest({
        path: deps.path,
        stateDir: deps.stateDir,
        card,
      }),
      inheritedAttachments: fileAncestors.flatMap((ancestor) =>
        boardCardAttachmentManifest({
          path: deps.path,
          stateDir: deps.stateDir,
          card: ancestor,
        }).map((entry) => ({ ...entry, cardKey: ancestor.key })),
      ),
      dependencies,
      steps: reviewCaller
        ? boardCardStepCompletions(board, card.id).filter(
            (completion) => parseReviewStepId(completion.stepId) === null,
          )
        : boardCardStepCompletions(board, card.id),
      currentStep: (() => {
        // The live step, the half of the orientation contract `steps` never
        // carried. A settled row is not "current": once the work is
        // terminal there is nothing assigned, and reporting it would invite
        // an agent to complete an id the decider will reject.
        const state = boardCardStepState(board, card.id);
        if (state === null || isBoardTerminalStepStatus(state.status)) return null;
        return {
          stepId: state.stepId,
          stepLabel: state.stepLabel,
          stageLabel: state.stageLabel,
          status: state.status,
          attempt: state.attempt,
        };
      })(),
      plans: boardCardPlans(board, card.id),
      activity,
      threads: reviewCaller
        ? threads.filter((entry) => !reviewLoopThreadIds.has(entry.threadId))
        : threads,
      ancestors: yield* describeAncestors(deps, board, card),
      sourcePlan: describeSourcePlan(board, card),
      decisions: sortBoardCardDecisions(detail?.decisions ?? []).slice(0, CONTEXT_DECISIONS_MAX),
      ...(planReview === null ? {} : { planReview }),
      usage: describeUsageSummary(detail),
    };
  }),

  board_complete_step: Effect.fn("BoardToolkit.board_complete_step")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    // Scoped to the CALLING THREAD, not just the card: once the card has moved on, a late retry
    // is rejected instead of completing the next stage's step.
    const stepId = yield* resolveCompletionStepId(board, card, deps.scope, input.stepId);
    const settings = yield* readBoardSettings;
    // Idempotency is decided in the decider (re-emit the first outcome); the
    // pre-read here is only to tell the agent its retry was a no-op.
    const existing = boardCardStepCompletions(board, card.id).find(
      (completion) => completion.stepId === stepId,
    );
    // ...except on the recovery-retry path: the decider supersedes a non-succeeded completion
    // while the same step is live again, so mirror it to avoid replying "already completed".
    const liveState = boardCardStepState(board, card.id);
    const liveMatch =
      liveState !== null &&
      liveState.stepId === stepId &&
      !isBoardTerminalStepStatus(liveState.status);
    // The decider's matching rule for a planning thread kept past its stage: it may still
    // record its own abandoned step.
    const keptMatch = isKeptStepThread(board, card, stepId, deps.scope.thread.threadId);
    const supersedes =
      (existing !== undefined && existing.outcome !== "succeeded" && (liveMatch || keptMatch)) ||
      (input.outcome === "succeeded" && liveMatch && boardCompletionReopened(existing, liveState));
    // A `succeeded` record with an unreadable payload is repaired, not re-emitted. Mirrors the
    // decider so the reply is right; only a valid completion may repair (checked below).
    const repairs =
      existing !== undefined &&
      existing.outcome === "succeeded" &&
      boardStepPayloadDefect({ stepId, payload: existing.payload }) !== null;
    // The decider's rule for "this call may record something". Every other call is an
    // idempotent no-op, so the checks below are scoped to it, which also orders the errors.
    const recordable = liveMatch || keptMatch || repairs;
    // T3o: who settles a review disagreement on this card's project (T3O-151).
    const disagreements = resolveBoardReviewDisagreements(settings, board, card.projectId);
    // Stored verbatim as opaque JSON. An agent that stringified the payload itself would be
    // wrapped twice, so one level comes off first and storage stays canonical.
    const structured =
      input.payload === undefined ? undefined : unwrapStringifiedBoardStepPayload(input.payload);
    // @effect-diagnostics-next-line globalJsonInEffect:off
    const payload = structured === undefined ? null : JSON.stringify(structured);
    // Checked BEFORE the caps: a summary carrying the whole payload is over the summary cap,
    // and "shorten your prose" cannot fix bytes that are in the wrong field.
    if (recordable && payload === null && leaksSerialisedArguments(input.summary)) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message:
          "The summary contains serialised tool-call markup and no payload argument arrived, so the payload was folded into the summary rather than passed as its own field. Send the prose as `summary` and the structured result as the separate `payload` argument, then complete the step again.",
      });
    }
    // The completion lives in the event log and every card detail frame for the card's
    // lifetime, so both sizes are capped with an actionable reject naming the field.
    if (payload !== null && utf8ByteLength(payload) > BOARD_STEP_PAYLOAD_MAX_BYTES) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message: `The payload serialises to ${utf8ByteLength(payload)} bytes, over the ${BOARD_STEP_PAYLOAD_MAX_BYTES}-byte cap. Keep the structured payload small (ids, verdicts, findings) and put prose in the summary.`,
      });
    }
    if (utf8ByteLength(input.summary) > BOARD_STEP_SUMMARY_MAX_BYTES) {
      return yield* new BoardToolError({
        code: "invalid-input",
        // An oversized summary with no payload beside it is the leak's other
        // shape — the markers may be gone, but a summary this big on a call
        // that reported no structured result usually swallowed one.
        message: `The summary is ${utf8ByteLength(input.summary)} bytes, over the ${BOARD_STEP_SUMMARY_MAX_BYTES}-byte cap. Summarise in a few sentences; details belong in the payload.${payload === null ? " No payload argument arrived with it: if this summary contains one, resend it as the separate `payload` argument rather than shortening it away." : ""}`,
      });
    }
    // Triage and adjudication never park for a human: triage fixes
    // or rejects, and only the adjudicator escalates, per finding.
    if (recordable && input.outcome === "blocked") {
      const refusal = boardReviewBlockedOutcomeRefusal(stepId, disagreements);
      if (refusal !== null) {
        return yield* new BoardToolError({ code: "invalid-input", message: refusal });
      }
    }
    // Refused HERE, not in the decider: a recorded unreadable success would halt the review
    // loop `unreadable` for good. The step stays live for the agent's retry.
    if (recordable && input.outcome === "succeeded") {
      const defect = boardStepPayloadDefect({ stepId, payload });
      if (defect !== null) {
        return yield* new BoardToolError({ code: "invalid-input", message: defect });
      }
      // The round's own rules on a new review-loop write: every
      // listed finding answered, a human's must-fix never rejected, and the
      // adjudicator's `anotherRound` stated. Never in the decider, which
      // also judges records written before these rules.
      const roundDefect = boardReviewCompletionDefect({
        stepId,
        payload,
        completions: boardCardStepCompletions(board, card.id),
        carriedFindings: card.reviewOverrides?.carriedFindings ?? {},
        roundModes: card.reviewOverrides?.roundModes ?? {},
        disagreements,
      });
      if (roundDefect !== null) {
        return yield* new BoardToolError({ code: "invalid-input", message: roundDefect });
      }
      // The build-role stage's step (its id is the stage id) owes the
      // structured summary the Summary pane renders. Checked here
      // only — never in the decider — so builds recorded before the
      // contract keep their null payloads without reading as repairable.
      if (boardStageWithRole(board, "build")?.stageId === stepId) {
        const buildDefect = boardBuildStepPayloadDefect(payload);
        if (buildDefect !== null) {
          return yield* new BoardToolError({ code: "invalid-input", message: buildDefect });
        }
      }
    }
    const command: BoardCardCompleteStepCommand = {
      type: "board.card.complete-step",
      commandId: yield* mintCommandId,
      cardId: card.id,
      stepId,
      outcome: input.outcome,
      summary: input.summary,
      payload,
      threadId: deps.scope.thread.threadId,
      ...planReviewForCommand(board, card, settings),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command);
    // Plan review held the completion back: nothing was recorded.
    // A plain reply, not an error, so the agent runs the review rather than
    // reaching for a blocked or failed outcome.
    const planReview = yield* planReviewStartedBy(deps, {
      card,
      settings,
      before: board,
    });
    if (planReview !== null) {
      return {
        stepId,
        outcome: input.outcome,
        alreadyCompleted: false,
        completed: false,
        planReview,
        message:
          "Not recorded yet: plan review is on for this card. Run it as the instructions in planReview say, then call board_complete_step again.",
      };
    }
    const replaced = supersedes || repairs;
    // T3o: the adjudicator's calls that used to reach a human go on the decision log, written
    // once when a readable success first lands; a failure never fails the recorded completion.
    const firstReadableSuccess = existing?.outcome !== "succeeded" || repairs;
    if (
      disagreements === "adjudicator" &&
      input.outcome === "succeeded" &&
      recordable &&
      (existing === undefined || replaced) &&
      firstReadableSuccess
    ) {
      yield* logAdjudicationDecisions(deps, { card, stepId, payload, board });
    }
    const alreadyCompleted = existing !== undefined && !replaced;
    return {
      stepId,
      outcome: replaced ? input.outcome : (existing?.outcome ?? input.outcome),
      alreadyCompleted,
      ...(alreadyCompleted && parseReviewStepId(stepId) !== null
        ? yield* stuckReviewHint(deps, card.id)
        : {}),
    };
  }),

  board_get_card: Effect.fn("BoardToolkit.board_get_card")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* findCardByKeyOrId(board, input.card);
    const detail = yield* deps.board.boardCardDetail(card.id).pipe(Effect.mapError(internalError));
    const brief = detail?.brief ?? null;
    const catalogue = boardLabelCatalogue(board);
    const parent =
      card.parentCardId === null
        ? undefined
        : board.cards.find((candidate) => candidate.id === card.parentCardId);
    return {
      cardId: card.id,
      key: card.key,
      projectId: card.projectId,
      title: card.title,
      stage: card.stage,
      capacity: boardCardCapacityFor(board, card),
      labels: card.labels.flatMap((labelId) => {
        const label = catalogue.find((candidate) => candidate.labelId === labelId);
        return label === undefined ? [] : [label.name];
      }),
      blocked: card.blocked,
      archived: card.archivedAt !== null,
      parent:
        parent === undefined ? null : { cardId: parent.id, key: parent.key, title: parent.title },
      baseBranch: card.baseBranch,
      mergeStrategy: card.mergeStrategy,
      effectiveMergeStrategy: yield* effectiveMergeStrategy(board, card),
      priority: boardCardEffectivePriority(card),
      brief,
      briefVersion: boardBriefVersion(brief),
      dependencies: describeDependencies(board, card),
      plans: detail?.plans ?? [],
      pullRequest:
        card.pullRequest === null
          ? null
          : {
              number: card.pullRequest.number,
              url: card.pullRequest.url,
              state: card.pullRequest.state,
              title: card.pullRequest.title,
              isDraft: card.pullRequest.isDraft === true,
              linked: card.pullRequest.linked === true,
            },
      pullRequestHistory: card.pullRequestHistory.map((entry) => ({
        number: entry.number,
        state: entry.state,
      })),
      usage: describeUsage(detail),
      ...(() => {
        const actuals = boardCardActualsSummary(detail?.actuals ?? []);
        return actuals === null ? {} : { actuals };
      })(),
    };
  }),

  board_list_projects: Effect.fn("BoardToolkit.board_list_projects")(function* () {
    const deps = yield* boardToolDeps;
    const projects = yield* listProjects(deps);
    return {
      projects: projects.map((project) => ({
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      })),
    };
  }),

  board_list_cards: Effect.fn("BoardToolkit.board_list_cards")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const text = input.text?.toLowerCase();
    const cards = board.cards
      // Archived cards are off the board, so they stay out by default — but
      // an agent that may unarchive or delete one needs a way to see it
      //, and `board_get_card_context` only ever resolves its own.
      .filter((card) => input.includeArchived === true || card.archivedAt === null)
      .filter((card) => input.projectId === undefined || card.projectId === input.projectId)
      .filter((card) => input.stage === undefined || card.stage === input.stage)
      .filter((card) => input.key === undefined || card.key === input.key)
      .filter((card) => text === undefined || card.title.toLowerCase().includes(text))
      .map((card) => ({
        cardId: card.id,
        key: card.key,
        projectId: card.projectId,
        title: card.title,
        stage: card.stage,
        blocked: card.blocked,
        archived: card.archivedAt !== null,
        priority: boardCardEffectivePriority(card),
        dependsOn: card.dependsOn.map((dependencyId) => ({
          cardId: dependencyId,
          key: board.cards.find((candidate) => candidate.id === dependencyId)?.key ?? dependencyId,
        })),
      }));
    return { cards };
  }),

  board_create_card: Effect.fn("BoardToolkit.board_create_card")(function* (input) {
    const deps = yield* boardToolDeps;
    // One project read for the whole create: project resolution and the
    // key-prefix title both read from it.
    const projects = yield* listProjects(deps);
    // Resolve the target project first (t3o: omitted → this thread's project;
    // a title or workspace folder → its id), so a card never dispatches
    // against a phantom project and an unresolvable target is rejected up
    // front with the live project list.
    const projectId = yield* resolveProjectId(deps, projects, input.projectId);
    const projectTitle = projects.find((project) => project.id === projectId)?.title ?? "";
    const board = yield* readBoardState(deps);
    const labels = yield* resolveLabelIds(board, input.labels ?? []);
    // Pre-validate dependencies for the friendlier tool-shaped message; the
    // decider re-checks existence inside the one atomic create below.
    const dependsOn = input.dependsOn ?? [];
    for (const dependencyId of dependsOn) {
      if (!board.cards.some((card) => card.id === dependencyId)) {
        return yield* new BoardToolError({
          code: "invalid-input",
          message: `Dependency '${dependencyId}' does not exist; create it (or drop it) before adding it as a dependency.`,
        });
      }
    }
    // Checked before the card exists, so a pull request that is
    // missing or on another repository rejects the call with no card left
    // behind to clean up.
    const pullRequest =
      input.pullRequest === undefined
        ? null
        : yield* resolveLinkablePullRequest(projectId, input.pullRequest);
    const parent =
      input.parentCardId === undefined
        ? undefined
        : yield* findCardByKeyOrId(board, input.parentCardId);
    const cardId = BoardCardId.make(yield* mintUuid);
    // ONE atomic command: the create command carries `brief` and `dependsOn`
    // natively, so the card lands whole — no follow-up update whose
    // rejection or a mid-write crash could strand a half-built card while
    // the tool reports an error (inviting a retry that mints a duplicate).
    const commandId = yield* mintCommandId;
    yield* stampActivitySource(
      deps,
      { commandId, parentCardId: parent?.id },
      [cardId],
      parent === undefined ? undefined : "regrouped",
    );
    yield* createBoardCard({
      engine: deps.boardEngine,
      actor: agentActor(deps),
      projectTitle,
      create: {
        commandId,
        cardId,
        projectId,
        title: input.title,
        ...(input.brief === undefined ? {} : { brief: input.brief }),
        ...(dependsOn.length > 0 ? { dependsOn } : {}),
        labels,
        // No default here: the decider picks it, and it alone sees whether
        // the parent group has started.
        ...(input.stage === undefined ? {} : { stage: input.stage }),
        ...(parent === undefined ? {} : { parentCardId: parent.id }),
        // No `orderKey`: the decider places the card at the bottom of the
        // stage's column, which is the only place that can see the
        // whole board — this tool's read model is filtered to one project.
        ...(input.mergeStrategy === undefined ? {} : { mergeStrategy: input.mergeStrategy }),
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        createdAt: yield* nowIso,
      },
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "ServerSettingsError" ? internalError(error) : dispatchError(error),
      ),
    );
    // Read back the allocated key.
    const after = yield* readBoardState(deps);
    const created = after.cards.find((card) => card.id === cardId);
    const key = created?.key ?? cardId;
    if (pullRequest !== null) {
      // The card exists now, so a failure here must say so: a retried
      // create would make a second card.
      yield* linkCardPullRequest(deps, { id: cardId, key }, pullRequest).pipe(
        Effect.mapError(
          (error) =>
            new BoardToolError({
              code: error.code,
              message: `Card ${key} was created, but linking pull request #${pullRequest.number} failed: ${error.message} Retry the link with board_update_card on ${key}; do not create the card again.`,
            }),
        ),
      );
    }
    return { cardId, key };
  }),

  board_move_card: Effect.fn("BoardToolkit.board_move_card")(function* (input) {
    const deps = yield* boardToolDeps;
    let board = yield* readBoardState(deps);
    let card = board.cards.find((candidate) => candidate.id === input.cardId);
    // T3o: settle a stuck code review the way a human's ruling does (T3O-151).
    if (input.resolveStuckReview !== undefined) {
      if (input.toStage !== undefined || input.parentCardId !== undefined) {
        return yield* new BoardToolError({
          code: "invalid-input",
          message:
            "resolveStuckReview settles the card's review in place: pass it without toStage or parentCardId.",
        });
      }
      return yield* resolveStuckReview(deps, board, input.cardId, input.resolveStuckReview);
    }
    if (input.toStage === undefined && input.parentCardId === undefined) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message: "Pass toStage, parentCardId, resolveStuckReview, or toStage with parentCardId.",
      });
    }
    // Regrouping first, so a stage move lands in the new group.
    if (input.parentCardId !== undefined) {
      const target = yield* requireTargetCard(board, input.cardId);
      const parent =
        input.parentCardId === null ? null : yield* findCardByKeyOrId(board, input.parentCardId);
      const after =
        input.afterCardId === undefined
          ? undefined
          : yield* findCardByKeyOrId(board, input.afterCardId);
      const before =
        input.beforeCardId === undefined
          ? undefined
          : yield* findCardByKeyOrId(board, input.beforeCardId);
      yield* dispatchMoveCards(deps, {
        cardIds: [target.id],
        parentCardId: parent?.id ?? null,
        afterCardId: after?.id,
        beforeCardId: before?.id,
      });
      if (input.toStage === undefined) {
        const moved = (yield* readBoardState(deps)).cards.find((c) => c.id === target.id);
        return { cardId: target.id, stage: moved?.stage ?? target.stage };
      }
      board = yield* readBoardState(deps);
      // The order key below must come from the new group's column.
      card = board.cards.find((candidate) => candidate.id === target.id);
    }
    const toStage = input.toStage!;
    // A bottom key in the target column, so a cross-stage move lands last. No key for a missing
    // card (the decider rejects it) or for the done-role stage (the decider places it on top).
    const doneStageId = boardStageWithRole(board, "done")?.stageId ?? null;
    const orderKey =
      card === undefined || toStage === doneStageId
        ? undefined
        : boardAppendOrderKey(
            // One key space per stage within the card's board (root or parent's sub-board),
            // archived cards excluded, as every other placement uses.
            boardColumnOrderKeys({
              cards: board.cards,
              stage: toStage,
              parentCardId: card.parentCardId,
            }),
          );
    const command: BoardCardMoveCommand = {
      type: "board.card.move",
      commandId: yield* mintCommandId,
      cardId: input.cardId,
      toStage: toStage,
      orderKey,
      override: input.override,
      // T3o: an agent's backward move disarms the toggle it undoes, so the gate sweep cannot
      // relaunch the card behind it (T3O-113).
      cause: "agent",
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command);
    return { cardId: input.cardId, stage: toStage };
  }),

  board_update_card: Effect.fn("BoardToolkit.board_update_card")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    // The target takes a key as readily as its dependency fields do.
    const target = yield* findCardByKeyOrId(board, input.cardId);
    const cardId = target.id;
    // T3o: a park or promote is a person's call, refused before any field edit lands (T3O-160).
    if (input.park !== undefined) {
      yield* refuseUnattendedTriage(deps, target);
    }
    const labels =
      input.labels === undefined ? undefined : yield* resolveLabelIds(board, input.labels);
    // An added label must be live. A removed one must name a catalogue label (deleted ones
    // included) so a typo is reported, and resolves against the target's own labels.
    const overlap = input.addLabels?.find((name) =>
      input.removeLabels?.some((other) => other.toLowerCase() === name.toLowerCase()),
    );
    if (overlap !== undefined) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message: `Label '${overlap}' is in both addLabels and removeLabels; pass it to only one of them.`,
      });
    }
    const addLabels =
      input.addLabels === undefined ? undefined : yield* resolveLabelIds(board, input.addLabels);
    const catalogue = boardLabelCatalogue(board);
    const unknownRemoval = input.removeLabels?.find(
      (name) => !catalogue.some((label) => sameLabelName(label, name)),
    );
    if (unknownRemoval !== undefined) {
      return yield* new BoardToolError({
        code: "unknown-label",
        message: `No label named '${unknownRemoval}' to remove. Labels: ${formatLabelNames(catalogue)}.`,
      });
    }
    const removeLabels = input.removeLabels?.flatMap((name) =>
      target.labels.filter((id) => {
        const label = catalogue.find((candidate) => candidate.labelId === id);
        return label !== undefined && sameLabelName(label, name);
      }),
    );
    // An added card must exist. A removed one resolves against the target's own dependencies,
    // so a key shared across projects finds the right edge.
    const addDependsOn =
      input.addDependsOn === undefined
        ? undefined
        : yield* Effect.forEach(input.addDependsOn, (value) =>
            findCardByKeyOrId(board, value).pipe(Effect.map((card) => card.id)),
          );
    const removeDependsOn = input.removeDependsOn?.map(
      (value) =>
        target.dependsOn.find(
          (id) =>
            id === value ||
            board.cards.find((card) => card.id === id)?.key.toLowerCase() === value.toLowerCase(),
        ) ?? BoardCardId.make(value),
    );
    // Checked before anything is written, so a bad pull request
    // rejects the whole update rather than half of it.
    const pullRequest =
      input.pullRequest === undefined || input.pullRequest === null
        ? input.pullRequest
        : yield* resolveLinkablePullRequest(target.projectId, input.pullRequest);
    // A call that only links a pull request has no card fields to update,
    // and the decider refuses an update that changes nothing.
    const updatesFields = [
      input.title,
      input.brief,
      input.briefAppend,
      input.briefSection,
      input.labels,
      input.dependsOn,
      input.addDependsOn,
      input.removeDependsOn,
      input.addLabels,
      input.removeLabels,
      input.externalRef,
      input.mergeStrategy,
      input.priority,
      input.planReview,
      input.size,
    ].some((value) => value !== undefined);
    if (updatesFields || (input.pullRequest === undefined && input.park === undefined)) {
      const command: BoardCardUpdateCommand = {
        type: "board.card.update",
        commandId: yield* mintCommandId,
        cardId,
        title: input.title,
        brief: input.brief,
        briefAppend: input.briefAppend,
        briefSection: input.briefSection,
        expectedBriefVersion: input.expectedBriefVersion,
        labels,
        dependsOn: input.dependsOn,
        addDependsOn,
        removeDependsOn,
        addLabels,
        removeLabels,
        externalRef: input.externalRef,
        mergeStrategy: input.mergeStrategy,
        priority: input.priority,
        planReview: input.planReview,
        // T3o: an agent's size edit is the agent's, never a human override (T3O-86).
        ...(input.size === undefined ? {} : { size: input.size, sizeEditor: "agent" as const }),
        createdAt: yield* nowIso,
      };
      yield* dispatch(deps, command, "details");
    }
    // T3o: park or promote the card (T3O-160), after its field edits.
    if (input.park !== undefined) {
      const park = input.park;
      yield* dispatch(
        deps,
        park === null
          ? {
              type: "board.card.promote",
              commandId: yield* mintCommandId,
              cardId,
              createdAt: yield* nowIso,
            }
          : {
              type: "board.card.park",
              commandId: yield* mintCommandId,
              cardId,
              list: park.list,
              ...(park.until === undefined ? {} : { until: park.until }),
              createdAt: yield* nowIso,
            },
      ).pipe(
        // Saved field edits must be named, as for pullRequest below: a retry repeats briefAppend.
        Effect.mapError((error) =>
          updatesFields
            ? new BoardToolError({
                code: error.code,
                message: `The other changes to card ${target.key} were saved, but ${
                  park === null ? "promoting it" : "parking it"
                } failed: ${error.message} Retry with park${
                  pullRequest === undefined ? "" : " and pullRequest"
                } alone; do not repeat the other changes.`,
              })
            : error,
        ),
      );
    }
    if (pullRequest !== undefined) {
      // When the field changes have already landed, a failure here must say
      // so: a retried whole call would apply them twice (briefAppend).
      yield* linkCardPullRequest(deps, target, pullRequest).pipe(
        Effect.mapError((error) =>
          updatesFields
            ? new BoardToolError({
                code: error.code,
                message: `The other changes to card ${target.key} were saved, but ${
                  pullRequest === null
                    ? "clearing its pull request"
                    : `linking pull request #${pullRequest.number}`
                } failed: ${error.message} Retry with pullRequest alone; do not repeat the other changes.`,
              })
            : error,
        ),
      );
    }
    return { cardId };
  }),

  board_indent_cards: Effect.fn("BoardToolkit.board_indent_cards")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const cards = yield* resolveCardRefs(board, input.cardIds);
    const plan = boardIndentPlan(
      board,
      cards.map((card) => card.id),
    );
    if (plan.kind === "refused") return yield* regroupRefused(plan.reason);
    return yield* dispatchMoveCards(deps, plan);
  }),

  board_outdent_cards: Effect.fn("BoardToolkit.board_outdent_cards")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const cards = yield* resolveCardRefs(board, input.cardIds);
    const plan = boardOutdentPlan(
      board,
      cards.map((card) => card.id),
    );
    if (plan.kind === "refused") return yield* regroupRefused(plan.reason);
    return yield* dispatchMoveCards(deps, plan);
  }),

  board_group_cards: Effect.fn("BoardToolkit.board_group_cards")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const cards = yield* resolveCardRefs(board, input.cardIds);
    const plan = boardGroupIntoNewPlan(
      board,
      cards.map((card) => card.id),
    );
    if (plan.kind === "refused") return yield* regroupRefused(plan.reason);
    const first = plan.cards[0]!;
    const projects = yield* listProjects(deps);
    const projectTitle = projects.find((project) => project.id === first.projectId)?.title ?? "";
    const groupCardId = BoardCardId.make(yield* mintUuid);
    const create: BoardCardCreateCommand = {
      type: "board.card.create",
      commandId: yield* mintCommandId,
      cardId: groupCardId,
      projectId: first.projectId,
      title: input.title,
      heading: true,
      ...(plan.parent === null ? {} : { parentCardId: plan.parent.id }),
      // One decision: a refused move creates no heading.
      adoptCardIds: plan.cards.map((card) => card.id),
      keyPrefix: yield* resolveCardKeyPrefix(first.projectId, projectTitle),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, create, "regrouped");
    const after = yield* readBoardState(deps);
    const groupKey = after.cards.find((card) => card.id === groupCardId)?.key ?? groupCardId;
    return { groupCardId, groupKey, cardIds: create.adoptCardIds ?? [] };
  }),

  board_share_parent: Effect.fn("BoardToolkit.board_share_parent")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const started = yield* findCardByKeyOrId(board, input.cardId);
    const cards = yield* resolveCardRefs(board, input.cardIds);
    const plan = boardSharedParentPlan(
      board,
      started.id,
      cards.map((card) => card.id),
    );
    if (plan.kind === "refused") return yield* regroupRefused(plan.reason);
    const projects = yield* listProjects(deps);
    const projectTitle =
      projects.find((project) => project.id === plan.started.projectId)?.title ?? "";
    const groupCardId = BoardCardId.make(yield* mintUuid);
    const create: BoardCardCreateCommand = {
      type: "board.card.create",
      commandId: yield* mintCommandId,
      cardId: groupCardId,
      projectId: plan.started.projectId,
      title: input.title,
      heading: true,
      ...(plan.parentCardId === null ? {} : { parentCardId: plan.parentCardId }),
      adoptCardIds: plan.cardIds,
      keyPrefix: yield* resolveCardKeyPrefix(plan.started.projectId, projectTitle),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, create, "regrouped");
    const after = yield* readBoardState(deps);
    const groupKey = after.cards.find((card) => card.id === groupCardId)?.key ?? groupCardId;
    return { groupCardId, groupKey, cardIds: plan.cardIds };
  }),

  board_new_phase: Effect.fn("BoardToolkit.board_new_phase")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const group = yield* findCardByKeyOrId(board, input.groupCardId);
    const cards = yield* resolveCardRefs(board, input.cardIds);
    const plan = boardNewPhasePlan(
      board,
      group.id,
      cards.map((card) => card.id),
    );
    if (plan.kind === "refused") return yield* regroupRefused(plan.reason);
    const projects = yield* listProjects(deps);
    const projectTitle =
      projects.find((project) => project.id === plan.group.projectId)?.title ?? "";
    const groupCardId = BoardCardId.make(yield* mintUuid);
    const create: BoardCardCreateCommand = {
      type: "board.card.create",
      commandId: yield* mintCommandId,
      cardId: groupCardId,
      projectId: plan.group.projectId,
      title: input.title,
      brief: boardNewPhaseBrief(plan.group),
      heading: true,
      stage: plan.headingStage,
      ...(plan.parentCardId === null ? {} : { parentCardId: plan.parentCardId }),
      adoptCardIds: plan.cardIds,
      adoptStage: plan.cardStage,
      keyPrefix: yield* resolveCardKeyPrefix(plan.group.projectId, projectTitle),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, create, "regrouped");
    const after = yield* readBoardState(deps);
    const groupKey = after.cards.find((card) => card.id === groupCardId)?.key ?? groupCardId;
    return { groupCardId, groupKey, cardIds: plan.cardIds };
  }),

  board_cancel_card_work: Effect.fn("BoardToolkit.board_cancel_card_work")(function* (input) {
    const deps = yield* boardToolDeps;
    yield* requireDestructiveApproval(
      deps,
      input.approved,
      "Cancelling a card's work stops its threads, closes its pull request and deletes its branch, which",
    );
    const board = yield* readBoardState(deps);
    const card = yield* findCardByKeyOrId(board, input.cardId);
    yield* refuseOtherWorkersDestructive(board, deps.scope, card, "cancelling its work");
    yield* refuseOwnCard(
      board,
      deps.scope,
      card,
      "Cancelling its work stops this thread and reclaims the worktree you are running in",
    );
    const cards = yield* resolveCardRefs(board, input.cardIds ?? []);
    const command: BoardCardCancelWorkCommand = {
      type: "board.card.cancel-work",
      commandId: yield* mintCommandId,
      cardId: card.id,
      confirmCardKey: input.confirmCardKey,
      // One decision: a refused move cancels nothing.
      ...(cards.length === 0 ? {} : { adoptCardIds: cards.map((moving) => moving.id) }),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command, cards.length === 0 ? undefined : "regrouped");
    return { cardId: card.id, key: card.key, cardIds: cards.map((moving) => moving.id) };
  }),

  board_set_group_settings: Effect.fn("BoardToolkit.board_set_group_settings")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* findCardByKeyOrId(board, input.cardId);
    // Regrouping is free; only turning a group's Automation flag on stands in for a human,
    // since every card in the group inherits it. Not a group: the decider says so.
    const group = boardCardGroupOf(board, card);
    const turnedOn =
      group === null
        ? []
        : boardGroupFlagsTurnedOn({
            group,
            change: input,
            boardWideAutoMerge: yield* boardWideAutoMergeNow(board),
          });
    if (turnedOn.length > 0) {
      if (input.approved !== true) {
        return yield* new BoardToolError({
          code: "invalid-input",
          message: `This turns the group's ${turnedOn.map((flag) => GROUP_FLAG_LABELS[flag]).join(", ")} on for every card inside it, which stands in for a human approving and starting work. Ask the user to confirm it, and once they have, call again with approved: true.`,
        });
      }
      yield* refuseUnattendedApproval(
        deps,
        "This run is unattended, so nobody can confirm turning a group's automation on. Leave the group as it is and mention the suggestion in your summary for a human to apply.",
        card,
      );
    }
    const command: BoardCardSetGroupSettingsCommand = {
      type: "board.card.set-group-settings",
      commandId: yield* mintCommandId,
      cardId: card.id,
      ...(input.target === undefined ? {} : { target: input.target }),
      ...(input.autoBuild === undefined ? {} : { autoBuild: input.autoBuild }),
      ...(input.autoMerge === undefined ? {} : { autoMerge: input.autoMerge }),
      ...(input.autoPlan === undefined ? {} : { autoPlan: input.autoPlan }),
      ...(input.autoSignOff === undefined ? {} : { autoSignOff: input.autoSignOff }),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command, "automation");
    return { cardId: card.id, key: card.key };
  }),

  board_archive_card: Effect.fn("BoardToolkit.board_archive_card")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireTargetCard(board, input.cardId);
    yield* refuseOwnCard(
      board,
      deps.scope,
      card,
      "Archiving it reclaims the worktree this turn is running in, and unarchiving does not bring it back",
    );
    if (input.confirmCardKey !== undefined) {
      yield* requireDestructiveApproval(
        deps,
        input.approved,
        "Archiving a whole group stops its threads, closes its pull requests and deletes its branches, which",
      );
      for (const descendant of boardCardLiveDescendants(board, card.id)) {
        yield* refuseOtherWorkersDestructive(board, deps.scope, descendant, "archiving its group");
        yield* refuseOwnCard(
          board,
          deps.scope,
          descendant,
          `It is inside '${card.key}', and archiving the group deletes the worktree you are running in`,
        );
      }
    }
    const command: BoardCardArchiveCommand = {
      type: "board.card.archive",
      commandId: yield* mintCommandId,
      cardId: card.id,
      ...(input.confirmCardKey === undefined ? {} : { confirmCardKey: input.confirmCardKey }),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command);
    return { cardId: card.id, key: card.key };
  }),

  board_unarchive_card: Effect.fn("BoardToolkit.board_unarchive_card")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireTargetCard(board, input.cardId);
    const command: BoardCardUnarchiveCommand = {
      type: "board.card.unarchive",
      commandId: yield* mintCommandId,
      cardId: card.id,
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command);
    return { cardId: card.id, key: card.key };
  }),

  board_refresh_worker_accounts: Effect.fn("BoardToolkit.board_refresh_worker_accounts")(
    function* (input) {
      const workers = yield* Effect.serviceOption(BoardWorkers);
      const client = yield* Effect.serviceOption(BoardCapacityClient);
      if (Option.isNone(workers) || Option.isNone(client)) {
        return yield* new BoardToolError({
          code: "internal",
          message: "This server hosts no board workers.",
        });
      }
      const resolved = resolveBoardWorkerRef(yield* workers.value.state, input.workerId);
      if (!resolved.found) {
        return yield* new BoardToolError({ code: "invalid-input", message: resolved.message });
      }
      return yield* client.value.refreshAccounts(resolved.workerId).pipe(
        Effect.mapError(
          (error) =>
            new BoardToolError({
              code: "rejected",
              message: `${resolved.label}: ${error.message}`,
            }),
        ),
      );
    },
  ),

  board_delete_card: Effect.fn("BoardToolkit.board_delete_card")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    // Resolved before the dispatch for the key: after the purge there is no
    // card left to read one off, and "deleted card-4f3a…" is not an answer a
    // human can check.
    const card = yield* requireTargetCard(board, input.cardId);
    yield* refuseOtherWorkersDestructive(board, deps.scope, card, "deleting it");
    yield* refuseOwnCard(
      board,
      deps.scope,
      card,
      "Deleting it would delete this thread and force-reclaim the worktree this turn is running in",
    );
    yield* refuseLiveWork(board, card);
    const command: BoardCardDeleteCommand = {
      type: "board.card.delete",
      commandId: yield* mintCommandId,
      cardId: card.id,
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command);
    return { cardId: card.id, key: card.key };
  }),

  board_manage_labels: Effect.fn("BoardToolkit.board_manage_labels")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    // Flags are checked against the action, so a misplaced one is reported
    // rather than silently ignored (an agent passing force to create would
    // otherwise believe it did something).
    const allowed: Record<typeof input.action, ReadonlyArray<string>> = {
      list: ["includeDeleted"],
      create: ["name", "colour"],
      update: ["name", "newName", "colour"],
      delete: ["name", "force"],
      restore: ["name"],
    };
    const misplaced = (["name", "newName", "colour", "force", "includeDeleted"] as const).filter(
      (field) => input[field] !== undefined && !allowed[input.action].includes(field),
    );
    if (misplaced.length > 0) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message: `action '${input.action}' does not take ${misplaced.join(", ")}.`,
      });
    }
    if (input.action === "list") {
      const labels = boardLabelCatalogue(board).filter(
        (label) => input.includeDeleted === true || label.deletedAt === null,
      );
      return { labels: labels.map((label) => managedLabel(board, label)) };
    }
    const name = input.name;
    if (name === undefined) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message: `action '${input.action}' needs name: the label to ${input.action}.`,
      });
    }

    let command: BoardLabelCommand;
    const commandId = yield* mintCommandId;
    const createdAt = yield* nowIso;
    switch (input.action) {
      case "create": {
        command = {
          type: "board.label.create",
          commandId,
          labelId: BoardLabelId.make(yield* mintUuid),
          name,
          ...(input.colour === undefined ? {} : { colour: input.colour }),
          createdAt,
        };
        break;
      }
      case "update": {
        if (input.newName === undefined && input.colour === undefined) {
          return yield* new BoardToolError({
            code: "invalid-input",
            message: "action 'update' needs newName, colour, or both.",
          });
        }
        const label = yield* resolveManagedLabel(board, name, false);
        command = {
          type: "board.label.update",
          commandId,
          labelId: label.labelId,
          ...(input.newName === undefined ? {} : { name: input.newName }),
          ...(input.colour === undefined ? {} : { colour: input.colour }),
          createdAt,
        };
        break;
      }
      case "delete": {
        const label = yield* resolveManagedLabel(board, name, false);
        // MCP-only guard: the board UI deletes freely, but an agent tidying
        // the catalogue must not silently retire a label people are using.
        const carriers = labelCarriers(board, label.labelId);
        if (input.force !== true && carriers.length > 0) {
          const named = carriers.slice(0, LABEL_CARRIERS_NAMED_MAX).map((card) => card.key);
          const more = carriers.length - named.length;
          return yield* new BoardToolError({
            code: "rejected",
            message: `Label '${label.name}' is on ${carriers.length} non-archived card${carriers.length === 1 ? "" : "s"}: ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}. Remove it from them with board_update_card removeLabels, or pass force: true to delete it anyway (the cards keep it, shown muted).`,
          });
        }
        command = { type: "board.label.delete", commandId, labelId: label.labelId, createdAt };
        break;
      }
      case "restore": {
        const label = yield* resolveManagedLabel(board, name, true);
        command = { type: "board.label.undelete", commandId, labelId: label.labelId, createdAt };
        break;
      }
    }
    yield* dispatch(deps, command);
    // Re-read so an auto-picked colour (create) is what the agent sees.
    const after = yield* readBoardState(deps);
    const written = boardLabelCatalogue(after).find((label) => label.labelId === command.labelId);
    if (written === undefined) {
      return yield* internalError({ message: `Label '${name}' was not found after writing it.` });
    }
    return { labels: [managedLabel(after, written)] };
  }),

  board_propose_plans: Effect.fn("BoardToolkit.board_propose_plans")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    const settings = yield* readBoardSettings;
    // Refuse before the scan, which attaches files a refused proposal would leave behind.
    const problem = boardPlansProposalProblem(board, card, {
      plans: input.plans,
      splitRationale: input.splitRationale ?? null,
    });
    if (problem !== null) return yield* new BoardToolError({ code: "rejected", message: problem });
    const files = yield* scanPlanBodies(
      deps,
      card,
      input.plans.map((plan) => plan.body),
      input.plans.length > 1 ? { onCardKey: card.key } : undefined,
    );
    const command: BoardPlansProposeCommand = {
      type: "board.plans.propose",
      commandId: yield* mintCommandId,
      cardId: card.id,
      plans: input.plans.map((plan, index) => ({
        ...plan,
        body: files.bodies[index] ?? plan.body,
      })),
      // Optional on the tool, explicit on the command: the
      // decider is the one place that decides whether a split needs one.
      splitRationale: input.splitRationale ?? null,
      ...(input.recommendedAutoBuild === undefined
        ? {}
        : { recommendedAutoBuild: input.recommendedAutoBuild }),
      ...(input.recommendedMergeTarget === undefined
        ? {}
        : { recommendedMergeTarget: input.recommendedMergeTarget }),
      ...planReviewForCommand(board, card, settings),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command);
    const planReview = yield* planReviewStartedBy(deps, {
      card,
      settings,
      before: board,
    });
    const sizeWarnings = yield* planSizeWarnings(board, card, input.plans);
    return {
      planIds: input.plans.map((plan) => boardPlanId(card.id, plan.key)),
      ...(planReview === null ? {} : { planReview }),
      ...(sizeWarnings.length === 0 ? {} : { sizeWarnings }),
      ...planFileFields(files),
    };
  }),

  board_get_plan: Effect.fn("BoardToolkit.board_get_plan")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    // The caller's card or a group it sits in: child planning reads
    // its ancestors' plans.
    const readable = new Set([card.id, ...boardCardAncestors(board, card).map((a) => a.id)]);
    const plan = (board.plans ?? []).find(
      (candidate) => candidate.planId === input.planId && readable.has(candidate.cardId),
    );
    if (plan === undefined) {
      return yield* new BoardToolError({
        code: "plan-not-found",
        message: `No plan '${input.planId}' on your card or the groups it sits in.`,
      });
    }
    // T3o: a split plan reads its child's current text, so an edit matches it (T3O-156).
    const target = resolveBoardPlanTarget(board, plan.cardId, plan.planId);
    if (target !== null && (target.kind === "plan" || target.kind === "brief")) {
      const body = yield* forwardedTargetBody(deps, target);
      return { plan, body, forwardedTo: target.child.key, target: target.kind };
    }
    const body = yield* deps.board.boardPlanBody(input.planId).pipe(Effect.mapError(internalError));
    return {
      plan,
      body: body ?? "",
      ...(target?.kind === "refused"
        ? {
            forwardedTo: target.child.key,
            notice: `This is the text approved at the split; ${target.child.key} may have built from a later version. ${target.message}`,
          }
        : ownPlanNotice(board, plan)),
    };
  }),

  board_write_plan: Effect.fn("BoardToolkit.board_write_plan")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    const target = yield* requireWritablePlanTarget(board, card, input.planId);
    if (target.kind === "brief") {
      return yield* new BoardToolError({
        code: "rejected",
        message: `Plan '${input.planId}' became card ${target.child.key}, which still needs planning, so its brief is the plan. A whole-body write could overwrite edits made to that brief since the split; change it with board_edit_plan instead.`,
      });
    }
    const files = yield* scanPlanBodies(
      deps,
      card,
      [input.body],
      target.kind === "own" ? undefined : { holder: target.child },
    );
    const body = files.bodies[0] ?? input.body;
    if (target.kind === "own") {
      yield* dispatch(
        deps,
        planWriteCommand(card, input.planId, body, yield* mintCommandId, yield* nowIso),
      );
      return {
        planId: input.planId,
        ...planFileFields(files),
        ...ownPlanNotice(board, target.plan),
      };
    }
    const forwarded = yield* writeForwardedPlan(deps, board, card, target, body);
    return { planId: input.planId, ...planFileFields(files), ...forwarded };
  }),

  board_edit_plan: Effect.fn("BoardToolkit.board_edit_plan")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    const target = yield* requireWritablePlanTarget(board, card, input.planId);
    const current =
      target.kind === "own"
        ? yield* deps.board.boardPlanBody(input.planId).pipe(Effect.mapError(internalError))
        : yield* forwardedTargetBody(deps, target);
    // T3o: edits never see the generated footer, so a section edit can't cut it (T3O-138).
    // `edits: []` only rescans the cited files.
    const stored = stripAttachedFilesFooter(current ?? "");
    const edited =
      input.edits.length === 0
        ? ({ ok: true, body: stored } as const)
        : applyBoardPlanEdits(stored, input.edits);
    if (!edited.ok) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message:
          target.kind === "own"
            ? edited.message
            : `${edited.message} It is matched against ${target.child.key}'s current text; re-read it with board_get_plan.`,
      });
    }
    const files = yield* scanPlanBodies(
      deps,
      card,
      [edited.body],
      target.kind === "own" ? undefined : { holder: target.child },
    );
    const body = files.bodies[0] ?? edited.body;
    const result: ReturnType<typeof planFileFields> &
      Partial<ReturnType<typeof forwardedNotice>> & {
        readonly planId: typeof input.planId;
        readonly length: number;
        readonly forwardedTo?: string;
        readonly target?: "plan" | "brief";
      } = { planId: input.planId, length: body.length, ...planFileFields(files) };
    if (target.kind === "own") {
      yield* dispatch(
        deps,
        planWriteCommand(card, input.planId, body, yield* mintCommandId, yield* nowIso),
      );
      return { ...result, ...ownPlanNotice(board, target.plan) };
    }
    if (target.kind === "brief") {
      const brief = body.trim();
      if (brief === "") {
        return yield* new BoardToolError({
          code: "invalid-input",
          message: `These edits would empty ${target.child.key}'s brief, which stands in for its plan; keep some text.`,
        });
      }
      if (brief === (current ?? "").trim()) {
        return {
          ...result,
          forwardedTo: target.child.key,
          target: "brief" as const,
          ...forwardedNotice(board, target, "unchanged"),
        };
      }
      const command: BoardCardUpdateCommand = {
        type: "board.card.update",
        commandId: yield* mintCommandId,
        cardId: target.child.id,
        brief,
        expectedBriefVersion: boardBriefVersion(current),
        forwardedFromCardId: card.id,
        createdAt: yield* nowIso,
      };
      yield* dispatch(deps, command);
      return {
        ...result,
        forwardedTo: target.child.key,
        target: "brief" as const,
        ...forwardedNotice(board, target, null),
      };
    }
    const forwarded = yield* writeForwardedPlan(deps, board, card, target, body);
    return { ...result, ...forwarded };
  }),

  board_attach_files: Effect.fn("BoardToolkit.board_attach_files")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    const files = yield* planFilesAttacher(deps, card);
    const result = yield* files.attach(input.paths, "explicit");
    if (result.unreachable !== null) {
      return yield* new BoardToolError({ code: "board-unreachable", message: result.unreachable });
    }
    return {
      attached: result.attached.map(({ name, sourcePath, memberCount }) => ({
        name,
        sourcePath,
        ...(memberCount === undefined ? {} : { memberCount }),
      })),
      refused: result.refused.map(({ path, reason, message }) => ({ path, reason, message })),
    };
  }),

  board_plan_review_round: Effect.fn("BoardToolkit.board_plan_review_round")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    const settings = yield* readBoardSettings;
    if (input.round === undefined && input.finished !== true) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message: "Pass round (the round you are starting) or finished: true.",
      });
    }
    const state = boardCardStepState(board, card.id);
    const policy = state === null ? null : planReviewPolicy({ board, card, settings, state });
    // A review already ended (a round past the target) takes the instructed finished: true
    // as a no-op success rather than refusing it.
    if (
      input.finished === true &&
      state !== null &&
      policy !== null &&
      state.planReviewDoneAt !== undefined &&
      !isBoardTerminalStepStatus(state.status)
    ) {
      return {
        targetRounds: policy.targetRounds,
        continue: false,
        unattended: policy.unattended,
        splitApprovedAfterReview: policy.splitApprovedAfterReview,
      };
    }
    if (state === null || policy === null || !isBoardPlanReviewRunning(state)) {
      return yield* new BoardToolError({
        code: "rejected",
        message:
          "No plan review is running on your card. Summarise the plan and finish as your step's instructions say.",
      });
    }
    const goOn = input.finished !== true && (input.round ?? 0) <= policy.targetRounds;
    const command: BoardPlanReviewRoundStartedCommand = {
      type: "board.plan-review.round-started",
      commandId: yield* mintCommandId,
      cardId: card.id,
      ...(input.round === undefined ? {} : { round: input.round }),
      ...(input.finished === true ? { finished: true as const } : {}),
      // This response delivers the policy, so the reactor need not steer it.
      policySent: planReviewPolicyFingerprint(policy),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command);
    return {
      targetRounds: policy.targetRounds,
      continue: goOn,
      unattended: policy.unattended,
      splitApprovedAfterReview: policy.splitApprovedAfterReview,
    };
  }),

  board_record_decisions: Effect.fn("BoardToolkit.board_record_decisions")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* requireCallerCard(board, deps.scope);
    // The caller's live step names the session, when it is the caller's.
    const state = boardCardStepState(board, card.id);
    const ownStep =
      state !== null &&
      !isBoardTerminalStepStatus(state.status) &&
      state.threadId === deps.scope.thread.threadId
        ? state.stepId
        : null;
    const command: BoardCardRecordDecisionsCommand = {
      type: "board.card.record-decisions",
      commandId: yield* mintCommandId,
      cardId: card.id,
      decisions: input.decisions,
      stepId: ownStep,
      threadId: deps.scope.thread.threadId,
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command);
    return { recorded: input.decisions.length };
  }),

  board_set_automation: Effect.fn("BoardToolkit.board_set_automation")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* findCardByKeyOrId(board, input.cardId);
    const settings = yield* ServerSettings.ServerSettingsService;
    const boardWideAutoMerge = boardWideAutoMergeOn(
      board,
      (yield* settings.getSettings.pipe(Effect.mapError(internalError))).board,
    );
    // Judged on resolved values, so an inherit (null) that picks up a
    // group's "on" needs the same approval as a true.
    const turningOn =
      boardAutomationTogglesTurnedOn({ board, card, change: input, boardWideAutoMerge }).length > 0;
    if (turningOn && input.approved !== true) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message:
          "Turning an Automation toggle on stands in for a human approving and starting work, so it needs a human. Ask the user to confirm they want it for this card, and once they have, call again with approved: true.",
      });
    }
    if (turningOn) {
      yield* refuseUnattendedApproval(
        deps,
        "This run is unattended, so nobody can confirm turning automation on. Leave the card as it is and mention the suggestion in your summary for a human to apply.",
        card,
      );
      // Auto-plan steers the card's planning thread by interrupting it, and
      // an agent never authorises its own card's work.
      yield* refuseOwnCard(
        board,
        deps.scope,
        card,
        "Turning its automation on would authorise your own work and can interrupt this very turn",
      );
    }
    const command: BoardCardSetAutomationCommand = {
      type: "board.card.set-automation",
      commandId: yield* mintCommandId,
      cardId: card.id,
      ...(input.autoPlan === undefined ? {} : { autoPlan: input.autoPlan }),
      ...(input.autoSignOff === undefined ? {} : { autoSignOff: input.autoSignOff }),
      ...(input.autoBuild === undefined ? {} : { autoBuild: input.autoBuild }),
      ...(input.autoMerge === undefined ? {} : { autoMerge: input.autoMerge }),
      createdAt: yield* nowIso,
    };
    yield* dispatch(deps, command, "automation");
    const after = yield* readBoardState(deps);
    const updated = after.cards.find((candidate) => candidate.id === card.id) ?? card;
    const resolved = resolveBoardCardAutomationIn({
      board: after,
      card: updated,
      boardWideAutoMerge,
    });
    const view = (toggle: (typeof resolved)["autoPlan"]) => ({
      value: toggle.value,
      source: toggle.source,
      locked: toggle.locked,
      lockReason: toggle.lockReason,
    });
    return {
      cardId: card.id,
      key: card.key,
      autoPlan: view(resolved.autoPlan),
      autoSignOff: view(resolved.autoSignOff),
      autoBuild: view(resolved.autoBuild),
      autoMerge: view(resolved.autoMerge),
    };
  }),

  // T3o (T3O-155): an agent restarts CI, so a person never has to press Retry CI for it.
  board_restart_ci: Effect.fn("BoardToolkit.board_restart_ci")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const caller = deps.scope.thread.threadId;
    const own = resolveBoardCardForThread(board, caller);
    const card = input.cardId === undefined ? own : yield* findCardByKeyOrId(board, input.cardId);
    if (card === null) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message: "This thread isn't linked to a card; pass cardId.",
      });
    }
    // Fresh attempts lift the cap that brings a person in, so only a person may ask for them.
    // When nobody took part in this run the restart still happens, keeping the count.
    const presence =
      input.freshAttempts === true ? yield* personAskedForRestart(deps, board) : ("no" as const);
    const freshAttempts = presence !== "no";
    // Only a confirmed person lifts the gate on another card: an unknown answer is trusted for
    // fresh attempts, never to touch a card the caller doesn't work.
    if (presence !== "yes" && own?.id !== card.id) {
      yield* refuseUnattendedApproval(
        deps,
        "This run is unattended, so it can't restart CI on another card. Mention it in your summary for a human to do.",
        card,
        "A delegated task can't restart CI on another card, because it never spoke to the human. Report it back to the thread that delegated you instead.",
      );
    }
    const supervisor = yield* SupervisorReactor;
    const result = yield* supervisor.restartCi(card.id, { callerThreadId: caller, freshAttempts });
    const kept =
      input.freshAttempts === true && !freshAttempts
        ? " No person asked for this restart in this run, so the fix attempts already used were kept."
        : "";
    const forgeChecks =
      boardProjectStageConfig(board, card.projectId)?.ci.steps.some(
        (step) => step.kind === "forge-checks",
      ) === true
        ? " CI checks the head you pushed to the pull request."
        : "";
    const answer = (
      outcome: "restarted" | "held" | "waiting-for-room",
      replaced: boolean,
      detail: string,
    ) => {
      const text = `${detail}${kept}${outcome === "restarted" ? forgeChecks : ""}`.trim();
      return {
        cardId: card.id,
        key: card.key,
        outcome,
        replaced,
        freshAttempts,
        ...(text === "" ? {} : { detail: text }),
      };
    };
    switch (result.outcome) {
      case "restarted":
        return answer("restarted", result.replaced, "");
      case "held":
        return answer("held", false, result.reason);
      case "waiting-for-room":
        return answer(
          "waiting-for-room",
          false,
          "CI is waiting for room on the card's worker and starts when there is room.",
        );
      default:
        return yield* new BoardToolError({
          code: result.outcome === "failed" ? "internal" : "rejected",
          message: RESTART_CI_REFUSALS[result.outcome].replace("{key}", card.key),
        });
    }
  }),

  // T3o (T3O-158): agents snooze, bring back or acknowledge an inbox item when a person asks.
  board_inbox_act: Effect.fn("BoardToolkit.board_inbox_act")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const [prefix, ref, type, stageId] = input.itemKey.split(":");
    if (prefix !== "card" || ref === undefined || type === undefined || stageId === undefined) {
      return yield* new BoardToolError({
        code: "invalid-input",
        message:
          "itemKey must be a card item key, card:<cardId>:<type>:<stageId>. Plain threads are triaged in their own thread.",
      });
    }
    const card = yield* findCardByKeyOrId(board, ref);
    yield* refuseUnattendedTriage(deps, card);
    const itemKey = `card:${card.id}:${type}:${stageId}`;
    const createdAt = yield* nowIso;
    const commandId = yield* mintCommandId;
    if (input.action === "snooze") {
      if (input.until === undefined || Number.isNaN(Date.parse(input.until))) {
        return yield* new BoardToolError({
          code: "invalid-input",
          message: "snooze needs `until`, an ISO date-time in the future.",
        });
      }
      // A snooze of an item the inbox does not list would lie in wait for the card's next one.
      const inbox = yield* deps.board.boardInboxShell().pipe(Effect.mapError(internalError));
      const items = yield* serverInboxItems(deps, board, inbox.epoch, inbox.acknowledged);
      const listed = items.find((item) => item.key === itemKey);
      if (listed === undefined) {
        return yield* new BoardToolError({
          code: "rejected",
          message: `${itemKey} is not in the inbox now, so there is nothing to snooze. board_inbox_list lists the live items.`,
        });
      }
      const until = DateTime.formatIso(DateTime.makeUnsafe(Date.parse(input.until)));
      yield* dispatch(deps, {
        type: "board.inbox.snooze",
        commandId,
        itemKey,
        until,
        createdAt,
        ...(listed.waitingSince === null ? {} : { waitingSince: listed.waitingSince }),
      });
      return { itemKey, key: card.key, action: input.action, until };
    }
    if (input.action === "unsnooze") {
      yield* dispatch(deps, { type: "board.inbox.unsnooze", commandId, itemKey, createdAt });
      return { itemKey, key: card.key, action: input.action };
    }
    yield* dispatch(deps, {
      type: "board.inbox.acknowledge",
      commandId,
      itemKeys: [itemKey],
      createdAt,
    });
    return { itemKey, key: card.key, action: input.action };
  }),

  // T3o (T3O-161): the operator inbox as the server derives it, read-only.
  board_inbox_list: Effect.fn("BoardToolkit.board_inbox_list")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const inbox = yield* deps.board.boardInboxShell().pipe(Effect.mapError(internalError));
    const ranked = yield* serverInboxItems(deps, board, inbox.epoch, inbox.acknowledged);
    const clock = boardInboxClockPass(ranked, {
      now: DateTime.toEpochMillis(yield* DateTime.now),
      cardSnoozes: inbox.snoozes,
    });
    const focusIds = boardInboxFocusCardIds(
      board.cards.map((card) => ({ ...card, cardId: card.id })),
    );
    const listed =
      input.limit === undefined ? clock.needsYou : clock.needsYou.slice(0, input.limit);
    return {
      items: listed.map((item) => ({
        itemKey: item.key,
        key: item.cardKey,
        title: item.title,
        type: item.type,
        stage: item.stageId,
        priority: item.priority,
        focus: focusIds.has(item.cardId),
        waitingSince: item.waitingSince,
        detail: item.detail,
      })),
      total: clock.needsYou.length,
      snoozed: clock.snoozed.length,
    };
  }),

  // T3o (T3O-161): set or clear one of the operator's focus cards.
  board_set_focus: Effect.fn("BoardToolkit.board_set_focus")(function* (input) {
    const deps = yield* boardToolDeps;
    const board = yield* readBoardState(deps);
    const card = yield* findCardByKeyOrId(board, input.card);
    yield* refuseUnattendedTriage(deps, card);
    if ((card.focusedAt !== undefined) === input.focus)
      return { key: card.key, focus: input.focus };
    yield* dispatch(deps, {
      type: input.focus ? "board.card.set-focus" : "board.card.clear-focus",
      commandId: yield* mintCommandId,
      cardId: card.id,
      createdAt: yield* nowIso,
    });
    return { key: card.key, focus: input.focus };
  }),
} satisfies Parameters<typeof BoardToolkit.toLayer>[0];

/** Why `board_restart_ci` was refused; each names what to do instead (T3O-155). */
const RESTART_CI_REFUSALS = {
  "unknown-card": "'{key}' no longer exists or is archived, so it has no CI to restart.",
  "not-in-ci":
    "'{key}' isn't in the CI stage, so there is no CI to restart. It runs CI when it next enters the stage.",
  "left-ci": "'{key}' left the CI stage while it was restarting; call board_get_card to see where.",
  "ci-off": "CI is switched off for '{key}''s project, so there is nothing to run.",
  passed: "CI already passed for '{key}', so there is nothing to restart.",
  "own-agent-step":
    "You are '{key}''s CI agent step: report your verdict with board_complete_step. You can't restart the pass you are judging.",
  "own-fix-step":
    "You are '{key}''s CI fix step: finish with board_complete_step, which re-runs CI. If the person asked for fresh fix attempts, then call board_restart_ci with freshAttempts: true.",
  failed: "Restarting CI for '{key}' failed on the server; try again.",
} as const;

/**
 * Whether a person asked for this restart: one took part in the caller's in-flight run, or the
 * caller runs a step with a human in the loop. `unknown` is an answer the thread's worker
 * can't give; the caller trusts it for fresh attempts, so a person who asked is never turned away.
 */
const personAskedForRestart = Effect.fn("BoardToolkit.personAskedForRestart")(function* (
  deps: BoardToolDeps,
  board: BoardState,
) {
  const caller = deps.scope.thread.threadId;
  const humanInLoop = (board.stepStates ?? []).some(
    (state) =>
      state.threadId === caller && state.humanInLoop && !isBoardTerminalStepStatus(state.status),
  );
  if (humanInLoop) return "yes" as const;
  return yield* deps.threads
    .personInCurrentRun(caller)
    .pipe(Effect.orElseSucceed(() => "unknown" as const));
});

/** The schedule a caller thread runs for, with the cards its runs created; null for any
    other thread, and on a server without schedules. */
const scheduleCaller = Effect.fn("BoardToolkit.scheduleCaller")(function* (
  threadId: McpThreadInvocationScope["thread"]["threadId"],
) {
  const store = yield* Effect.serviceOption(BoardScheduleStore);
  if (Option.isNone(store)) return null;
  const run = yield* store.value.runByThread(threadId).pipe(Effect.mapError(internalError));
  if (run === null) return null;
  const cards = yield* store.value
    .createdCards(run.projectId, run.fileId)
    .pipe(Effect.mapError(internalError));
  return { store: store.value, projectId: run.projectId, fileId: run.fileId, cards };
});

/** Why an agent ruling on a stuck review is refused, for each refusing outcome. */
const RESOLVE_STUCK_REVIEW_REFUSALS: Record<string, string> = {
  "not-stuck": "This card's code review is not stuck, so there is nothing to resolve.",
  stuck: "This card's code review is stuck; pass ruling fix or dismiss.",
  "step-running": "A step is running on this card; wait for it to finish.",
  "wrong-stage":
    "The card is not in Code review or Ready for merge, so it has no review to settle.",
  "no-branch": "The card has no branch, so there is nothing to review.",
  "no-review-stage": "This board has no code review stage.",
  "unknown-card": "No such live card.",
  failed:
    "The ruling could not be written; try again, or ask a human to rule in the card's Review pane.",
};

/**
 * T3o: `board_move_card`'s `resolveStuckReview` (T3O-151): an agent a human asked settles a stuck
 * review. An agent never settles its own dispute: live step threads, delegated children, schedule
 * runs not owning the card, and a thread still in the turn that completed a step here are refused.
 */
const resolveStuckReview = Effect.fn("BoardToolkit.resolveStuckReview")(function* (
  deps: BoardToolDeps,
  board: BoardState,
  cardId: BoardCardId,
  ruling: { readonly ruling: BoardReviewCarryRuling; readonly note: string },
) {
  const card = yield* requireTargetCard(board, cardId);
  const caller = deps.scope.thread.threadId;
  if (deps.scope.thread.subagent === true) {
    return yield* new BoardToolError({
      code: "rejected",
      message:
        "A delegated task cannot settle a stuck review, because it never spoke to the human. Report back to the thread that delegated you instead.",
    });
  }
  const schedule = yield* scheduleCaller(caller);
  if (schedule !== null && !schedule.cards.has(card.id)) {
    return yield* new BoardToolError({
      code: "rejected",
      message: "A scheduled run may settle a stuck review only on a card its runs created.",
    });
  }
  const liveStepThread = (board.stepStates ?? []).some(
    (state) =>
      state.threadId === caller &&
      !isBoardTerminalStepStatus(state.status) &&
      (state.cardId === card.id || !state.humanInLoop),
  );
  if (liveStepThread) {
    return yield* new BoardToolError({
      code: "rejected",
      message:
        "A thread running a board step cannot settle a stuck review: an agent never settles its own dispute. Finish your step; a human, or an agent a human asks, rules on the stuck review.",
    });
  }
  // A finished step's thread keeps its turn after board_complete_step returns, so it may rule
  // only from a turn requested after its last completion on this card: one a human sent it.
  const completedAt = boardCardStepCompletions(board, card.id)
    .filter((completion) => completion.threadId === caller)
    .map((completion) => completion.completedAt);
  if (completedAt.length > 0) {
    const state = yield* deps.threads.threadState(caller).pipe(Effect.orElseSucceed(() => null));
    const requestedAt =
      state !== null && state !== UNKNOWN_THREAD_STATE ? (state.turnRequestedAt ?? null) : null;
    if (!boardTurnRequestedSince(requestedAt, completedAt)) {
      return yield* new BoardToolError({
        code: "rejected",
        message:
          "This thread ran a step on this card and is still in the turn that finished it: an agent never settles its own dispute. A human rules on the stuck review, or messages a thread to ask it to.",
      });
    }
  }
  const supervisor = yield* SupervisorReactor;
  const result = yield* supervisor.requestReviewRound(
    card.id,
    { ruling: ruling.ruling, note: ruling.note },
    "agent",
  );
  if (result.outcome !== "started") {
    return yield* new BoardToolError({
      code: "rejected",
      message: RESOLVE_STUCK_REVIEW_REFUSALS[result.outcome] ?? "The ruling was refused.",
    });
  }
  const after = (yield* readBoardState(deps)).cards.find((c) => c.id === card.id);
  return { cardId: card.id, stage: after?.stage ?? card.stage, reviewRound: result.round };
});

/** T3o: the decision-log entries the board writes for a newly recorded adjudication when the
    adjudicator settles disagreements (T3O-151). Best effort: the completion already landed, and
    a retry would not re-log, so a failure is only logged. */
const logAdjudicationDecisions = Effect.fn("BoardToolkit.logAdjudicationDecisions")(function* (
  deps: BoardToolDeps,
  input: {
    readonly card: BoardCard;
    readonly stepId: string;
    readonly payload: string | null;
    readonly board: BoardState;
  },
) {
  const decisions = boardReviewAdjudicationDecisions({
    stepId: input.stepId,
    payload: input.payload,
    completions: boardCardStepCompletions(input.board, input.card.id),
    carriedFindings: input.card.reviewOverrides?.carriedFindings ?? {},
  });
  if (decisions.length === 0) return;
  const command: BoardCardRecordDecisionsCommand = {
    type: "board.card.record-decisions",
    commandId: yield* mintCommandId,
    cardId: input.card.id,
    decisions,
    stepId: input.stepId,
    threadId: deps.scope.thread.threadId,
    createdAt: yield* nowIso,
  };
  yield* dispatch(deps, command).pipe(
    Effect.catch((error) =>
      Effect.logWarning("board tools: could not log the adjudicator's rulings", {
        cardId: input.card.id,
        stepId: input.stepId,
        error: error.message,
      }),
    ),
  );
});

/** T3o: on a repeat completion of a review-loop step while the loop is stuck, point the agent
    at the way out a human can ask it to take (T3O-151). Empty otherwise. */
const stuckReviewHint = Effect.fn("BoardToolkit.stuckReviewHint")(function* (
  deps: BoardToolDeps,
  cardId: BoardCardId,
) {
  const board = yield* readBoardState(deps);
  const card = board.cards.find((candidate) => candidate.id === cardId);
  if (card === undefined) return {};
  const stuck = boardReviewStuckState({
    completions: boardCardStepCompletions(board, card.id),
    overrides: card.reviewOverrides,
  });
  return stuck === null ? {} : { message: BOARD_STUCK_REVIEW_HINT };
});

/** Whether a thread is a schedule run's: one lookup, without the cards its runs created. */
const isScheduleRun = Effect.fn("BoardToolkit.isScheduleRun")(function* (
  threadId: McpThreadInvocationScope["thread"]["threadId"],
) {
  const store = yield* Effect.serviceOption(BoardScheduleStore);
  if (Option.isNone(store)) return false;
  const run = yield* store.value.runByThread(threadId).pipe(Effect.mapError(internalError));
  return run !== null;
});

/** Erased to one shape to wrap them all; `boardHandlers` casts back to each handler's own type. */
type AnyBoardHandler = (params: never) => Effect.Effect<unknown, BoardToolError>;

const boardWideAutoMergeNow = (board: BoardState) =>
  Effect.flatMap(ServerSettings.ServerSettingsService, (settings) => settings.getSettings).pipe(
    Effect.map((settings) => boardWideAutoMergeOn(board, settings.board)),
    Effect.mapError(internalError),
  );

/**
 * The one check at the board handler entry for a schedule run's thread (T3O-117): it
 * narrows the call, or refuses it, and records the cards the run creates or changes.
 */
const scheduleGuarded =
  (tool: string, handle: AnyBoardHandler) => (params: Record<string, unknown> | undefined) =>
    Effect.gen(function* () {
      const context = yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext);
      const thread = Option.isSome(context) ? context.value.thread : undefined;
      const schedule = thread === undefined ? null : yield* scheduleCaller(thread.threadId);
      if (thread === undefined || schedule === null) return yield* handle(params as never);
      const engine = yield* BoardEngine;
      const board = (yield* engine.getReadModel).board ?? EMPTY_BOARD_STATE;
      const input = params ?? {};
      const target = findBoardCardRef(board, input.cardId);
      const turnsAutoMergeOn =
        tool === "board_set_automation" && target !== undefined && input.autoMerge !== undefined
          ? boardAutomationTogglesTurnedOn({
              board,
              card: target,
              change: { autoMerge: input.autoMerge as boolean | null },
              boardWideAutoMerge: yield* boardWideAutoMergeNow(board),
            }).some((turned) => turned.toggle === "autoMerge")
          : false;
      const decision = scheduleThreadPolicy({
        board,
        caller: schedule,
        tool,
        params: input,
        turnsAutoMergeOn,
      });
      if (decision.kind === "refuse") {
        return yield* new BoardToolError({ code: decision.code, message: decision.message });
      }
      const result = yield* handle((decision.params ?? params) as never);
      if (tool === "board_list_projects") {
        const listed = result as {
          readonly projects: ReadonlyArray<{ readonly projectId: string }>;
        };
        return {
          ...listed,
          projects: listed.projects.filter((project) => project.projectId === schedule.projectId),
        };
      }
      if (tool === "board_create_card") {
        const { cardId, key } = result as { readonly cardId: BoardCardId; readonly key: string };
        const after = (yield* engine.getReadModel).board ?? EMPTY_BOARD_STATE;
        const created = after.cards.find((card) => card.id === cardId);
        const autoMerge =
          created === undefined
            ? null
            : resolveBoardCardAutomationIn({
                board: after,
                card: created,
                boardWideAutoMerge: yield* boardWideAutoMergeNow(after),
              }).autoMerge;
        // Board-wide Auto-merge is a human's standing choice for every card, not one this run armed.
        const autoMergeOn = autoMerge !== null && autoMerge.value && autoMerge.source !== "board";
        const refusal = created === undefined ? null : createdCardRefusal(created, autoMergeOn);
        if (refusal !== null) {
          // Inheriting from a human's started group must never arm unreviewed work.
          yield* engine
            .dispatch({
              type: "board.card.delete",
              commandId: yield* mintCommandId,
              cardId,
              createdAt: yield* nowIso,
            } satisfies BoardCardDeleteCommand)
            .pipe(Effect.mapError(dispatchError));
          return yield* new BoardToolError({
            code: "rejected",
            message: `Card ${key} was removed: ${refusal}. Create it outside any group a human has started.`,
          });
        }
        yield* schedule.store
          .recordCreatedCard({
            cardId,
            projectId: schedule.projectId,
            fileId: schedule.fileId,
            threadId: thread.threadId,
            createdAt: yield* nowIso,
          })
          .pipe(Effect.mapError(internalError));
        return result;
      }
      if (target !== undefined) {
        yield* schedule.store
          .recordTouchedCard(thread.threadId, target.id)
          .pipe(Effect.mapError(internalError));
      }
      return result;
    });

/** Every handler behind the schedule-run check; the relay's central side uses these too. */
export const boardHandlers = Object.fromEntries(
  Object.entries(rawBoardHandlers).map(([tool, handle]) => [
    tool,
    scheduleGuarded(tool, handle as unknown as AnyBoardHandler),
  ]),
) as unknown as typeof rawBoardHandlers;

/**
 * Every board tool needs a T3 thread caller; writes also need that thread's run to be live.
 * Whether the thread is linked to a card is the handler's question. A thread a central board
 * placed here relays its call to that board (`relayable`) after the access check.
 */
export const BoardToolkitHandlersLive = McpToolAccess.toLayer(BoardToolkit, {
  board_get_card_context: McpToolAccess.readsAsCaller(
    relayable("board_get_card_context", boardHandlers.board_get_card_context),
  ),
  board_get_card: McpToolAccess.readsAsCaller(
    relayable("board_get_card", boardHandlers.board_get_card),
  ),
  board_list_projects: McpToolAccess.readsAsCaller(
    relayable("board_list_projects", boardHandlers.board_list_projects),
  ),
  board_list_cards: McpToolAccess.readsAsCaller(
    relayable("board_list_cards", boardHandlers.board_list_cards),
  ),
  board_get_plan: McpToolAccess.readsAsCaller(
    relayable("board_get_plan", boardHandlers.board_get_plan),
  ),
  board_attach_files: McpToolAccess.writesWithCapability(
    relayable("board_attach_files", boardHandlers.board_attach_files),
  ),
  board_complete_step: McpToolAccess.writesWithCapability(
    relayable("board_complete_step", boardHandlers.board_complete_step),
  ),
  board_create_card: McpToolAccess.writesWithCapability(
    relayable("board_create_card", boardHandlers.board_create_card),
  ),
  board_move_card: McpToolAccess.writesWithCapability(
    relayable("board_move_card", boardHandlers.board_move_card),
  ),
  board_update_card: McpToolAccess.writesWithCapability(
    relayable("board_update_card", boardHandlers.board_update_card),
  ),
  board_archive_card: McpToolAccess.writesWithCapability(
    relayable("board_archive_card", boardHandlers.board_archive_card),
  ),
  board_unarchive_card: McpToolAccess.writesWithCapability(
    relayable("board_unarchive_card", boardHandlers.board_unarchive_card),
  ),
  board_delete_card: McpToolAccess.writesWithCapability(
    relayable("board_delete_card", boardHandlers.board_delete_card),
  ),
  board_refresh_worker_accounts: McpToolAccess.writesWithCapability(
    relayable("board_refresh_worker_accounts", boardHandlers.board_refresh_worker_accounts),
  ),
  board_indent_cards: McpToolAccess.writesWithCapability(
    relayable("board_indent_cards", boardHandlers.board_indent_cards),
  ),
  board_outdent_cards: McpToolAccess.writesWithCapability(
    relayable("board_outdent_cards", boardHandlers.board_outdent_cards),
  ),
  board_group_cards: McpToolAccess.writesWithCapability(
    relayable("board_group_cards", boardHandlers.board_group_cards),
  ),
  board_share_parent: McpToolAccess.writesWithCapability(
    relayable("board_share_parent", boardHandlers.board_share_parent),
  ),
  board_new_phase: McpToolAccess.writesWithCapability(
    relayable("board_new_phase", boardHandlers.board_new_phase),
  ),
  board_cancel_card_work: McpToolAccess.writesWithCapability(
    relayable("board_cancel_card_work", boardHandlers.board_cancel_card_work),
  ),
  board_set_group_settings: McpToolAccess.writesWithCapability(
    relayable("board_set_group_settings", boardHandlers.board_set_group_settings),
  ),
  board_manage_labels: McpToolAccess.writesWithCapability(
    relayable("board_manage_labels", boardHandlers.board_manage_labels),
  ),
  board_propose_plans: McpToolAccess.writesWithCapability(
    relayable("board_propose_plans", boardHandlers.board_propose_plans),
  ),
  board_write_plan: McpToolAccess.writesWithCapability(
    relayable("board_write_plan", boardHandlers.board_write_plan),
  ),
  board_edit_plan: McpToolAccess.writesWithCapability(
    relayable("board_edit_plan", boardHandlers.board_edit_plan),
  ),
  board_plan_review_round: McpToolAccess.writesWithCapability(
    relayable("board_plan_review_round", boardHandlers.board_plan_review_round),
  ),
  board_record_decisions: McpToolAccess.writesWithCapability(
    relayable("board_record_decisions", boardHandlers.board_record_decisions),
  ),
  board_set_automation: McpToolAccess.writesWithCapability(
    relayable("board_set_automation", boardHandlers.board_set_automation),
  ),
  board_restart_ci: McpToolAccess.writesWithCapability(
    relayable("board_restart_ci", boardHandlers.board_restart_ci),
  ),
  board_inbox_act: McpToolAccess.writesWithCapability(
    relayable("board_inbox_act", boardHandlers.board_inbox_act),
  ),
  board_inbox_list: McpToolAccess.readsAsCaller(
    relayable("board_inbox_list", boardHandlers.board_inbox_list),
  ),
  board_set_focus: McpToolAccess.writesWithCapability(
    relayable("board_set_focus", boardHandlers.board_set_focus),
  ),
});
