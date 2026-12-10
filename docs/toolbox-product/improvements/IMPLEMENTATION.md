# 改进方案实施记录

2026-12-10：索引全部 **17 项已实现**，完成了下述标准检查、WebKit 常规及临时会话回归。随后补齐了 06 凭据与编辑器生命周期；最终代码再次通过完整 `pnpm check`（335 项单元、68 项标准浏览器检查），以及 WebKit 8 项生命周期回归。分阶段验收记录于文末，不并入原始检查计数。

| 方案 | 当前实现 |
| --- | --- |
| 01 发布就绪 | Core 统一投影、原子证据查询、原因/详情与确认保护；已纳入最终完整检查 |
| 02 按轮撤销 | 真实 runId/contextEpoch 的 before_run 检查点、终态 Hash/Revision 证据、CAS/fencing 恢复与收据、裁剪保护；Chrome/WebKit 两轮撤销、刷新、找回专项通过 |
| 03 修复入口 | 有界分类/脱敏/指纹、用户审阅、Composer 追加与独立页待发交接；Chrome 运行错误审阅、不自动请求及文字/图片保留专项通过 |
| 04 预览视口 | 单实例 CSS 390/768/1280、模式偏好、展开/退出及 Escape；Chrome 实际 iframe innerWidth 与 instanceId 连续性专项通过 |
| 05 应用墙 | 置顶、归一搜索、统一排序、保留筛选/滚动、直接编辑；菜单/复制首轮浏览器通过 |
| 06 凭据就绪 | Vault has/订阅/凭据世代、快速解锁、401 世代保护、停止并忘记/关闭 Worker；Chrome/WebKit 鉴权失败保留文字/图片、解锁不发送和再次显式发送专项通过 |
| 07 标注/选取 | 上传截图 Canvas 矩形/编号/撤销/导出与原图关联；runtime protocol 2 的预览独占选取通道，严格 schema/nonce/实例校验；Chrome 标注/刷新、恶意 nonce 拒绝及选取不执行按钮专项通过 |
| 08 副本 | 固定草稿/发布源、共享不可变 Blob、独立身份、幂等收据和删除清理；Core 验证源删除/GC 后副本文件仍可读，Chrome/WebKit 副本入口通过 |
| 09 测试数据 | 世代切换、事务复制/重置、旧绑定拒写、正式数据隔离；Core 与 Chrome/WebKit 专项通过 |
| 10 创建示例 | assistant-ui 内填入、追加/替换、保留图片、无隐式请求；Chrome 示例、图片、持久化与无自动建项目专项通过 |
| 11 最近使用 | 正式当前版本 actual loaded 后单调记录，使用/修改/名称排序；Core 通过 |
| 12 卡片菜单 | Radix DropdownMenu、单职责重命名/导出/删除/副本组件、独立忙碌状态和焦点返回；Chrome/WebKit 专项通过 |
| 13 移动流程 | 一次性初始化、会话面板偏好、匹配 loaded 的未读预览标记；Chrome 窄屏首次生成先对话、成功提示后手动切换专项通过 |
| 14 队列取回 | SDK 原队列同步 claim/withdraw、requestId 持久回执、Dexie 意图/新草稿/CAS 内容指纹、取消状态及刷新恢复入口；图片-only 取回/追加/刷新专项通过；SDK 已提交但产品确认中断的故障注入与回执对账通过 |
| 15 模型选择 | 结构化 providerId/modelId 偏好、Popover+cmdk 搜索/分组、能力/Key 标记与图片限制；1000 模型滚动、搜索、键盘选择及冒号 ID 专项通过 |
| 16 备份提醒 | 同一原生事务的领域变更 token、编码前覆盖快照、下载发起后收据、7 天/5 个真实项目/单日领取与显式延后；Core 与 Chrome/WebKit 专项通过 |
| 17 发布收尾 | 真实文件变更建议、用户编辑保护、固定命令意图、独立确认组件、准确版本/标准链接成功区域；明确留空的说明不会在提交时被替换，发布专项通过 |

## 首次完整验证

