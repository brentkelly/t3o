/**
 * T3o: the operator inbox (T3O-158). Pure: what waits on a human, one item per card or
 * thread, and how the items rank. Derivation never reads the clock; snoozes and the settle
 * grace are applied afterwards by `boardInboxClockPass`, so a timer re-runs only that pass.
 */
import { DateTime } from "effect";

import {
  BOARD_ATTENTION_SETTLE_MS,
  boardCardAttention,
  boardCardShellPendingSplit,
  effectiveBoardStageRole,
  isBoardCardAwaitingPermission,
  isBoardCardCiActive,
  isBoardCardWorking,
  type BoardCardId,
  type BoardCardPriority,
  type BoardInboxAcknowledgeCommand,
  type BoardInboxAcknowledgement,
  type BoardInboxSnooze,
  type BoardInboxSnoozeCommand,
  type BoardInboxState,
  type BoardInboxUnacknowledgeCommand,
  type BoardInboxUnsnoozeCommand,
  type BoardInboxReview,
  type BoardInboxReviewDoneCommand,
  type BoardInboxSnoozeReviewCommand,
  type BoardParkList,
  type BoardState,
  type BoardStageId,
  type BoardCardShell,
  type BoardCardStepStalledReason,
  type BoardStageDefinition,
  type BoardStageRole,
} from "./board.ts";
import { boardTextEndsWithQuestion } from "./boardStopSignal.ts";
import { isListedThreadLineage, type OrchestrationV2ThreadShell } from "./orchestrationV2.ts";

const BOARD_INBOX_ITEM_TYPES = [
  "question",
  "approval",
  "plan",
  "sign-off",
  "failed",
  "stalled",
  "info",
] as const;
export type BoardInboxItemType = (typeof BOARD_INBOX_ITEM_TYPES)[number];

/** The types that block work until a human acts; everything else is Info. */
export const BOARD_INBOX_BLOCKING_TYPES: ReadonlySet<BoardInboxItemType> = new Set([
  "question",
  "approval",
  "plan",
  "sign-off",
  "failed",
  "stalled",
]);

/** Why a card item exists, finer than its type: the action table keys on it. */
export type BoardInboxCardReason =
  | "input"
  | "permission"
  | "split"
  | "plan"
  | "ready"
  | "merge-gave-up"
  | "ci-stopped"
  | "stalled"
  | "no-pr"
  | "held"
  | "stopped"
  | "review-held"
  | "review-stuck"
  | "done";

export interface BoardInboxCardItem {
  readonly kind: "card";
  /** `card:<cardId>:<type>:<stageId>`: stable, never a label. */
  readonly key: string;
  readonly type: BoardInboxItemType;
  readonly reason: BoardInboxCardReason;
  readonly cardId: BoardCardId;
  readonly cardKey: string;
  readonly projectId: string;
  readonly title: string;
  readonly stageId: string;
  readonly priority: BoardCardPriority;
  readonly orderKey: string;
  /** The card's active thread, whose latest message previews the row. */
  readonly threadId: string | null;
  readonly prNumber: number | null;
  /** Fallback preview when the client lacks the thread's shell. */
  readonly detail: string;
  /** When the wait began (`boardInboxWaitingSince`); null when unknown. */
  readonly waitingSince: string | null;
  /** Epoch millis before which the item is still inside the settle grace; the clock pass
      hides it until then. Null when no grace applies. A running step's stall uses it too: hidden
      until its thread is silent past the stage's timeout, for ever when that is unknown. */
  readonly settleUntil: number | null;
}

export type BoardInboxThreadReason = "request" | "question" | "completed" | "failed" | "stalled";

export interface BoardInboxThreadItem {
  readonly kind: "thread";
  /** `thread:<envId>:<threadId>:<runId|requestId>`. */
  readonly key: string;
  readonly type: BoardInboxItemType;
  readonly reason: BoardInboxThreadReason;
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly requestId: string | null;
  readonly preview: string | null;
  readonly waitingSince: string | null;
  /** The thread's own snooze, epoch millis; the clock pass applies it. */
  readonly snoozedUntil: number | null;
  /** A running thread's stall: hidden until it has been silent this long (epoch millis). */
  readonly settleUntil?: number | null;
}

export type BoardInboxItem = BoardInboxCardItem | BoardInboxThreadItem;

/** A card snooze as the clock pass reads it (`BoardInboxSnooze`). */
export type BoardInboxCardSnooze = Pick<
  BoardInboxSnooze,
  "itemKey" | "until" | "count" | "waitingSince"
>;

// ── Inbox state ───────────────────────────────────────────────────────────

/** A card item key's parts, or null for a thread key or anything malformed. */
export function parseBoardInboxCardItemKey(itemKey: string): {
  readonly cardId: BoardCardId;
  readonly type: BoardInboxItemType;
  readonly stageId: BoardStageId;
} | null {
  const parts = itemKey.split(":");
  if (parts.length !== 4 || parts[0] !== "card") return null;
  const [, cardId, type, stageId] = parts as [string, string, string, string];
  if (cardId === "" || stageId === "") return null;
  if (!(BOARD_INBOX_ITEM_TYPES as ReadonlyArray<string>).includes(type)) return null;
  return {
    cardId: cardId as BoardCardId,
    type: type as BoardInboxItemType,
    stageId: stageId as BoardStageId,
  };
}

const EMPTY_BOARD_INBOX_STATE: BoardInboxState = { snoozes: [], acknowledged: [] };

const byItemKey = (a: { readonly itemKey: string }, b: { readonly itemKey: string }) =>
  a.itemKey < b.itemKey ? -1 : a.itemKey > b.itemKey ? 1 : 0;

