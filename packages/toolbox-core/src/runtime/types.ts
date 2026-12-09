import type { Artifact } from "@flash/toolbox-contracts";
import type { FileHost } from "../file-capabilities";

export type RuntimeEvent = {
  type:
    | "ready"
    | "loaded"
    | "error"
    | "log"
    | "compute-started"
    | "compute-ended";
  instanceId: string;
  message?: string;
};
export interface RuntimeMountOptions {
  container: HTMLElement;
  runtimeUrl: string;
  artifact: Artifact;
  dataNamespace: string;
  readonly?: boolean;
  onEvent?: (event: RuntimeEvent) => void;
  pickFiles?: FileHost["pick"];
  downloadFile?: FileHost["download"];
  computeTimeoutMs?: number;
}
