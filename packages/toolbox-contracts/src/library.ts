export interface DuplicateProjectCommand {
  operationId: string;
  sourceProjectId: string;
  source: { kind: "draft"; expectedRevision: string } | { kind: "release"; releaseId: string };
  name: string;
}
export interface LibraryView {
  query: string;
  filter: "all" | "draft" | "trash";
  sort: "modified" | "used" | "name";
}
