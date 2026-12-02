import type {
  OrchestrationV2PanelParticipant,
  OrchestrationV2PanelState,
  OrchestrationV2PanelTurn,
} from "@t3tools/contracts";
import {
  PANEL_CODE_AGENT_COMMAND_LIMIT_MS,
  PANEL_CODE_AGENT_QUOTE_LINES,
  PANEL_CODE_AGENT_WORD_LIMIT,
  PANEL_CODE_HANDLE,
  PANEL_CONCLUSION_WORD_LIMIT,
  PANEL_REPLY_WORD_LIMIT,
  PANEL_TOPIC_PROMPT_MAX_CHARS,
  PANEL_TRANSCRIPT_MAX_CHARS,
  PANEL_TRANSCRIPT_MESSAGE_MAX_CHARS,
  panelCodeCallouts,
} from "@t3tools/shared/panelChat";

import type { PanelTranscriptEntry } from "./PanelTranscript.ts";

const codeHandle = `@${PANEL_CODE_HANDLE}`;
// oxlint-disable-next-line t3code/no-em-dash-copy -- Matches the specified provider prompt.
const rosterSeparator = " — ";
const codeRosterRead = `- ${codeHandle}${rosterSeparator}code agent: reads this project's code and searches the web when asked`;
const codeRosterRun = `- ${codeHandle}${rosterSeparator}code agent: reads this project's code, runs commands in it (scripts, simulators, tests, queries against local services) and searches the web when asked`;
const codeCalloutRead = `- If the discussion needs a fact from the project's code or the web (a paper, a published figure, documentation), put it on its own line starting with "${codeHandle}" followed by a short, specific question. The code agent answers before the next participant speaks. Ask only when the answer matters to the conclusion.`;
const codeCalloutRun = `- If the discussion needs a fact from the project's code, a measurement from running it (a script, simulator, test or query) or something from the web, put it on its own line starting with "${codeHandle}" followed by a short, specific request. Say exactly what to run or measure. The code agent answers before the next participant speaks. Ask only when the answer matters to the conclusion.`;
const addressedEnding = "The user addressed you directly in their latest message. Answer it.";
const repeatLine = "Your last turn did not finish, so some of this may repeat.";
const fallbackLine =
  "Your earlier conversation for this panel could not be continued, so this message restates everything.";
const trimMarker = "[…trimmed…]";
const speakerPattern = /^(?:user|@[\p{L}\p{Nd}-]+)$/u;

export type PanelPromptContext = "full" | "delta";

export type PanelPromptInput = {
  readonly panel: OrchestrationV2PanelState;
  readonly participant: OrchestrationV2PanelParticipant;
  readonly turn: Pick<OrchestrationV2PanelTurn, "kind" | "round" | "totalRounds" | "askedBy">;
  readonly topic: string;
  readonly entries: ReadonlyArray<PanelTranscriptEntry>;
  /** `delta` sends only what is new to a kept conversation; `full` opens one. */
  readonly context?: PanelPromptContext | undefined;
  /** The adapter keeps the conversation, so the opening explains that later turns are deltas. */
  readonly keepsConversation?: boolean | undefined;
  /** An opening that replaces a conversation that could not be continued. */
  readonly fallback?: boolean | undefined;
  /** A delta after the participant's own unfinished turn. */
  readonly repeat?: boolean | undefined;
  readonly requests?: ReadonlyArray<{ readonly from: string; readonly text: string }>;
  /** The conclusion's line of recorded final-round positions. */
  readonly positions?: string | undefined;
  /** The code agent runs commands: the project it reads and the only folder it may write. */
  readonly run?: { readonly projectPath: string; readonly scratchDir: string } | undefined;
};

function neutralizeClosingTags(text: string): string {
  return text.replace(/<\/message>/gi, "<\\/message>");
}

function wrapMessage(from: string, body: string): string {
  return `<message from="${from}">${body}</message>`;
}

function trimMiddle(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const remaining = limit - trimMarker.length;
  const headLength = Math.ceil(remaining / 2);
  return (
    text.slice(0, headLength) +
    trimMarker +
    text.slice(text.length - (remaining - headLength))
  ).toWellFormed();
}

