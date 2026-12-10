export interface InputAttachment {
  id: string;
  name: string;
  mime: string;
  blobId: string;
  bytes: number;
  originalBlobId?: string;
  originalBytes?: number;
}
export interface InputDraft {
  id: string;
  projectId?: string;
  text: string;
  attachments: InputAttachment[];
  providerId: string;
  modelId: string;
  updatedAt: number;
}
export interface Submission extends InputDraft {
  projectId: string;
  sessionId?: string;
  runId?: string;
  queueId?: string;
  status: "pending" | "accepted" | "completed" | "failed" | "interrupted" | "cancelled";
}
