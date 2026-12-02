import type {
  OrchestrationV2PanelContextReset,
  OrchestrationV2PanelParticipant,
  OrchestrationV2PanelQueuedTurn,
  OrchestrationV2PanelState,
  OrchestrationV2PanelTurnKind,
  OrchestrationV2PanelTurnOutcome,
} from "@t3tools/contracts";
import {
  PANEL_AGENT_TURNS_WITHOUT_PERSON,
  PANEL_PANELIST_REPLY_LIMIT_MS,
} from "@t3tools/shared/panelChat";

import { activePanelists, panelSeat } from "./PanelScheduler.ts";

// Server-written text that official clients show as the panel's moderator. Models never see it.

const RESUME_HINT = 'Reply "resume" to continue.';

export const PANEL_RESUMED_NOTICE = "Resumed.";
export const PANEL_TOPIC_REPLACED_NOTICE = "Topic replaced:";
export const PANEL_STOPPED_NOTICE = "Stopped.";
export const PANEL_RUN_ACCESS_NOTICE =
  "The code agent can run commands in this project. Project files stay read-only.";

function participantOf(panel: OrchestrationV2PanelState, participantId: string | undefined) {
  return panel.participants.find((participant) => participant.id === participantId);
}

/** The name with its effort, unless a same-model panelist's name already ends with it. */
function nameWithEffort(participant: OrchestrationV2PanelParticipant): string {
  const { name, effort } = participant;
  return effort === undefined || name.endsWith(` · ${effort}`) ? name : `${name} · ${effort}`;
}

function nameOf(panel: OrchestrationV2PanelState, participantId: string | undefined): string {
  const participant = participantOf(panel, participantId);
  if (participant === undefined) return "A participant";
  return participant.role === "code_agent" ? "The code agent" : participant.name;
}

function rounds(count: number): string {
  return count === 1 ? "1 round" : `${count} rounds`;
}

