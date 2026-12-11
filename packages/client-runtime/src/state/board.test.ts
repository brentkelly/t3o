/**
 * T3o board client state: shell-delta reduction over the bounded
 * `BoardCardShell`, client-side re-derivation of the thread-derived fields,
 * and the fractional-order planning veneer.
 */
import {
  BoardCardId,
  boardCardShellFromCard,
  BOARD_SEED_STAGE_IDS,
  BOARD_SEED_STAGES,
  BoardLabelId,
  EMPTY_BOARD_PROJECT_STAGE_CONFIG,
  boardProjectStageConfigShell,
  BoardStageId,
  ProjectId,
  ThreadId,
  type BoardCard,
  type BoardCardShell,
  type BoardLabel,
  type BoardShellSnapshot,
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  RuntimeRequestId,
} from "@t3tools/contracts";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  applyBoardCardPlacements,
  applyBoardShellStreamEvent,
  boardBuildQueue,
  boardCardBlockedPriority,
  snapBoardCardDropOrder,
  boardRunningStepCount,
  planBoardQueueMoveToFront,
  boardColumnAppendOrderKey,
  compareBoardCardShells,
  isBoardCardPlacementSettled,
  mergeBoardStageColumns,
  planBoardCardReorder,
  type BoardStageColumns,
  createBoardEnvironmentAtoms,
  EMPTY_BOARD_CARD_THREAD_SHELLS,
  projectBoardCardThreadShells,
  reuseBoardColumns,
  withBoardThreadFields,
} from "./board.ts";
import { v2Now, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./shell.ts";

const NOW = "2026-01-01T00:00:00.000Z";
/** A fixed clock for the queue derivation: the schedule filter needs
    a "now", and a test that read the wall clock would be a test that drifts. */
const NOW_MS = Date.parse(NOW);
const projectId = ProjectId.make("project-1");
const threadId = ThreadId.make("thread-1");

const fullCard = (id: string, overrides?: Partial<BoardCard>): BoardCard => ({
  id: BoardCardId.make(id),
  key: "CARD-1",
  cardNumber: 1,
  projectId,
  labels: [],
  pullRequest: null,
  pullRequestHistory: [],
  pullRequestFloor: null,
  stage: BOARD_SEED_STAGE_IDS.backlog,
  orderKey: "m",
  title: `Card ${id}`,
  briefRef: null,
  dependsOn: [],
  parentCardId: null,
  sourcePlanId: null,
  group: null,
  threadLinks: [],
  attachments: [],
  externalRef: null,
  humanInLoop: null,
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
  worktree: null,
  blocked: false,
  archivedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const cardShell = (id: string, overrides?: Partial<BoardCard>): BoardCardShell =>
  boardCardShellFromCard(fullCard(id, overrides));

const threadShell = (
  overrides?: Partial<OrchestrationV2ThreadShell>,
): OrchestrationV2ThreadShell => ({
  ...v2ThreadShell,
  id: threadId,
  projectId,
  ...overrides,
});

const snapshot = (input?: Partial<BoardShellSnapshot>): BoardShellSnapshot => ({
  snapshotSequence: 1,
  cards: [],
  labels: [],
  stages: [],
  cardThreads: [],
  ...input,
});

const EMPTY_SHELL = boardProjectStageConfigShell(EMPTY_BOARD_PROJECT_STAGE_CONFIG);

describe("board shell reducer", () => {
  it("project-stage-config replaces the project's delta and any stage rows it carries", () => {
    const own = (id: string, label: string, orderKey: string) => ({
      stageId: BoardStageId.make(`${projectId}:${id}`),
      label,
      role: null,
      orderKey,
      createdAt: NOW,
      updatedAt: NOW,
      projectId,
    });
    const backlog = BOARD_SEED_STAGES[0]!;
    const before = snapshot({
      stages: [own("old", "Old", "c"), own("kept", "Kept", "z"), backlog],
      projectStageConfigs: {
        [projectId]: EMPTY_SHELL,
        [ProjectId.make("other")]: EMPTY_SHELL,
      },
    });
    const config = {
      ...EMPTY_SHELL,
      stageSwitches: { [BOARD_SEED_STAGE_IDS.sprint]: false },
    };
    const next = applyBoardShellStreamEvent(before, {
      kind: "project-stage-config",
      sequence: 2,
      projectId,
      config,
      // "kept" is re-ordered ahead of backlog, "new" is added, "old" is dropped.
      upserts: [own("kept", "Kept again", "a"), own("new", "New", "m")],
      deletedStageIds: [BoardStageId.make(`${projectId}:old`)],
    });
    expect(next.stages.map((stage) => [stage.stageId, stage.label])).toEqual([
      [`${projectId}:kept`, "Kept again"],
      [backlog.stageId, backlog.label],
      [`${projectId}:new`, "New"],
    ]);
    expect(next.projectStageConfigs?.[projectId]).toEqual(config);
    expect(next.projectStageConfigs?.[ProjectId.make("other")]).toEqual(EMPTY_SHELL);
  });

  it("appends a card to an empty board", () => {
    const next = applyBoardShellStreamEvent(snapshot(), {
      kind: "card-upserted",
      sequence: 2,
      card: cardShell("card-1"),
    });
    expect(next.cards).toEqual([cardShell("card-1")]);
    expect(next.snapshotSequence).toBe(1);
  });

  it("replaces an existing card on upsert", () => {
    const next = applyBoardShellStreamEvent(snapshot({ cards: [cardShell("card-1")] }), {
      kind: "card-upserted",
      sequence: 2,
      card: cardShell("card-1", { title: "Renamed" }),
    });
    expect(next.cards).toEqual([cardShell("card-1", { title: "Renamed" })]);
  });

  it("clears a card's CI entry and last CI outcome when an upsert omits them (T3O-44)", () => {
    const inCi = cardShell("card-1", {
      stage: BOARD_SEED_STAGE_IDS.ci,
      ci: {
        runId: "run-1",
        entry: 1,
        fixAttempts: 0,
        maxFixAttempts: 2,
        phase: "running",
        steps: [{ name: "Check", status: "running", startedAt: NOW, finishedAt: null }],
      },
      ciLastOutcome: { kind: "skipped", actor: "Brent" },
    });
    expect(inCi.ci?.phase).toBe("running");
    const next = applyBoardShellStreamEvent(snapshot({ cards: [inCi] }), {
      kind: "card-upserted",
      sequence: 2,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.merge }),
    });
    expect(next.cards[0]?.ci).toBeUndefined();
    expect(next.cards[0]?.ciLastOutcome).toBeUndefined();
  });

  it("removes a card", () => {
    const next = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1"), cardShell("card-2")] }),
      {
        kind: "card-removed",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
      },
    );
    expect(next.cards).toEqual([cardShell("card-2")]);
  });

  it("card-queued raises then clears the queued badge on a held card (t3o-11)", () => {
    const held = snapshot({
      cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })],
    });
    const queued = applyBoardShellStreamEvent(held, {
      kind: "card-queued",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      queued: true,
      stepRunning: false,
    });
    expect(queued.cards?.[0]?.queued).toBe(true);
    expect(queued.snapshotSequence).toBe(1);
    const cleared = applyBoardShellStreamEvent(queued, {
      kind: "card-queued",
      sequence: 3,
      cardId: BoardCardId.make("card-1"),
      queued: false,
      stepRunning: true,
    });
    expect(cleared.cards?.[0]?.queued).toBe(false);
  });

  it("card-queued carries which limit holds the card, card deltas keep it, and leaving the queue clears it (T3O-65)", () => {
    const held = snapshot({
      cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })],
    });
    const queued = applyBoardShellStreamEvent(held, {
      kind: "card-queued",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      queued: true,
      stepRunning: false,
      queuedBy: "worker",
      forceStart: true,
    });
    expect(queued.cards?.[0]?.queuedBy).toBe("worker");
    expect(queued.cards?.[0]?.forceStart).toBe(true);
    // A drag re-upserts the card without step state: the reason stays.
    const dragged = applyBoardShellStreamEvent(queued, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building, orderKey: "zz" }),
    });
    expect(dragged.cards?.[0]?.queued).toBe(true);
    expect(dragged.cards?.[0]?.queuedBy).toBe("worker");
    expect(dragged.cards?.[0]?.forceStart).toBe(true);
    // A different limit takes over.
    const board = applyBoardShellStreamEvent(dragged, {
      kind: "card-queued",
      sequence: 4,
      cardId: BoardCardId.make("card-1"),
      queued: true,
      stepRunning: false,
      queuedBy: "board",
    });
    expect(board.cards?.[0]?.queuedBy).toBe("board");
    // Admitted: no longer queued, no reason left behind.
    const admitted = applyBoardShellStreamEvent(board, {
      kind: "card-queued",
      sequence: 5,
      cardId: BoardCardId.make("card-1"),
      queued: false,
      stepRunning: true,
    });
    expect(admitted.cards?.[0]?.queuedBy).toBeUndefined();
    expect(admitted.cards?.[0]?.forceStart).toBeUndefined();
  });

  it("card-queued admitted-to-running lights stepRunning; holding for a slot clears it", () => {
    // The durable "being worked" dot: an admitted-and-running step keeps a card
    // lit across a loop stage's per-phase thread gaps, while a step held for a
    // slot (queued) is not running.
    const held = snapshot({
      cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })],
    });
    const running = applyBoardShellStreamEvent(held, {
      kind: "card-queued",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      queued: false,
      stepRunning: true,
    });
    expect(running.cards?.[0]?.stepRunning).toBe(true);
    const heldAgain = applyBoardShellStreamEvent(running, {
      kind: "card-queued",
      sequence: 3,
      cardId: BoardCardId.make("card-1"),
      queued: true,
      stepRunning: false,
    });
    expect(heldAgain.cards?.[0]?.stepRunning).toBe(false);
  });

  it("a card-carrying upsert preserves stepRunning — a drag never blanks a working card's dot", () => {
    const running = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      {
        kind: "card-queued",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        queued: false,
        stepRunning: true,
      },
    );
    expect(running.cards?.[0]?.stepRunning).toBe(true);
    const reordered = applyBoardShellStreamEvent(running, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building, orderKey: "z" }),
    });
    expect(reordered.cards?.[0]?.stepRunning).toBe(true); // preserved across the drag
  });

  it("card-stalled raises then clears the stalled badge on a card (t3o-17, D3)", () => {
    const held = snapshot({
      cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })],
    });
    const stalled = applyBoardShellStreamEvent(held, {
      kind: "card-stalled",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      stalled: true,
      stepRunning: false,
      held: false,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    });
    expect(stalled.cards?.[0]?.stalled).toBe(true);
    expect(stalled.snapshotSequence).toBe(1);
    const cleared = applyBoardShellStreamEvent(stalled, {
      kind: "card-stalled",
      sequence: 3,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: false,
      held: false,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    });
    expect(cleared.cards?.[0]?.stalled).toBe(false);
  });

  it("parkedAt rides card-stalled and survives card upserts that cannot see it (T3O-158)", () => {
    const parked = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      {
        kind: "card-stalled",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        stalled: false,
        stepRunning: false,
        held: false,
        stepAwaiting: "question",
        stepConflictFix: false,
        queued: false,
        parkedAt: NOW,
      },
    );
    expect(parked.cards?.[0]?.parkedAt).toBe(NOW);
    const upserted = applyBoardShellStreamEvent(parked, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building, title: "Renamed" }),
    });
    expect(upserted.cards?.[0]?.title).toBe("Renamed");
    expect(upserted.cards?.[0]?.parkedAt).toBe(NOW);
    const resumed = applyBoardShellStreamEvent(upserted, {
      kind: "card-stalled",
      sequence: 4,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: true,
      held: false,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    });
    expect(resumed.cards?.[0]?.parkedAt).toBeUndefined();
  });

  it("stallSince rides card-stalled on a running step and survives card upserts (T3O-161)", () => {
    const running = {
      kind: "card-stalled" as const,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: true,
      held: false,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    };
    const nudged = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      { ...running, sequence: 2, stallSince: NOW },
    );
    expect(nudged.cards?.[0]?.stallSince).toBe(NOW);
    // The same delta again changes nothing.
    const again = applyBoardShellStreamEvent(nudged, { ...running, sequence: 3, stallSince: NOW });
    expect(again.cards?.[0]).toBe(nudged.cards?.[0]);
    const upserted = applyBoardShellStreamEvent(nudged, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building, title: "Renamed" }),
    });
    expect(upserted.cards?.[0]?.title).toBe("Renamed");
    expect(upserted.cards?.[0]?.stallSince).toBe(NOW);
    const cleared = applyBoardShellStreamEvent(upserted, { ...running, sequence: 4 });
    expect(cleared.cards?.[0]?.stallSince).toBeUndefined();
  });

  it("inbox-changed replaces the state and keeps the epoch; a stage change prunes it (T3O-158)", () => {
    const itemKey = `card:card-1:question:${BOARD_SEED_STAGE_IDS.building}`;
    const start = snapshot({
      cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })],
      inbox: { snoozes: [], acknowledged: [], epoch: NOW },
    });
    const snoozed = applyBoardShellStreamEvent(start, {
      kind: "inbox-changed",
      sequence: 2,
      state: {
        snoozes: [
          {
            itemKey,
            cardId: BoardCardId.make("card-1"),
            stageId: BOARD_SEED_STAGE_IDS.building,
            until: "2026-01-02T00:00:00.000Z",
            count: 1,
          },
        ],
        acknowledged: [],
      },
    });
    expect(snoozed.inbox?.epoch).toBe(NOW);
    expect(snoozed.inbox?.snoozes.map((entry) => entry.itemKey)).toEqual([itemKey]);
    const moved = applyBoardShellStreamEvent(snoozed, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.review }),
    });
    expect(moved.inbox?.snoozes).toEqual([]);
    expect(moved.inbox?.epoch).toBe(NOW);
    const archived = applyBoardShellStreamEvent(snoozed, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", {
        stage: BOARD_SEED_STAGE_IDS.building,
        archivedAt: "2026-01-01T12:00:00.000Z",
      }),
    });
    expect(archived.inbox?.snoozes).toEqual([]);
  });

  it("a card that stalls out of the queue drops its queue badge with it", () => {
    // Both badges are views of one step status, so they cannot both be true.
    // A step whose slot was granted but whose spawn was refused escalates
    // straight from `queued` to `stalled`, and no later delta clears the queue
    // badge — it would otherwise hold a displayed queue position until reconnect.
    const queued = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      {
        kind: "card-queued",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        queued: true,
        stepRunning: false,
      },
    );
    expect(queued.cards?.[0]?.queued).toBe(true);
    const stalled = applyBoardShellStreamEvent(queued, {
      kind: "card-stalled",
      sequence: 3,
      cardId: BoardCardId.make("card-1"),
      stalled: true,
      stepRunning: false,
      held: false,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    });
    expect(stalled.cards?.[0]?.stalled).toBe(true);
    expect(stalled.cards?.[0]?.queued).toBe(false);
  });

  it("a card that settles out of the queue drops its queue badge with it", () => {
    // A step held for a slot can be settled straight out of the queue —
    // abandoned when its card leaves the pipeline, failed before it ever ran —
    // without passing through the admission the badge used to wait on. Left
    // standing, a card sitting in Done reads `Queued: starts next`.
    const queued = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      {
        kind: "card-queued",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        queued: true,
        stepRunning: false,
      },
    );
    expect(queued.cards?.[0]?.queued).toBe(true);
    const settled = applyBoardShellStreamEvent(queued, {
      kind: "card-stalled",
      sequence: 3,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: false,
      held: true,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    });
    expect(settled.cards?.[0]?.queued).toBe(false);
    expect(settled.cards?.[0]?.held).toBe(true);
  });

  it("a card-carrying upsert preserves the stalled badge — a drag never blanks it (t3o-17)", () => {
    const stalled = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      {
        kind: "card-stalled",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        stalled: true,
        stepRunning: false,
        held: false,
        stepAwaiting: null,
        stepConflictFix: false,
        queued: false,
      },
    );
    expect(stalled.cards?.[0]?.stalled).toBe(true);
    const reordered = applyBoardShellStreamEvent(stalled, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building, orderKey: "z" }),
    });
    expect(reordered.cards?.[0]?.stalled).toBe(true); // preserved
  });

  it("carries the parked-on-a-human reason, and a drag never blanks it (t3o-34)", () => {
    const parked = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.planning })] }),
      {
        kind: "card-stalled",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        stalled: false,
        stepRunning: false,
        held: false,
        stepAwaiting: "stopped",
        stepConflictFix: false,
        queued: false,
      },
    );
    expect(parked.cards?.[0]?.stepAwaiting).toBe("stopped");
    const reordered = applyBoardShellStreamEvent(parked, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.planning, orderKey: "z" }),
    });
    expect(reordered.cards?.[0]?.stepAwaiting).toBe("stopped"); // preserved
    // …and the resume clears it on the same delta that re-lights the dot.
    const resumed = applyBoardShellStreamEvent(reordered, {
      kind: "card-stalled",
      sequence: 4,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: true,
      held: false,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    });
    expect(resumed.cards?.[0]?.stepAwaiting).toBeNull();
    expect(resumed.cards?.[0]?.stepRunning).toBe(true);
  });

  it("carries a human pause through a drag, and Resume raises the queue pill (T3O-23)", () => {
    const paused = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      {
        kind: "card-stalled",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        stalled: false,
        stepRunning: false,
        held: false,
        stepAwaiting: "paused",
        stepConflictFix: false,
        queued: false,
      },
    );
    expect(paused.cards?.[0]?.stepAwaiting).toBe("paused");
    const reordered = applyBoardShellStreamEvent(paused, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building, orderKey: "z" }),
    });
    expect(reordered.cards?.[0]?.stepAwaiting).toBe("paused"); // preserved
    // Resume sends the step back through the governor, so the ONE delta that
    // carries both clears the Paused chip and raises the queue pill together —
    // the card never shows both, and never neither.
    const requeued = applyBoardShellStreamEvent(reordered, {
      kind: "card-stalled",
      sequence: 4,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: false,
      held: false,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: true,
    });
    expect(requeued.cards?.[0]?.stepAwaiting).toBeNull();
    expect(requeued.cards?.[0]?.queued).toBe(true);
    expect(requeued.cards?.[0]?.stepRunning).toBe(false);
  });

  it("carries the conflict-fix flag, and a drag never blanks it (T3O-9)", () => {
    const fixing = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.merge })] }),
      {
        kind: "card-stalled",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        stalled: false,
        // Selected but not yet admitted: the merge is already held, which is
        // exactly the window the build-queue pill cannot cover.
        stepRunning: false,
        held: false,
        stepAwaiting: null,
        stepConflictFix: true,
        queued: true,
      },
    );
    expect(fixing.cards?.[0]?.stepConflictFix).toBe(true);
    // A card-carrying delta rests the flag at false, so the reducer has to
    // preserve it — otherwise renaming a card mid-fix clears the pill.
    const renamed = applyBoardShellStreamEvent(fixing, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.merge, title: "Renamed" }),
    });
    expect(renamed.cards?.[0]?.stepConflictFix).toBe(true);
    expect(renamed.cards?.[0]?.title).toBe("Renamed");
    // …and the settle clears it on the same delta that raises `held`.
    const settled = applyBoardShellStreamEvent(renamed, {
      kind: "card-stalled",
      sequence: 4,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: false,
      held: true,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    });
    expect(settled.cards?.[0]?.stepConflictFix).toBe(false);
  });

  it("carries the CI-fix flag through a rename, and the settle drops the key (T3O-12)", () => {
    const fixing = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.merge })] }),
      {
        kind: "card-stalled",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        stalled: false,
        stepRunning: true,
        held: false,
        stepAwaiting: null,
        stepConflictFix: false,
        stepChecksFix: true,
        queued: false,
      },
    );
    expect(fixing.cards?.[0]?.stepChecksFix).toBe(true);
    const renamed = applyBoardShellStreamEvent(fixing, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.merge, title: "Renamed" }),
    });
    expect(renamed.cards?.[0]?.stepChecksFix).toBe(true);
    const settled = applyBoardShellStreamEvent(renamed, {
      kind: "card-stalled",
      sequence: 4,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: false,
      held: true,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: false,
    });
    expect(settled.cards?.[0]?.stepChecksFix).toBeUndefined();
  });

  it("carries the usage-limit stall slice through a drag, and the resume clears it (T3O-22)", () => {
    const parked = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      {
        kind: "card-stalled",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        stalled: true,
        stepRunning: false,
        held: false,
        stepAwaiting: null,
        stepConflictFix: false,
        queued: false,
        stalledReason: "usage-limit",
        retryAt: "2026-01-01T02:50:00.000Z",
      },
    );
    expect(parked.cards?.[0]?.stalledReason).toBe("usage-limit");
    // A parked card sits for hours, so a drag or rename in that window is likely; without the
    // stall keys the face falls back to gave-up wording and the modal shows "stopped".
    const reordered = applyBoardShellStreamEvent(parked, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building, orderKey: "z" }),
    });
    expect(reordered.cards?.[0]?.stalled).toBe(true);
    expect(reordered.cards?.[0]?.stalledReason).toBe("usage-limit");
    expect(reordered.cards?.[0]?.retryAt).toBe("2026-01-01T02:50:00.000Z");
    // …and the window reopening still clears the whole slice, because
    // `card-stalled` deletes the keys rather than spreading over what is held.
    const resumed = applyBoardShellStreamEvent(reordered, {
      kind: "card-stalled",
      sequence: 4,
      cardId: BoardCardId.make("card-1"),
      stalled: false,
      stepRunning: false,
      held: false,
      stepAwaiting: null,
      stepConflictFix: false,
      queued: true,
    });
    expect(resumed.cards?.[0]?.stalledReason).toBeUndefined();
    expect(resumed.cards?.[0]?.retryAt).toBeUndefined();
    expect(resumed.cards?.[0]?.queued).toBe(true);
  });

  it("card-plans updates the footer's plan count and no-ops on an unheld card", () => {
    const held = snapshot({ cards: [cardShell("card-1")] });
    const proposed = applyBoardShellStreamEvent(held, {
      kind: "card-plans",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      planCount: 3,
    });
    expect(proposed.cards?.[0]?.planCount).toBe(3);

    // A re-proposal that shrinks the set has to bring the count down.
    const shrunk = applyBoardShellStreamEvent(proposed, {
      kind: "card-plans",
      sequence: 3,
      cardId: BoardCardId.make("card-1"),
      planCount: 1,
    });
    expect(shrunk.cards?.[0]?.planCount).toBe(1);

    const stranger = applyBoardShellStreamEvent(held, {
      kind: "card-plans",
      sequence: 4,
      cardId: BoardCardId.make("card-elsewhere"),
      planCount: 9,
    });
    expect(stranger.cards).toEqual(held.cards);
  });

  it("card-usage replaces the card's figure, and a card upsert keeps the one it could not see", () => {
    const usage = { tokens: 1200, costUsd: 1.84, costKnown: true, providers: [] };
    const held = snapshot({ cards: [cardShell("card-1")] });
    const recorded = applyBoardShellStreamEvent(held, {
      kind: "card-usage",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      usage,
    });
    expect(recorded.cards?.[0]?.usage).toEqual(usage);

    const dragged = applyBoardShellStreamEvent(recorded, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { orderKey: "z" }),
    });
    expect(dragged.cards?.[0]?.usage).toEqual(usage);

    const cleared = applyBoardShellStreamEvent(dragged, {
      kind: "card-usage",
      sequence: 4,
      cardId: BoardCardId.make("card-1"),
      usage: null,
    });
    expect(cleared.cards?.[0]).not.toHaveProperty("usage");
  });

  it("card-review applies the whole review slice, and clears it as a whole", () => {
    const held = snapshot({ cards: [cardShell("card-1")] });
    const summary = {
      roundCurrent: 3,
      roundMax: 5,
      outcome: "running" as const,
      heldOutcome: "round-cap" as const,
      roundComplete: true,
      severityCritical: 2,
      severityImprovement: 1,
      severityNitpick: 4,
      issuesFixed: 3,
      issuesRejected: 1,
      issuesOpen: 2,
      issuesDisputed: 1,
      issuesEscalated: 0,
      advancedRound: null,
      unreviewedFixes: 0,
    };
    const reviewed = applyBoardShellStreamEvent(held, {
      kind: "card-review",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      summary,
    });
    expect(reviewed.cards?.[0]?.roundCurrent).toBe(3);
    expect(reviewed.cards?.[0]?.roundMax).toBe(5);
    // The one field that is not a count: without it the card face renders a
    // loop that ran out of road exactly like one that passed.
    // Carried UNRESOLVED: the renderer settles it against `stepRunning`.
    expect(reviewed.cards?.[0]?.reviewOutcome).toBe("running");
    expect(reviewed.cards?.[0]?.reviewHeldOutcome).toBe("round-cap");
    expect(reviewed.cards?.[0]?.reviewRoundComplete).toBe(true);
    expect(reviewed.cards?.[0]?.severityCritical).toBe(2);
    expect(reviewed.cards?.[0]?.issuesDisputed).toBe(1);

    const cleared = applyBoardShellStreamEvent(reviewed, {
      kind: "card-review",
      sequence: 3,
      cardId: BoardCardId.make("card-1"),
      summary: null,
    });
    expect(cleared.cards?.[0]?.reviewOutcome).toBeUndefined();
    expect(cleared.cards?.[0]?.roundCurrent).toBeUndefined();
    expect(cleared.cards?.[0]?.severityCritical).toBeUndefined();

    const stranger = applyBoardShellStreamEvent(held, {
      kind: "card-review",
      sequence: 4,
      cardId: BoardCardId.make("card-elsewhere"),
      summary,
    });
    expect(stranger.cards).toEqual(held.cards);
  });

  it("a card upsert APPLIES a review slice the delta carries (t3o-22 D7 live edit)", () => {
    // A pure override edit folds the summary onto `board.card-updated`, which
    // rides the `card-upserted` delta — so the card face moves live rather
    // than waiting for the next step completion. When the slice is present it
    // must win over any previously-held one, not be preserved.
    const first = applyBoardShellStreamEvent(snapshot({ cards: [cardShell("card-1")] }), {
      kind: "card-review",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      summary: {
        roundCurrent: 2,
        roundMax: 5,
        outcome: "running" as const,
        heldOutcome: "round-cap" as const,
        roundComplete: true,
        severityCritical: 1,
        severityImprovement: 0,
        severityNitpick: 0,
        issuesFixed: 0,
        issuesRejected: 0,
        issuesOpen: 1,
        issuesDisputed: 0,
        issuesEscalated: 0,
        advancedRound: null,
        unreviewedFixes: 0,
      },
    });
    // The upsert carries a NEW budget (the `+` edit raised it to 6).
    const edited = applyBoardShellStreamEvent(first, {
      kind: "card-upserted",
      sequence: 3,
      card: boardCardShellFromCard(fullCard("card-1"), undefined, {
        reviewSummary: {
          roundCurrent: 2,
          roundMax: 6,
          outcome: "running",
          heldOutcome: "round-cap",
          roundComplete: true,
          severityCritical: 1,
          severityImprovement: 0,
          severityNitpick: 0,
          issuesFixed: 0,
          issuesRejected: 0,
          issuesOpen: 1,
          issuesDisputed: 0,
          issuesEscalated: 0,
          advancedRound: null,
          unreviewedFixes: 0,
        },
      }),
    });
    expect(edited.cards?.[0]?.roundMax).toBe(6);
  });

  it("a card upsert preserves the review slice it could not know", () => {
    // `boardCardShellFromCard` cannot see the step-completion ledger, so it omits the review
    // keys and the reducer must carry them; otherwise "Run round N+1" blanks the pips.
    const reviewed = applyBoardShellStreamEvent(snapshot({ cards: [cardShell("card-1")] }), {
      kind: "card-review",
      sequence: 2,
      cardId: BoardCardId.make("card-1"),
      summary: {
        roundCurrent: 3,
        roundMax: 5,
        outcome: "running" as const,
        heldOutcome: "round-cap" as const,
        roundComplete: true,
        severityCritical: 2,
        severityImprovement: 1,
        severityNitpick: 4,
        issuesFixed: 3,
        issuesRejected: 1,
        issuesOpen: 2,
        issuesDisputed: 1,
        issuesEscalated: 0,
        advancedRound: null,
        unreviewedFixes: 0,
      },
    });

    const dragged = applyBoardShellStreamEvent(reviewed, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { orderKey: "z" }),
    });
    expect(dragged.cards?.[0]?.reviewOutcome).toBe("running");
    expect(dragged.cards?.[0]?.reviewHeldOutcome).toBe("round-cap");
    expect(dragged.cards?.[0]?.reviewRoundComplete).toBe(true);
    expect(dragged.cards?.[0]?.roundCurrent).toBe(3);
    expect(dragged.cards?.[0]?.roundMax).toBe(5);
    expect(dragged.cards?.[0]?.severityCritical).toBe(2);
    expect(dragged.cards?.[0]?.issuesDisputed).toBe(1);
  });

  it("a card upsert preserves body-derived fields it could not know, and applies the ones it could", () => {
    // These two fields come from slices the card aggregate does not carry, so
    // an absent key means "unchanged" — otherwise a drag (`card-reordered` →
    // `card-upserted`) would blank a card's image icon and plan count.
    const known = snapshot({
      cards: [{ ...cardShell("card-1"), briefHasImage: true, planCount: 2 }],
    });
    const dragged = applyBoardShellStreamEvent(known, {
      kind: "card-upserted",
      sequence: 2,
      card: cardShell("card-1", { orderKey: "z" }),
    });
    expect(dragged.cards?.[0]?.briefHasImage).toBe(true);
    expect(dragged.cards?.[0]?.planCount).toBe(2);

    // But a delta that DID see the brief is authoritative, `false` included.
    const edited = applyBoardShellStreamEvent(known, {
      kind: "card-upserted",
      sequence: 3,
      card: { ...cardShell("card-1"), briefHasImage: false },
    });
    expect(edited.cards?.[0]?.briefHasImage).toBe(false);
    expect(edited.cards?.[0]?.planCount).toBe(2);
  });

  it("card-queued is a no-op for a card the client does not hold (t3o-11)", () => {
    const held = snapshot({ cards: [cardShell("card-1")] });
    const next = applyBoardShellStreamEvent(held, {
      kind: "card-queued",
      sequence: 2,
      cardId: BoardCardId.make("card-missing"),
      queued: true,
      stepRunning: false,
    });
    expect(next.cards).toEqual(held.cards);
  });

  it("a card-carrying upsert preserves the queued badge — a drag never blanks it (t3o-11)", () => {
    // `queued` is derived from step state the card aggregate does not carry, so
    // a card-carrying delta (here a reorder = drag) rests it at false. The
    // client must keep the last known queued value, like it re-derives
    // threadState, or reprioritising the queue would flicker the badge off.
    const queued = applyBoardShellStreamEvent(
      snapshot({ cards: [cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building })] }),
      {
        kind: "card-queued",
        sequence: 2,
        cardId: BoardCardId.make("card-1"),
        queued: true,
        stepRunning: false,
      },
    );
    expect(queued.cards?.[0]?.queued).toBe(true);
    const reordered = applyBoardShellStreamEvent(queued, {
      kind: "card-upserted",
      sequence: 3,
      card: cardShell("card-1", { stage: BOARD_SEED_STAGE_IDS.building, orderKey: "z" }),
    });
    expect(reordered.cards?.[0]?.queued).toBe(true); // preserved
    expect(reordered.cards?.[0]?.orderKey).toBe("z"); // new position honored
  });

  it("folds a delta whatever its sequence; the guard is applyBoardShellStreamItem's", () => {
    const current = snapshot({ snapshotSequence: 5, cards: [cardShell("card-1")] });
    const next = applyBoardShellStreamEvent(current, {
      kind: "card-upserted",
      sequence: 4,
      card: cardShell("card-1", { title: "Renamed" }),
    });
    expect(next.cards?.[0]?.title).toBe("Renamed");
    expect(next.snapshotSequence).toBe(5);
  });
});

