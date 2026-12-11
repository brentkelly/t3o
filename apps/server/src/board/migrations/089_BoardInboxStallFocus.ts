// T3o: operator inbox C (T3O-161). The step's stall episode start, the card's focus, and the
// wait log the inbox's measures read: one row per blocking card item, opened when it appears and
// closed when it goes.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const stepColumns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(board_card_step_state)`;
  if (!stepColumns.some((column) => column.name === "stall_since")) {
    yield* sql`ALTER TABLE board_card_step_state ADD COLUMN stall_since TEXT`;
  }
  const cardColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(board_cards)`;
  if (!cardColumns.some((column) => column.name === "focused_at")) {
    yield* sql`ALTER TABLE board_cards ADD COLUMN focused_at TEXT`;
  }
  yield* sql`
    CREATE TABLE IF NOT EXISTS boards.board_inbox_item_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      item_key   TEXT NOT NULL,
      card_id    TEXT NOT NULL,
      type       TEXT NOT NULL,
      opened_at  TEXT NOT NULL,
      closed_at  TEXT,
      closed_by  TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS boards.board_inbox_item_log_open
    ON board_inbox_item_log (closed_at, item_key)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS boards.board_inbox_item_log_closed
    ON board_inbox_item_log (closed_at)
  `;
});
