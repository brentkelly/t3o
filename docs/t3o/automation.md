# Card automation: the contract

Automation is how a card goes from Planning to merged without a person. Users turn the toggles on and
walk away for hours, so each toggle is a promise. A card that stops at a gate whose toggle is on has
broken that promise, and the user only finds out when they come back to it. This page says what each
toggle promises. When the code and this page disagree, the code is wrong.

User-facing wording lives in `docs/user/board-auto-plan.md`, `board-plan-review.md` and
`board-auto-merge.md`. Those pages must not promise less than this one.

## The toggles

1. **Auto-plan.** The planning process runs on its own. The agent asks the user nothing: it answers
   its own questions, makes every call, and logs each decision on the card.
2. **Auto plan review** (the plan review's **Unattended** setting). When the plan review starts, the
   agent works through every finding on its own, answering questions and making calls. It flags the
   contentious calls in the card summary (decisions marked Unclear or Important) and does not stop
   to ask. Auto-plan includes an unattended review, so turning Auto-plan on (card, group or Make
   hands off) while a review runs turns that card's Unattended on, never interrupting the review;
   turning Auto-plan off leaves it on (`T3O-141`).
3. **Auto sign-off.** When the plan is complete, the card moves to Ready. A proposed split is
   approved too: the card is split first and then the group moves to Ready. A split approved with
   Auto-build on, or from a card whose Auto-merge is on, gives its group **Auto-merge children**
   on, so an Auto-build split's children merge with no human step; the group's own branch still
   merges per the card's Auto-merge.
4. **Auto-build.** A card in Ready moves to Building, including one that has only just arrived in
   Ready. "Ready" covers every way in: auto sign-off, a human approval, a dependency finishing, a
   restart, or the toggle being turned on while the card is already there. The build runs
   unattended unless a person has set the card's Human in the loop toggle, which decides how the
   build runs: that card then waits on its person (violet), which is not an unattended loop.
   Untick the toggle to hand the build back to Auto-build.
5. **Auto-merge.** A card merges into its target branch as soon as it reaches Ready for merge,
   including one already waiting there. If the merge conflicts, an agent resolves the conflicts
   once and the merge goes ahead; a branch merely behind its base is brought up to date once. Each
   allowance is spent per stay in Ready for merge: a second conflict, a failed fix, or a retry
   ladder run out ends in an amber hold that says why (a fix agent that reports it needs a person
   waits on one instead, violet, and the merge carries on once it is answered), and the card merges again only after a
   human clicks Merge or someone else pushes to the branch. Conflict fixes and branch updates on
   one project and base run one at a time: the rest wait in a queue, spending nothing, and the next
   one's merge is retried when the card ahead merges, stops, or waits on a human (Start now jumps
   the queue; switching Auto-merge off drops the places it took, never a human's). A fix whose base moved under it, and that conflicts or is behind again, runs again
   instead of holding, up to 10 times per stay; then it holds amber.

The toggles chain. A card with all five on goes from Planning to merged with no human step, a split
included.

## Rules every toggle obeys

- **Events for speed, the tick for certainty.** Each gate fires from the event that put the card
  there, so a clean run responds at once. The 30-second tick, and the boot pass, re-check every
  card's current state against every gate and fire whatever is due, so a restart, a missed or
  re-delivered event, or a toggle turned on late costs at most 30 seconds. Both paths ask the same
  question ("is this gate due now?"), so they cannot disagree. A card resting at a gate whose
  toggle is on, past one tick, is a bug.
- **A suspended card holds every gate except merged-done** (`T3O-159`). While a card is being
  eliminated or is parked in Later or Someday/Maybe (`T3O-160`), `boardGateDue` answers no for it, scheduled starts and the build queue skip it, and
  its running step is paused; only a merged card still moves to Done. Automation never lifts a
  suspension: an undo, a promote, a stage move, archiving or a human turn does. A park's return
  date is not a lift: the tick moves the card back to Later, still parked. A step that finishes
  while the card is suspended settles but does not advance it. The held gates fire on the next
  tick after the lift, and the lift itself runs what the finished step held back.
- **Never stall silently.** When a toggle cannot act (dependencies not met, no capacity, a refused
  move, a merge it cannot resolve), the card shows why, in the status colour for that state
  (`docs/t3o/status-colours.md`), and the gate acts by itself once the obstacle clears.
- **A flaky test never stops a card in CI.** CI stops a card only when a human is certainly needed.
  A failure is a flake when a script marks it `flaky` (the step passes then and there), or when the
  CI fix agent re-runs it alone and it passes. The agent's check uses no fix attempt, and the same
  pass carries on from its next unrun step rather than re-running. It also runs once the fix
  attempts are used up, so a flake on the last pass doesn't stop the card. A test ruled flaky once
  in a CI entry passes with no agent after that. A verdict whose branch moved counts as a fix. The
  only stop is the loop guard: 10 flaky checks in one entry stops the card as a flake storm.
- **A step skip is a human call, not a failure** (`T3O-130`). A pass whose other steps passed is a
  pass, so the gates after CI, Auto-merge included, run as usual. A pass where every step was
  skipped vouches for nothing and is held.
- **Flake cards are the one place the board turns automation on by itself**, apart from Auto-plan
  turning a running review's Unattended on. Each flaky test files
  a low-priority bug card in the same project, made by the system actor "CI: flaky test", with Auto-plan, Auto
  sign-off and Auto-build on, Auto-merge explicitly off (board-wide Auto-merge still locks it on,
  as for every card), and an unattended plan review. If the toggles are refused it stays in
  Backlog. It is
  matched by its `file › title`, so a repeat flake notes the open card instead of filing a second.
  It's bounded: at most 3 new cards per pass, none once 10 are open in the project, and a flake card
  files no cards of its own. A flake card's own test is never flaky on it, except that under load,
  reported flaky by the script, on a card whose resolved Auto-merge is off, it is recorded as
  inconclusive and a human's merge is the gate. Flakes over a limit are only listed on the tested
  card (`ciFlakeCards.ts`).
- **Busy flakes file nothing (`T3O-129`).** A flake in a step that ran under load (host CPU pressure
  above the project's `ciLoadThreshold`, which the board also requires to be below 100) goes onto the
  project's expiring load-sensitive list and files no card; scripts may defer listed tests to the
  nightly. A flake on a quiet machine files a low-priority race card. The per-pass and open caps
  apply only to cards. A flake card's own target is never listed or skipped on its own CI. A CI
  pass's `ciCpuCores` reservation is one best-effort grow at admit: it never delays the pass.
- **A group's toggles are the authorisation for the cards in it.** A card moved into a group
  inherits the group's toggles, and an agent may regroup without asking; only turning a toggle on,
  on a card or in a group's settings, needs a human (`T3O-114`).
- **Only a person turns a toggle off.** Dragging a card backwards turns off the toggle for the stage
  it left (see `board-auto-plan.md`), and so does an agent moving it back with `board_move_card`,
  which acts for a person. Nothing else turns a toggle off, and a failure never does.
- **No unattended loops.** An unattended planning agent's questions are answered for it at most
  three times per step; the next one waits for a person. Any other step that reports `blocked`
  waits for a person rather than being retried by itself; review triage and adjudication never
  wait on a person. A step that fails with no retry left
  stops and waits for **Continue** with its toggle still on, rather than starting itself again.
- **A deadlocked review never waits on a human when the adjudicator settles disagreements**
  (`T3O-151`, the Code review setting **Who settles disagreements?**, default the adjudicator).
  The `review-settle` gate applies the adjudicator's Fix it to a round whose every stuck finding is
  a second-pass deadlock, through the same path as the human's button. It is bounded: only within
  the card's requested round budget (a deadlock in the last budgeted round gets its fix round, and
  the round that reviews it, once), never over a pending "Advance after this round", never on a
  carried finding or a legacy escalation, and never a second time for the same finding. The board
  never chooses Advance by itself. An `unclear` decision the adjudicator logs is a flag, not a
  gate: it does not stop Auto-merge.