describe("withBoardThreadFields", () => {
  const byId = (...threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
    new Map(threads.map((thread) => [thread.id, thread]));
  const userInputRequest = {
    id: RuntimeRequestId.make("request-1"),
    kind: "user_input" as const,
    createdAt: v2Now,
  };
  // Upstream holds a monitor only when the agent waits on it.
  const monitorTask = { taskId: "monitor-1", kind: "monitor" as const, awaited: true as const };

  const linked = cardShell("card-1", {
    threadLinks: [{ threadId, role: "build", linkedAt: NOW, tombstonedAt: null }],
  });

  it("derives a card's thread fields from the thread shells the client holds", () => {
    // The server leaves threadState at "none": the board stream carries no
    // thread data, and a thread starting or stopping must move its card with
    // no board delta at all.
    expect(linked.activeThreadId).toBe(threadId);
    expect(linked.threadState).toBe("none");

    const next = withBoardThreadFields(
      snapshot({ cards: [linked] }),
      byId(threadShell({ pendingRuntimeRequest: userInputRequest })),
    );
    expect(next.cards[0]?.threadState).toBe("waiting");
    expect(next.cards[0]?.awaitingInput).toBe(true);
  });

  it("derives the background wait both ways (T3O-20)", () => {
    const waiting = withBoardThreadFields(
      snapshot({ cards: [linked] }),
      byId(threadShell({ pendingBackgroundTasks: [monitorTask] })),
    );
    expect(waiting.cards[0]?.waitingOnBackground).toBe(true);

    // The provider woke the agent: mid-turn is no longer a wait, and the key
    // goes away rather than resting at false, matching the server's shell.
    const woken = withBoardThreadFields(
      snapshot({ cards: [{ ...linked, waitingOnBackground: true }] }),
      byId(threadShell({ pendingBackgroundTasks: [monitorTask], activityRunStatus: "running" })),
    );
    expect(woken.cards[0]).not.toHaveProperty("waitingOnBackground");
  });

  it("turns a card violet while a subagent under its thread awaits approval", () => {
    // The parent ended its turn with the delegate running in the background.
    const parent = threadShell({
      pendingBackgroundTasks: [{ taskId: "delegate-1", kind: "subagent" as const }],
    });
    const board = snapshot({ cards: [linked] });
    const waiting = withBoardThreadFields(board, byId(parent), new Map([[threadId, "approval"]]));
    expect(waiting.cards[0]).toMatchObject({
      threadState: "waiting",
      awaitingInput: false,
      awaitingSubagent: true,
    });
    expect(waiting.cards[0]).not.toHaveProperty("waitingOnBackground");

    // The coordinator answers a child's question, so it does not wait on a human.
    const asking = withBoardThreadFields(board, byId(parent), new Map([[threadId, "user_input"]]));
    expect(asking.cards[0]?.threadState).toBe("working");
    expect(asking.cards[0]?.waitingOnBackground).toBe(true);

    // Answered: the map clears and the key goes away with it.
    const answered = withBoardThreadFields(
      { ...board, cards: waiting.cards },
      byId(parent),
      new Map(),
    );
    expect(answered.cards[0]).not.toHaveProperty("awaitingSubagent");
    expect(answered.cards[0]?.threadState).toBe("working");
  });

  it("leaves a card with no live link at rest, and the board itself untouched", () => {
    const board = snapshot({ cards: [cardShell("card-1")] });
    const next = withBoardThreadFields(
      board,
      byId(threadShell({ pendingRuntimeRequest: userInputRequest })),
    );
    expect(next).toBe(board);
    expect(next.cards[0]?.threadState).toBe("none");
  });
});

describe("projectBoardCardThreadShells", () => {
  const otherId = ThreadId.make("thread-other");
  const linkedIds = new Set([threadId]);

  it("keeps only card-linked threads, and its identity across unrelated pushes", () => {
    const first = projectBoardCardThreadShells({
      linkedThreadIds: linkedIds,
      threads: [threadShell(), threadShell({ id: otherId })],
      previous: EMPTY_BOARD_CARD_THREAD_SHELLS,
    });
    expect([...first.keys()]).toEqual([threadId]);

    // An unlinked thread streams, and the linked one changes only fields the board ignores.
    const next = projectBoardCardThreadShells({
      linkedThreadIds: linkedIds,
      threads: [
        threadShell({ itemCount: 9, updatedAt: v2Now }),
        threadShell({ id: otherId, activityRunStatus: "running", title: "Busy" }),
      ],
      previous: first,
    });
    expect(next).toBe(first);
  });

  it("re-projects a linked thread whose board fields change, reusing the rest", () => {
    const secondId = ThreadId.make("thread-2");
    const ids = new Set([threadId, secondId]);
    const first = projectBoardCardThreadShells({
      linkedThreadIds: ids,
      threads: [threadShell(), threadShell({ id: secondId })],
      previous: EMPTY_BOARD_CARD_THREAD_SHELLS,
    });
    const next = projectBoardCardThreadShells({
      linkedThreadIds: ids,
      threads: [threadShell({ activityRunStatus: "running" }), threadShell({ id: secondId })],
      previous: first,
    });
    expect(next).not.toBe(first);
    expect(next.get(threadId)?.activityRunStatus).toBe("running");
    expect(next.get(secondId)).toBe(first.get(secondId));
  });

  it("compares re-decoded nested values by value", () => {
    const request = { id: RuntimeRequestId.make("request-1"), kind: "user_input" as const };
    const first = projectBoardCardThreadShells({
      linkedThreadIds: linkedIds,
      threads: [threadShell({ pendingRuntimeRequest: { ...request, createdAt: v2Now } })],
      previous: EMPTY_BOARD_CARD_THREAD_SHELLS,
    });
    const next = projectBoardCardThreadShells({
      linkedThreadIds: linkedIds,
      threads: [threadShell({ pendingRuntimeRequest: { ...request, createdAt: v2Now } })],
      previous: first,
    });
    expect(next).toBe(first);
  });
});

describe("reuseBoardColumns", () => {
  it("keeps the array of a column whose cards did not change", () => {
    const backlog = [cardShell("card-1"), cardShell("card-2")];
    const sprint = [cardShell("card-3", { stage: BOARD_SEED_STAGE_IDS.sprint })];
    const previous = new Map([[projectId, { backlog, sprint }]]);
    const renamed = cardShell("card-3", { stage: BOARD_SEED_STAGE_IDS.sprint, title: "New" });
    const next = reuseBoardColumns(
      previous,
      new Map([[projectId, { backlog: [...backlog], sprint: [renamed] }]]),
    );
    expect(next.get(projectId)?.backlog).toBe(backlog);
    expect(next.get(projectId)?.sprint).toEqual([renamed]);
  });
});

describe("boardAtom", () => {
  const environmentId = EnvironmentId.make("environment-1");
  const setup = () => {
    const shellAtom = Atom.make<EnvironmentShellState>(EMPTY_SHELL_STATE);
    const boardSnapshotAtom = Atom.make<BoardShellSnapshot | null>(null);
    const subagentRequests = Atom.make(new Map());
    const atoms = createBoardEnvironmentAtoms(Atom.runtime(Layer.empty) as never, {
      shellStateValueAtom: () => shellAtom,
      boardSnapshotValueAtom: () => boardSnapshotAtom,
      pendingSubagentRequestsAtom: () => subagentRequests,
    });
    const registry = AtomRegistry.make();
    const pushThreads = (threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
      registry.set(shellAtom, {
        ...EMPTY_SHELL_STATE,
        status: "live",
        snapshot: Option.some({ projects: [], threads } as never),
      });
    return { atoms, registry, boardSnapshotAtom, pushThreads };
  };

  it("returns the identical board while only unrelated threads change", () => {
    const { atoms, registry, boardSnapshotAtom, pushThreads } = setup();
    const linked = cardShell("card-1", {
      threadLinks: [{ threadId, role: "build", linkedAt: NOW, tombstonedAt: null }],
    });
    registry.set(boardSnapshotAtom, snapshot({ cards: [linked] }));
    const other = ThreadId.make("thread-other");
    // Running, so the overlay rebuilds the card every time it is computed.
    const running = { activityRunStatus: "running" as const };
    pushThreads([threadShell(running), threadShell({ id: other })]);
    const seen: Array<BoardShellSnapshot | null> = [];
    const unsubscribe = registry.subscribe(
      atoms.boardAtom(environmentId),
      (board) => seen.push(board),
      { immediate: true },
    );
    const first = registry.get(atoms.boardAtom(environmentId));

    expect(first?.cards[0]?.threadState).toBe("working");

    pushThreads([
      threadShell({ ...running, itemCount: 4 }),
      threadShell({ id: other, status: "running" }),
    ]);
    pushThreads([
      threadShell({ ...running, itemCount: 5 }),
      threadShell({ id: other, title: "Renamed" }),
    ]);
    expect(registry.get(atoms.boardAtom(environmentId))).toBe(first);
    expect(seen).toHaveLength(1);

    // The linked thread finishing its turn does move its card.
    pushThreads([threadShell(), threadShell({ id: other })]);
    expect(registry.get(atoms.boardAtom(environmentId))?.cards[0]?.threadState).toBe("stopped");
    expect(seen).toHaveLength(2);
    unsubscribe();
  });

  it("keeps the card-thread index across deltas that leave the links alone", () => {
    const { atoms, registry, boardSnapshotAtom } = setup();
    const board = snapshot({
      cards: [cardShell("card-1")],
      cardThreads: [{ cardId: BoardCardId.make("card-1"), threadId }],
    });
    registry.set(boardSnapshotAtom, board);
    const unsubscribe = registry.subscribe(atoms.cardThreadsByCardAtom(environmentId), () => {});
    const first = registry.get(atoms.cardThreadsByCardAtom(environmentId));
    registry.set(boardSnapshotAtom, { ...board, cards: [cardShell("card-1", { title: "New" })] });
    expect(registry.get(atoms.cardThreadsByCardAtom(environmentId))).toBe(first);
    unsubscribe();
  });

  it("keeps a card's link list when only another card's links change", () => {
    const { atoms, registry, boardSnapshotAtom } = setup();
    const card1 = BoardCardId.make("card-1");
    const card2 = BoardCardId.make("card-2");
    const board = snapshot({
      cards: [cardShell("card-1"), cardShell("card-2")],
      cardThreads: [
        { cardId: card1, threadId },
        { cardId: card2, threadId: ThreadId.make("thread-2") },
      ],
    });
    registry.set(boardSnapshotAtom, board);
    const unsubscribe = registry.subscribe(atoms.cardThreadsByCardAtom(environmentId), () => {});
    const first = registry.get(atoms.cardThreadsByCardAtom(environmentId));
    registry.set(
      boardSnapshotAtom,
      applyBoardShellStreamEvent(board, {
        kind: "card-threads",
        sequence: 2,
        cardId: card2,
        threads: [{ cardId: card2, threadId: ThreadId.make("thread-2"), todoTotal: 3 }],
      }),
    );
    const next = registry.get(atoms.cardThreadsByCardAtom(environmentId));
    expect(next.get(card1)).toBe(first.get(card1));
    expect(next.get(card2)).not.toBe(first.get(card2));
    unsubscribe();
  });
});

const label = (id: string, overrides?: Partial<BoardLabel>): BoardLabel => ({
  labelId: BoardLabelId.make(id),
  name: id,
  colour: "#3b82f6",
  deletedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

describe("board label catalogue reducer (t3o-06a)", () => {
  it("appends a label to an empty catalogue", () => {
    const next = applyBoardShellStreamEvent(snapshot(), {
      kind: "label-upserted",
      sequence: 2,
      label: label("label-1"),
    });
    expect(next.labels).toEqual([label("label-1")]);
    expect(next.snapshotSequence).toBe(1);
  });

  it("recolours an existing label in place — repainting cards without a card delta", () => {
    const cards = [cardShell("card-1", { labels: [BoardLabelId.make("label-1")] })];
    const next = applyBoardShellStreamEvent(
      snapshot({ cards, labels: [label("label-1"), label("label-2")] }),
      { kind: "label-upserted", sequence: 3, label: label("label-1", { colour: "#ef4444" }) },
    );
    // The catalogue changed; the card list is untouched (chips read colour by
    // id from the catalogue, so no per-card write is needed).
    expect(next.labels).toEqual([label("label-1", { colour: "#ef4444" }), label("label-2")]);
    expect(next.cards).toBe(cards);
  });

  it("keeps a tombstoned label in the catalogue on delete", () => {
    const next = applyBoardShellStreamEvent(snapshot({ labels: [label("label-1")] }), {
      kind: "label-upserted",
      sequence: 4,
      label: label("label-1", { deletedAt: NOW }),
    });
    expect(next.labels).toEqual([label("label-1", { deletedAt: NOW })]);
  });
});

describe("board column ordering", () => {
  it("orders by orderKey with cardId tiebreak", () => {
    const cards = [
      cardShell("card-b", { orderKey: "m" }),
      cardShell("card-a", { orderKey: "m" }),
      cardShell("card-c", { orderKey: "c" }),
    ];
    const sorted = [...cards].sort(compareBoardCardShells);
    expect(sorted.map((card) => card.cardId)).toEqual(["card-c", "card-a", "card-b"]);
  });

  it("appends after the column tail", () => {
    const key = boardColumnAppendOrderKey([cardShell("card-1", { orderKey: "m" })]);
    expect(key > "m").toBe(true);
  });

  it("appends after the bottom key even when the column is not sorted by orderKey", () => {
    // Snapshot order is (createdAt, cardId), not orderKey — the append key
    // must clear the maximum key, not the last element's.
    const key = boardColumnAppendOrderKey([
      cardShell("card-1", { orderKey: "t" }),
      cardShell("card-2", { orderKey: "c" }),
    ]);
    expect(key > "t").toBe(true);
  });

  it("yields a key for an empty column", () => {
    expect(boardColumnAppendOrderKey([]).length).toBeGreaterThan(0);
  });

  it("plans a single write for a reorder between keyed neighbors", () => {
    const assignments = planBoardCardReorder({
      orderedCardIds: ["card-a", "card-c", "card-b"],
      keysByCardId: new Map([
        ["card-a", "c"],
        ["card-b", "m"],
        ["card-c", "t"],
      ]),
      movedCardId: "card-c",
    });
    expect(assignments).toHaveLength(1);
    expect(assignments[0]?.cardId).toBe("card-c");
    const key = assignments[0]?.orderKey ?? "";
    expect(key > "c" && key < "m").toBe(true);
  });

  it("puts higher priority first, then drag order, and treats a group as normal (T3O-95)", () => {
    const group = cardShell("card-group", { orderKey: "a" });
    const cards = [
      cardShell("card-normal", { orderKey: "b" }),
      cardShell("card-low", { orderKey: "0", priority: "low" }),
      cardShell("card-urgent-late", { orderKey: "z", priority: "urgent" }),
      cardShell("card-urgent", { orderKey: "y", priority: "urgent" }),
      {
        ...group,
        priority: "urgent" as const,
        group: {
          target: "inherit" as const,
          autoBuild: false,
          autoMerge: false,
          autoPlan: false,
          autoSignOff: false,
          started: false,
          placed: BOARD_SEED_STAGE_IDS.backlog,
          prevStage: BOARD_SEED_STAGE_IDS.backlog,
          heading: false,
          integrated: false,
        },
      },
    ];
    expect([...cards].sort((l, r) => compareBoardCardShells(l, r)).map((c) => c.cardId)).toEqual([
      "card-urgent",
      "card-urgent-late",
      "card-group",
      "card-normal",
      "card-low",
    ]);
    // Done keeps pure key order.
    expect(
      [...cards].sort((l, r) => compareBoardCardShells(l, r, false)).map((c) => c.cardId),
    ).toEqual(["card-low", "card-group", "card-normal", "card-urgent", "card-urgent-late"]);
  });

  it("sorts every column by priority except Done (T3O-95)", () => {
    const urgent = (id: string, stage: BoardStageId, orderKey: string) =>
      cardShell(id, { stage, orderKey, priority: "urgent" });
    const merged = mergeBoardStageColumns([
      columnsOf([
        cardShell("ready-a", { stage: BOARD_SEED_STAGE_IDS.ready, orderKey: "c" }),
        urgent("ready-b", BOARD_SEED_STAGE_IDS.ready, "m"),
        cardShell("done-a", { stage: BOARD_SEED_STAGE_IDS.done, orderKey: "c" }),
        urgent("done-b", BOARD_SEED_STAGE_IDS.done, "m"),
      ]),
    ]);
    expect(stageColumn(merged, BOARD_SEED_STAGE_IDS.ready).map((c) => c.cardId)).toEqual([
      "ready-b",
      "ready-a",
    ]);
    expect(stageColumn(merged, BOARD_SEED_STAGE_IDS.done).map((c) => c.cardId)).toEqual([
      "done-a",
      "done-b",
    ]);
  });

  describe("a drop snaps into the card's priority level (T3O-95)", () => {
    // Column as shown: urgent u1, u2; normal n1, n2; low l1.
    const priorities = new Map([
      ["u1", "urgent" as const],
      ["u2", "urgent" as const],
      ["n1", "normal" as const],
      ["n2", "normal" as const],
      ["l1", "low" as const],
    ]);
    const keys = new Map([
      ["u1", "w"],
      ["u2", "y"],
      ["n1", "c"],
      ["n2", "m"],
      ["l1", "a"],
    ]);

    it("leaves a drop inside the level alone", () => {
      const order = ["u1", "u2", "n2", "n1", "l1"];
      expect(
        snapBoardCardDropOrder({
          orderedCardIds: order,
          movedCardId: "n2",
          priorityByCardId: priorities,
        }),
      ).toEqual(order);
    });

    it("moves a normal card dropped among urgent ones to the top of its level", () => {
      const order = ["n2", "u1", "u2", "n1", "l1"];
      expect(
        snapBoardCardDropOrder({
          orderedCardIds: order,
          movedCardId: "n2",
          priorityByCardId: priorities,
        }),
      ).toEqual(["u1", "u2", "n2", "n1", "l1"]);
      const assignments = planBoardCardReorder({
        orderedCardIds: order,
        keysByCardId: keys,
        movedCardId: "n2",
        priorityByCardId: priorities,
      });
      expect(assignments).toHaveLength(1);
      const key = assignments[0]!.orderKey;
      // Before n1 among normal cards, and clear of every other level's key.
      expect(key < "c").toBe(true);
      expect(["w", "y", "a"]).not.toContain(key);
    });

    it("moves a normal card dropped below the low ones to the bottom of its level", () => {
      expect(
        snapBoardCardDropOrder({
          orderedCardIds: ["u1", "u2", "n2", "l1", "n1"],
          movedCardId: "n1",
          priorityByCardId: priorities,
        }),
      ).toEqual(["u1", "u2", "n2", "n1", "l1"]);
    });

    it("never reuses another level's key", () => {
      // n1's neighbour keys bracket l1's key "a"; the reserved key forces another.
      const tight = new Map([...keys, ["n1", "0"], ["l1", "1"], ["n2", "2"]]);
      const [assignment] = planBoardCardReorder({
        orderedCardIds: ["u1", "u2", "n1", "n2", "l1"],
        keysByCardId: tight,
        movedCardId: "n2",
        priorityByCardId: priorities,
      });
      expect(assignment === undefined || assignment.orderKey !== "1").toBe(true);
    });

    it("does not snap without priorities (Done)", () => {
      const order = ["n2", "u1", "u2", "n1", "l1"];
      expect(snapBoardCardDropOrder({ orderedCardIds: order, movedCardId: "n2" })).toBe(order);
    });
  });
});

// Columns are now keyed dynamically by stage id: only stages that
// hold cards get a key, and callers read `columns[id] ?? []` for the rest.
const columnsOf = (cards: ReadonlyArray<BoardCardShell>): BoardStageColumns => {
  const columns: Record<string, BoardCardShell[]> = {};
  for (const card of cards) (columns[card.stage] ??= []).push(card);
  for (const stage of Object.keys(columns)) {
    columns[stage]!.sort(compareBoardCardShells);
  }
  return columns;
};

const stageColumn = (
  columns: BoardStageColumns,
  stageId: BoardStageId,
): ReadonlyArray<BoardCardShell> => columns[stageId] ?? [];

describe("mergeBoardStageColumns", () => {
  it("merges per-project columns into canonical cross-project order", () => {
    const otherProject = ProjectId.make("project-2");
    const a = cardShell("card-a", { orderKey: "c" });
    const b = cardShell("card-b", { projectId: otherProject, orderKey: "m" });
    const c = cardShell("card-c", { orderKey: "t" });
    const merged = mergeBoardStageColumns([columnsOf([a, c]), columnsOf([b])]);
    expect(stageColumn(merged, BOARD_SEED_STAGE_IDS.backlog).map((card) => card.cardId)).toEqual([
      "card-a",
      "card-b",
      "card-c",
    ]);
    expect(stageColumn(merged, BOARD_SEED_STAGE_IDS.done)).toHaveLength(0);
  });
});

describe("applyBoardCardPlacements", () => {
  it("moves a card between stages and re-sorts the target column", () => {
    const columns = columnsOf([
      cardShell("card-a", { orderKey: "c" }),
      cardShell("card-b", { stage: BOARD_SEED_STAGE_IDS.ready, orderKey: "m" }),
    ]);
    const next = applyBoardCardPlacements(columns, [
      { cardId: "card-a", stage: BOARD_SEED_STAGE_IDS.ready, orderKey: "t" },
    ]);
    expect(stageColumn(next, BOARD_SEED_STAGE_IDS.backlog)).toHaveLength(0);
    expect(stageColumn(next, BOARD_SEED_STAGE_IDS.ready).map((card) => card.cardId)).toEqual([
      "card-b",
      "card-a",
    ]);
  });

  it("reorders within a stage", () => {
    const columns = columnsOf([
      cardShell("card-a", { orderKey: "c" }),
      cardShell("card-b", { orderKey: "m" }),
    ]);
    const next = applyBoardCardPlacements(columns, [
      { cardId: "card-b", stage: BOARD_SEED_STAGE_IDS.backlog, orderKey: "a" },
    ]);
    expect(stageColumn(next, BOARD_SEED_STAGE_IDS.backlog).map((card) => card.cardId)).toEqual([
      "card-b",
      "card-a",
    ]);
  });

  it("returns the same columns object when every placement is already live", () => {
    const columns = columnsOf([cardShell("card-a", { orderKey: "c" })]);
    const next = applyBoardCardPlacements(columns, [
      { cardId: "card-a", stage: BOARD_SEED_STAGE_IDS.backlog, orderKey: "c" },
      { cardId: "card-gone", stage: BOARD_SEED_STAGE_IDS.ready, orderKey: "m" },
    ]);
    expect(next).toBe(columns);
  });
});

describe("isBoardCardPlacementSettled", () => {
  it("reports settled when the live card matches, unsettled when it does not", () => {
    const columns = columnsOf([
      cardShell("card-a", { stage: BOARD_SEED_STAGE_IDS.ready, orderKey: "m" }),
    ]);
    expect(
      isBoardCardPlacementSettled(columns, {
        cardId: "card-a",
        stage: BOARD_SEED_STAGE_IDS.ready,
        orderKey: "m",
      }),
    ).toBe(true);
    expect(
      isBoardCardPlacementSettled(columns, {
        cardId: "card-a",
        stage: BOARD_SEED_STAGE_IDS.building,
        orderKey: "m",
      }),
    ).toBe(false);
  });

  it("treats a card that left the board as settled", () => {
    expect(
      isBoardCardPlacementSettled(columnsOf([]), {
        cardId: "card-gone",
        stage: BOARD_SEED_STAGE_IDS.ready,
        orderKey: "m",
      }),
    ).toBe(true);
  });
});

describe("boardBuildQueue", () => {
  const queuedCard = (id: string, stage: BoardStageId, orderKey: string) => ({
    ...cardShell(id, { stage, orderKey }),
    queued: true,
  });

  it("is empty while nothing carries the queued flag", () => {
    const cards = [cardShell("card-a", { stage: BOARD_SEED_STAGE_IDS.building })];
    expect(boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS).size).toBe(0);
  });

  it("numbers queued cards by drag order and marks the head as starting next", () => {
    const cards = [
      cardShell("card-a", { stage: BOARD_SEED_STAGE_IDS.building, orderKey: "c" }),
      queuedCard("card-b", BOARD_SEED_STAGE_IDS.building, "m"),
      queuedCard("card-c", BOARD_SEED_STAGE_IDS.building, "t"),
    ];
    const queue = boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS);
    expect(queue.get("card-b")).toEqual({ position: 1, total: 2, ahead: 0, startsNext: true });
    expect(queue.get("card-c")).toEqual({ position: 2, total: 2, ahead: 1, startsNext: false });
    expect(queue.has("card-a")).toBe(false);
  });

  it("orders by priority within a stage, under the later-stage rule (T3O-95)", () => {
    const cards = [
      queuedCard("card-normal", BOARD_SEED_STAGE_IDS.building, "a"),
      {
        ...queuedCard("card-urgent", BOARD_SEED_STAGE_IDS.building, "z"),
        priority: "urgent" as const,
      },
      { ...queuedCard("card-low", BOARD_SEED_STAGE_IDS.building, "0"), priority: "low" as const },
      queuedCard("card-review", BOARD_SEED_STAGE_IDS.review, "z"),
    ];
    const queue = boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS);
    expect(
      ["card-review", "card-urgent", "card-normal", "card-low"].map(
        (id) => queue.get(id)?.position,
      ),
    ).toEqual([1, 2, 3, 4]);
    expect(queue.get("card-low")?.afterHigherPriority).toBe(true);
    expect(queue.get("card-normal")?.afterHigherPriority).toBeUndefined();
    // A Low card with only Low cards ahead keeps its plain position.
    const lows = boardBuildQueue(
      [
        { ...queuedCard("low-a", BOARD_SEED_STAGE_IDS.building, "a"), priority: "low" as const },
        { ...queuedCard("low-b", BOARD_SEED_STAGE_IDS.building, "b"), priority: "low" as const },
      ],
      BOARD_SEED_STAGES,
      NOW_MS,
    );
    expect(lows.get("low-b")?.afterHigherPriority).toBeUndefined();
    // A later-stage card goes first on stage, not priority, so it does not count.
    const behindStage = boardBuildQueue(
      [
        queuedCard("review-normal", BOARD_SEED_STAGE_IDS.review, "a"),
        {
          ...queuedCard("build-low", BOARD_SEED_STAGE_IDS.building, "b"),
          priority: "low" as const,
        },
      ],
      BOARD_SEED_STAGES,
      NOW_MS,
    );
    expect(behindStage.get("build-low")?.afterHigherPriority).toBeUndefined();
  });

  it("leaves out a card held for its offline worker: it waits on no slot (T3O-66)", () => {
    const cards = [
      {
        ...queuedCard("card-held", BOARD_SEED_STAGE_IDS.building, "a"),
        queuedBy: "worker-offline" as const,
      },
      queuedCard("card-b", BOARD_SEED_STAGE_IDS.building, "m"),
    ];
    const queue = boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS);
    expect(queue.has("card-held")).toBe(false);
    expect(queue.get("card-b")).toEqual({ position: 1, total: 1, ahead: 0, startsNext: true });
  });

  // The governor admits the LATER stage first, so a Building card queued behind
  // a review step is #2 however low its drag key is. This is the whole reason
  // the derivation stopped reading one project's Building column.
  it("puts a later stage ahead of an earlier one whatever the drag order says", () => {
    const cards = [
      queuedCard("card-building", BOARD_SEED_STAGE_IDS.building, "a"),
      queuedCard("card-review", BOARD_SEED_STAGE_IDS.review, "z"),
    ];
    const queue = boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS);
    expect(queue.get("card-review")?.position).toBe(1);
    expect(queue.get("card-building")?.position).toBe(2);
  });

  it("breaks an identical drag key by card id so every client agrees", () => {
    const cards = [
      queuedCard("card-z", BOARD_SEED_STAGE_IDS.building, "m"),
      queuedCard("card-a", BOARD_SEED_STAGE_IDS.building, "m"),
    ];
    const queue = boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS);
    expect(queue.get("card-a")?.position).toBe(1);
    expect(queue.get("card-z")?.position).toBe(2);
  });

  it("sorts a stage this client does not know about last, never first", () => {
    const cards = [
      queuedCard("card-known", BOARD_SEED_STAGE_IDS.building, "z"),
      queuedCard("card-unknown", "stage-from-the-future" as BoardStageId, "a"),
    ];
    const queue = boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS);
    expect(queue.get("card-known")?.position).toBe(1);
    expect(queue.get("card-unknown")?.position).toBe(2);
  });

  // A card queued when a schedule is set stays `queued` while the server stops offering it a
  // slot; counted, it would push every later position off by one.
  it("excludes a card held by a future scheduled start, and renumbers the rest", () => {
    const cards = [
      {
        ...queuedCard("card-scheduled", BOARD_SEED_STAGE_IDS.building, "a"),
        scheduledStartAt: "2026-01-01T01:00:00.000Z",
      },
      queuedCard("card-waiting", BOARD_SEED_STAGE_IDS.building, "m"),
      queuedCard("card-behind", BOARD_SEED_STAGE_IDS.building, "t"),
    ];
    const queue = boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS);
    expect(queue.has("card-scheduled")).toBe(false);
    expect(queue.get("card-waiting")).toEqual({
      position: 1,
      total: 2,
      ahead: 0,
      startsNext: true,
    });
    expect(queue.get("card-behind")?.position).toBe(2);
  });

  it("counts a card whose scheduled start has already passed", () => {
    // Its time has come and the server clears the field within a tick; until
    // then it is an ordinary queued card, and hiding it would be the queue
    // lying in the other direction.
    const cards = [
      {
        ...queuedCard("card-due", BOARD_SEED_STAGE_IDS.building, "m"),
        scheduledStartAt: "2025-12-31T23:00:00.000Z",
      },
    ];
    expect(boardBuildQueue(cards, BOARD_SEED_STAGES, NOW_MS).get("card-due")?.position).toBe(1);
  });
});

