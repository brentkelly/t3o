import { parseGitRemoteHost } from "@t3tools/source-control-core/shared/definition";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ProjectEnrichmentService } from "../../project/ProjectEnrichmentService.ts";
import { SourceControlProviderRegistry } from "../../sourceControl/SourceControlProviderRegistry.ts";
import { BoardForgeRecognition } from "./BoardForgeRecognition.ts";

export const BoardForgeRecognitionLive = Layer.effect(
  BoardForgeRecognition,
  Effect.gen(function* () {
    const registry = yield* SourceControlProviderRegistry;
    const enrichment = yield* ProjectEnrichmentService;
    return BoardForgeRecognition.of({
      recognise: Effect.fn("BoardForgeRecognition.recognise")(function* ({ cwd }) {
        const { context } = yield* registry.resolveHandle({ cwd });
        const remote = context === null ? null : parseGitRemoteHost(context.remoteUrl);
        return context === null || remote === null
          ? null
          : { kind: context.provider.kind, host: remote.host };
      }),
      refreshProject: Effect.fn("BoardForgeRecognition.refreshProject")(function* (workspaceRoot) {
        yield* registry.refreshRemotes;
        // Not the identity resolver directly: that leaves the enrichment cache `threads.project`
        // reads holding the old identity.
        yield* enrichment.refreshRepositoryIdentity(workspaceRoot);
      }),
    });
  }),
);
