/**
 * A human stop sticks, and every parked step frees its concurrency slot. Driven through the live
 * reactor against the stateful engine double (`withGovernor`): the behaviour spans the interrupt
 * handler, the decider, the governor's slot accounting and boot reconciliation.
 */
import {
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  boardCardStepState,
  ProviderInstanceId,
  ThreadId,
  type BoardCardStepState,
  type BoardState,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { BOARD_STEP_RESUME_NUDGE } from "./supervisor.ts";
import {
  aliveThreadShell,
  buildingCard,
  cardHumanInLoopUpdated,
  cardMoved,
  codexStep,
  humanTurnStartRequested,
  idleThreadShell,
  makeBoardCard,
  movedToBuilding,
  NOW,
  readyWorktree,
  settingsWith,
  stepCompleted,
  stepRequeued,
  stepStatus,
  turnCompleted,
  turnInterruptRequested,
  userInputRequested,
  withGovernor,
  type Harness,
  type HarnessCommand,
} from "./supervisorHarness.testkit.ts";

const codex = ProviderInstanceId.make("codex");

/** One unattended build card, the shape every stop test starts from. */
const oneBuildCard = (id: string, globalMaxConcurrent = 3) => ({
  board: { cards: [buildingCard(id, "m")], nextCardNumberByProject: {} },
  settings: settingsWith({ building: [codexStep], globalMaxConcurrent }),
});

/** Drive a card into a running, unattended build step and hand back its thread.
    Every test here starts from exactly this state. */
const startBuild = (h: Pick<Harness, "pumpDomain" | "board">, id: string, sequence = 1) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(movedToBuilding(buildingCard(id, "m"), sequence));
    const state = boardCardStepState(yield* h.board, BoardCardId.make(id));
    assert.strictEqual(state?.status, "running");
    assert.strictEqual(state?.humanInLoop, false);
    assert.isNotNull(state?.threadId);
    return state!.threadId!;
  });

const commandTypes = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.map((command) => command.type);

/** Every turn the board drove into a thread: a spawn's first turn, or a send
    into a thread that already exists. */
const turnsOf = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter(
    (command): command is Extract<HarnessCommand, { type: "thread.spawn" | "thread.send" }> =>
      command.type === "thread.spawn" || command.type === "thread.send",
  );

// ── Bug 1: the stop sticks ────────────────────────────────────────────────

it.effect(
  "a human interrupt parks an unattended build step, frees its slot, and the trailing turn.completed does not un-park it",
  () =>
    withGovernor(oneBuildCard("stop"), ({ pumpDomain, pumpRuntime, board, slots, commands }) =>
      Effect.gen(function* () {
        const threadId = yield* startBuild({ pumpDomain, board }, "stop");
        assert.strictEqual(yield* slots.heldTotal, 1);

        yield* pumpDomain(turnInterruptRequested(threadId, 2));

        const paused = boardCardStepState(yield* board, BoardCardId.make("stop"));
        assert.strictEqual(paused?.status, "paused");
        // Bug 2's half, on the stop path: nothing is running, so the worker is
        // given back rather than held until somebody notices.
        assert.strictEqual(paused?.slotHeld, false);
        assert.strictEqual(yield* slots.heldTotal, 0);

        // THE headline regression. The interrupted turn's completion arrives a
        // beat later; before this it fell through to `recoverStep` and nudged
        // the agent straight back to work.
        yield* pumpRuntime(turnCompleted(threadId));

        assert.strictEqual(stepStatus(yield* board, BoardCardId.make("stop")), "paused");
        assert.notInclude(commandTypes(yield* commands), "board.card.recover-step");
      }),
    ),
);

it.effect("pausing charges no stall, no attempt and no recovery budget", () =>
  withGovernor(oneBuildCard("budget"), ({ pumpDomain, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "budget");
      const before = boardCardStepState(yield* board, BoardCardId.make("budget"));

      yield* pumpDomain(turnInterruptRequested(threadId, 2));

      const paused = boardCardStepState(yield* board, BoardCardId.make("budget"));
      assert.strictEqual(paused?.status, "paused");
      // The human asked for this, so it is not a stall and it spends none of
      // the recovery ladder — otherwise stopping a card twice would escalate it.
      assert.strictEqual(paused?.stallCount, before?.stallCount);
      assert.strictEqual(paused?.attempt, before?.attempt);
      assert.strictEqual(paused?.stageEntryRecoveries, before?.stageEntryRecoveries);
      assert.strictEqual(paused?.threadId, threadId);
    }),
  ),
);

