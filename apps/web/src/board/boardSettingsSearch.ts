/**
 * Board settings search entries, spread into the core `SETTINGS_SEARCH_ITEMS`
 * so the upstream file needs no per-entry edits. `targetId`s match the section
 * and row ids in the board settings panels.
 */
import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const BOARD_SETTINGS_SEARCH_ITEMS = [
  // Card alerts sit under Notifications, beside the mode they follow.
  {
    id: "board-card-notifications",
    title: "Board card notifications",
    to: "/settings/general",
    searchTerms: ["notification alert card needs human input approval blocked ready for merge"],
  },
  {
    id: "board-mute-routine-thread-alerts",
    title: "Mute routine card-thread alerts",
    to: "/settings/general",
    targetId: "board-card-notifications",
    searchTerms: ["notification thread completed usage limit card"],
  },
  {
    id: "board-focus-quiet",
    title: "Quiet while focused",
    to: "/settings/general",
    targetId: "board-card-notifications",
    searchTerms: ["notification focus card quiet mute inbox"],
  },
  // Which server's board this device shows.
  {
    id: "board-server",
    title: "Board server",
    to: "/settings/board",
    searchTerms: ["central board remote environment connection"],
  },
  // Board display preferences.
  { id: "board-display", title: "Board display", to: "/settings/board" },
  {
    id: "board-auto-collapse-empty-stages",
    title: "Auto-collapse empty stages",
    to: "/settings/board",
    targetId: "board-display",
    searchTerms: ["fold hide empty columns"],
  },
  {
    id: "board-cost-emphasis",
    title: "Highlight cards costing over",
    to: "/settings/board",
    targetId: "board-display",
    searchTerms: ["cost spend tokens usage threshold price"],
  },
  { id: "board-projects", title: "Projects", to: "/settings/board/projects" },
  {
    id: "board-key-prefix",
    title: "Card key prefix",
    to: "/settings/board/projects",
    targetId: "board-projects",
  },
  {
    id: "board-project-visibility",
    title: "Hide a project from the board",
    to: "/settings/board/projects",
    targetId: "board-projects",
  },
  {
    id: "board-pipeline",
    title: "Pipeline",
    to: "/settings/board/pipeline",
    searchTerms: ["stages default for projects continuous integration ci fix attempts"],
  },
  // Each project's pipeline, CI and t3o.json live on its own page,
  // reached from the project list.
  {
    id: "board-project-pipelines",
    title: "Project pipelines and CI",
    to: "/settings/board/projects",
    targetId: "board-projects",
    searchTerms: ["t3o.json import export per project stages override ci steps stop on failure"],
  },
  {
    id: "board-default-model",
    title: "Board default model",
    to: "/settings/board/pipeline",
    targetId: "board-pipeline",
  },
  // The distributed board.
  {
    id: "board-workers",
    title: "Workers",
    to: "/settings/board/workers",
    searchTerms: [
      "add worker join code remote machine rename abbreviation remove capacity headroom concurrency board address url",
    ],
  },
  {
    id: "board-default-worker",
    title: "Default worker",
    to: "/settings/board/workers",
    targetId: "board-workers",
  },
  {
    id: "board-project-checkouts",
    title: "Project checkouts",
    to: "/settings/board/workers",
    targetId: "board-workers",
    searchTerms: ["set up clone readiness re-check"],
  },
  {
    id: "board-worktree-at-done",
    title: 'Worktrees at "Done"',
    to: "/settings/board",
    targetId: "board-lifecycle",
    searchTerms: ["reclaim remove keep ignored files disk"],
  },
  {
    id: "board-auto-archive-done",
    title: "Auto-archive Done cards",
    to: "/settings/board",
    targetId: "board-lifecycle",
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

/** Breadcrumb labels for Settings → Board's own pages. */
export function boardSettingsBreadcrumbLabel(pathname: string): string | null {
  if (pathname.startsWith("/settings/board/projects/")) return "Board project";
  return null;
}

type BoardSettingsSearchItemId = (typeof BOARD_SETTINGS_SEARCH_ITEMS)[number]["id"];

/** A board settings row's anchor id and title. The board is English-only, so no lookup by locale. */
export function boardSearchableSetting(id: BoardSettingsSearchItemId): {
  readonly id: string;
  readonly title: string;
} {
  const item = BOARD_SETTINGS_SEARCH_ITEMS.find((entry) => entry.id === id)!;
  return { id: item.id, title: item.title };
}
