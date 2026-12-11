// T3o: a card's suspension (T3O-159), one JSON column read through `isBoardCardSuspended`.
// NULL means not suspended, which every existing card is, so no backfill is needed.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(board_cards)`;
  if (columns.some((column) => column.name === "suspension")) return;
  yield* sql`ALTER TABLE board_cards ADD COLUMN suspension TEXT`;
});
