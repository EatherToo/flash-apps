# 00：目标、边界与架构

## 1. 目标

实现一个同时正式支持浏览器与 Node.js、可测试、可嵌入的 Agent Loop SDK，支持：

- 模型流式输出与工具调用。
- 多步执行、错误反馈和有限自动修复。
- 显式预算、取消、超时与终止。
- Session、用户中途 steering 与排队输入。
- 可选的本地持久化与刷新恢复。
- 可替换的模型、工具、上下文和存储实现。
- UI 与执行解耦。
- Skills 的发现、渐进加载、资源访问与受控脚本执行。
- MCP Client 的工具、资源、提示词与连接生命周期。
- Node 本地项目文件、受控进程、SQLite 会话和 stdio MCP。

成功标准不是“循环代码短”，而是调用方能够回答：

1. 这次执行为什么开始、继续或停止？
2. 哪些内容已经提交，哪些只是临时输出？
3. 某个工具是否实际执行、结果是否可信？
4. 刷新后哪些操作可以继续，哪些必须核查？
5. 当前运行由谁负责取消、等待和清理？

## 2. 非目标

第一版不实现：

- 多 Agent 调度、跨机器运行、分布式一致性。
- 通用进程沙箱或浏览器安全沙箱。
- 公开技能市场、自动安装任意依赖、任意插件代码热加载。
- PTY、LSP 与多 Agent；Node 文件和受控命令工具纳入首版。
- 云端模型代理服务与用户计费系统。
- 浏览器关闭后的可靠后台执行。
- 通用副作用 exactly-once。
- 任意依赖安装与完整 Coding Agent 产品。

Skills 本地目录/导入包加载和显式配置 MCP 服务器属于首版；不实现互联网服务器自动发现或技能市场。

## 3. 分层

```mermaid
flowchart TB
    UI[产品 UI] --> Session[AgentSession]
    Session --> Inbox[Inbox / Interaction]
    Session --> Loop[Loop Core]
    Loop --> Models[Model Adapter]
    Loop --> Tools[Tool Executor]
    Loop --> Context[Context Builder]
    Loop --> Policy[Stop / Budget Policy]
    Loop --> Commit[Commit Coordinator]
    Commit --> Journal[JournalStore]
    Commit --> Reduce[Pure Reducers]
    Reduce --> Observation[Observation Hub]
    Tools --> Host[宿主能力接口]
    Host --> Workspace[Workspace / Runtime / Files]
    Session --> Skills[SkillManager]
    Session --> MCP[McpClientManager]
    Skills --> Tools
    MCP --> Tools
    Skills --> Context
    MCP --> Context
    Journal --> Memory[MemoryJournal]
    Journal --> IDB[IndexedDBJournal]
    Journal --> SQLite[Node SQLiteJournal]
    Host --> Node[Node 文件与进程]
    MCP --> HTTP[Streamable HTTP]
    MCP --> Stdio[Node stdio]
```

依赖方向：

```text
contracts ← model / tools / context / policies
     ↑                    ↑
     └──── loop ──────────┘
              ↑
       session / recovery / skills / mcp
              ↑
       browser host / node host
              ↑
         Flash Apps / Node 应用
```

Journal 和 Host 能力接口定义在共享契约层，具体实现不能反向依赖 Loop。UI / Node 调用者通过 Session API 和事件驱动，不直接操作 Loop 内部状态。MCP 和 Skills 是上层 Session 能力，不在 run-loop.ts 中硬编码协议或文件系统。

## 4. 两种使用层级

### 4.1 低层 Loop

供测试或特殊宿主使用：

```ts
runLoop(input, dependencies, signal): Promise<LoopOutcome>
```

- 输入是一份已构造的运行上下文和固定配置。
- 通过依赖提供 commit、model、tools、context、policy。
- 不拥有全局 Session 注册表。
- 不提供自动跨标签页恢复。
- 关键事件可以 await；临时观察不改变执行正确性。

### 4.2 AgentSession

大部分产品使用：

