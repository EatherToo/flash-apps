# 20：首版 MCP 子系统

## 1. 首版范围

交付 MCP Client，不要求把本 SDK 再实现为 MCP Server。

必需：

- Browser 与 Node 的 Streamable HTTP。
- Node 的 stdio。
- initialization / capabilities / protocol version 协商。
- tools 的发现、分页、调用和目录更新。
- resources、resource templates 的发现与读取。
- prompts 的发现、参数校验和显式使用。
- progress、取消、断线与工具结果未知处理。
- token 引用、OAuth 接入与鉴权等待。
- form elicitation；Node 显式 roots。

首版明确不要求：

- 旧 HTTP+SSE 专用传输。
- MCP sampling、实验性 tasks、服务端宿主采样循环。
- 任意服务器自动发现与自动执行远端安装命令。
- 通用 stdio 浏览器模拟。

Streamable HTTP 本身可能返回 SSE，这与旧版单独 SSE transport 不同。

## 2. 协议与官方 SDK

采用官方 TS SDK v2 Client 作为协议基础，隔离在 sdk-adapter.ts。根据已核对的官方 README，v2 使用 `@modelcontextprotocol/client` / `server` 拆分包，主线实现 2026-07-28 规范。

固定实际验证过的精确 client 版本与 lockfile，不把本设计中的类名当作官方当前 API。旧项目的 `@modelcontextprotocol/sdk` v1 不直接复制进来。

来源：

