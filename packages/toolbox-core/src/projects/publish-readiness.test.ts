import { expect, it } from "vitest";
import { BUILD_PROFILE, POLICY_VERSION } from "@flash/toolbox-contracts";
import { projectPublishReadiness } from "./publish-readiness";

const ready = () => ({
  databaseOutdated: false, ownsEditor: true, running: false, preparing: false,
  queried: true, fileCount: 4,
  draft: { projectId: "p", contentHash: "hash", generationState: "idle" },
  current: null,
  artifact: { id: "a", projectId: "p", sourceHash: "hash", validationReportId: "r", buildProfile: BUILD_PROFILE, runtimeProtocolVersion: 2 },
  report: { id: "r", projectId: "p", sourceHash: "hash", passed: true, policyVersion: POLICY_VERSION, buildProfile: BUILD_PROFILE },
  loaded: { artifactId: "a", sourceHash: "hash" },
  inputs: [],
} as const);
it("requires complete current evidence", () => {
  expect(projectPublishReadiness(ready()).ready).toBe(true);
  for (const change of [
    { artifact: null }, { report: null }, { loaded: null },
    { artifact: { ...ready().artifact, sourceHash: "old" } },
    { artifact: { ...ready().artifact, projectId: "other" } },
    { artifact: { ...ready().artifact, buildProfile: "old" } },
    { artifact: { ...ready().artifact, runtimeProtocolVersion: 1 } },
    { report: { ...ready().report, passed: false } },
    { report: { ...ready().report, projectId: "other" } },
    { report: { ...ready().report, id: "other" } },
    { report: { ...ready().report, sourceHash: "old" } },
    { report: { ...ready().report, policyVersion: -1 } },
    { report: { ...ready().report, buildProfile: "old" } },
    { loaded: { artifactId: "old", sourceHash: "hash" } },
    { loaded: { artifactId: "a", sourceHash: "old" } },
  ]) expect(projectPublishReadiness({ ...ready(), ...change }).ready).toBe(false);
});
it("orders all blockers and distinguishes unknown checks from failures", () => {
  const result = projectPublishReadiness({
    ...ready(), databaseOutdated: true, ownsEditor: false, running: true,
    draft: { ...ready().draft, generationState: "interrupted" },
    fileCount: 0, artifact: null, report: null, loaded: null,
    inputs: [{ status: "pending" }, { status: "accepted" }, { status: "interrupted" }],
    current: { contentHash: "hash" },
  });
  expect(result.blockers.map((b) => b.code)).toEqual([
    "database_outdated", "readonly", "recovery", "running", "inputs_pending",
    "empty", "preview_required", "no_changes",
  ]);
  expect(result.primary).toEqual(result.blockers[0]);
  expect(result.blockers.find((b) => b.code === "inputs_pending")).toMatchObject({ count: 3, recoveryCount: 2 });
  expect(projectPublishReadiness({ ...ready(), queried: false }).primary?.code).toBe("checking");
  expect(projectPublishReadiness({ ...ready(), preparing: true }).primary?.code).toBe("checking");
  expect(projectPublishReadiness({ ...ready(), artifact: null, report: null }).primary?.code).toBe("validation_required");
  expect(projectPublishReadiness({ ...ready(), runtimeFailed: true }).primary?.code).toBe("preview_failed");
});
it("blocks each unfinished input status, but allows settled input", () => {
  for (const status of ["pending", "accepted", "interrupted"] as const)
    expect(projectPublishReadiness({ ...ready(), inputs: [{ status }] }).primary?.code).toBe("inputs_pending");
  expect(projectPublishReadiness({ ...ready(), inputs: [{ status: "completed" }, { status: "failed" }] }).ready).toBe(true);
  for (const generationState of ["interrupted", "needs_recovery"] as const)
    expect(projectPublishReadiness({ ...ready(), draft: { ...ready().draft, generationState } }).primary?.code).toBe("recovery");
});
it("reports each standalone host or content blocker", () => {
  for (const [change, code] of [
    [{ databaseOutdated: true }, "database_outdated"],
    [{ ownsEditor: false }, "readonly"],
    [{ running: true }, "running"],
    [{ fileCount: 0 }, "empty"],
    [{ loaded: null }, "preview_required"],
    [{ current: { contentHash: "hash" } }, "no_changes"],
  ] as const)
    expect(projectPublishReadiness({ ...ready(), ...change }).primary?.code).toBe(code);
});
