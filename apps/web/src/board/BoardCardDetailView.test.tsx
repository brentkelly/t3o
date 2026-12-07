/**
 * Renders the panel to static markup: it must be a pure function of the
 * `board.subscribeCard` detail plus resolved lookups. The dialog frame portals,
 * and portals render nothing on the server, so the panel is what is mounted.
 */
import {
  BOARD_SEED_STAGE_IDS,
  BOARD_SEED_STAGES,
  BoardCardId,
  BoardStageId,
  ThreadId,
  boardPlanId,
  type BoardCard,
  type BoardCardDetail,
  type BoardCardThreadLink,
} from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { boardConflictFix } from "./boardConflictFix";
import {
  NOW,
  baseProps,
  cardId,
  detail,
  localWorker,
  noop,
  splitDetail,
  splitShells,
} from "./boardCardDetailFixtures";
import { describe, expect, it, vi } from "vite-plus/test";

// The Threads section deep-links with TanStack Router's <Link>, which needs a
// router context; a plain anchor is all the markup assertions need.
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, ...props }: { readonly children?: React.ReactNode }) => (
    <a {...props}>{children}</a>
  ),
}));

const { BoardCardDetailPanel, boardCardIsDone, initialBoardCardPane, initialBoardCardThreadId } =
  await import("./BoardCardDetailView");

/** The pane switch's selected tab — the one tab styled active (`bg-card`) —
    read back out of the static markup by its label. */
function selectedTab(html: string): string | null {
  for (const [, className, label] of html.matchAll(
    /<button class="(inline-flex h-6[^"]*)"[^>]*>(.*?)<\/button>/g,
  )) {
    if (className!.includes("bg-card")) return label!.replace(/<svg.*?<\/svg>/g, "").trim();
  }
  return null;
}

/** The rail's "Another review round" / "Request review" button, as rendered —
    so a test can ask whether it is DEAD without reading the whole panel. */
function reviewRoundButton(html: string): string {
  for (const match of html.matchAll(/<button[^>]*>(?:(?!<button)[\s\S])*?<\/button>/g)) {
    const [tag] = match;
    if (tag.includes("Another review round") || tag.includes("Request review")) return tag;
  }
  return "";
}

