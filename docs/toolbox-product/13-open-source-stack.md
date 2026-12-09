# 13 · 开源优先选型与自研边界

> 本次修订的实施约束：应用层先组合已有开源能力，再编写产品适配；不得把通用组件、解析器、数据库封装或聊天交互重新实现一遍。  
> 下列为设计选型，尚未安装依赖或替换原型代码。2026-12-08 查询官方文档、npm 元数据及主要仓库状态；版本是查询快照，不是“永远跟随 latest”的安装指令。

## 1. 决策规则

按以下顺序实现：

1. **复用仓库已有能力**：React、Radix、Zustand、Agent SDK、Vitest、Playwright。
2. **直接使用成熟开源库**：路由、聊天 UI、布局、数据库响应式查询、Schema、打包、解析、ZIP、PWA。
3. **编写薄适配**：把库接口映射到产品对象、持久事实和既有视觉样式。
4. **只自研产品语义**：草稿/发布边界、CAS、幂等、所有权、版本与数据空间绑定、授权策略。

原生 API 已足够的地方也不额外装包：Web Locks、AbortController、MessageChannel、Blob URL、Web Crypto、ClipboardEvent。使用原生能力不等于再造一个通用框架。

不规定“每个功能都必须新增一个库”。如果库迫使我们引入第二套 Agent Loop、数据库事实源、聊天历史或放宽隔离，则不采用其冲突部分。

## 2. 平台应用层主选型

| 功能 | 采用 | 直接复用的能力 | 产品只补充 |
| --- | --- | --- | --- |
| SPA 路由 | `react-router`，Data Mode | 嵌套路由、loader/action、错误边界、导航及阻塞 API | 项目加载、锁申请、旧 URL 兼容 |
| 可访问基础组件 | 现有 Radix UI | Dialog、Select、Tooltip、菜单、焦点管理 | 当前视觉样式、具体按钮与内容 |
| 聊天界面 | `@assistant-ui/react`，ExternalStoreRuntime | Thread/Message/Composer primitives、滚动、发送/取消 UI、附件生命周期接口、复制交互 | SDK 事件到消息的投影、产品 Run/附件适配 |
| 聊天 Markdown | `@assistant-ui/react-markdown` | MarkdownTextPrimitive、流式文本显示与组件化渲染 | URL/图片来源限制、产品排版 |
| Markdown 扩展与过滤 | `remark-gfm`、`rehype-sanitize` | GFM 及 AST 过滤 | 显式安全配置，不启用原始 HTML |
| 双栏拖动与折叠 | `react-resizable-panels` | 尺寸约束、分隔条、指针与键盘交互、折叠/展开 | 响应式切换、偏好键、展开按钮位置 |
| 持久化 | `dexie`、`dexie-react-hooks` | IndexedDB 事务、迁移、索引、bulk 操作、liveQuery | 产品表、事务规则、CAS 与发布幂等 |
| 短期 UI 状态 | 现有 Zustand | selector、UI 偏好与轻量投影 | 当前模型引用、面板和瞬时运行状态 |
| 领域/协议 Schema | `zod` 4 | Schema 校验、TS 类型推导、内置 JSON Schema 导出 | 业务约束与稳定错误码 |
| 配置表单 | `react-hook-form` + `@hookform/resolvers/zod` | Provider 配置校验、dirty/错误/提交状态 | 字段布局、服务调用 |
| 图片原始签名提示 | `file-type` 浏览器 API | `fileTypeFromBlob`，避免手写格式识别表 | 允许格式、像素/配额和解码校验 |
| 图片缩放 | `pica`，按需加载 | 高质量缩放、浏览器加速和既有编码辅助 | 用户确认、方向/像素检查、最终 SDK 限额 |
| JS/CSS 打包 | `esbuild-wasm` | 模块解析、bundling、诊断、构建取消 | 只允许快照/审核库的 VFS plugin |
| HTML/CSS 资源解析 | `parse5`、`css-tree` | HTML/CSS AST 解析与序列化 | 路径策略、允许标签/引用规则 |
| 新受信计算 Worker RPC | `comlink` | 方法调用、异常传递、Transferable、proxy 释放 | Worker API 类型、jobId/超时/销毁 |
| 备份包 | `@zip.js/zip.js` | ZIP 读写、Worker/Streams、CRC、取消 | 包 Schema、路径/字节预算、引用映射 |
| 离线与更新 | `vite-plugin-pwa` + Workbox | manifest、precache、受控更新注册、缓存策略 | 编辑空闲协调、独立运行域验证 |
| 回归测试 | 现有 Vitest/Playwright | 单测、浏览器与多页自动化 | 发布/恢复/隔离等领域场景 |

