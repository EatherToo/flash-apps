export interface RepairContext {
  kind: "runtime" | "compilation" | "credentials" | "timeout" | "offline" | "storage" | "ownership" | "platform";
  code: string;
  message: string;
  projectId: string;
  artifactId?: string;
  sourceHash?: string;
  draftRevision?: string;
  instanceId?: string;
  occurredAt: number;
  fingerprint: string;
}
