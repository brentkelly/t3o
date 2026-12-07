/**
 * T3O-151: the adjudicator settles review disagreements by default. Pins the setting, the
 * carry's `decidedBy`, the auto-settle eligibility rules (the termination guarantee), the
 * completion refusals per mode, the prompts per mode, the server-written decisions and the
 * review-settle gate predicate.
 */
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  BOARD_DECISIONS_PER_CALL_MAX,
  BOARD_REVIEW_ESCALATION_DELEGATED_REFUSAL,
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  BoardCardReviewOverrides,
  BoardReviewCarry,
  BoardSettings,
  BoardStageExecutionPatch,
  BoardStageExecutionReview,
  DEFAULT_BOARD_SETTINGS,
  EMPTY_BOARD_STATE,
  boardReviewAdjudicationDecisions,
  boardReviewAutoSettleable,
  boardReviewBlockedOutcomeRefusal,
  boardReviewCompletionDefect,
  boardReviewLoopWalk,
  boardReviewQuestionAnswer,
  boardReviewStuckState,
  resolveBoardReviewDisagreements,
  resolveBoardStageExecution,
  type BoardCard,
  type BoardCardStepState,
  type BoardReviewStuckFinding,
  type BoardStepCompletion,
} from "./board.ts";
import {
  boardBlockedInstruction,
  boardReviewPhaseProtocol,
  composeBoardReviewFollowUpPrompt,
  composeBoardReviewPhasePrompt,
  composeStepPrompt,
} from "./boardEnvelope.ts";
import { boardGateDue } from "./boardGates.ts";
import { ProjectId } from "./baseSchemas.ts";

const cardId = BoardCardId.make("card-1");
const project = ProjectId.make("project-1");
const decodeReviewStage = Schema.decodeUnknownSync(BoardStageExecutionReview);
const decodeOverrides = Schema.decodeUnknownSync(BoardCardReviewOverrides);
const decodeCarry = Schema.decodeUnknownSync(BoardReviewCarry);
const decodePatch = Schema.decodeUnknownSync(BoardStageExecutionPatch);
const decodeSettings = Schema.decodeUnknownSync(BoardSettings);
const encodeSettings = Schema.encodeSync(BoardSettings);

const completion = (stepId: string, payload: unknown): BoardStepCompletion => ({
  cardId,
  stepId,
  outcome: "succeeded",
  summary: `did ${stepId}`,
  payload: JSON.stringify(payload),
  threadId: null,
  completedAt: "2026-12-01T00:00:00.000Z",
});
const sha = (round: number) => `c0ffee${round}`;
const review = (round: number, ids: ReadonlyArray<string>, severity = "critical") =>
  completion(`review@${round}`, {
    reviewedSha: sha(round),
    findings: ids.map((id) => ({
      id,
      severity,
      file: "src/x.ts",
      line: 3,
      title: `${id} thing`,
      detail: "",
    })),
  });
const triage = (phase: "triage" | "retriage", round: number, actions: Record<string, string>) =>
  completion(`${phase}@${round}`, {
    fixedSha: sha(round),
    dispositions: Object.entries(actions).map(([findingId, action]) => ({
      findingId,
      action,
      note: `${action} it`,
    })),
  });
const adjudicate = (
  phase: "adjudicate" | "readjudicate",
  round: number,
  verdicts: Record<string, string>,
) =>
  completion(`${phase}@${round}`, {
    verdicts: Object.entries(verdicts).map(([findingId, verdict]) => ({
      findingId,
      verdict,
      note: `ruled ${verdict}`,
    })),
    anotherRound: true,
  });

/** A legacy round that ran every phase and simply continues to the next. */
const ranOn = (round: number) => [
  review(round, [`r${round}`]),
  completion(`triage@${round}`, { fixedSha: sha(round), dispositions: [] }),
  completion(`adjudicate@${round}`, { verdicts: [] }),
];