/** Canonical order, so the fold, the projection and the client agree byte for byte. */
export function normalizeBoardInboxState(state: BoardInboxState): BoardInboxState {
  const reviews = state.reviews ?? [];
  return {
    // Spread-then-sort: Hermes (mobile) has no `Array#toSorted`.
    snoozes: [...state.snoozes].sort(byItemKey),
    acknowledged: [...state.acknowledged].sort(byItemKey),
    ...(reviews.length === 0
      ? {}
      : { reviews: [...reviews].sort((a, b) => (a.list < b.list ? -1 : a.list > b.list ? 1 : 0)) }),
  };
}

const KEEP_STAGE = Symbol("keep");

/** One card's entries pruned: a null stage (archived, deleted) drops them all. Returns the
    same object when nothing changed. */
export function pruneBoardInboxForCard(
  state: BoardInboxState,
  cardId: BoardCardId,
  liveStage: string | null,
): BoardInboxState {
  return pruneBoardInboxState(state, (id) => (id === cardId ? liveStage : KEEP_STAGE));
}

/**
 * Drops entries whose card left its stage, was archived or is gone. A snooze survives its
 * item flickering within a stage; a stage change ends it. Returns the same object when
 * nothing changed.
 */
function pruneBoardInboxState(
  state: BoardInboxState,
  liveStageOf: (cardId: BoardCardId) => string | null | typeof KEEP_STAGE,
): BoardInboxState {
  const keep = (entry: { readonly cardId: BoardCardId; readonly stageId: string }) => {
    const stage = liveStageOf(entry.cardId);
    return stage === KEEP_STAGE || stage === entry.stageId;
  };
  if (state.snoozes.every(keep) && state.acknowledged.every(keep)) return state;
  return {
    ...state,
    snoozes: state.snoozes.filter(keep),
    acknowledged: state.acknowledged.filter(keep),
  };
}

// ── Card items ──────────────────────────────────────────────────────────────

/** Stalls the board ends by itself raise no item; these need a human. */
const HUMAN_STALLS: ReadonlySet<BoardCardStepStalledReason> = new Set([
  "gave-up",
  "no-worktree",
  "provider-not-on-worker",
  "provider-disabled-for-project",
  "worker-removed",
]);

/**
 * A card at the merge-role stage with a pull request, nothing running and auto-merge off: a
 * human merges it. Only meaningful once the card face shows no notice of its own.
 */
export function boardCardReadyForMerge(input: {
  readonly card: Pick<BoardCardShell, "hasPr" | "threadState" | "stepRunning" | "queued" | "ci">;
  readonly atMergeStage: boolean;
  readonly autoMergeArmed: boolean;
  readonly isGroup: boolean;
  /** The card's thread is still inside `BOARD_ATTENTION_SETTLE_MS`. */
  readonly settling: boolean;
}): boolean {
  const { card } = input;
  return (
    input.atMergeStage &&
    card.hasPr &&
    !input.autoMergeArmed &&
    !input.isGroup &&
    !isBoardCardWorking(card) &&
    !card.stepRunning &&
    !card.queued &&
    !isBoardCardCiActive(card) &&
    !input.settling
  );
}

/**
 * Whether a card is parked at the merge-role stage with no pull request. Uses the attention
 * settle grace, since a card is briefly PR-less while the lookup runs; no idle timestamp
 * fails open.
 */
export function boardCardNoPullRequest(input: {
  readonly atMergeStage: boolean;
  readonly hasPr: boolean;
  readonly threadIdleSince?: string | null | undefined;
  readonly now?: number | undefined;
}): boolean {
  if (!input.atMergeStage || input.hasPr) return false;
  return !boardInboxSettling(input.threadIdleSince ?? null, input.now);
}

function boardInboxSettling(idleSince: string | null, now: number | undefined): boolean {
  if (now === undefined || idleSince === null) return false;
  const idleMs = Date.parse(idleSince);
  return Number.isFinite(idleMs) && now - idleMs < BOARD_ATTENTION_SETTLE_MS;
}

/**
 * When a card's wait began: the step's park stamp while it belongs to the current stage,
 * otherwise the stage entry. The step row outlives a stage change, so a settle stamp from
 * the previous stage must not leak into a stage with no step of its own.
 */
export function boardInboxWaitingSince(
  card: Pick<BoardCardShell, "parkedAt" | "stageEnteredAt">,
): string | null {
  const parked = card.parkedAt ?? null;
  const entered = card.stageEnteredAt ?? null;
  if (parked === null) return entered;
  if (entered === null) return parked;
  return Date.parse(parked) >= Date.parse(entered) ? parked : entered;
}

// ── Stalls and focus ───────────────────────────────────────────────────────

/** A step thread's silence, as the stall rule reads it. */
export interface BoardCardStallSilence {
  /** When the step's thread last produced output; null when unknown. */
  readonly lastActivityAt: string | null;
  /** The stage's stall timeout; null or non-positive when unknown or off. */
  readonly timeoutMs: number | null;
}

/**
 * The instant (epoch millis) from which a card's stall episode needs a human, or null for never.
 * A step that is not running (stalled, waiting to retry, queued) needs one from the episode's
 * start; a running one only once its thread has been silent past the timeout, so an agent that
 * recovers after a nudge and keeps working stays in Working.
 */
