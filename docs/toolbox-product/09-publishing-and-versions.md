# 09 · 发布事务与版本管理

## 1. 发布定义

**发布 = 把一个已检查的固定草稿产物记为不可变 Release，并原子切换 Project.currentReleaseId。**

它不是模型回复结束、文件保存、预览更新、一次 Run 完成，也不是把某个 UI `dirty` 标志设为 false。

PublishService 是少量产品事务编排：数据操作直接复用 Dexie transaction、唯一索引和 Blob 存储，输入使用 Zod；不引入自研“通用版本引擎”、事务框架或事件溯源平台。这里需要自己定义的是发布的业务条件，不能用一个通用缓存/表单库代替发布原子性。

第一版发布到当前浏览器的个人应用库；不部署公网 URL。界面首次发布提示“保存在此浏览器，可导出备份”，以后不反复打扰。

## 2. 发布前置条件

| 条件 | 不满足时 |
| --- | --- |
| 持有产品编辑锁及匹配 epoch | 只读并提示在其他标签页编辑 |
| 草稿已提交、无保存失败 | 等待保存/重试 |
| Agent 空闲、无待运行队列 | 停止并处理队列后再发布 |
| 无 unknown 工具收据、无待恢复状态 | 完成对账或恢复 |
| Artifact 对应当前 revision/sourceHash | 重新准备产物 |
| Manifest、入口、依赖、语法、隔离加载通过 | 提供具体诊断和继续改进入口 |
| 声明能力在首版允许范围内 | 阻止并说明不支持的能力 |
| AppData Schema 与当前发布兼容 | 处理数据升级或移除不兼容变更 |
| 内容与当前 Release 不同 | 提示“没有可发布的新改动”，不分配新编号 |

用户预览确认是明确操作，不能被自动化“ready”消息替代。需要用户授权新增能力时，在发布确认列出能力变化；正常无新增风险时不堆叠多层确认。

当前实现通过 Core `projects/publish-readiness.ts` 统一投影发布就绪。编辑页在同一只读事务查询草稿、当前发布、报告、加载证据及所有 pending/accepted/interrupted 输入；顶栏显示首要原因，“查看详情”列出全部阻塞项和对应入口。查询未知显示正在检查，预览明确失败与未加载分别表达，队列与需处理输入分开计数。确认弹窗共用该投影，事务失败保留说明；预检查不代替发布事务的最终查询与 fencing。实现与验收见 [改进 01](improvements/01-publish-readiness.md)。

## 3. 发布过程与竞态

```mermaid
sequenceDiagram
  participant U as 用户
  participant P as PublishService
  participant B as ArtifactService
  participant D as 产品数据库
  U->>P: 发布(expectedRevision, expectedReleaseId, operationId)
  P->>D: 读取草稿并获取固定快照
  P->>B: 准备产物和检查报告
  B-->>P: artifactId/sourceHash/reportId
  P-->>U: 展示发布摘要及能力变化
  U->>P: 确认同一快照
  P->>D: 同一事务复核 revision、发布指针、epoch、报告
  D->>D: 插入 Release + 更新指针 + 保存幂等收据
  D-->>P: 提交成功
  P-->>U: Vn 发布完成
```

准备和校验在事务外完成；事务内不得网络请求或构建。确认页面持有快照 ID，如果确认期间草稿改变，显示“草稿已变化，请重新检查”，不直接发布最新未看过的内容。

产品 UI 可在确认期间冻结编辑，但服务仍必须做 CAS；不能以按钮 disabled 当并发保证。

## 4. 原子发布事务

事务内按顺序：

1. 已有 operationId 时核验请求指纹并返回原 Release，不重复增加版本号。
2. 验证 Project 未删除、expectedReleaseId、Draft revision/contentHash、writerEpoch。
3. 验证 Artifact/report 存在，hash、依赖锁、构建配置和当前策略版本匹配；所有审核库实际代码与 LICENSE/NOTICE 齐全。
4. 分配 `number = project.nextReleaseNumber`；写 `[projectId, number]` 唯一 Release。
5. 保存源 Checkpoint 引用，更新 `currentReleaseId` 和 `nextReleaseNumber + 1`。
6. 写 publishOperations 收据，提交。

任何失败整个事务回滚。未被引用的准备 Artifact 之后按可达性清理。不能先更新 UI 或发布指针，再异步保存文件。

发布成功后 Dexie liveQuery 更新产品页面；对已经运行的独立实例，可通过 BroadcastChannel 发“有新发布”的领域提示，不广播重复的表级变更。通知丢失不影响数据库事实。

## 5. 草稿与已发布应用的关系

- 发布后仍保留同一工作 Draft，basedOnReleaseId 指向新 Release。
- 继续对话修改草稿时，旧应用仍运行旧 Artifact。
- 新开独立页读取当前发布；已经打开的实例固定其 Release，不热替换。
- 草稿重新保存不污染任何已有 Release 的 Blob 或 Manifest。
- 应用名称/描述等库元数据可单独改；发布运行内容中的标题属于 Artifact，需要新发布。

## 6. 版本列表与历史预览

列表展示 V 编号、发布时间、用户发布说明、当前发布标记和真实历史预览。不要显示内部文件行数、Run 次数或每一轮对话。

历史预览使用指定 releaseId 的 Artifact，默认只读且使用独立历史预览数据空间。不能把当前真实业务数据交给可能不兼容的旧代码。

“以此版本继续改进”：

1. 如当前运行中，先停止并完成清理。
2. 提示将替换当前草稿，并保存替换前内部检查点。
3. 复制历史发布源文件到活动 Draft，增加 revision/contextEpoch。
4. 建立新的编辑 Session，并关联该历史发布。
5. 不改 currentReleaseId；用户再次发布获得下一个编号，例如 V4 从 V1 内容继续。

不提供含义模糊的“恢复版本”按钮直接切换线上指针。若以后要提供紧急回退，应作为单独产品操作和数据兼容设计，不混入本期。

## 7. 对话、发布和应用数据不是一体快照

Release 固定代码、Manifest、资源与依赖锁，但不包含：

- 模型 API Key、完整聊天历史和原始参考图（除非用户明确将图转成应用资源）。
- 用户使用应用产生的账本、清单、导入文件和偏好数据。
- 临时运行日志或运行实例内存。

旧代码重发不自动回滚 AppData。首版约束数据 Schema 兼容，见 [10](10-app-data-and-capabilities.md)。

## 8. 验收

必须覆盖双击确认、事务中断、提交成功但 UI 未收到返回、校验后再修改草稿、另一个标签页先发布、发布时空间不足、相同内容重复发布、历史载入后未发布、新发布不替换运行实例。

结果要求：每次成功发布恰好一个 Release；无半发布；版本号不重用；使用页只读发布产物；发布失败不丢草稿；多轮对话不增加版本。
