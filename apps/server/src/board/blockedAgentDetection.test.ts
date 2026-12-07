/**
 * A human-in-the-loop step that ends a turn without completing is parked, not
 * left `running`. Driven through the live reactor (`withGovernor`), because the
 * behaviour spans the turn-end handler, the decider and the read model.
 */
import {
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  boardCardStepState,
  ProviderInstanceId,
  ThreadId,
  type BoardCardStepState,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Ref from "effect/Ref";

import {
  humanTurnStartRequested,
  aliveThreadShell,
  buildingCard,
  cardMoved,
  codexStep,
  makeBoardCard,
  movedToBuilding,
  settingsWith,
  stepCompleted,
  turnCompleted,
  userInputCancelled,
  userInputRequested,
  userInputResolved,
  withGovernor,
  type Harness,
  type HarnessCommand,
  type HarnessEvent,
} from "./supervisorHarness.testkit.ts";
import type { BoardThreadState } from "./ThreadGateway.ts";
import { fakeThreadState } from "./threadGateway.testkit.ts";

const planningCard = (id: string) => makeBoardCard({ id, stage: "planning", orderKey: "m" });

const movedToPlanning = (id: string, sequence: number): HarnessEvent =>
  cardMoved(planningCard(id), "sprint", "planning", sequence);

/** The planning stage as it really runs: auto-executing and human-in-the-loop,
    because asking IS the job there. `messages` is handed to the harness by
    reference so a test can write the agent's final message once the harness has
    spawned the thread and told it the id. */
const planningBoard = (
  id: string,
  messages: Map<string, string>,
  stale?: ReadonlySet<string>,
  /** Turns REQUESTED on a thread and not yet started. Handed over by
      reference like `messages`, because the thread id only exists once the
      harness has spawned it. */
  pendingTurnStarts?: Map<string, string>,
) => ({
  board: { cards: [planningCard(id)], nextCardNumberByProject: {} },
  settings: settingsWith({
    building: [codexStep],
    planning: codexStep,
    planningHumanInLoop: true,
    globalMaxConcurrent: 3,
  }),
  threadMessages: messages,
  ...(stale === undefined ? {} : { staleThreadMessages: stale }),
  ...(pendingTurnStarts === undefined ? {} : { threadPendingTurnStarts: pendingTurnStarts }),
});

/** Drive the card into a running, human-in-the-loop planning step and hand back
    its thread id. Every test here starts from exactly this state. */
const startPlanning = (h: Pick<Harness, "pumpDomain" | "board">, id: string) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(movedToPlanning(id, 1));
    const state = boardCardStepState(yield* h.board, BoardCardId.make(id));
    assert.strictEqual(state?.status, "running");
    assert.strictEqual(state?.humanInLoop, true);
    assert.isNotNull(state?.threadId);
    return state!.threadId!;
  });

it.effect("a turn that ends with a prose question parks the step as awaiting input", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("ask", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "ask");
      // The shape that defeats the structured picker: one question, then a
      // paragraph of consequence per option.
      messages.set(
        String(threadId),
        [
          "Before I write the plan I need one decision from you. Which way should the worktree be provisioned?",
          "",
          "**A. Per card.** Every card gets its own checkout, which isolates builds completely but costs a full install each time.",
          "",
          "**B. Shared.** One checkout per project, which is far cheaper but serialises anything that touches the lockfile.",
        ].join("\n"),
      );

      yield* pumpRuntime(turnCompleted(threadId));

      const parked = boardCardStepState(yield* board, BoardCardId.make("ask"));
      assert.strictEqual(parked?.status, "awaiting-input");
      assert.strictEqual(parked?.awaitingReason, "question");
      // No recovery ran: this is a healthy pause, not a stall.
      assert.strictEqual(parked?.attempt, 1);
      assert.strictEqual(parked?.stallCount, 0);
    }),
  );
});

