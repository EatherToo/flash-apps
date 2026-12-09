/** Compatibility facade; projection is pure and file preview is a separate query. */
export {
  projectExecutionTimeline,
  projectStreamingTool,
} from "./execution/timeline";
export { loadFileChangePreview } from "./execution/file-changes";
export type {
  ExecutionEntry,
  StreamingTool,
  FileChangePreview,
} from "./execution/types";
