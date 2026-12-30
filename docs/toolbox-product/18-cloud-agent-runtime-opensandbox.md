# 18 · 云端 Agent 运行方案（OpenSandbox）

> 状态：纯云端模式已按计划落地。SQLite ProductStore/本地 Blob、SDK Run 累计 token 预算、公开注册/allowlist 邮箱注册与验证、Project owner 授权、BFF/Worker、OpenSandbox Runner 与 Draft Workspace 均有实现。服务端权威编译/发布（`CloudPublisher` + `@flash/toolbox-compiler`）、Release/Artifact/历史恢复草稿、Draft revision 文件列表与下载、AppData preview/production generation fencing、附件 Blob 下载与不可达 Blob GC、账号删除持久操作台账（`deletion_operations`，分阶段清理与失败重试）、Run `needs_recovery` 用户确认处理均已落地。模型目录只下发脱敏描述；Run 携带 `modelId`、能力不匹配拒绝、运行中禁止切换、Session 懒恢复与刷新后 Run/观察 cursor 恢复均已接入。
>
> 验收证据：本机 OpenSandbox Server 1.3.1 + Docker backend 已通过 opt-in 真实闭环测试（BFF→Worker→OpenSandbox→确定性模型夹具→Draft/Release/预览/取消/模型切换/跨用户 404）。这不是 Docker 隔离强度或生产 backend 验收；生产部署仍需锁定 OpenSandbox release、SDK 与镜像 digest。运行时桥接支持 `flash.data`、`flash.compute` 与用户触发的 `flash.files`（pick/read/createOutput/download，按 manifest capability 授权、实例内句柄与配额限制，下载由宿主完成）。进度与 TDD 记录见 [实施进度](IMPLEMENTATION_PROGRESS.md)；云端用户账号与认证边界见 [19：云端用户系统](19-cloud-user-system.md)。
>
> 技术核对基线：OpenSandbox 官方仓库及文档，2026-12-27 查阅；部署时必须锁定经过验收的 OpenSandbox release、SDK 版本和容器镜像 digest，不以 `main` 或 `latest` 作为生产版本。

## 1. 目标与决策

用户显式将项目/会话放到云端后，Agent Loop 在服务端 Node.js 中运行；生成代码、命令和测试放入 OpenSandbox 隔离环境。浏览器承担 UI、登录、用户确认与实时事件展示，不再持有 Agent 执行权。

### 1.1 推荐边界

1. **Agent Loop 不在 OpenSandbox 内运行。** Loop、Journal、权限判断、会话恢复和模型凭据由可信 Agent Control Plane 持有。
2. **OpenSandbox 是不可信代码的执行数据面**：运行命令、测试、构建及受控脚本；不作为用户、Session、Draft 或 Release 的权威存储。
3. **产品 Draft / Artifact / Release 的持久事实在产品服务数据库与对象存储。** 沙箱文件系统是有 TTL 的工作副本，必须能从 Draft revision 重建。
4. **模型调用默认经可信 Provider adapter。** 首版可在 Agent 进程内直接使用 SDK Provider；若需要共享凭据/配额，再由独立 Gateway 代理。模型密钥不下发浏览器，也不放进沙箱环境变量、文件或命令行参数。
5. 不增加第二套模型循环或产品执行队列。每个 SDK Session 仍只有 SDK 的 Session/Run/inbox 负责执行顺序；HTTP/SSE 只是传输和观察。
6. 云端与本机是两种显式数据位置。当前 IndexedDB 数据不会静默上传或自动双向同步。

### 1.2 首个可交付切片与延后项

为避免把未来规模化能力变成 MVP 前置条件，首版是一个部署单元，内部运行两个常驻 Node 子进程：BFF/API 与 Agent Worker。BFF 拥有 Better Auth `auth.sqlite` 并负责 HTTP/SSE；Worker 单独拥有 `product.sqlite`、SDK `sessions.sqlite` 和 BlobStore，通过仅本机可访问、带 schema/大小限制和背压的 IPC 通信。这样 `DatabaseSync`/Journal 写入或 WAL checkpoint 卡住 Worker 时，不会阻塞 BFF 的 token/SSE 事件循环。首版只允许一个 Worker 实例和每个 Project 一个 Draft 写入 Run；没有跨实例接管或 HA 承诺。

以下属于后续扩展，不是首版依赖：PostgreSQL/S3、API 与 Worker 独立扩缩、owner directory/跨节点 RPC、LISTEN/NOTIFY 或 Redis 唤醒、分布式租约接管、公平调度/HPA、Kubernetes 生产拓扑、Fast Sandbox/Firecracker 对照、组织/多租户共享权限。将来每项按独立 profile 验收；接口抽象不代表这些 adapter 或迁移已实现。

### 1.3 为什么不把完整 Agent 放进沙箱

将 SDK Loop 放进沙箱会把控制面与不可信执行环境合并：模型凭据、Session 所有权、工具授权和数据提交都暴露给沙箱内可运行的用户代码；沙箱销毁/暂停也会直接影响会话权威状态。当前 SDK 的 NodeHost 适合运行在可信 Node 服务，OpenSandbox 提供单独的远程执行边界，两者组合更清楚，也更便于审计与恢复。

## 2. 总体架构

```mermaid
flowchart LR
  Browser[浏览器 UI] -->|HTTPS + Better Auth session cookie| BFF[Cloud BFF / API]
  Browser <-->|SSE: temporary observations + cursor| BFF
  BFF --> Auth[身份认证<br/>Better Auth]
  BFF <-->|受限本机 IPC<br/>HTTP/API 与 SSE 转发| Agent[Agent Worker 子进程<br/>Node 24 + @flash/agent-loop]
  Agent --> Journal[(Session Journal<br/>持久存储)]
  Agent --> Product[(产品元数据 / Draft / Release)]
  Product --> Blob[(对象存储<br/>不可变 Blob / Artifact)]
  Agent --> Provider[Provider adapter / optional Gateway]
  Provider --> Model[模型供应商]
  Agent -->|Lifecycle API| OSB[OpenSandbox Control Plane]
  Agent -->|execd / files / SSE| Sandbox[按 Run 隔离的 Sandbox]
  Sandbox -->|有界结果 / 文件变更| Agent
  Sandbox -->|默认拒绝；显式规则| Egress[OpenSandbox Egress]
  Egress --> Approved[批准的外部目标]
```

### 2.1 组件职责

| 组件                         | 信任级别       | 职责                                                              | 不负责                           |
| ---------------------------- | -------------- | ----------------------------------------------------------------- | -------------------------------- |
| Cloud BFF/API                | 可信           | Better Auth 会话、CSRF/Origin 校验、认证上下文、HTTP/SSE、限流    | Agent Loop、Journal 写入、沙箱命令执行 |
| Agent Worker 子进程          | 可信           | SDK Session/Run、Journal、Project 授权/存储、接纳账本、恢复协调  | 对公网监听、认证 Cookie 解析       |
| Product Store                | 可信           | Project、Draft、revision、checkpoint、Release、操作收据           | 模型/沙箱执行                    |
| Blob Store                   | 可信           | 不可变文件、图片附件、Artifacts；短期签名上传/下载                | 权限判定、目录式任意访问         |
| OpenSandbox Lifecycle Server | 高权限基础设施 | 创建/检查/续租/销毁 sandbox，解析服务端点                         | 产品身份、产品项目授权、模型循环 |
| 每 Run Sandbox               | 不可信         | 受限文件工作区、工具命令、构建、测试、脚本运行                    | 长期事实、用户授权、真实凭据     |
| Provider adapter/Gateway     | 可信           | 供应商凭据、协议映射、超时/脱敏；MVP 是 Agent 进程内模块           | 工具调度或 Agent Loop            |

浏览器永远不能直接访问 OpenSandbox Lifecycle API 或 `execd`，不能接触 OpenSandbox API Key、Ingress 签名材料或内部 endpoint header。所有沙箱操作经过 Agent Control Plane；Agent 服务自身也只获取完成当前 Run 所需的短期访问能力。

首版仍是单部署单元，不是微服务集群：BFF 与一个 Agent Worker 是独立 OS 进程，由部署监督器共同启动/停止；BFF 将通过认证的业务请求转给 Worker，Worker 返回 DTO 或有背压的观察流。IPC 只绑定本机，消息带 request ID、严格 Schema 和字节上限，不能暴露公网监听端口。BFF 不打开产品库或 SDK Journal；Worker 不读取认证 Cookie，也不信任 IPC 之外的身份来源。唯一必需的远端执行边界是 OpenSandbox，模型供应商则按所选协议直连或配置代理。

### 2.2 明确选型：复用 SDK，不自写 Agent Loop

| 职责                                                          | 选择                                                                                                                                                   | 自研边界                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Agent 循环、Session、Run、Inbox、Journal 事件、取消和恢复投影 | 仓库现有 `@flash/agent-loop/node` 公共 API：`createSession` / `openSession`、`AgentSession`、`AgentRun`、`createWorkspaceTools`、`createSQLiteJournal` | 不写第二套模型循环、工具调度器、消息历史或队列                               |
| HTTP API                                                      | Fastify（Node 24，HTTP handler 无状态）                                                                                                                | 只写产品路由、身份上下文、输入 Schema、授权和返回 DTO                        |
| 初始关系数据库                                                | Worker 进程内 Node `node:sqlite` 的 `DatabaseSync` + 参数化 SQL/轻量 Store adapter；启用 WAL、`foreign_keys`、有界 `busy_timeout`                    | 上层只依赖领域 Port；不向服务层泄露 SQL、SQLite Row 或事务对象               |
| SDK Journal                                                   | Worker 进程直接复用 SDK `createSQLiteJournal()`，独立数据库文件                                                                                        | 不复制 SDK schema/事件 reducer；不把 Journal 表用产品 SQL 改写               |
| 对象/Blob 存储                                                | 本地 `LocalBlobStore`，Node `fs/promises` + 同目录临时文件与原子 no-clobber 发布 + SHA-256                                                           | 上层只依赖 `BlobStore` 接口；不依赖目录布局                                  |
| OpenSandbox                                                   | C1 探针后锁定一个已验证 SDK/API release；优先官方 TypeScript SDK，不满足需求才用官方 OpenAPI 生成的薄 adapter                                         | 仅自研产品 `RemoteExecutionSandbox` adapter；不手写 Lifecycle/execd 协议解析 |

