import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2PanelState,
  OrchestrationV2PanelTurn,
  OrchestrationV2Run,
  RunId,
} from "@t3tools/contracts";
import {
  PANEL_CODE_AGENT_REPLY_LIMIT_MS,
  PANEL_CODE_HANDLE,
  PANEL_LOOKUPS_PER_ROUND,
  PANEL_PANELIST_REPLY_LIMIT_MS,
  panelMentionedParticipantIds,
} from "@t3tools/shared/panelChat";

export type PanelTranscriptEntry =
  | {
      readonly type: "message";
      readonly from: string;
      readonly text: string;
      readonly cutOff: boolean;
    }
  | { readonly type: "note"; readonly text: string }
  /** A later topic message that replaced the earlier topic at this point. */
  | { readonly type: "topic"; readonly text: string };

type EntryGroup = {
  readonly createdAt: number;
  readonly ordinal: number;
  readonly entries: ReadonlyArray<PanelTranscriptEntry>;
};

const missed = (turn: OrchestrationV2PanelTurn | undefined) =>
  turn?.outcome === "failed" || turn?.outcome === "timed_out";

function outcomeNote(
  from: string,
  turn: OrchestrationV2PanelTurn,
  previous: OrchestrationV2PanelTurn | undefined,
): string | undefined {
  switch (turn.outcome) {
    case "passed":
      return `${from} passed`;
    case "failed":
      return missed(previous)
        ? `${from} could not reply twice and has left the discussion`
        : `${from} could not reply`;
    case "limited":
      return `${from} hit a usage limit and has left the discussion`;
    case "unavailable":
      return `${from} is unavailable and has left the discussion`;
    case "timed_out": {
      const limit =
        turn.kind === "lookup" ? PANEL_CODE_AGENT_REPLY_LIMIT_MS : PANEL_PANELIST_REPLY_LIMIT_MS;
      return missed(previous)
        ? `${from} could not reply twice and has left the discussion`
        : `${from} was stopped after ${limit / 60_000} minutes`;
    }
    default:
      return undefined;
  }
}

function compareMessages(
  left: OrchestrationV2ConversationMessage,
  right: OrchestrationV2ConversationMessage,
): number {
  return left.createdAt.epochMilliseconds - right.createdAt.epochMilliseconds;
}

/** The topic chain: the opening topic, then each replacement. The last one is current. */
export function panelTopicChain(
  panel: Pick<OrchestrationV2PanelState, "topicMessageIds">,
  topicMessageId: MessageId,
): ReadonlyArray<MessageId> {
  const chain = panel.topicMessageIds ?? [];
  return chain[0] === topicMessageId ? chain : [topicMessageId, ...chain];
}

