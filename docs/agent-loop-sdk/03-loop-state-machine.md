# 03：Loop 与状态机

## 1. 状态分层

不要用一个 `isRunning` 表示全部状态。

```ts
type SessionStatus = "ready" | "closing" | "closed" | "recovery_required";
type RunPhase =
  | "admitting" | "preparing" | "requesting" | "retry_wait"
  | "dispatching" | "settling" | "terminal";
type AttemptStatus = "pending" | "streaming" | "succeeded" | "failed" | "cancelled";
type InvocationStatus =
  | "proposed" | "authorizing" | "running"
  | "succeeded" | "failed" | "partial" | "denied" | "cancelled" | "unknown";
```

授权等待是 invocation 状态与活动 interaction 集合，不是唯一 RunPhase。并行执行时可能一个工具等待授权、另一个工具执行中。

## 2. Run 转换

```mermaid
stateDiagram-v2
    [*] --> admitting
    admitting --> preparing: 输入与 Run 提交
    preparing --> requesting: 快照已提交
    requesting --> retry_wait: 可重试失败
    retry_wait --> requesting: 新 Attempt
    requesting --> dispatching: 完整工具回复已提交
    dispatching --> preparing: 工具组结算，继续
    requesting --> settling: 正常结束或不可重试失败
    preparing --> settling: 限制或取消
    retry_wait --> settling: 取消或 deadline
    dispatching --> settling: 取消或策略结束
    settling --> terminal: 清理与最终提交
    terminal --> [*]
```

状态转换通过中央函数校验。错误消息必须包含 runId、旧状态、目标状态，不包含原始用户文件。

## 3. 主算法

```ts
async function runLoop(ctx: LoopContext): Promise<LoopOutcome> {
  let outcome: LoopOutcome | undefined;
  try {
    await admitRunAndInput(ctx);
    while (!outcome) {
      ctx.signal.throwIfAborted();
      const admission = await ctx.stopPolicy.beforeStep(ctx.snapshot());
      if (admission.stop) {
        outcome = admission.outcome;
        break;
      }

      const steering = await claimSteeringAtBoundary(ctx);
      const context = await ctx.contextBuilder.build(ctx, steering);
      const step = await commitStepSnapshot(ctx, context);
      const response = await runStepAttempts(ctx, step);

      if (!response.executable) {
        outcome = response.outcome;
        break;
      }
      await commitAssistantAndInvocations(ctx, response);
      const calls = response.clientToolCalls;
      if (calls.length === 0) {
        await commitStepFinished(ctx, step, []);
        outcome = await decideAfterModelStop(ctx, response);
        // undefined 表示有新 steering 或策略明确要求下一 Step。
        continue;
      }

      const results = await ctx.toolExecutor.executeBatch(calls, step, ctx);
      await commitStepFinished(ctx, step, results);
      const decision = await ctx.stopPolicy.afterStep(ctx.snapshot());
      if (decision.stop) outcome = decision.outcome;
    }
  } catch (error) {
    outcome = classifyRunFailure(error, ctx);
  }
  return await settleRun(ctx, outcome ?? internalFailureOutcome());
}
```

此伪代码强调顺序。settleRun 必须捕获清理和提交异常，以结构化结算将主错误与清理错误分别保留，不能覆盖原始失败。实际 API 的结果在 settleRun 后统一构造。

## 4. 关键提交点

| 提交 | 何时发生 | 失败后 |
| --- | --- | --- |
| Run 接纳 | Run started 与输入 claim 同一事务 | 不请求模型 |
| 上下文准备 | 指令、steering 和上下文变化提交 | 不请求模型 |
| Step 快照 | 请求身份、工具声明和输入引用提交 | 不请求模型 |
| Attempt 开始 | 实际请求前 | 不发网络请求 |
| Attempt 结算 | 成功、失败或取消后 | 不派发工具 |
| Assistant 提交 | 完整回复和调用身份建立后 | 不派发工具 |
| Tool started | 授权成功、派发前 | 不执行工具 |
| Tool settled | 工具返回后 | 不执行下一 Step |
| Run settled | 清理完成后 | result 标记 durability uncertain |

成功 Attempt 与 assistant.message 可以在同一个事务提交，避免只保存成功 Attempt 却没有消息的中间状态。

## 5. 单 Step 的精确规则

1. 固定本 Step 模型路由、工具集合、指令、上下文引用和预算。
   工具集合包含宿主、Skills 和 MCP 工具；同时固定 Skill snapshot 和 MCP connection generation/catalog hash。
