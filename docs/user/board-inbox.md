# The inbox

The inbox is one list of everything waiting on you: board cards stopped at a gate, and plain
threads with a question, an approval or a finished run you have not looked at. Open it with the
**Inbox** tab beside Board and List, or **Go to Inbox** in the command palette. The tab shows how
many items wait.

## What enters the inbox

Each card raises at most one item, the most pressing of:

- **Question**: an agent on the card asked you something.
- **Approval**: an agent needs a permission.
- **Plan**: a plan or a proposed split waits for your sign-off.
- **Sign-off**: a pull request is ready to merge and auto-merge is off, or auto-merge gave up.
- **Failed**: CI stopped, recovery gave up, or the card reached the merge stage with no pull
  request.
- **Stalled**: a stage stopped without moving the card on, the review loop needs your call, or
  a step stopped making progress and the board's own retry did not fix it.
- **Info**: the card reached Done.

A group raises only its own gates; its children raise theirs. Cards that are queued, running,
retrying or waiting on a dependency are in the **Working** list instead, quietest first.

A step that stops making progress is retried by the board first, and the card shows **stalled**
in amber in the Working list. It becomes a Stalled item once the board has given up waiting: at
once if the step is not running, or when a running agent has been silent past the stage's time
limit. An agent that starts making progress again ends the stall by itself. CI that ran past its
time limit shows as Failed, not Stalled.

Plain threads raise an item for a pending question or approval, a failed run, or a finished run
you have not opened since, and a Stalled item when a run has gone 30 minutes with no new output.
Card threads never appear on their own: their card speaks for them.

Items rank by urgency first, then your focus cards, then by card priority, then the card furthest
along the board, then the longest wait. The top item is marked **Next**. When you first open the inbox, runs that
finished before it existed are hidden, with a one-time note saying how many.

## Dealing with an item

Pick an item to see its question, the agent's recommendation and the other options. Answer from
there, or reply in your own words. A plan waiting on you offers **Approve plan**, which moves the
card on as signing it off on the board would; a proposed split offers **Approve split**, with the
group settings planning recommended (open the card to change them). A sign-off offers **Merge**.
A failed card offers **Retry**, which does what the card's own
failure panel would, and lets you send the agent an instruction. Reading an item does not mark it
read: only opening the thread or **Acknowledge** clears an Info item.

- **Snooze** hides an item until a time you pick. The agent waiting on it stays blocked. A
  snoozed card item comes back on its own, or ends early if the card moves to another stage.
  The **Snoozed** list shows when each returns, with **Bring back**.
- **Acknowledge** clears an Info item. **Acknowledge all Info** clears every one at once.
- **Archive** (plain threads only) archives the thread. It needs a second press to confirm and
  never deletes anything.
- **Nudge** (stalled items) tells the agent to continue, or sends what you wrote in the reply
  box. A stalled step with no live agent goes back in the queue instead. If the same stall is
  still listed after your nudge, the item says so. **Restart step** starts the stage again on a
  new thread.
- **Eliminate** (cards only) is for a card you no longer want: it archives the card, stops its
  agents, closes its pull request and deletes its worktree. The first press says what it will do,
  including the card's other open items and any cards that will stop waiting on it; a second press
  confirms. The branch is kept, so the work can still be found. Uncommitted changes are saved to a
  recovery ref before the worktree goes; if they can't all be saved, the worktree is kept and the
  card says why. A group, or a card already split into cards, can't be eliminated. On a stalled
  item it is labelled **Cancel**, and on a stalled plain thread Cancel archives the thread.

Eliminate waits at least 8 seconds before it does anything, and up to about 40: the toast's undo
lasts 8 seconds, and the card's **Eliminating…** mark stays until the board next checks, within the
following half minute. Until then its agents are paused, and the toast's undo or that mark brings it
back as it was. Moving the card,
or typing into its thread, also calls it off. After that it is an archived card: restore it from
the archive (its worktree is not recreated until it needs one).

## Later and Someday/Maybe

**Later** and **Someday/Maybe** park a card you are not going to deal with now. Snooze hides one
request for a few hours; parking puts the whole card aside. A parked card stays in its stage with its
branch, worktree and pull request, but nothing runs on it: its agent is paused, no automation moves
it, and a scheduled start is cleared. Its snoozed items leave the inbox with it. The card shows a
**Parked** mark on the board.

