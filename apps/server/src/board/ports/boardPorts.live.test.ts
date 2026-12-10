/**
 * The port adapters against stubbed upstream services: each port
 * forwards to the upstream service it narrows. Testkits stub the ports
 * directly, so without this a broken adapter would only surface in prod.
 */
import { SourceControlProviderKind } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { GitManager } from "../../git/GitManager.ts";
import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { ProjectSetupScriptRunner } from "../../project/ProjectSetupScriptRunner.ts";
import { SourceControlProviderRegistry } from "../../sourceControl/SourceControlProviderRegistry.ts";
import { TerminalManager } from "../../terminal/Manager.ts";
import type { BoardServerLive } from "../serverLayer.ts";
import { BoardForgeRecognition } from "./BoardForgeRecognition.ts";
import { BoardForgeRecognitionLive } from "./BoardForgeRecognition.live.ts";
import { BoardGitStatus } from "./BoardGitStatus.ts";
import { BoardGitStatusLive } from "./BoardGitStatus.live.ts";
import { BoardSetupScriptRunner } from "./BoardSetupScriptRunner.ts";
import { BoardSetupScriptRunnerLive } from "./BoardSetupScriptRunner.live.ts";
import { BoardTerminals } from "./BoardTerminals.ts";
import { BoardTerminalsLive } from "./BoardTerminals.live.ts";

// `serverLayer.ts` provides every port itself: none may leak into what
// `server.ts` has to provide. Checked by the typecheck, not at runtime.
type BoardServerRequirements = Layer.Services<typeof BoardServerLive>;
const portsAreProvided: [
  Extract<
    BoardServerRequirements,
    BoardSetupScriptRunner | BoardTerminals | BoardGitStatus | BoardForgeRecognition
  >,
] extends [never]
  ? true
  : false = true;

describe("board port adapters", () => {
  it.effect("forward each call to the upstream service", () => {
    const calls: Array<string> = [];
    const upstream = Layer.mergeAll(
      Layer.mock(ProjectSetupScriptRunner)({
        runForThread: (input) =>
          Effect.sync(() => {
            calls.push(`setup:${input.threadId}:${input.worktreePath}`);
            return { status: "no-script" as const };
          }),
      }),
      Layer.mock(TerminalManager)({
        close: (input) => Effect.sync(() => void calls.push(`close:${input.threadId}`)),
      }),
      Layer.mock(GitManager)({
        branchPullRequest: (input) =>
          Effect.sync(() => {
            calls.push(`branchPullRequest:${input.cwd}:${input.branch}`);
            return null;
          }),
        invalidateStatus: (cwd) => Effect.sync(() => void calls.push(`invalidate:${cwd}`)),
      }),
    );
    return Effect.gen(function* () {
      const setup = yield* BoardSetupScriptRunner;
      const terminals = yield* BoardTerminals;
      const git = yield* BoardGitStatus;

      const result = yield* setup.runForThread({ threadId: "thread-1", worktreePath: "/wt" });
      yield* terminals.close({ threadId: "thread-1", deleteHistory: false });
      yield* git.invalidateStatus("/repo");
      const pullRequest = yield* git.branchPullRequest({ cwd: "/repo", branch: "board/t-1" });

      assert.isTrue(portsAreProvided);
      assert.deepStrictEqual(result, { status: "no-script" });
      assert.isNull(pullRequest);
      assert.deepStrictEqual(calls, [
        "setup:thread-1:/wt",
        "close:thread-1",
        "invalidate:/repo",
        "branchPullRequest:/repo:board/t-1",
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(BoardSetupScriptRunnerLive, BoardTerminalsLive, BoardGitStatusLive).pipe(
          Layer.provide(upstream),
        ),
      ),
    );
  });

  it.effect("recognise a remote by its host, and refresh both of a project's forge caches", () => {
    const calls: Array<string> = [];
    const contexts = new Map([
      ["/ssh", "git@Git.Example.test:team/repo.git"],
      ["/http", "https://user:secret@git.example.test:3000/team/repo.git"],
      ["/local", "/srv/repo.git"],
    ]);
    const upstream = Layer.mergeAll(
      Layer.mock(SourceControlProviderRegistry)({
        resolveLink: () => Effect.undefined,
        resolveHandle: ({ cwd }) => {
          const remoteUrl = contexts.get(cwd);
          return Effect.succeed({
            provider: undefined as never,
            context:
              remoteUrl === undefined
                ? null
                : {
                    provider: {
                      kind: SourceControlProviderKind.make("unknown"),
                      name: "x",
                      baseUrl: "",
                    },
                    remoteName: "origin",
                    remoteUrl,
                  },
          });
        },
        refreshRemotes: Effect.sync(() => void calls.push("refreshRemotes")),
      }),
      Layer.mock(ProjectEnrichmentService)({
        refreshRepositoryIdentity: (root) => Effect.sync(() => void calls.push(`identity:${root}`)),
      }),
    );
    return Effect.gen(function* () {
      const forges = yield* BoardForgeRecognition;
      assert.deepStrictEqual(yield* forges.recognise({ cwd: "/ssh" }), {
        kind: SourceControlProviderKind.make("unknown"),
        host: "git.example.test",
      });
      assert.strictEqual(
        (yield* forges.recognise({ cwd: "/http" }))?.host,
        "git.example.test:3000",
      );
      assert.isNull(yield* forges.recognise({ cwd: "/local" }));
      assert.isNull(yield* forges.recognise({ cwd: "/none" }));
      yield* forges.refreshProject("/repo");
      assert.deepStrictEqual(calls, ["refreshRemotes", "identity:/repo"]);
    }).pipe(Effect.provide(BoardForgeRecognitionLive.pipe(Layer.provide(upstream))));
  });
});
