// @effect-diagnostics nodeBuiltinImport:off
/**
 * The thread gateway's contract, run against `ThreadGatewayV2` on the real orchestration-v2
 * stack. Signals are checked against the events the engine LOGGED, so upstream event drift fails
 * here. No provider runs; provider output is written to the engine's own event sink.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ChatAttachmentId,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  PlanId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2Run,
  type ProjectSettingsOverrides,
  type OrchestrationV2StoredEvent,
  ScheduledTaskId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { boardStackEngine, makeBoardStackTestLayer } from "./boardStack.testkit.ts";
import { LocalThreadGateway, type ThreadSignal, type TodoLogEntry } from "./ThreadGateway.ts";
import { makeSignalReader } from "./ThreadGatewayV2.ts";

const projectId = ProjectId.make("project-contract");
const workspaceRoot = "/tmp/project-contract";
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };

let seq = 0;
/** Board-minted, as the supervisor mints them: `server:board-<tag>:<uuid>`. */
const boardCommandId = (tag: string) =>
  CommandId.make(
    `server:board-${tag}:00000000-0000-4000-8000-${String((seq += 1)).padStart(12, "0")}`,
  );

const ensureProject = Effect.gen(function* () {
  const engine = yield* boardStackEngine;
  yield* engine.dispatch({
    type: "project.create",
    commandId: CommandId.make("cmd-contract-project"),
    projectId,
    title: "Contract project",
    workspaceRoot,
    defaultModelSelection: modelSelection,
  });
});

/** Spawn a thread through the gateway, in its own worktree. */
const spawn = Effect.fn("spawn")(function* (tag: string) {
  yield* ensureProject;
  const threads = yield* LocalThreadGateway;
  const threadId = ThreadId.make(`thread-contract-${tag}`);
  yield* threads.spawn({
    commandId: boardCommandId("spawn-thread"),
    threadId,
    projectId,
    title: `Contract ${tag}`,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: `board/${tag}`,
    worktreePath: `/tmp/wt/${tag}`,
    text: "Do the work.",
    attachments: [],
  });
  return threadId;
});

/** A thread with no turn at all: nothing queued, nothing running. */
const createIdleThread = Effect.fn("createIdleThread")(function* (tag: string) {
  yield* ensureProject;
  const engine = yield* boardStackEngine;
  const threadId = ThreadId.make(`thread-contract-${tag}`);
  yield* engine.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`cmd-contract-${tag}`),
    threadId,
    projectId,
    title: tag,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  return threadId;
});

/** The engine's log since `after`. */
const loggedSince = (after: number) =>
  Effect.gen(function* () {
    const engine = yield* boardStackEngine;
    const head = yield* engine.latestSequence;
    const events = yield* Stream.runCollect(engine.readEvents(after, head));
    return [...events] as ReadonlyArray<OrchestrationV2StoredEvent>;
  });

const signalsOf = (events: ReadonlyArray<OrchestrationV2StoredEvent>) => {
  const read = makeSignalReader();
  return events.flatMap((event) => read(event));
};

const head = Effect.flatMap(boardStackEngine, (engine) => engine.latestSequence);

/** Write what a provider would, through the engine's own sink. */
const providerWrites = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) => sink.write({ events })).pipe(Effect.orDie);

/** Put the thread's run mid-turn on a provider session with these turn capabilities. */
const runningTurn = Effect.fn("runningTurn")(function* (
  threadId: ThreadId,
  run: OrchestrationV2Run,
  tag: string,
  turns: OrchestrationV2ProviderCapabilities["turns"],
) {
  const occurredAt = at("2026-01-01T00:00:00.000Z");
  const providerSessionId = ProviderSessionId.make(`ps-contract-${tag}`);
  const providerThreadId = ProviderThreadId.make(`pt-contract-${tag}`);
  const event = (type: string, payload: unknown) =>
    ({
      type,
      id: EventId.make(`evt-contract-${tag}-${type}`),
      threadId,
      occurredAt,
      payload,
    }) as unknown as OrchestrationV2DomainEvent;
  yield* providerWrites([
    event("provider-session.attached", {
      id: providerSessionId,
      driver: "codex",
      providerInstanceId: modelSelection.instanceId,
      status: "ready",
      cwd: `/tmp/wt/${tag}`,
      model: null,
      capabilities: { ...CodexProviderCapabilitiesV2, turns },
      createdAt: occurredAt,
      updatedAt: occurredAt,
      lastError: null,
    }),
    event("provider-thread.updated", {
      id: providerThreadId,
      driver: "codex",
      providerInstanceId: modelSelection.instanceId,
      providerSessionId,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "active",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: occurredAt,
      updatedAt: occurredAt,
    }),
    event("run.updated", { ...run, status: "running", providerThreadId }),
    event("provider-turn.updated", {
      id: ProviderTurnId.make(`turn-contract-${tag}`),
      providerThreadId,
      nodeId: run.rootNodeId,
      runAttemptId: run.activeAttemptId,
      nativeTurnRef: null,
      ordinal: 1,
      status: "running",
      startedAt: occurredAt,
      completedAt: null,
    }),
  ]);
});

/** The tag a failed command failed with, or null when it succeeded. */
const refusalTag = (exit: Exit.Exit<unknown, { readonly _tag: string }>) =>
  Exit.isFailure(exit)
    ? Option.getOrNull(Option.map(Cause.findErrorOption(exit.cause), (error) => error._tag))
    : null;

const at = (iso: string) => DateTime.makeUnsafe(iso);
const withoutAt = (signals: ReadonlyArray<ThreadSignal>) =>
  signals.map((signal) =>
    signal.type === "turn-requested" || signal.type === "todos-changed"
      ? { ...signal, at: "" }
      : signal,
  );

/**
 * A thread as its projection holds it: written straight to the store,
 * since a subagent's lineage and an app-owned task record are only ever written
 * by a running delegation, which this stack has no provider for.
 */
