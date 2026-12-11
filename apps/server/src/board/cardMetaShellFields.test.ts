/**
 * Card shell fields not on the aggregate have two producers, a SQL expression on
 * the snapshot query and a JS derivation on the delta path, which must agree.
 * Run through the real seams, where the two producers meet.
 */
import {
  BOARD_LOCAL_WORKER_ID,
  BOARD_SEED_STAGE_IDS,
  BoardCardId,
  boardBriefHasImage,
  boardCardShellFromCard,
  emptyBoardCardMergeStay,
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type BoardCardShell,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { BoardEngine } from "./BoardEngine.ts";
import { BoardQueries } from "./BoardQueries.ts";
import {
  boardStackEngine,
  boardStackSnapshotQuery,
  makeBoardStackTestLayer,
} from "./boardStack.testkit.ts";

/** One database per scenario: commands are deduped by `commandId` and every
    scenario shares a seed, so a shared database would let one scenario's writes
    satisfy the next one's dispatch. */
const makeTestLayer = makeBoardStackTestLayer;

const createdAt = "2026-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project-board");
const cardId = BoardCardId.make("card-meta");
const draftCardId = BoardCardId.make("card-meta-draft");

const createProject = {
  type: "project.create",
  commandId: CommandId.make("cmd-project"),
  projectId,
  title: "Board Project",
  workspaceRoot: "/tmp/project-board",
  defaultModelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5-codex",
  },
  createdAt,
} as const;

const seedCard = (brief?: string) =>
  Effect.gen(function* () {
    const engine = yield* boardStackEngine;
    yield* engine.dispatch(createProject);
    yield* engine.dispatch({
      type: "board.card.create",
      commandId: CommandId.make("cmd-create"),
      cardId,
      projectId,
      title: "A card with a footer",
      orderKey: "m",
      ...(brief === undefined ? {} : { brief }),
      createdAt,
    });
    return engine;
  });

const cardsOf = (snapshot: {
  readonly cards: ReadonlyArray<BoardCardShell>;
}): ReadonlyArray<BoardCardShell> => snapshot.cards;

const shellCard = Effect.gen(function* () {
  const snapshotQuery = yield* boardStackSnapshotQuery;
  const snapshot = yield* snapshotQuery.getBoardSnapshot();
  return cardsOf(snapshot).find((card) => card.cardId === cardId);
});

/** Both spellings of the image rule over the same inputs. `boardBriefHasImage`
    is the JS one; the SQL one is the `LIKE` pair on `listBoardCardShellRows`,
    exercised here by writing each fixture as a real brief and reading the shell
    back. A disagreement here is the bug this pairing exists to catch. */
const IMAGE_FIXTURES: ReadonlyArray<readonly [string, boolean]> = [
  ["A brief with a ![screenshot](./shot.png) in it", true],
  ['Pasted markup: <img src="shot.png" alt="shot">', true],
  ["Multi\nline: ![an alt that\nwraps](shot.png)", true],
  ["Alt and target split apart: ![alt]\n(shot.png)", false],
  ['Shouty markup: <IMG SRC="shot.png">', true],
  ["Just words about images and pictures", false],
  ["A link, not an image: [the design](https://example.com)", false],
  ["An empty alt: ![](./shot.png)", true],
  ["Bracket noise [a] and parens (b) but no image", false],
];

describe("boardBriefHasImage", () => {
  it("matches a markdown image or an img tag, and nothing else", () => {
    for (const [brief, expected] of IMAGE_FIXTURES) {
      assert.strictEqual(boardBriefHasImage(brief), expected, brief);
    }
  });
});

it.layer(makeTestLayer("t3o-card-meta-1-"))("brief image, snapshot vs delta", (it) => {
  it.effect("derives the same flag in SQL as the contracts helper does in JS", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      yield* engine.dispatch(createProject);
      const snapshotQuery = yield* boardStackSnapshotQuery;

      for (const [index, [brief, expected]] of IMAGE_FIXTURES.entries()) {
        const fixtureId = BoardCardId.make(`card-fixture-${index}`);
        yield* engine.dispatch({
          type: "board.card.create",
          commandId: CommandId.make(`cmd-fixture-${index}`),
          cardId: fixtureId,
          projectId,
          title: `Fixture ${index}`,
          orderKey: `m${index}`,
          brief,
          createdAt,
        });
        const snapshot = yield* snapshotQuery.getBoardSnapshot();
        const card = cardsOf(snapshot).find((entry) => entry.cardId === fixtureId);
        assert.strictEqual(
          card?.briefHasImage,
          expected,
          `SQL disagreed with boardBriefHasImage on: ${brief}`,
        );
      }
    }),
  );
});

it.layer(makeTestLayer("t3o-card-meta-2-"))("brief image over the card's life", (it) => {
  it.effect("raises the flag with the brief and clears it when the image goes", () =>
    Effect.gen(function* () {
      const engine = yield* seedCard();
      assert.strictEqual(
        (yield* shellCard)?.briefHasImage,
        false,
        "a card created without a brief has no image",
      );

      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-add-image"),
        cardId,
        brief: "Here is the mockup: ![mockup](./mockup.png)",
        createdAt,
      });
      assert.strictEqual((yield* shellCard)?.briefHasImage, true);

      // Editing the image back out has to clear the icon — which is why the
      // resting value is the ABSENT key rather than `false`.
      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-drop-image"),
        cardId,
        brief: "Here is the mockup, described in words instead.",
        createdAt,
      });
      assert.strictEqual((yield* shellCard)?.briefHasImage, false);

      // A card edit that does not touch the brief must not disturb the flag.
      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-add-image-again"),
        cardId,
        brief: 'Back again: <img src="mockup.png">',
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-retitle"),
        cardId,
        title: "Renamed, brief untouched",
        createdAt,
      });
      assert.strictEqual((yield* shellCard)?.briefHasImage, true);
    }),
  );
});

