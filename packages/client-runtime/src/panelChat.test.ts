import {
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  type OrchestrationV2PanelParticipant,
  type OrchestrationV2PanelState,
  type OrchestrationV2PanelTurn,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  panelContinueTooltip,
  panelParticipantMenuItems,
  panelRoster,
  panelSendTooltip,
  panelStatus,
  panelTimelineAnnotations,
} from "./panelChat.ts";

function participant(
  id: string,
  name: string,
  handle: string,
  role: OrchestrationV2PanelParticipant["role"] = "panelist",
): OrchestrationV2PanelParticipant {
  return {
    id,
    name,
    handle,
    role,
    driver: ProviderDriverKind.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: name },
    toolsRemoved: true,
  };
}

const participants = [
  participant("p1", "Opus", "opus"),
  participant("p2", "Sol", "sol"),
  participant("code", "Haiku", "code", "code_agent"),
];

const panel: OrchestrationV2PanelState = {
  participants,
  rounds: 2,
  status: "idle",
  idleReason: "answered",
  run: {
    mode: "open",
    totalRounds: 2,
    round: 2,
    roundReplied: true,
    roundAllPassed: false,
    agreed: false,
    roundsCompleted: 2,
  },
  queue: [],
  current: null,
  pendingPost: null,
  cursor: null,
  lookupsThisRound: 0,
  turnCount: 0,
};

function run(ordinal: number, turn: Partial<OrchestrationV2PanelTurn>) {
  return {
    id: RunId.make(`run-${ordinal}`),
    ordinal,
    requestedAt: DateTime.makeUnsafe(ordinal * 10),
    panelTurn: {
      participantId: "p1",
      kind: "reply",
      round: 1,
      totalRounds: 2,
      ...turn,
    } satisfies OrchestrationV2PanelTurn,
  };
}

