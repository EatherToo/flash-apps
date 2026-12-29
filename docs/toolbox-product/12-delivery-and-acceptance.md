# 12 · 实施计划、依赖与验收

## 1. 实施原则

- 不把所有现有 UI 代码一次性重写，再开始验证真实闭环。
- 优先证明运行边界与存储语义，再接入真实模型；脚本测试夹具不能替代真实应用运行器。
- 每个阶段交付可演示结果、失败路径和明确未实现范围；无用户要求不提交代码。
- 不把没有产物的模拟发布当作进度。SDK 单测通过也不等于产品闭环通过。
- 通用能力按 [13](13-open-source-stack.md) 选库组合，不先自研一版“暂时实现”再换库。生成应用的解析、编码与图表能力按 [14](14-generated-app-libraries.md) 复用审核库。

## 2. 阶段与依赖

| 阶段                      | 依赖                                                                      | 实现内容                                                                                                   | 交付与退出条件                                                                                  |
| ------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 0：开源集成验证           | 无                                                                        | React 19/Vite peer、assistant-ui external-store + SDK、panels、Dexie liveQuery、Zod 导出；锁定版本         | 不接真实付费服务的最小组合可运行；记录许可证和浏览器限制                                        |
| A：基础协议与风险验证     | 0                                                                         | App Manifest、运行协议、跨 origin sandbox、CSP、Blob/本地模块与审核 CSV 库验证                             | 三个小应用实际隔离运行；CSV 使用 PapaParse 而非手写 parser；明确 CPU/网络/离线限制              |
| B：领域存储与路由         | A 的协议结果                                                              | Repository、迁移、Projects/Drafts/Releases、路由、编辑锁                                                   | 刷新恢复；新页独立运行固定手写 Artifact；双标签只允许单编辑                                     |
| C：输入与模型配置         | B                                                                         | assistant-ui Composer/附件 adapter、pica/file-type、粘贴、ModelCatalog、RHF 配置表单                       | 输入可恢复；只有真实可用模型；Key 不持久到项目                                                  |
| D：SDK 编辑闭环           | B/C                                                                       | Agent Worker、ProductWorkspace、submission 对账、流式投影                                                  | 使用 ScriptedModel 和真实工具生成草稿，取消/崩溃可恢复                                          |
| E：产物与草稿预览         | A/B/D                                                                     | esbuild-wasm + parse5/css-tree、审核库 resolver、内部检查点、Comlink Worker                                | 真正生成的 HTML/JS 可预览，过期结果不会替换新预览                                               |
| F：发布与应用数据         | B/E                                                                       | 幂等发布、数据代理、历史发布载入草稿、独立运行                                                             | 多轮对话零发布；确认恰好一个版本；使用不受草稿影响                                              |
| G：恢复、备份与交付       | B–F                                                                       | zip.js 导入导出、配额、升级、只读恢复、vite-plugin-pwa/Workbox                                             | 故障注入通过，备份能恢复真实产物与数据，许可声明齐全                                            |
| H：真实 Provider 验证     | C–G                                                                       | opt-in 接入、图文输入、token 压缩、费用上限                                                                | 真实服务闭环报告，保存失败不误发布，报告不含凭据                                                |
| I：云端 Agent（后续可选） | 本地产品闭环完成；按 [18](18-cloud-agent-runtime-opensandbox.md) 的 C0–C6 | 云端身份与授权、服务端 Journal、对象存储、Node Agent Control Plane、OpenSandbox runner、运行预算与安全运维 | 不静默上传本地数据；跨租户/恢复/隔离/成本验收通过；Docker 验证不替代生产 Kubernetes/VM 后端验收 |

0、A 与 B 是必须的先行验证，不能先接真实模型获得一段看似完成的文本，再倒推发布和隔离。

## 3. 每模块实现清单

| 模块         | 核心新增文件/对象                                      | 应有测试                              |
| ------------ | ------------------------------------------------------ | ------------------------------------- |
| Contracts    | `toolbox-contracts` 的 Schema、errors                  | 不合法 Manifest、路径、跨边界 payload |
| 存储         | database、Project/Draft/Release/Blob Repository        | 事务回滚、CAS、幂等、迁移             |
| 应用墙与路由 | router、loaders、LibraryPage、StandalonePage           | 真正新标签页、刷新、历史 URL、404     |
| 输入         | Composer、AttachmentService、InputDraftRepository      | 图片校验、粘贴、竞态、持久恢复        |
| 模型         | ModelCatalog、ProviderRegistry、CredentialVault        | 目录失败、能力缺失、Key 域名绑定      |
| Agent        | AgentService、ProductWorkspace、event projector        | 写后崩溃、重复请求、cancel/unknown    |
| 草稿与预览   | CheckpointService、ArtifactService、PreviewController  | 过期构建、最后可用预览、历史草稿恢复  |
| 运行器       | runtime bootstrap、RuntimeController、CapabilityBroker | 跨 origin、伪造 port、销毁与资源限制  |
| 发布         | PublishService、PublishDialog、ReleaseList             | 双击、并发、配额失败、hash/CAS 复核   |
| 数据与文件   | AppDataRepository、file/compute bridge                 | 跨项目隔离、句柄、手势、数据冲突      |
| 恢复交付     | package importer/exporter、upgrade coordinator         | 压缩炸弹、部分导入、blocked DB、离线  |

UI 原型拆分时把当前 `App.tsx` 的页面、Composer、ModelSelector 和面板布局逐步迁入 features，不保留一份 demo store 再另建一份真业务 store 双重驱动页面。

适配层交付要求：