it.layer(makeTestLayer("t3o-card-meta-3-"))("plan count", (it) => {
  it.effect("counts the card's plans on the shell and follows a re-proposal", () =>
    Effect.gen(function* () {
      const engine = yield* seedCard();
      assert.strictEqual((yield* shellCard)?.planCount, 0, "a planless card counts none");

      yield* engine.dispatch({
        type: "board.plans.propose",
        commandId: CommandId.make("cmd-propose"),
        cardId,
        plans: [
          { key: "one", title: "First", summary: "s", dependsOn: [], body: "# One" },
          { key: "two", title: "Second", summary: "s", dependsOn: ["one"], body: "# Two" },
        ],
        splitRationale:
          "Two independently shippable halves: the schema migration and the UI both want their own review.",
        createdAt,
      });
      assert.strictEqual((yield* shellCard)?.planCount, 2);

      // A proposal REPLACES the set wholesale, so the count must come down too.
      yield* engine.dispatch({
        type: "board.plans.propose",
        commandId: CommandId.make("cmd-repropose"),
        cardId,
        plans: [{ key: "one", title: "First", summary: "s", dependsOn: [], body: "# One" }],
        splitRationale: null,
        createdAt,
      });
      assert.strictEqual((yield* shellCard)?.planCount, 1);
    }),
  );
});

