# 02：核心数据协议

## 1. 协议原则

内部采用 provider-neutral 消息。Anthropic 的 user/tool_result、OpenAI 的 tool role、签名推理块和服务端响应 ID 均由 Adapter 映射。

所有跨存储、Worker、Provider 和工具边界的数据都有运行时校验。TypeScript 类型不代替校验。

本文的接口为关键字段草案；应在实现阶段从 Schema 生成或验证对应类型，避免双份定义漂移。

## 2. 身份

```ts
type Brand<T, Name extends string> = T & { readonly __brand: Name };
type SessionId = Brand<string, "SessionId">;
type RunId = Brand<string, "RunId">;
type StepId = Brand<string, "StepId">;
type AttemptId = Brand<string, "AttemptId">;
type MessageId = Brand<string, "MessageId">;
type InvocationId = Brand<string, "InvocationId">;
type InputId = Brand<string, "InputId">;
type InteractionId = Brand<string, "InteractionId">;

interface IDFactory {
  next(kind: string): string;
}
```

- 默认 IDFactory 使用 Web Crypto 的 UUID；测试注入确定性工厂。
- Provider tool call ID 和 SDK InvocationId 分开，保留映射。
- 同一个 Step 的重试有不同 AttemptId。
- 未成功提交的 attempt 不生成可执行 Invocation。
- Journal 的 sequence 在 Session 内严格递增，由 Store 分配。

## 3. JSON 与二进制

```ts
type JsonValue =
  | null | boolean | number | string
  | JsonValue[]
  | { [key: string]: JsonValue };

interface ArtifactRef {
  id: string;
  mediaType: string;
  byteLength: number;
  sha256?: string;
  name?: string;
}
```

JsonValue 拒绝 NaN、Infinity、BigInt、函数、循环引用与任意实例。二进制由 ArtifactStore 保存，不塞进 JSON 日志。摘要 hash 用于完整性与去重，不是授权依据。

## 4. 消息

```ts
type ToolArguments =
  | { status: "valid"; value: JsonValue }
  | { status: "invalid"; raw: string; error: string };

type ContentPart =
  | { type: "text"; text: string }
  | { type: "media"; ref: ArtifactRef; alt?: string }
  | {
      type: "tool-call";
      invocationId: InvocationId;
      providerCallId: string;
      name: string;
      arguments: ToolArguments;
    };

interface MessageBase {
  id: MessageId;
  createdAt: number;
  source: "user" | "model" | "tool" | "system";
}

type ModelMessage =
  | (MessageBase & {
      role: "system";
      content: string;
      section?: { name: string; version: string };
    })
  | (MessageBase & { role: "user"; content: ContentPart[] })
  | (MessageBase & {
      role: "assistant";
      content: ContentPart[];
      finish: Finish;
      native?: NativeEnvelope;
    })
  | (MessageBase & {
      role: "tool";
      invocationId: InvocationId;
      providerCallId: string;
      name: string;
      content: ToolModelContent[];
      outcome: ToolOutcome;
    });
```

实际实现可将 user content 限制为 text/media，避免构造不合法组合。不同 role 使用独立 discriminated schema。

无效 JSON 不退化为可执行的 `{}`。保留 invalid 分支并产生输入错误结果；为满足 Provider 历史协议，Adapter 可以仅在回放序列化时使用占位参数并附对应错误结果，但占位值绝不能进入工具执行器。

## 5. Finish 与原生状态

```ts
interface Finish {
  reason:
    | "stop" | "tool_calls" | "length"
    | "content_filter" | "error" | "unknown";
  raw?: string;
  detail?: string;
  complete: boolean;
}

interface NativeEnvelope {
  provider: string;
  protocol: string;
  model?: string;
  version: number;
  data: JsonValue;
}
```

规则：

- `length` 可能是完整协议响应，但不允许执行其中客户端工具。
- `unknown` 或 complete=false 不得当作成功完成。
- reasoning signature、加密推理和续接 token 可放 NativeEnvelope，默认不展示、不进入普通日志。
- NativeEnvelope 是数据，不可执行；大小有上限。
- Provider 或模型切换时，Adapter 明确转换、拒绝或去除不兼容 native 状态，并记录转换决策。
- 第一版不保证所有模型之间无损切换。

## 6. ModelAdapter

```ts
interface ModelAdapter {
  readonly id: string;
  capabilities(model: ModelSelection): ModelCapabilities;
  prepare(
    request: CanonicalRequest,
    signal: AbortSignal
  ): Promise<PreparedModelCall>;
}

interface PreparedModelCall {
  readonly request: CanonicalRequest;
  readonly fingerprint: string;
  stream(options: {
    attemptId: AttemptId;
    signal: AbortSignal;
  }): AsyncIterable<ModelStreamEvent>;
}

interface CanonicalRequest {
  model: ModelSelection;
  messages: readonly ModelMessage[];
  tools: readonly ToolDeclaration[];
  maxOutputTokens: number;
  toolChoice: "auto" | "none" | { name: string };
  metadata: { sessionId: SessionId; runId: RunId; stepId: StepId };
}
```

