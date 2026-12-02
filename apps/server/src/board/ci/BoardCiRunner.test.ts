// @effect-diagnostics nodeBuiltinImport:off
/**
 * The CI script runner against real subprocesses: a pass, fail-fast
 * and run-everything, a timeout, a cancel that kills the process group, and the output tail.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { vi } from "vite-plus/test";

import {
  BoardCiLineReader,
  BoardCiTail,
  BOARD_CI_TAIL_LINE_CHARS,
  runBoardCiPass,
  runBoardCiStep,
  type BoardCiLine,
  type BoardCiStepProgress,
  type BoardCiRunRequest,
} from "./BoardCiRunner.ts";
import { BoardDiskSpace } from "./diskSpace.ts";
import { BoardMachine } from "../capacity/machine.ts";
import { findProcessesInDirectoryLinux } from "../worktreeRetire.ts";

/** A pass against a stubbed host CPU pressure: null (unknown) unless a test sets one, so no
    test reads this host's real load. */
const runPass = (
  pass: BoardCiRunRequest,
  emit: (progress: BoardCiStepProgress) => Effect.Effect<void>,
  pressure: number | null | (() => number | null) = null,
) =>
  Effect.gen(function* () {
    const machine = yield* BoardMachine;
    return yield* runBoardCiPass(pass, emit).pipe(
      Effect.provideService(BoardMachine, {
        ...machine,
        cpuPressure: Effect.sync(() => (typeof pressure === "function" ? pressure() : pressure)),
      }),
    );
  });

// The runner's disk preflight reads the host's real free space; only the disk
// tests below should see anything but plenty, so a near-full tmpfs can't fail the rest.
const live = <A, E>(name: string, test: () => Effect.Effect<A, E>) =>
  it.live(name, () =>
    test().pipe(
      Effect.provideService(BoardDiskSpace, { freeBytes: () => Effect.succeed(1024 ** 4) }),
    ),
  );

const workdir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3o-ci-"));

const request = (cwd: string, steps: BoardCiRunRequest["steps"]): BoardCiRunRequest => ({
  runId: "run-1",
  cwd,
  steps,
  logDir: NodePath.join(cwd, ".t3", "ci", "run-1"),
});

const collect = () => {
  const events: BoardCiStepProgress[] = [];
  return {
    events,
    emit: (progress: BoardCiStepProgress) => Effect.sync(() => events.push(progress)),
  };
};

live("runs every step in the worktree and passes", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const result = yield* runPass(
      request(cwd, [
        { name: "Where", command: "pwd", timeoutMinutes: 1 },
        { name: "Both streams", command: "echo out; echo err 1>&2", timeoutMinutes: 1 },
      ]),
      emit,
    );
    assert.deepStrictEqual(result, { result: "passed", failedIndex: null, ranAll: true });
    assert.deepStrictEqual(
      events.map((event) => [event.index, event.step.status]),
      [
        [0, "running"],
        [0, "passed"],
        [1, "running"],
        [1, "passed"],
      ],
    );
    assert.strictEqual(events[1]!.step.tail.trim(), NodeFS.realpathSync(cwd));
    assert.include(events[3]!.step.tail, "out");
    assert.include(events[3]!.step.tail, "err");
    assert.strictEqual(events[3]!.step.exitCode, 0);
    const log = NodeFS.readFileSync(NodePath.join(cwd, ".t3", "ci", "run-1", "1.log"), "utf8");
    assert.include(log, "err");
  }),
);

live("stops what a step left running outside its process group (Linux)", () =>
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) !== "linux") return;
    const cwd = workdir();
    const { emit } = collect();
    const result = yield* runPass(
      request(cwd, [
        {
          name: "Escapes",
          // Settles only once the child has left the group, so the group kill can't take it.
          command:
            "setsid sh -c 'echo $$ > escaped; exec sleep 60' </dev/null >/dev/null 2>&1 & while [ ! -s escaped ]; do :; done",
          timeoutMinutes: 1,
        },
      ]),
      emit,
    );
    assert.strictEqual(result.result, "passed");
    const escaped = Number(NodeFS.readFileSync(NodePath.join(cwd, "escaped"), "utf8"));
    const left = yield* Effect.promise(() => findProcessesInDirectoryLinux(cwd));
    if (left.length > 0) process.kill(escaped, "SIGKILL");
    assert.deepStrictEqual(left, []);
  }),
);

live("an interrupted pass stops what escaped a step that outlives its TERM (Linux)", () =>
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) !== "linux") return;
    const cwd = workdir();
    const started = NodePath.join(cwd, "started");
    // The step traps TERM, so it lives until the group's SIGKILL; until then the escapee is
    // its child, and so a descendant of this process.
    const command = `trap : TERM; setsid sh -c 'echo $$ > escaped; exec sleep 60' </dev/null >/dev/null 2>&1 & while [ ! -s escaped ]; do :; done; echo up > ${started}; while :; do sleep 1; done`;
    const fiber = yield* runPass(
      request(cwd, [{ name: "Stubborn", command, timeoutMinutes: 5 }]),
      () => Effect.void,
    ).pipe(Effect.forkChild);
    yield* awaitFile(started);
    const escaped = Number(NodeFS.readFileSync(NodePath.join(cwd, "escaped"), "utf8"));
    yield* Fiber.interrupt(fiber);
    const alive = () => {
      try {
        process.kill(escaped, 0);
        return true;
      } catch {
        return false;
      }
    };
    // No event marks another process's death; bounded well past the kill grace and drain.
    for (let waited = 0; alive() && waited < 15_000; waited += 100) {
      yield* Effect.sleep(100);
    }
    const survived = alive();
    if (survived) process.kill(escaped, "SIGKILL");
    assert.isFalse(survived);
  }),
);

