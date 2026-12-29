# 浏览器端 AI 工具箱技术方案

> 产品方案更新：本文件保留早期设计背景。基于当前应用墙、独立使用页、聊天草稿及“发布才产生版本”的新实现方案，见 [Flash Apps 产品模块技术方案](docs/toolbox-product/README.md)。产品范围与交互冲突以新方案为准；SDK 已实现 API 仍以源码和仓库 README 为准。

> 状态：MVP 设计稿  
> 目标：通过聊天创建、修改和保存可复用的 HTML/JS 小应用与浏览器 JS 脚本。  
> 第一版形态：一个可安装的工具箱 PWA，Agent 逻辑全部运行在浏览器端。

> SDK 范围更新：配套 Agent Loop SDK 首版同时支持 Browser 与 Node.js，并内置 Skills、MCP Client。本文描述 Flash Apps 默认浏览器产品形态；SDK 的双宿主、Node 文件/进程及 stdio MCP 以 [详细设计](docs/agent-loop-sdk/README.md) 为准，Node 不再仅用于测试。

> 云端执行扩展：OpenSandbox 云端方案作为后续可选部署模式单独设计，复用可信 Node Agent Control Plane + OpenSandbox 执行面；不会改变本文记录的浏览器本地优先默认，详见 [云端 Agent 运行方案](docs/toolbox-product/18-cloud-agent-runtime-opensandbox.md)。

## 1. 目标与设计结论

用户通过自然语言描述需求，Agent 生成代码，在浏览器中执行并收集错误，必要时修复，最终将结果保存到个人工具箱。再次使用时直接执行已保存的代码，不需要重新生成。

MVP 采用以下方案：

- 应用使用 HTML、CSS、原生 JavaScript 和 ES Modules，无运行时构建步骤。
- 脚本使用固定入口的 JavaScript 模块，处理结构化输入和用户选择的文件。
- Agent 的上下文管理、模型调用编排、工具执行和状态恢复全部在浏览器中实现。
- 平台本身为 PWA，生成的应用运行在平台内部。
- 生成代码在独立运行域的隔离 iframe 中运行，脚本在该环境创建的 Worker 中执行。
- IndexedDB 保存项目、代码、版本、会话和应用数据。
- 平台提供有限、受控的存储与文件接口，生成代码通过消息协议访问。
- 默认不允许生成代码自由联网，不向生成代码传递模型密钥。
- 提供应用包导入、导出，支持本机备份与迁移。

平台工程可以使用 TypeScript 和构建工具；产物是浏览器 JavaScript。生成的小应用无需使用平台的工程框架。

## 2. MVP 范围

### 2.1 支持的功能

| 功能     | MVP 行为                                     |
| -------- | -------------------------------------------- |
| 聊天创建 | 创建小应用或脚本，支持补充需求               |
| 对话修改 | 基于现有项目修改代码                         |
| 应用预览 | 在隔离 iframe 内展示并操作                   |
| 脚本执行 | 通过输入表单或文件执行脚本                   |
| 自动修复 | 根据运行错误进行有限轮次修复                 |
| 工具箱   | 查看、搜索、打开、重命名、复制和删除项目     |
| 版本管理 | 保存版本，查看差异，恢复历史版本             |
| 本地存储 | 代码、会话和工具数据保存在当前浏览器         |
| PWA      | 安装平台、离线打开和运行已缓存工具           |
| 应用包   | 导入与导出项目代码及元数据                   |
| 执行控制 | 取消 Agent、取消脚本、限制运行时间和输出大小 |

优先验证的场景：

- CSV、JSON 等文件处理。
- 图片压缩、尺寸调整等本地计算。
- 格式转换、文本处理、规则计算。
- 清单、打卡、个人记录等轻量应用。

### 2.2 暂不支持