const projectThread = Effect.fn("projectThread")(function* (input: {
  readonly tag: string;
  readonly parent?: ThreadId;
  readonly root?: ThreadId;
  readonly creationSource?: "mcp" | "provider";
  /** The run's status; absent means the thread never ran. */
  readonly run?: "running" | "completed";
  readonly request?: "permission" | "user_input";
  /** App-owned tasks this thread delegated, by child thread. */
  readonly delegates?: ReadonlyArray<{
    readonly child: ThreadId;
    readonly status: "running" | "completed";
    readonly origin?: "app_owned" | "provider_native";
  }>;
}) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const now = at("2026-01-01T00:00:00.000Z");
  const driver = ProviderDriverKind.make("codex");
  const providerInstanceId = modelSelection.instanceId;
  const threadId = ThreadId.make(`thread-subagent-${input.tag}`);
  const runId = RunId.make(`run-subagent-${input.tag}`);
  const rootNodeId = NodeId.make(`node-subagent-${input.tag}`);
  const event = (suffix: string) => EventId.make(`evt-subagent-${input.tag}-${suffix}`);
  yield* store.apply({
    id: event("created"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: {
      createdBy: "agent",
      creationSource: input.creationSource ?? "mcp",
      id: threadId,
      projectId,
      title: input.tag,
      providerInstanceId,
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: input.parent ?? null,
        relationshipToParent: input.parent === undefined ? null : "subagent",
        rootThreadId: input.root ?? input.parent ?? threadId,
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
  } as unknown as OrchestrationV2DomainEvent);
  if (input.run === undefined) return threadId;
  const run = {
    id: runId,
    threadId,
    ordinal: 1,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`msg-subagent-${input.tag}`),
    rootNodeId,
    activeAttemptId: null,
    status: input.run,
    requestedAt: now,
    startedAt: now,
    completedAt: input.run === "running" ? null : now,
    checkpointId: null,
    contextHandoffId: null,
  };
  yield* store.apply({
    id: event("run"),
    type: "run.created",
    threadId,
    runId,
    nodeId: rootNodeId,
    driver,
    providerInstanceId,
    occurredAt: now,
    payload: run,
  } as unknown as OrchestrationV2DomainEvent);
  if (input.request !== undefined) {
    yield* store.apply({
      id: event("request"),
      type: "runtime-request.updated",
      threadId,
      nodeId: rootNodeId,
      driver,
      occurredAt: now,
      payload: {
        id: RuntimeRequestId.make(`request-subagent-${input.tag}`),
        nodeId: rootNodeId,
        providerTurnId: null,
        nativeRequestRef: null,
        kind: input.request,
        status: "pending",
        responseCapability: {
          type: "live",
          providerSessionId: ProviderSessionId.make(`ps-subagent-${input.tag}`),
        },
        createdAt: now,
        resolvedAt: null,
      },
    } as unknown as OrchestrationV2DomainEvent);
  }
  for (const [index, task] of (input.delegates ?? []).entries()) {
    const id = NodeId.make(`node-subagent-${input.tag}-task-${index}`);
    yield* store.apply({
      id: event(`task-${index}`),
      type: "subagent.updated",
      threadId,
      runId,
      nodeId: id,
      driver,
      providerInstanceId,
      occurredAt: now,
      payload: {
        id,
        threadId,
        runId,
        parentNodeId: rootNodeId,
        origin: task.origin ?? "app_owned",
        createdBy: "agent",
        driver,
        providerInstanceId,
        providerThreadId: null,
        childThreadId: task.child,
        nativeTaskRef: null,
        prompt: "Do the work",
        title: `task ${index}`,
        model: null,
        status: task.status,
        result: null,
        startedAt: now,
        completedAt: task.status === "running" ? null : now,
        updatedAt: now,
      },
    } as unknown as OrchestrationV2DomainEvent);
  }
  return threadId;
});

const childOf = (parentTag: string, childTag: string) => ({
  parent: ThreadId.make(`thread-subagent-${parentTag}`),
  child: ThreadId.make(`thread-subagent-${childTag}`),
});

