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