it.layer(makeTestLayer("t3o-card-meta-3-"))("pull request, snapshot vs delta", (it) => {
  it.effect("carries the card's PR number on the SNAPSHOT, not only on deltas", () =>
    Effect.gen(function* () {
      // The failure this exists to catch: `prNumber` derived only on the delta
      // path lights the badge while the client stays connected and drops it on
      // every reload, because the snapshot is a separate SQL producer. The two
      // must agree — that is the whole point of this file.
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      yield* engine.dispatch(createProject);
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-pr-card"),
        cardId,
        projectId,
        title: "Card with a pull request",
        orderKey: "m",
        createdAt,
      });

      const shellCard = Effect.map(snapshotQuery.getBoardSnapshot(), (snapshot) =>
        cardsOf(snapshot).find((entry) => entry.cardId === cardId),
      );

      // Before any lookup: absent key, and `hasPr` false — a PR-less board
      // pays zero wire bytes for the field.
      const before = yield* shellCard;
      assert.strictEqual(before?.hasPr, false);
      assert.strictEqual("prNumber" in (before ?? {}), false);

      yield* engine.dispatch({
        type: "board.card.record-pull-request",
        commandId: CommandId.make("cmd-record-pr"),
        cardId,
        pullRequest: {
          number: 284,
          url: "https://github.com/acme/repo/pull/284",
          state: "open",
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: createdAt,
        },
        createdAt,
      });

      const linked = yield* shellCard;
      assert.strictEqual(linked?.prNumber, 284);
      assert.strictEqual(linked?.hasPr, true);

      // Clearing is a real value, not "no data": the badge must be able to go.
      // It goes from an OPEN link — a merged one is never unlinked (the
      // decider refuses it), so the merged badge is asserted after this.
      yield* engine.dispatch({
        type: "board.card.record-pull-request",
        commandId: CommandId.make("cmd-record-pr-cleared"),
        cardId,
        pullRequest: null,
        createdAt,
      });
      const cleared = yield* shellCard;
      assert.strictEqual(cleared?.hasPr, false);
      assert.strictEqual("prNumber" in (cleared ?? {}), false);

      // A merged PR is still a PR: the badge keeps the number after the work
      // lands, which is what makes a Done card traceable to its change.
      yield* engine.dispatch({
        type: "board.card.record-pull-request",
        commandId: CommandId.make("cmd-record-pr-merged"),
        cardId,
        pullRequest: {
          number: 284,
          url: "https://github.com/acme/repo/pull/284",
          state: "merged",
          title: null,
          headBranch: "board/card-1",
          baseRef: "main",
          checkedAt: createdAt,
        },
        createdAt,
      });
      const merged = yield* shellCard;
      assert.strictEqual(merged?.prNumber, 284);
      assert.strictEqual(merged?.hasPr, true);
    }),
  );

  it.effect("a title-only pull-request update writes the title without an is-open row", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const titleCardId = BoardCardId.make("card-pr-title-only");
      yield* engine.dispatch(createProject);
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-pr-title-card"),
        cardId: titleCardId,
        projectId,
        title: "Card with a title-only PR update",
        orderKey: "n",
        createdAt,
      });
      const record = (suffix: string, title: string | null) =>
        engine.dispatch({
          type: "board.card.record-pull-request",
          commandId: CommandId.make(`cmd-pr-title-${suffix}`),
          cardId: titleCardId,
          pullRequest: {
            number: 110,
            url: "https://github.com/acme/repo/pull/110",
            state: "open",
            title,
            headBranch: "board/t3o-5",
            baseRef: "t3o",
            checkedAt: createdAt,
          },
          createdAt,
        });
      yield* record("linked", null);
      yield* record("titled", "Summary tab");
      const board = yield* BoardQueries;
      assert.isNotNull(board);
      const activity = yield* board!.boardCardActivity(titleCardId);
      const prRows = activity.filter(
        (entry) =>
          entry.kind === "card-pull-request-linked" ||
          entry.kind === "card-pull-request-state-changed" ||
          entry.kind === "card-pull-request-merged",
      );
      assert.strictEqual(prRows.length, 1);
      assert.strictEqual(prRows[0]?.kind, "card-pull-request-linked");
      const card = (yield* snapshotQuery.getCommandReadModel()).board?.cards.find(
        (entry) => entry.id === titleCardId,
      );
      assert.strictEqual(card?.pullRequest?.title, "Summary tab");
    }),
  );

  it.effect("a merged pull request can gain a title without a second merged row", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const mergedTitleCardId = BoardCardId.make("card-pr-merged-title");
      yield* engine.dispatch(createProject);
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-pr-merged-title-card"),
        cardId: mergedTitleCardId,
        projectId,
        title: "Card with a merged title backfill",
        orderKey: "o",
        createdAt,
      });
      const record = (suffix: string, state: "open" | "merged", title: string | null) =>
        engine.dispatch({
          type: "board.card.record-pull-request",
          commandId: CommandId.make(`cmd-pr-merged-title-${suffix}`),
          cardId: mergedTitleCardId,
          pullRequest: {
            number: 110,
            url: "https://github.com/acme/repo/pull/110",
            state,
            title,
            headBranch: "board/t3o-5",
            baseRef: "t3o",
            checkedAt: createdAt,
          },
          createdAt,
        });
      yield* record("linked", "open", null);
      yield* record("merged", "merged", null);
      yield* record("titled", "merged", "Summary tab");
      const board = yield* BoardQueries;
      assert.isNotNull(board);
      const activity = yield* board!.boardCardActivity(mergedTitleCardId);
      const mergedRows = activity.filter((entry) => entry.kind === "card-pull-request-merged");
      const stateRows = activity.filter(
        (entry) => entry.kind === "card-pull-request-state-changed",
      );
      assert.strictEqual(mergedRows.length, 1);
      assert.strictEqual(stateRows.length, 0);
      const card = (yield* snapshotQuery.getCommandReadModel()).board?.cards.find(
        (entry) => entry.id === mergedTitleCardId,
      );
      assert.strictEqual(card?.pullRequest?.title, "Summary tab");
      assert.strictEqual(card?.pullRequest?.state, "merged");
    }),
  );

  it.effect(
    "carries the Draft tag on the SNAPSHOT and the delta alike, and drops it (T3O-12)",
    () =>
      Effect.gen(function* () {
        const engine = yield* boardStackEngine;
        const snapshotQuery = yield* boardStackSnapshotQuery;
        yield* engine.dispatch(createProject);
        yield* engine.dispatch({
          type: "board.card.create",
          commandId: CommandId.make("cmd-draft-card"),
          cardId: draftCardId,
          projectId,
          title: "Card with a draft pull request",
          orderKey: "n",
          createdAt,
        });
        const shellCard = Effect.map(snapshotQuery.getBoardSnapshot(), (snapshot) =>
          cardsOf(snapshot).find((entry) => entry.cardId === draftCardId),
        );
        const deltaCard = Effect.map(snapshotQuery.getCommandReadModel(), (model) => {
          const aggregate = model.board?.cards.find((entry) => entry.id === draftCardId);
          return aggregate === undefined ? undefined : boardCardShellFromCard(aggregate);
        });
        const record = (suffix: string, isDraft: boolean) =>
          engine.dispatch({
            type: "board.card.record-pull-request",
            commandId: CommandId.make(`cmd-record-draft-${suffix}`),
            cardId: draftCardId,
            pullRequest: {
              number: 412,
              url: "https://github.com/acme/repo/pull/412",
              state: "open",
              title: null,
              headBranch: "board/card-draft",
              baseRef: "main",
              ...(isDraft ? { isDraft: true } : {}),
              checkedAt: createdAt,
            },
            createdAt,
          });

        yield* record("draft", true);
        assert.strictEqual((yield* shellCard)?.prDraft, true);
        assert.strictEqual((yield* deltaCard)?.prDraft, true);

        // Marked ready: the tag goes, on both producers, and costs no bytes.
        yield* record("ready", false);
        assert.isFalse("prDraft" in ((yield* shellCard) ?? {}));
        assert.isFalse("prDraft" in ((yield* deltaCard) ?? {}));
      }),
  );

  it.effect("keeps the badge on a RETIRED pull request across a round boundary", () =>
    Effect.gen(function* () {
      // A second round nulls `pullRequest` until it opens one; both producers
      // fall back to the newest retired round so the merged pull request stays
      // reachable meanwhile.
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      // Its own card id: the tests in this layer share one database, so
      // reusing `cardId` would collide with the card an earlier scenario made.
      const roundCardId = BoardCardId.make("card-second-round");
      yield* engine.dispatch(createProject);
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-round-card"),
        cardId: roundCardId,
        projectId,
        title: "Card on its second round",
        orderKey: "m",
        createdAt,
      });
      const shellCard = Effect.map(snapshotQuery.getBoardSnapshot(), (snapshot) =>
        cardsOf(snapshot).find((entry) => entry.cardId === roundCardId),
      );

      // Round one: a worktree, a merged pull request, then the reclaim that
      // settling the card at Done performs.
      yield* engine.dispatch({
        type: "board.card.place",
        commandId: CommandId.make("cmd-round-1-place"),
        cardId: roundCardId,
        workerId: BOARD_LOCAL_WORKER_ID,
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.provision-worktree",
        commandId: CommandId.make("cmd-round-1-provision"),
        cardId: roundCardId,
        branch: "board/card-second-round",
        baseRefName: "main",
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.record-worktree",
        commandId: CommandId.make("cmd-round-1-record"),
        cardId: roundCardId,
        path: "/tmp/wt/card-second-round",
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.record-pull-request",
        commandId: CommandId.make("cmd-round-1-pr"),
        cardId: roundCardId,
        pullRequest: {
          number: 284,
          url: "https://github.com/acme/repo/pull/284",
          state: "merged",
          title: null,
          headBranch: "board/card-second-round",
          baseRef: "main",
          checkedAt: createdAt,
        },
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.move",
        commandId: CommandId.make("cmd-round-1-done"),
        cardId: roundCardId,
        toStage: BOARD_SEED_STAGE_IDS.done,
        override: true,
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.reclaim-worktree",
        commandId: CommandId.make("cmd-round-1-reclaim"),
        cardId: roundCardId,
        outcome: "removed",
        createdAt,
      });
      assert.strictEqual((yield* shellCard)?.prNumber, 284);

      // Leaving Done retires the merged pull request and clears the card's
      // current one, whatever became of its worktree.
      yield* engine.dispatch({
        type: "board.card.move",
        commandId: CommandId.make("cmd-round-2-reopen"),
        cardId: roundCardId,
        toStage: BOARD_SEED_STAGE_IDS.building,
        override: true,
        createdAt,
      });
      const secondRound = yield* shellCard;
      // The SQL producer read it out of `pull_request_history`, since
      // `pull_request` is now NULL — the fallback the JS producer makes on the
      // delta path, and the pair must agree.
      assert.strictEqual(secondRound?.prNumber, 284);
      assert.strictEqual(secondRound?.hasPr, true);
    }),
  );

  it.effect("carries the PR number onto the ARCHIVED shell too", () =>
    Effect.gen(function* () {
      // A third producer: the archive page has its own SQL query and mapper, so
      // it can drop a field the live pair agree on.
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const archivedId = BoardCardId.make("card-archived-pr");
      yield* engine.dispatch(createProject);
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-archived-pr-card"),
        cardId: archivedId,
        projectId,
        title: "Abandoned but linked",
        orderKey: "z",
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.record-pull-request",
        commandId: CommandId.make("cmd-archived-pr-record"),
        cardId: archivedId,
        pullRequest: {
          number: 512,
          url: "https://github.com/acme/repo/pull/512",
          state: "closed",
          title: null,
          headBranch: "board/card-archived-pr",
          baseRef: "main",
          checkedAt: createdAt,
        },
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.archive",
        commandId: CommandId.make("cmd-archive-pr-card"),
        cardId: archivedId,
        createdAt,
      });

      const archived = yield* snapshotQuery.getArchivedBoardCards();
      const card = cardsOf(archived).find((entry) => entry.cardId === archivedId);
      assert.strictEqual(card?.prNumber, 512);
      assert.strictEqual(card?.hasPr, true);
    }),
  );
});

