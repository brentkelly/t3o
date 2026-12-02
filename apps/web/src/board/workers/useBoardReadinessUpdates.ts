/**
 * T3o (T3O-124): the connected workers too old to run readiness checks, with the projects that
 * have them. Such a worker is online and at the protocol floor, so nothing else flags it, yet
 * placement passes it over for those projects' cards.
 */
import { useAtomValue } from "@effect/atom-react";
import {
  boardReadinessRequest,
  type BoardWorkersState,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";

import { boardEnvironment } from "../../state/board";
import { environmentShell } from "../../state/shell";
import { useBoardSettings } from "../useBoardEnvironmentId";
import { boardReadinessUpdates, type BoardReadinessUpdates } from "./cardWorker";

export function useBoardReadinessUpdates(
  environmentId: EnvironmentId,
  state: BoardWorkersState,
): BoardReadinessUpdates {
  const outdated = useAtomValue(boardEnvironment.readinessOutdatedAtom(environmentId));
  const shellState = useAtomValue(environmentShell.stateValueAtom(environmentId));
  const stageConfigs = useAtomValue(boardEnvironment.projectStageConfigsAtom(environmentId));
  const boardProjects = useBoardSettings((settings) => settings.board.projects);
  return boardReadinessUpdates({
    outdated,
    state,
    projects: (Option.getOrNull(shellState.snapshot)?.projects ?? []).map((project) => ({
      title: project.title,
      readinessConfigured: boardReadinessRequest(
        stageConfigs[project.id]?.resources,
        boardProjects[project.id]?.trustReadinessScript ?? false,
      ).configured,
    })),
  });
}
