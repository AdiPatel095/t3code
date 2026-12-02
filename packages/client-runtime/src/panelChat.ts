import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2PanelBenchReason,
  OrchestrationV2PanelContextReset,
  OrchestrationV2PanelParticipant,
  OrchestrationV2PanelStance,
  OrchestrationV2PanelState,
  OrchestrationV2PanelTurn,
  OrchestrationV2Run,
  RunId,
} from "@t3tools/contracts";
import {
  PANEL_AGENT_TURNS_WITHOUT_PERSON,
  PANEL_CODE_AGENT_REPLY_LIMIT_MS,
  PANEL_PANELIST_REPLY_LIMIT_MS,
  panelMentionedParticipantIds,
  panelReplyBudget,
} from "@t3tools/shared/panelChat";
import * as DateTime from "effect/DateTime";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

export type PanelControlAction = "pause" | "pauseNow" | "resume" | "stop" | "continue";

/** A turn that answers a person's or an agent's post rather than taking a round turn. */
function isPostedQuestion(askedBy: string | undefined): boolean {
  return askedBy === "user" || askedBy === "agent";
}

export type PanelStatusKey =
  | "stopping"
  | "pausing_now"
  | "pausing"
  | "paused"
  | "paused_answering"
  | "concluded"
  | "agreed"
  | "rounds_done"
  | "answered"
  | "stopped"
  | "interrupted"
  | "no_replies"
  | "reply"
  | "round_reply"
  | "lookup"
  | "round_lookup"
  | "conclusion";

export interface PanelStatus {
  readonly key: PanelStatusKey;
  /** `name`, `round` and `total` of the speaker the status is about, when there is one. */
  readonly vars: Readonly<Record<string, string | number>>;
  readonly text: string;
  /** The controls to offer, in display order. */
  readonly actions: ReadonlyArray<PanelControlAction>;
  /** A control whose request is landing: show its spinner and disable every control. */
  readonly busy: PanelControlAction | null;
  readonly tone: "default" | "error";
}

type PanelRun = Pick<OrchestrationV2Run, "id" | "ordinal" | "panelTurn">;

function participantLabel(
  participants: ReadonlyArray<OrchestrationV2PanelParticipant>,
  participantId: string | undefined,
  resolve: MFunctionType,
): string {
  const participant = participants.find((candidate) => candidate.id === participantId);
  if (participant === undefined) return "";
  return participant.role === "code_agent" ? resolve(msg("Code agent")) : participant.name;
}

function benchedNames(
  panel: Pick<OrchestrationV2PanelState, "participants" | "seats">,
): ReadonlyArray<string> {
  return panel.participants.flatMap((participant) =>
    participant.role === "panelist" &&
    panel.seats?.some((seat) => seat.participantId === participant.id && seat.benched)
      ? [participant.name]
      : [],
  );
}

function pausedStatus(
  panel: OrchestrationV2PanelState,
  participants: ReadonlyArray<OrchestrationV2PanelParticipant>,
  resolve: MFunctionType,
  unseenPosts: number,
): PanelStatus {
  const name = participantLabel(participants, panel.queue[0]?.participantId, resolve);
  const round = panel.run?.round ?? 0;
  const total = panel.run?.totalRounds ?? 0;
  const vars = { name, round, total };
  const placed = name !== "" && round > 0;
  let text: string;
  switch (panel.pausedBy) {
    case "agent_limit":
      text = resolve(
        msg("Paused: {count} turns ran without a person", {
          count: PANEL_AGENT_TURNS_WITHOUT_PERSON,
        }),
      );
      break;
    case "restart":
      text = placed
        ? resolve(msg("Paused by a restart · round {round} of {total} · next: {name}", vars))
        : resolve(msg("Paused by a restart"));
      break;
    case "agent":
      text = placed
        ? resolve(msg("Paused by an agent · round {round} of {total} · next: {name}", vars))
        : resolve(msg("Paused by an agent"));
      break;
    default:
      text = placed
        ? resolve(msg("Paused · round {round} of {total} · next: {name}", vars))
        : resolve(msg("Paused", { $context: "panel status" }));
  }
  if (unseenPosts > 0) {
    text = resolve(
      msg(
        "{status} · {count, plural, one {{count} new message} other {{count} new messages}} for the panel",
        { status: text, count: unseenPosts },
      ),
    );
  }
  return {
    key: "paused",
    vars,
    text,
    actions: ["resume", "stop"],
    busy: null,
    tone: "default",
  };
}

