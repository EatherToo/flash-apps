# 17：关键执行时序与故障案例

本文件用于接口评审和实现验收。每个场景都明确已提交事实、临时输出和后续决策。

## 1. 正常两步工具调用

```mermaid
sequenceDiagram
    participant U as UI
    participant S as Session
    participant J as Journal
    participant M as Model
    participant T as Tool
    U->>S: start(input)
    S->>J: Run + input claim
    J-->>S: committed
    S-->>U: RunHandle
    S->>J: Step snapshot + Attempt start
    S->>M: stream
    M-->>S: text/tool deltas
    S-->>U: 临时观察
    M-->>S: finish + usage
    S->>J: Attempt success + assistant + proposed call
    S->>J: prepared + started
    S->>T: execute(finalInput)
    T-->>S: result + receipt
    S->>J: tool settled + step settled
    S->>J: 下一 Step snapshot + Attempt start
    S->>M: 包含有序工具结果的请求
    M-->>S: stop
    S->>J: message + step settled
    S->>S: 清理 RunScope
    S->>J: run settled
    S-->>U: result
```

验收：

- 工具执行前 assistant 和 started 已提交。
- 第二次请求只包含 committed 内容。
- result 到达时清理完成。

## 2. 部分输出后重试

```text
Step S1
  A1 started（提交）
  A1 partial “开始生成”（临时）
  网络失败
  A1 failed / usage partial（提交）
  默认：停止并报告

若宿主显式允许 partial retry：
  retry scheduled（临时）
  A2 started（提交）
  A2 partial “已创建”（临时）
  A2 success + assistant M2（提交）
```

M2 不包含 A1 文本。A1 的费用保留已知值与 unknown 标记。工具只从 A2 的完整成功回复产生。

## 3. 输出长度耗尽

模型返回：

```json
{
  "tool": "write_files",
  "arguments": {
    "files": [{ "path": "main.js", "content": "部分代码" }]
  },
  "finish": "length"
}
```

即便 JSON 完整，仍不执行 write_files，因为参数可能在语义上被截断。

提交截断回复与 stop 原因；如果提供继续功能，创建受限新 Run 并明确要求重新生成完整参数。

## 4. 用户拒绝授权

```text
assistant/proposed call
→ prepared final input
→ interaction.requested（提交）
→ UI 显示
→ 用户拒绝
→ interaction.resolved（提交）
→ tool.settled outcome=denied
→ 模型下一 Step 收到拒绝结果
```

拒绝不是网络错误，不触发模型请求重试。相同拒绝调用反复出现时，策略可以停止，避免持续弹窗。

## 5. 授权等待时 close

```text
Session closing
→ 拒绝新输入
→ Run cancel
→ interaction.resolved cancelled
→ 工具 not_started / denied，依据实际阶段
→ Step / Run settle
→ flush
→ release writer
→ closed
```

禁止：

```text
先 waitForIdle
→ 等授权
→ 只有 close 后半段才清授权
→ 死等
```

## 6. 文件已写入、结果未提交就崩溃

```text
tool.started(invocation=I1) 已提交
Workspace.applyChanges(I1, revision=R1)
Workspace 原子写入新代码与 receipt R2
Host 崩溃，tool.settled 未提交
```

重开：

1. writer 接管，新 epoch。
2. I1 恢复为 unknown。
3. 查询 Workspace receipt I1。
4. 得到 R2，提交 reconciliation。
5. 模型上下文看见真实写入结果。
6. 用户继续，新 Run 基于 R2。

不能再执行一次不带 operationId 的文件写入。

## 7. 外部副作用结果未知

首版 MCP 工具可能调用外部系统，且无法查询 operation receipt：

```text
started → 网络返回前崩溃
```

恢复只能 unknown。模型看到明确不确定事实，宿主要求查询外部状态或用户处理。不得直接以“上次失败”为理由再次执行。

这个场景说明 Journal 提供事实追踪，但不提供通用 exactly-once。

## 8. Store 失败