it.layer(makeBoardStackTestLayer("t3o-thread-gateway-contract-"))(
  "ThreadGatewayV2 contract",
  (it) => {
    it.effect("a spawn leaves a live thread with its first turn requested by the board", () =>
      Effect.gen(function* () {
        const before = yield* head;
        const threadId = yield* spawn("spawned");
        const threads = yield* LocalThreadGateway;

        const state = yield* threads.threadState(threadId);
        assert.isNotNull(state);
        assert.strictEqual(state!.projectId, projectId);
        assert.isFalse(state!.deleted);
        assert.strictEqual(state!.worktreePath, "/tmp/wt/spawned");
        assert.deepStrictEqual(state!.modelSelection, modelSelection);
        assert.isNull(state!.usageLimit);
        // No provider runs in this stack, so the turn never starts: it is
        // requested, and its run holds the thread live while it waits.
        assert.isNotNull(yield* threads.pendingTurnStartAt(threadId));
        assert.isTrue(state!.alive);

        const records = yield* threads.threadRecords([threadId]);
        assert.deepStrictEqual(records.get(threadId), {
          threadId,
          deleted: false,
          archived: false,
          settlementDecided: false,
          title: "Contract spawned",
        });
        assert.deepStrictEqual([...(yield* threads.openThreadIds([threadId])).open], [threadId]);
        // Its waiting run makes it busy; an idle thread is not.
        const idle = yield* createIdleThread("spawned-idle-neighbour");
        const busy = yield* threads.listBusyThreadIds();
        assert.include(busy, threadId);
        assert.notInclude(busy, idle);
        // An archived thread is never busy, whatever its run says.
        yield* (yield* boardStackEngine).dispatch({
          type: "thread.archive",
          commandId: CommandId.make("cmd-contract-archive-spawned"),
          threadId,
        });
        assert.notInclude(yield* threads.listBusyThreadIds(), threadId);
        assert.isTrue((yield* threads.threadRecords([threadId])).get(threadId)!.archived);
        // Archived is finished but not for good: unarchive reopens it.
        const archivedSweep = yield* threads.openThreadIds([threadId]);
        assert.strictEqual(archivedSweep.open.size + archivedSweep.deleted.size, 0);

        // The turn the spawn asked for reads as the BOARD's, never a human's.
        const requested = signalsOf(yield* loggedSince(before)).filter(
          (signal) => signal.type === "turn-requested",
        );
        assert.deepStrictEqual(withoutAt(requested), [
          { type: "turn-requested", threadId, byBoard: true, at: "" },
        ]);
      }),
    );

    it.effect("a planning spawn runs in the project root, with no worktree of its own (D6)", () =>
      Effect.gen(function* () {
        yield* ensureProject;
        const threads = yield* LocalThreadGateway;
        const threadId = ThreadId.make("thread-contract-planning");
        yield* threads.spawn({
          commandId: boardCommandId("spawn-thread"),
          threadId,
          projectId,
          title: "Planning",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: workspaceRoot,
          text: "Plan it.",
          attachments: [],
        });
        assert.isNull((yield* threads.threadState(threadId))!.worktreePath);
      }),
    );

    it.effect("a spawn into a project that does not exist is refused and leaves nothing", () =>
      Effect.gen(function* () {
        const threads = yield* LocalThreadGateway;
        const threadId = ThreadId.make("thread-contract-orphan");
        const exit = yield* Effect.exit(
          threads.spawn({
            commandId: boardCommandId("spawn-thread"),
            threadId,
            projectId: ProjectId.make("project-missing"),
            title: "Orphan",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: "/tmp/wt/orphan",
            text: "Do the work.",
            attachments: [],
          }),
        );
        assert.strictEqual(refusalTag(exit), "ThreadCommandRefusedError");
        assert.isNull(yield* threads.threadState(threadId));
        assert.strictEqual((yield* threads.threadRecords([threadId])).size, 0);
        assert.strictEqual((yield* threads.openThreadIds([threadId])).open.size, 0);
      }),
    );

    it.effect("a spawn claims its pending attachments into the thread (T3O-74)", () =>
      Effect.gen(function* () {
        yield* ensureProject;
        const config = yield* ServerConfig;
        const threads = yield* LocalThreadGateway;
        const threadId = ThreadId.make("thread-contract-attachments");
        const pendingId = createPendingAttachmentId(".pdf");
        const pendingPath = NodePath.join(config.attachmentsDir, `${pendingId}.pdf`);
        NodeFS.mkdirSync(config.attachmentsDir, { recursive: true });
        NodeFS.writeFileSync(pendingPath, "%PDF-1.4");
        // The upload's extracted text, as upstream's upload leaves it.
        NodeFS.writeFileSync(`${pendingPath}.txt`, "the spec");
        const before = yield* head;
        yield* threads.spawn({
          commandId: boardCommandId("spawn-thread"),
          threadId,
          projectId,
          title: "Attachments",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: workspaceRoot,
          text: "Read the spec.",
          attachments: [
            {
              type: "file",
              id: ChatAttachmentId.make(pendingId),
              name: "spec.pdf",
              mimeType: "application/pdf",
              sizeBytes: 8,
            },
          ],
        });
        const sent = (yield* loggedSince(before)).flatMap(({ event }) =>
          event.type === "message.updated" ? event.payload.attachments : [],
        );
        assert.strictEqual(sent.length, 1);
        const [claimed] = sent;
        assert.notMatch(String(claimed?.id), /^pending-/);
        const claimedPath = resolveAttachmentPath({
          attachmentsDir: config.attachmentsDir,
          attachment: claimed!,
        });
        assert.isNotNull(claimedPath);
        assert.isTrue(NodeFS.existsSync(claimedPath!));
        assert.strictEqual(NodeFS.readFileSync(`${claimedPath}.txt`, "utf8"), "the spec");
      }),
    );

    it.effect("a spawn whose attachments fail to claim still starts, without them (T3O-74)", () =>
      Effect.gen(function* () {
        yield* ensureProject;
        const threads = yield* LocalThreadGateway;
        const threadId = ThreadId.make("thread-contract-attachments-swept");
        const before = yield* head;
        // A pending id whose file is gone, as the pending sweep leaves it.
        yield* threads.spawn({
          commandId: boardCommandId("spawn-thread"),
          threadId,
          projectId,
          title: "Swept attachment",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: workspaceRoot,
          text: "Read the spec.",
          attachments: [
            {
              type: "file",
              id: ChatAttachmentId.make(createPendingAttachmentId(".pdf")),
              name: "spec.pdf",
              mimeType: "application/pdf",
              sizeBytes: 8,
            },
          ],
        });
        const messages = (yield* loggedSince(before)).flatMap(({ event }) =>
          event.type === "message.updated" ? [event.payload] : [],
        );
        assert.isAbove(messages.length, 0);
        assert.deepStrictEqual(
          messages.flatMap((message) => message.attachments),
          [],
        );
        assert.isNotNull(yield* threads.threadState(threadId));
      }),
    );

    it.effect(
      "a spawn on a provider turned off for the project is refused with its reason and creates nothing (T3O-74)",
      () =>
        Effect.gen(function* () {
          const engine = yield* boardStackEngine;
          const offProjectId = ProjectId.make("project-contract-provider-off");
          yield* engine.dispatch({
            type: "project.create",
            commandId: CommandId.make("cmd-contract-project-provider-off"),
            projectId: offProjectId,
            title: "Provider off",
            workspaceRoot: "/tmp/project-contract-provider-off",
          });
          const settings = yield* ServerSettingsService;
          const projectSettingsOverrides: Record<ProjectId, ProjectSettingsOverrides> = {};
          projectSettingsOverrides[offProjectId] = {
            providerInstances: { [modelSelection.instanceId]: { enabled: false } },
          };
          yield* settings.updateSettings({ projectSettingsOverrides }).pipe(Effect.orDie);
          const threads = yield* LocalThreadGateway;
          const threadId = ThreadId.make("thread-contract-provider-off");
          const before = yield* head;
          const exit = yield* Effect.exit(
            threads.spawn({
              commandId: boardCommandId("spawn-thread"),
              threadId,
              projectId: offProjectId,
              title: "Provider off",
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: "/tmp/project-contract-provider-off",
              text: "Do the work.",
              attachments: [],
            }),
          );
          const error = Exit.isFailure(exit)
            ? Option.getOrNull(Cause.findErrorOption(exit.cause))
            : null;
          assert.strictEqual(error?._tag, "ThreadCommandRefusedError");
          assert.strictEqual(
            error?._tag === "ThreadCommandRefusedError" ? error.reason : null,
            "provider-disabled",
          );
          // Refused before thread.create: nothing was ever logged for it.
          assert.isNull(yield* threads.threadState(threadId));
          assert.deepStrictEqual(yield* loggedSince(before), []);
        }),
    );

    it.effect("a turn sent to a thread that does not exist is refused", () =>
      Effect.gen(function* () {
        const threads = yield* LocalThreadGateway;
        const exit = yield* Effect.exit(
          threads.send({
            commandId: boardCommandId("recover-turn"),
            threadId: ThreadId.make("thread-contract-nobody"),
            text: "Hello?",
            attachments: [],
            runtimeMode: "full-access",
            interactionMode: "default",
          }),
        );
        assert.strictEqual(refusalTag(exit), "ThreadCommandRefusedError");
      }),
    );

    it.effect("a board turn on an idle thread is the board's, and takes the stage's modes", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("sent");
        const threads = yield* LocalThreadGateway;
        const before = yield* head;
        yield* threads.send({
          commandId: boardCommandId("recover-turn"),
          threadId,
          text: "Carry on.",
          attachments: [],
          runtimeMode: "approval-required",
          interactionMode: "plan",
        });
        assert.deepStrictEqual(withoutAt(signalsOf(yield* loggedSince(before))), [
          { type: "turn-requested", threadId, byBoard: true, at: "" },
        ]);
        const shell = yield* threads.threadState(threadId);
        assert.isNotNull(yield* threads.pendingTurnStartAt(threadId));
        assert.isTrue(shell!.alive);
      }),
    );

    // A steer joins a running provider turn; with none to join (the stack never starts one),
    // the instruction still lands, queued, rather than failing the send (T3O-72).
    it.effect("a steer the engine refuses falls back to a queued board turn", () =>
      Effect.gen(function* () {
        const threadId = yield* spawn("steered");
        const threads = yield* LocalThreadGateway;
        const before = yield* head;
        yield* threads.send({
          commandId: boardCommandId("recover-turn"),
          threadId,
          text: "Stop the plan review now.",
          attachments: [],
          runtimeMode: "full-access",
          interactionMode: "default",
          delivery: "steer",
        });
        assert.deepStrictEqual(withoutAt(signalsOf(yield* loggedSince(before))), [
          { type: "turn-requested", threadId, byBoard: true, at: "" },
        ]);
      }),
    );

    // Cursor and ACP only restart a turn, so the board queues their steer. With no live session
    // the engine refuses every steer, so a tried steer shows as its `:queued` fallback, and an
    // accepted steer goes untested here (T3O-72).
    it.effect("a steer is tried only on a provider that steers a running turn in place", () =>
      Effect.gen(function* () {
        const threads = yield* LocalThreadGateway;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const steerOn = Effect.fn("steerOn")(function* (
          tag: string,
          turns: OrchestrationV2ProviderCapabilities["turns"],
        ) {
          const threadId = yield* spawn(tag);
          const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
          yield* runningTurn(threadId, runs[0]!, tag, turns);
          const commandId = boardCommandId("stop-review");
          const before = yield* head;
          yield* threads.send({
            commandId,
            threadId,
            text: "Stop the plan review now.",
            attachments: [],
            runtimeMode: "full-access",
            interactionMode: "default",
            delivery: "steer",
          });
          const logged = yield* loggedSince(before);
          assert.isNotEmpty(logged);
          return { commandId, sentAs: new Set(logged.map((entry) => entry.commandId)) };
        });

        const restartOnly = yield* steerOn("restart-only", {
          ...CodexProviderCapabilitiesV2.turns,
          supportsActiveSteering: false,
          supportsInterrupt: true,
          supportsSteeringByInterruptRestart: true,
        });
        assert.deepStrictEqual([...restartOnly.sentAs], [restartOnly.commandId]);

        const steers = yield* steerOn("steers", CodexProviderCapabilitiesV2.turns);
        assert.deepStrictEqual([...steers.sentAs], [`${steers.commandId}:queued`]);
      }),
    );

    it.effect("an interrupt reaches the engine, and one with no run is refused", () =>
      Effect.gen(function* () {
        const threadId = yield* spawn("interrupted");
        const threads = yield* LocalThreadGateway;
        const before = yield* head;
        yield* threads.interrupt({ commandId: boardCommandId("interrupt-paused"), threadId });
        const signals = signalsOf(yield* loggedSince(before));
        // A run interrupted before its provider started ends there and then.
        assert.isTrue(
          signals.some(
            (signal) => signal.type === "turn-ended" || signal.type === "interrupt-requested",
          ),
          JSON.stringify(signals),
        );
        assert.isNull((yield* threads.threadState(threadId))!.activeTurnRef);

        const idle = yield* createIdleThread("interrupt-idle");
        const exit = yield* Effect.exit(
          threads.interrupt({ commandId: boardCommandId("interrupt-paused"), threadId: idle }),
        );
        assert.strictEqual(refusalTag(exit), "ThreadCommandRefusedError");
      }),
    );

    // A run cut by a server restart that upstream will continue is not dead: the board yields
    // instead of recovering the step on top of the continuation (T3O-72).
    it.effect("a run upstream will continue after a restart reads alive with a turn pending", () =>
      Effect.gen(function* () {
        const threadId = yield* spawn("restart-continued");
        const threads = yield* LocalThreadGateway;
        const runId = RunId.make((yield* threads.threadState(threadId))!.activeTurnRef!);
        yield* threads.interrupt({ commandId: boardCommandId("interrupt-paused"), threadId });
        assert.isFalse((yield* threads.threadState(threadId))!.alive);
        assert.isNull(yield* threads.pendingTurnStartAt(threadId));

        const commandId = CommandId.make(`command:restart-prepare:${runId}`);
        yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
          sink.writeWithEffects({
            commandId,
            events: [],
            effects: [
              {
                id: `effect:restart-continuation:${runId}`,
                commandId,
                threadId,
                request: { type: "provider-runtime.continue", sourceRunId: runId },
              },
            ],
          }),
        ).pipe(Effect.orDie);
        assert.isTrue((yield* threads.threadState(threadId))!.alive);
        assert.isNotNull(yield* threads.pendingTurnStartAt(threadId));

        // Upstream declines it: the thread is dead again, so the board's sweep recovers it.
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          UPDATE orchestration_v2_effect_outbox SET status = 'cancelled'
          WHERE effect_id = ${`effect:restart-continuation:${runId}`}
        `;
        assert.isFalse((yield* threads.threadState(threadId))!.alive);
        assert.isNull(yield* threads.pendingTurnStartAt(threadId));

        // An unreadable outbox fails closed: the board waits rather than racing a continuation.
        yield* sql`ALTER TABLE orchestration_v2_effect_outbox RENAME TO outbox_unreadable`;
        const unreadable = (yield* threads.threadState(threadId))!.alive;
        yield* sql`ALTER TABLE outbox_unreadable RENAME TO orchestration_v2_effect_outbox`;
        assert.isTrue(unreadable);
      }),
    );

    it.effect("a human's Stop before the run started reads as a Stop, not a bare turn end", () =>
      Effect.gen(function* () {
        const threadId = yield* spawn("human-stop");
        const threads = yield* LocalThreadGateway;
        const engine = yield* boardStackEngine;
        const runId = (yield* threads.threadState(threadId))!.activeTurnRef;
        assert.isNotNull(runId);
        const before = yield* head;
        yield* engine.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("5d0c4f7a-2b1e-4c3d-8e9f-0a1b2c3d4e5f"),
          threadId,
          runId: RunId.make(runId!),
        });
        const types = signalsOf(yield* loggedSince(before)).map((signal) => signal.type);
        assert.deepStrictEqual(
          types.filter((type) => type === "interrupt-requested" || type === "turn-ended"),
          ["interrupt-requested", "turn-ended"],
        );
      }),
    );

    it.effect("a turn a human asked for is not the board's", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("human");
        const engine = yield* boardStackEngine;
        const before = yield* head;
        yield* engine.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("8c7f0f0e-6d2b-4a5e-9a1d-0f2b3c4d5e6f"),
          threadId,
          messageId: MessageId.make("msg-contract-human"),
          text: "Let me steer.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        assert.deepStrictEqual(withoutAt(signalsOf(yield* loggedSince(before))), [
          { type: "turn-requested", threadId, byBoard: false, at: "" },
        ]);
      }),
    );

    it.effect("a thread whose first turn is still waiting to start refuses a settle", () =>
      Effect.gen(function* () {
        const threadId = yield* spawn("queued");
        const threads = yield* LocalThreadGateway;
        for (const auto of [true, false]) {
          const exit = yield* Effect.exit(
            threads.settle({ commandId: boardCommandId("release-thread"), threadId, auto }),
          );
          assert.strictEqual(refusalTag(exit), "ThreadCommandRefusedError");
        }
        assert.isFalse((yield* threads.threadRecords([threadId])).get(threadId)!.settlementDecided);
      }),
    );

    it.effect("a settle is recorded; an automatic one refuses a thread already settled", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("settled");
        const threads = yield* LocalThreadGateway;
        assert.isTrue((yield* threads.threadState(threadId))!.autoSettleCandidate);
        const neighbour = yield* createIdleThread("settled-neighbour");
        yield* threads.settle({ commandId: boardCommandId("settle"), threadId, auto: false });
        assert.isTrue((yield* threads.threadRecords([threadId])).get(threadId)!.settlementDecided);
        // One batch read: the settled thread drops out, its unsettled neighbour stays.
        assert.deepStrictEqual(
          [...(yield* threads.openThreadIds([threadId, neighbour])).open],
          [neighbour],
        );
        const state = yield* threads.threadState(threadId);
        assert.isTrue(state!.settlementDecided);
        assert.isFalse(state!.autoSettleCandidate);

        const again = yield* Effect.exit(
          threads.settle({ commandId: boardCommandId("release-thread"), threadId, auto: true }),
        );
        assert.strictEqual(refusalTag(again), "ThreadCommandRefusedError");
      }),
    );

    it.effect("a PR link lands as the agent's; a repeat after a human unlink does nothing", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("pr-link");
        const threads = yield* LocalThreadGateway;
        const engine = yield* boardStackEngine;
        const pullRequests = ProjectionStore.ProjectionStoreV2.pipe(
          Effect.flatMap((projections) => projections.getThreadShell(threadId)),
          Effect.map((shell) =>
            (shell?.pullRequests ?? []).map(
              (link) => `${link.source} ${link.host}/${link.repository}#${link.number}`,
            ),
          ),
        );
        const key = { host: "github.com", repository: "acme/repo", number: 7 };
        const link = {
          commandId: CommandId.make(
            "server:board-pr-link:thread-contract-pr-link:github.com/acme/repo#7",
          ),
          threadId,
          ...key,
          url: "https://github.com/acme/repo/pull/7",
        };
        yield* threads.linkPullRequest(link);
        assert.deepStrictEqual(yield* pullRequests, ["agent github.com/acme/repo#7"]);

        yield* engine.dispatch({
          type: "thread.pull-request.unlink",
          commandId: CommandId.make("cmd-contract-human-unlink"),
          threadId,
          ...key,
        });
        assert.deepStrictEqual(yield* pullRequests, []);
        yield* threads.linkPullRequest(link);
        assert.deepStrictEqual(yield* pullRequests, []);

        yield* threads.linkPullRequest({ ...link, commandId: boardCommandId("pr-link-new") });
        assert.deepStrictEqual(yield* pullRequests, ["agent github.com/acme/repo#7"]);
        yield* threads.unlinkPullRequest({
          commandId: boardCommandId("pr-unlink"),
          threadId,
          ...key,
        });
        assert.deepStrictEqual(yield* pullRequests, []);
      }),
    );

    it.effect("an automatic settle settles a candidate", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("auto-settled");
        const threads = yield* LocalThreadGateway;
        yield* threads.settle({
          commandId: boardCommandId("release-thread"),
          threadId,
          auto: true,
        });
        assert.isTrue((yield* threads.threadState(threadId))!.settlementDecided);
      }),
    );

    // Candidacy is re-checked at dispatch, so a thread that stopped being a
    // candidate since — here, pinned — is refused.
    it.effect("an automatic settle refuses a thread that is no longer a candidate", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("pinned");
        const threads = yield* LocalThreadGateway;
        const engine = yield* boardStackEngine;
        assert.isTrue((yield* threads.threadState(threadId))!.autoSettleCandidate);
        // Pinned, not snoozed: since v0.1.14 a snoozed thread still settles automatically.
        yield* engine.dispatch({
          type: "thread.pin",
          commandId: CommandId.make("cmd-contract-pin"),
          threadId,
        });
        const exit = yield* Effect.exit(
          threads.settle({ commandId: boardCommandId("release-thread"), threadId, auto: true }),
        );
        assert.strictEqual(refusalTag(exit), "ThreadCommandRefusedError");
        assert.isFalse((yield* threads.threadRecords([threadId])).get(threadId)!.settlementDecided);
      }),
    );

    it.effect("a deleted thread reads as deleted and is logged", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("deleted");
        const threads = yield* LocalThreadGateway;
        const before = yield* threads.todoLogHead;
        yield* threads.delete({ commandId: boardCommandId("delete-card-thread"), threadId });

        const state = yield* threads.threadState(threadId);
        assert.isTrue(state!.deleted);
        assert.isFalse(state!.alive);
        assert.deepStrictEqual((yield* threads.threadRecords([threadId])).get(threadId), {
          threadId,
          deleted: true,
          archived: false,
          settlementDecided: false,
        });
        const sweep = yield* threads.openThreadIds([threadId]);
        assert.strictEqual(sweep.open.size, 0);
        assert.deepStrictEqual([...sweep.deleted], [threadId]);

        const after = yield* threads.todoLogHead;
        const logged = yield* Stream.runCollect(threads.readTodoLog(before, after));
        assert.deepStrictEqual(
          [...logged].flatMap((entry: TodoLogEntry) =>
            entry.signal === null ? [] : [entry.signal],
          ),
          [{ type: "thread-deleted", threadId }],
        );
        // Every position is accounted for, signal or not, so a reader's cursor
        // can reach the head.
        assert.strictEqual([...logged].at(-1)?.cursor, after);
      }),
    );

    it.effect("a todo list is a todo signal carrying its steps, in the board's vocabulary", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("todos");
        const threads = yield* LocalThreadGateway;
        const before = yield* threads.todoLogHead;
        yield* providerWrites([
          {
            type: "plan.updated",
            id: EventId.make("evt-contract-plan"),
            threadId,
            occurredAt: at("2026-01-01T00:10:00.000Z"),
            payload: {
              id: PlanId.make("plan-contract"),
              threadId,
              runId: null,
              nodeId: NodeId.make("node-contract-plan"),
              status: "active",
              kind: "todo_list",
              steps: [
                { id: "s1", text: "Read the code", status: "completed" },
                { id: "s2", text: "Write the fix", status: "running" },
                { id: "s3", text: "Ship it", status: "pending" },
              ],
            },
          } as unknown as OrchestrationV2DomainEvent,
        ]);
        const logged = yield* Stream.runCollect(
          threads.readTodoLog(before, yield* threads.todoLogHead),
        );
        assert.deepStrictEqual(
          [...logged].flatMap((entry) => (entry.signal === null ? [] : [entry.signal])),
          [
            {
              type: "todos-changed",
              threadId,
              todos: [
                { step: "Read the code", status: "completed" },
                { step: "Write the fix", status: "inProgress" },
                { step: "Ship it", status: "pending" },
              ],
              at: "2026-01-01T00:10:00.000Z",
            },
          ],
        );
      }),
    );

    it.effect("the live todo tail attaches before the head is read, losing nothing", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("todo-tail");
        const threads = yield* LocalThreadGateway;
        const entries = yield* Effect.scoped(
          Effect.gen(function* () {
            const tail = yield* threads.subscribeTodoLog;
            yield* threads.delete({ commandId: boardCommandId("delete-card-thread"), threadId });
            return yield* Stream.runCollect(
              tail.pipe(
                Stream.filter((entry) => entry.signal !== null),
                Stream.take(1),
              ),
            );
          }),
        );
        assert.deepStrictEqual(
          [...entries].map((entry) => entry.signal),
          [{ type: "thread-deleted", threadId }],
        );
      }),
    );

    it.effect("the reads answer about the thread's output and worktree", () =>
      Effect.gen(function* () {
        const threadId = yield* spawn("reads");
        const threads = yield* LocalThreadGateway;
        assert.isNull(yield* threads.latestAssistantMessage(threadId));
        assert.isNotNull(yield* threads.lastSignalAt(threadId));

        const inWorktree = yield* threads.threadsInWorktree("/tmp/wt/reads/");
        assert.deepStrictEqual(
          inWorktree.map((entry) => ({ threadId: entry.threadId, deleted: entry.deleted })),
          [{ threadId, deleted: false }],
        );
        assert.deepStrictEqual(yield* threads.threadsInWorktree("/tmp/wt/elsewhere"), []);
      }),
    );

    it.effect("a thread holds a live session only while one is attached and not stopped", () =>
      Effect.gen(function* () {
        yield* ensureProject;
        const engine = yield* boardStackEngine;
        const threads = yield* LocalThreadGateway;
        const threadId = ThreadId.make("thread-contract-session");
        yield* engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd-contract-session"),
          threadId,
          projectId,
          title: "session",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "board/session",
          worktreePath: "/tmp/wt/session",
        });
        const sessionLive = Effect.map(threads.threadsInWorktree("/tmp/wt/session"), (entries) =>
          entries.map((entry) => entry.sessionLive),
        );
        const providerSessionId = ProviderSessionId.make("ps-contract-session");
        const session = (status: string) =>
          ({
            type: "provider-session.attached",
            id: EventId.make(`evt-contract-session-${status}`),
            threadId,
            occurredAt: at("2026-01-01T00:00:00.000Z"),
            payload: {
              id: providerSessionId,
              driver: "codex",
              providerInstanceId: modelSelection.instanceId,
              status,
              cwd: "/tmp/wt/session",
              model: null,
              capabilities: CodexProviderCapabilitiesV2,
              createdAt: at("2026-01-01T00:00:00.000Z"),
              updatedAt: at("2026-01-01T00:00:00.000Z"),
              lastError: null,
            },
          }) as unknown as OrchestrationV2DomainEvent;
        // The provider thread stays bound after its session goes; it is not a session.
        yield* providerWrites([
          {
            type: "provider-thread.updated",
            id: EventId.make("evt-contract-session-thread"),
            threadId,
            occurredAt: at("2026-01-01T00:00:00.000Z"),
            payload: {
              id: ProviderThreadId.make("pt-contract-session"),
              driver: "codex",
              providerInstanceId: modelSelection.instanceId,
              providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: null,
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: 1,
              lastRunOrdinal: 1,
              handoffIds: [],
              forkedFrom: null,
              createdAt: at("2026-01-01T00:00:00.000Z"),
              updatedAt: at("2026-01-01T00:00:00.000Z"),
            },
          } as unknown as OrchestrationV2DomainEvent,
          session("ready"),
        ]);
        assert.deepStrictEqual(yield* sessionLive, [true]);
        yield* providerWrites([
          {
            type: "provider-session.detached",
            id: EventId.make("evt-contract-session-detached"),
            threadId,
            occurredAt: at("2026-01-01T00:01:00.000Z"),
            payload: { providerSessionId, detachedAt: at("2026-01-01T00:01:00.000Z") },
          } as unknown as OrchestrationV2DomainEvent,
        ]);
        assert.isNotNull(
          (yield* ProjectionStore.ProjectionStoreV2.pipe(
            Effect.flatMap((projections) => projections.getThreadShell(threadId)),
          ))!.activeProviderThreadId,
        );
        assert.deepStrictEqual(yield* sessionLive, [false]);
      }),
    );

    it.effect("the latest assistant message is read from the latest turn only", () =>
      Effect.gen(function* () {
        const threadId = yield* spawn("assistant");
        const threads = yield* LocalThreadGateway;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const latestRunId = (yield* projections.getThreadShell(threadId))!.latestRunId!;
        const message = (id: string, runId: RunId, text: string, iso: string) =>
          ({
            type: "message.updated",
            id: EventId.make(`evt-contract-${id}`),
            threadId,
            occurredAt: at(iso),
            payload: {
              id: MessageId.make(`msg-contract-${id}`),
              threadId,
              runId,
              nodeId: null,
              role: "assistant",
              text,
              attachments: [],
              streaming: false,
              createdAt: at(iso),
              updatedAt: at(iso),
              createdBy: "agent",
              creationSource: "provider",
            },
          }) as unknown as OrchestrationV2DomainEvent;
        yield* providerWrites([
          message("latest", latestRunId, "Which branch?", "2099-01-01T00:00:00.000Z"),
          // Newer, but another run's: not this turn's last word.
          message(
            "other",
            RunId.make("run-contract-other"),
            "Elsewhere.",
            "2099-01-02T00:00:00.000Z",
          ),
        ]);
        assert.deepStrictEqual(yield* threads.latestAssistantMessage(threadId), {
          text: "Which branch?",
          createdAt: "2099-01-01T00:00:00.000Z",
        });
      }),
    );

    // T3o (T3O-155): what lets an agent give a person's CI restart fresh fix attempts.
    it.effect(
      "a person took part in a run they started, steered or answered, never the board's",
      () =>
        Effect.gen(function* () {
          const threads = yield* LocalThreadGateway;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const engine = yield* boardStackEngine;
          const runOf = (threadId: ThreadId) =>
            Effect.map(projections.getThreadRecords(threadId, ["runs"]), ({ runs }) =>
              runs.at(-1)!,
            );
          const userMessage = (
            threadId: ThreadId,
            runId: RunId,
            id: string,
            author: { createdBy: "user" | "agent"; creationSource: "web" | "mcp" | "server" },
            commandId?: CommandId,
          ) =>
            Effect.flatMap(EventSink.EventSinkV2, (sink) =>
              sink.write({
                ...(commandId === undefined ? {} : { commandId }),
                events: [
                  {
                    type: "message.updated",
                    id: EventId.make(`evt-presence-${id}`),
                    threadId,
                    runId,
                    occurredAt: at("2026-01-01T00:00:01.000Z"),
                    payload: {
                      id: MessageId.make(id),
                      threadId,
                      runId,
                      nodeId: null,
                      role: "user",
                      text: "More.",
                      attachments: [],
                      streaming: false,
                      createdAt: at("2026-01-01T00:00:01.000Z"),
                      updatedAt: at("2026-01-01T00:00:01.000Z"),
                      ...author,
                    },
                  } as unknown as OrchestrationV2DomainEvent,
                ],
              }),
            ).pipe(Effect.orDie);
          const turns = CodexProviderCapabilitiesV2.turns;

          // Nothing in flight.
          const idle = yield* createIdleThread("presence-idle");
          assert.strictEqual(yield* threads.personInCurrentRun(idle), "no");

          // The board's run, with only agents' and the board's own words in it.
          const board = yield* spawn("presence-board");
          const boardRun = yield* runOf(board);
          yield* runningTurn(board, boardRun, "presence-board", turns);
          assert.strictEqual(yield* threads.personInCurrentRun(board), "no");
          yield* userMessage(board, boardRun.id, "msg-presence-agent", {
            createdBy: "agent",
            creationSource: "mcp",
          });
          yield* userMessage(
            board,
            boardRun.id,
            "async-answer:presence-board",
            { createdBy: "user", creationSource: "server" },
            boardCommandId("answer"),
          );
          // Another agent answering through t3_pending_request is not a person.
          yield* userMessage(
            board,
            boardRun.id,
            "async-answer:presence-agent",
            { createdBy: "user", creationSource: "server" },
            CommandId.make("mcp:7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f"),
          );
          assert.strictEqual(yield* threads.personInCurrentRun(board), "no");
          // A person's answer to the agent's question.
          yield* userMessage(
            board,
            boardRun.id,
            "async-answer:presence-person",
            { createdBy: "user", creationSource: "server" },
            CommandId.make("5b0c2b1e-3c1f-4d6a-9e8b-7a6f5e4d3c2b"),
          );
          assert.strictEqual(yield* threads.personInCurrentRun(board), "yes");

          // A person's steer into the board's run.
          const steered = yield* spawn("presence-steered");
          const steeredRun = yield* runOf(steered);
          yield* runningTurn(steered, steeredRun, "presence-steered", turns);
          yield* userMessage(steered, steeredRun.id, "msg-presence-steer", {
            createdBy: "user",
            creationSource: "web",
          });
          assert.strictEqual(yield* threads.personInCurrentRun(steered), "yes");

          // A run a person started.
          const human = yield* createIdleThread("presence-human");
          yield* engine.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("9d1e2f3a-4b5c-4d6e-8f7a-1b2c3d4e5f6a"),
            threadId: human,
            messageId: MessageId.make("msg-presence-human"),
            text: "Restart CI.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* runningTurn(human, yield* runOf(human), "presence-human", turns);
          assert.strictEqual(yield* threads.personInCurrentRun(human), "yes");

          // A scheduled task's run is stored as the person's message, but nobody is there.
          const scheduled = yield* createIdleThread("presence-scheduled");
          yield* engine.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("scheduled-task:presence-fire"),
            threadId: scheduled,
            messageId: MessageId.make("scheduled-task-message:presence-fire"),
            scheduledTaskId: ScheduledTaskId.make("scheduled-task:presence"),
            text: "Restart CI.",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* runningTurn(scheduled, yield* runOf(scheduled), "presence-scheduled", turns);
          assert.strictEqual(yield* threads.personInCurrentRun(scheduled), "no");
          // A person who steers the scheduled run is there.
          yield* userMessage(
            scheduled,
            (yield* runOf(scheduled)).id,
            "msg-presence-scheduled-steer",
            {
              createdBy: "user",
              creationSource: "web",
            },
          );
          assert.strictEqual(yield* threads.personInCurrentRun(scheduled), "yes");
        }),
    );

    // The timeout sweep's life sign moves with the agent's output, here
    // a todo list rewritten deep in a turn that writes no prose.
    it.effect("the last signal moves with the thread's activity", () =>
      Effect.gen(function* () {
        const threadId = yield* spawn("signal");
        const threads = yield* LocalThreadGateway;
        const before = yield* threads.lastSignalAt(threadId);
        assert.isNotNull(before);
        yield* providerWrites([
          {
            type: "plan.updated",
            id: EventId.make("evt-contract-signal-plan"),
            threadId,
            occurredAt: at("2099-01-01T00:00:00.000Z"),
            payload: {
              id: PlanId.make("plan-contract-signal"),
              threadId,
              runId: null,
              nodeId: NodeId.make("node-contract-signal"),
              status: "active",
              kind: "todo_list",
              steps: [{ id: "s1", text: "Keep going", status: "running" }],
            },
          } as unknown as OrchestrationV2DomainEvent,
        ]);
        const after = yield* threads.lastSignalAt(threadId);
        assert.isTrue(after! > before!, `${before} -> ${after}`);
        // The thread's own update time, as its shell reads it; a deleted thread has none.
        assert.strictEqual(after, "2099-01-01T00:00:00.000Z");
        yield* threads.delete({ commandId: boardCommandId("delete-signal-thread"), threadId });
        assert.isNull(yield* threads.lastSignalAt(threadId));
      }),
    );

    // A turn exists from the moment it is asked for, and is pending
    // until it runs. Without this, the previous turn's completion parks a step
    // whose human has already sent the next message.
    it.effect("a requested turn is pending until it runs, and not once it is gone", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("pending");
        const threads = yield* LocalThreadGateway;
        const engine = yield* boardStackEngine;
        assert.isNull(yield* threads.pendingTurnStartAt(threadId));
        yield* engine.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("cmd-contract-pending-turn"),
          threadId,
          messageId: MessageId.make("msg-contract-pending"),
          text: "Next, please.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        assert.isNotNull(yield* threads.pendingTurnStartAt(threadId));
        yield* threads.interrupt({ commandId: boardCommandId("interrupt-paused"), threadId });
        assert.isNull(yield* threads.pendingTurnStartAt(threadId));
      }),
    );

    it.effect("a thread that is not limited has no recovery to arm", () =>
      Effect.gen(function* () {
        const threadId = yield* createIdleThread("unlimited");
        const threads = yield* LocalThreadGateway;
        assert.isFalse(
          yield* threads.armLimitRecovery({ commandId: boardCommandId("limit-arm"), threadId }),
        );
      }),
    );

    it.effect("a delegated child awaiting approval holds its parent for a human", () =>
      Effect.gen(function* () {
        yield* ensureProject;
        const threads = yield* LocalThreadGateway;
        const awaiting = (tag: string) =>
          threads.subagentAwaitingApproval(ThreadId.make(`thread-subagent-${tag}`));

        // An app-owned child on a live run, held on a permission prompt.
        const yes = childOf("yes", "yes-child");
        yield* projectThread({
          tag: "yes-child",
          parent: yes.parent,
          run: "running",
          request: "permission",
        });
        yield* projectThread({
          tag: "yes",
          run: "completed",
          delegates: [{ child: yes.child, status: "running" }],
        });
        assert.isTrue(yield* awaiting("yes"));
        // The child itself has no subagent of its own waiting.
        assert.isFalse(yield* awaiting("yes-child"));

        // A child's question goes to the coordinator, not the human.
        const asks = childOf("asks", "asks-child");
        yield* projectThread({
          tag: "asks-child",
          parent: asks.parent,
          run: "running",
          request: "user_input",
        });
        yield* projectThread({
          tag: "asks",
          run: "completed",
          delegates: [{ child: asks.child, status: "running" }],
        });
        assert.isFalse(yield* awaiting("asks"));

        // A prompt left behind by a run that ended can never be answered.
        const dead = childOf("dead", "dead-child");
        yield* projectThread({
          tag: "dead-child",
          parent: dead.parent,
          run: "completed",
          request: "permission",
        });
        yield* projectThread({
          tag: "dead",
          run: "completed",
          delegates: [{ child: dead.child, status: "running" }],
        });
        assert.isFalse(yield* awaiting("dead"));

        // Provider-native subagents ask on their parent, which already reads it.
        const native = childOf("native", "native-child");
        yield* projectThread({
          tag: "native-child",
          parent: native.parent,
          creationSource: "provider",
          run: "running",
          request: "permission",
        });
        yield* projectThread({
          tag: "native",
          run: "completed",
          delegates: [{ child: native.child, status: "running", origin: "provider_native" }],
        });
        assert.isFalse(yield* awaiting("native"));

        // A grandchild through a nested delegation holds the root too.
        const nested = childOf("nested", "nested-child");
        const grandchild = ThreadId.make("thread-subagent-nested-grandchild");
        yield* projectThread({
          tag: "nested-grandchild",
          parent: nested.child,
          root: nested.parent,
          run: "running",
          request: "permission",
        });
        yield* projectThread({
          tag: "nested-child",
          parent: nested.parent,
          run: "running",
          delegates: [{ child: grandchild, status: "running" }],
        });
        yield* projectThread({
          tag: "nested",
          run: "completed",
          delegates: [{ child: nested.child, status: "running" }],
        });
        assert.isTrue(yield* awaiting("nested"));

        // A thread that never delegated, and one that does not exist.
        yield* projectThread({ tag: "alone", run: "running" });
        assert.isFalse(yield* awaiting("alone"));
        assert.isFalse(yield* awaiting("missing"));
      }),
    );

    it.effect("projects are listed, and one reads back with its root", () =>
      Effect.gen(function* () {
        yield* ensureProject;
        const threads = yield* LocalThreadGateway;
        const listed = (yield* threads.projects()).find((project) => project.id === projectId);
        assert.deepInclude(listed, {
          id: projectId,
          title: "Contract project",
          workspaceRoot,
          deleted: false,
        });
        assert.deepStrictEqual(listed?.scripts, []);
        const detail = yield* threads.project(projectId);
        assert.strictEqual(detail?.workspaceRoot, workspaceRoot);
        assert.isNull(yield* threads.project(ProjectId.make("project-missing")));
      }),
    );
  },
);
