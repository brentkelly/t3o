/**
 * The board's thread gateway over orchestration-v2, and the ONLY board module that may import
 * upstream orchestration, persistence or provider code (`threadGatewayBoundary.test.ts`).
 * Signals and the todo log read `EventSinkV2` unbounded: the supervisor must never have its
 * subscription dropped under load the way a bounded RPC subscriber may.
 */
import {
  type ChatAttachment,
  CommandId,
  deriveBoardCardThreadState,
  isBoardMintedCommandId,
  isThreadAwaitingPermission,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  ThreadId,
  type EnvironmentAuthorizationError,
} from "@t3tools/contracts";
import { subagentAwaitsUser } from "@t3tools/shared/agentAwareness";
import { boardThreadSessionStatus, boardThreadStateSource } from "@t3tools/shared/boardThreadState";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Duration from "effect/Duration";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { isAutoSettlementCandidate } from "../orchestration-v2/ThreadSettlementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { BoardScheduleLauncher } from "./schedules/BoardScheduleLauncher.ts";
import { limitRecoveryCommand } from "../orchestration-v2/UsageLimitRecoveryWorker.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as ProjectService from "../project/ProjectService.ts";
import {
  ThreadCommandFailedError,
  ThreadCommandRefusedError,
  deletedThreadState,
  LocalThreadGateway,
  ThreadGateway,
  type LocalThreadGatewayShape,
  ThreadReadError,
  type BoardSessionStatus,
  type BoardThreadRecord,
  type BoardThreadState,
  type BoardTodoItem,
  type ThreadGatewayShape,
  type ThreadSignal,
  type ThreadSignalBatch,
  type TodoLogEntry,
  type TodoSignal,
  type UsageSignal,
} from "./ThreadGateway.ts";

type ServerCommand = OrchestrationV2Command | OrchestrationV2InternalCommand;
type DispatchError =
  | Orchestrator.OrchestratorV2Error
  | ThreadManagement.ThreadManagementProviderInstanceDisabledError
  | AttachmentClaims.AttachmentClaimError
  | EnvironmentAuthorizationError;

/** The message the board's own turns carry as their author. The board stands
    in for the human who set the card up, exactly as v2's own usage-limit
    resume does (`limit-resume:`), so the transcript reads as a user prompt. */
const BOARD_AUTHOR = { createdBy: "user", creationSource: "server" } as const;

// ── Thread state ───────────────────────────────────────────────────────

/** The shared adapter's session status, in the gateway's vocabulary. */
const sessionStatusOf = (shell: OrchestrationV2ThreadShell): BoardSessionStatus => {
  const status = boardThreadSessionStatus(shell);
  if (status === null) return "none";
  return status === "ready" ? "idle" : status;
};

const isoOrNull = (value: DateTime.Utc | null | undefined): string | null =>
  value == null ? null : DateTime.formatIso(value);

/**
 * Whether v2's recovery worker will ever auto-resume this thread's usage limit, read through
 * the worker's own policy as of the end of time (an unreopened window still counts). A thread
 * v2 will never resume (archived, settled, holding a question, reset no later than the failure)
 * stays the board's to resume.
 */
const v2RecoversLimit = (shell: OrchestrationV2ThreadShell): boolean =>
  limitRecoveryCommand(shell, true, Number.POSITIVE_INFINITY) !== null;

export const boardThreadStateFromShell = (
  shell: OrchestrationV2ThreadShell,
  nowMs: number,
): BoardThreadState => {
  const source = boardThreadStateSource(shell);
  const usageLimited = shell.status === "failed" && shell.lastErrorClass === "usage_limit";
  const resetAt = shell.usageLimitResetAt ?? null;
  const recovery = shell.limitRecovery ?? null;
  return {
    threadId: shell.id,
    projectId: shell.projectId,
    deleted: shell.deletedAt !== null,
    archived: shell.archivedAt !== null,
    settlementDecided: shell.settledOverride !== null,
    sessionStatus: sessionStatusOf(shell),
    // `activeRunId` covers preparing, starting and running; a run in `waiting`
    // has finished its provider turn and only awaits its checkpoint.
    activeTurnRef: shell.activeRunId,
    awaitingUserInput: source.hasPendingUserInput,
    awaitingPermission: isThreadAwaitingPermission(source),
    backgroundWork: source.backgroundLiveness ?? null,
    // An active run, or a question someone can still answer. A
    // failed latest run is dead whatever else the shell still says.
    alive: shell.status !== "failed" && (shell.activeRunId !== null || source.hasPendingUserInput),
    waitingOnBackground: deriveBoardCardThreadState(source).waitingOnBackground,
    autoSettleCandidate: isAutoSettlementCandidate(shell, nowMs),
    worktreePath: shell.worktreePath,
    modelSelection: shell.modelSelection,
    usageLimit: usageLimited
      ? {
          resetAt,
          message: shell.lastError ?? null,
          resumeArmed:
            recovery !== null &&
            recovery.autoResume &&
            recovery.runId === shell.latestRunId &&
            recovery.resetAt === resetAt &&
            v2RecoversLimit(shell),
        }
      : null,
    turnRequestedAt: isoOrNull(shell.latestRunRequestedAt),
    pendingRequestAt: source.pendingRequestAt ?? null,
  };
};

// ── Signals ────────────────────────────────────────────────────────────

/** `IdleCompactionService`'s message ids: every run carries its message's id, so no memory. */
const IDLE_COMPACTION_MESSAGE_PREFIX = "idle-compact:";
const isIdleCompactionRun = (run: { readonly userMessageId: string }) =>
  run.userMessageId.startsWith(IDLE_COMPACTION_MESSAGE_PREFIX);

/** How a run ended, or null while it is still going. */
type TurnOutcome = "completed" | "failed" | "interrupted" | "cancelled";

const turnOutcomeOf = (status: OrchestrationV2Run["status"]): TurnOutcome | null => {
  switch (status) {
    // A provider turn that finished persists as `waiting` until its checkpoint
    // lands, then `completed`; the board's turn ended at the first of the two.
    case "waiting":
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "interrupted":
      return "interrupted";
    case "cancelled":
    case "rolled_back":
      return "cancelled";
    default:
      return null;
  }
};

/** v2's plan step statuses in the board's todo vocabulary (v1's names). */
const todoStatusOf = (status: string): string => (status === "running" ? "inProgress" : status);

/** The todo signal one stored event carries, if any. */
const todoSignal = (stored: OrchestrationV2StoredEvent): TodoSignal | null => {
  const event = stored.event;
  if (event.type === "plan.updated" && event.payload.kind === "todo_list") {
    const todos: ReadonlyArray<BoardTodoItem> = event.payload.steps.map((step) => ({
      step: step.text,
      status: todoStatusOf(step.status),
    }));
    return {
      type: "todos-changed",
      threadId: event.threadId,
      todos,
      at: DateTime.formatIso(event.occurredAt),
    };
  }
  if (event.type === "thread.deleted") {
    return { type: "thread-deleted", threadId: event.threadId };
  }
  return null;
};

