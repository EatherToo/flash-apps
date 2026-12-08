# 浏览器 / Node.js 双运行时 Agent Loop SDK：详细技术方案

> 版本：0.2 设计稿（双运行时 + 首版 Skills / MCP）  
> 日期：2026-12-08  
> 状态：设计目标，已分模块实现首轮 SDK；实际已交付能力与 API 见 [仓库 README](../../README.md) 和 [实施记录](../../IMPLEMENTATION.md)，本文接口草案不等于全部已实现。
> 目标运行环境：现代浏览器主线程、Dedicated Worker，以及正式支持的 Node.js 24 LTS。

本方案服务于“通过聊天生成可复用 HTML/JS 应用和浏览器 JS 脚本”的产品，同时把 Agent Loop 保持为可独立使用的基础 SDK。

本次修订将 Skills 与 MCP 从预留扩展升级为首版必交付能力。Node.js 是正式运行宿主，提供本地项目、持久会话、文件工具、受控进程与 stdio MCP；浏览器保留纯前端 Agent、IndexedDB、虚拟文件与远程 HTTP MCP。

“双运行时”保证核心协议、Loop、Skills、MCP 工具语义一致，不声称浏览器拥有本地进程和任意文件访问能力。

核心取舍：

- 使用 pi 的低层 Loop / 有状态 Agent 分层、上下文转换与双输入队列思想。
- 使用 DSH 的持久事实与临时事件分离、请求快照、工具执行未知状态和能力接口思想。
- 使用 OpenCode V2 的运行所有权、取消与清理分离、结构化错误和模型层独立思想。
- 使用原生 TypeScript、Promise、AsyncIterable、AbortController，不强制引入 Cordis 或 Effect。
- 核心使用 Web 标准，browser / node 宿主和 MCP 传输通过显式入口隔离。
- 首版交付 Skills 的发现、渐进加载、资源读取、受控脚本；首版交付 MCP tools/resources/prompts、Streamable HTTP 和 Node stdio。
- 第一版实现单 Agent，顺序工具为默认；有限并行作为可选策略。
- 首先保证协议、取消、恢复和数据一致性，再增加工具数量与扩展能力。

## 文档导航

| 文档 | 内容 | 建议读者 |
| --- | --- | --- |
| [00：目标、边界与架构](00-architecture.md) | 范围、分层、依赖、设计原则 | 所有人 |
| [01：工程与文件规划](01-project-layout.md) | 模块职责、文件级实现清单、导出边界 | SDK 开发者 |
| [02：核心数据协议](02-contracts.md) | 身份、消息、错误、用量、工具和结果类型 | 所有人 |
| [03：Loop 与状态机](03-loop-state-machine.md) | 执行算法、提交点、取消和终止 | 核心开发者 |
| [04：模型 Adapter 与流式请求](04-model-streaming.md) | 流组装、完整性、重试、用量、Provider 转换 | 模型接入者 |
| [05：工具执行与调度](05-tool-execution.md) | 参数、授权、幂等、并行、超时、结果 | 工具开发者 |
| [06：事件与可观测性](06-events.md) | 持久事件、观察流、顺序、背压、日志 | SDK 与 UI 开发者 |
| [07：Session 与输入队列](07-session-inbox.md) | steer/enqueue、交互、并发、关闭 | SDK 与 UI 开发者 |
| [08：持久化、恢复与单写者](08-persistence-recovery.md) | 事务、事件重放、检查点、unknown、跨标签页 | 存储开发者 |
| [09：上下文与压缩](09-context.md) | 历史投影、裁剪、token 预算、压缩恢复 | 上下文开发者 |
| [10：策略与扩展](10-policies-extensions.md) | 预算、停止、middleware、Scope、错误策略 | 扩展开发者 |
| [11：浏览器与产品集成](11-browser-integration.md) | Worker、运行壳、虚拟文件、PWA、SDK 集成 | 产品开发者 |
| [12：安全与隐私](12-security.md) | 信任边界、凭据、注入、权限、导入 | 所有人 |
| [13：测试与验收](13-testing.md) | 不变量、故障注入、回放、浏览器 E2E | 开发与测试 |
| [14：公共 API 与示例](14-public-api.md) | 最小使用、持久 Session、工具、恢复 | SDK 使用者 |
| [15：实施计划与决策记录](15-delivery-decisions.md) | 阶段交付、依赖、风险、旧 SDK 迁移 | 项目负责人 |
| [16：开源设计映射](16-reference-designs.md) | pi / DSH / OpenCode 的采用与舍弃、来源 | 评审者 |
| [17：关键执行时序](17-execution-traces.md) | 正常执行、重试、崩溃、取消、跨标签页等案例 | 开发与测试 |
| [18：双运行时与能力契约](18-runtime-adapters.md) | 能力矩阵、Host 接口、构建隔离、跨宿主迁移 | 所有人 |
| [19：Skills 子系统](19-skills.md) | SKILL.md、发现、加载、资源、脚本、版本与安全 | Skills 开发者 |
| [20：MCP 子系统](20-mcp.md) | 连接、HTTP/stdio、工具、资源、提示、鉴权与恢复 | MCP 开发者 |
| [21：Node.js 宿主](21-node-host.md) | 本地项目、SQLite、文件与进程、关闭和恢复 | Node 集成者 |
| [22：双运行时验收矩阵](22-conformance.md) | 首版硬门槛、端到端场景、交叉能力与限制 | 开发与测试 |
| [23：自动 token 压力压缩](23-auto-context.md) | 触发、估算、图片、保护边界、辅助费用和恢复 | 核心开发与评审 |
| [24：图片消息](24-image-messages.md) | 输入、工具结果、Provider 映射、持久与摘要 | SDK 使用者与开发者 |

