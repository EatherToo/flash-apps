import { useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { createIndexedDBJournal } from "@flash/agent-loop/browser";
import { projectSession } from "@flash/agent-loop";
import type { Message } from "@flash/agent-loop";
import { database } from "./infrastructure/app-context";
import { errorText } from "./infrastructure/browser-utils";
import { ReadOnlyConversation } from "./chat/Chat";
import { projectToolActivity } from "@flash/toolbox-core";
import { projectExecutionTimeline } from "@flash/toolbox-core";
import type { ExecutionEntry } from "@flash/toolbox-core";
import type { ToolActivity } from "@flash/toolbox-core";

export function ConversationHistory({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false),
    [selected, setSelected] = useState("");
  const [messages, setMessages] = useState<Message[]>([]),
    [error, setError] = useState("");
  const [toolSteps, setToolSteps] = useState<ToolActivity[]>([]);
  const [timeline, setTimeline] = useState<ExecutionEntry[] | undefined>();
  const sessions =
    useLiveQuery(
      () =>
        database.projectSessions
          .where("projectId")
          .equals(projectId)
          .reverse()
          .sortBy("createdAt"),
      [projectId],
    ) ?? [];
  const archives =
    useLiveQuery(
      () =>
        database.conversationArchives
          .where("projectId")
          .equals(projectId)
          .reverse()
          .sortBy("createdAt"),
      [projectId],
    ) ?? [];
  useEffect(() => {
    let disposed = false;
    setMessages([]);
    setToolSteps([]);
    setTimeline(undefined);
    setError("");
    if (!open || !selected) return;
    if (selected.startsWith("archive:")) {
      void database.conversationArchives
        .get(selected.slice(8))
        .then((archive) => {
          if (!disposed) setMessages(archive?.messages ?? []);
        });
      return () => {
        disposed = true;
      };
    }
    void createIndexedDBJournal({ databaseName: "flash-agent-product" })
      .then(async (journal) => {
        try {
          const events = await journal.read(selected);
          if (!disposed) {
            setMessages(projectSession(events).messages);
            setToolSteps(projectToolActivity(events));
            setTimeline(projectExecutionTimeline(events));
          }
        } finally {
          await journal.dispose();
        }
      })
      .catch((error) => {
        if (!disposed) setError(errorText(error));
      });
    return () => {
      disposed = true;
    };
  }, [open, selected]);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className="button secondary small">
        历史对话
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="history-conversations">
          <div className="history-heading">
            <Dialog.Title>历史对话</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="关闭历史对话">
              <X size={18} />
            </Dialog.Close>
          </div>
          <Dialog.Description>
            只读查看本机保存的对话，选择记录不会启动模型请求。
          </Dialog.Description>
          <select
            aria-label="选择历史对话"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">选择一段对话</option>
            {sessions.map((session) => (
              <option value={session.id} key={session.id}>
                {new Date(session.createdAt).toLocaleString()} ·{" "}
                {session.modelId} · 上下文{" "}
                {session.contextEpoch + 1}
              </option>
            ))}
            {archives.map((archive) => (
              <option value={`archive:${archive.id}`} key={archive.id}>
                {new Date(archive.createdAt).toLocaleString()} · 备份只读归档
              </option>
            ))}
          </select>
          {!sessions.length && !archives.length && <p>尚无历史对话。</p>}
          {error && (
            <p role="alert" className="inline-error">
              {error}
            </p>
          )}
          {selected && (
            <ReadOnlyConversation
              messages={messages}
              toolSteps={toolSteps}
              {...(timeline ? { timeline } : {})}
              projectId={projectId}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