function renderEntry(entry: PanelTranscriptEntry, context: PanelPromptContext): string {
  switch (entry.type) {
    case "note":
      return `[${entry.text}]`;
    case "topic":
      return context === "delta"
        ? `[The user replaced the topic. The new topic is below and replaces the earlier one.]\n${wrapMessage(
            "user",
            neutralizeClosingTags(entry.text).slice(0, PANEL_TOPIC_PROMPT_MAX_CHARS).toWellFormed(),
          )}`
        : "[The user replaced the topic here. The earlier topic is not shown.]";
    case "message":
      return wrapMessage(
        entry.from,
        trimMiddle(
          neutralizeClosingTags(entry.text) + (entry.cutOff ? " [cut off]" : ""),
          PANEL_TRANSCRIPT_MESSAGE_MAX_CHARS,
        ),
      );
  }
}

/** The newest entries that fit `budget`, oldest first, with a note for what was left out. */
function entriesBlock(
  entries: ReadonlyArray<PanelTranscriptEntry>,
  context: PanelPromptContext,
  budget: number,
): ReadonlyArray<string> {
  const valid = entries.filter(
    (entry) => entry.type !== "message" || speakerPattern.test(entry.from),
  );
  const newestFirst: string[] = [];
  let remaining = budget;
  for (let index = valid.length - 1; index >= 0; index--) {
    const line = renderEntry(valid[index]!, context);
    if (line.length + 1 > remaining) break;
    newestFirst.push(line);
    remaining -= line.length + 1;
  }
  let omitted = valid.length - newestFirst.length;
  if (omitted > 0) {
    let note = `[${omitted} earlier messages omitted]`;
    while (note.length + 1 > remaining) {
      const removed = newestFirst.pop();
      if (removed === undefined) break;
      remaining += removed.length + 1;
      omitted++;
      note = `[${omitted} earlier messages omitted]`;
    }
    newestFirst.push(note);
  }
  return newestFirst.reverse();
}

function topicLine(topic: string): string {
  return wrapMessage(
    "user",
    neutralizeClosingTags(topic).slice(0, PANEL_TOPIC_PROMPT_MAX_CHARS).toWellFormed(),
  );
}

/** The topic and the discussion so far, within the whole-prompt budget. */
function openingDiscussion(topic: string, entries: ReadonlyArray<PanelTranscriptEntry>) {
  const topicText = topicLine(topic);
  const discussion = entriesBlock(entries, "full", PANEL_TRANSCRIPT_MAX_CHARS - topicText.length);
  return [
    "Topic:",
    topicText,
    "",
    "Discussion so far:",
    ...(discussion.length === 0 ? ["(nothing yet)"] : discussion),
  ];
}

function deltaBlock(
  entries: ReadonlyArray<PanelTranscriptEntry>,
  heading: string,
  empty: string,
  repeat: boolean,
): ReadonlyArray<string> {
  const discussion = entriesBlock(entries, "delta", PANEL_TRANSCRIPT_MAX_CHARS);
  return [
    ...(repeat ? [repeatLine] : []),
    ...(discussion.length === 0 ? [empty] : [heading, ...discussion]),
  ];
}

function requestLines(
  requests: ReadonlyArray<{ readonly from: string; readonly text: string }>,
): string[] {
  const messages: string[] = [];
  for (const request of requests) {
    if (!speakerPattern.test(request.from)) continue;
    const text =
      request.from === "user" ? request.text : panelCodeCallouts(request.text).join("\n");
    if (text) messages.push(wrapMessage(request.from, neutralizeClosingTags(text)));
  }
  return messages;
}