- 先用库行为替换原型中同职责的手写机制，再接持久事实；旧 pointer handler、手动消息滚动、整库镜像等应在相应模块落地时移除，不长期双轨。
- 每次引入库锁定版本并记录 peer/engine 与许可；独立使用页不加载编辑聊天、打包器和 ZIP 依赖。
- 先用同一测试夹具验证“库 + 产品适配”，不为库内部每个 API 重写单测。重点测试幂等、附件恢复、队列只有一个调度者、权限与发布不变量。
- 生成应用至少以一种审核算法库跑完生成/打包/发布/备份恢复，不能只在提示词里建议使用库却让 resolver 拒绝其 import。

## 4. 关键端到端验收

### 场景一：从图片创建并使用

1. 新浏览器库为空，进入新建，选择已配置视觉模型。
2. 粘贴参考图并输入需求；刷新后文字和图片仍可恢复。
3. 显式发送，模型通过真实文件工具生成草稿。
4. 预览实际生成代码；检查通过后用户确认发布 V1。
5. 应用墙新页打开，关闭原应用墙后仍可使用；使用页无聊天、Key 或 Agent Session。

### 场景二：继续改进不影响已发布应用

1. 在 V1 独立页面点击继续改进，恢复当前 Draft。
2. 连续两轮对话修改，发布列表仍只有 V1。
3. 保持一个 V1 使用标签页，另一个编辑页发布 V2。
4. 原使用实例继续使用 V1，重新打开读取 V2；草稿预览数据不出现在真实 AppData。

### 场景三：从历史发布重新做

1. 在 V3 列表选择 V1 继续改进。
2. 原 Draft 被内部检查点保护，当前发布仍 V3。
3. 新 Session 使用 V1 工作区上下文。
4. 改动后发布 V4，V1/V2/V3 产物不被覆盖。

### 场景四：崩溃与不确定结果

1. 在文件事务提交后、SDK 工具结果提交前模拟 Worker 崩溃。
2. 重开页面，对账收据，无重复写。
3. 未确认恢复前无新模型费用，待恢复状态禁止发布。
4. 发布事务成功但 UI 收包前模拟断开，重试 operationId 返回同一 Release。

### 场景五：隔离与数据

1. 生成应用试图读平台 DOM、其他项目 AppData、凭据、任意文件，均不能成功。
2. 请求 MessagePort 伪造身份、旧实例重发、消息洪泛受到拒绝或限额。
3. 两个使用页同改一条记录触发 CAS 冲突，不静默覆盖。
4. 历史预览和草稿预览不触碰生产数据；不兼容 Schema 发布被拒绝。

## 5. 测试层次

- 领域单元测试：真实不变量、hash/CAS、操作幂等、Schema 和错误映射。
- IndexedDB 集成测试：事务回滚、迁移、跨库对账；关键语义再在真实 Chrome 中复核，fake-indexeddb 不是唯一依据。
- SDK 组合测试：ScriptedModel 驱动实际 Workspace、Journal 和工具，不复刻 SDK 内部算法。
- Playwright：不同站点运行壳、多标签页、独立页面、真实粘贴、视口变化、键盘与 IME、发布恢复。
- 手工验证：真实剪贴板截图、系统文件框、Safari/Chromium 存储分区、运行壳离线、低内存设备行为。
- opt-in 真实 Provider：文本、图文、工具、压缩、取消；不在默认 CI 中使用 Key 或付费请求。

原型现有 7 项测试可保留为交互回归，但“发消息出现固定回复”“localStorage 版本数增加”不能计入产品功能验收。

## 6. 发布门槛

产品可交付前至少满足：

- 所有 Release 都有完整 Artifact、源检查点和匹配的检查报告。
- 只有用户显式发布能改变当前发布指针。
- 输入/草稿/运行恢复可说明，未知副作用不会自动重放。
- 正式应用库无模拟模型、假发布和占位应用冒充真实内容。
- 凭据不进入生成代码、日志和备份。
- 运行限制、数据本地性、离线实际能力有准确文案。
- 可导出并在干净浏览器中恢复至少一份真实应用及其 AppData。
- 核心流程在桌面/手机、键盘操作下无阻断，文字对比度达标。
- 开源依赖及生成产物的第三方声明齐全；无未锁定 CDN/运行时下载，无额外 Agent Loop 或重复事实源。

## 7. 决策与后续项

本方案已给默认决策，实施不必因普通选择反复停下询问：

| 事项     | 本期决定                                       | 以后改变需评估                              |
| -------- | ---------------------------------------------- | ------------------------------------------- |
| 产品数据 | 本机 IndexedDB                                 | 云同步需账号、冲突、加密与版本模型          |
| 发布含义 | 本浏览器启用 Release                           | 公网发布需真实上传、认证、撤销与部署事务    |
| 应用代码 | 原生 HTML/CSS/JS + 审核库 alias + 有界本地打包 | 任意 npm/React 生成需另行扩展依赖与隔离策略 |
| 编辑并发 | 单写者                                         | 协作需 operation log/合并模型               |
| 数据升级 | 兼容变更，破坏性升级阻断                       | 任意迁移需事务化数据快照与回滚              |
| 模型权限 | 当前草稿最小作用域                             | MCP、外网、第三方 Skills 需新的明确授权     |
| 安全定位 | 个人自建工具，受限浏览器隔离                   | 公开不可信应用市场需更强执行边界            |
| 离线     | 壳、库、产物分层验证                           | 独立域壳无法保证前不宣传全离线              |

如果 A 阶段验证否定某项运行假设，先更新本组对应文档，再实施；不要通过放宽 sandbox/CSP 或偷偷共享凭据换取 demo 能跑。
