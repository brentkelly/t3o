/**
 * The system-owned wrapper around every board run prompt, shared by the server and settings
 * UI so they cannot drift. The editable prompt carries only intent. A null `stepLabel` means
 * the stage has no steps, so the envelope names no step; a stepped stage gets its `stepId`.
 */
import type {
  BoardCardPullRequest,
  BoardReviewCarriedFinding,
  BoardReviewCarryDecidedBy,
  BoardReviewDisagreements,
  BoardReviewFollowUpFinding,
  BoardReviewFollowUpPhase,
  BoardReviewPhaseId,
  BoardReviewBarTier,
  BoardReviewRoundMode,
  BoardStageRole,
} from "./board.ts";
import {
  BOARD_REVIEW_STEP_PHASE_LABELS,
  boardCiHeadlineLead,
  parseReviewStepId,
  BOARD_CI_FIX_PAYLOAD_SHAPE,
  BOARD_CI_AGENT_PAYLOAD_SHAPE,
  BOARD_BUILD_SUMMARY_PAYLOAD_SHAPE,
  BOARD_REVIEW_PHASE_LABELS,
  DEFAULT_BOARD_SYNC_PHASE_PROMPT,
} from "./board.ts";

/** Provider-neutral on purpose: the envelope is composed once and read by whichever runtime
    the stage runs on. */
export const BOARD_ENVELOPE_QUESTION_MECHANISM =
  "raise it through your runtime's user-input request so it surfaces as a real prompt";

/** `board_move_card` is agent-reachable, so the envelope, not the editable prompt, forbids
    it. Holds on every stance and on a stage with no steps. */
/** The board's Ready for merge and Auto-merge gates own every card's merge. A watch until merged
    keeps the thread Working until a merge only the board makes, so the step would never end. */
export const BOARD_ENVELOPE_MERGE_GUARD =
  "The board merges this card's pull request: never merge it yourself, by tool or `gh pr merge`, and never watch a pull request until it merges.";

export const BOARD_ENVELOPE_MOVE_GUARD =
  "Never move the card between stages yourself; finish your work and the board or a human moves the card on.";

/** The decision log, stated on every planning run, attended or
    not, so the log exists however the plan was reached. */
export const BOARD_ENVELOPE_DECISION_LOG =
  "Before you call board_propose_plans, record every decision this planning session made with board_record_decisions: what was asked, what was decided, a one-line reason and who decided (agent, or human when the user answered). Flag a call you were not sure about as unclear, and a call that shapes the work as important.";

/** T3o: planning runs in the shared project root with no worktree of its own (T3O-115). */
export const BOARD_ENVELOPE_PLAN_ROOT_GUARD =
  "Planning runs in the shared project root, not a worktree of its own: read anything you need, but do not edit files, switch branches or run git commands that change the repository there.";

/** T3o: the board's reply to a question an unattended planning run asked anyway (T3O-115). */
export const BOARD_AUTO_ANSWER_TEXT =
  "Nobody will answer this: decide it yourself, record the decision with board_record_decisions flagged unclear, and continue.";

/** T3o: an unattended planning run has nobody to answer it (T3O-115). */
export const BOARD_AUTO_PLAN_NO_QUESTIONS =
  "Nobody will answer a question here: never raise a user-input request or complete blocked. Decide it yourself, record the decision with board_record_decisions flagged unclear, and continue.";

/** What an auto-planned run is told: no more questions.
    Rides the postamble of a fresh auto-plan run and is the steering turn sent
    into a live planning thread, followed by what happens to the plan — use
    `boardAutoPlanInstruction`. */
export const BOARD_AUTO_PLAN_INSTRUCTION =
  "Auto-plan: stop interviewing and do not ask any more questions. Decide every remaining question yourself, record each decision with board_record_decisions (flag any you are unsure of as unclear), propose the plan with board_propose_plans, run any plan review this card has to the end, then call board_complete_step.";

/** Appended when turning Auto-plan on reopened a planning step the agent had
    already marked finished, so its next completion is the real finish. */
const BOARD_AUTO_PLAN_REOPENED_NOTE =
  "Planning had been marked finished and has been reopened. When your current work, including any plan review, is done, call board_complete_step again.";

const reopenedSuffix = (options: { readonly reopened?: boolean } | undefined) =>
  options?.reopened === true ? ` ${BOARD_AUTO_PLAN_REOPENED_NOTE}` : "";

/** T3o: what Auto sign-off does to the planner's proposal, plans and splits alike (T3O-115). */
export const BOARD_AUTO_SIGN_OFF_NOTE =
  "Auto sign-off is on: when you complete planning, what you proposed is approved without the user, unclear decisions included, and the card moves to Ready. A split is approved the same way, so split only when the work clearly warrants it.";

/** The full auto-plan instruction: with Auto sign-off on the proposal is approved without a
    human; without it the plan waits for the user's approval. */
export function boardAutoPlanInstruction(
  autoSignOff: boolean,
  options?: { readonly reopened?: boolean },
): string {
  const base = autoSignOff
    ? `${BOARD_AUTO_PLAN_INSTRUCTION} ${BOARD_AUTO_SIGN_OFF_NOTE} Make each call the way you would defend it in review.`
    : `${BOARD_AUTO_PLAN_INSTRUCTION} Your plan will be presented to the user for approval, so make each call the way you would defend it in review.`;
  return `${base}${reopenedSuffix(options)}`;
}

/** Sent into a planning thread when Auto-plan is turned off mid-run. */
export const BOARD_AUTO_PLAN_OFF_INSTRUCTION =
  "The user is back: Auto-plan is off. You may ask questions again, and it is fine to end a turn waiting on an answer. Your plan will be presented to the user for approval.";

/** The off instruction, with the reopened note when the step is still reopened. */
export function boardAutoPlanOffInstruction(options?: { readonly reopened?: boolean }): string {
  return `${BOARD_AUTO_PLAN_OFF_INSTRUCTION}${reopenedSuffix(options)}`;
}

/** The `plan` role's deliverable, role-keyed so a rewritten Planning prompt cannot break it.
    It says what a second plan means here, not in the default prompt, so a customised prompt
    still gets the rule. */
export const BOARD_ENVELOPE_PLAN_DELIVERABLE = [
  BOARD_ENVELOPE_DECISION_LOG,
  "When the plan is agreed, record it with board_propose_plans, as ONE plan.",
  "To revise a plan you have already proposed, patch it with board_edit_plan rather than resending it.",
  "Two or more plans is not a longer plan: it splits this card into that many child cards, each with its own branch, build and code review, and holds the card at an approval gate until the split is approved.",
  "Split only when this card is a large feature whose parts are worth building and reviewing one at a time, or whose parts could be built concurrently for a real speed-up; then pass splitRationale saying why.",
  "A bug fix, a contained change, or work that is merely long is one plan with several sections.",
  "In a split, mark each plan planned: true when it is a full implementation plan, or planned: false when it is a brief that still needs planning, and pass recommendedAutoBuild and recommendedMergeTarget: every child fully planned → auto-build on with its own branch; an epic breakdown → auto-build off, inherit; already inside a group with its own branch → prefer inherit.",
  // T3o: the builder may run on another machine, after the scratchpad is gone (T3O-138).
  "Files your plan relies on that live outside the repository must reach the builder: keep them in your scratchpad or temp dir and cite them as backticked absolute paths; the plan tools attach them and list them under Attached files.",
  "Check `fileWarnings` in each result. For any other file, copy it into your scratchpad first, or call board_attach_files.",
].join(" ");

/** The `build` role's deliverable contract: the structured payload
    the Summary pane renders. Forced here, not in the editable Build prompt, so
    no user rewrite can drop it — the completion handler refuses a succeeded
    build without it. */
export const BOARD_ENVELOPE_BUILD_DELIVERABLE = [
  `Complete a succeeded build with a JSON payload ${BOARD_BUILD_SUMMARY_PAYLOAD_SHAPE}, and put the same \`lead\` sentence in \`summary\`.`,
  "`lead` is one sentence saying what was built and what it now does; leave out the branch, commits and push state, which the board shows itself.",
  "`notes` holds every plan change, unfinished item and shortcut (`kind` is plan_change, not_done or shortcut, with optional `detail`), and these never go in `areas`.",
  "`checks` lists every check or test suite you ran or deliberately skipped, with `status` pass, not_run, fail_preexisting or fail; use fail_preexisting only for a failure this card did not cause, and say why in `detail`.",
  "`areas` groups what was built under names like Data, API, Site core, Panel or Docs, each item one short line.",
  "Wrap code identifiers in backticks. If you cannot produce the payload, complete with outcome failed instead.",
  // T3o: plan files (T3O-138).
  "A plan's Attached files are the card's attachments: read them from board_get_card_context `attachments` / `inheritedAttachments`, which are authoritative (the footer may lag), and never open the original temp path. Unpack a `.tar.gz` outside the repo with `tar xzf <file> -C <your scratch dir>`.",
].join(" ");

