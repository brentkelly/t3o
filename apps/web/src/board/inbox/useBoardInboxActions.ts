/**
 * T3o: the inbox's triage actions. Card items go through the board's inbox commands and the
 * card's own recovery; plain threads go through the thread actions the sidebar uses, so their
 * undo (unsettle, wake, unarchive) is the sidebar's. Card snooze and acknowledge undo through the
 * same notice store, for longer.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { useAtomValue } from "@effect/atom-react";
import {
  BOARD_ELIMINATE_UNDO_MS,
  BOARD_INBOX_KEYS_PER_COMMAND,
  boardNextStageId,
  type BoardStageId,
  type ProjectId,
} from "@t3tools/contracts";
import type {
  BoardInboxCardItem,
  BoardInboxItem,
  BoardInboxThreadItem,
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ProviderApprovalDecision,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";

import { boardInboxRetryAction } from "./boardInboxPresentation";
import { showThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import { useThreadActions } from "../../hooks/useThreadActions";
import { newMessageId } from "../../lib/utils";
import { boardEnvironment } from "../../state/board";
import { readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { describeBoardCommandFailure } from "../boardCommandFeedback";
import { boardToast } from "../boardToast";

const INBOX_UNDO_MS = 8_000;

const isoOf = (ms: number) => new Date(ms).toISOString();

export type BoardInboxThreadModes = Pick<
  OrchestrationV2ThreadShell,
  "runtimeMode" | "interactionMode"
>;

/** Acknowledge all can name more items than one command carries. */
function keyBatches(keys: ReadonlyArray<string>): ReadonlyArray<ReadonlyArray<string>> {
  const batches: Array<ReadonlyArray<string>> = [];
  for (let start = 0; start < keys.length; start += BOARD_INBOX_KEYS_PER_COMMAND) {
    batches.push(keys.slice(start, start + BOARD_INBOX_KEYS_PER_COMMAND));
  }
  return batches;
}

