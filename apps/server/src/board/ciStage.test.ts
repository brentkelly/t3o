// @effect-diagnostics nodeBuiltinImport:off
/**
 * The CI stage through the reactor with a scripted runner: pass moves on,
 * failure gets a fix agent or a human, restart re-runs, Stop on failure = No
 * runs every step, Skip CI moves the card. Projects without CI are unchanged.
 */
import {
  BOARD_LOCAL_WORKER_ID,
  BOARD_SEED_LABEL_IDS,
  BOARD_SEED_STAGES,
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  BoardStageId,
  EnvironmentId,
  boardCiFixStepId,
  resolveT3oProjectFile,
  withBoardProjectConfigVersion,
  boardCiAgentStepId,
  boardCardStepState,
  ThreadId,
  type BoardCiStep,
  type BoardCard,
  type BoardCiPassStep,
  type BoardCiStepDefinition,
  type BoardCiStepResult,
  type BoardEvent,
  type BoardState,
  type BoardCommand,
} from "@t3tools/contracts";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import {
  BoardCiRunner,
  type BoardCiRunRequest,
  type BoardCiRunnerShape,
  type BoardCiRunResult,
} from "./ci/BoardCiRunner.ts";
import { BoardDiskSpace } from "./ci/diskSpace.ts";
import { layerTest } from "../config.ts";
import {
  NOW,
  buildingCard,
  cardArchived,
  cardDeleted,
  movedToBuilding,
  stepCompleted,
  cardMoved,
  cardStage,
  codexStep,
  makeBoardCard,
  otherProjectId,
  projectId,
  readyWorktree,
  settingsWith,
  stepStatus,
  withGovernor,
  type Harness,
  type HarnessCommand,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";
import { makeFakeCapacity, roomForCards } from "./capacity/capacityClient.testkit.ts";

const { ci, review, merge } = BOARD_SEED_STAGE_IDS;
const STEPS: ReadonlyArray<BoardCiStepDefinition> = [
  { name: "Lint", command: "vp lint", timeoutMinutes: 30 },
  { name: "Test", command: "vp test", timeoutMinutes: 30 },
];

const ciFile = (extra: Record<string, unknown> = {}) => ({
  stages: { settings: { ci: { steps: STEPS, ...extra } } },
});

const configFrom = (raw: unknown) => {
  const resolved = resolveT3oProjectFile({
    raw,
    board: { cards: [], stages: BOARD_SEED_STAGES, nextCardNumberByProject: {} },
    projectId,
    now: NOW,
  });
  return {
    resolved,
    config: withBoardProjectConfigVersion({
      ...resolved.delta,
      dismissedImportSha: null,
      lastChangedBy: null,
    }),
  };
};

const ciConfig = (extra: Record<string, unknown> = {}) => configFrom(ciFile(extra)).config;

/** `drop` is a worker connection closing mid-run: the stream is interrupted
    under a pass nobody cancelled. */
type Script =
  | Extract<BoardCiRunResult, { result: "unavailable" }>
  | (Omit<Extract<BoardCiRunResult, { result: "passed" | "failed" }>, "ranAll"> & {
      /** More failing steps (request indexes) when the pass runs every step. */
      readonly alsoFailed?: ReadonlyArray<number>;
      /** Force `ranAll`, as an older worker that sends none reads (false). */
      readonly ranAll?: boolean;
      /** A step's reported failures, by request index (T3O-126). */
      readonly results?: Readonly<Record<number, BoardCiStepResult>>;
      /** Steps that passed over flaky tests, by request index. */
      readonly flaky?: Readonly<Record<number, NonNullable<BoardCiPassStep["flaky"]>>>;
      /** T3o (T3O-129): tests each step deferred to the nightly, by request index. */
      readonly deferred?: Readonly<Record<number, NonNullable<BoardCiPassStep["deferred"]>>>;
    })
  | "hang"
  | "drop";

/** A runner that plays back one script per pass, reporting each step it
    "runs" the way the real one does, and counts its calls. With
    `stopOnFailure: false` it runs every step, as the real one does. */
const scriptedRunner = (scripts: ReadonlyArray<Script>) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    const requests = yield* Ref.make<ReadonlyArray<BoardCiRunRequest>>([]);
    const runner: BoardCiRunnerShape = {
      run: (request, emit) =>
        Effect.gen(function* () {
          const call = yield* Ref.getAndUpdate(calls, (n) => n + 1);
          yield* Ref.update(requests, (all) => [...all, request]);
          const script = scripts[call] ?? { result: "passed", failedIndex: null };
          if (script === "hang") return yield* Effect.never;
          if (script === "drop") return yield* Effect.interrupt;
          if (script.result === "unavailable") return script;
          const runsAll = request.stopOnFailure === false && script.ranAll !== false;
          const failing = new Set([
            ...(script.failedIndex === null ? [] : [script.failedIndex]),
            ...(script.alsoFailed ?? []),
          ]);
          const last = runsAll
            ? request.steps.length - 1
            : (script.failedIndex ?? request.steps.length - 1);
          for (const [index, step] of request.steps.entries()) {
            if (index > last) break;
            const failed = failing.has(index);
            yield* emit({
              index,
              step: {
                ...step,
                status: failed ? "failed" : "passed",
                startedAt: NOW,
                finishedAt: NOW,
                exitCode: failed ? 1 : 0,
                tail: failed ? "error: it broke" : "",
                ...(failed && script.result === "failed" && script.headline !== undefined
                  ? { headline: script.headline }
                  : {}),
                ...(script.results?.[index] === undefined ? {} : { result: script.results[index] }),
                ...(!failed && script.flaky?.[index] !== undefined
                  ? { flaky: script.flaky[index] }
                  : {}),
                ...(script.deferred?.[index] === undefined
                  ? {}
                  : { deferred: script.deferred[index] }),
              },
            });
          }
          const {
            alsoFailed: _alsoFailed,
            results: _results,
            flaky: _flaky,
            deferred: _deferred,
            ...result
          } = script;
          return {
            ...result,
            ranAll: script.ranAll ?? (runsAll || last === request.steps.length - 1),
          };
        }),
    };
    return { runner, calls: Ref.get(calls), requests: Ref.get(requests) };
  });

const card = (id: string, stage: string, extra: Partial<BoardCard> = {}): BoardCard => ({
  ...makeBoardCard({ id, stage, orderKey: "m", worktree: readyWorktree(id) }),
  ...extra,
});

const boardWith = (cards: ReadonlyArray<BoardCard>, config = ciConfig()): BoardState => ({
  cards,
  stages: BOARD_SEED_STAGES,
  nextCardNumberByProject: {},
  projectStageConfigs: { [projectId]: config },
});

/** What the projection does with the move before the reactor hears it. */
const enterCi = (h: Harness, moved: BoardCard, sequence: number) =>
  Effect.gen(function* () {
    // Boot reconcile first, so it finds the card where the fixture put it.
    yield* h.reactor.drain;
    const inCi = { ...moved, stage: ci };
    yield* Ref.update(h.model, (model) => ({
      ...model,
      board: {
        ...model.board!,
        cards: model.board!.cards.map((existing) => (existing.id === moved.id ? inCi : existing)),
      },
    }));
    yield* h.pumpDomain(cardMoved(inCi, review, ci, sequence));
  });

/** Enter CI and let every pass that follows run to its end. */
const enterCiAndRun = (h: Harness, moved: BoardCard, sequence: number) =>
  enterCi(h, moved, sequence).pipe(Effect.andThen(h.reactor.drainCi));

const fixCompleted = (
  cardId: BoardCardId,
  stepId: string,
  payload: unknown,
  sequence: number,
): HarnessEvent =>
  ({
    type: "board.card-step-completed",
    sequence,
    payload: {
      cardId,
      completion: {
        cardId,
        stepId,
        outcome: "succeeded",
        summary: "fix report",
        payload: JSON.stringify(payload),
        threadId: null,
        completedAt: NOW,
      },
    },
  }) as unknown as HarnessEvent;

const ciRecords = (decided: ReadonlyArray<HarnessEvent>) =>
  decided.filter(
    (event): event is Extract<BoardEvent, { type: "board.card-ci-recorded" }> =>
      event.type === "board.card-ci-recorded",
  );

const settings = settingsWith({ building: [codexStep], globalMaxConcurrent: 3 });

const live = (h: Harness, id: BoardCardId) =>
  h.board.pipe(Effect.map((board) => board.cards.find((candidate) => candidate.id === id)!));

