import {
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type OrchestrationV2PanelParticipant,
  type OrchestrationV2PanelState,
} from "@t3tools/contracts";
import { panelMentionedParticipantIds } from "@t3tools/shared/panelChat";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyTurn,
  holdPanel,
  openRunOfRounds,
  pausePanel,
  recordPost,
  recover,
  resumePanel,
  settleTurn,
  type PanelDecision,
  type PanelPost,
  type PanelSettledTurn,
} from "./PanelScheduler.ts";

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6" };
const driver = ProviderDriverKind.make("codex");
const panelists: OrchestrationV2PanelParticipant[] = ["a", "b", "c"].map((handle, index) => ({
  id: `p${index + 1}`,
  role: "panelist",
  handle,
  name: handle,
  driver,
  modelSelection,
  toolsRemoved: true,
}));
const code: OrchestrationV2PanelParticipant = {
  id: "code",
  role: "code_agent",
  handle: "code",
  name: "Code agent",
  driver,
  modelSelection,
  toolsRemoved: true,
};

function panel(overrides: Partial<OrchestrationV2PanelState> = {}): OrchestrationV2PanelState {
  return {
    participants: panelists,
    rounds: 2,
    status: "idle",
    idleReason: null,
    run: null,
    queue: [],
    current: null,
    pendingPost: null,
    cursor: null,
    lookupsThisRound: 0,
    turnCount: 0,
    ...overrides,
  };
}

function beginTurn({ state, next }: PanelDecision) {
  if (next === null) throw new Error("Expected a next turn");
  const { participantId, kind, round } = next;
  const turnCount = state.turnCount + 1;
  return {
    ...state,
    turnCount,
    current: {
      runId: RunId.make(`run-${turnCount}`),
      participantId,
      kind,
      round,
      timedOut: false,
    },
  };
}

function finish(
  decision: PanelDecision,
  outcome: PanelSettledTurn["outcome"] = "replied",
  codeCallout = false,
  extra: Partial<PanelSettledTurn> = {},
) {
  const state = beginTurn(decision);
  const { participantId, kind, runId } = state.current;
  const askedBy = decision.next?.askedBy;
  return settleTurn(
    state,
    {
      participantId,
      kind,
      outcome,
      codeCallout,
      ...(askedBy === undefined ? {} : { askedBy }),
      ...extra,
    },
    runId,
  );
}

