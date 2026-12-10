/**
 * An in-memory `ThreadGateway`. A spawned thread has a record but no state until the test
 * sets one. Enforced like the board relies on: no turn to a missing thread, no settle while
 * mid-turn (nor an automatic one once settled). Every call is recorded in order.
 */
import { ProjectId, ProviderInstanceId, ThreadId, type ModelSelection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  deletedThreadState,
  isOpenThreadRecord,
  ThreadCommandRefusedError,
  ThreadGateway,
  type BoardAssistantMessage,
  type BoardRunPresence,
  type BoardProjectDetail,
  type BoardSessionStatus,
  type BoardThreadRecord,
  type BoardThreadState,
  type BoardThreadUsageLimit,
  LocalThreadGateway,
  type LocalThreadGatewayShape,
  type ThreadGatewayShape,
  type ThreadSendInput,
  type ThreadSignalBatch,
  type ThreadSettleInput,
  type ThreadSignal,
  type ThreadSpawnInput,
  type ThreadAnswerInput,
  type ThreadPullRequestLinkInput,
  type ThreadPullRequestUnlinkInput,
  type ThreadTargetInput,
  type TodoLogEntry,
  type TodoSignal,
} from "./ThreadGateway.ts";

/** One call the board made, in gateway vocabulary. */
export type ThreadGatewayCall =
  | ({ readonly type: "thread.spawn" } & ThreadSpawnInput)
  | ({ readonly type: "thread.send" } & ThreadSendInput)
  | ({ readonly type: "thread.interrupt" } & ThreadTargetInput)
  | ({ readonly type: "thread.stop-session" } & ThreadTargetInput)
  | ({ readonly type: "thread.settle" } & ThreadSettleInput)
  | ({ readonly type: "thread.delete" } & ThreadTargetInput)
  | ({ readonly type: "thread.arm-limit-recovery" } & ThreadTargetInput)
  | ({ readonly type: "thread.answer-pending-input" } & ThreadAnswerInput)
  | ({ readonly type: "thread.pull-request.link" } & ThreadPullRequestLinkInput)
  | ({ readonly type: "thread.pull-request.unlink" } & ThreadPullRequestUnlinkInput);

/** The fields a fixture sets on a thread; everything derived is computed. */
export interface FakeThreadInput {
  readonly projectId?: ProjectId;
  readonly sessionStatus?: BoardSessionStatus;
  readonly activeTurnRef?: string | null;
  readonly awaitingUserInput?: boolean;
  /** A permission prompt is outstanding. Answerable only mid-turn. */
  readonly pendingApproval?: boolean;
  readonly backgroundWork?: "working" | "monitoring" | null;
  readonly archived?: boolean;
  readonly settlementDecided?: boolean;
  readonly worktreePath?: string | null;
  readonly modelSelection?: ModelSelection | null;
  /** The latest run failed on a provider usage limit. */
  readonly usageLimit?: BoardThreadUsageLimit | null;
}

const DEFAULT_PROJECT_ID = ProjectId.make("project-1");

const DEFAULT_MODEL_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-codex",
};

/**
 * A thread state with the derived fields computed the way the gateway
 * computes them, so a fixture states facts and never a contradiction.
 */
