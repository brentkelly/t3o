import { describe, expect, it } from "vite-plus/test";

import {
  boardCardShellPark,
  boardParkActivityLabel,
  boardParkedAgo,
  boardParkMarkLabel,
  boardParkUntilPreset,
} from "./boardCardPark";

const DAY = 24 * 60 * 60 * 1000;

describe("boardCardPark (T3O-160)", () => {
  it("reads a park only from a parked shell", () => {
    const at = "2026-11-01T00:00:00.000Z";
    expect(boardCardShellPark({ suspension: "someday", park: [at, null] })).toEqual({
      list: "someday",
      at,
      until: null,
    });
    expect(boardCardShellPark({ suspension: "eliminating" })).toBeNull();
    expect(boardCardShellPark({})).toBeNull();
  });

  it("labels the mark, with a return date when there is one", () => {
    expect(boardParkMarkLabel({ list: "later", until: null })).toBe("Parked · Later");
    expect(boardParkMarkLabel({ list: "someday", until: "2026-12-03T09:00:00.000Z" })).toMatch(
      /^Parked · Someday · until /,
    );
  });

  it("says how long ago, in whole days", () => {
    const at = "2026-11-01T00:00:00.000Z";
    expect(boardParkedAgo(at, Date.parse(at) + DAY / 2)).toBe("today");
    expect(boardParkedAgo(at, Date.parse(at) + DAY)).toBe("1 day ago");
    expect(boardParkedAgo(at, Date.parse(at) + 12 * DAY)).toBe("12 days ago");
  });

  it("puts the park-until presets at 9am local", () => {
    const now = new Date(2026, 10, 11, 15, 30).getTime();
    expect(new Date(boardParkUntilPreset(now, 7)).getTime()).toBe(
      new Date(2026, 10, 18, 9).getTime(),
    );
  });

  it("names each park change on the Activity rail", () => {
    expect(boardParkActivityLabel({ kind: "later", change: "started" })).toBe(
      "parked the card in Later",
    );
    expect(boardParkActivityLabel({ kind: "someday", change: "promoted" })).toBe(
      "promoted the card from Someday/Maybe",
    );
    expect(boardParkActivityLabel({ kind: "later", change: "returned" })).toBe(
      "returned the card to Later: its date came",
    );
  });
});