## 术语

本文统一使用以下含义，避免沿用各项目不同的 turn 命名：

| 术语 | 定义 |
| --- | --- |
| Session | 长期会话，包含输入、消息、执行历史和策略配置 |
| Run | 一次被接受的用户意图执行，从输入接纳到最终结算 |
| Step | 一次逻辑模型请求及该回复产生的一批客户端工具调用 |
| Attempt | 同一 Step 的一次实际模型请求；重试产生新 Attempt |
| Tool Invocation | 一次客户端工具调用，身份由 SDK 固定 |
| Journal | 已提交持久事实的顺序日志 |
| Projection | 从已提交事实派生的会话、模型上下文或 UI 状态 |
| Observation | 面向 UI 的临时增量，不是持久事实 |
| Artifact | 大文件或二进制产物，通过引用而非整段对话传递 |

## 阅读与实现约定

1. 文档发生歧义时，先以 [02 的协议](02-contracts.md)、[03 的状态机](03-loop-state-machine.md)、[08 的持久化语义](08-persistence-recovery.md) 为依据，并在实现前修订冲突。
2. 文中的 TypeScript 片段展示关键契约；实现时必须补全 runtime schema，不能只依赖静态类型。
3. 各文件的建议上限是初始产品参数，不是通用模型或浏览器保证。
4. “持久”指相应 Store 的 IndexedDB / SQLite 事务已提交，不代表物理磁盘永不丢失。浏览器清理与设备故障仍需备份。
5. “取消”是停止意图与资源回收协议，不保证撤销已经发生的副作用。
6. 完整事件重放应重建已知状态，不重新执行历史模型请求或工具。
7. 本方案与仓库根目录 [产品技术方案](../../TECHNICAL_DESIGN.md)、[旧 SDK 评审](../../AGENT_SDK_REVIEW.md) 配套；本组文档细化 SDK，产品隔离沙箱仍由宿主实现。
8. 本版范围以本索引、[18 的能力矩阵](18-runtime-adapters.md) 和 [22 的验收矩阵](22-conformance.md) 为准；Skills、MCP、Node 宿主不得作为后续选做。

自动压缩编码前审查：[合理性审查记录](reviews/2026-12-08-auto-context-review.md)。
