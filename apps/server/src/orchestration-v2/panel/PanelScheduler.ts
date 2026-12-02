import type {
  MessageId,
  OrchestrationV2PanelIdleReason,
  OrchestrationV2PanelPausedBy,
  OrchestrationV2PanelQueuedTurn,
  OrchestrationV2PanelRunOfRounds,
  OrchestrationV2PanelSeat,
  OrchestrationV2PanelStance,
  OrchestrationV2PanelState,
  OrchestrationV2PanelTurnKind,
  OrchestrationV2PanelTurnOutcome,
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2RunStatus,
  RunId,
} from "@t3tools/contracts";
import {
  isPanelPass,
  PANEL_LOOKUPS_PER_ROUND,
  PANEL_MAX_RUN_ROUNDS,
} from "@t3tools/shared/panelChat";

export type PanelActor = "person" | "agent";

export type PanelSettledTurn = {
  readonly participantId: string;
  readonly kind: OrchestrationV2PanelTurnKind;
  readonly outcome: OrchestrationV2PanelTurnOutcome;
  readonly codeCallout: boolean;
  readonly askedBy?: string | undefined;
  readonly stance?: OrchestrationV2PanelStance | undefined;
  /** Ordinal of the settled run; a replied or passed turn moves the seat's delta bound to it. */
  readonly runOrdinal?: number | undefined;
  readonly detail?: string | undefined;
  /** The turn as it was queued; a pause puts it back at the head. */
  readonly requeue?: OrchestrationV2PanelQueuedTurn | undefined;
};

export type PanelDecision = {
  readonly state: OrchestrationV2PanelState;
  readonly next: OrchestrationV2PanelQueuedTurn | null;
  readonly lookup?: "requested" | "limit_reached";
};

const BENCH_AFTER_MISSES = 2;

export function panelSeat(
  state: OrchestrationV2PanelState,
  participantId: string,
): OrchestrationV2PanelSeat | undefined {
  return state.seats?.find((seat) => seat.participantId === participantId);
}

export function withPanelSeat(
  state: OrchestrationV2PanelState,
  participantId: string,
  update: (seat: OrchestrationV2PanelSeat) => OrchestrationV2PanelSeat,
): OrchestrationV2PanelState {
  const seats = state.seats ?? [];
  const index = seats.findIndex((seat) => seat.participantId === participantId);
  const updated = update(index === -1 ? { participantId } : seats[index]!);
  return {
    ...state,
    seats:
      index === -1 ? [...seats, updated] : seats.map((seat, i) => (i === index ? updated : seat)),
  };
}

function isPanelBenched(state: OrchestrationV2PanelState, participantId: string): boolean {
  return panelSeat(state, participantId)?.benched !== undefined;
}

export function activePanelists(state: OrchestrationV2PanelState) {
  return state.participants.filter(
    (participant) => participant.role === "panelist" && !isPanelBenched(state, participant.id),
  );
}

/** A turn asked for by a post: it runs ahead of the rounds and does not count toward them. */
function isPanelInterjection(turn: Pick<OrchestrationV2PanelQueuedTurn, "askedBy">) {
  return turn.askedBy === "user" || turn.askedBy === "agent";
}

function withoutPause(state: OrchestrationV2PanelState): OrchestrationV2PanelState {
  const { pauseRequested: _requested, pausedBy: _by, ...rest } = state;
  return rest;
}

function paused(state: OrchestrationV2PanelState): OrchestrationV2PanelState {
  const { pauseRequested: _requested, ...rest } = state;
  return {
    ...rest,
    status: "idle",
    idleReason: "paused",
    current: null,
    pausedBy: state.pausedBy ?? "person",
  };
}

function takeNext(state: OrchestrationV2PanelState): PanelDecision {
  const [next, ...queue] = state.queue;
  if (next === undefined) return { state, next: null };
  // While a pause is pending, only a person's question may still be answered.
  if (state.pauseRequested === true && next.askedBy !== "user") {
    return { state: paused(state), next: null };
  }
  const { run } = state;
  return {
    state: {
      ...state,
      queue,
      run:
        run === null || next.askedBy !== undefined || run.round === next.round
          ? run
          : { ...run, round: next.round, roundReplied: false, roundAllPassed: true },
    },
    next,
  };
}