// The thread shell is written by a different subscriber of the same stream, so
// at turn end the session often still names the ended turn as live. Read as
// presence, that would never park the step.
it.effect("parks even when the projection still shows the ENDED turn as live", () => {
  const messages = new Map<string, string>();
  return withGovernor(
    planningBoard("lagging", messages),
    ({ pumpDomain, pumpRuntime, board, shells }) =>
      Effect.gen(function* () {
        const threadId = yield* startPlanning({ pumpDomain, board }, "lagging");
        messages.set(String(threadId), "Which auth library do you want?");
        // `aliveThreadShell` is mid-turn on `turn-live` — and `turn-live` is the
        // turn whose completion is about to arrive.
        yield* Ref.update(
          shells,
          (current) =>
            new Map([...current, [String(threadId), aliveThreadShell(String(threadId))]]),
        );

        yield* pumpRuntime(turnCompleted(threadId, "turn-live"));

        const parked = boardCardStepState(yield* board, BoardCardId.make("lagging"));
        assert.strictEqual(parked?.status, "awaiting-input");
        assert.strictEqual(parked?.awaitingReason, "question");
        assert.strictEqual(parked?.attempt, 1);
      }),
  );
});

// The other half of the same comparison, and the case the guard exists for: a
// recovery nudge's turn really is live, so the ended turn's completion must not
// park the card on a human while an agent is working in it.
it.effect("leaves the step running while a DIFFERENT turn is live", () => {
  const messages = new Map<string, string>();
  return withGovernor(
    planningBoard("nudged", messages),
    ({ pumpDomain, pumpRuntime, board, shells }) =>
      Effect.gen(function* () {
        const threadId = yield* startPlanning({ pumpDomain, board }, "nudged");
        messages.set(String(threadId), "Which auth library do you want?");
        yield* Ref.update(
          shells,
          (current) =>
            new Map([...current, [String(threadId), aliveThreadShell(String(threadId))]]),
        );

        // An EARLIER turn ending, while `turn-live` works on.
        yield* pumpRuntime(turnCompleted(threadId, "turn-earlier"));

        const still = boardCardStepState(yield* board, BoardCardId.make("nudged"));
        assert.strictEqual(still?.status, "running");
      }),
  );
});

// A human typed the next message while the previous turn was finishing, so the
// OLD turn's `turn.completed` arrives after the resume. Parking on it would
// stick: the `turn-requested` signal has already fired.
it.effect("leaves the step running when the human's next turn is already queued", () => {
  const messages = new Map<string, string>();
  const pending = new Map<string, string>();
  return withGovernor(
    planningBoard("queued-turn", messages, undefined, pending),
    ({ pumpDomain, pumpRuntime, board }) =>
      Effect.gen(function* () {
        const threadId = yield* startPlanning({ pumpDomain, board }, "queued-turn");
        // Prose with nothing to answer: without the pending turn this parks as
        // `stopped`, which is exactly the chip the card wore.
        messages.set(String(threadId), "Wrote the plan. It covers the token exchange.");
        // The human's message is in, and its turn has not started — the window
        // where the turn has no id and the session still names the ended one.
        pending.set(String(threadId), "2999-01-01T00:00:00.000Z");

        yield* pumpRuntime(turnCompleted(threadId));

        const still = boardCardStepState(yield* board, BoardCardId.make("queued-turn"));
        assert.strictEqual(still?.status, "running");
        // Not a recovery either: nothing died, so no attempt and no stall.
        assert.strictEqual(still?.attempt, 1);
        assert.strictEqual(still?.stallCount, 0);
      }),
  );
});