live("stops at the first failing step", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const result = yield* runPass(
      request(cwd, [
        { name: "Fails", command: "echo broken; exit 3", timeoutMinutes: 1 },
        { name: "Never runs", command: "touch ran", timeoutMinutes: 1 },
      ]),
      emit,
    );
    assert.deepStrictEqual(result, {
      result: "failed",
      failedIndex: 0,
      exitCode: 3,
      ranAll: false,
      headline: {
        what: "Fails",
        why: "broken",
        machine: false,
        logLine: 1,
        logOffset: 0,
        source: "last-line",
      },
    });
    const last = events.at(-1)!;
    assert.strictEqual(last.step.status, "failed");
    assert.strictEqual(last.step.exitCode, 3);
    assert.include(last.step.tail, "broken");
    assert.isFalse(events.some((event) => event.index === 1));
    assert.isFalse(NodeFS.existsSync(NodePath.join(cwd, "ran")));
  }),
);

live("times a step out and kills it", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    // A fractional minute: 0.0005 min is 30 ms.
    const result = yield* runPass(
      request(cwd, [{ name: "Hangs", command: "sleep 30", timeoutMinutes: 0.0005 }]),
      emit,
    );
    assert.deepInclude(result, { result: "failed", failedIndex: 0, exitCode: null, ranAll: true });
    assert.deepInclude(result.result === "failed" ? result.headline : undefined, {
      what: "Hangs",
      source: "exit",
      machine: false,
    });
    assert.strictEqual(events.at(-1)!.step.status, "timed-out");
    assert.include(events.at(-1)!.step.tail, "timed out");
  }),
);

live("a step settles when its shell exits, even if an escaped child holds the pipes", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    // setsid puts the sleeper outside the step's process group, so the group
    // kill misses it and it keeps stdout open well past the project timeout.
    const result = yield* runPass(
      request(cwd, [
        { name: "Daemon", command: "setsid sleep 600 & echo started", timeoutMinutes: 5 },
      ]),
      () => Effect.void,
    );
    assert.deepStrictEqual(result, { result: "passed", failedIndex: null, ranAll: true });
  }),
);

live("a step's log is complete by the time the step settles", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const result = yield* runPass(
      request(cwd, [
        { name: "Loud", command: "head -c 8000000 /dev/zero | tr '\\0' a", timeoutMinutes: 1 },
      ]),
      () => Effect.void,
    );
    assert.deepStrictEqual(result, { result: "passed", failedIndex: null, ranAll: true });
    const log = NodeFS.statSync(NodePath.join(cwd, ".t3", "ci", "run-1", "0.log"));
    assert.strictEqual(log.size, 8_000_000);
  }),
);

/** Resolves when process `pid` exits, via `tail --pid` rather than polling. */
const awaitExit = (pid: number) =>
  Effect.callback<void>((resume) => {
    const watcher = NodeChildProcess.spawn("tail", [`--pid=${pid}`, "-f", "/dev/null"], {
      stdio: "ignore",
    });
    watcher.on("exit", () => resume(Effect.void));
    return Effect.sync(() => watcher.kill());
  });

live("a group member that ignores TERM is killed after the step exits", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const pidFile = NodePath.join(cwd, "pid");
    // Stays in the step's group with its pipes closed, so the step settles,
    // and ignores the TERM sent on exit; only the SIGKILL fallback stops it.
    const stubborn = `sh -c 'trap "" TERM; echo $$ > ${pidFile}; exec sleep 600' >/dev/null 2>&1 & while [ ! -s ${pidFile} ]; do sleep 0.05; done`;
    const result = yield* runPass(
      request(cwd, [{ name: "Leaves one", command: stubborn, timeoutMinutes: 1 }]),
      () => Effect.void,
    );
    assert.deepStrictEqual(result, { result: "passed", failedIndex: null, ranAll: true });
    yield* awaitExit(Number(NodeFS.readFileSync(pidFile, "utf8").trim()));
  }),
);

live("a step that leaves nothing running arms no SIGKILL fallback", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    using timers = vi.spyOn(globalThis, "setTimeout");
    const result = yield* runPass(
      request(cwd, [{ name: "Clean", command: "true", timeoutMinutes: 1 }]),
      () => Effect.void,
    );
    assert.deepStrictEqual(result, { result: "passed", failedIndex: null, ranAll: true });
    // The exit's TERM finds the group empty, so no SIGKILL can later hit a reused pgid.
    assert.notInclude(
      timers.mock.calls.map((call) => call[1]),
      5_000,
    );
  }),
);

/** Resolves once `path` exists, woken by the directory's change events. */
const awaitFile = (path: string) =>
  Effect.callback<void>((resume) => {
    const watcher = NodeFS.watch(NodePath.dirname(path), () => {
      if (NodeFS.existsSync(path)) {
        watcher.close();
        resume(Effect.void);
      }
    });
    if (NodeFS.existsSync(path)) {
      watcher.close();
      resume(Effect.void);
    }
    return Effect.sync(() => watcher.close());
  });