SDK 的真实入口为 `@flash/agent-loop/node`；`createNodeHost()` 当前要求 Node 本地 `projectRoot`，并会建立 `NodeWorkspace`，不适合作为云端 Product Store 的隐式适配。并且当前 package node 公共入口没有导出内部 `AgentHost` 类，因此**方案不依赖 deep import/私有入口**：首版直接用已导出的 `createSession` / `openSession` + `createWorkspaceTools`，将产品 `Workspace`、SDK `JournalStore` 和产品工具显式传入 Session。Run 循环仍完全由 SDK 实现。如未来确需复用 NodeHost 的 Skills/MCP 组合，应先新增并测试公开的自定义 Workspace/Journal 注入 API；当前云端 MVP 不启用这部分 NodeHost 能力。实际公共入口以 [SDK Node entry](../../packages/agent-loop-sdk/src/node.ts) 与 [SDK public index](../../packages/agent-loop-sdk/src/index.ts) 为准。

Node 24 自带的 `node:sqlite` `DatabaseSync` 写事务会阻塞所在事件循环，因此所有产品 DB 和 Journal 同步 I/O 都留在独立 Worker 子进程，BFF 的认证/HTTP/SSE 事件循环不执行这些写入。SQLite 忙锁等待也必须有短 `busy_timeout` 和显式重试/背压，不得用长同步等待；Worker IPC 流量必须有界。以后换 PostgreSQL 时需分别替换用户系统的 Better Auth adapter、`ProductStore` 和 SDK `JournalStore`；SDK 当前 Node Journal 只有 SQLite 实现，PostgreSQL JournalStore 需新增并通过 SDK conformance tests，不能只换产品 SQL 就声称完成数据库切换。

### 2.3 用户身份集成边界

云端账号注册、登录、邮箱验证、Session Cookie、认证路由和账号删除由独立的 [19：云端用户系统方案](19-cloud-user-system.md) 设计与实现。Agent 服务只消费认证层验证后的 `user.id`，再通过 `AuthorizationService` 对 Project/Session/Run/Blob 做资源级授权；认证不是授权。任何请求体中的 `userId` / `tenantId` 都不能作为权限依据。私有探针可以接入受控 allowlist 身份，但不能绕过 Project 级授权逻辑。

## 3. 执行及数据流

### 3.1 显式进入云端

1. 用户登录云端并选择“上传到云端/在云端运行”。页面展示将上传的项目源文件、附件、会话选择、数据位置和模型费用信息。
2. 上传端先校验文件类型、路径、总字节、项目归属；通过短期、对象限定的 URL 上传 Blob。服务端校验 SHA-256 与大小后，事务创建 Cloud Project/Draft 初始 revision。
3. 仅明确勾选的聊天历史/附件进入云端。Key、浏览器凭据和 AppData 默认不上传。
4. 云端项目有独立 ID 和云端状态提示。本机副本在用户主动同步前仍独立存在；不做隐式 last-write-wins。

### 3.2 创建一次 Run

1. API 使用用户系统提供的可信身份上下文，校验用户对 project 的写权限、输入幂等键、模型可用性、预算、当前编辑 lease 和未结算 Run；持久化 submission 后才应答。
2. Agent Control Plane 通过 SDK `openSession/createSession` 恢复 Journal，检查未完成 invocation 与产品收据；未知副作用进入 `needs_recovery`，不自动重试计费请求。
3. `createSubmission()` 的单个 ProductStore 事务先确认 Project 无活动 Draft 写者，递增 `writer_epoch` 并设置 `writer_owner/session/expiry`，再固定 `sourceDraftRevision + manifestHash` 和 submission。MVP 一个 Project 只允许一个写入 Session/Run；Session 执行权仍由 SDK 自身 Journal writer 独立保护。
4. 在调用 Lifecycle create 前先持久化 `sandbox_attempts` intent，生成不可变 `attemptId` 并将其作为 OpenSandbox 可查询 metadata/label。创建使用固定、签名/摘要锁定的运行时镜像，设置资源、TTL、默认拒绝出网及已验收的隔离 backend；等待 `Running` 和 `execd` readiness。
5. 从对象存储按 manifest 拉取固定 Draft snapshot 到隔离工作目录；路径规范化、Hash 与大小二次校验。沙箱不得接收完整对象存储凭据。
6. SDK 发起模型请求与工具循环。MVP 由可信进程内 Provider adapter 调用模型；读写工具只允许当前 project/draft 范围。需要执行生成代码时，通过远端 Workspace/Runner Adapter 调用 OpenSandbox。模型密钥不进入 Sandbox。
7. stdout/stderr chunk 和运行进度通过 Worker→BFF→SSE 作为临时观察流推送；对 Runner 命令输出，SDK Journal 不逐 chunk 记录日志，只持久化终态摘要及不可变 Artifact 引用；SDK 其他会话事实仍按 SDK 契约记录。每个写入 Journal 的序列化事件硬上限为 1 MiB；超限字段外置为 Artifact 或明确拒绝，不能静默放大/截断权威事件。
8. Run 正常结束后，差异只从固定 source manifest 的允许路径白名单及可信 Workspace 工具操作账本收集；全目录扫描仅用于发现未记账文件并告警/隔离，扫描结果不能自行成为可提交差异。校验路径、大小、Hash、操作 receipt 和源 revision 后，产品层执行 CAS。提交失败不覆盖后来产生的 revision，转 `conflict/needs_recovery`。
9. 写入最终 Run 结算事实后销毁 Sandbox。用户“发布”仍须走现有 Release 流程，不因云端执行结束自动发布。

**Run 级预算必须在 SDK Loop 内生效，而不是只在 HTTP 接纳时检查。** 每个 Run 固定一个有限累计 token 上限、有限 USD 上限和 `MAX_STEPS`（映射到 SDK `maxModelCalls`）；累计主请求、重试、自动压缩等辅助请求的 usage。SDK `Limits.maxTotalTokens`/Loop 已加入累计 input+output 预算、输入估算与输出额度限制；未知/不完整用量会阻止后续请求，`maxModelCalls` 提供逻辑 Step 上限。此实现有 ScriptedModel 单测，云端闭环仍需 SDK conformance 验证。按请求前的保守输入估算 + 已用量为预算预留，并将每次请求的 `maxOutputTokens` 限制为剩余额度；收到 provider usage 后按累计 input+output tokens 结算，缓存/推理 token 若是 input/output 的子集不得重复计数。累计 token/USD 是基于 provider usage 与锁定价格策略的 Run 记账上限，不是供应商账单精确封顶承诺；无法核验 usage/价格时停止后续请求，不把未知用量当零。超限时 Loop 在工具派发或下一模型请求前停止，SDK 记录结构化预算停止原因；Control Plane 投影产品 Run 为 `budget_exceeded`，提交 Journal terminal 事实并停止该 Run 的后续 Runner 工作。不要靠杀进程或 HTTP 超时中止正常预算路径；这种外层硬杀只用于故障恢复，仍按 unknown 处理。

Worker 的 `sessions.sqlite` 与 `product.sqlite` 均采用短事务，不在 SSE 打开期间持有 SQLite 读事务。云端 Journal adapter 对单条序列化事件设 1 MiB 硬上限；SDK 当前通用 JSON payload 上限为 32 MiB，不足以作为云端 Journal 的事件预算（见 [payload-limits.ts](../../packages/agent-loop-sdk/src/payload-limits.ts)）。大于上限的消息/请求快照和二进制附件必须通过 SDK 支持的不可变 Blob 引用及 Hash 外置；若目标 SDK 版本不能在不改变重放语义的前提下外置，超限输入须明确拒绝，不能静默截断。此限制在云端 SDK conformance 中验证，产品 adapter 不查询或改写 SDK 私有表。WAL 关闭自动 checkpoint，使用显式策略：超过 16 MiB 触发 `PASSIVE` checkpoint；仅在无活动 Run/读者时做 `TRUNCATE`；WAL 达到 64 MiB 高水位时停止接纳新 Run、告警并完成/安全中断现有工作后整理。该 64 MiB 是服务准入上限/高水位，不承诺底层文件系统的绝对物理封顶；Checkpoint 阻塞只影响 Worker 进程，不影响 BFF 的 SSE 心跳与模型 token 转发。实际参数须通过长读者、突发 Journal 写和 WAL 增长测试确认。

### 3.3 取消与中断

- 用户取消先通知 SDK `AgentRun.cancel()`，等待其资源清理结果；Runner Adapter 同时中断活动命令，再按 grace period 终止 sandbox 进程/容器。
- OpenSandbox 命令流必须读到明确的 terminal SSE event 才算结束；连接 EOF 不表示成功。保存 OpenSandbox sandboxId、commandId、Run ID 与 attempt 身份，避免重连后重复执行。
- Sandbox destroy 是异步生命周期操作。服务端记录 `cleanup_pending/cleanup_incomplete`，后台维护只重试销毁，不重试模型调用或未知命令。
- Agent Worker 进程退出时，Journal 中未结算 Run 为中断。首版由同一部署单元监督器确认旧 Worker 已退出，再启动唯一新 Worker 做 Journal/receipt 恢复；这不是多 owner 接管。旧 epoch 的迟到 Draft commit 仍必须被 CAS 拒绝。
- TTL 是基础设施兜底，不是正常清理策略。沙箱超过预算时应用主动 renew；到期后的数据恢复能力取决于产品 checkpoint/可选 snapshot，不能依赖临时容器本身。

### 3.4 浏览器刷新与服务端运行所有权

**刷新后继续运行的关键不是让浏览器保持连接，而是浏览器从一开始就不拥有 Run。** 浏览器只提交意图、读取事件和发送显式取消；Node Agent Worker 在服务端独立执行 Run。关标签页、刷新、电脑休眠或 SSE 断线，都不触发 `AgentRun.cancel()`，也不销毁 OpenSandbox。

```text
浏览器 POST /runs
  → 服务端鉴权、限额、幂等校验
  → 先把 submission 与 clientRequestId 持久化
  → SDK Session 接纳输入，Run/Journal 确认提交
  → API 返回 202 + runId + observationCursor
  → 服务端 Worker 持续驱动 SDK Run 和 OpenSandbox
  → 浏览器断开不影响上述执行
浏览器刷新
  → GET run 状态 / GET events?after=observationCursor
  → 重新订阅同一个 runId，不创建新 Run
```

