import {
  AuthOrchestrationOperateScope,
  type OrchestrationV2PanelState,
  type OrchestrationV2Run,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  panelContinueTooltip,
  panelStatus,
  type PanelControlAction,
} from "@t3tools/client-runtime/panel-chat";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react";
import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useRef, useState } from "react";

import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerBanner } from "./ComposerBanner";

export function usePanelControl() {
  const gt = useGT();
  const stopPanel = useAtomCommand(threadEnvironment.stopPanel, { reportFailure: false });
  const continuePanel = useAtomCommand(threadEnvironment.continuePanel, { reportFailure: false });
  const pausePanel = useAtomCommand(threadEnvironment.pausePanel, { reportFailure: false });
  const resumePanel = useAtomCommand(threadEnvironment.resumePanel, { reportFailure: false });
  const inFlight = useRef(false);
  const [pending, setPending] = useState<{
    threadRef: ScopedThreadRef;
    action: PanelControlAction;
  } | null>(null);

  async function onAction(threadRef: ScopedThreadRef, action: PanelControlAction) {
    const { environmentId, threadId } = threadRef;
    if (inFlight.current || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    inFlight.current = true;
    setPending({ threadRef, action });
    const result =
      action === "stop"
        ? await stopPanel({ environmentId, input: { threadId } })
        : action === "continue"
          ? await continuePanel({ environmentId, input: { threadId } })
          : action === "resume"
            ? await resumePanel({ environmentId, input: { threadId } })
            : await pausePanel({
                environmentId,
                input: { threadId, ...(action === "pauseNow" ? { now: true } : {}) },
              });
    inFlight.current = false;
    setPending(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title:
          action === "stop"
            ? gt("Could not stop the panel chat")
            : action === "continue"
              ? gt("Could not continue the panel chat")
              : action === "resume"
                ? gt("Could not resume the panel chat")
                : gt("Could not pause the panel chat"),
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
  }

  return { pending, onAction };
}

export function PanelStatusBar({
  panel,
  runs,
  unseenPosts,
  canOperate,
  archived,
  pending,
  onAction,
}: {
  panel: OrchestrationV2PanelState;
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "panelTurn">>;
  unseenPosts: number;
  canOperate: boolean;
  archived: boolean;
  pending: PanelControlAction | null;
  onAction: (action: PanelControlAction) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const status = panelStatus(panel, panel.participants, pending, messages, { runs, unseenPosts });
  const busy = status.busy ?? pending;
  const locked = !canOperate || archived || busy !== null;
  const { name, round } = status.vars;
  const paused = status.key === "paused";

  function tooltipFor(action: PanelControlAction): string | null {
    if (!canOperate) return gt("You don't have permission to run agents in this environment.");
    if (archived) return null;
    switch (action) {
      case "pause":
        return gt("Pauses after this reply.");
      case "pauseNow":
        return name
          ? gt("Stops {name} now. They go again when you resume.", { name })
          : gt("Stops the current speaker now. They go again when you resume.");
      case "resume":
        return !paused
          ? gt("Keeps going without pausing.")
          : name && typeof round === "number" && round > 0
            ? gt("Continues round {round} with {name}.", { round, name })
            : gt("Continues where the panel paused.");
      case "stop":
        return gt("Ends this run. The rounds left are dropped.");
      case "continue":
        return panelContinueTooltip(panel, messages);
    }
  }

  function labelFor(action: PanelControlAction): string {
    switch (action) {
      case "pause":
        return gt("Pause", { $context: "button, pauses the panel discussion" });
      case "pauseNow":
        return gt("Pause now", { $context: "button, stops the current speaker and pauses" });
      case "resume":
        return gt("Resume", { $context: "button, resumes the panel discussion" });
      case "stop":
        return gt("Stop", { $context: "button, stops the panel discussion" });
      case "continue":
        return gt("Continue", { $context: "button, continues the panel discussion" });
    }
  }

  function iconFor(action: PanelControlAction) {
    if (busy === action) return <Spinner aria-hidden="true" />;
    switch (action) {
      case "pause":
      case "pauseNow":
        return <PauseIcon />;
      case "resume":
        return <PlayIcon />;
      case "stop":
        return <SquareIcon className="size-3 fill-current" />;
      case "continue":
        return null;
    }
  }

  return (
    <ComposerBanner.Root variant={status.tone} density="default" detached>
      <ComposerBanner.Row
        layout="wrap-actions"
        className="px-2 @max-[360px]:flex-col @max-[360px]:items-stretch"
      >
        <ComposerBanner.Content role="status" aria-live="polite" className="whitespace-normal">
          {status.text}
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          {status.actions.map((action) => {
            const tooltip = tooltipFor(action);
            const button = (
              <Button
                key={action}
                variant={
                  action === "stop"
                    ? "ghost-destructive"
                    : action === "resume" && paused
                      ? "default"
                      : "ghost"
                }
                size="xs"
                disabled={tooltip === null && locked}
                aria-disabled={locked || undefined}
                onClick={() => {
                  if (!locked) onAction(action);
                }}
              >
                {iconFor(action)}
                {labelFor(action)}
              </Button>
            );
            return tooltip ? (
              <Tooltip key={action}>
                <TooltipTrigger render={button} />
                <TooltipPopup>{tooltip}</TooltipPopup>
              </Tooltip>
            ) : (
              button
            );
          })}
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
    </ComposerBanner.Root>
  );
}
