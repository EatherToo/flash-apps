# Agent Loop SDK 核心评审与重写建议

> 评审日期：2026-12-08  
> 本地对象：`/Users/Eather/Codes/demos/code-agent/packages/code-sdk`  
> 目标：为浏览器端 Agent Loop SDK 重写确定边界、协议和优先级。  
> 对比项目：DeepSeek Harness（DSH）、pi、OpenCode V2。  
> 本文是源码评审与设计建议，未修改被评审 SDK。

## 1. 总体判断

当前 SDK 适合作为 Node.js 编程助手的原型与功能参考，不适合直接裁剪成浏览器端通用 Loop SDK。

它已经具备模型 Provider 接口、工具 Schema 校验、串行与并行工具编排、授权等待、会话保存、自动压缩和较多测试。这些基础值得保留。

主要问题有两类：

1. 正确性问题：用量统计、流式重试、终止状态、Hook 隔离、异常与取消后的历史一致性。
2. 边界问题：Loop 与 Node.js 项目环境、文件历史、Coding Agent 提示词、Skills、权限实现和持久化耦合。

重写应保留行为经验与测试案例，重新设计核心接口。不要只把 `fs` 换成 IndexedDB，也不要直接引入完整 DSH 插件体系或 OpenCode 服务架构。

建议组合：

- 学 pi 的小核心、低层 Loop 与有状态 Agent 分层、上下文转换和 steering/follow-up。
- 学 DSH 的持久事实、请求快照、执行结果未知状态和能力接口。
- 学 OpenCode V2 的资源所有权、运行协调器、结构化错误和独立模型层。

## 2. 证据与验证范围

重点阅读了：

```text
runtime/query.ts
runtime/query-engine.ts
runtime/session.ts
runtime/tool-execution.ts
runtime/tool-orchestration.ts
runtime/llm/*
runtime/messages/*
runtime/compact/*
hooks/*
permissions/permission-gate.ts
persistence/transcript.ts
persistence/session-list.ts
types/tool.ts
types/sdk.ts
```

在不修改原项目的前提下，以 TypeScript 转译和 VM 模块执行真实的局部源码，对外部依赖使用桩替代，验证了：

| 验证 | 结果 |
| --- | --- |
| 两次模型调用分别使用 100/10、200/20 tokens | 返回 200/20，预期合计 300/30 |
| 工具调用参数 JSON 不完整 | 被组装为 `input: {}` |
| 两个 session 分别注册 PreToolUse Hook | 执行入口拿到 A、B 两组 Hook |
| Loop 达到模型调用次数限制 | `turn_complete` 不包含终止原因 |

其余问题来自当前源码路径分析，尚未逐一进行完整集成复现。没有运行整个仓库测试套件，也没有对三个对比项目做全面质量排名。

外部资料为评审时可见的分支源码与官方文档，后续会变化。OpenCode 仓库读取到的 `dev` HEAD 为 `e1ab2c8e974b77283116cd20e1fd895a439dd8c2`；这里比较的是 V2，不使用旧版 `packages/opencode/src/session/processor.ts` 架构作当前结论。

## 3. 当前 SDK 的具体不足

### 3.1 用量统计与预算控制不正确：P0

位置：

- `runtime/query.ts:34`、`:73`、`:106`
- `runtime/query-engine.ts:335`、`:399`
- `runtime/llm/anthropic-compatible-stream.ts:141`

`query()` 每次模型请求都覆盖 `lastUsage`，整次运行最后只返回最后一次请求的用量。QueryEngine 虽然有累加函数，但只能累加这个已经丢失中间请求的数值。

此外，Anthropic 流解析没有处理 `message_start.message.usage`，只从 `message_delta.usage` 取输入输出；标准 Anthropic 流的初始输入用量因此可能丢失。缓存用量等也未进入公共模型。

预算只在整次 send 结束后检查，不能阻止本次多步执行继续消耗。压缩请求的用量也没有纳入统一账本。

建议：

- 每个模型 attempt 有独立的 usage，完成后记账。
- 按 step、run、session 汇总，不能只保留最后一次。
- 计费包含压缩等辅助请求；失败请求是否计费、实际用量是否可知需要明确表示。
- 下一次请求发出前检查预算，已超预算不再执行下一次模型请求。
- 区分上下文长度与累计计费用量。
- 缺失 usage 使用 `unknown`，不能默认为实际消耗为零。
- 预算是软上限：在途请求可能继续产生费用，不能承诺精确金额截断。

