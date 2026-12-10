/**
 * Sub-board decider invariants: the approve gate's validation matrix
 * and materialisation shape, the plan freeze, the parent's move/delete/archive
 * lockdown, the materialisation-floor stage restriction, and the
 * integration-branch record.
 */
import {
  BOARD_SEED_STAGE_IDS,
  BOARD_SEED_STAGES,
  BoardCardId,
  BoardStageId,
  boardPlanId,
  CommandId,
  ProjectId,
  ProviderInstanceId,
  type BoardCard,
  type BoardPlan,
  type BoardState,
  EnvironmentId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { boardDecidedEvents, type BoardCommand } from "./decider.ts";
import { decideBoardCommandOnModel } from "./decisionContext.testkit.ts";
import { boardPlanChangeNotifies, resolveBoardPlanTarget } from "./planWriteTarget.ts";
import type { BoardOrchestrationReadModel } from "./decisionContext.testkit.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project-1");
const parentId = BoardCardId.make("card-parent");

function makeCard(
  overrides: Omit<Partial<BoardCard>, "id" | "stage"> & {
    readonly id: string;
    readonly stage?: string;
  },
): BoardCard {
  const { id, stage, ...rest } = overrides;
  return {
    key: `T3-${id.replace(/\D/g, "") || "1"}`,
    cardNumber: 1,
    projectId,
    labels: [],
    orderKey: "m",
    title: "Card",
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
    pullRequest: null,
    pullRequestHistory: [],
    pullRequestFloor: null,
    blocked: false,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...rest,
    stage: BoardStageId.make(stage ?? "planning"),
    id: BoardCardId.make(id),
  };
}

