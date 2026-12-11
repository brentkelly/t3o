/**
 * T3o: Park in Later, Park in Someday/Maybe and Promote, from any surface (T3O-160). A park's undo
 * is a promote. The inbox shows its own 8-second undo notice; elsewhere a toast carries Undo.
 */
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  BOARD_PARK_UNDO_MS,
  type BoardCardId,
  type BoardParkList,
  type EnvironmentId,
} from "@t3tools/contracts";

import { showThreadUndoNotice } from "../hooks/showThreadUndoNotice";
import { boardEnvironment } from "../state/board";
import { useAtomCommand } from "../state/use-atom-command";
import { BOARD_PARK_LIST_LABELS } from "./boardCardPark";
import { describeBoardCommandFailure } from "./boardCommandFeedback";
import { boardToast } from "./boardToast";

export interface BoardParkTarget {
  readonly cardId: BoardCardId;
  readonly key: string;
}

export function useBoardCardParkActions(environmentId: EnvironmentId | null) {
  const parkCommand = useAtomCommand(boardEnvironment.parkCard, { reportFailure: false });
  const promoteCommand = useAtomCommand(boardEnvironment.promoteCard, { reportFailure: false });
  const setParkCommand = useAtomCommand(boardEnvironment.setCardPark, { reportFailure: false });

  const report = (title: string) => (result: { readonly _tag: string }) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      boardToast({ title, description: describeBoardCommandFailure(result), tone: "error" });
      return false;
    }
    return result._tag === "Success";
  };

  const promote = async (card: BoardParkTarget): Promise<boolean> => {
    if (environmentId === null) return false;
    return report(`${card.key} was not promoted`)(
      await promoteCommand({ environmentId, input: { cardId: card.cardId } }),
    );
  };

  const park = async (
    card: BoardParkTarget,
    list: BoardParkList,
    options: {
      readonly until?: string;
      readonly parkedAt?: string;
      readonly notice?: "inbox" | "toast" | "none";
    } = {},
  ): Promise<boolean> => {
    if (environmentId === null) return false;
    const ok = report(`${card.key} was not parked`)(
      await parkCommand({
        environmentId,
        input: {
          cardId: card.cardId,
          list,
          ...(options.until === undefined ? {} : { until: options.until }),
          ...(options.parkedAt === undefined ? {} : { parkedAt: options.parkedAt }),
        },
      }),
    );
    if (!ok || options.notice === "none") return ok;
    const summary = `Parked ${card.key} in ${BOARD_PARK_LIST_LABELS[list]}`;
    if (options.notice === "inbox") {
      showThreadUndoNotice({
        action: "Snoozed",
        claim: ThreadUndo.begin("inbox-park", card.cardId),
        undo: () => promoteCommand({ environmentId, input: { cardId: card.cardId } }),
        failureTitle: "The park was not undone",
        inbox: { summary, undone: `${card.key} is back`, expiresMs: BOARD_PARK_UNDO_MS },
      });
    } else {
      boardToast({ title: summary, action: { label: "Undo", run: () => void promote(card) } });
    }
    return true;
  };

  const setPark = async (
    card: BoardParkTarget,
    patch: { readonly list?: BoardParkList; readonly until?: string | null },
  ): Promise<boolean> => {
    if (environmentId === null) return false;
    return report(`${card.key} was not changed`)(
      await setParkCommand({ environmentId, input: { cardId: card.cardId, ...patch } }),
    );
  };

  return { park, promote, setPark };
}
