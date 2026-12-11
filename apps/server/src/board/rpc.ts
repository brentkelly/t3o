/**
 * Board RPC handlers, spread into upstream's ws.ts handler object. Upstream's
 * `RpcScopeAuthorization` already checks `BOARD_RPC_SCOPES`; the handlers re-check the
 * same session as a second line, with the same `EnvironmentAuthorizationError` shape.
 */
import {
  EMPTY_BOARD_STATE,
  type BoardCardCreateCommand,
  BOARD_RPC_SCOPES,
  BOARD_WS_METHODS,
  BoardDispatchCommandError,
  BoardSnapshotError,
  BoardSubscribeCardError,
  EnvironmentAuthorizationError,
  BoardCardAttachmentError,
  BoardCardAttachmentId,
  CommandId,
  type BoardAttachCardFileInput,
  type BoardDetachCardFileInput,
  type BoardCardDetail,
  type BoardCardDetailStreamItem,
  type BoardCardId,
  type BoardCardPullRequestActionInput,
  type BoardCiActionInput,
  type BoardCiSkipStepInput,
  type BoardReadCiLogInput,
  type BoardRequestReviewRoundInput,
  type BoardCardWorkerMoveAnswer,
  type BoardCardWorkerMoveRequest,
  // T3o: the refresh's own payload.
  type BoardRefreshCardPullRequestInput,
  type BoardLinkCardPullRequestInput,
  type BoardClientCommand,
  type BoardSubscribeBoardInput,
  type BoardSubscribeCardInput,
  // T3o: project config RPCs.
  type BoardProjectConfigInput,
  type BoardProjectImportCandidatesInput,
  type BoardProjectImportInput,
  type BoardProjectExportInput,
  type BoardSettingsClientCommand,
  // T3o: t3o.json schedules (T3O-117).
  AuthOrchestrationOperateScope,
  BOARD_SCHEDULE_WS_METHODS,
  BoardScheduleError,
  type BoardScheduleListInput,
  type BoardScheduleRef,
  type BoardScheduleRetryInput,
  type BoardScheduleSetMachineInput,
  OrchestrationClientOrigin,
  type ProjectId,
  type BoardWorkerId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { withPlanReviewCreationDefaults } from "./planReview.ts";
import { parseCardPullRequestText } from "./cardPullRequestTarget.ts";
import { guardBoardHandlers } from "./tunnel/boardSubjectGuard.ts";
import {
  BoardAttachmentClaimError,
  claimBoardCardAttachment,
  deleteBoardCardAttachmentFile,
} from "./attachments.ts";
import {
  BOARD_HUMAN_ACTOR_FALLBACK_NAME,
  boardHumanActor,
  stampBoardActivityActor,
} from "./activityActors.ts";
import { BoardEngine, type BoardEngineShape } from "./BoardEngine.ts";
import { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import { boardProjectTokenStatus } from "./projectTokenStatus.ts";
import {
  make as makeBoardProjectConfigService,
  type BoardProjectConfigServiceShape,
} from "./projectConfig/BoardProjectConfigService.ts";
import { BoardQueries } from "./BoardQueries.ts";
import { BoardSchedules, type BoardSchedulesShape } from "./schedules/BoardSchedules.ts";
import { boardCardDetailWakes } from "./cardDetailRelations.ts";
import type { BoardQueriesShape } from "./projection.ts";
import { subscribeBoard } from "./boardSubscription.ts";
import { BoardThreadTail } from "./boardThreadTail.ts";
import { ThreadGateway, type ThreadGatewayShape } from "./ThreadGateway.ts";
import type { BoardCommand } from "./decider.ts";
import type { SupervisorReactorShape } from "./supervisorReactor.ts";
import { BoardCardMover, type BoardCardMoverShape } from "./workers/BoardCardMove.ts";
import { readBoardCiLog, type BoardCiLogDeps } from "./ci/ciLog.ts";
import { WorkerConnections } from "./workers/WorkerConnections.ts";
import { BoardUsageRecorder } from "./usage/BoardUsageRecorder.ts";
import { BoardWorkers } from "./workers/BoardWorkers.ts";
import { workerGatewayRpcHandlers } from "./workers/workerGatewayRpc.ts";
import { boardWorkerRpcHandlers } from "./workers/workerRpc.ts";
import { BoardWorkspaces, type BoardWorkspacesShape } from "./workspace/BoardWorkspace.ts";
import { BoardWorkerCapacity } from "./capacity/BoardWorkerCapacity.ts";
import { BoardCapacityClient } from "./capacity/BoardCapacityClient.ts";
import { boardPinRefusal } from "./capacity/boardCapacityRpc.ts";
import { boardWorkerGitCallRpcHandlers } from "./workspace/workerGitRpc.ts";

export interface BoardRpcHandlerDeps {
  readonly currentSession: AuthenticatedSession;
  /** The supervisor reactor performs the card→PR actions: it owns the forge
      gateway and the step machinery a conflict fix needs. */
  readonly boardSupervisor: SupervisorReactorShape;
  /** The connecting client's self-description (ws.ts `readClientAnalyticsProps`). Its
      surface and app version are stamped on every board event its commands make. */
  readonly clientAnalyticsProps: Readonly<Record<string, unknown>>;
}

const decodeClientOrigin = Schema.decodeUnknownOption(OrchestrationClientOrigin);
const isBoardAttachmentClaimError = Schema.is(BoardAttachmentClaimError);

/**
 * The origin a client's board commands carry: its surface and app version, each kept only
 * when valid, or undefined when it said nothing usable about itself.
 */
export const boardClientOrigin = (
  props: Readonly<Record<string, unknown>>,
): OrchestrationClientOrigin | undefined => {
  const surface = decodeClientOrigin({ surface: props.surface });
  const appVersion = decodeClientOrigin({ appVersion: props.appVersion });
  const origin: OrchestrationClientOrigin = {
    ...(surface._tag === "Some" ? surface.value : {}),
    ...(appVersion._tag === "Some" ? appVersion.value : {}),
  };
  return origin.surface === undefined && origin.appVersion === undefined ? undefined : origin;
};

export const boardRpcHandlers = Effect.fn("boardRpc.handlers")(function* (
  deps: BoardRpcHandlerDeps,
) {
  const boardEngine = yield* BoardEngine;
  const boardQueries = yield* BoardQueries;
  // Built once per connection, so the actor-name caches live as long as it does.
  const workspaces = yield* BoardWorkspaces;
  const threads = yield* ThreadGateway;
  const stampActor = boardActorStamp({
    threads,
    readModel: boardEngine.getReadModel,
    workspaces,
  });
  const projectActorName = boardProjectActorName({ threads, workspaces });
  // The subscription's services, provided here so the handler's stream needs
  // only the RPC scope.
  const baseSubscriptionContext = yield* Effect.context<
    BoardEngine | BoardQueries | BoardThreadTail | BoardWorkers
  >();
  // T3o: usage changes (T3O-77) reach the board stream and an open card. Optional, so
  // board-only harnesses need no recorder.
  const usageRecorder = yield* Effect.serviceOption(BoardUsageRecorder);
  const subscriptionContext = Option.isSome(usageRecorder)
    ? Context.add(baseSubscriptionContext, BoardUsageRecorder, usageRecorder.value)
    : baseSubscriptionContext;
  const workerConnections = yield* Effect.serviceOption(WorkerConnections);
  const capacityClientForPins = yield* Effect.serviceOption(BoardCapacityClient);
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const pinContext = yield* Effect.context<BoardEngine | ThreadGateway>();
  // Board RPCs on a worker trust only a board's own session (T3O-84).
  return guardBoardHandlers(deps.currentSession.subject, {
    ...makeBoardRpcHandlers(deps, {
      ciLogWorker: (workerId) =>
        Option.isNone(workerConnections)
          ? Effect.succeed(null)
          : workerConnections.value.get(workerId).pipe(
              Effect.map((rpc) => rpc.gateway.readCiLog),
              Effect.orElseSucceed(() => null),
            ),
      boardEngine,
      boardQueries,
      stampActor,
      projectActorName,
      projectConfig: yield* makeBoardProjectConfigService,
      schedules: Option.getOrNull(yield* Effect.serviceOption(BoardSchedules)),
      withPlanReviewDefaults: Option.isNone(serverSettings)
        ? Effect.succeed
        : (command) =>
            Effect.gen(function* () {
              const settings = yield* serverSettings.value.getSettings;
              const model = yield* boardEngine.getReadModel;
              return withPlanReviewCreationDefaults(
                command,
                model.board ?? EMPTY_BOARD_STATE,
                settings.board,
              );
            }).pipe(Effect.orElseSucceed(() => command)),
      pinRefusal: Option.isNone(capacityClientForPins)
        ? () => Effect.succeed(null)
        : (target, workerId) =>
            boardPinRefusal(target, workerId).pipe(
              Effect.provideContext(
                Context.add(pinContext, BoardCapacityClient, capacityClientForPins.value),
              ),
              Effect.orElseSucceed(() => null),
            ),
      mover: yield* BoardCardMover,
      subscriptionContext,
      usageChanges: Option.isSome(usageRecorder)
        ? usageRecorder.value.subscribeChanges
        : Effect.succeed(Stream.never),
      // Optional so board-only harnesses need no source control stack; ws.ts always has one.
      projectTokenStatus: boardProjectTokenStatus(
        threads,
        Option.getOrElse(yield* Effect.serviceOption(SourceControlDrivers), () => []),
      ),
    }),
    // Worker management, and the worker side's handshake.
    ...(yield* boardWorkerRpcHandlers(deps.currentSession)),
    // The worker side's thread gateway, MCP relay and staging.
    ...workerGatewayRpcHandlers(deps.currentSession),
    // The named git and forge operations, for a central server
    // whose cards run here.
    ...boardWorkerGitCallRpcHandlers(
      deps.currentSession,
      workspaces,
      // T3o: provisions consume a capacity claim (T3O-86).
      Option.getOrUndefined(yield* Effect.serviceOption(BoardWorkerCapacity)),
    ),
  });
});

function makeBoardRpcHandlers(
  deps: BoardRpcHandlerDeps,
  services: {
    readonly boardEngine: BoardEngineShape;
    readonly boardQueries: BoardQueriesShape;
    readonly stampActor: (command: BoardCommand) => Effect.Effect<void>;
    readonly projectActorName: (projectId: ProjectId) => Effect.Effect<string>;
    readonly projectConfig: BoardProjectConfigServiceShape;
    /** T3o: null on a harness without the schedules layer (T3O-117). */
    readonly schedules: BoardSchedulesShape | null;
    readonly mover: BoardCardMoverShape;
    readonly ciLogWorker: BoardCiLogDeps<unknown>["worker"];
    readonly projectTokenStatus: ReturnType<typeof boardProjectTokenStatus>;
    /** T3o: the create with the project's new-card plan review stamped on (T3O-104). */
    readonly withPlanReviewDefaults: (
      command: BoardCardCreateCommand,
    ) => Effect.Effect<BoardCardCreateCommand>;
    /** T3o: why a pin can't go to a worker yet (T3O-86), or null. */
    readonly pinRefusal: (
      target: { readonly cardId: BoardCardId } | { readonly projectId: ProjectId },
      workerId: BoardWorkerId | null | undefined,
    ) => Effect.Effect<string | null>;
    readonly subscriptionContext: Context.Context<
      BoardEngine | BoardQueries | BoardThreadTail | BoardWorkers
    >;
    /** Cards whose usage changed, so an open card re-reads its Usage section. */
    readonly usageChanges: Effect.Effect<Stream.Stream<BoardCardId>, never, Scope.Scope>;
  },
) {
  const { boardEngine, boardQueries } = services;
  const clientOrigin = boardClientOrigin(deps.clientAnalyticsProps);
  const authorized = <A, E, R>(
    method: keyof typeof BOARD_RPC_SCOPES,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | EnvironmentAuthorizationError, R> => {
    const requiredScope = BOARD_RPC_SCOPES[method];
    return deps.currentSession.scopes.includes(requiredScope)
      ? effect
      : Effect.fail(
          new EnvironmentAuthorizationError({
            message: `The authenticated token is missing required scope: ${requiredScope}.`,
            requiredScope,
          }),
        );
  };

  const readDetail = (
    cardId: BoardCardId,
  ): Effect.Effect<BoardCardDetail | null, BoardSubscribeCardError> =>
    Effect.flatMap(boardEngine.getReadModel, (model) =>
      boardQueries.boardCardDetail(cardId, model.board),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new BoardSubscribeCardError({
            message: `Failed to load board card ${cardId}.`,
            cause,
          }),
      ),
    );

  /** A card off the in-memory board, archived included; null when it does not exist. */
  const readCard = (cardId: BoardCardId) =>
    Effect.map(
      boardEngine.getReadModel,
      (model) => model.board?.cards.find((card) => card.id === cardId) ?? null,
    );

  /** The RPC promises `BoardCardAttachmentError` and nothing else: a storage
      failure the claim did not already name is reported as `internal`. */
  const isAttachmentError = Schema.is(BoardCardAttachmentError);
  const toAttachmentError = (error: unknown): BoardCardAttachmentError =>
    isAttachmentError(error)
      ? error
      : new BoardCardAttachmentError({
          code: "internal",
          message: error instanceof Error ? error.message : "Attachment operation failed.",
          cause: error,
        });

  const withSchedules = <A>(
    use: (schedules: BoardSchedulesShape) => Effect.Effect<A, BoardScheduleError>,
  ): Effect.Effect<A, BoardScheduleError> =>
    services.schedules === null
      ? Effect.fail(new BoardScheduleError({ message: "Schedules aren't running on this server." }))
      : use(services.schedules);

  const detailItem = (detail: BoardCardDetail): BoardCardDetailStreamItem => ({
    kind: "card-detail",
    detail,
  });

  return {
    /**
     * The board's bounded summary, then its live deltas —
     * see `boardSubscription.ts` for the resume rules.
     */
    [BOARD_WS_METHODS.subscribeBoard]: (input: BoardSubscribeBoardInput) =>
      Stream.unwrap(
        authorized(
          BOARD_WS_METHODS.subscribeBoard,
          subscribeBoard(input).pipe(Effect.provide(services.subscriptionContext)),
        ),
      ),

    /**
     * A client board command. The human actor is stamped first: this
     * RPC is the transport that knows a person is on the other end.
     */
    [BOARD_WS_METHODS.dispatchCommand]: (input: BoardClientCommand) => {
      // A person's move, whatever the client said; it resets the
      // card's CI round trips.
      const command: BoardClientCommand =
        input.type === "board.card.move" ? { ...input, cause: "human" } : input;
      return authorized(
        BOARD_WS_METHODS.dispatchCommand,
        // T3o: a worker not ready for the card's project can't be its pin (T3O-86).
        (command.type === "board.card.pin-worker"
          ? services.pinRefusal({ cardId: command.cardId }, command.workerId)
          : command.type === "board.card.create"
            ? services.pinRefusal({ projectId: command.projectId }, command.pinnedWorkerId)
            : Effect.succeed(null)
        ).pipe(
          Effect.flatMap((refusal) =>
            refusal === null
              ? Effect.void
              : Effect.fail(new BoardDispatchCommandError({ message: refusal })),
          ),
          Effect.andThen(services.stampActor(command)),
          // T3o: a new card carries the project's new-card plan review (T3O-104).
          Effect.andThen(
            command.type === "board.card.create"
              ? services.withPlanReviewDefaults(command)
              : Effect.succeed<BoardClientCommand>(command),
          ),
          Effect.flatMap((stamped: BoardClientCommand) =>
            boardEngine.dispatch(
              stamped,
              clientOrigin === undefined ? undefined : { origin: clientOrigin },
            ),
          ),
          Effect.mapError(
            (cause) => new BoardDispatchCommandError({ message: cause.message, cause }),
          ),
        ),
      );
    },

    /**
     * Stage and project config commands, at the settings-write tier.
     * The actor is always this human, whatever the client sent.
     */
    [BOARD_WS_METHODS.dispatchSettingsCommand]: (command: BoardSettingsClientCommand) =>
      authorized(
        BOARD_WS_METHODS.dispatchSettingsCommand,
        Effect.gen(function* () {
          const name =
            "projectId" in command
              ? yield* services.projectActorName(command.projectId)
              : BOARD_HUMAN_ACTOR_FALLBACK_NAME;
          return yield* services.projectConfig.dispatch(command, boardHumanActor(name));
        }),
      ),

    [BOARD_WS_METHODS.getProjectConfig]: (input: BoardProjectConfigInput) =>
      authorized(
        BOARD_WS_METHODS.getProjectConfig,
        services.projectConfig.getConfig(input.projectId),
      ),

    [BOARD_WS_METHODS.projectImportCandidates]: (input: BoardProjectImportCandidatesInput) =>
      authorized(
        BOARD_WS_METHODS.projectImportCandidates,
        services.projectConfig.importCandidates(input),
      ),

    [BOARD_WS_METHODS.importProjectFile]: (input: BoardProjectImportInput) =>
      authorized(
        BOARD_WS_METHODS.importProjectFile,
        Effect.gen(function* () {
          // T3o: placing a schedule creates an unattended full-access agent (T3O-117).
          const places = Object.values(input.schedulePlacements ?? {}).some((env) => env !== null);
          if (places && !deps.currentSession.scopes.includes(AuthOrchestrationOperateScope)) {
            return yield* new EnvironmentAuthorizationError({
              message: `Scheduling needs the ${AuthOrchestrationOperateScope} scope. Import with every schedule on Don't schedule, or sign in with it.`,
              requiredScope: AuthOrchestrationOperateScope,
            });
          }
          const actor = boardHumanActor(yield* services.projectActorName(input.projectId));
          return yield* services.projectConfig.importFile(input, actor);
        }),
      ),

    [BOARD_WS_METHODS.exportProjectFile]: (input: BoardProjectExportInput) =>
      authorized(
        BOARD_WS_METHODS.exportProjectFile,
        Effect.gen(function* () {
          const actor = boardHumanActor(yield* services.projectActorName(input.projectId));
          return yield* services.projectConfig.exportFile(input.projectId, actor, {
            excludeHandMade: input.excludeHandMade === true,
          });
        }),
      ),

    // T3o: the Schedules tab and the Scheduled tasks page's marker (T3O-117).
    [BOARD_SCHEDULE_WS_METHODS.list]: (input: BoardScheduleListInput) =>
      authorized(
        BOARD_SCHEDULE_WS_METHODS.list,
        withSchedules((schedules) => schedules.list(input)),
      ),
    [BOARD_SCHEDULE_WS_METHODS.setMachine]: (input: BoardScheduleSetMachineInput) =>
      authorized(
        BOARD_SCHEDULE_WS_METHODS.setMachine,
        withSchedules((schedules) => schedules.setMachine(input)),
      ),
    [BOARD_SCHEDULE_WS_METHODS.runNow]: (input: BoardScheduleRef) =>
      authorized(
        BOARD_SCHEDULE_WS_METHODS.runNow,
        withSchedules((schedules) => schedules.runNow(input)),
      ),
    [BOARD_SCHEDULE_WS_METHODS.retry]: (input: BoardScheduleRetryInput) =>
      authorized(
        BOARD_SCHEDULE_WS_METHODS.retry,
        withSchedules((schedules) => schedules.retry(input)),
      ),
    [BOARD_SCHEDULE_WS_METHODS.managedTasks]: (_input: Record<string, never>) =>
      authorized(
        BOARD_SCHEDULE_WS_METHODS.managedTasks,
        withSchedules((schedules) => schedules.managedTasks()),
      ),

    /** Each project's GitHub token source and check, when Settings asks. */
    [BOARD_WS_METHODS.projectTokenStatus]: (_input: Record<string, never>) =>
      authorized(BOARD_WS_METHODS.projectTokenStatus, services.projectTokenStatus),

    /** The archive page's cards, read when the page opens. */
    [BOARD_WS_METHODS.getArchivedCards]: (_input: Record<string, never>) =>
      authorized(
        BOARD_WS_METHODS.getArchivedCards,
        boardQueries.boardArchivedCards().pipe(
          Effect.map((cards) => ({ cards })),
          Effect.mapError(
            (cause) => new BoardSnapshotError({ message: "Failed to load archived cards.", cause }),
          ),
        ),
      ),

    /** T3o: the inbox header's wait measures (T3O-161), read when it mounts. */
    [BOARD_WS_METHODS.inboxMeasures]: (_input: Record<string, never>) =>
      authorized(
        BOARD_WS_METHODS.inboxMeasures,
        DateTime.now.pipe(
          Effect.flatMap((now) => boardQueries.boardInboxMeasures(DateTime.toEpochMillis(now))),
          Effect.mapError(
            (cause) =>
              new BoardSnapshotError({ message: "Failed to load the inbox measures.", cause }),
          ),
        ),
      ),

    /**
     * Re-resolve the card's pull request from the forge. A failed lookup is not an error: the
     * reactor keeps the last known link, so a rate limit never blanks a card's PR badge.
     * `force` (a human's "Check again") bypasses the lookup cache and its failure backoff, and
     * the answer tells "no pull request" apart from "the forge could not be asked".
     */
    [BOARD_WS_METHODS.refreshCardPullRequest]: (input: BoardRefreshCardPullRequestInput) =>
      authorized(
        BOARD_WS_METHODS.refreshCardPullRequest,
        deps.boardSupervisor.refreshPullRequest(
          input.cardId,
          input.force === true ? { force: true } : undefined,
        ),
      ),

    /**
     * "No PR linked · Link one" on the card detail. The input is sent
     * as typed; the server owns the parsing, so the card and the agent tools
     * accept exactly the same names for a pull request.
     */
    [BOARD_WS_METHODS.linkCardPullRequest]: (input: BoardLinkCardPullRequestInput) => {
      const target = parseCardPullRequestText(input.target);
      return authorized(
        BOARD_WS_METHODS.linkCardPullRequest,
        target === null
          ? Effect.succeed({
              outcome: "refused",
              detail: `'${input.target}' names no pull request. Enter its URL or #number.`,
            } as const)
          : deps.boardSupervisor.linkPullRequest(input.cardId, target),
      );
    },

    /**
     * Merge the card's pull request and advance it — the blue Merge button.
     *
     * Always human-initiated. The result is a value, not an error channel:
     * "the forge refused because a check is failing" is the system working
     * correctly, and the caller renders each outcome differently.
     */
    [BOARD_WS_METHODS.mergeCardPullRequest]: (input: BoardCardPullRequestActionInput) =>
      authorized(
        BOARD_WS_METHODS.mergeCardPullRequest,
        deps.boardSupervisor.mergePullRequest(input.cardId),
      ),

    /** T3o: a queued card's Start now (T3O-128): merge, and fix, alongside its base's head. */
    [BOARD_WS_METHODS.mergeQueueStartNow]: (input: BoardCardPullRequestActionInput) =>
      authorized(
        BOARD_WS_METHODS.mergeQueueStartNow,
        deps.boardSupervisor.mergeQueueStartNow(input.cardId),
      ),

    /**
     * Open the card's pull request from Building and route it past Code review. The result is
     * a value rather than an error channel: each refusal is the system working, and the
     * caller renders each differently.
     */
    [BOARD_WS_METHODS.submitCardForMerge]: (input: BoardCardPullRequestActionInput) =>
      authorized(
        BOARD_WS_METHODS.submitCardForMerge,
        deps.boardSupervisor.submitForMerge(input.cardId),
      ),

    /**
     * Run one more review round on a settled loop. An RPC rather than a card command because
     * the `runThroughRound` override must be written before the card moves, or the executor
     * re-plans a converged loop and bounces it straight back.
     */
    [BOARD_WS_METHODS.requestReviewRound]: (input: BoardRequestReviewRoundInput) =>
      authorized(
        BOARD_WS_METHODS.requestReviewRound,
        deps.boardSupervisor.requestReviewRound(input.cardId, input.carry),
      ),

    /** Skip CI: a human's override, so what it records carries the
        human, like a drag. */
    [BOARD_WS_METHODS.skipCi]: (input: BoardCardPullRequestActionInput) =>
      authorized(
        BOARD_WS_METHODS.skipCi,
        deps.boardSupervisor.skipCi(input.cardId, services.stampActor),
      ),

    /** Retry CI, Stop CI and "Send back to review anyway": a human's buttons. Agents restart CI
        through board_restart_ci (T3O-155); Send back and Skip CI stay human-only. */
    [BOARD_WS_METHODS.retryCi]: (input: BoardCiActionInput) =>
      authorized(
        BOARD_WS_METHODS.retryCi,
        deps.boardSupervisor.retryCi(input.cardId, input.action ?? "retry"),
      ),
    [BOARD_WS_METHODS.ciSendBack]: (input: BoardCardPullRequestActionInput) =>
      authorized(BOARD_WS_METHODS.ciSendBack, deps.boardSupervisor.ciSendBack(input.cardId)),
    /** T3o (T3O-130): a human's step skip, stamped like Skip CI; no agent tool reaches it. */
    [BOARD_WS_METHODS.ciSkipStep]: (input: BoardCiSkipStepInput) =>
      authorized(
        BOARD_WS_METHODS.ciSkipStep,
        deps.boardSupervisor.skipCiStep(input, services.stampActor),
      ),

    /**
     * "Remove worktree" on a finished card that kept one. The
     * human confirmed at a dialog naming what is lost; the branch survives.
     */
    [BOARD_WS_METHODS.removeCardWorktree]: (input: BoardCardPullRequestActionInput) =>
      authorized(
        BOARD_WS_METHODS.removeCardWorktree,
        deps.boardSupervisor.forceRemoveWorktree(input.cardId),
      ),

    /** "Check again" on a card that kept its worktree: operate, like
        removal, because a durable checkout is removed by it. */
    [BOARD_WS_METHODS.checkCardWorktree]: (input: BoardCardPullRequestActionInput) =>
      authorized(
        BOARD_WS_METHODS.checkCardWorktree,
        deps.boardSupervisor.checkWorktree(input.cardId),
      ),

    /** The Move dialog: check, move, or ask the agent to push. A
        move is a human act, so each step it records carries the human. */
    [BOARD_WS_METHODS.cardWorkerMove]: (input: BoardCardWorkerMoveRequest) =>
      authorized(
        BOARD_WS_METHODS.cardWorkerMove,
        Effect.suspend((): Effect.Effect<BoardCardWorkerMoveAnswer> => {
          if (input.action === "ask-push") return services.mover.askAgentToPush(input.cardId);
          // A force-move off an offline or removed worker, and its
          // restart-from-base confirmation.
          const force = { force: input.force, restartFromBase: input.restartFromBase };
          if (input.action === "move") {
            return services.mover.move(
              input.cardId,
              input.toWorkerId ?? null,
              services.stampActor,
              force,
            );
          }
          if (input.toWorkerId === undefined) {
            return Effect.succeed({ outcome: "refused", detail: "Pick a worker to move to." });
          }
          return services.mover.check(input.cardId, input.toWorkerId, force);
        }),
      ),

    /**
     * Attach a pending upload to the card's brief (K2). Copy first,
     * record second: the file lands in the card's folder, then the internal
     * `board.card.attach` command is dispatched; a refused dispatch deletes
     * the copy again so disk and record never disagree.
     */
    [BOARD_WS_METHODS.attachCardFile]: (input: BoardAttachCardFileInput) =>
      authorized(
        BOARD_WS_METHODS.attachCardFile,
        Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const crypto = yield* SecureRandom.SecureRandom;
          const card = yield* readCard(input.cardId);
          if (card === null) {
            return yield* new BoardCardAttachmentError({
              code: "rejected",
              message: `Card ${input.cardId} was not found.`,
            });
          }
          const createdAt = DateTime.formatIso(yield* DateTime.now);
          const attachment = yield* claimBoardCardAttachment({
            stateDir: config.stateDir,
            attachmentsDir: config.attachmentsDir,
            card,
            pendingAttachmentId: input.pendingAttachmentId,
            attachmentId: BoardCardAttachmentId.make(yield* crypto.uuidV4()),
            name: input.name,
            type: input.type,
            mimeType: input.mimeType,
            sizeBytes: input.sizeBytes,
            addedAt: createdAt,
          }).pipe(
            Effect.mapError((error) =>
              isBoardAttachmentClaimError(error)
                ? new BoardCardAttachmentError({
                    code: error.failure.reason,
                    message: error.failure.message,
                    ...("cause" in error.failure && error.failure.cause !== undefined
                      ? { cause: error.failure.cause }
                      : {}),
                  })
                : new BoardCardAttachmentError({
                    code: "storage",
                    message: `Failed to store '${input.name}'.`,
                    cause: error,
                  }),
            ),
          );
          const uuid = yield* crypto.uuidV4();
          yield* boardEngine
            .dispatch({
              type: "board.card.attach",
              commandId: CommandId.make(`server:board-attach:${uuid}`),
              cardId: input.cardId,
              attachment,
              createdAt,
            })
            .pipe(
              Effect.tapError(() =>
                deleteBoardCardAttachmentFile({
                  stateDir: config.stateDir,
                  cardId: input.cardId,
                  name: attachment.name,
                }),
              ),
              Effect.mapError(
                (cause) =>
                  new BoardCardAttachmentError({
                    code: "rejected",
                    message: cause.message,
                    cause,
                  }),
              ),
            );
          return attachment;
        }).pipe(Effect.mapError(toAttachmentError)),
      ),

    /**
     * Drop a brief attachment: record first, then the file. A file
     * that fails to delete is logged and left for a manual tidy — the record
     * is gone, which is what the user asked for.
     */
    [BOARD_WS_METHODS.detachCardFile]: (input: BoardDetachCardFileInput) =>
      authorized(
        BOARD_WS_METHODS.detachCardFile,
        Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const crypto = yield* SecureRandom.SecureRandom;
          const card = yield* readCard(input.cardId);
          const attachment = card?.attachments.find(
            (candidate) => candidate.id === input.attachmentId,
          );
          if (attachment === undefined) {
            return yield* new BoardCardAttachmentError({
              code: "rejected",
              message: `Attachment ${input.attachmentId} is not on card ${input.cardId}.`,
            });
          }
          const uuid = yield* crypto.uuidV4();
          yield* boardEngine
            .dispatch({
              type: "board.card.detach",
              commandId: CommandId.make(`server:board-detach:${uuid}`),
              cardId: input.cardId,
              attachmentId: input.attachmentId,
              createdAt: DateTime.formatIso(yield* DateTime.now),
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new BoardCardAttachmentError({
                    code: "rejected",
                    message: cause.message,
                    cause,
                  }),
              ),
            );
          yield* deleteBoardCardAttachmentFile({
            stateDir: config.stateDir,
            cardId: input.cardId,
            name: attachment.name,
          });
        }).pipe(Effect.mapError(toAttachmentError)),
      ),

    /** One CI step's log, followed while it runs: `ci/ciLog.ts`. */
    [BOARD_WS_METHODS.readCiLog]: (input: BoardReadCiLogInput) =>
      Stream.unwrap(
        authorized(
          BOARD_WS_METHODS.readCiLog,
          Effect.succeed(
            readBoardCiLog(
              {
                readDetail,
                readSettleState: (cardId) =>
                  Effect.all([readCard(cardId), boardQueries.boardCardCiPasses(cardId)]).pipe(
                    Effect.map(([card, ciPasses]) => (card === null ? null : { card, ciPasses })),
                    Effect.mapError(
                      (cause) =>
                        new BoardSubscribeCardError({
                          message: `Failed to load board card ${cardId}.`,
                          cause,
                        }),
                    ),
                  ),
                subscribeChanges: boardEngine.subscribeBoardEvents.pipe(
                  Effect.map(
                    Stream.map((event) =>
                      event.aggregateKind === "card" ? (event.aggregateId as BoardCardId) : null,
                    ),
                  ),
                ),
                worker: services.ciLogWorker,
              },
              input,
            ),
          ),
        ),
      ),

    /**
     * One subscription per open card: emits the full detail on subscribe and re-emits it
     * when an event touches the card or one its detail embeds, disposed with the stream's
     * scope. One card's detail is small enough that re-emitting it whole beats an event
     * grammar and a client-side merge; a re-read identical to the last frame is not sent.
     */
    [BOARD_WS_METHODS.subscribeCard]: (input: BoardSubscribeCardInput) =>
      Stream.unwrap(
        authorized(
          BOARD_WS_METHODS.subscribeCard,
          Effect.gen(function* () {
            // The last frame sent: its encoding drops identical re-reads, and its related
            // cards keep an edge removed since then waking this viewer.
            let lastSent: { readonly detail: BoardCardDetail; readonly encoded: string } | null =
              null;
            // Attach live delivery BEFORE the initial read, so an event committed during
            // it triggers a re-read. The payload-free buffer slides at capacity 1, so a burst
            // during a re-read collapses into one wake-up and one frame of the latest state.
            const liveBuffer = yield* Queue.sliding<void>(1);
            yield* Effect.forkScoped(
              boardEngine.liveBoardEvents.pipe(
                Stream.runForEach((event) =>
                  Effect.flatMap(boardEngine.getReadModel, (model) =>
                    boardCardDetailWakes(event, model.board, input.cardId, lastSent?.detail ?? null)
                      ? Queue.offer(liveBuffer, undefined)
                      : Effect.void,
                  ),
                ),
              ),
              { startImmediately: true },
            );
            // A finished turn on this card moves its usage rows, which no board event says.
            const usageChanges = yield* services.usageChanges;
            yield* Effect.forkScoped(
              usageChanges.pipe(
                Stream.filter((cardId) => cardId === input.cardId),
                Stream.runForEach(() => Queue.offer(liveBuffer, undefined)),
              ),
              { startImmediately: true },
            );

            const initial = yield* readDetail(input.cardId);
            if (initial === null) {
              return yield* new BoardSubscribeCardError({
                message: `Board card ${input.cardId} does not exist.`,
              });
            }
            const emit = (detail: BoardCardDetail) => {
              const encoded = JSON.stringify(detail);
              if (lastSent?.encoded === encoded) return Stream.empty;
              lastSent = { detail, encoded };
              return Stream.make(detailItem(detail));
            };

            return Stream.concat(
              emit(initial),
              Stream.fromQueue(liveBuffer).pipe(
                Stream.mapEffect(() => readDetail(input.cardId)),
                // Null mid-stream: the card was deleted under an open viewer (an
                // archived card still resolves). Drop the frame rather than close the
                // stream, so other viewers keep the last frame.
                Stream.flatMap((detail) => (detail === null ? Stream.empty : emit(detail))),
              ),
            );
          }),
        ),
      ),
  };
}

