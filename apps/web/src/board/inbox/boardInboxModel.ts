/**
 * T3o: the inbox's derivation. The classifier and ranking are the contracts' pure functions; this
 * module only memoises them, so a shell push that changes no item hands back the same arrays and
 * the page does not re-render. It never reads the clock: the clock pass runs apart, on a timer.
 */
import {
  boardCardInboxItem,
  boardCardInboxWorking,
  boardInboxFocusCardIds,
  boardInboxOlderThreadCount,
  boardThreadInboxItem,
  rankBoardInboxItems,
  type BoardCardShell,
  type BoardCardStallSilence,
  type BoardInboxCardItem,
  type BoardInboxItem,
  type BoardInboxShell,
  type BoardInboxThreadItem,
  type BoardInboxThreadShell,
  type BoardStageDefinition,
} from "@t3tools/contracts";

/** One card as the card notifier resolves it (`createBoardCardObserver`). */
export interface BoardInboxCardObservation {
  readonly card: BoardCardShell;
  readonly autoMergeArmed: boolean;
  readonly isGroup: boolean;
  readonly projectHidden: boolean;
  readonly threadIdleSince: string | null;
  readonly stallSilence?: BoardCardStallSilence | null;
}

export interface BoardInboxEnvironmentThreads {
  readonly environmentId: string;
  readonly threads: ReadonlyArray<BoardInboxThreadShell>;
  /** The threads known to belong to cards: always excluded. */
  readonly cardThreadIds: ReadonlySet<string>;
  /** False until this environment names its card threads. */
  readonly cardThreadIdsComplete: boolean;
}

export interface BoardInboxSources {
  readonly observations: ReadonlyArray<BoardInboxCardObservation>;
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  readonly inbox: BoardInboxShell | null;
  readonly environments: ReadonlyArray<BoardInboxEnvironmentThreads>;
}

export interface BoardInboxDerived {
  /** Every item in inbox order, before snoozes and the settle grace hide any. */
  readonly ranked: ReadonlyArray<BoardInboxItem>;
  /**
   * Cards agents are on with nothing waiting on the operator. Unordered. A running step's stall
   * is here too: its item stays hidden until the stall needs a human, so the reader drops a
   * card whose item the clock pass shows.
   */
  readonly working: ReadonlyArray<BoardCardShell>;
  /** Cards whose focus is active, for ranking and the header's chips. */
  readonly focusCardIds: ReadonlySet<string>;
  /** Completed plain-thread runs older than the epoch, for the one-time note. */
  readonly olderThreadCount: number;
}

interface Memo<T> {
  readonly key: string;
  readonly value: T;
}

const sameItems = <T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const sameIds = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size === right.size && [...left].every((id) => right.has(id));

/**
 * A deriver with its own caches: card items by shell identity, thread items by thread identity,
 * and the ranked output while its items hold. One per mounted consumer.
 */
export function createBoardInboxDeriver(): (sources: BoardInboxSources) => BoardInboxDerived {
  let cardMemo = new WeakMap<BoardCardShell, Memo<BoardInboxCardItem | null>>();
  let cardMemoStages: ReadonlyArray<BoardStageDefinition> | null = null;
  const threadMemo = new WeakMap<BoardInboxThreadShell, Memo<BoardInboxThreadItem | null>>();
  let previousItems: ReadonlyArray<BoardInboxItem> = [];
  let previousStages: ReadonlyArray<BoardStageDefinition> | null = null;
  let previousRanked: ReadonlyArray<BoardInboxItem> = [];
  let previousWorking: ReadonlyArray<BoardCardShell> = [];
  let previousOlder = 0;
  let previousFocus: ReadonlySet<string> = new Set();
  let previous: BoardInboxDerived = {
    ranked: [],
    working: [],
    olderThreadCount: 0,
    focusCardIds: previousFocus,
  };
  // The card-thread set's identity in the memo key: the hook keeps it while its contents hold.
  const setIds = new WeakMap<ReadonlySet<string>, number>();
  let nextSetId = 0;
  const setIdOf = (set: ReadonlySet<string>) => {
    let id = setIds.get(set);
    if (id === undefined) {
      id = ++nextSetId;
      setIds.set(set, id);
    }
    return String(id);
  };

  return (sources) => {
    const epoch = sources.inbox?.epoch ?? null;
    const acknowledged = new Set((sources.inbox?.acknowledged ?? []).map((ack) => ack.itemKey));
    const ackKey = [...acknowledged].join(",");
    const items: Array<BoardInboxItem> = [];
    const working: Array<BoardCardShell> = [];
    // A card's item reads the stage roles, so new stages re-derive every card.
    if (cardMemoStages !== sources.stages) {
      cardMemo = new WeakMap();
      cardMemoStages = sources.stages;
    }

    for (const observation of sources.observations) {
      if (observation.projectHidden) continue;
      const { card } = observation;
      const silence = observation.stallSilence ?? null;
      const key = `${observation.autoMergeArmed}|${observation.isGroup}|${observation.threadIdleSince}|${silence?.lastActivityAt}|${silence?.timeoutMs}|${epoch}|${ackKey}`;
      let memo = cardMemo.get(card);
      if (memo?.key !== key) {
        memo = {
          key,
          value: boardCardInboxItem(card, {
            stages: sources.stages,
            autoMergeArmed: observation.autoMergeArmed,
            isGroup: observation.isGroup,
            threadIdleSince: observation.threadIdleSince,
            stallSilence: silence,
            epoch,
            acknowledged,
          }),
        };
        cardMemo.set(card, memo);
      }
      if (memo.value !== null) {
        items.push(memo.value);
        if (memo.value.type === "stalled" && card.stallSince != null && card.stepRunning) {
          working.push(card);
        }
      } else if (!observation.isGroup && boardCardInboxWorking(card)) working.push(card);
    }

    let olderThreadCount = 0;
    for (const environment of sources.environments) {
      const ctx = {
        environmentId: environment.environmentId,
        cardThreadIds: environment.cardThreadIds,
        cardThreadIdsComplete: environment.cardThreadIdsComplete,
        epoch,
      };
      const key = `${environment.environmentId}|${setIdOf(environment.cardThreadIds)}|${environment.cardThreadIdsComplete}|${epoch}`;
      for (const thread of environment.threads) {
        let memo = threadMemo.get(thread);
        if (memo?.key !== key) {
          memo = { key, value: boardThreadInboxItem(thread, ctx) };
          threadMemo.set(thread, memo);
        }
        if (memo.value !== null) items.push(memo.value);
      }
      olderThreadCount += boardInboxOlderThreadCount(environment.threads, ctx);
    }

    const focus = boardInboxFocusCardIds(sources.observations.map((entry) => entry.card));
    const focusCardIds = sameIds(focus, previousFocus) ? previousFocus : focus;
    const itemsSame = sameItems(items, previousItems);
    const ranked =
      itemsSame && previousStages === sources.stages && focusCardIds === previousFocus
        ? previousRanked
        : rankBoardInboxItems(items, { stages: sources.stages, focusCardIds });
    const nextWorking = sameItems(working, previousWorking) ? previousWorking : working;
    if (
      ranked === previousRanked &&
      nextWorking === previousWorking &&
      olderThreadCount === previousOlder &&
      focusCardIds === previousFocus
    ) {
      return previous;
    }
    previousItems = items;
    previousStages = sources.stages;
    previousRanked = ranked;
    previousWorking = nextWorking;
    previousOlder = olderThreadCount;
    previousFocus = focusCardIds;
    previous = { ranked, working: nextWorking, olderThreadCount, focusCardIds };
    return previous;
  };
}
