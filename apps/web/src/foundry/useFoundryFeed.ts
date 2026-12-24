import type { EnvironmentId } from "@t3tools/contracts";
import { fetchFoundryFeed } from "@t3tools/client-runtime/state/foundryFeed";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../state/environments";
import { readPreparedConnection, usePreparedConnection } from "../state/session";
import { createFeed } from "./feedStore";

const feeds = new Map<EnvironmentId | null, ReturnType<typeof createFeed>>();

function feedOf(environmentId: EnvironmentId | null) {
  let feed = feeds.get(environmentId);
  if (!feed) {
    feed = createFeed(async (signal) => {
      const connection = environmentId && readPreparedConnection(environmentId);
      if (!connection) throw new Error("The environment is not connected.");
      return runEnvironmentSpeech(fetchFoundryFeed(connection), { signal });
    });
    feeds.set(environmentId, feed);
  }
  return feed;
}

/** The server this page came from, or on app.t3.codes the first one connected. */
export function useFoundryEnvironmentId(): EnvironmentId | null {
  const primary = usePrimaryEnvironmentId();
  const [connected = null] = useConnectedEnvironmentIds();
  return primary ?? connected;
}

const subscribeNever = () => () => undefined;

/** Whether this environment's server has a Foundry feed. Asks once per connection. */
export function useFoundryPhase(environmentId: EnvironmentId | null) {
  const feed = feedOf(environmentId);
  const connected = Option.isSome(usePreparedConnection(environmentId));
  const phase = useSyncExternalStore(
    connected ? feed.subscribe : subscribeNever,
    () => feed.getSnapshot().phase,
  );
  return connected || phase === "on" ? phase : "off";
}

/** Foundry's numbers, kept current while the page is visible. */
export function useFoundryFeed(environmentId: EnvironmentId | null) {
  const feed = feedOf(environmentId);
  return useSyncExternalStore(feed.watch, feed.getSnapshot);
}