it.layer(makeTestLayer("t3o-card-meta-4-"))("sub-board parent, snapshot vs delta", (it) => {
  it.effect("carries a child's parentCardId on the SNAPSHOT, not only on deltas", () =>
    Effect.gen(function* () {
      // `parentCardId` missing from the snapshot producer would flatten the
      // sub-board on every reload: children reappear on the root board and an
      // approved parent goes back to "Needs approval".
      const engine = yield* seedCard();
      const snapshotQuery = yield* boardStackSnapshotQuery;
      yield* engine.dispatch({
        type: "board.plans.propose",
        commandId: CommandId.make("cmd-split-propose"),
        cardId,
        plans: [
          { key: "one", title: "First", summary: "s", dependsOn: [], body: "# One" },
          { key: "two", title: "Second", summary: "s", dependsOn: ["one"], body: "# Two" },
        ],
        splitRationale:
          "Two independently shippable halves: the schema migration and the UI both want their own review.",
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.plans.approve",
        commandId: CommandId.make("cmd-split-approve"),
        cardId,
        createdAt,
      });

      const cards = cardsOf(yield* snapshotQuery.getBoardSnapshot());
      const children = cards.filter((entry) => entry.parentCardId === cardId);
      assert.strictEqual(children.length, 2, "both materialised children name their parent");
      // Omitted for a top-level card, which is what keeps a split-less board's
      // shell payload byte-identical to its pre-sub-board self.
      const parent = cards.find((entry) => entry.cardId === cardId);
      assert.strictEqual("parentCardId" in (parent ?? {}), false);
    }),
  );

  it.effect("carries the parent onto the ARCHIVED shell too", () =>
    Effect.gen(function* () {
      // The archive's own query and mapper, the third producer: restoring a
      // child has to put it back in its sub-board, not on the root board.
      const engine = yield* seedCard();
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const childId = BoardCardId.make("card-archived-child");
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-archived-child-create"),
        cardId: childId,
        projectId,
        title: "A child, archived",
        orderKey: "z",
        parentCardId: cardId,
        stage: BOARD_SEED_STAGE_IDS.ready,
        createdAt,
      });
      yield* engine.dispatch({
        type: "board.card.archive",
        commandId: CommandId.make("cmd-archive-child"),
        cardId: childId,
        createdAt,
      });

      const archived = cardsOf(yield* snapshotQuery.getArchivedBoardCards());
      assert.strictEqual(archived.find((entry) => entry.cardId === childId)?.parentCardId, cardId);
    }),
  );
});

it.layer(makeTestLayer("t3o-card-schedule-"))("scheduled start, column to shell (T3O-19)", (it) => {
  const AT = "2026-03-04T09:00:00.000Z";
  const LATER = "2026-03-05T21:00:00.000Z";

  it.effect("survives the create → column → shell round trip and clears back to absent", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      yield* engine.dispatch(createProject);
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-create-scheduled"),
        cardId,
        projectId,
        title: "A card that waits",
        orderKey: "m",
        scheduledStartAt: AT,
        createdAt,
      });

      // Written to `board_cards.scheduled_start_at` by the SQL projector and
      // read back by the shell query — the pair that keeps a scheduled card's
      // pill from vanishing on reconnect.
      assert.strictEqual((yield* shellCard)?.scheduledStartAt, AT);

      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-reschedule"),
        cardId,
        scheduledStartAt: LATER,
        createdAt,
      });
      assert.strictEqual((yield* shellCard)?.scheduledStartAt, LATER);

      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-unschedule"),
        cardId,
        scheduledStartAt: null,
        createdAt,
      });
      // Absent, not null: an unscheduled card's shell is byte-for-byte
      // what it was before this field existed, which is what keeps the
      // per-card budget and the linear snapshot growth unchanged.
      const cleared = yield* shellCard;
      assert.isFalse(cleared !== undefined && "scheduledStartAt" in cleared);
    }),
  );
});