function endRun(
  state: OrchestrationV2PanelState,
  idleReason: OrchestrationV2PanelIdleReason,
): PanelDecision {
  return {
    state: {
      ...withoutPause(state),
      status: "idle",
      idleReason,
      queue: [],
      current: null,
      pendingPost: null,
    },
    next: null,
  };
}

function speakingOrder(state: OrchestrationV2PanelState, after: string | null) {
  const roster = activePanelists(state);
  const afterIndex = roster.findIndex((participant) => participant.id === after) + 1;
  return [...roster.slice(afterIndex), ...roster.slice(0, afterIndex)];
}

function startOpenRun(state: OrchestrationV2PanelState): PanelDecision {
  if (state.current !== null) return { state, next: null };
  // Each new run tries a benched participant once more; one more miss benches it again.
  const seats = state.seats?.map((seat) => {
    if (seat.benched === undefined) return seat;
    const { benched: _benched, ...rest } = seat;
    return { ...rest, misses: BENCH_AFTER_MISSES - 1 };
  });
  const reopened: OrchestrationV2PanelState = {
    ...withoutPause(state),
    ...(seats === undefined ? {} : { seats }),
  };
  const order = speakingOrder(reopened, reopened.cursor);
  const queue: OrchestrationV2PanelQueuedTurn[] = [];
  for (let round = 1; round <= reopened.rounds; round++) {
    for (const participant of order) {
      queue.push({ participantId: participant.id, kind: "reply", round });
    }
  }
  const running: OrchestrationV2PanelState = {
    ...reopened,
    status: "running",
    idleReason: null,
    run: {
      mode: "open",
      totalRounds: reopened.rounds,
      round: 1,
      roundReplied: false,
      roundAllPassed: true,
      agreed: false,
      roundsCompleted: 0,
    },
    queue,
    pendingPost: null,
    lookupsThisRound: 0,
  };
  if (queue.length === 0) return endRun(running, "no_replies");
  return takeNext(running);
}

export function openRunOfRounds(state: OrchestrationV2PanelState): PanelDecision {
  return state.status === "idle" && state.idleReason !== "paused"
    ? startOpenRun(state)
    : { state, next: null };
}

function interjections(
  state: OrchestrationV2PanelState,
  mentionedIds: ReadonlyArray<string>,
  messageId: MessageId,
  by: PanelActor,
  round: number,
): OrchestrationV2PanelQueuedTurn[] {
  const mentioned = new Set(mentionedIds);
  const targets = state.participants.filter((participant) => mentioned.has(participant.id));
  const code = targets.find((participant) => participant.role === "code_agent");
  const panelists = targets.filter((participant) => participant.role === "panelist");
  const request = { type: "message", messageId } as const;
  return (code === undefined ? panelists : [code, ...panelists]).map((participant) => ({
    participantId: participant.id,
    kind: participant.role === "code_agent" ? "lookup" : "reply",
    round,
    askedBy: by === "agent" ? "agent" : "user",
    request,
  }));
}

/** Answers go to the head of the queue, after answers already waiting there. */
function withInterjections(
  state: OrchestrationV2PanelState,
  turns: ReadonlyArray<OrchestrationV2PanelQueuedTurn>,
): OrchestrationV2PanelState {
  const waiting = state.queue.findIndex((turn) => !isPanelInterjection(turn));
  const head = waiting === -1 ? state.queue.length : waiting;
  return {
    ...state,
    queue: [...state.queue.slice(0, head), ...turns, ...state.queue.slice(head)],
  };
}

/**
 * A post in the final round would reach only the last speakers and the conclusion writer, so it
 * adds one round for everyone, up to `PANEL_MAX_RUN_ROUNDS`.
 */
