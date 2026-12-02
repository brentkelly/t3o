/**
 * What "Check again" says back: every arm answers, so "no pull request" is told
 * apart from "the forge could not be asked".
 */
import { describe, expect, it } from "vite-plus/test";

import {
  describeBoardCheckWorktreeOutcome,
  describeBoardMergeOutcome,
  describeBoardRefreshOutcome,
} from "./boardCommandFeedback";

describe("describeBoardRefreshOutcome", () => {
  it("stays silent when the pull request turned up", () => {
    // The Merge button and the View PR link both appear, which says it better
    // than a sentence would.
    expect(describeBoardRefreshOutcome({ outcome: "linked", number: 110 }, "board/t3o-46")).toBe(
      null,
    );
  });

  it("names the branch it looked for when there is still nothing", () => {
    // Not silence: the card looks identical before and after, so without this
    // the click has no acknowledgement at all.
    expect(describeBoardRefreshOutcome({ outcome: "none" }, "board/t3o-46")).toBe(
      "Still no pull request for board/t3o-46.",
    );
  });

  it("quotes the forge when it could not be reached", () => {
    expect(
      describeBoardRefreshOutcome(
        { outcome: "lookup-failed", detail: "GitHub API rate limit exceeded." },
        "board/t3o-46",
      ),
    ).toBe("Could not look up the pull request: GitHub API rate limit exceeded.");
  });

  it("still says the forge could not be reached when it gave no reason", () => {
    expect(describeBoardRefreshOutcome({ outcome: "lookup-failed", detail: "" }, null)).toBe(
      "Could not look up the pull request.",
    );
  });

  it("distinguishes a failed lookup from a branch with no pull request", () => {
    // The whole point of the result union: these two must never read the same.
    const failed = describeBoardRefreshOutcome(
      { outcome: "lookup-failed", detail: "gh: not authenticated" },
      "board/t3o-46",
    );
    const none = describeBoardRefreshOutcome({ outcome: "none" }, "board/t3o-46");
    expect(failed).not.toBe(none);
  });

  it("names a card with no branch, and one that has gone", () => {
    expect(describeBoardRefreshOutcome({ outcome: "no-branch" }, null)).toBe(
      "This card has no branch to look a pull request up for.",
    );
    expect(describeBoardRefreshOutcome({ outcome: "unknown-card" }, null)).toBe(
      "This card no longer exists.",
    );
  });

  it("drops the branch clause rather than printing an empty one", () => {
    expect(describeBoardRefreshOutcome({ outcome: "none" }, null)).toBe("Still no pull request.");
  });
});

describe("describeBoardMergeOutcome", () => {
  it("says why no pull request is known when the lookup failed", () => {
    expect(describeBoardMergeOutcome({ outcome: "no-pull-request" })).toBe(
      "This card has no pull request to merge.",
    );
    expect(describeBoardMergeOutcome({ outcome: "no-pull-request", detail: "Unknown host." })).toBe(
      "This card has no pull request to merge: Unknown host.",
    );
  });
});

// A repeat refusal writes nothing to the card, so the banner alone
// cannot show that Check again ran.
describe("describeBoardCheckWorktreeOutcome", () => {
  it("names the refusal when the worktree is still kept", () => {
    expect(
      describeBoardCheckWorktreeOutcome({ outcome: "kept", reason: "Uncommitted changes" }),
    ).toBe("Still kept: Uncommitted changes.");
  });

  it("stays silent when the worktree went", () => {
    expect(describeBoardCheckWorktreeOutcome({ outcome: "removed" })).toBe(null);
  });
});
