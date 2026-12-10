import { invariant } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import type { EditorLease } from "../projects/editor-lease";
import { readSnapshot, snapshotText } from "../projects/snapshots";
import { setDraftLibraries } from "../projects/draft-libraries";
import { compileArtifact } from "./compile-artifact";
import { inspectJavascript } from "./javascript-policy";
import type { Compiler } from "./compile-artifact";
import { approvedLibraries } from "./approved-libraries";
import { storeArtifact } from "../projects/publishing";

export async function prepareDraftArtifact(
  db: ToolboxDatabase,
  lease: EditorLease,
  compiler: Compiler,
  signal?: AbortSignal,
) {
  let snapshot = await readSnapshot(db, lease.projectId);
  const texts = await snapshotText(snapshot),
    imports = new Set<string>();
  for (const [path, source] of Object.entries(texts))
    if (/\.(m?js)$/.test(path))
      for (const alias of inspectJavascript(source)) imports.add(alias);
  const approved = await approvedLibraries(),
    locks = [...snapshot.draft.dependencyLock];
  let changed = false;
  for (const alias of imports) {
    if (locks.some((lock) => lock.alias === alias)) continue;
    const library = approved.find((library) => library.alias === alias);
    invariant(library, "LIBRARY_DENIED", `审核目录中没有 ${alias}。`);
    locks.push({
      alias,
      packageName: library.packageName,
      version: library.version,
      artifactHash: library.artifactHash,
    });
    changed = true;
  }
  if (changed) {
    await setDraftLibraries(db, lease, snapshot.draft.revision, locks);
    snapshot = await readSnapshot(db, lease.projectId);
  }
  const result = await compileArtifact(snapshot, compiler, signal);
  await storeArtifact(db, result.artifact, result.report);
  return result;
}