describe("BoardCardDetailPanel", () => {
  it("renders an archived card whose project is not on disk, with a Restore action", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ archivedAt: NOW })}
        projectName={null}
      />,
    );
    expect(html).toContain("T3-7");
    expect(html).toContain("Wire the widget");
    expect(html).toContain("Project not on disk");
    expect(html).toContain("Archived");
    // Archive — and its reverse, Restore — moved into the header's kebab,
    // which portals: static markup carries the trigger, not the closed menu.
    expect(html).toContain("More actions");
  });

  // CI has no stage role, so it needs naming (T3O-148).
  it.each([
    [BOARD_SEED_STAGE_IDS.ci, true],
    [BOARD_SEED_STAGE_IDS.review, true],
    [BOARD_SEED_STAGE_IDS.building, false],
  ])("offers Link one to a card with no pull request in %s: %s", (stage, offered) => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage })}
        onLinkPullRequest={() => Promise.resolve(null)}
        projectName="P"
      />,
    );
    expect(html.includes("Link one")).toBe(offered);
  });

  // A round's model is only settable before the executor freezes it, so the
  // Review pane must open ahead of the loop; past reviews stay readable.
  it("shows the Review pill at every stage once the board has a review role", () => {
    const onReviewStage = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.review })}
        projectName="P"
      />,
    );
    expect(onReviewStage).toContain(">Review</button>");

    const movedOnWithHistory = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge }, null, {
          stepCompletions: [
            {
              cardId,
              stepId: "review@1",
              outcome: "succeeded",
              summary: "reviewed",
              payload: JSON.stringify({ reviewedSha: "sha1", findings: [] }),
              threadId: null,
              completedAt: NOW,
            },
          ],
        })}
        projectName="P"
      />,
    );
    expect(movedOnWithHistory).toContain(">Review</button>");

    const beforeReview = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        projectName="P"
      />,
    );
    expect(beforeReview).toContain(">Review</button>");

    // The narrow pre-Planning sheet carries the same switch.
    const backlog = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.backlog })}
        projectName="P"
      />,
    );
    expect(backlog).toContain(">Review</button>");
  });

  // ── "Another review round" / "Request review" ──────────────────

  /** A converged round 1 on the ledger — what makes a card read as one that
      has been through review. */
  const reviewed = [
    {
      cardId,
      stepId: "review@1",
      outcome: "succeeded" as const,
      summary: "reviewed",
      payload: JSON.stringify({ reviewedSha: "sha1", findings: [] }),
      threadId: null,
      completedAt: NOW,
    },
  ];

  it("offers another review round at Ready for merge, and a first one at Code review", () => {
    const atMerge = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge }, null, {
          stepCompletions: reviewed,
        })}
        onRequestReviewRound={noop}
        projectName="P"
      />,
    );
    expect(atMerge).toContain("Another review round");

    // The brief&apos;s own sentence: a converged card that did not auto-advance
    // gets the action beside the button that would move it on.
    const atReview = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.review }, null, {
          stepCompletions: reviewed,
        })}
        onRequestReviewRound={noop}
        projectName="P"
      />,
    );
    expect(atReview).toContain("Another review round");
  });

  it("reads `Request review` on a card that reached merge without one", () => {
    // "Submit for merge — no review" leaves no review completions, so the same
    // verb with an empty ledger runs round 1 — a label difference, not a
    // second feature.
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge })}
        onRequestReviewRound={noop}
        projectName="P"
      />,
    );
    expect(html).toContain("Request review");
    expect(html).not.toContain("Another review round");
  });

  it("is absent at every stage the round cannot run from, Done included", () => {
    for (const stage of [
      BOARD_SEED_STAGE_IDS.backlog,
      BOARD_SEED_STAGE_IDS.sprint,
      BOARD_SEED_STAGE_IDS.planning,
      BOARD_SEED_STAGE_IDS.ready,
      BOARD_SEED_STAGE_IDS.building,
      // Leaving Done retires the card's pull request and raises the floor:
      // a bigger operation that must not hide behind this button.
      BOARD_SEED_STAGE_IDS.done,
    ]) {
      const html = renderToStaticMarkup(
        <BoardCardDetailPanel
          {...baseProps}
          detail={detail({ stage }, null, { stepCompletions: reviewed })}
          onRequestReviewRound={noop}
          projectName="P"
        />,
      );
      expect(html).not.toContain("Another review round");
      expect(html).not.toContain("Request review");
    }
  });

  it("is absent on a board with no review-role stage to run the round in", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge }, null, {
          stepCompletions: reviewed,
        })}
        onRequestReviewRound={noop}
        projectName="P"
        stages={BOARD_SEED_STAGES.filter((stage) => stage.stageId !== BOARD_SEED_STAGE_IDS.review)}
      />,
    );
    expect(html).not.toContain("Another review round");
    expect(html).not.toContain("Request review");
  });

  it("survives a merge the conflicts have killed, and goes dead only while a step runs", () => {
    // On a card whose base has drifted another review round is the REMEDY — a
    // round starting on a stale base plans its rebase first — so the button is
    // never gated on the pull request or on Merge being dead.
    const conflicted = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        conflictFix={boardConflictFix({ live: false, baseRef: "t3o" })}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge }, null, {
          stepCompletions: reviewed,
        })}
        onRequestReviewRound={noop}
        projectName="P"
      />,
    );
    expect(conflicted).toContain("Another review round");

    // Live, the conflict fix is a step mid-rebase, and one step at a time is a
    // decider invariant. Disabled with the reason, never hidden: a button that
    // vanishes looks like the feature is gone.
    const live = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        conflictFix={boardConflictFix({ live: true, baseRef: "t3o" })}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge }, null, {
          stepCompletions: reviewed,
        })}
        onRequestReviewRound={noop}
        projectName="P"
        stepLive
      />,
    );
    expect(reviewRoundButton(live)).toContain("Another review round");
    expect(reviewRoundButton(live)).toContain("disabled");
    // And it is live — not merely present — when nothing is running.
    expect(reviewRoundButton(conflicted)).not.toContain("disabled");
  });

  it("banners the held merge under the title, with a way to the thread (T3O-9)", () => {
    // The answer to "why is the Merge button dead", where it is read before
    // anything else. The wide form offers `View thread`; the merge stage has a
    // thread pane, so this card is wide.
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        conflictFix={boardConflictFix({ live: true, baseRef: "t3o" })}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge })}
        projectName="P"
      />,
    );
    expect(html).toContain("Resolving conflicts against t3o");
    expect(html).toContain("The merge holds until the thread finishes.");
    expect(html).toContain("View thread");
  });

  it("carries the same banner in the narrow form, without the thread button (T3O-9)", () => {
    // The narrow layout has no thread pane to send anyone to — its Threads
    // section lists the thread a few lines below the banner instead — so the
    // button that would do nothing is absent rather than dead.
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        conflictFix={boardConflictFix({ live: true, baseRef: "main" })}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.backlog })}
        projectName="P"
      />,
    );
    expect(html).toContain("Resolving conflicts against main");
    expect(html).not.toContain("View thread");
  });

  it("shows no banner when the card's merge is not held (T3O-9)", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge })}
        projectName="P"
      />,
    );
    expect(html).not.toContain("Resolving conflicts");
  });

  it("banners a retrying auto-merge hold in amber with the forge's own words (T3O-38)", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({
          stage: BOARD_SEED_STAGE_IDS.merge,
          autoMergeSetting: true,
          autoMergeHold: {
            reason: "Required status check 'test' has not passed.",
            classification: "soft",
            detail: "3 of 5 checks green · ci/build still running",
            attempt: 2,
            heldSince: "2026-01-01T00:00:00.000Z",
            retryAt: "2030-01-01T00:00:00.000Z",
            headSha: "sha-one",
          },
        })}
        projectName="P"
      />,
    );
    expect(html).toContain("Auto-merge is retrying");
    // Verbatim: the user reads the forge's reason, not a paraphrase of it.
    expect(html).toContain("Required status check &#x27;test&#x27; has not passed.");
    expect(html).toContain("attempt 2 of 8");
    expect(html).toContain("3 of 5 checks green");
  });

  it("turns the banner red once the ladder has stopped (T3O-38, D12)", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({
          stage: BOARD_SEED_STAGE_IDS.merge,
          autoMergeSetting: true,
          autoMergeHold: {
            reason: "ci/test failed.",
            classification: "checks-failed",
            detail: null,
            attempt: 1,
            heldSince: "2026-01-01T00:00:00.000Z",
            retryAt: null,
            headSha: "sha-one",
          },
        })}
        projectName="P"
      />,
    );
    expect(html).toContain("Auto-merge stopped");
    // Amber while the board will end the wait itself, red once it will not —
    // the same treatment as the stalled banner.
    expect(html).toContain("border-destructive/30");
    expect(html).not.toContain("Auto-merge is retrying");
  });

  it("shows no auto-merge banner on a card with no hold (T3O-38)", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge })}
        projectName="P"
      />,
    );
    expect(html).not.toContain("Auto-merge is retrying");
    expect(html).not.toContain("Auto-merge stopped");
  });

  it("names the source in the header when the board-wide setting owns it (T3O-38, D3)", () => {
    // Two controls that can disagree about one card is worse than one, so the
    // per-card switch goes and the header says where the decision lives.
    const boardWide = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        autoMergeArmed
        autoMergeFromBoardSetting
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        projectName="P"
      />,
    );
    expect(boardWide).toContain("Auto-merge · board");
  });

  it("renders an archived dependency as the card it is, not as an unknown id", () => {
    // The bug: the shell snapshot drops archived cards, so resolving
    // a dependency from it produced "Unknown task" on "unknown card".
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        dependencies={[
          {
            cardId: BoardCardId.make("dep-archived"),
            key: "T3-9",
            title: "Work that was called off",
            stage: BOARD_SEED_STAGE_IDS.building,
            known: true,
            archived: true,
          },
        ]}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.ready })}
        projectName="Project One"
      />,
    );
    expect(html).toContain("T3-9");
    expect(html).toContain("Work that was called off");
    expect(html).toContain("Archived");
    expect(html).not.toContain("Unknown task");
    expect(html).not.toContain("unknown card");
    // An archived dependency no longer gates, so it must not be named as a
    // reason this card is blocked.
    expect(html).not.toContain("Blocked by T3-9");
  });

  it("renders dependencies, marking an unresolved id as an unknown card", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        dependencies={[
          {
            cardId: BoardCardId.make("dep-known"),
            key: "T3-2",
            title: "Land the widget",
            stage: BOARD_SEED_STAGE_IDS.building,
            known: true,
            archived: false,
          },
          {
            cardId: BoardCardId.make("dep-gone"),
            key: "dep-gone",
            title: null,
            stage: BOARD_SEED_STAGE_IDS.backlog,
            known: false,
            archived: false,
          },
        ]}
        detail={detail()}
        projectName="Project One"
      />,
    );
    expect(html).toContain("T3-2");
    expect(html).toContain("Building");
    expect(html).toContain("unknown card");
  });

  // Before Planning the card has no thread pane, so its links are a list.
  it("renders a tombstoned thread link struck through with its role preserved", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.sprint })}
        projectName="Project One"
        threadLinks={[
          {
            threadId: ThreadId.make("thread-live"),
            role: "planning",
            tombstoned: false,
            title: "Live planning thread",
            threadState: "working",
            awaitingInput: false,
            worker: localWorker,
            ranOn: null,
          },
          {
            threadId: ThreadId.make("thread-gone"),
            role: "build",
            tombstoned: true,
            title: null,
            threadState: "none",
            awaitingInput: false,
            worker: localWorker,
            ranOn: null,
          },
        ]}
      />,
    );
    // Live link: title, its role, and a working state.
    expect(html).toContain("Live planning thread");
    expect(html).toContain("planning");
    expect(html).toContain("Working");
    // Tombstoned link: struck through, role preserved, marked deleted.
    expect(html).toContain("line-through");
    expect(html).toContain("build");
    expect(html).toContain("deleted");
  });

  it("shows the primary stage action for a live card but not an archived one", () => {
    const live = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.ready })}
        projectName="P"
      />,
    );
    expect(live).toContain("Begin build");
    const archived = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.ready, archivedAt: NOW })}
        projectName="P"
      />,
    );
    expect(archived).not.toContain("Begin build");
  });

  it("offers a way forward from Building only once the step has settled", () => {
    // The defect: a human-in-the-loop build that finished wore a "Needs a
    // human" chip on its face and had nothing to press in the detail. The chip
    // and this button now key off the same `held`, so the answer appears
    // wherever the question does.
    const building = detail({ stage: BOARD_SEED_STAGE_IDS.building });
    const driven = renderToStaticMarkup(
      <BoardCardDetailPanel {...baseProps} detail={building} projectName="P" />,
    );
    expect(driven).not.toContain("Move to Code review");
    const settled = renderToStaticMarkup(
      <BoardCardDetailPanel {...baseProps} detail={building} projectName="P" stepHeld />,
    );
    expect(settled).toContain("Move to Code review");
  });

  it("puts a caret beside the forward button when the card can skip review (t3o-07, D8)", () => {
    const worktree = {
      branch: "board/t3-7",
      baseRefName: "main",
      path: "/tmp/wt/t3-7",
      status: "ready" as const,
      attempts: 1,
      lastError: null,
      reclaimBlockedReason: null,
    };
    const built = detail({ stage: BOARD_SEED_STAGE_IDS.building, worktree });
    const withCaret = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={built}
        onSubmitForMerge={noop}
        projectName="P"
        stepHeld
      />,
    );
    expect(withCaret).toContain("Move to Code review");
    expect(withCaret).toContain("Other ways to advance");

    // No branch to push: the forward button stands alone.
    const noBranch = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        onSubmitForMerge={noop}
        projectName="P"
        stepHeld
      />,
    );
    expect(noBranch).toContain("Move to Code review");
    expect(noBranch).not.toContain("Other ways to advance");

    // And nowhere else: the merge stage's own forward button gets no caret.
    const atMerge = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge, worktree })}
        onSubmitForMerge={noop}
        projectName="P"
      />,
    );
    expect(atMerge).not.toContain("Other ways to advance");
  });

  it("swaps the Merge button for a disabled 'Merging…' spinner while a merge is in flight", () => {
    const openPr = {
      number: 42,
      url: "https://example.test/pr/42",
      state: "open" as const,
      title: null,
      headBranch: "board/t3-7",
      baseRef: "main",
      checkedAt: NOW,
    };
    const idle = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge, pullRequest: openPr })}
        projectName="P"
      />,
    );
    // The button names the pull request it would merge: a card can have had
    // several over its life, and the click is irreversible.
    expect(idle).toContain(">Merge PR #42</button>");
    expect(idle).not.toContain("Merging…");

    const inFlight = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        merging
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge, pullRequest: openPr })}
        projectName="P"
      />,
    );
    expect(inFlight).toContain("Merging…");
    // The in-flight button is disabled so the several-second round trip can't be
    // re-entered by a second click.
    expect(inFlight).toMatch(/Merging…<\/button>/);
    expect(inFlight).toContain("disabled");
  });

  it("renders the brief body when present", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.sprint }, "Ship the thing")}
        projectName="P"
      />,
    );
    expect(html).toContain("Ship the thing");
  });

  // The prototype's two forms, at its stage boundary: the card is something
  // you read until Planning, and something you work in from Planning on —
  // though every pane is reachable from the switch at any stage.
  it("opens onto the thread pane from Planning, and onto the brief before it", () => {
    const sprint = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.sprint }, "Ship the thing")}
        projectName="P"
      />,
    );
    expect(sprint).toContain("Ship the thing");
    // The switch is present, resting on the brief.
    expect(sprint).toContain(">Thread</button>");
    expect(selectedTab(sprint)).toBe("Brief");

    const planning = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.planning }, "Ship the thing")}
        projectName="P"
      />,
    );
    // The brief is one tab away rather than on screen.
    expect(planning).not.toContain("Ship the thing");
    expect(planning).toContain(">Thread</button>");
    expect(planning).toContain(">Brief</button>");
  });

  // A card should not have to reach Planning before a thread can be attached
  // or a review round's model chosen: the pane choice, not the stage, decides
  // which form the sheet takes.
  it("opens the thread or review pane on a pre-Planning card when picked", () => {
    const threadPane = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.sprint }, "Ship the thing")}
        paneChoice="thread"
        projectName="P"
      />,
    );
    // The wide form: the brief has left the screen for the pane on show.
    expect(selectedTab(threadPane)).toBe("Thread");
    expect(threadPane).not.toContain("Ship the thing");

    const reviewPane = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.backlog }, "Ship the thing")}
        paneChoice="review"
        projectName="P"
      />,
    );
    expect(selectedTab(reviewPane)).toBe("Review");
    expect(reviewPane).not.toContain("Ship the thing");
  });

  it("shows the Plan pill only once the card has a plan (t3o-08)", () => {
    const withoutPlan = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.planning }, "Ship the thing")}
        projectName="P"
      />,
    );
    expect(withoutPlan).not.toContain(">Plan</button>");

    const withPlan = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.planning }, "Ship the thing", {
          plans: [
            {
              planId: boardPlanId(cardId, "1"),
              cardId,
              title: "Key rotation",
              summary: "Rotate the signing keys",
              dependsOn: [],
              ordinal: 0,
              locked: false,
              createdAt: NOW,
              updatedAt: NOW,
              body: "# Key rotation",
            },
          ] as BoardCardDetail["plans"],
        })}
        projectName="P"
      />,
    );
    expect(withPlan).toContain(">Plan</button>");
  });

  // The Plans panel replaces the markdown pane once — and only
  // once — children exist. The plan pill then labels its pane by what the
  // pane holds.
  it("labels the plan pill Plan before a split is approved, and by count after", () => {
    const beforeApproval = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        canApproveSplit
        detail={splitDetail({ childCount: 0 })}
        projectName="P"
      />,
    );
    expect(beforeApproval).toContain(">Plan</button>");
    expect(beforeApproval).not.toContain("plans</button>");

    const afterApproval = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        allShells={splitShells(3)}
        detail={splitDetail({ childCount: 3 })}
        projectName="P"
      />,
    );
    expect(afterApproval).toContain(">3 plans</button>");
    expect(afterApproval).not.toContain(">Plan</button>");
  });

  it("counts the rows, not the surviving cards, so an archived child does not renumber the pill", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        // Three plans, three children, one of them archived — the panel still
        // shows three rows, so the pill still says three.
        allShells={splitShells(2)}
        detail={splitDetail({ childCount: 3, archivedFrom: 2 })}
        projectName="P"
      />,
    );
    expect(html).toContain(">3 plans</button>");
  });

  it("opens a split parent on its plans, with its planning thread one click away", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        allShells={splitShells(3)}
        detail={splitDetail({ childCount: 3, stage: BOARD_SEED_STAGE_IDS.building })}
        projectName="P"
      />,
    );
    expect(selectedTab(html)).toBe("3 plans");
    // Plans is only the default: the Thread pill stays an ordinary button, so
    // the human can go back and keep talking to the planning thread.
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>(?:(?!<\/button>).)*Thread<\/button>/);

    // And picking it lands on the thread, at every stage short of review.
    for (const stage of [
      BOARD_SEED_STAGE_IDS.planning,
      BOARD_SEED_STAGE_IDS.ready,
      BOARD_SEED_STAGE_IDS.building,
    ]) {
      const threadPane = renderToStaticMarkup(
        <BoardCardDetailPanel
          {...baseProps}
          allShells={splitShells(3)}
          detail={splitDetail({ childCount: 3, stage })}
          paneChoice="thread"
          projectName="P"
        />,
      );
      expect(selectedTab(threadPane)).toBe("Thread");
    }
  });

  it("singularises a one-plan split", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        allShells={splitShells(1)}
        detail={splitDetail({ childCount: 1 })}
        projectName="P"
      />,
    );
    expect(html).toContain(">1 plan</button>");
  });

  it.each([
    [
      { value: true, basis: "explicit", autoBuild: true },
      "You drive the build in conversation, even with Auto-build on.",
    ],
    [{ value: true, basis: "explicit", autoBuild: false }, "You drive the build in conversation."],
    [{ value: false, basis: "explicit", autoBuild: true }, "The build runs unattended."],
    [
      { value: false, basis: "auto-build", autoBuild: true },
      "Default: unattended (Auto-build is on).",
    ],
    [{ value: true, basis: "no-plan", autoBuild: false }, "Default: conversation (no plan yet)."],
  ] as const)("hints the build stance %j as %s (T3O-150)", (humanInLoop, hint) => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        humanInLoop={humanInLoop}
        projectName="P"
      />,
    );
    expect(html).toContain(hint);
  });

  it("collapses the stage ladder, naming the card's stage on its header (T3O-38)", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.review })}
        projectName="P"
      />,
    );
    expect(html).toContain("Code review");
    expect(html).not.toContain('aria-current="true"');
  });

  it("names the unmet dependencies on a blocked card and disables the forward gate", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        dependencies={[
          {
            cardId: BoardCardId.make("dep-done"),
            key: "T3-1",
            title: "Finished work",
            stage: BOARD_SEED_STAGE_IDS.done,
            known: true,
            archived: false,
          },
          {
            cardId: BoardCardId.make("dep-open"),
            key: "T3-2",
            title: "Outstanding work",
            stage: BOARD_SEED_STAGE_IDS.building,
            known: true,
            archived: false,
          },
        ]}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.ready, blocked: true })}
        projectName="P"
      />,
    );
    // The met dependency is not part of the reason.
    expect(html).toContain("Blocked by T3-2");
    expect(html).not.toContain("Blocked by T3-1");
    expect(html).toContain("disabled");
  });
  it("counts the dependencies a card inherits from its group at the build gate (T3O-26)", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        dependencies={[]}
        detail={detail(
          { stage: BOARD_SEED_STAGE_IDS.ready, parentCardId: BoardCardId.make("card-group") },
          null,
          {
            groupDependencies: [
              {
                cardId: BoardCardId.make("dep-group"),
                key: "T3-7",
                title: "What the group waits on",
                stage: BOARD_SEED_STAGE_IDS.building,
                archivedAt: null,
              },
            ],
          },
        )}
        projectName="P"
      />,
    );
    expect(html).toContain("Blocked by T3-7");
    expect(html).toContain("disabled");
  });
  // The modal opens on the pane the card's stage has made current (planning
  // and build on their thread, everything from Code review on the review
  // pane), so nobody lands on a stale surface and has to click across.
  it("opens the review stages onto the review pane, and the earlier ones onto the thread", () => {
    const reviewCompletion = {
      stepCompletions: [
        {
          cardId,
          stepId: "review@1",
          outcome: "succeeded" as const,
          summary: "reviewed",
          payload: JSON.stringify({ reviewedSha: "sha1", findings: [] }),
          threadId: null,
          completedAt: NOW,
        },
      ],
    };
    const paneFor = (stage: BoardCard["stage"], reviewed: boolean) =>
      selectedTab(
        renderToStaticMarkup(
          <BoardCardDetailPanel
            {...baseProps}
            detail={detail({ stage }, null, reviewed ? reviewCompletion : undefined)}
            projectName="P"
          />,
        ),
      );

    expect(paneFor(BOARD_SEED_STAGE_IDS.planning, false)).toBe("Thread");
    expect(paneFor(BOARD_SEED_STAGE_IDS.ready, false)).toBe("Thread");
    expect(paneFor(BOARD_SEED_STAGE_IDS.building, false)).toBe("Thread");
    expect(paneFor(BOARD_SEED_STAGE_IDS.review, false)).toBe("Review");
    expect(paneFor(BOARD_SEED_STAGE_IDS.merge, true)).toBe("Summary");
    expect(paneFor(BOARD_SEED_STAGE_IDS.done, true)).toBe("Summary");
    // Skip-review Done still opens on Summary — the recap is how the work
    // went, including "No review summary".
    expect(paneFor(BOARD_SEED_STAGE_IDS.done, false)).toBe("Summary");
  });

  describe("a group card's panes (T3O-34)", () => {
    const group = {
      chip: "Group · 3 cards",
      note: "Its cards are being built.",
      onOpenBoard: undefined,
      onArchive: noop,
      ownBranch: false,
    };
    const planningThread = ThreadId.make("thread-planning");
    const otherThread = ThreadId.make("thread-other");
    const viewLink = (threadId: ThreadId, role: string) => ({
      threadId,
      role,
      tombstoned: false,
      title: null,
      threadState: "none" as const,
      awaitingInput: false,
      worker: localWorker,
      ranOn: null,
    });
    const cardLink = (threadId: ThreadId, role: string, linkedAt: string) => ({
      threadId,
      role,
      linkedAt,
      tombstonedAt: null,
    });
    /** Three children made by hand and grouped: no plan behind any. */
    const handMadeChildren = Array.from({ length: 3 }, (_, index) => ({
      cardId: BoardCardId.make(`child-${index}`),
      key: `T3-1${index}`,
      title: `Card ${index + 1}`,
      stage: BOARD_SEED_STAGE_IDS.ready,
      archivedAt: null,
      sourcePlanId: null,
      dependsOn: index === 0 ? [] : [BoardCardId.make("child-0")],
    }));
    const render = (options: {
      readonly paneChoice?: "thread" | "planning" | null;
      readonly grouped?: boolean;
      readonly stage?: BoardCard["stage"];
      readonly links?: ReadonlyArray<readonly [ThreadId, string]>;
    }) => {
      const links = options.links ?? [[planningThread, "planning"]];
      return renderToStaticMarkup(
        <BoardCardDetailPanel
          {...baseProps}
          allShells={splitShells(3)}
          detail={{
            ...detail({
              stage: options.stage ?? BOARD_SEED_STAGE_IDS.building,
              threadLinks: links.map(([threadId, role], index) =>
                cardLink(threadId, role, `2026-01-01T00:00:0${index}.000Z`),
              ),
            }),
            children: handMadeChildren,
          }}
          group={options.grouped === false ? null : group}
          paneChoice={options.paneChoice ?? null}
          projectName="P"
          threadLinks={links.map(([threadId, role]) => viewLink(threadId, role))}
        />,
      );
    };

    it("opens on Cards for a group whose children have no plans", () => {
      // The pill used to need a plan row; the rows themselves are pinned in
      // boardPlanRows.test.ts.
      expect(selectedTab(render({}))).toBe("Cards");
    });

    it("never locks the Thread pill and drops the Planning thread box", () => {
      const html = render({ paneChoice: "thread" });
      expect(html).not.toContain("lucide-lock");
      expect(html).not.toContain("Reopen thread");
      expect(html).not.toContain("Planning thread");
      expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>(?:(?!<\/button>).)*Thread<\/button>/);
    });

    it("lights the pill the user picked, even when the planning thread is the only one", () => {
      // The planning thread is the Thread pane's default here, so the pill
      // must follow the pane chosen, not the thread on show.
      expect(selectedTab(render({ paneChoice: "thread" }))).toBe("Thread");
      expect(selectedTab(render({ paneChoice: "planning" }))).toBe("Planning");
      expect(
        selectedTab(
          render({
            paneChoice: "planning",
            links: [
              [planningThread, "planning"],
              [otherThread, "linked"],
            ],
          }),
        ),
      ).toBe("Planning");
    });

    it("falls back to Thread when Planning is picked with no planning thread", () => {
      expect(
        selectedTab(render({ paneChoice: "planning", links: [[otherThread, "linked"]] })),
      ).toBe("Thread");
    });

    it("offers no Planning pill without a planning thread", () => {
      expect(render({ links: [] })).not.toContain("Planning</button>");
      expect(render({ grouped: false, links: [] })).not.toContain("Planning</button>");
      expect(render({})).toContain("Planning</button>");
    });

    it("offers an ordinary card its Planning pill once it is past Planning", () => {
      const ordinary = (stage: BoardCard["stage"]) =>
        render({ grouped: false, stage, paneChoice: "planning" });
      expect(ordinary(BOARD_SEED_STAGE_IDS.planning)).not.toContain("Planning</button>");
      for (const stage of [
        BOARD_SEED_STAGE_IDS.ready,
        BOARD_SEED_STAGE_IDS.review,
        BOARD_SEED_STAGE_IDS.done,
      ]) {
        expect(selectedTab(ordinary(stage))).toBe("Planning");
      }
    });
  });

  it("opens an own-branch group in its integration review on the Review pane", () => {
    const group = {
      chip: "Group · 2 cards",
      note: "Every card is done; its integration review is open.",
      onOpenBoard: undefined,
      onArchive: noop,
      ownBranch: true,
    };
    const paneFor = (stage: BoardCard["stage"]) =>
      selectedTab(
        renderToStaticMarkup(
          <BoardCardDetailPanel
            {...baseProps}
            group={group}
            detail={detail({ stage })}
            projectName="P"
          />,
        ),
      );
    expect(paneFor(BOARD_SEED_STAGE_IDS.review)).toBe("Review");
    expect(paneFor(BOARD_SEED_STAGE_IDS.sprint)).toBe("Brief");
  });

  it("opens an inherit group's decision log on the Summary pane (T3O-26)", () => {
    const group = {
      chip: "Group · 2 cards",
      note: "Its cards are being planned.",
      onOpenBoard: undefined,
      onArchive: noop,
      ownBranch: false,
    };
    const render = (decisions: BoardCardDetail["decisions"]) =>
      renderToStaticMarkup(
        <BoardCardDetailPanel
          {...baseProps}
          group={group}
          detail={detail({ stage: BOARD_SEED_STAGE_IDS.planning }, null, { decisions })}
          projectName="P"
        />,
      );
    expect(render([])).not.toContain(">Summary</button>");
    const html = render([
      {
        decisionId: "d-1",
        cardId,
        stepId: null,
        threadId: null,
        question: "Split by surface?",
        decision: "Yes",
        reason: "Each ships alone.",
        flag: "normal",
        decidedBy: "agent",
        createdAt: NOW,
      },
    ]);
    expect(html).toContain(">Summary</button>");
    expect(html).not.toContain(">Review</button>");
  });

  it("shows the Summary pill from Code review on, and keeps it after a real loop", () => {
    const atReview = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.review })}
        projectName="P"
      />,
    );
    expect(atReview).toContain(">Summary</button>");
    expect(atReview.indexOf(">Review</button>")).toBeLessThan(
      atReview.indexOf(">Summary</button>"),
    );

    const atBuilding = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        projectName="P"
      />,
    );
    expect(atBuilding).not.toContain(">Summary</button>");

    const draggedBack = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building }, null, {
          stepCompletions: [
            {
              cardId,
              stepId: "review@1",
              outcome: "succeeded",
              summary: "reviewed",
              payload: JSON.stringify({ reviewedSha: "sha1", findings: [] }),
              threadId: null,
              completedAt: NOW,
            },
          ],
        })}
        projectName="P"
      />,
    );
    expect(draggedBack).toContain(">Summary</button>");
  });
});