describe("panelStatus", () => {
  it.each([
    ["concluded", "Concluded after 2 rounds"],
    ["agreed", "Concluded after 2 rounds: everyone agreed"],
    ["rounds_done", "Rounds done after 2 rounds"],
    ["answered", "Waiting for you"],
    ["stopped", "Stopped"],
    ["interrupted", "Interrupted by a restart"],
    ["no_replies", "Stopped: not enough participants could reply"],
  ] as const)("shows Continue for %s", (idleReason, text) => {
    expect(panelStatus({ ...panel, idleReason }, participants, null)).toMatchObject({
      text,
      key: idleReason,
      actions: ["continue"],
      busy: null,
      tone: idleReason === "no_replies" ? "error" : "default",
    });
  });

  it.each([
    ["reply", "p1", 1, "Round 1 of 2 · Opus is replying"],
    ["reply", "p2", 0, "Sol is replying"],
    ["lookup", "code", 2, "Round 2 of 2 · Code agent is looking it up"],
    ["lookup", "code", 0, "Code agent is looking it up"],
    ["conclusion", "p1", 2, "Opus is writing the conclusion"],
  ] as const)(
    "shows the controls for a %s turn by %s in round %s",
    (kind, participantId, round, text) => {
      const current = { kind, participantId, round, runId: RunId.make("run"), timedOut: false };
      expect(
        panelStatus({ ...panel, status: "running", current }, participants, null),
      ).toMatchObject({
        text,
        actions: kind === "conclusion" ? ["stop"] : ["pause", "stop"],
        busy: null,
        tone: "default",
      });
    },
  );

  it("announces a queued post and disables actions until the cut-off turn settles", () => {
    const { current, ...state } = {
      ...panel,
      status: "running" as const,
      current: {
        participantId: "p1",
        kind: "reply" as const,
        round: 1,
        runId: RunId.make("run"),
        timedOut: false,
      },
    };
    const pendingPost = { messageId: MessageId.make("queued-post"), mentionedParticipantIds: [] };
    expect(panelStatus({ ...state, current, pendingPost }, participants, null)).toMatchObject({
      text: "Round 1 of 2 · Opus is replying · your message is next",
      actions: ["stop"],
    });
    expect(panelStatus({ ...state, current }, participants, "stop")).toMatchObject({
      text: "Stopping…",
      busy: "stop",
    });
    expect(
      panelStatus({ ...state, status: "idle", idleReason: "stopped", current }, participants, null),
    ).toMatchObject({
      text: "Stopping…",
      busy: "stop",
    });
    expect(
      panelStatus(
        { ...state, status: "idle", idleReason: "stopped", current: null },
        participants,
        null,
      ),
    ).toMatchObject({
      text: "Stopped",
      actions: ["continue"],
      busy: null,
    });
  });

  const turn = (participantId: string, kind: "reply" | "lookup" = "reply") => ({
    participantId,
    kind,
    round: 2,
    runId: RunId.make("run-current"),
    timedOut: false,
  });
  const queued = { participantId: "p2", kind: "reply" as const, round: 2 };

  it("offers Pause now and Resume while a pause waits for the speaker", () => {
    const pausing = {
      ...panel,
      status: "running" as const,
      current: turn("p1"),
      queue: [queued],
      pauseRequested: true,
    };
    expect(panelStatus(pausing, participants, null)).toMatchObject({
      key: "pausing",
      text: "Pausing after Opus replies…",
      actions: ["pauseNow", "resume", "stop"],
      busy: null,
    });
    expect(panelStatus(pausing, participants, "pauseNow")).toMatchObject({
      key: "pausing_now",
      text: "Pausing…",
      busy: "pauseNow",
    });
    expect(
      panelStatus({ ...pausing, current: { ...turn("p1"), pausing: true } }, participants, null),
    ).toMatchObject({ key: "pausing_now", busy: "pauseNow" });
  });

  it.each([
    [undefined, "Paused · round 2 of 2 · next: Sol"],
    ["person", "Paused · round 2 of 2 · next: Sol"],
    ["agent", "Paused by an agent · round 2 of 2 · next: Sol"],
    ["restart", "Paused by a restart · round 2 of 2 · next: Sol"],
    ["agent_limit", "Paused: 100 turns ran without a person"],
  ] as const)("shows Resume and Stop when paused by %s", (pausedBy, text) => {
    expect(
      panelStatus(
        {
          ...panel,
          idleReason: "paused",
          queue: [queued],
          ...(pausedBy === undefined ? {} : { pausedBy }),
        },
        participants,
        null,
      ),
    ).toMatchObject({ key: "paused", text, actions: ["resume", "stop"], busy: null });
  });

  it("counts posts waiting for a paused panel", () => {
    const paused = { ...panel, idleReason: "paused" as const, queue: [queued] };
    expect(panelStatus(paused, participants, null, undefined, { unseenPosts: 1 }).text).toBe(
      "Paused · round 2 of 2 · next: Sol · 1 new message for the panel",
    );
    expect(panelStatus(paused, participants, null, undefined, { unseenPosts: 3 }).text).toBe(
      "Paused · round 2 of 2 · next: Sol · 3 new messages for the panel",
    );
  });

  it("keeps a paused panel paused while a participant answers the user", () => {
    const answering = {
      ...panel,
      status: "running" as const,
      current: turn("code", "lookup"),
      queue: [queued],
      pauseRequested: true,
    };
    const runs = [
      {
        id: RunId.make("run-current"),
        ordinal: 9,
        panelTurn: {
          participantId: "code",
          kind: "lookup" as const,
          round: 2,
          totalRounds: 2,
          askedBy: "user",
        },
      },
    ];
    expect(panelStatus(answering, participants, null, undefined, { runs })).toMatchObject({
      key: "paused_answering",
      text: "Paused · Code agent is answering you",
      actions: ["stop"],
    });
  });

  it("reports positions and benched panelists in the conclusion status", () => {
    const concluded = {
      ...panel,
      idleReason: "concluded" as const,
      run: {
        ...panel.run!,
        stances: [
          { participantId: "p1", stance: "agree" as const },
          { participantId: "p2", stance: "disagree" as const },
        ],
      },
    };
    expect(panelStatus(concluded, participants, null).text).toBe(
      "Concluded after 2 rounds: 1 of 2 agreed",
    );
    expect(
      panelStatus(
        {
          ...concluded,
          seats: [{ participantId: "p2", benched: { reason: "limited" } }],
        },
        participants,
        null,
      ).text,
    ).toBe("Concluded after 2 rounds: 1 of 1 agreed · Sol sat out");
  });
});