/** Command-id prefixes the server mints for commands no person issued: v2's
    own (`command:`, `provider-continuation:`, `limit-resume:`), and every
    `server:` reactor, the board's included. A client's command id is a bare
    UUID. */
const SERVER_COMMAND_PREFIXES = [
  "command:",
  "provider-continuation:",
  "limit-resume:",
  "server:",
] as const;

/** Message ids upstream gives a person's answer to a question, and approval feedback. */
const PERSON_ANSWER_PREFIXES = ["async-answer:", "approval-feedback:"] as const;

/** Whether a person issued this command from a client, read from its id alone. */
const isHumanCommandId = (commandId: CommandId | null): boolean =>
  commandId !== null && !SERVER_COMMAND_PREFIXES.some((prefix) => commandId.startsWith(prefix));

/** Narrower than `isHumanCommandId`: an MCP tool call (`mcp:`) is another agent, never a person. */
const isPersonCommandId = (commandId: CommandId | null): boolean =>
  isHumanCommandId(commandId) && !commandId?.startsWith("mcp:");

/**
 * Who asked for a run. `board` is a board-minted command, `limit-resume` is v2's usage-limit
 * recovery, `human` is a message a person sent from a client, and anything else is `engine`:
 * v2 carrying on work it already had (a wake, a restart continuation, a delegated task, a steer).
 */
const runOrigin = (
  commandId: CommandId | null,
  run: OrchestrationV2Run,
  message: Pick<OrchestrationV2ConversationMessage, "createdBy" | "creationSource">,
): "board" | "limit-resume" | "engine" | "human" => {
  if (isBoardMintedCommandId(commandId)) return "board";
  if (commandId?.startsWith("limit-resume:")) return "limit-resume";
  // `user` from `server` is never a person typing: it is the board's own message (BOARD_AUTHOR)
  // or v2's async-answer run, whose step `input-resolved` already un-parked, so neither may read
  // as a human turn.
  if (
    message.createdBy !== "user" ||
    message.creationSource === "server" ||
    run.workStartedAt !== undefined ||
    run.restartContinuationOfRunId !== undefined ||
    run.delegatedTaskId !== undefined ||
    run.delegatedCompletion !== undefined
  ) {
    return "engine";
  }
  return "human";
};

/**
 * Turns one stored event into the supervisor's signals. Stateful only to report each run end,
 * interrupt request and question ONCE: v2 rewrites those in place, so the same fact arrives as
 * several `*.updated` events. The memory is bounded.
 */
export const makeSignalReader = () => {
  const seen = new Set<string>();
  const SEEN_LIMIT = 4096;
  const firstTime = (key: string): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > SEEN_LIMIT) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    return true;
  };
  const one = (signal: ThreadSignal | null): ReadonlyArray<ThreadSignal> =>
    signal === null ? [] : [signal];
  // Runs nobody on the board asked for, by their message, until that message
  // says who wrote it (`run.created` above).
  const awaitingMessage = new Map<
    string,
    { readonly run: OrchestrationV2Run; readonly commandId: CommandId | null }
  >();
  // Runs last seen `queued`. v2 cancels a queued run (steered, deleted or archived) under the
  // human's command id with `startedAt` null, the same shape as a Stop during start-up, and only
  // the remembered status tells them apart. A run with none keeps the Stop reading.
  const queuedRuns = new Set<string>();
  const noteRunStatus = (run: OrchestrationV2Run): boolean => {
    const key = String(run.id);
    const wasQueued = queuedRuns.delete(key);
    if (run.status === "queued") {
      queuedRuns.add(key);
      if (queuedRuns.size > SEEN_LIMIT) {
        const oldest = queuedRuns.values().next().value;
        if (oldest !== undefined) queuedRuns.delete(oldest);
      }
    }
    return wasQueued;
  };

  return (stored: OrchestrationV2StoredEvent): ReadonlyArray<ThreadSignal> => {
    const event = stored.event;
    switch (event.type) {
      case "run.created": {
        // Only a turn someone ASKED for is a request; v2 carrying on its own work is not, and its limit
        // resume is told apart so only the usage-limit park wakes. The run's message (committed right
        // after it in the same command) decides who asked, so the run waits for it.
        const run = event.payload;
        noteRunStatus(run);
        // Idle `/compact` the server ran on a quiet thread: never the agent's turn.
        if (isIdleCompactionRun(run)) return [];
        if (isBoardMintedCommandId(stored.commandId)) {
          return [
            {
              type: "turn-requested",
              threadId: event.threadId,
              byBoard: true,
              at: DateTime.formatIso(run.requestedAt),
            },
          ];
        }
        if (stored.commandId?.startsWith("limit-resume:")) {
          return [{ type: "limit-resumed", threadId: event.threadId }];
        }
        awaitingMessage.delete(String(run.userMessageId));
        awaitingMessage.set(String(run.userMessageId), { run, commandId: stored.commandId });
        if (awaitingMessage.size > SEEN_LIMIT) {
          const oldest = awaitingMessage.keys().next().value;
          if (oldest !== undefined) awaitingMessage.delete(oldest);
        }
        return [];
      }
      case "message.updated": {
        const message = event.payload;
        const pending = awaitingMessage.get(String(message.id));
        if (pending === undefined) return [];
        awaitingMessage.delete(String(message.id));
        if (runOrigin(pending.commandId, pending.run, message) !== "human") return [];
        return [
          {
            type: "turn-requested",
            threadId: event.threadId,
            byBoard: false,
            ...(pending.commandId?.startsWith("mcp:") === true ? { byAgent: true } : {}),
            at: DateTime.formatIso(pending.run.requestedAt),
          },
        ];
      }
      case "run.updated": {
        const run = event.payload;
        const wasQueued = noteRunStatus(run);
        const outcome = turnOutcomeOf(run.status);
        if (outcome !== null && isIdleCompactionRun(run)) {
          firstTime(`run:${run.id}`); // so its checkpoint's `completed` stays quiet too
          return [];
        }
        if (outcome === null || !firstTime(`run:${run.id}`)) return [];
        // A run cancelled without leaving the queue was never a turn (steered, deleted, or dropped
        // with the thread). A queued run that FAILED to start is a turn that never began, read below.
        if (wasQueued && run.status === "cancelled") return [];
        // A run that failed without ever starting is a turn that never began —
        // workspace preparation, or the provider refusing it.
        if (outcome === "failed" && run.startedAt === null) {
          return [
            {
              type: "turn-start-failed",
              threadId: event.threadId,
              detail: "The turn failed before it started.",
            },
          ];
        }
        const ended: ThreadSignal = {
          type: "turn-ended",
          threadId: event.threadId,
          turnRef: String(run.id),
        };
        // v2 records no interrupt request for a run its provider never started, so a Stop during
        // start-up arrives only as this end. Report the Stop first, or the board reads an unexplained
        // ending and nudges the card on.
        if (
          (run.status === "interrupted" || run.status === "cancelled") &&
          run.startedAt === null &&
          isHumanCommandId(stored.commandId) &&
          firstTime(`interrupt-run:${run.id}`)
        ) {
          return [{ type: "interrupt-requested", threadId: event.threadId }, ended];
        }
        return [ended];
      }
      case "turn-item.updated": {
        const item = event.payload;
        if (item.type !== "run_interrupt_request" || !firstTime(`interrupt:${item.id}`)) return [];
        // The run's end then needs no Stop of its own (below).
        if (item.runId !== null) firstTime(`interrupt-run:${item.runId}`);
        return [{ type: "interrupt-requested", threadId: event.threadId }];
      }
      case "runtime-request.updated": {
        const request = event.payload;
        if (request.kind === "auth_refresh") return [];
        if (request.kind === "user_input") {
          if (request.status === "pending") {
            return firstTime(`input:${request.id}`)
              ? [{ type: "input-requested", threadId: event.threadId }]
              : [];
          }
          // Only an ANSWER resumes a parked step: a question that
          // was cancelled or expired is still unanswered.
          return firstTime(`input-closed:${request.id}`)
            ? [
                {
                  type: "input-resolved",
                  threadId: event.threadId,
                  answered:
                    request.status === "resolved" && Object.keys(request.answers ?? {}).length > 0,
                  byBoard: isBoardMintedCommandId(stored.commandId),
                  ...(stored.commandId?.startsWith("mcp:") === true ? { byAgent: true } : {}),
                },
              ]
            : [];
        }
        return request.status === "resolved" && firstTime(`approval:${request.id}`)
          ? [{ type: "approval-responded", threadId: event.threadId }]
          : [];
      }
      case "provider-session.attached":
        return [{ type: "session-started", threadId: event.threadId }];
      default:
        return one(todoSignal(stored));
    }
  };
};

