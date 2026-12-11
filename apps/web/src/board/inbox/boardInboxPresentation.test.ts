import { describe, expect, it } from "vite-plus/test";

import {
  boardInboxAge,
  boardInboxCustomSnooze,
  boardInboxSnoozePresets,
} from "./boardInboxPresentation";

const local = (y: number, mo: number, d: number, h: number, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime();

describe("boardInboxSnoozePresets", () => {
  it("offers this evening only before evening begins, and next Monday morning", () => {
    // Wednesday 2026-11-11, 10:00 local.
    const morning = boardInboxSnoozePresets(local(2026, 11, 11, 10));
    expect(morning.map((preset) => preset.id)).toEqual([
      "hour",
      "evening",
      "tomorrow",
      "next-week",
    ]);
    expect(morning.find((p) => p.id === "evening")?.until).toBe(local(2026, 11, 11, 18));
    expect(morning.find((p) => p.id === "tomorrow")?.until).toBe(local(2026, 11, 12, 9));
    expect(morning.find((p) => p.id === "next-week")?.until).toBe(local(2026, 11, 16, 9));

    const evening = boardInboxSnoozePresets(local(2026, 11, 11, 19));
    expect(evening.map((preset) => preset.id)).toEqual(["hour", "tomorrow", "next-week"]);
  });

  it("sends a Monday's next week to the following Monday", () => {
    const monday = boardInboxSnoozePresets(local(2026, 11, 16, 8));
    expect(monday.find((p) => p.id === "next-week")?.until).toBe(local(2026, 11, 23, 9));
  });
});

describe("boardInboxCustomSnooze", () => {
  it("takes a future local date and time only", () => {
    const now = local(2026, 11, 11, 10);
    expect(boardInboxCustomSnooze("2026-11-12T08:30", now)).toBe(local(2026, 11, 12, 8, 30));
    expect(boardInboxCustomSnooze("2026-11-10T08:30", now)).toBeNull();
    expect(boardInboxCustomSnooze("", now)).toBeNull();
  });
});

describe("boardInboxAge", () => {
  it("rounds to the largest whole unit", () => {
    expect(boardInboxAge(0, 45_000)).toBe("45s");
    expect(boardInboxAge(0, 12 * 60_000)).toBe("12m");
    expect(boardInboxAge(0, 5 * 3_600_000)).toBe("5h");
    expect(boardInboxAge(0, 3 * 86_400_000)).toBe("3d");
  });
});
