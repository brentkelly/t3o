/**
 * Auto-plan, Auto sign-off, Auto-build and Auto-merge switches, one per gate. A group's switches set group
 * settings that inheriting children follow live, so a flip touching in-flight work
 * asks first. The decider re-checks every lock; the rows only mirror them.
 */
import {
  BoardCardId,
  type BoardAutomationNode,
  type BoardAutomationToggle,
  type BoardCardShell,
  type BoardState,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { SlidersHorizontalIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { Popover, PopoverTrigger } from "../components/ui/popover";
import { Switch } from "../components/ui/switch";
import { cn } from "../lib/utils";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { boardEnvironment } from "../state/board";
import { useAtomCommand } from "../state/use-atom-command";
import { BoardCollapsibleSection } from "./BoardCardFields";
import { BoardHint } from "./BoardHint";
import {
  BOARD_AUTOMATION_HANDS_OFF_TOOLTIP,
  boardAutomationPastPlanning,
  boardAutomationStrip,
  boardCardAutomationRows,
  boardGroupAutomationEffects,
  boardGroupAutomationRows,
  boardMakeHandsOffPatch,
  boardShellAutomationNode,
  resolveBoardShellAutomation,
  type BoardAutomationRow,
  type BoardAutomationStrip,
} from "./boardCardAutomation";
import { describeBoardCommandFailure } from "./boardCommandFeedback";
import { boardGroupSettingsVm } from "./boardGroups";
import { boardHeaderButtonClass } from "./boardHeaderButton";
import { boardToast } from "./boardToast";
import { BoardPopoverPopup } from "./ui/BoardPopoverPopup";

type AutomationPatch = Partial<Record<BoardAutomationToggle, boolean | null>>;

function reportFailureFor(cardKey: string) {
  return <A, E>(result: AtomCommandResult<A, E>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    boardToast({
      tone: "error",
      title: `Could not change ${cardKey}'s automation`,
      description: describeBoardCommandFailure(result),
    });
  };
}

function useSetCardAutomation(environmentId: EnvironmentId, card: BoardAutomationNode) {
  const setCardAutomation = useAtomCommand(boardEnvironment.setCardAutomation);
  const report = reportFailureFor(card.key ?? card.id);
  /** Resolves true when the change landed. */
  return (patch: AutomationPatch) =>
    setCardAutomation({
      environmentId,
      input: { cardId: BoardCardId.make(card.id), ...patch },
    }).then((result) => {
      report(result);
      return result._tag !== "Failure";
    });
}

function AutomationRowView({
  row,
  onChange,
}: {
  readonly row: BoardAutomationRow;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    // A div, not a label: the switch is its own button, and a label wrapping
    // a button makes one row look like one target and behave like two.
    <div
      className={cn("flex items-start gap-2.5", row.indent === true && "ps-6")}
      data-board-automation-row={row.id}
    >
      <BoardHint label={row.lockReason}>
        <span className="mt-0.5 inline-flex shrink-0">
          <Switch
            aria-label={row.label}
            checked={row.on}
            disabled={row.switchDisabled}
            onCheckedChange={onChange}
            size="sm"
          />
        </span>
      </BoardHint>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.75">
          <span className="text-board-12 font-medium text-foreground">{row.label}</span>
          {row.tag === null ? null : (
            <span className="font-mono text-board-10-5 font-medium text-muted-foreground">
              {row.tag}
            </span>
          )}
        </span>
        <span className="text-board-11-5 leading-board-1-45 text-pretty text-muted-foreground">
          {row.note}
        </span>
      </span>
    </div>
  );
}

/** The collapsed header's gate tags: blue where the board passes the gate, grey where you do. */
function AutomationStripView({ strip }: { readonly strip: BoardAutomationStrip }) {
  const tag = "inline-flex items-center gap-1 rounded px-1.5 py-px text-board-10-5 font-medium";
  return (
    <span className="flex flex-wrap items-center gap-1" data-board-automation-strip>
      {strip.tags.map(({ gate, auto, via }) => (
        <span
          className={cn(
            tag,
            auto ? "bg-info/12 text-info-foreground" : "bg-muted text-muted-foreground",
          )}
          data-board-automation-gate={gate}
          key={gate}
        >
          {gate} · {auto ? (via === "review" ? "auto from review" : "auto") : "you"}
        </span>
      ))}
      {strip.handsOff ? (
        <BoardHint label={BOARD_AUTOMATION_HANDS_OFF_TOOLTIP}>
          <span className={cn(tag, "bg-muted text-foreground")} data-board-automation-hands-off>
            <TriangleAlertIcon aria-hidden className="size-3 text-muted-foreground" />
            Hands-off
          </span>
        </BoardHint>
      ) : null}
    </span>
  );
}

/** A group flip that changes work in flight, waiting for the human's yes. */
interface PendingGroupChange {
  readonly label: string;
  readonly next: boolean;
  readonly lines: ReadonlyArray<string>;
  readonly apply: () => void;
}

function GroupChangeConfirmDialog({
  groupKey,
  pending,
  onClose,
}: {
  readonly groupKey: string;
  readonly pending: PendingGroupChange | null;
  readonly onClose: () => void;
}) {
  return (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Turn {pending?.next === true ? "on" : "off"} {pending?.label} for {groupKey}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Children that inherit {groupKey}'s setting follow it straight away.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="flex list-disc flex-col gap-1 px-6 pb-4 ps-10 text-board-13 text-foreground">
          {(pending?.lines ?? []).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button
            autoFocus
            onClick={() => {
              pending?.apply();
              onClose();
            }}
          >
            Turn {pending?.next === true ? "on" : "off"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

interface GroupAutomationProps {
  readonly environmentId: EnvironmentId;
  readonly group: BoardCardShell;
  readonly shells: ReadonlyArray<BoardCardShell>;
  readonly stages: BoardState;
  readonly boardWideAutoMerge: boolean;
}

function groupAutomation(props: GroupAutomationProps) {
  const vm = boardGroupSettingsVm(props.shells, props.stages, props.group, {
    boardWideAutoMerge: props.boardWideAutoMerge,
  });
  const node = boardShellAutomationNode(props.group);
  const ownMerge = resolveBoardShellAutomation({
    shells: props.shells,
    stages: props.stages,
    card: node,
    boardWideAutoMerge: props.boardWideAutoMerge,
  }).autoMerge;
  const rows =
    vm === null ? [] : boardGroupAutomationRows({ vm, groupKey: props.group.key, ownMerge });
  return { vm, node, rows };
}

/** The group's merge target and switches. A flip that changes work in flight
    goes to `requestConfirm`, whose dialog lives outside any popover holding
    this panel, so confirming cannot dismiss the panel mid-click. */
function BoardGroupAutomationPanel(
  props: GroupAutomationProps & {
    readonly requestConfirm: (pending: PendingGroupChange) => void;
  },
) {
  const { environmentId, group } = props;
  const { vm, node, rows } = groupAutomation(props);
  const setGroupSettings = useAtomCommand(boardEnvironment.setGroupSettings);
  const setOwn = useSetCardAutomation(environmentId, node);
  const report = reportFailureFor(group.key);
  if (vm === null) return null;
  const setGroup = (patch: {
    readonly target?: "inherit" | "own";
    readonly autoBuild?: boolean;
    readonly autoMerge?: boolean;
    readonly autoPlan?: boolean;
    readonly autoSignOff?: boolean;
  }) => {
    void setGroupSettings({ environmentId, input: { cardId: group.cardId, ...patch } }).then(
      report,
    );
  };
  const change = (row: BoardAutomationRow, next: boolean) => {
    if (row.id === "ownMerge") {
      void setOwn({ autoMerge: next });
      return;
    }
    const toggle = row.id;
    const apply = () => setGroup({ [toggle]: next });
    const lines = boardGroupAutomationEffects({
      shells: props.shells,
      stages: props.stages,
      group,
      toggle,
      next,
      boardWideAutoMerge: props.boardWideAutoMerge,
    });
    if (lines.length === 0) apply();
    else props.requestConfirm({ label: row.label, next, lines, apply });
  };
  return (
    <div className="flex flex-col gap-3" data-board-group-settings>
      <div className="flex flex-col gap-1.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-board-12 font-medium text-foreground">Merge target</span>
          <span className="flex-1" />
          <span className="truncate font-mono text-board-11 text-foreground">
            → {vm.resolvedTarget}
          </span>
        </div>
        <ToggleGroup
          aria-label="Merge target"
          className="w-full *:flex-1"
          disabled={vm.targetLockReason !== null}
          onValueChange={(next) => {
            const value = next[0];
            if ((value === "inherit" || value === "own") && value !== vm.target) {
              setGroup({ target: value });
            }
          }}
          value={[vm.target]}
        >
          <Toggle value="inherit">Inherit</Toggle>
          <Toggle value="own">Own branch</Toggle>
        </ToggleGroup>
        <span className="text-board-11-5 leading-board-1-45 text-pretty text-muted-foreground">
          {vm.targetLockReason ?? vm.ownReviewNote}
        </span>
      </div>
      {rows.map((row) => (
        <AutomationRowView key={row.id} onChange={(next) => change(row, next)} row={row} />
      ))}
    </div>
  );
}

/** A leaf card's switches, and Make hands-off while a gate or an attended plan review is left. */
function CardAutomationRows({
  rows,
  handsOffPatch,
  onMakePlanReviewUnattended,
  environmentId,
  card,
}: {
  readonly rows: ReadonlyArray<BoardAutomationRow>;
  readonly handsOffPatch: AutomationPatch | null;
  readonly onMakePlanReviewUnattended: (() => void) | undefined;
  readonly environmentId: EnvironmentId;
  readonly card: BoardAutomationNode;
}) {
  const set = useSetCardAutomation(environmentId, card);
  const makeHandsOff = async () => {
    if (handsOffPatch !== null && !(await set(handsOffPatch))) return;
    onMakePlanReviewUnattended?.();
  };
  return (
    <div className="flex flex-col gap-3">
      {rows.map((row) => {
        const toggle = row.id === "ownMerge" ? "autoMerge" : row.id;
        return (
          <AutomationRowView
            key={row.id}
            onChange={(next) => void set({ [toggle]: next })}
            row={row}
          />
        );
      })}
      {handsOffPatch === null && onMakePlanReviewUnattended === undefined ? null : (
        <Button
          className="self-start"
          data-board-make-hands-off
          onClick={() => void makeHandsOff()}
          size="compact"
          variant="outline"
        >
          Make hands-off
        </Button>
      )}
    </div>
  );
}

/**
 * The detail sidebar's Automation section: collapsed by default, its header
 * naming the toggles that are on. `group` is the card's shell when the card is
 * a group, which swaps in the group's settings.
 */
export function BoardCardAutomation(props: {
  readonly environmentId: EnvironmentId;
  readonly card: BoardAutomationNode;
  readonly group: BoardCardShell | null;
  readonly shells: ReadonlyArray<BoardCardShell>;
  readonly stages: BoardState;
  readonly boardWideAutoMerge: boolean;
  readonly planningFinished: boolean;
  readonly inPlanning: boolean;
  /** The card's plan review is on and unattended. */
  readonly planReviewUnattended?: boolean;
  /** Present while the card's plan review is on but attended: Make hands-off also runs it. */
  readonly onMakePlanReviewUnattended?: (() => void) | undefined;
}) {
  if (props.group !== null) {
    return <GroupAutomationSection {...props} group={props.group} />;
  }
  const resolved = resolveBoardShellAutomation({
    shells: props.shells,
    stages: props.stages,
    card: props.card,
    boardWideAutoMerge: props.boardWideAutoMerge,
  });
  const planReviewUnattended = props.inPlanning && props.planReviewUnattended === true;
  const rows = boardCardAutomationRows({
    resolved,
    inPlanning: props.inPlanning,
    planningFinished: props.planningFinished,
  });
  const strip = boardAutomationStrip({
    rows,
    pastPlanning: boardAutomationPastPlanning(props.stages, props.card.stage),
    planReviewUnattended,
  });
  return (
    <BoardCollapsibleSection summary={<AutomationStripView strip={strip} />} title="Automation">
      <CardAutomationRows
        card={props.card}
        environmentId={props.environmentId}
        handsOffPatch={boardMakeHandsOffPatch(resolved)}
        onMakePlanReviewUnattended={props.onMakePlanReviewUnattended}
        rows={rows}
      />
    </BoardCollapsibleSection>
  );
}

function GroupAutomationSection(props: GroupAutomationProps) {
  const { rows } = groupAutomation(props);
  const [pending, setPending] = useState<PendingGroupChange | null>(null);
  // A group's Plan gate is its children's, so it never settles with the group's stage.
  const strip = boardAutomationStrip({ rows, pastPlanning: false });
  return (
    <BoardCollapsibleSection summary={<AutomationStripView strip={strip} />} title="Automation">
      <BoardGroupAutomationPanel {...props} requestConfirm={setPending} />
      <GroupChangeConfirmDialog
        groupKey={props.group.key}
        onClose={() => setPending(null)}
        pending={pending}
      />
    </BoardCollapsibleSection>
  );
}

/** The sub-board header's Automation button and its popover. */
export function BoardGroupAutomationPopover(props: GroupAutomationProps) {
  const [pending, setPending] = useState<PendingGroupChange | null>(null);
  return (
    <>
      <Popover>
        <PopoverTrigger render={<button className={boardHeaderButtonClass(false)} type="button" />}>
          <SlidersHorizontalIcon />
          Automation
        </PopoverTrigger>
        <BoardPopoverPopup align="end" className="w-[344px]" inset="3">
          <BoardGroupAutomationPanel {...props} requestConfirm={setPending} />
        </BoardPopoverPopup>
      </Popover>
      <GroupChangeConfirmDialog
        groupKey={props.group.key}
        onClose={() => setPending(null)}
        pending={pending}
      />
    </>
  );
}