describe("open runs", () => {
  it("runs every round in roster order and concludes once with slot one", () => {
    let decision = openRunOfRounds(panel({ participants: [...panelists, code] }));
    for (const round of [1, 2]) {
      for (const participantId of ["p1", "p2", "p3"]) {
        expect(decision.next).toEqual({ participantId, kind: "reply", round });
        decision = finish(decision);
      }
    }
    expect(decision.next).toEqual({ participantId: "p1", kind: "conclusion", round: 2 });
    expect(decision.state.run?.roundsCompleted).toBe(2);
    expect(decision.state.queue).toEqual([]);

    decision = finish(decision, "replied", true);
    expect(decision).toMatchObject({
      state: { status: "idle", idleReason: "concluded", queue: [], cursor: "p3" },
      next: null,
    });
    expect(decision.lookup).toBeUndefined();
  });

  it("drops later rounds when everyone passes and ends agreed after the conclusion", () => {
    let decision = openRunOfRounds(panel());
    for (const participantId of ["p1", "p2", "p3"]) {
      expect(decision.next?.participantId).toBe(participantId);
      decision = finish(decision, "passed");
    }
    expect(decision.next).toEqual({ participantId: "p1", kind: "conclusion", round: 1 });
    expect(decision.state.run).toMatchObject({ agreed: true, roundsCompleted: 0 });
    expect(decision.state.queue).toEqual([]);
    expect(finish(decision)).toMatchObject({
      state: { status: "idle", idleReason: "agreed" },
      next: null,
    });
  });

  it.each(["failed", "passed", "timed_out", "unavailable"] as const)(
    "ends rounds_done when the conclusion is %s",
    (outcome) => {
      let decision = openRunOfRounds(panel({ rounds: 1 }));
      for (const result of ["replied", "unavailable", "timed_out"] as const) {
        decision = finish(decision, result);
      }
      expect(decision.next).toMatchObject({ kind: "conclusion", participantId: "p1" });
      expect(finish(decision, outcome)).toMatchObject({
        state: { status: "idle", idleReason: "rounds_done", cursor: "p3" },
        next: null,
      });
    },
  );

  it.each([
    { outcomes: ["failed", "passed", "limited"] },
    { outcomes: ["failed", "failed", "failed"] },
  ] as const)("ends no_replies when the first round produces $outcomes", ({ outcomes }) => {
    let decision = openRunOfRounds(panel());
    for (const outcome of outcomes) {
      decision = finish(decision, outcome);
    }
    expect(decision).toMatchObject({
      state: { idleReason: "no_replies", status: "idle", queue: [], cursor: "p3" },
      next: null,
    });
  });

  it.each([
    { outcome: "replied", idleReason: "concluded" },
    { outcome: "failed", idleReason: "rounds_done" },
  ] as const)(
    "ends $idleReason when a later round fails and the conclusion is $outcome",
    ({ outcome, idleReason }) => {
      let decision = openRunOfRounds(panel({ rounds: 3, cursor: "p2" }));
      for (const reply of ["replied", "passed", "failed", "failed", "failed", "failed"] as const) {
        decision = finish(decision, reply);
      }
      expect(decision.next).toEqual({ participantId: "p1", kind: "conclusion", round: 2 });
      expect(decision.state).toMatchObject({
        status: "running",
        queue: [],
        run: { roundsCompleted: 1, agreed: false },
      });
      expect(finish(decision, outcome)).toMatchObject({
        state: { status: "idle", idleReason, queue: [], cursor: "p2" },
        next: null,
      });
    },
  );

  it("rotates after the cursor and ignores a new Continue while the panel is running", () => {
    const initial = openRunOfRounds(panel({ cursor: "p2" }));
    expect(initial.next).toEqual({ participantId: "p3", kind: "reply", round: 1 });
    expect(initial.state.queue.slice(0, 3)).toEqual([
      { participantId: "p1", kind: "reply", round: 1 },
      { participantId: "p2", kind: "reply", round: 1 },
      { participantId: "p3", kind: "reply", round: 2 },
    ]);
    const inFlight = beginTurn(initial);
    expect(openRunOfRounds(inFlight)).toEqual({ state: inFlight, next: null });
  });
});