- API 必须在“submission 已持久化且 SDK 已明确接纳输入”之后才返回包含 `runId` 的 `202 Accepted`。ProductStore 先创建 `accepted_pending` submission（含规范化输入 fingerprint、sessionId、projectId、固定 sourceDraftRevision 和 clientRequestId），SDK `start()` 明确接受后再把 SDK runId 关联并标记 `accepted`。两步之间崩溃时，同一 requestId 返回 `409 SUBMISSION_RECONCILIATION_PENDING` 和查询链接，不返回假 `runId`，也不另建 submission。
- 长时间执行不能放在跟 HTTP 请求同生命周期的 handler、浏览器 Worker、Serverless 请求函数或 SSE 连接回调里。部署一个常驻 Agent Worker 子进程；BFF handler 只负责认证及经 IPC 转发接纳/查询/取消。SSE 关闭仅释放订阅资源。
- 服务端运行期间，持久 Journal 是 SDK 会话事实，产品 Run/submission 表是产品侧接纳与展示状态；同一 Run 的执行权属于唯一 Agent Worker。多副本所需的 owner/epoch 协议不是首版能力。
- `writer_epoch` 与 Draft commit CAS/fencing 是首版必须实现且测试的保护：旧 epoch 的迟到提交必须被拒绝。首版不实现 Project lease 自动续期、多 owner 接管或跨进程 owner directory；schema/接口预留不表示这些能力已启用，也不能据此宣称支持双开/HA。Run lease 使用有界固定期限，覆盖 Run deadline 与清理宽限；超期即 fail closed，拒绝 Draft commit，进入 recovery，而非假定 lease 会续期。
- 未来多副本 profile 才实现 Session owner/epoch lease 续期与接管：旧 owner 续租失败必须停止推进/提交；新 owner 获得更高 epoch 并完成 SDK Journal 与产品收据对账后才可接管。负载均衡粘性会话不能代替 fencing。
- **浏览器刷新保证与进程崩溃保证不同。** 常驻 Worker 和 OpenSandbox 均健康时，刷新本身不影响正在进行的模型请求/命令。若 Agent Worker、数据库或沙箱基础设施崩溃，结果取决于持久化及故障恢复；正在途中的模型请求/命令可能成为 unknown，不能承诺无缝续跑或 exactly-once。SDK 依据 Journal 恢复已知事实，产品依据 `commandId`、`operationId` 和 fencing 对账，未知副作用需明确恢复策略。
- 生产采用常驻容器/Pod 并配置 graceful shutdown：BFF 停止新请求，Worker 停止接纳新 Run、等待有限 drain、结算可确认的 Run、将无法完成的 Run 持久标记为 interrupted/unknown，再按 epoch 释放项目写 lease。平台需要跨重启的恢复协调；它只扫描/对账已持久化的 Session 与 Run，不建立一套平行执行队列。
- 页面刷新后按 runId 查询最终状态；SSE cursor 只属于临时观察流，不是 SDK Journal sequence，也不是权威恢复凭据。观察流只在 Worker 的有界短期环形缓冲仍保留时可续读；cursor 已过期或 Worker 重启造成缺口时，明确返回 gap，并读取当前 Run 状态、Journal terminal 摘要及 Artifact 引用，不伪造缺失 stdout。刷新后的“取消”是新的显式用户动作，不能由页面卸载自动触发。

首版的 `SubmissionReconciler` 在 Agent Worker 子进程启动恢复时运行，不是独立队列：扫描 ProductStore 中 `accepted_pending` 以及 Run 未结算记录，按 `sessionId + clientRequestId` 从 SDK Journal 读取 `run.started` / `run.settled`。若找到 `run.started`，补写其 SDK runId 关联；若同时有 `run.settled`，重建产品最终状态；若有 started 但没有 settled，按 SDK recovery 结果标记 `needs_recovery`，不自动重放外部副作用。只有在获得该 Session 唯一 Journal writer、确认 Journal 中没有对应 started 事件后，才可使用原 clientRequestId 调用 `start()`；SDK 返回 reconciliation-required 时停止并要求显式处理。扫描以 ProductStore pending 索引驱动，不需要 SDK 私有表枚举。首版已有 Journal `read(sessionId)` 可用于受限历史核对；上线前给 Journal 加长度/保留上限，长期分页/快照另列 SDK 工作。

流语义固定为：**SSE 推临时观察（例如 stdout/stderr chunk 和进度）；观察 cursor 只续读该临时流。Runner 输出在 SDK Journal 中只保留权威终态摘要及 Artifact 引用；其他 SDK 会话事实照常由 Journal 持久化。Draft 事实以 ProductStore operation receipt 为准。** 两种流通过 runId 关联但使用不同序号与保留期。产品文案应写“刷新/离开页面后，云端 Run 会继续；服务中断时可恢复已提交状态，实时输出缺口可能无法补回，未知外部副作用可能需要处理”，不能声称 SSE chunk 是持久账本或“任何故障都保证 Agent 无缝继续”。

### 3.5 Node Agent Worker 的进程模型

不是“每个 HTTP 请求启动一个 Agent”，也不是“每个 Run 起一个 Node 进程”。首版一个部署单元监督两个常驻 Node 24 进程；Agent Worker 单独持有多个活跃 Session actor：

```text
SQLite MVP: one deployment unit, two long-lived Node processes
  ├─ BFF process: Fastify auth + validate + HTTP/SSE + bounded local IPC
  └─ Agent Worker process
      ├─ SessionRegistry: bounded Map of live SDK handles (cache only)
      ├─ SDK AgentSession + SQLite Journal: sole session/run execution authority
      ├─ ProductStore + local BlobStore: project/draft/receipt facts
      └─ OpenSandbox client: remote per-Run execution environment

Deferred scale-out profile: API replicas → authenticated owner routing → Agent Workers
                             PostgreSQL ProductStore + PostgreSQL SDK JournalStore
                             shared BlobStore + tested multi-owner fencing
```

- BFF 使用 Node child-process IPC（或权限为仅服务账号可访问的 Unix domain socket），不开放 Worker 公网端口。请求/响应消息必须校验 schema、request ID 与最大字节；SSE chunk IPC 使用有界队列和背压，慢客户端不能无限堆积 Worker 内存。BFF 负责认证后只传服务端生成的 Principal；Worker 对资源再次授权。
- BFF 不打开 `product.sqlite` / `sessions.sqlite`；这些 DB 和 BlobStore 仅由 Worker 进程访问。BFF 的认证 Session 校验不在 SSE 心跳路径重复执行。Worker 同步 DB 写、WAL checkpoint 或 event-loop stall 不阻塞 BFF 心跳；Worker/IPC 故障则明确断流并可重连。
- Session actor 是 Worker 进程中的生命周期管理对象，只缓存该 Session 的 SDK 句柄、Abort/cleanup handle 和订阅句柄；**不是**另一份消息、工具状态、输入队列或文件状态副本。Journal 仍是 SDK 会话事实，产品数据库仍是产品 Draft/Release 事实。
- MVP 只支持 idle Session 的 `start`；Session busy 或 Project 已有 Draft 写入 Run 时返回 `409 SESSION_BUSY`，不自动排队。后续若产品验证确有排队/steer 需求，再直接复用 SDK inbox API 并补充幂等/取消验收，仍不自建第二队列。
- SQLite MVP 没有 owner directory、跨节点 RPC 或多 owner 租约：一个 Agent Worker 进程通过 bounded Map 复用句柄，SDK Journal `openWriter` 保证 Session 级单写者；服务重启后由 Worker 从 Journal 恢复。部署监督器必须保证每部署单元恰好一个 Worker，进程启动锁阻止意外重复启动。数据库文件和 Blob 目录不得被另一部署实例同时挂载写入。
- Draft 是 Project 级共享事实，因此首版明确限制每个 Project 同时只有一个写入 Session/Run。`ProjectWriterLease` 的 `writer_epoch` 和 Draft CAS 是首版有效保护，不能替代 SDK 的 Session Journal writer epoch；旧 epoch commit 必须在 Store 测试中被拒。首版不激活租约续期/多 owner 接管：固定有效期由 Run 上限与清理宽限导出，过期即拒绝提交并进入恢复；不承诺 Worker 双开、自动接管或 HA。只有多 Worker profile 才实现数据库时间驱动续期、owner directory 和失效 owner fencing。
- 输入接纳应由 owner 直接提交到 SDK Journal，再由该 Session 的 SDK coordinator 驱动。产品 submission 记录用于输入身份、审计和跨库对账，不作为独立待执行队列。
- 提交时 owner 不可达或 lease 竞争失败，不返回“已开始”；可返回可重试错误，客户端用相同 `clientRequestId` 重试。若先写产品 submission 后遇到进程故障，恢复扫描只用该 ID 与 SDK Journal 对账，不创建第二条工作队列。
- 进程内 `Map<sessionId, AgentSession>` 只能作为活跃句柄表，并受上限约束；它不是跨副本锁。节点退出后丢弃 Map；监督器确认旧 Worker 结束后，由唯一新 Worker 从 Journal `openSession({ recovery: 'repair' })` 重建。
- 多 Worker profile 可用 PostgreSQL `LISTEN/NOTIFY` 或 Redis Pub/Sub 作可丢失的唤醒提示，但上线前必须有 Journal 会话发现/扫描契约；通知不能成为任务事实或第二队列。首版不引入通知总线。
- 首版 BFF 与 Worker 同属一个部署单元但为独立 OS 进程；只通过受限本机 IPC 通信，不独立扩缩容。不能用会在请求结束后冻结/回收的 Serverless 函数承载活动 Run。

示意装配。这里不使用 `createNodeHost()`：它会创建受 `projectRoot` 限制的本地 `NodeWorkspace`；也不 deep import 未公开的 `AgentHost`。云端直接用 SDK 公共 `createSession/openSession` 并注入绑定租户和 Project 的 `Workspace` adapter。

```ts
import {
  createSession,
  openSession,
  createSQLiteJournal,
  createWorkspaceTools,
} from '@flash/agent-loop/node'

const journal = createSQLiteJournal(config.journalPath) // SDK-owned tables/schema
const productStore = new SqliteProductStore(config.productDbPath)
const blobStore = new LocalBlobStore(config.blobDirectory, config.maxBlobBytes)
const sessions = new Map<string, Promise<AgentSession>>() // capacity-limited active SDK handles only

async function getOrOpenSession(
  input: AuthorizedRunInput & { projectWriterLease: ProjectWriterLease },
): Promise<AgentSession> {
  const key = `${input.tenantId}:${input.projectId}:${input.sessionId}`
  const existing = sessions.get(key)
  if (existing) return existing // 同进程 single-flight，重复 HTTP 请求不重复 open writer
  const opening = (async () => {
    const lease = input.projectWriterLease
    try {
      const workspace = await productWorkspaceFactory.create({
        projectId: input.projectId,
        tenantId: input.tenantId,
        productStore,
        blobStore,
      })
      const model = await modelResolver.resolve(input.providerConfigRef) // secret remains in trusted process memory
      const options = {
        sessionId: input.sessionId,
        model,
        modelId: input.modelId,
        journal,
        tools: [
          ...createWorkspaceTools(workspace),
          ...createProductTools({
            projectId: input.projectId,
            tenantId: input.tenantId,
            productStore,
            sandbox: openSandboxAdapter,
          }),
        ],
        authorize: createProjectToolPolicy({
          userId: input.userId,
          projectId: input.projectId,
          lease,
        }),
        limits: productRunLimits,
        context: productContextPolicy,
      }
      const session = input.isNewSession
        ? await createSession(options)
        : await openSession(options)
      session.onClosed(() => { sessions.delete(key) })
      return session
    } catch (error) {
      await productStore.releaseProjectWriter(lease)
      throw error
    }
  })()
  sessions.set(key, opening)
  try {
    return await opening
  } catch (error) {
    if (sessions.get(key) === opening) sessions.delete(key)
    throw error
  }
}

// API awaits session.start() acceptance only. It does not await run.result.
const session = await getOrOpenSession({
  ...authorizedInput,
  projectWriterLease: submission.projectWriterLease,
})
const run = await session.start({ text, clientRequestId })
void settleAndCleanup(run.result, {
  runId: run.id,
  session,
  sandboxRegistry,
  productStore,
})
return { status: 202, runId: run.id }
```

