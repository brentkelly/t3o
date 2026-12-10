/**
 * The central server's line to one worker. `WorkerRpc` stays a narrow typed slice
 * of the worker's RPC, never the whole `WsRpcGroup` client, so a test transport
 * fakes exactly what the board relies on. The socket never retries: reconnecting
 * is `WorkerConnections`' job.
 */
import {
  BOARD_WORKER_GATEWAY_WS_METHODS,
  BOARD_WORKER_WS_METHODS,
  type BoardGatewayCall,
  type BoardWorkerGatewayError,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  WS_METHODS,
  WsRpcGroup,
  BOARD_WORKER_GIT_CALL_WS_METHODS,
  type BoardWorkerGitMethod,
  type BoardWorkerGitPayload,
  type BoardWorkerGitSuccess,
  type BoardWorkerHello,
  type BoardWorkerProjects,
  type BoardWorkerProviders,
  type BoardWorkerRenewal,
  type BoardWorkerMintUserSessionInput,
  type BoardWorkerUserSession,
  type ProjectCloneListEvent,
  type ProjectCloneStartInput,
  type ProjectCloneStartResult,
  type ProjectId,
} from "@t3tools/contracts";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

import { decodeGitSuccess, encodeGitPayload } from "../workspace/gitWire.ts";
import { decodeGatewayCallResult, type WorkerGatewayRpc } from "./gatewayWire.ts";

/** A worker RPC failed: refused, or the connection went. `unsupported` is a
    worker that does not have the call at all — an upstream server, or a T3o
    too old for it — rather than one that failed to answer. */
export class WorkerRpcError extends Schema.TaggedError<WorkerRpcError>()("WorkerRpcError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
  unsupported: Schema.optionalKey(Schema.Boolean),
}) {}

/** Why a dial failed. `unauthorized` is the worker refusing the board's
    session — revoked on its side, or the worker was reset. */
export class WorkerConnectError extends Schema.TaggedError<WorkerConnectError>()(
  "WorkerConnectError",
  { reason: Schema.Literals(["unreachable", "unauthorized"]), message: Schema.String },
) {}

/** The slice of a worker's RPC the board uses. */
export interface WorkerRpc {
  readonly hello: Effect.Effect<BoardWorkerHello, WorkerRpcError>;
  readonly projects: Effect.Effect<BoardWorkerProjects, WorkerRpcError>;
  readonly providers: Effect.Effect<BoardWorkerProviders, WorkerRpcError>;
  /** Revoke the calling session on the worker (a renewal's predecessor). */
  readonly release: Effect.Effect<void, WorkerRpcError>;
  /** Revoke every session this board holds on the worker, its users' too (Remove). */
  readonly releaseAll: Effect.Effect<void, WorkerRpcError>;
  /** A successor to the calling session, before it expires. */
  readonly renew: Effect.Effect<BoardWorkerRenewal, WorkerRpcError>;
  /** A session on the worker for one board user (T3O-84). */
  readonly mintUserSession: (
    input: BoardWorkerMintUserSessionInput,
  ) => Effect.Effect<BoardWorkerUserSession, WorkerRpcError>;
  /** Revoke the worker sessions minted for these board sessions. */
  readonly revokeUserSessions: (
    boardSessionIds: ReadonlyArray<string>,
  ) => Effect.Effect<number, WorkerRpcError>;
  readonly startProjectClone: (
    input: ProjectCloneStartInput,
  ) => Effect.Effect<ProjectCloneStartResult, WorkerRpcError>;
  readonly retryProjectClone: (projectId: ProjectId) => Effect.Effect<boolean, WorkerRpcError>;
  /** Every tracked clone on the worker, once now and again on each change. */
  readonly projectClones: Stream.Stream<ProjectCloneListEvent, WorkerRpcError>;
  /** The worker's own threads, its signals, the MCP relay and attachment
      staging. */
  readonly gateway: WorkerGatewayRpc;
  /** One named board git or forge operation, run on the worker.
      A refusal carries the worker's `BoardWorkerGitError` as its `cause`. */
  readonly git: <Method extends BoardWorkerGitMethod>(
    method: Method,
    payload: BoardWorkerGitPayload<Method>,
  ) => Effect.Effect<BoardWorkerGitSuccess<Method>, WorkerRpcError>;
}

export interface WorkerLink {
  readonly rpc: WorkerRpc;
  /** Completes when the connection drops. */
  readonly closed: Effect.Effect<void>;
}

export interface WorkerTransportShape {
  /** Dial a worker. The link lives as long as the scope. */
  readonly connect: (input: {
    readonly url: string;
    readonly accessToken: string;
  }) => Effect.Effect<WorkerLink, WorkerConnectError, Scope.Scope>;
}

