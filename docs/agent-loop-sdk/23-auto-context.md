# 23：自动 token 压力驱动的上下文压缩

> 修订日期：2026-12-08
> 本次变更为必须实现的 SDK 能力，适用于 Browser、Node 和独立 Loop。
> 图片消息的实现继续进行；自动压缩不得把图片 Base64 当作文字发送给摘要模型。

## 1. 行为目标

每次主模型请求之前，基于实际即将发送的上下文估算输入 tokens。接近模型输入预算时自动摘要可压缩历史，再重新评估；主请求必须使用压缩后、已提交的上下文。

检查范围包含：

- 平台系统指令、已加载 Skills、MCP 上下文贡献。
- 工具名称、说明、JSON Schema。
- 用户/助手消息、工具参数和结果、模型原生状态。
- 图片的模型 token 估算。
- 消息与 Provider 格式的预留开销。

不使用 transcript 大小、消息条数或 Base64 字符数代替图片 token 压力。

## 2. 启用与模型窗口

拟议正式 API：

```ts
interface AutoContextOptions {
  enabled?: boolean;                  // 已知窗口时默认 true
  contextWindowTokens?: number;       // 优先于 Adapter 提供的元数据
  safetyMarginTokens?: number;
  triggerRatio?: number;              // 默认 0.85
  targetRatio?: number;               // 默认 0.60，必须低于 triggerRatio
  keepRecentGroups?: number;          // 默认 4，完整组
  summaryMaxOutputTokens?: number;    // 默认 1024
  maxCompactionsPerRun?: number;      // 默认 2
  imageTokens?: number;               // 未提供精确估算器时，默认每张 8192
  estimateTokens?: TokenEstimator;
}

interface ModelAdapter {
  contextWindowTokens?: number;
  // 其余接口不变
}

interface SessionOptions {
  context?: AutoContextOptions | false;
}
```

规则：

1. Session/Loop 显式提供窗口，或 Adapter 提供可信窗口元数据时启用自动模式。
2. 不猜测所有模型都是固定的 128K/256K。
3. 显式请求启用但没有窗口时，构造阶段报错。
4. 未配置窗口的旧用法保持兼容，手动 compact 继续可用。
5. `context: false` 禁用自动摘要；若 Adapter 有窗口，仍执行硬输入预算检查。
6. 窗口、保留量、比例、估算器结果必须是有效有限数值；不能用 NaN/Infinity 绕过限制。

## 3. 预算公式

```text
hardInputBudget =
  contextWindowTokens - primaryMaxOutputTokens - safetyMarginTokens

triggerTokens = floor(hardInputBudget × triggerRatio)
targetTokens  = floor(hardInputBudget × targetRatio)
```

窗口包含输入与输出，因此不能把 maxOutputTokens 再当成可用输入。

默认 safetyMargin 为窗口 5% 向上取整，最大 1024；调用方可显式配置，包括测试使用的 0。解析后 hardInputBudget 必须大于零。

target 是降低下一轮再次触发的目标，不是模型的真实最大容量。soft trigger 与 hard budget 的区别见第 8 节。

## 4. TokenEstimator

```ts
interface TokenEstimate {
  inputTokens: number;
  source: "heuristic" | "custom" | "provider-adjusted";
}

type TokenEstimator = (request: ModelRequest) => number;
```

默认启发式：

- 文本、工具声明、参数和 native 数据按 UTF-8 字节估算，预留 framing 开销。
- 图片 Base64 数据和图片 URL 字符串不按普通文本计 token。
- 每张图片使用 imageTokens 估算，默认保守值 8192；图片数量限制仍独立执行。
- 无法推断所有 Provider 的图像切片/分辨率计费，不承诺精确 token 数。

调用方可注入适合特定模型的 tokenizer / image estimator。自定义函数接收完整规范请求，不能只传最后一条消息。

估算器不发网络请求，不修改请求，不读取真实密钥。返回负数、小数、NaN/Infinity 或抛错时终止请求，不能退化成零。

## 5. Provider usage 校正

只用最近相关请求的输入上下文信息，不使用累计计费 tokens。

- OpenAI：contextTokens 标准化为 prompt_tokens。
- Anthropic：contextTokens 标准化为 input_tokens + cache_read_input_tokens + cache_creation_input_tokens，避免把缓存命中误认为输入变短。
- 自定义 Adapter 可明确提供 contextTokens；未提供时只使用本地估算，不假设各 Provider 的 inputTokens 都具有相同语义。
- 当前上下文 generation 内，若真实输入超过估算，可向上调整估算比例。
- 成功压缩后重置旧历史的校正，避免被删除历史的 token 用量再次作用于新摘要。

