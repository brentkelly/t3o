/**
 * T3o: the operator inbox's persisted state (T3O-158), `board_inbox_state` (migration 088).
 * One key -> JSON row per entry: `epoch`, `snooze:<itemKey>`, `ack:<itemKey>`, and B's
 * `review:<list>` (T3O-160). Entry rows carry their card so a stage change or archive prunes
 * them with one statement; review rows have none and are never pruned.
 */
import {
  BoardInboxAcknowledgement,
  BoardInboxReview,
  BoardInboxSnooze,
  IsoDateTime,
  normalizeBoardInboxState,
  type BoardCardId,
  type BoardInboxShell,
  type BoardInboxState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

const SNOOZE_PREFIX = "snooze:";
const ACK_PREFIX = "ack:";
const REVIEW_PREFIX = "review:";
const EPOCH_KEY = "epoch";

const BoardInboxStateDbRow = Schema.Struct({
  key: Schema.String,
  value: Schema.String,
});

const decodeSnooze = Schema.decodeUnknownOption(Schema.fromJsonString(BoardInboxSnooze));
const decodeAck = Schema.decodeUnknownOption(Schema.fromJsonString(BoardInboxAcknowledgement));
const decodeEpoch = Schema.decodeUnknownOption(Schema.fromJsonString(IsoDateTime));
const encodeSnooze = Schema.encodeSync(Schema.fromJsonString(BoardInboxSnooze));
const encodeAck = Schema.encodeSync(Schema.fromJsonString(BoardInboxAcknowledgement));
const decodeReview = Schema.decodeUnknownOption(Schema.fromJsonString(BoardInboxReview));
const encodeReview = Schema.encodeSync(Schema.fromJsonString(BoardInboxReview));

/** The inbox slice from its rows; an unreadable row is skipped rather than failing the board. */
export function boardInboxShellFromRows(
  rows: ReadonlyArray<{ readonly key: string; readonly value: string }>,
): BoardInboxShell {
  let epoch: string | null = null;
  const snoozes: Array<BoardInboxSnooze> = [];
  const acknowledged: Array<BoardInboxAcknowledgement> = [];
  const reviews: Array<BoardInboxReview> = [];
  for (const row of rows) {
    if (row.key === EPOCH_KEY) {
      const decoded = decodeEpoch(row.value);
      if (decoded._tag === "Some") epoch = decoded.value;
    } else if (row.key.startsWith(SNOOZE_PREFIX)) {
      const decoded = decodeSnooze(row.value);
      if (decoded._tag === "Some") snoozes.push(decoded.value);
    } else if (row.key.startsWith(ACK_PREFIX)) {
      const decoded = decodeAck(row.value);
      if (decoded._tag === "Some") acknowledged.push(decoded.value);
    } else if (row.key.startsWith(REVIEW_PREFIX)) {
      const decoded = decodeReview(row.value);
      if (decoded._tag === "Some") reviews.push(decoded.value);
    }
  }
  return { epoch, ...normalizeBoardInboxState({ snoozes, acknowledged, reviews }) };
}

export function makeBoardInboxQueries(sql: SqlClient.SqlClient) {
  const listRows = SqlSchema.findAll({
    Request: Schema.Void,
    Result: BoardInboxStateDbRow,
    execute: () => sql`SELECT key, value FROM board_inbox_state`,
  });

  const clearEntries = SqlSchema.void({
    Request: Schema.Void,
    execute: () => sql`
      DELETE FROM board_inbox_state
      WHERE key LIKE ${`${SNOOZE_PREFIX}%`} OR key LIKE ${`${ACK_PREFIX}%`}
        OR key LIKE ${`${REVIEW_PREFIX}%`}
    `,
  });

  const insertEntry = SqlSchema.void({
    Request: Schema.Struct({
      key: Schema.String,
      cardId: Schema.NullOr(Schema.String),
      value: Schema.String,
    }),
    execute: (row) => sql`
      INSERT OR REPLACE INTO board_inbox_state (key, card_id, value)
      VALUES (${row.key}, ${row.cardId}, ${row.value})
    `,
  });

  const pruneForCard = SqlSchema.void({
    Request: Schema.Struct({ cardId: Schema.String, stageId: Schema.NullOr(Schema.String) }),
    execute: ({ cardId, stageId }) => sql`
      DELETE FROM board_inbox_state
      WHERE card_id = ${cardId}
        AND (key LIKE ${`${SNOOZE_PREFIX}%`} OR key LIKE ${`${ACK_PREFIX}%`})
        AND (${stageId} IS NULL OR json_extract(value, '$.stageId') IS NOT ${stageId})
    `,
  });

  return {
    listRows: () => listRows(undefined),
    /** Rewrites every entry from the event's whole state: idempotent on replay. */
    replaceState: Effect.fnUntraced(function* (state: BoardInboxState) {
      yield* clearEntries(undefined);
      for (const snooze of state.snoozes) {
        yield* insertEntry({
          key: `${SNOOZE_PREFIX}${snooze.itemKey}`,
          cardId: snooze.cardId,
          value: encodeSnooze(snooze),
        });
      }
      for (const ack of state.acknowledged) {
        yield* insertEntry({
          key: `${ACK_PREFIX}${ack.itemKey}`,
          cardId: ack.cardId,
          value: encodeAck(ack),
        });
      }
      for (const review of state.reviews ?? []) {
        yield* insertEntry({
          key: `${REVIEW_PREFIX}${review.list}`,
          cardId: null,
          value: encodeReview(review),
        });
      }
    }),
    /** Drops the card's entries for any other stage; a null stage (archived, deleted)
        drops them all. */
    pruneForCard: (cardId: BoardCardId, stageId: string | null) =>
      pruneForCard({ cardId, stageId }),
  };
}