describe("posts and lookups", () => {
  const post = (id: string, text: string, by: PanelPost["by"] = "person"): PanelPost => ({
    messageId: MessageId.make(id),
    mentionedParticipantIds: panelMentionedParticipantIds(text, [...panelists, code]),
    by,
  });

  it("starts an open run after the cursor when an idle post mentions nobody", () => {
    const state = panel({ cursor: "p2" });
    expect(recordPost(state, post("open-post", "@unknown, any thoughts?"))).toEqual(
      openRunOfRounds(state),
    );
  });

  it("answers the addressed panelists of a finished panel in roster order, even if none replies", () => {
    const state = panel({ cursor: "p1" });
    const request = { type: "message", messageId: MessageId.make("addressed-post") } as const;
    const first = recordPost(state, post("addressed-post", "@b @a @b"));
    expect(first.next).toEqual({
      participantId: "p1",
      kind: "reply",
      round: 0,
      askedBy: "user",
      request,
    });
    expect(first.state.run).toBeNull();
    const second = finish(first, "passed");
    expect(second.next).toEqual({ ...first.next, participantId: "p2" });
    expect(finish(second, "failed")).toMatchObject({
      state: { status: "idle", idleReason: "answered", cursor: "p2" },
      next: null,
    });
  });

  it("marks an agent's question so its answer says who asked", () => {
    const first = recordPost(panel(), post("agent-post", "@c what now?", "agent"));
    expect(first.next).toMatchObject({ participantId: "p3", askedBy: "agent", round: 0 });
  });

  it("lets a post to everyone join a running round without restarting it", () => {
    const running = beginTurn(openRunOfRounds(panel({ rounds: 2 })));
    const posted = recordPost(running, post("joins", "One more constraint."));
    expect(posted).toEqual({ state: running, next: null });
  });

  it("answers an addressed post next and then goes on with the same round", () => {
    const initial = openRunOfRounds(panel({ rounds: 2 }));
    const running = beginTurn(initial);
    const queued = running.queue;
    const { state } = recordPost(running, post("ask-c", "@c what is the cap?"));
    expect(state.queue).toEqual([
      {
        participantId: "p3",
        kind: "reply",
        round: 1,
        askedBy: "user",
        request: { type: "message", messageId: MessageId.make("ask-c") },
      },
      ...queued,
    ]);
    const answered = settleTurn(
      state,
      { participantId: "p1", kind: "reply", outcome: "replied", codeCallout: false },
      running.current.runId,
    );
    expect(answered.next).toMatchObject({ participantId: "p3", askedBy: "user", round: 1 });
    const afterAnswer = finish(answered);
    expect(afterAnswer.next).toEqual({ participantId: "p2", kind: "reply", round: 1 });
    expect(afterAnswer.state.run).toMatchObject({ round: 1, roundsCompleted: 0 });
  });

  it("keeps a post made during the conclusion for after it, then starts new rounds", () => {
    let decision = openRunOfRounds(panel({ rounds: 1 }));
    for (let index = 0; index < 3; index++) decision = finish(decision);
    expect(decision.next?.kind).toBe("conclusion");
    const concluding = beginTurn(decision);
    const posted = recordPost(concluding, post("late", "And the costs?"));
    expect(posted.state.pendingPost).toEqual({
      messageId: MessageId.make("late"),
      mentionedParticipantIds: [],
    });
    const settled = settleTurn(
      posted.state,
      { participantId: "p1", kind: "conclusion", outcome: "replied", codeCallout: false },
      concluding.current.runId,
    );
    expect(settled.state).toMatchObject({ status: "running", pendingPost: null });
    expect(settled.next).toMatchObject({ kind: "reply", round: 1 });
  });

  it("adds one round for a post in the final round, once, and never past eight", () => {
    let decision = openRunOfRounds(panel({ rounds: 1 }));
    decision = finish(decision);
    const running = beginTurn(decision);
    const added = recordPost(running, post("final-post", "Reconsider with this."));
    expect(added.state.run).toMatchObject({ totalRounds: 2 });
    expect(added.state.queue).toEqual([
      { participantId: "p3", kind: "reply", round: 1 },
      { participantId: "p1", kind: "reply", round: 2 },
      { participantId: "p2", kind: "reply", round: 2 },
      { participantId: "p3", kind: "reply", round: 2 },
    ]);
    const again = recordPost(added.state, post("second-post", "Also this."));
    expect(again.state).toEqual(added.state);

    const capped = { ...running, run: { ...running.run!, totalRounds: 8, round: 8 } };
    expect(recordPost(capped, post("capped", "More?")).state).toEqual(capped);
  });

  it("reopens a run that everyone passed: the next round, and its positions decide agreement", () => {
    let decision = openRunOfRounds(panel());
    for (let turn = 0; turn < 3; turn++) decision = finish(decision, "passed");
    expect(decision.next).toMatchObject({ kind: "conclusion", round: 1 });
    expect(decision.state.run).toMatchObject({ round: 1, totalRounds: 2, agreed: true });

    // A pause landed before the conclusion started; a post (or a new topic) then reopens the run.
    const held = holdPanel(decision.state, decision.next!, "person");
    const posted = recordPost(held, post("new-topic", "Now include level 3."));
    expect(posted.state.run).toMatchObject({ totalRounds: 2, agreed: false });
    expect(posted.state.run?.stances).toBeUndefined();
    expect(
      posted.state.queue.map(({ participantId, kind, round }) => [participantId, kind, round]),
    ).toEqual([
      ["p1", "reply", 2],
      ["p2", "reply", 2],
      ["p3", "reply", 2],
    ]);

    const reopened = resumePanel(posted.state);
    expect(reopened.next).toMatchObject({ participantId: "p1", kind: "reply", round: 2 });
    decision = finish(reopened, "replied", false, { stance: "disagree" });
    decision = finish(decision, "replied", false, { stance: "agree" });
    decision = finish(decision, "replied", false, { stance: "agree" });
    expect(decision.next).toMatchObject({ kind: "conclusion", round: 2 });
    expect(decision.state.run).toMatchObject({ agreed: false });
    expect(finish(decision).state.idleReason).toBe("concluded");
  });

  it("places the user's code lookup first without spending the addressed round's lookup budget", () => {
    const state = panel({ participants: [...panelists, code], lookupsThisRound: 2 });
    const messageId = MessageId.make("code-post");
    const start = recordPost(state, {
      messageId,
      mentionedParticipantIds: ["p3", "code", "p2", "p1"],
      by: "person",
    });
    expect(start.next).toEqual({
      participantId: "code",
      kind: "lookup",
      round: 0,
      askedBy: "user",
      request: { type: "message", messageId },
    });
    expect(start.state.lookupsThisRound).toBe(0);
    const p1 = finish(start, "replied", true);
    expect(p1.lookup).toBeUndefined();
    expect(p1.next?.participantId).toBe("p1");
    expect(p1.state.cursor).toBeNull();
    const firstLookup = finish(p1, "replied", true);
    expect(firstLookup.next).toMatchObject({ kind: "lookup", askedBy: "p1", round: 0 });
    const p2 = finish(firstLookup);
    expect(p2.next?.participantId).toBe("p2");
    const secondLookup = finish(p2, "replied", true);
    expect(secondLookup.next).toMatchObject({ kind: "lookup", askedBy: "p2", round: 0 });
    const p3 = finish(secondLookup);
    expect(p3.next?.participantId).toBe("p3");
    expect(finish(p3, "replied", true)).toMatchObject({
      lookup: "limit_reached",
      state: { status: "idle", idleReason: "answered", lookupsThisRound: 0 },
      next: null,
    });

    const codeOnly = recordPost(state, {
      messageId,
      mentionedParticipantIds: ["code"],
      by: "person",
    });
    expect(finish(codeOnly).state.idleReason).toBe("answered");
  });

  it("keeps the last run's summary when it answers on a finished panel", () => {
    let decision = openRunOfRounds(panel({ rounds: 1 }));
    for (let index = 0; index < 3; index++) {
      decision = finish(decision, "replied", false, { stance: "agree" });
    }
    decision = finish(decision);
    expect(decision.state).toMatchObject({
      idleReason: "agreed",
      run: { roundsCompleted: 1, agreed: true },
    });
    const summary = decision.state.run;
    const answer = recordPost(decision.state, post("after", "@b one more thing"));
    expect(answer.state.run).toEqual(summary);
    const done = finish(answer);
    expect(done.state).toMatchObject({ idleReason: "answered", run: summary });
  });

  it("queues one lookup per eligible reply and caps the round at two before resetting", () => {
    const initial = openRunOfRounds(panel({ participants: [...panelists, code] }));
    const first = finish(initial, "replied", true);
    expect(first.lookup).toBe("requested");
    expect(first.state.lookupsThisRound).toBe(1);
    expect(first.next).toEqual({
      participantId: "code",
      kind: "lookup",
      round: 1,
      askedBy: "p1",
      request: { type: "run", runId: RunId.make("run-1") },
    });

    const second = finish(finish(first), "replied", true);
    expect(second.state.lookupsThisRound).toBe(2);
    expect(second.next).toMatchObject({ participantId: "code", askedBy: "p2", round: 1 });
    const nextRound = finish(finish(second, "failed"), "replied", true);
    expect(nextRound.lookup).toBe("limit_reached");
    expect(nextRound.next).toEqual({ participantId: "p1", kind: "reply", round: 2 });
    expect(nextRound.state.lookupsThisRound).toBe(0);
    expect(finish(nextRound, "replied", true).next).toMatchObject({ kind: "lookup", round: 2 });
  });

  it("runs the final panelist's lookup before the conclusion", () => {
    const first = openRunOfRounds(panel({ rounds: 1, participants: [...panelists, code] }));
    const lookup = finish(finish(finish(first)), "replied", true);
    expect(lookup.state.lookupsThisRound).toBe(0);
    expect(lookup.next).toMatchObject({ participantId: "code", kind: "lookup", askedBy: "p3" });
    expect(lookup.state.queue).toEqual([{ participantId: "p1", kind: "conclusion", round: 1 }]);
    expect(finish(lookup, "replied", true).next).toMatchObject({ kind: "conclusion" });
  });

  it("ignores a call-out when there is no code agent or the reply did not complete with text", () => {
    const withoutCode = finish(openRunOfRounds(panel()), "replied", true);
    const timedOut = finish(
      openRunOfRounds(panel({ participants: [...panelists, code] })),
      "timed_out",
      true,
    );
    for (const decision of [withoutCode, timedOut]) {
      expect(decision.lookup).toBeUndefined();
      expect(decision.next).toMatchObject({ participantId: "p2", kind: "reply" });
    }
  });
});