it.effect("parks the queued turn's OWN completion once it has run", () => {
  // The other half, and what stops the guard wedging the step running for ever:
  // the pending row is claimed the moment the provider starts the turn, so the
  // completion that follows is nobody's leftover and parks normally.
  const messages = new Map<string, string>();
  const pending = new Map<string, string>();
  return withGovernor(
    planningBoard("ran-it", messages, undefined, pending),
    ({ pumpDomain, pumpRuntime, board }) =>
      Effect.gen(function* () {
        const threadId = yield* startPlanning({ pumpDomain, board }, "ran-it");
        messages.set(String(threadId), "Wrote the plan. It covers the token exchange.");
        pending.set(String(threadId), "2999-01-01T00:00:00.000Z");
        yield* pumpRuntime(turnCompleted(threadId));
        assert.strictEqual(
          boardCardStepState(yield* board, BoardCardId.make("ran-it"))?.status,
          "running",
        );

        // The queued turn starts, which claims the pending row. A turn
        // starting carries no thread signal (the v1 gateway drops provider
        // `turn.started`; its contract test proves it), so the claimed row is
        // the whole of the start as the board sees it…
        pending.delete(String(threadId));
        // …and the turn ends with nothing for a human to answer.
        yield* pumpRuntime(turnCompleted(threadId));

        const parked = boardCardStepState(yield* board, BoardCardId.make("ran-it"));
        assert.strictEqual(parked?.status, "awaiting-input");
        assert.strictEqual(parked?.awaitingReason, "stopped");
      }),
  );
});

it.effect("ignores a pending turn start older than the step's own work", () => {
  // The freshness bound. A pending row that was never claimed — a turn asked
  // for before this step was set working — must not suppress parking for the
  // rest of the run, or one abandoned request would silence the card for good.
  const messages = new Map<string, string>();
  const pending = new Map<string, string>();
  return withGovernor(
    planningBoard("stale-pending", messages, undefined, pending),
    ({ pumpDomain, pumpRuntime, board }) =>
      Effect.gen(function* () {
        const threadId = yield* startPlanning({ pumpDomain, board }, "stale-pending");
        messages.set(String(threadId), "Wrote the plan. It covers the token exchange.");
        // Pre-epoch, so it is unambiguously before the step's `startedAt` — the
        // same trick `staleThreadMessages` uses.
        pending.set(String(threadId), "1969-01-01T00:00:00.000Z");

        yield* pumpRuntime(turnCompleted(threadId));

        const parked = boardCardStepState(yield* board, BoardCardId.make("stale-pending"));
        assert.strictEqual(parked?.status, "awaiting-input");
        assert.strictEqual(parked?.awaitingReason, "stopped");
      }),
  );
});

it.effect("a turn that ends with no question parks the step as stopped", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("quiet", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "quiet");
      messages.set(
        String(threadId),
        "Wrote the plan to .plans/auth.md. It covers the token exchange, the refresh path and the migration.",
      );

      yield* pumpRuntime(turnCompleted(threadId));

      const parked = boardCardStepState(yield* board, BoardCardId.make("quiet"));
      assert.strictEqual(parked?.status, "awaiting-input");
      assert.strictEqual(parked?.awaitingReason, "stopped");
      assert.strictEqual(parked?.attempt, 1);
      assert.strictEqual(parked?.stallCount, 0);
    }),
  );
});

// A turn can end having said nothing — interrupted, errored, tool-only — and
// then the newest assistant message belongs to an EARLIER turn. Reading it back
// would re-park the card on a question the human has already answered, which is
// the same "card asks for something it already has" defect in miniature.
it.effect("ignores an assistant message written before the work resumed", () => {
  const messages = new Map<string, string>();
  const stale = new Set<string>();
  return withGovernor(
    planningBoard("stale", messages, stale),
    ({ pumpDomain, pumpRuntime, board }) =>
      Effect.gen(function* () {
        const threadId = yield* startPlanning({ pumpDomain, board }, "stale");
        // Unmistakably a question — and unmistakably old.
        messages.set(String(threadId), "Which auth library do you want?");
        stale.add(String(threadId));

        yield* pumpRuntime(turnCompleted(threadId));

        const parked = boardCardStepState(yield* board, BoardCardId.make("stale"));
        assert.strictEqual(parked?.status, "awaiting-input");
        assert.strictEqual(parked?.awaitingReason, "stopped");
      }),
  );
});