it.effect("pausing re-interrupts a turn the projection still shows as live", () =>
  withGovernor(oneBuildCard("race"), ({ pumpDomain, board, shells, commands }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "race");
      yield* Ref.update(
        shells,
        (current) => new Map([...current, [String(threadId), aliveThreadShell(String(threadId))]]),
      );

      yield* pumpDomain(turnInterruptRequested(threadId, 2));

      // Closes the ordering race against `recoverStep`: if `turn.completed` was
      // processed first, a fresh nudge turn is already running, and a step that
      // says `Paused` while an agent works is the lie this exists to prevent.
      const interrupts = (yield* commands).filter((command) => command.type === "thread.interrupt");
      assert.strictEqual(interrupts.length, 1);
    }),
  ),
);

/**
 * A running, unattended build step one stall short of `maxAttempts`, where the next unproductive
 * stop escalates. Seeded, because driving it takes `maxAttempts` unrelated recovery cycles.
 */
const atTheCeiling = (
  id: string,
  status: BoardCardStepState["status"] = "running",
): BoardCardStepState => ({
  cardId: BoardCardId.make(id),
  stepId: "building",
  stepLabel: "Building",
  stageLabel: "Building",
  attempt: 1,
  stallCount: 2,
  stageEntryRecoveries: 0,
  humanTurnAt: null,
  lastNudgeAt: null,
  baseTipAtRoundStart: null,
  lastError: null,
  awaitingReason: "question",
  stalledReason: "gave-up",
  retryAt: null,
  prompt: "build it",
  providerInstanceId: codex,
  model: "gpt-5-codex",
  mode: "build",
  runtimeMode: "auto",
  humanInLoop: false,
  maxAttempts: 3,
  timeoutMs: 60_000,
  threadId: ThreadId.make(`thread-${id}`),
  status,
  // The escalation gives the slot back itself; starting at false keeps this
  // test's slot assertion about the PAUSE and nothing else.
  slotHeld: false,
  forceStart: false,
  queuedBy: null,
  queuedDetail: null,
  startedAt: NOW,
  updatedAt: NOW,
});

it.effect("a park that paused a step while its worker was away stops the turn on return", () =>
  withGovernor(
    {
      board: {
        cards: [
          {
            ...makeBoardCard({
              id: "parked-away",
              stage: "building",
              orderKey: "m",
              worktree: readyWorktree("parked-away"),
            }),
            suspension: { kind: "later", at: NOW, until: null, resumeStep: true },
          },
        ],
        stepStates: [atTheCeiling("parked-away", "paused")],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
      initialShells: new Map([["thread-parked-away", aliveThreadShell("thread-parked-away")]]),
    },
    ({ board, commands, reactor }) =>
      Effect.gen(function* () {
        yield* reactor.reconcile;
        yield* reactor.drain;
        const interrupts = (yield* commands).filter(
          (command) => command.type === "thread.interrupt",
        );
        // The harness reconciles at boot and again here; each finds the turn still running.
        assert.isAbove(interrupts.length, 0);
        const state = boardCardStepState(yield* board, BoardCardId.make("parked-away"));
        assert.strictEqual(state?.status, "paused");
      }),
  ),
);

it.effect("a human stop still parks the card when an escalation won the ordering race", () =>
  withGovernor(
    {
      board: {
        cards: [
          makeBoardCard({
            id: "lost-stop",
            stage: "building",
            orderKey: "m",
            worktree: readyWorktree("lost-stop"),
          }),
        ],
        stepStates: [atTheCeiling("lost-stop")],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
      initialShells: new Map([["thread-lost-stop", idleThreadShell("thread-lost-stop")]]),
    },
    ({ pumpDomain, pumpRuntime, board, slots }) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-lost-stop");

        // The reverse interleaving: both streams merge into one worker with no ordering
        // guarantee, so `turn.completed` can arrive BEFORE the interrupt, and with no ladder
        // budget left would escalate.
        yield* pumpRuntime(turnCompleted(threadId));
        assert.strictEqual(stepStatus(yield* board, BoardCardId.make("lost-stop")), "stalled");

        yield* pumpDomain(turnInterruptRequested(threadId, 2));

        // The human's Stop is authoritative over an escalation that landed a
        // beat earlier: they get the neutral `Paused` they asked for, not the
        // loud "Needs a human" chip. Before this the pause guard refused a
        // `stalled` step and the Stop was dropped on the floor.
        assert.strictEqual(stepStatus(yield* board, BoardCardId.make("lost-stop")), "paused");
        // The escalation already released the slot; the pause must not release a
        // second one — an undercount is as damaging as a leak.
        assert.strictEqual(yield* slots.heldTotal, 0);
      }),
  ),
);

