import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2PanelBenchReason,
  OrchestrationV2PanelParticipant,
  OrchestrationV2PanelPausedBy,
  OrchestrationV2PanelState,
  OrchestrationV2Run,
  OrchestratorMcpPanelState,
  RunId,
} from "@t3tools/contracts";

/** A 1,000-word conclusion fits whole. */
export const PANEL_WAIT_RESULT_MAX_CHARS = 12_000;

const BENCH_REASONS: Record<OrchestrationV2PanelBenchReason, string> = {
  limited: "usage limit",
  unavailable: "unavailable",
  failed: "could not reply twice",
  timed_out: "timed out twice",
};

export function panelSpeakerLabel(participant: OrchestrationV2PanelParticipant): string {
  const name = participant.role === "code_agent" ? "Code agent" : participant.name;
  return `${name} (@${participant.handle})`;
}

export function panelWaitState(panel: OrchestrationV2PanelState): OrchestratorMcpPanelState {
  return panel.status === "running" || panel.current !== null
    ? "running"
    : (panel.idleReason ?? "interrupted");
}

/** Who paused the panel, while it is paused. */
export function panelPausedBy(
  panel: OrchestrationV2PanelState,
): OrchestrationV2PanelPausedBy | undefined {
  return panelWaitState(panel) === "paused" ? panel.pausedBy : undefined;
}

/** Participants sitting out, for example `@gemini-4-neon: usage limit`. */
export function panelBenched(panel: OrchestrationV2PanelState): ReadonlyArray<string> {
  return (panel.seats ?? []).flatMap((seat) => {
    if (seat.benched === undefined) return [];
    const participant = panel.participants.find((entry) => entry.id === seat.participantId);
    return participant === undefined
      ? []
      : [`@${participant.handle}: ${BENCH_REASONS[seat.benched.reason]}`];
  });
}

/** Each active panelist's final-round position in the latest run; `no position` when it gave none. */
function panelPositions(panel: OrchestrationV2PanelState): ReadonlyArray<string> {
  const stances = panel.run?.stances;
  if (stances === undefined || stances.length === 0) return [];
  const benched = new Set(
    (panel.seats ?? []).flatMap((seat) => (seat.benched === undefined ? [] : [seat.participantId])),
  );
  return panel.participants.flatMap((participant) => {
    if (participant.role !== "panelist" || benched.has(participant.id)) return [];
    const stance = stances.find((entry) => entry.participantId === participant.id)?.stance;
    return [`@${participant.handle}: ${stance ?? "no position"}`];
  });
}

function panelRunText(messages: ReadonlyArray<OrchestrationV2ConversationMessage>, runId: RunId) {
  return messages
    .filter((message) => message.role === "assistant" && message.runId === runId)
    .map((message) => message.text)
    .join("\n\n");
}

/** Replied turns that started after the newest post, labelled by speaker, in ordinal order. */
function repliesSinceNewestPost(input: {
  panel: OrchestrationV2PanelState;
  runs: ReadonlyArray<OrchestrationV2Run>;
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
}): string {
  const { panel, runs, messages } = input;
  let newestPostAt = -Infinity;
  for (const message of messages) {
    if (
      message.role === "user" &&
      message.runId === null &&
      message.panelParticipantId === undefined
    ) {
      newestPostAt = Math.max(newestPostAt, message.createdAt.epochMilliseconds);
    }
  }
  if (newestPostAt === -Infinity) return "";
  return runs
    .filter((run) => run.requestedAt.epochMilliseconds >= newestPostAt)
    .toSorted((left, right) => left.ordinal - right.ordinal)
    .flatMap((run) => {
      const turn = run.panelTurn;
      if (turn?.outcome !== "replied") return [];
      const participant = panel.participants.find((entry) => entry.id === turn.participantId);
      const text = panelRunText(messages, run.id);
      return participant === undefined || text === ""
        ? []
        : [`[${panelSpeakerLabel(participant)}] ${text}`];
    })
    .join("\n\n");
}

export function panelWaitSummary(input: {
  panel: OrchestrationV2PanelState;
  runs: ReadonlyArray<OrchestrationV2Run>;
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
}): {
  state: OrchestratorMcpPanelState;
  result?: string;
  resultTruncated?: true;
  pausedBy?: OrchestrationV2PanelPausedBy;
  benched?: ReadonlyArray<string>;
  positions?: ReadonlyArray<string>;
} {
  const { panel, runs, messages } = input;
  const state = panelWaitState(panel);
  const pausedBy = panelPausedBy(panel);
  const benched = panelBenched(panel);
  const positions = state === "concluded" || state === "agreed" ? panelPositions(panel) : [];
  const facts = {
    state,
    ...(pausedBy === undefined ? {} : { pausedBy }),
    ...(benched.length === 0 ? {} : { benched }),
    ...(positions.length === 0 ? {} : { positions }),
  };
  let result: string;
  if (state === "concluded" || state === "agreed") {
    const conclusion = runs
      .filter((run) => run.panelTurn?.kind === "conclusion" && run.panelTurn.outcome === "replied")
      .toSorted((left, right) => right.ordinal - left.ordinal)[0];
    if (conclusion === undefined) return facts;
    result = panelRunText(messages, conclusion.id);
  } else if (state === "answered" || state === "paused") {
    result = repliesSinceNewestPost(input);
  } else {
    return facts;
  }

  if (result === "") return facts;
  if (result.length <= PANEL_WAIT_RESULT_MAX_CHARS) return { ...facts, result };
  const cut = PANEL_WAIT_RESULT_MAX_CHARS;
  const splitsSurrogate = (result.codePointAt(cut - 1) ?? 0) > 0xffff;
  return {
    ...facts,
    result: result.slice(0, splitsSurrogate ? cut - 1 : cut),
    resultTruncated: true,
  };
}