### 3.2 流式重试会混合不同 attempt 的内容：P0

位置：`runtime/llm/stream-completion.ts:38`。

当前重试在同一个 AsyncIterable 中重新 `yield* llm.stream(params)`，但调用方持续把所有 chunk 放入同一个数组。

例子：

```text
attempt 1：输出“正在创建”，然后网络失败
attempt 2：输出“创建完成”
最终消息：“正在创建创建完成”
```

工具参数、调用 ID 和 usage 也可能混在一起。重试并非仅影响 UI 重复文字。

另外：

- HTTP 错误被转为普通 Error，status 与 Retry-After 等信息丢失。
- 解析器没有处理服务端 SSE error 事件。
- 收到 EOF 不校验终止帧，截断响应可能被当作正常完成。
- 主重试路径的等待不支持即时取消。

建议：

- 为 attempt 单独维护组装器和 ID，失败 attempt 不进入成功消息。
- UI 收到 `attempt.failed` / `attempt.started`，可以保留失败片段但不能拼接为成功响应。
- 只有确认响应完整并完成校验后，才允许执行客户端工具。
- Provider 返回结构化错误，包含 category、status、retryAfterMs、delivery、partial。
- 区分自动重试模型请求与重新执行工具；工具重试必须由幂等性策略决定。
- 所有重试等待使用可取消、可清理的计时器。

### 3.3 截断与无效参数可能进入工具执行：P0

位置：

- `runtime/messages/assemble.ts:38`
- `runtime/messages/assemble.ts:5`
- `runtime/query.ts:71`

工具 JSON 解析失败会退化为 `{}`，而 chunk 和 Message 没有保留 provider finish reason。

如果工具 Schema 的参数是可选或有默认值，`{}` 仍可能通过校验。更重要的是，即使 JSON 有效，模型输出达到长度上限时参数也可能在语义上不完整。

建议：

- 区分 `rawArguments`、解析结果和校验结果。
- 无效 JSON 返回工具输入错误，不执行工具。
- 保留标准化与原始 finish reason。
- 对长度截断响应中的工具调用统一禁止执行。
- 不通过宽容解析把部分参数恢复成可执行请求。

pi 当前 Loop 和 OpenCode 当前 AI Loop 都明确处理了长度截断后不执行工具的情况。

### 3.4 Hook 不按 session 隔离，输入修改后也未重新完整校验：P0

位置：

- `hooks/registry.ts:21`
- `hooks/run-tool-hooks.ts:8`
- `runtime/tool-execution.ts:48`、`:62`、`:115`

虽然注册表以 session ID 保存 Hook，但 `getRegisteredHooks()` 合并所有 session，工具执行时也没有传入 session 选择。A 会话的 Hook 会影响 B 会话。

工具输入只在最初经过 Schema 校验，之后 PreToolUse 和授权回调都可以修改输入，最终输入直接传入 `tool.call()`。

特别是 `decision.updatedInput` 在权限检查之后才应用，代码中没有针对最终输入重新执行 Schema 与权限检查。是否构成具体越权取决于工具及宿主实现，但接口没有保证“检查的就是执行的参数”。

建议：

- Hook、权限、Provider 和运行配置归属 Agent 实例或明确的运行 Scope。
- 最终输入固定后重新验证，并针对该输入执行最终授权。
- 工具调度的资源分类也基于最终输入，避免参数变化后并发安全性失效。
- 如果授权界面允许编辑参数，编辑后重新进行最终授权确认。
- 观察型 Hook 和可改变执行决策的 middleware 分离，明确异常行为。

### 3.5 内存、落盘记录与 UI 可能不一致：P0

位置：

- `runtime/query.ts:32`
- `runtime/query-engine.ts:335`
- `runtime/query-engine.ts:362`
- `runtime/messages/tool-chain-recovery.ts:63`

query 使用本地 messages 副本，QueryEngine 只有收到 `turn_complete` 才更新自己的历史。但 assistant 和工具结果会提前写入 transcript 并发给 UI。

如果中途取消或出错：

```text
UI / transcript：已经看到模型回复，可能也有工具结果
QueryEngine 历史：仍是执行之前的消息
```

下一次继续运行，可能不知道已经发生的工具操作。

当前工具链恢复通过删除没有完整配对的 tool_use / tool_result 修正协议格式。这个操作可改善请求合法性，但会隐藏“操作已开始，结果尚未确认”的事实。