export function boardCardStallNeedsHumanAt(
  card: Pick<
    BoardCardShell,
    "stallSince" | "stepRunning" | "stalled" | "stalledReason" | "stepAwaiting"
  >,
  silence: BoardCardStallSilence | null,
): number | null {
  // A usage-limit wait or a retry inside an episode is the board's own: it resumes the step
  // itself, and only a stall the retry did not fix needs a human.
  if (
    card.stalled &&
    (card.stalledReason === "usage-limit" || card.stalledReason === "waiting-retry")
  ) {
    return null;
  }
  // A human paused it: the pause is theirs to lift, not a stall to raise.
  if (card.stepAwaiting === "paused") return null;
  const sinceMs = card.stallSince == null ? Number.NaN : Date.parse(card.stallSince);
  if (!Number.isFinite(sinceMs)) return null;
  if (!card.stepRunning) return sinceMs;
  const timeoutMs = silence?.timeoutMs ?? null;
  if (timeoutMs === null || timeoutMs <= 0) return null;
  const lastMs = silence?.lastActivityAt == null ? Number.NaN : Date.parse(silence.lastActivityAt);
  return (Number.isFinite(lastMs) ? Math.max(lastMs, sinceMs) : sinceMs) + timeoutMs;
}

/**
 * Whether a card's stall needs a human now: the one rule the inbox, the card face and
 * notifications share. Reads the clock, so derivation leaves it to the clock pass.
 */
export function boardCardStallNeedsHuman(
  card: Pick<
    BoardCardShell,
    "stallSince" | "stepRunning" | "stalled" | "stalledReason" | "stepAwaiting"
  >,
  silence: BoardCardStallSilence | null,
  now: number,
): boolean {
  const at = boardCardStallNeedsHumanAt(card, silence);
  return at !== null && now >= at;
}

/**
 * Whether a card's focus is active: set, and the card carries no suspension other than
 * `eliminating` (A2), so a parked card never holds focus whatever order the cards land in.
 */
export function boardCardFocusActive(card: {
  readonly focusedAt?: string | null | undefined;
  readonly suspension?: unknown;
}): boolean {
  if (card.focusedAt == null) return false;
  // A summary carries only the kind string; a full card carries the suspension object.
  const suspension = card.suspension as string | { readonly kind?: unknown } | null | undefined;
  if (suspension == null) return true;
  return (typeof suspension === "string" ? suspension : suspension.kind) === "eliminating";
}

/** The card ids whose focus is active, for ranking and the header's chips. */
export function boardInboxFocusCardIds(
  cards: ReadonlyArray<{
    readonly cardId: BoardCardId;
    readonly archivedAt: string | null;
    readonly focusedAt?: string | null | undefined;
    readonly suspension?: unknown;
  }>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const card of cards) {
    if (card.archivedAt === null && boardCardFocusActive(card)) ids.add(card.cardId);
  }
  return ids;
}

export interface BoardCardInboxContext {
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  /** Effective auto-merge (`boardShellAutoMergeArmedByCard`). */
  readonly autoMergeArmed: boolean;
  /** A group or split parent: it raises only its own gates. */
  readonly isGroup: boolean;
  /** When the card's active thread last finished a turn; drives the settle grace. */
  readonly threadIdleSince: string | null;
  /** Only Done cards that entered Done at or after this raise Info. Null: none do. */
  readonly epoch: string | null;
  /** Acknowledged card item keys. */
  readonly acknowledged: ReadonlySet<string>;
  /** How long the card's step thread has been silent, for a running step's stall. Absent:
      a running step's stall stays hidden. */
  readonly stallSilence?: BoardCardStallSilence | null | undefined;
}

export type BoardInboxCardInput = BoardCardShell;

/**
 * The card's single inbox item, or null. Precedence lives here alone:
 * Question > Approval > Plan > Sign-off > Failed > Stalled > Info.
 */
