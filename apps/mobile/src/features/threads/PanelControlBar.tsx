import {
  panelContinueTooltip,
  panelStatus,
  type PanelControlAction,
} from "@t3tools/client-runtime/panel-chat";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type OrchestrationV2PanelState,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Toast } from "../../components/ui/Toast";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ReadOnlyComposerBar } from "./ReadOnlyComposerBar";

export function PanelControlBar(props: {
  readonly threadRef: ScopedThreadRef;
  readonly panel: OrchestrationV2PanelState | undefined;
  readonly archived: boolean;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const stopPanel = useAtomCommand(threadEnvironment.stopPanel, { reportFailure: false });
  const continuePanel = useAtomCommand(threadEnvironment.continuePanel, { reportFailure: false });
  const pausePanel = useAtomCommand(threadEnvironment.pausePanel, { reportFailure: false });
  const resumePanel = useAtomCommand(threadEnvironment.resumePanel, { reportFailure: false });
  const [pending, setPending] = useState<PanelControlAction | null>(null);
  const inFlight = useRef(false);
  const [failure, setFailure] = useState<PanelControlAction | null>(null);
  const { panel, threadRef, archived, canOperate } = props;
  const status = panel && panelStatus(panel, panel.participants, pending, resolve);
  const busy = status?.busy ?? pending;
  // A phone bar fits two buttons: "Pause now" stays a web control.
  const actions = status?.actions.filter((action) => action !== "pauseNow") ?? [];

  async function runAction(action: PanelControlAction) {
    if (
      busy !== null ||
      archived ||
      inFlight.current ||
      !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    const input = { threadId: threadRef.threadId };
    inFlight.current = true;
    setPending(action);
    setFailure(null);
    const result = await (
      action === "stop"
        ? stopPanel({ environmentId: threadRef.environmentId, input })
        : action === "continue"
          ? continuePanel({ environmentId: threadRef.environmentId, input })
          : action === "resume"
            ? resumePanel({ environmentId: threadRef.environmentId, input })
            : pausePanel({ environmentId: threadRef.environmentId, input })
    ).finally(() => {
      inFlight.current = false;
      setPending(null);
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) setFailure(action);
  }

  function labelFor(action: PanelControlAction) {
    switch (action) {
      case "pause":
      case "pauseNow":
        return gt("Pause", { $context: "button, pauses the panel discussion" });
      case "resume":
        return gt("Resume", { $context: "button, resumes the panel discussion" });
      case "stop":
        return gt("Stop", { $context: "button, stops the panel discussion" });
      case "continue":
        return gt("Continue", { $context: "button, continues the panel discussion" });
    }
  }

  return (
    <View className="gap-2">
      {failure === null ? null : (
        <Toast
          message={
            failure === "stop"
              ? gt("Could not stop the panel chat")
              : failure === "continue"
                ? gt("Could not continue the panel chat")
                : failure === "resume"
                  ? gt("Could not resume the panel chat")
                  : gt("Could not pause the panel chat")
          }
          tone="danger"
          onDismiss={() => setFailure(null)}
        />
      )}
      <ReadOnlyComposerBar>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-bold text-sm text-foreground">
            <T>Panel chat</T>
          </Text>
          {status ? (
            <Text
              accessibilityLiveRegion="polite"
              className={
                status.tone === "error"
                  ? "text-xs text-danger-foreground"
                  : "text-xs text-foreground-secondary"
              }
            >
              {status.text}
            </Text>
          ) : null}
        </View>
        {actions.map((action) => (
          <Button
            key={action}
            label={labelFor(action)}
            accessibilityHint={
              !canOperate
                ? gt("You don't have permission to run agents in this environment.")
                : action === "continue" && !archived && panel
                  ? panelContinueTooltip(panel, resolve)
                  : undefined
            }
            tone={action === "stop" ? "danger" : "secondary"}
            icon={action === "stop" ? "stop.fill" : undefined}
            size="compact"
            disabled={!canOperate || archived || busy !== null}
            loading={busy === action}
            onPress={() => void runAction(action)}
          />
        ))}
      </ReadOnlyComposerBar>
    </View>
  );
}