```ts
createSession(options): Promise<AgentSession>
```

它拥有运行 Scope、输入队列、Journal 写入权、事件观察器和恢复状态。Session 的生命周期不依赖页面组件生命周期。

低层 Loop 不等于纯函数，因为它请求模型、执行工具；纯函数集中在 reducer、投影、请求转换、停止决策和协议校验。

## 5. 核心不变量

| 编号 | 不变量 |
| --- | --- |
| I1 | 同一 Session 同一时刻只有一个有效写入者 |
| I2 | 每个 Step 的模型选择、工具声明与指令版本固定 |
| I3 | 不同 Attempt 的流式内容不能合并为同一成功消息 |
| I4 | 未确认完整的回复不能触发客户端工具 |
| I5 | 每个工具派发前都有已提交的 started 记录 |
| I6 | 每个工具调用最多有一个权威结算结果 |
| I7 | 参数修改后，校验、授权和资源分类针对最终参数 |
| I8 | 模型上下文只由已提交事实与显式记录的上下文输入派生 |
| I9 | 持久化失败后不再启动新的模型或工具操作 |
| I10 | 取消后不派发新工具；已派发工具必须结算或标记 unknown |
| I11 | UI 消费速度与订阅是否存在，不决定执行是否继续 |
| I12 | result 在执行资源清理与最终提交成功后才正常结算 |
| I13 | 恢复不自动重新执行结果未知的写入或外部副作用 |
| I14 | 缺失用量不等于零；预算不承诺精确硬截断 |
| I15 | 重放事件不调用模型、工具、授权 UI 或外部网络 |
| I16 | browser 入口不能静态或动态引入 Node 专属依赖 |
| I17 | Skill 声明和 MCP annotations 不能自动提高权限 |
| I18 | 每个 Step 固定 Skill 内容版本与 MCP 工具/连接 generation |
| I19 | MCP 断线不触发有副作用 tools/call 的自动重放 |
| I20 | 跨宿主恢复重新绑定能力和授权，不迁移凭据与活动进程 |

## 6. 借鉴来源与适配

pi 提供小型 Loop 的结构与清晰调度点；本方案补充 durable commit 与恢复。

DSH 提供事件事实、能力接口和 unknown 结果；本方案保留少量静态扩展点，不引入完整插件图。

OpenCode V2 提供 Scope、运行协调与结构化模型层；本方案使用两端支持的原生异步原语实现，不要求 Effect。

## 7. 默认配置

```ts
{
  maxModelCalls: 12,
  maxAttemptsPerStep: 3,
  maxTotalAttempts: 24,
  maxAuxiliaryCalls: 2,
  maxRepairRounds: 3,
  maxToolCalls: 40,
  maxParallelTools: 1,
  maxRunDurationMs: 180_000,
  modelRequestTimeoutMs: 90_000,
  toolTimeoutMs: 10_000,
  maxTotalTokens: Number.MAX_SAFE_INTEGER,
  maxObservationBuffer: 256,
  maxToolModelContentChars: 32_000,
  maxArgumentBytes: 256 * 1024
}
```

所有限制在创建 Run 时 resolve 成不可变配置。浏览器挂起后定时器可能延迟；超时依靠绝对 deadline 在每次恢复执行前重新检查，不能只依赖 setTimeout。

`maxTotalTokens` 默认不设累计上限；设为有限值时，Loop 将主请求、重试和自动压缩等辅助请求的 input/output usage 累计，按剩余预算估算输入并限制请求的 `maxOutputTokens`。Provider usage 缺失或不完整时停止后续请求，不将未知量按零处理。估算与供应商用量并非账单精确封顶；`maxModelCalls` 仍是逻辑 Step 的硬上限。

这些配置与生成代码运行器的文件大小、Worker 内存和输入限制是不同层次，不相互替代。

Skills、MCP、Node 进程分别有独立条数、输出和时间限制，但共同消耗 Run 的时间、工具与交互预算。详细初值见对应模块，不能通过技能脚本或 MCP 嵌套调用绕过总限制。
