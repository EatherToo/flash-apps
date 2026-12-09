# 02 · 领域模型与持久化

## 1. 必须分开的身份

| 对象 | 含义 | 是否是用户版本 |
| --- | --- | --- |
| Project | 一件持续维护的应用，拥有稳定 ID 与发布指针 | 否 |
| Draft | 当前可变工作区，与会话关联 | 否 |
| DraftRevision | 文件集合的一次原子变更及内容指纹 | 否 |
| Checkpoint | 用于恢复的不可变内部检查点 | 否 |
| Session / Run | 对话历史 / 一次需求执行 | 否 |
| Artifact | 可运行、不可变的产物和 Manifest | 否 |
| Release | 用户明确发布的 Artifact 与发布元数据 | **是** |
| AppData | 使用应用产生的数据 | 否，不能混入源文件版本 |

UI 中的 V1/V2 只对应 Release。SDK Workspace 的 revision、文件 hash 与每次 Run 都不能直接显示为发布版本号。

## 2. 拟新增领域契约

```ts
type Id = string;

interface Project {
  id: Id;
  name: string;
  description: string;
  icon: { name: string; colorToken: string };
  createdAt: number;
  updatedAt: number;
  lastOpenedAt?: number;
  draftId: Id;
  currentReleaseId?: Id;
  nextReleaseNumber: number; // 从 1 开始，只在发布事务中分配
  metadataRevision: number;
  deletedAt?: number;
}

interface Draft {
  id: Id;
  projectId: Id;
  revision: string; // CAS 标识，由产品 Workspace 维护
  contentHash: string; // 文件、Manifest 和运行依赖锁的规范化指纹
  dependencyLock: Array<{
    alias: string; packageName: string; version: string; artifactHash: string;
  }>; // 由产品 resolver 更新，Agent 不能直接改
  basedOnReleaseId?: Id;
  sessionId?: Id;
  contextEpoch: number;
  saveState: 'committed'; // saving/failed 是 UI 状态，不是假持久事实
  generationState: 'idle' | 'running' | 'interrupted' | 'needs_recovery';
  lastCheckpointId?: Id;
  updatedAt: number;
}

interface Release {
  id: Id;
  projectId: Id;
  number: number;
  artifactId: Id;
  sourceCheckpointId: Id;
  contentHash: string;
  summary: string;
  createdAt: number;
  operationId: Id;
}

interface Artifact {
  id: Id;
  contentHash: string;
  sourceHash: string;
  manifest: AppManifest; // 完整定义见 08
  buildProfile: string;
  dependencyLock: Array<{
    alias: string; packageName: string; version: string; artifactHash: string;
  }>;
  runtimeProtocolVersion: number;
  resourceRefs: Array<{ path: string; blobId: Id; hash: string; bytes: number }>;
  validationReportId: Id;
}
```

`metadataRevision` 与 `Draft.revision` 分离：重命名应用不让源文件 CAS 失败。影响生成产物的 Manifest 修改必须进入 Draft revision。

草稿“是否有未发布改动”根据 `contentHash` 与当前 Release 比较派生；不能仅靠输入框是否点过发送。没有任何代码变化的对话不产生脏产物，也不能发布一个内容完全相同的新版本。

## 3. 数据库划分

| 数据库 | Store | 关键索引/约束 |
| --- | --- | --- |
| `flash-toolbox` | projects | id；updatedAt；lastOpenedAt；deletedAt |
| 同上 | drafts | id；projectId 唯一 |
| 同上 | draftFiles | `[draftId, path]` 唯一；blobId |
| 同上 | blobs | 内容 hash 唯一；字节数；MIME；类型 |
| 同上 | attachments | id；projectId；输入 ID；原图/发送图引用 |
| 同上 | inputDrafts / submissions | 项目输入草稿；clientRequestId 唯一 |
| 同上 | checkpoints / artifacts | id；projectId；contentHash |
| 同上 | validationReports | `[sourceHash, buildProfile, policyVersion]` |
| 同上 | releases | id；`[projectId, number]` 唯一；operationId 唯一 |
| 同上 | publishOperations | id；指纹；最终 releaseId |
| 同上 | runLinks | clientRequestId；sessionId；runId；checkpointId |
| 同上 | appRecords / appOperations | 数据命名空间与版本；操作幂等键 |
| 同上 | locks / migrations / settings | 数据写 epoch；迁移状态；用户偏好 |
| `flash-agent-product` | SDK Journal stores | 直接复用 SDK Schema，不通过 Dexie 擅自升级 |