2. PrepareRequest middleware 只能在快照提交前运行。
3. Adapter 校验能力并构造 prepared call。
4. 记录 attempt.started。
5. 流式读取、组装、发临时观察。
6. 发生错误时结算 attempt，执行重试策略。
7. 完整成功时提交 assistant 与已解析的调用。
8. `length`、未知 finish 或不完整流不进入工具派发。
9. 对客户端工具执行 prepare → authorize → started → execute → settled。
10. 结果按调用原顺序组成下一次模型上下文。
11. 记录 step 完成和预算变化。

Step 固定前由 Session 协调 SkillManager / McpClientManager。RunLoop 只接收准备好的能力快照，不直接扫描目录或连接 stdio。目录变化和 Skill 更新在下一 Step 准入时处理；MCP 派发发现绑定失效时返回 not_started，不无条件改投新连接。

服务端执行工具由 Provider 标记为 providerExecuted，不能再次本地执行。第一版可直接拒绝包含该能力的配置。

## 6. 没有工具调用时

正常模型 stop 后：

- 如果有已提交 steering，在下一个 Step 接纳。
- 如果 finish policy 明确要求继续，可进行一次后续 Step，但仍受所有限制约束。
- 否则结束当前 Run。
- queued 输入不并入当前 Run；当前 Run 结算后另起 Run。

模型 stop 并不自动清空用户已排队输入。用户取消是否清队列遵循 [Session 规则](07-session-inbox.md)。

## 7. 限制语义

`maxModelCalls` 计主任务逻辑 Step 数，失败重试不重复消耗该计数，但消耗 attempt、时间和费用预算。

辅助压缩请求单独计 purpose 和总网络请求数，设置 `maxAuxiliaryCalls`，不能绕过总体 deadline 与费用限制。

`maxTotalAttempts` 对主请求、重试和辅助请求统一设上限，防止 maxModelCalls 的逻辑计数被重试与压缩放大。`maxRepairRounds` 由产品显式标识修复 Step，核心不通过自然语言猜测哪些调用属于修复。

`maxToolCalls` 在派发前计准入。若某批调用超过剩余额度：

- 先按模型顺序决定可派发集合。
- 余下调用产生 not_started 的限制结果。
- 已批准集合可以完成，之后以 tool_limit 停止。
- 不静默丢弃调用；恢复时能看到未执行原因。

最后一个允许的模型 Step 如果产生工具调用，可以在剩余工具预算内执行，然后以 step_limit 终止，不再自动调用模型总结。UI 展示“工具已执行，达到模型调用上限”。

## 8. 取消算法

取消入口同步记录意图、abort Run signal；持久取消记录与异步结算由 coordinator 串行处理。

在边界、网络读取、重试等待、授权和工具派发前检查 signal。

对于已派发工具：

- 合作取消并确认未产生副作用：cancelled。
- 操作已经成功，返回可信 receipt：保留 succeeded，即使用户随后取消。
- 工具不响应取消，无法确认结果：unknown。
- timeout 不是自动 rollback。
- MCP 取消通知不是服务端终止确认；Node 进程停止也不撤销已有文件或网络副作用。

取消与结果同时到达时，按事实结算：已经得到可信结果不能被取消覆盖成“未执行”。最终 Run 仍可标记 cancelled，并保留已完成工具。

## 9. 清理

RunScope 记录网络 reader、定时器、监听器、工具任务、交互和临时资源。

技能脚本进程/Worker 归调用的 RunScope；长期 MCP 连接和 stdio server 归 SessionScope，Run 取消仅取消对应请求，Session close 再关闭连接和自有进程。

结算顺序：

```text
禁止新派发
→ 结算活动交互
→ 取消并等待可回收资源
→ 记录未确定工具为 unknown
→ 提交缺失 Step 结算
→ 关闭运行级资源
→ 提交 run.settled
→ flush / durability 确认
→ 发布终结观察
→ resolve result
```

清理有独立 grace deadline，不能使用已经 abort 的 Run signal 执行关键收尾写入。Journal owner Scope 在 RunScope 之后关闭。

若工具不能强制终止，SDK 必须隔离其迟到回调，不允许覆盖权威结果；宿主仍应在可控 Worker 中运行可执行代码。

## 10. 存储错误

一旦 commit 失败：

- 立即停止新模型请求与工具派发。
- 尝试取消在途工作。
- 不伪造已保存 terminal。
- result 返回 storage_error、durability=uncertain。
- Session 进入 recovery_required，直到重新打开 Journal 并核对已提交前缀。

UI 可以显示内存诊断，但不能把它当成持久历史。下一次恢复从实际数据库读取，不从失败前缓存推断。
