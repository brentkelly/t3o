import {
  BOARD_SEED_STAGES,
  BoardCardId,
  BoardStageId,
  EMPTY_BOARD_WORKERS_STATE,
  ProjectId,
  ThreadId,
  boardCardInboxItem,
  makeBoardCardShell,
  type BoardCardShell,
  type BoardInboxThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { boardCardNotificationReason } from "../boardCardNotifications.logic";
import { createBoardInboxDeriver, type BoardInboxSources } from "./boardInboxModel";

const T0 = Date.parse("2026-11-11T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function shell(stage: string, overrides?: Partial<BoardCardShell>): BoardCardShell {
  return {
    ...makeBoardCardShell({
      cardId: BoardCardId.make(`card-${stage}`),
      key: "T3-1",
      projectId: ProjectId.make("project-1"),
      labelIds: [],
      stage: BoardStageId.make(stage),
      orderKey: "m",
      title: "A card",
      blocked: false,
      dependencyCount: 0,
      hasBrief: false,
      activeThreadId: ThreadId.make("thread-1"),
    }),
    ...overrides,
  };
}

const sources = (cards: ReadonlyArray<BoardCardShell>): BoardInboxSources => ({
  observations: cards.map((card) => ({
    card,
    autoMergeArmed: false,
    isGroup: false,
    projectHidden: false,
    threadIdleSince: null,
  })),
  stages: BOARD_SEED_STAGES,
  inbox: null,
  environments: [],
});

describe("createBoardInboxDeriver", () => {
  afterEach(() => vi.restoreAllMocks());

  it("lists a running step's stall in Working while its item waits out the silence", () => {
    const stalled = shell("building", {
      stepRunning: true,
      threadState: "working",
      stallSince: iso(T0 - 60_000),
    });
    const derived = createBoardInboxDeriver()({
      ...sources([stalled]),
      observations: [
        {
          card: stalled,
          autoMergeArmed: false,
          isGroup: false,
          projectHidden: false,
          threadIdleSince: null,
          stallSilence: { lastActivityAt: iso(T0 - 60_000), timeoutMs: 600_000 },
        },
      ],
    });
    expect(derived.working).toEqual([stalled]);
    expect(derived.ranked).toMatchObject([
      { type: "stalled", waitingSince: iso(T0 - 60_000), settleUntil: T0 - 60_000 + 600_000 },
    ]);
  });

  it("ranks a focus card's item above an older one, and re-ranks when focus moves", () => {
    const older = shell("planning", { awaitingInput: true, stepAwaiting: "question" });
    const newer = shell("building", { awaitingInput: true, stepAwaiting: "question" });
    const derive = createBoardInboxDeriver();
    const plain = derive(sources([older, newer]));
    const focusNewer = derive(sources([older, { ...newer, focusedAt: iso(T0) }]));
    const focusOlder = derive(sources([{ ...older, focusedAt: iso(T0) }, newer]));
    expect(focusNewer.ranked[0]?.kind === "card" && focusNewer.ranked[0].cardId).toBe(
      "card-building",
    );
    expect(focusOlder.ranked[0]?.kind === "card" && focusOlder.ranked[0].cardId).toBe(
      "card-planning",
    );
    expect([...focusNewer.focusCardIds]).toEqual(["card-building"]);
    expect(plain.focusCardIds.size).toBe(0);
  });

  it("hands back the same arrays for the same shells, without reading the clock", () => {
    const now = vi.spyOn(Date, "now");
    const derive = createBoardInboxDeriver();
    const waiting = shell("building", { awaitingInput: true, stepAwaiting: "question" });
    const running = shell("review", { stepRunning: true, threadState: "working" });
    const first = derive(sources([waiting, running]));
    const second = derive(sources([waiting, running]));
    expect(first.ranked).toHaveLength(1);
    expect(first.working).toEqual([running]);
    expect(second).toBe(first);
    expect(now).not.toHaveBeenCalled();

    const answered = { ...waiting, awaitingInput: false, stepAwaiting: null };
    const third = derive(sources([answered, running]));
    expect(third.ranked).toHaveLength(0);
    expect(third.working).toBe(first.working);
  });

  it("re-reads a thread that leaves the card-thread set while another joins it", () => {
    const waiting = (id: string): BoardInboxThreadShell => ({
      id: ThreadId.make(id),
      projectId: ProjectId.make("project-1"),
      title: id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: ThreadId.make(id),
      },
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      settledAt: null,
      status: "waiting",
      latestRunId: null,
      latestRunCompletedAt: null,
      pendingRuntimeRequest: {
        id: `req-${id}` as never,
        kind: "user_input",
        createdAt: DateTime.makeUnsafe(T0),
      },
      latestVisibleMessage: null,
      updatedAt: DateTime.makeUnsafe(T0),
    });
    const threads = [waiting("thread-a"), waiting("thread-b")];
    const derive = createBoardInboxDeriver();
    const withCardThreads = (ids: ReadonlyArray<string>, complete = true): BoardInboxSources => ({
      ...sources([]),
      environments: [
        {
          environmentId: "env-1",
          threads,
          cardThreadIds: new Set(ids),
          cardThreadIdsComplete: complete,
        },
      ],
    });
    const titles = (derived: ReturnType<typeof derive>) => derived.ranked.map((item) => item.title);
    // Before the environment names its card threads, a thread the board links is still a card's:
    // its question is the card's item, never a second thread item.
    expect(titles(derive(withCardThreads(["thread-a"], false)))).toEqual(["thread-b"]);
    expect(titles(derive(withCardThreads(["thread-a"])))).toEqual(["thread-b"]);
    // Same size, different members: thread-a is now plain.
    expect(titles(derive(withCardThreads(["thread-b"])))).toEqual(["thread-a"]);
  });
});

