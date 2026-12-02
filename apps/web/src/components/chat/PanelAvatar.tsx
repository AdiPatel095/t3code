import type { OrchestrationV2PanelParticipant } from "@t3tools/contracts";
import { FileSearchIcon, SquareTerminalIcon } from "lucide-react";
import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

/** The colour of a panelist's seat (1 to 5); the code agent has none and stays muted. */
export function panelSeatStyle(seat: number | undefined): CSSProperties {
  return {
    "--panel-seat": seat === undefined ? "var(--muted-foreground)" : `var(--panel-speaker-${seat})`,
  } as CSSProperties;
}

/** A panelist's provider logo inside a ring in its seat colour; the code agent gets a square. */
export function PanelAvatar({
  participant,
  size = "md",
  className,
}: {
  participant: OrchestrationV2PanelParticipant;
  size?: "sm" | "md";
  className?: string;
}) {
  const box = size === "sm" ? "size-4" : "size-5";
  const icon = size === "sm" ? "size-2.5" : "size-3";
  if (participant.role === "code_agent") {
    const Icon = participant.access === "run" ? SquareTerminalIcon : FileSearchIcon;
    return (
      <span
        aria-hidden
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-sm border border-border bg-background text-muted-foreground",
          box,
          className,
        )}
      >
        <Icon className={icon} />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full bg-background ring-2 ring-(--panel-seat)",
        box,
        className,
      )}
    >
      <ProviderInstanceIcon
        driverKind={participant.driver}
        displayName={participant.name}
        size="compact"
        className={icon}
        iconClassName={icon}
      />
    </span>
  );
}