function concludedText(
  panel: OrchestrationV2PanelState,
  agreedRun: boolean,
  resolve: MFunctionType,
): string {
  const count = panel.run?.roundsCompleted ?? 0;
  const satOut = benchedNames(panel);
  const active = panel.participants.filter(
    (participant) => participant.role === "panelist" && !satOut.includes(participant.name),
  );
  const stances = panel.run?.stances ?? [];
  const agreed = active.filter((participant) =>
    stances.some(
      (position) => position.participantId === participant.id && position.stance === "agree",
    ),
  ).length;
  const text = agreedRun
    ? resolve(
        msg(
          "Concluded after {count, plural, one {{count} round} other {{count} rounds}}: everyone agreed",
          { count },
        ),
      )
    : stances.length > 0
      ? resolve(
          msg(
            "Concluded after {count, plural, one {{count} round} other {{count} rounds}}: {agreed} of {total} agreed",
            { count, agreed, total: active.length },
          ),
        )
      : resolve(
          msg("Concluded after {count, plural, one {{count} round} other {{count} rounds}}", {
            count,
          }),
        );
  return satOut.length === 0
    ? text
    : resolve(msg("{status} · {names} sat out", { status: text, names: satOut.join(", ") }));
}

function idleStatus(panel: OrchestrationV2PanelState, resolve: MFunctionType): PanelStatus {
  const key = panel.idleReason ?? "answered";
  const count = panel.run?.roundsCompleted ?? 0;
  let text: string;
  switch (key) {
    case "concluded":
    case "agreed":
      text = concludedText(panel, key === "agreed", resolve);
      break;
    case "rounds_done":
      text = resolve(
        msg("Rounds done after {count, plural, one {{count} round} other {{count} rounds}}", {
          count,
        }),
      );
      break;
    case "stopped":
      text = resolve(msg("Stopped", { $context: "panel status" }));
      break;
    case "interrupted":
      text = resolve(msg("Interrupted by a restart"));
      break;
    case "no_replies":
      text = resolve(msg("Stopped: not enough participants could reply"));
      break;
    default:
      text = resolve(msg("Waiting for you"));
  }
  return {
    key: key === "paused" ? "answered" : key,
    vars: { count },
    text,
    actions: ["continue"],
    busy: null,
    tone: key === "no_replies" ? "error" : "default",
  };
}

/**
 * The status line and controls of a panel. `pending` is a control request still in flight;
 * `runs` lets a held panel tell an answer to the user apart from a round turn.
 */
