import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts";
import { Fragment, memo, type ReactNode } from "react";
import { ChevronDownIcon, EllipsisIcon } from "lucide-react";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { m as resolveMessage } from "../../i18n/messages";
import type { ButtonVariant } from "../ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator as MenuDivider,
  MenuTrigger,
} from "../ui/menu";
import { BoardButton } from "../../board/ui/BoardButton";

/**
 * A board model row's settings menu: traits, interaction mode and access level.
 * Shares only `runtimeModeConfig` with the composer's menu. Every section is
 * optional; with none left the menu renders nothing.
 */
export const BoardModelControlsMenu = memo(function BoardModelControlsMenu(props: {
  interactionMode?: ProviderInteractionMode;
  runtimeMode?: RuntimeMode;
  showInteractionModeToggle?: boolean;
  traitsMenuContent?: ReactNode;
  onToggleInteractionMode?: () => void;
  onRuntimeModeChange?: (mode: RuntimeMode) => void;
  /** Trigger contents; the bare ellipsis when omitted. */
  triggerLabel?: ReactNode;
  triggerVariant?: ButtonVariant;
  ariaLabel?: string;
  align?: "start" | "end";
}) {
  const showMode = props.showInteractionModeToggle === true && props.interactionMode !== undefined;
  const showAccess = props.runtimeMode !== undefined;
  const sections: Array<{ key: string; node: ReactNode }> = [];
  if (props.traitsMenuContent) {
    sections.push({ key: "traits", node: props.traitsMenuContent });
  }
  if (showMode) {
    sections.push({
      key: "mode",
      node: (
        <>
          <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">Mode</div>
          <MenuRadioGroup
            value={props.interactionMode}
            onValueChange={(value) => {
              if (!value || value === props.interactionMode) return;
              props.onToggleInteractionMode?.();
            }}
          >
            <MenuRadioItem value="default">Chat</MenuRadioItem>
            <MenuRadioItem value="plan">Plan</MenuRadioItem>
          </MenuRadioGroup>
        </>
      ),
    });
  }
  if (showAccess) {
    sections.push({
      key: "access",
      node: (
        <>
          <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">Access</div>
          <MenuRadioGroup
            value={props.runtimeMode}
            onValueChange={(value) => {
              if (!value || value === props.runtimeMode) return;
              props.onRuntimeModeChange?.(value as RuntimeMode);
            }}
          >
            {runtimeModeOptions.map((mode) => (
              <MenuRadioItem key={mode} value={mode}>
                {resolveMessage(runtimeModeConfig[mode].label)}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </>
      ),
    });
  }
  if (sections.length === 0) {
    return null;
  }

  return (
    <Menu>
      <MenuTrigger
        render={
          <BoardButton
            size="sm"
            variant={props.triggerVariant ?? "ghost"}
            look={props.triggerLabel === undefined ? "model-menu-icon" : "model-menu-label"}
            aria-label={props.ariaLabel ?? "Model settings"}
          />
        }
      >
        {props.triggerLabel === undefined ? (
          <EllipsisIcon aria-hidden="true" className="size-4" />
        ) : (
          <>
            {props.triggerLabel}
            <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-60" />
          </>
        )}
      </MenuTrigger>
      <MenuPopup align={props.align ?? "start"}>
        {sections.map((section, index) => (
          <Fragment key={section.key}>
            {index > 0 ? <MenuDivider /> : null}
            {section.node}
          </Fragment>
        ))}
      </MenuPopup>
    </Menu>
  );
});
