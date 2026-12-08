# 07：Session、输入队列与交互

## 1. 所有权

AgentSession 拥有：

- Session 写入租约。
- Journal 与 projection。
- 一个活动 Run。
- 输入队列、交互请求和观察订阅。
- SessionScope 与 RunScope。
- SkillManager 的快照 lease 与 McpClientManager 的 Session 连接。

React 组件只持有引用。组件 unmount 注销观察，不默认 close Session。产品级 controller 决定何时关闭。

## 2. 输入接口

```ts
interface UserInput {
  text: string;
  attachments?: ArtifactRef[];
  clientRequestId?: string;
  metadata?: JsonValue;
}

interface AgentSession {
  start(input: UserInput): Promise<AgentRun>;
  steer(input: UserInput): Promise<InputId>;
  enqueue(input: UserInput): Promise<InputId>;
  cancelInput(id: InputId): Promise<void>;
  respond(id: InteractionId, answer: InteractionAnswer): Promise<void>;
  snapshot(): Readonly<SessionSnapshot>;
  observe(): AsyncIterable<AgentObservation>;
  resumeQueue(): Promise<void>;
  resumeInterrupted(options: { runId: RunId }): Promise<AgentRun>;
  waitForIdle(): Promise<void>;
  close(): Promise<void>;
}
```

start 异步，是因为接纳输入和 Run 必须提交。调用前不应先向用户承诺“任务已开始”。

## 3. start / steer / enqueue

| API | idle 时 | busy 时 | 进入位置 |
| --- | --- | --- | --- |
| start | 创建 Run | 抛 BusyError | 新 Run 起点 |
| steer | 抛 NoActiveRunError | 持久排入 steering | 当前 Run 下一 Step 边界 |
| enqueue | 持久排队并自动调度 | 持久排队 | 当前 Run 完成后新 Run |

这种显式语义避免一个 send 方法暗中排队、打断或拼接上下文。

`clientRequestId` 用于防 UI 双击、RPC 重发重复接纳。相同 ID、相同内容返回已接纳结果；相同 ID、不同内容报冲突。

## 4. 双队列

```ts
interface InboxItem {
  id: InputId;
  delivery: "steering" | "queued";
  state: "pending" | "claimed" | "accepted" | "cancelled";
  content: UserInput;
  targetRunId?: RunId;
  claimedBy?: RunId;
}
```

默认 steering 每个边界接纳一条，queued 每个新 Run 接纳一条。可选 all 模式应显式配置并设置条数和字节上限。

用户输入不是 `<system-reminder>` 文本拼接；保留来源和 inputId，投影时再转成 user message。

## 5. Claim 事务

创建新 Run 的事务：

```text
检查 ownerEpoch 与 sequence
→ 选择下一 queued 输入
→ 标记 claimed
→ 写 run.started
→ 写 input.claimed
→ 更新活动 Run 指针
→ commit
```

接受到模型上下文时再标记 accepted，与 context / message 事实同事务提交。

如果在 Step 开始前中断：

- claimed 但尚未 accepted 的输入可以退回队首。
- 已 accepted 的输入不能重复生成一条新 user message。
- 用户明确取消该输入时，不再自动退回。

恢复规则需依据持久状态，不依据内存队列是否为空。

## 6. Steering 边界

在当前 Step 的模型和工具结算后接纳，不能修改在途请求。

例子：

```text
Step 1：读文件与检查
用户 steer：“先不要加登录”
Step 1 结算
Step 2：包含新用户约束
```

steer 不保证中断当前工具。需要立即停止时调用 cancel，然后以新输入开始；UI 应区分“补充要求”和“停止”。

准备上下文较耗时时，steer 到达后不修改已经提交快照；下一 Step 再接纳。

## 7. 调度器

coordinator 状态：

```text
idle → running → settling → idle
            ↘ stopping ↗
```

它需要处理“刚检查队列为空，新输入就到达”的竞态：

- enqueue 持久化后设置 pendingWake。
- 活动 Run 结算前再次检查 pendingWake。
- settling 期间新输入不会丢失，在当前写入权有效时调度后继 Run。
- 同一 Session 不允许两个 drain 同时运行。

