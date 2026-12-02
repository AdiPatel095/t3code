import {
  isDelegatedAppThread,
  type MessageId,
  type OrchestrationV2Command,
  type OrchestratorMcpPanelInput,
  OrchestratorMcpFailure,
  type OrchestratorMcpPanelResult,
  type ThreadId,
} from "@t3tools/contracts";
import {
  PANEL_CODE_HANDLE,
  PANEL_DEFAULT_ROUNDS,
  PANEL_MIN_ROUNDS,
} from "@t3tools/shared/panelChat";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import {
  panelBenched,
  panelPausedBy,
  panelWaitState,
} from "../orchestration-v2/panel/PanelResult.ts";
import * as PanelChatService from "../orchestration-v2/panel/PanelChatService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { assertSameLink } from "./linkOrigin.ts";
import { type McpInvocationScope, threadLinkFor } from "./McpInvocationContext.ts";
import type * as McpToolAccess from "./McpToolAccess.ts";
import {
  stableCommandId,
  stableOperationMessageId,
  stableThreadId,
} from "./OrchestratorMcpService.ts";
import { dispatchFailure, threadNotFound, unavailable } from "./threadAccess.ts";

const PARENT_UNAVAILABLE = "Panel chats start after the first message.";
const PANEL_COMMANDS = new Set([
  "panel.open",
  "panel.post",
  "panel.continue",
  "panel.pause",
  "panel.resume",
  "panel.topic.update",
]);
const RUN_ACCESS_NEEDS_FULL_ACCESS =
  "Run access needs a person, or a calling thread in Full access. Start without codeAccess, or ask the user to turn it on.";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const parentNotEligible = (threadId: ThreadId) =>
  invalid(
    `Thread ${threadId} cannot hold a panel chat. Use an unarchived top-level thread that has a message.`,
  );

export class PanelMcpService extends Context.Service<
  PanelMcpService,
  {
    readonly run: (
      scope: McpInvocationScope,
      input: Omit<OrchestratorMcpPanelInput, "environmentId">,
      started: McpToolAccess.StartedModes | undefined,
    ) => Effect.Effect<OrchestratorMcpPanelResult, OrchestratorMcpFailure>;
  }
>()("t3/mcp/PanelMcpService") {}