function makePlan(input: {
  readonly cardId: BoardCardId;
  readonly key: string;
  readonly ordinal: number;
  readonly dependsOnKeys?: ReadonlyArray<string>;
}): BoardPlan {
  return {
    planId: boardPlanId(input.cardId, input.key),
    cardId: input.cardId,
    title: `Plan ${input.key}`,
    summary: `Part ${input.key}`,
    dependsOn: (input.dependsOnKeys ?? []).map((key) => boardPlanId(input.cardId, key)),
    ordinal: input.ordinal,
    locked: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** A splittable parent (two plans, second depending on the first) plus any
    extra cards, on the seed stage list. */
function makeBoard(input?: {
  readonly parent?: Partial<Parameters<typeof makeCard>[0]>;
  readonly extraCards?: ReadonlyArray<BoardCard>;
  readonly plans?: ReadonlyArray<BoardPlan>;
  readonly stages?: BoardState["stages"];
}): BoardState {
  const parent = makeCard({
    id: "card-parent",
    key: "T3-190",
    cardNumber: 190,
    ...input?.parent,
  });
  return {
    cards: [parent, ...(input?.extraCards ?? [])],
    plans:
      input?.plans ??
      ([
        makePlan({ cardId: parentId, key: "p1", ordinal: 0 }),
        makePlan({ cardId: parentId, key: "p2", ordinal: 1, dependsOnKeys: ["p1"] }),
      ] as const),
    nextCardNumberByProject: { [projectId]: 191 },
    ...(input?.stages === undefined ? {} : { stages: input.stages }),
  };
}

function makeReadModel(board: BoardState): BoardOrchestrationReadModel {
  return {
    snapshotSequence: 0,
    projects: [
      {
        id: projectId,
        title: "Project 1",
        workspaceRoot: "/tmp/project-1",
        defaultModelSelection: null,
        scripts: [],
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    ],
    threads: [],
    board,
    updatedAt: NOW,
  };
}

const decideEvents = (command: BoardCommand, readModel: BoardOrchestrationReadModel) =>
  decideBoardCommandOnModel({ command, readModel }).pipe(Effect.map(boardDecidedEvents));

const decideFail = (command: BoardCommand, readModel: BoardOrchestrationReadModel) =>
  Effect.flip(decideEvents(command, readModel));

const approve = (cardId = "card-parent"): BoardCommand => ({
  type: "board.plans.approve",
  commandId: CommandId.make(`cmd-approve-${cardId}`),
  cardId: BoardCardId.make(cardId),
  createdAt: NOW,
});

const moveCommand = (input: {
  readonly cardId: string;
  readonly toStage: string;
  readonly override?: boolean;
}): BoardCommand => ({
  type: "board.card.move",
  commandId: CommandId.make(`cmd-move-${input.cardId}`),
  cardId: BoardCardId.make(input.cardId),
  toStage: BoardStageId.make(input.toStage),
  ...(input.override === undefined ? {} : { override: input.override }),
  createdAt: NOW,
});

/** A running step on the default parent, in the shape the read model carries. */
const liveStep = (
  overrides: Partial<NonNullable<BoardState["stepStates"]>[number]> & { readonly stepId: string },
): NonNullable<BoardState["stepStates"]>[number] => ({
  cardId: parentId,
  stepLabel: null,
  stageLabel: "Building",
  attempt: 1,
  stallCount: 0,
  stageEntryRecoveries: 0,
  humanTurnAt: null,
  lastNudgeAt: null,
  baseTipAtRoundStart: null,
  lastError: null,
  awaitingReason: "question" as const,
  stalledReason: "gave-up" as const,
  retryAt: null,
  prompt: "do it",
  providerInstanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
  mode: "build",
  runtimeMode: "auto",
  humanInLoop: false,
  maxAttempts: 3,
  timeoutMs: 1000,
  threadId: null,
  status: "running",
  slotHeld: true,
  forceStart: false,
  queuedBy: null,
  queuedDetail: null,
  startedAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

/** A materialised child in `stage`, belonging to the default parent. */
const makeChild = (
  id: string,
  stage: string,
  overrides?: Partial<Parameters<typeof makeCard>[0]>,
) =>
  makeCard({
    id,
    stage,
    parentCardId: parentId,
    sourcePlanId: boardPlanId(parentId, "p1"),
    ...overrides,
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "sub-board decider (t3o-23)",
  (it) => {
    // ── The approve gate: materialisation shape ──────────────────────────

    it.effect("materialises a two-plan split: children, the approval record, parent to Ready", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(approve(), makeReadModel(makeBoard()));
        // T3o: the parent's planning is finished, so the new group waits in Ready (T3O-115).
        assert.deepStrictEqual(
          events.map((event) => event.type),
          ["board.card-created", "board.card-created", "board.plans-approved", "board.card-moved"],
        );
        const moved = events[3]!;
        assert.ok(moved.type === "board.card-moved");
        expect(moved.payload.toStage).toBe(BOARD_SEED_STAGE_IDS.ready);

        const [first, second, approved] = events;
        assert.ok(first!.type === "board.card-created" && second!.type === "board.card-created");
        // Children land in the materialisation floor (the stage before the
        // build role — Ready on a seeded board), in ordinal order, with keys
        // allocated from the project counter and the plan graph mapped onto
        // card ids.
        expect(first.payload.stage).toBe(BOARD_SEED_STAGE_IDS.ready);
        expect(second.payload.stage).toBe(BOARD_SEED_STAGE_IDS.ready);
        expect(first.payload.key).toBe("T3-191");
        expect(second.payload.key).toBe("T3-192");
        expect(first.payload.title).toBe("Plan p1");
        expect(first.payload.parentCardId).toBe(parentId);
        expect(first.payload.sourcePlanId).toBe(boardPlanId(parentId, "p1"));
        // The plan BODY arrives by pointer (the decider cannot read bodies).
        expect(first.payload.briefFromPlanId).toBe(boardPlanId(parentId, "p1"));
        expect(first.payload.dependsOn).toEqual([]);
        expect(second.payload.dependsOn).toEqual([first.payload.cardId]);
        // Sibling order keys sort in plan order.
        assert.ok(String(first.payload.orderKey) < String(second.payload.orderKey));

        // The parent does not move: approving answers "is this the
        // right split", and it stays in planning for the human to walk forward.
        assert.ok(approved!.type === "board.plans-approved");
        expect(approved.payload.childCardIds).toEqual([
          first.payload.cardId,
          second.payload.cardId,
        ]);
        expect(approved.payload.card.stage).toBe(BOARD_SEED_STAGE_IDS.planning);
      }),
    );

    it.effect("children copy the parent's worker pin (T3O-65, D20)", () =>
      Effect.gen(function* () {
        const workerId = EnvironmentId.make("env-worker-a");
        const pinnedBoard = makeBoard({ parent: { pinnedWorkerId: workerId } });
        const pinned = yield* decideEvents(
          approve(),
          makeReadModel({
            ...pinnedBoard,
            workers: [
              { id: workerId, label: "worker-a", url: "http://worker-a:3773", addedAt: NOW },
            ],
          }),
        );
        for (const event of pinned.slice(0, 2)) {
          assert.ok(event.type === "board.card-created");
          expect(event.payload.pinnedWorkerId).toBe(workerId);
        }
        // A parent still bound to a removed worker (orphaned, say) doesn't hand
        // that worker on: its children follow the default, never wait unseen.
        const orphaned = yield* decideEvents(approve(), makeReadModel(pinnedBoard));
        for (const event of orphaned.slice(0, 2)) {
          assert.ok(event.type === "board.card-created");
          expect(event.payload.pinnedWorkerId).toBeUndefined();
        }
        // A parent following the default leaves its children following it too.
        const following = yield* decideEvents(approve(), makeReadModel(makeBoard()));
        for (const event of following.slice(0, 2)) {
          assert.ok(event.type === "board.card-created");
          expect(event.payload.pinnedWorkerId).toBeUndefined();
        }
      }),
    );

    it.effect("leaves a parent already sitting in the build-role stage where it is", () =>
      Effect.gen(function* () {
        // Approving from build is still legal (a card built conversationally can
        // be split before its build starts in earnest) and the
        // event shape no longer depends on where the parent stands.
        const events = yield* decideEvents(
          approve(),
          makeReadModel(makeBoard({ parent: { stage: "building" } })),
        );
        assert.deepStrictEqual(
          events.map((event) => event.type),
          ["board.card-created", "board.card-created", "board.plans-approved"],
        );
        const approved = events[2];
        assert.ok(approved!.type === "board.plans-approved");
        expect(approved.payload.card.stage).toBe(BOARD_SEED_STAGE_IDS.building);
      }),
    );

    it.effect("does not clear the parent's blocked flag — it crosses no build boundary", () =>
      Effect.gen(function* () {
        // Approval no longer crosses into build or re-runs the dependency gate, so the flag is
        // left exactly as it stands and the dependency gate has its say when the parent actually
        // enters build.
        const events = yield* decideEvents(
          approve(),
          makeReadModel(makeBoard({ parent: { blocked: true } })),
        );
        const approved = events[2];
        assert.ok(approved!.type === "board.plans-approved");
        expect(approved.payload.card.blocked).toBe(true);
      }),
    );

    // ── The pending-split forward-move gate ─────────────────────

    it.effect("pins an unapproved split in place — every forward move refused, drag included", () =>
      Effect.gen(function* () {
        // makeBoard()'s parent sits in planning with two plans and no children:
        // a pending split. It cannot advance to any later stage.
        const board = makeReadModel(makeBoard());
        const ready = yield* decideFail(
          moveCommand({ cardId: "card-parent", toStage: "ready" }),
          board,
        );
        assert.include(String(ready), "unapproved plans");
        // A drag (override) into building does not bypass the gate.
        const building = yield* decideFail(
          moveCommand({ cardId: "card-parent", toStage: "building", override: true }),
          board,
        );
        assert.include(String(building), "unapproved plans");
      }),
    );

    it.effect("lets an unapproved split move backward — that is how you fix the plans", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          moveCommand({ cardId: "card-parent", toStage: "sprint" }),
          makeReadModel(makeBoard()),
        );
        assert.strictEqual(events[0]!.type, "board.card-moved");
      }),
    );

    it.effect("lets a retreated unapproved split return to planning — but no further", () =>
      Effect.gen(function* () {
        // The card was moved back to Sprint; coming home to Planning is a
        // forward move but stays within the gate's ceiling (the plan-role
        // stage). Skipping over planning to Ready is not.
        const board = makeReadModel(makeBoard({ parent: { stage: "sprint" } }));
        const back = yield* decideEvents(
          moveCommand({ cardId: "card-parent", toStage: "planning" }),
          board,
        );
        assert.strictEqual(back[0]!.type, "board.card-moved");
        const past = yield* decideFail(
          moveCommand({ cardId: "card-parent", toStage: "ready", override: true }),
          board,
        );
        assert.include(String(past), "unapproved plans");
      }),
    );

    it.effect("backward moves are always free for a pending split, even from Building", () =>
      Effect.gen(function* () {
        // A pending-split card sitting AT the build stage (approve allows that
        // position) retreats to Ready — a backward move above the plan stage,
        // which stays open.
        const events = yield* decideEvents(
          moveCommand({ cardId: "card-parent", toStage: "ready" }),
          makeReadModel(makeBoard({ parent: { stage: "building" } })),
        );
        assert.strictEqual(events[0]!.type, "board.card-moved");
      }),
    );

    it.effect("a plan stage reordered after Building never opens the build stage", () =>
      Effect.gen(function* () {
        // Stage reordering only pins build<review and done-last, so the plan
        // stage can legally sit after Building. The gate's ceiling clamps below
        // the build role, so the pending card still cannot enter it.
        const stages = [
          {
            stageId: BoardStageId.make("backlog"),
            label: "Backlog",
            role: null,
            orderKey: "b",
            createdAt: NOW,
            updatedAt: NOW,
            projectId: null,
          },
          {
            stageId: BoardStageId.make("building"),
            label: "Building",
            role: "build" as const,
            orderKey: "d",
            createdAt: NOW,
            updatedAt: NOW,
            projectId: null,
          },
          {
            stageId: BoardStageId.make("planning"),
            label: "Planning",
            role: "plan" as const,
            orderKey: "f",
            createdAt: NOW,
            updatedAt: NOW,
            projectId: null,
          },
          {
            stageId: BoardStageId.make("review"),
            label: "Review",
            role: "review" as const,
            orderKey: "h",
            createdAt: NOW,
            updatedAt: NOW,
            projectId: null,
          },
          {
            stageId: BoardStageId.make("done"),
            label: "Done",
            role: "done" as const,
            orderKey: "j",
            createdAt: NOW,
            updatedAt: NOW,
            projectId: null,
          },
        ];
        const failure = yield* decideFail(
          moveCommand({ cardId: "card-parent", toStage: "building" }),
          makeReadModel(makeBoard({ parent: { stage: "backlog" }, stages })),
        );
        assert.include(String(failure), "unapproved plans");
      }),
    );

    it.effect("a single-plan card is not a pending split and advances freely", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          moveCommand({ cardId: "card-parent", toStage: "ready" }),
          makeReadModel(
            makeBoard({ plans: [makePlan({ cardId: parentId, key: "p1", ordinal: 0 })] }),
          ),
        );
        assert.strictEqual(events[0]!.type, "board.card-moved");
      }),
    );

    // ── The approve gate: validation matrix ──────────────────────────────

    it.effect("refuses a split of fewer than two plans", () =>
      Effect.gen(function* () {
        const failure = yield* decideFail(
          approve(),
          makeReadModel(
            makeBoard({ plans: [makePlan({ cardId: parentId, key: "p1", ordinal: 0 })] }),
          ),
        );
        assert.include(String(failure), "a split needs at least two");
      }),
    );

    it.effect("refuses re-approval once children exist", () =>
      Effect.gen(function* () {
        const failure = yield* decideFail(
          approve(),
          makeReadModel(makeBoard({ extraCards: [makeChild("card-child", "ready")] })),
        );
        assert.include(String(failure), "approved once");
      }),
    );

    it.effect(
      "allows a second-round re-approval once the first round's children are all archived",
      () =>
        Effect.gen(function* () {
          // A merged parent dragged back and re-approved: the first
          // round's children are archived (finished-and-gone), so they neither
          // freeze the plans nor block re-approval — the reclaimed-slice branch
          // machinery would otherwise be unreachable.
          const events = yield* decideEvents(
            approve(),
            makeReadModel(
              makeBoard({
                parent: {
                  stage: "building",
                  worktree: {
                    branch: "board/t3-190",
                    baseRefName: "main",
                    path: null,
                    status: "reclaimed",
                    attempts: 1,
                    lastError: null,
                    reclaimBlockedReason: null,
                  },
                },
                extraCards: [makeChild("card-old", "done", { archivedAt: NOW })],
              }),
            ),
          );
          assert.deepStrictEqual(
            events.map((event) => event.type),
            ["board.card-created", "board.card-created", "board.plans-approved"],
          );
        }),
    );

    it.effect("still refuses re-approval while a Done-but-unarchived child is on the board", () =>
      Effect.gen(function* () {
        const failure = yield* decideFail(
          approve(),
          makeReadModel(
            makeBoard({
              parent: { stage: "building" },
              extraCards: [makeChild("card-done", "done")],
            }),
          ),
        );
        assert.include(String(failure), "on the board; a split is approved once");
      }),
    );

    it.effect("splits a card that is itself inside a group — splits nest (T3O-27)", () =>
      Effect.gen(function* () {
        const board = makeBoard({
          extraCards: [makeChild("card-child", "ready")],
        });
        // Give the child its own two plans, then split it.
        const withPlans: BoardState = {
          ...board,
          plans: [
            makePlan({ cardId: BoardCardId.make("card-child"), key: "q1", ordinal: 0 }),
            makePlan({ cardId: BoardCardId.make("card-child"), key: "q2", ordinal: 1 }),
          ],
        };
        const events = yield* decideEvents(approve("card-child"), makeReadModel(withPlans));
        const grandchildren = events.filter((event) => event.type === "board.card-created");
        expect(grandchildren).toHaveLength(2);
        for (const event of grandchildren) {
          assert.ok(event.type === "board.card-created");
          expect(event.payload.parentCardId).toBe(BoardCardId.make("card-child"));
        }
        const approved = events.find((event) => event.type === "board.plans-approved");
        assert.ok(approved?.type === "board.plans-approved");
        // Its parent already has its own branch, so the nested split inherits
        // it rather than stacking a second integration review.
        expect(approved.payload.card.group?.target).toBe("inherit");
      }),
    );

    it.effect("approves a split whose parent still has unmet dependencies (t3o-28, D1)", () =>
      Effect.gen(function* () {
        // Approval crosses nothing, so it runs no dependency gate:
        // planning a split while a dependency is outstanding is ordinary work,
        // and the gate has its say when the parent tries to enter build.
        const blocker = makeCard({ id: "card-blocker", key: "T3-100", stage: "backlog" });
        const readModel = makeReadModel(
          makeBoard({
            parent: { dependsOn: [blocker.id] },
            extraCards: [blocker],
          }),
        );
        const events = yield* decideEvents(approve(), readModel);
        assert.deepStrictEqual(
          events.map((event) => event.type),
          ["board.card-created", "board.card-created", "board.plans-approved", "board.card-moved"],
        );

        // …and the dependency gate still stops the build, one stage later. The
        // board here is the post-approval one (children materialised), which is
        // what the parent's own move into build actually meets.
        const failure = yield* decideFail(
          moveCommand({ cardId: "card-parent", toStage: "building", override: true }),
          makeReadModel(
            makeBoard({
              parent: { stage: "ready", dependsOn: [blocker.id] },
              extraCards: [blocker, makeChild("card-child", "ready")],
            }),
          ),
        );
        assert.include(String(failure), "T3-100");
      }),
    );

    it.effect("refuses approval when no stage precedes the build role", () =>
      Effect.gen(function* () {
        // A degenerate board whose build-role stage comes first: there is no
        // floor for the children to land in, so the split is refused with the
        // fix named rather than materialising work into an auto-starting stage.
        const stages = [
          {
            stageId: BoardStageId.make("building"),
            label: "Building",
            role: "build" as const,
            orderKey: "b",
            createdAt: NOW,
            updatedAt: NOW,
            projectId: null,
          },
          {
            stageId: BoardStageId.make("review"),
            label: "Review",
            role: "review" as const,
            orderKey: "d",
            createdAt: NOW,
            updatedAt: NOW,
            projectId: null,
          },
          {
            stageId: BoardStageId.make("done"),
            label: "Done",
            role: "done" as const,
            orderKey: "f",
            createdAt: NOW,
            updatedAt: NOW,
            projectId: null,
          },
        ];
        const failure = yield* decideFail(
          approve(),
          makeReadModel(makeBoard({ parent: { stage: "building" }, stages })),
        );
        assert.include(String(failure), "no stage before");
      }),
    );

    it.effect("refuses approval while the parent has a live step", () =>
      Effect.gen(function* () {
        const board = makeBoard({ parent: { stage: "building" } });
        const failure = yield* decideFail(
          approve(),
          makeReadModel({ ...board, stepStates: [liveStep({ stepId: "building" })] }),
        );
        assert.include(String(failure), "live step");
        // The step's own label when it has one; the stage label otherwise
        // (`stepLabel` is null everywhere but the review loop).
        assert.include(String(failure), "('Building', running)");
        const labelled = yield* decideFail(
          approve(),
          makeReadModel({
            ...board,
            stepStates: [liveStep({ stepId: "review-2", stepLabel: "Review round 2" })],
          }),
        );
        assert.include(String(labelled), "('Review round 2', running)");
      }),
    );

    // The interview a split comes out of is itself a live step, and only the
    // forward move the pending split refuses would settle it — so refusing here
    // wedged the gate shut. A plan step writes plans, not the branch.
    it.effect("approves while the parent's own planning interview is still running", () =>
      Effect.gen(function* () {
        const board = makeBoard({ parent: { stage: "planning" } });
        const events = yield* decideEvents(
          approve(),
          makeReadModel({
            ...board,
            stepStates: [
              liveStep({
                stepId: "planning",
                stageLabel: "Planning",
                mode: "plan",
                slotHeld: false,
              }),
            ],
          }),
        );
        assert.deepStrictEqual(
          events.map((event) => event.type),
          ["board.card-created", "board.card-created", "board.plans-approved", "board.card-moved"],
        );
      }),
    );

    it.effect("refuses approval on a card already past the build stage", () =>
      Effect.gen(function* () {
        const failure = yield* decideFail(
          approve(),
          makeReadModel(makeBoard({ parent: { stage: "review" } })),
        );
        assert.include(String(failure), "already past");
      }),
    );

    // ── The plan freeze and the parent lockdown ──────────────────────────

    it.effect("freezes the plan set while children exist: re-proposing is refused", () =>
      Effect.gen(function* () {
        const readModel = makeReadModel(
          makeBoard({ extraCards: [makeChild("card-child", "ready")] }),
        );
        const proposeFailure = yield* decideFail(
          {
            type: "board.plans.propose",
            commandId: CommandId.make("cmd-propose"),
            cardId: parentId,
            plans: [{ key: "p9", title: "New", summary: "New", dependsOn: [], body: "b" }],
            splitRationale: null,
            createdAt: NOW,
          },
          readModel,
        );
        assert.include(String(proposeFailure), "plans are frozen");
      }),
    );

    // ── T3O-156: a split plan's edits forward to its child ──────────────

    const childId = BoardCardId.make("card-child");
    const childCopy = (): BoardPlan => ({
      ...makePlan({ cardId: childId, key: "p1", ordinal: 0 }),
      planId: boardPlanId(childId, "p1"),
    });
    const write = (expectedTarget?: "plan"): BoardCommand => ({
      type: "board.plan.write",
      commandId: CommandId.make("cmd-write"),
      cardId: parentId,
      planId: boardPlanId(parentId, "p1"),
      body: "rewritten",
      ...(expectedTarget === undefined ? {} : { expectedTarget }),
      createdAt: NOW,
    });
    const planned = (stage = "ready", extra?: Partial<BoardState>) =>
      makeReadModel({
        ...makeBoard({
          extraCards: [makeChild("card-child", stage)],
          plans: [
            makePlan({ cardId: parentId, key: "p1", ordinal: 0 }),
            makePlan({ cardId: parentId, key: "p2", ordinal: 1 }),
            childCopy(),
          ],
        }),
        ...extra,
      });

    it.effect("writes a forwarded edit onto the child's plan and leaves the parent's", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(write("plan"), planned());
        assert.strictEqual(events.length, 1);
        const written = events[0]!;
        assert.ok(written.type === "board.plan-written");
        assert.strictEqual(written.payload.cardId, childId);
        assert.strictEqual(written.payload.planId, boardPlanId(childId, "p1"));
        assert.strictEqual(written.payload.plan.cardId, childId);
        assert.strictEqual(written.payload.forwardedFromCardId, parentId);
        assert.strictEqual(written.payload.body, "rewritten");
      }),
    );

    it.effect("refuses a write whose resolved target changed since it was read", () =>
      Effect.gen(function* () {
        // Read as own, but the plan is now a planned child.
        const failure = yield* decideFail(write(), planned());
        assert.include(String(failure), "target changed");
        // Read as a plan, but the child is brief-only.
        const briefOnly = yield* decideFail(
          write("plan"),
          makeReadModel(makeBoard({ extraCards: [makeChild("card-child", "ready")] })),
        );
        assert.include(String(briefOnly), "target changed");
      }),
    );

    it.effect("refuses a forwarded write when the child's plan changed since it was read", () =>
      Effect.gen(function* () {
        const stale = { ...write("plan"), expectedUpdatedAt: "2025-12-31T00:00:00.000Z" };
        const failure = yield* decideFail(stale as BoardCommand, planned());
        assert.include(String(failure), "changed since you read it");
        const fresh = { ...write("plan"), expectedUpdatedAt: NOW };
        const events = yield* decideEvents(fresh as BoardCommand, planned());
        assert.strictEqual(events[0]?.type, "board.plan-written");
      }),
    );

    it.effect("refuses a forwarded edit once the child has finished building", () =>
      Effect.gen(function* () {
        const failure = yield* decideFail(write("plan"), planned("review"));
        assert.include(String(failure), "has finished building");
      }),
    );

    const forwardedBrief = (): BoardCommand => ({
      type: "board.card.update",
      commandId: CommandId.make("cmd-brief"),
      cardId: childId,
      brief: "New brief",
      forwardedFromCardId: parentId,
      createdAt: NOW,
    });

    it.effect("marks a forwarded brief edit on a brief-only child", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          forwardedBrief(),
          makeReadModel(makeBoard({ extraCards: [makeChild("card-child", "ready")] })),
        );
        const updated = events.find((event) => event.type === "board.card-updated");
        assert.ok(updated?.type === "board.card-updated");
        assert.strictEqual(updated.payload.forwardedFromCardId, parentId);
        assert.strictEqual(updated.payload.brief, "New brief");
      }),
    );

    it.effect("refuses a forwarded brief edit once the child holds a plan", () =>
      Effect.gen(function* () {
        const failure = yield* decideFail(forwardedBrief(), planned());
        assert.include(String(failure), "target changed");
      }),
    );

    it.effect("holds the parent at the build ceiling while any child is unfinished", () =>
      Effect.gen(function* () {
        const readModel = makeReadModel(
          makeBoard({
            parent: { stage: "building" },
            extraCards: [makeChild("card-child", "ready")],
          }),
        );
        const failure = yield* decideFail(
          moveCommand({ cardId: "card-parent", toStage: "review", override: true }),
          readModel,
        );
        assert.include(String(failure), "advances through its 1 plan card");
        // The refusal names the children, so the sub-board to open is obvious.
        assert.include(String(failure), "T3-1");
        assert.include(String(failure), "cannot pass 'Building'");
      }),
    );

    it.effect("lets the parent walk UP TO the build stage while children wait (t3o-28, D2)", () =>
      Effect.gen(function* () {
        // The move that begins the whole sub-board: the human's Begin build.
        const events = yield* decideEvents(
          moveCommand({ cardId: "card-parent", toStage: "building" }),
          makeReadModel(
            makeBoard({
              parent: { stage: "ready" },
              extraCards: [makeChild("card-child", "ready")],
            }),
          ),
        );
        assert.strictEqual(events[0]?.type, "board.card-moved");
      }),
    );

    it.effect("lets a parent with live children move backward and reorder freely", () =>
      Effect.gen(function* () {
        const readModel = makeReadModel(
          makeBoard({
            parent: { stage: "building" },
            extraCards: [makeChild("card-child", "building")],
          }),
        );
        // Backing the supervising card off is allowed by the DECIDER — it does not
        // stop the children. (The reactor's cascade no longer pauses here: once a
        // child is underway the split runs to completion wherever the parent is
        // parked — see subBoardSupervisor.test.ts "parked below build".)
        const back = yield* decideEvents(
          moveCommand({ cardId: "card-parent", toStage: "ready" }),
          readModel,
        );
        assert.strictEqual(back[0]?.type, "board.card-moved");
      }),
    );

    it.effect("t3o-24 D4: the regression back to the build-role stage still lands", () =>
      Effect.gen(function* () {
        // A child dragged back out of Done leaves the parent ahead of reality:
        // sitting in review with an unfinished child. The reactor's correction —
        // back to the build-role stage — must land. Under the ceiling this
        // needs no carve-out: the target IS the ceiling, not past it.
        const readModel = makeReadModel(
          makeBoard({
            parent: { stage: "review" },
            extraCards: [makeChild("card-child", "building")],
          }),
        );
        const regressed = yield* decideEvents(
          moveCommand({ cardId: "card-parent", toStage: "building", override: true }),
          readModel,
        );
        assert.strictEqual(regressed[0]?.type, "board.card-moved");

        // Anything past the ceiling is still refused, drag included.
        const forward = yield* decideFail(
          moveCommand({ cardId: "card-parent", toStage: "merge", override: true }),
          readModel,
        );
        assert.include(String(forward), "advances through its 1 plan card");
      }),
    );

    it.effect("unfreezes the parent when every child is done or archived", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          moveCommand({ cardId: "card-parent", toStage: "review" }),
          makeReadModel(
            makeBoard({
              parent: { stage: "building" },
              extraCards: [
                makeChild("card-done", "done"),
                makeChild("card-archived", "building", { archivedAt: NOW }),
              ],
            }),
          ),
        );
        assert.strictEqual(events[0]!.type, "board.card-moved");
      }),
    );

    it.effect(
      "refuses deleting or archiving a parent with children; archive frees when finished",
      () =>
        Effect.gen(function* () {
          const live = makeReadModel(
            makeBoard({
              parent: { stage: "building" },
              extraCards: [makeChild("card-child", "building")],
            }),
          );
          const deleteFailure = yield* decideFail(
            {
              type: "board.card.delete",
              commandId: CommandId.make("cmd-delete"),
              cardId: parentId,
              createdAt: NOW,
            },
            live,
          );
          assert.include(String(deleteFailure), "delete those first");
          const archiveFailure = yield* decideFail(
            {
              type: "board.card.archive",
              commandId: CommandId.make("cmd-archive"),
              cardId: parentId,
              createdAt: NOW,
            },
            live,
          );
          assert.include(String(archiveFailure), "unfinished plan card");

          // All children done: archive proceeds (delete still refuses — the
          // children exist and would be orphaned).
          const finished = makeReadModel(
            makeBoard({
              parent: { stage: "done" },
              extraCards: [makeChild("card-child", "done")],
            }),
          );
          const archived = yield* decideEvents(
            {
              type: "board.card.archive",
              commandId: CommandId.make("cmd-archive-2"),
              cardId: parentId,
              createdAt: NOW,
            },
            finished,
          );
          assert.strictEqual(archived[0]!.type, "board.card-archived");
        }),
    );

    // ── The floor restriction on children ────────────────────────────────

    it.effect("lets a child drop back out of the build, to the floor and before it", () =>
      Effect.gen(function* () {
        const board = makeBoard({
          parent: { stage: "building" },
          extraCards: [makeChild("card-child", "building")],
        });
        const allowed = yield* decideEvents(
          moveCommand({ cardId: "card-child", toStage: "ready" }),
          makeReadModel(board),
        );
        assert.strictEqual(allowed[0]!.type, "board.card-moved");
        const planning = yield* decideEvents(
          moveCommand({ cardId: "card-child", toStage: "planning", override: true }),
          makeReadModel(board),
        );
        assert.strictEqual(planning[0]!.type, "board.card-moved");
      }),
    );

    // ── The integration-branch record ────────────────────────────────────

    it.effect("records a branch-only worktree slice, and refuses over a real one", () =>
      Effect.gen(function* () {
        const record: BoardCommand = {
          type: "board.card.record-integration-branch",
          commandId: CommandId.make("cmd-record-branch"),
          cardId: parentId,
          branch: "board/t3-190",
          baseRefName: "main",
          createdAt: NOW,
        };
        const events = yield* decideEvents(
          record,
          makeReadModel(makeBoard({ parent: { stage: "building" } })),
        );
        const event = events[0]!;
        assert.ok(event.type === "board.card-integration-branch-recorded");
        expect(event.payload.card.worktree).toEqual({
          branch: "board/t3-190",
          baseRefName: "main",
          path: null,
          status: "branch-only",
          attempts: 1,
          lastError: null,
          reclaimBlockedReason: null,
        });

        const failure = yield* decideFail(
          record,
          makeReadModel(
            makeBoard({
              parent: {
                stage: "building",
                worktree: {
                  branch: "board/t3-190",
                  baseRefName: "main",
                  path: "/tmp/wt",
                  status: "ready",
                  attempts: 1,
                  lastError: null,
                  reclaimBlockedReason: null,
                },
              },
            }),
          ),
        );
        assert.include(String(failure), "only while no live branch exists");

        // A second-round split: the old branch was deleted at
        // Done, the slice reads `reclaimed`, and a fresh record is admitted.
        const secondRound = yield* decideEvents(
          record,
          makeReadModel(
            makeBoard({
              parent: {
                stage: "building",
                worktree: {
                  branch: "board/t3-190",
                  baseRefName: "main",
                  path: null,
                  status: "reclaimed",
                  attempts: 1,
                  lastError: null,
                  reclaimBlockedReason: null,
                },
              },
            }),
          ),
        );
        const secondEvent = secondRound[0]!;
        assert.ok(secondEvent.type === "board.card-integration-branch-recorded");
        expect(secondEvent.payload.card.worktree?.status).toBe("branch-only");
      }),
    );

    it.effect("re-provisions from branch-only with attempts restarting at 1", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          {
            type: "board.card.provision-worktree",
            commandId: CommandId.make("cmd-provision"),
            cardId: parentId,
            branch: "board/t3-190",
            baseRefName: "main",
            createdAt: NOW,
          },
          makeReadModel(
            makeBoard({
              parent: {
                stage: "review",
                placedWorkerId: "local",
                worktree: {
                  branch: "board/t3-190",
                  baseRefName: "main",
                  path: null,
                  status: "branch-only",
                  attempts: 1,
                  lastError: null,
                  reclaimBlockedReason: null,
                },
              },
            }),
          ),
        );
        const event = events[0]!;
        assert.ok(event.type === "board.card-worktree-provisioning");
        expect(event.payload.card.worktree?.status).toBe("provisioning");
        expect(event.payload.card.worktree?.attempts).toBe(1);
      }),
    );
  },
);

