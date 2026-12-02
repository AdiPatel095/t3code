import {
  CommandId,
  EnvironmentId,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadShell,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as PanelChatService from "../orchestration-v2/panel/PanelChatService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as PanelMcpService from "./PanelMcpService.ts";

const environmentId = EnvironmentId.make("environment:panel-mcp");
const callerId = ThreadId.make("thread:caller");
const panelId = ThreadId.make("thread:panel");
const codex = ProviderInstanceId.make("codex");

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "provider-session-panel-mcp",
  thread: { threadId: callerId, providerSessionId: "session", providerInstanceId: codex },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const shell = (id: ThreadId, patch: Record<string, unknown> = {}) =>
  ({
    id,
    title: id === panelId ? "Queue design" : "Caller",
    deletedAt: null,
    archivedAt: null,
    lineage: { relationshipToParent: null },
    delegatedFrom: null,
    ...patch,
  }) as unknown as OrchestrationV2ThreadShell;

const panelState = {
  status: "running",
  idleReason: null,
  current: null,
  participants: [
    { id: "p1", role: "panelist", handle: "gpt", name: "GPT" },
    { id: "p2", role: "panelist", handle: "opus", name: "Opus" },
    { id: "c", role: "code_agent", handle: "code", name: "Code agent" },
  ],
};

const dispatched: Array<OrchestrationV2Command> = [];
const startInput = {
  action: "start",
  topic: "Pick a queue design.",
  panelists: [
    { providerInstanceId: codex, model: "gpt-6.2-sol" },
    { providerInstanceId: codex, model: "gpt-6.2-luna" },
  ],
  codeAgent: { providerInstanceId: codex, model: "gpt-6.2-luna" },
} as const;

const makeLayer = (input: {
  readonly shells?: Record<string, OrchestrationV2ThreadShell | null>;
  readonly replayed?: boolean;
  readonly fail?: PanelChatService.PanelChatError | Orchestrator.OrchestratorV2Error;
  readonly panel?: Record<string, unknown>;
}) => {
  dispatched.length = 0;
  const shells: Record<string, OrchestrationV2ThreadShell | null> = {
    [callerId]: shell(callerId),
    [panelId]: shell(panelId, { panel: { status: "running", idleReason: null } }),
    ...input.shells,
  };
  const dispatch = (command: OrchestrationV2Command) => {
    dispatched.push(command);
    return input.fail === undefined
      ? Effect.succeed({
          storedEvents: [],
          ...(input.replayed === true ? { replayed: true as const } : {}),
        } as unknown as Orchestrator.OrchestratorV2DispatchResult)
      : Effect.fail(input.fail);
  };
  return PanelMcpService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(PanelChatService.PanelChatService)({
          create: dispatch,
          post: dispatch,
          continue: dispatch,
          pause: dispatch,
          resume: dispatch,
          updateTopic: dispatch,
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: (threadId) => Effect.succeed(shells[threadId] ?? null),
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                title: "Queue design",
                panel: {
                  ...panelState,
                  status: input.replayed ? "idle" : "running",
                  idleReason: input.replayed ? "concluded" : null,
                  ...input.panel,
                },
              },
            } as never),
        }),
        NodeCrypto.layer,
      ),
    ),
  );
};

const run = (
  input: Record<string, unknown>,
  started?: { interactionMode: string; runtimeMode?: string },
) =>
  Effect.flatMap(PanelMcpService.PanelMcpService, (service) =>
    service.run(
      scope,
      input as never,
      (started ?? {
        runtimeMode: "full-access",
        interactionMode: "default",
        linkOrigin: undefined,
      }) as never,
    ),
  );

const refusal = (
  input: Record<string, unknown>,
  started?: { interactionMode: string; runtimeMode?: string },
) => run(input, started).pipe(Effect.flip);

it.effect("starts a panel under the caller with agent attribution and handles", () =>
  Effect.gen(function* () {
    const result = yield* run({ ...startInput, clientRequestId: "panel-1" });
    assert.equal(result.state, "running");
    assert.deepEqual(result.handles, ["@gpt", "@opus", "@code"]);
    assert.include(result.link ?? "", "Queue design");
    const command = dispatched[0];
    assert.equal(command?.type, "panel.create");
    if (command?.type !== "panel.create") return;
    assert.equal(command.parentThreadId, callerId);
    assert.equal(command.createdBy, "agent");
    assert.equal(command.creationSource, "mcp");
    assert.equal(command.senderThreadId, callerId);
    assert.equal(command.rounds, 2);
    assert.deepEqual(
      command.participants.map((participant) => participant.role),
      ["panelist", "panelist", "code_agent"],
    );
    assert.isUndefined(command.participants[0]?.modelSelection.options);
    assert.equal(result.threadId, command.threadId);
  }).pipe(Effect.provide(makeLayer({}))),
);

