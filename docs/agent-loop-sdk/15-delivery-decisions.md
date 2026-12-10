# 15：实施计划、设计决策与旧 SDK 迁移

> 本版范围：Browser + Node 正式运行宿主，Skills 与 MCP 首版完成；以下阶段全部属于同一次首版交付，不以核心先发布代替完整验收。

## 1. 交付原则

按不变量和可验收闭环交付，不按文件数量估算完成度。

每个阶段可单独运行示例和测试；后续阶段不能靠引入隐式全局状态破坏前一阶段边界。

## 2. 阶段 A：协议与无工具请求

实现：

- contracts 全套身份、finish、error、usage。
- Clock、IDFactory、RunScope。
- ScriptedModel 和 MemoryJournal。
- SSE parser、一个真实 Provider Adapter。
- attempt accumulator、完整性校验。
- 单请求取消和结构化结果。
- HostRuntime / SkillSource / MCP transport 契约与双入口构建骨架。

验收：

- EOF 无 finish、SSE error、长度截断能正确分类。
- 多字节切包解析一致。
- 没有 Node 依赖进入 core bundle。
- 同一 response 的 usage 合并正确。

不做工具并发与压缩。

## 3. 阶段 B：低层 Loop

实现：

- runLoop / runStep / runAttempt。
- 顺序工具 executor。
- 参数校验、拒绝、有限重试。
- Step、Attempt、Invocation ID。
- StopPolicy、基本预算。
- commit/reducer/observation 顺序。

验收：

- 模型 → 工具 → 模型的多步闭环。
- 失败 attempt 不污染成功消息。
- 非法与截断调用不执行。
- 最后 Step 语义明确。
- 取消不再派发新工具。

## 4. 阶段 C：Session

实现：

- start / steer / enqueue。
- Inbox claim 和交互。
- coordinator、pendingWake。
- run handle、事件订阅、背压。
- 幂等 close 和 shared resource ownership。

验收：

- 两个 Session 完全隔离。
- settling 期间新输入不丢失。
- 慢 UI 和 UI unmount 不改变执行。
- 取消授权后 close 不挂起。

## 5. 阶段 D：双运行时宿主、持久化与恢复

实现：

- IndexedDB Journal。
- NodeHost、SQLiteJournal、本地 Workspace 与 read/write/edit/glob/grep。
- Node argv runner、shell opt-in、进程树取消与 execution mode。
- Web Locks、ownerEpoch、expectedSequence。
- commandId 幂等。
- checkpoint 与 replay。
- interrupted / unknown 修复。
- Workspace operation receipt 核查。
- Node 文件部分写入、进程锁与 SQLite epoch，避免把文件写入当数据库事务。

验收：

- crash matrix 各边界通过。
- 旧 epoch 写入被拒绝。
- 刷新后不重复副作用。
- 容量不足 fail closed。
- Browser bundle 无 Node 依赖，Node 运行无 DOM 依赖。
- 本地文件冲突、命令取消与跨进程单写者通过。

这是产品可长期使用的关键门槛，不应延期到“上线后补”。

## 6. 阶段 E：首版 Skills

实现：

- SKILL.md 安全解析、发现、命名空间与兼容性。
- Browser 内置/导入包来源，Node 文件目录来源。
- list/load/resource/script 四类工具。
- 固定内容 hash、渐进上下文、事件与恢复。
- Browser JS 隔离执行、Node JS 子进程与受控 shell adapter。

验收：

- S01–S12 通过。
- 两端同一说明包投影一致。
- Skill 更新后旧 Run/恢复仍使用原快照。
- allowed-tools 不提升权限，脚本走统一 executor。

## 7. 阶段 F：首版 MCP

实现：

- 官方 client v2 隔离适配。
- 双端 HTTP 与 Node stdio。
- tools/resources/prompts、分页、list_changed 与 generation。
- 鉴权、OAuth adapter、form elicitation、Node roots。
- 取消、unknown、重连不重放、Session 关闭清理。

