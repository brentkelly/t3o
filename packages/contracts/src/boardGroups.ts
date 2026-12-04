/**
 * A card with children is a group, one without is a leaf, and only leaves run the
 * pipeline. Every rule the decider, the reactor and the clients share lives here, so a
 * refusal and the control that would trigger it can never disagree.
 */
import {
  BoardStageId,
  boardCardHasLiveBranch,
  boardCardIntegrationAncestor,
  boardCardMergesIntoIntegrationBranch,
  boardCardPlans,
  isBoardPlanPlanned,
  boardNextStageId,
  boardProjectStagesInOrder,
  boardStageBeforeBuild,
  boardStageById,
  boardStageIndex,
  boardProjectFirstStageId,
  boardStagesInOrder,
  boardStageWithRole,
  isBoardStageAtOrAfterBuild,
  boardPlanId,
  compareBoardStages,
  effectiveBoardStageRole,
  type BoardCard,
  type BoardCardGroup,
  type BoardCardId,
  type BoardCardShell,
  type BoardPlan,
  type BoardSplitRecommendation,
  type BoardState,
  isBoardDeferredStage,
} from "./board.ts";
import type { ProjectId } from "./baseSchemas.ts";

/**
 * A card's group settings, or null for a leaf. A card that has live children
 * but no settings is a split parent written before groups existed: it reads as
 * what migrations 051 and 055 backfill — its own integration branch,
 * auto-build and auto-merge on — so a legacy log and a migrated table agree.
 */
export function boardCardGroupOf(board: BoardState, card: BoardCard): BoardCardGroup | null {
  if (card.group !== null) return card.group;
  if (
    !board.cards.some(
      (candidate) => candidate.parentCardId === card.id && candidate.archivedAt === null,
    )
  ) {
    return null;
  }
  const done = boardStageWithRole(board, "done")?.stageId ?? null;
  return defaultBoardCardGroup(board, card, {
    target: "own",
    autoBuild: true,
    // Begun as migration 055 backfills it: the parent or a live child has
    // reached the build stage.
    started:
      isBoardStageAtOrAfterBuild(board, card.stage) ||
      board.cards.some(
        (candidate) =>
          candidate.parentCardId === card.id &&
          candidate.archivedAt === null &&
          isBoardStageAtOrAfterBuild(board, candidate.stage),
      ),
    prevStage: boardGroupPlacedStage(board, card.stage),
    integrated: card.stage === done,
  });
}

/** A partial write of a group's settings, as `board.card.set-group-settings` carries it. */
export type BoardGroupSettingsChange = {
  readonly [K in "target" | "autoBuild" | "autoMerge" | "autoPlan" | "autoSignOff"]?:
    | BoardCardGroup[K]
    | undefined;
};

/**
 * The group a settings change produces. A real target change with auto-merge omitted sets
 * auto-merge to `target === "own"`, so a full-settings save keeps an explicit choice.
 */
export function boardNextGroupSettings(
  group: BoardCardGroup,
  change: BoardGroupSettingsChange,
): BoardCardGroup {
  const transitionMerge =
    change.autoMerge === undefined && change.target !== undefined && change.target !== group.target
      ? { autoMerge: change.target === "own" }
      : {};
  return {
    ...group,
    ...(change.target === undefined ? {} : { target: change.target }),
    ...(change.autoBuild === undefined ? {} : { autoBuild: change.autoBuild }),
    ...(change.autoMerge === undefined ? {} : { autoMerge: change.autoMerge }),
    ...(change.autoPlan === undefined ? {} : { autoPlan: change.autoPlan }),
    ...(change.autoSignOff === undefined ? {} : { autoSignOff: change.autoSignOff }),
    ...transitionMerge,
  };
}

const BOARD_GROUP_AUTOMATION_FLAGS = ["autoPlan", "autoSignOff", "autoBuild", "autoMerge"] as const;

/** The group Automation flags a settings change turns from off to on. Auto-merge never counts
    while board-wide Auto-merge is on, since the group's flag then changes nothing. */
export function boardGroupFlagsTurnedOn(input: {
  readonly group: BoardCardGroup;
  readonly change: BoardGroupSettingsChange;
  readonly boardWideAutoMerge: boolean;
}): ReadonlyArray<(typeof BOARD_GROUP_AUTOMATION_FLAGS)[number]> {
  const next = boardNextGroupSettings(input.group, input.change);
  return BOARD_GROUP_AUTOMATION_FLAGS.filter(
    (flag) =>
      !input.group[flag] && next[flag] && !(flag === "autoMerge" && input.boardWideAutoMerge),
  );
}