上述代码刻意显示依赖流和 SDK 公共入口；缺省模型、Project Workspace、Tool policy、lease manager 都必须在服务端装配。此片段省略句柄容量准入：Map 必须有固定上限，只可淘汰已关闭或 ready、无 Run 且无订阅的 idle Session；否则拒绝新 Session，不淘汰活动句柄。多实例部署时不能拿示例内 `Map` 当 owner directory 或分布式锁；SQLite 首版只允许一份 Agent Worker 实例。产品 lease 与 SDK `JournalStore.openWriter()` 是双重防护，两者任何一步失败都不接受 Run；release lease 时按 owner + epoch 条件释放。真实实现的 SDK package types 必须通过 TypeScript 编译验证；本代码略去 `createSession` / `openSession` options 共用类型和 SessionMetadata 创建/读取。

### 3.6 高并发与背压

MVP 只在单 Agent Worker 子进程内并发，不做横向扩展；同一 Session 由 SDK 保持单写者，同一 Project 同时只允许一个 Draft 写入 Run。

```text
HTTP handler          异步快速返回；不等待 AgentRun.result
Active runs           Worker 进程内 semaphore + 固定上限
Sandbox create/run    Worker 进程内 semaphore + lifecycle/API deadline
Provider requests     provider/model 并发、token、费用与超时上限
```

- 首版检查 IP/请求体/附件大小、每用户活动 Run 和进程全局活动 Run；容量满立即 `503 + Retry-After`，Session/Project busy 返回 `409`，不维护等待队列。
- Sandbox 创建、命令、文件传输各自设并发闸门、deadline、最大输出/文件字节；控制面调用只对安全幂等操作做有界退避。命令流未收到 terminal event 不视为成功。
- 为单 Run 设置 CPU/RSS、PID、磁盘、文件数、日志和墙钟时间上限；模型 token/USD/step 预算由 SDK Loop 在安全边界终止并结算。主机监控 BFF/Worker 各自的 event-loop lag、RSS、SQLite busy/commit latency；Worker 资源超限才触发停止接纳、协作取消和 Sandbox 清理。
- 多租户公平调度、跨节点全局租约、Redis/数据库通知、HPA/自动扩缩容和独立 QPS 账本延后，待多 Worker Journal 与 fencing 实现后再设计。

容量初算可用 Little 定律：

$$
C_{active} \approx \lambda_{accepted} \times W_{run}
$$

其中 $\lambda_{accepted}$ 是已接纳 Run 到达率，$W_{run}$ 是 Run 平均占用执行槽的时长；再以压力测试得到的单槽 CPU/内存与 Sandbox 资源估算最大值，最终取 Agent、Sandbox 节点、Provider 配额三者的最小容量。队列等待或模型交互等待如果持有 Session 执行权，也计入 $W_{run}$；因此需要真实负载数据，不应只用代码执行时间估算。

例：若峰值接纳速率为 $0.5$ Run/s，平均占槽 $40$ s，则理论约需 $20$ 个并发活动槽；实际目标还需乘以突发/故障余量，并受租户配额和底层 Provider/Sandbox 上限约束。这个例子仅说明估算方法，不是本产品容量承诺。

### 3.7 一次请求的业务逻辑与关键代码

执行一个输入的服务端顺序固定为：

```text
HTTP middleware: 接入用户系统提供的认证上下文 → 得到可信 userId
→ ProjectService: 校验 user 对 project 有 edit 权
→ Admission: 限流、检查容量/租户额度
→ ProductStore: 按 (sessionId, clientRequestId) 建立/查重 submission
→ SessionRegistry: 打开当前唯一 owner 持有的 SDK AgentSession
→ AgentSession.start(input): SDK 原子接纳并启动 Run
→ 保存 runId 关联并返回 202
→ 后台观察 run.result；投影最终状态、结算并安排 sandbox 清理
```

Fastify handler **不等待** `run.result`，也不自己调用模型/工具。下面为接口示意代码，`modelResolver`、`authorizeProject` 和数据库事务由下文 Ports 注入；主要展示同步/异步边界：

```ts
fastify.post<{ Params: { projectId: string }; Body: StartRunBody }>(
  '/api/cloud/projects/:projectId/runs',
  { preHandler: [requireVerifiedUser, validateBody(startRunSchema)] },
  async (request, reply) => {
    // projects/runs 是本机 IPC client；Worker 再次执行资源授权。
    const accepted = await agentWorker.acceptRun({
      principal: request.auth,
      projectId: request.params.projectId,
      sessionId: request.body.sessionId,
      clientRequestId: request.body.clientRequestId,
      input: { text: request.body.text, attachments: request.body.attachments },
    })

    return reply
      .code(202)
      .send({ runId: accepted.runId, observationCursor: accepted.observationCursor })
  },
)

class CloudRunService {
  constructor(
    private readonly store: ProductStore,
    private readonly sessions: SessionRegistry,
    private readonly observations: RunObservationReader,
    private readonly logger: {
      error(fields: Record<string, unknown>, message: string): void
    },
  ) {}

  async accept(
    input: AuthorizedRunInput,
  ): Promise<{ runId: string; observationCursor: number }> {
    // 1) 先持久化意图；同一 requestId+fingerprint 返回已有结果，不同内容复用 ID 是 409。
    const submission = await this.store.createSubmission(input)
    if (!submission.created && submission.existing.runId) {
      return {
        runId: submission.existing.runId,
        observationCursor: await this.observations.currentCursor(input.sessionId),
      }
    }
    if (!submission.created) {
      // 之前已写 submission 但尚无 runId：恢复协调必须先查 Journal，不能直接再次 start。
      throw new ConflictError('SUBMISSION_RECONCILIATION_PENDING')
    }

    // 2) Registry 只打开/复用 SDK Session，不负责调度 Run。
    const session = await this.sessions.getOrOpen({
      ...input,
      projectWriterLease: submission.projectWriterLease,
    })
    // 游标只锚定临时观察流，不是 Journal sequence 或持久账本。
    const observationCursor = await this.observations.currentCursor(input.sessionId)

    // 3) SDK 明确接纳输入后，保存 runId 与游标关联；结果 Promise 在服务端继续运行。
    const run = await session.start({
      ...input.input,
      clientRequestId: input.clientRequestId,
    })

    await this.store.linkAcceptedRun({
      submissionId: submission.id,
      runId: run.id,
    })
    void run.result
      .then(
        async (result) => {
          await this.store.settleRun({ runId: run.id, result })
          await this.store.releaseProjectWriter(submission.projectWriterLease)
        },
        async (error) => {
          await this.store.markRunInterrupted({
            runId: run.id,
            errorCode: safeErrorCode(error),
          })
          await this.store.releaseProjectWriter(submission.projectWriterLease)
        },
      )
      .catch((error) =>
        this.logger.error(
          { runId: run.id, error: safeErrorCode(error) },
          'run settlement write failed',
        ),
      )

    // 注意：产品记录与 SDK Journal 是不同持久化边界；若 linkAcceptedRun 失败，
    // 必须靠 clientRequestId 从 Journal 对账，不能再次 start 一个新意图。
    return {
      runId: run.id,
      observationCursor,
    }
  }
}
```

代码是分层示意，不是可直接复制运行的文件；生产实现要补 SQL transaction、request Schema、异常到 HTTP 状态映射及 shutdown。BFF 通过本机 IPC 将认证 middleware 创建的 Principal 转给 Worker；Worker 仍须验证 Project/Session 归属，不能信任 Body 的 userId；同一 `clientRequestId` 的 fingerprint 必须持久且唯一。

当前 SDK `JournalStore` 暴露 `read(sessionId)`，整本读取不适合长 Journal 的恢复对账。云端实现前要用 TDD 给 SDK 增加受支持的分页读取能力（例如 `readAfter(sessionId, sequence, limit)`），用于 Journal 恢复/历史读取；它不用于 SSE stdout 重放。Run 结果由 `AgentRun.result` 返回，SDK observations 和 Runner 的 stdout/stderr chunk 进入独立的临时观察 broker。产品 `SessionRegistry` 只负责 open/复用 SDK Session 与 owner 生命周期；它不能覆盖 `start/close/...`、不能自行 loop，也不能保存一份消息镜像。`RunObservationReader` 的 cursor 属于有界观察流；SDK Journal sequence 仅用于恢复权威事实，产品 `cloud_runs` 不复制 Journal cursor。

```ts
export interface RunObservationReader {
  currentCursor(sessionId: string): Promise<number>
  readAfter(input: {
    sessionId: string
    runId: string
    cursor: number
  }): AsyncIterable<ObservationEnvelope>
}
```

`ObservationEnvelope` 只承载有大小上限的临时 stdout/stderr chunk、状态/进度及 cursor gap 标记；短期环形缓冲不属于持久账本，容量满时丢弃最旧 chunk 并标记 gap，不阻塞 Agent Loop。SSE 重连 cursor 指向该观察流；游标过期后，客户端获取 Run 状态、Journal terminal 摘要及 Artifact 引用，不从 Journal 拼造丢失的 chunk。Worker 只把完整 terminal 摘要、退出状态和 Artifact 引用提交 Journal。

## 4. 云端工作区与提交语义

### 4.1 权威事实与沙箱工作副本

对象存储保存 SHA-256 内容寻址 Blob；产品数据库保存不可变 revision manifest、当前 Draft revision 指针、事务收据与权限。每次提交产生完整文件映射快照（Blob 内容本身去重），Run 持久固定 `sourceDraftRevision + manifestHash`；Sandbox 启动时获取该快照的只读基线，变更保存在独立工作目录。任何模型可见的文件结果在用户产品状态中生效前，都必须经可信 Agent Control Plane 校验并提交。

初始实现优先采用逐次 `write_files/edit_file` 由产品 Workspace 持久化并同步到 sandbox；不向模型暴露任意 shell 写入项目源文件的工具。提交候选差异的事实来源是固定 Draft revision manifest 的允许路径白名单，以及可信 Workspace 工具逐次写入的 Run-scoped operation ledger（含 operationId、旧/新 Hash、字节数和 Blob 引用）。仅 ledger 中有收据且符合 manifest/路径策略的变更可进入 CAS commit。

