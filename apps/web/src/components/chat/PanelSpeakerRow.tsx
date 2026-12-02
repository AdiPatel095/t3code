import type { OrchestrationV2PanelContextReset } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { CheckIcon, SplitIcon, XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { PanelAvatar, panelSeatStyle } from "./PanelAvatar";

type PanelSpeakerTimelineRow = Extract<MessagesTimelineRow, { kind: "panel-speaker" }>;
type PanelDividerTimelineRow = Extract<MessagesTimelineRow, { kind: "panel-divider" }>;

export function usePanelSessionReason() {
  const gt = useGT();
  return (reason: OrchestrationV2PanelContextReset) =>
    reason === "resume_failed"
      ? gt("The earlier session could not be resumed")
      : reason === "session_lost"
        ? gt("The earlier session was lost")
        : gt("Its settings changed");
}

function SeatBar({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("absolute start-0 w-[3px] rounded-full bg-(--panel-seat)", className)}
    />
  );
}

/** The header above a panel turn: who speaks, at what effort, and how the turn went. */
export function PanelSpeakerRow({ row }: { row: PanelSpeakerTimelineRow }) {
  const gt = useGT();
  const resolve = useMessages();
  const sessionReason = usePanelSessionReason();
  const { speaker } = row;
  const codeAgent = speaker.role === "code_agent";
  const name = codeAgent ? gt("Code agent") : speaker.name;
  if (row.conclusion !== undefined) {
    return <PanelConclusionHeader row={row} outcome={row.conclusion} />;
  }
  return (
    <div
      className="relative flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 ps-3 pe-1 pt-3 pb-1"
      style={panelSeatStyle(row.seat)}
    >
      <SeatBar className="top-3 bottom-0" />
      <PanelAvatar participant={speaker} size="sm" />
      <span
        className={cn(
          "min-w-0 truncate text-xs font-medium",
          codeAgent ? "text-foreground" : "text-(--panel-seat)",
        )}
      >
        {name}
      </span>
      {codeAgent ? (
        <span className="min-w-0 truncate text-2xs text-muted-foreground">{speaker.name}</span>
      ) : null}
      {speaker.effort ? (
        <span className="shrink-0 text-2xs text-muted-foreground">· {speaker.effort}</span>
      ) : null}
      {codeAgent && speaker.access === "run" ? (
        <Badge variant="outline" size="sm">
          {gt("run", { $context: "badge, the code agent can run commands" })}
        </Badge>
      ) : null}
      {row.stance === undefined ? null : (
        <Badge variant="outline" size="sm">
          {row.stance === "agree" ? <CheckIcon aria-hidden /> : <XIcon aria-hidden />}
          {row.stance === "agree"
            ? gt("Agrees", { $context: "badge, a panelist's final position" })
            : gt("Disagrees", { $context: "badge, a panelist's final position" })}
        </Badge>
      )}
      {row.contextReset === undefined ? null : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Badge variant="outline" size="sm">
                {gt("New session")}
              </Badge>
            }
          />
          <TooltipPopup>{sessionReason(row.contextReset)}</TooltipPopup>
        </Tooltip>
      )}
      {row.askedBy === undefined ? null : (
        <span className="min-w-0 text-2xs break-words text-muted-foreground">· {row.askedBy}</span>
      )}
      <span className="ms-auto shrink-0 text-2xs tabular-nums text-muted-foreground">
        {row.live
          ? gt("replying…", { $context: "a panel participant is writing its reply" })
          : row.durationMs === undefined
            ? null
            : formatDuration(row.durationMs, resolve)}
      </span>
    </div>
  );
}

/** The top of a conclusion card: the outcome, who wrote it, and whether it is still coming. */
function PanelConclusionHeader({
  row,
  outcome,
}: {
  row: PanelSpeakerTimelineRow;
  outcome: NonNullable<PanelSpeakerTimelineRow["conclusion"]>;
}) {
  const gt = useGT();
  const agreed = outcome.everyone
    ? gt("Everyone agreed")
    : gt("{agreed} of {total} agreed", { agreed: outcome.agreed, total: outcome.total });
  return (
    <div
      className="mt-3 rounded-t-lg border border-b-0 border-border bg-muted/40 px-3 pt-3 pb-1"
      style={panelSeatStyle(row.seat)}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <h3 className="text-sm font-medium">{gt("Conclusion")}</h3>
        <span className="ms-auto flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          {outcome.everyone ? (
            <CheckIcon aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <SplitIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0">
            {outcome.satOut.length === 0
              ? agreed
              : gt("{agreed} · {names} sat out", {
                  agreed,
                  names: outcome.satOut.join(", "),
                })}
          </span>
        </span>
      </div>
      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
        <PanelAvatar participant={row.speaker} size="sm" />
        <span className="min-w-0 truncate">
          {row.live
            ? gt("{name} is writing the conclusion…", { name: row.speaker.name })
            : gt("written by {name}", { name: row.speaker.name })}
        </span>
      </div>
    </div>
  );
}

/** A turn's outcome (passed, out of quota, paused mid-reply…) under its speaker's seat bar. */
export function PanelOutcomeRow({ row }: { row: PanelDividerTimelineRow }) {
  return (
    <div
      className="relative flex min-w-0 flex-wrap items-baseline gap-x-1.5 ps-3 pe-1 pt-0.5 pb-2"
      style={panelSeatStyle(row.outcome?.seat)}
    >
      <SeatBar className="top-0 bottom-2" />
      <span
        className={cn(
          "text-xs",
          row.line.tone === "danger" ? "text-destructive-foreground" : "text-muted-foreground",
        )}
      >
        {row.line.label}
      </span>
      {row.line.detail ? (
        <span className="min-w-0 text-2xs break-words text-muted-foreground">
          {row.line.detail}
        </span>
      ) : null}
    </div>
  );
}