export function boardCardInboxItem(
  card: BoardInboxCardInput,
  ctx: BoardCardInboxContext,
): BoardInboxCardItem | null {
  if (card.archivedAt !== null) return null;
  // A2: any suspension (and B's parks, which reuse it) raises nothing.
  if (card.suspension != null) return null;
  const stage = ctx.stages.find((entry) => entry.stageId === card.stage);
  const role: BoardStageRole | null = stage === undefined ? null : effectiveBoardStageRole(stage);
  const waitingSince = boardInboxWaitingSince(card);
  const idleMs = ctx.threadIdleSince === null ? Number.NaN : Date.parse(ctx.threadIdleSince);
  const graceEnd = Number.isFinite(idleMs) ? idleMs + BOARD_ATTENTION_SETTLE_MS : null;
  const make = (
    type: BoardInboxItemType,
    reason: BoardInboxCardReason,
    detail: string,
    graced: boolean,
  ): BoardInboxCardItem => ({
    kind: "card",
    key: `card:${card.cardId}:${type}:${card.stage}`,
    type,
    reason,
    cardId: card.cardId,
    cardKey: card.key,
    projectId: card.projectId,
    title: card.title,
    stageId: card.stage,
    priority: card.priority ?? "normal",
    orderKey: card.orderKey,
    threadId: card.activeThreadId,
    prNumber: card.prNumber ?? null,
    detail,
    waitingSince,
    settleUntil: graced ? graceEnd : null,
  });

  if (role === "done") {
    // One Info per finished unit: a leaf outside any group, or the group parent itself.
    if (card.parentCardId !== undefined) return null;
    if (ctx.epoch === null || waitingSince === null) return null;
    if (Date.parse(waitingSince) < Date.parse(ctx.epoch)) return null;
    const item = make("info", "done", `Done: ${card.title}`, false);
    return ctx.acknowledged.has(item.key) ? null : item;
  }

  // A parent with live children builds through them; its roll-up is their items.
  const activeChildren =
    card.planTotal !== undefined && card.planTotal > 0 && (card.planDone ?? 0) < card.planTotal;
  const working = isBoardCardWorking(card);
  const stepAwaiting = working ? null : card.stepAwaiting;

  if (!activeChildren) {
    // A thread's request is its own wait: a stage can raise several, one after another.
    const raised = card.awaitingSince ?? null;
    if (card.awaitingInput || stepAwaiting === "question") {
      const item = make(
        "question",
        "input",
        "A thread on this card is waiting on your answer",
        false,
      );
      return card.awaitingInput && raised !== null ? { ...item, waitingSince: raised } : item;
    }
    if (isBoardCardAwaitingPermission(card)) {
      const item = make(
        "approval",
        "permission",
        "A thread on this card is waiting for you to approve or deny a request",
        false,
      );
      return raised === null ? item : { ...item, waitingSince: raised };
    }
  }
  if (boardCardShellPendingSplit(card, ctx.stages) && card.splitApproved !== true) {
    return make("plan", "split", "Planning proposed a split. Review and approve it", false);
  }
  if (activeChildren) return null;
  const idle = !working && !card.stepRunning && !card.queued && !isBoardCardCiActive(card);
  if (role === "plan" && card.held && idle && card.stepAwaiting == null) {
    return make("plan", "plan", "The plan is ready for your sign-off", true);
  }

  const atMergeStage = role === "merge";
  if (atMergeStage && card.autoMergeGaveUp === true) {
    return make("sign-off", "merge-gave-up", "Auto-merge gave up. Merge it yourself", false);
  }
  if (
    boardCardReadyForMerge({
      card,
      atMergeStage,
      autoMergeArmed: ctx.autoMergeArmed,
      isGroup: ctx.isGroup,
      settling: false,
    })
  ) {
    return make("sign-off", "ready", "Ready for merge", true);
  }

  if (card.ci?.phase === "stopped") {
    return make(
      "failed",
      "ci-stopped",
      card.ci.stopReason ?? "CI stopped: retry it, send it back, or skip it",
      false,
    );
  }
  const boardStall = card.stalled && !HUMAN_STALLS.has(card.stalledReason ?? "gave-up");
  if (card.stalled && !boardStall) {
    return make("failed", "stalled", "The step stalled and recovery gave up", false);
  }
  if (atMergeStage && idle && boardCardNoPullRequest({ atMergeStage, hasPr: card.hasPr })) {
    return make("failed", "no-pr", "No pull request at the merge stage", true);
  }

  // The episode's start is the wait. A running step is hidden by the clock pass until its
  // thread has been silent past the timeout (`boardCardStallNeedsHuman`); a step the board is
  // retrying or holding on a usage limit raises nothing.
  const needsHumanAt = boardCardStallNeedsHumanAt(card, ctx.stallSilence ?? null);
  if (
    card.stallSince != null &&
    (card.stepRunning || needsHumanAt !== null) &&
    card.stepAwaiting !== "paused" &&
    !(card.blocked && card.dependencyCount > 0)
  ) {
    return {
      ...make("stalled", "stalled", "The step has stalled and isn't making progress", false),
      waitingSince: card.stallSince,
      settleUntil: card.stepRunning ? (needsHumanAt ?? Number.POSITIVE_INFINITY) : null,
    };
  }
  // A stall the board is ending by itself (a retry, a usage-limit wait) is Working's.
  if (boardStall) return null;
  const attention = boardCardAttention({ card, stages: ctx.stages });
  if (attention === null) return null;
  switch (attention.reason) {
    case "held":
    case "stopped":
      return make("stalled", attention.reason, attention.detail, true);
    case "review-held":
    case "review-stuck":
      return make("stalled", attention.reason, attention.detail, false);
    default:
      return null;
  }
}

/** Working-list membership: a queued, running or retrying step, or a dependency block. */
export function boardCardInboxWorking(card: BoardInboxCardInput): boolean {
  if (card.archivedAt !== null || card.suspension != null) return false;
  return (
    card.queued ||
    card.stepRunning ||
    isBoardCardWorking(card) ||
    (card.stalled && !HUMAN_STALLS.has(card.stalledReason ?? "gave-up")) ||
    (card.blocked && card.dependencyCount > 0)
  );
}

// ── Thread items ────────────────────────────────────────────────────────────

export type BoardInboxThreadShell = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "projectId"
  | "title"
  | "lineage"
  | "delegatedFrom"
  | "workflowRun"
  | "archivedAt"
  | "deletedAt"
  | "settledOverride"
  | "settledAt"
  | "snoozedUntil"
  | "snoozedAt"
  | "status"
  | "latestRunId"
  | "latestRunCompletedAt"
  | "pendingRuntimeRequest"
  | "latestVisibleMessage"
  | "lastVisitedAt"
  | "updatedAt"
>;

/** A plain thread whose run is still running with no new output for this long raises Stalled. */
export const BOARD_INBOX_THREAD_STALL_MS = 30 * 60_000;

export interface BoardThreadInboxContext {
  readonly environmentId: string;
  /** Threads known to belong to cards. Always excluded, even while the set is incomplete. */
  readonly cardThreadIds: ReadonlySet<string>;
  /** False until the environment names its card threads: only pending requests show then. */
  readonly cardThreadIdsComplete: boolean;
  readonly epoch: string | null;
}

const toMs = (value: DateTime.Utc | null | undefined): number | null =>
  value == null ? null : DateTime.toEpochMillis(value);
const toIso = (value: DateTime.Utc | null | undefined): string | null =>
  value == null ? null : DateTime.formatIso(value);

const PREVIEW_MAX = 160;

/** The first words of a message, on one line, for a row's second line. */
function boardInboxPreview(text: string | null | undefined): string | null {
  if (text == null) return null;
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat === "") return null;
  return flat.length > PREVIEW_MAX ? `${flat.slice(0, PREVIEW_MAX - 1)}…` : flat;
}