const make = Effect.gen(function* () {
  const panels = yield* PanelChatService.PanelChatService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;

  const requestKey = (clientRequestId: string | undefined): Effect.Effect<string> =>
    clientRequestId === undefined ? random.uuidV4() : Effect.succeed(clientRequestId);

  const shellOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));

  const callerShell = (scope: McpInvocationScope) =>
    scope.thread === undefined
      ? Effect.undefined
      : shellOf(scope.thread.threadId).pipe(Effect.map((shell) => shell ?? undefined));

  const senderFields = (scope: McpInvocationScope) =>
    scope.thread !== undefined
      ? { senderThreadId: scope.thread.threadId }
      : scope.client?.senderThread !== undefined
        ? { linkedSender: scope.client.senderThread }
        : {};

  const mapPanelError = (
    error: PanelChatService.PanelChatError | Orchestrator.OrchestratorV2Error,
  ): OrchestratorMcpFailure => {
    if (error._tag === "PanelChatError") {
      const prefix =
        error.participant === undefined
          ? ""
          : error.participant.role === "code_agent"
            ? "codeAgent: "
            : `panelists[${error.participant.index}]: `;
      return invalid(`${prefix}${error.message}`);
    }
    if (
      (error._tag === "OrchestratorDispatchError" ||
        error._tag === "OrchestratorCommandRejectedError") &&
      typeof error.cause === "string" &&
      error.cause.length > 0 &&
      PANEL_COMMANDS.has(error.commandType)
    ) {
      return invalid(error.cause);
    }
    return dispatchFailure(error);
  };

  /** The panel's current state, with who paused it and who sits out. */
  const currentState = Effect.fn("PanelMcpService.currentState")(function* (threadId: ThreadId) {
    const { thread } = yield* threads
      .getThreadRecords(threadId, [])
      .pipe(Effect.mapError(unavailable));
    if (thread.panel === undefined) return { state: "interrupted" as const };
    const pausedBy = panelPausedBy(thread.panel);
    const benched = panelBenched(thread.panel);
    return {
      state: panelWaitState(thread.panel),
      ...(pausedBy === undefined ? {} : { pausedBy }),
      ...(benched.length === 0 ? {} : { benched }),
    };
  });

  const loadPanel = Effect.fn("PanelMcpService.loadPanel")(function* (
    scope: McpInvocationScope,
    threadId: ThreadId,
  ) {
    const shell = yield* shellOf(threadId);
    if (shell === null || shell.deletedAt !== null) {
      return yield* threadNotFound(threads, scope, threadId, "The thread was not found.");
    }
    if (shell.panel === undefined) return yield* invalid(`Thread ${threadId} is not a panel chat.`);
    return shell;
  });

  const start = Effect.fn("PanelMcpService.start")(function* (
    scope: McpInvocationScope,
    input: Omit<OrchestratorMcpPanelInput, "environmentId">,
    started: McpToolAccess.StartedModes | undefined,
  ) {
    const topic = input.topic ?? undefined;
    const panelists = input.panelists ?? undefined;
    if (topic === undefined || panelists === undefined) {
      return yield* invalid("start needs `topic` and `panelists`.");
    }
    if (started?.interactionMode === "plan") {
      return yield* new OrchestratorMcpFailure({
        code: "interaction_mode_escalation_denied",
        message: "Panel chats run in default interaction mode, above this caller's plan mode.",
      });
    }
    const parentThreadId = input.parentThreadId ?? scope.thread?.threadId;
    if (parentThreadId === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "target_required",
        message: "Pass parentThreadId: this MCP client is not running inside a T3 thread.",
      });
    }
    const parent = yield* shellOf(parentThreadId);
    if (parent === null || parent.deletedAt !== null) {
      return yield* threadNotFound(threads, scope, parentThreadId, "The thread was not found.");
    }
    if (input.parentThreadId != null && parentThreadId !== scope.thread?.threadId) {
      yield* assertSameLink({ scope, caller: yield* callerShell(scope) }, parent);
    }
    if (
      parent.archivedAt !== null ||
      parent.panel !== undefined ||
      parent.lineage.sideChat === true ||
      isDelegatedAppThread(parent)
    ) {
      return yield* parentNotEligible(parentThreadId);
    }
    const rounds = input.rounds ?? PANEL_DEFAULT_ROUNDS;
    if (rounds < PANEL_MIN_ROUNDS) return yield* invalid("Choose between 1 and 5 rounds.");
    const codeAccess = input.codeAccess ?? undefined;
    if (codeAccess !== undefined && input.codeAgent == null) {
      return yield* invalid("codeAccess needs `codeAgent`.");
    }
    if (codeAccess === "run" && started?.runtimeMode !== "full-access") {
      return yield* new OrchestratorMcpFailure({
        code: "runtime_mode_escalation_denied",
        message: RUN_ACCESS_NEEDS_FULL_ACCESS,
      });
    }

    const key = yield* requestKey(input.clientRequestId);
    const threadId = stableThreadId({ scope, requestKey: `panel-start:${key}`, index: 0 });
    const participants = [
      ...panelists.map((participant) => ({ role: "panelist" as const, participant })),
      ...(input.codeAgent == null
        ? []
        : [{ role: "code_agent" as const, participant: input.codeAgent }]),
    ].map(({ role, participant }) => ({
      role,
      modelSelection: {
        instanceId: participant.providerInstanceId,
        model: participant.model,
        ...(participant.options === undefined ? {} : { options: participant.options }),
      },
      ...(role === "code_agent" && codeAccess === "run" ? { access: "run" as const } : {}),
    }));
    const command = {
      type: "panel.create",
      commandId: stableCommandId({ scope, requestKey: key, operation: "panel-start" }),
      parentThreadId,
      threadId,
      participants,
      rounds,
      topicMessageId: stableOperationMessageId({
        scope,
        requestKey: key,
        operation: "panel-start",
      }),
      topic,
      createdBy: "agent",
      creationSource: "mcp",
      ...senderFields(scope),
      ...(started?.linkOrigin === undefined ? {} : { linkOrigin: started.linkOrigin }),
    } as const satisfies Extract<OrchestrationV2Command, { type: "panel.create" }>;
    const result = yield* panels
      .create(command)
      .pipe(
        Effect.mapError((error) =>
          error._tag === "PanelChatError" && error.message === PARENT_UNAVAILABLE
            ? parentNotEligible(parentThreadId)
            : mapPanelError(error),
        ),
      );
    const { thread } = yield* threads
      .getThreadRecords(threadId, [])
      .pipe(Effect.mapError(unavailable));
    const roster = thread.panel?.participants ?? [];
    const handles = [
      ...roster.filter((participant) => participant.role === "panelist"),
      ...roster.filter((participant) => participant.role === "code_agent"),
    ].map((participant) =>
      participant.role === "code_agent" ? `@${PANEL_CODE_HANDLE}` : `@${participant.handle}`,
    );
    const codeAgent = roster.find((participant) => participant.role === "code_agent");
    return {
      threadId,
      link: threadLinkFor(scope, threadId, thread.title),
      state:
        result.replayed === true && thread.panel !== undefined
          ? panelWaitState(thread.panel)
          : "running",
      handles,
      ...(codeAgent === undefined ? {} : { codeAccess: codeAgent.access ?? "read" }),
    } satisfies OrchestratorMcpPanelResult;
  });

  const OPERATIONS = {
    post: "panel-post",
    continue: "panel-continue",
    pause: "panel-pause",
    resume: "panel-resume",
    update_topic: "panel-topic",
  } as const;

  const control = Effect.fn("PanelMcpService.control")(function* (
    scope: McpInvocationScope,
    input: Omit<OrchestratorMcpPanelInput, "environmentId"> & {
      readonly action: Exclude<OrchestratorMcpPanelInput["action"], "start">;
    },
  ) {
    const { action } = input;
    const threadId = input.threadId ?? undefined;
    const message = input.message ?? undefined;
    const topic = input.topic ?? undefined;
    if (action === "post" && (threadId === undefined || message === undefined)) {
      return yield* invalid("post needs `threadId` and `message`.");
    }
    if (action === "update_topic" && (threadId === undefined || topic === undefined)) {
      return yield* invalid("update_topic needs `threadId` and `topic`.");
    }
    if (threadId === undefined) return yield* invalid(`${action} needs \`threadId\`.`);
    const panel = yield* loadPanel(scope, threadId);
    const key = yield* requestKey(input.clientRequestId);
    const operation = OPERATIONS[action];
    const commandId = stableCommandId({ scope, requestKey: key, operation });
    const attribution = { createdBy: "agent" as const, ...senderFields(scope) };
    const messageId = () =>
      stableOperationMessageId({ scope, requestKey: key, operation }) satisfies MessageId;
    const dispatch = (() => {
      switch (action) {
        case "post":
          return panels.post({
            type: "panel.post",
            commandId,
            threadId,
            messageId: messageId(),
            text: message!,
            ...attribution,
          });
        case "continue":
          return panels.continue({ type: "panel.continue", commandId, threadId, ...attribution });
        case "pause":
          return panels.pause({
            type: "panel.pause",
            commandId,
            threadId,
            ...(input.now === true ? { now: true } : {}),
            ...attribution,
          });
        case "resume":
          return panels.resume({ type: "panel.resume", commandId, threadId, ...attribution });
        case "update_topic":
          return panels.updateTopic({
            type: "panel.topic.update",
            commandId,
            threadId,
            messageId: messageId(),
            text: topic!,
            ...attribution,
          });
      }
    })();
    yield* dispatch.pipe(Effect.mapError(mapPanelError));
    // What the panel does now: a post to a paused panel waits, a pause may still be pausing.
    return {
      threadId,
      link: threadLinkFor(scope, threadId, panel.title),
      ...(yield* currentState(threadId)),
    } satisfies OrchestratorMcpPanelResult;
  });

  return PanelMcpService.of({
    run: Effect.fn("PanelMcpService.run")(function* (scope, input, started) {
      const { action } = input;
      return action === "start"
        ? yield* start(scope, input, started)
        : yield* control(scope, { ...input, action });
    }),
  });
});

export const layer = Layer.effect(PanelMcpService, make);
