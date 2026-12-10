# 14 · 待处理需求取回编辑

状态：已实现；交付范围与验证见 [实施记录](IMPLEMENTATION.md)。优先级 P1。共同约束见 [索引](README.md)。

## 现状与关键问题

实施前 queue.edit 只提示手动重提。当前使用 SDK 原队列的带 requestId 原子取消结果及产品持久意图，支持取回文字和图片，不修改已经提交的输入身份。

取回必须与 SDK 唯一队列竞争同一原子点。不能先读 pending 再 cancel、然后假定没执行；也不能只改 Dexie status，因为 SDK 仍可能执行内存中的项。

## 用户流程

每个尚未开始的需求增加“取回编辑”。当前输入为空时，成功后填回文字和全部附件；非空时先选择“追加到当前输入”或“保留当前输入为待发草稿后替换”，取消则不取回。

成功后该需求不再进入队列，编辑完成再次发送创建新的 submission 身份，按当前队尾进入。原记录标为用户取消并可追溯，不修改已提交输入 ID 的正文。

如果任务已开始，显示“该需求已开始处理，无法取回”，不复制成一个默认待发送的重复任务。用户仍可主动停止，但停止不撤销已执行副作用。

## SDK 与产品职责

SDK、SessionPort、RPC 和全部产品调用方已统一替换为可确认取消结果的目标契约，Worker RPC 使用 version 2；不保留 void 取消 API，也不另设调度队列。

拟议直接把取消命令升级为带幂等 requestId、返回判别结果：

`{ outcome:'withdrawn', queueId } | { outcome:'already-started', runId } | { outcome:'not-found' }`

withdrawn 的线性化点是 SDK 队列在启动前移除该项并持久化 Journal 事件。start 与 withdraw 通过原队列同步机制竞争，任何时刻只能一个成功。所有 SDK 实现/RPC/宿主/产品调用方一次更新，不保留旧 void 版本适配。

## 跨 Journal 与 Dexie 的恢复

两套存储没有共同事务，采用明确操作收据，不宣称跨库原子性：

1. Core inputs 在 Dexie 写 `withdraw-intent:<requestId>`，包含源 submissionId、queueId、目标待发输入 ID 与预期 Composer 版本；Blob 仍由源 submission 引用。
2. Worker 调用 SDK 原子 withdraw；Journal 记录 requestId 和结果，可在恢复时查询。
3. withdrawn 后，Core 同一 Dexie 事务创建新的可编辑 InputDraft（复制附件引用）、结算源 submission、记录收据 committed。新增 `cancelled` 为目标 Submission 状态，更新所有枚举/投影/归档校验；不伪装成 failed/completed。
4. UI 只从新 InputDraft 恢复；再次发送新建 submission ID。中途关闭页面时，恢复按同一 requestId 查询原结果再完成落盘，不能重新 enqueue。

若 intent 写入后 SDK 没收到命令，恢复保持为待处理操作，用户可明确继续取回或取消 intent；不自动恢复模型执行。若 SDK 已 withdraw 而 Dexie 写入失败，Journal 收据允许重试，源输入和附件继续作为根。

## 输入冲突与生命周期

Composer 需要有序 writer 的 revision/版本 token；最终写入前复核 token。用户在网络等待期间继续输入导致版本变化时，把取回内容保存为独立待发草稿并提示选择，不能覆盖新输入。

附件只复制 immutable Blob 引用，恢复后沿用适配器读取。intent/新草稿都必须登记可达性和永久删除清理，备份导出需要含尚未交接完成的待发内容，但不导入可执行旧 queueId。

目标数据契约直接替换 Submission/RPC 格式，版本门拒绝不满足新契约的客户端；不保留旧状态解释和旧取消 API 兼容层。

## 实施与验收

1. SDK TDD：start/withdraw 竞争、重复 requestId、Journal 写失败、重启后结果一致。
2. Core TDD：intent→withdraw→draft 提交各点崩溃、配额失败、图片 GC、Composer 版本冲突和租约过期。
3. 更新 SessionPort、RPC、Worker 适配、产品结算和备份 schema，再开放 UI。
4. 浏览器验收图片-only 需求取回、非空输入保留、任务抢先开始、刷新无重发、重复点击只产生一个待发草稿。
5. 执行 SDK 队列/恢复、Core 输入/GC、产品队列、备份和版本拒绝验收，最终完整检查。

风险集中在两个存储的崩溃窗口；必须先完成原子取消结果和可恢复收据，再添加按钮。