export const fakeThreadState = (
  threadId: string,
  input: FakeThreadInput = {},
): BoardThreadState => {
  const sessionStatus = input.sessionStatus ?? "idle";
  const activeTurnRef = input.activeTurnRef ?? null;
  const awaitingUserInput = input.awaitingUserInput ?? false;
  const archived = input.archived ?? false;
  const settlementDecided = input.settlementDecided ?? false;
  const midTurn = sessionStatus === "starting" || sessionStatus === "running";
  // The real derivation reads no background work while a turn is live.
  const backgroundWork = midTurn ? null : (input.backgroundWork ?? null);
  const awaitingPermission = (input.pendingApproval ?? false) && midTurn;
  const failed = sessionStatus === "error";
  return {
    threadId: ThreadId.make(threadId),
    projectId: input.projectId ?? DEFAULT_PROJECT_ID,
    deleted: false,
    archived,
    settlementDecided,
    sessionStatus,
    activeTurnRef,
    awaitingUserInput,
    awaitingPermission,
    backgroundWork,
    alive: !failed && (awaitingUserInput || activeTurnRef !== null),
    waitingOnBackground:
      !awaitingUserInput && !awaitingPermission && !midTurn && !failed && backgroundWork !== null,
    autoSettleCandidate:
      !archived &&
      !settlementDecided &&
      !(input.pendingApproval ?? false) &&
      !awaitingUserInput &&
      !midTurn &&
      backgroundWork === null,
    worktreePath: input.worktreePath ?? null,
    modelSelection:
      input.modelSelection === undefined ? DEFAULT_MODEL_SELECTION : input.modelSelection,
    usageLimit: input.usageLimit ?? null,
  };
};

/** A thread mid-turn: what boot reconcile must read as ALIVE. */
export const aliveThread = (threadId: string, input: FakeThreadInput = {}) =>
  fakeThreadState(threadId, { sessionStatus: "running", activeTurnRef: "turn-live", ...input });

/** A thread as a server restart leaves it: the session is marked
    `error` while the killed turn's ref LINGERS — the stale ref is the point
    of the fixture, it is what used to read as alive. */
export const failedThread = (
  threadId: string,
  options?: { readonly staleActiveTurnRef?: boolean },
) =>
  fakeThreadState(threadId, {
    sessionStatus: "error",
    activeTurnRef: options?.staleActiveTurnRef === false ? null : "turn-killed",
  });

/** A thread between turns: the agent has stopped, nothing is pending. */
export const idleThread = (
  threadId: string,
  instanceId: ProviderInstanceId = ProviderInstanceId.make("codex"),
) =>
  fakeThreadState(threadId, {
    sessionStatus: "idle",
    modelSelection: { instanceId, model: "gpt-5-codex" },
  });

export interface FakeThreadGatewayOptions {
  readonly projects?: ReadonlyArray<BoardProjectDetail>;
  /** Threads that exist before the test starts, with their live view. */
  readonly threads?: ReadonlyMap<string, BoardThreadState>;
  /** Refuse every spawn — a thread the engine will not create. */
  readonly rejectSpawn?: boolean;
  /** Refuse a spawn on these provider instances, as a server whose project
      settings turn them off does (T3O-74). */
  readonly providerDisabled?: ReadonlyArray<string>;
  /** Runs before every call is recorded and applied. */
  readonly onCall?: (call: ThreadGatewayCall) => Effect.Effect<void>;
  readonly latestAssistantMessage?: (threadId: ThreadId) => BoardAssistantMessage | null;
  readonly lastSignalAt?: (threadId: ThreadId) => string | null;
  readonly pendingTurnStartAt?: (threadId: ThreadId) => string | null;
  readonly subagentAwaitingApproval?: (threadId: ThreadId) => boolean;
  readonly personInCurrentRun?: (threadId: ThreadId) => BoardRunPresence;
  /** Refuse a delete when this answers true. As the engine's receipt does, a refused command id
      stays refused on every later dispatch. */
  readonly refuseDelete?: (threadId: ThreadId) => boolean;
}

interface FakeRecord extends BoardThreadRecord {
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
}