function withRoundForPost(state: OrchestrationV2PanelState): OrchestrationV2PanelState {
  const { run } = state;
  if (run === null || state.current?.kind === "conclusion") return state;
  const queuedReplies = new Set(
    state.queue
      .filter((turn) => turn.kind === "reply" && turn.askedBy === undefined)
      .map((turn) => turn.participantId),
  );
  const active = activePanelists(state);
  if (active.every((participant) => queuedReplies.has(participant.id))) {
    return state;
  }
  // The next round after the current one: after the final round, or after an all-PASS round ended
  // the rounds early.
  const round = run.round + 1;
  if (round > PANEL_MAX_RUN_ROUNDS) return state;
  const lastQueued = state.queue.findLast(
    (turn) => turn.kind === "reply" && turn.askedBy === undefined,
  );
  const speaking = state.current?.kind === "reply" ? state.current.participantId : undefined;
  const order = speakingOrder(state, lastQueued?.participantId ?? speaking ?? state.cursor);
  // The discussion reopens, so an earlier agreement and earlier final positions no longer hold.
  const { stances: _stances, ...reopened } = run;
  return {
    ...state,
    run: { ...reopened, totalRounds: Math.max(run.totalRounds, round), agreed: false },
    queue: [
      ...state.queue.filter((turn) => turn.kind !== "conclusion"),
      ...order.map((participant) => ({
        participantId: participant.id,
        kind: "reply" as const,
        round,
      })),
    ],
  };
}

function answerFinishedPanel(state: OrchestrationV2PanelState, post: PanelPost): PanelDecision {
  const turns = interjections(state, post.mentionedParticipantIds, post.messageId, post.by, 0);
  if (turns.length === 0) return startOpenRun(state);
  return takeNext({
    ...withoutPause(state),
    status: "running",
    idleReason: null,
    queue: turns,
    pendingPost: null,
    lookupsThisRound: 0,
  });
}

function startPost(
  state: OrchestrationV2PanelState,
  post: NonNullable<OrchestrationV2PanelState["pendingPost"]>,
): PanelDecision {
  return post.mentionedParticipantIds.length > 0
    ? answerFinishedPanel({ ...state, pendingPost: null }, { ...post, by: "person" })
    : startOpenRun({ ...state, pendingPost: null });
}

export type PanelPost = {
  readonly messageId: MessageId;
  readonly mentionedParticipantIds: ReadonlyArray<string>;
  readonly by: PanelActor;
};

/**
 * A post joins the panel where it stands. During a run it reaches everyone in their next turn
 * and addressed participants answer next; on a finished panel it starts rounds or gets answers.
 */
export function recordPost(state: OrchestrationV2PanelState, post: PanelPost): PanelDecision {
  const pending = {
    messageId: post.messageId,
    mentionedParticipantIds: post.mentionedParticipantIds,
  };
  const stopping = state.status === "idle" && state.current !== null;
  const concluding = state.status === "running" && state.current?.kind === "conclusion";
  const answering =
    state.status === "running" && state.current !== null && state.current.round === 0;
  if (stopping || concluding || (answering && post.mentionedParticipantIds.length === 0)) {
    return { state: { ...state, pendingPost: pending }, next: null };
  }
  const addressed = post.mentionedParticipantIds.length > 0;
  if (state.status === "running") {
    if (answering) {
      return {
        state: withInterjections(
          state,
          interjections(state, post.mentionedParticipantIds, post.messageId, post.by, 0),
        ),
        next: null,
      };
    }
    const round = state.run?.round ?? 0;
    return {
      state: addressed
        ? withInterjections(
            state,
            interjections(state, post.mentionedParticipantIds, post.messageId, post.by, round),
          )
        : withRoundForPost(state),
      next: null,
    };
  }
  if (state.idleReason === "paused") {
    if (!addressed) return { state: withRoundForPost(state), next: null };
    const queued = withInterjections(
      state,
      interjections(
        state,
        post.mentionedParticipantIds,
        post.messageId,
        post.by,
        state.run?.round ?? 0,
      ),
    );
    // A person's question is answered while the panel stays paused; an agent's waits for resume.
    if (post.by === "agent") return { state: queued, next: null };
    return takeNext({ ...queued, status: "running", idleReason: null, pauseRequested: true });
  }
  return addressed ? answerFinishedPanel(state, post) : startOpenRun(state);
}