顺序执行：

```sh
pnpm check
pnpm --filter @flash/toolbox test:webkit
pnpm --filter @flash/toolbox test:webkit:private
```

实际结果：

| 检查 | 结果 |
| --- | --- |
| 架构 | 216 个实现文件，0 违规 |
| 全仓构建、类型 | 通过 |
| 单元 | 71 个文件，335 项通过 |
| SDK 浏览器 | 6 项通过 |
| 产品 Chrome UI | 48 项通过；其中新增改进专项 11 项全部通过 |
| 生产离线/许可证 | 2 项通过，含 protocol 2 的 opaque 运行壳探针及联网后恢复 |
| 更新/版本变化保护 | 4 项通过 |
| WebKit 常规 | 30 项通过，含新增改进专项全部 11 项（1.6 分钟） |
| WebKit 临时会话 | 3 项通过（12.5 秒），含真实生成/发布/备份、字节/图片/原图刷新恢复 |

标准流程共 **60 项浏览器检查通过**。3 项付费模型 opt-in 和 1 项 WebKit 专属模式探针按既有标准配置跳过，不计作标准流程通过；该模式探针在上述 WebKit 专项另行通过。没有付费模型调用，没有代码提交。

最终实现同时验证了：单实例视口尺寸切换、错误 nonce 不产生选择上下文、位置选取不执行应用按钮、图片-only 队列取回、SDK 取消回执跨故障对账、鉴权失败输入保留、1000 模型与冒号 ID 搜索、明确空发布说明、5 个真实项目提醒阈值、正式数据不被测试副本修改。

剩余验收边界：模拟窄屏和桌面 WebKit 不是真实 iPhone/Safari、触控软键盘或低内存实机证据；既有 WebKit CacheStorage/离线失败仍保留，本轮未重复运行该已知失败专项，不据标准离线或 WebKit 常规通过宣称 WebKit 离线已修复。可选录屏未启用，截图来源为上传/粘贴；没有要求同源或放宽 sandbox/CSP。

## 实施过程中的验证记录

前期验证（最终结果以上节为准）：

- `pnpm --filter @flash/agent-loop build && pnpm typecheck && pnpm test:unit && pnpm check:architecture`：70 文件 / 327 项单元通过，全仓类型通过，215 实现文件 / 0 架构违规。之后仍有新增测试与修正，最终需重跑完整检查。
- SDK 原子取消的先启动竞争、Journal 写失败恢复，以及 Contracts 的畸形选取/旧协议拒绝断言已补充，待本轮回归。
- 旧开发服务返回 protocol 1，曾造成运行壳回归失败；已重启本仓库 5173/5174 服务，并增加 bootstrap 文件变更的重启监听。重启后“opaque、独立 origin 运行”专项通过。
- 首轮新增浏览器 9 项中：应用墙/副本、按轮撤销找回、测试数据隔离、备份提醒/导出记录 4 项通过；5 项仍在修正或复验。未降低原成功断言。

当前数据库只声明目标 V2/native20，运行协议与 SDK Worker RPC 均为 2，没有旧格式迁移或协议适配。没有付费模型请求、没有代码提交。模拟视口不作为真实手机、触控标注、低内存或 WebKit 离线验收证据。

后续验证进展：

- 新增专项整轮已达到 **7/9 通过**；标注和示例的剩余两项分别修正遮罩层级、导航前等待真实输入持久化后，定向 **2/2 通过**。预览实际 390/768/1280 宽度、单实例连续性、恶意 nonce 拒绝、图片队列取回均继续验收。
- `pnpm typecheck && pnpm test:unit && pnpm check:architecture && git diff --check`：**71 文件 / 331 项单元通过，216 实现文件 / 0 架构违规**。之后新增了明确空发布说明、取消未发送取回意图及其他回归，最终检查尚未记录。
- 1000 模型滚动测试通过到最后一项，新增搜索验收发现 cmdk 的关联标签覆盖 aria-label；已把 Command 的关联标签统一为“搜索模型”，正在复验。

## 06 生命周期追补

