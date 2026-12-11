/**
 * T3o: the decision pane for one inbox item. The question, its options and the recommendation load
 * only here, for the selected item, through the thread's detail subscription. Reading the pane
 * never marks the thread visited: only opening the thread or Acknowledge clears an Info item.
 */
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  BoardCardId,
  boardInboxRecommendedOption,
  liveBoardCardDependents,
  type BoardInboxCardItem,
  type BoardInboxItem,
  type BoardParkList,
  type EnvironmentId,
  type ProjectIconColor,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { ArrowUpRightIcon, BotIcon } from "lucide-react";
import { useImperativeHandle, useState, type ReactNode, type Ref } from "react";

import { cn } from "../../lib/utils";
import { boardEnvironment } from "../../state/board";
import { useThreadShell } from "../../state/entities";
import { BoardHint } from "../BoardHint";
import { useEnvironmentThread } from "../../state/threads";
import { BoardInboxSnoozePopover } from "./BoardInboxSnoozePopover";
import { BoardInboxTag, BoardInboxTypeLabel, useBoardInboxThreadRef } from "./BoardInboxRow";
import {
  BOARD_INBOX_RECHECK_TEXT,
  boardInboxAge,
  boardInboxAskedBeforePark,
  boardInboxCanPark,
  BOARD_INBOX_NUDGE_TEXT,
  boardInboxLastNudgeAt,
  boardInboxNudgeable,
  boardInboxEliminateCopy,
  boardInboxParkEffect,
  boardInboxPrompt,
  boardInboxRetryAction,
  boardInboxWait,
} from "./boardInboxPresentation";
import type { useBoardInboxActions } from "./useBoardInboxActions";

type Actions = ReturnType<typeof useBoardInboxActions>;

/** What the page's Alt+A reaches: the pane's own primary action, never a DOM lookup. */
export interface BoardInboxPaneHandle {
  /** Answers with the focused option, else the recommended one, else the item's primary
      action. Returns whether it ran anything. */
  readonly answer: () => boolean;
}

const OPTION_ATTRIBUTE = "data-inbox-option";

/** How long a nudge gets to show progress before the pane says it had none. */
const NUDGE_NOTE_AFTER_MS = 60_000;

/** Up and Down move between the question's options while one has focus. */
function moveOptionFocus(event: React.KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const options = [
    ...(event.currentTarget
      .closest('[aria-label="Inbox item"]')
      ?.querySelectorAll<HTMLButtonElement>(`[${OPTION_ATTRIBUTE}]`) ?? []),
  ];
  const at = options.indexOf(event.currentTarget);
  const next = options[at + (event.key === "ArrowDown" ? 1 : -1)];
  // Handled here, so the inbox's own Up/Down leaves the list selection alone.
  event.preventDefault();
  next?.focus();
}

export interface BoardInboxPaneShortcuts {
  readonly answer: string | null;
  readonly snooze: string | null;
  readonly eliminate: string | null;
  readonly later: string | null;
  readonly someday: string | null;
}

function TriageButton({
  label,
  effect,
  shortcut,
  onClick,
  tone = "neutral",
  disabled = false,
  option,
}: {
  readonly label: string;
  readonly effect?: string;
  readonly shortcut?: string | null;
  readonly onClick: () => void;
  readonly tone?: "neutral" | "primary" | "danger";
  readonly disabled?: boolean;
  readonly option?: string;
}) {
  const hint = [effect, shortcut].filter(Boolean).join(" · ");
  return (
    <BoardHint label={hint}>
      <button
        aria-description={effect}
        className={cn(
          "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border px-2.5 font-medium text-board-12-5 disabled:opacity-50 max-sm:min-h-11",
          tone === "primary"
            ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
            : tone === "danger"
              ? "border-destructive/40 text-destructive-foreground hover:bg-destructive/8"
              : "border-input text-foreground hover:bg-accent",
        )}
        disabled={disabled}
        onClick={onClick}
        onKeyDown={option === undefined ? undefined : moveOptionFocus}
        type="button"
        data-inbox-option={option}
      >
        {label}
        {shortcut ? (
          <kbd className="font-sans text-board-10 opacity-70 max-sm:hidden">{shortcut}</kbd>
        ) : null}
      </button>
    </BoardHint>
  );
}

/** The armed Eliminate's confirmation. Only it subscribes to the card's detail, for the
    dependents the shell does not carry, and only while armed. */