Sandbox 内构建/测试可能创建缓存、`node_modules` 或任意未记账文件；这些文件不从全目录扫描生成提交项。全目录扫描只做对账告警：发现 ledger 之外变更时标记 `unaccounted_workspace_changes`，报告路径摘要并隔离/忽略，不把它们提交为 Draft。MVP 不向模型开放任意 shell 写源文件；固定命令的产物目录排除在 Draft 白名单外。若以后开放对源目录的命令写入，必须先增加受控文件代理/写入账本，不能把扫描差异当作可信写入记录。

### 4.2 Draft commit 协议

```text
读取 expectedDraftRevision + projectWriterEpoch + sessionId
→ 在临时 sandbox workspace 执行
→ 导出规范化变更清单（路径、旧 hash、新 hash、字节数）
→ 校验预算、路径、内容与 Run 归属
→ 将新 Blob 写入对象存储（内容不可变）
→ 产品 DB 事务校验 epoch/revision 并写 draftFiles + revision + operation receipt
→ 返回 committed receipt
```

DB 提交成功而响应丢失时，使用 `operationId` 查询原 receipt；不能重复分配新 revision。事务原子创建下一份完整 revision manifest、推进 Project 当前 Draft 指针并写 receipt；旧 manifest 保留到显式保留策略允许回收。对象存储若先写入后事务失败，Blob 是暂不可达垃圾，由可达性回收处理，不能为了“原子提交”假装对象存储和 DB 有跨系统事务。

### 4.3 持久化接口：上层只依赖 Port

抽象边界以**领域能力接口**为主，而不是把 ORM/SQL/文件路径抽象成一个万能 `Database`。所有服务构造函数仅接收这些接口；SQLite、PostgreSQL、S3/OSS 等实现均放服务端 adapters。切换一个已实现并通过契约测试的 adapter 时，业务 service、API route、Agent Worker 不应因供应商 SDK/SQL 变化而改写；仍需更换 composition root/config，并完成该 adapter 的 schema migration、契约测试、事务语义与安全审查。接口不是“换实现完全零工作”的承诺。

```ts
export interface ProductStore {
  createProject(input: {
    ownerUserId: string
    name: string
    draft: DraftSeed
  }): Promise<Project>
  getOwnedProject(userId: string, projectId: string): Promise<Project | null>
  createSubmission(input: SubmissionInput): Promise<SubmissionAdmission>
  findSubmissionByRequest(input: {
    projectId: string
    sessionId: string
    clientRequestId: string
  }): Promise<Submission | null>
  linkAcceptedRun(input: { submissionId: string; runId: string }): Promise<void>
  settleRun(input: { runId: string; result: RunResult }): Promise<void>
  markRunInterrupted(input: { runId: string; errorCode: string }): Promise<void>
  commitDraft(input: DraftCommit): Promise<DraftCommitReceipt>
  getRun(runId: string): Promise<CloudRun | null>
  setRunState(input: RunStateChange): Promise<void>
  releaseProjectWriter(lease: ProjectWriterLease): Promise<void>
}

export type SubmissionAdmission =
  | {
      created: true
      id: string
      projectWriterLease: ProjectWriterLease
    }
  | {
      created: false
      existing: Submission
    }

export interface BlobStore {
  put(input: { bytes: Uint8Array; contentType: string }): Promise<BlobRef>
  get(ref: BlobRef): Promise<{ bytes: Uint8Array; contentType: string } | null>
  delete(ref: BlobRef): Promise<void>
  has(ref: BlobRef): Promise<boolean>
}

export interface AuthorizationService {
  requireProjectAccess(input: {
    userId: string
    projectId: string
    permission: 'read' | 'edit' | 'delete'
  }): Promise<Project>
}

export interface ProjectWriterLease {
  projectId: string
  sessionId: string
  ownerId: string
  epoch: number
  expiresAt: number
}

export interface SessionRegistry {
  getOrOpen(
    input: AuthorizedRunInput & { projectWriterLease: ProjectWriterLease },
  ): Promise<AgentSession>
  cancel(input: {
    sessionId: string
    runId: string
    userId: string
  }): Promise<void>
  closeProject(projectId: string): Promise<void>
}

export interface JournalEventReader {
  readAfter(
    sessionId: string,
    sequence: number,
    limit: number,
  ): Promise<readonly JournalEvent[]>
}
```

`commitDraft()` 在一个 SQLite 事务内 CAS 检查 `expectedRevision + projectWriterEpoch + sessionId`、检查 `operationId` 幂等 receipt、更新 Draft 文件指针/新 revision、写入 receipt。SDK Journal 自己另外校验 Session owner epoch。接口返回业务结果，不暴露连接或事务句柄。`BlobStore.put()` 先保存不可变内容并返回 `{ hash, bytes, contentType }`；随后 DB commit 引用该 hash。替换文件是 put 新内容并提交新引用；删除文件是提交删除/移除引用，旧 Blob 只有在引用扫描确认不可达后由 GC 调用 `delete()`。不得原地改写同一个 hash 内容，也不得先删除旧 Blob 再提交新指针。邮件发送 Port 由 [19：云端用户系统](19-cloud-user-system.md) 所属服务提供，不属于 Agent/Project Store 接口。

SDK Journal 另用 SDK 自有 `JournalStore` 接口。它和 `ProductStore` 是两种契约；SDK Journal 通过 `createSQLiteJournal(stateDir/sessions.sqlite)` 实现，不能为了统一接口而把 SDK 私有表纳入产品 repository。初版建议数据库文件分离：`auth.sqlite`（Better Auth 表）、`product.sqlite`（产品用户关联/Project/Draft/Run/lease/receipt）、`sessions.sqlite`（SDK Journal）。三者不具备跨文件 ACID，`clientRequestId`、`operationId` 与 reconciliation 保证可恢复，不谎称原子跨库事务。

```ts
export interface BlobRef {
  readonly hash: string // sha256 hex
  readonly bytes: number
  readonly contentType: string
}

export interface DraftCommit {
  projectId: string
  sessionId: string
  expectedRevision: string
  projectWriterEpoch: number
  operationId: string
  changes: readonly (
    | { path: string; blob: BlobRef }
    | { path: string; delete: true }
  )[]
}

export interface DraftCommitReceipt {
  operationId: string
  revision: string
  duplicate: boolean
  committedPaths: readonly string[]
}
```

### 4.4 SQLite + 本地文件实现（首个可运行 adapter）

#### 产品 SQLite schema

Better Auth 管理其自身表；产品数据库仅建业务表。以下为最小结构示意，生产 migration 要加 CHECK、索引、创建/更新时间和长度上限。产品库仍不建立 Better Auth 跨文件外键：

```sql
PRAGMA foreign_keys = ON;
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  draft_revision TEXT NOT NULL,
  writer_owner TEXT,
  writer_session_id TEXT,
  writer_epoch INTEGER NOT NULL DEFAULT 0,
  lease_expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX projects_owner_updated ON projects(owner_user_id, created_at DESC);
CREATE TABLE cloud_sessions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, state TEXT NOT NULL,
  created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL,
  UNIQUE(project_id, id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
CREATE TABLE draft_revisions (
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  parent_revision_id TEXT,
  manifest_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, revision_id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, parent_revision_id)
    REFERENCES draft_revisions(project_id, revision_id)
);
CREATE TABLE draft_revision_files (
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  path TEXT NOT NULL,
  blob_hash TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  PRIMARY KEY (project_id, revision_id, path),
  FOREIGN KEY (project_id, revision_id)
    REFERENCES draft_revisions(project_id, revision_id) ON DELETE CASCADE
);
CREATE TABLE submissions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, session_id TEXT NOT NULL,
  client_request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
  input_json TEXT NOT NULL, state TEXT NOT NULL, run_id TEXT,
  source_draft_revision TEXT NOT NULL, source_manifest_hash TEXT NOT NULL,
  writer_epoch INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(project_id, session_id, client_request_id),
  UNIQUE(project_id, id),
  FOREIGN KEY (project_id, session_id)
    REFERENCES cloud_sessions(project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, source_draft_revision)
    REFERENCES draft_revisions(project_id, revision_id)
);
CREATE TABLE cloud_runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, session_id TEXT NOT NULL,
  submission_id TEXT NOT NULL UNIQUE, state TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, session_id)
    REFERENCES cloud_sessions(project_id, id),
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, submission_id)
    REFERENCES submissions(project_id, id)
);
CREATE TABLE sandbox_attempts (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL, attempt_number INTEGER NOT NULL,
  state TEXT NOT NULL, sandbox_id TEXT, create_intent_at INTEGER NOT NULL,
  last_reconciled_at INTEGER,
  UNIQUE(run_id, attempt_number),
  FOREIGN KEY (run_id) REFERENCES cloud_runs(id) ON DELETE CASCADE
);
CREATE TABLE draft_operations (
  project_id TEXT NOT NULL, operation_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
  receipt_json TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(project_id, operation_id),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);
```

`createSubmission()` 在同一 `BEGIN IMMEDIATE` 事务内先按 `(project_id, session_id, client_request_id)` 查幂等键；相同 fingerprint 返回原 submission，不同 fingerprint 返回 `409 IDEMPOTENCY_KEY_REUSED`。新请求才确认 Project 无有效 Draft writer、递增 `writer_epoch` 并写 owner/session/expiry，最后读取当前 manifest 并持久化输入及快照引用；已有未过期项目写者则返回 `409 PROJECT_BUSY`。Run 终结且 Draft commit/放弃决策完成后，按 owner+epoch 条件释放 Project writer。状态主路径为 `accepted_pending → accepted → running → settled`，另有 `needs_recovery/rejected`；Run 的预算终态投影可为 `budget_exceeded`，保留对应 SDK structured stop reason。所有这些状态只是接纳/展示投影，不替代 SDK Journal。启动恢复查询 `accepted_pending` 与未结算 submission，通过 SDK 公共 Journal reader 按 session 和 request ID 对账，再补写 `run_id` / 状态。submission 中保存 Run 输入需要的字段，应加密敏感附件/提示或只存不可变 Blob 引用，并按产品数据保留策略删除。`cloud_sessions` 仅为产品侧 sessionId→project/user 授权及恢复索引，不复制 Journal 内容。由于当前 SDK `openSession()` 全量读取 Journal，首版必须设经过负载验证的 Session 历史上限；到上限后停止向该 Session 接纳新输入，引导创建新 Session，不做未经 SDK 支持的私有表裁剪。具体阈值作为 C2/C5 的性能门槛确定。

