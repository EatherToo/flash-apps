import { flushInputWriters } from "@flash/toolbox-core";
import type { createInputWriter } from "@flash/toolbox-core";
import type { InputDraft } from "@flash/toolbox-contracts";

export const inputWriters = new Map<
  string,
  ReturnType<typeof createInputWriter<InputDraft>>
>();
export const flushAllInputDrafts = () =>
  flushInputWriters(inputWriters.values());