describe("pause and resume", () => {
  it("lets the current turn finish, holds the queue, and resumes with the turn that was next", () => {
    const running = beginTurn(openRunOfRounds(panel()));
    const pausing = pausePanel(running, { by: "person", now: false });
    expect(pausing.state).toMatchObject({
      status: "running",
      pauseRequested: true,
      pausedBy: "person",
    });
    const settled = settleTurn(
      pausing.state,
      { participantId: "p1", kind: "reply", outcome: "replied", codeCallout: false },
      running.current.runId,
    );
    expect(settled.next).toBeNull();
    expect(settled.state).toMatchObject({
      status: "idle",
      idleReason: "paused",
      pausedBy: "person",
      cursor: "p1",
      current: null,
      run: { round: 1 },
    });
    expect(settled.state.queue[0]).toEqual({ participantId: "p2", kind: "reply", round: 1 });
    expect(openRunOfRounds(settled.state)).toEqual({ state: settled.state, next: null });
    const resumed = resumePanel(settled.state);
    expect(resumed.next).toEqual({ participantId: "p2", kind: "reply", round: 1 });
    expect(resumed.state).toMatchObject({ status: "running", idleReason: null });
    expect(resumed.state.pausedBy).toBeUndefined();
  });

  it("cancels a pending pause on resume", () => {
    const running = beginTurn(openRunOfRounds(panel()));
    const pausing = pausePanel(running, { by: "person", now: false }).state;
    const resumed = resumePanel(pausing).state;
    expect(resumed.pauseRequested).toBeUndefined();
    const next = settleTurn(
      resumed,
      { participantId: "p1", kind: "reply", outcome: "replied", codeCallout: false },
      running.current.runId,
    );
    expect(next.next).toEqual({ participantId: "p2", kind: "reply", round: 1 });
  });

  it("puts a speaker cut by pause now back at the head", () => {
    const running = beginTurn(openRunOfRounds(panel()));
    const pausing = pausePanel(running, { by: "agent", now: true }).state;
    expect(pausing.current).toMatchObject({ pausing: true });
    const requeue = { participantId: "p1", kind: "reply", round: 1 } as const;
    const settled = settleTurn(
      pausing,
      { participantId: "p1", kind: "reply", outcome: "paused", codeCallout: false, requeue },
      running.current.runId,
    );
    expect(settled.state).toMatchObject({ idleReason: "paused", pausedBy: "agent" });
    expect(settled.state.queue.slice(0, 2)).toEqual([
      requeue,
      { participantId: "p2", kind: "reply", round: 1 },
    ]);
    expect(settled.state.seats ?? []).toEqual([]);
  });

  it("does not hold a conclusion that is already being written", () => {
    let decision = openRunOfRounds(panel({ rounds: 1 }));
    for (let index = 0; index < 3; index++) decision = finish(decision);
    const concluding = beginTurn(decision);
    expect(pausePanel(concluding, { by: "person", now: false }).state).toBe(concluding);
  });

  it("answers a person's question while paused and pauses again; an agent's waits", () => {
    const running = beginTurn(openRunOfRounds(panel()));
    const paused = settleTurn(
      pausePanel(running, { by: "person", now: false }).state,
      { participantId: "p1", kind: "reply", outcome: "replied", codeCallout: false },
      running.current.runId,
    ).state;
    const asked = recordPost(paused, {
      messageId: MessageId.make("while-paused"),
      mentionedParticipantIds: ["p3"],
      by: "person",
    });
    expect(asked.next).toMatchObject({ participantId: "p3", askedBy: "user" });
    expect(asked.state).toMatchObject({
      status: "running",
      pauseRequested: true,
      pausedBy: "person",
    });
    const after = finish(asked);
    expect(after.state).toMatchObject({ status: "idle", idleReason: "paused", pausedBy: "person" });
    expect(after.state.queue[0]).toEqual({ participantId: "p2", kind: "reply", round: 1 });

    const agentAsked = recordPost(paused, {
      messageId: MessageId.make("agent-while-paused"),
      mentionedParticipantIds: ["p3"],
      by: "agent",
    });
    expect(agentAsked.next).toBeNull();
    expect(agentAsked.state).toMatchObject({ status: "idle", idleReason: "paused" });
    expect(agentAsked.state.queue[0]).toMatchObject({ participantId: "p3", askedBy: "agent" });
  });

  it("holds the next turn when the agent guard trips", () => {
    const decision = openRunOfRounds(panel());
    const held = holdPanel(decision.state, decision.next!, "agent_limit");
    expect(held).toMatchObject({ status: "idle", idleReason: "paused", pausedBy: "agent_limit" });
    expect(held.queue[0]).toEqual(decision.next);
  });
});

