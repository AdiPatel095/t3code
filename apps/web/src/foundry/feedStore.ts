import type { FoundryFeedAnswer } from "@t3tools/contracts";

import { readFeed, remember, type FeedDocument, type FeedMemory } from "./feed";

const INTERVAL_MS = 2_000;
/** Past this age numbers are old, whether or not an attempt has failed yet. */
const OLD_MS = 8_000;
/** How long someone who comes back sees the last numbers unmarked while the first answer arrives. */
const RETURN_MS = 1_000;

export type FeedProblem = "disconnected" | "silent" | "unreadable";

export interface FeedReading {
  readonly document: FeedDocument;
  readonly memory: FeedMemory;
  readonly at: number;
}

export interface FeedState {
  /** Whether this server has a feed at all. Without one the pages stay as upstream made them. */
  readonly phase: "loading" | "off" | "on";
  /** The last good numbers. A failed attempt leaves them in place. */
  readonly reading: FeedReading | null;
  readonly old: boolean;
  /** Why no numbers arrive, once that has lasted long enough to mention. */
  readonly problem: FeedProblem | null;
  /** The time this state was published at, so everything on screen reads the same clock. */
  readonly now: number;
}

/** Reads the feed every two seconds while someone watches it, one request at a time. */
export function createFeed(fetch: (signal: AbortSignal) => Promise<FoundryFeedAnswer>) {
  const listeners = new Set<() => void>();
  const watchers = new Set<() => void>();
  let state: FeedState = {
    phase: "loading",
    reading: null,
    old: false,
    problem: null,
    now: Date.now(),
  };
  let failure: FeedProblem | null = null;
  let watchedSince = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  let aging: ReturnType<typeof setTimeout> | undefined;
  let attempt: AbortController | null = null;

  const watched = () => watchers.size > 0 && !document.hidden;

  function publish(phase = state.phase, reading = state.reading) {
    const now = Date.now();
    const at = reading?.at ?? 0;
    const oldAt = Math.max(at + OLD_MS, watchedSince + RETURN_MS);
    state = {
      phase,
      reading,
      old: reading !== null && now >= oldAt,
      problem: now - Math.max(at, watchedSince) >= OLD_MS ? failure : null,
      now,
    };
    clearTimeout(aging);
    // A request that hangs publishes nothing, so the numbers have to turn old by themselves.
    if (reading && !state.old && watched()) aging = setTimeout(publish, oldAt - now);
    for (const listener of listeners) listener();
  }

  function accept(feed: FeedDocument): FeedReading {
    const at = Date.now();
    const last = state.reading;
    return { document: feed, memory: remember(last?.memory ?? null, feed, at), at };
  }

  async function refresh() {
    if (attempt) return;
    clearTimeout(next);
    const controller = new AbortController();
    attempt = controller;
    const answer = await fetch(controller.signal).catch(() => null);
    if (attempt !== controller) return;
    attempt = null;
    if (answer?.status === "ok") {
      const feed = readFeed(answer.feed);
      failure = feed === null ? "unreadable" : null;
      publish("on", feed === null ? state.reading : accept(feed));
    } else {
      failure = answer ? "silent" : "disconnected";
      const known = answer ? answer.status === "silent" : state.phase === "on";
      publish(known ? "on" : "off");
    }
    if (watched()) next = setTimeout(refresh, INTERVAL_MS);
  }

  function resume() {
    clearTimeout(next);
    if (!watched()) {
      clearTimeout(aging);
      return;
    }
    watchedSince = Date.now();
    publish();
    void refresh();
  }

  return {
    getSnapshot: () => state,
    /** Learns once whether there is a feed. Only `watch` keeps the numbers coming. */
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (state.phase !== "on") void refresh();
      return () => void listeners.delete(listener);
    },
    watch(listener: () => void) {
      listeners.add(listener);
      watchers.add(listener);
      if (watchers.size === 1) {
        document.addEventListener("visibilitychange", resume);
        resume();
      }
      return () => {
        listeners.delete(listener);
        watchers.delete(listener);
        if (watchers.size > 0) return;
        document.removeEventListener("visibilitychange", resume);
        clearTimeout(next);
        clearTimeout(aging);
        const abandoned = attempt;
        attempt = null;
        abandoned?.abort();
      };
    },
  };
}