it.effect("a paused step is never nudged by the timeout sweep", () =>
  withGovernor(oneBuildCard("sweep"), ({ pumpDomain, board, commands, reactor }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "sweep");
      yield* pumpDomain(turnInterruptRequested(threadId, 2));

      // The sweep enforces `timeoutMs` on unattended running steps; a paused one
      // is not running, and driving it would be the board undoing a human stop
      // on a timer.
      yield* reactor.sweep;
      yield* reactor.drain;

      assert.strictEqual(stepStatus(yield* board, BoardCardId.make("sweep")), "paused");
      assert.notInclude(commandTypes(yield* commands), "board.card.recover-step");
    }),
  ),
);

it.effect("boot reconciliation leaves a paused step alone and restores no slot", () =>
  withGovernor(oneBuildCard("reboot"), ({ pumpDomain, board, slots, reactor, commands }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "reboot");
      yield* pumpDomain(turnInterruptRequested(threadId, 2));
      assert.strictEqual(yield* slots.heldTotal, 0);

      yield* reactor.reconcile;
      yield* reactor.drain;

      assert.strictEqual(stepStatus(yield* board, BoardCardId.make("reboot")), "paused");
      // A paused step released its slot, so reconcile must not re-take one — an
      // over-count halves throughput exactly as a leak does.
      assert.strictEqual(yield* slots.heldTotal, 0);
      assert.notInclude(commandTypes(yield* commands), "board.card.recover-step");
    }),
  ),
);

// ── The board's own interrupts are not a human stop ───────────────────────

it.effect("the board interrupting a thread it abandoned does not pause the card", () =>
  withGovernor(oneBuildCard("abandon"), ({ pumpDomain, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "abandon");
      // A drag out of Building: the reactor settles the leftover step abandoned
      // and interrupts its thread, which emits the very same event a human Stop
      // does. Reading that as a human stop would park a card that has moved on.
      const moved = makeBoardCard({ id: "abandon", stage: "review", orderKey: "m" });
      yield* pumpDomain(cardMoved(moved, "building", "review", 2));

      yield* pumpDomain(turnInterruptRequested(threadId, 3));

      assert.notStrictEqual(stepStatus(yield* board, BoardCardId.make("abandon")), "paused");
    }),
  ),
);

// ── Getting back out ──────────────────────────────────────────────────────

it.effect("a human turn in the paused step's thread resumes it and re-takes the slot", () =>
  withGovernor(oneBuildCard("typed"), ({ pumpDomain, board, slots }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "typed");
      yield* pumpDomain(turnInterruptRequested(threadId, 2));
      assert.strictEqual(yield* slots.heldTotal, 0);

      // The human typed in the thread themselves, so the agent is ALREADY
      // working: rendering `Queued` here would be a lying label, and the step
      // takes its slot rather than asking for one.
      yield* pumpDomain(humanTurnStartRequested(threadId, 3));

      const resumed = boardCardStepState(yield* board, BoardCardId.make("typed"));
      assert.strictEqual(resumed?.status, "running");
      assert.strictEqual(resumed?.slotHeld, true);
      assert.strictEqual(yield* slots.heldTotal, 1);
    }),
  ),
);