function lookupRules(run: PanelPromptInput["run"]): string[] {
  if (run === undefined) {
    return [
      `You are the code agent (${codeHandle}) for a panel discussion inside T3 Code.`,
      "Your working directory is the project's code. You can also search the web and fetch web pages.",
      "",
      `Answer the requests addressed to ${codeHandle} below with a short summary of what you found. The panel cannot see the code or the web; your summary is all they get, so make it self-contained.`,
      "Use only tools that read: open files, search, list, web search and web fetch. Read only what you need to answer; do not survey the codebase.",
      "- Summarize in plain prose or a short list; point to evidence as path/to/file.ext:LINE for code and as the source URL for anything from the web.",
      `- Quote at most ${PANEL_CODE_AGENT_QUOTE_LINES} lines of code in total.`,
      "- Report what the code says. Do not take sides in the discussion.",
      "- If you cannot find it, say so.",
      "- Never create, edit or delete files, and never run a command that changes anything.",
      `- Stay under ${PANEL_CODE_AGENT_WORD_LIMIT} words.`,
    ];
  }
  const minutes = PANEL_CODE_AGENT_COMMAND_LIMIT_MS / 60_000;
  return [
    `You are the code agent (${codeHandle}) for a panel discussion inside T3 Code.`,
    `The project is at ${run.projectPath}. You can read it, run commands in it, search the web and fetch web pages.`,
    "",
    `Answer the requests addressed to ${codeHandle} below with what you found or measured. The panel cannot see the code, the web or your commands' output; your reply is all they get, so make it self-contained.`,
    "",
    "Running commands:",
    "- Run what the request needs: scripts, simulators, tests, queries against local databases and services on localhost, and process or log inspection.",
    "- The project is read-only. Never create, edit or delete a project file, never change git state (no commit, checkout, stash, reset, push or pull) and never install anything.",
    `- Write every output, cache and temporary file under ${run.scratchDir}. If a tool wants to write into the project, point it at that directory, or say that it cannot run read-only.`,
    `- Keep each command under ${minutes} minutes. For a long simulation, run a smaller case and say that you did.`,
    "- Stop every process you start before you answer. Do not leave servers or watchers running, and do not stop processes you did not start.",
    "- Do not ask for approval. A command that needs it is refused; if that happens, say so in your reply.",
    "",
    "Your reply:",
    `- At most ${PANEL_CODE_AGENT_WORD_LIMIT} words. Lead with the numbers.`,
    '- After each number or result, give the exact command that produced it on its own line, starting with "$ ". Give code evidence as path/to/file.ext:LINE and web evidence as the source URL.',
    `- Quote at most ${PANEL_CODE_AGENT_QUOTE_LINES} lines of code or command output in total.`,
    "- Report what the code and the runs show. Do not take sides in the discussion.",
    "- If you could not run or find something, say what you tried and why it failed.",
  ];
}

function lookupPrompt(input: PanelPromptInput): string {
  const requests = ["Requests to answer:", ...requestLines(input.requests ?? [])];
  if (input.context === "delta") {
    return [
      ...deltaBlock(
        input.entries,
        "New in the discussion since your last answer:",
        "Nothing new in the discussion since your last answer.",
        input.repeat === true,
      ),
      "",
      ...requests,
    ].join("\n");
  }
  return [
    ...lookupRules(input.run),
    ...(input.fallback === true ? ["", fallbackLine] : []),
    "",
    ...openingDiscussion(input.topic, input.entries),
    "",
    ...requests,
  ].join("\n");
}

function conclusionLines(positions: string | undefined): string[] {
  return [
    `The discussion is over. Write the panel's conclusion, at most ${PANEL_CONCLUSION_WORD_LIMIT.toLocaleString("en-US")} words, in this form:`,
    "",
    "Conclusion: <the panel's answer to the topic, two to five sentences>",
    "Decisions:",
    "- <each decision the panel settled, with its exact numbers, units, formulas or names>",
    "Agreed:",
    "- <point everyone accepted>",
    "Open:",
    '- <point still disputed, naming who holds which view by handle> (omit "Open" if none)',
    "",
    ...(positions === undefined ? [] : [positions, ""]),
    "Rules:",
    "- Report what the panel concluded, not only your own view. Do not add new arguments.",
    "- Carry every number the panel settled, exactly as last stated. If two values were posted, use the one nobody disputed afterwards; if it is still disputed, list both under Open.",
    '- Never invent a value and never write a placeholder. If the panel did not settle a value, write "not settled".',
    "- Do not claim more agreement than the positions above show.",
    "- You have no tools.",
  ];
}

function turnLine(input: PanelPromptInput, handle: string): string {
  const { turn } = input;
  if (turn.askedBy === "user" || turn.askedBy === "agent") return addressedEnding;
  if (turn.round === turn.totalRounds) {
    return `Round ${turn.round} of ${turn.totalRounds}. This is the final round: start with a line that is exactly AGREE or DISAGREE: <the point you do not accept>, then state your final position. It is your turn, ${handle}.`;
  }
  return `Round ${turn.round} of ${turn.totalRounds}. It is your turn, ${handle}.`;
}

