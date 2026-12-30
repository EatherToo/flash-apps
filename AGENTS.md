# Flash Apps · Agent 工作指南

本文件适用于整个仓库。先检查工作区和相关模块，再修改；不要凭旧对话中的路径猜测当前实现。

## 工作约束

- 保持用户已经确认的 UI/UX 和业务语义。结构重构不等于功能改写。
- **应用尚未上线，没有历史包袱。只维护当前代码、API、数据库与文件格式；不保留旧版本兼容分支、迁移、旧路径 re-export、废弃别名或旧入口。变更时直接更新所有调用方、测试和文档，不为历史版本增加兜底。开发期旧数据不自动迁移，不擅自清空用户本机数据。** 浏览器能力适配、当前支持的模型协议、应用内发布历史与正常 PWA 更新保护属于现有功能，不属于旧版本兼容。
- 不提交代码，不覆盖或丢弃已有修改，除非用户明确要求。
- 非 UI 新行为和缺陷修复采用 TDD：先运行失败的行为断言，再实现并验证通过。纯移动/提取用既有特征测试验证行为不变。
- 使用 React、Radix、Zustand、assistant-ui、Dexie 和现有成熟库。不要重写已有 Agent Loop、聊天框架、ZIP、diff 或缓存框架。
- 不引入另一套模型执行循环、队列调度者或数据库状态镜像。
- 常规实施、只读检查和可逆修复直接推进；不要增加无依据的用户确认。
- 需要更新模块边界时同时更新本文件、结构说明和架构检查。

## 仓库分层

| 目录 | 职责 |
| --- | --- |
| `packages/agent-loop-sdk/src/` | 通用会话、模型协议、工具调度、Journal、上下文压缩及平台宿主 |
| `packages/toolbox-contracts/src/` | 产品实体、格式、协议、校验与内容 Hash；不依赖 UI、数据库或 SDK |
| `packages/toolbox-core/src/` | Flash 产品用例、事务、生成装配、隔离运行和数据维护；不依赖 React |
| `packages/toolbox-compiler/src/` | 平台无关的权威编译、策略校验与审核库锁定；浏览器与 Node 均可复用，不依赖产品 Core、React 或 Dexie |
| `packages/cloud-agent-service/src/` | Node-only 云端身份授权、Agent 服务边界、权威编译发布与持久化 adapter；不依赖浏览器 UI 或产品 Dexie Core |
| `apps/toolbox/src/product/` | 真实产品页面、浏览器交互与应用依赖装配 |
| `apps/toolbox/src/prototype/` | 仅开发环境启用的原型、示例数据和原型状态 |
| `apps/runtime/` | 独立 origin 的运行壳；不可引入宿主产品服务 |
| `apps/toolbox/tests/` | 产品浏览器验收；`support/` 为配置与操作夹具 |
| `verification/` | 通用 SDK 浏览器验收 |
| `docs/toolbox-product/` | 产品设计、验收证据、调查和结构说明 |

依赖从页面/宿主向产品用例、公共契约和 SDK 向下。SDK 不认识 Flash 项目，产品代码不引用原型状态。不要跨包引用 `src/` 或 `dist/` 实现；使用包公共入口。测试中明确标注的浏览器模块探针除外。

## 模块归属