export class WorkerTransport extends Context.Service<WorkerTransport, WorkerTransportShape>()(
  "t3/board/workers/WorkerTransport",
) {}

/** How long the socket may take to open, and how long without a frame before
    a worker counts as gone — client-runtime's own budgets. */
const SOCKET_OPEN_TIMEOUT = "10 seconds";
const PING_TIMEOUT = "15 seconds";
const TICKET_TIMEOUT = "10 seconds";

const TicketResponse = Schema.Struct({ ticket: Schema.String });
const decodeTicket = Schema.decodeUnknownEffect(TicketResponse);

/** A path under the worker's base URL, keeping any path prefix it has — the
    same joining the HTTP calls in `workerCredential.ts` use. */
const workerPath = (url: string, path: string): URL => new URL(`${url.replace(/\/+$/, "")}${path}`);

const toWsUrl = (url: string, ticket: string): string => {
  const next = workerPath(url, "/ws");
  next.protocol = next.protocol === "https:" ? "wss:" : "ws:";
  next.searchParams.set("wsTicket", ticket);
  next.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  return next.toString();
};

const requestTicket = Effect.fn("WorkerTransport.requestTicket")(function* (
  url: string,
  accessToken: string,
) {
  const unreachable = new WorkerConnectError({
    reason: "unreachable",
    message: `Couldn't reach ${url}.`,
  });
  const http = yield* HttpClient.HttpClient;
  const response = yield* http
    .execute(
      HttpClientRequest.post(workerPath(url, "/api/auth/websocket-ticket").toString()).pipe(
        HttpClientRequest.bearerToken(accessToken),
      ),
    )
    .pipe(
      Effect.timeout(TICKET_TIMEOUT),
      Effect.mapError(() => unreachable),
    );
  if (response.status === 401 || response.status === 403) {
    return yield* new WorkerConnectError({
      reason: "unauthorized",
      message: "The worker no longer accepts this board's session.",
    });
  }
  if (response.status !== 200) return yield* unreachable;
  const body = yield* response.json.pipe(Effect.mapError(() => unreachable));
  const decoded = yield* decodeTicket(body).pipe(Effect.mapError(() => unreachable));
  return decoded.ticket;
});

/** One worker call, its failures typed. A server answers a call it does not
    have with a defect, not an error, so that is caught and named too. */
const call = <A, E>(effect: Effect.Effect<A, E>, message: string) =>
  effect.pipe(
    Effect.mapError((cause) => new WorkerRpcError({ message, cause })),
    Effect.catchDefect((cause) =>
      Effect.fail(
        new WorkerRpcError({
          message: "The worker doesn't support this board call.",
          cause,
          unsupported: true,
        }),
      ),
    ),
  );

/** The live transport: a real socket and `RpcClient` over `WsRpcGroup`. */
export const WorkerTransportLive = Layer.effect(
  WorkerTransport,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    return {
      connect: (input) =>
        connectWorker(input).pipe(Effect.provideService(HttpClient.HttpClient, http)),
    } satisfies WorkerTransportShape;
  }),
);