export function panelStatus(
  panel: OrchestrationV2PanelState,
  participants: ReadonlyArray<OrchestrationV2PanelParticipant>,
  pending: PanelControlAction | null,
  resolve: MFunctionType = mFallback,
  context: { readonly runs?: ReadonlyArray<PanelRun>; readonly unseenPosts?: number } = {},
): PanelStatus {
  const { current, run } = panel;
  if (pending === "stop" || (panel.status === "idle" && current !== null && !current.pausing)) {
    return {
      key: "stopping",
      vars: {},
      text: resolve(msg("Stopping…")),
      actions: ["stop"],
      busy: "stop",
      tone: "default",
    };
  }
  if (pending === "pauseNow" || current?.pausing === true) {
    return {
      key: "pausing_now",
      vars: {},
      text: resolve(msg("Pausing…")),
      actions: ["pauseNow", "stop"],
      busy: "pauseNow",
      tone: "default",
    };
  }
  if (panel.status === "idle") {
    return panel.idleReason === "paused"
      ? pausedStatus(panel, participants, resolve, context.unseenPosts ?? 0)
      : idleStatus(panel, resolve);
  }

  const participantId = current?.participantId ?? panel.queue[0]?.participantId;
  const name = participantLabel(participants, participantId, resolve);
  const kind = current?.kind ?? panel.queue[0]?.kind;
  const round = current?.round ?? run?.round ?? 0;
  const total = run?.totalRounds ?? 0;
  const vars = { name, round, total };
  const answering =
    current !== null &&
    context.runs?.find((candidate) => candidate.id === current.runId)?.panelTurn?.askedBy ===
      "user";

  if (panel.pauseRequested === true && answering) {
    return {
      key: "paused_answering",
      vars,
      text: resolve(msg("Paused · {name} is answering you", { name })),
      actions: ["stop"],
      busy: null,
      tone: "default",
    };
  }
  if (panel.pauseRequested === true && kind !== "conclusion") {
    return {
      key: "pausing",
      vars,
      text: resolve(msg("Pausing after {name} replies…", { name })),
      actions: ["pauseNow", "resume", "stop"],
      busy: null,
      tone: "default",
    };
  }

  let key: PanelStatusKey;
  let status: string;
  if (kind === "conclusion") {
    key = "conclusion";
    status = resolve(msg("{name} is writing the conclusion", { name }));
  } else if (kind === "lookup") {
    key = round > 0 ? "round_lookup" : "lookup";
    status =
      round > 0
        ? resolve(msg("Round {round} of {total} · Code agent is looking it up", { round, total }))
        : resolve(msg("Code agent is looking it up"));
  } else {
    key = round > 0 ? "round_reply" : "reply";
    status =
      round > 0
        ? resolve(msg("Round {round} of {total} · {name} is replying", { round, total, name }))
        : resolve(msg("{name} is replying", { name }));
  }

  return {
    key,
    vars,
    text:
      panel.pendingPost === null
        ? status
        : resolve(msg("{status} · your message is next", { status })),
    actions: kind === "conclusion" || panel.pendingPost !== null ? ["stop"] : ["pause", "stop"],
    busy: null,
    tone: "default",
  };
}

export type PanelRosterChipState =
  | "waiting"
  | "next"
  | "speaking"
  | "replied"
  | "passed"
  | "benched";

export type PanelSession =
  | { readonly kind: "same"; readonly turns: number }
  | {
      readonly kind: "new";
      readonly round: number;
      readonly reason: OrchestrationV2PanelContextReset;
    };

export interface PanelRosterChip {
  readonly participant: OrchestrationV2PanelParticipant;
  /** 1 to 5 for panelists in speaking order; absent for the code agent. */
  readonly seat?: number;
  readonly state: PanelRosterChipState;
  /** What a speaking chip says. */
  readonly activity?: "replying" | "looking_up" | "running";
  readonly bench?: {
    readonly reason: OrchestrationV2PanelBenchReason;
    readonly detail?: string;
  };
  readonly writesConclusion: boolean;
  readonly session?: PanelSession;
}

function byOrdinal(runs: ReadonlyArray<PanelRun>) {
  return [...runs].sort((left, right) => left.ordinal - right.ordinal);
}

/** Outcomes of the round in progress, newest turn per participant. */
function currentRoundOutcomes(
  round: number,
  sortedRuns: ReadonlyArray<PanelRun>,
): ReadonlyMap<string, "replied" | "passed"> {
  const outcomes = new Map<string, "replied" | "passed">();
  if (round === 0) return outcomes;
  for (let index = sortedRuns.length - 1; index >= 0; index--) {
    const turn = sortedRuns[index]!.panelTurn;
    if (turn === undefined || turn.kind === "lookup") continue;
    if (turn.kind === "conclusion") break;
    if (isPostedQuestion(turn.askedBy) || turn.round === 0) continue;
    if (turn.round !== round) break;
    if (outcomes.has(turn.participantId)) continue;
    if (turn.outcome === "replied" || turn.outcome === "passed") {
      outcomes.set(turn.participantId, turn.outcome);
    }
  }
  return outcomes;
}