function isBoardCardGroup(board: BoardState, card: BoardCard): boolean {
  return boardCardGroupOf(board, card) !== null;
}

/**
 * The plan row a split child owns: a copy of the plan it was cut
 * from, so it counts as planned on its own. Shared by both projections and
 * mirrored by migration 051, so replay equals rehydration.
 */
export function boardSplitChildPlanCopy(
  source: Pick<BoardPlan, "planId" | "cardId" | "title" | "summary">,
  child: { readonly id: BoardCardId; readonly createdAt: string },
): BoardPlan {
  const key = String(source.planId).slice(String(source.cardId).length + 2);
  return {
    planId: boardPlanId(child.id, key),
    cardId: child.id,
    title: source.title,
    summary: source.summary,
    dependsOn: [],
    ordinal: 0,
    locked: false,
    createdAt: child.createdAt,
    updatedAt: child.createdAt,
  };
}

/** Every live (non-archived) child of `cardId`, in board order. */
export function boardCardLiveChildren(
  board: BoardState,
  cardId: BoardCardId,
): ReadonlyArray<BoardCard> {
  return board.cards.filter((card) => card.parentCardId === cardId && card.archivedAt === null);
}

/**
 * Whether a childless group should revert to a plain card. A group whose
 * children were archived finished as a group and stays one; only a group
 * emptied by regrouping or deletion reverts.
 */
export function boardGroupRevertsToCard(
  board: BoardState,
  card: Pick<BoardCard, "id" | "group">,
  group: Pick<BoardCardGroup, "heading">,
): boolean {
  if (group.heading || card.group === null) return false;
  return !board.cards.some((candidate) => candidate.parentCardId === card.id);
}

/** The children that count toward a group's progress: live and not deferred. */
export function boardCardActiveChildren(
  board: BoardState,
  cardId: BoardCardId,
): ReadonlyArray<BoardCard> {
  return boardCardLiveChildren(board, cardId).filter((card) => !isBoardDeferredStage(card.stage));
}

/** The ancestor chain of a card, nearest first. Guards against a corrupt
    cycle rather than looping forever. */
export function boardCardAncestors(
  board: BoardState,
  card: Pick<BoardCard, "id" | "parentCardId">,
): ReadonlyArray<BoardCard> {
  const out: BoardCard[] = [];
  const seen = new Set<BoardCardId>([card.id]);
  let parentId = card.parentCardId;
  while (parentId !== null && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = board.cards.find((candidate) => candidate.id === parentId);
    if (parent === undefined) break;
    out.push(parent);
    parentId = parent.parentCardId;
  }
  return out;
}

/** Every live descendant of `cardId`, depth-first. */
export function boardCardLiveDescendants(
  board: BoardState,
  cardId: BoardCardId,
): ReadonlyArray<BoardCard> {
  const out: BoardCard[] = [];
  const seen = new Set<BoardCardId>([cardId]);
  const walk = (id: BoardCardId) => {
    for (const child of boardCardLiveChildren(board, id)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      out.push(child);
      walk(child.id);
    }
  };
  walk(cardId);
  return out;
}

/** Whether `ancestorId` is `card` itself or one of its ancestors. */
export function isBoardCardSelfOrAncestor(
  board: BoardState,
  card: Pick<BoardCard, "id" | "parentCardId">,
  ancestorId: BoardCardId,
): boolean {
  return card.id === ancestorId || boardCardAncestors(board, card).some((a) => a.id === ancestorId);
}

/**
 * Whether work has started on a leaf: it reached the build stage, or it
 * still owns a branch from having been there. A group is never started — its
 * children are.
 */
export function isBoardCardStarted(board: BoardState, card: BoardCard): boolean {
  if (isBoardCardGroup(board, card)) return false;
  return isBoardStageAtOrAfterBuild(board, card.stage) || boardCardHasLiveBranch(card);
}

/**
 * Where a group may be placed by hand: anything before the build stage. A
 * stage at or past build (or Deferred, or an unknown id) clamps to the stage
 * immediately before build, so a placed group never claims to be running.
 */
function boardGroupPlacedStage(board: BoardState, stageId: BoardStageId): BoardStageId {
  if (boardStageIndex(board, stageId) >= 0 && !isBoardStageAtOrAfterBuild(board, stageId)) {
    return stageId;
  }
  return boardStageBeforeBuild(board)?.stageId ?? boardStagesInOrder(board)[0]!.stageId;
}

/** The settings a card takes when it first becomes a group. An own-branch
    group auto-merges its children into that branch unless told otherwise. */
