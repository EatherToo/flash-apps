/** Stable compatibility facade; transactions belong to the use case modules. */
export {
  createProject,
  createProjectFromInput,
  renameProject,
  trashProject,
} from "./projects/project-service";
export { acquireEditor, assertLease } from "./projects/editor-lease";
export type { EditorLease } from "./projects/editor-lease";
export { readSnapshot, snapshotText } from "./projects/snapshots";
export type { SourceFile, SourceSnapshot } from "./projects/snapshots";
export { createProductWorkspace } from "./projects/workspace";
export {
  checkpointFrom,
  saveCheckpoint,
  restoreCheckpoint,
} from "./projects/checkpoints";
export { setDraftLibraries } from "./projects/draft-libraries";
export { makeBlob, mimeForPath } from "./persistence/blob-store";