/** The frozen execution config a spawn needs, read off the step-state run row. */
export interface ComposeStepPromptStep {
  /** The completion ledger key. Always present — the ledger needs it even for a
      stage with no steps — but stated to the agent only when `stepLabel` is
      non-null. */
  readonly stepId: string;
  /** The step's label, or null when this stage has no steps. The
      presence of the identity IS the signal; there is no separate flag. */
  readonly stepLabel: string | null;
  readonly prompt: string;
  /** Frozen human-in-the-loop stance: governs the postamble. */
  readonly humanInLoop: boolean;
  /** An auto-planned planning run. */
  readonly autoPlan?: boolean;
  /** With `autoPlan`: Auto sign-off is on, so a single plan is approved without a human. */
  readonly autoSignOff?: boolean;
  /** The plan review this step is running (plan review): set once a
      review has started, so a respawned or nudged thread resumes it. */
  readonly planReview?: { readonly instructions: string };
}

export interface ComposeStepPromptInput {
  readonly card: {
    readonly key: string;
    readonly title: string;
    readonly stage: string;
    /** Null when it could not be resolved, so the envelope says nothing rather than
        interpolating placeholder English as a branch name. */
    readonly baseBranch?: string | null;
    /** The card's pull request. Only an explicitly LINKED one is
        stated: its head may be another branch than the card's own worktree,
        and the review prompt otherwise tells the agent to open a pull request
        on the card's branch. */
    readonly pullRequest?: Pick<BoardCardPullRequest, "number" | "headBranch" | "linked"> | null;
  };
  /** The stage's human label, frozen onto the run row at stage entry.
      Null on a legacy row that predates the freeze, where the stage id is
      the only name available. */
  readonly stageLabel: string | null;
  readonly step: ComposeStepPromptStep;
  /** The stage's effective role: keys the deliverable postamble segment. */
  readonly role: BoardStageRole | null;
  /** The Code review stage's open-as-draft setting. Only a
      `build`-role step reads it: a build agent, or a skill it calls, may open
      the pull request before the review loop does. */
  readonly draftPullRequests?: boolean;
  /** The Code review stage's `disagreements`: words a review step's blocked instruction. */
  readonly reviewDisagreements?: BoardReviewDisagreements;
}

/** How the agent is told to name its step on the completion call.
    A stage with no steps names none: `stepId` is optional on the tool and the
    board resolves the caller's live step from its thread. */
function completionCall(step: Pick<ComposeStepPromptStep, "stepId" | "stepLabel">): string {
  return step.stepLabel === null
    ? "board_complete_step"
    : `board_complete_step with stepId "${step.stepId}"`;
}

/** Short by design: context is pulled via `board_get_card_context`. No attempt counter, since
    an agent cannot act on it. The stage is named by label, since a custom stage's id is a
    UUID. */
export function boardStepPreamble(
  input: Pick<ComposeStepPromptInput, "card" | "stageLabel"> & {
    readonly step: Pick<ComposeStepPromptStep, "stepLabel"> & {
      readonly stepId?: string | undefined;
    };
    /** The stage's effective role: only a `plan`-role step gets the
        project-root caveat on the base-branch line. */
    readonly role?: BoardStageRole | null;
  },
): string {
  const { card, step } = input;
  const stage = input.stageLabel ?? card.stage;
  return [
    `You are working card ${card.key}, titled "${card.title}".`,
    step.stepLabel === null ? `Stage: ${stage}.` : `Stage: ${stage}. Step: ${step.stepLabel}.`,
    ...boardBaseBranchLines({ baseBranch: card.baseBranch ?? null, role: input.role ?? null }),
    ...boardLinkedPullRequestLines(card.pullRequest ?? null),
    // A review step reads with fresh eyes: earlier rounds' findings
    // and rulings are triage's and the adjudicator's to weigh, not the
    // reviewer's, so the pointer stops at the brief.
    parseReviewStepId(step.stepId ?? "")?.phase === "review"
      ? `Call board_get_card_context for the brief only. Do not read earlier review rounds: judge the code as it stands.`
      : `Call board_get_card_context for the brief, plan, dependencies and prior progress.`,
  ].join("\n");
}

/**
 * Stated on every stage. A `plan`-role step adds a clause: plan steps run in the workspace
 * root with no branch of their own, so the checkout may not be the code the card changes.
 */
function boardBaseBranchLines(input: {
  readonly baseBranch: string | null;
  readonly role: BoardStageRole | null;
}): ReadonlyArray<string> {
  if (input.baseBranch === null) return [];
  const caveat =
    input.role === "plan"
      ? " You are reading the project workspace root, which may have a different branch checked out, so plan against that base rather than whatever is checked out here."
      : "";
  return [
    `This card's base branch is \`${input.baseBranch}\`. Its work branches off and merges back into that.${caveat}`,
  ];
}

/**
 * A card linked to a pull request it did not open still gets its own `board/<key>`
 * worktree, which may not be that PR's branch; this names the PR the work is about.
 */
function boardLinkedPullRequestLines(
  pullRequest: Pick<BoardCardPullRequest, "number" | "headBranch" | "linked"> | null,
): ReadonlyArray<string> {
  if (pullRequest?.linked !== true) return [];
  return [
    `This card is linked to pull request #${pullRequest.number}, whose head branch is \`${pullRequest.headBranch}\`. That pull request is this card's work: read, review and push fixes to \`${pullRequest.headBranch}\` (your worktree may be on a different branch), and never open a new pull request for this card.`,
  ];
}

/** Turning automation on stands in for a human approving work: an unattended run has no one
    to confirm it, so it never does. Regrouping is free (T3O-114). */
export const BOARD_ENVELOPE_AUTOMATION_GUARD =
  "Do not turn a card's or group's Automation toggles on without a human's explicit confirmation.";

/** An unattended run carries the `/unattended` stance. The completion sentence is the only
    place a `stepId` is named, and only on a stepped stage. */
/** What a step does when it is truly blocked, as one sentence.
    Triage and adjudication never reach a human that way: triage fixes or
    rejects each finding, and only the adjudicator escalates one. */
export function boardBlockedInstruction(
  stepId: string,
  disagreements: BoardReviewDisagreements = "human",
): string {
  const delegated = disagreements === "adjudicator";
  switch (parseReviewStepId(stepId)?.phase) {
    case "triage":
    case "retriage":
      return delegated
        ? "Nobody will answer a question here: never raise a user-input request or complete blocked. Fix each finding, or reject it with your reasoning; the adjudicator settles every disagreement."
        : "Nobody will answer a question here: never raise a user-input request or complete blocked. Fix each finding, or reject it with your reasoning; the adjudicator decides whether a human is needed.";
    case "adjudicate":
    case "readjudicate":
      return delegated
        ? "Nobody will answer a question here: never raise a user-input request or complete blocked. The owner has delegated every disagreement to you: rule on every finding yourself."
        : "Nobody will answer a question here: never raise a user-input request or complete blocked. Rule on every finding yourself, and give the `escalated` verdict, with your reason, only to a finding that genuinely needs a human.";
    default:
      return `If you are truly blocked and need a human decision, ${BOARD_ENVELOPE_QUESTION_MECHANISM}; never end a turn with an unanswered question in prose.`;
  }
}

