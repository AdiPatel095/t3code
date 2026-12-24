import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthAccessWriteScope,
  AuthDiagnosticsReadScope,
  AuthSessionId,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  EnvironmentFoundryHttpApi,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse, HttpRouter, HttpServer } from "effect/http";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as FoundryHttp from "./http.ts";

const sessionId = Schema.decodeSync(AuthSessionId)("foundry-test");

it.effect("gives Foundry's feed to an owner's device and to nobody else", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const asked: string[] = [];
    let reply = () => new Response(`{"v":1,"accounts":[]}`);
    const client = HttpClient.make((request) => {
      asked.push(request.url);
      return Effect.succeed(HttpClientResponse.fromWeb(request, reply()));
    });
    const get = (scope: AuthEnvironmentScope) =>
      Effect.promise(async () => {
        const { handler, dispose } = HttpRouter.toWebHandler(
          HttpApiBuilder.layer(HttpApi.make("environment").add(EnvironmentFoundryHttpApi)).pipe(
            // `layerServices` below would answer file reads with "not found".
            Layer.provide(FoundryHttp.layer.pipe(Layer.provide(NodeServices.layer))),
            Layer.provide(
              Layer.succeed(EnvironmentAuthenticatedAuth, (effect) =>
                effect.pipe(
                  Effect.provideService(EnvironmentAuthenticatedPrincipal, {
                    sessionId,
                    subject: "test",
                    method: "bearer-access-token",
                    scopes: new Set([scope]),
                  }),
                ),
              ),
            ),
            Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            Layer.provide(Layer.succeed(ServerConfig.ServerConfig, config)),
            Layer.provide(HttpServer.layerServices),
            Layer.provide(NodeServices.layer),
          ),
          { disableLogger: true },
        );
        const response = await handler(new Request("http://localhost/api/foundry/feed"));
        const body: unknown = await response.json();
        await dispose();
        return response.status === 200 ? body : response.status;
      });

    expect(yield* get(AuthAccessWriteScope)).toEqual({ status: "off" });
    yield* fs.makeDirectory(config.stateDir, { recursive: true });
    yield* fs.writeFileString(
      path.join(config.stateDir, "foundry-feed-origin"),
      "http://foundry.test/\n",
    );
    expect(yield* get(AuthDiagnosticsReadScope)).toBe(403);
    expect(asked).toEqual([]);
    expect(yield* get(AuthAccessWriteScope)).toEqual({
      status: "ok",
      feed: { v: 1, accounts: [] },
    });
    expect(asked).toEqual(["http://foundry.test/v1/feed"]);
    for (const body of ["<html>", "x".repeat(1_000_001)]) {
      reply = () => new Response(body);
      expect(yield* get(AuthAccessWriteScope)).toEqual({ status: "silent" });
    }
    reply = () => new Response("{}", { status: 502 });
    expect(yield* get(AuthAccessWriteScope)).toEqual({ status: "silent" });
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(".", { prefix: "foundry-http-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
