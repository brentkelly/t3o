# T3o seams

T3o is a fork of [`pingdotgg/t3code`](https://github.com/pingdotgg/t3code). It adds a Board mode that
supervises agent threads (see `.plans/t3o-00-overview.md` for the locked architecture).

A fork lives or dies on the cost of the next upstream merge. This document is the contract that keeps
that cost near zero: how we mark the places we touch upstream code, how we sync, and what we
deliberately turned off.

Everything here is **convention plus a hand-maintained inventory**. There is no CI enforcement during
MVP — see [Why no automation yet](#why-no-automation-yet).

---

## Branch topology

| Branch | Role                                                                           |
| ------ | ------------------------------------------------------------------------------ |
| `main` | Pristine **fast-forward-only mirror** of `upstream/main`. Never commit to it.  |
| `t3o`  | The trunk and the repo default branch. All work lands here; all PRs target it. |

`main` exists for exactly one reason: to be conflict-free so a sync can fast-forward. A single commit
on it breaks that permanently. `t3o` is the default branch specifically so nothing lands on the
mirror by accident.

Upstream is **merged, never rebased**, into `t3o`. The branch is long-lived and has real PR history;
rebasing it would rewrite published commits.

---

## The `T3o:` marker convention

**Every insertion into an upstream-owned file is preceded by a `T3o:` marker comment naming the
reason.**

The marker is exactly `T3o:` — capital `T`, digit `3`, **lowercase `o`**. Lowercase is deliberate:
`T3O` reads as `T30`. Grep is the whole point, so the token has to be unambiguous and never a
homoglyph for a version number.

Per file type:

```ts
// T3o: register the board toolkit alongside the stock toolkits.
```

```tsx
{
  /* T3o: Board tab, next to Threads. */
}
```

```html
<!-- T3o: fork status and branch topology. -->
```

```sql
-- T3o: board card projection.
```

Then the whole fork surface is one command:

```bash
rg -n "T3o:"
```

### Keep seams one line

**Anything larger than a few lines does not go inline.** It goes in a T3o-owned module, and the seam
in the upstream file becomes a single delegating call.

```ts
// T3o: board RPC handlers register from the board module (t3o-04).
...(yield* boardRpcHandlers({ currentSession, boardSupervisor })),
```

Not:

```ts
// T3o: board commands
if (command.type === "board.moveCard") {
  // ...thirty lines of board logic in an upstream file...
}
```

The reasoning is mechanical, not aesthetic. A one-line append inside an array or an object literal
conflicts only when upstream edits that exact line; git resolves everything around it. A thirty-line
block sitting in the middle of a function upstream is actively developing conflicts on almost every
merge, and each conflict has to be _understood_ rather than re-applied.

Corollaries:

- **New files never conflict.** Reach for a new file before editing an existing one.
- **Prefer appending to editing.** Adding an entry to a list is cheaper than changing one.
- **Never reformat or reorder upstream code** while adding a seam. A drive-by import sort turns a
  one-line conflict into a whole-file one.
- **One seam, one reason.** If the marker comment needs an "and", it is probably two seams or it
  belongs in our module.

### Seam grammar (since `t3o-02a`)

A core seam may contain **only** one of these four shapes:

1. **A predicate delegation** — `if (input.resource._tag === "board-attachment") …`, placed
   before upstream's own handling so upstream never sees the board's input.
2. **A spread of a board-owned registry** — `...BOARD_RPCS,`, `...BOARD_RPC_SCOPES,` etc.,
   appended at a list/record tail. (Database migrations are the exception — see the note below;
   they are no longer a seam in `Migrations.ts`.)
3. **A single injected factory call** — `...(yield* boardRpcHandlers({ … }))`.
4. **A re-export** — `export * from "./board.ts"`.

> **The board has its own engine (`T3O-56`).** Board commands are decided, logged and published by
> `board/BoardEngine.ts` against `boards.board_events`, not by upstream's orchestration engine, so
> the decider, projector, engine, projection-pipeline and receipt seams are gone, and board events
> and commands are no longer members of `OrchestrationEvent` / `OrchestrationCommand`
> (`contracts/boardEvent.ts`, `BoardCommand` in `board.ts`). A seam that routes INTO upstream's
> command loop is no longer an option for new board work.

> **The board has its own client protocol (`T3O-57`).** Clients send board commands on
> `board.dispatchCommand` and hold the board through `board.subscribeBoard`: a `BoardShellSnapshot`
> (cards, labels, stages, card threads) stamped with the board log's sequence,
> then that log's deltas, resuming from the client's cursor like upstream's shell does
> (`board/boardSubscription.ts`, client `state/boardSubscription.ts`). The orchestration shell
> snapshot, its stream, `ClientOrchestrationCommand` and the client shell reducer carry nothing
> board-shaped. Card thread state (`threadState`, `awaitingInput`, `waitingOnBackground`) is
> derived on the client from the thread shells, so a thread changing needs no board delta.

> **Database migrations are a separate lineage, not a seam.** Board migrations were originally
> spread (`...BOARD_MIGRATIONS`) into upstream's `migrationEntries` and numbered from 900 to dodge
> id collisions. That is a trap: effect's `Migrator` advances a single high-water mark per ledger
> table and skips any id `<=` it, so once a `900` migration ran, every later upstream migration
> (all `< 900`) was silently skipped. Board migrations now live in their own directory
> (`apps/server/src/board/migrations/`, ids restart at **1**) and run against their own ledger
> table `t3o_sql_migrations` via `runBoardMigrations()`. The two lineages have independent
> high-water marks, so `Migrations.ts` is now pure upstream and no longer conflicts when upstream
> appends a migration. `layerSetup` in `persistence/Sqlite.ts` boots them in order:
> `initialiseBoardDatabase()` → `runMigrations()` (upstream) → `runBoardMigrations()` (board).
> `initialiseBoardDatabase()` (`board/migrations/index.ts`) attaches `boards.sqlite`, backs it up
> before the v2 upgrade, runs `reconcileLegacyBoardLedger()`, then relocates a pre-`t3o-26`
> layout's board tables and ledger out of `main`. It runs **before** upstream migrations —
> otherwise a database still pinned at the legacy `910` high-water mark would skip pending
> upstream migrations on its first boot. Reconciliation maps each recorded legacy `900+` id back
> to its new id, seeds exactly those into the board ledger (in `main`, beside the board tables, so
> relocation moves both together) as already-applied, then evicts the legacy rows: seeding only
> what actually ran leaves a partially-migrated database's pending migrations for the board
> Migrator, and not replaying applied migrations protects the one-time data backfill (007) from
> resurrecting user-removed seed labels. To add a board migration: drop `NNN_Name.ts` in
> `board/migrations/` and append it to `BOARD_MIGRATIONS` in that dir's `index.ts`.

Plus the frozen once-only edits recorded in the inventory. Everything else — registries, factories, type guards, reducers, SQL —
lives in board-owned files (`packages/contracts/src/board.ts`, `apps/server/src/board/*`,
`packages/client-runtime/src/state/board.ts`). The consequence, and the test of this grammar:
**adding a board command, event, projector, or migration touches zero upstream-owned files.**

### The `board.` prefix rule

- Every board command and event `type` starts with **`board.`**, and so does every board RPC
  method. `isBoardCommand` / `isBoardEvent` (`packages/contracts/src/board.ts`) key on it: the
  supervisor routes a command it dispatches to the board engine or upstream's by it.
- Board deltas keep their **`card-`**, **`label-`** and **`stage-`** kinds, but they ride the
  board's own stream (`T3O-57`), so nothing routes on those prefixes any more.

### Rules that ride alongside

- **Board migrations are a separate lineage in `board/migrations/`, numbered from `1`.** They run
  against their own ledger table `t3o_sql_migrations`, never sharing upstream's `effect_sql_migrations`
  high-water mark. See the migration note under [Seam grammar](#seam-grammar-since-t3o-02a) — sharing
  one ledger (the old `900_` scheme) silently skipped every lower-numbered upstream migration.
- **Workspace packages keep their `@t3tools/*` names.** They are `private: true` and resolved through
  `workspace:*`, so nothing is fetched from NPM and renaming would touch every import for zero gain.
- **Branding is a single seam.** `apps/web/src/branding.ts` (`APP_BASE_NAME`, `APP_DISPLAY_NAME`,
  `APP_STAGE_LABEL`) is the only place a product name belongs. Do not scatter naming elsewhere.
- **The board reads upstream's startup ORDER through `ServerActivation`, never by position.** The
  supervisor starts after v2's `orchestration-v2.recovery` phase (`T3O-59`), and its boot reconcile
  still waits on the `ServerActivation` boundary before reading any thread, because a thread read
  before recovery has settled shows a run the restart killed as active and a dead step reads alive
  (`supervisorReactor.ts`, t3o-10 D3). Keep the wait even though the start line now sits after
  recovery: our correctness must not be a property of upstream's phase ordering, which a sync can
  reshuffle with no test that could catch it.
- **Board code reaches heavy upstream services through ports in `board/ports/` (`T3O-45`).**
  Upstream service modules define the tag beside the implementation, so importing
  `ProjectSetupScriptRunner`, `TerminalManager` or `GitManager` for the tag alone loaded every
  provider driver, and every board test file paid seconds of import for it. A port is a narrow
  `Context.Service` with only the methods the board calls, typed from upstream through
  `import type`; its `*.live.ts` adapter is the one file that imports the upstream service, and
  `board/serverLayer.ts` provides it. A lint override in the root `vite.config.ts` enforces this.
  `src/board` tests also run as a non-isolated vitest project, one process sharing one module
  graph, so testkits must not keep module-level state between files. The trade is memory for CPU:
  the one long-lived worker peaks around 1.0–1.15 GB RSS (712 MB isolated) for about 8× less CPU,
  and its 2 GB heap cap is what keeps that bounded.

---

## Upstream sync runbook

Manual and on demand. **Run it when there is a reason to** — a fix you want, or before starting a
spec that touches a file upstream has been churning. Not on a calendar.

```bash
git fetch upstream

git checkout main
git merge --ff-only vX.Y.Z          # a release tag, not upstream/main — never force;
                                    # a failure means someone committed to the mirror

git checkout -b sync/upstream-vX.Y.Z t3o
git merge main
git checkout --ours -- .plans && git add .plans   # upstream deletes its own plans; we archive ours
```

Then, before pushing:

```bash
rg -n "T3o:"          # eyeball against the seam inventory below
git diff --name-status vPREV vNEXT -- .github/workflows/   # new CI needs a decision
```

New workflow files are the easiest thing in a sync to miss, because nothing fails when one starts
firing on every PR — see "Inherited workflows".

and run the normal checks for whatever the merge touched. Two things the root scripts hide
(learned on the `v0.0.38` sync):

- `vp run -r typecheck` stops early on this box (mobile is OOM-killed at the default concurrency
  and `t3`/desktop never run). Typecheck **per package**: `pnpm run typecheck` in every
  `packages/*` with a `typecheck` script (34 on `v0.1.15`, 33 on `v0.1.14`: contracts, shared, client-runtime,
  every `source-control-*`, `provider-*`, `issue-tracker-*` and `secret-provider-*`, the two
  `effect-*` clients, `ssh`, `tailscale`, and `audio-cpp`), then `apps/mobile` alone; `apps/server` (since `v0.1.13`), `apps/web` and `apps/desktop` have
  no script, so run `vp run --filter t3 typecheck`, `vp run --filter @t3tools/web typecheck`
  and `vp run --filter @t3tools/desktop typecheck`. (Since `v0.1.8` every one is
  `effect-tsgo tsrs --noEmit`, with Effect's rules as errors. Filter its output for `error TS` —
  the diagnostics it prints as `suggestion` are not failures.)
- `knip:check` (`node scripts/knip-check.ts`; the `v0.1.8` export check lives in that script, and
  there is no `knip:check:exports` script) needs more heap than the default on a tree this size:
  `NODE_OPTIONS=--max-old-space-size=16384`.
- A sync that touches a forge driver can stop counting a CLI login. Check that each deployed
  server still recognises its forges (Check again on a card) before calling the sync done.
- A whole-tree `vp lint` does not report the repo's own JS-plugin rules (`t3code/*`) for
  `apps/web/src/board`; `vp lint apps/web` does. Run both.

### Tests on a sync: the CI stage runs them

> **Do not run `scripts/t3o-ci.ts` or `vp run t3o:test-full` yourself during a sync.** The sync
> card's CI stage runs the full suite automatically once the card is reviewed (about 25–60
> minutes, holding one board slot). In the turn, run only targeted tests for the conflicts you
> resolved, plus the typechecks above.

- The CI step picks **tier: full** because the branch's `git merge main` brings in more than 50
  commits `t3o` lacks; `--full` or `T3O_CI_FULL=1` forces it. Before merging, check the card's CI
  tab says **tier: full**. If it says tier B, run `node scripts/t3o-ci.ts full --full` in the
  card's worktree by hand before merging. On tier full, `check:changed` runs with `--no-tests`
  and the suite steps run the server, web and package tests; changed `apps/desktop`,
  `apps/mobile` and `.github/scripts` tests are not run, so run those by hand if the sync
  touched them.
- A person's escape hatch: `node scripts/t3o-ci.ts full --full` (the full step alone), or
  `vp run t3o:test-full` (every suite but mobile, desktop and marketing; writes
  `.t3/test-full/summary.json`).
- The CI stage lives in the committed `t3o.json`. The board never reads it at run time: after
  editing it, re-import it via **Settings** → **Board** → the t3o project → **Import & export** →
  **Import…**. Remote workers that build t3o cards need `pnpm`, Node and, for a sync card,
  Playwright Chromium on the server's `PATH`; a cold pnpm store makes `install` take minutes.
- A nightly scheduled task ("Nightly t3o full test run", 03:00 server time) runs
  `t3o:test-full` on a fresh `origin/t3o` worktree. Failures go to one live card labelled
  `nightly-red` ("Trunk red on t3o", or "Flaky tests on t3o" when a rerun passes), which it arms
  for auto-plan and auto-build, never auto-merge. A run more than 10 minutes late (the machine slept) is skipped as
  missed.

Land the sync with a **merge commit, never a squash**: squashing a 1,500-file upstream merge
destroys the ancestry the next `git merge main` relies on.

**Set the sync card's merge strategy to Merge commit** before anything merges it: the card's **⋮**
menu → **Merge strategy** → **Merge commit**, or `board_update_card` with `mergeStrategy: "merge"`.
The header then shows a **Merge commit** pill. Keep the card's auto-merge **off** until the override
is set. Without it the card follows the board default, which is squash, and both the Merge button
and auto-merge would squash the sync. The repository has to allow merge commits; if it does not,
the forge refuses and the card says so.

After the PR merges, push the mirror and its tag to `origin`, the fork's own mirror (never to
`upstream`, which is pull-only), and check the ancestry:

```bash
git push origin main vX.Y.Z                         # the fast-forwarded mirror and its tag
git fetch origin && git merge-base --is-ancestor vX.Y.Z origin/t3o && echo ok  # must print ok
```

The mirror push is safe before the PR merges too, since it only fast-forwards `origin/main`. But
GitHub runs `push` workflows from the pushed commit's own YAML, so a workflow upstream added
(`mobile-dev-client.yml` on `v0.1.9`) fires on that push. Cancel the run, and disable the workflow
then: having run, it is listed.

Landing by hand (`gh pr merge --merge`, or `git checkout t3o && git merge --no-ff
sync/upstream-vX.Y.Z && git push`) still works when the sync has no card or the override is
unavailable; run the same ancestry check afterwards. The board default stays squash on purpose:
every other card relies on squash merges being clean, so the protection is the per-card override,
not a repository setting.

### If a sync was squashed anyway

It has happened three times. PR #57 landed the `v0.0.38` sync as a squash (`5698920b4`, one parent). The
tree was right and the ancestry was gone, so `git merge-base t3o v0.0.42` resolved to a commit a
month older than `v0.0.38` and the next merge produced **891** conflicted files instead of 50. PR
#110 then squashed the `v0.0.42` sync the same way (`6268e74c4`), and `T3O-54` grafted it back;
PR #199 squashed `v0.1.3` (`35087a3b8`), and `T3O-79` grafted that. The
alarm is `git merge-base --is-ancestor <last-synced-tag> t3o` returning false.

The repair is a graft — a merge that changes no file and records the missing parent:

```bash
git merge -s ours vX.Y.Z      # the tag the squashed sync brought in
git diff HEAD~1 HEAD          # must be empty; if it is not, stop
```

It is truthful rather than a trick: `t3o`'s tree really does contain that tag, the squash only threw
away the pointer. Say so in the commit message, because a `-s ours` merge is otherwise unreadable in
history. Do it as the first commit of the next sync branch, not on `t3o` directly.

### If `--ff-only` fails

Do **not** reach for `--force` or `-X ours`. The failure is the alarm working. Someone committed to
`main`, and the fix is to move that commit onto `t3o` and reset the mirror:

```bash
git log --oneline upstream/main..main   # what should not be there
```

Cherry-pick anything worth keeping onto `t3o`, then hard-reset `main` to `upstream/main`.

### Sanity check, any time

```bash
git fetch upstream
git log upstream/main..main   # must be empty
```

### After a merge

Record what it cost — how many files conflicted, which seams needed re-applying, how long it took.
The central bet of this fork is that ~20 mechanical seams stay cheap, and the only evidence that
settles it is a few merges done by hand. `t3o-02` is the first place that gets written down.

### Merge log

| Date       | Upstream delta                                                                                                                                          | Conflicts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Time                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-08-09 | 20 commits, 101 files, ~9.2k insertions (`main` ff'd to `05eb05118`)                                                                                    | **1 file**: `apps/server/src/persistence/Migrations.ts` — two hunks, both "upstream appended `039` where we appended `900`" at the list tails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Kept both lines, upstream's first. No seam needed re-applying; all 38 markers survived intact (verified with `rg "T3o:"` against the inventory).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Merge + resolution ≈ 1 minute; full verification (install, typechecks for contracts/client-runtime/server/web, walking-skeleton + engine + pipeline tests, all green) ≈ 4 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-08-09 | 4 commits, 68 files, ~1.6k insertions (`main` ff'd to `1a003e383`), run against the `t3o-02a` generalised seams                                         | **1 file**: `apps/server/src/persistence/Migrations.ts` — two hunks, both "upstream appended `039`/`040` where we spread `...BOARD_MIGRATIONS`" at the list tails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Kept both, upstream first. Every other seamed file — including four the delta churned directly (`decider.ts`, `projector.ts`, `ProjectionPipeline.ts`, `ProjectionSnapshotQuery.ts`, `orchestration.ts`, `ws.ts`) — auto-merged through the new predicate/spread seams. All 38 markers survived (`rg "T3o:"` row-for-row against the inventory).                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Merge + resolution ≈ 1 minute; verification (install, 4 typechecks, walking-skeleton + engine + pipeline + snapshot-query + projector + event-store + reducer + contracts suites, all green) ≈ 3 minutes.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2026-09-02 | 595 commits, 1,591 files (`main` ff'd to tag `v0.0.38`, `c0995d2ea`); spec `t3o-31`                                                                     | **18 files, 27 hunks** + 32 `.plans` rename/delete. 11 were inventoried seams that moved with upstream churn (`ws.ts` dispatch body rewritten around the t3o-18 actor stamp; the t3o-05 tabs moved into upstream's new `WorkspacePageHeader`; three import seams; `index.css`; `orchestration.ts`/`rpc.ts`/`settings.ts`). 7 were **unmarked** fork edits (`serverSettings.ts`, `GitHubCli.ts`, `AppSidebarLayout.tsx`, `ChatComposer.tsx`, `server.ts` layer substitution, `contracts/orchestration.ts` `RuntimeMode` move, `settingsSearch.test.ts`). `routeTree.gen.ts` regenerated.                                                                                                                                    | Every conflict resolved as upstream's code with the seam re-inserted; the unmarked hunks got markers on the way through. After the merge: 3 type errors (`planModeEnabled` on the board model row, a widened PR-cache key, an upstream-new integration test that drives the startup seam), 2 test failures (upstream tests now enumerate `ORCHESTRATION_PROJECTOR_NAMES` against the split `projection_state`; a settings-search substring), and 61 errors from upstream's new `no-native-title-tooltip` rule, fixed with a board-owned `BoardHint`. Ten pre-existing fork type errors were cleared first so the merge's own breakage was attributable.                                                                                                                                                                      | Trial merge + measurement ≈ 2 h; real merge + resolution ≈ 20 min; fixes ≈ 1 h; verification (per-package typecheck, 5 test suites: 3,539 server / 3,280 web / 633 / 446 / 379, lint, two headless boots against copies of real databases) ≈ 40 min.                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-09-20 | 1,051 commits, 14,650 files — 11,726 of them `.repos/` vendored references that merge silently, ~2,900 real (tag `v0.0.42`, `719a76ca1`); card `T3O-46` | **50 files, ≈120 hunks** after the ancestry graft; **891 files** before it (the `v0.0.38` sync had been squash-merged — see "If a sync was squashed anyway"). 3 needed thought (`ws.ts` shell coalescing, `OrchestrationEventStore.ts` paging, the composer pair), 3 were the MCP capability union, 3 + 13 registration files were Forgejo, 4 docs, 2 regenerated (`routeTree.gen.ts`, `pnpm-lock.yaml`), the rest keep-both.                                                                                                                                                                                                                                                                                              | Forgejo resolved wholly to upstream's `fj`/`tea` implementation, with the board's two merge seams re-attached from a fork-owned `forgejoMerge.ts`. Everything else: upstream's code with the seam re-inserted. After the merge: `Schema.TaggedErrorClass` → `TaggedError` (5 fork files), `NodeSqliteClient` moved to `@t3tools/shared` (6 board tests), `ProjectionStateRepository` gained `upsertMany`, `thread.auto-settle` gained `settledAt`, thread shells gained `pullRequests` (3 fixtures), and four web helpers the board used were replaced upstream (`useAssetUrl`, `openPullRequestLink`, `createDebouncedStorage`, a router search reducer). 3 upstream tests needed a marked fork expectation. Lint: 2 `Array#toSorted` hits from the one new rule (`no-hermes-unsupported-array-methods`), 1 unused disable. | Merge + resolution ≈ 1 h 15 min; type/test/lint fixes ≈ 50 min; Forgejo seams + tests ≈ 25 min; verification (7 per-package typechecks, 952 board + 1,742 + 1,932 server / 3,172 packages / 5,493 web tests, both lint passes, the boot-time database sequence twice against copies of real data) ≈ 30 min.                                                                                                                                                                                                                                                                                                                                |
| 2026-10-20 | 551 commits, 1,996 files outside `.repos/` (tag `v0.0.45`, `6c8fed35d`, the last orchestration-v1 release); card `T3O-54`                               | **24 files** (23 content, 1 modify/delete) after re-grafting `v0.0.42`, which PR #110 had squashed. 4 needed thought (`serviceProtocol.ts`, `GitHubPullRequestCli.ts`, `GitHubCli.ts` + `GitHubSourceControlProvider.ts`, `GitManager.ts`); 2 keep-both test files; 1 regenerated (`pnpm-lock.yaml`); the rest upstream's code with the seam re-inserted.                                                                                                                                                                                                                                                                                                                                                                  | Mobile `threadPresentation.ts` deletion accepted (the surviving v2 list already had the fork palette). After the merge: 2 server API removals (`NodeSqliteClient.layerMemory`, `minLastAppliedSequence`), 6 web type errors from upstream dropping `viewportClassName`/`inputClassName`/`SheetPanel`, the new `monogram` icon kind and `speedIcon`; 3 upstream tests caught the board snapshot wrapper dropping `unsettledOnly`; 2 provider tests moved to the batched head lookup. Lint: ~600 findings from upstream's design-token rules, almost all in board UI (see decisions). 1 pre-existing test failure (`t3ProjectFile.test.ts`, from #175) cleared.                                                                                                                                                                | Merge + resolution ≈ 1 h; fixes ≈ 45 min; verification (7 per-package typechecks; 3,491 server / 1,553 web / 3,616 package / 245 mobile tests; both lint passes; the boot-time database sequence twice against copies of real data) ≈ 50 min.                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-10-20 | 1,051 commits to tag `v0.1.0` (`81493efb7`, the first orchestration-v2 release); card `T3O-59`                                                          | **52 files** (39 content, 13 modify/delete). The deletions were all v1 or gh-CLI files carrying seams; the content conflicts were the usual registries plus `ChatView.tsx`, `server.ts`, `serverRuntimeStartup.ts`, `ws.ts`, `serviceLauncher.ts` and the GitHub API rewrite.                                                                                                                                                                                                                                                                                                                                                                                                                                              | Deletions taken; seams re-applied at their new homes (see decisions). The real work was the port: `ThreadGatewayV2`, the board server layer, MCP and RPC re-declarations, the v2 board test stack, usage limits on v2's failure class.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | One long session: merge ≈ 1 h; port, tests and boot checks the rest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-10-27 | 2,264 commits to tag `v0.1.3` (`d2c440312`); card `T3O-74`                                                                                              | **70 files** (67 content, 3 modify/delete: `GitHubApi.ts`, `settings.connections.tsx`, the MCP worktree `registration.test.ts`). The GitHub package rewrite and the settings modal needed thought; desktop and server tests were mostly upstream's test cull meeting marked fork expectations; `routeTree.gen.ts` and `pnpm-lock.yaml` regenerated.                                                                                                                                                                                                                                                                                                                                                                        | Upstream's code with seams re-seated (see decisions). After the merge: board migration 031 failed on a fresh database (upstream 063 drops `projection_state`), fixed with a test; ~2,200 lint findings and ~170 Effect diagnostics in fork code from new upstream rules, deferred by override to `T3O-67`; a dozen web/server type errors from removed helpers; 2 board tests (bare-repo guard, sweep timing) and 2 background-wait tests following upstream #24610.                                                                                                                                                                                                                                                                                                                                                         | One session. Verification: 7 package typechecks, both lint passes, 2,816 server / 1,055 web board / 3,700 package / 153 desktop tests, the boot-time database sequence twice against `VACUUM INTO` copies of real data (upstream 62 → 69, board 45 → 50, second boot ran nothing).                                                                                                                                                                                                                                                                                                                                                         |
| 2026-11-02 | 807 commits, 2,861 files outside `.repos/` to tag `v0.1.6` (`2359643cf`); card `T3O-79`                                                                 | **16 files** after re-grafting `v0.1.3`, which PR #199 had squashed (the graft diff was empty). 3 needed thought (`GitHubRequestPolicy.ts`'s gitenv seam against upstream's GitHub app sign-in, `ChatView.tsx`'s embedded chrome beside upstream's side-chat `embedded`, `McpHttpServer.ts`'s new `layerTools`); the rest were import or registry keep-both, two removed `subscribeBackgroundPolicy` rows, and `thread-sidebar.md`.                                                                                                                                                                                                                                                                                        | Upstream's code with seams re-seated (see decisions). After the merge: 13 web and 6 server type errors from removed upstream exports and parameters (fixed in fork files or with marked re-exports); 25 `no-unreasoned-state-sync` findings in board UI, deferred by override to `T3O-67`; 2 test harnesses gained upstream's new services; the agent-context budget re-measured.                                                                                                                                                                                                                                                                                                                                                                                                                                            | One session. Verification: 8 package typechecks (contracts, shared, client-runtime, web, server, desktop, mobile, source-control-github), both lint passes, 2,162 server (board, MCP, settings, auth, assets, cloud) / 1,580 client-runtime / 1,180 shared / 532 contracts / 369 GitHub / 951 desktop / 1,296 web tests, the boot-time database sequence twice against `VACUUM INTO` copies of real data (upstream 62 → 76, board 45 → 50, second boot ran nothing). No web pass: the host's AppArmor blocks T3's browser sandbox.                                                                                                         |
| 2026-11-10 | 1,169 commits, 3,235 files outside `.repos/` to tag `v0.1.8` (`bf469bb19`); card `T3O-62`                                                               | **22 files**, no graft needed (`v0.1.6` was still an ancestor). 6 needed thought (`McpHttpServer.ts`'s transport now taking the tools layer, `GitHubPullRequestApi.ts`'s core read rebuilt around `readRequestedReviewers`, `welcome.tsx`'s single Welcome page, `VcsProcess.ts`'s `LANGUAGE: "C"`, the desktop WM class, `tsconfig.base.json`'s Effect config moving to `tsconfig.effect.json`); the rest were keep-both (`runOnWorktreeRemove` beside `stopOnSettle` in six files, `t3oProjectTokens` beside `starRepository`) or registries; `routeTree.gen.ts` and `pnpm-lock.yaml` regenerated.                                                                                                                       | Upstream's code with seams re-seated (see decisions). After the merge: ~1,600 server type errors that were almost all one cause, effect's `Crypto` module replaced by `effect/crypto` (`SecureRandom`, `Digest`) and no longer in `NodeServices` (23 fork files, 30 test layers gained `NodeCrypto`); 48 more server and 6 web errors and Effect-rule findings, all fixed (no new overrides); 124 unused fork exports from upstream's new knip export check; 3 lint findings; 1 test following upstream's hashed worktree folders.                                                                                                                                                                                                                                                                                           | One session. Verification: 10 package typechecks (contracts, shared, client-runtime, source-control-core, source-control-github, server, web, desktop, mobile), both lint passes, both knip checks, 3,046 server (board, MCP, auth, settings, VCS) / 1,186 web (board, settings, routes, project scripts) / 1,925 client-runtime / 1,541 shared / 711 contracts / 402 GitHub / 57 source-control-core / 1,051 desktop tests, the boot-time database sequence twice against `VACUUM INTO` copies of real data (upstream 76 → 80, board steady at 61, 4,226 threads and 384 cards read back, second boot ran nothing).                       |
| 2026-11-15 | 198 commits, 765 files outside `.repos/` to tag `v0.1.9` (`24e77473e`); card `T3O-102`                                                                  | **6 files**, no graft needed (`v0.1.8` was still an ancestor). 1 needed thought (`serviceLauncher.ts`: upstream's new online backup, which copies the primary database while the server runs); `ProjectionStore.ts` was one import beside the board filter; `package.json` and the badge browser test keep-both; `agentContextBudget.json` re-measured; `routeTree.gen.ts` regenerated.                                                                                                                                                                                                                                                                                                                                    | Upstream's code with seams re-seated (see decisions). After the merge: no type errors, no new lint findings, no knip findings; one test (upstream's online-backup test) moved to the fork's per-database backup names and gained a `boards.sqlite`; the budget re-measured (+82 bytes, as before).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | One session. Verification: 10 package typechecks (contracts, shared, client-runtime, source-control-core, source-control-github, server, web, desktop, mobile), both lint passes (only the 56 findings `t3o` already had), both knip checks, board / launcher / ProjectionStore / migration / MCP server tests and the badge browser test, the boot-time database sequence twice against `VACUUM INTO` copies of real data (upstream 80 → 81, board steady at 75, 1,870 threads and 460 cards read back, second boot ran nothing).                                                                                                         |
| 2026-11-22 | 2,567 commits, 4,500 files to tag `v0.1.11` (`59651c176`); card `T3O-133`                                                                               | **58 files**, no graft needed (`v0.1.9` was still an ancestor). Needed thought: `Sqlite.ts`/`nodeSqliteClient.ts` (upstream's writer worker and owner-locked CLI migrations), `serviceProtocol.ts` (upstream reached protocol 4), `storageCleanup.ts` (detached-worktree removal), `appInit.tsx` (upstream's window title against the board's tab identity), the settings nav rewrite, and upstream's new `pull_request_merge` tool.                                                                                                                                                                                                                                                                                       | Upstream's code with seams re-seated (see decisions). After the merge: 20 server and 26 web type errors from moved upstream APIs (intake sender, settings search, clipboard targets, the interruptible upload cycle, a new merge method, MCP registration rules), all fixed in board files; 5 new lint findings, fixed; 3 upstream tests moved to the fork's backup names and desktop id; the budget re-measured (+82 bytes, as before).                                                                                                                                                                                                                                                                                                                                                                                     | One session. Verification: per-package typechecks (contracts, shared, client-runtime, source-control-core, source-control-github, server, web, desktop, mobile), both lint passes (only the 56 findings `t3o` already had), knip, `i18n:check`, the board project (2,731 tests), and targeted server, web, package, desktop and script tests.                                                                                                                                                                                                                                                                                              |
| 2026-11-26 | 1,493 commits to tag `v0.1.13` (`bc0f04da9`), covering 0.1.12 and 0.1.13; card `T3O-144`                                                                | **36 files** (34 content, 2 modify/delete: `docs/operations/development.md`, `docs/internals/server-updates.md`), no graft. Needed thought: `AGENTS.md` (rewritten upstream), `ws.ts` worktree removal around task folders, `GitManager.ts` (`askedForge` inside upstream's new lookup memo), `Sidebar.tsx` (the `T3O-78` Settled notice re-seated into the rewritten list), `McpHttpServer.ts` (milestone events). The rest keep-both or registries; `routeTree.gen.ts` regenerated; `pnpm-lock.yaml` unchanged.                                                                                                                                                                                                          | Upstream's code with seams re-seated (see decisions). After the merge: 3 type errors (the board RPCs pushing `ws.ts`'s handler group past the instantiation limit, fixed with a third group; the settings nav reading upstream's `settingsNavGroups()`). No new lint or knip findings. Markers: 507 across 180 upstream-owned files, from 504 across 179.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | One session. Verification: 10 package typechecks (contracts, shared, client-runtime, source-control-github, source-control-core, provider-acp, server, web, desktop, mobile), both lint passes (only `BoardUsagePopovers.tsx`'s 54 findings `t3o` already had), knip, i18n; 2,831 board / 857 resolved-conflict server / 82 web board and conflict / 73 fork desktop tests (one `DesktopLinuxUrlHandler` failure `t3o` already had), the changed `.github/scripts` and `dev-runner` tests, and one real-client pass on a fresh database (both migration lineages ran; Board full-bleed; Workflows route opens).                            |
| 2026-12-07 | 2,681 commits, 4,198 files outside `.repos/` and tests to tag `v0.1.14` (`c0eed7328`); card `T3O-152`                                                   | **60 files** (58 content, 2 modify/delete: `DesktopPreReadyFileSystem.test.ts`, `appearanceFonts.browser.test.ts`), no graft. 41 were tests: upstream's cull (#49319, ~21k tests) deleted blocks holding fork tests or fork expectations. Needed thought: `ClaudeAdapterV2.ts` (upstream #44311 does what `T3O-90` did), `ClaudeDriver.ts` (the `T3O-140` fallback behind upstream's new usage-access gate), `Sidebar.tsx` (the `T3O-78` card filter fed into upstream's shared `deriveThreadListShelves`), `ScheduledTaskService.ts` (the lazy `threadRun` around upstream's workspace-strategy launch), `CodexAdapterV2.ts`, `McpHttpServer.ts`. `routeTree.gen.ts` regenerated (no change); `pnpm-lock.yaml` unchanged. | Upstream's code with seams re-seated (see decisions). After the merge: 21 type errors (the thread status helper moved to `client-runtime/state/thread-status`, per-environment search scopes, lazy runtime-mode labels, the layout's dropped `pathname`, test imports the cull removed); 4 lint findings from the resolution; one real fix (a card worktree's skipped settle script now leaves upstream's new durable queue); test expectations for upstream's snooze, rename and ledger changes. No knip or i18n findings. Markers: 508 across 181 upstream-owned files, from 513 across 184.                                                                                                                                                                                                                               | One session. Verification: 33 package typechecks plus server, web, desktop and mobile; both lint passes (only `BoardUsagePopovers.tsx`'s 54 findings `t3o` already had); knip; i18n; 2,891 board / 1,523 resolved-conflict server / 283 web / 369 package / 35 desktop / 68 script tests (no `.github/scripts` test touches fork code); the boot-time sequence twice against a `VACUUM INTO` copy of a worker's real `statev2.sqlite` (upstream 119 → 130, board steady at 87, 1,151 threads, second boot ran nothing; the worker holds no cards); one real-client pass on a fresh database (Board full-bleed, Threads, Settings → Board). |
| 2026-12-10 | 523 commits, 3,136 files outside `.repos/` to tag `v0.1.15` (`4a68c84103`); card `T3O-26`                                                               | **14 files**, no graft (`v0.1.14` was still an ancestor). Needed thought: `serviceLauncher.ts` (per-database backup names beside the crash scenario), `orchestrationV2.ts` (the board filter inside the compact page), `SourceControlProviderRegistry.ts` (`refreshRemotes` on `makeRegistry`), `check-changed.ts` (the `--no-tests` cache beside compact/format), `protocol.ts` (take upstream `preferProcessExit`), `agentContextBudget.json` (remeasured). The rest keep-both. `pnpm-lock.yaml` unchanged.                                                                                                                                                                                                              | Upstream's code with seams re-seated (see decisions). After the merge: the board client failed typecheck because `subscribeDynamic` was private; project tokens still used the removed driver list; the wire benchmark did not provide the board services `Ws.layer` now requires. Markers: 506 across 179 tag-shared files, from 503 across 179.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | One session. Verification: 34 package typechecks plus server, web, desktop and mobile (no `error TS`; Effect `suggestion`s ignored); both lint passes still report only `BoardUsagePopovers.tsx`'s 54 errors, and that file is unchanged from trunk; knip clean; i18n clean; 211 conflict tests; desktop 647 passed and 5 skipped, with one libsecret suite failing because `pkg-config` is not installed; 2,262 mobile tests; both `.github/scripts` tests; two boots of a `VACUUM INTO` copy of this machine's live home (upstream ledger 76 → 133, board 61 → 87, 1,161 threads and 260 cards, second boot unchanged).                  |

Notes from the first run: the merge was executed against a scratch branch carrying the full `t3o-02`
seam set (a merge against bare `t3o` would not have exercised the seams). Every other seamed file —
including the two heaviest (`orchestration.ts`, `ProjectionPipeline.ts`) — auto-merged cleanly
through real upstream churn. The one conflict was the migration registry, which is a _predictable_
conflict site: upstream appends `NNN` at the same tail where we append `9xx`, and the resolution is
always "keep both, upstream first". `routeTree.gen.ts` also auto-merged; had it conflicted, the
resolution is regenerate, not hand-merge.

### Decisions recorded on the `v0.0.38` sync (`t3o-31`)

- **`.plans/` stays tracked.** Upstream now gitignores `.plans/` and its `AGENTS.md` forbids
  committed plans. The fork re-includes the directory (`!.plans/`, marked) directly beneath
  upstream's line and the `AGENTS.md` fork block says why. Resolve future `.plans` conflicts with
  `--ours`.
- **Upstream's `ThreadSettlementReactor` is accepted without a seam.** It auto-settles threads
  whose PR merged/closed or that idled past `sidebarAutoSettleAfterDays`. Audit: the decider treats
  settling a settled thread as a silent no-op; the board's three `thread.settle` dispatches go
  through its swallow-on-reject helper; auto-settle candidates exclude any thread with a live
  session, a pending request or a queued turn, so no in-flight step can be settled; and nothing in
  `board/` reads settlement state. The one observable effect is that an idle card thread's
  provider session may be stopped after three days, which a later turn restarts. Revisit if the
  board ever keys step liveness off settlement.
- **Upstream tests that enumerate `ORCHESTRATION_PROJECTOR_NAMES`** see the board names the fork
  spreads in and, since `t3o-26`, hit the split `projection_state`. Policy: a marked test-side fix
  each time (`isBoardProjectorName` routes seeding/assertions to `boards.projection_state`), not a
  registry restructure.
- **Launcher protocol.** The fork no longer carries its own `SERVICE_LAUNCHER_PROTOCOL`: since
  `v0.1.11` it takes upstream's number as-is, because T3o runs `dist/bin.mjs serve` from
  `install-t3o-service` and never under upstream's launcher (see the `v0.1.11` decisions).
- **`migrate-dev-db`** (new upstream script) rebuilds and migrates `state.sqlite` only. It neither
  copies nor migrates `boards.sqlite`. Follow-up, not blocking.
- **Adopted in `T3O-47`:** upstream's `apps/server/src/pullRequest/` module. See the decisions
  recorded on that card below.

### Decisions recorded on the `v0.0.42` sync (`T3O-46`)

- **The squash incident and the graft.** The `v0.0.38` sync was squash-merged (PR #57), which cost
  this sync 891 conflicts until a `git merge -s ours v0.0.38` graft restored the ancestry (50
  after). The graft is the first commit of the sync; the runbook above now carries both the
  never-squash landing rule and the repair.
- **Forgejo: upstream's implementation, not ours.** Upstream shipped Forgejo/Gitea support
  (`fj` + `tea`, `6fd68f5c3`) at the same file paths as the fork's `fgj`-based `t3o-28`, and its new
  `pullRequest/ForgejoPullRequestProvider.ts` imports symbols only its own `ForgejoCli.ts` exports.
  The fork's 15 Forgejo files and all 26 registration markers are retired. What the board still
  needed — `mergeChangeRequest` and the `changeRequestMergeState` refusal probe, neither of which
  upstream's `sourceControl` provider has — lived in fork-owned `sourceControl/forgejoMerge.ts` +
  `forgejoMergeState.ts`, hung off the provider by one spread, until `T3O-47` retired both by
  moving the board onto upstream's `pullRequest/ForgejoPullRequestProvider.ts`.
  **`ForgejoCli.ts` and `ForgejoSourceControlProvider.ts` now carry no fork edit at all.**
  Operational consequence: since `v0.1.13` (`411e49bd3f`) a Forgejo or Gitea server must be signed
  in with `fj` or `gt` 2.0+. `tea` and `fgj` logins don't count, so every Forgejo server needed a
  fresh login, and an SSH host that differs from the web host needs that login's alias. Without
  one the host is unrecognised and the board reports a failed lookup (`T3O-148`).
- **Upstream's `pullRequest/` module was not adopted on this sync** — deferred to card `T3O-47`. A
  250-line architectural move inside a 50-file merge would have made any auto-merge regression
  ambiguous between the two.
- **The `ws.ts` shell-coalescing seam and the per-database cursor batches are gone (`T3O-56`).**
  Both existed because board events rode upstream's event stream and projection pipeline. Board
  deltas now come from the board engine and the board's tail of upstream's log, on the board's own
  `board.subscribeBoard` stream (`T3O-57`), so `ws.ts` coalesces exactly as upstream does and the
  pipeline commits upstream's cursors with upstream's own repository.
- **A pinned GitHub credential outranks `gitenv`.** Upstream's `PinnedGitHubCredential` sets
  `GH_TOKEN` on the calls it verifies; `VcsProcess` now applies the per-project token only when the
  caller did not set one.
- **`GitHubRequestPolicy.credential` must still consult gitenv (`T3O-67`).** Upstream resolves the
  API transport's token per host (`GitHubRequestPolicy.ts`, which replaced `GitHubApi.ts` in
  `v0.1.3`), so a sync that rewrites `credential`, the providers' returned objects or
  `GitHubGraphQlClient.batchKey` can silently drop the seams. Board merges then run as the ambient
  account and GitHub refuses them. After every sync, check that `credential` calls
  `t3oGitenvCredential` after the pinned check, that `batchKey` includes `t3oGitenvBatchKey`, and
  that both GitHub providers return through `t3oWithGitenvProject`. `t3oGitenvCredential.test.ts`
  fails if the first goes.
- **The board's model-row menu is its own component.** Upstream extracted `runtimeModeConfig` and
  rebuilt `CompactComposerControlsMenu` around composer-only plumbing, so the fork's
  `AccessLevelPicker` is deleted and the `t3o-27` menu reuse moved to fork-owned
  `settings/BoardModelControlsMenu.tsx`. `ChatComposer.tsx` and `CompactComposerControlsMenu.tsx`
  are upstream's again, bar one marked `attention` variant.
- **`docs/internals/scripts.md` was deleted upstream**; accepted. Its one fork section (the
  fork-owned `scripts/kill-dev.ts`) moved to `docs/t3o/dev-ports.md`.
- **Headless boots were narrowed on purpose.** A full server on a copy of live board data starts a
  second supervisor with real credentials, which could spawn agents or merge real pull requests.
  The check run instead is the boot-time database sequence itself (`makeSqlitePersistenceLive`:
  attach, upstream migrations, board migrations) plus a decode of the shell and command read
  models, twice, against `VACUUM INTO` copies: upstream ledger 43 → 52, board ledger steady at 43,
  both integrity checks `ok`, 866 threads and 111 cards read back. A supervisor kill-switch for
  sandboxes would let the next sync boot for real.

### Decisions recorded on adopting `pullRequest/` (`T3O-47`)

The board's merge path was hand-rolled through `SourceControlProvider` because, when `t3o-16` was
written, upstream had nothing that merged a pull request. `v0.0.38` shipped
`apps/server/src/pullRequest/` — a whole provider layer with `runAction`, a mergeability model,
viewer permissions and per-host capabilities — and made every line of it redundant.
`BoardPullRequestGateway` now delegates all three of its methods to upstream services and the
fork owns no forge-merge code below it.

| Board operation | Was                                                                                                                                             | Is                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `find`          | fork's `GitManager.findBranchPullRequest`                                                                                                       | upstream's `GitManager.branchPullRequest`, after `invalidateStatus` on a forced lookup |
| `merge`         | `GitManager.mergeBranchPullRequest` → `SourceControlProvider.mergeChangeRequest` → five provider implementations → `GitHubCli.mergePullRequest` | `PullRequestService.runAction({ action: "merge", mergeMethod })`                       |
| `mergeState`    | `changeRequestMergeState` → `gitHubMergeState.ts` / `forgejoMergeState.ts`                                                                      | `PullRequestService.detail` → fork-owned `board/boardMergeState.ts`                    |

- **The board merges on every host upstream supports now.** The fork had implemented merging for
  GitHub and Forgejo and stubbed the rest out with "supported for GitHub only". Upstream's
  providers cover GitLab, Bitbucket and Azure DevOps as well, so those stubs are gone rather than
  reimplemented, and `runAction` refuses a strategy the host does not offer instead of silently
  merging with the host's default.
- **A pull request is addressed by project, not by checkout.** `PullRequestRef` wants
  `{ projectId, repository }` where the fork's path passed a `cwd`. The gateway resolves
  `repository` with `sourceControlRepositorySelector(project.repositoryIdentity)` — the same
  expression `PullRequestService.listWorkspaceProjects` uses on its own side, so the two can never
  disagree about what a project's repository is. Nothing is persisted on the card and no migration
  was needed.
- **The forge's verbatim refusal is gone, deliberately.** `VcsProcessExitError` drops a
  subprocess's stderr on purpose (it can carry credentialed URLs), so a refused `gh pr merge`
  through upstream's path reports "Process exited with a non-zero status." The fork's
  `allowNonZeroExit` + `GitHubPullRequestMergeRefusedError` existed only to keep that text. The
  board now asks the host WHY instead: one `detail` read after a refusal, mapped to a merge state,
  which decides the conflict route AND writes the card's sentence. That is what `T3O-38`'s own doc
  comment always said the decision should key on — `isMergeConflictRefusal`'s prose matching is
  retired with it.
- **"Blocked with everything green" is now read by elimination.** GitHub's `mergeStateStatus`
  is not in upstream's detail, and its `mergeability` speaks only about conflicts. But the probe
  runs only after a refusal, so a pull request the host reports as mergeable, green, ready and up
  to date, that it nonetheless refused, was refused for a reason it does not report: an approval, a
  protection rule, an unresolved conversation. All need a person, so that is `approval-required`.
  Guarded on a definite `baseComparison: "up-to-date"` — every host but GitHub reports no
  comparison, and a branch that is merely behind must stay soft.
- **…which is only sound when the HOST is the one that refused.** Upstream refuses several things
  itself, before any host is asked: a merge strategy or an action outside
  `capabilities.mergeMethods` / `capabilities.actions`, a permission the viewer lacks. A missing
  CLI, a missing credential and a rate limit stop the request as well. Each carries a sentence that
  names the fix, and each would leave the elimination above reading a pull request that was never
  the problem — a squash-disabled repository would park every card as "needs an approval". So the
  gateway tags a refused merge with `BoardPullRequestRefusal`: `host` is the only one worth a probe,
  `blocked` stops the ladder on the spot with upstream's own words (the same bucket as a closed
  pull request, D8), and `unavailable` shows those words and keeps climbing. `PullRequestService`
  buckets both its own pre-flight refusals and the host's into `PullRequestOperationError`, so the
  three are told apart by its `cause`: a `PullRequestProviderError` is the host's answer, its
  absence is upstream's own. A viewer-permissions LOOKUP that fails is indistinguishable from the
  host's "no" at this seam and is still probed — the residual, and the narrow one.
- **One optional field is the whole price.** The ladder resets on a new head sha (`T3O-38`, D9) and
  upstream's `PullRequestDetail` carries none, although GitHub's provider already reads
  `headRefOid` and spreads it. Three one-line `T3o:` markers carry it through
  (`contracts/pullRequest.ts`, `PullRequestProvider.ts`, `PullRequestService.ts`); everything else
  in this card is deletion.
- **The probe invalidates before it reads.** `runActionAndInvalidate` bumps the detail cache's
  epoch only after a SUCCESSFUL action, so a refusal would otherwise be explained by a detail read
  up to fifteen seconds before the merge was attempted. The gateway calls `invalidate({ reference })`
  and reads with `allowStale: false`.
- **`BoardGitLayerLive` is retired.** The gateway needs `PullRequestService` as well as
  `GitManager`, and both already sit in `RuntimeCoreDependenciesLive`. One inserted
  `Layer.provideMerge(BoardPullRequestGatewayLive)` above them replaces the substitution, and
  `server.ts` gets upstream's `Layer.provideMerge(GitLayerLive)` line back. The pipe was at
  thirteen arguments, not the twenty the old comment feared.

Measured: **196 → 178 markers** across upstream-owned files, and 96 → 91 upstream-owned files
differing from `v0.0.42` at all. Four files became pure upstream again
(`contracts/sourceControl.ts`, `SourceControlProvider.ts`, `ForgejoSourceControlProvider.ts`,
`SourceControlProviderRegistry.ts`), as did the three non-GitHub provider stubs and
`SourceControlRepositoryService.test.ts`. `GitHubCli.ts` went 18 → 6, all `T3O-48` repository
pinning. Five fork-owned files were deleted outright (`gitHubMergeState.ts`, `forgejoMerge.ts`,
`forgejoMergeState.ts` and two test files); `board/boardMergeState.ts` is the one added.

### Decisions recorded on the `v0.0.45` sync (`T3O-54`)

- **`v0.0.45` is the last orchestration-v1 release.** `v0.1.0` deleted orchestration v1 and
  replaced it with `orchestration-v2`, which everything the board builds on depends on. Syncing past
  `v0.0.45` is a port, not a merge, and is card `T3O-55`.
- **The squash happened a second time, and was grafted again.** PR #110 landed the `v0.0.42` sync
  as a squash, so `git merge-base t3o upstream/main` had fallen back to `0640410726` (2026-08-08).
  The sync branch opens with `git merge -s ours v0.0.42` (empty diff, verified), which took the
  conflict count to 24. `origin/main` had also been left at `v0.0.38`; the landing commands push
  the mirror and the tag.
- **Launcher protocol 4.** Upstream bumped `SERVICE_LAUNCHER_PROTOCOL` to `3` for the standalone
  executable layout, the same number the fork already used for the multi-database snapshot. It
  merged as a one-comment conflict, but keeping `3` would have let an upstream `v0.0.43+` launcher,
  which snapshots only `state.sqlite`, trial a fork server and roll back with `boards.sqlite`
  migrated forward. The fork is now at `4`, and `servicePreflight.test.ts` carries a marked `3` in
  its blocked list. Existing fork installs need their launcher updated once, which is exactly what
  preflight's exact-match block asks for.
- **The `T3O-8` missing-scope fallback now covers GraphQL.** Upstream reads a pull request's detail
  through one GraphQL document that asks for team review requests and the check rollup, and GitHub
  refuses the whole document over either. The fork's `withReviewScopeFallback` now wraps that read
  too: it drops `reviewRequests`, then the `commits` connection carrying the rollup, from the
  document, and fills them back in empty before decoding (fork-owned
  `pullRequest/t3oGraphQlScopeFallback.ts`). A detail read without the rollup is marked
  `checksUnread`, as before. Upstream's batched summary read already falls back to one `gh pr view`
  per pull request when the batch fails; that per-entry read keeps the fork's field fallback.
- **The batched head lookup honours the `T3O-48` origin pin.** Upstream's new
  `GitHubCli.listPullRequestsByHead` picks its repository the way `gh` does, which in a fork is the
  `upstream` parent. It now takes the pinned `repository`: on the lookup's own host it replaces the
  guess, on another host the lookup stays on `gh` with `--repo`, and the batch's per-head `gh`
  fallback names it too (`t3oPinnedHeadRepository` in `githubRemote.ts`).
- **PR lookup TTLs.** Upstream now caches "no open PR" answers for five minutes and open ones for
  one. The `T3O-45` rule still runs first: an answer that never reached the forge is not cached.
- **The board snapshot wrapper passes options through.** Upstream's background sweeps read
  `getShellSnapshot({ unsettledOnly: true })`; the board's wrapper took no options, so every sweep
  read every thread. Three upstream tests caught it.
- **Upstream's design-token lint rules are off for fork-owned web files.** `v0.0.43`–`v0.0.45`
  rolled out `shadcn/no-arbitrary-values`, `no-restyle`, `no-raw-colors` and
  `require-static-classes` across `apps/web`. The board UI produced about 600 findings, almost all
  pixel sizes and restyles on ui components. Restyling the board onto the tokens is a redesign, not
  sync fallout, so one marked override in `vite.config.ts` turns those four rules off for
  `apps/web/src/board/**` and `components/settings/Board*.tsx` only. The board's pull-request icons
  moved onto `PullRequestGlyph`, which the restricted-import rule asks for.
- **Upstream removed `SheetPanel`, `viewportClassName` and `inputClassName`** from the ui
  components. Board popovers use `padding="none"`; the archived-cards sheet keeps a local scrolling
  body; the card sheet keeps T3O-51's 0.5rem short-screen sliver with a negative margin into the
  dialog viewport's padding instead of overriding the padding.
- **Mobile `threadPresentation.ts` was deleted upstream**, with the legacy grouped thread list. The
  fork's violet "awaiting input" lived there; the surviving v2 list already carried the fork's
  violet/blue palette, so the deletion was accepted.
- **Boot check, as on `v0.0.42`:** the boot-time database sequence plus a decode of the shell and
  command read models, twice, against `VACUUM INTO` copies of real data. Upstream ledger 52 → 54,
  board ledger steady at 43, both integrity checks `ok`, 966 threads and 121 cards read back; the
  second boot ran no migration.

### Decisions recorded on the `v0.1.0` sync (`T3O-59`)

`v0.1.0` deleted orchestration v1 (`orchestration/`, `persistence/Layers/*`,
`contracts/orchestration.ts`, the Claude/Codex/ACP runtimes) for `orchestration-v2`. The board
reaches it only through `board/ThreadGatewayV2.ts`; everything else here is wiring.

- **`ThreadGatewayV2` replaces `ThreadGatewayV1`.** Commands go through
  `ThreadManagementService.dispatch` (upstream's enablement chokepoint); reads come from
  `ProjectionStoreV2` / `ProjectStoreV2` / `ProjectService`; signals and the todo log read
  `EventSinkV2.stream`, unbounded, not the bounded RPC variant (`streamStoredEventsFrom`), which may
  drop a slow subscriber and strips payloads for the wire. A board-minted `commandId` still tells
  the board's turns from a human's; a v2 usage-limit resume (`limit-resume:`) reads as a human
  restart, which is what un-parks the step. The v1 tolerance (`decodeReadRow`, the retired-board
  skip) went with the v1 event store. `ThreadGatewayV2.contract.test.ts` runs the contract against
  the real v2 engine (no provider), on the rebuilt `boardStack.testkit.ts`.
- **`spawn` does not use `ThreadLaunchService.launch`.** Its preparation runs the project's setup
  script on every launch — into an existing worktree and at the project root too — so each review
  phase would re-run `vp i` and planning would run it in the main checkout. A spawn is `launch`
  minus preparation: `thread.create`, then `message.dispatch` with `start_immediately`. Planning
  (branch `null`) creates the thread with no worktree (D6). v2 does not check that a thread's project
  exists, so the gateway does before it creates one.
- **One board server layer.** `board/serverLayer.ts` carries the supervisor, engine, queries,
  todo tail, forge gateway, worktree retirer and gateway into `layerRuntimeCoreDependenciesBase`
  with one seam, provided `RuntimeLayer.layerEventSink` — the same layer value the orchestrator is
  built from, so the runtime builds one `EventSinkV2` and the gateway hears its live events.
- **The supervisor starts after v2's restart recovery** (`board.supervisor.start`, after
  `orchestration-v2.recovery`), so the boot reconcile reads a run the restart killed as dead.
- **Usage limits are v2's (T3O-72).** v2 detects them (`usageLimit` on the thread state) and
  resumes a limited thread itself. The board only bridges: an unattended step whose turn ends on a
  limit with a reset time parks `usage-limit` without spending its retry budget and arms v2's
  `limitRecovery` with `autoResume` on its thread (`armLimitRecovery`), so v2's recovery worker
  resumes it whatever the user's global setting; the `limit-resumed` signal un-parks the step. The
  park's `retryAt` sits a grace past the reset, and the generic retry sweep wakes it if v2 never
  does. There is no account-wide cooldown: a sibling card hits the limit on its own turn and parks
  the same way. A limit with no reset time, or a reset already past, takes the ordinary recovery ladder.
  A park charges nothing and consecutive parks are not counted, so a provider that refuses again
  after every resume, each time with a new future reset, keeps the card waiting without ever
  escalating. That is deliberate: each cycle costs one turn per usage window, and it is how v2
  treats an interactive thread. T3O-22's seven-day ceiling went with the rest of its machinery.
- **Board MCP tools are declared through `McpToolAccess`.** Reads are `readsAsCaller`, writes
  `writesWithCapability`; every tool needs a T3 thread caller, resolved with `requireThreadScope`,
  and its failure schema admits `OrchestratorMcpFailure`. Registration is
  `toolkitRegistration(BoardToolkit, …)` in `McpHttpServer.ts`; `"board"` joined
  `ALL_MCP_CAPABILITIES`. The boundary suite now sees `orchestration-v2/` (its regex had only
  matched `orchestration/`, so it was blind to v2) and allows the tools' dependency on
  `ThreadManagementService`, which `McpToolAccess` requires.
- **Board RPCs** keep their own scope check but drop their `observeRpc*` wrappers for upstream's
  `RpcInstrumentation` middleware, and spread `BOARD_RPC_AGGREGATES` into `RPC_AGGREGATES`. The two
  subscriptions return a `Stream`. With the board's RPCs in `WsRpcGroup`, the CLI's inference
  through the whole server layer graph gave up as `any` (one extra RPC was enough); `runServer` in
  `server.ts` now carries an explicit type.
- **`boards.sqlite` gets a pre-v2 copy.** The first v2 boot copies `state.sqlite` to
  `statev2.sqlite` and leaves it; `boards.sqlite` is migrated in place. `backupBoardDatabaseBeforeV2`
  takes one SQLite backup to `boards.pre-v2.sqlite` before anything writes, keyed on board
  migration 045 (a no-op whose absence marks a ledger a v1 build left). The board stays attached to
  upstream's writer connection, at a path derived from the main file's directory, which is
  `statev2.sqlite`'s. Upstream's reader worker is opt-in (`readOnly`) and the board never uses it.
- **Card thread state reads v2 shells** through `@t3tools/shared/boardThreadState`, used by the
  client overlay, the web board and the gateway alike. A run in `waiting` has finished its provider
  turn and only awaits its checkpoint; background work that does not wake the agent (a command left
  running) no longer reads as a background wait, following upstream (#14872).
- **`T3O-48` and `T3O-8` moved with GitHub support** into `packages/source-control-github`, which
  talks to GitHub's API, not `gh`. The origin rule is a one-line seam in
  `resolveGitHubRepository` (`t3oOriginRepository.ts`), and it beats a `gh repo set-default` mark,
  as the fork's pin did; three upstream provider tests carry marked origin expectations. The scope
  fallback (`t3oGraphQlScopeFallback.ts`) wraps the core detail read and recognises GitHub's
  refusal by message, since the API client keeps messages, not error types. The summary read,
  batched and single, keeps `T3O-54`'s fallback through `readSummariesWithScopeFallback`, which
  drops the check rollup on a scope refusal. The gh-CLI origin pin (`githubRemote.ts`) is gone.
- **`T3O-47`'s `headSha` seams are retired.** Upstream `v0.1.0` declares `headSha` on
  `PullRequestDetail` and carries it through `PullRequestService` itself.
- **`t3o-34` gitenv moved to `@t3tools/shared/gitenv`** so the ACP package can reach it; the agent
  seams sit on the v2 Claude query options, the Codex app-server spawn and the ACP spawn env.
- **Project scripts.** `ProjectScript` moved to `contracts/project.ts` and upstream added
  `runOnSettle`; `runOnWorktreeRemove` sits beside it. The mobile menu label moved to
  `shared/projectScripts.ts` upstream and the `(teardown)` seam moved with it. The web
  `newProjectScriptInputFromFile` helper went: upstream's two import paths now differ.
- **Web.** The embedded card chat drops `BoardRestingComposerControlsStrip`: upstream's model
  strip mounts whenever the context strip does not, which is the embedded case. Upstream's new
  rules (`no-test-in-loop`, `no-raw-resize-observer`, `no-outset-state-indicators`,
  `prefer-catch-tags`) were applied to board code.
- **Upstream tests with fork expectations:** `Sqlite.test.ts` (with `boards.sqlite` attached,
  `optimize` samples, so the rows-per-key statistic is an estimate),
  `McpSessionRegistry.test.ts` (the `board` capability), `registration.test.ts` and
  `serverRuntimeStartup.autoPull.test.ts` (board service mocks).
- **Boot check.** Two boots against `VACUUM INTO` copies of real data, with no provider
  credentials (an empty `HOME`, no `GH_TOKEN`) so nothing reached a provider or a forge: upstream
  ledger 54 → v2 with no fork id ≥ 55 (`assertV2MigrationsCanRun` passed), 1,025 v1 threads and
  23,186 messages imported, board ledger 43 → 45 with 6,390 board events in the board's own log,
  `boards.pre-v2.sqlite` kept, all 699 live card→thread links resolving in v2. The one running step
  (whose run vanished at the upgrade) was read as dead and parked for retry. The second boot ran
  no migration or import and left the backup alone.

### Decisions recorded on the `v0.1.3` sync (`T3O-74`)

`v0.1.3` is a parity sync: everything the fork did still works, and nothing new upstream offers is
adopted yet. Folding the `board_*` MCP tools into upstream's action tools is `T3O-63`; restyling
the board onto the new design is `T3O-67`.

- **GitHub support rewrite.** Upstream deleted `GitHubApi.ts` for a typed GraphQL client
  (`gitHubGraphQlClient.ts`, generated `*.graphql.ts` operations) and `GitHubRequestPolicy.ts`.
  The gitenv credential seam moved to `GitHubRequestPolicy.credential`, and one gitenv entry in
  `GitHubGraphQlClient.batchKey` replaces the per-resolver batch keys, because every aliased read
  now batches through that key. Upstream's own `isRefusedRequestedReviewersOnly` retry covers only a
  fine-grained token refused a reviewer node, so `T3O-8`/`T3O-54` stay: `t3oGraphQlScopeFallback.ts`
  now builds variants of upstream's generated `PullRequestCore`/`PullRequestSummary` operations with
  the gated selections cut from their document templates, and still covers a classic token's
  `INSUFFICIENT_SCOPES` and any check-rollup refusal. One upstream test that asserts a check-path
  refusal surfaces as an error now skips the detail read, marked. The refusal shapes in the tests
  are written from GitHub's documented errors, not captured from a live token.
- **Settings is a modal.** Settings routes moved under `_chat.settings.*`. The board's page is now
  `_chat.settings.board.tsx` (fork-owned) and joins the sidebar nav as its own group after the
  first; the worker link's `validateSearch` moved to `_chat.settings.connections.tsx`. Add
  environment moved into `AddEnvironmentDialog.tsx`, so the `addHost` prefill hook moved there and
  opens the dialog through its own `onOpenChange`.
- **Fonts: upstream's Inter replaces the fork's DM Sans.** Upstream now bundles Inter Variable
  itself, which solves what DM Sans was added for (an offline, identical interface font). The
  fork's font and its dependency are gone, which also clears the `main.tsx`/`appearanceFonts.ts`
  debt row.
- **`migrate-dev-db` keeps settled threads.** Upstream stopped pruning them, so `includeSettled`
  (added for `t3 import-threads`) is retired; `workspaceRoots` and the entry guard stay.
- **Composer banner peek.** Upstream removed `Peek` and its border map; the `attention` variant
  keeps its colour map only.
- **Status palette.** The sidebar row moved to `sidebar/SidebarThreadRow.tsx`, where upstream's
  running pill is already blue, so only the violet "waiting on you" swap remains. Mobile took
  upstream's side with the violet/blue values and a marker re-seated (D17).
- **Tiptap guard.** Upstream added a layout effect that reads `view.hasFocus()` in its cleanup. The
  fork's destroyed-editor test, now a browser test as upstream's rules require, caught it; the
  cleanup and body are guarded too (four guards).
- **Launcher protocol.** Upstream is still on protocol 3, so the fork's 4 stands; its preflight test
  follows upstream's new recovery-steps assertions for 1, 2 and 3.
- **Lint and Effect diagnostics.** Upstream added comment, copy, React Compiler and test-hygiene
  lint rules and promoted about twenty Effect diagnostics to errors. Fork code met roughly 2,200
  lint findings and 170 diagnostics, almost all style. As on `v0.0.45`, they are off for fork-owned
  files only, in two marked `vite.config.ts` override blocks (placed last so they win) and one
  `tsconfig.base.json` override (whose `include` needs a `**/board/**/*.ts` form; a bare
  `apps/server/src/board/**` does not match). Upstream-owned files keep every rule: the dozen long
  `T3o:` comments there were cut to four lines. Fork code is fully on upstream's rules as of `T3O-67`, with board-only
  tokens in `apps/web/src/board/board-theme.css`.
  `apps/web/src/board/ui/upstreamClasses.ts` copies class strings from upstream's dialog,
  input, textarea, combobox, kbd and popover primitives; its test fails when a sync restyles
  one, and the fix is to carry the change into that file.
- **Upstream test cull.** Upstream deleted thousands of low-signal tests, including several the
  fork had marked (`Sqlite.test.ts`'s estimate, `t3ProjectFile.test.ts`, the MCP worktree
  `registration.test.ts`, desktop identity tests). Fork-owned tests in those files were kept; the
  MCP wiring check is now a board-owned `mcp/toolkits/board/registration.test.ts`, which lists the
  board tools beside upstream's over HTTP. `BoardSettingsPanel.test.tsx` was dropped: its helper went
  with the cull and it only asserted which sections render.
- **Upstream tests with fork expectations:** `ws.test.ts` and `serverRuntimeStartup.test.ts` now
  build layers that include the board's services, so they mock them; upstream's new desktop tests
  assert the T3o identity (`DesktopClerk.test.ts`, `DesktopPreReadyPlatform.test.ts`).
- **Test worker cap.** Upstream added a root `test.projects` list for repo-root `vp test run`, and
  vitest refuses projects that share `sequence.groupOrder` but differ in `maxWorkers`. The fork's
  `pool: "forks"`/`maxWorkers: 4` cap now applies only when a package runs the root config from its
  own directory (`!isRepoRootTestRun`), which is the memory-heavy `vp run -r test` path.
- **Board test hygiene kept on.** The lint deferral below does not cover upstream's
  `no-wall-clock-in-tests`/`no-real-time-wait-in-tests`; the eight board test sites that tripped
  them were fixed instead (fixed epochs, `router.latestLoadPromise`).
- **Inherited workflows.** `relay-preview.yml`, `relay-preview-cleanup.yml` and
  `stale-needs-more-info.yml` are new upstream; they are disabled once the sync lands on `t3o`
  (GitHub only lists a workflow after it reaches the default branch). See "Inherited workflows".

### Decisions recorded on the `v0.1.6` sync (`T3O-79`)

Another parity sync. Nothing new upstream offers is adopted yet.

- **Third squash, third graft.** PR #199 squashed the `v0.1.3` sync, so the branch opens with
  `git merge -s ours v0.1.3` (empty diff). The runbook now lands a sync through the board with a
  per-card `merge` override (`T3O-80`), so the squash default stops catching syncs.
- **gitenv against the GitHub app.** Upstream's `GitHubRequestPolicy.choose` now tries a saved
  token, then the GitHub app session, then the user's own credential. The gitenv token still comes
  first after a pinned credential. A refused gitenv token leaves both the app session and the
  ambient cache alone, because neither issued it. `t3oGitenvCredential.test.ts` asserts both.
- **Board MCP tools sit outside `layerTools`.** Upstream split `McpHttpServer.layer` into
  `layerTools` (what `AgentContextBudget.test.ts` measures) plus the transport. The board toolkit
  merges into `layer` beside it, so the budget measures the stock tools only. Board tool text is
  deliberately unmeasured: the budget guards upstream's tool text, and a fork-owned budget is a
  separate card if board tool growth ever needs one. The budget JSON was re-measured (+82 bytes,
  from fork fields in stock contracts). `agent-context-budget.yml` compares against the PR's base
  branch, not `main`, because `main` is the upstream mirror and would always be 82 bytes smaller.
- **Client origin.** Upstream deleted `readClientConnectionOrigin` and the `clientOrigin` parameter
  of `layerWsRpc`, since nothing upstream used them. The board still stamps the origin on its
  events. It now derives it from the connection's analytics props (`boardClientOrigin` in
  `board/rpc.ts`), so the `ws.ts` seam passes `clientAnalyticsProps`.
- **Embedded chat.** Upstream added a side-chat `embedded` prop to `ChatView`. The fork's
  `chrome="embedded"` (board card modal) stays separate, and either one hides the top bar and the
  context strip. The resting-composer model strip went away upstream (#25869), and the fork's
  branch of it went too.
- **Composer drawer.** Pending approvals moved to their timeline row upstream (#26255). The drawer
  only holds questions and plans now, so the `attention` variant is unconditional.
- **Re-exports.** Upstream's dead-code sweep (#26238) un-exported `environmentRpcKey`,
  `sortProviderInstanceEntries` and `TraitsMenuContent`, and deleted `logicalProject.ts`. The
  first three are re-exported with markers. `BoardSettingsPanel` imports project grouping from
  `client-runtime` directly. `getTriggerDisplayModelName` now takes a driver kind, and the board
  passes one where it has it.
- **Lint.** Upstream replaced `react-effect-budget` with `no-unreasoned-state-sync`, and the
  retired rule's line is gone. Fork code now follows it (`T3O-69`): an effect that really
  synchronises with something outside React carries a reasoned disable. The tracked
  `.plans/` prototype is in the lint `ignorePatterns`, because it is a design sketch, not shipped
  code.
- **Stale test removed.** `ComposerPromptEditorTiptap.destroyedEditor.browser.test.tsx` covered
  `ComposerPromptEditor.tsx`, which upstream deleted. Upstream had already dropped its own copy in
  `v0.1.3`. The Tiptap guards themselves are upstream's now.
- **Launcher protocol.** `serviceProtocol.ts` is unchanged upstream (still 3), so the fork stays
  on 4.
- **Workflows.** `relay-preview.yml`, `relay-preview-cleanup.yml` and `stale-needs-more-info.yml`
  were disabled during the build. The three new `v0.1.6` workflows are disabled once the sync
  lands. See "Inherited workflows".

### Decisions recorded on the `v0.1.8` sync (`T3O-62`)

Parity again: nothing new upstream offers is adopted. Reviewing upstream releases for board
integration is `T3O-63`.

- **No graft.** `v0.1.6` was still an ancestor of `t3o`, so the merge base was right.
- **MCP layer.** `layerMcpTransport` now takes the registrations as an argument. The board toolkit
  merges into `layerTools` inside that call, so `AgentContextBudget.test.ts` still measures stock
  tools only. The budget was re-measured: +82 bytes, the same fork fields as on `v0.1.6`.
- **Pull request core read.** Upstream rebuilt `getPullRequestDetail` around a cached
  `readRequestedReviewers` and walks truncated checks from the first page's cursor. The T3O-8
  scope fallback wraps that read: its `full` attempt is upstream's read, and the walk runs inside
  each attempt's `finish`, so a fallback without checks never walks.
- **Welcome exit.** Upstream replaced the wizard with one `WelcomePage`. The exit seam reads the
  auth gate from the route context and sends `onDone` to `resolveOnboardingExitTarget`, as before.
- **Desktop WM class.** Upstream dropped the Linux `--class` switch (#14482), so
  `resolveT3oLinuxWmClass` and its dev variant are gone. `linuxWmClass` stays in the identity
  module because the `.deb` entry's `StartupWMClass` still reads it.
- **Project scripts.** `runOnWorktreeRemove` (T3O-23) sits beside upstream's `stopOnSettle`
  everywhere both appear.
- **effect/crypto.** Effect 4.1.2 removed `effect/Crypto`. Fork code uses `SecureRandom.uuidV4`
  and `Digest.digestHex`, and board test layers provide `NodeCrypto.layer` beside
  `NodeServices.layer`, as upstream's do.
- **New rules, all fixed.** `preferSchemaTaggedError`, `extendsNativeError`,
  `effectTryWithoutCatch`, `processEnvInEffect`, `catchAllToMapError`,
  `catchAllTagDispatchToCatchTag`, `effectSucceedWithUndefined`, `instanceOfSchema`,
  `unnecessaryTypeofType`, `prefer-catch-tags` and the knip export check: every finding in fork
  code is fixed, none deferred. The old override blocks are unchanged, apart from moving with
  `tsconfig.effect.json` and pointing at `T3O-67`, the real backlog card (`T3O-75` never existed).
  `T3O-67` removed them all.
- **Removed upstream helpers.** Plan mode left upstream, so the board model row drops
  `planModeEnabled`. `shouldLoadNextBranchPageAfterScroll` went with upstream's move to Legend
  List; the board's branch picker keeps its own copy in `boardBaseBranch.ts`, with its tests.
- **gitenv precedence.** Pinned credential → gitenv → saved token (now possibly a secret-provider
  reference, #27756) → GitHub app → ambient. gitenv returns before the saved token is read, so a
  locked secret provider cannot block it. `t3oGitenvCredential.test.ts` covers both.
- **Launcher protocol.** `serviceProtocol.ts` is unchanged upstream, so the fork stays on 4.
- **Workflows.** No new files. The five that changed (`ci.yml`, `desktop-macos-preview.yml`,
  `pr-vouch.yml`, `release.yml`, `release-desktop.yml`) are already off or `workflow_call`-only.
- **Known failures, not this sync's.** `threadGatewayBoundary.test.ts` flags
  `boardCardThreadFilter.ts` on `t3o` already, `BoardTopBar.test.ts` fails there too, and
  `reactCompilerCoverage.test.ts` bails out on five board components (refs read in render). On this
  box, `GitHubRest.test.ts` fails with a `GH_TOKEN` in the environment, `GitVcsDriver.test.ts`
  under a global `url.insteadOf`, and desktop's `browser-secret-native.test.mjs` without
  `pkg-config`.

### Decisions recorded on the `v0.1.9` sync (`T3O-102`)

Parity again: nothing new upstream offers is adopted.

- **No graft.** `v0.1.8` was still an ancestor of `t3o`.
- **Online database backup.** Upstream now copies the main database file while the server still
  runs, holding a read snapshot, and copies its WAL once the server stops. As shipped, it wrote
  only the primary under upstream's `database` names, so a fork rollback would have read it as a
  legacy snapshot and left `boards.sqlite` alone. The online copy now uses the fork's
  per-database names and copies every other database after the server stops. Sidecars are read
  and restored beside the file a symlinked database resolves to, and a symlink to the primary no
  longer counts as a second database.
- **Migrations.** Upstream adds `081_ProjectionMessageSearchText`. The board has its own ledger,
  so nothing moved.
- **Workflows.** One new file, `mobile-dev-client.yml`, which fires on push to `main`. The mirror
  push started a run, which skipped itself, and the workflow was disabled straight after. The three
  `v0.1.6` rows had never been disabled (`agent-context-budget.yml` was still running on every
  PR), so they were disabled then too. `ci.yml` and four `mobile-*` files changed, and all of them
  were already off.
- **Known failures, not this sync's.** On `t3o` already, `vp lint` reports 55 design-token and
  restyle findings in `board/usage/BoardUsagePopovers.tsx` (`T3O-77`) and 1 long comment in
  `board/supervisor.ts`.

### Decisions recorded on the `v0.1.11` sync (`T3O-133`)

- **No graft.** `v0.1.9` was still an ancestor of `t3o`; one merge to `v0.1.11`, not two steps.
- **Untranslated copy.** Upstream's `t3code/no-untranslated-copy` lint rule errors on English
  copy in `apps/web/src`, `apps/mobile/src` and `packages/client-runtime/src`. The board stays
  English-only: one `T3o:` `excludeFiles` entry in the root `vite.config.ts` lists every
  T3o-owned path. Board copy inside an upstream-owned file moves into a board-owned module (the
  Scheduled tasks "Board rule" badge is `BoardRuleBadge`) or keeps a plain string (settings nav
  labels, which `m()` passes through untranslated). Never add catalog keys: `i18n:check` wants
  each in all nine locale catalogs, which would add ten upstream-owned files to every sync.
- **Upstream's merge tool.** `pull_request_merge` (and its `stack` and `auto` forms) would let a
  card's agent merge past Ready for merge and Auto-merge. Its handler calls
  `board/prMergeGuard.ts`, which refuses a thread any card linked, a thread a central board
  relayed to this worker, and any caller naming a card's recorded PR, and refuses when the board
  cannot be read. The board's own merge and the human UI merge do not go through the MCP
  handler. Two gaps are accepted: a plain thread on a worker naming a card's PR (the worker has
  no card table), and `gh pr merge` from a shell. The fixed envelope line
  `BOARD_ENVELOPE_MERGE_GUARD` covers both, and also forbids watching a PR until it merges,
  which since `v0.1.11` keeps a thread Working until the merge.
- **SQLite writer worker.** Upstream moved the writer to a worker thread. The board's `ATTACH`
  is SQL on that connection, so it rides along; the reader attachments (`T3O-41`) pass through
  `makeWorkerConnection`. The boot order is unchanged: `initialiseBoardDatabase`, then
  upstream's migrations, then board migrations, all three inside `withBoardDatabase`. Upstream's
  CLI layer (`layerCliConfig`) takes the server-ownership lock only when migrations are
  pending, so pending board work (`hasPendingBoardMigrations`) counts too and the whole lineage
  runs inside that lock: a CLI never migrates `boards.sqlite` behind a live server.
- **Launcher protocol.** Upstream reached protocol 4 and still accepts 3. The fork's own bump to
  4 (`T3O-54`) is superseded rather than bumped to 5: T3o runs `dist/bin.mjs serve` from
  `install-t3o-service` and never under upstream's launcher. The launcher still snapshots every
  database if it is used.
- **Storage cleanup.** Upstream now removes clean detached worktrees. The `boardKept` gate still
  comes first after the existence check, and its test table has a detached card worktree.
- **Window title.** Upstream titles the window after the open thread (with a screen-reader
  variant). On desktop that now runs; in a browser tab the board's tab identity (`T3O-65`) keeps
  the title and favicon, so the screen-reader option only affects desktop.
- **MCP tool search.** Board tools register beside upstream's new `tool_search`. A deferring
  client (ACP) finds them by search like any other tool.
- **Sparse checkouts.** Board worktrees follow `t3.json`'s `worktreeSparsePatternsPath` like
  upstream threads; a missing pattern file fails worktree creation, which the supervisor already
  turns into a card block.
- **Desktop WM class.** Upstream matches `StartupWMClass` to Electron's `setDesktopName` id, so
  the fork's is `com.brentkelly.t3o`.
- **Node.** Upstream pins `engines.node` to `26.13.1`. Every host needs it before this merges:
  the readiness check reads the default branch's `package.json`.
- **Workflows.** New: `issue-vouch.yml` and `pr-limits.yml`, contribution gates like `pr-vouch`.
  `desktop-macos-preview-publish.yml` gained a `pull_request_target` trigger and
  `mobile-android-apk.yml` an hourly cron; both were already off.

### Decisions recorded on the `v0.1.13` sync (`T3O-144`)

- **No graft.** `v0.1.11` was still an ancestor of `t3o`; `main` fast-forwarded to `v0.1.13`
  with `git push . v0.1.13:main` (no checkout) and one merge brought 0.1.12 and 0.1.13 in.
- **`AGENTS.md`.** Upstream rewrote and shortened it. The fork takes upstream's text and
  re-applies only the fork block, the `T3O-88` Verifying overrides (folded into upstream's
  shorter Verifying list) and the two Pull requests rules (rebase onto `t3o`; PRs target `t3o`).
  Upstream deleted the rebase line, so that rule now carries its own marker. Every pre-merge
  marker is present again; none was dropped.
- **Docs renumbering.** Upstream moved its docs to numbered files and deleted
  `docs/operations/development.md` and `docs/internals/server-updates.md`. The fork's `T3O-88`
  note moved to `00_development.md` → Checks and the "Every database" section to
  `07_server-updates.md`, both still marked. Upstream's own links already point at the new names.
- **Budget workflow.** `agent-context-budget.yml` takes upstream's YAML; the fork's `T3O-79` base
  branch edit is dropped, since the workflow is off here. `agentContextBudget.json` re-measured.
- **Board RPCs, third handler group.** Upstream registers ws handlers as two groups to stay under
  TypeScript's instantiation limit. With the board's RPCs the second group crossed it again
  (`TS2589`), so `ws.ts` registers every `board.*` RPC as a third group (one marked seam).
- **Worktree removal.** Upstream's `vcsRemoveWorktree` now removes a task folder's repositories
  first and no longer refreshes the project root. The `T3O-23` retirement wraps upstream's whole
  removal, and its after-removal step is upstream's subscriber refresh, plus a project-root
  refresh when remove scripts pushed the removal into the background.
- **Settle scripts.** Upstream now logs a warning when a settle script is skipped because the
  worktree is gone. The board-kept check runs after the existence check, so a card's live
  worktree is skipped silently and the board runs the script at retirement. A card thread that
  settles after retirement logs upstream's warning even though the board already ran the script:
  retirement clears the card's path, so no cheap check can tell it apart. Log noise only.
- **Settle and wake.** Upstream renamed the settlement candidate's `latestUserAuthoredMessageAt`
  to `latestResumingMessageAt` (an MCP agent send now reopens a settled thread) and consults
  `terminals.hasActiveSubprocess`. The board's gateway sends as `createdBy: "user"`, which counted
  before and still does, so card-thread reopening is unchanged. One shift: a board schedule run
  (`T3O-117`) posts with a `scheduledTaskId`, and since `4fd24866ab` such a run no longer
  un-snoozes the thread it posts into.
- **MCP events.** Upstream's `layer` merges the new `layerMilestoneEvents` beside `layerTools` and
  `layerToolSearch`; the board toolkit stays outside `layerTools`.
- **Migrations.** Upstream adds 103–119 and edits 075. The board lineage is untouched and boot
  order is still `initialiseBoardDatabase`, upstream, board, inside `withBoardDatabase`.
- **Workflows.** No new trigger needs a row: the two new files are `workflow_call`-only. `pr-limits`
  had been left on after `v0.1.11`; it is off now.

### Decisions recorded on the `v0.1.14` sync (`T3O-152`)

- **No graft.** `v0.1.13` was still an ancestor of `t3o`. The worker clone had no local `main`
  and no `upstream` remote; both were added, `main` fast-forwarded to `v0.1.14` with
  `git push . v0.1.14:main`, and `origin main v0.1.14` was pushed before the PR (the board merges
  it, so nobody would push after).
- **The test cull.** Upstream deleted ~21k tests (#49319). Where a deleted block held a fork test
  (marked, or testing fork behaviour), the fork test stays, re-homed beside upstream's surviving
  ones with any helper or import it needs. Where the fork had only edited an upstream test
  (identity strings, a flake wait, a board label in an upstream composition test), the deletion
  wins. The dropped markers are all of that second kind.
- **Claude resume ledger.** Upstream #44311 keeps a resumed session's model ledger across idle
  release and resets it for Claude Code older than 2.1.280, which is what `T3O-90` did. The
  adapter takes upstream's code (one marker fewer); the fork's own `T3O-90` test still passes.
  Upstream's tests and the `claude_idle_resume` fixture gain the fork's cache-token split of
  `otherUsage`.
- **Claude account fallback (`T3O-140`).** Upstream now reads the sign-in file only with usage
  access. The fork's org-and-email check moved behind the same gate in
  `claudeAccountFallback.ts` (`readClaudeFallbackAllowed`); without access it falls back to
  upstream's comparison. New test file.
- **Settle scripts.** Upstream persists queued settle scripts (migration 129) and reruns a
  queued one after a restart. The board's skip for a card's worktree now dequeues, since the
  board runs that script at retirement; it used to leave the row queued to be rechecked on every
  restart. Test added.
- **Snooze no longer blocks auto-settle.** Upstream #46857 removed the snooze check from
  `isAutoSettlementCandidate` (a snoozed thread settles when its pull request merges). The
  board's automatic settle uses the same predicate, so a snoozed card thread now settles with its
  card. The gateway contract test refuses a pinned thread instead.
- **Renamed repositories (`T3O-119`).** Upstream's head match now accepts a same-repository PR
  whose name changed, so a rename alone never reaches the forge. The fork's forge-confirmed
  matcher still covers a transfer to another owner; its tests moved to that case.
- **Sidebar.** Upstream moved the shelf derivation into `deriveThreadListShelves`; the `T3O-78`
  card-thread filter now feeds it its filtered settled list and held-thread count. The thread
  status helper the board used moved to `@t3tools/client-runtime/state/thread-status`, adding
  `connecting`/`reconnecting`/`offline`, which the tab maps to no status.
- **Grok.** Upstream deleted `packages/provider-grok`. No fork code imported it; the board tests
  that name `grok` use it as a plain provider id and pass.
- **Forges.** Upstream's forge changes add failure reasons, a repository-id cache and trimming;
  the gitenv seams in `GitHubRequestPolicy.ts` and `GitHubSourceControlProvider.ts` sit apart
  from them and merged untouched. The 255 `source-control-github` tests pass.
- **Mixed-version workers.** From `v0.1.13` to `v0.1.14`, `rpc.ts`, `orchestrationV2.ts` and
  `serviceProtocol.ts` change additively: new methods, new optional fields, new command and turn
  item variants (thread handoff, workspace move, tool overrides). `subscribeShell` moved within
  `rpc.ts`, same method name. Nothing the board calls on a worker changed shape, so
  `BOARD_WORKER_PROTOCOL_VERSION` and the floor stay.
- **Migrations.** Upstream adds 120–130. The board lineage is untouched.
- **Workflows.** `mobile-nitro-cd.yml` is new and triggers on push to `main`; the mirror push ran
  it once (skipped) and it was disabled straight after. `ci.yml`, `mobile-dev-client.yml`,
  `mobile-eas-preview-fork.yml` and `release-desktop.yml` changed and stay as they were (off, or
  `workflow_call`-only). The repository also moved to `brentkelly/t3o`; `gh` follows the redirect.
- **Budget.** `agentContextBudget.json` re-measured (+82 bytes over upstream, as before).

### Decisions recorded on the `v0.1.15` sync (`T3O-26`)

- **No graft.** `v0.1.14` was still an ancestor of `origin/t3o` (`4b35df7263`). The second parent of
  the merge is the tag `v0.1.15` (`4a68c84103`). Local `main` was created at that tag and was not
  pushed. 523 commits, 3,136 files outside `.repos/`. **14 content conflicts**, 108 files changed on
  both sides. `.plans` stayed (`git checkout --ours`). `pnpm-lock.yaml` already matched pnpm
  12.26.0, so install did not rewrite it. Root `package.json` kept the t3o scripts and took Node
  `26.14.0`, pnpm `12.26.0`, and knip `6.53.0`.
- **ACP exit race.** Upstream's `preferProcessExit` is what `T3O-133` did. `protocol.ts` takes that
  and drops the fork's `processExitOr`. The `T3o:` marker on that file went with it.
- **Re-pair.** The paired environment's label is the server's name (`"Paired environment"` in the
  test). The `T3O-84` proxied base-path test stays.
- **Older settled page.** The page is upstream's compact shell (`compactShell`, `compactIds`,
  `idTable`). `excludeBoardCardThreads` and `boardCardThreadIds` sit inside that struct, and the
  client sends the compact flags with the filter.
- **Launcher backups.** Protocol stays 4. Backup files stay named after the database
  (`state.sqlite`, `boards.sqlite`), including the new crash scenario. Upstream's single file named
  `database` was not taken. Sidecars are still read beside the resolved path.
- **`check-changed`.** Upstream's `compact` / `format` / `inputSnapshot` stay. `--no-tests` still
  hashes and caches separately (`check-changed-no-tests.json`), so a pass without tests cannot
  answer for a full one.
- **Source control drivers.** Upstream builds a driver on first `get`. `SourceControlDriverEntry`
  is gone. Project token status loads the GitHub driver through `get` (a null service still
  answers empty). `refreshRemotes` invalidates both caches on the new `makeRegistry`.
- **`subscribeDynamic`.** The board streams already called it. It is now exported from
  `client-runtime`'s RPC client. That cleared the unknown-type cascade in the board client, web,
  and mobile.
- **Wire benchmark.** `Ws.layer` requires the board services, so the harness mocks them. It never
  calls them.
- **Budget.** Re-measured `mcpToolListJsonBytes` 63325, which is upstream's 63243 plus the same 82
  bytes, and under trunk's previous 63626.
- **Migrations.** Upstream adds 131–133. The board ledger still tops out at 087.
- **Workflows.** From `v0.1.14` to `v0.1.15` only `ci.yml`, `mobile-nitro-cd.yml`, and
  `thread-transfer-report.yml` change, all modifications. They stay disabled. No new workflow file.
  `agent-context-budget.yml` also differs from trunk; it was not enabled.
- **Markers.** `git grep T3o:` in `*.ts` / `*.tsx` / `*.md` / `*.css` files the tag also has: **506
  markers across 179 files**, from 503 across 179 on `t3o` just before. `T3o (` comments (no colon)
  were re-seated by hand where a conflict touched them; they are not in that count.

### Unmarked edits (debt)

Upstream-owned files the fork changes **without** a `T3o` marker, measured after the `v0.0.45`
merge (`git diff --numstat v0.0.45 HEAD`, files present in `v0.0.45`, excluding `.plans/` and
`.repos/`; 108 upstream-owned files differ in all, 93 of them marked). These are where the next
sync's non-seam conflicts will come from. Tests, docs and generated files are listed for
completeness; the code rows are the ones worth seaming.

| File                                                                                                                                                             | +/− | Owner / what                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ------------------------------- |
| `packages/contracts/src/git.ts`                                                                                                                                  | 5/1 | board PR lookup                 |
| `vite.config.ts`, `package.json`, `scripts/dev-runner.ts`, `apps/web/package.json`                                                                               | ≤6  | tooling                         |
| tests: `serviceLauncher.test.ts` (159), `shared/serverSettings.test.ts` (93), `GitManager.test.ts` (58), `GitHubCli.test.ts` (140), `settingsSearch.test.ts` (6) |     | fork test additions             |
| docs: `docs/user/thread-sidebar.md` (+6)                                                                                                                         |     | the Board/Threads tabs section  |
| docs: `docs/user/project-settings.md` (+3)                                                                                                                       |     | the `T3O-23` remove-script flag |
| generated: `apps/web/src/routeTree.gen.ts` (+63), `apps/mobile/generated-uniwind-themes.css` (+12), `pnpm-lock.yaml` (+10)                                       |     | regenerate / reinstall          |

Cleared on the `v0.1.3` sync: `main.tsx` and `appearanceFonts.ts` (upstream's Inter replaced the
fork's DM Sans).
Cleared on the `v0.1.6` sync: `TraitsPicker.tsx`'s export is a marked seam now.

Cleared on the `v0.1.0` sync: `contracts/model.ts` (upstream's `providerPolicy.ts` now owns
`RuntimeMode`), `serviceLauncher.ts` (now marked) and `GitHubCli.test.ts` (deleted upstream).

Cleared on the `v0.0.45` sync: `cloud/serviceProtocol.ts` (now marked, protocol 4).

Cleared on the `v0.0.42` sync: `CompactComposerControlsMenu.tsx` and the `ChatComposer.tsx` picker
extraction (both upstream's again — see the decisions above), `GitManager.ts`, `VcsProcess.ts`,
`SourceControlProvider.ts`, `GitHubSourceControlProvider.ts`, `contracts/sourceControl.ts`,
`t3-sqlite-state.ts`, `cli/config.test.ts`, `server/serverSettings.test.ts` and
`docs/internals/server-updates.md` (now marked), and `docs/internals/scripts.md` (deleted upstream).

Cleared by `T3O-47`: `SourceControlProviderRegistry.ts`, the three non-GitHub
`*SourceControlProvider.ts` stubs and `SourceControlRepositoryService.test.ts` — the whole
unsupported-provider apron of the hand-rolled merge path. They are byte-identical to `v0.0.42`
again.

### Marker census

The row table below is maintained by hand and lags. The authoritative count is per file, from
`git grep -c "T3o:"` restricted to files that exist in the synced upstream tag. After the `v0.0.42`
sync (`T3O-46`): **177 markers across 66 upstream-owned files**, down from 206 across 73 the moment
before it — the Forgejo retirement removed 38 (26 registrations + 12 in tests) and the sync added 9:
`ForgejoSourceControlProvider.ts` 2 (the merge-seam import and spread), `ComposerBanner.tsx` +2 (3;
the `attention` variant's two maps), `GitManager.ts` +1 (4; `askedForge` on upstream's new skip
path), `OrchestrationEventStore.ts` +1 (10; rows-scanned paging on `Stream.paginate`),
`OrchestrationEventStore.test.ts` +1 (2), `settingsSearch.ts` +1 (5; the board page's scope),
`docs/internals/server-updates.md` 1, and three upstream tests that now carry a marked fork
expectation — `McpSessionRegistry.test.ts` 1 (`"board"` capability), `ProjectionPipeline.test.ts`
1 (cursor batch is 3 statements), `serverSettings.test.ts` 1. `McpInvocationContext.ts` went 2 → 1:
upstream generalised `requireMcpCapability`, so the fork's note explaining why it stayed
`"preview"`-only was obsolete and is gone.

After the `v0.0.45` sync (`T3O-54`): **214 markers across 81 upstream-owned files**, from 206
across 77 the moment before it (cards since `v0.0.42` had added 29). The sync added 8:
`GitHubCli.ts` +4 (10; the batched head lookup's `repository` input, its request field, its `gh`
fallback args and the pin itself), `serviceProtocol.ts` 1, `servicePreflight.test.ts` 1,
`GitHubSourceControlProvider.test.ts` 1, `t3ProjectFile.test.ts` 1 and `vite.config.ts` 1 (the
design-token override). `threadPresentation.ts` and its 1 marker were deleted upstream. The
`GitHubPullRequestCli.ts` fallback markers use the `T3o (T3O-N):` form, which this metric does not
count.

The board's own engine (`T3O-56`): **190 markers across 74 upstream-owned files**, from 214
across 81. Seven files left the diff entirely — `orchestration/decider.ts`, `projector.ts`,
`commandInvariants.ts`, `Layers/OrchestrationEngine.ts`, `Layers/ProjectionPipeline.ts`,
`ProjectionPipeline.test.ts` and `Services/OrchestrationCommandReceipts.ts` — and
`contracts/orchestration.ts` went 18 → 12 as the board's event types, aggregate kinds and
aggregate ids left upstream's unions. `OrchestrationEventStore.ts` 10 → 9 (the `streamId`
widening went; the `decodeReadRow` tolerance stays, now skipping every `board.*` row, until the
orchestration-v2 merge). `ws.ts` 13 → 11: the board's shell deltas, the actor stamp and the board
dispatch route moved behind one board-owned `boardClientConnection`. Added: `server.ts` +1 (the
board runtime layer), `server.test.ts` +1 (its mocks), `shell.ts` +2 (board deltas skip the shell's
sequence guard). `shellCoalesce.ts` was fork-owned and is deleted.

The board's own subscription (`T3O-57`): **171 markers across 72 upstream-owned files**, from 190
across 74. `ProjectionSnapshotQuery.ts` and `shellReducer.ts` left the diff entirely (as did the
`T3O-56` test in `shell-sync.test.ts`, which used the uncounted `T3o (T3O-N):` form).
`contracts/orchestration.ts` 12 → 3: every board field on the shell snapshot and read model, the
board delta and client-command spreads, and their import are gone; what stays is the `RuntimeMode`
move and `runOnWorktreeRemove`. `ws.ts` 11 → 7: the client connection, the dispatch route and the
three shell-stream seams went; the board's RPCs, including dispatch and subscription, come in
through the one `boardRpcHandlers` spread. `client-runtime/state/shell.ts` 3 → 1 (only the
re-export stays). `BoardOrchestrationReadModel` (`board/projector.ts`) is upstream's read model
with the board slice on it, now that `board` is off upstream's read model schema; after `T3O-58`
only decider test fixtures still build one.

The thread gateway (`T3O-58`) added 2: `server.ts` +1 (the v1 gateway layer, provided below the
board's PR gateway and worktree retirer, which both read through it) and `server.test.ts` +1 (its
mock). `ws.ts` is untouched: the board's RPC handlers resolve the gateway themselves. Everything
else the board knew about threads moved into `board/ThreadGatewayV1.ts`, the one board file
allowed to import upstream orchestration, persistence or provider code.

After the `v0.1.8` sync (`T3O-62`): **276 markers across 114 upstream-owned files**, from 277
across 113. The WM class markers went from `DesktopEnvironment.ts` and
`DesktopEarlyElectronStartup.ts` (−1 each), and `contracts/settings.ts` lost an import marker
upstream made redundant. `welcome.tsx` +1 (the route context read), `knip.jsonc` +1, and the
Effect override moved from `tsconfig.base.json` to `tsconfig.effect.json`.

After the `v0.1.9` sync (`T3O-102`): **439 markers across 164 upstream-owned files**, from 431
across 164 the moment before it. `serviceLauncher.ts` +6 (11, the online backup's per-database
names and secondary copy, the symlink-aware sidecar path, and the fallback for an entry that
cannot be resolved) and `serviceLauncher.test.ts` +2 (3).

After the `v0.1.11` sync (`T3O-133`): **485 markers across 169 upstream-owned files**, from 471
across 169 on `t3o` just before it (counted the same way: every `T3o:` line in a file `v0.1.11`
also has). The new ones are the merge guard seam in `pullRequests/handlers.ts` (+2), the reader
attachments through `makeWorkerConnection` (+2), the teardown label in `projectScriptsCopy.ts`
(+2), the missing-pull-ref decoders for the scope fallback (+1), the untranslated-copy exclusion
and disables (+4), and test seams (+3); the protocol-4 comment in `serviceProtocol.ts` and the
`unenv` pin went.

After the `v0.1.14` sync (`T3O-152`): **508 markers across 181 upstream-owned files**, from 513
across 184 on `t3o` just before it. Gone: fork expectations inside tests upstream's cull
deleted (`DesktopClerk`, `DesktopPreReadyPlatform`, `McpHttpServer`, `GitHubPullRequestApi`,
`build-desktop-artifact`, `appearanceFonts`, the settings nav composition test) and the `T3O-90`
ledger seam upstream now covers. New: fork expectations in upstream's new tests (the AppImage
handler path, the ledger's cache split, the board merge guard's `SqlClient`).

After the `v0.1.15` sync (`T3O-26`): **506 markers across 179 files the tag also has**
(`git grep T3o:` on `*.ts`, `*.tsx`, `*.md`, `*.css`), from 503 across 179 on `t3o` just before.
`protocol.ts` lost its marker because upstream's `preferProcessExit` replaced the fork helper.
The wire-benchmark harness gained one. `T3o (` comments were re-seated by hand and are not in
this count.

For reference, the `v0.0.38` sync stood at 121 markers across 44 files. Counts recorded then that
differ from their rows in the table below:
`serverSettings.ts` 2 (indivisible settings keys), `GitHubCli.ts` 7 (board merge path),
`AppSidebarLayout.tsx` 3 (`isOnBoard`), `server.ts` 4 (+`BoardGitLayerLive`, retired by `T3O-47`),
`ChatView.tsx` 5
(+`chrome` prop), `contracts/orchestration.ts` 16 (+`RuntimeMode` re-export), `.gitignore` 1
(`!.plans/`), `AGENTS.md` 5 (+plans policy), `Sqlite.ts` 2 (`t3o-26` attach + board migrations),
`OrchestrationEventStore.ts` 7 (`t3o-26` retired-event replay), `server.test.ts` 1 and
`orphanedProviderSessionStartup.integration.test.ts` 2 (supervisor reactor mocks),
`OrchestrationEventStore.test.ts` 1.

T3O-17 added 2 markers, both in `OrchestrationEventStore.ts` (7 → 9): the import of the shared
command-id origin rule and the `inferActorKind` call that replaced its two inline prefix tests.
`contracts/commandOrigin.ts` is a new T3o-owned file exported under `contracts/index.ts`'s existing
board-schema marker. The board-side halves — the steer signal, the Stop handover and the sweep's
pending-turn guard — are all in board-owned files.

Brief attachments (`t3o-32`) added 6 markers: `contracts/assets.ts` 1, `AssetAccess.ts` 4 (import,
claims member, mint case, resolve branch) and `ws.ts` +1 (6). The upload, storage, claim and
manifest all live in board-owned files (`board/attachments.ts`, migration `032`).

Auto-merge's structured refusal probe (`T3O-38`) added 12 markers across 9 upstream-owned files,
all of them the same shape as the `t3o-16` merge path they sat beside. **`T3O-47` removed every one
of them**, along with the `t3o-16` merge path itself: the probe now reads upstream's
`PullRequestService.detail`. What survives is one marker in each of `contracts/pullRequest.ts`,
`PullRequestProvider.ts` and `PullRequestService.ts`, all three the same optional `headSha`
field (retired on the `v0.1.0` sync, which carries it natively). Everything the board DOES with the answer was already in fork-owned files and stayed there:
the mapper (`board/boardMergeState.ts`, which replaces `sourceControl/gitHubMergeState.ts` and
`sourceControl/forgejoMergeState.ts`), the classifier (`board/autoMergeClassification.ts`), the
gateway (`board/BoardPullRequestGateway.ts`) and the reactor.

Pinning `gh` to the project's origin repository (`T3O-48`) touched 2 upstream-owned files. By the
census metric (`git grep -c "T3o:"`): `GitHubCli.ts` 10 → 18 and `GitHubSourceControlProvider.ts`
1 → 3. `T3O-47` then took `GitHubCli.ts` to 6 and `GitHubSourceControlProvider.ts` to 2, because
the `pr merge` and merge-state `pr view` invocations it pinned no longer exist here — upstream's
`GitHubPullRequestCli.repositoryArgs` pins those itself.

`GitHubCli.ts` carries the import, the `repository` member on the service interface, and one marker
per remaining `gh` invocation — `pr list`, `pr view`, `pr create`, `pr checkout` and `repo view`.
`GitHubSourceControlProvider.ts` carries the import and the non-open list path, which builds its
own args and calls `execute` directly. The parser and both arg helpers are in the new fork-owned
`sourceControl/githubRemote.ts`, which mirrors `forgejoRemote.ts`; `ForgejoCli.ts` already pinned
its own repository and needed nothing.

`repo view` is the odd one out, the same way it is for Forgejo: it takes the repository
POSITIONALLY and has no `--repo` flag, so `gitHubRepositoryPositionalArgs` flattens the pair into
the one argument the command accepts. Both forms are host-QUALIFIED (`github.com/owner/repo`),
matching upstream's own `GitHubPullRequestCli.repositoryArgs`, so a GHES repository cannot collide
with a same-named repository on github.com. An unresolved remote adds no argument at all, leaving
every invocation byte-identical to what it was before.

The bug this closed: `gh` resolves the base repository itself when no `--repo` is given, and its
rule PREFERS a remote literally named `upstream`. This repository gained that remote during the
`t3o-31` sync, so from then on every board pull request lookup asked `pingdotgg/t3code` and
truthfully answered "no pull request" — and a Merge click would have merged upstream's PR of the
same number. The rule the card settled: **T3 Code acts on the project's `origin` remote, always**,
the same default as plain `git push`, with no `gh repo set-default` read and no fallback to gh's own
guess. `SourceControlProviderRegistry.selectProviderContext` already resolves an origin-preferring
context; only the GitHub provider was ignoring it.

**The same bug one level up (`T3O-24`).** Upstream's `RepositoryIdentityResolver.pickPrimaryRemote`
prefers `upstream` over `origin` on purpose: a contributor-style fork opens its pull requests
against upstream. Once `T3O-47` routed the board through `apps/server/src/pullRequest/`, which
addresses a project by that identity, Merge on a T3o card targeted `pingdotgg/t3code#N` and linking
the fork's own pull request was refused. The resolver is left alone, because changing it would
regress those contributor forks. Instead the board resolves its own repository from `origin` in
`board/boardRepository.ts` and passes `host` on every `PullRequestService` reference, which routes
an explicitly hosted repository. One marker in `PullRequestService.requireProject` makes that route
prefer the referencing project's own checkout over the first one on the host, so the fork's pull
requests run with that project's credentials. Card keys restart, so a board branch can carry an
earlier card's closed pull request. A marker in `GitManager.findLatestPrForHeadContext` therefore
picks the PR that closed last when none is open, not the one updated last. A late comment on the
earlier PR would otherwise win. The Threads view's Pull Requests page
still follows the identity. Board worktrees also get `remote.origin.gh-resolved=base` at worktree
scope when a repo has several remotes and no `gh` default, so agents' own `gh pr create` opens on
origin too. That turns on `extensions.worktreeConfig` in the shared config, which outlives the
worktree, so it is done only at `core.repositoryformatversion` 0, where no tool can refuse the repo
over it. The pin runs on every build-mode spawn as well as at provisioning, so a worktree that
predates it is pinned before its next agent runs.

Per-project GitHub token overrides (`t3o-34`, see [gitenv](./gitenv.md)) added 15 markers across 7
upstream-owned files: `config.ts` 2 (import + `initGitenv` in `make`, which only `pair` still reaches),
`cli/config.ts` 2 (import + `initGitenv` at the end of `resolveServerConfig`, the real server boot
path), `vcs/VcsProcess.ts` 3
(import, `gh` env merge in `run`, exact-value scrub in `safeProcessOutput`),
`vcs/GitVcsDriverCore.ts` 2 (import + env spread in the git spawn), `Layers/ClaudeAdapter.ts` 2,
`acp/AcpSessionRuntime.ts` 2 and `Layers/CodexSessionRuntime.ts` 2 (import + env merge at each
agent-session spawn). All the logic lives in the new `sourceControl/gitenv.ts`; every seam is an
import or a one-expression env merge.

`T3O-67` extended gitenv to the server's own GitHub API calls, which since `v0.1.0` carry the merge
and every PR read over HTTP rather than through `gh`. It added 14 markers across 5 upstream-owned
files. Since the `v0.1.3` sync they sit, in `packages/source-control-github`, in
`GitHubRequestPolicy.ts` 3 (import, the delegating check in `credential`, and a 401 that leaves the
ambient cache alone when the gitenv token was refused), `gitHubGraphQlClient.ts` 2 (import + the
gitenv entry in `batchKey`, which every aliased GitHub read uses), `GitHubPullRequestProvider.ts` 2
and `GitHubSourceControlProvider.ts` 2 (import + the wrapped return); in `apps/server`, `pullRequest/PullRequestService.ts` 3 (import + the
cross-repository search and stats batches split by gitenv identity). The logic lives in the new
`t3oGitenvCredential.ts`; the token lookup is `gitenvToken` in `@t3tools/shared/gitenv`. The
listing's viewer is still resolved once per host, so with a gitenv project on github.com the
involvement filter ("mine", "review requested") uses whichever identity answered first.

`T3O-58` keyed gitenv by GitHub owner and repo as well as folder, with no new seam for that: every
existing seam reads through `gitenvToken`/`withGitenvTokenEnv`. It added 12 markers across 6
upstream-owned files: `GitHubCredentials.ts` 2 (import + the `gh auth token` cache key ending
with the project's main checkout, which `fromGh` runs from), `GitHubCredentials.test.ts` 1 (that
case), `source-control-github/src/server/driver.ts` 2 and `source-control-core/src/server/driver.ts`
2 (the optional `t3oProjectTokens` member Settings reads, so the check goes through the one
GitHub request path and its quota), `apps/server/vite.config.ts` 1 (the `t3oGitCredential` bundle
entry) and `SourceControlSettings.tsx` 2 (import + the Project tokens section). The logic lives
in `t3oProjectTokens.ts`, `t3oGitenvCredential.ts`, `apps/server/src/t3o/gitCredential.ts` and
`scripts/lib/t3o-git-shims.ts`.

Making the board primary (`T3O-34`) added 7 markers across 3 upstream-owned files:
`__root.tsx` 2 (import + the cold-start guard), `pair.tsx` 3 (import + the two pairing exits) and
`SidebarChrome.tsx` 2 (import + the mode-tabs slot). `SidebarChrome.tsx` was pristine upstream
before this card, so its two rows are new rather than restored. Every seam is an import or a
one-expression delegation; the redirect rule, the fit measurement and the corner menu all live in
board-owned files (`boardHomeRedirect.ts`, `modeTabsSlot.ts`, `BoardModeTabsSidebarSlot.tsx`,
`BoardUtilityMenu.tsx`). The corner menu deliberately **mounts** upstream's `SidebarUtilityMenu`
rather than seaming into it, so the board and the sidebar footer cannot drift apart.

The **unified status palette** (see [Status colours](./status-colours.md)) added 12 markers across
9 upstream-owned files, 8 of them newly marked: `apps/web/src/index.css` 3 (the `--attention`
token), `Sidebar.logic.ts` 1 and `Sidebar.tsx` 2 (thread status pills), `ComposerBanner.tsx` 1 (the
`attention` banner variant) and `ChatComposer.tsx` 3 (+1, the question drawer's variant), plus four
on mobile: `threadPresentation.ts` 1, `thread-list-v2-items.tsx` 1, `widgets/AgentActivity.tsx` 1
and `scripts/generate-uniwind-themes.mts` 1. Every one is a colour-class or token swap — no logic
moved, so all 12 are frozen one-line edits rather than growable seams.

**Forgejo support** (`t3o-28`) once added 26 markers across 13 upstream-owned files (plus 12 in
four test files), all of them a kind literal, a registration, an icon or a label. **All retired on
the `v0.0.42` sync (`T3O-46`)**, when upstream shipped its own Forgejo/Gitea support at the same
paths. The two markers that survived it — the board's merge seams on
`ForgejoSourceControlProvider.ts`, backed by fork-owned `sourceControl/forgejoMerge.ts` +
`forgejoMergeState.ts` — went with `T3O-47`. **The fork now carries no Forgejo code at all.**

---

After the `v0.1.0` sync (`T3O-59`): **150 markers across 70 upstream-owned files**. The v1
seams went with their files (`OrchestrationEventStore.ts`, `persistence/Layers/Sqlite.ts`,
`contracts/orchestration.ts`, `GitHubCli.ts`, `GitHubPullRequestCli.ts`, the v1 provider runtimes,
`server.test.ts`); the inventory's rows for them are replaced by the new homes listed there.

## Seam inventory

Maintained by hand. Every row is one seam in an upstream-owned file: one marker, or the few
adjacent markers of a single edit (an import and its call, `AGENTS.md`'s fork block). Markers in the
`T3o (T3O-N):` form and marked fork test expectations count too. After an upstream merge, every
upstream-owned file `rg -l "T3o"` finds should have its rows here; a marker that vanished is a seam a
conflict resolution silently dropped.

New files are **not** listed — they are ours and they never conflict. Only insertions into
upstream-owned files belong here. (Board-owned files also carry `T3o` headers; they are outside
this inventory.)

Shapes marked **frozen** are once-only edits that never grow again; every other seam is a
predicate, spread, injected factory call, or re-export whose growth happens inside board-owned
files (see [Seam grammar](#seam-grammar-since-t3o-02a)).

| File                                                                            | Spec              | Reason                                                                                                                                                                                                                             | Shape                                                                        |
| ------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `AGENTS.md`                                                                     | `t3o-01`          | Fork status, branch topology, seam rules                                                                                                                                                                                           | Self-contained block at the top                                              |
| `AGENTS.md`                                                                     | `t3o-01`          | Rebase-target note (`t3o`, not `main`) in upstream's PR guidance                                                                                                                                                                   | one-line edit (frozen)                                                       |
| `AGENTS.md`                                                                     | `t3o-01`          | PR-target rule (`t3o`, never `main`) in upstream's PR guidance                                                                                                                                                                     | one-line edit (frozen)                                                       |
| `README.md`                                                                     | `t3o-01`          | Fork section: what T3o is, and that registries and installers give upstream                                                                                                                                                        | Self-contained block                                                         |
| `.gitignore`                                                                    | `t3o-01`          | `!.plans/` re-includes the fork's tracked plans under upstream's ignore                                                                                                                                                            | one-line edit (frozen)                                                       |
| `.gitignore`                                                                    | `npm pack`        | `dist-npm/` ignores `scripts/t3o-pack.mjs` tarballs                                                                                                                                                                                | one-line append (frozen)                                                     |
| `.gitignore`                                                                    | `T3O-66`          | `apps/web/.t3o-release.json` ignores the build stamp `t3o-service.mjs` writes before building                                                                                                                                      | one-line append (frozen)                                                     |
| `apps/server/src/persistence/Sqlite.ts`                                         | `T3O-59`          | Import the board database boot                                                                                                                                                                                                     | one-line append (import)                                                     |
| `apps/server/src/persistence/Sqlite.ts`                                         | `ledger split`    | Attach `boards.sqlite`, keep its pre-v2 copy and heal legacy layouts before upstream migrations (`withBoardDatabase()` wraps `migrate`)                                                                                            | one-line append (delegating call)                                            |
| `apps/server/src/persistence/Sqlite.ts`                                         | `ledger split`    | Board work counts as pending on the CLI lock path (`hasPendingBoardMigrations()`)                                                                                                                                                  | one-line append (delegating call)                                            |
| `apps/server/scripts/t3-sqlite-state.ts`                                        | `t3o-26`          | The state tool attaches `boards.sqlite`, so `board_*` queries resolve                                                                                                                                                              | import + one delegating call                                                 |
| `packages/contracts/src/settings.ts`                                            | `T3O-76`          | `boardNotifications` client setting (shape in `boardNotifications.ts`), its patch entry and the import                                                                                                                             | import + two single-field appends                                            |
| `apps/web/src/appInit.tsx`                                                      | `T3O-76`          | Import and start `startBoardCardNotifications` beside upstream's thread notifications                                                                                                                                              | import + one-line delegating call                                            |
| `apps/web/src/components/settings/SettingsPanels.tsx`                           | `T3O-76`          | Import and render `BoardNotificationSettings` in the Notifications section                                                                                                                                                         | import + one-line render                                                     |
| `apps/web/src/threadNotifications.ts`                                           | `T3O-76`          | Card alerts share the badge (`setBoardNotificationBadge` adds to the thread count) and a hashed card tag                                                                                                                           | self-contained block; `setNotificationBadge` draws the sum                   |
| `apps/web/src/components/ThreadNotificationCoordinator.tsx`                     | `T3O-76`          | `present()` skips routine alerts for card threads the board mutes (`isBoardRoutineThreadAlertMuted`)                                                                                                                               | import + one-line early return                                               |
| `apps/web/src/components/ThreadNotificationCoordinator.badge.browser.test.ts`   | `T3O-76`          | A muted card thread's completion stays silent; its question still alerts                                                                                                                                                           | one marked test                                                              |
| `apps/web/src/threadNotifications.test.ts`                                      | `T3O-76`          | The badge draws thread plus card alerts                                                                                                                                                                                            | one marked test                                                              |
| `apps/server/src/server.ts`                                                     | `T3O-59`          | Import the board's server layer                                                                                                                                                                                                    | one-line append (import)                                                     |
| `apps/server/src/server.ts`                                                     | `T3O-59`          | `BoardServerLive` joins `layerRuntimeCoreDependenciesBase`, given the PR service, projection store and upstream's own `layerEventSink`                                                                                             | one merge entry (delegating layer)                                           |
| `apps/server/src/server.ts`                                                     | `T3O-59`          | Import the service types `runServer`'s annotation names                                                                                                                                                                            | type-only imports                                                            |
| `apps/server/src/server.ts`                                                     | `T3O-59`          | `runServer` carries an explicit type: with the board's RPCs in `WsRpcGroup` the CLI's inference otherwise gives up as `any`                                                                                                        | annotation (frozen)                                                          |
| `apps/server/src/server.ts`                                                     | `T3O-84`          | `installBoardTunnelSeam(server)` on the Node HTTP server: the worker tunnel, the join endpoint and the browser proxy to workers are byte pipes Effect's router can't carry (`board/tunnel/upgradeSeam.ts`)                         | import + one call (wraps `emit`)                                             |
| `apps/server/src/serverRuntimeStartup.ts`                                       | `T3O-59`          | Import `startBoardSupervisor`                                                                                                                                                                                                      | one-line append (import)                                                     |
| `apps/server/src/serverRuntimeStartup.ts`                                       | `t3o-10`          | Start the supervisor once v2 recovery has settled the runs a restart killed                                                                                                                                                        | one-line append (delegating call)                                            |
| `apps/server/src/serverRuntimeStartup.autoPull.test.ts`                         | `t3o-10`          | Import and mock `SupervisorReactor`, which startup now starts                                                                                                                                                                      | import + one mock layer                                                      |
| `apps/server/src/mcp/McpInvocationContext.ts`                                   | `t3o-08`          | `"board"` joins `ALL_MCP_CAPABILITIES` (D3)                                                                                                                                                                                        | list append                                                                  |
| `apps/server/src/mcp/McpHttpServer.ts`                                          | `t3o-08`          | Import the board toolkit and its declared handlers                                                                                                                                                                                 | one-line append (import)                                                     |
| `apps/server/src/mcp/McpHttpServer.ts`                                          | `t3o-08`          | `toolkitRegistration(BoardToolkit, BoardToolkitHandlersLive)` merges into `layerTools` inside `layerMcpTransport`, so the budget test still measures stock tools only (D3)                                                         | one merge entry                                                              |
| `apps/server/src/usage/UsageService.ts`                                         | `T3O-77`          | `currentRates` hands the board the rate table and price overrides it prices each finished turn with (`board/ports/BoardUsagePricing.live.ts`)                                                                                      | one service method                                                           |
| `apps/web/src/components/chat/TraitsPicker.tsx`                                 | `T3O-79`          | Export `TraitsMenuContent` for the board's model-row controls menu                                                                                                                                                                 | export                                                                       |
| `apps/web/src/providerInstances.ts`                                             | `T3O-79`          | Export `sortProviderInstanceEntries` for the board's model pickers                                                                                                                                                                 | export                                                                       |
| `packages/client-runtime/src/state/runtime.ts`                                  | `T3O-79`          | Export `environmentRpcKey` for `board.ts`'s query families                                                                                                                                                                         | export                                                                       |
| `apps/server/src/serverRuntimeStartup.test.ts`                                  | `t3o-10`          | Startup starts the board supervisor; mocked, not this test's subject                                                                                                                                                               | import + one mock layer                                                      |
| `apps/server/src/ws.test.ts`                                                    | `t3o-04`          | The board's RPC handlers join the server group; their services are mocked                                                                                                                                                          | imports + mock layers                                                        |
| `apps/server/src/observability/RpcInstrumentation.ts`                           | `T3O-59`          | Import `BOARD_RPC_AGGREGATES`                                                                                                                                                                                                      | one-line append (import)                                                     |
| `apps/server/src/observability/RpcInstrumentation.ts`                           | `T3O-59`          | Board RPCs carry the `board` aggregate label                                                                                                                                                                                       | registry spread                                                              |
| `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`                  | `t3o-34`          | Import `withGitenvTokenEnv`; the Claude query options take the project's token                                                                                                                                                     | import + one wrapped expression                                              |
| `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`                   | `t3o-34`          | Import `withGitenvTokenEnv`; the Codex app-server spawn takes the project's token                                                                                                                                                  | import + one wrapped expression                                              |
| `apps/server/src/orchestration-v2/ThreadSettlementService.ts`                   | `T3O-72`          | Import `isBoardKeptWorktree` and capture `SqlClient`; a settle in a worktree the board keeps skips `runOnSettle` (the retirer runs it once) after its stop-on-settle terminals close                                               | import + one early return                                                    |
| `apps/server/src/storageCleanup.ts`                                             | `T3O-72`          | Import `boardKeptWorktrees`; the worktree sweep keeps any worktree a card still uses, or a central board provisioned on this worker                                                                                                | import + one read + one keep                                                 |
| `packages/provider-acp/src/server/AcpSessionRuntime.ts`                         | `t3o-34`          | Import `withGitenvTokenEnv`; the ACP spawn environment takes the project's token                                                                                                                                                   | import + one wrapped expression                                              |
| `apps/server/src/config.ts`                                                     | `t3o-34`          | Import `initGitenv`; `make` points it at the state dir (only `pair` reaches this)                                                                                                                                                  | import + one delegating call                                                 |
| `apps/server/src/cli/config.ts`                                                 | `t3o-34`          | Import `initGitenv`; `resolveServerConfig` points it at the state dir (every server boot)                                                                                                                                          | import + one delegating call                                                 |
| `apps/server/src/cli/config.test.ts`                                            | `t3o-34`          | The resolver initialises gitenv, not only `ServerConfig.layer`                                                                                                                                                                     | fork test                                                                    |
| `apps/server/src/vcs/VcsProcess.ts`                                             | `t3o-34`          | Import the gitenv helpers; `gh` takes the project's token unless the caller pinned one                                                                                                                                             | import + one env merge                                                       |
| `apps/server/src/vcs/VcsProcess.ts`                                             | `t3o-34`          | `safeProcessOutput` also scrubs the exact gitenv token values                                                                                                                                                                      | one delegating call                                                          |
| `apps/server/src/vcs/GitVcsDriverCore.ts`                                       | `t3o-34`          | Import `gitenvTokenEnv`; git subprocesses take the project's token, merged last                                                                                                                                                    | import + one env spread                                                      |
| `packages/source-control-github/src/server/gitHubRepositoryResolution.ts`       | `T3O-48`          | Import `t3oOriginRepository`; act on `origin`, never gh's `upstream` preference                                                                                                                                                    | import + one delegating early return                                         |
| `packages/source-control-github/src/server/GitHubPullRequestApi.ts`             | `T3O-8`, `T3O-54` | Import the scope fallback and add its operations to the client group; the core detail read runs through `readCoreWithScopeFallback`, the summary read through `readSummariesWithScopeFallback` with a rollup-free batched resolver | import + group entry + wrapped detail read + resolver + wrapped summary read |
| `packages/source-control-github/src/server/GitHubRequestPolicy.ts`              | `T3O-67`          | Import the gitenv helpers; `credential` asks gitenv after a pinned credential; a refused gitenv token keeps the ambient cache                                                                                                      | import + early return + wrapped invalidate                                   |
| `packages/source-control-github/src/server/gitHubGraphQlClient.ts`              | `T3O-67`          | Import `t3oGitenvBatchKey`; `batchKey`, which every aliased GitHub read uses, separates gitenv projects                                                                                                                            | import + one key entry                                                       |
| `apps/server/src/pullRequest/PullRequestService.ts`                             | `T3O-67`          | Import `gitenvToken`; cross-repository search and stats batches are split by gitenv identity                                                                                                                                       | import + two key suffixes                                                    |
| `packages/source-control-github/src/server/GitHubPullRequestProvider.ts`        | `T3O-67`          | Import `t3oWithGitenvProject`; every provider call runs under its `cwd`'s gitenv project                                                                                                                                           | import + one wrapped return                                                  |
| `packages/source-control-github/src/server/GitHubSourceControlProvider.ts`      | `T3O-67`          | Import the gitenv helpers; calls run under their `cwd`'s gitenv project                                                                                                                                                            | import + wrapped return                                                      |
| `packages/source-control-github/src/server/GitHubCredentials.ts`                | `T3O-58`          | Import `t3oGhWorkingDirectory`; `gh auth token` runs from the project's main checkout, which ends the cache key                                                                                                                    | import + cwd parameter + cache key                                           |
| `packages/source-control-github/src/server/GitHubCredentials.test.ts`           | `T3O-58`          | `gh` runs from each project's checkout and caches per project                                                                                                                                                                      | fork test                                                                    |
| `packages/source-control-github/src/server/driver.ts`                           | `T3O-58`          | Import `t3oProjectTokens`; the instance carries Settings' project token check                                                                                                                                                      | import + one member                                                          |
| `packages/source-control-core/src/server/driver.ts`                             | `T3O-58`          | Optional `t3oProjectTokens` on the driver instance, and its input type                                                                                                                                                             | one member + one interface                                                   |
| `apps/server/vite.config.ts`                                                    | `T3O-58`          | `src/t3oGitCredential.ts` is a bundle entry, built to `dist/t3oGitCredential.mjs`                                                                                                                                                  | one entry                                                                    |
| `apps/web/vite.config.ts`                                                       | `T3O-66`          | Import `t3oReleaseDefine` and spread it into `define` (`import.meta.env.T3O_RELEASE`)                                                                                                                                              | import + one spread                                                          |
| `apps/web/src/components/settings/SettingsPanels.tsx`                           | `T3O-66`          | Import `T3oReleaseInfo`/`T3oReleaseDescription`; the browser About row shows the T3o release and a newer-release notice instead of upstream's `APP_VERSION`                                                                        | import + two props on one row                                                |
| `apps/web/src/components/settings/SourceControlSettings.tsx`                    | `T3O-58`          | Import and render `T3oProjectTokensSection`                                                                                                                                                                                        | import + one element                                                         |
| `packages/source-control-github/src/server/GitHubSourceControlProvider.test.ts` | `T3O-48`          | Three upstream assertions expect `origin` where gh would pick `upstream`                                                                                                                                                           | marked fork expectation                                                      |
| `packages/contracts/src/vcs.ts`                                                 | `T3O-8`           | `missing-scope` failure kind and its message: a scope refusal is not a missing resource                                                                                                                                            | literal member + one ternary branch                                          |
| `apps/server/src/vcs/VcsProcess.ts`                                             | `T3O-8`           | A GitHub scope or fine-grained refusal classifies as `missing-scope`, not not-found                                                                                                                                                | one predicate branch                                                         |
| `apps/server/src/vcs/VcsProcess.test.ts`                                        | `T3O-8`           | Both refusal shapes classify as `missing-scope`                                                                                                                                                                                    | fork tests                                                                   |
| `packages/source-control-gitlab/src/server/GitLabCli.ts`                        | `T3O-8`           | `missing-scope` joins the exhaustive switch; glab never reports it                                                                                                                                                                 | one `case` label                                                             |
| `packages/contracts/src/pullRequest.ts`                                         | `T3O-8`           | `checksUnread` on `PullRequestDetail`: empty `checks` means "could not look"                                                                                                                                                       | one optional field                                                           |
| `packages/source-control-core/src/server/PullRequestProvider.ts`                | `T3O-8`           | `checksUnread` on the provider detail                                                                                                                                                                                              | one optional field                                                           |
| `packages/source-control-github/src/server/gitHubPullRequestJson.ts`            | `T3O-8`           | `checksUnread` on the decoded GitHub detail                                                                                                                                                                                        | one optional field                                                           |
| `apps/server/src/pullRequest/PullRequestService.ts`                             | `T3O-8`           | `checksUnread` carried through to the detail                                                                                                                                                                                       | one conditional spread                                                       |
| `packages/source-control-github/src/server/GitHubPullRequestApi.test.ts`        | `T3O-54`          | A token refused the Checks permission still reads the batch, minus the rollup                                                                                                                                                      | fork test                                                                    |
| `packages/source-control-github/src/server/GitHubPullRequestApi.test.ts`        | `T3O-8`           | Upstream's "check path" no-retry case skips the detail read, which the fork retries without the rollup                                                                                                                             | one filtered list                                                            |
| `apps/server/src/pullRequest/PullRequestService.ts`                             | `T3O-24`          | `requireProject` prefers the referencing project's own checkout on the host                                                                                                                                                        | one `??` fallback                                                            |
| `apps/server/src/pullRequest/PullRequestService.test.ts`                        | `T3O-24`          | A hosted reference routes through the referencing project                                                                                                                                                                          | fork test                                                                    |
| `apps/server/src/git/GitManager.ts`                                             | `T3O-24`          | With no open PR, a reused branch's latest PR is the one that closed last                                                                                                                                                           | one `Order` + one sort                                                       |
| `apps/server/src/git/GitManager.ts`                                             | `T3O-45`          | A skip that never reached the forge (`askedForge: false`) is not cached                                                                                                                                                            | one field + one TTL guard                                                    |
| `apps/server/src/git/GitManager.ts`                                             | `T3O-119`         | A renamed or transferred repository's PR matches once the forge confirms its current name (`t3oRenamedRepository.ts`). Gap: Threads' `pullRequestMatchesProject` still compares the PR URL's new name with the stale remote        | one import + one matcher + two guards                                        |
| `apps/server/src/sourceControl/SourceControlProviderRegistry.ts`                | `T3O-148`         | `refreshRemotes` forgets cached remote verdicts, so a forced board lookup notices a repaired forge login                                                                                                                           | one service method                                                           |
| `apps/server/src/sourceControl/SourceControlProviderRegistry.test.ts`           | `T3O-148`         | `refreshRemotes` makes a cached unknown host ask again                                                                                                                                                                             | fork test                                                                    |
| `apps/server/src/git/GitManager.test.ts`                                        | `T3O-148`         | The registry double carries `refreshRemotes`                                                                                                                                                                                       | one line                                                                     |
| `apps/server/src/git/GitManager.test.ts`                                        | `T3O-24`          | A reused branch's latest PR is the one that closed last                                                                                                                                                                            | fork test                                                                    |
| `apps/server/src/git/GitManager.test.ts`                                        | `T3O-45`          | An unpublished branch's skip does not occupy the forge cache                                                                                                                                                                       | fork test                                                                    |
| `apps/server/src/git/GitManager.test.ts`                                        | `T3O-119`         | A renamed repository's PR is found, opened as existing, and confirmed only by the forge                                                                                                                                            | fork tests                                                                   |
| `apps/server/src/git/GitManager.test.ts`                                        | `T3O-48`          | "Check again" gets past the failure backoff                                                                                                                                                                                        | fork test                                                                    |
| `packages/contracts/src/project.ts`                                             | `T3O-23`          | `runOnWorktreeRemove` on a stored `ProjectScript`                                                                                                                                                                                  | one-line append (field)                                                      |
| `packages/shared/src/projectScripts.ts`                                         | `T3O-23`          | `(teardown)` menu label, mirroring `(setup)` (moved from mobile `terminalMenu.ts`)                                                                                                                                                 | one-line append                                                              |
| `packages/shared/src/AgentScope.ts`                                             | `T3O-87`          | Optional `controlGroup(threadId)` member, and its default answering null, so measured actuals can read a thread's own scope                                                                                                        | one optional member + one default line                                       |
| `apps/server/src/process/agentScope.ts`                                         | `T3O-87`          | `controlGroup` delegates to `board/actuals/agentScopeControlGroup.ts` with the private `scopeByThread` entry; a shared (Codex) scope answers null                                                                                  | import + one delegating line                                                 |
| `apps/web/src/components/ChatView.tsx`                                          | `t3o-05`          | Import `BoardModeTabs`                                                                                                                                                                                                             | one-line append (import)                                                     |
| `apps/web/src/components/ChatView.tsx`                                          | `t3o-05`          | Threads/Board mode tabs before the breadcrumb (D1 shell tab)                                                                                                                                                                       | one-line append (delegating element)                                         |
| `apps/web/src/components/ChatView.tsx`                                          | `t3o-06`          | `ChatViewChrome` type and `chrome` prop (default `"full"`); `"embedded"` for the card modal                                                                                                                                        | one type + one destructured default                                          |
| `apps/web/src/components/ChatView.tsx`                                          | `t3o-06`          | Embedded chat hides the worktree/branch strip                                                                                                                                                                                      | one boolean                                                                  |
| `apps/web/src/components/ChatView.tsx`                                          | `t3o-06`          | Embedded chat renders no workspace top bar                                                                                                                                                                                         | one conditional wrap                                                         |
| `apps/web/src/components/NoActiveThreadState.tsx`                               | `t3o-05`          | Import `BoardModeTabs`                                                                                                                                                                                                             | one-line append (import)                                                     |
| `apps/web/src/components/NoActiveThreadState.tsx`                               | `t3o-05`          | Mode tabs in the no-thread top bar (Board entry must survive it)                                                                                                                                                                   | one-line append (delegating element)                                         |
| `apps/web/src/components/AppSidebarLayout.tsx`                                  | `t3o-05`          | `isOnBoard`: no thread sidebar (beside upstream's `showSidebar`) and no sidebar toggle on the board                                                                                                                                | one derived boolean + two conditional wraps                                  |
| `apps/web/src/components/sidebar/SidebarChrome.tsx`                             | `T3O-34`          | Import `BoardModeTabsSidebarSlot`                                                                                                                                                                                                  | one-line append (import)                                                     |
| `apps/web/src/components/sidebar/SidebarChrome.tsx`                             | `T3O-34`          | Mode-tabs slot in the sidebar header (measures its own fit)                                                                                                                                                                        | one-line append (delegating element)                                         |
| `apps/web/src/components/sidebar/SidebarChrome.tsx`                             | `T3O-34`          | `SidebarUtilityMenu` exported for the board corner menu                                                                                                                                                                            | one `export` keyword                                                         |
| `apps/web/src/routes/__root.tsx`                                                | `T3O-34`          | Import `redirectColdStartToBoard`                                                                                                                                                                                                  | one-line append (import)                                                     |
| `apps/web/src/routes/__root.tsx`                                                | `T3O-34`          | Cold start at `/` opens the board (D1); `/` stays threads home after                                                                                                                                                               | one-line append (delegating call, throws the redirect itself)                |
| `apps/web/src/appInit.tsx`                                                      | `T3O-65`          | Import `startTabIdentity`                                                                                                                                                                                                          | one-line append (import)                                                     |
| `apps/web/src/appInit.tsx`                                                      | `T3O-65`          | `startDocumentTitle` delegates to `startTabIdentity(router)`: tab title and favicon follow the open card or thread                                                                                                                 | body replaced by a delegating call (frozen)                                  |
| `apps/web/src/routes/pair.tsx`                                                  | `T3O-34`          | Import `resolvePairExitTarget`                                                                                                                                                                                                     | one-line append (import)                                                     |
| `apps/web/src/routes/pair.tsx`                                                  | `T3O-34`          | Already-paired client redirects to the board, not `/` (D2/D3)                                                                                                                                                                      | one-line edit (delegating call in the existing `redirect`)                   |
| `apps/web/src/routes/pair.tsx`                                                  | `T3O-34`          | Completed pairing navigates to the board, not `/` (D2/D3)                                                                                                                                                                          | one-line edit (delegating call in the existing `navigate`)                   |
| `apps/web/src/routes/welcome.tsx`                                               | `T3O-34`          | Import `resolveOnboardingExitTarget`; the Welcome page exits to the board (D2)                                                                                                                                                     | import + route context read + one delegating call                            |
| `apps/web/src/routes/_chat.settings.connections.tsx`                            | `T3O-63`          | Import `validateConnectionsSearch`; a board thread on a worker links here with the worker's address (`addHost`)                                                                                                                    | import + one `validateSearch` line                                           |
| `apps/web/src/components/settings/AddEnvironmentDialog.tsx`                     | `T3O-63`          | Import `useConnectionsAddHostPrefill`                                                                                                                                                                                              | one-line append (import)                                                     |
| `apps/web/src/components/settings/AddEnvironmentDialog.tsx`                     | `T3O-63`          | A board link's `addHost` opens Add environment, prefilled                                                                                                                                                                          | one delegating hook call                                                     |
| `packages/client-runtime/src/state/shell.ts`                                    | `t3o-02`          | Export board client state through `state/shell`                                                                                                                                                                                    | one-line append (re-export)                                                  |
| `packages/contracts/src/index.ts`                                               | `t3o-02`          | Export `board.ts`                                                                                                                                                                                                                  | one-line append (re-export)                                                  |
| `packages/contracts/src/rpc.ts`                                                 | `t3o-04`          | Import board RPC registries                                                                                                                                                                                                        | one-line append (import)                                                     |
| `packages/contracts/src/rpc.ts`                                                 | `t3o-04`          | Board methods join `WS_METHODS`                                                                                                                                                                                                    | registry spread (`BOARD_WS_METHODS`)                                         |
| `packages/contracts/src/rpc.ts`                                                 | `t3o-04`          | Board RPCs join `WsRpcGroup` (`RpcGroup.make` is variadic)                                                                                                                                                                         | registry spread (`BOARD_RPCS`)                                               |
| `apps/server/src/auth/RpcAuthorization.ts`                                      | `t3o-04`          | Import board RPC scope registry                                                                                                                                                                                                    | one-line append (import)                                                     |
| `apps/server/src/auth/RpcAuthorization.ts`                                      | `t3o-04`          | Board scopes join `RPC_REQUIRED_SCOPES`                                                                                                                                                                                            | registry spread (`BOARD_RPC_SCOPES`)                                         |
| `apps/server/src/ws.ts`                                                         | `t3o-04`          | Import board RPC handler factory and `SupervisorReactor`                                                                                                                                                                           | import block                                                                 |
| `apps/server/src/ws.ts`                                                         | `t3o-04`          | Board RPC handlers join the `toLayer` handler record                                                                                                                                                                               | spread (injected factory call, `boardRpcHandlers(deps)`)                     |
| `apps/server/src/ws.ts`                                                         | `t3o-04`          | Resolve `SupervisorReactor`; the board's pull-request actions run through it                                                                                                                                                       | one-line append (service yield)                                              |
| `apps/server/src/ws.ts`                                                         | `t3o-32`          | `board-attachment` asset resources mint like chat attachments                                                                                                                                                                      | one-line predicate widening (frozen)                                         |
| `packages/contracts/src/assets.ts`                                              | `t3o-32`          | `board-attachment` member of `AssetResource` (card folder + filename)                                                                                                                                                              | union member (frozen)                                                        |
| `apps/server/src/assets/AssetAccess.ts`                                         | `t3o-32`          | Import the board attachment path resolver                                                                                                                                                                                          | one-line append (import)                                                     |
| `apps/server/src/assets/AssetAccess.ts`                                         | `t3o-32`          | Import `SAFE_IMAGE_FILE_EXTENSIONS` for the board attachment's inline disposition                                                                                                                                                  | one-line append (import)                                                     |
| `apps/server/src/assets/AssetAccess.ts`                                         | `t3o-32`          | `board-attachment` claims member (card folder + filename, download/mime)                                                                                                                                                           | union member (frozen)                                                        |
| `apps/server/src/assets/AssetAccess.ts`                                         | `t3o-32`          | `issueAssetUrl` mints a board attachment (same disposition rules as `attachment`)                                                                                                                                                  | `case` delegating to the board resolver                                      |
| `apps/server/src/assets/AssetAccess.ts`                                         | `t3o-32`          | `resolveAsset` serves a board attachment from the card folder                                                                                                                                                                      | predicate branch delegating to the board resolver                            |
| `packages/client-runtime/src/rpc/client.ts`                                     | `t3o-04`          | Import board subscription tag type                                                                                                                                                                                                 | one-line append (type import)                                                |
| `packages/client-runtime/src/rpc/client.ts`                                     | `t3o-04`          | Board tags join `EnvironmentSubscriptionRpcTag`                                                                                                                                                                                    | one-line union member (`BoardSubscriptionRpcTag`, grows in board.ts)         |
| `packages/contracts/src/settings.ts`                                            | `t3o-07`          | Import `BoardSettings` / `BoardSettingsPatch` from board.ts                                                                                                                                                                        | one-line append (import)                                                     |
| `packages/contracts/src/settings.ts`                                            | `t3o-07`          | `board` field on `ServerSettings` (D10)                                                                                                                                                                                            | one-line append, single field (frozen; shape grows in `BoardSettings`)       |
| `packages/contracts/src/settings.ts`                                            | `t3o-07`          | `board` field on `ServerSettingsPatch` (D10)                                                                                                                                                                                       | one-line append, single field (frozen; whole-map, merged by `deepMerge`)     |
| `apps/server/src/serverSettings.ts`                                             | `t3o-15`          | `INDIVISIBLE_SETTINGS_KEYS`: board settings are written whole, never diffed field-wise                                                                                                                                             | one block + one branch                                                       |
| `apps/server/src/serverSettings.test.ts`                                        | `t3o-07`          | `PositiveInt` import for the board settings write tests                                                                                                                                                                            | one-line append (import)                                                     |
| `packages/shared/src/serverSettings.test.ts`                                    | `t3o-15`          | `applyServerSettingsPatch` board settings tests (D4)                                                                                                                                                                               | fork tests                                                                   |
| `apps/web/src/components/settings/settingsSearch.ts`                            | `t3o-07`          | Import `BOARD_SETTINGS_SEARCH_ITEMS` from board-owned registry                                                                                                                                                                     | one-line append (import)                                                     |
| `apps/web/src/components/settings/settingsSearch.ts`                            | `t3o-07`          | `/settings/board` in `SettingsPath` union (single board page, D1)                                                                                                                                                                  | one-line union member (frozen)                                               |
| `apps/web/src/components/settings/settingsSearch.ts`                            | `t3o-07`          | Board label in `SETTINGS_SECTION_LABELS` (`SETTINGS_NAV_ITEMS` derives)                                                                                                                                                            | one-line record entry (frozen)                                               |
| `apps/web/src/components/settings/settingsSearch.ts`                            | `t3o-07`          | Board search items join `SETTINGS_SEARCH_ITEMS`                                                                                                                                                                                    | registry spread (`BOARD_SETTINGS_SEARCH_ITEMS`)                              |
| `apps/web/src/components/settings/settingsSearch.ts`                            | `T3O-46`          | `/settings/board` scope: the primary environment's settings at any selection                                                                                                                                                       | one-line record entry (frozen)                                               |
| `apps/web/src/components/settings/SettingsSidebarNav.tsx`                       | `t3o-07`          | `LayoutGridIcon` import for the board nav icon                                                                                                                                                                                     | one-line append (import)                                                     |
| `apps/web/src/components/settings/SettingsSidebarNav.tsx`                       | `t3o-07`          | Board icon in `SETTINGS_SECTION_ICONS`                                                                                                                                                                                             | one-line record entry (frozen)                                               |
| `apps/web/src/components/settings/SettingsSidebarNav.tsx`                       | `T3O-49`          | Board pipeline icon in `SETTINGS_SECTION_ICONS`                                                                                                                                                                                    | one-line record entry (frozen)                                               |
| `apps/web/src/components/settings/settingsSearch.ts`                            | `T3O-49`          | `/settings/board/pipeline` in `SettingsPath`, its label and its scope                                                                                                                                                              | one-line entries (frozen)                                                    |
| `apps/web/src/components/settings/SettingsBreadcrumb.tsx`                       | `T3O-49`          | Board settings pages label their breadcrumb (`boardSettingsBreadcrumbLabel`)                                                                                                                                                       | import + one-line fallback                                                   |
| `apps/server/src/mcp/McpSessionRegistry.ts`                                     | `t3o-08`          | Granted capability set gains `"board"` (D3)                                                                                                                                                                                        | one-line edit (frozen)                                                       |
| `apps/server/src/mcp/McpSessionRegistry.test.ts`                                | `t3o-08`          | Every thread session carries `"board"`                                                                                                                                                                                             | marked fork expectation                                                      |
| `apps/server/src/serviceLauncher.ts`                                            | `t3o-26`          | Update backup and restore cover every database in the state dir (`databaseBaseNames`), the online backup included (`T3O-102`)                                                                                                      | helpers + backup, online-backup and restore loops                            |
| `apps/server/src/serviceLauncher.test.ts`                                       | `t3o-26`          | Import and exercise the multi-database backup helpers; upstream's online-backup test seeds a `boards.sqlite`                                                                                                                       | import + fork tests                                                          |
| `docs/internals/07_server-updates.md`                                           | `t3o-26`          | "Every database, not just `state.sqlite`" section                                                                                                                                                                                  | Self-contained section                                                       |
| `apps/web/src/index.css`                                                        | `T3O-67`          | `@import` of `board/board-theme.css`, the board-only design tokens                                                                                                                                                                 | one import line                                                              |
| `apps/web/src/lib/utils.ts`                                                     | `T3O-67`          | `cn()` extends tailwind-merge with `mergeBoardTailwindTheme`, so board tokens merge by kind                                                                                                                                        | import + one argument                                                        |
| `vite.config.ts`                                                                | `T3O-45`          | Board files may not import upstream services that have a `board/ports/` port; shares `SERVER_FORGE_CLIENT_PATTERN` with upstream's server override                                                                                 | constants + one block + one upstream line                                    |
| `apps/server/vite.config.ts`                                                    | `T3O-45`          | Server tests split into `server` and a non-isolated, heap-capped `board` project (`src/testUtils/t3oBoardTestProject.ts`)                                                                                                          | one import + one `projects` line                                             |
| `apps/server/src/testUtils/gitConfig.setup.ts`                                  | `T3O-45`          | Apply the git env once per process: non-isolated projects re-run setup files per test file                                                                                                                                         | one guard                                                                    |
| `apps/server/src/testUtils/weightedShardSequencer.ts`                           | `T3O-45`          | `T3O_SHUFFLE_SEED` shuffles files within each project via `t3oShuffle.ts`                                                                                                                                                          | one import + one `sort` override                                             |
| `knip.jsonc`                                                                    | `T3O-62`          | `scripts/t3o-pack.mjs` is an entry: run by hand, never imported                                                                                                                                                                    | one entry line                                                               |
| `apps/server/src/ws.ts`                                                         | `T3O-23`          | Import the worktree retirer and its thread-delete delegate                                                                                                                                                                         | one-line append (import)                                                     |
| `apps/server/src/ws.ts`                                                         | `T3O-23`          | Resolve `WorktreeRetirer` for the RPC handlers                                                                                                                                                                                     | one-line append (service yield)                                              |
| `apps/server/src/ws.ts`                                                         | `T3O-23`          | `vcsRemoveWorktree` retires (stop, remove scripts) before the stock removal                                                                                                                                                        | one-line delegation (`retireRemovedThreadWorktree`), stock call passed in    |
| `packages/contracts/src/t3ProjectFile.ts`                                       | `T3O-23`          | `runOnWorktreeRemove` on a `t3.json` script                                                                                                                                                                                        | one optional field                                                           |
| `apps/web/src/projectScripts.ts`                                                | `T3O-23`          | `runOnWorktreeRemove` input, stored only when set; never the primary script                                                                                                                                                        | one field + one spread + predicate widening                                  |
| `apps/web/src/components/projectScriptEditor.tsx`                               | `T3O-23`          | Editor carries the flag (form state, hydrate, payload) and a switch                                                                                                                                                                | one line per form step + one switch                                          |
| `apps/web/src/components/ProjectScriptsControl.tsx`                             | `T3O-23`          | Import through `newProjectScriptInputFromFile`; `(teardown)` menu label                                                                                                                                                            | delegating call + label branch                                               |
| `apps/web/src/components/settings/ProjectActionsSettings.tsx`                   | `T3O-23`          | Import carries `runOnWorktreeRemove` from `t3.json`                                                                                                                                                                                | one mapped field                                                             |
| `apps/web/src/components/settings/ProjectActionsList.tsx`                       | `T3O-23`          | `teardown` badge beside `setup`                                                                                                                                                                                                    | one badge                                                                    |
| `apps/web/src/components/ComposerPromptEditorTiptap.tsx`                        | `upstream bug`    | Editor destroyed in useEditor's 1 ms render-to-commit race is skipped where `view` is read; drop once @tiptap/react fixes it                                                                                                       | four `isDestroyed` guards                                                    |
| `apps/web/src/index.css`                                                        | `status palette`  | `--attention` violet token: theme mapping, light and dark values                                                                                                                                                                   | three token blocks (frozen)                                                  |
| `apps/web/src/components/Sidebar.logic.ts`                                      | `status palette`  | Awaiting Input pill reads violet                                                                                                                                                                                                   | colour-class swap (frozen)                                                   |
| `apps/web/src/components/sidebar/SidebarThreadRow.tsx`                          | `status palette`  | Waiting-on-you pill reads violet (running is upstream's blue already)                                                                                                                                                              | one colour-class swap (frozen)                                               |
| `apps/web/src/components/chat/ComposerBanner.tsx`                               | `status palette`  | `attention` banner variant and its style map                                                                                                                                                                                       | union member + one record entry (frozen)                                     |
| `apps/web/src/components/chat/ChatComposer.tsx`                                 | `status palette`  | The question drawer uses the `attention` variant                                                                                                                                                                                   | one-line edit (frozen)                                                       |
| `apps/mobile/scripts/generate-uniwind-themes.mts`                               | `status palette`  | Adaptive violet tokens for the thread list                                                                                                                                                                                         | token entries (frozen)                                                       |
| `apps/mobile/src/features/threads/thread-list-v2-items.tsx`                     | `status palette`  | Thread status hues follow the shared palette                                                                                                                                                                                       | colour swap (frozen)                                                         |
| `apps/mobile/src/widgets/AgentActivity.tsx`                                     | `status palette`  | Live Activity status tints mirror the web pills                                                                                                                                                                                    | colour swap (frozen)                                                         |
| `apps/desktop/src/app/DesktopStatePaths.ts`                                     | `T3O-71`          | Default T3 home is `~/.t3o`, from `scripts/lib/t3o-desktop-identity.ts`                                                                                                                                                            | import + one delegating expression                                           |
| `apps/desktop/src/app/DesktopUserData.ts`                                       | `T3O-71`          | Own Electron profile names; legacy equals current, so the Windows profile migration returns early and upstream's are never adopted                                                                                                 | import + delegating expression + early return                                |
| `apps/desktop/src/app/DesktopCliShim.ts`                                        | `T3O-71`          | Launcher marker from the identity module, so Install/Remove `t3` never adopt or delete upstream T3 Code's link                                                                                                                     | import + one delegating expression                                           |
| `apps/desktop/src/app/DesktopCliCommand.test.ts`                                | `T3O-71`          | Fork test: upstream's `t3` link is left alone                                                                                                                                                                                      | fork test                                                                    |
| `apps/desktop/src/app/DesktopEnvironment.ts`                                    | `T3O-71`          | Product name and appId from the identity module (the WM class went with upstream's `--class` switch, #14482)                                                                                                                       | import + two delegating expressions                                          |
| `apps/desktop/src/app/DesktopEarlyElectronStartup.ts`                           | `T3O-71`          | Portal desktop-entry id from the identity module                                                                                                                                                                                   | import + one delegating expression                                           |
| `apps/desktop/src/app/DesktopLinuxUrlHandler.ts`                                | `T3O-71`          | Portal entry has no `x-scheme-handler`; `register` stops before `xdg-mime default` (`t3code://` stays upstream's)                                                                                                                  | import + conditional spread + early return                                   |
| `apps/desktop/src/app/DesktopLinuxUrlHandler.test.ts`                           | `T3O-71`          | Upstream's tests run with the scheme claim mocked on; a fork suite asserts it is off                                                                                                                                               | mock + fork test                                                             |
| `apps/desktop/src/app/*.test.ts`                                                | `T3O-71`          | Identity, profile, home and product-name expectations in seven desktop app test files                                                                                                                                              | marked fork expectations                                                     |
| `scripts/build-desktop-artifact.ts`                                             | `T3O-71`          | appId, product/artifact names, Linux executable, WM class, maintainer, no Linux `protocols`, metainfo/doc paths, staged package metadata                                                                                           | import + delegating expressions                                              |
| `scripts/build-desktop-artifact.test.ts`                                        | `T3O-71`          | Product name, appId, Linux protocols/executable/artifact expectations                                                                                                                                                              | marked fork expectations                                                     |
| `package.json`                                                                  | `T3O-71`          | `dist:desktop:deb` beside the `t3o-service` scripts (JSON carries no marker)                                                                                                                                                       | one-line append                                                              |
| `package.json`                                                                  | `T3O-66`          | `t3o-update` and `t3o-release` beside the `t3o-service` scripts (JSON carries no marker)                                                                                                                                           | two-line append                                                              |
| `packages/contracts/src/settings.ts`                                            | `T3O-71`          | `boardEnvironmentId` client setting, its patch entry and the `EnvironmentId` import                                                                                                                                                | import + two single-field appends                                            |
| `apps/server/src/binCli.ts`                                                     | `T3O-71`          | `importThreadsCommand` joins the CLI's subcommands                                                                                                                                                                                 | import + one list entry                                                      |
| `apps/server/src/binCli.ts`                                                     | `T3O-84`          | `workerCommand` (`t3 worker join/leave/boards/status/config`) joins the CLI's subcommands                                                                                                                                          | import + one list entry                                                      |
| `apps/server/src/auth/EnvironmentAuth.ts`                                       | `T3O-84`          | The managed-policy sweep also revokes sessions a worker minted for a board (`t3o-board:`, `t3o-board-user:` subjects) when remote clients are disallowed                                                                           | import + one predicate clause                                                |
| `packages/contracts/src/index.ts`                                               | `T3O-84`          | Re-export `boardWorkerTunnel.ts`                                                                                                                                                                                                   | one-line re-export                                                           |
| `apps/web/src/components/settings/ConnectionsSettings.tsx`                      | `T3O-84`          | Removing a saved backend prunes the worker environments it tagged as a board (`board/workers/workerThreadEnvironments.ts`)                                                                                                         | import + one command + one call                                              |
| `apps/server/scripts/migrate-dev-db.ts`                                         | `T3O-71`          | `workspaceRoots` input, so `t3 import-threads` reuses the copy-and-prune; the CLI block runs only when this file is the entry                                                                                                      | one optional input + filter fragment + entry guard                           |
| `packages/contracts/src/scheduledTask.ts`                                       | `T3O-78`          | Import the board rule schema factory                                                                                                                                                                                               | one-line append (import)                                                     |
| `packages/contracts/src/scheduledTask.ts`                                       | `T3O-78`          | `BoardWebhookAction` built over upstream's webhook filter schema                                                                                                                                                                   | two-line append                                                              |
| `packages/contracts/src/scheduledTask.ts`                                       | `T3O-78`          | `ScheduledTask.boardAction` and `ScheduledTaskUpsertInput.boardAction` (omitted keeps, null clears)                                                                                                                                | one field each                                                               |
| `packages/contracts/src/index.ts`                                               | `T3O-78`          | Re-export `boardWebhookAction.ts`                                                                                                                                                                                                  | re-export                                                                    |
| `apps/server/src/scheduledTasks/ScheduledTaskService.ts`                        | `T3O-78`          | Import `board/webhookRules.ts`                                                                                                                                                                                                     | one-line append (import)                                                     |
| `apps/server/src/scheduledTasks/ScheduledTaskService.ts`                        | `T3O-78`          | `listRows` and `findTask` attach the stored board rule                                                                                                                                                                             | delegating call                                                              |
| `apps/server/src/scheduledTasks/ScheduledTaskService.ts`                        | `T3O-78`          | `upsert` resolves and validates the rule, then saves it in the same transaction as the task                                                                                                                                        | delegating call + wrapped save                                               |
| `apps/server/src/scheduledTasks/ScheduledTaskService.ts`                        | `T3O-78`          | `deleteRow` and `deleteForThread` delete the rule rows                                                                                                                                                                             | delegating call                                                              |
| `apps/server/src/scheduledTasks/ScheduledTaskService.ts`                        | `T3O-78`          | `runTask`'s webhook argument and `runWebhookDelivery` carry the raw request; the thread dispatch is built as `threadRun` (unindented) so a board rule can run instead                                                              | field + parameter + one conditional                                          |
| `apps/web/src/components/settings/ScheduledTasksSettings.tsx`                   | `T3O-78`          | The webhook section renders `BoardWebhookActionFields`; submit sends the parsed rule; the task row shows a Board rule badge; `Field` takes `hidden` so a rule hides the prompt                                                     | import + state + delegating render + spread                                  |
| `apps/server/src/scheduledTasks/ScheduledTaskService.ts`                        | `T3O-117`         | Import `board/schedules/scheduleRuns.ts`; `runTask` runs `orThread(sql, active, threadRun)`, so a t3o.json schedule's timer hands its run to the board                                                                             | import + one delegating call                                                 |
| `apps/web/src/components/settings/ScheduledTasksSettings.tsx`                   | `T3O-117`         | Render `BoardScheduledTaskMarkers`: the intro sentence, the board's outcome and marker around the status badge, and the edit dialog's note                                                                                         | import + three delegating renders                                            |
| `packages/shared/src/composerContextReferences.ts`                              | `T3O-81`          | Import `formatT3oCardContextEntry`; a record-less card mention gets its envelope entry from `t3oCardContext.ts` (the entry takes the token's label)                                                                                | import + label parameter + delegating branch                                 |
| `apps/web/src/components/composerContextPresentation.tsx`                       | `T3O-81`          | Import and early return: `t3oRecordlessChip` draws a card mention in the composer                                                                                                                                                  | import + early return                                                        |
| `apps/web/src/components/chat/UserMessageContextChips.tsx`                      | `T3O-81`          | Import; the registry's `fallback` tries `t3oRecordlessChip` before the unavailable chip                                                                                                                                            | import + fallback expression                                                 |
| `apps/web/src/components/chat/useComposerMenuItems.ts`                          | `T3O-81`          | Import and `useBoardCardMentionItems` call; card matches lead the `@` list (board read only while the menu is open)                                                                                                                | import + one hook call + spread                                              |
| `apps/web/src/components/chat/ComposerCommandMenu.tsx`                          | `T3O-81`          | Imports, the `card` member of `ComposerCommandItem`, and the row's key pill                                                                                                                                                        | imports + union member + one row branch                                      |
| `apps/web/src/components/chat/ChatComposer.tsx`                                 | `T3O-81`          | Import; `onSelectComposerItem` hands a card to `t3oSelectCardItem`                                                                                                                                                                 | import + delegating branch                                                   |
| `apps/mobile/src/features/threads/ThreadFeed.tsx`                               | `T3O-81`          | Import; a card mention (no record) is not labelled unavailable (`isT3oRecordlessReference`)                                                                                                                                        | import + one extra condition term                                            |
| `.gitignore`                                                                    | `T3O-125`         | `.t3/` is local state except the tracked `.t3/cleanup.sh` cron script                                                                                                                                                              | four-line append (frozen)                                                    |
| `vite.config.ts`                                                                | `T3O-125`         | `runTempDir.ts` is the root run's `globalSetup`: one temp folder per test run, removed at exit                                                                                                                                     | one `globalSetup` entry                                                      |
| `apps/web/vite.config.ts`                                                       | `T3O-125`         | Import and call `ensureRunTempDir` (Vitest warm-launches Chromium before `globalSetup`), plus the `globalSetup` entry                                                                                                              | import + one call + one `globalSetup` entry                                  |
| `apps/desktop/vite.config.ts`                                                   | `T3O-125`         | `runTempDir.ts` as `globalSetup`                                                                                                                                                                                                   | one `globalSetup` entry                                                      |
| `apps/mobile/vite.config.ts`                                                    | `T3O-125`         | `runTempDir.ts` as `globalSetup`                                                                                                                                                                                                   | one `globalSetup` entry                                                      |
| `packages/client-runtime/vite.config.ts`                                        | `T3O-125`         | `runTempDir.ts` as `globalSetup`                                                                                                                                                                                                   | one `globalSetup` entry                                                      |
| `packages/shared/src/testing/longTempDir.ts`                                    | `T3O-125`         | Each worker points TMPDIR/TMP/TEMP at the run folder `runTempDir.ts` provides                                                                                                                                                      | self-contained block                                                         |
| `packages/shared/package.json`                                                  | `T3O-125`         | `./testing/runTempDir` subpath export (JSON carries no marker)                                                                                                                                                                     | one export entry                                                             |
| `packages/shared/src/orchestrationV2PendingBackgroundWork.ts`                   | `T3O-142`         | A queued wake run counts as settled, so pending sibling work stays visible to the board                                                                                                                                            | one set entry                                                                |
| `packages/shared/src/orchestrationV2PendingBackgroundWork.test.ts`              | `T3O-142`         | Sibling subagents stay pending while a wake run is queued                                                                                                                                                                          | one marked test                                                              |
| `packages/client-runtime/src/operations/commands.ts`                            | `T3O-142`         | The legacy Stop path skips a queued latest run, as `Orchestrator.ts` does                                                                                                                                                          | one-line edit                                                                |
| `packages/client-runtime/src/operations/commands.test.ts`                       | `T3O-142`         | The legacy Stop path picks the run before a queued one when background work pends                                                                                                                                                  | one marked test                                                              |

Marker count after `t3o-02a`: **38 marker lines across 14 upstream code files**, plus `AGENTS.md`
(5 marker lines: the fork block's open/end markers, the convention's own mention of the token, the
rebase-target note, and the PR-target note). The count is now **frozen by construction**:
`t3o-03`'s seven commands and seven events must land with zero new lines in upstream-owned files —
that claim held when `t3o-03` landed (zero new upstream lines; verified against this inventory).

`t3o-05` **moved the D1 shell-tab hook point** (marker count **49**): the walking skeleton's
sidebar-footer Board entry (`SidebarChrome.tsx`, 2 markers) is removed — two entry points to the
same mode is exactly the "entry points" defect upstream's `AGENTS.md` warns about, and the spec's
Threads/Board segmented control in the workspace top bar is the canonical entry — and replaced by
2 markers in `ChatView.tsx` (import + delegating `<BoardModeTabs mode="threads" />` before the
breadcrumb) plus 2 in `NoActiveThreadState.tsx` (the same delegating element; without it the
no-thread state would strand a user with no Board entry at all once the sidebar link is gone).
`SidebarChrome.tsx` is pristine upstream again and its inventory rows are retired. The board
surface's own top bar is board-owned (`apps/web/src/board/BoardPage.tsx`) and needs no seam.

`t3o-04` opened the **RPC seam layer** — a layer `t3o-02a` never generalised because the walking
skeleton created no RPCs. It added **9 marker lines across 3 new upstream files and ws.ts**
(marker count now **47**): the four registry spreads its spec declares (`WS_METHODS`,
`WsRpcGroup`, `RPC_REQUIRED_SCOPES`, the ws `toLayer` handler record) plus one the spec did not
anticipate — a one-line union widening of client-runtime's hardcoded
`EnvironmentSubscriptionRpcTag` (`rpc/client.ts`), without which a streaming board RPC types as
unary on the client. Each spread's registry lives in `packages/contracts/src/board.ts`; adding
another board RPC grows those registries and `apps/server/src/board/rpc.ts` only (a further
_streaming_ RPC also grows the board-owned `BoardSubscriptionRpcTag` type, still zero upstream
edits). Note also that `t3o-04` narrowed the existing frozen
`OrchestrationShellSnapshot.cards` seam from `BoardCard` to `BoardCardShell` (D7 payload split) —
a content change inside an inventoried line, not a new seam.

`t3o-07` opened the **settings seam layer** and added **9 marker lines across 3 upstream files**
(marker count now **56**). Two are the frozen server appends the spec declared (`ServerSettings.board`
and `ServerSettingsPatch.board`) plus their shared import — a single `board` field whose entire shape
(`BoardStep`, pipeline, projects, concurrency, lifecycle) grows inside `BoardSettings` in `board.ts`,
the same category as `providerInstances`. Crucially the whole-map recipe replacement needs **no merge
seam**: the stock `applyServerSettingsPatch` `deepMerge` (`packages/shared/src/Struct.ts`) replaces
arrays wholesale (`Predicate.isObject` excludes arrays), so a stage's step list is never half-merged,
and board-specific replacement logic never enters that upstream function. The web side is 4 markers in
`settingsSearch.ts` (import, the `SettingsPath` union member, the `SETTINGS_SECTION_LABELS` entry, and
the `...BOARD_SETTINGS_SEARCH_ITEMS` registry spread — the searchable-setting index is a **spread of a
board-owned registry**, never per-setting entries, as the spec requires) plus 2 in `SettingsSidebarNav.tsx`
(the nav icon import and its `SETTINGS_SECTION_ICONS` entry). The spec named four frozen web appends,
but `SETTINGS_NAV_ITEMS` **auto-derives** from `SETTINGS_SECTION_LABELS` in the current upstream, so it
needs no seam — three frozen web entries, not four. New files (the `settings.board.tsx` route and the
`BoardSettingsPanel*` components) are ours and never conflict. Adding a second board settings page would
mean generalising the three frozen web entries to spreads of one board-owned nav registry, not appending
a second entry to each.

`t3o-06a` introduced the **second board aggregate kind (`"label"`)** and with it the same once-only
D9-class widenings the fork blessed for `BoardCardId` — now for `BoardLabelId` — across the four
narrowly-typed aggregate-id unions (`OrchestrationEngine` return type, `OrchestrationEventStore` ×2,
`OrchestrationCommandReceipts`) plus `"label"` in `OrchestrationAggregateKind` and `BoardLabelId` in
the event-base `aggregateId` union (`orchestration.ts`). **7 new marker lines, all frozen widenings
that never grow again per feature.** Everything else labels needed — four commands, four events, a
catalogue shell delta, label tables/queries, the picker and chips — landed in board-owned files with
**zero** further upstream lines, exactly as the seam grammar promises for a new aggregate's
commands/events/projectors.

One seam the plan's own cost paragraph under-counted: the label **catalogue rides the shell snapshot
once** as `OrchestrationShellSnapshot.boardLabels`, a genuine (frozen, optional) new field on an
upstream-owned schema — the plan said "every other part of this spec adds zero core lines," but a
top-level catalogue array on the snapshot cannot be board-owned. It is the exact same shape/class as
the `cards` field `t3o-02` added (one-line optional append, frozen), so it is inventoried as such
rather than absorbed. The `card-`/`label-` shell-delta prefix rule was widened in the board-owned
predicate (see [The `board.` prefix rule](#the-board-prefix-rule)), which is zero core lines.

`t3o-08` opened the **MCP toolkit seam layer** (the D3 agent write path) and added **5 marker lines
across 3 upstream files** (marker count now **61**), exactly the three the spec named plus one
collateral of the capability widening. `McpInvocationContext.ts` gains `"board"` on the
`McpCapability` union (frozen edit) and — because that widening would otherwise break the
preview-specific `requireMcpCapability`, whose error type is `Schema.Literal("preview")` — that
helper's parameter is pinned to `"preview"` (board authorization is in the tool handlers, D3, not in
capability gating, so nothing board reaches this gate). `McpSessionRegistry.ts` grants `"board"`
alongside `"preview"` on every issued credential (frozen edit). `McpHttpServer.ts` imports the
board-owned `BoardToolkitRegistrationLive` and adds it to the `Layer.mergeAll` of registered
toolkits — a spread of a board-owned registration layer, the same shape as every other generalised
seam, so the entire toolkit (tools, handlers, five new board commands/events/projectors, three
`9xx` migrations, the thread↔card authorization) grows in board-owned files
(`apps/server/src/mcp/toolkits/board/*`, `board.ts`, `apps/server/src/board/*`) with zero further
upstream lines. The new agent-write commands ride the **existing** `...BOARD_CLIENT_COMMANDS` /
`...BOARD_EVENT_TYPES` / `makeBoardOrchestrationEvents` spreads (they are `board.` commands like every
other board write), which is why a whole new command family — progress, human-input, the completion
contract, and plan propose/write — touched no `orchestration.ts` seam. The core-only diff audit
yields exactly these three MCP files (the board toolkit directory is already covered by the
`*/board/*` exclude).

`t3o-09` opened the **internal-command seam** — one marker line (marker count now **62**;
`...BOARD_INTERNAL_COMMANDS,` in
`orchestration.ts`'s `InternalOrchestrationCommand` union). `t3o-02a` generalised the _client_
command union (`BOARD_CLIENT_COMMANDS`) but not the internal one, because no board spec before
`t3o-09` needed a server-only command; the worktree lifecycle commands are the first (a client must
never be able to record a worktree it cannot create on disk, and provisioning sits downstream of the
human "Begin build" gate). This mirrors how `t3o-04` opened the RPC seam layer. The registry lives
in `packages/contracts/src/board.ts`; adding another internal board command grows it and the board
decider only — zero further upstream edits. `t3o-09` also added its `worktree` column to
`board_cards` through a new board-owned migration (now `011_BoardCardsWorktree` in
`board/migrations/` after the ledger split; originally numbered `910`, registered in
`BOARD_MIGRATIONS`) and grew `BoardCard` plus the board command/event registries — all board-owned,
no upstream file beyond the one spread above.

`t3o-10` opened the **reactor seam layer** — **5 marker lines across 2 upstream files** (marker count
now **67**): a reactor has to be _registered_ in the runtime and _started_ in the boot sequence, and
no board spec before `t3o-10` shipped a reactor, so this is the reactor analogue of how `t3o-04`
opened the RPC seam and `t3o-09` opened the internal-command seam. `server.ts` imports the
board-owned `SupervisorReactorLive` (provided its `BoardStepSlotsLive`) and `provideMerge`s it into
`ReactorLayerLive` alongside the stock reactors; `serverRuntimeStartup.ts` imports the
`SupervisorReactor` tag, resolves it, and starts it in the existing `reactors.start` phase against
the shared `reactorScope`, exactly as `providerSessionReaper` is started one line above. Everything
the supervisor _does_ — the step machine (six internal step-lifecycle commands/events, the
`board_card_step_state` table via board migration **013**), the prompt envelope, death detection,
escalating recovery, boot reconciliation, the one-writer enforcement and the concurrency-slot
lifecycle — lives in board-owned files (`apps/server/src/board/supervisorReactor.ts`,
`supervisor.ts`, `BoardStepSlots.ts`, `decider.ts`, `projector.ts`, `projection.ts`,
`packages/contracts/src/board.ts`), so the whole subsystem grows behind those 5 lines. The
core-only diff audit yields exactly `server.ts` and `serverRuntimeStartup.ts`. Adding a second board
reactor grows the same two seams by one merge line and one start line — it never opens a new one.

`t3o-11` (the concurrency governor) added **zero new core seams** — marker count stays **67** and the
core-only diff audit is empty. This is the seam grammar paying off: the governor's whole surface lives
in board-owned files. The admission policy (per-`providerInstanceId` `maxConcurrent` + global ceiling)
and boot-time `restore` are in `BoardStepSlots.ts`; the pure ordering (stage desc → started before
unstarted → card priority → drag order; priority added by T3O-95) and `resolveBoardConcurrencyLimit` are in `supervisor.ts`; the `schedule`
pass (offer candidates to `acquire` in priority order, queue the rest, run after every slot release
for step-boundary preemption) and the `reschedule` boot decision are in `supervisorReactor.ts`. The
one bit of governor state that reaches the column card — the `queued` flag on `BoardCardShell` — was
already a placeholder field on the shell (from `t3o-04`), so wiring it added no core line: the
snapshot builder (`projection.ts`) sources it from `board_card_step_state`, and a new **`card-queued`**
shell delta carries live flips. That delta is board-owned in every respect — it rides the existing
`...BOARD_SHELL_STREAM_EVENTS` spread into `OrchestrationShellStreamEvent`, its `card-` prefix already
routes through `isBoardShellStreamEvent`, and the client reducer delegates through the existing board
seam — so it needed no edit to `orchestration.ts`, `ws.ts`, `shellReducer.ts` or the settings files
(the concurrency settings shape already existed under `BoardSettings.concurrency` from `t3o-07`).
`queued` is derived from step state the card aggregate does not carry, so — exactly like `threadState`
— it rests at `false` on card-carrying deltas and the client preserves its last value, with the
`card-queued` delta and the snapshot as its authoritative source. The byte-budget tests were extended
to cover the now-sourced `queued` field and still pass (position is derived client-side in
`boardBuildingQueueInfo`, never on the wire, so the shell stays scalar-plus-one-array under budget).

`t3o-18` (thread todos on cards + the deterministic Activity rail) added **two core seam lines and
one frozen contract field**, all in shapes the grammar already has. The todo cache
(`board_thread_todos`, board migration **017**), the structured actor-attributed activity table
(migration **018**), the projector that writes both, the `card-threads` shell delta, the strip, the
rail and the tool deletions are all board-owned.

Three things are worth recording because they read as deviations from the spec's own decision list:

- **The todo cache is written by the board PROJECTOR, from the `thread.activity-appended` domain
  event, not by the supervisor reactor off the provider runtime stream (spec D1/D2).** The observable
  outcomes are identical — a projection-only side table, nothing stored for an unlinked thread, no
  backfill — but the domain event carries a `sequence` and commits in the same transaction, which the
  runtime stream does not. Without that, the `card-threads` shell delta (which must ride the domain
  stream with the causing event's sequence, like every other delta) would race the reactor's write and
  render the previous revision. It also makes D14's "rebuild from thread activities" path real rather
  than theoretical. The board projector still writes only `board_*` tables.
- **The actor reaches the projector through a board-owned in-process side channel keyed by
  `commandId`** (`board/activityActors.ts`), because the projection pipeline runs on a different fiber
  from the dispatcher and the event envelope is upstream-owned. It is bounded, read without eviction
  (one command may land several events), and degrades to the system actor — so a rebuilt projection
  attributes historic rows to the system rather than inventing a human.
- **The two internal `board.card.request-input` dispatches in the supervisor reactor were dropped, not
  re-homed.** D13 deletes that command, and D12's nine curated activity kinds have no "escalation
  note" among them. Nothing rendered those rows before, so nothing regresses visually; the
  human-facing signal stays the `stalled` badge (t3o-17, D3) and the question goes to the server log.

`toShellStreamEvent` was widened to `toShellStreamEvents` (an array) because a thread event now
implies two orthogonal deltas — its own thread shell, and its card's todo summaries — and neither may
swallow the other.

Marker-less upstream churn that rides along with `t3o-02`:

- `apps/web/src/routeTree.gen.ts` — regenerated by TanStack Router for the new `/board` route file.
  Never hand-edited; on a conflicted merge, take either side and regenerate.

Where `t3o-02`'s estimate met reality: the spec listed ~20 insertion points; the landed count was
**38 markers across 14 upstream files**. The delta was almost entirely the card aggregate (D9)
rippling through three narrowly-typed `ProjectId | ThreadId` unions (event store, receipts, engine)
plus one import line per touched file — all mechanical one-liners. Two planned seams turned out to
be unnecessary: `OrchestrationCommand` (derived union — covered by the dispatchable append) and
`createEmptyReadModel` (the `board` field is optional, so the empty model needs no edit). The
`ClientOrchestrationCommand` → engine path also needed **no** Normalizer seam — unrecognized
commands pass through untouched. `t3o-02a` then converted every enumeration seam (a case per
command, a union member per event, a registry entry per projector/migration) into the
predicate/spread/injected-factory shapes above without changing the marker count materially.

### Core-only diff audit

The fork's invasiveness claim rests on one command: the diff against upstream, excluding
board-owned paths, must show _only_ the surgical seams above.

```bash
git diff upstream/main...t3o -- . \
  ':!*/board/*' ':!*/board.ts' ':!*/board.test.ts' ':!*/board.tsx' \
  ':!*/boardCommands.ts' \
  ':!docs/t3o' ':!.plans' ':!AGENTS.md' ':!*routeTree.gen.ts'
```

The excludes name board-owned paths **precisely** — a catch-all like `':!*board*'` would silently
hide unrelated upstream files (`Dashboard*`, `Keyboard*`, `clipboard*`, …) and make the audit read
clean when it is not. Board migrations need no exclude of their own since the ledger split: they
live in `apps/server/src/board/migrations/` (numbered from `1`), which the `*/board/*` glob already
covers, and `persistence/Migrations.ts` is pure upstream again. Keep the exclusion list honest as
board-owned paths are added. Run it after each spec lands and after each upstream merge; a hunk you
cannot map to an inventory row is a seam that escaped the grammar. (After `t3o-04` it yields
exactly the 17 seamed code files.)

### Client environment base path (T3O-84)

The board proxies a worker's environment at a path prefix on its own origin
(`https://board.example/api/t3o/workers/<workerId>/`). Upstream's client assumed an environment sits
at the root of its URL, so these sites now go through
`packages/client-runtime/src/environment/basePath.ts` (`joinEnvironmentPath`,
`environmentSocketUrl`, `environmentAddressKey`, `withEnvironmentBasePath`). Each carries a
`T3o: keep a proxied environment's base path (T3O-84).` marker. Only a worker proxy prefix counts
as a base path: a root base, or a base with any other path, produces byte-identical URLs and
connection ids to upstream, so persisted ids do not change.

| File                                                   | Function                                                 |
| ------------------------------------------------------ | -------------------------------------------------------- |
| `packages/client-runtime/src/environment/endpoint.ts`  | `environmentEndpointUrl`                                 |
| `packages/client-runtime/src/rpc/http.ts`              | `remoteApiBaseUrl`                                       |
| `packages/client-runtime/src/connection/resolver.ts`   | `primarySocketUrl` (`/ws` under the base path)           |
| `packages/client-runtime/src/authorization/remote.ts`  | `rpcSocketUrl` (`/ws` under the base path)               |
| `packages/client-runtime/src/connection/onboarding.ts` | `bearerConnectionId`, `prepareBearerConnectionUpdate`    |
| `packages/client-runtime/src/state/assets.ts`          | `resolveAssetUrl` (absolute `/api/assets/…` URLs)        |
| `packages/client-runtime/src/webhookAddress.ts`        | `webhookAddress`                                         |
| `packages/shared/src/remote.ts`                        | `normalizeRemoteBaseUrl`, `toHttpBaseUrl`, `toWsBaseUrl` |

`packages/shared` cannot import client-runtime, so `remote.ts` carries its own three-line
`remoteBasePathname` (it also strips a trailing `/pair`, the pairing page under the base). Route
de-duplication (`connection/routes.ts` `routeAddressKey`) already keys by the full base URL and
needed no seam. Behaviour changes for non-root inputs: a pairing host or edited environment URL
with a path now keeps it, and a socket base with a path other than `…/ws` gets `/ws` appended.

This is a candidate to send upstream: path-prefixed reverse proxies are a general need, and the
seam shrinks to nothing if upstream adopts it.

---

### Worker capacity reads the machine without touching upstream (T3O-86)

Worker capacity needs the machine's cores, memory and disk, and the RAM T3 Code allows its agents.
Upstream has `HostResources` and `process/agentScope.ts` for exactly this, but exporting from them
would be a new seam in an upstream file. `apps/server/src/board/capacity/machine.ts` reads the same
sources itself instead: `os` for cores and memory, `/proc/meminfo` for available memory, the
agents slice's `memory.high` at the path `agentScope.ts` creates, and `du` for worktree disk. If
upstream moves the agents slice, the RAM default falls back to total memory minus 8 GiB rather than
failing; check that path on each sync.

### Measured actuals read upstream's per-agent scopes (T3O-87)

A thread's systemd unit lives in `scopeByThread`, private to `make` in `process/agentScope.ts`. The
one seam is `AgentScope.controlGroup(threadId)`: optional on the interface (so upstream tests that
build an `AgentScope` by hand need no edit), null by default, and one delegating line in
`agentScope.ts`. Parsing and sampling live in `apps/server/src/board/actuals/`. CI passes and setup
runs need no seam: the board wraps their commands with upstream's own `wrap` and reads the `unit` it
returns. If upstream renames `scopeByThread` or changes what a shared scope means, re-check the
delegating line on sync; a missing member only makes every agent step read "not measured".

## Inherited workflows

These are upstream's CI, inherited by the fork. They are switched off **from the GitHub Actions UI**
(Actions → the workflow → ⋯ → Disable workflow) or with `gh workflow disable <file>`, **never by
editing or deleting the YAML** — editing guarantees a conflict on every upstream CI change, for a
file we do not otherwise care about. The YAML never says whether a workflow is on;
`gh workflow list --all -R brentkelly/t3code-orchestrator` does. Pass `-R` explicitly: a bare
`gh workflow list` in a worktree can resolve to the `upstream` remote and report pingdotgg's state.

Recorded here so a future reader knows what was switched off deliberately and what was not. The
state below was read off the fork on the `v0.1.14` sync (2026-12-07). A new workflow can be disabled
only once GitHub lists it, which is after it reaches the default branch or has run.

**Off — deliberately:**

| Workflow                          | Why disabled                                                                                                                                                                                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy-relay.yml`                | Deploys the T3 Connect relay to upstream's infrastructure on every push to `main`. We do not own that infrastructure and have none of the credentials; a fork running it is at best a failed job and at worst points at someone else's deployment.                                    |
| `mobile-eas-preview.yml`          | Builds preview binaries through upstream's Expo/EAS account on every PR. No EAS credentials here, and mobile is explicitly out of scope for T3o (D17). Burns a build slot per PR for nothing.                                                                                         |
| `mobile-eas-production.yml`       | Production mobile builds and OTA updates. Same missing EAS credentials, and shipping mobile releases from a fork is never something we want to happen — least of all by accident.                                                                                                     |
| `mobile-showcase-screenshots.yml` | Captures marketing screenshots on simulators for upstream's showcase. Long, expensive, and irrelevant to a fork that ships no mobile UI.                                                                                                                                              |
| `release.yml`                     | Publishes the `t3` CLI to NPM on tags and a 3-hourly nightly cron. T3o publishes nothing. Leaving this on means a recurring scheduled job whose only possible outcomes are failure or, given credentials, publishing over upstream's package.                                         |
| `thread-transfer-report.yml`      | Posts an upstream-specific report after each CI run, aimed at upstream's own review process. Noise here.                                                                                                                                                                              |
| `ci.yml`                          | The build, lint, typecheck and test gates. Off on the fork — every board card verifies in its own worktree instead, and no card has ever waited on a green check here. Turning it back on is a decision, not a repair.                                                                |
| `pr-size.yml`, `pr-vouch.yml`     | Upstream's contribution gates, meaningless on a single-maintainer fork whose PRs are all its own.                                                                                                                                                                                     |
| `desktop-macos-preview.yml`       | Triggers on every PR and skips inside the job (label-gated), so it is a queued runner per PR for a guaranteed no-op.                                                                                                                                                                  |
| `web-preview.yml`                 | Same: triggers per PR, skips inside.                                                                                                                                                                                                                                                  |
| `mobile-fingerprint-check.yml`    | Triggers per PR and does **not** always skip — one run on `board/t3o-38` sat for 24 hours before being cancelled. Mobile is out of scope (D17).                                                                                                                                       |
| `relay-preview.yml`               | (since `v0.1.3`) Deploys a T3 Connect relay preview for a labelled PR to upstream's infrastructure. Same reason as `deploy-relay.yml`.                                                                                                                                                |
| `relay-preview-cleanup.yml`       | (since `v0.1.3`) Tears those previews down on a daily cron and on PR close; nothing to tear down here.                                                                                                                                                                                |
| `stale-needs-more-info.yml`       | (since `v0.1.3`) Daily cron that closes upstream issues labelled "needs more info"; the fork has no issue tracker.                                                                                                                                                                    |
| `agent-context-budget.yml`        | (since `v0.1.6`) Fails a PR that grows the agent-context budget without upstream's label. CI is off on the fork, and the budget test runs locally with the server suite.                                                                                                              |
| `mobile-eas-preview-fork.yml`     | (since `v0.1.6`) Builds EAS previews for labelled fork PRs on `pull_request_target`. Same missing EAS credentials as `mobile-eas-preview.yml` (D17).                                                                                                                                  |
| `mobile-fingerprint-label.yml`    | (since `v0.1.6`) Labels PRs after `mobile-fingerprint-check.yml` runs. That workflow is off, so this one has nothing to follow.                                                                                                                                                       |
| `mobile-dev-client.yml`           | (since `v0.1.9`) Builds mobile dev clients into upstream's native-client cache on push to `main` and on PRs that touch it. Mobile is out of scope (D17). Disabled right after the mirror push started its first run.                                                                  |
| `issue-vouch.yml`                 | (since `v0.1.11`) Upstream's issue contribution gate, which also fires on a push to `main` that touches `.github/VOUCHED.td`. Meaningless here, like `pr-vouch.yml`. The mirror push ran it once (it labelled nothing: the fork has no issues), and it was disabled straight after.   |
| `pr-limits.yml`                   | (since `v0.1.11`) Upstream's open-PR limit sweep, on `pull_request_target` and a daily cron. Inert unless `PR_LIMITS_ENFORCE` is set; disabled anyway, as a contribution gate. It was still active after the `v0.1.11` sync and ran on every card PR; disabled on the `v0.1.13` sync. |
| `mobile-android-apk.yml`          | Builds Android APKs on an hourly cron. Mobile is out of scope (D17). Listed and already off.                                                                                                                                                                                          |
| `mobile-nitro-cd.yml`             | (since `v0.1.14`) Uploads upstream's Nitro iOS app to TestFlight and builds an Android APK on push to `main`. Mobile is out of scope (D17), and the credentials are upstream's. The mirror push ran it once (skipped) and it was disabled straight after.                             |

**On:** only `Dependency Graph`, GitHub's own, plus the two `workflow_call`-only EAS build
workflows, which cannot fire on their own. `issue-labels.yml` shows as disabled too (state read
on the `v0.1.14` sync, 2026-12-07, after the mirror push).

**Cannot fire on their own,** so they need nothing: `publish-aur.yml` (since `v0.0.38`),
`release-desktop.yml` (since `v0.0.42`), `mobile-eas-preview-build.yml` and
`mobile-eas-production-build.yml` (since `v0.1.13`) — all `workflow_call`-only; `windows-tests.yml` (since
`v0.0.42`) — `workflow_dispatch`-only; and `desktop-macos-preview-publish.yml` (since `v0.0.42`),
which runs on `workflow_run` of `desktop-macos-preview.yml` and so dies with it.

**Every sync adds more.** Upstream shipped four new workflow files between `v0.0.38` and `v0.0.42`
and nobody noticed until review. Diff the directory as part of the sync:

```bash
git diff --name-status vPREV vNEXT -- .github/workflows/
gh workflow list --all -R brentkelly/t3code-orchestrator   # what is actually on
```

A new file that triggers on `push`, `pull_request` or `schedule` needs a decision and a row above;
`workflow_call` and `workflow_dispatch` need neither.

---

## Manual GitHub settings

Things that cannot be done from the repo because the PAT in use lacks `administration` scope. Kept
here so the repo state is reproducible from the docs.

- Default branch set to `t3o` (Settings → General → Default branch).
- Inherited workflows switched off (Actions → each workflow → ⋯ → Disable workflow). Which ones,
  and which are still on that should not be, is in "Inherited workflows" above.
- Optional: branch protection on `main`, restricting it to fast-forward pushes only. Convention plus
  `t3o` being the default branch already covers this in practice; add it if a stray commit ever
  actually lands.

---

## Why no automation yet

Two obvious pieces of machinery are deliberately **not** built during MVP.

**Scheduled upstream sync.** A workflow would automate something that happens three or four times
before the MVP is proved. The value we want from early merges is _information_ — how bad are the
conflicts, really — and that comes from doing them by hand and writing the answer down. Automation
returns post-MVP, at which point T3o's own scheduled-cards feature may be a better home for it than a
GitHub workflow. Either way **the manual runbook above stays permanently**: an orchestrator that is
broken cannot merge the fix that unbreaks it.

**A CI gate on the seam count.** Seams are being added on nearly every commit right now, so a count
gate would be friction rather than protection — a check whose failure means "yes, we did the work".
It becomes worth adding once the inventory stops moving.
