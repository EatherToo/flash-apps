# 09：上下文构建、裁剪与压缩

> 本轮自动压缩的具体 API、默认值、Soft/Hard 预算与失败语义以 [23：自动 token 压力驱动](23-auto-context.md) 为准；不能继续仅提供 idle 手动压缩。

## 1. 三份数据

必须分清：

1. 原始事件：完整执行事实。
2. 模型上下文：下一次请求实际可见的消息。
3. UI 投影：聊天、进度、工具卡片和错误。

三者不是同一个 messages 数组。临时 token 不自动进入模型历史，历史压缩不删除执行事实，UI-only 事件不自动发送模型。

## 2. 构建管线

```text
Journal + 当前分支
→ 选择已提交消息
→ 应用压缩和上下文替换边界
→ 保留完整工具组
→ 加载具名指令与显式外部上下文
→ 确定性裁剪
→ token 与字节预算检查
→ Adapter 协议转换
→ 固定请求快照
```

这吸收 pi 的 transformContext / convertToLlm 分层，并加入 DSH 的可重建输入记录。

## 3. 上下文来源

```ts
interface ContextContribution {
  sourceId: string;
  version: string;
  priority: "required" | "normal" | "optional";
  trust: "instruction" | "user" | "external";
  content: string | ArtifactRef;
}
```

来源示例：

- 平台固定系统指令。
- 当前应用 SDK 规范。
- 用户本次需求。
- 当前项目文件清单。
- 用户主动附加的样例数据。
- 工具输出。
- 已激活 Skill 的固定正文与按需读取资源。
- MCP tools Schema、已读取 resources 与显式接纳 prompts。

source/version 相同时不重复注入。变化时通过 context.updated 提交。动态读取当前日期等也要形成该请求可重建的上下文贡献，不在每次重放时重新读取系统时间。

Skills 渐进加载：先索引，再 load_skill 记录快照，再在下一 Step 注入一次正文。MCP prompt/resource 是带来源的数据材料，不转换为更高优先级 system 指令。

## 4. 指令与数据

系统指令只有可信宿主创建。

项目代码、导入文件、网页内容、工具结果一律作为数据，不因包含 `<system-reminder>` 或类似标记提升信任级别。

分隔符用于可读性，不能作为安全边界。真正的权限由工具 executor 与宿主能力代理保证。

## 5. 请求重建范围

为了可重建请求，Step 快照包含：

- 模型路由与控制参数。
- messages 的 ID、有序引用和上下文修订。
- 工具声明顺序与版本。
- 指令 section 的内容版本。
- 转换器与 Adapter 版本。
- artifact 的稳定引用及展开决策。
- 规范请求 fingerprint。
- 激活 Skill 的 snapshot/hash 与 MCP catalog/generation。

这保证重建规范请求，不承诺未来 Provider 的 wire 序列化完全不变，也不承诺再次请求得到相同模型输出。

若要精确诊断 wire 变化，可选择本地保存脱敏 wire manifest；不能默认保存认证头。

## 6. 预算

```text
输入预算 =
模型 contextWindow
- 预留输出 tokens
- 安全余量
```

估算至少包含：

- 系统指令。
- 消息文本与工具参数。
- 工具 Schema。
- 媒体的 Provider 估算。
- Provider 序列化开销。

估算器可以使用 tokenizer、字符近似或 Provider meter，必须标明来源与误差。字节上限与 token 上限同时执行。

模型元数据缺失时要求宿主配置保守预算，不用一个固定“全模型上下文长度”。

## 7. 确定性裁剪

优先顺序：

1. 保留当前 Run 用户需求与已接纳 steering。
2. 保留不可丢失的平台约束。
3. 保留最近完整工具组与活动任务相关结果。
4. 大工具结果替换为已存 artifact 的摘要。
5. 删除可再生的重复目录清单等贡献。
6. 对更旧完整组执行摘要压缩。

不能按最后 N 条消息机械切割。

完整工具组：

```text
assistant（含调用 A/B）
tool result A
tool result B
```

调用与结果必须成组保留或由明确恢复结果补齐。不要通过删除调用让模型不知道副作用历史。

## 8. 压缩计划

```ts
interface CompactionPlan {
  contextRevision: number;
  summarizedMessageIds: MessageId[];
  firstKeptMessageId?: MessageId;
  protectedMessageIds: MessageId[];
  targetTokens: number;
  reason: "pressure" | "manual";
}
```

先生成计划，再调用摘要模型。摘要调用 purpose=compaction，参与总时间、费用和辅助调用限制。

计划期间新消息或上下文变化导致 revision 不一致时，不能提交旧摘要覆盖新状态；重新规划或放弃本次压缩。

## 9. 摘要结构

建议结构化摘要：

```ts
interface ContextSummary {
  userGoal: string;
  acceptedConstraints: string[];
  decisions: string[];
  completedWork: string[];
  pendingWork: string[];
  unresolvedEffects: string[];
  artifactRefs: ArtifactRef[];
  fileRevision?: string;
}
```

摘要不得宣称 unknown 操作已成功。项目最新代码以 Workspace 为准，不依赖摘要中复制的旧代码。

摘要需保留当前 Skill 版本与 MCP 未解决副作用引用。Skill 正文、MCP Schema 与 artifact 可从固定快照重新投影，不必全部复制进自然语言摘要。

摘要本身要 runtime 校验、限制大小，并可附可读文本投影。

## 10. 提交与恢复

context.compacted 包含：

- 原上下文 revision。
- 被摘要消息 ID 列表或稳定范围。
- 保留起点。
- 摘要内容与生成模型。
- 指令 baseline。
- usage / attempt 引用。

原始事件不删除。重放时应用同一边界得到同一模型上下文，不重新发摘要请求。

首次实现可以使用线性消息 ID 列表；分支树延后，但不要用纯数组位置作为持久边界。

## 11. 失败策略

摘要超时、无效、预算不足：

- 保留原上下文。
- 不记录成功压缩。
- 可先采用不丢失核心约束的确定性裁剪。
- 仍无法满足限制则返回 context_limit。
- 不静默用“之前已压缩”一句话替代关键历史。

收到 Provider context_overflow 后，可进行一次明确压缩恢复；若仍失败，停止。与普通网络重试分开计数，防止反复循环。

本次实现优先交付请求前的 token 压力驱动和 usage 校正。Provider overflow 响应的专门重试只有可靠识别错误且满足同一预算时才可增加，不根据普通 HTTP 400 盲目再次请求。

## 12. 提示缓存

借鉴 DSH 的增量指令与 OpenCode/pi 的稳定工具顺序：

- 工具声明顺序稳定。
- 不每步插入变化的随机 metadata 到系统指令开头。
- 未变化 section 不重复注入。
- 是否支持 in-history 系统更新由 Adapter 声明。
- 对不支持的 Provider 重新构造 top-level system，记录转换版本。

优先保证语义正确与可重建，再优化缓存命中。不能为了缓存让过期约束继续生效。
