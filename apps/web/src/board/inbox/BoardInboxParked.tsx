/**
 * T3o: the inbox's parked lists and review reminders (T3O-160). Later and Someday/Maybe sit behind
 * header pills; a due review shows as the last row of Needs you, and an overdue one as an amber
 * chip in the header.
 */
import {
  BOARD_INBOX_REVIEW_SNOOZE_MAX_MS,
  type BoardCardShell,
  type BoardInboxReviewItem,
  type BoardParkList,
  type BoardStageDefinition,
  type EnvironmentId,
  type ProjectIconColor,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";

import { boardEnvironment } from "../../state/board";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  BOARD_PARK_LIST_LABELS,
  boardCardShellPark,
  boardParkDate,
  boardParkedAgo,
} from "../boardCardPark";
import { boardStageLabel } from "../boardStages";
import { useBoardCardParkActions } from "../useBoardCardParkActions";
import { BoardInboxCardKeyTag } from "./BoardInboxRow";
import { boardInboxAge } from "./boardInboxPresentation";
import type { BoardInboxParkedList } from "./useBoardInbox";

const DAY_MS = 24 * 60 * 60 * 1000;

/** What a parked card kept: its pull request, or its branch and worktree. */
function boardParkedKept(card: Pick<BoardCardShell, "hasPr">): string {
  return card.hasPr ? "PR kept" : "Branch kept";
}

/** One parked card's facts: where it stopped, what it kept, how long ago, and its return date. */
export function BoardParkedFacts({
  card,
  stages,
  now,
}: {
  readonly card: BoardCardShell;
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  readonly now: number;
}) {
  const park = boardCardShellPark(card);
  if (park === null) return null;
  return (
    <span className="min-w-0 truncate text-board-11-5 text-muted-foreground">
      Stopped in {boardStageLabel(stages, card.stage)} · {boardParkedKept(card)} · parked{" "}
      {boardParkedAgo(park.at, now)}
      {park.until === null ? "" : ` · returns ${boardParkDate(park.until)}`}
    </span>
  );
}

export function BoardInboxParkedList({
  list,
  parked,
  stages,
  now,
  environmentId,
  accentNameFor,
  inScope,
  scoped,
}: {
  readonly list: BoardParkList;
  readonly parked: BoardInboxParkedList;
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  readonly now: number;
  readonly environmentId: EnvironmentId;
  readonly accentNameFor: (projectId: ProjectId) => ProjectIconColor | null;
  readonly inScope: (projectId: string) => boolean;
  /** A project filter is on: the review still covers every project, so it says so. */
  readonly scoped: boolean;
}) {
  const navigate = useNavigate();
  const { promote } = useBoardCardParkActions(environmentId);
  const cards = [...parked.undated, ...parked.dated].filter((card) => inScope(card.projectId));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5 text-board-11-5 text-muted-foreground">
        <p className="flex-1">
          {list === "later"
            ? "Later holds cards you mean to come back to. Nothing runs on them, and they keep their branch and PR. Promote puts one back in its queue."
            : "Someday/Maybe holds cards that may never happen. Nothing runs on them. Review the list now and then, and eliminate what you no longer want."}
        </p>
        {parked.undated.length > 0 ? (
          <button
            className="shrink-0 font-medium text-foreground hover:underline"
            onClick={() => void navigate({ to: "/inbox/review/$list", params: { list } })}
            type="button"
          >
            {scoped ? "Review all projects" : "Review"}
          </button>
        ) : null}
      </div>
      {cards.length === 0 ? (
        <p className="p-6 text-center text-board-13 text-muted-foreground">
          Nothing is parked in {BOARD_PARK_LIST_LABELS[list]}.
        </p>
      ) : (
        cards.map((card) => (
          <div
            className="flex min-w-0 items-center gap-2 border-b border-border/60 px-3 py-2.5 max-sm:min-h-14"
            key={card.cardId}
          >
            <BoardInboxCardKeyTag
              accentNameFor={accentNameFor}
              cardKey={card.key}
              projectId={card.projectId}
            />
            <button
              className="flex min-w-0 flex-1 flex-col items-start text-left"
              onClick={() => void navigate({ to: "/board", search: { card: card.cardId } })}
              type="button"
            >
              <span className="w-full truncate text-board-13 text-foreground">{card.title}</span>
              <BoardParkedFacts card={card} now={now} stages={stages} />
            </button>
            <button
              className="inline-flex min-h-8 shrink-0 items-center rounded-md border border-input px-2.5 font-medium text-board-12 text-foreground hover:bg-accent max-sm:min-h-11"
              onClick={() => void promote(card)}
              type="button"
            >
              Promote
            </button>
          </div>
        ))
      )}
    </div>
  );
}