export function pausePanel(
  state: OrchestrationV2PanelState,
  input: { readonly by: OrchestrationV2PanelPausedBy; readonly now: boolean },
): PanelDecision {
  if (state.status !== "running") return { state, next: null };
  // A conclusion has nothing left to hold, so the run ends normally.
  if (state.current?.kind === "conclusion") return { state, next: null };
  const pausing = { ...state, pauseRequested: true, pausedBy: input.by };
  if (state.current === null) return { state: paused(pausing), next: null };
  return {
    state: input.now ? { ...pausing, current: { ...state.current, pausing: true } } : pausing,
    next: null,
  };
}

/** Continues a paused panel's queue, or cancels a pause that has not landed yet. */
export function resumePanel(state: OrchestrationV2PanelState): PanelDecision {
  if (state.status === "running") {
    if (state.pauseRequested !== true || state.current?.pausing === true) {
      return { state, next: null };
    }
    return { state: withoutPause(state), next: null };
  }
  if (state.idleReason !== "paused" || state.current !== null) return { state, next: null };
  const running: OrchestrationV2PanelState = {
    ...withoutPause(state),
    status: "running",
    idleReason: null,
  };
  return running.queue.length === 0 ? finishRun(running) : takeNext(running);
}

/** Holds the queue with `next` back at its head, for example when the agent guard trips. */
export function holdPanel(
  state: OrchestrationV2PanelState,
  next: OrchestrationV2PanelQueuedTurn,
  by: OrchestrationV2PanelPausedBy,
): OrchestrationV2PanelState {
  return paused({ ...state, queue: [next, ...state.queue], pausedBy: by });
}

function queueConclusion(
  state: OrchestrationV2PanelState,
  round: number,
): OrchestrationV2PanelState {
  const writer = activePanelists(state)[0];
  if (writer === undefined) return state;
  return {
    ...state,
    queue: [...state.queue, { participantId: writer.id, kind: "conclusion", round }],
  };
}

/** Every active panelist's latest final-round position is agree. */
function everyoneAgrees(state: OrchestrationV2PanelState, run: OrchestrationV2PanelRunOfRounds) {
  const stances = new Map(run.stances?.map(({ participantId, stance }) => [participantId, stance]));
  const active = activePanelists(state);
  return (
    active.length > 0 && active.every((participant) => stances.get(participant.id) === "agree")
  );
}

function concludeRun(state: OrchestrationV2PanelState, round: number): PanelDecision {
  const { run } = state;
  if (run === null) return endRun(state, "no_replies");
  const concluding = queueConclusion(
    { ...state, queue: [], run: { ...run, agreed: run.agreed || everyoneAgrees(state, run) } },
    round,
  );
  return concluding.queue.length === 0 ? endRun(concluding, "rounds_done") : takeNext(concluding);
}

/** Ends a run whose queue ran out: a conclusion when a round completed, else no replies. */
function finishRun(state: OrchestrationV2PanelState): PanelDecision {
  const { run } = state;
  if (run === null) return endRun(state, "no_replies");
  return run.roundsCompleted > 0 ? concludeRun(state, run.round) : endRun(state, "no_replies");
}

function endOfRoundWithoutReplies(
  state: OrchestrationV2PanelState,
  run: OrchestrationV2PanelRunOfRounds,
): PanelDecision {
  if (!run.roundAllPassed && run.roundsCompleted === 0) return endRun(state, "no_replies");
  return concludeRun({ ...state, run: { ...run, agreed: run.roundAllPassed } }, run.round);
}

function withStance(
  run: OrchestrationV2PanelRunOfRounds,
  participantId: string,
  stance: OrchestrationV2PanelStance | undefined,
): OrchestrationV2PanelRunOfRounds {
  if (stance === undefined) return run;
  const stances = (run.stances ?? []).filter((entry) => entry.participantId !== participantId);
  return { ...run, stances: [...stances, { participantId, stance }] };
}

