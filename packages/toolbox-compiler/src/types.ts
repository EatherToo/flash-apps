import type { LibraryLock } from "@flash/toolbox-contracts";

export interface CompileSourceFile {
  path: string;
  blobId: string;
  data: Blob;
  mime: string;
}

/** Minimal source snapshot required for authoritative artifact compilation. */
export interface CompileSourceSnapshot {
  project: { id: string };
  draft: { contentHash: string; dependencyLock: LibraryLock[] };
  files: readonly CompileSourceFile[];
}