describe("panelTimelineAnnotations", () => {
  it("marks open rounds, code requests, conclusion, and addressed turns", () => {
    const annotations = panelTimelineAnnotations(
      [
        run(1, { lookup: "requested" }),
        run(2, { participantId: "code", kind: "lookup", askedBy: "p1" }),
        run(3, { participantId: "p2", lookup: "limit_reached" }),
        run(4, { round: 2 }),
        run(5, { round: 2, kind: "conclusion" }),
        run(6, {
          round: 0,
          totalRounds: 0,
          participantId: "code",
          kind: "lookup",
          askedBy: "user",
        }),
        run(7, {}),
      ],
      panel,
    );
    const at = (index: number) => annotations.get(RunId.make(`run-${index}`));
    expect([...annotations.values()].flatMap((annotation) => annotation.roundStart ?? [])).toEqual([
      { round: 1, total: 2 },
      { round: 2, total: 2 },
      { round: 1, total: 2 },
    ]);
    expect(at(2)).toMatchObject({ speaker: participants[2], askedBy: "asked by Opus" });
    expect(at(3)?.lookupLine).toEqual({
      label: "Code agent not called",
      detail: "2 lookups already used this round",
    });
    expect(at(5)?.conclusion).toBe(true);
    expect(at(6)).toMatchObject({ askedBy: "asked by you" });
  });

  it("marks round one again when a post replaces the rest of a running round", () => {
    const annotations = panelTimelineAnnotations(
      [run(1, {}), run(2, { participantId: "p2" })],
      panel,
      undefined,
      [{ role: "user", runId: null, createdAt: DateTime.makeUnsafe(15) }],
    );
    expect(annotations.get(RunId.make("run-2"))?.roundStart).toEqual({ round: 1, total: 2 });
  });

  it.each([
    ["p1", "passed", { label: "Opus passed" }],
    ["p1", "failed", { label: "Opus could not reply", tone: "danger", detail: "Provider detail" }],
    [
      "p1",
      "limited",
      {
        label: "Opus is out of quota · sits out this run",
        tone: "danger",
        detail: "Provider detail",
      },
    ],
    ["p1", "unavailable", { label: "Opus is unavailable · sits out this run", tone: "danger" }],
    ["p1", "timed_out", { label: "Opus was stopped after 60 minutes" }],
    ["code", "timed_out", { label: "Haiku was stopped after 60 minutes" }],
    ["p1", "paused", { label: "Opus was paused mid-reply · goes again" }],
    ["p1", "stopped", { label: "Opus was stopped" }],
    ["p1", "interrupted", undefined],
    ["p1", "replied", undefined],
  ] satisfies ReadonlyArray<readonly [string, OrchestrationV2PanelTurn["outcome"], unknown]>)(
    "maps the %s outcome %s to its transcript line",
    (participantId, outcome, expected) => {
      const turn = run(1, { participantId, outcome, outcomeDetail: "Provider detail" });
      expect(panelTimelineAnnotations([turn], panel).get(turn.id)?.outcomeLine).toEqual(expected);
    },
  );
});

