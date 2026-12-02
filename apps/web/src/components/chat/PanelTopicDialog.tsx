import {
  AuthOrchestrationOperateScope,
  type OrchestrationV2PanelState,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { PANEL_TEXT_MAX_CHARS } from "@t3tools/shared/panelChat";
import { useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { newMessageId } from "../../lib/utils";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { PANEL_SETUP_REASONS } from "./PanelSetupDialog.logic";

/** Shows the panel's topic and replaces it in place: the same panel reads the new one. */
export function PanelTopicDialog({
  panel,
  threadRef,
  topic,
  canOperate,
  archived,
  onClose,
}: {
  panel: OrchestrationV2PanelState;
  threadRef: ScopedThreadRef;
  topic: string;
  canOperate: boolean;
  archived: boolean;
  onClose: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const errorId = useId();
  const update = useAtomCommand(threadEnvironment.updatePanelTopic, { reportFailure: false });
  const [open, setOpen] = useState(true);
  const [text, setText] = useState(topic);
  const [pending, setPending] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const readOnly = !canOperate || archived;
  const trimmed = text.trim();
  const inputError =
    trimmed.length === 0
      ? resolve(PANEL_SETUP_REASONS.emptyTopic)
      : trimmed.length > PANEL_TEXT_MAX_CHARS
        ? resolve(PANEL_SETUP_REASONS.longTopic)
        : null;
  const error = readOnly ? null : (inputError ?? serverError);
  const canReplace = !readOnly && !pending && inputError === null && trimmed !== topic.trim();
  const paused = panel.status === "idle" && panel.idleReason === "paused";
  const hint =
    panel.status === "running"
      ? gt("The panel reads it on its next turns.")
      : paused
        ? gt("The panel reads it when it resumes.")
        : gt(
            "Starts {rounds, plural, one {{rounds} round} other {{rounds} rounds}} on the new topic.",
            { rounds: panel.rounds },
          );

  function close() {
    if (!pending) setOpen(false);
  }

  async function replace() {
    const { environmentId, threadId } = threadRef;
    if (!canReplace || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    setPending(true);
    setServerError(null);
    const result = await update({
      environmentId,
      input: { threadId, messageId: newMessageId(), text: trimmed },
    });
    setPending(false);
    if (result._tag === "Success") {
      setOpen(false);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setServerError(
      failure instanceof Error && failure.message
        ? failure.message
        : gt("Could not replace the topic."),
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (next) return;
        if (pending) details.cancel();
        else close();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup bottomStickOnMobile={false} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{gt("Topic", { $context: "title of the panel topic dialog" })}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="[&_[data-slot=textarea]]:max-h-[calc(16lh+var(--spacing)*3-2px)]">
            <Textarea
              rows={8}
              value={text}
              readOnly={readOnly}
              disabled={pending}
              aria-label={gt("Topic", { $context: "title of the panel topic dialog" })}
              aria-invalid={error !== null || undefined}
              aria-describedby={error === null ? undefined : errorId}
              onChange={(event) => {
                setText(event.target.value);
                setServerError(null);
              }}
            />
          </div>
          {error === null ? null : (
            <p id={errorId} className="text-xs text-destructive">
              {error}
            </p>
          )}
          {readOnly ? null : <p className="text-2xs text-muted-foreground">{hint}</p>}
        </DialogPanel>
        <DialogFooter className="items-center">
          <span className="me-auto text-2xs text-muted-foreground tabular-nums">
            {gt("Rounds: {rounds}", { rounds: panel.rounds })}
          </span>
          {readOnly ? (
            <Button variant="ghost" onClick={close}>
              {gt("Close")}
            </Button>
          ) : (
            <>
              <Button variant="ghost" disabled={pending} onClick={close}>
                {gt("Cancel")}
              </Button>
              <Button disabled={!canReplace} onClick={() => void replace()}>
                {pending ? (
                  <>
                    <Spinner aria-hidden size="xs" />
                    {gt("Replacing…")}
                  </>
                ) : (
                  gt("Replace topic")
                )}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