const FOLLOW_RETRY = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
);

/**
 * The engine's stored events after `startAfter` (from now on when omitted), for
 * as long as the subscriber runs. A failed read (the log is read from SQLite
 * during catch-up) resubscribes after the last event delivered rather than
 * ending the stream, so a transient error neither drops nor repeats a signal.
 */
export const followStoredEvents = (
  sink: Pick<EventSink.EventSinkV2["Service"], "stream" | "latestSequence">,
  retrySchedule: Schedule.Schedule<unknown, unknown> = FOLLOW_RETRY,
  startAfter: number | null = null,
): Stream.Stream<OrchestrationV2StoredEvent> =>
  Stream.suspend(() => {
    let cursor: number | null = startAfter;
    const after = Effect.suspend(() =>
      cursor === null ? sink.latestSequence() : Effect.succeed(cursor),
    );
    return Stream.unwrap(
      Effect.map(after, (sequence) => {
        cursor = sequence;
        return sink.stream({ afterSequence: sequence });
      }),
    ).pipe(
      Stream.tap((stored) =>
        Effect.sync(() => {
          cursor = stored.sequence;
        }),
      ),
      Stream.tapError((error) =>
        Effect.logWarning("board thread gateway: event stream failed; resubscribing", error),
      ),
      Stream.retry(retrySchedule),
      Stream.catchCause((cause) =>
        Stream.fromEffectDrain(Effect.logError("board thread gateway: signal stream ended", cause)),
      ),
    );
  });

/**
 * How far before a resume cursor `readSignalLog` starts reading, to rebuild the reader's
 * memory. Best effort: a queued run that started further back is forgotten, and if it is later
 * cancelled out of the queue it reads as a Stop and pauses its card.
 */
const SIGNAL_READER_WARMUP_EVENTS = 4096;

/**
 * The signals after `afterSequence` (from now when null), batched by log position. A resume
 * replays the events before the cursor through the stateful reader with their signals
 * discarded, so a run interrupted by a dropped stream is still reported once, correctly attributed.
 */
export const readSignalLog = (
  sink: Pick<EventSink.EventSinkV2["Service"], "stream" | "latestSequence">,
  afterSequence: number | null,
  retrySchedule: Schedule.Schedule<unknown, unknown> = FOLLOW_RETRY,
  usage?: (stored: OrchestrationV2StoredEvent) => Effect.Effect<UsageSignal | null>,
): Stream.Stream<ThreadSignalBatch> =>
  Stream.suspend(() => {
    const read = makeSignalReader();
    const startAfter =
      afterSequence === null ? null : Math.max(0, afterSequence - SIGNAL_READER_WARMUP_EVENTS);
    return followStoredEvents(sink, retrySchedule, startAfter).pipe(
      Stream.mapEffect((stored) => {
        const signals = read(stored);
        // The warm-up replay only rebuilds the reader, so it looks nothing up.
        const fresh = afterSequence === null || stored.sequence > afterSequence;
        if (usage === undefined || !fresh) {
          return Effect.succeed({ sequence: stored.sequence, signals });
        }
        return Effect.map(usage(stored), (signal) => ({
          sequence: stored.sequence,
          signals: signal === null ? signals : [...signals, signal],
        }));
      }),
      Stream.filter(
        (batch) =>
          batch.signals.length > 0 && (afterSequence === null || batch.sequence > afterSequence),
      ),
    );
  });

// ── Usage ──────────────────────────────────────────────────────────────

const FINISHED_TURN_STATUSES = new Set<OrchestrationV2ProviderTurn["status"]>([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
]);

/** The provider turn a stored event finished, if any. T3O-77 counts only these. */
export const finishedProviderTurnOf = (
  stored: OrchestrationV2StoredEvent,
): { readonly threadId: ThreadId; readonly turn: OrchestrationV2ProviderTurn } | null => {
  const event = stored.event;
  if (event.type !== "provider-turn.updated") return null;
  if (!FINISHED_TURN_STATUSES.has(event.payload.status)) return null;
  return { threadId: event.threadId, turn: event.payload };
};

type UsageRecords = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "providerThreads" | "attempts"
>;

const delegatedFromOf = (thread: UsageRecords["thread"]): ThreadId | null =>
  thread.delegatedFrom?.threadId ??
  (thread.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null);

/** How far up a delegation chain the board looks for a card's linked thread. */
const MAX_DELEGATION_DEPTH = 8;

/**
 * One finished turn as the board's usage signal, or null for a turn the board never counts.
 * A native subagent's turn has no attempt of its own (`runAttemptId` null) or runs on a
 * provider thread other than its attempt's; its spend already rides the root turn's
 * `otherUsage`. A local command describes its result, not model work.
 */
