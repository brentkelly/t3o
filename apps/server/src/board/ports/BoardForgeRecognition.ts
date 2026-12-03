/**
 * The board's narrow view of which forge a checkout's remote belongs to. Only
 * `BoardForgeRecognition.live.ts` imports upstream's services.
 */
import type { SourceControlProviderError, SourceControlProviderKind } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface BoardRecognisedForge {
  /** `unknown` when no forge claims the host. */
  readonly kind: SourceControlProviderKind;
  /** The remote's host only: its URL may hold credentials. */
  readonly host: string;
}

export class BoardForgeRecognition extends Context.Service<
  BoardForgeRecognition,
  {
    /** Null when the checkout has no remote that names a host. */
    readonly recognise: (input: {
      readonly cwd: string;
    }) => Effect.Effect<BoardRecognisedForge | null, SourceControlProviderError>;
    /** Forget every "unknown host" answer and re-resolve this project's repository identity. */
    readonly refreshProject: (workspaceRoot: string) => Effect.Effect<void>;
  }
>()("t3/board/ports/BoardForgeRecognition") {}
