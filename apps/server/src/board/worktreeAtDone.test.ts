// @effect-diagnostics nodeBuiltinImport:off
/**
 * Real-git proof of what a worker does to a finished card's worktree (T3O-123): the snapshot
 * of uncommitted work, the strip of ignored files, snapshot-ref pruning and a deleted card's
 * leftover branch.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ProjectId } from "@t3tools/contracts";
import { ServerConfig } from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { SETUP_DONE_MARKER, STRIP_PENDING_MARKER, STRIPPED_MARKER } from "./capacity/cardSetup.ts";
import { makeLocalBoardWorkspace } from "./workspace/LocalBoardWorkspace.ts";
import {
  deleteLeftoverBranch,
  isKeptIgnoredEntry,
  pruneDiscardedRefs,
  snapshotBoardWorktree,
  snapshotStamp,
  stripBoardWorktree,
} from "./worktreeAtDone.ts";

const GitLayer = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3o-at-done-test-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const NOW = Date.UTC(2026, 10, 18, 10, 5, 3);
const PROJECT = ProjectId.make("project-1");

const sh = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* driver.execute({
      operation: "worktreeAtDone.test",
      cwd,
      args,
      timeoutMs: 20_000,
      ...(env === undefined ? {} : { env }),
    });
    return result.stdout.trim();
  });

const write = (path: string, contents: string) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, contents);
};

/** A repository with a card worktree on `board/t3o-1`, its git dir, and a temp root. */
const repoWithWorktree = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = NodeFS.realpathSync(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3o-at-done-" }),
  );
  const repo = NodePath.join(root, "repo");
  NodeFS.mkdirSync(repo);
  yield* sh(repo, ["init", "--initial-branch=main"]);
  yield* sh(repo, ["config", "user.email", "test@test.com"]);
  yield* sh(repo, ["config", "user.name", "Test"]);
  write(NodePath.join(repo, "README.md"), "# test\n");
  write(NodePath.join(repo, ".gitignore"), "target/\nnode_modules/\n.env*\n.vscode/\n");
  yield* sh(repo, ["add", "."]);
  yield* sh(repo, ["commit", "-m", "initial"]);
  const worktree = NodePath.join(root, "worktrees", "t3o-1");
  yield* sh(repo, ["worktree", "add", "-b", "board/t3o-1", worktree]);
  const gitDir = yield* sh(worktree, ["rev-parse", "--absolute-git-dir"]);
  return { root, repo, worktree, gitDir };
});