此前“停止并忘记 Key”关闭了 Worker/client，但编辑会话仍持有该连接；重新解锁后会先访问已关闭 client 的快照，阻断重连。新增真实浏览器回归先复现失败：旧 Worker 已关闭，重新发送后 Worker 数仍为 1，预期的新 Worker 未创建。

修正：连接暴露 `isClosed()`，关闭过程由同一个 Promise 管理；编辑会话在读取缓存连接快照前清空失效引用和缓存键，等待关闭完成后创建新 Worker。关闭中的旧观察流不再查询快照或报告预期关闭错误，活动运行结束后从 Journal 更新展示；页面清理会等待完整的关闭过程再释放所有权。

新增两条完整生命周期回归已在 Chrome 定向通过（2 passed，10.4 秒）：空闲时通过模型菜单忘记，以及活动请求中从设置停止并忘记。两条都验证真实 Worker 关闭、待发文字/图片保留、解锁不自动发送，以及再次显式发送创建新 Worker 并完成新草稿修改；空闲用例还验证会话身份不变、没有自动发布。

追补验证完成，实际执行：

```sh
pnpm typecheck
pnpm check:architecture
git diff --check
pnpm --filter @flash/toolbox exec playwright test tests/improvements.spec.ts tests/product.spec.ts tests/provider-config.spec.ts tests/tool-steps.spec.ts
pnpm --filter @flash/toolbox exec playwright test -c playwright.webkit.config.ts tests/improvements.spec.ts --grep 'forgetting a connected Key|stopping and forgetting a Key'
pnpm --filter @flash/toolbox test:upgrade
```

结果：全仓类型检查通过，216 个实现文件 / 0 架构违规，差异格式检查通过；Chrome 相关产品 **27 项通过（1.4 分钟）**，WebKit 新增生命周期 **2 项通过（14.6 秒）**，更新/版本变化保护 **4 项通过（35.5 秒）**。没有跳过或降低新回归的成功要求，没有调用付费模型，没有提交代码。本次没有重新运行原始完整 `pnpm check` 或其他无关专项，原始计数与追补结果保持分开。

### 创建窗口与凭据世代追补

第一次生命周期修正仍在 `await client.createSession` 之后才登记关闭函数，遗漏了等待创建回复的 Worker。新增两条回归均先失败（旧 Worker 关闭数为 0，预期为 1）：一条在真实 Worker 已完成创建、但主线程尚未收到回复时忘记 Key；另一条在同一窗口替换凭据世代后再释放创建回复。

现将登记提前到创建 RPC 之前：忘记操作先清除 Key、递增凭据世代，再等待所有已登记关闭操作；session ID 未知时关闭 client/终止 Worker，避免等待迟到回复。创建返回后检查当前世代，编辑 hook 在缓存连接前再次验证，发送前也拒绝已取消/过期连接。缓存键取实际创建使用的世代，关闭错误在等待所有连接处理后汇总报告。

两条新回归已在 Chrome 定向通过（2 passed，9.7 秒），验证创建中的 Worker 及时关闭、重新解锁后释放旧回复也不产生模型请求、正文/图片保留、旧世代结果不进入缓存，以及再次显式发送创建新 Worker 并完成修改。

本次追补验证完成，实际命令：

```sh
pnpm typecheck
pnpm check:architecture
git diff --check
pnpm --filter @flash/toolbox exec playwright test tests/improvements.spec.ts tests/product.spec.ts tests/provider-config.spec.ts tests/tool-steps.spec.ts
pnpm --filter @flash/toolbox exec playwright test -c playwright.webkit.config.ts tests/improvements.spec.ts --grep 'forgetting a connected Key|stopping and forgetting a Key|while session creation is pending|reply from a replaced credential generation'
pnpm --filter @flash/toolbox test:upgrade
```

结果：全仓类型检查通过，216 文件 / 0 架构违规，差异格式检查通过；Chrome 相关产品 **29 项通过（1.6 分钟）**，WebKit 四条生命周期 **4 项通过（35.6 秒）**，更新/版本变化保护 **4 项通过（1.1 分钟）**。四条生命周期覆盖已连接、活动请求、等待创建回复和凭据世代替换；旧创建结果未引发模型请求，只有新一次显式发送才执行。无付费模型调用、无提交；本轮未重复原始全量检查，保持独立计数。

