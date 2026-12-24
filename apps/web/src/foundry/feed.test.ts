import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  accountStatus,
  groupIsIdle,
  limitedNames,
  modelsHeld,
  partHeat,
  readFeed,
  remember,
  orderedWindows,
  type FeedAccount,
  type FeedDocument,
  type FeedMemory,
  type FeedWindow,
} from "./feed";
import type { FoundryFeedAnswer } from "@t3tools/contracts";
import { createFeed } from "./feedStore";

const START = Date.parse("2026-12-23T03:00:00Z");
const MINUTE = 60_000;
const at = (minutes: number) => new Date(START + minutes * MINUTE).toISOString();
const limit = (id: string, used: number, extra: Partial<FeedWindow> = {}): FeedWindow => ({
  id,
  label: id,
  scope: "account",
  duration_s: 604_800,
  used_pct: used,
  resets_at: at(2_880),
  ...extra,
});
const account = (extra: Partial<FeedAccount>): FeedAccount => ({
  id: "a",
  provider: "claude",
  label: "ada@example.com",
  short: "ada",
  state: "ok",
  windows: [],
  models_limited: [],
  ...extra,
});
const sample = {
  v: 1,
  generated_at: at(0),
  machines: [{ id: "mac", name: "Studio", status: "live", added_later: true }],
  proxy: { reachable: true },
  accounts: [account({ windows: [limit("week", 40)] })],
};
it("reads older and unfamiliar documents, and refuses ones it would misread", () => {
  expect(readFeed(sample)).toMatchObject({ machines: [{ name: "Studio" }] });
  expect(readFeed({ ...sample, v: 2 })).toBeNull();
  expect(readFeed({ ...sample, accounts: null })).toBeNull();
});

it.each([
  ["limited", null, 60, "limited"],
  ["limited", null, -1, "ready"],
  // For a paused account the time is only the proxy's next try, never a promise.
  ["paused", "auth", -1, "signIn"],
  ["paused", "error", -1, "paused"],
  ["off", null, -1, "off"],
  ["state of the future", null, -1, "unknown"],
] as const)("reads %s (%s) returning in %i min as %s", (state, reason, minutes, status) => {
  expect(accountStatus(account({ state, reason, back_at: at(minutes) }), START)).toBe(status);
});

it("lets each model of a partly limited account return by itself", () => {
  const partial = account({
    state: "partial",
    back_at: at(60),
    models_limited: [
      { model: "Fable", back_at: at(60) },
      { model: "Opus", back_at: at(120) },
    ],
  });
  const still = (minutes: number) => limitedNames(partial, START + minutes * MINUTE);
  expect([still(0), still(60), still(120)]).toEqual([["Fable", "Opus"], ["Opus"], []]);
  expect(accountStatus(partial, START + 120 * MINUTE)).toBe("ready");
});

it("tells a used-up limit from a model the proxy only holds back for a while", () => {
  /** The words beside the account, the models held back, and its limits. */
  const read = (
    provider: string,
    windows: readonly FeedWindow[],
    models: readonly (readonly [string, number])[],
  ) => {
    const models_limited = models.map(([model, minutes]) => ({ model, back_at: at(minutes) }));
    const partial = account({ provider, state: "partial", windows, models_limited });
    return [
      limitedNames(partial, START),
      modelsHeld(partial, START).map(({ model }) => model),
      orderedWindows(partial).map(({ id }) => id),
    ];
  };
  const fable = (used: number) =>
    limit("fable", used, { label: "7-day Fable", scope: "model", model: "Fable" });
  const gemini = (used: number) => [
    limit("gemini-weekly", 40, { scope: "model", model: "Gemini" }),
    limit("gemini-5h", used, { scope: "model", model: "Gemini", duration_s: 18_000 }),
  ];
  const [opus, fableKey, geminiKey] = [
    "claude-opus-5-6",
    "claude-fable-5-2",
    "gemini-4-neon-xhigh",
  ];

  expect(read("claude", [fable(60)], [[fableKey, 10]])).toEqual([["Fable"], [fableKey], ["fable"]]);
  expect(
    read(
      "claude",
      [fable(100)],
      [
        ["Fable", 2_880],
        [fableKey, 20],
        [opus, 10],
      ],
    ),
  ).toEqual([["Fable", "Opus 5.6"], [opus], ["fable"]]);
  expect(read("antigravity", gemini(60), [[geminiKey, 10]])).toEqual([
    ["Gemini"],
    [geminiKey],
    ["gemini-5h", "gemini-weekly"],
  ]);
  expect(
    read("antigravity", gemini(100), [
      ["Gemini", 60],
      [geminiKey, 60],
    ]),
  ).toEqual([["Gemini"], [], ["gemini-5h", "gemini-weekly"]]);
  // No limit to name it by, and the model's full name would push the account's name out of the row.
  expect(read("antigravity", [], [[geminiKey, 10]])[0]).toEqual(["Gemini"]);
});

