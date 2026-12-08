# 08：持久化、恢复与单写者

## 1. 持久化契约

本版契约同时由 MemoryJournal、Browser IndexedDBJournal、Node SQLiteJournal 实现。下文 IndexedDB 是浏览器实现细节；Node 的事务、文件与跨进程所有权见 [21](21-node-host.md)。

```ts
interface JournalStore {
  openWriter(options: {
    sessionId: SessionId;
    signal?: AbortSignal;
  }): Promise<JournalWriter>;
  read(options: ReadOptions): AsyncIterable<JournalEvent>;
  list(options: ListOptions): Promise<SessionSummary[]>;
}

interface JournalWriter {
  readonly ownerEpoch: number;
  commit(command: CommitCommand): Promise<CommitReceipt>;
  flush(): Promise<void>;
  close(): Promise<void>;
}

interface CommitCommand {
  commandId: string;
  expectedSequence: number;
  ownerEpoch: number;
  events: PendingEvent[];
  mutations?: ProjectionMutation[];
}
```

`mutations` 是明确的存储命令联合类型，不是任意闭包。不能向 IndexedDB 事务传入会访问网络的异步回调。

commandId 用于提交不确定后的幂等查询：重发相同命令返回原 receipt；payload 不同必须冲突。

## 2. 数据表

| Store | Key | 用途 |
| --- | --- | --- |
| sessions | sessionId | 格式版本、lastSequence、活动 Run、ownerEpoch |
| events | [sessionId, sequence] | 权威事实 |
| commands | [sessionId, commandId] | 幂等提交 receipt |
| checkpoints | [sessionId, sequence] | 投影加速 |
| inbox | [sessionId, inputId] | 队列投影与索引 |
| interactions | [sessionId, interactionId] | 活动交互索引 |
| artifacts | artifactId | 二进制与元信息 |
| operations | [workspaceId, operationId] | 产品工具幂等 receipt |
| skillSnapshots | snapshotId | Skill 正文与资源清单/content hash |
| capabilitySnapshots | [sessionId, revision] | Host 能力与 MCP 目录快照，无凭据 |

inbox / interactions 为事务内更新的投影，不是与 events 竞争的第二事实来源。发生不一致时可从 events 重建。

operations 可以属于产品 Workspace 数据库，SDK 不强制拥有；若不在同一 DB，采用 receipt reconciliation。

## 3. 提交流程

同一 readwrite 事务：

1. 检查格式可写。
2. 检查 ownerEpoch 与当前 writer 一致。
3. 检查 commandId 是否已提交。
4. 检查 expectedSequence。
5. 分配连续 sequence。
6. 写事件。
7. 更新相关投影与 sessions.lastSequence。
8. 保存 receipt。
9. 等待事务 complete 后返回。

不要在 `request.onsuccess` 触发时就宣称事务完成。事务后续仍可能 abort。

## 4. 单写者与跨标签页

浏览器默认通过 Web Locks：

```text
lock name = flash-agent/session/{sessionId}
```

- 整个 writer 生命周期持锁。
- acquire 后递增 ownerEpoch。
- 所有 commit 带 epoch，防止旧 writer 迟到写入。
- BroadcastChannel 只用于通知其他标签页刷新，不用于保证锁。
- 页面退出后锁由浏览器释放；不能依赖 beforeunload 写 terminal。

Web Locks 不可用时：

- Memory 模式可以继续单页面使用。
- 持久恢复模式默认禁止第二个写入者，并提示降级。
- 不以 localStorage 时间戳模拟可靠锁。
- 未来可实现租约 + fencing，但必须覆盖过期、挂起、时钟变化与迟到 writer。

仅 Journal fencing 不会阻止旧工具外部副作用。Workspace 写入也要验证执行 token / revision；外部 API 无此机制时只能保守记录 unknown。

## 5. Replay

```ts
function replay(
  checkpoint: SessionSnapshot | undefined,
  events: readonly JournalEvent[]
): SessionSnapshot;
```

要求：

- 纯函数，无网络、工具、Date.now 或随机数。
- sequence 连续，不接受静默跳号。
- 校验事件引用与状态转换。
- 不自动执行 unknown 工具。
- 同一输入事件得到确定 snapshot。

Checkpoint 包含 formatVersion、reducerVersion、lastSequence 和数据校验信息。版本不兼容或验证失败时从完整事件重放。

## 6. 检查点

默认每个 Run settled 后生成；长 Run 可以每固定数量关键事件生成。

Checkpoint 是加速缓存，不是唯一历史。提交 checkpoint 不改变事件语义。第一版不删除 checkpoint 前的 events。

不要把完整 EventLog 与 Snapshot 双写到两个不同事务后假定一致。checkpoint 可以滞后，但不能声称包含未提交事件。

