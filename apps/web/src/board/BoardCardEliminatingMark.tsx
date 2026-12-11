/**
 * T3o: the "Eliminating…" mark a card wears during Eliminate's undo window (T3O-159). It is the
 * undo itself, so the card face, list row and detail can all take it back. Red like the Eliminate
 * button that started it: it marks a pending action, not a work state.
 */
import type { BoardCardId } from "@t3tools/contracts";
import { Undo2Icon } from "lucide-react";

import { cn } from "../lib/utils";
import { boardEnvironment } from "../state/board";
import { useAtomCommand } from "../state/use-atom-command";
import { BoardHint } from "./BoardHint";
import { describeBoardCommandFailure } from "./boardCommandFeedback";
import { boardToast } from "./boardToast";
import { useBoardEnvironment } from "./useBoardEnvironmentId";

export function BoardCardEliminatingMark({
  cardId,
  className,
}: {
  readonly cardId: BoardCardId;
  readonly className?: string;
}) {
  const environment = useBoardEnvironment();
  const uneliminate = useAtomCommand(boardEnvironment.uneliminateCard, { reportFailure: false });
  const undo = () => {
    if (environment.kind !== "ready") return;
    void uneliminate({ environmentId: environment.environmentId, input: { cardId } }).then(
      (result) => {
        if (result._tag !== "Failure") return;
        boardToast({
          title: "The eliminate was not undone",
          description: describeBoardCommandFailure(result),
          tone: "error",
        });
      },
    );
  };
  return (
    <BoardHint label="Being eliminated. Undo to keep the card">
      <button
        className={cn(
          "inline-flex h-4 shrink-0 cursor-pointer items-center gap-0.5 rounded border border-destructive/40 px-1.5 font-medium text-board-10 text-destructive-foreground hover:bg-destructive/8",
          className,
        )}
        onClick={(event) => {
          event.stopPropagation();
          undo();
        }}
        onKeyDown={(event) => event.stopPropagation()}
        type="button"
      >
        Eliminating…
        <Undo2Icon aria-hidden className="size-2.5" />
        <span className="sr-only">Undo</span>
      </button>
    </BoardHint>
  );
}