/** A round where triage and the adjudicator still disagree after the second pass. */
const deadlocked = (round: number, id = "f1") => [
  ...Array.from({ length: round - 1 }, (_, index) => ranOn(index + 1)).flat(),
  review(round, [id]),
  triage("triage", round, { [id]: "rejected" }),
  adjudicate("adjudicate", round, { [id]: "rejection-unjustified" }),
  triage("retriage", round, { [id]: "rejected" }),
  adjudicate("readjudicate", round, { [id]: "rejection-unjustified" }),
];

const carry = (
  round: number,
  decidedBy?: "human" | "adjudicator" | "agent",
  origRound = round - 1,
) => ({
  [String(round)]: decodeCarry({
    ruling: "fix",
    note: null,
    ...(decidedBy === undefined ? {} : { decidedBy }),
    findings: [
      {
        findingId: `carried:r${origRound}:f1`,
        origRound,
        severity: "critical",
        title: "f1 thing",
        file: "src/x.ts",
        line: 3,
        detail: "",
        rulingNote: "ruled rejection-unjustified",
      },
    ],
  }),
});

const stuckOf = (
  completions: ReadonlyArray<BoardStepCompletion>,
  overrides: Partial<BoardCardReviewOverrides> = {},
) => boardReviewStuckState({ completions, overrides: decodeOverrides(overrides) });

describe("the setting", () => {
  it("defaults to the adjudicator, so existing boards switch over with no migration", () => {
    expect(decodeReviewStage({ kind: "review" }).disagreements).toBe("adjudicator");
    expect(decodeReviewStage({ kind: "review", disagreements: "human" }).disagreements).toBe(
      "human",
    );
    expect(
      resolveBoardReviewDisagreements(DEFAULT_BOARD_SETTINGS, EMPTY_BOARD_STATE, project),
    ).toBe("adjudicator");
  });

  it("a project's t3o.json can override it", () => {
    expect(decodePatch({ disagreements: "human" }).disagreements).toBe("human");
    const projectConfig = {
      overrides: { [BOARD_SEED_STAGE_IDS.review]: { disagreements: "human" as const } },
    };
    const exec = resolveBoardStageExecution(
      DEFAULT_BOARD_SETTINGS,
      BOARD_SEED_STAGE_IDS.review,
      projectConfig as never,
    );
    expect((exec as { disagreements: string }).disagreements).toBe("human");
  });
});

describe("boardReviewAutoSettleable", () => {
  const settleable = (
    completions: ReadonlyArray<BoardStepCompletion>,
    overrides: Partial<BoardCardReviewOverrides> = {},
    rounds = 5,
  ) => {
    const stuck = stuckOf(completions, overrides);
    if (stuck === null) return null;
    return boardReviewAutoSettleable({ stuck, overrides: decodeOverrides(overrides), rounds });
  };

  it("a second-pass deadlock within budget settles", () => {
    expect(settleable(deadlocked(1))).toBe(true);
    expect(stuckOf(deadlocked(1))?.findings[0]?.deadlock).toBe(true);
  });

  it("a deadlock in the last budgeted round settles once; above the budget it waits", () => {
    expect(settleable(deadlocked(5), {}, 5)).toBe(true);
    expect(settleable(deadlocked(6), {}, 5)).toBe(false);
  });

  it("reads the requested budget, not the effective one", () => {
    // A card override of 2 rounds: round 3 is past it, even though rounds started floors
    // the effective budget at 3.
    expect(settleable(deadlocked(3), { rounds: 2, runThroughRound: 3 }, 5)).toBe(false);
    expect(settleable(deadlocked(2), { rounds: 2 }, 5)).toBe(true);
  });

  it("never overrides a pending Advance after this round", () => {
    expect(settleable(deadlocked(1), { stopAfterRound: 1 })).toBe(false);
  });

  it("a legacy escalation waits for a human", () => {
    const escalated = [
      review(1, ["f1"]),
      triage("triage", 1, { f1: "rejected" }),
      adjudicate("adjudicate", 1, { f1: "escalated" }),
    ];
    expect(settleable(escalated)).toBe(false);
  });

  it("a carried finding still disputed waits for a human: no second automatic carry", () => {
    const completions = [
      ...deadlocked(1),
      review(2, []),
      triage("triage", 2, { "carried:r1:f1": "rejected" }),
      adjudicate("adjudicate", 2, { "carried:r1:f1": "rejection-unjustified" }),
      triage("retriage", 2, { "carried:r1:f1": "rejected" }),
      adjudicate("readjudicate", 2, { "carried:r1:f1": "rejection-unjustified" }),
    ];
    const overrides = {
      carriedFindings: carry(2, "adjudicator"),
      stuckWaivedThrough: 1,
      runThroughRound: 2,
    };
    expect(stuckOf(completions, overrides)?.round).toBe(2);
    expect(settleable(completions, overrides)).toBe(false);
  });

  it("a stuck round mixing a deadlock with another kind of stuck waits for a human", () => {
    const stuck = stuckOf(deadlocked(1))!;
    const other: BoardReviewStuckFinding = {
      ...stuck.findings[0]!,
      findingId: "f2",
      deadlock: false,
    };
    expect(
      boardReviewAutoSettleable({
        stuck: { round: 1, findings: [...stuck.findings, other] },
        overrides: null,
        rounds: 5,
      }),
    ).toBe(false);
  });
});