export function panelSpeakerHeader(input: {
  readonly panel: OrchestrationV2PanelState;
  readonly participant: OrchestrationV2PanelParticipant;
  readonly turn: {
    readonly kind: OrchestrationV2PanelTurnKind;
    readonly round: number;
    readonly totalRounds: number;
    readonly askedBy?: string | undefined;
  };
  readonly contextReset?: OrchestrationV2PanelContextReset | undefined;
}): string {
  const { participant, turn } = input;
  const answering =
    turn.askedBy === "user"
      ? "answering you"
      : turn.askedBy === "agent"
        ? "answering the agent"
        : undefined;
  if (turn.kind === "conclusion") return `**Conclusion** · written by ${participant.name}`;
  if (turn.kind === "lookup") {
    const asked =
      answering ?? `asked by ${participantOf(input.panel, turn.askedBy)?.name ?? "a panelist"}`;
    return `**Code agent** (${participant.name}) · ${asked}`;
  }
  const effort =
    participant.effort === undefined || participant.name.endsWith(` · ${participant.effort}`)
      ? undefined
      : participant.effort;
  return [
    `**${participant.name}**`,
    effort,
    answering ??
      (turn.totalRounds > 0 && turn.round > 0
        ? `round ${turn.round} of ${turn.totalRounds}`
        : undefined),
    input.contextReset === undefined ? undefined : "new session",
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
}

/** The speaker header of a queued turn, written as that turn's marker text. */
export function panelQueuedHeader(
  panel: OrchestrationV2PanelState,
  turn: OrchestrationV2PanelQueuedTurn,
  contextReset?: OrchestrationV2PanelContextReset,
): string {
  const participant = participantOf(panel, turn.participantId);
  if (participant === undefined) return "";
  return panelSpeakerHeader({
    panel,
    participant,
    turn: { ...turn, totalRounds: panel.run?.totalRounds ?? 0 },
    contextReset,
  });
}

export function panelPausedNotice(panel: OrchestrationV2PanelState): string {
  if (panel.pausedBy === "agent_limit") {
    return `Paused: ${PANEL_AGENT_TURNS_WITHOUT_PERSON} turns ran without a person. ${RESUME_HINT}`;
  }
  const next = participantOf(panel, panel.queue[0]?.participantId);
  const { run } = panel;
  const position = [
    run !== null && run.totalRounds > 0 && run.round > 0
      ? `round ${run.round} of ${run.totalRounds}`
      : undefined,
    next === undefined ? undefined : `next: ${nameWithEffort(next)}`,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
  switch (panel.pausedBy) {
    case "restart":
      return `Paused: the server restarted.${
        position === "" ? "" : ` ${position[0]!.toUpperCase()}${position.slice(1)}.`
      } ${RESUME_HINT}`;
    case "agent":
      return `Paused by the agent${position === "" ? "" : ` at ${position}`}. ${RESUME_HINT}`;
    default:
      return `Paused${position === "" ? "" : ` at ${position}`}. ${RESUME_HINT}`;
  }
}

function panelRoundAddedNotice(round: number): string {
  return `Round ${round} added so everyone can answer the new message.`;
}

function endNotice(panel: OrchestrationV2PanelState): string | undefined {
  const { run } = panel;
  const completed = run?.roundsCompleted ?? 0;
  switch (panel.idleReason) {
    case "agreed":
    case "concluded": {
      const active = activePanelists(panel);
      const stances = new Map(
        run?.stances?.map(({ participantId, stance }) => [participantId, stance]),
      );
      const agreeing = active.filter((participant) => stances.get(participant.id) === "agree");
      const sat = panel.participants
        .filter(
          (participant) =>
            participant.role === "panelist" &&
            panelSeat(panel, participant.id)?.benched !== undefined,
        )
        .map((participant) => participant.name);
      const satOut = sat.length === 0 ? "" : ` ${sat.join(", ")} sat out.`;
      return panel.idleReason === "agreed" ||
        (active.length > 0 && agreeing.length === active.length)
        ? `Concluded after ${rounds(completed)}: everyone agreed.${satOut}`
        : `Concluded after ${rounds(completed)}: ${agreeing.length} of ${active.length} agreed.${satOut}`;
    }
    case "rounds_done":
      return "Rounds done; no conclusion was written.";
    case "no_replies":
      return "Stopped: not enough participants could reply.";
    default:
      return undefined;
  }
}

/** Notices for a change of panel state: the bench returning, an added round, a pause, an end. */
export function panelTransitionNotices(
  before: OrchestrationV2PanelState,
  after: OrchestrationV2PanelState,
): ReadonlyArray<string> {
  const notices: string[] = [];
  for (const seat of before.seats ?? []) {
    if (seat.benched !== undefined && panelSeat(after, seat.participantId)?.benched === undefined) {
      notices.push(`${nameOf(after, seat.participantId)} is back.`);
    }
  }
  if (
    before.run !== null &&
    after.run !== null &&
    after.run.totalRounds > before.run.totalRounds &&
    after.run.mode === before.run.mode &&
    after.run.roundsCompleted === before.run.roundsCompleted
  ) {
    notices.push(panelRoundAddedNotice(after.run.totalRounds));
  }
  if (after.status === "idle" && after.idleReason === "paused") {
    if (before.status !== "idle" || before.idleReason !== "paused") {
      notices.push(panelPausedNotice(after));
    }
  } else if (before.status === "running" && after.status === "idle") {
    const end = endNotice(after);
    if (end !== undefined) notices.push(end);
  }
  return notices;
}

/** Notices for a settled turn's outcome when there is no reply to read: a bench, a pass, a miss. */
export function panelOutcomeNotices(input: {
  readonly before: OrchestrationV2PanelState;
  readonly after: OrchestrationV2PanelState;
  readonly settled: {
    readonly participantId: string;
    readonly outcome: OrchestrationV2PanelTurnOutcome;
  };
}): ReadonlyArray<string> {
  const { before, after, settled } = input;
  const name = nameOf(after, settled.participantId);
  const bench = panelSeat(after, settled.participantId)?.benched;
  if (bench !== undefined && panelSeat(before, settled.participantId)?.benched === undefined) {
    return [
      bench.reason === "limited"
        ? `${name} is out of quota and sits out the rest of this run.`
        : bench.reason === "unavailable"
          ? `${name} is unavailable and sits out the rest of this run.`
          : `${name} could not reply twice and sits out the rest of this run.`,
    ];
  }
  switch (settled.outcome) {
    case "passed":
      return [`${name} passed.`];
    case "failed":
      return [`${name} could not reply.`];
    case "timed_out":
      return [`${name} was stopped after ${PANEL_PANELIST_REPLY_LIMIT_MS / 60_000} minutes.`];
    case "paused":
      return [`${name} was paused mid-reply and will go again.`];
    default:
      return [];
  }
}
