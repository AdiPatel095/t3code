import {
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationV2PanelParticipant,
  type OrchestrationV2PanelState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  panelOutcomeNotices,
  panelPausedNotice,
  panelQueuedHeader,
  panelSpeakerHeader,
  panelTransitionNotices,
} from "./PanelPresentation.ts";

const participant = {
  driver: ProviderDriverKind.make("claudeAgent"),
  modelSelection: { instanceId: ProviderInstanceId.make("claudeProxy"), model: "claude-fable-5-2" },
  toolsRemoved: true,
};
const fable: OrchestrationV2PanelParticipant = {
  ...participant,
  id: "p1",
  role: "panelist",
  name: "Claude Fable 5.2",
  handle: "claude-fable-5-2",
  effort: "Max",
};
const sol: OrchestrationV2PanelParticipant = {
  ...participant,
  id: "p2",
  role: "panelist",
  name: "GPT-6.2-Sol",
  handle: "gpt-6-2-sol",
};
const code: OrchestrationV2PanelParticipant = {
  ...participant,
  id: "code",
  role: "code_agent",
  name: "Claude Sonnet 5.5",
  handle: "code",
};
const run = {
  mode: "open" as const,
  totalRounds: 3,
  round: 2,
  roundReplied: true,
  roundAllPassed: false,
  agreed: false,
  roundsCompleted: 1,
};
const panel: OrchestrationV2PanelState = {
  participants: [fable, sol, code],
  rounds: 3,
  status: "running",
  idleReason: null,
  run,
  queue: [{ participantId: "p2", kind: "reply", round: 2 }],
  current: null,
  pendingPost: null,
  cursor: "p1",
  lookupsThisRound: 0,
  turnCount: 4,
};

describe("speaker headers", () => {
  it("names the speaker, effort and round, and marks a new session", () => {
    const turn = { kind: "reply", round: 2, totalRounds: 3 } as const;
    expect(panelSpeakerHeader({ panel, participant: fable, turn })).toBe(
      "**Claude Fable 5.2** · Max · round 2 of 3",
    );
    expect(
      panelSpeakerHeader({ panel, participant: sol, turn, contextReset: "resume_failed" }),
    ).toBe("**GPT-6.2-Sol** · round 2 of 3 · new session");
    expect(
      panelSpeakerHeader({
        panel,
        participant: { ...fable, name: "Claude Fable 5.2 · Max" },
        turn,
      }),
    ).toBe("**Claude Fable 5.2 · Max** · round 2 of 3");
  });

  it("says who a reply or lookup answers, and who writes the conclusion", () => {
    expect(
      panelSpeakerHeader({
        panel,
        participant: sol,
        turn: { kind: "reply", round: 0, totalRounds: 0, askedBy: "user" },
      }),
    ).toBe("**GPT-6.2-Sol** · answering you");
    expect(
      panelSpeakerHeader({
        panel,
        participant: sol,
        turn: { kind: "reply", round: 2, totalRounds: 3, askedBy: "agent" },
      }),
    ).toBe("**GPT-6.2-Sol** · answering the agent");
    expect(
      panelSpeakerHeader({
        panel,
        participant: code,
        turn: { kind: "lookup", round: 2, totalRounds: 3, askedBy: "p1" },
      }),
    ).toBe("**Code agent** (Claude Sonnet 5.5) · asked by Claude Fable 5.2");
    expect(
      panelSpeakerHeader({
        panel,
        participant: fable,
        turn: { kind: "conclusion", round: 3, totalRounds: 3 },
      }),
    ).toBe("**Conclusion** · written by Claude Fable 5.2");
    expect(panelQueuedHeader(panel, { participantId: "p2", kind: "reply", round: 2 })).toBe(
      "**GPT-6.2-Sol** · round 2 of 3",
    );
  });
});

