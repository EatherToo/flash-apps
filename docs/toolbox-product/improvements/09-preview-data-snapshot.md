# 09 · 真实使用数据的测试副本与测试重置

状态：已实现；交付范围与验证见 [实施记录](IMPLEMENTATION.md)。优先级 P1。共同约束见 [索引](README.md)。

## 现状与目标

实施前编辑预览使用不带世代的 namespace；当前只接受 `preview:<projectId>:<contextEpoch>:data:<generationId>`。正式使用仍为 `published:<projectId>:schema:<dataSchemaVersion>`。AppDataService 的写入在同一事务核验 active generation、revision CAS 和 appOperations 幂等记录，不逐条 set 复制，不保留旧 namespace 适配。

目标是由可信宿主生成正式数据的一致快照，用于草稿测试；所有预览写入只进入副本。

## 交互

预览菜单提供“使用当前数据的副本测试”“重置测试数据”。复制前显示来源发布版本、数据 schema、记录数/估算大小，并说明会替换当前测试数据；可取消。复制成功显示“测试数据副本 · 创建时间”，不声称持续同步。

未发布、无 appData、schema 不同或数据超限时解释原因。首期 schema 不同直接禁用复制，不猜测迁移。重置只让测试空间变空，不操作正式数据。

## 一致性方案

采用预览数据世代切换，不在原命名空间原地覆盖。拟议 namespace：

`preview:<projectId>:<contextEpoch>:data:<generationId>`

现有 startsWith 校验可容纳后缀，但 editor、清理、备份和命名解析器必须全部审核，不能只改 UI 字符串。新增 settings 行 `preview-data:<projectId>:<contextEpoch>` 保存 active generation、sourceReleaseId、schemaVersion、copiedAt 和状态版本，不存源数据副本。

流程：

1. 页面先停止/释放当前预览实例及其计算、文件交互；不把暂停 UI 当作阻止另一个标签写入。
2. Core 以编辑租约和 expectedDraftRevision 校验当前项目。确认源 release 和目标 artifact 的 dataSchemaVersion 相同。
3. 单一 Dexie 事务读取正式 namespace 的有效 records，核验总量/单记录限制，向全新 namespace 写入复制行并切 active 指针。
4. 复制行重新建立目标 revision（从 1 起）和 updatedAt，不复制 appOperations；目标操作幂等历史必须独立。
5. 页面只在事务成功后挂载 active namespace，失败保持原指针并可重挂原预览。

源正式数据可以继续使用：IndexedDB 事务提供读取快照一致性，不能分批跨事务声称同一时刻。若数据量无法在既有限额内单事务复制，拒绝并提示缩减数据；后续再设计源 revision/变更水位协议。

## 防旧实例写入

新增 Core 受信任预览绑定检查：每次写事务核验当前 preview generation 与 binding 一致，旧 generation 返回 PREVIEW_EXPIRED。读可选择同样失效以避免陈旧页面误导。

检查与 appRecords/appOperations 写入放同一事务并纳入 settings 表；仅 UI unmount 或本地 reload 无法提供跨标签 fencing。只接受包含 generationId 的目标 preview 命名空间，删除不带世代的预览绑定路径，不做 legacy generation 适配。

Runtime 的生成应用不能选择任意 namespace，仍由 mountRuntime 的可信 binding 注入。正式 AppData 的行为和能力校验保持。

## 清理、版本与备份

重置通过切换新的空 generation 完成。旧 generation 在确认无活跃引用或有界保留期后清理 appRecords/appOperations，不与正式 namespace 前缀混淆。永久删除清理所有 preview 世代和设置行。

所有预览访问统一走世代检查；数据库使用目标统一结构及版本门，版本号按实施时的现行定义确定，阻止不满足新契约的客户端写入。仅支持目标结构，不编写旧 namespace 迁移、双读或指针适配。数据准备流程需明确且不得自动删除已有数据。

工作区备份排除所有 preview 世代，只包含正式使用数据；导入后创建新的空测试世代。归档严格校验目标格式，不增加旧包转换路径，也不能把 preview 变成正式数据。

## 实施与验收

1. TDD 覆盖源快照一致、schema 不同、配额回滚、租约/CAS 失效、旧实例拒写和重置。
2. 实施 settings 指针、AppData 写入 fencing、namespace 解析与清理，再接 UI。
3. 模拟正式页并发写入与另一个旧预览页，验证副本为完整快照、正式数据 Hash 不因复制/重置改变。
4. 在复制提交前后崩溃/刷新，只有旧或新完整世代可见，无半份数据。
5. 跑 app-data、runtime、GC、备份/恢复、升级与浏览器产品验收，完整检查通过后再交付。

这是数据一致性功能；高工作量来自跨实例 fencing 和恢复，不能用单纯“复制 JSON 后刷新 iframe”替代。
