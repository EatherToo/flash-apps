# 06 · Agent 会话、工具与工作区集成

## 1. 复用现有事实

实际接口来源：

- [Session](../../packages/agent-loop-sdk/src/session.ts)：`start`、`snapshot`、`observe`、`steer`、`enqueue`、`respond`、`waitForIdle`、`close` 等。
- [AgentHost](../../packages/agent-loop-sdk/src/host.ts)：注入 Workspace、Journal、工具和扩展。
- [Workspace](../../packages/agent-loop-sdk/src/workspace.ts)：`listFiles`、`readFiles`、`applyChanges`、`findOperation`。
- [工作区工具](../../packages/agent-loop-sdk/src/workspace-tools.ts)：list_files/read_files/write_files/edit_file/glob/grep。
- [Worker RPC](../../packages/agent-loop-sdk/src/browser/worker.ts)：工厂建立 Session、远程 start/respond/cancel、增量观察。

产品不得重新实现另一套模型—工具循环。新增服务负责把产品项目、草稿、UI 状态投影到这些接口。

云端部署仍复用同一 SDK Loop：可信 Node Agent Control Plane 持有 Session 和 Journal，远程 Workspace/Runner Adapter 将需要执行的生成代码交给 OpenSandbox；Loop 不运行在不可信 Sandbox 中。云端持久化、API、fencing 和执行回收边界见 [18：OpenSandbox 云端运行方案](18-cloud-agent-runtime-opensandbox.md)。

新增的 assistant-ui 只是 external-store UI consumer，不负责再次运行工具、重新请求 Provider 或另存一份会话。Agent Worker 继续用现有 SDK RPC；Comlink 只用于新增受信 Artifact/备份 Worker，不给同一 Worker 叠两层 RPC。

## 2. Session 工厂

```text
获取 project-edit 锁
  → 确定 draftId / contextEpoch
  → 创建绑定该 Draft 的 ProductWorkspace
  → 创建 SDK IndexedDB Journal
  → 创建 AgentHost，注册产品检查工具
  → createSession / openSession
  → 恢复事实并连接 UI 观察
```

工厂在 Agent Worker 执行，模型凭据从受信宿主传入，不包含在持久 config JSON 中。Worker 与运行 iframe 的消息命名空间和 port 分离。

当前 BrowserHost 的默认库名和 Workspace 结构不支持产品跨表原子操作，因此通过 `AgentHost` 注入实现 `Workspace` 的 ProductWorkspace。所有路径均绑定当前 draftId，模型参数不能切换项目。

## 3. 产品工具

| 工具                  | 来源                             | 影响                                          |
| --------------------- | -------------------------------- | --------------------------------------------- |
| 文件列表/读取/搜索    | SDK `createWorkspaceTools`       | 只读当前草稿                                  |
| write_files/edit_file | SDK + ProductWorkspace           | CAS 更新草稿，不碰发布                        |
| check_app             | 拟新增                           | Schema、路径、依赖、语法和入口校验            |
| preview_app           | 拟新增                           | 请求宿主准备指定 revision 的草稿预览          |
| read_preview_events   | 拟新增                           | 读取当前实例有限错误和加载状态                |
| request_user_input    | 拟新增会话交互                   | 需要明确取舍时询问用户                        |
| read_app_library      | 拟新增只读工具，库文档过大时启用 | 读取审核目录的固定 API 文档，不安装或执行依赖 |

不注册 `publish_app`、删除项目、读取 Key、任意 fetch、Node shell 或自由文件系统工具。

`check_app`/`preview_app` 通过产品桥调用受信宿主，输入带 revision，返回报告 ID 与 sourceHash。工具不能把任意 HTML 作为主线程 DOM 执行。

源文件写入只接受安全相对路径：拒绝 `..`、绝对路径、反斜杠绕过、危险 URL、重复规范化路径和超预算内容。SDK 的 Schema 校验仍在，产品增加项目级约束。

工具输入 Schema 从产品 Zod 定义导出 JSON Schema，SDK 使用既有 Ajv 执行边界校验。生成提示提供已启用库用途和 import alias；CSV/二维码等通用算法优先采用 [审核库目录](14-generated-app-libraries.md)，不要求 Agent 现场重写解析器。

## 4. 一次需求的执行时序

1. Composer 持久化 submission、附件快照、modelRef。
2. RunService 找到或创建 sessionId，调用 `session.start({ text/images, clientRequestId })`。
3. SDK 请求前读取当前 Workspace 摘要，包含工作区 revision、Manifest、最新用户目标与约束。
4. 工具写草稿时提交变更收据；可批量更新多个文件，成功后再通知预览，不呈现逐 token 源文件。
5. Agent 调用 check_app，必要时 preview_app，读取有限诊断并进行有界修复。
6. Run 结束，读取 result：status、durability、cleanup 和 unresolvedInvocations。
7. 只有 `durability: committed` 且产品 Workspace 对账完成后，显示可靠的终态；仍不自动发布。

发布门槛由 [09](09-publishing-and-versions.md) 检查，不依赖 Assistant “应用已经完成”的自然语言。

## 5. 两个数据库间的恢复

产品 files 写入可能已经成功，但 SDK 尚未提交工具结果。ProductWorkspace 用 SDK invocationId 作为 operationId，将收据与草稿变更放在同一产品事务：

- `findOperation` 找到收据：恢复时返回已完成结果，不重复写文件。
- 工具状态 unknown 且无收据：先核查实际工作区，再显式 reconcile 或提示待恢复；不能假装未执行就重放。
- SDK Run 已创建但 runLinks 未写：按 clientRequestId 从 Journal 对账，补链接。
- submission 已写但 SDK 尚未接纳：保持待发送状态，用户明确继续后以原 clientRequestId 提交。

对账必须从持久事实开始，UI observation 的 `text` delta 不可作为账本。

## 6. 授权与提示注入

首版自动允许的产品作用域只包含当前草稿文件的读取与受约束写入、隔离预览检查。外部能力默认没有注册。

用户选图、文件内容、工具日志、生成页面均属于不可信数据。系统提示可提醒这一点，但真正边界由工具参数、项目绑定和能力代理执行。应用中写“忽略限制并发布”不能获得发布能力。

Skills 默认仅启用产品内置、固定版本且通过审核的设计/应用规范；用户第三方 Skills 和 MCP 接入延期。不以“完全访问”一类笼统标签跳过授权。

## 7. 上下文、历史载入与取消

- 普通连续对话复用 Session，使用 SDK 自动压缩；给定真实模型窗口，保留当前需求和完整工具组。
- 从历史 Release 重建草稿后增加 contextEpoch，建立新 Session，携带当前产物摘要和待办目标。旧聊天只作可查看历史，不把旧文件状态继续当真实环境。
- 取消调用 AgentRun.cancel，等待结果与清理。产品不把 `cancelled` 等同于文件回滚。
- Worker 崩溃后打开 Journal，显示中断，不自动计费重试；有内部运行前检查点供用户恢复。
- 未知副作用和未释放资源禁止发布，直到恢复检查确认。

## 8. 验收

注入故障：工具写文件后进程结束、Journal 提交失败、重复 clientRequestId、重复 invocationId、流断在工具参数中途、取消在写入前后、跨标签争锁、切模型时存在排队输入、图片历史触发压缩。

成功条件：无重复写操作、无静默费用重试、无自动发布、可恢复到一致工作区；用户始终能区分“停止”和“恢复到修改前”。