const connectWorker = Effect.fn("WorkerTransport.connect")(function* ({
  url,
  accessToken,
}: {
  readonly url: string;
  readonly accessToken: string;
}) {
  const ticket = yield* requestTicket(url, accessToken);
  const connected = yield* Deferred.make<void>();
  const disconnected = yield* Deferred.make<void>();
  const hooks = RpcClient.ConnectionHooks.of({
    onConnect: Deferred.succeed(connected, undefined).pipe(Effect.asVoid),
    onDisconnect: Deferred.succeed(disconnected, undefined).pipe(Effect.asVoid),
  });
  const layerProtocol = Layer.effect(
    RpcClient.Protocol,
    RpcClient.makeProtocolSocket({
      pingTimeout: PING_TIMEOUT,
      retryTransientErrors: false,
      retryPolicy: Schedule.recurs(0),
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Socket.layerWebSocket(toWsUrl(url, ticket), { openTimeout: SOCKET_OPEN_TIMEOUT }).pipe(
          Layer.provide(NodeSocket.layerWebSocketConstructor),
        ),
        RpcSerialization.layerJson,
        Layer.succeed(RpcClient.ConnectionHooks, hooks),
      ),
    ),
  );
  const context = yield* Layer.build(layerProtocol);
  const client = yield* RpcClient.make(WsRpcGroup).pipe(Effect.provide(context));
  // The socket opens lazily; ask for the handshake's first frame by waiting
  // for whichever comes first.
  const opened = yield* Effect.raceFirst(
    Deferred.await(connected).pipe(Effect.as(true)),
    Deferred.await(disconnected).pipe(Effect.as(false)),
  );
  if (!opened) {
    return yield* new WorkerConnectError({
      reason: "unreachable",
      message: `Couldn't open a connection to ${url}.`,
    });
  }
  const rpc: WorkerRpc = {
    hello: call(
      client[BOARD_WORKER_WS_METHODS.hello]({}),
      "The worker didn't answer the board's handshake.",
    ),
    projects: call(
      client[BOARD_WORKER_WS_METHODS.projects]({}),
      "The worker didn't list its projects.",
    ),
    providers: call(
      client[BOARD_WORKER_WS_METHODS.providers]({}),
      "The worker didn't list its providers.",
    ),
    release: call(
      client[BOARD_WORKER_WS_METHODS.release]({}),
      "The worker didn't release the board's session.",
    ),
    releaseAll: call(
      client[BOARD_WORKER_WS_METHODS.release]({ all: true }),
      "The worker didn't release the board's sessions.",
    ),
    renew: call(
      client[BOARD_WORKER_WS_METHODS.renew]({}),
      "The worker didn't renew the board's session.",
    ),
    mintUserSession: (input) =>
      call(
        client[BOARD_WORKER_WS_METHODS.mintUserSession](input),
        "The worker didn't issue a session for this thread view.",
      ),
    revokeUserSessions: (boardSessionIds) =>
      call(
        client[BOARD_WORKER_WS_METHODS.revokeUserSessions]({ boardSessionIds }).pipe(
          Effect.map((result) => result.revoked),
        ),
        "The worker didn't revoke the board user's sessions.",
      ),
    startProjectClone: (input) =>
      call(client[WS_METHODS.projectCloneStart](input), "The worker couldn't start the clone."),
    retryProjectClone: (projectId) =>
      call(
        client[WS_METHODS.projectCloneRetry]({ projectId }).pipe(
          Effect.map((result) => result.applied),
        ),
        "The worker couldn't retry the clone.",
      ),
    gateway: makeLiveGatewayRpc(client),
    git: (method, payload) =>
      call(
        encodeGitPayload(method, payload).pipe(
          Effect.flatMap((encoded) =>
            client[BOARD_WORKER_GIT_CALL_WS_METHODS.call]({ method, payload: encoded }),
          ),
          Effect.flatMap((answer) => decodeGitSuccess(method, answer)),
        ),
        "The worker couldn't run the board's git operation.",
      ),
    projectClones: client[WS_METHODS.subscribeProjectClones]({}).pipe(
      Stream.mapError(
        (cause) =>
          new WorkerRpcError({ message: "The worker's clone progress stream ended.", cause }),
      ),
    ),
  };
  return { rpc, closed: Deferred.await(disconnected) };
});

