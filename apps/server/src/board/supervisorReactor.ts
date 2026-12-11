/**
 * The board's effectful shell: consumes board and thread-lifecycle events and drives each
 * card's step through Select, Admit, Spawn, Run, Settle, Release. Decisions are pure functions
 * in `supervisor.ts`. Thread death is routine control flow, recovery escalates and never loops,
 * and boot reconciliation re-reads every non-terminal step because the server restarts mid-step.
 */
import {
  BOARD_CI_ALL_SKIPPED_REASON,
  BOARD_CI_LAST_STEP_SKIP_REFUSAL,
  BOARD_CI_STOPPED_BY_YOU_REASON,
  BOARD_DISCARDED_REF_MAX_AGE_DAYS,
  BOARD_LOCAL_WORKER_ID,
  BOARD_WORKTREE_SNAPSHOT_CAP_BYTES,
  BOARD_SEED_STAGE_IDS,
  DEFAULT_BOARD_CI_MAX_FIX_ATTEMPTS,
  isBoardCiActive,
  isBoardCiSwitchedOn,
  boardCiFixIssues,
  boardCiFlakeKey,
  boardCiNextSegment,
  boardCiStepGroups,
  isBoardCiStepSkipped,
  type BoardCiSkipStepInput,
  type BoardCiSkipStepResult,
  boardCiStopsOnFailure,
  boardCiPassStepsFromSnapshot,
  type BoardCiForgeChecksReading,
  boardCiAgentStepId,
  composeBoardCiAgentStepPrompt,
  type BoardCardCi,
  type BoardCiHeadline,
  type BoardCiStep,
  type BoardCiPassStep,
  isBoardCiStepFailure,
  type BoardCiActionResult,
  isBoardCiPassSettledPhase,
  parseBoardCiAgentStepId,
  parseBoardCiFixStepId,
  boardCiScriptDefinitions,
  isBoardCiStageExecution,
  type BoardSkipCiResult,
  boardCardEffectiveWorkerId,
  boardCardPlacementTarget,
  boardRepositoryGroupingKey,
  boardThreadLinkWorkerId,
  // T3o: the inbox wait log (T3O-161).
  activeBoardCardThreadId,
  boardWideAutoMergeOn,
  BOARD_INBOX_BLOCKING_TYPES,
  type BoardThreadStateSource,
  EMPTY_BOARD_WORKERS_STATE,
  type BoardStepQueuedBy,
  type BoardWorkerId,
  boardCardAutoArchiveDue,
  boardAutoPlanInstruction,
  boardAutoPlanOffInstruction,
  BOARD_PLAN_REVIEW_LATE_START_LEAD,
  BOARD_PLAN_REVIEW_STOP_INSTRUCTION,
  boardForwardedBriefInstruction,
  boardForwardedPlanInstruction,
  isBoardCardAutoPlanPending,
  boardCardStepThisStay,
  BOARD_AUTO_ANSWER_LIMIT,
  BOARD_AUTO_ANSWER_TEXT,
  boardCardAutoMergeOn,
  boardGateDue,
  boardGateFacts,
  boardSplitRecommendationOf,
  boardStageBeforeBuild,
  boardCardPlanningFinished,
  type BoardAutomationChanged,
  type BoardResolvedAutomation,
  resolveBoardCardAutomationIn,
  resolveBoardCiLoadThreshold,
  boardLiveLoadSensitive,
  boardCardChildren,
  boardBuildHumanInLoop,
  boardCardPendingSplit,
  boardCardPlans,
  boardCardPullRequestsEqual,
  boardPullRequestPredatesCard,
  boardCardStepCompletions,
  boardCardUnfinishedChildren,
  boardCardStepState,
  boardReviewRoundsStarted,
  boardReviewStuckState,
  boardReviewAutoSettleable,
  resolveBoardReviewDisagreements,
  reviewStepId,
  boardReviewCarryFromStuck,
  boardReviewDecisionEntry,
  boardReviewStuckFindingLabel,
  type BoardCardDecisionInput,
  type BoardReviewCarryDecidedBy,
  type BoardReviewCarryRuling,
  type BoardReviewStuckFinding,
  boardReviewRoundForcingSummary,
  boardReviewRoundModeOf,
  BoardReviewPayload,
  parseBoardStepPayloadJson,
  type BoardStepCompletion,
  type BoardReviewCarry,
  type BoardRequestReviewRoundInput,
  boardRunLabel,
  boardSelectedStepLabel,
  boardNextStageId,
  boardProjectStageConfig,
  boardNonTerminalStepStates,
  boardSeedStageRole,
  boardStageById,
  boardStageEntryRecoveryCount,
  boardStepErrorSummary,
  boardStageIndex,
  boardCardHasLiveBranch,
  boardReadinessRequest,
  boardProjectTrustsReadinessScript,
  boardWorkerNeedsReadinessRequest,
  boardStageWithRole,
  parseReviewStepId,
  resolveBoardCardEffectiveBase,
  CommandId,
  BOARD_ENVELOPE_QUESTION_MECHANISM,
  boardBlockedInstruction,
  boardReviewQuestionAnswer,
  boardTextEndsWithQuestion,
  applyBoardRetryJitter,
  boardCardAutoMergeArmed,
  boardCardMergeStayCounts,
  // T3o: the merge queue (T3O-128).
  BOARD_MERGE_BASE_FIX_PROMPT_SEGMENT,
  BOARD_MERGE_BASE_FOLLOW_UP_HANDOFF,
  BOARD_MERGE_QUEUE_FOLLOW_UP_LIMIT,
  boardMergeQueueHeads,
  boardMergeQueueKeyOf,
  boardMergeQueueKeyString,
  boardMergeQueueOrder,
  emptyBoardCardMergeStay,
  type BoardMergeQueueKey,
  type BoardCardAutoMergeHold,
  type BoardCardAutoMergeStop,
  BOARD_AUTO_MERGE_RETRY_DELAYS_MS,
  boardRetryDelayMs,
  type BoardCardStepStalledReason,
  BOARD_SUBMIT_STEP_ID,
  BOARD_SUBMIT_STEP_LABEL,
  DEFAULT_BOARD_BUILD_STAGE_EXECUTION,
  DEFAULT_BOARD_SETTINGS,
  EMPTY_BOARD_STATE,
  effectiveBoardStageRole,
  isBoardCardPullRequestTerminal,
  isBoardBuildStageExecution,
  isBoardMergeStageExecution,
  isBoardReviewStageExecution,
  DEFAULT_BOARD_CHECKS_FIX_PROMPT,
  DEFAULT_BOARD_BRANCH_UPDATE_PROMPT,
  type BoardMergeFixKind,
  isBoardCardScheduleDue,
  isBoardCardSuspended,
  boardPromoteIsParkUndo,
  isBoardSuspensionLift,
  boardCardPark,
  boardSuspensionPausesStep,
  isBoardParkedStepStatus,
  isBoardTerminalStepStatus,
  effectiveBoardRuntimeMode,
  isLiveBoardCardThreadLink,
  resolveBoardStageExecution,
  resolveBoardStageModelSelection,
  resolveBoardCardMergeStrategy,
  resolveBoardCardStageModelOverride,
  boardModelSelectionOfOverride,
  type BoardCardStageModelOverride,
  ThreadId,
  type ChatAttachment,
  type BoardCard,
  type BoardWorkspaceIntegrationBranch,
  type BoardCardId,
  type BoardPlanId,
  type BoardCheckCardWorktreeResult,
  type BoardCardPullRequest,
  type BoardCardPullRequestTarget,
  type BoardLinkCardPullRequestResult,
  type ProjectId,
  // T3o: the refresh answers rather than staying silent.
  type BoardRefreshCardPullRequestResult,
  type BoardCardStepAwaitingReason,
  type BoardCardStepState,
  type BoardSettings,
  type BoardStageExecution,
  type BoardStageRole,
  type BoardState,
  type BoardEvent,
  boardCardActiveChildren,
  boardCardAncestors,
  boardCardGroupOf,
  boardCardHoldsWorktree,
  boardWorktreeKeepsHome,
  boardCardInheritedDependsOn,
  boardCardDisplayPullRequest,
  boardCardEffectivePriority,
  boardCardIntegrationAncestor,
  boardCardLiveChildren,
  boardCardWorktreeIsCancelledWork,
  boardGroupRevertsToCard,
  boardCardMergesIntoIntegrationBranch,
  deriveBoardGroupStage,
  isBoardCardPlanned,
  type BoardCiFixIssue,
  type BoardCiFixIssueReport,
  textGeneratorForSelection,
  canonicalJson,
  ZERO_BOARD_RESOURCE_PROFILE,
  type BoardCardWorktree,
  type BoardProvisionClaim,
  type BoardStepQueuedDetail,
  type ProviderInstanceId,
  type BoardResourceProfile,
  type BoardCapacityHoldInput,
  resolveBoardProjectBaseline,
  boardResourceProfileOverflow,
} from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Duration from "effect/Duration";
import * as Random from "effect/Random";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { BoardSetupScriptRunner } from "./ports/BoardSetupScriptRunner.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { boardPlanChangeNotifies } from "./planWriteTarget.ts";
import { boardFallbackModelSelection } from "./boardFallbackModel.ts";
import { forkParked, ServerActivation } from "../serverActivation.ts";
import { BoardCapacityClient } from "./capacity/BoardCapacityClient.ts";
import { BoardWorkerCapacity } from "./capacity/BoardWorkerCapacity.ts";
import { runBoardCapacityUpgrade } from "./capacity/boardCapacityUpgrade.ts";
import { makeBoardCardSetup } from "./capacity/boardCardSetup.ts";
import {
  makeBoardCapacityAdmission,
  placementHold,
  requestedProfileOf,
  type CapacityHold,
} from "./capacity/boardCapacityAdmission.ts";
import { BoardEngine } from "./BoardEngine.ts";
import type { BoardDispatchError } from "./errors.ts";
import { BoardQueries } from "./BoardQueries.ts";
import {
  ThreadCommandFailedError,
  ThreadCommandRefusedError,
  ThreadGateway,
  ThreadReadError,
  UNKNOWN_THREAD_STATE,
  LocalThreadGateway,
  threadRunsWork,
  type BoardProject,
  type BoardThreadState,
  type ThreadCommandError,
  type ThreadSignal,
  type UnknownThreadState,
} from "./ThreadGateway.ts";
import type { BoardCommand } from "./decider.ts";
import { boardCardInboxItemsForServer, boardThreadStateSource } from "./boardInboxServer.ts";
import { inboxLogSetAside } from "./boardInboxLog.ts";
import { syncCardThreadPullRequests } from "./cardThreadPullRequests.ts";
import {
  confirmsRenamedRepositoryTarget,
  resolveCardPullRequestTarget,
} from "./cardPullRequestTarget.ts";
import {
  removeBoardCardAttachmentsDir,
  resolveBoardCardAttachmentPath,
  spawnPushesBriefAttachments,
  discardStagedBriefAttachments,
  stageBriefAttachmentsAsPending,
} from "./attachments.ts";
import { BoardPlacement, boardPlacementGate } from "./workers/BoardPlacement.ts";
import { HOLD_REFRESH_MS } from "./capacity/holdModel.ts";
import { boardHoldLimit, holdsToAsk, rankHoldCandidates } from "./placement/holdRanking.ts";
import {
  activeCardsByWorker,
  boardBuildHistory,
  boardServerIdlenessMatters,
  boardWorkerReadyForProject,
  localIsBuildCandidate,
  placementFacts,
  placementWait,
  rankPlacement,
  warmWorkers,
  type PlacementWorkerFacts,
} from "./placement/placementRanking.ts";
import {
  assertSingleBoardWorktreeWriter,
  boardCardWorktreeBranchName,
  resolveBoardCardBaseRef,
  runBoardCardWorktreeSetup,
} from "./worktree.ts";
import {
  BOARD_STEP_RESUME_NUDGE,
  boardParkRecheckNudge,
  BOARD_STEP_USAGE_LIMIT_RESUME_NUDGE,
  boardBackgroundCheckInCharged,
  boardBackgroundCheckInDueMs,
  boardBackgroundWaitResumedSinceMs,
  boardBackgroundCheckInNudge,
  boardOfflineCreditMs,
  boardRecoveryNudge,
  composeStepPrompt,
  orderBoardQueue,
  outputSignalShieldsStep,
  reconcileStepDecision,
  recoveryCeilingCrossed,
  recoveryDecision,
  type BoardOfflineInterval,
  type BoardQueueCandidate,
} from "./supervisor.ts";
// T3o: the auto-merge classification and retry ladder.
import {
  boardAutoMergeLadderStep,
  classifyBoardAutoMergeRefusal,
  UNCLASSIFIED_AUTO_MERGE_VERDICT,
  type BoardAutoMergeVerdict,
} from "./autoMergeClassification.ts";
import {
  boardFilteredMergeChecks,
  boardHostMergeRefusalReason,
  LOCAL_CONFLICT_MERGE_STATE,
  type BoardMergeState,
} from "./boardMergeState.ts";
import { stageExecutorFor } from "./stageExecutor.ts";
import { BoardCiRunner, boardCiLogDir } from "./ci/BoardCiRunner.ts";
import { remoteCiRunner } from "./ci/remoteCiRunner.ts";
import { boardCiMachineHoldReason } from "./ci/ciFailureHeadline.ts";
import { boardCiHostName, boardCiLowDiskReason } from "./ci/diskSpace.ts";
import { WorkerConnections } from "./workers/WorkerConnections.ts";
import { BOARD_HUMAN_ACTOR_FALLBACK_NAME, boardActivityActorFor } from "./activityActors.ts";
import { makeBoardCiPasses, type BoardCiPasses, type BoardCiPassFinished } from "./ci/ciPasses.ts";
import type { BoardCiFailure, BoardStagePlan } from "./stageExecutor.ts";
import { boardCiSendBackFinding } from "./ci/ciStageExecutor.ts";
import {
  boardCiFlakeCardTarget,
  boardCiPassFlakes,
  fileBoardCiFlakes,
  noteBoardCiDeferred,
  type BoardCiFlake,
} from "./ci/ciFlakeCards.ts";
import { BoardWorkspaces, type BoardCardWorkspace } from "./workspace/BoardWorkspace.ts";
import { formatBoardBytes } from "./worktreeAtDone.ts";
import {
  DELETED_CARD_BRANCH_WINDOW_DAYS,
  leftoverDeletedCardBranches,
  readDeletedCardBranches,
} from "./deletedCardBranches.ts";
import {
  boardCompletionReopened,
  boardCompletionReopenedByAutoPlan,
  planReviewInstructions,
  planReviewPolicy,
  planReviewPolicyFingerprint,
  planReviewPolicyMessage,
  resolveCardPlanReview,
  planReviewUnderwayStep,
  runningPlanReviewStep,
} from "./planReview.ts";
// T3o: the automation gate sweep (T3O-115).
import {
  gateActed,
  gateBlocked,
  gateNotDue,
  makeBoardGateSweep,
  type BoardFireDueGates,
} from "./gateSweep.ts";

/** Why a gate action's dispatch did not land. */
type GateDispatchFailure =
  | { readonly kind: "refused"; readonly detail: string }
  | { readonly kind: "fault"; readonly detail: null };
import { keepsPlanningThreadOnExit, keptPlanningThreadId } from "./planningThreadKeep.ts";
import { boardReleasedThreadIds } from "./threadRelease.ts";

const BOARD_HUMAN_IN_LOOP_SWITCH_INSTRUCTION =
  "Switching to human-in-the-loop: ask me anything you need directly, and it is fine to end a turn waiting on my answer. Call board_complete_step when the work is done.";

const decodeReviewPayload = Schema.decodeUnknownOption(BoardReviewPayload);

/** What a Merge click did, for the RPC to turn into a toast. */
export type BoardMergeAttemptResult =
  | { readonly outcome: "merged"; readonly number: number }
  | { readonly outcome: "conflict"; readonly detail: string }
  /** T3o: the checks failed and a CI-fix step has been started. */
  | { readonly outcome: "checks-fix"; readonly detail: string }
  /** T3o: another card's fix on the same base runs first; this one waits its turn (T3O-128). */
  | { readonly outcome: "queued"; readonly behindCardId: BoardCardId | null }
  | {
      readonly outcome: "refused";
      readonly detail: string;
      /**
       * The probe that produced `detail`. Absent when the refusal was decided without asking the
       * forge, which the ladder reads as unclassifiable (the safe direction). Internal: the RPC
       * layer reads only `detail`.
       */
      readonly mergeState?: BoardMergeState | null;
      /**
       * The refusal is permanent (an unsupported merge strategy, a missing permission), so the
       * ladder must not re-ask; it reads like the `not-open` / `no-pull-request` outcomes.
       */
      readonly permanent?: boolean;
    }
  | { readonly outcome: "not-open"; readonly state: "closed" | "merged" }
  /** T3o: `detail` says why, when the pull request could not be looked up (T3O-148). */
  | { readonly outcome: "no-pull-request"; readonly detail?: string }
  | { readonly outcome: "no-workspace" }
  /** The card is not in the merge-role stage. The button only renders there,
      so this is a client that called the RPC without one. */
  | { readonly outcome: "wrong-stage" }
  /** The card's base moved since its last review round started:
      the card went back to review to rebase and run one gate round instead of
      merging an unreviewed combined diff. */
  | { readonly outcome: "stale-base" }
  | { readonly outcome: "unknown-card" };

/** T3o: who is asking for a merge attempt, for the merge queue (T3O-128). */
interface MergeAttemptOptions {
  /** The completion of a conflict fix rather than a fresh request: bounds conflict→merge. */
  readonly viaConflictFix?: boolean;
  /** The queue woke this card: it attempts, and the wake advances the queue itself. */
  readonly fromQueue?: boolean;
  /** Start now: fix alongside the base's head instead of queuing. */
  readonly bypassQueue?: boolean;
  /** The queue place to keep if the woken card has to wait again. */
  readonly queuedAt?: string;
  /** A person asked for this merge, so a queue place it takes outlives Auto-merge. */
  readonly byHand?: boolean;
}

/** What a "Submit for merge — no review" click did, for the RPC
    to turn into a sentence on the card. */
export type BoardSubmitAttemptResult =
  | { readonly outcome: "started" }
  | { readonly outcome: "wrong-stage" }
  | { readonly outcome: "step-running" }
  | { readonly outcome: "no-branch" }
  | { readonly outcome: "no-merge-stage" }
  | { readonly outcome: "blocked" }
  /** A forward gate past the build role would refuse the directed move — an
      unfinished sub-board child, an unapproved split. Pre-checked, because the
      refusal itself only lands after the step has pushed and opened the pull
      request. */
  | { readonly outcome: "refused"; readonly detail: string }
  | { readonly outcome: "unknown-card" }
  | { readonly outcome: "failed" };

/** What "Another review round" / "Request review" did, for
    the RPC to turn into a sentence on the card. */
export type BoardRequestReviewRoundResult =
  | { readonly outcome: "started"; readonly round: number }
  | { readonly outcome: "no-review-stage" }
  | { readonly outcome: "wrong-stage" }
  | { readonly outcome: "step-running" }
  | { readonly outcome: "no-branch" }
  | { readonly outcome: "unknown-card" }
  | { readonly outcome: "not-stuck" }
  | { readonly outcome: "stuck" }
  | { readonly outcome: "failed" };

/** What "Remove worktree" did, for the RPC to turn into a
    sentence on the card. */
export type BoardForceRemoveWorktreeResult =
  | { readonly outcome: "removed" }
  | { readonly outcome: "no-worktree" }
  | { readonly outcome: "not-finished" }
  | { readonly outcome: "unknown-card" }
  | { readonly outcome: "failed" };

/** What one reclaim attempt on a card's worktree did: removed, kept
    with the refusal it recorded, or skipped because another reclaim of the
    same card was already running. */
type BoardCardReclaimAttempt =
  | { readonly outcome: "removed" }
  | { readonly outcome: "kept"; readonly reason: string | null }
  /** `worktreeAtDone` is `keep`: kept by the setting, and stripped. */
  | { readonly outcome: "kept-by-setting" }
  | { readonly outcome: "busy" }
  | { readonly outcome: "failed" };

/** How a CI hold marks the pass beyond its reason. */
type CiHoldOptions = { readonly machine?: boolean; readonly headline?: BoardCiHeadline };
type CiPassStartOptions = {
  readonly fixThreadId: ThreadId | null;
  readonly fresh?: boolean;
  /** T3o (T3O-126): tests a fix ruled flaky, so the re-run passes them. */
  readonly flakyTitles?: ReadonlyArray<string>;
};

const isThreadCommandFailed = Schema.is(ThreadCommandFailedError);
const isThreadCommandRefused = Schema.is(ThreadCommandRefusedError);

/**
 * What a failed spawn left behind: `none` (no thread), `worker-offline` (nothing was sent),
 * `provider-disabled` (the provider is off for the card's project; nothing created), or
 * `unknown` (a `WorkerRpcError` on the spawn call: the worker may have created the thread).
 */
const spawnFailureLeft = (cause: Cause.Cause<unknown>) => {
  const error = Cause.findErrorOption(cause).pipe(Option.getOrUndefined);
  if (isThreadCommandRefused(error) && error.reason === "provider-disabled") {
    return "provider-disabled" as const;
  }
  // T3o: the worker's agent cap refused a board-started turn (T3O-86).
  if (isThreadCommandRefused(error) && error.reason === "agent-cap") return "agent-cap" as const;
  const reason = isThreadCommandFailed(error) ? error.cause : undefined;
  if (Predicate.isTagged(reason, "WorkerUnavailable")) return "worker-offline" as const;
  if (Predicate.isTagged(reason, "WorkerRpcError")) return "unknown" as const;
  return "none" as const;
};

// Consecutive git failures provisioning one card's branch before the build
// step parks for a human instead of retrying again.
const TRANSIENT_PROVISION_FAILURE_LIMIT = 3;

/** What provisioning a card's worktree came to: a path, a failure
    only a human can fix, or one the next scheduling pass may get past. */
/** T3o: what one scheduling pass knows of its own placements (T3O-87). */
interface PlacementPass {
  /** Each grant this pass, subtracted from the worker's last snapshot. */
  readonly grants: Map<BoardWorkerId, BoardResourceProfile>;
  /** Cards offered earlier in this queue pass; null outside one, where every hold counts. */
  readonly ahead: Set<string> | null;
  /** Warm workers per repository, computed once a pass rather than once per queued card. */
  readonly warm?: Map<string, ReadonlyMap<BoardWorkerId, number>>;
}
const CI_CLAIM = { providerInstanceId: null, force: false, noHolds: true } as const;
const freshPlacementPass = (): PlacementPass => ({ grants: new Map(), ahead: null });

type WorktreeOutcome =
  | { readonly kind: "ready"; readonly path: string }
  | { readonly kind: "stuck"; readonly reason: string }
  | { readonly kind: "transient"; readonly reason?: string }
  // T3o: the card's worker has no room for it now, or isn't ready for it (T3O-86).
  | { readonly kind: "held"; readonly hold: CapacityHold };

/** T3o (T3O-155): `restartCi`'s input. `callerThreadId` is refused when it runs the card's live
    CI step; `freshAttempts` starts a new CI entry, as a human's Retry CI does. */
export interface BoardCiRestartOptions {
  readonly callerThreadId: ThreadId;
  readonly freshAttempts: boolean;
}

/** What an agent's CI restart did. `held` carries the reason no new pass started. */
export type BoardCiRestartResult =
  | { readonly outcome: "restarted"; readonly replaced: boolean }
  | { readonly outcome: "held"; readonly reason: string }
  | {
      readonly outcome:
        | "waiting-for-room"
        | "left-ci"
        | "ci-off"
        | "unknown-card"
        | "not-in-ci"
        | "passed"
        | "own-agent-step"
        | "own-fix-step"
        | "failed";
    };

export interface SupervisorReactorShape {
  /** Reconcile persisted step state, then subscribe to board and thread
      events. Must run in a scope so worker fibers finalize on shutdown. */
  readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  /** T3o: refresh this board's holds now, as the 20 s fiber does (T3O-87). */
  readonly refreshHolds: Effect.Effect<void>;
  /** T3o: each worker ready for a project now, with its declared capacity (T3O-87). */
  readonly readyWorkerCapacity: (
    projectId: ProjectId,
  ) => Effect.Effect<
    ReadonlyArray<{ readonly workerId: BoardWorkerId; readonly declared: BoardResourceProfile }>
  >;
  /** Reconcile every non-terminal step against the live world (boot / test). */
  readonly reconcile: Effect.Effect<void>;
  /** T3o: one pass of the production 30s tick, every sweep on it in order (T3O-115). */
  readonly tick: Effect.Effect<void>;
  /** One timeout-sweep pass over running unattended steps. In
      production the worker runs it on a timer; exposed so tests can drive the
      liveness clock deterministically. */
  readonly sweep: Effect.Effect<void>;
  /** One scheduled-start pass: clear every card whose time has arrived, which
      is what makes it act. Rides the same 30s timer as the
      sweep in production; exposed for the same reason, so a test can fire a due
      card without wall-clock time. */
  readonly fireSchedules: Effect.Effect<void>;
  /** One auto-archive pass over idle Done cards. Same 30s timer;
      exposed so a test can age a card with `TestClock` and fire the pass. */
  readonly fireAutoArchives: Effect.Effect<void>;
  /** One auto-start pass: move every armed card whose dependencies are all met
      into the build-role stage. Rides the same 30s timer and
      boot reconciliation; exposed so a test can drive the self-healing pass
      without wall-clock time. */
  readonly startArmed: Effect.Effect<void>;
  /** One retry pass: requeue every step whose backoff rung has arrived.
      Rides the same 30s timer and boot reconciliation; exposed so a test
      can fire a due rung without waiting two minutes of wall-clock time. */
  readonly fireRetries: Effect.Effect<void>;
  /** One auto-merge pass: attempt every armed card whose retry rung has
      arrived. Same 30s timer and boot reconciliation as the
      passes above; exposed so a test can walk the ladder without
      waiting eighty-six minutes of wall-clock time. */
  readonly fireAutoMerges: Effect.Effect<void>;
  /** One release pass: settle every thread the board is finished with.
      Runs on the same timer as the sweep and at every step boundary; exposed so
      tests can drive the retry that lands after an agent's turn ends. */
  readonly releaseThreads: Effect.Effect<void>;
  /** Resolves when the internal queue, and the per-card worktree cleanup it
      hands off, are empty and idle (test hook). */
  readonly drain: Effect.Effect<void>;
  /** Resolves when the reactor's own queue is idle, without waiting on card cleanup or
      retirement (test hook). */
  readonly drainScheduling: Effect.Effect<void>;
  /** Ask for a worktree-cleanup pass; single-flight, so a burst
      of requests runs at most one pass plus one follow-up. */
  readonly sweepWorktrees: (options?: {
    readonly refreshOpenPullRequests?: boolean;
  }) => Effect.Effect<void>;
  /** Resolves when the reactor's queue is idle and no worktree-cleanup pass
      is running or queued (test hook). */
  readonly drainWorktreeSweep: Effect.Effect<void>;
  /** A human's "Remove worktree" on a finished card. */
  readonly forceRemoveWorktree: (
    cardId: BoardCardId,
  ) => Effect.Effect<BoardForceRemoveWorktreeResult>;
  /** A human's "Check again" on a card that kept its worktree: a
      forced pull-request refresh, then the settle, answering what the reclaim
      did — so a repeat refusal, which writes nothing, still says so. */
  readonly checkWorktree: (cardId: BoardCardId) => Effect.Effect<BoardCheckCardWorktreeResult>;
  /**
   * Re-resolve one card's pull request from the forge and record any change. `force` is a
   * human's "Check again": it bypasses the lookup cache and its backoff, and the answer tells
   * "no pull request" apart from "the forge could not be asked".
   */
  readonly refreshPullRequest: (
    cardId: BoardCardId,
    options?: { readonly force?: boolean },
  ) => Effect.Effect<BoardRefreshCardPullRequestResult>;
  /** Check a pull request can be linked to a card in this project:
      on the project's repository, and known to the forge. Records nothing. */
  readonly resolvePullRequestLink: (
    projectId: ProjectId,
    target: BoardCardPullRequestTarget,
  ) => Effect.Effect<
    | { readonly outcome: "resolved"; readonly pullRequest: BoardCardPullRequest }
    | { readonly outcome: "refused"; readonly detail: string }
  >;
  /** Link a pull request to a card explicitly, or clear the link with `null`.
      `resolved` is a `resolvePullRequestLink` answer the caller
      already holds. */
  readonly linkPullRequest: (
    cardId: BoardCardId,
    target: BoardCardPullRequestTarget | null,
    options?: {
      readonly resolved?: BoardCardPullRequest;
      /** The id the caller stamped its actor under, so the rail names who linked it. */
      readonly commandId?: CommandId;
    },
  ) => Effect.Effect<BoardLinkCardPullRequestResult>;
  /** Merge a card's pull request and advance it (the Merge button). */
  readonly mergePullRequest: (cardId: BoardCardId) => Effect.Effect<BoardMergeAttemptResult>;
  /** T3o: a queued card's Start now (T3O-128). */
  readonly mergeQueueStartNow: (cardId: BoardCardId) => Effect.Effect<BoardMergeAttemptResult>;
  /** Open the card's pull request from Building and route it past Code review
      ("Submit for merge — no review"). */
  readonly submitForMerge: (cardId: BoardCardId) => Effect.Effect<BoardSubmitAttemptResult>;
  /** Run one more review round on a settled loop — "Another
      review round" from Code review or Ready for merge, and "Request review"
      on a card that has never had one. */
  /** Wait until no CI pass is running and what each one's end started has
      been handled. Tests drain on it. */
  readonly drainCi: Effect.Effect<void>;
  /** Skip CI for a card in the CI stage: a human's override. `stamp`
      marks the commands it dispatches as the human's. */
  readonly skipCi: (
    cardId: BoardCardId,
    stamp: (command: BoardCommand) => Effect.Effect<void>,
  ) => Effect.Effect<BoardSkipCiResult>;
  /** T3o (T3O-130): skip one step of a queued or running pass, mark a pending one, or unmark
      it: a human's call, stamped like Skip CI. */
  readonly skipCiStep: (
    input: BoardCiSkipStepInput,
    stamp: (command: BoardCommand) => Effect.Effect<void>,
  ) => Effect.Effect<BoardCiSkipStepResult>;
  readonly requestReviewRound: (
    cardId: BoardCardId,
    carry?: BoardRequestReviewRoundInput["carry"] | undefined,
    /** T3o: who ruled the carry; a human when omitted (T3O-151). */
    decidedBy?: BoardReviewCarryDecidedBy,
  ) => Effect.Effect<BoardRequestReviewRoundResult>;
  /** Retry CI and "Send back to review anyway": a human's way out
      of a stopped or held CI pass. */
  /** Retry CI, or Stop CI with `action: "stop"`. */
  readonly retryCi: (
    cardId: BoardCardId,
    action?: "retry" | "stop",
  ) => Effect.Effect<BoardCiActionResult>;
  readonly ciSendBack: (cardId: BoardCardId) => Effect.Effect<BoardCiActionResult>;
  /** T3o (T3O-155): an agent's restart of a card's CI, replacing any pass in flight. */
  readonly restartCi: (
    cardId: BoardCardId,
    options: BoardCiRestartOptions,
  ) => Effect.Effect<BoardCiRestartResult>;
}

/** T3o: the step id a ruling on a stuck round is logged under: its re-adjudication when one
    ran, else its adjudication, so the Summary pane counts it as a review-time call (T3O-151). */
const stuckRoundStepId = (
  completions: ReadonlyArray<BoardStepCompletion>,
  round: number,
): string => {
  const readjudicate = reviewStepId("readjudicate", round);
  return completions.some((c) => c.stepId === readjudicate && c.outcome === "succeeded")
    ? readjudicate
    : reviewStepId("adjudicate", round);
};

interface ReviewRulingInput {
  readonly decidedBy: Exclude<BoardReviewCarryDecidedBy, "human">;
  readonly ruling: BoardReviewCarryRuling;
  readonly note: string | null;
  readonly stuck: {
    readonly round: number;
    readonly findings: ReadonlyArray<BoardReviewStuckFinding>;
  };
  readonly round: number;
}

/** T3o: the activity note for a ruling no human made (T3O-151). */
const reviewRulingNote = (input: ReviewRulingInput): string => {
  const n = input.stuck.findings.length;
  const findings = `${n} finding${n === 1 ? "" : "s"}`;
  if (input.decidedBy === "adjudicator") {
    return `Triage and the adjudicator still disagreed on ${findings} in round ${input.stuck.round}; the adjudicator's ruling stands, so ${n === 1 ? "it is" : "they are"} fixed in round ${input.round}.`;
  }
  const note = input.note?.trim() ?? "";
  const ruled =
    input.ruling === "fix"
      ? `ruled the ${findings} stuck in round ${input.stuck.round} must be fixed in round ${input.round}`
      : `ruled the ${findings} stuck in round ${input.stuck.round} not issues and started round ${input.round}`;
  return `An agent ${ruled}${note.length > 0 ? `: ${note}` : "."}`;
};

/** T3o: the decision-log entry for a ruling no human made (T3O-151). */
const reviewRulingDecision = (input: ReviewRulingInput): BoardCardDecisionInput => {
  const listed = input.stuck.findings.map((f) => boardReviewStuckFindingLabel(f)).join("; ");
  const note = input.note?.trim() ?? "";
  // The only log entry for a settled deadlock, so it carries the adjudicator's reasons.
  const ruled = input.stuck.findings
    .map(
      (f) =>
        `${boardReviewStuckFindingLabel(f)}${f.rulingNote.trim() ? ` (${f.rulingNote.trim()})` : ""}`,
    )
    .join("; ");
  return input.decidedBy === "adjudicator"
    ? boardReviewDecisionEntry({
        question: `Review round ${input.stuck.round}: triage and the adjudicator still disagreed after a second pass. Who wins?`,
        decision: `The adjudicator's ruling stands: fix in round ${input.round}: ${ruled}`,
        reason:
          "This board lets the adjudicator settle disagreements, so the board applied its Fix it rather than waiting for a human.",
        flag: "important",
      })
    : boardReviewDecisionEntry({
        question: `Review round ${input.stuck.round} was stuck. How should it be resolved?`,
        decision: `${input.ruling === "fix" ? "Fix it" : "Not issues (dismissed)"}, round ${input.round}: ${listed}`,
        reason:
          note.length > 0
            ? `An agent ruled, asked by a human: ${note}`
            : "An agent ruled, asked by a human.",
        flag: "important",
      });
};

/** Epoch millis off the Effect clock, never `new Date()`, so a test's
    `TestClock` moves every due-time comparison the reactor makes. */
const clockNowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);

/** How long past a provider's reset time the board's own safety-net wake
    waits for a usage-limit park. The engine resumes the thread AT the
    reset; the grace keeps the board from racing it to the same thread. */
const USAGE_LIMIT_RESUME_GRACE_MS = 10 * 60_000;

/** How often an event-scoped worktree sweep still re-probes a worktree kept for a reason. */
const KEPT_WORKTREE_REPROBE_MS = 30 * 60_000;
/** T3o (T3O-123): how often the sweep prunes snapshot refs and deleted cards' branches. */
const BOARD_HOUSEKEEPING_INTERVAL_MS = 24 * 60 * 60_000;

export class SupervisorReactor extends Context.Service<SupervisorReactor, SupervisorReactorShape>()(
  "t3/board/supervisorReactor",
) {}

type SupervisorInput =
  | { readonly source: "domain"; readonly event: BoardEvent }
  | { readonly source: "thread"; readonly signal: ThreadSignal }
  // Boot reconcile, run THROUGH the worker so it is serialised before the live
  // events it causes (the subscriptions attach first — see `start`).
  | { readonly source: "reconcile" }
  // T3o: a worker's capacity snapshot changed while this board waits on it (T3O-86).
  | { readonly source: "capacity" }
  // Periodic timeout sweep: the edge-triggered turn.completed path
  // cannot see a turn that HANGS, so a timer funnels overdue running steps
  // into the same recovery ladder.
  | { readonly source: "timeout-sweep" }
  // The board's workers changed — a clone finished, a worker came
  // online, an instance appeared — which may start a held card.
  | { readonly source: "workers" }
  // A CI pass finished on its own fiber; what follows is decided here.
  | { readonly source: "ci"; readonly finished: BoardCiPassFinished }
  // T3o: a forge-checks step's read came back from its own fiber (T3O-108).
  | {
      readonly source: "forge-probe";
      readonly cardId: BoardCardId;
      readonly runId: string;
      /** T3o (T3O-130): the step the read is for, so a stale read never settles the next one. */
      readonly index: number;
      readonly probe: ForgeProbe;
    }
  // T3o: a forge-checks step with no open pull request looked one up; `failure` is why it
  // couldn't, null when the forge answered (T3O-148).
  | {
      readonly source: "forge-lookup";
      readonly cardId: BoardCardId;
      readonly runId: string;
      readonly index: number;
      readonly failure: string | null;
    }
  // T3o (T3O-130): a human skipped running step `index`, or (`reached`) a step marked to
  // skip started. `token` is the launch it was seen on; null for agent and forge steps.
  | {
      readonly source: "ci-skip";
      readonly cardId: BoardCardId;
      readonly runId: string;
      readonly index: number;
      readonly token: number | null;
      readonly reached: boolean;
    };

/** How long one forge-checks read may take before it counts as a failed read. */
const FORGE_PROBE_TIMEOUT = Duration.minutes(2);

/** One forge read of a pull request's merge state, or why it could not be read. */
interface ForgeProbe {
  readonly state: BoardMergeState | null;
  readonly failure: string | undefined;
}

/** A forge's own words, ended so another sentence can follow. */
const asSentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

/** How much of a forge refusal an auto-merge hold keeps. The
    reason rides every card-carrying event and renders in a banner; `gh` will
    happily print several paragraphs. Long enough for the sentence that
    matters, short enough that it cannot bloat the log. */
const MAX_AUTO_MERGE_REASON_LENGTH = 400;

/** What each merge fix's agent was doing, for the hold a failed run records. */
const MERGE_FIX_DOING: Record<BoardMergeFixKind, string> = {
  conflict: "resolving the conflicts with its base",
  checks: "fixing the failing checks",
  update: "bringing the branch up to date with its base",
};

/** T3o: a conflict fix's or branch update's prompt, with the moving-base segment (T3O-128). */
function mergeBaseFixPrompt(prompt: string, followUp: boolean): string {
  return [
    prompt,
    followUp ? BOARD_MERGE_BASE_FOLLOW_UP_HANDOFF : null,
    BOARD_MERGE_BASE_FIX_PROMPT_SEGMENT,
  ]
    .filter((part) => part !== null && part.length > 0)
    .join("\n\n");
}

/** T3o: what a stay records when the base tip could not be measured: still a head, never a
    follow-up, since a move cannot be told from an unknown (T3O-128). */
const UNMEASURED_BASE_TIP = "";

/** The card note for a merge a finished fix retried and the forge still refused. */
function mergeFixRefusedNote(
  fix: BoardMergeFixKind | null,
  outcome: { readonly outcome: string; readonly detail?: string },
): string {
  const done =
    fix === "update" ? "Branch updated" : fix === "checks" ? "Checks fixed" : "Conflicts resolved";
  return outcome.outcome === "refused" && outcome.detail !== undefined
    ? `${done}, but the merge was refused: ${outcome.detail}`
    : `${done}, but the pull request could no longer be merged.`;
}

/** The board with the projects its cards live in. */
interface BoardWorld {
  readonly board: BoardState | undefined;
  readonly projects: ReadonlyArray<BoardProject>;
}

/**
 * A card whose work was cancelled to make it a parent and whose
 * checkout is still there. Only an own-branch group legitimately holds a ready
 * worktree, and the decider refuses `target=own` until this one is reclaimed
 * and refuses dropping `own` while a group's integration worktree exists.
 */
function holdsCancelledWork(card: BoardCard): boolean {
  return boardCardWorktreeIsCancelledWork(card) && card.worktree?.status === "ready";
}

/** The children of `card` archived before it, with everything under them. */
function earlierArchivedSubtrees(
  cards: ReadonlyArray<BoardCard>,
  card: BoardCard,
): ReadonlyArray<BoardCard> {
  const out: BoardCard[] = [];
  const seen = new Set<string>([String(card.id)]);
  const walk = (parentId: BoardCardId, all: boolean) => {
    for (const child of cards) {
      if (child.parentCardId !== parentId || seen.has(String(child.id))) continue;
      if (!all && (child.archivedAt === null || child.archivedAt === card.archivedAt)) continue;
      seen.add(String(child.id));
      out.push(child);
      walk(child.id, true);
    }
  };
  walk(card.id, false);
  return out;
}

/**
 * The model/access override for the card's current stage, nearest group ancestor first, or
 * null when the workspace config governs. Handed down on the executor config rather than
 * folded into `model`, so only the executor knows how a review stage treats it.
 */
function cardStageModelOverride(
  board: BoardState,
  card: BoardCard,
): BoardCardStageModelOverride | null {
  return resolveBoardCardStageModelOverride({
    card,
    ancestors: boardCardAncestors(board, card),
    stageId: card.stage,
  });
}

/**
 * Whether the step row is a review-loop phase that settled `succeeded` while the card is still
 * in its review stage, so the loop may owe a phase nobody started. Only an owed `run` resumes,
 * without measuring base staleness: a failed final `advanceStage`, an owed `sync@N` and a failed
 * stage-entry kickoff stay parked until a human moves the card.
 */
function settledReviewPhase(
  board: BoardState,
  card: BoardCard,
  state: BoardCardStepState,
): boolean {
  if (state.status !== "succeeded" || parseReviewStepId(state.stepId) === null) return false;
  const stage = boardStageById(board, card.stage);
  return stage !== null && effectiveBoardStageRole(stage) === "review";
}

const spawnFailureError = (result: string | null) =>
  result === "no-agent-model"
    ? {
        lastError:
          "This stage resolves to a text-generation model, which can't run an agent: pick an agent model for the stage, or set a board default model in Settings → Board.",
      }
    : {};

/** Triage and adjudication steps, which never wait on a human. */
const isReviewDecidingStep = (state: Pick<BoardCardStepState, "stepId">): boolean =>
  boardReviewQuestionAnswer(state.stepId) !== null;

const make = Effect.gen(function* () {
  const crypto = yield* SecureRandom.SecureRandom;
  const boardEngine = yield* BoardEngine;
  const boardQueries = yield* BoardQueries;
  const threads = yield* ThreadGateway;
  const serverSettings = yield* ServerSettingsService;
  // T3o: worker-owned capacity (T3O-86). Optional: a harness without it runs every step
  // as soon as its worker is ready, with no limit.
  const capacityClient = yield* Effect.serviceOption(BoardCapacityClient);
  // T3o: this server's own capacity counts the board's local threads as board threads.
  const workerCapacity = yield* Effect.serviceOption(BoardWorkerCapacity);
  // Every git and forge operation for a card runs in the card's
  // workspace — this server's, or the worker it is placed on.
  const workspaces = yield* BoardWorkspaces;
  const workspaceFor = (card: Pick<BoardCard, "id" | "projectId">) => workspaces.forCard(card);
  const setupRunner = yield* BoardSetupScriptRunner;
  // Captured at construction, where the reference is in scope: `reconcile` runs on the worker
  // fiber in the caller's context. Defaults to `undefined`, so tests wire no activation.
  const serverActivation = yield* ServerActivation;
  // Each project's committed t3o.json, read from its checkout here.
  // CI steps run by the board itself, here or on a card's worker.
  const ciRunner = yield* BoardCiRunner;
  const workerConnections = yield* Effect.serviceOption(WorkerConnections);
  // T3o: this server's own threads, board or not, to keep builds off a busy board server (T3O-143).
  const localThreads = yield* Effect.serviceOption(LocalThreadGateway);

  const commandIdPrefix = (tag: string) => `server:board-${tag}:`;
  const commandId = (tag: string) =>
    crypto.uuidV4().pipe(Effect.map((uuid) => CommandId.make(`${commandIdPrefix(tag)}${uuid}`)));
  // T3o: what `clear-stall`'s recovered event is told apart by (T3O-161).
  const CLEAR_STALL_COMMAND_PREFIX = commandIdPrefix("clear-stall");
  const freshThreadId = crypto.uuidV4().pipe(Effect.map((uuid) => ThreadId.make(`thread-${uuid}`)));

  const readBoard = boardEngine.getReadModel.pipe(
    Effect.map((model): BoardState => model.board ?? EMPTY_BOARD_STATE),
  );

  /** Where a step runs: the worker its thread runs on, or — before it has one — the worker
      its card runs on. */
  const slotKeyFor = (
    board: BoardState,
    state: Pick<BoardCardStepState, "cardId" | "threadId" | "providerInstanceId">,
  ): { readonly workerId: BoardWorkerId; readonly providerInstanceId: ProviderInstanceId } => {
    const card = board.cards.find((candidate) => candidate.id === state.cardId);
    const link =
      state.threadId === null
        ? undefined
        : card?.threadLinks.find((candidate) => candidate.threadId === state.threadId);
    const workerId: BoardWorkerId =
      link !== undefined
        ? boardThreadLinkWorkerId(link)
        : card === undefined
          ? BOARD_LOCAL_WORKER_ID
          : boardCardEffectiveWorkerId(card);
    return { workerId, providerInstanceId: state.providerInstanceId };
  };

  /** The board with every project beside it — the one view a pass that reads
      both cards and project roots decides from. */
  const readModel = Effect.all([threads.projects(), boardEngine.getReadModel]).pipe(
    Effect.map(([projects, model]): BoardWorld => ({ projects, board: model.board })),
  );

  // T3o: one thread-state read per thread per sweep tick (T3O-108). Set only while a tick's
  // timeout and capacity sweeps run, and read only by their checks: a tick-scoped memo needs no
  // invalidation, and every other path keeps reading fresh.
  let tickThreadStates: Map<
    string,
    Effect.Effect<BoardThreadState | UnknownThreadState | null, ThreadReadError>
  > | null = null;
  const withTickThreadStates = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      if (tickThreadStates !== null) return effect;
      const memo = new Map<
        string,
        Effect.Effect<BoardThreadState | UnknownThreadState | null, ThreadReadError>
      >();
      tickThreadStates = memo;
      return effect.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (tickThreadStates === memo) tickThreadStates = null;
          }),
        ),
      );
    });
  /** `threads.threadState`, read once per tick while a sweep tick runs. */
  const sweepThreadState = Effect.fnUntraced(function* (threadId: ThreadId) {
    const memo = tickThreadStates;
    if (memo === null) return yield* threads.threadState(threadId);
    let read = memo.get(String(threadId));
    if (read === undefined) {
      read = yield* Effect.cached(threads.threadState(threadId));
      memo.set(String(threadId), read);
    }
    return yield* read;
  });

  /** A thread the board can still act on — present and not deleted — or
      undefined. `read` is the sweep tick's shared read where a sweep check asks. */
  const liveThread = (
    threadId: ThreadId,
    read: (
      threadId: ThreadId,
    ) => Effect.Effect<
      BoardThreadState | UnknownThreadState | null,
      ThreadReadError
    > = threads.threadState,
  ) =>
    read(threadId).pipe(
      Effect.flatMap((state) =>
        // T3o: a thread on a worker the board cannot reach is neither
        // gone nor alive, so no decision may be taken on it: surfaced as a
        // read failure until offline handling owns it.
        state === UNKNOWN_THREAD_STATE
          ? Effect.fail(
              new ThreadReadError({
                operation: "threadState",
                detail: `Thread ${threadId} is on a worker the board cannot reach.`,
              }),
            )
          : Effect.succeed(state === null || state.deleted ? undefined : state),
      ),
    );

  const dispatchAny = (command: BoardCommand) => boardEngine.dispatch(command);

  /** Log a failed command the caller treats as best-effort. */
  const logged = <E>(commandType: string, effect: Effect.Effect<unknown, E>) =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor dispatch failed", {
          commandType,
          cause: Cause.pretty(cause),
        }),
      ),
    );

  const dispatch = (command: BoardCommand) => logged(command.type, dispatchAny(command));

  /**
   * `dispatch`, but a refusal (`BoardCommandInvariantError` or `ThreadCommandRefusedError`) is
   * an expected answer logged quietly: these callers speculate and the refusal is their guard.
   * Other failures still warn. Returns whether the command landed, so a retrying caller can stop.
   */
  const optional = (
    commandType: string,
    effect: Effect.Effect<unknown, BoardDispatchError | ThreadCommandError>,
  ) =>
    effect.pipe(
      Effect.as(true),
      Effect.catchCause((cause) => {
        const refusal = Cause.findErrorOption(cause).pipe(
          Option.filter(
            (error) =>
              error._tag === "BoardCommandInvariantError" ||
              error._tag === "ThreadCommandRefusedError",
          ),
          Option.getOrUndefined,
        );
        return refusal === undefined
          ? Effect.logWarning("board supervisor dispatch failed", {
              commandType,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(false))
          : Effect.logDebug("board supervisor dispatch refused", {
              commandType,
              detail: refusal.detail,
            }).pipe(Effect.as(false));
      }),
    );
  const dispatchOptional = (command: BoardCommand) => optional(command.type, dispatchAny(command));

  /**
   * `dispatch`, answering the decider's refusal sentence, or `null` when the command landed. For
   * writes whose refusal must reach the user, not the log. Only an invariant refusal comes back;
   * any other failure is a fault, logged like any dispatch, never shown as a rule refusing.
   */
  const dispatchRefusal = (command: BoardCommand) =>
    dispatchAny(command).pipe(
      Effect.as<string | null>(null),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        const refusal = Cause.findErrorOption(cause).pipe(
          Option.filter((error) => error._tag === "BoardCommandInvariantError"),
          Option.getOrUndefined,
        );
        return refusal === undefined
          ? Effect.logWarning("board supervisor dispatch failed", {
              commandType: command.type,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as<string | null>(null))
          : Effect.succeed<string | null>(refusal.detail);
      }),
    );

  /** T3o: `dispatchRefusal` that also names a fault, so a gate action never reads one as a
      success (T3O-115). */
  const dispatchOutcome = (command: BoardCommand) =>
    dispatchAny(command).pipe(
      Effect.as<{ readonly kind: "landed" } | GateDispatchFailure>({ kind: "landed" }),
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        const refusal = Cause.findErrorOption(cause).pipe(
          Option.filter((error) => error._tag === "BoardCommandInvariantError"),
          Option.getOrUndefined,
        );
        if (refusal !== undefined) {
          return Effect.succeed<GateDispatchFailure>({ kind: "refused", detail: refusal.detail });
        }
        return Effect.logWarning("board supervisor dispatch failed", {
          commandType: command.type,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as<GateDispatchFailure>({ kind: "fault", detail: null }));
      }),
    );
  const gateBlockedBy = (failure: GateDispatchFailure) =>
    gateBlocked(failure.kind === "refused" ? "move-refused" : "fault", failure.detail);

  /** `dispatch`, but the caller learns whether the command LANDED. The plain
      helper above swallows a rejection, which is right for best-effort writes
      and wrong for the two commands a spawn is built from: a thread that was
      never created must not be recorded as the step's running thread. */
  const landed = <E>(commandType: string, effect: Effect.Effect<unknown, E>) =>
    effect.pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        // An interrupt-only cause is a teardown: the command's fate is unknown, and "did not land"
        // would make the caller compensate (delete a thread that may exist). Re-interrupt instead.
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("board supervisor dispatch failed", {
              commandType,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(false)),
      ),
    );
  const dispatchLanded = (command: BoardCommand) => landed(command.type, dispatchAny(command));

  const boardSettings = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.board ?? DEFAULT_BOARD_SETTINGS),
    Effect.catchCause(() => Effect.succeed(DEFAULT_BOARD_SETTINGS)),
  );

  /** T3o (T3O-124): whether readiness would run anything for a project (checks, or trust). */
  const readinessConfigured = (
    board: BoardState,
    settings: typeof DEFAULT_BOARD_SETTINGS,
    projectId: ProjectId,
  ) =>
    boardReadinessRequest(
      boardProjectStageConfig(board, projectId)?.resources ?? null,
      boardProjectTrustsReadinessScript(settings, projectId),
    ).configured;

  const fallbackModelSelectionFor = (projectId: ProjectId) =>
    boardFallbackModelSelection(serverSettings, projectId);

  // Threads spawned for a step whose admit was then rejected. An interrupt fired right after
  // spawn races provider session startup and no-ops, so `session.started` for an orphan
  // re-dispatches it. Entries clear on interrupt or the orphan's turn end, keeping the set bounded.
  const orphanedThreads = new Set<string>();
  const interruptOrphan = Effect.fn("board-supervisor-interruptOrphan")(function* (
    threadId: ThreadId,
  ) {
    yield* logged(
      "thread.interrupt",
      threads.interrupt({ commandId: yield* commandId("interrupt-orphan"), threadId }),
    );
  });

  // Threads unlinked while still alive: the one release `boardReleasedThreadIds` cannot derive
  // from the card. Entries clear the first time a settle lands.
  const abandonedThreads = new Set<string>();
  /** Thread → the interview run auto-plan interrupted to steer. Only
      that run's question, Stop and end are ignored; the next turn end clears it. */
  const steeredThreads = new Map<string, string>();
  /** Thread → an auto-plan instruction held until its usage limit lifts. */
  const deferredSteers = new Map<string, string>();
  /** Thread → the run the board interrupted to recover a review step that
      asked a question. Its Stop and question are the board's own; the
      next turn end clears it. */
  const boardInterruptedRuns = new Set<string>();
  /** Card → the `stepId attempt` whose question the board already answered:
      a second question in the same attempt is recovered instead.
      Keyed by card so a later step or attempt replaces it. */
  const answeredReviewQuestions = new Map<string, string>();
  const answeredReviewQuestion = (state: BoardCardStepState) =>
    answeredReviewQuestions.get(state.cardId) === `${state.stepId} ${state.attempt}`;
  /** The live thread is still running the run auto-plan interrupted. */
  const stillOnSteeredRun = Effect.fn("board-supervisor-stillOnSteeredRun")(function* (
    threadId: ThreadId,
  ) {
    const runId = steeredThreads.get(String(threadId));
    if (runId === undefined) return false;
    const shell = yield* liveThread(threadId).pipe(Effect.orElseSucceed(() => undefined));
    return shell?.activeTurnRef === runId;
  });

  /** Released threads the sweep found deleted, so later passes stop asking (over the wire, for a
      worker's). Only deleted: a thread has no undelete, while unarchive and idle compaction reopen
      a thread without a signal. Any signal for an id still evicts it. Empty at boot. */
  const knownDeletedThreads = new Set<string>();

  /**
   * The board's only settle. It re-derives the released set each pass, since an agent completes
   * its step mid-turn, when a settle is refused. One batch read of the still-open threads, then
   * `autoSettleCandidate`, keep an unacceptable settle from writing a rejected receipt per pass.
   */
  const releaseFinishedThreads = Effect.gen(function* () {
    const board = yield* readBoard;
    const released: Array<ThreadId> = [];
    const releasedNow = boardReleasedThreadIds(board, abandonedThreads);
    // A thread the board no longer releases is never asked about, so forget it.
    const stillReleased = new Set(releasedNow.map(String));
    for (const threadId of knownDeletedThreads) {
      if (!stillReleased.has(threadId)) knownDeletedThreads.delete(threadId);
    }
    for (const threadId of releasedNow) {
      if (!knownDeletedThreads.has(String(threadId))) {
        released.push(threadId);
        continue;
      }
      steeredThreads.delete(String(threadId));
      deferredSteers.delete(String(threadId));
      abandonedThreads.delete(String(threadId));
    }
    if (released.length === 0) return;
    const { open, unanswered, deleted } = yield* threads.openThreadIds(released);
    for (const threadId of deleted) knownDeletedThreads.add(String(threadId));
    for (const threadId of released) {
      steeredThreads.delete(String(threadId));
      deferredSteers.delete(String(threadId));
      // The thread's worker couldn't be asked, so an abandoned thread there is kept for the next pass.
      if (unanswered.has(threadId)) continue;
      if (!open.has(threadId)) {
        // Nothing left to ask about — and an abandoned thread that reaches this
        // is finished business, so stop carrying it.
        abandonedThreads.delete(String(threadId));
        continue;
      }
      const shell = yield* liveThread(threadId);
      // Busy is the common refusal, and it is why this is a sweep rather than a
      // single shot: the agent that just reported its step complete is still
      // mid-turn. An unanswered approval is the other one, and unlike busy it
      // can last for days — which is exactly the receipt-per-pass this avoids.
      if (shell === undefined || !shell.autoSettleCandidate) continue;
      const settled = yield* optional(
        "thread.settle",
        threads.settle({ commandId: yield* commandId("release-thread"), threadId, auto: true }),
      );
      if (settled) abandonedThreads.delete(String(threadId));
    }
  }).pipe(
    // Total, like the timeout sweep it rides with: a read-model hiccup must not
    // take down the handler that asked, and the next pass asks again anyway.
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: thread release failed", { cause: Cause.pretty(cause) }),
    ),
  );

  const isAfter = (candidate: string, floor: string): boolean => {
    const a = Date.parse(candidate);
    const b = Date.parse(floor);
    return Number.isFinite(a) && Number.isFinite(b) && a > b;
  };

  /**
   * Latest commit time unique to the card's own branch (`--not <base>`), or null on any error.
   * Scoped so base syncs (a sibling's merge) never count as this agent's heartbeat. An unresolvable
   * base answers null rather than falling back to the tip, so it shields nothing.
   */
  const latestBranchCommitIso = (card: BoardCard, worktreePath: string, baseRefName: string) =>
    workspaceFor(card).pipe(
      Effect.flatMap((workspace) => workspace.branchHeartbeat({ worktreePath, baseRefName })),
      Effect.map((heartbeat) => heartbeat.committedAt),
      Effect.catchCause(() => Effect.succeed(null as string | null)),
    );

  /**
   * T3o (T3O-126): whether a tracked file in the card's worktree is changed. Untracked files
   * don't count, as in CI's own check. A failed probe, or a worker too old to tell tracked
   * from untracked, reads as dirty: a flaky verdict resumes only on a tree provably unchanged.
   */
  const ciWorktreeDirty = (card: BoardCard, worktreePath: string, baseRefName: string) =>
    workspaceFor(card).pipe(
      Effect.flatMap((workspace) =>
        workspace.probeWorktreeDurability({
          worktreePath,
          baseRefName,
          branch: card.worktree?.branch ?? baseRefName,
          mergedPullRequestNumbers: [],
          openPullRequestNumber: null,
          baseAlreadyFetched: true,
        }),
      ),
      Effect.map((facts) => facts.hasTrackedChanges ?? facts.hasWorkingTreeChanges),
      Effect.catchCause(() => Effect.succeed(true)),
    );

  /**
   * T3o (T3O-126): whether the card's branch is provably the code it was at `since`: no branch
   * commit after it and no tracked change. Anything it can't read answers no.
   */
  const ciCodeUnchangedSince = Effect.fn("board-supervisor-ciCodeUnchangedSince")(function* (
    card: BoardCard,
    since: string,
  ) {
    const worktreePath = card.worktree?.path ?? null;
    const baseRefName = card.worktree?.baseRefName ?? null;
    if (worktreePath === null || baseRefName === null) return false;
    const committedAt = yield* latestBranchCommitIso(card, worktreePath, baseRefName);
    if (committedAt !== null && isAfter(committedAt, since)) return false;
    return !(yield* ciWorktreeDirty(card, worktreePath, baseRefName));
  });

  /** The step thread's cached todo row, or null. Best-effort: a
      snapshot query built without the board factory (upstream test mocks) or a
      read failure both answer "no list", which reads as "no progress" — the
      conservative direction. */
  const threadTodoState = Effect.fn("board-supervisor-threadTodoState")(function* (
    threadId: ThreadId | null,
  ) {
    if (threadId === null) return null;
    return yield* boardQueries
      .boardThreadTodo(threadId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
  });

  /**
   * When the step thread last produced output, or null on a missing read model or failure.
   * Liveness, not progress: only the timeout sweep reads it, so a thrashing agent still climbs
   * the stall ladder.
   */
  const threadLastSignalAt = Effect.fn("board-supervisor-threadLastSignalAt")(function* (
    threadId: ThreadId | null,
  ) {
    if (threadId === null) return null;
    return yield* threads
      .lastSignalAt(threadId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
  });

  /**
   * Whether a turn was requested on the step's thread since `lastNudgeAt ?? startedAt` and has
   * not begun. Its completion is then one the human already moved past, and nothing would
   * re-resume a park on it. `session.activeTurnId` cannot see this window. A read failure
   * answers false.
   */
  const supersededByPendingTurn = Effect.fn("board-supervisor-supersededByPendingTurn")(function* (
    state: BoardCardStepState,
  ) {
    if (state.threadId === null) return false;
    const floor = state.lastNudgeAt ?? state.startedAt;
    if (floor === null) return false;
    const requestedAt = yield* threads
      .pendingTurnStartAt(state.threadId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    return requestedAt !== null && isAfter(requestedAt, floor);
  });

  /**
   * The step thread's todo list advanced, or a commit landed on the card's branch, since
   * `lastNudgeAt`. The first stall has no nudge window, so never counts. Kept out of the pure
   * `recoveryDecision`.
   */
  const resolveProgressedSinceLastNudge = Effect.fn(
    "board-supervisor-resolveProgressedSinceLastNudge",
  )(function* (state: BoardCardStepState, card: BoardCard) {
    if (state.lastNudgeAt === null) return false;
    return yield* progressedSince(state, card, state.lastNudgeAt);
  });

  /** The progress signal itself, measured from any instant: the step thread's
      todo list advanced, or a commit unique to the card's branch landed, after
      `since`. */
  const progressedSince = Effect.fn("board-supervisor-progressedSince")(function* (
    state: BoardCardStepState,
    card: BoardCard,
    since: string,
  ) {
    const todo = yield* threadTodoState(state.threadId);
    if (todo?.advancedAt != null && isAfter(todo.advancedAt, since)) return true;
    return yield* committedSince(state, card, since);
  });

  /**
   * A commit unique to the card's branch landed after `since`. Background-wait check-ins read
   * only this half: answering one is itself a todo edit, which would restart the schedule forever.
   */
  const committedSince = Effect.fn("board-supervisor-committedSince")(function* (
    state: BoardCardStepState,
    card: BoardCard,
    since: string,
  ) {
    // A commit counts too; only a build-mode step has a worktree to
    // inspect, and only a commit unique to the card's branch is its agent's
    // work — otherwise a sibling's merge, synced in from the base,
    // would reset this card's stall counter.
    const worktreePath = card.worktree?.path ?? null;
    const baseRefName = card.worktree?.baseRefName ?? null;
    if (state.mode !== "build" || worktreePath === null || baseRefName === null) return false;
    const committedAt = yield* latestBranchCommitIso(card, worktreePath, baseRefName);
    return committedAt !== null && isAfter(committedAt, since);
  });

  /**
   * Whether the agent stopped with a question for a human. Only an assistant message since
   * `lastNudgeAt ?? startedAt` counts, so a silent turn never re-parks on an answered question.
   * A read failure, or no message, answers false.
   */
  const endedWithQuestion = Effect.fn("board-supervisor-endedWithQuestion")(function* (
    state: Pick<BoardCardStepState, "threadId" | "lastNudgeAt" | "startedAt">,
  ) {
    const threadId = state.threadId;
    if (threadId === null) return false;
    const message = yield* threads
      .latestAssistantMessage(threadId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (message === null) return false;
    const since = state.lastNudgeAt ?? state.startedAt;
    if (since !== null && !isAfter(message.createdAt, since)) return false;
    return boardTextEndsWithQuestion(message.text);
  });

  /** The card + step the reactor is watching for a given thread, or null. */
  const stepThreadCard = (
    board: BoardState,
    threadId: ThreadId,
  ): { readonly card: BoardCard; readonly state: BoardCardStepState } | null => {
    const state = (board.stepStates ?? []).find((entry) => entry.threadId === threadId);
    if (state === undefined) return null;
    const card = board.cards.find((candidate) => candidate.id === state.cardId);
    return card === undefined ? null : { card, state };
  };

  const projectCwd = (board: BoardWorld, card: BoardCard): string | null => {
    const project = board.projects.find((entry) => entry.id === card.projectId);
    return project?.workspaceRoot ?? null;
  };

  /** A card's Automation toggles off the board alone. Board-wide
      auto-merge lives in settings; a caller that needs Auto-merge reads
      `automationOf`. */
  const automationIn = (board: BoardState, card: BoardCard): BoardResolvedAutomation =>
    resolveBoardCardAutomationIn({ board, card, boardWideAutoMerge: false });

  /**
   * The human-in-the-loop stance for a stage's first-entry run: the build role reads the
   * per-card toggle, other stages their own setting. Re-entry is the caller's to force.
   */
  const resolveHumanInLoop = (
    board: BoardState,
    settings: BoardSettings,
    card: BoardCard,
    exec: BoardStageExecution,
  ): boolean => {
    const stage = boardStageById(board, card.stage);
    const role = stage === null ? null : effectiveBoardStageRole(stage);
    // The build reads the shared rule the card detail's hint shows: a person's explicit
    // toggle wins, else Auto-build runs it unattended (T3O-150). An auto-planned card is
    // planned unattended — nobody is there to answer.
    if (role === "build") {
      return boardBuildHumanInLoop({
        explicit: card.humanInLoop,
        autoBuild: automationIn(board, card).autoBuild.value,
        exec,
        hasPlan: isBoardCardPlanned(board, card.id),
      }).value;
    }
    if (
      role === "plan" &&
      (isBoardCardAutoPlanPending(card) ||
        automationIn(board, card).autoPlan.value ||
        reviewRunsUnattended(card, boardCardStepState(board, card.id)))
    ) {
      return false;
    }
    return exec.humanInLoop;
  };

  /** A started plan review on the card's plan step runs unattended: nobody answers it. */
  const reviewRunsUnattended = (card: BoardCard, state: BoardCardStepState | null) =>
    state !== null &&
    state.stepId === card.stage &&
    state.planReviewStartedAt !== undefined &&
    card.planReview?.enabled === true &&
    card.planReview.unattended === true;

  /** Whether the card already has a live (non-tombstoned) linked thread for a
      stage's step: auto-kickoff is suppressed so a manually adopted thread
      is never trampled. The step's role is the stage id. */
  const hasLiveStageThread = (card: BoardCard, stageId: string): boolean =>
    card.threadLinks.some((link) => link.role === stageId && isLiveBoardCardThreadLink(link));

  // Send a follow-up turn (recovery nudge or escalation question) to an
  // existing step thread.
  const sendTurn = Effect.fn("board-supervisor-sendTurn")(function* (input: {
    readonly threadId: ThreadId;
    readonly text: string;
    /**
     * Inert for existing threads today; passing the step's real value keeps the "board never
     * forces full-access" invariant true at every dispatch.
     */
    readonly runtimeMode: BoardCardStepState["runtimeMode"];
    /** `steer` for an instruction that is moot once the running turn ends. */
    readonly delivery?: "steer";
  }) {
    yield* logged(
      "thread.send",
      threads.send({
        commandId: yield* commandId("recover-turn"),
        threadId: input.threadId,
        text: input.text,
        attachments: [],
        runtimeMode: input.runtimeMode,
        interactionMode: "default",
        ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
      }),
    );
  });

  /**
   * Report a worktree failure onto the card with an actionable reason, including pre-flight
   * arms that fail before a worktree record exists, so it is visible in the activity rail.
   */
  const failWorktree = Effect.fn("board-supervisor-failWorktree")(function* (
    card: BoardCard,
    error: string,
  ) {
    yield* dispatch({
      type: "board.card.fail-worktree",
      commandId: yield* commandId("fail-worktree"),
      cardId: card.id,
      error,
      createdAt: yield* nowIso,
    });
  });

  // `defaultBranch === ""` is the failure signal; `detachedHead` and `unbornBranch`
  // disambiguate the message. `unavailable` is an unreachable worker, so nothing is reported.
  const resolveDefaultBranch = (workspace: BoardCardWorkspace) =>
    workspace.resolveDefaultBranch({}).pipe(
      Effect.map((resolved) => ({ ...resolved, unavailable: false })),
      Effect.catch((error) =>
        Effect.succeed({
          defaultBranch: "",
          detachedHead: false,
          unbornBranch: "",
          checkoutPath: workspace.checkoutPath ?? "",
          unavailable: error._tag === "WorkerUnavailable",
        }),
      ),
      Effect.catchCause(() =>
        Effect.succeed({
          defaultBranch: "",
          detachedHead: false,
          unbornBranch: "",
          checkoutPath: workspace.checkoutPath ?? "",
          unavailable: false,
        }),
      ),
    );

  // Why `resolveDefaultBranch` found nothing, in words that name the fix.
  // Shared by card and integration-branch provisioning so both say the same.
  const noDefaultBranchReason = (
    cwd: string,
    resolved: { readonly detachedHead: boolean; readonly unbornBranch: string },
    what: string,
  ) =>
    resolved.detachedHead
      ? `The project checkout at ${cwd} is on a detached HEAD, so there is no branch to cut ${what} from.`
      : resolved.unbornBranch !== ""
        ? `${cwd} has no commits yet, so there is no branch to cut ${what} from. Make a first commit on '${resolved.unbornBranch}'.`
        : `${cwd} is not a git repository, or has no commits yet, so there is no branch to cut ${what} from.`;

  /**
   * Make sure `base` names a local branch, creating it from `<remote>/<base>` when only the
   * remote has it. Answers whether the caller may cut from it, or `unavailable`.
   */
  const ensureLocalBaseBranch = (workspace: BoardCardWorkspace, base: string) =>
    workspace.ensureLocalBaseBranch({ base }).pipe(
      Effect.map((result): boolean | "unavailable" => result.exists),
      Effect.catch((error) =>
        Effect.succeed<boolean | "unavailable">(
          error._tag === "WorkerUnavailable" ? "unavailable" : false,
        ),
      ),
      Effect.catchCause(() => Effect.succeed<boolean | "unavailable">(false)),
    );

  // Answers the worktree path, or why not; `stuck` parks the step, `transient` retries next pass.
  // T3o: the placement gate (T3O-87), on every path that creates a card worktree: rank, base
  // checks on the top candidate with no claim, claim, record the placement, then provision.
  const ensureWorktree = Effect.fn("board-supervisor-ensureWorktree")(function* (
    card: BoardCard,
    claimFor: {
      readonly providerInstanceId: string | null;
      readonly force: boolean;
      /** CI waits through its own retry, so it takes no hold that no step keeps. */
      readonly noHolds?: boolean;
    } = { providerInstanceId: null, force: false },
    pass: PlacementPass = freshPlacementPass(),
  ) {
    if (card.worktree !== null && card.worktree.status === "ready" && card.worktree.path !== null) {
      return { kind: "ready", path: card.worktree.path } as WorktreeOutcome;
    }
    const stuck = (reason: string) =>
      failWorktree(card, reason).pipe(Effect.as<WorktreeOutcome>({ kind: "stuck", reason }));
    // A worker the board cannot reach is no fault of the repository.
    // Nothing is reported, no attempt is spent, and the next pass retries.
    const unreachable = { kind: "transient" } as WorktreeOutcome;
    // A provision the worker dropped mid-way resumes on the slice it
    // already recorded, where it was placed: `provision-worktree` would be refused for a
    // worktree still `provisioning`, and re-dispatching it would count an attempt.
    if (
      card.worktree !== null &&
      card.worktree.status === "provisioning" &&
      interruptedProvisions.has(String(card.id))
    ) {
      const workspace = yield* workspaces.forWorker(
        card.placedWorkerId ?? BOARD_LOCAL_WORKER_ID,
        card.projectId,
      );
      if (workspace.checkoutPath === null) return yield* stuck(noWorkspaceFolderReason(workspace));
      // A resumed provision resends its original claim (T3O-86). The record it replaced is
      // gone, so an expired claim restores the branch as reclaimed: never lost to a fresh cut.
      return yield* provisionOnWorkspace(
        card,
        workspace,
        { branch: card.worktree.branch, baseRefName: card.worktree.baseRefName },
        yield* persistedProvisionClaim(card, claimFor.providerInstanceId),
        { ...card.worktree, status: "reclaimed", path: null },
        card.group === null && (yield* remoteHasBranch(workspace, card.worktree.branch)),
      );
    }
    const branch = boardCardWorktreeBranchName(card);
    // A live split's child retries the integration-branch creation before resolving its base:
    // approval fires it once and may have failed. Keyed on the parent's state, not a null base.
    // `parentFailure` is quoted in the child's "no base" reason: the fix is in the parent's repo.
    let parentFailure: {
      readonly key: string;
      readonly reason: string;
      readonly transient: boolean;
    } | null = null;
    if (card.parentCardId !== null) {
      const board = yield* readBoard;
      // The group whose integration branch this card is cut from:
      // the nearest own-target ancestor; inherit groups pass through.
      const parent = boardCardIntegrationAncestor(board, card) ?? undefined;
      const buildStage = boardStageWithRole(board, "build");
      const branchLive =
        parent?.worktree != null &&
        parent.worktree.status !== "failed" &&
        parent.worktree.status !== "reclaimed";
      if (
        parent !== undefined &&
        parent.archivedAt === null &&
        buildStage !== null &&
        parent.stage === buildStage.stageId &&
        !branchLive
      ) {
        const failure = yield* ensureIntegrationBranch(parent);
        // The parent's worker is out of reach: retried next pass, unreported.
        if (failure?.unavailable === true) return unreachable;
        if (failure !== null) parentFailure = { key: parent.key, ...failure };
      }
    }
    // T3o: until the one-time upgrade has run the board claims no new placement (T3O-86).
    if (
      Option.isSome(capacityAdmission) &&
      card.group === null &&
      !claimFor.force &&
      !(yield* capacityUpgradeDone)
    ) {
      const hold: CapacityHold = {
        queuedBy: "capacity",
        detail: { workerId: card.pinnedWorkerId ?? BOARD_LOCAL_WORKER_ID },
        blocksWorker: false,
      };
      return { kind: "held", hold } as WorktreeOutcome;
    }
    // Holds go only where the card may be placed, so they see its unpushed home too.
    const homed = card.group !== null ? card : yield* withUnpushedHome(card);
    // A group card's integration work is cut on the board server or on its pin, with no claim.
    const ranked =
      card.group !== null
        ? {
            kind: "ranked" as const,
            ranked: [{ workerId: card.pinnedWorkerId ?? BOARD_LOCAL_WORKER_ID, reason: "group" }],
            heldByCard: new Set<BoardWorkerId>(),
            context: null,
          }
        : yield* rankCandidates(homed, claimFor, pass);
    if (ranked.kind === "wait") {
      const holding = yield* askHolds(homed, claimFor, ranked.context, pass);
      return { kind: "held", hold: holding ?? ranked.hold } as WorktreeOutcome;
    }
    let lastHold: CapacityHold | null = null;
    const folderless: Array<BoardCardWorkspace> = [];
    // The first checkout with no base to cut from: the card is stuck only if no other can take it.
    let baseMissing: string | null = null;
    for (const candidate of ranked.ranked) {
      const workspace = yield* workspaces.forWorker(candidate.workerId, card.projectId);
      const cwd = workspace.checkoutPath;
      // Pre-flight failures report onto the card, not the server log: the card is where the
      // human is looking.
      if (cwd === null) {
        folderless.push(workspace);
        continue;
      }
      const checkout = checkoutKey(candidate.workerId, card.projectId);
      const resolved = yield* passDefaultBranch(checkout, workspace);
      if (resolved.unavailable) continue;
      const { defaultBranch } = resolved;
      const baseRefName = resolveBoardCardBaseRef({
        card,
        cards: (yield* readBoard).cards,
        defaultBranch,
      });
      if (baseRefName === null && defaultBranch !== "" && parentFailure?.transient === true) {
        // git itself failed cutting the parent's branch: the next build attempt
        // is the retry, exactly as for this card's own `git worktree add`.
        yield* failWorktree(
          card,
          `The parent card ${parentFailure.key} has no integration branch yet. ${parentFailure.reason}`,
        );
        return { kind: "transient", reason: parentFailure.reason } as WorktreeOutcome;
      }
      if (baseRefName === null || defaultBranch === "") {
        // Say WHICH of the four ways base-ref resolution failed — "could not
        // resolve the base branch" is true but unactionable, and the four have
        // different fixes (commit the parent's work, check out a branch, make a
        // first commit in an empty repository, run `git init`).
        if (baseRefName !== null) {
          // This checkout's problem: another candidate may still have a branch.
          baseMissing ??= noDefaultBranchReason(cwd, resolved, "the card's branch");
          continue;
        }
        return yield* stuck(
          parentFailure !== null
            ? `The parent card ${parentFailure.key} has no integration branch, so there is no base to cut this card's branch from. ${parentFailure.reason}`
            : "The parent card has no branch yet, so there is no base to cut this card's branch from.",
        );
      }
      // The base must exist locally: `measureBaseTip`, `pullMergedBaseBranch` and the rebase all
      // use it as a local name and break silently on a remote-qualified one.
      const baseExists = yield* passEnsureLocalBaseBranch(checkout, workspace, baseRefName);
      if (baseExists === "unavailable") continue;
      if (!baseExists) {
        // Never fall back to the default. A card pinned to `release/2.4` that
        // silently builds off `main` is worse than a card that does not build,
        // and this path is card-visible and retryable. Another candidate may have it.
        baseMissing ??= `The card's base branch '${baseRefName}' does not exist in ${cwd}, locally or on a remote, so there is nothing to cut the card's branch from.`;
        continue;
      }
      // T3o: a later card's hold gives way to this earlier one if its claim is granted (T3O-87).
      const laterHolder = laterHolderOn(card, candidate.workerId, pass);
      // T3o: a held worker starts the card early (T3O-87).
      const startsEarly = ranked.kind === "ranked" && ranked.heldByCard.has(candidate.workerId);
      // T3o: the placement claim, on this candidate only once its base checks pass (T3O-86/87).
      const placement =
        Option.isNone(capacityAdmission) || card.group !== null
          ? ({ kind: "none" } as const)
          : yield* capacityAdmission.value.placementClaim(
              card,
              candidate.workerId,
              claimFor.providerInstanceId,
              claimFor.force,
              startsEarly,
              laterHolder,
            );
      if (placement.kind === "granted" && laterHolder !== null) {
        forgetHold(laterHolder, candidate.workerId);
      }
      if (placement.kind === "held") {
        lastHold = placement.hold;
        continue;
      }
      if (placement.kind === "unavailable") continue;
      // This pass's grants on the worker, with this one added (1) or taken back (-1).
      const charge = (sign: 1 | -1) => {
        if (placement.kind !== "granted") return;
        const before = pass.grants.get(candidate.workerId) ?? ZERO_BOARD_RESOURCE_PROFILE;
        pass.grants.set(candidate.workerId, {
          cpuCores: before.cpuCores + sign * placement.profile.cpuCores,
          ramGiB: before.ramGiB + sign * placement.profile.ramGiB,
          diskGB: before.diskGB + sign * placement.profile.diskGB,
        });
      };
      charge(1);
      const repositoryKey = yield* projectRepositoryKey(card.projectId);
      const provisionClaim =
        placement.kind === "granted"
          ? {
              claimId: placement.claimId,
              seq: 0,
              cardId: card.id,
              repositoryKey,
              ...(repositoryKey === null ? { projectId: String(card.projectId) } : {}),
              profile: placement.profile,
              providerInstanceId: claimFor.providerInstanceId,
              ...(claimFor.force ? { force: true } : {}),
              ...(startsEarly ? { hold: true } : {}),
            }
          : card.group !== null && Option.isSome(capacityAdmission)
            ? // A group card takes no claim and creates no record: a claim of nothing.
              {
                claimId: `${card.id}:group`,
                seq: 0,
                cardId: card.id,
                repositoryKey: null,
                profile: ZERO_BOARD_RESOURCE_PROFILE,
                providerInstanceId: null,
              }
            : null;
      // A card with a recorded branch (re-placed, or a Done card back in Building) starts from
      // its remote branch when the remote has it, else from base.
      const fromRemote =
        card.group === null &&
        card.worktree !== null &&
        (yield* remoteHasBranch(workspace, branch));
      // T3o: placement is recorded here and only here, with the grant and why (T3O-87).
      const placed = yield* dispatchOptional({
        type: "board.card.place",
        commandId: yield* commandId("place"),
        cardId: card.id,
        workerId: candidate.workerId,
        reason: candidate.reason,
        ...(placement.kind === "granted"
          ? { grantedProfile: placement.profile, heavyGranted: true, claimId: placement.claimId }
          : {}),
        createdAt: yield* nowIso,
      });
      if (!placed) {
        // Its claim lapses unused on the worker; the next candidate may still take the card.
        charge(-1);
        continue;
      }
      // T3o: placed: its other holds go at once; the provision consumes this one (T3O-87).
      yield* releaseCardHolds(String(card.id), candidate.workerId);
      // Observe the provision dispatch: a rejected command (e.g. the worktree is
      // not in a provisionable state) must abort BEFORE the git effect, or the
      // tree lands on disk untracked while `record-worktree` is then rejected too.
      const provisionAccepted = yield* boardEngine
        .dispatch({
          type: "board.card.provision-worktree",
          commandId: yield* commandId("provision-worktree"),
          cardId: card.id,
          branch,
          baseRefName,
          createdAt: yield* nowIso,
        })
        .pipe(
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning("board supervisor: provision-worktree rejected; skipping git work", {
              cardId: card.id,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(false)),
          ),
        );
      if (!provisionAccepted) {
        charge(-1);
        return unreachable;
      }
      return yield* provisionOnWorkspace(
        card,
        workspace,
        { branch, baseRefName },
        provisionClaim,
        card.worktree,
        fromRemote,
      );
    }
    // No candidate has a checkout of the project: say so, rather than wait without a reason.
    const [firstFolderless] = folderless;
    if (
      lastHold === null &&
      firstFolderless !== undefined &&
      folderless.length === ranked.ranked.length
    ) {
      return yield* stuck(noWorkspaceFolderReason(firstFolderless));
    }
    if (lastHold === null && baseMissing !== null) return yield* stuck(baseMissing);
    if (lastHold === null) return unreachable;
    // Every candidate refused its claim: the card asks for holds as it would with none.
    const holding =
      ranked.context === null ? null : yield* askHolds(homed, claimFor, ranked.context, pass);
    return { kind: "held", hold: holding ?? lastHold } as WorktreeOutcome;
  });

  /** Whether the remote has a card's branch, read from the candidate's checkout. */
  const remoteHasBranch = (workspace: BoardCardWorkspace, branch: string) =>
    workspace.remoteBranchTip({ branch }).pipe(
      Effect.map((tip) => tip !== null),
      Effect.catchCause(() => Effect.succeed(false)),
    );

  /**
   * T3o: a reclaimed card whose branch never reached the remote has its commits only on the
   * worker it last ran on, so it ranks as pinned there; a human's pin, or a worker since
   * removed, still wins. A failed re-provision of one keeps its home; a fresh card's failed
   * first provision has no commits there, so it ranks freely.
   */
  const withUnpushedHome = Effect.fn("board-supervisor-withUnpushedHome")(function* (
    card: BoardCard,
  ) {
    const last = card.placedWorkerId;
    if (
      card.pinnedWorkerId !== null ||
      last === null ||
      card.worktree === null ||
      !boardWorktreeKeepsHome(card.worktree)
    ) {
      return card;
    }
    const board = yield* readBoard;
    if (
      last !== BOARD_LOCAL_WORKER_ID &&
      !(board.workers ?? []).some((worker) => worker.id === last)
    ) {
      return card;
    }
    const workspace = yield* workspaces.forWorker(last, card.projectId);
    if (yield* remoteHasBranch(workspace, card.worktree.branch)) return card;
    return { ...card, pinnedWorkerId: last };
  });

  /**
   * T3o: no thread on this server is running work, board or not, other than the card's own (its
   * planning turn may still be finishing). A thread waiting on a human runs nothing. Unreadable
   * counts as busy (T3O-143).
   */
  const boardServerIdle = Effect.fn("board-supervisor-boardServerIdle")(function* (
    card: BoardCard,
  ) {
    if (Option.isNone(localThreads)) return false;
    const gateway = localThreads.value;
    const busy = yield* gateway
      .listBusyThreadIds()
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (busy === null) return false;
    const own = new Set(card.threadLinks.map((link) => String(link.threadId)));
    for (const threadId of busy) {
      if (own.has(String(threadId))) continue;
      const state = yield* gateway
        .threadState(threadId)
        .pipe(Effect.catchCause(() => Effect.undefined));
      if (state === undefined) return false;
      if (state !== null && !state.deleted && threadRunsWork(state)) return false;
    }
    return true;
  });

  /**
   * T3o: the workers a card may be placed on now, in order, or why it waits (T3O-87). Reads the
   * board's worker summary and each worker's last capacity snapshot, less this pass's grants.
   */
  const rankCandidates = Effect.fn("board-supervisor-rankCandidates")(function* (
    card: BoardCard,
    claimFor: { readonly providerInstanceId: string | null; readonly force: boolean },
    pass: PlacementPass,
  ) {
    const board = yield* readBoard;
    const workersState = yield* workersNow;
    const settingsNow = yield* boardSettings;
    const repositoryKey = yield* projectRepositoryKey(card.projectId);
    const profile = requestedProfileOf(board, card);
    const facts: Array<PlacementWorkerFacts> = [];
    const closedWorkers = yield* closedWorkersNow;
    const activeCards = activeCardsByWorker(board, String(card.id));
    const labelOf = (workerId: BoardWorkerId) =>
      workerId === BOARD_LOCAL_WORKER_ID
        ? "this server"
        : ((board.workers ?? []).find((worker) => worker.id === workerId)?.label ?? workerId);
    for (const workerId of [
      BOARD_LOCAL_WORKER_ID,
      ...(board.workers ?? []).map((worker) => worker.id),
    ]) {
      const snapshot = Option.isSome(capacityClient)
        ? yield* capacityClient.value.latest(workerId)
        : null;
      // A card pinned here still ranks here, so it reads as too big rather than no ready worker.
      if (
        workerId === BOARD_LOCAL_WORKER_ID &&
        card.pinnedWorkerId !== BOARD_LOCAL_WORKER_ID &&
        !localIsBuildCandidate(snapshot?.declared ?? null)
      ) {
        continue;
      }
      facts.push(
        placementFacts({
          workerId,
          label: labelOf(workerId),
          gate: boardPlacementGate({
            workerId,
            workers: workersState,
            projectRepositoryKey: repositoryKey,
            providerInstanceId: claimFor.providerInstanceId as ProviderInstanceId | null,
          }).kind,
          snapshot,
          repositoryKey,
          projectId: String(card.projectId),
          readinessConfigured: readinessConfigured(board, settingsNow, card.projectId),
          providerInstanceId: claimFor.providerInstanceId,
          granted: pass.grants.get(workerId) ?? null,
          // T3o: closed when held for another card, or a grow hold waits there (T3O-87).
          closed:
            closedWorkers.has(workerId) ||
            (snapshot?.hold?.closed === true &&
              snapshot.hold.cardId !== String(card.id) &&
              laterHolderOn(card, workerId, pass) === null),
          activeCards: activeCards.get(workerId)?.size ?? 0,
          // Assumed busy until a ranking it could change reads it (below).
          threadsBusy: workerId === BOARD_LOCAL_WORKER_ID,
        }),
      );
    }
    // Which builds count depends only on the repository, so the pass computes it once per one.
    const warmKey =
      repositoryKey === null ? `project\0${card.projectId}` : `repo\0${repositoryKey}`;
    let warm = pass.warm?.get(warmKey);
    if (warm === undefined) {
      const keys = new Map<ProjectId, string | null>();
      for (const candidate of board.cards) {
        if (!keys.has(candidate.projectId)) {
          keys.set(candidate.projectId, yield* projectRepositoryKey(candidate.projectId));
        }
      }
      const now = Date.parse(yield* nowIso);
      warm = warmWorkers({
        builds: boardBuildHistory({
          board,
          buildStageId: boardStageWithRole(board, "build")?.stageId ?? null,
          sameRepository: (projectId) =>
            projectId === card.projectId ||
            (repositoryKey !== null && keys.get(projectId) === repositoryKey),
          now,
        }),
        now,
      });
      pass.warm?.set(warmKey, warm);
    }
    const project = yield* threads
      .project(card.projectId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    // T3o: never on a worker this board holds for an earlier card (T3O-87).
    const heldByCard = placementHoldsOf(card.id);
    const heldForOthers = heldForEarlier(card, pass);
    const rank = () =>
      rankPlacement({
        workers: facts,
        profile,
        warm,
        pinnedWorkerId: card.pinnedWorkerId,
        repositoryLabel: project?.title ?? "this project",
        force: claimFor.force,
        excluded: claimFor.force ? new Set() : new Set(heldForOthers.keys()),
        heldByCard,
      });
    let result = rank();
    if (boardServerIdlenessMatters(result.ranked, facts) && (yield* boardServerIdle(card))) {
      const index = facts.findIndex((worker) => worker.workerId === BOARD_LOCAL_WORKER_ID);
      facts[index] = { ...facts[index]!, threadsBusy: false };
      result = rank();
    }
    const context = {
      facts,
      profile,
      placementOrder: result.ranked.map((entry) => entry.workerId),
    };
    if (result.ranked.length > 0) {
      return { kind: "ranked" as const, ranked: result.ranked, heldByCard, context };
    }
    const wait = placementWait({ verdicts: result.verdicts, pinned: card.pinnedWorkerId !== null });
    // "build-01 is reserved for T3O-90": the worker that rules this card out is held for an
    // earlier card of this board.
    const reservedFor =
      wait.kind === "queued" && wait.workerId !== null
        ? heldForOthers.get(wait.workerId)
        : undefined;
    return {
      kind: "wait" as const,
      hold:
        reservedFor !== undefined && wait.kind === "queued" && wait.workerId !== null
          ? ({
              queuedBy: "reserved",
              detail: { workerId: wait.workerId, behindCardId: reservedFor },
              blocksWorker: false,
            } satisfies CapacityHold)
          : wait.kind === "queued" && wait.reason === "closed" && wait.workerId !== null
            ? ({
                queuedBy: "reserved",
                detail: { workerId: wait.workerId },
                blocksWorker: false,
              } satisfies CapacityHold)
            : placementHold(wait, claimFor.providerInstanceId),
      context,
    };
  });

  // ── Holds (T3O-87) ─────────────────────────────────────────────────

  /** T3o: the holds this board asked for, per card and worker (T3O-87). In memory: after a
      restart or reconnect, holds a snapshot shows as this board's are kept or released. */
  const boardHolds = new Map<
    string,
    Map<
      BoardWorkerId,
      {
        readonly kind: "placement" | "grow";
        readonly input: BoardCapacityHoldInput;
        readonly until: string | null;
        /** When the worker last granted it (epoch ms), or null for a hold adopted unasked. */
        readonly askedAt: number | null;
      }
    >
  >();
  const placementHoldsOf = (cardId: BoardCardId): ReadonlySet<BoardWorkerId> =>
    new Set(
      [...(boardHolds.get(String(cardId)) ?? new Map())]
        .filter(([, entry]) => entry.kind === "placement")
        .map(([workerId]) => workerId),
    );
  const boardHoldingWorkers = (): ReadonlySet<BoardWorkerId> =>
    new Set(
      [...boardHolds.values()].flatMap((byWorker) =>
        [...byWorker].filter(([, entry]) => entry.kind === "placement").map(([id]) => id),
      ),
    );
  /** Holds this board let go of, by `card|worker`, with the snapshot time (`at`) the hold
      refresh first saw after: a snapshot that old can still name the card, and is no reason to
      adopt it again. Null until the refresh has looked. */
  const releasedHolds = new Map<string, string | null>();
  const forgetHold = (cardId: string, workerId: BoardWorkerId) => {
    if (boardHolds.get(cardId)?.has(workerId) === true) {
      releasedHolds.set(`${cardId}|${workerId}`, null);
    }
    const byWorker = boardHolds.get(cardId);
    byWorker?.delete(workerId);
    if (byWorker !== undefined && byWorker.size === 0) boardHolds.delete(cardId);
  };
  const noteHold = (
    cardId: string,
    workerId: BoardWorkerId,
    entry: {
      readonly kind: "placement" | "grow";
      readonly input: BoardCapacityHoldInput;
      readonly until: string | null;
      readonly askedAt: number | null;
    },
  ) => {
    let byWorker = boardHolds.get(cardId);
    if (byWorker === undefined) {
      byWorker = new Map();
      boardHolds.set(cardId, byWorker);
    }
    byWorker.set(workerId, entry);
    releasedHolds.delete(`${cardId}|${workerId}`);
  };
  /** Withdraw a card's holds, except on `keep` (where a provision consumes it). */
  const releaseCardHolds = Effect.fn("board-supervisor-releaseCardHolds")(function* (
    cardId: string,
    keep: BoardWorkerId | null = null,
  ) {
    const byWorker = boardHolds.get(cardId);
    if (byWorker === undefined || Option.isNone(capacityClient)) return;
    // A copy: entries are forgotten while it walks them.
    for (const workerId of Array.from(byWorker.keys())) {
      if (workerId === keep) continue;
      yield* capacityClient.value.releaseHold(workerId, cardId);
      forgetHold(cardId, workerId);
    }
    if (keep !== null) forgetHold(cardId, keep);
  });

  /** A hold the card already has, granted for this same ask within one refresh interval: its
      lapse is at least `HOLD_LAPSE_MS - HOLD_REFRESH_MS` ahead and the refresh fiber renews it,
      so a scheduling pass need not ask again. */
  const holdFresh = (
    cardId: string,
    workerId: BoardWorkerId,
    input: BoardCapacityHoldInput,
    now: number,
  ) => {
    const entry = boardHolds.get(cardId)?.get(workerId);
    return (
      entry !== undefined &&
      entry.kind === input.kind &&
      entry.askedAt !== null &&
      now - entry.askedAt < HOLD_REFRESH_MS &&
      (entry.until === null || Date.parse(entry.until) - now > HOLD_REFRESH_MS) &&
      entry.input.providerInstanceId === input.providerInstanceId &&
      entry.input.repositoryKey === input.repositoryKey &&
      entry.input.profile.cpuCores === input.profile.cpuCores &&
      entry.input.profile.ramGiB === input.profile.ramGiB &&
      entry.input.profile.diskGB === input.profile.diskGB
    );
  };

  /** The card holding `workerId` for placement, other than `card`. */
  const placementHolderOn = (card: BoardCard, workerId: BoardWorkerId): string | null => {
    for (const [holder, byWorker] of boardHolds) {
      if (holder !== String(card.id) && byWorker.get(workerId)?.kind === "placement") return holder;
    }
    return null;
  };
  /** Workers held for a card ahead of `card` in this pass's queue order, to their holder. */
  const heldForEarlier = (card: BoardCard, pass: PlacementPass) => {
    const held = new Map<BoardWorkerId, BoardCardId>();
    for (const [holder, byWorker] of boardHolds) {
      if (holder === String(card.id) || (pass.ahead !== null && !pass.ahead.has(holder))) continue;
      for (const [workerId, entry] of byWorker) {
        if (entry.kind === "placement") held.set(workerId, holder as BoardCardId);
      }
    }
    return held;
  };
  /** The card behind `card` in this pass holding `workerId`, which gives way to it. */
  const laterHolderOn = (card: BoardCard, workerId: BoardWorkerId, pass: PlacementPass) => {
    if (pass.ahead === null) return null;
    const holder = placementHolderOn(card, workerId);
    return holder === null || pass.ahead.has(holder) ? null : holder;
  };

  /** T3o: a placed card's grow hold on its own worker (T3O-87). Not counted in the limit. */
  const askGrowHold = Effect.fn("board-supervisor-askGrowHold")(function* (
    card: BoardCard,
    workerId: BoardWorkerId,
    providerInstanceId: string | null,
  ) {
    if (Option.isNone(capacityClient)) return false;
    const board = yield* readBoard;
    const repositoryKey = yield* projectRepositoryKey(card.projectId);
    const input: BoardCapacityHoldInput = {
      cardId: card.id,
      repositoryKey,
      ...(repositoryKey === null ? { projectId: String(card.projectId) } : {}),
      providerInstanceId,
      profile: card.resources?.grant?.profile ?? requestedProfileOf(board, card),
      kind: "grow",
    };
    if (holdFresh(String(card.id), workerId, input, yield* Clock.currentTimeMillis)) return true;
    const answer = yield* capacityClient.value.hold(workerId, input);
    if (answer === null || answer.outcome === "refused") {
      forgetHold(String(card.id), workerId);
      return false;
    }
    noteHold(String(card.id), workerId, {
      kind: "grow",
      input,
      until: answer.until,
      askedAt: yield* Clock.currentTimeMillis,
    });
    return true;
  });

  /** Each worker ready for `projectId` now, with its declared capacity. */
  const readyWorkersFor = Effect.fn("board-supervisor-readyWorkersFor")(function* (
    board: BoardState,
    projectId: ProjectId,
  ) {
    const ready: Array<{
      readonly workerId: BoardWorkerId;
      readonly declared: BoardResourceProfile;
    }> = [];
    if (Option.isNone(capacityClient)) return ready;
    const workersState = yield* workersNow;
    const repositoryKey = yield* projectRepositoryKey(projectId);
    const configured = readinessConfigured(board, yield* boardSettings, projectId);
    for (const workerId of [BOARD_LOCAL_WORKER_ID, ...(board.workers ?? []).map((w) => w.id)]) {
      const snapshot = yield* capacityClient.value.latest(workerId);
      if (snapshot === null) continue;
      const gate = boardPlacementGate({
        workerId,
        workers: workersState,
        projectRepositoryKey: repositoryKey,
        providerInstanceId: null,
      });
      if (
        boardWorkerReadyForProject({
          workerId,
          gate: gate.kind,
          snapshot,
          repositoryKey,
          projectId: String(projectId),
          readinessConfigured: configured,
        })
      )
        ready.push({ workerId, declared: snapshot.declared });
    }
    return ready;
  });

  /** Online workers ready for at least one of the board's projects that fit an M card of it. */
  const readyWorkerCount = Effect.fn("board-supervisor-readyWorkerCount")(function* (
    board: BoardState,
  ) {
    const projects = [
      ...new Set(board.cards.filter((c) => c.archivedAt === null).map((c) => c.projectId)),
    ];
    const counted = new Set<BoardWorkerId>();
    for (const projectId of projects) {
      const baseline = resolveBoardProjectBaseline(
        boardProjectStageConfig(board, projectId)?.resources ?? null,
      );
      for (const { workerId, declared } of yield* readyWorkersFor(board, projectId)) {
        if (boardResourceProfileOverflow(baseline, declared) === null) counted.add(workerId);
      }
    }
    return counted.size;
  });

  /**
   * T3o: a card no worker can take now asks for holds straight away (T3O-87): its top two hold
   * candidates, within the board's limit, plus a signal to a held one. Answers the `holding`
   * reason when it holds any worker, else null.
   */
  const askHolds = Effect.fn("board-supervisor-askHolds")(function* (
    card: BoardCard,
    claimFor: {
      readonly providerInstanceId: string | null;
      readonly force: boolean;
      readonly noHolds?: boolean;
    },
    context: {
      readonly facts: ReadonlyArray<PlacementWorkerFacts>;
      readonly profile: BoardResourceProfile;
      readonly placementOrder: ReadonlyArray<BoardWorkerId>;
    },
    pass: PlacementPass,
  ) {
    if (
      Option.isNone(capacityClient) ||
      claimFor.force ||
      claimFor.noHolds === true ||
      card.group !== null
    ) {
      return null;
    }
    const client = capacityClient.value;
    const board = yield* readBoard;
    const fractions = new Map<BoardWorkerId, number>();
    const closed = new Set<BoardWorkerId>();
    for (const facts of context.facts) {
      const snapshot = yield* client.latest(facts.workerId);
      fractions.set(facts.workerId, snapshot?.hold?.earlyStartFraction ?? 0.5);
      if (
        snapshot?.hold?.closed === true &&
        snapshot.hold.cardId !== String(card.id) &&
        laterHolderOn(card, facts.workerId, pass) === null
      ) {
        closed.add(facts.workerId);
      }
    }
    const ranked = rankHoldCandidates({
      workers: context.facts,
      profile: context.profile,
      fractionOf: (workerId) => fractions.get(workerId) ?? 0.5,
      placementOrder: context.placementOrder,
      pinnedWorkerId: card.pinnedWorkerId,
    });
    const holding = placementHoldsOf(card.id);
    const limit = boardHoldLimit(yield* readyWorkerCount(board));
    const { ask, signal } = holdsToAsk({
      ranked,
      holding,
      boardHolding: boardHoldingWorkers(),
      limit,
      closed,
      heldForOthers: new Set(heldForEarlier(card, pass).keys()),
    });
    const repositoryKey = yield* projectRepositoryKey(card.projectId);
    const input: BoardCapacityHoldInput = {
      cardId: card.id,
      repositoryKey,
      ...(repositoryKey === null ? { projectId: String(card.projectId) } : {}),
      providerInstanceId: claimFor.providerInstanceId,
      profile: context.profile,
      kind: "placement",
    };
    const now = yield* Clock.currentTimeMillis;
    for (const workerId of [...ask, ...signal]) {
      if (holdFresh(card.id, workerId, input, now)) continue;
      // A later card's hold passes to this one only if this request succeeds.
      const later = ask.includes(workerId) ? laterHolderOn(card, workerId, pass) : null;
      const answer = yield* client.hold(
        workerId,
        later === null ? input : { ...input, replacesCardId: later },
      );
      if (answer === null) continue;
      if (answer.outcome === "refused") {
        if (holding.has(workerId)) forgetHold(card.id, workerId);
        continue;
      }
      // A signal granted while the board is at its limit is released at once.
      if (
        signal.includes(workerId) &&
        !boardHoldingWorkers().has(workerId) &&
        boardHoldingWorkers().size >= limit
      ) {
        yield* client.releaseHold(workerId, card.id);
        continue;
      }
      if (later !== null) forgetHold(later, workerId);
      noteHold(card.id, workerId, { kind: "placement", input, until: answer.until, askedAt: now });
    }
    // Holds that fell out of the card's top two go.
    for (const workerId of holding) {
      if (!ask.includes(workerId)) {
        yield* client.releaseHold(workerId, card.id);
        forgetHold(card.id, workerId);
      }
    }
    const held = placementHoldsOf(card.id);
    const first = ranked.find((workerId) => held.has(workerId)) ?? [...held][0];
    return first === undefined
      ? null
      : ({
          queuedBy: "holding",
          detail: { workerId: first },
          blocksWorker: false,
        } satisfies CapacityHold);
  });

  /** A provision's claim as the card recorded it, for a resumed provision (T3O-86). */
  const persistedProvisionClaim = Effect.fn("board-supervisor-persistedProvisionClaim")(function* (
    card: BoardCard,
    providerInstanceId: string | null,
  ) {
    if (Option.isNone(capacityAdmission)) return null;
    const grant = card.resources?.grant ?? null;
    if (card.group !== null || grant === null || grant.claimId === null) {
      return {
        claimId: `${card.id}:group`,
        seq: 0,
        cardId: card.id,
        repositoryKey: null,
        profile: ZERO_BOARD_RESOURCE_PROFILE,
        providerInstanceId: null,
      };
    }
    return {
      claimId: grant.claimId,
      seq: 0,
      cardId: card.id,
      repositoryKey: yield* projectRepositoryKey(card.projectId),
      profile: grant.profile,
      providerInstanceId,
    };
  });

  /** Why a card's checkout cannot be found, naming where it was looked for. */
  const noWorkspaceFolderReason = (workspace: BoardCardWorkspace) =>
    workspace.workerId === BOARD_LOCAL_WORKER_ID
      ? "The card's project has no workspace folder on this server."
      : "The card's project has no checkout on its worker.";

  /**
   * Cards whose provision the worker dropped mid-way: their worktree
   * is recorded `provisioning`, and the next pass finishes the provision on
   * that slice instead of starting another. In memory: boot reconcile seeds
   * it with every card a restart left `provisioning`, since none is in flight then.
   */
  const interruptedProvisions = new Set<string>();

  /** Drop the entries whose card is gone or no longer provisioning — deleted,
      archived, failed or reset since — so the set holds only live resumes. */
  const forgetSettledProvisions = (board: BoardState) => {
    const provisioning = new Set(
      board.cards
        .filter((card) => card.worktree?.status === "provisioning")
        .map((card) => String(card.id)),
    );
    for (const id of interruptedProvisions) {
      if (!provisioning.has(id)) interruptedProvisions.delete(id);
    }
  };

  /** The git half of a provision, once `provision-worktree` is recorded:
      create the worktree in the card's workspace, then `record-worktree`. */
  const provisionOnWorkspace = Effect.fn("board-supervisor-provisionOnWorkspace")(function* (
    card: BoardCard,
    workspace: BoardCardWorkspace,
    slice: { readonly branch: string; readonly baseRefName: string },
    /** T3o: the placement the provision consumes (T3O-86), or null with no capacity. */
    claim: BoardProvisionClaim | null,
    /** The record the provision replaced, restored when its claim expired. */
    replaced: BoardCardWorktree | null,
    /** T3o: start from the card's remote branch rather than base (T3O-87). */
    fromRemote: boolean,
  ) {
    type Provisioned =
      | { readonly kind: "ok"; readonly path: string }
      | { readonly kind: "unavailable" }
      | { readonly kind: "claim-expired"; readonly detail: string }
      | { readonly kind: "failed" };
    const workerId = workspace.workerId;
    const stamped =
      claim === null || Option.isNone(capacityClient)
        ? null
        : { ...claim, seq: yield* capacityClient.value.nextSeq(workerId) };
    const provisionInput = { ...slice, ...(stamped === null ? {} : { claim: stamped }) };
    const cut = fromRemote
      ? workspace.provisionWorktreeFromRemoteBranch(provisionInput)
      : workspace.provisionWorktree(provisionInput);
    // This server's own capacity checks, holds and records the claim in-process (T3O-86).
    const provisioned = yield* (
      stamped !== null && workerId === BOARD_LOCAL_WORKER_ID && Option.isSome(capacityClient)
        ? capacityClient.value.provisionLocally(stamped, slice.branch, cut)
        : cut
    ).pipe(
      Effect.map((worktree): Provisioned => ({ kind: "ok", path: worktree.path })),
      Effect.catch((error): Effect.Effect<Provisioned> =>
        error._tag === "WorkerUnavailable"
          ? Effect.succeed({ kind: "unavailable" } as const)
          : error.refusal === "claim-expired"
            ? Effect.succeed({ kind: "claim-expired", detail: error.detail } as const)
            : Effect.logWarning("board supervisor: worktree provisioning failed", {
                cardId: card.id,
                detail: error.detail,
              }).pipe(Effect.as({ kind: "failed" } as const)),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: worktree provisioning failed", {
          cardId: card.id,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as({ kind: "failed" } as const)),
      ),
    );
    if (provisioned.kind === "unavailable") {
      interruptedProvisions.add(String(card.id));
      return { kind: "transient" } as WorktreeOutcome;
    }
    interruptedProvisions.delete(String(card.id));
    if (provisioned.kind === "claim-expired") {
      // T3o: not a failure and no attempt: the provisioning record goes back to the one it
      // replaced, and the step waits for room (T3O-86).
      yield* dispatch({
        type: "board.card.undo-provision",
        commandId: yield* commandId("undo-provision"),
        cardId: card.id,
        restore: replaced,
        createdAt: yield* nowIso,
      });
      return {
        kind: "held",
        hold: { queuedBy: "capacity", detail: { workerId }, blocksWorker: true },
      } as WorktreeOutcome;
    }
    if (provisioned.kind === "failed") {
      yield* failWorktree(card, "git worktree add failed; retry the build.");
      return { kind: "transient", reason: "git worktree add failed." } as WorktreeOutcome;
    }
    yield* dispatch({
      type: "board.card.record-worktree",
      commandId: yield* commandId("record-worktree"),
      cardId: card.id,
      path: provisioned.path,
      createdAt: yield* nowIso,
    });
    // T3o: the new worktree's setup starts now, once (T3O-86).
    if (Option.isSome(cardSetup) && card.group === null) {
      const ready = yield* readCard(card.id);
      if (ready !== null) yield* cardSetup.value.gate(ready, workspace.workerId);
    }
    return { kind: "ready", path: provisioned.path } as WorktreeOutcome;
  });

  // A failure only a human can fix parks the step `stalled` (`no-worktree`) so the card shows
  // it, spending no recovery budget. Git failures retry on later passes up to a limit; the
  // in-memory count clears on success or park, so Continue starts fresh.
  const transientProvisionFailures = new Map<string, number>();
  const provisionBuildStep = Effect.fn("board-supervisor-provisionBuildStep")(function* (
    card: BoardCard,
    claimFor?: { readonly providerInstanceId: string | null; readonly force: boolean },
    pass?: PlacementPass,
  ) {
    let outcome = yield* ensureWorktree(card, claimFor, pass);
    // T3o: held for capacity, quota or readiness (T3O-86); the caller records why.
    if (outcome.kind === "held") return outcome.hold;
    if (outcome.kind === "transient" && outcome.reason !== undefined) {
      const failures = (transientProvisionFailures.get(card.id) ?? 0) + 1;
      transientProvisionFailures.set(card.id, failures);
      if (failures >= TRANSIENT_PROVISION_FAILURE_LIMIT) {
        outcome = {
          kind: "stuck",
          reason: `Preparing the card's branch failed ${failures} times in a row: ${outcome.reason} Check the repository, then press Continue.`,
        };
      }
    }
    if (outcome.kind !== "transient") transientProvisionFailures.delete(card.id);
    if (outcome.kind === "ready") return outcome.path;
    if (outcome.kind === "stuck") {
      const state = boardCardStepState(yield* readBoard, card.id);
      if (
        state !== null &&
        state.mode === "build" &&
        (state.status === "pending" || state.status === "queued")
      ) {
        yield* Effect.logWarning("board supervisor: build step cannot start", {
          cardId: card.id,
          stepId: state.stepId,
          reason: outcome.reason,
        });
        yield* dispatch({
          type: "board.card.recover-step",
          commandId: yield* commandId("recover-step"),
          cardId: card.id,
          stepId: state.stepId,
          threadId: state.threadId,
          escalateToHuman: true,
          progressed: false,
          lastError: outcome.reason,
          stalledReason: "no-worktree",
          chargeBudget: false,
          createdAt: yield* nowIso,
        });
      }
    }
    return null;
  });

  // Spawn and link a fresh thread for a step (initial spawn, or recovery of a vanished
  // thread); the link is how the agent's board_* tools resolve their card. Build and plan-mode
  // spawns stage the brief's images as pending uploads; with no config nothing is staged.
  const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  // The reactor's shape promises `never` requirements, so the file services
  // its storage helpers need are captured here and provided at the call.
  const fileSystem = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  const withFileServices = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, pathService),
    );
  const stageSpawnAttachments = (card: BoardCard) =>
    Option.match(serverConfig, {
      onNone: () => Effect.succeed([] as ReadonlyArray<ChatAttachment>),
      onSome: (config) =>
        card.attachments.length === 0 ||
        !spawnPushesBriefAttachments(boardSeedStageRole(card.stage))
          ? Effect.succeed([] as ReadonlyArray<ChatAttachment>)
          : withFileServices(
              stageBriefAttachmentsAsPending({
                stateDir: config.stateDir,
                attachmentsDir: config.attachmentsDir,
                card,
              }),
            ).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("board supervisor: staging brief images for spawn failed", {
                  cardId: card.id,
                  cause: Cause.pretty(cause),
                }).pipe(Effect.as([] as ReadonlyArray<ChatAttachment>)),
              ),
            ),
    });

  const discardSpawnAttachments = (attachments: ReadonlyArray<ChatAttachment>) =>
    Option.match(serverConfig, {
      onNone: () => Effect.void,
      onSome: (config) =>
        attachments.length === 0
          ? Effect.void
          : withFileServices(
              discardStagedBriefAttachments({ attachmentsDir: config.attachmentsDir, attachments }),
            ),
    });

  // The board's workers as placement sees them — absent on a
  // local-only harness, where every card runs here.
  const placement = yield* Effect.serviceOption(BoardPlacement);
  const workersNow = Option.match(placement, {
    onNone: () => Effect.succeed(EMPTY_BOARD_WORKERS_STATE),
    onSome: (service) => service.workers,
  });
  /** T3o: workers being removed, which no card is placed on (T3O-87). */
  const closedWorkersNow = Option.match(placement, {
    onNone: () => Effect.succeed(new Set<BoardWorkerId>() as ReadonlySet<BoardWorkerId>),
    onSome: (service) =>
      service.beingRemoved ??
      Effect.succeed(new Set<BoardWorkerId>() as ReadonlySet<BoardWorkerId>),
  });
  /** One scheduling pass's memo. Git answers keep only successes, so a failure is retried by
      the next card that asks; a planning fetch is recorded once attempted, failed or not, so an
      unreachable remote costs one timeout per checkout per pass, not one per card. */
  interface PassMemo {
    readonly repositoryKeys: Map<string, string | null>;
    readonly defaultBranch: Map<string, Effect.Success<ReturnType<typeof resolveDefaultBranch>>>;
    /** `worker|project|base` keys whose base exists locally. */
    readonly baseExists: Set<string>;
    /** Checkouts whose base a planning fetch was attempted for this pass. */
    readonly fetched: Set<string>;
  }
  // Fiber-scoped, not a shared variable: the hold-refresh fiber runs beside a scheduling pass,
  // and each must see only its own pass's memo.
  const PassMemoRef = Context.Reference<PassMemo | null>("t3/board/SupervisorPassMemo", {
    defaultValue: () => null,
  });
  /** Runs `effect` as one scheduling pass for `projectRepositoryKey` and the git memo; a nested
      pass joins it. */
  const withRepositoryKeyMemo = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(PassMemoRef, (current) =>
      current !== null
        ? effect
        : Effect.provideService(effect, PassMemoRef, {
            repositoryKeys: new Map(),
            defaultBranch: new Map(),
            baseExists: new Set(),
            fetched: new Set(),
          }),
    );
  const checkoutKey = (workerId: BoardWorkerId, projectId: ProjectId) => `${workerId}|${projectId}`;
  /** `resolveDefaultBranch`, once per checkout while a scheduling pass runs. */
  const passDefaultBranch = (checkout: string, workspace: BoardCardWorkspace) =>
    Effect.flatMap(PassMemoRef, (memo) => {
      const known = memo?.defaultBranch.get(checkout);
      if (known !== undefined) return Effect.succeed(known);
      return resolveDefaultBranch(workspace).pipe(
        Effect.tap((resolved) =>
          Effect.sync(() => {
            if (resolved.defaultBranch !== "") memo?.defaultBranch.set(checkout, resolved);
          }),
        ),
      );
    });
  /** `ensureLocalBaseBranch`, once per checkout and base while a scheduling pass runs. */
  const passEnsureLocalBaseBranch = (
    checkout: string,
    workspace: BoardCardWorkspace,
    base: string,
  ) =>
    Effect.flatMap(PassMemoRef, (memo) => {
      const key = `${checkout}|${base}`;
      if (memo?.baseExists.has(key) === true) return Effect.succeed<boolean | "unavailable">(true);
      return ensureLocalBaseBranch(workspace, base).pipe(
        Effect.tap((exists) =>
          Effect.sync(() => {
            if (exists === true) memo?.baseExists.add(key);
          }),
        ),
      );
    });
  /** The board project's repository key, which names its checkout on a worker. Read once per
      project while a scheduling pass runs (T3O-108); a pass-scoped memo needs no invalidation. */
  const projectRepositoryKey = (projectId: ProjectId): Effect.Effect<string | null> =>
    Effect.flatMap(PassMemoRef, (memo) => {
      if (memo?.repositoryKeys.has(projectId) === true) {
        return Effect.succeed(memo.repositoryKeys.get(projectId) ?? null);
      }
      return threads.project(projectId).pipe(
        Effect.map((project) => boardRepositoryGroupingKey(project?.repositoryIdentity)),
        Effect.catchCause(() => Effect.succeed(null)),
        Effect.tap((key) => Effect.sync(() => memo?.repositoryKeys.set(projectId, key))),
      );
    });
  /** T3o: capacity claims, grows and the phase rule, when the board has capacity (T3O-86). */
  const capacityAdmission = Option.map(capacityClient, (client) =>
    makeBoardCapacityAdmission({
      client,
      readBoard,
      dispatch: dispatchOptional,
      commandId: (tag) => commandId(tag).pipe(Effect.orDie),
      nowIso,
      repositoryKey: projectRepositoryKey,
      awaitingPermission: (state) =>
        state.threadId === null
          ? Effect.succeed(false)
          : sweepThreadState(state.threadId).pipe(
              Effect.map(
                (thread) =>
                  thread !== null && thread !== "unknown" && thread.awaitingPermission === true,
              ),
              Effect.orElseSucceed(() => false),
            ),
    }),
  );
  // T3o: the one-time upgrade to worker capacity (T3O-86). Until it has run, the board
  // claims no new placement; it is retried on the sweep until it completes.
  const capacitySql = yield* Effect.serviceOption(SqlClient.SqlClient);
  let upgradeDone = Option.isNone(capacityClient) || Option.isNone(capacitySql);
  const capacityUpgradeDone = Effect.sync(() => upgradeDone);
  const runCapacityUpgrade = Effect.gen(function* () {
    if (upgradeDone || Option.isNone(capacityClient) || Option.isNone(capacitySql)) return;
    const done = yield* runBoardCapacityUpgrade({
      sql: capacitySql.value,
      client: capacityClient.value,
      readBoard,
      concurrency: boardSettings.pipe(Effect.map((settings) => settings.concurrency)),
      liveWorkers: workersNow.pipe(
        Effect.map((state) =>
          state.workers
            .filter(
              (worker) => worker.id !== BOARD_LOCAL_WORKER_ID && worker.status.state === "online",
            )
            .map((worker) => worker.id),
        ),
      ),
      dispatch: dispatchOptional,
      commandId: (tag) => commandId(tag).pipe(Effect.orDie),
      nowIso,
    }).pipe(Effect.orElseSucceed(() => false));
    if (done) upgradeDone = true;
  });
  // The upgrade may wait up to a minute for workers: forked, so the serial queue never does.
  let upgradeRunning = false;
  const startCapacityUpgrade = Effect.gen(function* () {
    if (upgradeDone || upgradeRunning) return;
    upgradeRunning = true;
    yield* runCapacityUpgrade.pipe(
      Effect.andThen(Effect.suspend(() => (upgradeDone ? requestCapacityPass : Effect.void))),
      Effect.ensuring(Effect.sync(() => (upgradeRunning = false))),
      Effect.ignoreCause,
      Effect.forkDetach,
    );
  });
  let requestCapacityPass: Effect.Effect<void> = Effect.void;
  let capacityPassQueued = false;
  let timeoutSweepQueued = false;
  /** T3o: each card's setup, once per worktree, on its worker (T3O-86). */
  const cardSetup = Option.map(capacityClient, (client) =>
    makeBoardCardSetup({
      client,
      readBoard,
      dispatch: dispatchOptional,
      commandId: (tag) => commandId(tag).pipe(Effect.orDie),
      nowIso,
      placement: (card) =>
        workspaceFor(card).pipe(
          Effect.map((workspace) => ({
            workerId: workspace.workerId,
            projectId: String(workspace.projectId),
          })),
        ),
      // Lazy: the serial worker is built after this.
      onFinished: Effect.suspend((): Effect.Effect<void> => requestCapacityPass),
    }),
  );
  /** Where a card's next thread runs, and whether the step can start there now. */
  const placementFor = Effect.fn("board-supervisor-placementFor")(function* (
    board: BoardState,
    card: BoardCard,
    state: Pick<BoardCardStepState, "providerInstanceId" | "mode" | "threadId">,
  ) {
    // T3o: planning runs on the board server, except a planning thread already under way on a
    // worker, which carries on there; a build step runs where its worktree is (T3O-87).
    const workerId =
      state.mode === "plan"
        ? (keptPlanningWorker(board, card, state) ?? BOARD_LOCAL_WORKER_ID)
        : (boardCardPlacementTarget(card) ?? boardCardEffectiveWorkerId(card));
    if (workerId === BOARD_LOCAL_WORKER_ID) {
      return { workerId, gate: { kind: "ready", workerProjectId: null } } as const;
    }
    return {
      workerId,
      gate: boardPlacementGate({
        workerId,
        workers: yield* workersNow,
        projectRepositoryKey: yield* projectRepositoryKey(card.projectId),
        providerInstanceId: state.providerInstanceId,
      }),
    } as const;
  });
  /** T3o: the worker a planning step's live thread runs on, when that isn't this server: it
      carries on there (T3O-87). Null for a new planning step, or one whose worker was removed:
      it can never carry on there. */
  const keptPlanningWorker = (
    board: BoardState,
    card: BoardCard,
    state: Pick<BoardCardStepState, "threadId">,
  ): BoardWorkerId | null => {
    if (state.threadId === null) return null;
    const link = card.threadLinks.find((candidate) => candidate.threadId === state.threadId);
    if (link === undefined || link.tombstonedAt !== null) return null;
    const workerId = boardThreadLinkWorkerId(link);
    if (workerId === BOARD_LOCAL_WORKER_ID) return null;
    return (board.workers ?? []).some((worker) => worker.id === workerId) ? workerId : null;
  };

  /**
   * T3o: why the board server can't plan a card now (T3O-87): the project's folder there is
   * missing or empty, or isn't a git checkout (amber), or the step's provider is signed out
   * (violet). Null when it can; the checkout is fetched first.
   */
  const serverPlanningProblem = Effect.fn("board-supervisor-serverPlanningProblem")(function* (
    card: BoardCard,
    providerInstanceId: ProviderInstanceId,
  ) {
    const workspace = yield* workspaces.localProject(card.projectId);
    const root = workspace.checkoutPath;
    const checkoutProblem = (serverCheckout: "missing" | "not-a-checkout") => ({
      queuedBy: "server-checkout" as const,
      detail: { workerId: BOARD_LOCAL_WORKER_ID, serverCheckout },
    });
    if (root === null) return checkoutProblem("missing");
    const checkout = checkoutKey(BOARD_LOCAL_WORKER_ID, card.projectId);
    const resolved = yield* passDefaultBranch(checkout, workspace);
    if (resolved.defaultBranch === "" && !resolved.detachedHead && resolved.unbornBranch === "") {
      const entries = yield* fileSystem
        .readDirectory(root)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      return checkoutProblem(entries.length === 0 ? "missing" : "not-a-checkout");
    }
    if (Option.isSome(capacityClient)) {
      const snapshot = yield* capacityClient.value.latest(BOARD_LOCAL_WORKER_ID);
      const provider = snapshot?.providers.find(
        (candidate) => candidate.instanceId === providerInstanceId,
      );
      if (provider?.account.status === "signed-out") {
        return {
          queuedBy: "server-sign-in" as const,
          detail: { workerId: BOARD_LOCAL_WORKER_ID, providerInstanceId },
        };
      }
    }
    // Fetch before planning: the plan reads the remote's latest base. Once a pass per checkout.
    const passMemo = yield* PassMemoRef;
    if (resolved.defaultBranch !== "" && passMemo?.fetched.has(checkout) !== true) {
      yield* workspace
        .measureBaseTip({ baseRefName: resolved.defaultBranch })
        .pipe(Effect.ignoreCause);
      passMemo?.fetched.add(checkout);
    }
    return null;
  });

  // A worker the board can't reach is unknown, not dead: nothing it ran is decided on until it
  // is back and reconciled. In memory, so a restart starts every worker unreconciled.
  /** Workers online and reconciled since they last came back. */
  const reconciledWorkers = new Set<BoardWorkerId>();
  /** When each registered worker the board can't reach went out of reach. */
  const unreachableSince = new Map<BoardWorkerId, number>();
  /** Each worker's finished out-of-reach stretches, which the timeout sweep
      does not count against a step (`boardOfflineCreditMs`). */
  const offlineIntervals = new Map<BoardWorkerId, Array<BoardOfflineInterval>>();
  /** Workers the change feed saw out of reach since `syncWorkerReach` last
      ran, and when it first did. Recorded as each summary arrives, not when
      the serial queue reaches it, so a worker that drops and comes back before
      then is still reconciled, and its time away still credited. */
  const droppedWorkers = new Map<BoardWorkerId, number>();
  /** Signals from a worker not yet reconciled, released after it is. */
  const heldSignals = new Map<BoardWorkerId, Array<ThreadSignal>>();
  /** Threads a reconcile of each worker settled, recovered or parked, kept
      across a pass that failed partway until the held signals are released:
      the retry reads those steps as already handled, so only this remembers
      that their held signals predate what was decided. */
  const decidedThreads = new Map<BoardWorkerId, Set<string>>();
  /** A held-signal backlog's ceiling. Reconcile reads the truth anyway, so a
      dropped signal costs nothing it would not re-learn. */
  const HELD_SIGNALS_MAX = 1000;
  /** Whether a worker's steps are paused: not this server, and not online and
      reconciled. Read off the live summary, so a worker that dropped a moment
      ago pauses before its status change has been processed. */
  const workerReconciled = (workerId: BoardWorkerId) =>
    reconciledWorkers.has(workerId) && !droppedWorkers.has(workerId);
  const workerPausedNow = Effect.gen(function* () {
    if (Option.isNone(placement)) return (_workerId: BoardWorkerId) => false;
    const online = new Set(
      (yield* workersNow).workers
        .filter((worker) => worker.status.state === "online")
        .map((worker) => worker.id),
    );
    return (workerId: BoardWorkerId) =>
      workerId !== BOARD_LOCAL_WORKER_ID && !(online.has(workerId) && workerReconciled(workerId));
  });

  // The brief's files a thread on a worker reads from where they were
  // staged there.
  const stagedBriefFiles = (card: BoardCard) => ({
    cardId: String(card.id),
    files: Option.match(serverConfig, {
      onNone: () => [],
      onSome: (config) =>
        card.attachments.flatMap((attachment) => {
          const filePath = resolveBoardCardAttachmentPath({
            path: pathService,
            stateDir: config.stateDir,
            cardId: card.id,
            name: attachment.name,
          });
          return filePath === null ? [] : [{ name: attachment.name, path: filePath }];
        }),
    }),
  });

  const spawnStepThread = Effect.fn("board-supervisor-spawnStepThread")(function* (input: {
    readonly card: BoardCard;
    /** The frozen run-row fields a spawn needs. */
    readonly step: {
      readonly stepId: string;
      /** Null on a stage with no steps; the title falls back to
          the frozen stage label. */
      readonly stepLabel: string | null;
      readonly stageLabel: string | null;
      readonly providerInstanceId: BoardCardStepState["providerInstanceId"];
      readonly model: string;
      /** Frozen run-row mode: governs resources (worktree + slot). */
      readonly mode: BoardCardStepState["mode"];
      /** Frozen run-row agent authority: the user-chosen posture, read
          verbatim — the board never derives it from `mode`. */
      readonly runtimeMode: BoardCardStepState["runtimeMode"];
      /** Frozen run-row model options (reasoning/effort). */
      readonly modelOptions: BoardCardStepState["modelOptions"];
      /** A human's Start now: the worker's agent cap doesn't hold the spawn either. */
      readonly forceStart?: boolean;
    };
    /** Where the thread runs: the card's worktree for a `build`-mode step, the
        project workspace root for a `plan`-mode step (no worktree). */
    readonly worktreePath: string;
    /** The branch to open the thread on — the worktree's branch for `build`,
        null for `plan` (read-only, no branch). */
    readonly branch: string | null;
    /** Whether to run the worktree setup script — build only. */
    readonly runSetup: boolean;
    /** Composed only once the agent cap has let the spawn through. */
    readonly text: Effect.Effect<string>;
  }) {
    const { card, step } = input;
    const threadId = yield* freshThreadId;
    // The user's agent authority, frozen onto the run row at stage entry; the board never forces
    // `full-access`. An approval-gated command surfaces as "Input needed".
    const runtimeMode = step.runtimeMode;
    // The worker the thread runs on: where the card holds its worktree, else its pin, else
    // the default. T3o: only the placement gate records placement (T3O-87).
    const board = yield* readBoard;
    const fresh = board.cards.find((candidate) => candidate.id === card.id) ?? card;
    const workerId =
      step.mode === "plan"
        ? BOARD_LOCAL_WORKER_ID
        : (boardCardPlacementTarget(fresh) ?? boardCardEffectiveWorkerId(fresh));
    const remoteWorker = workerId === BOARD_LOCAL_WORKER_ID ? null : workerId;
    // An API-only text generator can't run an agent. Only this server's settings are known here,
    // so a worker's own instances are left to the worker.
    if (remoteWorker === null) {
      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (
        settings !== null &&
        textGeneratorForSelection(settings, step.providerInstanceId) !== undefined
      ) {
        return "no-agent-model" as const;
      }
    }
    // T3o: this server's own agent cap holds a board-started turn too (T3O-86). Checked
    // before any git, so a step held on it costs no worker call per pass.
    if (remoteWorker === null && Option.isSome(capacityClient)) {
      const refusal = yield* capacityClient.value.localAgentCapRefusal(
        threadId,
        step.providerInstanceId,
        step.forceStart === true,
      );
      if (refusal !== null) return "agent-cap" as const;
    }
    // T3o: pin the agent's gh to origin on every build-mode spawn,
    // not only at provisioning, so a worktree that predates the pin gets it
    // before its next agent runs. Idempotent and never fails the spawn.
    if (input.branch !== null) {
      yield* workspaceFor(card).pipe(
        Effect.flatMap((workspace) => workspace.pinGhDefault({ worktreePath: input.worktreePath })),
        Effect.ignoreCause,
      );
    }
    const text = yield* input.text;
    // A refused spawn leaves no thread. An unreachable worker was sent nothing, so the step waits.
    // A mid-call drop may have created the thread: it is linked and run as spawned, so the worker's
    // reconcile watches or recovers it, never a second agent in the worktree.
    const attachments = remoteWorker === null ? yield* stageSpawnAttachments(card) : [];
    const spawned = yield* threads
      .spawn({
        commandId: yield* commandId("spawn-thread"),
        threadId,
        projectId: card.projectId,
        title: `${card.key} · ${boardRunLabel(step) ?? card.stage}`,
        modelSelection: {
          instanceId: step.providerInstanceId,
          model: step.model,
          ...(step.modelOptions === undefined ? {} : { options: step.modelOptions }),
        },
        runtimeMode,
        interactionMode: "default",
        branch: input.branch,
        worktreePath: input.worktreePath,
        text,
        // The brief's attachments on a build/plan spawn (t3o-32, K4). A worker
        // gets none: its gateway sends no attachments, so central copies would
        // only be orphaned; its thread reads the files staged there instead.
        attachments,
        ...(remoteWorker === null
          ? {}
          : { workerId: remoteWorker, stageAttachments: stagedBriefFiles(card) }),
        ...(step.forceStart === true ? { force: true } : {}),
      })
      .pipe(
        Effect.as("spawned" as const),
        Effect.catchCause((cause) =>
          // An interrupt-only cause is a teardown, as in `landed`.
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("board supervisor dispatch failed", {
                commandType: "thread.spawn",
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(spawnFailureLeft(cause))),
        ),
        // The gateway claimed its own copies, or the spawn never got that far.
        Effect.ensuring(discardSpawnAttachments(attachments)),
      );
    if (spawned === "none") return null;
    if (spawned === "worker-offline") return "worker-offline" as const;
    if (spawned === "provider-disabled") return "provider-disabled" as const;
    if (spawned === "agent-cap") return "agent-cap" as const;
    yield* dispatch({
      type: "board.card.link-thread",
      commandId: yield* commandId("link-thread"),
      cardId: card.id,
      threadId,
      role: step.stepId,
      ...(remoteWorker === null ? {} : { workerId: remoteWorker }),
      createdAt: yield* nowIso,
    });
    // Run the worktree setup script in the build thread's terminal.
    // Build-mode only — a plan-mode step has no worktree. Best-effort.
    // T3o: with worker capacity, setup runs once per worktree at provisioning instead (T3O-86).
    if (input.runSetup && remoteWorker === null && Option.isNone(capacityClient)) {
      yield* runBoardCardWorktreeSetup({
        threadId,
        projectId: card.projectId,
        worktreePath: input.worktreePath,
      }).pipe(
        Effect.provideService(BoardSetupScriptRunner, setupRunner),
        Effect.catchCause(() => Effect.void),
      );
    }
    return threadId;
  });

  /**
   * A spawn that produced no thread lands the step `stalled`, not `running`: a phantom running
   * step would block every later kickoff, while a stalled one shows and can be restarted.
   */
  const escalateSpawnFailure = Effect.fn("board-supervisor-escalateSpawnFailure")(
    function* (input: {
      readonly card: BoardCard;
      readonly state: BoardCardStepState;
      /** Why, when the stall should say so rather than read as a failure. */
      readonly stalledReason?: BoardCardStepStalledReason;
      readonly lastError?: string;
      /** False for a stall the agent never ran into, so no budget is spent. */
      readonly chargeBudget?: boolean;
    }) {
      yield* Effect.logWarning("board supervisor: could not spawn a thread for the step", {
        cardId: input.card.id,
        stepId: input.state.stepId,
      });
      // Same reason as the recovery escalation: a spawn failure parks the step
      // for a human without settling it, so disarm here too.
      yield* disarmFailedMergeFix(input.card);
      yield* dispatch({
        type: "board.card.recover-step",
        commandId: yield* commandId("spawn-failed"),
        cardId: input.card.id,
        stepId: input.state.stepId,
        threadId: null,
        escalateToHuman: true,
        progressed: false,
        ...(input.stalledReason === undefined ? {} : { stalledReason: input.stalledReason }),
        ...(input.lastError === undefined ? {} : { lastError: input.lastError }),
        ...(input.chargeBudget === undefined ? {} : { chargeBudget: input.chargeBudget }),
        createdAt: yield* nowIso,
      });
      // Escalation releases the step's slot exactly as the recovery escalation
      // does, gated on the PERSISTED `slotHeld`: a step that reached this
      // through recovery holds one, a step that never got admitted does not
      // (its caller releases the slot it had just acquired itself).
      yield* releaseSlot(input.state);
    },
  );

  /** A spawn refused because the step's provider is turned off for the card's
      project (T3O-74): amber like Provider missing, and no budget spent — the
      agent never ran. A model edit restarts the stage; Continue retries. */
  const stallProviderDisabled = (card: BoardCard, state: BoardCardStepState) =>
    escalateSpawnFailure({
      card,
      state,
      stalledReason: "provider-disabled-for-project",
      lastError: `The step's provider instance '${state.providerInstanceId}' is turned off for this card's project.`,
      chargeBudget: false,
    });

  // Whether a step's thread is gone (deleted or never present) — recovery must
  // respawn rather than nudge a thread that no longer exists.
  const threadGone = (threadId: ThreadId | null) =>
    threadId === null
      ? Effect.succeed(true)
      : liveThread(threadId).pipe(Effect.map((state) => state === undefined));

  /**
   * The prompt for a step's run, composed from the frozen run row. The base branch prefers
   * `worktree.baseRefName` (what the branch was really cut from), then the pin, then the default.
   */
  const stepPromptFor = Effect.fn("board-supervisor-stepPromptFor")(function* (
    card: BoardCard,
    state: BoardCardStepState,
  ) {
    const role = boardSeedStageRole(card.stage);
    // A started plan review rides every respawn and nudge, so a
    // recovered planning thread resumes it rather than completing without it.
    const planReview =
      role === "plan" && state.planReviewStartedAt !== undefined
        ? yield* runningPlanReviewFor(card, state)
        : null;
    return composeStepPrompt({
      ...(role === "build" ? { draftPullRequests: yield* draftPullRequestsOn(card) } : {}),
      ...(role === "review" ? { reviewDisagreements: yield* reviewDisagreementsFor(card) } : {}),
      card: { ...card, baseBranch: yield* resolvePromptBaseBranch(card) },
      stageLabel: state.stageLabel,
      step: {
        stepId: state.stepId,
        stepLabel: state.stepLabel,
        prompt: state.prompt,
        humanInLoop: state.humanInLoop,
        ...(role === "plan" && isBoardCardAutoPlanPending(card) ? { autoPlan: true } : {}),
        // T3o: attended planning is told too, so a card jumping to Ready is expected (T3O-115).
        ...(role === "plan" && automationIn(yield* readBoard, card).autoSignOff.value
          ? { autoSignOff: true }
          : {}),
        ...(planReview === null ? {} : { planReview }),
      },
      role,
    });
  });

  /** The instructions of the plan review running on this step, or null when
      none is (plan review). */
  const runningPlanReviewFor = Effect.fn("board-supervisor-runningPlanReviewFor")(function* (
    card: BoardCard,
    state: BoardCardStepState,
  ) {
    if (state.planReviewDoneAt !== undefined) return null;
    const board = yield* readBoard;
    const settings = yield* boardSettings;
    if (runningPlanReviewStep({ board, card, settings }) === null) return null;
    return planReviewInstructions({ board, card, settings, state });
  });

  /** A human turned a running plan review off (plan review): tell the
      planning thread to wrap up, and hand an unattended review's step back the
      stance it would hold without the review. A paused step is not told, for the
      reason the human-in-the-loop retune gives: the turn would un-pause it. */
  const handlePlanReviewStopped = Effect.fn("board-supervisor-handlePlanReviewStopped")(function* (
    event: Extract<BoardEvent, { type: "board.plan-review-stopped" }>,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === event.payload.cardId);
    const state = boardCardStepState(board, event.payload.cardId);
    if (
      card === undefined ||
      state === null ||
      state.stepId !== event.payload.stepId ||
      isBoardTerminalStepStatus(state.status)
    ) {
      return;
    }
    // The card update in the same decision sees the review already cleared, so its stance arm
    // cannot tell an unattended review ended; the retune is this handler's.
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      card.stage,
      boardProjectStageConfig(board, card.projectId),
    );
    const desired =
      stanceOverride(board, settings, card, state) ??
      resolveHumanInLoop(board, settings, card, exec);
    const handBack = desired && !state.humanInLoop;
    if (state.threadId !== null && state.status !== "paused") {
      yield* sendTurn({
        threadId: state.threadId,
        text: handBack
          ? `${BOARD_PLAN_REVIEW_STOP_INSTRUCTION} ${BOARD_HUMAN_IN_LOOP_SWITCH_INSTRUCTION}`
          : BOARD_PLAN_REVIEW_STOP_INSTRUCTION,
        runtimeMode: state.runtimeMode,
        delivery: "steer",
      });
    }
    if (handBack) {
      yield* dispatch({
        type: "board.card.retune-step",
        commandId: yield* commandId("review-stopped-stance"),
        cardId: card.id,
        stepId: state.stepId,
        humanInLoop: true,
        createdAt: yield* nowIso,
      });
    }
  });

  /** A human turned plan review on after the plan was posted:
      no tool result will carry the instructions, so send them as a
      turn. The decider has already resumed a paused step or reopened a
      finished one, so the state it reads here is running. */
  const handlePlanReviewStartedLate = Effect.fn("board-supervisor-handlePlanReviewStartedLate")(
    function* (event: Extract<BoardEvent, { type: "board.plan-review-started" }>) {
      if (event.payload.turnedOnLate !== true) return;
      // Putting the step to work overtakes a schedule, as the
      // `board.card-step-recovered` arm does for every other resume.
      yield* clearScheduleForCard(event.payload.cardId);
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === event.payload.cardId);
      const state = boardCardStepState(board, event.payload.cardId);
      if (
        card === undefined ||
        state === null ||
        state.stepId !== event.payload.state.stepId ||
        state.threadId === null ||
        state.status === "paused" ||
        isBoardTerminalStepStatus(state.status)
      ) {
        return;
      }
      const review = yield* runningPlanReviewFor(card, state);
      if (review === null) return;
      yield* sendTurn({
        threadId: state.threadId,
        text: `${BOARD_PLAN_REVIEW_LATE_START_LEAD}\n\n${review.instructions}`,
        runtimeMode: state.runtimeMode,
      });
    },
  );

  /** The review policy owed to a card's planning thread: it changed since it was last
      delivered. Null when nothing is owed, or no review is underway on a live plan step. */
  const owedPlanReviewPolicy = Effect.fnUntraced(function* (cardId: BoardCardId) {
    const board = yield* readBoard;
    const settings = yield* boardSettings;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    const state = boardCardStepState(board, cardId);
    if (card === undefined || state === null || state.threadId === null) return null;
    // T3o: a suspended card is sent nothing; the policy stays owed until the lift (T3O-159).
    if (isBoardCardSuspended(card)) return null;
    if (state.status !== "running" && state.status !== "awaiting-input") return null;
    if (planReviewUnderwayStep({ board, card, settings }) === null) return null;
    const policy = planReviewPolicy({ board, card, settings, state });
    if (policy === null) return null;
    const fingerprint = planReviewPolicyFingerprint(policy);
    if (fingerprint === state.planReviewPolicySent) return null;
    return { card, state, threadId: state.threadId, policy, fingerprint };
  });

  const recordPlanReviewPolicySent = Effect.fn("board-supervisor-recordPlanReviewPolicySent")(
    function* (state: BoardCardStepState, fingerprint: string) {
      return yield* dispatchOptional({
        type: "board.plan-review.policy-sent",
        commandId: yield* commandId("plan-review-policy-sent"),
        cardId: state.cardId,
        stepId: state.stepId,
        policySent: fingerprint,
        createdAt: yield* nowIso,
      });
    },
  );

  /**
   * Deliver a changed review policy (target, unattended) to the planning thread once, from the
   * stored fingerprint, so a change made mid-turn waits for the turn end and survives a restart.
   * Never over a question about a finding, unless the human just handed the review over to run
   * unattended; the end-of-review sign-off wait may be answered. True when it went out.
   */
  const steerPlanReviewPolicy = Effect.fn("board-supervisor-steerPlanReviewPolicy")(function* (
    cardId: BoardCardId,
    options?: { readonly idleOnly?: boolean },
  ) {
    const owed = yield* owedPlanReviewPolicy(cardId);
    if (owed === null) return false;
    // A review started before the fingerprint existed was told its policy at start: record, don't steer.
    if (owed.state.planReviewPolicySent === undefined) {
      yield* recordPlanReviewPolicySent(owed.state, owed.fingerprint);
      return false;
    }
    const shell = yield* liveThread(owed.threadId).pipe(Effect.orElseSucceed(() => undefined));
    const text = planReviewPolicyMessage(owed.policy, owed.state.planReviewPolicySent);
    if (owed.state.status === "awaiting-input" || shell?.awaitingUserInput === true) {
      const handedOver =
        owed.policy.unattended &&
        !(owed.state.planReviewPolicySent ?? "").includes("unattended=true");
      if (owed.state.planReviewDoneAt === undefined && !handedOver) return false;
      const answered = yield* threads
        .answerPendingInput({
          commandId: yield* commandId("plan-review-policy-answer"),
          threadId: owed.threadId,
          text,
        })
        .pipe(
          Effect.tapError((error) =>
            Effect.logWarning("board supervisor: answerPendingInput failed", error),
          ),
          Effect.orElseSucceed(() => false),
        );
      // A step parked by a prose turn end has no request to answer: it gets a turn instead.
      const delivered =
        answered ||
        (shell?.awaitingUserInput !== true &&
          (yield* optional(
            "thread.send",
            threads.send({
              commandId: yield* commandId("plan-review-policy"),
              threadId: owed.threadId,
              text,
              attachments: [],
              runtimeMode: owed.state.runtimeMode,
              interactionMode: "default",
            }),
          )));
      if (!delivered) return false;
      yield* recordPlanReviewPolicySent(owed.state, owed.fingerprint);
      if (owed.state.status === "awaiting-input") yield* resumeParkedStep(owed.threadId);
      return true;
    }
    if (owed.state.status !== "running") return false;
    if (options?.idleOnly === true && (shell === undefined || shell.activeTurnRef != null)) {
      return false;
    }
    // Stamped only once the send lands, so a failed send stays owed for the next turn end.
    const sent = yield* optional(
      "thread.send",
      threads.send({
        commandId: yield* commandId("plan-review-policy"),
        threadId: owed.threadId,
        text,
        attachments: [],
        runtimeMode: owed.state.runtimeMode,
        interactionMode: "default",
      }),
    );
    if (!sent) return false;
    yield* recordPlanReviewPolicySent(owed.state, owed.fingerprint);
    return true;
  });

  /** A review started: its instructions (tool result or late-start turn) carry the policy, so
      record it as delivered, and an unattended review stops waiting on the human. */
  const handlePlanReviewStarted = Effect.fn("board-supervisor-handlePlanReviewStarted")(function* (
    event: Extract<BoardEvent, { type: "board.plan-review-started" }>,
  ) {
    const board = yield* readBoard;
    const settings = yield* boardSettings;
    const card = board.cards.find((candidate) => candidate.id === event.payload.cardId);
    const state = boardCardStepState(board, event.payload.cardId);
    if (card !== undefined && state !== null && state.stepId === event.payload.state.stepId) {
      const policy = planReviewPolicy({ board, card, settings, state });
      if (policy !== null && state.planReviewPolicySent === undefined) {
        yield* recordPlanReviewPolicySent(state, planReviewPolicyFingerprint(policy));
      }
      yield* reconcileStanceOverride(card, state);
    }
    yield* handlePlanReviewStartedLate(event);
  });

  /** Whether the Code review stage's open-as-draft setting is on. */
  const draftPullRequestsOn = Effect.fnUntraced(function* (card: BoardCard) {
    const board = yield* readBoard;
    const reviewStage = boardStageWithRole(board, "review");
    if (reviewStage === null) return false;
    const review = resolveBoardStageExecution(
      yield* boardSettings,
      reviewStage.stageId,
      boardProjectStageConfig(board, card.projectId),
    );
    return isBoardReviewStageExecution(review) && review.draftPullRequests;
  });

  /** T3o: who settles a review disagreement on this card's project, read live like every
      other review setting (T3O-151). `human` when the board has no review stage. */
  const reviewDisagreementsFor = Effect.fnUntraced(function* (card: BoardCard) {
    return resolveBoardReviewDisagreements(yield* boardSettings, yield* readBoard, card.projectId);
  });

  /** The base branch the envelope states, or null when it cannot be resolved —
      in which case the envelope says nothing rather than putting placeholder
      English where a branch name belongs. */
  const resolvePromptBaseBranch = Effect.fn("board-supervisor-resolvePromptBaseBranch")(function* (
    card: BoardCard,
  ) {
    const recorded = card.worktree?.baseRefName ?? null;
    if (recorded !== null) return recorded;
    if (card.baseBranch !== null) return card.baseBranch;
    const workspace = yield* workspaceFor(card);
    if (workspace.checkoutPath === null) return null;
    const { defaultBranch } = yield* passDefaultBranch(
      checkoutKey(workspace.workerId, card.projectId),
      workspace,
    );
    return resolveBoardCardEffectiveBase({
      card,
      cards: (yield* readBoard).cards,
      defaultBranch: defaultBranch === "" ? null : defaultBranch,
    });
  });

  /**
   * Admit a step that owns a live thread by nudging it, keeping the agent's context and never
   * putting two writers on one worktree. A gone thread answers `no-thread` and the caller spawns.
   * Admits before nudging: a refused admit after a nudge would leave an agent on a queued step.
   */
  const resumeExistingStepThread = Effect.fn("board-supervisor-resumeExistingStepThread")(
    function* (input: { readonly card: BoardCard; readonly state: BoardCardStepState }) {
      const { card, state } = input;
      if (state.threadId === null) return "no-thread";
      // A card moved since this thread ran starts afresh where it is now. Checked before reading
      // the thread: the old worker may be offline or removed, and the caller already holds a slot.
      const board = yield* readBoard;
      const link = card.threadLinks.find((candidate) => candidate.threadId === state.threadId);
      const fresh = board.cards.find((candidate) => candidate.id === card.id) ?? card;
      if (
        link !== undefined &&
        state.mode !== "plan" &&
        boardThreadLinkWorkerId(link) !==
          (boardCardPlacementTarget(fresh) ?? boardCardEffectiveWorkerId(fresh))
      ) {
        return "no-thread";
      }
      if (yield* threadGone(state.threadId)) return "no-thread";
      // A stall read at the turn end can be stale by now: a thread that has since ended its turn to
      // wait on its own background work goes on the check-in schedule, not the stall nudge, and
      // the misread stall's charge is refunded.
      const waitingOnBackground =
        state.stalledReason === "waiting-retry" &&
        !state.humanInLoop &&
        (yield* liveThread(state.threadId).pipe(
          Effect.map((shell) => shell?.waitingOnBackground ?? false),
          Effect.catchCause(() => Effect.succeed(false)),
        ));
      const admitted = yield* dispatchOptional({
        type: "board.card.admit-step",
        commandId: yield* commandId("admit-step"),
        cardId: card.id,
        stepId: state.stepId,
        admitted: true,
        threadId: state.threadId,
        ...(waitingOnBackground ? { refundStall: true as const } : {}),
        createdAt: yield* nowIso,
      });
      if (!admitted) return "refused";
      if (waitingOnBackground) {
        yield* Effect.logInfo(
          "board supervisor: stall retry found the thread waiting on background work",
          {
            cardId: card.id,
            stepId: state.stepId,
            threadId: state.threadId,
          },
        );
        beginBackgroundWait(state.threadId, yield* nowIso);
        return "admitted";
      }
      // The resume text depends on why it stopped; a backoff rung resumes with the recovery nudge
      // recomposed from the step row.
      const text =
        state.stalledReason === "usage-limit"
          ? BOARD_STEP_USAGE_LIMIT_RESUME_NUDGE
          : state.stalledReason === "waiting-retry"
            ? boardRecoveryNudge({
                stallCount: state.stallCount,
                endedWithQuestion: yield* endedWithQuestion(state),
                stepId: state.stepId,
                disagreements: yield* reviewDisagreementsFor(card),
              })
            : BOARD_STEP_RESUME_NUDGE;
      yield* sendTurn({
        threadId: state.threadId,
        text,
        runtimeMode: state.runtimeMode,
      });
      return "admitted";
    },
  );

  /**
   * Leave a step queued, saying which limit holds it. A pending
   * step is recorded queued; a queued one is re-recorded only when the limit
   * changed, so a card waiting on a full worker writes one event, not one per
   * scheduling pass.
   */
  const holdQueued = Effect.fn("board-supervisor-holdQueued")(function* (
    state: BoardCardStepState,
    queuedBy: BoardStepQueuedBy,
    queuedDetail: BoardStepQueuedDetail | null = null,
  ) {
    if (
      state.status !== "pending" &&
      state.queuedBy === queuedBy &&
      canonicalJson(state.queuedDetail) === canonicalJson(queuedDetail)
    ) {
      return;
    }
    yield* dispatch({
      type: "board.card.admit-step",
      commandId: yield* commandId("admit-step"),
      cardId: state.cardId,
      stepId: state.stepId,
      admitted: false,
      threadId: null,
      queuedBy,
      ...(queuedDetail === null ? {} : { queuedDetail }),
      createdAt: yield* nowIso,
    });
  });

  /**
   * Stall a step whose provider instance its worker does not have: the
   * board never runs it elsewhere or on another provider. Amber, for
   * a human — another worker, or a model this one offers — and it spends no
   * recovery budget, because the agent never ran.
   */
  const stallProviderMissing = Effect.fn("board-supervisor-stallProviderMissing")(function* (
    state: BoardCardStepState,
    workerId: BoardWorkerId,
  ) {
    yield* dispatch({
      type: "board.card.recover-step",
      commandId: yield* commandId("recover-step"),
      cardId: state.cardId,
      stepId: state.stepId,
      threadId: state.threadId,
      escalateToHuman: true,
      progressed: false,
      lastError: `The step's provider instance '${state.providerInstanceId}' isn't on worker ${workerId}.`,
      stalledReason: "provider-not-on-worker",
      chargeBudget: false,
      createdAt: yield* nowIso,
    });
  });

  /**
   * Stall a step its worker can't be asked about any more (removed, or the card force-moved off
   * it): amber, no recovery budget spent, slot released.
   */
  const stallWorkerRemoved = Effect.fn("board-supervisor-stallWorkerRemoved")(function* (
    state: BoardCardStepState,
    detail: string,
  ) {
    const landed = yield* dispatchOptional({
      type: "board.card.recover-step",
      commandId: yield* commandId("worker-removed"),
      cardId: state.cardId,
      stepId: state.stepId,
      threadId: state.threadId,
      escalateToHuman: true,
      progressed: false,
      lastError: detail,
      stalledReason: "worker-removed",
      chargeBudget: false,
      createdAt: yield* nowIso,
    });
    if (landed) yield* releaseSlot(state);
  });

  /**
   * Whether a step is running on its thread or parked on it waiting to resume there. A human's
   * Pause is excluded: their resume starts afresh wherever the card now is.
   */
  const stepBoundToThread = (state: BoardCardStepState) =>
    state.threadId !== null &&
    (state.status === "running" ||
      state.status === "completing" ||
      state.status === "awaiting-input" ||
      (state.status === "stalled" && state.stalledReason !== "worker-removed"));

  /** Every step running or parked on a worker just removed from the board.
      A card that follows the default from now on restarts there. */
  const stallStepsOnRemovedWorker = Effect.fn("board-supervisor-stallStepsOnRemovedWorker")(
    function* (workerId: BoardWorkerId) {
      reconciledWorkers.delete(workerId);
      heldSignals.delete(workerId);
      decidedThreads.delete(workerId);
      const board = yield* readBoard;
      for (const state of boardNonTerminalStepStates(board)) {
        if (!stepBoundToThread(state)) continue;
        if (slotKeyFor(board, state).workerId !== workerId) continue;
        yield* stallWorkerRemoved(state, "The worker this step ran on was removed from the board.");
      }
      yield* requeueResolvedPlacementStalls();
    },
  );

  /**
   * A live step still reads as running or parked on an unreachable worker while the card now
   * runs elsewhere. Nothing will end or resume that run, so it is stalled.
   */
  const stallStrandedStep = Effect.fn("board-supervisor-stallStrandedStep")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    const state = boardCardStepState(board, cardId);
    if (card === undefined || state === null || !stepBoundToThread(state)) return;
    const at = slotKeyFor(board, state).workerId;
    // T3o: a planning thread carries on where it runs (T3O-87); a build step runs at its worktree.
    const runsOn =
      card.workerMove?.status === "moving"
        ? card.workerMove.toWorkerId
        : state.mode === "plan"
          ? at
          : (boardCardPlacementTarget(card) ?? boardCardEffectiveWorkerId(card));
    if (at === runsOn || !(yield* workerPausedNow)(at)) return;
    yield* stallWorkerRemoved(state, "The card was moved off the worker this step ran on.");
  });

  /**
   * Provision a build step's worktree at stage entry only where it can run now. Other cards are
   * left to `schedule()`, so a worktree is never cut on the wrong worker.
   */
  const provisionPlacedBuildStep = Effect.fn("board-supervisor-provisionPlacedBuildStep")(
    function* (cardId: BoardCardId) {
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === cardId);
      const state = boardCardStepState(board, cardId);
      if (card === undefined || state === null || card.workerMove !== null) return;
      // T3o: with capacity, placement goes through the queue in order, never eagerly (T3O-86).
      if (Option.isSome(capacityAdmission) && card.group === null) return;
      const { gate } = yield* placementFor(board, card, state);
      if (gate.kind !== "ready") return;
      yield* provisionBuildStep(card);
    },
  );

  /**
   * Requeue a step stalled for a missing provider once its card can run it, or one stalled for
   * a removed worker once the card is moved, re-pinned or the worker is back. The following pass
   * re-checks, so a step whose worker still can't run it simply stalls again.
   */
  const requeueResolvedPlacementStalls = Effect.fn(
    "board-supervisor-requeueResolvedPlacementStalls",
  )(function* (onlyCardId?: BoardCardId) {
    const board = yield* readBoard;
    for (const state of board.stepStates ?? []) {
      if (
        state.status !== "stalled" ||
        (state.stalledReason !== "provider-not-on-worker" &&
          state.stalledReason !== "worker-removed")
      )
        continue;
      if (onlyCardId !== undefined && state.cardId !== onlyCardId) continue;
      const card = board.cards.find((candidate) => candidate.id === state.cardId);
      if (card === undefined || card.archivedAt !== null) continue;
      if (
        state.stalledReason === "worker-removed" &&
        (card.placementOrphaned !== null || card.workerMove !== null)
      ) {
        continue;
      }
      // Not while the worker is offline: nothing has been fixed, and
      // requeueing would hide the needs-a-human stall until it reconnects and
      // stalls again. A worker still cloning the project (a re-pin to one
      // being set up) requeues, and the pass holds the step as "setting up".
      const { gate } = yield* placementFor(board, card, state);
      if (gate.kind === "offline") continue;
      // A step whose worker went is requeued whatever the new one lacks: the
      // pass that follows stalls it again for the reason that now applies.
      if (gate.kind === "provider-missing" && state.stalledReason === "provider-not-on-worker") {
        continue;
      }
      yield* dispatch({
        type: "board.card.requeue-step",
        commandId: yield* commandId("requeue-step"),
        cardId: card.id,
        preserveBudget: true,
        createdAt: yield* nowIso,
      });
    }
  });

  // Spawn one build-mode step's thread on the card's worktree, its capacity already granted
  // (T3O-86): the worker's own agent cap may still hold it (`agent-cap`). Enforces the
  // one-writer-per-worktree invariant first.
  const admitBuildCandidate = Effect.fn("board-supervisor-admitBuildCandidate")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
    readonly worktreePath: string;
  }) {
    const { card, state } = input;
    // One writer at a time per worktree (an invariant). The assertion counts
    // the writer we are ABOUT to spawn, so an existing writer plus the new one
    // fails it; on failure we REFUSE before acquiring a slot, so the invariant
    // blocks rather than stranding a slot.
    const board = yield* readBoard;
    // Re-check on the fresh read: external RPC commands are not serialised with
    // the worker, so the card may have been archived since `schedule` snapshot
    // it — admitting would be rejected AFTER the slot was acquired.
    const fresh = board.cards.find((candidate) => candidate.id === card.id);
    // T3o: nor parked since, which the schedule's skip read too early to see (T3O-159).
    if (fresh === undefined || fresh.archivedAt !== null || isBoardCardSuspended(fresh)) return;
    // A step being RE-admitted already owns its thread (a paused step
    // resumed through the queue keeps the conversation it had), so counting it
    // alongside the `board-admit:` sentinel below would be counting the same
    // writer twice and the re-admission would refuse itself every time.
    const liveWriters = (board.stepStates ?? [])
      .filter(
        (candidate) =>
          candidate.cardId === card.id &&
          !isBoardTerminalStepStatus(candidate.status) &&
          candidate.threadId !== null &&
          !(candidate.stepId === state.stepId && candidate.threadId === state.threadId),
      )
      .map((candidate) => String(candidate.threadId));
    const wouldConflict = yield* assertSingleBoardWorktreeWriter({
      cardId: card.id,
      activeWriterThreadIds: [...liveWriters, `board-admit:${state.stepId}`],
    }).pipe(
      Effect.as(false),
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: refusing to spawn a second writer", {
          cardId: card.id,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as(true)),
      ),
    );
    if (wouldConflict) return;

    yield* Effect.gen(function* () {
      // A step that already owns a live thread is being RESUMED, not started:
      // it was paused, a human pressed Resume, and the governor has just
      // admitted it. A refused resume must give the slot straight back, or the
      // acquire above leaks capacity nothing will ever release.
      const resumed = yield* resumeExistingStepThread({ card, state });
      if (resumed === "refused" || resumed === "admitted") return;
      const threadId = yield* spawnStepThread({
        card,
        step: {
          stepId: state.stepId,
          stepLabel: state.stepLabel,
          stageLabel: state.stageLabel,
          providerInstanceId: state.providerInstanceId,
          model: state.model,
          mode: state.mode,
          runtimeMode: state.runtimeMode,
          modelOptions: state.modelOptions,
          forceStart: state.forceStart,
        },
        worktreePath: input.worktreePath,
        branch: card.worktree?.branch ?? null,
        runSetup: true,
        text: stepPromptFor(card, state),
      });
      if (threadId === null || threadId === "no-agent-model") {
        yield* escalateSpawnFailure({ card, state, ...spawnFailureError(threadId) });
        return;
      }
      if (threadId === "worker-offline") {
        // Its worker went between the placement gate and the spawn, and was
        // sent nothing: the step waits for it, as the gate would have held it.
        yield* holdQueued(state, "worker-offline");
        return;
      }
      if (threadId === "agent-cap") {
        // T3o: the worker runs as many agents as it allows (T3O-86); the next pass retries.
        yield* holdQueued(state, "agent-cap", {
          workerId: slotKeyFor(yield* readBoard, state).workerId,
        });
        return;
      }
      if (threadId === "provider-disabled") {
        yield* stallProviderDisabled(card, state);
        return;
      }
      // If admit-step does not land, `slotHeld` stays false and nothing would release the slot:
      // release it here and unlink the orphaned thread.
      const admitLanded = yield* boardEngine
        .dispatch({
          type: "board.card.admit-step",
          commandId: yield* commandId("admit-step"),
          cardId: card.id,
          stepId: state.stepId,
          admitted: true,
          threadId,
          createdAt: yield* nowIso,
        })
        .pipe(
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "board supervisor: admit-step rejected after spawn; unlinking the thread",
              {
                cardId: card.id,
                stepId: state.stepId,
                cause: Cause.pretty(cause),
              },
            ).pipe(Effect.as(false)),
          ),
        );
      if (!admitLanded) {
        // Interrupt the orphan's turn. This lands only if the session has bound; otherwise
        // `orphanedThreads` re-dispatches it on the thread's `session.started`.
        orphanedThreads.add(String(threadId));
        yield* interruptOrphan(threadId);
        yield* dispatch({
          type: "board.card.unlink-thread",
          commandId: yield* commandId("unlink-orphan"),
          cardId: card.id,
          threadId,
          createdAt: yield* nowIso,
        });
        // Unlinked while alive, so no card derives it any more. It is a
        // thread for a step the board refused to admit — nothing will use it.
        abandonedThreads.add(String(threadId));
      }
    });
  });

  // A plan-mode step holds no slot and needs no worktree: spawn it directly
  // in the project workspace root and mark it admitted. The decider records
  // `slotHeld: false` for a plan-mode admit, so nothing is charged against the
  // concurrency ceiling.
  const admitPlanStep = Effect.fn("board-supervisor-admitPlanStep")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
  }) {
    const { card, state } = input;
    // T3o: re-read, as a build step does: a park may have landed since the schedule's snapshot.
    const fresh = (yield* readBoard).cards.find((candidate) => candidate.id === card.id);
    if (fresh === undefined || fresh.archivedAt !== null || isBoardCardSuspended(fresh)) return;
    // A paused plan-mode step resumes its existing thread like a build step. It holds no slot, so
    // a refusal leaks nothing and leaves the step queued.
    const resumed = yield* resumeExistingStepThread({ card, state });
    if (resumed !== "no-thread") return;
    const model = yield* readModel;
    const cwd = projectCwd(model, card);
    if (cwd === null) {
      // Same wedge as a refused spawn, so the same exit: left `pending`, the
      // step would be re-offered and re-logged at every boundary forever with
      // nothing the human can see or restart.
      yield* Effect.logWarning("board supervisor: no project cwd for plan-mode step", {
        cardId: card.id,
      });
      yield* escalateSpawnFailure({ card, state });
      return;
    }
    const threadId = yield* spawnStepThread({
      card,
      step: {
        stepId: state.stepId,
        stepLabel: state.stepLabel,
        stageLabel: state.stageLabel,
        providerInstanceId: state.providerInstanceId,
        model: state.model,
        mode: state.mode,
        runtimeMode: state.runtimeMode,
        modelOptions: state.modelOptions,
        forceStart: state.forceStart,
      },
      worktreePath: cwd,
      branch: null,
      runSetup: false,
      text: stepPromptFor(card, state),
    });
    // A plan step holds no slot, so a failed spawn leaks no capacity — but it
    // must still not be admitted against a thread that was never created.
    if (threadId === null || threadId === "no-agent-model") {
      yield* escalateSpawnFailure({ card, state, ...spawnFailureError(threadId) });
      return;
    }
    if (threadId === "worker-offline") {
      yield* holdQueued(state, "worker-offline");
      return;
    }
    if (threadId === "agent-cap") {
      yield* holdQueued(state, "agent-cap");
      return;
    }
    if (threadId === "provider-disabled") {
      yield* stallProviderDisabled(card, state);
      return;
    }
    yield* dispatch({
      type: "board.card.admit-step",
      commandId: yield* commandId("admit-step"),
      cardId: card.id,
      stepId: state.stepId,
      admitted: true,
      threadId,
      createdAt: yield* nowIso,
    });
  });

  /** A step's place in the queue: stage descending, started before unstarted, priority, then drag order. */
  const queueCandidate = (
    board: BoardState,
    card: BoardCard,
    state: BoardCardStepState,
  ): BoardQueueCandidate => ({
    cardId: card.id,
    stepId: state.stepId,
    providerInstanceId: state.providerInstanceId,
    stageOrder: boardStageIndex(board, card.stage),
    // "Started" = the card has begun THIS stage's step (a recorded completion for it), so a
    // re-entered stage never ranks as mid-flight on a fresh run; or the step already owns a
    // thread: a paused step sent back through the queue is mid-stage with no completion.
    started:
      state.threadId !== null ||
      boardCardStepCompletions(board, card.id).some((c) => c.stepId === state.stepId),
    priority: boardCardEffectivePriority(card),
    orderKey: card.orderKey,
  });

  // The governor's scheduling pass. Plan-mode steps spawn
  // immediately (no slot, no worktree). Build-mode steps waiting for a slot,
  // whose worktree is ready, are ordered by the queue rule (stage desc →
  // started before unstarted → card priority → drag order) and offered to the governor greedily.
  const schedule = () => withRepositoryKeyMemo(schedulePass());
  const schedulePass = Effect.fn("board-supervisor-schedule")(function* () {
    // Queued CI passes go first: whatever freed a slot (a step settling, a
    // pass ending) runs this pass, and CI cards are later-stage than any step.
    // T3o: a parked or finished card's room reaches the queue now (T3O-86).
    if (Option.isSome(capacityAdmission)) {
      yield* capacityAdmission.value.releaseForWaiting();
      yield* capacityAdmission.value.resizeGrants();
    }
    // T3o: a suspended card's CI waits with its steps (T3O-159).
    const suspendedCards = new Set(
      (yield* readBoard).cards.filter(isBoardCardSuspended).map((card) => String(card.id)),
    );
    yield* ciPasses.admitQueued((cardId) => suspendedCards.has(cardId));
    // A snapshot: a retry may settle its own entry while the pass walks them.
    for (const [cardId, waiting] of Array.from(ciWaitingForRoom)) {
      const card = (yield* readBoard).cards.find((candidate) => candidate.id === cardId);
      if (
        card === undefined ||
        card.archivedAt !== null ||
        card.stage !== BOARD_SEED_STAGE_IDS.ci
      ) {
        ciWaitingForRoom.delete(cardId);
        continue;
      }
      if (isBoardCardSuspended(card)) continue;
      yield* waiting.retry;
    }
    const board = yield* readBoard;
    // Read once for the whole pass: every candidate is gated against the same
    // instant, so a long pass cannot admit one card and withhold its neighbour
    // over a boundary that moved underneath them.
    const nowMs = Date.parse(yield* nowIso);
    const entries = new Map<
      string,
      {
        readonly card: BoardCard;
        readonly state: BoardCardStepState;
        /** Null for a card the placement gate places this pass. */
        readonly workerId: BoardWorkerId | null;
      }
    >();
    const candidates: BoardQueueCandidate[] = [];
    for (const state of board.stepStates ?? []) {
      if (state.status !== "pending" && state.status !== "queued") continue;
      const card = board.cards.find((candidate) => candidate.id === state.cardId);
      if (card === undefined || card.archivedAt !== null) continue;
      // T3o: a suspended card is held above every branch, Force start included (T3O-159).
      if (isBoardCardSuspended(card)) continue;
      // A card moving to another worker holds until its new worktree is
      // ready, and one whose move failed until a human retries or picks
      // another worker — its old worktree is gone.
      if (card.workerMove !== null) continue;
      // T3o: an unpinned build step with no worktree is placed by the gate, which ranks every
      // worker; a pinned or placed card (or a planning step) waits on one worker here (T3O-87).
      if (
        state.mode !== "plan" &&
        card.group === null &&
        card.pinnedWorkerId === null &&
        boardCardPlacementTarget(card) === null &&
        !(state.forceStart !== true && !isBoardCardScheduleDue(card.scheduledStartAt, nowMs))
      ) {
        const key = `${String(card.id)}::${state.stepId}`;
        entries.set(key, { card, state, workerId: null });
        candidates.push(queueCandidate(board, card, state));
        continue;
      }
      // Placement: the step runs on the card's worker, and only
      // once that worker is online, has a checkout of the project and has the
      // step's provider instance. Ahead of the plan branch: a planning thread
      // needs the checkout as much as a build does.
      const placed = yield* placementFor(board, card, state);
      // T3o: nothing starts on a worker mid-removal; its classification decides (T3O-87).
      if ((yield* closedWorkersNow).has(placed.workerId)) continue;
      if (placed.gate.kind === "offline") {
        // Held, saying so: the card wears Worker offline until its
        // worker is back.
        yield* holdQueued(state, "worker-offline");
        continue;
      }
      if (placed.gate.kind === "needs-update") {
        yield* holdQueued(state, "needs-update", { workerId: placed.workerId });
        continue;
      }
      if (placed.gate.kind === "no-checkout") {
        yield* holdQueued(state, "setup");
        continue;
      }
      if (placed.gate.kind === "provider-missing") {
        yield* stallProviderMissing(state, placed.workerId);
        continue;
      }
      if (state.mode === "plan") {
        // T3o: planning on the board server needs its checkout and the provider signed in
        // there (T3O-87); never CPU or RAM.
        if (placed.workerId === BOARD_LOCAL_WORKER_ID) {
          // A fresh spawn the agent cap would refuse waits before any git or fetch: the
          // spawn itself still reserves under the cap.
          if (
            state.threadId === null &&
            state.forceStart !== true &&
            Option.isSome(capacityClient) &&
            (yield* capacityClient.value.localAgentCapFull(state.providerInstanceId)) !== null
          ) {
            yield* holdQueued(state, "agent-cap");
            continue;
          }
          const problem = yield* serverPlanningProblem(card, state.providerInstanceId);
          if (problem !== null) {
            yield* holdQueued(state, problem.queuedBy, problem.detail);
            continue;
          }
        }
        // Plan-mode holds no slot: spawn a freshly selected step now. Nothing
        // withholds a plan step, so `queued` used to be unreachable here — but a
        // paused planning step sent back through Resume arrives exactly
        // that way, and skipping it would wedge the card in the queue forever.
        yield* admitPlanStep({ card, state });
        continue;
      }
      // Scheduled-start gate, before provisioning or a claim: a future card holds neither and
      // cuts no branch from a base that will have moved. After the plan-mode branch, since a
      // plan step is never withheld. `forceStart` wins.
      if (!state.forceStart && !isBoardCardScheduleDue(card.scheduledStartAt, nowMs)) {
        continue;
      }
      const key = `${String(card.id)}::${state.stepId}`;
      entries.set(key, { card, state, workerId: placed.workerId });
      candidates.push(queueCandidate(board, card, state));
    }
    // A force-started step is offered FIRST, whatever its position in the queue.
    const ordered = orderBoardQueue(candidates).map((candidate) => ({
      candidate,
      entry: entries.get(`${String(candidate.cardId)}::${candidate.stepId}`),
    }));
    const forced = ordered.filter(({ entry }) => entry?.state.forceStart === true);
    const rest = ordered.filter(({ entry }) => entry?.state.forceStart !== true);
    // T3o: cards are placed in queue order; holds keep a later card off a worker held for an
    // earlier one (T3O-87). Each grant this pass is subtracted from the worker's last snapshot.
    const pass: PlacementPass = { grants: new Map(), ahead: new Set(), warm: new Map() };
    for (const { entry } of [...forced, ...rest]) {
      if (entry === undefined) continue;
      yield* offerBuildCandidate({ ...entry, pass });
      pass.ahead?.add(String(entry.card.id));
    }
  });

  /**
   * T3o: one build-mode step in queue order (T3O-86). A card with no worktree takes a
   * placement claim on its worker, immediately before its provision; a placed card that is
   * light takes a grow claim; then its thread spawns. Each hold says why it waits.
   */
  const offerBuildCandidate = Effect.fn("board-supervisor-offerBuildCandidate")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
    /** Null until the placement gate places the card. */
    readonly workerId: BoardWorkerId | null;
    readonly pass: PlacementPass;
  }) {
    const { card, state, pass } = input;
    let worktreePath =
      card.worktree !== null && card.worktree.status === "ready" ? card.worktree.path : null;
    // Anything not `ready` or mid-`provisioning` is (re)provisioned here, so a failure is a
    // visible, retried step rather than a wedged pending one. `ensureWorktree` is idempotent
    // and attaches to an existing branch.
    const needsWorktree =
      worktreePath === null &&
      (card.worktree === null ||
        card.worktree.status !== "provisioning" ||
        interruptedProvisions.has(String(card.id)));
    if (worktreePath === null && !needsWorktree) return;
    if (needsWorktree) {
      // Until the one-time upgrade has run, the board claims no new placement.
      if (
        Option.isSome(capacityClient) &&
        card.group === null &&
        !state.forceStart &&
        !(yield* capacityUpgradeDone)
      ) {
        return;
      }
      const provisioned = yield* provisionBuildStep(
        card,
        { providerInstanceId: state.providerInstanceId, force: state.forceStart },
        pass,
      );
      if (provisioned !== null && typeof provisioned === "object") {
        yield* holdQueued(state, provisioned.queuedBy, provisioned.detail);
        return;
      }
      worktreePath = provisioned;
    } else if (Option.isSome(capacityAdmission)) {
      const placedOn = boardCardPlacementTarget(card);
      const growHeld =
        placedOn !== null && boardHolds.get(String(card.id))?.get(placedOn)?.kind === "grow";
      const hold = yield* capacityAdmission.value.ensureHeavy(
        card,
        state.providerInstanceId,
        state.forceStart,
        growHeld,
      );
      if (hold === null) {
        if (placedOn !== null) forgetHold(String(card.id), placedOn);
      } else {
        // T3o: finishing beats starting: a placed card short of room holds its own worker
        // (T3O-87). It can go nowhere else.
        // A wait on anything but room (quota, setup, an offline worker) must not keep its
        // worker closed to every board, so its grow hold goes.
        if (
          hold.queuedBy !== "capacity" &&
          placedOn !== null &&
          growHeld &&
          Option.isSome(capacityClient)
        ) {
          yield* capacityClient.value.releaseHold(placedOn, String(card.id));
          forgetHold(String(card.id), placedOn);
        }
        const grown =
          hold.queuedBy === "capacity" && placedOn !== null && Option.isSome(capacityClient)
            ? yield* askGrowHold(card, placedOn, state.providerInstanceId)
            : false;
        yield* grown
          ? holdQueued(state, "holding", { workerId: placedOn! })
          : holdQueued(state, hold.queuedBy, hold.detail);
        return;
      }
    }
    if (worktreePath === null) return;
    // T3o: a setup that holds the agent, running or failed, holds the step (T3O-86).
    if (Option.isSome(cardSetup)) {
      const fresh = (yield* readCard(card.id)) ?? card;
      const hold = yield* cardSetup.value.gate(
        fresh,
        boardCardPlacementTarget(fresh) ?? input.workerId ?? BOARD_LOCAL_WORKER_ID,
      );
      if (hold !== null) {
        yield* holdQueued(state, hold.queuedBy, hold.detail);
        return;
      }
    }
    yield* admitBuildCandidate({ card, state, worktreePath });
  });

  // The base's tip as the remote has it, fetched first, so a merge from another worker counts as
  // movement. Null when unmeasurable: staleness is measured, never assumed.
  const measureBaseTip = Effect.fn("board-supervisor-measureBaseTip")(function* (card: BoardCard) {
    const baseRefName = card.worktree?.baseRefName ?? null;
    if (baseRefName === null) return null;
    const workspace = yield* workspaceFor(card);
    if (workspace.checkoutPath === null) return null;
    return yield* workspace.measureBaseTip({ baseRefName }).pipe(
      Effect.map((measured) => measured.tip),
      Effect.catchCause(() => Effect.succeed(null as string | null)),
    );
  });

  // Whether the base moved since the run row's `baseTipAtRoundStart`; the reactor's one impure
  // input to `planNext` and the crossing/merge-click interceptions.
  const resolveBaseStale = Effect.fn("board-supervisor-resolveBaseStale")(function* (
    card: BoardCard,
    /** The card's `resolveBaseRetargetTarget`, when the caller already has it. */
    retargetedTo?: string | null,
  ) {
    // A retarget counts at any level: the stated base and the actual cut point disagree, so a pull
    // request would show commits nobody wrote. This lets even a top-level card get a sync step.
    if (
      (retargetedTo === undefined ? yield* resolveBaseRetargetTarget(card) : retargetedTo) !== null
    )
      return true;
    // Tip movement counts only for sub-board children: siblings are created to collide on their
    // shared base, while a top-level base moving is ordinary trunk development.
    if (card.parentCardId === null) return false;
    const board = yield* readBoard;
    // Only cards merging into an integration branch: a child of an
    // inherit group lands on trunk like a top-level card.
    if (!boardCardMergesIntoIntegrationBranch(board, card)) return false;
    const recorded = boardCardStepState(board, card.id)?.baseTipAtRoundStart ?? null;
    if (recorded === null) return false;
    const tip = yield* measureBaseTip(card);
    if (tip === null || tip === recorded) return false;
    // A merged pull request has nothing left to rebase, and its own merge moved the base: holding
    // it would loop review ↔ merge forever. Refreshed here, only once movement is seen, so the
    // merged-done gate gets the merged state to settle on.
    yield* refreshCardPullRequestLink(card);
    const fresh = (yield* readCard(card.id)) ?? card;
    return fresh.pullRequest?.state !== "merged";
  });

  /**
   * The base the card was retargeted at, when it differs from the one its branch was cut from;
   * null when they agree, with no live branch, or when unresolvable. The one source for the
   * retarget trigger, the sync target, `record-base-ref` and the card's divergence line.
   */
  const resolveBaseRetargetTarget = Effect.fn("board-supervisor-resolveBaseRetargetTarget")(
    function* (card: BoardCard) {
      const recorded = card.worktree?.baseRefName ?? null;
      if (recorded === null || !boardCardHasLiveBranch(card)) return null;
      // Only an unpinned top-level card needs the project default (git); everything else answers
      // from fields, so this check, run at every plan and crossing, usually does no I/O.
      const needsDefault =
        card.parentCardId === null
          ? card.baseBranch === null
          : !boardCardMergesIntoIntegrationBranch(yield* readBoard, card);
      const defaultBranch = needsDefault
        ? yield* Effect.gen(function* () {
            const workspace = yield* workspaceFor(card);
            if (workspace.checkoutPath === null) return null;
            const resolved = yield* resolveDefaultBranch(workspace);
            return resolved.defaultBranch === "" ? null : resolved.defaultBranch;
          })
        : null;
      // A child always needs the cards: an inherit group resolves through its
      // own parent chain, which can end at a pinned or unpinned top level.
      const effective = resolveBoardCardEffectiveBase({
        card,
        cards: card.parentCardId === null ? [] : (yield* readBoard).cards,
        defaultBranch,
      });
      return effective !== null && effective !== recorded ? effective : null;
    },
  );

  /** `baseStale` and `baseRetargetedTo` for a plan, resolving the retarget once. */
  const resolveBaseDrift = Effect.fn("board-supervisor-resolveBaseDrift")(function* (
    card: BoardCard,
    skipStale = false,
  ) {
    const baseRetargetedTo = yield* resolveBaseRetargetTarget(card);
    const baseStale = skipStale ? false : yield* resolveBaseStale(card, baseRetargetedTo);
    return { baseStale, baseRetargetedTo };
  });

  // Measured fresh when the plan starts a review round (`recordBaseTip`), else carried forward
  // so a round's later steps keep the tip their review started from.
  const baseTipForPlan = Effect.fn("board-supervisor-baseTipForPlan")(function* (
    card: BoardCard,
    recordBaseTip: boolean,
  ) {
    if (recordBaseTip) return yield* measureBaseTip(card);
    const board = yield* readBoard;
    return boardCardStepState(board, card.id)?.baseTipAtRoundStart ?? null;
  });

  // The `select-step` fields that record a new settling review round, empty for any other plan.
  // A plan that starts a review round also logs its mode, so settling defaults can be tuned
  // from real loops.
  const reviewRoundModeFields = Effect.fn("board-supervisor-reviewRoundModeFields")(function* (
    card: BoardCard,
    plan: Extract<BoardStagePlan, { readonly kind: "run" }>,
  ) {
    if (!plan.recordBaseTip) return {};
    const mode =
      plan.reviewRoundMode?.mode ?? boardReviewRoundModeOf(card.reviewOverrides, plan.round);
    const board = yield* readBoard;
    const previous =
      plan.round > 1
        ? boardReviewRoundForcingSummary({
            round: plan.round - 1,
            completions: boardCardStepCompletions(board, card.id),
            overrides: card.reviewOverrides,
          })
        : null;
    yield* Effect.logInfo("board: review round starting", {
      cardId: card.id,
      round: plan.round,
      mode: mode.kind,
      sinceSha: mode.kind === "settling" ? mode.sinceSha : null,
      previousForcingFindings: previous?.count ?? null,
      previousHadCritical: previous?.critical ?? null,
    });
    return plan.reviewRoundMode === undefined ? {} : { reviewRoundMode: plan.reviewRoundMode };
  });

  // What a finished review read, beside the mode its round was started in.
  const logReviewScope = Effect.fn("board-supervisor-logReviewScope")(function* (
    card: BoardCard,
    stepId: string,
    completions: ReadonlyArray<BoardStepCompletion>,
  ) {
    const parsed = parseReviewStepId(stepId);
    if (parsed?.phase !== "review") return;
    const completion = completions.find(
      (recorded) => recorded.stepId === stepId && recorded.outcome === "succeeded",
    );
    if (completion === undefined) return;
    const review = Option.getOrNull(
      decodeReviewPayload(parseBoardStepPayloadJson(completion.payload)),
    );
    yield* Effect.logInfo("board: review round reviewed", {
      cardId: card.id,
      round: parsed.round,
      mode: boardReviewRoundModeOf(card.reviewOverrides, parsed.round).kind,
      scope: review?.scope ?? null,
      findings: review?.findings.length ?? null,
    });
  });

  // Resolves the stage's execution config, freezes it onto the run row and spawns. Auto-kickoff
  // acts only on auto-executing stages; on-demand always starts. A re-entry opens a clean
  // human-in-the-loop thread with no prompt; a stage with a live thread is skipped.
  const beginStageRun = Effect.fn("board-supervisor-beginStageRun")(function* (input: {
    readonly card: BoardCard;
    readonly onDemand: boolean;
    /** Reconcile's end-of-boot kickoff pass (see `reconcile`): FIRST entries
        only — a re-entry's clean human thread stays a human action (drag /
        on-demand), never a restart side effect. */
    readonly bootPass?: boolean;
  }) {
    const { card, onDemand } = input;
    const bootPass = input.bootPass === true;
    const board = yield* readBoard;
    const stage = boardStageById(board, card.stage);
    if (stage === null) return;
    // A split parent builds through its children: while any is unfinished no run starts, since a
    // thread for a frozen card could only watch.
    if (boardCardUnfinishedChildren(board, card.id).length > 0) return;
    // A group's pipeline is paused: it runs only the integration
    // review of its own branch, once every active child is done. An inherit
    // group or an empty heading never runs anything.
    {
      const group = boardCardGroupOf(board, card);
      if (
        group !== null &&
        (group.target !== "own" || boardCardActiveChildren(board, card.id).length === 0)
      ) {
        return;
      }
    }
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      card.stage,
      boardProjectStageConfig(board, card.projectId),
    );
    const mergeRole = effectiveBoardStageRole(stage) === "merge";
    // An on-demand request for a stage that runs nothing must not spawn a promptless thread.
    // Checked after superseding a stalled step, which Restart still offers on an empty stage.
    const emptyOnDemand =
      onDemand &&
      !exec.autoExecute &&
      !mergeRole &&
      !isBoardReviewStageExecution(exec) &&
      exec.prompt.trim() === "";
    // The automatic kickoff never starts a run while one is live or tramples a thread on the stage.
    // An on-demand restart supersedes whatever the card rests on instead: settle the old step
    // abandoned, stop its thread, spawn fresh, so no two threads own one step.
    const existing = boardCardStepState(board, card.id);
    let kept: ThreadId | null = null;
    if (onDemand) {
      if (existing !== null && !isBoardTerminalStepStatus(existing.status)) {
        yield* settleStep({ card, state: existing, outcome: "abandoned" });
        // Stalled and paused steps drive nothing; anything else may still have a turn in the
        // worktree, and a restart must not create a second writer.
        if (
          existing.status !== "stalled" &&
          existing.status !== "paused" &&
          existing.threadId !== null
        ) {
          yield* interruptOrphan(existing.threadId);
          // Named so its interrupt is not read as a human Stop; the release
          // sweep settles it from the retired link below.
          abandonedThreads.add(String(existing.threadId));
        }
      }
      // Retire the stage's own threads (role = stage id) so they don't trip the live-stage-thread
      // guard on the next kickoff. Adopted threads (role `linked`) are untouched.
      for (const link of card.threadLinks) {
        if (!isLiveBoardCardThreadLink(link)) continue;
        if (link.role !== card.stage && link.threadId !== existing?.threadId) continue;
        yield* dispatch({
          type: "board.card.retire-thread",
          commandId: yield* commandId("retire-superseded"),
          cardId: card.id,
          threadId: link.threadId,
          createdAt: yield* nowIso,
        });
      }
      if (emptyOnDemand) return;
    } else {
      // Never trample a thread already running this stage — except the
      // planning thread the card kept when it left unfinished, which
      // the step resumes on below rather than spawning a fresh interview.
      kept = keptPlanningThreadId(board, card);
      let stageLinks = card.threadLinks;
      if (kept !== null && (yield* threadGone(kept))) {
        // Deleted while the card was away: nothing to resume, and its link
        // would trip the guard below for good. Drop it and run the stage as
        // a card that never kept a thread would.
        yield* dispatch({
          type: "board.card.unlink-thread",
          commandId: yield* commandId("unlink-kept-gone"),
          cardId: card.id,
          threadId: kept,
          createdAt: yield* nowIso,
        });
        const gone = kept;
        stageLinks = stageLinks.filter((link) => link.threadId !== gone);
        kept = null;
      }
      if (kept === null && hasLiveStageThread({ ...card, threadLinks: stageLinks }, card.stage))
        return;
      if (existing !== null && !isBoardTerminalStepStatus(existing.status)) return;
    }
    // Re-entry (a recorded completion for this stage's step) runs nothing and opens a clean
    // human-in-the-loop conversation. The merge role is stricter: it runs unattended only when
    // armed by the board (a Merge click that hit a conflict or failed checks), on any visit; an
    // unarmed merge stage is always a conversation, even on the card's first visit.
    const armedFix = mergeRole ? (mergeAwaitingConflictFix.get(String(card.id)) ?? null) : null;
    const armedConflictFix = armedFix !== null;
    // An armed card's merge stage is never a conversation: the merge gates own it, on any arrival
    // and on the boot pass, before the merge stage's forced-off `autoExecute` could return past
    // them (T3O-116). Gated on `!armedConflictFix` so the fix step this call starts does not
    // re-enter here and merge in a loop.
    if (mergeRole && !armedConflictFix) {
      const fired = yield* fireDueGates([card.id]);
      if (fired.length > 0 || (yield* cardAutoMergeArmed(card))) return;
    }
    // Auto-kickoff fires only for an auto-executing stage; on-demand runs any stage that
    // has work. An auto-plan run is always a fresh, unattended planning run, even when Planning
    // does not auto-execute, so the card's earlier planning step is set aside.
    const autoPlanRun =
      effectiveBoardStageRole(stage) === "plan" && isBoardCardAutoPlanPending(card);
    if (!onDemand && !exec.autoExecute && !autoPlanRun) return;
    const completions = boardCardStepCompletions(board, card.id).filter(
      (completion) => !autoPlanRun || completion.stepId !== card.stage,
    );
    const firstEntry =
      armedConflictFix ||
      (!mergeRole && !completions.some((completion) => completion.stepId === card.stage));
    // The boot pass only ever STARTS fresh work (or resumes an executor-driven
    // continuation below); a re-entry is skipped — its clean human thread must
    // not re-open on every server restart.
    if (bootPass && !firstEntry) return;
    const model = resolveBoardStageModelSelection(
      exec.model,
      yield* fallbackModelSelectionFor(card.projectId),
    );
    const cardOverride = cardStageModelOverride(board, card);
    // The stage executor decides what runs next. At entry a simple stage yields its single
    // seeded step; `complete`/`escalate` are not reached here.
    const plan = stageExecutorFor(stage.role, exec).planNext({
      card,
      config: {
        stepId: card.stage,
        stageLabel: stage.label,
        prompt:
          armedFix === "checks"
            ? DEFAULT_BOARD_CHECKS_FIX_PROMPT
            : armedFix === null
              ? exec.prompt
              : // T3o: a base fix keeps up with a moving base (T3O-128).
                mergeBaseFixPrompt(
                  armedFix === "update" ? DEFAULT_BOARD_BRANCH_UPDATE_PROMPT : exec.prompt,
                  boardCardMergeStayCounts(card).baseFollowUps > 0,
                ),
        model,
        timeoutMs: exec.timeoutMs,
        maxAttempts: exec.maxAttempts,
        runtimeMode: exec.runtimeMode,
        cardOverride,
        execution: exec,
      },
      completions,
      // Stage entry: nothing of this card's is in flight yet, and nothing of
      // this card's has just settled.
      runState: {
        round: 1,
        completedStepIds: [],
        liveStepId: null,
        settledStepId: null,
        ...(yield* resolveBaseDrift(card)),
      },
    });
    // CI: entering the stage, or restarting it, runs the steps.
    if (plan.kind === "ci-pass" || plan.kind === "ci-stop") {
      // A pass already under way (the boot recovery got there first) is this
      // entry's pass; only a human's restart replaces it.
      if (!onDemand && ciPasses.current(card.id) !== null) return;
      yield* actOnCiPlan(card, plan, { fixThreadId: null, stageLabel: stage.label, exec });
      return;
    }
    if (plan.kind === "complete") {
      // A multi-step executor plans from ALL-TIME completions, so a finished review loop reports
      // `complete` forever. A re-entry or on-demand request still gets a clean human-in-the-loop
      // thread on the stage's own step id, but never from the boot pass: a restart is not a human.
      if (bootPass) return;
      const reentryModel =
        cardOverride === null ? model : boardModelSelectionOfOverride(cardOverride);
      yield* dispatch({
        type: "board.card.select-step",
        commandId: yield* commandId("select-step"),
        cardId: card.id,
        stepId: card.stage,
        // A re-entry conversation on the stage's own step: no step identity,
        // just the stage's name.
        stepLabel: null,
        stageLabel: stage.label,
        prompt: "",
        // The card's model override governs its re-entry conversation too; no executor plans a
        // re-entry, so the reactor applies it.
        providerInstanceId: reentryModel.instanceId,
        model: reentryModel.model,
        runtimeMode: cardOverride?.runtimeMode ?? exec.runtimeMode,
        ...(reentryModel.options === undefined ? {} : { modelOptions: reentryModel.options }),
        mode: exec.mode,
        humanInLoop: true,
        maxAttempts: exec.maxAttempts,
        timeoutMs: exec.timeoutMs,
        // A re-entry conversation starts no review round: carry the recorded
        // tip forward so a parked card's staleness stays
        // answerable.
        baseTipAtRoundStart: yield* baseTipForPlan(card, false),
        createdAt: yield* nowIso,
      });
      yield* schedule();
      return;
    }
    if (plan.kind !== "run") return;
    // Mode and human-in-the-loop are reactor policy layered onto
    // the executor's step: a re-entry forces a clean human-in-the-loop thread
    // with no prompt injected.
    const humanInLoop = firstEntry ? resolveHumanInLoop(board, settings, card, exec) : true;
    const prompt = firstEntry ? plan.prompt : "";
    yield* dispatch({
      type: "board.card.select-step",
      commandId: yield* commandId("select-step"),
      cardId: card.id,
      stepId: plan.stepId,
      // The step label is the armed fix's persisted identity ("this merge is held by conflicts").
      // `boardSelectedStepLabel` strips the reserved label from an unarmed plan, so no executor
      // can light the conflict pill by naming a step `Conflicts`. `recoverStep` re-dispatches it.
      stepLabel: boardSelectedStepLabel(armedFix, plan.stepLabel),
      stageLabel: stage.label,
      prompt,
      providerInstanceId: plan.model.instanceId,
      model: plan.model.model,
      runtimeMode: plan.runtimeMode,
      ...(plan.model.options === undefined ? {} : { modelOptions: plan.model.options }),
      mode: exec.mode,
      humanInLoop,
      maxAttempts: plan.maxAttempts,
      timeoutMs: plan.timeoutMs,
      // Measured fresh when this plan starts a review round, carried forward
      // otherwise.
      baseTipAtRoundStart: yield* baseTipForPlan(card, plan.recordBaseTip),
      // A re-entry injects no prompt, so it starts no settling round.
      ...(firstEntry ? yield* reviewRoundModeFields(card, plan) : {}),
      createdAt: yield* nowIso,
    });
    if (kept !== null) {
      yield* resumeKeptPlanningThread({ card, stepId: plan.stepId, threadId: kept });
      return;
    }
    // `schedule` provisions the selected step's worktree; provisioning here as well would
    // report a failing provision onto the card twice.
    yield* schedule();
  });

  // On a successful run, move the card to the next stage in order when the stage's
  // `autoAdvance` is on, whether or not a human was in the loop. Never past the last stage. Rides
  // the ordinary move command, so a refused crossing leaves the card put.
  const advanceStage = Effect.fn("board-supervisor-advanceStage")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
    /**
     * The role a DIRECTED advance ends toward. It ignores `autoAdvance` (a human asked for
     * this move) and moves with `override`, since the target is non-adjacent by construction.
     * Every other gate still applies, and a refused move leaves the card put.
     */
    readonly toRole?: BoardStageRole;
    /** The plan's `advanceRegardless`: move to the next stage even with `autoAdvance` off. */
    readonly regardless?: boolean;
  }) {
    const board = yield* readBoard;
    if (input.toRole !== undefined) {
      // A card bound for merge in a CI project goes through CI first.
      const target =
        input.toRole === "merge" && isBoardCiActive(board, input.card.projectId)
          ? boardStageById(board, BOARD_SEED_STAGE_IDS.ci)
          : boardStageWithRole(board, input.toRole);
      if (target === null) {
        // The target stage was deleted while the step ran. The branch is already pushed and the
        // pull request open, so say so on the card rather than return silently.
        yield* dispatch({
          type: "board.card.record-note",
          commandId: yield* commandId("advance-directed-missing"),
          cardId: input.card.id,
          kind: "card-merge-refused",
          detail: `Held the move: this board no longer has a stage with the "${input.toRole}" role.`,
          createdAt: yield* nowIso,
        });
        return;
      }
      // Already there — the move is a no-op, not a held one, so nothing to say.
      if (target.stageId === input.card.stage) return;
      const refusal = yield* dispatchRefusal({
        type: "board.card.pipeline-move",
        commandId: yield* commandId("advance-directed"),
        cardId: input.card.id,
        toStage: target.stageId,
        override: true,
        createdAt: yield* nowIso,
      });
      if (refusal === null) return;
      // A gate closed between the click and here, after the step pushed and opened the pull
      // request. `submitCardForMerge` pre-checks these gates; this is the race, and the decider's
      // own sentence is recorded so it is not silent.
      yield* dispatch({
        type: "board.card.record-note",
        commandId: yield* commandId("advance-directed-refused"),
        cardId: input.card.id,
        kind: "card-merge-refused",
        detail: `Held the move to ${target.label}. ${refusal}`,
        createdAt: yield* nowIso,
      });
      return;
    }
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      input.card.stage,
      boardProjectStageConfig(board, input.card.projectId),
    );
    if (!exec.autoAdvance && input.regardless !== true) return;
    const next = boardNextStageId(board, input.card.stage, input.card.projectId);
    if (next === null) return;
    // The board's own move: it may carry a card into CI.
    yield* dispatch({
      type: "board.card.pipeline-move",
      commandId: yield* commandId("advance"),
      cardId: input.card.id,
      toStage: next,
      createdAt: yield* nowIso,
    });
  });

  // The board runs a CI project's steps itself, in the card's worktree. A pass moves the card
  // on and runs no agent; a failure is the CI executor's to decide. Passes run on their own
  // fibers (`ciPasses`); their ends come back through the serial worker.

  const ciPasses: BoardCiPasses = yield* makeBoardCiPasses({
    runner: ciRunner,
    // T3o: a CI pass on a light card takes a grow claim first (T3O-86).
    admit: (request) =>
      Option.isNone(capacityAdmission)
        ? Effect.succeed(true)
        : readCard(request.cardId).pipe(
            Effect.flatMap((card) =>
              card === null
                ? Effect.succeed(true)
                : capacityAdmission.value.ensureHeavy(card, null, false).pipe(
                    // T3o (T3O-127): once heavy, one best-effort try at the CI reservation.
                    Effect.flatMap((hold) =>
                      hold === null
                        ? capacityAdmission.value.ensureCiReservation(card.id).pipe(Effect.as(true))
                        : Effect.succeed(false),
                    ),
                  ),
            ),
          ),
    // T3o (T3O-130): the decider refuses reports on a skipped row as a matter of course.
    dispatch: (command) => Effect.asVoid(dispatchOptional(command)),
    commandId: (tag) => commandId(tag).pipe(Effect.orDie),
    nowIso,
    onFinished: (finished): Effect.Effect<void> =>
      Effect.asVoid(worker.enqueue({ source: "ci", finished })),
    // T3o (T3O-130): a marked step that slipped into a live segment is restarted past.
    onStepStarted: (cardId, runId, token, index) =>
      readCard(cardId).pipe(
        Effect.flatMap((card) => {
          const ci = card?.ci;
          const step = ci?.runId === runId ? ci.steps[index] : undefined;
          return ci == null || step === undefined || !isBoardCiStepSkipped(ci, step)
            ? Effect.void
            : Effect.asVoid(
                worker.enqueue({ source: "ci-skip", cardId, runId, index, token, reached: true }),
              );
        }),
        Effect.ignoreCause,
      ),
  });

  /** Move a card out of CI to the next stage of its pipeline: the board's own
      move, which CI's human rules do not hold back. */
  const advanceFromCi = Effect.fn("board-supervisor-advanceFromCi")(function* (card: BoardCard) {
    const board = yield* readBoard;
    // T3o: the move would clear a suspension by automation, so a suspended card waits in CI and
    // the lift moves it (T3O-159).
    const live = board.cards.find((candidate) => candidate.id === card.id);
    if (live !== undefined && isBoardCardSuspended(live)) return;
    const next = boardNextStageId(board, BOARD_SEED_STAGE_IDS.ci, card.projectId);
    if (next === null) return;
    yield* dispatch({
      type: "board.card.pipeline-move",
      commandId: yield* commandId("ci-advance"),
      cardId: card.id,
      toStage: next,
      createdAt: yield* nowIso,
    });
  });

  /** T3o: a pass that passed, or CI switched off, while the card was suspended (T3O-159). */
  /** T3o: a CI card whose pass a restart skipped while it was suspended runs it now (T3O-157). */
  const recoverCiPassAfterLift = Effect.fn("board-supervisor-recoverCiPassAfterLift")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined || card.ci?.phase === "passed") return;
    yield* recoverCiPass(board, card);
  });

  const advanceCiPassedWhileSuspended = Effect.fn("board-supervisor-advanceCiPassedWhileSuspended")(
    function* (cardId: BoardCardId) {
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === cardId);
      if (card === undefined || card.archivedAt !== null || isBoardCardSuspended(card)) return;
      if (card.stage !== BOARD_SEED_STAGE_IDS.ci || ciPasses.current(card.id) !== null) return;
      if (card.ci?.phase === "passed" || !isBoardCiSwitchedOn(board, card.projectId)) {
        yield* advanceFromCi(card);
      }
    },
  );

  /**
   * CI was switched off for the card's project while it sat in CI:
   * stop its pass and move it on with auto-merge disarmed, so nothing merges
   * that never passed CI. The confirmation in Settings said so.
   */
  const leaveCiSwitchedOff = Effect.fn("board-supervisor-leaveCiSwitchedOff")(function* (
    card: BoardCard,
  ) {
    yield* ciPasses.cancel(card.id);
    yield* dispatchOptional({
      type: "board.card.set-automation",
      commandId: yield* commandId("ci-off-disarm"),
      cardId: card.id,
      autoMerge: false,
      createdAt: yield* nowIso,
    });
    yield* dispatch({
      type: "board.card.record-note",
      commandId: yield* commandId("ci-off"),
      cardId: card.id,
      kind: "card-ci-held",
      detail: "CI was switched off for this project, so the card moved on with auto-merge off.",
      createdAt: yield* nowIso,
    });
    yield* advanceFromCi(card);
  });

  /** A project's config changed: with CI now off, its cards in CI
      move on. Cards in CI with no steps left wait (`startCiPass` holds them). */
  const handleProjectConfigSet = Effect.fn("board-supervisor-handleProjectConfigSet")(function* (
    projectId: ProjectId,
  ) {
    const board = yield* readBoard;
    if (isBoardCiSwitchedOn(board, projectId)) return;
    for (const card of board.cards) {
      if (card.archivedAt !== null || card.projectId !== projectId) continue;
      if (card.stage !== BOARD_SEED_STAGE_IDS.ci) continue;
      yield* leaveCiSwitchedOff(card);
    }
  });

  /** A held pass's reason ends by saying what to do, once. */
  const withCiRetryHint = (detail: string) =>
    // T3o (T3O-130): a retry would only skip every step again.
    detail.includes("Retry CI") || detail === BOARD_CI_ALL_SKIPPED_REASON
      ? detail
      : `${detail} Retry CI, or Skip CI.`;

  /**
   * T3o: CI that needs its worktree re-created and was denied room (T3O-86). Each placement
   * pass retries it ahead of build candidates, as queued CI already goes first; nothing
   * waits on a human. The note is written once per wait, not on every pass.
   */
  const ciWaitingForRoom = new Map<
    BoardCardId,
    {
      readonly retry: Effect.Effect<void>;
      readonly workerId: BoardWorkerId;
      readonly hold: CapacityHold;
      /** The pass a later segment waits on; null for a pass not yet started. */
      readonly runId: string | null;
    }
  >();
  const waitForRoomInCi = Effect.fn("board-supervisor-waitForRoomInCi")(function* (
    card: BoardCard,
    hold: CapacityHold,
    retry: Effect.Effect<void, ThreadReadError>,
    runId: string | null = null,
  ) {
    const waiting = ciWaitingForRoom.has(card.id);
    ciWaitingForRoom.set(card.id, {
      retry: retry.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: CI waiting for room failed to retry", {
            cardId: card.id,
            cause: Cause.pretty(cause),
          }),
        ),
      ),
      workerId: hold.detail?.workerId ?? boardCardEffectiveWorkerId(card),
      hold,
      runId,
    });
    if (!waiting) {
      yield* holdInCi(
        card,
        "CI is waiting for room on the card's worker to re-create its worktree; it starts when there is room.",
      );
    }
  });

  /** T3o: where a card's CI runs: the worker its worktree is on (T3O-87); null when unreachable. */
  const ciRunnerFor = Effect.fn("board-supervisor-ciRunnerFor")(function* (cardId: BoardCardId) {
    const placed = yield* readCard(cardId);
    const workerId =
      (placed === null ? null : boardCardPlacementTarget(placed)) ?? BOARD_LOCAL_WORKER_ID;
    if (workerId === BOARD_LOCAL_WORKER_ID) return { workerId, runner: undefined };
    if (Option.isNone(workerConnections)) return null;
    return { workerId, runner: remoteCiRunner(workerConnections.value, workerId) };
  });

  /** Hold a card in CI with a reason on its rail: a human can Skip CI. */
  const holdInCi = Effect.fn("board-supervisor-holdInCi")(function* (
    card: BoardCard,
    detail: string,
  ) {
    yield* dispatch({
      type: "board.card.record-note",
      commandId: yield* commandId("ci-held"),
      cardId: card.id,
      kind: "card-ci-held",
      detail,
      createdAt: yield* nowIso,
    });
  });

  /** Start a pass at the first step (entry, a fix, or a restart). Returns the bare cause when
      it held the card instead, with no hint at the human's buttons (T3O-155). */
  const startCiPass: (
    cardId: BoardCardId,
    options: CiPassStartOptions,
  ) => Effect.Effect<string | undefined, ThreadReadError> = Effect.fn(
    "board-supervisor-startCiPass",
  )(function* (cardId: BoardCardId, options: CiPassStartOptions) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined || card.archivedAt !== null) return;
    if (card.stage !== BOARD_SEED_STAGE_IDS.ci) return;
    // One pass at a time: a restart replaces the one in flight, which the new
    // pass's record settles as interrupted.
    yield* ciPasses.cancel(card.id);
    const projectConfig = boardProjectStageConfig(board, card.projectId);
    if (!isBoardCiSwitchedOn(board, card.projectId) || projectConfig === null) {
      // CI was switched off for this project while the card sat in it: there
      // is nothing to run, so it moves on like a card in a switched-off stage.
      yield* leaveCiSwitchedOff(card);
      return;
    }
    // A Retry or recovery can land here with a live pass: hold that pass with
    // the real reason, or the sweep later holds it as one that stopped silently.
    const holdBeforeStart = (held: BoardCard, why: string, action?: string) =>
      (held.ci !== null && isCiPassLive(held, held.ci.runId)
        ? holdCiPass(held, held.ci.runId, why).pipe(Effect.asVoid)
        : holdInCi(held, action === undefined ? why : `${why} ${action}`)
      ).pipe(Effect.as(why));
    const steps = projectConfig.ci.steps;
    if (steps.length === 0) {
      // Emptying the step list doesn't turn CI off; the card waits.
      return yield* holdBeforeStart(
        card,
        "This project's CI has no steps.",
        "Add one, or skip CI.",
      );
    }
    // T3o: CI creates its worktree through the placement gate, then runs where it landed (T3O-87).
    const worktree = yield* ensureWorktree(card, CI_CLAIM);
    if (worktree.kind === "held") {
      yield* waitForRoomInCi(card, worktree.hold, startCiPass(cardId, options).pipe(Effect.asVoid));
      return;
    }
    ciWaitingForRoom.delete(card.id);
    if (worktree.kind !== "ready") {
      return yield* holdBeforeStart(
        card,
        "CI is waiting for the card's worktree, which is not ready.",
      );
    }
    if ((yield* ciRunnerFor(cardId)) === null) {
      return yield* holdBeforeStart(
        card,
        "CI can't reach the card's worker.",
        "Restart the stage, or Skip CI.",
      );
    }
    const passes = yield* boardQueries
      .boardCardCiPasses(card.id)
      .pipe(Effect.catchCause(() => Effect.succeed([])));
    const latestEntry = passes.reduce((highest, pass) => Math.max(highest, pass.entry), 0);
    // A human's fresh retry is a new entry, so the passes group by it.
    const entry =
      options.fresh === true
        ? Math.max(latestEntry, card.ci?.entry ?? 0) + 1
        : (card.ci?.entry ?? latestEntry + 1);
    const ordinal = passes.filter((pass) => pass.entry === entry).length + 1;
    // T3o (T3O-126): the entry's flaky rulings were made on the pass this one replaces; a fix
    // commit since then may have broken those very tests, so they no longer hold.
    const prior = options.fresh === true || card.ci?.entry !== entry ? null : card.ci;
    const ruled = (prior?.flakyTitles?.length ?? 0) + (options.flakyTitles?.length ?? 0) > 0;
    const priorStartedAt =
      prior === null
        ? null
        : (passes.find((pass) => pass.runId === prior.runId)?.startedAt ?? null);
    const rulingsHold =
      ruled && priorStartedAt !== null && (yield* ciCodeUnchangedSince(card, priorStartedAt));
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      BOARD_SEED_STAGE_IDS.ci,
      boardProjectStageConfig(board, card.projectId),
    );
    const runId = `ci-${yield* crypto.uuidV4()}`;
    const landed = yield* dispatchLanded({
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-start"),
      cardId: card.id,
      action: {
        kind: "start-pass",
        runId,
        entry,
        ordinal,
        steps,
        configVersion: projectConfig.version,
        maxFixAttempts: isBoardCiStageExecution(exec)
          ? exec.maxFixAttempts
          : DEFAULT_BOARD_CI_MAX_FIX_ATTEMPTS,
        logDir: boardCiLogDir(worktree.path, runId),
        // Until a slot admits it; its first step report says running.
        queued: true,
        fixThreadId: options.fixThreadId,
        ...(options.fresh === true ? { fresh: true } : {}),
        ...(!ruled
          ? {}
          : rulingsHold
            ? { flakyTitles: options.flakyTitles ?? [] }
            : { flakyRulingsStale: true }),
        // Frozen on the pass, so a flip applies from the next one.
        ...(boardCiStopsOnFailure(projectConfig.ci) ? {} : { continueOnFailure: true }),
      },
      createdAt: yield* nowIso,
    });
    if (!landed) return;
    rememberCiSnapshot(card.id, runId, steps, ordinal);
    yield* runCiSegment(card.id, runId, steps, 0);
  });

  /**
   * Run a pass from step `from`: the script groups up to the next
   * agent or forge step on the runner (holding a slot), or that step, or —
   * past the last step — the pass's end. A pass is segments between its agent
   * and forge steps, and the runner never holds a slot while one runs.
   */
  const runCiSegment: (
    cardId: BoardCardId,
    runId: string,
    steps: ReadonlyArray<BoardCiStep>,
    from: number,
  ) => Effect.Effect<void> = Effect.fn("board-supervisor-runCiSegment")(
    function* (
      cardId: BoardCardId,
      runId: string,
      steps: ReadonlyArray<BoardCiStep>,
      from: number,
    ) {
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === cardId);
      if (card === undefined || !isCiPassLive(card, runId)) return;
      // T3o (T3O-130): a step a human marked is recorded skipped and never started.
      const marked = (index: number) => {
        const id = steps[index]?.id;
        return id !== undefined && (card.ci.skippedSteps ?? []).includes(id);
      };
      if (from < steps.length && marked(from)) {
        yield* recordCiStepSkipped(card, runId, from);
        yield* runCiSegment(cardId, runId, steps, from + 1);
        return;
      }
      const segment = boardCiNextSegment(steps, from);
      if (segment.kind === "done") {
        // Fail closed. A pass whose record can't be read is held, and
        // one with any failed step fails, whatever the setting.
        const read = yield* ciPassFailures(card.id, runId);
        if (read === null) {
          yield* holdCiPass(
            card,
            runId,
            "CI lost track of this pass's steps. Retry CI, or Skip CI.",
          );
          return;
        }
        if (
          read.failures.length > 0 ||
          card.ci.steps.some((step) => isBoardCiStepFailure(step.status))
        ) {
          yield* failCiPass(card, runId);
          return;
        }
        // T3o (T3O-130): a pass where nothing ran vouches for nothing, so it never moves on.
        if (
          read.steps.some((step) => step.status === "skipped") &&
          !read.steps.some((step) => step.status === "passed")
        ) {
          yield* holdCiPass(card, runId, BOARD_CI_ALL_SKIPPED_REASON);
          return;
        }
        const recorded = yield* dispatchLanded({
          type: "board.card.record-ci",
          commandId: yield* commandId("ci-finish"),
          cardId: card.id,
          action: { kind: "finish-pass", runId, result: "passed" },
          createdAt: yield* nowIso,
        });
        if (!recorded) ciLostResults.set(runId, { exitCode: 0 });
        else if (yield* ciPassRecordedAs(card.id, runId, "passed")) {
          yield* advanceFromCi(card);
          yield* fileCiFlakes(card, runId, boardCiPassFlakes(read.steps));
          yield* noteCiDeferred(card, runId);
        }
        return;
      }
      if (segment.kind !== "scripts") {
        if (segment.kind === "agent") yield* startCiAgentStep(card, runId, steps, segment.index);
        else yield* startCiForgeStep(card, runId, steps, segment.index);
        return;
      }
      const worktree = yield* ensureWorktree(card, CI_CLAIM);
      if (worktree.kind === "held") {
        yield* waitForRoomInCi(
          card,
          worktree.hold,
          runCiSegment(cardId, runId, steps, from),
          runId,
        );
        return;
      }
      ciWaitingForRoom.delete(card.id);
      if (worktree.kind !== "ready") {
        yield* holdCiPass(
          card,
          runId,
          "CI is waiting for the card's worktree, which is not ready. Retry CI once it is.",
        );
        return;
      }
      const ciRunner = yield* ciRunnerFor(cardId);
      if (ciRunner === null) {
        yield* holdCiPass(card, runId, "CI can't reach the card's worker. Retry CI, or Skip CI.");
        return;
      }
      const { workerId, runner } = ciRunner;
      // The board's own disk (its database) needs room to record the
      // pass; a worker's worktree disk is the runner's to check.
      if (Option.isSome(serverConfig)) {
        const lowDisk = yield* boardCiLowDiskReason(serverConfig.value.stateDir);
        if (lowDisk !== null) {
          yield* holdCiPass(card, runId, lowDisk, { machine: true });
          return;
        }
      }
      // Retry and Stop run on their own fibers: the pass may have been
      // replaced or held while the worktree was readied.
      const fresh = yield* readCard(cardId);
      if (fresh === null || !isCiPassLive(fresh, runId)) return;
      const notFlakyTitle = boardCiFlakeCardTarget(card);
      // T3o (T3O-127): a flake card's own test may be inconclusive under load only when a
      // human merges the card.
      const inconclusiveTargetAllowed =
        notFlakyTitle !== null && !(yield* cardAutoMergeArmed(fresh));
      // A segment ends before a marked step: the runner's slice is contiguous on the worker
      // wire (`indexOffset`), so a mark splits a parallel group in two.
      let end = segment.end;
      for (let index = segment.start + 1; index < segment.end; index++) {
        if (marked(index)) {
          end = index;
          break;
        }
      }
      yield* ciPasses.start({
        cardId: card.id,
        runId,
        worktreePath: worktree.path,
        workerId,
        steps: boardCiScriptDefinitions(steps.slice(segment.start, end)),
        indexOffset: segment.start,
        // T3o (T3O-126): a test already ruled flaky this entry passes with no agent turn.
        ...(fresh.ci.flakyTitles === undefined ? {} : { knownFlaky: fresh.ci.flakyTitles }),
        ...(notFlakyTitle === null ? {} : { notFlakyTitle }),
        loadThreshold: resolveBoardCiLoadThreshold(
          boardProjectStageConfig(board, card.projectId)?.resources ?? null,
        ),
        // T3o (T3O-129): a flake card's own target is never on its own skip list.
        loadSensitive: boardLiveLoadSensitive(
          boardProjectStageConfig(board, card.projectId)?.loadSensitive,
          yield* nowIso,
        )
          .filter((entry) => entry.key !== notFlakyTitle)
          .map((entry) => ({ file: entry.file, title: entry.title })),
        ...(inconclusiveTargetAllowed ? { inconclusiveTargetAllowed: true } : {}),
        ...(card.ci.continueOnFailure === true ? { stopOnFailure: false } : {}),
        ...(runner === undefined ? {} : { runner }),
      });
      // A hold that landed since the re-read cancelled nothing of this
      // segment, so it is this segment's to drop.
      const after = yield* readCard(cardId);
      if (after === null || !isCiPassLive(after, runId)) {
        if ((yield* cancelCiRun(cardId, runId)) !== null) yield* schedule();
      }
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: CI segment failed", { cause: Cause.pretty(cause) }),
    ),
  );

  /** Each live pass's frozen steps and ordinal, by run id: kept in memory
      as the pass starts, and read back off its row after a restart. A card
      has one live pass, so a card's new pass drops its old entry. */
  const ciSnapshots = new Map<
    string,
    {
      readonly cardId: BoardCardId;
      readonly steps: ReadonlyArray<BoardCiStep>;
      readonly ordinal: number;
    }
  >();
  const rememberCiSnapshot = (
    cardId: BoardCardId,
    runId: string,
    steps: ReadonlyArray<BoardCiStep>,
    ordinal: number,
  ) => {
    for (const [known, entry] of ciSnapshots) {
      if (entry.cardId === cardId && known !== runId) ciSnapshots.delete(known);
    }
    ciSnapshots.set(runId, { cardId, steps, ordinal });
  };

  /** The steps a pass froze at its start, and its pass rows as templates. */
  const ciPassSnapshot = Effect.fn("board-supervisor-ciPassSnapshot")(function* (
    cardId: BoardCardId,
    runId: string,
  ) {
    const known = ciSnapshots.get(runId);
    if (known !== undefined) {
      return {
        steps: known.steps,
        ordinal: known.ordinal,
        rows: boardCiPassStepsFromSnapshot(known.steps),
      };
    }
    const passes = yield* boardQueries
      .boardCardCiPasses(cardId)
      .pipe(Effect.catchCause(() => Effect.succeed([])));
    const pass = passes.find((candidate) => candidate.runId === runId);
    if (pass?.snapshot == null) return { steps: null, ordinal: 1, rows: [] };
    rememberCiSnapshot(cardId, runId, pass.snapshot, pass.ordinal);
    return { steps: pass.snapshot, ordinal: pass.ordinal, rows: pass.steps };
  });

  /** A pass row as it stands now: the template, with the card's live state. */
  const ciStepRow = (card: BoardCard, rows: ReadonlyArray<BoardCiPassStep>, index: number) => {
    const row = rows[index];
    if (row === undefined) return undefined;
    const live = card.ci?.steps[index];
    return live === undefined ? row : { ...row, startedAt: live.startedAt };
  };

  /** Record one step's row on a pass. */
  const recordCiStep = Effect.fn("board-supervisor-recordCiStep")(function* (
    cardId: BoardCardId,
    runId: string,
    index: number,
    step: BoardCiPassStep,
  ) {
    // A refusal is a skip race (the row was skipped), so only a fault is warned about.
    const outcome = yield* dispatchOutcome({
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-step"),
      cardId,
      action: { kind: "step", runId, index, step },
      createdAt: yield* nowIso,
    });
    if (outcome.kind === "refused") {
      yield* Effect.logDebug("board supervisor: CI step record refused", {
        detail: outcome.detail,
      });
    }
    return outcome.kind === "landed";
  });

  /** T3o (T3O-130): whether a step's landed terminal record was stored skipped: a mark that
      landed as an agent or forge step started ends its result skipped, and the pass goes on. */
  const ciStepEndedSkipped = Effect.fn("board-supervisor-ciStepEndedSkipped")(function* (
    cardId: BoardCardId,
    runId: string,
    index: number,
  ) {
    const fresh = yield* readCard(cardId);
    return fresh?.ci?.runId === runId && fresh.ci.steps[index]?.status === "skipped";
  });

  /** T3o (T3O-130): record a marked step skipped as the pass reaches it. Quiet: a row
      already skipped is the decider's no-op, and the pass goes on either way. */
  const recordCiStepSkipped = Effect.fn("board-supervisor-recordCiStepSkipped")(function* (
    card: BoardCard,
    runId: string,
    index: number,
  ) {
    const { rows } = yield* ciPassSnapshot(card.id, runId);
    const row = ciStepRow(card, rows, index);
    if (row === undefined) return;
    yield* dispatchOptional({
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-step"),
      cardId: card.id,
      action: {
        kind: "step",
        runId,
        index,
        step: { ...row, status: "skipped", finishedAt: yield* nowIso, note: "Skipped" },
      },
      createdAt: yield* nowIso,
    });
  });

  /**
   * A CI agent step: a card step through the ordinary executor
   * machinery — slots, the watchdog, recovery and `board_complete_step` —
   * run alone. Its prompt is the project's, inside the board's prefix and
   * suffix.
   */
  const startCiAgentStep = Effect.fn("board-supervisor-startCiAgentStep")(function* (
    card: BoardCard,
    runId: string,
    steps: ReadonlyArray<BoardCiStep>,
    index: number,
  ) {
    const step = steps[index];
    if (step === undefined || step.kind !== "agent" || card.ci === null) return;
    const board = yield* readBoard;
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      BOARD_SEED_STAGE_IDS.ci,
      boardProjectStageConfig(board, card.projectId),
    );
    const startedAt = yield* nowIso;
    const { rows, ordinal } = yield* ciPassSnapshot(card.id, runId);
    const row = ciStepRow(card, rows, index);
    if (row === undefined) return;
    yield* recordCiStep(card.id, runId, index, { ...row, status: "running", startedAt });
    const model =
      step.model ??
      resolveBoardStageModelSelection(exec.model, yield* fallbackModelSelectionFor(card.projectId));
    const brief = yield* boardQueries
      .boardCardBrief(card.id)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    yield* dispatch({
      type: "board.card.select-step",
      commandId: yield* commandId("select-step"),
      cardId: card.id,
      stepId: boardCiAgentStepId(runId, index),
      stepLabel: `CI · ${step.name}`,
      stageLabel: "Continuous integration",
      prompt: composeBoardCiAgentStepPrompt({
        cardKey: card.key,
        cardTitle: card.title,
        briefExcerpt: brief === null ? null : brief.slice(0, 1_500),
        branch: card.worktree?.branch ?? null,
        baseBranch: card.worktree?.baseRefName ?? null,
        pullRequestUrl: card.pullRequest?.url ?? null,
        stepName: step.name,
        pass: ordinal,
        fixAttempt: card.ci.fixAttempts,
        maxFixAttempts: card.ci.maxFixAttempts,
        earlier: card.ci.steps
          .slice(0, index)
          .map((entry) => ({ name: entry.name, status: entry.status })),
        remaining: steps.slice(index + 1).map((entry) => entry.name),
        prompt: step.prompt,
      }),
      providerInstanceId: model.instanceId,
      model: model.model,
      runtimeMode: exec.runtimeMode,
      ...(model.options === undefined ? {} : { modelOptions: model.options }),
      mode: "build",
      humanInLoop: false,
      maxAttempts: exec.maxAttempts,
      timeoutMs: step.timeoutMinutes * 60_000,
      priorRecoveries: 0,
      baseTipAtRoundStart: yield* baseTipForPlan(card, false),
      createdAt: yield* nowIso,
    });
    yield* provisionPlacedBuildStep(card.id);
    yield* schedule();
  });

  /**
   * Forge-check steps in flight, by card: the pass and step, when
   * it started, whether the board readied the pull request, and the last
   * reading recorded (so only changes are). In memory: a restart re-runs the
   * pass from the top.
   */
  const forgeSteps = new Map<
    string,
    {
      readonly runId: string;
      readonly index: number;
      readonly startedMs: number;
      readied: boolean;
      errors: number;
      lastKey: string;
      /** A forge read is out: one at a time per card, so a slow forge cannot stack polls. */
      probing?: boolean;
      /** T3o: the step's one look for a pull request the card lacks was spent (T3O-148). */
      lookedUp?: boolean;
    }
  >();

  /** Forge reads out on their own fibers, so `drainCi` can wait for their answers. */
  const forgeProbesInFlight = new Set<Deferred.Deferred<void>>();
  const awaitForgeProbes: Effect.Effect<void> = Effect.suspend(() =>
    Effect.forEach([...forgeProbesInFlight], Deferred.await, { discard: true }),
  );

  const startCiForgeStep: (
    card: BoardCard,
    runId: string,
    steps: ReadonlyArray<BoardCiStep>,
    index: number,
  ) => Effect.Effect<void> = Effect.fn("board-supervisor-startCiForgeStep")(
    function* (card: BoardCard, runId: string, steps: ReadonlyArray<BoardCiStep>, index: number) {
      const step = steps[index];
      if (step === undefined || step.kind !== "forge-checks") return;
      const { rows } = yield* ciPassSnapshot(card.id, runId);
      const row = ciStepRow(card, rows, index);
      if (row === undefined) return;
      yield* recordCiStep(card.id, runId, index, {
        ...row,
        status: "running",
        startedAt: yield* nowIso,
        note: "Waiting for the pull request's checks",
      });
      forgeSteps.set(String(card.id), {
        runId,
        index,
        startedMs: yield* clockNowMs,
        readied: false,
        errors: 0,
        lastKey: "",
      });
      yield* pollCiForgeStep(card.id);
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: CI forge step start failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /**
   * A pass's failures, read off its row: every failed or timed-out
   * step in order, and the fix issues they make. Null when the row can't be
   * read.
   */
  const ciPassFailures = Effect.fn("board-supervisor-ciPassFailures")(function* (
    cardId: BoardCardId,
    runId: string,
  ) {
    const passes = yield* boardQueries
      .boardCardCiPasses(cardId)
      .pipe(Effect.catchCause(() => Effect.succeed([])));
    const pass = passes.find((candidate) => candidate.runId === runId);
    if (pass === undefined) return null;
    const failures: BoardCiFailure[] = [];
    for (const [index, step] of pass.steps.entries()) {
      if (!isBoardCiStepFailure(step.status)) continue;
      const status = step.status === "timed-out" ? "timed-out" : "failed";
      const result = step.result ?? null;
      if (step.kind === "agent" || step.kind === "forge-checks") {
        failures.push({
          runId,
          stepName: step.name,
          command: step.kind === "agent" ? "agent step" : "forge checks",
          status,
          exitCode: null,
          tail: step.tail.length > 0 ? step.tail : (step.note ?? ""),
          logPath: null,
          result,
        });
        continue;
      }
      failures.push({
        runId,
        stepName: step.name,
        command: step.command,
        status,
        exitCode: step.exitCode,
        tail: step.tail,
        logPath: pass.logDir == null ? null : `${pass.logDir}/${index}.log`,
        result,
        headline: step.headline ?? null,
        ...(step.cpuPressure === undefined ? {} : { cpuPressure: step.cpuPressure }),
        ...(step.underLoad === true ? { underLoad: true } : {}),
      });
    }
    return {
      steps: pass.steps,
      failures,
      issues: boardCiFixIssues(pass.steps),
      startedAt: pass.startedAt,
    };
  });

  /**
   * Fail a pass and ask the CI executor what follows, with every
   * failure on the pass row. A row that can't be read, or lists none, falls
   * back to the card's failed steps, then to `fallback`: the executor always
   * gets at least one failure.
   */
  const failCiPass = Effect.fn("board-supervisor-failCiPass")(function* (
    card: BoardCard,
    runId: string,
    fallback?: BoardCiFailure,
    exitCode?: number | null,
  ) {
    const recorded = yield* dispatchLanded({
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-finish"),
      cardId: card.id,
      action: { kind: "finish-pass", runId, result: "failed" },
      createdAt: yield* nowIso,
    });
    if (!recorded) {
      // The sweep holds the pass; this is how it says what happened.
      if (exitCode !== undefined) ciLostResults.set(runId, { exitCode });
      return;
    }
    if (!(yield* ciPassRecordedAs(card.id, runId, "failed"))) return;
    const read = yield* ciPassFailures(card.id, runId);
    if (read !== null && read.failures.length > 0) {
      yield* continueCi({
        cardId: card.id,
        settledStepId: null,
        ciFailures: read.failures,
        ciIssues: read.issues,
        fixThreadId: null,
      });
      yield* fileCiFlakes(card, runId, boardCiPassFlakes(read.steps));
      return;
    }
    const shellSteps = card.ci?.steps ?? [];
    const fromShell: BoardCiFailure[] = shellSteps.flatMap((step) =>
      isBoardCiStepFailure(step.status)
        ? [
            {
              runId,
              stepName: step.name,
              command: "",
              status: step.status === "timed-out" ? ("timed-out" as const) : ("failed" as const),
              exitCode: null,
              tail: "",
              logPath: null,
            },
          ]
        : [],
    );
    // Issue ids name a step by its index (`s<index>`), so the fallback keeps
    // its step's real index; a failure naming no step gets an id naming none.
    const fallbackIssues = (failure: BoardCiFailure) => {
      const at = shellSteps.findIndex((step) => step.name === failure.stepName);
      if (at < 0) {
        return boardCiFixIssues([{ name: failure.stepName, status: failure.status }]).map(
          (issue) => ({ ...issue, id: issue.id.replace(/^s0/, "ci") }),
        );
      }
      return boardCiFixIssues(
        shellSteps.map((step, index) =>
          index !== at
            ? { name: step.name, status: "passed" as const }
            : {
                name: step.name,
                status: failure.status,
                ...(failure.result == null ? {} : { result: failure.result }),
              },
        ),
      );
    };
    const failures =
      fromShell.length > 0
        ? fromShell
        : [
            fallback ?? {
              runId,
              stepName: "CI",
              command: "",
              status: "failed" as const,
              exitCode: null,
              tail: "",
              logPath: null,
            },
          ];
    yield* continueCi({
      cardId: card.id,
      settledStepId: null,
      ciFailures: failures,
      ciIssues: fromShell.length > 0 ? boardCiFixIssues(shellSteps) : fallbackIssues(failures[0]!),
      fixThreadId: null,
    });
  });

  /** Stop the card in CI for a human, with why. A card with no CI
      entry can't record a stop, so it is held with the reason instead. */
  const stopCiForHuman = Effect.fn("board-supervisor-stopCiForHuman")(function* (
    card: BoardCard,
    reason: string,
    fixThreadId: ThreadId | null,
  ) {
    if (card.ci === null) {
      yield* holdInCi(card, reason);
      return;
    }
    yield* dispatchLanded({
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-stop"),
      cardId: card.id,
      action: {
        kind: "stop",
        runId: card.ci.runId,
        reason,
        finding: "",
        ...(fixThreadId === null ? {} : { fixThreadId }),
      },
      createdAt: yield* nowIso,
    });
  });

  /** Settle a live pass as interrupted and hold the card for a human, with
      why, so Retry CI can start it again. Returns whether the hold landed. */
  const holdCiPass = Effect.fn("board-supervisor-holdCiPass")(function* (
    card: BoardCard,
    runId: string,
    detail: string,
    options: CiHoldOptions = {},
  ) {
    if (forgeSteps.get(String(card.id))?.runId === runId) forgeSteps.delete(String(card.id));
    const reason = withCiRetryHint(detail);
    const held = yield* dispatchLanded({
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-pass-held"),
      cardId: card.id,
      action: {
        kind: "finish-pass",
        runId,
        result: "interrupted",
        reason,
        ...(options.machine === true ? { machine: true } : {}),
        ...(options.headline === undefined ? {} : { headline: options.headline }),
      },
      createdAt: yield* nowIso,
    });
    if (!held) {
      // The sweep holds the pass later; this keeps the hold's own words.
      ciLostResults.set(runId, { hold: { detail, options } });
      return false;
    }
    // A segment started after a Stop's cancel but before its hold landed
    // would otherwise run on the held pass with nothing to stop it.
    if ((yield* cancelCiRun(card.id, runId)) !== null) yield* schedule();
    ciLostResults.delete(runId);
    ciSuspectPasses.delete(String(card.id));
    // A pass replaced or settled meanwhile is left alone by the record, so
    // only a hold that took is noted on the rail.
    const after = (yield* readBoard).cards.find((candidate) => candidate.id === card.id);
    if (after?.ci?.runId !== runId || after.ci.phase !== "held") return false;
    yield* holdInCi(card, reason);
    yield* noteCiDeferred(card, runId);
    return true;
  });

  /** Cancel the card's pass fiber only if it is still `runId`'s. */
  const cancelCiRun = (cardId: BoardCardId, runId: string) =>
    Effect.suspend(() =>
      ciPasses.current(cardId) === runId ? ciPasses.cancel(cardId) : Effect.succeed(null),
    );

  /** Whether `runId` is the card's pass and still under way: in CI, live,
      and not yet passed, held or stopped. */
  const isCiPassLive = (
    card: BoardCard,
    runId: string,
  ): card is BoardCard & { readonly ci: BoardCardCi } =>
    card.archivedAt === null &&
    card.stage === BOARD_SEED_STAGE_IDS.ci &&
    card.ci?.runId === runId &&
    !isBoardCiPassSettledPhase(card.ci.phase);

  /** Whether the result just recorded for `runId` took: a Stop or hold that
      landed between the liveness read and the record leaves the card's pass
      settled, and nothing may move it on. */
  const ciPassRecordedAs = (cardId: BoardCardId, runId: string, result: "passed" | "failed") =>
    readCard(cardId).pipe(
      Effect.map((card) =>
        result === "passed"
          ? card !== null &&
            card.archivedAt === null &&
            card.stage === BOARD_SEED_STAGE_IDS.ci &&
            card.ci?.runId === runId &&
            card.ci.phase === "passed"
          : card !== null && isCiPassLive(card, runId),
      ),
    );

  /**
   * Results whose record didn't land, by run id: in memory only, to
   * word the hold the sweep makes. Nothing re-sends them — a resend that
   * keeps failing is its own wedge.
   */
  const ciLostResults = new Map<
    string,
    | { readonly exitCode: number | null }
    | {
        readonly hold: {
          readonly detail: string;
          readonly options: CiHoldOptions;
        };
      }
  >();

  /** Cards the last sweep found with a pass nothing is running, by card, with
      the run it saw. A second sighting of the same run holds it. */
  const ciSuspectPasses = new Map<string, string>();

  /**
   * A pass with nothing behind it: live in CI at `running` or
   * `queued`, with no pass fiber (running, finishing or queued), no CI agent
   * step of this run or fix step still going, and no forge step polling.
   * Terminal step states stay on the card, so only live ones count.
   */
  const isCiPassOrphaned = (board: BoardState, card: BoardCard): boolean => {
    const ci = card.ci;
    if (ci === null || card.archivedAt !== null || card.stage !== BOARD_SEED_STAGE_IDS.ci) {
      return false;
    }
    if (ci.phase !== "running" && ci.phase !== "queued") return false;
    if (ciPasses.current(card.id) !== null) return false;
    // A later segment waiting for room has the placement pass behind it (T3O-86).
    if (ciWaitingForRoom.get(card.id)?.runId === ci.runId) return false;
    if (forgeSteps.get(String(card.id))?.runId === ci.runId) return false;
    const state = boardCardStepState(board, card.id);
    if (state !== null && !isBoardTerminalStepStatus(state.status)) {
      if (parseBoardCiFixStepId(state.stepId) !== null) return false;
      if (parseBoardCiAgentStepId(state.stepId)?.runId === ci.runId) return false;
    }
    return true;
  };

  /** The hold for an orphaned pass: what's known of how it ended. */
  const ciOrphanHold = (runId: string): readonly [string, CiHoldOptions] => {
    const lost = ciLostResults.get(runId);
    if (lost === undefined) return ["The CI run stopped without reporting a result. Retry CI.", {}];
    if ("hold" in lost) return [lost.hold.detail, lost.hold.options];
    const code = lost.exitCode === null ? "" : ` (exit code ${lost.exitCode})`;
    return [`The CI script ended${code} but its result couldn't be saved. Retry CI.`, {}];
  };

  /** Hold every pass that has had nothing behind it on two sweeps in a row.
      One sighting isn't enough: a worktree being readied, an agent
      step settling before the next segment, or a queued result look the same
      for a moment. A hold that doesn't land is tried on the next sweep. */
  const sweepOrphanedCiPasses = Effect.gen(function* () {
    const board = yield* readBoard;
    const seen = new Set<string>();
    for (const card of board.cards) {
      if (!isCiPassOrphaned(board, card)) continue;
      const runId = card.ci!.runId;
      seen.add(String(card.id));
      if (ciSuspectPasses.get(String(card.id)) !== runId) {
        ciSuspectPasses.set(String(card.id), runId);
        continue;
      }
      yield* holdCiPass(card, runId, ...ciOrphanHold(runId));
    }
    for (const cardId of ciSuspectPasses.keys()) {
      if (!seen.has(cardId)) ciSuspectPasses.delete(cardId);
    }
    // A lost result whose pass was retried, skipped or moved on never gets
    // its hold, so it's dropped here.
    const unsettled = new Set(
      board.cards.flatMap((card) =>
        card.ci === null || isBoardCiPassSettledPhase(card.ci.phase) ? [] : [card.ci.runId],
      ),
    );
    for (const runId of ciLostResults.keys()) {
      if (!unsettled.has(runId)) ciLostResults.delete(runId);
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: CI orphan sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** Run one forge read for a step off the serial queue. `read` enqueues its own answer. */
  const forkForgeRead = Effect.fn("board-supervisor-forkForgeRead")(function* <E>(
    entry: { probing?: boolean },
    read: Effect.Effect<void, E>,
  ) {
    entry.probing = true;
    const done = yield* Deferred.make<void>();
    forgeProbesInFlight.add(done);
    yield* read.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (exit._tag === "Failure") entry.probing = false;
        }),
      ),
      Effect.ensuring(
        Effect.suspend(() => {
          forgeProbesInFlight.delete(done);
          return Deferred.succeed(done, undefined);
        }),
      ),
      Effect.ignoreCause,
      FiberSet.run(forgeProbeFibers, { startImmediately: false }),
    );
  });

  /** A forced pull request refresh, bounded. Answers why it failed, or null once the forge
      answered, whatever it said: the caller re-reads the card. */
  const lookUpCardPullRequest = (card: BoardCard): Effect.Effect<string | null> =>
    Effect.suspend(() => refreshCardPullRequestLink(card, { force: true })).pipe(
      Effect.map((outcome) => (outcome.outcome === "lookup-failed" ? outcome.detail : null)),
      Effect.timeoutOrElse({
        duration: FORGE_PROBE_TIMEOUT,
        orElse: () => Effect.succeed("The forge did not answer within 2 minutes."),
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: forced pull request lookup failed", {
          cardId: card.id,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as("The pull request lookup failed unexpectedly.")),
      ),
    );

  const forgeStepNoPullRequestReason = (stepName: string, failure: string | null) =>
    failure === null
      ? `${stepName} waits on the pull request's checks, but the card has no open pull request. Open one, then Retry CI, or Skip CI.`
      : `${stepName} waits on the pull request's checks, but the pull request could not be looked up${failure.trim() === "" ? ". " : `: ${asSentence(failure)} Fix that, then `}Retry CI, or Skip CI.`;

  /**
   * Start reading one card's forge checks. A draft pull request is marked ready first, since
   * draft-gated workflows never run. The read itself runs on its own fiber, off the serial
   * queue (T3O-108), and its answer comes back through the queue to `settleCiForgeProbe`.
   */
  const pollCiForgeStep: (cardId: BoardCardId) => Effect.Effect<void> = Effect.fn(
    "board-supervisor-pollCiForgeStep",
  )(
    function* (cardId: BoardCardId) {
      const entry = forgeSteps.get(String(cardId));
      if (entry === undefined || entry.probing === true) return;
      const card = yield* readCard(cardId);
      if (card === null || !isCiPassLive(card, entry.runId)) {
        forgeSteps.delete(String(cardId));
        return;
      }
      const { rows, steps } = yield* ciPassSnapshot(card.id, entry.runId);
      const step = steps?.[entry.index];
      const row = ciStepRow(card, rows, entry.index);
      if (
        steps === null ||
        step === undefined ||
        step.kind !== "forge-checks" ||
        row === undefined
      ) {
        forgeSteps.delete(String(cardId));
        return;
      }
      const runId = entry.runId;
      const index = entry.index;
      if (card.pullRequest === null || card.pullRequest.state !== "open") {
        if (entry.lookedUp !== true) {
          // Forced: a stale cached "none" must not become the genuine-none hold.
          entry.lookedUp = true;
          yield* forkForgeRead(
            entry,
            lookUpCardPullRequest(card).pipe(
              Effect.flatMap((failure) =>
                worker.enqueue({ source: "forge-lookup", cardId, runId, index, failure }),
              ),
            ),
          );
          return;
        }
        yield* holdCiPass(card, runId, forgeStepNoPullRequestReason(step.name, null));
        return;
      }
      if (!entry.readied) {
        entry.readied = true;
        yield* markCardPullRequestReady(card, { forMerge: true });
      }
      yield* forkForgeRead(
        entry,
        probeMergeState(card).pipe(
          // A forge that never answers counts as a failed read, so the step's own limits still apply.
          Effect.timeoutOrElse({
            duration: FORGE_PROBE_TIMEOUT,
            orElse: () =>
              Effect.succeed<ForgeProbe>({
                state: null,
                failure: "the forge did not answer within 2 minutes",
              }),
          }),
          Effect.flatMap((probe) =>
            worker.enqueue({ source: "forge-probe", cardId, runId, index, probe }),
          ),
        ),
      );
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: forge check poll failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** Act on a forge step's look for a pull request: poll it, or hold with why there is none. */
  const settleCiForgeLookup = Effect.fn("board-supervisor-settleCiForgeLookup")(
    function* (cardId: BoardCardId, runId: string, index: number, failure: string | null) {
      const entry = forgeSteps.get(String(cardId));
      if (entry === undefined || entry.runId !== runId || entry.index !== index) return;
      entry.probing = false;
      const card = yield* readCard(cardId);
      if (card === null || !isCiPassLive(card, runId)) {
        forgeSteps.delete(String(cardId));
        return;
      }
      // With a pull request the poll readies and probes it; with none it holds for a genuine none.
      if (card.pullRequest?.state === "open" || failure === null) {
        yield* pollCiForgeStep(cardId);
        return;
      }
      const { steps } = yield* ciPassSnapshot(card.id, runId);
      const step = steps?.[index];
      if (step === undefined) {
        forgeSteps.delete(String(cardId));
        return;
      }
      yield* holdCiPass(card, runId, forgeStepNoPullRequestReason(step.name, failure));
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: forge step lookup failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /**
   * Act on one forge read, back on the serial queue. No pull request, an unreadable forge, or
   * five failed reads in a row hold the card. A read for a pass that has moved on is dropped.
   */
  const settleCiForgeProbe = Effect.fn("board-supervisor-settleCiForgeProbe")(
    function* (cardId: BoardCardId, runId: string, index: number, probe: ForgeProbe) {
      const entry = forgeSteps.get(String(cardId));
      if (entry === undefined || entry.runId !== runId || entry.index !== index) return;
      entry.probing = false;
      const card = yield* readCard(cardId);
      if (card === null || !isCiPassLive(card, entry.runId)) {
        forgeSteps.delete(String(cardId));
        return;
      }
      const { rows, steps } = yield* ciPassSnapshot(card.id, entry.runId);
      const step = steps?.[entry.index];
      const row = ciStepRow(card, rows, entry.index);
      if (
        steps === null ||
        step === undefined ||
        step.kind !== "forge-checks" ||
        row === undefined
      ) {
        forgeSteps.delete(String(cardId));
        return;
      }
      if (probe.state === null) {
        entry.errors += 1;
        if (entry.errors >= 5) {
          yield* holdCiPass(
            card,
            entry.runId,
            `The pull request's checks couldn't be read${probe.failure === undefined ? "" : ` (${probe.failure})`}. Retry CI, or Skip CI.`,
          );
        }
        return;
      }
      entry.errors = 0;
      const state = probe.state;
      if (state.checksUnread) {
        yield* holdCiPass(
          card,
          entry.runId,
          "This forge doesn't report check results, so the board can't tell when they pass. Skip CI, or replace the forge-checks step.",
        );
        return;
      }
      const checks = boardFilteredMergeChecks(state.checks, step.only);
      const { failing, running } = checks;
      const reading: BoardCiForgeChecksReading = {
        total: checks.total,
        passed: checks.passed,
        pending: checks.pending,
        failed: checks.failed,
        failing,
        running,
        headSha: state.headSha,
      };
      const nowMs = yield* clockNowMs;
      const elapsedMs = nowMs - entry.startedMs;
      const settle = Effect.fn("board-supervisor-settleForgeStep")(
        function* (status: "passed" | "failed" | "timed-out", note: string) {
          forgeSteps.delete(String(cardId));
          const recorded = yield* recordCiStep(card.id, entry.runId, entry.index, {
            ...row,
            status,
            finishedAt: yield* nowIso,
            checks: reading,
            note,
            tail: status === "passed" ? "" : note,
          });
          // T3o (T3O-130): a refused record is a step a human skipped, whose skip carries the
          // pass on. A fault leaves the pass to the orphan sweep, which holds it.
          if (!recorded) return;
          if (
            status === "passed" ||
            card.ci?.continueOnFailure === true ||
            (yield* ciStepEndedSkipped(card.id, entry.runId, entry.index))
          ) {
            yield* runCiSegment(card.id, entry.runId, steps, entry.index + 1);
            return;
          }
          yield* failCiPass(card, entry.runId, {
            runId: entry.runId,
            stepName: row.name,
            command: "forge checks",
            status: status === "timed-out" ? "timed-out" : "failed",
            exitCode: null,
            tail: note,
            logPath: null,
          });
        },
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: forge step settle failed", {
            cause: Cause.pretty(cause),
          }),
        ),
      );
      if (checks.failed > 0) {
        yield* settle(
          "failed",
          `Failing checks: ${failing.join(", ")}${checks.failed > failing.length ? ` and ${checks.failed - failing.length} more` : ""}.`,
        );
        return;
      }
      if (checks.total === 0) {
        if (elapsedMs < step.appearTimeoutMinutes * 60_000) {
          yield* noteCiForgeStep(card, entry, row, reading, "Waiting for checks to appear");
          return;
        }
        yield* settle(
          step.whenNoChecks === "pass" ? "passed" : "failed",
          `No checks appeared within ${step.appearTimeoutMinutes} min${step.whenNoChecks === "pass" ? "; passed as set." : "."}`,
        );
        return;
      }
      if (checks.pending > 0) {
        if (elapsedMs >= step.timeoutMinutes * 60_000) {
          yield* settle(
            "timed-out",
            `Checks still running after ${step.timeoutMinutes} min: ${running.join(", ") || "pending checks"}.`,
          );
          return;
        }
        yield* noteCiForgeStep(
          card,
          entry,
          row,
          reading,
          `Waiting on checks ${checks.passed}/${checks.total}`,
        );
        return;
      }
      yield* settle("passed", `${checks.passed}/${checks.total} checks passed.`);
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: forge check poll failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** Record a forge step's waiting line, only when it changed. */
  const noteCiForgeStep = Effect.fn("board-supervisor-noteCiForgeStep")(function* (
    card: BoardCard,
    entry: { readonly runId: string; readonly index: number; lastKey: string },
    row: BoardCiPassStep,
    reading: BoardCiForgeChecksReading,
    note: string,
  ) {
    const key = `${note}|${reading.passed}|${reading.total}|${reading.running.join(",")}`;
    if (key === entry.lastKey) return;
    entry.lastKey = key;
    // T3o (T3O-130): `row` is the pending template; the step is running while it waits, so a
    // skip of it is a running skip, not a mark.
    yield* recordCiStep(card.id, entry.runId, entry.index, {
      ...row,
      status: "running",
      checks: reading,
      note,
    });
  });

  /** Poll every forge-check step in flight; on the board's sweep tick. */
  const sweepCiForgeSteps = Effect.gen(function* () {
    for (const cardId of forgeSteps.keys()) {
      yield* pollCiForgeStep(cardId as BoardCardId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: forge check poll failed", {
            cardId,
            cause: Cause.pretty(cause),
          }),
        ),
      );
    }
  });

  /** A CI agent step reported: its verdict on the pass row, then
      the next step — or, failed, the pass's failure. */
  const finishCiAgentStep: (
    card: BoardCard,
    plan: Extract<BoardStagePlan, { kind: "ci-agent-done" }>,
    threadId: ThreadId | null,
  ) => Effect.Effect<void> = Effect.fn("board-supervisor-finishCiAgentStep")(
    function* (
      card: BoardCard,
      plan: Extract<BoardStagePlan, { kind: "ci-agent-done" }>,
      threadId: ThreadId | null,
    ) {
      if (!isCiPassLive(card, plan.runId)) return;
      const { rows, steps } = yield* ciPassSnapshot(card.id, plan.runId);
      const row = ciStepRow(card, rows, plan.index);
      if (row === undefined || steps === null) return;
      const verdict = plan.verdict;
      const failures = verdict?.failures ?? [];
      const summary =
        verdict === null ? "The agent step finished without a readable verdict." : verdict.summary;
      const passed = verdict?.verdict === "passed";
      const recorded = yield* recordCiStep(card.id, plan.runId, plan.index, {
        ...row,
        status: passed ? "passed" : "failed",
        finishedAt: yield* nowIso,
        result: { summary, failures },
        ...(threadId === null ? {} : { threadId }),
      });
      // T3o (T3O-130): a refused record is a step a human skipped, whose skip carries the
      // pass on. A fault leaves the pass to the orphan sweep, which holds it.
      if (!recorded) return;
      // Without stop on failure a failed agent step is recorded and
      // the pass carries on; the end of the pass fails it.
      if (
        passed ||
        card.ci.continueOnFailure === true ||
        (yield* ciStepEndedSkipped(card.id, plan.runId, plan.index))
      ) {
        yield* runCiSegment(card.id, plan.runId, steps, plan.index + 1);
        return;
      }
      yield* failCiPass(card, plan.runId, {
        runId: plan.runId,
        stepName: row.name,
        command: "agent step",
        status: "failed",
        exitCode: null,
        tail: [summary, ...failures.map((failure) => `- ${failure.title}`)].join("\n"),
        logPath: null,
        result: { summary, failures },
      });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: CI agent step result failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** Back to the review-role stage with the CI failure as a must-fix finding,
      for a fresh round: one more round when the card had used them all. Only
      a human's "Send back to review anyway" reaches it. */
  const sendBackFromCi = Effect.fn("board-supervisor-sendBackFromCi")(function* (
    card: BoardCard,
    input: {
      readonly stepName: string | null;
      readonly finding: string;
      readonly fixThreadId: ThreadId | null;
    },
  ) {
    const board = yield* readBoard;
    const reviewStage = boardStageWithRole(board, "review");
    // A fresh round, through the same override "Another review round" writes:
    // it floors the budget, so a card that used every round gets one more.
    const round =
      boardReviewRoundsStarted({
        completions: boardCardStepCompletions(board, card.id),
        liveStepId: null,
      }) + 1;
    const landed = yield* dispatchLanded({
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-send-back"),
      cardId: card.id,
      action: {
        kind: "send-back",
        runId: card.ci?.runId ?? null,
        stepName: input.stepName,
        finding: input.finding,
        round,
        fixThreadId: input.fixThreadId,
        byHuman: true,
      },
      createdAt: yield* nowIso,
    });
    if (!landed || reviewStage === null) return;
    const opened = yield* openReviewRound({ cardId: card.id, round, reason: "ci-send-back-round" });
    if (!opened) return;
    yield* dispatch({
      type: "board.card.pipeline-move",
      commandId: yield* commandId("ci-send-back-move"),
      cardId: card.id,
      toStage: reviewStage.stageId,
      override: true,
      createdAt: yield* nowIso,
    });
  });

  /** T3o (T3O-126): the deps a flake filing writes through. */
  const ciFlakeDeps = { readBoard, settings: boardSettings, dispatch: dispatchRefusal, nowIso };

  /** T3o (T3O-129): the tests a run deferred to the nightly, noted once on the card at the
      run's real end. Never on a failed finish, which a flaky resume can carry on. */
  const noteCiDeferred = Effect.fn("board-supervisor-noteCiDeferred")(
    function* (card: BoardCard, runId: string) {
      const read = yield* ciPassFailures(card.id, runId);
      if (read === null) return;
      yield* noteBoardCiDeferred(ciFlakeDeps, { card, runId, steps: read.steps });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: noting deferred CI tests failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** File a pass's flakes as bug cards; a fault is logged and never touches the card. */
  const fileCiFlakes = Effect.fn("board-supervisor-fileCiFlakes")(
    function* (card: BoardCard, runId: string, flakes: ReadonlyArray<BoardCiFlake>) {
      if (flakes.length === 0) return;
      const { ordinal } = yield* ciPassSnapshot(card.id, runId);
      const loadThreshold = resolveBoardCiLoadThreshold(
        boardProjectStageConfig(yield* readBoard, card.projectId)?.resources ?? null,
      );
      yield* fileBoardCiFlakes(ciFlakeDeps, {
        card,
        runId,
        passOrdinal: ordinal,
        flakes,
        loadThreshold,
      });
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: filing CI flakes failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** The flakes a fix agent reported, resolved against the pass's issues: a per-failure
      issue keeps the script's own title and file, so its key matches the runner's. Only a
      test is a flake: the `more` rollup, a whole-step report with no title, a report on an
      agent or forge-checks step, and a test in the card's own diff are none. */
  const agentCiFlakes = Effect.fn("board-supervisor-agentCiFlakes")(function* (
    cardId: BoardCardId,
    runId: string,
    reports: ReadonlyArray<BoardCiFixIssueReport>,
  ) {
    const read = yield* ciPassFailures(cardId, runId);
    if (read === null) return [];
    return reports.flatMap((report): ReadonlyArray<BoardCiFlake & { readonly issueId: string }> => {
      const issue = read.issues.find((candidate) => candidate.id === report.id);
      // A flake in this card's own change is the card's to fix, never a pass-over.
      if (issue === undefined || issue.id === "more" || report.inDiff === true) return [];
      const step = read.steps[issue.stepIndex];
      if (step === undefined || (step.kind ?? "script") !== "script") return [];
      const perFailure = /-\d+$/.test(issue.id);
      const reportedFile = report.file?.trim();
      const file = perFailure
        ? issue.file
        : reportedFile === undefined || reportedFile.length === 0
          ? undefined
          : reportedFile;
      const rawTitle = perFailure ? issue.title : report.title;
      if (rawTitle === undefined) return [];
      const title =
        file !== undefined && rawTitle.startsWith(`${file} › `)
          ? rawTitle.slice(file.length + 3)
          : rawTitle;
      if (title.trim().length === 0) return [];
      return [
        {
          issueId: report.id,
          title: title.trim().slice(0, 500),
          ...(file === undefined ? {} : { file: file.slice(0, 500) }),
          ...(issue.detail === undefined ? {} : { detail: issue.detail }),
          ...(report.repro === undefined || report.repro.trim().length === 0
            ? {}
            : { repro: report.repro.trim().slice(0, 500) }),
          stepName: issue.stepName,
          command: step.command,
          // T3o (T3O-129): under load, the agent's ruling lists the test like the script's,
          // unless only the agent's own words name it.
          ...(step.underLoad === true ? { underLoad: true } : {}),
          ...(perFailure ? {} : { agentWorded: true }),
          source: "agent" as const,
        },
      ];
    });
  });

  /**
   * T3o (T3O-126): the fix agent found only flakes. With every failure flaky, nothing
   * committed since the pass started and a clean tree, each flaky step is rewritten as passed
   * and the SAME pass carries on from its first unrun step, uncounted. Else a counted fix.
   */
  const resumeCiAfterFlakes = Effect.fn("board-supervisor-resumeCiAfterFlakes")(function* (
    card: BoardCard,
    reports: ReadonlyArray<BoardCiFixIssueReport>,
    fixThreadId: ThreadId | null,
  ) {
    const ci = card.ci;
    if (ci === null || ci.phase !== "fixing") return;
    const runId = ci.runId;
    const read = yield* ciPassFailures(card.id, runId);
    const { steps } = yield* ciPassSnapshot(card.id, runId);
    const flakes = yield* agentCiFlakes(card.id, runId, reports);
    const byIssue = new Map(flakes.map((flake) => [flake.issueId, flake]));
    // The fix is handed at most BOARD_CI_MAX_FIX_ISSUES issues; the rest roll into `more`,
    // which the agent reports flaky for all of them at once.
    const listed = new Set((read?.issues ?? []).map((issue) => issue.id));
    const moreFlaky = listed.has("more") && reports.some((report) => report.id === "more");
    const agentFlaky = (id: string) => byIssue.has(id) || (moreFlaky && !listed.has(id));
    const rolledUp: Array<BoardCiFlake> = [];
    for (const [index, step] of (read?.steps ?? []).entries()) {
      if (!isBoardCiStepFailure(step.status) || (step.kind ?? "script") !== "script") continue;
      for (const [n, failure] of (step.result?.failures ?? []).entries()) {
        const id = `s${index}-${n + 1}`;
        if (failure.flaky === true || byIssue.has(id) || !agentFlaky(id)) continue;
        rolledUp.push({
          title: failure.title,
          ...(failure.file === undefined ? {} : { file: failure.file }),
          ...(failure.detail === undefined ? {} : { detail: failure.detail }),
          ...(failure.repro === undefined ? {} : { repro: failure.repro }),
          stepName: step.name,
          command: step.command,
          ...(step.underLoad === true ? { underLoad: true } : {}),
          source: "agent",
        });
      }
    }
    const allFlakes = [...flakes, ...rolledUp];
    const titles = allFlakes.map((flake) => boardCiFlakeKey(flake.file, flake.title));
    const unchanged = read !== null && (yield* ciCodeUnchangedSince(card, read.startedAt));
    // Every failure must be flaky: flagged by its script or reported flaky, per failure or
    // for the whole step. A timeout, or a step the agent left out, is no flake.
    const covered =
      read !== null &&
      read.steps.every((step, index) => {
        if (!isBoardCiStepFailure(step.status)) return true;
        if (step.status !== "failed" || (step.kind ?? "script") !== "script") return false;
        if (byIssue.has(`s${index}`)) return true;
        const failures = step.result?.failures ?? [];
        return (
          failures.length > 0 &&
          failures.every((failure, n) => failure.flaky === true || agentFlaky(`s${index}-${n + 1}`))
        );
      });
    // Not provably unchanged and all flaky: a flaky check can't count, so it stops; a fix
    // re-runs counted.
    const notResumed = Effect.fn("board-supervisor-ciFlakyNotResumed")(function* (reason: string) {
      if (ci.fixTriage === true) {
        yield* stopCiForHuman(card, reason, fixThreadId);
        return;
      }
      // T3o (T3O-129): the new pass replaces this run, so this is its real end.
      yield* noteCiDeferred(card, runId);
      yield* startCiPass(card.id, { fixThreadId, flakyTitles: titles });
      yield* fileCiFlakes(card, runId, allFlakes);
    });
    if (read === null || steps === null || !unchanged || !covered) {
      yield* notResumed(
        covered
          ? "The flaky check changed the branch, so CI can't carry the pass on."
          : "The flaky check didn't find every failure flaky, so CI can't carry the pass on.",
      );
      return;
    }
    const rewrites: Array<{ readonly index: number; readonly step: BoardCiPassStep }> = [];
    for (const [index, step] of read.steps.entries()) {
      if (!isBoardCiStepFailure(step.status) || (step.kind ?? "script") !== "script") continue;
      const failures = step.result?.failures ?? [];
      const entries: Array<NonNullable<BoardCiPassStep["flaky"]>[number]> = [];
      const marked = failures.map((failure, n) => {
        const id = `s${index}-${n + 1}`;
        if (failure.flaky !== true && !agentFlaky(id)) return failure;
        const agent = byIssue.get(id);
        const repro = failure.repro ?? agent?.repro;
        entries.push({
          title: failure.title,
          ...(failure.file === undefined ? {} : { file: failure.file }),
          ...(repro === undefined ? {} : { repro }),
          ...(failure.flaky === true ? {} : { byAgent: true as const }),
          ...(step.underLoad === true ? { underLoad: true as const } : {}),
        });
        return { ...failure, flaky: true };
      });
      const whole = byIssue.get(`s${index}`);
      if (whole !== undefined) {
        entries.push({
          title: whole.title,
          ...(whole.file === undefined ? {} : { file: whole.file }),
          ...(whole.repro === undefined ? {} : { repro: whole.repro }),
          byAgent: true,
          agentWorded: true,
          ...(step.underLoad === true ? { underLoad: true as const } : {}),
        });
      }
      const { headline: _headline, ...rest } = step;
      rewrites.push({
        index,
        step: {
          ...rest,
          status: "passed",
          ...(step.result === undefined ? {} : { result: { ...step.result, failures: marked } }),
          flaky: entries.length > 0 ? entries : [{ title: step.name }],
        },
      });
    }
    // A step still recorded failed would fail the resumed pass again on the same flake.
    for (const rewrite of rewrites) {
      if (!(yield* recordCiStep(card.id, runId, rewrite.index, rewrite.step))) {
        yield* notResumed(
          "CI couldn't record the flaky steps as passed, so it can't carry the pass on.",
        );
        return;
      }
    }
    const resumed = yield* dispatchLanded({
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-flaky-resume"),
      cardId: card.id,
      action: { kind: "flaky-resume", runId, titles },
      createdAt: yield* nowIso,
    });
    if (!resumed) return;
    const fresh = yield* readCard(card.id);
    if (fresh === null || !isCiPassLive(fresh, runId)) return;
    const firstUnrun = fresh.ci.steps.findIndex((step) => step.status === "pending");
    yield* runCiSegment(card.id, runId, steps, firstUnrun < 0 ? steps.length : firstUnrun);
    yield* fileCiFlakes(
      fresh,
      runId,
      boardCiPassFlakes((yield* ciPassFailures(card.id, runId))?.steps ?? []),
    );
  });

  /** Ask the CI executor what follows, and do it. */
  const continueCi = Effect.fn("board-supervisor-continueCi")(function* (input: {
    readonly cardId: BoardCardId;
    readonly settledStepId: string | null;
    readonly ciFailures: ReadonlyArray<BoardCiFailure> | null;
    readonly ciIssues?: ReadonlyArray<BoardCiFixIssue>;
    readonly fixThreadId: ThreadId | null;
  }) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === input.cardId);
    if (card === undefined || card.archivedAt !== null) return;
    if (card.stage !== BOARD_SEED_STAGE_IDS.ci) return;
    const stage = boardStageById(board, card.stage);
    if (stage === null) return;
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      card.stage,
      boardProjectStageConfig(board, card.projectId),
    );
    const model = resolveBoardStageModelSelection(
      exec.model,
      yield* fallbackModelSelectionFor(card.projectId),
    );
    const plan = stageExecutorFor(stage.role, exec).planNext({
      card,
      config: {
        stepId: card.stage,
        stageLabel: stage.label,
        prompt: exec.prompt,
        model,
        timeoutMs: exec.timeoutMs,
        maxAttempts: exec.maxAttempts,
        runtimeMode: exec.runtimeMode,
        cardOverride: cardStageModelOverride(board, card),
        execution: exec,
      },
      completions: boardCardStepCompletions(board, card.id),
      runState: {
        round: 1,
        completedStepIds: [],
        liveStepId: null,
        settledStepId: input.settledStepId,
        baseStale: false,
        baseRetargetedTo: null,
        ciFailures: input.ciFailures,
        ...(input.ciIssues === undefined ? {} : { ciIssues: input.ciIssues }),
      },
    });
    yield* actOnCiPlan(card, plan, {
      fixThreadId: input.fixThreadId,
      stageLabel: stage.label,
      exec,
      ...(input.ciIssues === undefined ? {} : { fixIssues: input.ciIssues.length }),
    });
  });

  const actOnCiPlan = Effect.fn("board-supervisor-actOnCiPlan")(function* (
    card: BoardCard,
    plan: BoardStagePlan,
    context: {
      readonly fixThreadId: ThreadId | null;
      readonly stageLabel: string;
      readonly exec: ReturnType<typeof resolveBoardStageExecution>;
      /** How many issues a fix plan works on. */
      readonly fixIssues?: number;
    },
  ) {
    switch (plan.kind) {
      case "ci-pass": {
        if (plan.flaky === true) {
          yield* resumeCiAfterFlakes(card, plan.flakyIssues ?? [], context.fixThreadId);
          return;
        }
        const runId = card.ci?.runId ?? null;
        // Read before `startCiPass` replaces the run: that run has ended.
        if (runId !== null) yield* noteCiDeferred(card, runId);
        const flakes =
          runId === null || plan.flakyIssues === undefined
            ? []
            : yield* agentCiFlakes(card.id, runId, plan.flakyIssues);
        yield* startCiPass(card.id, {
          fixThreadId: context.fixThreadId,
          flakyTitles: flakes.map((flake) => boardCiFlakeKey(flake.file, flake.title)),
        });
        if (runId !== null) yield* fileCiFlakes(card, runId, flakes);
        return;
      }
      case "ci-agent-done":
        yield* finishCiAgentStep(card, plan, context.fixThreadId);
        return;
      case "ci-stop":
        yield* stopCiForHuman(card, plan.reason, context.fixThreadId);
        if (card.ci !== null) yield* noteCiDeferred(card, card.ci.runId);
        return;
      case "run": {
        if (card.ci === null) return;
        const began = yield* dispatchLanded({
          type: "board.card.record-ci",
          commandId: yield* commandId("ci-begin-fix"),
          cardId: card.id,
          action: {
            kind: "begin-fix",
            runId: card.ci.runId,
            ...(context.fixIssues === undefined ? {} : { fixIssues: context.fixIssues }),
            ...(plan.ciTriage === true ? { triage: true } : {}),
          },
          createdAt: yield* nowIso,
        });
        if (!began) return;
        const board = yield* readBoard;
        const selected = yield* dispatchLanded({
          type: "board.card.select-step",
          commandId: yield* commandId("select-step"),
          cardId: card.id,
          stepId: plan.stepId,
          stepLabel: plan.stepLabel,
          stageLabel: context.stageLabel,
          prompt: plan.prompt,
          providerInstanceId: plan.model.instanceId,
          model: plan.model.model,
          runtimeMode: plan.runtimeMode,
          ...(plan.model.options === undefined ? {} : { modelOptions: plan.model.options }),
          mode: "build",
          humanInLoop: false,
          maxAttempts: plan.maxAttempts,
          timeoutMs: plan.timeoutMs,
          priorRecoveries: boardStageEntryRecoveryCount(board, card.id),
          baseTipAtRoundStart: yield* baseTipForPlan(card, false),
          createdAt: yield* nowIso,
        });
        if (!selected) return;
        yield* provisionPlacedBuildStep(card.id);
        yield* schedule();
        return;
      }
      default:
        return;
    }
  });

  /** A pass's fiber finished: record it, then move on or fix. */
  const handleCiPassFinished = (finished: BoardCiPassFinished) =>
    // Handled once, by the launch's token; a duplicate report, or one
    // from a launch cancelled since, finds nothing to claim. The entry stays
    // until this is done, so the sweep never mistakes it for a dead pass.
    Effect.suspend(() =>
      ciPasses.claim(finished.cardId, finished.token)
        ? handleClaimedCiPass(finished).pipe(
            Effect.ensuring(Effect.sync(() => ciPasses.settle(finished.cardId, finished.token))),
          )
        : Effect.void,
    );

  const handleClaimedCiPass = Effect.fn("board-supervisor-handleClaimedCiPass")(function* (
    finished: BoardCiPassFinished,
  ) {
    // The slot it held is free for the next queued pass or step.
    yield* schedule();
    const card = yield* readCard(finished.cardId);
    // A pass the card has since left, replaced, held or stopped reports
    // nothing more.
    if (card === null || !isCiPassLive(card, finished.runId) || card.ci === null) return;
    if (finished.outcome.result === "unavailable") {
      yield* holdCiPass(
        card,
        finished.runId,
        finished.outcome.detail,
        finished.outcome.machine === true ? { machine: true } : {},
      );
      return;
    }
    const passed = finished.outcome.result === "passed";
    if (passed) {
      // A segment passed; the pass goes on from its next step.
      const { steps } = yield* ciPassSnapshot(card.id, finished.runId);
      if (steps === null) {
        // Without its frozen steps the pass can't tell what comes next, and
        // passing it would skip any later agent or forge step.
        yield* holdCiPass(
          card,
          finished.runId,
          "CI lost track of this pass's steps. Retry CI, or Skip CI.",
        );
        return;
      }
      yield* runCiSegment(card.id, finished.runId, steps, finished.segmentEnd);
      return;
    }
    let index = finished.outcome.failedIndex ?? -1;
    let verdict = finished.outcome.headline;
    // T3o (T3O-130): the step that failed was skipped before its job ran. Alone, it fails
    // nothing and the pass goes on; beside a real failure, that failure is the verdict.
    const shell = card.ci.steps[index];
    if (index >= 0 && shell !== undefined) {
      const read = yield* ciPassFailures(card.id, finished.runId);
      if (
        read !== null &&
        (read.steps[index]?.status === "skipped" || isBoardCiStepSkipped(card.ci, shell))
      ) {
        const other = read.steps.findIndex(
          (row, at) => at !== index && isBoardCiStepFailure(row.status),
        );
        if (other < 0) {
          const { steps } = yield* ciPassSnapshot(card.id, finished.runId);
          if (steps === null) {
            yield* holdCiPass(
              card,
              finished.runId,
              "CI lost track of this pass's steps. Retry CI, or Skip CI.",
            );
            return;
          }
          yield* runCiSegment(
            card.id,
            finished.runId,
            steps,
            firstUnsettledCiGroup(steps, read.steps, finished.segmentStart, finished.segmentEnd),
          );
          return;
        }
        index = other;
        verdict = read.steps[other]!.headline;
      }
    }
    // A machine problem is held for a human before any failure is
    // recorded, so no fix agent starts and no fix or round trip is used.
    if (verdict?.machine === true) {
      const board = yield* readBoard;
      const workerId = boardCardEffectiveWorkerId(card);
      const where =
        workerId === BOARD_LOCAL_WORKER_ID
          ? boardCiHostName()
          : ((board.workers ?? []).find((worker) => worker.id === workerId)?.label ??
            String(workerId));
      yield* holdCiPass(card, finished.runId, boardCiMachineHoldReason(verdict, where), {
        machine: true,
        headline: verdict,
      });
      return;
    }
    const fallback: BoardCiFailure = {
      runId: finished.runId,
      stepName: card.ci.steps[index]?.name ?? "CI",
      command: "",
      status: "failed",
      exitCode: null,
      tail: "",
      logPath: null,
      headline: verdict ?? null,
    };
    // Without stop on failure, a segment that ran every step carries
    // on — but only when its failure is on the pass record, so a lost step
    // record never turns a failed pass into a passed one.
    if (card.ci.continueOnFailure === true && finished.outcome.ranAll) {
      const { steps } = yield* ciPassSnapshot(card.id, finished.runId);
      const read = yield* ciPassFailures(card.id, finished.runId);
      const status = read?.steps[index]?.status;
      if (steps !== null && status !== undefined && isBoardCiStepFailure(status)) {
        yield* runCiSegment(card.id, finished.runId, steps, finished.segmentEnd);
        return;
      }
    }
    yield* failCiPass(card, finished.runId, fallback, finished.outcome.exitCode ?? null);
  });

  /** A card left CI (any move): stop its pass. The move itself settled the
      pass row as cancelled. */
  const stopCiOnLeave = Effect.fn("board-supervisor-stopCiOnLeave")(function* (card: BoardCard) {
    if ((yield* ciPasses.cancel(card.id)) === null) return;
    yield* schedule();
  });

  /** A card archived while in CI: stop its pass (a queued one never starts)
      and settle its row as cancelled, since no move will. */
  const stopCiOnArchive = Effect.fn("board-supervisor-stopCiOnArchive")(function* (
    card: BoardCard,
  ) {
    const stopped = yield* ciPasses.cancel(card.id);
    const ci = card.ci;
    if (ci !== null && !isBoardCiPassSettledPhase(ci.phase)) {
      yield* dispatch({
        type: "board.card.record-ci",
        commandId: yield* commandId("ci-archived"),
        cardId: card.id,
        action: { kind: "finish-pass", runId: ci.runId, result: "cancelled" },
        createdAt: yield* nowIso,
      });
    }
    if (stopped !== null) yield* schedule();
  });

  /** Skip CI (a human's override): stop any pass or fix agent, record who
      skipped it, and move the card to the next stage. */
  const skipCi = Effect.fn("board-supervisor-skipCi")(function* (
    cardId: BoardCardId,
    stamp: (command: BoardCommand) => Effect.Effect<void>,
  ) {
    const card = yield* readCard(cardId);
    if (card === null || card.archivedAt !== null) return { outcome: "unknown-card" } as const;
    if (card.stage !== BOARD_SEED_STAGE_IDS.ci) return { outcome: "not-in-ci" } as const;
    // Stopped first, quietly: the skip below settles the pass as skipped.
    yield* ciPasses.cancel(card.id);
    const command: BoardCommand = {
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-skip"),
      cardId: card.id,
      action: { kind: "skip", actor: "You" },
      createdAt: yield* nowIso,
    };
    yield* stamp(command);
    const actor = boardActivityActorFor(command.commandId);
    const skip: BoardCommand = {
      ...command,
      action: { kind: "skip", actor: actor.name ?? BOARD_HUMAN_ACTOR_FALLBACK_NAME },
    };
    if (!(yield* dispatchLanded(skip))) return { outcome: "failed" } as const;
    const board = yield* readBoard;
    const next = boardNextStageId(board, BOARD_SEED_STAGE_IDS.ci, card.projectId);
    if (next !== null) {
      const move: BoardCommand = {
        type: "board.card.pipeline-move",
        commandId: yield* commandId("ci-skip-move"),
        cardId: card.id,
        toStage: next,
        createdAt: yield* nowIso,
      };
      yield* stamp(move);
      if (!(yield* dispatchLanded(move))) return { outcome: "failed" } as const;
    }
    yield* schedule();
    return { outcome: "skipped", toStage: next } as const;
  });

  /**
   * Retry CI: a human's restart of a stopped or held card. From
   * stopped it is a fresh start — new fix attempts, no round trips; from held
   * the count is kept. Refused while the project's CI is off.
   */
  const retryCi = Effect.fn("board-supervisor-retryCi")(function* (cardId: BoardCardId) {
    const before = yield* retryableCiCard(cardId);
    if (before.card === undefined) return before;
    // A signed-in forge can now show a pull request the held pass never saw. An open link is
    // refreshed too: this is what re-detects a repaired login, as the forge step's own reads
    // never do. A failed lookup still retries: the step reports it. CI without one never waits.
    const ciSteps = boardProjectStageConfig(yield* readBoard, before.card.projectId)?.ci.steps;
    if (ciSteps?.some((step) => step.kind === "forge-checks")) {
      yield* lookUpCardPullRequest(before.card);
    }
    const after = yield* retryableCiCard(cardId);
    if (after.card === undefined) return after;
    const { card } = after;
    yield* startCiPass(card.id, { fixThreadId: null, fresh: card.ci?.phase === "stopped" });
    return { outcome: "retried" } as const;
  });

  /** The card Retry CI would restart, or why it can't. */
  const retryableCiCard = Effect.fn("board-supervisor-retryableCiCard")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined || card.archivedAt !== null) return { outcome: "unknown-card" } as const;
    if (card.stage !== BOARD_SEED_STAGE_IDS.ci) return { outcome: "not-in-ci" } as const;
    if (!isBoardCiSwitchedOn(board, card.projectId)) return { outcome: "ci-off" } as const;
    // A pass with nothing behind it can be retried before the sweep
    // holds it; the new pass settles its row as interrupted.
    if (
      card.ci !== null &&
      !isBoardCiPassSettledPhase(card.ci.phase) &&
      !isCiPassOrphaned(board, card)
    ) {
      return { outcome: "running" } as const;
    }
    return { card };
  });

  /**
   * T3o (T3O-155): an agent's restart of CI from the top, in any phase but passed. A pass in
   * flight is replaced, not held: `startCiPass` cancels it and the new pass settles it as
   * interrupted. The fix-attempt count is kept unless `freshAttempts`, which the MCP handler
   * grants only when a person asked.
   */
  const restartCi = Effect.fn("board-supervisor-restartCi")(function* (
    cardId: BoardCardId,
    options: BoardCiRestartOptions,
  ) {
    const check = Effect.fn("board-supervisor-restartCi.check")(function* () {
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === cardId);
      if (card === undefined || card.archivedAt !== null) {
        return { outcome: "unknown-card" } as const;
      }
      if (card.stage !== BOARD_SEED_STAGE_IDS.ci) return { outcome: "not-in-ci" } as const;
      if (!isBoardCiSwitchedOn(board, card.projectId)) return { outcome: "ci-off" } as const;
      if (card.ci?.phase === "passed") return { outcome: "passed" } as const;
      const state = boardCardStepState(board, card.id);
      const live =
        state !== null &&
        !isBoardTerminalStepStatus(state.status) &&
        (parseBoardCiFixStepId(state.stepId) !== null ||
          (card.ci !== null && parseBoardCiAgentStepId(state.stepId)?.runId === card.ci.runId))
          ? state
          : null;
      if (live !== null && live.threadId === options.callerThreadId) {
        return parseBoardCiFixStepId(live.stepId) !== null
          ? ({ outcome: "own-fix-step" } as const)
          : ({ outcome: "own-agent-step" } as const);
      }
      return { outcome: "ready", card, live, board } as const;
    });
    const before = yield* check();
    if (before.outcome !== "ready") return before;
    if (
      boardProjectStageConfig(before.board, before.card.projectId)?.ci.steps.some(
        (step) => step.kind === "forge-checks",
      ) === true
    ) {
      yield* lookUpCardPullRequest(before.card);
    }
    const ready = yield* check();
    if (ready.outcome !== "ready") return ready;
    const { card, live } = ready;
    const replaced = card.ci !== null && !isBoardCiPassSettledPhase(card.ci.phase);
    if (live !== null) yield* abandonCiStepThread(card, live);
    forgeSteps.delete(String(card.id));
    const heldCause = yield* startCiPass(card.id, {
      fixThreadId: null,
      fresh: options.freshAttempts,
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("board supervisor: restart CI couldn't start a pass", {
          cardId: card.id,
          error,
        }).pipe(Effect.as(undefined)),
      ),
    );
    if (live !== null) yield* schedule();
    const board = yield* readBoard;
    const after = board.cards.find((candidate) => candidate.id === card.id);
    if (after === undefined || after.archivedAt !== null || after.stage !== card.stage) {
      return { outcome: "left-ci" } as const;
    }
    if (!isBoardCiSwitchedOn(board, after.projectId)) return { outcome: "ci-off" } as const;
    if (ciWaitingForRoom.has(after.id)) return { outcome: "waiting-for-room" } as const;
    if (after.ci !== null && after.ci.runId !== card.ci?.runId) {
      return { outcome: "restarted", replaced } as const;
    }
    // The bare cause: the agent relays it, and must never point the person at Retry CI.
    const reason = heldCause ?? "CI couldn't start a new pass.";
    // The old pass lost its fiber and any fix agent; left live, nothing would ever resume it.
    if (after.ci !== null && isCiPassLive(after, after.ci.runId)) {
      yield* holdCiPass(after, after.ci.runId, reason);
    }
    return { outcome: "held", reason } as const;
  });

  /**
   * Stop CI: a human's stop of a queued, running or fixing pass. Its
   * fiber is cancelled, a CI agent or fix step is abandoned and its turn
   * interrupted, a forge step stops polling, and the pass is held. Retry CI
   * runs it again.
   */
  const stopCi = Effect.fn("board-supervisor-stopCi")(function* (cardId: BoardCardId) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined || card.archivedAt !== null) return { outcome: "unknown-card" } as const;
    if (card.stage !== BOARD_SEED_STAGE_IDS.ci) return { outcome: "not-in-ci" } as const;
    if (card.ci === null || isBoardCiPassSettledPhase(card.ci.phase)) {
      return { outcome: "not-running" } as const;
    }
    const runId = card.ci.runId;
    const cancelled = yield* ciPasses.cancel(card.id);
    const state = boardCardStepState(board, card.id);
    if (
      state !== null &&
      !isBoardTerminalStepStatus(state.status) &&
      (parseBoardCiFixStepId(state.stepId) !== null ||
        parseBoardCiAgentStepId(state.stepId)?.runId === runId)
    ) {
      yield* abandonCiStepThread(card, state);
    }
    forgeSteps.delete(String(card.id));
    const held = yield* holdCiPass(card, runId, BOARD_CI_STOPPED_BY_YOU_REASON);
    if (cancelled !== null || state !== null) yield* schedule();
    if (held) return { outcome: "stopped" } as const;
    // The pass finished or was replaced before the stop's record landed.
    const after = (yield* readBoard).cards.find((candidate) => candidate.id === cardId);
    return after?.ci?.runId === runId && !isBoardCiPassSettledPhase(after.ci.phase)
      ? ({ outcome: "failed" } as const)
      : ({ outcome: "not-running" } as const);
  });

  /** Abandon a CI agent or fix step and interrupt its turn. */
  const abandonCiStepThread = Effect.fn("board-supervisor-abandonCiStepThread")(function* (
    card: BoardCard,
    state: NonNullable<ReturnType<typeof boardCardStepState>>,
  ) {
    yield* settleStep({ card, state, outcome: "abandoned" });
    if (state.status !== "stalled" && state.status !== "paused" && state.threadId !== null) {
      yield* interruptOrphan(state.threadId);
      // Named so its interrupt is not read as a human Stop of the step.
      abandonedThreads.add(String(state.threadId));
    }
  });

  /**
   * T3o (T3O-130): a human's step skip. The decider decides it race-free on the step rows;
   * stopping a running step is a job on the serial worker, ordered against the pass's end.
   */
  const skipCiStep = Effect.fn("board-supervisor-skipCiStep")(function* (
    input: BoardCiSkipStepInput,
    stamp: (command: BoardCommand) => Effect.Effect<void>,
  ) {
    const card = yield* readCard(input.cardId);
    if (card === null || card.archivedAt !== null) return { outcome: "unknown-card" } as const;
    if (card.stage !== BOARD_SEED_STAGE_IDS.ci) return { outcome: "not-in-ci" } as const;
    const ci = card.ci;
    if (
      ci === null ||
      ci.runId !== input.runId ||
      (ci.phase !== "queued" && ci.phase !== "running")
    ) {
      return { outcome: "not-running" } as const;
    }
    const { steps } = yield* ciPassSnapshot(card.id, input.runId);
    const stepId = steps?.[input.stepIndex]?.id;
    if (stepId === undefined) return { outcome: "not-running" } as const;
    const command: BoardCommand = {
      type: "board.card.record-ci",
      commandId: yield* commandId("ci-step-skip"),
      cardId: card.id,
      action: {
        kind: "set-step-skip",
        runId: input.runId,
        index: input.stepIndex,
        stepId,
        skip: input.skip,
        actor: "You",
      },
      createdAt: yield* nowIso,
    };
    yield* stamp(command);
    const actor = boardActivityActorFor(command.commandId);
    const refusal = yield* dispatchRefusal({
      ...command,
      action: {
        kind: "set-step-skip",
        runId: input.runId,
        index: input.stepIndex,
        stepId,
        skip: input.skip,
        actor: actor.name ?? BOARD_HUMAN_ACTOR_FALLBACK_NAME,
      },
    });
    if (refusal !== null) {
      return refusal === BOARD_CI_LAST_STEP_SKIP_REFUSAL
        ? ({ outcome: "last-step" } as const)
        : ({ outcome: "not-running" } as const);
    }
    // A fault reads like a landing, so the card says what took.
    const after = yield* readCard(card.id);
    const marks = after?.ci?.runId === input.runId ? (after.ci.skippedSteps ?? []) : [];
    if (marks.includes(stepId) !== input.skip) return { outcome: "failed" } as const;
    if (!input.skip) return { outcome: "unskipped" } as const;
    if (after?.ci?.steps[input.stepIndex]?.status !== "skipped") {
      return { outcome: "marked" } as const;
    }
    const entry = ciPasses.entry(card.id);
    yield* worker.enqueue({
      source: "ci-skip",
      cardId: card.id,
      runId: input.runId,
      index: input.stepIndex,
      token: entry?.runId === input.runId ? entry.token : null,
      reached: false,
    });
    return { outcome: "skipped" } as const;
  });

  /** T3o (T3O-130): the pass index a segment restarts from: the first of its groups with a
      step not yet settled. A cancelled row counts as unsettled, so its siblings re-run. */
  const firstUnsettledCiGroup = (
    steps: ReadonlyArray<BoardCiStep>,
    rows: ReadonlyArray<Pick<BoardCiPassStep, "status">>,
    start: number,
    end: number,
  ) => {
    const indexed = steps
      .slice(start, end)
      .map((step, offset) => ({ kind: step.kind, parallel: step.parallel, index: start + offset }));
    for (const group of boardCiStepGroups(indexed)) {
      const unsettled = group.some(({ index }) => {
        const status = rows[index]?.status;
        return status === "pending" || status === "running" || status === "cancelled";
      });
      if (unsettled) return group[0]!.index;
    }
    return end;
  };

  /**
   * T3o (T3O-130): act on a skip, on the serial worker. A running script segment is cancelled
   * and restarted without the step; an agent step is abandoned and a forge step stops polling,
   * and the pass goes on from the next step. A finishing segment is the finish handler's.
   */
  const handleCiStepSkip = Effect.fn("board-supervisor-handleCiStepSkip")(
    function* (input: Extract<SupervisorInput, { source: "ci-skip" }>) {
      const card = yield* readCard(input.cardId);
      if (card === null || !isCiPassLive(card, input.runId)) return;
      const { steps } = yield* ciPassSnapshot(card.id, input.runId);
      const step = steps?.[input.index];
      const live = card.ci.steps[input.index];
      if (steps === null || step === undefined || live === undefined) return;
      if (!isBoardCiStepSkipped(card.ci, live)) return;
      // The pass is between segments for a moment; the sweep must not hold it then.
      ciSuspectPasses.delete(String(card.id));
      if (step.kind === "agent" || step.kind === "forge-checks") {
        if (input.reached) return;
        if (step.kind === "agent") {
          const state = boardCardStepState(yield* readBoard, card.id);
          const agent = state === null ? null : parseBoardCiAgentStepId(state.stepId);
          if (
            state !== null &&
            !isBoardTerminalStepStatus(state.status) &&
            agent?.runId === input.runId &&
            agent.index === input.index
          ) {
            yield* abandonCiStepThread(card, state);
            yield* schedule();
          }
        } else {
          const forge = forgeSteps.get(String(card.id));
          if (forge?.runId === input.runId && forge.index === input.index) {
            forgeSteps.delete(String(card.id));
          }
        }
        yield* runCiSegment(card.id, input.runId, steps, input.index + 1);
        return;
      }
      const entry = ciPasses.entry(card.id);
      if (
        entry === null ||
        entry.runId !== input.runId ||
        entry.state !== "running" ||
        (input.token !== null && entry.token !== input.token) ||
        input.index < entry.start ||
        input.index >= entry.end
      ) {
        return;
      }
      if ((yield* cancelCiRun(card.id, input.runId)) !== null) yield* schedule();
      const fresh = yield* readCard(card.id);
      if (fresh === null || !isCiPassLive(fresh, input.runId)) return;
      const read = yield* ciPassFailures(card.id, input.runId);
      if (read === null) {
        yield* holdCiPass(
          fresh,
          input.runId,
          "CI lost track of this pass's steps. Retry CI, or Skip CI.",
        );
        return;
      }
      // A skip never carries a pass past a sibling's real failure.
      const failed = read.steps
        .slice(entry.start, entry.end)
        .some((row) => isBoardCiStepFailure(row.status));
      if (failed && fresh.ci.continueOnFailure !== true) {
        yield* failCiPass(fresh, input.runId);
        return;
      }
      yield* runCiSegment(
        card.id,
        input.runId,
        steps,
        firstUnsettledCiGroup(steps, read.steps, entry.start, entry.end),
      );
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: CI step skip failed", { cause: Cause.pretty(cause) }),
    ),
  );

  /** A CI action's answer, with a fault answered as `failed`. */
  const answerCiAction = <E>(
    action: "retry" | "stop",
    cardId: BoardCardId,
    effect: Effect.Effect<BoardCiActionResult, E>,
  ): Effect.Effect<BoardCiActionResult> =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(`board supervisor: ${action} CI failed`, {
          cardId,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as({ outcome: "failed" } as const)),
      ),
    );

  /** "Send back to review anyway", from a stopped card. */
  const ciSendBack = Effect.fn("board-supervisor-ciSendBack")(function* (cardId: BoardCardId) {
    const card = yield* readCard(cardId);
    if (card === null || card.archivedAt !== null) return { outcome: "unknown-card" } as const;
    if (card.stage !== BOARD_SEED_STAGE_IDS.ci) return { outcome: "not-in-ci" } as const;
    if (card.ci === null || !isBoardCiPassSettledPhase(card.ci.phase)) {
      return { outcome: "running" } as const;
    }
    if (card.ci.phase !== "stopped") return { outcome: "not-stopped" } as const;
    yield* ciPasses.cancel(card.id);
    const failed = card.ci.steps.find((step) => isBoardCiStepFailure(step.status));
    const read = yield* ciPassFailures(card.id, card.ci.runId);
    yield* sendBackFromCi(card, {
      stepName: failed?.name ?? null,
      finding:
        read !== null && read.failures.length > 0
          ? boardCiSendBackFinding(read.failures)
          : (card.ci.stopReason ?? "A human sent the card back from CI."),
      fixThreadId: null,
    });
    return { outcome: "sent-back" } as const;
  });

  /** Boot: a pass the restart cut off is marked interrupted and runs
      again from the top; one that passed but never moved the card moves it.
      A held pass stays held. */
  const recoverCiPasses = Effect.fn("board-supervisor-recoverCiPasses")(function* () {
    const board = yield* readBoard;
    for (const card of board.cards) yield* recoverCiPass(board, card);
  });

  /** One card's CI after a restart, or after the suspension that held it lifts. */
  const recoverCiPass = Effect.fn("board-supervisor-recoverCiPass")(function* (
    board: BoardState,
    card: BoardCard,
  ) {
    if (card.archivedAt !== null || card.stage !== BOARD_SEED_STAGE_IDS.ci) return;
    // T3o: a suspended card's CI waits for the lift, which recovers it (T3O-159).
    if (isBoardCardSuspended(card)) return;
    if (ciPasses.current(card.id) !== null) return;
    const state = boardCardStepState(board, card.id);
    if (state !== null && !isBoardTerminalStepStatus(state.status)) return;
    if (card.ci?.phase === "passed") {
      yield* advanceFromCi(card);
      return;
    }
    // A fix agent's step that ended without a verdict is the ordinary
    // failed step's business (retry, then amber), not a restart's; a held
    // pass waits for a human to restart or skip it.
    if (card.ci?.phase === "fixing" || card.ci?.phase === "held" || card.ci?.phase === "stopped") {
      return;
    }
    yield* startCiPass(card.id, { fixThreadId: null });
  });

  /**
   * Start every child of a started split that the plan graph no longer blocks, each by an
   * ordinary adjacent `board.card.move` from the floor into build, so `handleCardMoved` treats
   * it like a drag (and it queues when no slot is free). Called again as each child finishes,
   * so a chain walks itself. `handleCardCreated` still never starts a materialised child.
   */
  const cascadeUnblockedChildren = Effect.fn("board-supervisor-cascadeChildren")(function* (
    parentCardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const parent = board.cards.find((candidate) => candidate.id === parentCardId);
    if (parent === undefined || parent.archivedAt !== null) return;
    if (boardCardGroupOf(board, parent) === null) return;
    // T3o: each child's own gates decide, whether or not the group has started (T3O-115). A child
    // further along, or parked by a human before Ready, has no gate due.
    yield* fireDueGates(boardCardActiveChildren(board, parent.id).map((child) => child.id));
  });

  /**
   * Grouping never touches git: a card that became a group abandons its live step, and a card
   * that landed in a started group with auto-build on may start right away.
   */
  const applyRegroup = Effect.fn("board-supervisor-applyRegroup")(function* (
    updated: BoardCard,
    marks: { readonly becameGroup: boolean; readonly regrouped: boolean },
  ) {
    if (!marks.becameGroup && !marks.regrouped) return;
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === updated.id);
    if (card === undefined || card.archivedAt !== null) return;
    if (marks.becameGroup) {
      const state = boardCardStepState(board, card.id);
      if (state !== null && !isBoardTerminalStepStatus(state.status)) {
        yield* settleStep({ card, state, outcome: "abandoned" });
        yield* schedule();
      }
    }
    if (marks.regrouped) {
      // A new parent changes what the card inherits, so its toggles
      // take effect as if its group's had changed — leaving a group mid
      // auto-plan stops the run.
      yield* reevaluateCardAutomation(card.id, { group: true });
      // Only a card that just landed in a group may start; any other edit must
      // not restart a child a human parked on the floor.
      if (card.parentCardId !== null) yield* cascadeUnblockedChildren(card.parentCardId);
    }
  });

  /** Cascade every group holding a card that waits on `cardId`, directly or
      through a group it sits in. */
  const cascadeDependentGroups = Effect.fn("board-supervisor-cascadeDependentGroups")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const parents = new Set<BoardCardId>();
    for (const candidate of board.cards) {
      if (candidate.archivedAt !== null || candidate.parentCardId === null) continue;
      if (boardCardInheritedDependsOn(board, candidate).includes(cardId)) {
        parents.add(candidate.parentCardId);
      }
    }
    for (const parentId of parents) yield* cascadeUnblockedChildren(parentId);
  });

  /**
   * Heal a group out of step with its children. The decider derives
   * every group in the same decision as the child change, so this normally
   * finds nothing; it catches an event the decider did not shape — a boot
   * after migration, a legacy log — by asking the decider to re-derive.
   */
  const syncAncestorGroups = Effect.fn("board-supervisor-syncAncestorGroups")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined) return;
    const stale = [card, ...boardCardAncestors(board, card)].some((candidate) => {
      if (candidate.archivedAt !== null) return false;
      const group = boardCardGroupOf(board, candidate);
      if (group === null) return false;
      if (boardCardLiveChildren(board, candidate.id).length === 0) {
        return boardGroupRevertsToCard(board, candidate, group);
      }
      return deriveBoardGroupStage(board, candidate) !== candidate.stage;
    });
    if (!stale) return;
    yield* dispatch({
      type: "board.card.sync-groups",
      commandId: yield* commandId("sync-groups"),
      cardId: card.id,
      createdAt: yield* nowIso,
    });
  });

  /**
   * Whether this card's merge runs itself, reading the board-wide
   * merge-stage setting the shared predicate cannot see for itself.
   */
  const cardAutoMergeArmed = Effect.fn("board-supervisor-cardAutoMergeArmed")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const mergeStage = boardStageWithRole(board, "merge");
    if (mergeStage === null) return false;
    const exec = resolveBoardStageExecution(
      yield* boardSettings,
      mergeStage.stageId,
      boardProjectStageConfig(board, card.projectId),
    );
    return boardCardAutoMergeArmed({
      board,
      card,
      boardWide: isBoardMergeStageExecution(exec) ? exec.autoMerge : false,
    });
  });

  /**
   * Write or clear a card's auto-merge hold. `dispatchOptional`, because the sweep re-probes
   * held cards and a refusal here is the decider's no-op guard, not a fault.
   */
  const recordAutoMergeHold = Effect.fn("board-supervisor-recordAutoMergeHold")(function* (
    cardId: BoardCardId,
    hold: BoardCardAutoMergeHold | null,
  ) {
    yield* dispatchOptional({
      type: "board.card.record-auto-merge-hold",
      commandId: yield* commandId("auto-merge-hold"),
      cardId,
      hold,
      createdAt: yield* nowIso,
    });
  });

  /** Clear a hold that is no longer about anything. Cheap and
      guarded: a card with no hold dispatches nothing at all. */
  const clearAutoMergeHold = (card: BoardCard) =>
    card.autoMergeHold === null ? Effect.void : recordAutoMergeHold(card.id, null);

  /**
   * Merge an ARMED card: the merge gate's action, or an arm switched on. A refusal is classified
   * against a structured probe, never the forge's prose, and either climbs the retry ladder or
   * stops with the reason on the card.
   */
  const autoMergeCard = Effect.fn("board-supervisor-autoMergeCard")(function* (card: BoardCard) {
    // A blocked card already shows the callout naming its dependency, so no hold and no rung are
    // recorded. The merge gate is not due while it is blocked and fires once it is not (T3O-116).
    // T3o: a suspended card is not merged; the merge gate fires again on the lift (T3O-159).
    if (card.blocked || isBoardCardSuspended(card)) return;
    const outcome = yield* attemptCardMerge(card.id);
    yield* recordAutoMergeOutcome(card.id, outcome, { resetLadder: false });
    yield* hintMergeQueue(card.id);
  });

  /** T3o: the merge gate's action (T3O-116). The predicate already checked the hold and the stage. */
  const mergeGate = Effect.fn("board-supervisor-mergeGate")(function* (card: BoardCard) {
    // In-process dedup: a fix this process started owns the merge until it settles, and its step
    // row may not have landed yet.
    if (mergeAwaitingConflictFix.has(String(card.id))) return gateActed;
    const live = yield* readCard(card.id);
    if (live === null || live.stage !== card.stage) return gateNotDue;
    yield* autoMergeCard(live);
    return gateActed;
  });

  /**
   * T3o: the merged-done gate's action (T3O-116): a pull request merged outside the board, or a
   * merge whose advance never landed, moves the card on through the same `merge-advance` settle.
   */
  const settleMergedCard = Effect.fn("board-supervisor-settleMergedCard")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const live = board.cards.find((candidate) => candidate.id === card.id);
    if (live === undefined || live.stage !== card.stage) return gateNotDue;
    const next = boardNextStageId(board, live.stage, live.projectId);
    if (next === null) return gateNotDue;
    disarmPendingMerge(live.id);
    const moved = yield* dispatchOutcome({
      type: "board.card.move",
      commandId: yield* commandId("merge-advance"),
      cardId: live.id,
      toStage: next,
      createdAt: yield* nowIso,
    });
    return moved.kind === "landed" ? gateActed : gateBlockedBy(moved);
  });

  /** T3o: spend one of this stay's automatic merge fixes (T3O-116), before the fix starts. The
      base tip it starts from makes the card its base's merge-queue head (T3O-128). */
  const spendMergeFix = Effect.fn("board-supervisor-spendMergeFix")(function* (
    card: BoardCard,
    fix: "conflictFixes" | "branchUpdates",
  ) {
    const counts = boardCardMergeStayCounts(card);
    const tip = yield* measureBaseTip(card);
    yield* dispatch({
      type: "board.card.update",
      commandId: yield* commandId("merge-stay"),
      cardId: card.id,
      mergeStay: {
        ...counts,
        [fix]: counts[fix] + 1,
        fixBaseTip: tip ?? UNMEASURED_BASE_TIP,
        queuedAt: null,
        queuedByHand: false,
      },
      createdAt: yield* nowIso,
    });
  });

  /** T3o: hand back a fix spent on a start that never landed: no fix ran (T3O-116). */
  const refundMergeFix = Effect.fn("board-supervisor-refundMergeFix")(function* (card: BoardCard) {
    yield* dispatchOptional({
      type: "board.card.update",
      commandId: yield* commandId("merge-stay-refund"),
      cardId: card.id,
      mergeStay: card.mergeStay ?? null,
      createdAt: yield* nowIso,
    });
  });

  /**
   * T3o: a human's Merge click or someone else's push grants the fixes again (T3O-116). The base a
   * fix started from and the queue place survive it, so a pushed head still holds its base, and
   * only a click restarts the follow-up count (T3O-128).
   */
  const resetMergeFixes = Effect.fn("board-supervisor-resetMergeFixes")(function* (
    card: BoardCard,
    by: "click" | "push",
  ) {
    if (card.mergeStay === undefined) return;
    const counts = boardCardMergeStayCounts(card);
    const kept = {
      ...emptyBoardCardMergeStay(counts.stageEnteredAt),
      fixBaseTip: counts.fixBaseTip,
      queuedAt: counts.queuedAt,
      queuedByHand: counts.queuedByHand,
      baseFollowUps: by === "click" ? 0 : counts.baseFollowUps,
    };
    const empty = kept.fixBaseTip === null && kept.queuedAt === null && kept.baseFollowUps === 0;
    yield* dispatch({
      type: "board.card.update",
      commandId: yield* commandId("merge-stay-reset"),
      cardId: card.id,
      mergeStay: empty ? null : kept,
      createdAt: yield* nowIso,
    });
  });

  /**
   * Fold a merge attempt's outcome into the card's hold, for both the armed path and the Merge
   * click. The click passes `resetLadder`: a human intervened, so the ladder starts over.
   */
  const recordAutoMergeOutcome = Effect.fn("board-supervisor-recordAutoMergeOutcome")(function* (
    cardId: BoardCardId,
    outcome: Effect.Success<ReturnType<typeof attemptCardMerge>>,
    options: { readonly resetLadder: boolean },
  ) {
    const fresh = yield* readCard(cardId);
    if (fresh === null) return;

    switch (outcome.outcome) {
      // Landed: the merge advanced the card to Done, so a hold about it is a
      // stale label.
      case "merged":
        yield* clearAutoMergeHold(fresh);
        return;
      // Another path owns the merge now (a running conflict fix, or a stale base sent back to
      // review), so a hold would describe something that is not happening.
      case "conflict":
      case "checks-fix":
      case "stale-base":
      // T3o: the merge queue owns it until its turn (T3O-128).
      case "queued":
        yield* clearAutoMergeHold(fresh);
        return;
      // Not where it thought it was: no merge stage to show a hold on.
      case "wrong-stage":
      case "unknown-card":
        return;
      default:
        break;
    }
    // T3o: merged already, outside the board or by an attempt whose advance never landed
    // (T3O-116): settle it rather than hold it.
    if (outcome.outcome === "not-open" && outcome.state === "merged") {
      yield* clearAutoMergeHold(fresh);
      yield* settleMergedCard(fresh);
      return;
    }

    // Structural outcomes skip the probe: retrying cannot succeed. A refusal the gateway
    // already knows is permanent (an unsupported strategy, a missing permission) joins them.
    const structural =
      outcome.outcome === "not-open"
        ? `Its pull request is ${outcome.state}, so there was nothing to merge.`
        : outcome.outcome === "no-pull-request"
          ? outcome.detail === undefined
            ? "It has no pull request to merge. Auto-merge tries again once one is linked."
            : `It has no pull request to merge: ${asSentence(outcome.detail)} Auto-merge tries again once one is linked.`
          : outcome.outcome === "no-workspace"
            ? "Its project has no checkout on this machine to merge from."
            : outcome.outcome === "refused" && outcome.permanent === true
              ? outcome.detail
              : null;
    const stop: BoardCardAutoMergeStop | undefined =
      outcome.outcome === "no-pull-request"
        ? "no-pull-request"
        : outcome.outcome === "no-workspace"
          ? "no-workspace"
          : undefined;

    const previous = fresh.autoMergeHold;
    const verdict =
      structural !== null
        ? { classification: "other" as const, detail: null, headSha: previous?.headSha ?? null }
        : probeMergeRefusal(outcome.outcome === "refused" ? (outcome.mergeState ?? null) : null);
    const step = boardAutoMergeLadderStep({
      classification: verdict.classification,
      previousAttempt: options.resetLadder ? 0 : (previous?.attempt ?? 0),
      previousHeadSha: options.resetLadder ? null : (previous?.headSha ?? null),
      headSha: verdict.headSha,
    });
    const nowMs = yield* clockNowMs;
    const reason =
      structural ??
      (outcome.outcome === "refused" ? outcome.detail : "The forge refused the merge.");
    // `heldSince` survives every rung: the board pill's clock measures the
    // whole wait, not the time since the last retry. It restarts only when the
    // ladder itself does — a new head sha, or a human click.
    const heldSince =
      previous !== null && step.attempt > 1
        ? previous.heldSince
        : DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const hold: BoardCardAutoMergeHold = {
      reason: boundedHoldReason(reason),
      classification: verdict.classification,
      detail: verdict.detail,
      attempt: step.attempt,
      heldSince,
      retryAt:
        step.retryDelayMs === null ? null : isoAfter(nowMs, yield* jittered(step.retryDelayMs)),
      headSha: verdict.headSha ?? previous?.headSha ?? null,
      ...(stop === undefined ? {} : { stop }),
    };
    yield* recordAutoMergeHold(fresh.id, hold);

    // One rail row, when the ladder actually stops, and not again if it had already stopped.
    // A human's click reports through its return value instead.
    if (!options.resetLadder && hold.retryAt === null && previous?.retryAt !== null) {
      yield* dispatch({
        type: "board.card.record-note",
        commandId: yield* commandId("auto-merge-refused"),
        cardId: fresh.id,
        kind: "card-merge-refused",
        detail: `Held the merge. ${reason}`,
        createdAt: yield* nowIso,
      });
    }
  });

  /**
   * The Merge button. Live throughout a hold, as the escape hatch. A success clears the hold;
   * a refusal on an ARMED card re-records it with the ladder reset to rung 0. An unarmed card
   * records nothing: the refusal goes back to the waiting human.
   */
  const mergeCardPullRequestByHand = Effect.fn("board-supervisor-mergeCardPullRequestByHand")(
    function* (
      cardId: BoardCardId,
      /** T3o: Start now on a queued card: merge, and fix, alongside the head (T3O-128). */
      options: { readonly bypassQueue?: boolean } = {},
    ) {
      // A human's click buys one more automatic CI fix, and is a
      // fresh decision: an unarmed card's wait on its last fix's checks ends.
      checksFixSpent.delete(String(cardId));
      mergeAwaitingChecks.delete(String(cardId));
      // T3o: and the stay's conflict fix and branch update (T3O-116).
      const clicked = yield* readCard(cardId);
      if (clicked !== null) yield* resetMergeFixes(clicked, "click");
      // A pull request readied within the ladder's first rung has CI that may
      // not have registered its checks yet, so the click waits on the ladder
      // just as the arrival and merge-path readies do.
      const readiedAtMs = readiedAt.get(String(cardId));
      const recentlyReadied =
        readiedAtMs !== undefined &&
        (yield* clockNowMs) - readiedAtMs < BOARD_AUTO_MERGE_RETRY_DELAYS_MS[0];
      if (!recentlyReadied) readiedAt.delete(String(cardId));
      const recentPullRequest = recentlyReadied
        ? ((yield* readCard(cardId))?.pullRequest ?? null)
        : null;
      let outcome: BoardMergeAttemptResult;
      if (recentPullRequest !== null && recentPullRequest.state === "open") {
        mergeAwaitingChecks.add(String(cardId));
        outcome = justReadiedRefusal(recentPullRequest.number);
      } else {
        outcome = yield* attemptCardMerge(cardId, {
          byHand: true,
          ...(options.bypassQueue === true ? { bypassQueue: true } : {}),
        });
      }
      const card = yield* readCard(cardId);
      if (
        card !== null &&
        (card.autoMergeHold !== null ||
          mergeAwaitingChecks.has(String(cardId)) ||
          (yield* cardAutoMergeArmed(card)))
      ) {
        yield* recordAutoMergeOutcome(cardId, outcome, { resetLadder: true });
      }
      yield* hintMergeQueue(cardId);
      return outcome;
    },
  );

  /**
   * Merge a card whose arm was just switched on, if it is sitting at the merge
   * stage with a pull request and nothing else running.
   *
   * Re-reads the card rather than trusting the event's copy: the arm is a
   * human click, and what it does is irreversible.
   */
  const autoMergeArmedCard = Effect.fn("board-supervisor-autoMergeArmedCard")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined || card.archivedAt !== null) return;
    if (boardStageWithRole(board, "merge")?.stageId !== card.stage) return;
    const liveStep = boardCardStepState(board, card.id);
    if (liveStep !== null && !isBoardTerminalStepStatus(liveStep.status)) return;
    if (hasLiveStageThread(card, card.stage)) return;
    yield* autoMergeCard(card);
  });

  /** A held descendant with no strategy of its own, nor any group between it
      and this one, merged with this card's, so a change here
      releases it the same way a change to its own would: hold cleared, and
      the merge re-attempted now. */
  const releaseInheritingChildHolds = Effect.fn("board-supervisor-releaseInheritingChildHolds")(
    function* (groupId: BoardCardId) {
      const board = yield* readBoard;
      for (const descendant of board.cards) {
        if (descendant.mergeStrategy !== null || descendant.autoMergeHold === null) continue;
        const ancestors = boardCardAncestors(board, descendant);
        const at = ancestors.findIndex((ancestor) => ancestor.id === groupId);
        if (at === -1 || ancestors.slice(0, at).some((between) => between.mergeStrategy !== null)) {
          continue;
        }
        yield* clearAutoMergeHold(descendant);
        if (
          (yield* cardAutoMergeArmed(descendant)) ||
          mergeAwaitingChecks.has(String(descendant.id))
        ) {
          yield* autoMergeArmedCard(descendant.id);
        }
      }
    },
  );

  /**
   * Classify why the forge refused. A probe that failed is soft: an unreadable answer costs a
   * few retries and never produces a hard verdict.
   */
  const probeMergeRefusal = (state: BoardMergeState | null): BoardAutoMergeVerdict =>
    state === null ? UNCLASSIFIED_AUTO_MERGE_VERDICT : classifyBoardAutoMergeRefusal(state);

  // A step succeeded: the stage executor decides what runs next. `complete` advances the card;
  // a `run` plan (the review loop's next step) re-enters select-step, schedule, spawn. A
  // terminal loop outcome leaves the card put with its completions visible.
  const continueStage = Effect.fn("board-supervisor-continueStage")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
  }) {
    const { card, state } = input;
    const board = yield* readBoard;
    // T3o: what runs next, an advance above all, would lift a suspension by automation; it waits
    // for the lift, which runs it then (`continueStageHeldBySuspension`).
    const live = board.cards.find((candidate) => candidate.id === card.id);
    if (live !== undefined && isBoardCardSuspended(live)) return;
    const stage = boardStageById(board, card.stage);
    if (stage === null) return;
    // The step in `state` just settled `succeeded`; we do not re-guard on its
    // status (a fresh read may not yet reflect the settle). A genuine live-step
    // race is caught by the decider's select-step invariant, whose reject the
    // dispatch helper swallows.
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      card.stage,
      boardProjectStageConfig(board, card.projectId),
    );
    const completions = boardCardStepCompletions(board, card.id);
    yield* logReviewScope(card, state.stepId, completions);
    const model = resolveBoardStageModelSelection(
      exec.model,
      yield* fallbackModelSelectionFor(card.projectId),
    );
    const cardOverride = cardStageModelOverride(board, card);
    const completedStepIds = completions
      .filter((completion) => completion.outcome === "succeeded")
      .map((completion) => completion.stepId);
    const plan = stageExecutorFor(stage.role, exec).planNext({
      card,
      config: {
        stepId: card.stage,
        stageLabel: stage.label,
        prompt: exec.prompt,
        model,
        timeoutMs: exec.timeoutMs,
        maxAttempts: exec.maxAttempts,
        runtimeMode: exec.runtimeMode,
        cardOverride,
        execution: exec,
      },
      completions,
      // The step in `state` has just SETTLED, so nothing is in flight; its
      // round is already counted through its recorded completion. Which step
      // it was is the build executor's routing signal.
      runState: {
        round: 1,
        completedStepIds,
        liveStepId: null,
        settledStepId: state.stepId,
        ...(yield* resolveBaseDrift(card)),
      },
    });
    switch (plan.kind) {
      case "run": {
        // Only auto-execute a stage that opts in. A step that finishes after its card was dragged
        // elsewhere would otherwise plan a spurious `run` in the destination stage. Gating only the
        // `run` arm keeps a manual stage's `complete` auto-advance intact.
        if (!exec.autoExecute) return;
        // A continuation is executor-driven, never a human re-entry: inject the
        // planned prompt and honour the stage's own human-in-the-loop stance.
        const humanInLoop = resolveHumanInLoop(board, settings, card, exec);
        yield* dispatch({
          type: "board.card.select-step",
          commandId: yield* commandId("select-step"),
          cardId: card.id,
          stepId: plan.stepId,
          stepLabel: plan.stepLabel,
          stageLabel: stage.label,
          prompt: plan.prompt,
          providerInstanceId: plan.model.instanceId,
          model: plan.model.model,
          runtimeMode: plan.runtimeMode,
          ...(plan.model.options === undefined ? {} : { modelOptions: plan.model.options }),
          mode: exec.mode,
          humanInLoop,
          maxAttempts: plan.maxAttempts,
          timeoutMs: plan.timeoutMs,
          // Carry the stage entry's recovery total forward: one step-state row per card, so
          // resetting it per phase would multiply the runaway ceiling. `attempt` is not carried.
          priorRecoveries: boardStageEntryRecoveryCount(board, card.id),
          // Measured fresh when this plan starts a review round, carried
          // forward otherwise.
          baseTipAtRoundStart: yield* baseTipForPlan(card, plan.recordBaseTip),
          ...(yield* reviewRoundModeFields(card, plan)),
          createdAt: yield* nowIso,
        });
        if (exec.mode === "build") yield* provisionPlacedBuildStep(card.id);
        return;
      }
      case "complete": {
        // Only a SUCCESSFUL stage may auto-advance (for the review loop, a converged round). A
        // broken payload, a stopped loop, or a loop out of rounds with findings open leaves the
        // card put with its findings visible; a human's "Advance after this round" moves it on.
        if (plan.outcome === "succeeded") {
          yield* advanceStage({
            card,
            state,
            ...(plan.advanceToRole === undefined ? {} : { toRole: plan.advanceToRole }),
            ...(plan.advanceRegardless === true ? { regardless: true } : {}),
          });
        } else {
          // T3o: a stuck review may be the adjudicator's to settle (T3O-151); the tick covers it too.
          yield* fireDueGates([card.id]);
        }
        return;
      }
      // CI: a fix agent reported — re-run every step, or stop
      // for a human.
      case "ci-pass":
      case "ci-stop":
      case "ci-agent-done":
        yield* actOnCiPlan(card, plan, {
          fixThreadId: state.threadId,
          stageLabel: stage.label,
          exec,
        });
        return;
      case "escalate": {
        // The executor wants a human. Leave the card put (there is no live step to gate); the
        // question goes to the server log.
        yield* Effect.logWarning("board supervisor: stage executor escalated to a human", {
          cardId: card.id,
          stepId: state.stepId,
          question: plan.question,
        });
        return;
      }
    }
  });

  /**
   * Ask a SETTLED stage's executor whether an edit gave it more to run (a raised round cap),
   * and start that step. Acts only on a `run` plan: routing `complete` into `advanceStage` would
   * let any edit re-advance a graduated card. `resume` leaves base staleness unmeasured, so a
   * resume never plans a rebase-and-force-push sync the loop did not already owe.
   */
  const replanSettledStage = Effect.fn("board-supervisor-replanSettledStage")(function* (
    card: BoardCard,
    options: { readonly resume?: boolean } = {},
  ) {
    const board = yield* readBoard;
    const stage = boardStageById(board, card.stage);
    if (stage === null) return;
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      card.stage,
      boardProjectStageConfig(board, card.projectId),
    );
    // Same gate as every other spawn path: a stage the user drives by hand is
    // not started by an edit.
    if (!exec.autoExecute) return;
    // Never trample a manually adopted thread for this stage — the same guard
    // `beginStageRun` applies, and this path needs it for the same reason.
    if (hasLiveStageThread(card, card.stage)) return;
    const completions = boardCardStepCompletions(board, card.id);
    const model = resolveBoardStageModelSelection(
      exec.model,
      yield* fallbackModelSelectionFor(card.projectId),
    );
    const cardOverride = cardStageModelOverride(board, card);
    const completedStepIds = completions
      .filter((completion) => completion.outcome === "succeeded")
      .map((completion) => completion.stepId);
    const plan = stageExecutorFor(stage.role, exec).planNext({
      card,
      config: {
        stepId: card.stage,
        stageLabel: stage.label,
        prompt: exec.prompt,
        model,
        timeoutMs: exec.timeoutMs,
        maxAttempts: exec.maxAttempts,
        runtimeMode: exec.runtimeMode,
        cardOverride,
        execution: exec,
      },
      completions,
      // The stage is settled, so nothing of this card's is in flight — and no
      // step is settling right now either: this is a re-plan off a card EDIT,
      // not off a completion, so a card whose submit step succeeded long ago
      // must not be routed again by an unrelated title change.
      runState: {
        round: 1,
        completedStepIds,
        liveStepId: null,
        settledStepId: null,
        ...(yield* resolveBaseDrift(card, options.resume === true)),
      },
    });
    if (plan.kind !== "run") return;
    yield* dispatch({
      type: "board.card.select-step",
      commandId: yield* commandId("select-step"),
      cardId: card.id,
      stepId: plan.stepId,
      stepLabel: plan.stepLabel,
      stageLabel: stage.label,
      prompt: plan.prompt,
      providerInstanceId: plan.model.instanceId,
      model: plan.model.model,
      runtimeMode: plan.runtimeMode,
      ...(plan.model.options === undefined ? {} : { modelOptions: plan.model.options }),
      mode: exec.mode,
      humanInLoop: resolveHumanInLoop(board, settings, card, exec),
      maxAttempts: plan.maxAttempts,
      timeoutMs: plan.timeoutMs,
      // Carried forward as in an intra-stage continuation, so a resume spends the same stage
      // entry's recovery budget and the ceiling still applies.
      priorRecoveries: boardStageEntryRecoveryCount(board, card.id),
      // Measured fresh when this plan starts a review round, carried forward
      // otherwise.
      baseTipAtRoundStart: yield* baseTipForPlan(card, plan.recordBaseTip),
      ...(yield* reviewRoundModeFields(card, plan)),
      createdAt: yield* nowIso,
    });
    if (exec.mode === "build") yield* provisionPlacedBuildStep(card.id);
    yield* schedule();
  });

  // T3o: a step ended (T3O-86). Its card's ten-minute heavy tail starts, and its first heavy
  // step settles its grant. A plan-mode step ran in no worktree, so it changes nothing.
  const releaseSlot = (state: BoardCardStepState) =>
    Option.isSome(capacityAdmission) ? capacityAdmission.value.noteStepEnded(state) : Effect.void;

  /**
   * The one way a step reaches `awaiting-input`, releasing its slot: nothing runs while a card
   * waits on a human. Observed, not fire-and-forget: a refused park (the step moved on) must
   * not release a slot the step still holds.
   */
  const parkStepForInput = Effect.fn("board-supervisor-parkStepForInput")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
    readonly reason: BoardCardStepAwaitingReason;
  }) {
    const landed = yield* dispatchOptional({
      type: "board.card.await-step-input",
      commandId: yield* commandId("await-input"),
      cardId: input.card.id,
      stepId: input.state.stepId,
      reason: input.reason,
      createdAt: yield* nowIso,
    });
    if (!landed) return;
    // Gated on the PRE-park `slotHeld`, exactly as escalation is: the decider
    // has already set the persisted flag false, so a re-run releases nothing.
    yield* releaseSlot(input.state);
    // Let the freed slot flow to the queue within a beat rather than at the next
    // step boundary — the whole point of releasing it.
    yield* schedule();
  });

  /**
   * Resume a re-entered planning step on the thread the card kept, without resending the
   * prompt. A running turn ends on its own; an idle thread is handled as a completed turn
   * would be, so the card never shows a running step that nothing is running.
   */
  const resumeKeptPlanningThread = Effect.fn("board-supervisor-resumeKeptPlanningThread")(
    function* (input: {
      readonly card: BoardCard;
      readonly stepId: string;
      readonly threadId: ThreadId;
    }) {
      const { card, stepId, threadId } = input;
      const admitted = yield* dispatchOptional({
        type: "board.card.admit-step",
        commandId: yield* commandId("admit-kept-thread"),
        cardId: card.id,
        stepId,
        admitted: true,
        threadId,
        createdAt: yield* nowIso,
      });
      // Refused (the step moved on under us): the ordinary pass spawns for it.
      if (!admitted) return yield* schedule();
      // Back in Planning with Auto-plan on: the kept thread is
      // steered to finish unattended, never replaced.
      {
        const board = yield* readBoard;
        const current = board.cards.find((candidate) => candidate.id === card.id);
        const state = boardCardStepState(board, card.id);
        if (
          current !== undefined &&
          isBoardCardAutoPlanPending(current) &&
          state !== null &&
          state.threadId === threadId
        ) {
          const failure = yield* steerPlanningThread(
            card.id,
            state,
            boardAutoPlanInstruction(automationIn(board, current).autoSignOff.value),
          );
          if (failure !== null) {
            yield* endAutoPlan(
              card.id,
              `Auto-plan could not reach the planning thread, so nothing will be planned automatically: ${failure}`,
            );
          }
          return;
        }
      }
      const shell = yield* liveThread(threadId);
      // A thread holding a structured question is alive but waiting on the
      // human, and no turn.completed comes until they answer: park it now, as
      // handleTurnCompleted would.
      const pendingQuestion =
        shell !== undefined && shell.awaitingUserInput && shell.sessionStatus !== "error";
      if (!pendingQuestion && shell !== undefined && shell.alive) return;
      const state = boardCardStepState(yield* readBoard, card.id);
      if (state === null || state.threadId !== threadId) return;
      if (pendingQuestion) return yield* parkStepForInput({ card, state, reason: "question" });
      if (!state.humanInLoop) return yield* recoverStep({ card, state });
      yield* parkStepForInput({
        card,
        state,
        // Read the thread's last message whenever it was sent: the step row is
        // new, so its own start time would hide every message before it.
        reason: (yield* endedWithQuestion({ threadId, lastNudgeAt: null, startedAt: null }))
          ? "question"
          : "stopped",
      });
    },
  );

  /**
   * Park a live step as `paused`: stop its turn, release its slot, keep its thread and
   * worktree. Shared by a human Stop and a schedule set on a working card. Callers own the
   * status guard: a Stop also accepts `awaiting-input` and `stalled`; a schedule only `running`.
   */
  const pauseStepNow = Effect.fn("board-supervisor-pauseStepNow")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
  }) {
    const landed = yield* dispatchOptional({
      type: "board.card.pause-step",
      commandId: yield* commandId("pause-step"),
      cardId: input.card.id,
      stepId: input.state.stepId,
      createdAt: yield* nowIso,
    });
    if (!landed) return;
    // Gated on the pre-pause `slotHeld`, exactly as escalation is.
    yield* releaseSlot(input.state);
    const threadId = input.state.threadId;
    if (threadId !== null) {
      const shell = yield* liveThread(threadId);
      if (shell?.activeTurnRef != null) {
        yield* logged(
          "thread.interrupt",
          threads.interrupt({ commandId: yield* commandId("interrupt-paused"), threadId }),
        );
      }
    }
    // Let the freed slot flow to the queue within a beat rather than at the next
    // step boundary — the whole point of releasing it.
    yield* schedule();
  });

  /**
   * A human stopped a board-run step: act on the interrupt so the card says `Paused` at once.
   * The board's own interrupts are excluded. `stalled` is accepted because an escalation can win
   * the race with `turn.completed`; the re-interrupt at the end stops a nudge `recoverStep` may
   * already have sent in that race. The interrupt re-enters here, finds `paused`, and stops.
   */
  const pauseStepForHumanStop = Effect.fn("board-supervisor-pauseStepForHumanStop")(function* (
    threadId: ThreadId,
  ) {
    // The board's own interrupts (see `interruptOrphan` / `abandonedThreads`).
    if (
      orphanedThreads.has(String(threadId)) ||
      abandonedThreads.has(String(threadId)) ||
      boardInterruptedRuns.has(String(threadId)) ||
      (yield* stillOnSteeredRun(threadId))
    ) {
      return;
    }
    const board = yield* readBoard;
    const found = stepThreadCard(board, threadId);
    if (found === null || found.card.archivedAt !== null) return;
    if (isBoardTerminalStepStatus(found.state.status)) return;
    // A status with a turn to stop, or the `stalled` the reverse interleaving
    // escalated to a beat before this arrived (see above). `queued`/`pending`
    // hold no slot and have nothing running; `paused` is already there, which is
    // what terminates the re-interrupt below.
    if (
      found.state.status !== "running" &&
      found.state.status !== "awaiting-input" &&
      found.state.status !== "stalled"
    ) {
      return;
    }
    yield* pauseStepNow({ card: found.card, state: found.state });
    // A human stopping an unattended planning run turns Auto-plan off with it:
    // a machine stop leaves the toggle on, a human one does not.
    if (isBoardCardAutoPlanPending(found.card)) {
      const stage = boardStageById(board, found.card.stage);
      if (stage !== null && effectiveBoardStageRole(stage) === "plan") {
        yield* endAutoPlan(
          found.card.id,
          "You stopped the planning run, so Auto-plan is off. Resume to carry on planning with the agent.",
          { turnOff: true },
        );
      }
    }
  });

  const settleStep = Effect.fn("board-supervisor-settleStep")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
    readonly outcome: "succeeded" | "failed" | "abandoned";
  }) {
    // A fix that did not succeed must not leave the card armed (the success path consumes
    // the arm itself), or a later merge-stage step would turn it into a merge nobody asked for.
    if (input.outcome === "failed") {
      yield* disarmFailedMergeFix(input.card);
    } else if (input.outcome !== "succeeded") {
      disarmPendingMerge(input.card.id);
    }
    yield* dispatch({
      type: "board.card.settle-step",
      commandId: yield* commandId("settle-step"),
      cardId: input.card.id,
      stepId: input.state.stepId,
      outcome: input.outcome,
      createdAt: yield* nowIso,
    });
    yield* releaseSlot(input.state);
  });

  // ── Parking to retry ────────────────────────────────

  /**
   * The one way a step reaches `stalled` (except a spawn failure). Observed, like
   * `parkStepForInput`: a refused park must not release a slot the step still holds.
   */
  const parkStepForRetry = Effect.fn("board-supervisor-parkStepForRetry")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
    readonly reason: BoardCardStepStalledReason;
    readonly retryAt: string | null;
    /** Whether this park spends the retry budget. A usage-limit park does not. */
    readonly chargeBudget: boolean;
    readonly progressed: boolean;
    readonly lastError?: string | null;
  }) {
    const error = input.lastError ?? null;
    const landed = yield* dispatchOptional({
      type: "board.card.recover-step",
      commandId: yield* commandId("park-retry"),
      cardId: input.card.id,
      stepId: input.state.stepId,
      threadId: input.state.threadId,
      escalateToHuman: true,
      progressed: input.progressed,
      stalledReason: input.reason,
      chargeBudget: input.chargeBudget,
      ...(input.retryAt === null ? {} : { retryAt: input.retryAt }),
      ...(error === null ? {} : { lastError: error }),
      createdAt: yield* nowIso,
    });
    if (!landed) return false;
    // Gated on the PRE-park `slotHeld`, exactly as escalation is: the decider
    // has already set the persisted flag false, so a re-run releases nothing.
    yield* releaseSlot(input.state);
    // Let the freed slot flow to the queue within a beat. A waiting card must
    // not hold a build slot for half an hour on a three-slot board — and
    // `orderBoardQueue` ranks started-and-later-stage first, so it regains its
    // place ahead of fresh work when it wakes rather than going to the back.
    yield* schedule();
    return true;
  });

  /** A delay spread by ±60s, so a fleet of parked cards never hits one
      provider on a precise cadence. The randomness is bound here and the
      arithmetic stays pure. */
  const jittered = (delayMs: number) =>
    Effect.map(Random.next, (random) => applyBoardRetryJitter(delayMs, random));

  const isoAfter = (nowMs: number, delayMs: number) =>
    DateTime.formatIso(DateTime.makeUnsafe(nowMs + delayMs));

  /** The forge's refusal, bounded for the card aggregate. The
      text is persisted on every card-carrying event and rendered in a banner,
      and `gh` will happily print a paragraph. Trimmed to non-empty because the
      schema brands it so — a forge that said nothing still needs a reason. */
  const boundedHoldReason = (reason: string): string => {
    const trimmed = reason.trim();
    if (trimmed.length === 0) return "The forge refused the merge without saying why.";
    return trimmed.length <= MAX_AUTO_MERGE_REASON_LENGTH
      ? trimmed
      : `${trimmed.slice(0, MAX_AUTO_MERGE_REASON_LENGTH - 1).trimEnd()}…`;
  };

  /**
   * Park an unattended step stopped by a provider usage limit, without spending its retry
   * budget. Orchestration resumes the thread (`limit-resumed` un-parks it); `retryAt`, a grace
   * past the reset, is the fallback. Whichever lands first wins. Answers whether it parked: no
   * reset time, or one already past, takes the ordinary recovery ladder.
   */
  const parkForUsageLimit = Effect.fn("board-supervisor-parkForUsageLimit")(function* (found: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
  }) {
    const threadId = found.state.threadId;
    if (threadId === null) return false;
    // A read failure answers "no limit", leaving recovery as it was. A thread
    // on a worker the board can't reach fails instead: unknown
    // is no answer, and reading it as "no limit" would recover a limited turn.
    const thread = yield* threads.threadState(threadId).pipe(Effect.orElseSucceed(() => null));
    if (thread === UNKNOWN_THREAD_STATE) {
      return yield* new ThreadReadError({
        operation: "threadState",
        detail: `Thread ${threadId} is on a worker the board cannot reach.`,
      });
    }
    const limit = thread?.usageLimit ?? null;
    const resetMs = limit?.resetAt == null ? Number.NaN : Date.parse(limit.resetAt);
    if (limit === null || !Number.isFinite(resetMs)) return false;
    // A reset already behind us has nothing to wait for either. Parked, it
    // would be due at once, v2 refuses to arm an expired window, and each wake
    // would hit the same stale limit and re-park free of charge, forever.
    if (resetMs <= (yield* clockNowMs)) return false;
    const message = limit.message?.trim() ?? "";
    const landed = yield* parkStepForRetry({
      card: found.card,
      state: found.state,
      reason: "usage-limit",
      retryAt: isoAfter(resetMs, yield* jittered(USAGE_LIMIT_RESUME_GRACE_MS)),
      chargeBudget: false,
      progressed: false,
      lastError: message.length > 0 ? message : "The provider's usage limit was reached.",
    });
    if (!landed) return true;
    yield* optional(
      "thread.metadata.update",
      threads.armLimitRecovery({ commandId: yield* commandId("limit-arm"), threadId }),
    );
    return true;
  });

  /** Land a step `stalled` for a human: recovery gave up. Shared by the
      ladder (`recoverStep`) and the background-wait check-ins, so a
      wait that exhausts the budget ends exactly the way a stall does. */
  const escalateStep = Effect.fn("board-supervisor-escalateStep")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
    readonly progressed: boolean;
  }) {
    // Escalation lands `stalled`, which never reaches `settleStep`'s disarm. The human's next
    // move must be an explicit Merge click, so disarm here.
    yield* disarmFailedMergeFix(input.card);
    yield* dispatch({
      type: "board.card.recover-step",
      commandId: yield* commandId("recover-step"),
      cardId: input.card.id,
      stepId: input.state.stepId,
      threadId: input.state.threadId,
      escalateToHuman: true,
      progressed: input.progressed,
      // The loud reading of `stalled`: recovery gave up, and
      // there is no time at which it will try again.
      stalledReason: "gave-up",
      createdAt: yield* nowIso,
    });
    // Release the held slot exactly once, riding the existing machinery:
    // the pre-escalation state's `slotHeld` gates the release, and the decider
    // has set the persisted `slotHeld` to false, so a re-run releases nothing.
    yield* releaseSlot(input.state);
    yield* schedule();
  });

  const recoverStep = Effect.fn("board-supervisor-recoverStep")(function* (input: {
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
    readonly fromSweep?: boolean;
  }) {
    // A reopened Auto-plan handover still owed is the nudge, and spends no budget.
    const delivered = yield* deliverReopenedAutoPlan(input.card, input.state, {
      idleOnly: input.fromSweep === true,
    });
    if (delivered) return;
    // Resolve the two things the pure decision needs but must not read itself:
    // the progress signal (git/activity) and the stage-entry recovery
    // total and its ceiling (settings). `recoveryDecision` stays pure.
    const board = yield* readBoard;
    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      input.card.stage,
      boardProjectStageConfig(board, input.card.projectId),
    );
    const progressedSinceLastNudge = yield* resolveProgressedSinceLastNudge(
      input.state,
      input.card,
    );
    const stageEntryRecoveries = boardStageEntryRecoveryCount(board, input.card.id);
    const decision = recoveryDecision({
      stepState: input.state,
      progressedSinceLastNudge,
      stageEntryRecoveries,
      // The settings key keeps its older name; the pure function's
      // parameter says what it actually bounds.
      maxRecoveriesPerStageEntry: exec.maxInvocationsPerStageEntry,
      endedWithQuestion: yield* endedWithQuestion(input.state),
    });

    // Recovery gives up: ask the human, landing the step `stalled` and releasing its slot. Do
    // NOT drive the agent: another turn would re-arm death detection and re-escalate every turn.
    if (decision.kind === "escalate") {
      // The card's `stalled` badge is the human-facing signal; the question goes to the log.
      yield* Effect.logWarning("board supervisor: recovery escalated to a human", {
        cardId: input.card.id,
        stepId: input.state.stepId,
        stallCount: decision.stallCount,
        question: decision.question,
      });
      yield* escalateStep({
        card: input.card,
        state: input.state,
        progressed: progressedSinceLastNudge,
      });
      return;
    }

    // Every nudge is backed off: the ladder is charged here, at the stop, and the step parks
    // `waiting-retry` with a `retryAt` and no slot until the retry sweep requeues it. So the
    // "can this recovery act at all" test (thread gone, no way to respawn) runs first, because
    // the park is what spends the budget.
    const gone = yield* threadGone(input.state.threadId);
    const canRespawn = yield* Effect.gen(function* () {
      if (input.state.mode === "build") return input.card.worktree?.path != null;
      const model = yield* readModel;
      return projectCwd(model, input.card) !== null;
    });
    if (gone && !canRespawn) {
      yield* Effect.logWarning(
        "board supervisor: cannot recover step: no thread and cannot respawn",
        { cardId: input.card.id, stepId: input.state.stepId },
      );
      return;
    }
    const delayMs = yield* jittered(boardRetryDelayMs(decision.stallCount - 1));
    const nowMs = yield* clockNowMs;
    yield* parkStepForRetry({
      card: input.card,
      state: input.state,
      reason: "waiting-retry",
      retryAt: isoAfter(nowMs, delayMs),
      chargeBudget: true,
      progressed: progressedSinceLastNudge,
    });
  });

  /** T3o: `BoardCardPullRequest.closedAt` from a forge answer —
      when it stopped being open, keyed only on a non-open pull request. */
  const boardClosedAtOf = (found: {
    readonly state: BoardCardPullRequest["state"];
    readonly mergedAt?: string | null | undefined;
    readonly closedAt?: string | null | undefined;
  }): { readonly closedAt?: string | null } =>
    found.state === "open" ? {} : { closedAt: found.mergedAt ?? found.closedAt ?? null };

  /** T3o: the card's link, as the refresh RPC reports it. */
  const boardRefreshOutcomeOf = (
    pullRequest: BoardCardPullRequest | null,
  ): BoardRefreshCardPullRequestResult =>
    pullRequest === null ? { outcome: "none" } : { outcome: "linked", number: pullRequest.number };

  /**
   * Re-resolve the card's pull request from the forge and record it if it moved. No periodic
   * sweep: lookup cost grows with branches asked about. A merged PR (once titled) or no branch
   * costs no lookup. A lookup failure records nothing, so a rate limit never blanks the badge.
   */
  const refreshCardPullRequestLink = Effect.fn("board-supervisor-refreshCardPullRequestLink")(
    function* (
      card: BoardCard,
      /** T3o: a human's "Check again" bypasses the lookup cache and
          its failure backoff. Every automatic caller omits it and keeps the
          cheap cached path. */
      options?: { readonly force?: boolean },
    ) {
      const worktree = card.worktree;
      // A reclaimed worktree keeps its branch name (reclaim nulls `path`) and can still be
      // merged, so fall back to the project root rather than freeze the card's link.
      const recorded = card.pullRequest;
      // Linked PRs and merged ones still missing a title (or `closedAt`) are looked up by NUMBER:
      // Done may have deleted the branch, and a link may name another branch's PR. Only a
      // still-merged same-number answer updates a merged link. A merged link adopted from a reused
      // branch that closed before the card existed goes to the branch lookup to be replaced.
      const linked = recorded?.linked === true;
      // The pull request the card holds but never owned, once known.
      let disowned: number | null =
        recorded !== null && !linked && boardPullRequestPredatesCard(recorded, card.createdAt)
          ? recorded.number
          : null;
      if (
        recorded !== null &&
        disowned === null &&
        (linked || isBoardCardPullRequestTerminal(recorded))
      ) {
        if (
          isBoardCardPullRequestTerminal(recorded) &&
          recorded.title !== null &&
          (linked || recorded.closedAt !== undefined)
        ) {
          return boardRefreshOutcomeOf(recorded);
        }
        // Only a human's "Check again" forces past the PR read cache; every
        // automatic trigger takes the cached read, so a burst of triggers
        // costs one forge call per cache window. Failures are not cached, so
        // a forge that keeps failing is asked again on the next trigger.
        const found = yield* (yield* workspaceFor(card))
          .getPullRequest({
            number: recorded.number,
            force: options?.force === true,
          })
          .pipe(
            Effect.catch((error) =>
              Effect.logDebug("board supervisor: pull request lookup failed; keeping last known", {
                cardId: card.id,
                number: recorded.number,
                detail: error.detail,
              }).pipe(Effect.as({ failure: error.detail } as const)),
            ),
            Effect.catchCause((cause) =>
              Effect.logDebug("board supervisor: pull request lookup died; keeping last known", {
                cardId: card.id,
                number: recorded.number,
                cause: Cause.pretty(cause),
              }).pipe(
                Effect.as({ failure: "The pull request lookup failed unexpectedly." } as const),
              ),
            ),
          );
        if ("failure" in found) {
          return { outcome: "lookup-failed", detail: found.failure } as const;
        }
        const current = (yield* readCard(card.id)) ?? card;
        const currentLink = current.pullRequest;
        // The answer applies only to the link it was asked about, still held
        // the same way; and a merged link only ever takes a still-merged
        // answer (the backfill), for the reason given above.
        if (
          currentLink === null ||
          found.number !== currentLink.number ||
          (currentLink.linked === true) !== linked ||
          (isBoardCardPullRequestTerminal(currentLink) ? found.state !== "merged" : !linked)
        ) {
          return boardRefreshOutcomeOf(currentLink);
        }
        const next = {
          number: found.number,
          url: found.url,
          state: found.state,
          title: found.title,
          headBranch: found.headRef,
          baseRef: found.baseRef,
          ...(found.isDraft === true ? { isDraft: true } : {}),
          ...(linked ? { linked: true } : {}),
          ...boardClosedAtOf(found),
          checkedAt: yield* nowIso,
        } satisfies BoardCardPullRequest;
        if (!boardCardPullRequestsEqual(currentLink, next)) {
          yield* dispatchOptional({
            type: "board.card.record-pull-request",
            commandId: yield* commandId("record-pr"),
            cardId: card.id,
            pullRequest: next,
            createdAt: yield* nowIso,
          });
        }
        if (linked || !boardPullRequestPredatesCard(next, card.createdAt)) {
          return boardRefreshOutcomeOf(next);
        }
        disowned = next.number;
      }

      if (worktree === null) {
        if (disowned === null) return { outcome: "no-branch" } as const;
        // No branch to find the card's own on, so the earlier card's link is
        // cleared rather than left pointing View PR at it — unless another
        // refresh has replaced it meanwhile.
        const held = (yield* readCard(card.id))?.pullRequest ?? null;
        if (held !== null && held.number === disowned && held.linked !== true) {
          yield* dispatchOptional({
            type: "board.card.record-pull-request",
            commandId: yield* commandId("record-pr"),
            cardId: card.id,
            pullRequest: null,
            createdAt: yield* nowIso,
          });
          return { outcome: "no-branch" } as const;
        }
        return boardRefreshOutcomeOf(held);
      }

      const workspace = yield* workspaceFor(card);
      if (worktree.path === null && workspace.checkoutPath === null) {
        return { outcome: "no-branch" } as const;
      }

      // A failure carries the forge's words out: "there is none" and "could not look" are
      // different answers. Neither branch below records anything.
      const lookUpByBranch = (force: boolean) =>
        workspace
          .pullRequestByBranch({ branch: worktree.branch, worktreePath: worktree.path, force })
          .pipe(
            Effect.catch((error) =>
              Effect.logDebug("board supervisor: pull request lookup failed; keeping last known", {
                cardId: card.id,
                branch: worktree.branch,
                detail: error.detail,
              }).pipe(Effect.as({ failure: error.detail } as const)),
            ),
            Effect.catchCause((cause) =>
              Effect.logDebug("board supervisor: pull request lookup died; keeping last known", {
                cardId: card.id,
                branch: worktree.branch,
                cause: Cause.pretty(cause),
              }).pipe(
                Effect.as({ failure: "The pull request lookup failed unexpectedly." } as const),
              ),
            ),
          );
      let found = yield* lookUpByBranch(options?.force === true);
      if (found === null && options?.force !== true) {
        // An unrecognised host's empty answer stays cached for minutes after it recovers, so a
        // cached none never clears an open link: ask the forge first (T3O-148).
        const held = ((yield* readCard(card.id)) ?? card).pullRequest;
        if (held !== null && held.state === "open" && held.linked !== true) {
          found = yield* lookUpByBranch(true);
        }
      }
      if (found !== null && "failure" in found) {
        return { outcome: "lookup-failed", detail: found.failure } as const;
      }

      // T3o: a pull request that closed before the card existed is
      // an earlier card's on the same branch name — the lookup falls back to
      // the newest pull request on the branch when none is open — so it is
      // no pull request at all for this card.
      const next =
        found === null ||
        boardPullRequestPredatesCard(
          { state: found.state, ...boardClosedAtOf(found) },
          card.createdAt,
        )
          ? null
          : ({
              number: found.number,
              url: found.url,
              state: found.state,
              title: found.title,
              headBranch: found.headRef,
              baseRef: found.baseRef,
              ...(found.isDraft === true ? { isDraft: true } : {}),
              ...boardClosedAtOf(found),
              checkedAt: yield* nowIso,
            } satisfies BoardCardPullRequest);

      // Re-read after the forge round trip: concurrent triggers may have recorded a newer state,
      // and the guards below compare against what the card holds now.
      const current = (yield* readCard(card.id)) ?? card;

      // A branch lookup never unlinks or demotes a merged link: Done may have deleted the branch,
      // and a same-number open or closed answer may predate the merge. Except a link the card
      // never owned.
      const currentDisowned =
        current.pullRequest !== null &&
        current.pullRequest.linked !== true &&
        (current.pullRequest.number === disowned ||
          boardPullRequestPredatesCard(current.pullRequest, card.createdAt));
      if (
        isBoardCardPullRequestTerminal(current.pullRequest) &&
        current.pullRequest !== null &&
        !currentDisowned &&
        (next === null || next.number !== current.pullRequest.number || next.state !== "merged")
      ) {
        return boardRefreshOutcomeOf(current.pullRequest);
      }

      // A PR at or below the floor belongs to a finished round. The decider refuses it too; this
      // keeps a second-round card from a rejected dispatch on every lookup. `open` and the current
      // link are exempt, as in the decider.
      const isCurrentLink =
        next !== null && current.pullRequest !== null && current.pullRequest.number === next.number;
      if (
        next !== null &&
        !isCurrentLink &&
        next.state !== "open" &&
        current.pullRequestFloor !== null &&
        next.number <= current.pullRequestFloor
      ) {
        // Logged rather than dropped in silence. A card that keeps resolving a
        // retired pull request and never adopting one shows no pull request at
        // all, and without this there is nothing anywhere that says why.
        yield* Effect.logDebug("board supervisor: pull request below the card's round floor", {
          cardId: card.id,
          number: next.number,
          state: next.state,
          floor: current.pullRequestFloor,
        });
        // T3o: the card's OWN link is the answer, not the retired
        // round's number this lookup happened to resolve.
        return boardRefreshOutcomeOf(current.pullRequest);
      }
      // Skip a no-op without a rejected dispatch. Overlapping refreshes can still both pass this,
      // which is why the dispatch below tolerates the refusal.
      if (boardCardPullRequestsEqual(current.pullRequest, next)) return boardRefreshOutcomeOf(next);

      yield* dispatchOptional({
        type: "board.card.record-pull-request",
        commandId: yield* commandId("record-pr"),
        cardId: card.id,
        pullRequest: next,
        createdAt: yield* nowIso,
      });
      return boardRefreshOutcomeOf(next);
    },
  );

  /**
   * Refresh the card's pull request, then settle it if a merged PR sits in Done. Hung off the
   * refresh because "in Done" and "merged" arrive in either order and only the second can act
   * on the pair; every refresh trigger doubles as a settle trigger. Nothing here polls.
   */
  const refreshCardPullRequest = Effect.fn("board-supervisor-refreshCardPullRequest")(function* (
    card: BoardCard,
    /**
     * The post-move stage, passed only by `handleCardMoved` because the read model may lag the
     * move. Every other caller gets the card's re-read stage, which is fresher than anything
     * they read earlier.
     */
    movedToStage?: BoardCard["stage"],
    /**
     * `force` bypasses the lookup cache ("Check again"). `deferSettle` hands the settle to
     * `cardCleanupWorker`: its reclaim fetches from the remote, and the serialised worker must
     * not wait on the network.
     */
    options?: { readonly force?: boolean; readonly deferSettle?: boolean },
  ) {
    const outcome = yield* refreshCardPullRequestLink(card, options);
    // Re-read for the pull request the refresh may have just recorded.
    const refreshed = yield* readCard(card.id);
    if (refreshed === null) return outcome;
    const settling = movedToStage === undefined ? refreshed : { ...refreshed, stage: movedToStage };
    if (options?.deferSettle === true) {
      yield* cardCleanupWorker.enqueue({
        kind: "settle",
        card: settling,
        arrived: movedToStage !== undefined,
      });
    } else {
      yield* settleCardAtDone(settling);
    }
    return outcome;
  });

  /**
   * Resolve a pull request to link to a card in `projectId`, forced. Refuses one not on the
   * project's repository or unknown to the forge, in words fit to show; another repository's
   * name is read by number and linked only if the forge returns it under that name (a rename).
   * Records nothing, so a caller can check it before the card exists.
   */
  const resolvePullRequestLink = Effect.fn("board-supervisor-resolvePullRequestLink")(function* (
    workspace: BoardCardWorkspace,
    target: BoardCardPullRequestTarget,
  ) {
    // T3o: the board's repository — `origin` — not the project
    // identity, which in a fork names upstream.
    const repository = yield* workspace
      .pullRequestRepository({})
      .pipe(Effect.orElseSucceed(() => null));
    const resolved = resolveCardPullRequestTarget(target, repository);
    // T3o (T3O-119): another repository's name may be this one's since a rename; the forge decides.
    if ("refused" in resolved && resolved.reason !== "other-repository") {
      return { outcome: "refused", detail: resolved.refused } as const;
    }
    const found = yield* workspace.getPullRequest({ number: resolved.number, force: true }).pipe(
      Effect.map((summary) => ({ summary }) as const),
      Effect.catch((error) => Effect.succeed({ failure: error.detail } as const)),
      Effect.catchCause(() =>
        Effect.succeed({ failure: "the lookup failed unexpectedly." } as const),
      ),
    );
    if ("refused" in resolved) {
      if ("failure" in found) {
        return {
          outcome: "refused",
          detail: `${resolved.refused} Could not check whether this card's repository was renamed to it: ${found.failure}`,
        } as const;
      }
      if (!confirmsRenamedRepositoryTarget(resolved, found.summary.url)) {
        return { outcome: "refused", detail: resolved.refused } as const;
      }
    }
    if ("failure" in found) {
      return {
        outcome: "refused",
        detail: `Could not find pull request #${resolved.number}: ${found.failure}`,
      } as const;
    }
    const summary = found.summary;
    const pullRequest = {
      number: summary.number,
      url: summary.url,
      state: summary.state,
      title: summary.title,
      headBranch: summary.headRef,
      baseRef: summary.baseRef,
      ...(summary.isDraft === true ? { isDraft: true } : {}),
      linked: true,
      checkedAt: yield* nowIso,
    } satisfies BoardCardPullRequest;
    return { outcome: "resolved", pullRequest } as const;
  });

  /**
   * Link a pull request to a card, or clear the link. `resolved` skips the lookup. The card
   * is then settled like after any refresh.
   */
  const linkPullRequest = Effect.fn("board-supervisor-linkPullRequest")(function* (
    cardId: BoardCardId,
    target: BoardCardPullRequestTarget | null,
    options?: { readonly resolved?: BoardCardPullRequest; readonly commandId?: CommandId },
  ) {
    const card = yield* readCard(cardId);
    if (card === null) return { outcome: "unknown-card" } as const;
    if (target === null && card.pullRequest?.linked !== true) return { outcome: "none" } as const;
    let pullRequest: BoardCardPullRequest | null = null;
    if (target !== null) {
      if (options?.resolved !== undefined) {
        pullRequest = options.resolved;
      } else {
        const resolution = yield* resolvePullRequestLink(yield* workspaceFor(card), target);
        if (resolution.outcome === "refused") return resolution;
        pullRequest = resolution.pullRequest;
      }
      // Relinking what the card already holds is success, not a refusal.
      if (boardCardPullRequestsEqual(card.pullRequest, pullRequest)) {
        return { outcome: "linked", number: pullRequest.number } as const;
      }
    }
    const refusal = yield* dispatchRefusal({
      type: "board.card.set-linked-pull-request",
      commandId: options?.commandId ?? (yield* commandId("link-pr")),
      cardId,
      pullRequest,
      createdAt: yield* nowIso,
    });
    if (refusal !== null) return { outcome: "refused", detail: refusal } as const;
    const fresh = yield* readCard(cardId);
    if (fresh !== null) yield* settleCardAtDone(fresh);
    return pullRequest === null
      ? ({ outcome: "unlinked" } as const)
      : ({ outcome: "linked", number: pullRequest.number } as const);
  });

  /** The card as the read model currently has it, or null if it is gone. */
  const readCard = Effect.fn("board-supervisor-readCard")(function* (cardId: BoardCardId) {
    const board = yield* readBoard;
    return board.cards.find((candidate) => candidate.id === cardId) ?? null;
  });

  /** Whether the merge stage's `deleteBranchOnDone` is on for the card's project. */
  const deleteBranchOnDoneEnabled = Effect.fn("board-supervisor-deleteBranchOnDoneEnabled")(
    function* (card: BoardCard) {
      const settings = yield* boardSettings;
      const board = yield* readBoard;
      const mergeStage = boardStageWithRole(board, "merge");
      if (mergeStage === null) return false;
      const exec = resolveBoardStageExecution(
        settings,
        mergeStage.stageId,
        boardProjectStageConfig(board, card.projectId),
      );
      return isBoardMergeStageExecution(exec) && exec.deleteBranchOnDone;
    },
  );

  /**
   * Delete a card's branch on arrival at Done when its PR is merged and `deleteBranchOnDone`
   * is on. Runs after a refresh, against what the forge says now. Best-effort: a failure is
   * reported on the card and never blocks the move to Done.
   */
  const cleanupBranchOnDone = Effect.fn("board-supervisor-cleanupBranchOnDone")(function* (
    card: BoardCard,
  ) {
    const worktree = card.worktree;
    if (worktree === null) return;
    if (card.pullRequest === null || card.pullRequest.state !== "merged") return;
    // T3o: an earlier card's merge on a reused branch name.
    if (
      card.pullRequest.linked !== true &&
      boardPullRequestPredatesCard(card.pullRequest, card.createdAt)
    ) {
      return;
    }
    if (!(yield* deleteBranchOnDoneEnabled(card))) return;

    const workspace = yield* workspaceFor(card);
    if (workspace.checkoutPath === null) return;

    // A linked pull request can live on another branch (a stack
    // layer). Its merge says nothing about the card's own branch, which may
    // hold pushed commits that exist nowhere else.
    if (card.pullRequest.headBranch !== worktree.branch) {
      yield* dispatch({
        type: "board.card.record-note",
        commandId: yield* commandId("branch-cleanup"),
        cardId: card.id,
        kind: "card-branch-kept",
        detail: `Kept branch ${worktree.branch}: the merged pull request #${card.pullRequest.number} is on ${card.pullRequest.headBranch}, not this branch`,
        createdAt: yield* nowIso,
      });
      return;
    }

    const result = yield* workspace.deleteCardBranch({ branch: worktree.branch }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: branch cleanup failed", {
          cardId: card.id,
          branch: worktree.branch,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as(null)),
      ),
    );
    if (result === null) return;
    // Report it on the card: deleting a branch is irreversible, and a partial cleanup is a
    // real outcome when `worktreeAtDone` is `keep`.
    const deleted = [
      ...(result.remoteDeleted ? ["remote"] : []),
      ...(result.localDeleted ? ["local"] : []),
    ];
    const detail =
      deleted.length === 0
        ? `Kept branch ${worktree.branch}${result.skippedReason === null ? "" : `: ${result.skippedReason}`}`
        : `Deleted ${deleted.join(" and ")} branch ${worktree.branch}${
            result.skippedReason === null ? "" : `: ${result.skippedReason}`
          }`;
    yield* dispatch({
      type: "board.card.record-note",
      commandId: yield* commandId("branch-cleanup"),
      cardId: card.id,
      kind: "card-branch-deleted",
      detail,
      createdAt: yield* nowIso,
    });
  });

  /**
   * Cards whose reclaim is running now, so concurrent reclaims never race to remove the same
   * checkout. The test and the add are synchronous, so no yield separates them.
   */
  const reclaimingCards = new Set<string>();

  /**
   * Whether `card` is still finished with the checkout at `path`, read fresh: same checkout
   * still `ready`, and archived or in the same round with no live step. Not the stage: the
   * read model can lag a move. A failed read answers no; keeping a worktree is the safe side.
   */
  const cardStillFinished = Effect.fn("board-supervisor-cardStillFinished")(
    function* (card: BoardCard, path: string) {
      const board = yield* readBoard;
      const current = board.cards.find((candidate) => candidate.id === card.id);
      if (current === undefined || current.worktree?.status !== "ready") return false;
      if (current.worktree.path !== path) return false;
      if (current.archivedAt !== null) return true;
      if (boardCardRound(current) !== boardCardRound(card)) return false;
      const state = boardCardStepState(board, current.id);
      return state === null || isBoardTerminalStepStatus(state.status);
    },
    Effect.orElseSucceed(() => false),
  );

  /** T3o (T3O-123): the machine a card's worktree is on, for activity that names it. */
  const machineOf = Effect.fn("board-supervisor-machineOf")(function* (
    workspace: BoardCardWorkspace,
  ) {
    if (workspace.workerId === BOARD_LOCAL_WORKER_ID) return boardCiHostName();
    const board = yield* readBoard;
    return (
      (board.workers ?? []).find((worker) => worker.id === workspace.workerId)?.label ??
      String(workspace.workerId)
    );
  });

  const recordWorktreeCleanup = Effect.fn("board-supervisor-recordWorktreeCleanup")(function* (
    cardId: BoardCardId,
    detail: string,
  ) {
    yield* dispatchOptional({
      type: "board.card.record-note",
      commandId: yield* commandId("worktree-cleanup"),
      cardId,
      kind: "card-worktree-cleanup",
      detail,
      createdAt: yield* nowIso,
    });
  });

  /**
   * T3o (T3O-123): strip the files git ignores from a finished card's kept worktree. `finish`
   * (Done, archive, cancel, Check again) strips once; `sweep` strips only a worktree marked as
   * owed one (by its setup, or a strip a foreign process held back), so worktrees kept before
   * this existed are never stripped on upgrade.
   */
  const stripKeptWorktree = Effect.fn("board-supervisor-stripKeptWorktree")(function* (
    card: BoardCard,
    workspace: BoardCardWorkspace,
    worktreePath: string,
    trigger: "finish" | "sweep",
    stillWanted: Effect.Effect<boolean>,
  ) {
    // The strip stops the card's terminals and sessions: a card put back to work since its
    // caller judged it finished must not lose them.
    if (!(yield* stillWanted)) return;
    const result = yield* workspace
      .stripWorktree({ worktreePath, onlyIfPending: trigger === "sweep" })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("board supervisor: kept worktree strip failed", {
            cardId: card.id,
            error: error.message,
          }).pipe(
            Effect.as({
              outcome: "failed" as const,
              detail: error._tag === "BoardWorkerGitError" ? error.detail : error.message,
            }),
          ),
        ),
      );
    if (result.outcome === "stripped") {
      yield* recordWorktreeCleanup(
        card.id,
        `Removed ${formatBoardBytes(result.freedBytes)} of ignored files from the kept worktree`,
      );
    } else if (result.outcome === "pending" && trigger === "finish") {
      yield* recordWorktreeCleanup(
        card.id,
        `Left the kept worktree's ignored files for now: ${result.reason}. The board retries once it has stopped`,
      );
    } else if (result.outcome === "failed" && trigger === "finish") {
      const machine = yield* machineOf(workspace);
      yield* recordWorktreeCleanup(
        card.id,
        `Couldn't remove the kept worktree's ignored files on ${machine}: ${result.detail}`,
      );
    }
  });

  /**
   * T3o: a card that finishes (Done, archive, cancel, Check again) leaves nothing running in
   * its worktree, whatever `worktreeAtDone` then does with it. Best-effort: a removal kills
   * what is left anyway, and an older worker without the method only logs.
   */
  const stopFinishedCardProcesses = Effect.fn("board-supervisor-stopFinishedCardProcesses")(
    function* (
      card: BoardCard,
      workspace: BoardCardWorkspace,
      worktreePath: string,
      stillWanted: Effect.Effect<boolean>,
    ) {
      if (!(yield* stillWanted)) return;
      const result = yield* workspace.stopWorktreeProcesses({ worktreePath }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: stopping a finished card's processes failed", {
            cardId: card.id,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(null)),
        ),
      );
      if (result === null || result.stopped === null) return;
      const machine = yield* machineOf(workspace);
      yield* recordWorktreeCleanup(
        card.id,
        result.left === null
          ? `Stopped what was still running in the worktree on ${machine}: ${result.stopped}`
          : `Stopped what was still running in the worktree on ${machine}: ${result.stopped}; ${result.left} survived even a kill`,
      );
    },
  );

  /**
   * T3o (T3O-123): the `remove` mode always removes, snapshotting uncommitted work or unpushed
   * commits first when it can. `fallback` hands the worktree to the safety rule: a folder already
   * gone (null) to tidy, or a forced removal that was blocked (its reason), which keeps it. null
   * is abandoned; `failed` is the worker out of reach.
   */
  const removeFinishedWorktree = Effect.fn("board-supervisor-removeFinishedWorktree")(function* (
    card: BoardCard,
    workspace: BoardCardWorkspace,
    worktree: { readonly path: string; readonly branch: string },
    stillWanted: Effect.Effect<boolean>,
    options?: {
      /** T3o: never remove unsaved work (T3O-159): a snapshot that can't hold it all hands the
          worktree to the safety rule instead of forcing it out. */
      readonly requireSaved?: boolean;
    },
  ) {
    const requireSaved = options?.requireSaved === true;
    const gone = yield* workspace
      .goneWorktreePath({ worktreePath: worktree.path, branch: worktree.branch })
      .pipe(Effect.orElseSucceed(() => ({ path: null })));
    // A folder already gone is the safety rule's to tidy: it only loses git's record.
    if (gone.path !== null) return { fallback: null } as const;
    if (!(yield* stillWanted)) return null;
    const snapshot = yield* workspace
      .snapshotWorktree({ worktreePath: worktree.path, cardKey: card.key })
      .pipe(Effect.result);
    const machine = yield* machineOf(workspace);
    // Said only once the worktree is gone: an abandoned or failed removal retries, and would
    // otherwise repeat a note about a removal that never happened.
    let unsaved: string | null = null;
    const noteSaved = (ref: string, saved: string) =>
      recordWorktreeCleanup(
        card.id,
        `Saved ${saved} to ${ref} in ${workspace.checkoutPath ?? "the project checkout"} on ${machine}, kept for ${BOARD_DISCARDED_REF_MAX_AGE_DAYS} days. Restore it there with git checkout -b <name> ${ref}`,
      );
    if (Result.isFailure(snapshot)) {
      if (snapshot.failure._tag === "WorkerUnavailable") return "failed" as const;
      if (requireSaved) {
        return {
          fallback: `Uncommitted changes could not be saved: ${snapshot.failure.detail}`,
        } as const;
      }
      unsaved = `Removed the worktree on ${machine} without saving any uncommitted work or unpushed commits in it, which couldn't be checked or saved: ${snapshot.failure.detail}`;
    } else if (
      snapshot.success.outcome === "over-cap" ||
      snapshot.success.outcome === "nested-repository"
    ) {
      const { commits } = snapshot.success;
      if (commits !== undefined && commits.reused !== true) {
        yield* noteSaved(commits.ref, "the worktree's unpushed commits");
      }
      const why =
        snapshot.success.outcome === "over-cap"
          ? ` (${formatBoardBytes(snapshot.success.bytes)}), which are over the ${formatBoardBytes(BOARD_WORKTREE_SNAPSHOT_CAP_BYTES)} snapshot cap`
          : `, since ${snapshot.success.path} is a nested repository or submodule with changes, which a snapshot can't hold`;
      if (requireSaved) {
        return { fallback: `Uncommitted changes could not be saved${why}` } as const;
      }
      unsaved = `Removed the worktree on ${machine} without saving its uncommitted changes${why}`;
    } else if (snapshot.success.outcome === "snapshotted" && snapshot.success.reused !== true) {
      yield* noteSaved(
        snapshot.success.ref,
        snapshot.success.commitsOnly === true
          ? "the worktree's unpushed commits"
          : "the worktree's uncommitted work, and the commits under it,",
      );
    }
    if (!(yield* stillWanted)) return null;
    const retired = yield* workspace
      .retireWorktree({ worktreePath: worktree.path, kind: "forced", verifiedClean: false })
      .pipe(
        Effect.map((value) => ({ value })),
        Effect.catchTags({ WorkerUnavailable: () => Effect.succeed("failed" as const) }),
      );
    if (retired === "failed") return "failed" as const;
    if (retired.value === null) return null;
    if (retired.value.outcome === "blocked") {
      return { fallback: retired.value.reason } as const;
    }
    if (unsaved !== null) yield* recordWorktreeCleanup(card.id, unsaved);
    return { removed: { hookWarning: retired.value.hookWarning } } as const;
  });

  /**
   * Give a finished card's worktree back as `worktreeAtDone` says, cancelled work included. A
   * worktree that stays is stripped. A repeated refusal dispatches nothing; `stillWanted` is
   * re-asked before removal.
   */
  const reclaimCardWorktree = Effect.fn("board-supervisor-reclaimCardWorktree")(function* (
    card: BoardCard,
    fetchedBases?: Set<string>,
    options?: {
      /** `finish` when the card just finished (or Check again); else a sweep's re-probe. */
      readonly trigger?: "finish" | "sweep";
    },
  ) {
    const worktree = card.worktree;
    if (worktree === null || worktree.status !== "ready" || worktree.path === null) return null;
    const workspace = yield* workspaceFor(card);
    if (workspace.checkoutPath === null) {
      // A failure, not a quiet skip: the card IS finished, and Check again
      // must not answer that it isn't.
      yield* Effect.logWarning("board supervisor: worktree reclaim has no project checkout", {
        cardId: card.id,
      });
      return { outcome: "failed" } satisfies BoardCardReclaimAttempt;
    }
    const trigger = options?.trigger ?? "sweep";
    // T3o: an eliminated card's worktree is removed whatever the setting says, but only once its
    // work is saved; every later pass asks the same, so it never falls back to a forced remove
    // (T3O-159). An unarchived card has lost the marker, and follows the setting again.
    const eliminated = worktree.removal === "eliminate" && card.archivedAt !== null;
    const mode = eliminated ? "remove" : (yield* boardSettings).lifecycle.worktreeAtDone;
    const key = String(card.id);
    if (reclaimingCards.has(key)) return { outcome: "busy" } satisfies BoardCardReclaimAttempt;
    // Claimed before the first yield: a sweep or Check again arriving mid-stop answers busy.
    reclaimingCards.add(key);
    const stillWanted = cardStillFinished(card, worktree.path);
    if (trigger === "finish") {
      yield* stopFinishedCardProcesses(card, workspace, worktree.path, stillWanted).pipe(
        Effect.onError(() => Effect.sync(() => reclaimingCards.delete(key))),
      );
    }
    if (mode === "keep") {
      yield* stripKeptWorktree(card, workspace, worktree.path, trigger, stillWanted).pipe(
        Effect.ensuring(Effect.sync(() => reclaimingCards.delete(key))),
      );
      return { outcome: "kept-by-setting" } satisfies BoardCardReclaimAttempt;
    }
    const forced =
      mode === "remove"
        ? yield* removeFinishedWorktree(
            card,
            workspace,
            { path: worktree.path, branch: worktree.branch },
            stillWanted,
            { requireSaved: eliminated },
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("board supervisor: worktree removal failed", {
                cardId: card.id,
                cause: Cause.pretty(cause),
              }).pipe(Effect.as("failed" as const)),
            ),
            Effect.tapCause(() => Effect.sync(() => reclaimingCards.delete(key))),
          )
        : { fallback: null };
    if (forced === null || forced === "failed") {
      reclaimingCards.delete(key);
      return forced === null ? null : ({ outcome: "failed" } satisfies BoardCardReclaimAttempt);
    }
    if ("removed" in forced) {
      reclaimingCards.delete(key);
      const { hookWarning } = forced.removed;
      yield* dispatchOptional({
        type: "board.card.reclaim-worktree",
        commandId: yield* commandId("reclaim-worktree"),
        cardId: card.id,
        outcome: "removed",
        ...(hookWarning === null ? {} : { hookWarning }),
        createdAt: yield* nowIso,
      });
      return { outcome: "removed" } satisfies BoardCardReclaimAttempt;
    }
    const fallback = forced.fallback;
    const pullRequests = [
      ...card.pullRequestHistory,
      ...(card.pullRequest === null ? [] : [card.pullRequest]),
    ];
    // An unreachable worker reads as "failed" here, which records nothing:
    // the next sweep asks again.
    const reclaimed = yield* workspace
      .reclaimWorktree(
        {
          worktreePath: worktree.path,
          baseRefName: worktree.baseRefName,
          branch: worktree.branch,
          mergedPullRequestNumbers: pullRequests
            .filter(
              (pullRequest) =>
                pullRequest.state === "merged" &&
                // T3o: an earlier card's merge on a reused branch name
                // proves nothing about this card's work.
                (pullRequest.linked === true ||
                  !boardPullRequestPredatesCard(pullRequest, card.createdAt)),
            )
            .map((pullRequest) => pullRequest.number),
          openPullRequestNumber:
            card.pullRequest?.state === "open" ? card.pullRequest.number : null,
          fetchedBases,
        },
        stillWanted,
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: worktree reclaim failed", {
            cardId: card.id,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as("failed" as const)),
        ),
        Effect.ensuring(Effect.sync(() => reclaimingCards.delete(key))),
      );
    if (reclaimed === "failed") return { outcome: "failed" } satisfies BoardCardReclaimAttempt;
    // Abandoned: the card was no longer finished by the time the probe ended.
    if (reclaimed === null) return null;
    const { outcome } = reclaimed;
    // The safety rule's refusal, and why `remove` fell back to it.
    const reason =
      reclaimed.reason === null || fallback === null
        ? reclaimed.reason
        : `${reclaimed.reason}. ${fallback}`;
    const hookWarning = reclaimed.outcome === "removed" ? (reclaimed.hookWarning ?? null) : null;
    const attempt: BoardCardReclaimAttempt =
      outcome === "removed" ? { outcome: "removed" } : { outcome: "kept", reason };
    if (outcome === "blocked") {
      reclaimingCards.add(key);
      yield* stripKeptWorktree(card, workspace, worktree.path, trigger, stillWanted).pipe(
        Effect.ensuring(Effect.sync(() => reclaimingCards.delete(key))),
      );
    }
    if (outcome === "blocked" && reason === worktree.reclaimBlockedReason) return attempt;
    // Optional: a concurrent path (card delete, a forced removal) may have
    // settled the worktree while this probed, and the decider's refusal is
    // then the right answer rather than a fault.
    yield* dispatchOptional({
      type: "board.card.reclaim-worktree",
      commandId: yield* commandId("reclaim-worktree"),
      cardId: card.id,
      outcome,
      ...(reason === null ? {} : { reason }),
      ...(hookWarning === null ? {} : { hookWarning }),
      createdAt: yield* nowIso,
    });
    return attempt;
  });

  /**
   * The round each card's branch cleanup last ran in (`pullRequestHistory.length`), cleared
   * only by archive. Keyed by round, not a flag cleared on leaving Done, so a late settle from
   * round one cannot mask round two. Guards the branch half only; the worktree half is
   * idempotent and retried freely.
   */
  const settledAtDone = new Map<string, number>();
  const boardCardRound = (card: BoardCard): number => card.pullRequestHistory.length;

  /**
   * Cards whose branch cleanup is running now. `settledAtDone` is marked on completion so a
   * failed cleanup can retry, and the RPC path is not serialised, so this closes the window.
   * The test and the add are synchronous.
   */
  const settlingAtDone = new Set<string>();

  /**
   * Reclaim the worktree (as `worktreeAtDone` says), then
   * delete the branches (merged PR only, once per round). Order matters: a local branch held by
   * a worktree cannot be deleted. `"after-reclaim"` (the sweep) cleans branches only when this
   * call removed the worktree. Best-effort throughout.
   */
  const settleCardAtDone = Effect.fn("board-supervisor-settleCardAtDone")(function* (
    card: BoardCard,
    options?: {
      readonly branchCleanup?: "always" | "after-reclaim";
      readonly fetchedBases?: Set<string>;
      /** The card just reached Done, or Check again: a kept worktree is stripped. */
      readonly trigger?: "finish" | "sweep";
    },
  ) {
    const board = yield* readBoard;
    const stage = boardStageById(board, card.stage);
    const inDone = stage !== null && effectiveBoardStageRole(stage) === "done";
    const archived = card.archivedAt !== null;
    if (!inDone && !archived) return null;
    const round = boardCardRound(card);

    let removedHere = false;
    let attempt: BoardCardReclaimAttempt | null = null;
    // Re-assert on the round before removing: the yields above let a human drag the card back out
    // of Done and start work in this checkout. Not on the stage, which the read model can lag;
    // the round only advances, and advances on exactly that move.
    const current = yield* readCard(card.id);
    if (current !== null && boardCardRound(current) === round) {
      const wasReady = current.worktree?.status === "ready";
      attempt = yield* reclaimCardWorktree(current, options?.fetchedBases, {
        trigger: options?.trigger ?? "sweep",
      });
      const after = yield* readCard(card.id);
      removedHere = wasReady && after?.worktree?.status === "reclaimed";
    }

    if (!inDone) return attempt;
    if (card.pullRequest === null || card.pullRequest.state !== "merged") return attempt;
    // T3o: a pull request that merged before the card existed is an
    // earlier card's on a reused branch name; it says nothing about this
    // card's work, which may be sitting unmerged on that very branch.
    if (
      card.pullRequest.linked !== true &&
      boardPullRequestPredatesCard(card.pullRequest, card.createdAt)
    ) {
      return attempt;
    }
    if (options?.branchCleanup === "after-reclaim" && !removedHere) return attempt;
    // Branch cleanup hangs off the pull-request refresh, which fires on every card open, so this
    // guard stops a Done card re-deleting its branch and re-noting it each time. In memory: after a
    // restart one idempotent cleanup may run again.
    if (settledAtDone.get(String(card.id)) === round) return attempt;
    // Both checks and the add are synchronous — nothing yields between them —
    // so a concurrent caller cannot slip through into the same cleanup.
    if (settlingAtDone.has(String(card.id))) return attempt;
    settlingAtDone.add(String(card.id));
    // `ensuring`, so a failure anywhere below releases the in-flight marker.
    // Leaking it would wedge the card out of ever settling again in this
    // process — the opposite of what marking on completion is FOR.
    yield* Effect.gen(function* () {
      // Re-read: the reclaim just changed the card's worktree state, and branch
      // cleanup asks whether a worktree still holds the branch.
      const reclaimed = yield* readCard(card.id);
      yield* cleanupBranchOnDone(reclaimed ?? card);
    }).pipe(Effect.ensuring(Effect.sync(() => settlingAtDone.delete(String(card.id)))));
    // Settled means this round has had its attempt, not that it succeeded: a failed delete already
    // says so on the rail, and the next round out of Done gets its own attempt.
    settledAtDone.set(String(card.id), round);
    return attempt;
  });

  /**
   * Whether no card owns a registered `board/*` checkout. Owners are looked up
   * across EVERY project: two board projects can share one repository, and the
   * other project's live card is not an orphan just because this project does
   * not know it.
   */
  const isOrphanWorktree = (
    board: BoardState,
    registered: { readonly path: string; readonly branch: string },
  ): boolean => {
    const owner = board.cards.find((card) => card.worktree?.branch === registered.branch);
    const ownerWorktree = owner?.worktree ?? null;
    return (
      ownerWorktree === null ||
      ownerWorktree.status === "reclaimed" ||
      (ownerWorktree.status === "ready" &&
        ownerWorktree.path !== null &&
        pathService.resolve(ownerWorktree.path) !== pathService.resolve(registered.path))
    );
  };

  /**
   * Remove durable `board/*` worktrees no card owns any more; anything else is only logged. Judged
   * per workspace against the cards placed there, listing only that workspace's own worktrees
   * directory: another T3 environment on the same repository has its own board and checkouts.
   */
  const sweepOrphanWorktrees = Effect.fn("board-supervisor-sweepOrphanWorktrees")(function* (
    board: BoardState,
    fetchedBases: Set<string>,
  ) {
    const groups = yield* workspaces.groupByWorkspace(board.cards);
    // Ownership is judged per WORKER, across its projects: two board projects
    // can share one repository, and one's live checkout is no orphan of the
    // other's.
    const idsOnWorker = new Map<string, Set<string>>();
    for (const { workspace, cards } of groups) {
      const ids = idsOnWorker.get(workspace.workerId) ?? new Set<string>();
      for (const card of cards) ids.add(card.id);
      idsOnWorker.set(workspace.workerId, ids);
    }
    for (const { workspace } of groups) {
      const ids = idsOnWorker.get(workspace.workerId) ?? new Set<string>();
      const placedHere = (fresh: BoardState): BoardState => ({
        ...fresh,
        cards: fresh.cards.filter((card) => ids.has(card.id)),
      });
      const listed = yield* workspace
        .listBoardWorktrees({})
        .pipe(Effect.catchCause(() => Effect.succeed({ worktrees: [] })));
      const boardHere = placedHere(board);
      // Asked at most once per workspace, and only when an orphan has no owner to name it.
      let defaultBranch: string | undefined;
      for (const registered of listed.worktrees) {
        const candidate = { path: registered.path, branch: registered.branch };
        if (!isOrphanWorktree(boardHere, candidate)) continue;
        const owner = boardHere.cards.find((card) => card.worktree?.branch === registered.branch);
        if (owner?.worktree?.baseRefName === undefined && defaultBranch === undefined) {
          defaultBranch = yield* workspace.remoteDefaultBranch({}).pipe(
            Effect.map((result) => result.branch),
            Effect.orElseSucceed(() => "main"),
          );
        }
        const baseRefName = owner?.worktree?.baseRefName ?? defaultBranch ?? "main";
        const outcome = yield* workspace
          .reclaimWorktree(
            {
              worktreePath: registered.path,
              baseRefName,
              branch: registered.branch,
              mergedPullRequestNumbers: [],
              fetchedBases,
            },
            // Ownership is re-judged on a FRESH board right before removal. The
            // pass's snapshot is minutes old by now, and a card that started
            // provisioning in between owns a checkout cut at the base tip —
            // clean and durable, and anything but an orphan.
            readBoard.pipe(
              Effect.map((fresh) => isOrphanWorktree(placedHere(fresh), candidate)),
              Effect.orElseSucceed(() => false),
            ),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("board supervisor: orphan worktree check failed", {
                path: registered.path,
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(null)),
            ),
          );
        if (outcome === null) continue;
        if (outcome.outcome === "removed") {
          yield* Effect.logInfo("board supervisor: removed orphan worktree", {
            path: registered.path,
            branch: registered.branch,
          });
        } else {
          yield* Effect.logWarning("board supervisor: kept orphan worktree", {
            path: registered.path,
            branch: registered.branch,
            reason: outcome.reason,
          });
        }
      }
    }
  });

  /**
   * T3o (T3O-123): once a day, from the sweep: prune old snapshot refs in every checkout the
   * board has placed on, and delete the local branches of recently deleted cards that a lost
   * in-memory removal left behind. Best-effort; failures (an older worker) are only logged.
   */
  let lastHousekeepingAt = Number.NEGATIVE_INFINITY;
  const sweepHousekeeping = Effect.fn("board-supervisor-sweepHousekeeping")(function* (
    board: BoardState,
    nowMs: number,
  ) {
    for (const { workspace } of yield* workspaces.groupByWorkspace(board.cards)) {
      const pruned = yield* workspace.pruneDiscardedRefs({}).pipe(
        Effect.catch((error) =>
          Effect.logDebug("board supervisor: snapshot ref prune skipped", {
            workerId: workspace.workerId,
            error: error.message,
          }).pipe(Effect.as(null)),
        ),
      );
      if (pruned !== null && pruned.deleted > 0) {
        yield* Effect.logInfo("board supervisor: pruned old worktree snapshot refs", {
          workerId: workspace.workerId,
          projectId: workspace.projectId,
          deleted: pruned.deleted,
        });
      }
    }
    if (Option.isNone(capacitySql)) return;
    const since = DateTime.formatIso(
      DateTime.makeUnsafe(nowMs - DELETED_CARD_BRANCH_WINDOW_DAYS * 24 * 60 * 60 * 1000),
    );
    const deleted = yield* readDeletedCardBranches(capacitySql.value, since).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: deleted cards unreadable", {
          cause: Cause.pretty(cause),
        }).pipe(Effect.as([])),
      ),
    );
    for (const leftover of leftoverDeletedCardBranches(deleted, board.cards)) {
      const workspace = yield* workspaces.forWorker(
        (leftover.workerId ?? BOARD_LOCAL_WORKER_ID) as BoardWorkerId,
        leftover.projectId as ProjectId,
      );
      if (workspace.checkoutPath === null) continue;
      const result = yield* workspace.deleteLeftoverBranch({ branch: leftover.branch }).pipe(
        Effect.catch((error) =>
          Effect.logDebug("board supervisor: deleted card's branch not checked", {
            cardId: leftover.cardId,
            branch: leftover.branch,
            error: error.message,
          }).pipe(Effect.as(null)),
        ),
      );
      if (result?.deleted === true) {
        yield* Effect.logInfo("board supervisor: deleted a deleted card's leftover branch", {
          cardId: leftover.cardId,
          branch: leftover.branch,
          workerId: workspace.workerId,
        });
      }
    }
  });

  // Pending group-archive discards the sweep has already retried this process.
  const sweptDiscards = new Set<BoardCardId>();
  // T3o: when the sweep last retried each eliminated card's pull request close (T3O-159).
  const eliminatedCloseTriedAt = new Map<BoardCardId, number>();
  // When each worktree was last probed: a kept one is still retried on this interval, since
  // what keeps it (a dirty tree, unpushed or unmerged work) usually clears outside the board.
  const worktreeProbedAt = new Map<BoardCardId, number>();
  /**
   * One worktree-cleanup pass over Done-role cards, archived cards and cancelled work (each as
   * `worktreeAtDone` says), and orphans. `refreshOpenPullRequests` (boot) re-reads Done cards still cached
   * `open`, which may have merged since; that tiny set is the only forge call here.
   */
  const sweepWorktrees = Effect.fn("board-supervisor-sweepWorktrees")(function* (options: {
    readonly refreshOpenPullRequests: boolean;
    /** Null re-probes every kept worktree (boot, a direct request). Otherwise the pass was
        asked for by these cards' worktree events: a worktree already kept for a reason is
        re-probed only when it is one of them or its last probe is older than
        `KEPT_WORKTREE_REPROBE_MS`, since its fetches cost a remote round trip (T3O-108). */
    readonly eventCards: ReadonlySet<string> | null;
  }) {
    const settings = yield* boardSettings;
    const board = yield* readBoard;
    forgetSettledProvisions(board);
    const fetchedBases = new Set<string>();
    const nowMs = yield* clockNowMs;
    for (const card of board.cards) {
      // T3o: a linked pull request settles its card whether or not
      // the card holds a worktree — it may never have had one — so its boot
      // refresh is not gated on the worktree or the reclaim setting.
      const cardStage = boardStageById(board, card.stage);
      if (
        options.refreshOpenPullRequests &&
        card.archivedAt === null &&
        card.pullRequest?.linked === true &&
        card.pullRequest.state === "open" &&
        cardStage !== null &&
        effectiveBoardStageRole(cardStage) === "done"
      ) {
        yield* refreshCardPullRequest(card);
        continue;
      }
      // A confirmed group archive whose branch deletion has not finished:
      // retried here, as the one queued at archive may have failed or been
      // lost to a restart. Once per process: some remote refusals never clear,
      // and each attempt is a push of up to 30s.
      if (card.archivedAt !== null && card.worktree?.discardPending === true) {
        if (!sweptDiscards.has(card.id)) {
          sweptDiscards.add(card.id);
          yield* discardCardBranchWork(card.id);
        }
        continue;
      }
      // T3o: an Eliminate's pull request close that failed or was cut off by a restart (T3O-159).
      if (
        card.archivedAt !== null &&
        card.worktree?.removal === "eliminate" &&
        card.pullRequest?.state === "open" &&
        nowMs - (eliminatedCloseTriedAt.get(card.id) ?? -Infinity) >= KEPT_WORKTREE_REPROBE_MS
      ) {
        eliminatedCloseTriedAt.set(card.id, nowMs);
        yield* closeEliminatedPullRequest(card);
      }
      if (card.worktree === null || card.worktree.status !== "ready") continue;
      if (
        options.eventCards !== null &&
        // T3o (T3O-123): under `keep` every finished worktree is kept, for no reason.
        (card.worktree.reclaimBlockedReason !== null ||
          settings.lifecycle.worktreeAtDone === "keep") &&
        !options.eventCards.has(card.id) &&
        nowMs - (worktreeProbedAt.get(card.id) ?? 0) < KEPT_WORKTREE_REPROBE_MS
      ) {
        continue;
      }
      worktreeProbedAt.set(card.id, nowMs);
      if (card.archivedAt !== null) {
        yield* reclaimCardWorktree(card, fetchedBases);
        continue;
      }
      // Retried here, since the one reclaim on cancel may have kept it.
      if (holdsCancelledWork(card)) {
        yield* reclaimCancelledCardWorktree(card.id);
        continue;
      }
      const stage = boardStageById(board, card.stage);
      if (stage === null || effectiveBoardStageRole(stage) !== "done") continue;
      if (options.refreshOpenPullRequests && card.pullRequest?.state === "open") {
        // Refresh-then-settle, like every other refresh trigger.
        yield* refreshCardPullRequest(card);
        continue;
      }
      yield* settleCardAtDone(card, { branchCleanup: "after-reclaim", fetchedBases });
    }
    yield* sweepOrphanWorktrees(board, fetchedBases);
    if (nowMs - lastHousekeepingAt >= BOARD_HOUSEKEEPING_INTERVAL_MS) {
      lastHousekeepingAt = nowMs;
      yield* sweepHousekeeping(board, nowMs);
    }
  });

  /**
   * Retire a deleted card's checkout (forced: the human confirmed the delete), then delete its
   * branch, which git refuses while a worktree has it checked out. Queued because remove scripts
   * can take minutes; with the card gone a failure can only be logged.
   */
  const retireDeletedCardWorktree = Effect.fn("board-supervisor-retireDeletedCardWorktree")(
    function* (request: {
      readonly cardId: BoardCardId;
      /** Resolved when the card was deleted: the card is gone by now. */
      readonly workspace: BoardCardWorkspace;
      readonly worktreePath: string | null;
      readonly branch: string;
    }) {
      if (request.worktreePath !== null) {
        const hookWarning = yield* forceRemoveWorktree(
          request.workspace,
          request.worktreePath,
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("board supervisor: worktree removal on card delete failed", {
              cardId: request.cardId,
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(null)),
          ),
        );
        if (hookWarning !== null) {
          yield* Effect.logWarning("board supervisor: remove script failed on card delete", {
            cardId: request.cardId,
            hookWarning,
          });
        }
      }
      // Attempted whatever the worktree's state — a card can carry a branch
      // whose worktree was already reclaimed (at an earlier archive, or at
      // Done), and that branch is exactly the one nothing else will collect.
      yield* request.workspace.deleteCardBranch({ branch: request.branch }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: branch cleanup on card delete failed", {
            cardId: request.cardId,
            branch: request.branch,
            cause: Cause.pretty(cause),
          }),
        ),
      );
    },
  );

  /**
   * Remove a worktree whatever it holds (`forceRemoveBoardCardWorktree`), in
   * the card's workspace: forced, so survivors are killed rather than holding
   * it back. Answers any remove-script failure.
   */
  const forceRemoveWorktree = (workspace: BoardCardWorkspace, worktreePath: string) =>
    workspace
      .retireWorktree({ worktreePath, kind: "forced", verifiedClean: false })
      .pipe(Effect.map((retired) => (retired?.outcome === "removed" ? retired.hookWarning : null)));

  /**
   * Per-card cleanup (settle on Done, reclaim on archive) off the reactor's worker, because both
   * probe the remote and a slow remote must never hold up step handling. FIFO keeps a card's
   * requests in event order; per-card guards cover a concurrent sweep.
   */
  const cardCleanupWorker = yield* makeDrainableWorker(
    (
      request:
        | { readonly kind: "settle"; readonly card: BoardCard; readonly arrived?: boolean }
        | { readonly kind: "reclaim"; readonly cardId: BoardCardId }
        | { readonly kind: "discard"; readonly cardId: BoardCardId }
        | { readonly kind: "cancelled"; readonly cardId: BoardCardId },
    ) =>
      Effect.gen(function* () {
        if (request.kind === "settle") {
          yield* settleCardAtDone(request.card, {
            trigger: request.arrived === true ? "finish" : "sweep",
          });
          return;
        }
        if (request.kind === "discard") {
          yield* discardCardBranchWork(request.cardId);
          return;
        }
        if (request.kind === "cancelled") {
          yield* reclaimCancelledCardWorktree(request.cardId, "finish");
          return;
        }
        const card = yield* readCard(request.cardId);
        if (card !== null) yield* reclaimCardWorktree(card, undefined, { trigger: "finish" });
        if (card !== null) yield* reclaimArchivedIntegrationBranch(card);
      }).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("board supervisor: card worktree cleanup failed", {
              cause: Cause.pretty(cause),
            }),
        ),
      ),
  );

  /**
   * Deleted cards' retirements, on a worker of their own: each runs
   * the remove scripts, minutes apiece at worst, and a Done settle or archive
   * reclaim queued behind one would wait that long for no reason.
   */
  const cardRetireWorker = yield* makeDrainableWorker(
    (request: Parameters<typeof retireDeletedCardWorktree>[0]) =>
      retireDeletedCardWorktree(request).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("board supervisor: card worktree cleanup failed", {
              cause: Cause.pretty(cause),
            }),
        ),
      ),
  );

  // Single-flight: triggers during a pass coalesce into one follow-up. `sweepQueued` is cleared as
  // a pass starts, so a trigger landing mid-pass queues a follow-up that sees its effect.
  let sweepQueued = false;
  let sweepRefreshQueued = false;
  // T3o: the cards whose worktree events asked for the queued pass, or null for a full pass.
  let sweepEventCards: Set<string> | null = new Set();
  const worktreeSweepWorker = yield* makeDrainableWorker(() =>
    Effect.suspend(() => {
      const refreshOpenPullRequests = sweepRefreshQueued;
      const eventCards = sweepEventCards;
      sweepQueued = false;
      sweepRefreshQueued = false;
      sweepEventCards = new Set();
      return sweepWorktrees({ refreshOpenPullRequests, eventCards });
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("board supervisor: worktree sweep failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );
  const requestWorktreeSweep = (options?: {
    readonly refreshOpenPullRequests?: boolean;
    /** The card whose worktree event asks; absent asks for a full pass. */
    readonly eventCardId?: BoardCardId;
  }) =>
    Effect.suspend(() => {
      if (options?.refreshOpenPullRequests === true) sweepRefreshQueued = true;
      if (options?.eventCardId === undefined) sweepEventCards = null;
      else sweepEventCards?.add(options.eventCardId);
      if (sweepQueued) return Effect.void;
      sweepQueued = true;
      return worktreeSweepWorker.enqueue(undefined);
    });

  /**
   * T3o: keep Auto-merge cards' cached pull requests current for merged-done, and revive a hard
   * hold whose live head moved (T3O-116). Every hold's head is read after the board's own pushes,
   * and the board pushes nothing to a held card, so a new head is someone else's. Off the worker:
   * it reads the forge. It records state; the gates act on it.
   */
  const refreshMergeStageCards = Effect.fn("board-supervisor-refreshMergeStageCards")(function* () {
    const board = yield* readBoard;
    const mergeStage = boardStageWithRole(board, "merge");
    if (mergeStage === null) return;
    const settings = yield* boardSettings;
    for (const card of board.cards) {
      if (card.archivedAt !== null || card.stage !== mergeStage.stageId) continue;
      if (!boardCardAutoMergeOn({ board, card, settings })) continue;
      // Through the lookup cache, so a card costs at most one forge read per cache lifetime.
      if (card.pullRequest === null || card.pullRequest.state === "open") {
        yield* refreshCardPullRequestLink(card);
      }
      const fresh = (yield* readCard(card.id)) ?? card;
      const hold = fresh.autoMergeHold;
      if (
        hold === null ||
        hold.retryAt !== null ||
        hold.headSha === null ||
        hold.stop === "no-pull-request" ||
        fresh.pullRequest?.state !== "open"
      ) {
        continue;
      }
      const live = (yield* probeMergeState(fresh)).state?.headSha ?? null;
      if (live === null || live === hold.headSha) continue;
      // Re-read past the probe: a Merge click or a fix that started meanwhile owns the card now.
      const settled = yield* readBoard;
      const now = settled.cards.find((candidate) => candidate.id === card.id);
      const stillHeld = now?.autoMergeHold ?? null;
      const step = boardCardStepState(settled, card.id);
      if (
        now === undefined ||
        stillHeld === null ||
        stillHeld.retryAt !== null ||
        stillHeld.heldSince !== hold.heldSince ||
        stillHeld.attempt !== hold.attempt ||
        stillHeld.headSha !== hold.headSha ||
        mergeAwaitingConflictFix.has(String(card.id)) ||
        (step !== null && !isBoardTerminalStepStatus(step.status)) ||
        hasLiveStageThread(now, now.stage)
      ) {
        continue;
      }
      yield* clearAutoMergeHold(now);
      yield* resetMergeFixes(now, "push");
    }
  });

  /** The PR poll cadence for the merge-stage refresh: the pull request lookup cache's lifetime,
      so each pass costs at most one forge read per card, plus a head read per hard hold. */
  const MERGE_STAGE_REFRESH_MS = 2 * 60_000;
  let mergeStageRefreshedAt: number | null = null;
  let mergeStageRefreshQueued = false;
  const mergeStageRefreshWorker = yield* makeDrainableWorker(() =>
    Effect.suspend(() => {
      mergeStageRefreshQueued = false;
      return refreshMergeStageCards();
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("board supervisor: merge-stage pull request refresh failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );
  /** Single-flight; `force` (boot) ignores the cadence. */
  const requestMergeStageRefresh = Effect.fn("board-supervisor-requestMergeStageRefresh")(
    function* (options?: { readonly force?: boolean }) {
      const nowMs = yield* clockNowMs;
      if (
        options?.force !== true &&
        mergeStageRefreshedAt !== null &&
        nowMs - mergeStageRefreshedAt < MERGE_STAGE_REFRESH_MS
      ) {
        return;
      }
      mergeStageRefreshedAt = nowMs;
      if (mergeStageRefreshQueued) return;
      mergeStageRefreshQueued = true;
      yield* mergeStageRefreshWorker.enqueue(undefined);
    },
  );

  /**
   * A human's "Remove worktree": removes a kept worktree past the safety rule but keeps the branch.
   * Refused unless the card is archived or in the done-role stage, since an active card's checkout
   * is where its agent writes.
   */
  const forceRemoveCardWorktree = Effect.fn("board-supervisor-forceRemoveCardWorktree")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined) return { outcome: "unknown-card" } as const;
    const worktree = card.worktree;
    if (worktree === null || worktree.status !== "ready" || worktree.path === null) {
      return { outcome: "no-worktree" } as const;
    }
    const stage = boardStageById(board, card.stage);
    const finished =
      card.archivedAt !== null || (stage !== null && effectiveBoardStageRole(stage) === "done");
    const cancelled = holdsCancelledWork(card);
    if (!finished && !cancelled) return { outcome: "not-finished" } as const;
    const workspace = yield* workspaceFor(card);
    if (workspace.checkoutPath === null) {
      // The card does hold a worktree; it is the project that cannot be found.
      yield* Effect.logWarning("board supervisor: forced removal has no project checkout", {
        cardId: card.id,
      });
      return { outcome: "failed" } as const;
    }
    const removed = yield* forceRemoveWorktree(workspace, worktree.path).pipe(
      Effect.map((hookWarning) => ({ hookWarning })),
      Effect.catchTags({ WorkerUnavailable: () => Effect.succeed(null) }),
    );
    // The worker is out of reach: nothing was removed, and saying so beats
    // recording a removal that did not happen.
    if (removed === null) return { outcome: "failed" } as const;
    const { hookWarning } = removed;
    yield* dispatchOptional({
      type: "board.card.reclaim-worktree",
      commandId: yield* commandId("force-reclaim-worktree"),
      cardId: card.id,
      outcome: "removed",
      forced: true,
      ...(hookWarning === null ? {} : { hookWarning }),
      createdAt: yield* nowIso,
    });
    if (cancelled) yield* deleteCancelledCardBranch(card.id);
    return { outcome: "removed" } as const;
  });

  const checkCardWorktree = Effect.fn("board-supervisor-checkCardWorktree")(function* (
    cardId: BoardCardId,
  ) {
    const card = yield* readCard(cardId);
    if (card === null) return { outcome: "unknown-card" } as const;
    // Forced, so a pull request merged since the last lookup counts. A lookup
    // that fails still leaves git's own proofs to the reclaim.
    yield* refreshCardPullRequestLink(card, { force: true }).pipe(Effect.ignore);
    const refreshed = yield* readCard(cardId);
    if (refreshed === null) return { outcome: "unknown-card" } as const;
    if (refreshed.worktree?.status !== "ready") return { outcome: "no-worktree" } as const;
    const attempt = holdsCancelledWork(refreshed)
      ? yield* reclaimCancelledCardWorktree(refreshed.id, "finish")
      : yield* settleCardAtDone(refreshed, { trigger: "finish" });
    if (attempt === null) {
      // Ready a moment ago: either it went meanwhile, or the card left Done.
      const after = yield* readCard(cardId);
      return after?.worktree?.status === "ready"
        ? ({ outcome: "not-finished" } as const)
        : ({ outcome: "no-worktree" } as const);
    }
    return attempt;
  });

  /**
   * Cards whose human-initiated merge waits on a conflict fix. Without it, a hand-started thread in
   * the merge stage reporting success would merge unasked. In memory on purpose: after a restart
   * the human clicks Merge again, never a merge nobody initiated.
   */
  //
  // Keyed by WHICH fix was armed: a conflict runs the stage's own
  // prompt, a failed-checks refusal runs `DEFAULT_BOARD_CHECKS_FIX_PROMPT`.
  // One map rather than two sets, so the two arms can never both be live.
  const mergeAwaitingConflictFix = new Map<string, BoardMergeFixKind>();

  /**
   * Cards that have had their one automatic CI fix. Unlike a conflict fix it cannot be bounded by
   * `viaConflictFix`: its push re-runs CI, so the failure arrives later via a fresh merge call.
   * Cleared by a Merge click or a fresh merge-stage arrival; a restart grants one more fix.
   */
  const checksFixSpent = new Set<string>();

  /**
   * Unarmed cards whose merge waits on the checks their own CI fix or branch update re-ran: the
   * human asked for that merge, so it rides the retry ladder for this one wait instead of refusing
   * on pending CI.
   * Dropped on leaving the merge stage or a new Merge click; in memory, so a restart waits a click.
   */
  const mergeAwaitingChecks = new Set<string>();

  /**
   * T3o: the merge queue (T3O-128). The card each key is waking right now, which holds the base
   * while its merge attempt runs; the lock covers only picking it and joining, never the attempt.
   */
  const mergeQueueWaking = new Map<string, BoardCardId>();
  const mergeQueueLock = yield* Semaphore.make(1);

  /** The cards holding a key's base: the board's heads plus what only this process knows. */
  const mergeQueueHolders = Effect.fn("board-supervisor-mergeQueueHolders")(function* (
    key: BoardMergeQueueKey,
  ) {
    const board = yield* readBoard;
    const paused = yield* workerPausedNow;
    const onKey = (card: BoardCard) =>
      card.projectId === key.projectId && card.worktree?.baseRefName === key.baseRefName;
    const pending = new Set<string>();
    for (const card of board.cards) {
      if (!onKey(card) || boardCardMergeStayCounts(card).fixBaseTip === null) continue;
      if (mergeAwaitingChecks.has(String(card.id)) || (yield* cardAutoMergeArmed(card))) {
        pending.add(String(card.id));
      }
    }
    const holders = new Set<BoardCardId>(
      boardMergeQueueHeads(board, key, {
        workerUnreachable: paused,
        mergeStillPending: (card) => pending.has(String(card.id)),
      }).map((card) => card.id),
    );
    // Between `start-stage-thread` landing and the step row appearing, only the arm says so.
    // Once the row is live it speaks for itself: a step waiting on a human lets go.
    const mergeStageId = boardStageWithRole(board, "merge")?.stageId ?? null;
    for (const [cardId, kind] of mergeAwaitingConflictFix) {
      if (kind === "checks") continue;
      const card = board.cards.find((candidate) => String(candidate.id) === cardId);
      if (card === undefined || card.stage !== mergeStageId || !onKey(card)) continue;
      const step = boardCardStepState(board, card.id);
      if (step === null || isBoardTerminalStepStatus(step.status)) holders.add(card.id);
    }
    const waking = mergeQueueWaking.get(boardMergeQueueKeyString(key));
    if (waking !== undefined) holders.add(waking);
    return [...holders];
  });

  /**
   * Claim the card's base for its fix, or queue it behind the card already holding it. Null when
   * claimed (the arm is set, so the card holds the base from here), else the `queued` outcome.
   */
  const claimBaseOrQueue = Effect.fn("board-supervisor-claimBaseOrQueue")(function* (
    card: BoardCard,
    kind: "conflict" | "update",
    options: MergeAttemptOptions,
  ) {
    const key = boardMergeQueueKeyOf(card);
    if (key === null || options.bypassQueue === true) {
      mergeAwaitingConflictFix.set(String(card.id), kind);
      return null;
    }
    return yield* mergeQueueLock.withPermits(1)(
      Effect.gen(function* () {
        const blocker = (yield* mergeQueueHolders(key)).find((id) => id !== card.id);
        if (blocker === undefined) {
          mergeAwaitingConflictFix.set(String(card.id), kind);
          return null;
        }
        const live = (yield* readCard(card.id)) ?? card;
        const counts = boardCardMergeStayCounts(live);
        // An unarmed card's merge was a person's, even when a fix's completion re-asks for it.
        const byHand =
          options.byHand === true ||
          (counts.queuedAt !== null && counts.queuedByHand) ||
          !(yield* cardAutoMergeArmed(live));
        yield* dispatch({
          type: "board.card.update",
          commandId: yield* commandId("merge-queue-join"),
          cardId: card.id,
          mergeStay: {
            ...counts,
            queuedAt: counts.queuedAt ?? options.queuedAt ?? (yield* nowIso),
            queuedByHand: byHand,
          },
          createdAt: yield* nowIso,
        });
        return { outcome: "queued" as const, behindCardId: blocker };
      }),
    );
  });

  /**
   * Give up the queue places Auto-merge took on cards it no longer merges: switched off, or the
   * card stopped being armed while it waited. A person's place stays. Run under the queue lock.
   */
  const dropAbandonedQueuePlaces = Effect.fn("board-supervisor-dropAbandonedQueuePlaces")(
    function* (key: BoardMergeQueueKey) {
      for (const card of boardMergeQueueOrder(yield* readBoard, key)) {
        const counts = boardCardMergeStayCounts(card);
        if (counts.queuedByHand || mergeAwaitingChecks.has(String(card.id))) continue;
        if (yield* cardAutoMergeArmed(card)) continue;
        yield* dispatch({
          type: "board.card.update",
          commandId: yield* commandId("merge-queue-leave"),
          cardId: card.id,
          mergeStay: { ...counts, queuedAt: null, queuedByHand: false },
          createdAt: yield* nowIso,
        });
      }
    },
  );

  /**
   * Wake the next queued card on a key when nothing holds its base, and keep going until one
   * does. Every event that may release a base only hints this; it decides.
   */
  const advanceMergeQueue: (key: BoardMergeQueueKey) => Effect.Effect<void> = Effect.fn(
    "board-supervisor-advanceMergeQueue",
  )(function* (key: BoardMergeQueueKey) {
    const keyString = boardMergeQueueKeyString(key);
    let marked: BoardCardId | null = null;
    // One release covers setting the marker, the wake and the attempt, so no interruption or
    // failure between them can leave the key frozen behind a marker nobody clears.
    const attempted = yield* Effect.gen(function* () {
      const woken = yield* mergeQueueLock.withPermits(1)(
        Effect.gen(function* () {
          if (mergeQueueWaking.has(keyString)) return null;
          yield* dropAbandonedQueuePlaces(key);
          // A blocked or suspended card keeps its place but is not woken until that clears.
          const next = boardMergeQueueOrder(yield* readBoard, key).find(
            (card) => !card.blocked && !isBoardCardSuspended(card),
          );
          if (next === undefined) return null;
          if ((yield* mergeQueueHolders(key)).length > 0) return null;
          const counts = boardCardMergeStayCounts(next);
          mergeQueueWaking.set(keyString, next.id);
          marked = next.id;
          yield* dispatch({
            type: "board.card.update",
            commandId: yield* commandId("merge-queue-wake"),
            cardId: next.id,
            mergeStay: { ...counts, queuedAt: null, queuedByHand: false },
            createdAt: yield* nowIso,
          });
          return { cardId: next.id, queuedAt: counts.queuedAt, byHand: counts.queuedByHand };
        }),
      );
      if (woken === null) return null;
      const outcome = yield* attemptCardMerge(woken.cardId, {
        fromQueue: true,
        ...(woken.byHand ? { byHand: true } : {}),
        ...(woken.queuedAt === null ? {} : { queuedAt: woken.queuedAt }),
      });
      return { cardId: woken.cardId, outcome };
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (marked !== null && mergeQueueWaking.get(keyString) === marked) {
            mergeQueueWaking.delete(keyString);
          }
        }),
      ),
    );
    if (attempted === null) return;
    const { outcome } = attempted;
    const fresh = yield* readCard(attempted.cardId);
    if (fresh !== null) {
      if (
        fresh.autoMergeHold !== null ||
        mergeAwaitingChecks.has(String(fresh.id)) ||
        (yield* cardAutoMergeArmed(fresh))
      ) {
        yield* recordAutoMergeOutcome(fresh.id, outcome, { resetLadder: false });
      } else if (outcome.outcome === "refused") {
        // A human's queued merge never vanishes silently.
        yield* dispatch({
          type: "board.card.record-note",
          commandId: yield* commandId("merge-queue-refused"),
          cardId: fresh.id,
          kind: "card-merge-refused",
          detail: `Its turn in the merge queue came, but the merge was refused: ${outcome.detail}`,
          createdAt: yield* nowIso,
        });
      }
    }
    yield* advanceMergeQueue(key);
  });

  // On its own fiber, so a Merge click or a stage's processing never waits on other cards' turns.
  const mergeQueueWorker = yield* makeDrainableWorker((key: BoardMergeQueueKey) =>
    advanceMergeQueue(key).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("board supervisor: merge queue advance failed", {
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );

  /** Let a card's base's merge queue move on, if something released it. Total. */
  const hintMergeQueue = Effect.fn("board-supervisor-hintMergeQueue")(
    function* (cardId: BoardCardId) {
      const card = yield* readCard(cardId);
      const key = card === null ? null : boardMergeQueueKeyOf(card);
      if (key !== null) yield* mergeQueueWorker.enqueue(key);
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: merge queue advance failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** The tick's and boot pass's sweep over every key that has queued cards. */
  const sweepMergeQueues = Effect.gen(function* () {
    const board = yield* readBoard;
    const keys = new Map<string, BoardMergeQueueKey>();
    for (const card of board.cards) {
      if (card.archivedAt !== null || boardCardMergeStayCounts(card).queuedAt === null) continue;
      const key = boardMergeQueueKeyOf(card);
      if (key !== null) keys.set(boardMergeQueueKeyString(key), key);
    }
    for (const key of keys.values()) yield* mergeQueueWorker.enqueue(key);
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: merge queue sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** T3o: Start now on a queued card (T3O-128): it leaves the queue and merges, or fixes, now. */
  const startMergeQueueCardNow = Effect.fn("board-supervisor-startMergeQueueCardNow")(function* (
    cardId: BoardCardId,
  ) {
    const card = yield* readCard(cardId);
    if (card === null) return { outcome: "unknown-card" } as const;
    const counts = boardCardMergeStayCounts(card);
    // Only a queued card skips the queue: on any other, Start now is a plain Merge click.
    if (counts.queuedAt === null) return yield* mergeCardPullRequestByHand(cardId);
    yield* dispatch({
      type: "board.card.update",
      commandId: yield* commandId("merge-queue-start-now"),
      cardId: card.id,
      mergeStay: { ...counts, queuedAt: null, queuedByHand: false },
      createdAt: yield* nowIso,
    });
    return yield* mergeCardPullRequestByHand(cardId, { bypassQueue: true });
  });

  /** When the board last readied each card's draft, so a Merge click
      inside the ladder's first rung waits for the CI that readying started.
      In-memory: after a restart the window has long passed anyway. */
  const readiedAt = new Map<string, number>();

  /** Drop a card's pending merge. Called from every path that ends a conflict
      fix WITHOUT the success that would complete the merge — settlement,
      recovery escalation and spawn failure — because each of those hands the
      card back to a human, and only a human may start a merge. */
  const disarmPendingMerge = (cardId: BoardCardId): void => {
    mergeAwaitingConflictFix.delete(String(cardId));
  };

  /**
   * T3o: disarm a merge fix that failed, and on a card that merges by itself say so with a hard
   * hold rather than leave it parked with nothing shown (T3O-116). The hold's head is read live,
   * after anything the agent pushed, so only someone else's later push revives it.
   */
  const disarmFailedMergeFix = Effect.fn("board-supervisor-disarmFailedMergeFix")(function* (
    card: BoardCard,
  ) {
    const kind = mergeAwaitingConflictFix.get(String(card.id));
    disarmPendingMerge(card.id);
    if (kind === undefined) return;
    const fresh = yield* readCard(card.id);
    if (fresh === null || fresh.archivedAt !== null) return;
    const board = yield* readBoard;
    if (boardStageWithRole(board, "merge")?.stageId !== fresh.stage) return;
    if (!mergeAwaitingChecks.has(String(fresh.id)) && !(yield* cardAutoMergeArmed(fresh))) return;
    const probe = yield* probeMergeState(fresh);
    const previous = fresh.autoMergeHold;
    yield* recordAutoMergeHold(fresh.id, {
      reason: `The agent ${MERGE_FIX_DOING[kind]} did not finish, so the merge waits for you.`,
      classification: "other",
      detail: null,
      attempt: previous?.attempt ?? 1,
      heldSince: previous?.heldSince ?? (yield* nowIso),
      retryAt: null,
      headSha: probe.state?.headSha ?? previous?.headSha ?? null,
      stop: "fix-failed",
    });
    yield* hintMergeQueue(fresh.id);
  });

  /**
   * Ready a draft pull request, only when the forge says live it is an open draft (so retries ready
   * once). On arrival it also needs `draftPullRequests` on; a merge attempt skips that. A failure
   * writes a note, never throws. True when readied now: the caller must not merge yet, since the CI
   * readying started has not registered its checks.
   */
  const markCardPullRequestReady = Effect.fn("board-supervisor-markCardPullRequestReady")(
    function* (card: BoardCard, options: { readonly forMerge: boolean }) {
      const pullRequest = card.pullRequest;
      if (pullRequest === null || pullRequest.state !== "open") return false;
      if (!options.forMerge && !(yield* draftPullRequestsOn(card))) return false;
      const result = yield* (yield* workspaceFor(card))
        .markPullRequestReady({ number: pullRequest.number })
        .pipe(Effect.catch((error) => Effect.succeed({ failure: error.detail } as const)));
      if (result === "not-draft") return false;
      if (result === "readied") {
        // Bypass the lookup cache: it would otherwise keep the Draft tag up
        // for as long as the cached answer lives.
        yield* refreshCardPullRequestLink(card, { force: true });
        readiedAt.set(String(card.id), yield* clockNowMs);
      } else if (card.autoMergeHold?.retryAt != null) {
        return false;
      }
      yield* dispatch({
        type: "board.card.record-note",
        commandId: yield* commandId("pull-request-ready"),
        cardId: card.id,
        // A failure is a merge refusal only on the merge path. On arrival no
        // merge was attempted and the next one retries, so it stays neutral.
        kind:
          result === "readied" || !options.forMerge
            ? "card-pull-request-ready"
            : "card-merge-refused",
        detail:
          result === "readied"
            ? `PR #${pullRequest.number} marked ready; CI started.`
            : `Could not mark PR #${pullRequest.number} ready for review: ${result.failure} The next merge attempt tries again.`,
        createdAt: yield* nowIso,
      });
      return result === "readied";
    },
  );

  /** The merge outcome for a pull request readied a moment ago: a
      soft refusal, so the merge waits a rung for the CI it just started. */
  const justReadiedRefusal = (
    number: number,
  ): Extract<BoardMergeAttemptResult, { readonly outcome: "refused" }> => ({
    outcome: "refused",
    detail: `PR #${number} was a draft, so it was marked ready for review just now and its CI has only started. Merging once those checks pass.`,
    mergeState: null,
  });

  /**
   * Ask the forge once, from structured mergeability rather than refusal prose, why a merge was
   * refused. Mistaking a policy block for a conflict spawns an agent to "fix" a healthy branch, so
   * a conflict must be proven. The result also feeds `recordAutoMergeOutcome`.
   */
  const probeMergeState = Effect.fn("board-supervisor-probeMergeState")(function* (
    card: BoardCard,
  ) {
    const pullRequest = card.pullRequest;
    if (pullRequest === null) return { state: null, failure: undefined };
    return yield* (yield* workspaceFor(card))
      .pullRequestMergeState({ number: pullRequest.number })
      .pipe(
        Effect.map((state) => ({ state, failure: undefined })),
        // The probe's own words go on the card: a probe that failed is
        // not a forge that gave no reason, and the failure usually names its fix.
        Effect.catch((error) => Effect.succeed({ state: null, failure: error.detail })),
      );
  });

  /**
   * Merge a card's pull request, then advance it. A conflict refusal starts the conflict step; any
   * other refusal reports the forge's reason. Callers hint the base's merge queue after recording
   * the outcome, since a hold they record may release the base (T3O-128).
   */
  const attemptCardMerge = Effect.fn("board-supervisor-attemptCardMerge")(function* (
    cardId: BoardCardId,
    options: MergeAttemptOptions = {},
  ) {
    /** True when this call is the completion of a conflict fix rather than a
        fresh Merge click. Bounds the conflict→merge cycle (see below). */
    const viaConflictFix = options.viaConflictFix === true;
    const card = yield* readCard(cardId);
    if (card === null) return { outcome: "unknown-card" } as const;

    // A cached re-check (2-minute TTL): it narrows the staleness window, not closes it. Acting on a
    // stale `open` costs a refused merge, never a wrong one, because the forge decides.
    const refreshed = yield* refreshCardPullRequest(card);
    const fresh = (yield* readCard(cardId)) ?? card;

    const pullRequest = fresh.pullRequest;
    if (pullRequest === null) {
      return refreshed.outcome === "lookup-failed" && refreshed.detail.length > 0
        ? ({ outcome: "no-pull-request", detail: refreshed.detail } as const)
        : ({ outcome: "no-pull-request" } as const);
    }
    if (pullRequest.state !== "open") {
      return { outcome: "not-open" as const, state: pullRequest.state };
    }

    // The stage gate, enforced HERE and not only on the button. The client
    // renders Merge only in the merge-role stage, but an RPC is reachable
    // without that button, and merging a card still mid-review would merge a
    // branch the review agent is actively posting on.
    const stages = yield* readBoard;
    const mergeStage = boardStageWithRole(stages, "merge");
    if (mergeStage === null || fresh.stage !== mergeStage.stageId) {
      return { outcome: "wrong-stage" as const };
    }

    // T3o: a queued card keeps its place; only its turn or Start now attempts it (T3O-128).
    const queueKey = boardMergeQueueKeyOf(fresh);
    if (
      queueKey !== null &&
      boardCardMergeStayCounts(fresh).queuedAt !== null &&
      options.fromQueue !== true &&
      options.bypassQueue !== true
    ) {
      const holders = yield* mergeQueueHolders(queueKey);
      return {
        outcome: "queued" as const,
        behindCardId: holders.find((id) => id !== fresh.id) ?? null,
      };
    }

    // The merge-click staleness gate: a sibling may have merged while the card sat here, so a stale
    // card goes back to the review-role stage instead of merging an unreviewed diff. Skipped when
    // there is no review-role stage. `resolveBaseStale` owns the sub-board scope rules.
    if (yield* resolveBaseStale(fresh)) {
      const reviewStage = boardStageWithRole(stages, "review");
      if (reviewStage !== null) {
        // A conflict-fix completion re-entering here must not leave the merge
        // armed while the card walks back through review.
        disarmPendingMerge(fresh.id);
        yield* dispatch({
          type: "board.card.record-note",
          commandId: yield* commandId("stale-base-note"),
          cardId: fresh.id,
          kind: "card-base-stale",
          detail: `Held the merge: base branch '${
            fresh.worktree?.baseRefName ?? "?"
          }' moved since the last review round started. Rebasing onto it, then one more review round.`,
          createdAt: yield* nowIso,
        });
        yield* dispatch({
          type: "board.card.move",
          commandId: yield* commandId("stale-base-return"),
          cardId: fresh.id,
          toStage: reviewStage.stageId,
          override: true,
          createdAt: yield* nowIso,
        });
        return { outcome: "stale-base" } as const;
      }
    }

    // Ready a draft arrival did not, keyed on the recorded link so ordinary merges spend no forge
    // read. Readying starts CI, so this attempt stops and the merge waits on the retry ladder, an
    // unarmed card too, since a human asked for it.
    if (
      pullRequest.isDraft === true &&
      (yield* markCardPullRequestReady(fresh, { forMerge: true }))
    ) {
      mergeAwaitingChecks.add(String(fresh.id));
      return justReadiedRefusal(pullRequest.number);
    }

    // An open pull request keeps the base it was created against, so after a retarget merging it
    // would land these commits on a branch the card is no longer based on. Refused, not retargeted:
    // the board has no forge operation that moves a base. Compared against the recorded base.
    const recordedBase = fresh.worktree?.baseRefName ?? null;
    if (recordedBase !== null && pullRequest.baseRef !== recordedBase) {
      return {
        outcome: "refused" as const,
        detail: `Its pull request still merges into '${pullRequest.baseRef}', but this card is based on '${recordedBase}'. Retarget the pull request at '${recordedBase}' before merging.`,
      };
    }

    // The project's checkout, not the card's worktree: the merge runs the host CLI in the project
    // root, so only its absence makes a card unmergeable.
    const workspace = yield* workspaceFor(fresh);
    if (workspace.checkoutPath === null) return { outcome: "no-workspace" } as const;

    const settings = yield* boardSettings;
    // Resolved from the merge-role stage, not `fresh.stage`, so the configured strategy is the one
    // that runs even if the two ever differ. The card's own override, then its nearest ancestor
    // group's, wins over it.
    const boardNow = yield* readBoard;
    const exec = resolveBoardStageExecution(
      settings,
      mergeStage.stageId,
      boardProjectStageConfig(boardNow, fresh.projectId),
    );
    const { strategy } = resolveBoardCardMergeStrategy({
      card: fresh,
      ancestors: boardCardAncestors(boardNow, fresh),
      stageStrategy: isBoardMergeStageExecution(exec) ? exec.strategy : null,
    });

    const failure = yield* workspace
      .mergePullRequest({ number: pullRequest.number, method: strategy })
      .pipe(
        Effect.as(null),
        Effect.catch((error) => Effect.succeed(error)),
      );

    if (failure !== null) {
      // Only the host's own refusal is worth a probe. Other refusals (unsupported strategy, missing
      // permission or CLI, rate limit) carry words that name the fix; probing would describe a
      // healthy pull request instead. No conflict route, and the ladder stops.
      if (failure.refusal !== undefined && failure.refusal !== "host") {
        return {
          outcome: "refused" as const,
          detail: failure.detail,
          mergeState: null,
          permanent: failure.refusal === "blocked",
        };
      }
      // One probe answers both questions: is this a conflict, and what does the
      // card say about it.
      const probe = yield* probeMergeState(fresh);
      // When the forge cannot say why, git can still prove a conflict, so only `conflict` changes
      // anything. An unread refusal is never guessed to be a conflict: starting a fix agent is the
      // expensive mistake.
      const state =
        probe.state === null &&
        (yield* workspace
          .probeLocalMergeConflict({
            headBranch: pullRequest.headBranch,
            baseBranch: pullRequest.baseRef,
          })
          .pipe(
            Effect.map((probe) => probe.result),
            Effect.orElseSucceed(() => "unknown" as const),
          )) === "conflict"
          ? LOCAL_CONFLICT_MERGE_STATE
          : probe.state;
      // The host's own words ride along. Without them a clean pull
      // request's refusal had no explanation at all.
      const detail = boardHostMergeRefusalReason(state, probe.failure, failure.detail);
      // Both automatic fixes run in the card's OWN worktree. A linked
      // pull request on another branch (a stack layer, a card with no
      // worktree) would have that agent fix the wrong branch, so the refusal
      // goes to a human instead, naming the branch to fix.
      if (
        pullRequest.linked === true &&
        pullRequest.headBranch !== fresh.worktree?.branch &&
        (state?.blockedReason === "conflict" ||
          (state !== null &&
            state.blockedReason === null &&
            !state.checksUnread &&
            state.checks.failed > 0))
      ) {
        return {
          outcome: "refused" as const,
          detail: `${detail} The pull request is on ${pullRequest.headBranch}, not this card's branch; fix it there.`,
          mergeState: state,
        };
      }
      // T3o: one automatic conflict fix and one branch update per stay, counted on the card so
      // neither the fix's own push (which resets the ladder) nor a restart grants another (T3O-116).
      const spent = boardCardMergeStayCounts(fresh);
      // T3o: a fix the base moved under keeps the head and runs again, before any spent-fix
      // refusal and whoever is asking (T3O-128).
      const baseFix =
        state?.blockedReason === "conflict"
          ? ("conflict" as const)
          : state?.blockedReason === "behind" &&
              state.updateRequired === true &&
              state.checks.pending === 0
            ? ("update" as const)
            : null;
      if (
        baseFix !== null &&
        spent.fixBaseTip !== null &&
        spent.fixBaseTip !== UNMEASURED_BASE_TIP &&
        pullRequest.headBranch === fresh.worktree?.branch
      ) {
        const tip = yield* measureBaseTip(fresh);
        if (tip !== null && tip !== spent.fixBaseTip) {
          if (spent.baseFollowUps >= BOARD_MERGE_QUEUE_FOLLOW_UP_LIMIT) {
            return {
              outcome: "refused" as const,
              detail: `The base kept moving while this card resolved conflicts (${BOARD_MERGE_QUEUE_FOLLOW_UP_LIMIT} follow-ups), so the merge waits for you.`,
              mergeState: state,
              permanent: true,
            };
          }
          const liveStep = boardCardStepState(stages, fresh.id);
          if (
            !hasLiveStageThread(fresh, fresh.stage) &&
            (liveStep === null || isBoardTerminalStepStatus(liveStep.status))
          ) {
            // A card that let go of its base waits behind whoever holds it now.
            const queued = yield* claimBaseOrQueue(fresh, baseFix, options);
            if (queued !== null) return queued;
            yield* dispatch({
              type: "board.card.update",
              commandId: yield* commandId("merge-stay-follow-up"),
              cardId: fresh.id,
              mergeStay: {
                ...spent,
                baseFollowUps: spent.baseFollowUps + 1,
                fixBaseTip: tip,
                queuedAt: null,
                queuedByHand: false,
              },
              createdAt: yield* nowIso,
            });
            const started = yield* dispatchLanded({
              type: "board.card.start-stage-thread",
              commandId: yield* commandId("merge-base-follow-up"),
              cardId: fresh.id,
              createdAt: yield* nowIso,
            });
            if (started) {
              return {
                outcome: "conflict" as const,
                detail: `${detail} The base moved while the last fix ran, so the board is merging it in again.`,
              };
            }
            disarmPendingMerge(fresh.id);
            yield* refundMergeFix(fresh);
            return { outcome: "refused" as const, detail, mergeState: state };
          }
        }
      }
      if (state?.blockedReason === "conflict" && !viaConflictFix && spent.conflictFixes > 0) {
        return {
          outcome: "refused" as const,
          detail: `${detail} The board already resolved conflicts once while this card waited here, so these wait for you.`,
          mergeState: state,
        };
      }
      if (state?.blockedReason === "conflict" && !viaConflictFix) {
        // `viaConflictFix` bounds this to one automatic fix per click; re-conflicting falls through
        // to `refused`. Report `conflict` (which disables Merge) only when a fix will run:
        // pre-check the silent guards `beginStageRun` applies after the command lands, and use
        // `dispatchLanded`. Otherwise disarm and refuse, leaving the button live.
        const liveStep = boardCardStepState(stages, fresh.id);
        const stageBusy =
          hasLiveStageThread(fresh, fresh.stage) ||
          (liveStep !== null && !isBoardTerminalStepStatus(liveStep.status));
        if (stageBusy) {
          return {
            outcome: "refused" as const,
            detail: `${detail} A thread is already open on this stage; close it before merging.`,
          };
        }
        // T3o: one base fix at a time per base; the rest wait their turn (T3O-128).
        const queued = yield* claimBaseOrQueue(fresh, "conflict", options);
        if (queued !== null) return queued;
        yield* spendMergeFix(fresh, "conflictFixes");
        const started = yield* dispatchLanded({
          type: "board.card.start-stage-thread",
          commandId: yield* commandId("merge-conflict"),
          cardId: fresh.id,
          createdAt: yield* nowIso,
        });
        if (!started) {
          disarmPendingMerge(fresh.id);
          yield* refundMergeFix(fresh);
          return { outcome: "refused" as const, detail };
        }
        return { outcome: "conflict" as const, detail };
      }
      // T3o: a branch the forge refuses only for being behind its base is updated once per stay by
      // its own fix step, then the merge retries (T3O-116). A host that cannot say holds. Not while checks run: the push would restart them for nothing.
      // A failed check rides along, since no CI fix runs while behind. Behind again holds.
      if (
        state?.blockedReason === "behind" &&
        state.updateRequired === true &&
        state.checks.pending === 0 &&
        spent.branchUpdates === 0 &&
        pullRequest.headBranch === fresh.worktree?.branch
      ) {
        const liveStep = boardCardStepState(stages, fresh.id);
        const stageBusy =
          hasLiveStageThread(fresh, fresh.stage) ||
          (liveStep !== null && !isBoardTerminalStepStatus(liveStep.status));
        if (!stageBusy) {
          const queued = yield* claimBaseOrQueue(fresh, "update", options);
          if (queued !== null) return queued;
          yield* spendMergeFix(fresh, "branchUpdates");
          const started = yield* dispatchLanded({
            type: "board.card.start-stage-thread",
            commandId: yield* commandId("merge-branch-update"),
            cardId: fresh.id,
            createdAt: yield* nowIso,
          });
          if (started) {
            return {
              outcome: "conflict" as const,
              detail: `${detail} The branch is behind its base, so the board is merging the base in.`,
            };
          }
          disarmPendingMerge(fresh.id);
          yield* refundMergeFix(fresh);
        }
      }
      // Failing CI gets one automatic fix until the next Merge click (`checksFixSpent`); conflicts
      // outrank it. Unread checks and refusals the forge pinned on something else (a draft, a
      // branch behind its base) are never fixed: a push cannot clear them.
      if (
        state !== null &&
        state.blockedReason === null &&
        !state.checksUnread &&
        state.checks.failed > 0 &&
        !checksFixSpent.has(String(fresh.id))
      ) {
        const liveStep = boardCardStepState(stages, fresh.id);
        const stageBusy =
          hasLiveStageThread(fresh, fresh.stage) ||
          (liveStep !== null && !isBoardTerminalStepStatus(liveStep.status));
        if (stageBusy) {
          return {
            outcome: "refused" as const,
            detail: `${detail} A thread is already open on this stage; close it before merging.`,
            mergeState: state,
          };
        }
        checksFixSpent.add(String(fresh.id));
        mergeAwaitingConflictFix.set(String(fresh.id), "checks");
        const started = yield* dispatchLanded({
          type: "board.card.start-stage-thread",
          commandId: yield* commandId("merge-checks-fix"),
          cardId: fresh.id,
          createdAt: yield* nowIso,
        });
        if (!started) {
          disarmPendingMerge(fresh.id);
          return { outcome: "refused" as const, detail, mergeState: state };
        }
        return { outcome: "checks-fix" as const, detail };
      }
      return { outcome: "refused" as const, detail, mergeState: state };
    }

    // Record the merged state before moving, so a card arriving at Done is
    // already known to be merged — which is what the branch cleanup gates on.
    yield* refreshCardPullRequest(fresh);
    const merged = (yield* readCard(cardId)) ?? fresh;

    // Fast-forward the project root's local base branch, never a card worktree, so new worktrees
    // fork from post-merge history. Best-effort: a failure here never fails a landed merge.
    const baseBranch = merged.pullRequest?.baseRef ?? null;
    if (baseBranch !== null) {
      // Only on this card's worker: every other worker sees the merge
      // through the fetch `measureBaseTip` makes.
      yield* workspace.pullMergedBaseBranch({ baseBranch }).pipe(
        Effect.flatMap((sync) =>
          sync.updated || sync.skippedReason === null
            ? Effect.void
            : Effect.logWarning(
                `board merge: local base branch ${baseBranch} not updated: ${sync.skippedReason}`,
              ),
        ),
        // Truly best-effort: the merge has already landed on the forge, so
        // nothing this fast-forward does — down to an unexpected defect from the
        // git driver — may change the card's merged outcome. The whole block is
        // swallowed to a log so it can never reach the outer merge catch.
        Effect.catchCause((cause) =>
          Effect.logWarning("board merge: base branch sync failed", { cause: Cause.pretty(cause) }),
        ),
      );
    }

    const board = yield* readBoard;
    const nextStage = boardNextStageId(board, merged.stage, merged.projectId);
    if (nextStage !== null) {
      yield* dispatch({
        type: "board.card.move",
        commandId: yield* commandId("merge-advance"),
        cardId: merged.id,
        toStage: nextStage,
        // No key: an advance names no position, so the card keeps its own —
        // except into the done-role stage, where the decider lands it on top.
        createdAt: yield* nowIso,
      });
    }
    yield* steerBaseMovedFixes(merged);
    return { outcome: "merged" as const, number: pullRequest.number };
  });

  /**
   * T3o: when the board merges into a base, tell every running conflict fix or branch update on
   * that base to merge it in again (T3O-128). Best-effort: a steer that fails is logged.
   */
  const steerBaseMovedFixes = Effect.fn("board-supervisor-steerBaseMovedFixes")(
    function* (merged: BoardCard) {
      const key = boardMergeQueueKeyOf(merged);
      if (key === null) return;
      const board = yield* readBoard;
      const mergeStageId = boardStageWithRole(board, "merge")?.stageId ?? null;
      for (const card of board.cards) {
        if (
          card.id === merged.id ||
          card.archivedAt !== null ||
          card.stage !== mergeStageId ||
          card.projectId !== key.projectId ||
          card.worktree?.baseRefName !== key.baseRefName
        ) {
          continue;
        }
        const kind = mergeAwaitingConflictFix.get(String(card.id));
        if (kind === "checks") continue;
        if (kind === undefined && boardCardMergeStayCounts(card).fixBaseTip === null) continue;
        const step = boardCardStepState(board, card.id);
        if (step?.status !== "running" || step.threadId === null) continue;
        // Per fix, so one failed steer does not skip the others.
        yield* sendTurn({
          threadId: step.threadId,
          text: `The base branch \`${key.baseRefName}\` just moved (${merged.key} merged). Fetch it and merge it in again, resolving any new conflicts, before you finish.`,
          runtimeMode: step.runtimeMode,
          delivery: "steer",
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("board supervisor: base-moved steer failed", {
              cardId: card.id,
              cause: Cause.pretty(cause),
            }),
          ),
        );
      }
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: base-moved steer failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /**
   * "Submit for merge, no review": selects a short unattended step that pushes the branch and
   * ensures an open pull request; the card moves only when it succeeds, since Merge needs an open
   * one. Request-scoped and total: every refusal is a value the card can show.
   */
  const submitCardForMerge = Effect.fn("board-supervisor-submitCardForMerge")(function* (
    cardId: BoardCardId,
  ) {
    const card = yield* readCard(cardId);
    if (card === null || card.archivedAt !== null) return { outcome: "unknown-card" } as const;
    const board = yield* readBoard;
    const stage = boardStageById(board, card.stage);
    // The stage gate, enforced here and not only on the caret: the RPC is
    // reachable without the button, and submitting a card that is still
    // planning would push a branch nobody built.
    if (stage === null || effectiveBoardStageRole(stage) !== "build") {
      return { outcome: "wrong-stage" } as const;
    }
    // Nowhere to route to. Refused up front rather than after the step has
    // run, so the user is not charged an agent run for a board that cannot
    // use its result.
    if (boardStageWithRole(board, "merge") === null) return { outcome: "no-merge-stage" } as const;
    // The dependency gate is not overridable, and the directed move
    // would be refused by the decider anyway — say so instead of teaching the
    // rule by refusal after an agent has already pushed.
    if (card.blocked) return { outcome: "blocked" } as const;
    // Pre-check the decider's other forward gates: they bite only at the advance after the step has
    // pushed and opened a pull request, leaving the card stuck in Building with no explanation.
    // `advanceStage` still notes a gate closing mid-step.
    const unfinished = boardCardUnfinishedChildren(board, card.id);
    if (unfinished.length > 0) {
      return {
        outcome: "refused",
        detail: `This card advances through its ${unfinished.length} plan card${
          unfinished.length === 1 ? "" : "s"
        } (${unfinished
          .map((child) => child.key)
          .join(", ")}); it cannot pass '${stage.label}' until those finish.`,
      } as const;
    }
    if (boardCardPendingSplit(board, card.id)) {
      return {
        outcome: "refused",
        detail: `This card has ${boardCardPlans(board, card.id).length} unapproved plans; approve the split (or re-propose a single plan) before advancing it.`,
      } as const;
    }
    // Nothing to push.
    if (card.worktree === null) return { outcome: "no-branch" } as const;
    // One step at a time. The caret only shows on a HELD card, so this is
    // a stale client or a race.
    const live = boardCardStepState(board, card.id);
    if (live !== null && !isBoardTerminalStepStatus(live.status)) {
      return { outcome: "step-running" } as const;
    }

    const settings = yield* boardSettings;
    const exec = resolveBoardStageExecution(
      settings,
      card.stage,
      boardProjectStageConfig(board, card.projectId),
    );
    // Read off the stage's own config, symmetrically with `attemptCardMerge`
    // reading the merge member's `strategy`. A build-role stage always resolves
    // to the build member, so the fallback is unreachable in practice and is
    // here so a hand-edited settings file cannot make the button do nothing.
    const submit = isBoardBuildStageExecution(exec)
      ? exec.submit
      : DEFAULT_BOARD_BUILD_STAGE_EXECUTION.submit;
    // The step's own model, else the stage's. The card's per-stage override is not applied: this is
    // machinery, and the model a card is built on says nothing about who writes its description.
    const model =
      submit.model ??
      resolveBoardStageModelSelection(exec.model, yield* fallbackModelSelectionFor(card.projectId));
    const landed = yield* dispatchLanded({
      type: "board.card.select-step",
      commandId: yield* commandId("submit-step"),
      cardId: card.id,
      stepId: BOARD_SUBMIT_STEP_ID,
      stepLabel: BOARD_SUBMIT_STEP_LABEL,
      stageLabel: stage.label,
      prompt: submit.prompt,
      providerInstanceId: model.instanceId,
      model: model.model,
      runtimeMode: effectiveBoardRuntimeMode(submit.runtimeMode),
      ...(model.options === undefined ? {} : { modelOptions: model.options }),
      mode: "build",
      // Unattended whatever the card's human-in-the-loop stance: there is
      // no conversation to have about pushing a branch, and the prompt tells it
      // to complete `failed` rather than guess.
      humanInLoop: false,
      maxAttempts: submit.maxAttempts,
      timeoutMs: submit.timeoutMs,
      // Starts no review round: carry the recorded tip forward.
      baseTipAtRoundStart: yield* baseTipForPlan(card, false),
      createdAt: yield* nowIso,
    });
    // The only invariant that can refuse this command after the guards above is
    // the decider's live-step one, which means another step won the race.
    if (!landed) return { outcome: "step-running" } as const;
    yield* schedule();
    return { outcome: "started" } as const;
  });

  /**
   * Open review round `round`: the one write behind a human's request or ruling and CI's send-back.
   * One awaited `set-review-carry` (clearing a stop, waiving a stuck round), so a caller's stage
   * move can never land before it.
   */
  const openReviewRound = Effect.fn("board-supervisor-openReviewRound")(function* (input: {
    readonly cardId: BoardCardId;
    readonly round: number;
    readonly reason: string;
    readonly stuckRound?: number;
    readonly carry?: BoardReviewCarry;
    /** Only a plain "Another review round": the requested round reviews the whole branch. */
    readonly forceFullRound?: boolean;
  }) {
    return yield* dispatchLanded({
      type: "board.card.set-review-carry",
      commandId: yield* commandId(input.reason),
      cardId: input.cardId,
      runThroughRound: input.round,
      clearStopAfterRound: true,
      ...(input.stuckRound === undefined ? {} : { stuckWaivedThrough: input.stuckRound }),
      ...(input.carry === undefined ? {} : { carry: { round: input.round, entry: input.carry } }),
      ...(input.forceFullRound === true ? { forceFullRound: true as const } : {}),
      createdAt: yield* nowIso,
    });
  });

  /**
   * "Another review round" / "Request review" from every entry point. The override is written
   * first, server-side: moving first would re-plan a converged loop and bounce the card back or
   * open an empty conversation. Request-scoped and total: every refusal is a sentence the card
   * shows. With no review completions it resolves to round 1.
   */
  const requestReviewRound = Effect.fn("board-supervisor-requestReviewRound")(function* (
    cardId: BoardCardId,
    carry?: BoardRequestReviewRoundInput["carry"] | undefined,
    /** Who ruled a carry. A human's button; the adjudicator's automatic settle (T3O-151); or an
        agent a human asked, through `board_move_card`'s `resolveStuckReview`. */
    decidedBy: BoardReviewCarryDecidedBy = "human",
  ) {
    const card = yield* readCard(cardId);
    if (card === null || card.archivedAt !== null) return { outcome: "unknown-card" } as const;
    const board = yield* readBoard;
    const reviewStage = boardStageWithRole(board, "review");
    // No loop to run. Refused up front rather than after a move nothing can
    // execute.
    if (reviewStage === null) return { outcome: "no-review-stage" } as const;
    const stage = boardStageById(board, card.stage);
    const role = stage === null ? null : effectiveBoardStageRole(stage);
    // Done is excluded: leaving the done-role stage retires the pull request into history, so
    // pulling a merged card back would orphan it.
    if (role !== "review" && role !== "merge") return { outcome: "wrong-stage" } as const;
    // Nothing to review.
    if (card.worktree === null) return { outcome: "no-branch" } as const;
    // One step at a time, the decider's own invariant. This is also what
    // keeps an armed merge-conflict fix from being superseded mid-rebase: a
    // conflict fix IS a live step, so the button is disabled rather than
    // killing a rebase someone is halfway through.
    const live = boardCardStepState(board, card.id);
    if (live !== null && !isBoardTerminalStepStatus(live.status)) {
      return { outcome: "step-running" } as const;
    }

    // A stuck loop takes a ruling, never a plain request: a fresh
    // round would only re-raise the same dispute. A ruling on a loop that is
    // not stuck is a stale client.
    const completions = boardCardStepCompletions(board, card.id);
    const stuck = boardReviewStuckState({ completions, overrides: card.reviewOverrides });
    if (carry === undefined && stuck !== null) return { outcome: "stuck" } as const;
    if (carry !== undefined && stuck === null) return { outcome: "not-stuck" } as const;

    // One past the highest round the loop has entered — the same number the
    // decider clamps to, so the write it validates is the write it was sent.
    const round = boardReviewRoundsStarted({ completions, liveStepId: null }) + 1;

    // A Merge click that hit a conflict leaves the merge ARMED, and a card must
    // not walk back through review still armed — the stale-base return disarms
    // for exactly this reason, and this is the same trip for a different cause.
    disarmPendingMerge(card.id);

    const landed = yield* openReviewRound({
      cardId: card.id,
      round,
      reason: "request-review-round",
      ...(carry === undefined || stuck === null
        ? { forceFullRound: true }
        : {
            stuckRound: stuck.round,
            carry: boardReviewCarryFromStuck({
              round: stuck.round,
              findings: stuck.findings,
              ruling: carry.ruling,
              note: carry.note,
              ...(decidedBy === "human" ? {} : { decidedBy }),
            }),
          }),
    });
    if (!landed) return { outcome: "failed" } as const;

    // The only record of WHY. `card-moved` says where, never why, and a
    // card jumping from Ready for merge back to Code review with no account of
    // itself reads as a drag that silently snapped back.
    yield* dispatch({
      type: "board.card.record-note",
      commandId: yield* commandId("request-review-round-note"),
      cardId: card.id,
      kind: "card-review-round-requested",
      detail:
        carry !== undefined && stuck !== null && decidedBy !== "human"
          ? reviewRulingNote({ decidedBy, ruling: carry.ruling, note: carry.note, stuck, round })
          : carry?.ruling === "fix"
            ? `Asked for the stuck findings to be fixed in review round ${round}.`
            : carry?.ruling === "dismiss"
              ? `Ruled the stuck findings not issues and requested review round ${round}.`
              : round === 1
                ? "Requested a first review round on this branch."
                : `Requested review round ${round} on this branch.`,
      createdAt: yield* nowIso,
    });
    // T3o: a ruling no human made goes on the decision log too, so the owner sees it (T3O-151).
    if (carry !== undefined && stuck !== null && decidedBy !== "human") {
      yield* dispatchOptional({
        type: "board.card.record-decisions",
        commandId: yield* commandId("review-ruling-decision"),
        cardId: card.id,
        decisions: [
          reviewRulingDecision({ decidedBy, ruling: carry.ruling, note: carry.note, stuck, round }),
        ],
        stepId: stuckRoundStepId(completions, stuck.round),
        threadId: null,
        createdAt: yield* nowIso,
      });
    }

    // Skipped when the card is already there, which is what makes the
    // converged-in-place case the same call: the update above is enough, and a
    // move to the stage the card is on would be refused anyway.
    if (card.stage !== reviewStage.stageId) {
      yield* dispatch({
        type: "board.card.move",
        commandId: yield* commandId("request-review-round-move"),
        cardId: card.id,
        toStage: reviewStage.stageId,
        override: true,
        createdAt: yield* nowIso,
      });
    }
    yield* schedule();
    return { outcome: "started" as const, round };
  });

  const handleTurnCompleted = Effect.fn("board-supervisor-handleTurnCompleted")(function* (
    /** Read by the caller, which needs the same board to decide whether this is
        even a board thread — see `handleTurnEnded`. */
    board: BoardState,
    threadId: ThreadId,
    /** The turn that just ENDED, off the runtime event. Optional because the
        base event schema makes it optional and not every adapter stamps it. */
    completedTurnId: string | undefined,
  ) {
    const found = stepThreadCard(board, threadId);
    if (found === null) return;
    if (found.state.status !== "running" && found.state.status !== "awaiting-input") return;
    // Only a SUCCEEDED completion, not one a reopen superseded, hands the step to the completion
    // handler for good. A `failed`/`blocked` one must not disarm death detection: a retry thread
    // that dies silently after a recovery nudge still needs recovering here.
    if (pinnedSuccess(board, found.card.id, found.state)) return;
    const shell = yield* liveThread(threadId);
    // Another turn is live, typically a recovery nudge; its own completion re-runs this. Compared
    // by identity, because the projection usually still names the just-ended turn as live. Without
    // a `turnId`, presence is the conservative test. A nudge racing past this is bounded by the
    // recovery ceiling.
    const liveTurnId = shell?.activeTurnRef ?? null;
    const namedByAnotherTurn =
      liveTurnId !== null && (completedTurnId === undefined || liveTurnId !== completedTurnId);
    // A human's message sent while the previous turn was finishing has no turn id yet, so the
    // identity test misses it; `supersededByPendingTurn` reads the requested-but-unstarted turn.
    // Checked second (it costs a query) and independently of the possibly stale shell.
    if (
      (namedByAnotherTurn || (yield* supersededByPendingTurn(found.state))) &&
      !(shell?.awaitingUserInput ?? false)
    ) {
      return;
    }
    if (shell !== undefined && shell.awaitingUserInput) {
      // Triage and adjudication never wait on a human. An attempt
      // already answered is resuming: the projection may still show the
      // question.
      if (found.state.status === "running" && isReviewDecidingStep(found.state)) {
        if (!answeredReviewQuestion(found.state)) {
          yield* handleReviewStepQuestion(found.card, found.state);
        }
        return;
      }
      // A proper structured question — "Input needed", not a failure, no retry
      // consumed. Move (or keep) the step on the human gate. A no-op when
      // it is already awaiting-input.
      if (found.state.status === "running") {
        if (yield* answerReopenedQuestion(found.card, found.state)) return;
        if (yield* steerPlanReviewPolicy(found.card.id)) return;
        yield* parkStepForInput({ card: found.card, state: found.state, reason: "question" });
      }
      return;
    }
    // Parked by its own `blocked` report and unanswered (an answer resumes it first): it waits on a
    // person, not on recovery or check-ins, which looped overnight (T3O-150). An old blocked row
    // can pin a later park, erring toward a person; `deliverReopenedAutoPlan` needs a running step.
    if (parkedByBlockedReport(board, found.card.id, found.state)) {
      backgroundWaits.delete(String(threadId));
      yield* steerPlanReviewPolicy(found.card.id);
      return;
    }
    // Ended to wait on its own background work: a wait, not a stop, supervised by the timeout
    // sweep's check-ins rather than recovery. A usage limit is checked first. A parked unattended
    // step goes back to running, since the sweep only checks in on running steps. A
    // human-in-the-loop run still parks on a monitor.
    const backgroundLiveness = shell?.backgroundWork ?? null;
    if (
      backgroundLiveness !== null &&
      (backgroundLiveness === "working" || !found.state.humanInLoop)
    ) {
      if (!found.state.humanInLoop) {
        if (yield* parkForUsageLimit(found)) {
          backgroundWaits.delete(String(threadId));
          return;
        }
        if (found.state.status !== "running" && !(yield* resumeParkedStep(threadId))) return;
        yield* noteBackgroundTurnEnd(found, threadId);
      }
      return;
    }
    backgroundWaits.delete(String(threadId));
    // A turn that hit a usage limit parks with the reopened prompt still pending: sent now it would
    // only fail a turn. The resumed turn's end delivers it.
    if (
      !found.state.humanInLoop &&
      reopenedPromptPending(found.state) &&
      (yield* parkForUsageLimit(found))
    ) {
      return;
    }
    if (yield* deliverReopenedAutoPlan(found.card, found.state)) return;
    if (yield* steerPlanReviewPolicy(found.card.id)) return;
    // The one free turn-ending a human's turn bought: spent here only, since the timeout sweep also
    // reaches `recoverStep` and must still catch a hung agent. One ending, then supervision
    // resumes; an open-ended suppression could never be cleared.
    if (found.state.humanTurnAt !== null) {
      yield* dispatchOptional({
        type: "board.card.note-human-turn",
        commandId: yield* commandId("consume-human-turn"),
        cardId: found.card.id,
        stepId: found.state.stepId,
        at: null,
        createdAt: yield* nowIso,
      });
      return;
    }
    // A human-in-the-loop run that ends a turn is waiting on the human, not dead: no recovery, no
    // attempt spent. Park it so the card stops showing as worked on, recording whether it ended on
    // a prose question, since agents ask in prose despite the envelope.
    if (found.state.humanInLoop) {
      // Already parked and still parked: re-deciding the reason would churn a
      // delta per turn.completed for no change.
      if (found.state.status === "awaiting-input") return;
      yield* parkStepForInput({
        card: found.card,
        state: found.state,
        reason: (yield* endedWithQuestion(found.state)) ? "question" : "stopped",
      });
      return;
    }
    // The usage-limit park, only for unattended steps: a human-in-the-loop stop is waiting on a
    // person, and waking it could push an unanswered question back into work. Fires only on a limit
    // with a reset time; otherwise falls through to recovery.
    if (yield* parkForUsageLimit(found)) return;
    // Enough to diagnose a stall nudge sent while background work still ran (T3O-142).
    yield* Effect.logInfo("board supervisor: turn ended without completing; recovering", {
      cardId: found.card.id,
      stepId: found.state.stepId,
      threadId,
      completedTurnId: completedTurnId ?? null,
      sessionStatus: shell?.sessionStatus ?? null,
      activeTurnRef: shell?.activeTurnRef ?? null,
      backgroundWork: shell?.backgroundWork ?? null,
    });
    // Unattended, running with no question → died mid-work. Awaiting-input with no pending
    // question and no blocked report (a cancelled question, say) → nobody is waiting on it;
    // either way death detection is re-armed.
    yield* recoverStep(found);
  });

  /**
   * A turn ending, for every thread on the machine. One board read serves the step handler and the
   * release sweep, which runs only for a thread the board owns (any live link or an abandoned
   * thread): a turn ending is what unblocks a release, and foreign threads would make it costly.
   */
  const handleTurnEnded = Effect.fn("board-supervisor-handleTurnEnded")(function* (
    threadId: ThreadId,
    completedTurnId: string | undefined,
  ) {
    const board = yield* readBoard;
    // The interrupted interview run's end is the steer's to follow, not an
    // ending. Any turn end clears the marker: the projection that named the run
    // may have been stale, and the steer turn's own end must be read.
    const steeredRun = steeredThreads.get(String(threadId));
    steeredThreads.delete(String(threadId));
    boardInterruptedRuns.delete(String(threadId));
    if (steeredRun === undefined || completedTurnId !== steeredRun) {
      yield* handleTurnCompleted(board, threadId, completedTurnId);
    }
    // Retired links count: their thread still has to be settled.
    const owned =
      board.cards.some((card) =>
        card.threadLinks.some((link) => link.threadId === threadId && link.tombstonedAt === null),
      ) || abandonedThreads.has(String(threadId));
    if (!owned) return;
    yield* releaseFinishedThreads;
  });

  /** A rail row for something auto-planning did, or could not do. */
  const autoPlanNote = Effect.fn("board-supervisor-autoPlanNote")(function* (
    cardId: BoardCardId,
    detail: string,
  ) {
    yield* dispatch({
      type: "board.card.record-note",
      commandId: yield* commandId("auto-plan-note"),
      cardId,
      kind: "card-auto-planned",
      detail,
      createdAt: yield* nowIso,
    });
  });

  /**
   * End a pending auto-plan request without approving anything. The
   * card goes back to ordinary planning: later runs are human-in-the-loop
   * again, their plan waits on the gate, and the Auto-plan button is back.
   */
  const endAutoPlan = Effect.fn("board-supervisor-endAutoPlan")(function* (
    cardId: BoardCardId,
    detail: string,
    /** A human caused the stop: Auto-plan goes off with the run. */
    options: { readonly turnOff?: boolean } = {},
  ) {
    const ended = yield* dispatchOptional({
      type: "board.card.end-auto-plan",
      commandId: yield* commandId("end-auto-plan"),
      cardId,
      ...(options.turnOff === true ? { turnOff: true } : {}),
      createdAt: yield* nowIso,
    });
    if (ended) yield* autoPlanNote(cardId, detail);
  });

  /** An `awaiting-input` step its own thread parked with a `blocked` report since its last
      start or nudge. Triage and adjudication never wait on a person and keep their recovery. */
  const parkedByBlockedReport = (
    board: BoardState,
    cardId: BoardCardId,
    state: BoardCardStepState,
  ): boolean => {
    if (state.status !== "awaiting-input" || isReviewDecidingStep(state)) return false;
    const since = state.lastNudgeAt ?? state.startedAt;
    return boardCardStepCompletions(board, cardId).some(
      (entry) =>
        entry.stepId === state.stepId &&
        entry.outcome === "blocked" &&
        entry.threadId !== null &&
        entry.threadId === state.threadId &&
        (since === null || isAfter(entry.completedAt, since)),
    );
  };

  /** The step's recorded `succeeded` completion, or undefined. */
  const stepSuccess = (board: BoardState, cardId: BoardCardId, state: BoardCardStepState) =>
    boardCardStepCompletions(board, cardId).find(
      (entry) => entry.stepId === state.stepId && entry.outcome === "succeeded",
    );

  /** The step succeeded and no reopen has superseded that completion since. */
  const pinnedSuccess = (board: BoardState, cardId: BoardCardId, state: BoardCardStepState) => {
    const existing = stepSuccess(board, cardId, state);
    return existing !== undefined && !boardCompletionReopened(existing, state);
  };

  /** The plan step is running again after a finish the agent has not repeated: reopened by an
      Auto-plan toggle or by a late plan review, whose subagents a steer would stop. */
  const stillReopenedPlanStep = (board: BoardState, card: BoardCard) => {
    const state = boardCardStepState(board, card.id);
    return (
      state !== null &&
      state.stepId === card.stage &&
      state.status === "running" &&
      boardCompletionReopened(stepSuccess(board, card.id, state), state)
    );
  };

  /** Turning Auto-plan on reopened this step, the run is still pending and the agent has not
      finished again. A running review owns the thread: a stale reopen stamp sends nothing. */
  const reopenedForAutoPlan = (
    board: BoardState,
    settings: BoardSettings,
    card: BoardCard,
    state: BoardCardStepState,
  ) =>
    isBoardCardAutoPlanPending(card) &&
    boardCompletionReopenedByAutoPlan(stepSuccess(board, card.id, state), state) &&
    planReviewUnderwayStep({ board, card, settings }) === null;

  /** The reopened step's Auto-plan prompt has not gone out since the latest reopen. Its own
      stamp, since check-ins and human turns move `lastNudgeAt`. */
  const reopenedPromptPending = (state: BoardCardStepState) =>
    state.reopenedAt !== undefined &&
    (state.reopenedPromptAt === undefined || state.reopenedPromptAt < state.reopenedAt);

  /** Record that the reopened step's Auto-plan prompt went out, so it goes out once. No
      recovery budget is spent. */
  const recordReopenedDelivery = Effect.fn("board-supervisor-recordReopenedDelivery")(function* (
    state: BoardCardStepState,
  ) {
    return yield* dispatchOptional({
      type: "board.card.check-in-step",
      commandId: yield* commandId("auto-plan-reopened-delivered"),
      cardId: state.cardId,
      stepId: state.stepId,
      charged: false,
      progressed: false,
      reopenedPrompt: true,
      createdAt: yield* nowIso,
    });
  });

  /**
   * A step Auto-plan reopened gets its prompt when the agent's current turn ends, never mid-turn:
   * interrupting or steering would stop running plan-review subagents. True when it went out.
   */
  const deliverReopenedAutoPlan = Effect.fn("board-supervisor-deliverReopenedAutoPlan")(function* (
    card: BoardCard,
    state: BoardCardStepState,
    options?: { readonly idleOnly?: boolean },
  ) {
    if (state.reopenedAt === undefined) return false;
    const board = yield* readBoard;
    const current = board.cards.find((candidate) => candidate.id === card.id);
    const live = boardCardStepState(board, card.id);
    if (current === undefined || live === null || live.threadId === null) return false;
    if (live.stepId !== state.stepId || live.status !== "running") return false;
    if (
      !reopenedPromptPending(live) ||
      !reopenedForAutoPlan(board, yield* boardSettings, current, live)
    ) {
      return false;
    }
    // From the timeout sweep the turn may still be live. Not checked at a turn end, where the
    // projection usually still names the just-ended turn.
    if (options?.idleOnly === true) {
      const shell = yield* liveThread(live.threadId).pipe(Effect.orElseSucceed(() => undefined));
      if (shell === undefined || shell.activeTurnRef != null) return false;
    }
    // Stamped only once the send lands, so a failed send stays pending for the next turn end or
    // sweep. The supervisor's single worker means no second delivery can race this one.
    const sent = yield* optional(
      "thread.send",
      threads.send({
        commandId: yield* commandId("auto-plan-reopened-prompt"),
        threadId: live.threadId,
        text: boardAutoPlanInstruction(automationIn(board, current).autoSignOff.value, {
          reopened: true,
        }),
        attachments: [],
        runtimeMode: live.runtimeMode,
        interactionMode: "default",
      }),
    );
    if (!sent) return false;
    yield* recordReopenedDelivery(live);
    return true;
  });

  /**
   * A question on a step Auto-plan reopened, asked before its prompt went out, is answered with
   * that prompt instead of parking. Once delivered, a later question parks like any Auto-plan
   * question, so an agent that keeps asking cannot loop on unattended turns.
   */
  const answerReopenedQuestion = Effect.fn("board-supervisor-answerReopenedQuestion")(function* (
    card: BoardCard,
    state: BoardCardStepState,
  ) {
    if (state.threadId === null || !reopenedPromptPending(state)) return false;
    const board = yield* readBoard;
    const current = board.cards.find((candidate) => candidate.id === card.id);
    if (
      current === undefined ||
      !reopenedForAutoPlan(board, yield* boardSettings, current, state)
    ) {
      return false;
    }
    const answered = yield* threads
      .answerPendingInput({
        commandId: yield* commandId("auto-plan-reopened-answer"),
        threadId: state.threadId,
        text: boardAutoPlanInstruction(automationIn(board, current).autoSignOff.value, {
          reopened: true,
        }),
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logWarning("board supervisor: answerPendingInput failed", error),
        ),
        Effect.orElseSucceed(() => false),
      );
    if (answered) yield* recordReopenedDelivery(state);
    return answered;
  });

  /**
   * Auto-plan turned on after the agent marked planning finished. A thread still working is
   * handed over: the step reopens and the prompt goes out when its turn ends (or answers its
   * question now), so the agent's next completion approves and builds. A finished thread is left
   * alone; turning Auto-plan on never approves by itself.
   */
  const reopenFinishedPlanning = Effect.fn("board-supervisor-reopenFinishedPlanning")(function* (
    card: BoardCard,
    options: { readonly ownToggle: boolean },
  ) {
    const board = yield* readBoard;
    const state = boardCardStepState(board, card.id);
    const threadId = state?.threadId ?? null;
    const read =
      threadId === null
        ? { reached: true as const, shell: undefined }
        : yield* liveThread(threadId).pipe(
            Effect.map((shell) => ({ reached: true as const, shell })),
            Effect.orElseSucceed(() => ({ reached: false as const, shell: undefined })),
          );
    // Unreachable is not finished: deciding either way could restart or interrupt a live thread.
    if (!read.reached) {
      // Group re-evaluations repeat while the worker is away; only the card's own toggle says so.
      if (!options.ownToggle) return null;
      yield* autoPlanNote(
        card.id,
        "Auto-plan is on, but the planning thread could not be reached, so nothing was changed. Turn Auto-plan off and on again once its machine is back.",
      );
      return null;
    }
    const shell = read.shell;
    const requestedTurn =
      threadId === null || shell === undefined
        ? null
        : yield* threads
            .pendingTurnStartAt(threadId)
            .pipe(Effect.catchCause(() => Effect.succeed(null)));
    const active =
      shell !== undefined &&
      (shell.alive ||
        shell.sessionStatus === "starting" ||
        shell.backgroundWork !== null ||
        requestedTurn !== null);
    if (state !== null && state.status === "running" && (shell === undefined || !active)) {
      // Reopened earlier and its thread has since stopped: nothing to interrupt.
      const result = yield* startOrSteerAutoPlan(card);
      return result.outcome === "refused" ? null : result.outcome;
    }
    if (threadId === null || shell === undefined || !active) {
      yield* autoPlanNote(
        card.id,
        "Auto-plan is on, but planning had already finished, so nothing was sent. The plan waits for your approval.",
      );
      return null;
    }
    const refusal = yield* dispatchRefusal({
      type: "board.card.mark-auto-plan",
      commandId: yield* commandId("auto-plan-reopen"),
      cardId: card.id,
      reopenFinished: true,
      createdAt: yield* nowIso,
    });
    if (refusal !== null) {
      if (options.ownToggle) {
        yield* autoPlanNote(
          card.id,
          `Auto-plan is on, but planning could not be reopened, so nothing was sent: ${refusal}`,
        );
      }
      return null;
    }
    const reopened = boardCardStepState(yield* readBoard, card.id);
    if (reopened === null) return null;
    if (reopened.humanInLoop) {
      yield* dispatchOptional({
        type: "board.card.retune-step",
        commandId: yield* commandId("auto-plan-retune"),
        cardId: card.id,
        stepId: reopened.stepId,
        humanInLoop: false,
        createdAt: yield* nowIso,
      });
    }
    yield* autoPlanNote(
      card.id,
      "Auto-plan is on: planning had been marked finished, so it was reopened. The agent is told when its current turn ends, and its next finish counts.",
    );
    if (!shell.awaitingUserInput) return "steered" as const;
    const answered = yield* threads
      .answerPendingInput({
        commandId: yield* commandId("auto-plan-reopened-answer"),
        threadId,
        text: boardAutoPlanInstruction(automationIn(board, card).autoSignOff.value, {
          reopened: true,
        }),
      })
      .pipe(
        Effect.map((landed) => ({ landed, error: null })),
        Effect.catch((error) => Effect.succeed({ landed: false, error: error.detail })),
      );
    if (answered.landed) {
      const live = boardCardStepState(yield* readBoard, card.id);
      if (live !== null) yield* recordReopenedDelivery(live);
      return "steered" as const;
    }
    // No question left to answer: the turn-end handover still applies.
    if (answered.error === null) return "steered" as const;
    yield* endAutoPlan(
      card.id,
      `Auto-plan could not reach the planning thread, so nothing will be planned automatically: ${answered.error}`,
    );
    // Undo only what this reopen did: the stage's own stance comes back, and a step that was
    // already running (re-armed) keeps running rather than pinning the old finish.
    const desired = resolveBoardStageExecution(
      yield* boardSettings,
      card.stage,
      boardProjectStageConfig(board, card.projectId),
    ).humanInLoop;
    const undone = boardCardStepState(yield* readBoard, card.id);
    if (undone !== null && undone.humanInLoop !== desired) {
      yield* dispatchOptional({
        type: "board.card.retune-step",
        commandId: yield* commandId("auto-plan-reopen-undo-retune"),
        cardId: card.id,
        stepId: reopened.stepId,
        humanInLoop: desired,
        createdAt: yield* nowIso,
      });
    }
    if (state?.status === "succeeded") {
      yield* dispatchOptional({
        type: "board.card.settle-step",
        commandId: yield* commandId("auto-plan-reopen-undo"),
        cardId: card.id,
        stepId: reopened.stepId,
        outcome: "succeeded",
        createdAt: yield* nowIso,
      });
    }
    return null;
  });

  /**
   * T3o: the split gate's action: a split approved during the plan review, applied now the
   * planning step has completed this stay (T3O-105, T3O-115). A refusal clears it with a note, so
   * the split gate asks again.
   */
  const fireDeferredSplitApproval = Effect.fn("board-supervisor-fireDeferredSplitApproval")(
    function* (cardId: BoardCardId) {
      const card = yield* readCard(cardId);
      const approval = card?.pendingSplitApproval;
      if (approval === undefined) return gateNotDue;
      const refused = yield* dispatchRefusal({
        type: "board.plans.approve",
        commandId: yield* commandId("split-approved-after-review"),
        cardId,
        autoBuild: approval.autoBuild,
        mergeTarget: approval.mergeTarget,
        ...(approval.autoPlan === undefined ? {} : { autoPlan: approval.autoPlan }),
        ...(approval.autoSignOff === undefined ? {} : { autoSignOff: approval.autoSignOff }),
        ...(approval.autoMerge === undefined ? {} : { autoMerge: approval.autoMerge }),
        createdAt: yield* nowIso,
      });
      // A fault rather than a refusal leaves the approval on the card; clear it all the same.
      const after = refused === null ? yield* readCard(cardId) : null;
      if (refused === null && after?.pendingSplitApproval === undefined) return gateActed;
      yield* dispatchOptional({
        type: "board.split.record-approval-refused",
        commandId: yield* commandId("split-approval-refused"),
        cardId,
        detail: refused ?? "The split could not be approved.",
        createdAt: yield* nowIso,
      });
      return refused === null
        ? gateBlocked("fault", "The split could not be approved.")
        : gateBlocked("move-refused", refused);
    },
  );

  /**
   * T3o: the sign-off gate's action (T3O-115): move a card whose single plan is finished, and
   * reviewed when review is on, to Ready, whoever planned it. The build gate takes it from there.
   */
  const approvePlannedCard = Effect.fn("board-supervisor-approvePlannedCard")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const live = board.cards.find((candidate) => candidate.id === card.id);
    if (live === undefined || live.stage !== card.stage) return gateNotDue;
    const next = boardNextStageId(board, live.stage, live.projectId);
    if (next === null) return gateNotDue;
    const moved = yield* dispatchOutcome({
      type: "board.card.move",
      commandId: yield* commandId("auto-plan-approve"),
      cardId: live.id,
      toStage: next,
      createdAt: yield* nowIso,
    });
    if (moved.kind !== "landed") return gateBlockedBy(moved);
    const after = yield* readCard(live.id);
    if (after === null || after.stage === live.stage) {
      return gateBlocked("fault", "The move to the next stage did not land.");
    }
    // The build gate takes it from here; acted on now rather than on the next tick.
    const ready = yield* readBoard;
    const signed = ready.cards.find((candidate) => candidate.id === live.id) ?? after;
    const settings = yield* boardSettings;
    if (boardGateDue({ board: ready, card: signed, settings })?.gate === "build") {
      yield* startAutoBuildCard(signed);
    } else {
      yield* autoPlanNote(
        live.id,
        automationIn(ready, signed).autoBuild.value
          ? "Auto sign-off approved the plan; it waits in Ready and builds itself once its dependencies are done."
          : "Auto sign-off approved the plan. It waits in Ready for you to start it.",
      );
    }
    return gateActed;
  });

  /**
   * T3o: the split-sign-off gate's action (T3O-115): Auto sign-off approves a proposed split with
   * the parent's own resolved toggles as the group's settings and the planner's merge target.
   * Auto-merge is left to the decider, which turns it on for an Auto-build split (T3O-154).
   */
  const autoApproveSplit = Effect.fn("board-supervisor-autoApproveSplit")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const live = board.cards.find((candidate) => candidate.id === card.id);
    if (live === undefined || !boardCardPendingSplit(board, live.id)) return gateNotDue;
    const resolved = automationIn(board, live);
    const approved = yield* dispatchOutcome({
      type: "board.plans.approve",
      commandId: yield* commandId("split-auto-approved"),
      cardId: live.id,
      autoBuild: resolved.autoBuild.value,
      mergeTarget: boardSplitRecommendationOf(board, live).mergeTarget,
      autoPlan: resolved.autoPlan.value,
      autoSignOff: resolved.autoSignOff.value,
      createdAt: yield* nowIso,
    });
    if (approved.kind !== "landed") return gateBlockedBy(approved);
    yield* autoPlanNote(live.id, "Split auto-approved (Auto sign-off).");
    return gateActed;
  });

  /**
   * T3o: the review-start gate's action (T3O-115). A review enabled only by the Settings default
   * is written onto the card first, which arms it, so the start is never refused for that.
   */
  const startPlanReviewGate = Effect.fn("board-supervisor-startPlanReviewGate")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const live = board.cards.find((candidate) => candidate.id === card.id);
    if (live === undefined) return gateNotDue;
    if (live.planReview?.enabled !== true) {
      const review = resolveCardPlanReview({ board, card: live, settings: yield* boardSettings });
      const armed = yield* dispatchOutcome({
        type: "board.card.update",
        commandId: yield* commandId("plan-review-arm"),
        cardId: live.id,
        planReview: { ...review, enabled: true },
        createdAt: yield* nowIso,
      });
      if (armed.kind !== "landed") return gateBlockedBy(armed);
    }
    const started = yield* dispatchOutcome({
      type: "board.plan-review.start",
      commandId: yield* commandId("plan-review-auto-start"),
      cardId: live.id,
      createdAt: yield* nowIso,
    });
    return started.kind === "landed" ? gateActed : gateBlockedBy(started);
  });

  /**
   * T3o: the review-settle gate's action (T3O-151): the adjudicator's Fix it on a deadlocked
   * round, through the same ruling path as the human's button. Never moves the card. A refused
   * write that leaves the loop no longer stuck was someone else settling it first: acted.
   */
  const settleStuckReviewGate = Effect.fn("board-supervisor-settleStuckReviewGate")(function* (
    card: BoardCard,
  ) {
    const stuckNow = Effect.gen(function* () {
      const board = yield* readBoard;
      const live = board.cards.find((candidate) => candidate.id === card.id);
      if (live === undefined) return null;
      const stuck = boardReviewStuckState({
        completions: boardCardStepCompletions(board, live.id),
        overrides: live.reviewOverrides,
      });
      return stuck === null ? null : { board, live, stuck };
    });
    const before = yield* stuckNow;
    if (before === null) return gateActed;
    const exec = resolveBoardStageExecution(
      yield* boardSettings,
      before.live.stage,
      boardProjectStageConfig(before.board, before.live.projectId),
    );
    if (
      !isBoardReviewStageExecution(exec) ||
      exec.disagreements !== "adjudicator" ||
      !boardReviewAutoSettleable({
        stuck: before.stuck,
        overrides: before.live.reviewOverrides,
        rounds: exec.rounds,
      })
    ) {
      return gateNotDue;
    }
    const result = yield* requestReviewRound(
      before.live.id,
      {
        ruling: "fix",
        note: "Triage and the adjudicator still disagreed after a second pass; the adjudicator's ruling stands.",
      },
      "adjudicator",
    );
    switch (result.outcome) {
      case "started":
        return gateActed;
      case "step-running":
        return gateBlocked("fault", "A step is still running on this card.");
      case "no-branch":
        return gateBlocked("fault", "The card has no branch to review.");
      default:
        return (yield* stuckNow) === null
          ? gateActed
          : gateBlocked("fault", `The automatic Fix it was refused (${result.outcome}).`);
    }
  });

  /**
   * T3o: the answer gate's action (T3O-115): reply to a question an unattended planning run asked
   * anyway, through its pending request or, when that did not survive, a new turn. Recorded on
   * the step either way, so the gate is never due twice for one wait.
   */
  const answerPlanningQuestion = Effect.fn("board-supervisor-answerPlanningQuestion")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const live = board.cards.find((candidate) => candidate.id === card.id);
    if (live === undefined) return gateNotDue;
    const state = boardCardStepThisStay(boardCardStepState(board, live.id), live);
    if (state === null || state.status !== "awaiting-input" || state.threadId === null) {
      return gateNotDue;
    }
    const failure = yield* steerPlanningThread(live.id, state, BOARD_AUTO_ANSWER_TEXT);
    if (failure !== null) return gateBlocked("fault", failure);
    const recorded = yield* dispatchOutcome({
      type: "board.card.check-in-step",
      commandId: yield* commandId("auto-answer"),
      cardId: live.id,
      stepId: state.stepId,
      charged: false,
      progressed: false,
      autoAnswered: true,
      createdAt: yield* nowIso,
    });
    if (recorded.kind !== "landed") return gateBlockedBy(recorded);
    yield* autoPlanNote(
      live.id,
      (state.autoAnswers ?? 0) + 1 >= BOARD_AUTO_ANSWER_LIMIT
        ? `The planning agent asked a question; the board told it to decide for itself. That is the auto-answer limit (${BOARD_AUTO_ANSWER_LIMIT}) for this step, so its next question waits for you.`
        : "The planning agent asked a question; the board told it to decide for itself and log the call as unclear.",
    );
    return gateActed;
  });

  /** T3o: the plan gate's action (T3O-115): mark the unattended run, then start the stage. */
  const startPlanningGate = Effect.fn("board-supervisor-startPlanningGate")(function* (
    card: BoardCard,
  ) {
    const live = yield* readCard(card.id);
    if (live === null || live.stage !== card.stage) return gateNotDue;
    yield* beginStageRun({ card: yield* markAutoPlanIfOn(live), onDemand: false });
    const board = yield* readBoard;
    const after = board.cards.find((candidate) => candidate.id === card.id);
    if (after === undefined) return gateNotDue;
    return boardCardStepThisStay(boardCardStepState(board, after.id), after) === null
      ? gateBlocked("fault", "The planning run did not start.")
      : gateActed;
  });

  /**
   * Start a card waiting before build because Auto-build is on, its own or its group's: an own
   * one as an `auto-build` move (begins no group), an inherited one as the group's move.
   */
  const startAutoBuildCard = Effect.fn("board-supervisor-startAutoBuildCard")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const live = board.cards.find((candidate) => candidate.id === card.id);
    const buildStage = boardStageWithRole(board, "build");
    const before = boardStageBeforeBuild(board);
    if (live === undefined || buildStage === null || before === null) return gateNotDue;
    if (live.stage !== before.stageId || live.archivedAt !== null) return gateNotDue;
    // The predicate's reading, so a legacy split parent's children inherit as the gate said.
    const resolved = boardGateFacts({
      board,
      card: live,
      settings: yield* boardSettings,
    }).automation;
    if (!resolved.autoBuild.value) return gateNotDue;
    const moved = yield* dispatchOutcome({
      type: "board.card.move",
      commandId: yield* commandId("auto-build"),
      cardId: live.id,
      toStage: buildStage.stageId,
      ...(resolved.autoBuild.source === "own" ? { cause: "auto-build" as const } : {}),
      createdAt: yield* nowIso,
    });
    return moved.kind === "landed" ? gateActed : gateBlockedBy(moved);
  });

  /**
   * T3o: whether a finished plan waits at a gate instead of riding the stage's auto-advance: an
   * unattended run's plan does, with a note saying why nothing was approved (T3O-115).
   */
  const planningWaitsAtGate = Effect.fn("board-supervisor-planningWaitsAtGate")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    if (!isBoardCardAutoPlanPending(card)) {
      // An unattended review finished the planning: its plan waits for a person.
      const state = boardCardStepThisStay(boardCardStepState(board, card.id), card);
      const review = resolveCardPlanReview({ board, card, settings: yield* boardSettings });
      if (state?.planReviewStartedAt === undefined || review.unattended !== true) return false;
      yield* autoPlanNote(card.id, "Plan review finished. The plan waits for your approval.");
      return true;
    }
    const plans = boardCardPlans(board, card.id).length;
    if (plans === 0) {
      yield* endAutoPlan(
        card.id,
        "Auto-plan finished without proposing a plan, so nothing was approved. Plan the card by hand, or turn Auto-plan off and on again.",
      );
      return true;
    }
    if (!automationIn(board, card).autoSignOff.value) {
      yield* autoPlanNote(
        card.id,
        plans >= 2
          ? "Auto-plan finished. The proposed split waits for your approval."
          : "Auto-plan finished. The plan waits for your approval.",
      );
    }
    return true;
  });

  // T3o: the gate sweep (T3O-115). Events call it for the cards they touched, the 30s tick and the
  // boot pass for every card; both ask the same predicate.
  // Typed, not inferred: an action reaches `beginStageRun`, which fires the merge gates (T3O-116).
  const gateSweep: { readonly fireDueGates: BoardFireDueGates } = makeBoardGateSweep({
    readBoard,
    readSettings: boardSettings,
    workerUnreachable: Effect.map(
      workerPausedNow,
      (paused) => (workerId: string) => paused(workerId as BoardWorkerId),
    ),
    nowMs: clockNowMs,
    actions: {
      plan: startPlanningGate,
      answer: answerPlanningQuestion,
      "review-start": startPlanReviewGate,
      "sign-off": approvePlannedCard,
      "split-sign-off": autoApproveSplit,
      split: (card) => fireDeferredSplitApproval(card.id),
      build: startAutoBuildCard,
      "review-settle": settleStuckReviewGate,
      "merged-done": settleMergedCard,
      merge: mergeGate,
    },
    recordBlock: Effect.fn("board-supervisor-recordGateBlock")(function* (cardId, gateBlock) {
      yield* dispatchOptional({
        type: "board.card.update",
        commandId: yield* commandId("gate-block"),
        cardId,
        gateBlock,
        createdAt: yield* nowIso,
      });
    }),
  });
  const fireDueGates: BoardFireDueGates = (cardIds) => gateSweep.fireDueGates(cardIds);

  /**
   * Stamp an unattended planning run: a leaf arriving in, or starting
   * a run in, planning with its Auto-plan on — its own, or its group's. Returns
   * the card the kickoff should use.
   */
  const markAutoPlanIfOn = Effect.fn("board-supervisor-markAutoPlanIfOn")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const planStage = boardStageWithRole(board, "plan");
    if (planStage === null || card.stage !== planStage.stageId) return card;
    if (isBoardCardAutoPlanPending(card) || boardCardGroupOf(board, card) !== null) return card;
    if (boardCardPendingSplit(board, card.id)) return card;
    if (!automationIn(board, card).autoPlan.value) return card;
    const marked = yield* dispatchOptional({
      type: "board.card.mark-auto-plan",
      commandId: yield* commandId("auto-plan-mark"),
      cardId: card.id,
      createdAt: yield* nowIso,
    });
    if (!marked) return card;
    const after = yield* readCard(card.id);
    return after?.autoPlan === undefined ? card : { ...card, autoPlan: after.autoPlan };
  });

  /**
   * Put a live planning thread on an unattended footing: retuned first, so an in-flight question
   * does not park it behind the steer. Null when the steer landed or is held for a usage limit,
   * else the reason, with the previous stance restored.
   */
  const steerPlanningThread = Effect.fn("board-supervisor-steerPlanningThread")(function* (
    cardId: BoardCardId,
    state: BoardCardStepState,
    text: string,
  ) {
    const threadId = state.threadId;
    if (threadId === null) return "the planning step has no thread";
    // T3o: the send alone would wake a suspended card's agent. Nothing is held in memory: the
    // lift re-runs the whole steer from the card's pending Auto-plan record (T3O-159).
    const steered = (yield* readBoard).cards.find((candidate) => candidate.id === cardId);
    if (steered !== undefined && isBoardCardSuspended(steered)) return null;
    const wasHumanInLoop = state.humanInLoop;
    if (wasHumanInLoop) {
      yield* dispatch({
        type: "board.card.retune-step",
        commandId: yield* commandId("auto-plan-retune"),
        cardId,
        stepId: state.stepId,
        humanInLoop: false,
        createdAt: yield* nowIso,
      });
    }
    if (state.status === "stalled" && state.stalledReason === "usage-limit") {
      deferredSteers.set(String(threadId), text);
      yield* autoPlanNote(
        cardId,
        "Auto-plan is on. The planning thread is waiting for a usage limit to lift; it gets the instruction then.",
      );
      return null;
    }
    const answered = yield* threads
      .answerPendingInput({
        commandId: yield* commandId("auto-plan-answer"),
        threadId,
        text,
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logWarning("board supervisor: answerPendingInput failed", error),
        ),
        Effect.orElseSucceed(() => false),
      );
    let failure: string | null = null;
    if (!answered) {
      const shell = yield* liveThread(threadId);
      if (shell?.activeTurnRef != null) {
        steeredThreads.set(String(threadId), shell.activeTurnRef);
        const interrupted = yield* optional(
          "thread.interrupt",
          threads.interrupt({ commandId: yield* commandId("auto-plan-interrupt"), threadId }),
        );
        if (!interrupted) steeredThreads.delete(String(threadId));
      }
      failure = yield* threads
        .send({
          commandId: yield* commandId("auto-plan-steer"),
          threadId,
          text,
          attachments: [],
          runtimeMode: state.runtimeMode,
          interactionMode: "default",
        })
        .pipe(
          Effect.as(null),
          Effect.catch((error) => Effect.succeed(error.detail)),
        );
    }
    if (failure !== null) {
      steeredThreads.delete(String(threadId));
      if (wasHumanInLoop) {
        yield* dispatchOptional({
          type: "board.card.retune-step",
          commandId: yield* commandId("auto-plan-restore"),
          cardId,
          stepId: state.stepId,
          humanInLoop: true,
          createdAt: yield* nowIso,
        });
      }
      return failure;
    }
    // Idempotent: the board's own send may already have resumed it.
    yield* resumeParkedStep(threadId);
    return null;
  });

  /**
   * Auto-plan turned on in Planning: steer the current non-terminal planning thread, never replace
   * it; start a fresh run only when there is none. A steer that fails ends the run record.
   */
  const startOrSteerAutoPlan = Effect.fn("board-supervisor-startOrSteerAutoPlan")(function* (
    card: BoardCard,
  ) {
    const refusal = yield* dispatchRefusal({
      type: "board.card.mark-auto-plan",
      commandId: yield* commandId("auto-plan"),
      cardId: card.id,
      createdAt: yield* nowIso,
    });
    if (refusal !== null) return { outcome: "refused", detail: refusal } as const;
    const board = yield* readBoard;
    const autoSignOff = automationIn(board, card).autoSignOff.value;
    const state = boardCardStepState(board, card.id);
    if (
      state !== null &&
      state.threadId !== null &&
      state.stepId === card.stage &&
      !isBoardTerminalStepStatus(state.status)
    ) {
      // T3o: a suspended card's thread is steered when the suspension lifts (T3O-159).
      const live = board.cards.find((candidate) => candidate.id === card.id);
      if (live !== undefined && isBoardCardSuspended(live)) {
        yield* autoPlanNote(
          card.id,
          "Auto-plan is on. The card is suspended, so the planning thread gets the instruction when it resumes.",
        );
        return { outcome: "steered" } as const;
      }
      yield* autoPlanNote(
        card.id,
        autoSignOff
          ? "Auto-plan is on: the agent decides what is left, and Auto sign-off approves its plan when it arrives."
          : "Auto-plan is on: the agent decides what is left, and its plan waits for your approval.",
      );
      const steered = yield* steerPlanningThread(
        card.id,
        state,
        boardAutoPlanInstruction(autoSignOff),
      );
      if (steered === null) return { outcome: "steered" } as const;
      yield* endAutoPlan(
        card.id,
        `Auto-plan could not reach the planning thread, so nothing will be planned automatically: ${steered}`,
      );
      return { outcome: "refused", detail: steered } as const;
    }
    const started = yield* dispatchRefusal({
      type: "board.card.start-stage-thread",
      commandId: yield* commandId("auto-plan-start"),
      cardId: card.id,
      createdAt: yield* nowIso,
    });
    if (started === null) {
      yield* autoPlanNote(card.id, "Auto-plan is on: an unattended planning run started.");
      return { outcome: "started" } as const;
    }
    // Nothing will run, so the record must not outlive the toggle.
    yield* endAutoPlan(card.id, `Auto-plan could not start a planning run: ${started}`);
    return { outcome: "refused", detail: started } as const;
  });

  /**
   * Auto-plan turned on while a plan review runs: never interrupt or steer, which would stop the
   * review's subagents. The run is recorded and the review turned unattended; the review-policy
   * steer tells the agent when it is idle or its turn ends (T3O-141).
   */
  const autoPlanDuringReview = Effect.fn("board-supervisor-autoPlanDuringReview")(function* (
    card: BoardCard,
  ) {
    const refusal = yield* dispatchRefusal({
      type: "board.card.mark-auto-plan",
      commandId: yield* commandId("auto-plan-review"),
      cardId: card.id,
      createdAt: yield* nowIso,
    });
    if (refusal !== null) return { outcome: "refused", detail: refusal } as const;
    const board = yield* readBoard;
    const live = board.cards.find((candidate) => candidate.id === card.id) ?? card;
    const state = boardCardStepState(board, card.id);
    // Retuned before the card updates land, so their stance arm sees no gap and sends no turn.
    const retuned = state !== null && state.humanInLoop;
    if (retuned) {
      yield* dispatchOptional({
        type: "board.card.retune-step",
        commandId: yield* commandId("auto-plan-review-retune"),
        cardId: card.id,
        stepId: state.stepId,
        humanInLoop: false,
        createdAt: yield* nowIso,
      });
    }
    const review = resolveCardPlanReview({ board, card: live, settings: yield* boardSettings });
    if (review.unattended) {
      yield* autoPlanNote(
        card.id,
        "Auto-plan is on: the plan review carries on, already unattended.",
      );
      return { outcome: "steered" } as const;
    }
    const updated = yield* dispatchRefusal({
      type: "board.card.update",
      commandId: yield* commandId("auto-plan-review-unattended"),
      cardId: card.id,
      planReview: {
        ...review,
        enabled: true,
        // Once the review is done a rounds edit is the card's own setting, so the step's is stale.
        rounds:
          state?.planReviewDoneAt === undefined
            ? (state?.planReviewRounds ?? review.rounds)
            : review.rounds,
        unattended: true,
      },
      createdAt: yield* nowIso,
    });
    if (updated === null) {
      yield* autoPlanNote(card.id, "Auto-plan is on: the plan review carries on, now unattended.");
      return { outcome: "steered" } as const;
    }
    if (retuned) {
      yield* dispatchOptional({
        type: "board.card.retune-step",
        commandId: yield* commandId("auto-plan-review-restore"),
        cardId: card.id,
        stepId: state.stepId,
        humanInLoop: true,
        createdAt: yield* nowIso,
      });
    }
    yield* endAutoPlan(
      card.id,
      `Auto-plan could not make the plan review unattended, so nothing will be planned automatically: ${updated}`,
    );
    return { outcome: "refused", detail: updated } as const;
  });

  /**
   * Auto-plan turned off for a card mid-planning: the step goes back
   * to the stage's own stance, the run record ends, and a running interview is
   * told the user is back. A paused step is not sent anything — a turn would
   * resume it against the human's Stop.
   */
  const stopAutoPlanRun = Effect.fn("board-supervisor-stopAutoPlanRun")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const settings = yield* boardSettings;
    const state = boardCardStepState(board, card.id);
    // A running review keeps going as set: no turn, and its Unattended stays on (T3O-141).
    if (state !== null && planReviewUnderwayStep({ board, card, settings }) !== null) {
      const exec = resolveBoardStageExecution(
        settings,
        card.stage,
        boardProjectStageConfig(board, card.projectId),
      );
      const unattended = reviewRunsUnattended(card, state);
      // The stance once the run has ended: the run itself still reads as pending here.
      const desired = unattended ? false : (card.humanInLoop ?? exec.humanInLoop);
      if (desired !== state.humanInLoop) {
        yield* dispatchOptional({
          type: "board.card.retune-step",
          commandId: yield* commandId("auto-plan-off-retune"),
          cardId: card.id,
          stepId: state.stepId,
          humanInLoop: desired,
          createdAt: yield* nowIso,
        });
      }
      yield* endAutoPlan(
        card.id,
        unattended
          ? "Auto-plan is off: the plan review carries on as set; Unattended stays on until you turn it off."
          : "Auto-plan is off: the plan review carries on as set.",
      );
      return;
    }
    if (state !== null && state.stepId === card.stage && !isBoardTerminalStepStatus(state.status)) {
      const desired = resolveBoardStageExecution(
        settings,
        card.stage,
        boardProjectStageConfig(board, card.projectId),
      ).humanInLoop;
      if (desired !== state.humanInLoop) {
        yield* dispatchOptional({
          type: "board.card.retune-step",
          commandId: yield* commandId("auto-plan-off-retune"),
          cardId: card.id,
          stepId: state.stepId,
          humanInLoop: desired,
          createdAt: yield* nowIso,
        });
      }
      if (state.status === "running" && state.threadId !== null && desired) {
        const reopened = boardCompletionReopened(stepSuccess(board, card.id, state), state);
        // A reopened step's turn may be running plan-review subagents a steer would stop, and its
        // note still matters after that turn ends: queue it instead.
        yield* sendTurn({
          threadId: state.threadId,
          text: boardAutoPlanOffInstruction({ reopened }),
          runtimeMode: state.runtimeMode,
          ...(reopened ? {} : { delivery: "steer" as const }),
        });
      }
    }
    yield* endAutoPlan(
      card.id,
      "Auto-plan is off: planning continues with you, and the plan waits for your approval.",
    );
  });

  /**
   * Bring one card in line with its resolved Automation toggles. Idempotent per branch. Enforces "a
   * pending run record in the plan stage means Auto-plan is on".
   */
  const reevaluateCardAutomation = Effect.fn("board-supervisor-reevaluateCardAutomation")(
    function* (cardId: BoardCardId, changed: BoardAutomationChanged) {
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === cardId);
      if (card === undefined || card.archivedAt !== null) return null;
      if (boardCardGroupOf(board, card) !== null) {
        if (changed.autoMerge === true && (yield* cardAutoMergeArmed(card))) {
          yield* autoMergeArmedCard(card.id);
        }
        return null;
      }
      const resolved = automationIn(board, card);
      const stage = boardStageById(board, card.stage);
      const role = stage === null ? null : effectiveBoardStageRole(stage);
      const pending = isBoardCardAutoPlanPending(card);
      if (role === "plan") {
        // A running review is never interrupted, nor told to stop interviewing (T3O-141).
        if (
          resolved.autoPlan.value &&
          !pending &&
          planReviewUnderwayStep({ board, card, settings: yield* boardSettings }) !== null
        ) {
          if (boardCardPendingSplit(board, card.id)) return null;
          const result = yield* autoPlanDuringReview(card);
          return result.outcome === "refused" ? null : result.outcome;
        }
        const finished = boardCardPlanningFinished(board, card);
        // Only the card's own toggle reopens a finished step; a group re-evaluation never does.
        if (changed.autoPlan === true && resolved.autoPlan.value && !pending && finished) {
          if (boardCardPendingSplit(board, card.id)) return null;
          return yield* reopenFinishedPlanning(card, { ownToggle: true });
        }
        // Reopened by an earlier toggle or a late plan review: hand over at the turn end rather
        // than interrupt it.
        if (resolved.autoPlan.value && !pending && stillReopenedPlanStep(board, card)) {
          if (boardCardPendingSplit(board, card.id)) return null;
          return yield* reopenFinishedPlanning(card, { ownToggle: changed.autoPlan === true });
        }
        if (resolved.autoPlan.value && !pending && !finished) {
          if (boardCardPendingSplit(board, card.id)) return null;
          const result = yield* startOrSteerAutoPlan(card);
          return result.outcome === "refused" ? null : result.outcome;
        }
        if (!resolved.autoPlan.value && pending) {
          yield* stopAutoPlanRun(card);
          return "stopped" as const;
        }
        // T3o: every toggle a finished plan waits on is the gates' (T3O-115).
        const fired = yield* fireDueGates([card.id]);
        return fired.some(
          (entry) =>
            (entry.gate === "sign-off" || entry.gate === "split-sign-off") &&
            entry.outcome.kind === "acted",
        )
          ? ("approved" as const)
          : null;
      }
      const before = boardStageBeforeBuild(board);
      if (before !== null && card.stage === before.stageId) {
        const fired = yield* fireDueGates([card.id]);
        return fired.some((entry) => entry.gate === "build" && entry.outcome.kind === "acted")
          ? ("built" as const)
          : null;
      }
      if (
        (changed.autoMerge === true || changed.group === true) &&
        boardStageWithRole(board, "merge")?.stageId === card.stage &&
        (yield* cardAutoMergeArmed(card))
      ) {
        yield* autoMergeArmedCard(card.id);
        return "merged" as const;
      }
      return null;
    },
  );

  /**
   * A group's Automation settings changed, or it began: every child
   * that inherits is re-evaluated, best-effort and one by one, and the group's
   * rail gets one summary line. Children with their own value are untouched.
   */
  const reevaluateGroupChildren = Effect.fn("board-supervisor-reevaluateGroupChildren")(function* (
    groupId: BoardCardId,
    options: { readonly quiet?: boolean } = {},
  ) {
    const board = yield* readBoard;
    const group = board.cards.find((candidate) => candidate.id === groupId);
    if (group === undefined || group.archivedAt !== null) return;
    if (boardCardGroupOf(board, group) === null) return;
    const counts = new Map<string, number>();
    for (const child of boardCardActiveChildren(board, groupId)) {
      const outcome = yield* reevaluateCardAutomation(child.id, { group: true }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: group automation for a child failed", {
            cardId: child.id,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(null)),
        ),
      );
      if (outcome !== null) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
    }
    yield* cascadeUnblockedChildren(groupId);
    if (options.quiet === true || counts.size === 0) return;
    const words: Record<string, string> = {
      steered: "told to finish planning unattended",
      started: "started planning unattended",
      stopped: "back to planning with you",
      approved: "had their plan approved",
      built: "started building",
      merged: "merging",
    };
    const parts = [...counts.entries()].map(
      ([outcome, count]) =>
        `${count} ${count === 1 ? "card" : "cards"} ${words[outcome] ?? outcome}`,
    );
    yield* autoPlanNote(groupId, `Automation changed: ${parts.join("; ")}.`);
  });

  /**
   * A human answered the planning agent's question themselves: they
   * are planning with it, so the card's own Auto-plan goes off. The board's
   * own answer — the steer — carries `byBoard` and never reaches here.
   */
  const humanAnsweredPlanning = Effect.fn("board-supervisor-humanAnsweredPlanning")(function* (
    threadId: ThreadId,
  ) {
    const board = yield* readBoard;
    const found = stepThreadCard(board, threadId);
    if (found === null || found.card.archivedAt !== null) return;
    const stage = boardStageById(board, found.card.stage);
    if (stage === null || effectiveBoardStageRole(stage) !== "plan") return;
    if (!automationIn(board, found.card).autoPlan.value) return;
    const off = yield* dispatchOptional({
      type: "board.card.set-automation",
      commandId: yield* commandId("auto-plan-answered"),
      cardId: found.card.id,
      autoPlan: false,
      createdAt: yield* nowIso,
    });
    if (off) {
      yield* autoPlanNote(
        found.card.id,
        "You answered the planning agent, so Auto-plan is off and planning continues with you.",
      );
    }
  });

  /** The auto-plan instruction a usage-limited planning thread was waiting for. */
  /**
   * T3o: the engine's own limit resume runs a turn on the thread it armed, which a suspension
   * cannot disarm; on a suspended card that turn is stopped, and a deferred steer waits (T3O-159).
   */
  const holdSuspendedLimitResume = Effect.fn("board-supervisor-holdSuspendedLimitResume")(
    function* (threadId: ThreadId) {
      const found = stepThreadCard(yield* readBoard, threadId);
      if (found === null || !isBoardCardSuspended(found.card)) return false;
      yield* logged(
        "thread.interrupt",
        threads.interrupt({ commandId: yield* commandId("interrupt-suspended"), threadId }),
      );
      return true;
    },
  );

  /**
   * T3o: a lifted suspension re-runs the Auto-plan steer it held back (T3O-159). The steer's
   * first act retunes the step unattended, so a pending run on a step still human-in-the-loop
   * is one that was never steered, which survives a restart where an in-memory note would not.
   */
  const steerAutoPlanAfterLift = Effect.fn("board-supervisor-steerAutoPlanAfterLift")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined || card.archivedAt !== null || isBoardCardSuspended(card)) return;
    if (!isBoardCardAutoPlanPending(card)) return;
    const state = boardCardStepState(board, card.id);
    if (
      state === null ||
      state.threadId === null ||
      state.stepId !== card.stage ||
      isBoardTerminalStepStatus(state.status) ||
      !state.humanInLoop
    ) {
      return;
    }
    if (planReviewUnderwayStep({ board, card, settings: yield* boardSettings }) !== null) return;
    const failure = yield* steerPlanningThread(
      card.id,
      state,
      boardAutoPlanInstruction(automationIn(board, card).autoSignOff.value),
    );
    if (failure !== null) {
      yield* endAutoPlan(
        card.id,
        `Auto-plan could not reach the planning thread, so nothing will be planned automatically: ${failure}`,
      );
    }
  });

  const deliverDeferredSteer = Effect.fn("board-supervisor-deliverDeferredSteer")(function* (
    threadId: ThreadId,
  ) {
    const text = deferredSteers.get(String(threadId));
    if (text === undefined) return;
    deferredSteers.delete(String(threadId));
    const found = stepThreadCard(yield* readBoard, threadId);
    if (found === null || isBoardTerminalStepStatus(found.state.status)) return;
    yield* optional(
      "thread.send",
      threads.send({
        commandId: yield* commandId("auto-plan-steer-deferred"),
        threadId,
        text,
        attachments: [],
        runtimeMode: found.state.runtimeMode,
        interactionMode: "default",
      }),
    );
  });

  const handleStepCompleted = Effect.fn("board-supervisor-handleStepCompleted")(function* (
    event: Extract<BoardEvent, { type: "board.card-step-completed" }>,
  ) {
    const completion = event.payload.completion;
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === completion.cardId);
    const state = boardCardStepState(board, completion.cardId);
    if (card === undefined || state === null || state.stepId !== completion.stepId) return;
    if (isBoardTerminalStepStatus(state.status)) {
      // An already-settled step is normally an idempotent retry. A repaired completion changed the
      // ledger row the executor reads, so re-plan; `replanSettledStage` acts only on a `run` plan.
      if (event.payload.repaired === true) {
        // The phase that recorded the broken result is finished with its
        // thread, exactly as an intra-stage continuation is. Best-effort: a
        // thread still mid-turn (the agent repairing its own completion) is
        // refused by the settle guard and simply skipped.
        if (state.threadId !== null) {
          yield* optional(
            "thread.settle",
            threads.settle({
              commandId: yield* commandId("settle-repaired-phase"),
              threadId: state.threadId,
              auto: false,
            }),
          );
        }
        yield* replanSettledStage(card);
        return;
      }
      // A repeated review-phase success is the agent retrying after the continuation failed to
      // dispatch; re-plan, which is a no-op when nothing is left to run.
      if (completion.outcome === "succeeded" && settledReviewPhase(board, card, state)) {
        yield* replanSettledStage(card, { resume: true });
      }
      // T3o: a re-delivered success fires a gate the first delivery missed (T3O-105, T3O-115).
      yield* fireDueGates([card.id]);
      return;
    }
    // Refresh trigger: a step boundary in the review stage. The review loop
    // needs the PR open to post on, so this is both the moment the link most
    // likely first appears and a natural heartbeat that catches a PR merged or
    // closed out from under a running review.
    const stageRole = effectiveBoardStageRole(
      boardStageById(board, card.stage) ?? { stageId: card.stage, role: null },
    );
    if (stageRole === "review") {
      yield* refreshCardPullRequest(card);
    }

    switch (completion.outcome) {
      case "succeeded":
        yield* settleStep({ card, state, outcome: "succeeded" });
        // A succeeded retarget sync rebased the branch, so move the recorded base before
        // `continueStage` so the next round plans against it. A failed one leaves the base, so the
        // next round syncs again.
        if (parseReviewStepId(state.stepId)?.phase === "sync") {
          const retargetedTo = yield* resolveBaseRetargetTarget(card);
          if (retargetedTo !== null) {
            yield* dispatch({
              type: "board.card.record-base-ref",
              commandId: yield* commandId("record-base-ref"),
              cardId: card.id,
              baseRefName: retargetedTo,
              createdAt: yield* nowIso,
            });
          }
        }
        // A conflict fix's success finishes the merge a human asked for, gated on the pending-merge
        // arm (or an armed card), never just the stage. `get` reads which fix finished before
        // `delete` consumes it, and `delete` comes first so a stale arm can never cause an unasked
        // merge later.
        const finishedFix =
          stageRole === "merge" ? (mergeAwaitingConflictFix.get(String(card.id)) ?? null) : null;
        if (
          stageRole === "merge" &&
          (mergeAwaitingConflictFix.delete(String(card.id)) || (yield* cardAutoMergeArmed(card))) &&
          // T3o: a fix that lands under a suspension merges nothing; an armed card's merge gate
          // fires again on the lift (T3O-159).
          !isBoardCardSuspended((yield* readCard(card.id)) ?? card)
        ) {
          // Release the fix's thread first: left live, `hasLiveStageThread` would make the next
          // Merge click on a re-conflict open nothing while the card claims to be resolving.
          if (state.threadId !== null) {
            // Retired: the fix stays on the card as a past thread.
            yield* dispatch({
              type: "board.card.retire-thread",
              commandId: yield* commandId("retire-conflict-fix"),
              cardId: card.id,
              threadId: state.threadId,
              createdAt: yield* nowIso,
            });
          }
          yield* schedule();
          // Only a conflict fix passes the `viaConflictFix` bound. An unarmed card's fix hands its
          // merge to the ladder to wait out the checks its push re-ran; T3o: a conflict fix's too,
          // so it holds its base's merge queue through that wait (T3O-128).
          if (finishedFix !== null) {
            mergeAwaitingChecks.add(String(card.id));
          }
          const outcome = yield* attemptCardMerge(card.id, {
            viaConflictFix: finishedFix === "conflict",
          });
          // Record on the ladder only for armed cards. A re-conflict comes back `refused` (via
          // `viaConflictFix`), a hard stop: the fix already had its one attempt.
          const armed =
            mergeAwaitingChecks.has(String(card.id)) || (yield* cardAutoMergeArmed(card));
          if (armed) {
            yield* recordAutoMergeOutcome(card.id, outcome, { resetLadder: false });
          }
          // Nothing to report yet when another fix took over, when a CI fix's re-attempt went to
          // the ladder (pending checks by design), or when a readied draft waits on its CI.
          if (
            outcome.outcome !== "merged" &&
            outcome.outcome !== "conflict" &&
            outcome.outcome !== "checks-fix" &&
            outcome.outcome !== "queued" &&
            !mergeAwaitingChecks.has(String(card.id))
          ) {
            yield* dispatch({
              type: "board.card.record-note",
              commandId: yield* commandId("merge-refused"),
              cardId: card.id,
              kind: "card-merge-refused",
              // After a conflict fix a second conflict comes back `refused` (it passes
              // `viaConflictFix`), carrying the forge's text.
              detail: mergeFixRefusedNote(finishedFix, outcome),
              createdAt: yield* nowIso,
            });
          }
          // T3o: after the outcome is recorded, so a hard hold it wrote releases the base (T3O-128).
          yield* hintMergeQueue(card.id);
          return;
        }
        // T3o: a finished plan is the gates' (split, review start, sign-off), whoever planned it
        // (T3O-115). An automated card's plan never rides the stage's own auto-advance.
        if (stageRole === "plan") {
          const fired = yield* fireDueGates([card.id]);
          const planned = yield* readCard(card.id);
          if (fired.length > 0 || (planned !== null && (yield* planningWaitsAtGate(planned)))) {
            yield* releaseFinishedThreads;
            yield* schedule();
            return;
          }
        }
        // Ask the stage executor what runs next: complete (auto-advance) or the loop's next step.
        yield* continueStage({ card, state });
        // Ask for the threads left behind. Usually refused: the agent completes from inside its
        // turn, so its session is still running; the sweep on its `turn.completed` lands it.
        yield* releaseFinishedThreads;
        yield* schedule();
        return;
      case "failed":
        // A clean failure report still enters recovery: retry or escalate.
        yield* recoverStep({ card, state });
        return;
      case "blocked":
        // The agent needs a human: park the step on the gate. An agent
        // that reported `blocked` asked for a human by name.
        yield* parkStepForInput({ card, state, reason: "question" });
        return;
    }
  });

  /**
   * A step's thread asked a human a question: `awaiting-input` stops the card counting as stalled.
   * Driven by the runtime `user-input.requested` event, so it fires for every input request.
   */
  const handleInputRequested = Effect.fn("board-supervisor-handleInputRequested")(function* (
    threadId: ThreadId,
  ) {
    if (yield* stillOnSteeredRun(threadId)) return;
    if (boardInterruptedRuns.has(String(threadId))) return;
    const board = yield* readBoard;
    const watched = stepThreadCard(board, threadId);
    if (watched === null || watched.state.status !== "running") return;
    if (isReviewDecidingStep(watched.state)) {
      yield* handleReviewStepQuestion(watched.card, watched.state);
      return;
    }
    if (yield* answerReopenedQuestion(watched.card, watched.state)) return;
    if (yield* steerPlanReviewPolicy(watched.card.id)) return;
    yield* parkStepForInput({ card: watched.card, state: watched.state, reason: "question" });
  });

  /**
   * Nobody answers a triage or adjudication question: the board replies "decide it yourself" once
   * per attempt. If that cannot land or the agent asks again, interrupt and recover the step, which
   * charges the stall ladder, so a persistent asker ends `stalled`, never parked.
   */
  const handleReviewStepQuestion = Effect.fn("board-supervisor-handleReviewStepQuestion")(
    function* (card: BoardCard, state: BoardCardStepState) {
      const threadId = state.threadId;
      const answer = boardReviewQuestionAnswer(state.stepId, yield* reviewDisagreementsFor(card));
      if (threadId === null || answer === null) return;
      if (!answeredReviewQuestion(state)) {
        answeredReviewQuestions.set(state.cardId, `${state.stepId} ${state.attempt}`);
        const answered = yield* threads
          .answerPendingInput({
            commandId: yield* commandId("review-answer"),
            threadId,
            text: answer,
          })
          .pipe(
            Effect.tapError((error) =>
              Effect.logWarning("board supervisor: answerPendingInput failed", error),
            ),
            Effect.orElseSucceed(() => false),
          );
        if (answered) return;
      }
      const shell = yield* liveThread(threadId);
      if (shell?.activeTurnRef != null) {
        boardInterruptedRuns.add(String(threadId));
        const interrupted = yield* optional(
          "thread.interrupt",
          threads.interrupt({ commandId: yield* commandId("review-interrupt"), threadId }),
        );
        if (!interrupted) boardInterruptedRuns.delete(String(threadId));
      }
      yield* recoverStep({ card, state });
    },
  );

  /**
   * Clear a card's scheduled start through `board.card.update`; the resulting `board.card-updated`
   * is what acts on it, so clear-before-act is structural. A crash between leaves a cleared,
   * unstarted card the next pass starts, not a stale time that re-gates the next stage.
   */
  const clearCardSchedule = Effect.fn("board-supervisor-clearCardSchedule")(function* (
    card: BoardCard,
  ) {
    if (card.scheduledStartAt === null) return true;
    // OBSERVED, not fire-and-forget: a refused clear must not be followed by
    // the act. The only way this is refused is the card being archived or gone,
    // and neither should start — while acting anyway would leave the stale time
    // that this ordering exists to prevent.
    return yield* dispatchOptional({
      type: "board.card.update",
      commandId: yield* commandId("clear-schedule"),
      cardId: card.id,
      scheduledStartAt: null,
      createdAt: yield* nowIso,
    });
  });

  /** `clearCardSchedule` from a card id, for the event paths that carry one
      (a step recovery). A no-op on an unscheduled card, so it costs a board
      read and nothing else on the overwhelming majority of recoveries. */
  const clearScheduleForCard = Effect.fn("board-supervisor-clearScheduleForCard")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined) return;
    yield* clearCardSchedule(card);
  });

  /**
   * Make the move the supervisor would otherwise make now. A parked step is requeued keeping its
   * thread, so admission nudges the existing conversation; anything else is a step the gate
   * withheld, and one pass admits it.
   */
  const startOrResumeCard = Effect.fn("board-supervisor-startOrResumeCard")(function* (
    cardId: BoardCardId,
    /** The board's OWN timed resumes keep the retry budget, so a
        genuinely dead card still climbs its ladder to a human across any number
        of backoff rungs and quota waits. A human's Resume, and a
        scheduled start, reset it — a person intervening IS progress. */
    options?: { readonly preserveBudget?: boolean },
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined || card.archivedAt !== null) return;
    const state = boardCardStepState(board, cardId);
    if (state !== null && isBoardParkedStepStatus(state.status)) {
      yield* dispatchOptional({
        type: "board.card.requeue-step",
        commandId: yield* commandId("schedule-requeue"),
        cardId,
        ...(options?.preserveBudget === true ? { preserveBudget: true } : {}),
        createdAt: yield* nowIso,
      });
    }
    // Unconditional: the requeue was dispatched from inside this reactor, and relying on its own
    // event to schedule it is one hop from sitting `queued` forever. A second pass is a no-op.
    yield* schedule();
  });

  /**
   * Fire one card's scheduled start: clear the field, then act. A crash between leaves a cleared,
   * unstarted card the next pass starts; acting first would leave a stale time re-gating the next
   * stage.
   */
  const fireCardSchedule = Effect.fn("board-supervisor-fireCardSchedule")(function* (
    card: BoardCard,
  ) {
    if (!(yield* clearCardSchedule(card))) return;
    yield* startOrResumeCard(card.id);
  });

  /**
   * React to an edit that TOUCHED the card's scheduled start.
   *
   * One rule, in both directions: if the time has arrived (or was cleared),
   * make the move the supervisor would otherwise make now; if it has not, hold
   * the card still, stopping a step that is running right now.
   */
  const applyScheduleEdit = Effect.fn("board-supervisor-applyScheduleEdit")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined || card.archivedAt !== null) return;
    if (!isBoardCardScheduleDue(card.scheduledStartAt, Date.parse(yield* nowIso))) {
      // Only a running step is stopped now and picked up at the scheduled time. Other parked
      // statuses hold no slot and keep their reason; pending or queued steps are withheld by
      // `schedule()`.
      const state = boardCardStepState(board, cardId);
      if (state !== null && state.status === "running") {
        yield* pauseStepNow({ card, state });
      }
      return;
    }
    // A time set in the PAST means "now", so it fires here rather than
    // waiting up to 30s for the tick — and the card never wears a pill for a
    // moment that has already gone.
    if (card.scheduledStartAt !== null) return yield* fireCardSchedule(card);
    yield* startOrResumeCard(cardId);
  });

  /**
   * Fire every card whose scheduled start has arrived.
   *
   * Rides the existing 30s sweep tick rather than a timer of its own: ±30s
   * granularity on a control whose finest input is one minute, and no new
   * fiber, no polling loop.
   */
  const fireDueSchedules = Effect.fn("board-supervisor-fireDueSchedules")(function* () {
    const board = yield* readBoard;
    const nowMs = Date.parse(yield* nowIso);
    for (const card of board.cards) {
      if (card.scheduledStartAt === null || card.archivedAt !== null) continue;
      if (isBoardCardSuspended(card)) continue;
      if (!isBoardCardScheduleDue(card.scheduledStartAt, nowMs)) continue;
      yield* fireCardSchedule(card);
    }
  });

  /** The scheduled-start pass as the tick and the test hook consume it: TOTAL,
      like the timeout sweep beside it. A read-model hiccup must cost one 30s
      window, never take the sweep fiber down. */
  const sweepSchedules = fireDueSchedules().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: scheduled-start sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /**
   * Archive cards untouched in Done for the configured days, as an ordinary system-actor archive so
   * settle, reclaim and cascades run. A refusal that still lands (a raced edit) is expected.
   */
  const fireDueAutoArchives = Effect.fn("board-supervisor-fireDueAutoArchives")(function* () {
    const { lifecycle } = yield* boardSettings;
    if (!lifecycle.autoArchiveDone) return;
    const board = yield* readBoard;
    const nowMs = Date.parse(yield* nowIso);
    for (const card of board.cards) {
      if (!boardCardAutoArchiveDue({ board, card, lifecycle, nowMs })) continue;
      yield* dispatchOptional({
        type: "board.card.archive",
        commandId: yield* commandId("auto-archive"),
        cardId: card.id,
        createdAt: yield* nowIso,
      });
    }
  });

  /** Total, like `sweepSchedules`: a failed pass costs one tick. */
  const sweepAutoArchives = fireDueAutoArchives().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: auto-archive sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /**
   * T3o: commit every Eliminate whose window has passed (T3O-159). The suspension is persisted, so
   * a restart inside the window commits on the first tick after it. The decider re-checks the
   * window, so an Undo landing between this read and the dispatch wins.
   */
  const fireDueEliminations = Effect.fn("board-supervisor-fireDueEliminations")(function* () {
    const board = yield* readBoard;
    const now = yield* nowIso;
    const nowMs = Date.parse(now);
    for (const card of board.cards) {
      const suspension = card.suspension;
      if (card.archivedAt !== null || suspension?.kind !== "eliminating") continue;
      if (Date.parse(suspension.commitAt) > nowMs) continue;
      yield* dispatchOptional({
        type: "board.card.archive",
        commandId: yield* commandId("eliminate"),
        cardId: card.id,
        eliminate: true,
        createdAt: now,
      });
    }
  });

  /**
   * T3o: a park whose date has passed returns to Later (T3O-160). It does not resume: the card
   * waits there, reviewable again, until a person promotes it.
   */
  const fireDueParkReturns = Effect.fn("board-supervisor-fireDueParkReturns")(function* () {
    const board = yield* readBoard;
    const now = yield* nowIso;
    const nowMs = Date.parse(now);
    for (const card of board.cards) {
      const park = boardCardPark(card);
      if (card.archivedAt !== null || park === null || park.until === null) continue;
      if (Date.parse(park.until) > nowMs) continue;
      yield* dispatchOptional({
        type: "board.card.set-park",
        commandId: yield* commandId("park-return"),
        cardId: card.id,
        returned: true,
        createdAt: now,
      });
    }
  });

  const sweepParkReturns = fireDueParkReturns().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: park return sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  const sweepEliminations = fireDueEliminations().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: eliminate sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /**
   * Start armed cards whose last dependency landed, via an ordinary forward move into the
   * build-role stage. The decider's dependency gate stays the authority; re-entrant because the
   * move clears the arm. Reads the board itself: callers' copies are stale.
   */
  const startArmedCards = Effect.fn("board-supervisor-startArmedCards")(function* (
    /** Which cards to consider. The targeted paths narrow to the one card that
        could have changed; the sweep and boot reconciliation pass everything. */
    select: (card: BoardCard, board: BoardState) => boolean,
  ) {
    const board = yield* readBoard;
    // T3o: the build gate decides, own or inherited Auto-build alike (T3O-115).
    yield* fireDueGates(board.cards.filter((card) => select(card, board)).map((card) => card.id));
  });

  /** The targeted narrowing: only a card that DEPENDS on the one
      that just finished or was archived can have become due, so a done arrival
      on an ordinary board costs one board read and a filter rather than a
      whole-board dependency resolution. */
  const startArmedDependents = (dependencyId: BoardCardId) =>
    startArmedCards((card, board) =>
      boardCardInheritedDependsOn(board, card).includes(dependencyId),
    );

  /**
   * Requeue every step whose backoff rung arrived, on the 30s sweep tick. `preserveBudget` keeps a
   * dead card climbing toward a human. Usage-limit parks are swept too, as a safety net under the
   * engine's own `limit-resumed`.
   */
  const fireDueRetries = Effect.fn("board-supervisor-fireDueRetries")(function* () {
    const board = yield* readBoard;
    const nowMs = yield* clockNowMs;
    for (const state of board.stepStates ?? []) {
      if (state.status !== "stalled") continue;
      if (state.stalledReason !== "waiting-retry" && state.stalledReason !== "usage-limit") {
        continue;
      }
      if (state.retryAt === null) continue;
      const dueMs = Date.parse(state.retryAt);
      if (!Number.isFinite(dueMs) || nowMs < dueMs) continue;
      const card = board.cards.find((candidate) => candidate.id === state.cardId);
      if (card === undefined || card.archivedAt !== null) continue;
      yield* startOrResumeCard(state.cardId, { preserveBudget: true });
    }
  });

  const sweepRetries = fireDueRetries().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: retry sweep failed", { cause: Cause.pretty(cause) }),
    ),
  );

  /**
   * The holds the merge gate does not own, on the 30s sweep tick. Armed cards are the merge gate's
   * (T3O-116). Here: an unarmed card whose own CI fix's checks it waits on rides its rung, and a
   * hold on a card no longer armed is cleared, since the board-wide setting disarms cards without
   * touching them and nothing else would.
   */
  const fireDueAutoMerges = Effect.fn("board-supervisor-fireDueAutoMerges")(function* () {
    const board = yield* readBoard;
    const mergeStage = boardStageWithRole(board, "merge");
    if (mergeStage === null) return;
    // Read once for the whole pass rather than per card: the sweep runs every 30s.
    const settings = yield* boardSettings;
    const nowMs = yield* clockNowMs;
    for (const card of board.cards) {
      const hold = card.autoMergeHold;
      const awaitingChecks = mergeAwaitingChecks.has(String(card.id));
      if (hold === null && !awaitingChecks) continue;
      if (card.archivedAt !== null || card.stage !== mergeStage.stageId) {
        mergeAwaitingChecks.delete(String(card.id));
        continue;
      }
      if (boardCardAutoMergeOn({ board, card, settings })) continue;
      if (!awaitingChecks) {
        yield* clearAutoMergeHold(card);
        continue;
      }
      // A HARD hold is never polled: its `retryAt` is null, so it simply never comes due.
      const dueMs = hold?.retryAt == null ? null : Date.parse(hold.retryAt);
      if (dueMs === null || !Number.isFinite(dueMs) || nowMs < dueMs) continue;
      // A live fix owns the merge; a second attempt would race the branch it rewrites.
      const liveStep = boardCardStepState(board, card.id);
      if (liveStep !== null && !isBoardTerminalStepStatus(liveStep.status)) continue;
      if (hasLiveStageThread(card, card.stage)) continue;
      if (card.blocked) continue;
      yield* autoMergeCard(card);
    }
  });

  const sweepAutoMergeHolds = fireDueAutoMerges().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: auto-merge sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /** The auto-start pass as the tick and the test hook consume it: TOTAL, for
      the same reason `sweepSchedules` is. Missing a targeted trigger costs one
      30s window; a dependency that lands while the server is down is caught by
      boot reconciliation running the same pass. */
  const sweepGates = Effect.suspend(() => fireDueGates("all")).pipe(
    Effect.asVoid,
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: gate sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /**
   * The stance a live step should hold over the one it froze at entry, or null. An unattended
   * planning run stays unattended whatever the card's toggle says; a build follows the card's
   * explicit toggle, and with none keeps its entry stance.
   */
  const stanceOverride = (
    board: BoardState,
    settings: BoardSettings,
    card: BoardCard,
    state: BoardCardStepState,
  ): boolean | null => {
    if (state.stepId !== card.stage) return card.humanInLoop;
    const stage = boardStageById(board, card.stage);
    const role = stage === null ? null : effectiveBoardStageRole(stage);
    if (role === "plan" && isBoardCardAutoPlanPending(card)) return false;
    if (role === "plan" && reviewRunsUnattended(card, state)) return false;
    // Handed back from an unattended review the policy steer has not told yet: the stance the
    // plan step would have held without the review.
    if (
      role === "plan" &&
      state.planReviewStartedAt !== undefined &&
      !state.humanInLoop &&
      (state.planReviewPolicySent ?? "").includes("unattended=true")
    ) {
      const exec = resolveBoardStageExecution(
        settings,
        card.stage,
        boardProjectStageConfig(board, card.projectId),
      );
      return card.humanInLoop ?? resolveHumanInLoop(board, settings, card, exec);
    }
    // A build follows the card's explicit toggle, which wins over Auto-build (T3O-150). An
    // untoggled card keeps the stance it entered Building with, Auto-build included: switching
    // Auto-build mid-build retunes nothing, live or at boot.
    return card.humanInLoop;
  };

  // Mid-run human-in-the-loop toggle: retune the run row, and send a stance turn when the step
  // has a live thread (a queued or pending step only needs the frozen stance updated). Only an
  // explicit toggle differing from the frozen stance reacts, so unrelated edits never flip a run.
  /**
   * T3o: steer a split child's running plan or build agent onto its parent's forwarded plan
   * edit (T3O-156). A parked step is not messaged; the editing agent's notice says so.
   */
  const notifyForwardedPlanChange = Effect.fn("board-supervisor-notifyForwardedPlanChange")(
    function* (childId: BoardCardId, parentId: BoardCardId, planId: BoardPlanId | null) {
      const board = yield* readBoard;
      const child = board.cards.find((card) => card.id === childId);
      if (child === undefined || child.archivedAt !== null) return;
      if (!boardPlanChangeNotifies(board, child)) return;
      const state = boardCardStepState(board, child.id);
      if (state === null || state.threadId === null) return;
      const parentKey = board.cards.find((card) => card.id === parentId)?.key ?? parentId;
      yield* sendTurn({
        threadId: state.threadId,
        text:
          planId === null
            ? boardForwardedBriefInstruction(parentKey)
            : boardForwardedPlanInstruction(parentKey, planId),
        runtimeMode: state.runtimeMode,
        delivery: "steer",
      });
    },
  );

  const handleCardUpdated = Effect.fn("board-supervisor-handleCardUpdated")(function* (
    event: Extract<BoardEvent, { type: "board.card-updated" }>,
  ) {
    // T3o: a suspension stops the card's work as it lands; a lift delivers what it held back
    // (T3O-159). A plan review policy it held is delivered at the end, as for any edit.
    const suspensionChange = event.payload.suspensionChange?.change;
    if (suspensionChange === "started") {
      yield* pauseSuspendedStep(event.payload.cardId);
    } else if (suspensionChange !== undefined && isBoardSuspensionLift(suspensionChange)) {
      // T3o: a promote first asks a question left open before the park to be re-checked (T3O-160).
      if (suspensionChange === "promoted") {
        yield* recheckQuestionAfterPromote(
          event.payload.cardId,
          event.payload.suspensionChange?.since ?? null,
        );
      }
      yield* steerAutoPlanAfterLift(event.payload.cardId);
      yield* advanceCiPassedWhileSuspended(event.payload.cardId);
      yield* recoverCiPassAfterLift(event.payload.cardId);
      if (suspensionChange !== "stage-change") {
        yield* continueStageHeldBySuspension(
          event.payload.cardId,
          event.payload.suspensionChange?.since,
        );
      }
    }
    // A suspension frees the card's merge queue turn; a lift may make it the next one woken.
    if (suspensionChange !== undefined) yield* hintMergeQueue(event.payload.cardId);
    yield* applyCardUpdate(event);
    // T3o: a parent's plan edit forwarded onto this brief-only child (T3O-156).
    if (event.payload.forwardedFromCardId !== undefined) {
      yield* notifyForwardedPlanChange(
        event.payload.cardId,
        event.payload.forwardedFromCardId,
        null,
      );
    }
    // T3o: a plan review policy change (rounds, unattended) reaches an idle planning thread
    // now, a busy one at its turn end (T3O-104).
    yield* steerPlanReviewPolicy(event.payload.cardId, { idleOnly: true });
  });

  /**
   * T3o: a promoted card's step still waiting on a question asked in prose before the park
   * (T3O-160). The board, not a person, sends the re-check turn, so it lifts nothing and counts
   * as no human turn. A structured request is left pending: its pane offers the re-check.
   */
  const recheckQuestionAfterPromote = Effect.fn("board-supervisor-recheckQuestionAfterPromote")(
    function* (cardId: BoardCardId, parkedAt: string | null) {
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === cardId);
      const state = boardCardStepState(board, cardId);
      if (card === undefined || card.archivedAt !== null || isBoardCardSuspended(card)) return;
      if (state === null || state.threadId === null) return;
      if (state.status !== "awaiting-input" || state.awaitingReason !== "question") return;
      const thread = yield* liveThread(state.threadId).pipe(
        Effect.catchCause(() => Effect.succeed(null)),
      );
      if (thread == null || thread.awaitingUserInput) return;
      const nowAt = yield* nowIso;
      if (parkedAt !== null && boardPromoteIsParkUndo(parkedAt, nowAt)) return;
      const now = Date.parse(nowAt);
      const since = parkedAt === null ? Number.NaN : Date.parse(parkedAt);
      const days = Number.isFinite(since) ? Math.max(0, Math.floor((now - since) / 86_400_000)) : 0;
      yield* sendTurn({
        threadId: state.threadId,
        text: boardParkRecheckNudge(days),
        runtimeMode: state.runtimeMode,
      });
      yield* resumeParkedStep(state.threadId);
    },
  );

  /**
   * T3o: a step that succeeded while its card was suspended had its continuation held
   * (`continueStage`); the lift runs it now. A stage-change lift left that stage behind.
   */
  const continueStageHeldBySuspension = Effect.fn("board-supervisor-continueStageHeldBySuspension")(
    function* (cardId: BoardCardId, since: string | undefined) {
      if (since === undefined) return;
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === cardId);
      const state = boardCardStepState(board, cardId);
      if (card === undefined || card.archivedAt !== null || isBoardCardSuspended(card)) return;
      if (state === null || state.status !== "succeeded") return;
      const settledDuring = boardCardStepCompletions(board, cardId).some(
        (completion) =>
          completion.stepId === state.stepId &&
          completion.outcome === "succeeded" &&
          Date.parse(completion.completedAt) >= Date.parse(since),
      );
      if (!settledDuring) return;
      yield* continueStage({ card, state });
      yield* releaseFinishedThreads;
      yield* schedule();
    },
  );

  /** T3o: pause the step a suspension stops, releasing its slot (T3O-159). */
  const pauseSuspendedStep = Effect.fn("board-supervisor-pauseSuspendedStep")(function* (
    cardId: BoardCardId,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cardId);
    const state = boardCardStepState(board, cardId);
    if (card === undefined || state === null || !isBoardCardSuspended(card)) return;
    if (!boardSuspensionPausesStep(state)) return;
    yield* pauseStepNow({ card, state });
  });

  const applyCardUpdate = Effect.fn("board-supervisor-applyCardUpdate")(function* (
    event: Extract<BoardEvent, { type: "board.card-updated" }>,
  ) {
    yield* applyRegroup(event.payload.card, {
      becameGroup: event.payload.becameGroup === true,
      regrouped: event.payload.regrouped === true,
    });
    // A schedule edit acts first: it must reach a card with no live step row, and a step the arms
    // below would return past. Keyed on the payload naming the field, so an unrelated edit never
    // resumes a card parked for another reason.
    if (event.payload.scheduledStartAt !== undefined) {
      yield* applyScheduleEdit(event.payload.cardId);
    }
    // T3o: an edit can make a gate due, such as dropping the last blocking edge (T3O-115). A toggle
    // change is re-evaluated below first, which fires the gates itself once a reopen is settled.
    // The sweep's own bookkeeping write never re-fires the gate that wrote it.
    if (event.payload.automationChanged === undefined && event.payload.gateStateOnly !== true) {
      yield* fireDueGates([event.payload.cardId]);
    }
    // A toggle change owns the step's stance and its one message, so the generic stance arm below
    // stands aside. Arming a card already parked at merge merges it now, even past a hold: only an
    // edit that touched the arm may. A group change reaches inheriting children.
    const automationChanged = event.payload.automationChanged;
    if (automationChanged !== undefined) {
      if (automationChanged.group === true) {
        yield* reevaluateGroupChildren(event.payload.cardId);
      }
      if (
        automationChanged.autoPlan === true ||
        automationChanged.autoSignOff === true ||
        automationChanged.autoBuild === true ||
        automationChanged.autoMerge === true
      ) {
        yield* reevaluateCardAutomation(event.payload.cardId, automationChanged);
      }
      return;
    }
    // A strategy change cleared the hold that WAS the retry, so the
    // card re-attempts now, under the new strategy, rather than sitting with
    // no hold for the sweep to find. Only an armed card, or one whose CI fix
    // is still riding the ladder, merges by itself.
    if (
      event.payload.autoMergeHoldReleased === true &&
      ((yield* cardAutoMergeArmed(event.payload.card)) ||
        mergeAwaitingChecks.has(String(event.payload.cardId)))
    ) {
      yield* autoMergeArmedCard(event.payload.cardId);
    }
    if (event.payload.mergeStrategyEdited === true) {
      yield* releaseInheritingChildHolds(event.payload.cardId);
    }
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === event.payload.cardId);
    const state = boardCardStepState(board, event.payload.cardId);
    if (card === undefined || state === null) return;
    // A step stalled for a provider missing on its worker froze its model at entry, so a model
    // change only lands if the stage restarts. Only a model-overrides edit restarts it; a restart
    // the decider refuses leaves the stall for a human.
    if (
      event.payload.modelOverridesEdited === true &&
      state.status === "stalled" &&
      (state.stalledReason === "provider-not-on-worker" ||
        state.stalledReason === "provider-disabled-for-project")
    ) {
      yield* dispatchOptional({
        type: "board.card.start-stage-thread",
        commandId: yield* commandId("restart-for-model"),
        cardId: card.id,
        createdAt: yield* nowIso,
      });
      return;
    }
    // A settled stage may have more to run after an edit (raising a held review loop's budget).
    // Role-agnostic: asks the stage's executor and acts only on a `run` plan; `complete` stays a
    // no-op to avoid a double advance. Only a succeeded settle re-plans: an abandoned step at an
    // auto stage would otherwise plan a fresh run on a title edit.
    if (isBoardTerminalStepStatus(state.status)) {
      if (state.status !== "succeeded") return;
      return yield* replanSettledStage(card);
    }
    // The card's explicit override wins at every stage, or a toggle on a review or planning step
    // changes the card while the step stays supervised the old way.
    const desired = stanceOverride(board, yield* boardSettings, card, state) ?? state.humanInLoop;
    if (desired === state.humanInLoop) return;
    // A paused step is not told: the turn would resume it through `resumeParkedStep` and overturn
    // the human's Stop. The stance still lands on the row below. Awaiting-input and stalled steps
    // are told, and resuming them is intended.
    const owedPolicy =
      state.planReviewStartedAt !== undefined && state.stepId === card.stage
        ? yield* owedPlanReviewPolicy(card.id)
        : null;
    // The review's own Unattended flip rides the policy steer's message; any other flip (the
    // card's own override) gets the stance turn.
    const reviewDriven =
      owedPolicy !== null &&
      owedPolicy.policy.unattended === !desired &&
      !(owedPolicy.state.planReviewPolicySent ?? "").includes(
        `unattended=${owedPolicy.policy.unattended};`,
      );
    // T3o: a suspended card's agent is not woken by a stance turn either (T3O-159).
    if (
      state.threadId !== null &&
      state.status !== "paused" &&
      !reviewDriven &&
      !isBoardCardSuspended(card)
    ) {
      const text = desired
        ? BOARD_HUMAN_IN_LOOP_SWITCH_INSTRUCTION
        : isReviewDecidingStep(state)
          ? `Switching to unattended: do not stop to ask permission: make every reasonable decision yourself and proceed. Call board_complete_step when the step is finished. ${boardBlockedInstruction(state.stepId, yield* reviewDisagreementsFor(card))}`
          : `Switching to unattended: do not stop to ask permission: make every reasonable decision yourself and proceed. Call board_complete_step when the step is finished; if you are truly blocked, ${BOARD_ENVELOPE_QUESTION_MECHANISM}, and never end a turn with an unanswered question in prose.`;
      yield* sendTurn({ threadId: state.threadId, text, runtimeMode: state.runtimeMode });
    }
    yield* dispatch({
      type: "board.card.retune-step",
      commandId: yield* commandId("retune-step"),
      cardId: card.id,
      stepId: state.stepId,
      humanInLoop: desired,
      createdAt: yield* nowIso,
    });
  });

  /** Interrupt every live turn on a card's threads. The release
      sweep settles them once their turns have ended. */
  const stopCardThreads = Effect.fn("board-supervisor-stopCardThreads")(function* (
    card: BoardCard,
  ) {
    for (const link of card.threadLinks) {
      if (link.tombstonedAt !== null) continue;
      const shell = yield* liveThread(link.threadId).pipe(
        Effect.catchCause(() => Effect.undefined),
      );
      if (shell?.activeTurnRef == null) continue;
      yield* logged(
        "thread.interrupt",
        threads.interrupt({
          commandId: yield* commandId("interrupt-discarded"),
          threadId: link.threadId,
        }),
      );
    }
  });

  /** Close a card's open pull request on the forge. Best-effort: a
      refusal is logged, and the branch deletion that follows a discard closes
      it on most hosts anyway. Whether it was closed now. */
  const closeCardPullRequest = Effect.fn("board-supervisor-closeCardPullRequest")(function* (
    card: BoardCard,
    pullRequest: BoardCard["pullRequest"],
  ) {
    if (pullRequest === null || pullRequest.state !== "open") return false;
    const workspace = yield* workspaceFor(card);
    return yield* workspace.closePullRequest({ number: pullRequest.number }).pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: closing a discarded pull request failed", {
          cardId: card.id,
          number: pullRequest.number,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as(false)),
      ),
    );
  });

  /**
   * T3o: an eliminated card's pull request (T3O-159). Eliminate keeps the branch, so it is closed
   * here and a landed close recorded. The sweep retries a failed one off the worktree's marker; a
   * failed close records a PR merged or closed elsewhere, as archived cards are never refreshed.
   */
  const closeEliminatedPullRequest = Effect.fn("board-supervisor-closeEliminatedPullRequest")(
    function* (card: BoardCard, options: { readonly archiveEvent?: boolean } = {}) {
      const pullRequest = card.pullRequest;
      if (card.archivedAt === null) return;
      // The archive event says Eliminate even for a card with no worktree to carry the marker.
      if (options.archiveEvent !== true && card.worktree?.removal !== "eliminate") return;
      if (pullRequest === null || pullRequest.state !== "open") return;
      if (!(yield* closeCardPullRequest(card, pullRequest))) {
        const found = yield* (yield* workspaceFor(card))
          .getPullRequest({ number: pullRequest.number, force: true })
          .pipe(Effect.orElseSucceed(() => null));
        if (found === null || found.number !== pullRequest.number || found.state === "open") return;
        yield* dispatchOptional({
          type: "board.card.record-pull-request",
          commandId: yield* commandId("eliminate-pr-settled"),
          cardId: card.id,
          pullRequest: {
            ...pullRequest,
            state: found.state,
            ...boardClosedAtOf(found),
            checkedAt: yield* nowIso,
          },
          createdAt: yield* nowIso,
        });
        return;
      }
      yield* dispatchOptional({
        type: "board.card.record-pull-request",
        commandId: yield* commandId("eliminate-pr-closed"),
        cardId: card.id,
        pullRequest: {
          ...pullRequest,
          state: "closed",
          closedAt: yield* nowIso,
          checkedAt: yield* nowIso,
        },
        createdAt: yield* nowIso,
      });
    },
  );

  /** Report a branch deletion onto the card's rail, as Done's cleanup does. */
  const recordBranchDeletion = Effect.fn("board-supervisor-recordBranchDeletion")(function* (
    card: BoardCard,
    branch: string,
    result: {
      readonly remoteDeleted: boolean;
      readonly localDeleted: boolean;
      readonly skippedReason: string | null;
    },
  ) {
    const deleted = [
      ...(result.remoteDeleted ? ["remote"] : []),
      ...(result.localDeleted ? ["local"] : []),
    ];
    const skipped = result.skippedReason === null ? "" : `: ${result.skippedReason}`;
    yield* dispatchOptional({
      type: "board.card.record-note",
      commandId: yield* commandId("branch-cleanup"),
      cardId: card.id,
      kind: "card-branch-deleted",
      detail:
        deleted.length === 0
          ? `Kept branch ${branch}${skipped}`
          : `Deleted ${deleted.join(" and ")} branch ${branch}${skipped}`,
      createdAt: yield* nowIso,
    });
  });

  /**
   * A confirmed group archive's git half (decision 14): the card's
   * worktree goes, forced, then its branch — local and remote — including a
   * group's `branch-only` integration branch. No further work, ever.
   */
  const discardCardBranchWork = Effect.fn("board-supervisor-discardCardBranchWork")(function* (
    cardId: BoardCardId,
  ) {
    const card = yield* readCard(cardId);
    if (card === null || card.archivedAt === null) return;
    const worktree = card.worktree;
    // A reclaimed slice still names its branch: the archive's own reclaim
    // may have removed the checkout first, and the branch outlives it.
    if (worktree === null) return;
    if (worktree.status === "ready" && worktree.path !== null) {
      yield* forceRemoveCardWorktree(card.id);
    }
    const workspace = yield* workspaceFor(card);
    if (workspace.checkoutPath === null) return;
    const result = yield* workspace.deleteCardBranch({ branch: worktree.branch }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: branch cleanup on group archive failed", {
          cardId: card.id,
          branch: worktree.branch,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as(null)),
      ),
    );
    if (result === null) return;
    yield* recordBranchDeletion(card, worktree.branch, result);
    // Settled only once both copies are gone: until then the pending discard
    // stays on the card for the sweep to retry, so a failed remote delete is
    // never forgotten.
    if (!result.localDeleted || !(result.remoteDeleted || result.remoteAbsent)) {
      // The rail refuses notes on archived cards, so the log is the record.
      yield* Effect.logWarning("board supervisor: group archive's branch discard still pending", {
        cardId: card.id,
        branch: worktree.branch,
        reason: result.skippedReason,
      });
      return;
    }
    const after = yield* readCard(card.id);
    if (after?.worktree == null) return;
    if (after.worktree.status === "reclaimed" && after.worktree.discardPending !== true) return;
    yield* dispatchOptional({
      type: "board.card.reclaim-worktree",
      commandId: yield* commandId("discard-reclaim-worktree"),
      cardId: card.id,
      outcome: "removed",
      forced: true,
      discardSettled: true,
      createdAt: yield* nowIso,
    });
  });

  /**
   * An archived group's `branch-only` integration branch: it has no
   * checkout for the reclaim to remove, so without this it outlives its card.
   * A plain archive is reversible, so the branch goes only once its merge made
   * the work durable; a confirmed group archive deletes it regardless.
   */
  const reclaimArchivedIntegrationBranch = Effect.fn(
    "board-supervisor-reclaimArchivedIntegrationBranch",
  )(function* (card: BoardCard) {
    if (card.archivedAt === null || card.worktree?.status !== "branch-only") return;
    if (boardCardDisplayPullRequest(card)?.state !== "merged") return;
    yield* discardCardBranchWork(card.id);
  });

  /**
   * A cancelled card's worktree, reclaimed as `worktreeAtDone` says (under
   * `remove-if-clean`, work that exists nowhere else is kept and said so). The
   * branch is kept until that reclaim removes the checkout, and goes with it.
   */
  const reclaimCancelledCardWorktree = Effect.fn("board-supervisor-reclaimCancelledCardWorktree")(
    function* (cardId: BoardCardId, trigger: "finish" | "sweep" = "sweep") {
      const card = yield* readCard(cardId);
      if (card === null) return null;
      const attempt = yield* reclaimCardWorktree(card, undefined, { trigger });
      if (attempt?.outcome === "removed") yield* deleteCancelledCardBranch(cardId);
      return attempt;
    },
  );

  const deleteCancelledCardBranch = Effect.fn("board-supervisor-deleteCancelledCardBranch")(
    function* (cardId: BoardCardId) {
      const after = yield* readCard(cardId);
      const branch = after?.worktree?.branch ?? null;
      if (after === null || branch === null) return;
      const workspace = yield* workspaceFor(after);
      if (workspace.checkoutPath === null) return;
      const result = yield* workspace.deleteCardBranch({ branch }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: cancelled card's branch cleanup failed", {
            cardId,
            branch,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(null)),
        ),
      );
      if (result !== null) yield* recordBranchDeletion(after, branch, result);
    },
  );

  /**
   * A started leaf's work was cancelled to make it a parent: its
   * step is abandoned, its threads stop, its pull request closes, and
   * its worktree is reclaimed — the card is already a group.
   */
  const handleWorkCancelled = Effect.fn("board-supervisor-handleWorkCancelled")(function* (
    cancelled: BoardCard,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === cancelled.id) ?? cancelled;
    const state = boardCardStepState(board, card.id);
    if (state !== null && !isBoardTerminalStepStatus(state.status)) {
      yield* settleStep({ card, state, outcome: "abandoned" });
      yield* schedule();
    }
    yield* stopCardThreads(card);
    yield* closeCardPullRequest(card, card.pullRequestHistory.at(-1) ?? null);
    yield* cardCleanupWorker.enqueue({ kind: "cancelled", cardId: card.id });
    yield* releaseFinishedThreads;
  });

  const handleArchived = Effect.fn("board-supervisor-handleArchived")(function* (
    event: Extract<BoardEvent, { type: "board.card-archived" }>,
  ) {
    const board = yield* readBoard;
    // Reap the settle marker whether or not the card is still readable: an
    // archived card is done being settled, and an entry that outlives its card
    // is a leak the process never gets back.
    settledAtDone.delete(String(event.payload.cardId));
    transientProvisionFailures.delete(event.payload.cardId);
    const card = board.cards.find((candidate) => candidate.id === event.payload.cardId);
    if (card === undefined) return;
    const state = boardCardStepState(board, event.payload.cardId);
    if (state !== null && !isBoardTerminalStepStatus(state.status)) {
      yield* settleStep({ card, state, outcome: "abandoned" });
      // The abandoned step released its slot — offer it to whatever is queued.
      yield* schedule();
    }
    // Before the reclaim below pulls the worktree out from under its steps.
    yield* stopCiOnArchive(card);
    // Archive reclaims as `worktreeAtDone` says, like Done: `remove` takes the worktree, `keep`
    // leaves it and strips its ignored files. A discard removes it regardless.
    if (event.payload.discard === true) {
      // A confirmed group archive: nothing here is coming back.
      yield* stopCardThreads(card);
      yield* closeCardPullRequest(card, card.pullRequest);
      yield* cardCleanupWorker.enqueue({ kind: "discard", cardId: card.id });
      // Children archived before this one were left out of the subtree's
      // events, but their branches are just as dead now.
      for (const earlier of earlierArchivedSubtrees(board.cards, card)) {
        yield* closeCardPullRequest(earlier, earlier.pullRequest);
        yield* cardCleanupWorker.enqueue({ kind: "discard", cardId: earlier.id });
      }
    } else {
      // T3o: an Eliminate stops its agents and closes its pull request; the ordinary reclaim
      // below removes the worktree (its marker says so) and keeps the branch (T3O-159).
      if (event.payload.eliminate === true) {
        yield* stopCardThreads(card);
        yield* closeEliminatedPullRequest(card, { archiveEvent: true });
      }
      // Off this worker: the reclaim fetches from the remote first.
      yield* cardCleanupWorker.enqueue({ kind: "reclaim", cardId: card.id });
    }
    // An archived card is done with every thread it holds.
    yield* releaseFinishedThreads;
    // An archived child counts as finished, so this may have
    // been the parent's last unfinished one — or the one whose finishing
    // unblocks a sibling still waiting on the floor.
    if (card.parentCardId !== null) {
      yield* cascadeUnblockedChildren(card.parentCardId);
      yield* syncAncestorGroups(card.parentCardId);
    }
    // An ARCHIVED dependency stops gating, so archiving a blocker
    // frees its dependents exactly as finishing it would — in
    // any group.
    yield* startArmedDependents(card.id);
    yield* cascadeDependentGroups(card.id);
  });

  /**
   * A card was deleted. The card comes from the payload (its rows are gone); the board read is only
   * for the project's cwd. Order: threads stop first, then the worktree is removed FORCED (the
   * human confirmed), then branches, since `deleteCardBranch` refuses one a worktree holds.
   * Each step is best-effort and logs only: there is no card left to report on or retry.
   */
  const handleCardDeleted = Effect.fn("board-supervisor-handleCardDeleted")(function* (
    event: Extract<BoardEvent, { type: "board.card-deleted" }>,
  ) {
    const card = event.payload.card;
    // Per-card in-memory bookkeeping outlives the card unless it is reaped
    // here — each entry is a leak the process never gets back.
    settledAtDone.delete(String(card.id));
    transientProvisionFailures.delete(card.id);
    disarmPendingMerge(card.id);
    // Not `board.card.settle-step`: that needs the card to exist. The slot count is in-memory, so
    // without this release the board would run one step short of its ceiling until restart.
    const stepState = event.payload.stepState;
    if (stepState !== null) yield* releaseSlot(stepState);
    // Its CI pass, running or queued, dies with it; the pass rows
    // left with the card's other rows.
    if ((yield* ciPasses.cancel(card.id)) !== null) yield* schedule();

    for (const threadId of event.payload.threadIds) {
      yield* logged(
        "thread.delete",
        threads.delete({ commandId: yield* commandId("delete-card-thread"), threadId }),
      );
    }

    // The brief's files go with the card (K1): board-owned storage,
    // so nothing else will ever reclaim it.
    yield* Option.match(serverConfig, {
      onNone: () => Effect.void,
      onSome: (config) =>
        withFileServices(
          removeBoardCardAttachmentsDir({ stateDir: config.stateDir, cardId: card.id }),
        ),
    });

    const worktree = card.worktree;
    if (worktree !== null) {
      const workspace = yield* workspaceFor(card);
      if (workspace.checkoutPath !== null) {
        // Retiring runs the remove scripts, which can take minutes, so
        // it goes to its own worker and the delete handler moves on. The queue
        // is in memory: a restart before it runs leaves the branch behind, so
        // the log names it for whoever finds it.
        yield* Effect.logInfo("board: deleted card's worktree and branch queued for cleanup", {
          cardId: card.id,
          branch: worktree.branch,
          worktreePath: worktree.path,
        });
        yield* cardRetireWorker.enqueue({
          cardId: card.id,
          workspace,
          worktreePath: worktree.status === "ready" ? worktree.path : null,
          branch: worktree.branch,
        });
      }
    }

    // The released slot is capacity the board can hand to whatever is queued.
    yield* schedule();

    // Deleting a child removes it from the parent's unfinished set, which may release a sibling
    // that depended on it, and if it was the last one standing, advances the parent (the helper
    // itself refuses when NO children remain: an emptied split waits for the human).
    if (card.parentCardId !== null) {
      yield* cascadeUnblockedChildren(card.parentCardId);
      yield* syncAncestorGroups(card.parentCardId);
    }
    // T3o: a card that waited on this one may have its build gate due now (T3O-115).
    yield* startArmedDependents(card.id);
  });

  // Create and push the split's integration branch (branch only), then record it. A failed push
  // is a note: local-only projects still work. Idempotent: approval and any child finding no
  // parent branch call it; a live slice is left alone, `failed`/`reclaimed` proceed. Returns why
  // the branch could not be cut, or null; nested groups are ensured outermost first.
  const ensureIntegrationBranch = Effect.fn("board-supervisor-ensureIntegrationBranch")(function* (
    card: BoardCard,
  ) {
    const board = yield* readBoard;
    const chain: Array<BoardCard> = [];
    let outer = boardCardIntegrationAncestor(board, card);
    while (outer !== null && !chain.some((seen) => seen.id === outer!.id)) {
      chain.unshift(outer);
      outer = boardCardIntegrationAncestor(board, outer);
    }
    for (const ancestor of chain) {
      if (boardCardHasLiveBranch(ancestor)) continue;
      const failure = yield* ensureOneIntegrationBranch(ancestor);
      if (failure !== null) return failure;
    }
    return yield* ensureOneIntegrationBranch(card);
  });

  const ensureOneIntegrationBranch = Effect.fn("board-supervisor-ensureOneIntegrationBranch")(
    function* (card: BoardCard) {
      if (
        card.worktree !== null &&
        card.worktree.status !== "failed" &&
        card.worktree.status !== "reclaimed"
      ) {
        return null;
      }
      type Failure = {
        readonly reason: string;
        readonly transient: boolean;
        /** The parent's worker is out of reach: nothing was recorded,
          and the child retries on its next pass. */
        readonly unavailable?: boolean;
      } | null;
      const fail = (reason: string, transient = false) =>
        failWorktree(card, reason).pipe(Effect.as<Failure>({ reason, transient }));
      const unreachable: Failure = {
        reason: "The card's worker is unreachable.",
        transient: true,
        unavailable: true,
      };
      // An inherit group has no branch of its own, and grouping alone
      // never touches git.
      if (boardCardGroupOf(yield* readBoard, card)?.target === "inherit") return null;
      // Cut on the PARENT's worker and pushed: a child placed elsewhere
      // cuts its own branch from the remote copy.
      // T3o: a group's integration branch is cut on the board server, or on the group's pin,
      // with no claim (T3O-87).
      const workspace = yield* workspaces.forWorker(
        card.pinnedWorkerId ?? BOARD_LOCAL_WORKER_ID,
        card.projectId,
      );
      const cwd = workspace.checkoutPath;
      if (cwd === null) {
        return yield* fail(noWorkspaceFolderReason(workspace));
      }
      const branch = boardCardWorktreeBranchName(card);
      const resolved = yield* resolveDefaultBranch(workspace);
      if (resolved.unavailable) return unreachable;
      const { defaultBranch } = resolved;
      if (defaultBranch === "") {
        return yield* fail(noDefaultBranchReason(cwd, resolved, "the integration branch"));
      }
      // Cut from the parent's effective base, not the project default, or every child of a parent
      // pinned to another branch would inherit the wrong base.
      const integrationBase =
        resolveBoardCardEffectiveBase({
          card,
          cards: (yield* readBoard).cards,
          defaultBranch,
        }) ?? defaultBranch;
      const baseExists = yield* ensureLocalBaseBranch(workspace, integrationBase);
      if (baseExists === "unavailable") return unreachable;
      if (!baseExists) {
        return yield* fail(
          `The card's base branch '${integrationBase}' does not exist in ${cwd}, locally or on a remote, so there is nothing to cut the integration branch from.`,
        );
      }
      // Idempotent on retry: an existing branch is the desired state, not an
      // error (an earlier attempt may have created it and died before the
      // record landed, or a raced sibling created it a moment ago).
      type Cut = BoardWorkspaceIntegrationBranch | "unavailable";
      const cut = yield* workspace.createIntegrationBranch({ branch, base: integrationBase }).pipe(
        Effect.map((result): Cut => result),
        Effect.catch((error): Effect.Effect<Cut> =>
          error._tag === "WorkerUnavailable"
            ? Effect.succeed("unavailable" as const)
            : Effect.logWarning("board supervisor: integration branch creation failed", {
                cardId: card.id,
                detail: error.detail,
              }).pipe(Effect.as({ outcome: "create-failed" } as const)),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: integration branch creation failed", {
            cardId: card.id,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "create-failed" } as const)),
        ),
      );
      if (cut === "unavailable") return unreachable;
      if (cut.outcome === "create-failed") {
        return yield* fail(
          `Could not create the integration branch '${branch}' from '${integrationBase}'.`,
          true,
        );
      }
      const pushed = cut.pushed;
      if (!pushed) {
        yield* dispatch({
          type: "board.card.record-note",
          commandId: yield* commandId("push-skipped"),
          cardId: card.id,
          kind: "card-branch-push-skipped",
          detail: `Created '${branch}' locally but could not push it; child pull requests will have no remote base until it is pushed.`,
          createdAt: yield* nowIso,
        });
      }
      yield* dispatch({
        type: "board.card.record-integration-branch",
        commandId: yield* commandId("record-integration-branch"),
        cardId: card.id,
        branch,
        baseRefName: integrationBase,
        createdAt: yield* nowIso,
      });
      return null;
    },
  );

  const handlePlansApproved = Effect.fn("board-supervisor-handlePlansApproved")(function* (
    event: Extract<BoardEvent, { type: "board.plans-approved" }>,
  ) {
    yield* ensureIntegrationBranch(event.payload.card);
    // Approving a split on a parent already at build emits no move, so the cascade's usual trigger
    // never comes. The helper no-ops unless the group has started.
    yield* cascadeUnblockedChildren(event.payload.card.id);
  });

  // A card was created: if it landed in an auto-executing stage, kick off
  // exactly as a drag would. The created payload is flat, so re-read the card.
  const handleCardCreated = Effect.fn("board-supervisor-handleCardCreated")(function* (
    event: Extract<BoardEvent, { type: "board.card-created" }>,
  ) {
    const board = yield* readBoard;
    const card = board.cards.find((candidate) => candidate.id === event.payload.cardId);
    if (card === undefined) return;
    // A sub-board child created by plan approval must not auto-start: one approval cannot fan out
    // into N running agents, and the decider has no settings to enforce it. Any other card created
    // in an auto stage kicks off here, including one created inside a group.
    if (card.sourcePlanId !== null) return;
    yield* beginStageRun({ card: yield* markAutoPlanIfOn(card), onDemand: false });
    if (card.parentCardId !== null) yield* cascadeUnblockedChildren(card.parentCardId);
  });

  /**
   * A card moved to another project: anything live is editing the wrong checkout, so abandon it,
   * clear the stage's threads (records kept) and let the stage restart if it auto-executes.
   * Mirrors `beginStageRun`'s on-demand arm: an earlier run's link would trip the live-thread
   * guard. Adopted (`linked`) threads are left alone.
   */
  const handleCardProjectChanged = Effect.fn("board-supervisor-handleCardProjectChanged")(
    function* (event: Extract<BoardEvent, { type: "board.card-project-changed" }>) {
      const card = event.payload.card;
      const board = yield* readBoard;
      const existing = boardCardStepState(board, card.id);
      const live = existing !== null && !isBoardTerminalStepStatus(existing.status);
      if (live) {
        yield* settleStep({ card, state: existing, outcome: "abandoned" });
      }
      const cleared = new Set<string>();
      for (const link of card.threadLinks) {
        if (!isLiveBoardCardThreadLink(link)) continue;
        if (link.role !== card.stage && link.threadId !== existing?.threadId) continue;
        yield* dispatch({
          type: "board.card.unlink-thread",
          commandId: yield* commandId("unlink-project-changed"),
          cardId: card.id,
          threadId: link.threadId,
          createdAt: yield* nowIso,
        });
        cleared.add(String(link.threadId));
        // Unlinking a LIVE thread removes the link outright, so `threadRelease`
        // can no longer derive it from any card and it would sit unsettled in
        // the inbox forever. The card is finished with it — name it.
        abandonedThreads.add(String(link.threadId));
      }
      // A stalled or paused step has no turn running; anything else may still be writing the old
      // project's checkout. Best-effort.
      if (
        live &&
        existing.threadId !== null &&
        existing.status !== "stalled" &&
        existing.status !== "paused"
      ) {
        yield* interruptOrphan(existing.threadId);
      }
      // The abandoned step may have held a slot — offer it to the queue.
      if (live) yield* schedule();
      // Reflect the unlinks onto the card handed to the kickoff, so the guard
      // does not see the very links we just tombstoned.
      const kickoffCard: BoardCard = {
        ...card,
        threadLinks: card.threadLinks.map((link) =>
          isLiveBoardCardThreadLink(link) && cleared.has(String(link.threadId))
            ? { ...link, tombstonedAt: card.updatedAt }
            : link,
        ),
      };
      // `onDemand: false` on purpose: the stage's own `autoExecute` decides
      // whether the card restarts, so Planning picks itself back up and Backlog
      // stays put, with no branching of our own.
      yield* beginStageRun({ card: kickoffCard, onDemand: false });
      yield* releaseFinishedThreads;
    },
  );

  // A non-terminal step left on the card's one step row belongs to the stage it left (auto-advance
  // settles first), and would block the destination's kickoff. Abandon it, then kick off the
  // destination on a fresh read.
  const handleCardMoved = Effect.fn("board-supervisor-handleCardMoved")(function* (
    event: Extract<BoardEvent, { type: "board.card-moved" }>,
  ) {
    // The destination stage and the current link set both come from the event
    // payload, not a board re-read: the card carries its post-move stage here,
    // which is the one authority every other move path already trusts.
    const card = event.payload.card;
    // A card leaving or re-entering a stage starts a fresh run of provisioning
    // retries: a count from an earlier visit would park it early.
    transientProvisionFailures.delete(card.id);
    const board = yield* readBoard;
    // A forward arrival at merge with a stale round-start tip goes straight back to review, where
    // the plan enqueues sync-base and the gate round. The early return leaves the live step alone.
    {
      const toStage = boardStageById(board, event.payload.toStage);
      const reviewStage = boardStageWithRole(board, "review");
      const fromIndex = boardStageIndex(board, event.payload.fromStage);
      const toIndex = boardStageIndex(board, event.payload.toStage);
      if (
        toStage !== null &&
        effectiveBoardStageRole(toStage) === "merge" &&
        reviewStage !== null &&
        fromIndex >= 0 &&
        toIndex > fromIndex &&
        // Scope lives in `resolveBaseStale`, not here: tip-moved
        // stays children-only, a retarget applies at any level.
        (yield* resolveBaseStale(card))
      ) {
        yield* dispatch({
          type: "board.card.record-note",
          commandId: yield* commandId("stale-base-note"),
          cardId: card.id,
          kind: "card-base-stale",
          detail: `Held the merge crossing: base branch '${
            card.worktree?.baseRefName ?? "?"
          }' moved since the last review round started. Rebasing onto it, then one more review round.`,
          createdAt: yield* nowIso,
        });
        yield* dispatch({
          type: "board.card.move",
          commandId: yield* commandId("stale-base-return"),
          cardId: card.id,
          toStage: reviewStage.stageId,
          override: true,
          createdAt: yield* nowIso,
        });
        return;
      }
    }
    // A card leaving CI stops its pass; the move cleared its CI state.
    if (
      event.payload.fromStage === BOARD_SEED_STAGE_IDS.ci &&
      event.payload.toStage !== BOARD_SEED_STAGE_IDS.ci
    ) {
      yield* stopCiOnLeave(card);
    }
    const existing = boardCardStepState(board, card.id);
    let kickoffCard = card;
    if (existing !== null && !isBoardTerminalStepStatus(existing.status)) {
      yield* settleStep({ card, state: existing, outcome: "abandoned" });
      if (
        existing.threadId !== null &&
        keepsPlanningThreadOnExit(board, existing, event.payload.toStage)
      ) {
        // An unfinished planning interview keeps its thread and its running turn, so a plan it is
        // still writing lands and `beginStageRun` resumes on the same thread back in Planning.
      } else if (existing.threadId !== null) {
        // Retired: the abandoned step's thread stays on the card.
        yield* dispatch({
          type: "board.card.retire-thread",
          commandId: yield* commandId("retire-moved"),
          cardId: card.id,
          threadId: existing.threadId,
          createdAt: yield* nowIso,
        });
        // Settling the row does not stop the agent: a leftover can still be mid-flight, burning
        // capacity and writing the worktree beside the destination's thread. Best-effort.
        yield* interruptOrphan(existing.threadId);
        // Named so the interrupt above is not read as a human Stop.
        abandonedThreads.add(String(existing.threadId));
        // `beginStageRun` checks the links for a live stage thread, and the link just retired would
        // otherwise trip that guard against the thread being abandoned.
        kickoffCard = {
          ...card,
          threadLinks: card.threadLinks.map((link) =>
            link.threadId === existing.threadId && isLiveBoardCardThreadLink(link)
              ? { ...link, retiredAt: event.payload.card.updatedAt }
              : link,
          ),
        };
      }
      // The abandoned step may have held a slot — offer it to the queue.
      yield* schedule();
    }
    // A stage change may need a current PR state (merge stage) or settle at Done;
    // `refreshCardPullRequest` settles a Done card with a merged PR itself.
    yield* refreshCardPullRequest(card, card.stage, { deferSettle: true });

    // Arrival at merge readies a draft PR and starts CI however the card got here, before the
    // kickoff and auto-merge so the merge never meets a draft. It also resets the CI fix budget.
    let readiedOnArrival = false;
    if (
      boardStageWithRole(board, "merge")?.stageId === event.payload.toStage &&
      event.payload.fromStage !== event.payload.toStage
    ) {
      // T3o: not while a fix this process started is in flight: the arrival was re-delivered after
      // the merge gate had already acted on it (T3O-116).
      if (!mergeAwaitingConflictFix.has(String(card.id))) {
        checksFixSpent.delete(String(card.id));
        mergeAwaitingChecks.delete(String(card.id));
      }
      readiedOnArrival = yield* markCardPullRequestReady((yield* readCard(card.id)) ?? card, {
        forMerge: false,
      });
      // A pull request readied a moment ago has CI that has not registered its checks yet: an
      // armed card starts on the ladder's first rung, which the merge gate waits out, rather than
      // merging into checks that only look green.
      if (readiedOnArrival && card.pullRequest !== null && (yield* cardAutoMergeArmed(card))) {
        yield* recordAutoMergeOutcome(card.id, justReadiedRefusal(card.pullRequest.number), {
          resetLadder: false,
        });
      }
    }

    kickoffCard = yield* markAutoPlanIfOn(kickoffCard);
    yield* beginStageRun({ card: kickoffCard, onDemand: false });
    // The card changed stage, so the threads it left behind are finished work.
    // Run AFTER the kickoff, so the destination's own freshly linked
    // thread is already the card's current work and is left alone.
    yield* releaseFinishedThreads;

    // T3o: an armed card arriving at merge was merged by the kickoff above, through the merge gate,
    // however it arrived (T3O-116): the contract merges every card that reaches Ready for merge.
    // A card that left the merge stage drops its hold, or it would show "Merge held" elsewhere.
    // Read off the moved card, since the merge above may have taken it to Done.
    if (
      card.autoMergeHold !== null &&
      boardStageWithRole(board, "merge")?.stageId !== event.payload.toStage
    ) {
      // Gated on the payload card ALREADY carrying a hold, so an ordinary
      // card's every move costs nothing. Re-read before clearing, because the
      // merge above may have cleared it a moment ago.
      const moved = (yield* readCard(card.id)) ?? card;
      yield* clearAutoMergeHold(moved);
    }

    // A child changing stage may free a sibling to start; the
    // decider already re-derived its groups in the same decision, so
    // the sync is a cheap check that heals an event it did not shape.
    if (card.parentCardId !== null) {
      yield* cascadeUnblockedChildren(card.parentCardId);
      yield* syncAncestorGroups(card.parentCardId);
    }
    // A group reaching build begins its unblocked children; a child group cascades further. Only
    // groups with live children pay the helper's board read.
    if (boardCardChildren(board, card.id).some((child) => child.archivedAt === null)) {
      yield* cascadeUnblockedChildren(card.id);
    }
    // Dependencies cross groups: a card reaching Done may free a
    // card waiting in another group.
    if (boardStageWithRole(board, "done")?.stageId === event.payload.toStage) {
      yield* cascadeDependentGroups(card.id);
    }
    // Arriving in the done-role stage is what SATISFIES this card as a
    // dependency, so it is the moment an armed dependent can
    // become due. The targeted trigger, for latency: the 30s sweep would find
    // the same cards, up to half a minute later.
    if (boardStageWithRole(board, "done")?.stageId === event.payload.toStage) {
      yield* startArmedDependents(card.id);
    }
    // Arriving in the stage before build with its own Auto-build on starts the
    // card once its dependencies are met.
    if (boardStageBeforeBuild(board)?.stageId === event.payload.toStage) {
      yield* startArmedCards((candidate) => candidate.id === card.id);
    }
    // A move into build begins the group it sits in, or the group itself:
    // children waiting on its inherited Auto-build go on now.
    if (boardStageWithRole(board, "build")?.stageId === event.payload.toStage) {
      if (card.parentCardId !== null) {
        yield* reevaluateGroupChildren(card.parentCardId, { quiet: true });
      }
      if (boardCardChildren(board, card.id).some((child) => child.archivedAt === null)) {
        yield* reevaluateGroupChildren(card.id, { quiet: true });
      }
    }
    // Dragged back, so the toggle that would relaunch it is off.
    const disarmed = event.payload.automationChanged;
    if (disarmed !== undefined) {
      const which = [
        ...(disarmed.autoPlan === true ? ["Auto-plan"] : []),
        ...(disarmed.autoSignOff === true ? ["Auto sign-off"] : []),
        ...(disarmed.autoBuild === true ? ["Auto-build"] : []),
      ];
      if (which.length > 0) {
        yield* autoPlanNote(
          card.id,
          `Moved back, so ${[which.slice(0, -1).join(", "), which.at(-1)].filter(Boolean).join(" and ")} ${which.length === 1 ? "is" : "are"} off for this card. Turn ${which.length === 1 ? "it" : "them"} on again in Automation.`,
        );
      }
    }
  });

  // On-demand kickoff request: start a thread for the card's current stage.
  const handleStageThreadRequested = Effect.fn("board-supervisor-handleStageThreadRequested")(
    function* (event: Extract<BoardEvent, { type: "board.card-stage-thread-requested" }>) {
      const board = yield* readBoard;
      const card = board.cards.find((candidate) => candidate.id === event.payload.cardId);
      if (card === undefined) return;
      yield* beginStageRun({ card, onDemand: true });
    },
  );

  /**
   * A step whose turn never started (`provider.turn.start.failed`): no agent to nudge, so the
   * ladder would only waste time while the card shows a lying spinner. Land it `stalled` with the
   * provider's error and release the slot; Restart supersedes it. Never retried on another
   * model: the stage names its model.
   */
  const failStepAtSpawn = Effect.fn("board-supervisor-failStepAtSpawn")(function* (input: {
    readonly threadId: ThreadId;
    readonly detail: string;
  }) {
    const board = yield* readBoard;
    const state = (board.stepStates ?? []).find(
      (candidate) => candidate.threadId === input.threadId,
    );
    // Not a board step's thread, or a step that has already settled — a human's
    // own thread failing to start is theirs to see in the thread itself.
    if (state === undefined || isBoardTerminalStepStatus(state.status)) return;
    // The activity can repeat for one dead session, and re-landing would inflate `attempt` and
    // double-release the slot. A paused step is parked by a human, not failed.
    if (state.status === "stalled" || state.status === "paused") return;
    const card = board.cards.find((candidate) => candidate.id === state.cardId);
    if (card === undefined || card.archivedAt !== null) return;

    const summary = boardStepErrorSummary(input.detail);
    yield* Effect.logWarning("board supervisor: step provider failed to start", {
      cardId: card.id,
      stepId: state.stepId,
      providerInstanceId: state.providerInstanceId,
      model: state.model,
      detail: input.detail,
    });
    // Same reason escalation disarms (see `recoverStep`): a conflict fix that
    // never ran must not leave the card armed, or some later merge-stage step
    // succeeding turns into a merge nobody asked for.
    yield* disarmFailedMergeFix(card);
    yield* dispatch({
      type: "board.card.recover-step",
      commandId: yield* commandId("fail-step-at-spawn"),
      cardId: card.id,
      stepId: state.stepId,
      threadId: state.threadId,
      escalateToHuman: true,
      // No turn ran, so nothing progressed. This also increments `stallCount`,
      // which is right: a stage pointed at a provider that cannot start is
      // exactly the state the ceiling exists to stop cards cycling through.
      progressed: false,
      // Absent when the provider gave us nothing renderable — the key is
      // optional, and the decider reads "absent" as "no reason".
      ...(summary === null ? {} : { lastError: summary }),
      createdAt: yield* nowIso,
    });
    // Release exactly once, riding the same machinery as escalation: the
    // pre-stall state's `slotHeld` gates it, and the decider has already set the
    // persisted flag false.
    yield* releaseSlot(state);
    yield* schedule();
  });

  /**
   * A parked step goes back to work on `thread.turn-start-requested` (a turn was asked for) or
   * an answered `user-input.resolved` (answers mid-turn start no turn). Not on runtime
   * `turn.started`: adapters synthesise it without a human, and it would un-escalate a stall.
   * Un-parks `paused` too, and takes a slot; the later of the two signals finds it running.
   */
  const resumeParkedStep = Effect.fn("board-supervisor-resumeParkedStep")(function* (
    threadId: ThreadId,
    options: { readonly usageLimitOnly?: boolean; readonly byHuman?: boolean } = {},
  ) {
    const board = yield* readBoard;
    const found = stepThreadCard(board, threadId);
    if (found === null) return false;
    // T3o: only a person lifts a suspension; every board-originated resume lands here and stops
    // (T3O-159). A human's turn or answer resumes the step and lifts it in one command.
    const byHuman = options.byHuman === true;
    if (isBoardCardSuspended(found.card) && !byHuman) return false;
    if (!isBoardParkedStepStatus(found.state.status)) {
      // T3o: a person's turn lifts a suspension whatever the step is doing, a queued one or one
      // whose pause has not landed yet; the decider lifts without resuming (T3O-159).
      if (byHuman && isBoardCardSuspended(found.card) && found.card.archivedAt === null) {
        yield* dispatchOptional({
          type: "board.card.resume-step",
          commandId: yield* commandId("resume-step-lift"),
          cardId: found.card.id,
          stepId: found.state.stepId,
          byHuman: true,
          createdAt: yield* nowIso,
        });
      }
      return false;
    }
    // The engine's limit resume speaks only for the limit it was holding: a
    // step a human paused, or one waiting on a question, stays parked.
    if (
      options.usageLimitOnly === true &&
      !(found.state.status === "stalled" && found.state.stalledReason === "usage-limit")
    ) {
      return false;
    }
    if (found.card.archivedAt !== null) return false;
    // OBSERVED, not fire-and-forget: a refused resume must never restore a slot
    // that nothing will release — the same discipline `admitBuildCandidate`
    // applies around `admit-step`.
    const landed = yield* dispatchOptional({
      type: "board.card.resume-step",
      commandId: yield* commandId("resume-step"),
      cardId: found.card.id,
      stepId: found.state.stepId,
      ...(byHuman ? { byHuman: true as const } : {}),
      createdAt: yield* nowIso,
    });
    if (!landed) return false;
    // A human put this step back to work themselves, so a schedule that would
    // stop it again later has been overtaken. Cleared here rather
    // than only on the `board.card-step-recovered` this dispatch produces,
    // because that event is raised from inside this reactor.
    yield* clearScheduleForCard(found.card.id);
    return true;
  });

  /**
   * A human started a turn on a running unattended step's thread: steering, not ending autonomy.
   * Recording the instant buys that turn one free ending, so the board does not nudge over the
   * human once the turn id is claimed. Only for running unattended steps: a parked step was not
   * resumed by this turn, and a human-in-the-loop step never recovers on a turn end.
   */
  const noteHumanTurn = Effect.fn("board-supervisor-noteHumanTurn")(function* (
    signal: Extract<ThreadSignal, { type: "turn-requested" }>,
  ) {
    // The board mints `server:board-…`; a client mints a bare UUID. A
    // nudge of our own must not buy itself a free ending, or the escalation
    // ceiling would never be reached.
    if (signal.byBoard) return;
    const board = yield* readBoard;
    const found = stepThreadCard(board, signal.threadId);
    if (found === null || found.card.archivedAt !== null) return;
    if (found.state.status !== "running" || found.state.humanInLoop) return;
    yield* dispatchOptional({
      type: "board.card.note-human-turn",
      commandId: yield* commandId("note-human-turn"),
      cardId: found.card.id,
      stepId: found.state.stepId,
      at: signal.at,
      createdAt: yield* nowIso,
    });
  });

  const handleTurnStartRequested = Effect.fn("board-supervisor-handleTurnStartRequested")(
    function* (signal: Extract<ThreadSignal, { type: "turn-requested" }>) {
      // T3o: another agent's turn resumes like the board's own: it never lifts a suspension.
      yield* resumeParkedStep(signal.threadId, {
        byHuman: !signal.byBoard && signal.byAgent !== true,
      });
      // After the resume: a turn typed into a paused step both resumes and steers it.
      yield* noteHumanTurn(signal);
    },
  );

  /** Carry a card's explicit human-in-the-loop override onto its live step row
      when the two have diverged — the crash-recovery half of
      `handleCardUpdated`'s stance arm. A no-op when they agree, which is every
      card on an ordinary boot. */
  const reconcileStanceOverride = Effect.fn("board-supervisor-reconcileStanceOverride")(function* (
    card: BoardCard,
    state: BoardCardStepState,
  ) {
    const desired = stanceOverride(yield* readBoard, yield* boardSettings, card, state);
    if (desired === null || desired === state.humanInLoop) return;
    yield* dispatchOptional({
      type: "board.card.retune-step",
      commandId: yield* commandId("reconcile-stance"),
      cardId: card.id,
      stepId: state.stepId,
      humanInLoop: desired,
      createdAt: yield* nowIso,
    });
  });

  /**
   * Reconcile one live step against its thread, at boot or when its worker returns.
   * Returns the decision so the caller re-derives an advanced card's kickoff.
   */
  const reconcileStep = Effect.fn("board-supervisor-reconcileStep")(function* (input: {
    readonly board: BoardState;
    readonly card: BoardCard;
    readonly state: BoardCardStepState;
  }) {
    const { board, card, state } = input;
    // Re-settle a stance a lost `board.card-updated` never carried: domain events are a live
    // PubSub, not a durable replay, so an edit committed just before a kill is never redelivered.
    // A field comparison per step, dispatching only on disagreement; idempotent, and sends no turn.
    yield* reconcileStanceOverride(card, state);
    yield* steerPlanReviewPolicy(card.id, { idleOnly: true });
    const hasSucceeded = pinnedSuccess(board, card.id, state);
    const shell = state.threadId === null ? undefined : yield* liveThread(state.threadId);
    const threadAlive = shell !== undefined && shell.alive;
    const decision = reconcileStepDecision({
      status: state.status,
      threadAlive,
      // Present but idle is the state a step parked on a human rests in: no
      // turn, no pending question, and a thread the human can still answer in.
      threadPresent: shell !== undefined,
      humanInLoop: state.humanInLoop,
      hasSucceeded,
    });
    // T3o: a suspension applied while this step's worker was away paused nothing there; a step
    // still working is stopped now (T3O-159). A finished one settles; what follows waits for the lift.
    if (
      decision.kind !== "advance" &&
      isBoardCardSuspended(card) &&
      boardSuspensionPausesStep(state)
    ) {
      yield* pauseStepNow({ card, state });
      return "reschedule" as const;
    }
    // T3o: a park that paused the step while its worker was unreachable sent no interrupt; the
    // agent's turn still running there is stopped now it is back (T3O-157).
    if (
      isBoardCardSuspended(card) &&
      state.status === "paused" &&
      state.threadId !== null &&
      shell?.activeTurnRef != null
    ) {
      yield* logged(
        "thread.interrupt",
        threads.interrupt({
          commandId: yield* commandId("interrupt-paused"),
          threadId: state.threadId,
        }),
      );
    }
    switch (decision.kind) {
      case "advance":
        yield* settleStep({ card, state, outcome: "succeeded" });
        // T3o: a planning step that finished during downtime fires its gates (T3O-105, T3O-115).
        yield* fireDueGates([card.id]);
        // Ask the executor what runs next: advance a finished single-step
        // stage, or resume the next round-scoped step of a multi-step loop
        // whose phase settled during downtime.
        yield* continueStage({ card, state });
        break;
      case "recover":
        yield* recoverStep({ card, state });
        break;
      case "park":
        // Boot twin of the human-in-the-loop arm of `handleTurnCompleted`: name the kind of stop.
        // The slot restored above is given back, since a parked step holds none; `resumeParkedStep`
        // re-takes it.
        yield* parkStepForInput({
          card,
          state,
          reason: (yield* endedWithQuestion(state)) ? "question" : "stopped",
        });
        break;
      case "reschedule":
        // Pending/queued and slotless — placed by the final schedule pass
        // below, once every restored running step is counted.
        break;
      case "resume-watch":
        // Still running with a live thread — the slot was restored above; let
        // the live turn-completion path catch its settlement. A triage or
        // adjudication question pending across the restart has nobody to
        // answer it but the board.
        if (state.status === "running" && shell?.awaitingUserInput === true) {
          if (isReviewDecidingStep(state)) yield* handleReviewStepQuestion(card, state);
        }
        break;
    }
    return decision.kind;
  });

  /**
   * Kickoff for cards a reconcile advanced: their card-moved events may have had no subscriber,
   * so it is re-derived from state. `bootPass` limits it to first entries and executor-driven
   * continuations; `beginStageRun`'s guards make it idempotent.
   */
  const kickoffAdvanced = Effect.fn("board-supervisor-kickoffAdvanced")(function* (
    advanced: ReadonlyArray<BoardCard["id"]>,
  ) {
    if (advanced.length === 0) return;
    const settled = yield* readBoard;
    for (const cardId of advanced) {
      const card = settled.cards.find((candidate) => candidate.id === cardId);
      if (card === undefined || card.archivedAt !== null) continue;
      const state = boardCardStepState(settled, card.id);
      if (state !== null && !isBoardTerminalStepStatus(state.status)) continue;
      yield* beginStageRun({ card, onDemand: false, bootPass: true });
    }
  });

  /**
   * Reconcile one returning worker's steps before any of its held signals. Threads match by id,
   * so a live one is watched, not respawned. False when a thread could not be read, so the
   * caller retries. Threads it decided on are added to `decidedThreads` either way.
   */
  const reconcileWorker = Effect.fn("board-supervisor-reconcileWorker")(function* (
    workerId: BoardWorkerId,
  ) {
    const board = yield* readBoard;
    let whole = true;
    const advanced: BoardCard["id"][] = [];
    const decided = decidedThreads.get(workerId) ?? new Set<string>();
    decidedThreads.set(workerId, decided);
    for (const state of boardNonTerminalStepStates(board)) {
      if (slotKeyFor(board, state).workerId !== workerId) continue;
      const card = board.cards.find((candidate) => candidate.id === state.cardId);
      if (card === undefined) continue;
      const result = yield* reconcileStep({ board, card, state }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: a worker's step could not be reconciled", {
            workerId,
            cardId: card.id,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(null)),
        ),
      );
      if (result === null) {
        whole = false;
        continue;
      }
      if (result === "advance") advanced.push(card.id);
      // What the reconcile read is newer than anything held for that thread.
      if (
        state.threadId !== null &&
        (result === "advance" || result === "recover" || result === "park")
      ) {
        decided.add(String(state.threadId));
      }
    }
    yield* kickoffAdvanced(advanced);
    return whole;
  });

  /**
   * Update each worker's reach. A dropped worker is unreconciled and its offline time starts; one
   * back online is reconciled, then its held signals released (minus those for threads just
   * decided), and its offline interval is excluded from timeouts. The caller schedules after.
   */
  const syncWorkerReach = Effect.gen(function* () {
    if (Option.isNone(placement)) return;
    const summary = yield* workersNow;
    const nowMs = Date.parse(yield* nowIso);
    const registered = new Set<BoardWorkerId>(summary.workers.map((worker) => worker.id));
    const online = new Set<BoardWorkerId>(
      summary.workers
        .filter((worker) => worker.status.state === "online")
        .map((worker) => worker.id),
    );
    // Drops the feed saw first, with when it saw them: one already back online
    // is unreconciled all the same.
    const dropped = [...droppedWorkers];
    droppedWorkers.clear();
    for (const [workerId, at] of dropped) {
      if (!registered.has(workerId)) continue;
      reconciledWorkers.delete(workerId);
      if (!unreachableSince.has(workerId)) unreachableSince.set(workerId, at);
    }
    for (const workerId of reconciledWorkers) {
      if (!online.has(workerId)) reconciledWorkers.delete(workerId);
    }
    for (const workerId of registered) {
      if (!online.has(workerId) && !unreachableSince.has(workerId)) {
        unreachableSince.set(workerId, nowMs);
      }
    }
    // A removed worker is forgotten; its cards are the removal's business.
    for (const map of [unreachableSince, offlineIntervals, heldSignals, decidedThreads]) {
      for (const workerId of map.keys()) if (!registered.has(workerId)) map.delete(workerId);
    }
    for (const workerId of online) {
      if (reconciledWorkers.has(workerId)) continue;
      if (!(yield* reconcileWorker(workerId))) continue;
      const decided = decidedThreads.get(workerId) ?? new Set<string>();
      decidedThreads.delete(workerId);
      const since = unreachableSince.get(workerId);
      if (since !== undefined) {
        offlineIntervals.set(workerId, [
          ...(offlineIntervals.get(workerId) ?? []),
          { from: since, to: nowMs },
        ]);
        unreachableSince.delete(workerId);
      }
      reconciledWorkers.add(workerId);
      const held = heldSignals.get(workerId) ?? [];
      heldSignals.delete(workerId);
      for (const signal of held) {
        if (decided.has(String(signal.threadId))) continue;
        yield* processThreadSignal(signal).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("board supervisor: a held signal failed", {
              workerId,
              signal: signal.type,
              cause: Cause.pretty(cause),
            }),
          ),
        );
      }
    }
  });

  const reconcile = Effect.gen(function* () {
    // Wait for activation: upstream's `provider-sessions.reconcile` runs a phase after this and
    // marks restart-orphaned sessions, so reading earlier makes dead steps look alive. Waited here
    // rather than relying on phase order. Absent where activation is not wired (tests); the item
    // is still enqueued first, so live events stay queued behind it.
    if (serverActivation !== undefined) yield* serverActivation;
    // Sweep cached todo rows whose thread or link is gone: a delete while the server was down
    // leaves rows with no event to un-apply. Best-effort, never blocks reconcile. Only a thread
    // recorded as deleted goes: an unreachable worker's threads are absent, not gone.
    yield* boardQueries.boardThreadTodoThreadIds().pipe(
      Effect.flatMap((cached) => threads.threadRecords(cached)),
      Effect.flatMap((records) =>
        boardQueries.boardSweepThreadTodos(
          [...records.values()].filter((record) => record.deleted).map((record) => record.threadId),
        ),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: thread-todo sweep failed", {
          cause: Cause.pretty(cause),
        }),
      ),
    );
    const board = yield* readBoard;
    // T3o: a provision the restart cut off resumes with its persisted claim (T3O-86).
    for (const card of board.cards) {
      if (card.worktree?.status === "provisioning") interruptedProvisions.add(String(card.id));
    }
    // Cards reconcile settles as succeeded may auto-advance, but subscribers are parked until
    // activation, so their kickoff is re-derived from state at the end of the pass.
    const advanced: BoardCard["id"][] = [];
    // A step on a worker is left for that worker's own reconcile
    // (`syncWorkerReach`, below), which needs it online — a worker the board
    // can't reach supplies no evidence. Its slot is restored now all the same:
    // it is held until that reconcile, or a removal, gives it back.
    const paused = yield* workerPausedNow;
    for (const state of boardNonTerminalStepStates(board)) {
      const card = board.cards.find((candidate) => candidate.id === state.cardId);
      if (card === undefined) continue;
      if (paused(slotKeyFor(board, state).workerId)) continue;
      const decided = yield* reconcileStep({ board, card, state });
      if (decided === "advance") advanced.push(card.id);
    }
    // Every worker online now, reconciled before anything else acts on it.
    yield* syncWorkerReach;
    // With every restored slot counted, offer the queued/pending steps to the
    // governor: re-admit what now fits, re-queue the rest. Slot accounting
    // reconciles to zero once all work drains, including after a forced restart.
    yield* schedule();
    // Kickoff pass for the cards reconcile itself advanced.
    yield* kickoffAdvanced(advanced);
    // CI passes the restart cut off run again from the top.
    yield* recoverCiPasses();
    // Resume review loops halted between phases: nothing is in flight, so no event will ask again.
    // Converged or held loops plan `complete`, which `replanSettledStage` ignores; `resume` leaves
    // base staleness unmeasured so a restart never starts an unattended sync.
    const quiet = yield* readBoard;
    for (const card of quiet.cards) {
      if (card.archivedAt !== null) continue;
      const state = boardCardStepState(quiet, card.id);
      if (state === null || !settledReviewPhase(quiet, card, state)) continue;
      yield* replanSettledStage(card, { resume: true });
    }
    // Re-evaluate every finished card's worktree and the board's orphans on boot, refreshing Done
    // cards whose cached PR is still open. Off the worker: it fetches from remotes.
    yield* requestWorktreeSweep({ refreshOpenPullRequests: true });
    // T3o: and Ready-for-merge cards' pull requests, which may have merged while down (T3O-116).
    yield* requestMergeStageRefresh({ force: true });
    // Settle threads the board finished with while down. A predicate over state, so no backlog
    // replay; a settle that cannot land is retried by the 30s sweep.
    yield* releaseFinishedThreads;
    // Start every card whose last dependency landed while the server was down.
    // A predicate over state rather than an event to catch, so
    // boot needs no backlog to replay — it simply asks the question once, and
    // the 30s sweep asks it again from then on.
    yield* sweepGates;
    // And every retry rung that came due while the server was down.
    // A predicate over state rather than an event to catch, exactly like the
    // armed-card pass above, so a card parked for a rung that expired hours ago
    // does not wait another 30s.
    yield* sweepRetries;
    // Last: it is the only sweep that may call the forge, and a card it merges moves to Done, which
    // the armed-card pass above must not see first.
    yield* sweepAutoMergeHolds;
    // T3o: a persisted queue place is woken once its base has no head (T3O-128).
    yield* sweepMergeQueues;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: reconciliation failed", { cause: Cause.pretty(cause) }),
    ),
  );

  // When each step thread was last seen held on a permission prompt, or had one answered. Read
  // as a life sign, so a freshly approved agent gets a full window instead of an immediate nudge.
  // Stamped by the human's answer and by the sweep while a prompt holds. In-memory; dropped once
  // released and a window old, or when the step leaves running.
  const permissionHeldAt = new Map<string, string>();

  // Step threads waiting on their own background work: start, check-ins sent, and whether the
  // latest is unanswered. Only a check-in's reply keeps the schedule; other turns or a commit
  // start a fresh wait. In-memory on purpose: background work dies with the server.
  const backgroundWaits = new Map<
    string,
    {
      /** The schedule's base; a human's hold back-dates it. */
      readonly since: string;
      /** When the wait really began, for the check-in's wording. */
      readonly startedAt: string;
      readonly checkInsSent: number;
      readonly checkInOutstanding: boolean;
      readonly progressed: boolean;
      /** A subagent's approval held the due check-in. */
      readonly heldForHuman?: boolean;
    }
  >();
  const beginBackgroundWait = (threadId: ThreadId, now: string, progressed = false) =>
    void backgroundWaits.set(String(threadId), {
      since: now,
      startedAt: now,
      checkInsSent: 0,
      checkInOutstanding: false,
      progressed,
    });
  /**
   * Only a check-in's reply continues the schedule, or replies would restart the free check-ins.
   * Any other turn starts a fresh wait, carrying forward a commit made since the old one began,
   * which the new `since` would hide.
   */
  const noteBackgroundTurnEnd = Effect.fn("board-supervisor-noteBackgroundTurnEnd")(function* (
    found: { readonly card: BoardCard; readonly state: BoardCardStepState },
    threadId: ThreadId,
  ) {
    const wait = backgroundWaits.get(String(threadId));
    if (wait?.checkInOutstanding === true) {
      backgroundWaits.set(String(threadId), { ...wait, checkInOutstanding: false });
      return;
    }
    const progressed =
      wait !== undefined &&
      (wait.progressed || (yield* committedSince(found.state, found.card, wait.since)));
    beginBackgroundWait(threadId, yield* nowIso, progressed);
  });
  /** Best-effort: a failed read is "not waiting", the behaviour before this check existed. */
  const subagentAwaitingApproval = (threadId: ThreadId) =>
    threads.subagentAwaitingApproval(threadId).pipe(Effect.catchCause(() => Effect.succeed(false)));
  /** The thread's own permission prompt, a question only a human can answer (a `request_secret`
      waits inside a live run with no question signal to park the step) or, read only when it has
      neither, a subagent's approval. Review-deciding questions are the board's own to answer. */
  const threadAwaitingHuman = (state: Pick<BoardCardStepState, "stepId">, threadId: ThreadId) =>
    liveThread(threadId, sweepThreadState).pipe(
      Effect.flatMap((shell) =>
        shell === undefined
          ? Effect.succeed(false)
          : shell.awaitingPermission ||
              (shell.awaitingUserInput &&
                shell.sessionStatus !== "error" &&
                !isReviewDecidingStep(state))
            ? Effect.succeed(true)
            : subagentAwaitingApproval(threadId),
      ),
    );
  /** The thread's shell when it is between turns, needs no human and has
      background work — the same reading the card's "Waiting" label makes. */
  const threadWaitingOnBackground = (threadId: ThreadId) =>
    liveThread(threadId, sweepThreadState).pipe(
      Effect.map((shell) => shell?.waitingOnBackground ?? false),
    );

  /**
   * Supervise a step waiting on its own background work; true means the timeout logic must not
   * run. Check-ins at +30 minutes, then every 60, asking the agent to verify the work.
   * The first two are free; later ones are charged like recoveries (no backoff park) and the
   * one crossing a ceiling escalates. The step stays running.
   */
  const sweepBackgroundWait = Effect.fn("board-supervisor-sweepBackgroundWait")(function* (input: {
    readonly board: BoardState;
    readonly state: BoardCardStepState;
    readonly now: string;
    readonly nowMs: number;
  }) {
    const { board, state } = input;
    if (state.threadId === null) return false;
    const key = String(state.threadId);
    const wait = backgroundWaits.get(key);
    if (wait === undefined) {
      // The turn end was missed (a dropped event): begin the wait here, ahead of the
      // caller's `timeoutMs` gate, so a step with no timeout is still checked
      // on and a timed one does not idle a whole timeout first.
      if (!(yield* threadWaitingOnBackground(state.threadId))) return false;
      beginBackgroundWait(state.threadId, input.now);
      return true;
    }
    const shell = yield* liveThread(state.threadId, sweepThreadState);
    if (shell === undefined || !shell.waitingOnBackground) {
      // A live turn (a check-in being answered) reads no background work, so it is supervised the
      // ordinary way and keeps the wait for its turn end. Only a thread between turns with its
      // background work gone, or a gone thread, ends it.
      const midTurn =
        shell !== undefined &&
        (shell.sessionStatus === "starting" ||
          shell.sessionStatus === "running" ||
          shell.activeTurnRef !== null);
      if (shell === undefined || (!midTurn && shell.backgroundWork === null)) {
        backgroundWaits.delete(key);
      }
      return false;
    }
    const card = board.cards.find((candidate) => candidate.id === state.cardId);
    if (card === undefined || card.archivedAt !== null) return true;
    // The agent committed real work: whatever it is waiting on now is a new
    // wait, and gets a fresh 30-minute first check. A todo advance is not
    // read here (see `committedSince`); a wake that did real work restarts the
    // schedule through its own turn end instead.
    if (yield* committedSince(state, card, wait.since)) {
      beginBackgroundWait(state.threadId, input.now, true);
      return true;
    }
    // A subagent waits on a human's approval: the agent cannot answer
    // it, so no check-in, charge or escalation while it holds. Once answered,
    // the wait resumes one ladder step from now, keeping its place. Read
    // ahead of the due gate, or a hold answered between check-ins goes unseen.
    if (yield* subagentAwaitingApproval(state.threadId)) {
      if (wait.heldForHuman !== true) backgroundWaits.set(key, { ...wait, heldForHuman: true });
      permissionHeldAt.set(key, input.now);
      return true;
    }
    if (wait.heldForHuman === true) {
      const resumedSinceMs = boardBackgroundWaitResumedSinceMs({
        nowMs: input.nowMs,
        checkInsSent: wait.checkInsSent,
      });
      backgroundWaits.set(key, {
        since: DateTime.formatIso(DateTime.makeUnsafe(resumedSinceMs)),
        startedAt: wait.startedAt,
        checkInsSent: wait.checkInsSent,
        checkInOutstanding: false,
        progressed: wait.progressed,
      });
      return true;
    }
    const sinceMs = Date.parse(wait.since);
    if (input.nowMs < boardBackgroundCheckInDueMs({ sinceMs, checkInsSent: wait.checkInsSent })) {
      return true;
    }
    // A human's message is already on its way in; the board's would land
    // behind it.
    if (yield* supersededByPendingTurn(state)) return true;
    const charged = boardBackgroundCheckInCharged(wait.checkInsSent);
    if (charged) {
      const exec = resolveBoardStageExecution(
        yield* boardSettings,
        card.stage,
        boardProjectStageConfig(board, card.projectId),
      );
      const ceiling = recoveryCeilingCrossed({
        stallCount: state.stallCount + 1,
        maxAttempts: state.maxAttempts,
        stageEntryRecoveries: boardStageEntryRecoveryCount(board, card.id) + 1,
        maxRecoveriesPerStageEntry: exec.maxInvocationsPerStageEntry,
      });
      if (ceiling !== null) {
        yield* Effect.logWarning("board supervisor: background wait escalated to a human", {
          cardId: card.id,
          stepId: state.stepId,
          ceiling,
          waitingSince: wait.since,
          checkInsSent: wait.checkInsSent,
        });
        backgroundWaits.delete(key);
        yield* escalateStep({ card, state, progressed: false });
        return true;
      }
    }
    const checkedIn = yield* dispatchOptional({
      type: "board.card.check-in-step",
      commandId: yield* commandId("check-in-step"),
      cardId: card.id,
      stepId: state.stepId,
      charged,
      progressed: wait.progressed,
      createdAt: input.now,
    });
    if (!checkedIn) return true;
    backgroundWaits.set(key, {
      since: wait.since,
      startedAt: wait.startedAt,
      checkInsSent: wait.checkInsSent + 1,
      checkInOutstanding: true,
      progressed: false,
    });
    yield* sendTurn({
      threadId: state.threadId,
      text: boardBackgroundCheckInNudge(
        Math.max(1, Math.round((input.nowMs - Date.parse(wait.startedAt)) / 60_000)),
      ),
      runtimeMode: state.runtimeMode,
    });
    return true;
  });
  const stampPermissionAnswered = (threadId: ThreadId) =>
    nowIso.pipe(Effect.map((now) => void permissionHeldAt.set(String(threadId), now)));

  const processDomainEvent = (event: BoardEvent) => {
    switch (event.type) {
      case "board.card-moved":
        // Generic auto-kickoff: a card landing in ANY stage may start a run
        // — not just Building. The stage's `autoExecute` setting gates it. The
        // handler first clears any leftover step from the stage the card left,
        // so a card carrying a stalled/in-flight step still starts the new one.
        return handleCardMoved(event);
      case "board.card-project-changed":
        // The card is now in a different repository, so anything live
        // is working the wrong checkout. Abandon it and restart the stage.
        return handleCardProjectChanged(event);
      case "board.card-created":
        // Creating a card straight into an auto-executing stage is a real path
        // now and must behave identically to a drag.
        return handleCardCreated(event);
      case "board.card-stage-thread-requested":
        // On-demand kickoff, the counterpart of auto-kickoff.
        return handleStageThreadRequested(event);
      case "board.card-updated":
        return event.payload.workCancelled === true
          ? handleWorkCancelled(event.payload.card).pipe(Effect.andThen(handleCardUpdated(event)))
          : handleCardUpdated(event);
      case "board.card-step-completed":
        return handleStepCompleted(event);
      case "board.plan-written":
        return event.payload.forwardedFromCardId === undefined
          ? Effect.void
          : notifyForwardedPlanChange(
              event.payload.cardId,
              event.payload.forwardedFromCardId,
              event.payload.planId,
            );
      case "board.plan-review-stopped":
        return handlePlanReviewStopped(event);
      case "board.plan-review-started":
        return handlePlanReviewStarted(event);
      // A rounds change sends nothing mid-turn: the agent reads the target at its next round,
      // and an idle thread is told once.
      case "board.plan-review-rounds-changed":
      // T3o: a split approved after review, or undone, is review policy too (T3O-105).
      case "board.split-approval-changed":
        return steerPlanReviewPolicy(event.payload.cardId, { idleOnly: true }).pipe(Effect.asVoid);
      // T3o: a parked, paused or failed planning run no longer ends Auto-plan: the toggle is the
      // automation, and the gates act on it (T3O-115).
      case "board.card-step-awaiting-input":
        // An unattended planning run parked on a question is the answer gate's.
        return fireDueGates([event.payload.cardId]).pipe(Effect.asVoid);
      case "board.card-step-paused":
      case "board.card-step-settled":
        return Effect.void;
      case "board.card-step-force-start-requested":
        // A human took a slot over the cap. Scheduling here is what
        // makes the click start the card: without it the override would sit on
        // the row until some unrelated step boundary happened to run a pass.
        return schedule();
      case "board.card-step-recovered":
        // T3o: ending a stall episode resumes nothing (T3O-161).
        if (String(event.commandId).startsWith(CLEAR_STALL_COMMAND_PREFIX)) return Effect.void;
        // A resume overtakes a schedule: every way out of a parked step publishes this event, so
        // one clear covers them all. Safe against a recovery nudge: a card with a future schedule
        // has no running step to nudge.
        return clearScheduleForCard(event.payload.cardId).pipe(
          Effect.andThen(
            // A `requeue-step` lands `queued` with no slot; offer it to the governor now. Nudges
            // and in-thread resumes also emit this event, hence the status test.
            event.payload.state.status === "queued" ? schedule() : Effect.void,
          ),
        );
      case "board.project-stage-config-set":
        return handleProjectConfigSet(event.payload.projectId);
      case "board.card-archived":
        return handleArchived(event);
      case "board.card-deleted":
        return handleCardDeleted(event);
      case "board.plans-approved":
        // The split's integration branch.
        return handlePlansApproved(event);
      case "board.card-worker-pinned":
        // A re-pin may give a step stalled for a missing provider a worker
        // that has it, and a held card a worker that is ready — and
        // takes a card off a worker it may have a step stranded on.
        return stallStrandedStep(event.payload.cardId).pipe(
          Effect.andThen(requeueResolvedPlacementStalls(event.payload.cardId)),
          Effect.andThen(schedule()),
        );
      case "board.card-worker-move-recorded":
        // A force-move's start strands whatever ran on the old worker;
        // a move that landed releases the card's held step.
        if (event.payload.step.phase === "start") return stallStrandedStep(event.payload.cardId);
        return event.payload.step.phase === "done" || event.payload.step.phase === "restarted"
          ? requeueResolvedPlacementStalls(event.payload.cardId).pipe(Effect.andThen(schedule()))
          : Effect.void;
      case "board.worker-removed":
        return stallStepsOnRemovedWorker(event.payload.workerId).pipe(Effect.andThen(schedule()));
      case "board.card-worker-removal":
        // A re-add reattaches the card; whatever its removal stalled resumes
        // once the worker is online.
        return event.payload.outcome === "reattached"
          ? requeueResolvedPlacementStalls(event.payload.cardId).pipe(Effect.andThen(schedule()))
          : Effect.void;
      case "board.card-pull-request-recorded":
      case "board.card-thread-linked":
        return Effect.flatMap(readBoard, (board) =>
          syncCardThreadPullRequests({
            board,
            event,
            threads,
            unlinkCommandId: commandId("pr-unlink"),
          }).pipe(
            // T3o: a merged or newly linked pull request makes a merge gate due (T3O-116).
            Effect.andThen(
              event.type === "board.card-pull-request-recorded" &&
                boardStageWithRole(board, "merge")?.stageId ===
                  board.cards.find((card) => card.id === event.payload.cardId)?.stage
                ? fireDueGates([event.payload.cardId]).pipe(Effect.asVoid)
                : Effect.void,
            ),
          ),
        );
      default:
        return Effect.void;
    }
  };

  /** The worker a thread lives on, from the card link that names it; null for
      a thread no card links. */
  const threadWorkerId = (board: BoardState, threadId: ThreadId): BoardWorkerId | null => {
    for (const card of board.cards) {
      const link = card.threadLinks.find((candidate) => candidate.threadId === threadId);
      if (link !== undefined) return boardThreadLinkWorkerId(link);
    }
    return null;
  };

  /**
   * A thread signal, unless its worker is not reconciled: then it
   * is held until `syncWorkerReach` has reconciled that worker, so the boot
   * reconcile scoped to it acts first. A removed worker's signals are dropped —
   * its steps were stalled, and nothing it says changes that.
   */
  // Untraced: runs once per thread signal, a per-event hot path.
  const gateThreadSignal = Effect.fnUntraced(function* (signal: ThreadSignal) {
    if (Option.isNone(placement)) return yield* processThreadSignal(signal);
    const board = yield* readBoard;
    if ((board.workers ?? []).length === 0) return yield* processThreadSignal(signal);
    const workerId = threadWorkerId(board, signal.threadId);
    if (workerId === null || workerId === BOARD_LOCAL_WORKER_ID || workerReconciled(workerId)) {
      return yield* processThreadSignal(signal);
    }
    if (!(board.workers ?? []).some((worker) => worker.id === workerId)) return;
    const held = heldSignals.get(workerId) ?? [];
    held.push(signal);
    if (held.length > HELD_SIGNALS_MAX) held.shift();
    heldSignals.set(workerId, held);
  });

  const processThreadSignal = (signal: ThreadSignal) => {
    switch (signal.type) {
      case "turn-requested":
        // A human restarting a stalled step by hand — the board's own
        // turns land here too and no-op, since only a `stalled` step resumes.
        return handleTurnStartRequested(signal);
      case "limit-resumed":
        // v2's usage-limit recovery resumed a thread the board armed it for
        // (`parkForUsageLimit`): wake the step it parked, and nothing else.
        // Not a human turn, so it buys no free ending.
        return resumeParkedStep(signal.threadId, { usageLimitOnly: true }).pipe(
          Effect.andThen(holdSuspendedLimitResume(signal.threadId)),
          Effect.flatMap((held) => (held ? Effect.void : deliverDeferredSteer(signal.threadId))),
        );
      case "interrupt-requested":
        // A human pressing Stop on a board-run step. The board's own
        // interrupts land here too and are filtered inside, off the sets that
        // already track them.
        return pauseStepForHumanStop(signal.threadId);
      case "approval-responded":
        // A human answered a permission prompt: a life sign for the
        // timeout sweep, so the resumed agent is not nudged seconds into work.
        return stampPermissionAnswered(signal.threadId);
      case "turn-start-failed":
        // A turn that never started has no turn end, so without this the step holds a slot and
        // shows a spinner until the timeout sweep.
        return failStepAtSpawn({ threadId: signal.threadId, detail: signal.detail });
      case "session-started":
        // Only matters for an orphan: the session the spawn raced now exists —
        // deliver the durable interrupt.
        if (!orphanedThreads.delete(String(signal.threadId))) return Effect.void;
        return interruptOrphan(signal.threadId);
      case "turn-ended":
        // An orphan whose turn ended needs no interrupt any more.
        orphanedThreads.delete(String(signal.threadId));
        // The ended turn's own id rides through: it is what lets the handler
        // tell a thread read that has not caught up yet from a genuinely live
        // second turn.
        return handleTurnEnded(signal.threadId, signal.turnRef);
      case "input-requested":
        // An ordinary agent question: fires for EVERY input
        // request.
        return handleInputRequested(signal.threadId);
      case "input-resolved":
        // A structured question being ANSWERED — the one way a
        // parked step goes back to work that no turn request sees. A
        // cancellation resolves the question too, and must not resume.
        if (!signal.answered) return Effect.void;
        // T3o: an agent's answer resumes the step but never lifts a suspension (T3O-157).
        return signal.byBoard === true
          ? resumeParkedStep(signal.threadId)
          : resumeParkedStep(signal.threadId, { byHuman: signal.byAgent !== true }).pipe(
              Effect.andThen(humanAnsweredPlanning(signal.threadId)),
            );
      case "todos-changed":
      case "thread-deleted":
      case "usage-recorded":
        return Effect.void;
    }
  };

  /**
   * T3o: a turn the board didn't start, in a card's worktree, makes the card heavy with no
   * claim (T3O-86): a human's own message, an answer the board didn't give, an approval, or
   * the engine's own limit resume. Never the runtime's `turn.started`, which adapters
   * synthesise without a human.
   */
  const noteCapacityTurn = Effect.fn("board-supervisor-noteCapacityTurn")(function* (
    signal: ThreadSignal,
  ) {
    if (Option.isNone(capacityAdmission)) return;
    if (signal.type === "turn-ended" || signal.type === "turn-start-failed") {
      return yield* capacityAdmission.value.noteTurnEnded(signal.threadId);
    }
    const unstarted =
      (signal.type === "turn-requested" && !signal.byBoard) ||
      (signal.type === "input-resolved" && signal.answered && signal.byBoard !== true) ||
      signal.type === "approval-responded" ||
      signal.type === "limit-resumed";
    if (!unstarted) return;
    const board = yield* readBoard;
    const card = board.cards.find(
      (candidate) =>
        candidate.worktree?.status === "ready" &&
        candidate.threadLinks.some((link) => link.threadId === signal.threadId),
    );
    if (card === undefined) return;
    const state = boardCardStepState(board, card.id);
    if (state?.threadId === signal.threadId && state.mode !== "build") return;
    yield* capacityAdmission.value.recordUnstartedTurn(card.id, signal.threadId);
  });

  /**
   * T3o: ask each worker about every project this board has open cards for, when its snapshot
   * doesn't carry that project's readiness yet (T3O-86). The worker runs the script on its own
   * schedule after that; this only names the projects. Off the serial queue: a script can run
   * for minutes.
   */
  const readinessAsked = new Set<string>();
  const requestReadiness = Effect.gen(function* () {
    if (Option.isNone(capacityClient)) return;
    const client = capacityClient.value;
    const board = yield* readBoard;
    const workers: Array<BoardWorkerId> = [
      BOARD_LOCAL_WORKER_ID,
      ...(yield* workersNow).workers
        .filter((view) => view.id !== BOARD_LOCAL_WORKER_ID && view.status.state === "online")
        .map((view) => view.id),
    ];
    const projects = new Set(
      board.cards.filter((card) => card.archivedAt === null).map((card) => card.projectId),
    );
    const settingsNow = yield* boardSettings;
    for (const workerId of workers) {
      const snapshot = yield* client.latest(workerId);
      if (snapshot === null) continue;
      for (const projectId of projects) {
        const repositoryKey = yield* projectRepositoryKey(projectId);
        const request = boardReadinessRequest(
          boardProjectStageConfig(board, projectId)?.resources ?? null,
          boardProjectTrustsReadinessScript(settingsNow, projectId),
        );
        // T3o (T3O-124): never a worker that would drop `runScript`; a trust change or edited
        // checks are a new request, asked at once.
        const key = `${workerId}\0${repositoryKey ?? projectId}\0${request.path}\0${request.configKey}`;
        if (
          !boardWorkerNeedsReadinessRequest(snapshot, repositoryKey, projectId, request) ||
          readinessAsked.has(key)
        ) {
          continue;
        }
        readinessAsked.add(key);
        const workspace = yield* workspaces.forWorker(workerId, projectId);
        if (workspace.checkoutPath === null) continue;
        yield* client
          .checkReadiness(workerId, {
            repositoryKey,
            path: request.path,
            timeoutSeconds: request.timeoutSeconds,
            checks: request.checks,
            runScript: request.runScript,
            projectId: String(workspace.projectId),
          })
          .pipe(Effect.ensuring(Effect.sync(() => readinessAsked.delete(key))), Effect.forkDetach);
      }
    }
  }).pipe(Effect.ignoreCause);

  /**
   * T3o: refresh every hold this board asked for, and withdraw those whose card was placed or
   * left the queue (T3O-87). After a restart or reconnect, a hold a snapshot shows as this
   * board's is kept only if its card still waits and the limit allows; otherwise released.
   */
  const refreshHolds = Effect.gen(function* () {
    if (Option.isNone(capacityClient)) return;
    const client = capacityClient.value;
    const waitingStep = (board: BoardState, cardId: string) => {
      const state = (board.stepStates ?? []).find((candidate) => candidate.cardId === cardId);
      return state !== undefined && (state.status === "queued" || state.status === "pending")
        ? state
        : null;
    };
    const stillWaiting = (board: BoardState, cardId: string, kind: "placement" | "grow") => {
      const card = board.cards.find((candidate) => candidate.id === cardId);
      if (card === undefined || card.archivedAt !== null || waitingStep(board, cardId) === null) {
        return false;
      }
      return kind === "grow" || boardCardPlacementTarget(card) === null;
    };
    // Outside the supervisor queue: each entry is read afresh, and one placement released or
    // consumed while its worker answered is not granted again.
    for (const [cardId, byWorker] of Array.from(boardHolds)) {
      for (const [workerId, entry] of Array.from(byWorker)) {
        if (boardHolds.get(cardId)?.get(workerId) !== entry) continue;
        if (!stillWaiting(yield* readBoard, cardId, entry.kind)) {
          yield* client.releaseHold(workerId, cardId);
          forgetHold(cardId, workerId);
          continue;
        }
        const answer = yield* client.hold(workerId, entry.input);
        const current = boardHolds.get(cardId)?.get(workerId);
        if (current !== entry) {
          if (current === undefined && answer !== null && answer.outcome !== "refused") {
            yield* client.releaseHold(workerId, cardId);
          }
          continue;
        }
        if (answer === null) continue;
        if (answer.outcome === "refused") forgetHold(cardId, workerId);
        else {
          noteHold(cardId, workerId, {
            ...entry,
            until: answer.until,
            askedAt: yield* Clock.currentTimeMillis,
          });
        }
      }
    }
    const board = yield* readBoard;
    const limit = boardHoldLimit(yield* readyWorkerCount(board));
    for (const workerId of [BOARD_LOCAL_WORKER_ID, ...(board.workers ?? []).map((w) => w.id)]) {
      const snapshot = yield* client.latest(workerId);
      const heldCard = snapshot?.hold?.cardId ?? null;
      if (heldCard === null || boardHolds.get(heldCard)?.has(workerId) === true) continue;
      const releasedKey = `${heldCard}|${workerId}`;
      if (releasedHolds.has(releasedKey)) {
        const seenAt = releasedHolds.get(releasedKey) ?? null;
        if (seenAt === null) releasedHolds.set(releasedKey, snapshot!.at);
        if (seenAt === null || seenAt === snapshot!.at) continue;
        releasedHolds.delete(releasedKey);
      }
      const card = board.cards.find((candidate) => candidate.id === heldCard);
      const state = waitingStep(board, heldCard);
      const holding = boardHoldingWorkers();
      if (
        card === undefined ||
        state === null ||
        !stillWaiting(board, heldCard, "placement") ||
        (!holding.has(workerId) && holding.size >= limit)
      ) {
        yield* client.releaseHold(workerId, heldCard);
        continue;
      }
      const repositoryKey = yield* projectRepositoryKey(card.projectId);
      noteHold(heldCard, workerId, {
        kind: "placement",
        input: {
          cardId: card.id,
          repositoryKey,
          ...(repositoryKey === null ? { projectId: String(card.projectId) } : {}),
          providerInstanceId: state.providerInstanceId,
          profile: requestedProfileOf(board, card),
          kind: "placement",
        },
        until: null,
        askedAt: null,
      });
    }
    // Only a waiting card can be adopted again, so its guard goes with its wait.
    for (const key of Array.from(releasedHolds.keys())) {
      if (!stillWaiting(board, key.slice(0, key.lastIndexOf("|")), "grow")) {
        releasedHolds.delete(key);
      }
    }
  }).pipe(
    withRepositoryKeyMemo,
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: hold refresh failed", { cause: Cause.pretty(cause) }),
    ),
    Effect.withSpan("board-supervisor-refreshHolds"),
  );

  /** T3o: release idle cards' CPU and RAM, settle grants, keep workers' records in step, run
      the one-time upgrade until it has, then schedule what that freed (T3O-86). */
  const sweepCapacity = Effect.gen(function* () {
    if (Option.isNone(capacityAdmission)) return;
    yield* startCapacityUpgrade;
    yield* capacityAdmission.value.sweep();
    if (Option.isSome(cardSetup)) yield* cardSetup.value.reconcile();
    yield* requestReadiness;
    yield* schedule();
  }).pipe(
    withRepositoryKeyMemo,
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: capacity sweep failed", { cause: Cause.pretty(cause) }),
    ),
    Effect.withSpan("board-supervisor-sweepCapacity"),
  );

  // Enforce `timeoutMs` on unattended running steps: recovery is otherwise edge-triggered on
  // turn end, so a hung turn would hold its slot forever. Human-in-the-loop runs are exempt.
  const sweepTimeouts = Effect.gen(function* () {
    const board = yield* readBoard;
    const now = yield* nowIso;
    const nowMs = Date.parse(now);
    const paused = yield* workerPausedNow;
    for (const state of board.stepStates ?? []) {
      // A review policy still owed reaches an idle planning thread, attended or not.
      if (state.planReviewStartedAt !== undefined && state.status === "running") {
        if (yield* steerPlanReviewPolicy(state.cardId, { idleOnly: true })) continue;
      }
      if (state.status !== "running" || state.humanInLoop) continue;
      // A step on a worker out of reach is not timed: nothing it
      // does can be seen, and silence from it is not evidence of anything.
      const workerId = slotKeyFor(board, state).workerId;
      if (paused(workerId)) continue;
      // Ahead of the `timeoutMs` gate: a background wait runs on its own fixed
      // schedule, and with turn-end recovery suppressed for it, a
      // step with no timeout would otherwise never be checked on at all.
      if (yield* sweepBackgroundWait({ board, state, now, nowMs })) continue;
      if (state.timeoutMs <= 0) continue;
      // The clock runs from the latest life sign: nudge or start, todo advance, thread output, and
      // (only once overdue) a fresh commit. Output shields only for `outputSignalShieldsStep`, so a
      // thrashing agent still climbs the ladder; `resolveProgressedSinceLastNudge` ignores it.
      // Todo advances and commits have no ceiling.
      const heldAt =
        state.threadId === null ? undefined : permissionHeldAt.get(String(state.threadId));
      if (state.threadId !== null && heldAt !== undefined) {
        if (yield* threadAwaitingHuman(state, state.threadId)) {
          permissionHeldAt.set(String(state.threadId), now);
        } else if (nowMs - Date.parse(heldAt) > state.timeoutMs) {
          permissionHeldAt.delete(String(state.threadId));
        }
      } else if (state.threadId !== null && (yield* subagentAwaitingApproval(state.threadId))) {
        // A child's answer names the child's thread and never stamps the
        // step's, so the hold is read every sweep, not only once overdue.
        permissionHeldAt.set(String(state.threadId), now);
      }
      const todo = yield* threadTodoState(state.threadId);
      const lastSignalAt = outputSignalShieldsStep({
        nowMs,
        startedAt: state.startedAt,
        timeoutMs: state.timeoutMs,
      })
        ? yield* threadLastSignalAt(state.threadId)
        : null;
      const referenceMs = Math.max(
        ...[
          state.lastNudgeAt ?? state.startedAt,
          todo?.advancedAt ?? null,
          lastSignalAt,
          state.threadId === null ? null : (permissionHeldAt.get(String(state.threadId)) ?? null),
        ]
          .filter((value): value is string => value != null)
          .map((value) => Date.parse(value))
          .filter((value) => Number.isFinite(value)),
      );
      // Its worker's time out of reach since that life sign is not counted:
      // the reference shifts by the offline interval, not resets.
      const offlineMs = Number.isFinite(referenceMs)
        ? boardOfflineCreditMs(offlineIntervals.get(workerId) ?? [], referenceMs, nowMs)
        : 0;
      if (!Number.isFinite(referenceMs) || nowMs - referenceMs - offlineMs <= state.timeoutMs) {
        continue;
      }
      const card = board.cards.find((candidate) => candidate.id === state.cardId);
      if (card === undefined || card.archivedAt !== null) continue;
      const worktreePath = card.worktree?.path ?? null;
      const baseRefName = card.worktree?.baseRefName ?? null;
      if (state.mode === "build" && worktreePath !== null && baseRefName !== null) {
        const committedAt = yield* latestBranchCommitIso(card, worktreePath, baseRefName);
        const committedMs = committedAt === null ? Number.NaN : Date.parse(committedAt);
        if (Number.isFinite(committedMs) && nowMs - committedMs <= state.timeoutMs) continue;
      }
      // A requested turn the provider has not started is invisible to every life sign; nudging
      // would land behind a human's message. A delay, not a shield: bounded by
      // `lastNudgeAt ?? startedAt`.
      // Checked last, so only overdue steps pay.
      if (yield* supersededByPendingTurn(state)) continue;
      // A thread on a permission prompt or a secret request is waiting on a human and emits
      // nothing; nudging it would replace the violet wait with a stall. Only overdue steps reach
      // this. Its thread half reuses the state this tick already read; the subagent half reads
      // afresh on purpose, closing the gap if a child just asked.
      if (state.threadId !== null && (yield* threadAwaitingHuman(state, state.threadId))) {
        permissionHeldAt.set(String(state.threadId), now);
        continue;
      }
      yield* recoverStep({ card, state, fromSweep: true });
    }
    // A stamp is only ever read for a running step's thread; drop the rest so
    // the map stays bounded and a finished step's stamp cannot shield the next.
    const runningThreadIds = new Set(
      (board.stepStates ?? [])
        .filter((state) => state.status === "running" && state.threadId !== null)
        .map((state) => String(state.threadId)),
    );
    for (const id of permissionHeldAt.keys()) {
      if (!runningThreadIds.has(id)) permissionHeldAt.delete(id);
    }
    for (const id of backgroundWaits.keys()) {
      if (!runningThreadIds.has(id)) backgroundWaits.delete(id);
    }
    // Offline intervals are read only from a running step's last nudge or start, so a worker
    // without running steps drops its history and a flapping worker's list stays bounded.
    const earliestReference = new Map<BoardWorkerId, number>();
    for (const state of board.stepStates ?? []) {
      if (state.status !== "running") continue;
      const workerId = slotKeyFor(board, state).workerId;
      const at = Date.parse(state.lastNudgeAt ?? state.startedAt ?? "");
      earliestReference.set(
        workerId,
        Math.min(
          earliestReference.get(workerId) ?? Number.POSITIVE_INFINITY,
          Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY,
        ),
      );
    }
    for (const [workerId, intervals] of offlineIntervals) {
      const earliest = earliestReference.get(workerId);
      const kept =
        earliest === undefined ? [] : intervals.filter((interval) => interval.to > earliest);
      if (kept.length === 0) offlineIntervals.delete(workerId);
      else if (kept.length !== intervals.length) offlineIntervals.set(workerId, kept);
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: timeout sweep failed", { cause: Cause.pretty(cause) }),
    ),
  );

  /**
   * T3o: ends a stall episode on a todo advance or commit after it, never on output alone
   * (T3O-161). Only running or queued steps can progress; a suspended card or an unreachable
   * worker is skipped, as the commit probe may cross to that worker.
   */
  const sweepStallProgress = Effect.gen(function* () {
    const board = yield* readBoard;
    const paused = yield* workerPausedNow;
    for (const state of board.stepStates ?? []) {
      const since = state.stallSince;
      if (since === undefined) continue;
      if (state.status !== "running" && state.status !== "queued") continue;
      const card = board.cards.find((candidate) => candidate.id === state.cardId);
      if (card === undefined || card.archivedAt !== null) continue;
      if ((card as { readonly suspension?: unknown }).suspension != null) continue;
      if (paused(slotKeyFor(board, state).workerId)) continue;
      if (!(yield* progressedSince(state, card, since))) continue;
      yield* dispatchOptional({
        type: "board.card.clear-stall",
        commandId: yield* commandId("clear-stall"),
        cardId: state.cardId,
        stepId: state.stepId,
        stallSince: since,
        createdAt: yield* nowIso,
      });
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: stall progress sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  /**
   * T3o: the inbox wait log (T3O-161), one row per blocking card item. A Stalled row ignores the
   * silence clause, so one stall is one wait. Only a running step's thread can raise a request,
   * so only those are read; a card whose thread can't be read keeps its rows as they are.
   */
  const sweepInboxLog = Effect.gen(function* () {
    const board = yield* readBoard;
    const settings = yield* boardSettings;
    const paused = yield* workerPausedNow;
    const inbox = yield* boardQueries.boardInboxShell();
    const threadByCard = new Map<string, BoardThreadStateSource>();
    const signalByThread = new Map<string, string | null>();
    const uncertainCardIds = new Set<string>();
    const runningCardIds = new Set(
      (board.stepStates ?? [])
        .filter((state) => state.status === "running")
        .map((state) => String(state.cardId)),
    );
    yield* Effect.forEach(
      board.cards,
      (card) =>
        Effect.gen(function* () {
          if (card.archivedAt !== null || !runningCardIds.has(card.id)) return;
          const threadId = activeBoardCardThreadId(card.threadLinks);
          if (threadId === null) return;
          const link = card.threadLinks.find((candidate) => candidate.threadId === threadId);
          const workerId =
            link === undefined ? boardCardEffectiveWorkerId(card) : boardThreadLinkWorkerId(link);
          const state = paused(workerId)
            ? UNKNOWN_THREAD_STATE
            : yield* sweepThreadState(threadId).pipe(
                Effect.orElseSucceed(() => UNKNOWN_THREAD_STATE),
              );
          if (state === UNKNOWN_THREAD_STATE) uncertainCardIds.add(card.id);
          else if (state !== null) threadByCard.set(card.id, boardThreadStateSource(state));
          const step = boardCardStepState(board, card.id);
          if (step?.stallSince !== undefined && step.threadId !== null) {
            signalByThread.set(step.threadId, yield* threadLastSignalAt(step.threadId));
          }
        }),
      { concurrency: 4, discard: true },
    );
    const items = boardCardInboxItemsForServer({
      board,
      boardWideAutoMerge: boardWideAutoMergeOn(board, settings),
      epoch: inbox.epoch,
      acknowledged: new Set(inbox.acknowledged.map((entry) => entry.itemKey)),
      threadOf: (card) => threadByCard.get(card.id) ?? null,
      silenceOf: (step) => ({
        lastActivityAt: step.threadId === null ? null : (signalByThread.get(step.threadId) ?? null),
        timeoutMs: step.timeoutMs,
      }),
    });
    const now = yield* nowIso;
    yield* boardQueries.boardInboxLogSync({
      // T3o: a running step's stall waits on a person only once its silence passes the timeout;
      // before that the board's nudge may end it, which is no wait of the operator's (T3O-157).
      items: items
        .filter(
          (item) =>
            BOARD_INBOX_BLOCKING_TYPES.has(item.type) &&
            (item.settleUntil === null || item.settleUntil <= Date.parse(now)),
        )
        .map((item) => ({ itemKey: item.key, cardId: item.cardId, type: item.type })),
      now,
      uncertainCardIds,
      setAside: inboxLogSetAside(board.cards),
      knownCardIds: new Set(board.cards.map((card) => String(card.id))),
    });
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("board supervisor: inbox wait log sweep failed", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  // T3o: the 30s tick, one effect for production and tests (T3O-115).
  const tick = Effect.suspend(() =>
    // These sweeps ride the 30s tick: each is a board read plus an in-memory pass serialised
    // against the handlers, and the tick is the only retry for work nothing else will ask about
    // again (dropped turn ends, a restart, a worker whose reconcile did not finish).
    syncWorkerReach.pipe(
      Effect.andThen(sweepTimeouts),
      // T3o: a stall episode ends on real progress (T3O-161).
      Effect.andThen(sweepStallProgress),
      Effect.andThen(releaseFinishedThreads),
      Effect.andThen(sweepSchedules),
      Effect.andThen(sweepGates),
      Effect.andThen(sweepRetries),
      Effect.andThen(sweepAutoMergeHolds),
      // T3o: and wake merge queues whose base nothing holds (T3O-128).
      Effect.andThen(sweepMergeQueues),
      // T3o: queued off the worker at its own cadence; the next tick's gates act on it (T3O-116).
      Effect.andThen(requestMergeStageRefresh()),
      // Forge-check CI steps poll on the same cadence.
      Effect.andThen(sweepCiForgeSteps),
      // A pass with nothing behind it is held on the second tick.
      Effect.andThen(sweepOrphanedCiPasses),
      Effect.andThen(sweepAutoArchives),
      // T3o: Eliminate's undo window ends here (T3O-159).
      Effect.andThen(sweepEliminations),
      // T3o: a park whose date passed returns to Later (T3O-160).
      Effect.andThen(sweepParkReturns),
      // T3o: worker capacity's phase rule, settling and sync, then the upgrade (T3O-86).
      Effect.andThen(sweepCapacity),
      // T3o: a pending or queued row whose spawn was lost is `schedule()`'s, not a gate's;
      // without capacity admission nothing else on the tick reaches it (T3O-115).
      Effect.andThen(Effect.suspend(() => schedule())),
      // T3o: telemetry last, so a slow worker's thread reads never hold up automation (T3O-161).
      Effect.andThen(sweepInboxLog),
      // T3o: the timeout and capacity sweeps share one thread read per thread (T3O-108).
      withTickThreadStates,
    ),
  );

  const processInput = (input: SupervisorInput) => {
    switch (input.source) {
      case "domain":
        return processDomainEvent(input.event);
      case "capacity":
        capacityPassQueued = false;
        return schedule();
      case "thread":
        return noteCapacityTurn(input.signal).pipe(Effect.andThen(gateThreadSignal(input.signal)));
      case "reconcile":
        return reconcile;
      case "ci":
        return handleCiPassFinished(input.finished);
      case "forge-probe":
        return settleCiForgeProbe(input.cardId, input.runId, input.index, input.probe);
      case "forge-lookup":
        return settleCiForgeLookup(input.cardId, input.runId, input.index, input.failure);
      case "ci-skip":
        return handleCiStepSkip(input);
      case "workers":
        // A worker back online is reconciled before anything is
        // scheduled onto it.
        return syncWorkerReach.pipe(
          Effect.andThen(requeueResolvedPlacementStalls()),
          Effect.andThen(schedule()),
        );
      case "timeout-sweep":
        timeoutSweepQueued = false;
        return tick;
    }
  };

  const processInputSafely = (input: SupervisorInput) =>
    processInput(input).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("board supervisor failed to process input", {
            source: input.source,
            eventType:
              input.source === "domain"
                ? input.event.type
                : input.source === "thread"
                  ? input.signal.type
                  : input.source,
            cause: Cause.pretty(cause),
          }),
      ),
    );

  const worker = yield* makeDrainableWorker(processInputSafely);
  // Made after the worker, so shutdown interrupts a forge read still out before the worker closes.
  const forgeProbeFibers = yield* FiberSet.make<void>();
  // Coalesced: one capacity pass waits in the queue at most, whatever the snapshot rate.
  const enqueueCapacityPass = Effect.suspend(() => {
    if (capacityPassQueued) return Effect.void;
    capacityPassQueued = true;
    return worker.enqueue({ source: "capacity" }).pipe(Effect.asVoid);
  });
  requestCapacityPass = enqueueCapacityPass;

  const start: SupervisorReactorShape["start"] = Effect.fn("board-supervisor-start")(function* () {
    // forkParked holds these subscriptions until activation, so reconcile cannot rely on them and
    // ends with a state-derived kickoff. Forked first so live events queue behind reconcile.
    yield* forkParked(
      Stream.runForEach(boardEngine.liveBoardEvents, (event) => {
        // A worktree provisioned or cleaned up triggers a cleanup
        // pass. Straight to the single-flight sweep, not the worker: the pass
        // never touches step state, and it coalesces a burst into one run.
        if (
          event.type === "board.card-worktree-ready" ||
          event.type === "board.card-worktree-reclaimed"
        ) {
          return requestWorktreeSweep({ eventCardId: event.payload.cardId });
        }
        // T3o: a human's Retry or Cancel on a card's setup (T3O-86).
        if (event.type === "board.card-resources-recorded") {
          const requested = event.payload.setupRequested;
          return Option.isSome(cardSetup) && requested !== undefined
            ? cardSetup.value.onRequested(event.payload.card, requested)
            : Effect.void;
        }
        if (
          event.type !== "board.card-moved" &&
          // A card changed project. Human-only and rare, and the whole
          // point is that the agent working the card in the OLD repository is
          // stopped now rather than at the next step boundary.
          event.type !== "board.card-project-changed" &&
          event.type !== "board.card-created" &&
          event.type !== "board.card-stage-thread-requested" &&
          event.type !== "board.card-updated" &&
          event.type !== "board.card-step-completed" &&
          // A human's "start it anyway". Rare, and the whole point is
          // that it takes effect on the click rather than at the next step
          // boundary, so it has to cross this filter.
          event.type !== "board.card-step-force-start-requested" &&
          // A step going back to the build queue. Emitted by every
          // recovery too, which is a handful of events an hour at most — far
          // below the volume that made thread activity need filtering at the
          // gateway (`ThreadGatewayV1.observe`).
          event.type !== "board.card-step-recovered" &&
          // A step parked or settled may end a pending auto-plan
          // request. Step boundaries, so a handful an hour.
          event.type !== "board.card-step-awaiting-input" &&
          event.type !== "board.card-step-paused" &&
          event.type !== "board.card-step-settled" &&
          event.type !== "board.card-archived" &&
          event.type !== "board.card-deleted" &&
          event.type !== "board.plans-approved" &&
          // A re-pin or a finished move can start a held card.
          event.type !== "board.card-worker-pinned" &&
          event.type !== "board.card-worker-move-recorded" &&
          // A worker removed stalls what ran there; a re-add can
          // resume it.
          event.type !== "board.worker-removed" &&
          event.type !== "board.card-worker-removal" &&
          // A project's CI switched off moves its cards on from CI.
          // Settings edits and busy CI flakes (T3O-129), at most one per pass.
          event.type !== "board.project-stage-config-set" &&
          // The card's PR moved, or a thread joined the card: its threads'
          // PR links follow (T3O-75). One per PR change or spawn.
          event.type !== "board.card-pull-request-recorded" &&
          event.type !== "board.card-thread-linked" &&
          // A plan review started (its policy is recorded as delivered), stopped, or had its
          // target changed. A few per review.
          event.type !== "board.plan-review-stopped" &&
          event.type !== "board.plan-review-rounds-changed" &&
          event.type !== "board.plan-review-started" &&
          // T3o: a split approved after review, or undone, changes the review policy (T3O-105).
          event.type !== "board.split-approval-changed" &&
          // T3o: only a parent's forwarded plan edit; ordinary planning edits are frequent
          // and must not wake the supervisor (T3O-156).
          !(event.type === "board.plan-written" && event.payload.forwardedFromCardId !== undefined)
        ) {
          return Effect.void;
        }
        return worker.enqueue({ source: "domain", event });
      }),
    );
    // Thread signals from the gateway. A session coming up matters only for a
    // thread orphaned by a rejected admit — the durable delivery point for its
    // turn interrupt — and the todo signals feed the todo cache, not this.
    yield* forkParked(
      Stream.runForEach(threads.observe, (signal) => {
        knownDeletedThreads.delete(String(signal.threadId));
        if (signal.type === "session-started" && !orphanedThreads.has(String(signal.threadId))) {
          return Effect.void;
        }
        if (
          signal.type === "todos-changed" ||
          signal.type === "thread-deleted" ||
          signal.type === "usage-recorded"
        ) {
          return Effect.void;
        }
        return worker.enqueue({ source: "thread", signal });
      }),
    );
    // T3o: capacity frees through other boards too, which only a snapshot shows (T3O-86). A
    // snapshot from a worker this board has steps queued on runs a pass, after 0–2 s of
    // jitter, at most one pending at a time.
    if (Option.isSome(capacityClient)) {
      let pending = false;
      yield* forkParked(
        Stream.runForEach(capacityClient.value.changes, (workerId) =>
          Effect.gen(function* () {
            if (pending) return;
            const board = yield* readBoard;
            // An unplaced card can take any worker its pin allows, whichever one its wait names.
            const couldTake = (cardId: BoardCardId) => {
              const card = board.cards.find((candidate) => candidate.id === cardId);
              return (
                card !== undefined &&
                !boardCardHoldsWorktree(card) &&
                (card.pinnedWorkerId === null || card.pinnedWorkerId === workerId)
              );
            };
            const waiting =
              (board.stepStates ?? []).some(
                (state) =>
                  state.status === "queued" &&
                  (state.queuedDetail?.workerId === workerId ||
                    state.queuedBy === "agent-cap" ||
                    (state.mode === "build" && couldTake(state.cardId))),
              ) || [...ciWaitingForRoom.values()].some((ci) => ci.workerId === workerId);
            if (!waiting) return;
            pending = true;
            // Forked, so snapshots arriving during the jitter are dropped rather than queued.
            yield* Effect.sleep(Duration.millis(yield* Random.nextIntBetween(0, 2000))).pipe(
              Effect.andThen(enqueueCapacityPass),
              Effect.ensuring(Effect.sync(() => (pending = false))),
              Effect.forkDetach,
            );
          }),
        ),
      );
    }
    // Worker changes — status, providers, checkouts, setups — can
    // start a card held for its worker. Absent on a local-only harness.
    if (Option.isSome(placement)) {
      yield* forkParked(
        Stream.runForEach(placement.value.changes, (summary) =>
          Effect.gen(function* () {
            const at = Date.parse(yield* nowIso);
            for (const view of summary.workers) {
              if (view.status.state !== "online" && !droppedWorkers.has(view.id)) {
                droppedWorkers.set(view.id, at);
              }
            }
            yield* worker.enqueue({ source: "workers" });
          }),
        ),
      );
    }
    // T3o: holds are refreshed every 20 s outside the supervisor queue (T3O-87).
    if (Option.isSome(capacityClient)) {
      yield* forkParked(
        Effect.forever(
          Effect.sleep(Duration.millis(HOLD_REFRESH_MS)).pipe(Effect.andThen(refreshHolds)),
        ),
      );
    }
    if (Option.isSome(workerCapacity)) {
      yield* workerCapacity.value.registerLocalBoardThreads(
        readBoard.pipe(
          Effect.map(localBoardThreadIds),
          Effect.orElseSucceed(() => new Set<string>()),
        ),
      );
    }
    // The server restarts mid-step: reconcile persisted step state, serialised
    // ahead of the live events now flowing into the same worker queue.
    yield* worker.enqueue({ source: "reconcile" });
    // T3o: an upgrade already recorded unblocks placement now, not at the first sweep.
    if (Option.isSome(capacityAdmission)) yield* forkParked(startCapacityUpgrade);
    // Periodic timeout sweep: rides the worker so it never races the
    // event handlers. 30s granularity is plenty against minutes-scale timeouts.
    // Coalesced: a slow worker gets one waiting sweep, not a backlog of them.
    yield* forkParked(
      Effect.forever(
        Effect.sleep("30 seconds").pipe(
          Effect.flatMap(() => {
            if (timeoutSweepQueued) return Effect.void;
            timeoutSweepQueued = true;
            return worker.enqueue({ source: "timeout-sweep" });
          }),
        ),
      ),
    );
  });

  return {
    start,
    reconcile,
    // Forge-check CI steps poll on the sweep too.
    sweep: sweepTimeouts.pipe(
      // T3o: and a stall episode's end on real progress (T3O-161).
      Effect.andThen(sweepStallProgress),
      Effect.andThen(sweepCiForgeSteps),
      Effect.andThen(sweepOrphanedCiPasses),
      // T3o: and worker capacity's phase rule and sync (T3O-86).
      Effect.andThen(sweepCapacity),
      withTickThreadStates,
      // A forge read answers through the queue: the sweep waits for any it started to land.
      Effect.andThen(
        Effect.suspend(() =>
          forgeProbesInFlight.size === 0
            ? Effect.void
            : awaitForgeProbes.pipe(Effect.andThen(worker.drain)),
        ),
      ),
    ),
    refreshHolds,
    readyWorkerCapacity: (projectId) =>
      readBoard.pipe(Effect.flatMap((board) => readyWorkersFor(board, projectId))),
    fireSchedules: sweepSchedules,
    fireAutoArchives: sweepAutoArchives,
    startArmed: sweepGates,
    tick: tick.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("board supervisor: tick failed", { cause: Cause.pretty(cause) }),
      ),
    ),
    fireRetries: sweepRetries,
    fireAutoMerges: sweepAutoMergeHolds,
    releaseThreads: releaseFinishedThreads,
    drainScheduling: worker.drain,
    drain: worker.drain.pipe(
      Effect.andThen(cardCleanupWorker.drain),
      Effect.andThen(cardRetireWorker.drain),
      Effect.andThen(mergeStageRefreshWorker.drain),
      // A queue's wake dispatches commands of its own, which the main worker then handles.
      Effect.andThen(mergeQueueWorker.drain),
      Effect.andThen(worker.drain),
    ),
    // CI passes run on their own fibers and report through the
    // worker; a pass's end can start the next one, so this loops until none
    // is running. Never used by `drain`: a long pass would block it.
    drainCi: Effect.suspend(function drainCi(): Effect.Effect<void> {
      return ciPasses.awaitIdle.pipe(
        Effect.andThen(awaitForgeProbes),
        Effect.andThen(worker.drain),
        Effect.andThen(
          Effect.suspend(() =>
            ciPasses.busy() || forgeProbesInFlight.size > 0 ? drainCi() : Effect.void,
          ),
        ),
      );
    }),
    retryCi: (cardId, action = "retry") =>
      action === "stop"
        ? answerCiAction("stop", cardId, stopCi(cardId))
        : answerCiAction("retry", cardId, retryCi(cardId)),
    restartCi: (cardId, options) =>
      restartCi(cardId, options).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: restart CI failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "failed" } as const)),
        ),
      ),
    ciSendBack: (cardId) =>
      ciSendBack(cardId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: CI send-back failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "failed" } as const)),
        ),
      ),
    skipCi: (cardId, stamp) =>
      skipCi(cardId, stamp).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: skip CI failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "failed" } as const)),
        ),
      ),
    skipCiStep: (input, stamp) =>
      skipCiStep(input, stamp).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: skip CI step failed", {
            cardId: input.cardId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "failed" } as const)),
        ),
      ),
    sweepWorktrees: (options) => requestWorktreeSweep(options),
    // The main worker first: boot reconcile and event handlers are what
    // request passes, so a pass may not be queued until they have run.
    drainWorktreeSweep: worker.drain.pipe(
      Effect.andThen(cardCleanupWorker.drain),
      Effect.andThen(cardRetireWorker.drain),
      Effect.andThen(worktreeSweepWorker.drain),
    ),
    checkWorktree: (cardId) =>
      checkCardWorktree(cardId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: worktree check failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "failed" } as const)),
        ),
      ),
    forceRemoveWorktree: (cardId) =>
      forceRemoveCardWorktree(cardId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: forced worktree removal failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "failed" } as const)),
        ),
      ),
    // Outside the serialised worker: request-scoped, and they touch no step state. Total: an RPC
    // or agent tool call owes its caller an answer, not an unhandled failure. A card being created
    // has no placement, so its project's local checkout answers.
    resolvePullRequestLink: (projectId, target) =>
      workspaces.localProject(projectId).pipe(
        Effect.flatMap((workspace) => resolvePullRequestLink(workspace, target)),
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: pull request link lookup failed", {
            projectId,
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.as({
              outcome: "refused",
              detail: "The pull request could not be looked up. See the server log for details.",
            } as const),
          ),
        ),
      ),
    linkPullRequest: (cardId, target, options) =>
      linkPullRequest(cardId, target, options).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: pull request link failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.as({
              outcome: "refused",
              detail: "The pull request could not be linked. See the server log for details.",
            } as const),
          ),
        ),
      ),
    refreshPullRequest: (cardId, options) =>
      Effect.flatMap(readCard(cardId), (card) =>
        card === null
          ? Effect.succeed({ outcome: "unknown-card" } as const)
          : refreshCardPullRequest(card, undefined, options),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: pull request refresh failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(
            // T3o: TOTAL, like the merge beside it — the RPC owes the
            // user an answer, and "the lookup broke" is one they can act on.
            Effect.as({
              outcome: "lookup-failed",
              detail: "The pull request could not be looked up. See the server log for details.",
            } as const),
          ),
        ),
      ),
    mergeQueueStartNow: (cardId) =>
      startMergeQueueCardNow(cardId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: start now failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.as({
              outcome: "refused",
              detail: "The merge could not be attempted. See the server log for details.",
            } as const),
          ),
        ),
      ),
    mergePullRequest: (cardId) =>
      mergeCardPullRequestByHand(cardId).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("board supervisor: merge failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(
            Effect.as({
              outcome: "refused",
              detail: "The merge could not be attempted. See the server log for details.",
            } as const),
          ),
        ),
      ),
    requestReviewRound: (cardId, carry, decidedBy) =>
      requestReviewRound(cardId, carry, decidedBy).pipe(
        Effect.catchCause((cause) =>
          // Total for the same reason the other two are: an RPC handler owes
          // the user a response, and a read-model hiccup must read as "the
          // round did not start" rather than as an unhandled failure on a
          // button click.
          Effect.logWarning("board supervisor: review round request failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "failed" } as const)),
        ),
      ),
    submitForMerge: (cardId) =>
      submitCardForMerge(cardId).pipe(
        Effect.catchCause((cause) =>
          // Total for the same reason merging is: an RPC handler owes the user
          // a response, and a read-model hiccup must read as "it did not
          // start" rather than as an unhandled failure on a button click.
          Effect.logWarning("board supervisor: submit for merge failed", {
            cardId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as({ outcome: "failed" } as const)),
        ),
      ),
  } satisfies SupervisorReactorShape;
});

/** The live threads this board runs on its own server, which its capacity counts as its own. */
const localBoardThreadIds = (board: BoardState): ReadonlySet<string> => {
  const ids = new Set<string>();
  for (const card of board.cards) {
    for (const link of card.threadLinks) {
      if (
        isLiveBoardCardThreadLink(link) &&
        boardThreadLinkWorkerId(link) === BOARD_LOCAL_WORKER_ID
      ) {
        ids.add(String(link.threadId));
      }
    }
  }
  return ids;
};

export const SupervisorReactorLive = Layer.effect(SupervisorReactor, make);