describe("BoardCardDetailPanel queued banner (t3o-33)", () => {
  const queued = {
    position: 2,
    total: 3,
    ahead: 1,
    running: 3,
    cap: 3,
    startsNext: false,
    label: "Queued #2",
    headline: "Queued #2",
    detail: "3 of 3 agents busy · 1 task ahead. It starts on its own when an agent frees up.",
  };

  // The bug this fixes: a queued card opened on the planning conversation it
  // arrived with and said nothing at all about why nothing was happening.
  it("says it is queued, where, and why, with both overrides", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        projectName="P"
        queueInfo={queued}
        onQueueForceStart={() => {}}
        onQueueMoveToFront={() => {}}
      />,
    );
    expect(html).toContain("Queued #2");
    expect(html).toContain("3 of 3 agents busy · 1 task ahead.");
    expect(html).toContain("It starts on its own when an agent frees up.");
    expect(html).toContain("Start now");
    expect(html).toContain("Move to front");
  });

  // Drag order is the governor's last tiebreak, so the reorder often cannot
  // improve the position at all. The container passes no handler then, and an
  // absent button is the honest answer.
  it("omits Move to front when the container offers no reorder", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        projectName="P"
        queueInfo={queued}
        onQueueForceStart={() => {}}
      />,
    );
    expect(html).toContain("Start now");
    expect(html).not.toContain("Move to front");
  });

  it("holds Start now while the request is in flight", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        projectName="P"
        queueInfo={queued}
        queueForceStartPending
        onQueueForceStart={() => {}}
      />,
    );
    expect(html).toContain("Starting…");
    expect(html).not.toContain(">Start now<");
  });

  it("says nothing about a queue on a card that is not queued", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.building })}
        projectName="P"
      />,
    );
    expect(html).not.toContain("Queued");
    expect(html).not.toContain("Start now");
  });
});