- SDK `providers/`：`ModelProvider` 抽象类与 Responses、Chat Completions、Anthropic 三个实现。协议编码/解析属于各实现；HTTP 共性使用组合；重试、超时、预算和工具调度仍由执行层负责。
- SDK `session/`：SessionPort、输入恢复和中断恢复。`AgentSession` 保持唯一执行权；Host 用关闭通知管理所有权，不覆盖 Session 方法。
- SDK `content-types.ts`：平台无关消息内容类型。`images.ts` 负责内容转换、图片校验，不反向拥有公共消息契约。
- `packages/cloud-agent-service/`：云端 Node 服务端适配器与产品持久化；复用 SDK 公共 Session API，不实现第二套 Agent Loop，不导入 `toolbox-core`、React 或浏览器页面。权威编译经 `@flash/toolbox-compiler` 与 Node esbuild adapter 执行。
- `packages/toolbox-compiler/`：纯编译与策略包，供产品 Core 与云端服务共同依赖；不得依赖 `toolbox-core`、`agent-loop`、React 或 Dexie。
- Core `models/`：端点边界、内存凭据、目录发现、服务配置、Adapter 装配、产品错误提示。
- Core `projects/`：项目、编辑租约、快照、工作区、检查点、依赖锁、恢复、发布和预览查询。
- Core `persistence/`：Dexie schema、存储行、不可变 Blob 和二进制适配。事务由用例拥有，不给每张表包通用 Repository。
- Core `generation/`：产品工具、提示词、预算、Session 装配、输入提交、结果对账、Worker SessionPort 适配。
- Core `compilation/`：编译编排、路径解析、HTML/CSS/JS 策略、依赖目录、产物 Hash 与草稿编译准备。
- Core `execution/`：统一工具关联投影、有序时间线、脱敏、实时流 reducer、按操作收据读取的文件差异。持久事实与实时提案分开。
- Core `runtime/`：可信宿主的挂载、能力代理、应用数据、文件句柄和计算会话。不要把它打包进不可信应用运行壳。
- Core `archives/`：项目包/工作区包格式、读取、校验、导出和导入。原子可见性留在导入用例的同一事务。
- Core `inputs/`：附件、草稿输入保存、幂等提交身份、按顺序刷新的输入 writer。
- Core `maintenance/`：永久删除、会话清理、检查点裁剪与 Blob 可达性。新增 Blob 根引用必须登记到引用收集器和同一事务的表清单。
- Core `platform/`：更新门、离线读回检查、安装入口判断与脱敏诊断。
- UI `editor/`：页面组合、数据查询、历史读取，以及拥有租约/Worker/观察流/清理的会话 hook。
- UI `chat/`：消息适配和渲染、Composer、模型菜单、附件和输入持久化、执行卡片。
- UI `settings/`：服务配置和本地数据管理；`runtime/` 为运行视图和文件确认交互。
- UI `infrastructure/`：页面数据库/凭据实例、数据库生命周期、Worker 客户端、中立 DTO、浏览器偏好与辅助函数。
- UI `platform/`：页面 SW 更新与安装提示控制器。应用入口显式初始化生命周期；组件导入不负责启动全局服务。
- `apps/runtime/build/`：运行壳 HTML、CSP Hash 和响应头构建；Vite 配置只装配插件。

Core 仅通过 `@flash/toolbox-core` 公共入口导出，包内直接引用所属领域模块；页面直接引用 editor/chat/settings/runtime/infrastructure/platform 中的当前实现。旧 Core 根路径和页面兼容入口已删除，架构检查禁止恢复。SDK Provider 使用 `ModelProvider` 及三个具体类，不保留旧工厂和子路径别名。**不要靠覆盖 `session.start/close/...` 注入产品行为。** 类型放在中立契约中，Worker 不从页面服务模块导入类型或单例。

## 必须保持的业务边界

