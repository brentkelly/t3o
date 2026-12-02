/**
 * Which worker a card is placed on at build start (T3O-87): eligibility and ranking as pure
 * functions of what the board knows about each worker, so the rules are tested as a table.
 */
import {
  BOARD_LOCAL_WORKER_ID,
  boardThreadLinkWorkerId,
  boardReadinessIsFor,
  boardWorkerSpeaksReadiness,
  boardCardPlacementTarget,
  type BoardCard,
  type BoardState,
  boardResourceProfileOverflow,
  boardStageById,
  boardStageWithRole,
  compareBoardStages,
  effectiveBoardStageRole,
  type BoardWorkerCapacitySnapshot,
  type BoardResourceDimension,
  type BoardResourceProfile,
  type BoardWorkerId,
} from "@t3tools/contracts";

export type BoardPlacementGateKind =
  | "ready"
  | "offline"
  | "needs-update"
  | "no-checkout"
  | "provider-missing";

/** A Building step finished on a worker this recently counts it warm. */
export const PLACEMENT_WARM_WINDOW_MS = 24 * 60 * 60_000;

/** What the board knows about one worker when it places a card. */
export interface PlacementWorkerFacts {
  readonly workerId: BoardWorkerId;
  readonly label: string;
  /** The tunnel is up (always true for the board server). */
  readonly online: boolean;
  /** At or above the gateway's protocol floor. */
  readonly atFloor: boolean;
  /** Has a checkout of the project's repository. */
  readonly hasCheckout: boolean;
  /** The project's readiness there: ready, still on its way, failed and needing a human, or
      `outdated`: the project has readiness checks and the worker is too old to run them. */
  readonly readiness: "ready" | "pending" | "failed" | "outdated";
  readonly providerSignedIn: boolean;
  readonly quotaRoom: boolean;
  /** Held for another card, or being removed. */
  readonly closed: boolean;
  /** Null when the board has no capacity report from it: nothing is filtered on capacity. */
  readonly declared: BoardResourceProfile | null;
  /** What it offers now, less this pass's grants. */
  readonly headroom: BoardResourceProfile | null;
  readonly over: { readonly cpuRam: boolean; readonly disk: boolean } | null;
  /** This board's cards building or in review there, other than the one being placed. */
  readonly activeCards: number;
  /** Board server only: some thread on it is busy, board or not (or it couldn't be read). */
  readonly threadsBusy: boolean;
}

export type PlacementIneligibility =
  | "offline"
  | "needs-update"
  | "no-checkout"
  | "not-ready"
  | "setting-up"
  | "provider"
  | "quota"
  | "closed"
  | "too-big"
  | "capacity";

export interface PlacementVerdict {
  readonly workerId: BoardWorkerId;
  readonly ineligible: PlacementIneligibility | null;
  /** The dimension that doesn't fit, for `too-big` and `capacity`. */
  readonly dimension?: BoardResourceDimension;
}

/**
 * Whether a worker can take the card now. `force` (Start anyway) keeps only online, ready for
 * the project and the provider signed in: capacity, quota and holds are the worker's to judge.
 */
function placementVerdict(
  facts: PlacementWorkerFacts,
  profile: BoardResourceProfile,
  options: { readonly force?: boolean; readonly skipFit?: boolean } = {},
): PlacementVerdict {
  const no = (ineligible: PlacementIneligibility, dimension?: BoardResourceDimension) => ({
    workerId: facts.workerId,
    ineligible,
    ...(dimension === undefined ? {} : { dimension }),
  });
  if (!facts.online) return no("offline");
  if (!facts.atFloor) return no("needs-update");
  if (!facts.hasCheckout) return no("no-checkout");
  if (facts.readiness === "outdated") return no("needs-update");
  if (facts.readiness === "failed") return no("not-ready");
  if (facts.readiness === "pending") return no("setting-up");
  if (!facts.providerSignedIn) return no("provider");
  if (options.force === true) return { workerId: facts.workerId, ineligible: null };
  if (!facts.quotaRoom) return no("quota");
  if (facts.declared !== null) {
    const tooBig = boardResourceProfileOverflow(profile, facts.declared);
    if (tooBig !== null) return no("too-big", tooBig);
  }
  if (facts.closed) return no("closed");
  if (options.skipFit !== true && facts.headroom !== null) {
    if (facts.over?.cpuRam === true) return no("capacity", "cpu");
    if (facts.over?.disk === true) return no("capacity", "disk");
    const short = boardResourceProfileOverflow(profile, facts.headroom);
    if (short !== null) return no("capacity", short);
  }
  return { workerId: facts.workerId, ineligible: null };
}