Sandbox 创建同样采用两步协议：先在 ProductStore 插入 `sandbox_attempts(state='create_pending', id=attemptId)`，再调用 OpenSandbox create 时附带该 `attemptId` 的 metadata/label，成功后写回 sandboxId 并标记 ready。若 create 超时，先按 attemptId 查询；若目标 OpenSandbox 版本不能按 metadata 查找或不能可靠实现幂等，则状态保留 `create_unknown`，禁止自动再次 create，交由人工/后台 inventory 对账后关闭或确认不存在再重试。标签不是 OpenSandbox 幂等保证，必须以版本探针验证查询语义。

避免重复维护 Better Auth 的核心 user schema。由于 `auth.sqlite` 与 `product.sqlite` 是两个文件，SQLite 不支持跨文件外键；产品表把 `owner_user_id` 保存为 Better Auth `user.id` 的 opaque ID，账号删除由 `AccountDeletionService` 协调，所有服务仍需验证当前用户身份。若以后将两类表放进同一库，再由该具体 adapter 添加 FK migration。`ProductStoreSqlite` 私有实现持有连接和 prepared statements；所有 SQL 使用绑定参数。产品写事务使用 `BEGIN IMMEDIATE`，提交后才返回 receipt；连接打开时配置 `foreign_keys=ON`、`journal_mode=WAL`、合适的 `synchronous` 与 `busy_timeout`。SQLite 单文件只允许一个服务实例写；不要多个容器挂载同一普通网络文件系统 SQLite 文件。

`commitDraft()` 的 SQLite 事务关键路径示意（省略完整 manifest 克隆 SQL）：

```ts
async commitDraft(command: DraftCommit): Promise<DraftCommitReceipt> {
  validateDraftCommit(command); // path/hash/size/duplicate path checks before transaction
  const fingerprint = sha256(stableJson(command));
  this.db.exec("BEGIN IMMEDIATE");
  try {
    const previous = this.readOperation(command.projectId, command.operationId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new ConflictError("OPERATION_ID_REUSED");
      this.db.exec("COMMIT");
      return { ...previous.receipt, duplicate: true };
    }

    const project = this.readProject(command.projectId);
    if (!project.leaseExpiresAt || project.draftRevision !== command.expectedRevision ||
      project.writerSessionId !== command.sessionId ||
      project.writerEpoch !== command.projectWriterEpoch ||
      project.leaseExpiresAt <= Date.now())
      throw new ConflictError("DRAFT_FENCED_OR_STALE");

    const nextFiles = this.copyRevisionManifest(project.draftRevision);
    for (const change of command.changes) {
      if ("delete" in change) nextFiles.delete(change.path);
      else nextFiles.set(change.path, change.blob);
    }
    const revision = hashRevision(project.draftRevision, command.operationId, command.changes);
    this.insertImmutableRevision({ projectId: command.projectId, revision, nextFiles });
    this.updateProjectDraftRevision(command.projectId, revision);
    const receipt = { operationId: command.operationId, revision, duplicate: false,
      committedPaths: command.changes.map(change => change.path) };
    this.insertOperation({ projectId: command.projectId, operationId: command.operationId,
      fingerprint, receipt });
    this.db.exec("COMMIT");
    return receipt;
  } catch (error) {
    this.db.exec("ROLLBACK");
    throw error;
  }
}
```

事务中只做本地 SQL 和确定性校验，不等待 Blob 网络/磁盘 I/O、模型、OpenSandbox 或邮件。Blob 已在事务前落盘，事务失败留下的文件由 GC 清理；若事务提交但 HTTP 响应丢失，operation receipt 让重试返回同一 revision。

#### 本地文件 BlobStore

本地存储目录固定在部署配置，如 `CLOUD_DATA_DIR/blobs/sha256/ab/<hash剩余部分>`；路径只由 SHA-256 计算，不采用用户提供文件名。`put` 计算 hash、大小预算后写入同目录唯一临时文件（`wx`、权限 `0600`），flush 后用 `link()` 原子发布且不覆盖已有对象；并发同内容写入会核验后幂等返回。`get` 使用 `O_NOFOLLOW` 并重新核对 hash/大小；`delete` 删除指定 hash 文件，ENOENT 视为已删除。用户可见“修改/删除文件”由 Draft DB 指针操作实现，不直接原地覆盖/任意路径 unlink。启动时由可达性 GC 找出无数据库引用的 hash 并延迟回收。当前实现见 [LocalBlobStore](../../packages/cloud-agent-service/src/local-blob-store.ts)。

本地 Blob adapter 的真实边界：同目录硬链接发布在单文件系统内原子创建新目录项，但不与 SQLite 形成共同事务；断电可能留临时文件或孤儿 Blob，由启动清理和 GC 回收。生产挂载必须持久卷/备份；扩展到多机时要换共享对象存储 adapter，而不是共享本地路径。

关键本地实现示意（不含完整错误映射与流式大文件处理）：

```ts
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, link, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export class LocalBlobStore implements BlobStore {
  constructor(
    private readonly root: string,
    private readonly maxBytes: number,
  ) {}

  async put({
    bytes,
    contentType,
  }: {
    bytes: Uint8Array
    contentType: string
  }): Promise<BlobRef> {
    if (bytes.byteLength > this.maxBytes) throw new Error('BLOB_TOO_LARGE')
    const hash = createHash('sha256').update(bytes).digest('hex')
    const target = this.pathFor(hash)
    await mkdir(dirname(target), { recursive: true })
    const temporary = `${target}.${randomUUID()}.tmp`
    try {
      const file = await open(temporary, 'wx', 0o600)
      try {
        await file.writeFile(bytes)
        await file.sync()
      } finally {
        await file.close()
      }
      // link 不覆盖已存在的 hash 路径；EEXIST 时需读取并核验已有内容。
      await link(temporary, target)
      await unlink(temporary)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      if (!(await this.has({ hash, bytes: bytes.byteLength, contentType })))
        throw error
    }
    return { hash, bytes: bytes.byteLength, contentType }
  }

  async get(ref: BlobRef) {
    const bytes = await readFile(this.pathFor(ref.hash)).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    })
    if (!bytes) return null
    const actualHash = createHash('sha256').update(bytes).digest('hex')
    if (actualHash !== ref.hash || bytes.byteLength !== ref.bytes)
      throw new Error('BLOB_INTEGRITY_ERROR')
    return { bytes: new Uint8Array(bytes), contentType: ref.contentType }
  }

  async delete(ref: BlobRef) {
    await unlink(this.pathFor(ref.hash)).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    })
  }

  async has(ref: BlobRef) {
    try {
      return (await stat(this.pathFor(ref.hash))).size === ref.bytes
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  private pathFor(hash: string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('INVALID_BLOB_HASH')
    return join(this.root, 'sha256', hash.slice(0, 2), hash.slice(2, 4), hash)
  }
}
```

示例突出简单 local adapter 的完整 CRUD；正式大文件实现需改为流式 Hash/写入，不允许一次读入任意大 `Uint8Array`。本地写文件仍需处理磁盘满、权限、并发、临时文件清理和 startup orphan cleanup；对象元数据的可信 `contentType` 由受信 DB manifest 提供，不能信任请求方传入的 HTTP Content-Type。

Composition root 是唯一选择实现的位置：

```ts
const stores = {
  products: new SqliteProductStore(config.productSqlitePath),
  blobs: new LocalBlobStore(config.blobDirectory, config.maxBlobBytes),
}
const app = createCloudApplication({
  stores,
  auth,
  emailSender,
  sandbox,
  providerResolver,
})
```

切换至已实现的 `ProductStorePostgres(pool)` 与 `S3BlobStore(client, bucket)` 时，业务层仍依赖同一 Port；但必须新增/迁移 adapter、配置 composition root、运行 Store contract tests，并复核 PostgreSQL 事务隔离、并发 fencing、对象 ACL 和 SDK JournalStore conformance。Better Auth adapter 与 SDK JournalStore 也各自独立替换。SQLite 文件布局、对象目录、SQL row 和 SDK 私有 Journal schema 都不能泄露到业务层。

### 4.5 推荐身份与数据模型增量

| 实体/字段                                         | 用途                                            |
| ------------------------------------------------- | ----------------------------------------------- |
| `cloudUserId` / `tenantId`                        | 云端身份与租户隔离；所有读写均按授权上下文过滤  |
| `cloudProjectId`                                  | 云端 Project 身份；与本机 Project ID 不自动等价 |
| `draftRevision` / `contentHash`                   | 输入快照固定点与 CAS                            |
| `agentSessionId` / `runId` / `clientRequestId`    | SDK 会话、执行与输入幂等关联                    |
| `writerOwner` / `writerEpoch` / `leaseExpiresAt`  | 单写者所有权及旧进程 fencing                    |
| `sandboxId` / `sandboxExpiresAt` / `sandboxState` | 基础设施资源映射；不作为业务状态权威            |
| `sandboxAttemptId` / `commandId`                  | 外部命令幂等与状态对账                          |
| `operationId` / `receipt`                         | Draft 文件变更与结果提交的幂等事实              |
| `providerConfigRef`                               | 凭据引用，不含真实密钥                          |

Journal 需要持久化适配器。当前 NodeHost 的 SQLite 可用于本地开发/单实例验证，**不能把单机 SQLite 文件宣称为多副本云端持久层**。生产路径需验证/实现符合 SDK `JournalStore` 与事务契约的 PostgreSQL adapter，或者明确单活 Agent 服务 + 持久卷的阶段性限制；不得让每个 API 副本各自使用内存/本地 SQLite 作为会话真相。

## 5. OpenSandbox 集成边界

### 5.1 产品适配器

产品 Core 定义窄接口，避免产品代码依赖 OpenSandbox 的具体 HTTP DTO：

```ts
interface RemoteExecutionSandbox {
  create(
    input: CreateRunSandbox,
  ): Promise<{ sandboxId: string; expiresAt: number }>
  waitUntilReady(sandboxId: string, signal: AbortSignal): Promise<void>
  writeFiles(sandboxId: string, files: readonly SandboxFile[]): Promise<void>
  runCommand(
    sandboxId: string,
    command: ApprovedCommand,
  ): AsyncIterable<SandboxEvent>
  readFiles(
    sandboxId: string,
    paths: readonly string[],
  ): Promise<readonly SandboxFile[]>
  inspect(sandboxId: string): Promise<SandboxStatus>
  renew(sandboxId: string, expiresAt: number): Promise<void>
  destroy(sandboxId: string): Promise<void>
}
```

实现放服务端 infrastructure adapter，通过 OpenSandbox TypeScript SDK（或基于官方 OpenAPI 生成的薄客户端）访问 Lifecycle API、端点发现和 `execd`。锁定 SDK/API spec 版本；SDK 负责协议适配，产品负责权限、项目绑定、命令 allowlist、预算、receipt 和恢复。不要在浏览器端安装此 SDK。