it.effect("a thread with no assistant message at all parks as stopped, never crashes", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("silent", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "silent");
      yield* pumpRuntime(turnCompleted(threadId));

      const parked = boardCardStepState(yield* board, BoardCardId.make("silent"));
      assert.strictEqual(parked?.status, "awaiting-input");
      assert.strictEqual(parked?.awaitingReason, "stopped");
    }),
  );
});

it.effect("a human turn on the parked thread puts the step back to running", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("resume", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "resume");
      messages.set(String(threadId), "Which auth library do you want?");
      yield* pumpRuntime(turnCompleted(threadId));
      assert.strictEqual(
        boardCardStepState(yield* board, BoardCardId.make("resume"))?.status,
        "awaiting-input",
      );

      // The human answers. Without this the card would keep asking for an
      // answer it already has.
      yield* pumpDomain(humanTurnStartRequested(threadId, 2));

      const resumed = boardCardStepState(yield* board, BoardCardId.make("resume"));
      assert.strictEqual(resumed?.status, "running");
      // A human's own turn is not a board invocation, so it charges nothing.
      assert.strictEqual(resumed?.attempt, 1);
    }),
  );
});

it.effect("answering a STRUCTURED question resumes the step — no turn ever starts", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("picker", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "picker");
      yield* pumpRuntime(userInputRequested(threadId));
      assert.strictEqual(
        boardCardStepState(yield* board, BoardCardId.make("picker"))?.status,
        "awaiting-input",
      );

      // A question raised inside a running turn is answered without a new turn
      // starting, so `user-input.resolved` is the only signal the board sees.
      yield* pumpRuntime(userInputResolved(threadId));

      const resumed = boardCardStepState(yield* board, BoardCardId.make("picker"));
      assert.strictEqual(resumed?.status, "running");
      assert.strictEqual(resumed?.attempt, 1);
    }),
  );
});

it.effect("a second resume signal on an already-running step is a no-op", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("both", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "both");
      messages.set(String(threadId), "Which one?");
      yield* pumpRuntime(turnCompleted(threadId));

      yield* pumpDomain(humanTurnStartRequested(threadId, 2));
      const once = boardCardStepState(yield* board, BoardCardId.make("both"));
      // Both signals can land for one resumption. The second finds the step
      // already running and does nothing — no second resume, no rejected
      // dispatch, no counters touched.
      yield* pumpRuntime(userInputResolved(threadId));
      const twice = boardCardStepState(yield* board, BoardCardId.make("both"));

      assert.strictEqual(twice?.status, "running");
      assert.strictEqual(twice?.updatedAt, once?.updatedAt);
    }),
  );
});

// Adapters synthesise `turn.started` with nobody having acted, so the gateway
// has no turn-started signal at all. This holds the other half: a parked step
// stays parked with no human signal.
it.effect("a synthetic turn.started does NOT un-park a step", () => {
  const messages = new Map<string, string>();
  return withGovernor(
    planningBoard("synthetic", messages),
    ({ pumpDomain, pumpRuntime, board, reactor }) =>
      Effect.gen(function* () {
        const threadId = yield* startPlanning({ pumpDomain, board }, "synthetic");
        yield* pumpRuntime(turnCompleted(threadId));
        assert.strictEqual(
          boardCardStepState(yield* board, BoardCardId.make("synthetic"))?.status,
          "awaiting-input",
        );

        // (No `turn.started` to pump — see above.)
        yield* reactor.drain;

        const still = boardCardStepState(yield* board, BoardCardId.make("synthetic"));
        assert.strictEqual(still?.status, "awaiting-input");
        assert.strictEqual(still?.awaitingReason, "stopped");
      }),
  );
});

