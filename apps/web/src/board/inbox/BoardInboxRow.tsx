/**
 * T3o: one inbox row, two lines. Line 1: the tag (project colour and card key, or "thread"),
 * the marks, the type, the name and the wait. Line 2: Next on the first row, the preview and
 * the blocked mark. Every type and mark has a word as well as a colour.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  BOARD_INBOX_BLOCKING_TYPES,
  type BoardInboxItem,
  type EnvironmentId,
  type ProjectIconColor,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { LockIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { projectAccent } from "../projectAccent";
import {
  BOARD_INBOX_TYPE_LABELS,
  boardInboxRowPreview,
  boardInboxWait,
} from "./boardInboxPresentation";

/** The environment a card item's thread lives on: the board's own, when it holds it. */
export function boardInboxThreadRef(item: BoardInboxItem, boardEnvironmentId: EnvironmentId) {
  if (item.kind === "thread") {
    return scopeThreadRef(item.environmentId as EnvironmentId, item.threadId as ThreadId);
  }
  return item.threadId === null
    ? null
    : scopeThreadRef(boardEnvironmentId, item.threadId as ThreadId);
}

export function BoardInboxTag({
  item,
  accentNameFor,
}: {
  readonly item: BoardInboxItem;
  readonly accentNameFor: (projectId: ProjectId) => ProjectIconColor | null;
}) {
  if (item.kind === "thread") {
    return (
      <span className="shrink-0 rounded-md bg-accent px-1.5 font-medium text-board-11 leading-4.5 text-muted-foreground">
        thread
      </span>
    );
  }
  return (
    <BoardInboxCardKeyTag
      accentNameFor={accentNameFor}
      cardKey={item.cardKey}
      projectId={item.projectId as ProjectId}
    />
  );
}

/** A card's key in its project's colour. */
export function BoardInboxCardKeyTag({
  cardKey,
  projectId,
  accentNameFor,
}: {
  readonly cardKey: string;
  readonly projectId: ProjectId;
  readonly accentNameFor: (projectId: ProjectId) => ProjectIconColor | null;
}) {
  const accent = projectAccent(projectId, accentNameFor(projectId));
  return (
    <span
      className={cn(
        "shrink-0 rounded-md px-1.5 font-medium font-mono text-board-11 leading-4.5",
        accent.pill,
      )}
    >
      {cardKey}
    </span>
  );
}

export function BoardInboxTypeLabel({ item }: { readonly item: BoardInboxItem }) {
  const blocking = BOARD_INBOX_BLOCKING_TYPES.has(item.type);
  return (
    <span
      className={cn(
        "shrink-0 font-medium text-board-11 uppercase tracking-wide",
        item.type === "failed" || item.type === "stalled"
          ? "text-warning-foreground"
          : blocking
            ? "text-attention-foreground"
            : "text-muted-foreground",
      )}
    >
      {BOARD_INBOX_TYPE_LABELS[item.type]}
    </span>
  );
}

export function BoardInboxRow({
  item,
  next,
  selected,
  now,
  boardEnvironmentId,
  accentNameFor,
  onSelect,
}: {
  readonly item: BoardInboxItem;
  readonly next: boolean;
  readonly selected: boolean;
  readonly now: number;
  readonly boardEnvironmentId: EnvironmentId;
  readonly accentNameFor: (projectId: ProjectId) => ProjectIconColor | null;
  readonly onSelect: () => void;
}) {
  const thread = useQuietThreadShell(boardInboxThreadRef(item, boardEnvironmentId));
  const preview = boardInboxRowPreview(
    item,
    thread?.source.latestVisibleMessage?.text.replace(/\s+/g, " ").trim() || null,
  );
  const wait = boardInboxWait(item, now);
  const blocking = BOARD_INBOX_BLOCKING_TYPES.has(item.type);
  return (
    <button
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex h-[60px] w-full min-w-0 flex-col justify-center gap-1 overflow-hidden border-b border-border/60 px-3 text-left transition-colors",
        selected ? "bg-accent" : "hover:bg-accent/60",
      )}
      data-inbox-item={item.key}
      onClick={onSelect}
      type="button"
    >
      <span className="flex min-w-0 items-center gap-2">
        <BoardInboxTag accentNameFor={accentNameFor} item={item} />
        {item.kind === "card" && item.priority === "urgent" ? (
          <span className="shrink-0 rounded-sm bg-destructive/12 px-1 font-semibold text-board-10 text-destructive-foreground uppercase">
            Urgent
          </span>
        ) : null}
        {item.kind === "card" && item.priority === "high" ? (
          <span className="shrink-0 rounded-sm bg-warning/16 px-1 font-semibold text-board-10 text-warning-foreground uppercase">
            High
          </span>
        ) : null}
        <BoardInboxTypeLabel item={item} />
        <span className="min-w-0 flex-1 truncate text-board-13 text-foreground">{item.title}</span>
        {wait === null ? null : (
          <span className="shrink-0 text-board-11 text-muted-foreground tabular-nums">{wait}</span>
        )}
      </span>
      <span className="flex min-w-0 items-center gap-2">
        {next ? (
          <span className="shrink-0 rounded-full bg-attention/16 px-1.5 font-semibold text-attention-foreground text-board-10 uppercase">
            Next
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-board-12 text-muted-foreground">
          {preview}
        </span>
        {blocking ? (
          <span
            aria-label="The agent is blocked on this"
            className="flex shrink-0 items-center gap-1 text-board-11 text-muted-foreground"
          >
            <LockIcon aria-hidden className="size-3" />
            <span className="max-sm:sr-only">blocked</span>
          </span>
        ) : null}
      </span>
    </button>
  );
}