产品库使用 Dexie 管理迁移和事务；SDK 库由 SDK 原生 IndexedDB 实现管理。两个数据库没有跨库 ACID，必须通过 `submissions`/`runLinks` 和恢复对账串联。

产品库操作全部经 Dexie，页面通过 `dexie-react-hooks/useLiveQuery` 消费 Repository 查询。Dexie 能观察同源、其他标签页/Worker 经 Dexie 发生的修改，因此不再为产品表建立一套手写订阅、轮询和 Zustand 全库副本。SDK 原生 IDB 写入不在此观察范围，由 SDK snapshot/observe 提供会话事实。

大附件及产物保留 Blob 领域 API，不用 Base64 长串常驻 localStorage。产品库 V4 起，新二进制记录的 `data` 实际以 ArrayBuffer 字节落盘，读取时由 Dexie hook 恢复 Blob；旧 V3 Blob 记录可直接读取，只在重写时转换，不批量重建数据库。内容寻址、MIME、大小和所有引用 ID 均不改变。

内容寻址采用 SHA-256，hash 仍在事务外预计算；事务内不等待网络、构建或外部请求。存储边界的本地 Blob→字节转换使用 Dexie `waitFor` 保持所属事务存活，以保证文件和引用一起提交或回滚，不自行实现 IDB keep-alive 循环。V4 的 Schema 升级会通知旧客户端关闭连接，防止旧代码把新字节记录误当 Blob。

## 4. Repository 与服务

```ts
interface DraftRepository {
  get(id: Id): Promise<Draft>;
  applyChanges(command: {
    draftId: Id;
    operationId: Id;
    expectedRevision: string;
    writerEpoch: number;
    files: Array<{ path: string; blobId: Id }>;
  }): Promise<{ revision: string; contentHash: string }>;
}

interface PublishCommand {
  operationId: Id;
  projectId: Id;
  expectedDraftRevision: string;
  expectedReleaseId: Id | null;
  artifactId: Id;
  summary: string;
}
```

Repository 负责事实和事务；Service 负责锁、校验、状态转移和调用顺序。不得让 UI 直接 `put(release)` 或在 SDK 工具里 `project.currentReleaseId = ...`。

接口用于明确业务边界，不意味着每张表都要一个 BaseRepository 子类。首版一个产品 Dexie 实例，按领域导出查询/命令函数即可；复用 Dexie 的 bulk、索引与迁移机制。

产品 Schema 以 Zod 4 为定义源，类型用 `z.infer`。本组 TS 片段是契约示意，实际实现不另手写一份不关联的接口树。向工具导出时使用 Draft 7 JSON Schema 子集，SDK 继续用已有 Ajv，不额外重写它的验证。

## 5. 事务边界

- 创建项目：Project、Draft、首条待发送意图与附件引用同一产品事务。
- 修改文件：校验写者 epoch 和 revision，更新文件索引、Draft revision、内容 hash、操作收据同一事务。
- 输入发送：先提交 `submissions` 与附件引用，再调用 SDK；返回 runId 后补链接。异常恢复按 clientRequestId 对账，不再次无条件发送。
- 发布：Release、发布操作收据、Project 当前指针、下一版本号及必要检查点引用同一事务，见 [09](09-publishing-and-versions.md)。
- 应用数据写入：记录和 appOperations 幂等收据同一事务。

跨事务 UI 状态均可派生为“处理中/待恢复”；不能通过先显示成功来掩盖提交未完成。

## 6. 删除、引用与配额

- 移到回收站只写 deletedAt。运行中的实例可完成当前操作，但不再允许新编辑或发布；宿主页收到通知后说明状态。
- 永久删除需显式确认，包括项目发布、草稿、会话关联及应用数据。Journal 清理通过 SDK 支持的删除接口或新增明确维护接口，不手写其内部表。
- 对共享 Blob 不做即刻级联删除。标记引用、可达性扫描、延迟清理，且发布/导出/运行持有中的资源有保护期。
- 数据库事务遇到 `QuotaExceededError` 不删除未发布数据自动腾空间。保留内存输入，显示备份与清理入口。
- 产品库每次升级有版本、迁移测试与失败回退策略，详见 [11](11-recovery-backup-and-offline.md)。
