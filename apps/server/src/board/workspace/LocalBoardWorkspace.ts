/**
 * The named board git and forge operations, run on this server: for its own
 * cards and for every `boardWorker.git.*` call a central server makes of it, so a
 * card behaves the same wherever it is placed.
 */
import {
  BOARD_DISCARDED_REF_MAX_AGE_DAYS,
  BOARD_UNPUSHED_COMMITS_MAX,
  BOARD_LOCAL_WORKER_ID,
  BOARD_WORKTREE_SNAPSHOT_CAP_BYTES,
  BoardWorkerGitError,
  type BoardWorkspaceDurability,
  type ProjectId,
  type WorktreeSubmodules,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import type {
  BoardPullRequestGateway,
  BoardPullRequestGatewayError,
} from "../BoardPullRequestGateway.ts";
import { pullMergedBaseBranch } from "../baseBranchSync.ts";
import { deleteCardBranch } from "../branchCleanup.ts";
import { probeLocalMergeConflict } from "../localMergeConflict.ts";
import {
  goneBoardWorktreePath,
  parseRegisteredWorktrees,
  pinBoardWorktreeGhDefault,
  probeBoardWorktreeDurability,
  provisionBoardCardWorktree,
  reclaimBoardCardWorktree,
} from "../worktree.ts";
import {
  deleteLeftoverBranch,
  hasMarker,
  pruneDiscardedRefs,
  snapshotBoardWorktree,
  stripBoardWorktree,
  writeStripPendingMarker,
} from "../worktreeAtDone.ts";
import { STRIP_PENDING_MARKER, STRIPPED_MARKER } from "../capacity/cardSetup.ts";
import { WorktreeRetirer } from "../worktreeRetire.ts";
import type { BoardWorkspace } from "./BoardWorkspace.ts";

export interface LocalBoardWorkspaceDeps {
  readonly git: GitVcsDriver.GitVcsDriver["Service"];
  readonly pullRequests: BoardPullRequestGateway["Service"];
  readonly retirer: WorktreeRetirer["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  /** The project's checkout on this server, or null when it has none. */
  readonly projectRoot: (projectId: ProjectId) => Effect.Effect<string | null>;
  /** This server's worktrees directory, as spelled and as resolved through
      symlinks; empty when there is none to sweep (a test without a config). */
  readonly worktreeRoots: Effect.Effect<ReadonlyArray<string>>;
  /** The project's `worktreeSubmodules` setting on this server (T3O-74), or
      null to defer to the checkout's t3.json. Absent reads as null. */
  readonly worktreeSubmodules?: (projectId: ProjectId) => Effect.Effect<WorktreeSubmodules | null>;
  /** Whether this server's own board has workers other than itself. Only then
      can a base move without this checkout seeing it, so only then does
      `measureBaseTip` go to the remote. Absent reads as no. */
  readonly boardHasWorkers?: Effect.Effect<boolean>;
}

/** Whose board a checkout belongs to: `self`, a board that dialed this one
    (`board:<environment id>`), or `legacy`, a pre-T3O-86 marker naming no board,
    which no board owns until its `syncCards` lists it. */
export type BoardWorktreeOwner = "self" | "legacy" | `board:${string}`;

/** The owner a board's session on this worker writes and reads. */
export const boardWorktreeOwnerOf = (boardId: string): BoardWorktreeOwner => `board:${boardId}`;

/** Kept in the private git dir, so it never dirties status and goes with the
    worktree. No marker means this server's own board; `central` is a legacy
    marker; `board:<id>` names the board's environment, which survives a re-pair. */
export const CENTRAL_OWNER_MARKER = "t3o-board-owner";

const ownerOfMarker = (text: string): BoardWorktreeOwner => {
  const value = text.trim();
  return value.startsWith("board:") && value.length > "board:".length
    ? (value as BoardWorktreeOwner)
    : "legacy";
};

/** How long a staleness check waits on the remote before reading what it has. */
const BASE_TIP_FETCH_TIMEOUT_MS = 15_000;

const noCheckout = (operation: string) =>
  new BoardWorkerGitError({
    operation,
    detail: "The card's project has no workspace folder on this server.",
  });

const gitFailed = (operation: string) => (error: { readonly message: string }) =>
  new BoardWorkerGitError({ operation, detail: error.message });

const forgeFailed = (operation: string) => (error: BoardPullRequestGatewayError) =>
  new BoardWorkerGitError({
    operation,
    detail: error.detail,
    ...(error.refusal === undefined ? {} : { refusal: error.refusal }),
  });

/**
 * The worktree's private git dir, or null when git cannot say. Read from the linked worktree's
 * `.git` pointer file, as `upstreamGuards.ts` does, so a sweep over many worktrees spawns no git;
 * only a checkout without one (or an unreadable one) asks git (T3O-108).
 */
const worktreePrivateGitDir = (
  deps: Pick<LocalBoardWorkspaceDeps, "git" | "fileSystem" | "path">,
  worktreePath: string,
) =>
  deps.fileSystem.readFileString(deps.path.join(worktreePath, ".git")).pipe(
    Effect.map((dotGit) => /^gitdir:\s*(.+?)\s*$/m.exec(dotGit)?.[1] ?? null),
    Effect.orElseSucceed(() => null),
    Effect.map((gitDir) => (gitDir === null ? null : deps.path.resolve(worktreePath, gitDir))),
    // A pointer to a missing dir must not read as "self": let git decide (usually unknown).
    Effect.flatMap((gitDir) =>
      gitDir === null
        ? Effect.succeed(null)
        : deps.fileSystem.exists(gitDir).pipe(
            Effect.map((exists) => (exists ? gitDir : null)),
            Effect.orElseSucceed(() => null),
          ),
    ),
    Effect.filterOrElse(
      (gitDir): gitDir is string => gitDir !== null,
      () => worktreeGitDirFromGit(deps.git, worktreePath),
    ),
  );

const worktreeGitDirFromGit = (git: LocalBoardWorkspaceDeps["git"], worktreePath: string) =>
  git
    .execute({
      operation: "boardCardWorktree.gitDir",
      cwd: worktreePath,
      args: ["rev-parse", "--absolute-git-dir"],
      timeoutMs: 10_000,
      allowNonZeroExit: true,
    })
    .pipe(
      Effect.map((result) => {
        const dir = result.exitCode === 0 ? result.stdout.trim() : "";
        return dir === "" ? null : dir;
      }),
      Effect.catchCause(() => Effect.succeed(null)),
    );

/**
 * Which board the checkout belongs to, or null when unreadable. Unknown is never
 * guessed: sweeps skip it, provisioning won't adopt it, and the worker refuses a
 * central server's write to it.
 */
export const boardWorktreeOwner = (
  deps: Pick<LocalBoardWorkspaceDeps, "git" | "fileSystem" | "path">,
  worktreePath: string,
) =>
  worktreePrivateGitDir(deps, worktreePath).pipe(
    Effect.flatMap((dir) =>
      dir === null
        ? Effect.succeed(null)
        : Effect.gen(function* () {
            const marker = deps.path.join(dir, CENTRAL_OWNER_MARKER);
            if (!(yield* deps.fileSystem.exists(marker))) return "self" as BoardWorktreeOwner;
            return ownerOfMarker(yield* deps.fileSystem.readFileString(marker));
          }).pipe(Effect.orElseSucceed(() => null)),
    ),
  );

/**
 * Whether the worktree a board's `syncCards` lists is that board's here (T3O-86): `owned`
 * with its marker (or, for this server's own board, none), `adopted` when a legacy marker
 * is rewritten with the board's id, `foreign` when another board owns it, `missing` when
 * there is no readable checkout. The first board to list a legacy worktree wins it.
 */
export const adoptBoardWorktree = Effect.fn("adoptBoardWorktree")(function* (
  deps: Pick<LocalBoardWorkspaceDeps, "git" | "fileSystem" | "path">,
  worktreePath: string,
  owner: BoardWorktreeOwner,
) {
  if (!(yield* deps.fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)))) {
    return "missing" as const;
  }
  const current = yield* boardWorktreeOwner(deps, worktreePath);
  if (current === null) return "missing" as const;
  if (current === owner) return "owned" as const;
  if (current !== "legacy" || owner === "self") return "foreign" as const;
  const dir = yield* worktreePrivateGitDir(deps, worktreePath);
  if (dir === null) return "missing" as const;
  const written = yield* deps.fileSystem
    .writeFileString(deps.path.join(dir, CENTRAL_OWNER_MARKER), `${owner}\n`)
    .pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  return written ? ("adopted" as const) : ("missing" as const);
});