it.layer(makeTestLayer("t3o-card-priority-"))("card priority, column to shell (T3O-95)", (it) => {
  it.effect("survives the create → column → shell round trip and omits normal", () =>
    Effect.gen(function* () {
      const engine = yield* boardStackEngine;
      const snapshotQuery = yield* boardStackSnapshotQuery;
      const modelPriority = Effect.map(
        snapshotQuery.getCommandReadModel(),
        (model) => model.board?.cards.find((card) => card.id === cardId)?.priority,
      );
      yield* engine.dispatch(createProject);
      yield* engine.dispatch({
        type: "board.card.create",
        commandId: CommandId.make("cmd-create-urgent"),
        cardId,
        projectId,
        title: "An urgent card",
        orderKey: "m",
        priority: "urgent",
        createdAt,
      });
      assert.strictEqual((yield* shellCard)?.priority, "urgent");
      assert.strictEqual(yield* modelPriority, "urgent");

      yield* engine.dispatch({
        type: "board.card.update",
        commandId: CommandId.make("cmd-normal"),
        cardId,
        priority: "normal",
        createdAt,
      });
      assert.strictEqual(yield* modelPriority, "normal");
      const normal = yield* shellCard;
      assert.isFalse(normal !== undefined && "priority" in normal);
    }),
  );
});

it.layer(makeTestLayer("t3o-card-unscheduled-"))("no scheduled start (T3O-19)", (it) => {
  it.effect("leaves an unscheduled card's shell without the key at all", () =>
    Effect.gen(function* () {
      const card = yield* seedCard().pipe(Effect.andThen(shellCard));
      assert.isFalse(card !== undefined && "scheduledStartAt" in card);
    }),
  );
});

