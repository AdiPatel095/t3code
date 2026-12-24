import * as Effect from "effect/Effect";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";

/** Foundry's account limits and machine readings, fetched by the environment's own server. */
export const fetchFoundryFeed = Effect.fn("clientRuntime.state.fetchFoundryFeed")(function* (
  prepared: PreparedConnection,
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    prepared,
    signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
    group: "foundry",
    method: "GET",
    url: (urls) => urls.feed(),
    timeoutMs: 8_000,
    request: ({ client, headers }) => client.feed({ headers }),
  });
});