describe("initialBoardCardPane", () => {
  it("keeps Building on the thread when the board has no review-role stage", () => {
    const stages = BOARD_SEED_STAGES.filter(
      (stage) => stage.stageId !== BOARD_SEED_STAGE_IDS.review,
    ).map((stage) => ({ ...stage, role: null }));
    expect(initialBoardCardPane(stages, BOARD_SEED_STAGE_IDS.building)).toBe("thread");
    // Done still has its seed role, so the recap is the default there.
    expect(initialBoardCardPane(stages, BOARD_SEED_STAGE_IDS.done)).toBe("summary");
  });

  it("opens a pre-Planning card on its brief — the other panes wait to be picked", () => {
    expect(initialBoardCardPane(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.backlog)).toBe("brief");
    expect(initialBoardCardPane(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.sprint)).toBe("brief");
  });

  it("opens a split parent on its plans until review (t3o-28, D4)", () => {
    // A parent's build IS its sub-board, so every stage short of review opens
    // on the plan list; its planning thread stays one pill away.
    for (const stage of [
      BOARD_SEED_STAGE_IDS.planning,
      BOARD_SEED_STAGE_IDS.ready,
      BOARD_SEED_STAGE_IDS.building,
    ]) {
      expect(initialBoardCardPane(BOARD_SEED_STAGES, stage, 3)).toBe("plan");
    }

    // At review the parent's own thread wakes up — the final review runs on
    // the integration branch — so the ordinary rules resume on Review, not
    // Summary. Merge and Done open on the recap.
    expect(initialBoardCardPane(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.review, 3)).toBe("review");
    expect(initialBoardCardPane(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.merge)).toBe("summary");
    expect(initialBoardCardPane(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.done)).toBe("summary");

    // A card with no live children is untouched at every stage: a plain card,
    // and a parent whose split has been fully archived away.
    expect(initialBoardCardPane(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.building, 0)).toBe(
      "thread",
    );
    expect(initialBoardCardPane(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.building)).toBe("thread");
  });

  it("opens a role-less column at or after Code review on Review", () => {
    const qaId = BoardStageId.make("stage-qa");
    const stages = [
      ...BOARD_SEED_STAGES,
      {
        stageId: qaId,
        label: "QA",
        role: null,
        orderKey: "s",
        createdAt: NOW,
        updatedAt: NOW,
        projectId: null,
      },
    ];
    expect(initialBoardCardPane(stages, qaId)).toBe("review");
  });
});

