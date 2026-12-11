/**
 * T3o: the operator inbox. Everything waiting on a human, card gates and plain threads alike, in
 * one ranked list with a decision pane beside it. At phone width an item opens full screen
 * (`?item=`) with a fixed triage bar. The Working, Snoozed, Later and Someday/Maybe lists sit behind the
 * header pills.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  BoardCardId,
  isBoardProjectHidden,
  resolveBoardStageExecution,
  type BoardCardShell,
  type BoardInboxItem,
  type BoardParkList,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon, CrosshairIcon, Undo2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { SidebarInset } from "../../components/ui/sidebar";
import {
  threadUndoLabel,
  threadUndoNoticeSummary,
  undoLatestThreadAction,
  useThreadUndoNotice,
} from "../../hooks/showThreadUndoNotice";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import {
  validateBoardInboxSearch,
  type BoardInboxList,
  type BoardInboxSearch,
} from "../../routes/inbox";
import { useThreadShells } from "../../state/entities";
import { environmentProjects } from "../../state/projects";
import { boardEnvironment } from "../../state/board";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { resolveShortcutCommand } from "../../keybindings";
import { BoardHint } from "../BoardHint";
import { BoardProjectFilter } from "../BoardProjectFilter";
import { parseBoardProjectScope, serializeBoardProjectScope } from "../boardProjectScope";
import { BoardServerUnavailableNotice } from "../BoardServerSettings";
import { boardStageLabel } from "../boardStages";
import { BoardTopBar } from "../BoardTopBar";
import { projectIconColorOf } from "../projectAccent";
import { useBoardCardFocus } from "../useBoardCardFocus";
import { useBoardEnvironment, useBoardSettings } from "../useBoardEnvironmentId";
import { BoardInboxFocusBar } from "./BoardInboxFocusBar";
import { BoardInboxItemPane, type BoardInboxPaneHandle } from "./BoardInboxItemPane";
import { boardInboxSwipeStartsOnItem, isTypingTarget } from "./inboxDom";
import {
  BoardInboxCardKeyTag,
  BoardInboxRow,
  BoardInboxTag,
  BoardInboxTypeLabel,
} from "./BoardInboxRow";
import {
  BOARD_INBOX_TYPE_LABELS,
  boardInboxAge,
  boardInboxCanPark,
  boardInboxParkedBlocker,
  boardInboxAnsweredPhases,
  boardInboxReturnLabel,
  boardInboxWorkingRows,
  type BoardInboxWorkingRow,
} from "./boardInboxPresentation";
import { useBoardInbox, type BoardInboxView } from "./useBoardInbox";
import { useBoardInboxActions } from "./useBoardInboxActions";
import { useBoardCardParkActions } from "../useBoardCardParkActions";
import {
  BoardInboxOverdueReviewChip,
  BoardInboxParkedList,
  BoardInboxReviewRow,
} from "./BoardInboxParked";
import { useInboxRowWindow } from "./useInboxRowWindow";

const ELIMINATE_ARM_MS = 4_000;

function BoardInboxPage() {
  const board = useBoardEnvironment();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <BoardTopBar mode="inbox" />
        {board.kind === "ready" ? (
          <InboxSurface />
        ) : (
          <div className="flex flex-1 items-center justify-center p-6">
            {board.kind === "unavailable" ? (
              <div className="w-full max-w-md">
                <BoardServerUnavailableNotice label={board.label} />
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No connected environment.</p>
            )}
          </div>
        )}
        <InboxUndoNotice />
      </div>
    </SidebarInset>
  );
}

function InboxSurface() {
  const view = useBoardInbox({ displayTick: true });
  if (view === null) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-board-13 text-muted-foreground">
        Loading the inbox…
      </div>
    );
  }
  return <InboxLists view={view} />;
}

function InboxLists({ view }: { readonly view: BoardInboxView }) {
  const environmentId = view.boardEnvironmentId;
  const search = useSearch({ strict: false }) as BoardInboxSearch;
  const navigate = useNavigate();
  const isPhone = useMediaQuery("(max-width: 639px)");
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const allProjects = useAtomValue(environmentProjects.environmentProjectsAtom(environmentId));
  const boardSettings = useBoardSettings((settings) => settings.board);
  const actions = useBoardInboxActions(environmentId);
  const parkActions = useBoardCardParkActions(environmentId);

  const accentByProject = new Map(
    allProjects.map((project) => [project.id, projectIconColorOf(project)] as const),
  );
  const accentNameFor = (projectId: ProjectId) => accentByProject.get(projectId) ?? null;
  const projects = allProjects.filter(
    (project) => !isBoardProjectHidden(boardSettings, project.id),
  );
  const selection = parseBoardProjectScope(search.project);
  // Plain threads pass the filter only when their project is picked; with no pick, all pass.
  const inScope = (projectId: string) =>
    selection.length === 0 || selection.includes(projectId as ProjectId);
  const needsYou = view.clock.needsYou.filter((item) => inScope(item.projectId));
  const snoozed = view.clock.snoozed.filter((entry) => inScope(entry.item.projectId));
  const working = view.working.filter((card) => inScope(card.projectId));
  const list = search.list ?? "needs-you";

  const patchSearch = (
    updater: (previous: BoardInboxSearch) => BoardInboxSearch,
    replace = false,
  ) =>
    void navigate({
      to: "/inbox",
      search: (previous) => updater(validateBoardInboxSearch(previous)),
      replace,
    });
  const setList = (next: BoardInboxList) =>
    patchSearch(({ list: _list, item: _item, ...rest }) =>
      next === "needs-you" ? rest : { ...rest, list: next },
    );

  // The selection, and the item last shown, so an item that leaves while open stays on screen.
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [shown, setShown] = useState<BoardInboxItem | null>(null);
  // Items this device answered: "pending" while still listed, "left" once gone. One that comes
  // back (an undone snooze) is forgotten, so a later answer elsewhere shows as such.
  const [answered, setAnswered] = useState<ReadonlyMap<string, "pending" | "left">>(
    () => new Map(),
  );
  const paneRef = useRef<BoardInboxPaneHandle | null>(null);
  // Keyed by item, so an open snooze never carries over to the item shown next.
  // When it opened too: the presets count from the moment it opens, whichever way it opens.
  const [snoozeOpenFor, setSnoozeOpenFor] = useState<{ key: string; at: number } | null>(null);
  const [eliminateArmed, setEliminateArmed] = useState<string | null>(null);
  // The item a park or eliminate is in flight for; triage waits for it.
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);

  // Gone means gone from the inbox, not hidden by the project filter: a filtered-out selection
  // is dropped, never shown as answered elsewhere.
  const waitingKeys = new Set(view.clock.needsYou.map((item) => item.key));
  const chosen = isPhone ? (search.item ?? null) : selectedKey;
  const filteredOut =
    chosen !== null && waitingKeys.has(chosen) && !needsYou.some((item) => item.key === chosen);
  const activeKey = isPhone
    ? filteredOut
      ? null
      : chosen
    : ((filteredOut ? null : chosen) ??
      needsYou.find((item) => !answered.has(item.key))?.key ??
      null);
  // The top item shown by default is pinned, so a higher-ranked arrival never swaps the pane
  // under an action.
  if (!isPhone && activeKey !== null && activeKey !== selectedKey) setSelectedKey(activeKey);
  const live =
    activeKey === null ? null : (needsYou.find((item) => item.key === activeKey) ?? null);
  const nextAnswered = boardInboxAnsweredPhases(answered, waitingKeys);
  if (nextAnswered !== answered) setAnswered(nextAnswered);
  if (live !== null && live !== shown) setShown(live);
  // An item this device answered is not kept once it leaves: there is nothing left to do on it.
  const current = live ?? (shown?.key === activeKey && !answered.has(activeKey) ? shown : null);
  const gone: "answered" | "cleared" | null =
    current === null || live !== null || answered.has(current.key)
      ? null
      : current.type === "question" || current.type === "approval"
        ? "answered"
        : "cleared";
  const index = current === null ? -1 : needsYou.findIndex((item) => item.key === current.key);
  const snoozeOpenedAt =
    current !== null && snoozeOpenFor?.key === current.key ? snoozeOpenFor.at : null;
  const setSnoozeOpen = (open: boolean) =>
    setSnoozeOpenFor(
      open && current !== null
        ? // oxlint-disable-next-line react/purity -- runs only from the handlers that open the snooze, never in render.
          { key: current.key, at: Date.now() }
        : null,
    );

  const select = (key: string | null) => {
    setEliminateArmed(null);
    setSnoozeOpenFor(null);
    if (isPhone) {
      // Only opening from the list pushes; moving between items or closing replaces, so the
      // browser's Back never reopens an item the user already left.
      patchSearch(
        ({ item: _item, ...rest }) => (key === null ? rest : { ...rest, item: key }),
        search.item !== undefined,
      );
    } else {
      setSelectedKey(key);
    }
  };
  const {
    ref: listRef,
    onScroll: onListScroll,
    reveal,
    start: listStart,
    end: listEnd,
    padTop: listPadTop,
    padBottom: listPadBottom,
  } = useInboxRowWindow(needsYou.length);
  const move = (delta: 1 | -1) => {
    if (needsYou.length === 0) return;
    const from = index === -1 ? (delta === 1 ? -1 : needsYou.length) : index;
    const to = Math.min(needsYou.length - 1, Math.max(0, from + delta));
    const next = needsYou[to];
    if (next === undefined) return;
    select(next.key);
    reveal(to);
  };
  // After a triage action succeeds the selection moves to the next item, read when the action
  // lands: if the operator has moved on meanwhile, their selection stays.
  const advance = useEffectEvent((actedKey: string) => {
    setAnswered((previous) => new Map(previous).set(actedKey, "pending"));
    if (current?.key !== actedKey) return;
    const rest = needsYou.filter((item) => item.key !== actedKey);
    const position = Math.max(0, index);
    select(rest[Math.min(position, rest.length - 1)]?.key ?? null);
  });
  const triage = (acted: string, work: Promise<boolean>) => {
    setPendingKey(acted);
    void work
      .then((ok) => {
        if (ok) advance(acted);
      })
      .finally(() => setPendingKey((key) => (key === acted ? null : key)));
  };

  const openItem = (item: BoardInboxItem) => {
    if (item.kind === "card") {
      void navigate({ to: "/board", search: { card: BoardCardId.make(item.cardId) } });
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams({
        environmentId: item.environmentId as EnvironmentId,
        threadId: item.threadId as never,
      }),
    });
  };
  // Triage acts only on an item still waiting; a gone one shows no buttons to act with.
  const eliminate = () => {
    if (current === null || live === null || pendingKey !== null) return;
    if (eliminateArmed !== current.key) {
      setEliminateArmed(current.key);
      return;
    }
    setEliminateArmed(null);
    triage(
      current.key,
      current.kind === "thread" ? actions.eliminateThread(current) : actions.eliminateCard(current),
    );
  };
  const eliminateOtherItems =
    current?.kind === "card"
      ? needsYou.flatMap((item) =>
          item.kind === "card" && item.cardId === current.cardId && item.key !== current.key
            ? [BOARD_INBOX_TYPE_LABELS[item.type]]
            : [],
        )
      : [];
  const park = (list: BoardParkList) => {
    if (current === null || live === null || pendingKey !== null || !boardInboxCanPark(current))
      return;
    triage(
      current.key,
      parkActions.park({ cardId: current.cardId, key: current.cardKey }, list, {
        notice: "inbox",
      }),
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: a first Archive press disarms itself
  useEffect(() => {
    if (eliminateArmed === null) return;
    const timer = setTimeout(() => setEliminateArmed(null), ELIMINATE_ARM_MS);
    return () => clearTimeout(timer);
  }, [eliminateArmed]);

  const shortcuts = {
    answer: shortcutLabelForCommand(keybindings, "inbox.answer", { context: { inboxFocus: true } }),
    snooze: shortcutLabelForCommand(keybindings, "inbox.snooze", { context: { inboxFocus: true } }),
    eliminate: shortcutLabelForCommand(keybindings, "inbox.eliminate", {
      context: { inboxFocus: true },
    }),
    later: shortcutLabelForCommand(keybindings, "inbox.later", { context: { inboxFocus: true } }),
    someday: shortcutLabelForCommand(keybindings, "inbox.someday", {
      context: { inboxFocus: true },
    }),
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    const command = resolveShortcutCommand(event, keybindings, { context: { inboxFocus: true } });
    if (
      command === "inbox.answer" ||
      command === "inbox.snooze" ||
      command === "inbox.eliminate" ||
      command === "inbox.later" ||
      command === "inbox.someday"
    ) {
      // Option+letter types a character on macOS, and an answer sent mid-reply has no undo.
      if (list !== "needs-you" || current === null || isTypingTarget(event.target)) return;
      event.preventDefault();
      if (pendingKey !== null || live === null) return;
      if (command === "inbox.snooze") setSnoozeOpen(true);
      else if (command === "inbox.eliminate") eliminate();
      else if (command === "inbox.later") park("later");
      else if (command === "inbox.someday") park("someday");
      else paneRef.current?.answer();
      return;
    }
    if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key;
    if (list !== "needs-you") return;
    if (key === "ArrowDown" || key === "j") {
      event.preventDefault();
      move(1);
    } else if (key === "ArrowUp" || key === "k") {
      event.preventDefault();
      move(-1);
    } else if (key === "Enter" && current !== null) {
      // On the page body, or on a row: a focused row opens its own item.
      const rowKey =
        event.target instanceof HTMLElement
          ? (event.target.closest<HTMLElement>("[data-inbox-item]")?.dataset.inboxItem ?? null)
          : null;
      if (event.target !== document.body && rowKey === null) return;
      event.preventDefault();
      openItem(needsYou.find((item) => item.key === rowKey) ?? current);
    } else if (key === "Escape" && isPhone && search.item !== undefined) {
      event.preventDefault();
      select(null);
    } else if (key === "r" && replyRef.current !== null) {
      event.preventDefault();
      replyRef.current.focus();
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window key events for the inbox's own keys
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const infoItems = needsYou.filter((item) => item.type === "info");
  const stageLabelOf = (item: BoardInboxItem) =>
    item.kind === "card" ? boardStageLabel(view.stages, item.stageId as never) : null;

  const pills = [
    { id: "needs-you" as const, label: "Needs you", count: needsYou.length },
    { id: "working" as const, label: "Working", count: working.length },
    { id: "snoozed" as const, label: "Snoozed", count: snoozed.length },
    {
      id: "later" as const,
      label: "Later",
      count: [...view.parked.later.undated, ...view.parked.later.dated].filter((card) =>
        inScope(card.projectId),
      ).length,
    },
    {
      id: "someday" as const,
      label: "Someday/Maybe",
      count: [...view.parked.someday.undated, ...view.parked.someday.dated].filter((card) =>
        inScope(card.projectId),
      ).length,
    },
  ];

  const phoneItemOpen = isPhone && list === "needs-you" && current !== null;
  const pane =
    current === null ? null : (
      <BoardInboxItemPane
        accentNameFor={accentNameFor}
        actions={actions}
        boardEnvironmentId={environmentId}
        eliminateArmed={eliminateArmed === current.key}
        eliminateOtherItems={eliminateOtherItems}
        gone={gone}
        item={current}
        key={current.key}
        now={view.now}
        busy={pendingKey !== null}
        onAnswered={() => advance(current.key)}
        onEliminate={eliminate}
        onPark={park}
        onOpen={() => openItem(current)}
        onSnoozeOpenChange={setSnoozeOpen}
        paneRef={paneRef}
        replyRef={(element) => {
          replyRef.current = element;
        }}
        shortcuts={shortcuts}
        snoozeOpenedAt={snoozeOpenedAt}
        stageLabel={stageLabelOf(current)}
      />
    );

  if (phoneItemOpen) {
    return (
      <PhoneItemView
        index={index}
        onBack={() => select(null)}
        onMove={move}
        busy={pendingKey !== null}
        onSwipeLater={() => park("later")}
        onSwipeSnooze={() => {
          if (live !== null && pendingKey === null) setSnoozeOpen(true);
        }}
        total={needsYou.length}
      >
        {pane}
      </PhoneItemView>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-1" role="tablist" aria-label="Inbox lists">
          {pills.map((pill) => (
            <button
              aria-selected={list === pill.id}
              className={cn(
                "inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 font-medium text-board-12-5 max-sm:min-h-11",
                list === pill.id
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
              key={pill.id}
              onClick={() => setList(pill.id)}
              role="tab"
              type="button"
            >
              {pill.label}
              <span
                className={cn(
                  "tabular-nums",
                  pill.id === "needs-you" && pill.count > 0 && list !== pill.id
                    ? "text-attention-foreground"
                    : "opacity-70",
                )}
              >
                {pill.count}
              </span>
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <BoardInboxOverdueReviewChip
          now={view.now}
          overdue={view.reviews.overdue}
          scoped={selection.length > 0}
        />
        <BoardProjectFilter
          accentNameFor={accentNameFor}
          isHidden={(projectId) => isBoardProjectHidden(boardSettings, projectId)}
          onChange={(next) =>
            patchSearch(({ project: _project, ...rest }) => {
              const project = serializeBoardProjectScope(next);
              return project === undefined ? rest : { ...rest, project };
            }, true)
          }
          projects={projects}
          projectsLoaded={allProjects.length > 0}
          selection={selection}
        />
      </div>
      <BoardInboxFocusBar environmentId={environmentId} inScope={inScope} view={view} />
      <InboxNotes olderThreadCount={view.olderThreadCount} />
      {list === "needs-you" ? (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 w-full min-w-0 flex-col sm:w-[420px] sm:shrink-0 sm:border-r sm:border-border">
            {infoItems.length > 1 ? (
              <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5 text-board-11-5 text-muted-foreground">
                <span>{infoItems.length} Info items</span>
                <button
                  className="font-medium text-foreground hover:underline"
                  onClick={() => void actions.acknowledge(infoItems)}
                  type="button"
                >
                  Acknowledge all Info
                </button>
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto" onScroll={onListScroll} ref={listRef}>
              {needsYou.length === 0 && view.reviews.items.length === 0 ? (
                <p className="p-6 text-center text-board-13 text-muted-foreground">
                  {selection.length === 0
                    ? "Nothing needs you."
                    : "Nothing from the selected projects needs you."}
                </p>
              ) : (
                <div style={{ paddingTop: listPadTop, paddingBottom: listPadBottom }}>
                  {needsYou.slice(listStart, listEnd).map((item, offset) => (
                    <BoardInboxRow
                      accentNameFor={accentNameFor}
                      boardEnvironmentId={environmentId}
                      focus={item.kind === "card" && view.focusCardIds.has(item.cardId)}
                      item={item}
                      key={item.key}
                      next={listStart + offset === 0}
                      now={view.now}
                      onSelect={() => select(item.key)}
                      selected={!isPhone && item.key === current?.key}
                    />
                  ))}
                  {view.reviews.items.map((item) => (
                    <BoardInboxReviewRow
                      environmentId={environmentId}
                      item={item}
                      key={item.key}
                      now={view.now}
                      scoped={selection.length > 0}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="hidden min-h-0 min-w-0 flex-1 flex-col sm:flex">
            {pane ?? <p className="m-auto text-board-13 text-muted-foreground">Pick an item.</p>}
          </div>
        </div>
      ) : list === "working" ? (
        <WorkingList
          accentNameFor={accentNameFor}
          cards={working}
          environmentId={environmentId}
          focusCardIds={view.focusCardIds}
          now={view.now}
          stages={view.stages}
        />
      ) : list === "later" || list === "someday" ? (
        <BoardInboxParkedList
          accentNameFor={accentNameFor}
          environmentId={environmentId}
          inScope={inScope}
          list={list}
          scoped={selection.length > 0}
          now={view.now}
          parked={view.parked[list]}
          stages={view.stages}
        />
      ) : (
        <SnoozedList
          accentNameFor={accentNameFor}
          entries={snoozed}
          now={view.now}
          onBringBack={(item) => void actions.unsnooze(item)}
        />
      )}
    </div>
  );
}

function InboxNotes({ olderThreadCount }: { readonly olderThreadCount: number }) {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem("t3o:inbox:older-note") === "dismissed";
    } catch {
      return false;
    }
  });
  if (olderThreadCount === 0 || dismissed) return null;
  return (
    <div className="flex items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-1.5 text-board-11-5 text-muted-foreground">
      <span className="flex-1">
        {olderThreadCount} older {olderThreadCount === 1 ? "item" : "items"} hidden: threads that
        finished before the inbox existed.
      </span>
      <button
        className="font-medium text-foreground hover:underline"
        onClick={() => {
          setDismissed(true);
          try {
            localStorage.setItem("t3o:inbox:older-note", "dismissed");
          } catch {
            // The note comes back next session; nothing else is lost.
          }
        }}
        type="button"
      >
        Dismiss
      </button>
    </div>
  );
}

function PhoneItemView({
  index,
  total,
  busy,
  onBack,
  onMove,
  onSwipeSnooze,
  onSwipeLater,
  children,
}: {
  readonly index: number;
  readonly total: number;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onMove: (delta: 1 | -1) => void;
  readonly onSwipeSnooze: () => void;
  readonly onSwipeLater: () => void;
  readonly children: React.ReactNode;
}) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onTouchCancel={() => {
        start.current = null;
      }}
      onTouchEnd={(event) => {
        const from = start.current;
        if (from === null) return;
        const touch = Array.from(event.changedTouches).find((t) => t.identifier === from.id);
        if (touch === undefined) return;
        start.current = null;
        if (busy) return;
        const dx = touch.clientX - from.x;
        const dy = touch.clientY - from.y;
        // Right snoozes, left parks in Later. Eliminate is never a swipe.
        if (Math.abs(dy) >= 40) return;
        if (dx > 80) onSwipeSnooze();
        else if (dx < -80) onSwipeLater();
      }}
      onTouchStart={(event) => {
        // One finger on the item itself: a second finger, or a start in a field, a popup
        // (portalled, so outside this element) or a sideways scroller, is no swipe.
        const touch = event.touches[0];
        start.current =
          event.touches.length === 1 &&
          touch !== undefined &&
          boardInboxSwipeStartsOnItem(event.target, event.currentTarget)
            ? { id: touch.identifier, x: touch.clientX, y: touch.clientY }
            : null;
      }}
    >
      <div className="flex items-center gap-1 border-b border-border px-1 py-1">
        <button
          className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent"
          onClick={onBack}
          type="button"
          aria-label="Back to the inbox"
        >
          <ChevronLeftIcon className="size-5" />
        </button>
        <span className="flex-1 text-center text-board-12-5 text-muted-foreground tabular-nums">
          {index + 1} of {total}
        </span>
        <button
          aria-label="Previous item"
          className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent disabled:opacity-40"
          disabled={index <= 0}
          onClick={() => onMove(-1)}
          type="button"
        >
          <ChevronLeftIcon className="size-5" />
        </button>
        <button
          aria-label="Next item"
          className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent disabled:opacity-40"
          disabled={index >= total - 1}
          onClick={() => onMove(1)}
          type="button"
        >
          <ChevronRightIcon className="size-5" />
        </button>
      </div>
      {children}
    </div>
  );
}

function WorkingList({
  cards,
  environmentId,
  stages,
  now,
  accentNameFor,
  focusCardIds,
}: {
  readonly cards: ReadonlyArray<BoardCardShell>;
  readonly environmentId: EnvironmentId;
  readonly focusCardIds: ReadonlySet<string>;
  readonly stages: BoardInboxView["stages"];
  readonly now: number;
  readonly accentNameFor: (projectId: ProjectId) => ReturnType<typeof projectIconColorOf>;
}) {
  // One subscription for the list, mounted only while it shows, so it can sort by quiet time.
  const shells = useThreadShells();
  const board = useAtomValue(boardEnvironment.boardAtom(environmentId));
  const boardSettings = useBoardSettings((settings) => settings.board);
  const projectStageConfigs = useAtomValue(boardEnvironment.projectStageConfigsAtom(environmentId));
  const linkOf = (threadId: ThreadId) =>
    board?.cardThreads.find((link) => link.threadId === threadId) ?? null;
  const rows = boardInboxWorkingRows({
    cards,
    threadOf: (threadId) => {
      const threadEnvironmentId = linkOf(threadId)?.workerId ?? environmentId;
      return (
        shells.find(
          (shell) => shell.environmentId === threadEnvironmentId && shell.id === threadId,
        ) ?? null
      );
    },
    todoOf: linkOf,
    stageTimeoutMsOf: (card) =>
      resolveBoardStageExecution(
        boardSettings,
        card.stage,
        projectStageConfigs[card.projectId] ?? null,
      ).timeoutMs,
  });
  const { ref, onScroll, start, end, padTop, padBottom } = useInboxRowWindow(rows.length);
  const toggleFocus = useBoardCardFocus(environmentId);
  if (cards.length === 0) {
    return (
      <p className="p-6 text-center text-board-13 text-muted-foreground">
        No agent is working on a card right now.
      </p>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="border-b border-border/60 px-3 py-1.5 text-board-11-5 text-muted-foreground">
        Agents are on these. Nothing is needed from you. Quietest first.
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto" onScroll={onScroll} ref={ref}>
        <div style={{ paddingTop: padTop, paddingBottom: padBottom }}>
          {rows.slice(start, end).map((row) => (
            <WorkingRow
              accentNameFor={accentNameFor}
              environmentId={environmentId}
              focus={focusCardIds.has(row.card.cardId)}
              key={row.card.cardId}
              shellOf={(cardId) => board?.cards.find((card) => card.cardId === cardId)}
              now={now}
              onToggleFocus={() => toggleFocus(row.card.cardId, !focusCardIds.has(row.card.cardId))}
              row={row}
              stages={stages}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function WorkingRow({
  row,
  stages,
  now,
  accentNameFor,
  environmentId,
  shellOf,
  focus,
  onToggleFocus,
}: {
  readonly row: BoardInboxWorkingRow;
  readonly environmentId: EnvironmentId;
  readonly shellOf: (cardId: BoardCardId) => BoardCardShell | undefined;
  readonly focus: boolean;
  readonly onToggleFocus: () => void;
  readonly stages: BoardInboxView["stages"];
  readonly now: number;
  readonly accentNameFor: (projectId: ProjectId) => ReturnType<typeof projectIconColorOf>;
}) {
  const navigate = useNavigate();
  const { card, lastOutputAt, quietWarnMs, preview, todo } = row;
  const quiet = lastOutputAt === null ? null : now - lastOutputAt;
  const quietLong = quiet !== null && quiet > quietWarnMs;
  const round =
    card.roundCurrent !== undefined && card.roundMax !== undefined && card.roundMax > 0
      ? { current: card.roundCurrent, max: card.roundMax }
      : null;
  const stallSinceMs = card.stallSince == null ? Number.NaN : Date.parse(card.stallSince);
  return (
    <div
      className={cn(
        "flex h-[60px] w-full min-w-0 items-center border-b border-border/60",
        focus ? "bg-accent/40" : null,
      )}
    >
      <button
        className="flex h-full min-w-0 flex-1 flex-col justify-center gap-1 overflow-hidden px-3 text-left hover:bg-accent/60"
        onClick={() => void navigate({ to: "/board", search: { card: card.cardId } })}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-2">
          <BoardInboxCardKeyTag
            accentNameFor={accentNameFor}
            cardKey={card.key}
            projectId={card.projectId}
          />
          <span className="min-w-0 flex-1 truncate text-board-13 text-foreground">
            {card.title}
          </span>
          {Number.isFinite(stallSinceMs) ? (
            <span className="shrink-0 text-board-11 text-warning-foreground tabular-nums">
              stalled {boardInboxAge(stallSinceMs, now)} ago
            </span>
          ) : null}
          {lastOutputAt === null ? null : (
            <span
              className={cn(
                "shrink-0 text-board-11 tabular-nums",
                quietLong ? "text-warning-foreground" : "text-muted-foreground",
              )}
            >
              <span className="sr-only">Time since the agent's last output: </span>
              quiet {boardInboxAge(lastOutputAt, now)}
            </span>
          )}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-board-12 text-muted-foreground">
          <span className="shrink-0">
            {card.stepLabel ?? boardStageLabel(stages, card.stage)}
            {round === null ? null : ` · round ${round.current} of ${round.max}`}
          </span>
          {todo === null ? null : (
            <span
              aria-label={`${todo.done} of ${todo.total} todos done`}
              className="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-muted"
              role="img"
            >
              <span
                className="block h-full bg-info"
                style={{ width: `${(todo.done / todo.total) * 100}%` }}
              />
            </span>
          )}
          {card.blocked && card.dependencyCount > 0 ? (
            <WorkingRowDependencyWait
              cardId={card.cardId}
              environmentId={environmentId}
              shellOf={shellOf}
            />
          ) : null}
          <span className="min-w-0 flex-1 truncate">{todo?.current ?? preview ?? ""}</span>
        </span>
      </button>
      <BoardHint label={focus ? "Clear focus" : "Focus on this card"}>
        <button
          aria-label={focus ? `Clear focus on ${card.key}` : `Focus on ${card.key}`}
          aria-pressed={focus}
          className={cn(
            "mr-2 inline-flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-accent max-sm:size-11",
            focus ? "text-foreground" : "text-muted-foreground",
          )}
          onClick={onToggleFocus}
          type="button"
        >
          <CrosshairIcon aria-hidden className="size-3.5" />
        </button>
      </BoardHint>
    </div>
  );
}

/** Names a parked blocker, read from the card's detail; mounted only on dependency-blocked rows. */
function WorkingRowDependencyWait({
  cardId,
  environmentId,
  shellOf,
}: {
  readonly cardId: BoardCardId;
  readonly environmentId: EnvironmentId;
  readonly shellOf: (cardId: BoardCardId) => BoardCardShell | undefined;
}) {
  const detail = useAtomValue(boardEnvironment.cardDetailValueAtom({ environmentId, cardId }));
  const blocker =
    detail === null
      ? null
      : boardInboxParkedBlocker({
          dependencies: [...detail.dependencies, ...detail.groupDependencies],
          shellOf,
        });
  if (blocker === null) return <span className="shrink-0">· waiting on a dependency</span>;
  return (
    <span className="shrink-0 font-medium text-warning-foreground">
      · Waiting on parked card {blocker.key}
    </span>
  );
}