describe("seats, bench and agreement", () => {
  it("moves a seat's delta bound only on replied or passed", () => {
    const running = beginTurn(openRunOfRounds(panel()));
    const replied = settleTurn(
      running,
      { participantId: "p1", kind: "reply", outcome: "replied", codeCallout: false, runOrdinal: 7 },
      running.current.runId,
    );
    expect(replied.state.seats).toEqual([{ participantId: "p1", throughRunOrdinal: 7 }]);
    const p2 = beginTurn(replied);
    const failed = settleTurn(
      p2,
      { participantId: "p2", kind: "reply", outcome: "failed", codeCallout: false, runOrdinal: 8 },
      p2.current.runId,
    );
    expect(failed.state.seats).toContainEqual({ participantId: "p2", misses: 1 });
  });

  it("benches on a usage limit at once and drops its turns, and tries it once in the next run", () => {
    let decision = openRunOfRounds(panel({ rounds: 3 }));
    decision = finish(decision);
    decision = finish(decision, "limited", false, { detail: "Quota reached." });
    expect(decision.state.seats).toContainEqual({
      participantId: "p2",
      benched: { reason: "limited", detail: "Quota reached." },
    });
    expect(decision.state.queue.some((turn) => turn.participantId === "p2")).toBe(false);
    for (const participantId of ["p3", "p1", "p3", "p1", "p3"]) {
      expect(decision.next?.participantId).toBe(participantId);
      decision = finish(decision);
    }
    expect(decision.next).toMatchObject({ participantId: "p1", kind: "conclusion" });
    decision = finish(decision);
    const next = openRunOfRounds(decision.state);
    expect(next.state.seats).toContainEqual({ participantId: "p2", misses: 1 });
    expect(next.state.queue.some((turn) => turn.participantId === "p2")).toBe(true);
  });

  it("benches after two misses in a row and hands the conclusion to the first active panelist", () => {
    let decision = openRunOfRounds(panel({ rounds: 2 }));
    decision = finish(decision, "failed");
    decision = finish(decision);
    decision = finish(decision);
    decision = finish(decision, "timed_out");
    expect(decision.state.seats).toContainEqual({
      participantId: "p1",
      misses: 2,
      benched: { reason: "timed_out" },
    });
    decision = finish(decision);
    decision = finish(decision);
    expect(decision.next).toEqual({ participantId: "p2", kind: "conclusion", round: 2 });
  });

  it("stops the rounds when fewer than two panelists can reply", () => {
    const two = panel({ participants: panelists.slice(0, 2), rounds: 3 });
    let decision = openRunOfRounds(two);
    decision = finish(decision);
    decision = finish(decision, "unavailable");
    expect(decision.next).toEqual({ participantId: "p1", kind: "conclusion", round: 1 });
    const none = finish(openRunOfRounds(two), "limited");
    expect(none.next).toBeNull();
    expect(none.state.idleReason).toBe("no_replies");
  });

  it("agrees only when every active panelist's final-round position is agree", () => {
    const run = (stances: ReadonlyArray<"agree" | "disagree" | undefined>) => {
      let decision = openRunOfRounds(panel({ rounds: 1 }));
      for (const stance of stances) decision = finish(decision, "replied", false, { stance });
      return finish(decision).state.idleReason;
    };
    expect(run(["agree", "agree", "agree"])).toBe("agreed");
    expect(run(["agree", "disagree", "agree"])).toBe("concluded");
    expect(run(["agree", undefined, "agree"])).toBe("concluded");
    let benched = openRunOfRounds(panel({ rounds: 1 }));
    benched = finish(benched, "replied", false, { stance: "agree" });
    benched = finish(benched, "limited");
    benched = finish(benched, "passed");
    expect(benched.state.run?.stances).toEqual([
      { participantId: "p1", stance: "agree" },
      { participantId: "p3", stance: "agree" },
    ]);
    expect(finish(benched).state.idleReason).toBe("agreed");
  });
});

