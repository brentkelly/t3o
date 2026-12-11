/**
 * T3o: the operator inbox as the web app reads it. The derivation lives in an atom so a shell push
 * that changes no item notifies nobody: the mode tab's count and the page re-render only when an
 * item, the Working list or the inbox state changes. The clock pass runs in the hook, on a timer
 * set to the next instant its answer changes.
 */
import { useAtomValue } from "@effect/atom-react";
import { boardCardLinkedThreadIds } from "@t3tools/client-runtime/state/shell";
import {
  boardInboxClockPass,
  boardInboxReviewClock,
  boardInboxReviewStates,
  boardParkedCards,
  type BoardCardShell,
  type BoardInboxClockResult,
  type BoardInboxItem,
  type BoardInboxReviewItem,
  type BoardInboxReviewState,
  type BoardParkList,
  type BoardInboxShell,
  type BoardStageDefinition,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useEffect, useState } from "react";

import { boardEnvironment } from "../../state/board";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells, olderSettledThreads } from "../../state/threads";
import { createBoardCardObserver } from "../boardCardObservations";
import { useBoardEnvironment } from "../useBoardEnvironmentId";
import {
  createBoardInboxDeriver,
  type BoardInboxDerived,
  type BoardInboxEnvironmentThreads,
} from "./boardInboxModel";

/** T3o: one parked list (T3O-160): cards with no return date, oldest first, and dated ones. */
export interface BoardInboxParkedList {
  readonly undated: ReadonlyArray<BoardCardShell>;
  readonly dated: ReadonlyArray<BoardCardShell>;
}

export interface BoardInboxSnapshot extends BoardInboxDerived {
  readonly boardEnvironmentId: EnvironmentId;
  readonly inbox: BoardInboxShell | null;
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  /** T3o: the Later and Someday/Maybe lists, and their review reminders' clock-free state. */
  readonly parked: Readonly<Record<BoardParkList, BoardInboxParkedList>>;
  readonly reviewStates: ReadonlyArray<BoardInboxReviewState>;
}

const sameCards = (a: ReadonlyArray<BoardCardShell>, b: ReadonlyArray<BoardCardShell>) =>
  a.length === b.length && a.every((card, index) => card === b[index]);

const sameParkedList = (a: BoardInboxParkedList, b: BoardInboxParkedList) =>
  sameCards(a.undated, b.undated) && sameCards(a.dated, b.dated);

/** Keyed by `[boardEnvironmentId, ...connected environment ids]`. */
const boardInboxAtom = Atom.family((key: string) => {
  const [boardEnvironmentId, ...environmentIds] = JSON.parse(key) as Array<EnvironmentId>;
  const observe = createBoardCardObserver();
  const derive = createBoardInboxDeriver();
  let previous: BoardInboxSnapshot | null = null;
  let previousEnvironments: ReadonlyArray<BoardInboxEnvironmentThreads> = [];
  let linkedFor: { cards: unknown; links: unknown; ids: ReadonlySet<ThreadId> } | null = null;
  return Atom.make((get): BoardInboxSnapshot | null => {
    const environmentId = boardEnvironmentId as EnvironmentId;
    const board = get(boardEnvironment.boardAtom(environmentId));
    if (board === null) return null;
    const cardThreads = get(boardEnvironment.cardThreadShellsAtom(environmentId));
    const { stages, observations } = observe({
      cards: board.cards,
      threadOf: (threadId) => cardThreads.get(threadId),
      stageList: get(boardEnvironment.stageListAtom(environmentId)),
      projectStageConfigs: get(boardEnvironment.projectStageConfigsAtom(environmentId)),
      serverSettings: get(serverEnvironment.settingsValueAtom(environmentId)),
      workers: get(boardEnvironment.workersAtom(environmentId)),
    });
    if (linkedFor?.cards !== board.cards || linkedFor.links !== board.cardThreads) {
      linkedFor = {
        cards: board.cards,
        links: board.cardThreads,
        ids: boardCardLinkedThreadIds(board.cards, board.cardThreads),
      };
    }
    const linked = linkedFor.ids;
    const environments = environmentIds.map((id): BoardInboxEnvironmentThreads => {
      const threads = get(environmentThreadShells.environmentThreadsAtom(id));
      const named = get(olderSettledThreads.olderSettledAtom(id, true))?.boardCardThreadIds;
      const prior = previousEnvironments.find((entry) => entry.environmentId === id);
      // The board's own links always count; until a server names its card threads, only
      // pending requests show from it.
      const cardThreadIdsComplete = named != null;
      const known = named ?? EMPTY_IDS;
      const cardThreadIds =
        prior !== undefined && sameUnion(prior.cardThreadIds, known, linked)
          ? prior.cardThreadIds
          : new Set<string>([...known, ...linked]);
      return prior?.threads === threads &&
        prior.cardThreadIds === cardThreadIds &&
        prior.cardThreadIdsComplete === cardThreadIdsComplete
        ? prior
        : { environmentId: id, threads, cardThreadIds, cardThreadIdsComplete };
    });
    previousEnvironments = environments;
    const inbox = get(boardEnvironment.inboxAtom(environmentId));
    const derived = derive({ observations, stages, inbox, environments });
    // A shell push that touches no parked card keeps the lists, and so the snapshot.
    const later = boardParkedCards(board.cards, "later");
    const someday = boardParkedCards(board.cards, "someday");
    const parked =
      previous !== null &&
      sameParkedList(previous.parked.later, later) &&
      sameParkedList(previous.parked.someday, someday)
        ? previous.parked
        : { later, someday };
    if (
      previous !== null &&
      previous.ranked === derived.ranked &&
      previous.working === derived.working &&
      previous.olderThreadCount === derived.olderThreadCount &&
      previous.focusCardIds === derived.focusCardIds &&
      previous.inbox === inbox &&
      previous.stages === stages &&
      previous.parked === parked
    ) {
      return previous;
    }
    const reviewStates = boardInboxReviewStates({
      cards: [...parked.later.undated, ...parked.someday.undated],
      reviews: inbox?.reviews,
      epoch: inbox?.epoch ?? null,
    });
    previous = {
      ...derived,
      boardEnvironmentId: environmentId,
      inbox,
      stages,
      parked,
      reviewStates,
    };
    return previous;
  }).pipe(Atom.withLabel(`t3o-board-inbox:${key}`));
});

