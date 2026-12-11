import "~/index.css";

import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import {
  BOARD_SEED_STAGES,
  BoardCardId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type BoardInboxCardItem,
  type BoardInboxThreadItem,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { showThreadUndoNotice } from "../../hooks/showThreadUndoNotice";
import type { BoardInboxView } from "./useBoardInbox";

const ENVIRONMENT = EnvironmentId.make("env-inbox-test");

const cardItem: BoardInboxCardItem = {
  kind: "card",
  key: "card:card-1:plan:planning",
  type: "plan",
  reason: "plan",
  cardId: BoardCardId.make("card-1"),
  cardKey: "T3-7",
  projectId: "project-1",
  title: "Paginate the audit log",
  stageId: "planning",
  priority: "normal",
  orderKey: "m",
  threadId: null,
  prNumber: null,
  detail: "",
  waitingSince: null,
  settleUntil: null,
};

const threadItem: BoardInboxThreadItem = {
  kind: "thread",
  key: "thread:env-inbox-test:thread-9:run-1",
  type: "info",
  reason: "completed",
  environmentId: ENVIRONMENT,
  threadId: "thread-9",
  projectId: "project-1",
  title: "Tidy the changelog",
  requestId: null,
  preview: "Done: the changelog is tidy.",
  waitingSince: null,
  snoozedUntil: null,
};

const view = (items: BoardInboxView["ranked"]): BoardInboxView => ({
  boardEnvironmentId: ENVIRONMENT,
  inbox: null,
  stages: BOARD_SEED_STAGES,
  ranked: items,
  working: [],
  olderThreadCount: 0,
  focusCardIds: new Set(),
  now: Date.parse("2026-11-11T00:00:00.000Z"),
  clock: { needsYou: items, snoozed: [], returnCounts: new Map(), nextBoundary: null },
  parked: {
    later: { undated: [], dated: [] },
    someday: { undated: [], dated: [] },
  },
  reviewStates: [],
  reviews: { items: [], overdue: [] },
});

const state = vi.hoisted(() => ({
  view: null as BoardInboxView | null,
  /** The real actions hook, for the tests that follow an action into its undo. */
  realActions: false,
}));
const commands = vi.hoisted(() => ({
  calls: [] as Array<{ readonly label: string; readonly input: unknown }>,
}));
const actions = vi.hoisted(() => ({
  snooze: vi.fn(),
  unsnooze: vi.fn(),
  acknowledge: vi.fn(),
  eliminateThread: vi.fn(),
  eliminateCard: vi.fn(),
  retry: vi.fn(),
  merge: vi.fn(),
  approveSplit: vi.fn(),
  signOffPlan: vi.fn(),
  answerApproval: vi.fn(),
  answerQuestion: vi.fn(),
  sendInstruction: vi.fn(),
}));

const viewListeners = vi.hoisted(() => new Set<() => void>());
/** Swaps the view under a mounted page, as a live inbox update does. */
const pushView = (next: BoardInboxView) => {
  state.view = next;
  for (const listener of viewListeners) listener();
};
vi.mock("./useBoardInbox", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    viewListeners.add(listener);
    return () => viewListeners.delete(listener);
  };
  return { useBoardInbox: () => useSyncExternalStore(subscribe, () => state.view) };
});
vi.mock("./useBoardInboxActions", async (importOriginal) => {
  const original = await importOriginal<typeof import("./useBoardInboxActions")>();
  return {
    ...original,
    useBoardInboxActions: (environmentId: EnvironmentId) =>
      state.realActions ? original.useBoardInboxActions(environmentId) : actions,
  };
});
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) => async (value: { input: unknown }) => {
    commands.calls.push({ label: command.label, input: value.input });
    return { _tag: "Success", value: undefined };
  }) as never,
}));