it.effect("Resume sends a paused step through the queue and nudges its EXISTING thread", () =>
  withGovernor(oneBuildCard("resume"), ({ pumpDomain, board, shells, slots, commands }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "resume");
      // The thread has to still EXIST for the resume to reuse it; a gone
      // thread falls through to an ordinary spawn, which is the right
      // recovery and a different test's business.
      yield* Ref.update(
        shells,
        (current) => new Map([...current, [String(threadId), idleThreadShell(String(threadId))]]),
      );
      yield* pumpDomain(turnInterruptRequested(threadId, 2));
      const paused = boardCardStepState(yield* board, BoardCardId.make("resume"));
      assert.strictEqual(paused?.status, "paused");

      const spawnsBefore = commandTypes(yield* commands).filter(
        (type) => type === "thread.spawn",
      ).length;

      // The card's Resume button: back to `queued`, holding no slot, and the
      // governor admits it the ordinary way.
      yield* pumpDomain(stepRequeued(paused!, 3));

      const admitted = boardCardStepState(yield* board, BoardCardId.make("resume"));
      assert.strictEqual(admitted?.status, "running");
      assert.strictEqual(admitted?.threadId, threadId);
      assert.strictEqual(yield* slots.heldTotal, 1);

      // No SECOND thread, and no full step prompt: the agent's context, todo
      // list and half-finished work all live in the thread it already has.
      const after = yield* commands;
      assert.strictEqual(
        commandTypes(after).filter((type) => type === "thread.spawn").length,
        spawnsBefore,
      );
      const turns = turnsOf(after);
      assert.strictEqual(turns.at(-1)?.type, "thread.send");
      assert.strictEqual(turns.at(-1)?.text, BOARD_STEP_RESUME_NUDGE);
    }),
  ),
);

it.effect("Resume while the board is full waits queued on its EXISTING thread (T3O-65)", () =>
  withGovernor(
    {
      board: {
        cards: [buildingCard("full-a", "a"), buildingCard("full-b", "b")],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 1 }),
      // T3o: room for one card on `local` (T3O-86).
      capacityFor: 1,
    },
    ({ pumpDomain, board, shells, commands }) =>
      Effect.gen(function* () {
        const threadA = yield* startBuild({ pumpDomain, board }, "full-a");
        yield* pumpDomain(movedToBuilding(buildingCard("full-b", "b"), 2));
        yield* Ref.update(
          shells,
          (current) => new Map([...current, [String(threadA), idleThreadShell(String(threadA))]]),
        );
        // A pauses, and B takes the only slot it gave back.
        yield* pumpDomain(turnInterruptRequested(threadA, 3));
        const paused = boardCardStepState(yield* board, BoardCardId.make("full-a"));
        assert.strictEqual(paused?.status, "paused");
        assert.strictEqual(stepStatus(yield* board, BoardCardId.make("full-b")), "running");

        // Resume with the board full: the governor records the limit holding A,
        // and that record must not cost A its conversation.
        yield* pumpDomain(stepRequeued(paused!, 4));
        const waiting = boardCardStepState(yield* board, BoardCardId.make("full-a"));
        assert.strictEqual(waiting?.status, "queued");
        assert.isNotNull(waiting?.queuedBy);
        assert.strictEqual(waiting?.threadId, threadA);

        const spawnsBefore = commandTypes(yield* commands).filter(
          (type) => type === "thread.spawn",
        ).length;
        yield* pumpDomain(
          stepCompleted(
            BoardCardId.make("full-b"),
            "succeeded",
            5,
            String(BOARD_SEED_STAGE_IDS.building),
          ),
        );

        const admitted = boardCardStepState(yield* board, BoardCardId.make("full-a"));
        assert.strictEqual(admitted?.status, "running");
        assert.strictEqual(admitted?.threadId, threadA);
        const after = yield* commands;
        assert.strictEqual(
          commandTypes(after).filter((type) => type === "thread.spawn").length,
          spawnsBefore,
        );
        assert.strictEqual(turnsOf(after).at(-1)?.text, BOARD_STEP_RESUME_NUDGE);
      }),
  ),
);

