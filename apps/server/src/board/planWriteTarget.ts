/**
 * T3o: after a split, a parent plan id is an alias for the live child card made from it
 * (T3O-156). Pure and metadata-only, so the MCP handlers and the decider resolve the same
 * target and can never disagree.
 */
import {
  boardCardLiveChildren,
  boardCardPlans,
  boardCardStepState,
  boardProjectStagesInOrder,
  boardStages,
  boardStageWithRole,
  effectiveBoardStageRole,
  type BoardCard,
  type BoardCardId,
  type BoardPlan,
  type BoardPlanId,
  type BoardState,
} from "@t3tools/contracts";

export type BoardPlanTarget =
  | { readonly kind: "own"; readonly plan: BoardPlan }
  | {
      readonly kind: "plan";
      readonly plan: BoardPlan;
      readonly child: BoardCard;
      readonly childPlan: BoardPlan;
    }
  | { readonly kind: "brief"; readonly plan: BoardPlan; readonly child: BoardCard }
  | {
      readonly kind: "refused";
      readonly plan: BoardPlan;
      readonly child: BoardCard;
      readonly message: string;
    };

/** The live child cut from `planId`, or null when the plan never became (or no longer is) one. */
function boardPlanLiveChild(
  board: BoardState,
  plan: Pick<BoardPlan, "planId" | "cardId">,
): BoardCard | null {
  return (
    boardCardLiveChildren(board, plan.cardId).find((card) => card.sourcePlanId === plan.planId) ??
    null
  );
}

function childFinishedBuilding(board: BoardState, child: BoardCard): boolean {
  const buildStage = boardStageWithRole(board, "build");
  if (buildStage === null) return false;
  if (child.stage === buildStage.stageId) {
    const state = boardCardStepState(board, child.id);
    return state !== null && state.stepId === buildStage.stageId && state.status === "succeeded";
  }
  const ordered = boardProjectStagesInOrder(board, child.projectId);
  const childIndex = ordered.findIndex((stage) => stage.stageId === child.stage);
  const buildIndex = ordered.findIndex((stage) => stage.stageId === buildStage.stageId);
  // An unknown stage on either side allows the edit rather than locking every plan.
  if (childIndex < 0 || buildIndex < 0) return false;
  return childIndex > buildIndex;
}

/**
 * Where a read or write of `planId` from `ownerCardId` lands: the plan itself, the live
 * split child's single plan, or that child's brief. Null when the plan is not on the card.
 */
export function resolveBoardPlanTarget(
  board: BoardState,
  ownerCardId: BoardCardId,
  planId: BoardPlanId,
): BoardPlanTarget | null {
  const plan = boardCardPlans(board, ownerCardId).find((candidate) => candidate.planId === planId);
  if (plan === undefined) return null;
  const child = boardPlanLiveChild(board, plan);
  if (child === null) return { kind: "own", plan };
  if (childFinishedBuilding(board, child)) {
    return {
      kind: "refused",
      plan,
      child,
      message: `Plan '${plan.title}' became card ${child.key}, which has finished building; its plan can no longer change. Raise a follow-up card, or tell its reviewer.`,
    };
  }
  if (boardCardLiveChildren(board, child.id).length > 0) {
    return {
      kind: "refused",
      plan,
      child,
      message: `Card ${child.key} was split again after the split; edit its children from its thread, or update its brief with board_update_card.`,
    };
  }
  const childPlans = boardCardPlans(board, child.id);
  if (childPlans.length > 1) {
    return {
      kind: "refused",
      plan,
      child,
      message: `Card ${child.key} is mid-way through planning its own split; ask in its thread, or update its brief with board_update_card.`,
    };
  }
  const childPlan = childPlans[0];
  if (childPlan === undefined) return { kind: "brief", plan, child };
  return { kind: "plan", plan, child, childPlan };
}

/**
 * Whether a forwarded plan change steers the child's agent: its step is running in a
 * plan- or build-role stage. Parked steps are not messaged.
 */
export function boardPlanChangeNotifies(board: BoardState, child: BoardCard): boolean {
  const state = boardCardStepState(board, child.id);
  if (state === null || state.threadId === null || state.status !== "running") return false;
  const stage = boardStages(board).find((candidate) => candidate.stageId === state.stepId);
  if (stage === undefined) return false;
  const role = effectiveBoardStageRole(stage);
  return role === "plan" || role === "build";
}
