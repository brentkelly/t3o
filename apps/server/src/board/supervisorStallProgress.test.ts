/**
 * T3o: a stall episode ends on real progress (T3O-161). The tick's stall-progress step clears
 * `stallSince` through `clear-stall` on a todo advance or a commit unique to the card's branch,
 * never on thread output alone, and leaves a step that cannot progress alone.
 */
import {
  BoardCardId,
  boardCardStepState,
  ProviderInstanceId,
  ThreadId,
  type BoardCardStepState,
  type BoardState,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  aliveThreadShell,
  codexStep,
  makeBoardCard,
  readyWorktree,
  settingsWith,
  withGovernor,
} from "./supervisorHarness.testkit.ts";
import type { BoardThreadState } from "./ThreadGateway.ts";

/** One day before the TestClock epoch: decisively past any sane timeout, and —
    read as a `startedAt` — decisively past the output-signal shield ceiling
     too. */
const OVERDUE = "1969-12-31T00:00:00.000Z";
/** Exactly the TestClock "now": a maximally fresh life sign. */
const FRESH = "1970-01-01T00:00:00.000Z";
/** When an ordinary long-running step started: five minutes before the epoch,
    so the 60s timeout below is decisively exceeded while the step is still well
    inside the eight-window output-signal ceiling (eight minutes here). The two
    thresholds are separate questions and these fixtures keep them apart. */
const STARTED = "1969-12-31T23:55:00.000Z";
/** Exactly the output-signal ceiling: eight 60s windows before the epoch. */

const cardId = BoardCardId.make("card-sweep");
const threadId = ThreadId.make("thread-sweep");

/** A running unattended step started a day before the TestClock epoch, so a
    60s timeout is decisively exceeded unless a fresher life sign exists. */
const runningStep = (overrides?: Partial<BoardCardStepState>): BoardCardStepState => ({
  cardId,
  stepId: "building",
  stepLabel: "Building",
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
  prompt: "build it",
  providerInstanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-codex",
  mode: "build",
  runtimeMode: "auto",
  humanInLoop: false,
  maxAttempts: 3,
  timeoutMs: 60_000,
  threadId,
  status: "running",
  // slotHeld false keeps boot reconcile's slot-restore out of the picture —
  // the sweep's clock is what these tests isolate.
  slotHeld: false,
  forceStart: false,
  queuedBy: null,
  queuedDetail: null,
  startedAt: STARTED,
  updatedAt: STARTED,
  ...overrides,
});

/** A live shell for the step's thread, so boot reconcile resume-watches it
    instead of recovering it before the sweep under test ever runs. */
const aliveShells = (): ReadonlyMap<string, BoardThreadState> =>
  new Map([[String(threadId), aliveThreadShell(String(threadId))]]);

const boardWithStep = (step: BoardCardStepState): BoardState => ({
  cards: [
    makeBoardCard({
      id: "card-sweep",
      stage: "building",
      orderKey: "m",
      worktree: readyWorktree("card-sweep"),
    }),
  ],
  stepStates: [step],
  nextCardNumberByProject: {},
});

/** A cached todo whose list last advanced at `at` — the liveness signal
    that replaced the deleted `board_report_progress` watermark. */
const todoAdvancedAt = (at: string) => new Map([[String(threadId), { advancedAt: at }]]);

/** The thread's last OUTPUT — its newest assistant message or activity row.
    The life sign the sweep never had. */
const threadSignalAt = (at: string) => new Map([[String(threadId), at]]);

const stallSinceOf = (board: BoardState) => boardCardStepState(board, cardId)?.stallSince;

// Attended, so the timeout sweep that rides the same tick never nudges the step.
const stalledStep = (overrides?: Partial<BoardCardStepState>) =>
  runningStep({ humanInLoop: true, stallSince: OVERDUE, ...overrides });

const run = (
  input: {
    readonly step: BoardCardStepState;
    readonly threadTodos?: ReadonlyMap<string, { readonly advancedAt: string | null }>;
    readonly threadSignals?: ReadonlyMap<string, string>;
    readonly latestBranchCommitIso?: string;
  },
  expected: string | undefined,
) =>
  withGovernor(
    {
      board: boardWithStep(input.step),
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
      initialShells: aliveShells(),
      ...(input.threadTodos === undefined ? {} : { threadTodos: input.threadTodos }),
      ...(input.threadSignals === undefined ? {} : { threadSignals: input.threadSignals }),
      ...(input.latestBranchCommitIso === undefined
        ? {}
        : { latestBranchCommitIso: input.latestBranchCommitIso }),
    },
    ({ reactor, board }) =>
      Effect.gen(function* () {
        yield* reactor.sweep;
        assert.strictEqual(stallSinceOf(yield* board), expected);
      }),
  );

it.effect("a todo advance after the stall began ends the episode", () =>
  run({ step: stalledStep(), threadTodos: todoAdvancedAt(FRESH) }, undefined),
);

it.effect("a commit on the card's branch after the stall began ends the episode", () =>
  run({ step: stalledStep(), latestBranchCommitIso: FRESH }, undefined),
);

it.effect("thread output alone does not", () =>
  run({ step: stalledStep(), threadSignals: threadSignalAt(FRESH) }, OVERDUE),
);

it.effect("progress older than the stall does not", () =>
  run(
    { step: stalledStep({ stallSince: STARTED }), threadTodos: todoAdvancedAt(OVERDUE) },
    STARTED,
  ),
);

it.effect("a step that cannot progress is left alone", () =>
  run(
    {
      step: stalledStep({ status: "stalled", stalledReason: "waiting-retry", retryAt: FRESH }),
      threadTodos: todoAdvancedAt(FRESH),
    },
    OVERDUE,
  ),
);