/** The thread's snooze, unless something newer than the snooze woke it (as the server reads it). */
function effectiveSnoozedUntil(thread: BoardInboxThreadShell): number | null {
  const until = toMs(thread.snoozedUntil);
  if (until === null) return null;
  const snoozedAt = toMs(thread.snoozedAt);
  if (snoozedAt === null) return until;
  const requestAt = toMs(thread.pendingRuntimeRequest?.createdAt);
  const completedAt = toMs(thread.latestRunCompletedAt);
  if (
    (requestAt !== null && requestAt > snoozedAt) ||
    (completedAt !== null && completedAt > snoozedAt)
  ) {
    return null;
  }
  return until;
}

/** Whether a thread is a plain thread: top level, not a card's, not delegated, live. */
function isBoardInboxPlainThread(
  thread: BoardInboxThreadShell,
  cardThreadIds: ReadonlySet<string>,
): boolean {
  if (!isListedThreadLineage(thread.lineage)) return false;
  if (thread.delegatedFrom != null || thread.workflowRun != null) return false;
  if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
  if (thread.settledOverride === "settled") return false;
  return !cardThreadIds.has(thread.id);
}

/** A plain thread's inbox item, or null. */
export function boardThreadInboxItem(
  thread: BoardInboxThreadShell,
  ctx: BoardThreadInboxContext,
): BoardInboxThreadItem | null {
  if (!isBoardInboxPlainThread(thread, ctx.cardThreadIds)) return null;
  const base = {
    kind: "thread" as const,
    environmentId: ctx.environmentId,
    threadId: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    preview: boardInboxPreview(thread.latestVisibleMessage?.text),
    snoozedUntil: effectiveSnoozedUntil(thread),
  };
  const request = thread.pendingRuntimeRequest;
  if (request !== null) {
    const question = request.kind === "user_input" || request.kind === "mcp-elicitation";
    return {
      ...base,
      key: `thread:${ctx.environmentId}:${thread.id}:${request.id}`,
      type: question ? "question" : "approval",
      reason: "request",
      requestId: request.id,
      waitingSince: toIso(request.createdAt),
    };
  }
  // Not yet known which threads are cards': a card's thread must never flash in as Info.
  if (!ctx.cardThreadIdsComplete) return null;
  const runKey = `thread:${ctx.environmentId}:${thread.id}:${thread.latestRunId ?? "none"}`;
  if (thread.status === "running") {
    // Silent past the stall time: the clock pass holds it back until then.
    const lastMs = toMs(thread.updatedAt);
    if (lastMs === null) return null;
    const stalledAt = lastMs + BOARD_INBOX_THREAD_STALL_MS;
    return {
      ...base,
      key: `${runKey}:stalled`,
      type: "stalled",
      reason: "stalled",
      requestId: null,
      waitingSince: toIso(thread.updatedAt),
      settleUntil: stalledAt,
    };
  }
  const completedAt = toIso(thread.latestRunCompletedAt);
  if (thread.status === "failed") {
    return {
      ...base,
      key: runKey,
      type: "failed",
      reason: "failed",
      requestId: null,
      waitingSince: completedAt,
    };
  }
  if (thread.status !== "completed" || completedAt === null) return null;
  if (ctx.epoch === null || Date.parse(completedAt) < Date.parse(ctx.epoch)) return null;
  const text = thread.latestVisibleMessage?.text ?? "";
  if (thread.latestVisibleMessage?.role === "assistant" && boardTextEndsWithQuestion(text)) {
    return {
      ...base,
      key: runKey,
      type: "question",
      reason: "question",
      requestId: null,
      waitingSince: completedAt,
    };
  }
  // Absent visit or completion means unknown, which raises nothing.
  const visited = toMs(thread.lastVisitedAt);
  const completedMs = Date.parse(completedAt);
  if (visited === null || visited >= completedMs) return null;
  return {
    ...base,
    key: runKey,
    type: "info",
    reason: "completed",
    requestId: null,
    waitingSince: completedAt,
  };
}

/** How many completed runs the epoch hides: the header's one-time note. */
export function boardInboxOlderThreadCount(
  threads: ReadonlyArray<BoardInboxThreadShell>,
  ctx: BoardThreadInboxContext,
): number {
  if (ctx.epoch === null || !ctx.cardThreadIdsComplete) return 0;
  const epochMs = Date.parse(ctx.epoch);
  let count = 0;
  for (const thread of threads) {
    if (thread.pendingRuntimeRequest !== null || thread.status !== "completed") continue;
    const completed = toMs(thread.latestRunCompletedAt);
    if (completed === null || completed >= epochMs) continue;
    if (isBoardInboxPlainThread(thread, ctx.cardThreadIds)) count += 1;
  }
  return count;
}

// ── Recommendation ─────────────────────────────────────────────────────────

const RECOMMENDED_SUFFIX = /\s*\(recommended\)\s*$/i;

/**
 * The option an agent recommends: the first whose label ends in `(recommended)`,
 * case-insensitive, with the suffix stripped for display.
 */
export function boardInboxRecommendedOption(
  labels: ReadonlyArray<string>,
): { readonly index: number; readonly label: string } | null {
  const index = labels.findIndex((label) => RECOMMENDED_SUFFIX.test(label));
  if (index < 0) return null;
  return { index, label: (labels[index] as string).replace(RECOMMENDED_SUFFIX, "") };
}

// ── Ranking ────────────────────────────────────────────────────────────────

const BOARD_INBOX_TIERS = ["urgent", "focus", "blocked", "info", "review"] as const;
export type BoardInboxTier = (typeof BOARD_INBOX_TIERS)[number];

export interface BoardInboxRankContext {
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  /** C fills this: card ids the operator focuses. Empty until then. */
  readonly focusCardIds?: ReadonlySet<string> | undefined;
}