- 每个生成应用单独安装为独立 PWA。
- 云端同步、公开分享社区和多人协作。
- npm 任意安装、Node.js、Python、Shell、浏览器扩展 API。
- 任意 URL 的跨域抓取和自由网络访问。
- 持续后台运行、精确定时执行、关闭页面后继续运行。
- 任意本地文件系统访问。
- 生成代码自行注册 Service Worker。
- 生成工具调用平台托管的 AI 接口。
- 以浏览器截图和视觉判断为基础的完整自动验收。

## 3. 架构

```mermaid
flowchart TB
    User[用户] --> UI[聊天与工具箱界面]
    UI --> Agent[浏览器 Agent]
    Agent --> Provider[模型 Provider Adapter]
    Provider --> API[模型 API 或可选代理]
    Agent --> Tools[受控工具执行器]
    Tools --> Projects[项目与版本服务]
    Projects --> DB[(IndexedDB)]
    Tools --> Runtime[运行管理器]
    Runtime --> Frame[独立运行域的隔离 iframe]
    Frame --> App[应用代码]
    Frame --> Worker[脚本 Worker]
    Frame <-->|消息协议| Broker[能力代理]
    Broker --> DB
    Broker --> Files[文件选择与下载]
    SW[平台 Service Worker] --> Shell[离线应用壳和静态资源]
```

### 3.1 部署边界

推荐两个固定 origin：

```text
https://tools.example.com      平台、聊天、项目存储、PWA
https://runtime.example.net    静态运行壳、隔离 iframe
```

运行域不存放平台凭据，不设置平台认证 Cookie，不托管管理接口。条件允许时采用不同站点，进一步减少 Cookie 和站点配置耦合。

两者都可以部署在静态托管服务上。独立运行域不是 Agent 后端，只负责承载受控运行壳。模型代理为可选组件。

### 3.2 模型请求

提供统一的 Provider Adapter，屏蔽不同供应商的消息、流式响应和工具调用差异。

MVP 首先接入一个已验证支持浏览器跨域请求的 Provider，并提供配置入口。

支持两种模式：

| 模式                     | 适用情况             | 要求                                                    |
| ------------------------ | -------------------- | ------------------------------------------------------- |
| 用户自带 Key，浏览器直连 | 内测、个人使用       | Provider 明确支持 CORS，用户理解 Key 保存在浏览器的边界 |
| 浏览器调用轻量代理       | 产品统一付费提供模型 | 代理保管服务密钥，负责认证、限流和费用控制              |

代理只转发模型请求，不管理 Agent 循环，也不执行工具。统一付费模式不能将平台服务密钥放进前端。

默认仅在内存保存用户 Key，可选保存到本机；导出项目、诊断日志和模型上下文中均不包含 Key。浏览器端加密不能消除同源脚本读取凭据的风险。

## 4. 技术选型与模块

| 层次         | 建议选型                                    |
| ------------ | ------------------------------------------- |
| 平台界面     | React + TypeScript + Vite                   |
| 平台状态     | Zustand，持久数据通过 Repository 服务读写   |
| 浏览器数据库 | IndexedDB + Dexie                           |
| Agent        | 自建轻量状态机 + Provider Adapter           |
| 参数校验     | JSON Schema + Ajv                           |
| 代码编辑     | CodeMirror 6                                |
| 差异展示     | 文本 diff 库，按文件展示                    |
| PWA          | Workbox / vite-plugin-pwa，采用受控更新策略 |
| 应用运行     | iframe sandbox + CSP + MessageChannel       |
| 脚本执行     | 隔离 iframe 内的 Dedicated Worker           |
| 应用包       | ZIP，导入时校验结构和大小                   |
| 自动化验证   | Vitest；关键隔离与离线流程使用 Playwright   |

建议目录：