建议：

- 以提交后的事件或消息记录为唯一事实来源。
- 在工具执行前记录 started，执行后记录 settled。
- 工具状态区分 not-started、running、succeeded、failed、cancelled、unknown。
- 恢复时对结果未知的工具先查询实际状态；不能直接重复副作用。
- 针对虚拟文件写入，将 toolCallId、预期 revision、写入结果尽量放进同一个数据库事务，实现可识别的重复提交。
- 不承诺跨模型服务、浏览器和外部副作用的通用 exactly-once。

### 3.6 压缩不能稳定重放，且触发条件与存储容量混用：P1

位置：

- `runtime/compact/compact-conversation.ts:97`
- `persistence/transcript.ts:181`
- `persistence/session-list.ts:12`
- `runtime/compact/auto-compact.ts:38`

主要问题：

1. 按最后 20 条消息切割，可能切断完整工具调用组。
2. 没有显式传入 Provider 时，压缩逻辑不会使用默认 Provider 生成摘要，只产生简单 fallback。
3. 摘要输入截取 head 的前 80,000 字符，较新的重要决定可能丢失。
4. 落盘的 compact boundary 只有摘要，没有明确的保留边界。
5. `buildMessageChain()` 不把该 system compact 记录投影回模型上下文，恢复后会重新得到旧消息。
6. transcript 达到文件阈值会触发上下文压缩，但压缩并没有缩小 append-only transcript；达到阈值后仍可能反复触发，最终碰到容量上限。

建议：

- 区分原始历史、模型上下文投影和物理存储保留策略。
- 压缩事件记录被替换范围、保留起点、摘要、模型与用量。
- 按完整 turn / tool group 切割。
- 压缩失败保留原上下文，必要时明确终止为 context limit。
- 摘要不能替代项目文件；最新代码从虚拟文件系统读取。
- 不根据 transcript 字节数直接判断模型是否需要压缩。

### 3.7 并行执行并不提供实时事件，也没有并发上限：P1

位置：`runtime/tool-orchestration.ts:63`。

并行工具的事件先收集到数组，再等待整批 Promise.all 完成，之后才向外发送。一个快工具完成后，UI 仍需等待最慢工具才能看到它的进度。

同一批工具没有显式并发数上限；某个执行路径在工具结果之外抛错，还可能让整个批次失败，而其他工具继续运行。

建议：

- 有界并发池，默认少量并行。
- 执行进度按真实发生顺序即时发送。
- 模型上下文中的结果保持工具调用原顺序。
- 每个工具独立结算，批次失败时仍保存已完成结果。
- 写文件、切版本等默认 exclusive；只读分类也不能等同于无限并发。
- 第一版不必实现复杂资源锁图，独占屏障加有限只读并发已足够。

### 3.8 终止、取消与关闭的语义不完整：P1

位置：

- `runtime/query.ts:106`
- `runtime/query-engine.ts:183`、`:292`、`:404`
- `runtime/query-engine.ts:38`
- `runtime/session.ts:81`

主要问题：

- 达到内部 Loop 次数限制后没有返回具体原因，上层仍默认 end_turn。
- 构造时传入的 AbortController 在 send 开始时被替换，外部取消控制不再覆盖该次运行。
- `close()` 先等待 idle，再清理 gate；如果执行正在无限等待授权，close 可能一直等不到。
- 没有 closed 状态阻止 close 后再次 send。
- `result` 在 Stop Hook 和最终 flush 之前发出，消费者收到完成事件时清理仍可能失败。
- 事件 interleave 使用 16ms 轮询，且缺少 finally 转发底层 iterator.return()。
- 消费者提前退出流时，没有完整定义是否取消 producer、如何回收工具和 pending next()。

建议：

- Session、Run、Step、Attempt 各有明确身份和生命周期。
- `cancel()` 接受取消意图，`waitForIdle()` 等待清理完成，两者语义分开。
- `close()` 幂等：拒绝新请求、取消活动工作、结算等待交互、等待资源回收、flush。
- 合并 caller/run/deadline signal，不覆盖调用者 signal。
- 终止原因是确定的联合类型，包括 completed、cancelled、step_limit、budget_limit、failed、interrupted。
- AsyncIterable 的早退策略明确；运行生命周期不能依赖 UI 是否继续消费。
- 使用可唤醒的有界消息队列代替定时轮询。