export function boardStepPostamble(input: {
  readonly humanInLoop: boolean;
  readonly role: BoardStageRole | null;
  readonly step: Pick<ComposeStepPromptStep, "stepId" | "stepLabel">;
  /** An auto-planned planning run. */
  readonly autoPlan?: boolean;
  /** Auto sign-off is on: what the planner proposes is approved without a human. */
  readonly autoSignOff?: boolean;
  /** The Code review stage's `disagreements`, for a review step's blocked instruction. */
  readonly reviewDisagreements?: BoardReviewDisagreements;
}): string {
  const { step } = input;
  const call = completionCall(step);
  const stance = input.humanInLoop
    ? [
        // Human-in-the-loop envelopes carry no progress instruction:
        // these runs are not stall-supervised and the human
        // is already in the conversation.
        `This is a human-in-the-loop run: ask me anything you need directly, and it is fine to end a turn waiting on my answer.`,
        `When the work is done, call ${call}.`,
      ]
    : [
        `You are running unattended. Do not stop to ask permission; make every reasonable decision yourself and proceed.`,
        step.stepLabel === null
          ? `When the work is done, call ${call}. That is the ONLY way to finish; ending your turn any other way is treated as a failure and recovered.`
          : `When this step is finished, call ${call}. That is the ONLY way to finish; ending your turn any other way is treated as a failure and recovered.`,
        // No todo-list ask: Claude Code dropped its todo tools on
        // Claude 5-era models, so asking for one made agents report a missing
        // tool. The supervisor still reads a plan tool when a provider emits one.
        `Commit as you go: the supervisor watches for new commits and activity to tell a productive long job from a wedged one, and a run that shows neither will be nudged and eventually escalated.`,
        input.role === "plan" && input.autoPlan === true
          ? BOARD_AUTO_PLAN_NO_QUESTIONS
          : boardBlockedInstruction(step.stepId, input.reviewDisagreements),
        BOARD_ENVELOPE_AUTOMATION_GUARD,
      ];
  const deliverable =
    input.role === "plan"
      ? input.autoPlan === true
        ? [
            BOARD_ENVELOPE_PLAN_DELIVERABLE,
            boardAutoPlanInstruction(input.autoSignOff === true),
            BOARD_ENVELOPE_PLAN_ROOT_GUARD,
          ]
        : [
            BOARD_ENVELOPE_PLAN_DELIVERABLE,
            ...(input.autoSignOff === true ? [BOARD_AUTO_SIGN_OFF_NOTE] : []),
            BOARD_ENVELOPE_PLAN_ROOT_GUARD,
          ]
      : input.role === "build"
        ? [BOARD_ENVELOPE_BUILD_DELIVERABLE]
        : [];
  return [...stance, ...deliverable, BOARD_ENVELOPE_MERGE_GUARD, BOARD_ENVELOPE_MOVE_GUARD].join(
    "\n",
  );
}

/**
 * The full run prompt: preamble + body + postamble. An empty body is a
 * re-entry — a clean conversational thread with just the orientation and
 * the human-in-the-loop stance.
 */
export function composeStepPrompt(input: ComposeStepPromptInput): string {
  const preamble = boardStepPreamble({ ...input, role: input.role });
  const postamble = boardStepPostamble({
    humanInLoop: input.step.humanInLoop,
    role: input.role,
    step: input.step,
    ...(input.step.autoPlan === true ? { autoPlan: true } : {}),
    ...(input.step.autoSignOff === true ? { autoSignOff: true } : {}),
    ...(input.reviewDisagreements === undefined
      ? {}
      : { reviewDisagreements: input.reviewDisagreements }),
  });
  // The build draft line rides on the body, so an empty-body
  // re-entry stays the clean conversational thread it is.
  const body = input.step.prompt;
  const draftLine =
    input.role === "build" && input.draftPullRequests === true
      ? `\n\n${BOARD_DRAFT_PULL_REQUEST_BUILD}`
      : "";
  const bodyBlock = body.trim().length > 0 ? `${body}${draftLine}\n\n` : "";
  const reviewBlock =
    input.role === "plan" && input.step.planReview !== undefined
      ? `${input.step.planReview.instructions}\n\n`
      : "";
  return `${preamble}\n\n${bodyBlock}${reviewBlock}${postamble}`;
}

/** Substitute every `{rounds}` in a plan-review prompt. */
export function fillPlanReviewRounds(prompt: string, rounds: number): string {
  return prompt.replaceAll("{rounds}", String(rounds));
}

/** The fixed lead of the plan-review instructions (plan review). */
export function planReviewInstructionsLead(rounds: number): string {
  const roundWord = rounds === 1 ? "round" : "rounds";
  return `Plan review is on for this card: up to ${rounds} ${roundWord} of adversarial review, run inside this thread.`;
}

/** The fixed closing of the plan-review instructions: the board mechanics,
    after the user's prompt and taking precedence over it. */
export function planReviewInstructionsClosing(input: {
  readonly rounds: number;
  /** A human is in the loop and no auto-plan is pending. */
  readonly humanInLoop: boolean;
}): string {
  const finish = input.humanInLoop
    ? `With a human in the loop: if you need a human decision, ${BOARD_ENVELOPE_QUESTION_MECHANISM}. Then summarise the final plan in the thread, wait for the human's sign-off, and only then call board_complete_step.`
    : "This run is unattended: ask nothing. Decide every question yourself, flag a contentious or uncertain call as unclear or important with board_record_decisions, summarise the final plan in the thread, then call board_complete_step without waiting.";
  return [
    "Board rules for the plan review. These come after the text above and take precedence over it:",
    `- ${input.rounds} is a maximum. Stop as soon as a round produces no new substantive finding, and record that call (rounds run, converged or not) with board_record_decisions.`,
    "- If the board_plan_review_round tool is available, call it with { round } before each round, and with { finished: true } before summarising (including when you converge early). Its returned targetRounds overrides any round count above, since the human can change the target between rounds; if it returns continue: false, stop reviewing, summarise, and finish. Otherwise run the stated rounds.",
    "- Run the reviewers in the foreground and do not end your turn while waiting for them.",
    "- If your runtime cannot spawn subagents, run each reviewer pass yourself in turn, and say so in the thread.",
    "- Post each reviewer's findings in the thread, and record any new decisions with board_record_decisions.",
    "- Patch plan changes in place with board_edit_plan. Re-propose with board_propose_plans only if titles, summaries or the set of plans changed; if you only edited bodies, do not re-propose (re-proposing does not start another review). If board_edit_plan or board_propose_plans refuses because the plans are frozen, stop reviewing and summarise.",
    "- When you call board_complete_step, add `planReview: { roundsRun, converged, findings }` to the payload, where findings is the number of substantive findings across all rounds.",
    `- ${finish}`,
    ...(input.humanInLoop
      ? [
          "- If an auto-plan instruction arrives during the review, it overrides the human-in-the-loop rules above but not the review itself: run the remaining rounds as normal. Ask the user nothing further and never wait on them for any reason. Make every remaining decision yourself and record it with board_record_decisions, flagging a contentious or uncertain one as unclear or important. When the review is done, summarise the final plan in the thread and call board_complete_step without waiting for sign-off.",
        ]
      : []),
  ].join("\n");
}

/**
 * The plan-review instructions (plan review): a fixed lead, the user's
 * editable prompt with `{rounds}` filled in, and a fixed closing that comes
 * after it and wins over it. The closing carries the board mechanics, so no
 * rewrite of the prompt can remove them.
 */
export function composePlanReviewInstructions(input: {
  readonly prompt: string;
  readonly rounds: number;
  /** A human is in the loop and no auto-plan is pending: ask, then wait for
      sign-off. Otherwise the review finishes without asking anything. */
  readonly humanInLoop: boolean;
}): string {
  return [
    planReviewInstructionsLead(input.rounds),
    fillPlanReviewRounds(input.prompt, input.rounds),
    planReviewInstructionsClosing(input),
  ].join("\n\n");
}

/** Leads the turn sent when a human turns plan review on after the plan was
    posted (plan review). The review instructions follow it. */
export const BOARD_PLAN_REVIEW_LATE_START_LEAD =
  "Plan review was turned on after you posted the plan. Review the plan you proposed now, as below.";

/** The turn sent into a planning thread when a human turns its running plan
    review off (plan review). */
export const BOARD_PLAN_REVIEW_STOP_INSTRUCTION =
  "Stop the plan review now: summarise what the reviews found so far, patch any plan changes in place with board_edit_plan (re-propose with board_propose_plans only if titles, summaries or the set of plans changed; if you only edited bodies, do not re-propose), and finish as normal.";

/** T3o: steered into a split child's running agent when its parent's plan edit was forwarded
    onto its plan (T3O-156). */
export function boardForwardedPlanInstruction(parentKey: string, planId: string): string {
  return `Your card's plan was just updated from its parent card ${parentKey}. Re-read it now with board_get_plan('${planId}') before continuing; where it conflicts with work already done, follow the updated plan and adjust.`;
}

/** T3o: the same, when the forwarded edit landed on a brief-only child's brief (T3O-156). */
export function boardForwardedBriefInstruction(parentKey: string): string {
  return `Your card's brief was just updated from its parent card ${parentKey}. Re-read it now with board_get_card_context before continuing; where it conflicts with work already done, follow the updated brief.`;
}

/** A review phase's system preamble: the round header, plus — for any
    phase past the very first review — the pointer to the prior phases'
    payloads. */
export function boardReviewPhasePreamble(input: {
  readonly phase: BoardReviewPhaseId;
  readonly round: number;
  readonly rounds: number;
  readonly mode?: BoardReviewRoundMode;
  readonly barTier?: BoardReviewBarTier;
}): string {
  const { phase, round, rounds } = input;
  const header = `Code review, ${BOARD_REVIEW_PHASE_LABELS[phase]} phase, round ${round} of up to ${rounds}${boardReviewSettlingTag(input.mode)}${boardReviewBarTag(phase, input.barTier)}.`;
  // The reviewer is fresh-eyes on every round: only triage and the
  // adjudicator read the history.
  const priorContext =
    phase !== "review"
      ? "Call board_get_card_context first and read the `steps` payloads: they carry every prior phase's findings, dispositions and verdicts for this card."
      : "";
  return priorContext.length > 0 ? `${header}\n${priorContext}` : header;
}