// ── Child create: the drill-in's create preset ─────────────────

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "sub-board child create (t3o-25)",
  (it) => {
    const createCommand = (input?: {
      readonly stage?: string;
      readonly parentCardId?: string;
      readonly dependsOn?: ReadonlyArray<string>;
      readonly projectId?: string;
    }): BoardCommand => ({
      type: "board.card.create",
      commandId: CommandId.make("cmd-create-child"),
      cardId: BoardCardId.make("card-new-child"),
      projectId: ProjectId.make(input?.projectId ?? String(projectId)),
      title: "Hand-made child",
      stage: BoardStageId.make(input?.stage ?? "ready"),
      orderKey: "m",
      ...(input?.parentCardId === undefined
        ? {}
        : { parentCardId: BoardCardId.make(input.parentCardId) }),
      ...(input?.dependsOn === undefined
        ? {}
        : { dependsOn: input.dependsOn.map((id) => BoardCardId.make(id)) }),
      createdAt: NOW,
    });

    it.effect("creates a child carrying its parent, exactly as a materialised one does", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          createCommand({ parentCardId: "card-parent" }),
          makeReadModel(makeBoard()),
        );
        const event = events[0]!;
        assert.ok(event.type === "board.card-created");
        expect(event.payload.parentCardId).toBe(parentId);
        expect(event.payload.sourcePlanId).toBeUndefined();
        expect(event.payload.stage).toBe(BOARD_SEED_STAGE_IDS.ready);
      }),
    );

    it.effect("accepts a sibling dependency", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          createCommand({ parentCardId: "card-parent", dependsOn: ["card-sibling"] }),
          makeReadModel(makeBoard({ extraCards: [makeChild("card-sibling", "ready")] })),
        );
        const event = events[0]!;
        assert.ok(event.type === "board.card-created");
        expect(event.payload.dependsOn).toEqual([BoardCardId.make("card-sibling")]);
      }),
    );

    it.effect("creates a split child before the materialisation floor (T3O-53)", () =>
      Effect.gen(function* () {
        // A parent that already split is a fully planned (own-branch) group.
        const events = yield* decideEvents(
          createCommand({ parentCardId: "card-parent", stage: "planning" }),
          makeReadModel(makeBoard({ extraCards: [makeChild("card-child", "ready")] })),
        );
        assert.ok(events[0]?.type === "board.card-created");
        expect(events[0].payload.stage).toBe("planning");
      }),
    );

    it.effect("lets an ordinary group hold a child in any stage (T3O-27)", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          createCommand({ parentCardId: "card-parent", stage: "backlog" }),
          makeReadModel(makeBoard()),
        );
        assert.ok(events[0]?.type === "board.card-created");
        // The parent became a group in the same decision.
        const converted = events.find(
          (event) => event.type === "board.card-updated" && event.payload.cardId === parentId,
        );
        assert.ok(converted?.type === "board.card-updated");
        expect(converted.payload.card.group?.target).toBe("inherit");
      }),
    );

    it.effect("accepts a dependency across groups (T3O-27)", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          createCommand({ parentCardId: "card-parent", dependsOn: ["card-top"] }),
          makeReadModel(
            makeBoard({ extraCards: [makeCard({ id: "card-top", key: "T3-1", stage: "ready" })] }),
          ),
        );
        assert.ok(events[0]?.type === "board.card-created");
      }),
    );

    it.effect("refuses a missing or archived parent", () =>
      Effect.gen(function* () {
        const missing = yield* decideFail(
          createCommand({ parentCardId: "card-ghost" }),
          makeReadModel(makeBoard()),
        );
        assert.include(String(missing), "does not exist or is archived");

        const archived = yield* decideFail(
          createCommand({ parentCardId: "card-parent" }),
          makeReadModel(makeBoard({ parent: { archivedAt: NOW } })),
        );
        assert.include(String(archived), "does not exist or is archived");
      }),
    );

    it.effect("lets a group span projects (T3O-27)", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          createCommand({ parentCardId: "card-parent" }),
          makeReadModel(makeBoard({ parent: { projectId: ProjectId.make("project-2") } })),
        );
        assert.ok(events[0]?.type === "board.card-created");
      }),
    );

    it.effect("nests — a child of a child (T3O-27)", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          createCommand({ parentCardId: "card-child" }),
          makeReadModel(makeBoard({ extraCards: [makeChild("card-child", "ready")] })),
        );
        const created = events[0]!;
        assert.ok(created.type === "board.card-created");
        expect(created.payload.parentCardId).toBe(BoardCardId.make("card-child"));
      }),
    );

    it.effect("refuses a started leaf as a parent (T3O-27)", () =>
      Effect.gen(function* () {
        const failure = yield* decideFail(
          createCommand({ parentCardId: "card-child" }),
          makeReadModel(makeBoard({ extraCards: [makeChild("card-child", "building")] })),
        );
        assert.include(String(failure), "cannot become a group");
      }),
    );

    it.effect("still creates a plain top-level card when no parent is preset", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(createCommand(), makeReadModel(makeBoard()));
        const event = events[0]!;
        assert.ok(event.type === "board.card-created");
        expect(event.payload.parentCardId).toBeUndefined();
      }),
    );
  },
);

