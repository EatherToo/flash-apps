# 02 · 按轮撤销、查看改动与恢复

状态：已实现；交付范围与验证见 [实施记录](IMPLEMENTATION.md)。优先级 P0。共同约束见 [索引](README.md)。

## 问题与现状

实施前，编辑页仅在中断恢复时暴露“恢复到修改前”。Core `projects/checkpoints.ts` 已有 before_run/before_restore 检查点和 restoreCheckpoint，恢复会增加 contextEpoch 并解除 sessionId。实施前的 Checkpoint 没有 runId；当前 before_run 分支已强制关联真实 runId/contextEpoch，不按时间推断运行。

目标是让正常完成的一轮修改也能撤销；首期只支持最新一轮且没有后续修改的撤销，历史任意跳转留给明确的检查点恢复流程。

## 交互

一轮持久结算后展示“查看改动”“撤销本轮修改”。未造成内容变化时显示“本轮未改变应用”，不显示撤销。公开回复不作为完成依据。

撤销确认说明恢复应用内容、保留对话历史、应用使用数据和当前发布保持原状。若存在排队需求，要求先处理/移除，不让撤销后旧需求自动继续。完成后提供“恢复刚才的草稿”；这是有版本约束的恢复操作，不宣称通用多级 redo。

“查看改动”按本轮前后快照聚合文件变化，复用现有 diff 组件及库；逐工具收据详情仍从真实 operation before/after 读取，不能混为同一证据。

## 事实关联与接口

在 generation 的运行准备与结算流程写入明确关联。拟议把 before_run Checkpoint 定义为包含必填 `runId`/`contextEpoch` 的判别联合分支，并在关联元数据记录 `beforeCheckpointId`、`afterContentHash`、`terminalStatus`、`runId`。运行 ID 的产生位置必须与 SDK/产品准备顺序对齐；先获取真实 ID 后绑定，不生成假 SDK runId。

不创建第二份运行状态机；记录只存撤销需要的内容证据，终态来自现有结算。若 SDK 开始运行和 Dexie 写入之间中断，则保留“缺少关联，无法按轮撤销”，由现有恢复处理。

拟议 Core 用例 `undoLatestTurn(lease, { operationId, runId, expectedRevision })`：

1. 关闭当前会话连接，确保 idle 且无 pending/accepted/interrupted 输入。
2. 读取运行前检查点，核验项目归属、Blob 完整性、运行后 Hash 等于当前草稿 Hash。
3. 在同一事务内 fencing、CAS、保存 before_restore 检查点、恢复文件与依赖锁、更新 revision/contextEpoch，解除旧 session 绑定。
4. 保存不含内容副本的幂等恢复收据，返回供找回使用的检查点标识和恢复后 revision。

收据放现有 settings 的有版本项目操作键，或在确认操作量后使用专用表；首期选择 settings，不能复用文件 operations 表伪装工具操作。收据引用的检查点要登记裁剪保护，且永久删除同步清理。若需要索引再单独设计数据库升级。

## 并发与上下文

使用复用后的 restore 事务原语，禁止“先检查再直接调用无条件 restore”留下 TOCTOU。检查点裁剪与撤销事务竞争时，要么有完整引用成功，要么明确失败，不能部分恢复。

找回也要求 expectedRevision、idle、空待处理输入；后续生成/恢复改变 revision 后入口失效。所有恢复必须让现有 useEditorSession 重新装配，不覆盖 AgentSession 方法。

旧 session 只读归档仍可查；新会话通过现有恢复语义读取恢复后的文件。UI 记录“撤销了第 N 轮修改”作为产品操作，不伪造 assistant/model 消息。

## 目标数据契约与维护

按轮撤销只接受符合完整运行关联契约的记录，缺证据直接返回不可操作，不读旧字段或按时间推断。备份保留源快照时可以导出恢复证据；恢复为新项目时运行身份不能沿用为可执行 session。导入的新项目从新运行开始建立撤销链。

目标记录由单一新写入路径产生，版本门阻止不满足契约的客户端写入；不提供字段回填和旧写入路径。Blob 仍使用 checkpoint.files 根引用，维护器增加收据保护的检查点集合。

## 实施与验收

1. TDD 覆盖最新轮、无变化、后续已修改、非 idle、队列存在、Blob 丢失、CAS/租约过期与重复操作。
2. 实施运行关联、恢复事务原语、收据与裁剪保护，再加 UI。
3. 浏览器验证生成两轮、撤销第二轮、找回、刷新和新会话继续生成；当前发布和使用数据 Hash 不变。
4. 模拟准备/结算/恢复写入崩溃，验证没有半份草稿或重复恢复；差异基于正确快照。
5. 跑 Core、执行差异、产品恢复、备份、升级相关验收；跨层落地后执行完整检查。

主要风险是运行证据不完整和裁剪关联错误。降级为隐藏按轮按钮、保留已有中断恢复，不能恢复一个猜测的历史状态。