/**
 * The room a worker keeps after the card, as a share of what it declares: the smaller of CPU
 * and RAM, with the dimension that sets it. Unknown capacity ranks below any known room.
 */
function placementRoomLeft(
  facts: PlacementWorkerFacts,
  profile: BoardResourceProfile,
): { readonly share: number; readonly dimension: "cpu" | "ram" } {
  if (facts.declared === null || facts.headroom === null) {
    return { share: Number.NEGATIVE_INFINITY, dimension: "ram" };
  }
  const share = (headroom: number, need: number, declared: number) =>
    declared <= 0 ? Number.NEGATIVE_INFINITY : (headroom - need) / declared;
  const cpu = share(facts.headroom.cpuCores, profile.cpuCores, facts.declared.cpuCores);
  const ram = share(facts.headroom.ramGiB, profile.ramGiB, facts.declared.ramGiB);
  return cpu < ram ? { share: cpu, dimension: "cpu" } : { share: ram, dimension: "ram" };
}

/** The last time one of this board's cards finished a successful Building step on each worker,
    for the same repository, within the warm window. */
export function warmWorkers(input: {
  readonly builds: ReadonlyArray<{ readonly workerId: BoardWorkerId; readonly at: number }>;
  readonly now: number;
}): ReadonlyMap<BoardWorkerId, number> {
  const warm = new Map<BoardWorkerId, number>();
  for (const build of input.builds) {
    if (input.now - build.at > PLACEMENT_WARM_WINDOW_MS || build.at > input.now) continue;
    if ((warm.get(build.workerId) ?? Number.NEGATIVE_INFINITY) < build.at) {
      warm.set(build.workerId, build.at);
    }
  }
  return warm;
}

export interface RankedPlacement {
  readonly workerId: BoardWorkerId;
  /** Why it was chosen, for the card's Worker row, should it be the one placed. */
  readonly reason: string;
}

const DIMENSION_NAMES = { cpu: "CPU", ram: "RAM" } as const;

/**
 * The eligible workers in placement order (T3O-143): remote workers by fewest active cards, then
 * warm, then room left, then id. The board server serves the app, so it goes last unless it is
 * fully idle and every remote has a card. A pin restricts the candidates to the pinned worker.
 */