function boardInboxItemTier(
  item: BoardInboxItem,
  ctx: Pick<BoardInboxRankContext, "focusCardIds">,
): BoardInboxTier {
  // An item that blocks no work never interrupts, whatever its card's rank.
  if (!BOARD_INBOX_BLOCKING_TYPES.has(item.type)) return "info";
  if (item.kind === "card" && item.priority === "urgent") return "urgent";
  if (item.kind === "card" && ctx.focusCardIds?.has(item.cardId) === true) return "focus";
  // B's review reminders are their own items, listed after every ranked one (tier 5).
  return "blocked";
}

const PRIORITY_RANK: Record<BoardCardPriority, number> = { urgent: 0, high: 1, normal: 2, low: 4 };
/** Plain threads sort after normal-priority cards and before low ones. */
const THREAD_RANK = 3;

/**
 * The items in inbox order: tier, then card priority, then board position (later stage
 * first, then the card's drag order), then longest wait. The first item is Next.
 */
export function rankBoardInboxItems<T extends BoardInboxItem>(
  items: ReadonlyArray<T>,
  ctx: BoardInboxRankContext,
): ReadonlyArray<T> {
  const stageIndex = new Map(
    [...ctx.stages]
      .sort((a, b) => (a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0))
      .map((stage, index) => [stage.stageId as string, index] as const),
  );
  const keyed = items.map((item) => ({
    item,
    tier: BOARD_INBOX_TIERS.indexOf(boardInboxItemTier(item, ctx)),
    priority: item.kind === "card" ? PRIORITY_RANK[item.priority] : THREAD_RANK,
    stage: item.kind === "card" ? (stageIndex.get(item.stageId) ?? -1) : -1,
    order: item.kind === "card" ? item.orderKey : "",
    since: item.waitingSince === null ? Number.POSITIVE_INFINITY : Date.parse(item.waitingSince),
  }));
  keyed.sort(
    (a, b) =>
      a.tier - b.tier ||
      a.priority - b.priority ||
      b.stage - a.stage ||
      (a.order < b.order ? -1 : a.order > b.order ? 1 : 0) ||
      a.since - b.since ||
      (a.item.key < b.item.key ? -1 : a.item.key > b.item.key ? 1 : 0),
  );
  return keyed.map((entry) => entry.item);
}

// ── Clock pass ─────────────────────────────────────────────────────────────

export interface BoardInboxSnoozedEntry<T extends BoardInboxItem> {
  readonly item: T;
  readonly until: number;
  /** Card snoozes count returns; threads have none. */
  readonly count: number | null;
}

export interface BoardInboxClockResult<T extends BoardInboxItem> {
  readonly needsYou: ReadonlyArray<T>;
  readonly snoozed: ReadonlyArray<BoardInboxSnoozedEntry<T>>;
  /** Card snooze counts for items back from a snooze, keyed by item key. */
  readonly returnCounts: ReadonlyMap<string, number>;
  /** The next instant the pass's answer changes; re-run it then. Null: never. */
  readonly nextBoundary: number | null;
}

/**
 * Applies the clock to ranked items: hides those still settling and those snoozed. Cheap
 * and order-preserving, so one timer set to `nextBoundary` re-runs only this.
 */
export function boardInboxClockPass<T extends BoardInboxItem>(
  ranked: ReadonlyArray<T>,
  input: {
    readonly now: number;
    readonly cardSnoozes: ReadonlyArray<BoardInboxCardSnooze>;
  },
): BoardInboxClockResult<T> {
  const { now } = input;
  const snoozeByKey = new Map(input.cardSnoozes.map((snooze) => [snooze.itemKey, snooze]));
  const needsYou: Array<T> = [];
  const snoozed: Array<BoardInboxSnoozedEntry<T>> = [];
  const returnCounts = new Map<string, number>();
  let nextBoundary: number | null = null;
  const boundary = (at: number) => {
    // An infinite hold (a running stall with no known timeout) never needs a timer.
    if (!Number.isFinite(at)) return;
    if (at > now && (nextBoundary === null || at < nextBoundary)) nextBoundary = at;
  };
  for (const item of ranked) {
    if (item.kind === "card") {
      if (item.settleUntil !== null && now < item.settleUntil) {
        boundary(item.settleUntil);
        continue;
      }
      const keyed = snoozeByKey.get(item.key);
      // A snooze holds the wait it was set on; a new request on the card shows.
      const snooze =
        keyed?.waitingSince === undefined || keyed.waitingSince === item.waitingSince
          ? keyed
          : undefined;
      const until = snooze === undefined ? Number.NaN : Date.parse(snooze.until);
      if (snooze !== undefined && Number.isFinite(until)) {
        if (now < until) {
          boundary(until);
          snoozed.push({ item, until, count: snooze.count });
          continue;
        }
        returnCounts.set(item.key, snooze.count);
      }
    } else {
      const settleUntil = item.settleUntil ?? null;
      if (settleUntil !== null && now < settleUntil) {
        boundary(settleUntil);
        continue;
      }
      if (item.snoozedUntil !== null && now < item.snoozedUntil) {
        boundary(item.snoozedUntil);
        snoozed.push({ item, until: item.snoozedUntil, count: null });
        continue;
      }
    }
    needsYou.push(item);
  }
  return { needsYou, snoozed, returnCounts, nextBoundary };
}

// ── Parked lists and their reviews (T3O-160) ──────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000;

/** How often each parked list is reviewed; a reminder is overdue at twice this. */
export const BOARD_INBOX_REVIEW_INTERVAL_MS: Readonly<Record<BoardParkList, number>> = {
  later: 7 * DAY_MS,
  someday: 30 * DAY_MS,
};

const BOARD_PARK_LISTS: ReadonlyArray<BoardParkList> = ["later", "someday"];

