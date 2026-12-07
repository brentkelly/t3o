import type { BoardWorkerId, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useState } from "react";

import { boardEnvironment } from "../../state/board";
import { useAtomCommand } from "../../state/use-atom-command";

const keyOf = (workerId: BoardWorkerId, projectId: ProjectId) => `${workerId}\0${projectId}`;

/**
 * T3o: Re-check on the Workers page. A ready project keeps reading Ready while its check runs
 * again, so the rows spin their own button until the server says that project's run ended.
 * Re-check all asks per project, so each row stops when its own run does.
 */
export function useWorkerRecheck(environmentId: EnvironmentId) {
  const capacityAction = useAtomCommand(boardEnvironment.capacityAction);
  const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set());

  const recheck = (workerId: BoardWorkerId, projectIds: ReadonlyArray<ProjectId>) => {
    const keys = projectIds
      .map((projectId) => ({ projectId, key: keyOf(workerId, projectId) }))
      .filter(({ key }) => !running.has(key));
    if (keys.length === 0) return;
    setRunning((current) => new Set([...current, ...keys.map(({ key }) => key)]));
    for (const { projectId, key } of keys) {
      void capacityAction({
        environmentId,
        input: { action: "recheck", workerId, projectId },
      }).finally(() =>
        setRunning((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        }),
      );
    }
  };

  return {
    recheck,
    isRechecking: (workerId: BoardWorkerId, projectId: ProjectId) =>
      running.has(keyOf(workerId, projectId)),
  };
}
