# 10：策略、扩展与资源 Scope

## 1. 扩展原则

第一版使用构造时注入的少量静态接口，不实现动态插件市场。

Skills 和 MCP 是首版正式子系统，使用这些稳定扩展接口接入；“静态扩展优先”不表示延后 Skills/MCP。远端目录变化通过受管能力快照进入下一 Step，不等同任意插件代码热加载。

扩展分为三类：

1. 决策策略：决定是否继续、允许什么、使用多少预算。
2. 转换 middleware：在明确边界修改请求或参数。
3. 观察器：接收事件，不改变权威执行事实。

避免一个通用 Hook 同时拥有读写历史、改模型、改参数、授权和吞异常能力。

## 2. Resolve 配置

Run 开始前：

```ts
const resolved = resolveConfig(userConfig, modelCapabilities);
```

校验：

- 次数是有限非负/正整数，依据字段决定。
- 超时、预算、大小不为 NaN、负值或 Infinity。
- maxParallelTools 至少 1。
- 输出预留小于 contextWindow。
- 重试最大延迟不超过产品上限。

默认值集中处理，不在深层执行函数中分散 `?? default`。

ResolvedConfig 在 Run 内不可变。更新 Session 配置影响下一 Run；模型切换等扩展功能可在下一 Step 边界明确提交，第一版可只允许 idle 修改。

## 3. StopPolicy

```ts
interface StopPolicy {
  beforeStep(ctx: PolicyContext): Promise<StopDecision>;
  beforeTool(ctx: ToolPolicyContext): Promise<StopDecision>;
  afterStep(ctx: PolicyContext): Promise<StopDecision>;
}

type StopDecision =
  | { action: "continue" }
  | { action: "stop"; status: "stopped"; reason: StopReason };
```

默认策略组合采用“任一限制停止”规则。自定义策略不能放宽强制宿主限制，只能加严。

技能声明、MCP annotations、server 端 elicitation 都不能放宽宿主限制。MCP sampling 首版禁用，避免形成没有计入预算的嵌套模型循环。

检查 absolute deadline、逻辑 Step、工具数量、费用、辅助调用、重复失败。

可增加 stall guard：连续相同工具错误、重复相同代码 revision、无新信息的模型循环达到上限时终止。该机制是产品策略，不能作为任意任务成功判断。

## 4. Budget

BudgetTracker 接收所有 attempt usage：

自动压缩请求 purpose=compaction，使用同一 Run 总 Attempt、费用和 deadline；maxAuxiliaryCalls 限制其次数，不能在 Session 私有循环中绕过。具体顺序见 [23](23-auto-context.md)。

```ts
interface BudgetSnapshot {
  knownCostUsd: number;
  estimatedCostUsd: number;
  unknownAttempts: number;
  mainCalls: number;
  auxiliaryCalls: number;
  toolCalls: number;
}
```

准入考虑：

- 已知消耗。
- 下一次请求保守估算。
- 未知用量风险。
- 已批准并行任务的预留。

预留是本地调度约束，不是 Provider 账单承诺。完成后释放预留并记实际或估算；失败无用量不能直接释放成“免费”。

## 5. 扩展点

| 扩展点 | 时机 | 可修改 | 失败策略 |
| --- | --- | --- | --- |
| context contributor | 构建请求前 | 具名数据贡献 | required 失败则停止；optional 可记录后跳过 |
| prepareRequest | Step 快照前 | 规范请求的允许字段 | 停止当前 Run |
| prepareTool | 参数最终校验前 | 参数 | 工具输入错误 |
| authorizeTool | 参数冻结后 | allow/deny/wait | 默认拒绝，不继续执行 |
| afterToolPolicy | 真实结果已记录后 | 是否继续 | 保留结果并停止 |
| observer | 临时观察后 | 无 | 隔离、记录、可注销 |

禁止 middleware 直接调用 JournalWriter 或修改 mutable messages。需要额外上下文通过返回值形成 context.updated。

## 6. 顺序与快照

扩展按显式数组顺序执行：

```ts
extensions: [baseContext, projectContext, productPolicy]
```

不依赖对象遍历、模块导入顺序或全局 Map。

prepareRequest 返回值后再整体校验；冻结前可以修改，冻结后扩展只读。重试不重复运行可改变请求的 middleware。

## 7. 结果观察失败

一个 UI observer 抛错：

- 不取消 Run。
- 不修改工具结果。
- 记录脱敏诊断。
- 连续失败可注销该 observer。

一个 durable sink 抛错：

- 阻止新派发。
- 取消活动工作。
- durability uncertain。

两种错误语义不能混在同一个 subscribe 回调里。

## 8. RunScope

```ts
interface RunScope {
  readonly signal: AbortSignal;
  addFinalizer(name: string, dispose: () => Promise<void> | void): void;
  fork<T>(name: string, operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
  cancel(reason: unknown): void;
  close(options: { graceMs: number }): Promise<CleanupReport>;
}
```

要求：

- finalizer 后注册先执行。
- close 幂等。
- 关闭后拒绝添加新任务。
- 收集全部清理失败，不让第一个异常跳过其余清理。
- 任务注册与任务启动必须无丢失窗口。
- 子任务使用组合 signal。
- 非合作任务超过 grace 标记 unresolved。

RunScope 的“fork”是受管理异步任务，不是多 Agent。

Skill JS Worker / Node 脚本进程属于 RunScope；MCP 连接与 stdio server 属于 SessionScope。共享 Host 的数据库归 HostScope。释放顺序不能让 Run 清理先关闭其他 Session 仍在使用的资源。

## 9. 信号

组合 caller、Session close、Run cancel、deadline 信号。兼容实现需清理 event listeners。

不要覆盖传入的 AbortController。公共 API 接受 AbortSignal，不把内部 Controller 暴露为可替换状态。

SDKError 的 cancelled 与 AbortSignal.reason 分开：reason 可以包含任意对象，不直接序列化进日志。

## 10. 错误等级

| 等级 | 示例 | 行为 |
| --- | --- | --- |
| 调用前错误 | Schema、配置、busy | 抛 typed error，不创建 Run |
| 可反馈工具错误 | 文件不存在、参数冲突 | 提交工具失败，允许模型修复 |
| 模型请求错误 | 限流、断流 | attempt 策略决定 |
| 控制错误 | 用户取消、预算 | 结构化终止 |
| 基础设施错误 | Store、失去所有权 | fail closed，要求恢复 |
| SDK 内部错误 | reducer 非法转换 | 保留诊断，停止并恢复 |

“recoverable” 不只用一个布尔值描述。重试模型、重试工具、恢复 Session 是三个不同决策。

## 11. 扩展卸载

第一版不支持 Run 中途热卸载影响当前 Step 的工具。

Session idle 时更新工具集合：

- 等待无活动 invocation。
- dispose 旧扩展资源。
- 安装新集合。
- 提交工具配置变更。
- 下一 Step 捕获新版本。

未来若引入动态插件，必须先定义 lease 与依赖卸载顺序，不能简单删除注册表项。