### 3.9 公共协议和核心依赖过于贴近具体产品：P1

位置：

- `types/message.ts`
- `types/tool.ts`
- `runtime/query.ts`
- `runtime/query-engine.ts`
- `package.json`

Message 只有 user/assistant，工具结果采用 Anthropic 的 user/tool_result 格式。缺少 provider finish reason、thinking/signature/native metadata、request/attempt/step ID、usage 归属等信息。

ToolUseContext 强制携带 cwd、projectRoot、文件缓存、文件历史和权限配置，Provider 请求也强制携带 projectRoot。核心模块静态导入压缩、transcript 与 Node Provider 实现。

SDK 依赖 Node 24、better-sqlite3、进程沙箱和 Node 内置模块；甚至消息组装器直接导入 node:crypto。

这不是简单的“浏览器打包配置问题”，而是通用循环与 Coding Agent 产品层没有分离。

建议：

- 核心只使用 Web 标准与显式注入依赖。
- 内部消息采用 provider-neutral 格式，协议转换放在 Adapter。
- 可选的 provider opaque metadata 保留原样，模型切换时由 Adapter 检查兼容性。
- 项目 ID、revision、运行壳等放在工具闭包或宿主上下文，不写死在通用 Loop。
- Skills、MCP、默认工具、提示词、持久化实现属于上层组合。

## 4. 三个项目分别借鉴什么

### 4.1 pi：最适合参考核心分层和使用方式

源码：