const UNELIMINATE = "environment-data:commands:board:uneliminate-card";
const uneliminateCalls = () => commands.calls.filter((call) => call.label === UNELIMINATE);
vi.mock("../useBoardEnvironmentId", () => ({
  useBoardEnvironment: () => ({ kind: "ready", environmentId: ENVIRONMENT }),
  useBoardSettings: (select: (settings: typeof DEFAULT_SERVER_SETTINGS) => unknown) =>
    select(DEFAULT_SERVER_SETTINGS),
}));

const { default: BoardInboxPage } = await import("./BoardInboxPage");
const { boardInboxSwipeStartsOnItem } = await import("./inboxDom");
const { BoardCardEliminatingMark } = await import("../BoardCardEliminatingMark");

describe("BoardInboxPage", () => {
  it("lists the items, snoozes the selected one, and undoes the snooze", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    state.view = view([cardItem, threadItem]);
    actions.snooze.mockImplementation(async () => {
      showThreadUndoNotice({
        action: "Snoozed",
        claim: ThreadUndo.begin("inbox-snooze", cardItem.key),
        undo: async () => {
          actions.unsnooze(cardItem);
          return { _tag: "Success", value: undefined } as never;
        },
        failureTitle: "The snooze was not undone",
        inbox: { summary: "Snoozed T3-7", undone: "T3-7 is back", expiresMs: 8_000 },
      });
    });
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

    const row = screen.getByRole("button", { name: /T3-7.*Paginate the audit log/ });
    await expect.element(row).toBeVisible();
    expect(row.element().textContent).toContain("Next");
    const threadRow = screen.getByRole("button", { name: /Tidy the changelog/ });
    await expect.element(threadRow).toBeVisible();
    expect(threadRow.element().textContent).toContain("Done: the changelog is tidy.");

    await screen.getByRole("button", { name: "Snooze" }).click();
    await page.getByRole("button", { name: "Tomorrow morning" }).click();
    expect(actions.snooze).toHaveBeenCalledWith(cardItem, expect.any(Number));

    await expect.element(screen.getByText("Snoozed T3-7")).toBeVisible();
    await screen.getByRole("button", { name: /undo/i }).click();
    expect(actions.unsnooze).toHaveBeenCalledWith(cardItem);
  });

  it("parks a card's question in Later with Alt+L, then offers the undo", async () => {
    vi.clearAllMocks();
    commands.calls.length = 0;
    await page.viewport(1280, 800);
    const question = {
      ...cardItem,
      key: "card:card-1:question:planning",
      type: "question" as const,
    };
    state.view = view([question]);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

    await expect.element(screen.getByRole("button", { name: /^Later/ })).toBeVisible();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "¬", code: "KeyL", altKey: true, bubbles: true }),
    );
    await vi.waitFor(() =>
      expect(
        commands.calls.filter((call) => call.label.endsWith(":park-card")).map((c) => c.input),
      ).toEqual([{ cardId: "card-1", list: "later" }]),
    );
    await expect.element(screen.getByText("Parked T3-7 in Later")).toBeVisible();
  });

  it("archives a plain thread only on the second press", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    state.view = view([threadItem]);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

    actions.eliminateThread.mockResolvedValue(true);
    await screen.getByRole("button", { name: /^Archive/ }).click();
    expect(actions.eliminateThread).not.toHaveBeenCalled();
    const confirm = screen.getByRole("button", { name: /Press again to archive/ });
    await expect.element(confirm).toBeVisible();
    await confirm.click();
    expect(actions.eliminateThread).toHaveBeenCalledWith(threadItem);
  });

  it("cancels a stalled plain thread by stopping its run, never archiving it", async () => {
    vi.clearAllMocks();
    commands.calls.length = 0;
    state.realActions = true;
    try {
      await page.viewport(1280, 800);
      const stalled = { ...threadItem, type: "stalled" as const, reason: "stalled" as const };
      state.view = view([stalled]);
      await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

      await screen.getByRole("button", { name: /^Cancel/ }).click();
      await screen.getByRole("button", { name: /Press again to cancel/ }).click();
      await vi.waitFor(() =>
        expect(commands.calls).toEqual([
          {
            label: "environment-data:commands:thread:interrupt-turn",
            input: { threadId: "thread-9" },
          },
        ]),
      );
    } finally {
      state.realActions = false;
    }
  });

  it("labels a stalled card's Eliminate as Cancel", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    const stalled = {
      ...cardItem,
      key: "card:card-1:stalled:planning",
      type: "stalled" as const,
      reason: "stalled" as const,
    };
    state.view = view([stalled]);
    actions.eliminateCard.mockResolvedValue(true);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

    await screen.getByRole("button", { name: /^Cancel/ }).click();
    expect(actions.eliminateCard).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: /Press again to cancel/ }).click();
    await vi.waitFor(() => expect(actions.eliminateCard).toHaveBeenCalledWith(stalled));
  });

  it("eliminates a card on a second Alt+E, after saying what it deletes and keeps", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    const question = {
      ...cardItem,
      key: "card:card-1:question:planning",
      type: "question" as const,
    };
    state.view = view([cardItem, question]);
    actions.eliminateCard.mockResolvedValue(true);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

    await expect.element(screen.getByRole("button", { name: /^Eliminate/ })).toBeVisible();
    const altE = () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "e", code: "KeyE", altKey: true, bubbles: true }),
      );
    altE();
    await expect
      .element(screen.getByText(/Archives T3-7, stops its agents and deletes its worktree/))
      .toBeVisible();
    await expect.element(screen.getByText(/The branch is kept/)).toBeVisible();
    await expect
      .element(screen.getByText("Also clears its other open items: Question."))
      .toBeVisible();
    expect(actions.eliminateCard).not.toHaveBeenCalled();
    altE();
    await vi.waitFor(() => expect(actions.eliminateCard).toHaveBeenCalledWith(cardItem));
    expect(actions.eliminateThread).not.toHaveBeenCalled();
  });

  it("the eliminate toast's Undo calls uneliminate", async () => {
    vi.clearAllMocks();
    commands.calls.length = 0;
    state.realActions = true;
    try {
      await page.viewport(1280, 800);
      state.view = view([cardItem]);
      await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

      await screen.getByRole("button", { name: /^Eliminate/ }).click();
      await screen.getByRole("button", { name: /Press again to eliminate/ }).click();
      await expect.element(screen.getByText("Eliminating T3-7")).toBeVisible();
      expect(uneliminateCalls()).toEqual([]);
      await screen.getByRole("button", { name: /undo/i }).click();
      await vi.waitFor(() =>
        expect(uneliminateCalls()).toEqual([
          { label: UNELIMINATE, input: { cardId: cardItem.cardId } },
        ]),
      );
    } finally {
      state.realActions = false;
    }
  });

  it("the card's Eliminating mark is an undo", async () => {
    commands.calls.length = 0;
    await page.viewport(390, 800);
    await using screen = await render(<BoardCardEliminatingMark cardId={cardItem.cardId} />);

    await screen.getByRole("button", { name: /Eliminating/ }).click();
    expect(uneliminateCalls()).toEqual([
      { label: UNELIMINATE, input: { cardId: cardItem.cardId } },
    ]);
  });

  it("answers with the pane's own primary action on Alt+A: a plan's sign-off", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    state.view = view([cardItem]);
    actions.signOffPlan.mockResolvedValue(true);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

    await expect.element(screen.getByRole("button", { name: /Approve plan/ })).toBeVisible();
    // Typing: Option+A types a character on macOS, so it must not answer.
    const field = document.createElement("textarea");
    document.body.append(field);
    field.focus();
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", code: "KeyA", altKey: true, bubbles: true }),
    );
    field.remove();
    expect(actions.signOffPlan).not.toHaveBeenCalled();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", code: "KeyA", altKey: true, bubbles: true }),
    );
    await vi.waitFor(() => expect(actions.signOffPlan).toHaveBeenCalledWith(cardItem));
    expect(actions.merge).not.toHaveBeenCalled();
  });

  it("keeps the item selected when its action fails, and moves on when it succeeds", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    state.view = view([threadItem, cardItem]);
    actions.acknowledge.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

    const pane = screen.getByRole("region", { name: "Inbox item" });
    await expect.element(pane.getByRole("button", { name: /Tidy the changelog/ })).toBeVisible();
    await pane.getByRole("button", { name: /^Acknowledge/ }).click();
    expect(actions.acknowledge).toHaveBeenCalledTimes(1);
    await expect.element(pane.getByRole("button", { name: /^Acknowledge/ })).toBeEnabled();
    await expect.element(pane.getByRole("button", { name: /Tidy the changelog/ })).toBeVisible();

    await pane.getByRole("button", { name: /^Acknowledge/ }).click();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Inbox item" })
          .getByRole("button", { name: /Paginate the audit log/ }),
      )
      .toBeVisible();
  });

  it("never triages an item shown as gone, nor keeps one it answered itself", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    state.view = view([cardItem]);
    actions.eliminateCard.mockResolvedValue(true);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });
    const pane = screen.getByRole("region", { name: "Inbox item" });
    await expect.element(pane.getByRole("button", { name: /^Eliminate/ })).toBeVisible();

    pushView(view([]));
    await expect.element(pane.getByText(/No longer waiting/)).toBeVisible();
    for (let press = 0; press < 2; press++) {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "e", code: "KeyE", altKey: true, bubbles: true }),
      );
    }
    await expect.element(pane.getByText(/No longer waiting/)).toBeVisible();
    expect(actions.eliminateCard).not.toHaveBeenCalled();

    // The last item, acknowledged here: once it leaves, the pane holds nothing to act on.
    actions.acknowledge.mockResolvedValue(true);
    pushView(view([threadItem]));
    await screen
      .getByRole("button", { name: /Tidy the changelog/ })
      .first()
      .click();
    await pane.getByRole("button", { name: /^Acknowledge/ }).click();
    await vi.waitFor(() => expect(actions.acknowledge).toHaveBeenCalledTimes(1));
    pushView(view([]));
    await expect
      .element(screen.getByRole("button", { name: /^Acknowledge/ }))
      .not.toBeInTheDocument();
  });

  it("windows the rows from a remounted list's own scroll offset", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    const many = Array.from({ length: 60 }, (_, index) => ({
      ...threadItem,
      key: `thread:env-inbox-test:thread-${index}:run-1`,
      threadId: `thread-${index}`,
      title: `Thread number ${index}`,
    }));
    state.view = view(many);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });

    const first = screen.getByRole("button", { name: /Thread number 2\b/ });
    await expect.element(first).toBeVisible();
    const scroller = first.element().closest<HTMLElement>(".overflow-y-auto")!;
    scroller.scrollTop = 2_400;
    scroller.dispatchEvent(new Event("scroll"));
    await expect.element(first).not.toBeInTheDocument();

    // The list unmounts and comes back at the top: its first rows must render, not padding.
    await screen.getByRole("tab", { name: /Working/ }).click();
    await screen.getByRole("tab", { name: /Needs you/ }).click();
    await expect.element(screen.getByRole("button", { name: /Thread number 2\b/ })).toBeVisible();
  });

  it("keeps the item it shows when a higher-ranked one arrives", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    state.view = view([cardItem]);
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });
    const pane = screen.getByRole("region", { name: "Inbox item" });
    await expect
      .element(pane.getByRole("button", { name: /Paginate the audit log/ }))
      .toBeVisible();

    pushView(view([threadItem, cardItem]));
    await expect.element(screen.getByRole("button", { name: /Tidy the changelog/ })).toBeVisible();
    await expect
      .element(pane.getByRole("button", { name: /Paginate the audit log/ }))
      .toBeVisible();
  });

  it("holds triage while an eliminate is in flight, and leaves a moved selection", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    const threads = [0, 1, 2].map((index) => ({
      ...threadItem,
      key: `thread:env-inbox-test:thread-${index}:run-1`,
      threadId: `thread-${index}`,
      title: `Thread number ${index}`,
    }));
    state.view = view(threads);
    let finish: (ok: boolean) => void = () => {};
    actions.eliminateThread.mockImplementation(
      () => new Promise<boolean>((resolve) => (finish = resolve)),
    );
    await using screen = await render(<BoardInboxPage />, { router: "/inbox" });
    const pane = screen.getByRole("region", { name: "Inbox item" });
    await expect.element(pane.getByRole("button", { name: /Thread number 0/ })).toBeVisible();

    const altE = () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "´", code: "KeyE", altKey: true, bubbles: true }),
      );
    altE();
    await expect
      .element(pane.getByRole("button", { name: /Press again to archive/ }))
      .toBeVisible();
    altE();
    await vi.waitFor(() => expect(actions.eliminateThread).toHaveBeenCalledTimes(1));
    // In flight: another eliminate is neither armed nor started.
    await expect.element(pane.getByRole("button", { name: /^Archive/ })).toBeDisabled();
    altE();
    await expect.element(pane.getByRole("button", { name: /^Archive/ })).toBeVisible();
    altE();
    expect(actions.eliminateThread).toHaveBeenCalledTimes(1);
    // The operator moves on before it lands; the landing must not move them again.
    for (const index of [1, 2]) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await expect
        .element(pane.getByRole("button", { name: new RegExp(`Thread number ${index}`) }))
        .toBeVisible();
    }
    finish(true);
    await expect.element(pane.getByRole("button", { name: /^Archive/ })).toBeEnabled();
    await expect.element(pane.getByRole("button", { name: /Thread number 2/ })).toBeVisible();
  });
});

