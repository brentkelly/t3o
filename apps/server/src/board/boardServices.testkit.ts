/**
 * Doubles for the board's own services. `boardEngineDouble` hands each
 * dispatch to the suite's handler and reads the board off the suite's model;
 * `inertBoardQueries` answers every read with "nothing there".
 */
import type { BoardState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { BoardEngine, type BoardEngineShape } from "./BoardEngine.ts";
import { BoardQueries } from "./BoardQueries.ts";
import type { BoardQueriesShape } from "./projection.ts";
import { ThreadGateway, type ThreadGatewayShape } from "./ThreadGateway.ts";
import { inertThreadGateway } from "./threadGateway.testkit.ts";

export const inertBoardQueries = (overrides?: Partial<BoardQueriesShape>): BoardQueriesShape => ({
  loadBoardState: () => Effect.succeed(null),
  boardShellSnapshot: () =>
    Effect.succeed({
      snapshotSequence: 0,
      cards: [],
      labels: [],
      stages: [],
      cardThreads: [],
    }),
  boardArchivedCards: () => Effect.succeed([]),
  boardCardDetail: () => Effect.succeed(null),
  boardCardCiPasses: () => Effect.succeed([]),
  boardCardActivity: () => Effect.succeed([]),
  boardCardBrief: () => Effect.succeed(null),
  boardPlanBody: () => Effect.succeed(null),
  boardCardDecisions: () => Effect.succeed([]),
  boardCardThreads: () => Effect.succeed([]),
  boardAllCardThreads: () => Effect.succeed([]),
  boardCardUsageSummary: () => Effect.succeed(null),
  boardAllCardUsage: () => Effect.succeed(new Map()),
  boardCardIdForThread: () => Effect.succeed(null),
  boardThreadWorker: () => Effect.succeed(null),
  boardThreadTodo: () => Effect.succeed(null),
  boardThreadTodoThreadIds: () => Effect.succeed([]),
  boardSweepThreadTodos: () => Effect.void,
  boardInboxShell: () => Effect.succeed({ epoch: null, snoozes: [], acknowledged: [] }),
  boardInboxLogSync: () => Effect.succeed({ opened: [], closedIds: [], closedBy: new Map() }),
  boardInboxMeasures: () =>
    Effect.succeed({ windowDays: 7, count: 0, medianWaitMs: null, totalWaitMs: 0 }),
  ...overrides,
});

export const boardEngineDouble = (input: {
  readonly dispatch: (command: never) => Effect.Effect<{ readonly sequence: number }>;
  readonly board: Effect.Effect<BoardState | undefined>;
}): BoardEngineShape =>
  ({
    dispatch: input.dispatch as unknown as BoardEngineShape["dispatch"],
    getReadModel: Effect.map(input.board, (board) => (board === undefined ? {} : { board })),
    latestSequence: Effect.succeed(0),
    streamBoardEvents: () => Stream.never,
    liveBoardEvents: Stream.never,
    subscribeBoardEvents: Effect.succeed(Stream.never),
  }) satisfies BoardEngineShape;

/** The doubles as one layer; the thread gateway knows nothing unless given. */
export const boardServicesTestLayer = (input: {
  readonly engine: BoardEngineShape;
  readonly queries?: BoardQueriesShape;
  readonly threads?: ThreadGatewayShape;
}) =>
  Layer.mergeAll(
    Layer.succeed(BoardEngine, input.engine),
    Layer.succeed(BoardQueries, input.queries ?? inertBoardQueries()),
    Layer.succeed(ThreadGateway, input.threads ?? inertThreadGateway()),
  );
