/**
 * T3o: set and clear a card's focus (T3O-161), one hook for the inbox header, the card detail,
 * the card menu and the Working list, so each says the same thing when the server refuses.
 */
import type { BoardCardId, EnvironmentId } from "@t3tools/contracts";

import { boardEnvironment } from "../state/board";
import { useAtomCommand } from "../state/use-atom-command";

export function useBoardCardFocus(environmentId: EnvironmentId | null) {
  const setFocus = useAtomCommand(boardEnvironment.setCardFocus);
  const clearFocus = useAtomCommand(boardEnvironment.clearCardFocus);
  return (cardId: BoardCardId, focus: boolean) => {
    if (environmentId === null) return;
    const command = focus ? setFocus : clearFocus;
    void command({ environmentId, input: { cardId } });
  };
}
