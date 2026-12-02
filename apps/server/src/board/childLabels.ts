import { boardLabelCatalogue, type BoardLabel, type BoardState } from "@t3tools/contracts";

const named = (label: BoardLabel, name: string) => label.name.toLowerCase() === name;

/**
 * A split's children are the epic's features: the label named `epic` becomes the live
 * label named `feature`, in the first epic's place. Both match by exact name, ignoring case.
 */
export function boardChildLabels(
  board: BoardState,
  parentLabels: ReadonlyArray<BoardLabel["labelId"]>,
): ReadonlyArray<BoardLabel["labelId"]> {
  const catalogue = boardLabelCatalogue(board);
  const epicIds = new Set(
    catalogue.filter((label) => named(label, "epic")).map((label) => label.labelId),
  );
  if (!parentLabels.some((labelId) => epicIds.has(labelId))) return parentLabels;
  const feature = catalogue.find((label) => label.deletedAt === null && named(label, "feature"));
  const replacement =
    feature === undefined || parentLabels.includes(feature.labelId) ? [] : [feature.labelId];
  const firstEpic = parentLabels.findIndex((labelId) => epicIds.has(labelId));
  return parentLabels.flatMap((labelId, index) =>
    index === firstEpic ? replacement : epicIds.has(labelId) ? [] : [labelId],
  );
}