```text
src/
  app/                  页面、路由、布局
  features/
    chat/
    toolbox/
    editor/
    versions/
    settings/
  agent/
    loop.ts
    state.ts
    context.ts
    providers/
    tools/
  projects/
    repository.ts
    versions.ts
    package.ts
    validation.ts
  runtime/
    manager.ts
    protocol.ts
    capabilities.ts
  storage/
    database.ts
    repositories/
  pwa/
runtime/
  app-runner/           应用 iframe 静态运行壳
  script-runner/        脚本 iframe 和 Worker 引导程序
packages/
  runtime-sdk/          提供给生成代码的平台 SDK
  contracts/            Manifest、协议、结果格式的类型与 Schema
```

## 5. Agent 设计

### 5.1 执行循环

```text
用户需求
  → 组装上下文
  → 请求模型
  → 校验工具调用
  → 执行受控工具
  → 保存执行结果
  → 返回模型
  → 继续修改或结束
```

每个项目同一时间最多运行一个写入型 Agent 会话。创建和修改针对草稿进行，不能直接覆盖当前稳定版本。

### 5.2 状态机

```text
idle → preparing → requesting → executing → requesting
                                  ↓
                             awaiting_user

任意活动状态 → completed / cancelled / failed / interrupted
```

- `awaiting_user`：需要用户选择文件、提供缺失信息或授予能力。
- `interrupted`：页面刷新、进程退出等导致运行中断。
- 每次工具完成后持久化状态和事件。
- 刷新后提示恢复，不能假定中断的外部操作未执行。
- 使用 Web Locks 或等价互斥机制，避免多个标签页同时修改同一项目。

### 5.3 工具集合

| 工具                 | 输入                    | 输出                      |
| -------------------- | ----------------------- | ------------------------- |
| `read_files`         | 项目 ID、相对路径列表   | 文件内容、草稿 revision   |
| `write_files`        | 预期 revision、文件内容 | 新 revision、校验结果     |
| `run_app`            | 草稿 revision           | runId、加载状态、运行错误 |
| `run_script`         | 草稿 revision、样例输入 | 结构化结果、运行错误      |
| `get_runtime_errors` | runId、日志游标         | 有界错误和日志            |
| `save_version`       | revision、说明          | 版本 ID、检查结果         |

MVP 优先使用完整文件写入，限制项目大小，暂不引入复杂的增量补丁工具。

工具执行前校验 JSON Schema、项目归属、路径、文件大小和 revision。禁止绝对路径、`..`、未知文件类型和非文本文件写入。

`save_version` 创建可恢复快照；平台展示结果后，由用户将该快照设为稳定版本。自动检查通过不等于业务结果已经正确。

### 5.4 上下文

每轮上下文包含：

- 固定项目规范与 SDK 文档版本。
- 当前项目 Manifest、文件清单及必要代码。
- 用户需求与近期对话。
- 已完成步骤摘要。
- 当前运行的错误和有限日志。

不自动把用户文件、应用数据或凭据放入模型上下文。确需样例数据时，由用户选择或使用脱敏样例。

运行输出和导入文件属于不可信内容，仅作为数据传入模型，不能提升为工具执行规则。

### 5.5 默认限制

以下为初始值，可通过实际使用调整：

| 项目                | 默认值               |
| ------------------- | -------------------- |
| 单次 Agent 工具循环 | 最多 12 轮           |
| 自动修复            | 最多 3 轮            |
| 单文件大小          | 256 KiB              |
| 项目代码总大小      | 1 MiB                |
| 项目文件数量        | 10 个                |
| 单次日志            | 200 条、合计 128 KiB |
| 单次脚本墙钟时间    | 10 秒                |
| 单次结构化输出      | 5 MiB                |
| 单次文件输入总量    | 20 MiB               |

模型请求支持 AbortController。取消后停止继续发起工具调用，并清理关联运行环境。无法通过浏览器可靠设置每个 Worker 的内存硬上限，因此还需限制输入、输出和并发；不能承诺抵御任意内存耗尽代码。

## 6. 项目与应用规范

### 6.1 应用文件

```text
app.json
index.html
style.css
main.js
```

约定：