describe("a carry's decidedBy", () => {
  it("absent decodes as a human's carry", () => {
    expect(carry(2)["2"]!.decidedBy).toBeUndefined();
  });

  const rejectedThenJustified = [
    ...deadlocked(1),
    review(2, []),
    triage("triage", 2, { "carried:r1:f1": "rejected" }),
    adjudicate("adjudicate", 2, { "carried:r1:f1": "rejection-justified" }),
  ];

  it("an adjudicator-ordered fix shown impossible settles the round", () => {
    const walk = boardReviewLoopWalk({
      completions: rejectedThenJustified,
      maxRounds: 5,
      stopAfterRound: null,
      runThroughRound: 2,
      carriedFindings: carry(2, "adjudicator"),
      stuckWaivedThrough: 1,
    });
    expect(walk.status).not.toBe("stuck");
  });

  it("a human-ordered fix may not be rejected that way", () => {
    for (const decidedBy of [undefined, "human", "agent"] as const) {
      const walk = boardReviewLoopWalk({
        completions: rejectedThenJustified,
        maxRounds: 5,
        stopAfterRound: null,
        runThroughRound: 2,
        carriedFindings: carry(2, decidedBy),
        stuckWaivedThrough: 1,
      });
      expect(walk.status).toBe("stuck");
    }
  });

  it("the completion handler allows rejection-justified only on an adjudicator-ordered fix", () => {
    const completions = [
      ...deadlocked(1),
      review(2, []),
      triage("triage", 2, { "carried:r1:f1": "rejected" }),
    ];
    const payload = JSON.stringify({
      verdicts: [{ findingId: "carried:r1:f1", verdict: "rejection-justified", note: "can't" }],
      anotherRound: false,
    });
    const defect = (decidedBy?: "adjudicator" | "human") =>
      boardReviewCompletionDefect({
        stepId: "adjudicate@2",
        payload,
        completions,
        carriedFindings: carry(2, decidedBy),
      });
    expect(defect("adjudicator")).toBeNull();
    expect(defect("human")).toMatch(/A human ordered 'carried:r1:f1' fixed/);
  });
});