describe("boardCardIsDone", () => {
  it("follows the done role, not the column's name or position", () => {
    expect(boardCardIsDone(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.done)).toBe(true);
    expect(boardCardIsDone(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.merge)).toBe(false);

    // A renamed done column still wears the wash; a custom column past it,
    // holding no role, wears none however it is labelled.
    const shippedId = BoardStageId.make("stage-shipped");
    const stages = [
      ...BOARD_SEED_STAGES.map((stage) =>
        stage.stageId === BOARD_SEED_STAGE_IDS.done ? { ...stage, label: "Complete" } : stage,
      ),
      {
        stageId: shippedId,
        label: "Shipped",
        role: null,
        orderKey: "r",
        createdAt: NOW,
        updatedAt: NOW,
        projectId: null,
      },
    ];
    expect(boardCardIsDone(stages, BOARD_SEED_STAGE_IDS.done)).toBe(true);
    expect(boardCardIsDone(stages, shippedId)).toBe(false);
  });
});

describe("initialBoardCardThreadId", () => {
  const link = (
    threadId: string,
    role: string,
    linkedAt: string,
    tombstonedAt: string | null = null,
  ): BoardCardThreadLink => ({
    threadId: ThreadId.make(threadId),
    role,
    linkedAt,
    tombstonedAt,
  });
  // A stage step links its thread under the step id, and a stage step's id IS
  // the stage id — so these roles are what a real planning/build run writes.
  const links = [
    link("thread-plan", BOARD_SEED_STAGE_IDS.planning, "2026-01-01T00:00:00.000Z"),
    link("thread-build", BOARD_SEED_STAGE_IDS.building, "2026-01-01T01:00:00.000Z"),
    link("thread-review", "review@1", "2026-01-01T02:00:00.000Z"),
  ];

  it("opens Planning and Ready on the planning thread and Build on the build one", () => {
    const on = (stage: BoardCard["stage"]) =>
      initialBoardCardThreadId(BOARD_SEED_STAGES, stage, links);
    expect(on(BOARD_SEED_STAGE_IDS.planning)).toBe("thread-plan");
    expect(on(BOARD_SEED_STAGE_IDS.ready)).toBe("thread-plan");
    expect(on(BOARD_SEED_STAGE_IDS.building)).toBe("thread-build");
  });

  it("leaves the review stages on the card's active thread", () => {
    expect(initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.review, links)).toBe(
      "thread-review",
    );
  });

  it("passes over a retired thread, but opens one when every thread is retired (T3O-41)", () => {
    const retired = (threadId: string, role: string, linkedAt: string) => ({
      ...link(threadId, role, linkedAt),
      retiredAt: "2026-01-02T00:00:00.000Z",
    });
    const conflicts = [
      link("thread-plan", BOARD_SEED_STAGE_IDS.planning, "2026-01-01T00:00:00.000Z"),
      retired("thread-fix", BOARD_SEED_STAGE_IDS.planning, "2026-01-01T03:00:00.000Z"),
    ];
    expect(
      initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.planning, conflicts),
    ).toBe("thread-plan");
    const allRetired = [
      retired("thread-old", "merge", "2026-01-01T00:00:00.000Z"),
      retired("thread-new", "merge", "2026-01-01T03:00:00.000Z"),
    ];
    expect(initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.done, allRetired)).toBe(
      "thread-new",
    );
  });

  it("skips a tombstoned thread, and opens a newly adopted one", () => {
    const tombstoned = [
      link("thread-plan", BOARD_SEED_STAGE_IDS.planning, "2026-01-01T00:00:00.000Z", NOW),
      link("thread-adopted", "linked", "2026-01-01T03:00:00.000Z"),
    ];
    expect(
      initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.ready, tombstoned),
    ).toBe("thread-adopted");
    // An adopted thread belongs to no stage, so it is never the stale one:
    // adopting on a build card opens it, as it did before the stage rule.
    expect(
      initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.building, [
        ...links.slice(0, 2),
        link("thread-adopted", "linked", "2026-01-01T05:00:00.000Z"),
      ]),
    ).toBe("thread-adopted");
  });

  it("prefers the newest run of a restarted stage", () => {
    const restarted = [
      ...links.slice(0, 1),
      link("thread-plan-2", BOARD_SEED_STAGE_IDS.planning, "2026-01-01T04:00:00.000Z"),
    ];
    expect(
      initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.planning, restarted),
    ).toBe("thread-plan-2");
  });

  it("opens the thread whose subagent awaits approval, while it is live", () => {
    const review = ThreadId.make("thread-review");
    const plan = ThreadId.make("thread-plan");
    expect(
      initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.building, links, plan),
    ).toBe("thread-plan");
    expect(
      initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.planning, links, review),
    ).toBe("thread-review");
    const tombstoned = [
      link("thread-plan", BOARD_SEED_STAGE_IDS.planning, "2026-01-01T00:00:00.000Z", NOW),
      ...links.slice(1),
    ];
    expect(
      initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.building, tombstoned, plan),
    ).toBe("thread-build");
  });

  it("ignores a later stage's thread, and a past review pass's, after a move back", () => {
    expect(initialBoardCardThreadId(BOARD_SEED_STAGES, BOARD_SEED_STAGE_IDS.planning, links)).toBe(
      "thread-plan",
    );
  });
});

