/**
 * An in-process worker for the distributed-board suites: the real
 * `WorkerGatewayHost` behind the fake transport, so the central side talks to the
 * code a real worker runs. Dropping the fake link ends every stream, as a network blip would.
 */
import {
  AuthSessionId,
  BOARD_LOCAL_WORKER_ID,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type BoardWorker,
  type BoardWorkerProvider,
  type BoardWorkersState,
  type RepositoryIdentity,
  SourceControlProviderKind,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as ServerConfig from "../../config.ts";
import { makeFakeThreadGateway, type FakeThreadGatewayOptions } from "../threadGateway.testkit.ts";
import type { BoardPlacementShape } from "./BoardPlacement.ts";
import { makeMemoryBoardRelayStore } from "./BoardRelayStore.ts";
import { makeMcpRelayHost, McpRelayHost } from "./McpRelayHost.ts";
import {
  encodeWorkerToken,
  makeWorkerConnections,
  workerSecretName,
  type WorkerConnectionsShape,
  type WorkerRuntime,
} from "./WorkerConnections.ts";
import { hostForSession, makeWorkerGatewayHost } from "./WorkerGatewayHost.ts";
import { makeFakeWorkerLayer } from "./workers.testkit.ts";
import {
  BoardWorkerCapacity,
  type BoardWorkerCapacityShape,
} from "../capacity/BoardWorkerCapacity.ts";
import {
  makeWorkerScheduleRunsSlot,
  WorkerScheduleRunsSlot,
  type WorkerScheduleRunsShape,
} from "../schedules/WorkerScheduleRuns.ts";

export const CENTRAL_ID = EnvironmentId.make("env-central");
export const WORKER_ID = EnvironmentId.make("env-w1");
const WORKER_URL = "http://w1:3773";

/** The repository both servers have a checkout of. */
export const REPOSITORY: RepositoryIdentity = {
  canonicalKey: "github.com/acme/repo",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "git@github.com:acme/repo.git",
  },
  provider: SourceControlProviderKind.make("github"),
  owner: "acme",
  name: "repo",
};

export const WORKER_PROJECT_ID = ProjectId.make("worker-project");
/** The session the central server holds on the worker. */
const BOARD_SESSION_ID = AuthSessionId.make("session-board");
export const WORKER_ROOT = "/home/worker/repo";

/** The provider instance the worker reports — the one the harness's steps use. */
const WORKER_PROVIDER: BoardWorkerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: "codex",
  displayName: "Codex",
  enabled: true,
  models: [{ slug: "gpt-5-codex", name: "GPT-5 Codex" }],
};

export const registeredWorker: BoardWorker = {
  id: WORKER_ID,
  label: "w1",
  url: WORKER_URL,
  addedAt: "2026-10-21T10:00:00.000Z",
};

/**
 * A central server's connections to one in-process worker, online. `stateDir`
 * prefixes the worker's own state directory.
 */