export function rankPlacement(input: {
  readonly workers: ReadonlyArray<PlacementWorkerFacts>;
  readonly profile: BoardResourceProfile;
  readonly warm: ReadonlyMap<BoardWorkerId, number>;
  readonly pinnedWorkerId: BoardWorkerId | null;
  readonly repositoryLabel: string;
  readonly force?: boolean;
  /** Workers this pass may not place on (held for an earlier card, or denied this pass). */
  readonly excluded?: ReadonlySet<BoardWorkerId>;
  /** Workers this card holds: no fit filter there; the claim starts early (T3O-87). */
  readonly heldByCard?: ReadonlySet<BoardWorkerId>;
}): {
  readonly ranked: ReadonlyArray<RankedPlacement>;
  readonly verdicts: ReadonlyArray<PlacementVerdict>;
} {
  const pool =
    input.pinnedWorkerId === null
      ? input.workers
      : input.workers.filter((worker) => worker.workerId === input.pinnedWorkerId);
  const verdicts = pool.map((worker) =>
    input.excluded?.has(worker.workerId) === true
      ? { workerId: worker.workerId, ineligible: "closed" as const }
      : input.heldByCard?.has(worker.workerId) === true
        ? placementVerdict({ ...worker, closed: false }, input.profile, {
            force: input.force === true,
            skipFit: true,
          })
        : placementVerdict(worker, input.profile, { force: input.force === true }),
  );
  const eligible = pool.filter((_, index) => verdicts[index]!.ineligible === null);
  const rooms = new Map(
    eligible.map((worker) => [worker.workerId, placementRoomLeft(worker, input.profile)]),
  );
  const local = eligible.find((worker) => worker.workerId === BOARD_LOCAL_WORKER_ID);
  const remotes = eligible
    .filter((worker) => worker.workerId !== BOARD_LOCAL_WORKER_ID)
    .sort((left, right) => {
      if (left.activeCards !== right.activeCards) return left.activeCards - right.activeCards;
      const leftWarm = input.warm.get(left.workerId);
      const rightWarm = input.warm.get(right.workerId);
      if (leftWarm !== undefined || rightWarm !== undefined) {
        if (leftWarm === undefined) return 1;
        if (rightWarm === undefined) return -1;
        if (leftWarm !== rightWarm) return rightWarm - leftWarm;
      }
      const roomDelta = rooms.get(right.workerId)!.share - rooms.get(left.workerId)!.share;
      if (roomDelta !== 0 && !Number.isNaN(roomDelta)) return roomDelta;
      return left.workerId < right.workerId ? -1 : left.workerId > right.workerId ? 1 : 0;
    });
  const localFirst = local !== undefined && boardServerLeads(local, remotes);
  const ordered =
    local === undefined ? remotes : localFirst ? [local, ...remotes] : [...remotes, local];
  const otherWorkers = input.workers.some((worker) => worker.workerId !== BOARD_LOCAL_WORKER_ID);
  // The board server is never compared on count or room, so with it eligible say "remote".
  const among = local === undefined ? "ready workers" : "remote workers";
  const remoteReason = (worker: PlacementWorkerFacts, index: number) => {
    const runnerUp = remotes[index + 1];
    if (runnerUp !== undefined && worker.activeCards < runnerUp.activeCards) {
      return `fewest active cards among ${among}`;
    }
    if (input.warm.has(worker.workerId)) return `built ${input.repositoryLabel} most recently`;
    if (remotes.length === 1) {
      if (local === undefined) return "the only ready worker";
      return localFirst ? "the only other ready worker" : "kept this server free";
    }
    const room = rooms.get(worker.workerId)!;
    return room.share === Number.NEGATIVE_INFINITY
      ? "first ready worker"
      : `offered the most ${DIMENSION_NAMES[room.dimension]} among ${among}`;
  };
  const ranked = ordered.map((worker): RankedPlacement => {
    const reason =
      input.force === true
        ? "started anyway"
        : input.pinnedWorkerId !== null
          ? "pinned"
          : worker === local
            ? localFirst
              ? "this server had nothing running"
              : otherWorkers
                ? noOtherWorkerReason(input.workers, verdicts)
                : "the only ready worker"
            : remoteReason(worker, remotes.indexOf(worker));
    return { workerId: worker.workerId, reason };
  });
  return { ranked, verdicts };
}

const INELIGIBLE_PHRASES: Record<PlacementIneligibility, string> = {
  offline: "is offline",
  "needs-update": "needs a T3o update",
  "no-checkout": "has no checkout of the project",
  "not-ready": "failed the project's readiness checks",
  "setting-up": "is still setting up the project",
  provider: "isn't signed in to the provider",
  quota: "is at its provider's quota threshold",
  closed: "is reserved for another card",
  "too-big": "is too small for the card",
  capacity: "has no room",
};

/** Why the board server took a card other workers exist for: each other worker and what ruled
    it out, so a worker that quietly can't take the project's cards shows on the card. */