usage 是校正依据，不能等主请求因溢出失败后才开始检查。第一轮仍依靠估算与安全余量。

## 6. 正确的触发边界

```text
接纳本 Step 的用户输入/steering
→ 捕获 Skills / MCP / 工具快照
→ 构造候选规范请求
→ 估算 token 压力
→ 必要时运行受限摘要
→ 提交 context.compacted
→ 使用同一能力快照重建并复测请求
→ 提交 step.started
→ 主模型请求
```

不能在工具执行中、工具结果尚未配对时压缩。不能先提交超大 step.started 再尝试缩小。

摘要期间到达的 steering 保持排队，在下一安全边界接纳；不修改在途摘要请求和当前已捕获的工具快照。

## 7. 保护内容与压缩计划

必须保留：

- 平台指令、当前 Skills 正文与 MCP/工具 Schema：它们属于本 Step 固定贡献，不进入历史替换。
- 当前 Run 已接纳的原始用户消息与 steering，包括图片。
- 最近 keepRecentGroups 个完整历史组。
- system 角色历史。
- unresolved 工具状态；已有未知副作用则停止正常执行，先处理恢复。

独立 Loop 的历史消息可能没有 ID，此时至少保护最新 user 消息所在的完整组；调用方可补充 protectedMessageIds。AgentSession 提供当前 Run 全部已接纳用户消息的 ID，不能只保护最后一条 steering。

不能用“保留当前 Run 起点之后全部消息”代替保护：那样长工具循环永远无法压缩。计划允许摘要较旧的助手/工具组，同时原样保留被保护的用户消息。

原顺序的完整组为最小单位：

```text
assistant(tool A, tool B) + result A + result B
```

计划记录：

- sourceContextRevision，只在消息/上下文投影变化时递增。
- summarizedMessageIds、retainedMessageIds、protectedMessageIds。
- 摘要插入位置和 keepRecentGroups。
- beforeEstimate、triggerTokens、targetTokens。

保留组的相对顺序不变；摘要放在第一处被替换历史的位置。摘要是明确标注的历史材料，不是新的系统权限。

## 8. 可行性预检与迟滞

在支付摘要请求前，检查：

1. 是否存在可摘要的完整历史组。
2. 固定贡献 + 保护历史 + 最近组的最小可发送输入是否已有足够空间。
3. 摘要请求自己的输入、输出预留、图片限制和字节限制是否满足。
4. Run 时间、总 Attempt、辅助请求和金额预算是否允许。

决策：

| 情况 | 行为 |
| --- | --- |
| 未达到 trigger | 直接发送主请求 |
| 达到 trigger，存在可行计划 | 自动摘要，复测 |
| 无可压缩内容，但输入仍在 hard budget 内 | 记录 skipped，允许主请求 |
| 固定/保护内容本身超过 hard budget | context_limit，不调用摘要和主模型 |
| 计划无法为有效摘要留出空间，但原输入仍能放入 | 记录 skipped，不反复请求无效摘要 |
| 摘要后显著缩小且降到 trigger 以下 | 提交并继续 |
| 摘要后没有缩小或仍过高 | 不提交替换，context_limit |

目标尽量降到 target；不能为追求 target 删除必须保护的内容。每 Step 最多一次摘要，单 Run 还有 maxCompactionsPerRun 和 maxAuxiliaryCalls 上限，避免递归压缩。

前后缩减比较必须使用同一 estimator 和同一校正比例，不能靠重置 usage 校正伪造“变短”。只有替换事务成功后，才重置后续 generation 的历史校正。

当辅助额度用尽：原请求在 hard budget 内可以继续；超出则 context_limit。不能因达到 soft trigger 就无限调用辅助模型。

## 9. 摘要请求与图片

摘要输入把原角色/工具记录标为历史材料，不让历史工具调用成为本次可执行工具。摘要请求 tools 为空。

- 原文本以 role/来源标签作为数据发送。
- 原图片使用原生 image block，保留 MIME、内容和顺序。
- 不把 Base64、data URL 或 JSON 图片对象放进摘要文字。
- 不将 private native reasoning 数据无差别复制到用户摘要文字。
- 当前 Run 受保护图片不进入替换范围，原图继续保留。

若模型不支持视觉，则不能静默丢掉需要摘要的图片。返回明确错误；可由宿主选择具备视觉能力的 Adapter。

输出必须为完整、非空的文本 stop，不允许 tool calls、length 或 filtered 响应作为成功摘要。

单次摘要输入自身超出预算时停止。本轮不实现隐式截断或无界 map/reduce；这是可解释的失败，不是假装成功。