验收：

- M01–M20 通过。
- Browser 无 stdio 导入，Node stdio 无残留进程。
- Skill + MCP + Workspace 联合 E2E 在两端通过。
- secrets 不进入 Journal、模型与导出。

## 8. 阶段 G：Flash Apps 闭环

实现：

- Workspace 工具。
- validate_project、run_app、run_script。
- RuntimeBridge、临时测试存储。
- 保存版本与用户稳定版确认。
- Browser Worker Host 适配必须交付；Flash Apps 可选择主线程或 Worker 作为默认部署。

验收：

- 完成 CSV 工具与规则脚本。
- 第二次使用无模型调用。
- 修改失败稳定版可用。
- 生成代码拿不到 Agent 凭据。

## 9. 阶段 H：性能与扩展

自动 token 压力驱动压缩已按本轮新增要求升级为必须交付，不能只保留手动 compact。先完成 [23 的方案审查与测试](23-auto-context.md)，再编码；其余优化仍可独立推进。

按真实需求加入：

- 有限并行与 exclusive 屏障。
- 确定性上下文裁剪。
- 可重放摘要压缩。
- 第二 Provider 证明抽象。
- Worker RPC 性能与易用性优化；基础双模式支持不是可选项。
- 诊断导出与基础性能指标。

在阶段 B 就保留接口，但不提前实现复杂插件宿主、多 Agent 和资源锁图。

Skills、MCP、NodeHost 已在前面强制交付，不属于本节可选优化。

## 10. ADR

| 编号 | 决策 | 原因 | 代价 |
| --- | --- | --- | --- |
| ADR-001 | Browser/Node 双宿主、共享 Web 标准核心 | 满足两端正式运行 | 宿主适配与构建测试增多 |
| ADR-002 | Loop / Session / Product 三层 | 可独立测试和嵌入 | 需要明确接口 |
| ADR-003 | provider-neutral messages | 避免 Anthropic 格式绑定 | Adapter 更复杂 |
| ADR-004 | Attempt 隔离 | 避免重试污染 | UI 要识别多次尝试 |
| ADR-005 | Journal 是恢复事实来源 | 内存与落盘一致 | 提交有延迟 |
| ADR-006 | 持久与临时事件分开 | 保持 UI 流畅和可恢复 | 两类事件需分别实现 |
| ADR-007 | 执行由 Session 拥有 | UI 生命周期不影响任务 | 显式 close 更重要 |
| ADR-008 | 默认顺序工具 | 降低冲突与授权复杂度 | 初期性能稍低 |
| ADR-009 | unknown 一等状态 | 不重复不明副作用 | 部分恢复需要用户参与 |
| ADR-010 | 静态扩展 + 首版 Skills/MCP | 不引入任意插件热加载 | 需固定快照与受管目录更新 |
| ADR-011 | Browser Web Locks / Node 本地进程锁 + epoch | 防双写 | 分别实现与保守接管 |
| ADR-012 | 摘要不删历史 | 可回放和调试 | 存储需独立保留策略 |
| ADR-013 | 不强制 Effect/Cordis | 降低体积与学习成本 | 自己维护 Scope 与调度 |
| ADR-014 | Key 不进入 Journal | 限制泄露范围 | 重新打开可能需重新输入 |
| ADR-015 | 默认不自动恢复运行 | 浏览器任务可能有副作用 | 用户需要点继续 |
| ADR-016 | MCP 官方 client v2 置于 Adapter | 协议可靠且可升级 | 必须锁版本与双端 bundle 验证 |
| ADR-017 | Skill 内容寻址快照 | 重放不依赖最新磁盘 | 额外资源存储 |
| ADR-018 | Node 受管进程不等于 OS sandbox | 不夸大路径与 env 限制 | 不可信执行需外部 backend |
| ADR-019 | Node 文件批次保留 partial | 普通文件系统非跨文件事务 | 恢复需核查 |

## 11. 从旧 SDK 借什么

可改写保留：

