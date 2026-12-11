/**
 * T3o /inbox route: the operator inbox, everything waiting on a human across the board and
 * plain threads. Lazy, like `/board`. `?project` scopes it like the board, `?list` picks the
 * Working, Snoozed, Later or Someday/Maybe list, and `?item` opens one item full screen at phone width.
 */
import { createFileRoute, redirect } from "@tanstack/react-router";
import { Suspense, lazy } from "react";

const BoardInboxPage = lazy(() => import("../board/inbox/BoardInboxPage"));

// T3o: "later" and "someday" are the parked lists (T3O-160).
export type BoardInboxList = "needs-you" | "working" | "snoozed" | "later" | "someday";

export interface BoardInboxSearch {
  readonly project?: string;
  readonly list?: Exclude<BoardInboxList, "needs-you">;
  readonly item?: string;
}

export function validateBoardInboxSearch(search: Record<string, unknown>): BoardInboxSearch {
  const nonEmpty = (value: unknown): string | undefined =>
    typeof value === "string" && value.length > 0 ? value : undefined;
  const project = nonEmpty(search.project);
  const list =
    search.list === "working" ||
    search.list === "snoozed" ||
    search.list === "later" ||
    search.list === "someday"
      ? search.list
      : undefined;
  const item = nonEmpty(search.item);
  return {
    ...(project === undefined ? {} : { project }),
    ...(list === undefined ? {} : { list }),
    ...(item === undefined ? {} : { item }),
  };
}

function InboxRoute() {
  return (
    <Suspense fallback={null}>
      <BoardInboxPage />
    </Suspense>
  );
}

export const Route = createFileRoute("/inbox")({
  validateSearch: validateBoardInboxSearch,
  beforeLoad: ({ context }) => {
    // Same gate as `/board`: workspace chrome, not a public page.
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: InboxRoute,
});
