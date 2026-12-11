// T3o: the operator inbox (T3O-158). A step's park stamp, for the inbox's wait, and one
// key -> JSON table for inbox-only state (the epoch, card snoozes, acknowledgements and later
// review state), so later inbox cards add rows rather than migrations. The epoch is written
// once: day one shows only waits that are live now.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const stepColumns = yield* sql<{
    readonly name: string;
  }>`PRAGMA table_info(board_card_step_state)`;
  if (!stepColumns.some((column) => column.name === "parked_at")) {
    yield* sql`ALTER TABLE board_card_step_state ADD COLUMN parked_at TEXT`;
  }
  yield* sql`
    CREATE TABLE IF NOT EXISTS boards.board_inbox_state (
      key     TEXT PRIMARY KEY NOT NULL,
      card_id TEXT,
      value   TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS boards.board_inbox_state_card
    ON board_inbox_state (card_id)
  `;
  yield* sql`
    INSERT OR IGNORE INTO board_inbox_state (key, card_id, value)
    VALUES ('epoch', NULL, json_quote(strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
  `;
});