以上不要求在第一阶段一次装齐。聊天/布局/路由/数据是首批；打包、ZIP、PWA、图片缩放在对应功能落地时分包引入。

`react-markdown` 是 assistant-ui Markdown 层的底层依赖；应用不另建一份平行的手写 Markdown 渲染管线。只有在代码显式导入它的类型/工具时才声明直接依赖。

## 3. 聊天集成：保留 SDK，替换手写 UI 机制

```text
SDK Session/Journal
   → 产品 SessionProjection（事实到 UI 消息）
   → Zustand 中的增量视图
   → assistant-ui ExternalStoreRuntime
   → 参考图样式的 Thread / Message / Composer
```

接入映射：

| assistant-ui 接口 | 接入点 |
| --- | --- |
| `messages` / `convertMessage` | 产品投影；稳定 messageId 与持久时间 |
| `isRunning` / `activeRunId` | 当前 SDK Run |
| `onNew` | SubmissionService 接纳并交 RunService |
| `onCancel` | SDK Run cancel + 产品队列暂停 |
| attachment adapter `add/send/remove` | AttachmentService ingest/固定发送引用/解除引用 |
| Thread viewport / LoadEarlier | SDK 历史投影分页与滚动锚定 |

限制：

- 不使用其 LocalRuntime 再请求一次模型，不使用 Vercel AI SDK `useChat` 建立第二套执行链。
- 不使用 assistant-ui 的可选云存储或演示后端保存本产品事实。
- SDK Journal 是对话事实源；assistant-ui message repository 只是投影，不能作为第二套可独立修改的持久账本。
- 首版不提供任意分支和历史消息覆盖，因此不注册会开启这些功能的 `setMessages`/`onEdit`。重试通过明确的产品 Run 动作，不把库的默认 regenerate 当作安全重放。
- 不同时启用 assistant-ui 默认自动排队与 SDK 持久输入队列。唯一权威队列在 SDK；UI queue adapter 只映射 SDK inbox，不再次调度。
- 自定义附件适配负责本地 Blob 和 SDK 图片转换，不用示例里的远程上传或长期 Data URL 存储。
- 创建页复用 Composer primitive 和附件适配，用创建提交 adapter；不是为了使用组件而提前建立付费 Session。
- 截图要求的灰气泡、圆形发送、菜单位置由 primitives 组合与 CSS 实现，不用库默认主题覆盖当前设计。

接入先验证受控输入恢复、图片-only、取消、队列暂停、切项目、粘贴和 IME。只有证明某个 primitive 不满足关键语义，才局部替换它；不能直接退回手写整套聊天框。

## 4. 状态管理：一份事实、一个调度者

| 数据 | 所有者 | 消费方式 |
| --- | --- | --- |
| Project/Draft/Release/AppData | Dexie | Repository 查询 + useLiveQuery |
| SDK 会话、工具收据、持久输入队列 | SDK Journal | SDK snapshot/observe，经产品投影 |
| 临时 streaming delta | 产品投影 | assistant-ui external store |
| 未发送 Composer 输入 | Composer 本地态 + 产品 inputDraft 自动保存 | 启动时恢复；写入单向同步 |
| 路由和 tab URL | React Router | loader + navigation |
| 折叠、偏好与当前选择 | Zustand | selector |

从原方案删除“为所有数据再写一套手动订阅/缓存同步”的默认做法：

- 产品库所有写入统一走 Dexie；Dexie `liveQuery/useLiveQuery` 已能观察同 origin 的其他标签页和 Worker 经 Dexie 发生的修改。
- 原生 IDB/其他 wrapper 写入不会自动触发 Dexie 观察；SDK Journal 因此继续走 SDK 事件，不假设 Dexie 能监听它。
- BroadcastChannel 仅用于编辑锁提示、运行实例新版本通知及非 Dexie 事实失效；不重复广播每个 Dexie 表变更。
- 首版不再叠加 TanStack Query 管理相同的本地数据。以后有独立远端缓存需求再引入，不能让两个缓存决定哪个 Release 当前生效。
- Repository 是直接封装 Dexie 查询的薄层，不写通用 ORM、BaseRepository、自动依赖注入容器。

## 5. Schema：一个定义源

产品契约以 Zod 4 Schema 为源，TS 使用 `z.infer`；工具 JSON Schema 用内置 `z.toJSONSchema(..., { target: 'draft-07' })` 生成后交现有 SDK/Ajv。