export const makeInProcessWorker = (
  options: {
    readonly relayTimeout?: Duration.Input;
    /** Runs before each call the worker's thread engine takes. */
    readonly onThreadCall?: FakeThreadGatewayOptions["onCall"];
    readonly subagentAwaitingApproval?: FakeThreadGatewayOptions["subagentAwaitingApproval"];
    readonly personInCurrentRun?: FakeThreadGatewayOptions["personInCurrentRun"];
    readonly refuseDelete?: FakeThreadGatewayOptions["refuseDelete"];
    /** More checkouts on the worker, beside the board's own repository. */
    readonly extraProjects?: ReadonlyArray<{
      readonly projectId: ProjectId;
      readonly canonicalKey: string;
    }>;
    /** The worker's side of a board's schedule runs; absent, it can't run them. */
    readonly scheduleRuns?: WorkerScheduleRunsShape;
    /** The worker's agent cap: why a new turn can't start now, or null. */
    readonly agentCapRefusal?: () => string | null;
  } = {},
) =>
  Effect.gen(function* () {
    const kit = yield* makeFakeWorkerLayer;
    const threads = yield* makeFakeThreadGateway({
      ...(options.onThreadCall === undefined ? {} : { onCall: options.onThreadCall }),
      ...(options.subagentAwaitingApproval === undefined
        ? {}
        : { subagentAwaitingApproval: options.subagentAwaitingApproval }),
      ...(options.personInCurrentRun === undefined
        ? {}
        : { personInCurrentRun: options.personInCurrentRun }),
      ...(options.refuseDelete === undefined ? {} : { refuseDelete: options.refuseDelete }),
      projects: [
        {
          id: WORKER_PROJECT_ID,
          title: "repo",
          workspaceRoot: WORKER_ROOT,
          deleted: false,
          scripts: [],
          repositoryIdentity: REPOSITORY,
        },
      ],
    });
    const relayStore = yield* makeMemoryBoardRelayStore;
    const workerServices = Layer.mergeAll(
      threads.localLayer,
      relayStore.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3o-worker-" }),
    ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
    // Built once: each build of the config makes a state directory of its own.
    const workerContext = yield* Layer.build(workerServices);
    const relayHost = yield* makeMcpRelayHost(options.relayTimeout).pipe(
      Effect.provide(workerContext),
    );
    const slot = makeWorkerScheduleRunsSlot();
    if (options.scheduleRuns !== undefined) yield* slot.register(options.scheduleRuns);
    const agentCapRefusal = options.agentCapRefusal;
    const host = yield* makeWorkerGatewayHost.pipe(
      Effect.provideService(McpRelayHost, relayHost),
      Effect.provideService(WorkerScheduleRunsSlot, slot),
      agentCapRefusal === undefined
        ? (effect) => effect
        : Effect.provideService(
            BoardWorkerCapacity,
            // Only the agent cap: the rest of capacity is not this harness's concern.
            {
              reserveAgent: () => Effect.sync(agentCapRefusal),
              releaseAgent: () => Effect.void,
            } as unknown as BoardWorkerCapacityShape,
          ),
      Effect.provide(workerContext),
    );
    const workerConfig = yield* ServerConfig.ServerConfig.pipe(Effect.provide(workerContext));
    const worker = yield* kit.fake.add(WORKER_URL, WORKER_ID);
    // The board's own session on the worker, as a real link would carry.
    worker.gateway = hostForSession(host, { sessionId: BOARD_SESSION_ID, boardId: CENTRAL_ID });
    worker.projects = [
      {
        projectId: WORKER_PROJECT_ID,
        title: "repo",
        workspaceRoot: WORKER_ROOT,
        repositoryIdentity: REPOSITORY,
      },
      ...(options.extraProjects ?? []).map(({ projectId, canonicalKey }) => ({
        projectId,
        title: String(projectId),
        workspaceRoot: `/home/worker/${projectId}`,
        repositoryIdentity: { ...REPOSITORY, canonicalKey },
      })),
    ];
    worker.providers = [WORKER_PROVIDER];
    yield* kit.secrets.store.set(workerSecretName(WORKER_ID), encodeWorkerToken("token-1"));
    const connections = yield* makeWorkerConnections.pipe(Effect.provide(kit.layer));
    return {
      kit,
      worker,
      threads,
      relayStore,
      relayHost,
      host,
      connections,
      workerConfig,
      workerStateDir: workerConfig.stateDir,
    };
  });

/**
 * Placement over the in-process worker's live connection: the board's
 * worker summary as `BoardWorkers` would build it, with no setups.
 */
export const placementOver = (connections: WorkerConnectionsShape): BoardPlacementShape => {
  const summary = (runtimes: ReadonlyMap<EnvironmentId, WorkerRuntime>): BoardWorkersState => ({
    defaultWorkerId: BOARD_LOCAL_WORKER_ID,
    workers: [...runtimes].map(([, runtime]) => ({
      ...registeredWorker,
      status: runtime.status,
      snapshot: runtime.snapshot,
    })),
    setups: [],
    joinCodes: [],
  });
  return {
    workers: connections.current.pipe(Effect.map(summary)),
    changes: connections.states.pipe(Stream.drop(1), Stream.map(summary)),
  };
};

/** Resolve once the worker is online — read atomically with subscribing. */
export const waitOnline = (connections: WorkerConnectionsShape) =>
  connections.states.pipe(
    Stream.filter((runtime) => runtime.get(WORKER_ID)?.status.state === "online"),
    Stream.runHead,
  );

/** Bring a dropped worker back: advance the clock through its redial delay
    until it is online. The redial's sleep may not have started yet when this
    begins, so the clock is moved until the connection says so. */
export const redialOnline = (connections: WorkerConnectionsShape) =>
  Effect.raceFirst(
    waitOnline(connections),
    Effect.forever(TestClock.adjust("1 second").pipe(Effect.andThen(Effect.yieldNow))),
  );

/** Resolve once the worker is no longer online. */
export const waitOffline = (connections: WorkerConnectionsShape) =>
  connections.states.pipe(
    Stream.filter((runtime) => runtime.get(WORKER_ID)?.status.state !== "online"),
    Stream.runHead,
  );