/** The round header's settling suffix, empty for a full round. */
function boardReviewSettlingTag(mode: BoardReviewRoundMode | undefined): string {
  return mode?.kind === "settling"
    ? ` · settling round (changes since ${mode.sinceSha.slice(0, 7)})`
    : "";
}

/** The round header's raised-bar suffix, empty at tier 0 and for triage, whose rubric the
    ladder leaves alone. */
function boardReviewBarTag(
  phase: BoardReviewPhaseId | BoardReviewFollowUpPhase,
  tier: BoardReviewBarTier | undefined,
): string {
  return tier === undefined || tier === 0 || phase === "triage" || phase === "retriage"
    ? ""
    : ` · raised bar (level ${tier})`;
}

/** What still counts as an `improvement` at each raised level. */
const BOARD_REVIEW_BAR_TEXT: Record<Exclude<BoardReviewBarTier, 0>, string> = {
  1: "an `improvement` must be a real defect in this change: wrong behaviour on a path that can be reached, part of the card's brief left undone, or a data, security or concurrency fault. A missing test counts only when it is the sole proof that something the brief asks for works. Hardening ideas, guards for states that cannot happen, refactors, naming, docs, and test style or coverage of code that works are nitpicks",
  2: "an `improvement` must be a defect a user or operator would actually hit in normal use, or one that breaks something the card's brief asks for. Edge cases that need an unusual setup, hardening ideas, refactors, naming, docs and tests of code that works are nitpicks",
  3: "there are no improvements. Only `critical` blocks; anything short of an incident or broken existing behaviour is a nitpick",
};

const BOARD_REVIEW_STRICT_CRITICAL =
  "`critical` keeps its strict meaning: it would cause an incident or break existing behaviour, and never covers a hardening idea, a missing test or a rare edge case. Never raise a finding to critical to get it past the bar.";

/** The adjudicator's power to rule an improvement below the raised bar. */
const BOARD_REVIEW_BELOW_BAR_RULING =
  'For an `improvement` finding that does not meet this round\'s bar, add `belowBar: true` to its verdict and say why in the note; still give the normal verdict. It then counts as a nitpick: it does not force another round. Never set it on a critical, on a finding a human ordered fixed, on the CI finding, or on a finding the reviewer marked `source: "pr-comment"`, and never with `escalated`. Never escalate a finding that is below the bar; rule it `belowBar` instead.';

/** The below-bar ruling when the adjudicator settles disagreements: no escalation to mention. */
const BOARD_REVIEW_BELOW_BAR_RULING_DELEGATED =
  'For an `improvement` finding that does not meet this round\'s bar, add `belowBar: true` to its verdict and say why in the note; still give the normal verdict. It then counts as a nitpick: it does not force another round. Never set it on a critical, on a finding the board ordered fixed, on the CI finding, or on a finding the reviewer marked `source: "pr-comment"`.';

/** The raised bar for a full round past `convergeAfterRound`, compiled in after the user's
    prompt so it overrides that prompt's severity definitions. Empty at tier 0 and for triage. */
function boardReviewBarBlock(input: {
  readonly phase: BoardReviewPhaseId | BoardReviewFollowUpPhase;
  readonly round: number;
  readonly tier: BoardReviewBarTier | undefined;
  readonly disagreements?: BoardReviewDisagreements | undefined;
}): string {
  const { tier } = input;
  if (tier === undefined || tier === 0) return "";
  const bar = `This is round ${input.round}; the bar for \`improvement\` is raised and overrides the severity definitions above: ${BOARD_REVIEW_BAR_TEXT[tier]}.`;
  const strict = tier === 3 ? BOARD_REVIEW_STRICT_CRITICAL : "";
  switch (input.phase) {
    case "review":
      return [
        bar,
        'Rate anything below it `nitpick`. The CI finding, findings a human ordered fixed, and concerns from unresolved human pull request comments keep their severity; add `source: "pr-comment"` to each finding drawn from a human pull request comment.',
        strict,
      ]
        .filter((part) => part.length > 0)
        .join(" ");
    case "triage":
    case "retriage":
      return "";
    case "adjudicate":
    case "readjudicate":
      return [
        bar,
        strict,
        input.disagreements === "adjudicator"
          ? BOARD_REVIEW_BELOW_BAR_RULING_DELEGATED
          : BOARD_REVIEW_BELOW_BAR_RULING,
      ]
        .filter((part) => part.length > 0)
        .join(" ");
  }
}

/** What a settling round asks of each phase, compiled in beside the machine contract so a
    custom phase prompt cannot drop it. Empty for a full round. */
function boardReviewSettlingBlock(input: {
  readonly phase: BoardReviewPhaseId | BoardReviewFollowUpPhase;
  readonly mode: BoardReviewRoundMode | undefined;
}): string {
  const { mode } = input;
  if (mode?.kind !== "settling") return "";
  switch (input.phase) {
    case "review":
      return [
        `This is a settling round. Review only the changes this branch made since commit \`${mode.sinceSha}\` (\`git diff ${mode.sinceSha}..HEAD\`), including their direct callers and callees. Read other code only as context, and raise no findings about code outside that scope. If \`${mode.sinceSha}\` is missing, is not an ancestor of HEAD, or the range contains merge commits, review the whole branch instead. This scope limits only your own search: a CI failure, a finding this prompt marks must-fix, and an unresolved human comment on the pull request are still reported wherever their code is.`,
        'Add `scope: "delta"` to your payload, or `scope: "branch"` if you fell back to the whole branch.',
        "In a settling round only `critical` findings force another round; `improvement` findings are still fixed and verified. Rate honestly: `critical` means it would cause an incident or break existing behaviour, never a hardening idea or a missing test.",
      ].join(" ");
    case "triage":
    case "retriage":
      return "This is a settling round: only critical findings force another review round, but every finding is still fixed or rejected.";
    case "adjudicate":
    case "readjudicate":
      return "This is a settling round: your adjudication is binding for every finding, and only critical findings force another review round. `anotherRound` is recorded but has no effect.";
  }
}

/** The rule that keeps the adjudicator consistent across rounds. */
const BOARD_REVIEW_ADJUDICATOR_CONSISTENCY =
  "A finding ruled rejection-justified in an earlier round stays settled unless later commits changed the code it concerns; overturning it requires naming that change in your note.";

function boardReviewFindingLine(finding: {
  readonly id: string;
  readonly severity: string;
  readonly title: string;
  readonly file: string | null;
  readonly line: number | null;
}): string {
  const where =
    finding.file === null
      ? ""
      : ` (${finding.file}${finding.line === null ? "" : `:${finding.line}`})`;
  return `- \`${finding.id}\` [${finding.severity}] ${finding.title}${where}`;
}

/** The human's dismissals, listed to the reviewer, triage and the adjudicator
    as final rulings. Empty when there are none. */
function boardReviewDismissalsBlock(input: {
  readonly phase: BoardReviewPhaseId | BoardReviewFollowUpPhase;
  readonly dismissals: ReadonlyArray<BoardReviewCarriedFinding & { readonly round: number }>;
}): string {
  if (input.dismissals.length === 0) return "";
  const lines = input.dismissals.map(
    (d) =>
      `${boardReviewFindingLine({ id: d.findingId, severity: d.severity, title: d.title, file: d.file, line: d.line })}: dismissed by a human in round ${d.round}`,
  );
  const rule =
    input.phase === "review"
      ? "A human ruled these are not issues. Do not raise them again."
      : input.phase === "triage" || input.phase === "retriage"
        ? "A human ruled these are not issues; the ruling is final. If one is raised again, reject it citing the human ruling."
        : "A human ruled these are not issues; the ruling is final. If one is raised again and triage rejected it, rule rejection-justified.";
  return [rule, ...lines].join("\n");
}

/** The carried "fix" findings a round must resolve, for triage and
    the adjudicator. The reviewer is not told: the board adds them itself. */
