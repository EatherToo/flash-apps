import type { JournalStore, Limits, ModelAdapter } from "@flash/agent-loop";
import type { InputAttachment } from "@flash/toolbox-contracts";
import type { Compiler } from "../compilation/compile-artifact";

export interface ProjectAgentOptions {
  model: ModelAdapter;
  modelId: string;
  providerId: string;
  journal?: JournalStore;
  compiler?: Compiler;
  limits?: Partial<Limits>;
}
export interface SubmitInput {
  clientRequestId: string;
  text: string;
  attachments: InputAttachment[];
}