export function buildPanelPrompt(input: PanelPromptInput): string {
  const { panel, participant, turn } = input;
  if (turn.kind === "lookup") return lookupPrompt(input);

  const handle = `@${participant.handle}`;
  const conclusion = turn.kind === "conclusion";
  if (input.context === "delta") {
    return [
      ...deltaBlock(
        input.entries,
        "New since your last turn:",
        "Nothing new since your last turn.",
        input.repeat === true,
      ),
      "",
      ...(conclusion ? conclusionLines(input.positions) : [turnLine(input, handle)]),
    ].join("\n");
  }

  const others = panel.participants.filter(
    (member) => member.role === "panelist" && member.id !== participant.id,
  );
  const otherHandle = `@${others[0]?.handle ?? participant.handle}`;
  const code = panel.participants.find((member) => member.role === "code_agent");
  const runs = code?.access === "run";
  const lines = [
    `You are ${participant.name} (${handle}), taking part in a panel discussion inside T3 Code`,
    "with other AI models and a human user.",
    "",
    "Participants:",
    `- ${handle}${rosterSeparator}${participant.name} (you)`,
    ...others.map((other) => `- @${other.handle}${rosterSeparator}${other.name}`),
    ...(code === undefined ? [] : [runs ? codeRosterRun : codeRosterRead]),
    "- The user started this discussion and can post at any time. Their messages take priority.",
    "",
    "Goal: reach a conclusion on the topic together. Be concrete: give numbers, units and decisions, not general direction.",
    "",
  ];
  if (input.keepsConversation === true && !conclusion) {
    lines.push(
      "How this conversation works:",
      "- You stay in this conversation for the whole panel. Each later turn shows only what is new since your last turn: other participants' messages, the user's messages, and notes in [brackets].",
      "",
    );
  }
  if (!conclusion) {
    lines.push(
      "How to take part:",
      "- Write your own message only. Do not write for other participants and do not start with your name.",
      `- At most ${PANEL_REPLY_WORD_LIMIT} words. Spend them on substance: numbers, formulas, concrete proposals. Do not pad, and do not repeat what others said; say "agree with ${otherHandle}" instead.`,
      "- Agree, disagree, or build on what was said, and move toward a shared answer.",
      `- Address others by handle, for example "${otherHandle}".`,
      "- You have no tools. Do not try to read files or run commands.",
      ...(code === undefined ? [] : [runs ? codeCalloutRun : codeCalloutRead]),
      "- If you agree with where the discussion has landed and have nothing new to add, reply with exactly: PASS. If everyone passes, the discussion ends.",
      "- In the final round, start your reply with a line that is exactly AGREE or DISAGREE: <the point you do not accept>. Then give your final position.",
      "",
    );
  }
  if (input.fallback === true) lines.push(fallbackLine, "");
  return [
    ...lines,
    ...openingDiscussion(input.topic, input.entries),
    "",
    ...(conclusion ? conclusionLines(input.positions) : [turnLine(input, handle)]),
  ].join("\n");
}

const benchLabel = {
  limited: "usage limit",
  unavailable: "unavailable",
  failed: "could not reply",
  timed_out: "timed out",
} as const;

/** The conclusion's line of final-round positions, as the server recorded them. */
export function panelPositionsLine(panel: OrchestrationV2PanelState): string {
  const { run } = panel;
  if (run?.agreed === true && run.roundAllPassed) return "Everyone passed: the panel agreed.";
  const stances = new Map(
    run?.stances?.map(({ participantId, stance }) => [participantId, stance]),
  );
  const positions = panel.participants
    .filter((participant) => participant.role === "panelist")
    .map((participant) => {
      const handle = `@${participant.handle}`;
      const bench = panel.seats?.find((seat) => seat.participantId === participant.id)?.benched;
      if (bench !== undefined) return `${handle} did not take part (${benchLabel[bench.reason]})`;
      const stance = stances.get(participant.id);
      return stance === undefined
        ? `${handle} gave no position`
        : `${handle} ${stance.toUpperCase()}`;
    });
  return `Positions recorded by T3 Code in the final round: ${positions.join("; ")}.`;
}