// ── Dependency scope: dependencies cross groups ──

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "dependency scope (T3O-10)",
  (it) => {
    const update = (
      cardId: string,
      fields: {
        readonly dependsOn?: ReadonlyArray<string>;
        readonly addDependsOn?: ReadonlyArray<string>;
        readonly removeDependsOn?: ReadonlyArray<string>;
      },
    ): BoardCommand => ({
      type: "board.card.update",
      commandId: CommandId.make(`cmd-update-${cardId}`),
      cardId: BoardCardId.make(cardId),
      ...(fields.dependsOn === undefined
        ? {}
        : { dependsOn: fields.dependsOn.map((id) => BoardCardId.make(id)) }),
      ...(fields.addDependsOn === undefined
        ? {}
        : { addDependsOn: fields.addDependsOn.map((id) => BoardCardId.make(id)) }),
      ...(fields.removeDependsOn === undefined
        ? {}
        : { removeDependsOn: fields.removeDependsOn.map((id) => BoardCardId.make(id)) }),
      createdAt: NOW,
    });

    const createTopLevel = (dependsOn: ReadonlyArray<string>): BoardCommand => ({
      type: "board.card.create",
      commandId: CommandId.make("cmd-create-top"),
      cardId: BoardCardId.make("card-new-top"),
      projectId,
      title: "Unrelated work",
      stage: BoardStageId.make("backlog"),
      orderKey: "m",
      dependsOn: dependsOn.map((id) => BoardCardId.make(id)),
      createdAt: NOW,
    });

    // The default parent T3-190 with child T3-2, a sibling T3-3, and two
    // unrelated top-level cards T3-7 and T3-8.
    const board = (overrides?: { readonly top?: Partial<Parameters<typeof makeCard>[0]> }) =>
      makeBoard({
        extraCards: [
          makeChild("card-child-2", "ready", { key: "T3-2" }),
          makeChild("card-child-3", "ready", { key: "T3-3" }),
          makeCard({ id: "card-top-7", key: "T3-7", ...overrides?.top }),
          makeCard({ id: "card-top-8", key: "T3-8" }),
        ],
      });

    it.effect("lets a new top-level card depend on another group's child (T3O-27)", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          createTopLevel(["card-child-2"]),
          makeReadModel(board()),
        );
        assert.ok(events[0]?.type === "board.card-created");
      }),
    );

    it.effect("lets a new top-level card depend on the parent and on other top-level cards", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          createTopLevel(["card-parent", "card-top-8"]),
          makeReadModel(board()),
        );
        const event = events[0]!;
        assert.ok(event.type === "board.card-created");
        expect(event.payload.dependsOn).toEqual([parentId, BoardCardId.make("card-top-8")]);
      }),
    );

    it.effect("lets a top-level card add another group's child, whole-set or incremental", () =>
      Effect.gen(function* () {
        const whole = yield* decideEvents(
          update("card-top-7", { dependsOn: ["card-top-8", "card-child-2"] }),
          makeReadModel(board()),
        );
        assert.ok(whole[0]?.type === "board.card-updated");
        const added = yield* decideEvents(
          update("card-top-7", { addDependsOn: ["card-child-3"] }),
          makeReadModel(board()),
        );
        assert.ok(added[0]?.type === "board.card-updated");
      }),
    );

    it.effect("lets a top-level card switch a dependency from the child to its parent", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          update("card-top-7", { addDependsOn: ["card-parent"] }),
          makeReadModel(board()),
        );
        const event = events[0]!;
        assert.ok(event.type === "board.card-updated");
        expect(event.payload.card.dependsOn).toEqual([parentId]);
      }),
    );

    it.effect("lets a child depend outside its group, but never on its own group", () =>
      Effect.gen(function* () {
        const outside = yield* decideEvents(
          update("card-child-2", { addDependsOn: ["card-top-7"] }),
          makeReadModel(board()),
        );
        assert.ok(outside[0]?.type === "board.card-updated");
        const ancestor = yield* decideFail(
          update("card-child-2", { addDependsOn: ["card-parent"] }),
          makeReadModel(board()),
        );
        assert.include(String(ancestor), "a card inside a group finishes before its group does");
      }),
    );

    it.effect("lets a child depend on its sibling", () =>
      Effect.gen(function* () {
        const events = yield* decideEvents(
          update("card-child-2", { addDependsOn: ["card-child-3"] }),
          makeReadModel(board()),
        );
        const event = events[0]!;
        assert.ok(event.type === "board.card-updated");
        expect(event.payload.card.dependsOn).toEqual([BoardCardId.make("card-child-3")]);
      }),
    );

    it.effect("keeps an edge made before the rule editable and removable", () =>
      Effect.gen(function* () {
        const legacy = board({ top: { dependsOn: [BoardCardId.make("card-child-2")] } });

        const resaved = yield* decideEvents(
          update("card-top-7", { dependsOn: ["card-child-2", "card-top-8"] }),
          makeReadModel(legacy),
        );
        const resavedEvent = resaved[0]!;
        assert.ok(resavedEvent.type === "board.card-updated");
        expect(resavedEvent.payload.card.dependsOn).toEqual([
          BoardCardId.make("card-child-2"),
          BoardCardId.make("card-top-8"),
        ]);

        const removed = yield* decideEvents(
          update("card-top-7", { removeDependsOn: ["card-child-2"] }),
          makeReadModel(legacy),
        );
        const removedEvent = removed[0]!;
        assert.ok(removedEvent.type === "board.card-updated");
        expect(removedEvent.payload.card.dependsOn).toEqual([]);
      }),
    );
  },
);