- 服务默认 OpenAI Responses API；Responses、Chat Completions 和 Anthropic 均为当前支持的协议，实际协议由所选配置决定。
- API Key 只保存在当前页面/Worker 的内存中；不进入数据库、Journal、代码、日志或报告。凭据绑定端点；禁止 Cookie 和重定向转发。
- 当前产品默认单模型请求 5 分钟、整次运行 10 分钟；本地固定目标代理 5 分半钟。保持原有覆盖顺序，不能借整理修改限额。
- 产品数据库仅声明当前完整 schema（Dexie V2，原生版本 20），版本门阻止不符合目标契约的客户端写入，没有历史迁移。二进制持久化只接受 ArrayBuffer，对领域暴露 Blob；旧 Blob 存储行不受支持。
- 草稿写入保持 CAS、幂等收据、Blob 和文件指针的原子性。租约使用 owner/epoch fencing。
- 只有用户显式发布创建版本；恢复历史只改变草稿；对话生成不发布。
- 发布就绪由 Core `projects/publish-readiness.ts` 纯投影统一判定；页面不另写 canPublish。报告、运行加载证据必须匹配当前源码、策略和构建配置；发布事务仍重新查询、CAS 和 fencing，UI 预检查不是发布凭证。
- 运行壳与产物只支持 runtime protocol 2；SDK Worker RPC 只支持 version 2。预览 AppData 必须绑定 active data generation，写事务与 settings 指针共同 fencing；正式数据不由复制/重置修改。
- `before_run` 检查点必须关联真实 runId/contextEpoch；按轮撤销只接受完整结算证据，恢复收据引用的检查点不得裁剪。队列取回使用 SDK 唯一队列的带 requestId 原子取消结果，不另建执行队列。
- 备份水位由 persistence 的 Dexie dbcore 边界与业务变更在同一原生事务提交，仅包含 ID/随机 token；领域事实仍在原表。导出覆盖范围取自编码前的固定快照，下载发起后才保存导出记录，不把生成文件宣称为已落盘。
- 输入先持久化身份再发起执行；失败不能丢输入，刷新不能自动重新收费或重做未知副作用。
- 执行展示只使用真实事件。公开思考摘要可以展示；加密 reasoning 只做原生回放，不解密、不展示，也不伪造内部思考。
- 流式工具参数是提案，不能标为已执行。文件差异必须来自该操作的 before/after 引用及 Hash；缺证据时明确说明。
- SDK Journal 与产品 Dexie 的职责保持分离。不要用 Zustand 再保存一份权威会话/文件/队列数据。
- 云端执行仅通过显式云端服务启用；`@flash/cloud-agent-service` 是 Node-only 包，浏览器只通过认证 API 通信，不直接导入该包或连接 OpenSandbox。
- 不可信应用保持独立 origin、opaque sandbox、CSP 和 capability 边界。文件选择/下载必须经宿主用户交互；计算保持有界及可取消。
- PWA 生命周期归 Workbox；产品只管理同意、输入 flush、资源清理和缓存可读性，不另写一套缓存后端。

## 样式与原型

- 全局入口 `styles.css` 按 tokens、foundation、shared-components 的固定顺序加载。
- 产品入口 `product.css` 按 layout、execution、details 的固定顺序加载。
- 共享历史规则仍服务于多个已确认页面/原型，不批量删除看似重复的选择器。新增功能样式归属对应功能，保持级联、权重和响应式行为。
- 原型仅通过开发环境 `?prototype=1` 显式启用；`app`/`edit` 只在该原型内选择示例和视图，不能单独启用原型。真实路由默认使用产品库。

## 验证

使用 Node 24+、pnpm 10.26.0 和锁定依赖：

```sh
pnpm check:architecture
pnpm check
```

`pnpm check` 包含架构边界、构建、类型、单元、SDK 浏览器、产品 UI、生产离线与升级回归。仅做小范围改动时先跑有关测试；最终结构重构需要完整检查。SDK 的 tsup 会清空 `dist`，**不要同时构建 SDK 与运行依赖它的测试**。

```sh
pnpm --filter @flash/toolbox test:webkit
pnpm --filter @flash/toolbox test:webkit:private
pnpm --filter @flash/toolbox test:webkit:offline
pnpm probe:cache-storage
```

- 默认 UI 使用 5173/5174；生产离线使用 5183/5184；升级夹具使用 5193。共享端口的专项顺序执行。
- 浏览器配置在 `tests/support/browser-config.ts`，本地确定性模型配置在 `tests/support/provider-fixture.ts`。不要把付费凭据塞进夹具。
- Playwright 锁定 1.61.1；当前 macOS 冻结 WebKit 有明确兼容限制。不要未经验证升级后宣称兼容。
- 保留 WebKit 离线失败断言；macOS 和官方 Linux/arm64 原生探针都曾复现缓存异常。标准检查通过不等于 WebKit 离线、真实移动设备或低内存验收通过。
- 真实模型测试是单独 opt-in，会收费。结构重构默认使用协议夹具，不主动扩大付费调用；如获授权，使用 `gpt-6.1-sol` 和指定代理，按进程环境传凭据，勿在命令、报告或源码中打印 Key。
- 不把模拟视口、桌面 WebKit 或容器内存限制称为真实手机/低内存实机证据。

完成后报告实际修改、验证命令与结果、仍存在的验收限制。不要把“服务在运行”当作任务完成，也不要通过跳过或降低原断言让报告变绿。