export function makeLocalBoardWorkspace(
  deps: LocalBoardWorkspaceDeps,
  owner: BoardWorktreeOwner = "self",
): BoardWorkspace {
  const { git, pullRequests, retirer, fileSystem, path: pathService } = deps;

  const withGit = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(WorktreeRetirer, retirer),
    );

  /** The project's checkout, or the operation fails naming why. */
  const rootOf = (operation: string, projectId: ProjectId) =>
    deps.projectRoot(projectId).pipe(
      Effect.filterOrFail(
        (root): root is string => root !== null && root.length > 0,
        () => noCheckout(operation),
      ),
    );

  /** A ref read that answers "" for anything but a clean exit. */
  const gitRef = (operation: string, cwd: string, args: ReadonlyArray<string>) =>
    git
      .execute({ operation, cwd, args: [...args], timeoutMs: 10_000, allowNonZeroExit: true })
      .pipe(
        Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")),
        Effect.catchCause(() => Effect.succeed("")),
      );

  const primaryRemote = (cwd: string) =>
    git.resolvePrimaryRemoteName(cwd).pipe(Effect.orElseSucceed(() => null));

  /** Fetch one remote branch into its remote-tracking ref; whether it worked. */
  const fetchRemoteBranch = (
    operation: string,
    cwd: string,
    remote: string,
    branch: string,
    timeoutMs = 60_000,
  ) =>
    git
      .execute({
        operation,
        cwd,
        args: [
          "fetch",
          "--no-tags",
          remote,
          `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`,
        ],
        timeoutMs,
        allowNonZeroExit: true,
      })
      .pipe(
        Effect.map((result) => result.exitCode === 0),
        Effect.catchCause(() => Effect.succeed(false)),
      );

  // The checkout's default branch: origin/HEAD, else the current branch. A
  // detached HEAD (`rev-parse` answers 'HEAD') is a failure, `defaultBranch === ""`;
  // `detachedHead` and `unbornBranch` only shape the message.
  const resolveDefaultBranch: BoardWorkspace["resolveDefaultBranch"] = Effect.fn(
    "LocalBoardWorkspace.resolveDefaultBranch",
  )(function* ({ projectId }) {
    const cwd = yield* rootOf("resolveDefaultBranch", projectId);
    const ref = (args: ReadonlyArray<string>) =>
      gitRef("boardCardWorktree.defaultBranch", cwd, args);
    const originHead = yield* ref([
      "symbolic-ref",
      "--quiet",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
    const currentBranch = yield* ref(["rev-parse", "--abbrev-ref", "HEAD"]);
    const defaultBranch =
      originHead.startsWith("origin/") && originHead.length > "origin/".length
        ? originHead.slice("origin/".length)
        : currentBranch === "HEAD"
          ? ""
          : currentBranch;
    // A repository with no commits yet: HEAD names a branch that does
    // not exist, so `rev-parse` answers nothing while `symbolic-ref` still does.
    // Only read on failure — it shapes the message, not the resolution.
    const unbornBranch =
      defaultBranch === "" && currentBranch === ""
        ? yield* ref(["symbolic-ref", "--quiet", "--short", "HEAD"])
        : "";
    return {
      defaultBranch,
      detachedHead: currentBranch === "HEAD",
      unbornBranch,
      checkoutPath: cwd,
    };
  });

  /** The remote's default branch, for an orphan worktree with no card to name
      its base; `main` when the remote cannot say. */
  const remoteDefaultBranch: BoardWorkspace["remoteDefaultBranch"] = ({ projectId }) =>
    rootOf("remoteDefaultBranch", projectId).pipe(
      Effect.flatMap((cwd) =>
        git.resolvePrimaryRemoteName(cwd).pipe(
          Effect.flatMap((remote) => git.resolveDefaultBranchName(cwd, remote)),
          Effect.map((name) => name ?? "main"),
          Effect.orElseSucceed(() => "main"),
        ),
      ),
      Effect.map((branch) => ({ branch })),
    );

  /**
   * Make sure `base` names a local branch, fetching and creating it from
   * `<remote>/<base>` when needed: every reader re-qualifies a recorded base as a
   * local ref and fails silently on a remote one. Idempotent; a raced creation is
   * re-checked, not fatal.
   */
  const ensureLocalBaseBranch: BoardWorkspace["ensureLocalBaseBranch"] = Effect.fn(
    "LocalBoardWorkspace.ensureLocalBaseBranch",
  )(function* ({ projectId, base }) {
    const cwd = yield* rootOf("ensureLocalBaseBranch", projectId);
    const ref = (args: ReadonlyArray<string>) => gitRef("boardCardWorktree.baseRef", cwd, args);
    // Thunks, not effect values: each check is a fresh read of the ref.
    const localExists = () =>
      ref(["rev-parse", "--verify", "--quiet", `refs/heads/${base}`]).pipe(
        Effect.map((sha) => sha !== ""),
      );
    if (yield* localExists()) return { exists: true };
    const remoteName = yield* primaryRemote(cwd);
    if (remoteName === null) return { exists: false };
    const remoteExists = () =>
      ref(["rev-parse", "--verify", "--quiet", `refs/remotes/${remoteName}/${base}`]).pipe(
        Effect.map((sha) => sha !== ""),
      );
    if (!(yield* remoteExists())) {
      yield* fetchRemoteBranch("boardCardWorktree.baseRef.fetch", cwd, remoteName, base);
      if (!(yield* remoteExists())) return { exists: false };
    }
    yield* ref(["branch", base, `${remoteName}/${base}`]);
    return { exists: yield* localExists() };
  });

  const privateGitDir = (worktreePath: string) => worktreePrivateGitDir(deps, worktreePath);
  const ownerOf = (worktreePath: string) => boardWorktreeOwner(deps, worktreePath);

  const markBoardOwned = Effect.fn("LocalBoardWorkspace.markBoardOwned")(function* (
    worktreePath: string,
  ) {
    const dir = yield* privateGitDir(worktreePath);
    if (dir === null) {
      return yield* new BoardWorkerGitError({
        operation: "provisionWorktree",
        detail: `${worktreePath} has no git directory to mark as the board's.`,
      });
    }
    yield* fileSystem
      .writeFileString(pathService.join(dir, CENTRAL_OWNER_MARKER), `${owner}\n`)
      .pipe(
        Effect.mapError(
          (error) =>
            new BoardWorkerGitError({ operation: "provisionWorktree", detail: error.message }),
        ),
      );
  });

  /**
   * Refuse to reuse a checkout of `branch` owned by the other board here (or of
   * unknown owner): adopting it would hand it to this board's reclaim. A
   * registration whose folder is gone holds no work and is dropped instead.
   */
  const refuseForeignCheckout = Effect.fn("LocalBoardWorkspace.refuseForeignCheckout")(function* (
    cwd: string,
    branch: string,
  ) {
    const listed = yield* gitRef("boardCardWorktree.owner.list", cwd, [
      "worktree",
      "list",
      "--porcelain",
    ]);
    const existing = parseRegisteredWorktrees(listed).find((entry) => entry.branch === branch);
    if (existing === undefined) return;
    if (existing.prunable) {
      return yield* git
        .removeWorktree({ cwd, path: existing.path, force: true })
        .pipe(Effect.mapError(gitFailed("provisionWorktree")));
    }
    const existingOwner = yield* ownerOf(existing.path);
    if (existingOwner === owner) return;
    return yield* new BoardWorkerGitError({
      operation: "provisionWorktree",
      detail:
        existingOwner === null
          ? `'${branch}' is already checked out at ${existing.path}, and git cannot say which board owns it.`
          : `'${branch}' is already checked out at ${existing.path} by another board on this server.`,
    });
  });

  const provisionWorktree: BoardWorkspace["provisionWorktree"] = ({
    projectId,
    branch,
    baseRefName,
  }) =>
    rootOf("provisionWorktree", projectId).pipe(
      Effect.tap((projectCwd) => refuseForeignCheckout(projectCwd, branch)),
      Effect.flatMap((projectCwd) =>
        Effect.flatMap(deps.worktreeSubmodules?.(projectId) ?? Effect.succeed(null), (submodules) =>
          withGit(provisionBoardCardWorktree({ projectCwd, branch, baseRefName, submodules })),
        ),
      ),
      Effect.tap((worktree) => (owner === "self" ? Effect.void : markBoardOwned(worktree.path))),
      Effect.mapError((error) =>
        error._tag === "BoardWorkerGitError" ? error : gitFailed("provisionWorktree")(error),
      ),
    );

  /**
   * Provision a card's worktree from its branch on the REMOTE:
   * the branch is fetched and its local copy created from, or fast-forwarded
   * to, the remote one, so the worktree carries exactly what was pushed.
   * Nothing is copied worker to worker.
   */
  const provisionWorktreeFromRemoteBranch: BoardWorkspace["provisionWorktreeFromRemoteBranch"] =
    Effect.fn("LocalBoardWorkspace.provisionWorktreeFromRemoteBranch")(function* ({
      projectId,
      branch,
      baseRefName,
    }) {
      const operation = "provisionWorktreeFromRemoteBranch";
      const cwd = yield* rootOf(operation, projectId);
      const remoteName = yield* primaryRemote(cwd);
      if (remoteName === null) {
        return yield* new BoardWorkerGitError({
          operation,
          detail: `${cwd} has no remote to fetch '${branch}' from.`,
        });
      }
      const fetched = yield* fetchRemoteBranch(
        "boardCardWorktree.fromRemote.fetch",
        cwd,
        remoteName,
        branch,
      );
      if (!fetched) {
        return yield* new BoardWorkerGitError({
          operation,
          detail: `The branch '${branch}' could not be fetched from ${remoteName}.`,
        });
      }
      const local = yield* gitRef("boardCardWorktree.fromRemote.ref", cwd, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      ]);
      const remoteTip = yield* gitRef("boardCardWorktree.fromRemote.remoteRef", cwd, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/${remoteName}/${branch}`,
      ]);
      if (local !== "" && local !== remoteTip) {
        // A local copy left by an earlier placement here is stale and replaced. It
        // counts as pushed when every commit it holds is in some tip the remote-tracking
        // ref's reflog has had, which survives a rewrite and a later fetch. Commits only
        // this copy holds are never lost.
        const seenTips = (yield* gitRef("boardCardWorktree.fromRemote.reflog", cwd, [
          "reflog",
          "show",
          "--format=%H",
          `refs/remotes/${remoteName}/${branch}`,
        ]))
          .split("\n")
          .filter((sha) => sha !== "");
        const unpushed = yield* git
          .execute({
            operation: "boardCardWorktree.fromRemote.unpushed",
            cwd,
            args: [
              "rev-list",
              "--max-count=1",
              local,
              "--not",
              ...new Set([remoteTip, ...seenTips].filter((sha) => sha !== "")),
            ],
            timeoutMs: 10_000,
          })
          .pipe(Effect.mapError(gitFailed(operation)));
        const pushed = unpushed.stdout.trim() === "";
        if (!pushed) {
          return yield* new BoardWorkerGitError({
            operation,
            detail: `This checkout's '${branch}' has commits ${remoteName} does not. Push or delete them here, then retry.`,
          });
        }
      }
      if (local !== remoteTip) {
        yield* git
          .execute({
            operation: "boardCardWorktree.fromRemote.branch",
            cwd,
            args: ["branch", "--force", "--track", branch, `${remoteName}/${branch}`],
            timeoutMs: 10_000,
          })
          .pipe(Effect.mapError(gitFailed(operation)));
      }
      return yield* provisionWorktree({ projectId, branch, baseRefName });
    });

  const pinGhDefault: BoardWorkspace["pinGhDefault"] = ({ worktreePath }) =>
    withGit(pinBoardWorktreeGhDefault(worktreePath));

  /** The latest commit time (strict ISO 8601) of a commit unique to the
      card's OWN branch, or null on any error or no such commit.
      Scoped with `--not <base>` so a base sync fast-forwarding a sibling's
      merge into the branch is not read as this agent's heartbeat. */
  const branchHeartbeat: BoardWorkspace["branchHeartbeat"] = ({ worktreePath, baseRefName }) =>
    git
      .execute({
        operation: "boardSupervisor.progressCommit",
        cwd: worktreePath,
        args: ["log", "-1", "--format=%cI", "HEAD", "--not", `refs/heads/${baseRefName}`],
        allowNonZeroExit: true,
      })
      .pipe(
        Effect.map((result): string | null => {
          const iso = result.stdout.trim();
          return iso.length > 0 ? iso : null;
        }),
        Effect.catchCause(() => Effect.succeed(null as string | null)),
        Effect.map((committedAt) => ({ committedAt })),
      );

  /**
   * Whether `measureBaseTip` reads the remote: always for a central board
   * this server works for, since it has at least this worker; for this
   * server's own board, only once it has workers.
   */
  const baseTipFromRemote =
    owner === "self" ? (deps.boardHasWorkers ?? Effect.succeed(false)) : Effect.succeed(true);

  /**
   * The base branch's tip, in the project root (never the card's worktree); null
   * when unknown. With workers it is the remote's, fetched first, so another
   * worker's merge counts; without, the local branch, since its recorded tips are
   * local. Never cached: the merge gate must see a sibling's merge a moment ago.
   */
  const measureBaseTip: BoardWorkspace["measureBaseTip"] = Effect.fn(
    "LocalBoardWorkspace.measureBaseTip",
  )(function* ({ projectId, baseRefName }) {
    const cwd = yield* deps.projectRoot(projectId);
    if (cwd === null) return { tip: null };
    const remoteName = (yield* baseTipFromRemote) ? yield* primaryRemote(cwd) : null;
    if (remoteName !== null) {
      yield* fetchRemoteBranch(
        "boardBaseTip.fetch",
        cwd,
        remoteName,
        baseRefName,
        BASE_TIP_FETCH_TIMEOUT_MS,
      );
      const remoteTip = yield* gitRef("boardBaseTip.resolve", cwd, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/${remoteName}/${baseRefName}`,
      ]);
      if (remoteTip.length > 0) return { tip: remoteTip };
    }
    const tip = yield* gitRef("boardBaseTip.resolve", cwd, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${baseRefName}`,
    ]);
    return { tip: tip.length > 0 ? tip : null };
  });

  /**
   * Cut a split parent's integration branch from `base` and push it, so
   * a child placed on another worker can cut its own branch from the remote.
   * Idempotent on retry: an existing branch is the desired state, and a raced
   * sibling's creation is re-checked rather than treated as fatal.
   */
  const createIntegrationBranch: BoardWorkspace["createIntegrationBranch"] = Effect.fn(
    "LocalBoardWorkspace.createIntegrationBranch",
  )(function* ({ projectId, branch, base }) {
    const cwd = yield* rootOf("createIntegrationBranch", projectId);
    const exists = () =>
      gitRef("boardIntegrationBranch.ref", cwd, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      ]).pipe(Effect.map((sha) => sha !== ""));
    if (!(yield* exists())) {
      // Cut from the REMOTE tip of the level above: on a nested
      // group that is the outer integration branch, which another worker's
      // merges may have moved without this checkout seeing it.
      const remoteName = yield* primaryRemote(cwd);
      const remoteBase =
        remoteName === null
          ? null
          : yield* fetchRemoteBranch(
              "boardIntegrationBranch.fetchBase",
              cwd,
              remoteName,
              base,
            ).pipe(
              // A failed fetch leaves a possibly stale remote-tracking ref; cut from the local base.
              Effect.flatMap((fetched) =>
                fetched
                  ? gitRef("boardIntegrationBranch.remoteBase", cwd, [
                      "rev-parse",
                      "--verify",
                      "--quiet",
                      `refs/remotes/${remoteName}/${base}`,
                    ])
                  : Effect.succeed(""),
              ),
              Effect.map((sha) => (sha === "" ? null : `${remoteName}/${base}`)),
            );
      const created = yield* git
        .execute({
          operation: "boardIntegrationBranch.create",
          cwd,
          // --no-track: a remote start point would otherwise make the base this branch's upstream.
          args: ["branch", "--no-track", branch, remoteBase ?? base],
          timeoutMs: 10_000,
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("board workspace: integration branch creation failed", {
              branch,
              cause: String(cause),
            }).pipe(Effect.as(null)),
          ),
        );
      if ((created === null || created.exitCode !== 0) && !(yield* exists())) {
        return { outcome: "create-failed" as const };
      }
    }
    const pushed = yield* git.resolvePrimaryRemoteName(cwd).pipe(
      Effect.flatMap((remoteName) =>
        git.execute({
          operation: "boardIntegrationBranch.push",
          cwd,
          args: ["push", remoteName, branch],
          timeoutMs: 60_000,
          allowNonZeroExit: true,
        }),
      ),
      Effect.map((result) => result.exitCode === 0),
      Effect.orElseSucceed(() => false),
    );
    return { outcome: "ready" as const, pushed };
  });

  const probeMergeConflict: BoardWorkspace["probeLocalMergeConflict"] = ({
    projectId,
    headBranch,
    baseBranch,
  }) =>
    rootOf("probeLocalMergeConflict", projectId).pipe(
      Effect.flatMap((cwd) => probeLocalMergeConflict({ git, cwd, headBranch, baseBranch })),
      Effect.map((result) => ({ result })),
    );

  const pullMergedBase: BoardWorkspace["pullMergedBaseBranch"] = ({ projectId, baseBranch }) =>
    rootOf("pullMergedBaseBranch", projectId).pipe(
      Effect.flatMap((cwd) => pullMergedBaseBranch({ git, cwd, baseBranch })),
    );

  /** Upstream and unpushed commits — the detail a move refusal shows. */
  const pushState = Effect.fn("LocalBoardWorkspace.pushState")(function* (worktreePath: string) {
    const upstream = yield* gitRef("boardCardWorktree.durable.upstream", worktreePath, [
      "rev-parse",
      "--abbrev-ref",
      "--symbolic-full-name",
      "@{upstream}",
    ]);
    const hasUpstream = upstream.length > 0;
    const count = yield* gitRef(
      "boardCardWorktree.durable.unpushed",
      worktreePath,
      hasUpstream
        ? ["rev-list", "--count", "@{upstream}..HEAD"]
        : ["rev-list", "--count", "HEAD", "--not", "--remotes"],
    );
    // `gitRef` reads a failure as "": an unknown count must not pass for nothing to push.
    if (!/^\d+$/.test(count)) {
      return yield* new BoardWorkerGitError({
        operation: "probeWorktreeDurability",
        detail: "couldn't count the worktree's unpushed commits",
      });
    }
    const unpushedCount = Number(count);
    const listed =
      unpushedCount === 0
        ? ""
        : yield* gitRef(
            "boardCardWorktree.durable.unpushedLog",
            worktreePath,
            hasUpstream
              ? ["log", `-n${BOARD_UNPUSHED_COMMITS_MAX}`, "--format=%h%x09%s", "@{upstream}..HEAD"]
              : [
                  "log",
                  `-n${BOARD_UNPUSHED_COMMITS_MAX}`,
                  "--format=%h%x09%s",
                  "HEAD",
                  "--not",
                  "--remotes",
                ],
          );
    const unpushedCommits = listed
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const tab = line.indexOf("\t");
        return tab < 0
          ? { sha: line, subject: "" }
          : { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
      });
    return { hasUpstream, unpushedCount, unpushedCommits };
  });

  const probeWorktreeDurability: BoardWorkspace["probeWorktreeDurability"] = Effect.fn(
    "LocalBoardWorkspace.probeWorktreeDurability",
  )(function* (input) {
    const projectCwd = yield* rootOf("probeWorktreeDurability", input.projectId);
    // The probe's own per-pass cache, keyed as it keys it.
    const remoteName = yield* primaryRemote(projectCwd);
    const base =
      remoteName !== null && input.baseRefName.startsWith(`${remoteName}/`)
        ? input.baseRefName.slice(remoteName.length + 1)
        : input.baseRefName;
    const fetchKey = `${projectCwd}\0${base}`;
    const fetchedBases = new Set<string>(input.baseAlreadyFetched ? [fetchKey] : []);
    const facts = yield* withGit(
      probeBoardWorktreeDurability({
        projectCwd,
        worktreePath: input.worktreePath,
        baseRefName: input.baseRefName,
        branch: input.branch,
        mergedPullRequestNumbers: input.mergedPullRequestNumbers,
        openPullRequestNumber: input.openPullRequestNumber,
        fetchedBases,
      }),
    ).pipe(Effect.mapError(gitFailed("probeWorktreeDurability")));
    const push = yield* pushState(input.worktreePath);
    return {
      hasWorkingTreeChanges: facts.hasWorkingTreeChanges,
      changedPaths: facts.changedPaths,
      hasTrackedChanges: facts.hasTrackedChanges,
      openPullRequestNumber: facts.openPullRequestNumber,
      durable: facts.durable,
      unmergedCount: facts.unmergedCount,
      ...push,
      baseFetched: !input.baseAlreadyFetched && fetchedBases.has(fetchKey),
    } satisfies BoardWorkspaceDurability;
  });

  const goneWorktreePath: BoardWorkspace["goneWorktreePath"] = ({
    projectId,
    worktreePath,
    branch,
  }) =>
    rootOf("goneWorktreePath", projectId).pipe(
      Effect.flatMap((projectCwd) =>
        withGit(
          goneBoardWorktreePath({
            projectCwd,
            worktreePath,
            baseRefName: branch,
            branch,
            mergedPullRequestNumbers: [],
          }),
        ),
      ),
      Effect.map((gone) => ({ path: gone })),
    );

  /** Drop the registration of a checkout whose folder is gone. The driver
      treats one git no longer lists as done. */
  const pruneWorktree: BoardWorkspace["pruneWorktree"] = ({ projectId, worktreePath }) =>
    rootOf("pruneWorktree", projectId).pipe(
      Effect.flatMap((cwd) =>
        git
          .removeWorktree({ cwd, path: worktreePath, force: true })
          .pipe(Effect.mapError(gitFailed("pruneWorktree"))),
      ),
    );

  const retireWorktree: BoardWorkspace["retireWorktree"] = ({
    projectId,
    worktreePath,
    kind,
    verifiedClean,
  }) =>
    rootOf("retireWorktree", projectId).pipe(
      Effect.flatMap((projectCwd) =>
        retirer
          .retire({ projectCwd, projectId, worktreePath, kind, verifiedClean, cardWorktree: true })
          .pipe(Effect.mapError(gitFailed("retireWorktree"))),
      ),
    );

  const isWithinRoot = (candidate: string, root: string) => {
    const relative = pathService.relative(root, candidate);
    return relative !== "" && !relative.startsWith("..") && !pathService.isAbsolute(relative);
  };

  /**
   * The orphan sweep's candidates: the project's `board/*` worktrees under this
   * server's worktrees directory, never another environment's or the other
   * board's here. The first block is the checkout itself.
   */
  const listBoardWorktrees: BoardWorkspace["listBoardWorktrees"] = Effect.fn(
    "LocalBoardWorkspace.listBoardWorktrees",
  )(function* ({ projectId }) {
    const roots = yield* deps.worktreeRoots;
    if (roots.length === 0) return { worktrees: [] };
    const cwd = yield* rootOf("listBoardWorktrees", projectId);
    const listed = yield* git
      .execute({
        operation: "board.sweep.worktrees",
        cwd,
        args: ["worktree", "list", "--porcelain"],
        allowNonZeroExit: true,
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (listed === null || listed.exitCode !== 0) return { worktrees: [] };
    const worktrees: Array<{ path: string; branch: string }> = [];
    for (const registered of parseRegisteredWorktrees(listed.stdout).slice(1)) {
      if (registered.branch === null || !registered.branch.startsWith("board/")) continue;
      if (registered.prunable) continue;
      const resolved = pathService.resolve(registered.path);
      if (!roots.some((root) => isWithinRoot(resolved, root))) continue;
      if ((yield* ownerOf(registered.path)) !== owner) continue;
      worktrees.push({ path: registered.path, branch: registered.branch });
    }
    return { worktrees };
  });

  const deleteBranch: BoardWorkspace["deleteCardBranch"] = ({ projectId, branch }) =>
    rootOf("deleteCardBranch", projectId).pipe(
      Effect.flatMap((cwd) => deleteCardBranch({ git, cwd, branch })),
    );

  /** `user.name` of the checkout, or "" when it has none. */
  const gitUserName: BoardWorkspace["gitUserName"] = Effect.fn("LocalBoardWorkspace.gitUserName")(
    function* ({ projectId }) {
      const cwd = yield* deps.projectRoot(projectId);
      if (cwd === null || cwd.length === 0) return { name: "" };
      const name = yield* git
        .execute({
          operation: "board.activityActor.userName",
          cwd,
          args: ["config", "user.name"],
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.map((result) => result.stdout.trim()),
          Effect.catchCause(() => Effect.succeed("")),
        );
      return { name };
    },
  );

  /** T3o: `git push -u <remote> <branch>` from the card's worktree, never forced (T3O-87). */
  const pushCardBranch: BoardWorkspace["pushCardBranch"] = Effect.fn(
    "LocalBoardWorkspace.pushCardBranch",
  )(function* ({ projectId, worktreePath, branch }) {
    const cwd = yield* rootOf("pushCardBranch", projectId);
    // Branch refs are shared by every worktree of the repository: push only the one checked
    // out here, so a board's own checkout can't publish another board's branch.
    const head = yield* git
      .execute({
        operation: "boardPushCardBranch.head",
        cwd: worktreePath,
        args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
        allowNonZeroExit: true,
      })
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (head === null || head.exitCode !== 0 || head.stdout.trim() !== branch) {
      return { pushed: false, detail: `${branch} is not checked out in ${worktreePath}.` };
    }
    const remoteName = yield* primaryRemote(cwd);
    if (remoteName === null) return { pushed: false, detail: "The project has no git remote." };
    const pushed = yield* git
      .execute({
        operation: "boardPushCardBranch.push",
        cwd: worktreePath,
        args: ["push", "-u", remoteName, `refs/heads/${branch}:refs/heads/${branch}`],
        timeoutMs: 120_000,
        allowNonZeroExit: true,
      })
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (pushed !== null && pushed.exitCode === 0) return { pushed: true, detail: null };
    const detail = (pushed?.stderr ?? "").trim().split("\n").slice(-2).join(" ");
    return { pushed: false, detail: detail === "" ? "git push failed." : detail };
  });

  /** The branch's tip on the remote, freshly fetched; null when the remote
      does not have it, or there is no remote. A remote that can't be asked
      fails instead: "not there" offers a restart from base, which
      forgets pushed work, so it must not be guessed from a network error. */
  const remoteBranchTip: BoardWorkspace["remoteBranchTip"] = Effect.fn(
    "LocalBoardWorkspace.remoteBranchTip",
  )(function* ({ projectId, branch }) {
    const cwd = yield* rootOf("remoteBranchTip", projectId);
    const remoteName = yield* primaryRemote(cwd);
    if (remoteName === null) return null;
    const unreachable = new BoardWorkerGitError({
      operation: "remoteBranchTip",
      detail: `The remote ${remoteName} couldn't be reached.`,
    });
    const listed = yield* git
      .execute({
        operation: "boardRemoteBranchTip.lsRemote",
        cwd,
        args: ["ls-remote", "--heads", remoteName, `refs/heads/${branch}`],
        timeoutMs: 60_000,
        allowNonZeroExit: true,
      })
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (listed === null || listed.exitCode !== 0) return yield* unreachable;
    if (listed.stdout.trim().length === 0) return null;
    if (!(yield* fetchRemoteBranch("boardRemoteBranchTip.fetch", cwd, remoteName, branch))) {
      return yield* unreachable;
    }
    const line = yield* gitRef("boardRemoteBranchTip.log", cwd, [
      "log",
      "-1",
      "--format=%H%x00%s%x00%cI%x00%an",
      `refs/remotes/${remoteName}/${branch}`,
    ]);
    const [sha, subject, committedAt, author] = line.split("\0");
    if (sha === undefined || sha.length === 0) return null;
    return {
      sha,
      subject: subject ?? "",
      committedAt: committedAt ?? "",
      author: author ?? "",
    };
  });

  const pullRequestByBranch: BoardWorkspace["pullRequestByBranch"] = ({
    projectId,
    branch,
    worktreePath,
    force,
  }) =>
    (worktreePath === null
      ? rootOf("pullRequestByBranch", projectId)
      : Effect.succeed(worktreePath)
    ).pipe(
      Effect.flatMap((cwd) =>
        Effect.gen(function* () {
          if (!force) return yield* pullRequests.find({ cwd, branch });
          // A forced lookup may refresh the project's identity, which is keyed by its root, not
          // by a card's worktree. A missing root never costs the lookup itself.
          const workspaceRoot = yield* rootOf("pullRequestByBranch", projectId).pipe(
            Effect.orElseSucceed(() => cwd),
          );
          return yield* pullRequests.find({ cwd, branch, force: true, workspaceRoot });
        }).pipe(Effect.mapError(forgeFailed("find"))),
      ),
    );

  const asGitError =
    (operation: string) => (error: { readonly _tag: string; readonly message: string }) =>
      error._tag === "BoardWorkerGitError"
        ? (error as BoardWorkerGitError)
        : new BoardWorkerGitError({ operation, detail: error.message });

  // T3o (T3O-123): a finished card's worktree.
  const snapshotWorktree: BoardWorkspace["snapshotWorktree"] = Effect.fn(
    "LocalBoardWorkspace.snapshotWorktree",
  )(function* ({ projectId, worktreePath, cardKey }) {
    yield* rootOf("snapshotWorktree", projectId);
    const nowMs = yield* Clock.currentTimeMillis;
    return yield* withGit(
      snapshotBoardWorktree({
        worktreePath,
        cardKey,
        capBytes: BOARD_WORKTREE_SNAPSHOT_CAP_BYTES,
        nowMs,
      }),
    ).pipe(Effect.mapError(asGitError("snapshotWorktree")));
  });

  const stripWorktree: BoardWorkspace["stripWorktree"] = Effect.fn(
    "LocalBoardWorkspace.stripWorktree",
  )(function* ({ projectId, worktreePath, onlyIfPending }) {
    yield* rootOf("stripWorktree", projectId);
    const gitDir = yield* worktreePrivateGitDir(deps, worktreePath);
    if (gitDir === null) {
      return yield* new BoardWorkerGitError({
        operation: "stripWorktree",
        detail: `${worktreePath} has no readable git directory.`,
      });
    }
    const pending = yield* hasMarker(gitDir, STRIP_PENDING_MARKER);
    if (onlyIfPending && !pending) return { outcome: "skipped" } as const;
    if (!pending && (yield* hasMarker(gitDir, STRIPPED_MARKER))) {
      return { outcome: "skipped" } as const;
    }
    const survivors = yield* retirer.stopForStrip(worktreePath);
    if (survivors !== null) {
      yield* writeStripPendingMarker(gitDir, survivors);
      return { outcome: "pending", reason: survivors } as const;
    }
    const { freedBytes } = yield* withGit(stripBoardWorktree({ worktreePath, gitDir })).pipe(
      Effect.mapError(asGitError("stripWorktree")),
    );
    return { outcome: "stripped", freedBytes } as const;
  });

  const stopWorktreeProcesses: BoardWorkspace["stopWorktreeProcesses"] = Effect.fn(
    "LocalBoardWorkspace.stopWorktreeProcesses",
  )(function* ({ projectId, worktreePath }) {
    yield* rootOf("stopWorktreeProcesses", projectId);
    return yield* retirer.stopAll(worktreePath);
  });

  const pruneDiscarded: BoardWorkspace["pruneDiscardedRefs"] = Effect.fn(
    "LocalBoardWorkspace.pruneDiscardedRefs",
  )(function* ({ projectId }) {
    const cwd = yield* rootOf("pruneDiscardedRefs", projectId);
    const nowMs = yield* Clock.currentTimeMillis;
    return yield* withGit(
      pruneDiscardedRefs({ cwd, nowMs, maxAgeDays: BOARD_DISCARDED_REF_MAX_AGE_DAYS }),
    ).pipe(Effect.mapError(gitFailed("pruneDiscardedRefs")));
  });

  const deleteLeftover: BoardWorkspace["deleteLeftoverBranch"] = ({ projectId, branch }) =>
    rootOf("deleteLeftoverBranch", projectId).pipe(
      Effect.flatMap((cwd) =>
        withGit(deleteLeftoverBranch({ cwd, branch })).pipe(
          Effect.mapError(gitFailed("deleteLeftoverBranch")),
        ),
      ),
    );

  const reclaimWorktree: BoardWorkspace["reclaimWorktree"] = (input, stillWanted) =>
    rootOf("reclaimWorktree", input.projectId).pipe(
      Effect.flatMap((projectCwd) =>
        withGit(
          reclaimBoardCardWorktree(
            {
              projectCwd,
              worktreePath: input.worktreePath,
              baseRefName: input.baseRefName,
              branch: input.branch,
              mergedPullRequestNumbers: input.mergedPullRequestNumbers,
              openPullRequestNumber: input.openPullRequestNumber,
              fetchedBases: input.fetchedBases,
            },
            stillWanted,
          ),
        ).pipe(Effect.mapError(gitFailed("reclaimWorktree"))),
      ),
    );

  return {
    workerId: BOARD_LOCAL_WORKER_ID,
    resolveDefaultBranch,
    remoteDefaultBranch,
    ensureLocalBaseBranch,
    provisionWorktree,
    provisionWorktreeFromRemoteBranch,
    pinGhDefault,
    branchHeartbeat,
    measureBaseTip,
    createIntegrationBranch,
    probeLocalMergeConflict: probeMergeConflict,
    pullMergedBaseBranch: pullMergedBase,
    probeWorktreeDurability,
    goneWorktreePath,
    pruneWorktree,
    retireWorktree,
    listBoardWorktrees,
    deleteCardBranch: deleteBranch,
    gitUserName,
    remoteBranchTip,
    pushCardBranch,
    snapshotWorktree,
    stripWorktree,
    stopWorktreeProcesses,
    pruneDiscardedRefs: pruneDiscarded,
    deleteLeftoverBranch: deleteLeftover,
    pullRequestByBranch,
    getPullRequest: ({ projectId, number, force }) =>
      pullRequests
        .get({ projectId, number, ...(force ? { force: true } : {}) })
        .pipe(Effect.mapError(forgeFailed("get"))),
    mergePullRequest: ({ projectId, number, method }) =>
      pullRequests.merge({ projectId, number, method }).pipe(Effect.mapError(forgeFailed("merge"))),
    pullRequestMergeState: ({ projectId, number }) =>
      pullRequests
        .mergeState({ projectId, number })
        .pipe(Effect.mapError(forgeFailed("mergeState"))),
    markPullRequestReady: ({ projectId, number }) =>
      pullRequests.markReady({ projectId, number }).pipe(Effect.mapError(forgeFailed("markReady"))),
    closePullRequest: ({ projectId, number }) =>
      pullRequests.close({ projectId, number }).pipe(Effect.mapError(forgeFailed("close"))),
    pullRequestRepository: ({ projectId }) =>
      pullRequests.repository(projectId).pipe(Effect.mapError(forgeFailed("repository"))),
    reclaimWorktree,
  };
}
