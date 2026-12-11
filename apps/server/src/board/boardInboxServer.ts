// T3o: the inbox as the server derives it (T3O-161). `boardCardShellFromCard` sets no step
// fields, so this joins the step row through the snapshot's own `boardStepShellFields` and the
// card's thread state, then runs the client's classifier.
import {
  BOARD_SEED_STAGES,
  boardCardInboxItem,
  boardCardShellFromCard,
  boardCardStepState,
  boardShellAutoMergeArmedByCard,
  boardStepShellFields,
  deriveBoardCardPlanProgress,
  rankBoardInboxItems,
  boardInboxFocusCardIds,
  type BoardCard,
  type BoardCardShell,
  type BoardCardStallSilence,
  type BoardCardStepState,
  type BoardInboxCardItem,
  type BoardState,
  type BoardThreadStateSource,
} from "@t3tools/contracts";

import type { BoardThreadState } from "./ThreadGateway.ts";

/** The gateway's thread state as the card shell's thread-derived fields read it. */
export function boardThreadStateSource(state: BoardThreadState): BoardThreadStateSource {
  return {
    hasPendingUserInput: state.awaitingUserInput,
    hasPendingApprovals: state.awaitingPermission,
    session: { status: state.sessionStatus },
    backgroundLiveness: state.backgroundWork,
    pendingRequestAt: state.pendingRequestAt ?? null,
  };
}

/** Every live card's shell with its step row and thread state joined, plan progress applied. */
export function boardCardInboxShellsForServer(input: {
  readonly board: BoardState;
  readonly threadOf: (card: BoardCard) => BoardThreadStateSource | null;
}): ReadonlyArray<BoardCardShell> {
  const stages = input.board.stages ?? BOARD_SEED_STAGES;
  const live = input.board.cards.filter((card) => card.archivedAt === null);
  const shells = live.map((card): BoardCardShell => ({
    ...boardCardShellFromCard(card, input.threadOf(card)),
    ...stepShellFields(input.board, card.id),
  }));
  const progress = deriveBoardCardPlanProgress({ cards: shells, stages });
  if (progress.size === 0) return shells;
  return shells.map((shell) => {
    const counts = progress.get(shell.cardId);
    return counts === undefined
      ? shell
      : { ...shell, planTotal: counts.total, planDone: counts.done };
  });
}

/** Present on the shell only when true, as `makeBoardCardShell` writes them. */
const TRUE_ONLY_FIELDS = new Set(["stepChecksFix", "forceStart"]);

/** The live step row's shell fields, as `makeBoardCardShell` would write them: a key-optional
    field rests as an absent key, never null (or false, for the true-only flags). */
function stepShellFields(board: BoardState, cardId: BoardCard["id"]): Partial<BoardCardShell> {
  return Object.fromEntries(
    Object.entries(boardStepShellFields(boardCardStepState(board, cardId))).filter(
      ([key, value]) =>
        value !== undefined && value !== null && !(TRUE_ONLY_FIELDS.has(key) && value === false),
    ),
  ) as Partial<BoardCardShell>;
}

export interface BoardInboxServerInput {
  readonly board: BoardState;
  /** The merge stage's board-wide auto-merge, as the client's observer resolves it. */
  readonly boardWideAutoMerge: boolean;
  readonly epoch: string | null;
  readonly acknowledged: ReadonlySet<string>;
  readonly threadOf: (card: BoardCard) => BoardThreadStateSource | null;
  /** A running step's silence; omitted, a running step's stall stays held back. */
  readonly silenceOf?: (step: BoardCardStepState) => BoardCardStallSilence | null;
}

/** Every card item, ranked, before snoozes and the settle grace apply. */
export function boardCardInboxItemsForServer(
  input: BoardInboxServerInput,
): ReadonlyArray<BoardInboxCardItem> {
  const shells = boardCardInboxShellsForServer(input);
  const stages = input.board.stages ?? BOARD_SEED_STAGES;
  const armed = boardShellAutoMergeArmedByCard({ shells, boardWide: input.boardWideAutoMerge });
  const parents = new Set(
    shells.flatMap((shell) => (shell.parentCardId === undefined ? [] : [shell.parentCardId])),
  );
  const items: Array<BoardInboxCardItem> = [];
  for (const card of shells) {
    const step = boardCardStepState(input.board, card.cardId);
    const item = boardCardInboxItem(card, {
      stages,
      autoMergeArmed: armed.get(String(card.cardId)) === true,
      isGroup: card.group !== undefined || parents.has(card.cardId),
      // The server reads no idle time, so no settle grace applies; the log opens within a tick.
      threadIdleSince: null,
      epoch: input.epoch,
      acknowledged: input.acknowledged,
      stallSilence: step === null || input.silenceOf === undefined ? null : input.silenceOf(step),
    });
    if (item !== null) items.push(item);
  }
  return rankBoardInboxItems(items, {
    stages,
    focusCardIds: boardInboxFocusCardIds(shells),
  });
}
