export type PublishBlockerCode =
  | "database_outdated" | "readonly" | "recovery" | "running"
  | "inputs_pending" | "empty" | "checking" | "validation_required"
  | "preview_required" | "preview_failed" | "no_changes";

export interface PublishBlocker {
  code: PublishBlockerCode;
  count?: number;
  recoveryCount?: number;
}
export interface PublishReadiness {
  ready: boolean;
  primary: PublishBlocker | null;
  blockers: PublishBlocker[];
}