// Every adapter emits `user-input.resolved` with no answers on teardown, so the
// resume reads the payload: a cancelled question is still unanswered.
it.effect("a CANCELLED structured question does not un-park the step", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("cancelled", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "cancelled");
      yield* pumpRuntime(userInputRequested(threadId));
      assert.strictEqual(
        boardCardStepState(yield* board, BoardCardId.make("cancelled"))?.status,
        "awaiting-input",
      );

      yield* pumpRuntime(userInputCancelled(threadId));

      const still = boardCardStepState(yield* board, BoardCardId.make("cancelled"));
      assert.strictEqual(still?.status, "awaiting-input");
      assert.strictEqual(still?.awaitingReason, "question");
    }),
  );
});

it.effect("a structured question still parks with reason question", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("structured", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "structured");
      // The runtime's own input request, with nothing in the transcript that
      // reads as a question — the reason must come from the request, not the
      // text.
      messages.set(String(threadId), "Here is where things stand so far.");

      yield* pumpRuntime(userInputRequested(threadId));

      const parked = boardCardStepState(yield* board, BoardCardId.make("structured"));
      assert.strictEqual(parked?.status, "awaiting-input");
      assert.strictEqual(parked?.awaitingReason, "question");
    }),
  );
});

it.effect("an agent that reports blocked parks with reason question", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("blocked", messages), ({ pumpDomain, board }) =>
    Effect.gen(function* () {
      yield* startPlanning({ pumpDomain, board }, "blocked");
      yield* pumpDomain(
        stepCompleted(
          BoardCardId.make("blocked"),
          "blocked",
          2,
          String(BOARD_SEED_STAGE_IDS.planning),
        ),
      );

      const parked = boardCardStepState(yield* board, BoardCardId.make("blocked"));
      assert.strictEqual(parked?.status, "awaiting-input");
      assert.strictEqual(parked?.awaitingReason, "question");
    }),
  );
});

// T3O-150: an unattended step's own `blocked` report used to be recovered by its own turn end
// (or un-parked onto background check-ins), looping overnight. It waits on a person instead.

const unattendedBuild = (id: string) => ({
  board: { cards: [buildingCard(id, "m")], nextCardNumberByProject: {} },
  settings: settingsWith({ building: [codexStep], globalMaxConcurrent: 3 }),
});

/** An ISO stamp `ms` after another, for a report or answer that lands after the step started. */
const isoAfter = (iso: string, milliseconds: number) =>
  DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(iso), { milliseconds }));

/** Every turn the board drove into a thread after the spawn's first one. */
const sendsOf = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter((command) => command.type === "thread.send").length;
const recoveriesOf = (commands: ReadonlyArray<HarnessCommand>) =>
  commands.filter((command) => command.type === "board.card.recover-step").length;

/** Start an unattended build and have its agent report `blocked` from its own thread. */
const buildReportsBlocked = (h: Harness, id: string) =>
  Effect.gen(function* () {
    yield* h.pumpDomain(movedToBuilding(buildingCard(id, "m"), 1));
    const started = boardCardStepState(yield* h.board, BoardCardId.make(id))!;
    assert.strictEqual(started.status, "running");
    assert.strictEqual(started.humanInLoop, false);
    const threadId = started.threadId!;
    const completedAt = isoAfter(started.startedAt!, 1_000);
    yield* h.pumpDomain(
      stepCompleted(BoardCardId.make(id), "blocked", 2, undefined, { threadId, completedAt }),
    );
    const parked = boardCardStepState(yield* h.board, BoardCardId.make(id))!;
    assert.strictEqual(parked.status, "awaiting-input");
    return { threadId, parked };
  });

const assertStillParked = (h: Harness, id: string, before: BoardCardStepState) =>
  Effect.gen(function* () {
    const after = boardCardStepState(yield* h.board, BoardCardId.make(id));
    assert.strictEqual(after?.status, "awaiting-input");
    assert.strictEqual(after?.attempt, before.attempt);
    assert.strictEqual(after?.stallCount, before.stallCount);
    const commands = yield* h.commands;
    assert.strictEqual(recoveriesOf(commands), 0, "no recovery");
    assert.strictEqual(sendsOf(commands), 0, "nothing sent to the thread");
  });