- `index.html` 只描述界面结构，不包含脚本、事件属性和外部资源引用。
- JavaScript 统一位于 `main.js`，由运行壳作为模块加载。
- CSS 位于 `style.css`，通过运行壳注入。
- 不支持生成项目自行引用任意依赖或额外 JS 文件。
- 平台可预置少量固定版本依赖，由运行壳提供。
- 不允许 `eval`、动态函数编译、外部脚本或自行注册 Service Worker。
- HTML 在载入前使用成熟的白名单清洗库处理，CSP 作为额外防线。

将模板插入 iframe 前先完成 CSP 设置；不能在平台主页面中插入未清洗的生成 HTML。

示例 Manifest：

```json
{
  "schemaVersion": 1,
  "type": "app",
  "name": "CSV 去重工具",
  "description": "上传 CSV，按指定列去重并下载结果",
  "entry": "index.html",
  "sdkVersion": "1",
  "capabilities": ["storage", "file.open", "file.download"]
}
```

`app.json` 是平台项目描述，不是 PWA Web App Manifest。第一版只有平台自身拥有 PWA Manifest。

### 6.2 平台 SDK

```js
const file = await platform.files.open({ accept: ['.csv'] })
const text = await file.text()

await platform.storage.set('lastFileName', file.name)
await platform.files.download({
  name: 'result.csv',
  mimeType: 'text/csv',
  data: text,
})
```

MVP SDK：

| API                           | 说明                 |
| ----------------------------- | -------------------- |
| `storage.get/set/delete/list` | 项目专属存储         |
| `files.open`                  | 用户主动选择文件     |
| `files.download`              | 用户主动下载结果     |
| `runtime.ready`               | 报告初始化完成       |
| `runtime.reportError`         | 报告业务或初始化错误 |

每个项目的数据由父页面根据已绑定的项目 ID 路由，生成代码不能传入任意项目 ID。

文件选择和下载需要用户操作参与。跨 iframe 消息不保证保留浏览器的瞬时用户激活状态；必要时由平台展示“选择文件”或“下载结果”按钮，再由用户点击完成。

### 6.3 代码资源装配

运行管理器把指定 revision 的文件通过消息发送给运行壳。运行壳完成 HTML 清洗与资源装配，并创建 JS Blob URL 加载 `main.js`。

Blob URL 仅作为本次执行的临时资源地址，重启或销毁时撤销。项目身份、持久化和路由均使用稳定项目 ID，不依赖 Blob URL。

预置库与 SDK 由固定版本静态资源提供，资源地址、CSP 和离线缓存清单统一维护。

## 7. 脚本规范

### 7.1 文件结构

```text
app.json
input.schema.json
main.js
```

入口：

```js
export async function run(input, ctx) {
  const rows = input.rows
  ctx.log('开始处理', { count: rows.length })

  return {
    kind: 'json',
    value: rows.filter((row) => row.amount > 100),
  }
}
```

`input.schema.json` 声明参数类型、必填项和限制，平台据此生成基础表单。文件输入通过平台扩展字段描述，不将浏览器 File 类型直接写入标准 JSON Schema。

### 7.2 执行模型

- 每次运行创建新的 Dedicated Worker。
- Worker 由隔离 iframe 内的受信任引导程序创建。
- 将参数和文件通过 structured clone / Transferable 发送给 Worker。
- Worker 不接触 DOM，不接触平台 IndexedDB 和模型 Key。
- 执行结束、取消或超时后销毁 Worker。
- 日志与进度消息经过限流，防止阻塞平台。
- 默认只允许一个脚本运行，后续按需增加并发。

Worker 不等于完整安全沙箱；网络和资源访问仍受运行域、CSP、执行协议与平台能力边界共同约束。

### 7.3 返回值

```ts
type ScriptResult =
  | { kind: 'json'; value: unknown }
  | { kind: 'text'; value: string }
  | { kind: 'table'; columns: string[]; rows: unknown[][] }
  | { kind: 'file'; name: string; mimeType: string; data: ArrayBuffer }
```