describe("stopping and recovery", () => {
  const stopped: PanelSettledTurn = {
    participantId: "p1",
    kind: "reply",
    outcome: "stopped",
    codeCallout: false,
  };

  it("clears upcoming work when a running turn is stopped", () => {
    const inFlight = beginTurn(openRunOfRounds(panel()));
    const posted = recordPost(inFlight, {
      messageId: MessageId.make("cancelled-post"),
      mentionedParticipantIds: ["p2"],
      by: "person",
    });
    const decision = settleTurn(posted.state, stopped, inFlight.current.runId);
    expect(decision).toMatchObject({
      state: {
        status: "idle",
        idleReason: "stopped",
        cursor: "p1",
        current: null,
        pendingPost: null,
        queue: [],
      },
      next: null,
    });
  });

  it("settles p1 after Stop and starts the next Continue with p2", () => {
    const inFlight = beginTurn(openRunOfRounds(panel()));
    const stoppedPanel: OrchestrationV2PanelState = {
      ...inFlight,
      status: "idle",
      idleReason: "stopped",
      queue: [],
      pendingPost: null,
    };
    expect(openRunOfRounds(stoppedPanel)).toEqual({ state: stoppedPanel, next: null });
    const settled = settleTurn(stoppedPanel, stopped, inFlight.current.runId);
    expect(settled).toEqual({
      state: { ...stoppedPanel, cursor: "p1", current: null },
      next: null,
    });
    expect(openRunOfRounds(settled.state).next).toEqual({
      participantId: "p2",
      kind: "reply",
      round: 1,
    });
  });

  it("ignores a pause-now settlement after Stop", () => {
    const inFlight = beginTurn(openRunOfRounds(panel()));
    const pausing = pausePanel(inFlight, { by: "person", now: true }).state;
    const stoppedPanel: OrchestrationV2PanelState = {
      ...pausing,
      status: "idle",
      idleReason: "stopped",
      queue: [],
      pendingPost: null,
    };
    const settled = settleTurn(
      stoppedPanel,
      { ...stopped, outcome: "paused" },
      inFlight.current.runId,
    );
    expect(settled.state).toMatchObject({ idleReason: "stopped", queue: [], current: null });
  });

  const messageId = MessageId.make("post-while-stopping");
  it.each([
    {
      mode: "open",
      text: "Any thoughts?",
      next: { participantId: "p2", kind: "reply", round: 1 },
    },
    {
      mode: "answer",
      text: "@c, any thoughts?",
      next: {
        participantId: "p3",
        kind: "reply",
        round: 0,
        askedBy: "user",
        request: { type: "message", messageId },
      },
    },
  ])("starts an $mode run for a post made while stopping", ({ text, next }) => {
    const inFlight = beginTurn(openRunOfRounds(panel()));
    const stopping: OrchestrationV2PanelState = {
      ...inFlight,
      status: "idle",
      idleReason: "stopped",
      queue: [],
      pendingPost: null,
    };
    const post = {
      messageId,
      mentionedParticipantIds: panelMentionedParticipantIds(text, stopping.participants),
    };
    const posted = recordPost(stopping, { ...post, by: "person" });
    expect(posted).toEqual({ state: { ...stopping, pendingPost: post }, next: null });

    const settled = settleTurn(posted.state, stopped, inFlight.current.runId);
    expect(settled.state).toMatchObject({
      status: "running",
      idleReason: null,
      current: null,
      cursor: "p1",
      pendingPost: null,
    });
    expect(settled.next).toEqual(next);
  });

  it("ignores duplicate or stale settlements while a later turn is in flight", () => {
    const first = openRunOfRounds(panel());
    const inFlight = beginTurn(finish(first));
    const decision = settleTurn(inFlight, stopped, beginTurn(first).current.runId);
    expect(decision).toEqual({ state: inFlight, next: null });
  });

  it("recovers into a pause with the cut-off turn first, and keeps a pending pause's author", () => {
    const inFlight = beginTurn(openRunOfRounds(panel()));
    const cut = { participantId: "p1", kind: "reply", round: 1 } as const;
    const recovered = recover(inFlight, cut);
    expect(recovered).toMatchObject({
      status: "idle",
      idleReason: "paused",
      pausedBy: "restart",
      pendingPost: null,
      current: null,
    });
    expect(recovered.queue.slice(0, 2)).toEqual([
      cut,
      { participantId: "p2", kind: "reply", round: 1 },
    ]);
    expect(recover(recovered)).toBe(recovered);
    expect(resumePanel(recovered).next).toEqual(cut);
    const pausing = pausePanel(inFlight, { by: "person", now: false }).state;
    expect(recover(pausing, cut).pausedBy).toBe("person");
  });
});