function noOtherWorkerReason(
  workers: ReadonlyArray<PlacementWorkerFacts>,
  verdicts: ReadonlyArray<PlacementVerdict>,
): string {
  const ruledOut = verdicts.flatMap((verdict) => {
    if (verdict.workerId === BOARD_LOCAL_WORKER_ID || verdict.ineligible === null) return [];
    const label = workers.find((worker) => worker.workerId === verdict.workerId)?.label;
    return [`${label ?? verdict.workerId} ${INELIGIBLE_PHRASES[verdict.ineligible]}`];
  });
  return ruledOut.length === 0
    ? "no other worker could take it"
    : `no other worker could take it: ${ruledOut.join("; ")}`;
}

/** The board server goes first only with no active card, no busy thread, and every eligible
    remote worker already building or reviewing a card. */
const boardServerLeads = (
  local: PlacementWorkerFacts,
  remotes: ReadonlyArray<PlacementWorkerFacts>,
): boolean =>
  remotes.length > 0 &&
  local.activeCards === 0 &&
  !local.threadsBusy &&
  remotes.every((worker) => worker.activeCards > 0);

/**
 * Whether the board server's busy threads could change this ranking: it is a candidate with no
 * active card, and every remote candidate has one. Only then is the (SQL) busy read worth making.
 */
export function boardServerIdlenessMatters(
  ranked: ReadonlyArray<RankedPlacement>,
  workers: ReadonlyArray<PlacementWorkerFacts>,
): boolean {
  const facts = new Map(workers.map((worker) => [worker.workerId, worker]));
  const local = ranked.some((entry) => entry.workerId === BOARD_LOCAL_WORKER_ID)
    ? facts.get(BOARD_LOCAL_WORKER_ID)
    : undefined;
  if (local === undefined) return false;
  const remotes = ranked
    .filter((entry) => entry.workerId !== BOARD_LOCAL_WORKER_ID)
    .map((entry) => facts.get(entry.workerId)!);
  return boardServerLeads({ ...local, threadsBusy: false }, remotes);
}

/**
 * The cards this board has building or in review on each worker (T3O-143): placed there with a
 * worktree, at or after the build-role stage and before the merge-role stage (so CI counts), not
 * archived, blocked or a group. With no build stage, nothing counts.
 */
export function activeCardsByWorker(
  board: BoardState,
  excludeCardId: string | null,
): ReadonlyMap<BoardWorkerId, ReadonlySet<string>> {
  const active = new Map<BoardWorkerId, Set<string>>();
  const build = boardStageWithRole(board, "build");
  if (build === null) return active;
  const merge = boardStageWithRole(board, "merge");
  for (const card of board.cards) {
    if (String(card.id) === excludeCardId) continue;
    if (card.archivedAt !== null || card.blocked || card.group !== null) continue;
    const workerId = boardCardPlacementTarget(card);
    if (workerId === null) continue;
    const stage = boardStageById(board, card.stage);
    if (stage === null || compareBoardStages(stage, build) < 0) continue;
    if (
      merge !== null
        ? compareBoardStages(stage, merge) >= 0
        : effectiveBoardStageRole(stage) === "done"
    ) {
      continue;
    }
    let cards = active.get(workerId);
    if (cards === undefined) active.set(workerId, (cards = new Set()));
    cards.add(String(card.id));
  }
  return active;
}

/** Why a card waits when no worker can take it now. */
export type PlacementWait =
  /** Amber: no worker is online and ready for the project with the provider signed in. */
  | { readonly kind: "no-ready-worker" }
  /** Amber: larger than any ready worker declares (or the pin, when pinned). */
  | {
      readonly kind: "too-big";
      readonly dimension: BoardResourceDimension;
      readonly workerId: BoardWorkerId | null;
    }
  /** Blue: a wait that clears by itself, the one that rules out the most workers. */
  | {
      readonly kind: "queued";
      readonly reason: Exclude<PlacementIneligibility, "too-big">;
      readonly workerId: BoardWorkerId | null;
      readonly dimension?: BoardResourceDimension;
    };

const QUEUED_ORDER: ReadonlyArray<Exclude<PlacementIneligibility, "too-big">> = [
  "capacity",
  "closed",
  "quota",
  "setting-up",
  "not-ready",
  "no-checkout",
  "provider",
  "needs-update",
  "offline",
];