平台统一渲染结果，不执行返回值中的 HTML。文件结果先保存为本次运行产物，再由用户点击下载。

MVP 中 `ctx` 仅提供有限日志和进度能力，脚本默认无持久化写入能力，以减少自动验证对用户数据的影响。

## 8. 隔离与能力代理

### 8.1 iframe

基本配置：

```html
<iframe sandbox="allow-scripts"></iframe>
```

默认不开启 `allow-same-origin`、顶层导航、弹窗、表单提交和下载权限。生成应用不能依赖自身 origin 的存储，通过平台 SDK 访问项目数据。

应用 JS 在 iframe 主线程运行，死循环可能卡住运行框架；平台提供停止、移除 iframe 和重开入口。跨域 iframe 可改善故障隔离，但浏览器进程调度不构成严格的 CPU 或内存配额保证。

### 8.2 CSP 与运行域

运行域的 HTTP 响应头配置严格 CSP 和 Permissions Policy，默认：

- 禁止任意网络连接。
- 禁止外部脚本、对象嵌入、表单提交和任意子框架。
- 仅开放运行壳、SDK、预置库和生成模块所需的最小资源来源。
- 图片按需允许 `blob:` 和 `data:`。
- 仅脚本运行器允许创建必要的 Worker。
- 禁止相机、麦克风、定位等非 MVP 能力。

具体策略应随资源装配方案形成可测试配置。尤其需要验证 Blob 模块与 Worker 的 CSP 继承行为，以及样式、字体和外部资源不能绕过联网限制。

### 8.3 消息握手

由于无 `allow-same-origin` 的 sandbox iframe 使用不透明 origin，消息的 `origin` 可能为 `"null"`，不能仅凭 origin 判断可信度。

采用以下方式：

1. 父页面创建 iframe、runId 和不可预测的会话标识。
2. 父页面把 MessagePort 交给该 iframe 的受信任运行壳。
3. 初始化握手校验 `event.source === iframe.contentWindow`，并确认 runId。
4. 后续只通过专属 MessagePort 通信。
5. 能力代理校验请求 Schema、runId、方法、参数与权限。
6. 销毁或切换版本时关闭端口，拒绝旧运行的后续请求。

初始化时对不透明 origin 发送消息可能需要 `targetOrigin: "*"`，因此消息只能包含该运行所需的代码和通道，不能包含凭据或平台私有数据。

### 8.4 权限

Manifest 声明所需能力，但声明不自动等于授权。平台在首次使用或能力增加时展示授权；普通代码修改不重复请求相同授权。

预览和自动验证使用独立临时存储。只有用户正式打开稳定版本时才使用真实项目数据，避免生成代码测试污染已有记录。

MVP 联网默认关闭。未来开放时需要增加域名白名单、凭据绑定、响应大小限制与用户授权，不能只给生成代码一个不受限制的 fetch 代理。

## 9. 存储与版本

### 9.1 数据实体

| 实体            | 主要字段                                                       |
| --------------- | -------------------------------------------------------------- |
| `projects`      | id、type、name、stableVersionId、draftRevision、timestamps     |
| `draftFiles`    | projectId、path、content、revision                             |
| `versions`      | id、projectId、manifest、files、message、validation、createdAt |
| `conversations` | id、projectId、summary、timestamps                             |
| `messages`      | id、conversationId、role、content、createdAt                   |
| `agentRuns`     | id、projectId、state、limits、checkpoint                       |
| `agentEvents`   | runId、sequence、eventType、payload                            |
| `appData`       | projectId、namespace、key、value                               |
| `scriptRuns`    | id、projectId、versionId、status、boundedLogs、resultMetadata  |
| `settings`      | providers、preferences、grants                                 |

文件与版本写入使用事务。版本按文件完整快照存储，第一版不引入增量存储。默认不长期保存脚本原始输入文件与大结果。