describe("turn classification", () => {
  type Input = Parameters<typeof classifyTurn>[0];
  const base: Input = {
    kind: "reply",
    runStatus: "completed",
    timedOut: false,
    assistantText: "A reply.",
    failure: null,
  };
  const failure = { class: "provider_error", code: null, message: "Provider failed." } as const;
  const cases: ReadonlyArray<readonly [string, Partial<Input>, ReturnType<typeof classifyTurn>]> = [
    ["replied", {}, { outcome: "replied" }],
    ["passed", { assistantText: " \tpaSs. " }, { outcome: "passed" }],
    ["pass as conclusion", { kind: "conclusion", assistantText: "PASS" }, { outcome: "passed" }],
    ["blank", { assistantText: "  \n" }, { outcome: "failed" }],
    [
      "failure with detail",
      { runStatus: "failed", failure },
      { outcome: "failed", detail: failure.message },
    ],
    ["failure without detail", { runStatus: "failed" }, { outcome: "failed" }],
    [
      "limited",
      { runStatus: "failed", failure: { ...failure, class: "usage_limit" } },
      { outcome: "limited", detail: failure.message },
    ],
    [
      "unavailable",
      { runStatus: "failed", failure: { ...failure, code: "panel_participant_unavailable" } },
      { outcome: "unavailable" },
    ],
    ["interrupted", { runStatus: "interrupted" }, { outcome: "stopped" }],
    ["cancelled", { runStatus: "cancelled" }, { outcome: "stopped" }],
    ["rolled back", { runStatus: "rolled_back" }, { outcome: "stopped" }],
    ["paused now", { runStatus: "interrupted", pausing: true }, { outcome: "paused" }],
    [
      "timeout before status",
      { runStatus: "interrupted", timedOut: true },
      { outcome: "timed_out" },
    ],
  ];
  it.each(cases)("%s", (_name, input, expected) => {
    expect(classifyTurn({ ...base, ...input })).toEqual(expected);
  });
});
