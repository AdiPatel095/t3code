import {
  AuthAccessWriteScope,
  EnvironmentHttpApi,
  FOUNDRY_FEED_MAX_LENGTH,
  type FoundryFeedAnswer,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import { ServerConfig } from "../config.ts";

/** Holds the address of Foundry's feed on this machine, for example `http://127.0.0.1:8445`. */
const ORIGIN_FILE = "foundry-feed-origin";

const OFF: FoundryFeedAnswer = { status: "off" };
const SILENT: FoundryFeedAnswer = { status: "silent" };
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "foundry",
  Effect.fnUntraced(function* (handlers) {
    const { stateDir } = yield* ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const client = yield* HttpClient.HttpClient;

    const readFeed = Effect.fn("foundry.readFeed")(function* () {
      const origin = yield* fs.readFileString(path.join(stateDir, ORIGIN_FILE)).pipe(
        Effect.map((text) => text.trim().replace(/\/+$/, "")),
        Effect.orElseSucceed(() => ""),
      );
      if (!origin) return OFF;
      return yield* client.execute(HttpClientRequest.get(`${origin}/v1/feed`)).pipe(
        Effect.flatMap((response) =>
          response.status === 200 ? response.text : Effect.succeed(null),
        ),
        Effect.map((body): FoundryFeedAnswer => {
          if (body === null || body.length > FOUNDRY_FEED_MAX_LENGTH) return SILENT;
          return Option.match(decodeJson(body), {
            onNone: () => SILENT,
            onSome: (feed) => ({ status: "ok", feed }),
          });
        }),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.timeout("6 seconds"),
        Effect.orElseSucceed(() => SILENT),
      );
    });

    return handlers.handle(
      "feed",
      Effect.fnUntraced(function* () {
        yield* annotateEnvironmentRequest("/api/foundry/feed");
        // The feed names every account and project, so only an owner's device reads it.
        yield* requireEnvironmentScope(AuthAccessWriteScope);
        return yield* readFeed();
      }),
    );
  }),
);
