/**
 * T3o: the "Parked · Later" mark a parked card wears on its face, list row and detail (T3O-160).
 * Neutral, as the suspension slot is: nothing runs and nothing is needed from a human until
 * someone promotes it, which the card's menus offer.
 */
import type { BoardParkList } from "@t3tools/contracts";

import { cn } from "../lib/utils";
import { BoardHint } from "./BoardHint";
import { BOARD_PARK_LIST_LABELS, boardParkDate, boardParkMarkLabel } from "./boardCardPark";

export function BoardCardParkedMark({
  park,
  className,
}: {
  readonly park: {
    readonly list: BoardParkList;
    readonly at: string;
    readonly until: string | null;
  };
  readonly className?: string;
}) {
  const label = boardParkMarkLabel(park);
  const hint =
    `Parked in ${BOARD_PARK_LIST_LABELS[park.list]} on ${boardParkDate(park.at)}. ` +
    (park.until === null
      ? "It stays where it stopped until someone promotes it."
      : `It skips reviews until ${boardParkDate(park.until)}, then returns to Later.`);
  return (
    <BoardHint label={hint}>
      <span
        aria-label={label}
        className={cn(
          "inline-flex h-4 shrink-0 items-center rounded border border-border bg-muted px-1.5 font-medium text-board-10 text-muted-foreground",
          className,
        )}
      >
        {label}
      </span>
    </BoardHint>
  );
}