- 不手工维护 TS、Zod、JSON Schema 三份独立契约。
- 需要导出到工具的 Schema 只用可表示的 JSON 类型；不放 transform、Date、函数或任意 refine。跨字段业务校验在明确的 Service 层执行。
- 不设置 `unrepresentable: 'any'` 绕过错误。SDK 所用 Ajv dialect 与生成结果做契约测试。
- 文件、ArrayBuffer、MessagePort 是传输层对象，另设边界校验，不伪装成 JSON Schema 值。
- 既有 SDK 内部的 Ajv 和契约不为“统一库”而整体改写。复用是边界适配，不扩大 SDK 重构范围。

## 6. 解析、压缩与打包不是安全策略

- `parse5` 解析 HTML，`css-tree` 检查 CSS URL 与 import；自研只遍历 AST 应用产品规则，不手写 parser。
- `esbuild-wasm` 解析打包 JS；不会因为 build 成功就断言运行代码安全，`external` 不用来绕过被拒绝的 import。
- `file-type` 只提供签名提示，不证明文件有效或安全；尺寸、解码和 SDK 签名/限额校验仍执行。
- `pica` 负责缩放，不承诺恰好压到目标文件大小，也不负责保留原始 EXIF；发送结果继续通过 SDK 校验，超限给用户明确处理入口。
- ZIP CRC 与 hash 是完整性检查，不是发布者身份签名。
- PWA 插件不能自动使另一 origin 的运行壳离线可用。

## 7. Worker 与运行 RPC 的采用边界

按信任级别分三类，避免每个模块造 RPC：

1. Agent Worker：直接用已有 SDK RPC，不在外面再套 Comlink。
2. 自己维护的 Artifact/备份 Worker：采用 Comlink，显式释放 proxy、终止 Worker；AbortSignal 不假设自动远传，取消用 jobId 方法。
3. 生成应用 iframe：保留 [08](08-runtime-and-isolation.md) 的 MessageChannel 窄协议、Schema 与能力白名单，不向不可信代码 `Comlink.expose` Repository 或 Service 对象。

第 3 类只写有限请求分发、授权、配额和生命周期，不构建通用远程对象/透明代理框架。原生 port 与校验器足以完成，避免为“必须用库”扩大可调用面。

## 8. 条件引入与不采用

| 候选 | 本期决定 | 原因 |
| --- | --- | --- |
| TanStack Virtual | 应用墙/长列表达到测量阈值再用 | 复用虚拟化，不为 12 张卡先增复杂度；聊天优先用 assistant-ui 的已有分页/锚定 |
| Fuse.js / 全文搜索引擎 | 暂不装 | 元数据分页和规范化包含匹配足够，后续真实模糊检索需求再选 |
| Monaco/CodeMirror | 不装 | 用户明确不要代码编辑器 |
| Sandpack | 不作为默认运行平台 | 支持 vanilla，不能简单说它必须跑 Node；但其 bundler/client 与依赖交付方式仍需改造才能满足本地不可变 Artifact、离线审核库和产品能力协议，首版复用 esbuild 与解析器更直接 |
| WebContainers | 不作为默认运行平台 | 浏览器内 Node/安装工具链及环境要求超出首版小型原生应用范围，也不替代产品授权 |
| React Flow / 大型 workflow/state-machine 框架 | 不装 | SDK 已有执行状态机，不另外画/跑一套 Agent 工作流 |
| `browser-image-compression` | 不作为当前首选 | 文档支持便捷压缩但本次查询仓库最近推送为 2024-03-08；默认 worker 还可能取 CDN 脚本。选择已核查的 pica 本地缩放，避免依赖默认外网载入 |
| Uppy 全套上传 | 不装 | 当前只是本地图片附件，不需要服务端分片上传栈 |
| 自写 Service Worker / ZIP / Markdown / ESM parser | 禁止作为默认方案 | 已有明确主选库 |

## 9. 版本与许可证查询快照

以下版本用于评审 peer/engine 与维护风险；实际安装时按兼容性验证锁定具体 patch，不把整张表转成 `pnpm add ...@latest`：

| 包 | 查询版本 | 声明许可证 |
| --- | --- | --- |
| `@assistant-ui/react` | 0.15.38 | MIT |
| `@assistant-ui/react-markdown` | 0.14.26 | MIT |
| `react-resizable-panels` | 4.27.2 | MIT |
| `react-router` | 8.5.3 | MIT |
| `dexie` / `dexie-react-hooks` | 4.4.7 / 4.4.0 | Apache-2.0 |
| `zod` | 4.6.7 | MIT |
| `react-hook-form` / `@hookform/resolvers` | 7.93.0 / 7.0.12 | MIT |
| `react-markdown` / `remark-gfm` / `rehype-sanitize` | 10.1.0 / 4.0.1 / 6.0.0 | MIT |
| `file-type` / `pica` | 22.3.0 / 10.0.3 | MIT |
| `esbuild-wasm` | 0.28.2 | MIT |
| `parse5` / `css-tree` | 8.1.1 / 3.2.1 | MIT |
| `comlink` | 4.4.2 | Apache-2.0 |
| `@zip.js/zip.js` | 2.25.1 | BSD-3-Clause |
| `vite-plugin-pwa` | 2.0.0 | MIT |
| `workbox-window` | 7.4.1 | MIT |
| `rollup-plugin-license` | 3.7.2 | MIT |
| `diff` | 8.0.2 | BSD-3-Clause |
| `@playwright/test` | 1.61.1（macOS 14 WebKit 2251 兼容驱动） | Apache-2.0 |

