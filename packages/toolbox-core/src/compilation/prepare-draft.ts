import { invariant, ProductError } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import type { EditorLease } from "../projects/editor-lease";
import { readSnapshot, snapshotText } from "../projects/snapshots";
import { setDraftLibraries } from "../projects/draft-libraries";
import { approvedLibraries, compileArtifact, inspectJavascript } from "@flash/toolbox-compiler";
import type { Compiler } from "@flash/toolbox-compiler";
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
    if (/\.(m?js)$/.test(path)) {
      let aliases: string[] = [];
      try {
        aliases = inspectJavascript(source);
      } catch (error) {
        // Files outside the compiled entry graph (for example local test fixtures) do not
        // participate in the artifact and must not block preview compilation. The bundler
        // still runs inspectJavascript on every module it actually reaches.
        if (!(error instanceof ProductError)) throw error;
      }
      for (const alias of aliases) imports.add(alias);
    }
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
