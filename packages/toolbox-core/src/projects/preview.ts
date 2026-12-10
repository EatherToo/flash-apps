import { POLICY_VERSION } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
/** Imported reports remain quarantined; stale validated previews may still be displayed. */
export async function resolveDraftPreview(
  db: ToolboxDatabase,
  projectId: string,
  sourceHash: string,
) {
  return db.transaction("r", [db.artifacts, db.validationReports], async () => {
    const artifacts = await db.artifacts
      .where("projectId")
      .equals(projectId)
      .toArray();
    artifacts.sort(
      (a, b) =>
        Number(b.sourceHash === sourceHash) -
          Number(a.sourceHash === sourceHash) || b.createdAt - a.createdAt,
    );
    for (const artifact of artifacts) {
      const report = await db.validationReports.get(
        artifact.validationReportId,
      );
      if (
        artifact.runtimeProtocolVersion === 2 &&
        report?.passed &&
        report.projectId === projectId &&
        report.sourceHash === artifact.sourceHash &&
        report.buildProfile === artifact.buildProfile &&
        report.policyVersion === POLICY_VERSION
      )
        return artifact;
    }
    return undefined;
  });
}