it.effect("an unattended step parked by its own blocked report stays parked at turn end", () =>
  withGovernor(unattendedBuild("blocked-idle"), (h) =>
    Effect.gen(function* () {
      const { threadId, parked } = yield* buildReportsBlocked(h, "blocked-idle");
      yield* h.pumpRuntime(turnCompleted(threadId));
      yield* assertStillParked(h, "blocked-idle", parked);

      yield* TestClock.adjust(Duration.hours(3));
      yield* h.reactor.sweep;
      yield* h.reactor.drain;
      yield* assertStillParked(h, "blocked-idle", parked);
    }),
  ),
);

it.effect.each(["monitoring", "working"] as const)(
  "a blocked park is not un-parked onto check-ins by %s work",
  (backgroundWork) =>
    withGovernor(unattendedBuild(`blocked-${backgroundWork}`), (h) =>
      Effect.gen(function* () {
        const id = `blocked-${backgroundWork}`;
        const { threadId, parked } = yield* buildReportsBlocked(h, id);
        yield* Ref.update(
          h.shells,
          (current) =>
            new Map([
              ...current,
              [String(threadId), fakeThreadState(String(threadId), { backgroundWork })],
            ]),
        );
        yield* h.pumpRuntime(turnCompleted(threadId));
        yield* assertStillParked(h, id, parked);

        yield* TestClock.adjust(Duration.minutes(31));
        yield* h.reactor.sweep;
        yield* h.reactor.drain;
        yield* assertStillParked(h, id, parked);
        const texts = (yield* h.commands).flatMap((command) =>
          command.type === "thread.send" ? [command.text] : [],
        );
        assert.isFalse(texts.some((text) => text.includes("scheduled check-in")));
      }),
    ),
);

it.effect("a human turn on a blocked park resumes it; its ending is free, the next recovers", () =>
  withGovernor(unattendedBuild("blocked-answered"), (h) =>
    Effect.gen(function* () {
      const { threadId } = yield* buildReportsBlocked(h, "blocked-answered");
      yield* h.pumpRuntime(turnCompleted(threadId));
      yield* TestClock.adjust(Duration.seconds(5));
      const answeredAt = isoAfter(
        boardCardStepState(yield* h.board, BoardCardId.make("blocked-answered"))!.startedAt!,
        2_000,
      );
      yield* h.pumpDomain(humanTurnStartRequested(threadId, 3, answeredAt));
      assert.strictEqual(
        boardCardStepState(yield* h.board, BoardCardId.make("blocked-answered"))?.status,
        "running",
      );

      yield* h.pumpRuntime(turnCompleted(threadId));
      assert.strictEqual(recoveriesOf(yield* h.commands), 0, "the human's turn ending is free");
      assert.strictEqual(sendsOf(yield* h.commands), 0);

      yield* h.pumpRuntime(turnCompleted(threadId));
      assert.strictEqual(recoveriesOf(yield* h.commands), 1, "the next ending recovers");
    }),
  ),
);

