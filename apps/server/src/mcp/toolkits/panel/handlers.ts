import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PanelMcpService from "../../PanelMcpService.ts";
import { PanelToolkit } from "./tools.ts";

const run = Effect.fn("PanelHandlers.run")(function* (
  input: Parameters<PanelMcpService.PanelMcpService["Service"]["run"]>[1],
  started: McpToolAccess.StartedModes | undefined,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const service = yield* PanelMcpService.PanelMcpService;
  return yield* service.run(scope, input, started);
});

const handlers = {
  t3_panel: McpToolAccess.topLevelCallersOnly(
    McpToolAccess.either(
      (input) => input.action === "start",
      McpToolAccess.startsThreads(
        () => ({}),
        (input, started) => run(input, started),
        "stamped",
      ),
      McpToolAccess.writesThreads(
        (input) => [input.threadId ?? undefined],
        (input) => run(input, undefined),
      ),
    ),
    "Only a top-level thread's agent can run panel chats.",
  ),
} satisfies McpToolAccess.Handlers<typeof PanelToolkit.tools>;

export const layer = McpToolAccess.toLayer(PanelToolkit, handlers);