function sessionOf(
  participantId: string,
  sortedRuns: ReadonlyArray<PanelRun>,
): PanelSession | undefined {
  let session: PanelSession | undefined;
  for (const run of sortedRuns) {
    const turn = run.panelTurn;
    if (turn?.participantId !== participantId || turn.context === undefined) continue;
    if (turn.context === "full" && turn.contextReset !== undefined) {
      session = { kind: "new", round: turn.round, reason: turn.contextReset };
    } else if (session === undefined || turn.context === "full") {
      session = session?.kind === "new" ? session : { kind: "same", turns: 1 };
    } else if (session.kind === "same") {
      session = { kind: "same", turns: session.turns + 1 };
    }
  }
  return session;
}

/** One chip per participant for the roster strip: panelists in speaking order, then `@code`. */
export function panelRoster(
  panel: Pick<
    OrchestrationV2PanelState,
    "participants" | "status" | "idleReason" | "current" | "queue" | "run"
  > &
    Partial<Pick<OrchestrationV2PanelState, "seats" | "pauseRequested">>,
  runs: ReadonlyArray<PanelRun>,
): ReadonlyArray<PanelRosterChip> {
  const sortedRuns = byOrdinal(runs);
  const outcomes = currentRoundOutcomes(panel.run?.round ?? 0, sortedRuns);
  const speakingId = panel.status === "running" ? panel.current?.participantId : undefined;
  const holding =
    panel.pauseRequested === true || (panel.status === "idle" && panel.idleReason === "paused");
  const nextId = holding ? panel.queue[0]?.participantId : undefined;
  const benchOf = (participantId: string) =>
    panel.seats?.find((seat) => seat.participantId === participantId)?.benched;
  const writerId = panel.participants.find(
    (participant) => participant.role === "panelist" && benchOf(participant.id) === undefined,
  )?.id;
  const panelists = panel.participants.filter((participant) => participant.role === "panelist");
  const ordered = [
    ...panelists,
    ...panel.participants.filter((participant) => participant.role !== "panelist"),
  ];
  return ordered.map((participant) => {
    const bench = benchOf(participant.id);
    const seat = panelists.indexOf(participant) + 1;
    const outcome = outcomes.get(participant.id);
    const state: PanelRosterChipState =
      bench !== undefined
        ? "benched"
        : speakingId === participant.id
          ? "speaking"
          : nextId === participant.id
            ? "next"
            : (outcome ?? "waiting");
    const session = sessionOf(participant.id, sortedRuns);
    return {
      participant,
      ...(seat > 0 ? { seat } : {}),
      state,
      ...(state === "speaking"
        ? {
            activity:
              participant.role === "panelist"
                ? ("replying" as const)
                : participant.access === "run"
                  ? ("running" as const)
                  : ("looking_up" as const),
          }
        : {}),
      ...(bench === undefined
        ? {}
        : {
            bench: {
              reason: bench.reason,
              ...(bench.detail === undefined ? {} : { detail: bench.detail }),
            },
          }),
      writesConclusion: participant.id === writerId,
      ...(session === undefined ? {} : { session }),
    };
  });
}

export interface PanelTimelineLine {
  readonly label: string;
  readonly detail?: string;
  readonly tone?: "danger";
}

export interface PanelConclusionOutcome {
  readonly everyone: boolean;
  readonly agreed: number;
  readonly total: number;
  readonly satOut: ReadonlyArray<string>;
}

export interface PanelTimelineAnnotation {
  readonly speaker: OrchestrationV2PanelParticipant;
  /** 1 to 5 for panelists in speaking order; absent for the code agent. */
  readonly seat?: number;
  readonly roundStart?: { readonly round: number; readonly total: number };
  readonly conclusion?: true;
  readonly conclusionOutcome?: PanelConclusionOutcome;
  readonly outcomeLine?: PanelTimelineLine;
  readonly lookupLine?: PanelTimelineLine;
  readonly askedBy?: string;
  readonly passed: boolean;
  readonly stance?: OrchestrationV2PanelStance;
  /** Why this turn started a new session; absent when it continued the participant's own. */
  readonly contextReset?: OrchestrationV2PanelContextReset;
  readonly durationMs?: number;
  /** The turn is still running. */
  readonly live?: true;
}

