# 01 · 总体架构与工程分层

## 1. 默认部署

沿用浏览器本地优先架构：

| 部件              | 位置                          | 职责                                          |
| ----------------- | ----------------------------- | --------------------------------------------- |
| 平台 React 应用   | `https://apps.example.com`    | 应用墙、编辑器、独立使用页、数据库与能力代理  |
| 产品 Agent Worker | 平台 origin                   | 持有 Session，执行模型编排与受控工作区工具    |
| 静态运行壳        | `https://runtime.example.net` | 隔离执行生成产物，不持有平台凭据              |
| 模型服务          | 已配置 Provider               | 模型推理                                      |
| 可选模型代理      | 明确配置的服务端              | 凭据保管、认证、限流、转发；不执行 Agent 工具 |

可选云端执行模式改由可信 Node Agent Control Plane 持有 SDK Session/Journal，并由 OpenSandbox 执行不可信命令；浏览器不连接沙箱控制面。云端模式需要账号、服务端持久化和显式上传，不属于当前本地优先默认部署，详见 [18：OpenSandbox 云端运行方案](18-cloud-agent-runtime-opensandbox.md)。

首版不要求自建业务数据库。平台托管付费 Key 时必须有认证代理；这一模式是独立部署选项，不允许把平台 Key 编进前端。

```mermaid
flowchart LR
  UI[应用墙 / 创建 / 编辑] --> Services[产品 Services]
  Services --> DB[(产品 IndexedDB)]
  Services --> Agent[Agent Worker]
  Agent --> SDK[已有 Session / Loop / Adapter]
  SDK --> Model[Provider / 模型代理]
  SDK --> Workspace[产品 Workspace 适配器]
  Workspace --> DB
  Services --> Build[产物准备 Worker]
  Build --> Artifact[不可变 Artifact]
  UI --> Preview[隔离草稿预览]
  Use[独立应用页] --> Release[固定 Release]
  Release --> Artifact
  Artifact --> Runtime[独立域运行 iframe]
  Runtime <-->|MessageChannel| Broker[平台能力代理]
  Broker --> DB
```

“独立应用页”是平台自己的宿主页，不是直接在顶层注入生成 HTML。这样才能读取同源本地数据库，并把不可信代码留在 iframe 中。

## 2. 工程划分

以下目录为拟新增，不表示当前已经存在：

```text
apps/toolbox/src/
  app/                 router、页面加载器、错误边界、AppShell
  features/
    library/           卡片、搜索、命名与回收站
    composer/          文本/图片输入、模型选择
    editor/            双栏、聊天状态、草稿状态
    releases/          发布确认、记录、历史载入
    runner/            独立使用页与平台运行栏
    provider-settings/ 首次配置与连接诊断
  services/            Project、Draft、Release、Run、Attachment 服务
  repositories/        持久化接口及 IndexedDB 实现
  workers/             agent.worker.ts、artifact.worker.ts
  agent/               SDK 工厂、事件投影、系统提示、产品工具
  runtime/             宿主控制器、能力代理、事件校验
  stores/              Zustand UI 投影、短期输入状态
packages/
  toolbox-contracts/   领域 Schema、Manifest、运行消息协议
  cloud-agent-service/ Node-only 云端身份授权、服务与 ProductStore / BlobStore adapters
  app-runtime-sdk/     生成应用使用的窄能力接口
apps/runtime/          独立 origin 的静态 bootstrap
```

复用已有 pnpm workspace；需要增加 workspace 路径时同时维护依赖和构建顺序。通用 `agent-loop-sdk` 保持可独立使用，不反向依赖产品 contracts。

`packages/cloud-agent-service` 与浏览器产品 Core 分离，只承载云端 Node 服务端能力；身份 resolver 将可信认证 Session 映射为 Principal，授权服务按 Project owner 隔离资源，存储 adapters 使用 `toolbox-contracts` 的公共契约。该包不导入 Dexie、React 或页面实现。浏览器云端 UI 通过认证后的 HTTP API 使用云端能力，不直接调用该 Node 包或 OpenSandbox。

## 3. 分层约束

- React 调用产品服务；不能直接在点击处理器里拼数据库记录、触发模型或执行生成脚本。
- Zustand 保存 UI 偏好与 SDK 的瞬时运行投影；产品持久数据通过 Dexie useLiveQuery 消费，不另做全库镜像。IndexedDB 才是持久事实来源。
- UI 偏好可放 localStorage；正文、二进制、发布记录和凭据不放 Zustand persist。
- Agent Worker 与运行生成代码的 iframe/计算 Worker 必须分离，不能共用带凭据 Worker。
- 发布服务不属于模型工具；Agent 最多提出发布建议，最终动作由用户显式触发。
- 领域 Schema 在存储、Worker、iframe 边界均校验；TypeScript 类型不是输入验证。