function advance(
  state: OrchestrationV2PanelState,
  settled: PanelSettledTurn,
  panelistReply: boolean,
  round: number,
): PanelDecision {
  if (state.pendingPost !== null) return startPost(state, state.pendingPost);
  const { run } = state;
  if (settled.kind === "conclusion") {
    return endRun(
      state,
      settled.outcome === "replied" ? (run?.agreed ? "agreed" : "concluded") : "rounds_done",
    );
  }
  // An answer on a finished panel keeps the last run's summary and ends when its queue is done.
  if (round === 0) {
    return state.queue.length > 0
      ? takeNext(state)
      : endRun({ ...state, lookupsThisRound: 0 }, "answered");
  }
  if (run === null) return endRun(state, "no_replies");
  if (!panelistReply || isPanelInterjection(settled)) {
    return state.queue.length > 0 ? takeNext(state) : finishRun(state);
  }
  // Benching can leave fewer than two panelists to discuss with: the rounds stop there.
  if (activePanelists(state).length < 2) {
    const stopped = {
      ...state,
      queue: state.queue.filter((turn) => turn.kind === "lookup" || isPanelInterjection(turn)),
      run: {
        ...run,
        roundsCompleted:
          run.roundsCompleted + (run.roundReplied || settled.outcome === "replied" ? 1 : 0),
      },
    };
    return stopped.queue.length > 0 ? takeNext(stopped) : finishRun(stopped);
  }

  const finalRound = round === run.totalRounds;
  const roundRun = withStance(
    {
      ...run,
      roundReplied: run.roundReplied || settled.outcome === "replied",
      roundAllPassed: run.roundAllPassed && settled.outcome === "passed",
    },
    settled.participantId,
    finalRound ? (settled.outcome === "passed" ? "agree" : settled.stance) : undefined,
  );
  const withOutcome = { ...state, run: roundRun };
  const nextReply = state.queue.find((turn) => turn.kind === "reply" && turn.askedBy === undefined);
  if (nextReply?.round === round) return takeNext(withOutcome);

  const endOfRound = { ...withOutcome, lookupsThisRound: 0 };
  if (!roundRun.roundReplied) return endOfRoundWithoutReplies(endOfRound, roundRun);
  const completed = {
    ...endOfRound,
    run: { ...roundRun, roundsCompleted: roundRun.roundsCompleted + 1 },
  };
  if (nextReply !== undefined) return takeNext(completed);
  const concluding = queueConclusion(
    {
      ...completed,
      run: {
        ...completed.run,
        agreed: completed.run.agreed || everyoneAgrees(completed, completed.run),
      },
    },
    round,
  );
  return concluding.queue.length === 0 ? endRun(concluding, "rounds_done") : takeNext(concluding);
}

function isPanelistReply(
  state: OrchestrationV2PanelState,
  turn: Pick<PanelSettledTurn, "kind" | "participantId">,
): boolean {
  return (
    turn.kind === "reply" &&
    state.participants.some(
      (participant) => participant.id === turn.participantId && participant.role === "panelist",
    )
  );
}

/** Records a settled turn on its seat: the delta bound, misses and the bench. */
function withSettledSeat(
  state: OrchestrationV2PanelState,
  settled: PanelSettledTurn,
): OrchestrationV2PanelState {
  const { outcome, participantId } = settled;
  if (outcome === "stopped" || outcome === "interrupted" || outcome === "paused") return state;
  const benchedBefore = isPanelBenched(state, participantId);
  const updated = withPanelSeat(state, participantId, (seat) => {
    if (outcome === "replied" || outcome === "passed") {
      const { misses: _misses, ...rest } = seat;
      return {
        ...rest,
        ...(settled.runOrdinal === undefined ? {} : { throughRunOrdinal: settled.runOrdinal }),
      };
    }
    if (outcome === "limited" || outcome === "unavailable") {
      return {
        ...seat,
        benched: {
          reason: outcome,
          ...(settled.detail === undefined ? {} : { detail: settled.detail.slice(0, 300) }),
        },
      };
    }
    const misses = (seat.misses ?? 0) + 1;
    return misses >= BENCH_AFTER_MISSES
      ? { ...seat, misses, benched: { reason: outcome === "timed_out" ? "timed_out" : "failed" } }
      : { ...seat, misses };
  });
  if (benchedBefore || !isPanelBenched(updated, participantId)) return updated;
  const writer = activePanelists(updated)[0];
  return {
    ...updated,
    queue: updated.queue.flatMap((turn) => {
      if (turn.participantId !== participantId) return [turn];
      if (turn.kind !== "conclusion" || writer === undefined) return [];
      return [{ ...turn, participantId: writer.id }];
    }),
  };
}