/**
 * The one reason a waiting card shows. Blocked beats queued: no worker ready for the project,
 * then too big for every ready worker. Among queued reasons, the one ruling out the most
 * workers, ties broken toward the one that clears soonest.
 */
export function placementWait(input: {
  readonly verdicts: ReadonlyArray<PlacementVerdict>;
  readonly pinned: boolean;
}): PlacementWait {
  const readyFor = input.verdicts.filter(
    (verdict) =>
      verdict.ineligible !== "offline" &&
      verdict.ineligible !== "needs-update" &&
      verdict.ineligible !== "no-checkout" &&
      verdict.ineligible !== "not-ready" &&
      verdict.ineligible !== "setting-up" &&
      verdict.ineligible !== "provider",
  );
  const onTheirWay = input.verdicts.some(
    (verdict) => verdict.ineligible === "setting-up" || verdict.ineligible === "offline",
  );
  if (readyFor.length === 0 && !onTheirWay && !input.pinned) return { kind: "no-ready-worker" };
  if (readyFor.length > 0 && readyFor.every((verdict) => verdict.ineligible === "too-big")) {
    const first = readyFor[0]!;
    return {
      kind: "too-big",
      dimension: first.dimension ?? "cpu",
      workerId: input.pinned ? first.workerId : null,
    };
  }
  const counts = new Map<Exclude<PlacementIneligibility, "too-big">, number>();
  for (const verdict of input.verdicts) {
    if (verdict.ineligible === null || verdict.ineligible === "too-big") continue;
    counts.set(verdict.ineligible, (counts.get(verdict.ineligible) ?? 0) + 1);
  }
  let best: Exclude<PlacementIneligibility, "too-big"> | null = null;
  for (const reason of QUEUED_ORDER) {
    const count = counts.get(reason) ?? 0;
    if (count > 0 && (best === null || count > counts.get(best)!)) best = reason;
  }
  if (best === null) return { kind: "no-ready-worker" };
  const subject = input.verdicts.find((verdict) => verdict.ineligible === best);
  return {
    kind: "queued",
    reason: best,
    workerId: subject?.workerId ?? null,
    ...(subject?.dimension === undefined ? {} : { dimension: subject.dimension }),
  };
}

/** The board server is a candidate only with build capacity declared. */
export const localIsBuildCandidate = (declared: BoardResourceProfile | null): boolean =>
  declared === null || declared.cpuCores > 0 || declared.ramGiB > 0;

/** A reporting worker placement could use for a project now: its gate is ready, its readiness for
    the project isn't pending or failed, and this server only with build capacity declared. */
export function boardWorkerReadyForProject(input: {
  readonly workerId: BoardWorkerId;
  readonly gate: BoardPlacementGateKind;
  readonly snapshot: BoardWorkerCapacitySnapshot;
  readonly repositoryKey: string | null;
  readonly projectId: string;
  /** T3o (T3O-124): the project's readiness runs something, so an old worker can't be asked. */
  readonly readinessConfigured: boolean;
}): boolean {
  if (input.workerId === BOARD_LOCAL_WORKER_ID && !localIsBuildCandidate(input.snapshot.declared))
    return false;
  if (input.gate !== "ready") return false;
  if (input.readinessConfigured && !boardWorkerSpeaksReadiness(input.snapshot)) {
    return false;
  }
  const readiness = input.snapshot.readiness.find((entry) =>
    boardReadinessIsFor(entry, input.repositoryKey, input.projectId),
  );
  return readiness === undefined || readiness.state === "ready";
}

/**
 * The facts for one worker, from the board's worker summary (status and checkouts, through
 * `boardPlacementGate`'s answer) and its last capacity snapshot, less this pass's grants. A
 * readiness or provider the snapshot doesn't name is left to the worker's own claim to refuse.
 */
