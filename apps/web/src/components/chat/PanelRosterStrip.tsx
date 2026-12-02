import type {
  OrchestrationV2PanelBenchReason,
  OrchestrationV2PanelState,
  OrchestrationV2Run,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { panelRoster, type PanelRosterChip } from "@t3tools/client-runtime/panel-chat";
import { useGT } from "gt-react";
import { CheckIcon, MinusIcon, TriangleAlertIcon } from "lucide-react";
import { Fragment, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { PanelAvatar, panelSeatStyle } from "./PanelAvatar";
import { usePanelSessionReason } from "./PanelSpeakerRow";
import { PanelTopicDialog } from "./PanelTopicDialog";

function useBenchReason() {
  const gt = useGT();
  return (reason: OrchestrationV2PanelBenchReason) =>
    reason === "limited"
      ? gt("out of quota")
      : reason === "unavailable"
        ? gt("unavailable", { $context: "panel participant state" })
        : reason === "timed_out"
          ? gt("timed out", { $context: "panel participant state" })
          : gt("failed", { $context: "panel participant state" });
}

function useChipLabels() {
  const gt = useGT();
  const benchReason = useBenchReason();
  return {
    name: (chip: PanelRosterChip) =>
      chip.participant.role === "code_agent" ? gt("Code agent") : chip.participant.name,
    activity: (chip: PanelRosterChip) =>
      chip.activity === "running"
        ? gt("running", { $context: "the code agent is running commands" })
        : chip.activity === "looking_up"
          ? gt("looking it up")
          : gt("replying", { $context: "a panel participant is writing its reply" }),
    state: (chip: PanelRosterChip): string => {
      switch (chip.state) {
        case "speaking":
          return chip.activity === "running"
            ? gt("running", { $context: "the code agent is running commands" })
            : chip.activity === "looking_up"
              ? gt("looking it up")
              : gt("replying", { $context: "a panel participant is writing its reply" });
        case "next":
          return gt("next", { $context: "panel participant state, speaks next" });
        case "replied":
          return gt("replied this round");
        case "passed":
          return gt("passed this round");
        case "benched":
          return chip.bench === undefined
            ? gt("sitting out")
            : gt("sitting out: {reason}", { reason: benchReason(chip.bench.reason) });
        case "waiting":
          return gt("waiting", { $context: "panel participant state" });
      }
    },
  };
}

function RosterChip({ chip }: { chip: PanelRosterChip }) {
  const gt = useGT();
  const labels = useChipLabels();
  const benchReason = useBenchReason();
  const sessionReason = usePanelSessionReason();
  const { participant } = chip;
  const name = labels.name(chip);
  const effort = participant.effort;
  const ariaLabel = [
    name,
    effort ? gt("{effort} effort", { effort }) : null,
    labels.state(chip),
    chip.writesConclusion ? gt("writes the conclusion") : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <div role="listitem" className="shrink-0">
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={ariaLabel}
              style={panelSeatStyle(chip.seat)}
              className={cn(
                "inline-flex h-7 max-w-56 items-center gap-1.5 rounded-full px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                chip.state === "speaking" ? "bg-muted" : "hover:bg-accent",
                chip.state === "next" && "ring-1 ring-(--panel-seat) ring-inset",
                chip.state === "benched" && "opacity-50",
              )}
            />
          }
        >
          <span className="relative shrink-0">
            <PanelAvatar participant={participant} />
            {chip.writesConclusion ? (
              <span
                aria-hidden
                className="absolute -top-0.5 -end-0.5 size-1.5 rounded-full bg-(--panel-seat)"
              />
            ) : null}
          </span>
          <span
            className={cn(
              "hidden min-w-0 truncate font-medium @min-[360px]:inline",
              participant.role === "code_agent" ? "text-foreground" : "text-(--panel-seat)",
            )}
          >
            {participant.role === "code_agent" && participant.access === "run"
              ? gt("Code · run")
              : name}
          </span>
          {effort ? (
            <span className="hidden shrink-0 text-2xs text-muted-foreground @min-[520px]:inline">
              {effort}
            </span>
          ) : null}
          {chip.state === "speaking" ? (
            <span
              aria-hidden
              className="hidden shrink-0 text-2xs text-muted-foreground @min-[360px]:inline"
            >
              {labels.activity(chip)}
            </span>
          ) : null}
          {chip.state === "replied" ? (
            <CheckIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          ) : chip.state === "passed" ? (
            <MinusIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          ) : chip.state === "benched" ? (
            <>
              <TriangleAlertIcon
                aria-hidden
                className="size-3 shrink-0 text-destructive-foreground"
              />
              {chip.bench === undefined ? null : (
                <span
                  aria-hidden
                  className="hidden shrink-0 text-2xs text-destructive-foreground @min-[520px]:inline"
                >
                  {benchReason(chip.bench.reason)}
                </span>
              )}
            </>
          ) : null}
        </PopoverTrigger>
        <PopoverPopup side="bottom" align="start" className="w-72 max-w-[calc(100vw-1rem)]">
          <div className="flex flex-col gap-1.5 text-xs" style={panelSeatStyle(chip.seat)}>
            <div className="flex min-w-0 items-center gap-2">
              <PanelAvatar participant={participant} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
              <span className="shrink-0 text-2xs text-muted-foreground">@{participant.handle}</span>
            </div>
            <p className="break-words text-muted-foreground">
              {[participant.modelSelection.instanceId, participant.name, effort]
                .filter((part) => part !== undefined)
                .join(" · ")}
            </p>
            {chip.session === undefined ? null : chip.session.kind === "same" ? (
              <p>
                {gt("Same session, {count, plural, one {{count} turn} other {{count} turns}}", {
                  count: chip.session.turns,
                })}
              </p>
            ) : (
              <div>
                <p>
                  {chip.session.round > 0
                    ? gt("New session since round {round}", { round: chip.session.round })
                    : gt("New session")}
                </p>
                <p className="text-muted-foreground">{sessionReason(chip.session.reason)}</p>
              </div>
            )}
            {participant.role === "code_agent" ? (
              <p className="text-muted-foreground">
                {participant.access === "run"
                  ? gt("Can run commands. Project files stay read-only.")
                  : gt("Reads this project's code when asked")}
              </p>
            ) : null}
            {chip.writesConclusion ? (
              <p className="text-muted-foreground">{gt("Writes the conclusion")}</p>
            ) : null}
            {chip.bench === undefined ? null : (
              <div className="text-destructive-foreground">
                <p>{gt("Sitting out: {reason}", { reason: benchReason(chip.bench.reason) })}</p>
                {chip.bench.detail ? (
                  <p className="break-words text-muted-foreground">{chip.bench.detail}</p>
                ) : null}
                <p className="text-muted-foreground">{gt("Tried again on the next run")}</p>
              </div>
            )}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

/** One row under the panel's header: every participant's live state, and the topic. */
export function PanelRosterStrip({
  panel,
  runs,
  threadRef,
  topic,
  canOperate,
  archived,
}: {
  panel: OrchestrationV2PanelState;
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "panelTurn">>;
  threadRef: ScopedThreadRef;
  topic: string;
  canOperate: boolean;
  archived: boolean;
}) {
  const gt = useGT();
  const [topicOpen, setTopicOpen] = useState(false);
  const chips = panelRoster(panel, runs);
  return (
    <div className="@container flex shrink-0 items-center gap-1.5 border-b border-border px-2 py-1.5">
      <div
        role="list"
        aria-label={gt("Participants")}
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]"
      >
        {chips.map((chip, index) => (
          <Fragment key={chip.participant.id}>
            {chip.participant.role === "code_agent" && index > 0 ? (
              <span aria-hidden className="h-4 w-px shrink-0 bg-border" />
            ) : null}
            <RosterChip chip={chip} />
          </Fragment>
        ))}
      </div>
      <Button variant="ghost" size="xs" onClick={() => setTopicOpen(true)}>
        {gt("Topic", { $context: "button, opens the panel's topic" })}
      </Button>
      {topicOpen ? (
        <PanelTopicDialog
          panel={panel}
          threadRef={threadRef}
          topic={topic}
          canOperate={canOperate}
          archived={archived}
          onClose={() => setTopicOpen(false)}
        />
      ) : null}
    </div>
  );
}