export interface FakeThreadGateway {
  readonly gateway: LocalThreadGatewayShape;
  readonly layer: Layer.Layer<ThreadGateway>;
  /** The same gateway as a server's own threads. */
  readonly localLayer: Layer.Layer<LocalThreadGateway>;
  /** Every call, in order, refused ones included. */
  readonly calls: Effect.Effect<ReadonlyArray<ThreadGatewayCall>>;
  /** What `threadState` answers. Set one to change a thread's live view. */
  readonly states: Ref.Ref<ReadonlyMap<string, BoardThreadState>>;
  /** Threads that actually settled, as opposed to every settle asked for. */
  readonly settled: Effect.Effect<ReadonlySet<string>>;
  /** Each thread's linked pull requests as `host/repository#number`. A
      repeated command id is a no-op, as the engine's receipt makes it. */
  readonly pullRequestLinks: Effect.Effect<ReadonlyMap<string, ReadonlyArray<string>>>;
  /** Drop a link as a human unlinking it in the thread would. */
  readonly humanUnlinkPullRequest: (threadId: ThreadId, key: string) => Effect.Effect<void>;
  /** Deliver a live signal to every `observe` subscription. Replayed to late
      subscribers, so it is never lost to one that has not attached yet. */
  readonly emit: (signal: ThreadSignal) => Effect.Effect<void>;
  /** Append a todo signal to the durable todo log. */
  readonly appendTodo: (signal: TodoSignal | null) => Effect.Effect<number>;
}

const recordOf = (state: BoardThreadState): FakeRecord => ({
  threadId: state.threadId,
  projectId: state.projectId,
  worktreePath: state.worktreePath,
  deleted: state.deleted,
  archived: state.archived,
  settlementDecided: state.settlementDecided,
});