it.effect("Resume continues a paused PLANNING conversation rather than restarting it", () =>
  withGovernor(
    {
      board: {
        cards: [makeBoardCard({ id: "plan", stage: "planning", orderKey: "m" })],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({
        building: [codexStep],
        planning: codexStep,
        planningHumanInLoop: true,
        globalMaxConcurrent: 3,
      }),
    },
    ({ pumpDomain, board, shells, slots, commands }) =>
      Effect.gen(function* () {
        yield* pumpDomain(
          cardMoved(
            makeBoardCard({ id: "plan", stage: "planning", orderKey: "m" }),
            "sprint",
            "planning",
            1,
          ),
        );
        const running = boardCardStepState(yield* board, BoardCardId.make("plan"));
        assert.strictEqual(running?.status, "running");
        // A plan-mode step holds no slot at all, so the only thing Resume
        // has to get right here is the CONVERSATION.
        assert.strictEqual(running?.mode, "plan");
        assert.strictEqual(yield* slots.heldTotal, 0);
        const threadId = running!.threadId!;
        yield* Ref.update(
          shells,
          (current) => new Map([...current, [String(threadId), idleThreadShell(String(threadId))]]),
        );

        yield* pumpDomain(turnInterruptRequested(threadId, 2));
        const paused = boardCardStepState(yield* board, BoardCardId.make("plan"));
        assert.strictEqual(paused?.status, "paused");
        const spawnsBefore = commandTypes(yield* commands).filter(
          (type) => type === "thread.spawn",
        ).length;

        // Nothing withholds a plan step, so `queued` was unreachable before
        // this — and a schedule pass that skipped it would wedge the card in
        // the queue with nobody left to admit it.
        yield* pumpDomain(stepRequeued(paused!, 3));

        const resumed = boardCardStepState(yield* board, BoardCardId.make("plan"));
        assert.strictEqual(resumed?.status, "running");
        assert.strictEqual(resumed?.threadId, threadId);
        assert.strictEqual(
          commandTypes(yield* commands).filter((type) => type === "thread.spawn").length,
          spawnsBefore,
        );
      }),
  ),
);

it.effect("a step admitted out of the queue is not instantly overdue", () =>
  withGovernor(oneBuildCard("nudged-at"), ({ pumpDomain, board, shells }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "nudged-at");
      yield* Ref.update(
        shells,
        (current) => new Map([...current, [String(threadId), idleThreadShell(String(threadId))]]),
      );
      yield* pumpDomain(turnInterruptRequested(threadId, 2));
      const paused = boardCardStepState(yield* board, BoardCardId.make("nudged-at"));

      yield* pumpDomain(stepRequeued(paused!, 3));

      // `sweepTimeouts` measures from `lastNudgeAt` in preference to
      // `startedAt`, so a step that sat queued for hours would be overdue the
      // instant it was admitted if admission did not move it.
      const admitted = boardCardStepState(yield* board, BoardCardId.make("nudged-at"));
      assert.strictEqual(admitted?.lastNudgeAt, admitted?.startedAt);
    }),
  ),
);

// ── Bug 2: a step parked on a QUESTION frees its slot too ─────────────────