live("an interrupted pass kills the step's whole process group", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const started = NodePath.join(cwd, "started");
    const gone = NodePath.join(cwd, "gone");
    // The shell forks a grandchild that would outlive a kill of the shell
    // alone; it records the TERM the process-group kill sends it.
    const grandchild = `sh -c 'trap "echo gone > ${gone}; exit 0" TERM; echo up > ${started}; while :; do sleep 1; done' & wait`;
    const fiber = yield* runPass(
      request(cwd, [{ name: "Long", command: grandchild, timeoutMinutes: 5 }]),
      () => Effect.void,
    ).pipe(Effect.forkChild);
    yield* awaitFile(started);
    yield* Fiber.interrupt(fiber);
    yield* awaitFile(gone);
    assert.strictEqual(NodeFS.readFileSync(gone, "utf8").trim(), "gone");
  }),
);

live("decodes a multi-byte character split across output chunks", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    yield* runPass(
      request(cwd, [
        // ✓ is \342\234\223; the pause makes the two writes separate pipe chunks.
        {
          name: "Split",
          command: "printf '\\342'; sleep 0.2; printf '\\234\\223 done\\n'",
          timeoutMinutes: 1,
        },
      ]),
      emit,
    );
    assert.strictEqual(events[1]!.step.tail, "✓ done");
    const log = NodeFS.readFileSync(NodePath.join(cwd, ".t3", "ci", "run-1", "0.log"), "utf8");
    assert.strictEqual(log, "✓ done\n");
  }),
);

it("keeps only the last lines of output", () => {
  const tail = new BoardCiTail(3);
  tail.push("one\ntwo\nthr");
  tail.push("ee\nfour\nfive");
  assert.strictEqual(tail.text(), "three\nfour\nfive");
});

it("bounds the tail's size when output is one 10 MB line", () => {
  const tail = new BoardCiTail();
  const chunk = "x".repeat(64 * 1024);
  for (let pushed = 0; pushed < 10 * 1024 * 1024; pushed += chunk.length) tail.push(chunk);
  assert.isAtMost(tail.text().length, BOARD_CI_TAIL_LINE_CHARS + 40);
  tail.push("\nnext\n");
  const lines = tail.text().split("\n");
  assert.strictEqual(lines.length, 2);
  assert.match(lines[0]!, /\[line truncated\]$/);
  assert.strictEqual(lines[1], "next");
});

it("treats a bare carriage return as a line break, and \\r\\n split across chunks as one", () => {
  const tail = new BoardCiTail(3);
  tail.push("10%\r20%\r30%\r");
  tail.push("\ndone");
  assert.strictEqual(tail.text(), "20%\n30%\ndone");
});

it("keeps a bare \\r that ends a clipped unfinished line", () => {
  const tail = new BoardCiTail(3, 5);
  tail.push("0123456789\r");
  tail.push("ok\n");
  assert.strictEqual(tail.text(), "01234 … [line truncated]\nok");
});

it("caps the whole tail in size on a line boundary", () => {
  const tail = new BoardCiTail(200, 500, 1_000);
  for (let line = 0; line < 200; line += 1) tail.push(`${"y".repeat(99)}\n`);
  const text = tail.text();
  assert.isAtMost(text.length, 1_000);
  assert.isTrue(text.split("\n").every((line) => line.length === 99));
});

live("keeps its logs out of git status in a repo that does not ignore .t3/", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd });
    const { emit } = collect();
    const steps = [{ name: "Say", command: "echo hi", timeoutMinutes: 1 }];
    yield* runPass(request(cwd, steps), emit);
    yield* runPass(request(cwd, steps), emit);
    assert.isTrue(NodeFS.existsSync(NodePath.join(cwd, ".t3", "ci", "run-1", "0.log")));
    const status = NodeChildProcess.execFileSync("git", ["status", "--porcelain"], {
      cwd,
      encoding: "utf8",
    });
    assert.strictEqual(status, "");
    const exclude = NodeFS.readFileSync(NodePath.join(cwd, ".git", "info", "exclude"), "utf8");
    assert.lengthOf(
      exclude.split("\n").filter((line) => line === "/.t3/ci/"),
      1,
    );
  }),
);

live("a log directory it cannot create makes the pass unavailable, not a crash", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    NodeFS.writeFileSync(NodePath.join(cwd, ".t3"), "a file, not a directory");
    const { events, emit } = collect();
    const result = yield* runPass(
      request(cwd, [{ name: "Say", command: "echo hi", timeoutMinutes: 1 }]),
      emit,
    );
    assert.strictEqual(result.result, "unavailable");
    assert.lengthOf(events, 0);
  }),
);

live("runs a parallel group together and stops later groups once it finishes", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    // Each waits for the other's marker, so they only pass when run together.
    const result = yield* runPass(
      request(cwd, [
        {
          name: "A",
          command: "touch a; for i in $(seq 50); do [ -f b ] && exit 0; sleep 0.1; done; exit 1",
          timeoutMinutes: 1,
        },
        {
          name: "B",
          command: "touch b; for i in $(seq 50); do [ -f a ] && exit 7; sleep 0.1; done; exit 1",
          timeoutMinutes: 1,
          parallel: true,
        },
        { name: "Never runs", command: "touch ran", timeoutMinutes: 1 },
      ]),
      emit,
    );
    assert.deepInclude(result, { result: "failed", failedIndex: 1, exitCode: 7, ranAll: false });
    assert.strictEqual(
      result.result === "failed" ? result.headline?.why : null,
      "Exited with code 7",
    );
    const finals = events.filter((event) => event.step.status !== "running");
    assert.deepStrictEqual(
      finals.map((event) => [event.index, event.step.status, event.step.exitCode]),
      [
        [0, "passed", 0],
        [1, "failed", 7],
      ],
    );
    assert.isTrue(events.every((event) => event.index !== 2));
    assert.isFalse(NodeFS.existsSync(NodePath.join(cwd, "ran")));
  }),
);

