# Flash Apps · 本机应用工作区

技术方案见 [产品技术文档索引](../../docs/toolbox-product/README.md)，验证记录及剩余验收项见 [实施记录](../../docs/toolbox-product/IMPLEMENTATION_PROGRESS.md)。

```sh
pnpm dev:toolbox
```

访问 `http://127.0.0.1:5173`，运行壳位于独立 origin `http://localhost:5174`。使用 React、Radix UI、Zustand、Dexie、assistant-ui 和现有 Agent SDK。

首次启动为真实空库。在“模型与本地数据”中填写服务地址和 API Key 后保存，自动读取并填充全部模型 ID/名称。默认使用 **OpenAI Responses API**，也可选择 Chat Completions 或 Anthropic；限额和单模型覆盖在可选高级设置中。API Key 只存于当前页面内存，刷新后需重新输入；独立应用使用不依赖 Key。[设计依据与参考规范](./DESIGN.md)。

生成等待时限：单次模型请求 5 分钟、整次生成 10 分钟，本地代理单请求 5 分半钟。主动停止仍立即取消等待并暂停队列。页面按持久原因区分请求超时、总时限和主动停止，不再统一显示 `Aborted`。

主要行为：

- [17 项交互改进](../../docs/toolbox-product/improvements/IMPLEMENTATION.md)已实现：发布就绪说明、按轮撤销/找回、错误审阅后加入需求、预览尺寸/展开、置顶/排序/菜单、副本、测试数据世代、Key 快速解锁、模型搜索、截图标注/位置选取、创建示例、移动预览提示、图片队列取回、备份记录/提醒和发布建议/成功入口。
- 首页应用墙，点击卡片在新标签页打开独立应用。
- 侧栏可收起，“新建应用”进入独立创建界面。
- 独立应用仅显示应用内容与“继续改进”，点击后进入对话编辑。
- 对话修改保留为草稿，确认发布才生成版本；历史发布可以载入草稿继续改进。
- 桌面聊天面板可拖动边线调宽，也可用方向键调整；折叠后可展开并恢复宽度。手机继续使用对话/应用切换。
- 创建与聊天支持多图、只有图片的输入、剪贴板粘贴、预览和移除。输入持久保存在 IndexedDB；只有显式发送才把发送图交给所选模型。超限图片经确认后由本地 pica 缩放，原图单独留在本机。
- 在创建或聊天输入框中可直接粘贴剪贴板图片；图片选择入口为带悬停提示的图标按钮。
- 创建页与编辑页使用同款圆角输入框，可选已配置模型，不展示推理强度。Agent 在 SDK Worker 中使用文件工具修改草稿；中断后须显式恢复，不自动重发。
- 聊天按 Codex 式时间线穿插回复、服务返回的公开思考摘要、工具调用、文件修改和完成状态；参数/结果可折叠展开，文件编辑可查看带增删计数的只读差异。写入有事务级 before/after 证据，缺少证据时不伪造差异。实时接收参数不算执行完成，刷新/历史对话按事件恢复；凭据字段和加密 reasoning 不展示。
- Composer 旁直接标明当前协议。Responses、Chat Completions 和 Anthropic 是当前支持的协议；点击协议标签可修改设置，重新输入 Key 后保存。已经发出的请求不会在中途改变协议。
- 运行代码放在独立域 opaque iframe，文件与下载需要平台确认；应用数据与草稿测试数据隔离，计算超时或手动停止会终止独立 Worker。
- 单应用 ZIP 默认不含使用数据；工作区备份包含项目、使用数据和待发输入，可选只读对话归档。恢复先检查，再确认创建新项目，不自动运行或发起模型请求。
- 回收站支持名称确认后永久删除；设置提供存储用量、清理、清理重试、持久存储申请和本地诊断导出。

“发布”是在本浏览器中启用不可变 Release，不上传公网。本机数据应定期导出备份。生产平台使用提示式 PWA 更新；模型生成需要联网。独立运行域有自己的离线准备页，跨站 iframe 的离线可用性仍取决于浏览器存储分区策略，不保证所有已发布应用在断网时都能运行。

Chrome 实测：平台和运行域顶层页面准备后都能离线刷新，但平台内的跨站 opaque iframe 仍会因网络不可用而无法导航。此时应用会说明限制，保留本机内容，联网后可手动重新加载；不会通过放宽 iframe 隔离来绕过限制。

开发时，若 `https://cubapi.codemao.cn/v1` 没有允许浏览器 CORS，可另开终端运行 `pnpm dev:provider-proxy`，把模型服务地址设为 `http://127.0.0.1:5185/v1`，Key 仍在页面输入。自动读取目录后优先选中可用的 `gpt-6.1-sol`。代理只监听 `127.0.0.1`，固定转发该上游的模型目录、Responses 与 Chat Completions，不保存 Key、不转发 Cookie、不跟随重定向。允许的浏览器 origin 为本机平台的 5173 和生产验收的 5183 端口；它仅供本机开发，不是生产部署代理。可用 `FLASH_PROXY_PORT` 调整监听端口。

