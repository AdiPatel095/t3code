import {
  OrchestratorMcpFailure,
  OrchestratorMcpPanelInput,
  OrchestratorMcpPanelResult,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as PanelMcpService from "../../PanelMcpService.ts";

const PanelTool = Tool.make("t3_panel", {
  description:
    'Run a panel chat: 2-5 models debate `topic` in rounds of replies up to 500 words, then the first writes a conclusion of up to 1000 words with the decisions and numbers. They see only `topic`, not this thread, and have no tools; an optional `codeAgent` reads the code and searches the web for them, and with `codeAccess: "run"` (Codex only) also runs commands in the project. One panel is meant to be reused: do not start another for the same topic. start: returns `threadId`. post: `message` to all (joins a running panel without restarting it), or to `@handle`s only (they answer next). update_topic: replaces `topic` for everyone. pause / resume: hold and continue the same rounds; `now: true` stops the current speaker. continue: more rounds after a conclusion. Then `t3_thread_wait` until `panel.state` is not running; `panel.result` is the conclusion. `paused` means it is held, not lost. Stop: `t3_thread_interrupt`. Models from `orchestrator_capabilities`. In your reply, name it as its `link` verbatim.',
  parameters: OrchestratorMcpPanelInput,
  success: OrchestratorMcpPanelResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PanelMcpService.PanelMcpService,
  ],
})
  .annotate(Tool.Title, "Run a panel chat")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

export const PanelToolkit = Toolkit.make(PanelTool);