- Mock Provider 测试意图。
- 工具输入与结果案例。
- 授权等待 UI 的交互经验。
- 文件读写 revision 检查思路。
- 工具进度和错误回传案例。
- session concurrency、安全边界和中断测试场景。
- Skills 发现与 frontmatter 案例、MCP 生命周期与工具映射测试意图。
- Node 文件、Shell 和本地会话的实际使用体验。

不直接搬入：

- QueryEngine 的产品层耦合。
- 全局 Hook / Provider 注册。
- user/assistant 双角色内部协议。
- 把 SQLite、Node bootstrap、Shell sandbox 直接耦合进 Loop 的方式。
- 不分宿主的 MCP stdio 导入、全局 skills/MCP 连接状态。
- 以最后 N 条消息压缩和丢弃不完整工具链的恢复逻辑。

cwd / projectRoot 保留在 NodeHost 的公开配置，不塞回通用核心。NodeHost 直接提供当前 Node API；未上线阶段不维护旧 SDK facade 或逐函数二进制/API 兼容。

## 12. 首版范围锁定

为避免实现时反复决策，建议第一版锁定：

- 单 Session 单 Run。
- Browser Memory/IndexedDB，Node Memory/SQLite。
- 一个主模型 Provider。
- 所有工具默认 exclusive，验证后逐个放开 parallel。
- 无 native server-side tools。
- 无生成应用内 AI 调用。
- Skills 目录/导入、渐进加载、资源、JS 脚本。
- MCP HTTP + Node stdio，tools/resources/prompts 和授权交互。
- MCP 外部副作用工具默认授权、exclusive、retry=never。
- 虚拟写文件 revision + operationId，Node 文件使用前置 hash 与部分结果核查。
- Browser 脚本在隔离 Worker，Node 脚本在明确配置的进程执行模式。
- 有限自动模型请求重试，部分输出后的自动重试默认关闭。

这些是本技术方案的建议默认，不代表已经完成浏览器兼容性验证。

## 13. 风险与验证任务

| 风险 | 最早验证阶段 | 处理 |
| --- | --- | --- |
| Provider CORS | A | 选择支持的路由或轻量代理 |
| SSE / finish 差异 | A | 真实协议夹具 |
| Scope 泄露 | A/B | finalizer 与取消测试 |
| IDB 写入回执不确定 | D | commandId 查询 |
| Worker 跨线程信号 | D/G | 显式取消 RPC |
| 运行壳 CSP 与 Worker 组合 | A PoC / G 完成 | 真实浏览器测试 |
| 长历史空间 | D/H | artifact 限制与保留策略 |
| 上下文估算误差 | H | overflow 一次恢复与余量 |
| MCP HTTP CORS / OAuth | A PoC / F 完成 | 双端真实 transport/auth fixture |
| stdio stdout / 子进程泄露 | D/F | 协议 framing、输出限制、树清理 |
| Skill 来源/资源越界 | E | 包与 realpath 测试 |
| Node 部分文件写入 | D | 逐路径 hash、receipt、unknown |
| 官方 client 浏览器导入 | A/F | 实际 bundle graph，无 Node polyfill |

## 14. 完成定义

SDK 0.2 设计对应的首版可以交付，需要同时满足：

1. 协议不变量测试通过。
2. 浏览器 bundle 无 Node polyfill。
3. 有一个真实模型 Adapter 和确定性假模型。
4. 核心取消、授权、恢复和存储错误路径有测试。
5. 产品能够创建、修改、保存并再次使用一个工具。
6. 未知结果、离线、预算和中断有可解释 UI。
7. API 示例与实际导出一致。
8. 格式版本、迁移和兼容边界有说明。
9. NodeHost 本地项目、文件、进程、SQLite 正式可用。
10. Skills 的 S01–S12 与 MCP 的 M01–M20 通过。
11. Browser HTTP / Node stdio 联合 E2E 通过。
12. 交付双运行时示例和 [22](22-conformance.md) 的全部必需产物。
