# 06：事件、观察流与可观测性

## 1. 两条通道

### 1.1 持久事实

决定恢复和后续执行，必须 await：

```ts
interface DurableEventSink {
  commit(command: CommitCommand): Promise<CommitReceipt>;
}
```

### 1.2 临时观察

用于打字效果、进度和指标，允许合并：

```ts
interface ObservationSink {
  publish(event: AgentObservation): void;
}
```

不要让任意 UI 订阅器成为工具派发前的隐式持久化屏障。需要屏障的工作通过明确 commit 或 middleware 接口实现。

## 2. Envelope

```ts
interface JournalEvent<T = unknown> {
  formatVersion: 1;
  schemaVersion: number;
  sessionId: SessionId;
  sequence: number;
  eventId: string;
  runId?: RunId;
  stepId?: StepId;
  attemptId?: AttemptId;
  invocationId?: InvocationId;
  timestamp: number;
  type: string;
  payload: T;
}
```

timestamp 仅用于展示与诊断，顺序由 sequence 决定。

Store 返回 CommitReceipt：起止 sequence、最新 revision、ownerEpoch。重放禁止按 timestamp 排序。

## 3. 事件清单

| 事件 | 核心 payload |
| --- | --- |
| session.created | 配置引用、协议版本 |
| input.enqueued | inputId、delivery、内容引用 |
| input.claimed | inputId、runId、目标边界 |
| input.cancelled | inputId、原因 |
| run.started | limits、模型选择、触发输入 |
| context.updated | sections、外部上下文来源与内容引用 |
| step.started | 请求快照、上下文 revision、工具声明 |
| attempt.started | request fingerprint、attempt index |
| attempt.settled | finish/error、usage、有限 partial 引用 |
| message.committed | 规范消息与来源 attempt |
| tool.proposed | 调用 ID、原始工具名和参数引用 |
| tool.prepared | 最终参数、版本和参数摘要 |
| tool.started | 工具版本、effect、operationId |
| tool.settled | outcome、content、receipt、artifact |
| interaction.requested | requestId、目标 invocation、请求内容 |
| interaction.resolved | 非敏感 answer 或敏感答案摘要/secret ref、有效性和授权结果 |
| context.compacted | 替换范围、保留起点、摘要与 usage 引用 |
| step.settled | 工具结算汇总、继续决策 |
| run.cancel_requested | caller、原因、队列策略 |
| run.settled | RunResult 的可持久部分 |
| recovery.applied | 修复来源、unknown 与 interrupted 结算 |
| host.bound | browser/node、能力版本、Workspace 标识 |
| skill.catalog.updated | 来源目录版本与元信息引用 |
| skill.activated / deactivated | Skill 内容快照、hash、激活来源 |
| skill.resource.read | 快照、相对路径、内容 hash/artifact |
| skill.script.prepared | 脚本 hash、执行器，启动结果仍走工具事件 |
| mcp.connection.ready / lost | serverId、generation、状态，无凭据 |
| mcp.catalog.updated | 工具/资源/prompt 目录版本与 Schema hash |
| mcp.resource.read | serverId、URI、读取内容快照 |
| mcp.prompt.accepted | 远端 prompt 材料及接纳事实 |
| mcp.binding.changed | 重连或跨宿主绑定变化 |

MVP 可以合并同事务事件，但不可丢失其语义。比如成功 attempt、message 和 tool.proposed 同事务提交。

MCP progress、stdio stderr 和技能脚本 stdout 默认是有界临时观察；需要恢复的最终结果另行提交。不能把认证 challenge、OAuth verifier 或全部子进程 env 写入事件。

## 4. 临时观察清单

```ts
type AgentObservation =
  | { type: "message.delta"; runId: RunId; attemptId: AttemptId; partId: string; delta: string }
  | { type: "tool.progress"; invocationId: InvocationId; value: JsonValue }
  | { type: "retry.scheduled"; attemptId: AttemptId; delayMs: number }
  | { type: "committed"; fromSequence: number; toSequence: number }
  | { type: "snapshot.invalidated"; revision: number }
  | { type: "observer.resync_required"; revision: number };
```

观察器拿到 committed 通知后，从 Session snapshot 或事件读取接口获取权威状态。临时消息完成后，以 committed message 替换临时显示，防止重复文本。

## 5. 提交顺序

```text
构造并校验命令
→ Journal 事务
→ 取得 committed events
→ 按 sequence 执行纯 reducer
→ 更新内存 snapshot revision
→ 发布 committed / snapshot 观察
```

如果数据库成功而 reducer 失败：

- 停止执行。
- 保留 durable history。
- 将 Session 标记 recovery_required。
- 从最后可靠 checkpoint 重新投影；若仍失败，报告协议或内部错误。

不能在这种情况下回滚真实工具副作用或继续使用旧内存状态。

## 6. 观察器背压

每个订阅独立队列，默认 256 个观察。

处理策略：

- 相邻同 attempt/part 的 text delta 可以合并，合并结果仍受字节上限约束。
- progress 采用“保留每个 invocation 的最新值”。
- committed 通知可合并 sequence 区间。
- 队列落后过多时发送 resync_required，消费者重取 snapshot。
- 不向每个慢观察器无限复制全部文本。
- 所有 durable facts 仍留在 Journal，观察丢失不等于事实丢失。

无订阅时不缓存临时 delta，继续更新有限 accumulator 与 snapshot。

## 7. AsyncIterable 语义

`run.events` 是观察流：

- 退出迭代只注销该观察器。
- 不取消 Run。
- 显式 `run.cancel()` 才表达停止意图。
- 订阅晚于开始时，先发送当前 snapshot revision，再提供增量。
- 消费者应从 snapshot 补齐，不能假设看到所有历史 delta。

需要完整历史时调用 Journal reader；不以 observation stream 充当审计日志。

## 8. UI 渲染

推荐 UI 维护两部分：

```text
committed projection
+ active attempt partial
+ transient tool progress
```

重试时：

- 将失败 attempt 的 partial 标记为失败并折叠，或移除。
- 新 attempt 单独显示。
- 不追加到上次的 message。

工具列表以 InvocationId 为 key，进度以实际完成顺序展示；模型上下文顺序独立维护。

## 9. 诊断

可采集：

- 首 token 延迟、请求总时长。
- attempt 次数、错误分类。
- 各工具耗时与 outcome。
- commit 延迟、观察器丢弃计数。
- 上下文估算误差。
- unknown invocation 数量。

默认不采集：

- 用户原始文件。
- 模型 Key、Cookie、Authorization。
- signed reasoning 原文。
- 完整请求与响应 body。

诊断导出为用户主动操作，预览脱敏结果。Journal 的业务内容不是遥测默认上传数据。

## 10. result 与 terminal

正常情况：

```text
执行停止
→ 工具与 Scope 清理
→ run.settled 提交
→ flush 确认
→ terminal 观察
→ result resolve
```

Store 无法提交 terminal 时：

- result 仍以 failed/storage_error 结算，durability=uncertain。
- 不发布伪造的 committed terminal。
- 可以发布临时故障通知。
- 恢复按数据库实际前缀判断 interrupted。

这样区分了“调用方得到了失败结果”和“失败结果已经可靠记录”。