live("reads the step's result file, which adds detail and never overrides the exit code", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const write = `printf '%s' '{"summary":"1 of 3 failed","failures":[{"title":"boom","file":"src/a.ts","line":4},{"nope":1}]}' > "$T3O_CI_RESULT"`;
    const result = yield* runPass(
      request(cwd, [{ name: "Reports", command: `${write}; exit 0`, timeoutMinutes: 1 }]),
      emit,
    );
    assert.deepStrictEqual(result, { result: "passed", failedIndex: null, ranAll: true });
    const final = events.at(-1)!.step;
    assert.deepStrictEqual(final.result, {
      summary: "1 of 3 failed",
      failures: [{ title: "boom", file: "src/a.ts", line: 4 }],
    });
    assert.include(
      final.tail,
      "weren't { title, detail?, file?, line?, machine?, flaky?, repro? }",
    );
  }),
);

// T3O-126: a step that failed only on flakes passes, with the flakes on its row.
live("a step whose every failure is flaky passes over them; a real one beside them fails", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const flakyOnly = `printf '%s' '{"failures":[{"title":"adds","file":"a.test.ts","flaky":true,"repro":"vp test a"}]}' > "$T3O_CI_RESULT"; exit 1`;
    const mixed = `printf '%s' '{"failures":[{"title":"real"},{"title":"adds","file":"a.test.ts","flaky":true}]}' > "$T3O_CI_RESULT"; exit 1`;
    const result = yield* runPass(
      request(cwd, [
        { name: "Flaky only", command: flakyOnly, timeoutMinutes: 1 },
        { name: "Mixed", command: mixed, timeoutMinutes: 1 },
      ]),
      emit,
    );
    assert.deepInclude(result, { result: "failed", failedIndex: 1 });
    const finals = events.filter((event) => event.step.status !== "running");
    const [first, second] = finals.map((event) => event.step);
    assert.strictEqual(first?.status, "passed");
    assert.deepStrictEqual(first?.flaky, [
      { title: "adds", file: "a.test.ts", repro: "vp test a" },
    ]);
    assert.isUndefined(first?.headline);
    assert.strictEqual(second?.status, "failed");
    assert.isUndefined(second?.flaky);
    // The flake beside a real failure never heads the step.
    assert.notInclude(second?.headline?.why ?? "", "adds");
  }),
);

// A failure the result parser couldn't keep is still a failure: the step never passes as all-flaky.
live("a flaky step with a reported failure the parser dropped still fails", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const dropped = `printf '%s' '{"failures":[{"title":"adds","flaky":true},{"detail":"no title"}]}' > "$T3O_CI_RESULT"; exit 1`;
    const result = yield* runPass(
      request(cwd, [{ name: "Dropped", command: dropped, timeoutMinutes: 1 }]),
      emit,
    );
    assert.deepInclude(result, { result: "failed", failedIndex: 0 });
    const final = events.filter((event) => event.step.status !== "running").at(-1)?.step;
    assert.strictEqual(final?.status, "failed");
    assert.isUndefined(final?.flaky);
  }),
);

live("a test already ruled flaky passes unflagged, except on its own flake card", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const write = (titles: string) =>
      `printf '%s' '{"failures":[${titles}]}' > "$T3O_CI_RESULT"; exit 1`;
    const known = yield* Effect.sync(collect);
    const passed = yield* runPass(
      {
        ...request(cwd, [
          {
            name: "Known",
            command: write('{"title":"adds","file":"a.test.ts"}'),
            timeoutMinutes: 1,
          },
        ]),
        knownFlaky: ["a.test.ts › adds"],
      },
      known.emit,
    );
    assert.strictEqual(passed.result, "passed");
    const final = known.events.at(-1)!.step;
    assert.deepStrictEqual(final.result?.failures, [
      { title: "adds", file: "a.test.ts", flaky: true },
    ]);

    const own = yield* Effect.sync(collect);
    const failed = yield* runPass(
      {
        ...request(cwd, [
          {
            name: "Own",
            command: write(
              '{"title":"adds","file":"a.test.ts","flaky":true},{"title":"other","flaky":true}',
            ),
            timeoutMinutes: 1,
          },
          {
            name: "Other",
            command: write('{"title":"other","flaky":true}'),
            timeoutMinutes: 1,
          },
        ]),
        stopOnFailure: false,
        notFlakyTitle: "a.test.ts › adds",
      },
      own.emit,
    );
    assert.deepInclude(failed, { result: "failed", failedIndex: 0 });
    const statuses = own.events
      .filter((event) => event.step.status !== "running")
      .map((event) => event.step.status);
    assert.deepStrictEqual(statuses, ["failed", "passed"]);
  }),
);

live("a ::t3o-failure:: line can say a step failed only on a flake", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const result = yield* runPass(
      request(cwd, [
        {
          name: "Line",
          command: `echo '::t3o-failure::{"step":"e2e › login","reason":"flaked","flaky":true}'; exit 1`,
          timeoutMinutes: 1,
        },
      ]),
      emit,
    );
    assert.strictEqual(result.result, "passed");
    assert.deepStrictEqual(events.at(-1)!.step.flaky, [{ title: "e2e › login" }]);
  }),
);

