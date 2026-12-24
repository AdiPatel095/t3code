// Foundry's feed document and the rules for reading it. The Mac serves the document. Limits,
// temperatures and names follow Foundry's own Swift rules (Limits, PhoneRules, Visual).
import { formatModelSlugName } from "@t3tools/shared/model";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

const FEED_VERSION = 1;

const nullable = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema));

const Window = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  scope: Schema.String,
  model: nullable(Schema.String),
  duration_s: Schema.Number,
  used_pct: Schema.Number,
  resets_at: nullable(Schema.String),
});
const ModelLimit = Schema.Struct({ model: Schema.String, back_at: nullable(Schema.String) });
const Account = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  label: Schema.String,
  short: Schema.String,
  plan: nullable(Schema.String),
  state: Schema.String,
  reason: nullable(Schema.String),
  back_at: nullable(Schema.String),
  headline: nullable(Schema.String),
  windows: Schema.Array(Window),
  models_limited: Schema.Array(ModelLimit),
  usage_checked_at: nullable(Schema.String),
  usage_error: nullable(Schema.String),
});
const Group = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  cores: Schema.Number,
  mem_bytes: Schema.Number,
});
const temperature = {
  temp_c: nullable(Schema.Number),
  temp_limit_c: nullable(Schema.Number),
};
const Machine = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.String,
  sampled_at: nullable(Schema.String),
  error: nullable(Schema.String),
  uptime_s: nullable(Schema.Number),
  cpu: nullable(Schema.Struct({ cores: Schema.Number, busy_pct: Schema.Number, ...temperature })),
  mem: nullable(
    Schema.Struct({ used_bytes: Schema.Number, total_bytes: Schema.Number, ...temperature }),
  ),
  gpu: nullable(
    Schema.Struct({
      state: Schema.String,
      name: nullable(Schema.String),
      busy_pct: nullable(Schema.Number),
      ...temperature,
    }),
  ),
  groups: nullable(Schema.Array(Group)),
});
const Document = Schema.Struct({
  v: Schema.Number,
  generated_at: Schema.String,
  machines: Schema.Array(Machine),
  proxy: Schema.Struct({ reachable: Schema.Boolean, checked_at: nullable(Schema.String) }),
  accounts: Schema.Array(Account),
});

export type FeedDocument = typeof Document.Type;
export type FeedMachine = typeof Machine.Type;
export type FeedGroup = typeof Group.Type;
export type FeedAccount = typeof Account.Type;
export type FeedWindow = typeof Window.Type;

const decodeDocument = Schema.decodeUnknownExit(Document);

/** The document, or null when it is damaged or a newer version, which would be misread. */
export function readFeed(value: unknown): FeedDocument | null {
  const document = decodeDocument(value);
  return Exit.isSuccess(document) && document.value.v === FEED_VERSION ? document.value : null;
}