describe("refusing escalation", () => {
  const completions = [review(1, ["f1"]), triage("triage", 1, { f1: "rejected" })];
  const payload = JSON.stringify({
    verdicts: [{ findingId: "f1", verdict: "escalated", note: "needs the owner" }],
    anotherRound: true,
  });
  const defect = (disagreements?: "adjudicator" | "human") =>
    boardReviewCompletionDefect({
      stepId: "adjudicate@1",
      payload,
      completions,
      carriedFindings: {},
      ...(disagreements === undefined ? {} : { disagreements }),
    });

  it("is refused when the adjudicator settles disagreements", () => {
    expect(defect("adjudicator")).toBe(BOARD_REVIEW_ESCALATION_DELEGATED_REFUSAL);
  });

  it("is allowed when a human settles them", () => {
    expect(defect("human")).toBeNull();
    expect(defect()).toBeNull();
  });

  it("blocked and question replies never mention escalation in adjudicator mode", () => {
    expect(boardReviewBlockedOutcomeRefusal("adjudicate@1", "adjudicator")).not.toMatch(
      /`escalated` verdict with/,
    );
    expect(boardReviewQuestionAnswer("readjudicate@1", "adjudicator")).not.toMatch(/escalated/);
    expect(boardReviewQuestionAnswer("readjudicate@1")).toMatch(/escalated/);
    expect(boardBlockedInstruction("adjudicate@1", "adjudicator")).not.toMatch(/escalated/);
  });
});