function boardReviewCarriedBlock(input: {
  readonly phase: BoardReviewPhaseId;
  readonly carried: ReadonlyArray<BoardReviewFollowUpFinding>;
}): string {
  if (input.carried.length === 0 || input.phase === "review") return "";
  const lines = input.carried.map((c) => {
    const detail = c.finding.detail.trim();
    return `${boardReviewFindingLine(c.finding)}${detail.length > 0 ? `\n  ${detail}` : ""}`;
  });
  const by = input.carried[0]!.finding.carriedBy ?? "human";
  if (by === "adjudicator") {
    const rule =
      input.phase === "triage"
        ? "Triage and the adjudicator still disagreed on these findings last round, so the adjudicator ruled they must be fixed this round. They are blocking: fix each one and give a disposition for every id below. You may still reject one, but only with evidence that it cannot be done."
        : `The adjudicator ruled these findings must be fixed this round. Give a verdict for every id below. ${BOARD_REVIEW_ADJUDICATOR_CARRIED_FINAL}`;
    return [rule, ...lines].join("\n");
  }
  const who = by === "agent" ? "An agent, asked by a human, ordered" : "A human ordered";
  const rule =
    input.phase === "triage"
      ? `${who} these findings fixed this round. They are blocking and must-fix: fix each one and give a disposition for every id below. Reject one only if it genuinely cannot be done, with a note saying why.`
      : `${who} these findings fixed this round. Give a verdict for every id below; only fix-upheld, fix-incomplete or fix-absent apply to them.`;
  return [rule, ...lines].join("\n");
}

/** The last word on a fix the adjudicator ordered (T3O-151). */
const BOARD_REVIEW_ADJUDICATOR_CARRIED_FINAL =
  "This is the last word on them: rule `fix-upheld` or, if triage showed it cannot be done, `rejection-justified`. Anything else stops the card for the owner. If you accept the work as it stands, record an `unclear` decision with `board_record_decisions` and, only as a last resort, file the follow-up card.";

/** Only the `board_complete_step` payload shape the executor parses to gate convergence;
    review craft, safety stance and PR workflow live in the editable phase prompt. Names no
    step id or completion tool: the postamble states both. */
export function boardReviewPhaseProtocol(input: {
  readonly phase: BoardReviewPhaseId;
  readonly round: number;
  readonly barTier?: BoardReviewBarTier;
  readonly disagreements?: BoardReviewDisagreements | undefined;
}): string {
  const raised = (input.barTier ?? 0) > 0;
  const delegated = input.disagreements === "adjudicator";
  switch (input.phase) {
    case "review":
      return [
        input.barTier === 3
          ? 'To finish this phase, complete with a succeeded outcome and a JSON payload { reviewedSha, findings: [{ id, severity, file, line, title, detail, source? }] }, where `severity` is `critical` or `nitpick`; only concerns from unresolved human pull request comments keep their own severity, which may be `improvement`, and carry `source: "pr-comment"`.'
          : raised
            ? 'To finish this phase, complete with a succeeded outcome and a JSON payload { reviewedSha, findings: [{ id, severity, file, line, title, detail, source? }] }, where `severity` is `critical`, `improvement` or `nitpick`, and `source` is `"pr-comment"` on a finding drawn from a human pull request comment.'
            : "To finish this phase, complete with a succeeded outcome and a JSON payload { reviewedSha, findings: [{ id, severity, file, line, title, detail }] }, where `severity` is `critical`, `improvement` or `nitpick`.",
        "Critical and improvement findings are blocking; nitpicks never are. Whether the loop runs another round is decided by the system from the severities you record, never by you. Report what you found and stop.",
        "If you cannot produce a valid findings payload, complete with outcome failed instead. Never complete succeeded with an empty or malformed payload.",
      ].join(" ");
    case "triage":
      return [
        'To finish this phase, complete with a succeeded outcome and a JSON payload { fixedSha, dispositions: [{ findingId, action: "fixed" | "rejected", note }] }.',
        "You may reject a finding raised again by citing an earlier round's justified rejection or a human dismissal, unless later fixes changed the picture.",
        BOARD_REVIEW_TRIAGE_NEVER_ASKS,
      ].join(" ");
    case "adjudicate":
      return [
        `To finish this phase, complete with a succeeded outcome and a JSON payload { verdicts: [{ ${boardReviewVerdictFields(raised)} }], anotherRound }, where \`verdict\` is one of ${boardReviewVerdictVocabulary(delegated)}.`,
        BOARD_REVIEW_ADJUDICATOR_CONSISTENCY,
        `Set \`anotherRound\` to false only if this round raised nothing new beyond points already settled; otherwise true. ${boardReviewAnotherRoundIgnored(raised)}`,
        "A ruling against triage (rejection-unjustified, fix-absent or fix-incomplete) on a blocking finding sends it straight back to triage in this round for one more pass.",
        delegated ? BOARD_REVIEW_ADJUDICATOR_DELEGATED : BOARD_REVIEW_ADJUDICATOR_ESCALATION,
      ].join(" ");
  }
}

function boardReviewVerdictVocabulary(delegated: boolean): string {
  return delegated
    ? "fix-upheld, fix-incomplete, fix-absent, rejection-justified, rejection-unjustified"
    : "fix-upheld, fix-incomplete, fix-absent, rejection-justified, rejection-unjustified, escalated";
}

function boardReviewVerdictFields(raised: boolean): string {
  return raised ? "findingId, verdict, note, belowBar?" : "findingId, verdict, note";
}

function boardReviewAnotherRoundIgnored(raised: boolean): string {
  return raised
    ? "The system ignores false if a blocking fix landed; fixes to findings you ruled below the bar don't count."
    : "The system ignores false if a blocking fix landed.";
}

/** A follow-up pass's forced machine contract. */
function boardReviewFollowUpProtocol(
  phase: BoardReviewFollowUpPhase,
  barTier: BoardReviewBarTier | undefined,
  disagreements: BoardReviewDisagreements | undefined,
): string {
  const raised = (barTier ?? 0) > 0;
  const delegated = disagreements === "adjudicator";
  const ignored = boardReviewAnotherRoundIgnored(raised);
  return phase === "retriage"
    ? `To finish this step, complete with a succeeded outcome and a JSON payload { fixedSha, dispositions: [{ findingId, action: "fixed" | "rejected", note }] }, with a disposition for every listed id. ${delegated ? BOARD_REVIEW_TRIAGE_NEVER_ASKS_DELEGATED : BOARD_REVIEW_TRIAGE_NEVER_ASKS}`
    : `To finish this step, complete with a succeeded outcome and a JSON payload { verdicts: [{ ${boardReviewVerdictFields(raised)} }], anotherRound }, with a verdict for every listed id, where \`verdict\` is one of ${boardReviewVerdictVocabulary(delegated)}. Set \`anotherRound\` to false only if this round raised nothing new beyond points already settled; ${ignored.charAt(0).toLowerCase()}${ignored.slice(1)} ${delegated ? BOARD_REVIEW_ADJUDICATOR_DELEGATED : BOARD_REVIEW_ADJUDICATOR_ESCALATION}`;
}

/** Triage's forced never-ask rule. It sits in the machine contract,
    not the editable prompt, so it holds for a custom prompt too. */
const BOARD_REVIEW_TRIAGE_NEVER_ASKS =
  "Triage never stops for a human: never ask a question, raise a user-input request, or complete blocked. Every finding is fixed or rejected. Reject a finding that falls outside this card's brief, or needs a product or scope decision, saying so; this outranks any instruction above to reject only with concrete evidence, and the adjudicator decides whether a human is needed. Complete failed only if your tooling is broken: failed re-runs the step.";

/** Triage's never-ask rule when the adjudicator settles disagreements. */
const BOARD_REVIEW_TRIAGE_NEVER_ASKS_DELEGATED =
  "Triage never stops for a human: never ask a question, raise a user-input request, or complete blocked. Every finding is fixed or rejected. Reject a finding that falls outside this card's brief, or needs a product or scope decision, saying so; this outranks any instruction above to reject only with concrete evidence, and the adjudicator settles every disagreement. Complete failed only if your tooling is broken: failed re-runs the step.";

/** The adjudicator's rule when the owner has delegated every disagreement to it (T3O-151):
    no escalation, best judgement, and the owner kept informed through the decision log. */
const BOARD_REVIEW_ADJUDICATOR_DELEGATED =
  "The owner has delegated every disagreement to you: rule on every finding yourself; there is no `escalated` verdict and no human to ask, so never ask a question, raise a user-input request, or complete blocked. Where triage and the review disagree on scope, product or feasibility, use your best judgement to resolve it so the work can progress. The card's brief is evidence, not the final word: it may itself be wrong or incomplete, which is often why the disagreement exists. Prefer keeping the work inside this card (rule it must-fix). Only when the gap is clearly a separate feature that does not belong in this card, file ONE Backlog card for it with `board_create_card` (automation off; first search `board_list_cards` for a card covering it by title), rule the finding `rejection-justified`, and name the card's key in your note. Before completing, record every ruling the owner would want to know about with `board_record_decisions`: flag it `important`, or `unclear` when it accepts a risk the owner should check (security, data loss, anything irreversible), saying what you decided and why. The board already logs a deadlock it settles and an accepted rejection of a critical finding, so do not record those again.";

