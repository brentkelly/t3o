import { BoardSnapshotError, SourceControlProviderKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import type { ThreadGatewayShape } from "./ThreadGateway.ts";

/**
 * Settings → Source Control's project tokens, for this environment's live projects.
 * The GitHub driver does the work (`t3oProjectTokens`); a build without it answers empty.
 * `get` builds that driver on demand — `loaded()` only lists drivers already built.
 */
export const boardProjectTokenStatus = Effect.fn("Board.projectTokenStatus")(function* (
  threads: Pick<ThreadGatewayShape, "projects">,
  drivers: Pick<SourceControlDrivers["Service"], "get"> | null,
) {
  const projects = yield* threads
    .projects()
    .pipe(
      Effect.mapError(
        (cause) => new BoardSnapshotError({ message: "Failed to list projects.", cause }),
      ),
    );
  const github =
    drivers === null ? null : yield* drivers.get(SourceControlProviderKind.make("github"));
  const status = github?.t3oProjectTokens;
  if (status === undefined) return [];
  return yield* status(
    projects
      .filter((project) => !project.deleted)
      .map((project) => ({
        projectId: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
      })),
  );
});