export function panelTranscript(input: {
  readonly panel: OrchestrationV2PanelState;
  readonly topicMessageId: MessageId;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly beforeRunId: RunId | null;
  /**
   * A delta: only turns after this participant's last completed turn, without its own turns.
   * The caller passes only the posts made since then.
   */
  readonly since?: { readonly participantId: string; readonly runOrdinal: number } | undefined;
}): { readonly topic: string; readonly entries: ReadonlyArray<PanelTranscriptEntry> } {
  const markerTime = (run: OrchestrationV2Run | undefined) =>
    (
      input.messages.find((message) => message.id === run?.userMessageId)?.createdAt ??
      run?.requestedAt
    )?.epochMilliseconds;
  const before = input.runs.find((run) => run.id === input.beforeRunId);
  const beforeTime = markerTime(before) ?? Infinity;
  const beforeOrdinal = before?.ordinal ?? Infinity;
  const { since } = input;
  const afterOrdinal = since?.runOrdinal ?? -Infinity;

  const chain = panelTopicChain(input.panel, input.topicMessageId);
  const replacements = new Set(chain.slice(1));
  const byId = new Map(input.messages.map((message) => [message.id, message]));
  const currentTopic = [...chain].reverse().find((id) => byId.has(id));
  const topic = currentTopic === undefined ? "" : byId.get(currentTopic)!.text;

  const groups: EntryGroup[] = [];
  const replies = new Map<RunId, OrchestrationV2ConversationMessage[]>();
  for (const message of input.messages) {
    // Markers and server notices carry a participant id; none of their text reaches a model.
    if (message.panelParticipantId !== undefined) continue;
    if (message.role === "user" && message.runId === null) {
      if (message.id === input.topicMessageId) continue;
      const createdAt = message.createdAt.epochMilliseconds;
      if (createdAt > beforeTime) continue;
      groups.push({
        createdAt,
        ordinal: beforeOrdinal,
        entries: [
          replacements.has(message.id)
            ? { type: "topic", text: message.text }
            : { type: "message", from: "user", text: message.text, cutOff: false },
        ],
      });
    } else if (message.role === "assistant" && message.runId !== null && message.text.trim()) {
      const parts = replies.get(message.runId);
      if (parts === undefined) {
        replies.set(message.runId, [message]);
      } else {
        parts.push(message);
      }
    }
  }

  const handles = new Map(
    input.panel.participants.map((participant) => [participant.id, participant.handle]),
  );
  const previousTurn = new Map<string, OrchestrationV2PanelTurn>();
  const ordered = input.runs.toSorted((left, right) => left.ordinal - right.ordinal);
  for (const run of ordered) {
    const turn = run.panelTurn;
    if (turn === undefined) continue;
    const previous = previousTurn.get(turn.participantId);
    previousTurn.set(turn.participantId, turn);
    if (run.ordinal >= beforeOrdinal || run.ordinal <= afterOrdinal) continue;
    if (turn.participantId === since?.participantId) continue;
    const handle = handles.get(turn.participantId);
    if (handle === undefined) continue;

    const from = `@${handle}`;
    const parts = replies.get(run.id)?.toSorted(compareMessages) ?? [];
    const entries: PanelTranscriptEntry[] = [];
    const { outcome } = turn;
    const cutOff =
      outcome === "timed_out" ||
      outcome === "stopped" ||
      outcome === "interrupted" ||
      (outcome === undefined &&
        (run.status === "interrupted" ||
          run.status === "cancelled" ||
          run.status === "rolled_back"));
    // A reply cut short by "pause now" is asked again on resume, so its partial text stays out.
    if (
      parts.length > 0 &&
      outcome !== "paused" &&
      (cutOff || outcome === "replied" || outcome === undefined)
    ) {
      entries.push({
        type: "message",
        from,
        text: parts.map((part) => part.text).join("\n\n"),
        cutOff,
      });
    }
    const note = outcomeNote(from, turn, previous);
    if (note !== undefined) entries.push({ type: "note", text: note });
    if (turn.lookup === "limit_reached") {
      entries.push({
        type: "note",
        text: `@${PANEL_CODE_HANDLE} was not called: ${PANEL_LOOKUPS_PER_ROUND} lookups already used this round`,
      });
    }
    if (entries.length > 0) {
      groups.push({
        createdAt: (parts[0]?.createdAt ?? run.completedAt ?? run.requestedAt).epochMilliseconds,
        ordinal: run.ordinal,
        entries,
      });
    }
  }
  groups.sort((left, right) => left.createdAt - right.createdAt || left.ordinal - right.ordinal);
  return { topic, entries: groups.flatMap((group) => group.entries) };
}

/**
 * The post a person's question to `participantId` came from. Each post that names a participant
 * gets one answer from it, in order, so earlier answers have taken the earlier posts.
 */
export function panelAskedPost(input: {
  readonly panel: OrchestrationV2PanelState;
  readonly participantId: string;
  readonly run: OrchestrationV2Run;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  /** Posts made before this run started, without the topic chain. */
  readonly posts: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly markers: ReadonlyArray<OrchestrationV2ConversationMessage>;
}): OrchestrationV2ConversationMessage | undefined {
  const asks = input.posts
    .filter((post) =>
      panelMentionedParticipantIds(post.text, input.panel.participants).includes(
        input.participantId,
      ),
    )
    .toSorted(compareMessages);
  const markerTimes = new Map(
    input.markers.map((marker) => [marker.id, marker.createdAt.epochMilliseconds]),
  );
  let next = 0;
  for (const source of input.runs.toSorted((left, right) => left.ordinal - right.ordinal)) {
    if (source.ordinal >= input.run.ordinal) break;
    const turn = source.panelTurn;
    if (
      turn?.participantId !== input.participantId ||
      (turn.askedBy !== "user" && turn.askedBy !== "agent") ||
      turn.outcome === "paused"
    ) {
      continue;
    }
    const startedAt = markerTimes.get(source.userMessageId) ?? source.requestedAt.epochMilliseconds;
    if (next < asks.length && asks[next]!.createdAt.epochMilliseconds <= startedAt) next++;
  }
  return asks[next] ?? asks.at(-1) ?? input.posts.at(-1);
}