/** A due review reminder, the last row of Needs you. */
export function BoardInboxReviewRow({
  item,
  environmentId,
  now,
  scoped,
}: {
  readonly item: BoardInboxReviewItem;
  readonly environmentId: EnvironmentId;
  readonly now: number;
  /** A project filter is on; the reminder counts every project, so it says so. */
  readonly scoped: boolean;
}) {
  const navigate = useNavigate();
  const snooze = useAtomCommand(boardEnvironment.snoozeInboxReview);
  const days = Math.max(0, Math.floor((now - Date.parse(item.oldestAt ?? "")) / DAY_MS)) || 0;
  return (
    <div
      className="flex min-w-0 items-center gap-2 border-b border-border/60 px-3 py-2.5 max-sm:min-h-14"
      data-inbox-review={item.list}
    >
      <span
        className={
          item.overdue
            ? "shrink-0 rounded-md bg-warning/15 px-1.5 font-medium text-board-11 leading-4.5 text-warning-foreground"
            : "shrink-0 rounded-md bg-accent px-1.5 font-medium text-board-11 leading-4.5 text-muted-foreground"
        }
      >
        {item.overdue ? "Review overdue" : "Review"}
      </span>
      <button
        className="min-w-0 flex-1 truncate text-left text-board-13 text-foreground"
        onClick={() => void navigate({ to: "/inbox/review/$list", params: { list: item.list } })}
        type="button"
      >
        Review {BOARD_PARK_LIST_LABELS[item.list]}: {item.count}{" "}
        {item.count === 1 ? "card" : "cards"}
        {scoped ? " across all projects" : ""}, oldest parked {days} {days === 1 ? "day" : "days"}{" "}
        ago
      </button>
      <button
        className="inline-flex min-h-8 shrink-0 items-center rounded-md px-2 font-medium text-board-12 text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-11"
        onClick={() =>
          void snooze({
            environmentId,
            input: {
              list: item.list,
              until: new Date(now + BOARD_INBOX_REVIEW_SNOOZE_MAX_MS).toISOString(),
            },
          })
        }
        type="button"
      >
        Tomorrow
      </button>
    </div>
  );
}

/** The header chips for overdue reviews, one per list: amber, because a list left unreviewed is
    stuck. Each names how many cards wait and how long the oldest has. */
export function BoardInboxOverdueReviewChip({
  overdue,
  now,
  scoped,
}: {
  readonly overdue: ReadonlyArray<BoardInboxReviewItem>;
  readonly now: number;
  readonly scoped: boolean;
}) {
  const navigate = useNavigate();
  return overdue.map((item) => {
    const oldest = item.oldestAt === null ? Number.NaN : Date.parse(item.oldestAt);
    return (
      <button
        className="inline-flex min-h-8 items-center gap-1 rounded-full bg-warning/15 px-3 font-medium text-board-12 text-warning-foreground hover:bg-warning/25 max-sm:min-h-11"
        key={item.list}
        onClick={() => void navigate({ to: "/inbox/review/$list", params: { list: item.list } })}
        type="button"
      >
        {BOARD_PARK_LIST_LABELS[item.list]} review overdue · {item.count}{" "}
        {item.count === 1 ? "card" : "cards"}
        {scoped ? " in all projects" : null}
        {Number.isFinite(oldest) ? `, oldest ${boardInboxAge(oldest, now)}` : null}
      </button>
    );
  });
}
