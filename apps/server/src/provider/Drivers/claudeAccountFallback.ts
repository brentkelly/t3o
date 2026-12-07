import { Effect, FileSystem, Schema } from "effect";

import type { ClaudeCapabilitiesProbe } from "../ClaudeProvider.ts";

const AccountConfig = Schema.Struct({
  oauthAccount: Schema.optional(
    Schema.Struct({
      organizationUuid: Schema.optional(Schema.String),
      emailAddress: Schema.optional(Schema.String),
    }),
  ),
});

const decodeAccountConfig = Schema.decodeEffect(Schema.fromJsonString(AccountConfig));

interface ClaudeOauthIdentity {
  readonly organizationUuid: string | undefined;
  readonly emailAddress: string | undefined;
}

/** The signed-in account in `.claude.json`; undefined when unreadable or signed out. */
const readClaudeOauthIdentity = Effect.fn("readClaudeOauthIdentity")(
  function* (accountConfigPath: string) {
    const fs = yield* FileSystem.FileSystem;
    const raw = yield* fs.readFileString(accountConfigPath);
    const config = yield* decodeAccountConfig(raw);
    const account = config.oauthAccount;
    if (account === undefined) return undefined;
    return {
      organizationUuid: account.organizationUuid?.trim() || undefined,
      emailAddress: account.emailAddress?.trim() || undefined,
    } satisfies ClaudeOauthIdentity;
  },
  Effect.orElseSucceed(() => undefined),
);

/**
 * Whether a failed probe may reuse the last good account. Matching the organization alone lets
 * a re-login to another seat in the same organization republish the previous account and usage.
 */
const claudeFallbackAllowed = (
  lastGood: Pick<ClaudeCapabilitiesProbe, "email" | "workspaceId">,
  identity: ClaudeOauthIdentity | undefined,
): boolean => {
  if (identity === undefined) {
    return lastGood.email === undefined && lastGood.workspaceId === undefined;
  }
  if (identity.organizationUuid !== lastGood.workspaceId) return false;
  return (
    identity.emailAddress === undefined ||
    identity.emailAddress.toLowerCase() === lastGood.email?.toLowerCase()
  );
};

/**
 * The fallback check behind upstream's usage-access gate: without access T3 never reads the
 * sign-in file, so only the organization the last probe saw (none) can match, as upstream does.
 */
export const readClaudeFallbackAllowed = (
  usageAllowed: boolean,
  accountConfigPath: string,
  lastGood: Pick<ClaudeCapabilitiesProbe, "email" | "workspaceId">,
) =>
  usageAllowed
    ? readClaudeOauthIdentity(accountConfigPath).pipe(
        Effect.map((identity) => claudeFallbackAllowed(lastGood, identity)),
      )
    : Effect.succeed(lastGood.workspaceId === undefined);