/**
 * How a done card says it is done. The sheet used to wear a lime wash
 * over its surface tokens; it now reads as done from two marks that cost the
 * rest of the sheet nothing — the stage chip cut as a success chip, and a check
 * after the title.
 */
describe("BoardCardDetailPanel done marks", () => {
  const panel = (stage: BoardStageId) =>
    renderToStaticMarkup(
      <BoardCardDetailPanel {...baseProps} detail={detail({ stage })} projectName="widgets" />,
    );

  /** The heading, sliced out of the markup by the id the dialog labels itself
      with — the check lives inside it, beside the title text. */
  const heading = (html: string) => {
    const start = html.indexOf('id="board-card-detail-title"');
    expect(start).toBeGreaterThan(-1);
    return html.slice(start, html.indexOf("</h2>", start));
  };

  /** The class list of the chip carrying `label` in the identity row. */
  const chipClass = (html: string, label: string) =>
    new RegExp(`<span class="([^"]*)">${label}</span>`).exec(html)?.[1] ?? null;

  it("checks the title of a done card, and only a done card", () => {
    expect(heading(panel(BOARD_SEED_STAGE_IDS.done))).toContain("lucide-check");
    expect(heading(panel(BOARD_SEED_STAGE_IDS.done))).toContain("Wire the widget");
    expect(heading(panel(BOARD_SEED_STAGE_IDS.building))).not.toContain("lucide-check");
  });

  it("cuts the done stage chip as a success chip, matching the label chips", () => {
    const doneChip = chipClass(panel(BOARD_SEED_STAGE_IDS.done), "Done");
    expect(doneChip).toContain("bg-success/16");
    expect(doneChip).toContain("text-success-foreground");
    // The label chips' own shape: 16px tall, 5px radius, 10px uppercase.
    expect(doneChip).toContain("h-4");
    expect(doneChip).toContain("rounded-board-5");
    expect(doneChip).toContain("text-board-10");
    expect(doneChip).toContain("uppercase");
  });

  it("leaves every other stage's chip neutral", () => {
    const buildingChip = chipClass(panel(BOARD_SEED_STAGE_IDS.building), "Building");
    expect(buildingChip).toContain("bg-muted-foreground/14");
    expect(buildingChip).not.toContain("success");
  });

  it("washes nothing: no surface-token override rides on a done card", () => {
    expect(panel(BOARD_SEED_STAGE_IDS.done)).not.toContain("board-card-done");
  });

  // T3o: the bug as filed. A card finished its review, landed at
  // Ready for merge, and the pane offered "Move to Done" and nothing else — no
  // pull request link, no Merge button, and no word about why.
  it("says a merge-stage card has no pull request, and offers a way to look again", () => {
    const worktree = {
      branch: "board/t3-7",
      baseRefName: "t3o",
      path: "/tmp/wt/t3-7",
      status: "ready" as const,
      attempts: 1,
      lastError: null,
      reclaimBlockedReason: null,
    };
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge, worktree })}
        onCheckForPullRequest={noop}
        projectName="P"
      />,
    );
    expect(html).toContain("No pull request found for");
    // The branch by name: the answer the button gives names it too, so the two
    // are unambiguously about the same lookup.
    expect(html).toContain("board/t3-7");
    expect(html).toContain("Check again");
    // The card is never stranded — the way to Done survives beside the notice.
    expect(html).toContain("Move to Done");
  });

  // T3o (review round 1): the card face's `No PR` chip fires on the
  // stage and `hasPr` alone — the shell carries no worktree — so a merge-stage
  // card that never built a branch wore the chip and opened onto a pane that
  // said nothing. The notice covers it, minus the button it has nothing to ask.
  it("says why a merge-stage card with no branch has no pull request", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge, worktree: null })}
        onCheckForPullRequest={noop}
        projectName="P"
      />,
    );
    expect(html).toContain("No pull request, and no branch to look one up on.");
    expect(html).not.toContain("Check again");
    expect(html).toContain("Move to Done");
  });

  it("spins Check again across the round trip rather than taking a second click", () => {
    const worktree = {
      branch: "board/t3-7",
      baseRefName: "t3o",
      path: "/tmp/wt/t3-7",
      status: "ready" as const,
      attempts: 1,
      lastError: null,
      reclaimBlockedReason: null,
    };
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        checkingForPullRequest
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.merge, worktree })}
        onCheckForPullRequest={noop}
        projectName="P"
      />,
    );
    expect(html).toContain("Checking…");
    expect(html).not.toContain("Check again");
  });

  it("says nothing about a missing pull request once the card has one", () => {
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({
          stage: BOARD_SEED_STAGE_IDS.merge,
          pullRequest: {
            number: 110,
            url: "https://github.com/brentkelly/t3code-orchestrator/pull/110",
            state: "open",
            title: null,
            headBranch: "board/t3-7",
            baseRef: "t3o",
            checkedAt: NOW,
          },
        })}
        onCheckForPullRequest={noop}
        projectName="P"
      />,
    );
    expect(html).not.toContain("No pull request found for");
    expect(html).toContain("Merge PR #110");
  });

  it("says nothing about a missing pull request away from the merge stage", () => {
    // A card in Code review with no pull request is also wrong, but it has a
    // running step and its own notices, and the window before the build opens
    // one is legitimate.
    const html = renderToStaticMarkup(
      <BoardCardDetailPanel
        {...baseProps}
        detail={detail({ stage: BOARD_SEED_STAGE_IDS.review })}
        onCheckForPullRequest={noop}
        projectName="P"
      />,
    );
    expect(html).not.toContain("No pull request found for");
  });
});