export const usageSignalOf = (
  records: UsageRecords,
  turn: OrchestrationV2ProviderTurn,
): UsageSignal | null => {
  const usage = turn.turnTokenUsage ?? null;
  if (usage?.localCommand === true || turn.runAttemptId === null) return null;
  const attempt = records.attempts.find((candidate) => candidate.id === turn.runAttemptId);
  if (attempt !== undefined && attempt.providerThreadId !== turn.providerThreadId) return null;
  const thread = records.thread;
  const driver = records.providerThreads.find(
    (candidate) => candidate.id === turn.providerThreadId,
  )?.driver;
  // A turn that used several models credits the first: the split is not reported.
  const model = usage?.models?.[0] ?? turn.model ?? thread.modelSelection.model;
  const delegatedFrom = delegatedFromOf(thread);
  return {
    type: "usage-recorded",
    threadId: thread.id,
    providerTurnId: String(turn.id),
    driver: driver ?? String(thread.modelSelection.instanceId),
    model: model.trim().length === 0 ? null : model,
    delegationChain: delegatedFrom === null ? [] : [delegatedFrom],
    usage,
  };
};

/**
 * The signal with its whole delegation chain, nearest first: a delegate's delegate is
 * credited to the nearest linked ancestor, and only the board knows which one is linked.
 */
export const withDelegationAncestry = Effect.fnUntraced(function* (
  signal: UsageSignal,
  readThread: (threadId: ThreadId) => Effect.Effect<UsageRecords["thread"] | null>,
) {
  const chain = [...signal.delegationChain];
  const seen = new Set<string>([String(signal.threadId), ...chain.map(String)]);
  while (chain.length > 0 && chain.length < MAX_DELEGATION_DEPTH) {
    const thread = yield* readThread(chain.at(-1)!);
    const next = thread === null ? null : delegatedFromOf(thread);
    if (next === null || seen.has(String(next))) break;
    seen.add(String(next));
    chain.push(next);
  }
  return { ...signal, delegationChain: chain };
});

// ── Errors ─────────────────────────────────────────────────────────────

const REFUSAL_TAGS = new Set<string>([
  "OrchestratorCommandRejectedError",
  "OrchestratorCommandPreviouslyRejectedError",
  "OrchestratorSubagentThreadReadOnlyError",
  "OrchestratorThreadAboveModeLimitError",
  "ThreadManagementProviderInstanceDisabledError",
]);

const describe = (error: unknown): string => {
  if (error !== null && typeof error === "object") {
    const record = error as { readonly detail?: unknown; readonly cause?: unknown };
    if (typeof record.detail === "string") return record.detail;
    if (typeof record.cause === "string") return record.cause;
    if (record.cause instanceof Error) return record.cause.message;
  }
  return error instanceof Error ? error.message : String(error);
};

/** The engine refuses a command whose thread or run is in the wrong state with
    an `OrchestratorDispatchError` carrying its reason as a sentence; one that
    wraps a real failure carries the failure. */
const isRefusal = (error: DispatchError): boolean =>
  REFUSAL_TAGS.has(error._tag) ||
  (error._tag === "OrchestratorDispatchError" && typeof error.cause === "string");

export const commandError = (command: string, threadId: ThreadId) => (error: DispatchError) =>
  isRefusal(error)
    ? new ThreadCommandRefusedError({
        command,
        threadId,
        detail: describe(error),
        ...(error._tag === "ThreadManagementProviderInstanceDisabledError"
          ? { reason: "provider-disabled" as const }
          : {}),
      })
    : new ThreadCommandFailedError({ command, threadId, detail: describe(error), cause: error });

const readError = (operation: string) => (cause: unknown) =>
  new ThreadReadError({ operation, detail: describe(cause), cause });

// ── The gateway ────────────────────────────────────────────────────────

