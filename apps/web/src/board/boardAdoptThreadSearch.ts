/**
 * T3o: server-side title search for the card's "Adopt an existing thread" picker. The shell
 * keeps only the newest settled threads, so the picker cannot find older ones in the snapshot.
 * Rows are read here and never mounted, so search results do not leak into the sidebar.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  createThreadSearchResultsAtomFamily,
  makeThreadSearchKey,
  type ThreadSearchResultsState,
} from "@t3tools/client-runtime/state/thread-search";
import {
  THREAD_SEARCH_QUERY_MAX_LENGTH,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { orchestrationEnvironment } from "../state/orchestration";
import { useDebouncedValue } from "../state/queries";
import { olderSettledThreads } from "../state/threads";
import type { BoardPickerOption } from "./BoardSearchAddPicker";

const DEBOUNCE_MS = 120;
/** Older settled titles match from two characters, as in the sidebar search. */
const MIN_QUERY_LENGTH = 2;
const NO_ROWS: ReadonlyArray<OrchestrationV2ThreadShell> = [];

const olderSettledBefore = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(olderSettledThreads.olderSettledAtom(environmentId))?.before ?? null).pipe(
    Atom.withLabel(`t3o:board:adopt-search-before:${environmentId}`),
  ),
);

const search = createThreadSearchResultsAtomFamily({
  // A thread belongs to one card, so the server leaves every card thread out of the rows.
  getSearchAtom: (environmentId, input) =>
    input.olderSettledBefore === undefined
      ? orchestrationEnvironment.threadSearch({ environmentId, input })
      : olderSettledThreads.searchAtom(environmentId, { ...input, excludeBoardCardThreads: true }),
  olderSettledBefore,
  labelPrefix: "t3o:board:adopt-search",
});

const EMPTY = Atom.make<ThreadSearchResultsState>({
  matches: [],
  isLoading: false,
  failed: false,
  rows: [],
}).pipe(Atom.withLabel("t3o:board:adopt-search:empty"));

/** The older settled threads in `projectId` whose titles match `query`, and whether a read is due. */
export function useBoardAdoptThreadSearch(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  query: string,
): { readonly rows: ReadonlyArray<OrchestrationV2ThreadShell>; readonly pending: boolean } {
  const normalized = query.trim().slice(0, THREAD_SEARCH_QUERY_MAX_LENGTH).trim();
  const debounced = useDebouncedValue(normalized, DEBOUNCE_MS);
  const canSearch = projectId !== null && normalized.length >= MIN_QUERY_LENGTH;
  const key =
    canSearch && debounced === normalized
      ? makeThreadSearchKey([environmentId], debounced, {
          projectIdsByEnvironment: { [environmentId]: [projectId] },
          titlesOnly: true,
        })
      : null;
  const result = useAtomValue(key === null ? EMPTY : search.results(key));
  return {
    rows: key === null ? NO_ROWS : result.rows.flatMap((entry) => entry.read.threads),
    pending: canSearch && (debounced !== normalized || result.isLoading),
  };
}

const NO_CARD_THREAD_IDS = Atom.make<ReadonlySet<ThreadId> | null>(null).pipe(
  Atom.withLabel("t3o:board:adopt-card-thread-ids:none"),
);

const knownCardThreadIds = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(olderSettledThreads.olderSettledAtom(environmentId, true))?.boardCardThreadIds ?? null,
  ).pipe(Atom.withLabel(`t3o:board:adopt-card-thread-ids:${environmentId}`)),
);

/**
 * Every card-thread id the filtered Settled read knows of, whatever the Settled toggle says.
 * Mounted only while the picker is open, so a card modal alone does not run the filtered read.
 */
export function useBoardAdoptKnownCardThreadIds(
  environmentId: EnvironmentId,
  open: boolean,
): ReadonlySet<ThreadId> | null {
  return useAtomValue(open ? knownCardThreadIds(environmentId) : NO_CARD_THREAD_IDS);
}

/**
 * The threads the picker offers: the card's project, not archived, from the shell and the search,
 * and not linked to any card — a thread belongs to one card, so offering one that is would
 * only produce a refused command. `linkedElsewhere` is every card-thread id the client knows of;
 * the search rows already leave card threads out on the server.
 */
export function boardAdoptableThreads(input: {
  readonly projectId: ProjectId;
  readonly cardThreadIds: ReadonlyArray<ThreadId>;
  readonly linkedElsewhere: (threadId: ThreadId) => boolean;
  readonly threads: ReadonlyArray<
    Pick<OrchestrationV2ThreadShell, "id" | "projectId" | "archivedAt" | "title">
  >;
}): ReadonlyArray<BoardPickerOption> {
  const excluded = new Set(input.cardThreadIds);
  const options: BoardPickerOption[] = [];
  for (const thread of input.threads) {
    if (thread.projectId !== input.projectId || thread.archivedAt !== null) continue;
    if (excluded.has(thread.id) || input.linkedElsewhere(thread.id)) continue;
    excluded.add(thread.id);
    options.push({ id: thread.id, key: "", title: thread.title });
  }
  return options;
}
