/**
 * The wiring between the board and upstream's forge services: "Check again" bypasses
 * the lookup cache and its failure backoff, pull requests are addressed by the board's
 * repository (host-qualified for a fork), and the refusal probe reads post-merge state.
 */
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type {
  RepositoryIdentity,
  ProjectId,
  PullRequestDetail,
  PullRequestInvalidateInput,
  PullRequestRef,
  PullRequestUpdateInput,
} from "@t3tools/contracts";
import {
  GitCommandError,
  PullRequestOperationError,
  PullRequestUnavailableError,
  SourceControlProviderError,
  SourceControlProviderKind,
} from "@t3tools/contracts";

import type { GitBranchPullRequest } from "../git/GitManager.ts";
import * as BoardPullRequestGateway from "./BoardPullRequestGateway.ts";
import { BoardForgeRecognition, type BoardRecognisedForge } from "./ports/BoardForgeRecognition.ts";
import { BoardGitStatus } from "./ports/BoardGitStatus.ts";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { ThreadGateway, type BoardProjectDetail } from "./ThreadGateway.ts";
import { inertThreadGateway } from "./threadGateway.testkit.ts";

/** How upstream reports a host that was asked and said no: the placeholder
    `VcsProcessExitError` leaves behind once the subprocess's stderr is
    dropped, wrapped with the provider error as its cause. */
function hostRefusal(reason: PullRequestProviderError["reason"] = "failed") {
  return new PullRequestOperationError({
    operation: "runAction",
    detail: "Process exited with a non-zero status.",
    cause: new PullRequestProviderError({
      provider: SourceControlProviderKind.make("github"),
      operation: "runAction",
      reason,
      detail: "Process exited with a non-zero status.",
    }),
  });
}

const PROJECT = "project-1" as ProjectId;

function project(repository: string | null): BoardProjectDetail {
  return {
    id: PROJECT,
    title: "T3o",
    workspaceRoot: "/repo",
    deleted: false,
    scripts: [],
    repositoryIdentity:
      repository === null
        ? null
        : {
            canonicalKey: `github.com/${repository}`,
            locator: {
              source: "git-remote" as const,
              remoteName: "origin",
              remoteUrl: `https://github.com/${repository}.git`,
            },
            provider: SourceControlProviderKind.make("github"),
            displayName: repository,
          },
  };
}

function detail(overrides: Partial<PullRequestDetail> = {}): PullRequestDetail {
  return {
    provider: SourceControlProviderKind.make("github"),
    capabilities: {} as PullRequestDetail["capabilities"],
    viewerPermissions: {} as PullRequestDetail["viewerPermissions"],
    projectId: PROJECT,
    projectTitle: "T3o",
    workspaceRoot: "/repo",
    repository: "brentkelly/t3code-orchestrator",
    number: 110,
    title: "A change",
    body: "",
    url: "https://github.com/brentkelly/t3code-orchestrator/pull/110",
    author: null,
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    additions: 0,
    deletions: 0,
    changedFiles: 0,
    headBranch: "board/t3o-47",
    baseBranch: "t3o",
    createdAt: "2026-09-21T00:00:00Z",
    updatedAt: "2026-09-21T00:00:00Z",
    mergedAt: null,
    closedAt: null,
    reviewers: [],
    labels: [],
    checks: [],
    mergeCapabilities: { merge: true, squash: true, rebase: true },
    baseComparison: "up-to-date",
    ...overrides,
  };
}

/** A host-qualified reference records as `host=<host>:`; a hostless one as nothing. */
const hostOf = (reference: { readonly host?: string | undefined }) =>
  reference.host === undefined ? "" : `host=${reference.host}:`;