Park a card from its inbox item (a question, an approval, a failure or a stall), from the card
itself, from its right-click menu or from the command palette. On a phone, swipe left to park in
Later. **Promote** puts it back where it was: a paused step carries on, and if the agent asked a
question before the park, it is asked to check whether the question still stands. A card in Later
can also wait until a date: on that date it comes back to the Later list, still parked, rather
than starting work on its own. You can't park a group, or a card already split into cards: park
its cards instead.

The **Later** and **Someday/Maybe** pills list what is parked, oldest first, with where each card
stopped and what it kept.

### Reviews

Each list asks to be reviewed: Later every week, Someday/Maybe every month. When one is due, a
**Review** row appears at the end of Needs you; at twice the interval the inbox header shows an
amber **review overdue** chip. **Tomorrow** puts the reminder off for a day.

The review walks the list oldest first. For each card choose **Promote**, **Keep**, **Move** to the
other list, **Eliminate**, or **Park until** a date. A decided row shows what you chose, with
**Undo**; undoing an Eliminate parks the card again. Tick several cards to move or eliminate them
together (eliminating asks once). Cards parked until a date are listed apart: they come back on
their own. The weekly Later review also lists what is snoozed. **Review done** restarts the
list's clock.

Snooze, acknowledge and archive can be undone for a few seconds with the toast's undo or
<kbd>Ctrl</kbd>+<kbd>Z</kbd> (<kbd>⌘</kbd>+<kbd>Z</kbd> on a Mac). An answer cannot be undone: the
agent has it.

If someone answers an item on another device while you have it open, the inbox says so and the
next item is one key away.

## Focus

Focus marks the cards you are working through. Their items rank first after urgent ones, with a
target mark and a blue tint. The inbox header lists the focus cards: **Add focus card** picks
another, and the cross on a chip clears it. You can also set or clear focus from a card's
**More actions** menu, the **Focus** pill on an open card, and the target button on a Working
row. Focus is shared by everyone using the board, and ends on its own when the card is done or
archived.

To hear only about your focus cards, turn on **Quiet while focused** in
[notifications](./board-notifications.md).

The header also shows how long card requests waited on a person over the last 7 days: the median
wait and the total.

## Keys

| Key                                     | Does                                               |
| --------------------------------------- | -------------------------------------------------- |
| <kbd>J</kbd> / <kbd>K</kbd>, arrow keys | Move through the list                              |
| <kbd>Enter</kbd>                        | Open the card or thread                            |
| <kbd>Alt</kbd>+<kbd>A</kbd>             | Answer with the recommended option, or acknowledge |
| <kbd>Alt</kbd>+<kbd>S</kbd>             | Snooze                                             |
| <kbd>Alt</kbd>+<kbd>E</kbd>, twice      | Archive a plain thread, or eliminate a card        |
| <kbd>Alt</kbd>+<kbd>L</kbd>             | Park the card in Later                             |
| <kbd>Alt</kbd>+<kbd>M</kbd>             | Park the card in Someday/Maybe                     |
| <kbd>R</kbd>                            | Write a reply                                      |
| <kbd>Tab</kbd>                          | Switch between the lists                           |
| <kbd>Esc</kbd>                          | Back to the list from an item on a phone           |

The <kbd>Alt</kbd> keys can be changed in [Keybindings](./keybindings.md) (`inbox.answer`,
`inbox.snooze`, `inbox.eliminate`, `inbox.later`, `inbox.someday`).

In a review, <kbd>↑</kbd> / <kbd>↓</kbd> move between cards, and <kbd>Alt</kbd> with
<kbd>P</kbd>, <kbd>K</kbd>, <kbd>M</kbd>, <kbd>E</kbd> or <kbd>U</kbd> promotes, keeps, moves,
eliminates or parks the card until a date. <kbd>Alt</kbd>+<kbd>D</kbd> finishes the review.

## On a phone

An item opens full screen with previous and next buttons and the actions in a bar at the bottom.
Swipe right to snooze, left to park in Later. A review is one column, with the snoozed items
below the cards.

## Agents

An agent can read your inbox, set or clear a card's focus, snooze, bring back or acknowledge a
card's inbox item, and park or promote a card when you ask it to. Answering stays in the item's
own thread.