it.effect("a card parked on a question frees capacity for the next card", () =>
  withGovernor(
    {
      board: {
        cards: [buildingCard("card-a", "a"), buildingCard("card-b", "b")],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 1 }),
      // T3o: room for one card on `local` (T3O-86).
      capacityFor: 1,
    },
    ({ pumpDomain, pumpRuntime, board, slots }) =>
      Effect.gen(function* () {
        yield* pumpDomain(movedToBuilding(buildingCard("card-a", "a"), 1));
        yield* pumpDomain(movedToBuilding(buildingCard("card-b", "b"), 2));
        const queued = yield* board;
        assert.strictEqual(stepStatus(queued, BoardCardId.make("card-b")), "queued");
        const threadA = boardCardStepState(queued, BoardCardId.make("card-a"))?.threadId;
        assert.isNotNull(threadA);

        // card-a's agent asks a question. Nobody is working on it from here on,
        // and before this it went on holding the only slot for as long as the
        // question went unanswered.
        yield* pumpRuntime(userInputRequested(threadA!));

        const parked = yield* board;
        assert.strictEqual(stepStatus(parked, BoardCardId.make("card-a")), "awaiting-input");
        assert.strictEqual(boardCardStepState(parked, BoardCardId.make("card-a"))?.slotHeld, false);
        // The freed slot flows to the queue within a beat, not at the next step
        // boundary — that is what the release is for.
        assert.strictEqual(stepStatus(parked, BoardCardId.make("card-b")), "running");
        assert.strictEqual(yield* slots.heldTotal, 1);
        // Its room went with it: card-a is light now.
        assert.isFalse(
          parked.cards.find((card) => card.id === "card-a")?.resources?.grant?.heavy ?? true,
        );
      }),
  ),
);

it.effect("slot accounting returns to zero across park → resume → settle", () =>
  withGovernor(oneBuildCard("balance"), ({ pumpDomain, pumpRuntime, board, slots }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "balance");
      assert.strictEqual(yield* slots.heldTotal, 1);

      yield* pumpRuntime(userInputRequested(threadId));
      // Both halves: the persisted flag on the row, which is what the settle
      // path reads, and the in-memory count the governor caps against.
      assert.strictEqual(
        boardCardStepState(yield* board, BoardCardId.make("balance"))?.slotHeld,
        false,
      );
      assert.strictEqual(yield* slots.heldTotal, 0);

      // The human answers, so the step is running again and takes a slot back.
      yield* pumpDomain(humanTurnStartRequested(threadId, 2));
      assert.strictEqual(yield* slots.heldTotal, 1);

      // …and releases it exactly once at the terminal outcome. A second release
      // here would floor at zero and silently under-count throughput forever.
      yield* pumpDomain(
        stepCompleted(
          BoardCardId.make("balance"),
          "succeeded",
          3,
          String(BOARD_SEED_STAGE_IDS.building),
        ),
      );
      assert.strictEqual(yield* slots.heldTotal, 0);
      assert.strictEqual(yield* slots.heldFor(codex), 0);
    }),
  ),
);

// ── A stop pauses, and leaves the card's stance alone ─────────────

/** The card override on the live read model, which is what the next stage
    entry and every resumed step read. */
const cardHumanInLoop = (board: BoardState, id: string) =>
  board.cards.find((candidate) => candidate.id === BoardCardId.make(id))?.humanInLoop ?? null;

it.effect("stopping an unattended step pauses it and leaves the card unattended (T3O-76)", () =>
  withGovernor(oneBuildCard("handover"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "handover");
      assert.isNull(cardHumanInLoop(yield* board, "handover"));

      yield* pumpDomain(turnInterruptRequested(threadId, 2));

      // Only the card's own toggle sets human-in-the-loop; a Stop pauses and
      // nothing else.
      const stopped = yield* board;
      assert.strictEqual(stepStatus(stopped, BoardCardId.make("handover")), "paused");
      assert.isNull(cardHumanInLoop(stopped, "handover"));
      assert.strictEqual(
        boardCardStepState(stopped, BoardCardId.make("handover"))?.humanInLoop,
        false,
      );
      assert.notInclude(commandTypes(yield* commands), "board.card.update");
    }),
  ),
);

it.effect("stopping a step on a card set to unattended keeps that explicit choice", () =>
  withGovernor(
    {
      board: { cards: [buildingCard("explicit", "m", false)], nextCardNumberByProject: {} },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
    },
    ({ pumpDomain, board, commands }) =>
      Effect.gen(function* () {
        yield* pumpDomain(movedToBuilding(buildingCard("explicit", "m", false), 1));
        const running = boardCardStepState(yield* board, BoardCardId.make("explicit"));
        assert.strictEqual(running?.humanInLoop, false);

        yield* pumpDomain(turnInterruptRequested(running!.threadId!, 2));

        const stopped = yield* board;
        assert.strictEqual(stepStatus(stopped, BoardCardId.make("explicit")), "paused");
        assert.strictEqual(
          stopped.cards.find((card) => card.id === BoardCardId.make("explicit"))?.humanInLoop,
          false,
        );
        assert.notInclude(commandTypes(yield* commands), "board.card.update");
      }),
  ),
);