const SITS_OUT_OUTCOMES = new Set<OrchestrationV2PanelTurn["outcome"]>(["limited", "unavailable"]);
const MISSED_OUTCOMES = new Set<OrchestrationV2PanelTurn["outcome"]>(["failed", "timed_out"]);

function outcomeLine(
  turn: OrchestrationV2PanelTurn,
  speaker: OrchestrationV2PanelParticipant,
  missesInARow: number,
  resolve: MFunctionType,
): PanelTimelineLine | undefined {
  const { name } = speaker;
  const detail = turn.outcomeDetail;
  const benched = missesInARow >= 2;
  switch (turn.outcome) {
    case "passed":
      return { label: resolve(msg("{name} passed", { name })) };
    case "failed":
      return {
        label: benched
          ? resolve(msg("{name} could not reply twice · sits out this run", { name }))
          : resolve(msg("{name} could not reply", { name })),
        tone: "danger",
        ...(detail ? { detail } : {}),
      };
    case "limited":
      return {
        label: resolve(msg("{name} is out of quota · sits out this run", { name })),
        tone: "danger",
        ...(detail ? { detail } : {}),
      };
    case "unavailable":
      return {
        label: resolve(msg("{name} is unavailable · sits out this run", { name })),
        tone: "danger",
      };
    case "timed_out": {
      const minutes =
        (speaker.role === "code_agent"
          ? PANEL_CODE_AGENT_REPLY_LIMIT_MS
          : PANEL_PANELIST_REPLY_LIMIT_MS) / 60_000;
      return benched
        ? {
            label: resolve(
              msg(
                "{name} was stopped after {minutes, plural, one {{minutes} minute} other {{minutes} minutes}} · sits out this run",
                { name, minutes },
              ),
            ),
            tone: "danger",
          }
        : {
            label: resolve(
              msg(
                "{name} was stopped after {minutes, plural, one {{minutes} minute} other {{minutes} minutes}}",
                { name, minutes },
              ),
            ),
          };
    }
    case "paused":
      return { label: resolve(msg("{name} was paused mid-reply · goes again", { name })) };
    case "stopped":
      return { label: resolve(msg("{name} was stopped", { name })) };
    default:
      return undefined;
  }
}

/** Positions in the run a conclusion closes: each panelist's newest stance, pass or bench. */
function conclusionOutcome(
  turns: ReadonlyArray<OrchestrationV2PanelTurn>,
  participants: ReadonlyMap<string, OrchestrationV2PanelParticipant>,
  panelistIds: ReadonlyArray<string>,
): PanelConclusionOutcome {
  const latest = new Map<string, OrchestrationV2PanelTurn>();
  const misses = new Map<string, number>();
  for (const turn of turns) {
    if (turn.kind !== "reply" || isPostedQuestion(turn.askedBy)) continue;
    latest.set(turn.participantId, turn);
    misses.set(
      turn.participantId,
      MISSED_OUTCOMES.has(turn.outcome) ? (misses.get(turn.participantId) ?? 0) + 1 : 0,
    );
  }
  const satOut = panelistIds.filter((id) => {
    const turn = latest.get(id);
    return (
      turn !== undefined && (SITS_OUT_OUTCOMES.has(turn.outcome) || (misses.get(id) ?? 0) >= 2)
    );
  });
  const active = panelistIds.filter((id) => !satOut.includes(id));
  const agreed = active.filter((id) => {
    const turn = latest.get(id);
    return turn?.stance === "agree" || turn?.outcome === "passed";
  }).length;
  return {
    everyone: active.length > 0 && agreed === active.length,
    agreed,
    total: active.length,
    satOut: satOut.flatMap((id) => {
      const participant = participants.get(id);
      return participant === undefined ? [] : [participant.name];
    }),
  };
}

