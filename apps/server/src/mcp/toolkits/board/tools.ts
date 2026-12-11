/**
 * Board MCP tool definitions. Card-scoped tools resolve the caller's card from its thread and take
 * no card id. Descriptions are prompts for every vendor's model: each says what the tool does,
 * when to call it, and what happens if it is not called.
 */
import {
  BoardCard,
  BoardCardActivityEntry,
  BoardCardDecision,
  BoardCardDecisionInput,
  BoardReviewCarryRuling,
  BOARD_DECISIONS_PER_CALL_MAX,
  BoardCardThreadShell,
  BoardCardUsageRow,
  BoardCardUsageSummary,
  BoardCardActualsSummary,
  BoardCardExternalRef,
  BoardCardPlanReview,
  BoardCardAttachmentId,
  BoardCardId,
  BoardCardGroupTarget,
  BoardCardPullRequestState,
  BoardCardPullRequestTarget,
  BoardBriefSectionEdit,
  BoardLabelColour,
  BoardLabelName,
  BoardCardPriority,
  BoardMergeStrategy,
  BoardParkList,
  BoardPlan,
  BoardPlanWithBody,
  BoardProposedPlanInput,
  BoardStageId,
  BoardStepCompletion,
  BoardStepOutcome,
  BoardStepStatus,
  IsoDateTime,
  OrchestratorMcpFailure,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
  BoardCardCapacityView,
  BoardCardSize,
  BoardWorkerProviderCapacity,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { BoardEngine } from "../../../board/BoardEngine.ts";
import { BoardQueries } from "../../../board/BoardQueries.ts";
import { ThreadGateway } from "../../../board/ThreadGateway.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ServerConfig from "../../../config.ts";
import { SupervisorReactor } from "../../../board/supervisorReactor.ts";

/**
 * The single failure a board tool returns. `message` is the agent-facing,
 * actionable text — the decider's own invariant detail on a rejected write,
 * or an explicit "how to be adopted" note when an unlinked thread calls a
 * card-scoped tool. `code` lets a caller branch without parsing prose.
 */
export class BoardToolError extends Schema.TaggedError<BoardToolError>()("BoardToolError", {
  code: Schema.Literals([
    "thread-not-linked",
    "card-not-found",
    "unknown-label",
    "plan-not-found",
    "invalid-input",
    "rejected",
    "internal",
    // The calling thread runs on a worker whose board server is not
    // connected right now. Temporary: the same call succeeds once it is.
    "board-unreachable",
  ]),
  message: TrimmedNonEmptyString,
}) {}

/** The codes a `BoardToolError` can carry. */
export const BOARD_TOOL_ERROR_CODES = BoardToolError.fields.code.literals;

/**
 * What a board tool can fail with: its own error, or upstream's refusal of the
 * caller — a board tool needs a T3 thread caller (`McpToolAccess`).
 */
export const BoardToolFailure = Schema.Union([BoardToolError, OrchestratorMcpFailure]);

// Board settings are needed for the per-project key prefix: an agent-created card must land in
// the same key namespace as a human's.
const dependencies = [
  McpInvocationContext.McpInvocationContext,
  // `McpToolAccess` checks a writing caller's thread through it.
  ThreadManagement.ThreadManagementService,
  BoardEngine,
  BoardQueries,
  ThreadGateway,
  SecureRandom.SecureRandom,
  ServerSettings.ServerSettingsService,
  // The brief-attachment manifest resolves absolute paths off the
  // state directory.
  ServerConfig.ServerConfig,
  Path.Path,
  // T3o: the plan tools read the files a plan cites (T3O-138).
  FileSystem.FileSystem,
  // Linking a pull request to a card asks the forge through the
  // supervisor, which owns the card's pull-request refresh and settle.
  SupervisorReactor,
];

// ── Read shapes ────────────────────────────────────────────────────────

const BoardCardContextDependency = Schema.Struct({
  cardId: BoardCardId,
  key: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  stage: BoardStageId,
  /** True when the dependency is Done (no longer blocking). */
  met: Schema.Boolean,
});

/** Everything an agent needs to orient on its card without further calls — the
    pull half of the agent's context. */
/** One brief attachment with the absolute path the agent reads it at: `cat` it, or open an
    image with your file tools. */
const BoardCardContextAttachment = Schema.Struct({
  id: BoardCardAttachmentId,
  name: TrimmedNonEmptyString,
  type: Schema.Literals(["image", "file"]),
  mimeType: TrimmedNonEmptyString,
  sizeBytes: Schema.Number,
  path: TrimmedNonEmptyString,
  /** T3o: where an agent attached it from (T3O-138). Never open it; read `path`. */
  sourcePath: Schema.optionalKey(Schema.String),
});

/** T3o: an ancestor's attachment, labelled with the card that holds it (T3O-138). */
const BoardCardContextInheritedAttachment = Schema.Struct({
  ...BoardCardContextAttachment.fields,
  cardKey: TrimmedNonEmptyString,
});

/** T3o: a file the plan tools or board_attach_files put on the card (T3O-138). */
const BoardAttachedFile = Schema.Struct({
  /** The attachment's name: find its readable path in board_get_card_context. */
  name: TrimmedNonEmptyString,
  sourcePath: Schema.String,
  /** Set on a directory, shared as one `.tar.gz`. */
  memberCount: Schema.optionalKey(Schema.Number),
});

/** T3o: what a plan write attached, and what it could not (T3O-138). */
const planFileResultFields = {
  attachedFiles: Schema.optionalKey(Schema.Array(BoardAttachedFile)),
  /** Files the plan cites that the builder will NOT get, and what to do about each. */
  fileWarnings: Schema.optionalKey(Schema.Array(Schema.String)),
};

/** What the card's agent threads have cost (T3O-77): the total, and one row per step,
    thread, provider and model. `estimated` means some turns were priced from the model
    price table; `partial` means some were unpriced or reported no usage, so the total is
    a lower bound. A null summary means nothing is known, never $0. */
const BoardCardToolUsage = Schema.Struct({
  summary: Schema.NullOr(BoardCardUsageSummary),
  rows: Schema.Array(BoardCardUsageRow),
});

/** The context carries the total only: every card agent reads it first, and the rows grow
    with every step, thread and model. board_get_card has the breakdown. */
const BoardCardContextUsage = Schema.Struct({ summary: Schema.NullOr(BoardCardUsageSummary) });

/** One ancestor of the card: the group it sits in, then
    that group's group, nearest first. Plans are metadata only — read a body
    with board_get_plan, which accepts an ancestor's plan ids. The brief is cut
    at a few thousand characters (read the whole card with board_get_card). */
const BoardCardContextAncestor = Schema.Struct({
  cardId: BoardCardId,
  key: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  brief: Schema.NullOr(Schema.String),
  briefTruncated: Schema.Boolean,
  plans: Schema.Array(BoardPlan),
  /** The decisions its planning recorded, unclear and important first,
      capped at 40 entries. */
  decisions: Schema.Array(BoardCardDecision),
});

/** A plan review's instructions, as the planning agent receives them. */
const BoardPlanReviewToolResult = Schema.Struct({
  /** The round target now. */
  rounds: PositiveInt,
  /** The round the agent last reported starting; absent before the first. */
  round: Schema.optionalKey(PositiveInt),
  instructions: Schema.String,
});

const BoardCardContext = Schema.Struct({
  card: BoardCard,
  /** T3o: its size, what it reserves, its worker and why it waits (T3O-86). */
  capacity: BoardCardCapacityView,
  brief: Schema.NullOr(Schema.String),
  /** The brief's version: pass it back as board_update_card's
      expectedBriefVersion to have a brief edit rejected if anyone changed the
      brief since this read. */
  briefVersion: TrimmedNonEmptyString,
  /** Files attached to the brief, each with an absolute path on this
      machine. Read them on demand; nothing here is pushed into your turn
      except the images a build or planning spawn already showed you. */
  attachments: Schema.Array(BoardCardContextAttachment),
  /** T3o: every ancestor group's attachments (a split's files sit on its parent), each with
      the key of the card holding it and a path on this machine (T3O-138). */
  inheritedAttachments: Schema.Array(BoardCardContextInheritedAttachment),
  dependencies: Schema.Array(BoardCardContextDependency),
  /** Prior step completions on this card, in order. HISTORY ONLY — the work
      the caller is assigned right now is `currentStep`. */
  steps: Schema.Array(BoardStepCompletion),
  /** The work running on this card now, or null. `stepId` is what `board_complete_step`
      expects; `stepLabel` is null on stages without steps. */
  currentStep: Schema.NullOr(
    Schema.Struct({
      stepId: TrimmedNonEmptyString,
      /** The step's label, or null when this stage has no steps. */
      stepLabel: Schema.NullOr(TrimmedNonEmptyString),
      /** The stage's label. */
      stageLabel: Schema.NullOr(TrimmedNonEmptyString),
      status: BoardStepStatus,
      attempt: Schema.Number,
    }),
  ),
  /** Proposed plans on this card, in order (metadata only; fetch a body with
      board_get_plan). */
  plans: Schema.Array(BoardPlan),
  /** The card's Activity rail, chronological: a deterministic,
      actor-attributed projection of the board's own event log — created, moved,
      plans proposed, plan written, step completed, input requested, archived,
      unarchived, worktree failed. Structured, not prose. */
  activity: Schema.Array(BoardCardActivityEntry),
  /** Every live-linked thread on this card and its current todo list. */
  threads: Schema.Array(BoardCardThreadShell),
  /** The groups this card sits in, nearest first. Read their
      decisions before planning, so a child does not re-decide what its parent
      settled. Empty for a top-level card. */
  // Defaults decode the answer of a central built before  (relay).
  ancestors: Schema.Array(BoardCardContextAncestor).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** The plan this card was cut from; null for a card that was not cut from a plan.
      `body` is always null: the card's own plan or brief is current, and edits made to the
      parent plan after the split land there (T3O-156). */
  sourcePlan: Schema.NullOr(
    Schema.Struct({ plan: BoardPlan, body: Schema.NullOr(Schema.String) }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** This card's own decision log so far, unclear and important
      first, capped at 40 entries like each ancestor's. */
  decisions: Schema.Array(BoardCardDecision).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** The plan review running on this card's planning step, with its instructions; absent
      when none is running. */
  planReview: Schema.optionalKey(BoardPlanReviewToolResult),
  // Defaults decode the answer of a central built before T3O-77 (relay).
  usage: BoardCardContextUsage.pipe(Schema.withDecodingDefault(Effect.succeed({ summary: null }))),
});

/** A card's pull request as an agent checks it. `linked` is true
    when it was linked explicitly (board_create_card / board_update_card or
    the card's "Link one") rather than found on the card's branch. */
const BoardCardReadPullRequest = Schema.Struct({
  number: PositiveInt,
  url: TrimmedNonEmptyString,
  state: BoardCardPullRequestState,
  title: Schema.NullOr(TrimmedNonEmptyString),
  isDraft: Schema.Boolean,
  linked: Schema.Boolean,
});

/** Another card, read-only: what an agent planning or building one
    card needs to know about a neighbour before editing it. Deliberately
    without the orientation that only makes sense for the caller's own card —
    the work assigned now, thread to-do lists, step history, activity. */
const BoardCardReadResult = Schema.Struct({
  cardId: BoardCardId,
  /** T3o: its size (the planner's and any edit), what it reserves, its worker and why it
      waits (T3O-86). */
  capacity: BoardCardCapacityView,
  key: TrimmedNonEmptyString,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  stage: BoardStageId,
  /** Label NAMES, as board_update_card takes them. */
  labels: Schema.Array(TrimmedNonEmptyString),
  blocked: Schema.Boolean,
  archived: Schema.Boolean,
  /** The parent card of a sub-board child; null for a top-level card. */
  parent: Schema.NullOr(
    Schema.Struct({
      cardId: BoardCardId,
      key: TrimmedNonEmptyString,
      title: TrimmedNonEmptyString,
    }),
  ),
  /** The pinned base branch, or null to follow the project default. */
  baseBranch: Schema.NullOr(TrimmedNonEmptyString),
  /** The card's own merge strategy, or null to follow the board default. */
  mergeStrategy: Schema.NullOr(BoardMergeStrategy),
  /** What the pull request merges with now: the card's own, its parent's, or the board default. */
  effectiveMergeStrategy: BoardMergeStrategy,
  /** low, normal, high or urgent. A group has none and reads normal. */
  priority: BoardCardPriority,
  brief: Schema.NullOr(Schema.String),
  /** Pass back as board_update_card's expectedBriefVersion to guard an edit. */
  briefVersion: TrimmedNonEmptyString,
  dependencies: Schema.Array(BoardCardContextDependency),
  /** The card's proposed plans, each with its full markdown body. */
  plans: Schema.Array(BoardPlanWithBody),
  /** The pull request the card tracks now, or null. */
  pullRequest: Schema.NullOr(BoardCardReadPullRequest),
  /** Pull requests of rounds the card has finished, oldest first. */
  pullRequestHistory: Schema.Array(
    Schema.Struct({ number: PositiveInt, state: BoardCardPullRequestState }),
  ),
  usage: BoardCardToolUsage.pipe(
    Schema.withDecodingDefault(Effect.succeed({ summary: null, rows: [] })),
  ),
  /** T3o: the card's measured steps (T3O-87): peaks across them; absent when none ran. */
  actuals: Schema.optionalKey(BoardCardActualsSummary),
});

const BoardCardListItem = Schema.Struct({
  cardId: BoardCardId,
  key: TrimmedNonEmptyString,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  stage: BoardStageId,
  blocked: Schema.Boolean,
  /** True for a card sitting in the archive rather than a column. Only ever
      true when the call passed `includeArchived`: archived cards are
      how you find the id to unarchive or delete. */
  archived: Schema.Boolean,
  /** low, normal, high or urgent. A group has none and reads normal. */
  priority: BoardCardPriority,
  /** The cards this one depends on, in order. */
  dependsOn: Schema.Array(Schema.Struct({ cardId: BoardCardId, key: TrimmedNonEmptyString })),
});

/** A project as an agent needs to identify it: the id to pass to
    board_create_card, plus the human-readable title and workspace root it sees
    in the app so it can map either one to the id. */
const BoardProjectListItem = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
});

// ── Card-scoped tools ──────────────────────────────────────────────────

/**
 * MCP needs `"type": "object"` on every `inputSchema`, and `Schema.Struct({})` serializes to an
 * `anyOf` with no top-level `type`. A record of `Never` serializes to
 * `{"type":"object","additionalProperties":false}`.
 */
const NoParameters = Schema.Record(Schema.String, Schema.Never);

const BoardGetCardContextTool = Tool.make("board_get_card_context", {
  description:
    "Pull everything you need to work on your card: its title, brief, stage, dependency states, the work assigned right now, prior work and its outcomes, proposed plans, its recent activity, the current todo list of every thread working on it, and what its threads have cost in total (board_get_card breaks that down by step). Activity is truncated to the most recent entries, so treat it as a tail, not the full history; the per-thread todo lists are how you pick up where you (or another thread on this card) left off. Call this first when you start work, and again whenever you need to re-orient. Your card is resolved from your thread; you never pass a card id. Fails if your thread is not linked to a card.",
  parameters: NoParameters,
  success: BoardCardContext,
  failure: BoardToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Get board card context")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, true);

const BoardCompleteStepTool = Tool.make("board_complete_step", {
  description:
    "Report that your work on this stage is finished. Planning with plan review on: the first succeeded call after your plan is posted is not recorded; it replies completed: false with the review's instructions instead, so run the review and call again. THIS IS THE COMPLETION CONTRACT: the board considers the work done ONLY when you call this. If you finish your work but never call it, the board cannot tell you apart from an agent that crashed, and your work will be treated as failed and retried. Call it exactly once, at the very end, with outcome 'succeeded' when the work is done, 'blocked' when you need something you cannot get yourself, or 'failed' when you could not complete it; include a summary (max 2 KiB) and optional structured payload (max 16 KiB serialised). Triage and adjudicate steps (triage@N, retriage@N, adjudicate@N, readjudicate@N) cannot complete 'blocked': triage fixes or rejects each finding with its reasoning, and the adjudicator rules on every finding (handing one to a human with the `escalated` verdict only where the board lets it). OMIT stepId: the board resolves the work you were assigned from your own thread. Pass one only if your prompt explicitly gave you a stepId (stages that run several steps, such as the code review loop, always do), and then pass exactly that string; any other value is rejected. A review-loop step (review@N, triage@N, adjudicate@N, retriage@N, readjudicate@N, sync@N) or the Build stage's step may only succeed with the exact payload its prompt asked for: a succeeded call with a missing or malformed one is REFUSED rather than recorded, so complete with outcome 'failed' instead when you cannot produce it. Never put the payload inside the summary: it is a separate argument, and a summary carrying serialised call markup is rejected. Retry-safe: a repeat call with the same stepId re-returns a recorded 'succeeded' outcome unchanged, UNLESS that record's payload is unreadable, in which case your call repairs it; after a 'failed' or 'blocked' report, a later call on the live step records your new outcome (that is how a recovered retry reports success). Your card is resolved from your thread.",
  parameters: Schema.Struct({
    /** Omitted means "the live step of my thread". Only a stage
        that runs several steps states one, and only then is it passed back. */
    stepId: Schema.optional(TrimmedNonEmptyString),
    outcome: BoardStepOutcome,
    summary: TrimmedNonEmptyString,
    /** Optional structured result, stored verbatim. */
    payload: Schema.optional(Schema.Unknown),
  }),
  success: Schema.Struct({
    stepId: TrimmedNonEmptyString,
    outcome: BoardStepOutcome,
    /** True when this stepId was already completed and the first outcome was
        returned unchanged (an idempotent retry). */
    alreadyCompleted: Schema.Boolean,
    /** False when plan review held the completion back (plan review):
        nothing was recorded, run the review in `planReview` and call again. */
    completed: Schema.optionalKey(Schema.Boolean),
    planReview: Schema.optionalKey(BoardPlanReviewToolResult),
    message: Schema.optionalKey(Schema.String),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Complete board work");

const BoardPlanReviewRoundTool = Tool.make("board_plan_review_round", {
  description:
    "Report your plan review's progress, during a plan review only. Call it with { round } before each review round (1 for the first), and with { finished: true } before you summarise, including when the review converges early. It returns the review's current policy: targetRounds (the round target now; the human can change it between rounds, so it overrides any round count in your instructions), continue (false means stop reviewing now: summarise and finish), unattended (true: ask the human nothing, decide every finding yourself and record unsure calls as unclear with board_record_decisions) and splitApprovedAfterReview. Refused when no plan review is running on your card. Your card is resolved from your thread.",
  parameters: Schema.Struct({
    /** The round you are about to run, 1-based. */
    round: Schema.optional(PositiveInt),
    /** The review is over: you are about to summarise. */
    finished: Schema.optional(Schema.Literal(true)),
  }),
  success: Schema.Struct({
    targetRounds: PositiveInt,
    continue: Schema.Boolean,
    unattended: Schema.Boolean,
    splitApprovedAfterReview: Schema.Boolean,
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Report a plan review round");

// ── Board-scoped tools (explicit target) ───────────────────────────────

const BoardListCardsTool = Tool.make("board_list_cards", {
  description:
    "List board cards, optionally filtered by project, stage, key, or a free-text match on the title. Use it to find a card id before creating a dependency or moving a card. Archived cards are left out unless you pass includeArchived, which is how you find the id of a card to unarchive or delete. Returns bounded summaries, each with the keys of the cards it depends on. Read one card in full with board_get_card, or your own with board_get_card_context.",
  parameters: Schema.Struct({
    projectId: Schema.optional(ProjectId),
    stage: Schema.optional(BoardStageId),
    key: Schema.optional(TrimmedNonEmptyString),
    text: Schema.optional(TrimmedNonEmptyString),
    includeArchived: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ cards: Schema.Array(BoardCardListItem) }),
  failure: BoardToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "List board cards")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, true);

const BoardGetCardTool = Tool.make("board_get_card", {
  description:
    "Read any card on the board by key (e.g. 'Z5-39') or id: its title, stage, labels, blocked and archived state, parent card, base branch, brief, dependencies (with keys, titles and whether each is met), its plans with their full bodies, its pull request (with linked: true when it was linked explicitly) plus the pull requests of earlier rounds, and its token usage and cost by step. Read-only. Check pullRequest here before finishing work that linked one. Use it before editing another card, so you change what is there rather than writing blind. It returns briefVersion: pass that back as board_update_card's expectedBriefVersion to have your edit rejected if someone changed the brief after you read it. For your own card's assigned work, history and thread to-do lists use board_get_card_context instead.",
  parameters: Schema.Struct({
    /** A card key such as `Z5-39` (case-insensitive) or a card id. */
    card: TrimmedNonEmptyString,
  }),
  success: BoardCardReadResult,
  failure: BoardToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Get board card")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, true);

const BoardListProjectsTool = Tool.make("board_list_projects", {
  description:
    "List the projects on this server: each project's id, title, and workspace root. Call this to find the projectId to pass to board_create_card: the id is a UUID, NOT the title or folder name shown in the app, so never guess it from a name. Returns every non-deleted project.",
  parameters: NoParameters,
  success: Schema.Struct({ projects: Schema.Array(BoardProjectListItem) }),
  failure: BoardToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "List projects")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, true);

/** Ignored: regrouping needs no approval. Still accepted so callers on older tool text don't break. */
const regroupApproved = Schema.optional(Schema.Boolean);

const BoardCreateCardTool = Tool.make("board_create_card", {
  description:
    "Create a new board card and return its allocated key. Use it to populate a board conversationally, e.g. one card per feature. Omit projectId to create the card in this thread's own project (the common case); pass one only to target a different project. A projectId is matched first as a project id, then leniently against a project's title or workspace-root folder name, so a name from the app usually resolves, but the id from board_list_projects is unambiguous. An unresolvable projectId is rejected with the live project list. A card may be created into ANY existing stage. Omit stage for Backlog, or, under a parent group that has already started, for Planning, which begins a planning run; pass stage 'backlog' to park a card there instead. CAUTION: creating into an auto-executing stage (e.g. Building) starts an unattended agent run immediately, with a worktree and a share of its worker's CPU, RAM and disk. Default to the early stages unless a human asked for mid-pipeline work; the build-onward dependency gate still applies. When you make a card for an existing pull request, pass pullRequest so the card tracks it (status, merge, settling) from the start: a url, or repository and number; it must be on the card's project repository, and a pull request the forge cannot find rejects the call before any card is made. NOT idempotent: a retried call creates a second card, so on a timeout list cards before retrying. Labels are named against the existing catalogue; an unknown label name is rejected with the live list rather than created, so create a new label with board_manage_labels first. dependsOn lists card ids this card waits on. parentCardId (a card key or id) creates the card inside that group. If that card is not a group yet, this turns it into one. A card already being built cannot become a group. Dependencies may cross groups; a dependency on a group is met when the whole group is done. A card cannot depend on a group it is inside, and a group cannot depend on a card inside it. mergeStrategy sets how this card's pull request merges (squash, merge or rebase); omit it to follow its group's strategy or the board default. An upstream-sync card must use merge, or the upstream ancestry is lost. priority (low, normal, high or urgent) decides which waiting card gets the next worker slot; set it only when the user directs it, and it defaults to normal. A brief that relies on a file outside the repository (a mock-up or capture in your scratchpad) must have it attached: this tool attaches nothing, so call board_attach_files for your own card; for another card, cite the file in a plan instead or ask its agent to attach it.",
  parameters: Schema.Struct({
    projectId: Schema.optional(ProjectId),
    title: TrimmedNonEmptyString,
    brief: Schema.optional(TrimmedNonEmptyString),
    /** Label NAMES against the catalogue; unknown names are rejected. */
    labels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    stage: Schema.optional(BoardStageId),
    dependsOn: Schema.optional(Schema.Array(BoardCardId)),
    /** Card key or id of the group to create the card inside. */
    parentCardId: Schema.optional(TrimmedNonEmptyString),
    approved: regroupApproved,
    /** A pull request on the project's repository for the card to track. */
    pullRequest: Schema.optional(BoardCardPullRequestTarget),
    mergeStrategy: Schema.optional(BoardMergeStrategy),
    priority: Schema.optional(BoardCardPriority),
  }),
  success: Schema.Struct({ cardId: BoardCardId, key: TrimmedNonEmptyString }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Create board card");

const BoardMoveCardTool = Tool.make("board_move_card", {
  description:
    "Move a card to another stage, into another group, or both. A stage move obeys the same rules a human drag obeys: a blocked card (unmet dependencies) cannot cross into the build stage or beyond, and you have no privileged path around that. Set override to move to a non-adjacent stage (e.g. dragging backwards). A group's stage follows its children, so moving a group only places it before Building, or starts it at Building. CAUTION: the server does not require a human sign-off on forward moves: moving a card into an auto-executing stage starts an unattended agent run (a worktree and a share of its worker's CPU, RAM and disk). Use this for board tidying and explicitly requested moves, not to advance your own work; leave forward transitions to a human unless one asked you to make them. The card may run on another machine: moving it backwards interrupts the agent working it there, and its dirty or unpushed work is kept by reclaim, or snapshotted when the card moves to Done. parentCardId (a card key or id, or null for the top level) moves the card into that group; pass afterCardId or beforeCardId to place it next to a card already there. With both, the regroup happens first and stays if the stage move is then refused. Moving a card into a group gives it that group's Automation toggles wherever it does not set its own. Columns order cards by priority first, so a card always shows within its own priority level: name an afterCardId or beforeCardId of the same priority, since an anchor at another level does not place it next to that card. resolveStuckReview settles a card whose code review is stuck, as a human's Fix it / Reviewer is wrong does, and starts its next review round (dismiss is how to let disputed findings through); use it only when a human asked, and never with toStage or parentCardId.",
  parameters: Schema.Struct({
    cardId: BoardCardId,
    toStage: Schema.optional(BoardStageId),
    override: Schema.optional(Schema.Boolean),
    /** Card key or id of the destination group; null moves to the top level. */
    parentCardId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    afterCardId: Schema.optional(TrimmedNonEmptyString),
    beforeCardId: Schema.optional(TrimmedNonEmptyString),
    approved: regroupApproved,
    /** T3o: rule on a stuck code review: fix (the adjudicator's side) or dismiss (triage's). */
    resolveStuckReview: Schema.optional(
      Schema.Struct({
        ruling: BoardReviewCarryRuling,
        note: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
      }),
    ),
  }),
  success: Schema.Struct({
    cardId: BoardCardId,
    stage: BoardStageId,
    /** The review round a resolveStuckReview ruling started. */
    reviewRound: Schema.optional(Schema.Number),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Move board card");

const BoardUpdateCardTool = Tool.make("board_update_card", {
  description:
    "Update a card's title, brief, labels, dependencies, external reference, or linked pull request. cardId takes the card's key (e.g. 'Z5-39') or id. Only the fields you pass change. REPLACING fields overwrite the whole value: title; brief (pass null to clear); labels (the whole label set, named against the catalogue; unknown names are rejected, so create a new label with board_manage_labels first); dependsOn (the whole dependency set); externalRef (null clears; rejected when another live card already tracks the same system and id); pullRequest links a pull request to the card so it tracks its status, merge and settling just as if the card's own branch had opened it (a url, or repository and number, on the card's project repository, checked with the forge first). Use it to link a pull request to ANY card, not only your own, instead of setting externalRef. Linking the pull request the card already has changes nothing; pullRequest null removes an explicit link only, and a pull request found on the card's own branch reappears on the next refresh. ADDING fields keep what is there: briefAppend adds text to the end of the brief; briefSection replaces only the section under one markdown heading (e.g. '## Notes from Z5-34'), or adds it at the end if that heading is not there yet, so repeating the same call does not duplicate it (the section is closed by a '<!-- end <heading> -->' line; leave that line in place); addDependsOn and removeDependsOn add or remove single dependencies by key or id, leaving the rest alone (removing one that is not there does nothing); addLabels and removeLabels add or remove single labels by name, leaving the rest alone (adding one the card has, or removing one it does not, does nothing; a name that is no label at all is rejected; a deleted label can be removed but not added; a name in both is rejected). These are applied to the card as it is when your update lands, so prefer them to read-change-replace: they never overwrite an edit made before yours lands. They do not stop a later whole-brief replace (for example a person saving the brief in the board UI) from overwriting yours. Pass at most one of brief, briefAppend and briefSection, not dependsOn together with addDependsOn/removeDependsOn, and not labels together with addLabels/removeLabels. expectedBriefVersion (from board_get_card or board_get_card_context) makes any brief change fail if the brief changed since you read it; re-read and reapply when that happens. Any dependency change is rejected if it would form a cycle. Dependencies may cross groups; a dependency on a group is met when the whole group is done. A card cannot depend on a group it is inside, and a group cannot depend on a card inside it. planReview turns the card's adversarial plan review on or off, sets its rounds (1-20) and whether it runs unattended (unattended: true, like Auto-plan); null follows the Settings default. A rounds change during a review moves its target, which the planning agent reads at its next round; turning it off stops a running review. Turned on after the plan is posted, the review waits for a human to start it. mergeStrategy sets how this card's pull request merges (squash, merge or rebase), and null returns it to its group's strategy or the board default. An upstream-sync card must use merge, or the upstream ancestry is lost. priority (low, normal, high or urgent) decides which waiting card gets the next worker slot; set it only when the user directs it; a group has no priority, so it is rejected there. size sets the card's size per dimension ({ cpu, ram, disk }, each S, M, L or XL), recorded as your edit beside the planner's suggestion; null drops the edit, back to the planner's. A card already placed keeps the size it was granted until it is placed again. Pinning a card to a worker and starting a card over its worker's capacity are for humans only: no tool does either. park parks the card in the Later or Someday/Maybe list ({ list: 'later' | 'someday', until? }): it stops where it stands, keeping its stage, thread, worktree and pull request, and nothing runs or advances until it is promoted; until (an ISO time) keeps it out of reviews until then, when it returns to Later. park null promotes a parked card, resuming its step where it stopped. Park only when a human asks; it is refused on a card being eliminated and on a group or split parent with live child cards (park the children instead). A brief that relies on a file outside the repository (a mock-up or capture in your scratchpad) must have it attached: this tool attaches nothing, so call board_attach_files for your own card; for another card, cite the file in a plan instead or ask its agent to attach it.",
  parameters: Schema.Struct({
    /** Card key or id. */
    cardId: TrimmedNonEmptyString,
    title: Schema.optional(TrimmedNonEmptyString),
    brief: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    briefAppend: Schema.optional(TrimmedNonEmptyString),
    briefSection: Schema.optional(BoardBriefSectionEdit),
    expectedBriefVersion: Schema.optional(TrimmedNonEmptyString),
    labels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    dependsOn: Schema.optional(Schema.Array(BoardCardId)),
    /** T3o: the card's size per dimension, as the agent's edit (T3O-86); null drops it. */
    size: Schema.optional(Schema.NullOr(BoardCardSize)),
    /** Card keys or ids. */
    addDependsOn: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    /** Card keys or ids. */
    removeDependsOn: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    /** Label names to add; unknown or deleted names are rejected. */
    addLabels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    /** Label names to remove; names the card does not carry are no-ops. */
    removeLabels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    externalRef: Schema.optional(Schema.NullOr(BoardCardExternalRef)),
    pullRequest: Schema.optional(Schema.NullOr(BoardCardPullRequestTarget)),
    mergeStrategy: Schema.optional(Schema.NullOr(BoardMergeStrategy)),
    priority: Schema.optional(BoardCardPriority),
    /** Plan review: { enabled, rounds 1-20 }, or null for the Settings default. */
    planReview: Schema.optional(Schema.NullOr(BoardCardPlanReview)),
    /** T3o: park in Later or Someday/Maybe, optionally until a date; null promotes (T3O-160). */
    park: Schema.optional(
      Schema.NullOr(Schema.Struct({ list: BoardParkList, until: Schema.optional(IsoDateTime) })),
    ),
  }),
  success: Schema.Struct({ cardId: BoardCardId }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Update board card");

/**
 * What the three lifecycle writes return: the card's KEY alongside its id.
 * These tools take a target the agent looked up, and a destructive
 * confirmation that reads "deleted card-4f3a…" tells a human nothing — the key
 * is what the board, the branch names and the agent's own prose call the card.
 */
const BoardCardWriteResult = Schema.Struct({
  cardId: BoardCardId,
  key: TrimmedNonEmptyString,
});

const BoardArchiveCardTool = Tool.make("board_archive_card", {
  description:
    "Archive a card: the reversible way to take it off the board. The card, its threads, its history and its dependency edges all survive; it leaves the columns, stops gating the cards that depend on it, and is still readable in the archive. Use it for cards that are done with, duplicated, or no longer wanted. Rejected on a card that is already archived, on a card whose plan cards are still unfinished (finish or archive those first), and on YOUR OWN card (archiving reclaims the worktree you are running in and unarchiving does not bring it back), so ask a human to do it from the app. Allowed on a card ANOTHER agent is working on (it is the softer route board_delete_card points at), but it is not free there: the in-flight step is settled as abandoned, so that agent's turn is orphaned, and the card's checkout is reclaimed unless it holds uncommitted or unpushed work. Wait for the step to settle if you are only tidying. The card may run on another machine, where archiving interrupts the agent working it; its dirty or unpushed work is kept by reclaim. Reverse it with board_unarchive_card; use board_delete_card only when nothing should survive. ARCHIVING A WHOLE GROUP: pass confirmCardKey (the group's own key) to archive the group and every card inside it, Deferred ones included, for good: every thread stops, every pull request closes, and every worktree and branch is deleted, remote copies included. Unarchiving brings back the cards, plans and history, never the branch work. Describe exactly that to the user, get their explicit confirmation, and only then pass approved: true. The server refuses without it, and refuses a whole-group archive from another worker when a card inside runs elsewhere; archiving each child card separately is allowed.",
  parameters: Schema.Struct({
    cardId: BoardCardId,
    /** The group's own key, to archive its whole subtree and discard its work. */
    confirmCardKey: Schema.optional(TrimmedNonEmptyString),
    approved: Schema.optional(Schema.Boolean),
  }),
  success: BoardCardWriteResult,
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Archive board card");

const BoardUnarchiveCardTool = Tool.make("board_unarchive_card", {
  description:
    "Restore an archived card to its stage's column, re-arming the dependency edges pointing at it. Rejected on a card that is not archived. Find archived cards with board_list_cards.",
  parameters: Schema.Struct({ cardId: BoardCardId }),
  success: BoardCardWriteResult,
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Unarchive board card");

// T3o: Refresh accounts for agents (T3O-140).
const BoardRefreshWorkerAccountsTool = Tool.make("board_refresh_worker_accounts", {
  description:
    "Re-check one worker's provider accounts and usage now. Use it when a provider on a worker was signed in again, or the account or quota the board shows for it looks stale. workerId takes a worker's id or label; 'local' or the board server's own label is the board server. Answers each enabled provider's account and quota as the worker now reads them. Refused for an offline worker or one that needs a T3o update.",
  parameters: Schema.Struct({ workerId: TrimmedNonEmptyString }),
  success: Schema.Array(BoardWorkerProviderCapacity),
  failure: BoardToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Refresh worker accounts")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Idempotent, true);

const BoardDeleteCardTool = Tool.make("board_delete_card", {
  description:
    "Delete a card outright. IRREVERSIBLE and not what you want in most cases: the card leaves the board entirely, its rows are purged from every board table, the threads linked to it are deleted with their whole conversation, and its worktree and board/* branches are reclaimed, and unmerged work on that branch is gone. Its key is never re-issued. Prefer board_archive_card, which is reversible and keeps all of that; delete only when a human asked for a card and its history to be destroyed, or for a card created in error. Rejected on a card whose plan cards still exist (delete those first), on a card with WORK IN FLIGHT (a step that has not settled means an agent is inside that worktree, so archive it or wait instead), and on YOUR OWN card (deleting the card you are working on would delete this thread and the worktree you are running in, so ask a human to do it from the app).",
  parameters: Schema.Struct({ cardId: BoardCardId }),
  success: BoardCardWriteResult,
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Delete board card");

// ── Grouping tools ────────────────────────────────────────────

const BoardRegroupResult = Schema.Struct({
  cardIds: Schema.Array(BoardCardId),
  /** Where the cards now sit: a group's key, or null for the top level. */
  parentKey: Schema.NullOr(TrimmedNonEmptyString),
});

const BoardIndentCardsTool = Tool.make("board_indent_cards", {
  description:
    "Indent cards one level: they move inside the card just above them, which becomes a group if it is not one yet. The cards must share a parent. A card already being built cannot become a group. Grouping alone never touches git.",
  parameters: Schema.Struct({
    /** Card keys or ids, all under the same parent. */
    cardIds: Schema.Array(TrimmedNonEmptyString),
    approved: regroupApproved,
  }),
  success: BoardRegroupResult,
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Indent board cards");

const BoardOutdentCardsTool = Tool.make("board_outdent_cards", {
  description:
    "Outdent cards one level: they move out of their group to sit directly after it. The cards must share a parent. A group left with no cards becomes an ordinary card again, no further on than Sprint.",
  parameters: Schema.Struct({
    /** Card keys or ids, all under the same parent. */
    cardIds: Schema.Array(TrimmedNonEmptyString),
    approved: regroupApproved,
  }),
  success: BoardRegroupResult,
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Outdent board cards");

const BoardGroupCardsTool = Tool.make("board_group_cards", {
  description:
    "Put cards into a new group titled title, created beside them under their shared parent. The cards must share a parent. Returns the new group's key.",
  parameters: Schema.Struct({
    /** Card keys or ids, all under the same parent. */
    cardIds: Schema.Array(TrimmedNonEmptyString),
    title: TrimmedNonEmptyString,
    approved: regroupApproved,
  }),
  success: Schema.Struct({
    groupCardId: BoardCardId,
    groupKey: TrimmedNonEmptyString,
    cardIds: Schema.Array(BoardCardId),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Group board cards");

const BoardNewPhaseTool = Tool.make("board_new_phase", {
  description:
    "Start the next phase of a group: its deferred cards (cardIds, each one in the group's Deferred column) move into a new group titled title, created next to the group under the same parent, and land in that new group's Backlog. Use it when the deferred work of a group is to be planned and built as its own round. Returns the new group's key.",
  parameters: Schema.Struct({
    /** Card key or id of the group whose deferred cards move. */
    groupCardId: TrimmedNonEmptyString,
    /** Card keys or ids of the deferred cards to move. */
    cardIds: Schema.Array(TrimmedNonEmptyString),
    title: TrimmedNonEmptyString,
    approved: regroupApproved,
  }),
  success: Schema.Struct({
    groupCardId: BoardCardId,
    groupKey: TrimmedNonEmptyString,
    cardIds: Schema.Array(BoardCardId),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Start a group's next phase");

const BoardShareParentTool = Tool.make("board_share_parent", {
  description:
    "Give a card that is already being built some sibling cards: a new group titled title is created where that card sits, and the card and cardIds all move into it, side by side. Use it when someone wants cards under a card whose work has started; a started card cannot become a group itself. The started card keeps its branch and where it merges. Returns the new group's key.",
  parameters: Schema.Struct({
    /** Card key or id of the started card. */
    cardId: TrimmedNonEmptyString,
    /** Card keys or ids to put beside it. */
    cardIds: Schema.Array(TrimmedNonEmptyString),
    title: TrimmedNonEmptyString,
    approved: regroupApproved,
  }),
  success: Schema.Struct({
    groupCardId: BoardCardId,
    groupKey: TrimmedNonEmptyString,
    cardIds: Schema.Array(BoardCardId),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Share a parent with a started card");

const BoardCancelCardWorkTool = Tool.make("board_cancel_card_work", {
  description:
    "Cancel a started card's work so it can become a group, then optionally move cardIds into it. DESTRUCTIVE: the card's threads stop, its pull request closes, and its branch, with every commit on it, is deleted once its worktree is reclaimed (work that exists nowhere else keeps the worktree until a human removes it). The card becomes an empty group no further on than Sprint. confirmCardKey must be the card's own key. Rejected on YOUR OWN card. Prefer board_share_parent, which keeps the work. Describe what is lost to the user, get their explicit confirmation, and only then pass approved: true. The server refuses without it.",
  parameters: Schema.Struct({
    /** Card key or id of the started card. */
    cardId: TrimmedNonEmptyString,
    confirmCardKey: TrimmedNonEmptyString,
    /** Card keys or ids to move into it once it is a group. */
    cardIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    approved: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    cardId: BoardCardId,
    key: TrimmedNonEmptyString,
    cardIds: Schema.Array(BoardCardId),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Cancel a card's work and make it a group");

const BoardSetGroupSettingsTool = Tool.make("board_set_group_settings", {
  description:
    "Change a group's settings, which every child that does not set its own value inherits. target 'own' gives the group its own integration branch, which its children merge into and which is reviewed and merged to its own target once they are all done; 'inherit' passes the children through to wherever the group itself lands. Switching to 'own' turns autoMerge on and switching to 'inherit' turns it off, unless you pass autoMerge too. target is locked while any card inside has started building. autoBuild: ready children with their dependencies met start themselves; turning it off never stops a running child. autoMerge: children merge themselves, into the group's branch or wherever they land. autoPlan: children are planned by the agent without questions. autoSignOff: a child's finished planning is approved without a human, a single plan or a split; without it the plan waits for approval. Only the fields you pass change, and they apply at once to inheriting children already under way. Turning autoPlan, autoSignOff, autoBuild or autoMerge on stands in for a human approving and starting work for every card inside, so it needs a human: confirm with the user, then pass approved: true. Switching target to 'own' turns autoMerge on too unless you pass autoMerge: false. The server refuses without approved, and refuses an unattended run. Every other change (switching to 'inherit', turning a toggle off) needs no approval.",
  parameters: Schema.Struct({
    /** Card key or id of the group. */
    cardId: TrimmedNonEmptyString,
    target: Schema.optional(BoardCardGroupTarget),
    autoBuild: Schema.optional(Schema.Boolean),
    autoMerge: Schema.optional(Schema.Boolean),
    autoPlan: Schema.optional(Schema.Boolean),
    autoSignOff: Schema.optional(Schema.Boolean),
    /** True only once a human confirmed turning an Automation flag on. */
    approved: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ cardId: BoardCardId, key: TrimmedNonEmptyString }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Set board group settings");

// ── Label tools ───────────────────────────────────────────────

/** One catalogue entry as an agent sees it: addressed by name, never by id. */
const BoardManagedLabel = Schema.Struct({
  name: BoardLabelName,
  colour: BoardLabelColour,
  /** True for a tombstoned label (only listed with includeDeleted). */
  deleted: Schema.Boolean,
  /** Non-archived cards carrying the label. */
  cardCount: Schema.Number,
});

const BoardManageLabelsTool = Tool.make("board_manage_labels", {
  description:
    "List and manage the board's label catalogue. Labels are board-wide, shared by every project, and named case-insensitively: no two live labels share a name. action 'list' returns the catalogue (pass includeDeleted to see deleted labels too). action 'create' adds a label called name, with colour as a 6-digit hex such as '#3b82f6' or omitted to have one picked for you. To tag a card, create the label first if it does not exist, then pass it to board_update_card's addLabels. action 'update' renames a live label (newName) and/or recolours it (colour); a deleted label cannot be updated, so restore it first. action 'delete' retires a label: it leaves the catalogue, cards that carry it keep it shown muted, and it can be restored. Delete is refused while any non-archived card carries the label, naming those cards; pass force: true only when you mean to retire it from them too. action 'restore' brings a deleted label back, and is refused if a live label now has its name; prefer restore over creating a deleted name again. Every action returns labels: the whole catalogue for list, or the one label it touched, each with its colour and how many non-archived cards carry it. Every action, list included, is a board write: it needs your thread's live run and a client allowed to write.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "create", "update", "delete", "restore"]),
    /** The label to create, update, delete or restore. Required except for list. */
    name: Schema.optional(BoardLabelName),
    /** update only: the new name. */
    newName: Schema.optional(BoardLabelName),
    /** create or update: a 6-digit hex colour. */
    colour: Schema.optional(BoardLabelColour),
    /** delete only: delete even while non-archived cards carry the label. */
    force: Schema.optional(Schema.Boolean),
    /** list only: include deleted labels. */
    includeDeleted: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ labels: Schema.Array(BoardManagedLabel) }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Manage board labels");

// ── Plan tools ─────────────────────────────────────────────────────────

const BoardProposePlansTool = Tool.make("board_propose_plans", {
  // The description leads with the split's consequence so a single plan reads as the norm.
  description:
    "Record your card's plan (the planning output). Pass ONE plan in almost every case: the array is how a card is SPLIT, and two or more plans each become a child card with its own branch, build and review, behind an approval gate that blocks the card until the split is approved. Split only for a large feature worth building and reviewing in separate pieces, or where building parts concurrently buys a real speed-up, and then splitRationale is required and is shown to the human at the gate. Each plan has a key (a short unique slug), a title, a summary, a dependsOn list referencing other plans' keys (only meaningful in a split), and a markdown body. In a split, mark each plan planned: true when its body is a full implementation plan, so its child lands in Ready to be built, or planned: false when its body is a brief that still needs its own planning, so its child lands in Backlog, or in Planning when its group's Auto-plan is on. A split also recommends the group's settings, which the human sees pre-set at the gate and can change: recommendedAutoBuild (children start themselves once their dependencies are met) and recommendedMergeTarget ('own' cuts the group its own integration branch with one final review; 'inherit' merges each child wherever this card itself merges). Every child fully planned: recommend autoBuild true and 'own'. An epic breakdown whose children still need planning: recommend autoBuild false and 'inherit', with those children planned: false. If your card already sits inside a group that has its own branch (its base branch is an integration branch such as board/<KEY>), prefer 'inherit'. Omitted recommendations fall back to these rules. Approval creates the children. It is a human's unless the card's Auto sign-off is on, which approves the split with the card's own Automation toggles as the group's settings and your recommended merge target (a group with Auto-build on also gets Auto-merge children on, so its children merge on their own), so split only when the work clearly warrants it. Validated on ingest (unique keys, known dependency references, and no cycles) and rejected naming the offending edge. Proposing again replaces the card's whole plan set. To change part of a plan's body, use board_edit_plan instead of re-proposing. When plan review is on for the card, the first proposal returns planReview with the review's instructions: follow them before completing. Give each plan a size: { cpu, ram, disk }, each S, M, L or XL (0.75, 1, 1.25 or 1.5 times the project's baseline reservation; omitted is M), and its reason in sizeReason, and record that reason in the decision log too. Size what the build needs: XL CPU for a heavy compile or test suite, S for docs or small edits. A size too big for the card's worker is still accepted but comes back in sizeWarnings, naming the dimension and the largest size that fits. Files the plan cites by absolute path in your scratchpad or temp dir are attached to the card automatically and listed in a generated Attached files footer (the footer cannot be edited); read fileWarnings in the result for cited files the builder will NOT get, and act on each. Your card is resolved from your thread.",
  parameters: Schema.Struct({
    plans: Schema.Array(BoardProposedPlanInput),
    /** Required once `plans` holds two or more (enforced by the decider, which
        also nulls it below two). Omitted is the single-plan case. */
    splitRationale: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    /** A split's recommended group settings; ignored below two plans. */
    recommendedAutoBuild: Schema.optional(Schema.Boolean),
    recommendedMergeTarget: Schema.optional(BoardCardGroupTarget),
  }),
  success: Schema.Struct({
    planIds: Schema.Array(BoardPlan.fields.planId),
    /** T3o: a size too big for the card's worker, per dimension (T3O-86). */
    sizeWarnings: Schema.optionalKey(Schema.Array(Schema.String)),
    /** Plan review started by this proposal (plan review). */
    planReview: Schema.optionalKey(BoardPlanReviewToolResult),
    ...planFileResultFields,
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Propose board plans");

/** T3o: set when a call on a split parent's plan was forwarded to the child cut from it (T3O-156). */
const forwardedPlanFields = {
  /** The key of the child card the plan id now stands for. */
  forwardedTo: Schema.optional(Schema.String),
  target: Schema.optional(Schema.Literals(["plan", "brief"])),
  /** Whether the child's running agent was sent the change. */
  notified: Schema.optional(Schema.Boolean),
  /** Plan target only: whether the child's brief, still the old plan text, was updated too. */
  briefSynced: Schema.optional(Schema.Boolean),
  /** Where the change landed and who still needs telling; relay it to the user. */
  notice: Schema.optional(Schema.String),
};

const BoardGetPlanTool = Tool.make("board_get_plan", {
  description:
    "Read one plan of your card, or of a group your card sits in, with its metadata and full markdown body, by plan id (from board_get_card_context or board_propose_plans). After a split, a plan id reads the current text of the child card made from it (its plan, or its brief while it still needs planning), with forwardedTo naming that card; edit by the same id. Your card is resolved from your thread; a plan belonging to any other card is not returned.",
  parameters: Schema.Struct({
    planId: BoardPlan.fields.planId,
  }),
  success: Schema.Struct({
    plan: BoardPlan,
    body: Schema.String,
    ...forwardedPlanFields,
  }),
  failure: BoardToolFailure,
  dependencies,
})
  .annotate(Tool.Title, "Get board plan")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Idempotent, true);

const BoardWritePlanTool = Tool.make("board_write_plan", {
  description:
    "Replace the whole body of one of your card's plans. Prefer board_edit_plan to change part of it. After a split, a plan id stands for the child card made from it: reads and edits go to that card's plan (or its brief, while it still needs planning), the change is sent to its running agent, and the result's notice says where the change landed. Refused once that card has finished building, has split again, or is mid-way through proposing its own split. Re-proposing the plans stays refused after a split. A whole-body write cannot replace a child's brief; use board_edit_plan for that. Files the plan cites by absolute path in your scratchpad or temp dir are attached to the card automatically and listed in a generated Attached files footer (the footer cannot be edited); read fileWarnings in the result for cited files the builder will NOT get, and act on each. Your card is resolved from your thread.",
  parameters: Schema.Struct({
    planId: BoardPlan.fields.planId,
    body: Schema.String,
  }),
  success: Schema.Struct({
    planId: BoardPlan.fields.planId,
    ...planFileResultFields,
    ...forwardedPlanFields,
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Write board plan");

const BoardPlanEditInput = Schema.Struct({
  old_text: Schema.optional(Schema.String),
  section: Schema.optional(Schema.String),
  new_text: Schema.String,
  replace_all: Schema.optional(Schema.Boolean),
});

const BoardEditPlanTool = Tool.make("board_edit_plan", {
  // One flat edit struct, not a union: the JSON codec drops undeclared keys, so
  // a union would silently misread an edit that mixes both kinds.
  description:
    "Patch one of your card's plans without resending it. This is the normal way to revise a plan you have proposed: prefer it over board_write_plan, and do not re-propose just because a body changed. Each edit sets exactly one of old_text or section. A text edit, { old_text, new_text, replace_all? }: old_text must appear exactly once unless replace_all is set (best for small fixes). A section edit, { section, new_text }: section is a markdown heading line exactly as written (e.g. \"## Rollout\"), and everything from that heading up to the next heading of the same or higher level is replaced by new_text. Unlike board_update_card's briefSection, new_text INCLUDES the heading line, so it must start with a heading line; you can rename the section or delete it with \"\", and a heading that isn't there is an error, not an append. Section edits are best for rewriting a large block; a top-level \"# Title\" section spans the whole plan. To add a section, use a text edit that puts it in front of the following heading line. Edits apply in order and all-or-nothing, and a failure names the edit and why. Returns the new body's length. After a split, a plan id stands for the child card made from it: reads and edits go to that card's plan (or its brief, while it still needs planning), the change is sent to its running agent, and the result's notice says where the change landed. Refused once that card has finished building, has split again, or is mid-way through proposing its own split. Re-proposing the plans stays refused after a split. Put all of one change's edits in ONE call, because each forwarded call messages that agent. Files the plan cites by absolute path in your scratchpad or temp dir are attached to the card automatically and listed in a generated Attached files footer (the footer cannot be edited); read fileWarnings in the result for cited files the builder will NOT get, and act on each. Pass edits: [] to only rescan and re-attach the cited files, for example after a fileWarnings retry. Your card is resolved from your thread.",
  parameters: Schema.Struct({
    planId: BoardPlan.fields.planId,
    /** T3o: empty rescans the plan's cited files and re-attaches them (T3O-138). */
    edits: Schema.Array(BoardPlanEditInput),
  }),
  success: Schema.Struct({
    planId: BoardPlan.fields.planId,
    length: Schema.Number,
    ...planFileResultFields,
    ...forwardedPlanFields,
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Edit board plan");

const BoardAttachFilesTool = Tool.make("board_attach_files", {
  description:
    "Attach files to your own card so every later agent on it (builders and reviewers, on any machine) can read them from board_get_card_context attachments. Use it for a file a brief or plan relies on that lives outside the repository, such as a mock-up, capture or data file in your scratchpad. paths are absolute paths (or ~/ paths) on the machine you run on, 1 to 20 per call. Only your own regular files and directories under the temp folders (os.tmpdir(), $TMPDIR, /tmp, /var/tmp) or the chat attachments folder can be shared; anything else is refused, so copy it into your scratchpad first and attach the copy. A directory is attached as one <dirname>.tar.gz (at most 200 files); each item is limited to 20 MiB, and a card holds at most 20 attachments. Attaching a path again is a no-op when the file is unchanged and replaces the earlier copy when it changed. Plan tools already attach the temp files a plan cites, so call this for briefs or to retry. Returns attached (each name and sourcePath) and refused (each path, reason and what to do). Your card is resolved from your thread.",
  parameters: Schema.Struct({
    paths: Schema.Array(Schema.String).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  }),
  success: Schema.Struct({
    attached: Schema.Array(BoardAttachedFile),
    refused: Schema.Array(
      Schema.Struct({ path: Schema.String, reason: Schema.String, message: Schema.String }),
    ),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Attach files to your card");

const BoardRecordDecisionsTool = Tool.make("board_record_decisions", {
  description:
    "Record the decisions a planning session or a code review ruling made on your card's decision log, in one batch. Record a decision for every planning session, attended or automatic, before you call board_propose_plans: what was asked, what was decided, a one-line reason, and who decided (agent when you made the call, human when the user answered). Flag a call you were not sure about as unclear, so a human reviews it, and a call that shapes the work as important; everything else is normal. The log is shown on the card's Summary pane and handed to the planning agents of any child cards. Your card is resolved from your thread.",
  parameters: Schema.Struct({
    decisions: Schema.Array(BoardCardDecisionInput).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(BOARD_DECISIONS_PER_CALL_MAX),
    ),
  }),
  success: Schema.Struct({ recorded: Schema.Number }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Record planning and review decisions");

const BoardAutomationToggleState = Schema.Struct({
  /** What the board acts on. */
  value: Schema.Boolean,
  /** `own`: set on this card. `inherited`: from its group. `board`: board-wide
      auto-merge. null: off by default. */
  source: Schema.NullOr(Schema.Literals(["own", "inherited", "board"])),
  locked: Schema.Boolean,
  lockReason: Schema.NullOr(Schema.String),
});

const BoardSetAutomationTool = Tool.make("board_set_automation", {
  description:
    "Turn a card's Automation toggles on or off. Each toggle automates one gate. autoPlan: its planning agent stops asking questions and decides everything itself. autoSignOff: when planning finishes, whoever planned, the plan (or a proposed split) is approved without the user; without it the plan waits for the user's approval. autoBuild: an approved plan starts building by itself once its dependencies are done; it never approves a plan. autoMerge: the card merges itself once it reaches Ready for merge. Each takes true, false, or null to inherit from the card's group again; only the fields you pass change. Turning a toggle on stands in for a human approving and starting work, so do it only when the user explicitly asks for that card: confirm with them, then pass approved: true. A null that picks up a group's on counts as turning it on. The server refuses without approved, and refuses an unattended run. Never turn on your own card's toggles. Turning a toggle on after its stage has passed is refused with the reason; turning one off is always accepted. The change takes effect in the background, so the result is the card's resolved toggles, not what the board then did. For a group's own settings use board_set_group_settings.",
  parameters: Schema.Struct({
    /** Card key or id. */
    cardId: TrimmedNonEmptyString,
    autoPlan: Schema.optional(Schema.NullOr(Schema.Boolean)),
    autoSignOff: Schema.optional(Schema.NullOr(Schema.Boolean)),
    autoBuild: Schema.optional(Schema.NullOr(Schema.Boolean)),
    autoMerge: Schema.optional(Schema.NullOr(Schema.Boolean)),
    approved: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    cardId: BoardCardId,
    key: TrimmedNonEmptyString,
    autoPlan: BoardAutomationToggleState,
    autoSignOff: BoardAutomationToggleState,
    autoBuild: BoardAutomationToggleState,
    autoMerge: BoardAutomationToggleState,
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Set a board card's automation");

/** T3o (T3O-155): an agent's restart of a card's CI. */
const BoardRestartCiTool = Tool.make("board_restart_ci", {
  description:
    "Re-run the board's CI for a card from the top, replacing any pass that is queued, running or being fixed. cardId defaults to your own card. Call it only once your edits are finished: a failing re-run can start a CI fix agent in the same worktree. Commit your fix to the card's branch first, and push it when the project's CI checks the pull request on the forge. When a person asked you to restart or rerun CI, pass freshAttempts: true; it starts with fresh fix attempts, like their Retry CI button. When you restart on your own initiative, leave it out and the fix attempts already used are kept. When a person asks you to rerun CI, do it; never tell them you can't. Refused when the card isn't in CI, has passed, or has CI switched off. A CI agent step reports its verdict with board_complete_step instead, and a CI fix step finishes with board_complete_step, which re-runs CI. Skipping CI and sending a card back stay with humans. This restarts the board's CI; ci_rerun only re-runs a forge's checks.",
  parameters: Schema.Struct({
    /** Card key or id; your own card when omitted. */
    cardId: Schema.optional(TrimmedNonEmptyString),
    freshAttempts: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    cardId: BoardCardId,
    key: TrimmedNonEmptyString,
    outcome: Schema.Literals(["restarted", "held", "waiting-for-room"]),
    /** A pass was still going, and the new one replaced it. */
    replaced: Schema.Boolean,
    /** Whether the new pass started with fresh fix attempts. */
    freshAttempts: Schema.Boolean,
    detail: Schema.optional(Schema.String),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Restart a board card's CI");

/** T3o (T3O-158): an agent snoozes, brings back or acknowledges an operator inbox item. */
const BoardInboxActTool = Tool.make("board_inbox_act", {
  description:
    "Triage one item in the operator's inbox, the list of everything on the board waiting on a person. Call it only when a person asks you to snooze, bring back or acknowledge an inbox item. itemKey is the item's key: card:<cardId>:<type>:<stageId>, where type is question, approval, plan, sign-off, failed, stalled or info and stageId is the card's current stage; a card key such as T3O-12 works in place of cardId. snooze hides the item until `until` (an ISO date-time in the future); the agent waiting on it stays blocked, and the item comes back on its own then. unsnooze brings a snoozed item back now. acknowledge clears an info item (a card that reached Done) from the inbox; the card itself is unchanged. Refused when the card has moved to another stage since, which is the item already gone. This never answers the item: answer a question or approval in its thread, and use the card tools for moves.",
  parameters: Schema.Struct({
    itemKey: TrimmedNonEmptyString,
    action: Schema.Literals(["snooze", "unsnooze", "acknowledge"]),
    /** ISO date-time; required for snooze. */
    until: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    itemKey: TrimmedNonEmptyString,
    key: TrimmedNonEmptyString,
    action: Schema.Literals(["snooze", "unsnooze", "acknowledge"]),
    until: Schema.optional(Schema.String),
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Triage an operator inbox item");

// T3o (T3O-161): the operator inbox for agents, and the operator's focus cards.
const BoardInboxListItem = Schema.Struct({
  itemKey: TrimmedNonEmptyString,
  key: TrimmedNonEmptyString,
  title: Schema.String,
  type: Schema.String,
  stage: Schema.String,
  priority: Schema.String,
  focus: Schema.Boolean,
  waitingSince: Schema.NullOr(Schema.String),
  detail: Schema.String,
});

const BoardInboxListTool = Tool.make("board_inbox_list", {
  description:
    "Read the operator's inbox: the cards waiting on a person right now, most pressing first (urgent, then the person's focus cards, then the rest), as a person sees it. Read-only. Use it when a person asks what needs them, what to deal with next, or what is stuck. Each item names its card key, its type (question, approval, plan, sign-off, failed, stalled or info) and how long it has waited. Snoozed items are left out and counted. Plain threads without a card are not listed. To act on an item, answer it in its thread or use the card tools; board_inbox_act snoozes or acknowledges one.",
  parameters: Schema.Struct({
    /** At most this many items; all of them when absent. */
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  success: Schema.Struct({
    items: Schema.Array(BoardInboxListItem),
    total: Schema.Int,
    snoozed: Schema.Int,
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "List the operator inbox");

const BoardSetFocusTool = Tool.make("board_set_focus", {
  description:
    "Make a card one of the person's focus cards, or stop focusing it. Call it only when a person asks you to focus on, prioritise for themselves, or unfocus a card. A focus card's inbox items sit at the top of the person's inbox, below urgent ones, and the person can choose to hear only about focus cards. Focus is shared by everyone on the board and ends on its own when the card reaches Done or is archived. It does not change the card's priority or start any work. card is a card key such as T3O-12, or a card id; focus is true to set it and false to clear it.",
  parameters: Schema.Struct({
    card: TrimmedNonEmptyString,
    focus: Schema.Boolean,
  }),
  success: Schema.Struct({
    key: TrimmedNonEmptyString,
    focus: Schema.Boolean,
  }),
  failure: BoardToolFailure,
  dependencies,
}).annotate(Tool.Title, "Set or clear a focus card");

/**
 * Every board tool acts for the calling thread's card, so an MCP client that is not a thread (an app
 * connected over OAuth) is not shown them; handlers still refuse such a caller. Upstream's own
 * predicate, which its toolkit registration requires of every thread-bound tool.
 */
const shownToThreads = McpInvocationContext.hiddenFromOutsideClients;

export const BoardToolkit = Toolkit.make(
  BoardGetCardContextTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardCompleteStepTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardPlanReviewRoundTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardGetCardTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardListProjectsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardListCardsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardCreateCardTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardMoveCardTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardUpdateCardTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardArchiveCardTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardUnarchiveCardTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardDeleteCardTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardRefreshWorkerAccountsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardIndentCardsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardOutdentCardsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardGroupCardsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardShareParentTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardNewPhaseTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardCancelCardWorkTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardSetGroupSettingsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardManageLabelsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardProposePlansTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardGetPlanTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardWritePlanTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardEditPlanTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardAttachFilesTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardRecordDecisionsTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardSetAutomationTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardRestartCiTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardInboxActTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardInboxListTool.annotate(McpSchema.EnabledWhen, shownToThreads),
  BoardSetFocusTool.annotate(McpSchema.EnabledWhen, shownToThreads),
);