export function defaultBoardCardGroup(
  board: BoardState,
  card: Pick<BoardCard, "stage">,
  overrides?: Partial<BoardCardGroup>,
): BoardCardGroup {
  return {
    target: "inherit",
    autoBuild: false,
    autoMerge: overrides?.target === "own",
    autoPlan: false,
    autoSignOff: false,
    started: false,
    placed: boardGroupPlacedStage(board, card.stage),
    prevStage: card.stage,
    heading: false,
    integrated: false,
    ...overrides,
  };
}

/**
 * The stage an emptied group reverts to: its pre-group stage, capped at Sprint so it never
 * claims a plan or build it no longer has. Walks the card's own project pipeline, falling
 * back to the nearest earlier stage the project still uses. A deferred group stays deferred.
 */
export function boardGroupRevertStage(
  board: BoardState,
  card: Pick<BoardCard, "stage" | "group"> & { readonly projectId: ProjectId | null },
): BoardStageId {
  if (isBoardDeferredStage(card.stage)) return card.stage;
  const ordered = boardProjectStagesInOrder(board, card.projectId).filter(
    (stage) => !stage.retired,
  );
  const planIndex = ordered.findIndex((stage) => effectiveBoardStageRole(stage) === "plan");
  const capIndex = planIndex > 0 ? planIndex - 1 : 0;
  const wanted = card.group?.prevStage ?? card.stage;
  let index = ordered.findIndex((stage) => stage.stageId === wanted);
  if (index < 0) {
    const row = boardStageById(board, wanted);
    if (row === null) return ordered[0]!.stageId;
    index = ordered.reduce(
      (last, stage, position) => (compareBoardStages(stage, row) <= 0 ? position : last),
      0,
    );
  }
  return ordered[Math.min(index, capIndex)]!.stageId;
}

/**
 * Done when every active (not Deferred) child is done, after an `own` group's integration
 * review; Building while any active child is at build or later; otherwise `placed`. A child
 * group contributes its own derived stage, so stored stages of a subtree are never read.
 */
export function deriveBoardGroupStage(board: BoardState, card: BoardCard): BoardStageId {
  return deriveWithMemo(board, card, new Map());
}

function deriveWithMemo(
  board: BoardState,
  card: BoardCard,
  memo: Map<BoardCardId, BoardStageId>,
): BoardStageId {
  const known = memo.get(card.id);
  if (known !== undefined) return known;
  memo.set(card.id, card.stage);
  const group = boardCardGroupOf(board, card);
  if (group === null || isBoardDeferredStage(card.stage)) return card.stage;
  // An emptied group (every child archived) keeps its stage, as the decider leaves it.
  if (boardCardLiveChildren(board, card.id).length === 0) return card.stage;
  const active = boardCardActiveChildren(board, card.id);
  const stages = active.map((child) => deriveWithMemo(board, child, memo));
  const done = boardStageWithRole(board, "done");
  const build = boardStageWithRole(board, "build");
  let derived: BoardStageId;
  if (done !== null && active.length > 0 && stages.every((stage) => stage === done.stageId)) {
    derived =
      group.target === "own" && !group.integrated
        ? integrationLaneStage(board, card, build?.stageId ?? null, done.stageId)
        : done.stageId;
  } else if (
    build !== null &&
    (stages.some((stage) => isBoardStageAtOrAfterBuild(board, stage)) ||
      (group.started && card.stage === build.stageId))
  ) {
    derived = build.stageId;
  } else {
    derived = group.placed;
  }
  memo.set(card.id, derived);
  return derived;
}

/** The integration review lane: the stage after build, or wherever a human
    has already walked the group along that lane short of Done. */
function integrationLaneStage(
  board: BoardState,
  card: BoardCard,
  buildStageId: BoardStageId | null,
  doneStageId: BoardStageId,
): BoardStageId {
  const lane = buildStageId === null ? null : boardNextStageId(board, buildStageId, card.projectId);
  if (lane === null) return doneStageId;
  const laneIndex = boardStageIndex(board, lane);
  const current = boardStageIndex(board, card.stage);
  const doneIndex = boardStageIndex(board, doneStageId);
  return current >= laneIndex && current < doneIndex ? card.stage : lane;
}

/**
 * Why a group's merge target cannot change, or null when it can: a target is
 * locked while any descendant leaf has started and not finished, because that
 * leaf's branch was cut from the old target.
 */
