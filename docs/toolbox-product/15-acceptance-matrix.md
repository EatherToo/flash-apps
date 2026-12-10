# 15 · 验收证据与剩余缺口

本表按 [12](12-delivery-and-acceptance.md) 的验收要求记录证据范围。自动测试、桌面浏览器引擎、模拟移动视口和真实设备不是同一种证据。任何一列通过都不自动代表全部方案完成。

## 自动验收范围

| 方案要求 | 已有证据 | 尚缺的证据 |
| --- | --- | --- |
| 领域事务、CAS、幂等、迁移、配额与恢复 | Vitest、fake-indexeddb，关键路径再由 Chrome IndexedDB 回归 | 各支持浏览器的配额拒绝、磁盘/进程故障实测 |
| 应用隔离：独立 origin、opaque iframe、禁止平台 DOM/IndexedDB | Chrome `runtime.spec.ts`；WebKit 正常配置回归通过 | 实际 Safari/iOS Safari 与 Android 浏览器的设备覆盖 |
| AppData 持久化、草稿/发布/历史数据隔离 | 核心测试、Chrome 运行器重建与干净浏览器备份恢复 | 浏览器主动回收存储、系统驱逐页面后的设备恢复 |
| 二进制持久化 | 首版完整 schema、ArrayBuffer 字节后端、精确 hash、事务回滚；不支持旧 Blob 行及历史迁移。历史 WebKit 临时会话证据见下文，本轮验证见实施进度 | 临时会话结束后的清理由浏览器决定；实际 Safari/iOS 私密窗口和低内存设备仍未验收 |
| SDK 生成、发布版本、独立使用、备份恢复 | Chrome `product.spec.ts`；WebKit 正常配置回归通过 | 实机触控、系统文件框与浏览器退出/恢复 |
| 工具步骤、失败、中断恢复与队列 | 核心 TDD、Chrome/WebKit 真实 Worker 终止回归通过 | 系统杀进程后的实际设备恢复 |
| 真正付费 Provider 图文、工具、发布 | Chrome → 本地代理 → `gpt-6.1-sol` 验收通过 | WebKit 的真实服务调用尚未单独执行；不等于所有 Provider 均验证 |
| 真正付费 Provider 长历史压缩和取消 | 真实 `context.compacted`、用量、取消结算、队列未领取和刷新不重发的证据已记录 | 长时间低内存设备下的同类行为 |
| 平台与运行域各自的离线准备 | Chrome 生产构建下实际断网刷新；WebKit 平台和运行域缓存条目均为 0，断网刷新失败 | WebKit 离线完整能力未通过；实际 Safari ITP 与长期存储清理未验收 |
| 跨站 opaque iframe 离线边界 | Chrome 顶层缓存不能让嵌入导航离线；Chrome/WebKit 断网失败后联网重载通过 | WebKit 运行域缓存未准备成功，不能宣称离线运行；跨站缓存行为仍是限制 |
| 图片/剪贴板、IME、键盘、手机布局 | Chrome 真剪贴板粘贴、缩图确认、键盘展开与 390px 视口 | iOS/Android 系统剪贴板、拼音/日语 IME、屏幕键盘及辅助功能实机测试 |
| 文件、下载、计算超时/停止、销毁 | Chrome 与 WebKit 正常配置运行器测试通过 | 移动端系统下载交互和系统内存压力 |
| PWA 更新、数据库升级阻塞 | 两个真实生产构建、跨标签页不强刷、运行请求停止、输入/会话清理、真实 V1 阻塞迁移与 versionchange 冻结，5 项 Chrome 专项通过 | WebKit 和真实设备上的同类升级行为未单独验收 |
| 开源许可与离线依赖 | 生产构建输出主图/Worker LICENSE/NOTICE；离线资源校验测试 | 不等于完整传递依赖安全审计 |

## 本次 WebKit 专项

命令：

```sh
pnpm exec playwright install webkit
pnpm --filter @flash/toolbox test:webkit
pnpm --filter @flash/toolbox build
pnpm --filter @flash/app-runtime build
pnpm --filter @flash/toolbox test:webkit:offline
```

使用 Playwright 自带桌面 WebKit，复用正式产品、运行器与工具步骤测试，不替换成静态页面。它不等同于系统 Safari，也不等同于真实 iPhone。Chrome 专用的全局剪贴板权限测试没有强行套入 WebKit；该项保留为明确缺口。