/** The inbox and the card face agree on which cards wait on a human (a blocked card is
    Working, not an inbox item: it waits on another card). One gate is the inbox's alone: a
    finished plan awaiting sign-off, which the face shows as the plan review, not a wait. */
describe("inbox agrees with the card face", () => {
  const quiet = iso(T0 - 10 * 60_000);
  const INBOX_ONLY = new Set(["plan awaiting sign-off"]);
  const cases: ReadonlyArray<readonly [string, BoardCardShell]> = [
    ["input", shell("building", { awaitingInput: true, stepAwaiting: "question" })],
    ["stopped for a human", shell("building", { stepAwaiting: "stopped" })],
    ["plan awaiting sign-off", shell("planning", { held: true })],
    ["stalled, gave up", shell("building", { stalled: true })],
    [
      "ci stopped",
      shell("ci", { ci: { phase: "stopped" } as unknown as NonNullable<BoardCardShell["ci"]> }),
    ],
    ["ready for merge", shell("merge", { hasPr: true, held: true })],
    ["no pull request at merge", shell("merge", { hasPr: false, held: true })],
    ["running", shell("building", { stepRunning: true, threadState: "working" })],
    ["queued", shell("building", { queued: true })],
    ["idle in backlog", shell("backlog", { activeThreadId: null })],
  ];
  it.each(cases)("%s", (name, card) => {
    const face = boardCardNotificationReason({
      card,
      stages: BOARD_SEED_STAGES,
      mergeStageId: "merge",
      autoMergeArmed: false,
      isGroup: false,
      projectHidden: false,
      workers: EMPTY_BOARD_WORKERS_STATE,
      threadIdleSince: quiet,
      now: T0,
    });
    const item = boardCardInboxItem(card, {
      stages: BOARD_SEED_STAGES,
      autoMergeArmed: false,
      isGroup: false,
      threadIdleSince: quiet,
      epoch: null,
      acknowledged: new Set(),
    });
    const faceWaits = INBOX_ONLY.has(name) || (face !== null && face.category !== "blocked");
    expect(item !== null).toBe(faceWaits);
  });

  it.each([
    [
      "a question asked inside a stall episode",
      shell("building", { stepAwaiting: "question", stallSince: iso(T0 - 60_000) }),
      "input",
      "question",
    ],
    [
      "an unanswered request on a silent running step",
      shell("building", {
        stepRunning: true,
        awaitingInput: true,
        stallSince: iso(T0 - 60_000),
      }),
      "input",
      "question",
    ],
    [
      "a stall waiting to retry",
      shell("building", {
        stalled: true,
        stalledReason: "waiting-retry",
        stallSince: iso(T0 - 60_000),
      }),
      "stalled",
      "stalled",
    ],
  ] as const)("names the same wait for %s", (_name, card, reason, type) => {
    const stallSilence = { lastActivityAt: iso(T0 - 60_000), timeoutMs: 1_000 };
    const face = boardCardNotificationReason({
      card,
      stages: BOARD_SEED_STAGES,
      mergeStageId: "merge",
      autoMergeArmed: false,
      isGroup: false,
      projectHidden: false,
      workers: EMPTY_BOARD_WORKERS_STATE,
      threadIdleSince: quiet,
      stallSilence,
      now: T0,
    });
    const item = boardCardInboxItem(card, {
      stages: BOARD_SEED_STAGES,
      autoMergeArmed: false,
      isGroup: false,
      threadIdleSince: quiet,
      epoch: null,
      acknowledged: new Set(),
      stallSilence,
    });
    expect(face?.reason).toBe(reason);
    expect(item?.type).toBe(type);
  });
});