prepared call 不把凭据内容写进 request。凭据每次实际发送时获取，允许 token 刷新；这不改变语义请求快照。网络与供应商拥有的副作用必须在 Adapter 能力中说明。

## 7. Usage

```ts
interface UsageRecord {
  attemptId: AttemptId;
  purpose: "main" | "compaction" | "auxiliary";
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  contextTokens?: number;
  cost?: {
    usd: number;
    source: "provider" | "estimate";
    pricingVersion?: string;
  };
  completeness: "complete" | "partial" | "unknown";
}
```

- input/cache/reasoning 的包含关系由 Provider 契约描述，不能简单相加成计费 token。
- contextTokens 表示最近请求上下文，不累计。
- 请求重试按实际 attempt 记账；无法获得计费用量时标记 unknown。
- 同一 attempt 的 usage 更新按 Provider 的 cumulative/delta 规则合并。
- 聚合结果附带 unknownAttemptCount，不能把缺失值折成可信零。

## 8. 工具结果

```ts
type ToolOutcome =
  | "succeeded" | "failed" | "partial" | "denied"
  | "cancelled" | "not_started" | "unknown";

interface ToolResult<Data = JsonValue> {
  outcome: ToolOutcome;
  content: ToolModelContent[];
  data?: Data;
  artifacts?: ArtifactRef[];
  error?: SDKErrorData;
  effectReceipt?: {
    operationId: string;
    revision?: string;
  };
}
```

工具结果中的 content 进入模型；data 用于 UI 与宿主；artifacts 用于下载和后续受控读取。默认不自动把 data 再序列化进模型上下文。

partial 表示可确认哪些子操作成功、哪些未成功，并附逐项 receipt；unknown 表示结果无法确认。Node 多文件批次可能 partial，二者不能混同。partial 不是整体成功，模型修复前应检查已成功项。

## 9. 错误

```ts
interface SDKErrorData {
  category:
    | "validation" | "auth" | "rate_limit" | "quota"
    | "context_overflow" | "network" | "timeout"
    | "provider" | "incomplete_stream" | "tool"
    | "permission" | "storage" | "ownership"
    | "cancelled" | "extension" | "internal";
  code: string;
  message: string;
  retryable: boolean;
  delivery?: "not_sent" | "rejected" | "accepted" | "unknown";
  retryAfterMs?: number;
  status?: number;
  details?: JsonValue;
}
```

可序列化错误与 Error 实例分离。stack、原始 HTTP body、headers、cause 链仅留在脱敏诊断域，不默认落入 Journal 或发回模型。

模型错误可以结束 Run；工具业务错误通常成为 tool result 供模型修复；Store 与所有权错误立即阻止后续派发。

## 10. RunResult

```ts
interface RunResult {
  runId: RunId;
  status: "completed" | "stopped" | "cancelled" | "failed" | "interrupted";
  reason:
    | "model_stop" | "policy_stop" | "step_limit"
    | "tool_limit" | "time_limit" | "budget_limit"
    | "user_cancelled" | "closed" | "model_error"
    | "tool_error" | "storage_error" | "ownership_lost"
    | "context_limit" | "cleanup_failed" | "recovery_required";
  lastMessageId?: MessageId;
  usage: UsageSummary;
  unresolvedInvocations: InvocationId[];
  error?: SDKErrorData;
  durability: "committed" | "uncertain";
  cleanup: "complete" | "incomplete";
}
```

completed 仅表示 Loop 正常结束，不表示生成应用通过业务验收。stopped 表示限制或策略主动终止，不伪装为模型正常完成。

已开始运行的业务失败通过 RunResult 表达；配置错误和 Run 开始前无法取得写入权可以抛出 typed SDKError。result 正常情况下 resolve，不要求调用方同时处理两套业务终止机制。

## 11. Schema 演进

- Journal envelope 有 formatVersion；事件 payload 各自有 schemaVersion。
- 未知未来版本拒绝写入，允许导出原始数据。
- 同版本新增可选字段不能改变已有默认语义。
- 修改含义、删除字段、改变状态转换需显式迁移。
- Worker 协议与 Journal 格式分别版本化。
- Host、Skill snapshot 和 MCP binding 分别版本化；凭据与活动连接不是可迁移消息的一部分。

## 12. 补充基础接口

### 12.1 模型选择与能力

```ts
interface ModelSelection {
  provider: string;
  model: string;
  reasoning?: string;
  options?: JsonValue;
}

interface ModelCapabilities {
  contextWindow?: number;
  maxOutputTokens?: number;
  tools: boolean;
  parallelToolCalls: boolean;
  mediaTypes: readonly string[];
  nativeState: boolean;
  providerExecutedTools: boolean;
  systemUpdates: "top_level" | "in_history";
}
```