/** A gateway over recording stubs of the services it delegates to. */
function makeGateway(
  options: {
    readonly repository?: string | null;
    readonly detail?: PullRequestDetail;
    readonly runActionFails?: boolean;
    readonly runActionError?: unknown;
    /** `remote.origin.url`. Absent is a checkout with no origin. */
    readonly originUrl?: string;
    /** The first `remote.origin.url` read fails, as a spawn error would. */
    readonly originReadFailsOnce?: boolean;
    /** What each branch lookup finds, read afresh. */
    readonly findOf?: () => GitBranchPullRequest | null;
    /** What the remote is recognised as, read afresh; an Error fails the recognition. */
    readonly forgeOf?: () => BoardRecognisedForge | null | Error;
    /** Run by a project refresh: a repaired login takes effect here. */
    readonly onRefresh?: () => void;
    /** While true, every pull-request operation is refused before the host is asked. */
    readonly unsupported?: () => boolean;
    readonly identityOf?: () => RepositoryIdentity | null;
  } = {},
) {
  const refuseUnsupported = Effect.suspend(() =>
    options.unsupported?.() === true
      ? Effect.fail(new PullRequestUnavailableError({ reason: "provider-unsupported" }))
      : Effect.void,
  );
  const calls: string[] = [];
  const configReads: string[] = [];
  const layer = BoardPullRequestGateway.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(BoardGitStatus)({
          branchPullRequest: (input) =>
            Effect.sync(() => {
              calls.push(`branchPullRequest:${input.cwd}:${input.branch}`);
              return options.findOf?.() ?? null;
            }),
          invalidateStatus: (cwd) =>
            Effect.sync(() => {
              calls.push(`invalidateStatus:${cwd}`);
            }),
        }),
        Layer.succeed(
          BoardForgeRecognition,
          BoardForgeRecognition.of({
            recognise: ({ cwd }) =>
              Effect.suspend(() => {
                calls.push(`recognise:${cwd}`);
                const forge = options.forgeOf?.() ?? null;
                return forge instanceof Error
                  ? Effect.fail(
                      new SourceControlProviderError({
                        provider: SourceControlProviderKind.make("unknown"),
                        operation: "detectProvider",
                        cwd,
                        detail: forge.message,
                      }),
                    )
                  : Effect.succeed(forge);
              }),
            refreshProject: (workspaceRoot) =>
              Effect.sync(() => {
                calls.push(`refreshProject:${workspaceRoot}`);
                options.onRefresh?.();
              }),
          }),
        ),
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          readConfigValue: (cwd, key) =>
            Effect.suspend(() => {
              configReads.push(`${cwd}:${key}`);
              if (options.originReadFailsOnce === true && configReads.length === 1) {
                return Effect.fail(
                  new GitCommandError({
                    operation: "git.readConfigValue",
                    command: "git config",
                    cwd,
                    detail: "spawn failed",
                  }),
                );
              }
              return Effect.succeed(
                cwd === "/repo" && key === "remote.origin.url" ? (options.originUrl ?? null) : null,
              );
            }),
        }),
        Layer.succeed(
          ThreadGateway,
          inertThreadGateway({
            project: (projectId) =>
              Effect.sync(() =>
                projectId !== PROJECT
                  ? null
                  : options.identityOf !== undefined
                    ? { ...project(null), repositoryIdentity: options.identityOf() }
                    : project(
                        options.repository === undefined
                          ? "brentkelly/t3code-orchestrator"
                          : options.repository,
                      ),
              ),
          }),
        ),
        Layer.mock(PullRequestService.PullRequestService)({
          runAction: (input) =>
            Effect.suspend(() => {
              calls.push(
                `runAction:${hostOf(input)}${input.repository}:${input.number}:${input.action}:${input.mergeMethod}`,
              );
              if (options.runActionError !== undefined) {
                return Effect.fail(options.runActionError as PullRequestOperationError);
              }
              return options.runActionFails === true
                ? Effect.fail(hostRefusal())
                : Effect.undefined;
            }).pipe(Effect.tap(() => refuseUnsupported)),
          invalidate: (input: PullRequestInvalidateInput) =>
            Effect.sync(() => {
              calls.push(
                `invalidate:${input.reference === undefined ? "" : hostOf(input.reference)}${input.reference?.repository}:${input.reference?.number}`,
              );
            }),
          update: (input: PullRequestUpdateInput) =>
            Effect.sync(() => {
              calls.push(
                `update:${hostOf(input)}${input.repository}:${input.number}:title=${input.title}`,
              );
            }),
          detail: (input: PullRequestRef) =>
            refuseUnsupported.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  calls.push(
                    `detail:${hostOf(input)}${input.repository}:${input.number}:allowStale=${input.allowStale}`,
                  );
                  return options.detail ?? detail();
                }),
              ),
            ),
          summary: (input: PullRequestRef) =>
            refuseUnsupported.pipe(
              Effect.andThen(
                Effect.sync(() => {
                  calls.push(
                    `summary:${hostOf(input)}${input.repository}:${input.number}:allowStale=${input.allowStale}`,
                  );
                  const current = options.detail ?? detail();
                  return {
                    provider: current.provider,
                    projectId: current.projectId,
                    repository: current.repository,
                    number: current.number,
                    title: current.title,
                    url: current.url,
                    state: current.state,
                    ...(current.isDraft === true ? { isDraft: true } : {}),
                    headBranch: current.headBranch,
                    baseBranch: current.baseBranch,
                    updatedAt: current.updatedAt,
                  };
                }),
              ),
            ),
        }),
      ),
    ),
  );
  return { calls, configReads, layer };
}