describe("snapshotBoardWorktree", () => {
  it.effect("saves modified and untracked files under a discarded ref, leaving the tree", () =>
    Effect.gen(function* () {
      const { repo, worktree } = yield* repoWithWorktree;
      write(NodePath.join(worktree, "README.md"), "# changed\n");
      write(NodePath.join(worktree, "src", "new.ts"), "export {};\n");
      write(NodePath.join(worktree, "target", "big.bin"), "x".repeat(1000));
      const result = yield* snapshotBoardWorktree({
        worktreePath: worktree,
        cardKey: "T3O-1",
        capBytes: 1024 * 1024,
        nowMs: NOW,
      });
      assert.strictEqual(result.outcome, "snapshotted");
      if (result.outcome !== "snapshotted") return;
      assert.strictEqual(result.ref, "refs/t3o/discarded/T3O-1-20261118T100503");
      // The ref lives in the shared repository, visible from the project checkout.
      assert.strictEqual(yield* sh(repo, ["rev-parse", result.ref]), result.sha);
      assert.strictEqual(yield* sh(repo, ["show", `${result.ref}:README.md`]), "# changed");
      assert.strictEqual(yield* sh(repo, ["show", `${result.ref}:src/new.ts`]), "export {};");
      const files = yield* sh(repo, ["ls-tree", "-r", "--name-only", result.ref]);
      assert.notInclude(files, "target/big.bin");
      assert.strictEqual(
        yield* sh(repo, ["log", "-1", "--format=%s", result.ref]),
        "t3o: uncommitted work of T3O-1 before its worktree was removed",
      );
      // Its parent is the branch tip, and the worktree's own index is untouched.
      assert.strictEqual(
        yield* sh(repo, ["rev-parse", `${result.ref}^`]),
        yield* sh(repo, ["rev-parse", "board/t3o-1"]),
      );
      assert.strictEqual(yield* sh(worktree, ["status", "--porcelain"]), "M README.md\n?? src/");
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("saves nothing from a clean worktree, whatever it ignores", () =>
    Effect.gen(function* () {
      const { repo, worktree } = yield* repoWithWorktree;
      write(NodePath.join(worktree, "node_modules", "a.js"), "1");
      const result = yield* snapshotBoardWorktree({
        worktreePath: worktree,
        cardKey: "T3O-1",
        capBytes: 1024,
        nowMs: NOW,
      });
      assert.deepStrictEqual(result, { outcome: "nothing" });
      assert.strictEqual(yield* sh(repo, ["for-each-ref", "refs/t3o/"]), "");
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("saves a clean worktree's commits on no remote under a ref of their own", () =>
    Effect.gen(function* () {
      const { repo, worktree } = yield* repoWithWorktree;
      write(NodePath.join(worktree, "feature.ts"), "export {};\n");
      yield* sh(worktree, ["add", "."]);
      // Committed long before the save: the ref must still age from when it was saved.
      yield* sh(worktree, ["commit", "-m", "unpushed"], {
        GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
        GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
      });
      const result = yield* snapshotBoardWorktree({
        worktreePath: worktree,
        cardKey: "T3O-1",
        capBytes: 1024,
        nowMs: NOW,
      });
      const head = yield* sh(worktree, ["rev-parse", "HEAD"]);
      const ref = "refs/t3o/discarded/T3O-1-20261118T100503";
      assert.deepStrictEqual(result, {
        outcome: "snapshotted",
        ref,
        sha: yield* sh(repo, ["rev-parse", ref]),
        commitsOnly: true,
      });
      assert.strictEqual(yield* sh(repo, ["rev-parse", `${ref}^`]), head);
      assert.strictEqual(
        yield* sh(repo, ["rev-parse", `${ref}^{tree}`]),
        yield* sh(repo, ["rev-parse", `${head}^{tree}`]),
      );
      // It outlives the branch, and the daily prune.
      yield* sh(repo, ["worktree", "remove", "--force", worktree]);
      yield* sh(repo, ["branch", "-D", "board/t3o-1"]);
      assert.deepStrictEqual(
        yield* pruneDiscardedRefs({ cwd: repo, nowMs: NOW + 86_400_000, maxAgeDays: 30 }),
        { deleted: 0 },
      );
      assert.strictEqual(yield* sh(repo, ["log", "-1", "--format=%s", `${ref}^`]), "unpushed");
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("reuses the commits-only ref, and saves nothing once another branch has HEAD", () =>
    Effect.gen(function* () {
      const { repo, worktree } = yield* repoWithWorktree;
      write(NodePath.join(worktree, "feature.ts"), "export {};\n");
      yield* sh(worktree, ["add", "."]);
      yield* sh(worktree, ["commit", "-m", "unpushed"]);
      const snapshot = (nowMs: number) =>
        snapshotBoardWorktree({ worktreePath: worktree, cardKey: "T3O-1", capBytes: 1024, nowMs });
      const first = yield* snapshot(NOW);
      assert.strictEqual(first.outcome, "snapshotted");
      if (first.outcome !== "snapshotted") return;
      const again = yield* snapshot(NOW + 60_000);
      assert.deepStrictEqual(again, { ...first, reused: true });
      yield* sh(repo, ["branch", "elsewhere", "board/t3o-1"]);
      yield* sh(repo, ["update-ref", "-d", "refs/t3o/discarded/T3O-1-20261118T100503"]);
      assert.deepStrictEqual(yield* snapshot(NOW + 120_000), { outcome: "nothing" });
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("refuses changes over the cap, saving only unpushed commits", () =>
    Effect.gen(function* () {
      const { repo, worktree } = yield* repoWithWorktree;
      write(NodePath.join(worktree, "data", "dump.sql"), "y".repeat(5000));
      const snapshot = () =>
        snapshotBoardWorktree({
          worktreePath: worktree,
          cardKey: "T3O-1",
          capBytes: 4096,
          nowMs: NOW,
        });
      assert.deepStrictEqual(yield* snapshot(), { outcome: "over-cap", bytes: 5000 });
      assert.strictEqual(yield* sh(repo, ["for-each-ref", "refs/t3o/"]), "");

      write(NodePath.join(worktree, "feature.ts"), "export {};\n");
      yield* sh(worktree, ["add", "feature.ts"]);
      yield* sh(worktree, ["commit", "-m", "unpushed"]);
      const result = yield* snapshot();
      const ref = "refs/t3o/discarded/T3O-1-20261118T100503";
      assert.deepStrictEqual(result, {
        outcome: "over-cap",
        bytes: 5000,
        commits: { ref, sha: yield* sh(repo, ["rev-parse", ref]) },
      });
      assert.strictEqual(
        yield* sh(repo, ["rev-parse", `${ref}^`]),
        yield* sh(worktree, ["rev-parse", "HEAD"]),
      );
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("fails, rather than saving a partial snapshot, when git cannot read the tree", () =>
    Effect.gen(function* () {
      const { root } = yield* repoWithWorktree;
      const notARepo = NodePath.join(root, "plain");
      NodeFS.mkdirSync(notARepo);
      const result = yield* snapshotBoardWorktree({
        worktreePath: notARepo,
        cardKey: "T3O-1",
        capBytes: 4096,
        nowMs: NOW,
      }).pipe(Effect.flip);
      assert.strictEqual(result._tag, "BoardWorkerGitError");
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect(
    "saves no bare pointer for a nested repository or dirty submodule, only unpushed commits",
    () =>
      Effect.gen(function* () {
        const { root, repo, worktree } = yield* repoWithWorktree;
        const snapshot = () =>
          snapshotBoardWorktree({
            worktreePath: worktree,
            cardKey: "T3O-1",
            capBytes: 1024 * 1024,
            nowMs: NOW,
          });

        const nested = NodePath.join(worktree, "vendor", "lib");
        NodeFS.mkdirSync(nested, { recursive: true });
        yield* sh(nested, ["init", "--initial-branch=main"]);
        write(NodePath.join(nested, "work.ts"), "unsaved\n");
        yield* sh(nested, ["-c", "user.email=t@t", "-c", "user.name=T", "add", "."]);
        yield* sh(nested, ["-c", "user.email=t@t", "-c", "user.name=T", "commit", "-m", "x"]);
        assert.deepStrictEqual(yield* snapshot(), {
          outcome: "nested-repository",
          path: "vendor/lib",
        });
        NodeFS.rmSync(NodePath.join(worktree, "vendor"), { recursive: true, force: true });

        // A registered submodule whose only change is uncommitted work inside it.
        const upstream = NodePath.join(root, "sub-upstream");
        NodeFS.mkdirSync(upstream);
        yield* sh(upstream, ["init", "--initial-branch=main"]);
        write(NodePath.join(upstream, "a.txt"), "a\n");
        yield* sh(upstream, ["add", "."]);
        yield* sh(upstream, ["-c", "user.email=t@t", "-c", "user.name=T", "commit", "-m", "a"]);
        yield* sh(worktree, [
          "-c",
          "protocol.file.allow=always",
          "submodule",
          "add",
          upstream,
          "sub",
        ]);
        yield* sh(worktree, ["commit", "-m", "add sub"]);
        write(NodePath.join(worktree, "sub", "a.txt"), "changed\n");
        // Its commit adding the submodule is on no remote, so that much is saved.
        const dirty = yield* snapshot();
        assert.strictEqual(dirty.outcome, "nested-repository");
        if (dirty.outcome !== "nested-repository") return;
        assert.strictEqual(dirty.path, "sub");
        assert.strictEqual(
          yield* sh(repo, ["for-each-ref", "--format=%(refname)", "refs/t3o/"]),
          dirty.commits?.ref,
        );
      }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("reuses the card's last snapshot for the same work, and saves changed work anew", () =>
    Effect.gen(function* () {
      const { repo, worktree } = yield* repoWithWorktree;
      write(NodePath.join(worktree, "README.md"), "# changed\n");
      const snapshot = (nowMs: number) =>
        snapshotBoardWorktree({
          worktreePath: worktree,
          cardKey: "T3O-1",
          capBytes: 1024 * 1024,
          nowMs,
        });
      const first = yield* snapshot(NOW);
      assert.strictEqual(first.outcome, "snapshotted");
      if (first.outcome !== "snapshotted") return;
      assert.isUndefined(first.reused);

      // A removal that failed after the snapshot retries a minute later.
      const again = yield* snapshot(NOW + 60_000);
      assert.deepStrictEqual(again, {
        outcome: "snapshotted",
        ref: first.ref,
        sha: first.sha,
        reused: true,
      });
      assert.strictEqual(
        yield* sh(repo, ["for-each-ref", "--format=%(refname)", "refs/t3o/"]),
        first.ref,
      );

      write(NodePath.join(worktree, "README.md"), "# changed again\n");
      const changed = yield* snapshot(NOW + 120_000);
      assert.strictEqual(changed.outcome, "snapshotted");
      if (changed.outcome !== "snapshotted") return;
      assert.notStrictEqual(changed.ref, first.ref);
      assert.isUndefined(changed.reused);
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("names its ref by UTC second", () =>
    Effect.sync(() => {
      assert.strictEqual(snapshotStamp(Date.UTC(2026, 0, 2, 3, 4, 5, 678)), "20260102T030405");
    }),
  );
});

describe("stripBoardWorktree", () => {
  it.effect(
    "deletes ignored build output, keeps .env files, editor folders and tracked files",
    () =>
      Effect.gen(function* () {
        const { worktree, gitDir } = yield* repoWithWorktree;
        write(NodePath.join(worktree, "target", "debug", "app"), "z".repeat(2000));
        write(NodePath.join(worktree, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
        write(NodePath.join(worktree, ".env.local"), "SECRET=1\n");
        write(NodePath.join(worktree, ".vscode", "settings.json"), "{}\n");
        write(NodePath.join(gitDir, SETUP_DONE_MARKER), "done\n");
        write(NodePath.join(gitDir, STRIP_PENDING_MARKER), "cargo is still running\n");

        const result = yield* stripBoardWorktree({ worktreePath: worktree, gitDir });

        assert.isAtLeast(result.freedBytes, 2000);
        assert.isFalse(NodeFS.existsSync(NodePath.join(worktree, "target")));
        assert.isFalse(NodeFS.existsSync(NodePath.join(worktree, "node_modules")));
        assert.isTrue(NodeFS.existsSync(NodePath.join(worktree, ".env.local")));
        assert.isTrue(NodeFS.existsSync(NodePath.join(worktree, ".vscode", "settings.json")));
        assert.isTrue(NodeFS.existsSync(NodePath.join(worktree, "README.md")));
        assert.isTrue(NodeFS.existsSync(NodePath.join(worktree, ".gitignore")));
        // Setup runs again if the worktree is reused; the strip is recorded once.
        assert.isFalse(NodeFS.existsSync(NodePath.join(gitDir, SETUP_DONE_MARKER)));
        assert.isFalse(NodeFS.existsSync(NodePath.join(gitDir, STRIP_PENDING_MARKER)));
        assert.isTrue(NodeFS.existsSync(NodePath.join(gitDir, STRIPPED_MARKER)));
      }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("keeps a nested repository and kept files inside a wholly ignored directory", () =>
    Effect.gen(function* () {
      const { worktree, gitDir } = yield* repoWithWorktree;
      write(NodePath.join(worktree, ".gitignore"), "vendor/\nbuild/\n");
      const nested = NodePath.join(worktree, "vendor", "lib");
      write(NodePath.join(nested, "lib.c"), "int x;\n");
      yield* sh(nested, ["init", "--initial-branch=main"]);
      write(NodePath.join(worktree, "vendor", "cache.bin"), "z".repeat(2000));
      write(NodePath.join(worktree, "build", "out", ".env"), "SECRET=1\n");
      write(NodePath.join(worktree, "build", "out", "app.js"), "z".repeat(500));
      write(NodePath.join(worktree, "build", "tmp", "x.o"), "z".repeat(500));
      // A dependency tree goes whole, whatever its packages ship.
      write(NodePath.join(worktree, "build", "node_modules", "pkg", ".env.example"), "A=1\n");
      write(NodePath.join(worktree, "build", "node_modules", "pkg", ".vscode", "x.json"), "{}\n");

      const result = yield* stripBoardWorktree({ worktreePath: worktree, gitDir });

      assert.isAtLeast(result.freedBytes, 3000);
      assert.isTrue(NodeFS.existsSync(NodePath.join(nested, ".git")));
      assert.isTrue(NodeFS.existsSync(NodePath.join(nested, "lib.c")));
      assert.isFalse(NodeFS.existsSync(NodePath.join(worktree, "vendor", "cache.bin")));
      assert.isTrue(NodeFS.existsSync(NodePath.join(worktree, "build", "out", ".env")));
      assert.isFalse(NodeFS.existsSync(NodePath.join(worktree, "build", "out", "app.js")));
      assert.isFalse(NodeFS.existsSync(NodePath.join(worktree, "build", "tmp")));
      assert.isFalse(NodeFS.existsSync(NodePath.join(worktree, "build", "node_modules")));
      assert.isTrue(NodeFS.existsSync(NodePath.join(gitDir, STRIPPED_MARKER)));
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("counts no bytes for, and stays owed, what it could not delete", () =>
    Effect.gen(function* () {
      const { worktree, gitDir } = yield* repoWithWorktree;
      const locked = NodePath.join(worktree, "target", "debug");
      write(NodePath.join(locked, "app"), "z".repeat(2000));
      NodeFS.chmodSync(locked, 0o555);
      yield* Effect.addFinalizer(() => Effect.sync(() => NodeFS.chmodSync(locked, 0o755)));

      const result = yield* stripBoardWorktree({ worktreePath: worktree, gitDir });

      assert.equal(result.freedBytes, 0);
      assert.isTrue(NodeFS.existsSync(NodePath.join(locked, "app")));
      assert.isTrue(NodeFS.existsSync(NodePath.join(gitDir, STRIP_PENDING_MARKER)));
      assert.isFalse(NodeFS.existsSync(NodePath.join(gitDir, STRIPPED_MARKER)));
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );

  it.effect("keeps what a strip must leave, at any depth", () =>
    Effect.sync(() => {
      assert.isTrue(isKeptIgnoredEntry(".env"));
      assert.isTrue(isKeptIgnoredEntry("apps/web/.env.production"));
      assert.isTrue(isKeptIgnoredEntry(".claude/"));
      assert.isTrue(isKeptIgnoredEntry("tools/.idea/workspace.xml"));
      assert.isFalse(isKeptIgnoredEntry("target/"));
      assert.isFalse(isKeptIgnoredEntry("dist/environment.js"));
    }),
  );
});

describe("the local workspace's strip", () => {
  const workspaceOver = (repo: string, survivors: () => string | null) =>
    Effect.gen(function* () {
      const git = yield* GitVcsDriver.GitVcsDriver;
      return makeLocalBoardWorkspace({
        git,
        pullRequests: {} as never,
        retirer: {
          retire: () => Effect.die("unexpected retire"),
          stopForStrip: () => Effect.sync(survivors),
          stopAll: () => Effect.die("unexpected stopAll"),
        },
        fileSystem: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        projectRoot: () => Effect.succeed(repo),
        worktreeRoots: Effect.succeed([]),
      });
    });

  it.effect("marks a worktree a foreign process holds, and a sweep strips only marked ones", () =>
    Effect.gen(function* () {
      const { repo, worktree, gitDir } = yield* repoWithWorktree;
      write(NodePath.join(worktree, "target", "out"), "1");
      let running: string | null = "cargo is still running in the worktree";
      const workspace = yield* workspaceOver(repo, () => running);
      const strip = (onlyIfPending: boolean) =>
        workspace.stripWorktree({ projectId: PROJECT, worktreePath: worktree, onlyIfPending });

      // A sweep never strips a kept worktree with no pending strip (one kept before T3O-123).
      assert.deepStrictEqual(yield* strip(true), { outcome: "skipped" });
      assert.isTrue(NodeFS.existsSync(NodePath.join(worktree, "target")));

      assert.deepStrictEqual(yield* strip(false), {
        outcome: "pending",
        reason: "cargo is still running in the worktree",
      });
      assert.isTrue(NodeFS.existsSync(NodePath.join(gitDir, STRIP_PENDING_MARKER)));
      assert.isTrue(NodeFS.existsSync(NodePath.join(worktree, "target")));

      running = null;
      const swept = yield* strip(true);
      assert.strictEqual(swept.outcome, "stripped");
      assert.isFalse(NodeFS.existsSync(NodePath.join(worktree, "target")));
      // Once only: a later finish trigger leaves a stripped worktree alone.
      assert.deepStrictEqual(yield* strip(false), { outcome: "skipped" });
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );
});

describe("pruneDiscardedRefs", () => {
  it.effect("drops snapshot refs older than the window and keeps newer ones", () =>
    Effect.gen(function* () {
      const { repo } = yield* repoWithWorktree;
      const tree = yield* sh(repo, ["rev-parse", "HEAD^{tree}"]);
      const commitAt = (date: string) =>
        sh(repo, ["commit-tree", tree, "-m", "snapshot"], {
          GIT_COMMITTER_DATE: date,
          GIT_AUTHOR_DATE: date,
        });
      const old = yield* commitAt("2026-10-18T10:00:00Z");
      const fresh = yield* commitAt("2026-11-17T10:00:00Z");
      yield* sh(repo, ["update-ref", "refs/t3o/discarded/T3O-1-old", old]);
      yield* sh(repo, ["update-ref", "refs/t3o/discarded/T3O-2-new", fresh]);
      yield* sh(repo, ["update-ref", "refs/t3o/other/T3O-3", old]);

      const result = yield* pruneDiscardedRefs({ cwd: repo, nowMs: NOW, maxAgeDays: 30 });

      assert.deepStrictEqual(result, { deleted: 1 });
      const left = yield* sh(repo, ["for-each-ref", "--format=%(refname)", "refs/t3o/"]);
      assert.deepStrictEqual(left.split("\n"), [
        "refs/t3o/discarded/T3O-2-new",
        "refs/t3o/other/T3O-3",
      ]);
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );
});

describe("deleteLeftoverBranch", () => {
  it.effect("deletes a local branch no worktree holds, and skips one a worktree holds", () =>
    Effect.gen(function* () {
      const { repo } = yield* repoWithWorktree;
      yield* sh(repo, ["branch", "board/t3o-2"]);
      assert.deepStrictEqual(yield* deleteLeftoverBranch({ cwd: repo, branch: "board/t3o-2" }), {
        deleted: true,
        skippedReason: null,
      });
      assert.strictEqual(yield* sh(repo, ["branch", "--list", "board/t3o-2"]), "");
      assert.deepStrictEqual(yield* deleteLeftoverBranch({ cwd: repo, branch: "board/t3o-1" }), {
        deleted: false,
        skippedReason: "a worktree has it checked out",
      });
      assert.deepStrictEqual(yield* deleteLeftoverBranch({ cwd: repo, branch: "board/gone" }), {
        deleted: false,
        skippedReason: "no such branch",
      });
    }).pipe(Effect.scoped, Effect.provide(GitLayer)),
  );
});