function EliminateConfirm({
  item,
  boardEnvironmentId,
  otherItems,
}: {
  readonly item: BoardInboxCardItem;
  readonly boardEnvironmentId: EnvironmentId;
  readonly otherItems: ReadonlyArray<string>;
}) {
  const detail = useAtomValue(
    boardEnvironment.cardDetailValueAtom({
      environmentId: boardEnvironmentId,
      cardId: BoardCardId.make(item.cardId),
    }),
  );
  const lines = boardInboxEliminateCopy({
    cardKey: item.cardKey,
    prNumber: detail?.card.pullRequest?.state === "open" ? detail.card.pullRequest.number : null,
    otherItems,
    dependents: liveBoardCardDependents(detail?.dependents ?? []).map((ref) => ref.key),
  });
  return (
    <div
      className="w-full rounded-md border border-destructive/40 bg-destructive/4 px-3 py-2 text-board-12-5 text-foreground"
      role="alert"
    >
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}

/** T3o: a structured request asked before the card was parked (T3O-160). The promote left it
    pending; this says so and offers the re-check turn. Subscribes to the card's detail only for
    an item that holds such a request. */
function AskedBeforeParking({
  item,
  boardEnvironmentId,
  askedAt,
  now,
  disabled,
  onRecheck,
}: {
  readonly item: BoardInboxCardItem;
  readonly boardEnvironmentId: EnvironmentId;
  readonly askedAt: string;
  readonly now: number;
  readonly disabled: boolean;
  readonly onRecheck: () => void;
}) {
  const detail = useAtomValue(
    boardEnvironment.cardDetailValueAtom({
      environmentId: boardEnvironmentId,
      cardId: BoardCardId.make(item.cardId),
    }),
  );
  if (detail === null || boardInboxAskedBeforePark(detail.activity, askedAt) === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-board-12-5 text-muted-foreground">
      <span className="flex-1">
        Asked before parking ({boardInboxAge(Date.parse(askedAt), now)} ago)
      </span>
      <TriageButton
        disabled={disabled}
        effect="Asks the agent whether the question still stands"
        label="Ask agent to re-check"
        onClick={onRecheck}
      />
    </div>
  );
}

export function BoardInboxItemPane({
  item,
  gone,
  now,
  busy,
  stageLabel,
  boardEnvironmentId,
  accentNameFor,
  actions,
  shortcuts,
  snoozeOpenedAt,
  onSnoozeOpenChange,
  eliminateArmed,
  eliminateOtherItems,
  onEliminate,
  onPark,
  onOpen,
  onAnswered,
  replyRef,
  paneRef,
}: {
  readonly item: BoardInboxItem;
  /** Set when the item left the list while open: someone answered, or its cause cleared. */
  readonly gone: "answered" | "cleared" | null;
  readonly now: number;
  /** A park or eliminate the page started is still in flight. */
  readonly busy: boolean;
  readonly stageLabel: string | null;
  readonly boardEnvironmentId: EnvironmentId;
  readonly accentNameFor: (projectId: ProjectId) => ProjectIconColor | null;
  readonly actions: Actions;
  readonly shortcuts: BoardInboxPaneShortcuts;
  readonly snoozeOpenedAt: number | null;
  readonly onSnoozeOpenChange: (open: boolean) => void;
  readonly eliminateArmed: boolean;
  /** The card's other open items, named in its Eliminate confirmation. */
  readonly eliminateOtherItems: ReadonlyArray<string>;
  readonly onEliminate: () => void;
  /** T3o: park the item's card (T3O-160). */
  readonly onPark: (list: BoardParkList) => void;
  readonly onOpen: () => void;
  readonly onAnswered: () => void;
  readonly replyRef?: (element: HTMLTextAreaElement | null) => void;
  readonly paneRef?: Ref<BoardInboxPaneHandle>;
}) {
  const ref = useBoardInboxThreadRef(item, boardEnvironmentId);
  const shell = useThreadShell(ref);
  const detail = useEnvironmentThread(ref?.environmentId ?? null, ref?.threadId ?? null);
  const projection = Option.getOrNull(detail.data);
  const pending = projection === null ? null : derivePendingThreadRequests(projection);
  const userInput = pending?.userInputs[0] ?? null;
  const approval = pending?.approvals[0] ?? null;
  const question = userInput?.questions.length === 1 ? userInput.questions[0]! : null;
  const recommendation =
    question === null ? null : boardInboxRecommendedOption(question.options.map((o) => o.label));
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const wait = boardInboxWait(item, now);

  // Only a success advances: a failure has already said why, and the item stays to retry.
  const run = (work: () => Promise<boolean>, onSuccess?: () => void) => {
    setSending(true);
    void work().then((ok) => {
      setSending(false);
      if (!ok) return;
      onSuccess?.();
      onAnswered();
    });
  };
  const answerWith = (label: string) => {
    if (ref === null || userInput === null || question === null) return;
    run(() =>
      actions.answerQuestion(ref.environmentId, ref.threadId, userInput.requestId, {
        [question.id]: label,
      }),
    );
  };
  const sendReply = () => {
    const text = reply.trim();
    if (text === "" || ref === null) return;
    if (userInput !== null && question !== null) {
      run(
        () =>
          actions.answerQuestion(ref.environmentId, ref.threadId, userInput.requestId, {
            [question.id]: text,
          }),
        () => setReply(""),
      );
    } else if (shell !== null) {
      run(
        () => actions.sendInstruction(ref.environmentId, ref.threadId as ThreadId, text, shell),
        () => setReply(""),
      );
    }
  };

  const heading = question?.question ?? approval?.detail ?? boardInboxPrompt(item);
  const card: BoardInboxCardItem | null = item.kind === "card" ? item : null;
  const nudgeable = boardInboxNudgeable(item);
  // A stalled item's Eliminate reads as Cancel: it stops work that is stuck, not work at a gate.
  const stalled = item.type === "stalled";
  // The last turn sent to the step's thread inside this wait, the operator's or the board's.
  const nudgedAt = nudgeable ? boardInboxLastNudgeAt(projection?.messages ?? [], item) : null;
  const retry = card === null || nudgeable ? null : boardInboxRetryAction(card);
  // The step's thread, idle or not, takes the nudge as a turn; a card step whose thread is gone
  // goes back in the queue, which carries no message, so the operator's text stays to send.
  const nudge = () => {
    const text = reply.trim() === "" ? BOARD_INBOX_NUDGE_TEXT : reply.trim();
    if (ref !== null && shell !== null) {
      run(
        () => actions.sendInstruction(ref.environmentId, ref.threadId as ThreadId, text, shell),
        () => setReply(""),
      );
    } else if (card !== null) {
      run(() => actions.requeue(card));
    }
  };
  // The card gate's own answer: what a person does on the board for this item.
  const gateAction =
    card === null
      ? null
      : card.reason === "ready" || card.reason === "merge-gave-up"
        ? {
            label: "Merge",
            effect: "Merges the card's pull request",
            work: () => actions.merge(card),
          }
        : card.reason === "split"
          ? {
              label: "Approve split",
              effect: "Splits the card into its plans, with the recommended group settings",
              work: () => actions.approveSplit(card),
            }
          : card.reason === "plan"
            ? {
                label: "Approve plan",
                effect: "Signs off the plan: the card moves to the next stage",
                work: () => actions.signOffPlan(card),
              }
            : null;
  const live = gone === null && !sending;
  const acknowledge = () => run(() => actions.acknowledge([item]));
  useImperativeHandle(paneRef, () => ({
    answer: () => {
      if (!live) return false;
      const focused = document.activeElement?.getAttribute(OPTION_ATTRIBUTE) ?? null;
      if (focused !== null && question !== null) {
        answerWith(focused);
        return true;
      }
      if (recommendation !== null && question !== null) {
        answerWith(question.options[recommendation.index]!.label);
        return true;
      }
      if (approval !== null && ref !== null && approval.responseCapability === "live") {
        run(() =>
          actions.answerApproval(ref.environmentId, ref.threadId, approval.requestId, "accept"),
        );
        return true;
      }
      if (gateAction !== null) {
        run(gateAction.work);
        return true;
      }
      if (nudgeable) {
        nudge();
        return true;
      }
      if (item.type === "info") {
        acknowledge();
        return true;
      }
      return false;
    },
  }));
  const canReply =
    ref !== null &&
    (question !== null ||
      (shell !== null &&
        (item.type === "failed" || item.type === "question" || item.type === "stalled")));

  let primary: ReactNode = null;
  if (recommendation !== null && question !== null) {
    primary = (
      <div className="rounded-lg border border-attention/30 bg-attention/6 p-3">
        <div className="flex items-center gap-1.5 font-semibold text-attention-foreground text-board-10-5 uppercase tracking-wide">
          <BotIcon aria-hidden className="size-3" />
          Agent recommends
        </div>
        <div className="mt-1 text-board-13 text-foreground">{recommendation.label}</div>
        {question.options[recommendation.index]?.description ? (
          <div className="mt-0.5 text-board-12 text-muted-foreground">
            {question.options[recommendation.index]!.description}
          </div>
        ) : null}
        <div className="mt-2">
          <TriageButton
            disabled={sending}
            label={`Choose: ${recommendation.label}`}
            onClick={() => answerWith(question.options[recommendation.index]!.label)}
            option={question.options[recommendation.index]!.label}
            shortcut={shortcuts.answer}
            tone="primary"
          />
        </div>
      </div>
    );
  }

  return (
    <section aria-label="Inbox item" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {gone !== null ? (
          <div
            className="rounded-md border border-border bg-muted px-3 py-2 text-board-12-5 text-muted-foreground"
            role="status"
          >
            {gone === "answered" ? "Answered elsewhere." : "No longer waiting."} The next item is
            one keypress away.
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <BoardInboxTypeLabel item={item} />
          <BoardInboxTag accentNameFor={accentNameFor} item={item} />
          {wait === null ? null : (
            <span className="text-board-11 text-muted-foreground">Waiting {wait}</span>
          )}
        </div>
        <button
          className="inline-flex w-fit items-center gap-1 text-board-12 text-muted-foreground hover:text-foreground hover:underline"
          onClick={onOpen}
          type="button"
        >
          {item.title}
          {stageLabel === null ? null : <span>· {stageLabel}</span>}
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </button>
        <h2 className="text-board-15 font-semibold text-foreground">{heading}</h2>
        {nudgeable &&
        nudgedAt !== null &&
        now - nudgedAt >= NUDGE_NOTE_AFTER_MS &&
        gone === null ? (
          <p className="text-board-12-5 text-warning-foreground" role="status">
            Still no progress after the last nudge ({boardInboxAge(nudgedAt, now)} ago). Restart the
            step, or open the thread to look.
          </p>
        ) : null}
        {primary}
        {question !== null ? (
          <div className="flex flex-col gap-1.5">
            {question.options.map((option, index) =>
              index === recommendation?.index ? null : (
                <button
                  className="flex min-h-9 flex-col items-start rounded-md border border-input px-2.5 py-1.5 text-left hover:bg-accent disabled:opacity-50 max-sm:min-h-11"
                  disabled={sending || gone !== null}
                  key={option.label}
                  onClick={() => answerWith(option.label)}
                  onKeyDown={moveOptionFocus}
                  type="button"
                  data-inbox-option={option.label}
                >
                  <span className="text-board-12-5 text-foreground">{option.label}</span>
                  <span className="text-board-11-5 text-muted-foreground">
                    {option.description}
                  </span>
                </button>
              ),
            )}
          </div>
        ) : null}
        {card !== null && gone === null && userInput !== null && ref !== null && shell !== null ? (
          <AskedBeforeParking
            askedAt={userInput.createdAt}
            boardEnvironmentId={boardEnvironmentId}
            disabled={sending}
            item={card}
            now={now}
            onRecheck={() =>
              run(() =>
                actions.sendInstruction(
                  ref.environmentId,
                  ref.threadId as ThreadId,
                  BOARD_INBOX_RECHECK_TEXT,
                  shell,
                ),
              )
            }
          />
        ) : null}
        {userInput !== null && question === null ? (
          <p className="text-board-12-5 text-muted-foreground">
            The agent asked {userInput.questions.length} questions. Open the thread to answer them.
          </p>
        ) : null}
        {approval !== null && ref !== null && gone === null ? (
          <div className="flex flex-wrap gap-2">
            <TriageButton
              disabled={sending || approval.responseCapability !== "live"}
              label="Approve"
              onClick={() =>
                run(() =>
                  actions.answerApproval(
                    ref.environmentId,
                    ref.threadId,
                    approval.requestId,
                    "accept",
                  ),
                )
              }
              shortcut={shortcuts.answer}
              tone="primary"
            />
            <TriageButton
              disabled={sending || approval.responseCapability !== "live"}
              label="Decline"
              onClick={() =>
                run(() =>
                  actions.answerApproval(
                    ref.environmentId,
                    ref.threadId,
                    approval.requestId,
                    "decline",
                  ),
                )
              }
            />
          </div>
        ) : null}
        {canReply && gone === null ? (
          <div className="flex flex-col gap-1.5">
            <label
              className="text-board-11 font-medium text-muted-foreground"
              htmlFor="inbox-reply"
            >
              {question !== null ? "Or answer in your own words" : "Send the agent an instruction"}
            </label>
            <textarea
              className="min-h-16 w-full rounded-md border border-input bg-background px-2.5 py-2 text-board-13 text-foreground outline-none focus-visible:border-ring"
              id="inbox-reply"
              onChange={(event) => setReply(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  sendReply();
                }
              }}
              ref={replyRef}
              value={reply}
            />
            <div>
              <TriageButton
                disabled={sending || reply.trim() === ""}
                label={question !== null ? "Send answer" : "Send instruction"}
                onClick={sendReply}
              />
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-background p-3 max-sm:pb-safe">
        {card !== null && eliminateArmed && gone === null ? (
          <EliminateConfirm
            boardEnvironmentId={boardEnvironmentId}
            item={card}
            otherItems={eliminateOtherItems}
          />
        ) : null}
        {gateAction !== null && gone === null ? (
          <TriageButton
            disabled={sending}
            effect={gateAction.effect}
            label={gateAction.label}
            onClick={() => run(gateAction.work)}
            shortcut={recommendation === null && approval === null ? shortcuts.answer : null}
            tone="primary"
          />
        ) : null}
        {retry !== null && card !== null && gone === null ? (
          <TriageButton
            disabled={sending}
            effect={
              retry === "retry-ci"
                ? "Runs CI again"
                : retry === "restart-stage"
                  ? "Restarts the stage with a new thread"
                  : "Continues the stalled step"
            }
            label="Retry"
            onClick={() => run(() => actions.retry(card))}
          />
        ) : null}
        {nudgeable && gone === null ? (
          <TriageButton
            disabled={sending || (shell === null && card === null)}
            effect={
              shell === null
                ? "Puts the step back in the queue; send your instruction once it starts"
                : reply.trim() === ""
                  ? "Tells the agent to continue"
                  : "Sends your instruction to the agent"
            }
            label="Nudge"
            onClick={nudge}
            tone="primary"
          />
        ) : null}
        {nudgeable && card !== null && gone === null ? (
          <TriageButton
            disabled={sending}
            effect="Restarts the step on a new thread"
            label="Restart step"
            onClick={() => run(() => actions.restartStep(card))}
          />
        ) : null}
        {item.type === "info" && gone === null ? (
          <TriageButton
            disabled={sending}
            effect={
              item.kind === "card"
                ? "Clears it from the inbox; the card is unchanged"
                : "Settles the thread"
            }
            label="Acknowledge"
            onClick={acknowledge}
            shortcut={shortcuts.answer}
          />
        ) : null}
        {gone === null ? (
          <BoardInboxSnoozePopover
            onOpenChange={onSnoozeOpenChange}
            onSnooze={(until) => run(() => actions.snooze(item, until))}
            openedAt={snoozeOpenedAt}
            shortcut={shortcuts.snooze}
          />
        ) : null}
        {gone === null && boardInboxCanPark(item) ? (
          <>
            <TriageButton
              disabled={sending || busy}
              effect={boardInboxParkEffect(item.cardKey, "later", eliminateOtherItems.length)}
              label="Later"
              onClick={() => onPark("later")}
              shortcut={shortcuts.later}
            />
            <TriageButton
              disabled={sending || busy}
              effect={boardInboxParkEffect(item.cardKey, "someday", eliminateOtherItems.length)}
              label="Someday/Maybe"
              onClick={() => onPark("someday")}
              shortcut={shortcuts.someday}
            />
          </>
        ) : null}
        {item.kind === "thread" && gone === null ? (
          <TriageButton
            disabled={busy}
            effect={
              stalled
                ? "Stops the stuck run; the thread is kept"
                : "Archives the thread; it is never deleted"
            }
            label={
              eliminateArmed
                ? `Press again to ${stalled ? "cancel" : "archive"}`
                : stalled
                  ? "Cancel"
                  : "Archive"
            }
            onClick={onEliminate}
            shortcut={shortcuts.eliminate}
            tone="danger"
          />
        ) : null}
        {card !== null && gone === null ? (
          <TriageButton
            disabled={busy}
            effect="Archives the card and deletes its worktree; undo for a few seconds after"
            label={
              eliminateArmed
                ? `Press again to ${stalled ? "cancel" : "eliminate"}`
                : stalled
                  ? "Cancel"
                  : "Eliminate"
            }
            onClick={onEliminate}
            shortcut={shortcuts.eliminate}
            tone="danger"
          />
        ) : null}
        <TriageButton
          label={item.kind === "card" ? "Open card" : "Open thread"}
          onClick={onOpen}
          shortcut="Enter"
        />
      </div>
    </section>
  );
}