describe("prompts per mode", () => {
  const phase = (disagreements?: "adjudicator" | "human") =>
    composeBoardReviewPhasePrompt({
      phase: "adjudicate",
      round: 1,
      rounds: 5,
      prompt: "Adjudicate.",
      ...(disagreements === undefined ? {} : { disagreements }),
    });

  it("human mode is unchanged", () => {
    expect(phase("human")).toBe(phase());
    expect(phase()).toMatch(/rejection-unjustified, escalated\./);
  });

  it("adjudicator mode delegates every disagreement and drops escalated", () => {
    const text = phase("adjudicator");
    expect(text).not.toMatch(/escalated\./);
    expect(text).toMatch(/The owner has delegated every disagreement to you/);
    expect(text).toMatch(/brief is evidence, not the final word/);
    expect(text).toMatch(/board_record_decisions/);
    expect(text).toMatch(/board_create_card/);
    expect(
      boardReviewPhaseProtocol({ phase: "adjudicate", round: 1, disagreements: "adjudicator" }),
    ).not.toMatch(/rejection-unjustified, escalated/);
  });

  it("the re-adjudication says what still ruling against triage does", () => {
    const followUp = (disagreements: "adjudicator" | "human") =>
      composeBoardReviewFollowUpPrompt({
        phase: "readjudicate",
        round: 1,
        rounds: 5,
        prompt: "Adjudicate.",
        findings: [],
        disagreements,
      });
    expect(followUp("adjudicator")).toMatch(/the board orders the finding fixed in the next round/);
    expect(followUp("adjudicator")).not.toMatch(/before a human is called/);
    expect(followUp("human")).toMatch(/before a human is called/);
  });

  it("an adjudicator-ordered carried fix is the last word", () => {
    const text = composeBoardReviewPhasePrompt({
      phase: "adjudicate",
      round: 2,
      rounds: 5,
      prompt: "Adjudicate.",
      disagreements: "adjudicator",
      carried: [
        {
          finding: {
            id: "carried:r1:f1",
            severity: "critical",
            file: "src/x.ts",
            line: 3,
            title: "f1 thing",
            detail: "",
            carried: true,
            carriedBy: "adjudicator",
          },
          triageAction: null,
          triageNote: "",
          rulingVerdict: null,
          rulingNote: "",
          retriageAction: null,
          retriageNote: "",
        },
      ],
    });
    expect(text).toMatch(/The adjudicator ruled these findings must be fixed/);
    expect(text).toMatch(/This is the last word on them/);
    expect(text).not.toMatch(/A human ordered/);
  });

  it("the step postamble words a review step's blocked line by mode", () => {
    const prompt = (reviewDisagreements?: "adjudicator") =>
      composeStepPrompt({
        card: { key: "T3O-1", title: "x", stage: BOARD_SEED_STAGE_IDS.review },
        stageLabel: "Code review",
        step: { stepId: "adjudicate@1", stepLabel: "Adjudicate", prompt: "p", humanInLoop: false },
        role: "review",
        ...(reviewDisagreements === undefined ? {} : { reviewDisagreements }),
      });
    expect(prompt()).toMatch(/give the `escalated` verdict/);
    expect(prompt("adjudicator")).not.toMatch(/escalated` verdict/);
  });
});

describe("boardReviewAdjudicationDecisions", () => {
  it("leaves a second-pass overruling to the review-settle gate", () => {
    const decisions = boardReviewAdjudicationDecisions({
      stepId: "readjudicate@1",
      payload: JSON.stringify({
        verdicts: [{ findingId: "f1", verdict: "rejection-unjustified", note: "still wrong" }],
        anotherRound: true,
      }),
      completions: deadlocked(1).slice(0, 4),
      carriedFindings: {},
    });
    expect(decisions).toEqual([]);
  });

  it("logs a second-pass accepted rejection only on a critical finding", () => {
    const decisions = boardReviewAdjudicationDecisions({
      stepId: "readjudicate@1",
      payload: JSON.stringify({
        verdicts: [
          { findingId: "f1", verdict: "rejection-justified", note: "triage is right" },
          { findingId: "i1", verdict: "rejection-justified", note: "fine" },
        ],
        anotherRound: false,
      }),
      completions: [
        completion("review@1", {
          reviewedSha: sha(1),
          findings: [
            {
              id: "f1",
              severity: "critical",
              file: "src/x.ts",
              line: 3,
              title: "f1 thing",
              detail: "",
            },
            { id: "i1", severity: "improvement", file: null, line: null, title: "i1", detail: "" },
          ],
        }),
      ],
      carriedFindings: {},
    });
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.question).toMatch(/critical finding f1 thing \(src\/x\.ts:3\)/);
    expect(decisions[0]!.decision).toBe("rejection-justified: triage is right");
    expect(decisions[0]!.flag).toBe("important");
    expect(decisions[0]!.decidedBy).toBe("agent");
  });

  it("folds rulings past the per-call cap into one final entry that counts them", () => {
    const ids = Array.from({ length: BOARD_DECISIONS_PER_CALL_MAX + 2 }, (_, index) => `f${index}`);
    const decisions = boardReviewAdjudicationDecisions({
      stepId: "readjudicate@1",
      payload: JSON.stringify({
        verdicts: ids.map((findingId) => ({
          findingId,
          verdict: "rejection-justified",
          note: "fine",
        })),
        anotherRound: false,
      }),
      completions: [review(1, ids)],
      carriedFindings: {},
    });
    expect(decisions).toHaveLength(BOARD_DECISIONS_PER_CALL_MAX);
    const last = decisions.at(-1)!;
    expect(last.question).toMatch(/3 more rulings/);
    expect(last.decision).toBe(
      [0, 1, 2]
        .map((offset) => `f${BOARD_DECISIONS_PER_CALL_MAX - 1 + offset}: rejection-justified`)
        .join("; "),
    );
  });

  it("logs a first-pass accepted rejection only on a critical finding", () => {
    const payload = JSON.stringify({
      verdicts: [
        { findingId: "c1", verdict: "rejection-justified", note: "fine" },
        { findingId: "i1", verdict: "rejection-justified", note: "fine" },
        { findingId: "c2", verdict: "fix-upheld", note: "fixed" },
      ],
      anotherRound: false,
    });
    const completions = [
      completion("review@1", {
        reviewedSha: sha(1),
        findings: [
          { id: "c1", severity: "critical", file: null, line: null, title: "c1", detail: "" },
          { id: "i1", severity: "improvement", file: null, line: null, title: "i1", detail: "" },
          { id: "c2", severity: "critical", file: null, line: null, title: "c2", detail: "" },
        ],
      }),
    ];
    const decisions = boardReviewAdjudicationDecisions({
      stepId: "adjudicate@1",
      payload,
      completions,
      carriedFindings: {},
    });
    expect(decisions.map((d) => d.question)).toEqual([
      "Review round 1: accept triage's rejection of the critical finding c1?",
    ]);
  });

  it("clips long text to the decision caps", () => {
    const note = "x".repeat(5000);
    const decisions = boardReviewAdjudicationDecisions({
      stepId: "readjudicate@1",
      payload: JSON.stringify({
        verdicts: [{ findingId: "f1", verdict: "rejection-justified", note }],
        anotherRound: false,
      }),
      completions: deadlocked(1).slice(0, 4),
      carriedFindings: {},
    });
    expect(decisions[0]!.decision.length).toBeLessThanOrEqual(600);
  });

  it("logs nothing for triage or review steps", () => {
    expect(
      boardReviewAdjudicationDecisions({
        stepId: "triage@1",
        payload: "{}",
        completions: [],
        carriedFindings: {},
      }),
    ).toEqual([]);
  });
});

describe("the review-settle gate", () => {
  const card = (overrides: Partial<BoardCard> = {}): BoardCard =>
    ({
      id: cardId,
      key: "T3O-1",
      cardNumber: 1,
      projectId: project,
      labels: [],
      stage: BOARD_SEED_STAGE_IDS.review,
      pullRequest: null,
      pullRequestHistory: [],
      pullRequestFloor: null,
      reviewOverrides: null,
      modelOverrides: null,
      splitRationale: null,
      baseBranch: null,
      scheduledStartAt: null,
      autoPlanSetting: null,
      autoSignOffSetting: null,
      autoBuildSetting: null,
      autoMergeSetting: null,
      autoMergeHold: null,
      mergeStrategy: null,
      priority: "normal",
      pinnedWorkerId: null,
      placedWorkerId: null,
      workerMove: null,
      placementOrphaned: null,
      ci: null,
      ciLastOutcome: null,
      ciRoundTrips: 0,
      resources: null,
      orderKey: "mmmm",
      title: "A card",
      briefRef: "brief",
      dependsOn: [],
      parentCardId: null,
      sourcePlanId: null,
      group: null,
      attachments: [],
      threadLinks: [],
      externalRef: null,
      worktree: null,
      blocked: false,
      humanInLoop: null,
      archivedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      ...overrides,
    }) as BoardCard;
  const encoded = encodeSettings(DEFAULT_BOARD_SETTINGS);
  const humanSettings = decodeSettings({
    ...encoded,
    pipeline: {
      ...encoded.pipeline,
      [BOARD_SEED_STAGE_IDS.review]: { kind: "review", disagreements: "human" },
    },
  });
  const step = (status: BoardCardStepState["status"]) =>
    ({ cardId, stepId: "readjudicate@1", status }) as BoardCardStepState;
  const due = (input: {
    readonly completions: ReadonlyArray<BoardStepCompletion>;
    readonly settings?: typeof DEFAULT_BOARD_SETTINGS;
    readonly step?: BoardCardStepState;
    readonly card?: BoardCard;
  }) =>
    boardGateDue({
      board: {
        ...EMPTY_BOARD_STATE,
        cards: [input.card ?? card()],
        stepCompletions: [...input.completions],
        stepStates: input.step === undefined ? [] : [input.step],
      },
      card: input.card ?? card(),
      settings: input.settings ?? DEFAULT_BOARD_SETTINGS,
    })?.gate ?? null;

  it("is due on a deadlocked card when the adjudicator settles disagreements", () => {
    expect(due({ completions: deadlocked(1) })).toBe("review-settle");
    expect(due({ completions: deadlocked(1), step: step("succeeded") })).toBe("review-settle");
  });

  it("is not due when a human settles them", () => {
    expect(due({ completions: deadlocked(1), settings: humanSettings })).toBeNull();
  });

  it("is not due while a step runs, or when the loop is not stuck", () => {
    expect(due({ completions: deadlocked(1), step: step("running") })).toBeNull();
    expect(due({ completions: deadlocked(1).slice(0, 3) })).toBeNull();
  });

  it("is not due once the round is passed", () => {
    const passed = card({
      reviewOverrides: decodeOverrides({
        stuckWaivedThrough: 1,
        runThroughRound: 2,
        carriedFindings: carry(2, "adjudicator"),
      }),
    });
    expect(due({ completions: deadlocked(1), card: passed })).toBeNull();
  });

  it("settles a group in review the same way", () => {
    const group = card({ group: {} as BoardCard["group"] });
    expect(due({ completions: deadlocked(1), card: group })).toBe("review-settle");
  });
});