- [Agent Loop](https://github.com/badlogic/pi-mono/blob/main/packages/agent/src/agent-loop.ts)
- [Agent 类](https://github.com/badlogic/pi-mono/blob/main/packages/agent/src/agent.ts)
- [Agent Core 文档](https://github.com/badlogic/pi-mono/blob/main/packages/agent/README.md)
- [上层 SessionManager](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/src/core/session-manager.ts)

优秀设计：

- 低层 Loop 与有状态 Agent 类分开，宿主按需要选用。
- `transformContext` 与 `convertToLlm` 分开：先裁剪/注入上下文，再转换为模型协议。
- steering 与 follow-up 分开，用户新消息的调度意图明确。
- agent、turn、message、tool 有成套事件。
- tool result 的模型可见内容与应用细节分开。
- `prepareRequest`、`prepareNextTurn`、`finishTurn` 等扩展位置具有明确时机。
- 并行工具的即时完成事件与模型有序结果分开。
- 上层会话树、分支与压缩不必塞进底层循环。

需要自行补足：

- 核心 Loop 不是完整的浏览器持久恢复系统。
- Loop 包装的 observational stream 与 awaitable event sink 语义不同，必须在自己的 SDK 中明确。
- 不直接照抄其并发默认值、开放可变状态和所有扩展点；产品所需的预算、恢复与背压要单独设计。

### 4.2 DSH：最适合参考可重放状态与可替换能力

源码及设计：

- [架构](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)
- [Loop 生命周期与限制](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/agent-loop/README.md)
- [实际 Loop](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/agent-loop/src/agent.ts)
- [能力接口的三角色设计](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/index.md)

优秀设计：

- 持久 session event、活动 agent event、能力事件分开。
- 模型上下文从日志派生，模型可见的变化有记录。
- 失败 attempt 与成功 assistant message 分开。
- step 固定工具集合和模型选择，重试沿用该快照。
- 工具 started 与结果分开记录；失败恢复区分未开始和结果未知。
- 能力定义、实现、模型工具包装可以独立替换。
- 注册和资源有 Scope，卸载时有对应撤销。

对浏览器产品的落地例子：

```text
Workspace 接口
  ├─ IndexedDBWorkspace
  └─ MemoryWorkspace（测试）

read_files / write_files 工具
  └─ 依赖 Workspace，不知道 IndexedDB
```

不建议照搬：

- 完整 Cordis 插件树、配置叠加、热加载和大量服务包。
- 当前 DSH 自己也注明没有内置 turn budget；不能把它当作预算控制范本。
- 其完整持久化、跨后端迁移和多 Agent 生命周期超出本项目第一版需要。

### 4.3 OpenCode V2：最适合参考执行所有权和协议工程

源码与官方文档：

- [SDK](https://opencode.ai/docs/build/sdk)
- [Effect SDK 与 Scope](https://opencode.ai/docs/build/sdk/effect)
- [独立模型层](https://github.com/anomalyco/opencode/blob/dev/packages/ai/README.md)
- [AI Loop 的用量和完成处理](https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/loop.ts)
- [Run Coordinator](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/run-coordinator.ts)
- [执行持久声明与结算](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/execution.ts)
- [模型重试策略](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/model-retry.ts)

优秀设计：

- 模型调用与 Agent 产品层分开，公共 Promise / AsyncIterable API 隐藏内部 Effect。
- 结构化错误区分鉴权、限流、上下文溢出、网络、超时等。
- step usage 与总 usage 分开，保留缓存、推理等维度。
- Run Coordinator 按 session 串行，不同 session 可并行。
- interrupt 的接受与清理完成分开。
- closing Scope 回收执行任务、服务和插件注册。
- 执行前持久记录 intent；崩溃恢复不依赖退出 Hook 一定被调用。

不建议照搬：

- 完整服务端、数据库与 Location 服务图。
- 为了获得生命周期管理而强制整个 SDK 使用 Effect。
- WebSocket 会话传输、复杂工具和多 Agent 产品能力。

对你的实现，普通 TypeScript 的 RunScope、AbortController、显式 dispose 和有界队列可以先实现同类约束。

## 5. 建议的新 SDK 边界

### 5.1 三层设计

```text
产品层：Flash Apps
  项目与版本、虚拟文件、运行壳、SDK 能力、PWA、UI
                         ↓
Agent Session
  输入队列、steering、事件提交、恢复、授权交互、资源生命周期
                         ↓
Agent Loop Core
  请求模型 → 校验回复 → 执行工具 → 检查策略 → 继续或结束
                         ↓
Model Adapter / Tool Executor / Context Policy / Event Sink
```

先在一个 SDK 包内按模块划分，真正需要独立发布或替换时再拆包。

### 5.2 Core 应该知道什么

- 规范化消息与工具调用。
- Step、Attempt、Run 身份。
- 模型适配接口。
- 工具声明与执行接口。
- 取消信号。
- 上下文与终止策略。
- awaitable 关键事件提交接口。

Core 不应该知道：

- DOM、React、PWA、Service Worker。
- IndexedDB、SQLite、文件路径和 Node 进程。
- HTML 应用项目结构。
- MCP、Skills、具体文件工具。
- 模型 Key 的保存方式。

### 5.3 公共 API 草案

以下为自定义设计建议，不是对比项目现有 API：

```ts
interface AgentRun {
  readonly id: string;
  readonly events: AsyncIterable<AgentEvent>;
  readonly result: Promise<RunResult>;
  cancel(reason?: string): void;
}

interface AgentSession {
  start(input: UserInput): AgentRun;
  steer(input: UserInput): Promise<void>;
  enqueue(input: UserInput): Promise<void>;
  respond(requestId: string, answer: InteractionAnswer): Promise<void>;
  snapshot(): Readonly<SessionSnapshot>;
  waitForIdle(): Promise<void>;
  close(): Promise<void>;
}

interface AgentConfig {
  model: ModelAdapter;
  tools: readonly AgentTool[];
  contextPolicy: ContextPolicy;
  stopPolicy: StopPolicy;
  eventSink: DurableEventSink;
}
```

语义：

- `start()` 在 busy 时明确拒绝；排队与 steering 使用各自接口，避免隐式混用。
- 运行由 Session 持有，不因 UI 卸载而丢失；显式 cancel/close 负责取消。
- `events` 是观察流，退出观察不自动取消运行；必须在文档明确说明。
- 关键持久事件写入失败，运行 fail closed，不能继续执行副作用。
- UI 观察流有界，允许合并 delta 和 progress；不能丢失关键状态转换。
- 事件终结和 result 完成时机明确；建议 result 等待清理与提交完成。

### 5.4 工具接口

```ts
interface AgentTool<Input = unknown, Output = unknown> {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  validate(input: unknown): Input;
  execution: "parallel" | "exclusive";
  effect: "read" | "write" | "external";
  retry: "never" | "idempotent";
  execute(
    input: Input,
    ctx: {
      runId: string;
      stepId: string;
      toolCallId: string;
      signal: AbortSignal;
      emitProgress(value: unknown): void;
    }
  ): Promise<{
    content: ModelContent[];
    data?: Output;
    artifacts?: ArtifactRef[];
  }>;
}
```

设计注意：

- `data` 供 UI 与宿主使用，只有 `content` 默认进入模型上下文。
- 大文件通过 artifact reference 返回，不直接把几 MB 内容塞进对话。
- Schema 使用 JSON Schema 契约与可替换 validator，避免 Core 绑定某一版 Zod。
- 工具副作用与重试能力由实现方声明，不能由模型自行决定。
- 预览运行器和权限边界属于宿主，Loop 自身不是代码沙箱。

## 6. 事件、恢复与请求策略

### 6.1 事件最小集合

持久事实：

```text
run.started
input.accepted
step.started
attempt.started
attempt.settled
message.committed
tool.started
tool.settled
interaction.requested
interaction.resolved
context.compacted
run.settled
```

临时 UI 事件：

```text
message.delta
tool.progress
retry.scheduled
```

持久事件至少含 schemaVersion、sessionId、runId、sequence、timestamp；相关事件再包含 stepId、attemptId、messageId、toolCallId。

默认不逐 token 写 IndexedDB。失败 attempt 可以保存有界片段；刷新后只保证恢复已提交的信息，不保证恢复最后一个未提交 token。

### 6.2 恢复规则

| 持久状态 | 恢复行为 |
| --- | --- |
| 模型请求开始但未结算 | 标记 interrupted，丢弃未提交组装状态 |
| 工具调用尚未开始 | 保留 not-started，可重新规划 |
| 工具已开始，没有结果 | 标记 unknown，查询或要求处理 |
| 工具已成功结算 | 直接使用结果，不重新执行 |
| 等待用户交互 | 重新展示请求，不自动授权 |
| 已收到 run terminal | 不自动续跑 |

IndexedDB 事务用于保证本地关键事件与项目 revision 写入一致。跨标签页通过 Web Locks 或单写者机制防止同一 session 同时恢复执行。

### 6.3 请求构建

每个 step 固定：

- 模型及 Provider 路由。
- 有效工具集合与 Schema。
- 系统指令和 SDK 规范版本。
- 已提交上下文的版本与消息身份。

重试沿用该 step 的请求快照。新模型选择、新工具注册和用户 steering 在下一边界生效，避免半次请求使用不同配置。

### 6.4 终止策略

第一版显式设置 maxModelCalls、maxToolCalls、maxRepairRounds、maxRunDurationMs、maxEstimatedCost 和最大输出。

每次请求和工具派发前检查剩余预算，并明确“最后一次模型回复中的工具是否允许执行”的规则。建议允许在工具预算内完成该批工具，随后以 step_limit 结算，不再发出额外总结请求。

不以“没有工具调用”等同于产品任务验收成功。模型 Loop 完成、项目静态校验通过、用户确认版本，是三个不同状态。

## 7. 测试优先级

第一批测试直接针对协议和生命周期，不围绕实现细节堆用例：

1. 两步与多步 usage 汇总，包括压缩和未知用量。
2. 部分文本后断流重试，成功结果不混入失败 attempt。
3. 部分工具 JSON、有效但截断的 JSON，均不执行工具。
4. SSE error、缺少终止帧、异常 EOF 的分类。
5. 取消模型请求、重试等待、授权等待、Worker 执行。
6. 工具已开始但结果未提交时恢复为 unknown。
7. 两个 session 的 Hook、权限、Provider 和消息互不影响。
8. 并行工具实时进度、有序结果、并发上限和独占屏障。
9. 压缩前后、刷新恢复前后的模型上下文投影一致。
10. UI 停止消费事件不改变运行；close 幂等且释放全部资源。
11. 输入修改后重新验证和授权，不能执行未检查参数。
12. 浏览器构建产物不引入 Node polyfill，Core 可在 Worker 中使用。

使用可编排的假 Provider、内存事件仓库、假时钟和可控工具实现，避免依赖真实模型验证这些性质。

## 8. 建议实现顺序

1. 先定义消息、finish、error、usage、事件和 RunResult 类型。
2. 实现无存储依赖的单步请求与正确的流组装。
3. 实现顺序工具执行、参数校验、取消与终止策略。
4. 实现 Session、事件提交和内存恢复测试。
5. 接入 IndexedDB 及刷新恢复，加入 unknown 工具状态。
6. 接入 Flash Apps 的读写文件、应用运行、脚本运行工具。
7. 再加入有限并行、steering、上下文裁剪与压缩。

重写的第一目标应是：可解释地结束、可靠地取消、准确地记住已经发生的操作。多 Agent、复杂插件系统和完整 MCP 生态可以在核心协议稳定后再扩展。