it("keeps a project listed for a while after its work ends, and a hot part hot until it cools", () => {
  const linux = (cores: number, celsius: number): FeedDocument["machines"][number] => ({
    id: "linux",
    name: "Workshop",
    status: "live",
    cpu: { cores: 24, busy_pct: 1, temp_c: celsius, temp_limit_c: 100 },
    groups: [{ id: "p", kind: "project", title: "Corner Shop", cores, mem_bytes: 1_000 }],
  });
  let memory: FeedMemory | null = null;
  const seen = (seconds: number, cores: number, celsius: number) => {
    const machine = linux(cores, celsius);
    const document: FeedDocument = { ...sample, machines: [machine] };
    memory = remember(memory, document, START + seconds * 1_000);
    return [groupIsIdle(memory, machine, machine.groups![0]!), partHeat(memory, machine, "cpu")];
  };
  expect(seen(0, 0.1, 74)).toEqual([true, "normal"]);
  expect(seen(1, 2, 83)).toEqual([false, "hot"]);
  expect(seen(2, 0, 73)).toEqual([false, "hot"]);
  expect(seen(3, 0, 71)).toEqual([false, "normal"]);
  for (let second = 20; second < 181; second += 20) expect(seen(second, 0, 90)[0]).toBe(false);
  expect(seen(181, 0, 88)).toEqual([true, "veryHot"]);
  // After a gap nothing earlier counts any more.
  expect(seen(240, 0, 88)).toEqual([true, "hot"]);
});

type Fetch = (signal: AbortSignal) => Promise<FoundryFeedAnswer>;
const answer: FoundryFeedAnswer = { status: "ok", feed: JSON.parse(JSON.stringify(sample)) };
const page = { hidden: false, show: () => undefined as void };
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  page.hidden = false;
  vi.stubGlobal("document", {
    get hidden() {
      return page.hidden;
    },
    addEventListener: (_: string, listener: () => void) => (page.show = listener),
    removeEventListener: () => undefined,
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(first: Fetch = async () => answer) {
  const fetch = vi.fn<Fetch>(first);
  const feed = createFeed(fetch);
  const shown = () => {
    const { phase, reading, old, problem } = feed.getSnapshot();
    return { phase, loaded: reading !== null, old, problem };
  };
  return { fetch, feed, shown, changed: vi.fn() };
}
const good = { phase: "on", loaded: true, old: false, problem: null };
const seconds = (count: number) => vi.advanceTimersByTimeAsync(count * 1_000);

it("asks once whether there is a feed, and keeps reading only while someone can see it", async () => {
  const { fetch, feed, shown, changed } = setup();
  feed.subscribe(changed);
  await seconds(10);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(shown().phase).toBe("on");
  const stop = feed.watch(changed);
  await seconds(5);
  expect(fetch).toHaveBeenCalledTimes(4);
  page.hidden = true;
  page.show();
  await seconds(60);
  expect(fetch).toHaveBeenCalledTimes(4);
  page.hidden = false;
  page.show();
  await seconds(0.5);
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(shown()).toEqual(good);
  stop();
  await seconds(60);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("leaves the page as it was where there is no feed or the server doesn't know it", async () => {
  for (const reply of [
    async () => ({ status: "off" }) as const,
    () => Promise.reject(new Error()),
  ]) {
    const { feed, shown, changed } = setup(reply);
    feed.subscribe(changed);
    await seconds(0);
    expect(shown().phase).toBe("off");
  }
});

it("marks numbers old while a request hangs, and says why once it gives up", async () => {
  const { fetch, feed, shown, changed } = setup();
  feed.watch(changed);
  await seconds(0);
  let give: (reason: Error) => void = () => undefined;
  fetch.mockImplementation(() => new Promise((_, reject) => (give = reject)));
  await seconds(7.9);
  expect(shown()).toEqual(good);
  await seconds(0.1);
  expect(shown()).toEqual({ ...good, old: true });
  give(new Error("timed out"));
  await seconds(0);
  expect(shown()).toEqual({ ...good, old: true, problem: "disconnected" });
  fetch.mockImplementation(async () => ({ status: "silent" }));
  await seconds(2);
  expect(shown().problem).toBe("silent");
  fetch.mockImplementation(async () => answer);
  await seconds(2);
  expect(shown()).toEqual(good);
});
