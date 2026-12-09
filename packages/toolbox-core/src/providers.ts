/** Compatibility facade. New model code belongs to models/. */
export { normalizeProviderUrl } from "./models/endpoint-policy";
export { CredentialVault } from "./models/credential-vault";
export { discoverModels, discoverModelCatalog } from "./models/model-catalog";
export {
  saveProvider,
  connectProviderCatalog,
} from "./models/provider-config-service";
export { createConfiguredAdapter } from "./models/provider-factory";