it.effect("a pass runs no agent and moves the card to Ready for merge", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("pass", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual(yield* calls, 1);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        const moved = yield* live(h, subject.id);
        assert.isNull(moved.ci);
        assert.isNull(stepStatus(yield* h.board, subject.id));
        const records = ciRecords(yield* h.decided);
        assert.deepStrictEqual(
          records.map((record) => record.payload.action.kind),
          ["start-pass", "step", "step", "finish-pass"],
        );
        assert.strictEqual(records.at(-1)!.payload.activity?.ciOutcome, "passed");
        const spawned = (yield* h.commands).filter((command) => command.type === "thread.spawn");
        assert.lengthOf(spawned, 0);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

const lintHeadline = {
  what: "Test → lint",
  why: "No files matching the pattern",
  machine: false,
  logLine: 7,
  logOffset: 210,
  source: "pattern" as const,
};

const libraryHeadline = {
  what: "Test",
  why: "Missing system library: libnspr4.so",
  machine: true,
  logLine: 3,
  logOffset: 90,
  source: "machine" as const,
  hint: "Install the package that provides libnspr4.so.",
};

it.effect("T3O-61 (Z5-307): a machine failure holds the card and starts no fix agent", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([
      { result: "failed", failedIndex: 1, exitCode: 127, headline: libraryHeadline },
    ]);
    const subject = card("machine", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual(yield* calls, 1);
        const held = yield* live(h, subject.id);
        assert.strictEqual(held.stage, ci);
        assert.strictEqual(held.ci?.phase, "held");
        assert.strictEqual(held.ci?.machine, true);
        assert.strictEqual(held.ci?.fixAttempts, 0);
        assert.strictEqual(held.ciRoundTrips, 0);
        assert.deepStrictEqual(held.ci?.headline, libraryHeadline);
        assert.match(
          held.ci?.stopReason ?? "",
          /^Machine problem on .+: Missing system library: libnspr4\.so\. Install the package that provides libnspr4\.so\. Then Retry CI\.$/,
        );
        const commands = yield* h.commands;
        assert.isFalse(commands.some((command) => command.type === "board.card.select-step"));
        const actions = ciRecords(yield* h.decided).map((record) => record.payload.action);
        assert.isFalse(actions.some((action) => action.kind === "begin-fix"));
        assert.isFalse(
          actions.some((action) => action.kind === "finish-pass" && action.result === "failed"),
        );
        assert.isTrue(
          commands.some(
            (command) =>
              command.type === "board.card.record-note" &&
              JSON.stringify(command).includes("Machine problem on"),
          ),
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("T3O-61: a code failure's fix agent is told what failed and why first", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([
      { result: "failed", failedIndex: 1, exitCode: 1, headline: lintHeadline },
    ]);
    const subject = card("code", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const fixing = yield* live(h, subject.id);
        assert.strictEqual(fixing.ci?.phase, "fixing");
        assert.deepStrictEqual(fixing.ci?.headline, lintHeadline);
        const select = (yield* h.commands).find(
          (command) => command.type === "board.card.select-step",
        );
        if (select?.type !== "board.card.select-step") return assert.fail("no fix step");
        assert.include(
          select.prompt,
          "What failed: Test → lint: No files matching the pattern (log line 7)",
        );
        assert.isBelow(
          select.prompt.indexOf("What failed:"),
          select.prompt.indexOf("The last lines of its output:"),
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a failure gets a fix agent; its fix re-runs every step from the top", () =>
  Effect.gen(function* () {
    const { runner, calls, requests } = yield* scriptedRunner([
      { result: "failed", failedIndex: 1 },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card("fix", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const fixing = yield* live(h, subject.id);
        assert.strictEqual(fixing.stage, ci);
        assert.strictEqual(fixing.ci?.phase, "fixing");
        assert.strictEqual(fixing.ci?.fixAttempts, 1);
        const fixStep = boardCiFixStepId(1, 1);
        const state = stepStatus(yield* h.board, subject.id);
        assert.isNotNull(state);
        const select = (yield* h.commands).find(
          (command) => command.type === "board.card.select-step",
        );
        assert.isDefined(select);
        if (select?.type !== "board.card.select-step") return;
        assert.strictEqual(select.stepId, fixStep);
        assert.strictEqual(select.stepLabel, "CI fix 1 of 5");
        assert.strictEqual(fixing.ci?.fixIssues, 1);
        // Stop on failure is Yes by default: the runner is told nothing.
        assert.isUndefined((yield* requests)[0]?.stopOnFailure);
        assert.isUndefined(fixing.ci?.continueOnFailure);
        assert.strictEqual(select.mode, "build");
        assert.isFalse(select.humanInLoop);
        assert.include(select.prompt, 'CI step "Test" failed');

        yield* h.pumpDomain(
          fixCompleted(subject.id, fixStep, { verdict: "fixed", finding: "Fixed lint" }, 2),
        );
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 2);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        const settled = ciRecords(yield* h.decided).flatMap((record) => record.payload.settled);
        assert.isTrue(settled.some((entry) => entry.outcome === "fixed-in-place"));
        assert.isTrue(settled.some((entry) => entry.outcome === "passed"));
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a fix agent's cannot-fix stops the card for a human, never back to review", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "failed", failedIndex: 0 }]);
    const subject = card("back", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const runId = (yield* live(h, subject.id)).ci!.runId;
        yield* h.pumpDomain(
          fixCompleted(
            subject.id,
            boardCiFixStepId(1, 1),
            {
              verdict: "cannot-fix",
              finding: "The migration needs a database this worktree doesn't have.",
              issues: [{ id: "s0", status: "cannot-fix" }],
            },
            2,
          ),
        );
        const stopped = yield* live(h, subject.id);
        assert.strictEqual(stopped.stage, ci);
        assert.strictEqual(stopped.ci?.phase, "stopped");
        assert.strictEqual(
          stopped.ci?.stopReason,
          "The fix agent couldn't fix Lint: The migration needs a database this worktree doesn't have.",
        );
        assert.isNull(stopped.ciLastOutcome);
        const stop = ciRecords(yield* h.decided).at(-1)!;
        assert.strictEqual(stop.payload.activity?.kind, "card-ci-stopped");
        const settledStop = stop.payload.settled.find((entry) => entry.runId === runId);
        assert.strictEqual(settledStop?.outcome, "stopped");
        assert.isDefined(settledStop?.fixThreadId);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);
it.effect("with no fixes allowed, a failure stops for a human and runs no agent", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "failed", failedIndex: 1 }]);
    const subject = card("capped", review);
    const board = boardWith([subject], ciConfig({ maxFixAttempts: 0 }));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const stopped = yield* live(h, subject.id);
        assert.strictEqual(stopped.stage, ci);
        assert.strictEqual(stopped.ci?.phase, "stopped");
        assert.strictEqual(stopped.ci?.stopReason, "CI failed: Test.");
        assert.isNull(stopped.ciLastOutcome);
        const spawned = (yield* h.commands).filter((command) => command.type === "thread.spawn");
        assert.lengthOf(spawned, 0);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);
it.effect("the board's own advance carries a card into CI", () =>
  Effect.gen(function* () {
    // A project stage between review and CI that auto-advances: finishing it
    // is the board's move into CI, as a stale-base return re-entering review
    // and converging would be.
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const raw = {
      stages: {
        add: [
          {
            id: "qa",
            label: "QA",
            after: "review",
            autoExecute: true,
            autoAdvance: true,
            prompt: "QA it.",
          },
        ],
        settings: { ci: { steps: STEPS } },
      },
    };
    const { resolved, config } = configFrom(raw);
    const qa = resolved.createStages[0]!.stageId;
    const subject = card("qa", qa);
    yield* withGovernor(
      {
        board: {
          cards: [subject],
          stages: [...BOARD_SEED_STAGES, ...resolved.createStages],
          nextCardNumberByProject: {},
          projectStageConfigs: { [projectId]: config },
        },
        settings,
      },
      (h) =>
        Effect.gen(function* () {
          yield* h.pumpDomain(cardMoved(subject, review, qa, 1));
          yield* h.pumpDomain(fixCompleted(subject.id, String(qa), {}, 2));
          assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
          // The move is the pipeline's, so CI's human rules let it through.
          const move = (yield* h.commands).find(
            (command) => command.type === "board.card.pipeline-move",
          );
          assert.isDefined(move);
          assert.strictEqual(yield* calls, 0);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a project without CI moves review → merge exactly as before", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([]);
    const subject = { ...card("plain", review), projectId: otherProjectId };
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        const board = yield* h.board;
        assert.isNull((yield* Effect.succeed(board)).projectStageConfigs?.[otherProjectId] ?? null);
        yield* h.pumpDomain(cardMoved({ ...subject, stage: merge }, review, merge, 1));
        assert.strictEqual(yield* calls, 0);
        assert.lengthOf(ciRecords(yield* h.decided), 0);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart marks the cut-off pass interrupted and runs again from the top", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("restart", ci, {
      ci: {
        runId: "ci-before-restart",
        entry: 1,
        fixAttempts: 0,
        maxFixAttempts: 2,
        phase: "running",
        steps: STEPS.map((step, index) => ({
          name: step.name,
          status: index === 0 ? ("passed" as const) : ("running" as const),
          startedAt: NOW,
          finishedAt: index === 0 ? NOW : null,
        })),
      },
    });
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 1);
        const settled = ciRecords(yield* h.decided).flatMap((record) => record.payload.settled);
        assert.deepInclude(settled, {
          runId: "ci-before-restart",
          outcome: "interrupted",
          finishedAt: settled.find((entry) => entry.runId === "ci-before-restart")!.finishedAt!,
        });
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart leaves a parked card's pass for the lift, which runs it", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("parked", ci, {
      suspension: { kind: "later", at: NOW, until: null, resumeStep: false },
      ci: {
        runId: "ci-parked",
        entry: 1,
        fixAttempts: 0,
        maxFixAttempts: 2,
        phase: "running",
        steps: STEPS.map((step) => ({
          name: step.name,
          status: "running" as const,
          startedAt: NOW,
          finishedAt: null,
        })),
      },
    });
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 0);
        const { suspension: _lifted, ...promoted } = yield* live(h, subject.id);
        yield* Ref.update(h.model, (current) => ({
          ...current,
          board: {
            ...current.board!,
            cards: current.board!.cards.map((entry) =>
              entry.id === subject.id ? promoted : entry,
            ),
          },
        }));
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 2,
          payload: {
            cardId: subject.id,
            card: promoted,
            suspensionChange: { kind: "later", change: "promoted", since: NOW },
          },
        } as unknown as HarnessEvent);
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 1);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart leaves a held pass held for a human", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("held", ci, {
      ci: {
        runId: "ci-held",
        entry: 1,
        fixAttempts: 0,
        maxFixAttempts: 2,
        phase: "held",
        steps: STEPS.map((step) => ({
          name: step.name,
          status: "cancelled" as const,
          startedAt: null,
          finishedAt: null,
        })),
      },
    });
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 0);
        const held = yield* live(h, subject.id);
        assert.strictEqual(held.stage, ci);
        assert.strictEqual(held.ci?.phase, "held");
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("Skip CI stops the pass, records who skipped it, and moves the card on", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang"]);
    const subject = card("skip", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "queued");
        const result = yield* h.reactor.skipCi(subject.id, () => Effect.void);
        assert.deepStrictEqual(result, { outcome: "skipped", toStage: merge });
        yield* h.reactor.drain;
        const skipped = yield* live(h, subject.id);
        assert.strictEqual(skipped.stage, merge);
        assert.deepStrictEqual(skipped.ciLastOutcome, { kind: "skipped", actor: "You" });
        const records = ciRecords(yield* h.decided);
        assert.isTrue(
          records.some((record) =>
            record.payload.settled.some((entry) => entry.outcome === "skipped"),
          ),
        );
        // Skipped, not also cancelled: the pass was stopped quietly first.
        assert.isFalse(
          records.some((record) =>
            record.payload.settled.some((entry) => entry.outcome === "cancelled"),
          ),
        );
        assert.deepStrictEqual(yield* h.reactor.skipCi(subject.id, () => Effect.void), {
          outcome: "not-in-ci",
        });
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("dragging a card back out of CI cancels its pass", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang"]);
    const subject = card("dragged", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* Ref.update(h.model, (model) => ({
          ...model,
          board: {
            ...model.board!,
            cards: model.board!.cards.map((existing) =>
              existing.id === subject.id ? { ...existing, stage: review, ci: null } : existing,
            ),
          },
        }));
        yield* h.pumpDomain(
          cardMoved({ ...subject, stage: BoardStageId.make(review) }, ci, review, 2),
        );
        // The pass fiber is stopped; the move's own decision
        // settles the row (ciProjection.test.ts).
        yield* h.reactor.drainCi;
        assert.isNull((yield* live(h, subject.id)).ci);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a queued pass starts when an agent step frees its worker's room (T3O-86)", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const blocker = buildingCard("blocker", "b");
    const subject = card("waiting", review);
    const oneSlot = settingsWith({ building: [codexStep], globalMaxConcurrent: 1 });
    yield* withGovernor(
      { board: boardWith([blocker, subject]), settings: oneSlot, capacityFor: 1 },
      (h) =>
        Effect.gen(function* () {
          yield* h.pumpDomain(movedToBuilding(blocker, 1));
          assert.strictEqual(stepStatus(yield* h.board, blocker.id), "running");
          yield* enterCiAndRun(h, subject, 2);
          assert.strictEqual(yield* calls, 0);
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "queued");

          yield* h.pumpDomain(stepCompleted(blocker.id, "blocked", 3));
          yield* h.reactor.drainCi;
          assert.strictEqual(yield* calls, 1);
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("CI that must re-create its worktree waits for room, then starts by itself", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("recut", review, {
      worktree: { ...readyWorktree("recut"), path: null, status: "reclaimed" },
    });
    const capacity = yield* makeFakeCapacity(roomForCards(1));
    // Another board holds every core on the worker.
    capacity.external.set(BOARD_LOCAL_WORKER_ID, { cpuCores: 3, ramGiB: 0, diskGB: 0 });
    yield* withGovernor({ board: boardWith([subject]), settings, capacity }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual(yield* calls, 0);
        const notes = (yield* h.commands).filter(
          (command) => command.type === "board.card.record-note",
        );
        assert.lengthOf(notes, 1);
        assert.include(JSON.stringify(notes[0]), "waiting for room");
        // CI's own retry waits for it: no hold that the refresh would drop and CI take again.
        assert.deepStrictEqual(capacity.holds, []);
        capacity.external.delete(BOARD_LOCAL_WORKER_ID);
        yield* capacity.publish(BOARD_LOCAL_WORKER_ID);
        // The snapshot's pass runs after up to 2 s of jitter.
        yield* TestClock.adjust(2_000);
        yield* h.reactor.drain;
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 1);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

/** The fixture's card as the projection leaves it after a decision. */
const setCard = (h: Harness, id: BoardCardId, next: BoardCard | null) =>
  Ref.update(h.model, (model) => ({
    ...model,
    board: {
      ...model.board!,
      cards: model.board!.cards.flatMap((existing) =>
        existing.id !== id ? [existing] : next === null ? [] : [next],
      ),
    },
  }));

it.effect("a pass that goes green under a suspension holds the card in CI until the lift", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("suspended-pass", review);
    const harness = yield* Ref.make<Harness | null>(null);
    const suspension = {
      kind: "eliminating",
      at: NOW,
      commitAt: "2099-01-01T00:00:00.000Z",
      resumeStep: false,
    } as const;
    // T3O-159: Eliminate lands while the pass is running, which no step state holds.
    const suspending: BoardCiRunnerShape = {
      run: (request, emit) =>
        Effect.gen(function* () {
          const h = (yield* Ref.get(harness))!;
          yield* setCard(h, subject.id, { ...(yield* live(h, subject.id)), suspension });
          return yield* runner.run(request, emit);
        }),
    };
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* Ref.set(harness, h);
        yield* enterCiAndRun(h, subject, 1);
        const held = yield* live(h, subject.id);
        assert.strictEqual(held.stage, ci);
        assert.strictEqual(held.ci?.phase, "passed");
        assert.isDefined(held.suspension);
        const { suspension: _lifted, ...lifted } = held;
        yield* setCard(h, subject.id, lifted);
        yield* h.pumpDomain({
          type: "board.card-updated",
          sequence: 2,
          payload: {
            cardId: subject.id,
            card: lifted,
            suspensionChange: { kind: "eliminating", change: "undone" },
          },
        } as unknown as HarnessEvent);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, suspending));
  }),
);

it.effect("archiving a card in CI stops its pass and settles the row", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang"]);
    const subject = card("archived-in-ci", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        const runId = (yield* live(h, subject.id)).ci!.runId;
        const archived = { ...(yield* live(h, subject.id)), archivedAt: NOW };
        yield* setCard(h, subject.id, archived);
        yield* h.pumpDomain(cardArchived(archived, 2));
        yield* h.reactor.drainCi;
        const settled = ciRecords(yield* h.decided).flatMap((record) => record.payload.settled);
        assert.isTrue(
          settled.some((entry) => entry.runId === runId && entry.outcome === "cancelled"),
        );
        assert.isNull((yield* live(h, subject.id)).ci);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a queued pass of an archived card never starts", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const blocker = buildingCard("blocker", "b");
    const subject = card("archived-queued", review);
    const oneSlot = settingsWith({ building: [codexStep], globalMaxConcurrent: 1 });
    yield* withGovernor(
      { board: boardWith([blocker, subject]), settings: oneSlot, capacityFor: 1 },
      (h) =>
        Effect.gen(function* () {
          yield* h.pumpDomain(movedToBuilding(blocker, 1));
          yield* enterCi(h, subject, 2);
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "queued");
          const archived = { ...(yield* live(h, subject.id)), archivedAt: NOW };
          yield* setCard(h, subject.id, archived);
          yield* h.pumpDomain(cardArchived(archived, 3));
          yield* h.pumpDomain(stepCompleted(blocker.id, "blocked", 4));
          yield* h.reactor.drainCi;
          assert.strictEqual(yield* calls, 0);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("deleting a card in CI stops its pass", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang"]);
    const subject = card("deleted-in-ci", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        const doomed = yield* live(h, subject.id);
        yield* setCard(h, subject.id, null);
        yield* h.pumpDomain(cardDeleted(doomed, 2, null));
        yield* h.reactor.drainCi;
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("switching CI off moves the project's cards on from CI, auto-merge disarmed", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang"]);
    const subject = card("off", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
        const off = withBoardProjectConfigVersion({ ...ciConfig(), stageSwitches: {} });
        yield* Ref.update(h.model, (model) => ({
          ...model,
          board: { ...model.board!, projectStageConfigs: { [projectId]: off } },
        }));
        yield* h.pumpDomain({
          type: "board.project-stage-config-set",
          sequence: 2,
          payload: {
            projectId,
            config: off,
            upserts: [],
            deletedStageIds: [],
            cause: "ci-enabled",
          },
        } as unknown as HarnessEvent);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        const disarm = (yield* h.commands).find(
          (command) => command.type === "board.card.set-automation",
        );
        assert.deepStrictEqual(
          disarm === undefined
            ? null
            : { autoMerge: (disarm as { autoMerge?: boolean }).autoMerge },
          { autoMerge: false },
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("after the last fix attempt the card stops in CI, and Retry CI starts afresh", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([
      { result: "failed", failedIndex: 1 },
      { result: "failed", failedIndex: 1 },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card("limit", review);
    const board = boardWith([subject], ciConfig({ maxFixAttempts: 1 }));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "fixing");
        yield* h.pumpDomain(
          fixCompleted(subject.id, boardCiFixStepId(1, 1), { verdict: "fixed", finding: "" }, 2),
        );
        yield* h.reactor.drainCi;
        // T3O-126: past the limit an uncounted flaky check runs first; a real failure stops.
        const checking = yield* live(h, subject.id);
        assert.strictEqual(checking.ci?.phase, "fixing");
        assert.strictEqual(checking.ci?.fixTriage, true);
        assert.strictEqual(checking.ci?.fixAttempts, 1);
        yield* h.pumpDomain(
          fixCompleted(
            subject.id,
            boardCiFixStepId(1, 2),
            {
              verdict: "cannot-fix",
              finding: "Test fails alone too",
              issues: [{ id: "s1", status: "cannot-fix" }],
            },
            3,
          ),
        );
        yield* h.reactor.drainCi;
        const stopped = yield* live(h, subject.id);
        assert.strictEqual(stopped.stage, ci);
        assert.strictEqual(stopped.ci?.phase, "stopped");
        assert.strictEqual(
          stopped.ci?.stopReason,
          "The fix agent couldn't fix Test: Test fails alone too.",
        );
        const sentBack = ciRecords(yield* h.decided).filter(
          (record) => record.payload.action.kind === "send-back",
        );
        assert.lengthOf(sentBack, 0);

        // Retry CI starts afresh, with new fix attempts, and this time it passes.
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
        yield* h.reactor.drainCi;
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);
it.effect(
  "send back to review anyway names every failed step and starts the round trips again",
  () =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([
        { result: "failed", failedIndex: 0, alsoFailed: [1] },
      ]);
      const subject = { ...card("anyway", review), ciRoundTrips: 2 };
      const board = boardWith(
        [subject],
        withBoardProjectConfigVersion({
          ...ciConfig({ maxFixAttempts: 0 }),
          ci: { ...ciConfig().ci, stopOnFailure: false },
        }),
      );
      yield* withGovernor({ board, settings }, (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          const stopped = yield* live(h, subject.id);
          assert.strictEqual(stopped.ci?.phase, "stopped");
          assert.strictEqual(stopped.ci?.stopReason, "CI failed: Lint, Test.");
          assert.deepStrictEqual(yield* h.reactor.ciSendBack(subject.id), { outcome: "sent-back" });
          const sent = yield* live(h, subject.id);
          assert.strictEqual(sent.stage, review);
          assert.strictEqual(sent.ciRoundTrips, 0);
          assert.strictEqual(sent.ciLastOutcome?.kind, "sent-back");
          const finding = sent.ciLastOutcome?.finding ?? "";
          assert.isTrue(finding.startsWith("CI failed at Lint, Test."));
          assert.include(finding, 'CI step "Test" (`vp test`) exited with code 1.');
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);
const mixedConfig = (steps: ReadonlyArray<BoardCiStep>) =>
  withBoardProjectConfigVersion({
    ...ciConfig(),
    ci: { steps },
  });

const SCRIPT_A: BoardCiStep = {
  kind: "script",
  id: "lint",
  name: "Lint",
  parallel: false,
  command: "vp lint",
  timeoutMinutes: 30,
};
const SCRIPT_B: BoardCiStep = { ...SCRIPT_A, id: "test", name: "Test", command: "vp test" };

it.effect("an agent step runs as a card step between script segments, then the pass goes on", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([
      { result: "passed", failedIndex: null },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card("agent", review);
    const agentStep: BoardCiStep = {
      kind: "agent",
      id: "audit",
      name: "Migration review",
      parallel: false,
      prompt: "Check every migration is reversible.",
      model: null,
      timeoutMinutes: 20,
    };
    const board = boardWith([subject], mixedConfig([SCRIPT_A, agentStep, SCRIPT_B]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual(yield* calls, 1);
        const selected = (yield* h.commands).find(
          (command) =>
            command.type === "board.card.select-step" &&
            (command as { stepId: string }).stepId.startsWith("ci@"),
        ) as { stepId: string; prompt: string; timeoutMs: number } | undefined;
        assert.isDefined(selected);
        assert.include(selected!.prompt, "Check every migration is reversible.");
        assert.include(selected!.prompt, "Steps after this one: Test.");
        assert.strictEqual(selected!.timeoutMs, 20 * 60_000);
        yield* h.pumpDomain(
          fixCompleted(subject.id, selected!.stepId, { verdict: "passed", summary: "All good" }, 2),
        );
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 2);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect(
  "a later segment that can't reach the worker holds the pass, and Retry CI restarts it",
  () =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
      const subject = card("agent-held", review);
      const agentStep: BoardCiStep = {
        kind: "agent",
        id: "audit",
        name: "Audit",
        parallel: false,
        prompt: "Audit it.",
        model: null,
        timeoutMinutes: 30,
      };
      const board = boardWith([subject], mixedConfig([SCRIPT_A, agentStep, SCRIPT_B]));
      yield* withGovernor({ board, settings }, (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          const stepId = boardCiAgentStepId((yield* live(h, subject.id)).ci!.runId, 1);
          // The card is moved to a worker this board has no connection to.
          yield* Ref.update(h.model, (model) => ({
            ...model,
            board: {
              ...model.board!,
              cards: model.board!.cards.map((existing) =>
                existing.id === subject.id
                  ? { ...existing, placedWorkerId: "worker-gone" as never }
                  : existing,
              ),
            },
          }));
          yield* h.pumpDomain(
            fixCompleted(subject.id, stepId, { verdict: "passed", summary: "ok" }, 2),
          );
          yield* h.reactor.drainCi;
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "held");
          assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("a later segment that must re-create its worktree waits for room, not for a human", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([
      { result: "passed", failedIndex: null },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card("agent-recut", review);
    const agentStep: BoardCiStep = {
      kind: "agent",
      id: "audit",
      name: "Audit",
      parallel: false,
      prompt: "Audit it.",
      model: null,
      timeoutMinutes: 30,
    };
    const board = boardWith([subject], mixedConfig([SCRIPT_A, agentStep, SCRIPT_B]));
    const capacity = yield* makeFakeCapacity(roomForCards(1));
    yield* withGovernor({ board, settings, capacity }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const stepId = boardCiAgentStepId((yield* live(h, subject.id)).ci!.runId, 1);
        // The worktree is reclaimed while the agent step runs, and another board fills the worker.
        yield* Ref.update(h.model, (model) => ({
          ...model,
          board: {
            ...model.board!,
            cards: model.board!.cards.map((existing) =>
              existing.id === subject.id
                ? {
                    ...existing,
                    worktree: { ...existing.worktree!, path: null, status: "reclaimed" as const },
                  }
                : existing,
            ),
          },
        }));
        capacity.external.set(BOARD_LOCAL_WORKER_ID, { cpuCores: 3, ramGiB: 0, diskGB: 0 });
        yield* h.pumpDomain(
          fixCompleted(subject.id, stepId, { verdict: "passed", summary: "ok" }, 2),
        );
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 1);
        // The orphan sweep holds a pass on its second sighting; a wait for room is not one.
        yield* h.reactor.sweep;
        yield* h.reactor.sweep;
        assert.notStrictEqual((yield* live(h, subject.id)).ci?.phase, "held");

        capacity.external.delete(BOARD_LOCAL_WORKER_ID);
        yield* capacity.publish(BOARD_LOCAL_WORKER_ID);
        yield* TestClock.adjust(2_000);
        yield* h.reactor.drain;
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 2);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a failed agent verdict is the pass's failure: a fix agent gets it", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("agent-fail", review);
    const agentStep: BoardCiStep = {
      kind: "agent",
      id: "audit",
      name: "Audit",
      parallel: false,
      prompt: "Audit it.",
      model: null,
      timeoutMinutes: 30,
    };
    const board = boardWith([subject], mixedConfig([SCRIPT_A, agentStep]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const stepId = boardCiAgentStepId((yield* live(h, subject.id)).ci!.runId, 1);
        yield* h.pumpDomain(
          fixCompleted(
            subject.id,
            stepId,
            {
              verdict: "failed",
              summary: "One migration drops a column",
              failures: [{ title: "Irreversible", file: "db/007.sql", line: 3 }],
            },
            2,
          ),
        );
        const fix = (yield* h.commands).find(
          (command) =>
            command.type === "board.card.select-step" &&
            (command as { stepId: string }).stepId.startsWith("ci-fix@"),
        ) as { prompt: string } | undefined;
        assert.isDefined(fix);
        assert.include(fix!.prompt, "Irreversible (db/007.sql:3)");
        assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "fixing");
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("with the pass record unreadable, the fix's issues still name the step that failed", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("agent-lost", review);
    const agentStep: BoardCiStep = {
      kind: "agent",
      id: "audit",
      name: "Audit",
      parallel: false,
      prompt: "Audit it.",
      model: null,
      timeoutMinutes: 30,
    };
    const board = boardWith([subject], mixedConfig([SCRIPT_A, agentStep]));
    yield* withGovernor({ board, settings, ciPassesUnreadable: true }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const stepId = boardCiAgentStepId((yield* live(h, subject.id)).ci!.runId, 1);
        yield* h.pumpDomain(
          fixCompleted(
            subject.id,
            stepId,
            { verdict: "failed", summary: "Bad", failures: [{ title: "Irreversible" }] },
            2,
          ),
        );
        const fix = (yield* h.commands).find(
          (command) =>
            command.type === "board.card.select-step" &&
            (command as { stepId: string }).stepId.startsWith("ci-fix@"),
        ) as { prompt: string; stepId: string } | undefined;
        assert.isDefined(fix);
        assert.include(fix!.prompt, "[s1-1] Audit: Irreversible");
        yield* h.pumpDomain(
          fixCompleted(
            subject.id,
            fix!.stepId,
            { verdict: "cannot-fix", issues: [{ id: "s1-1", status: "cannot-fix" }] },
            3,
          ),
        );
        assert.strictEqual(
          (yield* live(h, subject.id)).ci?.stopReason,
          "The fix agent couldn't fix Audit.",
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

const FORGE: BoardCiStep = {
  kind: "forge-checks",
  id: "gh",
  name: "GitHub checks",
  parallel: false,
  only: [],
  appearTimeoutMinutes: 10,
  whenNoChecks: "pass",
  timeoutMinutes: 60,
};

const prOpen = {
  number: 7,
  url: "https://example.test/pull/7",
  state: "open" as const,
  title: "Feature",
  headBranch: "board/forge",
  baseRef: "main",
  checkedAt: NOW,
};
/** What the forge lookup answers, so the link a refresh reads stays put. */
const foundPr = {
  number: 7,
  title: "Feature",
  url: "https://example.test/pull/7",
  baseRef: "main",
  headRef: "board/forge",
  state: "open" as const,
};
const mergeStateWith = (checks: { passed: number; pending: number; failed: number }) => ({
  mergeable: "unknown" as const,
  blockedReason: null,
  checks: {
    total: checks.passed + checks.pending + checks.failed,
    ...checks,
    failing: checks.failed > 0 ? ["ci/e2e"] : [],
    running: checks.pending > 0 ? ["ci/build"] : [],
  },
  headSha: "sha-1",
  checksUnread: false,
});

it.effect("a forge-checks step waits on the pull request's checks, then passes", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("forge", review, { pullRequest: prOpen as never });
    const forge: BoardCiStep = {
      kind: "forge-checks",
      id: "gh",
      name: "GitHub checks",
      parallel: false,
      only: [],
      appearTimeoutMinutes: 10,
      whenNoChecks: "pass",
      timeoutMinutes: 60,
    };
    let state = mergeStateWith({ passed: 1, pending: 1, failed: 0 });
    yield* withGovernor(
      {
        board: boardWith([subject], mixedConfig([SCRIPT_A, forge])),
        settings,
        pullRequest: foundPr,
        mergeStateOf: () => state,
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
          assert.isAbove((yield* h.mergeStateProbes).length, 0);
          state = mergeStateWith({ passed: 2, pending: 0, failed: 0 });
          yield* h.reactor.sweep;
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a forge read that never returns holds up no other supervisor input", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("forge-slow", review, { pullRequest: prOpen as never });
    let state = mergeStateWith({ passed: 1, pending: 1, failed: 0 });
    let stuck = false;
    const asked = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    yield* withGovernor(
      {
        board: boardWith([subject], mixedConfig([SCRIPT_A, FORGE])),
        settings,
        pullRequest: foundPr,
        mergeStateOf: () => state,
        mergeStateGate: Effect.suspend(() =>
          stuck
            ? Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(answer)))
            : Effect.void,
        ),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
          // The next tick's read hangs on the forge.
          stuck = true;
          state = mergeStateWith({ passed: 2, pending: 0, failed: 0 });
          yield* TestClock.adjust("30 seconds");
          yield* Deferred.await(asked);
          // The queue still runs: another card's event is handled meanwhile.
          yield* h.pumpDomain(cardMoved(card("bystander", review), review, merge, 99));
          assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
          // The read answers, and its verdict still lands.
          yield* Deferred.succeed(answer, undefined);
          yield* h.reactor.drainCi;
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a forge read that never returns times out, so the next poll reads again", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("forge-hung", review, { pullRequest: prOpen as never });
    let stuck = false;
    const asked = yield* Deferred.make<void>();
    yield* withGovernor(
      {
        board: boardWith([subject], mixedConfig([SCRIPT_A, FORGE])),
        settings,
        pullRequest: foundPr,
        mergeStateOf: () => mergeStateWith({ passed: 1, pending: 1, failed: 0 }),
        mergeStateGate: Effect.suspend(() =>
          stuck
            ? Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.void,
        ),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          stuck = true;
          yield* TestClock.adjust("30 seconds");
          yield* Deferred.await(asked);
          const hung = (yield* h.mergeStateProbes).length;
          // Polls while the read is out do not stack another.
          yield* TestClock.adjust("90 seconds");
          assert.strictEqual((yield* h.mergeStateProbes).length, hung);
          // Past the read's bound it counts as failed, and the next poll reads again.
          yield* TestClock.adjust("1 minute");
          assert.isAbove((yield* h.mergeStateProbes).length, hung);
          assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a failing forge check (matched by its filter) fails the pass", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const failing = card("forge-fail", review, { pullRequest: prOpen as never });
    yield* withGovernor(
      {
        board: boardWith(
          [failing],
          withBoardProjectConfigVersion({
            ...mixedConfig([SCRIPT_A, { ...FORGE, only: ["ci/*"] }]),
            overrides: { ci: { maxFixAttempts: 0 } },
          }),
        ),
        settings,
        pullRequest: foundPr,
        mergeState: mergeStateWith({ passed: 1, pending: 0, failed: 1 }),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, failing, 1);
          const stopped = yield* live(h, failing.id);
          assert.strictEqual(stopped.stage, ci);
          assert.strictEqual(stopped.ci?.phase, "stopped");
          assert.strictEqual(stopped.ci?.stopReason, "CI failed: GitHub checks.");
          assert.strictEqual(stopped.ci?.steps[1]?.status, "failed");
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a forge-checks step with no pull request holds the card for a human", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const noPr = card("forge-nopr", review);
    yield* withGovernor(
      { board: boardWith([noPr], mixedConfig([SCRIPT_A, FORGE])), settings },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, noPr, 1);
          const held = yield* live(h, noPr.id);
          assert.strictEqual(held.stage, ci);
          assert.strictEqual(held.ci?.phase, "held");
          // Send back is for a stopped pass; a held one is retried or skipped.
          assert.deepStrictEqual(yield* h.reactor.ciSendBack(noPr.id), {
            outcome: "not-stopped",
          });
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

/** The answer a lookup on an unrecognised host gives (T3O-148). */
const lookupFailed = { failWith: "T3 Code couldn't identify git.test as a forge." };
const noOpenPr =
  "GitHub checks waits on the pull request's checks, but the card has no open pull request. Open one, then Retry CI, or Skip CI.";
const forgeCi = (subject: BoardCard) => ({
  board: boardWith([subject], mixedConfig([SCRIPT_A, FORGE])),
  settings,
});
const passesScript = Effect.map(
  scriptedRunner([{ result: "passed", failedIndex: null }]),
  ({ runner }) => runner,
);

it.effect("T3O-148: a forge step whose lookup fails holds with the reason", () =>
  Effect.gen(function* () {
    const subject = card("forge-unknown", review);
    yield* withGovernor({ ...forgeCi(subject), pullRequest: lookupFailed }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const held = (yield* live(h, subject.id)).ci;
        assert.strictEqual(held?.phase, "held");
        assert.strictEqual(
          held?.stopReason,
          "GitHub checks waits on the pull request's checks, but the pull request could not be looked up: T3 Code couldn't identify git.test as a forge. Fix that, then Retry CI, or Skip CI.",
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, yield* passesScript));
  }),
);

it.effect("T3O-148: a lookup that fails without a reason still reads as a sentence", () =>
  Effect.gen(function* () {
    const subject = card("forge-wordless", review);
    yield* withGovernor({ ...forgeCi(subject), pullRequest: { failWith: "" } }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual(
          (yield* live(h, subject.id)).ci?.stopReason,
          "GitHub checks waits on the pull request's checks, but the pull request could not be looked up. Retry CI, or Skip CI.",
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, yield* passesScript));
  }),
);

it.effect("T3O-148: a genuine none keeps its hold, after one forced lookup", () =>
  Effect.gen(function* () {
    const subject = card("forge-none", review);
    yield* withGovernor({ ...forgeCi(subject), pullRequest: null }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual((yield* live(h, subject.id)).ci?.stopReason, noOpenPr);
        assert.lengthOf(
          (yield* h.pullRequestLookups).filter((lookup) => lookup.forced),
          1,
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, yield* passesScript));
  }),
);

it.effect("T3O-148: a stale cached none is not the genuine-none hold", () =>
  Effect.gen(function* () {
    const subject = card("forge-stale", review);
    yield* withGovernor(
      {
        ...forgeCi(subject),
        pullRequestOf: (lookup) => (lookup?.forced === true ? lookupFailed : null),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.include((yield* live(h, subject.id)).ci?.stopReason, "could not be looked up");
        }),
    ).pipe(Effect.provideService(BoardCiRunner, yield* passesScript));
  }),
);

it.effect("T3O-148: a forge step proceeds when the late lookup finds a draft, readied first", () =>
  Effect.gen(function* () {
    const subject = card("forge-late", review);
    const readiedAtProbe: Array<number> = [];
    let readied: Effect.Effect<ReadonlyArray<{ readonly number: number }>> = Effect.succeed([]);
    yield* withGovernor(
      {
        ...forgeCi(subject),
        pullRequestOf: (lookup) => (lookup?.forced === true ? { ...foundPr, isDraft: true } : null),
        markReadyOutcomes: ["readied"],
        mergeState: mergeStateWith({ passed: 2, pending: 0, failed: 0 }),
        mergeStateGate: Effect.suspend(() => readied).pipe(
          Effect.map((calls) => void readiedAtProbe.push(calls.length)),
        ),
      },
      (h) =>
        Effect.gen(function* () {
          readied = h.markReadyCalls;
          yield* enterCiAndRun(h, subject, 1);
          assert.deepStrictEqual(
            (yield* h.markReadyCalls).map((call) => call.number),
            [7],
          );
          assert.strictEqual(readiedAtProbe[0], 1);
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, yield* passesScript));
  }),
);

it.effect("T3O-148: a closed pull request's replacement is looked up", () =>
  Effect.gen(function* () {
    const subject = card("forge-closed", review, {
      pullRequest: { ...prOpen, number: 6, state: "closed" } as never,
    });
    yield* withGovernor(
      {
        ...forgeCi(subject),
        pullRequestOf: (lookup) =>
          lookup?.forced === true ? foundPr : { ...foundPr, number: 6, state: "closed" as const },
        mergeState: mergeStateWith({ passed: 1, pending: 0, failed: 0 }),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual((yield* live(h, subject.id)).pullRequest?.number, 7);
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, yield* passesScript));
  }),
);

it.effect("T3O-148: a pass stopped mid-lookup keeps its own hold", () =>
  Effect.gen(function* () {
    const subject = card("forge-stopped", review);
    const asked = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    let forced = 0;
    yield* withGovernor(
      {
        ...forgeCi(subject),
        pullRequest: lookupFailed,
        // Only the forge step's own lookup is gated: boot and the move pass.
        onPullRequestLookup: Effect.suspend(() =>
          forced > 0
            ? Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(answer)))
            : Effect.void,
        ),
        onDispatch: (command) =>
          Effect.sync(() => {
            if (
              command.type === "board.card.record-ci" &&
              JSON.stringify(command).includes("Waiting for the pull request's checks")
            ) {
              forced += 1;
            }
          }),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCi(h, subject, 1);
          yield* Deferred.await(asked);
          assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id, "stop"), {
            outcome: "stopped",
          });
          yield* Deferred.succeed(answer, undefined);
          yield* h.reactor.drainCi;
          const held = (yield* live(h, subject.id)).ci;
          assert.strictEqual(held?.phase, "held");
          assert.strictEqual(held?.stopReason, "Stopped by you. Retry CI to run it again.");
        }),
    ).pipe(Effect.provideService(BoardCiRunner, yield* passesScript));
  }),
);

it.effect("T3O-148: Retry CI links a pull request that became readable", () =>
  Effect.gen(function* () {
    const subject = card("forge-retry", review);
    let repaired = false;
    yield* withGovernor(
      {
        ...forgeCi(subject),
        pullRequestOf: (lookup) =>
          repaired && lookup?.forced === true ? foundPr : repaired ? null : lookupFailed,
        mergeState: mergeStateWith({ passed: 1, pending: 0, failed: 0 }),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "held");
          repaired = true;
          assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
          // Linked before the pass starts, not by the forge step.
          assert.strictEqual((yield* live(h, subject.id)).pullRequest?.number, 7);
          yield* h.reactor.drainCi;
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, yield* passesScript));
  }),
);

it.effect("T3O-148: Retry CI refreshes an open link too, so a repaired login is noticed", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang", "hang"]);
    const subject = card("retry-open-link", review, { pullRequest: prOpen as never });
    yield* withGovernor({ ...forgeCi(subject), pullRequest: foundPr }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* h.reactor.drain;
        yield* h.reactor.retryCi(subject.id, "stop");
        const forced = Effect.map(
          h.pullRequestLookups,
          (lookups) => lookups.filter((lookup) => lookup.forced).length,
        );
        const before = yield* forced;
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
        assert.strictEqual(yield* forced, before + 1);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("T3O-148: Retry CI still runs when the lookup fails", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang", "hang"]);
    const subject = card("retry-lookup-fails", review);
    yield* withGovernor({ ...forgeCi(subject), pullRequest: lookupFailed }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* h.reactor.drain;
        yield* h.reactor.retryCi(subject.id, "stop");
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("T3O-148: Retry CI still runs when the forge never answers", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang", "hang"]);
    const subject = card("retry-never", review);
    let stuck = false;
    const asked = yield* Deferred.make<void>();
    yield* withGovernor(
      {
        ...forgeCi(subject),
        pullRequest: null,
        onPullRequestLookup: Effect.suspend(() =>
          stuck
            ? Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never))
            : Effect.void,
        ),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCi(h, subject, 1);
          yield* h.reactor.drain;
          yield* h.reactor.retryCi(subject.id, "stop");
          stuck = true;
          const retrying = yield* h.reactor.retryCi(subject.id).pipe(Effect.forkChild);
          yield* Deferred.await(asked);
          yield* TestClock.adjust("2 minutes");
          assert.deepStrictEqual(yield* Fiber.join(retrying), { outcome: "retried" });
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("T3O-148: Retry CI without a forge step never waits on the forge", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang", "hang"]);
    const subject = card("retry-no-forge", review, { pullRequest: prOpen as never });
    yield* withGovernor({ board: boardWith([subject]), settings, pullRequest: foundPr }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* h.reactor.drain;
        yield* h.reactor.retryCi(subject.id, "stop");
        const forced = Effect.map(
          h.pullRequestLookups,
          (lookups) => lookups.filter((lookup) => lookup.forced).length,
        );
        const before = yield* forced;
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
        assert.strictEqual(yield* forced, before);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

const noStopConfig = (steps: ReadonlyArray<BoardCiStep>) =>
  withBoardProjectConfigVersion({ ...ciConfig(), ci: { steps, stopOnFailure: false } });

it.effect(
  "Stop on failure No: script, agent and script all run after failures, then one fix gets every issue",
  () =>
    Effect.gen(function* () {
      const { runner, calls, requests } = yield* scriptedRunner([
        { result: "failed", failedIndex: 0 },
        { result: "passed", failedIndex: null },
      ]);
      const subject = card("no-stop", review);
      const agentStep: BoardCiStep = {
        kind: "agent",
        id: "audit",
        name: "Audit",
        parallel: false,
        prompt: "Audit it.",
        model: null,
        timeoutMinutes: 30,
      };
      const board = boardWith([subject], noStopConfig([SCRIPT_A, agentStep, SCRIPT_B]));
      yield* withGovernor({ board, settings }, (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual((yield* requests)[0]?.stopOnFailure, false);
          const running = yield* live(h, subject.id);
          assert.isTrue(running.ci?.continueOnFailure);
          assert.strictEqual(running.ci?.phase, "running");
          assert.deepStrictEqual(
            running.ci?.steps.map((step) => step.status),
            ["failed", "running", "pending"],
          );
          // A flip mid-pass applies from the next pass, not this one.
          yield* Ref.update(h.model, (model) => ({
            ...model,
            board: {
              ...model.board!,
              projectStageConfigs: {
                ...model.board!.projectStageConfigs,
                [projectId]: withBoardProjectConfigVersion({
                  ...ciConfig(),
                  ci: { steps: [SCRIPT_A, agentStep, SCRIPT_B] },
                }),
              },
            },
          }));
          yield* h.pumpDomain(
            fixCompleted(
              subject.id,
              boardCiAgentStepId(running.ci!.runId, 1),
              {
                verdict: "failed",
                summary: "One migration drops a column",
                failures: [{ title: "Irreversible", file: "db/007.sql", line: 3 }],
              },
              2,
            ),
          );
          yield* h.reactor.drainCi;
          assert.strictEqual(yield* calls, 2);
          const fixing = yield* live(h, subject.id);
          assert.deepStrictEqual(
            fixing.ci?.steps.map((step) => step.status),
            ["failed", "failed", "passed"],
          );
          assert.strictEqual(fixing.ci?.phase, "fixing");
          assert.strictEqual(fixing.ci?.fixIssues, 2);
          const passed = ciRecords(yield* h.decided).some(
            (record) =>
              record.payload.action.kind === "finish-pass" &&
              record.payload.action.result === "passed",
          );
          assert.isFalse(passed);
          const fixes = (yield* h.commands).filter(
            (command) =>
              command.type === "board.card.select-step" &&
              (command as { stepId: string }).stepId.startsWith("ci-fix@"),
          ) as unknown as ReadonlyArray<{ prompt: string }>;
          assert.lengthOf(fixes, 1);
          assert.include(fixes[0]!.prompt, '2 CI steps failed: "Lint", "Audit".');
          assert.include(fixes[0]!.prompt, "[s0] Lint: Lint failed");
          assert.include(fixes[0]!.prompt, "[s1-1] Audit: Irreversible (db/007.sql:3)");
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("Stop on failure No, from an older worker that stopped early: the pass fails there", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([
      { result: "failed", failedIndex: 0, ranAll: false },
    ]);
    const subject = card("old-worker", review);
    const board = boardWith([subject], noStopConfig(mixedConfig([SCRIPT_A, SCRIPT_B]).ci.steps));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual(yield* calls, 1);
        const fixing = yield* live(h, subject.id);
        assert.strictEqual(fixing.ci?.phase, "fixing");
        assert.deepStrictEqual(
          fixing.ci?.steps.map((step) => step.status),
          ["failed", "pending"],
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a pass whose record can't be read is held, never passed", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("lost", review);
    yield* withGovernor({ board: boardWith([subject]), settings, ciPassesUnreadable: true }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
        assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "held");
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

// ── A pass never wedges ──────────────────────────────────────────

type RecordCiAction = Extract<HarnessCommand, { type: "board.card.record-ci" }>["action"];

/** Fail the board's CI writes `lost` matches while `full` is set, the way a
    full disk fails the board database's writes. */
const failingWrites = (lost: (action: RecordCiAction) => boolean) => {
  const disk = { full: false };
  const onDispatch = (command: HarnessCommand) =>
    disk.full && command.type === "board.card.record-ci" && lost(command.action)
      ? Effect.die(new Error("SQLITE_FULL: database or disk is full"))
      : Effect.void;
  return { disk, onDispatch };
};

const lastStepAndFinish = (action: RecordCiAction) =>
  action.kind === "finish-pass" || (action.kind === "step" && action.index === 1);

it.effect(
  "T3O-61: a machine hold that can't be saved keeps its reason when the sweep holds it",
  () =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([
        { result: "failed", failedIndex: 1, exitCode: 127, headline: libraryHeadline },
      ]);
      const subject = card("machine-lost", review);
      const { disk, onDispatch } = failingWrites(lastStepAndFinish);
      yield* withGovernor({ board: boardWith([subject]), settings, onDispatch }, (h) =>
        Effect.gen(function* () {
          disk.full = true;
          yield* enterCiAndRun(h, subject, 1);
          disk.full = false;
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "running");
          yield* h.reactor.sweep;
          yield* h.reactor.sweep;
          const held = (yield* live(h, subject.id)).ci;
          assert.strictEqual(held?.phase, "held");
          assert.strictEqual(held?.machine, true);
          assert.deepStrictEqual(held?.headline, libraryHeadline);
          assert.match(held?.stopReason ?? "", /^Machine problem on .+: Missing system library/);
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect(
  "a result whose record can't be saved is held on the second sweep with its exit code, and Retry CI runs it again",
  () =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([
        { result: "failed", failedIndex: 1, exitCode: 3 },
        "hang",
      ]);
      const subject = card("lost", review);
      const { disk, onDispatch } = failingWrites(lastStepAndFinish);
      yield* withGovernor({ board: boardWith([subject]), settings, onDispatch }, (h) =>
        Effect.gen(function* () {
          disk.full = true;
          yield* enterCiAndRun(h, subject, 1);
          disk.full = false;
          // The script's end was never recorded: the pass reads as running.
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "running");
          assert.isFalse(
            (yield* h.commands).some(
              (command) =>
                command.type === "board.card.select-step" &&
                (command as { stepId: string }).stepId.startsWith("ci-fix@"),
            ),
          );
          yield* h.reactor.sweep;
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "running");
          yield* h.reactor.sweep;
          const held = (yield* live(h, subject.id)).ci;
          assert.strictEqual(held?.phase, "held");
          assert.strictEqual(
            held?.stopReason,
            "The CI script ended (exit code 3) but its result couldn't be saved. Retry CI.",
          );
          const lost = held!.runId;
          assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
          const retried = (yield* live(h, subject.id)).ci;
          assert.notStrictEqual(retried?.runId, lost);
          assert.strictEqual(retried?.phase, "queued");
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("Retry CI restarts a pass with nothing behind it before the sweep holds it", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([
      { result: "failed", failedIndex: 1, exitCode: 3 },
      "hang",
    ]);
    const subject = card("lost-retry", review);
    const { disk, onDispatch } = failingWrites(lastStepAndFinish);
    yield* withGovernor({ board: boardWith([subject]), settings, onDispatch }, (h) =>
      Effect.gen(function* () {
        disk.full = true;
        yield* enterCiAndRun(h, subject, 1);
        disk.full = false;
        const stuck = (yield* live(h, subject.id)).ci!.runId;
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
        assert.notStrictEqual((yield* live(h, subject.id)).ci?.runId, stuck);
        const settled = ciRecords(yield* h.decided).flatMap((record) => record.payload.settled);
        assert.isTrue(
          settled.some((entry) => entry.runId === stuck && entry.outcome === "interrupted"),
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("Retry CI on a stuck pass that can't start holds that pass with the real reason", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "failed", failedIndex: 1, exitCode: 3 }]);
    const subject = card("lost-no-steps", review);
    const { disk, onDispatch } = failingWrites(lastStepAndFinish);
    yield* withGovernor({ board: boardWith([subject]), settings, onDispatch }, (h) =>
      Effect.gen(function* () {
        disk.full = true;
        yield* enterCiAndRun(h, subject, 1);
        disk.full = false;
        const stuck = (yield* live(h, subject.id)).ci!.runId;
        yield* Ref.update(h.model, (model) => ({
          ...model,
          // The card now sits on a worker this server has no connection to.
          board: {
            ...model.board!,
            cards: model.board!.cards.map((existing) =>
              existing.id === subject.id
                ? { ...existing, placedWorkerId: EnvironmentId.make("env-worker-gone") }
                : existing,
            ),
          },
        }));
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
        const held = (yield* live(h, subject.id)).ci;
        assert.strictEqual(held?.runId, stuck);
        assert.strictEqual(held?.phase, "held");
        assert.strictEqual(
          held?.stopReason,
          "CI can't reach the card's worker. Retry CI, or Skip CI.",
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a pass still running is never held by the sweep", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang"]);
    const hanging = card("sweep-hang", review);
    yield* withGovernor({ board: boardWith([hanging]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, hanging, 1);
        yield* h.reactor.drain;
        for (let sweep = 0; sweep < 3; sweep++) yield* h.reactor.sweep;
        assert.strictEqual((yield* live(h, hanging.id)).ci?.phase, "queued");
        assert.deepStrictEqual(yield* h.reactor.retryCi(hanging.id), { outcome: "running" });
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("an agent step at work is never held by the sweep", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const agentCard = card("sweep-agent", review);
    const agentStep: BoardCiStep = {
      kind: "agent",
      id: "audit",
      name: "Audit",
      parallel: false,
      prompt: "Audit it.",
      model: null,
      timeoutMinutes: 30,
    };
    yield* withGovernor(
      { board: boardWith([agentCard], mixedConfig([SCRIPT_A, agentStep])), settings },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, agentCard, 1);
          assert.isNotNull(stepStatus(yield* h.board, agentCard.id));
          for (let sweep = 0; sweep < 3; sweep++) yield* h.reactor.sweep;
          assert.strictEqual((yield* live(h, agentCard.id)).ci?.phase, "running");
          assert.deepStrictEqual(yield* h.reactor.retryCi(agentCard.id), { outcome: "running" });
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a lost result after an agent step is held: the agent's settled step doesn't count", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([
      { result: "passed", failedIndex: null },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card("lost-mixed", review);
    const agentStep: BoardCiStep = {
      kind: "agent",
      id: "audit",
      name: "Audit",
      parallel: false,
      prompt: "Audit it.",
      model: null,
      timeoutMinutes: 30,
    };
    const { disk, onDispatch } = failingWrites((action) => action.kind === "finish-pass");
    yield* withGovernor(
      {
        board: boardWith([subject], mixedConfig([SCRIPT_A, agentStep, SCRIPT_B])),
        settings,
        onDispatch,
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          const stepId = boardCiAgentStepId((yield* live(h, subject.id)).ci!.runId, 1);
          disk.full = true;
          yield* h.pumpDomain(
            fixCompleted(subject.id, stepId, { verdict: "passed", summary: "ok" }, 2),
          );
          yield* h.reactor.drainCi;
          disk.full = false;
          assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "running");
          yield* h.reactor.sweep;
          yield* h.reactor.sweep;
          const held = (yield* live(h, subject.id)).ci;
          assert.strictEqual(held?.phase, "held");
          assert.include(held?.stopReason ?? "", "exit code 0");
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a worker connection that closes mid-run holds the pass as unable to run", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["drop"]);
    const subject = card("dropped", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const held = (yield* live(h, subject.id)).ci;
        assert.strictEqual(held?.phase, "held");
        // Its own "Retry CI" isn't repeated.
        assert.strictEqual(held?.stopReason, "The worker connection closed mid-run. Retry CI.");
        assert.isUndefined(held?.machine);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("Stop CI holds a queued or running pass, and Retry CI runs it again", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang", "hang"]);
    const subject = card("stop", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id, "stop"), {
          outcome: "stopped",
        });
        const held = (yield* live(h, subject.id)).ci;
        assert.strictEqual(held?.phase, "held");
        assert.strictEqual(held?.stopReason, "Stopped by you. Retry CI to run it again.");
        assert.strictEqual(yield* h.slots.heldTotal, 0);
        // Nothing left to stop.
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id, "stop"), {
          outcome: "not-running",
        });
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
        const retried = (yield* live(h, subject.id)).ci;
        assert.notStrictEqual(retried?.runId, held?.runId);
        assert.strictEqual(retried?.phase, "queued");
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect.each(["failed", "passed"] as const)(
  "Stop CI landing as a %s result is recorded wins: the card stays held in CI",
  (result) =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([
        result === "failed"
          ? { result: "failed", failedIndex: 1, exitCode: 1 }
          : { result: "passed", failedIndex: null },
      ]);
      const subject = card(`stop-race-${result}`, review);
      // The stop lands after the result handler's liveness read, just before
      // its record.
      const stopper: { stop: Effect.Effect<unknown> | null } = { stop: null };
      const onDispatch = (command: HarnessCommand) => {
        const stop = stopper.stop;
        if (
          stop === null ||
          command.type !== "board.card.record-ci" ||
          command.action.kind !== "finish-pass" ||
          command.action.result !== result
        ) {
          return Effect.void;
        }
        stopper.stop = null;
        return Effect.asVoid(stop);
      };
      yield* withGovernor(
        { board: boardWith([subject], ciConfig({ maxFixAttempts: 0 })), settings, onDispatch },
        (h) =>
          Effect.gen(function* () {
            stopper.stop = h.reactor.retryCi(subject.id, "stop");
            yield* enterCiAndRun(h, subject, 1);
            const held = yield* live(h, subject.id);
            assert.strictEqual(held.stage, ci);
            assert.strictEqual(held.ci?.phase, "held");
            assert.strictEqual(held.ci?.stopReason, "Stopped by you. Retry CI to run it again.");
          }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("Stop CI landing as a fix begins wins: no fix agent starts on the held pass", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "failed", failedIndex: 1, exitCode: 1 }]);
    const subject = card("stop-begin-fix", review);
    // The stop lands after begin-fix, just before the fix step is selected.
    const stopper: { stop: Effect.Effect<unknown> | null } = { stop: null };
    const onDispatch = (command: HarnessCommand) => {
      const stop = stopper.stop;
      if (stop === null || command.type !== "board.card.select-step") return Effect.void;
      stopper.stop = null;
      return Effect.asVoid(stop);
    };
    yield* withGovernor({ board: boardWith([subject]), settings, onDispatch }, (h) =>
      Effect.gen(function* () {
        stopper.stop = h.reactor.retryCi(subject.id, "stop");
        yield* enterCiAndRun(h, subject, 1);
        const held = yield* live(h, subject.id);
        assert.strictEqual(held.stage, ci);
        assert.strictEqual(held.ci?.phase, "held");
        assert.strictEqual(stepStatus(yield* h.board, subject.id), null);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("Stop CI landing as a segment starts holds the pass and cancels the segment", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const holdReached = yield* Deferred.make<void>();
    const runner: BoardCiRunnerShape = {
      run: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    };
    const subject = card("stop-segment-race", review);
    const stateDir = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3o-ci-stop-race-")),
    );
    // The stop's cancel runs during the segment's disk check, before its
    // liveness re-read; its hold lands only once the segment has started.
    const race: { stop: Effect.Effect<unknown> | null; fiber: Fiber.Fiber<unknown> | null } = {
      stop: null,
      fiber: null,
    };
    const onDispatch = (command: HarnessCommand) =>
      command.type === "board.card.record-ci" &&
      command.action.kind === "finish-pass" &&
      command.action.result === "interrupted"
        ? Deferred.succeed(holdReached, undefined).pipe(Effect.andThen(Deferred.await(started)))
        : Effect.void;
    const freeBytes = () =>
      Effect.gen(function* () {
        const stop = race.stop;
        if (stop !== null) {
          race.stop = null;
          race.fiber = yield* Effect.forkDetach(stop);
          yield* Deferred.await(holdReached);
        }
        return 100 * 1024 ** 3;
      });
    yield* withGovernor(
      {
        board: boardWith([subject]),
        settings,
        onDispatch,
        serverConfig: layerTest(process.cwd(), stateDir).pipe(
          Layer.provide(NodeServices.layer),
          Layer.orDie,
        ),
      },
      (h) =>
        Effect.gen(function* () {
          race.stop = h.reactor.retryCi(subject.id, "stop");
          yield* enterCi(h, subject, 1);
          yield* h.reactor.drain;
          assert.deepStrictEqual(yield* Fiber.join(race.fiber!), { outcome: "stopped" });
          assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "held");
          // Nothing still runs on the held pass, so its slot is free.
          assert.strictEqual(yield* h.slots.heldTotal, 0);
          yield* h.reactor.drainCi;
        }),
    ).pipe(
      Effect.provideService(BoardCiRunner, runner),
      Effect.provideService(BoardDiskSpace, { freeBytes }),
    );
  }),
);

it.effect("Stop CI while a fix agent works abandons its step and holds the pass", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "failed", failedIndex: 1, exitCode: 1 }]);
    const subject = card("stop-fix", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual((yield* live(h, subject.id)).ci?.phase, "fixing");
        assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id, "stop"), {
          outcome: "stopped",
        });
        yield* h.reactor.drain;
        assert.strictEqual(stepStatus(yield* h.board, subject.id), "abandoned");
        const held = (yield* live(h, subject.id)).ci;
        assert.strictEqual(held?.phase, "held");
        assert.strictEqual(held?.stopReason, "Stopped by you. Retry CI to run it again.");
        assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a nearly full disk on this server holds the pass as a machine problem", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("full-disk", review);
    const stateDir = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3o-ci-disk-")),
    );
    const checked: string[] = [];
    yield* withGovernor(
      {
        board: boardWith([subject]),
        settings,
        serverConfig: layerTest(process.cwd(), stateDir).pipe(
          Layer.provide(NodeServices.layer),
          Layer.orDie,
        ),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual(yield* calls, 0);
          const held = (yield* live(h, subject.id)).ci;
          assert.strictEqual(held?.phase, "held");
          assert.strictEqual(held?.machine, true);
          assert.match(held?.stopReason ?? "", /^Disk nearly full on .+: 0\.5 GiB free\. Retry CI/);
          assert.isTrue(checked.every((path) => path.startsWith(stateDir)));
          assert.isAbove(checked.length, 0);
        }),
    ).pipe(
      Effect.provideService(BoardCiRunner, runner),
      Effect.provideService(BoardDiskSpace, {
        freeBytes: (path) => Effect.sync(() => (checked.push(path), 0.5 * 1024 ** 3)),
      }),
    );
  }),
);

// T3O-126: a flaky test never stops a card; each flake becomes an auto-built bug card.
const flakeTitle = { title: "adds two numbers", file: "src/math.test.ts" };

const flakeCards = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter(
    (command): command is Extract<HarnessCommand, { type: "board.card.create" }> =>
      command.type === "board.card.create" &&
      (command as { externalRef?: { system: string } }).externalRef?.system === "t3o-flaky",
  );

it.effect(
  "T3O-126: a pass whose only failures are flaky passes, uses no fix and files a bug card",
  () =>
    Effect.gen(function* () {
      const { runner, calls } = yield* scriptedRunner([
        {
          result: "passed",
          failedIndex: null,
          results: {
            1: { summary: null, failures: [{ ...flakeTitle, detail: "expected 3", flaky: true }] },
          },
          flaky: { 1: [flakeTitle] },
        },
      ]);
      const subject = card("flaky-pass", review);
      yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual(yield* calls, 1);
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
          const commands = yield* h.commands;
          assert.isFalse(commands.some((command) => command.type === "board.card.select-step"));
          const actions = ciRecords(yield* h.decided).map((record) => record.payload.action);
          assert.isFalse(actions.some((action) => action.kind === "begin-fix"));
          const stepRecord = actions.find(
            (action) =>
              action.kind === "step" && action.index === 1 && action.step.status === "passed",
          );
          assert.deepStrictEqual(stepRecord?.kind === "step" ? stepRecord.step.flaky : undefined, [
            flakeTitle,
          ]);

          const created = flakeCards(commands);
          assert.lengthOf(created, 1);
          const create = created[0]!;
          assert.deepStrictEqual(create.labels, [BOARD_SEED_LABEL_IDS.bug]);
          assert.strictEqual(
            create.externalRef?.id,
            `${projectId}:src/math.test.ts › adds two numbers`,
          );
          assert.strictEqual(create.planReview?.unattended, true);
          assert.include(create.brief ?? "", "passed when re-run alone");
          assert.include(create.brief ?? "", "expected 3");
          const automation = commands.find(
            (command) =>
              command.type === "board.card.set-automation" && command.cardId === create.cardId,
          );
          assert.deepInclude(automation, {
            autoPlan: true,
            autoSignOff: true,
            autoBuild: true,
            autoMerge: false,
          });
          const moved = commands.find(
            (command) => command.type === "board.card.move" && command.cardId === create.cardId,
          );
          assert.strictEqual(moved?.type === "board.card.move" ? moved.toStage : null, "planning");
          assert.isTrue(
            commands.some(
              (command) =>
                command.type === "board.card.record-note" &&
                command.cardId === subject.id &&
                command.kind === "card-ci-flakes-filed",
            ),
          );
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect.each([
  { label: "Auto-merge off", merge: undefined, own: undefined, allowed: true },
  { label: "board-wide Auto-merge on", merge: { autoMerge: true }, own: undefined, allowed: false },
  { label: "the card's own Auto-merge on", merge: undefined, own: true, allowed: false },
])(
  "T3O-127: a flake card's own test may be inconclusive under load, with $label",
  ({ merge: mergeSettings, own, allowed }) =>
    Effect.gen(function* () {
      const { runner, requests } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
      const subject = card(`inconclusive-${String(allowed)}-${String(own)}`, review, {
        externalRef: {
          system: "t3o-flaky",
          id: `${projectId}:src/math.test.ts › adds two numbers`,
          url: null,
        },
        ...(own === undefined ? {} : { autoMergeSetting: own }),
      });
      const withMerge = settingsWith({
        building: [codexStep],
        globalMaxConcurrent: 3,
        ...(mergeSettings === undefined ? {} : { merge: mergeSettings }),
      });
      yield* withGovernor({ board: boardWith([subject]), settings: withMerge }, (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          const request = (yield* requests)[0]!;
          assert.strictEqual(request.notFlakyTitle, "src/math.test.ts › adds two numbers");
          assert.strictEqual(request.inconclusiveTargetAllowed === true, allowed);
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("T3O-129: a flake card's run request leaves its own target off the skip list", () =>
  Effect.gen(function* () {
    const { runner, requests } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const target = "src/math.test.ts › adds two numbers";
    const subject = card("load-sensitive-own", review, {
      externalRef: { system: "t3o-flaky", id: `${projectId}:${target}`, url: null },
    });
    const entry = (file: string, title: string) => ({
      key: `${file} › ${title}`,
      file,
      title,
      lastFlakedAt: NOW,
      cardKey: "T3O-1",
      flakes: 1,
      lastRunId: "run-0",
    });
    const config = {
      ...ciConfig(),
      loadSensitive: [
        entry("src/math.test.ts", "adds two numbers"),
        entry("e2e/a.spec.ts", "slow"),
      ],
    };
    yield* withGovernor({ board: boardWith([subject], config), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const request = (yield* requests)[0]!;
        assert.deepStrictEqual(request.loadSensitive, [{ file: "e2e/a.spec.ts", title: "slow" }]);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("T3O-126: a mixed step's fix sees only the real failures; its flake is still filed", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([
      {
        result: "failed",
        failedIndex: 1,
        results: {
          1: {
            summary: null,
            failures: [
              { title: "real break", file: "src/a.test.ts" },
              { ...flakeTitle, flaky: true },
            ],
          },
        },
      },
    ]);
    const subject = card("mixed", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const fixing = yield* live(h, subject.id);
        assert.strictEqual(fixing.ci?.phase, "fixing");
        assert.strictEqual(fixing.ci?.fixIssues, 1);
        const select = (yield* h.commands).find(
          (command) => command.type === "board.card.select-step",
        );
        if (select?.type !== "board.card.select-step") return assert.fail("no fix step");
        assert.include(select.prompt, "[s1-1] Test: real break");
        assert.notInclude(select.prompt, "[s1-2]");
        assert.include(select.prompt, "Flaky, not yours: leave alone.");
        assert.lengthOf(flakeCards(yield* h.commands), 1);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect.each([
  { label: "a clean worktree", worktreeDirty: false },
  { label: "only an untracked file in the worktree", worktreeDirty: "untracked" as const },
])(
  "T3O-126: the fix agent's flaky verdict with $label carries the same pass on from the next step",
  ({ worktreeDirty }) =>
    Effect.gen(function* () {
      const { runner, calls, requests } = yield* scriptedRunner([
        {
          result: "failed",
          failedIndex: 0,
          results: { 0: { summary: null, failures: [flakeTitle] } },
        },
        { result: "passed", failedIndex: null },
      ]);
      const subject = card(`agent-flaky-${String(worktreeDirty)}`, review);
      yield* withGovernor({ board: boardWith([subject]), settings, worktreeDirty }, (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          const fixing = yield* live(h, subject.id);
          assert.strictEqual(fixing.ci?.phase, "fixing");
          assert.strictEqual(fixing.ci?.fixAttempts, 1);
          const runId = fixing.ci!.runId;
          yield* h.pumpDomain(
            fixCompleted(
              subject.id,
              boardCiFixStepId(1, 1),
              {
                verdict: "flaky",
                issues: [{ id: "s0-1", status: "flaky", repro: "vp test src/math.test.ts" }],
              },
              2,
            ),
          );
          yield* h.reactor.drainCi;
          assert.strictEqual(yield* calls, 2);
          const resumed = (yield* requests)[1]!;
          // Only the step after the flake runs again, on the same pass.
          assert.deepStrictEqual(
            resumed.steps.map((step) => step.name),
            ["Test"],
          );
          assert.strictEqual(resumed.indexOffset, 1);
          assert.deepStrictEqual(resumed.knownFlaky, ["src/math.test.ts › adds two numbers"]);
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
          const records = ciRecords(yield* h.decided);
          assert.strictEqual(
            records.filter((record) => record.payload.action.kind === "start-pass").length,
            1,
          );
          const resume = records.find((record) => record.payload.action.kind === "flaky-resume");
          assert.isDefined(resume);
          assert.strictEqual(resume?.payload.card.ci?.fixAttempts, 0);
          assert.strictEqual(resume?.payload.card.ci?.flakyChecks, 1);
          const rewritten = records
            .map((record) => record.payload.action)
            .find(
              (action) =>
                action.kind === "step" &&
                action.runId === runId &&
                action.index === 0 &&
                action.step.status === "passed",
            );
          assert.deepStrictEqual(rewritten?.kind === "step" ? rewritten.step.flaky : undefined, [
            { ...flakeTitle, repro: "vp test src/math.test.ts", byAgent: true },
          ]);
          assert.isTrue(
            records.some((record) =>
              record.payload.settled.some(
                (entry) => entry.runId === runId && entry.outcome === "passed",
              ),
            ),
          );
          const created = flakeCards(yield* h.commands);
          assert.lengthOf(created, 1);
          assert.include(created[0]!.brief ?? "", "vp test src/math.test.ts");
          assert.include(created[0]!.brief ?? "", "CI fix agent");
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

// T3o (T3O-129): the agent's own words name a whole-step flake, so no script can match them.
it.effect("T3O-129: a whole-step flaky ruling marks its entry agent-worded", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([
      { result: "failed", failedIndex: 0, results: { 0: { summary: null, failures: [] } } },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card("whole-step-agent-worded", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const runId = (yield* live(h, subject.id)).ci!.runId;
        yield* h.pumpDomain(
          fixCompleted(
            subject.id,
            boardCiFixStepId(1, 1),
            {
              verdict: "flaky",
              issues: [{ id: "s0", status: "flaky", title: "the slow one", file: "src/x.ts" }],
            },
            2,
          ),
        );
        yield* h.reactor.drainCi;
        const rewritten = ciRecords(yield* h.decided)
          .map((record) => record.payload.action)
          .find(
            (action) =>
              action.kind === "step" &&
              action.runId === runId &&
              action.index === 0 &&
              action.step.status === "passed",
          );
        assert.deepStrictEqual(rewritten?.kind === "step" ? rewritten.step.flaky : undefined, [
          { title: "the slow one", file: "src/x.ts", byAgent: true, agentWorded: true },
        ]);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect.each([
  { label: "a failure the agent never called flaky", worktreeDirty: false, real: true },
  { label: "an uncommitted edit in the worktree", worktreeDirty: true, real: false },
])("T3O-126: a flaky verdict with $label re-runs the pass, counted", ({ worktreeDirty, real }) =>
  Effect.gen(function* () {
    const failures = real ? [flakeTitle, { title: "real break" }] : [flakeTitle];
    const { runner, requests } = yield* scriptedRunner([
      {
        result: "failed",
        failedIndex: 0,
        results: { 0: { summary: null, failures } },
        deferred: { 0: [{ file: "src/slow.test.ts", title: "boots" }] },
      },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card(`flaky-not-resumed-${String(worktreeDirty)}`, review);
    yield* withGovernor({ board: boardWith([subject]), settings, worktreeDirty }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        yield* h.pumpDomain(
          fixCompleted(
            subject.id,
            boardCiFixStepId(1, 1),
            { verdict: "flaky", issues: [{ id: "s0-1", status: "flaky" }] },
            2,
          ),
        );
        yield* h.reactor.drainCi;
        const rerun = (yield* requests)[1]!;
        assert.strictEqual(rerun.indexOffset ?? 0, 0);
        const records = ciRecords(yield* h.decided);
        assert.isUndefined(records.find((record) => record.payload.action.kind === "flaky-resume"));
        assert.strictEqual(
          records.filter((record) => record.payload.action.kind === "start-pass").length,
          2,
        );
        // T3o (T3O-129): the replaced run's deferrals are noted before the new pass starts.
        const deferredNotes = (yield* h.commands).filter(
          (command) =>
            command.type === "board.card.record-note" && command.kind === "card-ci-deferred",
        );
        assert.lengthOf(deferredNotes, 1);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect.each([
  {
    label: "a flaky step's rewrite to passed that never lands",
    failures: [flakeTitle],
    issues: [{ id: "s0-1", status: "flaky" as const }],
    rewriteFails: true,
    flakeCardCount: 1,
  },
  {
    label: "a whole-step flaky report with no test title",
    failures: [],
    issues: [{ id: "s0", status: "flaky" as const }],
    rewriteFails: false,
    flakeCardCount: 0,
  },
  {
    label: "a flake in the card's own diff",
    failures: [flakeTitle],
    issues: [{ id: "s0-1", status: "flaky" as const, inDiff: true }],
    rewriteFails: false,
    flakeCardCount: 0,
  },
])(
  "T3O-126: $label re-runs the pass, counted",
  ({ label, failures, issues, rewriteFails, flakeCardCount }) =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([
        { result: "failed", failedIndex: 0, results: { 0: { summary: null, failures } } },
        { result: "passed", failedIndex: null },
      ]);
      const subject = card(`flaky-unlanded-${label.replaceAll(/\W+/g, "-")}`, review);
      const failCommand = (command: BoardCommand) =>
        rewriteFails &&
        command.type === "board.card.record-ci" &&
        command.action.kind === "step" &&
        command.action.step.flaky !== undefined;
      yield* withGovernor({ board: boardWith([subject]), settings, failCommand }, (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          yield* h.pumpDomain(
            fixCompleted(subject.id, boardCiFixStepId(1, 1), { verdict: "flaky", issues }, 2),
          );
          yield* h.reactor.drainCi;
          const records = ciRecords(yield* h.decided);
          assert.isUndefined(
            records.find((record) => record.payload.action.kind === "flaky-resume"),
          );
          assert.strictEqual(
            records.filter((record) => record.payload.action.kind === "start-pass").length,
            2,
          );
          assert.lengthOf(flakeCards(yield* h.commands), flakeCardCount);
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("T3O-126: a flaky `more` covers the failures rolled into it, so the pass resumes", () =>
  Effect.gen(function* () {
    const failures = Array.from({ length: 32 }, (_, n) => ({
      title: `flake ${n + 1}`,
      file: "src/many.test.ts",
    }));
    const { runner } = yield* scriptedRunner([
      { result: "failed", failedIndex: 0, results: { 0: { summary: null, failures } } },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card("flaky-more", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const issues = [
          ...Array.from({ length: 29 }, (_, n) => ({
            id: `s0-${n + 1}`,
            status: "flaky" as const,
          })),
          { id: "more", status: "flaky" as const },
        ];
        yield* h.pumpDomain(
          fixCompleted(subject.id, boardCiFixStepId(1, 1), { verdict: "flaky", issues }, 2),
        );
        yield* h.reactor.drainCi;
        const records = ciRecords(yield* h.decided);
        const resume = records.find((record) => record.payload.action.kind === "flaky-resume");
        assert.isDefined(resume);
        const action = resume!.payload.action;
        assert.lengthOf(action.kind === "flaky-resume" ? action.titles : [], 32);
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        assert.isFalse(
          flakeCards(yield* h.commands).some((command) =>
            (command.externalRef?.id ?? "").includes(" more in "),
          ),
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect.each([
  { label: "on unchanged code, the re-run is told the tests it ruled flaky", committed: false },
  { label: "that commits, the re-run trusts none of its flaky rulings", committed: true },
])("T3O-126: after a counted fix $label", ({ committed }) =>
  Effect.gen(function* () {
    const { runner, requests } = yield* scriptedRunner([
      {
        result: "failed",
        failedIndex: 1,
        results: {
          1: { summary: null, failures: [{ title: "real break" }, flakeTitle] },
        },
      },
      { result: "passed", failedIndex: null },
    ]);
    const subject = card(`fixed-flaky-${String(committed)}`, review);
    yield* withGovernor(
      {
        board: boardWith([subject]),
        settings,
        ...(committed ? { latestBranchCommitIso: "2999-01-01T00:00:00.000Z" } : {}),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          yield* h.pumpDomain(
            fixCompleted(
              subject.id,
              boardCiFixStepId(1, 1),
              {
                verdict: "fixed",
                issues: [
                  { id: "s1-1", status: "resolved" },
                  { id: "s1-2", status: "flaky" },
                ],
              },
              2,
            ),
          );
          yield* h.reactor.drainCi;
          const rerun = (yield* requests)[1]!;
          assert.strictEqual(rerun.indexOffset ?? 0, 0);
          assert.deepStrictEqual(
            rerun.knownFlaky,
            committed ? undefined : ["src/math.test.ts › adds two numbers"],
          );
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
          assert.lengthOf(flakeCards(yield* h.commands), 1);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

// ── T3O-130: skipping a step of a running pass ─────────────────────────────

interface GatedRun {
  readonly started: Deferred.Deferred<void>;
  readonly done: Deferred.Deferred<"passed" | "failed">;
  readonly reported: Deferred.Deferred<void>;
}

/** A runner whose steps each run until the test settles them, reporting `running` first as
    the real one does. Parallel members run together; a cancel interrupts them. */
const gatedRunner = () => {
  const runs = new Map<string, Array<GatedRun>>();
  const attempts = new Map<string, number>();
  const requests: Array<BoardCiRunRequest> = [];
  const runOf = (name: string, attempt: number): GatedRun => {
    const list = runs.get(name) ?? [];
    runs.set(name, list);
    while (list.length <= attempt) {
      list.push({
        started: Deferred.makeUnsafe(),
        done: Deferred.makeUnsafe(),
        reported: Deferred.makeUnsafe(),
      });
    }
    return list[attempt]!;
  };
  const runner: BoardCiRunnerShape = {
    run: (request, emit) =>
      Effect.gen(function* () {
        requests.push(request);
        const groups: Array<
          Array<{ readonly def: BoardCiStepDefinition; readonly index: number }>
        > = [];
        for (const [index, def] of request.steps.entries()) {
          const last = groups.at(-1);
          if (def.parallel === true && last !== undefined) last.push({ def, index });
          else groups.push([{ def, index }]);
        }
        let failedIndex: number | null = null;
        for (const group of groups) {
          const failed = yield* Effect.forEach(
            group,
            ({ def, index }) =>
              Effect.gen(function* () {
                const attempt = attempts.get(def.name) ?? 0;
                attempts.set(def.name, attempt + 1);
                const run = runOf(def.name, attempt);
                const base = {
                  name: def.name,
                  command: def.command,
                  timeoutMinutes: def.timeoutMinutes,
                  ...(def.parallel === true ? { parallel: true } : {}),
                  startedAt: NOW,
                };
                yield* emit({
                  index,
                  step: { ...base, status: "running", finishedAt: null, exitCode: null, tail: "" },
                });
                yield* Deferred.succeed(run.started, undefined);
                const status = yield* Deferred.await(run.done);
                yield* emit({
                  index,
                  step: {
                    ...base,
                    status,
                    finishedAt: NOW,
                    exitCode: status === "failed" ? 1 : 0,
                    tail: status === "failed" ? "error: it broke" : "",
                  },
                });
                yield* Deferred.succeed(run.reported, undefined);
                return status === "failed" ? index : null;
              }),
            { concurrency: "unbounded" },
          );
          failedIndex ??= failed.find((index) => index !== null) ?? null;
          if (failedIndex !== null && request.stopOnFailure !== false) break;
        }
        return failedIndex === null
          ? { result: "passed" as const, failedIndex: null, ranAll: true }
          : { result: "failed" as const, failedIndex, exitCode: 1, ranAll: false };
      }),
  };
  return {
    runner,
    requests: () => requests,
    started: (name: string, attempt = 0) => Deferred.await(runOf(name, attempt).started),
    settle: (name: string, status: "passed" | "failed", attempt = 0) =>
      Deferred.succeed(runOf(name, attempt).done, status).pipe(
        Effect.andThen(Deferred.await(runOf(name, attempt).reported)),
      ),
  };
};

const SCRIPT_E2E: BoardCiStep = { ...SCRIPT_A, id: "e2e", name: "E2E", command: "vp e2e" };
const AUDIT: BoardCiStep = {
  kind: "agent",
  id: "audit",
  name: "Audit",
  parallel: false,
  prompt: "Audit it.",
  model: null,
  timeoutMinutes: 30,
};

const skipStep = (h: Harness, cardId: BoardCardId, stepIndex: number, skip = true) =>
  Effect.gen(function* () {
    const runId = (yield* live(h, cardId)).ci!.runId;
    return yield* h.reactor.skipCiStep({ cardId, runId, stepIndex, skip }, () => Effect.void);
  });

const passStatuses = (h: Harness, cardId: BoardCardId) =>
  h
    .ciPasses(cardId)
    .pipe(Effect.map((passes) => passes.at(-1)?.steps.map((step) => step.status) ?? []));

const ciAgentSelects = (commands: ReadonlyArray<HarnessCommand>, prefix: string) =>
  commands.filter(
    (command) =>
      command.type === "board.card.select-step" &&
      (command as { stepId: string }).stepId.startsWith(prefix),
  ) as unknown as ReadonlyArray<{ stepId: string; prompt: string }>;

it.effect("T3O-130: skipping a running script lets the pass pass and move on", () =>
  Effect.gen(function* () {
    const gated = gatedRunner();
    const subject = card("skip-running", review);
    const board = boardWith([subject], mixedConfig([SCRIPT_A, SCRIPT_B]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* gated.started("Lint");
        yield* gated.settle("Lint", "passed");
        yield* gated.started("Test");
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 1), { outcome: "skipped" });
        yield* h.reactor.drainCi;
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        assert.deepStrictEqual(yield* passStatuses(h, subject.id), ["passed", "skipped"]);
        const row = (yield* h.ciPasses(subject.id)).at(-1)!.steps[1]!;
        assert.strictEqual(row.note, "Skipped");
        assert.strictEqual((yield* h.ciPasses(subject.id)).at(-1)!.outcome, "passed");
        assert.lengthOf(gated.requests(), 1);
        const skips = ciRecords(yield* h.decided).filter(
          (record) => record.payload.activity?.kind === "card-ci-step-skip",
        );
        assert.lengthOf(skips, 1);
        assert.strictEqual(skips[0]!.payload.activity?.ciStepName, "Test");
        // The card has left CI: nothing more to skip.
        assert.deepStrictEqual(
          yield* h.reactor.skipCiStep(
            { cardId: subject.id, runId: "ci-any", stepIndex: 1, skip: true },
            () => Effect.void,
          ),
          { outcome: "not-in-ci" },
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
  }),
);

it.effect(
  "T3O-130: a pass whose step records were lost, with nothing skipped, is not held as all-skipped",
  () =>
    Effect.gen(function* () {
      // The runner passes but none of its step reports land, as when each record faults.
      const runner: BoardCiRunnerShape = {
        run: () => Effect.succeed({ result: "passed" as const, failedIndex: null, ranAll: true }),
      };
      const subject = card("skip-lost-records", review);
      const board = boardWith([subject], mixedConfig([SCRIPT_A]));
      yield* withGovernor({ board, settings }, (h) =>
        Effect.gen(function* () {
          yield* enterCi(h, subject, 1);
          yield* h.reactor.drainCi;
          const after = yield* live(h, subject.id);
          assert.notStrictEqual(after.ci?.stopReason, "Every step was skipped. Use Skip CI.");
          assert.strictEqual(after.stage, merge);
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("T3O-130: a later step marked mid-segment is restarted past when it starts", () =>
  Effect.gen(function* () {
    const gated = gatedRunner();
    const subject = card("skip-mark", review);
    const board = boardWith([subject], mixedConfig([SCRIPT_A, SCRIPT_B, SCRIPT_E2E]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* gated.started("Lint");
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 2), { outcome: "marked" });
        assert.deepStrictEqual((yield* live(h, subject.id)).ci?.skippedSteps, ["e2e"]);
        // Unskip and skip again: a mark is reversible until the step starts.
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 2, false), {
          outcome: "unskipped",
        });
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 2), { outcome: "marked" });
        yield* gated.settle("Lint", "passed");
        yield* gated.started("Test");
        yield* gated.settle("Test", "passed");
        yield* gated.started("E2E");
        yield* h.reactor.drainCi;
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        assert.deepStrictEqual(yield* passStatuses(h, subject.id), ["passed", "passed", "skipped"]);
        // The restart begins at the marked step's group, so nothing earlier re-ran.
        assert.lengthOf(gated.requests(), 1);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
  }),
);

it.effect("T3O-130: marked agent and forge steps are recorded skipped and never started", () =>
  Effect.gen(function* () {
    const gated = gatedRunner();
    const subject = card("skip-agent-forge", review);
    const board = boardWith([subject], mixedConfig([SCRIPT_A, AUDIT, FORGE, SCRIPT_B]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* gated.started("Lint");
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 1), { outcome: "marked" });
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 2), { outcome: "marked" });
        yield* gated.settle("Lint", "passed");
        yield* gated.started("Test");
        yield* gated.settle("Test", "passed");
        yield* h.reactor.drainCi;
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        assert.deepStrictEqual(yield* passStatuses(h, subject.id), [
          "passed",
          "skipped",
          "skipped",
          "passed",
        ]);
        assert.lengthOf(ciAgentSelects(yield* h.commands, "ci@"), 0);
        assert.lengthOf(yield* h.mergeStateProbes, 0);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
  }),
);

it.effect("T3O-130: skipping a running forge step drops its in-flight read", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("skip-forge", review, { pullRequest: prOpen as never });
    const forgeNext: BoardCiStep = { ...FORGE, id: "gh-next", name: "Next checks" };
    let state = mergeStateWith({ passed: 1, pending: 1, failed: 0 });
    let stuck = false;
    const asked = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    yield* withGovernor(
      {
        board: boardWith([subject], mixedConfig([SCRIPT_A, FORGE, forgeNext])),
        settings,
        pullRequest: foundPr,
        mergeStateOf: () => state,
        mergeStateGate: Effect.suspend(() =>
          stuck
            ? Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(answer)))
            : Effect.void,
        ),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.deepStrictEqual(
            (yield* live(h, subject.id)).ci?.steps.map((step) => step.status),
            ["passed", "running", "pending"],
          );
          // The first forge step's next read hangs, and the step is skipped meanwhile.
          stuck = true;
          yield* TestClock.adjust("30 seconds");
          yield* Deferred.await(asked);
          stuck = false;
          assert.deepStrictEqual(yield* skipStep(h, subject.id, 1), { outcome: "skipped" });
          yield* h.reactor.drain;
          assert.deepStrictEqual(
            (yield* live(h, subject.id)).ci?.steps.map((step) => step.status),
            ["passed", "skipped", "running"],
          );
          // The stale read answers green: it settles neither the skipped step nor the next one.
          state = mergeStateWith({ passed: 2, pending: 0, failed: 0 });
          yield* Deferred.succeed(answer, undefined);
          yield* h.reactor.drainCi;
          assert.deepStrictEqual(
            (yield* live(h, subject.id)).ci?.steps.map((step) => step.status),
            ["passed", "skipped", "running"],
          );
          assert.strictEqual(cardStage(yield* h.board, subject.id), ci);
          // The next step's own read then passes it, once.
          yield* h.reactor.sweep;
          yield* h.reactor.drainCi;
          assert.deepStrictEqual(yield* passStatuses(h, subject.id), [
            "passed",
            "skipped",
            "passed",
          ]);
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("T3O-130: a skipped agent step is abandoned and its late verdict changes nothing", () =>
  Effect.gen(function* () {
    const gated = gatedRunner();
    const subject = card("skip-agent", review);
    const board = boardWith([subject], mixedConfig([SCRIPT_A, AUDIT, SCRIPT_B]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* gated.started("Lint");
        yield* gated.settle("Lint", "passed");
        yield* h.reactor.drain;
        const runId = (yield* live(h, subject.id)).ci!.runId;
        assert.lengthOf(ciAgentSelects(yield* h.commands, "ci@"), 1);
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 1), { outcome: "skipped" });
        yield* h.reactor.drain;
        yield* gated.started("Test");
        // The agent's verdict arrives after the skip: refused, so no failure and no second run.
        yield* h.pumpDomain(
          fixCompleted(
            subject.id,
            boardCiAgentStepId(runId, 1),
            { verdict: "failed", summary: "Too late", failures: [] },
            2,
          ),
        );
        yield* h.reactor.drain;
        yield* gated.settle("Test", "passed");
        yield* h.reactor.drainCi;
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        assert.deepStrictEqual(yield* passStatuses(h, subject.id), ["passed", "skipped", "passed"]);
        assert.lengthOf(gated.requests(), 2);
        assert.lengthOf(ciAgentSelects(yield* h.commands, "ci-fix@"), 0);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
  }),
);

it.effect(
  "T3O-130: an agent step marked as it started fails nothing when its verdict ends it skipped",
  () =>
    Effect.gen(function* () {
      const gated = gatedRunner();
      const subject = card("mark-agent-race", review);
      const board = boardWith([subject], mixedConfig([SCRIPT_A, AUDIT, SCRIPT_B]));
      yield* withGovernor({ board, settings }, (h) =>
        Effect.gen(function* () {
          yield* enterCi(h, subject, 1);
          yield* gated.started("Lint");
          yield* gated.settle("Lint", "passed");
          yield* h.reactor.drain;
          const runId = (yield* live(h, subject.id)).ci!.runId;
          assert.lengthOf(ciAgentSelects(yield* h.commands, "ci@"), 1);
          // The race: a mark that landed before the running record leaves a running row marked.
          yield* Ref.update(h.model, (current) => ({
            ...current,
            board: {
              ...current.board!,
              cards: current.board!.cards.map((entry) =>
                entry.id === subject.id && entry.ci !== null
                  ? { ...entry, ci: { ...entry.ci, skippedSteps: [AUDIT.id] } }
                  : entry,
              ),
            },
          }));
          yield* h.pumpDomain(
            fixCompleted(
              subject.id,
              boardCiAgentStepId(runId, 1),
              { verdict: "failed", summary: "It broke", failures: [] },
              2,
            ),
          );
          yield* h.reactor.drain;
          assert.lengthOf(ciAgentSelects(yield* h.commands, "ci-fix@"), 0);
          yield* gated.started("Test");
          yield* gated.settle("Test", "passed");
          yield* h.reactor.drainCi;
          assert.deepStrictEqual(yield* passStatuses(h, subject.id), [
            "passed",
            "skipped",
            "passed",
          ]);
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        }),
      ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
    }),
);

const PARALLEL_B: BoardCiStep = { ...SCRIPT_B, parallel: true };

it.effect("T3O-130: skipping a parallel member restarts its group without it", () =>
  Effect.gen(function* () {
    const gated = gatedRunner();
    const subject = card("skip-parallel", review);
    const board = boardWith([subject], mixedConfig([SCRIPT_A, PARALLEL_B]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* gated.started("Lint");
        yield* gated.started("Test");
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 1), { outcome: "skipped" });
        yield* h.reactor.drain;
        yield* gated.started("Lint", 1);
        assert.deepStrictEqual(
          gated.requests()[1]?.steps.map((step) => step.name),
          ["Lint"],
        );
        yield* gated.settle("Lint", "passed", 1);
        yield* h.reactor.drainCi;
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        assert.deepStrictEqual(yield* passStatuses(h, subject.id), ["passed", "skipped"]);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
  }),
);

// The runner's slice is contiguous (`indexOffset` on the worker wire), so a mark splits its group.
it.effect("T3O-130: a step marked mid-group splits the group at the mark", () =>
  Effect.gen(function* () {
    const gated = gatedRunner();
    const subject = card("skip-mid-group", review);
    const typecheck: BoardCiStep = { ...SCRIPT_B, id: "tc", name: "Typecheck", parallel: true };
    const format: BoardCiStep = { ...SCRIPT_B, id: "fmt", name: "Format", parallel: true };
    const board = boardWith([subject], mixedConfig([SCRIPT_A, SCRIPT_B, typecheck, format]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* gated.started("Lint");
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 2), { outcome: "marked" });
        yield* gated.settle("Lint", "passed");
        yield* gated.started("Typecheck");
        yield* h.reactor.drain;
        yield* gated.settle("Test", "passed", 1);
        yield* gated.settle("Format", "passed", 1);
        yield* h.reactor.drainCi;
        // The restart runs Test alone, then Format: the mark splits its group for the visit.
        assert.deepStrictEqual(
          gated
            .requests()
            .map((request) => [request.indexOffset ?? 0, request.steps.map((step) => step.name)]),
          [
            [0, ["Lint", "Test", "Typecheck", "Format"]],
            [1, ["Test"]],
            [3, ["Format"]],
          ],
        );
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
        assert.deepStrictEqual(yield* passStatuses(h, subject.id), [
          "passed",
          "passed",
          "skipped",
          "passed",
        ]);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
  }),
);

it.effect("T3O-130: a skip never carries a pass past a parallel sibling's real failure", () =>
  Effect.gen(function* () {
    const gated = gatedRunner();
    const subject = card("skip-sibling-failed", review);
    const board = boardWith([subject], mixedConfig([SCRIPT_A, PARALLEL_B]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* gated.started("Test");
        yield* gated.settle("Lint", "failed");
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 1), { outcome: "skipped" });
        yield* h.reactor.drainCi;
        const fixing = yield* live(h, subject.id);
        assert.strictEqual(fixing.ci?.phase, "fixing");
        assert.lengthOf(gated.requests(), 1);
        const fixes = ciAgentSelects(yield* h.commands, "ci-fix@");
        assert.lengthOf(fixes, 1);
        assert.include(fixes[0]!.prompt, 'CI step "Lint" failed.');
        assert.include(fixes[0]!.prompt, 'Skipped by a human this visit: "Test".');
      }),
    ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
  }),
);

/** Mark step `index` as the runner's first report is dispatched, so the segment already runs. */
const markOnFirstReport = (index: number) => {
  const ref: { h: Harness | null; cardId: BoardCardId | null } = { h: null, cardId: null };
  const onDispatch = (command: HarnessCommand) => {
    const { h, cardId } = ref;
    if (
      h === null ||
      cardId === null ||
      command.type !== "board.card.record-ci" ||
      command.action.kind !== "step" ||
      command.action.index !== 0
    ) {
      return Effect.void;
    }
    ref.h = null;
    return Effect.asVoid(
      h.reactor.skipCiStep(
        { cardId, runId: command.action.runId, stepIndex: index, skip: true },
        () => Effect.void,
      ),
    );
  };
  return { ref, onDispatch };
};

it.effect(
  "T3O-130: a marked step that fails before its restart, even as a machine problem, fails nothing",
  () =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([
        { result: "failed", failedIndex: 2, exitCode: 127, headline: libraryHeadline },
      ]);
      const subject = card("skip-backstop", review);
      const mark = markOnFirstReport(2);
      const board = boardWith([subject], mixedConfig([SCRIPT_A, SCRIPT_B, SCRIPT_E2E]));
      yield* withGovernor({ board, settings, onDispatch: mark.onDispatch }, (h) =>
        Effect.gen(function* () {
          mark.ref.h = h;
          mark.ref.cardId = subject.id;
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
          assert.deepStrictEqual(yield* passStatuses(h, subject.id), [
            "passed",
            "passed",
            "skipped",
          ]);
          const actions = ciRecords(yield* h.decided).map((record) => record.payload.action);
          assert.isFalse(actions.some((action) => action.kind === "begin-fix"));
          assert.isFalse(
            actions.some((action) => action.kind === "finish-pass" && action.result !== "passed"),
          );
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect(
  "T3O-130: with Stop on failure No, a skipped failure beside a real one points the fix at the real one",
  () =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([
        { result: "failed", failedIndex: 1, alsoFailed: [2], exitCode: 1 },
      ]);
      const subject = card("skip-swap", review);
      const mark = markOnFirstReport(1);
      const board = boardWith([subject], noStopConfig([SCRIPT_A, SCRIPT_B, SCRIPT_E2E]));
      yield* withGovernor({ board, settings, onDispatch: mark.onDispatch }, (h) =>
        Effect.gen(function* () {
          mark.ref.h = h;
          mark.ref.cardId = subject.id;
          yield* enterCiAndRun(h, subject, 1);
          const fixing = yield* live(h, subject.id);
          assert.strictEqual(fixing.ci?.phase, "fixing");
          assert.deepStrictEqual(yield* passStatuses(h, subject.id), [
            "passed",
            "skipped",
            "failed",
          ]);
          const fixes = ciAgentSelects(yield* h.commands, "ci-fix@");
          assert.lengthOf(fixes, 1);
          assert.include(fixes[0]!.prompt, 'CI step "E2E" failed.');
          assert.include(fixes[0]!.prompt, 'Skipped by a human this visit: "Test".');
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect.each(["held", "stopped"] as const)(
  "T3O-130: a Retry from %s keeps (held) or clears (stopped) the visit's skips",
  (phase) =>
    Effect.gen(function* () {
      const { runner, calls } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
      const subject = card(`skip-retry-${phase}`, ci, {
        ci: {
          runId: "ci-old",
          entry: 1,
          fixAttempts: 0,
          maxFixAttempts: 2,
          phase,
          steps: [
            { id: "lint", name: "Lint", status: "skipped", startedAt: null, finishedAt: NOW },
            { id: "test", name: "Test", status: "cancelled", startedAt: null, finishedAt: null },
          ],
          stopReason: "Stopped by you. Retry CI to run it again.",
          // Every step is skipped: possible after a config edit carried the marks over.
          skippedSteps: ["lint", "test"],
        },
      });
      const board = boardWith([subject], mixedConfig([SCRIPT_A, SCRIPT_B]));
      yield* withGovernor({ board, settings }, (h) =>
        Effect.gen(function* () {
          yield* h.reactor.drain;
          assert.deepStrictEqual(yield* h.reactor.retryCi(subject.id), { outcome: "retried" });
          yield* h.reactor.drainCi;
          const after = yield* live(h, subject.id);
          if (phase === "held") {
            assert.strictEqual(yield* calls, 0);
            assert.strictEqual(after.ci?.phase, "held");
            assert.strictEqual(after.ci?.stopReason, "Every step was skipped. Use Skip CI.");
            assert.deepStrictEqual(after.ci?.skippedSteps, ["lint", "test"]);
          } else {
            assert.strictEqual(yield* calls, 1);
            assert.strictEqual(after.stage, merge);
          }
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("T3O-130: a step skip is refused outside a running pass, and for the last step", () =>
  Effect.gen(function* () {
    const gated = gatedRunner();
    const subject = card("skip-refused", review);
    const board = boardWith([subject], mixedConfig([SCRIPT_A]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          yield* h.reactor.skipCiStep(
            { cardId: subject.id, runId: "ci-none", stepIndex: 0, skip: true },
            () => Effect.void,
          ),
          { outcome: "not-in-ci" },
        );
        yield* enterCi(h, subject, 1);
        yield* gated.started("Lint");
        assert.deepStrictEqual(yield* skipStep(h, subject.id, 0), { outcome: "last-step" });
        assert.deepStrictEqual(
          yield* h.reactor.skipCiStep(
            { cardId: subject.id, runId: "ci-stale", stepIndex: 0, skip: true },
            () => Effect.void,
          ),
          { outcome: "not-running" },
        );
        yield* gated.settle("Lint", "passed");
        yield* h.reactor.drainCi;
        assert.strictEqual(cardStage(yield* h.board, subject.id), merge);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, gated.runner));
  }),
);

// T3o (T3O-155): an agent's restart, through the board_restart_ci tool.
const otherThread = ThreadId.make("thread-helper");
const plainRestart = { callerThreadId: otherThread, freshAttempts: false };

it.effect("an agent's restart replaces a running pass in the same entry, with no hold", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang", "hang"]);
    const subject = card("restart-running", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* h.reactor.drain;
        const before = (yield* live(h, subject.id)).ci!;
        assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
          outcome: "restarted",
          replaced: true,
        });
        const after = (yield* live(h, subject.id)).ci!;
        assert.notStrictEqual(after.runId, before.runId);
        assert.strictEqual(after.entry, before.entry);
        assert.strictEqual(after.fixAttempts, before.fixAttempts);
        assert.strictEqual(after.phase, "queued");
        const settled = ciRecords(yield* h.decided).flatMap((record) => record.payload.settled);
        assert.isTrue(
          settled.some((entry) => entry.runId === before.runId && entry.outcome === "interrupted"),
        );
        const commands = yield* h.commands;
        assert.isFalse(
          commands.some(
            (command) =>
              (command.type === "board.card.record-note" && command.kind === "card-ci-held") ||
              (command.type === "board.card.record-ci" &&
                command.action.kind === "finish-pass" &&
                command.action.runId === before.runId),
          ),
        );
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect(
  "a restart with fresh attempts abandons another thread's fix step and starts a new entry",
  () =>
    Effect.gen(function* () {
      const { runner } = yield* scriptedRunner([
        { result: "failed", failedIndex: 1, exitCode: 1 },
        "hang",
      ]);
      const subject = { ...card("restart-fresh", review), ciRoundTrips: 2 };
      yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          const fixing = (yield* live(h, subject.id)).ci!;
          assert.strictEqual(fixing.phase, "fixing");
          assert.strictEqual(fixing.fixAttempts, 1);
          const fixThread = boardCardStepState(yield* h.board, subject.id)!.threadId!;
          assert.deepStrictEqual(
            yield* h.reactor.restartCi(subject.id, {
              callerThreadId: otherThread,
              freshAttempts: true,
            }),
            { outcome: "restarted", replaced: true },
          );
          yield* h.reactor.drain;
          assert.strictEqual(stepStatus(yield* h.board, subject.id), "abandoned");
          assert.isTrue(
            (yield* h.commands).some(
              (command) => command.type === "thread.interrupt" && command.threadId === fixThread,
            ),
          );
          const fresh = (yield* live(h, subject.id)).ci!;
          assert.strictEqual(fresh.entry, fixing.entry + 1);
          assert.strictEqual(fresh.fixAttempts, 0);
          assert.strictEqual(fresh.roundTrips ?? 0, 0);
        }),
      ).pipe(Effect.provideService(BoardCiRunner, runner));
    }),
);

it.effect("a plain restart of a card out of fix attempts stops again with no fix agent", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([
      { result: "failed", failedIndex: 1 },
      { result: "failed", failedIndex: 1 },
    ]);
    const subject = card("restart-capped", review);
    const board = boardWith([subject], ciConfig({ maxFixAttempts: 0 }));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const stopped = (yield* live(h, subject.id)).ci!;
        assert.strictEqual(stopped.phase, "stopped");
        assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
          outcome: "restarted",
          replaced: false,
        });
        yield* h.reactor.drainCi;
        assert.strictEqual(yield* calls, 2);
        const again = (yield* live(h, subject.id)).ci!;
        assert.strictEqual(again.phase, "stopped");
        assert.strictEqual(again.entry, stopped.entry);
        const spawned = (yield* h.commands).filter((command) => command.type === "thread.spawn");
        assert.lengthOf(spawned, 0);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("the card's own CI fix step can't restart its CI, and nothing changes", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "failed", failedIndex: 1, exitCode: 1 }]);
    const subject = card("restart-own-fix", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const before = (yield* live(h, subject.id)).ci!;
        const fixThread = boardCardStepState(yield* h.board, subject.id)!.threadId!;
        for (const freshAttempts of [false, true]) {
          assert.deepStrictEqual(
            yield* h.reactor.restartCi(subject.id, { callerThreadId: fixThread, freshAttempts }),
            { outcome: "own-fix-step" },
          );
        }
        const after = (yield* live(h, subject.id)).ci!;
        assert.strictEqual(after.runId, before.runId);
        assert.strictEqual(after.phase, "fixing");
        assert.notStrictEqual(stepStatus(yield* h.board, subject.id), "abandoned");
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart that can't start a pass reports the hold's reason", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang"]);
    const subject = card("restart-held", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* h.reactor.drain;
        const noSteps = withBoardProjectConfigVersion({
          ...ciConfig(),
          ci: { ...ciConfig().ci, steps: [] },
        });
        yield* Ref.update(h.model, (model) => ({
          ...model,
          board: { ...model.board!, projectStageConfigs: { [projectId]: noSteps } },
        }));
        assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
          outcome: "held",
          reason: "This project's CI has no steps.",
        });
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart that abandons a fix agent and can't start a pass holds the old one", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "failed", failedIndex: 1, exitCode: 1 }]);
    const subject = card("restart-start-lost", review);
    let refuseStart = false;
    yield* withGovernor(
      {
        board: boardWith([subject]),
        settings,
        failCommand: (command) =>
          refuseStart &&
          command.type === "board.card.record-ci" &&
          command.action.kind === "start-pass",
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          const fixing = (yield* live(h, subject.id)).ci!;
          assert.strictEqual(fixing.phase, "fixing");
          refuseStart = true;
          assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
            outcome: "held",
            reason: "CI couldn't start a new pass.",
          });
          assert.strictEqual(stepStatus(yield* h.board, subject.id), "abandoned");
          const after = (yield* live(h, subject.id)).ci!;
          assert.strictEqual(after.runId, fixing.runId);
          assert.strictEqual(after.phase, "held");
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart of a settled pass that can't start reports the bare cause", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "failed", failedIndex: 1 }]);
    const subject = card("restart-held-settled", review);
    const board = boardWith([subject], ciConfig({ maxFixAttempts: 0 }));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.strictEqual((yield* live(h, subject.id)).ci!.phase, "stopped");
        yield* Ref.update(h.model, (model) => ({
          ...model,
          board: {
            ...model.board!,
            projectStageConfigs: {
              [projectId]: withBoardProjectConfigVersion({ ...ciConfig(), ci: { steps: [] } }),
            },
          },
        }));
        assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
          outcome: "held",
          reason: "This project's CI has no steps.",
        });
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("the card's own CI agent step can't restart the pass it is judging", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([{ result: "passed", failedIndex: null }]);
    const subject = card("restart-own-agent", review);
    const agentStep: BoardCiStep = {
      kind: "agent",
      id: "audit",
      name: "Migration review",
      parallel: false,
      prompt: "Check every migration is reversible.",
      model: null,
      timeoutMinutes: 20,
    };
    const board = boardWith([subject], mixedConfig([SCRIPT_A, agentStep]));
    yield* withGovernor({ board, settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        const before = (yield* live(h, subject.id)).ci!;
        const agentThread = boardCardStepState(yield* h.board, subject.id)!.threadId!;
        for (const freshAttempts of [false, true]) {
          assert.deepStrictEqual(
            yield* h.reactor.restartCi(subject.id, { callerThreadId: agentThread, freshAttempts }),
            { outcome: "own-agent-step" },
          );
        }
        assert.strictEqual((yield* live(h, subject.id)).ci!.runId, before.runId);
        assert.notStrictEqual(stepStatus(yield* h.board, subject.id), "abandoned");
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart is refused once CI passed", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner(["hang"]);
    const subject = card("restart-passed", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* enterCi(h, subject, 1);
        yield* h.reactor.drain;
        const current = yield* live(h, subject.id);
        yield* setCard(h, subject.id, { ...current, ci: { ...current.ci!, phase: "passed" } });
        assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
          outcome: "passed",
        });
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart with no room on the card's worker reports waiting for room", () =>
  Effect.gen(function* () {
    const { runner, calls } = yield* scriptedRunner([]);
    const subject = card("restart-no-room", review, {
      worktree: { ...readyWorktree("restart-no-room"), path: null, status: "reclaimed" },
    });
    const capacity = yield* makeFakeCapacity(roomForCards(1));
    capacity.external.set(BOARD_LOCAL_WORKER_ID, { cpuCores: 3, ramGiB: 0, diskGB: 0 });
    yield* withGovernor({ board: boardWith([subject]), settings, capacity }, (h) =>
      Effect.gen(function* () {
        yield* enterCiAndRun(h, subject, 1);
        assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
          outcome: "waiting-for-room",
        });
        assert.strictEqual(yield* calls, 0);
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart is refused on a card that left CI", () =>
  Effect.gen(function* () {
    const { runner } = yield* scriptedRunner([]);
    const subject = card("restart-not-in-ci", review);
    yield* withGovernor({ board: boardWith([subject]), settings }, (h) =>
      Effect.gen(function* () {
        yield* h.reactor.drain;
        assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
          outcome: "not-in-ci",
        });
      }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);

it.effect("a restart on a forge-checks project looks the pull request up again first", () =>
  Effect.gen(function* () {
    const runner = yield* passesScript;
    const subject = card("restart-forge", review);
    let opened = false;
    yield* withGovernor(
      {
        ...forgeCi(subject),
        pullRequestOf: () => (opened ? foundPr : null),
        mergeStateOf: () => mergeStateWith({ passed: 1, pending: 1, failed: 0 }),
      },
      (h) =>
        Effect.gen(function* () {
          yield* enterCiAndRun(h, subject, 1);
          assert.strictEqual((yield* live(h, subject.id)).ci?.stopReason, noOpenPr);
          opened = true;
          const lookups = (yield* h.pullRequestLookups).length;
          assert.deepStrictEqual(yield* h.reactor.restartCi(subject.id, plainRestart), {
            outcome: "restarted",
            replaced: false,
          });
          assert.isAbove((yield* h.pullRequestLookups).length, lookups);
          assert.strictEqual((yield* live(h, subject.id)).pullRequest?.number, foundPr.number);
        }),
    ).pipe(Effect.provideService(BoardCiRunner, runner));
  }),
);