describe("resolveBoardPlanTarget (T3O-156)", () => {
  const p1 = boardPlanId(parentId, "p1");
  const p2 = boardPlanId(parentId, "p2");
  const childId = BoardCardId.make("card-child");
  const parentPlans = [
    makePlan({ cardId: parentId, key: "p1", ordinal: 0 }),
    makePlan({ cardId: parentId, key: "p2", ordinal: 1 }),
  ];
  const copy = makePlan({ cardId: childId, key: "p1", ordinal: 0 });
  const board = (input: {
    readonly stage?: string;
    readonly child?: Partial<Parameters<typeof makeCard>[0]> | null;
    readonly childPlans?: ReadonlyArray<BoardPlan>;
    readonly extraCards?: ReadonlyArray<BoardCard>;
    readonly step?: Partial<NonNullable<BoardState["stepStates"]>[number]> & {
      readonly stepId: string;
    };
    readonly stages?: BoardState["stages"];
  }): BoardState => ({
    ...makeBoard({
      extraCards: [
        ...(input.child === null
          ? []
          : [makeChild("card-child", input.stage ?? "ready", input.child)]),
        ...(input.extraCards ?? []),
      ],
      plans: [...parentPlans, ...(input.childPlans ?? [copy])],
      ...(input.stages === undefined ? {} : { stages: input.stages }),
    }),
    ...(input.step === undefined
      ? {}
      : { stepStates: [liveStep({ cardId: childId, ...input.step })] }),
  });
  const kind = (state: BoardState, planId = p1) =>
    resolveBoardPlanTarget(state, parentId, planId)?.kind ?? null;

  it("resolves an unsplit plan to itself", () => {
    expect(kind(board({ child: null }))).toBe("own");
  });

  it("resolves a planned child in Ready, or building, to its plan", () => {
    const target = resolveBoardPlanTarget(board({}), parentId, p1);
    expect(target?.kind).toBe("plan");
    expect(target?.kind === "plan" ? target.childPlan.planId : null).toBe(copy.planId);
    expect(
      kind(board({ stage: "building", step: { stepId: "building", status: "running" } })),
    ).toBe("plan");
  });

  it("refuses once the build step succeeded, but not on a leftover planning step", () => {
    expect(
      kind(board({ stage: "building", step: { stepId: "building", status: "succeeded" } })),
    ).toBe("refused");
    expect(
      kind(board({ stage: "building", step: { stepId: "planning", status: "succeeded" } })),
    ).toBe("plan");
  });

  it("refuses once the child is past the build stage", () => {
    for (const stage of ["review", "merge", "done"]) {
      expect(kind(board({ stage }))).toBe("refused");
    }
  });

  it("treats an archived child as gone", () => {
    expect(kind(board({ child: { archivedAt: NOW } }))).toBe("own");
  });

  it("resolves a brief-only child with no plans to its brief", () => {
    expect(kind(board({ childPlans: [] }))).toBe("brief");
  });

  it("resolves to the child's single plan whatever its id", () => {
    const own = { ...makePlan({ cardId: childId, key: "self", ordinal: 0 }) };
    const target = resolveBoardPlanTarget(board({ childPlans: [own] }), parentId, p1);
    expect(target?.kind === "plan" ? target.childPlan.planId : null).toBe(own.planId);
  });

  it("refuses a child that split again or holds several plans", () => {
    const grandchild = makeCard({ id: "card-grand", stage: "ready", parentCardId: childId });
    expect(kind(board({ extraCards: [grandchild] }))).toBe("refused");
    const several = [
      makePlan({ cardId: childId, key: "a", ordinal: 0 }),
      makePlan({ cardId: childId, key: "b", ordinal: 1 }),
    ];
    expect(kind(board({ childPlans: several }))).toBe("refused");
  });

  it("leaves sibling plans alone", () => {
    expect(kind(board({}), p2)).toBe("own");
  });

  it("allows the edit when the stage order has no build-role stage", () => {
    const stages = BOARD_SEED_STAGES.filter((stage) => stage.stageId !== "building");
    expect(kind(board({ stage: "review", stages }))).toBe("plan");
  });

  it("notifies only a running plan or build step", () => {
    const child = (state: BoardState) => state.cards.find((card) => card.id === childId)!;
    const threadId = "thread-child" as never;
    const running = board({
      stage: "building",
      step: { stepId: "building", status: "running", threadId },
    });
    expect(boardPlanChangeNotifies(running, child(running))).toBe(true);
    const parked = board({
      stage: "building",
      step: { stepId: "building", status: "awaiting-input", threadId },
    });
    expect(boardPlanChangeNotifies(parked, child(parked))).toBe(false);
    const threadless = board({
      stage: "building",
      step: { stepId: "building", status: "running" },
    });
    expect(boardPlanChangeNotifies(threadless, child(threadless))).toBe(false);
  });
});