/** The adjudicator's escalation rule: the only way a review finding
    reaches a human. */
const BOARD_REVIEW_ADJUDICATOR_ESCALATION =
  "Rule on every finding yourself. The `escalated` verdict hands a finding to a human and stops the loop; it does not send the finding back to triage. Use it only on a rejected blocking finding, and only when there is a genuine reason you cannot decide: a product or scope call the card's brief does not settle, or a risk only the owner can accept. Uncertainty or difficulty is not a reason: weigh the evidence and rule. Its note must say why a human is needed. Judge a scope or product rejection against the card's brief, not the code. Escalation is the only way to reach a human: never ask a question, raise a user-input request, or complete blocked.";

function boardReviewCarriedByLine(carriedBy: BoardReviewCarryDecidedBy | undefined): string {
  switch (carriedBy) {
    case "adjudicator":
      return "The adjudicator ruled this must be fixed; it may still be rejected with evidence it cannot be done.";
    case "agent":
      return "An agent, asked by a human, ordered this fixed.";
    default:
      return "A human ordered this fixed.";
  }
}

/**
 * Compose a follow-up pass's prompt: re-triage or re-adjudicate,
 * inside the same round, on just the findings the adjudicator overruled. It
 * reuses the triage or adjudicate phase's own prompt, behind a fixed
 * preamble naming the findings.
 */
