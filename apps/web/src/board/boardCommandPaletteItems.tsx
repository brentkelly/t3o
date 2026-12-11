/**
 * The board's command palette entries: switching between the Board, List and
 * Threads modes, plus whatever the mounted board publishes to
 * `boardUiStore` (drill into the selected group, back up one level),
 * so the palette lists them without subscribing to the board itself.
 */
import { useRouter, useRouterState } from "@tanstack/react-router";
import {
  ArrowUpFromLineIcon,
  Columns3Icon,
  HourglassIcon,
  InboxIcon,
  LayersIcon,
  ListTreeIcon,
  MessageSquareIcon,
} from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { navigateToMode } from "./BoardModeTabs";
import { useBoardCardParkActions } from "./useBoardCardParkActions";
import { useBoardEnvironment } from "./useBoardEnvironmentId";
import {
  modeForHref,
  useBoardUiStore,
  type BoardPaletteAction,
  type WorkspaceMode,
} from "./boardUiStore";

/** The palette rows for the board's published actions. */
function boardCommandPaletteItems(
  actions: ReadonlyArray<BoardPaletteAction>,
): ReadonlyArray<CommandPaletteActionItem> {
  return actions.map((action) => ({
    kind: "action",
    value: `board:${action.id}`,
    searchTerms: ["board", "group", "sub-board", ...action.title.toLowerCase().split(/\s+/)],
    title: action.title,
    description: action.description,
    icon: <LayersIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      action.run();
    },
  }));
}

const MODE_ITEMS: ReadonlyArray<{
  readonly mode: WorkspaceMode;
  readonly title: string;
  readonly description: string;
  readonly searchTerms: ReadonlyArray<string>;
  readonly Icon: typeof Columns3Icon;
}> = [
  {
    mode: "board",
    title: "Go to Board",
    description: "Cards in stage columns",
    searchTerms: ["board", "kanban", "mode", "columns"],
    Icon: Columns3Icon,
  },
  {
    mode: "list",
    title: "Go to List",
    description: "Every card as an outline: indent, outdent and move",
    searchTerms: ["list", "outline", "tree", "mode", "group", "indent"],
    Icon: ListTreeIcon,
  },
  {
    mode: "inbox",
    title: "Go to Inbox",
    description: "Everything waiting on you, card gates and threads, most urgent first",
    searchTerms: ["inbox", "triage", "waiting", "questions", "approvals", "mode"],
    Icon: InboxIcon,
  },
  {
    mode: "threads",
    title: "Go to Threads",
    description: "Threads and chats",
    searchTerms: ["threads", "chat", "mode"],
    Icon: MessageSquareIcon,
  },
];

/** "Go to Board / List / Inbox / Threads", leaving out the mode you are in. Off the
    workspace (settings, pairing) only the board-owned modes are offered. */
function useBoardModePaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const router = useRouter();
  const href = useRouterState({ select: (state) => state.location.href });
  const lastLocationByMode = useBoardUiStore((state) => state.lastLocationByMode);
  const current = modeForHref(href);
  return MODE_ITEMS.filter(
    (item) => item.mode !== current && (current !== null || item.mode !== "threads"),
  ).map((item) => ({
    kind: "action",
    value: `board-mode:${item.mode}`,
    searchTerms: [...item.searchTerms],
    title: item.title,
    description: item.description,
    icon: <item.Icon className={ITEM_ICON_CLASS} />,
    run: async () => {
      navigateToMode(router, current ?? "threads", item.mode, lastLocationByMode);
    },
  }));
}

/** T3o: Park and Promote for the open card (T3O-160). */
function useBoardParkPaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const card = useBoardUiStore((state) => state.paletteParkCard);
  const environment = useBoardEnvironment();
  const actions = useBoardCardParkActions(
    environment.kind === "ready" ? environment.environmentId : null,
  );
  if (card === null) return [];
  const target = { cardId: card.cardId, key: card.key };
  const item = (
    id: string,
    title: string,
    description: string,
    promote: boolean,
    run: () => Promise<boolean>,
  ): CommandPaletteActionItem => ({
    kind: "action",
    value: `board-park:${id}:${card.cardId}`,
    searchTerms: ["park", "later", "someday", "maybe", "promote", card.key.toLowerCase()],
    title,
    description,
    icon: promote ? (
      <ArrowUpFromLineIcon className={ITEM_ICON_CLASS} />
    ) : (
      <HourglassIcon className={ITEM_ICON_CLASS} />
    ),
    run: async () => {
      await run();
    },
  });
  if (card.park === null) {
    return [
      item("later", `Park ${card.key} in Later`, "Stop it where it stands", false, () =>
        actions.park(target, "later"),
      ),
      item("someday", `Park ${card.key} in Someday/Maybe`, "Stop it where it stands", false, () =>
        actions.park(target, "someday"),
      ),
    ];
  }
  const other = card.park === "later" ? "someday" : "later";
  return [
    item("promote", `Promote ${card.key}`, "Resume it where it stopped", true, () =>
      actions.promote(target),
    ),
    item(
      "move",
      `Move ${card.key} to ${other === "later" ? "Later" : "Someday/Maybe"}`,
      "Keep it parked in the other list",
      false,
      () => actions.setPark(target, { list: other }),
    ),
  ];
}

export function useBoardCommandPaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const modeItems = useBoardModePaletteItems();
  const published = boardCommandPaletteItems(useBoardUiStore((state) => state.paletteActions));
  const parkItems = useBoardParkPaletteItems();
  return [...modeItems, ...published, ...parkItems];
}