const makeThreadGatewayV2 = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const projectRows = yield* ProjectStore.ProjectStoreV2;
  const projectService = yield* ProjectService.ProjectService;
  const eventSink = yield* EventSink.EventSinkV2;
  const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
  const crypto = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  // What upstream's message intake needs to claim a turn's pending uploads
  // into thread scope (and extract a PDF's text sidecar), captured so the
  // gateway's own shape stays free of requirements.
  const intakeServices = yield* Effect.context<
    | ThreadManagement.ThreadManagementService
    | ServerConfig.ServerConfig
    | DocumentText.DocumentText
    | FileSystem.FileSystem
  >();
  const nowMs = Effect.map(DateTime.now, DateTime.toEpochMillis);
  const freshMessageId = crypto.uuidV4().pipe(
    Effect.map((uuid) => MessageId.make(`msg-${uuid}`)),
    Effect.orDie,
  );

  const run = (command: ServerCommand & { readonly threadId: ThreadId }) =>
    threads
      .dispatch(command)
      .pipe(Effect.mapError(commandError(command.type, command.threadId)), Effect.asVoid);

  const refused = (command: string, threadId: ThreadId, detail: string) =>
    new ThreadCommandRefusedError({ command, threadId, detail });

  const shellOf = (threadId: ThreadId) =>
    projections.getThreadShell(threadId).pipe(Effect.mapError(readError("threadShell")));

  /** The command that first wrote this record (a run or message, by id) into the thread's log. */
  const firstCommandIdOf = (threadId: ThreadId, eventType: string, recordId: string) =>
    sql<{ readonly commandId: string | null }>`
      SELECT command_id AS "commandId"
      FROM orchestration_events
      WHERE aggregate_kind = 'thread'
        AND stream_id = ${threadId}
        AND event_type = ${eventType}
        AND json_extract(payload_json, '$.id') = ${recordId}
      ORDER BY sequence
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => {
        const commandId = rows[0]?.commandId;
        return commandId == null ? null : CommandId.make(commandId);
      }),
    );

  // T3o: a finished turn's usage, read off the projection the event just updated. A thread
  // that is gone by then (a catch-up over a deleted one) reports nothing.
  const usageSignalFor = (
    stored: OrchestrationV2StoredEvent,
  ): Effect.Effect<UsageSignal | null> => {
    const finished = finishedProviderTurnOf(stored);
    if (finished === null) return Effect.succeed(null);
    return projections.getThreadRecords(finished.threadId, ["providerThreads", "attempts"]).pipe(
      Effect.flatMap((records) => {
        const signal = usageSignalOf(records, finished.turn);
        return signal === null
          ? Effect.succeed(null)
          : withDelegationAncestry(signal, (id) =>
              projections.getThreadRecords(id, []).pipe(
                Effect.map((parent) => parent.thread),
                Effect.option,
                Effect.map(Option.getOrNull),
              ),
            );
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("board thread gateway: a finished turn's usage could not be read", {
          threadId: finished.threadId,
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
  };
  const toTodoLogEntry = (stored: OrchestrationV2StoredEvent): Effect.Effect<TodoLogEntry> =>
    Effect.map(usageSignalFor(stored), (usage) => ({
      cursor: stored.sequence,
      signal: usage ?? todoSignal(stored),
    }));
  /**
   * Whether upstream will continue the thread's latest run, cut by a server restart. The board
   * then yields: the thread reads alive with a turn pending, as upstream's own thread_wait reads it,
   * so the board's recovery never drives the same step too. Read only for a thread between runs.
   */
  const restartContinuationPending = (shell: OrchestrationV2ThreadShell) => {
    const runId = shell.latestRunId;
    if (shell.activeRunId !== null || runId === null) return Effect.succeed(false);
    // Upstream's effect id and pending test (Orchestrator's awaitsRestartContinuation): one keyed
    // read, since a continuation is only ever written for a run the restart cut.
    return effectOutbox.get(`effect:restart-continuation:${runId}`).pipe(
      Effect.map(
        Option.exists((effect) => effect.status === "pending" || effect.status === "running"),
      ),
      // Fail closed like the other guards: a pending turn only defers recovery to the next tick.
      Effect.catch((error) =>
        Effect.logWarning("restart continuation read failed; treating the turn as pending", {
          runId,
          error,
        }).pipe(Effect.as(true)),
      ),
    );
  };

  /** A thread the command needs to exist, live. */
  const liveShell = (command: string, threadId: ThreadId) =>
    Effect.filterOrFail(
      shellOf(threadId),
      (shell): shell is NonNullable<typeof shell> => shell !== null && shell.deletedAt === null,
      () => refused(command, threadId, `thread ${threadId} does not exist`),
    ).pipe(
      Effect.catchTags({
        ThreadReadError: (error) =>
          Effect.fail(
            new ThreadCommandFailedError({
              command,
              threadId,
              detail: error.detail,
              cause: error,
            }),
          ),
      }),
    );

  /**
   * `threadRecords`' facts in one statement on the reader, not a shell read per thread: the
   * release sweep asks after every thread the board ever released. Ids go as one JSON array, past
   * SQLite's bound-parameter cap. A deleted thread reads as deleted only, as the shell read did.
   */
  const threadRecordRows = (threadIds: ReadonlyArray<ThreadId>, openOrDeleted: boolean) =>
    threadIds.length === 0
      ? Effect.succeed([])
      : sql<{
          readonly threadId: string;
          readonly deleted: number;
          readonly archived: number;
          readonly settlementDecided: number;
          readonly title: string | null;
        }>`
          SELECT
            t.thread_id AS "threadId",
            t.deleted_at IS NOT NULL AS "deleted",
            (t.deleted_at IS NULL
              AND json_extract(t.payload_json, '$.archivedAt') IS NOT NULL) AS "archived",
            (t.deleted_at IS NULL
              AND json_extract(t.payload_json, '$.settledOverride') IS NOT NULL)
              AS "settlementDecided",
            t.title AS "title"
          FROM orchestration_v2_projection_threads t
          WHERE t.thread_id IN (SELECT value FROM json_each(${JSON.stringify(threadIds)}))${
            openOrDeleted
              ? sql`
            AND (t.deleted_at IS NOT NULL
              OR (json_extract(t.payload_json, '$.archivedAt') IS NULL
                AND json_extract(t.payload_json, '$.settledOverride') IS NULL))`
              : sql``
          }
        `.pipe(NodeSqliteClient.readOnly);

  /** A deleted thread drops out of the shell read; its row still says it existed. */
  const deletedRecord = (threadId: ThreadId) =>
    projections.getThread(threadId).pipe(
      Effect.map((thread) => (thread.deletedAt === null ? null : thread)),
      Effect.orElseSucceed(() => null),
    );

  /**
   * Whether the thread's running provider turn takes a steer in place. The engine resolves a
   * steer to an interrupt-restart for a provider that can only restart its turn (Cursor, ACP).
   */
  const steersActively = (threadId: ThreadId) =>
    projections.getRunningTurnContext(threadId).pipe(
      Effect.flatMap(({ providerThread, providerTurn }) => {
        const sessionId = providerThread?.providerSessionId;
        if (providerTurn === undefined || sessionId == null) return Effect.succeed(false);
        return projections
          .getThreadProviderContext(threadId)
          .pipe(
            Effect.map(
              (context) =>
                context.providerSessions.find((session) => session.id === sessionId)?.capabilities
                  .turns.supportsActiveSteering === true,
            ),
          );
      }),
      Effect.orElseSucceed(() => false),
    );

  const startTurn = Effect.fn("ThreadGatewayV2.startTurn")(function* (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly delivery?: "queue" | "steer" | undefined;
  }) {
    // Through the intake, as a client's send goes: it claims the turn's
    // pending uploads and releases them if the dispatch is not accepted.
    const dispatch = (
      commandId: CommandId,
      steer: boolean,
      attachments: ReadonlyArray<ChatAttachment>,
    ) =>
      Effect.flatMap(freshMessageId, (messageId) =>
        ThreadMessageIntake.dispatchCommand(
          {
            type: "message.dispatch",
            commandId,
            threadId: input.threadId,
            messageId,
            text: input.text,
            attachments,
            dispatchMode: { type: "start_immediately" },
            // Only where the provider steers in place; `auto` may resolve to an interrupt-restart.
            ...(steer ? { deliveryIntent: "steer" as const } : {}),
            ...BOARD_AUTHOR,
          },
          // The board acts for the server itself, which holds every scope.
          { managesProviders: true },
        ),
      ).pipe(Effect.provideContext(intakeServices));
    // The claim is all-or-nothing and runs before the dispatch, so nothing
    // was committed: the turn goes again without its attachments, which
    // the brief's manifest still names by path.
    const send = (commandId: CommandId, steer: boolean) =>
      dispatch(commandId, steer, input.attachments).pipe(
        Effect.catchTags({
          AttachmentClaimError: (error) =>
            input.attachments.length === 0
              ? Effect.fail(error)
              : Effect.logWarning("board gateway: attachments failed to claim, sent without them", {
                  threadId: input.threadId,
                  detail: error.message,
                }).pipe(Effect.andThen(dispatch(commandId, steer, []))),
        }),
        Effect.mapError(commandError("message.dispatch", input.threadId)),
      );
    if (input.delivery !== "steer" || !(yield* steersActively(input.threadId))) {
      return yield* send(input.commandId, false);
    }
    // The run can end between the read and the dispatch, and the engine refuses it: queue it.
    yield* send(input.commandId, true).pipe(
      Effect.catchTags({
        ThreadCommandRefusedError: () => send(CommandId.make(`${input.commandId}:queued`), false),
      }),
    );
  });

  const gateway: LocalThreadGatewayShape = {
    // Not upstream's `ThreadLaunchService.launch`: it runs the project's setup script on every
    // launch, including review phases and planning in the main checkout. The board provisions its
    // own worktrees and runs setup once; a spawn is create, then start the first turn.
    spawn: Effect.fn("ThreadGatewayV2.spawn")(function* (input) {
      // v2 does not hold a thread to an existing project; the board does.
      const project = yield* projectRows.get(input.projectId).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadCommandFailedError({
              command: "thread.create",
              threadId: input.threadId,
              detail: describe(cause),
              cause,
            }),
        ),
      );
      if (Option.isNone(project)) {
        return yield* refused(
          "thread.create",
          input.threadId,
          `project ${input.projectId} does not exist`,
        );
      }
      // Refused before anything is created, by this server's own settings,
      // so a provider turned off for the project never flashes a thread.
      yield* threads
        .assertProviderInstanceEnabled({
          commandId: input.commandId,
          projectId: input.projectId,
          instanceId: input.modelSelection.instanceId,
        })
        .pipe(Effect.mapError(commandError("thread.create", input.threadId)));
      const inWorktree = input.branch !== null;
      yield* run({
        type: "thread.create",
        commandId: input.commandId,
        threadId: input.threadId,
        projectId: input.projectId,
        title: input.title,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        branch: inWorktree ? input.branch : null,
        worktreePath: inWorktree ? input.worktreePath : null,
        ...BOARD_AUTHOR,
      });
      yield* startTurn({
        commandId: CommandId.make(`${input.commandId}:turn`),
        threadId: input.threadId,
        text: input.text,
        attachments: input.attachments,
      }).pipe(
        // A thread whose first turn never started is deleted again rather
        // than left empty in the sidebar.
        Effect.tapError(() =>
          run({
            type: "thread.delete",
            commandId: CommandId.make(`${input.commandId}:cleanup`),
            threadId: input.threadId,
          }).pipe(Effect.ignore),
        ),
      );
    }),
    send: Effect.fn("ThreadGatewayV2.send")(function* (input) {
      const shell = yield* liveShell("message.dispatch", input.threadId);
      // Modes are thread settings in v2, not per-turn fields; a stage that
      // runs this turn differently sets them first.
      if (shell.runtimeMode !== input.runtimeMode) {
        yield* run({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make(`${input.commandId}:runtime-mode`),
          threadId: input.threadId,
          runtimeMode: input.runtimeMode,
        });
      }
      if (shell.interactionMode !== input.interactionMode) {
        yield* run({
          type: "thread.interaction-mode.set",
          commandId: CommandId.make(`${input.commandId}:interaction-mode`),
          threadId: input.threadId,
          interactionMode: input.interactionMode,
        });
      }
      yield* startTurn(input);
    }),
    interrupt: Effect.fn("ThreadGatewayV2.interrupt")(function* (input) {
      const shell = yield* liveShell("run.interrupt", input.threadId);
      if (shell.activeRunId === null) {
        return yield* refused("run.interrupt", input.threadId, "no run is active");
      }
      yield* run({
        type: "run.interrupt",
        commandId: input.commandId,
        threadId: input.threadId,
        runId: shell.activeRunId,
      });
    }),
    stopSession: (input) =>
      run({ type: "thread.stop", commandId: input.commandId, threadId: input.threadId }),
    linkPullRequest: (input) =>
      run({
        type: "thread.pull-request.link",
        commandId: input.commandId,
        threadId: input.threadId,
        host: input.host,
        repository: input.repository,
        number: input.number,
        url: input.url,
        source: "agent",
      }),
    unlinkPullRequest: (input) =>
      run({
        type: "thread.pull-request.unlink",
        commandId: input.commandId,
        threadId: input.threadId,
        host: input.host,
        repository: input.repository,
        number: input.number,
      }),
    // The automatic settle re-reads candidacy itself and stamps the read time
    // as `snapshotAt`: the engine refuses the command when the thread changed
    // after it, so a thread that moved between the check and the dispatch is
    // never settled — the same guard upstream's own sweep relies on.
    settle: (input) =>
      input.auto
        ? Effect.gen(function* () {
            const snapshotAt = yield* DateTime.now;
            const shell = yield* liveShell("thread.auto-settle", input.threadId);
            if (!isAutoSettlementCandidate(shell, DateTime.toEpochMillis(snapshotAt))) {
              return yield* refused(
                "thread.auto-settle",
                input.threadId,
                `thread ${input.threadId} is not a candidate for automatic settlement`,
              );
            }
            yield* run({
              type: "thread.auto-settle",
              commandId: input.commandId,
              threadId: input.threadId,
              snapshotAt,
            });
          })
        : Effect.gen(function* () {
            const shell = yield* liveShell("thread.settle", input.threadId);
            // A thread still running its turn cannot be settled under it.
            if (shell.activeRunId !== null || shell.status === "queued") {
              return yield* refused("thread.settle", input.threadId, "the thread is still running");
            }
            yield* run({
              type: "thread.settle",
              commandId: input.commandId,
              threadId: input.threadId,
            });
          }),
    delete: (input) =>
      run({ type: "thread.delete", commandId: input.commandId, threadId: input.threadId }),
    armLimitRecovery: Effect.fn("ThreadGatewayV2.armLimitRecovery")(function* (input) {
      const shell = yield* liveShell("thread.metadata.update", input.threadId);
      const state = boardThreadStateFromShell(shell, yield* nowMs);
      const limit = state.usageLimit;
      if (limit === null || limit.resetAt === null || shell.latestRunId === null) return false;
      if (limit.resumeArmed) return true;
      // An arm v2 would never act on leaves the resume to the board.
      if (!v2RecoversLimit(shell)) return false;
      yield* run({
        type: "thread.metadata.update",
        commandId: input.commandId,
        threadId: input.threadId,
        limitRecovery: { runId: shell.latestRunId, resetAt: limit.resetAt, autoResume: true },
      });
      return true;
    }),

    answerPendingInput: Effect.fn("ThreadGatewayV2.answerPendingInput")(function* (input) {
      const shell = yield* liveShell("runtime-request.respond", input.threadId);
      const pending = shell.pendingRuntimeRequest;
      if (pending === null || pending.kind !== "user_input") return false;
      const context = yield* projections.getRuntimeResponseContext(input.threadId, pending.id).pipe(
        Effect.mapError(
          (cause) =>
            new ThreadCommandFailedError({
              command: "runtime-request.respond",
              threadId: input.threadId,
              detail: describe(cause),
              cause,
            }),
        ),
      );
      const request = context.request;
      if (request === undefined || request.status !== "pending") return false;
      if (request.responseCapability.type === "not_resumable") return false;
      const item = context.item;
      if (item === undefined || item.type !== "user_input_request") return false;
      if (item.questions.length === 0) return false;
      yield* run({
        type: "runtime-request.respond",
        commandId: input.commandId,
        threadId: input.threadId,
        requestId: pending.id,
        answers: Object.fromEntries(item.questions.map((question) => [question.id, input.text])),
      });
      return true;
    }),

    threadState: Effect.fn("ThreadGatewayV2.threadState")(
      function* (threadId) {
        const shell = yield* shellOf(threadId);
        if (shell !== null && shell.deletedAt === null) {
          const state = boardThreadStateFromShell(shell, yield* nowMs);
          return (yield* restartContinuationPending(shell)) ? { ...state, alive: true } : state;
        }
        const deleted = shell ?? (yield* deletedRecord(threadId));
        return deleted === null ? null : deletedThreadState(threadId, deleted.projectId);
      },
      Effect.mapError(readError("threadState")),
    ),
    threadRecords: Effect.fn("ThreadGatewayV2.threadRecords")(
      function* (threadIds) {
        const rows = yield* threadRecordRows(threadIds, false);
        return new Map(
          rows.map((row): [ThreadId, BoardThreadRecord] => {
            const threadId = ThreadId.make(row.threadId);
            return [
              threadId,
              {
                threadId,
                deleted: row.deleted === 1,
                archived: row.archived === 1,
                settlementDecided: row.settlementDecided === 1,
                ...(row.deleted !== 1 && row.title ? { title: row.title } : {}),
              },
            ];
          }),
        ) as ReadonlyMap<ThreadId, BoardThreadRecord>;
      },
      Effect.mapError(readError("threadRecords")),
    ),
    openThreadIds: Effect.fn("ThreadGatewayV2.openThreadIds")(
      function* (threadIds) {
        const rows = yield* threadRecordRows(threadIds, true);
        const open = new Set<ThreadId>();
        const deleted = new Set<ThreadId>();
        for (const row of rows)
          (row.deleted === 1 ? deleted : open).add(ThreadId.make(row.threadId));
        return { open, unanswered: new Set<ThreadId>(), deleted };
      },
      Effect.mapError(readError("openThreadIds")),
    ),
    threadsInWorktree: Effect.fn("ThreadGatewayV2.threadsInWorktree")(
      function* (worktreePath) {
        const resolved = path.resolve(worktreePath);
        const rows = yield* projections.getThreadWorktreePaths();
        const matching = rows.filter((row) => path.resolve(row.worktreePath) === resolved);
        return yield* Effect.forEach(matching, (row) =>
          Effect.gen(function* () {
            const shell = yield* projections.getThreadShell(row.threadId);
            const deleted = shell === null || shell.deletedAt !== null;
            // A detached session leaves the projection; one still attached and
            // not stopped is what a retire has to stop. The bound provider
            // thread outlives its session, so it says nothing either way.
            const sessions = deleted
              ? []
              : (yield* projections.getThreadRecords(row.threadId, ["providerSessions"]))
                  .providerSessions;
            return {
              threadId: row.threadId,
              deleted,
              sessionLive:
                !deleted &&
                (shell.activityRunStatus != null ||
                  sessions.some(
                    (session) => session.status !== "stopped" && session.status !== "error",
                  )),
            };
          }),
        );
      },
      Effect.mapError(readError("threadsInWorktree")),
    ),
    // A superset of `threadRunsWork`'s sources, each led by an index over in-flight rows
    // (upstream's `listActiveShellIndex` liveness predicate, inverted). Callers read each id's state.
    listBusyThreadIds: Effect.fn("ThreadGatewayV2.listBusyThreadIds")(
      function* () {
        const rows = yield* sql<{ readonly threadId: string }>`
          SELECT t.thread_id AS "threadId"
          FROM (
            SELECT thread_id FROM orchestration_v2_projection_runs
            WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
            UNION
            SELECT thread_id FROM orchestration_v2_projection_turn_items
            WHERE type IN ('command_execution', 'dynamic_tool', 'subagent')
              AND status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
            UNION
            SELECT thread_id FROM orchestration_v2_projection_provider_threads
            WHERE json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
          ) busy
          JOIN orchestration_v2_projection_threads t ON t.thread_id = busy.thread_id
          WHERE t.deleted_at IS NULL
            AND json_extract(t.payload_json, '$.archivedAt') IS NULL
        `;
        return rows.map((row) => ThreadId.make(row.threadId));
      },
      Effect.mapError(readError("listBusyThreadIds")),
    ),
    latestAssistantMessage: Effect.fn("ThreadGatewayV2.latestAssistantMessage")(
      function* (threadId) {
        // Read from the latest run only: a thread's whole assistant history is
        // unbounded, and anything older than the latest run predates the work
        // the caller is asking about.
        const shell = yield* shellOf(threadId);
        if (shell === null || shell.latestRunId === null) return null;
        const records = yield* projections.getThreadRecords(threadId, ["messages"], {
          messageRoles: ["assistant"],
          messageRunIds: [shell.latestRunId],
        });
        const newest = records.messages.at(-1);
        return newest === undefined
          ? null
          : { text: newest.text, createdAt: DateTime.formatIso(newest.createdAt) };
      },
      Effect.mapError(readError("latestAssistantMessage")),
    ),
    // T3o (T3O-155): read at call time from the in-flight run's own records. Tracking turn
    // signals instead misses steers, held worker signals and server restarts.
    personInCurrentRun: Effect.fn("ThreadGatewayV2.personInCurrentRun")(
      function* (threadId) {
        const shell = yield* shellOf(threadId);
        const runId = shell?.activeRunId ?? null;
        if (runId === null) return "no" as const;
        const { runs, messages } = yield* projections.getThreadRecords(
          threadId,
          ["runs", "messages"],
          { runIds: [runId], messageRoles: ["user"], messageRunIds: [runId] },
        );
        const run = runs.find((candidate) => candidate.id === runId);
        if (run === undefined) return "no" as const;
        const opening =
          messages.find((message) => message.id === run.userMessageId) ??
          (yield* projections.getThreadRecords(threadId, ["messages"], {
            messageIds: [run.userMessageId],
          })).messages[0];
        // A scheduled task's opening reads as a person's message, but nobody is there.
        if (opening !== undefined && opening.scheduledTaskId === undefined) {
          const commandId = yield* firstCommandIdOf(threadId, "run.created", runId);
          if (runOrigin(commandId, run, opening) === "human") return "yes" as const;
        }
        for (const message of opening === undefined ? messages : [opening, ...messages]) {
          if (message.createdBy !== "user") continue;
          if (message.id !== run.userMessageId && message.creationSource !== "server") {
            return "yes" as const;
          }
          // A person's answer to the agent's question, or approval feedback, is stored as the
          // server's: its command tells it apart from the board's own answers.
          if (PERSON_ANSWER_PREFIXES.some((prefix) => message.id.startsWith(prefix))) {
            const commandId = yield* firstCommandIdOf(threadId, "message.updated", message.id);
            if (isPersonCommandId(commandId)) return "yes" as const;
          }
        }
        return "no" as const;
      },
      Effect.mapError(readError("personInCurrentRun")),
    ),
    // The timeout sweep's life sign: the thread's own update time moves with
    // every message, turn item and run change the engine records.
    // One row, not a shell read: the 30 s timeout sweep asks this of every overdue step.
    lastSignalAt: (threadId) =>
      sql<{ readonly updatedAt: string | null }>`
        SELECT json_extract(payload_json, '$.updatedAt') AS "updatedAt"
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND deleted_at IS NULL
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.map((rows) => {
          const updatedAt = rows[0]?.updatedAt;
          if (updatedAt == null) return null;
          return Option.match(DateTime.make(updatedAt), {
            onNone: () => null,
            onSome: DateTime.formatIso,
          });
        }),
        Effect.mapError(readError("lastSignalAt")),
      ),
    // A turn requested but not yet running: the latest run is still being
    // prepared, queued behind another, or waiting for its provider to start.
    // A restart continuation upstream has yet to start reads the same way, from the cut run's end.
    pendingTurnStartAt: (threadId) =>
      shellOf(threadId).pipe(
        Effect.flatMap((shell) => {
          if (shell === null) return Effect.succeed(null);
          if (
            shell.status === "preparing" ||
            shell.status === "queued" ||
            shell.status === "starting"
          ) {
            return Effect.succeed(isoOrNull(shell.latestRunRequestedAt));
          }
          return restartContinuationPending(shell).pipe(
            Effect.map((pending) =>
              pending ? isoOrNull(shell.latestRunCompletedAt ?? shell.latestRunRequestedAt) : null,
            ),
          );
        }),
      ),

    // Walks down the thread's own app-owned subagent records rather than
    // scanning lineage JSON, which no index covers; a thread with no live
    // delegations costs one indexed read. Native subagents ask on their parent.
    subagentAwaitingApproval: Effect.fn("ThreadGatewayV2.subagentAwaitingApproval")(
      function* (threadId) {
        const root = yield* shellOf(threadId);
        if (root === null || root.deletedAt !== null) return false;
        const seen = new Set<ThreadId>([threadId]);
        let parents: ReadonlyArray<ThreadId> = [threadId];
        while (parents.length > 0) {
          const children: ThreadId[] = [];
          for (const parentId of parents) {
            const { subagents } = yield* projections.getThreadRecords(parentId, ["subagents"], {
              omitSettledSubagents: true,
            });
            for (const task of subagents) {
              const childId = task.childThreadId;
              if (task.origin !== "app_owned" || childId === null || seen.has(childId)) continue;
              seen.add(childId);
              children.push(childId);
            }
          }
          for (const childId of children) {
            const child = yield* projections.getThreadShell(childId);
            if (child !== null && child.deletedAt === null && subagentAwaitsUser(child)) {
              return true;
            }
          }
          parents = children;
        }
        return false;
      },
      Effect.mapError(readError("subagentAwaitingApproval")),
    ),

    projects: () =>
      projectRows.list({ includeDeleted: true }).pipe(
        Effect.map((rows) =>
          rows.map((row) => ({
            id: row.projectId,
            title: row.title,
            workspaceRoot: row.workspaceRoot,
            deleted: row.deletedAt !== null,
            scripts: row.scripts,
          })),
        ),
        Effect.mapError(readError("projects")),
      ),
    project: (projectId) =>
      projectService.getById(projectId).pipe(
        Effect.map(
          Option.match({
            onNone: () => null,
            onSome: (project) => ({
              id: project.id,
              title: project.title,
              workspaceRoot: project.workspaceRoot,
              deleted: project.deletedAt !== null,
              scripts: project.scripts,
              repositoryIdentity: project.repositoryIdentity ?? null,
            }),
          }),
        ),
        Effect.mapError(readError("project")),
      ),

    observe: Stream.suspend(() => {
      const read = makeSignalReader();
      return followStoredEvents(eventSink).pipe(
        Stream.flatMap((stored) => Stream.fromIterable(read(stored))),
      );
    }),
    signalLog: (afterSequence, options) =>
      options?.withUsage === true
        ? readSignalLog(eventSink, afterSequence, FOLLOW_RETRY, usageSignalFor)
        : readSignalLog(eventSink, afterSequence),
    usageHistory: Effect.fn("ThreadGatewayV2.usageHistory")(function* (threadIds) {
      const signals: Array<UsageSignal> = [];
      const seen = new Set<string>();
      // A `delegate_task` child is credited along the path it was found under, nearest
      // first, whatever its own record names.
      const queue: Array<{ readonly threadId: ThreadId; readonly chain: ReadonlyArray<ThreadId> }> =
        threadIds.map((threadId) => ({ threadId, chain: [] }));
      while (queue.length > 0) {
        const { threadId, chain } = queue.shift()!;
        if (seen.has(String(threadId))) continue;
        seen.add(String(threadId));
        const records = yield* projections
          .getThreadRecords(threadId, ["providerThreads", "attempts", "providerTurns"])
          .pipe(Effect.option);
        if (Option.isNone(records)) continue;
        for (const turn of records.value.providerTurns) {
          if (!FINISHED_TURN_STATUSES.has(turn.status)) continue;
          const signal = usageSignalOf(records.value, turn);
          if (signal === null) continue;
          signals.push(chain.length === 0 ? signal : { ...signal, delegationChain: chain });
        }
        const children = yield* projections
          .listAppOwnedChildThreadIds(threadId)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<ThreadId> => []));
        for (const child of children) queue.push({ threadId: child, chain: [threadId, ...chain] });
      }
      return signals;
    }),

    todoLogHead: eventSink.latestSequence().pipe(Effect.orElseSucceed(() => 0)),
    readTodoLog: (after, upTo) =>
      after >= upTo
        ? Stream.empty
        : eventSink.stream({ afterSequence: after }).pipe(
            Stream.takeUntil((stored) => stored.sequence >= upTo),
            Stream.filter((stored) => stored.sequence <= upTo),
            Stream.mapError(readError("readTodoLog")),
            Stream.mapEffect(toTodoLogEntry),
          ),
    // Pinned at the head it reads now, so the caller's catch-up ends exactly
    // where this begins; a failed read resubscribes from the last entry.
    subscribeTodoLog: Effect.map(
      eventSink.latestSequence().pipe(Effect.orElseSucceed(() => 0)),
      (head) =>
        followStoredEvents(eventSink, FOLLOW_RETRY, head).pipe(Stream.mapEffect(toTodoLogEntry)),
    ),
  };
  return gateway;
});

