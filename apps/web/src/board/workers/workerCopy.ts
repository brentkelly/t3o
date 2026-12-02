/**
 * The Workers and Project checkouts copy and colours. Connected stays grey,
 * reconnecting and cloning are blue, blocked is amber, and only a finished
 * setup is green.
 */
import {
  BOARD_WORKER_PROTOCOL_FLOOR_T3O_VERSION,
  type BoardWorkerCheckout,
  type BoardWorkerReadiness,
  type BoardWorkerSetup,
  type BoardWorkerSetupFailureKind,
  type BoardWorkerView,
} from "@t3tools/contracts";

export type WorkerTone = "neutral" | "running" | "warning" | "done";

export interface WorkerStatusPresentation {
  readonly label: string;
  /** A second line under the label, when there is more to say. */
  readonly detail: string | null;
  readonly tone: WorkerTone;
  readonly tooltip: string | null;
}

/** "09:12", in the reader's own clock. */
export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** "z5", "z5 and walls", "z5, walls and t3o". */
export function boardProjectList(titles: ReadonlyArray<string>): string {
  return titles.length <= 1
    ? (titles[0] ?? "")
    : `${titles.slice(0, -1).join(", ")} and ${titles.at(-1)}`;
}

/** The command that updates a T3o release checkout, shown with Needs update. */
export const T3O_UPDATE_COMMAND = "pnpm t3o-update";

/**
 * A worker's Status cell (prototype 3.2). `connecting` and `unauthorized` are
 * both a worker re-establishing its tunnel, so both read Reconnecting.
 */
export function workerStatusPresentation(
  worker: BoardWorkerView,
  nowMs?: number,
  /** T3o (T3O-124): the projects with readiness checks it's too old to run, if any. */
  readinessUpdate?: ReadonlyArray<string>,
): WorkerStatusPresentation {
  switch (worker.status.state) {
    case "online":
      return readinessUpdate === undefined
        ? { label: "Connected", detail: null, tone: "neutral", tooltip: null }
        : {
            label: "Needs update",
            detail: `Connected · no ${boardProjectList(readinessUpdate)} cards`,
            tone: "warning",
            tooltip: `${worker.label} runs T3o ${worker.status.t3oVersion ?? "an older release"}, too old to run readiness checks, so it takes no cards for projects that have them: run ${T3O_UPDATE_COMMAND} on it.`,
          };
    case "connecting":
    case "unauthorized":
      return {
        label: "Reconnecting",
        detail: null,
        tone: "running",
        tooltip: `${worker.label} is re-establishing its connection to the board.`,
      };
    case "offline": {
      const seenAt = worker.status.lastSeenAt;
      return {
        label: "Offline",
        detail:
          seenAt === null
            ? "Never connected"
            : nowMs === undefined
              ? `Last seen ${clockTime(seenAt)}`
              : workerLastSeenLine(seenAt, nowMs),
        tone: "warning",
        tooltip: `Cards on ${worker.label} are paused until it reconnects.`,
      };
    }
    case "incompatible":
      return {
        label: "Needs update",
        detail: "Connected · taking no new cards",
        tone: "warning",
        tooltip: `${worker.label} runs T3o ${worker.status.t3oVersion ?? "an older release"}. This board needs ${BOARD_WORKER_PROTOCOL_FLOOR_T3O_VERSION} or newer: run ${T3O_UPDATE_COMMAND} on it.`,
      };
  }
}

/** "Last seen 17:52 · 50 min ago". */
function workerLastSeenLine(seenAt: string, nowMs: number): string {
  const ago = lastSeenAgo(seenAt, nowMs);
  return ago.includes(clockTime(seenAt))
    ? `Last seen ${ago}`
    : `Last seen ${clockTime(seenAt)} · ${ago}`;
}

/** Whether the Workers settings item carries its amber dot. */
export function workersNeedAttention(
  workers: ReadonlyArray<BoardWorkerView>,
  readinessUpdates: ReadonlyMap<string, unknown>,
): boolean {
  return (
    readinessUpdates.size > 0 ||
    workers.some(
      (worker) => worker.status.state === "offline" || worker.status.state === "incompatible",
    )
  );
}

/** "Now" while online, otherwise how long ago it was last heard from. */
export function workerLastSeen(worker: BoardWorkerView, nowMs: number): string {
  if (worker.status.state === "online") return "Now";
  if (worker.status.lastSeenAt === null) return "Never";
  return lastSeenAgo(worker.status.lastSeenAt, nowMs);
}