/** A parked card as the lists read it: its shell, which carries the park pair. */
export type BoardParkedCardInput = Pick<
  BoardCardShell,
  "cardId" | "archivedAt" | "suspension" | "park"
>;

/** A list's parked cards, oldest park first. Dated ones (`until` set) are kept apart: they skip
    reviews until the tick returns them to Later. */
export function boardParkedCards<T extends BoardParkedCardInput>(
  cards: ReadonlyArray<T>,
  list: BoardParkList,
): { readonly undated: ReadonlyArray<T>; readonly dated: ReadonlyArray<T> } {
  const parked = cards
    .filter((card) => card.archivedAt === null && card.suspension === list && card.park != null)
    .sort((a, b) => Date.parse(a.park![0]) - Date.parse(b.park![0]));
  return {
    undated: parked.filter((card) => card.park![1] === null),
    dated: parked.filter((card) => card.park![1] !== null),
  };
}

/** One list's review reminder, before the clock: when it falls due and how big the list is. */
export interface BoardInboxReviewState {
  readonly list: BoardParkList;
  /** Reviewable cards: parked in this list with no return date. */
  readonly count: number;
  /** When the oldest reviewable card was parked. */
  readonly oldestAt: string | null;
  readonly dueAt: number;
  readonly overdueAt: number;
  readonly snoozedUntil: number | null;
}

/** Each list's reminder state. Clock-free: `boardInboxReviewClock` applies the boundaries. A list
    with nothing reviewable has no reminder. */
export function boardInboxReviewStates(input: {
  readonly cards: ReadonlyArray<BoardParkedCardInput>;
  readonly reviews: ReadonlyArray<BoardInboxReview> | undefined;
  readonly epoch: string | null;
}): ReadonlyArray<BoardInboxReviewState> {
  return BOARD_PARK_LISTS.flatMap((list) => {
    const { undated } = boardParkedCards(input.cards, list);
    const first = undated[0];
    if (first === undefined) return [];
    const review = input.reviews?.find((entry) => entry.list === list);
    // Measured from the later of the last review and the oldest reviewable park, so parking a
    // card never raises a reminder (or the overdue chip) at once.
    const parkedAt = Date.parse(first.park![0]);
    const reviewedAt = Date.parse(review?.doneAt ?? input.epoch ?? first.park![0]);
    const doneAt = Number.isFinite(reviewedAt) ? Math.max(reviewedAt, parkedAt) : parkedAt;
    if (!Number.isFinite(doneAt)) return [];
    const interval = BOARD_INBOX_REVIEW_INTERVAL_MS[list];
    const snoozed = review?.snoozedUntil == null ? Number.NaN : Date.parse(review.snoozedUntil);
    return [
      {
        list,
        count: undated.length,
        oldestAt: first.park![0],
        dueAt: doneAt + interval,
        overdueAt: doneAt + 2 * interval,
        snoozedUntil: Number.isFinite(snoozed) ? snoozed : null,
      },
    ];
  });
}

/** A due review: a tier-5 item whose primary action opens the review view. */
export interface BoardInboxReviewItem {
  readonly kind: "review";
  readonly key: `review:${BoardParkList}`;
  readonly list: BoardParkList;
  readonly count: number;
  readonly oldestAt: string | null;
  /** When it fell due, ISO. */
  readonly waitingSince: string;
  readonly overdue: boolean;
}

/** The reminders the clock says are due (a snooze hides one; overdue shows regardless of it, as
    the header chip), and the next instant the answer changes. */
export function boardInboxReviewClock(
  states: ReadonlyArray<BoardInboxReviewState>,
  now: number,
): {
  readonly items: ReadonlyArray<BoardInboxReviewItem>;
  readonly overdue: ReadonlyArray<BoardInboxReviewItem>;
  readonly nextBoundary: number | null;
} {
  const items: Array<BoardInboxReviewItem> = [];
  const overdue: Array<BoardInboxReviewItem> = [];
  let nextBoundary: number | null = null;
  const boundary = (at: number) => {
    if (at > now && (nextBoundary === null || at < nextBoundary)) nextBoundary = at;
  };
  for (const state of states) {
    boundary(state.dueAt);
    boundary(state.overdueAt);
    if (now < state.dueAt) continue;
    const item: BoardInboxReviewItem = {
      kind: "review",
      key: `review:${state.list}`,
      list: state.list,
      count: state.count,
      oldestAt: state.oldestAt,
      waitingSince: DateTime.formatIso(DateTime.makeUnsafe(state.dueAt)),
      overdue: now >= state.overdueAt,
    };
    if (item.overdue) overdue.push(item);
    if (state.snoozedUntil !== null && now < state.snoozedUntil) {
      boundary(state.snoozedUntil);
      continue;
    }
    items.push(item);
  }
  return { items, overdue, nextBoundary };
}

// ── Commands ───────────────────────────────────────────────────────────────

export type BoardInboxCommand =
  | BoardInboxSnoozeCommand
  | BoardInboxUnsnoozeCommand
  | BoardInboxAcknowledgeCommand
  | BoardInboxUnacknowledgeCommand
  | BoardInboxReviewDoneCommand
  | BoardInboxSnoozeReviewCommand;

/** The aggregate review commands record against: they name a list, not a card. */
const BOARD_INBOX_REVIEW_AGGREGATE = "inbox" as BoardCardId;

/** A review snooze puts the reminder off by at most this. */
export const BOARD_INBOX_REVIEW_SNOOZE_MAX_MS = 24 * 60 * 60 * 1000;