export function useBoardInboxActions(boardEnvironmentId: EnvironmentId) {
  const snoozeCard = useAtomCommand(boardEnvironment.snoozeInboxItem, { reportFailure: false });
  const unsnoozeCard = useAtomCommand(boardEnvironment.unsnoozeInboxItem, {
    reportFailure: false,
  });
  const acknowledgeCards = useAtomCommand(boardEnvironment.acknowledgeInboxItems, {
    reportFailure: false,
  });
  const unacknowledgeCards = useAtomCommand(boardEnvironment.unacknowledgeInboxItems, {
    reportFailure: false,
  });
  const eliminateCardCommand = useAtomCommand(boardEnvironment.eliminateCard, {
    reportFailure: false,
  });
  const uneliminateCard = useAtomCommand(boardEnvironment.uneliminateCard, {
    reportFailure: false,
  });
  const requeueStep = useAtomCommand(boardEnvironment.requeueStep, { reportFailure: false });
  const retryCi = useAtomCommand(boardEnvironment.retryCi, { reportFailure: false });
  const startStageThread = useAtomCommand(boardEnvironment.startStageThread, {
    reportFailure: false,
  });
  const mergeCard = useAtomCommand(boardEnvironment.mergeCardPullRequest, {
    reportFailure: false,
  });
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const approvePlans = useAtomCommand(boardEnvironment.approvePlans, { reportFailure: false });
  const moveCard = useAtomCommand(boardEnvironment.moveCard, { reportFailure: false });
  const stageList = useAtomValue(boardEnvironment.stageListAtom(boardEnvironmentId));
  const projectStageConfigs = useAtomValue(
    boardEnvironment.projectStageConfigsAtom(boardEnvironmentId),
  );
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const threadActions = useThreadActions();

  const report = (title: string) => (result: { readonly _tag: string }) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      boardToast({ title, description: describeBoardCommandFailure(result), tone: "error" });
      return false;
    }
    return result._tag === "Success";
  };

  const threadRef = (item: BoardInboxThreadItem) =>
    scopeThreadRef(item.environmentId as EnvironmentId, item.threadId as ThreadId);

  const snooze = async (item: BoardInboxItem, until: number): Promise<boolean> => {
    if (item.kind === "thread") {
      return report("The thread was not snoozed")(
        await threadActions.snoozeThread(threadRef(item), isoOf(until)),
      );
    }
    const ok = report("The item was not snoozed")(
      await snoozeCard({
        environmentId: boardEnvironmentId,
        input: {
          itemKey: item.key,
          until: isoOf(until),
          ...(item.waitingSince === null ? {} : { waitingSince: item.waitingSince }),
        },
      }),
    );
    if (!ok) return false;
    showThreadUndoNotice({
      action: "Snoozed",
      claim: ThreadUndo.begin("inbox-snooze", item.key),
      undo: () => unsnoozeCard({ environmentId: boardEnvironmentId, input: { itemKey: item.key } }),
      failureTitle: "The snooze was not undone",
      inbox: {
        summary: `Snoozed ${item.cardKey}`,
        undone: `${item.cardKey} is back in the inbox`,
        expiresMs: INBOX_UNDO_MS,
      },
    });
    return true;
  };

  const unsnooze = async (item: BoardInboxItem): Promise<boolean> => {
    if (item.kind === "thread") {
      return report("The thread was not woken")(
        await threadActions.unsnoozeThread(threadRef(item)),
      );
    }
    return report("The item was not brought back")(
      await unsnoozeCard({ environmentId: boardEnvironmentId, input: { itemKey: item.key } }),
    );
  };

  /** Acknowledges Info items: cards through the board, plain threads by settling them. */
  const acknowledge = async (items: ReadonlyArray<BoardInboxItem>): Promise<boolean> => {
    const cardKeys = items.flatMap((item) =>
      item.kind === "card" && item.type === "info" ? [item.key] : [],
    );
    const settled = Promise.all(
      items.flatMap((item) =>
        item.kind === "thread"
          ? [threadActions.settleThread(threadRef(item)).then(report("The thread was not settled"))]
          : [],
      ),
    ).then((results) => results.every(Boolean));
    if (cardKeys.length === 0) return settled;
    let ok = true;
    // A failed batch still leaves the earlier ones acknowledged, and those keep their Undo.
    const acknowledged: Array<string> = [];
    for (const itemKeys of keyBatches(cardKeys)) {
      ok = report("Not acknowledged")(
        await acknowledgeCards({ environmentId: boardEnvironmentId, input: { itemKeys } }),
      );
      if (!ok) break;
      acknowledged.push(...itemKeys);
    }
    if (acknowledged.length === 0) {
      await settled;
      return false;
    }
    const only = items.find((item) => item.key === acknowledged[0]);
    const summary =
      acknowledged.length === 1 && only?.kind === "card"
        ? `Acknowledged ${only.cardKey}`
        : `Acknowledged ${acknowledged.length} items`;
    showThreadUndoNotice({
      action: "Settled",
      claim: ThreadUndo.begin("inbox-acknowledge", acknowledged.join(",")),
      undo: async () => {
        const [first = acknowledged, ...rest] = keyBatches(acknowledged);
        const unacknowledge = (itemKeys: ReadonlyArray<string>) =>
          unacknowledgeCards({ environmentId: boardEnvironmentId, input: { itemKeys } });
        let result = await unacknowledge(first);
        for (const itemKeys of rest) {
          if (result._tag !== "Success") break;
          result = await unacknowledge(itemKeys);
        }
        return result;
      },
      failureTitle: "The acknowledgement was not undone",
      inbox: { summary, undone: "Back in the inbox", expiresMs: INBOX_UNDO_MS },
    });
    return (await settled) && ok;
  };

  /** Archives a plain thread; never deletes. Its undo is unarchive. A stalled thread is still
      running, which archive refuses, so its Cancel stops the run and keeps the thread. */
  const eliminateThread = async (item: BoardInboxThreadItem): Promise<boolean> => {
    if (item.type === "stalled") {
      return report("The run was not stopped")(
        await interruptTurn({
          environmentId: item.environmentId as EnvironmentId,
          input: { threadId: item.threadId as ThreadId },
        }),
      );
    }
    // Archive reports success for a thread it cannot find; nothing was archived then.
    if (readThreadShell(threadRef(item)) === null) {
      boardToast({
        title: "The thread was not archived",
        description: "It is no longer on this device.",
        tone: "error",
      });
      return false;
    }
    return report("The thread was not archived")(
      await threadActions.archiveThread(threadRef(item)),
    );
  };

  /** Starts a card's Eliminate: the board commits it once the undo window has passed, so the
      toast's Undo is `uneliminate`, never an unarchive. */
  const eliminateCard = async (item: BoardInboxCardItem): Promise<boolean> => {
    const ok = report("The card was not eliminated")(
      await eliminateCardCommand({
        environmentId: boardEnvironmentId,
        input: { cardId: item.cardId, confirmCardKey: item.cardKey },
      }),
    );
    if (!ok) return false;
    showThreadUndoNotice({
      action: "Archived",
      claim: ThreadUndo.begin("inbox-eliminate", item.cardId),
      undo: () =>
        uneliminateCard({ environmentId: boardEnvironmentId, input: { cardId: item.cardId } }),
      failureTitle: "The eliminate was not undone",
      inbox: {
        summary: `Eliminating ${item.cardKey}`,
        undone: `${item.cardKey} is back`,
        expiresMs: BOARD_ELIMINATE_UNDO_MS,
      },
    });
    return true;
  };

  const retry = async (item: BoardInboxCardItem): Promise<boolean> => {
    const action = boardInboxRetryAction(item);
    if (action === null) return false;
    const input = { environmentId: boardEnvironmentId, input: { cardId: item.cardId } };
    if (action === "retry-ci") return report("CI could not be retried")(await retryCi(input));
    if (action === "restart-stage") {
      return report("The stage could not be restarted")(await startStageThread(input));
    }
    return report("The step could not be continued")(await requeueStep(input));
  };

  /** Restarts a stalled card's stage on a fresh thread (T3O-161). */
  const restartStep = async (item: BoardInboxCardItem): Promise<boolean> =>
    report("The step could not be restarted")(
      await startStageThread({ environmentId: boardEnvironmentId, input: { cardId: item.cardId } }),
    );

  /** A stalled card step with no live thread to nudge goes back in the queue. */
  const requeue = async (item: BoardInboxCardItem): Promise<boolean> =>
    report("The step could not be continued")(
      await requeueStep({ environmentId: boardEnvironmentId, input: { cardId: item.cardId } }),
    );

  const merge = async (item: BoardInboxCardItem): Promise<boolean> =>
    report("The pull request was not merged")(
      await mergeCard({ environmentId: boardEnvironmentId, input: { cardId: item.cardId } }),
    );

  /** The split gate's approve, with the card's own split recommendation for the group. */
  const approveSplit = async (item: BoardInboxCardItem): Promise<boolean> =>
    report("The split was not approved")(
      await approvePlans({ environmentId: boardEnvironmentId, input: { cardId: item.cardId } }),
    );

  /** Signs off a plan the way a person does on the board: the card moves to the next stage. */
  const signOffPlan = async (item: BoardInboxCardItem): Promise<boolean> => {
    const toStage = boardNextStageId(
      { stages: stageList, projectStageConfigs, cards: [] },
      item.stageId as BoardStageId,
      item.projectId as ProjectId,
    );
    if (toStage === null) return false;
    return report("The plan was not signed off")(
      await moveCard({
        environmentId: boardEnvironmentId,
        input: { cardId: item.cardId, toStage },
      }),
    );
  };

  const answerApproval = async (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) =>
    report("The approval was not sent")(
      await respondToApproval({ environmentId, input: { threadId, requestId, decision } }),
    );

  const answerQuestion = async (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    answers: Record<string, string | ReadonlyArray<string>>,
  ) =>
    report("The answer was not sent")(
      await respondToUserInput({
        environmentId,
        input: { threadId, requestId, answers: answers as Record<string, string> },
      }),
    );

  /** Sends a turn to a thread: Send instruction, and a reply to a question asked in prose. */
  const sendInstruction = async (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    text: string,
    modes: BoardInboxThreadModes,
  ) =>
    report("The instruction was not sent")(
      await startTurn({
        environmentId,
        input: {
          threadId,
          message: { messageId: newMessageId(), role: "user", text, attachments: [] },
          runtimeMode: modes.runtimeMode,
          interactionMode: modes.interactionMode,
          createdAt: new Date().toISOString(),
        },
      }),
    );

  return {
    snooze,
    unsnooze,
    acknowledge,
    eliminateThread,
    eliminateCard,
    retry,
    restartStep,
    requeue,
    merge,
    approveSplit,
    signOffPlan,
    answerApproval,
    answerQuestion,
    sendInstruction,
  };
}