describe("BoardPullRequestGateway.find", () => {
  it.effect("invalidates this checkout before a forced lookup", () => {
    const { calls, layer } = makeGateway();
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const found = yield* gateway.find({ cwd: "/repo", branch: "board/t3o-47", force: true });

      // The epoch bump comes first, and not `{ refresh: true }`: refresh clears a
      // cached answer, but "Check again" exists for a cached failure, which only
      // the epoch (part of the cache key) gets past.
      assert.deepStrictEqual(calls, [
        "invalidateStatus:/repo",
        "branchPullRequest:/repo:board/t3o-47",
        "recognise:/repo",
      ]);
      assert.equal(found, null);
    }).pipe(Effect.provide(layer));
  });

  it.effect("leaves the cache alone on an unforced lookup", () => {
    const { calls, layer } = makeGateway();
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.find({ cwd: "/repo", branch: "board/t3o-47" });
      yield* gateway.find({ cwd: "/repo", branch: "board/t3o-47", force: false });

      assert.deepStrictEqual(calls, [
        "branchPullRequest:/repo:board/t3o-47",
        "recognise:/repo",
        "branchPullRequest:/repo:board/t3o-47",
        "recognise:/repo",
      ]);
    }).pipe(Effect.provide(layer));
  });
});

describe("BoardPullRequestGateway.get", () => {
  it.effect("reads by number, past the held summary but without invalidating the cache", () => {
    const { calls, layer } = makeGateway({
      detail: detail({ number: 284, title: "Summary tab", state: "merged" }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const found = yield* gateway.get({ projectId: PROJECT, number: 284 });
      assert.equal(found?.number, 284);
      assert.equal(found?.title, "Summary tab");
      assert.equal(found?.state, "merged");
      assert.equal(found?.headRef, "board/t3o-47");
      assert.deepStrictEqual(calls, [
        "summary:brentkelly/t3code-orchestrator:284:allowStale=false",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("invalidates this pull request before a forced number lookup", () => {
    const { calls, layer } = makeGateway();
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.get({ projectId: PROJECT, number: 110, force: true });
      assert.deepStrictEqual(calls, [
        "invalidate:brentkelly/t3code-orchestrator:110",
        "summary:brentkelly/t3code-orchestrator:110:allowStale=false",
      ]);
    }).pipe(Effect.provide(layer));
  });
});

describe("BoardPullRequestGateway origin", () => {
  it.effect("reads a checkout's origin once across forge calls", () => {
    const { configReads, layer } = makeGateway();
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.merge({ projectId: PROJECT, number: 110, method: "squash" });
      yield* gateway.merge({ projectId: PROJECT, number: 111, method: "squash" });
      assert.deepStrictEqual(configReads, ["/repo:remote.origin.url"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("does not keep a failed origin read, so the next call reaches the fork", () => {
    const { calls, configReads, layer } = makeGateway({
      repository: "pingdotgg/t3code",
      originUrl: "git@github.com:brentkelly/t3code-orchestrator.git",
      originReadFailsOnce: true,
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.merge({ projectId: PROJECT, number: 110, method: "squash" });
      yield* gateway.merge({ projectId: PROJECT, number: 111, method: "squash" });
      assert.deepStrictEqual(configReads, ["/repo:remote.origin.url", "/repo:remote.origin.url"]);
      assert.deepStrictEqual(calls, [
        "runAction:pingdotgg/t3code:110:merge:squash",
        "runAction:host=github.com:brentkelly/t3code-orchestrator:111:merge:squash",
      ]);
    }).pipe(Effect.provide(layer));
  });
});

describe("BoardPullRequestGateway.merge", () => {
  it.effect("addresses the project's own repository and asks for the chosen method", () => {
    const { calls, layer } = makeGateway();
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.merge({ projectId: PROJECT, number: 110, method: "squash" });

      assert.deepStrictEqual(calls, ["runAction:brentkelly/t3code-orchestrator:110:merge:squash"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("carries the host's own refusal out, marked as the host's", () => {
    const { layer } = makeGateway({ runActionFails: true });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(
        gateway.merge({ projectId: PROJECT, number: 110, method: "squash" }),
      );

      assert.strictEqual(error.operation, "merge");
      assert.strictEqual(error.detail, "Process exited with a non-zero status.");
      // The one refusal a merge-state probe can explain, and the only one
      // whose `detail` is worth nothing on its own.
      assert.strictEqual(error.refusal, "host");
    }).pipe(Effect.provide(layer));
  });

  // Upstream refuses some merges itself, before the host is asked, with a sentence
  // naming the fix. Mistaking that for the host's "no" would probe a pull request
  // that was never the problem.
  it.effect("marks a refusal upstream made itself as blocked, not the host's", () => {
    const { layer } = makeGateway({
      // What `runAction` fails with when the configured strategy is not in
      // `mergeCapabilities.mergeMethods` — a squash-disabled repository, say.
      runActionError: new PullRequestOperationError({
        operation: "runAction",
        detail: "This host cannot merge with the squash strategy.",
      }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(
        gateway.merge({ projectId: PROJECT, number: 110, method: "squash" }),
      );

      assert.strictEqual(error.refusal, "blocked");
      assert.strictEqual(error.detail, "This host cannot merge with the squash strategy.");
    }).pipe(Effect.provide(layer));
  });

  it.effect("marks a rate-limited attempt as unavailable, not as the host's answer", () => {
    const { layer } = makeGateway({ runActionError: hostRefusal("rate-limited") });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(
        gateway.merge({ projectId: PROJECT, number: 110, method: "squash" }),
      );

      // The backoff stopped the request; the host never weighed the merge.
      assert.strictEqual(error.refusal, "unavailable");
    }).pipe(Effect.provide(layer));
  });

  it.effect("marks a host that cannot be reached at all as unavailable", () => {
    const { layer } = makeGateway({
      runActionError: new PullRequestUnavailableError({
        reason: "cli-unauthenticated",
        provider: SourceControlProviderKind.make("github"),
      }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(
        gateway.merge({ projectId: PROJECT, number: 110, method: "squash" }),
      );

      assert.strictEqual(error.refusal, "unavailable");
      assert.match(error.detail, /no working credential/iu);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses a project with no recognised remote rather than guessing one", () => {
    const { calls, layer } = makeGateway({ repository: null });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(
        gateway.merge({ projectId: PROJECT, number: 110, method: "squash" }),
      );

      assert.strictEqual(error.operation, "merge");
      assert.match(error.detail, /source-control remote/u);
      // A project with no remote is not something a retry fixes.
      assert.strictEqual(error.refusal, "blocked");
      // Nothing was sent: an unaddressable pull request must not reach a host.
      assert.deepStrictEqual(calls, []);
    }).pipe(Effect.provide(layer));
  });
});

describe("BoardPullRequestGateway.mergeState", () => {
  it.effect("reads the state after the refusal, not the one already cached", () => {
    const { calls, layer } = makeGateway();
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.mergeState({ projectId: PROJECT, number: 110 });

      // The invalidation has to come FIRST, and the read has to refuse a held
      // answer: either one alone can still serve the state from before the
      // merge was attempted.
      assert.deepStrictEqual(calls, [
        "invalidate:brentkelly/t3code-orchestrator:110",
        "detail:brentkelly/t3code-orchestrator:110:allowStale=false",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("maps the host's detail into the board's merge state", () => {
    const { layer } = makeGateway({
      detail: detail({
        mergeability: "conflicting",
        headSha: "abc123",
        checks: [
          { name: "ci/build", status: "failure", description: null, url: null },
          { name: "ci/lint", status: "success", description: null, url: null },
        ],
      }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const state = yield* gateway.mergeState({ projectId: PROJECT, number: 110 });

      assert.strictEqual(state.mergeable, "blocked");
      assert.strictEqual(state.blockedReason, "conflict");
      assert.strictEqual(state.headSha, "abc123");
      assert.deepStrictEqual(state.checks.failing, ["ci/build"]);
    }).pipe(Effect.provide(layer));
  });
});

describe("BoardPullRequestGateway.markReady (T3O-12)", () => {
  const capabilities = (actions: ReadonlyArray<string>) =>
    ({ actions }) as unknown as PullRequestDetail["capabilities"];

  it.effect("readies a GitHub draft through the host's ready action, after a live read", () => {
    const { calls, layer } = makeGateway({
      detail: detail({ isDraft: true, capabilities: capabilities(["merge", "ready"]) }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const result = yield* gateway.markReady({ projectId: PROJECT, number: 110 });

      assert.strictEqual(result, "readied");
      assert.deepStrictEqual(calls, [
        "invalidate:brentkelly/t3code-orchestrator:110",
        "detail:brentkelly/t3code-orchestrator:110:allowStale=false",
        "runAction:brentkelly/t3code-orchestrator:110:ready:undefined",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "leaves a pull request that is not a draft alone, which is what makes it idempotent",
    () => {
      const { calls, layer } = makeGateway({
        detail: detail({ isDraft: false, capabilities: capabilities(["ready"]) }),
      });
      return Effect.gen(function* () {
        const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
        const result = yield* gateway.markReady({ projectId: PROJECT, number: 110 });

        assert.strictEqual(result, "not-draft");
        assert.isFalse(calls.some((call) => call.startsWith("runAction")));
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("does not touch a closed draft", () => {
    const { calls, layer } = makeGateway({
      detail: detail({ isDraft: true, state: "closed", capabilities: capabilities(["ready"]) }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      assert.strictEqual(
        yield* gateway.markReady({ projectId: PROJECT, number: 110 }),
        "not-draft",
      );
      assert.isFalse(calls.some((call) => call.startsWith("runAction")));
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["WIP: Add drafts", "Add drafts"],
    ["[WIP] Add drafts", "Add drafts"],
    ["wip:Add drafts", "Add drafts"],
  ] as const)('readies a Forgejo draft by taking the marker off "%s"', ([title, expected]) => {
    const { calls, layer } = makeGateway({
      detail: detail({
        provider: SourceControlProviderKind.make("forgejo"),
        isDraft: true,
        title,
        capabilities: capabilities(["merge", "close", "reopen", "update-branch"]),
      }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const result = yield* gateway.markReady({ projectId: PROJECT, number: 110 });

      assert.strictEqual(result, "readied");
      assert.include(calls, `update:brentkelly/t3code-orchestrator:110:title=${expected}`);
      assert.isFalse(calls.some((call) => call.startsWith("runAction")));
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses, as blocked, a draft this host has no way to ready", () => {
    const { layer } = makeGateway({
      detail: detail({ isDraft: true, title: "Add drafts", capabilities: capabilities(["merge"]) }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(gateway.markReady({ projectId: PROJECT, number: 110 }));
      assert.strictEqual(error.refusal, "blocked");
    }).pipe(Effect.provide(layer));
  });
});

describe("BoardPullRequestGateway.close (T3O-28)", () => {
  it.effect(
    "closes an open pull request through the host's close action, after a live read",
    () => {
      const { calls, layer } = makeGateway();
      return Effect.gen(function* () {
        const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
        assert.strictEqual(yield* gateway.close({ projectId: PROJECT, number: 110 }), "closed");
        assert.deepStrictEqual(calls, [
          "invalidate:brentkelly/t3code-orchestrator:110",
          "summary:brentkelly/t3code-orchestrator:110:allowStale=false",
          "runAction:brentkelly/t3code-orchestrator:110:close:undefined",
        ]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect.each(["closed", "merged"] as const)("leaves a %s pull request alone", (state) => {
    const { calls, layer } = makeGateway({ detail: detail({ state }) });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      assert.strictEqual(yield* gateway.close({ projectId: PROJECT, number: 110 }), "not-open");
      assert.isFalse(calls.some((call) => call.startsWith("runAction")));
    }).pipe(Effect.provide(layer));
  });

  it.effect("carries the host's refusal out", () => {
    const { layer } = makeGateway({ runActionFails: true });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(gateway.close({ projectId: PROJECT, number: 110 }));
      assert.strictEqual(error.operation, "close");
      assert.strictEqual(error.refusal, "host");
    }).pipe(Effect.provide(layer));
  });
});

describe("boardTitleWithoutWipPrefix (T3O-12)", () => {
  it("strips a leading WIP marker and the space after it, and nothing else", () => {
    assert.strictEqual(BoardPullRequestGateway.boardTitleWithoutWipPrefix("WIP: Fix"), "Fix");
    assert.strictEqual(BoardPullRequestGateway.boardTitleWithoutWipPrefix("[WIP]  Fix"), "Fix");
    assert.strictEqual(
      BoardPullRequestGateway.boardTitleWithoutWipPrefix("Fix the WIP: thing"),
      "Fix the WIP: thing",
    );
    assert.strictEqual(BoardPullRequestGateway.boardTitleWithoutWipPrefix("WIP:"), null);
  });
});

// In a fork the project identity names `upstream` — upstream's
// resolver prefers it on purpose — while the board pushes to and opens its
// pull requests on `origin`. Every operation has to reach the fork.
describe("BoardPullRequestGateway in a fork (T3O-24)", () => {
  const fork = {
    repository: "pingdotgg/t3code",
    originUrl: "git@github.com:brentkelly/t3code-orchestrator.git",
  } as const;

  it.effect("merges on origin, host-qualified so the service acts on it", () => {
    const { calls, layer } = makeGateway(fork);
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.merge({ projectId: PROJECT, number: 175, method: "squash" });
      assert.deepStrictEqual(calls, [
        "runAction:host=github.com:brentkelly/t3code-orchestrator:175:merge:squash",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reads, probes and readies on origin too", () => {
    const { calls, layer } = makeGateway({
      ...fork,
      detail: detail({
        isDraft: true,
        title: "WIP: change",
        capabilities: { actions: [] } as unknown as PullRequestDetail["capabilities"],
      }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.get({ projectId: PROJECT, number: 110, force: true });
      yield* gateway.mergeState({ projectId: PROJECT, number: 110 });
      yield* gateway.markReady({ projectId: PROJECT, number: 110 });
      assert.deepStrictEqual(calls, [
        "invalidate:host=github.com:brentkelly/t3code-orchestrator:110",
        "summary:host=github.com:brentkelly/t3code-orchestrator:110:allowStale=false",
        "invalidate:host=github.com:brentkelly/t3code-orchestrator:110",
        "detail:host=github.com:brentkelly/t3code-orchestrator:110:allowStale=false",
        "invalidate:host=github.com:brentkelly/t3code-orchestrator:110",
        "detail:host=github.com:brentkelly/t3code-orchestrator:110:allowStale=false",
        "update:host=github.com:brentkelly/t3code-orchestrator:110:title=change",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reports origin as the board's repository", () => {
    const { layer } = makeGateway(fork);
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const repository = yield* gateway.repository(PROJECT);
      assert.deepStrictEqual(repository, {
        repository: "brentkelly/t3code-orchestrator",
        path: "brentkelly/t3code-orchestrator",
        host: "github.com",
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("leaves a project whose identity already is origin hostless, as before", () => {
    const { calls, layer } = makeGateway({
      originUrl: "https://github.com/brentkelly/t3code-orchestrator.git",
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.merge({ projectId: PROJECT, number: 110, method: "squash" });
      assert.deepStrictEqual(calls, ["runAction:brentkelly/t3code-orchestrator:110:merge:squash"]);
    }).pipe(Effect.provide(layer));
  });
});

// Upstream answers a host no forge claims with an empty list, which must never
// read as "this branch has no pull request" (T3O-148).
describe("BoardPullRequestGateway on an unrecognised forge (T3O-148)", () => {
  const kind = SourceControlProviderKind.make;
  const HOST = "git-back.example.test";
  const unknown: BoardRecognisedForge = { kind: kind("unknown"), host: HOST };
  const forgejo: BoardRecognisedForge = { kind: kind("forgejo"), host: HOST };
  const found = {
    number: 3855,
    title: "A change",
    url: "https://git.example.test/team/repo/pulls/3855",
    baseRef: "main",
    headRef: "board/yi-257",
    state: "open" as const,
    repositoryKey: null,
    updatedAt: null,
  };
  const find = { cwd: "/worktree", branch: "board/yi-257" };

  it.effect("fails a lookup that found nothing, naming the host and not the remote URL", () => {
    const { layer, calls } = makeGateway({ forgeOf: () => unknown });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(gateway.find(find));
      assert.strictEqual(error.detail, BoardPullRequestGateway.boardUnrecognisedForgeDetail(HOST));
      assert.include(error.detail, `couldn't identify ${HOST} as a forge`);
      assert.notInclude(error.detail, "://");
      // Unforced: polled lookups never re-ask the forge CLIs.
      assert.deepStrictEqual(calls, [
        "branchPullRequest:/worktree:board/yi-257",
        "recognise:/worktree",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["a recognised forge", forgejo],
    ["no remote", null],
  ] as const)("leaves a genuine none on %s a none", ([, forge]) => {
    const { layer, calls } = makeGateway({ forgeOf: () => forge });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      assert.isNull(yield* gateway.find({ ...find, force: true }));
      assert.notInclude(calls.join(), "refreshProject");
    }).pipe(Effect.provide(layer));
  });

  it.effect("fails with the recognition's own words when it cannot answer", () => {
    const { layer } = makeGateway({ forgeOf: () => new Error("git remote failed") });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      assert.strictEqual((yield* Effect.flip(gateway.find(find))).detail, "git remote failed");
    }).pipe(Effect.provide(layer));
  });

  it.effect("does no extra work for a lookup that finds one", () => {
    const { layer, calls } = makeGateway({ findOf: () => found, forgeOf: () => unknown });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      assert.strictEqual((yield* gateway.find(find))?.number, 3855);
      assert.deepStrictEqual(calls, ["branchPullRequest:/worktree:board/yi-257"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a forced lookup notices a repaired login, and merge and mergeState follow", () => {
    let repaired = false;
    const { layer, calls } = makeGateway({
      findOf: () => (repaired ? found : null),
      forgeOf: () => (repaired ? forgejo : unknown),
      onRefresh: () => {
        repaired = true;
      },
      unsupported: () => !repaired,
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const result = yield* gateway.find({ ...find, force: true, workspaceRoot: "/repo" });
      assert.strictEqual(result?.number, 3855);
      assert.deepStrictEqual(calls, [
        "invalidateStatus:/worktree",
        "branchPullRequest:/worktree:board/yi-257",
        "recognise:/worktree",
        "refreshProject:/repo",
        "invalidateStatus:/worktree",
        "branchPullRequest:/worktree:board/yi-257",
      ]);
      yield* gateway.merge({ projectId: PROJECT, number: 110, method: "squash" });
      yield* gateway.mergeState({ projectId: PROJECT, number: 110 });
    }).pipe(Effect.provide(layer));
  });

  it.effect("a forced lookup that finds nothing on the repaired host is a genuine none", () => {
    let repaired = false;
    const { layer } = makeGateway({
      forgeOf: () => (repaired ? forgejo : unknown),
      onRefresh: () => {
        repaired = true;
      },
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      assert.isNull(yield* gateway.find({ ...find, force: true }));
    }).pipe(Effect.provide(layer));
  });

  it.effect("a forced lookup refreshes once, then reports the host still unknown", () => {
    const { layer, calls } = makeGateway({ forgeOf: () => unknown });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(gateway.find({ ...find, force: true }));
      assert.include(error.detail, HOST);
      assert.lengthOf(
        calls.filter((call) => call.startsWith("refreshProject")),
        1,
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("get explains an unsupported host only when no forge claims it", () =>
    Effect.gen(function* () {
      const read = (forge: BoardRecognisedForge | null) => {
        const { layer } = makeGateway({ forgeOf: () => forge, unsupported: () => true });
        return Effect.gen(function* () {
          const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
          return (yield* Effect.flip(gateway.get({ projectId: PROJECT, number: 110 }))).detail;
        }).pipe(Effect.provide(layer));
      };
      assert.strictEqual(
        yield* read(unknown),
        BoardPullRequestGateway.boardUnrecognisedForgeDetail(HOST),
      );
      assert.notInclude(yield* read(forgejo), HOST);
      assert.include(yield* read(null), "cannot be browsed");
    }),
  );

  it.effect("an unforced get never refreshes", () => {
    const { layer, calls } = makeGateway({ forgeOf: () => unknown, unsupported: () => true });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* Effect.flip(gateway.get({ projectId: PROJECT, number: 110 }));
      assert.notInclude(calls.join(), "refreshProject");
    }).pipe(Effect.provide(layer));
  });

  it.effect("a forced get re-addresses its retry when the refresh changes the host", () => {
    let repaired = false;
    const { layer, calls } = makeGateway({
      originUrl: "http://git.example.test:3000/team/repo.git",
      forgeOf: () => (repaired ? forgejo : unknown),
      unsupported: () => !repaired,
      onRefresh: () => {
        repaired = true;
      },
      identityOf: () => ({
        canonicalKey: "git.example.test/upstream/repo",
        locator: {
          source: "git-remote",
          remoteName: "upstream",
          remoteUrl: "http://git.example.test:3000/upstream/repo.git",
        },
        provider: kind(repaired ? "forgejo" : "unknown"),
        displayName: "upstream/repo",
      }),
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.get({ projectId: PROJECT, number: 7, force: true });
      const invalidated = calls.filter((call) => call.startsWith("invalidate:"));
      assert.lengthOf(invalidated, 2);
      assert.notStrictEqual(invalidated[0], invalidated[1]);
      assert.include(calls.at(-1), "summary:host=git.example.test:3000:team/repo:7");
      assert.include(calls, "refreshProject:/repo");
    }).pipe(Effect.provide(layer));
  });

  it.effect("merge retries once after a refresh, then explains the host", () => {
    const { layer, calls } = makeGateway({ forgeOf: () => unknown, unsupported: () => true });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const error = yield* Effect.flip(
        gateway.merge({ projectId: PROJECT, number: 110, method: "squash" }),
      );
      assert.include(error.detail, HOST);
      assert.strictEqual(error.refusal, "unavailable");
      assert.lengthOf(
        calls.filter((call) => call.startsWith("runAction")),
        2,
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("merge recovers on its second attempt", () => {
    let repaired = false;
    const { layer, calls } = makeGateway({
      unsupported: () => !repaired,
      onRefresh: () => {
        repaired = true;
      },
    });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      yield* gateway.merge({ projectId: PROJECT, number: 110, method: "squash" });
      assert.lengthOf(
        calls.filter((call) => call.startsWith("runAction")),
        2,
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("mergeState, markReady and close explain the host without refreshing", () => {
    const { layer, calls } = makeGateway({ forgeOf: () => unknown, unsupported: () => true });
    return Effect.gen(function* () {
      const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
      const ref = { projectId: PROJECT, number: 110 };
      for (const operation of [gateway.mergeState, gateway.markReady, gateway.close]) {
        const error = yield* Effect.flip<
          unknown,
          BoardPullRequestGateway.BoardPullRequestGatewayError,
          never
        >(operation(ref));
        assert.strictEqual(
          error.detail,
          BoardPullRequestGateway.boardUnrecognisedForgeDetail(HOST),
        );
      }
      assert.notInclude(calls.join(), "refreshProject");
    }).pipe(Effect.provide(layer));
  });

  it.effect("merge never retries a host refusal, and mergeState never refreshes", () =>
    Effect.gen(function* () {
      const refused = makeGateway({ runActionFails: true, forgeOf: () => unknown });
      yield* Effect.gen(function* () {
        const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
        yield* Effect.flip(gateway.merge({ projectId: PROJECT, number: 110, method: "squash" }));
      }).pipe(Effect.provide(refused.layer));
      assert.lengthOf(refused.calls, 1);

      const polled = makeGateway({ unsupported: () => true, forgeOf: () => unknown });
      yield* Effect.gen(function* () {
        const gateway = yield* BoardPullRequestGateway.BoardPullRequestGateway;
        yield* Effect.flip(gateway.mergeState({ projectId: PROJECT, number: 110 }));
      }).pipe(Effect.provide(polled.layer));
      assert.notInclude(polled.calls.join(), "refreshProject");
    }),
  );
});