export function composeBoardReviewFollowUpPrompt(input: {
  readonly phase: BoardReviewFollowUpPhase;
  readonly round: number;
  readonly rounds: number;
  /** The triage (for re-triage) or adjudicate (for re-adjudicate) prompt. */
  readonly prompt: string;
  readonly findings: ReadonlyArray<BoardReviewFollowUpFinding>;
  readonly dismissals?: ReadonlyArray<BoardReviewCarriedFinding & { readonly round: number }>;
  readonly draftPullRequests?: boolean;
  readonly mode?: BoardReviewRoundMode;
  /** The round's raised bar; absent is 0. */
  readonly barTier?: BoardReviewBarTier;
  /** The review stage's `disagreements`; absent words the prompt for `human`. */
  readonly disagreements?: BoardReviewDisagreements;
}): string {
  const delegated = input.disagreements === "adjudicator";
  const header = `Code review, ${BOARD_REVIEW_STEP_PHASE_LABELS[input.phase]} step, round ${input.round} of up to ${input.rounds}${boardReviewSettlingTag(input.mode)}${boardReviewBarTag(input.phase, input.barTier)}.\nCall board_get_card_context first and read the \`steps\` payloads: they carry every prior phase's findings, dispositions and verdicts for this card.`;
  const listed = input.findings.map((f) => {
    const lines = [boardReviewFindingLine(f.finding)];
    if (f.finding.carried) lines.push(`  ${boardReviewCarriedByLine(f.finding.carriedBy)}`);
    if (f.triageAction !== null) {
      lines.push(
        `  Triage: ${f.triageAction}${f.triageNote.trim() === "" ? "" : `: ${f.triageNote.trim()}`}`,
      );
    }
    if (f.rulingVerdict !== null) {
      lines.push(
        `  Ruling: ${f.rulingVerdict}${f.rulingNote.trim() === "" ? "" : `: ${f.rulingNote.trim()}`}`,
      );
    }
    if (f.retriageAction !== null) {
      lines.push(
        `  Re-triage: ${f.retriageAction}${f.retriageNote.trim() === "" ? "" : `: ${f.retriageNote.trim()}`}`,
      );
    }
    return lines.join("\n");
  });
  const strictCarried = input.findings.some(
    (f) => f.finding.carried && f.finding.carriedBy !== "adjudicator",
  );
  const adjudicatorCarried = input.findings.some(
    (f) => f.finding.carried && f.finding.carriedBy === "adjudicator",
  );
  const preamble =
    input.phase === "retriage"
      ? [
          "The adjudicator overruled you on these findings. Fix each if you can. Reject again only with a reason that directly answers the ruling, not the same argument; the adjudicator rules last. Give a disposition for every listed id.",
          strictCarried
            ? "For a finding a human ordered fixed, your earlier fix was ruled incomplete: complete the fix, or reject it with a note saying why it cannot be done."
            : "",
          adjudicatorCarried
            ? "For a finding the adjudicator ruled must be fixed, complete the fix, or reject it only with evidence that it cannot be done."
            : "",
        ]
      : [
          delegated
            ? `This is the final ruling on these findings. Triage answered your ruling; weigh the new argument on its merits, and give a verdict for every listed id. ${BOARD_REVIEW_ADJUDICATOR_CONSISTENCY}`
            : `This is the final ruling before a human is called. Triage answered your ruling on these findings; weigh the new argument on its merits, and give a verdict for every listed id. ${BOARD_REVIEW_ADJUDICATOR_CONSISTENCY}`,
          delegated && !strictCarried && !adjudicatorCarried
            ? "If you still rule against triage, the board orders the finding fixed in the next round and reviews that fix in the round after; triage may then only reject it with evidence that it cannot be done. If it is not worth that, rule `rejection-justified` now."
            : "",
          strictCarried
            ? "For a finding a human ordered fixed, only fix-upheld, fix-incomplete or fix-absent apply."
            : "",
          adjudicatorCarried ? BOARD_REVIEW_ADJUDICATOR_CARRIED_FINAL : "",
        ];
  return [
    header,
    ...preamble,
    listed.join("\n"),
    boardReviewDismissalsBlock({ phase: input.phase, dismissals: input.dismissals ?? [] }),
    input.prompt.trim(),
    input.draftPullRequests === true ? BOARD_DRAFT_PULL_REQUEST_KEEP : "",
    boardReviewSettlingBlock({ phase: input.phase, mode: input.mode }),
    boardReviewBarBlock({
      phase: input.phase,
      round: input.round,
      tier: input.barTier,
      disagreements: input.disagreements,
    }),
    boardReviewFollowUpProtocol(input.phase, input.barTier, input.disagreements),
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
}

/** How to open a draft on each forge, and what to do around it.
    Written per forge, because the agent — not the board — opens the pull
    request. */
const boardDraftPullRequestHow = (sayWhere: string) =>
  `\`gh pr create --draft\` on GitHub, \`glab mr create --draft\` on GitLab, and on Forgejo or Gitea a title that starts with \`WIP: \`. If the pull request already exists, leave its draft state alone. If the forge refuses a draft (some plans do not offer them), open a normal pull request instead and ${sayWhere}. Never mark the pull request ready for review yourself. The board does that once the review converges.`;

/** The review phase's open-as-draft instruction. It outranks any
    skill's own default (such as /pullrequest opening a ready one). */
export const BOARD_DRAFT_PULL_REQUEST_OPEN = `Open this card's pull request as a DRAFT, whatever any skill or workflow you use would do by default: ${boardDraftPullRequestHow("say so in your summary")}`;

/** The build stage's draft line. Conditional, because a build step
    need not open a pull request at all — the review phase opens one if it
    did not. */
export const BOARD_DRAFT_PULL_REQUEST_BUILD = `If you open this card's pull request, yourself or through a skill such as /pullrequest, open it as a DRAFT, whatever that skill would do by default: ${boardDraftPullRequestHow("record it as a `shortcut` note in your payload")}`;

/** The line every later loop step carries while drafts are on: the
    fix commits the loop pushes must not start the repository's full CI. */
export const BOARD_DRAFT_PULL_REQUEST_KEEP =
  "If the pull request is a draft, leave it as a draft; the board marks it ready. If it is not a draft, do not convert it to one.";

/** The draft text a review-loop step carries, or null when drafts are off.
    Only the review phase opens a pull request, so only it gets the open-as-
    draft instruction; every other step just leaves the draft alone. */
export function boardDraftPullRequestLine(input: {
  readonly draftPullRequests: boolean;
  readonly phase: BoardReviewPhaseId | "sync";
}): string | null {
  if (!input.draftPullRequests) return null;
  return input.phase === "review" ? BOARD_DRAFT_PULL_REQUEST_OPEN : BOARD_DRAFT_PULL_REQUEST_KEEP;
}

/**
 * The draft line sits after the user's prompt so it overrides whatever PR workflow that
 * prompt names.
 */
export function composeBoardReviewPhasePrompt(input: {
  readonly phase: BoardReviewPhaseId;
  readonly round: number;
  readonly rounds: number;
  readonly prompt: string;
  readonly draftPullRequests?: boolean;
  /** The CI failure that sent the card back: a must-fix finding for
      the review and triage of the round that follows. */
  readonly ciFinding?: { readonly stepName: string | null; readonly finding: string } | null;
  /** Findings a human carried into this round as must-fix. */
  readonly carried?: ReadonlyArray<BoardReviewFollowUpFinding>;
  /** Findings a human ruled not issues, at or before this round. */
  readonly dismissals?: ReadonlyArray<BoardReviewCarriedFinding & { readonly round: number }>;
  /** The round's mode; absent is full. */
  readonly mode?: BoardReviewRoundMode;
  /** The round's raised bar; absent is 0. */
  readonly barTier?: BoardReviewBarTier;
  /** The review stage's `disagreements`; absent words the prompt for `human`. */
  readonly disagreements?: BoardReviewDisagreements;
}): string {
  const ci =
    input.ciFinding == null || input.phase === "adjudicate"
      ? ""
      : [
          `CI sent this card back to review${input.ciFinding.stepName === null ? "" : ` after its "${input.ciFinding.stepName}" step failed`}. Treat this as a blocking, must-fix finding this round${input.phase === "review" ? ": report it as a critical finding" : ": fix it"}, whatever else you find:`,
          input.ciFinding.finding.trim(),
        ].join("\n\n");
  return [
    boardReviewPhasePreamble(input),
    input.prompt.trim(),
    ci,
    boardReviewCarriedBlock({ phase: input.phase, carried: input.carried ?? [] }),
    boardReviewDismissalsBlock({ phase: input.phase, dismissals: input.dismissals ?? [] }),
    boardDraftPullRequestLine({
      draftPullRequests: input.draftPullRequests === true,
      phase: input.phase,
    }) ?? "",
    boardReviewSettlingBlock({ phase: input.phase, mode: input.mode }),
    boardReviewBarBlock({
      phase: input.phase,
      round: input.round,
      tier: input.barTier,
      disagreements: input.disagreements,
    }),
    boardReviewPhaseProtocol(input),
  ]
    .filter((part) => part.trim().length > 0)
    .join("\n\n");
}

/**
 * The sync-base step's prompt: round header, the compiled-in rebase instructions
 * with the card's base ref, then the completion protocol. All machinery, with no
 * user-editable part, so it does not use the review phases' preamble/prompt split.
 */
export function composeBoardSyncPhasePrompt(input: {
  readonly round: number;
  /** Null when the card has no worktree slice: the base sentence is omitted rather than
      interpolating placeholder text into the prompt as if it were a branch name. */
  readonly baseRefName: string | null;
  /** Set when a human retargeted the card and it differs from `baseRefName`; null means
      the same base whose tip moved. Only the opening sentence differs between the two. */
  readonly retargetedTo?: string | null;
  /** Drafts are on: the rebase's force-push must leave the draft be. */
  readonly draftPullRequests?: boolean;
}): string {
  const retargeted =
    input.retargetedTo != null && input.retargetedTo !== input.baseRefName
      ? input.retargetedTo
      : null;
  const header =
    retargeted !== null
      ? `Code review, Sync base step, after round ${input.round}. This card's base branch is now \`${retargeted}\`.`
      : input.baseRefName === null
        ? `Code review, Sync base step, after round ${input.round}.`
        : `Code review, Sync base step, after round ${input.round}. This card's base branch is \`${input.baseRefName}\`.`;
  const opening =
    retargeted !== null
      ? `This card's base branch has CHANGED: it was cut from \`${input.baseRefName ?? "its previous base"}\` and has been retargeted at \`${retargeted}\`, so the diff that was reviewed is no longer the diff that would merge. Your whole job is to rebase this card's branch onto \`${retargeted}\`, in this worktree.`
      : null;
  return [
    header,
    opening === null ? DEFAULT_BOARD_SYNC_PHASE_PROMPT : `${opening} ${boardSyncPhaseMechanics()}`,
    retargeted === null ? null : boardSyncPhasePullRequestRetarget(retargeted),
    boardDraftPullRequestLine({
      draftPullRequests: input.draftPullRequests === true,
      phase: "sync",
    }),
    "To finish this step, complete with a succeeded outcome and a JSON payload { rebasedSha } naming the commit the rebased branch now points at. One review round then runs on the rebased diff before the card can merge. Never skip the rebase or complete succeeded without having pushed it.",
  ]
    .filter((part): part is string => part !== null)
    .join("\n\n");
}

/**
 * Appended only on a retarget. Nothing else moves an open pull request's base, and the
 * merge gate refuses a pull request whose base disagrees with the card's rebased base.
 */
function boardSyncPhasePullRequestRetarget(retargetedTo: string): string {
  return `If this card's branch already has an OPEN pull request, retarget it at \`${retargetedTo}\` as well, once the rebase has landed: \`gh pr edit --base ${retargetedTo}\` on GitHub, or the equivalent for this repository's forge. Its base still names the branch it was opened against, and nothing else moves it. The board refuses to merge a pull request whose base disagrees with the branch the card was rebased onto, so a pull request left pointing at the old base strands the card at Ready for merge.`;
}

/** The rebase mechanics half of `DEFAULT_BOARD_SYNC_PHASE_PROMPT`, shared by both
    triggers so a retarget swaps only the opening sentence. Relies on the default
    prompt opening with exactly one sentence of why. */
function boardSyncPhaseMechanics(): string {
  const marker = "Fetch the base branch";
  const at = DEFAULT_BOARD_SYNC_PHASE_PROMPT.indexOf(marker);
  return at < 0 ? DEFAULT_BOARD_SYNC_PHASE_PROMPT : DEFAULT_BOARD_SYNC_PHASE_PROMPT.slice(at);
}

/**
 * A CI agent step's body: the board's prefix — where the card is in
 * CI and what ran before — then the project's own prompt, then how to report.
 * Nothing is forbidden: the prompt decides whether the agent may change code.
 */
export function composeBoardCiAgentStepPrompt(input: {
  readonly cardKey: string;
  readonly cardTitle: string;
  readonly briefExcerpt: string | null;
  readonly branch: string | null;
  readonly baseBranch: string | null;
  readonly pullRequestUrl: string | null;
  readonly stepName: string;
  readonly pass: number;
  readonly fixAttempt: number;
  readonly maxFixAttempts: number;
  readonly earlier: ReadonlyArray<{ readonly name: string; readonly status: string }>;
  readonly remaining: ReadonlyArray<string>;
  readonly prompt: string;
}): string {
  const where = [
    `Card ${input.cardKey} · ${input.cardTitle}`,
    `CI step "${input.stepName}" · pass ${input.pass} · fix ${input.fixAttempt} of ${input.maxFixAttempts}`,
    ...(input.branch === null
      ? []
      : [
          `Branch \`${input.branch}\`${input.baseBranch === null ? "" : `, based on \`${input.baseBranch}\``}.`,
        ]),
    ...(input.pullRequestUrl === null ? [] : [`Pull request: ${input.pullRequestUrl}`]),
    ...(input.earlier.length === 0
      ? []
      : [
          `Earlier steps this pass: ${input.earlier.map((step) => `${step.name} (${step.status})`).join(", ")}.`,
        ]),
    ...(input.remaining.length === 0
      ? []
      : [`Steps after this one: ${input.remaining.join(", ")}.`]),
    ...(input.briefExcerpt === null || input.briefExcerpt.trim().length === 0
      ? []
      : ["", "The card's brief, in short:", input.briefExcerpt.trim()]),
  ];
  return [
    "You are a CI step on a board card. Work in the card's worktree.",
    ...where,
    "",
    input.prompt,
    "",
    "This step checks the branch; it does not change it. Leave the code as it is: if you find problems, report them, and the board hands them to a fix agent.",
    `When you're done, complete the step with outcome "succeeded" and a payload shaped ${BOARD_CI_AGENT_PAYLOAD_SHAPE}, whatever your verdict: "passed" when the check holds, "failed" with the failures you found (file and line where you can). Use outcome "failed" only when you could not do the check at all.`,
  ].join("\n");
}

/** A failed CI step, as the fix agent sees it. */
export interface BoardCiFixFailure {
  readonly stepName: string;
  readonly command: string;
  readonly status: "failed" | "timed-out";
  readonly exitCode: number | null;
  readonly tail: string;
  readonly logPath: string | null;
  /** T3o (T3O-127): host CPU pressure when the step started, and whether that was under load. */
  readonly cpuPressure?: number;
  readonly underLoad?: boolean;
  /** What the step reported in its result file. */
  readonly result?: {
    readonly summary: string | null;
    readonly failures: ReadonlyArray<unknown>;
  } | null;
  /** What failed and why, as the runner read it. */
  readonly headline?: {
    readonly what: string;
    readonly why: string;
    readonly logLine: number | null;
  } | null;
}

/** The output tail allowance shared by every failure in one fix prompt. */
export const BOARD_CI_FIX_TAIL_BUDGET = 16_000;

/** Each issue's detail line in a fix prompt; the step's log has the rest. */
const BOARD_CI_FIX_ISSUE_DETAIL_MAX = 400;

const clipIssueDetail = (detail: string) =>
  detail.length <= BOARD_CI_FIX_ISSUE_DETAIL_MAX
    ? detail
    : `${detail.slice(0, BOARD_CI_FIX_ISSUE_DETAIL_MAX - 1)}…`;

/** The last lines of `tail` that fit in `budget` characters. */
function lastLinesWithin(tail: string, budget: number): string {
  if (tail.length <= budget) return tail;
  const cut = tail.slice(-budget);
  const lineStart = cut.indexOf("\n");
  return lineStart === -1 ? cut : cut.slice(lineStart + 1);
}

/**
 * The board-owned lines that close every CI fix prompt: guard rails
 * and the completion contract. Not editable; Settings shows them after the
 * project's fix prompt.
 */
export function boardCiFixPromptRules(
  failureCount: number,
  options: { readonly triage?: boolean; readonly notFlakyTitle?: string } = {},
): ReadonlyArray<string> {
  // T3o (T3O-126): a flake never stops a card; the fix agent is the board's flake check.
  const flakyRules = [
    "Before fixing a failing test from a script step, re-run that test alone with the project's own test runner. Re-run its whole file instead when this card's diff touches that test file or any test setup, fixture or helper file. With more than 10 failures in one step, re-run 3 first: if any fails, treat the step's failures as real. Only a test you re-ran yourself and saw pass is flaky: never extrapolate from a sample, and mark `more` flaky only when you re-ran every failure it covers. Afterwards `git status` must be clean: revert anything the re-runs wrote.",
    'A test that passes when re-run alone is a flake: mark its issue "flaky" with its `title` (`file › name`), `file`, the `repro` command you ran, and `inDiff` (whether this card\'s diff touches it). Do not edit a flake outside this card\'s diff: the board files it as its own bug card. A flake inside this card\'s diff is a real failure of this card, never "flaky".',
    "Agent and forge-checks steps are never flaky.",
    ...(options.notFlakyTitle === undefined
      ? []
      : [
          `This card exists to fix the flaky test \`${options.notFlakyTitle}\`: it is never flaky here. Fix it.`,
        ]),
  ];
  if (options.triage === true) {
    return [
      "This is a flaky check, not a fix: the card's fix attempts are used up. Only re-run the failing tests and report.",
      ...flakyRules,
      "",
      `Complete with outcome "succeeded" and a payload shaped ${BOARD_CI_FIX_PAYLOAD_SHAPE}, giving every issue by its id. Use "flaky" only when every issue is flaky. When any failure is real, edit nothing and use "cannot-fix" with a \`finding\` naming it.`,
    ];
  }
  return [
    ...(failureCount > 1
      ? ["Later failures may be caused by earlier ones. Work through them in order."]
      : []),
    ...flakyRules,
    "Updating a test that this card's change made out of date is fine. Never delete, skip or loosen a check to hide a real failure.",
    "If a failure also happens on the base branch, still fix it, in its own commit. Neither that, nor the fix being large or needing you to choose a behaviour, is a reason for cannot-fix: choose what the tests and specs point to and say why in the commit message.",
    "",
    `Do not run the CI steps yourself to finish: the board re-runs every step from the top after you report. Complete with outcome "succeeded" and a payload shaped ${BOARD_CI_FIX_PAYLOAD_SHAPE}, giving every issue by its id. Use "fixed" once your fixes are committed and pushed (give \`fixedSha\`), or with nothing to commit when a failure looks transient and a re-run should clear it. Use "flaky" only when every issue is flaky and you changed nothing: the pass carries on from where it stopped. When some are flaky and some real, fix the real ones, mark the others "flaky" and use "fixed". Use "cannot-fix", with a \`finding\` saying why, only when a human is certainly needed: an issue that can't be fixed from this worktree, or only by hiding it. Still fix and push the others, and mark each issue "resolved", "flaky" or "cannot-fix".`,
  ];
}

/**
 * The CI fix agent's step body. The board runs the steps and the agent only fixes,
 * so it is told what failed rather than asked to find out.
 */
export function composeBoardCiFixPrompt(input: {
  readonly prompt: string;
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Every failed step of the pass, in step order; at least one. */
  readonly failures: ReadonlyArray<BoardCiFixFailure>;
  readonly issues: ReadonlyArray<{
    readonly id: string;
    readonly stepName: string;
    readonly title: string;
    readonly file?: string;
    readonly line?: number;
    readonly detail?: string;
  }>;
  /** A flaky-only check, run once the fixes are used up (T3O-126). */
  readonly triage?: boolean;
  /** A flake card's own target test, which is never flaky. */
  readonly notFlakyTitle?: string;
  /** T3o (T3O-130): steps a human skipped this CI visit. */
  readonly skipped?: ReadonlyArray<string>;
}): string {
  const { failures, issues } = input;
  // Script-flagged flakes beside real failures: listed so the agent leaves them alone.
  const flagged = failures.flatMap((failure) =>
    (failure.result?.failures ?? []).flatMap((entry) => {
      const flake = entry as { readonly title?: unknown; readonly flaky?: unknown };
      return flake.flaky === true && typeof flake.title === "string"
        ? [`- ${failure.stepName}: ${flake.title}`]
        : [];
    }),
  );
  const tailBudget = Math.floor(BOARD_CI_FIX_TAIL_BUDGET / Math.max(1, failures.length));
  const where = (issue: { readonly file?: string; readonly line?: number }) =>
    issue.file === undefined
      ? ""
      : ` (${issue.file}${issue.line === undefined ? "" : `:${issue.line}`})`;
  const failedSteps =
    failures.length === 1
      ? `CI step "${failures[0]!.stepName}" failed.`
      : `${failures.length} CI steps failed: ${failures.map((failure) => `"${failure.stepName}"`).join(", ")}.`;
  const blocks = failures.flatMap((failure) => {
    const ended =
      failure.status === "timed-out"
        ? "timed out and was killed"
        : `exited with code ${failure.exitCode ?? "unknown"}`;
    const tail = lastLinesWithin(failure.tail, tailBudget);
    const summary = failure.result?.summary ?? null;
    return [
      "",
      `## ${failure.stepName}`,
      ...(failure.headline == null
        ? []
        : [`What failed: ${boardCiHeadlineLead(failure.headline)}`]),
      `\`${failure.command}\` ${ended}.`,
      ...(failure.logPath === null ? [] : [`The full log is at \`${failure.logPath}\`.`]),
      ...(summary === null ? [] : [`The step reported: ${summary}`]),
      ...(failure.cpuPressure === undefined
        ? []
        : [
            failure.underLoad === true
              ? `It ran with the host under load (CPU pressure ${Math.round(failure.cpuPressure)} %). A timeout here may be the host's load, not the code: if the test passes when re-run alone, report it flaky rather than loosening a timeout.`
              : `It ran at host CPU pressure ${Math.round(failure.cpuPressure)} %.`,
          ]),
      "The last lines of its output:",
      "```",
      tail.length > 0 ? tail : "(no output)",
      "```",
    ];
  });
  return [
    input.prompt,
    "",
    input.triage === true
      ? `${failedSteps} The card's ${input.maxAttempts} fix attempts are used up; this is a flaky check.`
      : `${failedSteps} This is fix attempt ${input.attempt} of ${input.maxAttempts}.`,
    "",
    ...(input.skipped === undefined || input.skipped.length === 0
      ? []
      : [
          `Skipped by a human this visit: ${input.skipped.map((name) => `"${name}"`).join(", ")}. Failures after them may come from the skip.`,
          "",
        ]),
    `The issues to ${input.triage === true ? "check" : "fix"} (${issues.length}):`,
    ...issues.map(
      (issue, index) =>
        `${index + 1}. [${issue.id}] ${issue.stepName}: ${issue.title}${where(issue)}${issue.detail === undefined ? "" : `: ${clipIssueDetail(issue.detail)}`}`,
    ),
    ...(flagged.length === 0
      ? []
      : [
          "",
          "Flaky, not yours: leave alone. The script saw these fail and then pass on a re-run; the board files them as bug cards:",
          ...flagged,
        ]),
    ...blocks,
    "",
    ...boardCiFixPromptRules(failures.length, {
      ...(input.triage === true ? { triage: true } : {}),
      ...(input.notFlakyTitle === undefined ? {} : { notFlakyTitle: input.notFlakyTitle }),
    }),
  ].join("\n");
}
