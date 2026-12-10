/**
 * The central server driving an in-process worker's threads, with the signal
 * feed's cursor in a real board database so a resume reads what was persisted.
 */
import {
  BOARD_WORKER_PRESENCE_PROTOCOL,
  BoardCardId,
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type BoardWorkerId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Base64 from "effect/encoding/Base64";

import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { makeThreadGatewayRouter } from "../ThreadGatewayRouter.ts";
import { aliveThread, makeFakeThreadGateway } from "../threadGateway.testkit.ts";
import { UNKNOWN_THREAD_STATE, type ThreadSpawnInput } from "../ThreadGateway.ts";
import { BoardRelayStore, BoardRelayStoreLive } from "./BoardRelayStore.ts";
import {
  CENTRAL_ID,
  makeInProcessWorker,
  redialOnline,
  registeredWorker,
  REPOSITORY,
  waitOffline,
  waitOnline,
  WORKER_ID,
  WORKER_PROJECT_ID,
  WORKER_ROOT,
} from "./distributed.testkit.ts";
import {
  CardFilesNotStaged,
  CENTRAL_PROJECT_MEMO_TTL_MS,
  makeRemoteThreadGateway,
} from "./RemoteThreadGateway.ts";
import { WorkerConnections } from "./WorkerConnections.ts";
import { helloFor } from "./workers.testkit.ts";
import { makeWorkerSignalFeed } from "./WorkerSignalFeed.ts";
import { BoardUsagePricing } from "../ports/BoardUsagePricing.ts";
import {
  BoardUsageRecorder,
  makeBoardUsageRecorder,
  type BoardUsageRecorderShape,
} from "../usage/BoardUsageRecorder.ts";
import { parseRateTable } from "../../usage/usagePricing.ts";
import * as SqlClient from "effect/sql/SqlClient";

const CENTRAL_PROJECT_ID = ProjectId.make("project-1");
const CENTRAL_ROOT = "/home/central/repo";
/** A board project the worker has no checkout of. */
const OTHER_PROJECT_ID = ProjectId.make("project-2");

/** A real board database, for the feed's cursor and the todo cache. */
const centralDatabase = SqlitePersistence.layerMemory.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3o-central-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const spawnInput = (
  threadId: ThreadId,
  extra: Partial<ThreadSpawnInput> = {},
): ThreadSpawnInput => ({
  commandId: CommandId.make(`server:board-spawn:${threadId}`),
  threadId,
  projectId: CENTRAL_PROJECT_ID,
  title: "CARD-1 · Planning",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: CENTRAL_ROOT,
  text: "Plan the card.",
  attachments: [],
  workerId: WORKER_ID,
  ...extra,
});

/** The central server: its own threads, the in-process worker, the feed and
    the router over all of them. */
const setup = (
  links: ReadonlyMap<string, BoardWorkerId> = new Map(),
  worker: Parameters<typeof makeInProcessWorker>[0] = {},
  recorder?: BoardUsageRecorderShape,
  protocolVersion?: number,
) =>
  Effect.gen(function* () {
    const env = yield* makeInProcessWorker(worker);
    if (protocolVersion !== undefined) env.worker.hello = helloFor(WORKER_ID, protocolVersion);
    const central = yield* makeFakeThreadGateway({
      projects: [
        {
          id: CENTRAL_PROJECT_ID,
          title: "repo",
          workspaceRoot: CENTRAL_ROOT,
          deleted: false,
          scripts: [],
          repositoryIdentity: REPOSITORY,
        },
        {
          id: OTHER_PROJECT_ID,
          title: "other",
          workspaceRoot: "/home/central/other",
          deleted: false,
          scripts: [],
          repositoryIdentity: { ...REPOSITORY, canonicalKey: "github.com/acme/other" },
        },
      ],
    });
    yield* env.connections.sync([registeredWorker]);
    yield* waitOnline(env.connections);
    const feed = yield* makeWorkerSignalFeed.pipe(
      Effect.provideService(WorkerConnections, env.connections),
      recorder === undefined
        ? (effect) => effect
        : Effect.provideService(BoardUsageRecorder, recorder),
    );
    const fileSystem = yield* FileSystem.FileSystem;
    const digest = yield* Digest.Digest;
    const router = makeThreadGatewayRouter({
      local: central.gateway,
      feed,
      linkedWorkers: () =>
        Effect.succeed(
          new Map(
            [...links].map(([threadId, workerId]) => [
              ThreadId.make(threadId),
              { workerId, removed: false },
            ]),
          ),
        ),
      remote: (workerId) =>
        makeRemoteThreadGateway({
          workerId,
          connections: env.connections,
          local: central.gateway,
          centralEnvironmentId: CENTRAL_ID,
          fileSystem,
          digest,
        }),
    });
    return { ...env, central, feed, router };
  });

const turnEnded = (threadId: ThreadId, turnRef: string) =>
  ({
    type: "turn-ended",
    threadId,
    turnRef,
  }) as const;

const centralLayer = BoardRelayStoreLive.pipe(Layer.provideMerge(centralDatabase));

/** Each test on a board database of its own: a worker's cursor is durable,
    and one test's must never be the next one's starting point. */
const testRecorder = makeBoardUsageRecorder.pipe(
  Effect.provideService(
    BoardUsagePricing,
    BoardUsagePricing.of({
      currentRates: Effect.succeed({
        table: parseRateTable({
          "gpt-5-codex": { input_cost_per_token: 1e-6, output_cost_per_token: 1e-6 },
        }),
        overrides: new Map(),
      }),
    }),
  ),
);

const inCentral = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.scoped, Effect.provide(centralLayer));

