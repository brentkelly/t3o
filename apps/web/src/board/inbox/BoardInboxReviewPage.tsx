/**
 * T3o: the review of a parked list (T3O-160). Each undated card, oldest first, gets one decision:
 * Promote, Keep, Move to the other list, Eliminate, or Park until a date. A decided row stays on
 * screen with its result and an Undo. Review done restarts the list's reminder. Later's weekly
 * review also shows what is snoozed, so one pass covers everything put off.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  BOARD_ELIMINATE_UNDO_MS,
  type BoardCardId,
  type BoardCardShell,
  type BoardParkList,
  type ProjectId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Checkbox } from "../../components/ui/checkbox";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../../components/ui/sheet";
import { SidebarInset } from "../../components/ui/sidebar";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { boardEnvironment } from "../../state/board";
import { environmentProjects } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { BOARD_PARK_LIST_LABELS, boardCardShellPark, boardParkUntilPreset } from "../boardCardPark";
import { describeBoardCommandFailure } from "../boardCommandFeedback";
import { boardToast } from "../boardToast";
import { BoardTopBar } from "../BoardTopBar";
import { projectIconColorOf } from "../projectAccent";
import { useBoardCardParkActions } from "../useBoardCardParkActions";
import { BoardParkedFacts } from "./BoardInboxParked";
import { BoardInboxCardKeyTag, BoardInboxTag, BoardInboxTypeLabel } from "./BoardInboxRow";
import { boardInboxReturnLabel } from "./boardInboxPresentation";
import { useBoardInbox, type BoardInboxView } from "./useBoardInbox";
import { useBoardInboxActions } from "./useBoardInboxActions";
import { isTypingTarget } from "./inboxDom";

const OTHER_LIST: Readonly<Record<BoardParkList, BoardParkList>> = {
  later: "someday",
  someday: "later",
};

type BoardReviewDecision = "promoted" | "kept" | "moved" | "eliminated" | "dated";

/** A decided row's result, in words. */
function boardReviewResultLabel(decision: BoardReviewDecision, list: BoardParkList): string {
  switch (decision) {
    case "promoted":
      return "Promoted";
    case "kept":
      return "Kept";
    case "moved":
      return `Moved to ${BOARD_PARK_LIST_LABELS[OTHER_LIST[list]]}`;
    case "eliminated":
      return "Eliminated";
    case "dated":
      return "Parked until a date";
  }
}

/** The row key for a review action, read from `event.code` so macOS Option letters still match. */
function boardReviewKeyAction(
  event: Pick<KeyboardEvent, "altKey" | "metaKey" | "ctrlKey" | "code">,
): "promote" | "keep" | "move" | "eliminate" | "until" | "done" | null {
  if (!event.altKey || event.metaKey || event.ctrlKey) return null;
  switch (event.code) {
    case "KeyP":
      return "promote";
    case "KeyK":
      return "keep";
    case "KeyM":
      return "move";
    case "KeyE":
      return "eliminate";
    case "KeyU":
      return "until";
    case "KeyD":
      return "done";
    default:
      return null;
  }
}

interface Decided {
  readonly decision: BoardReviewDecision;
  readonly card: BoardCardShell;
  /** Epoch millis of the decision: an elimination's Undo lasts only the server's window. */
  readonly at: number;
}

function BoardInboxReviewPage({ list }: { readonly list: BoardParkList }) {
  const view = useBoardInbox({ displayTick: true });
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <BoardTopBar mode="inbox" />
        {view === null ? (
          <div className="flex flex-1 items-center justify-center p-6 text-board-13 text-muted-foreground">
            Loading the inbox…
          </div>
        ) : (
          <ReviewSurface key={list} list={list} view={view} />
        )}
      </div>
    </SidebarInset>
  );
}