describe("boardCardBlockedPriority (T3O-95)", () => {
  const ref = (id: string, stage: BoardStageId = BOARD_SEED_STAGE_IDS.ready) => ({
    cardId: BoardCardId.make(id),
    key: id.toUpperCase(),
    title: id,
    stage,
    archivedAt: null,
  });

  it("returns the highest live, unfinished dependent's priority", () => {
    const shells = new Map([
      ["high", cardShell("high", { priority: "high" })],
      ["urgent-done", cardShell("urgent-done", { priority: "urgent" })],
      ["urgent-archived", cardShell("urgent-archived", { priority: "urgent" })],
    ]);
    expect(
      boardCardBlockedPriority(
        [
          ref("high"),
          ref("urgent-done", BOARD_SEED_STAGE_IDS.done),
          { ...ref("urgent-archived"), archivedAt: "2026-01-01T00:00:00.000Z" },
          ref("unknown"),
        ],
        shells,
      ),
    ).toBe("high");
  });

  it("is null with no dependents", () => {
    expect(boardCardBlockedPriority([], new Map())).toBeNull();
  });
});

describe("boardRunningStepCount", () => {
  it("counts the cards whose step is actually running, queued ones excluded", () => {
    const cards = [
      { ...cardShell("card-a", {}), stepRunning: true },
      { ...cardShell("card-b", {}), stepRunning: true },
      { ...cardShell("card-c", {}), queued: true },
      cardShell("card-d", {}),
    ];
    expect(boardRunningStepCount(cards)).toBe(2);
  });
});

