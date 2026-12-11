/**
 * T3o: the board card's context menu on the board and the list (T3O-160): Park in Later, Park in
 * Someday/Maybe, and Promote or a move between lists for a parked card. Right-click, Shift+F10 or
 * the menu key opens it, through the app's own context menu.
 */
import type { BoardCardShell } from "@t3tools/contracts";
import type { MouseEvent as ReactMouseEvent } from "react";

import { contextMenuSourceOf } from "../contextMenuSource";
import { readLocalApi } from "../localApi";
import { boardCardShellPark } from "./boardCardPark";
import { useBoardCardParkActions } from "./useBoardCardParkActions";
import { useBoardEnvironment } from "./useBoardEnvironmentId";

type ParkMenuId = "park-later" | "park-someday" | "promote" | "move-later" | "move-someday";

/** The menu's rows for a card: what a parked card offers, or the two parks. */
function boardCardParkMenuItems(
  card: Pick<BoardCardShell, "suspension" | "park">,
): ReadonlyArray<{ readonly id: ParkMenuId; readonly label: string }> {
  if (card.suspension === "eliminating") return [];
  const park = boardCardShellPark(card);
  if (park === null) {
    return [
      { id: "park-later", label: "Park in Later" },
      { id: "park-someday", label: "Park in Someday/Maybe" },
    ];
  }
  return [
    { id: "promote", label: "Promote" },
    park.list === "later"
      ? { id: "move-someday", label: "Move to Someday/Maybe" }
      : { id: "move-later", label: "Move to Later" },
  ];
}

/** Opens the park menu for a card; does nothing for a group or split parent, which parks its
    children instead, for a done card, and for a card being eliminated. */
export function useBoardCardParkMenu() {
  const environment = useBoardEnvironment();
  const actions = useBoardCardParkActions(
    environment.kind === "ready" ? environment.environmentId : null,
  );
  return (
    event: ReactMouseEvent,
    card: Pick<BoardCardShell, "cardId" | "key" | "suspension" | "park">,
    options: { readonly parent: boolean; readonly done: boolean },
  ) => {
    if (options.parent) return;
    const items = boardCardParkMenuItems(card);
    // A done card has nothing left to park; one parked before that rule can still be promoted.
    if (options.done && boardCardShellPark(card) === null) return;
    const api = readLocalApi();
    if (items.length === 0 || !api) return;
    event.preventDefault();
    event.stopPropagation();
    const source = contextMenuSourceOf(event);
    const position = { x: event.clientX, y: event.clientY };
    const target = { cardId: card.cardId, key: card.key };
    void api.contextMenu.show([...items], position, source).then((clicked) => {
      if (clicked === "park-later") void actions.park(target, "later");
      else if (clicked === "park-someday") void actions.park(target, "someday");
      else if (clicked === "promote") void actions.promote(target);
      else if (clicked === "move-later") void actions.setPark(target, { list: "later" });
      else if (clicked === "move-someday") void actions.setPark(target, { list: "someday" });
    });
  };
}