function ReviewSurface({
  list,
  view,
}: {
  readonly list: BoardParkList;
  readonly view: BoardInboxView;
}) {
  const environmentId = view.boardEnvironmentId;
  const navigate = useNavigate();
  const isPhone = useMediaQuery("(max-width: 639px)");
  const allProjects = useAtomValue(environmentProjects.environmentProjectsAtom(environmentId));
  const accentByProject = new Map(
    allProjects.map((project) => [project.id, projectIconColorOf(project)] as const),
  );
  const accentNameFor = (projectId: ProjectId) => accentByProject.get(projectId) ?? null;
  const parkActions = useBoardCardParkActions(environmentId);
  const inboxActions = useBoardInboxActions(environmentId);
  const eliminateCommand = useAtomCommand(boardEnvironment.eliminateCard, { reportFailure: false });
  const uneliminateCommand = useAtomCommand(boardEnvironment.uneliminateCard, {
    reportFailure: false,
  });
  const reviewDone = useAtomCommand(boardEnvironment.markInboxReviewDone);

  const [decided, setDecided] = useState<ReadonlyMap<BoardCardId, Decided>>(() => new Map());
  const [focusedId, setFocusedId] = useState<BoardCardId | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<BoardCardId>>(() => new Set());
  const [untilFor, setUntilFor] = useState<BoardCardId | null>(null);
  // At phone width a row's actions open in a sheet.
  const [sheetFor, setSheetFor] = useState<BoardCardId | null>(null);
  const [bulkEliminateArmed, setBulkEliminateArmed] = useState(false);
  // Eliminate arms on the first press and runs on the second, as in the inbox.
  const [eliminateArmedFor, setEliminateArmedFor] = useState<BoardCardId | null>(null);

  const parked = view.parked[list];
  // A decided card has usually left the list; it stays on screen, where it was, with its result.
  const live = new Map(parked.undated.map((card) => [card.cardId, card] as const));
  const rows = [
    ...parked.undated,
    ...[...decided.values()]
      .filter((entry) => !live.has(entry.card.cardId))
      .map((entry) => entry.card),
  ].toSorted(
    (a, b) =>
      Date.parse(boardCardShellPark(a)?.at ?? "") - Date.parse(boardCardShellPark(b)?.at ?? ""),
  );
  const focused = rows.find((card) => card.cardId === focusedId) ?? rows[0] ?? null;
  // A card just parked until a date keeps its decided row, with its Undo, rather than a second one.
  const datedRows = parked.dated.filter((card) => !decided.has(card.cardId));

  const decide = (card: BoardCardShell, decision: BoardReviewDecision) => {
    setDecided((previous) =>
      new Map(previous).set(card.cardId, { decision, card, at: Date.now() }),
    );
    // The keys move on to the next open row, so each decision needs no extra arrow key.
    if (focused?.cardId !== card.cardId) return;
    const at = rows.indexOf(card);
    const open = (other: BoardCardShell) =>
      other.cardId !== card.cardId && !decided.has(other.cardId);
    const next = rows.slice(at + 1).find(open) ?? rows.slice(0, Math.max(0, at)).find(open);
    if (next === undefined) return;
    setFocusedId(next.cardId);
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest("[data-review-card]") !== null) {
      active.blur();
    }
    document
      .querySelector(`[data-review-card="${next.cardId}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const forget = (cardId: BoardCardId) =>
    setDecided((previous) => {
      const next = new Map(previous);
      next.delete(cardId);
      return next;
    });

  const eliminate = async (
    card: BoardCardShell,
    options?: { readonly quiet?: boolean },
  ): Promise<boolean> => {
    const result = await eliminateCommand({
      environmentId,
      input: { cardId: card.cardId, confirmCardKey: card.key },
    });
    if (result._tag !== "Success") {
      if (options?.quiet === true) return false;
      boardToast({
        title: `${card.key} was not eliminated`,
        description: describeBoardCommandFailure(result),
        tone: "error",
      });
      return false;
    }
    decide(card, "eliminated");
    return true;
  };

  const act = async (
    card: BoardCardShell,
    action: "promote" | "keep" | "move" | "eliminate",
  ): Promise<void> => {
    if (decided.has(card.cardId)) return;
    if (action === "eliminate" && eliminateArmedFor !== card.cardId) {
      setEliminateArmedFor(card.cardId);
      return;
    }
    setEliminateArmedFor(null);
    setSheetFor(null);
    if (action === "keep") decide(card, "kept");
    else if (action === "promote") {
      if (await parkActions.promote(card)) decide(card, "promoted");
    } else if (action === "move") {
      if (await parkActions.setPark(card, { list: OTHER_LIST[list] })) decide(card, "moved");
    } else {
      await eliminate(card);
    }
  };

  const parkUntil = async (card: BoardCardShell, until: string) => {
    setUntilFor(null);
    setSheetFor(null);
    if (await parkActions.setPark(card, { until })) decide(card, "dated");
  };

  const undo = async (card: BoardCardShell) => {
    const entry = decided.get(card.cardId);
    if (entry === undefined) return;
    // A promote's Undo re-parks it where it was, with its age; the row's Undo is the notice.
    const previousAt = boardCardShellPark(card)?.at;
    const parkedAt = previousAt === undefined ? {} : { parkedAt: previousAt };
    const ok =
      entry.decision === "kept"
        ? true
        : entry.decision === "promoted"
          ? await parkActions.park(card, list, { notice: "none", ...parkedAt })
          : entry.decision === "moved"
            ? await parkActions.setPark(card, { list })
            : entry.decision === "dated"
              ? await parkActions.setPark(card, { until: null })
              : await restore(card);
    if (ok) forget(card.cardId);
  };

  const restore = async (card: BoardCardShell): Promise<boolean> => {
    const result = await uneliminateCommand({ environmentId, input: { cardId: card.cardId } });
    if (result._tag === "Success") return true;
    const entry = decided.get(card.cardId);
    // The board commits no sooner than the window, so a refusal inside it is a failure to
    // retry: keep the Undo, the only way left to stop the archive.
    if (entry !== undefined && Date.now() < entry.at + BOARD_ELIMINATE_UNDO_MS) {
      boardToast({
        title: `${card.key} was not brought back`,
        description: describeBoardCommandFailure(result),
        tone: "error",
      });
      return false;
    }
    // Past the window the card is archived for good: say so rather than leave a dead Undo.
    setDecided((previous) => {
      const current = previous.get(card.cardId);
      return current === undefined
        ? previous
        : new Map(previous).set(card.cardId, { ...current, at: 0 });
    });
    boardToast({
      title: `${card.key} could not be brought back`,
      description: "The undo window has passed. Restore it from the archive.",
      tone: "error",
    });
    return false;
  };

  const undoable = (entry: Decided) =>
    entry.decision !== "eliminated" || view.now < entry.at + BOARD_ELIMINATE_UNDO_MS;

  const finish = async () => {
    const result = await reviewDone({ environmentId, input: { list } });
    if (result._tag !== "Success") return;
    boardToast({ title: `${BOARD_PARK_LIST_LABELS[list]} reviewed` });
    void navigate({ to: "/inbox", search: { list } });
  };

  const selectedOpen = rows.filter(
    (card) => selected.has(card.cardId) && !decided.has(card.cardId),
  );
  const bulkMove = async () => {
    for (const card of selectedOpen) await act(card, "move");
    setSelected(new Set());
  };
  const bulkEliminate = async () => {
    if (!bulkEliminateArmed) {
      setBulkEliminateArmed(true);
      return;
    }
    setBulkEliminateArmed(false);
    const refused: Array<string> = [];
    for (const card of selectedOpen)
      if (!(await eliminate(card, { quiet: true }))) refused.push(card.key);
    setSelected(new Set());
    if (refused.length > 0) {
      boardToast({
        title: `${refused.length} not eliminated: ${refused.join(", ")}`,
        description: "The board refused them; they stay parked.",
        tone: "error",
      });
    }
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    if (isTypingTarget(event.target)) return;
    const action = boardReviewKeyAction(event);
    if (action === "done") {
      event.preventDefault();
      void finish();
      return;
    }
    if (action !== null) {
      // A row with keyboard focus is the one acted on, over the highlighted one.
      const focusedRowId =
        event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>("[data-review-card]")?.dataset.reviewCard
          : undefined;
      const target = rows.find((card) => card.cardId === focusedRowId) ?? focused;
      if (target === null) return;
      event.preventDefault();
      if (action === "until") setUntilFor(target.cardId);
      else void act(target, action);
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (rows.length === 0) return;
    event.preventDefault();
    const index = focused === null ? -1 : rows.indexOf(focused);
    const to = Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)));
    const next = rows[to];
    if (next === undefined) return;
    setFocusedId(next.cardId);
    document
      .querySelector(`[data-review-card="${next.cardId}"]`)
      ?.scrollIntoView({ block: "nearest" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window key events for the review's own keys
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const showSnoozed = list === "later";
  const label = BOARD_PARK_LIST_LABELS[list];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <button
          aria-label="Back to the inbox"
          className="inline-flex size-8 items-center justify-center rounded-md hover:bg-accent max-sm:size-11"
          onClick={() => void navigate({ to: "/inbox", search: { list } })}
          type="button"
        >
          <ChevronLeftIcon className="size-4" />
        </button>
        <h1 className="font-medium text-board-13 text-foreground">Review {label}</h1>
        <span className="text-board-12 text-muted-foreground tabular-nums">
          {decided.size} of {rows.length} decided
        </span>
        <span className="flex-1" />
        <button
          className="inline-flex min-h-8 items-center gap-1.5 rounded-md bg-foreground px-3 font-medium text-board-12-5 text-background hover:opacity-90 max-sm:min-h-11"
          onClick={() => void finish()}
          type="button"
        >
          Review done
          <kbd className="text-board-11 opacity-70">Alt+D</kbd>
        </button>
      </div>
      {selectedOpen.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-board-12"
          role="toolbar"
          aria-label="Selected cards"
        >
          <span className="text-muted-foreground">{selectedOpen.length} selected</span>
          <button
            className="inline-flex min-h-8 items-center rounded-md border border-input px-2.5 font-medium text-foreground hover:bg-accent max-sm:min-h-11"
            onClick={() => void bulkMove()}
            type="button"
          >
            Move to {BOARD_PARK_LIST_LABELS[OTHER_LIST[list]]}
          </button>
          <button
            className="inline-flex min-h-8 items-center rounded-md border border-input px-2.5 font-medium text-foreground hover:bg-accent max-sm:min-h-11"
            onClick={() => void bulkEliminate()}
            type="button"
          >
            {bulkEliminateArmed
              ? `Confirm: eliminate ${selectedOpen.map((card) => card.key).join(", ")}`
              : `Eliminate ${selectedOpen.length}`}
          </button>
          <button
            className="font-medium text-muted-foreground hover:text-foreground"
            onClick={() => {
              setSelected(new Set());
              setBulkEliminateArmed(false);
            }}
            type="button"
          >
            Clear
          </button>
        </div>
      ) : null}
      <div className={cn("flex min-h-0 flex-1", isPhone ? "flex-col overflow-y-auto" : "")}>
        <div className={cn("flex min-w-0 flex-1 flex-col", isPhone ? "" : "overflow-y-auto")}>
          <p className="border-b border-border/60 px-3 py-1.5 text-board-11-5 text-muted-foreground">
            Decide each card: Promote it, keep it here, move it, eliminate it, or park it until a
            date. Oldest first.
          </p>
          {rows.length === 0 ? (
            <p className="p-6 text-center text-board-13 text-muted-foreground">
              Nothing in {label} to review.
            </p>
          ) : (
            rows.map((card) => (
              <ReviewRow
                accentNameFor={accentNameFor}
                card={card}
                decided={decided.get(card.cardId)?.decision ?? null}
                eliminateArmed={eliminateArmedFor === card.cardId}
                undoable={(() => {
                  const entry = decided.get(card.cardId);
                  return entry !== undefined && undoable(entry);
                })()}
                focused={card.cardId === focused?.cardId}
                isPhone={isPhone}
                key={card.cardId}
                list={list}
                now={view.now}
                onAct={(action) => void act(card, action)}
                onFocus={() => setFocusedId(card.cardId)}
                onSelect={(checked) => {
                  setBulkEliminateArmed(false);
                  setSelected((previous) => {
                    const next = new Set(previous);
                    if (checked) next.add(card.cardId);
                    else next.delete(card.cardId);
                    return next;
                  });
                }}
                onUndo={() => void undo(card)}
                onUntil={(until) => void parkUntil(card, until)}
                onUntilOpen={(open) => setUntilFor(open ? card.cardId : null)}
                onSheetOpen={(open) => {
                  setSheetFor(open ? card.cardId : null);
                  if (!open) {
                    setUntilFor(null);
                    setEliminateArmedFor(null);
                  }
                }}
                selected={selected.has(card.cardId)}
                sheetOpen={sheetFor === card.cardId}
                stages={view.stages}
                untilOpen={untilFor === card.cardId}
              />
            ))
          )}
          {datedRows.length > 0 ? (
            <section aria-label="Parked until a date">
              <h2 className="border-y border-border/60 bg-muted/40 px-3 py-1.5 font-medium text-board-11-5 text-muted-foreground">
                Parked until a date: these come back to Later on their own
              </h2>
              {datedRows.map((card) => (
                <div
                  className="flex min-w-0 items-center gap-2 border-b border-border/60 px-3 py-2.5"
                  key={card.cardId}
                >
                  <BoardInboxCardKeyTag
                    accentNameFor={accentNameFor}
                    cardKey={card.key}
                    projectId={card.projectId}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-board-13 text-foreground">{card.title}</span>
                    <BoardParkedFacts card={card} now={view.now} stages={view.stages} />
                  </span>
                  <button
                    className="inline-flex min-h-8 shrink-0 items-center rounded-md border border-input px-2.5 font-medium text-board-12 text-foreground hover:bg-accent max-sm:min-h-11"
                    onClick={() => void parkActions.setPark(card, { until: null })}
                    type="button"
                  >
                    Clear date
                  </button>
                </div>
              ))}
            </section>
          ) : null}
        </div>
        {showSnoozed ? (
          <aside
            aria-label="Snoozed"
            className={cn(
              "flex min-h-0 flex-col",
              isPhone
                ? "border-t border-border"
                : "w-[320px] shrink-0 overflow-y-auto border-l border-border",
            )}
          >
            <h2 className="border-b border-border/60 px-3 py-1.5 font-medium text-board-11-5 text-muted-foreground">
              Also put off: snoozed items
            </h2>
            {view.clock.snoozed.length === 0 ? (
              <p className="p-4 text-board-12 text-muted-foreground">Nothing is snoozed.</p>
            ) : (
              view.clock.snoozed.map(({ item, until }) => (
                <div
                  className="flex min-w-0 flex-col gap-1 border-b border-border/60 px-3 py-2"
                  key={item.key}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <BoardInboxTypeLabel item={item} />
                    <BoardInboxTag accentNameFor={accentNameFor} item={item} />
                  </span>
                  <span className="truncate text-board-12-5 text-foreground">{item.title}</span>
                  <span className="flex items-center gap-2 text-board-11-5 text-muted-foreground">
                    <span className="flex-1">Returns {boardInboxReturnLabel(until, view.now)}</span>
                    <button
                      className="font-medium text-foreground hover:underline"
                      onClick={() => void inboxActions.unsnooze(item)}
                      type="button"
                    >
                      Bring back
                    </button>
                  </span>
                </div>
              ))
            )}
          </aside>
        ) : null}
      </div>
    </div>
  );
}

const ROW_ACTIONS = [
  { action: "promote", label: "Promote", key: "P" },
  { action: "keep", label: "Keep", key: "K" },
  { action: "move", label: "Move", key: "M" },
  { action: "eliminate", label: "Eliminate", key: "E" },
] as const;

function ReviewRow({
  card,
  list,
  now,
  stages,
  decided,
  eliminateArmed,
  undoable,
  focused,
  isPhone,
  selected,
  untilOpen,
  sheetOpen,
  accentNameFor,
  onAct,
  onUndo,
  onFocus,
  onSelect,
  onUntil,
  onUntilOpen,
  onSheetOpen,
}: {
  readonly card: BoardCardShell;
  readonly list: BoardParkList;
  readonly now: number;
  readonly stages: BoardInboxView["stages"];
  readonly decided: BoardReviewDecision | null;
  readonly eliminateArmed: boolean;
  readonly undoable: boolean;
  readonly focused: boolean;
  readonly isPhone: boolean;
  readonly selected: boolean;
  readonly untilOpen: boolean;
  readonly sheetOpen: boolean;
  readonly accentNameFor: (projectId: ProjectId) => ReturnType<typeof projectIconColorOf>;
  readonly onAct: (action: "promote" | "keep" | "move" | "eliminate") => void;
  readonly onUndo: () => void;
  readonly onFocus: () => void;
  readonly onSelect: (checked: boolean) => void;
  readonly onUntil: (until: string) => void;
  readonly onUntilOpen: (open: boolean) => void;
  readonly onSheetOpen: (open: boolean) => void;
}) {
  const controls = (
    <ReviewRowControls
      eliminateArmed={eliminateArmed}
      focused={focused && !isPhone}
      list={list}
      now={now}
      onAct={onAct}
      onUntil={onUntil}
      onUntilOpen={onUntilOpen}
      untilOpen={untilOpen}
    />
  );
  return (
    <div
      aria-current={focused ? "true" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 border-b border-border/60 px-3 py-2.5",
        focused && "bg-accent/50",
      )}
      data-review-card={card.cardId}
      onClick={onFocus}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Checkbox
          aria-label={`Select ${card.key}`}
          checked={selected}
          disabled={decided !== null}
          onCheckedChange={(checked) => onSelect(checked === true)}
        />
        <BoardInboxCardKeyTag
          accentNameFor={accentNameFor}
          cardKey={card.key}
          projectId={card.projectId}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "truncate text-board-13",
              decided === null ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {card.title}
          </span>
          <BoardParkedFacts card={card} now={now} stages={stages} />
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pl-7">
        {decided !== null ? (
          <>
            <span className="font-medium text-board-12 text-foreground" data-review-result>
              {boardReviewResultLabel(decided, list)}
            </span>
            {undoable ? (
              <button
                className="inline-flex min-h-8 items-center rounded-md px-2 font-medium text-board-12 text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-11"
                onClick={onUndo}
                type="button"
              >
                Undo
              </button>
            ) : decided === "eliminated" ? (
              <span className="text-board-12 text-muted-foreground">
                Restore it from the archive
              </span>
            ) : null}
          </>
        ) : isPhone ? (
          <>
            <button
              className="inline-flex min-h-11 items-center rounded-md border border-input px-3 font-medium text-board-12 text-foreground hover:bg-accent"
              onClick={() => onSheetOpen(true)}
              type="button"
            >
              Decide…
            </button>
            <Sheet open={sheetOpen} onOpenChange={onSheetOpen}>
              <SheetPopup side="bottom">
                <SheetHeader>
                  <SheetTitle>
                    {card.key} · {card.title}
                  </SheetTitle>
                </SheetHeader>
                <div className="flex flex-col gap-2 px-6 pb-6 [&>button]:justify-center">
                  {controls}
                </div>
              </SheetPopup>
            </Sheet>
          </>
        ) : (
          controls
        )}
      </div>
    </div>
  );
}

function ReviewRowControls({
  list,
  now,
  focused,
  eliminateArmed,
  untilOpen,
  onAct,
  onUntil,
  onUntilOpen,
}: {
  readonly list: BoardParkList;
  readonly now: number;
  readonly focused: boolean;
  readonly eliminateArmed: boolean;
  readonly untilOpen: boolean;
  readonly onAct: (action: "promote" | "keep" | "move" | "eliminate") => void;
  readonly onUntil: (until: string) => void;
  readonly onUntilOpen: (open: boolean) => void;
}) {
  return untilOpen ? (
    <>
      <span className="text-board-12 text-muted-foreground">Park until</span>
      {[
        { label: "In a week", days: 7 },
        { label: "In a month", days: 30 },
        { label: "In 3 months", days: 90 },
      ].map((preset) => (
        <button
          className="inline-flex min-h-8 items-center rounded-md border border-input px-2.5 font-medium text-board-12 text-foreground hover:bg-accent max-sm:min-h-11"
          key={preset.days}
          onClick={() => onUntil(boardParkUntilPreset(now, preset.days))}
          type="button"
        >
          {preset.label}
        </button>
      ))}
      <input
        aria-label="Return date"
        className="min-h-8 rounded-md border border-input bg-background px-2 text-board-12 max-sm:min-h-11"
        min={new Date(now).toISOString().slice(0, 10)}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (value === "") return;
          const date = new Date(`${value}T09:00:00`);
          if (date.getTime() > now) onUntil(date.toISOString());
        }}
        type="date"
      />
      <button
        className="font-medium text-board-12 text-muted-foreground hover:text-foreground"
        onClick={() => onUntilOpen(false)}
        type="button"
      >
        Cancel
      </button>
    </>
  ) : (
    <>
      {ROW_ACTIONS.map((entry) => (
        <button
          className="inline-flex min-h-8 items-center gap-1 rounded-md border border-input px-2.5 font-medium text-board-12 text-foreground hover:bg-accent max-sm:min-h-11"
          key={entry.action}
          onClick={() => onAct(entry.action)}
          type="button"
        >
          {entry.action === "move"
            ? `Move to ${BOARD_PARK_LIST_LABELS[OTHER_LIST[list]]}`
            : entry.action === "eliminate" && eliminateArmed
              ? "Press again to eliminate"
              : entry.label}
          {focused ? (
            <kbd className="text-board-11 text-muted-foreground max-sm:hidden">Alt+{entry.key}</kbd>
          ) : null}
        </button>
      ))}
      <button
        className="inline-flex min-h-8 items-center gap-1 rounded-md border border-input px-2.5 font-medium text-board-12 text-foreground hover:bg-accent max-sm:min-h-11"
        onClick={() => onUntilOpen(true)}
        type="button"
      >
        Park until…
        {focused ? (
          <kbd className="text-board-11 text-muted-foreground max-sm:hidden">Alt+U</kbd>
        ) : null}
      </button>
    </>
  );
}

export default BoardInboxReviewPage;