it.layer(makeTestLayer("t3o-card-auto-merge-"))(
  "auto-merge hold, column to shell (T3O-38)",
  (it) => {
    const HELD_SINCE = "2026-03-04T09:00:00.000Z";
    const RETRY_AT = "2026-03-04T09:03:00.000Z";

    it.effect("carries the hold's three shell facts on the SNAPSHOT, not only on deltas", () =>
      Effect.gen(function* () {
        const engine = yield* seedCard();

        // Nothing yet: an unheld, unarmed card is byte-for-byte what it was
        // before these three keys existed, which is what keeps the per-card
        // budget and the linear snapshot growth unchanged.
        const quiet = yield* shellCard;
        assert.isFalse(quiet !== undefined && "autoMergeHeldSince" in quiet);
        assert.isFalse(quiet !== undefined && "autoMergeGaveUp" in quiet);
        assert.isFalse(quiet !== undefined && "autoMergeSetting" in quiet);

        yield* engine.dispatch({
          type: "board.card.set-automation",
          commandId: CommandId.make("cmd-arm-auto-merge"),
          cardId,
          autoMerge: true,
          createdAt,
        });
        assert.strictEqual((yield* shellCard)?.autoMergeSetting, true);

        // A SOFT hold: the clock runs, the pill reads "held", and `gaveUp` stays
        // absent because rungs remain.
        yield* engine.dispatch({
          type: "board.card.record-auto-merge-hold",
          commandId: CommandId.make("cmd-hold-soft"),
          cardId,
          hold: {
            reason: "Required status check 'test' has not passed.",
            classification: "soft",
            detail: "3 of 5 checks green",
            attempt: 2,
            heldSince: HELD_SINCE,
            retryAt: RETRY_AT,
            headSha: "sha-one",
          },
          createdAt,
        });
        const soft = yield* shellCard;
        assert.strictEqual(soft?.autoMergeHeldSince, HELD_SINCE);
        assert.isFalse(soft !== undefined && "autoMergeGaveUp" in soft);

        // The ladder stops. `heldSince` is unchanged — the clock measures the
        // whole wait — and the label flips.
        yield* engine.dispatch({
          type: "board.card.record-auto-merge-hold",
          commandId: CommandId.make("cmd-hold-hard"),
          cardId,
          hold: {
            reason: "ci/test failed.",
            classification: "checks-failed",
            detail: "3 of 5 checks green · ci/test failed",
            attempt: 3,
            heldSince: HELD_SINCE,
            retryAt: null,
            headSha: "sha-one",
          },
          createdAt,
        });
        const hard = yield* shellCard;
        assert.strictEqual(hard?.autoMergeHeldSince, HELD_SINCE);
        assert.strictEqual(hard?.autoMergeGaveUp, true);

        // The pair, asserted directly: the SQL snapshot producer above against
        // the JS delta producer over the same aggregate. A disagreement here is
        // a pill that appears after an edit and vanishes on reconnect, which is
        // the whole reason this file exists.
        const snapshotQuery = yield* boardStackSnapshotQuery;
        const model = yield* snapshotQuery.getCommandReadModel();
        const aggregate = model.board?.cards.find((entry) => entry.id === cardId);
        assert.isDefined(aggregate);
        const delta = boardCardShellFromCard(aggregate!);
        assert.strictEqual(delta.autoMergeHeldSince, hard?.autoMergeHeldSince);
        assert.strictEqual(delta.autoMergeGaveUp, hard?.autoMergeGaveUp);
        assert.strictEqual(delta.autoMergeSetting, hard?.autoMergeSetting);
        assert.strictEqual(delta.autoPlanPending, hard?.autoPlanPending);

        // T3o: a held automation gate rides both producers, and clears (T3O-115).
        const block = { gate: "build", reason: "move-refused", detail: "Not now." } as const;
        yield* engine.dispatch({
          type: "board.card.update",
          commandId: CommandId.make("cmd-gate-block"),
          cardId,
          gateBlock: block,
          createdAt,
        });
        const held = yield* shellCard;
        assert.deepStrictEqual(held?.gateBlock, block);
        const heldModel = yield* snapshotQuery.getCommandReadModel();
        const heldAggregate = heldModel.board?.cards.find((entry) => entry.id === cardId);
        assert.deepStrictEqual(boardCardShellFromCard(heldAggregate!).gateBlock, block);
        yield* engine.dispatch({
          type: "board.card.update",
          commandId: CommandId.make("cmd-gate-unblock"),
          cardId,
          gateBlock: null,
          createdAt,
        });
        const unblocked = yield* shellCard;
        assert.isFalse(unblocked !== undefined && "gateBlock" in unblocked);

        // T3o: a merge queue place rides both producers; one left from an earlier stay does not
        // (T3O-128).
        const stay = (stageEnteredAt: string | null) => ({
          ...emptyBoardCardMergeStay(stageEnteredAt),
          queuedAt: createdAt,
        });
        const entered = heldAggregate!.stageEnteredAt ?? null;
        for (const [label, stageEnteredAt, expected] of [
          ["this stay", entered, true],
          ["an earlier stay", "1999-01-01T00:00:00.000Z", false],
        ] as const) {
          yield* engine.dispatch({
            type: "board.card.update",
            commandId: CommandId.make(`cmd-merge-queue-${label}`),
            cardId,
            mergeStay: stay(stageEnteredAt),
            createdAt,
          });
          const queuedShell = yield* shellCard;
          assert.strictEqual(queuedShell?.mergeQueued === true, expected, label);
          const queuedModel = yield* snapshotQuery.getCommandReadModel();
          const queuedAggregate = queuedModel.board?.cards.find((entry) => entry.id === cardId);
          assert.strictEqual(
            boardCardShellFromCard(queuedAggregate!).mergeQueued === true,
            expected,
            label,
          );
        }

        // T3o: a suspension rides both producers, and clears (T3O-159).
        yield* engine.dispatch({
          type: "board.card.eliminate",
          commandId: CommandId.make("cmd-eliminate"),
          cardId,
          confirmCardKey: heldAggregate!.key,
          createdAt,
        });
        assert.strictEqual((yield* shellCard)?.suspension, "eliminating");
        const eliminatingModel = yield* snapshotQuery.getCommandReadModel();
        const eliminating = eliminatingModel.board?.cards.find((entry) => entry.id === cardId);
        assert.strictEqual(boardCardShellFromCard(eliminating!).suspension, "eliminating");
        yield* engine.dispatch({
          type: "board.card.uneliminate",
          commandId: CommandId.make("cmd-uneliminate"),
          cardId,
          createdAt,
        });
        const undone = yield* shellCard;
        assert.isFalse(undone !== undefined && "suspension" in undone);

        // Disarming clears the hold and, with it, both hold keys — the
        // reverse state a one-way door would have missed.
        yield* engine.dispatch({
          type: "board.card.set-automation",
          commandId: CommandId.make("cmd-disarm-auto-merge"),
          cardId,
          autoMerge: null,
          createdAt,
        });
        const cleared = yield* shellCard;
        assert.isFalse(cleared !== undefined && "autoMergeHeldSince" in cleared);
        assert.isFalse(cleared !== undefined && "autoMergeGaveUp" in cleared);
        assert.isFalse(cleared !== undefined && "autoMergeSetting" in cleared);
      }),
    );
  },
);