/** The gateway half of a live worker client. */
const makeLiveGatewayRpc = (
  client: RpcClient.FromGroup<typeof WsRpcGroup, RpcClientError.RpcClientError>,
): WorkerGatewayRpc => {
  const M = BOARD_WORKER_GATEWAY_WS_METHODS;
  const wire = <A, E>(effect: Effect.Effect<A, E>, message: string) =>
    effect.pipe(
      Effect.mapError((cause) =>
        Predicate.isTagged(cause, "BoardWorkerGatewayError")
          ? (cause as unknown as BoardWorkerGatewayError)
          : new WorkerRpcError({ message, cause }),
      ),
      Effect.catchDefect((cause) =>
        Effect.fail(
          new WorkerRpcError({
            message: "The worker doesn't support this board call.",
            cause,
            unsupported: true,
          }),
        ),
      ),
    );
  const wireStream = <A, E>(stream: Stream.Stream<A, E>, message: string) =>
    stream.pipe(
      Stream.mapError((cause) =>
        Predicate.isTagged(cause, "BoardWorkerGatewayError")
          ? (cause as unknown as BoardWorkerGatewayError)
          : new WorkerRpcError({ message, cause }),
      ),
    );
  const call = <T extends BoardGatewayCall["_tag"]>(
    request: Extract<BoardGatewayCall, { readonly _tag: T }>,
  ) =>
    wire(
      client[M.call](request).pipe(
        Effect.flatMap((encoded) => decodeGatewayCallResult(request._tag as T, encoded)),
      ),
      `The worker didn't answer '${request._tag}'.`,
    );
  return {
    spawn: (input) => call({ _tag: "spawn", input }).pipe(Effect.asVoid),
    send: (input) => call({ _tag: "send", input }).pipe(Effect.asVoid),
    interrupt: (input) => call({ _tag: "interrupt", input }).pipe(Effect.asVoid),
    stopSession: (input) => call({ _tag: "stopSession", input }).pipe(Effect.asVoid),
    settle: (input) => call({ _tag: "settle", input }).pipe(Effect.asVoid),
    delete: (input) => call({ _tag: "delete", input }).pipe(Effect.asVoid),
    armLimitRecovery: (input) => call({ _tag: "armLimitRecovery", input }),
    answerPendingInput: (input) => call({ _tag: "answerPendingInput", input }),
    linkPullRequest: (input) => call({ _tag: "linkPullRequest", input }).pipe(Effect.asVoid),
    unlinkPullRequest: (input) => call({ _tag: "unlinkPullRequest", input }).pipe(Effect.asVoid),
    threadState: (threadId) => call({ _tag: "threadState", threadId }),
    threadRecords: (threadIds) => call({ _tag: "threadRecords", threadIds }),
    threadsInWorktree: (worktreePath) => call({ _tag: "threadsInWorktree", worktreePath }),
    latestAssistantMessage: (threadId) => call({ _tag: "latestAssistantMessage", threadId }),
    lastSignalAt: (threadId) => call({ _tag: "lastSignalAt", threadId }),
    pendingTurnStartAt: (threadId) => call({ _tag: "pendingTurnStartAt", threadId }),
    subagentAwaitingApproval: (threadId) => call({ _tag: "subagentAwaitingApproval", threadId }),
    personInCurrentRun: (threadId) => call({ _tag: "personInCurrentRun", threadId }),
    projects: call({ _tag: "projects" }),
    project: (projectId) => call({ _tag: "project", projectId }),
    todoLogHead: call({ _tag: "todoLogHead" }),
    subscribeSignals: (afterSequence, withUsage) =>
      wireStream(
        client[M.subscribeSignals]({
          afterSequence,
          ...(withUsage === true ? { withUsage } : {}),
        }),
        "The worker's signal stream ended.",
      ),
    readTodoLog: (after, upTo) =>
      wireStream(client[M.readTodoLog]({ after, upTo }), "The worker's todo log read failed."),
    subscribeTodoLog: wireStream(
      client[M.subscribeTodoLog]({}),
      "The worker's todo log stream ended.",
    ),
    subscribeMcpRelay: (centralEnvironmentId) =>
      wireStream(
        client[M.subscribeMcpRelay]({ centralEnvironmentId }),
        "The worker's relay stream ended.",
      ),
    mcpRelayRespond: (response) =>
      wire(client[M.mcpRelayRespond](response), "The worker didn't take the board's answer."),
    stageAttachments: (input) =>
      wire(client[M.stageAttachments](input), "The worker couldn't stage the card's files."),
    inspectShareableFiles: (input) =>
      wire(client[M.inspectShareableFiles](input), "The worker couldn't inspect the plan's files."),
    readShareableFile: (input) =>
      wire(client[M.readShareableFile](input), "The worker couldn't read the plan's file."),
    runCi: (input) => wireStream(client[M.runCi](input), "The worker's CI run ended early."),
    readCiLog: (input) =>
      wireStream(client[M.readCiLog](input), "The worker's CI log read failed."),
    claimCapacity: (input) => call({ _tag: "claimCapacity", input }),
    hold: (input) => call({ _tag: "hold", input }),
    releaseHold: (cardId) => call({ _tag: "releaseHold", cardId }).pipe(Effect.asVoid),
    syncCards: (input) => call({ _tag: "syncCards", input }),
    subscribeCapacity: wireStream(
      client[M.subscribeCapacity]({}),
      "The worker's capacity stream ended.",
    ),
    runSetup: (input) =>
      wireStream(client[M.runSetup](input), "The worker's setup stream ended early."),
    setupState: (worktreePath) => call({ _tag: "setupState", worktreePath }),
    cancelSetup: (worktreePath) => call({ _tag: "cancelSetup", worktreePath }).pipe(Effect.asVoid),
    readSetupLog: (worktreePath) => call({ _tag: "readSetupLog", worktreePath }),
    checkReadiness: (input) => call({ _tag: "checkReadiness", input }),
    readinessOutput: (repositoryKey, path) =>
      call({ _tag: "readinessOutput", repositoryKey, path }),
    actuals: (input) => call({ _tag: "actuals", input }),
    launchScheduleRun: (input) => call({ _tag: "launchScheduleRun", input }),
    pruneScheduleRuns: (input) => call({ _tag: "pruneScheduleRuns", input }),
    refreshAccounts: () => call({ _tag: "refreshAccounts" }),
  };
};