/** The gateway onto this server's own threads: what the router and
    the worker side build on. */
export const LocalThreadGatewayV2Live = Layer.effect(LocalThreadGateway, makeThreadGatewayV2).pipe(
  // The same layer value the orchestrator's stores use, so one outbox instance serves both.
  Layer.provide(EffectOutbox.layer),
);

/** One gateway as both the board's `ThreadGateway` and this server's own,
    for a board with no workers — the test stacks. */
export const ThreadGatewayV2Live = Layer.effect(
  ThreadGateway,
  Effect.map(LocalThreadGateway, (local): ThreadGatewayShape => local),
).pipe(Layer.provideMerge(LocalThreadGatewayV2Live));

/** T3o: a t3o.json schedule's run, launched as upstream launches a worktree run (T3O-117). */
export const BoardScheduleLauncherLive = Layer.effect(
  BoardScheduleLauncher,
  Effect.gen(function* () {
    const launcher = yield* ThreadLaunchService;
    return {
      launch: Effect.fn("BoardScheduleLauncher.launch")((input) =>
        launcher
          .launch({
            commandId: input.commandId,
            threadId: input.threadId,
            projectId: input.projectId,
            title: input.title,
            modelSelection: input.modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: {
              type: "worktree",
              baseRef: input.baseRef,
              branch: input.branch,
              startFromOrigin: true,
            },
            initialMessage: {
              ...(input.taskId === undefined ? {} : { scheduledTaskId: input.taskId }),
              text: input.prompt,
              attachments: [],
            },
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.map((launched) => launched.threadId)),
      ),
    };
  }),
);
