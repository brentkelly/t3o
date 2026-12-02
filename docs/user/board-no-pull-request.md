# A card at Ready for merge with no pull request

A card arrives at **Ready for merge** with a pull request. That is the normal shape: the build
pushed the branch and opened it, the review loop read it, and the card is waiting for you to press
**Merge**.

Sometimes there is no pull request. The card face wears an amber **No PR** chip, and opening the
card says which branch it looked for and could not find one on. The card is not stuck — **Move to
Done** is still there — but nothing is going to move it on by itself, which is what the chip is for.

## Why it happens

Most often somebody closed the pull request on the forge, or the branch was opened by hand under a
different name than the one the card holds.

A card dragged to **Ready for merge** without ever being built has no branch either. It wears the
same chip, and opening it says so — **No pull request, and no branch to look one up on.** There is
no **Check again** on that card, because there is nothing to ask the forge about; send it back to
Building if you want the work done, or move it to Done if it is finished elsewhere.

Less often the forge could not be asked at all: a rate limit, an expired token, a network blip, or
a server T3 Code can't identify (see [below](#t3-code-couldnt-identify-the-server)). T3
Code deliberately does not blank a card's existing link when that happens — a card that already
showed a pull request keeps showing it — but a card that never had one has nothing to fall back on
and reads the same as a card with genuinely no pull request.

## Check again

The **Check again** button beside the notice asks the forge now. It skips the answer T3 Code has
cached, so it is worth pressing the moment something changes on the forge rather than waiting for
the cache to expire.

It always says what came back:

- the pull request appears, with **Merge** and **View PR** beside it;
- **Still no pull request for `<branch>`** — the forge answered, and there is none;
- **Could not look up the pull request**, followed by the reason — a rate limit, an expired token,
  a server T3 Code can't identify. This is the one worth retrying once the reason is fixed.

The chip and the notice wait a few seconds after a card stops moving before appearing, so a card
that has only just arrived at Ready for merge does not flash a warning while its first lookup is
still in flight.

## T3 Code couldn't identify the server

A self-hosted Forgejo or Gitea server is recognised through a command-line login on the machine
that runs the project. With none, T3 Code can't read that project's pull requests: **Check again**
and **Link** say so, a CI step that waits on the pull request's checks stops with that reason, and
Auto-merge holds. Cards keep the pull requests they already show. A `tea` login doesn't count.

Sign in with either tool, on the machine that runs the project:

- **`fj`** (Forgejo): `fj --host https://your-server auth add-token`. It records the server's SSH
  host itself; if the repository's SSH host still differs from the web address, add it under
  `aliases` in `fj`'s `keys.json`.
- **`gt`** 2.0 or later (Gitea): `gt auth login --host https://your-server`. If the SSH host
  differs, run `gt config set ssh_host <ssh-host> --host https://your-server`.

Then press **Check again**, link the pull request, or, when CI waits on the pull request's checks,
press **Retry CI**. Each asks again straight away, with no restart.

## Link one by hand

When the pull request exists but the card cannot find it on its own branch — it was opened from
another branch, or it is one layer of a stack — link it yourself. From **Code review** onward,
**Continuous integration** included, a card with no pull request shows **No PR linked · Link one**.
Paste the pull request's URL or type its number (`#312`) and press **Link**. T3 Code checks it with the forge first, and only accepts a
pull request on the card's own repository.

A linked pull request is tracked like any other: its status stays current, **Merge** acts on it,
and a card in Done settles once it merges. The card keeps it even if a different pull request
later appears on the card's branch.

Agents can do the same for any card, not only their own, by passing the pull request when they
create or update the card. To remove a link, ask an agent to clear it.

## If it is already merged

A card whose pull request was merged still links it. **View PR** is on the card at every stage,
Done included, and falls back to the most recent pull request the card had if a newer round has not
opened one yet — so finding the change that closed a card never depends on where the card is
sitting.

## Related

- [Auto-merge](board-auto-merge.md) — arming a card to merge itself once the forge accepts it.
- [Merge strategy](board-merge-strategy.md) — merging one card with a merge commit or a rebase.
- [Asking for another review round](board-another-review-round.md) — pulling a card back for one
  more pass.