describe("boardInboxSwipeStartsOnItem", () => {
  it("swipes only from the item itself, never a field, a popup or a sideways scroller", () => {
    const container = document.createElement("div");
    container.innerHTML = `
      <p id="body">Question</p>
      <textarea id="reply"></textarea>
      <div id="scroller" style="overflow-x: auto; width: 40px"><div style="width: 400px">wide</div></div>
    `;
    const portal = document.createElement("div");
    portal.setAttribute("role", "dialog");
    document.body.append(container, portal);
    try {
      const byId = (id: string) => container.querySelector(`#${id}`)!;
      expect(boardInboxSwipeStartsOnItem(byId("body"), container)).toBe(true);
      expect(boardInboxSwipeStartsOnItem(byId("reply"), container)).toBe(false);
      expect(boardInboxSwipeStartsOnItem(byId("scroller").firstElementChild!, container)).toBe(
        false,
      );
      expect(boardInboxSwipeStartsOnItem(portal, container)).toBe(false);
    } finally {
      container.remove();
      portal.remove();
    }
  });
});

describe("BoardInboxSnoozePopover", () => {
  it("reads the clock when opened without its trigger, as by Alt+S", async () => {
    vi.clearAllMocks();
    await page.viewport(1280, 800);
    state.view = view([threadItem]);
    actions.snooze.mockResolvedValue(true);
    const mounted = Date.parse("2026-11-11T09:00:00.000Z");
    const now = vi.spyOn(Date, "now").mockReturnValue(mounted);
    try {
      await using screen = await render(<BoardInboxPage />, { router: "/inbox" });
      await expect.element(screen.getByRole("button", { name: /^Snooze/ })).toBeVisible();
      const later = mounted + 3 * 60 * 60 * 1000;
      now.mockReturnValue(later);
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", code: "KeyS", altKey: true, bubbles: true }),
      );
      await page.getByRole("button", { name: "In 1 hour" }).click();
      await vi.waitFor(() =>
        expect(actions.snooze).toHaveBeenCalledWith(threadItem, later + 60 * 60 * 1000),
      );
    } finally {
      now.mockRestore();
    }
  });
});
