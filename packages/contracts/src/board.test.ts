/**
 * `BoardCardShell` rides every snapshot and reconnect, so its serialized size is a contract.
 * A regression is invisible on localhost and obvious on a phone on cellular.
 */
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  BOARD_GATES,
  boardCardEffectivePriority,
  BoardStageExecution,
  resolveBoardReviewTierModel,
  resolveBoardReviewTierRuntimeMode,
  boardPullRequestPredatesCard,
  BoardCardStepState,
  BOARD_CARD_LABELS_MAX,
  BOARD_CI_MAX_STEPS,
  BOARD_CI_SHELL_FINDING_MAX,
  BOARD_CI_SHELL_STEP_NAME_MAX,
  BOARD_CI_SHELL_PROGRESS_MESSAGE_MAX,
  boardCardCiSteps,
  BOARD_THREAD_TODO_CURRENT_MAX_BYTES,
  BOARD_THREAD_TODO_ITEMS_MAX,
  boardThreadTodosComplete,
  boardThreadTodoSummary,
  BOARD_CARD_SHELL_TITLE_MAX_BYTES,
  BOARD_LABEL_NAME_MAX_LENGTH,
  BOARD_SEED_STAGE_IDS,
  boardCardAutoMergeArmed,
  boardShellAutoMergeArmedByCard,
  boardCardAutoMergeGaveUp,
  BoardSettings,
  DEFAULT_BOARD_SETTINGS,
  BOARD_AUTOMATION_BOARD_WIDE_MERGE_REASON,
  resolveBoardCardAutomationIn,
  boardCardPlanningFinished,
  isBoardCardAutoMergeSoft,
  boardStageBeforeBuild,
  boardModelSelectionOfOverride,
  isBoardCardBaseBranchShape,
  isBoardCardBaseRetargeted,
  isBoardCardScheduleDue,
  isEmptyBoardCardModelOverrides,
  resolveBoardCardEffectiveBase,
  resolveBoardCardMergeStrategy,
  resolveBoardCardStageModelOverride,
  BoardCardId,
  boardCardArchiveNeedsConfirmation,
  boardCardShellFromCard,
  BoardCardShell,
  BoardStageExecutionReview,
  DEFAULT_BOARD_REVIEW_PHASE_PROMPT,
  RETIRED_BOARD_REVIEW_PHASE_PROMPTS,
  BoardStageExecutionBuild,
  DEFAULT_BOARD_TRIAGE_PHASE_PROMPT,
  RETIRED_BOARD_TRIAGE_PHASE_PROMPTS,
  DEFAULT_BOARD_SUBMIT_PROMPT,
  RETIRED_BOARD_SUBMIT_PROMPTS,
  BoardLabelId,
  BoardLabelName,
  boardAppendOrderKey,
  boardArrivalOrderKey,
  boardColumnOrderKeys,
  boardPrependOrderKey,
  boardOrderKeyBetween,
  BoardStageId,
  LEGACY_BOARD_CARD_ORDER_KEY,
  boardBuildHumanInLoop,
  BOARD_ATTENTION_SETTLE_MS,
  boardCardAttention,
  boardStallIsWaiting,
  boardCardChildAttentionLabel,
  boardCardChildRunningLabel,
  deriveBoardCardChildAttention,
  deriveBoardCardChildRunning,
  isBoardCardAwaitingPermission,
  isBoardCardWorking,
  boardCardWorkingLabel,
  isBoardConflictFixLive,
  isBoardChecksFixLive,
  BoardCardPullRequest,
  boardCardPullRequestIsOpenDraft,
  boardCardPullRequestsEqual,
  boardSelectedStepLabel,
  reviewStepLabel,
  BOARD_REVIEW_PHASE_IDS,
  BOARD_CONFLICT_STEP_LABEL,
  BOARD_CHECKS_FIX_STEP_LABEL,
  BOARD_STEP_STATUSES,
  boardCardPendingSplit,
  boardCardShellPendingSplit,
  boardCardAutoArchiveDue,
  boardCardUnfinishedChildren,
  boardSubBoardFloorStage,
  BoardPlanId,
  BOARD_SEED_STAGES,
  deriveBoardCardBlocked,
  deriveBoardCardPlanProgress,
  deriveBoardCardThreadState,
  EMPTY_BOARD_STATE,
  liveBoardCardDependents,
  makeBoardCardShell,
  emptyBoardCardMergeStay,
  unmetBoardCardDependencies,
  BoardCard,
  type BoardPlan,
  type BoardCardGroup,
  type BoardState,
  BoardShellSnapshot,
  DEFAULT_BOARD_MERGE_STAGE_EXECUTION,
} from "./board.ts";
import {
  boardGroupFlagsTurnedOn,
  boardNextGroupSettings,
  defaultBoardCardGroup,
} from "./boardGroups.ts";
import { boardGateDue } from "./boardGates.ts";
import { boardMergeQueueHeads, boardMergeQueueOrder } from "./boardMergeQueue.ts";
import { BoardWorkerId } from "./boardWorkers.ts";
import type {
  BoardCardAutoMergeHold,
  BoardCardCi,
  BoardCardCiPhase,
  BoardCardWorktree,
} from "./board.ts";
import { BOARD_USAGE_SHELL_PROVIDERS_MAX, boardCardUsageSummaryFromRows } from "./boardUsage.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const encodeShell = Schema.encodeUnknownSync(BoardCardShell);
const decodeShell = Schema.decodeUnknownSync(BoardCardShell);
const encodeSnapshot = Schema.encodeUnknownSync(BoardShellSnapshot);
const decodeStepState = Schema.decodeUnknownSync(BoardCardStepState);
const decodeSettings = Schema.decodeSync(BoardSettings);
const decodeWorkerId = Schema.decodeSync(BoardWorkerId);
const decodeCard = Schema.decodeUnknownSync(BoardCard);
const encodeCard = Schema.encodeSync(BoardCard);

const utf8Bytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

// T3o (T3O-158): each inbox card's share, reserved so parallel builds pass alone and together.
// A card that needs more than its share raises it with its own measurement.
const INBOX_SHELL_ALLOWANCE = {
  a1: 82, // stageEnteredAt (43, every card in a stage) and parkedAt (39), measured
  a2: 64, // suspension
  b: 64, // the park union keys
  c: 79, // stallSince (40) and focusedAt (39), measured
};

/**
 * A hard ceiling, measured with every optional field populated. Past it, a change added bytes
 * to every card on every reconnect; raise it only for key-optional fields that cost an
 * ordinary card zero (the linear-growth test measures those).
 */
const BOARD_CARD_SHELL_BYTE_BUDGET =
  1504 + Object.values(INBOX_SHELL_ALLOWANCE).reduce((sum, bytes) => sum + bytes, 0);

/** Five UUID-length label ids: a card at exactly `BOARD_CARD_LABELS_MAX`,
    the worst case the shell must lay out for. */
const labelIdsAtCap = Array.from({ length: BOARD_CARD_LABELS_MAX }, (_, index) =>
  BoardLabelId.make(`label-${String(index)}b8a2c3d-4e5f-6789-abcd-ef0123456789`),
);

/** Worst case: every optional populated (review stage), long ids, labels at
    the cap, and the title at exactly `BOARD_CARD_SHELL_TITLE_MAX_BYTES`. */