### 9.2 草稿与稳定版本

```text
稳定版本 V1
  → 创建草稿
  → Agent 修改与测试
  → 保存快照 V2
  → 用户确认使用
  → 稳定版本切换为 V2
```

恢复代码版本不自动恢复或清空应用数据。MVP 要求 Agent 尽量保持存储兼容；破坏性结构变更应明确提示，不能静默迁移或删除记录。

### 9.3 数据可靠性

- 尝试申请 `navigator.storage.persist()`，并展示实际结果。
- 定期使用 Storage Estimate 检查容量。
- 容量不足时阻止大文件写入并提供导出。
- 浏览器清理、隐私模式和卸载等仍可能导致数据丢失。
- 不把浏览器本地存储描述为可靠备份。

## 10. PWA 与离线

### 10.1 安装与路由

第一版只有一个工具箱 PWA，使用稳定路由：

```text
/                         工具箱
/projects/{projectId}     项目详情与编辑
/run/{projectId}          运行稳定版本
/settings                 设置
```

生成项目可以从工具箱或深链接打开，但不拥有独立安装身份。

### 10.2 缓存

- 平台 Service Worker 预缓存应用壳、编辑器必需资源和固定版本 SDK。
- 代码、会话和用户数据保存在 IndexedDB，不使用缓存替代数据库。
- 运行域使用自身受信任的 Service Worker 缓存固定运行壳和预置资源；生成代码没有该能力。
- 运行域缓存就绪后，才标记设备“可离线运行”。
- 首次在线初始化运行域缓存应采用经过目标浏览器验证的受信任引导页流程，不假定 sandbox iframe 可以注册 Service Worker。
- 平台离线启动、跨域运行壳离线导航与缓存资源加载，必须进行端到端验证。

如果目标浏览器对独立运行域离线缓存存在限制，降级为“平台可离线打开，工具运行需要联网”，明确展示实际状态，不弱化隔离来换取离线。

### 10.3 更新

新版本下载后提示更新，Agent 或脚本执行期间不强制刷新。SDK 和协议按版本兼容；数据库迁移失败时保留恢复或导出路径。

离线时已缓存工具可以运行；创建和修改工具仍需要模型连接。

## 11. 应用包导入与导出

项目包结构：

```text
project.zip
  package.json
  app.json
  files/
    index.html
    style.css
    main.js
```

`package.json` 描述格式版本、导出时间和文件清单，不具有 npm 包语义。

默认导出稳定版本代码及元数据，不包含 Key、会话、授权、用户文件和应用数据。用户可以单独选择导出应用数据，恢复前预览并确认。

导入时：

- 限制压缩包大小、解压后大小和文件数量，防止压缩炸弹。
- 校验路径、扩展名、Schema 和 SDK 版本。
- 不执行任何导入代码。
- 创建新项目 ID，不覆盖同名项目。
- 清空原有授权，第一次运行重新授权。

## 12. 自动验证与验收

### 12.1 自动检查

1. Manifest、输入 Schema、文件结构和容量检查。
2. JS 语法检查及受支持 import 检查。
3. HTML 清洗和不允许资源引用检查。
4. 隔离环境加载，等待就绪信号。
5. 收集 `error`、`unhandledrejection`、日志和加载失败。
6. 脚本使用明确样例输入执行，检查结果类型和预期断言。

静态规则只用于质量提示与提前失败，不能替代运行隔离和 CSP。

应用载入成功不代表功能正确。UI、操作流程和业务语义由用户预览确认。脚本的预期结果应来自用户给定案例或确定规则，不能仅由生成代码的同一模型自行宣布正确。

### 12.2 关键端到端用例

