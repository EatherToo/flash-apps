# 05：工具执行与调度

## 1. 工具定义

```ts
interface AgentTool<Input = unknown, Data = JsonValue> {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  validate(value: unknown): Input;
  execution: "parallel" | "exclusive";
  effect: "read" | "write" | "external";
  retry: "never" | "idempotent";
  timeoutMs?: number;
  execute(input: Input, context: ToolContext): Promise<ToolResult<Data>>;
}
```

工具注册表属于 Session，不是模块级单例。Step 捕获不可变声明与执行句柄；中途注册更新在下一 Step 生效。

宿主工具、Skills 工具与 MCP 工具都转为同一个 AgentTool。MCP tool annotations 仅是提示；默认 external/exclusive/retry=never。Skill 脚本执行器也必须经过该管线，不能直接调用 process runner 绕过授权。

名称必须唯一，description 和 Schema 有大小限制。工具实现是可信宿主代码；模型生成的任意 JS 必须经过隔离运行器工具执行。

## 2. 完整管线

```text
模型工具请求
→ 校验回复完整性
→ 分配 InvocationId 并提交调用事实
→ 解析原始参数
→ 受信任 prepare middleware
→ 最终 Schema 校验
→ 最终参数冻结
→ 针对最终参数的权限与资源分类
→ 调度准入
→ 提交 tool.started
→ 执行
→ 捕获结果与副作用 receipt
→ 校验和限幅
→ 提交 tool.settled
→ 发布观察
```

若授权 UI 允许改参数，修改后重新走最终校验、分类和授权。不能在权限通过后静默替换参数。

## 3. 授权接口

```ts
type AuthorizationDecision =
  | { type: "allow"; grantId?: string }
  | { type: "deny"; reason: string }
  | {
      type: "wait";
      request: {
        title: string;
        explanation: string;
        resources: string[];
      };
    };
```

wait 创建已持久化 interaction，由 Session 管理等待和回答。刷新后重新展示，但不自动允许。

授权结果只对该最终参数摘要、工具版本、项目范围有效。第一版不实现复杂永久授权表达式；产品能力授权与 Agent 工具授权分别管理。

拒绝产生 denied 工具结果。模型不能通过重命名工具或再次调用相同工具绕过宿主权限。

## 4. 副作用记录

`tool.started` 必须早于实际执行。在它和派发之间崩溃，恢复也只能保守认为 unknown；记录 started 并不能证明工具已经执行。

成功 receipt 示例：

```json
{
  "operationId": "invocation-123",
  "revision": "draft-18"
}
```

对于虚拟文件工具，Workspace 实现应支持：

```ts
applyChanges({
  operationId,
  expectedRevision,
  files
}): Promise<{ revision: string; duplicate: boolean }>;
```

同一个 operationId：

- 内容与 expectedRevision 一致：返回原结果。
- 参数不一致：拒绝，不能覆盖原操作。
- revision 冲突：返回 conflict，供 Agent 重新读文件。

尽量将文件修改与 operation receipt 放在同一事务。若 Journal 与 Workspace 分属不同数据库，无法通用原子提交；恢复时通过 receipt 查询，而不是假设双写成功。

这一原子写入能力适用于事务型虚拟 Workspace。Node 本地文件系统的多文件批次不能声称同样原子；必须返回逐文件 receipt，崩溃时核查 partial/unknown，详见 [21](21-node-host.md)。

## 5. 错误与重试

工具业务失败通常提交 failed，让模型修正参数或选择其他方法。

SDK 不自动重试任意工具：

| 工具 | 自动重试 |
| --- | --- |
| read_files | 可在有限策略下重试 |
| write_files + operationId | 查询 receipt 后可重放同一操作 |
| send_email 等外部副作用 | 默认不重试 |
| run_script，纯计算隔离 Worker | 可按宿主声明重试 |
| run_script，可写应用数据 | 默认不重试 |
| run_skill_script，Node 命令 | 默认不重试，除非宿主明确确认幂等 |
| MCP tools/call | 默认不重试；断线后可能已产生副作用 |