生产部署须分别托管平台和运行壳，配置 [.env.example](./.env.example) 中的 `VITE_APP_RUNTIME_URL`，并落实运行壳构建输出 `_headers` 的 CSP。不要把运行壳改成与平台同源。第三方许可证随生产构建输出。

UI 审阅原型仅在开发态 `/?prototype=1` 显式启用；`app`/`edit` 参数只选择原型内的示例和视图。它的 localStorage 演示记录不会迁为真实项目。开发态 `/__verification/runtime` 和确定性测试模型网关不进入生产构建。应用尚未上线，不保留旧版本入口、API 别名或数据库迁移。

当前统一目标为数据库 V2/native20、运行协议 2、SDK Worker RPC 2；旧预览 namespace、运行协议和取消 API 不再受支持。开发期数据不自动迁移，也不自动清空。

```sh
pnpm --filter @flash/toolbox build
pnpm --filter @flash/toolbox test:ui
pnpm --filter @flash/app-runtime build
pnpm --filter @flash/toolbox exec playwright test -c playwright.offline.config.ts
pnpm check
```

跨构建更新专项可单独运行 `pnpm --filter @flash/toolbox test:upgrade`，也已纳入 `pnpm check`。它临时生成 A/B 两份生产构建，验证真实 Service Worker 更新、编辑页不强刷、输入提交和会话关闭，以及 `versionchange` 冻结和最后输入保存；本地模型夹具不发起付费请求。

WebKit 专项：安装 `pnpm exec playwright install webkit` 后运行 `pnpm --filter @flash/toolbox test:webkit`；构建平台与运行壳后运行 `pnpm --filter @flash/toolbox test:webkit:offline`。当前 macOS 14 的 Playwright WebKit 是冻结引擎，需要兼容的 1.61.1 驱动，因此锁定测试依赖版本。该专项不代表最新 Safari、真实 iPhone 或低内存实机验收；完整证据范围及剩余步骤见[验收矩阵](../../docs/toolbox-product/15-acceptance-matrix.md)。

WebKit 临时会话现已通过字节后端保存文件和图片，并支持会话内刷新恢复；运行 `pnpm --filter @flash/toolbox test:webkit:private` 可复查生成/发布/备份、二进制 hash、多图与原图恢复。底层仅持久化 ArrayBuffer，读取时恢复领域 Blob，不接受旧 Blob 存储行。关闭临时会话后的存储清理由浏览器决定，不保证跨私密会话保留数据；真实 Safari/iOS 私密窗口仍需实机验证。

运行壳离线准备在此冻结 WebKit 上仍未通过，离线失败断言没有跳过；不能据字节存储适配或平台缓存推断应用保证离线。

CacheStorage 隔离复现可运行 `pnpm probe:cache-storage`，或用 `--engine=webkit --mode=persistent --hostname=127.0.0.1 --headed` 单独对照。脚本不加载产品或 Workbox。当前环境的原生失败与产品就绪误报修复见[缓存调查](../../docs/toolbox-product/16-webkit-cache-investigation.md)；缓存实际读回失败时产品会显示未就绪。

真实服务验收是单独 opt-in 测试，默认跳过。准备已授权的视觉/工具模型凭据后，在进程环境设置 `FLASH_REAL_PROVIDER_KEY`、`FLASH_REAL_PROVIDER_URL`、`FLASH_REAL_PROVIDER_MODEL`，并显式设置 `FLASH_REAL_PROVIDER_OPT_IN=1`，运行 `pnpm --filter @flash/toolbox exec playwright test -c playwright.config.ts tests/real-provider.spec.ts`。协议默认 Responses API；Chat Completions 设置 `FLASH_REAL_PROVIDER_PROTOCOL=openai`，Anthropic 设置 `FLASH_REAL_PROVIDER_PROTOCOL=anthropic`。该测试会产生真实模型费用，沿用产品的 12 次模型调用、40 次工具调用、180 秒运行上限；不把这些上限当作美元费用保证。

真实服务的长历史压缩与取消验收位于 `tests/real-provider-lifecycle.spec.ts`，此历史回归明确使用 Chat Completions，使用相同 opt-in 环境变量和本地代理；运行 `pnpm --filter @flash/toolbox exec playwright test -c playwright.config.ts tests/real-provider-lifecycle.spec.ts`。长历史是通过 SDK Journal 写入的 48 条明确标记夹具，用保守的 32768-token 测试预算触发真实摘要及后续回答，不宣称这是模型的实际窗口或真实生成的历史。取消测试等待真实服务流式响应，再排队并停止，检查持久结算、队列暂停、刷新无自动重发；客户端停止不等于服务方保证停止计算或不再计费。测试只打印用量与事件元数据，不打印 Key。