function withReview(
  inbox: BoardInboxState,
  list: BoardParkList,
  change: (previous: BoardInboxReview) => BoardInboxReview,
): BoardInboxState {
  const reviews = inbox.reviews ?? [];
  const previous = reviews.find((entry) => entry.list === list) ?? {
    list,
    doneAt: null,
    snoozedUntil: null,
  };
  return normalizeBoardInboxState({
    ...inbox,
    reviews: [...reviews.filter((entry) => entry.list !== list), change(previous)],
  });
}

/**
 * The inbox state a snooze or acknowledgement leaves, and the card it is recorded against,
 * or why it is refused. Pure, so the decider stays a thin wrapper. A snooze counts how many
 * times its item has been snoozed; acknowledging skips keys whose card moved on, so
 * Acknowledge all survives a race with one card.
 */
export function decideBoardInboxCommand(
  board: Pick<BoardState, "cards" | "inbox" | "stepStates">,
  command: BoardInboxCommand,
): { readonly state: BoardInboxState; readonly cardId: BoardCardId } | { readonly error: string } {
  const inbox = board.inbox ?? EMPTY_BOARD_INBOX_STATE;
  const liveCardAt = (key: string) => {
    const parsed = parseBoardInboxCardItemKey(key);
    if (parsed === null) return null;
    const card = board.cards.find((entry) => entry.id === parsed.cardId);
    if (card === undefined || card.archivedAt !== null || card.stage !== parsed.stageId) {
      return null;
    }
    return parsed;
  };
  switch (command.type) {
    case "board.inbox.snooze": {
      const parsed = liveCardAt(command.itemKey);
      if (parsed === null) {
        return { error: `'${command.itemKey}' is not a live card item; nothing to snooze.` };
      }
      if (Date.parse(command.until) <= Date.parse(command.createdAt)) {
        return { error: "A snooze must end in the future." };
      }
      // The wait the item showed. Without one, read it from the board as the card shell
      // does (`boardStepShellFields`): a stall's episode start, else the park or stage entry.
      const card = board.cards.find((entry) => entry.id === parsed.cardId);
      const step = (board.stepStates ?? []).find((entry) => entry.cardId === parsed.cardId);
      const waitingSince =
        command.waitingSince ??
        (parsed.type === "stalled" ? step?.stallSince : undefined) ??
        boardInboxWaitingSince({
          ...(step?.parkedAt === undefined ? {} : { parkedAt: step.parkedAt }),
          ...(card?.stageEnteredAt === undefined ? {} : { stageEnteredAt: card.stageEnteredAt }),
        });
      const previous = inbox.snoozes.find((entry) => entry.itemKey === command.itemKey);
      const sameWait =
        previous !== undefined && previous.waitingSince === (waitingSince ?? undefined);
      const snooze: BoardInboxSnooze = {
        itemKey: command.itemKey,
        cardId: parsed.cardId,
        stageId: parsed.stageId,
        until: command.until,
        count: (sameWait ? previous.count : 0) + 1,
        ...(waitingSince === null ? {} : { waitingSince }),
      };
      return {
        cardId: parsed.cardId,
        state: normalizeBoardInboxState({
          ...inbox,
          snoozes: [...inbox.snoozes.filter((entry) => entry.itemKey !== snooze.itemKey), snooze],
        }),
      };
    }
    case "board.inbox.unsnooze": {
      const previous = inbox.snoozes.find((entry) => entry.itemKey === command.itemKey);
      if (previous === undefined) {
        return { error: `'${command.itemKey}' is not snoozed.` };
      }
      return {
        cardId: previous.cardId,
        state: { ...inbox, snoozes: inbox.snoozes.filter((entry) => entry !== previous) },
      };
    }
    case "board.inbox.acknowledge": {
      const known = new Set(inbox.acknowledged.map((entry) => entry.itemKey));
      const added: Array<BoardInboxAcknowledgement> = [];
      for (const itemKey of new Set(command.itemKeys)) {
        const parsed = liveCardAt(itemKey);
        if (parsed === null || parsed.type !== "info" || known.has(itemKey)) continue;
        added.push({ itemKey, cardId: parsed.cardId, stageId: parsed.stageId });
      }
      const first = added[0];
      if (first === undefined) {
        return { error: "None of these items is a live card Info item to acknowledge." };
      }
      return {
        cardId: first.cardId,
        state: normalizeBoardInboxState({
          ...inbox,
          acknowledged: [...inbox.acknowledged, ...added],
        }),
      };
    }
    case "board.inbox.unacknowledge": {
      const keys = new Set(command.itemKeys);
      const removed = inbox.acknowledged.filter((entry) => keys.has(entry.itemKey));
      const first = removed[0];
      if (first === undefined) {
        return { error: "None of these items is acknowledged." };
      }
      return {
        cardId: first.cardId,
        state: {
          ...inbox,
          acknowledged: inbox.acknowledged.filter((entry) => !keys.has(entry.itemKey)),
        },
      };
    }
    case "board.inbox.review-done":
      return {
        cardId: BOARD_INBOX_REVIEW_AGGREGATE,
        state: withReview(inbox, command.list, (previous) => ({
          ...previous,
          doneAt: command.createdAt,
          snoozedUntil: null,
        })),
      };
    case "board.inbox.snooze-review": {
      const now = Date.parse(command.createdAt);
      const until = Date.parse(command.until);
      if (until <= now) return { error: "A snooze must end in the future." };
      const capped = Math.min(until, now + BOARD_INBOX_REVIEW_SNOOZE_MAX_MS);
      return {
        cardId: BOARD_INBOX_REVIEW_AGGREGATE,
        state: withReview(inbox, command.list, (previous) => ({
          ...previous,
          snoozedUntil:
            capped === until ? command.until : DateTime.formatIso(DateTime.makeUnsafe(capped)),
        })),
      };
    }
  }
}
