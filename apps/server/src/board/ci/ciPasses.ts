/**
 * The CI passes the board is running: one fiber per card, each admitted once its card
 * holds its worker's CPU and RAM (T3O-86). A pass's entry outlives its fiber, as
 * `finishing`, until the reactor claims its result by token, so the card never
 * looks idle mid-result and a duplicate report can't be handled twice.
 */
import {
  type BoardCardId,
  type BoardCiStepDefinition,
  type BoardCommand,
  type BoardWorkerId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";

import {
  boardCiLogDir,
  type BoardCiRunnerShape,
  type BoardCiRunRequest,
  type BoardCiRunResult,
} from "./BoardCiRunner.ts";

export interface BoardCiPassRequest {
  readonly cardId: BoardCardId;
  readonly runId: string;
  readonly worktreePath: string;
  readonly workerId: BoardWorkerId;
  readonly steps: ReadonlyArray<BoardCiStepDefinition>;
  /** The pass index of `steps[0]`: a pass runs its script groups
      in segments between agent and forge steps. */
  readonly indexOffset?: number;
  /** False runs every step even after a failure. Absent is true. */
  readonly stopOnFailure?: boolean;
  /** T3o (T3O-126): `BoardCiRunRequest.knownFlaky` and `notFlakyTitle`. */
  readonly knownFlaky?: ReadonlyArray<string>;
  readonly notFlakyTitle?: string;
  /** T3o (T3O-127): `BoardCiRunRequest.loadThreshold` and `inconclusiveTargetAllowed`. */
  readonly loadThreshold?: number;
  readonly inconclusiveTargetAllowed?: boolean;
  /** T3o (T3O-129): `BoardCiRunRequest.loadSensitive`. */
  readonly loadSensitive?: BoardCiRunRequest["loadSensitive"];
  /** Where the steps run; this server's runner when absent. */
  readonly runner?: BoardCiRunnerShape;
}

export interface BoardCiPassFinished {
  readonly cardId: BoardCardId;
  readonly runId: string;
  /** The launch this result is from: segments of a pass share its run id. */
  readonly token: number;
  /** `failedIndex` is a pass index (the segment's offset applied). */
  readonly outcome: BoardCiRunResult;
  /** The pass index of the segment's first step, and the one after its last. */
  readonly segmentStart: number;
  readonly segmentEnd: number;
}

export interface BoardCiPassesDeps {
  readonly runner: BoardCiRunnerShape;
  /** Whether the pass may start now: a light card takes a grow claim first. */
  readonly admit: (request: BoardCiPassRequest) => Effect.Effect<boolean>;
  readonly dispatch: (command: BoardCommand) => Effect.Effect<void>;
  readonly commandId: (tag: string) => Effect.Effect<BoardCommand["commandId"]>;
  readonly nowIso: Effect.Effect<string>;
  /** Called on the pass's fiber when every step has run or one has failed. */
  readonly onFinished: (finished: BoardCiPassFinished) => Effect.Effect<void>;
  /** T3o (T3O-130): a step's first `running` report from launch `token`, at its pass
      index. Called on the pass's fiber, so it must only enqueue. */
  readonly onStepStarted?: (
    cardId: BoardCardId,
    runId: string,
    token: number,
    index: number,
  ) => Effect.Effect<void>;
}

/** T3o (T3O-130): where a card's pass entry stands, and the pass indices its launch runs. */
export interface BoardCiPassEntry {
  readonly runId: string;
  readonly state: "queued" | "running" | "finishing" | "claimed";
  /** Null while queued: nothing has launched. */
  readonly token: number | null;
  readonly start: number;
  readonly end: number;
}

export interface BoardCiPasses {
  /** Start a pass now if its card has the room (true), or queue it (false). */
  readonly start: (request: BoardCiPassRequest) => Effect.Effect<boolean>;
  /** Start every queued pass whose card now has the room, oldest first. `held` keeps a
      card's pass queued (T3o: a suspended card, T3O-159). */
  readonly admitQueued: (held?: (cardId: string) => boolean) => Effect.Effect<void>;
  /** Stop the card's pass, running, finishing or queued, recording nothing;
      returns the run id it stopped, or null. The fiber is interrupted on a
      fiber of its own, so this never waits on it. */
  readonly cancel: (cardId: BoardCardId) => Effect.Effect<string | null>;
  /** The card's pass in flight, finishing or queued. */
  readonly current: (cardId: BoardCardId) => string | null;
  /** T3o (T3O-130): the card's entry, with its state and launched range. */
  readonly entry: (cardId: BoardCardId) => BoardCiPassEntry | null;
  /** Take the result of launch `token` for handling: true only once, and
      only while that launch's entry is finishing. */
  readonly claim: (cardId: BoardCardId, token: number) => boolean;
  /** Drop launch `token`'s entry, unless a newer launch has replaced it. */
  readonly settle: (cardId: BoardCardId, token: number) => void;
  /** Resolves once no pass fiber is running (tests drain on it). */
  readonly awaitIdle: Effect.Effect<void>;
  /** Whether any pass fiber is running now. */
  readonly busy: () => boolean;
}

interface RunningPass {
  readonly runId: string;
  readonly token: number;
  readonly fiber: Fiber.Fiber<void>;
  readonly start: number;
  readonly end: number;
  state: "running" | "finishing" | "claimed";
}

export const makeBoardCiPasses = Effect.fn("makeBoardCiPasses")(function* (
  deps: BoardCiPassesDeps,
) {
  const fibers = yield* FiberSet.make<void, never>();
  const running = new Map<string, RunningPass>();
  const queued = new Map<string, BoardCiPassRequest>();
  let nextToken = 0;

  /** This launch still owns the card's entry: nothing cancelled it. */
  const owns = (cardId: BoardCardId, token: number) => running.get(String(cardId))?.token === token;

  const record = Effect.fn("BoardCiPasses.record")(function* (
    request: BoardCiPassRequest,
    token: number,
    started: Set<number>,
    index: number,
    step: unknown,
  ) {
    // T3o (T3O-130): a cancelled launch's in-flight report must not overwrite the rows of
    // the segment restarted in its place.
    if (!owns(request.cardId, token)) return;
    const passIndex = index + (request.indexOffset ?? 0);
    yield* deps.dispatch({
      type: "board.card.record-ci",
      commandId: yield* deps.commandId("ci-step"),
      cardId: request.cardId,
      action: {
        kind: "step",
        runId: request.runId,
        index: passIndex,
        step: step as Extract<
          Extract<BoardCommand, { type: "board.card.record-ci" }>["action"],
          { kind: "step" }
        >["step"],
      },
      createdAt: yield* deps.nowIso,
    });
    if (
      deps.onStepStarted !== undefined &&
      (step as { readonly status?: unknown }).status === "running" &&
      !started.has(passIndex)
    ) {
      started.add(passIndex);
      yield* deps.onStepStarted(request.cardId, request.runId, token, passIndex);
    }
  });

  const launch = Effect.fn("BoardCiPasses.launch")(function* (request: BoardCiPassRequest) {
    nextToken += 1;
    const token = nextToken;
    const started = new Set<number>();
    const pass = (request.runner ?? deps.runner)
      .run(
        {
          runId: request.runId,
          cwd: request.worktreePath,
          steps: request.steps,
          logDir: boardCiLogDir(request.worktreePath, request.runId),
          ...(request.indexOffset === undefined ? {} : { indexOffset: request.indexOffset }),
          ...(request.stopOnFailure === false ? { stopOnFailure: false } : {}),
          ...(request.knownFlaky === undefined || request.knownFlaky.length === 0
            ? {}
            : { knownFlaky: request.knownFlaky }),
          ...(request.notFlakyTitle === undefined ? {} : { notFlakyTitle: request.notFlakyTitle }),
          ...(request.loadThreshold === undefined ? {} : { loadThreshold: request.loadThreshold }),
          ...(request.inconclusiveTargetAllowed === true
            ? { inconclusiveTargetAllowed: true }
            : {}),
          ...(request.loadSensitive === undefined ? {} : { loadSensitive: request.loadSensitive }),
        },
        (progress) => record(request, token, started, progress.index, progress.step),
      )
      .pipe(
        // The entry stays, finishing, until the reactor has handled the result.
        Effect.ensuring(
          Effect.sync(() => {
            const entry = running.get(String(request.cardId));
            if (entry?.token === token) entry.state = "finishing";
          }),
        ),
        // A defect, or an interrupt nobody asked for (a worker connection that went
        // away), still reports, so the card never sits in CI "running" with no fiber.
        // Only `cancel`, which drops the entry first, ends a pass silently.
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? owns(request.cardId, token)
              ? Effect.succeed<BoardCiRunResult>({
                  result: "unavailable",
                  failedIndex: null,
                  detail: "The worker connection closed mid-run. Retry CI.",
                })
              : Effect.failCause(cause)
            : Effect.logWarning("board CI pass failed", {
                cardId: request.cardId,
                cause: Cause.pretty(cause),
              }).pipe(
                Effect.as<BoardCiRunResult>({
                  result: "unavailable",
                  failedIndex: null,
                  detail: "CI stopped on an internal error.",
                }),
              ),
        ),
        Effect.flatMap((outcome) =>
          deps.onFinished({
            cardId: request.cardId,
            runId: request.runId,
            token,
            outcome:
              outcome.failedIndex === null
                ? outcome
                : { ...outcome, failedIndex: outcome.failedIndex + (request.indexOffset ?? 0) },
            segmentStart: request.indexOffset ?? 0,
            segmentEnd: (request.indexOffset ?? 0) + request.steps.length,
          }),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("board CI pass result could not be handled", {
                cardId: request.cardId,
                cause: Cause.pretty(cause),
              }),
        ),
      );
    const fiber = yield* FiberSet.run(fibers, pass, { startImmediately: false });
    // T3o (T3O-130): a restarted segment replaces its cancelled one; never leave two running.
    const replaced = running.get(String(request.cardId));
    const start = request.indexOffset ?? 0;
    running.set(String(request.cardId), {
      runId: request.runId,
      token,
      fiber,
      start,
      end: start + request.steps.length,
      state: "running",
    });
    if (replaced?.state === "running") {
      yield* FiberSet.run(fibers, Fiber.interrupt(replaced.fiber).pipe(Effect.asVoid));
    }
  });

  const tryStart = Effect.fn("BoardCiPasses.tryStart")(function* (request: BoardCiPassRequest) {
    if (!(yield* deps.admit(request))) return false;
    yield* launch(request);
    return true;
  });

  const start: BoardCiPasses["start"] = Effect.fn("BoardCiPasses.start")(function* (request) {
    queued.delete(String(request.cardId));
    if (yield* tryStart(request)) return true;
    queued.set(String(request.cardId), request);
    return false;
  });

  const admitQueued: BoardCiPasses["admitQueued"] = Effect.fn("BoardCiPasses.admitQueued")(
    function* (held) {
      for (const [cardId, request] of queued) {
        if (held?.(cardId) === true) continue;
        // Capacity is per worker, so a full worker must not hold back the rest.
        if (!(yield* tryStart(request))) continue;
        // The runner's first step report moves the card from queued to running.
        queued.delete(cardId);
      }
    },
  );

  const cancel: BoardCiPasses["cancel"] = Effect.fn("BoardCiPasses.cancel")(function* (cardId) {
    const waiting = queued.get(String(cardId));
    if (waiting !== undefined) {
      queued.delete(String(cardId));
      return waiting.runId;
    }
    const entry = running.get(String(cardId));
    if (entry === undefined) return null;
    running.delete(String(cardId));
    if (entry.state === "running") {
      yield* FiberSet.run(fibers, Fiber.interrupt(entry.fiber).pipe(Effect.asVoid));
    }
    return entry.runId;
  });

  const claim: BoardCiPasses["claim"] = (cardId, token) => {
    const entry = running.get(String(cardId));
    if (entry?.token !== token || entry.state !== "finishing") return false;
    entry.state = "claimed";
    return true;
  };

  const settle: BoardCiPasses["settle"] = (cardId, token) => {
    if (owns(cardId, token)) running.delete(String(cardId));
  };

  return {
    start,
    admitQueued,
    cancel,
    current: (cardId) =>
      running.get(String(cardId))?.runId ?? queued.get(String(cardId))?.runId ?? null,
    entry: (cardId) => {
      const entry = running.get(String(cardId));
      if (entry !== undefined) {
        return {
          runId: entry.runId,
          state: entry.state,
          token: entry.token,
          start: entry.start,
          end: entry.end,
        };
      }
      const waiting = queued.get(String(cardId));
      if (waiting === undefined) return null;
      const start = waiting.indexOffset ?? 0;
      return {
        runId: waiting.runId,
        state: "queued",
        token: null,
        start,
        end: start + waiting.steps.length,
      };
    },
    claim,
    settle,
    awaitIdle: FiberSet.awaitEmpty(fibers),
    busy: () => [...running.values()].some((entry) => entry.state === "running"),
  } satisfies BoardCiPasses;
});
