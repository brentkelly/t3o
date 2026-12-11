/**
 * T3o: the inbox wait log (T3O-161), `board_inbox_item_log` (migration 089). One row per
 * blocking card item, opened when the item appears and closed when it goes, so the inbox can say
 * how long the operator's requests wait. Telemetry nothing branches on: the supervisor's tick
 * writes it directly rather than through a board event (D8).
 */
import {
  BOARD_INBOX_MEASURES_WINDOW_DAYS,
  parseBoardInboxCardItemKey,
  type BoardInboxMeasures,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

const OpenRow = Schema.Struct({ id: Schema.Number, itemKey: Schema.String });
const ClosedRow = Schema.Struct({ openedAt: Schema.String, closedAt: Schema.String });

export interface BoardInboxLogItem {
  readonly itemKey: string;
  readonly cardId: string;
  readonly type: string;
}

export interface BoardInboxLogDiff {
  readonly opened: ReadonlyArray<BoardInboxLogItem>;
  /** Open rows whose item is gone. */
  readonly closedIds: ReadonlyArray<number>;
}

/**
 * Which rows to open and close so the open rows match the blocking items listed now. A card
 * whose thread could not be read this tick keeps its open rows: its Question may just be out of
 * sight.
 */
export function diffBoardInboxLog(
  open: ReadonlyArray<{ readonly id: number; readonly itemKey: string }>,
  items: ReadonlyArray<BoardInboxLogItem>,
  uncertainCardIds: ReadonlySet<string> = new Set(),
): BoardInboxLogDiff {
  const openKeys = new Set(open.map((row) => row.itemKey));
  const liveKeys = new Set(items.map((item) => item.itemKey));
  const uncertain = (itemKey: string) => {
    const cardId = parseBoardInboxCardItemKey(itemKey)?.cardId;
    return cardId !== undefined && uncertainCardIds.has(cardId);
  };
  return {
    opened: items.filter((item) => !openKeys.has(item.itemKey)),
    closedIds: open
      .filter((row) => !liveKeys.has(row.itemKey) && !uncertain(row.itemKey))
      .map((row) => row.id),
  };
}

/** The median of a non-empty list of numbers. */
function median(values: ReadonlyArray<number>): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/** The window's median and total wait over the rows closed in it. Pure, for the read and tests. */
export function boardInboxMeasuresFromRows(
  rows: ReadonlyArray<{ readonly openedAt: string; readonly closedAt: string }>,
): BoardInboxMeasures {
  const waits = rows
    .map((row) => Date.parse(row.closedAt) - Date.parse(row.openedAt))
    .filter((ms) => Number.isFinite(ms) && ms >= 0);
  return {
    windowDays: BOARD_INBOX_MEASURES_WINDOW_DAYS,
    count: waits.length,
    medianWaitMs: waits.length === 0 ? null : median(waits),
    totalWaitMs: waits.reduce((sum, ms) => sum + ms, 0),
  };
}

export function makeBoardInboxLogQueries(sql: SqlClient.SqlClient) {
  const listOpen = SqlSchema.findAll({
    Request: Schema.Void,
    Result: OpenRow,
    execute: () => sql`
      SELECT id, item_key AS "itemKey" FROM board_inbox_item_log WHERE closed_at IS NULL
    `,
  });
  const insert = SqlSchema.void({
    Request: Schema.Struct({
      itemKey: Schema.String,
      cardId: Schema.String,
      type: Schema.String,
      openedAt: Schema.String,
    }),
    execute: (row) => sql`
      INSERT INTO board_inbox_item_log (item_key, card_id, type, opened_at)
      VALUES (${row.itemKey}, ${row.cardId}, ${row.type}, ${row.openedAt})
    `,
  });
  const close = SqlSchema.void({
    Request: Schema.Struct({ id: Schema.Number, closedAt: Schema.String, closedBy: Schema.String }),
    execute: (row) => sql`
      UPDATE board_inbox_item_log SET closed_at = ${row.closedAt}, closed_by = ${row.closedBy}
      WHERE id = ${row.id} AND closed_at IS NULL
    `,
  });
  const listClosedSince = SqlSchema.findAll({
    Request: Schema.Struct({ since: Schema.String }),
    Result: ClosedRow,
    execute: ({ since }) => sql`
      SELECT opened_at AS "openedAt", closed_at AS "closedAt"
      FROM board_inbox_item_log
      WHERE closed_at IS NOT NULL AND closed_at >= ${since}
    `,
  });

  return {
    listOpen: () => listOpen(undefined),
    /** Opens and closes rows so the open set matches `items`; returns what it changed. */
    sync: Effect.fnUntraced(function* (input: {
      readonly items: ReadonlyArray<BoardInboxLogItem>;
      readonly now: string;
      readonly uncertainCardIds?: ReadonlySet<string>;
    }) {
      const open = yield* listOpen(undefined);
      const diff = diffBoardInboxLog(open, input.items, input.uncertainCardIds);
      // `resolved` until a server-handled command says otherwise (A2's eliminate, B's park).
      for (const id of diff.closedIds) {
        yield* close({ id, closedAt: input.now, closedBy: "resolved" });
      }
      for (const item of diff.opened) yield* insert({ ...item, openedAt: input.now });
      return diff;
    }),
    /** The last window's measures, over the waits that ended in it. */
    measures: (now: number) =>
      listClosedSince({
        since: DateTime.formatIso(
          DateTime.makeUnsafe(now - BOARD_INBOX_MEASURES_WINDOW_DAYS * 86_400_000),
        ),
      }).pipe(Effect.map(boardInboxMeasuresFromRows)),
  };
}