it.layer(makeTestLayer("t3o-card-worktree-kept-"))(
  "worktree pair, column to shell (T3O-52)",
  (it) => {
    it.effect(
      "carries the worktree pair on the SNAPSHOT and the archive, agreeing with the delta",
      () =>
        Effect.gen(function* () {
          const engine = yield* seedCard();
          const snapshotQuery = yield* boardStackSnapshotQuery;
          const quiet = yield* shellCard;
          assert.isFalse(quiet !== undefined && "worktreeReady" in quiet);
          assert.isFalse(quiet !== undefined && "worktreeKeptReason" in quiet);

          yield* engine.dispatch({
            type: "board.card.place",
            commandId: CommandId.make("cmd-place"),
            cardId,
            workerId: BOARD_LOCAL_WORKER_ID,
            createdAt,
          });
          yield* engine.dispatch({
            type: "board.card.provision-worktree",
            commandId: CommandId.make("cmd-provision"),
            cardId,
            branch: "board/card-meta",
            baseRefName: "main",
            createdAt,
          });
          // T3O-87: while it is made, the shell still knows the card is placed.
          const provisioning = yield* shellCard;
          assert.strictEqual(provisioning?.worktreeProvisioning, true);
          assert.isFalse(provisioning !== undefined && "worktreeReady" in provisioning);
          const provisioningModel = yield* snapshotQuery.getCommandReadModel();
          const provisioningAggregate = provisioningModel.board?.cards.find(
            (entry) => entry.id === cardId,
          );
          assert.strictEqual(
            boardCardShellFromCard(provisioningAggregate!).worktreeProvisioning,
            true,
          );
          yield* engine.dispatch({
            type: "board.card.record-worktree",
            commandId: CommandId.make("cmd-record"),
            cardId,
            path: "/tmp/worktrees/card-meta",
            createdAt,
          });
          const ready = yield* shellCard;
          assert.strictEqual(ready?.worktreeReady, true);
          assert.isFalse(ready !== undefined && "worktreeProvisioning" in ready);
          assert.isFalse(ready !== undefined && "worktreeKeptReason" in ready);

          yield* engine.dispatch({
            type: "board.card.reclaim-worktree",
            commandId: CommandId.make("cmd-kept"),
            cardId,
            outcome: "blocked",
            reason: "1 uncommitted change (README.md)",
            createdAt,
          });
          const kept = yield* shellCard;
          assert.strictEqual(kept?.worktreeReady, true);
          assert.strictEqual(kept?.worktreeKeptReason, "1 uncommitted change (README.md)");

          // The pair: SQL snapshot against the JS delta over the same aggregate.
          const model = yield* snapshotQuery.getCommandReadModel();
          const aggregate = model.board?.cards.find((entry) => entry.id === cardId);
          assert.isDefined(aggregate);
          const delta = boardCardShellFromCard(aggregate!);
          assert.strictEqual(delta.worktreeReady, kept?.worktreeReady);
          assert.strictEqual(delta.worktreeKeptReason, kept?.worktreeKeptReason);

          yield* engine.dispatch({
            type: "board.card.reclaim-worktree",
            commandId: CommandId.make("cmd-kept-again"),
            cardId,
            outcome: "blocked",
            reason: "1 uncommitted change (README.md)",
            createdAt,
          });

          // An archived card keeps the flag — archive is where it matters most.
          yield* engine.dispatch({
            type: "board.card.archive",
            commandId: CommandId.make("cmd-archive"),
            cardId,
            createdAt,
          });
          const archived = cardsOf(yield* snapshotQuery.getArchivedBoardCards()).find(
            (entry) => entry.cardId === cardId,
          );
          assert.strictEqual(archived?.worktreeReady, true);
          assert.strictEqual(archived?.worktreeKeptReason, "1 uncommitted change (README.md)");

          // Removed: both keys go, the reverse state.
          yield* engine.dispatch({
            type: "board.card.reclaim-worktree",
            commandId: CommandId.make("cmd-removed"),
            cardId,
            outcome: "removed",
            forced: true,
            // The remove script failed, and the removal went ahead.
            hookWarning: 'Remove script "park" exited with code 1',
            createdAt,
          });
          const gone = cardsOf(yield* snapshotQuery.getArchivedBoardCards()).find(
            (entry) => entry.cardId === cardId,
          );
          assert.isFalse(gone !== undefined && "worktreeReady" in gone);
          assert.isFalse(gone !== undefined && "worktreeKeptReason" in gone);

          // The rail: one `kept` row (a repeated refusal adds none — the decider
          // marks only a changed reason), and one forced `removed` row.
          const board = yield* BoardQueries;
          assert.isNotNull(board);
          const activity = yield* board!.boardCardActivity(cardId);
          const keptRows = activity.filter((entry) => entry.kind === "card-worktree-kept");
          assert.strictEqual(keptRows.length, 1);
          assert.strictEqual(keptRows[0]?.payload.detail, "1 uncommitted change (README.md)");
          const removed = activity.filter((entry) => entry.kind === "card-worktree-removed");
          assert.strictEqual(removed.length, 1);
          assert.strictEqual(removed[0]?.payload.forced, true);
          assert.strictEqual(
            removed[0]?.payload.hookWarning,
            'Remove script "park" exited with code 1',
          );
        }),
    );
  },
);

it.layer(makeTestLayer("t3o-card-worker-shell-"))(
  "the card's worker on the shell (T3O-65)",
  (it) => {
    it.effect("carries the bound worker and a move on the SNAPSHOT, the same as on deltas", () =>
      Effect.gen(function* () {
        const engine = yield* seedCard();
        const snapshotQuery = yield* boardStackSnapshotQuery;
        const worker = EnvironmentId.make("env-linux-box");
        const both = Effect.gen(function* () {
          const snapshot = cardsOf(yield* snapshotQuery.getBoardSnapshot()).find(
            (entry) => entry.cardId === cardId,
          )!;
          const model = yield* (yield* BoardEngine).getReadModel;
          const card = model.board!.cards.find((entry) => entry.id === cardId)!;
          return { snapshot, delta: boardCardShellFromCard(card) };
        });

        // Following the default: no producer carries a worker, so a local-only
        // board's shell is what it was.
        const following = yield* both;
        assert.isFalse("workerId" in following.snapshot);
        assert.isFalse("workerId" in following.delta);

        yield* engine.dispatch({
          type: "board.worker.register",
          commandId: CommandId.make("cmd-register"),
          mode: "add",
          worker: {
            id: worker,
            label: "linux-box",
            url: "http://linux-box:3773",
            addedAt: createdAt,
          },
          createdAt,
        });
        yield* engine.dispatch({
          type: "board.card.pin-worker",
          commandId: CommandId.make("cmd-pin"),
          cardId,
          workerId: worker,
          createdAt,
        });
        const pinned = yield* both;
        assert.strictEqual(pinned.snapshot.workerId, worker);
        assert.strictEqual(pinned.delta.workerId, worker);

        // A worktree cut there, then a move back to this server.
        yield* engine.dispatch({
          type: "board.card.place",
          commandId: CommandId.make("cmd-place"),
          cardId,
          workerId: worker,
          createdAt,
        });
        yield* engine.dispatch({
          type: "board.card.provision-worktree",
          commandId: CommandId.make("cmd-provision"),
          cardId,
          branch: "board/card-meta",
          baseRefName: "main",
          createdAt,
        });
        yield* engine.dispatch({
          type: "board.card.record-worktree",
          commandId: CommandId.make("cmd-record"),
          cardId,
          path: "/home/linux-box/worktrees/card-meta",
          createdAt,
        });
        yield* engine.dispatch({
          type: "board.card.move-worker",
          commandId: CommandId.make("cmd-move-start"),
          cardId,
          step: { phase: "start", toWorkerId: "local", sha: "4e1a9c2" },
          createdAt,
        });
        const moving = yield* both;
        const expected = { status: "moving", toWorkerId: "local" };
        assert.deepStrictEqual(moving.snapshot.workerMove, expected);
        assert.deepStrictEqual(moving.delta.workerMove, expected);
        assert.strictEqual(moving.snapshot.workerId, worker);
        assert.strictEqual(moving.delta.workerId, worker);

        // The rail: the pin, then the move's first step.
        const board = yield* BoardQueries;
        const activity = yield* board.boardCardActivity(cardId);
        const rows = activity
          .filter(
            (entry) => entry.kind === "card-worker-pinned" || entry.kind === "card-worker-moved",
          )
          .map((entry) => `${entry.kind}:${entry.payload.movePhase ?? "-"}`)
          .toSorted();
        assert.deepStrictEqual(rows, ["card-worker-moved:start", "card-worker-pinned:-"]);
      }),
    );
  },
);