describe("the remote thread gateway", () => {
  it.effect("spawns on the worker in its own checkout and records the board it belongs to", () =>
    inCentral(
      Effect.gen(function* () {
        const { router, threads, relayStore } = yield* setup();
        const threadId = ThreadId.make("thread-spawned");
        yield* router.spawn(spawnInput(threadId));

        const spawn = (yield* threads.calls).find((call) => call.type === "thread.spawn");
        assert.isTrue(spawn?.type === "thread.spawn");
        if (spawn?.type !== "thread.spawn") return;
        assert.strictEqual(spawn.projectId, WORKER_PROJECT_ID);
        assert.strictEqual(spawn.worktreePath, WORKER_ROOT);
        assert.strictEqual(yield* relayStore.store.relayedThreadCentral(threadId), CENTRAL_ID);

        // Read back through the router, in the BOARD's project.
        yield* Ref.update(threads.states, (states) =>
          new Map(states).set(threadId, aliveThread(threadId, { projectId: WORKER_PROJECT_ID })),
        );
        const state = yield* router.threadState(threadId);
        assert.isTrue(state !== null && state !== UNKNOWN_THREAD_STATE);
        if (state === null || state === UNKNOWN_THREAD_STATE) return;
        assert.strictEqual(state.projectId, CENTRAL_PROJECT_ID);
        assert.isTrue(state.alive);
      }),
    ),
  );

  it.effect("remote thread reads walk the central projects once, not once per read", () =>
    inCentral(
      Effect.gen(function* () {
        const { central, connections, threads } = yield* setup();
        let walks = 0;
        const gateway = makeRemoteThreadGateway({
          workerId: WORKER_ID,
          connections,
          local: {
            projects: () => {
              walks += 1;
              return central.gateway.projects();
            },
            project: central.gateway.project,
          },
          centralEnvironmentId: CENTRAL_ID,
          fileSystem: yield* FileSystem.FileSystem,
          digest: yield* Digest.Digest,
        });
        const ids = ["thread-a", "thread-b", "thread-c"].map((id) => ThreadId.make(id));
        yield* Ref.update(threads.states, (states) => {
          const next = new Map(states);
          for (const id of ids) next.set(id, aliveThread(id, { projectId: WORKER_PROJECT_ID }));
          return next;
        });

        for (const id of ids) {
          const state = yield* gateway.threadState(id);
          assert.isTrue(state !== null && state !== UNKNOWN_THREAD_STATE);
          if (state === null || state === UNKNOWN_THREAD_STATE) return;
          assert.strictEqual(state.projectId, CENTRAL_PROJECT_ID);
        }
        assert.strictEqual(walks, 1);

        yield* TestClock.adjust(CENTRAL_PROJECT_MEMO_TTL_MS);
        yield* gateway.threadState(ids[0]!);
        assert.strictEqual(walks, 2);
      }),
    ),
  );

  it.effect("a worker checkout no board project matches costs one walk, not one per read", () =>
    inCentral(
      Effect.gen(function* () {
        const unmatched = [ProjectId.make("worker-x"), ProjectId.make("worker-y")];
        const { central, connections, threads } = yield* setup(new Map(), {
          extraProjects: unmatched.map((projectId) => ({
            projectId,
            canonicalKey: `github.com/acme/${projectId}`,
          })),
        });
        let walks = 0;
        const gateway = makeRemoteThreadGateway({
          workerId: WORKER_ID,
          connections,
          local: {
            projects: () => {
              walks += 1;
              return central.gateway.projects();
            },
            project: central.gateway.project,
          },
          centralEnvironmentId: CENTRAL_ID,
          fileSystem: yield* FileSystem.FileSystem,
          digest: yield* Digest.Digest,
        });
        const ids = unmatched.map((projectId) => ThreadId.make(`thread-${projectId}`));
        yield* Ref.update(threads.states, (states) => {
          const next = new Map(states);
          ids.forEach((id, index) =>
            next.set(id, aliveThread(id, { projectId: unmatched[index]! })),
          );
          return next;
        });

        // Alternating reads: each key's first miss walks once, and neither forgets the other.
        for (const _ of [1, 2, 3]) {
          for (const [index, id] of ids.entries()) {
            const state = yield* gateway.threadState(id);
            assert.isTrue(state !== null && state !== UNKNOWN_THREAD_STATE);
            if (state === null || state === UNKNOWN_THREAD_STATE) return;
            assert.strictEqual(state.projectId, unmatched[index]);
          }
        }
        assert.strictEqual(walks, 2);
      }),
    ),
  );

  it.effect("a deleted board project never claims a worker checkout", () =>
    inCentral(
      Effect.gen(function* () {
        const { central, connections, threads } = yield* setup();
        const deletedTwin = {
          id: ProjectId.make("project-deleted"),
          title: "repo (old)",
          workspaceRoot: "/home/central/old",
          deleted: true,
          scripts: [],
        };
        const gateway = makeRemoteThreadGateway({
          workerId: WORKER_ID,
          connections,
          local: {
            projects: () =>
              central.gateway.projects().pipe(Effect.map((all) => [deletedTwin, ...all])),
            project: (projectId) =>
              projectId === deletedTwin.id
                ? Effect.succeed({ ...deletedTwin, repositoryIdentity: REPOSITORY })
                : central.gateway.project(projectId),
          },
          centralEnvironmentId: CENTRAL_ID,
          fileSystem: yield* FileSystem.FileSystem,
          digest: yield* Digest.Digest,
        });
        const threadId = ThreadId.make("thread-twin");
        yield* Ref.update(threads.states, (states) =>
          new Map(states).set(threadId, aliveThread(threadId, { projectId: WORKER_PROJECT_ID })),
        );
        const state = yield* gateway.threadState(threadId);
        assert.isTrue(state !== null && state !== UNKNOWN_THREAD_STATE);
        if (state === null || state === UNKNOWN_THREAD_STATE) return;
        assert.strictEqual(state.projectId, CENTRAL_PROJECT_ID);
      }),
    ),
  );

  it.effect("refuses a spawn for a project the worker has no checkout of", () =>
    inCentral(
      Effect.gen(function* () {
        const { router, threads } = yield* setup();
        const error = yield* Effect.flip(
          router.spawn(
            spawnInput(ThreadId.make("thread-nowhere"), { projectId: OTHER_PROJECT_ID }),
          ),
        );
        assert.strictEqual(error._tag, "ThreadCommandRefusedError");
        assert.isEmpty(yield* threads.calls);
      }),
    ),
  );

  it.effect("a worker's signals arrive with their position, and the cursor moves with them", () =>
    inCentral(
      Effect.gen(function* () {
        const { router, threads, feed } = yield* setup();
        const signals = yield* feed.subscribeSignals;
        const threadId = ThreadId.make("thread-signals");
        yield* router.spawn(spawnInput(threadId));
        yield* threads.emit(turnEnded(threadId, "run-1"));

        const first = yield* Stream.runHead(signals);
        assert.deepStrictEqual(Option.getOrThrow(first), {
          workerId: WORKER_ID,
          signal: turnEnded(threadId, "run-1"),
        });
        const store = yield* BoardRelayStore;
        assert.strictEqual(yield* store.signalCursor(WORKER_ID), 1);
      }),
    ),
  );

  it.effect(
    "a worker's finished turn is priced here, beside the cursor, and never reaches the supervisor",
    () =>
      inCentral(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const recorder = yield* testRecorder;
          const threadId = ThreadId.make("thread-usage");
          const cardId = BoardCardId.make("card-usage");
          yield* sql`
          INSERT INTO board_card_thread_links (thread_id, card_id, role, linked_at, worker_id)
          VALUES (${threadId}, ${cardId}, ${"review@1"}, ${"2026-01-01T00:00:00.000Z"}, ${WORKER_ID})`;
          const { threads, feed } = yield* setup(new Map(), {}, recorder);
          const changes = yield* recorder.subscribeChanges;
          const signals = yield* feed.subscribeSignals;
          yield* threads.emit({
            type: "usage-recorded",
            threadId,
            providerTurnId: "turn-1",
            driver: "codex",
            model: "gpt-5-codex",
            delegationChain: [],
            usage: { usageStatus: "complete", inputTokens: 1_000_000, outputTokens: 500_000 },
          });
          yield* threads.emit(turnEnded(threadId, "run-1"));

          assert.strictEqual(Option.getOrThrow(yield* Stream.runHead(changes)), cardId);
          const rows = yield* sql<{ readonly micro: number; readonly step: string }>`
          SELECT cost_micro_usd AS micro, step_id AS step FROM board_card_usage
          WHERE card_id = ${cardId}`;
          assert.deepStrictEqual(rows, [{ micro: 1_500_000, step: "review@1" }]);
          // The supervisor hears the turn end, and never the usage before it.
          assert.strictEqual(
            Option.getOrThrow(yield* Stream.runHead(signals)).signal.type,
            "turn-ended",
          );
          const store = yield* BoardRelayStore;
          assert.strictEqual(yield* store.signalCursor(WORKER_ID), 2);
        }),
      ),
  );

  it.effect("after a dropped connection, the missed signals arrive once, from the cursor", () =>
    inCentral(
      Effect.gen(function* () {
        const { router, threads, feed, kit, worker, connections } = yield* setup();
        const signals = yield* feed.subscribeSignals;
        const threadId = ThreadId.make("thread-resume");
        yield* router.spawn(spawnInput(threadId));
        yield* threads.emit(turnEnded(threadId, "run-1"));
        const delivered: Array<string> = [];
        const collect = (count: number) =>
          signals.pipe(
            Stream.take(count),
            Stream.runForEach((tagged) =>
              Effect.sync(() => {
                if (tagged.signal.type === "turn-ended")
                  delivered.push(tagged.signal.turnRef ?? "");
              }),
            ),
          );
        yield* collect(1);

        // The link drops; two turns end while the board cannot see them.
        yield* kit.fake.drop(worker);
        yield* waitOffline(connections);
        yield* threads.emit(turnEnded(threadId, "run-2"));
        yield* threads.emit(turnEnded(threadId, "run-3"));

        // Redialed: the feed resumes after run-1, and a later turn follows.
        yield* redialOnline(connections);
        yield* collect(2);
        yield* threads.emit(turnEnded(threadId, "run-4"));
        yield* collect(1);
        assert.deepStrictEqual(delivered, ["run-1", "run-2", "run-3", "run-4"]);
        const store = yield* BoardRelayStore;
        assert.strictEqual(yield* store.signalCursor(WORKER_ID), 4);
      }),
    ),
  );

  it.effect("a thread on an unreachable worker is unknown, never gone", () =>
    inCentral(
      Effect.gen(function* () {
        const { router, kit, worker, connections } = yield* setup();
        const threadId = ThreadId.make("thread-offline");
        yield* router.spawn(spawnInput(threadId));
        worker.mode = "unreachable";
        yield* kit.fake.drop(worker);
        yield* waitOffline(connections);

        assert.strictEqual(yield* router.threadState(threadId), UNKNOWN_THREAD_STATE);
        // A command is a typed failure naming the worker, not a refusal.
        const error = yield* Effect.flip(
          router.interrupt({ commandId: CommandId.make("server:board-x:1"), threadId }),
        );
        assert.strictEqual(error._tag, "ThreadCommandFailedError");
        assert.strictEqual(
          (error.cause as { readonly _tag?: string } | undefined)?._tag,
          "WorkerUnavailable",
        );
      }),
    ),
  );

  it.effect("asks the worker whether a subagent awaits approval, and reads silence as no", () =>
    inCentral(
      Effect.gen(function* () {
        const held = ThreadId.make("thread-held");
        const free = ThreadId.make("thread-free");
        const { router, kit, worker, connections } = yield* setup(
          new Map<string, BoardWorkerId>([
            [held, WORKER_ID],
            [free, WORKER_ID],
          ]),
          { subagentAwaitingApproval: (threadId) => threadId === held },
        );
        assert.isTrue(yield* router.subagentAwaitingApproval(held));
        assert.isFalse(yield* router.subagentAwaitingApproval(free));

        // A worker that cannot answer must not hold a step forever.
        worker.mode = "unreachable";
        yield* kit.fake.drop(worker);
        yield* waitOffline(connections);
        assert.isFalse(yield* router.subagentAwaitingApproval(held));
      }),
    ),
  );

  it.effect(
    "asks the worker whether a person took part in a run, and reads silence as unknown",
    () =>
      inCentral(
        Effect.gen(function* () {
          const asked = ThreadId.make("thread-asked");
          const alone = ThreadId.make("thread-alone");
          const { router, kit, worker, connections } = yield* setup(
            new Map<string, BoardWorkerId>([
              [asked, WORKER_ID],
              [alone, WORKER_ID],
            ]),
            { personInCurrentRun: (threadId) => (threadId === asked ? "yes" : "no") },
          );
          assert.strictEqual(yield* router.personInCurrentRun(asked), "yes");
          assert.strictEqual(yield* router.personInCurrentRun(alone), "no");

          // T3O-155: a worker that can't answer never turns away a person who asked.
          worker.mode = "unreachable";
          yield* kit.fake.drop(worker);
          yield* waitOffline(connections);
          assert.strictEqual(yield* router.personInCurrentRun(alone), "unknown");
        }),
      ),
  );

  it.effect("never asks a worker below the presence protocol, and reads unknown", () =>
    inCentral(
      Effect.gen(function* () {
        const asked = ThreadId.make("thread-asked-old");
        let calls = 0;
        const { router } = yield* setup(
          new Map<string, BoardWorkerId>([[asked, WORKER_ID]]),
          {
            personInCurrentRun: () => {
              calls += 1;
              return "yes";
            },
          },
          undefined,
          BOARD_WORKER_PRESENCE_PROTOCOL - 1,
        );
        assert.strictEqual(yield* router.personInCurrentRun(asked), "unknown");
        assert.strictEqual(calls, 0);
      }),
    ),
  );

  it.effect("routes each thread to the worker its link names", () =>
    inCentral(
      Effect.gen(function* () {
        const localThread = ThreadId.make("thread-local");
        const remoteThread = ThreadId.make("thread-on-w1");
        const unlinked = ThreadId.make("thread-unlinked");
        const { router, central, threads } = yield* setup(
          new Map<string, BoardWorkerId>([
            [localThread, "local"],
            [remoteThread, WORKER_ID],
          ]),
        );
        const interrupt = (threadId: ThreadId) =>
          router.interrupt({ commandId: CommandId.make(`server:board-x:${threadId}`), threadId });
        yield* interrupt(localThread);
        yield* interrupt(remoteThread);
        yield* interrupt(unlinked);

        const targets = (
          calls: ReadonlyArray<{ readonly type: string; readonly threadId?: ThreadId }>,
        ) => calls.filter((call) => call.type === "thread.interrupt").map((call) => call.threadId);
        assert.deepStrictEqual(targets(yield* central.calls), [localThread, unlinked]);
        assert.deepStrictEqual(targets(yield* threads.calls), [remoteThread]);
      }),
    ),
  );

  it.effect("copies a card's files onto the worker before the thread starts", () =>
    inCentral(
      Effect.gen(function* () {
        const { router, workerStateDir } = yield* setup();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const source = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(path.join(source, "brief.md"), "# The brief");
        const cardId = BoardCardId.make("card-staged");
        yield* router.spawn(
          spawnInput(ThreadId.make("thread-staged"), {
            stageAttachments: {
              cardId,
              files: [{ name: "brief.md", path: path.join(source, "brief.md") }],
            },
          }),
        );
        const staged = path.join(workerStateDir, "board", "attachments", cardId, "brief.md");
        assert.strictEqual(yield* fs.readFileString(staged), "# The brief");
      }),
    ),
  );

  it.effect("a card's files failing to stage is told apart from a spawn that may have run", () =>
    inCentral(
      Effect.gen(function* () {
        const { router, threads } = yield* setup();
        const failure = yield* router
          .spawn(
            spawnInput(ThreadId.make("thread-unstaged"), {
              stageAttachments: {
                cardId: BoardCardId.make("card-unstaged"),
                files: [{ name: "brief.md", path: "/nonexistent/brief.md" }],
              },
            }),
          )
          .pipe(Effect.flip);
        assert.strictEqual(failure._tag, "ThreadCommandFailedError");
        assert.instanceOf(
          failure._tag === "ThreadCommandFailedError" ? failure.cause : undefined,
          CardFilesNotStaged,
        );
        // Nothing was sent to the worker.
        assert.isFalse((yield* threads.calls).some((call) => call.type === "thread.spawn"));
      }),
    ),
  );

  it.effect("staging sends only what changed, and drops what the card no longer has", () =>
    inCentral(
      Effect.gen(function* () {
        const { host, workerStateDir } = yield* setup();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const digest = yield* Digest.Digest;
        const hash = (text: string) =>
          digest.digestHex(Digest.sha256, new TextEncoder().encode(text));
        const file = (name: string, text: string, withContent: boolean) =>
          hash(text).pipe(
            Effect.map((sha256) => ({
              name,
              sha256,
              ...(withContent ? { contentBase64: Base64.encode(text) } : {}),
            })),
          );
        const cardId = "card-hashes";

        const asked = yield* host.stageAttachments({
          cardId,
          files: [yield* file("a.txt", "A", false), yield* file("b.txt", "B", false)],
        });
        assert.deepStrictEqual(asked.needed, ["a.txt", "b.txt"]);
        const sent = yield* host.stageAttachments({
          cardId,
          files: [yield* file("a.txt", "A", true), yield* file("b.txt", "B", true)],
        });
        assert.strictEqual(sent.written, 2);

        // Unchanged: nothing needed. Changed: only that one. Gone: removed.
        const again = yield* host.stageAttachments({
          cardId,
          files: [yield* file("a.txt", "A", false), yield* file("b.txt", "B2", false)],
        });
        assert.deepStrictEqual(again.needed, ["b.txt"]);
        yield* host.stageAttachments({ cardId, files: [yield* file("a.txt", "A", false)] });
        const dir = path.join(workerStateDir, "board", "attachments", cardId);
        assert.deepStrictEqual(yield* fs.readDirectory(dir), ["a.txt"]);
      }),
    ),
  );
});