it.effect.each([
  ["another thread", "other", 1_000],
  ["no thread", null, 1_000],
  ["before the run started", "own", -1_000],
] as const)(
  "a blocked park whose report came from %s is still recovered at turn end",
  ([label, from, offset]) => {
    const id = `blocked-stale-${label.replaceAll(" ", "-")}`;
    return withGovernor(unattendedBuild(id), (h) =>
      Effect.gen(function* () {
        yield* h.pumpDomain(movedToBuilding(buildingCard(id, "m"), 1));
        const started = boardCardStepState(yield* h.board, BoardCardId.make(id))!;
        const threadId = started.threadId!;
        const reporter =
          from === "own"
            ? threadId
            : from === "other"
              ? ThreadId.make("thread-elsewhere")
              : undefined;
        yield* h.pumpDomain(
          stepCompleted(BoardCardId.make(id), "blocked", 2, undefined, {
            ...(reporter === undefined ? {} : { threadId: reporter }),
            completedAt: isoAfter(started.startedAt!, offset),
          }),
        );
        assert.strictEqual(
          boardCardStepState(yield* h.board, BoardCardId.make(id))?.status,
          "awaiting-input",
        );
        yield* h.pumpRuntime(turnCompleted(threadId));
        assert.strictEqual(recoveriesOf(yield* h.commands), 1);
      }),
    );
  },
);

it.effect("re-entering the turn-end handler while already parked changes nothing", () => {
  const messages = new Map<string, string>();
  return withGovernor(planningBoard("idempotent", messages), ({ pumpDomain, pumpRuntime, board }) =>
    Effect.gen(function* () {
      const threadId = yield* startPlanning({ pumpDomain, board }, "idempotent");
      messages.set(String(threadId), "Which way do you want this to go?");
      yield* pumpRuntime(turnCompleted(threadId));
      const first = boardCardStepState(yield* board, BoardCardId.make("idempotent"));
      assert.strictEqual(first?.awaitingReason, "question");

      // A second turn.completed with the transcript now reading as a plain
      // report must not flip the reason under a human who is mid-answer.
      messages.set(String(threadId), "Still here.");
      yield* pumpRuntime(turnCompleted(threadId));

      const second = boardCardStepState(yield* board, BoardCardId.make("idempotent"));
      assert.strictEqual(second?.status, "awaiting-input");
      assert.strictEqual(second?.awaitingReason, "question");
      assert.strictEqual(second?.updatedAt, first?.updatedAt);
    }),
  );
});

// Boot reconciliation must agree with the live edge: a running human-in-the-loop
// step with no live turn is waiting, not dead.

const RESTART_THREAD = ThreadId.make("thread-restart");

/** A step as the database holds it across a restart: human-in-the-loop,
    `running`, and pointing at a thread whose turn ended while we were down. */
const seededStep = (overrides?: Partial<BoardCardStepState>): BoardCardStepState => ({
  cardId: BoardCardId.make("restart"),
  stepId: String(BOARD_SEED_STAGE_IDS.planning),
  stepLabel: null,
  stageLabel: "Planning",
  attempt: 1,
  stallCount: 0,
  stageEntryRecoveries: 0,
  humanTurnAt: null,
  lastNudgeAt: null,
  baseTipAtRoundStart: null,
  lastError: null,
  // Meaningless while the step is `running` (and the schema has no null for
  // it), so a leftover value sits here — which is also what keeps the park
  // assertions honest: they read a reason this run DERIVED, not this one.
  awaitingReason: "stopped" as const,
  stalledReason: "gave-up" as const,
  retryAt: null,
  prompt: "interview the human",
  providerInstanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-codex",
  mode: "plan",
  runtimeMode: "auto",
  humanInLoop: true,
  maxAttempts: 3,
  // Well past any backoff rung this fixture waits out: with a
  // one-minute timeout the 30s tick's timeout sweep would fire while the step
  // sat waiting for its rung and re-park it, testing the sweep rather than the
  // restart recovery this is about.
  timeoutMs: 30 * 60_000,
  threadId: RESTART_THREAD,
  status: "running",
  slotHeld: true,
  forceStart: false,
  queuedBy: null,
  queuedDetail: null,
  startedAt: "1969-12-31T00:00:00.000Z",
  updatedAt: "1969-12-31T00:00:00.000Z",
  ...overrides,
});

/** The thread the seeded step points at: it EXISTS — a human can open it and
    answer — but nothing is running in it and no structured question is pending.
    That gap between "present" and "alive" is where a parked step lives. */
