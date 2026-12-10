import type { ToolboxDatabase } from "../persistence/database";

/** All durable Blob roots, read inside the collector's existing transaction. */
export const blobReferenceTables = (db: ToolboxDatabase) => [
  db.draftFiles,
  db.checkpoints,
  db.artifacts,
  db.inputDrafts,
  db.submissions,
  db.operations,
];

export async function collectBlobReferences(
  db: ToolboxDatabase,
): Promise<Set<string>> {
  const reachable = new Set<string>();
  await db.operations.toCollection().each((operation) => {
    for (const file of operation.fileChanges ?? []) {
      if (file.beforeBlobId) reachable.add(file.beforeBlobId);
      reachable.add(file.afterBlobId);
    }
  });
  await db.draftFiles.toCollection().each((row) => {
    reachable.add(row.blobId);
  });
  await db.checkpoints.toCollection().each((cp) => {
    for (const file of cp.files) reachable.add(file.blobId);
  });
  await db.artifacts.toCollection().each((artifact) => {
    for (const file of artifact.resources) reachable.add(file.blobId);
  });
  await db.inputDrafts.toCollection().each((input) => {
    for (const image of input.attachments) {
      reachable.add(image.blobId);
      if (image.originalBlobId) reachable.add(image.originalBlobId);
    }
  });
  await db.submissions.toCollection().each((input) => {
    for (const image of input.attachments) {
      reachable.add(image.blobId);
      if (image.originalBlobId) reachable.add(image.originalBlobId);
    }
  });
  return reachable;
}
