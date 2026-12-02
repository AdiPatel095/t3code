import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  ensurePanelScratchDir,
  panelScratchDir,
  panelScratchFolderName,
  removePanelScratchDir,
} from "./PanelScratch.ts";

const threadId = "thread:mcp:2746b2e8:panel-start%3Ac0b57001:0";

it("names a portable folder per thread", () => {
  const name = panelScratchFolderName(threadId);
  assert.match(name, /^[A-Za-z0-9._-]+$/);
  assert.notEqual(name, panelScratchFolderName("thread:mcp:2746b2e8:panel-start%3Ac0b57001:1"));
  assert.notEqual(panelScratchFolderName("a:b"), panelScratchFolderName("a_b"));
});

it.effect("creates the scratch folder under the state folder and removes it with the panel", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-panel-scratch-" });
    const directory = yield* ensurePanelScratchDir(stateDir, threadId);
    assert.equal(directory, yield* panelScratchDir(stateDir, threadId));
    assert.equal(path.dirname(directory), path.join(stateDir, "panel-scratch"));
    yield* fileSystem.writeFileString(path.join(directory, "seed-1010.csv"), "minutes\n50\n");
    // A second turn finds it in place.
    yield* ensurePanelScratchDir(stateDir, threadId);
    assert.isTrue(yield* fileSystem.exists(path.join(directory, "seed-1010.csv")));

    yield* removePanelScratchDir(stateDir, threadId);
    assert.isFalse(yield* fileSystem.exists(directory));
    // Deleting a panel that never ran commands is not an error.
    yield* removePanelScratchDir(stateDir, "thread:never-ran");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
