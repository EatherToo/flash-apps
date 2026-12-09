/** Compatibility facade. No module initialization or Worker contracts here. */
export { database, credentials } from "./infrastructure/app-context";
export {
  connectAgent,
  createArtifactClient,
  exportProjectBackup,
} from "./infrastructure/worker-clients";
export {
  errorText,
  runtimeUrl,
  downloadBlob,
} from "./infrastructure/browser-utils";
export { leaseRef } from "./infrastructure/worker-contracts";
export type { Selection, LeaseRef } from "./infrastructure/worker-contracts";