export function boardGroupTargetLockReason(board: BoardState, card: BoardCard): string | null {
  const done = boardStageWithRole(board, "done")?.stageId ?? null;
  const started = boardCardLiveDescendants(board, card.id).filter(
    (descendant) => isBoardCardStarted(board, descendant) && descendant.stage !== done,
  );
  if (started.length === 0) return null;
  return `Work has started on ${started
    .map((descendant) => descendant.key)
    .join(", ")} under '${card.key}'; its merge target is locked until that work finishes.`;
}

/**
 * Why cards can't arrive under `parent`: an integration branch lives
 * in one repository, so every card landing on one must share the project of
 * the group that owns it. `arriving` is every card that would sit there,
 * subtrees included. Null when they may, or when they land on trunk.
 */
export function boardGroupProjectRefusal(
  board: BoardState,
  parent: BoardCard,
  arriving: ReadonlyArray<Pick<BoardCard, "key" | "projectId">>,
): string | null {
  const group = boardCardGroupOf(board, parent) ?? defaultBoardCardGroup(board, parent);
  const owner = group.target === "own" ? parent : boardCardIntegrationAncestor(board, parent);
  if (owner === null) return null;
  const foreign = arriving.find((card) => card.projectId !== owner.projectId);
  if (foreign === undefined) return null;
  return `Can't put '${foreign.key}' under '${parent.key}': it's in another project, and the integration branch of '${owner.key}' lives in that card's repository.`;
}

/** Why a group can't take its own integration branch because its subtree
    spans projects, or null when it can. */
export function boardGroupOwnTargetProjectRefusal(
  board: BoardState,
  card: BoardCard,
): string | null {
  const foreign = boardCardLiveDescendants(board, card.id).find(
    (descendant) => descendant.projectId !== card.projectId,
  );
  if (foreign === undefined) return null;
  return `Can't give '${card.key}' its own branch: '${foreign.key}' is in another project, and an integration branch lives in one repository.`;
}

/**
 * Whether a card counts as PLANNED: it owns a plan row. A split child
 * owns a copy of the plan it was cut from, so this needs no parent special case.
 */
export function isBoardCardPlanned(board: BoardState, cardId: BoardCardId): boolean {
  return boardCardPlans(board, cardId).length > 0;
}

/**
 * Fallback for an omitted field: every child planned means auto-build on with its own
 * branch, otherwise auto-build off and inherit. A card already merging into an ancestor's
 * integration branch prefers inherit, so nested splits do not stack integration reviews.
 */
export function boardSplitRecommendationFallback(input: {
  readonly plans: ReadonlyArray<Pick<BoardPlan, "planned">>;
  readonly underIntegrationBranch: boolean;
}): BoardSplitRecommendation {
  const allPlanned = input.plans.every(isBoardPlanPlanned);
  return {
    autoBuild: allPlanned,
    mergeTarget: allPlanned && !input.underIntegrationBranch ? "own" : "inherit",
  };
}

/** `boardCardMergesIntoIntegrationBranch` read from the client's shells,
    which carry `cardId` and leave `parentCardId` / `group` absent for null. */
export function boardShellMergesIntoIntegrationBranch(
  shells: ReadonlyArray<Pick<BoardCardShell, "cardId" | "parentCardId" | "group">>,
  card: { readonly parentCardId?: BoardCardId | null | undefined },
): boolean {
  const cards = shells.map((shell) => ({
    id: shell.cardId,
    parentCardId: shell.parentCardId ?? null,
    group: shell.group ?? null,
  }));
  return (
    boardCardIntegrationAncestor({ cards }, { parentCardId: card.parentCardId ?? null }) !== null
  );
}

/** A card's split recommendation: the stored one, or the fallback for a
    proposal made before recommendations were recorded. */
export function boardSplitRecommendationOf(
  board: BoardState,
  card: BoardCard,
): BoardSplitRecommendation {
  return (
    card.splitRecommendation ??
    boardSplitRecommendationFallback({
      plans: boardCardPlans(board, card.id),
      underIntegrationBranch: boardCardMergesIntoIntegrationBranch(board, card),
    })
  );
}

/** Whether two group settings are the same, field for field. */
export function boardCardGroupsEqual(
  left: BoardCardGroup | null,
  right: BoardCardGroup | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.target === right.target &&
    left.autoBuild === right.autoBuild &&
    left.autoMerge === right.autoMerge &&
    left.autoPlan === right.autoPlan &&
    left.autoSignOff === right.autoSignOff &&
    left.started === right.started &&
    left.placed === right.placed &&
    left.prevStage === right.prevStage &&
    left.heading === right.heading &&
    left.integrated === right.integrated
  );
}