### 编辑器退出与数据库过期追补

新增真实延迟 `createSession` 回复的失败回归：离开编辑器及原生 IndexedDB `versionchange` 两种情况下，替换连接的 Worker 关闭数均为 1，预期为 2；首次连接还复现了自动提交 URL 参数直到创建结束才被消费的问题。

修正：编辑器生命周期及连接世代各自持有取消信号，创建前登记关闭函数，取消后终止并等待创建中的 Worker，失效结果不得进入缓存。关闭过程等待获取租约、创建和已建立连接全部结算后再释放租约；显式断开只更新连接世代，仍支持撤销和历史恢复。数据库过期通过同步状态订阅立即取消编辑器，主数据库等待输入刷写与页面资源清理后关闭；资源清理会等待全部任务并汇总错误。

首次导航提交意图进入页面即消费；未发送的原始请求和新写的 Composer 草稿分别保留，并可从已保存输入恢复。重新进入或刷新不重放请求，不清除仍有效的页面内存凭据。

Chrome 新增四条回归定向 **4 项通过（17.4 秒）**，覆盖首次/替换连接 × 导航退出/数据库过期。断言包括 Worker 终止先于租约释放、迟到回复零模型请求、草稿内容和提交数不变、原始输入及新草稿图片保留、重新进入不自动执行，以及再次显式发送使用新 Worker 完成修改。

首次完整复验的构建、类型、335 项单元、SDK 浏览器 6 项、产品 Chrome 56 项和生产离线 2 项通过；更新保护 3 项通过、活动请求 `versionchange` 一项超时。原因是 Worker 数据库自动关闭后，取消收据写入尝试重开数据库，而升级仍等待宿主数据库关闭，宿主又等待 Worker 清理。修正 Agent Worker 的版本变化处理：保留当前连接完成取消结算，再经宿主关闭，避免重开等待。

修正后 `pnpm --filter @flash/toolbox test:upgrade`：**4 项通过（41.4 秒）**，包含活动请求取消、无自动刷新及未发送输入保留。

`pnpm typecheck && pnpm check:architecture && git diff --check` 通过（216 个实现文件，0 架构违规）。WebKit 八条生命周期回归 **8 项通过（47.9 秒）**：

```sh
pnpm --filter @flash/toolbox exec playwright test -c playwright.webkit.config.ts tests/improvements.spec.ts --grep 'forgetting a connected Key|stopping and forgetting a Key|while session creation is pending|reply from a replaced credential generation|session creation is cancelled on editor'
```

覆盖空闲连接、活动请求、等待创建回复、凭据世代替换，以及首次/替换连接期间离开编辑器或触发数据库过期。未调用付费模型，未提交代码；仍不据桌面 WebKit 和模拟窄屏声称真实手机或 WebKit 离线验收通过。

### 最终代码完整复验

上述死锁修正后，再次执行 **`pnpm check`，整体通过**：

| 检查 | 最终结果 |
| --- | --- |
| 架构 | 216 个实现文件，0 违规 |
| 全仓构建、类型 | 通过 |
| 单元 | 71 个文件，335 项通过 |
| SDK 浏览器 | 6 项通过 |
| 产品 Chrome UI | 56 项通过，含改进专项 19 项 |
| 生产离线/许可证 | 2 项通过 |
| 更新/版本变化保护 | 4 项通过（32.9 秒） |

标准流程共 **68 项浏览器检查通过**。沿用既有 opt-in 配置跳过 3 项付费模型及 1 项 WebKit 专属模式探针，不计为通过。WebKit 八条生命周期专项的 8 项结果单独统计；首次完整 WebKit 常规 30 项及临时会话 3 项结果仍属于此前阶段，未伪称本次重跑。没有付费请求、没有代码提交；真实手机/低内存与 WebKit 离线验收限制保持不变。
