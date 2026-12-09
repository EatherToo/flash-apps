import type { EditorLease } from "@flash/toolbox-core";
import type { ProviderConfig, ModelDescriptor } from "@flash/toolbox-contracts";

export interface Selection {
  provider: ProviderConfig;
  model: ModelDescriptor;
}
export interface LeaseRef {
  projectId: string;
  owner: string;
  epoch: number;
}
export function leaseRef(lease: EditorLease): LeaseRef {
  return { projectId: lease.projectId, owner: lease.owner, epoch: lease.epoch };
}
