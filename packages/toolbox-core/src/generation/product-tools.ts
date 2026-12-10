import { createWorkspaceTools, defineTool } from "@flash/agent-loop";
import type { AgentTool } from "@flash/agent-loop";
import { invariant } from "@flash/toolbox-contracts";
import type { ToolboxDatabase } from "../persistence/database";
import type { EditorLease } from "../projects/editor-lease";
import { createProductWorkspace } from "../projects/workspace";
import { readSnapshot } from "../projects/snapshots";
import { prepareDraftArtifact } from "../compilation/prepare-draft";
import type { Compiler } from "../compilation/compile-artifact";
import { approvedLibraries } from "../compilation/approved-libraries";

export async function createProductTools(
  db: ToolboxDatabase,
  lease: EditorLease,
  compiler?: Compiler,
): Promise<AgentTool[]> {
  const tools: AgentTool[] = [
    ...createWorkspaceTools(createProductWorkspace(db, lease)),
  ];
  if (compiler) {
    tools.push(
      defineTool({
        name: "check_app",
        description:
          "Validate and bundle the current app draft. Does not run or publish code.",
        inputSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        execution: "exclusive",
        effect: "read",
        execute: async (_input, context) => {
          const result = await prepareDraftArtifact(
            db,
            lease,
            compiler,
            context.signal,
          );
          return {
            outcome: "succeeded",
            content: JSON.stringify({
              artifactId: result.artifact.id,
              sourceHash: result.artifact.sourceHash,
              diagnostics: result.report.diagnostics,
            }),
          };
        },
      }),
    );
    tools.push(
      defineTool({
        name: "preview_app",
        description:
          "Prepare the latest draft and ask the host UI to load it in the isolated app preview. Does not publish.",
        inputSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        execution: "exclusive",
        effect: "read",
        execute: async (_input, context) => {
          const result = await prepareDraftArtifact(
            db,
            lease,
            compiler,
            context.signal,
          );
          context.emitProgress({
            type: "preview_requested",
            artifactId: result.artifact.id,
            sourceHash: result.artifact.sourceHash,
          });
          return {
            outcome: "succeeded",
            content: JSON.stringify({
              artifactId: result.artifact.id,
              status: "preview_requested",
              note: "Loading is asynchronous. Read preview events to check.",
            }),
          };
        },
      }),
    );
    tools.push(
      defineTool({
        name: "read_preview_events",
        description:
          "Read actual host preview loading state for the current draft.",
        inputSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        execution: "parallel",
        effect: "read",
        execute: async () => {
          const draft = (await readSnapshot(db, lease.projectId)).draft;
          const artifacts = await db.artifacts
            .where("sourceHash")
            .equals(draft.contentHash)
            .filter((row) => row.projectId === lease.projectId)
            .toArray();
          const checks = await db.runtimeChecks.bulkGet(
            artifacts.map((artifact) => artifact.id),
          );
          return {
            outcome: "succeeded",
            content: JSON.stringify({
              loaded: checks.some(Boolean),
              artifactIds: artifacts.map((row) => row.id),
              note: "Load success is not proof of business correctness.",
            }),
          };
        },
      }),
    );
  }
  const libraries = await approvedLibraries();
  tools.push(
    defineTool<{ alias: string }>({
      name: "read_app_library",
      description:
        "Read fixed API documentation of an approved local app library. Cannot install packages.",
      inputSchema: {
        type: "object",
        properties: { alias: { type: "string" } },
        required: ["alias"],
        additionalProperties: false,
      },
      execution: "parallel",
      effect: "read",
      execute: async (input) => {
        const library = libraries.find(
          (library) => library.alias === input.alias,
        );
        invariant(library, "LIBRARY_DENIED", "该库不在审核目录。");
        return { outcome: "succeeded", content: library.documentation };
      },
    }) as AgentTool,
  );
  return tools;
}