it.effect("stopping a human-in-the-loop step leaves the card override alone", () =>
  withGovernor(
    {
      board: { cards: [buildingCard("already", "m", true)], nextCardNumberByProject: {} },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
    },
    ({ pumpDomain, board, commands }) =>
      Effect.gen(function* () {
        yield* pumpDomain(movedToBuilding(buildingCard("already", "m", true), 1));
        const running = boardCardStepState(yield* board, BoardCardId.make("already"));
        assert.strictEqual(running?.humanInLoop, true);

        yield* pumpDomain(turnInterruptRequested(running!.threadId!, 2));

        // A Stop never edits the card, whatever its stance.
        assert.strictEqual(stepStatus(yield* board, BoardCardId.make("already")), "paused");
        assert.notInclude(commandTypes(yield* commands), "board.card.update");
      }),
  ),
);

it.effect("ticking human-in-the-loop on a stopped card does not put the agent back to work", () =>
  withGovernor(oneBuildCard("no-restart"), ({ pumpDomain, board, commands }) =>
    Effect.gen(function* () {
      const threadId = yield* startBuild({ pumpDomain, board }, "no-restart");
      yield* pumpDomain(turnInterruptRequested(threadId, 2));
      const turnsBefore = turnsOf(yield* commands).length;

      // The human ticks the card's toggle after pressing Stop. The stance turn must not be sent
      // into the stopped thread: its `turn-requested` signal would resume the step against the
      // Stop.
      const card = (yield* board).cards.find(
        (candidate) => candidate.id === BoardCardId.make("no-restart"),
      );
      yield* pumpDomain(cardHumanInLoopUpdated(card!, true, 3));

      const after = yield* board;
      assert.strictEqual(stepStatus(after, BoardCardId.make("no-restart")), "paused");
      assert.strictEqual(turnsOf(yield* commands).length, turnsBefore);
      // The stance still lands on the row, so the step reads correctly whenever
      // a human does resume it.
      assert.strictEqual(
        boardCardStepState(after, BoardCardId.make("no-restart"))?.humanInLoop,
        true,
      );
      assert.include(commandTypes(yield* commands), "board.card.retune-step");
    }),
  ),
);

it.effect("switching the stance of a step parked on a question still puts it back to work", () =>
  withGovernor(
    {
      board: { cards: [buildingCard("question", "m", true)], nextCardNumberByProject: {} },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
    },
    ({ pumpDomain, pumpRuntime, board, commands }) =>
      Effect.gen(function* () {
        yield* pumpDomain(movedToBuilding(buildingCard("question", "m", true), 1));
        const running = boardCardStepState(yield* board, BoardCardId.make("question"));
        assert.strictEqual(running?.humanInLoop, true);

        // The agent asks a question, so the step parks and gives its slot back.
        yield* pumpRuntime(userInputRequested(running!.threadId!));
        assert.strictEqual(
          stepStatus(yield* board, BoardCardId.make("question")),
          "awaiting-input",
        );

        // The human answers by taking their hands off instead: the card detail's
        // human-in-the-loop toggle, switched to unattended.
        const card = (yield* board).cards.find(
          (candidate) => candidate.id === BoardCardId.make("question"),
        );
        const turnsBefore = turnsOf(yield* commands).length;
        yield* pumpDomain(cardHumanInLoopUpdated(card!, false, 2));

        // The stance turn carries the answer into the thread, and its `turn-requested` signal
        // resumes the step. The sweep does not recover an `awaiting-input` step, so without it
        // this stays parked.
        const turns = turnsOf(yield* commands);
        assert.strictEqual(turns.length, turnsBefore + 1);
        const stance = turns.at(-1)!;
        assert.strictEqual(stance.type, "thread.send");
        assert.strictEqual(stance.threadId, running!.threadId!);
        assert.include(stance.text, "Switching to unattended");
        assert.strictEqual(
          boardCardStepState(yield* board, BoardCardId.make("question"))?.humanInLoop,
          false,
        );
      }),
  ),
);

