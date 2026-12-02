import type {
  ModelSelection,
  OrchestrationV2PanelAccess,
  OrchestrationV2PanelParticipant,
  OrchestrationV2PanelRole,
  OrchestrationV2PanelStance,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
} from "@t3tools/contracts";

const PANEL_MIN_PANELISTS = 2;
const PANEL_MAX_PANELISTS = 5;
const PANEL_MIN_ROUNDS = 1;
const PANEL_MAX_ROUNDS = 5;
const PANEL_DEFAULT_ROUNDS = 2;
const PANEL_TEXT_MAX_CHARS = 8_000;
// A whole prompt must stay under the 120,000-character turn input limit with its rules and topic.
const PANEL_TRANSCRIPT_MAX_CHARS = 96_000;
// Above a 500-word reply, a 1,000-word conclusion and an 8,000-character post, so none is trimmed.
const PANEL_TRANSCRIPT_MESSAGE_MAX_CHARS = 12_000;
const PANEL_TOPIC_PROMPT_MAX_CHARS = 8_000;
const PANEL_LOOKUPS_PER_ROUND = 2;
const PANEL_PANELIST_REPLY_LIMIT_MS = 3_600_000;
const PANEL_CODE_AGENT_REPLY_LIMIT_MS = 3_600_000;
const PANEL_REPLY_WORD_LIMIT = 500;
const PANEL_CONCLUSION_WORD_LIMIT = 1_000;
const PANEL_CODE_AGENT_WORD_LIMIT = 500;
const PANEL_CODE_AGENT_QUOTE_LINES = 12;
const PANEL_CODE_AGENT_COMMAND_LIMIT_MS = 300_000;
const PANEL_HANDLE_MAX_CHARS = 16;
const PANEL_CODE_HANDLE = "code";
const PANEL_TITLE_SEED_CHARS = 60;
const PANEL_AGENT_RUNNING_PER_PARENT = 2;
const PANEL_AGENT_TURNS_WITHOUT_PERSON = 100;
const PANEL_MAX_RUN_ROUNDS = 8;
const PANEL_TOPIC_REPLACEMENTS = 10;
/** `panelParticipantId` of server notices, which only official clients show. */
const PANEL_NOTICE_PARTICIPANT_ID = "panel";

/** @public */
export {
  PANEL_MIN_PANELISTS,
  PANEL_MAX_PANELISTS,
  PANEL_MIN_ROUNDS,
  PANEL_MAX_ROUNDS,
  PANEL_DEFAULT_ROUNDS,
  PANEL_TEXT_MAX_CHARS,
  PANEL_TRANSCRIPT_MAX_CHARS,
  PANEL_TRANSCRIPT_MESSAGE_MAX_CHARS,
  PANEL_TOPIC_PROMPT_MAX_CHARS,
  PANEL_LOOKUPS_PER_ROUND,
  PANEL_PANELIST_REPLY_LIMIT_MS,
  PANEL_CODE_AGENT_REPLY_LIMIT_MS,
  PANEL_REPLY_WORD_LIMIT,
  PANEL_CONCLUSION_WORD_LIMIT,
  PANEL_CODE_AGENT_WORD_LIMIT,
  PANEL_CODE_AGENT_QUOTE_LINES,
  PANEL_CODE_AGENT_COMMAND_LIMIT_MS,
  PANEL_HANDLE_MAX_CHARS,
  PANEL_CODE_HANDLE,
  PANEL_TITLE_SEED_CHARS,
  PANEL_AGENT_RUNNING_PER_PARENT,
  PANEL_AGENT_TURNS_WITHOUT_PERSON,
  PANEL_MAX_RUN_ROUNDS,
  PANEL_TOPIC_REPLACEMENTS,
  PANEL_NOTICE_PARTICIPANT_ID,
};

const PANEL_REASONING_OPTION_IDS = new Set([
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
  "thought_level",
  "thinking",
]);

export function lowestPanelModelOptions(
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): ProviderOptionSelection[] | undefined {
  const reasoning = descriptors.find(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      descriptor.type === "select" &&
      (descriptor.role === "reasoning" || PANEL_REASONING_OPTION_IDS.has(descriptor.id)),
  );
  const lowest = reasoning?.options[0];
  return reasoning && lowest ? [{ id: reasoning.id, value: lowest.id }] : undefined;
}

export function derivePanelHandle(source: string, taken: ReadonlySet<string>): string {
  const normalized = source
    .toLowerCase()
    .replace(/[^\p{L}\p{Nd}]+/gu, "-")
    .replace(/^-|-$/g, "");
  const characters = Array.from(normalized || "model");
  let handle = characters.slice(0, PANEL_HANDLE_MAX_CHARS).join("").replace(/-$/, "");
  for (let index = 2; handle === PANEL_CODE_HANDLE || taken.has(handle); index++) {
    const suffix = `-${index}`;
    const base = characters
      .slice(0, PANEL_HANDLE_MAX_CHARS - suffix.length)
      .join("")
      .replace(/-$/, "");
    handle = base + suffix;
  }
  return handle;
}

