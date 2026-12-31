# 产品实施进度与验证记录

状态：真实图文生成/发布/独立使用、长历史自动压缩持久化、取消后队列暂停与刷新不自动重发均已通过 `gpt-6.1-sol` 和已授权本地代理验收；跨浏览器与实机兼容性仍未完成，不能据 Chrome 测试声称全部环境均已验收。保留现有原型作为界面基线，不提交代码、不丢弃已有暂存或未提交改动。

> 方向变更：后续按“移除本地模式 + 前端从服务端目录选模型”实施，当前进行中状态、TDD 记录与剩余缺口见文末[云化改版](#云化改版移除本地模式--前端选模型进行中)。下方历史记录描述的是云化之前的浏览器本地模式，其中浏览器用例已不再对应当前代码。


## 已落地

- `packages/toolbox-contracts`：Manifest、路径、限额、领域及运行协议；Zod 校验与 SHA-256 内容寻址。
- `packages/toolbox-core`：Dexie schema、项目/草稿、不可变 Blob、Workspace CAS/幂等、编辑租约、检查点、历史恢复、原子发布与实际加载门槛。
- 同包：AppData 命名空间隔离、CAS/幂等、配额、删除墓碑；不可信请求的能力代理与限流。
- 同包：parse5/css-tree/acorn 检查、esbuild 编译器适配、有界 VFS、锁定的 PapaParse 库与许可声明。
- `apps/runtime`：独立域、hash-pinned bootstrap、opaque iframe、MessageChannel、错误回传与资源释放；构建输出 CSP `_headers`。
- 开发态 `/__verification/runtime`：真实 WASM 编译、隔离运行与数据恢复的测试入口；生产构建不启用。
- 正式 React Router 页面已接入 Dexie 空库、创建、聊天编辑、独立发布页；旧原型保留于开发态 `/?prototype=1`。
- assistant-ui ExternalStoreRuntime、附件适配与 react-resizable-panels 已接入，去掉了正式页面的假模型、假发布和装饰性权限标签。
- Provider 元数据、内存 CredentialVault、现有 SDK Worker RPC 与工具式文件生成已接入；开发态确定性 HTTP 网关验证完整协议链，生产构建不启用。
- 图片/输入 Blob 持久化、zip.js 应用包导出/校验导入、历史发布载入草稿已落地。
- SDK 持久队列适配、显式暂停/恢复、排队任务停止与旧编辑者恢复已落地并有测试；没有另造 Agent 调度器。
- 文件临时句柄与确认入口、独立计算模块编译及 SDK 计算沙箱已通过 8 项真实浏览器回归，包括下载、超时与手动停止。
- V2/V3 数据迁移、输入归属、历史会话索引、只读对话归档、永久删除及可重试 SDK Journal 清理任务已落地。
- 名称确认删除、检查点保留、可达性 GC、去重图片保护期、存储估计与持久存储申请已接入页面。
- 工作区 ZIP 快照与 Comlink 备份 Worker：包括 AppData、待发图片及原图，可选只读对话归档；含聊天时获取产品与 SDK 所有权，恢复前检查并确认，最终原子导入为新项目。
- pica 缩图确认、原图预览、真实剪贴板图片粘贴、跨路由输入 flush 与失败重试已落地。
- 发布载入复核产物 hash、源检查点与检查报告；导入产物保持隔离，预览检查失败时可保留上次有效产物。
- 平台 PWA 提示更新、离线壳/WASM 缓存及独立运行域准备页已落地；运行域 Worker 单独配置 CSP，未放宽应用 iframe。
- 本机诊断仅保存受 Schema 限定的事件元数据，导出前明确数据范围；构建生成平台与 Worker 第三方许可证。

## TDD 记录

用户要求：后续非 UI 逻辑必须先写失败测试，再实现、转绿、重构。

| 模块 | Red | Green |
| --- | --- | --- |
| AppData | `vitest run .../app-data.test.ts`：模块尚未实现，测试失败 | 同组 8 项通过 |
| 能力代理 | `vitest run .../broker.test.ts`：模块尚未实现，测试失败 | 同组 5 项通过 |
| 产品运行器 | Playwright `tests/runtime.spec.ts --grep bootstraps`：缺少运行验证入口，失败 | 全部 4 项真实 Chrome 测试通过 |
| Provider | `providers.test.ts` 先缺失实现、失败 | 9 项通过 |
| SDK 产品会话 | `agent.test.ts` 先缺失实现、失败 | 文件真实写入、重复输入、恢复不自动计费等测试通过 |
| 图片/输入与备份 | 各测试先缺失实现、失败；另补伪造大小和危险 JSON 键测试，确实断言失败 | 修复后通过 |
| 产品页面闭环 | product.spec.ts 空库测试先失败 | 空库/输入恢复 + 实际 Worker/预览/发布/独立页 2 项通过 |
| 队列 | `queue.test.ts` 先因无 enqueue 失败；另补回放状态与队列满幽灵输入的真实失败断言 | 核心 3 项通过；SDK RPC 4 项通过 |
| 中断恢复 | recovery.test.ts 先缺失实现、失败；新意图在恢复前被错误接纳的测试先失败 | 明确保留/恢复草稿后再生成，测试通过 |
| 文件与计算 | 文件模块缺失、计算产物缺失/越权等测试先失败 | 核心测试通过；正常计算、死循环终止浏览器测试通过 |
| 维护与迁移 | 删除、迁移、检查点与 GC 测试先失败；并发恢复覆盖元数据和去重图片过早回收均有真实失败断言 | 事务保护元数据、触碰时间保护图片、可重试 Journal 清理通过 |
| 工作区备份 | 新模块不存在时失败；后补只读归档、嵌套展开预算与归档删除回归均先失败 | 完整快照、无半成品导入、无凭据、只读归档和累计预算测试通过 |
| 输入 flush | 新模块不存在时失败；旧写入失败后覆盖更新输入的回归先超时失败 | 写入串行、立即 flush、可重试且不复活过期快照 |
| 发布载入/预览 | 产物篡改与报告失效仍被载入的断言先失败；预览模块缺失失败 | 产物 hash、源检查点、匹配报告检查通过；隔离导入产物不被预览 |
| 诊断 | 模块不存在时失败 | 拒绝额外私密字段，限定 200 条事件，不导出凭据或内容 |
| 离线 | 首次控制、缓存判定和运行域 CSP 均有真实失败结果 | 两个 origin 分别安装后，平台与准备页实际断网刷新通过 |

以下记录为已完成的整组验证快照；后续新增测试继续按 Red/Green 逐项推进，不据此声称全方案完成：

```sh
pnpm exec vitest run packages/toolbox-contracts packages/toolbox-core
# 模块测试纳入下方完整 pnpm check；新增输入竞态和备份输入状态测试均先 Red 后 Green

pnpm --filter @flash/toolbox exec playwright test -c playwright.config.ts tests/runtime.spec.ts
# 8 passed：隔离、AppData、CSV、错误/销毁、文件、计算/超时/手动停止

pnpm --filter @flash/toolbox exec playwright test -c playwright.config.ts tests/product.spec.ts
# 产品/原型/运行器整套：21 passed、1 opt-in skipped
# 正式闭环含多轮修改、V1/V2 实例固定、CSV、干净浏览器恢复、真实 AppData 和移动端

pnpm --filter @flash/app-runtime build
# dist/index.html + dist/_headers; build passed

pnpm check
# 最终通过：全仓 build/typecheck；47 files / 239 unit tests
# 6 SDK browser tests；21 产品/原型/运行器测试；2 生产离线/许可证测试
# 1 real-provider opt-in test 因没有凭据和授权标记而跳过

pnpm --filter @flash/toolbox exec playwright test -c playwright.offline.config.ts
# 2 passed：双 origin 准备后断网刷新、Worker 完整第三方 LICENSE/NOTICE
```

真实运行器验证覆盖：独立 origin/opaque origin 禁止访问 parent DOM 与 IndexedDB；AppData 写入后重建实例恢复；PapaParse 无 CDN 解析中文 CSV；运行错误回传与 dispose。

## 收尾验证

- 快速切页的输入读取/flush 竞态已修复；新 Composer 等待前一个写入器，并在恢复完成前禁用输入。该场景连续 5 次通过，产品整套也已通过。
- Worker 图由 rollup-plugin-license 输出完整 LICENSE/NOTICE；生产浏览器检查已通过 esbuild、parse5、css-tree、PapaParse 与 ZIP 声明。
- 实际队列上限、停止后暂停、移除排队需求、拒绝后图文恢复均通过真实 SDK Worker 回归；修复运行中 dispatch 走 assistant-ui steer 入口时没有恢复输入的问题。
- 移动端截图发现 panels v4 的属性与内联 display/height 覆盖问题，已修复并验证面板互斥、输入框贴底、390px 无横向溢出。截图保存在 `apps/toolbox/test-results/product-mobile.png`；桌面同目录 `product-desktop.png`，由完整产品测试重建。
- 备份只把未提交或尚未开始的排队需求恢复成待发输入；已完成请求、取消的队列记录和空输入不会冒充待发内容。相关新增测试有 Red/Green 记录。
- 根 `pnpm check` 已覆盖所有工作区构建、类型、单元、SDK 浏览器、正式产品/原型/运行器及生产离线/许可证测试，并完整通过。Vite 的大块体积提示和上游 Zod 纯注解提示仍存在，不影响构建；重型功能已拆分至延迟加载块与 Worker，WASM 约 14MB。

## 兼容性边界与真实服务验收过程

1. 独立跨站 opaque iframe 的断网边界已实测：当前 Chrome 中，两个 origin 顶层页面可离线刷新，但平台内 opaque iframe 导航失败（`ERR_INTERNET_DISCONNECTED`）；同一 iframe 联网后通过 MessageChannel 正常挂载并可操作。保留严格 sandbox/CSP，不宣传全离线应用执行。另有真实 AppFrame 回归验证离线错误说明、联网后手动重载恢复。
2. 真实 Provider 初次直连验收：用户于 2026-12-09 提供临时凭据并授权验证。`https://cubapi.codemao.cn/v1/models` 在受信 HTTP 客户端返回 200，目录包含 `gpt-5.4-mini`；两次 Chrome 直连产品验收均未达到可发布状态，第二次页面诊断明确为 `Model network request failed`。独立预检验证 `OPTIONS /v1/chat/completions` 返回 403、无 CORS 响应头；真实 Chrome 请求 `/models` 的预检也报缺少 `Access-Control-Allow-Origin`，`net::ERR_FAILED`。随后用户授权新增本地代理，该限制已通过代理解决，完整真实模型闭环通过，见下方最终结果。浏览器安全策略未放宽。验收测试已补上网络拒绝时立即失败的检查，并增加发布后加一/重置/刷新行为断言。
3. 当前自动验收使用 Chrome。Safari 存储分区、真实移动设备和低内存设备未作实机保证。

用户凭据仅用于本次 HTTP 请求和验收进程环境，未写入仓库、产品持久存储或报告。浏览器图文生成在网络层被拦截，未获得模型响应；不将模型目录成功或本地确定性网关结果记作真实生成验收。

用户随后指定 `gpt-6.1-sol`。受信 HTTP 客户端实际调用 `/chat/completions` 返回 HTTP 200，响应模型为 `gpt-6.1-sol`，内容为 `MODEL_OK`；用量为输入 12、输出 6、合计 18 tokens。这证明该模型和凭据可用，并已产生一次真实模型调用；不等于浏览器产品闭环通过。浏览器验收也切换到用户指定模型，CORS 限制仍须单独满足。

`gpt-6.1-sol` 的 Chrome 产品验收于 4.6 秒内明确失败：`Real provider rejected before publishing: Model network request failed`，模型响应列表为空，未发布。网络失败时立即结束的验收检查已验证生效。

## 本地代理与真实 Provider 验收结果（2026-12-09）

用户明确要求本地服务代理转发后，新增 `scripts/provider-proxy.mjs` 与 `pnpm dev:provider-proxy`。服务仅监听 `127.0.0.1:5185`，固定转发到 `https://cubapi.codemao.cn` 的 `/v1/models` 和 `/v1/chat/completions`；支持流式响应与断开取消，限定本机平台 origin、路径、方法及 32MiB 请求大小，不转发 Cookie、不跟随上游重定向，不保存或记录凭据。产品 Key 仍从内存发送，代理不含硬编码 Key。

TDD：代理测试先因模块不存在失败；实现后转绿，补充大小限制和 Host 检查后共 5 项通过。真实启动后的预检返回 `204`，`Access-Control-Allow-Origin: http://127.0.0.1:5173`，允许 `Authorization, Content-Type`。

```text
pnpm test:unit
Test Files 48 passed
Tests 244 passed

FLASH_REAL_PROVIDER_MODEL=gpt-6.1-sol
FLASH_REAL_PROVIDER_URL=http://127.0.0.1:5185/v1
playwright test ... tests/real-provider.spec.ts
✓ real provider generates and publishes a small application from an image (56.8s)
1 passed (58.5s)
```

该真实产品回归使用用户授权的临时凭据，包含图片上传、实际模型/SDK 文件工具生成、预览检查、发布前零版本、显式发布 V1、独立页加一/重置和刷新。服务端 CORS 对直连仍有限制，但本地开发验证已通过用户授权的代理完成，不再是本次闭环阻塞。没有把该结果扩大为真实服务的长历史压缩、所有故障路径或跨浏览器实机验收。

## 发送与创建幂等补验（2026-12-09）

对照方案 04 的稳定 `clientRequestId` 要求发现 UI 每次发送都会生成新 ID。新增 `input-submission` 服务持久保存当前表单的输入指纹与待确认 ID；同一份未确认输入在并发点击、重试与重新打开数据库后复用 ID，文本、模型、服务或附件改变则建立新意图。成功确认只清除自己的指针，不会误清除后续排队输入。永久删除项目时同时删除该表单的重试指针。

创建页改用 `createProjectFromInput`，把项目、空草稿及初始输入归属写入同一事务；提交成功但导航/确认丢失时，重试返回原项目，不创建第二份应用。输入未保存或内容改变时拒绝创建，配额失败会回滚输入归属。

TDD：输入提交模块先因缺失而失败，随后 3 项测试转绿；创建测试先因缺失函数而失败，随后并发/重开与拒绝篡改 2 项转绿，另补写入失败整体回滚；维护测试先因残留重试指针断言失败，修复后通过。实际浏览器回归也确认队列满后的图文需求重复发送仍只保存一份请求 ID。

完整 `pnpm check` 已通过：50 个单元测试文件 / 250 项测试，6 项 SDK 浏览器测试、22 项产品/原型/运行器浏览器测试和 2 项生产离线/许可证测试；付费 Provider 测试在默认检查中跳过，真实服务通过证据见上节。随后补充“保存内容被更改时拒绝复用旧 ID”的真实失败断言并修复，相关提交/创建/清理子集 12 项通过；类型检查及队列图文重试浏览器回归再次通过。

最终该回归加入后的 `pnpm test:unit`：50 个文件、251 项测试全部通过。

## 工具步骤事件投影与折叠展示（2026-12-09）

此前聊天只展示文本/图片，未满足方案 04 的工具步骤要求。本次新增纯函数 `projectToolActivity`，从 SDK Journal 的 assistant 工具声明、`tool.started`、`tool.settled`、`run.settled` 投影只读展示模型。它不解析工具原始内容来猜结果，不携带参数、源码、原始输出或凭据，也不另建执行队列。

- 成功、失败、部分完成、未获许可、已取消、未开始与未知结果分开显示；仅当前观察中的 active run 可显示“执行中”。
- 刷新后未结算的 started 显示“执行中断”；SDK 恢复追加 unknown 或显式核查事件后跟随真实记录更新，不自动重做副作用。
- ID 按持久事件与调用序号稳定映射，复用的 Provider call ID 不会合并两个步骤。压缩只替换模型上下文，不删除 Journal 中的工具记录。
- 聊天和本机历史对话按运行分组、默认折叠，支持键盘展开；显示记录中的执行耗时、未知结果和清理未完成提示。备份只读对话归档仍不含完整 SDK 执行日志，不从文本伪造步骤。
- 实时更新只由 SDK committed/terminal 通知触发，重新读取 Journal；没有使用流式文本或定时器把工具标成成功。

TDD：新模块缺失时测试失败，然后实现转绿。7 项核心测试覆盖真实 SDK 工具成功/失败、实际取消、openSession 中断修复、未开始/拒绝、压缩后保留、复用 Provider call ID、序列校验、未知结果及核查、敏感字段排除。

3 项真实 Chrome 回归已通过：成功步骤默认折叠、键盘展开、刷新及历史对话恢复且无额外模型请求；失败检查保持失败、已更新文件保持成功且不允许发布；在真实 Worker 工具 started 后用数据库写锁阻塞读取并终止 Worker，刷新后显示中断、需要恢复、不自动请求模型或发布。

完整 `pnpm check` 通过：全仓构建和类型检查、51 个文件 / 258 项单元测试、6 项 SDK 浏览器测试、25 项产品/原型/运行器/工具步骤测试、2 项生产离线/许可证测试；默认跳过 1 项 opt-in 付费 Provider 测试。随后增加特殊未知工具名的显示边界测试：`constructor` 命中原型属性的断言先失败，改为仅查自身属性后修复；该测试不允许把任意工具名作为标签或原始 HTML 展示。

最后复核：`pnpm test:unit` 为 51 个文件 / 259 项通过；平台类型检查通过；工具步骤 3 项 Chrome 回归再次全部通过（11.3 秒）。代码未提交。

本节完成时，真实 Provider 的长历史压缩与取消验收仍待补齐；后续专项已完成，见下一节。这里的工具取消单元测试使用真实 SDK 与确定性模型，不冒充付费 Provider 取消验证。跨浏览器/实机兼容性仍未完成。

## 真实 Provider 长历史压缩与取消专项（2026-12-09）

新增 opt-in `tests/real-provider-lifecycle.spec.ts`，使用用户已授权的本地代理与 `gpt-6.1-sol`，不替换或模拟模型响应。

- 长历史部分通过 SDK Journal writer 写入 48 条明确标记的历史夹具，用配置中的保守 32768-token 窗口触发自动摘要，检查 `context.compacted`、摘要中的历史约定、压缩前后估计、摘要请求用量与当前回答；刷新后比较同一持久摘要并观察禁止自动重发的窗口。夹具不是声称由真实模型生成的历史，也不把保守预算当成模型的实际上下文容量。
- 取消部分等待真实代理流式响应的 HTTP 200，再将一条需求放入 SDK 队列并点击停止；核对持久 `run.settled` 为 cancelled、排队输入未被 claimed、继续按钮可见，刷新后同一待处理需求保留且无新增模型请求。该验收仅证明客户端取消/连接处理和产品队列行为，不保证服务端计算或计费立即停止。
- 所有请求均通过当前进程环境提供临时凭据；测试只输出用量、状态和计数，不保存 Key。

首次执行的长历史测试失败：测试在配置内存凭据后使用整页导航，清除了 Key，未能提交模型请求。该问题属于测试导航方式错误；已改为真实产品的站内路由跳转，补充凭据/网络拒绝立即失败的检查，不改变产品内存凭据规则。

修正后两项真实验收通过：

```text
FLASH_REAL_PROVIDER_URL=http://127.0.0.1:5185/v1
FLASH_REAL_PROVIDER_MODEL=gpt-6.1-sol
playwright test ... tests/real-provider-lifecycle.spec.ts

✓ real provider compacts a long persisted history and restores the committed summary without resending (10.7s)
✓ real provider cancellation durably pauses queued input and refresh does not restart it (5.1s)
2 passed (16.6s)
```

长历史结果：48 条历史夹具、32768-token 保守预算；产生 1 条持久 `context.compacted`，估计由 **32496 降至 4501**，摘要保留 `TEAL_27` 约定并被后续真实回答使用。摘要请求使用 `gpt-6.1-sol`，完整用量为输入 14446 / 输出 109 tokens；后续主请求完整用量为输入 2263 / 输出 8 tokens。刷新后读取同一摘要记录，实际请求总数仍为 2，发布记录为 0。

取消结果：等真实服务 HTTP 200 流式响应后停止，Journal 结算为 `status=cancelled`、`reason=user_cancelled`、`durability=committed`、`cleanup=complete`、无未决工具调用。排队需求仍为 1 条，claimed 数量为 0；刷新后队列内容不变，“继续处理队列”可见，实际请求总数仍为 1，发布记录为 0。取消流未提供完整 token 用量，记录为 1 次 unknown attempt；不能把已知计数为 0 解读为没有费用，也不能据客户端中止保证服务端停止计算。

本节完成的是 Chrome + 该代理/模型组合的真实自动验收。服务端直接浏览器 CORS 限制、Safari 分区策略、实机和低内存设备边界仍按前述限制记录，不扩大为未经验证的保证。代码未提交，凭据未写入文件。

## WebKit 专项与验收缺口（2026-12-09）

增加 `playwright.webkit.config.ts`、`playwright.webkit-offline.config.ts`、独立正常磁盘配置 fixture、正常/临时存储对照及平台壳/opaque iframe 离线探测。新增 `test:webkit`、`test:webkit:offline` 和根 `check:webkit`。完整按方案逐项的证据与待办见 [15：验收矩阵](15-acceptance-matrix.md)，不再把原型起点表当作当前交付状态。

环境为 macOS 14.5 / arm64。原 Playwright 1.65.2 与该 OS 冻结 WebKit 2251 在页面创建前发生 `PushAPIEnabled` 协议不兼容；重新下载不解决，按上游已知兼容版本精确锁定 `@playwright/test@1.61.1`。驱动/引擎调整不改变产品 sandbox 或 CSP。

本阶段首先发现：默认临时 WebKit 会话不能直接写入 Blob（`UnknownError`），因此当时区分正常配置和私密/临时模式，不能把正常配置通过视为该问题已修复。后续 V4 字节适配已单独实现，并通过真实临时会话回归，见本文最后一节；底层原生 Blob 限制仍由对照测试保留证据。

结果：正常配置 **18 项通过（53.1 秒）**，包括生成/发布/独立使用/干净配置备份恢复、多图、队列、opaque 隔离、AppData 重载、CSV、文件手势、计算停止/超时、工具成功/失败和 Worker 终止恢复。

离线专项 **2 项通过、2 项失败（10.4 秒）**。许可证与真实 opaque 嵌入页断网失败→联网恢复通过；平台和运行域 CacheStorage 条目为 0，运行域未准备成功，平台断网刷新报内部错误，两条要求均保留为失败，未跳过。Workbox 内联尝试无效已撤回。当前不能宣称 WebKit 离线可用，也不能宣称 `check:webkit` 全通过。

驱动调整后的全仓构建/类型、259 项单元、6 项 SDK Chrome 浏览器、25 项产品/原型/运行器 Chrome 回归已通过。Chrome 离线探针曾因附加 iframe 被页面裁剪导致点击无效而失败，修正为视口内显式探针并等待 `runtime.loaded`，两项离线回归已转绿；不放宽任何产品运行策略。

完整复核还捕获了文件交互测试的布局时序：按钮文字出现时，AppFrame 的加载提示尚可能占位；测试现等待加载提示消失再点击，文件选择和下载连续 5 次通过（7.1 秒），没有用强制点击或取消宿主确认绕过。

最终标准 `pnpm check` 完整通过：全仓构建/类型检查、51 个文件 / 259 项单元测试、6 项 SDK Chrome 浏览器测试、25 项产品/原型/运行器 Chrome 回归、2 项生产 Chrome 离线/许可证检查。默认跳过的 4 项是已有独立通过证据的 3 项 opt-in 真实 Provider 测试，以及在 WebKit 专项中执行的 1 项存储模式探测。标准检查不包含 WebKit 的两个未通过离线要求；WebKit 专项结果仍单独保留，不能据此宣称全部方案验收完成。

PWA 跨构建更新和数据库升级阻塞证据已在下一节补齐。仍需支持最新 WebKit 的测试主机、真实 Safari/iOS/Android、低内存设备、系统键盘/IME/辅助功能等证据；详细步骤和证据范围见验收矩阵。上述自动测试不替代这些要求。

## PWA 跨构建更新与数据库升级专项（2026-12-09）

新增独立的 `test:upgrade`：测试服务器用 Vite 顺序生成两份真实生产构建，通过 HTML 构建标识和真实 Workbox 更新区分 A/B，不向浏览器伪造 Service Worker 事件。静态文件切换由本机测试控制端点执行，旧哈希资源保留供旧页读取。另用 Dexie 的真实 V1 schema 建立旧标签页连接，执行实际 IndexedDB 版本升级。所有模型请求只到测试服务器的本地 SSE 夹具，不使用真实凭据或付费服务。

TDD 与修复：

- 核心更新控制层先因模块不存在而失败，随后本页确认、激活前/接管时重新检查安全状态、输入写入失败阻止更新、并发确认合并、等待编辑会话清理等 6 项转绿。
- 生产浏览器最初证明：旧标签页阻塞提示在升级成功后仍残留；旧页收到 `versionchange` 后输入仍可编辑；另一个标签页激活新构建后，本页点击更新无法切到新版本。对应断言先失败，再接入修复。
- PWA 的安装/发现/激活仍由插件与 Workbox 负责；显式 `onNeedReload` 覆盖默认刷新，监听真实 `controllerchange`，每个页面必须自行确认且处于安全状态才刷新。其他标签页的激活不会强刷正在编辑的页面；本页在控制器已变更后仍可确认刷新。
- Composer 写入器移至轻量共享 registry，更新前等待本页所有输入写入和编辑会话清理，写入失败不激活、不刷新；不把整个 Chat 包加载为更新控制器的依赖。
- 实际 V1→V3 迁移成功后清除过时的阻塞提示，旧记录和输入保留。
- 加强到“最后输入尚未到防抖时限就收到 versionchange”时，断言先读回旧文本而失败；随后改为先冻结新操作、提交待保存输入，再关闭旧连接，并返回 false 抑制 Dexie 默认立即关闭。升级后旧页不继续写入或发起新生成；活动 SDK 请求会取消并关闭，旧编辑锁释放。

四项基础生产浏览器回归通过后，加强最后防抖输入和活动请求场景，五项最终生产 Chrome 回归全部通过：

```text
pnpm --filter @flash/toolbox test:upgrade
✓ two real builds never force-refresh an editor and preserve the latest input before explicit update
✓ a pending update cannot interrupt a running SDK request; leaving stops it and saves the composer
✓ an actual V1 connection blocks migration, shows the old-tab message and preserves input after release
✓ a page whose database receives versionchange stops accepting writes without refreshing
✓ versionchange cancels an active SDK request without reloading or losing unsent text
5 passed (33.2s)
Database blocked upgrade evidence: {"version":30,"marker":"preserve legacy data"}
```

这组回归已加入根 `pnpm check` 与 `test:toolbox`。最终完整 `pnpm check` 通过：全仓构建和类型、52 个文件 / **265 项单元测试**、6 项 SDK Chrome、25 项产品/原型/运行器 Chrome、2 项生产离线/许可证、5 项跨构建/数据库升级回归（31.6 秒）；共 **38 项浏览器检查**。默认跳过的 3 项 opt-in 真实 Provider 测试和 1 项 WebKit 模式探测都有各自已记录的专项证据。

PWA 专项当时没有关闭 WebKit 离线、私密模式二进制存储及设备验收缺口。后续私密/临时会话二进制存储已由下节独立补齐；离线和设备项仍未完成。没有使用实际付费凭据，没有提交代码。

## V4 字节存储与临时 WebKit 恢复（2026-12-09）

新增 `binary-storage` Dexie DBCore 适配：`blobs` 的 add/put/bulk/modify 路径统一将新 Blob/File 转为 ArrayBuffer 落盘，reading hook 还原 Blob API。转换复用 Dexie `waitFor`，本地字节读取期间所属事务仍存活；文件引用和内容一起提交或回滚。Blob、hash、MIME、字节数、引用 ID 和 ZIP 包格式对外不变，不生成用户发布版本。

产品库升到 V4（原生版本 40），通知旧客户端关闭连接。旧 V3 原生 Blob 行不做破坏性批量改写，可按旧格式直接读取；只有重写元数据/内容时转为字节，原 ID 和内容不变。诊断中的 schemaVersion 同步为 4，数据库升级浏览器夹具也更新为 V1→V4、外部未来版本 50。

TDD Red/Green：

- 4 项核心测试先有 3 项失败：新数据仍落 Blob、旧 Schema 版本仍为 30、bulk/modify 仍存 Blob；实现后全部通过。另验证精确非 UTF-8 字节、调用者 Blob 对象不被修改、旧记录延迟转换及事务失败整体回滚。
- 实际 WebKit 临时会话的二进制与图片测试先因原生 Blob 写入失败；字节后端修复后，完整生成/发布/备份恢复与二进制刷新先通过，图片刷新仍失败。
- 后者定位为 Composer 恢复时禁用 runtime 导致库忽略程序化附件回填。改为原生 fieldset 冻结用户操作，显式保护提交/新附件添加，让程序化恢复完成后再解锁。刷新后保留两张图、一份独立原图及相同引用，未把空附件列表覆盖回持久输入。

最终证据：

```text
pnpm --filter @flash/toolbox test:webkit:private
3 passed (14.2s)
  实际 SDK 生成/多轮草稿/发布/独立数据/干净临时 context 备份恢复
  [0,255,128,10,0,42] 刷新后精确读回，原生记录为 ArrayBuffer，领域 API 为 Blob
  两张图片、一份独立原图，刷新后引用不变，所有底层记录为字节

pnpm --filter @flash/toolbox exec playwright test -c playwright.webkit.config.ts tests/webkit-storage.spec.ts --grep "legacy Blob"
1 passed (1.6s)
  {"version":40,"id":true,"text":"legacy browser file","beforeBlob":true,"afterBytes":true,"afterText":"legacy browser file"}

pnpm check
全仓构建/类型通过；53 files / 269 unit tests passed
41 browser checks passed（SDK 6、产品/原型/运行器/字节兼容 28、离线/许可 2、更新/升级 5）

pnpm --filter @flash/toolbox test:webkit:offline
2 passed / 2 failed (11.0s)
```

默认 Chrome 回归也纳入字节精确读回、图片刷新、真实 V3 Blob 兼容；`check:webkit` 在正常配置后运行临时会话专项，再执行保留的离线断言。离线失败仍为运行域缓存准备与平台壳断网刷新，未删除、跳过或降低预期。字节后端不改变 CacheStorage、sandbox、CSP 或模型请求授权。

临时会话**内**刷新恢复已验证，不保证关闭私密会话后保留数据；真实 Safari/iOS 私密窗口、更新 WebKit、实机和低内存行为仍需相应环境证据。没有使用付费服务或提交代码。

## 原生缓存问题隔离与就绪误报修复（2026-12-09）

新增 `scripts/cache-storage-probe.mjs` 和 `probe:cache-storage` 命令。独立服务不加载产品、项目 fixture、Dexie、Workbox、构建器或 CSP；直接测试内存 Response、网络 Response、cache.add、重新打开/刷新读回、原生 worker 缓存及断网导航。

实际 8 个组合：Chrome 临时/磁盘配置 × 127.0.0.1/localhost 4 项均成功；冻结 WebKit 对应 4 项均未满足读回/刷新/离线要求，命令保留非零退出。WebKit 临时配置初次有 3 条文档缓存和 2 条 worker 缓存，刷新后未命中；磁盘配置立即读回即为 0 条、null 内容。另跑有界面、磁盘配置、127.0.0.1 单项仍失败。所有断网请求服务器增量均为 0。详见 [16](16-webkit-cache-investigation.md) 的完整对照，不扩大成正式 Safari 的普遍结论。

因此当前 CacheStorage 异常可在产品外复现，但另有可修复的产品缺陷：误报浏览器测试先实际显示“平台壳已缓存”，即便原生读回已为空。新增只读 `hasReadableOfflineResources`，检查当前壳 HTML/脚本/样式的成功响应及非空可读内容，安装、控制器与网络变化时重新检查，旧异步结果不能覆盖新状态；失败显示“离线缓存未就绪”。不写另一套缓存，不更改 Workbox、sandbox 或 CSP。

TDD：模块缺失先失败，3 项核心测试转绿；生产 WebKit 误报断言先失败后通过。Chrome 2 项离线回归通过，并加强了健康缓存真正显示就绪的断言。完整 WebKit 离线专项已重新执行，新增就绪验证通过、原有两项失败保留：3 passed / 2 failed（10.9 秒）。最终状态回归用公开壳缓存回收模拟正常引擎中的失效场景；原生问题的独立脚本不清理中途缓存，不伪造该失败。

标准检查完整通过：全仓构建/类型、54 个文件 / 272 项单元测试、41 项 Chrome 浏览器检查。最终 WebKit 离线专项重跑为 3 passed / 2 failed（11.7 秒），新增就绪回归用自己的测试配置模拟缓存回收并通过，原两条失败保持非零。无付费请求、无代码提交。

进一步区分较新 WebKit、正式 Safari 与当前冻结 OS/驱动组合，需要第二环境。本机预装 Docker Desktop 已有界启动成功，正在用官方 Linux/arm64 Playwright 1.61.1 容器、同一只读复现脚本进行对照；无凭据或仓库挂载，测试资源限制不算低内存实机证据。结果待记录。

## 用户修订：默认 Responses API 与自动模型目录（2026-12-09）

用户报告生成期间 `ResponseIncompleteEvent.incomplete_details.reason='length'` 的网关校验错误，并要求简化模型配置、自动填充所有模型 ID/名称、以 OpenAI Responses API 为默认。

实现：

- SDK 新增 `createOpenAIResponsesAdapter`，复用现有 SSE/Session/工具执行边界；请求 `/responses`、`store:false`、`max_output_tokens`、规范消息/图片、flat function 声明、function_call 与 function_call_output；保留加密 reasoning 的原生回放内容，凭据仍通过内存 resolver。
- 流式工具参数、文本、终态及用量按 Responses 事件投影；`response.incomplete` 的标准 `max_output_tokens` 和网关非标准 `length` 都映射到 SDK `length`，不执行截断工具参数。failed/error/缺少终态仍失败，不伪装完成。
- 新服务默认 `openai-responses`，原有 `openai`（Chat Completions）和 Anthropic 配置继续兼容，不静默改旧服务的协议。已授权的本地固定目标代理新增 `/v1/responses`，不新增任意转发目标。
- Settings 只需端点和 Key，保存时自动读取全部目录，名称优先用服务 `name/display_name`，否则用 ID，去重后全部配置；默认优先选中 `gpt-6.1-sol`。原先单模型字段、能力和限额放入可选高级设置，保留手动覆盖入口；刷新全部模型会更新整个目录，失败不覆盖原目录/凭据。
- 服务未返回能力/限额时使用明确未验证的生成配置默认值（128000 上下文、16384 输出，支持图文/工具），不是已确认模型能力。用户仍可覆盖。目录容量从 100 提升到 1000，增加 125 模型自动填充回归。
- 网关的 Pydantic 截断原文转为可操作的输出长度提示；已有文件保留且不发布，建议提高限额或缩小本次需求。该提示不声称修复服务端自身校验器。

TDD：Responses 模块缺失先失败；8 项协议回归涵盖图文请求、工具结果回放、encrypted reasoning、流参数、终态、截断兼容和失败状态。目录连接函数缺失先失败，补齐后自动目录/凭据/失败保留测试通过；错误提示模块缺失和 output_limit 提示断言分别先失败再修复。代理新增 Responses 透传断言通过。

浏览器：`provider-config.spec.ts` 2 项通过（5.1 秒），证明只填端点和 Key 即自动配置全部模型，菜单使用真实目录名称，默认只调用 `/responses` 并生成实际产物；截断 `length` 流得到输出长度提示，原生数据库中 files=0/releases=0，未派发不完整工具。既有 6 项产品回归与该配置测试同组首轮全部通过。

真实服务：沿用用户明确授权的本地代理和临时凭据，默认 Responses 协议、`gpt-6.1-sol` 的真实图文→SDK 文件工具→预览→显式发布→独立页加一/重置/刷新验收 **1 passed（59.1 秒测试耗时，总约 1 分钟）**。这次是实际 Responses 链路，不是 Chat Completions 夹具。历史压缩/取消专项仍显式保留 Chat Completions 协议，未冒充本轮 Responses 专项覆盖。

最终完整 `pnpm check` 通过：全仓构建/类型、56 个测试文件 / **285 项单元测试**、**43 项浏览器检查**（SDK 6、产品/原型/运行器/配置 30、生产离线/许可证 2、更新/升级 5）。付费 Provider opt-in 和 WebKit 模式探测仍按默认策略跳过，各自专项结果单独记录。

收尾完整检查曾发现 AppData 夹具在脚本 ready 前点击的竞态，测试改为等待真实 `Loaded` 事件；该场景连续 3 次通过，然后完整检查通过。未用强制点击、重试掩盖断言或更改产品数据行为。

简化配置截图由 `provider-config.spec.ts` 生成于 `apps/toolbox/test-results/provider-settings-simple.png`，实际检查默认 Responses、隐藏高级单模型字段，只填端点/Key 自动加载全目录；额外验证一次保存 125 个模型，突破旧 100 项上限。当前改动不关闭 WebKit 离线失败、Linux 对照待结果、真实设备与低内存验收缺口。代码未提交，凭据未写入仓库。

## Aborted 分类与用户要求延长时限（2026-12-09）

用户报告截图仅显示 `Aborted`。截图不足以确认该次真实原因；检查代码发现单模型请求 90 秒、整次生成 180 秒，且界面优先展示原始 error，隐藏 status/reason。TDD 用 30ms 请求时限复现：实际超时被持久记录为 failed/model_error，再修复为 stopped/model_request_timeout，包含实际超时毫秒，不自动重试；整次 time_limit 和主动 user_cancelled 保持分别记录。

产品提示改为优先使用持久 reason，区分单请求超时、总时限、主动停止；只有原始 Aborted 且无更明确原因时显示连接中断、原因不足，不断言用户点击停止。队列实际主动停止的浏览器回归通过，显示已停止生成且不展示原始 Aborted。

用户随后明确要求延长超时：产品单模型请求改为 **300000ms（5 分钟）**、整次生成 **600000ms（10 分钟）**；SDK 通用默认不变。固定目标代理单请求改为 **330000ms（5 分半钟）**，留出客户端取消余量并已重启，Responses 预检实测 204。模型/工具调用次数和发布规则不变，主动停止仍通过现有 signal 立即生效。

慢模型测试先在原时限下失败（181 秒时 signal 已 aborted），调整后转绿，模拟越过原请求/总时限后正常返回 completed。超时分类、慢模型、错误提示与代理子集共 16 项通过；无付费调用、无代码提交。

## 用户修订：保留旧协议，Codex 式完整执行时间线（2026-12-09）

用户再次指出网络仍使用 Chat Completions；原因是已有服务配置仍显式为 `openai`。提出迁移后用户明确要求“不要旧配置迁移了”，因此**不新增协议迁移、不改写旧服务、不把已有配置静默重解释为 Responses**。新服务仍默认 Responses；Composer 新增实际协议标签，点击直接打开当前服务。设置打开时定位最近选中的服务，用户显式选择 Responses 并保存后，下次连接按新协议建立；已在途请求不改协议。浏览器新增“旧服务不变、显式切换后仅请求 Responses”回归并通过。

执行展示从“聊天文本 + 底部工具分组”改为统一事件时间线，沿用 assistant-ui runtime/primitives：

- 按 Journal 顺序显示用户需求、服务公开思考摘要、助手说明、工具调用和运行结算，刷新与本机会话历史重建相同顺序；上下文压缩不删除原始执行记录的展示事实。
- Responses 请求 `reasoning.summary=auto`，新增规范公开摘要事件；增量通过既有 SDK observe 流实时显示，每次请求结算时提交公开摘要事件，失败/取消前收到的公开摘要也可恢复。加密 reasoning 仍只在原生回放中使用，显示模型不会携带或解密；不展示/编造未公开的内部思考。
- 模型仍在生成工具参数时显示文件提案与“正在接收参数”，不是把尚未执行的编辑标为完成。工具 started/settled 再投影实际执行状态，参数和结果可单独折叠、结果可复制；文本渲染，不执行原始 HTML，凭据字段/常见 Key 做脱敏，有界显示。
- 文件修改事务将 before/after Blob 引用与幂等收据一起保存，GC 保护引用；用户展开后校验 hash，由锁定 `diff@8.0.2`（BSD-3-Clause）生成只读逐行增删预览与计数。旧操作或导入只读聊天没有差异证据时明确说明，不用当前文件伪造历史。该视图不是应用源代码编辑器。
- 显示完成/中断/未知/部分完成及清理状态、工具/运行耗时；运行结算可展开真实模型请求次数、已知 token 与用量不完整状态，不把未核实费用显示为免费。

TDD：公开摘要请求/增量测试先失败，修复后通过；请求失败前摘要未持久化的断言先失败，再在 SDK 请求结算处提交。文件事务没有 before/after 记录的断言先失败，增加原子记录后转绿。时间线模块缺失先失败；随后顺序、公开内容保留、压缩/失败、精确已提交 diff、pending 提案与结构化输出脱敏测试通过，脱敏断言有真实 Red/Green。新旧协议切换、公开摘要、流式文件提案、差异、刷新/历史、工具失败与真实 Worker 中断均有 Chrome 回归。

真实服务使用用户已授权代理与 `gpt-6.1-sol` 再次验收：**1 passed（51.9 秒，合计 52.8 秒）**，捕获 **6 个成功 Responses 响应、0 个 Chat Completions 响应、5 个工具步骤**，完成图文生成/发布/独立页操作和刷新。该服务本次返回公开摘要数为 **0**，因此界面没有伪造思考；公开摘要实时展示以实际 SDK + SSE 夹具另行验证。截图由专项生成于 `apps/toolbox/test-results/codex-style-execution.png`。

完整标准检查通过：全仓构建/类型、58 个文件 / **298 项单元测试**、**46 项浏览器检查**（SDK 6、产品/原型/运行器/执行时间线 33、生产离线/许可 2、更新/升级 5）。默认跳过的付费 Provider 和原生 WebKit 模式探测仍单独记录专项结果，没有作为本轮默认检查的付费请求。

当前改动不迁移旧配置、不增加不可信应用可调用的能力，不关闭既有离线/实机验收缺口。`diff` 许可已由构建收集，源码差异仅在用户展开对应已提交操作时读取与展示。代码未提交。

## 全仓结构重构与 Agent 指南（2026-12-09）

按用户授权完成分层职责整理，业务行为保持：SDK Provider 改为 `ModelProvider` 抽象类及三个协议实现；旧工厂保持兼容。产品配置、生成、存储、发布恢复、编译、运行沙箱、归档、维护、输入、执行投影和平台生命周期分别归属领域目录。产品 Session 和 Worker 改为显式 SessionPort 组合，不覆盖 Session 方法；SDK Host 通过关闭通知管理所有权。实时执行展示以可测试 reducer 管理，工具步骤共用一次关联投影。

UI 拆分 editor/chat/settings/runtime/infrastructure/platform，原型移入 prototype；中立 Worker DTO 不反向依赖页面服务。旧入口为 re-export，Core 公共导出显式列出；样式按有序入口分组，Playwright 服务器配置和本地 Provider 操作放入 support。

根目录新增 `AGENTS.md`，规定模块归属、业务不变量、TDD、兼容路径、验证和验收边界；新增 `check:architecture` 并纳入 `pnpm check`，防止跨层导入、Worker 使用页面单例、覆盖 Session 方法及兼容入口重新承载实现。新非侵入适配断言、架构规则、stream reducer 均观察 Red 后转 Green，纯提取依托原有特征测试。

最终标准检查完整通过：**302 项单元、46 项浏览器检查**，构建/类型通过，**219 个文件 / 0 架构违规**。生产运行壳的 index/compute/offline HTML、响应头，以及两份展开 CSS 的 6 项基线 Hash 全部一致。数据库保持 V4/native40，旧模型配置和备份格式未迁移。

重构开始前基线已有一个产品浏览器夹具时序失败：HTML 可见早于首次 AppData 读取结束。夹具增加明确 ready 标记，测试等待该事实后再操作，原数据新增/备份/恢复要求保留；同场景与最终全量检查通过。不是通过降低产品断言掩盖失败。

详见 [17：结构重构](17-structure-refactor.md)。重构后 WebKit 常规 **19 项通过（57.2 秒）**、真正临时会话 **3 项通过（12.9 秒）**；离线专项 **3 项通过、原 2 项失败（11.3 秒，退出码 1）**，仍为运行域条目为空、平台断网 reload 内部错误，原成功断言未改变。结构重构和指南已完成，既有缓存/实机缺口不关闭。本轮无付费请求、无提交代码。

### Linux 缓存对照返回

此前后台运行的官方 `mcr.microsoft.com/playwright:v1.61.1-noble` Linux/arm64 最小复现现已结束：**4 cases / 4 failed，退出码 1**。临时配置初次可读、刷新后丢失缓存，持久配置立即读回为空；两个 loopback 域名均复现，断网导航均失败。不能继续把现象仅归因于 macOS 冻结引擎；同版本驱动下的跨 OS 复现仍无法区分共同引擎/驱动与测试条件。详见 [16](16-webkit-cache-investigation.md) 的镜像 digest 和完整边界。该脚本无产品代码、模型凭据或付费调用；结果不替代实机或低内存验收，原离线失败断言保留。

## 移除未上线应用的旧版兼容（2026-12-09）

按用户要求，应用没有已上线版本或历史兼容承诺。`AGENTS.md` 明确只维护当前代码、API、数据库和文件格式；删除旧 Core 根目录和页面 re-export、SDK Provider 工厂与供应商子路径别名，所有调用方直接使用当前模块或公共入口。架构检查禁止重建或引用已删除入口。

产品数据库合并为首版完整 schema（Dexie V1 / 原生版本 10），删除 V1→V4 迁移及旧库夹具；二进制只持久化 ArrayBuffer，对领域仍提供 Blob。旧 Blob 存储行明确拒绝，不自动迁移或清空本机数据。原型只通过 `?prototype=1` 显式启用，原型内链接和测试一并更新。当前支持的三种模型协议、发布历史、浏览器能力适配及正常 PWA 更新输入保护保留。

TDD：完整首版 schema、拒绝 Blob 存储行的两个行为断言先失败后通过；禁止引用旧入口的架构断言先失败后通过。旧 Blob 浏览器测试替换为当前 schema 的字节写入、重新打开、读取和元数据重写验证；删除旧数据库迁移专项，保留跨构建更新和 `versionchange` 的四项输入/请求保护测试。文档已同步当前 API、schema 和路由，先前验收记录标明历史范围。

完整 `pnpm check` 通过：**186 个实现文件 / 0 架构违规、307 项单元测试、45 项浏览器检查**（SDK 6、产品/原型/运行器/存储 33、生产离线/许可 2、更新保护 4），构建及类型检查通过。默认跳过 3 项付费模型和 1 项 WebKit 专属探针，没有将跳过项计作通过。未新增付费模型调用，未提交代码。WebKit 离线、真实移动设备和低内存实机的既有验收限制仍保留。

补充验证：旧 `app` 参数不能单独进入原型的 Chrome 回归 **1 项通过**；最终架构、类型和 `git diff --check` 通过。WebKit 常规首次运行 **18 项通过、1 项失败**：失败发生在刷新后展开“检查应用”的“工具结果”时，Composer 拦截点击；当前 schema 字节读回和原生存储模式探针均通过。未修改样式或放宽点击断言。

该失败项使用 `pnpm --filter @flash/toolbox exec playwright test -c playwright.webkit.config.ts tests/tool-steps.spec.ts --grep 'keeps failed validation' --trace on` 单独复跑 **1 项通过（5.7 秒）**。没有据此把首次完整专项记为全绿；点击遮挡为未稳定复现的验收限制。

`pnpm --filter @flash/toolbox test:webkit:private` **3 项通过（13.1 秒）**：真实临时 context 中生成/发布/备份、字节精确读回及图片/原图刷新恢复均通过。本轮未重复运行已有失败的 WebKit 离线专项，也未进行真实手机或低内存实机验收。

## 改进 01：发布就绪状态与不可用原因（2026-12-10）

Contracts 新增 `PublishBlockerCode`、`PublishBlocker`、`PublishReadiness`，Core `projects/publish-readiness.ts` 实现纯投影与优先级。检查覆盖数据库、所有权、恢复、运行、全部未结算输入、内容、当前报告/策略/构建配置、运行证据 sourceHash、无新修改；查询未知与预览明确失败分别表达。发布事务重新读取事实并共用投影，原租约 fencing、草稿/发布 CAS、幂等收据和 Schema 校验保留，没有新增数据库表或持久字段。

编辑页使用同一只读事务查询发布证据及输入状态，顶栏显示首要原因，详情提供全部阻塞项和焦点跳转。队列与执行中/需恢复需求分开计数；预览重载复用现有 AppFrame。确认弹窗共用 readiness，草稿或当前发布变化使原意图失效；事务失败保留弹窗及说明，重开确认仍保留用户输入。方案 17 的发布说明建议和成功区域未在本轮扩展。

TDD：投影模块缺失先失败，明确运行失败与尚未加载的区分断言再次观察 Red 后转 Green。单元覆盖原因优先级、未知状态、Hash/项目/报告引用/策略/构建配置不符、未结算输入和运行加载证据；事务回归覆盖无 queueId 的 pending/accepted/interrupted、过期 runtime check、报告跨项目及现有并发草稿冲突。新增浏览器专项覆盖窄屏键盘焦点、状态原因、输入计数、过期证据、发布事务拒绝后不丢说明、意图失效及最终仅创建一个 Release。

完整 `pnpm check` 通过：**189 个实现文件 / 0 架构违规、61 个测试文件 / 315 项单元、49 项浏览器检查**（SDK 6、产品 UI 37、生产离线/许可 2、更新保护 4）。新增发布就绪专项 3 项均通过，构建及全仓类型检查通过。3 项付费模型 opt-in 与 1 项 WebKit 专属探针按既有配置跳过，不计作通过。无新增付费调用、无代码提交；本轮没有重复 WebKit 离线或真实移动/低内存实机验收，既有缺口保留。

## 全部 17 项交互改进落地（2026-12-10）

按用户扩展目标完成 [改进索引](improvements/README.md)全部 17 项。代码覆盖发布前后、按轮撤销/找回、错误修复审阅、预览视口/移动提示、应用墙排列/菜单/副本、凭据解锁/模型搜索、截图标注及隔离壳协作选取、测试数据副本/重置、创建示例、队列原子取回与故障恢复、备份水位/收据/提醒。模块归属、目标契约和安全边界同步写入 AGENTS 与结构说明。

当前仅声明数据库 V2/native20 完整目标 schema；runtime protocol 与 SDK Worker RPC 直接替换为 2，未保留旧协议/旧 namespace/void 取消 API 适配。API Key 仍只在内存，不进入输入、数据库、Journal 或报告。截图、位置和错误加入需求都需用户明确发送才调用模型；副本、测试数据、示例和备份提醒不发起模型调用。

最终顺序命令 `pnpm check && pnpm --filter @flash/toolbox test:webkit && pnpm --filter @flash/toolbox test:webkit:private` **完整通过**：216 实现文件 / 0 架构违规；全仓构建/类型；71 测试文件 / **335 项单元**；标准流程 **60 项浏览器检查**（SDK 6、产品 UI 48、生产离线/许可 2、更新保护 4）；WebKit 常规 **30 项通过**，临时会话 **3 项通过**。新增交互专项 11 项在 Chrome/WebKit 均通过；1000 模型滚动、搜索、键盘及冒号 ID 测试通过。

过程中的失败均保留原要求修正：旧开发服务协议不匹配已重启并补 bootstrap 变更监听；标注遮罩/按钮覆盖和真实 CSS viewport 边框差已修正；缺 Key 测试改验解锁弹窗后仍保留输入；取消回执已落 Journal 但产品确认中断的故障注入先失败，再用原回执对账；未分配项目的创建草稿不计作第 5 个真实项目；计算夹具等待宿主实际 Loaded 后再点击，计算值/取消时限断言未降低；离线探针改为当前 protocol 2，原离线成功要求未删除。

没有付费模型调用、没有代码提交。桌面模拟视口、WebKit 结果不等于真实手机/触控软键盘/低内存实机；既有 WebKit 离线缺口仍保留。各项代码映射与完整验证见 [改进实施记录](improvements/IMPLEMENTATION.md)。

### 06 关闭缓存连接生命周期追补

后续完整流程回归复现：忘记 Key 虽然关闭了 Worker/client，编辑 hook 仍缓存旧连接，重新解锁后读取已关闭连接的快照，Worker 数仍为 1。修正为显式关闭状态及共享关闭 Promise，重连前清除失效引用/缓存键，关闭中的观察流和活动结果不再访问失效 Remote；重复关闭完整等待后才释放资源。

新增空闲和活动请求两条完整“停止并忘记 → 解锁 → 显式重发”浏览器回归，验证原 Worker 关闭、解锁不发送、文字/图片保留、新 Worker 完成新修改。Chrome 相关产品 27 项、WebKit 生命周期 2 项、更新/版本变化保护 4 项通过；全仓类型、架构（216 文件 / 0 违规）及 `git diff --check` 通过。追补未重新运行原始全量命令，结果不混入此前 335/60 的计数；无付费调用、无提交。详见 [06 追补证据](improvements/IMPLEMENTATION.md#06-生命周期追补)。

### 06 创建期间关闭与过期凭据结果追补

新增延迟真实创建回复的两条失败回归，均观察到旧 Worker 未关闭（0，预期 1）：创建中忘记 Key，以及创建期间替换凭据世代。现把连接关闭登记移到 `createSession` RPC 前，忘记时先使凭据世代失效并等待全部登记的关闭操作；创建中未知 session ID 的 Worker 直接终止，迟到回复不会使其进入缓存。

创建返回、写入编辑缓存和发出新输入前均检查连接/凭据是否有效，缓存键使用实际创建凭据世代。两条新回归定向 **2 passed（9.7 秒）**，验证零旧模型请求、正文/图片保留、迟到结果丢弃，以及重新解锁后必须显式发送才建立新 Worker 并完成修改。全仓类型与架构检查通过；后续相关场景的追补验收记录在 [实施记录](improvements/IMPLEMENTATION.md#创建窗口与凭据世代追补)。

追补复验完成：Chrome 相关产品 **29 项通过（1.6 分钟）**、WebKit 四条生命周期 **4 项通过（35.6 秒）**、更新/版本变化保护 **4 项通过（1.1 分钟）**；类型、架构（216 文件 / 0 违规）和差异格式检查通过。本轮没有重复原始全量检查，不混入原始计数；无付费调用、无代码提交。

### 06 编辑器退出及数据库过期追补

为首次和替换连接分别增加离页、原生数据库 `versionchange` 回归，先复现创建中 Worker 未关闭和首次提交 URL 意图迟迟未消费。创建现绑定编辑器生命周期及连接世代的取消信号，清理等待创建中/已建立连接后释放租约，拒绝失效结果进入缓存；原始请求和新 Composer 草稿各自保留文字/图片，重新进入只在显式发送后执行。

数据库过期同步取消编辑器，等待输入刷写及资源清理后关闭宿主数据库。完整复验又发现活动请求取消结算重开 Worker 数据库与宿主互相等待，已改为保留 Worker 当前连接结算后由宿主关闭，更新保护四项随即通过。

最终代码再次完整执行 **`pnpm check` 并通过**：216 个实现文件 / 0 架构违规，全仓构建与类型通过，71 文件 / 335 项单元通过；SDK 浏览器 6 项、Chrome UI 56 项、生产离线 2 项、更新保护 4 项，共 **68 项标准浏览器检查通过**。WebKit 八条生命周期专项另 **8 项通过（47.9 秒）**；差异格式检查通过。无付费请求、无代码提交；真实手机/低内存和既有 WebKit 离线限制未据此宣称完成。详见 [最终完整复验](improvements/IMPLEMENTATION.md#最终代码完整复验)。

## 云化改版：移除本地模式 + 前端选模型（进行中）

按“浏览器只负责 UI/登录/实时展示，Project/Draft/Release/AppData/Agent Loop/模型调用全部在云端，模型只能从服务端目录选择”的方向实施，接续此前已完成的 BFF/Worker/OpenSandbox 骨架。本节只记录当前已完成、本轮 TDD 证据与剩余缺口，不把设计目标当成已交付。

### 已落地

- 前端删除本地权威链路：本地 Provider/Key 表单与解锁弹窗、`useModelSelection`、`CredentialVault`/`app-context`、本地 Agent/Artifact/Backup Worker、Dexie 项目/草稿/发布读写、输入持久化与备份入口，以及依赖它们的验证页 `runtime-lab`。PWA 壳缓存保留，但不再宣传本机存储与离线生成。
- 新增云端前端骨架：`infrastructure/cloud-api.ts`（同源 Cookie 请求、幂等 `clientRequestId`、错误码）与 `cloud/`（登录/注册、应用墙、创建、编辑器、云端模型菜单、Run 观测视图）。应用墙、创建页、编辑器、独立页均以云端项目为事实来源。
- 云端模型目录：`model-catalog.ts` 从服务端配置读取条目与 API Key 环境变量，`GET /api/cloud/models` 只返回脱敏描述（无 endpoint、无 Key、无 Key 变量名）；Run 提交携带 `modelId`。
- BFF 已提供的云端 API：`GET/POST/PATCH/DELETE /api/cloud/projects`、`GET /drafts/current`、`POST/GET /blobs`、`POST /sessions`、`POST /sessions/:id/runs`、`GET /runs/:id`、`POST /runs/:id/cancel`、`GET /runs/:id/events`（SSE + cursor）。
- `pnpm dev:cloud`：构建并启动 BFF+Worker，Vite 以同源 `/api` 代理到本机 BFF；开发数据落在 `.cloud-data/`（已忽略）。

### 本轮 TDD（先 Red 后 Green）

| 行为 | Red 断言 | Green |
| --- | --- | --- |
| 能力不匹配 | 图片输入 + `capabilities.images=false` 的模型不再被放行，期望 `INVALID_MODEL_CAPABILITY`；失败前抛出的断言先失败 | 提交前校验，且不产生 submission/租约（用同 `clientRequestId` 重试成功断言） |
| 运行中切换模型 | 期望 409 `MODEL_SWITCH_BUSY`，实际先得到 `PROJECT_BUSY` | 按 Session 记录活动 Run，切换被拒绝且失败请求不消耗 `clientRequestId` |
| Worker 重启恢复 | 期望 `last_model_id` 持久化并按同 Session 继续，实际为 `null`/Session 不存在 | 提交前懒恢复 Session，持久化所选模型，其他用户提交被拒 |
| BFF 模型错误映射 | `MODEL_SWITCH_BUSY` 未映射会变 500；Project DTO 缺 `description/currentReleaseId/...` | 400/409 映射齐全，DTO 扩展且不含 `ownerUserId` |
| 重复提交 | 幂等重放在 Run 运行中应返回原 Run，改为前置校验后先失败 | `findSubmission` 只读幂等查询前移，重复请求仍返回原 Run |
| Session 所有权 | 同 Worker 内已打开 Session 的直接复用会跳过 owner 校验 | 每次提交都通过 `getOwnedSession` 复核 owner 与 project |

顺带修复：云端观测请求游标参数由 `after` 改为与 BFF 一致的 `cursor`，并修正 SSE 帧（`id:`/`event:`/`data:`）解析与文本增量投影；Worker 在关闭过程中因信号退出不再被当成崩溃（原实现会把正常停机报成 `Cloud service shutdown failed: Worker exited (SIGTERM)`）。

### 验证

```text
pnpm test:unit                      # 86 文件 / 402 项通过、2 项 skip
pnpm check:architecture             # 213 文件 / 0 违规
pnpm --filter @flash/toolbox build  # tsc + vite build 通过
pnpm --filter @flash/cloud-agent-service typecheck
```

### C1-C4 收尾（TDD 完成）

- **C1 云端 API**：
  - 抽出 `@flash/toolbox-compiler`（平台无关编译/策略/审核库），产品 Core 与云端服务共用，架构检查新增纯包约束。
  - `CloudPublisher` 在 Node 侧用 esbuild adapter 权威编译草稿：解析审核库并计算内容 Hash，失败不落 Release；`releases` 表按项目递增编号、`operation_id` 幂等、指纹冲突 `OPERATION_ID_REUSED`，事务内校验草稿/当前 Release CAS、Writer 租约与活动 Run，`NO_CHANGES` 拒绝无变化发布。
  - BFF 新增 `POST /projects/:id/publish`、`GET /projects/:id/releases[/:releaseId]`、Release/Draft 文件下载、`GET /sessions/current`、`GET /sessions/:sessionId/messages`（安全投影的聊天历史）、`GET /sessions/:sessionId/journal`（去除私有模型请求与推理载荷的执行时间线事件）、`POST /drafts/compile`、AppData preview/production（get/list/set/remove，CAS + 幂等 + 配额）、`DELETE /api/cloud/account`（先置待删除阻止访问，再清理产品数据并删除认证账号，失败保留可重试状态），Worker 启动时 `reconcileInterruptedRuns` 将中断 Run/Submission 置 `needs_recovery`、清理孤儿沙盒尝试与过期租约。
- **C2/C3 前端与回归**：
  - 编辑器复用 `GET /sessions/current`（提交时才懒建 Session，`SESSION_NOT_FOUND` 自动重建），进入即请求 `drafts/compile` 预览当前草稿，可填发布说明发布并跳转独立页；独立页按 Release 加载产物；聊天区通过 Run 的 SSE observation 实时显示文本/思考摘要/工具参数，并在每个 `committed` 边界刷新 Session Journal 时间线，刷新后仍能恢复历史对话与工具执行细节。
  - 新增 `CloudAppFrame`：沙盒 iframe + CSP、静态资源 data URL 内联、`flash.data`（preview/production 隔离）、`flash.compute` 本地执行与能力白名单校验。
  - 删除针对本地模式的旧 Playwright 用例/配置，改写为真实云端栈用例：注册→邮箱验证（`CLOUD_VERIFICATION_OUTBOX`）→登录→种子草稿→预览→发布→生产运行与 AppData 隔离→账号删除；根 `verification/browser.spec.ts` 改为云端冒烟。
- **C4 清理**：删除死编辑器组件与旧测试夹具/脚本，移除前端未使用依赖（dexie/comlink/esbuild-wasm/react-hook-form 等），`verification-provider.ts` 末步改为生成后直接收尾（云端不再有 `check_app`/`preview_app` 工具）。

### 验证（收尾后）

```text
pnpm test:unit                      # 87 文件 / 414 项通过、2 项 skip
pnpm check:architecture             # 198 文件 / 0 违规
pnpm --filter @flash/cloud-agent-service build/typecheck
pnpm --filter @flash/toolbox build/typecheck
pnpm --filter @flash/toolbox test:ui   # 云端 E2E 2 项通过
pnpm test:browser                   # 云端冒烟 1 项通过
```

### 第二阶段收尾（全部计划项）

- **Auth**：allowlist 为空进入公开注册模式且仍强制邮箱验证；Sign out 与 401 清理 UI 状态跳转 `/login`；注册/登录/验证/密码重置限速规则；生产邮件 HTTP adapter（`email-adapter.ts`）与开发验证链接 outbox；邮箱验证页与 allowlist 外注册失败提示。
- **Draft / Preview / Release / Restore**：`GET /projects/:id/drafts/:revision/files` 与 `files/*` 下载；`POST /projects/:id/preview`、`GET /projects/:id/previews/:revision`；`GET /api/cloud/releases/:releaseId[/artifact][/files]`；`POST /projects/:id/restore` 把历史 Release 恢复为草稿且不移动当前 Release 指针；服务端编译/发布就绪判定与 `DRAFT_FENCED_OR_STALE` 映射。
- **AppData**：`GET/POST /projects/:id/app-data`；`app_data` 增加 generation 维度，preview 绑定当前 Draft revision（`preview:<revision>`）、production 绑定当前 Release `dataSchemaVersion`（`schema:<version>`）；generation 不匹配分别返回 `PREVIEW_EXPIRED` / `DATA_GENERATION_CHANGED`，预览写入不污染正式数据，CAS/幂等/配额沿用事务。
- **Run 恢复**：`POST /api/cloud/runs/:runId/reconcile` 支持用户确认 `discard`/`mark_failed`，不自动重放；前端 RunView 恢复 observation frames/cursor，刷新后恢复 Run 状态，`clientRequestId` 持久化幂等恢复同一 Run，并可停止运行中的 Run。
- **账号删除**：`deletion_operations` 持久台账（operationId、阶段状态、资源状态、失败信息）；删除前阻止云端 API 使用，取消活动 Run/Sandbox、清理 Journal/Project/Session/不可达 Blob、最后删除认证账号；失败注入后可用同 operationId 重试，`GET /api/cloud/account/deletion/:operationId` 查询未完成资源；前端账号设置支持密码确认、失败提示与重试。
- **前端**：模型菜单显示 provider/能力/价格、运行中禁用、无 API Key 输入；发布历史与恢复草稿入口；生产/预览 generation 传参；邮箱验证页；401/403 错误处理；运行时桥接支持 `flash.data`、`flash.compute` 与 `flash.files`（pick/read/createOutput/download，按 manifest capability 授权，实例内句柄与配额限制，下载由宿主触发）。
- **测试**：新增/扩充 store、BFF、worker-service、auth、service-process、email adapter 单测；Playwright C2 覆盖未登录跳转、allowlist 外注册失败、allowlist 内注册→验证→登录、模型菜单仅服务端目录且无 Key 输入、401 清理跳转、编辑→预览→发布→独立运行→AppData 隔离/持久化→失败诊断→历史 Release→恢复草稿→账号删除；C3 opt-in 真实 OpenSandbox + 确定性模型夹具覆盖生成→命令观察输出→刷新恢复→发布→独立运行→取消→切换模型继续对话→另一用户全部 404。

### 验证（第二阶段收尾）

```text
pnpm check                              # 全仓构建/typecheck；88 文件 / 428 项通过、2 项 skip
                                        # 根云端冒烟 1 项通过；toolbox E2E 5 项通过、1 项 opt-in skip
CLOUD_E2E_OPENSANDBOX=1 \
CLOUD_OPENSANDBOX_URL=http://127.0.0.1:8080 \
CLOUD_OPENSANDBOX_API_KEY=... \
CLOUD_OPENSANDBOX_IMAGE=node@sha256:... \
pnpm --filter @flash/toolbox exec playwright test tests/cloud-run.spec.ts   # 1 passed（真实 OpenSandbox 闭环）
```

### 后续可选

- 生产 OpenSandbox backend 隔离强度与安全验收；生产部署需配置可信代理头以让认证限速按真实客户端 IP 分桶；`pnpm check` 默认不启动 OpenSandbox，C3 需显式 opt-in。