export function feedTime(value: string | null | undefined): number | null {
  if (value == null) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

// Accounts

const ACCOUNT_STATES = ["ok", "warn", "limited", "paused", "partial", "off", "unknown"] as const;
type AccountState = (typeof ACCOUNT_STATES)[number];

function accountState(account: FeedAccount): AccountState {
  return ACCOUNT_STATES.find((state) => state === account.state) ?? "unknown";
}

/** Older feeds listed other model families under Antigravity; only Gemini's limits count there. */
function visibleWindows(account: FeedAccount): readonly FeedWindow[] {
  if (account.provider !== "antigravity") return account.windows;
  return account.windows.filter(({ id }) => id === "gemini-weekly" || id === "gemini-5h");
}

function limitedModels(account: FeedAccount) {
  if (account.provider !== "antigravity") return account.models_limited;
  return account.models_limited.filter(({ model }) => model.toLowerCase().startsWith("gemini"));
}

/** A window whose reset has passed says nothing until the next check reports a new figure. */
export function windowHasReset(window: FeedWindow, now: number): boolean {
  const resetsAt = feedTime(window.resets_at);
  return resetsAt !== null && resetsAt <= now;
}

/** The account's limits, shortest window first, then limits on one model such as Fable. */
export function orderedWindows(account: FeedAccount): readonly FeedWindow[] {
  const windows = visibleWindows(account);
  const byDuration = (left: FeedWindow, right: FeedWindow) => left.duration_s - right.duration_s;
  return [
    ...windows.filter(({ scope }) => scope === "account").sort(byDuration),
    ...windows
      .filter(
        ({ scope, duration_s }) =>
          scope === "model" && (duration_s > 0 || account.provider === "antigravity"),
      )
      .sort((left, right) => byDuration(left, right) || (left.id < right.id ? -1 : 1)),
  ];
}

/** Prefer the tightest account-wide window. Antigravity reports only model windows. */
export function limitingWindow(account: FeedAccount, now: number): FeedWindow | undefined {
  let tightest: FeedWindow | undefined;
  for (const window of orderedWindows(account)) {
    if (windowHasReset(window, now)) continue;
    if (tightest?.scope === "account" && window.scope !== "account") break;
    if (!tightest || window.used_pct > tightest.used_pct) tightest = window;
  }
  return tightest;
}

export function leftPercent(window: FeedWindow): number {
  return Math.round(Math.min(100, Math.max(0, 100 - window.used_pct)));
}

function isUsedUp(window: FeedWindow, now: number): boolean {
  return window.used_pct >= 100 && !windowHasReset(window, now);
}

/** The models a partly limited account can't use yet. Each one returns in its own time. */
function modelsStillLimited(account: FeedAccount, now: number) {
  return limitedModels(account).filter(({ back_at }) => {
    const backAt = feedTime(back_at);
    return backAt === null || backAt > now;
  });
}

/** `Opus 5.6` for `claude-opus-5-6`. */
export function modelName(model: string): string {
  return formatModelSlugName(model).replace(/^Claude /, "");
}

/** Limits name a family, such as `Fable`. The proxy names one model of it, `claude-fable-5-2`. */
function limitsOnModel(account: FeedAccount, model: string): readonly FeedWindow[] {
  const family = (name: string) =>
    name
      .toLowerCase()
      .replace(/^claude-/, "")
      .split("-")[0];
  return visibleWindows(account).filter(
    (window) => window.model != null && family(window.model) === family(model),
  );
}

/** What a partly limited account can't use yet, in the words of its own limits where it has any. */
export function limitedNames(account: FeedAccount, now: number): readonly string[] {
  const names = modelsStillLimited(account, now).map(({ model }) => {
    const limit = limitsOnModel(account, model)[0];
    const name = /^7-day (.+)/.exec(limit?.label ?? "")?.[1] ?? modelName(limit?.model ?? model);
    // Antigravity counts all of Gemini together, and `Gemini 4 Neon Xhigh` would fill the row.
    return account.provider === "antigravity" ? name.replace(/ .*/, "") : name;
  });
  return [...new Set(names)];
}

/**
 * The models the proxy holds back on its own, often for minutes, while their limits have room. The
 * first to return comes first. A used-up limit already says when its model returns.
 */
export function modelsHeld(account: FeedAccount, now: number) {
  if (accountState(account) !== "partial") return [];
  const returns = (at: string | null | undefined) => feedTime(at) ?? Number.MAX_SAFE_INTEGER;
  return modelsStillLimited(account, now)
    .filter(({ model }) => !limitsOnModel(account, model).some((limit) => isUsedUp(limit, now)))
    .sort((left, right) => returns(left.back_at) - returns(right.back_at));
}

/** When the account as a whole returns. A pause has no such time, only the proxy's next try. */
export function accountReturnsAt(account: FeedAccount): number | null {
  const state = accountState(account);
  return state === "limited" || state === "partial" ? feedTime(account.back_at) : null;
}

export type AccountStatus =
  | "ready"
  | "partial"
  | "limited"
  | "paused"
  | "signIn"
  | "off"
  | "unknown";

/**
 * Whether the proxy can use this account now. For a paused account `back_at` is only the proxy's
 * next try, so just the feed can end a pause.
 */
export function accountStatus(account: FeedAccount, now: number): AccountStatus {
  const state = accountState(account);
  if (state === "off" || state === "unknown") return state;
  if (state === "paused") return account.reason === "auth" ? "signIn" : "paused";
  if (state === "partial") return modelsStillLimited(account, now).length > 0 ? "partial" : "ready";
  if (state !== "limited") return "ready";
  const backAt = feedTime(account.back_at);
  return backAt === null || backAt > now ? "limited" : "ready";
}

// Machines

export function machineIsLive(machine: FeedMachine): boolean {
  return machine.status === "live";
}

/**
 * How close a part is to its own limit: 0 at 30 °C, 1 from 10 °C under the limit. Parts that
 * report no limit are read against 95 °C.
 */
function heatShare(celsius: number, limit: number | null | undefined): number {
  const top = Math.max(50, (limit ?? 95) - 10);
  return Math.max(0, Math.min(1, (celsius - 30) / (top - 30)));
}

type GraphicsState = "ok" | "needs_restart" | "unreadable" | "none";

export function graphicsState(state: string): GraphicsState {
  return state === "ok" || state === "needs_restart" || state === "none" ? state : "unreadable";
}

export function graphicsName(name: string): string {
  return name.replace(/^NVIDIA /, "").replace(/^GeForce /, "");
}

export function coresInUse(cpu: NonNullable<FeedMachine["cpu"]>): number {
  return (cpu.busy_pct * cpu.cores) / 100;
}

// What one reading can't tell

export type Heat = "normal" | "hot" | "veryHot";
type MachinePart = "cpu" | "mem" | "gpu";

export interface FeedMemory {
  readonly at: number;
  /** When each project last did noticeable work, by machine and group. */
  readonly busyAt: ReadonlyMap<string, number>;
  /** How hot each part is, by machine and part. */
  readonly heat: ReadonlyMap<string, Heat>;
}

const BUSY_CORES = 0.2;
const BUSY_BYTES = 1024 ** 3;
const BUSY_HOLD_MS = 180_000;
const MEMORY_GAP_MS = 30_000;

function heatOf(share: number, before: Heat | undefined): Heat {
  // A level ends a little below where it starts, so a part at the edge doesn't blink.
  if (share >= (before === "veryHot" ? 0.95 : 1)) return "veryHot";
  return share >= (before === undefined || before === "normal" ? 0.75 : 0.7) ? "hot" : "normal";
}

/** Carries project activity and heat from one answer to the next. */
export function remember(
  previous: FeedMemory | null,
  document: FeedDocument,
  now: number,
): FeedMemory {
  const before = previous !== null && now - previous.at <= MEMORY_GAP_MS ? previous : null;
  const busyAt = new Map<string, number>();
  const heat = new Map<string, Heat>();
  for (const machine of document.machines) {
    if (!machineIsLive(machine)) continue;
    for (const group of machine.groups ?? []) {
      const key = `${machine.id}/${group.id}`;
      const last =
        group.cores >= BUSY_CORES || group.mem_bytes >= BUSY_BYTES ? now : before?.busyAt.get(key);
      if (last !== undefined && now - last < BUSY_HOLD_MS) busyAt.set(key, last);
    }
    for (const part of ["cpu", "mem", "gpu"] as const) {
      const reading = machine[part];
      if (reading?.temp_c == null) continue;
      const key = `${machine.id}/${part}`;
      const share = heatShare(reading.temp_c, reading.temp_limit_c);
      heat.set(key, heatOf(share, before?.heat.get(key)));
    }
  }
  return { at: now, busyAt, heat };
}

export function partHeat(memory: FeedMemory, machine: FeedMachine, part: MachinePart): Heat {
  return memory.heat.get(`${machine.id}/${part}`) ?? "normal";
}

/** T3 Code itself and everything outside projects always show, so only a project can be idle. */
export function groupIsIdle(memory: FeedMemory, machine: FeedMachine, group: FeedGroup): boolean {
  if (group.kind === "t3" || group.kind === "other") return false;
  return (
    group.cores < BUSY_CORES &&
    group.mem_bytes < BUSY_BYTES &&
    !memory.busyAt.has(`${machine.id}/${group.id}`)
  );
}
