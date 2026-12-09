import { useEffect, useState } from "react";
import { projectSession } from "@flash/agent-loop";
import type { Message } from "@flash/agent-loop";
import { createIndexedDBJournal } from "@flash/agent-loop/browser";
import {
  projectExecutionTimeline,
  projectToolActivity,
} from "@flash/toolbox-core";
import type { ExecutionEntry, ToolActivity } from "@flash/toolbox-core";
import { errorText } from "../infrastructure/browser-utils";

export function useExecutionHistory(
  sessionId: string | undefined,
  contextEpoch: number | undefined,
  journalRevision: number,
  liveRunId: string | undefined,
  onError: (message: string) => void,
) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [toolSteps, setToolSteps] = useState<ToolActivity[]>([]);
  const [timeline, setTimeline] = useState<ExecutionEntry[]>([]);
  useEffect(() => {
    let disposed = false;
    if (!sessionId) {
      setMessages([]);
      setToolSteps([]);
      setTimeline([]);
      return;
    }
    void createIndexedDBJournal({ databaseName: "flash-agent-product" })
      .then(async (journal) => {
        try {
          const history = await journal.read(sessionId);
          if (!disposed) {
            setMessages(projectSession(history).messages);
            setTimeline(
              projectExecutionTimeline(
                history,
                liveRunId ? { activeRunId: liveRunId } : {},
              ),
            );
            setToolSteps(
              projectToolActivity(
                history,
                liveRunId ? { activeRunId: liveRunId } : {},
              ),
            );
          }
        } finally {
          await journal.dispose();
        }
      })
      .catch((error) => {
        if (!disposed) onError(errorText(error));
      });
    return () => {
      disposed = true;
    };
  }, [sessionId, contextEpoch, journalRevision, liveRunId]);
  return { messages, setMessages, toolSteps, timeline };
}