/** A card shell's place in the tree, as clients hold it. */
type BoardShellTreeNode = { readonly cardId: string; readonly parentCardId?: string | undefined };

/** The ids of a card's ancestors, from its parent up, over client shells. */
export function boardShellAncestorIds(
  shells: ReadonlyArray<BoardShellTreeNode>,
  parentCardId: string | null | undefined,
): ReadonlySet<string> {
  const byId = new Map(shells.map((shell) => [String(shell.cardId), shell]));
  const out = new Set<string>();
  let current = parentCardId == null ? null : String(parentCardId);
  while (current !== null && !out.has(current)) {
    out.add(current);
    const parent = byId.get(current)?.parentCardId;
    current = parent == null ? null : String(parent);
  }
  return out;
}

/** The ids of every card below `cardId`, over client shells. */
export function boardShellDescendantIds(
  shells: ReadonlyArray<BoardShellTreeNode>,
  cardId: string,
): ReadonlySet<string> {
  const out = new Set<string>();
  const walk = (id: string) => {
    for (const shell of shells) {
      if (shell.parentCardId == null || String(shell.parentCardId) !== id) continue;
      const childId = String(shell.cardId);
      if (out.has(childId)) continue;
      out.add(childId);
      walk(childId);
    }
  };
  walk(String(cardId));
  return out;
}

/**
 * A new phase: a group's deferred cards move out to a fresh sibling
 * group, a heading created next to it, and land in that group's Backlog. One
 * rule set shared by the board's dialog and `board_new_phase`, which both
 * compose it from create, move-cards and move.
 */
export type BoardNewPhasePlan =
  | { readonly kind: "refused"; readonly reason: string }
  | {
      readonly kind: "ok";
      readonly group: BoardCard;
      /** Where the new heading sits: beside the group, under its parent. */
      readonly parentCardId: BoardCardId | null;
      /** The heading's stage: its project's first stage. */
      readonly headingStage: BoardStageId;
      /** The deferred cards to move, in board order. */
      readonly cardIds: ReadonlyArray<BoardCardId>;
      /** Where the moved cards land inside the new heading. */
      readonly cardStage: BoardStageId;
    };

/** Where a card created with no stage lands: Planning under a parent
    group that has started, so it joins the running work instead of stalling
    the group in Backlog; otherwise the project's first stage. */
export function boardCreateDefaultStage(
  board: BoardState,
  parentStarted: boolean,
  projectId: ProjectId | null,
): BoardStageId {
  const first = boardProjectFirstStageId(board, projectId);
  return parentStarted ? (boardStageWithRole(board, "plan")?.stageId ?? first) : first;
}

export function boardNewPhasePlan(
  board: BoardState,
  groupId: BoardCardId,
  cardIds: ReadonlyArray<BoardCardId>,
): BoardNewPhasePlan {
  const group = board.cards.find((card) => card.id === groupId && card.archivedAt === null);
  if (group === undefined || boardCardGroupOf(board, group) === null) {
    return { kind: "refused", reason: `Card '${groupId}' is not a group.` };
  }
  if (cardIds.length === 0) {
    return { kind: "refused", reason: "Pick at least one deferred card for the new phase." };
  }
  const deferred = boardCardLiveChildren(board, group.id).filter((card) =>
    isBoardDeferredStage(card.stage),
  );
  const wanted = new Set(cardIds);
  const stray = cardIds.find((id) => !deferred.some((card) => card.id === id));
  if (stray !== undefined) {
    const key = board.cards.find((card) => card.id === stray)?.key ?? stray;
    return {
      kind: "refused",
      reason: `'${key}' is not a deferred card of '${group.key}'; only deferred cards move to a new phase.`,
    };
  }
  const first = boardProjectFirstStageId(board, group.projectId);
  return {
    kind: "ok",
    group,
    parentCardId: group.parentCardId,
    headingStage: first,
    cardIds: deferred.filter((card) => wanted.has(card.id)).map((card) => card.id),
    cardStage: first,
  };
}

/** The new phase's default title: `‹Group›: Phase 2`, or `Phase n+1` when the
    group's title already ends `: Phase n`. */
export function boardNextPhaseTitle(title: string): string {
  const match = /^(.*): Phase (\d+)$/.exec(title.trim());
  if (match !== null) return `${match[1]}: Phase ${Number(match[2]) + 1}`;
  return `${title.trim()}: Phase 2`;
}

/** The brief a new phase's heading is created with. */
export function boardNewPhaseBrief(group: Pick<BoardCard, "key" | "title">): string {
  return `Next phase of ${group.key} · ${group.title}.`;
}
