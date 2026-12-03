/**
 * The card modal's Summary pane: a derived recap of how the work
 * went — verdict, review, build, PR — from `board.subscribeCard` plus the
 * stage list. Not an LLM write-up, not a second Review pane.
 */
import {
  BOARD_SEED_STAGE_IDS,
  DEFAULT_BOARD_REVIEW_ROUNDS,
  boardCardDisplayPullRequest,
  boardReviewHeldLabel,
  boardStageById,
  boardStageIndex,
  boardStageWithRole,
  decodeBoardBuildSummaryPayloadOption,
  effectiveBoardStageRole,
  type BoardBuildSummaryPayload,
  type BoardCard,
  type BoardCardDetail,
  type BoardCardPullRequestState,
  type BoardStageDefinition,
  type BoardStageId,
  type BoardState,
  type BoardStepCompletion,
} from "@t3tools/contracts";

import * as Option from "effect/Option";

import {
  deriveBoardReviewLoop,
  hasBoardReviewSteps,
  type BoardReviewLoopStatus,
} from "./boardReviewLoop";
import type { BoardPlanRows } from "./boardPlanRows";

export type BoardCardWorkSummaryTone = "success" | "info" | "attention" | "warning" | "muted";

export interface BoardCardWorkSummaryVerdict {
  readonly label: string;
  readonly tone: BoardCardWorkSummaryTone;
}

export interface BoardCardWorkSummaryOutstandingFinding {
  readonly id: string;
  readonly title: string;
}

export interface BoardCardWorkSummaryReview {
  readonly empty: boolean;
  readonly currentRound: number;
  readonly maxRounds: number;
  readonly counts: {
    readonly raised: number;
    readonly fixed: number;
    readonly rejected: number;
    readonly open: number;
    readonly disputed: number;
    readonly escalated: number;
  };
  readonly outstanding: ReadonlyArray<BoardCardWorkSummaryOutstandingFinding>;
  /** The loop's chip ({@link reviewLoopChip}); can exist before any completion. */
  readonly loop: BoardCardWorkSummaryVerdict | null;
}

export interface BoardCardWorkSummaryChild {
  readonly cardId: string | null;
  readonly key: string;
  readonly stageLabel: string;
  readonly done: boolean;
}

export interface BoardCardWorkSummaryBuild {
  readonly empty: boolean;
  /** The build completion's plain summary: the lead's fallback when the
      payload is absent or unreadable (legacy cards, failed builds). */
  readonly summary: string | null;
  /** The structured payload, checks sorted with `fail` first. */
  readonly structured: BoardBuildSummaryPayload | null;
  /** Bullets across every area, and how many areas hold them. */
  readonly changeCount: number;
  readonly areaCount: number;
  readonly children: {
    readonly done: number;
    readonly total: number;
    readonly rows: ReadonlyArray<BoardCardWorkSummaryChild>;
  } | null;
}

export interface BoardCardWorkSummaryPullRequest {
  readonly empty: boolean;
  readonly number: number | null;
  readonly title: string | null;
  readonly url: string | null;
  readonly headBranch: string | null;
  readonly baseRef: string | null;
  readonly state: BoardCardPullRequestState | null;
}

export interface BoardCardWorkSummary {
  readonly verdict: BoardCardWorkSummaryVerdict;
  readonly review: BoardCardWorkSummaryReview;
  readonly build: BoardCardWorkSummaryBuild;
  readonly pullRequest: BoardCardWorkSummaryPullRequest;
}

const TONE_RANK: Record<BoardCardWorkSummaryTone, number> = {
  warning: 4,
  attention: 3,
  info: 2,
  success: 1,
  muted: 0,
};

const EMPTY_REVIEW: BoardCardWorkSummaryReview = {
  empty: true,
  currentRound: 0,
  maxRounds: DEFAULT_BOARD_REVIEW_ROUNDS,
  counts: { raised: 0, fixed: 0, rejected: 0, open: 0, disputed: 0, escalated: 0 },
  outstanding: [],
  loop: null,
};

function stageStateOf(stages: ReadonlyArray<BoardStageDefinition>): BoardState {
  return { cards: [], stages, nextCardNumberByProject: {} };
}