## 7. 恢复入口

```ts
openSession({
  sessionId,
  recovery: "inspect" | "repair"
}): Promise<AgentSession>;
```

- inspect 读取和展示，不自动写修复、不自动运行。
- inspect 返回 access=read_only 的 Session 视图；start、respond、enqueue 等写方法明确拒绝，close 只关闭读取资源。要修复或运行需重新以 repair 打开并取得 writer。
- repair 取得 writer 后生成修复计划、提交修复事实。
- 修复完成与继续执行是两步。
- 默认需要用户点“继续”，避免刷新后自行重新启动任务。

产品可对明确纯计算任务配置有限自动继续，但不改变未知副作用的准入规则。

## 8. 修复矩阵

| 状态 | 修复 |
| --- | --- |
| run.started 无 terminal | Run interrupted |
| attempt.started 无 settled | Attempt interrupted，用量 unknown |
| assistant 已提交，工具未 started | 为工具记录 not_started |
| tool.started 无 settled | 工具 unknown |
| tool settled 已提交 | 保留，不重跑 |
| input claimed 未 accepted | 依据取消事实退回或取消 |
| interaction unresolved | 保留请求，核验目标是否仍可恢复 |
| context compacted 已提交 | 按边界投影，不重新生成摘要 |
| terminal commit 不确定 | 按 commandId 查询实际提交结果 |

修复事件记录来源，重复 repair 应幂等。

## 9. Unknown 的处理

unknown 不是普通错误，不能自动让模型“再试一次”。

恢复时按以下优先级：

1. 查询 Workspace operation receipt。
2. 对可查询外部状态执行受控 reconciliation。
3. 确认无副作用或幂等后，用户/策略批准重试。
4. 无法核实时保留 unknown 并解释。

模型可见的恢复结果应明确：

```text
该工具已经记录为开始，但没有确认结果。
不要重复有副作用操作；先检查实际状态。
```

## 10. 断点继续

继续时创建新 Run，并引用 interruptedRunId；不复用旧 AbortController。

- 使用已提交消息和工具结果。
- 为未配对调用投影合成的明确恢复结果，而不是删除调用。
- request snapshot 与工具版本兼容性重新校验。
- 已成功工具结果直接复用。
- unknown 未解决时，限制工具能力或阻止继续。

恢复后的运行不追求从网络流的某个 token 无缝续传，而是从已提交事实继续规划。

## 11. 迁移

- 每个版本有显式 `vN → vN+1` 迁移。
- 先验证原数据，再迁移到新逻辑格式。
- IndexedDB 结构升级只做短事务内操作；大历史迁移采用分批、可恢复任务。
- 未来版本拒绝写入，允许只读导出。
- 迁移前保留可导出备份或原始事件。
- 不静默忽略坏行、坏事件来拼出看似完整的历史。

## 12. 容量与保留

Journal 存储压力与模型 context 压力分别处理。

存储策略：

- 使用 Storage Estimate 预警。
- 优先删除已确认可再生的临时 artifact。
- 原始事件删除需要显式保留策略与导出机制。
- 本地日志默认不会因为模型压缩而物理变小。
- 容量不足时停止新派发，提供导出/清理入口。

申请 persist 可以降低驱逐风险，但不保证数据永久存在。

## 13. 故障点要求

每个 commit 边界都测试：

- 写入前失败。
- 事务中失败。
- 事务成功但调用方未收到 receipt。
- receipt 收到后 reducer 失败。
- 主线程退出、Worker 终止。
- 旧 owner 在新 owner 接管后迟到写入。

恢复必须读取实际事件前缀，不能依赖进程内 try/finally 一定完成。

## 14. Skills 与 MCP 恢复

- Skill 激活的正文和已读资源必须可从内容快照恢复，不能重新读最新磁盘版本冒充。
- MCP 保存目录 Schema 和已接纳内容，不保存活动连接与 token。
- 重新建立 MCP 连接得到新 generation，旧工具调用不自动重发。
- Node stdio 重新启动是新的连接，不是旧进程继续。
- unresolved MCP call 与技能脚本按普通工具恢复为 unknown/not_started。
- OAuth 或敏感表单等待可重新提示，不从 Journal 重放 secret。
- 纯 Journal replay 绝不扫描技能目录、启动进程或发 MCP 请求。

## 15. Node 事务与文件边界

SQLite 内的事件、command receipt 和投影可以同事务；Node 项目文件与数据库不是同一事务。文件操作计划、逐路径 hash 和 receipt 负责核查，无法确定时保留 partial/unknown。

浏览器 Web Locks 与 Node 进程锁分别实现 OwnershipProvider；共享的 epoch/sequence 保护日志，但不能撤销已经执行的系统进程或远端操作。