describe("notices", () => {
  it("reports turns that left no reply, and benches", () => {
    const after = {
      ...panel,
      seats: [{ participantId: "p2", benched: { reason: "limited" as const } }],
    };
    expect(
      panelOutcomeNotices({
        before: panel,
        after,
        settled: { participantId: "p2", outcome: "limited" },
      }),
    ).toEqual(["GPT-6.2-Sol is out of quota and sits out the rest of this run."]);
    expect(
      panelOutcomeNotices({
        before: panel,
        after: panel,
        settled: { participantId: "p1", outcome: "passed" },
      }),
    ).toEqual(["Claude Fable 5.2 passed."]);
    expect(
      panelOutcomeNotices({
        before: panel,
        after: panel,
        settled: { participantId: "p1", outcome: "failed" },
      }),
    ).toEqual(["Claude Fable 5.2 could not reply."]);
    expect(
      panelOutcomeNotices({
        before: panel,
        after: panel,
        settled: { participantId: "p1", outcome: "paused" },
      }),
    ).toEqual(["Claude Fable 5.2 was paused mid-reply and will go again."]);
    expect(
      panelOutcomeNotices({
        before: panel,
        after: panel,
        settled: { participantId: "p1", outcome: "replied" },
      }),
    ).toEqual([]);
  });

  it("describes each kind of pause with the next speaker and how to resume", () => {
    const paused = { ...panel, status: "idle" as const, idleReason: "paused" as const };
    expect(panelPausedNotice({ ...paused, pausedBy: "person" })).toBe(
      'Paused at round 2 of 3, next: GPT-6.2-Sol. Reply "resume" to continue.',
    );
    expect(panelPausedNotice({ ...paused, pausedBy: "agent" })).toBe(
      'Paused by the agent at round 2 of 3, next: GPT-6.2-Sol. Reply "resume" to continue.',
    );
    expect(panelPausedNotice({ ...paused, pausedBy: "restart" })).toBe(
      'Paused: the server restarted. Round 2 of 3, next: GPT-6.2-Sol. Reply "resume" to continue.',
    );
    expect(panelPausedNotice({ ...paused, pausedBy: "agent_limit" })).toBe(
      'Paused: 100 turns ran without a person. Reply "resume" to continue.',
    );
  });

  it("reports a pause, an added round, a return from the bench and the end of a run", () => {
    expect(panelTransitionNotices(panel, { ...panel, run: { ...run, totalRounds: 4 } })).toEqual([
      "Round 4 added so everyone can answer the new message.",
    ]);
    expect(
      panelTransitionNotices(panel, {
        ...panel,
        status: "idle",
        idleReason: "paused",
        pausedBy: "person",
      }),
    ).toEqual(['Paused at round 2 of 3, next: GPT-6.2-Sol. Reply "resume" to continue.']);
    expect(
      panelTransitionNotices(
        { ...panel, seats: [{ participantId: "p2", benched: { reason: "failed" } }] },
        { ...panel, seats: [{ participantId: "p2", misses: 1 }] },
      ),
    ).toEqual(["GPT-6.2-Sol is back."]);
    const ended = (overrides: Partial<OrchestrationV2PanelState>) =>
      panelTransitionNotices(panel, { ...panel, status: "idle", current: null, ...overrides });
    expect(
      ended({
        idleReason: "agreed",
        run: { ...run, roundsCompleted: 3, agreed: true },
      }),
    ).toEqual(["Concluded after 3 rounds: everyone agreed."]);
    expect(
      ended({
        idleReason: "concluded",
        run: {
          ...run,
          roundsCompleted: 3,
          stances: [
            { participantId: "p1", stance: "agree" },
            { participantId: "p2", stance: "disagree" },
          ],
        },
      }),
    ).toEqual(["Concluded after 3 rounds: 1 of 2 agreed."]);
    expect(ended({ idleReason: "rounds_done" })).toEqual([
      "Rounds done; no conclusion was written.",
    ]);
    expect(ended({ idleReason: "no_replies" })).toEqual([
      "Stopped: not enough participants could reply.",
    ]);
    expect(ended({ idleReason: "answered" })).toEqual([]);
  });
});