MVP 命令契约不接受模型生成的 shell 字符串。当前输入为 `{ operation: 'check' | 'build' | 'test' }`；adapter 分别映射为固定 argv `npm run check`、`npm run build`、`npm test`，不拼接 shell，也不接受模型提供的 executable、参数或 cwd。项目自身的 npm script 仍是不可信代码，只能在本次隔离 Sandbox 内运行。工作目录固定为本次 Run workspace；环境变量只来自 allowlist；禁止任意 cwd、任意 executable、包管理器安装和继承宿主环境。每操作有 deadline、stdout/stderr 字节上限、文件数量/总字节上限，超限即终止并记录明确结果。若未来确需通用终端，这是新的安全功能，不属于 MVP。

OpenSandbox 当前采用控制面与数据面分离：生命周期 API 创建/查询/续租/暂停/恢复/销毁 sandbox；命令、文件传输通过 `execd` 端点直接进入数据面。生产端点需调用 lifecycle `GET /v1/sandboxes/{sandboxId}/endpoints/{port}` 获取路由地址及必需 headers；不能猜测端口/host，不能把 Lifecycle API Key 转发给 sandbox endpoint。Kubernetes 场景由 Ingress Gateway 提供数据面路由。

### 5.2 创建策略

首期推荐**按 Run 新建 sandbox**，减少跨 Run 残留与租约错配；Agent Run 遵循当前产品整次运行 10 分钟预算，Sandbox TTL 初始设为 12 分钟（包含启动与有界清理宽限），另设 15 分钟绝对上限，需经负载测试确认。结束后立即清理；超过预算不无限续期。只支持 C1 实际验收通过的一个 backend，不把 Docker、Kubernetes 容器和 Firecracker 都当成首版兼容目标。

- 起始环境采用固定小型 Node 24 运行镜像，预装必要运行时和固定校验工具，不给 sandbox 动态安装全网任意依赖。
- CPU、内存、PID、磁盘、文件数、单文件/总输入输出、并发命令都有服务端上限；实际资源值在负载测试后定，不用容器默认值冒充预算。
- 镜像按 digest 锁定，非 root、只读根文件系统（可写工作区除外）、drop capabilities、seccomp；依据可用后端选择容器加固或 VM 隔离。OpenSandbox 支持 Docker 单机开发、Kubernetes 容器后端及 Fast Sandbox Firecracker 路径；各后端安全强度与可用特性必须分别验收。
- 初期不使用预热池以缩小租户数据串扰面。若之后启用 pool，必须确保 sandbox 工作目录、环境变量、Vault、文件和运行时状态在移交前全部重置；OpenSandbox Vault 文档说明预热 BatchSandbox Pool 与 Credential Vault 有不兼容限制。
- 暂不使用 Pause/Resume/Snapshot 作为会话持久化；若为了降低冷启动引入快照，快照中不得残留租户密钥、会话 token、用户数据或网络连接，并要测试跨版本恢复。

### 5.3 网络与凭据

默认关闭沙箱出网：创建 sandbox 时使用 default-deny `networkPolicy`；只允许确有必要的固定目标与端口。工具与包安装采用预置镜像/离线依赖目录，不通过“开放互联网”修复构建失败。入站也默认不公开 sandbox 任意端口；需要浏览器预览时通过受信代理发短时、只读、绑定 Run 的 URL，另行评审。

模型 API 由可信 Agent 进程中的 Provider adapter 访问，sandbox 不直接调用模型。MVP 不使用 Credential Vault。未来若需要沙箱访问外部 API：必须确认当前 OpenSandbox 版本的 egress/Vault 后端组合、默认拒绝策略、TLS/端口限制、适用隔离类型和凭据生命周期；密钥由可信控制面写入 Vault，sandbox 仅拿占位环境变量。不要把 Vault 描述成万能 Secret Manager：官方文档列出的 Vault 条件与运行后端有明确限制，且 Vault 变更/暂停恢复有不同持久语义。

## 6. Agent 服务/API

云端 Agent API 使用 [19：云端用户系统](19-cloud-user-system.md) 提供的认证上下文及 CSRF/Origin 防护，不暴露 OpenSandbox 原生 API：

| 产品 API                                             | 行为                                                                        |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `POST /api/cloud/projects`                           | 显式创建云端 Project / 上传初始化内容                                       |
| `GET /api/cloud/projects`                            | 仅列出当前认证用户拥有的 Project                                            |
| `POST /api/cloud/projects/:id/sessions`              | 创建或打开受授权的 SDK Session                                              |
| `POST /api/cloud/projects/:id/runs`                  | 只接纳当前 idle Session 的新 Run；忙时返回 `409 SESSION_BUSY`               |
| `GET /api/cloud/runs/:runId/events?after=`           | 按 observation cursor 续读有限保留的临时 stdout/stderr 与进度；缺口显式返回 |
| `POST /api/cloud/runs/:runId/cancel`                 | 请求 SDK cancel 并等待清理状态                                              |
| `POST /api/cloud/runs/:runId/reconcile`              | 用户确认后的恢复/提交/丢弃动作，不重放未知命令                              |
| `GET /api/cloud/projects/:id/drafts/:revision/files` | 按权限读取有限文件/差异                                                     |

- 对浏览器 API 使用用户系统的安全 Session Cookie + CSRF/Origin 校验，避免把长期 bearer token 放 localStorage。SSE 使用同源认证；断线通过 cursor 恢复，不把 SSE 当持久账本。
- `POST runs` 返回后客户端可离开页面；执行由服务端持有。客户端重连不创建新 Run，输入幂等由 `clientRequestId` 保证。
- 账号删除入口及认证 Session 撤销由用户系统负责；其删除流程调用本服务提供的项目/Journal/Sandbox 清理能力，二者通过可重试的删除协调契约衔接。
- 后续 PostgreSQL scale-out profile 下 API 服务可以多副本，但同一 SDK Session 必须有单写者，并实现持久 owner/epoch fencing；负载均衡路由只是优化。MVP 的 BFF 与 Agent Worker 是同一部署单元内两个进程；Worker 独占 SQLite 与本地 BlobStore，不共享挂载给另一部署实例。
- 不在产品服务再增加一个通用 job queue 来复制 SDK inbox。若任务需要跨进程派发，先证明 Journal/Session 能在目标部署中安全接管，再引入仅做唤醒/投递且不保存第二份执行状态的基础设施。
- 新输入 MVP 只走 `POST /runs → session.start()`；busy 时返 `409 SESSION_BUSY`，客户端在用户再次操作后用新的 request ID 重试。SDK inbox 的 `enqueue/steer` 与对应 HTTP endpoint 延后，不进入第一条可交付路径。

## 7. 模型、预算与隐私

- MVP 凭据为单机部署 Secret/config 注入，不能进入 Journal；只保存 provider/model 引用。多用户 BYOK 与平台计费是不同授权方案，未确定产品模式前不做凭据 Vault/多租户账本。
- 进程内 Provider adapter 校验允许的 provider/model、限制单次请求输入/输出 token 与超时并脱敏错误。仅当平台统一代付或多个服务需共享配额时，才把它拆为需认证的 Provider Gateway；Sandbox 永远不持有 Gateway 或模型长期凭据。
- 用户知道云端执行会上传提示、所选附件、当前项目必要源文件及工具输出；默认不上传全部历史、AppData 或其他本机项目。
- 数据传输与持久卷加密；每次查询按 owner/project 授权，Blob 下载只经受控服务或短期签名 URL。多租户对象前缀、BYOK 凭据隔离与多区域策略属于公开多用户阶段；日志不记录 Key、Prompt 原文、附件或完整源文件。
- 定义 Project/Session 删除：先阻止新 Run，取消/清理相关 Sandbox，删除 Journal 与产品引用，按保留策略回收不可达 Blob；备份副本的最长删除延迟需对用户公开。

## 8. 部署与运维

### 8.1 建议分阶段拓扑

**首个端到端环境**：单机单部署单元，内部为 BFF 与 Agent Worker 两个常驻 Node 进程 + SQLite + 本地持久 Blob 目录 + C1 唯一选定的 OpenSandbox backend。可用 Docker backend 做协议探针，但它只用于受控开发/测试租户，不作为执行不可信用户代码的生产隔离证据。BFF/Worker 各一个进程，不共享产品/Journals 数据库连接，不使用 Kubernetes 扩缩容。

**后续生产扩展（非 MVP）**：仅在明确需要 HA/并发规模后，引入 PostgreSQL、共享对象存储、可多副本的 API/Worker 角色和目标部署平台。若选择 Kubernetes，sandbox workload 放独立 namespace/node pool，独立 NetworkPolicy/RBAC/配额，禁止产品 API Pod 使用 Docker socket；OpenSandbox Lifecycle HA 能力必须按锁定版本重新验证。

OpenSandbox 官方 Kubernetes 部署文档目前注明 Lifecycle Server 通用多副本 HA 尚未支持（某些 PostgreSQL snapshot coordination 场景另论）；按目标 release 再核对。初期不把 OpenSandbox Server 多副本作为 SLA 前提，并将其作为控制面单点风险显式记录。根据 SLA 和负载测试选择标准容器或经硬件/集群验证的 Fast Sandbox；不能只凭官方 benchmark 推导本项目生产成本与启动延迟。

### 8.2 可观测性

统一关联不可逆用户标识、project/session/run/attempt/operation/sandbox/command ID。首版指标至少包含：Run 成功率/恢复状态、模型延迟与费用、sandbox 创建到 ready 延迟、运行/清理耗时、失败/TTL 到期数、CPU/内存/磁盘峰值、活动槽位/拒绝数、Session/Project lease 冲突、SQLite busy/commit 延迟、Blob 读写、Provider 429/5xx。组织租户维度只在多租户 profile 启用后加入。

Sandbox stdout/stderr 按字节和时间限额采集，日志文本按不可信数据脱敏/截断。OpenSandbox diagnostics 用于运维诊断，不应无条件暴露给普通终端用户，也不导出内部 Pod/节点/endpoint 信息。

### 8.3 容量估算

以实测值建立单位 Run 资源曲线；首版只按每用户上限和进程全局上限准入，不配置组织/租户公平调度：

```text
并发活动 Sandbox ≈ 峰值 Run/s × Sandbox 平均占用秒数
月执行成本 ≈ 活跃 CPU/内存/存储成本 + 控制面成本 + 模型费用 + 网络/对象存储费用
```

基准必须包含冷启动、峰值并发、镜像拉取、用户取消与销毁积压；warm pool 的 idle 成本与隔离影响单独核算。首版对每用户设活动 Run 上限，并设进程总上限、超预算拒绝策略和成本告警。组织/租户额度作为多租户 profile 后续设计。

## 9. 故障模式与处置