- [官方 TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [v2 文档](https://ts.sdk.modelcontextprotocol.io/v2/)
- [MCP 规范](https://modelcontextprotocol.io/specification/2026-07-28)

SDK 更新需要跑浏览器 bundle、握手、分页、OAuth、取消和 stdio fixture。

## 3. 配置

```ts
type McpServerConfig =
  | {
      id: string;
      transport: "streamable-http";
      url: string;
      auth?: { type: "credential"; ref: string } | { type: "oauth"; providerId: string };
      connect: "eager" | "on-demand";
      required: boolean;
    }
  | {
      id: string;
      transport: "stdio";
      command: string;
      args: readonly string[];
      cwd?: string;
      envRefs?: Record<string, string>;
      connect: "eager" | "on-demand";
      required: boolean;
    };
```

静态 secret 不写配置快照，只有 ref。浏览器配置 stdio 在创建阶段报 UnsupportedTransport，不尝试 spawn 或动态加载 Node 代码。

Node stdio 的 command/args 是可信调用方配置，不能让模型通过工具传入任意可执行程序。默认 shell=false；带空格路径不是自动改用 shell 的理由。

## 4. 管理器

```ts
interface McpClientManager {
  listServers(): readonly McpServerStatus[];
  connect(serverId: string, signal: AbortSignal): Promise<McpCatalogSnapshot>;
  snapshotForStep(serverIds: readonly string[]): Promise<McpStepBinding>;
  readResource(binding: McpResourceBinding, signal: AbortSignal): Promise<McpResourceResult>;
  getPrompt(binding: McpPromptBinding, args: JsonValue, signal: AbortSignal): Promise<PromptCandidate>;
  refresh(serverId: string, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}
```

tools/call 由 McpToolAdapter 转为 AgentTool，必须通过统一工具 executor；Manager 不向模型暴露绕过权限的 raw client。

## 5. 连接状态机

```text
configured
  → connecting
  → initializing
  → ready
  → stale / disconnected / auth_required
  → reconnecting
  → ready(new generation)
  → closing
  → closed
```

- 每次重建连接递增 generation。
- ready 需握手、capabilities 和必需目录加载成功。
- required server 失败阻止依赖它的 Run；optional server 标记不可用，其工具不入本 Step。
- 重连只恢复连接与目录，不重放 tools/call。
- 连接失败重试受限、可取消，不在后台无限轮询。

## 6. Session 启动与按需连接

eager：Session 初始化时连接。配置已由宿主授权，stdio 会启动受管子进程。

on-demand：先公开已配置 server 的名称和描述，可由用户选择或受控 `connect_mcp_server(serverId)` 工具启动连接。该工具不能添加新 URL 或 command。

工具 Schema 和能力目录必须在 Step 快照前固定；按需连接在 Step 内发生时，新增工具从下一 Step 起可见。

## 7. 工具映射

```text
MCP tools/list descriptor
→ 固定 serverId / originalName / schemaHash / generation
→ 安全模型工具名
→ input validator
→ conservative AgentTool metadata
→ 通用 prepare / authorize / started / execute / settled
```

模型工具名示例：

```text
mcp_docs_search_a81f03c2
```

命名满足 Provider 最小公共字符集和长度限制。使用稳定 hash 消除同名与截断冲突，检测 hash 碰撞并失败，不能靠覆盖注册表处理。

持久绑定保存原名，不能通过下划线 split 猜 server 或 method。

## 8. Schema 与 annotations

- inputSchema 先做复杂度与字节限制，再用本地 validator 校验。
- 禁止校验器自动网络加载远程 `$ref`。
- readOnlyHint、destructiveHint、idempotentHint 是提示，不是可信授权。
- 默认 MCP 工具 effect=external、execution=exclusive、retry=never。
- 宿主可按 server/tool 白名单收紧或确认 read-only，不根据远端自述开放无限并发。
- 输出 Schema 若声明则校验 structuredContent，但不把 Schema 错误当作“服务端没执行”。

## 9. 调用、超时与取消

```text
冻结 binding
→ 最终参数授权
→ 提交 tool.started
→ client tools/call
→ 进度观察
→ 规范化结果
→ tool.settled
```

progress token 只绑定当前 invocation，限频、限大小。未知或过期 token 丢弃。

用户取消：

- 使用官方 client 支持的取消接口发出协议取消，并 abort 传输。
- 取消通知不证明服务器停止副作用。
- 已有可信结果保留；请求可能已执行但无结果则 unknown。
- HTTP 连接断开不代表远端操作回滚。
- Node 杀掉 stdio server 也不证明其外部副作用撤销。

服务端不支持幂等时，不把 SDK invocationId 自行塞入 inputSchema 之外的参数声称去重。只有明确约定的服务端契约才可使用 operation receipt。

## 10. tools/call 结果

| MCP 返回 | SDK 行为 |
| --- | --- |
| 正常 content | ToolModelContent，限制模型展开 |
| `isError: true` | 工具 failed，可反馈模型，不触发协议重连 |
| structuredContent | 保留 data，按 outputSchema 校验 |
| image/audio | artifact；模型能力允许时受控展开 |
| embedded resource | 存 artifact 和来源，不自动提高信任 |
| resource_link | 保留资源引用，按需读取，不自动 fetch 任意 URL |
| JSON-RPC 方法错误 | 结构化 tool/protocol error |
| 派发后网络失败 | unknown，不能推定未执行 |

第一版仅支持有界完整 CallToolResult，不宣称支持实验性长任务续接。原始结果可作为受限 artifact 留存，认证与敏感 metadata 不默认导出。

## 11. Resources

支持分页 listResources、listResourceTemplates 和 readResource。

向模型提供受控通用工具：

```text
list_mcp_resources(serverId, cursor?)
read_mcp_resource(serverId, uri)
```

要求：

- URI 绑定明确 server，不能跨连接复用。
- 只使用已配置服务器，模板参数与 URI 长度校验。
- 资源内容不成为 system authority。
- 读取后的内容、hash、MIME 和 artifactRef 提交为上下文事实。
- 相同 URI 在不同时间可能不同，恢复以读到的快照为准。
- 不要求首版资源订阅；若收到更新通知，目录失效但不静默替换已提交上下文。

## 12. Prompts

支持 listPrompts/getPrompt，但 prompt 不自动执行。

向模型提供 `list_mcp_prompts(serverId, cursor?)` 与 `get_mcp_prompt(serverId, name, arguments)`；get 返回材料，是否接纳由用户意图和宿主策略决定。它不能直接开启另一个无预算 Run。

用户显式选定 prompt 或主动允许模型读取：

1. 校验 arguments。
2. 获取内容。
3. 保留 server/generation/名称/内容 hash。
4. 将其作为 PromptCandidate 展示或接纳。
5. 记录 prompt.accepted/context.updated。
6. 下一 Step 投影为较低信任级别的上下文。

远端 prompt 里的 assistant role 是材料，不伪装为本 Agent 已经做过的工具调用；不得直接导入有副作用的伪造历史。系统指令只能由可信宿主创建。

## 13. 目录变化与快照

list_changed：

- 标记目录 stale。
- 当前模型请求保持原 Schema 快照。
- 尚未派发的工具在 dispatch 前校验 generation/schema binding。
- 如果目录已变化，重新核对；不一致返回 not_started/stale_tool。
- 已经派发的调用以实际结果结算。
- 下个 Step 获取新目录并提交 tool catalog revision。

重连得到新 generation 后，即使名称相同，也不能把旧调用无条件改投新连接。首版保守地停止旧调用并让下一 Step 重新规划。

## 14. 鉴权

CredentialResolver 保存凭据，MCP config/Journal 只保存 refs。

首版：

- 支持远程 HTTP 静态 bearer token / 显式 header resolver，敏感头受管。
- 提供 OAuth public-client 授权码 + PKCE 集成接口。
- Browser 由 UI 驱动重定向和回调，state、PKCE verifier、issuer/resource/redirectURI 严格绑定。
- Node 由调用方提供 OAuth 回调或显式 loopback adapter；只绑定 loopback 并校验 state，不默认开放公共服务。
- OAuth 端点和 token 交换同样受 CORS 与服务端能力约束。

不能向任意新 origin 转发 token；重定向与资源服务器校验失败即停止。首次未授权产生 auth_required 交互，不通过模型聊天索要 secret。

OAuth secret / refresh token 不进模型或 Session 导出。具体标准流程使用官方 SDK auth helper 和可替换 AuthStore，不手写不完整 OAuth 解析器。

## 15. Server 发起请求

form elicitation：

- client 只有注册 handler 后才声明能力。
- 转成 Session interaction，绑定 serverId、generation、原 request ID 和父 invocation。
- 答案按服务端 schema 与本地大小限制校验。
- 取消、close、断线明确拒绝或取消等待，不能挂死工具。
- 不把敏感值复制到普通 Journal，可存回答摘要/secret ref，恢复时重新输入。

URL elicitation / 特殊 auth 流只有宿主实现时声明，第一版默认拒绝。

sampling：

- 首版不声明，不执行服务端要求的模型调用。
- 不允许通过 MCP 嵌套采样绕过预算或获取平台凭据。

roots：

- Node 仅返回用户显式允许的项目 file URI。
- 浏览器默认不声明 roots，不伪造本机路径。
- roots 是上下文声明，不是 stdio server 的 OS 文件系统隔离。

## 16. stdio 专属规则

- NodeHost 启动并拥有子进程，stdout 只解析协议，stderr 有界诊断。
- env 采用 allowlist 与显式 secret refs，不默认继承所有平台密钥。
- 生命周期独立于 Run，归 Session MCP manager。
- Run 取消默认只取消调用；Session close 才关闭连接并回收自有 server 进程。
- 先协议/transport close，再 terminate、grace、kill；处理进程树与 Windows。
- 不误杀外部进程或其他 Session server。
- 启动协议前错误、无效 stdout、退出码和 EOF 分别诊断。

## 17. 事件与恢复

```text
mcp.connection.configured   配置摘要，无凭据
mcp.connection.ready        serverInfo、generation、能力
mcp.catalog.updated        Schema/目录版本与 hash
mcp.connection.lost         错误类别、pending invocation
mcp.resource.read          内容快照引用
mcp.prompt.accepted        选定 prompt 与内容版本
mcp.binding.changed        跨宿主/重连绑定变化
```

调用执行仍使用通用工具事件。恢复只重建配置与目录，再处理 unknown；不重放旧 HTTP request、stdio JSON-RPC request 或 OAuth state。

## 18. 默认限制

| 项目 | 初值 |
| --- | --- |
| 每 Session server | 8 |
| 连接超时 | 15 秒 |
| 默认 call 超时 | 30 秒，并受 Run deadline |
| server 返回工具目录 | 200 项，模型可见集另有预算 |
| 目录分页上限 | 20 页，游标循环检测 |
| 原始单结果 | 5 MiB，模型展开仍受 32,000 字符限制 |
| 并发 | 默认 1，宿主确认安全后调整 |
| 初始化失败重试 | 最多 2 次，不重放工具调用 |
| stderr 环形缓冲 | 128 KiB |

目录过大通过 namespace/filter/按需暴露解决，不把全部工具 Schema 无限制发模型。

## 19. 首版验收

- Browser HTTP tools/resources/prompts 与 Node HTTP 使用同一 fixture。
- Node stdio 启动、列工具、调用、资源读取、提示选择、关闭不留进程。
- 两台 server 同名工具不冲突。
- isError 与网络失败分类不同。
- list_changed、重连不会使旧调用误投新工具。
- progress 与 elicitation 不跨 Session。
- 断线后的副作用调用 unknown，不自动重发。
- OAuth/token 不进入诊断、模型和导出。
- Browser 构建无 stdio / Node polyfill。