// ── The human dispatch boundary ──────────────────────────

/**
 * Stamp the human actor on a command from `board.dispatchCommand`, the only transport that
 * knows a person is on the other end. The name is the project's git `user.name` (read on
 * this server's checkout, else the card's worker), cached and frozen onto the row, falling
 * back to "You". Every failure degrades to the fallback; none can fail the dispatch.
 */
export function boardActorStamp(deps: {
  readonly threads: Pick<ThreadGatewayShape, "project">;
  readonly readModel: BoardEngineShape["getReadModel"];
  readonly workspaces: Pick<BoardWorkspacesShape, "localProject" | "forCard">;
}): (command: BoardCommand) => Effect.Effect<void> {
  const projectName = boardProjectActorName(deps);

  // The card's project off the in-memory board: before the command is decided, so a
  // `board.card.set-project` still reads as the project the human acted in.
  const resolveName = Effect.fn("board-activity-actor-name")(function* (cardId: BoardCardId) {
    const model = yield* deps.readModel;
    const card = model.board?.cards.find((candidate) => candidate.id === cardId);
    if (card === undefined) return BOARD_HUMAN_ACTOR_FALLBACK_NAME;
    return yield* projectName(card.projectId, cardId);
  });

  return (command) =>
    Effect.gen(function* () {
      const cardId = (command as { readonly cardId?: BoardCardId }).cardId;
      if (cardId === undefined) return;
      stampBoardActivityActor(command.commandId, boardHumanActor(yield* resolveName(cardId)));
    }).pipe(Effect.ignoreCause);
}