export function placementFacts(input: {
  readonly workerId: BoardWorkerId;
  readonly label: string;
  readonly gate: BoardPlacementGateKind;
  readonly snapshot: BoardWorkerCapacitySnapshot | null;
  readonly repositoryKey: string | null;
  readonly projectId: string;
  /** T3o (T3O-124): see `boardWorkerReadyForProject`. */
  readonly readinessConfigured: boolean;
  readonly providerInstanceId: string | null;
  readonly granted: BoardResourceProfile | null;
  readonly closed: boolean;
  readonly activeCards: number;
  readonly threadsBusy: boolean;
}): PlacementWorkerFacts {
  const snapshot = input.snapshot;
  const readinessEntry =
    snapshot?.readiness.find((entry) =>
      boardReadinessIsFor(entry, input.repositoryKey, input.projectId),
    ) ?? null;
  const tooOld =
    input.readinessConfigured && snapshot !== null && !boardWorkerSpeaksReadiness(snapshot);
  const readiness: PlacementWorkerFacts["readiness"] = tooOld
    ? "outdated"
    : readinessEntry === null || readinessEntry.state === "ready"
      ? "ready"
      : readinessEntry.state === "cloning" || readinessEntry.state === "checking"
        ? "pending"
        : "failed";
  const provider =
    input.providerInstanceId === null
      ? undefined
      : snapshot?.providers.find((candidate) => candidate.instanceId === input.providerInstanceId);
  const headroom =
    snapshot === null
      ? null
      : input.granted === null
        ? snapshot.headroom
        : {
            cpuCores: snapshot.headroom.cpuCores - input.granted.cpuCores,
            ramGiB: snapshot.headroom.ramGiB - input.granted.ramGiB,
            diskGB: snapshot.headroom.diskGB - input.granted.diskGB,
          };
  return {
    workerId: input.workerId,
    label: input.label,
    online: input.gate !== "offline",
    atFloor: input.gate !== "needs-update",
    hasCheckout: input.gate !== "no-checkout",
    readiness,
    providerSignedIn:
      input.gate !== "provider-missing" && provider?.account.status !== "signed-out",
    quotaRoom:
      provider === undefined ||
      (!provider.quota.exhausted &&
        !provider.quota.windows.some((window) => window.gating && window.nearLimit === true)),
    closed: input.closed,
    declared: snapshot?.declared ?? null,
    headroom,
    over: snapshot?.over ?? null,
    activeCards: input.activeCards,
    threadsBusy: input.threadsBusy,
  };
}

/**
 * Successful Building steps of this board's cards on the same repository, with the worker each
 * ran on (its thread link's worker). Reviews and CI never count: only the build stage's step.
 */
export function boardBuildHistory(input: {
  readonly board: Pick<BoardState, "cards" | "stepCompletions">;
  readonly buildStageId: string | null;
  readonly sameRepository: (projectId: BoardCard["projectId"]) => boolean;
  /** Only builds `warmWorkers` would count at this time: older ones are never looked up. */
  readonly now: number;
}): ReadonlyArray<{ readonly workerId: BoardWorkerId; readonly at: number }> {
  if (input.buildStageId === null) return [];
  const builds: Array<{ readonly workerId: BoardWorkerId; readonly at: number }> = [];
  let cardsById: ReadonlyMap<string, BoardCard> | undefined;
  for (const completion of input.board.stepCompletions ?? []) {
    if (completion.stepId !== input.buildStageId || completion.outcome !== "succeeded") continue;
    const at = Date.parse(completion.completedAt);
    if (Number.isNaN(at) || input.now - at > PLACEMENT_WARM_WINDOW_MS || at > input.now) continue;
    cardsById ??= new Map(input.board.cards.map((card) => [card.id, card]));
    const card = cardsById.get(completion.cardId);
    if (card === undefined || !input.sameRepository(card.projectId)) continue;
    const link =
      completion.threadId === null
        ? undefined
        : card.threadLinks.find((candidate) => candidate.threadId === completion.threadId);
    // Where an unlinked build ran is unknown: it warms no worker.
    if (link === undefined) continue;
    builds.push({ workerId: boardThreadLinkWorkerId(link), at });
  }
  return builds;
}
