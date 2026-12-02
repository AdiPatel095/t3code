import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

/** Thread ids carry `:` and `%`; keep the folder name portable and distinct per thread. */
export function panelScratchFolderName(threadId: string): string {
  return threadId.replace(
    /[^A-Za-z0-9._-]/g,
    (character) => `_${character.codePointAt(0)!.toString(16)}_`,
  );
}

/** A run-mode code agent's only writable folder: outside the project, one per panel thread. */
export const panelScratchDir = Effect.fn("PanelScratch.dir")(function* (
  stateDir: string,
  threadId: string,
) {
  const path = yield* Path.Path;
  return path.join(stateDir, "panel-scratch", panelScratchFolderName(threadId));
});

export const ensurePanelScratchDir = Effect.fn("PanelScratch.ensure")(function* (
  stateDir: string,
  threadId: string,
) {
  const directory = yield* panelScratchDir(stateDir, threadId);
  yield* (yield* FileSystem.FileSystem).makeDirectory(directory, { recursive: true });
  return directory;
});

export const removePanelScratchDir = Effect.fn("PanelScratch.remove")(function* (
  stateDir: string,
  threadId: string,
) {
  const directory = yield* panelScratchDir(stateDir, threadId);
  yield* (yield* FileSystem.FileSystem).remove(directory, { recursive: true, force: true });
});
