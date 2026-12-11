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
- **Stalled**: a stage stopped without moving the card on, or the review loop needs your call.
- **Info**: the card reached Done.

A group raises only its own gates; its children raise theirs. Cards that are queued, running,
retrying or waiting on a dependency are in the **Working** list instead, quietest first.

Plain threads raise an item for a pending question or approval, a failed run, or a finished run
you have not opened since. Card threads never appear on their own: their card speaks for them.

Items rank by urgency first, then by card priority, then the card furthest along the board, then
the longest wait. The top item is marked **Next**. When you first open the inbox, runs that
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

Snooze, acknowledge and archive can be undone for a few seconds with the toast's undo or
<kbd>Ctrl</kbd>+<kbd>Z</kbd> (<kbd>⌘</kbd>+<kbd>Z</kbd> on a Mac). An answer cannot be undone: the
agent has it.

If someone answers an item on another device while you have it open, the inbox says so and the
next item is one key away.

## Keys

| Key                                     | Does                                               |
| --------------------------------------- | -------------------------------------------------- |
| <kbd>J</kbd> / <kbd>K</kbd>, arrow keys | Move through the list                              |
| <kbd>Enter</kbd>                        | Open the card or thread                            |
| <kbd>Alt</kbd>+<kbd>A</kbd>             | Answer with the recommended option, or acknowledge |
| <kbd>Alt</kbd>+<kbd>S</kbd>             | Snooze                                             |
| <kbd>Alt</kbd>+<kbd>E</kbd>, twice      | Archive a plain thread                             |
| <kbd>R</kbd>                            | Write a reply                                      |
| <kbd>Tab</kbd>                          | Switch between Needs you, Working and Snoozed      |
| <kbd>Esc</kbd>                          | Back to the list from an item on a phone           |

The <kbd>Alt</kbd> keys can be changed in [Keybindings](./keybindings.md) (`inbox.answer`,
`inbox.snooze`, `inbox.eliminate`).

## On a phone

An item opens full screen with previous and next buttons and the actions in a bar at the bottom.
Swipe right to snooze.

## Agents

An agent can snooze, bring back or acknowledge a card's inbox item when you ask it to. Answering
stays in the item's own thread.
