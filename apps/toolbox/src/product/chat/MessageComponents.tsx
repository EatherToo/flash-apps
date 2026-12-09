import { useContext } from "react";
import {
  MessagePrimitive,
  ActionBarPrimitive,
  useAuiState,
} from "@assistant-ui/react";
import type { ImageMessagePartProps } from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";
import { Copy } from "lucide-react";
import type { ExecutionEntry } from "@flash/toolbox-core";
import { ExecutionCard } from "./ExecutionCard";
import { ExecutionProjectContext } from "./contexts";

const imagePart = ({ image }: ImageMessagePartProps) => (
  <img className="chat-part-image" src={image} alt="参考图片" />
);
function Markdown() {
  return (
    <MarkdownTextPrimitive
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeSanitize]}
      skipHtml
      components={{
        img: () => null,
        a: ({ children, href }) => (
          <a href={href} target="_blank" rel="noopener noreferrer">
            {children}
          </a>
        ),
      }}
    />
  );
}
export function UserMessage() {
  return (
    <MessagePrimitive.Root className="message user">
      <MessagePrimitive.Parts components={{ Image: imagePart }} />
    </MessagePrimitive.Root>
  );
}
export function AssistantMessage() {
  const execution = useAuiState(
    (state) => state.message.metadata.custom.execution,
  ) as Exclude<ExecutionEntry, { kind: "message" }> | undefined;
  const projectId = useContext(ExecutionProjectContext);
  if (execution)
    return (
      <MessagePrimitive.Root className="execution-message">
        <ExecutionCard
          entry={execution}
          {...(projectId ? { projectId } : {})}
        />
      </MessagePrimitive.Root>
    );
  return (
    <MessagePrimitive.Root className="message assistant">
      <MessagePrimitive.Parts
        components={{ Text: Markdown, Image: imagePart }}
      />
      <ActionBarPrimitive.Root className="message-actions">
        <ActionBarPrimitive.Copy className="icon-button" aria-label="复制回复">
          <Copy size={15} />
        </ActionBarPrimitive.Copy>
      </ActionBarPrimitive.Root>
    </MessagePrimitive.Root>
  );
}