it.effect("derives the same ids from the same clientRequestId", () =>
  Effect.gen(function* () {
    const first = yield* run({ ...startInput, clientRequestId: "same" });
    const second = yield* run({ ...startInput, clientRequestId: "same" });
    assert.equal(first.threadId, second.threadId);
    assert.equal(dispatched[0]?.commandId, dispatched[1]?.commandId);
  }).pipe(Effect.provide(makeLayer({}))),
);

it.effect("reports the current state of a replayed call", () =>
  Effect.gen(function* () {
    assert.equal((yield* run({ ...startInput, clientRequestId: "again" })).state, "concluded");
    assert.equal(
      (yield* run({ action: "continue", threadId: panelId, clientRequestId: "again" })).state,
      "concluded",
    );
  }).pipe(Effect.provide(makeLayer({ replayed: true }))),
);

it.effect("refuses incomplete and invalid calls with the exact texts", () =>
  Effect.gen(function* () {
    const cases: ReadonlyArray<[Record<string, unknown>, string, string]> = [
      [{ action: "start", topic: "x" }, "invalid_request", "start needs `topic` and `panelists`."],
      [
        { action: "post", threadId: panelId },
        "invalid_request",
        "post needs `threadId` and `message`.",
      ],
      [{ action: "continue", threadId: null }, "invalid_request", "continue needs `threadId`."],
      [{ ...startInput, rounds: 0 }, "invalid_request", "Choose between 1 and 5 rounds."],
      [
        { action: "continue", threadId: callerId },
        "invalid_request",
        `Thread ${callerId} is not a panel chat.`,
      ],
    ];
    for (const [input, code, message] of cases) {
      const error = yield* refusal(input);
      assert.equal(error.code, code);
      assert.equal(error.message, message);
    }
    const plan = yield* refusal(startInput, { interactionMode: "plan" });
    assert.equal(plan.code, "interaction_mode_escalation_denied");
    assert.equal(
      plan.message,
      "Panel chats run in default interaction mode, above this caller's plan mode.",
    );
    assert.lengthOf(dispatched, 0);
  }).pipe(Effect.provide(makeLayer({}))),
);

it.effect("refuses a parent that cannot hold a panel", () =>
  Effect.gen(function* () {
    for (const parent of ["thread:archived", "thread:side", "thread:delegated", panelId]) {
      const error = yield* refusal({ ...startInput, parentThreadId: parent });
      assert.equal(error.code, "invalid_request");
      assert.equal(
        error.message,
        `Thread ${parent} cannot hold a panel chat. Use an unarchived top-level thread that has a message.`,
      );
    }
    assert.equal(
      (yield* refusal({ ...startInput, parentThreadId: "thread:missing" })).code,
      "thread_not_found",
    );
  }).pipe(
    Effect.provide(
      makeLayer({
        shells: {
          "thread:archived": shell(ThreadId.make("thread:archived"), { archivedAt: "2026-11-29" }),
          "thread:side": shell(ThreadId.make("thread:side"), {
            lineage: { relationshipToParent: null, sideChat: true },
          }),
          "thread:delegated": shell(ThreadId.make("thread:delegated"), {
            lineage: { relationshipToParent: "subagent" },
          }),
        },
      }),
    ),
  ),
);

it.effect("needs a parent outside a thread", () =>
  Effect.gen(function* () {
    const service = yield* PanelMcpService.PanelMcpService;
    const error = yield* service
      .run({ ...scope, thread: undefined }, startInput as never, undefined)
      .pipe(Effect.flip);
    assert.equal(error.code, "target_required");
  }).pipe(Effect.provide(makeLayer({}))),
);

it.effect("prefixes participant refusals with the participant", () =>
  Effect.gen(function* () {
    const error = yield* refusal(startInput);
    assert.equal(error.message, "panelists[1]: Already in this panel.");
  }).pipe(
    Effect.provide(
      makeLayer({
        fail: new PanelChatService.PanelChatError({
          commandId: CommandId.make("command:panel"),
          message: "Already in this panel.",
          participant: { role: "panelist", index: 1 },
        }),
      }),
    ),
  ),
);

it.effect("posts and continues as the agent", () =>
  Effect.gen(function* () {
    yield* run({ action: "post", threadId: panelId, message: "@gpt why?" });
    yield* run({ action: "continue", threadId: panelId });
    assert.deepEqual(
      dispatched.map((command) => [
        command.type,
        "createdBy" in command ? command.createdBy : null,
      ]),
      [
        ["panel.post", "agent"],
        ["panel.continue", "agent"],
      ],
    );
  }).pipe(Effect.provide(makeLayer({}))),
);