function SnoozedList({
  entries,
  now,
  accentNameFor,
  onBringBack,
}: {
  readonly entries: BoardInboxView["clock"]["snoozed"];
  readonly now: number;
  readonly accentNameFor: (projectId: ProjectId) => ReturnType<typeof projectIconColorOf>;
  readonly onBringBack: (item: BoardInboxItem) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <p className="border-b border-border/60 px-3 py-1.5 text-board-11-5 text-muted-foreground">
        Snooze hides one item until a date and time. The agent waiting on it stays blocked. A
        returning item ranks by its original wait. If the request closes meanwhile, it does not come
        back.
      </p>
      {entries.length === 0 ? (
        <p className="p-6 text-center text-board-13 text-muted-foreground">Nothing is snoozed.</p>
      ) : (
        entries.map(({ item, until, count }) => (
          <div
            className="flex min-w-0 items-center gap-2 border-b border-border/60 px-3 py-2.5 max-sm:min-h-14"
            key={item.key}
          >
            <BoardInboxTypeLabel item={item} />
            <BoardInboxTag accentNameFor={accentNameFor} item={item} />
            <span className="min-w-0 flex-1 truncate text-board-13 text-foreground">
              {item.title}
            </span>
            <span className="shrink-0 text-board-11-5 text-muted-foreground">
              Returns {boardInboxReturnLabel(until, now)}
              {count !== null && count > 1 ? ` · snoozed ${count} times` : ""}
            </span>
            <button
              className="inline-flex min-h-8 shrink-0 items-center rounded-md border border-input px-2.5 font-medium text-board-12 text-foreground hover:bg-accent max-sm:min-h-11"
              onClick={() => onBringBack(item)}
              type="button"
            >
              Bring back
            </button>
          </div>
        ))
      )}
    </div>
  );
}

/** The undo notice, here because the thread sidebar that shows it elsewhere is hidden. */
function InboxUndoNotice() {
  const notice = useThreadUndoNotice((state) => state.notice);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  if (notice === null) return null;
  const summary = threadUndoNoticeSummary(notice);
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-20 z-20 flex justify-center px-4 sm:bottom-4"
      role="status"
    >
      <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-border bg-popover px-3 py-2 text-board-12-5 text-foreground shadow-lg">
        <span>{summary}</span>
        <button
          className="inline-flex min-h-8 items-center gap-1 font-medium text-foreground hover:underline max-sm:min-h-11"
          onClick={undoLatestThreadAction}
          type="button"
        >
          <Undo2Icon aria-hidden className="size-3.5" />
          {threadUndoLabel(keybindings)}
        </button>
      </div>
    </div>
  );
}

export default BoardInboxPage;