环境为 macOS 14.5 / Apple Silicon。首次使用 Playwright 1.65.2 时，WebKit 页面尚未创建就因 `Unknown setting: PushAPIEnabled` 失败；重新下载引擎仍使用 macOS 14 的冻结 WebKit 2251。[上游 issue #42964](https://github.com/microsoft/playwright/issues/42964) 记录了驱动 1.62+ 与此冻结引擎的协议不兼容。测试依赖改为精确锁定 `@playwright/test@1.61.1`，以运行相同引擎；不会把此结果描述为最新 WebKit 覆盖。最新引擎仍需支持的更新 macOS 或其他测试主机。

默认 WebKit 临时会话另有 Blob/IndexedDB 限制：产品运行器夹具在创建源文件时实际失败，错误为 `UnknownError: Error preparing Blob/File data to be stored in object store`；离线刷新也失败。正常模式验收改用每项测试独立、测试后删除的磁盘配置，保留原有所有产品和隔离断言；Chrome 仍用原来的默认上下文。增加单独存储能力回归，区分正常与临时会话，不把临时会话未支持的能力算作通过。此差异也有 [上游 issue #42795](https://github.com/microsoft/playwright/issues/42795) 记录。

上述原生 Blob 写入限制仍存在，但产品的数据层已在 V4 改为字节落盘；临时会话不再依靠持久测试配置才能工作。专项明确使用 WebKit 默认临时 context，已通过文件/图片保存与会话内刷新恢复，见下文；这不等于关闭私密会话后保证保留数据，也不等于真实 iOS 私密窗口已经验收。

正常配置结果：

```text
pnpm --filter @flash/toolbox test:webkit
18 passed (53.1s)
```

覆盖 5 项正式产品流程、9 项运行器、3 项工具步骤、1 项正常/临时存储差异。生成流程使用实际 SDK Worker 和本地确定性模型网关；没有把它描述为 WebKit 上的付费模型验收。隔离、AppData 重建恢复、发布实例固定、干净配置导入 AppData、多图缩放、工具失败和真实 Worker 终止、文件手势与计算终止均在其中。记录的引擎 API 版本为 `browser.version() = 26.5`，平台 `darwin/arm64`；OS 和冻结构建限制仍按上文记录。

离线仍有失败证据：正常配置下，平台和运行域存在 Workbox cache 名称但条目均为 0；单独 `cache.add('/index.html')` 后查询也返回空列表。准备页显示“运行壳未完整缓存，请联网重试。”；原有离线就绪断言确实失败，没有标为通过。平台壳单独断网刷新报 `WebKit encountered an internal error`。尝试 Workbox runtime 内联没有改善，已撤回，不保留无证据的产品改动。

```text
pnpm --filter @flash/toolbox test:webkit:offline
2 passed / 2 failed (10.4s)
```

通过的是生产许可证与独立边界测试：后者在不放宽 `allow-scripts` sandbox 的情况下确认在线嵌入页不能访问平台 DOM/IndexedDB，断网重新导航确实失败，联网后重新挂载并操作计数器成功。失败的是“两个 origin 都准备好并可断网刷新”和平台壳独立断网刷新，未跳过或降低它们的预期。该命令因此仍返回非零，`pnpm check:webkit` 不能称为全绿。

当前环境只能证明上述冻结引擎的行为。要确认最新 Safari/WebKit 是否仍有这些限制，需要支持当前引擎的更新 macOS/其他测试主机；真机和低内存项仍按下文执行。

驱动和测试 fixture 调整后的标准 `pnpm check` 完整通过：构建、类型、259 项单元、6 项 SDK Chrome 浏览器、25 项产品/原型/运行器 Chrome 测试、2 项生产离线/许可证检查。它不包含 WebKit 离线未通过项，不能覆盖掉这里的失败结论。

## 需要真实设备的验收

以下项目不能在这个桌面工作区中假装完成。它们不要求先放宽 sandbox、CSP 或存储隔离：

1. **iPhone/iPad Safari**：记录设备、iOS/Safari 版本；验证图文创建、触控面板、键盘/IME、系统选图与下载、后台返回、站点存储与跨站运行域离线限制。
2. **Android Chrome**：记录设备、Android/Chrome 版本；验证同样的系统交互、PWA 安装/恢复、文件下载和后台行为。
3. **低内存设备**：记录物理 RAM、系统版本和压力触发方式；测试多图处理、WASM 编译、计算取消、后台页面被系统终止后恢复，确认已提交草稿/发布/AppData 保留且没有自动模型请求。视口或 CPU 节流不算低内存证据。
4. **辅助功能与输入法**：真实屏幕阅读器、外接键盘和中文/日语组合输入；不能只用 Playwright 合成键盘事件作结论。

每份设备结果应记录通过/失败、步骤、实际数据变化、是否发起模型请求与可复查的脱敏证据；失败保持为缺口，不能改写验收要求使其自动通过。

## 跨构建更新和数据库升级专项

```sh
pnpm --filter @flash/toolbox test:upgrade
# 5 passed (33.2s)
```

已纳入根 `pnpm check` 和 `test:toolbox`。专项服务器临时构建 A/B 两份生产产物，通过真实 Service Worker 更新和独立 HTML 标识验证，不使用脚本伪造更新事件。SDK 请求使用本机 SSE 夹具，仅为观察真实 Worker 的启动/取消；不冒充真实 Provider 验收。

历史版本通过的五项行为（第 3 项旧数据库迁移已随旧版兼容清理移除；当前专项覆盖其余四项）：

1. 其他标签页激活 B 后，编辑页仍保持 A 和原 `performance.timeOrigin`，最后输入不变；本页回到应用墙确认后切换 B，输入仍持久存在，Key 仍只在内存。
2. SDK 请求运行期间，应用墙更新按钮禁用；停止并离开后，上游本地连接已中止，输入已保存，再允许更新。
3. 真实旧 V1 连接阻塞迁移时显示提示；关闭旧连接后迁至当前 Schema，保留输入及旧设置，阻塞提示不再残留。二进制适配前为 V3/原生版本 30，适配后为 V4/原生版本 40。
4. 收到 `versionchange` 的页面不强刷、禁止新输入，先保存尚未到防抖时限的尾部输入，再关闭旧连接让升级继续。
5. 数据库版本变化时停止活动 SDK 请求、关闭会话并释放编辑锁；未发送输入保留，页面没有自动刷新或补发模型请求。

失败路径先有证据：旧页仍能编辑、阻塞提示残留、其他页激活后本页确认无效、versionchange 丢失未防抖输入的断言均先失败，再修复转绿。核心更新控制层 6 项 TDD 测试覆盖保存失败阻止激活、清理等待和本页确认等边界。此结果补齐了软件可执行的更新/升级证据，不替代 WebKit 离线、真实设备和低内存缺口；临时模式二进制支持由下节专项单独验证。

纳入该专项后的完整 `pnpm check` 通过：265 项单元测试与 38 项浏览器检查（SDK 6、产品/原型/运行器 25、生产离线/许可证 2、更新/升级 5），构建和类型检查通过。标准检查不含 WebKit 未通过的离线要求。

## 二进制字节后端与 WebKit 临时会话

以下为移除旧版兼容之前的历史验收证据；旧 V3 Blob 迁移不再是当前功能。当前字节读回测试使用首版完整 schema，命令为 `pnpm --filter @flash/toolbox exec playwright test -c playwright.webkit.config.ts tests/webkit-storage.spec.ts --grep "current database"`。

```text
pnpm --filter @flash/toolbox test:webkit:private
3 passed (14.2s)

pnpm --filter @flash/toolbox exec playwright test -c playwright.webkit.config.ts tests/webkit-storage.spec.ts --grep "legacy Blob"
1 passed (1.6s)
```

这是未使用正常磁盘配置的真实 WebKit 临时 context。已验证实际 SDK Worker 生成、发布、多轮草稿、独立页数据、干净临时 context 备份导入；独立二进制样本 `[0,255,128,10,0,42]` 刷新后逐字节相等，hash 保持 `7fe94ad94fc51b220eda6af7f79963da0e0c103840e7f91a784e7538d698102c`，原生 IDB 记录是 ArrayBuffer，而领域读取仍是 Blob。两张图片和一份独立原图在刷新后引用不变，所有底层二进制记录均为字节。

真实 WebKit 正常配置另证明：V3 原生 Blob 迁至 V4 后仍能读出原内容，原行仍是 Blob；仅重写元数据后变为 ArrayBuffer，hash 和读取内容保持不变。核心 4 项 TDD 测试先因 Blob 落盘与 Schema 版本断言失败，再验证批量写入、元数据修改及引用事务回滚。

图片刷新还发现并修复了 Composer 恢复期间禁用运行时导致库忽略附件回填的问题：现在由原生禁用控件阻止用户操作，并对提交/添加新图作只读检查，程序化恢复可完成后才允许编辑。Chrome 默认回归也加入这两项刷新测试。

原有离线失败断言没有删除、跳过或降低。二进制后端不改变 CacheStorage、Service Worker、sandbox 或 CSP，不能据此关闭离线和设备缺口。

V4 最终标准检查：`pnpm check` 完整通过，269 项单元测试、41 项浏览器检查，构建和类型通过；WebKit 临时专项最后再次 3 项通过。离线专项也重新执行，仍为 **2 通过、2 失败（11.0 秒）**，单独保留非零状态。迁移/更新专项实际读回的当前原生版本为 40，旧设置和输入保留。

## 原生 CacheStorage 与产品就绪判断

详见 [16：隔离复现](16-webkit-cache-investigation.md)。独立本机 HTTP 页面不加载产品、Dexie、Workbox 或 CSP：Chrome 在临时/磁盘配置、127.0.0.1/localhost 的 4 个组合全部可读回、刷新和断网；当前冻结 WebKit 的 4 个组合均未满足跨导航离线要求，磁盘配置连立即读回都失败。有界面 WebKit 单项对照仍失败，不是仅 headless 或项目 fixture 引入。

产品中同时发现并修复了独立误报：只凭安装事件就宣称“平台壳已缓存”。现在根据实际 HTML/脚本/样式的缓存响应和可读内容判断，缺失时显示未就绪；核心 3 项 TDD 与生产浏览器误报断言通过。原有两个离线成功要求未降低；新增就绪状态回归后，该专项为 3 项通过、原 2 项失败（10.9 秒），仍非全绿。

下一环境对照需要支持较新 WebKit 的测试主机。当前证据不能确认正式 Safari 或更新系统也存在同样缺陷，也不能据就绪提示修正声称修复了原生缓存失败。

补充：官方 Linux/arm64 Playwright 1.61.1 镜像已跑完同一最小复现，4 种组合全部失败。因此当前异常不是仅 macOS 冻结构建可复现；仍需不同驱动/真实浏览器条件对照才能进一步归因。记录见 [16](16-webkit-cache-investigation.md)，离线成功要求仍未通过。

## Responses 默认协议与目录自动配置

按用户修订，模型配置默认 OpenAI Responses API，输入端点和 Key 即发现全部模型 ID/名称，高级单模型字段默认折叠。本地目录测试含 125 个模型批量配置，浏览器验证自动名称、默认仅发 `/responses` 与生成成功；截断 `length` 兼容测试验证不完整工具不执行、不写文件、不发布，显示输出长度提示。

已授权的本地代理 + `gpt-6.1-sol` 实际 Responses 图文→工具→预览→发布→独立计数器操作/刷新验收 **1 项通过，59.1 秒**。这不是沿用 Chat Completions 协议的通过结果；已有长历史/取消专项仍显式验证原 Chat Completions，未把它扩大为 Responses 全部场景。

此修订后完整 `pnpm check` 为 **285 项单元、43 项浏览器检查通过**，构建和类型通过。截图中网关的非标准 incomplete reason 有回归及可操作错误提示，但不声称修改了远端网关实现。旧服务协议不静默迁移，编辑保存可显式选择 Responses。前述 WebKit 离线、设备和低内存缺口仍保留。

## 执行时间线扩展

按用户最新要求保留旧配置，不新增协议迁移：Composer 显示实际协议并可定位当前服务设置；浏览器验证旧 Chat 配置保持不变，用户显式切换后后续请求仅走 Responses。

新增 Codex 式有序展示：公开思考摘要及其流式接收、助手说明、工具参数接收和执行、文件路径、可折叠参数/结果、原子收据绑定的只读行差异、真实耗时和用量信息。加密 reasoning 不进入显示模型，未返回的内部思考不伪造，未提交文件提案不标为已修改；旧/导入历史无差异证据时明确说明。刷新、本机会话历史、压缩后的执行记录与失败/中断状态均有回归。

真实 `gpt-6.1-sol` 本轮通过（51.9 秒）：捕获 6 次成功 Responses 响应、0 次 Chat Completions、5 个工具步骤；完成生成、发布及独立页操作/刷新。本次服务实际返回公开摘要数为 0，不能宣称真实服务提供了内部思考展示；公开摘要流和失败前持久化由实际 SDK + 协议夹具验证。

完整标准检查 **298 项单元、46 项浏览器检查**，构建/类型通过。此结果不等于逐像素复刻某一 Codex 版本或获得未公开内部状态，亦不关闭已有 WebKit 离线与实机验收缺口。

## 结构重构后的等价验收

用户要求在保持业务逻辑的前提下整理整个模块结构，并生成后续 LLM 指南。已落实 SDK 三协议 Provider 类、非侵入 SessionPort、产品领域目录、统一执行投影、UI 生命周期拆分、原型隔离、有序样式入口与架构检查；根目录 `AGENTS.md` 为当前维护约束。

重构后完整 `pnpm check` **302 项单元、46 项浏览器检查通过**，构建与类型通过。新增架构门扫描 219 个文件、0 违规。最终生产运行壳 HTML/CSP/响应头及展开 CSS 共 6 项 Hash 与重构前一致；V1→V4 实际升级仍读回 native40，输入、生成、发布、备份、恢复和多页更新要求保留。

重构不自动迁移旧 Provider 配置，也不以“结构完成”声称修复底层 WebKit CacheStorage 或完成实机验收。详细路径、等价 Hash 和专项结果见 [17：结构重构](17-structure-refactor.md)。

重构后的 WebKit 常规 19 项、真正临时会话 3 项通过；生产离线仍 3 项通过、原 2 项失败（11.3 秒），非零状态保留。故标准检查全绿与结构工作完成不扩大为 WebKit 离线/实机全验收。
