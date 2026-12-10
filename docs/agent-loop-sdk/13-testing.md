# 13：测试、故障注入与验收

## 1. 测试目标

验证协议和生命周期不变量，避免只测试每个函数“正常返回”。

测试层级：

| 层级 | 运行环境 | 重点 |
| --- | --- | --- |
| 单元 | Node / 浏览器兼容 runner | reducer、转换、估算、调度决策 |
| 核心集成 | 内存宿主 | Loop、取消、重试、工具与事件 |
| Adapter fixture | 假 fetch / 流录制 | SSE、finish、usage、错误 |
| 浏览器集成 | 真实 Chromium / Firefox / WebKit | IndexedDB、Worker、Web Locks |
| Node 宿主集成 | Node 24/macOS/Linux/Windows | SQLite、文件、进程、stdio |
| Skills / MCP contract | 双端 Host + fixture server | 渐进加载、目录、鉴权、恢复 |
| 产品 E2E | 浏览器 | 生成、预览、保存、恢复与隔离 |

真实模型不参与确定性正确性测试。少量人工 smoke 验证 Provider 兼容性，不能替代夹具。

## 2. 测试宿主

```ts
const env = createTestRuntime({
  model: scriptedModel([
    { text: "读取代码", calls: [readCall] },
    { text: "完成", finish: "stop" }
  ]),
  journal: memoryJournal(),
  clock: fakeClock(),
  tools: [controlledReadTool()]
});
```

测试能力：

- 控制每个 chunk 的到达。
- 在任意 await 点暂停。
- 注入网络和 Store 错误。
- 记录外部副作用次数。
- 模拟时间流逝而不真实 sleep。
- 终止 Host，再从同一 Journal 重新打开。

## 3. 必测不变量

| 编号 | 场景 | 断言 |
| --- | --- | --- |
| T01 | 两个模型 Step | usage 累加，contextTokens 只取最近值 |
| T02 | 输入缓存与推理 tokens | 不重复计费，保留包含关系 |
| T03 | 部分输出后重试 | 成功消息不含失败 attempt 内容 |
| T04 | 无效 JSON 参数 | 工具调用次数为 0，返回输入错误 |
| T05 | 有效 JSON + length | 工具调用次数为 0 |
| T06 | EOF 无 finish | 不提交正常 assistant，不执行工具 |
| T07 | SSE error | 明确失败，不被吞掉 |
| T08 | 取消重试等待 | 立即停止，无后续请求，无残留 timer |
| T09 | 取消授权等待 | 请求结算，close 不挂起 |
| T10 | 工具成功后观察器异常 | 工具成功事实不改变 |
| T11 | started 后崩溃 | 恢复 unknown，不自动重跑 |
| T12 | started 前提交失败 | 工具未执行 |
| T13 | 结果提交失败 | 不执行下一 Step，durability uncertain |
| T14 | 最后一个模型 Step 调工具 | 工具按预算完成，reason=step_limit |
| T15 | 两个 Session Hook | 无跨会话触发 |
| T16 | 参数被 prepare 修改 | 验证和授权使用最终参数 |
| T17 | 并发工具一快一慢 | 快工具进度实时出现，模型结果仍有序 |
| T18 | exclusive 屏障 | 不与前后工具重叠 |
| T19 | 慢 UI 消费者 | 内存有界，不阻塞关键提交 |
| T20 | UI break 迭代 | 只取消观察，不取消 Run |
| T21 | 压缩后重开 | 模型上下文投影一致 |
| T22 | close 调用多次 | 同一关闭过程，无重复副作用 |
| T23 | 新输入在 settling 到达 | 不丢失，不双启动 |
| T24 | 旧 epoch 写入 | 被拒绝，不污染新 Session |
| T25 | 相同 commandId 重发 | 返回原 receipt，不重复事件 |
| T26 | 相同 operationId 写文件 | 只发生一次可见修改 |
| T27 | worker terminate | 下次打开生成 interrupted 修复计划 |
| T28 | 配置负值/NaN/Infinity | 运行前拒绝 |

## 4. Crash Matrix

在以下位置模拟退出：