it.effect("pauses, resumes and replaces the topic as the agent", () =>
  Effect.gen(function* () {
    yield* run({ action: "pause", threadId: panelId });
    yield* run({ action: "pause", threadId: panelId, now: true });
    yield* run({ action: "resume", threadId: panelId });
    const topic = yield* run({
      action: "update_topic",
      threadId: panelId,
      topic: "Pick a queue design for 10k jobs a minute.",
      clientRequestId: "topic-1",
    });
    assert.equal(topic.state, "running");
    assert.deepEqual(
      dispatched.map((command) => [
        command.type,
        "createdBy" in command ? command.createdBy : null,
        "now" in command ? command.now : undefined,
      ]),
      [
        ["panel.pause", "agent", undefined],
        ["panel.pause", "agent", true],
        ["panel.resume", "agent", undefined],
        ["panel.topic.update", "agent", undefined],
      ],
    );
    const update = dispatched[3];
    assert.equal(update?.type, "panel.topic.update");
    if (update?.type !== "panel.topic.update") return;
    assert.equal(update.text, "Pick a queue design for 10k jobs a minute.");
    assert.equal(update.senderThreadId, callerId);
  }).pipe(Effect.provide(makeLayer({}))),
);

it.effect("refuses incomplete pause, resume and topic calls", () =>
  Effect.gen(function* () {
    const cases: ReadonlyArray<[Record<string, unknown>, string]> = [
      [{ action: "pause" }, "pause needs `threadId`."],
      [{ action: "resume", threadId: null }, "resume needs `threadId`."],
      [{ action: "update_topic", threadId: panelId }, "update_topic needs `threadId` and `topic`."],
    ];
    for (const [input, message] of cases) {
      const error = yield* refusal(input);
      assert.equal(error.code, "invalid_request");
      assert.equal(error.message, message);
    }
    assert.lengthOf(dispatched, 0);
  }).pipe(Effect.provide(makeLayer({}))),
);

it.effect("reports who paused the panel and who sits out", () =>
  Effect.gen(function* () {
    const result = yield* run({ action: "pause", threadId: panelId });
    assert.equal(result.state, "paused");
    assert.equal(result.pausedBy, "agent");
    assert.deepEqual(result.benched, ["@opus: usage limit"]);
  }).pipe(
    Effect.provide(
      makeLayer({
        panel: {
          status: "idle",
          idleReason: "paused",
          pausedBy: "agent",
          seats: [{ participantId: "p2", benched: { reason: "limited" } }],
        },
      }),
    ),
  ),
);

it.effect("surfaces the orchestrator's refusal of an agent's resume", () =>
  Effect.gen(function* () {
    const error = yield* refusal({ action: "resume", threadId: panelId });
    assert.equal(error.code, "invalid_request");
    assert.equal(error.message, "A person paused this panel chat. Only a person can resume it.");
  }).pipe(
    Effect.provide(
      makeLayer({
        fail: new Orchestrator.OrchestratorDispatchError({
          commandId: CommandId.make("command:resume"),
          commandType: "panel.resume",
          cause: "A person paused this panel chat. Only a person can resume it.",
        }),
      }),
    ),
  ),
);

it.effect("gives the code agent run access only to a caller in Full access", () =>
  Effect.gen(function* () {
    const denied = yield* refusal(
      { ...startInput, codeAccess: "run" },
      { interactionMode: "default", runtimeMode: "auto" },
    );
    assert.equal(denied.code, "runtime_mode_escalation_denied");
    assert.equal(
      denied.message,
      "Run access needs a person, or a calling thread in Full access. Start without codeAccess, or ask the user to turn it on.",
    );
    const withoutAgent = yield* refusal({
      action: "start",
      topic: startInput.topic,
      panelists: startInput.panelists,
      codeAccess: "run",
    });
    assert.equal(withoutAgent.message, "codeAccess needs `codeAgent`.");
    assert.lengthOf(dispatched, 0);

    const result = yield* run({ ...startInput, codeAccess: "run" });
    const command = dispatched[0];
    assert.equal(command?.type, "panel.create");
    if (command?.type !== "panel.create") return;
    assert.deepEqual(
      command.participants.map((participant) => participant.access),
      [undefined, undefined, "run"],
    );
    assert.equal(result.codeAccess, "run");
  }).pipe(
    Effect.provide(
      makeLayer({
        panel: {
          participants: [
            ...panelState.participants.slice(0, 2),
            { id: "c", role: "code_agent", handle: "code", name: "Code agent", access: "run" },
          ],
        },
      }),
    ),
  ),
);

it.effect("echoes read-only code access by default", () =>
  Effect.gen(function* () {
    const result = yield* run(startInput);
    assert.equal(result.codeAccess, "read");
    const command = dispatched[0];
    if (command?.type !== "panel.create") return assert.fail("expected panel.create");
    assert.isUndefined(command.participants[2]?.access);
  }).pipe(Effect.provide(makeLayer({}))),
);
