# 16：pi、DSH、OpenCode 的设计映射与来源

## 1. 对比范围

本方案比较的是设计模式及已阅读的相关源码，不对三个项目做全面质量排名。

资料基于前一轮评审时可见的默认分支与官方文档。开源项目持续变化；实现时应固定 commit 后建立本地参考快照。

OpenCode 按 V2 理解，不把旧版 processor.ts 路径当作当前源码。前次读取的 dev HEAD 为 `e1ab2c8e974b77283116cd20e1fd895a439dd8c2`。

## 2. pi

来源：

- [agent-loop.ts](https://github.com/badlogic/pi-mono/blob/main/packages/agent/src/agent-loop.ts)
- [agent.ts](https://github.com/badlogic/pi-mono/blob/main/packages/agent/src/agent.ts)
- [Agent Core README](https://github.com/badlogic/pi-mono/blob/main/packages/agent/README.md)
- [上层 session-manager.ts](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/src/core/session-manager.ts)

| 设计 | 本方案采用方式 |
| --- | --- |
| 低层 Loop + 有状态 Agent | runLoop + AgentSession |
| AgentMessage 与模型消息转换 | ContextContribution / ModelMessage / Adapter |
| transformContext 与 convertToLlm | 上下文投影与 wire 转换分离 |
| steering / follow-up | steer / enqueue，明确新 Run 边界 |
| message/tool 生命周期事件 | 规范持久事实与临时观察 |
| 工具 content 与 details | content / data / artifact |
| 截断回复不执行工具 | finish gate |
| 并行事件与有序工具结果 | Scheduler 的两套顺序 |

调整：

- 不直接暴露可变 messages 数组。
- UI observer 不承担持久化屏障。
- 增加 Journal commit、ownerEpoch 与恢复。
- 默认顺序工具和有限预算，不照搬所有默认值。

## 3. DeepSeek Harness

来源：

- [架构](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)
- [Agent Loop README](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/agent-loop/README.md)
- [agent.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/agent-loop/src/agent.ts)
- [index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/agent-loop/src/index.ts)
- [三角色能力设计](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/practice/index.md)

| 设计 | 本方案采用方式 |
| --- | --- |
| session / agent / capability 事件分层 | Journal / Observation / Host capability |
| 模型可见事实可从日志派生 | ContextBuilder + step snapshot |
| failed attempt 独立记录 | attempt.settled，不污染 assistant |
| Step 固定工具与模型 | Immutable StepSnapshot |
| missing tool results 区分未知 | unknown / not_started |
| Scope 注册与撤销 | RunScope + SessionScope |
| Definition / Provider / Consumer | Workspace / IDBWorkspace / file tools |
| 初始化回滚与有序 teardown | createSession rollback + close |

调整：

- 不引入全部 Cordis plugin tree、profile、bundle 与热加载。
- 不复制其所有长期会话迁移机制。
- 本方案显式内置限制；DSH README 当前列出 no built-in turn budget，不能当作已有预算功能引用。

## 4. OpenCode V2

来源：

- [SDK 文档](https://opencode.ai/docs/build/sdk)
- [Effect SDK](https://opencode.ai/docs/build/sdk/effect)
- [AI 包 README](https://github.com/anomalyco/opencode/blob/dev/packages/ai/README.md)
- [AI loop.ts](https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/loop.ts)
- [model-retry.ts](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/model-retry.ts)
- [run-coordinator.ts](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/run-coordinator.ts)
- [execution.ts](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/execution.ts)
- [interaction-settlement.ts](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/interaction-settlement.ts)

| 设计 | 本方案采用方式 |
| --- | --- |
| 模型 API 与 Agent 产品分离 | 独立 ModelAdapter / transport |
| typed errors | SDKErrorData 分类与 delivery |
| step usage 与总 usage | UsageRecord 与 purpose 账本 |
| Scope 关闭释放资源 | RunScope / SessionScope |
| 按 session 协调、doorbell | Coordinator + pendingWake |
| interrupt 接受与 idle 分开 | cancel / waitForIdle |
| write-ahead execution claim | run.started + input.claimed 事务 |
| interaction settlement | close / cancel 明确结算交互 |
| Promise API 隐藏复杂内部运行时 | 公开 Promise / AsyncIterable |

调整：

- 不实现完整服务端、Location 图、进程宿主和数据库服务。
- 不强制 SDK 使用 Effect。
- 不照搬长时网络重试默认值；浏览器产品受本身 deadline 控制。
- WebSocket continuation 不属于 MVP。

## 5. 本方案新增的宿主约束

以下是为 Flash Apps 设计的组合，不声称三个项目已经同样实现：

- IndexedDB 原子事件提交与 commandId 回执查询。
- Web Locks + epoch 的 Session writer 所有权。
- Host Worker 与不可信 Script Worker 的明确隔离。
- UI 断订阅不改变执行。
- 预览临时数据与真实应用数据分离。
- PWA reload 不依赖退出 Hook。
- Workspace revision + operationId 的工具幂等。
- 双端 SkillSource / ScriptExecutor，固定内容快照。
- Browser HTTP / Node stdio MCP 的依赖隔离。
- Node 文件系统 partial 与事务型虚拟文件写入分开。

## 6. 采用标准

借鉴一个设计前，回答：

1. 它解决本产品已经存在的哪种失败？
2. 需要什么运行时前提？
3. 浏览器是否满足？
4. 能否用更小接口获得相同约束？
5. 有什么不变量测试证明它被正确实现？

目标是吸收可解释、可恢复、可替换的边界，不追求把三套框架的全部功能拼在一起。

## 7. Skills 与 MCP 规范来源

- [Agent Skills 官方格式](https://agentskills.io/specification)：SKILL.md、渐进加载与包资源。本方案按当前标准字段做兼容，不把各产品私有 frontmatter 当通用规范。
- [MCP 官方 TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)：已核对当前 main 为 v2 拆分包，采用 client adapter 并锁定实际版本。
- [MCP v2 SDK 文档](https://ts.sdk.modelcontextprotocol.io/v2/)。
- [MCP 2026-07-28 规范](https://modelcontextprotocol.io/specification/2026-07-28)。

本版借鉴旧 code-sdk 的 Node 使用形态和 Skills/MCP 测试经验，但不继承其 Node 依赖渗入 Core、全局 Hook 和旧协议耦合。
