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
| context | 完整工具组、自动 token 压力摘要、手动摘要、usage 校正与恢复 |
| images | URL/Base64/文件、图文混排、Provider 原生视觉、工具图片和大图持久化 |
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
- 图片-only、图文顺序、MIME/签名、超过旧 1 MiB 上限的大图以及三种 Journal/Worker 回放。
- 图片通过原生 OpenAI/Anthropic 格式发送，MCP/Node 图片工具进入下一轮视觉上下文。
- 自动摘要前保护用户目标/Steering；长期工具循环可以压缩旧工具组。
- 自动摘要计入 Auxiliary/Attempt/USD，截断或无缩减不替换历史。
- 真实 contextRevision 变化拒绝旧摘要；摘要自己的 usage 写入不会造成假冲突。
- 存储结算失败时，当前 RunResult 保留内存用量；恢复时未结算 Attempt 明确为 unknown。

## 已执行验证

- `pnpm check`：SDK/示例构建、全仓类型检查、123 项单元/集成测试、6 项真实 Chrome 测试全部通过。
- `pnpm --filter @flash/node-example demo`：实际 stdio MCP + 固定 Skill + 项目文件写入通过。
- 浏览器验证：IndexedDB 刷新恢复、隔离脚本/数据库不可访问、Dedicated Worker、HTTP MCP。
- Node 验证：SQLite、实际文件、实际子进程、固定脚本、stdio server 退出、取消 Run 后进程已经退出。
- 新增 Chrome 验证：图片上传/实际解码预览/刷新恢复/实际 Dedicated Worker，自动压缩时的原生图片 API payload。
- 新增 Memory/SQLite/IndexedDB/Worker 自动压缩一致性，已摘要图片的原始日志保留。

## 实现与设计的差异

- 采用 Node 24 内置 SQLite，避免 native addon 安装；不是设计中候选的 better-sqlite3。
- 当前包版本 0.1.0 是首轮实现，设计稿版本 0.2 是需求修订号。
- 自动压缩已实现；需要可信的模型窗口或显式 context 配置，默认 tokenizer/image 估算仍为启发式，可注入精确估算器。
- 图片当前内联存储，不宣称完整 Artifact 去重/回收；HTTPS 图片只保存引用，远端到期影响可重取性。
- Artifact/二进制层、完整 OAuth UI、2026-era MCP 流程、跨平台完整 CI 待后续模块。
- Skills 支持文本文件映射导入与目录来源，尚未实现 ZIP 解包和二进制 assets。
- 浏览器脚本为独立模块，显式拒绝 imports；它的 CSP 允许在隔离 Worker 内编译该脚本，不在 Agent 宿主中执行动态代码。

后续开发继续沿用先测试后实现、模块通过后独立提交的规则。

## 本轮方案先行与审查

新增自动压缩要求后先提交方案与合理性审查 `62f2f02`，再提交估算/计划模块 `150cff4`、自动驱动 `bb3c99a`、预算/异常账本修复 `c8dfc9b`、未知用量恢复 `e82770e`。

- [自动压缩方案](docs/agent-loop-sdk/23-auto-context.md)
- [编码前审查](docs/agent-loop-sdk/reviews/2026-12-08-auto-context-review.md)
- [图片消息设计与 API](docs/agent-loop-sdk/24-image-messages.md)

## 真实模型验证

已通过指定网关对 `gpt-6.1-sol` 实测文本、工具、图片和自动压缩，4/4 通过，6 次模型请求，1546 输入 tokens / 114 输出 tokens。另一个 Doubao 路由也通过同四项，`gpt-5.4-mini` 的 429 如实记录为服务端账户池限流。

复测脚本只读取环境变量，默认 CI 不调用真实服务。报告不包含密钥，详见 [真实验证记录](docs/validation/live-2026-12-08.md)。
