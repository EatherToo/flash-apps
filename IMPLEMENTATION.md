# 实施记录

本仓库使用 pnpm monorepo。SDK 位于 `packages/agent-loop-sdk`，示例位于 `examples`。

每个功能模块遵循：先添加行为测试 → 运行确认失败（RED）→ 实现（GREEN）→ 类型/相关集成检查 → 独立 Git commit。

实施顺序：

1. 共享契约、输入校验与用量。
2. 生命周期 Scope、取消、事件观察。
3. 内存 Journal、幂等提交、恢复投影。
4. 模型流组装、SSE、Provider 与 attempt 重试。
5. 工具执行器、授权与有界调度。
6. Loop、Session、队列、预算与恢复。
7. Skills 解析、来源、快照、资源与脚本。
8. MCP Client、HTTP/stdio、目录与工具/资源/提示。
9. NodeHost、SQLite、文件和进程。
10. BrowserHost、IndexedDB 与能力隔离。
11. 双端示例、构建隔离与联合验收。

设计文档是目标与约束；这里记录实际交付与验证，尚未实现的能力不能视为已完成。

## 首轮实际交付

已完成并独立提交的模块：

| 模块 | 实际能力 |
| --- | --- |
| contracts | JSON/Schema/限制校验、错误与 usage |
| lifecycle | 取消、逆序幂等清理、有界观察 |
| journal | Memory 事务契约、command 幂等、恢复投影 |
| model | SSE、独立 Attempt、完整性、两类 Provider |
| tools | 最终参数校验、授权、并发屏障、托管取消 |
| core / session | 独立 Loop、队列、交互、限制、恢复、意图去重 |
| context | 完整工具组、显式摘要、摘要 usage 和恢复 |
| skills | 安全 frontmatter、渐进加载、文本包快照、资源与脚本 |
| MCP HTTP | 官方 Client 2.4.0、工具命名/快照、资源、prompts |
| Node SQLite | 内置 node:sqlite、事务、持久化、跨实例/进程 owner |
| Node Workspace | 相对路径、symlink 防护、hash/revision、操作 receipt |
| Node Process | argv、输出上限、取消、进程树、固定脚本执行 |
| Node MCP | 实际 stdio 子进程、env 过滤、关闭与回收 |
| NodeHost | 默认项目工具、Skills/MCP 组合、共享资源生命周期 |
| Browser Storage | IndexedDB Journal/虚拟文件/导入型 Skills |
| BrowserHost | 纯浏览器 Session、HTTP MCP、隔离运行桥接 |
| Worker RPC | 数据协议、显式取消、pull 观察，主线程不传函数 |
| Browser Runtime | AST 处理独立 JS 模块、opaque iframe + Worker |
| 包与示例 | 分入口 ESM/DTS、浏览器依赖图、双端示例 |

## TDD 记录

每个模块的测试在实现前加入，并实际运行确认缺少实现或行为失败。后续修复同样先补回归：

- managed 工具取消时必须等待资源清理。
- 失效 MCP binding 必须 not_started。
- clientRequestId 不得重复执行意图。
- 未知外部副作用不得继续模型循环。
- 中断工具链补齐上下文，不删除执行事实。
- Node 构建不得把 `node:sqlite` 改写为 npm `sqlite`。
- 金额预算必须提供定价策略，未知费用不能被当成零继续派发。
- Chrome 的 opaque-origin 模块 Worker 加载失败后，使用 AST 转换和隔离 classic Worker；保留数据库隔离测试。

## 已执行验证

- `pnpm check`：SDK/示例构建、全仓类型检查、71 项单元/集成测试、4 项真实 Chrome 测试全部通过。
- `pnpm --filter @flash/node-example demo`：实际 stdio MCP + 固定 Skill + 项目文件写入通过。
- 浏览器验证：IndexedDB 刷新恢复、隔离脚本/数据库不可访问、Dedicated Worker、HTTP MCP。
- Node 验证：SQLite、实际文件、实际子进程、固定脚本、stdio server 退出、取消 Run 后进程已经退出。

## 实现与设计的差异

- 采用 Node 24 内置 SQLite，避免 native addon 安装；不是设计中候选的 better-sqlite3。
- 当前包版本 0.1.0 是首轮实现，设计稿版本 0.2 是需求修订号。
- 上下文压缩为显式 idle 操作，尚未实现自动 token 压力驱动。
- Artifact/二进制层、完整 OAuth UI、2026-era MCP 流程、跨平台完整 CI 待后续模块。
- Skills 支持文本文件映射导入与目录来源，尚未实现 ZIP 解包和二进制 assets。
- 浏览器脚本为独立模块，显式拒绝 imports；它的 CSP 允许在隔离 Worker 内编译该脚本，不在 Agent 宿主中执行动态代码。

后续开发继续沿用先测试后实现、模块通过后独立提交的规则。
