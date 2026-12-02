import {
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2PanelState,
  type OrchestrationV2PanelTurn,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  PANEL_WAIT_RESULT_MAX_CHARS,
  panelBenched,
  panelPausedBy,
  panelWaitState,
  panelWaitSummary,
} from "./PanelResult.ts";

const threadId = ThreadId.make("panel-result");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-6" };
const participant = {
  driver: ProviderDriverKind.make("codex"),
  modelSelection,
  toolsRemoved: true,
};
const panel: OrchestrationV2PanelState = {
  participants: [
    { ...participant, id: "p1", role: "panelist", name: "Sol", handle: "sol" },
    { ...participant, id: "code", role: "code_agent", name: "Codex", handle: "code" },
  ],
  status: "idle",
  idleReason: null,
  rounds: 2,
  run: null,
  queue: [],
  current: null,
  cursor: null,
  pendingPost: null,
  lookupsThisRound: 0,
  turnCount: 0,
};

function run(ordinal: number, turn: Partial<OrchestrationV2PanelTurn> = {}): OrchestrationV2Run {
  const requestedAt = DateTime.makeUnsafe(ordinal * 10);
  return {
    id: RunId.make(`run-${ordinal}`),
    threadId,
    ordinal,
    providerInstanceId: instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`marker-${ordinal}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt,
    startedAt: requestedAt,
    completedAt: DateTime.makeUnsafe(ordinal * 10 + 9),
    checkpointId: null,
    contextHandoffId: null,
    panelTurn: {
      participantId: "p1",
      kind: "reply",
      round: 1,
      totalRounds: 2,
      outcome: "replied",
      ...turn,
    },
  };
}

function message(
  id: string,
  timestamp: number,
  text: string,
  runId: RunId | null = null,
  role: OrchestrationV2ConversationMessage["role"] = runId === null ? "user" : "assistant",
): OrchestrationV2ConversationMessage {
  const createdAt = DateTime.makeUnsafe(timestamp);
  return {
    id: MessageId.make(id),
    threadId,
    runId,
    nodeId: null,
    role,
    text,
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
    attachments: [],
    streaming: false,
    createdAt,
    updatedAt: createdAt,
  };
}

it("reports running while a turn is in flight and interrupted for an unset idle reason", () => {
  expect(panelWaitState({ ...panel, status: "running" })).toBe("running");
  expect(
    panelWaitState({
      ...panel,
      idleReason: "stopped",
      current: {
        runId: RunId.make("run-stopping"),
        participantId: "p1",
        kind: "reply",
        round: 1,
        timedOut: false,
      },
    }),
  ).toBe("running");
  expect(panelWaitState(panel)).toBe("interrupted");
});

it.each(["concluded", "agreed"] as const)(
  "returns the newest replied conclusion for %s",
  (state) => {
    const old = run(1, { kind: "conclusion" });
    const newest = run(2, { kind: "conclusion" });
    const failed = run(3, { kind: "conclusion", outcome: "failed" });
    const reply = run(4);
    expect(
      panelWaitSummary({
        panel: { ...panel, idleReason: state },
        runs: [failed, newest, reply, old],
        messages: [
          message("old", 11, "An earlier conclusion.", old.id),
          message("first", 21, "First part.", newest.id),
          message("marker", 22, "User marker", newest.id, "user"),
          message("second", 23, "Second part.", newest.id),
          message("failed", 31, "Incomplete text.", failed.id),
          message("reply", 41, "A later reply.", reply.id),
        ],
      }),
    ).toEqual({ state, result: "First part.\n\nSecond part." });
  },
);

it("returns replied turns from the latest addressed post in ordinal order", () => {
  const earlier = run(1);
  const first = run(2);
  const noReply = run(3, { outcome: "passed" });
  const code = run(4, { kind: "lookup", participantId: "code" });
  expect(
    panelWaitSummary({
      panel: { ...panel, idleReason: "answered" },
      runs: [code, noReply, earlier, first],
      messages: [
        message("post", 20, "@sol @code please respond"),
        message("old", 1, "The topic"),
        message("earlier", 22, "A reply to the topic.", earlier.id),
        message("sol", 25, "First reply.", first.id),
        message("pass", 35, "pass", noReply.id),
        message("trigger", 40, "", code.id, "user"),
        { ...message("participant", 41, ""), panelParticipantId: "code" },
        message("code", 45, "Code reply.", code.id),
      ],
    }),
  ).toEqual({
    state: "answered",
    result: "[Sol (@sol)] First reply.\n\n[Code agent (@code)] Code reply.",
  });
});

it.each(["rounds_done", "no_replies", "stopped", "interrupted"] as const)(
  "omits the result for %s even when there are earlier conclusions",
  (state) => {
    const conclusion = run(1, { kind: "conclusion" });
    expect(
      panelWaitSummary({
        panel: { ...panel, idleReason: state },
        runs: [conclusion],
        messages: [message("conclusion", 15, "An earlier conclusion.", conclusion.id)],
      }),
    ).toEqual({ state });
  },
);

it.each([
  ["x".repeat(PANEL_WAIT_RESULT_MAX_CHARS), ""],
  ["x".repeat(PANEL_WAIT_RESULT_MAX_CHARS), " extra"],
  ["x".repeat(PANEL_WAIT_RESULT_MAX_CHARS - 1), "🙂"],
])("caps the result at 12,000 UTF-16 units without breaking a surrogate pair", (prefix, suffix) => {
  const conclusion = run(1, { kind: "conclusion" });
  expect(
    panelWaitSummary({
      panel: { ...panel, idleReason: "concluded" },
      runs: [conclusion],
      messages: [message("conclusion", 15, prefix + suffix, conclusion.id)],
    }),
  ).toEqual({
    state: "concluded",
    result: prefix,
    ...(suffix === "" ? {} : { resultTruncated: true }),
  });
});

const pausedPanel: OrchestrationV2PanelState = {
  ...panel,
  idleReason: "paused",
  pausedBy: "person",
  participants: [
    ...panel.participants,
    { ...participant, id: "p2", role: "panelist", name: "Gemini 4 Neon", handle: "gemini-4-neon" },
  ],
  seats: [
    { participantId: "p1", throughRunOrdinal: 1 },
    { participantId: "p2", benched: { reason: "limited", detail: "Quota resets 12-03." } },
  ],
};

it("reports paused, who paused it and who sits out", () => {
  expect(panelWaitState(pausedPanel)).toBe("paused");
  expect(panelPausedBy(pausedPanel)).toBe("person");
  expect(panelPausedBy({ ...pausedPanel, status: "running", idleReason: null })).toBeUndefined();
  expect(panelBenched(pausedPanel)).toEqual(["@gemini-4-neon: usage limit"]);
  expect(
    panelBenched({
      ...pausedPanel,
      seats: [
        { participantId: "p1", benched: { reason: "failed" } },
        { participantId: "p2", benched: { reason: "timed_out" } },
      ],
    }),
  ).toEqual(["@sol: could not reply twice", "@gemini-4-neon: timed out twice"]);
});

it("returns the replies to the newest post while paused", () => {
  const before = run(1);
  const answer = run(2, { kind: "lookup", participantId: "code", askedBy: "user" });
  expect(
    panelWaitSummary({
      panel: pausedPanel,
      runs: [before, answer],
      messages: [
        message("before", 15, "A reply before the question.", before.id),
        message("post", 18, "@code how many seeds failed?"),
        {
          ...message("notice", 19, "Paused — round 1 of 2, next: Sol."),
          panelParticipantId: "panel",
        },
        message("answer", 25, "Three of twenty seeds.", answer.id),
      ],
    }),
  ).toEqual({
    state: "paused",
    pausedBy: "person",
    benched: ["@gemini-4-neon: usage limit"],
    result: "[Code agent (@code)] Three of twenty seeds.",
  });
  expect(panelWaitSummary({ panel: pausedPanel, runs: [], messages: [] })).toEqual({
    state: "paused",
    pausedBy: "person",
    benched: ["@gemini-4-neon: usage limit"],
  });
});

it("lists each active panelist's final-round position with the conclusion", () => {
  const conclusion = run(3, { kind: "conclusion" });
  const withCodex = {
    ...pausedPanel,
    idleReason: "concluded" as const,
    pausedBy: undefined,
    participants: [
      ...pausedPanel.participants,
      { ...participant, id: "p3", role: "panelist" as const, name: "Astra", handle: "astra" },
    ],
    run: {
      mode: "open" as const,
      totalRounds: 2,
      round: 2,
      roundReplied: true,
      roundAllPassed: false,
      agreed: false,
      roundsCompleted: 2,
      stances: [{ participantId: "p1", stance: "disagree" as const }],
    },
  };
  expect(
    panelWaitSummary({
      panel: withCodex,
      runs: [conclusion],
      messages: [message("conclusion", 35, "Conclusion: ship it.", conclusion.id)],
    }),
  ).toEqual({
    state: "concluded",
    benched: ["@gemini-4-neon: usage limit"],
    positions: ["@sol: disagree", "@astra: no position"],
    result: "Conclusion: ship it.",
  });
});

it("returns a 1,000-word conclusion whole", () => {
  const conclusion = run(1, { kind: "conclusion" });
  const text = Array.from({ length: 1_000 }, (_, index) => `word${index % 97}`).join(" ");
  expect(text.length).toBeGreaterThan(4_000);
  expect(
    panelWaitSummary({
      panel: { ...panel, idleReason: "concluded" },
      runs: [conclusion],
      messages: [message("conclusion", 15, text, conclusion.id)],
    }),
  ).toEqual({ state: "concluded", result: text });
});