reasoning 接受供应商可验证值，不在核心硬编码所有模型的推理等级。options 必须由 Adapter 校验，不能直接 spread 成认证头或 fetch 选项。

### 12.2 工具上下文与内容

```ts
type ToolModelContent =
  | { type: "text"; text: string }
  | { type: "artifact"; ref: ArtifactRef; description: string };

interface ToolContext {
  sessionId: SessionId;
  runId: RunId;
  stepId: StepId;
  invocationId: InvocationId;
  signal: AbortSignal;
  deadlineAt: number;
  emitProgress(value: JsonValue): void;
}
```

Artifact 是否展开为 Provider 媒体或文字由 ContextBuilder 和能力预算决定。工具不直接把平台文件路径传给远端模型。

ToolContext 不提供完整 Session 对象、任意 Journal writer 或模型凭据。产品能力以工具闭包绑定；需要子工具时以后提供受控 invoke，而非直接暴露所有工具函数。

### 12.3 使用量汇总

```ts
interface UsageSummary {
  attempts: number;
  completeAttempts: number;
  partialAttempts: number;
  unknownAttempts: number;
  inputTokensKnown: number;
  outputTokensKnown: number;
  knownCostUsd: number;
  estimatedCostUsd: number;
  byModel: readonly ModelUsageSummary[];
}
```

estimatedCostUsd 表示估算来源的独立成本分量，不重复包含 knownCostUsd。UI 合计可以相加，但必须标明 unknownAttempts 与估算成分。每个模型保留其计费规则与用量原值，不能依靠汇总字段重建全部账单。

### 12.4 SessionSnapshot

```ts
interface SessionSnapshot {
  sessionId: SessionId;
  status: SessionStatus;
  access: "read_only" | "writer";
  revision: number;
  lastSequence: number;
  activeRun?: RunSnapshot;
  messages: readonly ModelMessage[];
  inbox: readonly InboxItem[];
  interactions: readonly InteractionSnapshot[];
  unresolvedInvocations: readonly InvocationId[];
  usage: UsageSummary;
  recovery?: RecoveryReport;
}
```

长会话可让 messages 变为分页读取引用，snapshot 仅含当前窗口。本版应设置历史展示窗口，避免每次 token 更新复制全部历史。

### 12.5 时钟

```ts
interface Clock {
  wallNow(): number;
  monotonicNow(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}
```

持久 timestamp 使用 wallNow；进程内耗时使用 monotonicNow。恢复后的 deadline 重新根据持久时间和策略判断；不使用旧进程单调时间值。系统时钟异常时采用保守限制并显示诊断，不承诺防篡改计时。

## 13. 双运行时、Skills 与 MCP 契约

```ts
interface ToolOrigin {
  kind: "host" | "skill" | "mcp";
  sourceId: string;
  version: string;
  skillSnapshotId?: string;
  serverId?: string;
  connectionGeneration?: number;
  schemaHash?: string;
}

interface StepCapabilitySnapshot {
  hostKind: "browser" | "node";
  hostCapabilitiesVersion: string;
  toolCatalogRevision: string;
  toolOrigins: readonly ToolOrigin[];
  skills: readonly {
    skillId: string;
    snapshotId: string;
    contentHash: string;
  }[];
  mcp: readonly {
    serverId: string;
    generation: number;
    catalogHash: string;
  }[];
}
```

Step 保存以上快照及规范请求。MCP 原始工具名、模型安全名称和 InvocationId 的路由映射必须持久可重建。origin 不包含 command env、认证头或 token。

ToolContext 增加只读 origin 可用于诊断；不通过它取得 raw MCP client 或绕过执行器。模型不能自行指定 origin。

资源标识不使用裸路径混用：

```ts
type ExternalResourceRef =
  | { kind: "skill"; snapshotId: string; relativePath: string }
  | { kind: "mcp"; serverId: string; uri: string; generation: number }
  | { kind: "workspace"; workspaceId: string; relativePath: string };
```

每种来源独立解析。不能把 MCP URI 当作 Node 路径，不能把 Skill 相对路径交给任意 fs。

错误 code 首版增加：

```text
UNSUPPORTED_HOST_CAPABILITY
SKILL_NOT_FOUND / SKILL_INCOMPATIBLE / SKILL_SNAPSHOT_MISSING
SKILL_RESOURCE_OUT_OF_BOUNDS / SKILL_SCRIPT_UNSUPPORTED
MCP_AUTH_REQUIRED / MCP_CONNECTION_LOST / MCP_STALE_BINDING
MCP_RESULT_INVALID / MCP_PROTOCOL_UNSUPPORTED
NODE_PROCESS_UNCONFIRMED / WORKSPACE_PARTIAL_WRITE
```

category 沿用 validation/auth/tool/ownership 等公共分类。code 细分原因，不能仅用 recoverable=true 引导盲重试。

InteractionSnapshot 增加 MCP 授权和表单，绑定 serverId、generation、parentInvocationId。敏感答案仅保存摘要与 secret ref；不强制所有回答 JsonValue 明文落盘。
