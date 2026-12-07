import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { readClaudeFallbackAllowed } from "./claudeAccountFallback.ts";

const writeAccount = (account: { organizationUuid?: string; emailAddress?: string }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3o-claude-fallback-" });
    const file = path.join(root, ".claude.json");
    yield* fileSystem.writeFileString(file, JSON.stringify({ oauthAccount: account }));
    return file;
  });

const lastGood = { email: "a@example.com", workspaceId: "org-1" };

it.layer(NodeServices.layer)("readClaudeFallbackAllowed", (it) => {
  it.effect("reuses the last account when org and email both still match", () =>
    Effect.gen(function* () {
      const file = yield* writeAccount({
        organizationUuid: "org-1",
        emailAddress: "A@example.com",
      });
      assert.isTrue(yield* readClaudeFallbackAllowed(true, file, lastGood));
    }),
  );

  it.effect("refuses a same-org re-login to another seat", () =>
    Effect.gen(function* () {
      const file = yield* writeAccount({
        organizationUuid: "org-1",
        emailAddress: "b@example.com",
      });
      assert.isFalse(yield* readClaudeFallbackAllowed(true, file, lastGood));
    }),
  );

  it.effect("without usage access never reads the sign-in file and matches upstream", () =>
    Effect.gen(function* () {
      const file = yield* writeAccount({
        organizationUuid: "org-1",
        emailAddress: "a@example.com",
      });
      assert.isFalse(yield* readClaudeFallbackAllowed(false, file, lastGood));
      assert.isTrue(
        yield* readClaudeFallbackAllowed(false, "/does/not/exist", {
          email: "a@example.com",
          workspaceId: undefined,
        }),
      );
    }),
  );
});