live("fails a group that leaves tracked changes in the worktree", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const git = (args: ReadonlyArray<string>) =>
      NodeChildProcess.execFileSync("git", [...args], { cwd, stdio: "ignore" });
    git(["init", "-q"]);
    NodeFS.writeFileSync(NodePath.join(cwd, "tracked.txt"), "one\n");
    git(["add", "tracked.txt"]);
    git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    const { events, emit } = collect();
    const result = yield* runPass(
      request(cwd, [{ name: "Formats", command: "echo two > tracked.txt", timeoutMinutes: 1 }]),
      emit,
    );
    assert.deepInclude(result, { result: "failed", failedIndex: 0, exitCode: 0, ranAll: true });
    assert.strictEqual(
      result.result === "failed" ? result.headline?.why : null,
      "Left tracked changes in the worktree: tracked.txt",
    );
    assert.include(events.at(-1)!.step.tail, "left tracked changes");
    // An edit that was there before the group ran is not the group's.
    const again = yield* runPass(
      request(cwd, [{ name: "Reads", command: "cat tracked.txt", timeoutMinutes: 1 }]),
      () => Effect.void,
    );
    assert.deepStrictEqual(again, { result: "passed", failedIndex: null, ranAll: true });
    // Re-editing an already-dirty file is still this group's doing.
    const reedit = yield* runPass(
      request(cwd, [{ name: "Formats", command: "echo three > tracked.txt", timeoutMinutes: 1 }]),
      () => Effect.void,
    );
    assert.deepInclude(reedit, { result: "failed", failedIndex: 0, exitCode: 0, ranAll: true });
    // Without stop on failure the dirty group still fails, and the next runs
    // against the changed tree.
    const carriesOn = collect();
    const continued = yield* runPass(
      {
        ...request(cwd, [
          { name: "Formats", command: "echo four > tracked.txt", timeoutMinutes: 1 },
          { name: "Reads", command: "cat tracked.txt", timeoutMinutes: 1 },
        ]),
        stopOnFailure: false,
      },
      carriesOn.emit,
    );
    assert.deepInclude(continued, { result: "failed", failedIndex: 0, ranAll: true });
    const finals = carriesOn.events.filter((event) => event.step.status !== "running");
    assert.deepStrictEqual(
      finals.map((event) => [event.index, event.step.status]),
      [
        [0, "failed"],
        [1, "passed"],
      ],
    );
    assert.include(finals[1]!.step.tail, "four");
  }),
);

live("without stop on failure, runs every step after a failure or a timeout", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const result = yield* runPass(
      {
        ...request(cwd, [
          { name: "Build", command: "true", timeoutMinutes: 1 },
          { name: "Fails", command: "exit 2", timeoutMinutes: 1 },
          // A fractional minute: 0.0005 min is 30 ms.
          { name: "Hangs", command: "sleep 30", timeoutMinutes: 0.0005 },
          { name: "Still runs", command: "touch ran", timeoutMinutes: 1 },
        ]),
        stopOnFailure: false,
      },
      emit,
    );
    assert.deepInclude(result, { result: "failed", failedIndex: 1, exitCode: 2, ranAll: true });
    const finals = events.filter((event) => event.step.status !== "running");
    assert.deepStrictEqual(
      finals.map((event) => [event.index, event.step.status]),
      [
        [0, "passed"],
        [1, "failed"],
        [2, "timed-out"],
        [3, "passed"],
      ],
    );
    assert.isTrue(NodeFS.existsSync(NodePath.join(cwd, "ran")));
  }),
);

it("the line reader numbers lines from 1 with each line's byte offset in the log", () => {
  const reader = new BoardCiLineReader();
  const chunks = ["héllo\r\nwor", "ld\n", "a\rb\n\nlast"];
  const lines = chunks.flatMap((chunk) => reader.push(chunk, 5));
  lines.push(...reader.flush());
  const log = Buffer.from(chunks.join(""), "utf8");
  assert.deepStrictEqual(
    lines.map((line) => [line.lineNo, line.line]),
    [
      [1, "héllo"],
      [2, "world"],
      // A bare \r doesn't end a line: only \n does, as the log file reads.
      [3, "a\rb"],
      [4, ""],
      [5, "last"],
    ],
  );
  for (const line of lines) {
    const text = log.subarray(line.byteOffset).toString("utf8");
    assert.isTrue(text.startsWith(line.line), `line ${line.lineNo} starts at its offset`);
  }
  assert.strictEqual(lines[1]!.byteOffset, Buffer.byteLength("héllo\r\n"));
  assert.strictEqual(reader.lastOutputAt, 5);
  assert.deepStrictEqual(reader.flush(), []);
});

live("delivers every output line to onLine, by pass index, before the step settles", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const seen: Array<[number, BoardCiLine]> = [];
    const result = yield* runPass(
      {
        ...request(cwd, [
          { name: "Says", command: "printf 'one\\ntwo\\nthree'", timeoutMinutes: 1 },
        ]),
        indexOffset: 2,
        onLine: (index, line) => Effect.sync(() => seen.push([index, line])),
      },
      () => Effect.void,
    );
    assert.strictEqual(result.result, "passed");
    assert.deepStrictEqual(
      seen.map(([index, line]) => [index, line.lineNo, line.line, line.byteOffset]),
      [
        [2, 1, "one", 0],
        [2, 2, "two", 4],
        [2, 3, "three", 8],
      ],
    );
  }),
);

