import "~/index.css";

import {
  BOARD_SEED_STAGES,
  BoardCardId,
  BoardStageId,
  EnvironmentId,
  makeBoardCardShell,
  ProjectId,
  ThreadId,
  type BoardCardShell,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { useSyncExternalStore } from "react";

import { render } from "../../../test/render";
import type { BoardInboxView } from "./useBoardInbox";

const ENVIRONMENT = EnvironmentId.make("env-review-test");
const NOW = Date.parse("2026-11-11T00:00:00.000Z");

function parked(id: string, key: string, title: string, at: string): BoardCardShell {
  return {
    ...makeBoardCardShell({
      cardId: BoardCardId.make(id),
      key,
      projectId: ProjectId.make("project-1"),
      labelIds: [],
      stage: BoardStageId.make("building"),
      orderKey: "m",
      title,
      blocked: false,
      dependencyCount: 0,
      hasBrief: false,
      activeThreadId: ThreadId.make(`thread-${id}`),
    }),
    suspension: "later",
    park: [at, null],
  };
}

const older = parked("card-1", "T3-1", "Rework the importer", "2026-10-01T00:00:00.000Z");
const newer = parked("card-2", "T3-2", "Try the new parser", "2026-11-01T00:00:00.000Z");
const third = parked("card-3", "T3-3", "Drop the legacy flag", "2026-11-05T00:00:00.000Z");

const view = (cards: ReadonlyArray<BoardCardShell>): BoardInboxView => ({
  boardEnvironmentId: ENVIRONMENT,
  inbox: null,
  stages: BOARD_SEED_STAGES,
  ranked: [],
  working: [],
  olderThreadCount: 0,
  focusCardIds: new Set(),
  now: NOW,
  clock: { needsYou: [], snoozed: [], returnCounts: new Map(), nextBoundary: null },
  parked: { later: { undated: cards, dated: [] }, someday: { undated: [], dated: [] } },
  reviewStates: [],
  reviews: { items: [], overdue: [] },
});

const state = vi.hoisted(() => ({
  view: null as BoardInboxView | null,
  listeners: new Set<() => void>(),
}));
// A server update: the page re-reads the inbox, as the live atom would make it.
const publish = (next: BoardInboxView) => {
  state.view = next;
  for (const listener of state.listeners) listener();
};
const commands = vi.hoisted(() => ({
  calls: [] as Array<{ readonly label: string; readonly input: unknown }>,
  refuse: new Set<string>(),
  onCall: null as ((label: string) => void) | null,
}));

vi.mock("./useBoardInbox", () => ({
  useBoardInbox: () =>
    useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () => state.view,
    ),
}));
vi.mock(import("../../state/use-atom-command"), async () => {
  const { Cause } = await import("effect");
  return {
    useAtomCommand: ((command: { readonly label: string }) => async (value: { input: unknown }) => {
      commands.calls.push({ label: command.label, input: value.input });
      commands.onCall?.(command.label);
      if ([...commands.refuse].some((suffix) => command.label.endsWith(`:${suffix}`))) {
        return { _tag: "Failure", cause: Cause.fail(new Error("refused")) };
      }
      return { _tag: "Success", value: undefined };
    }) as never,
  };
});
const toasts = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock(import("../boardToast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    boardToast: ((input: Parameters<typeof actual.boardToast>[0]) => {
      toasts.add(input);
      actual.boardToast(input);
    }) as typeof actual.boardToast,
  };
});
vi.mock("../useBoardEnvironmentId", () => ({
  useBoardEnvironment: () => ({ kind: "ready", environmentId: ENVIRONMENT }),
}));

const labelled = (suffix: string) =>
  commands.calls.filter((call) => call.label.endsWith(`:${suffix}`)).map((call) => call.input);

const { default: BoardInboxReviewPage } = await import("./BoardInboxReviewPage");