```text
输入入队后
Run claim 后
Step 快照后
Attempt started 后
部分文本后
Attempt 成功、消息提交后
Tool prepared 后
Tool started 后、派发前
工具副作用后、结果提交前
Tool settled 后
Run 资源清理后
Run settled 提交后、result 返回前
```

每个点恢复后检查：

- 队列是否重复接纳。
- 消息是否丢失或重复。
- 工具副作用是否误重跑。
- usage 是否标明完整性。
- 是否保留可解释的终止原因。

工具副作用后、结果前是最重要的故障窗口，必须用可查询 receipt 的工具和不可查询外部工具分别测试。

## 5. Reducer 性质测试

使用 property-based testing：

- 相同事件序列两次投影相同。
- sequence 不连续时拒绝。
- 已终结 invocation 不被普通事件重新置 running。
- command 幂等不改变事件数量。
- checkpoint + 后缀等价于从头重放。
- 累计已知成本不因新的 attempt 下降。
- 任意合法事件前缀都能产生有效 snapshot 或明确不完整状态。

不能随机制造无意义事件后要求系统“容错一切”；生成器应覆盖合法状态机路径与指定非法转换。

## 6. Provider 录制

夹具保存：

- 脱敏 HTTP status 与允许头。
- 原始 SSE body 分片。
- 预期规范事件与 assembled response。
- 供应商协议版本。

将相同 body 随机按字节切分重复解析，结果应一致。

录制不包含 Key、认证头、用户敏感文件和可复用签名 token。

## 7. 浏览器测试

优先 Chromium，持续覆盖 WebKit 和 Firefox 的核心能力差异：

- IDB transaction complete 与 abort。
- Web Locks 竞争和页面退出。
- Dedicated Worker 取消、端口关闭。
- storage quota 与不可用降级。
- 多标签页观察同步。
- PWA reload 与离线恢复。

不能用 fake IndexedDB 代替所有真实事务测试。

## 8. 产品验收脚本

场景 A：CSV 工具

1. 聊天描述去重规则。
2. Agent 写入固定 HTML/CSS/JS。
3. 静态验证与隔离预览。
4. 使用样例文件验证结果。
5. 保存版本并由用户设为稳定。
6. 退出会话后换文件再次运行，无模型调用。

场景 B：中断修改

1. 生成 V1。
2. 修改过程中关闭 Host Worker。
3. 重开后看到 interrupted。
4. 稳定版本 V1 可用。
5. 草稿写入依据 operation receipt 恢复，不重复应用。
6. 用户继续创建新 Run。

场景 C：预算和拒绝

1. 限制为两个模型 Step。
2. 最后一步工具执行后显示 step_limit。
3. 拒绝一次工具授权。
4. 模型不能重复无限弹授权。
5. 取消后 queued 输入保留且暂停。

## 9. 性能验收

性能阈值应在目标设备建立基线，第一版先固定可验证的上限：

- 观察队列不超过配置，慢订阅不会线性堆积。
- 空闲不持续 16ms/50ms 轮询。
- 大量 token 不重复保存全量 partial。
- 并发不超过 maxParallelTools。
- Session 关闭后活跃 timer、reader、port 和任务清零或明确标记 unresolved。
- 长历史使用 checkpoint 后恢复时间有界；记录基线而不预设虚假的绝对毫秒保证。

## 10. CI

```text
typecheck
→ lint / 依赖边界
→ unit 与核心集成
→ Adapter 夹具
→ 浏览器 bundle smoke
→ 浏览器持久化与 Worker 测试
→ 少量产品 E2E
```

每个 PR 运行变更相关测试；协议、事件与恢复模块变更运行完整 crash matrix。发布前验证当前格式、非法版本拒绝和恢复行为；未上线阶段不维护历史迁移或旧格式夹具。

## 11. 首版扩展验收

本文件的 T01–T28 是共享核心测试，不是本版全部范围。还必须执行 [22：双运行时验收矩阵](22-conformance.md) 的 S01–S12 与 M01–M20，以及 Node 文件/进程和两端联合 E2E。

CI 增加 Node ESM 示例、SQLite driver 缺失降级、MCP stdio 进程树、HTTP fixture、Skill 原始快照恢复。browser 构建检查包含 `/skills` 与 `/mcp`，不能只验证空 Core bundle。