/**
 * A human's name for a project (extracted from `boardActorStamp`):
 * the project's git `user.name`, cached per project, falling back to "You".
 * Read from this server's checkout when it has one, else from `cardId`'s
 * worker; with neither, the fallback.
 */
function boardProjectActorName(deps: {
  readonly threads: Pick<ThreadGatewayShape, "project">;
  readonly workspaces: Pick<BoardWorkspacesShape, "localProject" | "forCard">;
}): (projectId: ProjectId, cardId?: BoardCardId) => Effect.Effect<string> {
  const nameByProject = new Map<string, string>();
  return Effect.fn("board-project-actor-name")(function* (projectId, cardId) {
    const cached = nameByProject.get(String(projectId));
    if (cached !== undefined) return cached;
    const project = yield* deps.threads
      .project(projectId)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    const workspaceRoot = project?.workspaceRoot;
    const local = workspaceRoot !== undefined && workspaceRoot.length > 0;
    if (!local && cardId === undefined) return BOARD_HUMAN_ACTOR_FALLBACK_NAME;
    const workspace = local
      ? yield* deps.workspaces.localProject(projectId)
      : yield* deps.workspaces.forCard({ id: cardId!, projectId });
    const resolved = yield* workspace.gitUserName({}).pipe(
      Effect.map((result) => result.name),
      Effect.catchCause(() => Effect.succeed("")),
    );
    const name = resolved.length > 0 ? resolved : BOARD_HUMAN_ACTOR_FALLBACK_NAME;
    nameByProject.set(String(projectId), name);
    return name;
  });
}