it.layer(makeTestLayer("t3o-card-meta-usage-"))("usage, snapshot vs delta", (it) => {
  it.effect("sums a card's usage the same in SQL for the snapshot as in JS for the delta", () =>
    Effect.gen(function* () {
      yield* seedCard();
      const sql = yield* SqlClient.SqlClient;
      const queries = yield* BoardQueries;
      assert.isUndefined((yield* shellCard)?.usage, "a card with no usage has no figure");
      assert.isNull(yield* queries.boardCardUsageSummary(cardId));

      // Several steps, threads, providers and models, with every cost source, and
      // costs that drift when summed as floats.
      const rows: ReadonlyArray<readonly [string, string, string, string, number, number, number]> =
        [
          ["building", "thread-a", "claudeAgent", "claude-opus", 100_100, 0, 0],
          ["review@1", "thread-b", "claudeAgent", "claude-opus", 100_200, 1, 0],
          ["review@1", "thread-c", "codex", "gpt-5-codex", 300_000, 0, 0],
          ["review@2", "thread-d", "cursor", "", 0, 0, 2],
          ["ci-fix@1.1", "thread-e", "grok", "grok-4", 0, 0, 1],
          ["merge", "thread-f", "opencode", "kimi", 7, 0, 0],
        ];
      for (const [stepId, threadId, provider, model, micro, listed, empty] of rows) {
        yield* sql`
          INSERT INTO boards.board_card_usage (
            card_id, step_id, thread_id, provider, model, uncached_input, cached_input,
            cache_creation, output, reasoning, cost_micro_usd, turns_reported, turns_override,
            turns_list_priced, turns_unpriced, turns_no_usage, turns_partial, updated_at
          ) VALUES (
            ${cardId}, ${stepId}, ${threadId}, ${provider}, ${model}, 1000, 200, 30, 400, 50,
            ${micro}, 0, ${micro > 0 && listed === 0 ? 1 : 0}, ${listed},
            ${micro === 0 && empty === 1 ? 1 : 0}, ${empty === 2 ? 1 : 0},
            ${provider === "opencode" ? 1 : 0}, ${createdAt}
          )`;
      }
      const delta = yield* queries.boardCardUsageSummary(cardId);
      assert.deepStrictEqual((yield* shellCard)?.usage, delta ?? undefined);
      assert.deepInclude(delta, {
        tokens: 6 * 1630,
        costUsd: 0.500307,
        costKnown: true,
        estimated: true,
        partial: true,
      });

      // A card that ran on a worker before usage was tracked reads partial in both.
      yield* sql`UPDATE boards.board_cards SET usage_history_partial = 1 WHERE card_id = ${cardId}`;
      yield* sql`DELETE FROM boards.board_card_usage WHERE card_id = ${cardId}`;
      const historyOnly = yield* queries.boardCardUsageSummary(cardId);
      assert.deepStrictEqual(historyOnly, { tokens: 0, costUsd: 0, partial: true, providers: [] });
      assert.deepStrictEqual((yield* shellCard)?.usage, historyOnly);
    }),
  );
});

it.layer(makeTestLayer("t3o-card-meta-split-approved-"))(
  "split approved after review, snapshot vs delta (T3O-135)",
  (it) => {
    it.effect(
      "both producers carry splitApproved while the approval stands, and drop it after",
      () =>
        Effect.gen(function* () {
          yield* seedCard();
          const sql = yield* SqlClient.SqlClient;
          const snapshotQuery = yield* boardStackSnapshotQuery;
          const deltaShell = Effect.gen(function* () {
            const model = yield* snapshotQuery.getCommandReadModel();
            const aggregate = model.board?.cards.find((entry) => entry.id === cardId);
            assert.isDefined(aggregate);
            return boardCardShellFromCard(aggregate!);
          });
          assert.isFalse("splitApproved" in ((yield* shellCard) ?? {}));
          assert.isFalse("splitApproved" in (yield* deltaShell));

          const approval = JSON.stringify({
            autoBuild: true,
            mergeTarget: "inherit",
            fingerprint: "plans",
            approvedAt: createdAt,
          });
          yield* sql`UPDATE boards.board_cards SET pending_split_approval = ${approval} WHERE card_id = ${cardId}`;
          assert.strictEqual((yield* shellCard)?.splitApproved, true);
          assert.strictEqual((yield* deltaShell).splitApproved, true);

          yield* sql`UPDATE boards.board_cards SET pending_split_approval = NULL WHERE card_id = ${cardId}`;
          assert.isFalse("splitApproved" in ((yield* shellCard) ?? {}));
          assert.isFalse("splitApproved" in (yield* deltaShell));
        }),
    );
  },
);