function stageRoleOf(
  stages: ReadonlyArray<BoardStageDefinition>,
  stage: BoardStageId,
): ReturnType<typeof effectiveBoardStageRole> {
  const def = boardStageById(stageStateOf(stages), stage);
  return def === null ? null : effectiveBoardStageRole(def);
}

/** Whether the Summary pill exists: review/merge/done, or a keep-alive
    review ledger / linked pull request after the card was dragged back. */
export function boardCardHasSummaryPane(input: {
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  readonly stage: BoardStageId;
  readonly stepCompletions: ReadonlyArray<BoardStepCompletion>;
  readonly card: Pick<BoardCard, "pullRequest" | "pullRequestHistory">;
  /** How many planning decisions the card has logged. */
  readonly decisionCount?: number;
}): boolean {
  const role = stageRoleOf(input.stages, input.stage);
  if (role === "review" || role === "merge" || role === "done") return true;
  // The decision log opens the pane from the stage after planning onward.
  if ((input.decisionCount ?? 0) > 0 && isPastPlanning(input.stages, input.stage)) return true;
  if (hasBoardReviewSteps(input.stepCompletions)) return true;
  return boardCardDisplayPullRequest(input.card) !== null;
}

/** The card is in a stage after the plan-role stage (Ready onward). */
export function isPastPlanning(
  stages: ReadonlyArray<BoardStageDefinition>,
  stage: BoardStageId,
): boolean {
  const state: BoardState = { cards: [], stages, nextCardNumberByProject: {} };
  const plan = boardStageWithRole(state, "plan");
  if (plan === null) return false;
  const planIndex = boardStageIndex(state, plan.stageId);
  return planIndex >= 0 && boardStageIndex(state, stage) > planIndex;
}

function pickVerdict(
  candidates: ReadonlyArray<BoardCardWorkSummaryVerdict>,
): BoardCardWorkSummaryVerdict {
  let winner: BoardCardWorkSummaryVerdict = { label: "In progress", tone: "muted" };
  let rank = -1;
  for (const candidate of candidates) {
    const next = TONE_RANK[candidate.tone];
    // Equal-rank success keeps the later candidate so Merged and Done replace
    // Review settled. Equal-rank warning keeps the earlier one so Blocked,
    // Merge held, and No pull request are not replaced by a later loop chip.
    if (next > rank || (next === rank && candidate.tone === "success")) {
      winner = candidate;
      rank = next;
    }
  }
  return winner;
}

/**
 * The review loop's chip: one source for the verdict chip, the Review tile and
 * the review row, so they cannot disagree. Null when the loop says nothing.
 */
export function reviewLoopChip(input: {
  readonly role: ReturnType<typeof effectiveBoardStageRole>;
  readonly loopStatus: BoardReviewLoopStatus | null;
  readonly reviewLive: boolean;
  readonly reviewStalled: boolean;
}): BoardCardWorkSummaryVerdict | null {
  // At Done the loop is history: a held loop is not something to act on, so it
  // must not paint a landed card amber (docs/t3o/status-colours.md).
  if (input.role === "done") return null;
  switch (input.loopStatus) {
    case "stuck":
      // Violet, and only in Code review: the one way out of that stage is a
      // human's call.
      return input.role === "review"
        ? { label: boardReviewHeldLabel("stuck"), tone: "attention" }
        : null;
    case "advanced":
      // A human advanced past a stuck round: neither a pass nor a call.
      return { label: "Review advanced", tone: "muted" };
    case "stopped":
      // "Advance after this round" moved the card on; still in review means the move was held.
      return input.role === "review"
        ? { label: boardReviewHeldLabel("stopped"), tone: "warning" }
        : { label: "Review advanced", tone: "muted" };
    case "unreadable":
    case "round-cap":
      return { label: boardReviewHeldLabel(input.loopStatus), tone: "warning" };
    case "running":
      if (input.role !== "review") return { label: "Review paused", tone: "muted" };
      // Same order as the Review pane's statusPill: a stalled step is amber
      // stopped, not violet waiting — nothing will run it until someone acts.
      if (input.reviewStalled) return { label: "Review stopped", tone: "warning" };
      if (input.reviewLive) return { label: "Review running", tone: "info" };
      return { label: "Waiting to run", tone: "attention" };
    case "converged":
      return { label: "Review settled", tone: "success" };
    default:
      return null;
  }
}