live("a step past its limit settles timed-out even when its kill never lands", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const tail = new BoardCiTail();
    // The kill is stubbed out, so the child neither dies nor closes its pipes
    // in time: only the hard bound can settle the step.
    const exit = yield* runBoardCiStep({
      command: "sleep 3",
      cwd,
      timeoutMs: 30,
      tail,
      logPath: NodePath.join(cwd, "0.log"),
      resultPath: NodePath.join(cwd, "0.result.json"),
      timing: { killGraceMs: 40, exitDrainMs: 40, killGroup: () => false },
    }).pipe(Effect.timeoutOption("2 seconds"));
    assert.deepStrictEqual(exit, Option.some({ status: "timed-out" as const, exitCode: null }));
    assert.include(tail.text(), "timed out");
  }),
);

live("a script that isn't a CI step runs without CI's environment", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const tail = new BoardCiTail();
    yield* runBoardCiStep({
      command: 'printf "ci=%s result=%s home=%s" "$CI" "$T3O_CI_RESULT" "$HOME"',
      cwd,
      timeoutMs: 5_000,
      tail,
      logPath: NodePath.join(cwd, "setup.log"),
      resultPath: NodePath.join(cwd, "setup.result"),
      ciEnvironment: false,
    }).pipe(Effect.provideService(HostProcess.Environment, { HOME: "/home/dev" }));
    assert.strictEqual(tail.text().trim(), "ci= result= home=/home/dev");
  }),
);

live("a full disk makes the pass unavailable as a machine problem before any step runs", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const result = yield* runPass(
      request(cwd, [{ name: "Say", command: "touch ran", timeoutMinutes: 1 }]),
      emit,
    ).pipe(
      Effect.provideService(BoardDiskSpace, { freeBytes: () => Effect.succeed(1.25 * 1024 ** 3) }),
    );
    assert.strictEqual(result.result, "unavailable");
    assert.isTrue(result.result === "unavailable" && result.machine === true);
    assert.match(
      result.result === "unavailable" ? result.detail : "",
      /^Disk nearly full on .+: 1\.3 GiB free\.$/,
    );
    assert.lengthOf(events, 0);
    assert.isFalse(NodeFS.existsSync(NodePath.join(cwd, "ran")));
  }),
);

live("a disk that can't be read never blocks the pass", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const result = yield* runPass(
      request(cwd, [{ name: "Say", command: "echo hi", timeoutMinutes: 1 }]),
      () => Effect.void,
    ).pipe(Effect.provideService(BoardDiskSpace, { freeBytes: () => Effect.die("statfs broke") }));
    assert.strictEqual(result.result, "passed");
  }),
);

live("reports a script's progress while it runs, and its settled row keeps the last", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const line = (done: number) =>
      `echo '::t3o-progress::{"message":"Testing","done":${done},"total":4}'`;
    const result = yield* runPass(
      request(cwd, [
        {
          name: "Tests",
          command: `${line(1)}; ${line(3)}; exit 1`,
          timeoutMinutes: 1,
        },
      ]),
      emit,
    );
    assert.strictEqual(result.result, "failed");
    const running = events.filter((event) => event.step.status === "running");
    // The first line reports at once; the second is inside the 10 s window.
    assert.deepStrictEqual(
      running.map((event) => event.step.progress?.done ?? null),
      [null, 1],
    );
    assert.isTrue(running.every((event) => event.step.tail === ""));
    const settled = events.at(-1)!.step;
    assert.strictEqual(settled.status, "failed");
    assert.deepInclude(settled.progress, { message: "Testing", done: 3, total: 4 });
    assert.isUndefined(settled.silentSince);
    // Progress lines stay in the raw log.
    assert.include(settled.tail, "::t3o-progress::");
  }),
);

live("a failed step's headline points at its line and byte offset in <n>.log", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const script = [
      "echo 'naïve start'",
      "printf 'partial'; printf ' line\\n'",
      `echo '::t3o-failure::{"step":"lint","reason":"No files to lint"}'`,
      "echo 'error: later'",
      "exit 1",
    ].join("; ");
    const result = yield* runPass(
      request(cwd, [
        { name: "Ok", command: "true", timeoutMinutes: 1 },
        { name: "Panel", command: script, timeoutMinutes: 1 },
      ]),
      emit,
    );
    assert.strictEqual(result.result, "failed");
    const headline = result.result === "failed" ? result.headline : undefined;
    assert.deepInclude(headline, {
      what: "Panel → lint",
      why: "No files to lint",
      machine: false,
      logLine: 3,
      source: "failure-line",
    });
    const log = NodeFS.readFileSync(NodePath.join(cwd, ".t3", "ci", "run-1", "1.log"));
    const from = log.subarray(headline!.logOffset!).toString("utf8");
    assert.isTrue(from.startsWith("::t3o-failure::"));
    assert.deepStrictEqual(events.at(-1)!.step.headline, headline);
  }),
);

live("a missing tool is a machine problem, and an empty result file is said", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { emit } = collect();
    const result = yield* runPass(
      request(cwd, [
        {
          name: "Browser",
          command: ': > "$T3O_CI_RESULT"; t3o-no-such-tool-xyz --run',
          timeoutMinutes: 1,
        },
      ]),
      emit,
    );
    assert.strictEqual(result.result, "failed");
    const headline = result.result === "failed" ? result.headline : undefined;
    assert.strictEqual(headline?.machine, true);
    assert.strictEqual(
      headline?.why,
      "A tool the script needs isn't installed: t3o-no-such-tool-xyz (its result file was empty)",
    );
    assert.match(headline?.hint ?? "", /^Install t3o-no-such-tool-xyz\.$/);
  }),
);