export function settleTurn(
  state: OrchestrationV2PanelState,
  settled: PanelSettledTurn,
  settledRunId: RunId,
): PanelDecision {
  if (state.current?.runId !== settledRunId) return { state, next: null };
  const { round } = state.current;
  const panelistReply = isPanelistReply(state, settled);
  let afterTurn: OrchestrationV2PanelState = withSettledSeat(
    {
      ...state,
      cursor: panelistReply ? settled.participantId : state.cursor,
      current: null,
    },
    settled,
  );
  if (state.status === "idle") {
    return afterTurn.pendingPost !== null
      ? startPost(afterTurn, afterTurn.pendingPost)
      : { state: afterTurn, next: null };
  }
  if (settled.outcome === "paused") {
    const requeue = settled.requeue ?? {
      participantId: settled.participantId,
      kind: settled.kind,
      round,
    };
    return { state: paused({ ...afterTurn, queue: [requeue, ...afterTurn.queue] }), next: null };
  }
  if (settled.outcome === "stopped") return endRun(afterTurn, "stopped");

  let lookup: PanelDecision["lookup"];
  if (panelistReply && settled.outcome === "replied" && settled.codeCallout) {
    const code = afterTurn.participants.find(
      (participant) =>
        participant.role === "code_agent" && !isPanelBenched(afterTurn, participant.id),
    );
    if (code !== undefined) {
      if (afterTurn.lookupsThisRound >= PANEL_LOOKUPS_PER_ROUND) {
        lookup = "limit_reached";
      } else {
        lookup = "requested";
        afterTurn = {
          ...afterTurn,
          lookupsThisRound: afterTurn.lookupsThisRound + 1,
          queue: [
            {
              participantId: code.id,
              kind: "lookup",
              round,
              askedBy: settled.participantId,
              request: { type: "run", runId: settledRunId },
            },
            ...afterTurn.queue,
          ],
        };
      }
    }
  }
  const decision = advance(afterTurn, settled, panelistReply, round);
  return lookup === undefined ? decision : { ...decision, lookup };
}

/** After a restart a running panel pauses, with the interrupted turn back at the head. */
export function recover(
  state: OrchestrationV2PanelState,
  requeue?: OrchestrationV2PanelQueuedTurn,
): OrchestrationV2PanelState {
  if (state.status === "idle") return state;
  const queue = requeue === undefined ? state.queue : [requeue, ...state.queue];
  // A pause someone already asked for keeps its author; otherwise the restart paused it.
  const pausedBy = state.pauseRequested === true ? (state.pausedBy ?? "person") : "restart";
  return paused({ ...state, queue, pendingPost: null, pausedBy });
}

export function classifyTurn(input: {
  readonly kind: OrchestrationV2PanelTurnKind;
  readonly runStatus: OrchestrationV2RunStatus;
  readonly timedOut: boolean;
  readonly pausing?: boolean;
  readonly assistantText: string;
  readonly failure: {
    readonly class: OrchestrationV2ProviderFailureClass;
    readonly code: string | null;
    readonly message: string;
  } | null;
}): { readonly outcome: OrchestrationV2PanelTurnOutcome; readonly detail?: string } {
  if (input.timedOut) return { outcome: "timed_out" };
  switch (input.runStatus) {
    case "completed":
      if (isPanelPass(input.assistantText)) return { outcome: "passed" };
      return { outcome: input.assistantText.trim() ? "replied" : "failed" };
    case "failed":
      if (input.failure?.class === "usage_limit") {
        return { outcome: "limited", detail: input.failure.message };
      }
      if (input.failure?.code === "panel_participant_unavailable") {
        return { outcome: "unavailable" };
      }
      return input.failure === null
        ? { outcome: "failed" }
        : { outcome: "failed", detail: input.failure.message };
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return { outcome: input.pausing === true ? "paused" : "stopped" };
    default:
      return { outcome: "failed" };
  }
}
