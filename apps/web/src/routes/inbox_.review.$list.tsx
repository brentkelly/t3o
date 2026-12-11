/**
 * T3o /inbox/review/$list route: the review of a parked list, Later or Someday/Maybe (T3O-160).
 * Lazy, like `/inbox`, and gated the same way.
 */
import { createFileRoute, redirect } from "@tanstack/react-router";
import { Suspense, lazy } from "react";

const BoardInboxReviewPage = lazy(() => import("../board/inbox/BoardInboxReviewPage"));

function InboxReviewRoute() {
  const { list } = Route.useParams();
  return (
    <Suspense fallback={null}>
      <BoardInboxReviewPage list={list === "someday" ? "someday" : "later"} />
    </Suspense>
  );
}

export const Route = createFileRoute("/inbox_/review/$list")({
  beforeLoad: ({ context, params }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    if (params.list !== "later" && params.list !== "someday") {
      throw redirect({ to: "/inbox", replace: true });
    }
  },
  component: InboxReviewRoute,
});