function deriveVerdict(input: {
  readonly role: ReturnType<typeof effectiveBoardStageRole>;
  readonly blocked: boolean;
  readonly mergeHeld: boolean;
  readonly loop: BoardCardWorkSummaryVerdict | null;
  readonly prState: BoardCardPullRequestState | null;
  readonly prMissingAtMerge: boolean;
}): BoardCardWorkSummaryVerdict {
  const candidates: BoardCardWorkSummaryVerdict[] = [];
  if (input.blocked) candidates.push({ label: "Blocked", tone: "warning" });
  if (input.mergeHeld) candidates.push({ label: "Merge held", tone: "warning" });
  if (input.prMissingAtMerge) candidates.push({ label: "No pull request", tone: "warning" });
  if (input.loop !== null) candidates.push(input.loop);

  if (input.prState === "merged") {
    candidates.push({ label: "Merged", tone: "success" });
  } else if (input.role === "done") {
    candidates.push({ label: "Done", tone: "success" });
  } else if (input.role === "merge" && input.prState === "closed") {
    candidates.push({ label: "Pull request closed", tone: "warning" });
  } else if (input.role === "merge" && input.prState === "open") {
    candidates.push({ label: "Ready for merge", tone: "attention" });
  }

  return pickVerdict(candidates);
}

function deriveReview(
  completions: ReadonlyArray<BoardStepCompletion>,
  maxRounds: number,
  stopAfterRound: number | null,
  runThroughRound: number | null,
  carry: Parameters<typeof deriveBoardReviewLoop>[4],
): {
  readonly recap: BoardCardWorkSummaryReview;
  readonly status: BoardReviewLoopStatus | null;
} {
  if (!hasBoardReviewSteps(completions)) {
    return { recap: EMPTY_REVIEW, status: null };
  }
  const loop = deriveBoardReviewLoop(
    completions,
    maxRounds,
    stopAfterRound,
    runThroughRound,
    carry,
  );
  const current =
    loop.rounds.find((round) => round.round === loop.currentRound) ?? loop.rounds.at(-1) ?? null;
  // The walk points currentRound at the next review as soon as that phase is
  // due, before any payload exists. Outstanding titles then have to come from
  // the last round that actually raised findings, or the list goes empty while
  // the previous round's open and disputed items are still in the totals.
  const outstandingSource =
    current !== null && current.findings.length > 0
      ? current
      : (loop.rounds.findLast((round) => round.findings.length > 0) ?? current);
  const outstanding =
    outstandingSource === null
      ? []
      : outstandingSource.findings
          .filter(
            (entry) =>
              entry.resolution === "open" ||
              entry.resolution === "disputed" ||
              entry.resolution === "escalated",
          )
          .map((entry) => ({ id: entry.finding.id, title: entry.finding.title }));
  return {
    status: loop.status,
    recap: {
      empty: false,
      currentRound: loop.currentRound,
      maxRounds: loop.maxRounds,
      counts: loop.totals,
      outstanding,
      loop: null,
    },
  };
}

function buildCompletionOf(
  stages: ReadonlyArray<BoardStageDefinition>,
  completions: ReadonlyArray<BoardStepCompletion>,
): BoardStepCompletion | null {
  const buildId =
    boardStageWithRole(stageStateOf(stages), "build")?.stageId ?? BOARD_SEED_STAGE_IDS.building;
  return completions.find((completion) => completion.stepId === String(buildId)) ?? null;
}

/** Only a succeeded build owes the payload; a failed or blocked one renders its
    plain summary. A real failure leads the Checks tiles (stable otherwise). */
function structuredBuildOf(
  completion: BoardStepCompletion | null,
): BoardBuildSummaryPayload | null {
  if (completion === null || completion.outcome !== "succeeded") return null;
  const decoded = decodeBoardBuildSummaryPayloadOption(completion.payload);
  if (Option.isNone(decoded)) return null;
  const payload = decoded.value;
  return {
    ...payload,
    checks: [
      ...payload.checks.filter((check) => check.status === "fail"),
      ...payload.checks.filter((check) => check.status !== "fail"),
    ],
  };
}

