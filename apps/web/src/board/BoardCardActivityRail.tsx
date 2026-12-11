/**
 * The card Activity rail. Rows are a projection of board events as kind + typed
 * payload + actor; the server never writes English, so this file is the only place
 * the wording lives. Keep the kinds curated: the full step lifecycle is unreadable.
 */
import { boardParkActivityLabel } from "./boardCardPark";
import type {
  BoardCardActivityEntry,
  BoardCiPassOutcome,
  BoardStageDefinition,
  BoardStepOutcome,
  BoardWorkerId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleAlertIcon,
  CircleSlashIcon,
  FileTextIcon,
  CloudOffIcon,
  GitBranchIcon,
  HardDriveIcon,
  HourglassIcon,
  LayersIcon,
  ListTreeIcon,
  FolderSyncIcon,
  MoveRightIcon,
  PencilIcon,
  PlusCircleIcon,
  RotateCcwIcon,
  ScissorsIcon,
  PauseIcon,
  TriangleAlertIcon,
  XIcon,
  ArrowRightLeftIcon,
  ServerIcon,
  ScanSearchIcon,
  ServerOffIcon,
  FastForwardIcon,
  ChevronsRightIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { Fragment, useState, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { formatRelativeTimeLabel } from "../timestampFormat";
import {
  boardActivityGroupView,
  groupBoardActivity,
  toggleBoardActivityGroup,
} from "./boardActivityGroups";
import { boardStageLabel } from "./boardStages";
import { useBoardWorkersState } from "./workers/BoardWorkersContext";
import { boardWorkerLabel } from "./workers/cardWorker";
import { BoardHint } from "./BoardHint";

/** How the rail resolves an agent's display name and accent: from the
    thread's `ProviderInstanceId`, which is exactly where "Claude Opus 4.8" and
    its accent already come from. Resolved at RENDER time, not frozen on the row,
    so renaming or recolouring a provider instance relabels its whole history. */
export interface BoardActivityAgentLookup {
  readonly displayName: (instanceId: ProviderInstanceId) => string;
  readonly accentColor: (instanceId: ProviderInstanceId) => string | undefined;
}

function ActorName({
  entry,
  agents,
}: {
  readonly entry: BoardCardActivityEntry;
  readonly agents: BoardActivityAgentLookup | undefined;
}) {
  const actor = entry.actor;
  if (actor.kind === "human") {
    return <span className="font-medium text-foreground">{actor.name ?? "You"}</span>;
  }
  if (actor.kind === "agent" && actor.providerInstanceId !== null) {
    const accent = agents?.accentColor(actor.providerInstanceId);
    return (
      <span
        className="font-medium text-foreground"
        style={accent === undefined ? undefined : { color: accent }}
      >
        {agents?.displayName(actor.providerInstanceId) ?? String(actor.providerInstanceId)}
      </span>
    );
  }
  // The supervisor reactor and every other internally-dispatched command; a webhook
  // rule names its task.
  return <span className="font-medium text-muted-foreground">{actor.name ?? "System"}</span>;
}

/** Where an agent's write to this card came from: its own card, and the worker it ran on
    when that differs from this card's. A schedule run has no card, so it is named only from
    another worker; on the card's own machine its row is a plain agent row. */
function ActorSource({
  actor,
  workerName,
}: {
  readonly actor: BoardCardActivityEntry["actor"];
  readonly workerName: (workerId: BoardWorkerId) => string;
}) {
  const { sourceCardKey, sourceWorkerId } = actor;
  if (sourceCardKey === undefined && sourceWorkerId === undefined) return null;
  return (
    <span>
      {" via "}
      {sourceCardKey ?? "schedule"}
      {sourceWorkerId === undefined ? null : ` on ${workerName(sourceWorkerId)}`}
    </span>
  );
}

function ActivityIcon({
  kind,
  payload,
}: {
  readonly kind: BoardCardActivityEntry["kind"];
  readonly payload?: BoardCardActivityEntry["payload"] | undefined;
}) {
  const className = "size-3 shrink-0";
  switch (kind) {
    case "card-created":
      return <PlusCircleIcon className={className} />;
    case "card-moved":
      return <MoveRightIcon className={className} />;
    case "card-project-changed":
      return <FolderSyncIcon className={className} />;
    case "plans-proposed":
      return <ListTreeIcon className={className} />;
    case "plan-written":
      return <FileTextIcon className={className} />;
    case "plans-approved":
      return <LayersIcon className={className} />;
    case "card-step-completed":
      return <CheckCircle2Icon className={className} />;
    case "card-input-requested":
      return <CircleAlertIcon className={cn(className, "text-attention-foreground")} />;
    case "card-archived":
      return <ArchiveIcon className={className} />;
    case "card-unarchived":
      return <ArchiveRestoreIcon className={className} />;
    case "card-suspension":
      return payload?.suspension?.change === "started" ? (
        <Trash2Icon className={className} />
      ) : (
        <Undo2Icon className={className} />
      );
    case "card-worktree-failed":
      return <TriangleAlertIcon className={cn(className, "text-destructive-foreground")} />;
    case "card-pull-request-linked":
    case "card-pull-request-state-changed":
      return <PullRequestGlyph.pullRequest className={className} />;
    case "card-pull-request-merged":
      return <PullRequestGlyph.merged className={className} />;
    case "card-branch-deleted":
      return <ScissorsIcon className={className} />;
    case "card-branch-kept":
      return <GitBranchIcon className={className} />;
    case "card-merge-refused":
      return <TriangleAlertIcon className={cn(className, "text-destructive-foreground")} />;
    case "card-branch-push-skipped":
      return <CloudOffIcon className={className} />;
    // A stale base is a merge that cannot proceed, so it wears the blocked
    // amber rather than the blue that now means "running".
    case "card-base-stale":
      return <PullRequestGlyph.pullRequest className={cn(className, "text-warning-foreground")} />;
    // A round somebody asked for is work about to run, not work that stopped,
    // so it stays neutral: the round itself will wear the running blue on the
    // card face.
    case "card-review-round-requested":
      return <RotateCcwIcon className={className} />;
    // CI starting is work about to run, not a verdict, so it stays neutral.
    case "card-pull-request-ready":
      return <PullRequestGlyph.pullRequest className={className} />;
    // Auto-planning approving a plan is a board-driven move, so it stays
    // neutral like the other notes that explain one.
    case "card-auto-planned":
      return <FastForwardIcon className={className} />;
    // A kept worktree is a cleanup that is blocked — amber; a removal
    // is disk given back, which claims nothing and stays neutral.
    case "card-worktree-kept":
      return <HardDriveIcon className={cn(className, "text-warning-foreground")} />;
    case "card-worktree-removed":
      return <HardDriveIcon className={className} />;
    case "card-edited":
      return <PencilIcon className={className} />;
    // A check-in on a background wait claims nothing — neutral.
    case "card-step-checked-in":
      return <HourglassIcon className={className} />;
    // Choosing a worker and each step of a move claim nothing — a
    // failed move is the one amber row, because only a human can retry it.
    case "card-worker-pinned":
      return <ServerIcon className={className} />;
    case "card-worker-moved":
      return <ArrowRightLeftIcon className={className} />;
    // A worker removed under the card. Holding for a move is amber —
    // only a human can move it; falling back or reattaching claims nothing.
    case "card-worker-removal":
      return payload?.removalOutcome === "orphaned" ? (
        <ServerOffIcon className={cn(className, "text-warning-foreground")} />
      ) : (
        <ServerIcon className={className} />
      );
    // A passing pass is done, so green; a send-back is a hold only a
    // fresh review round clears, so amber; the rest claim nothing.
    case "card-ci-pass-finished":
      return payload?.ciOutcome === "passed" ? (
        <CheckCircle2Icon className={cn(className, "text-success-foreground")} />
      ) : (
        <CheckCircle2Icon className={className} />
      );
    case "card-ci-sent-back":
      return <Undo2Icon className={cn(className, "text-warning-foreground")} />;
    case "card-ci-skipped":
    case "card-ci-step-skip":
      return <ChevronsRightIcon className={className} />;
    case "card-ci-held":
      return <TriangleAlertIcon className={cn(className, "text-warning-foreground")} />;
    // A flake is a warning, never a pass and never a failure.
    case "card-ci-flakes-filed":
    case "card-ci-flaked-again":
      return <TriangleAlertIcon className={cn(className, "text-warning-foreground")} />;
    // T3o (T3O-129): deferred is no verdict: neutral.
    case "card-ci-deferred":
      return <ChevronsRightIcon className={className} />;
    case "card-ci-stopped":
      return <PauseIcon className={cn(className, "text-attention-foreground")} />;
    case "card-worktree-cleanup":
      return <HardDriveIcon className={className} />;
    // Plan review rows claim nothing about the work — neutral.
    case "plan-review-started":
    case "plan-review-stopped":
    case "plan-review-rounds-changed":
    case "plan-review-finished":
      return <ScanSearchIcon className={className} />;
    // An approval waiting on the review claims nothing; a refused one is a failure.
    case "split-approval":
      return payload?.splitApproval === "refused" ? (
        <TriangleAlertIcon className={cn(className, "text-destructive-foreground")} />
      ) : payload?.splitApproval === "approved" ? (
        <LayersIcon className={className} />
      ) : (
        <Undo2Icon className={className} />
      );
  }
}

function ciPassSentence(outcome: BoardCiPassOutcome | undefined): string {
  switch (outcome) {
    case "passed":
      return "passed CI";
    case "fixed-in-place":
      return "fixed a CI failure in place; the steps re-ran from the top";
    case "sent-back":
      return "finished a CI pass that failed";
    case "skipped":
      return "finished a CI pass that was skipped";
    case "interrupted":
      return "finished a CI pass that was interrupted";
    case "cancelled":
      return "finished a CI pass that was cancelled";
    case "stopped":
      return "stopped a CI pass for a human";
    case undefined:
      return "finished a CI pass";
  }
}

const CI_ACTIVITY_KINDS: ReadonlySet<BoardCardActivityEntry["kind"]> = new Set([
  "card-ci-pass-finished",
  "card-ci-sent-back",
  "card-ci-skipped",
  "card-ci-step-skip",
  "card-ci-held",
  "card-ci-stopped",
  "card-ci-flakes-filed",
  "card-ci-flaked-again",
  "card-ci-deferred",
]);

function roundsPhrase(rounds: number): string {
  return rounds === 1 ? "1 round" : `${rounds} rounds`;
}

/** The terminal outcome of a completed step, shown as a glyph rather than a
    word: a grey tick for a clean pass, a red cross for a failure, and a muted
    slash for a blocked run. `title` keeps the original word available on hover
    and to assistive tech. */
function StepOutcomeIcon({ outcome }: { readonly outcome: BoardStepOutcome }) {
  const className = "inline-block size-3 shrink-0 align-text-bottom";
  switch (outcome) {
    case "succeeded":
      return (
        <CheckIcon aria-label="succeeded" className={cn(className, "text-muted-foreground")} />
      );
    case "failed":
      return <XIcon aria-label="failed" className={cn(className, "text-destructive-foreground")} />;
    case "blocked":
      return (
        <CircleSlashIcon
          aria-label="blocked"
          className={cn(className, "text-warning-foreground")}
        />
      );
  }
}

/** The `card-edited` sentence: each part the edit changed, in one
    line — "appended to the brief and added dependency ABC-4". */
function describeCardEdit(payload: BoardCardActivityEntry["payload"]): string {
  const dependencies = (verb: string, keys: ReadonlyArray<string>) =>
    `${verb} ${keys.length === 1 ? "dependency" : "dependencies"} ${keys.join(", ")}`;
  const parts = [
    payload.briefEdit === "appended" ? "appended to the brief" : null,
    payload.briefEdit === "section-replaced"
      ? payload.briefSection === undefined
        ? "updated a section of the brief"
        : `updated the brief section “${payload.briefSection.replace(/^#+\s*/, "")}”`
      : null,
    payload.dependenciesAdded === undefined
      ? null
      : dependencies("added", payload.dependenciesAdded),
    payload.dependenciesRemoved === undefined
      ? null
      : dependencies("removed", payload.dependenciesRemoved),
  ].filter((part) => part !== null);
  if (parts.length > 0) return parts.join(" and ");
  switch (payload.editKind) {
    case "regrouped":
      return "regrouped the card";
    case "moved":
      return "moved the card";
    case "automation":
      return "changed its automation";
    default:
      return "edited the card";
  }
}

/** The sentence for one row, built from its typed payload. A payload field that
    is absent simply drops out of the sentence — a row from an older schema reads
    as a shorter, still-true sentence rather than as `undefined`. */
function activitySentence(
  entry: BoardCardActivityEntry,
  stages: ReadonlyArray<BoardStageDefinition>,
  /** Project titles by id, for the set-project row. A project the client cannot name
      (deleted, or another environment's) falls back to the reissued key alone,
      which is still a true sentence. */
  projectNames: ReadonlyMap<string, string> | undefined,
  /** A worker's name for the placement rows. */
  workerName: (workerId: BoardWorkerId) => string,
): ReactNode {
  const payload = entry.payload;
  switch (entry.kind) {
    case "card-created":
      return payload.toStage === undefined ? (
        <>created the card</>
      ) : (
        <>created the card in {boardStageLabel(stages, payload.toStage)}</>
      );
    case "card-moved":
      return payload.toStage === undefined ? (
        <>moved the card</>
      ) : (
        <>moved to {boardStageLabel(stages, payload.toStage)}</>
      );
    // The retired key is what this row is really about — it is printed on
    // branches, PR titles and everything anyone wrote down — so it is named
    // even when the project cannot be.
    case "card-project-changed": {
      const target =
        payload.toProjectId === undefined ? undefined : projectNames?.get(payload.toProjectId);
      const reissued =
        payload.toKey === undefined ? null : (
          <>
            {" "}
            as <span className="font-mono">{payload.toKey}</span>
          </>
        );
      return (
        <>
          moved the card{target === undefined ? null : <> to {target}</>}
          {reissued}
          {payload.fromKey === undefined ? null : (
            <>
              {" "}
              (was <span className="font-mono">{payload.fromKey}</span>)
            </>
          )}
        </>
      );
    }
    case "plans-proposed":
      return payload.planCount === undefined ? (
        <>proposed plans</>
      ) : (
        <>
          proposed {payload.planCount} {payload.planCount === 1 ? "plan" : "plans"}
        </>
      );
    case "plan-written":
      return payload.planTitle === undefined ? (
        <>drafted the plan</>
      ) : (
        <>drafted the plan “{payload.planTitle}”</>
      );
    case "plans-approved":
      return payload.planCount === undefined ? (
        <>approved the split</>
      ) : (
        <>
          approved the split into {payload.planCount}{" "}
          {payload.planCount === 1 ? "plan card" : "plan cards"}
        </>
      );
    case "card-step-completed":
      return (
        <>
          finished {payload.stepId ?? "the step"}
          {payload.outcome === undefined ? null : (
            <>
              {" "}
              <StepOutcomeIcon outcome={payload.outcome} />
            </>
          )}
        </>
      );
    case "card-input-requested":
      return payload.stepLabel === undefined ? (
        <>asked for input</>
      ) : (
        <>asked for input on {payload.stepLabel}</>
      );
    case "card-archived":
      return <>archived the card</>;
    case "card-unarchived":
      return <>restored the card</>;
    case "card-suspension":
      // T3o: a park's changes read in their own words (T3O-160).
      if (payload.suspension !== undefined && payload.suspension.kind !== "eliminating") {
        return <>{boardParkActivityLabel(payload.suspension)}</>;
      }
      return payload.suspension?.change === "started" ? (
        <>started eliminating the card</>
      ) : payload.suspension?.change === "stage-change" ? (
        <>stopped eliminating the card: it moved stage</>
      ) : payload.suspension?.change === "human-turn" ? (
        <>stopped eliminating the card: a person took over its thread</>
      ) : (
        <>undid eliminating the card</>
      );
    case "card-worktree-failed":
      return payload.detail === undefined ? (
        <>could not prepare the worktree</>
      ) : (
        <>could not prepare the worktree: {payload.detail}</>
      );
    case "card-pull-request-linked":
      return payload.prNumber === undefined ? (
        <>linked a pull request</>
      ) : (
        <>linked pull request #{payload.prNumber}</>
      );
    case "card-pull-request-state-changed":
      return payload.prNumber === undefined ? (
        <>the pull request changed state</>
      ) : (
        <>
          pull request #{payload.prNumber} is {payload.prState ?? "changed"}
        </>
      );
    case "card-pull-request-merged":
      return payload.prNumber === undefined ? (
        <>merged the pull request</>
      ) : (
        <>merged pull request #{payload.prNumber}</>
      );
    case "card-branch-deleted":
      return payload.detail === undefined ? <>deleted the branch</> : <>{payload.detail}</>;
    case "card-branch-kept":
      return payload.detail === undefined ? <>kept the branch</> : <>{payload.detail}</>;
    case "card-merge-refused":
      return payload.detail === undefined ? (
        <>could not merge the pull request</>
      ) : (
        <>{payload.detail}</>
      );
    case "card-branch-push-skipped":
      return payload.detail === undefined ? (
        <>created the integration branch but could not push it</>
      ) : (
        <>{payload.detail}</>
      );
    case "card-base-stale":
      return payload.detail === undefined ? (
        <>held the merge while the base branch is rebased and re-reviewed</>
      ) : (
        <>{payload.detail}</>
      );
    case "card-ci-pass-finished":
      return <>{ciPassSentence(payload.ciOutcome)}</>;
    case "card-ci-sent-back": {
      const step = payload.ciStepName ?? "a step";
      const fixes = payload.ciFixAttempts ?? 0;
      return fixes === 0 ? (
        <>sent the card back to review: {step} failed</>
      ) : (
        <>
          sent the card back to review: {step} still failing after {fixes} fix{" "}
          {fixes === 1 ? "attempt" : "attempts"}
        </>
      );
    }
    case "card-ci-skipped":
      return <>skipped CI</>;
    case "card-ci-step-skip": {
      const step = payload.ciStepName ?? "a step";
      return payload.ciStepSkip === false ? (
        <>took the skip off the CI step {step}</>
      ) : (
        <>skipped the CI step {step} until the card leaves CI</>
      );
    }
    case "card-ci-held":
      return payload.detail === undefined ? <>held the card in CI</> : <>{payload.detail}</>;
    case "card-ci-flakes-filed":
      return payload.detail === undefined ? <>CI passed over flaky tests</> : <>{payload.detail}</>;
    case "card-ci-flaked-again":
      return payload.detail === undefined ? <>the test flaked again</> : <>{payload.detail}</>;
    case "card-ci-deferred":
      return payload.detail === undefined ? (
        <>CI deferred load-sensitive tests to the nightly</>
      ) : (
        <>{payload.detail}</>
      );
    case "card-ci-stopped":
      return <>stopped CI for a human: the card has failed CI too many times</>;
    case "card-worktree-cleanup":
      return payload.detail === undefined ? <>cleaned up the worktree</> : <>{payload.detail}</>;
    case "card-review-round-requested":
      return payload.detail === undefined ? (
        <>asked for another review round</>
      ) : (
        <>{payload.detail}</>
      );
    case "card-pull-request-ready":
      return payload.detail === undefined ? (
        <>marked the pull request ready; CI started</>
      ) : (
        <>{payload.detail}</>
      );
    case "card-auto-planned":
      return payload.detail === undefined ? <>auto-planned the card</> : <>{payload.detail}</>;
    case "card-worktree-kept":
      return payload.detail === undefined ? (
        <>kept the worktree</>
      ) : (
        <>kept the worktree: {payload.detail}</>
      );
    case "card-worktree-removed": {
      const removed =
        payload.forced === true ? <>removed the worktree (forced)</> : <>removed the worktree</>;
      // The remove script failed and the removal went ahead. A failure,
      // so red like a failed worktree; not amber, because nothing is held.
      return payload.hookWarning === undefined ? (
        removed
      ) : (
        <>
          {removed}
          <span className="block text-destructive-foreground">{payload.hookWarning}</span>
        </>
      );
    }
    case "card-edited":
      return <>{describeCardEdit(payload)}</>;
    case "card-step-checked-in":
      return payload.stepLabel === undefined ? (
        <>checked on a background task</>
      ) : (
        <>checked on a background task in {payload.stepLabel}</>
      );
    case "card-worker-pinned":
      return payload.workerId == null ? (
        <>set the card to follow the default worker</>
      ) : (
        <>pinned the card to {workerName(payload.workerId)}</>
      );
    case "card-worker-moved": {
      const to =
        payload.toWorkerId === undefined ? "another worker" : workerName(payload.toWorkerId);
      const from = payload.fromWorkerId == null ? null : workerName(payload.fromWorkerId);
      switch (payload.movePhase) {
        case "start":
          return payload.forced === true ? (
            <>started force-moving the card to {to}, from its pushed branch</>
          ) : (
            <>checked for unpushed work and started moving the card to {to}</>
          );
        case "retired":
          return <>retired the worktree on {from ?? "the old worker"}</>;
        case "abandoned":
          return (
            <>
              left the worktree on {from ?? "the old worker"} as abandoned
              {payload.detail === undefined ? null : (
                <span className="block font-mono text-muted-foreground">{payload.detail}</span>
              )}
            </>
          );
        case "restarted":
          return <>restarted Build on {to} from the base branch; nothing had been pushed</>;
        case "done":
          return <>moved the card to {to}; its next step runs there</>;
        case "failed":
          return (
            <>
              couldn't move the card to {to}
              {payload.detail === undefined ? null : (
                <span className="block text-warning-foreground">{payload.detail}</span>
              )}
            </>
          );
        default:
          return <>moved the card to {to}</>;
      }
    }
    case "card-worker-removal": {
      const worker = payload.detail ?? "Its worker";
      switch (payload.removalOutcome) {
        case "fallback":
          return <>{worker} was removed from the board; the card is placed again when it builds</>;
        case "reclaimed":
          return (
            <>
              {worker} was removed from the board; its pushed branch carries on wherever the card
              builds next
            </>
          );
        case "orphaned":
          return <>{worker} was removed from the board while the card had work there</>;
        case "reattached":
          return <>{worker} was added back; the card is on it again</>;
        default:
          return <>{worker} was removed from the board</>;
      }
    }
    case "plan-review-started":
      return payload.planReviewRounds === undefined ? (
        <>started the plan review</>
      ) : (
        <>started the plan review ({roundsPhrase(payload.planReviewRounds)})</>
      );
    case "plan-review-stopped":
      return <>turned the plan review off</>;
    case "plan-review-rounds-changed":
      return payload.planReviewRounds === undefined ? (
        <>changed the plan review rounds</>
      ) : (
        <>
          set the review target to {roundsPhrase(payload.planReviewRounds)}
          {payload.planReviewRoundsBefore === undefined
            ? ""
            : ` (was ${payload.planReviewRoundsBefore})`}
        </>
      );
    case "plan-review-finished": {
      const run = payload.planReviewRoundsRun ?? null;
      const of = payload.planReviewRounds === undefined ? "" : ` of ${payload.planReviewRounds}`;
      return run === null ? (
        <>finished the plan review; rounds not reported</>
      ) : (
        <>
          finished the plan review after {run}
          {of} {run === 1 && of === "" ? "round" : "rounds"}
          {payload.planReviewConverged === true ? ", converged" : ""}
          {payload.planReviewFindings == null
            ? ""
            : `, ${payload.planReviewFindings} ${payload.planReviewFindings === 1 ? "finding" : "findings"}`}
        </>
      );
    }
    case "split-approval": {
      const round =
        payload.planReviewRound === undefined ? "" : ` in round ${payload.planReviewRound}`;
      switch (payload.splitApproval) {
        case "approved":
          return <>approved the split; its cards are created when planning completes</>;
        case "undone":
          return <>undid the split approval</>;
        case "dropped":
          return <>dropped the split approval: the review changed the split{round}</>;
        case "refused":
          return payload.detail === undefined ? (
            <>could not create the approved split</>
          ) : (
            <>
              could not create the approved split
              <span className="block text-destructive-foreground">{payload.detail}</span>
            </>
          );
        default:
          return <>changed the split approval</>;
      }
    }
  }
}

/** The toggle that ends a collapsed run. It makes no claim about work, so by
    the "no colour without a claim" rule it stays neutral rather than borrowing
    the violet the row's own icon wears. */
function ActivityRunToggle({
  expanded,
  label,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly label: string;
  readonly onToggle: () => void;
}) {
  return (
    <button
      aria-expanded={expanded}
      className="ml-1 cursor-pointer rounded-sm font-medium text-muted-foreground/80 underline-offset-2 hover:text-foreground hover:underline"
      onClick={onToggle}
      type="button"
    >
      {label}
    </button>
  );
}

function ActivityRow({
  entry,
  stages,
  agents,
  projectNames,
  toggle,
  onOpenCi,
}: {
  readonly entry: BoardCardActivityEntry;
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  readonly agents: BoardActivityAgentLookup | undefined;
  readonly projectNames: ReadonlyMap<string, string> | undefined;
  readonly toggle: ReactNode;
  readonly onOpenCi: (() => void) | undefined;
}) {
  const workers = useBoardWorkersState();
  const workerName = (workerId: BoardWorkerId) => boardWorkerLabel(workerId, workers);
  return (
    <li className="flex items-start gap-1.5 text-board-12/normal text-muted-foreground">
      <span className="mt-[3px]">
        <ActivityIcon kind={entry.kind} payload={entry.payload} />
      </span>
      <span className="min-w-0 flex-1 text-pretty">
        <ActorName agents={agents} entry={entry} />
        <ActorSource actor={entry.actor} workerName={workerName} />{" "}
        {activitySentence(entry, stages, projectNames, workerName)}
        {onOpenCi !== undefined && CI_ACTIVITY_KINDS.has(entry.kind) ? (
          <>
            {" · "}
            <button
              className="cursor-pointer rounded-sm font-medium text-foreground underline-offset-2 hover:underline"
              onClick={onOpenCi}
              type="button"
            >
              View CI run
            </button>
          </>
        ) : null}
        {toggle}
      </span>
      <BoardHint label={entry.createdAt}>
        <span className="mt-[1px] shrink-0 text-board-10-5 tabular-nums text-muted-foreground/70">
          {formatRelativeTimeLabel(entry.createdAt)}
        </span>
      </BoardHint>
    </li>
  );
}

/**
 * Newest last. A run of identical consecutive rows renders as its newest member
 * plus a "+N more" toggle that stays put when expanded. Renders nothing when empty.
 */
export function BoardCardActivityRail({
  entries,
  stages,
  agents,
  projectNames,
  onOpenCi,
}: {
  readonly entries: ReadonlyArray<BoardCardActivityEntry>;
  readonly stages: ReadonlyArray<BoardStageDefinition>;
  readonly agents?: BoardActivityAgentLookup | undefined;
  /** Open the card's CI tab, from any CI row. */
  readonly onOpenCi?: (() => void) | undefined;
  /** Project titles by id, for the one row that names a project. */
  readonly projectNames?: ReadonlyMap<string, string> | undefined;
}) {
  const groups = groupBoardActivity(entries);
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());

  if (entries.length === 0) return null;
  return (
    <ol className="flex flex-col gap-1.5">
      {groups.map((group) => {
        const expanded = expandedKeys.has(group.key);
        const { rows, toggleLabel } = boardActivityGroupView(group, expanded);
        const toggle =
          toggleLabel === null ? null : (
            <ActivityRunToggle
              expanded={expanded}
              label={toggleLabel}
              onToggle={() => {
                setExpandedKeys((current) => toggleBoardActivityGroup(current, group.key));
              }}
            />
          );
        return (
          <Fragment key={group.key}>
            {rows.map((entry, index) => (
              <ActivityRow
                agents={agents}
                entry={entry}
                key={entry.activityId}
                onOpenCi={onOpenCi}
                projectNames={projectNames}
                stages={stages}
                toggle={index === rows.length - 1 ? toggle : null}
              />
            ))}
          </Fragment>
        );
      })}
    </ol>
  );
}