export const makeFakeThreadGateway = (options: FakeThreadGatewayOptions = {}) =>
  Effect.gen(function* () {
    const initial = options.threads ?? new Map<string, BoardThreadState>();
    const states = yield* Ref.make<ReadonlyMap<string, BoardThreadState>>(initial);
    const records = yield* Ref.make<ReadonlyMap<string, FakeRecord>>(
      new Map([...initial.entries()].map(([id, state]) => [id, recordOf(state)])),
    );
    const calls = yield* Ref.make<ReadonlyArray<ThreadGatewayCall>>([]);
    const settled = yield* Ref.make<ReadonlySet<string>>(new Set());
    const pullRequestLinks = yield* Ref.make<ReadonlyMap<string, ReadonlyArray<string>>>(new Map());
    // Every subscription sees every signal, as `observe`'s contract promises; the
    // unbounded replay stands in for "the subscriber attached before the emit".
    const signals = yield* PubSub.unbounded<ThreadSignal>({ replay: Number.MAX_SAFE_INTEGER });
    // The same signals by log position, one per emit, for `signalLog`.
    const batches = yield* PubSub.unbounded<ThreadSignalBatch>({
      replay: Number.MAX_SAFE_INTEGER,
    });
    const signalHead = yield* Ref.make(0);
    const todoLog = yield* Ref.make<ReadonlyArray<TodoLogEntry>>([]);
    const todoPubSub = yield* PubSub.unbounded<TodoLogEntry>();
    const projects = options.projects ?? [];

    const record = (call: ThreadGatewayCall) =>
      (options.onCall?.(call) ?? Effect.void).pipe(
        Effect.andThen(Ref.update(calls, (current) => [...current, call])),
      );

    const refuse = (command: string, threadId: ThreadId, detail: string) =>
      Effect.fail(new ThreadCommandRefusedError({ command, threadId, detail }));

    const handledCommandIds = new Set<string>();
    const refusedCommandIds = new Set<string>();
    const pullRequestKey = (input: ThreadPullRequestUnlinkInput) =>
      `${input.host}/${input.repository}#${input.number}`;
    const changePullRequestLinks = (
      input: ThreadPullRequestUnlinkInput,
      change: (keys: ReadonlyArray<string>, key: string) => ReadonlyArray<string>,
    ) =>
      Effect.gen(function* () {
        if (handledCommandIds.has(String(input.commandId))) return;
        handledCommandIds.add(String(input.commandId));
        yield* Ref.update(pullRequestLinks, (current) =>
          new Map(current).set(
            String(input.threadId),
            change(current.get(String(input.threadId)) ?? [], pullRequestKey(input)),
          ),
        );
      });

    /** Present and not deleted — a thread a command can still target. */
    const exists = (threadId: ThreadId) =>
      Effect.all([Ref.get(records), Ref.get(states)]).pipe(
        Effect.map(
          ([currentRecords, currentStates]) =>
            !(
              currentRecords.get(String(threadId))?.deleted ??
              currentStates.get(String(threadId))?.deleted ??
              true
            ),
        ),
      );

    const updateRecord = (threadId: ThreadId, change: (record: FakeRecord) => FakeRecord) =>
      Ref.update(records, (current) => {
        const existing = current.get(String(threadId));
        if (existing === undefined) return current;
        return new Map(current).set(String(threadId), change(existing));
      });

    const gateway: LocalThreadGatewayShape = {
      spawn: (input) =>
        Effect.gen(function* () {
          yield* record({ type: "thread.spawn", ...input });
          if (options.rejectSpawn === true) {
            return yield* refuse("spawn", input.threadId, "Refusing to create the thread.");
          }
          if (options.providerDisabled?.includes(input.modelSelection.instanceId) === true) {
            return yield* new ThreadCommandRefusedError({
              command: "thread.create",
              threadId: input.threadId,
              detail: "The provider is turned off for this project.",
              reason: "provider-disabled",
            });
          }
          yield* Ref.update(records, (current) =>
            new Map(current).set(String(input.threadId), {
              threadId: input.threadId,
              projectId: input.projectId,
              worktreePath: input.worktreePath,
              deleted: false,
              archived: false,
              settlementDecided: false,
              title: input.title,
            }),
          );
        }),
      send: (input) =>
        Effect.gen(function* () {
          yield* record({ type: "thread.send", ...input });
          if (!(yield* exists(input.threadId))) {
            return yield* refuse("send", input.threadId, "The thread does not exist.");
          }
        }),
      interrupt: (input) => record({ type: "thread.interrupt", ...input }),
      stopSession: (input) => record({ type: "thread.stop-session", ...input }),
      settle: (input) =>
        Effect.gen(function* () {
          yield* record({ type: "thread.settle", ...input });
          const state = (yield* Ref.get(states)).get(String(input.threadId));
          if (state?.sessionStatus === "starting" || state?.sessionStatus === "running") {
            return yield* refuse("settle", input.threadId, "The thread is busy.");
          }
          if (input.auto && (yield* Ref.get(settled)).has(String(input.threadId))) {
            return yield* refuse("settle", input.threadId, "Already settled.");
          }
          yield* Ref.update(settled, (current) => new Set(current).add(String(input.threadId)));
          yield* updateRecord(input.threadId, (current) => ({
            ...current,
            settlementDecided: true,
          }));
        }),
      linkPullRequest: (input) =>
        record({ type: "thread.pull-request.link", ...input }).pipe(
          Effect.andThen(
            changePullRequestLinks(input, (keys, key) =>
              keys.includes(key) ? keys : [...keys, key],
            ),
          ),
        ),
      unlinkPullRequest: (input) =>
        record({ type: "thread.pull-request.unlink", ...input }).pipe(
          Effect.andThen(
            changePullRequestLinks(input, (keys, key) => keys.filter((entry) => entry !== key)),
          ),
        ),
      // As the engine does: answered only while a question is pending.
      answerPendingInput: (input) =>
        Effect.gen(function* () {
          yield* record({ type: "thread.answer-pending-input", ...input });
          const state = (yield* Ref.get(states)).get(String(input.threadId));
          if (state === undefined || !state.awaitingUserInput) return false;
          yield* Ref.update(states, (current) =>
            new Map(current).set(String(input.threadId), { ...state, awaitingUserInput: false }),
          );
          return true;
        }),
      // As the engine does: armed only for a limit that names its reset time.
      armLimitRecovery: (input) =>
        Effect.gen(function* () {
          yield* record({ type: "thread.arm-limit-recovery", ...input });
          const state = (yield* Ref.get(states)).get(String(input.threadId));
          const limit = state?.usageLimit ?? null;
          if (state === undefined || limit === null || limit.resetAt === null) return false;
          yield* Ref.update(states, (current) =>
            new Map(current).set(String(input.threadId), {
              ...state,
              usageLimit: { ...limit, resumeArmed: true },
            }),
          );
          return true;
        }),
      delete: (input) =>
        Effect.gen(function* () {
          yield* record({ type: "thread.delete", ...input });
          const commandId = String(input.commandId);
          if (refusedCommandIds.has(commandId) || options.refuseDelete?.(input.threadId) === true) {
            refusedCommandIds.add(commandId);
            return yield* refuse("thread.delete", input.threadId, "Refused.");
          }
          // As the real engine does: the thread stays readable, as deleted.
          const id = String(input.threadId);
          const projectId =
            (yield* Ref.get(records)).get(id)?.projectId ??
            (yield* Ref.get(states)).get(id)?.projectId;
          if (projectId === undefined) return;
          // A deleted thread reads with no title, as `ThreadGatewayV2` answers it.
          yield* updateRecord(input.threadId, ({ title: _title, ...current }) => ({
            ...current,
            deleted: true,
          }));
          yield* Ref.update(states, (current) =>
            new Map(current).set(id, deletedThreadState(input.threadId, projectId)),
          );
        }),

      threadState: (threadId) =>
        Ref.get(states).pipe(Effect.map((current) => current.get(String(threadId)) ?? null)),
      threadRecords: (threadIds) =>
        Ref.get(records).pipe(
          Effect.map((current) => {
            const found = new Map<ThreadId, BoardThreadRecord>();
            for (const threadId of threadIds) {
              const entry = current.get(String(threadId));
              if (entry !== undefined) found.set(threadId, entry);
            }
            return found;
          }),
        ),
      openThreadIds: (threadIds) =>
        Ref.get(records).pipe(
          Effect.map((current) => ({
            open: new Set(
              threadIds.filter((threadId) => {
                const entry = current.get(String(threadId));
                return entry !== undefined && isOpenThreadRecord(entry);
              }),
            ),
            unanswered: new Set<ThreadId>(),
            deleted: new Set(
              threadIds.filter((threadId) => current.get(String(threadId))?.deleted === true),
            ),
          })),
        ),
      threadsInWorktree: (worktreePath) =>
        Effect.all([Ref.get(records), Ref.get(states)]).pipe(
          Effect.map(([currentRecords, currentStates]) =>
            [...currentRecords.values()]
              .filter((entry) => entry.worktreePath === worktreePath)
              .map((entry) => {
                const status = currentStates.get(String(entry.threadId))?.sessionStatus ?? "none";
                return {
                  threadId: entry.threadId,
                  deleted: entry.deleted,
                  sessionLive: status !== "none" && status !== "stopped",
                };
              }),
          ),
        ),
      listBusyThreadIds: () =>
        Effect.all([Ref.get(records), Ref.get(states)]).pipe(
          Effect.map(([currentRecords, currentStates]) =>
            [...currentRecords.values()]
              .filter((entry) => !entry.deleted)
              .filter((entry) => {
                const state = currentStates.get(String(entry.threadId));
                return (
                  state !== undefined &&
                  (state.activeTurnRef !== null || state.backgroundWork !== null)
                );
              })
              .map((entry) => entry.threadId),
          ),
        ),
      latestAssistantMessage: (threadId) =>
        Effect.succeed(options.latestAssistantMessage?.(threadId) ?? null),
      lastSignalAt: (threadId) => Effect.succeed(options.lastSignalAt?.(threadId) ?? null),
      pendingTurnStartAt: (threadId) =>
        Effect.succeed(options.pendingTurnStartAt?.(threadId) ?? null),
      subagentAwaitingApproval: (threadId) =>
        Effect.succeed(options.subagentAwaitingApproval?.(threadId) ?? false),
      personInCurrentRun: (threadId) =>
        Effect.succeed(options.personInCurrentRun?.(threadId) ?? "no"),

      projects: () => Effect.succeed(projects),
      project: (projectId) =>
        Effect.succeed(projects.find((project) => project.id === projectId) ?? null),

      observe: Stream.fromPubSub(signals),
      signalLog: (afterSequence) =>
        Stream.unwrap(
          Ref.get(signalHead).pipe(
            Effect.map((head) =>
              Stream.fromPubSub(batches).pipe(
                Stream.filter((batch) => batch.sequence > (afterSequence ?? head)),
              ),
            ),
          ),
        ),

      usageHistory: () => Effect.succeed([]),
      todoLogHead: Ref.get(todoLog).pipe(Effect.map((log) => log.length)),
      readTodoLog: (after, upTo) =>
        Stream.unwrap(
          Ref.get(todoLog).pipe(
            Effect.map((log) =>
              Stream.fromIterable(
                log.filter((entry) => entry.cursor > after && entry.cursor <= upTo),
              ),
            ),
          ),
        ),
      subscribeTodoLog: PubSub.subscribe(todoPubSub).pipe(Effect.map(Stream.fromSubscription)),
    };

    return {
      gateway,
      layer: Layer.succeed(ThreadGateway, gateway),
      localLayer: Layer.succeed(LocalThreadGateway, gateway),
      calls: Ref.get(calls),
      states,
      settled: Ref.get(settled),
      pullRequestLinks: Ref.get(pullRequestLinks),
      humanUnlinkPullRequest: (threadId, key) =>
        Ref.update(pullRequestLinks, (current) =>
          new Map(current).set(
            String(threadId),
            (current.get(String(threadId)) ?? []).filter((entry) => entry !== key),
          ),
        ),
      emit: (signal) =>
        Ref.updateAndGet(signalHead, (head) => head + 1).pipe(
          Effect.flatMap((sequence) => PubSub.publish(batches, { sequence, signals: [signal] })),
          Effect.andThen(PubSub.publish(signals, signal)),
          Effect.asVoid,
        ),
      appendTodo: (signal) =>
        Effect.gen(function* () {
          const log = yield* Ref.updateAndGet(todoLog, (current) => [
            ...current,
            { cursor: current.length + 1, signal },
          ]);
          const entry = log[log.length - 1]!;
          yield* PubSub.publish(todoPubSub, entry);
          return entry.cursor;
        }),
    } satisfies FakeThreadGateway;
  });

