# 17 · 保持行为的结构重构

本次整理覆盖 Provider、SDK 会话边界、产品生成与存储、执行投影、编译、运行沙箱、归档维护、编辑/聊天/设置、基础设施、原型、样式及测试装配。新结构的维护规则以根目录 [AGENTS.md](../../AGENTS.md) 为准。

应用尚未上线，只维护当前版本。旧 Core 根目录和页面 re-export 已删除；Core 仅公开 `@flash/toolbox-core`，包内直接引用领域模块。SDK Provider 直接实例化三个具体类，不保留对象工厂或供应商子路径别名。产品数据库合并为首版完整 schema（Dexie V1 / 原生版本 10），无历史迁移，二进制只持久化 ArrayBuffer。原型必须显式使用 `?prototype=1`。

## 已落实的结构

| 原入口/问题 | 实现归属 |
| --- | --- |
| SDK Provider 对象工厂混合协议 | `providers/ModelProvider` 及三个协议实现，共享 HTTP/结束原因；旧工厂已删除 |
| Session 被产品和 Worker 多层覆盖 | `SessionPort` 组合适配；SDK Host 通过关闭通知管理会话 |
| Session 恢复与类初始化交织 | `session/recovery.ts` 的纯恢复与输入队列重建 |
| 产品 `providers.ts` 多职责 | `models/` 的端点、凭据、目录、配置与工厂 |
| 产品 `agent.ts` 多职责 | `generation/` 的工具/提示词/预算/提交/对账/会话装配 |
| `storage.ts` 多职责 | `projects/` 用例与 `persistence/` Blob/schema/行类型 |
| 工具投影重复关联事件 | `execution/tool-projection.ts` 统一关联；时间线、实时 reducer、差异查询分离 |
| 发布按钮条件与事务校验分离 | `projects/publish-readiness.ts` 纯就绪投影，Contracts 原因 DTO；编辑页原子查询证据并渲染原因，发布事务重新查询和 fencing |
| 应用墙、预览、输入及发布交互改进 | `projects/` 副本、排列、撤销与测试数据用例；`inputs/` 持久取回意图；`models/` 内存凭据就绪；`archives/` 备份覆盖范围；页面相邻组件与 editor/chat/settings/runtime 组合 |
| 数据变化与导出覆盖范围 | `persistence/backup-tracking.ts` 以 Dexie dbcore 扩充原生写事务 settings store 并原子写 token；无内容镜像或新缓存框架。`archives/backup-reminder.ts` 只依据快照水位及导出收据判断提醒 |
| `artifact.ts` 编译与语言策略混合 | `compilation/` 编排、路径、语言策略、Hash 和依赖目录 |
| 运行器夹杂计算任务状态 | `runtime/` 挂载、计算会话、能力代理、文件会话、应用数据 |
| 归档 schema/IO/校验/持久化混合 | `archives/` 格式、读取、校验、导出与原子导入用例 |
| 维护入口混合内容回收与项目删除 | `maintenance/` 删除、裁剪/GC 和集中 Blob 根引用 |
| 编辑页管理所有运行细节 | `editor/` 查询、历史与会话控制 hook；页面仅组合交互和调用用例 |
| Chat 管理全部内容与输入生命周期 | `chat/` 消息转换/渲染、菜单、附件、输入持久化与执行卡片 |
| 设置页混合模型与本地数据 | `settings/Settings` 与 `LocalDataSettings` |
| `services.ts` 全局装配和类型相互引用 | `infrastructure/` 中立 DTO、客户端、实例及显式数据库生命周期 |
| 离线组件在 import 时注册全局生命周期 | `platform/offline-controller` 与产品入口显式初始化 |
| 安装入口判断 | `platform/install-surface` 决定已安装、浏览器提示、iOS 手动添加或保持安静；页面控制器由产品入口初始化 |
| 原型与生产文件混放 | `prototype/` 独立源码与状态，仅 `?prototype=1` 显式启用 |
| 产品样式与基础 tokens 混放 | 有序 CSS 入口与分组，保留选择器和原有级联 |
| 浏览器配置/模型操作重复 | `tests/support/` 公共服务器配置、来源与确定性 Provider 操作 |
| 后续 LLM 易把实现加回旧文件 | 删除旧入口、显式 Core 公共导出、禁止恢复旧路径的架构检查及 AGENTS |

## 保持的边界