it("describes who will receive a post and counts the conclusion in the Continue budget", () => {
  expect(panelSendTooltip("What next?", panel)).toBe("Send to everyone: starts 2 rounds");
  const running = { ...panel, status: "running" as const };
  const paused = { ...panel, idleReason: "paused" as const };
  expect(panelSendTooltip("What next?", running)).toBe("Send to everyone: joins this run");
  expect(panelSendTooltip("@sol What next?", running)).toBe("Ask Sol: they answer next");
  expect(panelSendTooltip("What next?", paused)).toBe(
    "Send to everyone: read when the panel resumes",
  );
  expect(panelSendTooltip("@sol What next?", paused)).toBe("Ask Sol now: the panel stays paused");
  expect(panelSendTooltip("@unknown What next?", { ...panel, rounds: 1 })).toBe(
    "Send to everyone: starts 1 round",
  );
  expect(panelSendTooltip("@sol @opus @SOL What next?", panel)).toBe("Send to Opus, Sol");
  expect(panelSendTooltip("@code What next?", panel)).toBe("Send to Haiku");
  expect(panelContinueTooltip(panel)).toBe("Runs 2 more rounds: up to 5 replies.");
});

it("matches panel participants by name or handle and labels the code agent's role", () => {
  expect(
    panelParticipantMenuItems(panel, "").map((item) => [item.label, item.description]),
  ).toEqual([
    ["Opus", "@opus"],
    ["Sol", "@sol"],
    ["Code agent", "@code"],
  ]);
  expect(panelParticipantMenuItems(panel, "OPU").map((item) => item.participant.id)).toEqual([
    "p1",
  ]);
  expect(panelParticipantMenuItems(panel, "@co").map((item) => item.participant.id)).toEqual([
    "code",
  ]);
  expect(panelParticipantMenuItems(panel, "codex")).toEqual([]);
});

describe("panelTimelineAnnotations v2", () => {
  it("carries seat, stance, new-session reason and timing", () => {
    const annotations = panelTimelineAnnotations(
      [
        {
          ...run(1, { participantId: "p2", stance: "disagree", contextReset: "resume_failed" }),
          startedAt: DateTime.makeUnsafe(1_000),
          completedAt: DateTime.makeUnsafe(221_000),
        },
        {
          ...run(2, { participantId: "code", kind: "lookup", askedBy: "p2" }),
          startedAt: DateTime.makeUnsafe(2_000),
          completedAt: null,
        },
      ],
      panel,
    );
    expect(annotations.get(RunId.make("run-1"))).toMatchObject({
      seat: 2,
      stance: "disagree",
      contextReset: "resume_failed",
      durationMs: 220_000,
    });
    const lookup = annotations.get(RunId.make("run-2"));
    expect(lookup?.seat).toBeUndefined();
    expect(lookup?.live).toBe(true);
  });

  it("does not restart the round when a v2 post joins it", () => {
    const annotations = panelTimelineAnnotations(
      [run(1, { context: "full" }), run(2, { participantId: "p2", context: "full" })],
      panel,
      undefined,
      [{ role: "user", runId: null, createdAt: DateTime.makeUnsafe(15) }],
    );
    expect(annotations.get(RunId.make("run-2"))?.roundStart).toBeUndefined();
  });

  it("marks a second miss in a row as sitting out", () => {
    const annotations = panelTimelineAnnotations(
      [
        run(1, { participantId: "p2", outcome: "failed" }),
        run(2, { participantId: "p2", round: 2, outcome: "failed" }),
      ],
      panel,
    );
    expect(annotations.get(RunId.make("run-1"))?.outcomeLine?.label).toBe("Sol could not reply");
    expect(annotations.get(RunId.make("run-2"))?.outcomeLine?.label).toBe(
      "Sol could not reply twice · sits out this run",
    );
  });

  it("summarizes the positions a conclusion closes", () => {
    const annotations = panelTimelineAnnotations(
      [
        run(1, { round: 2, stance: "agree", outcome: "replied" }),
        run(2, { participantId: "p2", round: 2, outcome: "limited" }),
        run(3, { round: 2, kind: "conclusion", outcome: "replied" }),
        run(4, { round: 1, outcome: "replied", stance: "agree" }),
        run(5, { participantId: "p2", round: 1, outcome: "passed" }),
        run(6, { round: 1, kind: "conclusion", outcome: "replied" }),
      ],
      { ...panel, idleReason: "concluded" },
    );
    expect(annotations.get(RunId.make("run-3"))).toMatchObject({
      conclusion: true,
      seat: 1,
      conclusionOutcome: { everyone: true, agreed: 1, total: 1, satOut: ["Sol"] },
    });
    expect(annotations.get(RunId.make("run-6"))?.conclusionOutcome).toEqual({
      everyone: true,
      agreed: 2,
      total: 2,
      satOut: [],
    });
  });
});