/** A gateway that knows nothing and refuses nothing — for suites whose
    subject never touches a thread. */
export const inertThreadGateway = (
  overrides: Partial<ThreadGatewayShape> = {},
): ThreadGatewayShape => ({
  spawn: () => Effect.void,
  send: () => Effect.void,
  interrupt: () => Effect.void,
  stopSession: () => Effect.void,
  settle: () => Effect.void,
  delete: () => Effect.void,
  armLimitRecovery: () => Effect.succeed(false),
  answerPendingInput: () => Effect.succeed(false),
  linkPullRequest: () => Effect.void,
  unlinkPullRequest: () => Effect.void,
  threadState: () => Effect.succeed(null),
  threadRecords: () => Effect.succeed(new Map()),
  openThreadIds: () =>
    Effect.succeed({ open: new Set(), unanswered: new Set(), deleted: new Set() }),
  threadsInWorktree: () => Effect.succeed([]),
  latestAssistantMessage: () => Effect.succeed(null),
  lastSignalAt: () => Effect.succeed(null),
  pendingTurnStartAt: () => Effect.succeed(null),
  subagentAwaitingApproval: () => Effect.succeed(false),
  personInCurrentRun: () => Effect.succeed("no"),
  projects: () => Effect.succeed([]),
  project: () => Effect.succeed(null),
  observe: Stream.never,
  todoLogHead: Effect.succeed(0),
  readTodoLog: () => Stream.empty,
  subscribeTodoLog: Effect.succeed(Stream.never),
  ...overrides,
});