export function isPanelPass(text: string): boolean {
  return /^pass\.?$/i.test(text.trim());
}

export function panelMentionedParticipantIds(
  text: string,
  participants: ReadonlyArray<Pick<OrchestrationV2PanelParticipant, "id" | "role" | "handle">>,
): string[] {
  const handles = new Set(
    Array.from(
      text.toLowerCase().matchAll(/(?:^|\s)@([\p{L}\p{Nd}-]+)(?=$|[\s.,:;!?)])/gu),
      ([, handle]) => handle,
    ),
  );
  const codeAgentIds: string[] = [];
  const panelistIds: string[] = [];
  for (const { id, role, handle } of participants) {
    if (!handles.has(handle.toLowerCase())) continue;
    (role === "code_agent" ? codeAgentIds : panelistIds).push(id);
  }
  return [...new Set([...codeAgentIds, ...panelistIds])];
}

const panelCodeCallout = new RegExp(`^@${PANEL_CODE_HANDLE}(?:[\\s:]|$)`, "i");

export function panelCodeCallouts(text: string): string[] {
  const callouts: string[] = [];
  let fence: string | undefined;
  for (const line of text.split(/\r\n?|\n/)) {
    const trimmed = line.trim();
    const marker = /^(?:`{3,}(?=[^`]*$)|~{3,})/.exec(trimmed)?.[0];
    if (fence !== undefined) {
      if (marker?.startsWith(fence) && trimmed === marker) fence = undefined;
    } else if (marker !== undefined) {
      fence = marker;
    } else if (panelCodeCallout.test(trimmed)) {
      callouts.push(trimmed);
    }
  }
  return callouts;
}

export function panelReplyBudget(panelists: number, rounds: number): number {
  return panelists * rounds + 1;
}

export function panelTitleSeed(topic: string): string {
  const title = Array.from(topic.replace(/\s+/g, " "))
    .slice(0, PANEL_TITLE_SEED_CHARS)
    .join("")
    .trim();
  return title || "Panel chat";
}

/** A final-round position from a reply's first non-empty line: `AGREE` or `DISAGREE: <point>`. */
export function panelStance(text: string): OrchestrationV2PanelStance | undefined {
  const first = text.split(/\r\n?|\n/).find((line) => line.trim().length > 0);
  if (first === undefined) return undefined;
  const match = /^(dis)?agree(?![\p{L}\p{Nd}])/iu.exec(first.trim().replace(/^[*_#>`~\s-]+/u, ""));
  if (match === null) return undefined;
  return match[1] === undefined ? "agree" : "disagree";
}

export type PanelPlainControl =
  | { readonly type: "pause"; readonly now: boolean }
  | { readonly type: "resume" }
  | { readonly type: "continue" }
  | { readonly type: "stop" }
  | { readonly type: "topic"; readonly text: string };

/** A message an official client sends to a panel that is a control word, not a post. */
export function panelPlainControl(text: string): PanelPlainControl | undefined {
  const topic = /^topic:\s*([\s\S]*)$/iu.exec(text.trim());
  if (topic !== null) {
    const rest = topic[1]!.trim();
    return rest.length > 0 ? { type: "topic", text: rest } : undefined;
  }
  switch (text.trim().replace(/\.$/u, "").replace(/\s+/gu, " ").toLowerCase()) {
    case "pause":
      return { type: "pause", now: false };
    case "pause now":
      return { type: "pause", now: true };
    case "resume":
      return { type: "resume" };
    case "continue":
      return { type: "continue" };
    case "stop":
      return { type: "stop" };
    default:
      return undefined;
  }
}

function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

export function panelTopicKey(topic: string): string {
  return hashText(topic.trim().replace(/\s+/gu, " "));
}

/** Order-insensitive key of a roster: role, provider instance, model, options and access. */
export function panelRosterKey(
  participants: ReadonlyArray<{
    readonly role: OrchestrationV2PanelRole;
    readonly modelSelection: ModelSelection;
    readonly access?: OrchestrationV2PanelAccess | undefined;
  }>,
): string {
  const entries = participants.map(({ role, modelSelection, access }) =>
    JSON.stringify([
      role,
      modelSelection.instanceId,
      modelSelection.model,
      (modelSelection.options ?? []).map(({ id, value }) => `${id}=${String(value)}`).sort(),
      role === "code_agent" ? (access ?? "read") : null,
    ]),
  );
  return hashText(entries.sort().join("\n"));
}