describe("panelRoster", () => {
  const runs = [
    run(1, { round: 1, outcome: "replied", context: "full" }),
    run(2, { participantId: "p2", round: 1, outcome: "replied", context: "full" }),
    run(3, { round: 2, outcome: "passed", context: "delta" }),
    run(4, {
      participantId: "p2",
      round: 2,
      context: "full",
      contextReset: "resume_failed",
    }),
  ];
  const chip = (chips: ReturnType<typeof panelRoster>, id: string) =>
    chips.find((candidate) => candidate.participant.id === id);

  it("orders panelists by seat, then the code agent", () => {
    const chips = panelRoster(panel, runs);
    expect(chips.map((candidate) => [candidate.participant.id, candidate.seat])).toEqual([
      ["p1", 1],
      ["p2", 2],
      ["code", undefined],
    ]);
  });

  it("shows who is speaking, who passed and who is next", () => {
    const running = {
      ...panel,
      status: "running" as const,
      run: { ...panel.run!, round: 2 },
      current: {
        participantId: "p2",
        kind: "reply" as const,
        round: 2,
        runId: RunId.make("run-4"),
        timedOut: false,
      },
      queue: [{ participantId: "p1", kind: "conclusion" as const, round: 2 }],
    };
    const chips = panelRoster(running, runs);
    expect(chip(chips, "p1")?.state).toBe("passed");
    expect(chip(chips, "p2")).toMatchObject({ state: "speaking", activity: "replying" });
    expect(chip(chips, "code")?.state).toBe("waiting");
    const paused = {
      ...running,
      status: "idle" as const,
      idleReason: "paused" as const,
      current: null,
      queue: [{ participantId: "p2", kind: "reply" as const, round: 2 }],
    };
    expect(chip(panelRoster(paused, runs), "p2")?.state).toBe("next");
  });

  it("marks a replied panelist and a running code agent", () => {
    const withRunAccess = {
      ...panel,
      participants: participants.map((participant) =>
        participant.role === "code_agent"
          ? { ...participant, access: "run" as const }
          : participant,
      ),
      status: "running" as const,
      run: { ...panel.run!, round: 1 },
      current: {
        participantId: "code",
        kind: "lookup" as const,
        round: 1,
        runId: RunId.make("run-9"),
        timedOut: false,
      },
    };
    const chips = panelRoster(withRunAccess, runs.slice(0, 2));
    expect(chip(chips, "p1")?.state).toBe("replied");
    expect(chip(chips, "code")).toMatchObject({ state: "speaking", activity: "running" });
  });

  it("benches a panelist and hands the conclusion to the next one", () => {
    const chips = panelRoster(
      {
        ...panel,
        seats: [{ participantId: "p1", benched: { reason: "limited", detail: "Resets 3 PM" } }],
      },
      runs,
    );
    expect(chip(chips, "p1")).toMatchObject({
      state: "benched",
      bench: { reason: "limited", detail: "Resets 3 PM" },
      writesConclusion: false,
    });
    expect(chip(chips, "p2")?.writesConclusion).toBe(true);
  });

  it("describes each participant's session", () => {
    const chips = panelRoster(panel, runs);
    expect(chip(chips, "p1")?.session).toEqual({ kind: "same", turns: 2 });
    expect(chip(chips, "p2")?.session).toEqual({ kind: "new", round: 2, reason: "resume_failed" });
    expect(chip(chips, "code")?.session).toBeUndefined();
  });
});