借鉴 OpenCode 的 doorbell 思想，但不需要复制 Fiber 实现。普通 Promise 协调器也必须维护明确的 activeRun 和 pendingWake。

## 8. 交互请求

支持两类：

```ts
type Interaction =
  | { kind: "tool_permission"; invocationId: InvocationId; request: PermissionView }
  | { kind: "user_question"; question: QuestionSchema }
  | { kind: "mcp_authorization"; serverId: string; generation: number; request: AuthView }
  | {
      kind: "mcp_elicitation";
      serverId: string;
      generation: number;
      parentInvocationId?: InvocationId;
      question: QuestionSchema;
    };
```

每个交互有唯一 ID、目标 Run、创建时间、过期时间和可接受答案 Schema。

MCP 连接阶段的授权可能尚无活动 Run，此时目标为 Session + connection generation。只允许已配置服务器发起交互；敏感回答在 Credential/AuthStore 保存，不强制明文进入 Journal。

respond 流程：

1. 检查 Session 和请求存在。
2. 检查 Run / invocation 尚可接收答案。
3. 校验答案 Schema。
   MCP 还需确认原连接 generation、原 request 和父 invocation 仍有效；旧连接的 UI 不能批准新连接。
4. 事务提交 resolved。
5. 提交成功后唤醒等待者。

重复同一答案可返回原结果；冲突答案或过期请求返回明确错误。不能先 resolve 内存 Promise 再写数据库。

刷新后重建交互 UI，但原内存 Promise 不存在；恢复协调器依据 durable interaction 和工具状态选择重新等待或结束。

## 9. 取消队列策略

默认 `run.cancel()`：

- 取消当前 Run。
- 取消尚未接纳的当前 Run steering。
- 保留 queued 输入。
- 用户取消当前 Run 后自动调度暂停，避免下一条立刻开始造成“停不下来”的体验。
- 宿主显式调用 `resumeQueue()` 才恢复自动排队调度。

可提供：

```ts
cancel({
  reason: "user",
  queued: "preserve" | "cancel",
  steering: "cancel" | "preserve"
});
```

第一版只公开默认行为也可以，但内部事件必须记录实际策略。

## 10. close

close 幂等，返回同一关闭 Promise：

```text
状态改 closing，拒绝新输入
→ 暂停排队调度
→ 请求取消活动 Run
→ 结算本次活动交互
→ 等待 Run 清理
→ 关闭 MCP 连接与自有 stdio 进程、释放 Skill 快照 lease
→ flush
→ 释放 Journal writer
→ 注销观察和资源
→ 状态 closed
```

close 不删除未执行 queued 输入。重新打开后展示待执行输入，默认不自动开始。

SessionScope 的清理不能依赖 Run signal 未取消。单个清理器失败不跳过剩余清理。

Node 调用者通过回调或 CLI adapter 完成交互；SDK 不默认注册进程信号 handler。浏览器交互走主线程 UI bridge。两端共用请求与结算协议。

如果非合作工具无法停止，close 有界结束并报告 cleanup incomplete，工具宿主必须使旧执行上下文失去写入能力。不能只把 JavaScript Promise 放到后台仍允许其写入项目。

## 11. waitForIdle

默认指：

- 没有活动 Run。
- 当前 Run 的清理与 terminal 提交已经结束。

不要求 queued 为空。可以另外提供 `drainQueue()`，但不要混同 idle 与全部任务完成。

同一个后继 Run 如果已在结算窗口被调度，waitForIdle 应重新检查，避免提前返回到仍 busy 的 Session。

## 12. Snapshot

快照提供：

- Session 状态、revision、lastSequence。
- 活动 Run 的阶段与限制使用情况。
- 消息与工具状态的稳定引用。
- pending interaction 和 inbox。
- unknown invocation 列表。

快照为只读值，不直接暴露可变 Map、数组与工具句柄。开发环境可冻结，生产按 revision 保证结构共享与不变约定。