- 聊天生成文件处理工具，预览、保存、重新打开成功。
- 刷新页面后项目、版本和会话仍存在。
- 修改失败不会破坏稳定版本，能够恢复。
- 脚本死循环可以超时终止，平台可以继续操作。
- 生成代码无法读取平台凭据、其他项目数据或执行任意联网。
- 旧 runId、错误端口和非法消息无法调用能力。
- 自动测试使用临时数据，稳定版本数据不受影响。
- 导入包不自动执行，不继承授权。
- 安装与离线在目标设备上验证，不能只依赖开发环境。

## 13. 实施阶段

### 阶段一：运行底座验证

交付：

- 双 origin 静态部署。
- 固定应用格式、SDK 和消息协议。
- iframe 应用运行、隔离环境 Worker 脚本运行。
- 文件输入、下载、日志、超时与停止。
- IndexedDB 项目保存和恢复。
- 模型 Provider 浏览器请求可行性验证。
- 跨域运行壳的离线缓存验证。

验收：手写示例应用和脚本可以稳定运行，隔离与离线边界有实测结果。

### 阶段二：Agent 最小闭环

交付：

- 一个 Provider Adapter。
- 工具调用与参数校验。
- 聊天生成、运行报错回传、有限自动修复。
- 取消、轮数限制、状态持久化和中断恢复。

验收：从聊天生成一个 CSV 处理工具和一个规则计算脚本，并完成一次基于错误的修复。

### 阶段三：可复用产品体验

交付：

- 工具箱、参数表单、结果展示。
- 草稿、稳定版本、差异与恢复。
- 应用数据存储与授权。
- 项目包导入、导出。

验收：用户离开创建会话后，能够直接打开工具并使用新输入，无需再次调用 Agent。

### 阶段四：PWA 与发布验证

交付：

- 安装、离线状态和受控更新。
- 存储容量管理与备份入口。
- 目标浏览器兼容性验证。
- 完整生成、修改、恢复、导入导出流程验收。

验收：目标设备能够安装工具箱，在已完成缓存初始化后离线运行已保存工具；不支持的能力具有明确降级提示。

## 14. 兼容性与主要风险

MVP 优先验证桌面 Chromium，并将移动端 Chrome 和 iOS Safari 列为兼容性测试目标。PWA 安装入口、存储保留、文件选择、下载和后台生命周期均需按实际设备确认。

| 风险                           | 应对                                             |
| ------------------------------ | ------------------------------------------------ |
| 模型 Provider 不允许浏览器直连 | 尽早验证，必要时使用模型请求代理                 |
| 生成代码可运行但结果错误       | 样例验证、稳定版本确认、保留历史版本             |
| 生成代码越权或泄露数据         | 独立运行域、sandbox、CSP、能力代理、临时测试数据 |
| 浏览器执行消耗过多资源         | Worker 超时、输入输出限制、并发限制、停止与重开  |
| 本地数据被清理                 | 持久存储申请、容量提示、导出备份                 |
| Agent 被页面关闭中断           | 工具后检查点、恢复状态、草稿事务                 |
| 离线运行壳未缓存或被清理       | 检查实际就绪状态，提示重新联网初始化             |
| 平台升级影响已有项目           | 协议与 SDK 版本化，数据库迁移验证                |

## 15. 后续演进

MVP 验证用户会持续复用工具后，再按需求推进：

1. 云端备份和跨设备同步。
2. 项目链接分享、复制和二次创作。
3. 受控网络连接与凭据代理。
4. 生成工具内部调用 AI。
5. 独立应用 URL、Manifest 和安装体验。
6. 更丰富的依赖、多文件模块和交互测试。

这些能力沿用现有项目格式、版本系统和能力代理扩展，不要求把 Agent 移到服务端。后台持续执行若成为产品需求，则需要单独增加可靠执行设施，不能依赖 PWA 生命周期。

## 16. Agent Loop SDK 详细设计

SDK 的模块、文件、协议、执行状态机、工具调度、持久恢复与实施验收，见 [Agent Loop SDK 技术方案索引](docs/agent-loop-sdk/README.md)。