```text
模型完整回复
→ 提交 assistant 失败
→ 不派发工具
→ 清理
→ result failed/storage_error/durability uncertain
```

如果失败发生于工具副作用之后：

```text
工具成功
→ tool.settled 提交失败
→ 不请求下一 Step
→ 结果 uncertain
→ 下次从真实 Journal + receipt 恢复
```

UI 临时看到成功文本不等于成功已经保存。

## 9. 取消与成功结果竞争

```text
工具已经写成功
用户 cancel
工具返回可信 receipt
```

结果：

- 工具 succeeded。
- Run cancelled。
- snapshot 包含已发生写入。

这不是状态冲突：取消当前意图不撤销已经完成的操作。

若工具不返回且无法确认，结果 unknown。不得用 cancelled 隐藏可能已发生副作用。

## 10. 观察器落后

```text
模型持续输出
UI 暂时卡顿
观察队列达到上限
→ 合并 delta / 保留最新 progress
→ 必要时 resync_required
UI 恢复
→ snapshot + 当前 partial
```

Journal 提交和工具派发不等待 UI。内存仍受 accumulator 和队列上限控制。

## 11. 新输入在结算窗口到达

```text
Run A 已决定结束
coordinator 进入 settling
enqueue B 提交成功，设置 pendingWake
Run A 清理与 terminal 提交
coordinator 再检查 pendingWake
→ 新 Run B
```

如果 A 被用户取消，则默认暂停 queued 自动调度，B 保留并展示，等待 resumeQueue。

## 12. 跨标签页

```text
Tab A 持 writer lock
Tab B openWriter
→ 等待或返回 busy，不能同时写

Tab A 退出
Tab B 取得 lock，epoch 从 4 到 5
Tab A 的迟到回调尝试 epoch=4 commit
→ 拒绝
```

产品 Workspace 写入还要验证执行 token / revision，否则 Journal 锁不能阻止迟到工具产生外部副作用。

## 13. 压缩后恢复

```text
历史 M1...M100
压缩事件 C：摘要 M1...M70，保留 M71
下一请求：System baseline + Summary C + M71...M100
刷新
replay C
下一请求仍是相同上下文结构
```

不重新加载全部历史发送模型，也不重新调用摘要模型。

## 14. 最后一次模型调用产生工具

```text
maxModelCalls=2
Step 2 返回 write_files
剩余工具预算允许
→ 执行并保存工具结果
→ 不发第 3 次模型请求
→ Run stopped/step_limit
```

UI 显示工具已执行和停止原因，不展示伪造的模型最终总结。

## 15. Skill 激活与 MCP 文档工具

```text
Session 配置 SkillSource 和 MCP server
→ Skill 目录索引 + MCP 目录握手
→ Step 1 固定目录版本
→ 模型 load_skill
→ 提交 skill snapshot/hash/activated
→ Step 2 注入一次正文
→ 模型调用绑定的 MCP 文档工具
→ 通用授权、started、HTTP 或 stdio call
→ 保存资源/结果快照
→ Step 3 使用文档修改 Workspace
```

Browser 的 Workspace 是虚拟文件，MCP 走 HTTP；Node 的 Workspace 是本地目录，MCP 可走 stdio。事件协议一致，文件原子性按宿主能力表达。

## 16. MCP 目录在模型请求中变化

```text
Step 已固定 schemaHash=H1、generation=7
server 发 list_changed
模型返回旧 Schema 的调用
→ 派发前核查 binding
→ 不一致则 not_started/stale_tool
→ 下一 Step 固定 H2，不偷偷替换参数与工具
```

若调用已经派发，则结算真实结果；list_changed 不会撤销或重新执行它。

## 17. Node Skill 脚本被取消

```text
run_skill_script started
→ JS 子进程启动
→ 用户取消
→ runner 中断、grace、终止自有进程树
→ 确认 exit 后提交结果
→ RunScope 清理
```

已经发生的文件写入不回滚；无法确认副作用或进程退出时保留 unknown/cleanup incomplete。Session 的 MCP server 连接不会因某个 Skill Run 取消被误杀。