开源优先的具体分工：

| 通用机制       | 实现选择                           | 不再自研                                                 |
| -------------- | ---------------------------------- | -------------------------------------------------------- |
| 页面生命周期   | React Router Data Mode             | URL 解析、路由状态机、通用导航拦截                       |
| 聊天 UI        | assistant-ui ExternalStoreRuntime  | 消息列表/附件/Composer 的完整通用状态系统                |
| 面板           | react-resizable-panels             | pointer capture、拖动算法、折叠恢复与 separator 键盘机制 |
| 本地响应式数据 | Dexie liveQuery / useLiveQuery     | 全表镜像到 Zustand、每表订阅与跨页表变更总线             |
| 领域契约       | Zod 4 + 原生 JSON Schema 导出      | 多份手工类型/验证器                                      |
| 构建与解析     | esbuild-wasm + parse5 + css-tree   | ESM/HTML/CSS parser 和自制 bundler                       |
| 备份/PWA       | zip.js / vite-plugin-pwa + Workbox | ZIP 压缩解压、完整自写 SW 框架                           |

完整选型、版本核查与受限复用见 [13](13-open-source-stack.md)。产品服务保持薄层，只编排锁、事务和业务决策，不建设通用 Repository/Service 框架。跨模块简单依赖直接导入/显式参数注入，不增加 DI 容器。

## 4. SDK 复用边界

可直接复用：

- `AgentHost`、`createSession` / `openSession`、`AgentRun`。
- `createIndexedDBJournal`、Web Locks 所有权、事件重放与上下文压缩。
- `createWorkspaceTools` 及 `Workspace` 接口。
- Provider adapters、图片校验与 `imageFromBlob`。
- `createWorkerClient` / `installWorkerHost` 的既有方法。

产品需要新增：

- 项目/草稿/发布数据库、事务与应用数据代理。
- HTML 应用运行器和有界构建管线。
- 产品 Session 工厂、授权策略和模型切换编排。
- Worker 远程方法缺口：例如现有 RemoteSession 未暴露的队列恢复操作，需要产品消息封装或向 SDK 补充带测试的能力。不得调用不存在的 RPC。
- 只为新增、受信 Artifact/备份 Worker 使用 Comlink；既有 Agent RPC 不重做，不把 Comlink 暴露对象用于不可信应用授权。

**不直接用默认 `createBrowserHost` 作为产品全部存储层。** 它使用独立的 SDK 数据库和 Workspace；产品需要把 Workspace 写入与草稿元数据放在同一事务。首选 `new AgentHost({ kind: 'browser', workspace: productWorkspace, journal, ... })` 注入产品实现，SDK Journal 仍用独立数据库。

## 5. 浏览器支持与开发环境

- 正式支持安全上下文内、具有 IndexedDB、Dedicated Worker、Web Locks、MessageChannel 的现代浏览器；能力检测优先于 UA 判断。
- 缺少 Web Locks 时，不降级成多标签页内存锁。首版只允许只读运行及导入导出，编辑入口解释不支持原因。
- 本地平台可用 `127.0.0.1:5173`；运行壳使用单独端口的 origin。测试必须包含生产式不同站点运行，不把本地不同端口当完整隔离证明。
- 开发 CSP 不直接复制 Vite 的宽松规则到生产。构建资源、WASM 和 Worker 的策略由部署配置显式给出。

## 6. 容量与性能初始目标

这些是产品起始预算，应在性能测试后调整：

| 指标               | 目标                                                    |
| ------------------ | ------------------------------------------------------- |
| 100 个应用的应用墙 | 不读取全部产物，元数据分页，输入搜索后 150ms 内更新     |
| 预览更新           | 合并文件变更后再构建；不按每个 token 重启 iframe        |
| 流式渲染           | 合并至每动画帧或约 50ms 更新，不每个 delta 全列表重渲染 |
| 输入持久化         | 500ms 防抖；发送/离开前显式等待提交                     |
| 单生成产物         | 初始限制 100 文件、20MiB，单文本文件 256KiB             |
| 日志               | 单实例有限环形缓冲，超限记录截断标志                    |

文件数量和字节预算在所有入口统一校验，发布不得绕过工作区限制。图像的更严格限制见 [04](04-chat-and-images.md)。

审核库的实际打包代码、worker 资源及许可文件同样计入产物预算，不把第三方依赖当作免费外部 CDN。开发构建工具、浏览器 WASM 编译器及生成应用运行库分开加载和记录版本。