const idleShell = (): ReadonlyMap<string, BoardThreadState> =>
  new Map([
    [
      String(RESTART_THREAD),
      fakeThreadState(String(RESTART_THREAD), {
        sessionStatus: "idle",
        activeTurnRef: null,
        awaitingUserInput: false,
      }),
    ],
  ]);

const restartBoard = (step: BoardCardStepState, messages: Map<string, string>) => ({
  board: { cards: [planningCard("restart")], stepStates: [step], nextCardNumberByProject: {} },
  settings: settingsWith({
    building: [codexStep],
    planning: codexStep,
    planningHumanInLoop: true,
    globalMaxConcurrent: 3,
  }),
  initialShells: idleShell(),
  threadMessages: messages,
});

it.effect("boot reconcile parks a waiting human-in-the-loop step instead of nudging it", () => {
  const messages = new Map([
    [String(RESTART_THREAD), "Which way should the worktree be provisioned?"],
  ]);
  return withGovernor(restartBoard(seededStep(), messages), ({ board, commands, reactor }) =>
    Effect.gen(function* () {
      // Reconcile is enqueued by `start`; wait for the worker to settle it.
      yield* reactor.drain;
      const parked = boardCardStepState(yield* board, BoardCardId.make("restart"));
      assert.strictEqual(parked?.status, "awaiting-input");
      assert.strictEqual(parked?.awaitingReason, "question");
      // No recovery ran: the human's pause costs no attempt and no stall.
      assert.strictEqual(parked?.attempt, 1);
      assert.strictEqual(parked?.stallCount, 0);
      // And nothing was said to the waiting agent. The nudge this replaces told
      // an agent mid-conversation with a human that its run was unattended.
      assert.isUndefined(
        (yield* commands).find(
          (command) => command.type === "thread.send" || command.type === "thread.spawn",
        ),
      );
    }),
  );
});

it.effect("boot reconcile keeps a step parked on a PROSE question parked", () => {
  // The prose park leaves no pending question on the thread, so the thread
  // reads idle — and reconciliation used to read idle as gone and recover it.
  // Every restart un-parked the card and drove it as a stall.
  const messages = new Map([[String(RESTART_THREAD), "Which one do you want?"]]);
  return withGovernor(
    restartBoard(seededStep({ status: "awaiting-input", awaitingReason: "question" }), messages),
    ({ board, reactor }) =>
      Effect.gen(function* () {
        yield* reactor.drain;
        const still = boardCardStepState(yield* board, BoardCardId.make("restart"));
        assert.strictEqual(still?.status, "awaiting-input");
        assert.strictEqual(still?.awaitingReason, "question");
        assert.strictEqual(still?.attempt, 1);
      }),
  );
});

it.effect(
  "boot reconcile still recovers an UNATTENDED step whose turn ended while we were down",
  () => {
    // The behaviour the park must not swallow: with no human in the loop, an idle
    // thread is a death, and recovery is what gets the work moving again.
    const messages = new Map([[String(RESTART_THREAD), "I have finished exploring."]]);
    return withGovernor(
      restartBoard(seededStep({ humanInLoop: false }), messages),
      ({ board, reactor }) =>
        Effect.gen(function* () {
          yield* reactor.drain;
          // Recovery, not a park on the human: the attempt is charged and the
          // step is waiting to retry rather than waiting on a person. The
          // nudge itself goes out when the backoff rung arrives.
          const recovered = boardCardStepState(yield* board, BoardCardId.make("restart"));
          assert.strictEqual(recovered?.status, "stalled");
          assert.strictEqual(recovered?.stalledReason, "waiting-retry");
          assert.strictEqual(recovered?.attempt, 2);

          yield* TestClock.adjust(Duration.minutes(5));
          yield* reactor.fireRetries;
          yield* reactor.drain;
          assert.strictEqual(
            boardCardStepState(yield* board, BoardCardId.make("restart"))?.status,
            "running",
          );
        }),
    );
  },
);