function deriveBuild(input: {
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  readonly completions: ReadonlyArray<BoardStepCompletion>;
  readonly planRows: BoardPlanRows | null;
}): BoardCardWorkSummaryBuild {
  const completion = buildCompletionOf(input.stages, input.completions);
  const summary = completion?.summary ?? null;
  const structured = structuredBuildOf(completion);
  const areas = structured?.areas.filter((area) => area.items.length > 0) ?? [];
  const children =
    input.planRows === null
      ? null
      : {
          done: input.planRows.liveDone,
          total: input.planRows.liveTotal,
          rows: input.planRows.rows.flatMap((row) =>
            row.state === "live" && row.key !== null
              ? [
                  {
                    cardId: row.live?.cardId ?? null,
                    key: row.key,
                    stageLabel: row.stageLabel ?? "Unknown",
                    done: row.done,
                  },
                ]
              : [],
          ),
        };
  const empty = summary === null && (children === null || children.total === 0);
  return {
    empty,
    summary,
    structured,
    changeCount: areas.reduce((total, area) => total + area.items.length, 0),
    areaCount: areas.length,
    children,
  };
}

function derivePullRequest(
  card: Pick<BoardCard, "pullRequest" | "pullRequestHistory">,
): BoardCardWorkSummaryPullRequest {
  const pr = boardCardDisplayPullRequest(card);
  if (pr === null) {
    return {
      empty: true,
      number: null,
      title: null,
      url: null,
      headBranch: null,
      baseRef: null,
      state: null,
    };
  }
  return {
    empty: false,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    headBranch: pr.headBranch,
    baseRef: pr.baseRef,
    state: pr.state,
  };
}

export function deriveBoardCardWorkSummary(input: {
  readonly detail: BoardCardDetail;
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  readonly planRows?: BoardPlanRows | null;
  readonly maxRounds?: number;
  /** The Review pane's live-thread signal: blue only while that thread works. */
  readonly reviewLive?: boolean;
  /** The Review pane's stalled-step signal: amber when the owed phase is stopped. */
  readonly reviewStalled?: boolean;
}): BoardCardWorkSummary {
  const { card } = input.detail;
  const role = stageRoleOf(input.stages, card.stage);
  const maxRounds = input.maxRounds ?? DEFAULT_BOARD_REVIEW_ROUNDS;
  const { recap, status: recordedStatus } = deriveReview(
    input.detail.stepCompletions,
    maxRounds,
    card.reviewOverrides?.stopAfterRound ?? null,
    card.reviewOverrides?.runThroughRound ?? null,
    {
      carriedFindings: card.reviewOverrides?.carriedFindings ?? {},
      stuckWaivedThrough: card.reviewOverrides?.stuckWaivedThrough ?? null,
      roundModes: card.reviewOverrides?.roundModes ?? {},
    },
  );
  // The Review pane's walk treats an empty ledger as round 1 running. Summary
  // only does that ON the review role — feeding it off-stage would label a
  // Building card that merely has a PR "Review paused". Recap stays empty
  // until a completion exists.
  const loopStatus = role === "review" && recordedStatus === null ? "running" : recordedStatus;
  const pullRequest = derivePullRequest(card);
  const build = deriveBuild({
    stages: input.stages,
    completions: input.detail.stepCompletions,
    planRows: input.planRows ?? null,
  });
  // Verdict reads the CURRENT round's pull request. Identity still uses the
  // display helper so a retired round stays reachable after leaving Done.
  const currentPr = card.pullRequest;
  const loop = reviewLoopChip({
    role,
    loopStatus,
    reviewLive: input.reviewLive === true,
    reviewStalled: input.reviewStalled === true,
  });
  const review: BoardCardWorkSummaryReview = { ...recap, loop };
  const verdict = deriveVerdict({
    role,
    blocked: card.blocked,
    mergeHeld: card.autoMergeHold !== null,
    loop,
    prState: currentPr?.state ?? null,
    prMissingAtMerge: role === "merge" && currentPr === null,
  });
  return { verdict, review, build, pullRequest };
}
