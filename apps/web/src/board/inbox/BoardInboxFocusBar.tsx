/**
 * T3o: the inbox header's second row (T3O-161): the focus cards, a picker to add one, and how
 * long card requests have waited on a person over the last week, from the server's wait log.
 */
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  BOARD_INBOX_BLOCKING_TYPES,
  type BoardCardId,
  type BoardCardShell,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { CrosshairIcon, XIcon } from "lucide-react";
import { useEffect } from "react";

import { boardEnvironment } from "../../state/board";
import { BoardHint } from "../BoardHint";
import { BoardSearchAddPicker } from "../BoardSearchAddPicker";
import { useBoardCardFocus } from "../useBoardCardFocus";
import { boardInboxMeasuresLabel } from "./boardInboxPresentation";
import type { BoardInboxView } from "./useBoardInbox";

/** The server logs a request on its 30s tick, so the measures are re-read just after it. */
const MEASURES_REFRESH_DELAY_MS = 35_000;

export function BoardInboxFocusBar({
  view,
  environmentId,
  inScope,
}: {
  readonly view: BoardInboxView;
  readonly environmentId: EnvironmentId;
  readonly inScope: (projectId: ProjectId) => boolean;
}) {
  const board = useAtomValue(boardEnvironment.boardAtom(environmentId));
  const measuresAtom = boardEnvironment.inboxMeasuresAtom({ environmentId, input: {} });
  const measuresResult = useAtomValue(measuresAtom);
  const refreshMeasures = useAtomRefresh(measuresAtom);
  const requestKeys = view.ranked
    .filter((item) => item.kind === "card" && BOARD_INBOX_BLOCKING_TYPES.has(item.type))
    .map((item) => item.key)
    .sort()
    .join("|");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: re-reads the server's measures once its tick has logged a request opening or closing
  useEffect(() => {
    const timer = setTimeout(refreshMeasures, MEASURES_REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `requestKeys` is the trigger: a request opened or closed.
  }, [requestKeys, refreshMeasures]);
  const measures = Option.getOrNull(AsyncResult.value(measuresResult));
  const toggleFocus = useBoardCardFocus(environmentId);
  const cards = board?.cards ?? [];
  const doneStageId = view.stages.find((stage) => stage.role === "done")?.stageId ?? null;
  const focused = cards.filter((card) => view.focusCardIds.has(card.cardId));
  const options = cards
    .filter(
      (card: BoardCardShell) =>
        card.archivedAt === null &&
        card.stage !== doneStageId &&
        !view.focusCardIds.has(card.cardId) &&
        inScope(card.projectId),
    )
    .map((card) => ({ id: card.cardId, key: card.key, title: card.title }));
  const label = boardInboxMeasuresLabel(measures);
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-board-11-5 text-muted-foreground">
      <span className="font-medium">Focus</span>
      {focused.map((card) => (
        <span
          className="inline-flex max-w-56 items-center gap-1 rounded-full border border-info/40 bg-info/8 py-0.5 pr-0.5 pl-2 text-foreground"
          key={card.cardId}
        >
          <CrosshairIcon aria-hidden className="size-3 shrink-0 text-info-foreground" />
          <span className="shrink-0 font-medium">{card.key}</span>
          <span className="min-w-0 truncate">{card.title}</span>
          <BoardHint label="Clear focus">
            <button
              aria-label={`Clear focus on ${card.key}`}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-accent max-sm:size-8"
              onClick={() => toggleFocus(card.cardId as BoardCardId, false)}
              type="button"
            >
              <XIcon aria-hidden className="size-3" />
            </button>
          </BoardHint>
        </span>
      ))}
      <BoardSearchAddPicker
        label="Add focus card"
        onPick={(id) => toggleFocus(id as BoardCardId, true)}
        options={options}
        placeholder="Search cards…"
      />
      <span className="flex-1" />
      <BoardHint label="How long card requests waited on a person over the last 7 days">
        <span className="tabular-nums">Card requests, 7 days: {label ?? "none closed yet"}</span>
      </BoardHint>
    </div>
  );
}