没有更改当前支持的模型协议、提示词、限额、重试、调用次数、CAS、原子发布、队列恢复或不可信运行隔离。类型与 schema 按领域分组；不保留旧路径、旧数据库格式和相关迁移夹具。浏览器能力适配、当前协议支持、应用内发布历史及正常 PWA 更新保护仍是现有功能。

纯结构移动使用既有特征测试；新增非侵入 Session 适配断言、架构边界与流式 reducer 行为先观察失败再实现。既有完整单元基线为 298 项。

几个主要入口拆分后的实际规模（格式化后）：

| 实现 | 行数 |
| --- | ---: |
| 编辑页面组合 | 628 |
| 编辑会话生命周期 hook | 271 |
| Chat 组合 | 523 |
| 模型设置 | 346 |
| 运行视图 | 137 |
| 产品 Agent 装配 | 280 |
| Workspace 事务实现 | 199 |
| 编译编排 | 342 |
| 项目包原子导入 | 159 |
| 时间线投影 | 183 |
| 运行实例挂载 | 191 |

未把每个函数变成类，未按行数切开原子事务。静态示例和跨页面共享 CSS 继续服务当前页面；新功能归属对应领域模块。

标准检查基线在重构开始前出现一个浏览器夹具竞态：HTML 可见时，夹具应用模块和首次 AppData 读取尚未完成，测试已点击添加。为夹具的读取完成增加明确标记并等待，原“新增数据/备份/恢复”成功要求保持；修正后同一浏览器场景通过。该修改只影响确定性验收夹具，不改变产品运行时的生成应用行为。

## 前次结构重构的历史验证记录

以下是移除旧版本兼容之前的验收证据；其中的旧 Blob、旧数据库迁移与兼容入口不再属于当前实现或验收要求。本轮验证单独记录于实施进度。

展开 CSS imports 并通过 css-tree 规范化后，规则和顺序与重构前完全一致：

```text
styles.css: fbecac151e0a5e610ab47d5099a1928f03f1200e0b3a6d61ee879a242bdeb70f
product.css: 7fe56d1fc245e2e1f59bb272d716c3abb24563b2123e5fc25786389f7ef7c859
```

运行壳重构前的生产输出 SHA-256 已记录，最终重建后逐项比较：

```text
index.html: 47e95f9c9055716fe10172c89aabfaeebc399b7b2bb54327a31c8c91b5faebd8
compute.html: 3e654c11f3af4656a7ebcbc083b414b8203c0f9d61f360afa5dae0e8e023ae82
offline.html: 906ec46775f985729d408ee616aa746f734c386c33cb748075620a961f259910
_headers: 8283576e881f6a305b78db61c4f8b2ea04874a6fe167c0fbc8f684cf34125a14
```

最终 `pnpm check` **完整通过**：

- 架构检查：219 个文件，0 违规，包含层级约束、Worker 依赖、Session 方法覆盖、兼容入口和运行时相对 import 环检查。
- 全仓构建和类型检查通过。
- 60 个测试文件，302 项单元测试通过。
- SDK 浏览器 6 项、产品/原型/执行/运行器 33 项、生产离线/许可 2 项、升级 5 项，合计 **46 项浏览器检查通过**。
- 默认策略中的 3 项付费模型 opt-in 和 1 项 WebKit 专属模式探测仍单独执行，没有将跳过项计作通过。

最终生产重建后，上述 4 项运行壳文件和 2 份展开的 CSS 的 SHA-256 **全部与基线一致**。运行壳 HTML/CSP/响应头字节和样式规则/顺序没有改变。

WebKit 常规专项 **19 项通过（57.2 秒）**，包含队列、图文生成/发布/备份恢复、工具差异/历史/中断、运行隔离/文件/计算、旧 Blob 兼容及原生存储模式探测。真正临时会话专项 **3 项通过（12.9 秒）**，包含实际生成闭环与二进制/图像刷新恢复。

WebKit 离线专项 **3 项通过、原有 2 项失败（11.3 秒，退出码 1）**：运行域缓存条目仍为 0，平台壳断网 reload 仍报引擎内部错误；就绪提示读回与 opaque-frame 重连要求通过。原离线成功断言没有跳过、放宽或改成预期失败。

本轮结构重构、指南及等价验证已完成。既有 CacheStorage 与真实设备验收缺口继续保留，没有额外付费模型调用，也没有提交代码。