| 故障                                     | 处理                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| Lifecycle API 创建超时，未收到 sandboxId | 用持久 attemptId 查 metadata；后端不支持可靠查询时标记 create_unknown、禁止自动重试，人工/运维 inventory 对账后处置 |
| Sandbox 已建但 Agent 请求超时            | 以持久化 sandboxId 状态恢复；超过启动 deadline 终止并记录明确失败                      |
| `execd` SSE EOF，无终态                  | 标记结果 unknown，查询 command 状态/日志；无法确定时不重放非幂等命令                   |
| Sandbox 先退出、Draft 尚未提交           | 若仍可取回产物则恢复提交；否则由基线 Draft 重建并标记损失，不伪造成功                  |
| Draft DB 提交成功、客户端未收到          | 依 `operationId` 读 receipt，返回原 revision                                           |
| Agent Worker 崩溃                         | MVP 监督器确认旧进程退出后再启动唯一 Worker 恢复；多 owner 获取更高 fencing epoch 属于未启用的后续 profile |
| Provider 超时或 429                      | 按 SDK Provider/Attempt 策略处理；费用未知时保留 unknown usage，不新开重复收费请求     |
| OpenSandbox 控制面不可用                 | 不接受新的云端 Run；现有 Journal/产品数据仍可读取；禁止回退到本机 shell 或浏览器执行   |
| 用户取消与销毁冲突                       | 取消幂等；优先停止新副作用，查询最终状态；清理未确认时展示清理中/失败                  |
| 对象存储暂不可用                         | 保持原 Draft 事实；新 Blob 不可达或待重试，不把 Sandbox 临时文件宣布为已保存           |

## 10. 实施阶段与退出条件

| 阶段                           | 内容                                                                                                                                                   | 退出门槛                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| C0：产品/身份边界              | 按 [19：云端用户系统](19-cloud-user-system.md) 决定私有 Alpha 身份或公开账号；另定云端项目、BYOK/平台计费、区域、删除/保留和隐私文案              | 产品与安全评审签字；本地数据不自动上传                                         |
| C1：OpenSandbox 兼容探针       | 锁定一个 release/backend；测试 create metadata 查询、endpoint、受限命令 SSE、文件、取消、TTL、销毁                                                  | 本机 1.3.1 Docker backend 的 create/metadata/policy/file/approved-command/destroy smoke 已通过；create_unknown 故障、取消/TTL 与生产 backend 验收仍待完成 |
| C2：单机 Agent 后端            | `ProductStoreSqlite`、SDK SQLite Journal、`LocalBlobStore`、BFF + Agent Worker 双进程部署单元；接入用户系统身份上下文与 Project 授权                 | 单实例恢复/授权通过；进程隔离、IPC 背压和 WAL/event 限额通过；身份验收按 19 执行 |
| C3：云端 Project/Draft         | 身份隔离、Blob 上传、CAS 草稿、receipt、显式云端导入                                                                                                   | 跨租户读写失败；对象与产品事务失败路径可回收/对账                              |
| C4：Sandbox Runner             | 每 Run sandbox、固定镜像、网络默认拒绝、有限命令、差异校验和销毁                                                                                       | 运行恶意路径/超量/死循环/网络探针；超限终止并清理；不得访问宿主凭据            |
| C5：云端 Agent 闭环            | 浏览器开 Run、Node SDK 驱动模型/工具、临时观察流、断线重连、取消、预算终止与失败恢复                                                                   | SDK + ScriptedModel + 本机 OpenSandbox 的 Run/Draft smoke 与预算单测已通过；认证 HTTP 闭环、断线/取消/恢复和真实 Provider 仍待验收 |
| C6：灰度与扩展                 | 审计、配额、费用、告警、备份恢复、删除、容量与安全演练；需要时实现 PostgreSQL ProductStore/JournalStore 与对象存储 adapter                             | 先完成 adapter conformance、Journal 恢复和多节点 fencing，再灰度高可用部署     |

不要把 Docker backend 的本机通过等同 Kubernetes 或 Firecracker 验收；每个生产后端单独跑隔离、网络、生命周期与故障测试。

## 11. 必测验收

### 正确性与恢复

- 重复 `clientRequestId` 不启动第二次 Run；同 Session 多写者被拒绝。
- 文件操作在 SDK Journal/产品 DB 任一提交点崩溃，按收据恢复，不重复应用变更。
- sandbox command 执行后断流，必须查询状态；结果不明时进入 unknown，不自动重放。
- Draft revision 已变化时旧 Run 提交 CAS 失败，不能覆盖新 Draft。
- 使用较低 `writer_epoch` 的旧 Worker 提交被 ProductStore 单元/契约测试拒绝；首版不声称 lease 自动续期或多 owner 接管。
- 服务重启后从 Journal 恢复权威终态与 operation receipt；SSE 观察流游标独立，重连可返回 gap，不把临时 delta 当账本。
- Worker 的 Journal 突发写和 WAL checkpoint 压力测试不得阻断 BFF SSE 心跳/事件转发；超 1 MiB 的单条 Journal event 被 SDK 支持的引用外置或明确拒绝；WAL 到高水位时停止新 Run 接纳并产生告警。
- 进程/IPC 故障测试覆盖 BFF 与 Worker 独立故障、有限 IPC 队列背压和 SSE 观察流缺口反馈。
- Run 超过累计 token/USD 上限或 `MAX_STEPS` 时，SDK Loop 在下一次模型请求/工具派发前停止；产品 Run 结算为 `budget_exceeded`，不通过杀进程制造 unknown。
- `ProductStore`、`BlobStore` contract test 覆盖 CRUD/CAS/idempotency/integrity/delete；将来每个新实现都运行同一套 contract tests。对象写成功后 DB commit 失败、DB commit 后 HTTP 丢响应都可对账。

### 工作区重建与差异

- 任意 Draft revision 都能仅凭 manifest + Blob 完整重建 Sandbox 输入工作区；文件数、路径、字节与 Hash 完全一致。
- 按工具操作账本应用一组已提交差异后，从结果 revision 重建的文件映射与 commit receipt 完全一致。
- `node_modules`、构建缓存、临时输出及未记账文件不会被目录扫描加入 Draft；扫描能报告差异，但只有白名单内且有工具操作收据的路径允许提交。

### 存储与云端授权

- 修改 URL 中 project/session/run/blob ID 不能读取或操作他人资源；未授权和不存在资源返回一致外部错误。
- 本地 Blob `put → get → hash verify → delete` 通过；路径 hash 校验阻止 traversal；同一内容重复 put 幂等；磁盘/临时写失败不会产生已提交 Draft 指针。
- Project/Session/Run/Blob 的每次读写都依据用户系统传入的可信身份重新授权；不能只在 UI 或创建时检查。
- Agent 清理接口可重复执行；账号删除的端到端 saga、认证 Session 撤销和失败可重试由 [19：云端用户系统](19-cloud-user-system.md) 验收。

### 安全与多租户

- 用户 A 不能访问 B 的 Project、Journal、附件、Blob 签名 URL 或 Sandbox。
- 浏览器不能直接请求 OpenSandbox lifecycle/execd；所有内部 endpoint header 不返回给客户端。
- Sandbox 尝试读云服务环境、宿主文件、其他 sandbox、元数据服务、集群 API 均失败。
- 出网默认拒绝；DNS rebinding、IPv4/IPv6、非标准端口、重定向/代理绕过按安全策略测试。
- Sandbox 输出中模拟 API Key、Authorization、敏感错误页，日志与事件需脱敏或截断。
- 资源超限、PID 洪泛、磁盘写满、无限 stdout、命令超时均有上限并触发清理。
- 尝试路径穿越、符号链接、绝对路径、重复规范化路径和超大压缩内容，不能越过 workspace 根或产品预算。

### 产品行为

- 本机数据不会因为登录/启用云端而上传；用户需显式创建云端副本。
- Agent 完成不自动发布；云端 Release 仍受现有发布 readiness/CAS/fencing 规则约束。
- 云端故障不伪装回退到本地 Agent；用户能区分本地数据与云端数据及其保存状态。
- 项目删除有沙箱清理、持久事实删除与 Blob 回收的可核验结果。

## 12. 当前约束及待验证事项

- 本方案首个可运行 Agent 服务使用 SQLite（产品库及 SDK Journal 与认证库分离）、SDK 现有 `createSQLiteJournal()`、本地文件 `BlobStore`，仅支持同机单 Agent Worker 实例；用户认证库与账号策略见 [19：云端用户系统](19-cloud-user-system.md)。不支持多 Pod 共写 SQLite 或本地 Blob 目录。
- SDK NodeHost `createNodeHost()` 绑定本地 `NodeWorkspace`，云端实现应使用公开 `createSession/openSession` 注入远程 Product `Workspace` 和 Journal。SQLite Journal 可作为单 Worker 首版；多副本生产前需实现 PostgreSQL `JournalStore` 并通过 SDK conformance tests，这不是只替换 ProductStore 就能完成的工作。
- `ProductStore`、`BlobStore`、`AuthorizationService`、`SessionRegistry`、`JournalEventReader` 及 `RunObservationReader` 是 Agent/Project 侧领域 Ports；SQLite/本地文件是首个 adapter。替换产品 DB 或对象存储不改上层服务；用户系统及 SDK JournalStore 分别按各自接口替换。
- 产品当前以本地 IndexedDB 为主，尚无账号、多租户、云端 Blob Store、服务端项目 API 或云端发布路径。本方案不代表这些能力已实现。
- OpenSandbox SDK 与 server/API 必须版本配套。GitHub 头部文档可能变化；实现时以固定 release 的 OpenAPI、SDK API 和验收结果为准。
- OpenSandbox 的隔离强度取决于 Docker/Kubernetes/Kata/Firecracker 等部署后端及节点配置；API 统一不代表安全特性完全相同。
- Credential Vault、预热池、快照恢复和公开 sandbox 预览属于后续风险专项，不进入 MVP。
- CSRF 实际配置、密钥托管、计费、数据驻留、备份保留期及删除 SLA 需要结合锁定依赖、产品服务商与目标司法区域再定。

## 13. 官方参考

- [OpenSandbox GitHub](https://github.com/opensandbox-group/OpenSandbox)：发布、SDK、镜像与代码。
- [OpenSandbox 架构](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/architecture/index.md)：控制面、数据面、网络面、后端映射。
- [OpenSandbox API 规格概览](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/api/index.md)：Lifecycle、Diagnostics、execd、Egress OpenAPI。
- [Kubernetes 部署](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/deployment/index.md)：Chart、组件部署顺序、Server HA 与 PostgreSQL 配置说明。
- [Credential Vault](https://github.com/opensandbox-group/OpenSandbox/blob/main/docs/guides/credential-vault.md)：凭据注入机制和兼容限制；本方案 MVP 不启用。
- [Sandbox SDKs](https://github.com/opensandbox-group/OpenSandbox/tree/main/sdks)：官方多语言 SDK；具体 TypeScript 包名和用法以目标 Release 为准。