## 10. 费用与循环限制

Limits 增加：

```ts
maxAuxiliaryCalls: number; // 默认 2，可为 0
```

计数规则：

- 主模型逻辑 Step 消耗 maxModelCalls。
- 摘要消耗 maxAuxiliaryCalls。
- 每次摘要 Attempt 仍消耗 maxTotalAttempts。
- 摘要默认只有一次 Attempt，不通过网络重试放大预算。
- usage.purpose="compaction"，纳入当前 RunResult 与 Session 账本。
- 规范 ModelRequest 可携带 purpose=main/compaction/auxiliary，供估算、测试和宿主观测；Provider 不把这个 SDK 元数据作为未知 API 参数发送。
- USD 预算包含摘要；摘要已耗尽或无法确认费用时，不再发主请求。
- Run deadline 和取消信号覆盖估算、摘要与提交。

如果 usage 结算写入失败，当前 RunResult 保留进程内已获得的用量并标记 durability=uncertain；重放只有 started 的 Attempt 则投影为 unknown，不伪装为零费用。

独立 Loop 与 AgentSession 使用同一辅助请求计数，不能把摘要放在 Session 私有调用中绕过 Core 限制。

## 11. 持久化与并发

候选摘要生成后：

1. 检查 sourceContextRevision 仍一致。
2. 校验候选上下文、工具配对和后估算。
3. 同一事务提交 context.compacted 及其完整投影数据。
4. reducer 更新 model context，递增 contextRevision。
5. 之后才提交主 Step 的请求快照。

Attempt/usage/队列事件不改变 contextRevision。这样不会因为摘要自身写 usage 而误判并发冲突。

Skills/MCP 的本 Step 贡献已冻结；摘要期间的新能力变更在下一 Step 生效，不把它混入本次后估算。真实历史消息和上下文替换才会使本次 sourceContextRevision 失效。

若发生真实上下文变化，不覆盖新状态，停止并说明原因；本轮不无限重算和重付摘要费用。

原始事件不删除。重开 Session 重放摘要替换，不能重新请求模型生成同一摘要。

## 12. 事件与错误

```text
context.pressure
  估算来源、inputTokens、hard/trigger/target、step、generation
context.compaction.started
  reason、保护边界、源 revision、计划摘要
attempt.started / settled
  purpose=compaction，实际 usage/费用
context.compacted
  新投影、摘要、源 IDs、前后估算、revision、reason=token_pressure/manual
context.compaction.skipped
  no_history / protected_or_fixed / auxiliary_limit / no_room
context.compaction.failed
  无效输出、超时、无缩减、上下文变化等原因
```

日志不复制图片内容和完整请求，只有必要引用与数值；原图仍在已提交消息中。

优先级：存储错误 → storage_error；用户取消 → cancelled；Run deadline → time_limit；费用不确定 → budget_unverifiable；总 Attempt 耗尽 → attempt_limit；压缩无法解决窗口 → context_limit。

实现上必须区分 Provider/摘要失败与 commit sink 失败。不能把写入失败捕获为普通压缩失败后继续工作，也不能将其伪装为有效的 context_limit 结束。

摘要失败保留旧上下文并停止当前 Run。不能记录失败摘要为成功，也不能继续发送超出硬预算的主请求。

## 13. 手动 compact 的兼容

继续保留 idle 时的 `session.compact()`：

- 使用共享的完整组与多模态摘要构建器。
- 不再用历史 JSON/Base64 字符数判断图片 token。
- 已知模型窗口时使用同一估算和摘要请求预算。
- 自动模式不能直接调用仅允许 idle 的公开 compact，以免重入或死锁。

## 14. 必测场景

1. 窗口/比例配置错误在 Run 前拒绝。
2. 低压力不生成辅助请求。
3. 系统/Skills/MCP Schema 计入输入。
4. 新 Run 之前的历史自动压缩。
5. 同一长工具 Run 中保护原始目标，但压缩旧工具组。
6. 用户最新输入/steering/图片原样保留。
7. 图片 Base64 大小不被作为文本 token 数。
8. 图片历史通过原生视觉块送摘要。
9. 固定上下文本身超限不浪费摘要请求。
10. 无效/截断摘要不替换历史。
11. 摘要后无缩减不进入循环。
12. 摘要 usage、USD、辅助和总 Attempt 均记入限制。
13. 取消摘要时无主请求、无假成功。
14. 使用 Provider contextTokens 校正下一 Step。
15. 提交 usage 不造成假的 revision 冲突，真实消息变化必须拒绝覆盖。
16. SQLite/IndexedDB/Worker 使用同一协议，恢复不再次摘要。