模型重新发起一个新 tool call 不等于 SDK 幂等重试。新 call 的语义是否重复，需要宿主依据项目操作记录处理，不能只比较字符串参数就全局去重。

## 6. 并发模型

默认 maxParallelTools=1，先保证顺序正确。

启用并行时：

- 相邻 parallel 调用组成可并发窗口。
- exclusive 调用等待前面的活动调用结算。
- exclusive 执行期间不派发后面的调用。
- 使用有限滚动池，不是整批无界 Promise.all。
- 任意进度实时观察，最终模型结果按原调用顺序。

例子：

```text
R1 R2 W1 R3 W2

R1 ─────┐
R2 ──┐  ├─→ W1 → R3 → W2
     └──┘
```

read-only 不一定相互安全，例如读取动态共享状态。第一版由工具声明保守分类，不根据名字自动判断。

后续可以引入 `resources(input): Access[]`，但要同时处理读写冲突、权限输入变化和死锁；MVP 不实现资源锁图。

## 7. 预处理与并行授权

默认按模型顺序预检授权，避免多个弹窗乱序；执行可以在授权后并行。

为简化用户取消语义，第一版可以先完成本窗口全部授权再并行派发。用户取消时，尚未派发的调用一律 not_started。

分类依赖最终参数时，必须在调度前完成 prepare。不能先依据旧输入分批，再让 middleware 改变目标资源。

## 8. 超时

超时分为：

1. 等待授权超时。
2. 排队等待超时。
3. 工具实际执行超时。
4. 整体 Run deadline。

ToolContext 接收组合 signal。超时后：

- 有 terminate 能力的 Worker：terminate，并依据工具副作用模型结算。
- 合作取消工具：等待有限 grace period。
- 非合作工具：切断结果通道，标记 unknown，不假装已停止。

Promise.race 只停止等待，不终止底层操作。API 和文档必须明确这一点。

## 9. 结果边界

工具结果分为：

- content：有限的模型可见内容。
- data：结构化 UI 数据。
- artifacts：大输出。
- error：结构化业务错误。
- effectReceipt：已知副作用记录。

默认 content 上限 32,000 字符，单条 progress 2,000 字符，progress 每秒限频。大小检查也需要字节维度，避免 Unicode 字符造成误估。

截断必须附带 metadata：

```ts
{ truncated: true, originalBytes, artifactRef }
```

不能直接对 JSON 字符串切半再当作有效 JSON。大结果应存 artifact，并返回摘要与受控分页读取接口。

## 10. 后处理扩展

区分：

- `renderResult`：纯结果转换，不改变执行事实。
- `observeTool`：诊断观察，失败不能把已成功工具变成“未执行”。
- `policyAfterTool`：决定是否继续，但不覆盖 receipt 和原始 outcome。

后处理失败时保留真实执行结果，再附 extension 错误。否则恢复时可能重新执行已经成功的副作用。

## 11. 关闭与迟到结果

每个 Invocation 有 generation / terminal guard：

- 首个权威结算写入后，重复结算被幂等拒绝或返回原值。
- 迟到 progress 被丢弃。
- 迟到成功结果只能作为 reconciliation 事件附加，不能直接改写已落盘历史。
- reconciliation 是否改变后续上下文需显式提交，不静默更新。

基础版恢复可先仅显示 unknown，待宿主手动核查，再增加自动 reconciliation。

## 12. 能力来源与恢复

工具调用保存 ToolOrigin：

- host：宿主工具实现版本。
- skill：skillId、snapshotId、脚本 hash、执行器版本。
- mcp：serverId、原名、安全模型名、generation、schemaHash。

跨宿主恢复重新绑定来源。找不到同一 Skill 内容或 MCP 工具发生变化时，标记能力变化并重新规划，不使用同名工具冒充旧实现。