describe("planBoardQueueMoveToFront", () => {
  const queuedCard = (id: string, stage: BoardStageId, orderKey: string) => ({
    ...cardShell(id, { stage, orderKey }),
    queued: true,
  });

  it("moves a card to the front of its own priority level only (T3O-95)", () => {
    const cards = [
      {
        ...queuedCard("card-urgent", BOARD_SEED_STAGE_IDS.building, "t"),
        priority: "urgent" as const,
      },
      queuedCard("card-a", BOARD_SEED_STAGE_IDS.building, "c"),
      queuedCard("card-b", BOARD_SEED_STAGE_IDS.building, "m"),
    ];
    const plan = planBoardQueueMoveToFront({
      cards,
      stages: BOARD_SEED_STAGES,
      cardId: "card-b",
      nowMs: NOW_MS,
    });
    expect(plan).not.toBeNull();
    const moved = cards.map((card) =>
      card.cardId === "card-b" ? { ...card, orderKey: plan!.orderKey } : card,
    );
    expect(boardBuildQueue(moved, BOARD_SEED_STAGES, NOW_MS).get("card-b")?.position).toBe(2);
    // Already first in its level: nothing a reorder can improve.
    expect(
      planBoardQueueMoveToFront({
        cards: moved,
        stages: BOARD_SEED_STAGES,
        cardId: "card-b",
        nowMs: NOW_MS,
      }),
    ).toBeNull();
  });

  it("returns a key that actually moves the card to the front", () => {
    const cards = [
      queuedCard("card-a", BOARD_SEED_STAGE_IDS.building, "c"),
      queuedCard("card-b", BOARD_SEED_STAGE_IDS.building, "m"),
    ];
    const plan = planBoardQueueMoveToFront({
      cards,
      stages: BOARD_SEED_STAGES,
      cardId: "card-b",
      nowMs: NOW_MS,
    });
    expect(plan).not.toBeNull();
    const moved = cards.map((card) =>
      card.cardId === "card-b" ? { ...card, orderKey: plan!.orderKey } : card,
    );
    expect(boardBuildQueue(moved, BOARD_SEED_STAGES, NOW_MS).get("card-b")?.position).toBe(1);
  });

  it("returns null for the card already at the front", () => {
    const cards = [
      queuedCard("card-a", BOARD_SEED_STAGE_IDS.building, "c"),
      queuedCard("card-b", BOARD_SEED_STAGE_IDS.building, "m"),
    ];
    expect(
      planBoardQueueMoveToFront({
        cards,
        stages: BOARD_SEED_STAGES,
        cardId: "card-a",
        nowMs: NOW_MS,
      }),
    ).toBeNull();
  });

  // Drag order is the governor's LAST tiebreak, so no key wins against a later
  // stage. Offering the button here would be offering a no-op.
  it("returns null when reordering cannot beat a later stage", () => {
    const cards = [
      queuedCard("card-review", BOARD_SEED_STAGE_IDS.review, "z"),
      queuedCard("card-building", BOARD_SEED_STAGE_IDS.building, "m"),
    ];
    expect(
      planBoardQueueMoveToFront({
        cards,
        stages: BOARD_SEED_STAGES,
        cardId: "card-building",
        nowMs: NOW_MS,
      }),
    ).toBeNull();
  });

  it("returns null for a card that is not queued at all", () => {
    const cards = [cardShell("card-a", { stage: BOARD_SEED_STAGE_IDS.building })];
    expect(
      planBoardQueueMoveToFront({
        cards,
        stages: BOARD_SEED_STAGES,
        cardId: "card-a",
        nowMs: NOW_MS,
      }),
    ).toBeNull();
  });
});