核对结果与注意点：

- 当前 lockfile React/ReactDOM 为 19.3.1，符合查询到的 assistant-ui、panels 及 Router React peer；Node 24 也符合 Router/file-type 的 engine。仍需实际 Vite/浏览器打包验证，尤其不能引入 file-type 的 Node-only API。
- assistant-ui 两个包有对应 peer 范围，应成组锁定；0.x 不按“随便升 minor 无风险”处理。
- panels 当前 v4 为 `Group/Panel/Separator`；不得复制旧文档 `PanelGroup/PanelResizeHandle` 后再自己补兼容层。
- esbuild-wasm 的 JS 与 WASM 必须同版本同源发布。根目录 native esbuild 不是浏览器 WASM 的替代品，不要求因选库升级 SDK 的构建工具。
- PWA plugin 的 Vite peer 包含当前 Vite 7；Workbox 按其匹配范围成组锁定。
- 测试驱动锁定 Playwright 1.61.1，是为兼容当前 macOS 14 冻结 WebKit 2251；1.62+ 存在 `PushAPIEnabled` 协议不匹配。此版本选择不是最新 Safari 覆盖声明，新系统/引擎的验收仍需单独执行，详见 [15](15-acceptance-matrix.md)。
- 平台主图由 Vite 原生 `build.license` 输出 `THIRD_PARTY_LICENSES.md`；Worker 图用 rollup-plugin-license 收集完整 LICENSE/NOTICE，汇总为 `WORKER_LICENSES.md`，避免遗漏仅在 Worker 中出现的 esbuild/解析器等依赖。
- 官方元数据和主要仓库状态已核查，但不等于完成漏洞审计、传递依赖许可证审计或所有浏览器兼容测试。

## 10. 落地门槛

增加库前记录选择原因、锁定版本、peer/engine、传递依赖、LICENSE/NOTICE、包体和必要的浏览器测试。发布构建生成第三方声明；Apache/BSD 等按实际发行内容保留所需声明。

重依赖动态加载：编辑页加载 assistant-ui；Artifact Worker 加载 esbuild/解析器；导出时加载 ZIP；需要缩图时加载 pica。独立使用页不得为了一个简单应用加载整套聊天/生成依赖。

不设置无法验证的“自研行数比例”。评审具体看：是否复用了库接口、适配是否保持单一事实源、是否为业务规则写了必要测试、是否还能在遵守产品边界的情况下替换库。

## 11. 核查来源

- [assistant-ui ExternalStoreRuntime](https://www.assistant-ui.com/docs/runtimes/custom/external-store)
- [assistant-ui 附件适配](https://www.assistant-ui.com/docs/guides/attachments)
- [assistant-ui Markdown](https://www.assistant-ui.com/elements/markdown-text)
- [react-resizable-panels 文档](https://react-resizable-panels.vercel.app/)
- [React Router Data Mode](https://reactrouter.com/start/data/installation)
- [Dexie useLiveQuery 及跨标签页边界](https://dexie.org/docs/dexie-react-hooks/useLiveQuery%28%29)
- [Dexie 事务](https://dexie.org/docs/Dexie/Dexie.transaction%28%29)
- [Zod 原生 JSON Schema 导出](https://zod.dev/json-schema)
- [esbuild 浏览器 API](https://esbuild.github.io/api/#in-the-browser)
- [parse5](https://github.com/inikulin/parse5)、[CSSTree](https://github.com/csstree/csstree)
- [file-type](https://github.com/sindresorhus/file-type)、[pica](https://github.com/nodeca/pica)
- [Comlink](https://github.com/GoogleChromeLabs/comlink)
- [zip.js API 与不可信 ZIP](https://gildas-lormeau.github.io/zip.js/api/)
- [PWA 更新提示](https://vite-pwa-org.netlify.app/guide/prompt-for-update)
- 版本/许可证：对应 `https://registry.npmjs.org/<package>/latest`；仓库归档/活动：GitHub repository API。以上仅为本次查询快照，维护变化需安装时复核。