export function panelTimelineAnnotations(
  runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "ordinal" | "panelTurn" | "requestedAt"> &
      Partial<Pick<OrchestrationV2Run, "startedAt" | "completedAt">>
  >,
  panel: Pick<OrchestrationV2PanelState, "participants"> &
    Partial<Pick<OrchestrationV2PanelState, "idleReason">>,
  resolve: MFunctionType = mFallback,
  posts: ReadonlyArray<
    Pick<OrchestrationV2ConversationMessage, "role" | "runId" | "createdAt">
  > = [],
): ReadonlyMap<RunId, PanelTimelineAnnotation> {
  const participants = new Map(
    panel.participants.map((participant) => [participant.id, participant]),
  );
  const panelistIds = panel.participants.flatMap((participant) =>
    participant.role === "panelist" ? [participant.id] : [],
  );
  const annotations = new Map<RunId, PanelTimelineAnnotation>();
  const postTimes = posts
    .filter((post) => post.role === "user" && post.runId === null)
    .map((post) => DateTime.toEpochMillis(post.createdAt))
    .sort((left, right) => left - right);
  const sorted = [...runs].sort((left, right) => left.ordinal - right.ordinal);
  let lastConclusionId: RunId | undefined;
  for (const run of sorted) if (run.panelTurn?.kind === "conclusion") lastConclusionId = run.id;
  const misses = new Map<string, number>();
  let runTurns: OrchestrationV2PanelTurn[] = [];
  let postIndex = 0;
  let previousRequestedAt = -Infinity;
  let previous: OrchestrationV2PanelTurn | undefined;
  let repliesInRound = 0;
  for (const run of sorted) {
    const turn = run.panelTurn;
    if (turn === undefined) continue;
    const requestedAt = DateTime.toEpochMillis(run.requestedAt);
    let newPost = false;
    while (postIndex < postTimes.length) {
      const postAt = postTimes[postIndex]!;
      if (postAt > requestedAt) break;
      postIndex++;
      if (postAt > previousRequestedAt) newPost = true;
    }
    previousRequestedAt = requestedAt;
    const isReply =
      turn.kind === "reply" &&
      turn.totalRounds > 0 &&
      turn.round > 0 &&
      !isPostedQuestion(turn.askedBy);
    // Before v2 a post restarted the rounds; a v2 turn records its context and a post joins.
    const restartedByPost = newPost && turn.context === undefined;
    const roundStart =
      isReply &&
      (previous?.round !== turn.round ||
        previous.kind === "conclusion" ||
        previous.outcome === "stopped" ||
        previous.outcome === "interrupted" ||
        repliesInRound === panelistIds.length ||
        restartedByPost);
    if (roundStart) repliesInRound = 0;
    if (isReply) repliesInRound++;
    if (isReply || turn.kind === "conclusion") previous = turn;
    const missesInARow = MISSED_OUTCOMES.has(turn.outcome)
      ? (misses.get(turn.participantId) ?? 0) + 1
      : turn.outcome === "replied" || turn.outcome === "passed"
        ? 0
        : (misses.get(turn.participantId) ?? 0);
    misses.set(turn.participantId, missesInARow);
    const speaker = participants.get(turn.participantId);
    if (turn.kind === "conclusion") {
      const outcome =
        speaker === undefined ? undefined : conclusionOutcome(runTurns, participants, panelistIds);
      runTurns = [];
      if (speaker === undefined || outcome === undefined) continue;
      annotations.set(run.id, {
        speaker,
        ...seatOf(speaker, panelistIds),
        passed: turn.outcome === "passed",
        conclusion: true,
        conclusionOutcome:
          run.id === lastConclusionId && panel.idleReason === "agreed"
            ? { ...outcome, everyone: true, agreed: outcome.total }
            : outcome,
        ...timing(run),
        ...lineOf(turn, speaker, missesInARow, resolve),
      });
      continue;
    }
    runTurns.push(turn);
    if (speaker === undefined) continue;
    const askingParticipant =
      turn.askedBy === undefined ? undefined : participants.get(turn.askedBy);
    const askedBy =
      turn.askedBy === "user"
        ? resolve(msg("asked by you"))
        : turn.askedBy === "agent"
          ? resolve(msg("asked by the agent"))
          : askingParticipant === undefined
            ? undefined
            : resolve(msg("asked by {name}", { name: askingParticipant.name }));
    annotations.set(run.id, {
      speaker,
      ...seatOf(speaker, panelistIds),
      passed: turn.outcome === "passed",
      ...(roundStart ? { roundStart: { round: turn.round, total: turn.totalRounds } } : {}),
      ...lineOf(turn, speaker, missesInARow, resolve),
      ...(askedBy === undefined ? {} : { askedBy }),
      ...(turn.stance === undefined ? {} : { stance: turn.stance }),
      ...(turn.contextReset === undefined ? {} : { contextReset: turn.contextReset }),
      ...timing(run),
      ...(turn.lookup === "limit_reached"
        ? {
            lookupLine: {
              label: resolve(msg("Code agent not called")),
              detail: resolve(msg("2 lookups already used this round")),
            },
          }
        : {}),
    });
  }
  return annotations;
}