describe("BoardInboxReviewPage", () => {
  it("promotes a row with Alt+P, shows the result, and undoes it", async () => {
    commands.calls.length = 0;
    await page.viewport(1280, 800);
    state.view = view([newer, older]);
    await using screen = await render(<BoardInboxReviewPage list="later" />, {
      router: "/inbox/review/later",
    });

    // Oldest first, and the first row has the keyboard.
    const rows = document.querySelectorAll("[data-review-card]");
    expect([...rows].map((row) => row.getAttribute("data-review-card"))).toEqual([
      "card-1",
      "card-2",
    ]);
    await expect.element(screen.getByText("Rework the importer")).toBeVisible();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "π", code: "KeyP", altKey: true, bubbles: true }),
    );
    await expect.element(screen.getByText("Promoted")).toBeVisible();
    expect(labelled("promote-card")).toEqual([{ cardId: "card-1" }]);

    await screen.getByRole("button", { name: "Undo" }).click();
    await vi.waitFor(() =>
      // Re-parked with its original time, so it keeps its place and its age.
      expect(labelled("park-card")).toEqual([
        { cardId: "card-1", list: "later", parkedAt: "2026-10-01T00:00:00.000Z" },
      ]),
    );
    await expect.element(screen.getByText("Promoted")).not.toBeInTheDocument();
  });

  it("moves the keys to the next open row after each decision", async () => {
    commands.calls.length = 0;
    await page.viewport(1280, 800);
    state.view = view([older, newer]);
    await using screen = await render(<BoardInboxReviewPage list="later" />, {
      router: "/inbox/review/later",
    });
    await expect.element(screen.getByText("Rework the importer")).toBeVisible();
    const altK = () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "˚", code: "KeyK", altKey: true, bubbles: true }),
      );
    altK();
    await expect.element(screen.getByText("Kept")).toBeVisible();
    altK();
    await expect.element(screen.getByText("Kept").nth(1)).toBeVisible();
    expect(
      [...document.querySelectorAll("[data-review-card]")].map((row) => row.textContent),
    ).toEqual([expect.stringContaining("Kept"), expect.stringContaining("Kept")]);
  });

  it("eliminates a row only on a second Alt+E, and keeps its Undo until the window passes", async () => {
    commands.calls.length = 0;
    await page.viewport(1280, 800);
    commands.refuse = new Set(["uneliminate-card"]);
    state.view = view([older, newer]);
    await using screen = await render(<BoardInboxReviewPage list="later" />, {
      router: "/inbox/review/later",
    });
    await expect.element(screen.getByText("Rework the importer")).toBeVisible();
    const altE = () =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "´", code: "KeyE", altKey: true, bubbles: true }),
      );

    altE();
    await expect
      .element(screen.getByRole("button", { name: /Press again to eliminate/ }))
      .toBeVisible();
    expect(labelled("eliminate-card")).toEqual([]);
    altE();
    await expect.element(screen.getByText("Eliminated")).toBeVisible();
    expect(labelled("eliminate-card")).toEqual([{ cardId: "card-1", confirmCardKey: "T3-1" }]);

    // A refusal inside the window is a failure to retry, not an expiry: the Undo stays.
    await screen.getByRole("button", { name: "Undo" }).click();
    await vi.waitFor(() =>
      expect(toasts.add).toHaveBeenCalledWith(
        expect.objectContaining({ title: "T3-1 was not brought back", description: "refused" }),
      ),
    );
    await expect.element(screen.getByText("Restore it from the archive")).not.toBeInTheDocument();
    expect(labelled("uneliminate-card")).toEqual([{ cardId: "card-1" }]);
    await expect.element(screen.getByRole("button", { name: "Undo" })).toBeVisible();

    const later = Date.parse("2100-01-01T00:00:00.000Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      await screen.getByRole("button", { name: "Undo" }).click();
      await expect.element(screen.getByText("Restore it from the archive")).toBeVisible();
      await expect.element(screen.getByText("Eliminated")).toBeVisible();
    } finally {
      clock.mockRestore();
      commands.refuse = new Set();
    }
  });

  it("eliminates the selected rows after one confirmation, then marks the review done", async () => {
    commands.calls.length = 0;
    await page.viewport(1280, 800);
    state.view = view([older, newer, third]);
    await using screen = await render(<BoardInboxReviewPage list="later" />, {
      router: "/inbox/review/later",
    });

    await screen.getByRole("checkbox", { name: "Select T3-1" }).click();
    await screen.getByRole("checkbox", { name: "Select T3-3" }).click();
    await screen.getByRole("button", { name: "Eliminate 2" }).click();
    expect(labelled("eliminate-card")).toEqual([]);
    await screen.getByRole("button", { name: "Confirm: eliminate T3-1, T3-3" }).click();
    await vi.waitFor(() =>
      expect(labelled("eliminate-card")).toEqual([
        { cardId: "card-1", confirmCardKey: "T3-1" },
        { cardId: "card-3", confirmCardKey: "T3-3" },
      ]),
    );
    await expect.element(screen.getByText("2 of 3 decided")).toBeVisible();

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "∂", code: "KeyD", altKey: true, bubbles: true }),
    );
    await vi.waitFor(() => expect(labelled("inbox-review-done")).toEqual([{ list: "later" }]));
  });

  it("keeps a card parked until a date as one decided row, not also in the dated section", async () => {
    commands.calls.length = 0;
    await page.viewport(1280, 800);
    const base = view([older, newer]);
    state.view = base;
    // The server's answer: the card leaves the undated list for the dated one.
    commands.onCall = (label) => {
      if (!label.endsWith(":set-card-park")) return;
      const dated: BoardCardShell = {
        ...older,
        park: [older.park![0], "2026-12-01T09:00:00.000Z"],
      };
      publish({
        ...base,
        parked: { ...base.parked, later: { undated: [newer], dated: [dated] } },
      });
    };
    await using screen = await render(<BoardInboxReviewPage list="later" />, {
      router: "/inbox/review/later",
    });

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ˆ", code: "KeyU", altKey: true, bubbles: true }),
    );
    await screen.getByRole("button", { name: "In a week" }).click();
    await expect.element(screen.getByText("Parked until a date", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Clear date" }))
      .not.toBeInTheDocument();
    commands.onCall = null;
  });

  it("puts a row's actions in a sheet at phone width", async () => {
    commands.calls.length = 0;
    state.view = view([older]);
    await page.viewport(390, 844);
    await using screen = await render(<BoardInboxReviewPage list="later" />, {
      router: "/inbox/review/later",
    });

    await expect.element(screen.getByRole("button", { name: "Keep" })).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Decide…" }).click();
    await screen.getByRole("button", { name: "Promote" }).click();
    await expect.element(screen.getByText("Promoted")).toBeVisible();
    expect(labelled("promote-card")).toEqual([{ cardId: "card-1" }]);
    await expect.element(screen.getByRole("button", { name: "Keep" })).not.toBeInTheDocument();
  });
});