it.effect("boot carries a stance the crash lost onto the live step row (T3O-17)", () =>
  withGovernor(
    {
      // Exactly the state a kill between the Stop's card update and its retune
      // leaves behind: the card override says a human took the wheel, the
      // paused run row still says unattended. `board.card-updated` rides a LIVE
      // PubSub, not a durable replay, so nothing re-delivers the edit.
      board: {
        cards: [
          makeBoardCard({
            id: "crashed",
            stage: "building",
            orderKey: "m",
            worktree: readyWorktree("crashed"),
            humanInLoop: true,
          }),
        ],
        stepStates: [atTheCeiling("crashed", "paused")],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
      initialShells: new Map([["thread-crashed", idleThreadShell("thread-crashed")]]),
    },
    ({ board, commands, reactor }) =>
      Effect.gen(function* () {
        yield* reactor.reconcile;

        const state = boardCardStepState(yield* board, BoardCardId.make("crashed"));
        assert.strictEqual(state?.humanInLoop, true);
        assert.include(commandTypes(yield* commands), "board.card.retune-step");
      }),
  ),
);

it.effect("boot leaves a step whose stance already agrees with its card alone", () =>
  withGovernor(
    {
      board: {
        cards: [
          makeBoardCard({
            id: "agreed",
            stage: "building",
            orderKey: "m",
            worktree: readyWorktree("agreed"),
            humanInLoop: false,
          }),
        ],
        stepStates: [atTheCeiling("agreed", "paused")],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
      initialShells: new Map([["thread-agreed", idleThreadShell("thread-agreed")]]),
    },
    ({ board, commands, reactor }) =>
      Effect.gen(function* () {
        yield* reactor.reconcile;

        // No edit on an ordinary boot: the live handler already carried every
        // stance that landed, so this pass costs a field comparison and stops.
        assert.strictEqual(
          boardCardStepState(yield* board, BoardCardId.make("agreed"))?.humanInLoop,
          false,
        );
        assert.notInclude(commandTypes(yield* commands), "board.card.retune-step");
      }),
  ),
);

it.effect("the stance override reaches a step outside the build stage (T3O-17)", () =>
  withGovernor(
    {
      board: {
        cards: [makeBoardCard({ id: "interview", stage: "planning", orderKey: "m" })],
        nextCardNumberByProject: {},
      },
      settings: settingsWith({
        building: [codexStep],
        planning: codexStep,
        // The real planning interview runs with a human in the loop,
        // which is what makes an override at this stage meaningful at all.
        planningHumanInLoop: true,
        globalMaxConcurrent: 3,
      }),
    },
    ({ pumpDomain, board, commands }) =>
      Effect.gen(function* () {
        yield* pumpDomain(
          cardMoved(
            makeBoardCard({ id: "interview", stage: "planning", orderKey: "m" }),
            "sprint",
            "planning",
            1,
          ),
        );
        const running = boardCardStepState(yield* board, BoardCardId.make("interview"));
        assert.strictEqual(running?.status, "running");
        assert.strictEqual(running?.humanInLoop, true);
        const turnsBefore = turnsOf(yield* commands).length;

        // The human takes their hands off the planning interview from the card detail's toggle; the
        // override must apply at every stage, not only on a build card.
        const card = (yield* board).cards.find(
          (candidate) => candidate.id === BoardCardId.make("interview"),
        );
        yield* pumpDomain(cardHumanInLoopUpdated(card!, false, 2));

        const turns = turnsOf(yield* commands);
        assert.strictEqual(turns.length, turnsBefore + 1);
        assert.strictEqual(turns.at(-1)!.type, "thread.send");
        assert.strictEqual(turns.at(-1)!.threadId, running!.threadId!);
        assert.include(turns.at(-1)!.text, "Switching to unattended");
        assert.strictEqual(
          boardCardStepState(yield* board, BoardCardId.make("interview"))?.humanInLoop,
          false,
        );
      }),
  ),
);
