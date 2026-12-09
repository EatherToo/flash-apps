import { ToolboxDatabase, CredentialVault } from "@flash/toolbox-core";

/** Page-owned services. Workers create and dispose their own connections. */
export const database = new ToolboxDatabase();
export const credentials = new CredentialVault();