live("a machine problem in a parallel group outranks an earlier code failure", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { emit } = collect();
    const result = yield* runPass(
      request(cwd, [
        { name: "Lint", command: "echo 'error: bad style'; exit 1", timeoutMinutes: 1 },
        {
          name: "Browser",
          command: "t3o-no-such-tool-xyz --run",
          timeoutMinutes: 1,
          parallel: true,
        },
      ]),
      emit,
    );
    assert.deepInclude(result, { result: "failed", failedIndex: 1, exitCode: 127 });
    assert.strictEqual(result.result === "failed" ? result.headline?.machine : null, true);
    // Without stop on failure, a later group's machine problem outranks too.
    const later = yield* runPass(
      {
        ...request(cwd, [
          { name: "Lint", command: "echo 'error: bad style'; exit 1", timeoutMinutes: 1 },
          { name: "Browser", command: "t3o-no-such-tool-xyz --run", timeoutMinutes: 1 },
          { name: "Docs", command: "exit 2", timeoutMinutes: 1 },
        ]),
        stopOnFailure: false,
      },
      () => Effect.void,
    );
    assert.deepInclude(later, { result: "failed", failedIndex: 1, exitCode: 127, ranAll: true });
  }),
);

live("a passing step carries no headline", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    yield* runPass(
      request(cwd, [{ name: "Ok", command: "echo 'error: not really'", timeoutMinutes: 1 }]),
      emit,
    );
    assert.isUndefined(events.at(-1)!.step.headline);
  }),
);

// T3o (T3O-127): the board tells each step the host's load.
live("tells each step the host's CPU pressure, and whether that is under load", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const step = {
      name: "Env",
      command: 'echo "P=${T3O_CPU_PRESSURE:-none} U=${T3O_UNDER_LOAD:-none}"',
      timeoutMinutes: 1,
    };
    const runAt = (pressure: number | null, loadThreshold?: number) =>
      Effect.gen(function* () {
        const { events, emit } = collect();
        yield* runPass(
          { ...request(cwd, [step]), ...(loadThreshold === undefined ? {} : { loadThreshold }) },
          emit,
          pressure,
        ).pipe(
          // The server itself may run as a loaded CI step: its own reading must not leak in.
          Effect.provideService(HostProcess.Environment, {
            ...process.env,
            T3O_CPU_PRESSURE: "99",
            T3O_UNDER_LOAD: "1",
          }),
        );
        return events.at(-1)!.step;
      });
    const loaded = yield* runAt(72.44);
    assert.include(loaded.tail, "P=72 U=1");
    assert.strictEqual(loaded.cpuPressure, 72);
    assert.strictEqual(loaded.underLoad, true);
    const calm = yield* runAt(30);
    assert.include(calm.tail, "P=30 U=none");
    assert.strictEqual(calm.cpuPressure, 30);
    assert.isUndefined(calm.underLoad);
    // The project's own threshold decides; above it is under load, at it is not (T3O-129).
    const atThreshold = yield* runAt(30, 30);
    assert.include(atThreshold.tail, "P=30 U=none");
    assert.include((yield* runAt(31, 30)).tail, "P=31 U=1");
    // What the step is told is what decides: a reading shown as 51 is over a 50 threshold.
    const roundsUp = yield* runAt(50.6, 50);
    assert.include(roundsUp.tail, "P=51 U=1");
    assert.strictEqual(roundsUp.underLoad, true);
    // 100 is the off switch: never busy, even at 100 %.
    const off = yield* runAt(100, 100);
    assert.include(off.tail, "P=100 U=none");
    assert.isUndefined(off.underLoad);
    const unknown = yield* runAt(null);
    assert.include(unknown.tail, "P=none U=none");
    assert.isUndefined(unknown.cpuPressure);
    assert.isUndefined(unknown.underLoad);
  }),
);

live("reads the pressure once per step group, before the group starts", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const readings = [80, 20];
    let reads = 0;
    yield* runPass(
      request(cwd, [
        { name: "A", command: "true", timeoutMinutes: 1 },
        { name: "B", command: "true", timeoutMinutes: 1, parallel: true },
        { name: "C", command: "true", timeoutMinutes: 1 },
      ]),
      emit,
      () => readings[reads++] ?? null,
    );
    assert.strictEqual(reads, 2);
    const settled = events.filter((event) => event.step.status === "passed");
    assert.deepStrictEqual(
      settled.map((event) => [event.step.name, event.step.cpuPressure, event.step.underLoad]),
      [
        ["A", 80, true],
        ["B", 80, true],
        ["C", 20, undefined],
      ],
    );
    // The running row carries the reading too.
    assert.strictEqual(events[0]!.step.status, "running");
    assert.strictEqual(events[0]!.step.cpuPressure, 80);
  }),
);