function lastSeenAgo(seenAt: string, nowMs: number): string {
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(seenAt)) / 1000));
  if (seconds < 60) return "Just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${clockTime(seenAt)} · ${hours} h ago`;
  return new Date(seenAt).toLocaleString(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const HALF_MINUTE_MS = 30_000;
const HALF_HOUR_MS = 30 * 60_000;

/**
 * Every moment `workerLastSeen`'s label can change, until it settles on an
 * absolute time. Its rounding flips minutes on half-minute ages (to 59.5 min)
 * and hours half a minute before each odd half-hour (to 23.5 h).
 */
export function workerLastSeenDeadlines(worker: BoardWorkerView): ReadonlyArray<number> {
  if (worker.status.state === "online" || worker.status.lastSeenAt === null) return [];
  const seenMs = Date.parse(worker.status.lastSeenAt);
  const deadlines: Array<number> = [];
  for (let age = HALF_MINUTE_MS * 2; age <= 119 * HALF_MINUTE_MS; age += HALF_MINUTE_MS) {
    deadlines.push(seenMs + age);
  }
  for (let age = HALF_HOUR_MS * 3; age <= 47 * HALF_HOUR_MS; age += HALF_HOUR_MS * 2) {
    deadlines.push(seenMs + age - HALF_MINUTE_MS);
  }
  return deadlines;
}

// ── Project checkouts ──────────────────────────────────────────────────

/** How long "Set up just now" stays green before settling to "Checked out". */
export const SETUP_JUST_NOW_MS = 10_000;

export type CheckoutCell =
  | { readonly kind: "checked-out"; readonly path: string; readonly lastKnown: boolean }
  | { readonly kind: "set-up-just-now"; readonly path: string }
  | { readonly kind: "cloning"; readonly percent: number | null; readonly stage: string | null }
  | {
      readonly kind: "failed";
      readonly failureKind: BoardWorkerSetupFailureKind;
      readonly setup: BoardWorkerSetup;
    }
  | { readonly kind: "not-checked-out"; readonly canSetUp: boolean }
  | { readonly kind: "set-up-when-online" }
  | { readonly kind: "update-to-check" };

/**
 * One cell of the coverage matrix: a board project on a worker. A setup in
 * flight or just failed outranks the checkout list, which only learns of a
 * clone once the worker reports it.
 */
export function checkoutCell(input: {
  readonly worker: BoardWorkerView;
  readonly checkout: BoardWorkerCheckout | null;
  readonly setup: BoardWorkerSetup | null;
  readonly projectHasRemote: boolean;
  readonly nowMs: number;
}): CheckoutCell {
  const { worker, checkout, setup } = input;
  if (worker.status.state === "incompatible") return { kind: "update-to-check" };
  if (setup?.phase === "cloning") {
    return { kind: "cloning", percent: setup.percent, stage: setup.stage };
  }
  if (setup?.phase === "failed" && setup.failure !== null) {
    return { kind: "failed", failureKind: setup.failure.kind, setup };
  }
  if (
    setup?.phase === "done" &&
    setup.endedAt !== null &&
    input.nowMs - Date.parse(setup.endedAt) < SETUP_JUST_NOW_MS
  ) {
    return { kind: "set-up-just-now", path: setup.destinationPath };
  }
  const online = worker.status.state === "online";
  if (checkout !== null) {
    return { kind: "checked-out", path: checkout.workspaceRoot, lastKnown: !online };
  }
  if (!online) return { kind: "set-up-when-online" };
  return { kind: "not-checked-out", canSetUp: input.projectHasRemote };
}

export type WorkerProjectState =
  | CheckoutCell
  | {
      readonly kind: "ready";
      readonly checkedAt: string | null;
      readonly noScript: boolean;
      /** T3o (T3O-124): the declarative checks, when the project has any. */
      readonly checks: { readonly passed: number; readonly warned: number } | null;
      /** The script is there but the project isn't trusted to run it. */
      readonly scriptSkipped: boolean;
    }
  | {
      readonly kind: "not-ready";
      readonly path: string;
      readonly checkedAt: string | null;
      readonly exitCode: number | null;
      readonly lastLine: string | null;
      /** A declarative check failed (`lastLine` names it), rather than the script. */
      readonly checkFailed: boolean;
    }
  | { readonly kind: "checking" }
  /** T3o (T3O-124): the worker predates declarative checks, so the board doesn't ask it. */
  | { readonly kind: "update-readiness" };

/** The Ready row's line: which of checks and script ran, and how they came out. */
export function readyDetail(state: Extract<WorkerProjectState, { kind: "ready" }>): string {
  const checks =
    state.checks === null
      ? null
      : `${state.checks.passed} ${state.checks.passed === 1 ? "check" : "checks"} passed${
          state.checks.warned === 0
            ? ""
            : `, ${state.checks.warned} ${state.checks.warned === 1 ? "warning" : "warnings"}`
        }`;
  if (state.scriptSkipped) {
    return [checks, "readiness script not run: not trusted for this project"]
      .filter((part) => part !== null)
      .join(" · ");
  }
  if (state.noScript) return checks ?? "No readiness script: a checkout counts as ready";
  return [checks, "readiness script passed"].filter((part) => part !== null).join(" · ");
}

/**
 * A project's row under a worker on the Workers page: its checkout, and once it is checked
 * out, what its readiness script last said. A checkout never checked reads Checked out.
 */
export function workerProjectState(
  cell: CheckoutCell,
  readiness: BoardWorkerReadiness | null,
): WorkerProjectState {
  if (cell.kind !== "checked-out" || readiness === null) return cell;
  switch (readiness.state) {
    case "ready":
      return {
        kind: "ready",
        checkedAt: readiness.checkedAt,
        noScript: readiness.noScript === true,
        checks:
          readiness.checks === undefined
            ? null
            : { passed: readiness.checks.passed, warned: readiness.checks.warned },
        scriptSkipped: readiness.scriptSkipped !== undefined,
      };
    case "not-ready":
      return {
        kind: "not-ready",
        path: readiness.path,
        checkedAt: readiness.checkedAt,
        exitCode: readiness.exitCode ?? null,
        lastLine: readiness.lastLine || null,
        checkFailed: (readiness.checks?.failed ?? 0) > 0,
      };
    case "checking":
      return { kind: "checking" };
    case "cloning":
      return { kind: "cloning", percent: null, stage: null };
    case "not-set-up":
      return cell;
  }
}

/** Git's own phase, as the cell reads it ("Receiving objects"). */
export function cloneStageLabel(stage: string | null): string {
  switch (stage) {
    case "connecting":
      return "Connecting";
    case "counting":
      return "Counting objects";
    case "receiving":
      return "Receiving objects";
    case "resolving":
      return "Resolving deltas";
    case "checkout":
      return "Checking out files";
    default:
      return "Starting";
  }
}

/** The failed cell's short line, and the Details dialog's explanation
    (prototype 2.3). */
export function setupFailureCopy(input: {
  readonly kind: BoardWorkerSetupFailureKind;
  readonly worker: string;
  readonly host: string;
  readonly path: string;
}): { readonly cell: string; readonly detail: string } {
  switch (input.kind) {
    case "no-credentials":
      return {
        cell: `No git credentials for ${input.host}`,
        detail: `${input.host} refused ${input.worker}: it has no credentials for this remote. Add an SSH key or a git credential helper on ${input.worker}, then retry.`,
      };
    case "remote-unreachable":
      return {
        cell: `Can't reach ${input.host}`,
        detail: `${input.worker} couldn't connect to ${input.host}. Check its network or proxy, then retry.`,
      };
    case "folder-exists":
      return {
        cell: "Folder already exists",
        detail: `${input.path} exists on ${input.worker} and isn't a checkout of this repo. Move it aside or pick another folder.`,
      };
    case "no-remote":
      return {
        cell: "No git remote",
        detail: "This project has no git remote, so workers can't clone it. Add a remote and push.",
      };
    case "disk-full":
      return {
        cell: "Out of disk space",
        detail: `${input.worker} ran out of space. Free some space, then retry.`,
      };
    case "worker-offline":
      return {
        cell: "Interrupted: worker offline",
        detail: `${input.worker} went offline during the clone. Retry once it's back.`,
      };
    case "unknown":
      return { cell: "Clone failed", detail: `The clone on ${input.worker} failed. See the log.` };
  }
}

/** The host a remote URL names, for "No git credentials for github.com". */
export function remoteHost(remote: string): string {
  const scp = /^[^@/]+@([^:/]+):/.exec(remote);
  if (scp?.[1] !== undefined) return scp[1];
  try {
    return new URL(remote).host;
  } catch {
    return remote.split("/")[0] ?? remote;
  }
}
