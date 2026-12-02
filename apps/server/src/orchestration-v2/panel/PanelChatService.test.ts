import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2InternalCommand,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProjectStore from "../ProjectStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../ThreadManagementService.ts";
import * as PanelChatService from "./PanelChatService.ts";

const codex = ProviderInstanceId.make("codexProxy");
const claude = ProviderInstanceId.make("claudeProxy");
const parentThreadId = ThreadId.make("thread:parent");

const snapshot = (instanceId: ProviderInstanceId, driver: string, slug: string): ServerProvider =>
  ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: "1970-01-01T00:00:00.000Z",
    version: null,
    models: [
      {
        slug,
        name: slug,
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              type: "select",
              id: "reasoningEffort",
              label: "Effort",
              options: [
                { id: "low", label: "Low" },
                { id: "max", label: "Max" },
              ],
            },
          ],
        },
      },
    ],
    slashCommands: [],
    skills: [],
  }) as unknown as ServerProvider;

const dispatched: Array<OrchestrationV2Command | OrchestrationV2InternalCommand> = [];

const layer = PanelChatService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(Orchestrator.OrchestratorV2)({
        dispatch: (command) => {
          dispatched.push(command as OrchestrationV2InternalCommand);
          return Effect.succeed({ storedEvents: [] } as never);
        },
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        hasReceipt: () => Effect.succeed(false),
        getThreadRecords: () =>
          Effect.succeed({
            thread: {
              id: parentThreadId,
              projectId: ProjectId.make("project:panel"),
              worktreePath: "/project-root",
              deletedAt: null,
              archivedAt: null,
              lineage: { relationshipToParent: null, sideChat: false },
            },
          } as never),
        getMessageCount: () => Effect.succeed(1),
        isProviderInstanceEnabledForProject: () => Effect.succeed(true),
      }),
      Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeedNone }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([
          snapshot(codex, "codex", "gpt-6.2-sol"),
          snapshot(claude, "claudeAgent", "claude-sonnet-5-5"),
        ]),
      }),
      Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
        get: (instanceId) =>
          Effect.succeed({
            instanceId,
            driver: ProviderDriverKind.make(instanceId === codex ? "codex" : "claudeAgent"),
            getCapabilities: () =>
              Effect.succeed({
                runtimePolicy: {
                  enforcement: "native",
                  panelChat: {
                    readOnly: "enforced",
                    panelistToolsRemoved: true,
                    runAccess: instanceId === codex,
                  },
                },
              }),
          } as never),
      }),
    ),
  ),
);

const create = (
  participants: Extract<OrchestrationV2Command, { type: "panel.create" }>["participants"],
) =>
  Effect.flatMap(PanelChatService.PanelChatService, (panels) =>
    panels.create({
      type: "panel.create",
      commandId: CommandId.make("command:panel-create"),
      parentThreadId,
      threadId: ThreadId.make("thread:panel"),
      participants,
      rounds: 2,
      topicMessageId: MessageId.make("message:topic"),
      topic: "Size the Rift probes.",
      createdBy: "user",
      creationSource: "web",
    }),
  );

const sol = (effort: string) => ({
  instanceId: codex,
  model: "gpt-6.2-sol",
  options: [{ id: "reasoningEffort", value: effort }],
});
const sonnet = { instanceId: claude, model: "claude-sonnet-5-5" };

it.effect("records each participant's effort and the code agent's run access", () =>
  Effect.gen(function* () {
    dispatched.length = 0;
    yield* create([
      { role: "panelist", modelSelection: sol("max") },
      {
        role: "panelist",
        modelSelection: { ...sonnet, options: [{ id: "reasoningEffort", value: "low" }] },
      },
      { role: "code_agent", modelSelection: sol("low"), access: "run" },
    ]);
    const open = dispatched[0];
    assert.equal(open?.type, "panel.open");
    if (open?.type !== "panel.open") return;
    assert.deepEqual(
      open.participants.map(({ role, effort, access }) => ({ role, effort, access })),
      [
        { role: "panelist", effort: "Max", access: undefined },
        { role: "panelist", effort: "Low", access: undefined },
        { role: "code_agent", effort: "Low", access: "run" },
      ],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a read-only code agent without an access field", () =>
  Effect.gen(function* () {
    dispatched.length = 0;
    yield* create([
      { role: "panelist", modelSelection: sol("max") },
      { role: "panelist", modelSelection: sonnet },
      { role: "code_agent", modelSelection: sonnet, access: "read" },
    ]);
    const open = dispatched[0];
    if (open?.type !== "panel.open") return assert.fail("expected panel.open");
    assert.notProperty(open.participants[2] ?? {}, "access");
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses run access a provider cannot enforce, and access on a panelist", () =>
  Effect.gen(function* () {
    dispatched.length = 0;
    const claudeRun = yield* create([
      { role: "panelist", modelSelection: sol("max") },
      { role: "panelist", modelSelection: sonnet },
      { role: "code_agent", modelSelection: sonnet, access: "run" },
    ]).pipe(Effect.flip);
    assert.equal(claudeRun._tag, "PanelChatError");
    if (claudeRun._tag !== "PanelChatError") return;
    assert.equal(claudeRun.message, "This provider can't run commands in a panel.");
    assert.deepEqual(claudeRun.participant, { role: "code_agent", index: 0 });

    const panelistAccess = yield* create([
      { role: "panelist", modelSelection: sol("max"), access: "run" },
      { role: "panelist", modelSelection: sonnet },
    ]).pipe(Effect.flip);
    assert.equal(panelistAccess._tag, "PanelChatError");
    if (panelistAccess._tag !== "PanelChatError") return;
    assert.equal(panelistAccess.message, "Only the code agent takes an access setting.");
    assert.deepEqual(panelistAccess.participant, { role: "panelist", index: 0 });
    assert.lengthOf(dispatched, 0);
  }).pipe(Effect.provide(layer)),
);