const EMPTY_IDS: ReadonlySet<string> = new Set();

function sameUnion(
  prior: ReadonlySet<string>,
  named: ReadonlySet<string>,
  linked: ReadonlySet<string>,
): boolean {
  let size = named.size;
  for (const id of named) if (!prior.has(id)) return false;
  for (const id of linked) {
    if (!prior.has(id)) return false;
    if (!named.has(id)) size += 1;
  }
  return prior.size === size;
}

const noInboxAtom = Atom.make((): BoardInboxSnapshot | null => null).pipe(
  Atom.withLabel("t3o-board-inbox:none"),
);

export interface BoardInboxView extends BoardInboxSnapshot {
  readonly clock: BoardInboxClockResult<BoardInboxItem>;
  /** T3o: due review reminders, listed after every ranked item, and the overdue ones (T3O-160). */
  readonly reviews: {
    readonly items: ReadonlyArray<BoardInboxReviewItem>;
    readonly overdue: ReadonlyArray<BoardInboxReviewItem>;
  };
  readonly now: number;
}

const DISPLAY_TICK_MS = 60_000;
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/**
 * The inbox for the board this device shows, with snoozes and the settle grace applied.
 * `displayTick` also refreshes `now` once a minute, for surfaces that show wait labels.
 */
export function useBoardInbox(options?: { readonly displayTick?: boolean }): BoardInboxView | null {
  const displayTick = options?.displayTick === true;
  const board = useBoardEnvironment();
  const connected = useConnectedEnvironmentIds();
  const boardEnvironmentId = board.kind === "ready" ? board.environmentId : null;
  const snapshot = useAtomValue(
    boardEnvironmentId === null
      ? noInboxAtom
      : boardInboxAtom(JSON.stringify([boardEnvironmentId, ...[...connected].sort()])),
  );
  const [now, setNow] = useState(() => Date.now());
  const clock =
    snapshot === null
      ? null
      : boardInboxClockPass(snapshot.ranked, {
          now,
          cardSnoozes: snapshot.inbox?.snoozes ?? [],
        });
  const reviewClock = snapshot === null ? null : boardInboxReviewClock(snapshot.reviewStates, now);
  const boundaries = [clock?.nextBoundary ?? null, reviewClock?.nextBoundary ?? null].filter(
    (at): at is number => at !== null,
  );
  const nextBoundary = boundaries.length === 0 ? null : Math.min(...boundaries);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: re-runs the clock pass when a snooze ends or a settle grace runs out
  useEffect(() => {
    if (nextBoundary === null) return;
    let timer: ReturnType<typeof setTimeout>;
    // setTimeout fires at once past 2^31-1 ms, so a far boundary is waited for in clamped legs.
    const arm = () => {
      const delay = Math.max(0, nextBoundary - Date.now()) + 1;
      timer = setTimeout(
        delay > MAX_TIMER_DELAY_MS ? arm : () => setNow(Date.now()),
        Math.min(delay, MAX_TIMER_DELAY_MS),
      );
    };
    arm();
    return () => clearTimeout(timer);
  }, [nextBoundary]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: wait and quiet labels refresh once a minute
  useEffect(() => {
    if (!displayTick) return;
    const timer = setInterval(() => setNow(Date.now()), DISPLAY_TICK_MS);
    return () => clearInterval(timer);
  }, [displayTick]);
  if (snapshot === null || clock === null || reviewClock === null) return null;
  // A running stall shown by the clock pass now needs you, so it leaves Working.
  const shownCardIds = new Set<string>();
  for (const item of clock.needsYou) if (item.kind === "card") shownCardIds.add(item.cardId);
  const working = snapshot.working.some((card) => shownCardIds.has(card.cardId))
    ? snapshot.working.filter((card) => !shownCardIds.has(card.cardId))
    : snapshot.working;
  return {
    ...snapshot,
    working,
    clock,
    reviews: { items: reviewClock.items, overdue: reviewClock.overdue },
    now,
  };
}