const fullyPopulatedShell = {
  cardId: BoardCardId.make("0b8a2c3d-4e5f-6789-abcd-ef0123456789"),
  key: "T3O-1234",
  projectId: ProjectId.make("project-0b8a2c3d-4e5f-6789-abcd-ef0123456789"),
  labelIds: labelIdsAtCap,
  stage: BOARD_SEED_STAGE_IDS.review,
  orderKey: "mmmmzz",
  title: "t".repeat(BOARD_CARD_SHELL_TITLE_MAX_BYTES),
  blocked: true,
  dependencyCount: 12,
  hasBrief: true,
  // Never populated on the live snapshot (archived cards leave it), but
  // the archive page reuses this shell — so the budget is measured against a
  // populated timestamp rather than the null every live card sends.
  archivedAt: "2026-01-01T00:00:00.000Z",
  hasPr: true,
  attachmentCount: 42,
  queued: true,
  stalled: true,
  stepRunning: true,
  stepAwaiting: "stopped",
  stepConflictFix: true,
  held: true,
  threadState: "waiting",
  awaitingInput: true,
  activeThreadId: ThreadId.make("thread-0b8a2c3d-4e5f-6789-abcd-ef0123456789"),
  briefHasImage: true,
  planCount: 24,
  planTotal: 24,
  planDone: 12,
  prNumber: 48213,
  // Populated: the budget is measured against a card that IS
  // scheduled, so the field is proven to fit in the worst case rather than
  // only in the absent-key case every unscheduled card sends.
  scheduledStartAt: "2026-01-01T00:00:00.000Z",
  priority: "urgent",
  // Populated for the same reason: the budget is measured against a
  // card with every Automation toggle set, not only the inheriting case.
  autoPlanSetting: true,
  autoBuildSetting: true,
  autoMergeSetting: true,
  autoPlanPending: true,
  splitApproved: true,
  // T3o: within A2's allowance (T3O-159).
  suspension: "someday",
  // T3o: within B's allowance (T3O-160): a dated park, its largest form.
  park: ["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
  // Populated for the same reason: the budget is measured
  // against a card whose merge is held, not only against the absent-key case
  // every healthy card sends.
  autoMergeHeldSince: "2026-01-01T00:00:00.000Z",
  autoMergeGaveUp: true,
  roundCurrent: 3,
  roundMax: 5,
  stepLabel: "Adjudicating reviewer findings",
  severityCritical: 12,
  severityImprovement: 34,
  severityNitpick: 56,
  issuesFixed: 78,
  issuesRejected: 90,
  issuesOpen: 12,
  issuesDisputed: 34,
  // T3o (T3O-158): the inbox's wait anchors, populated like every other optional.
  stageEnteredAt: "2026-01-01T00:00:00.000Z",
  parkedAt: "2026-01-01T00:00:00.000Z",
  // T3o: operator inbox C (T3O-161).
  stallSince: "2026-01-01T00:00:00.000Z",
  focusedAt: "2026-01-01T00:00:00.000Z",
} satisfies BoardCardShell;

const typicalCard = (index: number): BoardCard => ({
  id: BoardCardId.make(`card-${String(index).padStart(4, "0")}-4e5f-6789-abcd-ef0123456789`),
  key: `T3O-${index}`,
  cardNumber: index,
  projectId: ProjectId.make("project-0b8a2c3d-4e5f-6789-abcd-ef0123456789"),
  // Labels at the cap on every card, so the linear-growth assertion measures
  // the shell's worst per-card case.
  labels: labelIdsAtCap,
  stage: BOARD_SEED_STAGE_IDS.building,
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
  title: `A realistically sized card title for card number ${index}`,
  briefRef: "brief",
  dependsOn: [],
  parentCardId: null,
  sourcePlanId: null,
  group: null,
  attachments: [],
  threadLinks: [
    {
      threadId: ThreadId.make(`thread-${index}-4e5f-6789-abcd-ef0123456789`),
      role: "build",
      linkedAt: "2026-01-01T00:00:00.000Z",
      tombstonedAt: null,
    },
  ],
  externalRef: null,
  worktree: null,
  blocked: false,
  humanInLoop: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const snapshotWithCards = (count: number): BoardShellSnapshot => ({
  snapshotSequence: count,
  cards: Array.from({ length: count }, (_, index) =>
    boardCardShellFromCard(typicalCard(index + 1)),
  ),
  labels: [],
  stages: [],
  cardThreads: [],
});

describe("BoardCardShell payload discipline", () => {
  it("a card in CI carries its compact step list within a bounded budget (T3O-44)", () => {
    // Only a card IN CI carries `ci`, so this is a per-CI-card cost, not a
    // per-card one: steps are capped at BOARD_CI_MAX_STEPS and their names
    // truncated, and no output or command ever rides the shell.
    const base = typicalCard(1);
    const inCi = boardCardShellFromCard({
      ...base,
      ci: {
        runId: "ci-0b8a2c3d-4e5f-6789-abcd-ef0123456789",
        entry: 3,
        fixAttempts: 2,
        maxFixAttempts: 2,
        phase: "fixing",
        steps: Array.from({ length: BOARD_CI_MAX_STEPS }, (_, index) => ({
          name: `${String(index)}${"x".repeat(200)}`,
          status: "passed" as const,
          startedAt: "2026-01-01T00:00:00.000Z",
          finishedAt: "2026-01-01T00:00:00.000Z",
        })),
      },
      ciLastOutcome: { kind: "skipped", actor: "Someone With A Long Name" },
    });
    const extra =
      utf8Bytes(encodeShell(inCi)) - utf8Bytes(encodeShell(boardCardShellFromCard(base)));
    expect(extra).toBeLessThanOrEqual(2560);
    expect(JSON.stringify(encodeShell(inCi))).not.toContain(
      "x".repeat(BOARD_CI_SHELL_STEP_NAME_MAX + 1),
    );
  });

  it("a card's usage rides the shell bounded, however many providers it ran on (T3O-77)", () => {
    const base = boardCardShellFromCard(typicalCard(1));
    const usage = boardCardUsageSummaryFromRows(
      Array.from({ length: 12 }, (_, index) => ({
        provider: `provider-with-a-long-driver-name-${String(index)}`,
        uncachedInputTokens: 123_456_789,
        cachedInputTokens: 123_456_789,
        cacheCreationTokens: 123_456_789,
        outputTokens: 123_456_789,
        costUsd: 1234.567891,
        turnsReported: 0,
        turnsOverride: 0,
        turnsListPriced: 1,
        turnsUnpriced: 1,
        turnsNoUsage: 0,
        turnsPartial: 0,
      })),
      true,
    );
    expect(usage?.providers).toHaveLength(BOARD_USAGE_SHELL_PROVIDERS_MAX);
    const extra = utf8Bytes(encodeShell({ ...base, usage: usage! })) - utf8Bytes(encodeShell(base));
    expect(extra).toBeLessThanOrEqual(640);
  });

  it("a CI step's progress rides the shell capped, and only while it can show (T3O-60)", () => {
    const progress = {
      message: "m".repeat(500),
      done: 3,
      total: 9,
      at: "2026-01-01T00:00:00.000Z",
    };
    const step = (status: "running" | "failed" | "passed") => ({
      name: "Test",
      status,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: null,
      progress,
      silentSince: "2026-01-01T00:00:00.000Z",
    });
    const [running, failed, passed] = boardCardCiSteps([
      step("running"),
      step("failed"),
      step("passed"),
    ]);
    expect(running!.progress?.message).toHaveLength(BOARD_CI_SHELL_PROGRESS_MESSAGE_MAX);
    expect(running!.progress?.message?.endsWith("…")).toBe(true);
    expect(running!.progress).toMatchObject({ done: 3, total: 9 });
    expect(running!.silentSince).toBe("2026-01-01T00:00:00.000Z");
    expect(failed!.progress?.done).toBe(3);
    expect(passed!.progress).toBeUndefined();
  });

  it("a CI send-back's finding rides the shell capped (T3O-44)", () => {
    const base = typicalCard(1);
    const sentBack = boardCardShellFromCard({
      ...base,
      ciLastOutcome: {
        kind: "sent-back",
        stepName: "Test",
        fixAttemptsUsed: 2,
        finding: "x".repeat(200_000),
        round: 3,
      },
    });
    const extra =
      utf8Bytes(encodeShell(sentBack)) - utf8Bytes(encodeShell(boardCardShellFromCard(base)));
    expect(extra).toBeLessThanOrEqual(BOARD_CI_SHELL_FINDING_MAX + 256);
  });

  it("a card's priority decodes to normal on older payloads and the shell omits normal", () => {
    const { priority: _priority, ...legacy } = typicalCard(1);
    const decoded = decodeCard(encodeCard(legacy as BoardCard));
    expect(decoded.priority).toBe("normal");
    expect("priority" in boardCardShellFromCard(decoded)).toBe(false);
    expect(boardCardShellFromCard({ ...decoded, priority: "low" }).priority).toBe("low");
  });

  it("a group's effective priority is normal whatever it stores", () => {
    expect(boardCardEffectivePriority({ priority: "urgent", group: null })).toBe("urgent");
    expect(boardCardEffectivePriority({})).toBe("normal");
    expect(boardCardEffectivePriority({ priority: "urgent", group: { target: "own" } })).toBe(
      "normal",
    );
  });

  it("stays under the fixed serialized byte budget at full population", () => {
    const bytes = utf8Bytes(encodeShell(fullyPopulatedShell));
    expect(bytes).toBeLessThanOrEqual(BOARD_CARD_SHELL_BYTE_BUDGET);
  });

  it("serializes to scalars plus the one bounded labelIds array — nothing else", () => {
    // Nothing unbounded can hide in a field whose every value is a primitive
    // or null. The one array — `labelIds` — and it is bounded at `BOARD_CARD_LABELS_MAX`
    // and holds only strings; everything else stays scalar.
    const encoded = encodeShell(fullyPopulatedShell) as Record<string, unknown>;
    for (const [field, value] of Object.entries(encoded)) {
      // CI carries one bounded object; its own test below holds it
      // to a budget.
      if (field === "ci" || field === "ciLastOutcome" || field === "usage") continue;
      if (field === "labelIds") {
        expect(Array.isArray(value)).toBe(true);
        const ids = value as unknown[];
        expect(ids.length).toBeLessThanOrEqual(BOARD_CARD_LABELS_MAX);
        for (const id of ids) expect(typeof id).toBe("string");
        continue;
      }
      // T3o (T3O-160): the park's fixed pair, a start and a return date or null.
      if (field === "park") {
        expect(Array.isArray(value) && value.length === 2).toBe(true);
        for (const at of value as unknown[])
          expect(at === null || typeof at === "string").toBe(true);
        continue;
      }
      expect(
        value === null || ["string", "number", "boolean"].includes(typeof value),
        `field ${field} must be a scalar`,
      ).toBe(true);
    }
  });

  it("costs an unscheduled card nothing and carries a scheduled card's instant (T3O-19, D8)", () => {
    // The whole argument: the shell is under a per-card budget and the
    // snapshot grows linearly with card count, so the COMMON card — the one
    // that is not scheduled — must be byte-for-byte what it was before this
    // field existed.
    const unscheduled = encodeShell(boardCardShellFromCard(typicalCard(1))) as Record<
      string,
      unknown
    >;
    expect("scheduledStartAt" in unscheduled).toBe(false);

    const scheduled = boardCardShellFromCard({
      ...typicalCard(1),
      scheduledStartAt: "2026-03-04T09:00:00.000Z",
    });
    expect(scheduled.scheduledStartAt).toBe("2026-03-04T09:00:00.000Z");
    // On the card aggregate, so it rides every card-carrying delta and survives
    // an encode/decode round trip rather than needing a dedicated delta.
    expect(decodeShell(encodeShell(scheduled)).scheduledStartAt).toBe("2026-03-04T09:00:00.000Z");
  });

  it("costs an unheld card nothing and carries a held card's clock (T3O-38, D14)", () => {
    // Same argument as the schedule above: the snapshot grows linearly with
    // card count, so the COMMON card — the one whose merge is not held and
    // which is not armed — must be byte-for-byte what it was before these
    // three fields existed.
    const unheld = encodeShell(boardCardShellFromCard(typicalCard(1))) as Record<string, unknown>;
    expect("autoMergeHeldSince" in unheld).toBe(false);
    expect("autoMergeGaveUp" in unheld).toBe(false);
    expect("autoMergeSetting" in unheld).toBe(false);

    const held = boardCardShellFromCard({
      ...typicalCard(1),
      autoMergeSetting: true,
      autoMergeHold: {
        reason: "Required checks have not passed.",
        classification: "soft",
        detail: null,
        attempt: 2,
        heldSince: "2026-03-04T09:00:00.000Z",
        retryAt: "2026-03-04T09:03:00.000Z",
        headSha: "abc123",
      },
    });
    expect(held.autoMergeHeldSince).toBe("2026-03-04T09:00:00.000Z");
    expect(held.autoMergeSetting).toBe(true);
    // Rungs remain, so the pill reads "held", not "needs you".
    expect("autoMergeGaveUp" in held).toBe(false);
    // On the card aggregate, so it survives an encode/decode round trip
    // rather than needing a dedicated delta.
    expect(decodeShell(encodeShell(held)).autoMergeHeldSince).toBe("2026-03-04T09:00:00.000Z");

    const gaveUp = boardCardShellFromCard({
      ...typicalCard(1),
      autoMergeSetting: true,
      autoMergeHold: {
        reason: "ci/build failed.",
        classification: "checks-failed",
        detail: "3 of 5 checks green",
        attempt: 1,
        heldSince: "2026-03-04T09:00:00.000Z",
        retryAt: null,
        headSha: "abc123",
      },
    });
    expect(gaveUp.autoMergeGaveUp).toBe(true);
  });

  it("grows the board snapshot linearly and modestly with card count", () => {
    const bytesAt10 = utf8Bytes(encodeSnapshot(snapshotWithCards(10)));
    const bytesAt1000 = utf8Bytes(encodeSnapshot(snapshotWithCards(1000)));

    // Per-card cost at 1,000 cards must not exceed the per-card budget…
    expect(bytesAt1000 / 1000).toBeLessThanOrEqual(BOARD_CARD_SHELL_BYTE_BUDGET);
    // …and must not exceed the per-card cost at 10 cards by more than the
    // key-length jitter of larger indices — i.e. growth is linear, not
    // super-linear.
    expect(bytesAt1000).toBeLessThanOrEqual((bytesAt10 / 10) * 1000 * 1.05);
  });
});

describe("isBoardCardScheduleDue (T3O-19, D1)", () => {
  const now = Date.parse("2026-03-04T09:00:00.000Z");

  it("treats an unscheduled card as always due", () => {
    expect(isBoardCardScheduleDue(null, now)).toBe(true);
    expect(isBoardCardScheduleDue(undefined, now)).toBe(true);
  });

  it("withholds a future card and admits one at or past its instant", () => {
    expect(isBoardCardScheduleDue("2026-03-04T09:00:01.000Z", now)).toBe(false);
    expect(isBoardCardScheduleDue("2026-03-04T09:00:00.000Z", now)).toBe(true);
    // A past time means "now": the picker refuses none, and a card that
    // missed its moment while the server was down catches up.
    expect(isBoardCardScheduleDue("2020-01-01T00:00:00.000Z", now)).toBe(true);
  });

  it("fails in the direction that moves the card", () => {
    expect(isBoardCardScheduleDue("not an instant", now)).toBe(true);
  });
});

describe("label name payload discipline (t3o-06a)", () => {
  const decodeName = Schema.decodeUnknownSync(BoardLabelName);

  it("accepts a name at the length cap and rejects one past it", () => {
    expect(decodeName("x".repeat(BOARD_LABEL_NAME_MAX_LENGTH))).toHaveLength(
      BOARD_LABEL_NAME_MAX_LENGTH,
    );
    // The catalogue rides every shell snapshot; an unbounded name would bloat
    // it, so an over-long name is rejected at decode.
    expect(() => decodeName("x".repeat(BOARD_LABEL_NAME_MAX_LENGTH + 1))).toThrow();
  });
});

describe("board card shell derivation", () => {
  it("boardCardShellFromCard produces a schema-valid shell with derived scalars", () => {
    const card = typicalCard(7);
    const shell = decodeShell(encodeShell(boardCardShellFromCard(card)));
    expect(shell.cardId).toBe(card.id);
    expect(shell.labelIds).toEqual(card.labels);
    expect(shell.dependencyCount).toBe(0);
    expect(shell.hasBrief).toBe(true);
    expect(shell.activeThreadId).toBe(card.threadLinks[0]?.threadId);
    // No thread source at hand: thread-derived fields at rest (the client
    // reducer re-derives them via activeThreadId).
    expect(shell.threadState).toBe("none");
    expect(shell.awaitingInput).toBe(false);
  });

  it("caps the shell title at the documented UTF-8 byte maximum", () => {
    const utf8Length = (value: string) => new TextEncoder().encode(value).length;
    const shell = boardCardShellFromCard({
      ...typicalCard(1),
      title: "long ".repeat(200).trim(),
    });
    expect(utf8Length(shell.title)).toBeLessThanOrEqual(BOARD_CARD_SHELL_TITLE_MAX_BYTES);
    expect(shell.title.endsWith("…")).toBe(true);
    // A title at the cap passes through untouched.
    const exact = "t".repeat(BOARD_CARD_SHELL_TITLE_MAX_BYTES);
    expect(boardCardShellFromCard({ ...typicalCard(2), title: exact }).title).toBe(exact);
  });

  it("caps multi-byte titles by encoded size and never splits a surrogate pair", () => {
    const utf8Length = (value: string) => new TextEncoder().encode(value).length;
    // 200 CJK code points ≈ 600 UTF-8 bytes; the shell must stay within the
    // byte cap, and therefore within the overall byte budget.
    const cjk = boardCardShellFromCard({ ...typicalCard(1), title: "板".repeat(200) });
    expect(utf8Length(cjk.title)).toBeLessThanOrEqual(BOARD_CARD_SHELL_TITLE_MAX_BYTES);
    expect(cjk.title.endsWith("…")).toBe(true);
    expect(
      utf8Length(encodeShell({ ...fullyPopulatedShell, title: cjk.title }).title as string),
    ).toBeLessThanOrEqual(BOARD_CARD_SHELL_TITLE_MAX_BYTES);
    // Astral code points (surrogate pairs in UTF-16) truncate on code-point
    // boundaries — the result is always well-formed.
    const emoji = boardCardShellFromCard({ ...typicalCard(2), title: "🚀".repeat(100) });
    expect(utf8Length(emoji.title)).toBeLessThanOrEqual(BOARD_CARD_SHELL_TITLE_MAX_BYTES);
    expect(emoji.title.isWellFormed()).toBe(true);
  });

  it("picks the most recently linked live thread as active", () => {
    const early = ThreadId.make("thread-early");
    const late = ThreadId.make("thread-late");
    const dead = ThreadId.make("thread-dead");
    const card = typicalCard(1);
    const shell = boardCardShellFromCard({
      ...card,
      threadLinks: [
        { threadId: late, role: "build", linkedAt: "2026-01-03T00:00:00.000Z", tombstonedAt: null },
        {
          threadId: early,
          role: "planning",
          linkedAt: "2026-01-01T00:00:00.000Z",
          tombstonedAt: null,
        },
        {
          threadId: dead,
          role: "review",
          linkedAt: "2026-01-04T00:00:00.000Z",
          tombstonedAt: "2026-01-05T00:00:00.000Z",
        },
      ],
    });
    expect(shell.activeThreadId).toBe(late);
  });

  it("derives thread state with waiting outranking working", () => {
    expect(deriveBoardCardThreadState(null).threadState).toBe("none");
    expect(
      deriveBoardCardThreadState({
        hasPendingUserInput: false,
        hasPendingApprovals: false,
        session: { status: "running" },
      }).threadState,
    ).toBe("working");
    expect(
      deriveBoardCardThreadState({
        hasPendingUserInput: true,
        hasPendingApprovals: false,
        session: { status: "running" },
      }),
    ).toEqual({
      threadState: "waiting",
      awaitingInput: true,
      waitingOnBackground: false,
      awaitingSubagent: false,
      awaitingSince: null,
    });
    expect(
      deriveBoardCardThreadState({
        hasPendingUserInput: false,
        hasPendingApprovals: true,
        session: { status: "running" },
      }),
    ).toEqual({
      threadState: "waiting",
      awaitingInput: false,
      waitingOnBackground: false,
      awaitingSubagent: false,
      awaitingSince: null,
    });
    // A session that died mid-prompt keeps its approval row, but nobody can
    // approve into it: the card reads failed, not Needs permission.
    expect(
      deriveBoardCardThreadState({
        hasPendingUserInput: false,
        hasPendingApprovals: true,
        session: { status: "error" },
      }),
    ).toEqual({
      threadState: "failed",
      awaitingInput: false,
      waitingOnBackground: false,
      awaitingSubagent: false,
      awaitingSince: null,
    });
    expect(
      deriveBoardCardThreadState({
        hasPendingUserInput: false,
        hasPendingApprovals: false,
        session: null,
      }).threadState,
    ).toBe("stopped");
    expect(
      deriveBoardCardThreadState({
        hasPendingUserInput: false,
        hasPendingApprovals: false,
        session: null,
        backgroundLiveness: "working",
      }).threadState,
    ).toBe("working");
  });

  it("ignores an approval whose turn is no longer in flight", () => {
    // The shape that pinned a card on Needs permission: an earlier stage's
    // thread kept the approvals its interrupted turns left behind, while the
    // card's current thread was working.
    const working = {
      hasPendingUserInput: false,
      hasPendingApprovals: false,
      session: { status: "running" },
    };
    for (const status of ["stopped", "ready", "interrupted", "idle"]) {
      const orphaned = {
        hasPendingUserInput: false,
        hasPendingApprovals: true,
        session: { status },
      };
      expect(deriveBoardCardThreadState(orphaned).threadState).toBe("stopped");
      expect(deriveBoardCardThreadState([orphaned, working]).threadState).toBe("working");
    }
    expect(
      deriveBoardCardThreadState({
        hasPendingUserInput: false,
        hasPendingApprovals: true,
        session: null,
      }).threadState,
    ).toBe("stopped");
  });

  it("makeBoardCardShell hardcodes the not-yet-sourced fields to their documented rest values", () => {
    const base = () => ({
      cardId: BoardCardId.make("card-1"),
      key: "T3O-1",
      projectId: ProjectId.make("project-1"),
      labelIds: [],
      stage: BOARD_SEED_STAGE_IDS.backlog,
      orderKey: "m",
      title: "Card",
      blocked: false,
      dependencyCount: 0,
      hasBrief: false,
      activeThreadId: null,
    });
    const shell = makeBoardCardShell(base());
    // No `pullRequest` passed means the card has none: `hasPr` is a real
    // derived false here, not the hardcoded placeholder it used to be.
    expect(shell.hasPr).toBe(false);
    // Still-unsourced field.
    expect(shell.attachmentCount).toBe(0);
    // `queued` is now sourced but rests at false when a producer omits
    // it — the card-carrying delta path, where step state is not in hand.
    expect(shell.queued).toBe(false);
    // `stalled` rests at false the same way.
    expect(shell.stalled).toBe(false);
    // `stepConflictFix` rests at false the same way: a card-carrying
    // delta cannot see the step row, so it must not assert "no conflict".
    expect(shell.stepConflictFix).toBe(false);
    // post-MVP sub-boards and review pipeline: key-optional and absent, so
    // an unsourced field costs zero wire bytes per card.
    expect("planTotal" in shell).toBe(false);
    expect("planDone" in shell).toBe(false);
    // A card with no PR omits the key entirely, so a PR-less board's shell
    // payload is exactly the size it was before the field existed.
    expect("prNumber" in shell).toBe(false);
    expect("issuesOpen" in shell).toBe(false);
    // Absent-means-preserve: a producer that cannot see the brief body or the
    // plan slice omits the key rather than asserting a false/zero the client
    // would then apply as a real change.
    expect("briefHasImage" in shell).toBe(false);
    expect("planCount" in shell).toBe(false);
    // Key-optional, so an ordinary card's shell stays byte-identical.
    expect("splitApproved" in shell).toBe(false);
    expect("splitApproved" in makeBoardCardShell({ ...base(), splitApproved: false })).toBe(false);
    expect(makeBoardCardShell({ ...base(), splitApproved: true }).splitApproved).toBe(true);
  });

  it("threads real body-derived fields through makeBoardCardShell", () => {
    const base = {
      cardId: BoardCardId.make("card-1"),
      key: "T3O-1",
      projectId: ProjectId.make("project-1"),
      labelIds: [],
      stage: BOARD_SEED_STAGE_IDS.planning,
      orderKey: "m",
      title: "Card",
      blocked: false,
      dependencyCount: 0,
      hasBrief: true,
      activeThreadId: null,
    } as const;
    const populated = makeBoardCardShell({ ...base, briefHasImage: true, planCount: 3 });
    expect(populated.briefHasImage).toBe(true);
    expect(populated.planCount).toBe(3);
    // `false` / `0` are REAL values, not the resting state — clearing the image
    // out of a brief has to be able to clear the card's icon.
    const cleared = makeBoardCardShell({ ...base, briefHasImage: false, planCount: 0 });
    expect(cleared.briefHasImage).toBe(false);
    expect(cleared.planCount).toBe(0);
  });

  it("sources hasPr / prNumber from the card's pull request", () => {
    const base = {
      cardId: BoardCardId.make("card-1"),
      key: "T3O-1",
      projectId: ProjectId.make("project-1"),
      labelIds: [],
      stage: BOARD_SEED_STAGE_IDS.merge,
      orderKey: "m",
      title: "Card",
      blocked: false,
      dependencyCount: 0,
      hasBrief: true,
      activeThreadId: null,
    } as const;
    const linked = makeBoardCardShell({
      ...base,
      prNumber: 284,
    });
    expect(linked.hasPr).toBe(true);
    expect(linked.prNumber).toBe(284);

    // A merged PR is still a PR: the badge keeps the number after the work
    // lands, which is what makes a Done card traceable back to its change.
    // Asserted through `boardCardShellFromCard`, the path that actually sees
    // the PR's state — `makeBoardCardShell` is given the number alone.
    const mergedShell = boardCardShellFromCard({
      ...typicalCard(9),
      pullRequest: {
        number: 284,
        url: "https://github.com/acme/repo/pull/284",
        state: "merged",
        title: null,
        headBranch: "t3o/T3O-9",
        baseRef: "main",
        checkedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    expect(mergedShell.hasPr).toBe(true);
    expect(mergedShell.prNumber).toBe(284);

    // Explicit null is a real "we looked and there is none", and it clears.
    const none = makeBoardCardShell({ ...base, prNumber: null });
    expect(none.hasPr).toBe(false);
    expect("prNumber" in none).toBe(false);
  });

  it("decodes a stored pull request that has no title", () => {
    const decodePr = Schema.decodeUnknownSync(BoardCardPullRequest);
    const decoded = decodePr({
      number: 284,
      url: "https://github.com/acme/repo/pull/284",
      state: "open",
      headBranch: "board/t3o-5",
      baseRef: "t3o",
      checkedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(decoded.title).toBeNull();
  });

  it("treats a title-only pull request change as a real change, ignoring checkedAt", () => {
    const base = {
      number: 284,
      url: "https://github.com/acme/repo/pull/284",
      state: "open" as const,
      title: null,
      headBranch: "board/t3o-5",
      baseRef: "t3o",
      checkedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(
      boardCardPullRequestsEqual(base, { ...base, checkedAt: "2026-01-02T00:00:00.000Z" }),
    ).toBe(true);
    expect(boardCardPullRequestsEqual(base, { ...base, title: "Summary tab" })).toBe(false);
  });

  it("boardCardShellFromCard carries the brief-derived flag only when it is given one", () => {
    const card = typicalCard(3);
    expect("briefHasImage" in boardCardShellFromCard(card)).toBe(false);
    expect(boardCardShellFromCard(card, undefined, { briefHasImage: true }).briefHasImage).toBe(
      true,
    );
    expect(boardCardShellFromCard(card, undefined, { briefHasImage: false }).briefHasImage).toBe(
      false,
    );
  });

  it("threads a real queued flag through makeBoardCardShell (t3o-11, D11)", () => {
    // The snapshot builder passes the value derived from step state; a queued
    // card renders its badge from this one boolean.
    const queued = makeBoardCardShell({
      cardId: BoardCardId.make("card-1"),
      key: "T3O-1",
      projectId: ProjectId.make("project-1"),
      labelIds: [],
      stage: BOARD_SEED_STAGE_IDS.building,
      orderKey: "m",
      title: "Card",
      blocked: false,
      dependencyCount: 0,
      hasBrief: false,
      activeThreadId: null,
      queued: true,
    });
    expect(queued.queued).toBe(true);
  });

  it("threads a real stalled flag through makeBoardCardShell (t3o-17, D3)", () => {
    const stalled = makeBoardCardShell({
      cardId: BoardCardId.make("card-1"),
      key: "T3O-1",
      projectId: ProjectId.make("project-1"),
      labelIds: [],
      stage: BOARD_SEED_STAGE_IDS.building,
      orderKey: "m",
      title: "Card",
      blocked: false,
      dependencyCount: 0,
      hasBrief: false,
      activeThreadId: null,
      stalled: true,
    });
    expect(stalled.stalled).toBe(true);
    // A stalled card is not, by that fact, queued (distinct step-state fields).
    expect(stalled.queued).toBe(false);
  });

  it("threads a real conflict-fix flag through makeBoardCardShell (T3O-9)", () => {
    const fixing = makeBoardCardShell({
      cardId: BoardCardId.make("card-1"),
      key: "T3O-1",
      projectId: ProjectId.make("project-1"),
      labelIds: [],
      stage: BOARD_SEED_STAGE_IDS.merge,
      orderKey: "m",
      title: "Card",
      blocked: false,
      dependencyCount: 0,
      hasBrief: false,
      activeThreadId: null,
      stepConflictFix: true,
    });
    expect(fixing.stepConflictFix).toBe(true);
    // The flag says WHAT the step is, never how it is doing — the running /
    // queued / stalled flags keep their own jobs and the renderer composes them.
    expect(fixing.stepRunning).toBe(false);
    expect(fixing.queued).toBe(false);
    expect(fixing.stalled).toBe(false);
  });

  it("the conflict-fix flag keeps the shell within the fixed budget (T3O-9)", () => {
    expect(fullyPopulatedShell.stepConflictFix).toBe(true);
    expect(utf8Bytes(encodeShell(fullyPopulatedShell))).toBeLessThanOrEqual(
      BOARD_CARD_SHELL_BYTE_BUDGET,
    );
  });

  it("the queued flag keeps the shell within the fixed budget (t3o-11, D11)", () => {
    // The worst-case shell already carries `queued: true` (a single boolean),
    // so wiring the work queue keeps the shell scalar-plus-one-array and within
    // the byte budget — queue *position* is derived client-side, never on the
    // wire. Both truth values stay comfortably under the ceiling.
    expect(fullyPopulatedShell.queued).toBe(true);
    expect(utf8Bytes(encodeShell(fullyPopulatedShell))).toBeLessThanOrEqual(
      BOARD_CARD_SHELL_BYTE_BUDGET,
    );
    expect(utf8Bytes(encodeShell({ ...fullyPopulatedShell, queued: false }))).toBeLessThanOrEqual(
      BOARD_CARD_SHELL_BYTE_BUDGET,
    );
  });
});

describe("dependency gating across the archive (t3o-13)", () => {
  const dependency = (
    id: string,
    stage: BoardCard["stage"],
    archivedAt: string | null,
  ): Pick<BoardCard, "id" | "stage" | "archivedAt"> => ({
    id: BoardCardId.make(id),
    stage,
    archivedAt,
  });

  const cards = [
    dependency("live-open", BOARD_SEED_STAGE_IDS.building, null),
    dependency("live-done", BOARD_SEED_STAGE_IDS.done, null),
    dependency("archived-open", BOARD_SEED_STAGE_IDS.building, "2026-01-01T00:00:00.000Z"),
    dependency("archived-done", BOARD_SEED_STAGE_IDS.done, "2026-01-01T00:00:00.000Z"),
  ];

  const unmetOf = (...ids: ReadonlyArray<string>) =>
    unmetBoardCardDependencies({
      board: EMPTY_BOARD_STATE,
      dependsOn: ids.map((id) => BoardCardId.make(id)),
      cards,
    });

  it("counts a live, unfinished dependency as unmet", () => {
    expect(unmetOf("live-open")).toEqual([BoardCardId.make("live-open")]);
  });

  it("counts a finished dependency as met", () => {
    expect(unmetOf("live-done")).toEqual([]);
  });

  it("stops gating on an archived dependency, finished or not", () => {
    // Archiving unfinished work must not deadlock
    // everything that was waiting on it.
    expect(unmetOf("archived-open")).toEqual([]);
    expect(unmetOf("archived-done")).toEqual([]);
  });

  it("still counts an id with no card at all as unmet", () => {
    expect(unmetOf("gone")).toEqual([BoardCardId.make("gone")]);
  });

  it("blocks only at the build role and beyond, and only on a live unfinished dependency", () => {
    const blockedAt = (stage: BoardCard["stage"], dependsOn: ReadonlyArray<string>) =>
      deriveBoardCardBlocked({
        board: EMPTY_BOARD_STATE,
        stage,
        dependsOn: dependsOn.map((id) => BoardCardId.make(id)),
        cards,
      });

    // Before the build role nothing blocks; ready sits before `building`.
    expect(blockedAt(BOARD_SEED_STAGE_IDS.backlog, ["live-open"])).toBe(false);
    expect(blockedAt(BOARD_SEED_STAGE_IDS.ready, ["live-open"])).toBe(false);
    // At the build role and beyond, a live unfinished dependency blocks; an
    // archived one never does.
    expect(blockedAt(BOARD_SEED_STAGE_IDS.building, ["live-open"])).toBe(true);
    expect(blockedAt(BOARD_SEED_STAGE_IDS.building, ["archived-open"])).toBe(false);
    expect(blockedAt(BOARD_SEED_STAGE_IDS.review, ["archived-open", "live-open"])).toBe(true);
  });
});

describe("archive confirmation (t3o-13, D3)", () => {
  const dependent = (id: string, archivedAt: string | null) => ({
    cardId: BoardCardId.make(id),
    key: `T3O-${id}`,
    title: `Card ${id}`,
    stage: BOARD_SEED_STAGE_IDS.building,
    archivedAt,
  });

  const live = dependent("1", null);
  const archived = dependent("2", "2026-01-01T00:00:00.000Z");

  it("counts only live dependents", () => {
    expect(liveBoardCardDependents([live, archived])).toEqual([live]);
  });

  it("asks before archiving an unfinished card that live cards depend on", () => {
    expect(
      boardCardArchiveNeedsConfirmation({
        stage: BOARD_SEED_STAGE_IDS.building,
        dependents: [live],
      }),
    ).toBe(true);
  });

  it("does not ask when the card is done — done already satisfies the gate", () => {
    expect(
      boardCardArchiveNeedsConfirmation({ stage: BOARD_SEED_STAGE_IDS.done, dependents: [live] }),
    ).toBe(false);
  });

  it("does not ask when nothing live depends on the card", () => {
    expect(
      boardCardArchiveNeedsConfirmation({ stage: BOARD_SEED_STAGE_IDS.building, dependents: [] }),
    ).toBe(false);
    expect(
      boardCardArchiveNeedsConfirmation({
        stage: BOARD_SEED_STAGE_IDS.building,
        dependents: [archived],
      }),
    ).toBe(false);
  });
});

describe("thread todo summary (t3o-18, D4)", () => {
  it("caps stored pips at BOARD_THREAD_TODO_ITEMS_MAX while the counts stay true", () => {
    const plan = Array.from({ length: 47 }, (_, index) => ({
      step: `Item ${index}`,
      status: index < 2 ? ("completed" as const) : ("pending" as const),
    }));
    const summary = boardThreadTodoSummary(plan);
    expect(summary.statuses.length).toBe(BOARD_THREAD_TODO_ITEMS_MAX);
    // The counts are the TRUE ones, before capping — `2/47` stays honest even
    // when only 30 pips are stored.
    expect(summary.doneCount).toBe(2);
    expect(summary.totalCount).toBe(47);
  });

  it("renders out-of-order completion in TRUE positions, not a tidy fiction", () => {
    const summary = boardThreadTodoSummary([
      { step: "One", status: "pending" },
      { step: "Two", status: "completed" },
      { step: "Three", status: "inProgress" },
      { step: "Four", status: "completed" },
    ]);
    // Deriving from (done, total, hasDoing) would print `ddip`; the real list is
    // `pdid`, and an agent that finishes item 4 before item 1 must not be lied
    // about.
    expect(summary.statuses).toBe("pdid");
    expect(summary.currentText).toBe("Three");
  });

  it("truncates the in-progress text on code-point boundaries", () => {
    const long = "🙂".repeat(200);
    const summary = boardThreadTodoSummary([{ step: long, status: "inProgress" }]);
    const bytes = new TextEncoder().encode(summary.currentText ?? "").length;
    expect(bytes).toBeLessThanOrEqual(BOARD_THREAD_TODO_CURRENT_MAX_BYTES);
    // No lone surrogate survived the cut.
    expect(summary.currentText ?? "").toBe([...(summary.currentText ?? "")].join(""));
  });

  it("calls a list complete only when it has items and all of them are done", () => {
    expect(boardThreadTodosComplete({ todoDone: 5, todoTotal: 5 })).toBe(true);
    expect(boardThreadTodosComplete({ todoDone: 4, todoTotal: 5 })).toBe(false);
    // An absent list is not a complete one.
    expect(boardThreadTodosComplete({})).toBe(false);
  });
});

describe("deriveBoardCardThreadState aggregates across live threads (t3o-18, D7)", () => {
  const idle = { hasPendingUserInput: false, hasPendingApprovals: false, session: null };
  const waiting = { hasPendingUserInput: true, hasPendingApprovals: false, session: null };
  const working = {
    hasPendingUserInput: false,
    hasPendingApprovals: false,
    session: { status: "running" },
  };

  it("AC 8: a card whose OLDER linked thread awaits input still shows Input needed", () => {
    // The older thread is first; `activeThreadId` would have picked the last.
    const state = deriveBoardCardThreadState([waiting, idle]);
    expect(state.awaitingInput).toBe(true);
    expect(state.threadState).toBe("waiting");
  });

  it("AC 9: a card whose NON-active linked thread is running shows the running dot", () => {
    expect(deriveBoardCardThreadState([working, idle]).threadState).toBe("working");
  });

  it("keeps waiting above working, lifted from one thread to N", () => {
    expect(deriveBoardCardThreadState([working, waiting]).threadState).toBe("waiting");
    expect(deriveBoardCardThreadState([idle, idle]).threadState).toBe("stopped");
    expect(deriveBoardCardThreadState([]).threadState).toBe("none");
    expect(deriveBoardCardThreadState([undefined, null]).threadState).toBe("none");
  });

  it("still accepts a single thread, so every pre-t3o-18 caller is unchanged", () => {
    expect(deriveBoardCardThreadState(waiting).threadState).toBe("waiting");
    expect(deriveBoardCardThreadState(null).threadState).toBe("none");
  });

  // ── A dead thread is not an idle one ────────────────────
  //
  // A server restart marks every orphaned session `error`. Read as "not
  // running", that was indistinguishable from a thread resting between turns,
  // so nothing on the card could contradict the board's claim to be working.
  const failed = {
    hasPendingUserInput: false,
    hasPendingApprovals: false,
    session: { status: "error" },
  };

  it("AC 11: a card whose only live thread errored derives `failed`, not `stopped`", () => {
    expect(deriveBoardCardThreadState(failed)).toEqual({
      threadState: "failed",
      awaitingInput: false,
      waitingOnBackground: false,
      awaitingSubagent: false,
      awaitingSince: null,
    });
  });

  it("AC 12: one live thread outranks a dead sibling, and a human gate outranks both", () => {
    expect(deriveBoardCardThreadState([failed, working]).threadState).toBe("working");
    expect(deriveBoardCardThreadState([failed, waiting]).threadState).toBe("waiting");
    // An idle thread is not evidence of life, so the failure still shows.
    expect(deriveBoardCardThreadState([failed, idle]).threadState).toBe("failed");
  });

  it("a failed session outranks lingering background liveness, as the thread list ranks it", () => {
    expect(
      deriveBoardCardThreadState({
        hasPendingUserInput: false,
        hasPendingApprovals: false,
        session: { status: "error" },
        backgroundLiveness: "working",
      }).threadState,
    ).toBe("failed");
  });

  it("awaitingInput is untouched by the new state", () => {
    expect(deriveBoardCardThreadState(failed).awaitingInput).toBe(false);
    expect(deriveBoardCardThreadState([failed, waiting]).awaitingInput).toBe(true);
  });
});

describe("deriveBoardCardThreadState flags a background wait (T3O-20)", () => {
  const between = (backgroundLiveness: "working" | "monitoring" | null) => ({
    hasPendingUserInput: false,
    hasPendingApprovals: false,
    session: { status: "ready" },
    backgroundLiveness,
  });

  it("an idle thread with a monitor running is waiting on background work", () => {
    const state = deriveBoardCardThreadState(between("monitoring"));
    expect(state.waitingOnBackground).toBe(true);
    // Nothing about the status vocabulary moves: a monitor alone is not work.
    expect(state.threadState).toBe("stopped");
  });

  it("an idle thread with subagents running keeps `working` and adds the flag", () => {
    const state = deriveBoardCardThreadState(between("working"));
    expect(state.waitingOnBackground).toBe(true);
    expect(state.threadState).toBe("working");
  });

  it("a thread mid-turn is not waiting, even with background work", () => {
    const midTurn = { ...between("monitoring"), session: { status: "running" } };
    expect(deriveBoardCardThreadState(midTurn).waitingOnBackground).toBe(false);
    // Nor is a card where ANY live thread is mid-turn.
    expect(deriveBoardCardThreadState([between("monitoring"), midTurn]).waitingOnBackground).toBe(
      false,
    );
  });

  it("a thread waiting on a human is not waiting on background work", () => {
    const asking = { ...between("monitoring"), hasPendingUserInput: true };
    expect(deriveBoardCardThreadState(asking).waitingOnBackground).toBe(false);
  });

  it("no background work, or a failed session, is no wait", () => {
    expect(deriveBoardCardThreadState(between(null)).waitingOnBackground).toBe(false);
    const failed = { ...between("monitoring"), session: { status: "error" } };
    expect(deriveBoardCardThreadState(failed).waitingOnBackground).toBe(false);
  });
});

describe("BoardCardStepState decoding (t3o-19 D7)", () => {
  // The log replays through `Schema.decodeUnknownEffect`, so old payloads without the
  // `stageLabel` key must still decode; replay must equal rehydration.
  const legacyPayload = {
    cardId: "card-1",
    stepId: "building",
    stepLabel: "Building",
    attempt: 1,
    stallCount: 0,
    lastNudgeAt: null,
    prompt: "Implement the brief.",
    providerInstanceId: "codex",
    model: "gpt-5-codex",
    mode: "build",
    humanInLoop: false,
    maxAttempts: 3,
    timeoutMs: 600_000,
    threadId: null,
    status: "pending",
    slotHeld: false,
    startedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  it("decodes a pre-t3o-19 payload that carries no stageLabel key", () => {
    const decoded = decodeStepState(legacyPayload);
    expect(decoded.stageLabel).toBe(null);
    expect(decoded.stepLabel).toBe("Building");
  });

  it("decodes a pre-t3o-24 payload that carries no baseTipAtRoundStart key (AC7)", () => {
    // Same replay reason: an older event has no key, and a
    // null already MEANS "no tip recorded — not stale".
    const decoded = decodeStepState(legacyPayload);
    expect(decoded.baseTipAtRoundStart).toBe(null);
    const recorded = decodeStepState({
      ...legacyPayload,
      baseTipAtRoundStart: "sha-round-start",
    });
    expect(recorded.baseTipAtRoundStart).toBe("sha-round-start");
  });

  it("still decodes a post-t3o-19 payload, stepped or unstepped", () => {
    const unstepped = decodeStepState({
      ...legacyPayload,
      stepLabel: null,
      stageLabel: "Planning",
    });
    expect(unstepped.stepLabel).toBe(null);
    expect(unstepped.stageLabel).toBe("Planning");

    const stepped = decodeStepState({
      ...legacyPayload,
      stepId: "review@1",
      stepLabel: "Review · round 1",
      stageLabel: "Code review",
    });
    expect(stepped.stepLabel).toBe("Review · round 1");
  });
});

describe("sub-boards (t3o-23)", () => {
  const NOW = "2026-01-01T00:00:00.000Z";
  const parent = { ...typicalCard(1), id: BoardCardId.make("card-parent") };
  const child = (id: string, stage: BoardCard["stage"], archivedAt: string | null = null) => ({
    ...typicalCard(2),
    id: BoardCardId.make(id),
    stage,
    archivedAt,
    parentCardId: parent.id,
  });
  const boardWith = (cards: ReadonlyArray<BoardCard>) => ({ ...EMPTY_BOARD_STATE, cards });

  it("resolves the materialisation floor to the stage before the build role", () => {
    expect(boardSubBoardFloorStage(EMPTY_BOARD_STATE)?.stageId).toBe(BOARD_SEED_STAGE_IDS.ready);
    // Build first: no floor.
    const buildFirst = {
      ...EMPTY_BOARD_STATE,
      stages: BOARD_SEED_STAGES.filter(
        (stage) => stage.role === "build" || stage.role === "review" || stage.role === "done",
      ),
    };
    expect(boardSubBoardFloorStage(buildFirst)).toBe(null);
  });

  it("counts an archived child as finished, a done child as finished, and nothing else", () => {
    const board = boardWith([
      parent,
      child("child-building", BOARD_SEED_STAGE_IDS.building),
      child("child-done", BOARD_SEED_STAGE_IDS.done),
      child("child-archived", BOARD_SEED_STAGE_IDS.building, NOW),
    ]);
    expect(boardCardUnfinishedChildren(board, parent.id).map((card) => String(card.id))).toEqual([
      "child-building",
    ]);
  });

  it("derives plan progress from shells, counting only done-role children", () => {
    const shells = [
      { cardId: BoardCardId.make("card-parent"), stage: BOARD_SEED_STAGE_IDS.building },
      {
        cardId: BoardCardId.make("child-a"),
        stage: BOARD_SEED_STAGE_IDS.done,
        parentCardId: BoardCardId.make("card-parent"),
      },
      {
        cardId: BoardCardId.make("child-b"),
        stage: BOARD_SEED_STAGE_IDS.building,
        parentCardId: BoardCardId.make("card-parent"),
      },
      // A childless top-level card produces no entry at all.
      { cardId: BoardCardId.make("card-other"), stage: BOARD_SEED_STAGE_IDS.done },
    ];
    const progress = deriveBoardCardPlanProgress({ cards: shells, stages: BOARD_SEED_STAGES });
    // Statuses: child-a is done (`d`), child-b sits in the build-role stage —
    // started but not finished (`i`).
    expect(progress.get(BoardCardId.make("card-parent"))).toEqual({
      total: 2,
      done: 1,
      statuses: "di",
    });
    expect(progress.size).toBe(1);
  });

  it("asserts parentCardId on a child's shell and omits the key on a top-level card", () => {
    const childShell = boardCardShellFromCard(child("child-a", BOARD_SEED_STAGE_IDS.ready));
    expect(childShell.parentCardId).toBe(parent.id);
    const topLevel = boardCardShellFromCard(typicalCard(3));
    expect("parentCardId" in topLevel).toBe(false);
  });

  describe("pending split (t3o-27)", () => {
    const withPlans = (planCount: number): BoardPlan[] =>
      Array.from({ length: planCount }, (_, index) => ({
        planId: BoardPlanId.make(`card-parent::p${index}`),
        cardId: parent.id,
        title: `Plan ${index}`,
        summary: "s",
        dependsOn: [],
        ordinal: index,
        locked: false,
        createdAt: NOW,
        updatedAt: NOW,
      }));
    const boardWithPlans = (
      stage: BoardCard["stage"],
      planCount: number,
      extra: ReadonlyArray<BoardCard> = [],
    ): BoardState => ({
      ...EMPTY_BOARD_STATE,
      cards: [{ ...parent, stage }, ...extra],
      plans: withPlans(planCount),
    });

    it("is true for a top-level planning card with ≥2 plans and no children", () => {
      expect(
        boardCardPendingSplit(boardWithPlans(BOARD_SEED_STAGE_IDS.planning, 2), parent.id),
      ).toBe(true);
    });

    it("is false for a single plan, for children present, and past the build stage", () => {
      expect(
        boardCardPendingSplit(boardWithPlans(BOARD_SEED_STAGE_IDS.planning, 1), parent.id),
      ).toBe(false);
      expect(
        boardCardPendingSplit(
          boardWithPlans(BOARD_SEED_STAGE_IDS.planning, 2, [
            child("child-a", BOARD_SEED_STAGE_IDS.ready),
          ]),
          parent.id,
        ),
      ).toBe(false);
      // A card built as one that already reached review carries stale plans
      // but is not retroactively pinned.
      expect(boardCardPendingSplit(boardWithPlans(BOARD_SEED_STAGE_IDS.review, 2), parent.id)).toBe(
        false,
      );
    });

    it("pends again when the first round's children are ALL archived (second-round split)", () => {
      // Matches the re-approval guard's live-children semantics — and the
      // shell derivation, which only ever sees live children, agrees.
      expect(
        boardCardPendingSplit(
          boardWithPlans(BOARD_SEED_STAGE_IDS.planning, 2, [
            child("child-a", BOARD_SEED_STAGE_IDS.done, NOW),
          ]),
          parent.id,
        ),
      ).toBe(true);
    });

    it("never pends on a board with no materialisation floor", () => {
      // Build-first board: approval itself is refused there, so pinning a
      // card toward it would be a dead end.
      const buildFirst: BoardState = {
        ...boardWithPlans(BOARD_SEED_STAGE_IDS.building, 2),
        stages: BOARD_SEED_STAGES.filter(
          (stage) => stage.role === "build" || stage.role === "review" || stage.role === "done",
        ),
      };
      expect(boardCardPendingSplit(buildFirst, parent.id)).toBe(false);
      expect(
        boardCardShellPendingSplit(
          { stage: BOARD_SEED_STAGE_IDS.building, planCount: 2 },
          buildFirst.stages ?? [],
        ),
      ).toBe(false);
    });

    it("derives the same from the shell, for a child card too (T3O-27)", () => {
      expect(
        boardCardShellPendingSplit(
          { stage: BOARD_SEED_STAGE_IDS.planning, planCount: 2 },
          BOARD_SEED_STAGES,
        ),
      ).toBe(true);
      // Splits nest, so a child may pend; a parent-with-children (planTotal
      // set) never does.
      expect(
        boardCardShellPendingSplit(
          { stage: BOARD_SEED_STAGE_IDS.planning, planCount: 2, parentCardId: parent.id },
          BOARD_SEED_STAGES,
        ),
      ).toBe(true);
      expect(
        boardCardShellPendingSplit(
          { stage: BOARD_SEED_STAGE_IDS.planning, planCount: 2, planTotal: 2 },
          BOARD_SEED_STAGES,
        ),
      ).toBe(false);
    });
  });
});

describe("per-card merge strategy (T3O-80)", () => {
  it("the card's own strategy wins over its parent's and the stage's", () => {
    expect(
      resolveBoardCardMergeStrategy({
        card: { mergeStrategy: "rebase" },
        ancestors: [{ mergeStrategy: "merge" }],
        stageStrategy: "squash",
      }),
    ).toEqual({ strategy: "rebase", source: "card" });
  });

  it("a child with none of its own inherits its nearest ancestor's", () => {
    expect(
      resolveBoardCardMergeStrategy({
        card: { mergeStrategy: null },
        ancestors: [{ mergeStrategy: "merge" }, { mergeStrategy: "rebase" }],
        stageStrategy: "squash",
      }),
    ).toEqual({ strategy: "merge", source: "parent" });
    expect(
      resolveBoardCardMergeStrategy({
        card: { mergeStrategy: null },
        ancestors: [{ mergeStrategy: null }, { mergeStrategy: "rebase" }],
        stageStrategy: "squash",
      }),
    ).toEqual({ strategy: "rebase", source: "parent" });
  });

  it("falls back to the merge stage's strategy, then squash", () => {
    expect(
      resolveBoardCardMergeStrategy({
        card: { mergeStrategy: null },
        ancestors: [{ mergeStrategy: null }],
        stageStrategy: "rebase",
      }),
    ).toEqual({ strategy: "rebase", source: "board" });
    expect(
      resolveBoardCardMergeStrategy({
        card: { mergeStrategy: null },
        ancestors: [],
        stageStrategy: null,
      }),
    ).toEqual({ strategy: "squash", source: "board" });
  });
});

const decodeStageExecution = Schema.decodeUnknownSync(BoardStageExecution);
const encodeStageExecution = Schema.encodeSync(BoardStageExecution);

describe("resolveBoardReviewTierModel (T3O-94)", () => {
  const fable = { instanceId: ProviderInstanceId.make("anthropic"), model: "claude-fable-5-2" };
  const opus = { instanceId: ProviderInstanceId.make("anthropic"), model: "claude-opus-5-5" };
  const decoded = decodeStageExecution({
    kind: "review",
    phases: { review: { model: fable } },
  });
  if (decoded.kind !== "review") throw new Error("expected the review member");
  const withLater = (afterRound: number) => ({
    ...decoded,
    laterReviewModel: { afterRound, model: opus },
  });

  it("decodes settings without the key as off", () => {
    expect(decoded.laterReviewModel).toBeNull();
  });

  it.each([
    ["off", decoded, 1, fable],
    ["off, a late round", decoded, 9, fable],
    ["on, an early round", withLater(2), 1, fable],
    ["on, the last early round", withLater(2), 2, fable],
    ["on, the first later round", withLater(2), 3, opus],
    ["on, a custom boundary", withLater(4), 4, fable],
    ["on, past a custom boundary", withLater(4), 5, opus],
  ] as const)("%s", (_name, review, round, expected) => {
    expect(resolveBoardReviewTierModel(review, round)).toEqual(expected);
  });

  it("falls through to null when the phase has no model of its own", () => {
    expect(
      resolveBoardReviewTierModel(
        {
          ...decoded,
          phases: { ...decoded.phases, review: { ...decoded.phases.review, model: null } },
        },
        1,
      ),
    ).toBeNull();
  });
});

describe("resolveBoardReviewTierRuntimeMode (T3O-98)", () => {
  const opus = { instanceId: ProviderInstanceId.make("anthropic"), model: "claude-opus-5-5" };
  const decode = (laterReviewModel: unknown) => {
    const decoded = decodeStageExecution({
      kind: "review",
      laterReviewModel,
      phases: { review: { runtimeMode: "approval-required" } },
    });
    if (decoded.kind !== "review") throw new Error("expected the review member");
    return decoded;
  };

  it("decodes a later model stored before it had a level, and round-trips one with it", () => {
    expect(decode({ afterRound: 2, model: opus }).laterReviewModel).toEqual({
      afterRound: 2,
      model: opus,
    });
    const withLevel = decode({ afterRound: 2, model: opus, runtimeMode: "full-access" });
    expect(withLevel.laterReviewModel?.runtimeMode).toBe("full-access");
    expect(decodeStageExecution(encodeStageExecution(withLevel))).toEqual(withLevel);
  });

  it.each([
    ["off", null, 9, "approval-required"],
    [
      "on, at the boundary",
      { afterRound: 2, model: opus, runtimeMode: "full-access" },
      2,
      "approval-required",
    ],
    [
      "on, past the boundary",
      { afterRound: 2, model: opus, runtimeMode: "full-access" },
      3,
      "full-access",
    ],
    ["on, no level of its own inherits", { afterRound: 2, model: opus }, 3, "approval-required"],
  ] as const)("%s", (_name, later, round, expected) => {
    expect(resolveBoardReviewTierRuntimeMode(decode(later), round)).toBe(expected);
  });
});

describe("per-card model overrides (t3o-29)", () => {
  const build = BOARD_SEED_STAGE_IDS.building;
  const review = BOARD_SEED_STAGE_IDS.review;
  const opus = { instanceId: ProviderInstanceId.make("anthropic"), model: "claude-opus-5" };
  const haiku = { instanceId: ProviderInstanceId.make("anthropic"), model: "claude-haiku-4-5" };

  // A legacy payload decoding to null overrides is covered in
  // `boardReviewLoop.test.ts`, alongside the legacy card fixture.
  it("an empty map overrides nothing, exactly as null does", () => {
    expect(isEmptyBoardCardModelOverrides(null)).toBe(true);
    expect(isEmptyBoardCardModelOverrides({})).toBe(true);
    expect(isEmptyBoardCardModelOverrides({ [build]: opus })).toBe(false);
  });

  it("resolves the card's own override ahead of its parent's", () => {
    expect(
      resolveBoardCardStageModelOverride({
        card: { modelOverrides: { [build]: opus } },
        ancestors: [{ modelOverrides: { [build]: haiku } }],
        stageId: build,
      }),
    ).toEqual(opus);
  });

  it("AC4: a child with no override of its own resolves its parent's", () => {
    expect(
      resolveBoardCardStageModelOverride({
        card: { modelOverrides: null },
        ancestors: [{ modelOverrides: { [build]: haiku } }],
        stageId: build,
      }),
    ).toEqual(haiku);
  });

  it("resolves per stage, so a parent's Build override never leaks into Review", () => {
    expect(
      resolveBoardCardStageModelOverride({
        card: { modelOverrides: null },
        ancestors: [{ modelOverrides: { [build]: haiku } }],
        stageId: review,
      }),
    ).toBeNull();
  });

  it("resolves null for a top-level card that overrides nothing", () => {
    expect(
      resolveBoardCardStageModelOverride({
        card: { modelOverrides: null },
        ancestors: [],
        stageId: build,
      }),
    ).toBeNull();
  });

  it("walks the whole ancestor chain, nearest group first (T3O-27)", () => {
    expect(
      resolveBoardCardStageModelOverride({
        card: { modelOverrides: null },
        ancestors: [{ modelOverrides: null }, { modelOverrides: { [build]: haiku } }],
        stageId: build,
      }),
    ).toEqual(haiku);
    expect(
      resolveBoardCardStageModelOverride({
        card: { modelOverrides: null },
        ancestors: [{ modelOverrides: { [build]: opus } }, { modelOverrides: { [build]: haiku } }],
        stageId: build,
      }),
    ).toEqual(opus);
  });

  it("narrows an override to its model half, dropping the access level", () => {
    // The access level rides the override but is NOT part of the model
    // selection the spawn carries; conflating them would put a runtimeMode key
    // into a BoardModelSelection that no decoder expects.
    expect(boardModelSelectionOfOverride({ ...opus, runtimeMode: "approval-required" })).toEqual(
      opus,
    );
    const withOptions = { ...opus, options: [{ id: "reasoning", value: "high" }] } as const;
    expect(boardModelSelectionOfOverride(withOptions)).toEqual(withOptions);
  });
});

describe("build-stage human-in-the-loop stance (t3o-15 D6, T3O-27, T3O-150)", () => {
  // The shipped defaults: a plan-less card pauses for a human, a planned one
  // runs unattended.
  const shipped = { humanInLoopWithPlan: false, humanInLoopWithoutPlan: true };
  const stance = (explicit: boolean | null, autoBuild: boolean, hasPlan: boolean, exec = shipped) =>
    boardBuildHumanInLoop({ explicit, autoBuild, exec, hasPlan });

  it("flips a card's default on whether it has a plan", () => {
    expect(stance(null, false, false)).toEqual({ value: true, basis: "no-plan" });
    expect(stance(null, false, true)).toEqual({ value: false, basis: "plan" });
  });

  it("still honours a with-plan pause the user switched on", () => {
    const pauseAll = { humanInLoopWithPlan: true, humanInLoopWithoutPlan: true };
    expect(stance(null, false, true, pauseAll)).toEqual({ value: true, basis: "plan" });
  });

  it("runs an untoggled card unattended under Auto-build, whatever the plan default", () => {
    expect(stance(null, true, false)).toEqual({ value: false, basis: "auto-build" });
    const pauseAll = { humanInLoopWithPlan: true, humanInLoopWithoutPlan: true };
    expect(stance(null, true, true, pauseAll)).toEqual({ value: false, basis: "auto-build" });
  });

  it("lets a person's explicit toggle win over Auto-build", () => {
    expect(stance(true, true, true)).toEqual({ value: true, basis: "explicit" });
    expect(stance(false, true, false)).toEqual({ value: false, basis: "explicit" });
    expect(stance(false, false, false)).toEqual({ value: false, basis: "explicit" });
    expect(stance(true, false, true)).toEqual({ value: true, basis: "explicit" });
  });
});

describe("cards that need a human (boardCardAttention)", () => {
  const card = (overrides: Partial<BoardCardShell>): BoardCardShell => ({
    ...fullyPopulatedShell,
    stage: BOARD_SEED_STAGE_IDS.building,
    stalled: false,
    held: false,
    awaitingInput: false,
    stepRunning: false,
    stepAwaiting: null,
    queued: false,
    // The base fixture's `waiting` with `awaitingInput: false` is a pending
    // permission request — rest on no thread so only the cases that
    // ask for one get one.
    threadState: "none",
    archivedAt: null,
    planCount: 0,
    // The base fixture is a split parent (it populates every field); zero the
    // child counts so the default card is an ordinary one and only the cases
    // that ask for a split get one.
    planTotal: 0,
    planDone: 0,
    splitApproved: false,
    ...overrides,
  });
  /** The base fixture is fully populated, review summary included — strip it
      unless the case under test is about the loop, or every card would read as
      a held review. */
  const attention = (
    overrides: Partial<BoardCardShell>,
    /** The settle-grace inputs the board page joins client-side.
        Omitted by every other case, which is what the production callers that
        hold no thread shells do — and means "no grace". */
    settle?: { readonly threadIdleSince?: string | null; readonly now?: number },
  ) => {
    const { reviewOutcome, reviewHeldOutcome, reviewRoundComplete, ...rest } = card(overrides);
    const shell =
      overrides.reviewOutcome === undefined
        ? rest
        : { ...rest, reviewOutcome, reviewHeldOutcome, reviewRoundComplete };
    return boardCardAttention({
      card: { ...shell, threadIdleSince: settle?.threadIdleSince },
      stages: BOARD_SEED_STAGES,
      now: settle?.now,
    });
  };

  it("ranks the reasons, loudest first", () => {
    // The ranking IS the contract: a card can satisfy several at once and the
    // face has room for one.
    // A human's own stop outranks everything: it is the definitive
    // statement about the card's live step, and they made it a beat ago.
    expect(
      attention({ stepAwaiting: "paused", stalled: true, held: true, awaitingInput: true })?.reason,
    ).toBe("paused");
    expect(attention({ stalled: true, held: true, awaitingInput: true })?.reason).toBe("stalled");
    expect(attention({ held: true, awaitingInput: true })?.reason).toBe("held");
    expect(attention({ awaitingInput: true })?.reason).toBe("input");
    expect(attention({})).toBeNull();
  });

  it("keeps its tones apart — a question is not a failure", () => {
    expect(attention({ stalled: true })?.tone).toBe("warning");
    expect(attention({ held: true })?.tone).toBe("warning");
    expect(attention({ awaitingInput: true })?.tone).toBe("attention");
    // Neutral, per `docs/t3o/status-colours.md`: a paused card is held by the
    // user's own instruction and nothing is waiting on an answer, so it makes
    // no claim and takes no colour.
    expect(attention({ stepAwaiting: "paused" })?.tone).toBe("neutral");
    expect(attention({ stepAwaiting: "paused" })?.label).toBe("Paused");
  });

  it("reads a pending split as violet Input needed, naming the split (T3O-31)", () => {
    // No `planTotal`: the card has no children yet, so the split is pending.
    const {
      planTotal: _none,
      planDone: _noneDone,
      ...shell
    } = card({
      stage: BOARD_SEED_STAGE_IDS.planning,
      planCount: 3,
    });
    const pending = boardCardAttention({ card: shell, stages: BOARD_SEED_STAGES });
    expect(pending?.reason).toBe("approval");
    // A plan waiting on the human's approval is violet, not amber.
    expect(pending?.tone).toBe("attention");
    expect(pending?.label).toBe("Input needed");
    expect(pending?.detail).toContain("Split proposed · 3 cards");
  });

  it("does not ask for input on a split already approved to take effect after review (T3O-135)", () => {
    const {
      planTotal: _none,
      planDone: _noneDone,
      ...shell
    } = card({
      stage: BOARD_SEED_STAGE_IDS.planning,
      planCount: 3,
    });
    const approved = { ...shell, splitApproved: true };
    expect(boardCardAttention({ card: approved, stages: BOARD_SEED_STAGES })).toBeNull();
    // A settled planning step raises `held` on success too, just before the approval fires;
    // that must not re-raise Input needed (the server clears the flag on a failed run).
    expect(
      boardCardAttention({ card: { ...approved, held: true }, stages: BOARD_SEED_STAGES }),
    ).toBeNull();
    // Only the split reason is skipped: a real question still reads as Input needed.
    expect(
      boardCardAttention({ card: { ...approved, awaitingInput: true }, stages: BOARD_SEED_STAGES })
        ?.reason,
    ).toBe("input");
    // An approved-and-waiting child does not light its parent.
    const parent = card({ cardId: BoardCardId.make("card-parent"), planTotal: 1, planDone: 0 });
    const child = { ...approved, cardId: BoardCardId.make("c1"), parentCardId: parent.cardId };
    const unapproved = { ...child, splitApproved: false };
    expect(
      deriveBoardCardChildAttention({ cards: [parent, unapproved], stages: BOARD_SEED_STAGES }).get(
        parent.cardId,
      )?.reason,
    ).toBe("approval");
    expect(
      deriveBoardCardChildAttention({ cards: [parent, child], stages: BOARD_SEED_STAGES }).has(
        parent.cardId,
      ),
    ).toBe(false);
  });

  it("paints every reading of stalled amber, never red", () => {
    // Every reading of `stalled` is amber (docs/t3o/status-colours.md): nobody is working on
    // this card, even a usage-limit card counting down to its own resume.
    for (const stalledReason of [
      "usage-limit",
      "waiting-retry",
      "gave-up",
      "no-worktree",
    ] as const) {
      const chip = attention({ stalled: true, stalledReason });
      expect(chip?.reason).toBe("stalled");
      expect(chip?.tone).toBe("warning");
    }
  });

  it("gives a usage-limit chip's time as a deadline, not the resume (T3O-72)", () => {
    // `retryAt` is the safety-net wake a grace past the reset; v2 normally
    // resumes the thread before it, so "resuming 2:50am" would read late.
    const retryAt = "2026-10-26T14:50:00.000Z";
    const chip = attention(
      { stalled: true, stalledReason: "usage-limit", retryAt },
      { now: Date.parse(retryAt) - 60_000 },
    );
    expect(chip?.label).toMatch(/^Usage limit: resuming by /);
  });

  it("says a card whose branch could not be prepared cannot start (T3O-15)", () => {
    // Without its own words this read "Stalled — recovery gave up", which is
    // false: no agent ever ran, so there was nothing to recover.
    const chip = attention({ stalled: true, stalledReason: "no-worktree" });
    expect(chip?.label).toBe("Can't start: needs a human");
    expect(chip?.detail).toContain("Continue");
  });

  it("keeps saying Paused while the card's thread is still winding down", () => {
    // Not vetoed by the working dot: it asserts only that the human pressed Stop, which holds
    // between the pause landing and the interrupted turn ending.
    expect(attention({ stepAwaiting: "paused", threadState: "working" })?.reason).toBe("paused");
    expect(attention({ stepAwaiting: "paused", stepRunning: true })?.reason).toBe("paused");
    // …while the two it sits beside stay vetoed.
    expect(attention({ stepAwaiting: "stopped", threadState: "working" })).toBeNull();
  });

  it("never flags a finished or archived card", () => {
    // A card in Done has a settled step by definition, so without this every
    // finished card on the board would light up.
    expect(
      boardCardAttention({
        card: card({ stage: BOARD_SEED_STAGE_IDS.done, held: true, stalled: true }),
        stages: BOARD_SEED_STAGES,
      }),
    ).toBeNull();
    expect(attention({ archivedAt: "2026-01-01T00:00:00.000Z", stalled: true })).toBeNull();
  });

  it("ignores a held flag on a card sitting before the build role", () => {
    // `held` rests on the shell until the next select-step clears it, so a card
    // that ran a step and was dragged back to the backlog still carries it —
    // and a card in Ready waiting for Begin build is the resting state of the
    // whole backlog, not a card the pipeline parked.
    expect(attention({ stage: BOARD_SEED_STAGE_IDS.backlog, held: true })).toBeNull();
    expect(attention({ stage: BOARD_SEED_STAGE_IDS.ready, held: true })).toBeNull();
    // From the build role onward it means what it says.
    expect(attention({ stage: BOARD_SEED_STAGE_IDS.building, held: true })?.reason).toBe("held");
    expect(attention({ stage: BOARD_SEED_STAGE_IDS.merge, held: true })?.reason).toBe("held");
    // The other reasons are real wherever the card sits — a question asked from
    // a backlog card is still a question.
    expect(attention({ stage: BOARD_SEED_STAGE_IDS.backlog, awaitingInput: true })?.reason).toBe(
      "input",
    );
    expect(attention({ stage: BOARD_SEED_STAGE_IDS.backlog, stalled: true })?.reason).toBe(
      "stalled",
    );
  });

  it("never parks a split parent that is building through its children", () => {
    // The parent keeps its planning step's terminal row for the whole split —
    // `beginStageRun` refuses to start a run for it until the last child
    // finishes — so `held` alone would flag it "Needs a human" for the entire
    // build, when the split is exactly what is making progress.
    expect(attention({ held: true, planTotal: 3, planDone: 1 })).toBeNull();
    expect(attention({ held: true, planTotal: 3, planDone: 0 })).toBeNull();
    // Once every child is done the counts converge and a parked parent flags
    // normally — at that point nothing else is going to move it.
    expect(attention({ held: true, planTotal: 3, planDone: 3 })?.reason).toBe("held");
    // A card that is not a split parent is unaffected.
    expect(attention({ held: true, planTotal: 0 })?.reason).toBe("held");
  });

  it("lets a stuck child's roll-up reach a parent that is mid-split", () => {
    // The regression this pairs with: an own reason outranks an inherited one
    // in the renderer, so a parent that self-flagged `held` would permanently
    // shadow the roll-up of a genuinely stuck child.
    const parent = card({
      cardId: BoardCardId.make("card-parent"),
      held: true,
      planTotal: 2,
      planDone: 0,
    });
    const stuck = {
      ...card({ stalled: true }),
      cardId: BoardCardId.make("c1"),
      parentCardId: parent.cardId,
    };
    expect(boardCardAttention({ card: parent, stages: BOARD_SEED_STAGES })).toBeNull();
    expect(
      deriveBoardCardChildAttention({ cards: [parent, stuck], stages: BOARD_SEED_STAGES }).get(
        parent.cardId,
      )?.reason,
    ).toBe("stalled");
  });

  it("treats a held flag as stale while the step is live again", () => {
    // `held` rests on the shell until the next select-step clears it, and the
    // snapshot can arrive mid-flight.
    expect(attention({ held: true, stepRunning: true })).toBeNull();
    expect(attention({ held: true, queued: true })).toBeNull();
  });

  // A step parked on a human is a card-face fact. Before this the
  // card only learned about a waiting agent from the THREAD's pending question,
  // so a step parked for a question asked in prose said nothing at all.
  it("reads a step parked for a question as Input needed, in Planning as anywhere", () => {
    const asked = attention({
      stage: BOARD_SEED_STAGE_IDS.planning,
      stepAwaiting: "question",
    });
    expect(asked?.reason).toBe("input");
    expect(asked?.tone).toBe("attention");
    expect(asked?.label).toBe("Input needed");
  });

  it("reads a step that stopped without asking as Needs a human", () => {
    const stopped = attention({
      stage: BOARD_SEED_STAGE_IDS.planning,
      stepAwaiting: "stopped",
    });
    expect(stopped?.reason).toBe("stopped");
    expect(stopped?.tone).toBe("warning");
    expect(stopped?.label).toBe("Needs a human");
  });

  it("shows the ANSWERABLE fact when a card has both", () => {
    // The two are about different threads — `awaitingInput` ORs across every
    // live thread, `stepAwaiting` describes the one live step — so both can be
    // true at once. A question the human can click through and answer beats a
    // chip that says only that something stopped.
    expect(attention({ stepAwaiting: "stopped", awaitingInput: true })?.reason).toBe("input");
    // …but a stopped step with nothing answerable still gets its amber chip.
    expect(attention({ stepAwaiting: "stopped", awaitingInput: false })?.reason).toBe("stopped");
    // A stall outranks both: recovery gave up, which is louder than either.
    expect(attention({ stepAwaiting: "stopped", stalled: true })?.reason).toBe("stalled");
  });

  it("says nothing once the step is no longer parked", () => {
    expect(attention({ stepAwaiting: null })).toBeNull();
    // …and a finished card never asks for anything, whatever its flags say.
    expect(attention({ stage: BOARD_SEED_STAGE_IDS.done, stepAwaiting: "stopped" })).toBeNull();
  });

  // The card face showed the blue working dot and an amber "Needs a
  // human" at once, on a planning card whose agent was demonstrably mid-turn.
  it("never says a card needs a human while a thread on it is working", () => {
    // `turn.started` is not a resume signal, and a stale `turn.completed` can park a resumed
    // step, so a working thread outranks the parked row.
    expect(attention({ stepAwaiting: "stopped", threadState: "working" })).toBeNull();
    // Same lie in the other reason: a prose question the agent has since moved
    // past is not something to answer.
    expect(attention({ stepAwaiting: "question", threadState: "working" })).toBeNull();
    // The durable half of the dot vetoes it too — whatever lights the dot.
    expect(attention({ stepAwaiting: "stopped", stepRunning: true })).toBeNull();
  });

  // The same lie, one branch further up. `held` was deliberately exempt
  // from the working veto — it is a claim about the STAGE, not the agent — but
  // it wears the same three words, so a build that settled and was then chatted
  // with sat there in amber beside a pulsing blue dot.
  it("never says a card needs a human while a thread on it is working, held included", () => {
    expect(attention({ held: true, threadState: "working" })).toBeNull();
    // Both halves of the dot, and both stages the chip can appear in.
    expect(attention({ held: true, stepRunning: true })).toBeNull();
    expect(
      attention({ stage: BOARD_SEED_STAGE_IDS.merge, held: true, threadState: "working" }),
    ).toBeNull();
    // A held card whose thread is merely idle still flags — the veto is
    // EVIDENCE of work, never the absence of it.
    expect(attention({ held: true, threadState: "stopped" })?.reason).toBe("held");
    expect(attention({ held: true, threadState: "failed" })?.reason).toBe("held");
    // …and the answerable question the working card was hiding is now what it
    // shows, rather than nothing at all.
    expect(attention({ held: true, threadState: "working", awaitingInput: true })?.reason).toBe(
      "input",
    );
  });

  // A held card sat in amber for a whole CI pass. A running CI script
  // is not a thread and not `stepRunning`, so nothing vetoed the chip.
  it("never says a card needs a human while its CI round is active", () => {
    const ci = (phase: BoardCardCiPhase): BoardCardCi => ({
      runId: "ci-1",
      entry: 1,
      fixAttempts: 0,
      maxFixAttempts: 2,
      phase,
      steps: [],
    });
    // CI state only exists in the CI stage: the decider clears it on any move.
    const stage = BOARD_SEED_STAGE_IDS.ci;
    for (const phase of ["queued", "running"] as const) {
      expect(attention({ stage, held: true, ci: ci(phase) })).toBeNull();
      expect(attention({ stage, stepAwaiting: "stopped", ci: ci(phase) })).toBeNull();
    }
    // `fixing` outlives a dead fix agent, so only its thread can veto.
    expect(attention({ stage, held: true, threadState: "failed", ci: ci("fixing") })?.reason).toBe(
      "held",
    );
    expect(attention({ stage, stepAwaiting: "stopped", ci: ci("fixing") })?.reason).toBe("stopped");
    // Once the round settles the chip is back: stopped asks in its own words,
    // a pass leaves the held claim standing.
    expect(attention({ stage, held: true, ci: ci("stopped") })?.reason).toBe("ci-stopped");
    expect(attention({ stage, held: true, ci: ci("passed") })?.reason).toBe("held");
    expect(attention({ stage, held: true, ci: ci("held") })?.reason).toBe("held");
    expect(attention({ stage, stepAwaiting: "stopped", ci: ci("passed") })?.reason).toBe("stopped");
    // Real asks stay true during CI.
    expect(attention({ stage, held: true, awaitingInput: true, ci: ci("running") })?.reason).toBe(
      "input",
    );
  });

  it("still parks a step whose threads are stopped or provably dead", () => {
    // The veto is EVIDENCE of work, not the absence of it: a failed thread is
    // not working (it vetoes the dot too), so the parked step still flags.
    expect(attention({ stepAwaiting: "stopped", threadState: "failed" })?.reason).toBe("stopped");
    expect(attention({ stepAwaiting: "stopped", threadState: "stopped" })?.reason).toBe("stopped");
    expect(attention({ stepAwaiting: "stopped", threadState: "none" })?.reason).toBe("stopped");
  });

  it("never hides an answerable question behind the working dot", () => {
    // `awaitingInput` is a REAL pending question on a live thread, one click
    // from being answered — and a card can hold one while its step runs (a
    // review loop's next phase, a sibling thread). Only the step ROW's claim is
    // vetoed, never the thread's.
    expect(
      attention({ awaitingInput: true, stepRunning: true, threadState: "waiting" })?.reason,
    ).toBe("input");
  });

  // A thread blocked on a permission prompt is waiting on the human
  // exactly as much as one that asked a question, and the card said "Building"
  // with a blue dot — and its sub-board parent said nothing at all.
  describe("a thread waiting for permission", () => {
    // `waiting` without `awaitingInput` is a pending approval and nothing else
    // (`deriveBoardCardThreadState`).
    const permission = { threadState: "waiting", awaitingInput: false } as const;

    it("flags the card violet while its step is still running", () => {
      const flag = attention({ ...permission, stepRunning: true });
      expect(flag?.reason).toBe("permission");
      expect(flag?.tone).toBe("attention");
      expect(flag?.label).toBe("Needs permission");
    });

    // T3o: the answer gate never touches a permission prompt; an unattended planning run parked on
    // one reads violet, waiting on a human, never blue (T3O-115).
    it("flags an Auto-plan card parked on a permission prompt violet", () => {
      const flag = attention({
        ...permission,
        stepRunning: true,
        autoPlanSetting: true,
        autoPlanPending: true,
        stage: BOARD_SEED_STAGE_IDS.planning,
      });
      expect(flag?.reason).toBe("permission");
      expect(flag?.tone).toBe("attention");
    });

    it("derives from the thread shells the card already rides", () => {
      // The real shape: the provider's turn is still RUNNING, blocked on the
      // prompt — which is why the card used to read as working.
      const { threadState, awaitingInput } = deriveBoardCardThreadState({
        hasPendingApprovals: true,
        hasPendingUserInput: false,
        session: { status: "running" },
      });
      expect(attention({ threadState, awaitingInput })?.reason).toBe("permission");
    });

    // A delegate_task child's approval. The parent ended its turn with
    // the delegate in the background, so it has no running session of its own.
    it("turns violet for a subagent's approval under a parent idle on background work", () => {
      const parent = {
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        session: { status: "ready" },
        backgroundLiveness: "working",
      } as const;
      expect(deriveBoardCardThreadState(parent)).toMatchObject({
        threadState: "working",
        waitingOnBackground: true,
        awaitingSubagent: false,
      });
      const derived = deriveBoardCardThreadState({ ...parent, subagentAwaitingApproval: true });
      expect(derived).toEqual({
        threadState: "waiting",
        awaitingInput: false,
        waitingOnBackground: false,
        awaitingSubagent: true,
        awaitingSince: null,
      });
      const flag = attention({
        threadState: derived.threadState,
        awaitingInput: derived.awaitingInput,
        awaitingSubagent: derived.awaitingSubagent,
      });
      expect(flag?.reason).toBe("permission");
      expect(flag?.label).toBe("Needs permission");
      expect(flag?.detail).toBe(
        "A thread under this card's agent is waiting for you to approve a request",
      );
    });

    it("keeps the thread's own wording when a linked thread holds its own prompt too", () => {
      const own = {
        hasPendingApprovals: true,
        hasPendingUserInput: false,
        session: { status: "running" },
      };
      const sub = {
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        session: null,
        subagentAwaitingApproval: true,
      };
      const derived = deriveBoardCardThreadState([own, sub]);
      expect(derived.awaitingSubagent).toBe(false);
      expect(attention({ ...permission })?.detail).toBe(
        "A thread on this card is waiting for you to approve or deny a request",
      );
      // A question on the card still outranks a subagent's approval.
      expect(
        deriveBoardCardThreadState([{ ...sub, hasPendingUserInput: true }]).awaitingInput,
      ).toBe(true);
    });

    it("ranks just below a question and below the step's own verdicts", () => {
      // A question hides a prompt beside it: the card only knows SOME thread
      // waits and SOME thread asked, so a prompt is provable only alone.
      expect(attention({ threadState: "waiting", awaitingInput: true })?.reason).toBe("input");
      expect(attention({ ...permission, stalled: true })?.reason).toBe("stalled");
      expect(attention({ ...permission, stepAwaiting: "paused" })?.reason).toBe("paused");
      expect(attention({ ...permission, held: true })?.reason).toBe("held");
      expect(attention({ ...permission, stepAwaiting: "stopped" })?.reason).toBe("permission");
    });

    it("waits out no settle grace — it is answerable the moment it is asked", () => {
      const idleSince = "2026-10-10T00:00:00.000Z";
      expect(
        attention(permission, { threadIdleSince: idleSince, now: Date.parse(idleSince) })?.reason,
      ).toBe("permission");
    });

    it("rolls up to a sub-board parent", () => {
      const parent = card({ cardId: BoardCardId.make("card-parent"), planTotal: 1, planDone: 0 });
      const child = {
        ...card({ ...permission, stepRunning: true }),
        cardId: BoardCardId.make("c1"),
        parentCardId: parent.cardId,
      };
      const rolled = deriveBoardCardChildAttention({
        cards: [parent, child],
        stages: BOARD_SEED_STAGES,
      }).get(parent.cardId);
      expect(rolled?.reason).toBe("permission");
      expect(rolled?.tone).toBe("attention");
    });
  });

  // The second half of the same complaint — a card that stopped a beat
  // ago is not yet a card that needs a human. The turn ends, the step row parks
  // and the supervisor decides whether to resume, over several round trips that
  // do not land together, and the chip flashed amber through all of it.
  describe("the settle grace", () => {
    const idleAt = "2026-09-09T12:00:00.000Z";
    const idle = Date.parse(idleAt);
    const settle = (offsetMs: number) => ({ threadIdleSince: idleAt, now: idle + offsetMs });

    it("withholds both Needs-a-human chips until the thread has been quiet 5s", () => {
      expect(BOARD_ATTENTION_SETTLE_MS).toBe(5_000);
      for (const parked of [{ held: true }, { stepAwaiting: "stopped" as const }]) {
        expect(attention(parked, settle(0))).toBeNull();
        expect(attention(parked, settle(BOARD_ATTENTION_SETTLE_MS - 1))).toBeNull();
        // The grace is over the instant it elapses, not a tick later.
        expect(attention(parked, settle(BOARD_ATTENTION_SETTLE_MS))).not.toBeNull();
        expect(attention(parked, settle(60_000))).not.toBeNull();
      }
      expect(attention({ held: true }, settle(BOARD_ATTENTION_SETTLE_MS))?.reason).toBe("held");
      expect(
        attention({ stepAwaiting: "stopped" }, settle(BOARD_ATTENTION_SETTLE_MS))?.reason,
      ).toBe("stopped");
    });

    it("never delays a chip that is not claiming the card went quiet", () => {
      // A pending question is answerable the moment it is asked, a stall has
      // already exhausted recovery, and a pause is the human's own instruction.
      // None of them is guessing about a beat that has not finished.
      expect(attention({ awaitingInput: true }, settle(0))?.reason).toBe("input");
      expect(attention({ stepAwaiting: "question" }, settle(0))?.reason).toBe("input");
      expect(attention({ stalled: true }, settle(0))?.reason).toBe("stalled");
      expect(attention({ stepAwaiting: "paused" }, settle(0))?.reason).toBe("paused");
      // …and a graced `held` does not swallow the answerable question ranked
      // below it: the card says the thing the human can act on.
      expect(attention({ held: true, awaitingInput: true }, settle(0))?.reason).toBe("input");
    });

    it("fails open when it has no evidence the stop is fresh", () => {
      // Both halves or neither. A caller with no clock (the detail modal), a
      // card whose thread has never finished a turn, and a timestamp nothing
      // can parse all behave exactly as they did before the grace existed.
      expect(attention({ held: true })?.reason).toBe("held");
      expect(attention({ held: true }, { threadIdleSince: idleAt })?.reason).toBe("held");
      expect(attention({ held: true }, { now: idle })?.reason).toBe("held");
      expect(attention({ held: true }, { threadIdleSince: null, now: idle })?.reason).toBe("held");
      expect(attention({ held: true }, { threadIdleSince: "not a date", now: idle })?.reason).toBe(
        "held",
      );
    });

    it("applies to a parent's roll-up of its children too", () => {
      // One chip is not allowed to appear five seconds before the one it is
      // summarising.
      const parent = card({ cardId: BoardCardId.make("card-parent"), held: false });
      const child = {
        ...card({ stepAwaiting: "stopped" }),
        cardId: BoardCardId.make("c1"),
        parentCardId: parent.cardId,
        threadIdleSince: idleAt,
      };
      const rollUp = (now: number) =>
        deriveBoardCardChildAttention({
          cards: [parent, child],
          stages: BOARD_SEED_STAGES,
          now,
        }).get(parent.cardId);
      expect(rollUp(idle + 1_000)).toBeUndefined();
      expect(rollUp(idle + BOARD_ATTENTION_SETTLE_MS)?.reason).toBe("stopped");
    });
  });

  it("reads a review loop that ran out of rounds as needing a human", () => {
    const heldLoop = attention({
      stage: BOARD_SEED_STAGE_IDS.review,
      reviewOutcome: "running",
      reviewHeldOutcome: "round-cap",
      reviewRoundComplete: true,
    });
    expect(heldLoop?.reason).toBe("review-held");
    expect(heldLoop?.label).toBe("No convergence");
    // …but a loop still going is not: `running` on the wire only means the
    // ledger's rounds are accounted for.
    expect(
      attention({
        stage: BOARD_SEED_STAGE_IDS.review,
        reviewOutcome: "running",
        reviewHeldOutcome: "round-cap",
        reviewRoundComplete: true,
        stepRunning: true,
      }),
    ).toBeNull();
  });

  it("T3O-51: a stuck loop asks a human only while the card is in Code review", () => {
    const stuck = attention({
      stage: BOARD_SEED_STAGE_IDS.review,
      reviewOutcome: "stuck",
      reviewHeldOutcome: "round-cap",
      reviewRoundComplete: true,
      roundCurrent: 3,
    });
    expect(stuck?.reason).toBe("review-stuck");
    expect(stuck?.tone).toBe("attention");
    expect(stuck?.detail).toBe("Review is stuck on round 3, needs your call");
    expect(attention({ stage: BOARD_SEED_STAGE_IDS.merge, reviewOutcome: "stuck" })).toBeNull();
    // Advanced is neither a pass nor a call for a human, in any stage.
    for (const stage of [BOARD_SEED_STAGE_IDS.review, BOARD_SEED_STAGE_IDS.merge]) {
      expect(attention({ stage, reviewOutcome: "advanced", reviewRoundComplete: true })).toBeNull();
    }
  });

  it("rolls the WORST child up to the parent, with a count", () => {
    const parent = card({ cardId: BoardCardId.make("card-parent") });
    const children = [
      {
        ...card({ awaitingInput: true }),
        cardId: BoardCardId.make("c1"),
        parentCardId: parent.cardId,
      },
      { ...card({ stalled: true }), cardId: BoardCardId.make("c2"), parentCardId: parent.cardId },
      { ...card({}), cardId: BoardCardId.make("c3"), parentCardId: parent.cardId },
    ];
    const rolled = deriveBoardCardChildAttention({
      cards: [parent, ...children],
      stages: BOARD_SEED_STAGES,
    }).get(parent.cardId);
    // The stall outranks the question, and the healthy child is not counted.
    expect(rolled?.reason).toBe("stalled");
    expect(rolled?.childCount).toBe(2);
    expect(boardCardChildAttentionLabel(rolled!)).toBe("2 children need you");
  });

  it("rolls nothing up for a parent whose children are all fine", () => {
    const parent = card({ cardId: BoardCardId.make("card-parent") });
    const healthy = { ...card({}), cardId: BoardCardId.make("c1"), parentCardId: parent.cardId };
    expect(
      deriveBoardCardChildAttention({
        cards: [parent, healthy],
        stages: BOARD_SEED_STAGES,
      }).size,
    ).toBe(0);
  });
});

describe("a stall the board will end by itself (boardStallIsWaiting, T3O-22)", () => {
  it("splits the readings by whether anything is coming", () => {
    // The two the board restarts on its own clock…
    expect(boardStallIsWaiting("usage-limit")).toBe(true);
    expect(boardStallIsWaiting("waiting-retry")).toBe(true);
    // …and the ones that stay put until a human acts. The modal's banner reads
    // red and "stopped" for these and amber and "waiting to resume" for the
    // pair above; before this it called a card counting down to its own resume
    // a failure.
    expect(boardStallIsWaiting("gave-up")).toBe(false);
    expect(boardStallIsWaiting("no-worktree")).toBe(false);
    // A card that is not stalled at all carries no reason.
    expect(boardStallIsWaiting(null)).toBe(false);
    expect(boardStallIsWaiting(undefined)).toBe(false);
  });
});

describe("children actively working (deriveBoardCardChildRunning)", () => {
  const card = (overrides: Partial<BoardCardShell>): BoardCardShell => ({
    ...fullyPopulatedShell,
    stage: BOARD_SEED_STAGE_IDS.building,
    stalled: false,
    held: false,
    awaitingInput: false,
    stepRunning: false,
    queued: false,
    threadState: "none",
    archivedAt: null,
    planCount: 0,
    planTotal: 0,
    planDone: 0,
    ...overrides,
  });
  const parentId = BoardCardId.make("card-parent");
  const child = (id: string, overrides: Partial<BoardCardShell>): BoardCardShell => ({
    ...card(overrides),
    cardId: BoardCardId.make(id),
    parentCardId: parentId,
  });

  it("reads both halves of the working dot on a child", () => {
    // A child mid-turn and a child whose step is admitted-and-running between
    // thread spawns both count — the same two signals the card face lights on.
    expect(isBoardCardWorking(card({ threadState: "working" }))).toBe(true);
    expect(isBoardCardWorking(card({ stepRunning: true, threadState: "stopped" }))).toBe(true);
    expect(isBoardCardWorking(card({ queued: true }))).toBe(false);
    expect(isBoardCardWorking(card({ stalled: true, threadState: "stopped" }))).toBe(false);
  });

  it("T3O-16: a thread waiting on a human vetoes the running step's dot", () => {
    // A permission prompt (or a question) blocks the agent mid-turn: the step
    // is still admitted and running, but nothing is working until the human
    // answers — the card wears the violet chip instead of the blue dot.
    expect(isBoardCardWorking(card({ threadState: "waiting", stepRunning: true }))).toBe(false);
    // A pending question vetoes it too — including one held by an older
    // thread while a newer one is mid-turn, since "waiting" outranks
    // "working" when a card's threads are folded into one state.
    expect(
      isBoardCardWorking(card({ threadState: "waiting", awaitingInput: true, stepRunning: true })),
    ).toBe(false);
    const parent = card({ cardId: parentId, planTotal: 1, planDone: 0 });
    expect(
      deriveBoardCardChildRunning({
        cards: [parent, child("c1", { threadState: "waiting", stepRunning: true })],
      }).size,
    ).toBe(0);
  });

  it("T3O-16: only a wait with no question pending proves a permission prompt", () => {
    expect(isBoardCardAwaitingPermission(card({ threadState: "waiting" }))).toBe(true);
    expect(
      isBoardCardAwaitingPermission(card({ threadState: "waiting", awaitingInput: true })),
    ).toBe(false);
    expect(isBoardCardAwaitingPermission(card({ threadState: "working" }))).toBe(false);
  });

  it("T3O-68: a running CI script lights the dot", () => {
    const ci = (phase: BoardCardCiPhase): BoardCardCi => ({
      runId: "ci-1",
      entry: 1,
      fixAttempts: 0,
      maxFixAttempts: 2,
      phase,
      steps: [],
    });
    expect(isBoardCardWorking(card({ threadState: "stopped", ci: ci("running") }))).toBe(true);
    // A fix agent is a thread: a dead one leaves the dot dark.
    expect(isBoardCardWorking(card({ threadState: "failed", ci: ci("fixing") }))).toBe(false);
    expect(isBoardCardWorking(card({ threadState: "working", ci: ci("fixing") }))).toBe(true);
    // A dead thread from the stage before does not veto a live CI script.
    expect(isBoardCardWorking(card({ threadState: "failed", ci: ci("running") }))).toBe(true);
    // Queued does not light the dot, as nowhere else does.
    expect(isBoardCardWorking(card({ threadState: "stopped", ci: ci("queued") }))).toBe(false);
    expect(isBoardCardWorking(card({ threadState: "stopped", ci: ci("passed") }))).toBe(false);
    // A permission prompt still darkens it.
    expect(isBoardCardWorking(card({ threadState: "waiting", ci: ci("running") }))).toBe(false);
    expect(boardCardWorkingLabel(card({ threadState: "stopped", ci: ci("running") }))).toBe(
      "CI running",
    );
    expect(boardCardWorkingLabel(card({ threadState: "working", ci: ci("fixing") }))).toBe(
      "Thread running",
    );
    expect(boardCardWorkingLabel(card({ stepRunning: true }))).toBe("Thread running");
  });

  it("AC 13: a dead thread vetoes the board's claim that a step is running", () => {
    // The incident: the step row said `running` for twelve hours after the
    // thread doing it died with a server restart.
    expect(isBoardCardWorking(card({ threadState: "failed", stepRunning: true }))).toBe(false);
    // ...while the loop-stage gap this claim exists to cover is untouched.
    expect(isBoardCardWorking(card({ threadState: "stopped", stepRunning: true }))).toBe(true);
    expect(isBoardCardWorking(card({ threadState: "none", stepRunning: true }))).toBe(true);
  });

  it("AC 14: a split parent does not light for a child whose threads are all dead", () => {
    const parent = card({ cardId: parentId, planTotal: 2, planDone: 0, held: true });
    const running = deriveBoardCardChildRunning({
      cards: [
        parent,
        child("c1", { threadState: "failed", stepRunning: true }),
        child("c2", { threadState: "working" }),
      ],
    });
    expect(running.get(parentId)).toBe(1);
  });

  it("rolls a working child up to its parent, counted", () => {
    const parent = card({ cardId: parentId, planTotal: 3, planDone: 0, held: true });
    const running = deriveBoardCardChildRunning({
      cards: [
        parent,
        child("c1", { threadState: "working" }),
        child("c2", { stepRunning: true, threadState: "stopped" }),
        child("c3", { queued: true }),
      ],
    });
    // The queued child is not working, so it is not counted.
    expect(running.get(parentId)).toBe(2);
    expect(boardCardChildRunningLabel(2)).toBe("2 child threads running");
    expect(boardCardChildRunningLabel(1)).toBe("1 child thread running");
  });

  it("rolls nothing up for a parent whose whole split is queued", () => {
    // The distinction the dot exists to make: a parent runs no step of its own
    // during a split, so with every child waiting for a slot it must stay dark.
    const parent = card({ cardId: parentId, planTotal: 2, planDone: 0, held: true });
    const running = deriveBoardCardChildRunning({
      cards: [parent, child("c1", { queued: true }), child("c2", { queued: true })],
    });
    expect(running.size).toBe(0);
  });

  it("never counts a top-level card towards anything", () => {
    // No `parentCardId`, so a working top-level card contributes to no
    // roll-up — it lights its own dot and nothing else's.
    expect(deriveBoardCardChildRunning({ cards: [card({ threadState: "working" })] }).size).toBe(0);
  });

  it("keeps each parent's count to its own children", () => {
    const otherParentId = BoardCardId.make("card-other-parent");
    const running = deriveBoardCardChildRunning({
      cards: [
        child("c1", { threadState: "working" }),
        {
          ...card({ threadState: "working" }),
          cardId: BoardCardId.make("c2"),
          parentCardId: otherParentId,
        },
      ],
    });
    expect(running.get(parentId)).toBe(1);
    expect(running.get(otherParentId)).toBe(1);
  });
});

// ── Per-card base branch ────────────────────────────────────────────

describe("base branch shape (T3O-5, D5)", () => {
  it("accepts an ordinary local branch name, slashes and all", () => {
    for (const name of ["main", "develop", "release/2.4", "feat/board-mode", "v1.0"]) {
      expect(isBoardCardBaseBranchShape(name)).toBe(true);
    }
  });

  it("rejects the two shapes that would break silently downstream", () => {
    // `measureBaseTip`, `pullMergedBaseBranch` and the rebase target all
    // re-qualify a recorded base as `refs/heads/<name>`. An `origin/`-prefixed
    // or `refs/`-qualified value does not error there — it quietly measures
    // nothing, or creates a local branch literally called `origin/develop`.
    expect(isBoardCardBaseBranchShape("origin/develop")).toBe(false);
    expect(isBoardCardBaseBranchShape("refs/heads/develop")).toBe(false);
  });

  it("rejects the shapes git would not accept as a branch name either", () => {
    for (const name of ["", "   ", " develop", "develop ", "a b", "/develop", "develop/", "a..b"]) {
      expect(isBoardCardBaseBranchShape(name)).toBe(false);
    }
  });
});

describe("resolveBoardCardEffectiveBase (T3O-5, D2/D3)", () => {
  const topLevel = (baseBranch: string | null) => ({ parentCardId: null, baseBranch });

  it("AC1: a card with no pin follows the project default", () => {
    expect(
      resolveBoardCardEffectiveBase({ card: topLevel(null), cards: [], defaultBranch: "main" }),
    ).toBe("main");
  });

  it("AC2: a pinned card resolves its pin", () => {
    expect(
      resolveBoardCardEffectiveBase({
        card: topLevel("develop"),
        cards: [],
        defaultBranch: "main",
      }),
    ).toBe("develop");
  });

  it("answers null rather than inventing a branch when the default is unresolved", () => {
    // A client that has not loaded the project's refs yet must render nothing,
    // not a guess: the picker's value, the amber line and the reactor all read
    // this one function.
    expect(
      resolveBoardCardEffectiveBase({ card: topLevel(null), cards: [], defaultBranch: null }),
    ).toBeNull();
  });

  it("AC3: a child inherits its parent's live branch, whatever its own field says", () => {
    const parent = {
      id: BoardCardId.make("card-parent"),
      worktree: {
        branch: "board/card-parent",
        baseRefName: "main",
        path: null,
        status: "branch-only" as const,
        attempts: 1,
        lastError: null,
        reclaimBlockedReason: null,
      },
      pullRequest: null,
      pullRequestHistory: [],
    };
    expect(
      resolveBoardCardEffectiveBase({
        // Dead data by construction — the decider refuses to write it — and the
        // resolver must ignore it even so, or a stale row would silently
        // redirect a child away from its integration branch.
        card: { parentCardId: parent.id, baseBranch: "develop" },
        cards: [parent],
        defaultBranch: "main",
      }),
    ).toBe("board/card-parent");
  });
});

describe("isBoardCardBaseRetargeted (T3O-5, D14)", () => {
  const worktree = (baseRefName: string, status: BoardCardWorktree["status"] = "ready") => ({
    branch: "board/T3-1",
    baseRefName,
    path: status === "branch-only" ? null : "/tmp/wt",
    status,
    attempts: 1,
    lastError: null,
    reclaimBlockedReason: null,
  });

  it("is true when the card's stated base is not the one its branch was cut from", () => {
    expect(
      isBoardCardBaseRetargeted({
        card: { parentCardId: null, baseBranch: "develop", worktree: worktree("main") },
        cards: [],
        defaultBranch: "main",
      }),
    ).toBe(true);
  });

  it("AC19: reverting the pin clears it, with no stored flag to unset", () => {
    expect(
      isBoardCardBaseRetargeted({
        card: { parentCardId: null, baseBranch: null, worktree: worktree("main") },
        cards: [],
        defaultBranch: "main",
      }),
    ).toBe(false);
  });

  it("is false before a branch exists, and after one is reclaimed", () => {
    // Nothing is cut yet (or the ref is gone), so there is nothing to be
    // diverged FROM — a warning here would be about a rebase nobody needs.
    expect(
      isBoardCardBaseRetargeted({
        card: { parentCardId: null, baseBranch: "develop", worktree: null },
        cards: [],
        defaultBranch: "main",
      }),
    ).toBe(false);
    for (const status of ["failed", "reclaimed"] as const) {
      expect(
        isBoardCardBaseRetargeted({
          card: {
            parentCardId: null,
            baseBranch: "develop",
            worktree: worktree("main", status),
          },
          cards: [],
          defaultBranch: "main",
        }),
      ).toBe(false);
    }
  });

  it("an unpinned card in flight follows the project default when the project MOVES it", () => {
    // The unpinned rung resolves live, so moving a project's default retargets unpinned cards
    // that already have a branch. Deliberate: the picker stores null for "the default".
    expect(
      isBoardCardBaseRetargeted({
        card: { parentCardId: null, baseBranch: null, worktree: worktree("main") },
        cards: [],
        defaultBranch: "develop",
      }),
    ).toBe(true);
  });

  it("pinning the branch it was cut from is how a card sits out a default move", () => {
    // Same project change as above; this card expressed an opinion, so it is
    // not carried along. The pin is the documented opt-out, so it has to be a
    // real one.
    expect(
      isBoardCardBaseRetargeted({
        card: { parentCardId: null, baseBranch: "main", worktree: worktree("main") },
        cards: [],
        defaultBranch: "develop",
      }),
    ).toBe(false);
  });

  it("is false when the base cannot be resolved: staleness is measured, never assumed", () => {
    expect(
      isBoardCardBaseRetargeted({
        card: { parentCardId: null, baseBranch: null, worktree: worktree("main") },
        cards: [],
        defaultBranch: null,
      }),
    ).toBe(false);
  });
});

describe("a live merge conflict fix (isBoardConflictFixLive, T3O-9)", () => {
  const row = (
    overrides: Partial<Pick<BoardCardStepState, "stepLabel" | "status">>,
  ): Pick<BoardCardStepState, "stepLabel" | "status"> => ({
    stepLabel: BOARD_CONFLICT_STEP_LABEL,
    status: "running",
    ...overrides,
  });

  /** The whole status vocabulary, so a new status has to be classified here
      rather than silently landing on one side of the line. */
  const LIVE_STATUSES = ["pending", "queued", "running", "awaiting-input", "completing"] as const;
  const NOT_LIVE_STATUSES = ["stalled", "paused", "succeeded", "failed", "abandoned"] as const;

  it("covers every step status exactly once", () => {
    expect([...LIVE_STATUSES, ...NOT_LIVE_STATUSES].toSorted()).toEqual(
      [...BOARD_STEP_STATUSES].toSorted(),
    );
  });

  it("is live across the whole non-terminal window, queue included", () => {
    for (const status of LIVE_STATUSES) {
      expect(isBoardConflictFixLive(row({ status })), status).toBe(true);
    }
  });

  it("is not live once the step settles — or stalls, or a human pauses it", () => {
    for (const status of NOT_LIVE_STATUSES) {
      // `stalled` and `paused` draw their own louder chips, and two chips on one card is what
      // `boardCardAttention`'s ranking prevents.
      expect(isBoardConflictFixLive(row({ status })), status).toBe(false);
    }
  });

  it("ignores a step that is not a conflict fix, however busy it looks", () => {
    // The unarmed merge-stage re-entry conversation: a running step at the
    // merge stage with no step identity. This is the case the old
    // `stepRunning` inference called a conflict fix.
    expect(isBoardConflictFixLive(row({ stepLabel: null }))).toBe(false);
    expect(isBoardConflictFixLive(row({ stepLabel: "review@2" }))).toBe(false);
  });
});

describe("stamping a selected step's label (boardSelectedStepLabel, T3O-9)", () => {
  it("stamps the reserved label on the armed fix, and reads back as live", () => {
    const stamped = boardSelectedStepLabel("conflict", null);
    expect(stamped).toBe(BOARD_CONFLICT_STEP_LABEL);
    expect(isBoardConflictFixLive({ stepLabel: stamped, status: "running" })).toBe(true);
  });

  it("passes an ordinary executor label through untouched", () => {
    expect(boardSelectedStepLabel(null, reviewStepLabel("triage", 2))).toBe("Triage · round 2");
    expect(boardSelectedStepLabel(null, null)).toBe(null);
  });

  it("takes the reserved label off a plan the reactor did not arm", () => {
    // The label is the fix's whole identity downstream (`card-stalled` cannot ask the stage's
    // role), so a step merely named `Conflicts` must not light the pill.
    const stamped = boardSelectedStepLabel(null, BOARD_CONFLICT_STEP_LABEL);
    expect(stamped).toBe(null);
    expect(isBoardConflictFixLive({ stepLabel: stamped, status: "running" })).toBe(false);
  });

  it("stamps the CI-fix label on an armed CI fix, which is live as a CI fix only (T3O-12)", () => {
    const stamped = boardSelectedStepLabel("checks", null);
    expect(stamped).toBe(BOARD_CHECKS_FIX_STEP_LABEL);
    expect(isBoardChecksFixLive({ stepLabel: stamped, status: "running" })).toBe(true);
    expect(isBoardChecksFixLive({ stepLabel: stamped, status: "queued" })).toBe(true);
    expect(isBoardChecksFixLive({ stepLabel: stamped, status: "stalled" })).toBe(false);
    expect(isBoardConflictFixLive({ stepLabel: stamped, status: "running" })).toBe(false);
    expect(isBoardChecksFixLive({ stepLabel: BOARD_CONFLICT_STEP_LABEL, status: "running" })).toBe(
      false,
    );
  });

  it("takes the CI-fix label off a plan the reactor did not arm (T3O-12)", () => {
    expect(boardSelectedStepLabel(null, BOARD_CHECKS_FIX_STEP_LABEL)).toBe(null);
  });

  it("is not a label today's review loop can mint", () => {
    // Pins the only executor that names steps: every phase, first rounds.
    for (const phase of [...BOARD_REVIEW_PHASE_IDS, "sync"] as const) {
      for (let round = 1; round <= 5; round += 1) {
        expect(reviewStepLabel(phase, round)).not.toBe(BOARD_CONFLICT_STEP_LABEL);
        expect(reviewStepLabel(phase, round)).not.toBe(BOARD_CHECKS_FIX_STEP_LABEL);
      }
    }
  });
});

const decodePullRequestLink = Schema.decodeUnknownSync(BoardCardPullRequest);

describe("a pull request link's draft flag (T3O-12)", () => {
  const link = {
    number: 412,
    url: "https://example.test/pull/412",
    state: "open",
    title: null,
    headBranch: "board/t3o-12",
    baseRef: "t3o",
    checkedAt: "2026-10-03T00:00:00.000Z",
  } as const;

  it("decodes a link recorded before the flag existed as not a draft", () => {
    const decoded = decodePullRequestLink(link);
    expect(boardCardPullRequestIsOpenDraft(decoded)).toBe(false);
  });

  it("treats a draft flip as a change worth recording, and ready-vs-absent as none", () => {
    expect(boardCardPullRequestsEqual(link, { ...link, isDraft: true })).toBe(false);
    expect(boardCardPullRequestsEqual(link, { ...link, isDraft: false })).toBe(true);
  });

  it("tags only an OPEN draft", () => {
    expect(boardCardPullRequestIsOpenDraft({ ...link, isDraft: true })).toBe(true);
    expect(boardCardPullRequestIsOpenDraft({ ...link, state: "closed", isDraft: true })).toBe(
      false,
    );
    expect(boardCardPullRequestIsOpenDraft(null)).toBe(false);
  });
});

describe("boardOrderKeyBetween (T3O-27)", () => {
  it("returns a key strictly between its bounds", () => {
    for (const [low, high] of [
      ["", "m"],
      ["m", null],
      ["m", "n"],
      ["mz", "n"],
      ["b", "bb"],
    ] as const) {
      const key = boardOrderKeyBetween(low, high)!;
      expect(key > low).toBe(true);
      if (high !== null) expect(key < high).toBe(true);
    }
  });

  it("returns null when no key fits", () => {
    expect(boardOrderKeyBetween("", "a")).toBeNull();
    expect(boardOrderKeyBetween("x", "xa")).toBeNull();
    expect(boardOrderKeyBetween("n", "m")).toBeNull();
    expect(boardOrderKeyBetween("m", "m")).toBeNull();
  });
});

describe("top-of-column order keys (T3O-15)", () => {
  const sorted = (keys: ReadonlyArray<string>) => [...keys].sort();

  it("places a card above every key in the column", () => {
    const column = ["m", "mm", "g", "zz"];
    const key = boardPrependOrderKey(column);
    expect(sorted([...column, key])[0]).toBe(key);
  });

  it("gives an empty column the same midpoint an appended card gets", () => {
    expect(boardPrependOrderKey([])).toBe(boardAppendOrderKey([]));
  });

  it("keeps prepending forever, growing a digit rather than running out", () => {
    // Done takes every finished card, so the top of that column is prepended
    // to for the life of the board: 500 arrivals must still each sort first.
    const column: string[] = ["m"];
    for (let i = 0; i < 500; i += 1) {
      const key = boardPrependOrderKey(column);
      expect(sorted([...column, key])[0]).toBe(key);
      column.push(key);
    }
    // Fractional keys, not one digit per arrival: the key grows only when the
    // digit it halves runs out of room, so 500 arrivals cost a fraction of
    // 500 digits — the same growth the client's pinned-thread prepend has.
    expect(Math.max(...column.map((key) => key.length))).toBeLessThan(column.length / 4);
  });

  it("interleaves with keys a drag left behind", () => {
    // The client bisects with `pinOrderKeyBetween` over the same alphabet, so
    // a dragged card's key is just another key to sort above.
    const key = boardPrependOrderKey(["an", "b", "mmm"]);
    expect(sorted(["an", "b", "mmm", key])[0]).toBe(key);
  });

  it("sorts under a key nothing can precede rather than failing the placement", () => {
    // Only a hand-edited row produces these; the card still lands above every
    // key that does sort, which is where the eye expects it.
    const column = ["aaa", "m", "mm"];
    const key = boardPrependOrderKey(column);
    expect(sorted([...column, key]).indexOf(key)).toBe(1);
  });
});

describe("automation (T3O-38)", () => {
  const NOW = "2026-01-01T00:00:00.000Z";
  const blocker = (id: string, stage: BoardCard["stage"], archivedAt: string | null = null) => ({
    ...typicalCard(9),
    id: BoardCardId.make(id),
    stage,
    archivedAt,
  });
  /** The card under test: at Ready, top-level, waiting on whatever is passed. */
  const waiting = (overrides: Partial<BoardCard> = {}): BoardCard => ({
    ...typicalCard(1),
    id: BoardCardId.make("card-waiting"),
    stage: BOARD_SEED_STAGE_IDS.ready,
    ...overrides,
  });
  const boardWith = (cards: ReadonlyArray<BoardCard>) => ({ ...EMPTY_BOARD_STATE, cards });
  const groupCard = (
    id: string,
    overrides: Partial<NonNullable<BoardCard["group"]>>,
    parentCardId: BoardCardId | null = null,
  ): BoardCard => ({
    ...typicalCard(7),
    id: BoardCardId.make(id),
    key: id.toUpperCase(),
    parentCardId,
    stage: BOARD_SEED_STAGE_IDS.sprint,
    group: defaultBoardCardGroup(
      EMPTY_BOARD_STATE,
      { stage: BOARD_SEED_STAGE_IDS.sprint },
      overrides,
    ),
  });
  const resolve = (card: BoardCard, cards: ReadonlyArray<BoardCard>, boardWide = false) =>
    resolveBoardCardAutomationIn({
      board: boardWith([card, ...cards]),
      card,
      boardWideAutoMerge: boardWide,
    });

  describe("boardStageBeforeBuild", () => {
    it("names the stage immediately before the build role", () => {
      expect(boardStageBeforeBuild(EMPTY_BOARD_STATE)?.stageId).toBe(BOARD_SEED_STAGE_IDS.ready);
    });

    it("follows a REORDERED pipeline rather than a stage called Ready", () => {
      // Ready pushed behind Planning: the arm belongs wherever "the stage
      // before the build stage" ended up, not on the label.
      const reordered = {
        ...EMPTY_BOARD_STATE,
        stages: BOARD_SEED_STAGES.map((stage) =>
          stage.stageId === BOARD_SEED_STAGE_IDS.ready
            ? { ...stage, orderKey: "e" }
            : stage.stageId === BOARD_SEED_STAGE_IDS.planning
              ? { ...stage, orderKey: "h" }
              : stage,
        ),
      };
      expect(boardStageBeforeBuild(reordered)?.stageId).toBe(BOARD_SEED_STAGE_IDS.planning);
    });

    it("is null when the build role is the board's first stage, or absent", () => {
      const buildFirst = {
        ...EMPTY_BOARD_STATE,
        stages: BOARD_SEED_STAGES.filter(
          (stage) => stage.role === "build" || stage.role === "done",
        ),
      };
      expect(boardStageBeforeBuild(buildFirst)).toBe(null);
      const noBuild = {
        ...EMPTY_BOARD_STATE,
        stages: BOARD_SEED_STAGES.filter((stage) => stage.role !== "build"),
      };
      expect(boardStageBeforeBuild(noBuild)).toBe(null);
    });

    it("is the same stage the sub-board floor names", () => {
      // They coincide by construction; two names exist so neither reads as a
      // lie in the other's feature.
      expect(boardStageBeforeBuild(EMPTY_BOARD_STATE)?.stageId).toBe(
        boardSubBoardFloorStage(EMPTY_BOARD_STATE)?.stageId,
      );
    });
  });

  describe("resolveBoardCardAutomation", () => {
    it("is off with no source on a top-level card that sets nothing", () => {
      const card = waiting({ stage: BOARD_SEED_STAGE_IDS.backlog });
      const resolved = resolve(card, []);
      for (const toggle of ["autoPlan", "autoSignOff", "autoBuild", "autoMerge"] as const) {
        expect(resolved[toggle]).toMatchObject({ value: false, own: null, source: null });
        expect(resolved[toggle].locked).toBe(false);
      }
    });

    it("takes the nearest group's settings, and an own value overrides them", () => {
      const outer = groupCard("outer", { autoPlan: false, autoMerge: false });
      const inner = groupCard(
        "inner",
        { autoPlan: true, autoSignOff: true, autoMerge: true },
        outer.id,
      );
      const child = waiting({ stage: BOARD_SEED_STAGE_IDS.backlog, parentCardId: inner.id });
      const inherited = resolve(child, [outer, inner]);
      expect(inherited.autoPlan).toMatchObject({ value: true, source: "inherited" });
      expect(inherited.autoSignOff).toMatchObject({ value: true, source: "inherited" });
      const signOffOverridden = resolve({ ...child, autoSignOffSetting: false }, [outer, inner]);
      expect(signOffOverridden.autoSignOff).toMatchObject({ value: false, source: "own" });
      // Turning Auto-plan off leaves sign-off stored.
      const planOff = resolve({ ...child, autoPlanSetting: false }, [outer, inner]);
      expect(planOff.autoSignOff.value).toBe(true);
      expect(inherited.autoPlan.inheritedFrom).toEqual({ id: "inner", key: "INNER" });
      expect(inherited.autoMerge).toMatchObject({ value: true, source: "inherited" });
      const overridden = resolve({ ...child, autoPlanSetting: false, autoMergeSetting: false }, [
        outer,
        inner,
      ]);
      expect(overridden.autoPlan).toMatchObject({ value: false, own: false, source: "own" });
      expect(overridden.autoMerge).toMatchObject({ value: false, source: "own" });
    });

    it("inherits a group's Auto-build whether or not the group has begun (T3O-115)", () => {
      for (const started of [false, true]) {
        const group = groupCard("group", { autoBuild: true, started });
        const child = waiting({ parentCardId: group.id });
        expect(resolve(child, [group]).autoBuild).toMatchObject({
          value: true,
          source: "inherited",
        });
      }
    });

    it("turns every card's Auto-merge on, locked, when board-wide auto-merge is on", () => {
      const parent = groupCard("group", { autoMerge: false });
      for (const card of [
        waiting({ autoMergeSetting: false }),
        waiting({ parentCardId: parent.id }),
        parent,
      ]) {
        const merge = resolve(card, [parent], true).autoMerge;
        expect(merge).toMatchObject({ value: true, source: "board", locked: true });
        expect(merge.lockReason).toBe(BOARD_AUTOMATION_BOARD_WIDE_MERGE_REASON);
      }
    });

    it("a legacy split parent with no group settings always arms its children's merge", () => {
      const legacy = { ...waiting({ id: BoardCardId.make("legacy") }), group: null };
      const child = waiting({ parentCardId: legacy.id });
      expect(resolve(child, [legacy]).autoMerge.value).toBe(true);
      expect(resolve(child, [legacy]).autoPlan.value).toBe(false);
    });

    it("locks Auto-plan once planning is finished and Auto-build once building", () => {
      const at = (stage: BoardCard["stage"]) => resolve(waiting({ stage }), []);
      expect(at(BOARD_SEED_STAGE_IDS.planning).autoPlan.locked).toBe(false);
      expect(at(BOARD_SEED_STAGE_IDS.ready).autoPlan).toMatchObject({
        locked: true,
        lockReason: "Planning is finished.",
      });
      expect(at(BOARD_SEED_STAGE_IDS.planning).autoSignOff.locked).toBe(false);
      expect(at(BOARD_SEED_STAGE_IDS.ready).autoSignOff).toMatchObject({
        locked: true,
        lockReason: "Planning is finished.",
      });
      expect(at(BOARD_SEED_STAGE_IDS.ready).autoBuild.locked).toBe(false);
      expect(at(BOARD_SEED_STAGE_IDS.building).autoBuild.lockReason).toBe("Building now.");
      expect(at(BOARD_SEED_STAGE_IDS.review).autoBuild.lockReason).toBe("Already built.");
      expect(at(BOARD_SEED_STAGE_IDS.done).autoMerge.locked).toBe(false);
      // A planning run that already finished leaves Auto-plan switchable while in
      // Planning, so a still-working thread can be handed over.
      const card = waiting({ stage: BOARD_SEED_STAGE_IDS.planning });
      const succeeded = decodeStepState({
        cardId: card.id,
        stepId: BOARD_SEED_STAGE_IDS.planning,
        stepLabel: null,
        attempt: 1,
        stallCount: 0,
        lastNudgeAt: null,
        prompt: "Plan it.",
        providerInstanceId: "codex",
        model: "gpt-5-codex",
        mode: "plan",
        humanInLoop: true,
        maxAttempts: 3,
        timeoutMs: 600_000,
        threadId: null,
        status: "succeeded",
        slotHeld: false,
        startedAt: null,
        updatedAt: NOW,
      });
      const board = { ...boardWith([card]), stepStates: [succeeded] };
      expect(boardCardPlanningFinished(board, card)).toBe(true);
      expect(
        resolveBoardCardAutomationIn({ board, card, boardWideAutoMerge: false }).autoPlan,
      ).toMatchObject({ locked: false, lockReason: null });
    });
  });

  describe("boardGateDue (T3O-115)", () => {
    const open = blocker("blocker-open", BOARD_SEED_STAGE_IDS.building);
    const done = blocker("blocker-done", BOARD_SEED_STAGE_IDS.done);
    const archived = blocker("blocker-archived", BOARD_SEED_STAGE_IDS.building, NOW);
    const ENTERED = "2026-01-02T00:00:00.000Z";
    const armed = (overrides: Partial<BoardCard> = {}) =>
      waiting({ autoBuildSetting: true, ...overrides });
    const planning = (overrides: Partial<BoardCard> = {}) =>
      waiting({ stage: BOARD_SEED_STAGE_IDS.planning, stageEnteredAt: ENTERED, ...overrides });
    const step = (
      card: BoardCard,
      overrides: Partial<BoardCardStepState> = {},
    ): BoardCardStepState => ({
      ...decodeStepState({
        cardId: card.id,
        stepId: BOARD_SEED_STAGE_IDS.planning,
        stepLabel: null,
        attempt: 1,
        stallCount: 0,
        lastNudgeAt: null,
        prompt: "Plan it.",
        providerInstanceId: "codex",
        model: "gpt-5-codex",
        mode: "plan",
        humanInLoop: false,
        maxAttempts: 3,
        timeoutMs: 600_000,
        threadId: null,
        status: "succeeded",
        slotHeld: false,
        startedAt: null,
        updatedAt: NOW,
        stageEnteredAt: ENTERED,
      }),
      ...overrides,
    });
    const plan = (card: BoardCard, ordinal: number): BoardPlan => ({
      planId: BoardPlanId.make(`${card.id}::p${ordinal}`),
      cardId: card.id,
      title: `Plan ${ordinal}`,
      summary: "Summary.",
      dependsOn: [],
      ordinal,
      locked: false,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const due = (input: {
      readonly card: BoardCard;
      readonly others?: ReadonlyArray<BoardCard>;
      readonly step?: BoardCardStepState;
      readonly plans?: number;
      readonly settings?: typeof DEFAULT_BOARD_SETTINGS;
      readonly unreachable?: ReadonlyArray<string>;
      readonly nowMs?: number;
    }) =>
      boardGateDue({
        board: {
          ...boardWith([input.card, ...(input.others ?? [])]),
          stepStates: input.step === undefined ? [] : [input.step],
          plans: Array.from({ length: input.plans ?? 0 }, (_, index) => plan(input.card, index)),
        },
        card: input.card,
        settings: input.settings ?? DEFAULT_BOARD_SETTINGS,
        ...(input.unreachable === undefined
          ? {}
          : { workerUnreachable: (id: string) => input.unreachable!.includes(id) }),
        ...(input.nowMs === undefined ? {} : { nowMs: input.nowMs }),
      })?.gate ?? null;

    describe("merge gates (T3O-116)", () => {
      const link = (state: "open" | "merged"): BoardCardPullRequest => ({
        number: 7,
        url: "https://example.test/pull/7",
        state,
        title: null,
        headBranch: "board/card",
        baseRef: "main",
        checkedAt: NOW,
      });
      const atMerge = (overrides: Partial<BoardCard> = {}) =>
        waiting({
          stage: BOARD_SEED_STAGE_IDS.merge,
          autoMergeSetting: true,
          pullRequest: link("open"),
          ...overrides,
        });
      const hold = (overrides: Partial<BoardCardAutoMergeHold> = {}): BoardCardAutoMergeHold => ({
        reason: "Checks are still running.",
        classification: "soft",
        detail: null,
        attempt: 1,
        heldSince: NOW,
        retryAt: null,
        headSha: "sha-one",
        ...overrides,
      });
      const at = Date.parse(NOW);

      it("merged-done comes first: a merged pull request is never merged again", () => {
        expect(due({ card: atMerge({ pullRequest: link("merged") }) })).toBe("merged-done");
        // Whatever else holds the merge back, and whether or not Auto-merge is on.
        expect(
          due({
            card: atMerge({
              pullRequest: link("merged"),
              autoMergeSetting: false,
              blocked: true,
              autoMergeHold: hold(),
            }),
          }),
        ).toBe("merged-done");
      });

      it("merge: Auto-merge on, not blocked, nothing running, no hold that applies", () => {
        expect(due({ card: atMerge() })).toBe("merge");
        expect(due({ card: atMerge({ autoMergeSetting: false }) })).toBe(null);
        expect(due({ card: atMerge({ blocked: true }) })).toBe(null);
        const running = step(atMerge(), { stepId: BOARD_SEED_STAGE_IDS.merge, status: "running" });
        expect(due({ card: atMerge(), step: running })).toBe(null);
        // The board-wide setting arms it too.
        const boardWide: typeof DEFAULT_BOARD_SETTINGS = {
          ...DEFAULT_BOARD_SETTINGS,
          pipeline: {
            ...DEFAULT_BOARD_SETTINGS.pipeline,
            [BOARD_SEED_STAGE_IDS.merge]: {
              ...DEFAULT_BOARD_MERGE_STAGE_EXECUTION,
              autoMerge: true,
            },
          },
        };
        expect(due({ card: atMerge({ autoMergeSetting: null }), settings: boardWide })).toBe(
          "merge",
        );
      });

      it("merge: a soft hold waits its rung; a hard hold waits for a person or a push", () => {
        const soft = atMerge({ autoMergeHold: hold({ retryAt: "2026-01-01T00:05:00.000Z" }) });
        expect(due({ card: soft, nowMs: at })).toBe(null);
        expect(due({ card: soft })).toBe(null);
        expect(due({ card: soft, nowMs: at + 5 * 60_000 })).toBe("merge");
        expect(due({ card: atMerge({ autoMergeHold: hold() }), nowMs: at + 3_600_000 })).toBe(null);
      });

      it("merge: a no-pull-request hold clears once a pull request is linked", () => {
        const stopped = hold({ classification: "other", stop: "no-pull-request", headSha: null });
        expect(due({ card: atMerge({ pullRequest: null }) })).toBe("merge");
        expect(due({ card: atMerge({ pullRequest: null, autoMergeHold: stopped }) })).toBe(null);
        expect(due({ card: atMerge({ autoMergeHold: stopped }) })).toBe("merge");
        // Any other stop stays until a person or a push revives it.
        const failed = hold({ classification: "other", stop: "fix-failed" });
        expect(due({ card: atMerge({ autoMergeHold: failed }) })).toBe(null);
      });

      it("merge: a queued card is the merge queue's to wake, unless it merged (T3O-128)", () => {
        const queued = atMerge({ mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt: NOW } });
        expect(due({ card: queued })).toBe(null);
        expect(due({ card: { ...queued, pullRequest: link("merged") } })).toBe("merged-done");
        // A place left from an earlier stay is not a place.
        expect(due({ card: { ...queued, stageEnteredAt: ENTERED } })).toBe("merge");
      });

      describe("the merge queue (T3O-128)", () => {
        const tree = (id: string, baseRefName = "main") => ({
          branch: `board/${id}`,
          baseRefName,
          path: `/wt/${id}`,
          status: "ready" as const,
          attempts: 1,
          lastError: null,
          reclaimBlockedReason: null,
        });
        const fixing = (id: string, overrides: Partial<BoardCard> = {}) =>
          atMerge({
            id: BoardCardId.make(id),
            orderKey: id,
            worktree: tree(id),
            mergeStay: { ...emptyBoardCardMergeStay(null), conflictFixes: 1, fixBaseTip: "main" },
            ...overrides,
          });
        const key = { projectId: fixing("x").projectId, baseRefName: "main" };
        const onWorker = (card: BoardCard): BoardCard => ({
          ...card,
          threadLinks: [
            {
              threadId: "thread-fix" as BoardCard["threadLinks"][number]["threadId"],
              role: BOARD_SEED_STAGE_IDS.merge,
              linkedAt: NOW,
              tombstonedAt: null,
              workerId: decodeWorkerId("worker-1") as NonNullable<
                BoardCard["threadLinks"][number]["workerId"]
              >,
            },
          ],
        });
        const isHead = (
          card: BoardCard,
          input: {
            readonly status?: BoardCardStepState["status"];
            readonly unreachable?: boolean;
            readonly pending?: boolean;
          } = {},
        ) =>
          boardMergeQueueHeads(
            {
              ...boardWith([card]),
              stepStates:
                input.status === undefined
                  ? []
                  : [
                      step(card, {
                        stepId: BOARD_SEED_STAGE_IDS.merge,
                        status: input.status,
                        threadId: "thread-fix" as BoardCardStepState["threadId"],
                      }),
                    ],
            },
            key,
            {
              workerUnreachable: () => input.unreachable === true,
              ...(input.pending === undefined ? {} : { mergeStillPending: () => input.pending! }),
            },
          ).length === 1;

        it.each([
          ["started a base fix this stay", fixing("a"), {}, true],
          [
            "never started one",
            fixing("a", { mergeStay: emptyBoardCardMergeStay(null) }),
            {},
            false,
          ],
          ["started one on an earlier stay", fixing("a", { stageEnteredAt: ENTERED }), {}, false],
          ["has merged", fixing("a", { pullRequest: link("merged") }), {}, false],
          ["is hard-held", fixing("a", { autoMergeHold: hold() }), {}, false],
          ["is blocked by a dependency", fixing("a", { blocked: true }), {}, false],
          [
            "is blocked while its fix still runs",
            fixing("a", { blocked: true }),
            { status: "running" },
            true,
          ],
          [
            "is soft-held, waiting on CI",
            fixing("a", { autoMergeHold: hold({ retryAt: NOW }) }),
            {},
            true,
          ],
          ["is fixing", fixing("a"), { status: "running" }, true],
          ["waits on a human", fixing("a"), { status: "awaiting-input" }, false],
          ["has stalled", fixing("a"), { status: "stalled" }, false],
          ["is paused", fixing("a"), { status: "paused" }, false],
          ["is fixing on a worker", onWorker(fixing("a")), { status: "running" }, true],
          [
            "is fixing on an unreachable worker",
            onWorker(fixing("a")),
            { status: "running", unreachable: true },
            false,
          ],
          ["merges into another base", fixing("a", { worktree: tree("a", "develop") }), {}, false],
          ["left the merge stage", fixing("a", { stage: BOARD_SEED_STAGE_IDS.review }), {}, false],
          ["is archived", fixing("a", { archivedAt: NOW }), {}, false],
          ["no longer waits on its own merge", fixing("a"), { pending: false }, false],
          [
            "fixed before and is queued again",
            fixing("a", {
              mergeStay: {
                ...emptyBoardCardMergeStay(null),
                conflictFixes: 1,
                fixBaseTip: "main",
                queuedAt: NOW,
              },
            }),
            {},
            false,
          ],
        ] as const)("a card that %s: head = %s", (_label, card, input, expected) => {
          expect(isHead(card, input)).toBe(expected);
        });

        it("wakes by priority, then queue time, then drag order", () => {
          const queued = (id: string, queuedAt: string, overrides: Partial<BoardCard> = {}) =>
            fixing(id, {
              mergeStay: { ...emptyBoardCardMergeStay(null), queuedAt },
              ...overrides,
            });
          const order = boardMergeQueueOrder(
            boardWith([
              queued("d", "2026-01-01T00:00:02.000Z"),
              queued("c", "2026-01-01T00:00:01.000Z"),
              queued("b", "2026-01-01T00:00:01.000Z"),
              queued("a", "2026-01-01T00:00:09.000Z", { priority: "urgent" }),
              fixing("head"),
            ]),
            key,
          ).map((card) => String(card.id));
          expect(order).toEqual(["a", "b", "c", "d"]);
        });
      });

      it("merge: an armed group is due once every live child is done", () => {
        const group = {
          ...groupCard("g", {}),
          stage: BOARD_SEED_STAGE_IDS.merge,
          autoMergeSetting: true,
          pullRequest: link("open"),
        };
        const child = (stage: BoardCard["stage"], archivedAt: string | null = null) =>
          waiting({
            id: BoardCardId.make(`child-${stage}`),
            parentCardId: group.id,
            stage,
            archivedAt,
          });
        expect(due({ card: group, others: [child(BOARD_SEED_STAGE_IDS.done)] })).toBe("merge");
        expect(due({ card: group, others: [child(BOARD_SEED_STAGE_IDS.building)] })).toBe(null);
        expect(due({ card: group, others: [child(BOARD_SEED_STAGE_IDS.building, NOW)] })).toBe(
          "merge",
        );
        expect(due({ card: { ...group, pullRequest: link("merged") } })).toBe("merged-done");
      });
    });

    it("plan: due in Planning with Auto-plan on and no step this stay", () => {
      const card = planning({ autoPlanSetting: true });
      expect(due({ card })).toBe("plan");
      // A step for this stay, whatever its status, is the step's own to drive.
      for (const status of ["pending", "queued", "running", "failed", "stalled"] as const) {
        expect(due({ card, step: step(card, { status }) })).toBe(null);
      }
      expect(due({ card: planning({ autoPlanSetting: false }) })).toBe(null);
      // A step left from an earlier stay does not count: re-plan.
      expect(due({ card, step: step(card, { stageEnteredAt: NOW }) })).toBe("plan");
      // A pending split waits at its own gate.
      expect(due({ card, plans: 2 })).toBe(null);
    });

    it("sign-off: one plan, planning finished this stay, regardless of who planned", () => {
      const card = planning({ autoSignOffSetting: true });
      expect(due({ card, step: step(card), plans: 1 })).toBe("sign-off");
      expect(due({ card, step: step(card, { status: "running" }), plans: 1 })).toBe(null);
      expect(due({ card, step: step(card), plans: 0 })).toBe(null);
      expect(due({ card: planning(), step: step(card), plans: 1 })).toBe(null);
      // Dragged back into Planning: the old success is not this stay's.
      expect(due({ card, step: step(card, { stageEnteredAt: NOW }), plans: 1 })).toBe(null);
    });

    it("review-start comes before sign-off, and sign-off waits for a started review", () => {
      const reviewed = planning({
        autoSignOffSetting: true,
        planReview: { enabled: true, rounds: 1, unattended: false },
      });
      expect(due({ card: reviewed, step: step(reviewed), plans: 1 })).toBe("review-start");
      const started = step(reviewed, { planReviewStartedAt: ENTERED });
      expect(due({ card: reviewed, step: started, plans: 1 })).toBe("sign-off");
      // No automation on: an armed review waits for a human's Start review.
      const attended = planning({ planReview: { enabled: true, rounds: 1, unattended: false } });
      expect(due({ card: attended, step: step(attended), plans: 1 })).toBe(null);
      // Unattended review alone starts it.
      const unattended = planning({ planReview: { enabled: true, rounds: 1, unattended: true } });
      expect(due({ card: unattended, step: step(unattended), plans: 1 })).toBe("review-start");
    });

    it("answer: an unattended review counts only while it runs", () => {
      const asked: Partial<BoardCardStepState> = {
        status: "awaiting-input",
        awaitingReason: "question",
        threadId: ThreadId.make("thread-asked"),
      };
      const reviewed = planning({ planReview: { enabled: true, rounds: 1, unattended: true } });
      // Attended planning before the review starts: the question is the person's.
      expect(due({ card: reviewed, step: step(reviewed, asked), plans: 1 })).toBe(null);
      const reviewing = step(reviewed, { ...asked, planReviewStartedAt: ENTERED });
      expect(due({ card: reviewed, step: reviewing, plans: 1 })).toBe("answer");
      const finished = step(reviewed, { ...reviewing, planReviewDoneAt: NOW });
      expect(due({ card: reviewed, step: finished, plans: 1 })).toBe(null);
      const autoPlanned = planning({ autoPlanSetting: true });
      expect(due({ card: autoPlanned, step: step(autoPlanned, asked) })).toBe("answer");
      // Answered this wait, then another write bumped the row: still answered.
      const answered = step(autoPlanned, { ...asked, autoAnswers: 1, autoAnsweredAt: NOW });
      expect(due({ card: autoPlanned, step: { ...answered, updatedAt: ENTERED } })).toBe(null);
    });

    it("review-start: a review enabled only by the Settings default is due", () => {
      const settings = decodeSettings({
        pipeline: {
          [BOARD_SEED_STAGE_IDS.planning]: {
            kind: "simple",
            planReview: { enabledByDefault: true, defaultRounds: 1, prompt: null },
          },
        },
      });
      const card = planning({ autoPlanSetting: true });
      expect(due({ card, step: step(card), plans: 1, settings })).toBe("review-start");
      expect(due({ card, step: step(card), plans: 1 })).toBe(null);
    });

    it("split-sign-off with two or more plans; split once an approval is recorded", () => {
      const card = planning({ autoSignOffSetting: true });
      expect(due({ card, step: step(card), plans: 2 })).toBe("split-sign-off");
      expect(due({ card: planning(), step: step(card), plans: 2 })).toBe(null);
      const approved = planning({
        pendingSplitApproval: {
          autoBuild: false,
          mergeTarget: "own",
          fingerprint: "fp",
          approvedAt: NOW,
        },
      });
      expect(due({ card: approved, step: step(approved), plans: 2 })).toBe("split");
      expect(due({ card: approved, step: step(approved, { status: "running" }), plans: 2 })).toBe(
        null,
      );
    });

    it("build: due at Ready once every dependency is done, or with none at all", () => {
      expect(due({ card: armed({ dependsOn: [done.id] }), others: [done] })).toBe("build");
      expect(due({ card: armed() })).toBe("build");
      expect(due({ card: armed({ dependsOn: [done.id, open.id] }), others: [done, open] })).toBe(
        null,
      );
      expect(due({ card: armed({ dependsOn: [archived.id] }), others: [archived] })).toBe("build");
      expect(due({ card: armed({ dependsOn: [BoardCardId.make("card-gone")] }) })).toBe(null);
      expect(due({ card: waiting({ autoBuildSetting: false }) })).toBe(null);
      // A pending split never builds as one card.
      expect(due({ card: armed(), plans: 2 })).toBe(null);
    });

    it("build: an inherited Auto-build is due whether or not the group has started", () => {
      for (const started of [false, true]) {
        const group = groupCard("group", { autoBuild: true, started });
        expect(due({ card: waiting({ parentCardId: group.id }), others: [group] })).toBe("build");
      }
      const parent = { ...groupCard("parent", { autoBuild: true }), dependsOn: [open.id] };
      expect(due({ card: waiting({ parentCardId: parent.id }), others: [parent, open] })).toBe(
        null,
      );
    });

    it("is never due for an archived card, a group, an unreachable worker or another stage", () => {
      expect(due({ card: armed({ archivedAt: NOW }) })).toBe(null);
      expect(due({ card: armed({ stage: BOARD_SEED_STAGE_IDS.backlog }) })).toBe(null);
      expect(due({ card: armed({ stage: BOARD_SEED_STAGE_IDS.building }) })).toBe(null);
      const group = {
        ...groupCard("g", {}),
        autoBuildSetting: true,
        stage: BOARD_SEED_STAGE_IDS.ready,
      };
      expect(due({ card: group })).toBe(null);
      const pinned = armed({ pinnedWorkerId: decodeWorkerId("worker-away") });
      expect(due({ card: pinned, unreachable: ["worker-away"] })).toBe(null);
      expect(due({ card: pinned, unreachable: [] })).toBe("build");
    });

    it("returns one gate per card, in pipeline order", () => {
      expect(BOARD_GATES).toEqual([
        "plan",
        "answer",
        "review-start",
        "sign-off",
        "split-sign-off",
        "split",
        "build",
        "review-settle",
        "merged-done",
        "merge",
      ]);
      // Every toggle on and planning finished: sign-off, not build, since the card is in Planning.
      const card = planning({
        autoPlanSetting: true,
        autoSignOffSetting: true,
        autoBuildSetting: true,
      });
      expect(due({ card, step: step(card), plans: 1 })).toBe("sign-off");
    });

    it.each([
      { kind: "eliminating" as const, at: NOW, commitAt: NOW, resumeStep: false },
      // T3o (T3O-160): a park holds the same gates.
      { kind: "later" as const, at: NOW, until: null, resumeStep: false },
      { kind: "someday" as const, at: NOW, until: NOW, resumeStep: true },
    ])("a suspended card ($kind) holds every gate but merged-done (T3O-159)", (suspension) => {
      const asked: Partial<BoardCardStepState> = {
        status: "awaiting-input",
        awaitingReason: "question",
        threadId: ThreadId.make("thread-asked"),
      };
      const approved = planning({
        pendingSplitApproval: {
          autoBuild: false,
          mergeTarget: "own",
          fingerprint: "fp",
          approvedAt: NOW,
        },
      });
      const reviewed = planning({
        autoSignOffSetting: true,
        planReview: { enabled: true, rounds: 1, unattended: false },
      });
      const cases: ReadonlyArray<readonly [string, Parameters<typeof due>[0]]> = [
        ["plan", { card: planning({ autoPlanSetting: true }) }],
        [
          "answer",
          {
            card: planning({ autoPlanSetting: true }),
            step: step(planning({ autoPlanSetting: true }), asked),
          },
        ],
        ["review-start", { card: reviewed, step: step(reviewed), plans: 1 }],
        [
          "sign-off",
          {
            card: planning({ autoSignOffSetting: true }),
            step: step(planning()),
            plans: 1,
          },
        ],
        [
          "split-sign-off",
          {
            card: planning({ autoSignOffSetting: true }),
            step: step(planning()),
            plans: 2,
          },
        ],
        ["split", { card: approved, step: step(approved), plans: 2 }],
        ["build", { card: armed() }],
        [
          "merge",
          {
            card: waiting({
              stage: BOARD_SEED_STAGE_IDS.merge,
              autoMergeSetting: true,
              pullRequest: {
                number: 7,
                url: "https://example.test/pull/7",
                state: "open",
                title: null,
                headBranch: "board/card",
                baseRef: "main",
                checkedAt: NOW,
              },
            }),
          },
        ],
      ];
      for (const [gate, input] of cases) {
        expect(due(input)).toBe(gate);
        expect(due({ ...input, card: { ...input.card, suspension } })).toBe(null);
      }
      // A pull request merged outside the board still moves the card to Done.
      const merged = waiting({
        stage: BOARD_SEED_STAGE_IDS.merge,
        suspension,
        pullRequest: {
          number: 7,
          url: "https://example.test/pull/7",
          state: "merged",
          title: null,
          headBranch: "board/card",
          baseRef: "main",
          checkedAt: NOW,
        },
      });
      expect(due({ card: merged })).toBe("merged-done");
    });
  });

  describe("boardCardAutoMergeArmed", () => {
    type Row = {
      readonly name: string;
      readonly own: boolean | null;
      readonly parent: Partial<NonNullable<BoardCard["group"]>> | null;
      readonly boardWide: boolean;
      readonly armed: boolean;
    };
    const rows: ReadonlyArray<Row> = [
      { name: "top-level, nothing set", own: null, parent: null, boardWide: false, armed: false },
      { name: "top-level, board-wide on", own: null, parent: null, boardWide: true, armed: true },
      { name: "top-level, own on", own: true, parent: null, boardWide: false, armed: true },
      {
        name: "board-wide beats an own off",
        own: false,
        parent: null,
        boardWide: true,
        armed: true,
      },
      {
        name: "trunk group, auto-merge on",
        own: null,
        parent: { target: "inherit", autoMerge: true },
        boardWide: false,
        armed: true,
      },
      {
        name: "own-branch group: its auto-merge decides, not its auto-build",
        own: null,
        parent: { target: "own", autoBuild: true, autoMerge: false },
        boardWide: false,
        armed: false,
      },
      {
        name: "own-branch group, auto-merge on",
        own: null,
        parent: { target: "own", autoMerge: true },
        boardWide: false,
        armed: true,
      },
      {
        name: "own off overrides the group",
        own: false,
        parent: { target: "inherit", autoMerge: true },
        boardWide: false,
        armed: false,
      },
      {
        name: "board-wide covers group children",
        own: null,
        parent: { target: "inherit", autoMerge: false },
        boardWide: true,
        armed: true,
      },
    ];
    it.each(rows)("$name", (row) => {
      const parent = row.parent === null ? null : groupCard("group", row.parent);
      const leaf = waiting({
        stage: BOARD_SEED_STAGE_IDS.merge,
        parentCardId: parent?.id ?? null,
        autoMergeSetting: row.own,
      });
      const board = boardWith(parent === null ? [leaf] : [parent, leaf]);
      expect(boardCardAutoMergeArmed({ board, card: leaf, boardWide: row.boardWide })).toBe(
        row.armed,
      );
      expect(resolve(leaf, parent === null ? [] : [parent], row.boardWide).autoMerge.value).toBe(
        row.armed,
      );
      // The client's shell resolution agrees with the aggregate's.
      const shells = board.cards.map((card) => boardCardShellFromCard(card));
      expect(
        boardShellAutoMergeArmedByCard({ shells, boardWide: row.boardWide }).get(String(leaf.id)),
      ).toBe(row.armed);
    });

    it("never arms an archived card, whatever is set", () => {
      const card = waiting({ autoMergeSetting: true, archivedAt: NOW });
      expect(boardCardAutoMergeArmed({ board: boardWith([card]), card, boardWide: true })).toBe(
        false,
      );
    });
  });
});

describe("auto-merge (T3O-38)", () => {
  const NOW = "2026-01-01T00:00:00.000Z";

  describe("boardCardAutoMergeGaveUp", () => {
    const hold = (retryAt: string | null): BoardCardAutoMergeHold => ({
      reason: "Required checks have not passed.",
      classification: "soft",
      detail: null,
      attempt: 3,
      heldSince: NOW,
      retryAt,
      headSha: null,
    });

    it("is false while rungs remain and true once the ladder stopped", () => {
      expect(boardCardAutoMergeGaveUp(null)).toBe(false);
      expect(boardCardAutoMergeGaveUp(hold("2026-01-01T00:03:00.000Z"))).toBe(false);
      expect(boardCardAutoMergeGaveUp(hold(null))).toBe(true);
    });
  });

  describe("isBoardCardAutoMergeSoft", () => {
    it("retries only `soft`; every named classification stops the ladder", () => {
      expect(isBoardCardAutoMergeSoft("soft")).toBe(true);
      for (const classification of [
        "checks-failed",
        "approval-required",
        "behind",
        "other",
      ] as const) {
        expect(isBoardCardAutoMergeSoft(classification)).toBe(false);
      }
    });
  });
});

describe("board column scope and arrival placement (T3O-27)", () => {
  const sorted = (keys: ReadonlyArray<string>) => [...keys].sort();
  const stage = BoardStageId.make("building");
  const done = BoardStageId.make("done");
  const parent = BoardCardId.make("parent-1");
  const card = (input: {
    readonly stage: string;
    readonly orderKey: string;
    readonly archivedAt?: string | null;
    readonly parentCardId?: BoardCardId | null;
  }) => ({
    stage: BoardStageId.make(input.stage),
    orderKey: input.orderKey,
    archivedAt: input.archivedAt ?? null,
    parentCardId: input.parentCardId ?? null,
  });

  describe("boardColumnOrderKeys", () => {
    it("spans every project, because the default board scope merges them", () => {
      // The bug this card fixes: one key space per stage, not one per project.
      const keys = boardColumnOrderKeys({
        cards: [
          card({ stage: "building", orderKey: "n" }),
          card({ stage: "building", orderKey: "u" }),
        ],
        stage,
        parentCardId: null,
      });
      expect(sorted(keys)).toEqual(["n", "u"]);
    });

    it("holds only the named stage", () => {
      const keys = boardColumnOrderKeys({
        cards: [
          card({ stage: "building", orderKey: "n" }),
          card({ stage: "backlog", orderKey: "z" }),
        ],
        stage,
        parentCardId: null,
      });
      expect(keys).toEqual(["n"]);
    });

    it("excludes archived cards, which have left the board", () => {
      const keys = boardColumnOrderKeys({
        cards: [
          card({ stage: "building", orderKey: "n" }),
          card({ stage: "building", orderKey: "zz", archivedAt: "2026-01-01T00:00:00.000Z" }),
        ],
        stage,
        parentCardId: null,
      });
      expect(keys).toEqual(["n"]);
    });

    it("separates the root board from a parent's sub-board", () => {
      const cards = [
        card({ stage: "building", orderKey: "n" }),
        card({ stage: "building", orderKey: "u", parentCardId: parent }),
      ];
      expect(boardColumnOrderKeys({ cards, stage, parentCardId: null })).toEqual(["n"]);
      expect(boardColumnOrderKeys({ cards, stage, parentCardId: parent })).toEqual(["u"]);
    });
  });

  describe("boardArrivalOrderKey", () => {
    it("lands a card below every card in the stage, whatever project they are in", () => {
      const cards = [
        card({ stage: "building", orderKey: "n" }),
        card({ stage: "building", orderKey: "u" }),
      ];
      const key = boardArrivalOrderKey({ cards, stage, parentCardId: null, doneStageId: done });
      expect(sorted(["n", "u", key]).at(-1)).toBe(key);
    });

    it("does not let an unrelated stage push the key down", () => {
      const key = boardArrivalOrderKey({
        cards: [card({ stage: "backlog", orderKey: "zzzz" })],
        stage,
        parentCardId: null,
        doneStageId: done,
      });
      expect(key).toBe(LEGACY_BOARD_CARD_ORDER_KEY);
    });

    it("lands a card ARRIVING in the done-role stage at the top instead", () => {
      const cards = [
        card({ stage: "done", orderKey: "m" }),
        card({ stage: "done", orderKey: "u" }),
      ];
      const key = boardArrivalOrderKey({
        cards,
        stage: done,
        parentCardId: null,
        doneStageId: done,
      });
      expect(sorted(["m", "u", key])[0]).toBe(key);
    });

    it("appends when the board has no done-role stage at all", () => {
      const cards = [card({ stage: "done", orderKey: "m" })];
      const key = boardArrivalOrderKey({
        cards,
        stage: done,
        parentCardId: null,
        doneStageId: null,
      });
      expect(sorted(["m", key]).at(-1)).toBe(key);
    });

    it("keeps successive arrivals in arrival order", () => {
      const cards: Array<ReturnType<typeof card>> = [];
      const placed: Array<string> = [];
      for (let i = 0; i < 50; i += 1) {
        const key = boardArrivalOrderKey({ cards, stage, parentCardId: null, doneStageId: done });
        placed.push(key);
        cards.push(card({ stage: "building", orderKey: key }));
      }
      expect(sorted(placed)).toEqual(placed);
    });
  });
});

// A pull request an earlier card on the same branch name closed.
describe("boardPullRequestPredatesCard", () => {
  const created = "2026-10-19T19:07:15.683Z";
  it("is true only for a non-open pull request that closed before the card", () => {
    expect(
      boardPullRequestPredatesCard({ state: "merged", closedAt: "2026-09-09T10:00:00Z" }, created),
    ).toBe(true);
    expect(
      boardPullRequestPredatesCard({ state: "closed", closedAt: "2026-09-09T10:00:00Z" }, created),
    ).toBe(true);
    expect(
      boardPullRequestPredatesCard({ state: "merged", closedAt: "2026-10-20T01:00:00Z" }, created),
    ).toBe(false);
  });

  it("never disowns an open pull request, or one with no known date", () => {
    expect(
      boardPullRequestPredatesCard({ state: "open", closedAt: "2026-09-09T10:00:00Z" }, created),
    ).toBe(false);
    expect(boardPullRequestPredatesCard({ state: "merged" }, created)).toBe(false);
    expect(boardPullRequestPredatesCard({ state: "merged", closedAt: null }, created)).toBe(false);
    expect(boardPullRequestPredatesCard({ state: "merged", closedAt: "garbage" }, created)).toBe(
      false,
    );
  });

  it("compares instants, not strings, across fractional-second formats", () => {
    expect(
      boardPullRequestPredatesCard({ state: "merged", closedAt: "2026-10-19T19:07:15Z" }, created),
    ).toBe(true);
  });
});

describe("boardCardAutoArchiveDue (T3O-77)", () => {
  const NOW_MS = Date.parse("2026-01-10T00:00:00.000Z");
  const lifecycle = { autoArchiveDone: true, autoArchiveAfterDays: 7 };
  const doneCard = (overrides: Partial<BoardCard> = {}): BoardCard => ({
    ...typicalCard(1),
    stage: BOARD_SEED_STAGE_IDS.done,
    updatedAt: "2026-01-03T00:00:00.000Z",
    ...overrides,
  });
  const due = (
    card: BoardCard,
    options: {
      readonly cards?: ReadonlyArray<BoardCard>;
      readonly lifecycle?: typeof lifecycle;
    } = {},
  ) =>
    boardCardAutoArchiveDue({
      board: { ...EMPTY_BOARD_STATE, cards: options.cards ?? [card] },
      card,
      lifecycle: options.lifecycle ?? lifecycle,
      nowMs: NOW_MS,
    });
  const worktree = (reclaimBlockedReason: string | null): BoardCardWorktree => ({
    branch: "board/t3o-1",
    baseRefName: "t3o",
    path: "/tmp/wt",
    status: "ready",
    attempts: 1,
    lastError: null,
    reclaimBlockedReason,
  });

  it("is due exactly at the window and not a moment before", () => {
    expect(due(doneCard())).toBe(true);
    expect(due(doneCard({ updatedAt: "2026-01-03T00:00:00.001Z" }))).toBe(false);
  });

  it("is never due with the setting off", () => {
    expect(due(doneCard(), { lifecycle: { ...lifecycle, autoArchiveDone: false } })).toBe(false);
  });

  it("only applies to unarchived cards in the done-role stage", () => {
    expect(due(doneCard({ stage: BOARD_SEED_STAGE_IDS.review }))).toBe(false);
    expect(due(doneCard({ archivedAt: "2026-01-04T00:00:00.000Z" }))).toBe(false);
  });

  it("keeps a card whose reclaim was refused, but not one merely holding a worktree", () => {
    expect(due(doneCard({ worktree: worktree("1 uncommitted change (a)") }))).toBe(false);
    expect(due(doneCard({ worktree: worktree(null) }))).toBe(true);
  });

  it("skips a parent with unfinished plan children", () => {
    const parent = doneCard();
    const child = {
      ...typicalCard(2),
      stage: BOARD_SEED_STAGE_IDS.building,
      parentCardId: parent.id,
    };
    expect(due(parent, { cards: [parent, child] })).toBe(false);
    expect(due(parent, { cards: [parent, { ...child, stage: BOARD_SEED_STAGE_IDS.done }] })).toBe(
      true,
    );
  });
});

describe("default prompt saved as an old default", () => {
  const decodeReview = Schema.decodeUnknownSync(BoardStageExecutionReview);
  const decodeBuild = Schema.decodeUnknownSync(BoardStageExecutionBuild);
  const cases = [
    {
      name: "review phase",
      retired: RETIRED_BOARD_REVIEW_PHASE_PROMPTS,
      current: DEFAULT_BOARD_REVIEW_PHASE_PROMPT,
      decoded: (prompt: string) =>
        decodeReview({ kind: "review", phases: { review: { prompt } } }).phases.review.prompt,
    },
    {
      name: "triage phase",
      retired: RETIRED_BOARD_TRIAGE_PHASE_PROMPTS,
      current: DEFAULT_BOARD_TRIAGE_PHASE_PROMPT,
      decoded: (prompt: string) =>
        decodeReview({ kind: "review", phases: { triage: { prompt } } }).phases.triage.prompt,
    },
    {
      name: "submit",
      retired: RETIRED_BOARD_SUBMIT_PROMPTS,
      current: DEFAULT_BOARD_SUBMIT_PROMPT,
      decoded: (prompt: string) => decodeBuild({ kind: "build", submit: { prompt } }).submit.prompt,
    },
  ];

  it.each(cases)(
    "$name: upgrades every retired default verbatim and keeps an edited prompt",
    ({ retired, current, decoded }) => {
      expect(retired.length).toBeGreaterThan(0);
      for (const prompt of retired) {
        expect(decoded(prompt)).toBe(current);
      }
      expect(retired).not.toContain(current);
      const edited = `${retired[0]} Also check the docs.`;
      expect(decoded(edited)).toBe(edited);
    },
  );
});

describe("group settings changes (T3O-114)", () => {
  const group = (overrides: Partial<BoardCardGroup> = {}): BoardCardGroup =>
    defaultBoardCardGroup(
      { stages: [...BOARD_SEED_STAGES], cards: [] } as unknown as BoardState,
      { stage: BOARD_SEED_STAGE_IDS.backlog },
      overrides,
    );

  it.each([
    { name: "to own turns Auto-merge on", from: {}, change: { target: "own" }, autoMerge: true },
    {
      name: "to inherit turns Auto-merge off",
      from: { target: "own" },
      change: { target: "inherit" },
      autoMerge: false,
    },
    {
      name: "an explicit Auto-merge wins over the target rule",
      from: {},
      change: { target: "own", autoMerge: false },
      autoMerge: false,
    },
    {
      name: "the same target is no transition",
      from: { target: "own", autoMerge: false },
      change: { target: "own" },
      autoMerge: false,
    },
  ] as const)("next settings: $name", ({ from, change, autoMerge }) => {
    const next = boardNextGroupSettings(group(from), change);
    expect(next.autoMerge).toBe(autoMerge);
    expect(next.target).toBe(change.target);
  });

  it.each([
    {
      name: "a flag going on",
      from: {},
      change: { autoBuild: true },
      wide: false,
      on: ["autoBuild"],
    },
    {
      name: "a flag going off",
      from: { autoBuild: true },
      change: { autoBuild: false },
      wide: false,
      on: [],
    },
    {
      name: "a flag already on",
      from: { autoPlan: true },
      change: { autoPlan: true },
      wide: false,
      on: [],
    },
    { name: "to own", from: {}, change: { target: "own" }, wide: false, on: ["autoMerge"] },
    {
      name: "to own, board-wide Auto-merge on",
      from: {},
      change: { target: "own" },
      wide: true,
      on: [],
    },
    {
      name: "to own, Auto-merge kept off",
      from: {},
      change: { target: "own", autoMerge: false },
      wide: false,
      on: [],
    },
    {
      name: "to inherit",
      from: { target: "own", autoMerge: true },
      change: { target: "inherit" },
      wide: false,
      on: [],
    },
  ] as const)("flags turned on: $name", ({ from, change, wide, on }) => {
    expect(
      boardGroupFlagsTurnedOn({ group: group(from), change, boardWideAutoMerge: wide }),
    ).toEqual(on);
  });
});