function seatOf(
  speaker: OrchestrationV2PanelParticipant,
  panelistIds: ReadonlyArray<string>,
): { readonly seat?: number } {
  const seat = panelistIds.indexOf(speaker.id) + 1;
  return seat > 0 ? { seat } : {};
}

function lineOf(
  turn: OrchestrationV2PanelTurn,
  speaker: OrchestrationV2PanelParticipant,
  missesInARow: number,
  resolve: MFunctionType,
): { readonly outcomeLine?: PanelTimelineLine } {
  const line = outcomeLine(turn, speaker, missesInARow, resolve);
  return line === undefined ? {} : { outcomeLine: line };
}

function timing(
  run: Partial<Pick<OrchestrationV2Run, "startedAt" | "completedAt">>,
): Pick<PanelTimelineAnnotation, "durationMs" | "live"> {
  if (run.startedAt == null) return {};
  if (run.completedAt == null) return { live: true };
  return {
    durationMs: Math.max(
      0,
      DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(run.startedAt),
    ),
  };
}

export function panelContinueTooltip(
  { participants, rounds }: Pick<OrchestrationV2PanelState, "participants" | "rounds">,
  resolve: MFunctionType = mFallback,
): string {
  const count = panelReplyBudget(
    participants.filter((participant) => participant.role === "panelist").length,
    rounds,
  );
  return resolve(
    msg(
      "Runs {rounds, plural, one {{rounds} more round} other {{rounds} more rounds}}: up to {count, plural, one {{count} reply} other {{count} replies}}.",
      { rounds, count },
    ),
  );
}

export function panelSendTooltip(
  text: string,
  panel: Pick<OrchestrationV2PanelState, "participants" | "rounds"> &
    Partial<Pick<OrchestrationV2PanelState, "status" | "idleReason">>,
  resolve: MFunctionType = mFallback,
): string {
  const { participants, rounds } = panel;
  const addressedIds = panelMentionedParticipantIds(text, participants);
  const names = addressedIds
    .flatMap((id) => {
      const participant = participants.find((candidate) => candidate.id === id);
      return participant === undefined ? [] : [participant.name];
    })
    .join(", ");
  const running = panel.status === "running";
  const paused = panel.status === "idle" && panel.idleReason === "paused";
  if (names) {
    return running
      ? resolve(msg("Ask {names}: they answer next", { names }))
      : paused
        ? resolve(msg("Ask {names} now: the panel stays paused", { names }))
        : resolve(msg("Send to {names}", { names }));
  }
  return running
    ? resolve(msg("Send to everyone: joins this run"))
    : paused
      ? resolve(msg("Send to everyone: read when the panel resumes"))
      : resolve(
          msg(
            "Send to everyone: starts {rounds, plural, one {{rounds} round} other {{rounds} rounds}}",
            { rounds },
          ),
        );
}

export function panelParticipantMenuItems(
  panel: Pick<OrchestrationV2PanelState, "participants">,
  query: string,
  resolve: MFunctionType = mFallback,
) {
  const search = query.trim().toLowerCase();
  return panel.participants.flatMap((participant) => {
    const label = participant.role === "code_agent" ? resolve(msg("Code agent")) : participant.name;
    const description = `@${participant.handle}`;
    return description.toLowerCase().includes(search) || label.toLowerCase().includes(search)
      ? [
          {
            id: `panel-participant:${participant.id}`,
            type: "panel-participant" as const,
            participant,
            label,
            description,
          },
        ]
      : [];
  });
}