// T3o (T3O-129): deferred tests, and T3O-127's ignored mark.
live("moves a step's deferred tests onto it, and says the old mark is ignored", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const command = `printf '%s' '{"skippedUnderLoad":4,"deferred":[{"file":"e2e/a.spec.ts","title":"slow"}],"failures":[{"title":"adds","file":"a.test.ts","flaky":true,"loadSensitive":true}]}' > "$T3O_CI_RESULT"; exit 1`;
    const result = yield* runPass(
      request(cwd, [{ name: "E2e", command, timeoutMinutes: 1 }]),
      emit,
      90,
    );
    assert.strictEqual(result.result, "passed");
    const final = events.at(-1)!.step;
    assert.strictEqual(final.skippedUnderLoad, 4);
    assert.deepStrictEqual(final.deferred, [{ file: "e2e/a.spec.ts", title: "slow" }]);
    assert.isUndefined(final.result?.deferred);
    assert.deepStrictEqual(final.flaky, [{ title: "adds", file: "a.test.ts", underLoad: true }]);
    assert.include(final.tail, "[board] loadSensitive is ignored; the board keeps the list.");
    assert.notInclude(final.tail, "on a calm machine");
  }),
);

live("a step that defers tests on a calm machine still shows them, and is told so", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const { events, emit } = collect();
    const command = `printf '%s' '{"deferred":[{"title":"slow"}],"failures":[]}' > "$T3O_CI_RESULT"`;
    yield* runPass(request(cwd, [{ name: "E2e", command, timeoutMinutes: 1 }]), emit, 10);
    const final = events.at(-1)!.step;
    assert.deepStrictEqual(final.deferred, [{ title: "slow" }]);
    assert.include(final.tail, "deferred tests on a calm machine");
  }),
);

live("writes the run's load-sensitive list once, and names it to every step", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const step = {
      name: "List",
      command: 'cat "${T3O_CI_LOAD_SENSITIVE:-/nonexistent}" || echo NOLIST',
      timeoutMinutes: 1,
    };
    const runWith = (loadSensitive?: BoardCiRunRequest["loadSensitive"]) =>
      Effect.gen(function* () {
        const { events, emit } = collect();
        yield* runPass(
          { ...request(cwd, [step]), ...(loadSensitive === undefined ? {} : { loadSensitive }) },
          emit,
        ).pipe(
          // An inherited path is never the step's.
          Effect.provideService(HostProcess.Environment, {
            ...process.env,
            T3O_CI_LOAD_SENSITIVE: "/elsewhere.json",
          }),
        );
        return events.at(-1)!.step;
      });
    const first = yield* runWith([{ file: "e2e/a.spec.ts", title: "slow" }]);
    assert.include(first.tail, '[{"file":"e2e/a.spec.ts","title":"slow"}]');
    const path = NodePath.join(cwd, ".t3", "ci", "run-1", "load-sensitive.json");
    assert.deepStrictEqual(JSON.parse(NodeFS.readFileSync(path, "utf8")), [
      { file: "e2e/a.spec.ts", title: "slow" },
    ]);
    // A later segment of the same run reads the same snapshot, whatever it is sent.
    const later = yield* runWith([{ file: "e2e/b.spec.ts", title: "other" }]);
    assert.include(later.tail, '[{"file":"e2e/a.spec.ts","title":"slow"}]');
    // A new run with no list gets an empty one.
    const fresh = workdir();
    const { events, emit } = collect();
    yield* runPass(request(fresh, [step]), emit);
    assert.include(events.at(-1)!.step.tail, "[]");
  }),
);

live("a list it can't write sets no variable and says so", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const logDir = NodePath.join(cwd, ".t3", "ci", "run-1");
    NodeFS.mkdirSync(logDir, { recursive: true });
    NodeFS.chmodSync(logDir, 0o500);
    const { events, emit } = collect();
    yield* runPass(
      request(cwd, [
        { name: "List", command: 'echo "L=${T3O_CI_LOAD_SENSITIVE:-none}"', timeoutMinutes: 1 },
      ]),
      emit,
    ).pipe(Effect.ensuring(Effect.sync(() => NodeFS.chmodSync(logDir, 0o700))));
    const final = events.at(-1)!.step;
    assert.include(final.tail, "L=none");
    assert.include(final.tail, "Could not write the load-sensitive list");
  }),
);

live("a flake card's own test is inconclusive under load only where a human merges", () =>
  Effect.gen(function* () {
    const cwd = workdir();
    const command = `printf '%s' '{"failures":[{"title":"adds","file":"a.test.ts","flaky":true}]}' > "$T3O_CI_RESULT"; exit 1`;
    const runWith = (pressure: number, allowed: boolean) =>
      Effect.gen(function* () {
        const { events, emit } = collect();
        const result = yield* runPass(
          {
            ...request(cwd, [{ name: "E2e", command, timeoutMinutes: 1 }]),
            notFlakyTitle: "a.test.ts › adds",
            ...(allowed ? { inconclusiveTargetAllowed: true } : {}),
          },
          emit,
          pressure,
        );
        return { result, step: events.at(-1)!.step };
      });
    const inconclusive = yield* runWith(90, true);
    assert.strictEqual(inconclusive.result.result, "passed");
    // Never a flake, so a later calm run still tests it.
    assert.isUndefined(inconclusive.step.flaky);
    assert.include(inconclusive.step.note ?? "", "inconclusive under load");
    assert.deepStrictEqual(inconclusive.step.result?.failures, [
      { title: "adds", file: "a.test.ts" },
    ]);
    // Auto-merge on, or a calm host: the target fails as before.
    assert.strictEqual((yield* runWith(90, false)).result.result, "failed");
    assert.strictEqual((yield* runWith(10, true)).result.result, "failed");
  }),
);
