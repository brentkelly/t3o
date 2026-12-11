/**
 * Board commands ride `board.dispatchCommand`; `commandId` and `createdAt` are generated
 * when absent. `orderKey` values are computed client-side (`planBoardCardReorder`) and the
 * server stores what the client computed.
 */
import {
  BOARD_WS_METHODS,
  CommandId,
  type BoardAttachCardFileInput,
  type BoardCardId,
  type BoardDetachCardFileInput,
  type BoardClientCommand,
  type BoardCardWorkerMoveRequest,
  type BoardCiSkipStepInput,
  type BoardProjectImportCandidatesInput,
  type BoardProjectExportInput,
  type BoardProjectImportInput,
  type BoardSettingsClientCommand,
  type ProjectId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { EnvironmentSupervisor } from "../connection/supervisor.ts";
import {
  type EnvironmentRpcFailure,
  type EnvironmentRpcSuccess,
  type EnvironmentRpcUnavailableError,
  request,
} from "../rpc/client.ts";

type CommandType = BoardClientCommand["type"];
type CommandOf<T extends CommandType> = Extract<BoardClientCommand, { readonly type: T }>;
type CommandInput<T extends CommandType> = Omit<
  CommandOf<T>,
  "type" | "commandId" | "createdAt"
> & {
  readonly commandId?: CommandId;
  readonly createdAt?: string;
};

export type CreateBoardCardInput = CommandInput<"board.card.create">;
export type MoveBoardCardInput = CommandInput<"board.card.move">;
export type ReorderBoardCardInput = CommandInput<"board.card.reorder">;
export type MoveBoardCardsInput = CommandInput<"board.card.move-cards">;
export type SetBoardCardGroupSettingsInput = CommandInput<"board.card.set-group-settings">;
export type SetBoardCardAutomationInput = CommandInput<"board.card.set-automation">;
export type CancelBoardCardWorkInput = CommandInput<"board.card.cancel-work">;
export type UpdateBoardCardInput = CommandInput<"board.card.update">;
export type BoardCardSetupActionInput = CommandInput<"board.card.setup-action">;
export type SetBoardCardProjectInput = CommandInput<"board.card.set-project">;
export type PinBoardCardWorkerInput = CommandInput<"board.card.pin-worker">;
export type ForceStartBoardCardStepInput = CommandInput<"board.card.force-start-step">;
export type RequeueBoardCardStepInput = CommandInput<"board.card.requeue-step">;
export type ReopenBoardCardStepInput = CommandInput<"board.card.reopen-step">;
export type LinkBoardCardThreadInput = CommandInput<"board.card.link-thread">;
export type UnlinkBoardCardThreadInput = CommandInput<"board.card.unlink-thread">;
export type ArchiveBoardCardInput = CommandInput<"board.card.archive">;
export type UnarchiveBoardCardInput = CommandInput<"board.card.unarchive">;
// T3o: Eliminate and its Undo (T3O-159).
export type EliminateBoardCardInput = CommandInput<"board.card.eliminate">;
export type UneliminateBoardCardInput = CommandInput<"board.card.uneliminate">;
// T3o: park, promote, re-park, and the parked lists' reviews (T3O-160).
export type ParkBoardCardInput = CommandInput<"board.card.park">;
export type PromoteBoardCardInput = CommandInput<"board.card.promote">;
export type SetBoardCardParkInput = CommandInput<"board.card.set-park">;
export type BoardInboxReviewDoneInput = CommandInput<"board.inbox.review-done">;
export type SnoozeBoardInboxReviewInput = CommandInput<"board.inbox.snooze-review">;
export type DeleteBoardCardInput = CommandInput<"board.card.delete">;
export type CreateBoardLabelInput = CommandInput<"board.label.create">;
export type UpdateBoardLabelInput = CommandInput<"board.label.update">;
export type DeleteBoardLabelInput = CommandInput<"board.label.delete">;
export type UndeleteBoardLabelInput = CommandInput<"board.label.undelete">;
type SettingsCommandType = BoardSettingsClientCommand["type"];
type SettingsCommandInput<T extends SettingsCommandType> = Omit<
  Extract<BoardSettingsClientCommand, { readonly type: T }>,
  "type" | "commandId" | "createdAt" | "actor"
> & {
  readonly commandId?: CommandId;
  readonly createdAt?: string;
};

export type CreateBoardStageInput = SettingsCommandInput<"board.stage.create">;
export type RenameBoardStageInput = SettingsCommandInput<"board.stage.rename">;
export type ReorderBoardStageInput = SettingsCommandInput<"board.stage.reorder">;
export type DeleteBoardStageInput = SettingsCommandInput<"board.stage.delete">;
export type SetBoardStageDefaultInput =
  SettingsCommandInput<"board.stage.set-default-for-projects">;
export type SetBoardProjectStageSwitchInput =
  SettingsCommandInput<"board.project.set-stage-switch">;
export type SetBoardProjectStageOverrideInput =
  SettingsCommandInput<"board.project.set-stage-override">;
export type SetBoardProjectCiStepsInput = SettingsCommandInput<"board.project.set-ci-steps">;
export type SetBoardProjectCiEnabledInput = SettingsCommandInput<"board.project.set-ci-enabled">;
export type SetBoardProjectCiStopOnFailureInput =
  SettingsCommandInput<"board.project.set-ci-stop-on-failure">;
export type ResetBoardProjectInput = SettingsCommandInput<"board.project.reset">;
export type SetBoardProjectResourcesInput = SettingsCommandInput<"board.project.set-resources">;
export type DismissBoardProjectImportInput = SettingsCommandInput<"board.project.dismiss-import">;
export type RemoveBoardProjectLoadSensitiveInput =
  SettingsCommandInput<"board.project.remove-load-sensitive">;
export type StartBoardStageThreadInput = CommandInput<"board.card.start-stage-thread">;
export type ApproveBoardPlansInput = CommandInput<"board.plans.approve">;
export type StartBoardPlanReviewInput = CommandInput<"board.plan-review.start">;
export type ApproveBoardSplitAfterReviewInput = CommandInput<"board.split.approve-after-review">;
export type CancelBoardSplitApprovalInput = CommandInput<"board.split.cancel-approval">;
// T3o: operator inbox snoozes and acknowledgements (T3O-158).
export type SnoozeBoardInboxItemInput = CommandInput<"board.inbox.snooze">;
export type UnsnoozeBoardInboxItemInput = CommandInput<"board.inbox.unsnooze">;
export type AcknowledgeBoardInboxItemsInput = CommandInput<"board.inbox.acknowledge">;
export type UnacknowledgeBoardInboxItemsInput = CommandInput<"board.inbox.unacknowledge">;
// T3o: the operator's focus cards (T3O-161).
export type SetBoardCardFocusInput = CommandInput<"board.card.set-focus">;
export type ClearBoardCardFocusInput = CommandInput<"board.card.clear-focus">;

type DispatchTag = typeof BOARD_WS_METHODS.dispatchCommand;
type CommandEffect = Effect.Effect<
  EnvironmentRpcSuccess<DispatchTag>,
  EnvironmentRpcFailure<DispatchTag> | EnvironmentRpcUnavailableError,
  SecureRandom.SecureRandom | EnvironmentSupervisor
>;

const commandMetadata = (input: { readonly commandId?: CommandId; readonly createdAt?: string }) =>
  Effect.all({
    commandId:
      input.commandId === undefined
        ? Effect.flatMap(SecureRandom.SecureRandom, (crypto) =>
            crypto.uuidV4().pipe(Effect.orDie, Effect.map(CommandId.make)),
          )
        : Effect.succeed(input.commandId),
    createdAt:
      input.createdAt === undefined
        ? DateTime.now.pipe(Effect.map(DateTime.formatIso))
        : Effect.succeed(input.createdAt),
  });

function dispatch(command: BoardClientCommand) {
  return request(BOARD_WS_METHODS.dispatchCommand, command);
}

/** Not board commands: their own RPCs, because each returns a result the caller renders
    and a refresh on every card open must not write to the event log. */
export const refreshBoardCardPullRequest = (input: {
  readonly cardId: BoardCardId;
  /** T3o: a human's "Check again". Omitted by the automatic triggers,
      which keep the cached lookup. */
  readonly force?: boolean;
}) => request(BOARD_WS_METHODS.refreshCardPullRequest, input);

/** "Link one" on a card with no pull request. The target goes as
    typed — a URL, `#312` — and the server parses it, checks it with the forge,
    and answers `linked` or the refusal to show. */
export const linkBoardCardPullRequest = (input: {
  readonly cardId: BoardCardId;
  readonly target: string;
}) => request(BOARD_WS_METHODS.linkCardPullRequest, input);

export const mergeBoardCardPullRequest = (input: { readonly cardId: BoardCardId }) =>
  request(BOARD_WS_METHODS.mergeCardPullRequest, input);

/** T3o: a queued card's Start now (T3O-128). */
export const startBoardMergeQueueCardNow = (input: { readonly cardId: BoardCardId }) =>
  request(BOARD_WS_METHODS.mergeQueueStartNow, input);

/** Open the card's pull request from Building and route it past Code review.
    Same input shape as the merge action, and the same reason for
    being an RPC: the caller renders the outcome. */
export const submitBoardCardForMerge = (input: { readonly cardId: BoardCardId }) =>
  request(BOARD_WS_METHODS.submitCardForMerge, input);

/** Run one more review round on a card whose loop has already settled —
     "Another review round", and "Request review" on a card that
    never had one. An RPC for the ordering: the override has to be written
    before the card moves, and the server owns that order. */
export const requestBoardReviewRound = (input: { readonly cardId: BoardCardId }) =>
  request(BOARD_WS_METHODS.requestReviewRound, input);

/** "Skip CI": stop the card's CI run and move it to the stage after
    CI. The server records the skip under the caller's name. */
export const skipBoardCardCi = (input: { readonly cardId: BoardCardId }) =>
  request(BOARD_WS_METHODS.skipCi, input);

/** Retry CI and "Send back to review anyway"; Retry carries
    `action: "stop"` for Stop CI. */
export const retryBoardCardCi = (input: {
  readonly cardId: BoardCardId;
  readonly action?: "retry" | "stop";
}) => request(BOARD_WS_METHODS.retryCi, input);

export const sendBackBoardCardCi = (input: { readonly cardId: BoardCardId }) =>
  request(BOARD_WS_METHODS.ciSendBack, input);

/** T3o (T3O-130): skip one step of a running CI pass, mark it, or unmark it. */
export const skipBoardCardCiStep = (input: BoardCiSkipStepInput) =>
  request(BOARD_WS_METHODS.ciSkipStep, input);

/** "Remove worktree" on a finished card that kept one: removes it
    past the safety rule. The branch is kept. */
export const removeBoardCardWorktree = (input: { readonly cardId: BoardCardId }) =>
  request(BOARD_WS_METHODS.removeCardWorktree, input);

/** Re-run a kept worktree's cleanup, answering what it did. */
export const checkBoardCardWorktree = (input: { readonly cardId: BoardCardId }) =>
  request(BOARD_WS_METHODS.checkCardWorktree, input);

/** The Move dialog: check a move, start it, or ask the card's agent
    to push. Answers what the action gives. */
export const boardCardWorkerMove = (input: BoardCardWorkerMoveRequest) =>
  request(BOARD_WS_METHODS.cardWorkerMove, input);

/** Claim a pending upload onto a card's brief: the server copies the
    file into the card's folder and records it, in that order. */
export const attachBoardCardFile = (input: BoardAttachCardFileInput) =>
  request(BOARD_WS_METHODS.attachCardFile, input);

export const detachBoardCardFile = (input: BoardDetachCardFileInput) =>
  request(BOARD_WS_METHODS.detachCardFile, input);

export const createBoardCard: (input: CreateBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.createBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.create",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const moveBoardCard: (input: MoveBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.moveBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.move",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const reorderBoardCard: (input: ReorderBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.reorderBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.reorder",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Start a card's queued step now, over the agent cap. Names no step:
    the server resolves the card's live one. */
export const forceStartBoardCardStep: (input: ForceStartBoardCardStepInput) => CommandEffect =
  Effect.fn("BoardCommands.forceStartBoardCardStep")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.card.force-start-step",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

/** Send a card's parked step back to the build queue — the Resume
    button on a paused card. Names no step: the server resolves the card's live
    one, and the governor admits it when a slot frees. */
export const requeueBoardCardStep: (input: RequeueBoardCardStepInput) => CommandEffect = Effect.fn(
  "BoardCommands.requeueBoardCardStep",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.requeue-step",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Repair a settled step whose recorded payload cannot be read, so
    the review loop plans its round again. Refused on a readable record. */
export const reopenBoardCardStep: (input: ReopenBoardCardStepInput) => CommandEffect = Effect.fn(
  "BoardCommands.reopenBoardCardStep",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.reopen-step",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const updateBoardCard: (input: UpdateBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.updateBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.update",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: Retry or Cancel a card's setup (T3O-86). */
export const boardCardSetupAction: (input: BoardCardSetupActionInput) => CommandEffect = Effect.fn(
  "BoardCommands.boardCardSetupAction",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.setup-action",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Move a card to another project, reissuing its key against that
    project's prefix and counter and clearing its base-branch pin. Refused by
    the decider once the card has ever been built. `keyPrefix` is resolved
    client-side, exactly as `createBoardCard` resolves it. */
export const setBoardCardProject: (input: SetBoardCardProjectInput) => CommandEffect = Effect.fn(
  "BoardCommands.setBoardCardProject",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.set-project",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Pin a card to a worker, or null to follow the default. Refused by
    the decider for a card whose worktree is on another worker — that is a
    move (`boardCardWorkerMove`). */
export const pinBoardCardWorker: (input: PinBoardCardWorkerInput) => CommandEffect = Effect.fn(
  "BoardCommands.pinBoardCardWorker",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.pin-worker",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const linkBoardCardThread: (input: LinkBoardCardThreadInput) => CommandEffect = Effect.fn(
  "BoardCommands.linkBoardCardThread",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.link-thread",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const unlinkBoardCardThread: (input: UnlinkBoardCardThreadInput) => CommandEffect =
  Effect.fn("BoardCommands.unlinkBoardCardThread")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.card.unlink-thread",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

export const archiveBoardCard: (input: ArchiveBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.archiveBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.archive",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Regroup cards: into a group, out of one, or within one. */
export const moveBoardCards: (input: MoveBoardCardsInput) => CommandEffect = Effect.fn(
  "BoardCommands.moveBoardCards",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.move-cards",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** A group's merge target, auto-build, auto-merge and auto-plan. */
export const setBoardCardGroupSettings: (input: SetBoardCardGroupSettingsInput) => CommandEffect =
  Effect.fn("BoardCommands.setBoardCardGroupSettings")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.card.set-group-settings",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

/** A card's own Automation toggles: true / false, or null to
    inherit from the parent group. */
export const setBoardCardAutomation: (input: SetBoardCardAutomationInput) => CommandEffect =
  Effect.fn("BoardCommands.setBoardCardAutomation")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.card.set-automation",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

/** Cancel a started leaf's work so it can become a group. The
    caller has confirmed it by the card's typed key. */
export const cancelBoardCardWork: (input: CancelBoardCardWorkInput) => CommandEffect = Effect.fn(
  "BoardCommands.cancelBoardCardWork",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.cancel-work",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const unarchiveBoardCard: (input: UnarchiveBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.unarchiveBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.unarchive",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: Eliminate a card: an undo window, then archive, close its PR and remove its worktree
    (T3O-159). */
export const eliminateBoardCard: (input: EliminateBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.eliminateBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.eliminate",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: Undo an Eliminate inside its window (T3O-159). */
export const uneliminateBoardCard: (input: UneliminateBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.uneliminateBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.uneliminate",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: park a card in Later or Someday/Maybe (T3O-160). */
export const parkBoardCard: (input: ParkBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.parkBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.park",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: lift a park; its paused step is requeued (T3O-160). */
export const promoteBoardCard: (input: PromoteBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.promoteBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.promote",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: move a parked card between lists or change its date (T3O-160). */
export const setBoardCardPark: (input: SetBoardCardParkInput) => CommandEffect = Effect.fn(
  "BoardCommands.setBoardCardPark",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.set-park",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: a parked list's review is done (T3O-160). */
export const markBoardInboxReviewDone: (input: BoardInboxReviewDoneInput) => CommandEffect =
  Effect.fn("BoardCommands.markBoardInboxReviewDone")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.inbox.review-done",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

/** T3o: put a review reminder off, for at most a day (T3O-160). */
export const snoozeBoardInboxReview: (input: SnoozeBoardInboxReviewInput) => CommandEffect =
  Effect.fn("BoardCommands.snoozeBoardInboxReview")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.inbox.snooze-review",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

/** Purge a card — irreversible, and the caller is expected to have confirmed
    it with the user first (the server does not, and cannot, ask). */
export const deleteBoardCard: (input: DeleteBoardCardInput) => CommandEffect = Effect.fn(
  "BoardCommands.deleteBoardCard",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.delete",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Approve a card's proposed split: materialise its plans as child
    cards and start the sub-board. Human-only — no MCP tool dispatches this. */
export const approveBoardPlans: (input: ApproveBoardPlansInput) => CommandEffect = Effect.fn(
  "BoardCommands.approveBoardPlans",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.plans.approve",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Start a card's armed plan review: one turned on after the plan was posted. */
export const startBoardPlanReview: (input: StartBoardPlanReviewInput) => CommandEffect = Effect.fn(
  "BoardCommands.startBoardPlanReview",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.plan-review.start",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Approve a card's proposed split to take effect when its plan review finishes. Human-only. */
export const approveBoardSplitAfterReview: (
  input: ApproveBoardSplitAfterReviewInput,
) => CommandEffect = Effect.fn("BoardCommands.approveBoardSplitAfterReview")(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.split.approve-after-review",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** Undo a split approved after review, before it fires. */
export const cancelBoardSplitApproval: (input: CancelBoardSplitApprovalInput) => CommandEffect =
  Effect.fn("BoardCommands.cancelBoardSplitApproval")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.split.cancel-approval",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

/** T3o: hide a card inbox item until a time (T3O-158). */
export const snoozeBoardInboxItem: (input: SnoozeBoardInboxItemInput) => CommandEffect = Effect.fn(
  "BoardCommands.snoozeBoardInboxItem",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.inbox.snooze",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: bring a snoozed card inbox item back now (T3O-158). */
export const unsnoozeBoardInboxItem: (input: UnsnoozeBoardInboxItemInput) => CommandEffect =
  Effect.fn("BoardCommands.unsnoozeBoardInboxItem")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.inbox.unsnooze",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

/** T3o: acknowledge card Info items (T3O-158). */
export const acknowledgeBoardInboxItems: (input: AcknowledgeBoardInboxItemsInput) => CommandEffect =
  Effect.fn("BoardCommands.acknowledgeBoardInboxItems")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.inbox.acknowledge",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });

/** T3o: undo an inbox acknowledgement (T3O-158). */
export const unacknowledgeBoardInboxItems: (
  input: UnacknowledgeBoardInboxItemsInput,
) => CommandEffect = Effect.fn("BoardCommands.unacknowledgeBoardInboxItems")(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.inbox.unacknowledge",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: make a card one of the operator's focus cards (T3O-161). */
export const setBoardCardFocus: (input: SetBoardCardFocusInput) => CommandEffect = Effect.fn(
  "BoardCommands.setBoardCardFocus",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.set-focus",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/** T3o: stop focusing a card (T3O-161). */
export const clearBoardCardFocus: (input: ClearBoardCardFocusInput) => CommandEffect = Effect.fn(
  "BoardCommands.clearBoardCardFocus",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.card.clear-focus",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const createBoardLabel: (input: CreateBoardLabelInput) => CommandEffect = Effect.fn(
  "BoardCommands.createBoardLabel",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.label.create",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const updateBoardLabel: (input: UpdateBoardLabelInput) => CommandEffect = Effect.fn(
  "BoardCommands.updateBoardLabel",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.label.update",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const deleteBoardLabel: (input: DeleteBoardLabelInput) => CommandEffect = Effect.fn(
  "BoardCommands.deleteBoardLabel",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.label.delete",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

export const undeleteBoardLabel: (input: UndeleteBoardLabelInput) => CommandEffect = Effect.fn(
  "BoardCommands.undeleteBoardLabel",
)(function* (input) {
  const metadata = yield* commandMetadata(input);
  return yield* dispatch({
    ...input,
    type: "board.label.undelete",
    commandId: metadata.commandId,
    createdAt: metadata.createdAt,
  });
});

/**
 * Stage and project config commands ride their own settings-tier RPC,
 * never `board.dispatchCommand`. The server stamps the actor.
 */
const dispatchSettings = <T extends SettingsCommandType>(type: T, name: string) =>
  Effect.fn(`BoardCommands.${name}`)(function* (input: SettingsCommandInput<T>) {
    const metadata = yield* commandMetadata(input);
    return yield* request(BOARD_WS_METHODS.dispatchSettingsCommand, {
      ...input,
      type,
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    } as unknown as BoardSettingsClientCommand);
  });

export const createBoardStage = dispatchSettings("board.stage.create", "createBoardStage");
export const renameBoardStage = dispatchSettings("board.stage.rename", "renameBoardStage");
export const reorderBoardStage = dispatchSettings("board.stage.reorder", "reorderBoardStage");
export const deleteBoardStage = dispatchSettings("board.stage.delete", "deleteBoardStage");
export const setBoardStageDefault = dispatchSettings(
  "board.stage.set-default-for-projects",
  "setBoardStageDefault",
);
export const setBoardProjectStageSwitch = dispatchSettings(
  "board.project.set-stage-switch",
  "setBoardProjectStageSwitch",
);
export const setBoardProjectStageOverride = dispatchSettings(
  "board.project.set-stage-override",
  "setBoardProjectStageOverride",
);
export const setBoardProjectCiSteps = dispatchSettings(
  "board.project.set-ci-steps",
  "setBoardProjectCiSteps",
);
export const setBoardProjectCiEnabled = dispatchSettings(
  "board.project.set-ci-enabled",
  "setBoardProjectCiEnabled",
);
export const setBoardProjectCiStopOnFailure = dispatchSettings(
  "board.project.set-ci-stop-on-failure",
  "setBoardProjectCiStopOnFailure",
);
export const resetBoardProject = dispatchSettings("board.project.reset", "resetBoardProject");
/** T3o: the project's Resources settings, whole (T3O-86). */
export const setBoardProjectResources = dispatchSettings(
  "board.project.set-resources",
  "setBoardProjectResources",
);
export const dismissBoardProjectImport = dispatchSettings(
  "board.project.dismiss-import",
  "dismissBoardProjectImport",
);
/** T3o (T3O-129): take tests off the project's load-sensitive list, or clear it. */
export const removeBoardProjectLoadSensitive = dispatchSettings(
  "board.project.remove-load-sensitive",
  "removeBoardProjectLoadSensitive",
);

/** A project's full delta, with the prompts the shell leaves out. */
export const getBoardProjectConfig = (input: { readonly projectId: ProjectId }) =>
  request(BOARD_WS_METHODS.getProjectConfig, input);

/** Each project's GitHub token source and whether GitHub accepts it. */
export const getBoardProjectTokenStatus = () => request(BOARD_WS_METHODS.projectTokenStatus, {});

export const getBoardProjectImportCandidates = (input: BoardProjectImportCandidatesInput) =>
  request(BOARD_WS_METHODS.projectImportCandidates, input);

export const importBoardProjectFile = (input: BoardProjectImportInput) =>
  request(BOARD_WS_METHODS.importProjectFile, input);

export const exportBoardProjectFile = (input: BoardProjectExportInput) =>
  request(BOARD_WS_METHODS.exportProjectFile, input);

export const startBoardStageThread: (input: StartBoardStageThreadInput) => CommandEffect =
  Effect.fn("BoardCommands.startBoardStageThread")(function* (input) {
    const metadata = yield* commandMetadata(input);
    return yield* dispatch({
      ...input,
      type: "board.card.start-stage-thread",
      commandId: metadata.commandId,
      createdAt: metadata.createdAt,
    });
  });
