# 03 · 应用墙、路由与跨标签页

## 1. URL 是页面身份

使用 `react-router` Data Mode 的 `createBrowserRouter/RouterProvider`，复用嵌套路由、loader/action 与错误边界，不再用单个 Zustand `selectedTool` 或手动 History API 决定全部页面。不引入 Router Framework Mode 的服务端/SSR 模板。

| 路由 | 页面 | 读到的内容 |
| --- | --- | --- |
| `/` | 应用墙 | 项目元数据与状态 |
| `/new` | 新建 | 未提交的创建输入 |
| `/projects/:projectId/edit` | 聊天编辑 | 当前草稿、会话、发布记录 |
| `/apps/:projectId` | 独立使用页 | 打开时解析并固定的当前 Release |
| `/apps/:projectId/releases/:releaseId` | 固定历史发布 | 该 Release 的不可变产物 |

编辑页的预览/发布版本标签通过 `?panel=preview|releases` 表示；侧栏状态与输入内容不进入 URL。`?app=...&edit=1` 不再作为产品入口或兼容跳转；开发原型必须显式指定 `?prototype=1`。

托管配置需把平台路由回退到平台 index.html，运行域自身有独立配置。刷新、复制链接、浏览器前进后退都必须可用。

## 2. 应用墙查询与卡片

`ProjectService.list({ query, state, cursor, limit })` 查询元数据，页面用 Dexie `useLiveQuery` 观察这个薄查询，不在 Zustand 手工维护卡片数据库副本。返回：

```ts
interface ProjectCard {
  id: string;
  name: string;
  description: string;
  icon: { name: string; colorToken: string };
  status: 'draft' | 'published' | 'published_with_draft';
  releaseNumber?: number;
  lastOpenedAt?: number;
  updatedAt: number;
}
```

- 中文名称做 Unicode 规范化，英文大小写不敏感；不要把未转义输入当正则执行。
- 默认按最近打开排序，未打开项目按更新时间；排序键相同时以 ID 保持稳定。
- 先实现有界分页，约 100–200 个项目以上再启用虚拟列表；不因固定原型只有 12 张就一次读取全部文件。
- 查询期间保留现有列表并给轻量加载反馈，空搜索结果与空库分开。
- 草稿卡片链接到编辑页；已发布卡片是 `target="_blank" rel="noopener noreferrer"` 标准链接，新标签页不依赖 `window.opener`。
- 最近使用时间在独立页成功加载 Artifact 后更新。点击链接但打开失败不记为成功使用。
- “重命名”仅改元数据。删除进入回收站，默认不永久擦除。
- “我的应用”标题区在搜索框旁提供“导入应用”快捷入口，复用当前应用包校验与导入用例。导入成功后切回全部应用并清空搜索以展示新草稿，不自动运行、发布或发起模型请求；错误显示在应用列表上方，可重新选择文件。

## 3. 独立使用页与更新

打开 `/apps/:id` 时：

1. Repository 读取 Project 与 currentReleaseId。
2. 读取 Release 和 Artifact，验证引用完整。
3. 将本次 `releaseId` 固定到页面实例；后续数据库发布变更不会替换正在运行的代码。
4. 按运行协议创建隔离 iframe，绑定这一版本和这一实例。
5. 加载完成后更新 lastOpenedAt。

新版本发布后旧标签页保留旧运行实例，平台栏可提示“有新版本，重新打开”。点击更新前处理运行中操作和未提交数据；不自动刷新正在输入的应用。

从历史发布点击“继续改进”时携带 `fromRelease=...` 意图，但**先确认载入草稿**，不得仅打开历史 URL 就覆盖已有草稿。正常当前应用的“继续改进”优先恢复已有草稿，而不是每次从发布重建。

本地链接不能跨设备分享。复制链接的说明应明确“仅当前浏览器的数据可用”，不出现“公开访问”权限菜单。

## 4. AppShell 和布局偏好

`AppShell` 只用于应用墙、创建、编辑；独立页采用单独 layout。

- 侧栏按钮位于顶部右边界，收起后显示图标轨道；图标始终有 aria-label 与 tooltip。
- 侧栏折叠与聊天宽度按用户设备保存于 UI preferences；聊天折叠不能触发销毁或取消 Run。
- ResizeObserver 计算有效宽度，不反复写同一个尺寸造成观察循环。
- separator 支持指针捕获、方向键、Home/End，设置 `aria-valuemin/max/now`。
- 上述拖宽/折叠行为直接由 `react-resizable-panels` 的 `Group/Panel/Separator` 与 imperative panel API 提供；不保留原型的手写 pointer handler、尺寸算法和 ARIA 更新循环。偏好通过库的布局变化回调持久化，在当前锁定版本上验证键盘行为。
- viewport 太小时改为对话/预览单栏；键盘焦点不能留在被隐藏的面板中。
- 编辑操作在面包屑同一行右侧；窄屏对次要操作做溢出菜单。

## 5. 编辑所有权

同一项目首版只有一个可写编辑器。独立使用页可有多个，且不持有编辑锁。

建议锁：

```text
flash:project-edit:<projectId>   产品编辑器所有权
flash-agent:<db>:<sessionId>     SDK 已实现的会话所有权
flash:appdata:<namespace>       需要串行的数据操作
```

先拿产品编辑锁，再打开 Session。产品库另存递增 writerEpoch；每次 Workspace 写入、发布事务均验证 epoch，不只相信 UI 上显示的锁状态。

- 第二个编辑页立即进入只读，允许看预览和发布记录，禁止发送、恢复草稿与发布。
- 不提供会制造双写的“强行解锁”。提供“重新尝试接管”，只有原 Web Lock 释放后才能成功。
- 关闭编辑页显式关闭 Session 并释放锁；崩溃由浏览器释放 Web Lock，下个编辑器增加 epoch。
- 产品表跨标签页更新由 Dexie liveQuery 观察，无需逐表 BroadcastChannel 再广播。BroadcastChannel 仅发编辑所有权提示、运行实例新版本提示等领域通知，接收端重新读数据库；不广播正文、凭据、Data URL 或全量应用数据。
- 通知丢失通过页面重新可见、路由进入时重新查询修正。BroadcastChannel 不是锁。

## 6. 失败与验收

必须覆盖：直接刷新编辑 URL；新标签页打开后关闭原应用墙；无当前发布；被删除项目；Blob 缺失；跨设备打开本地链接；两个编辑器竞争；旧使用页在新发布后继续使用原版本。

拟新增代码：`app/router.tsx`、`app/loaders.ts`、`features/library/*`、`features/runner/StandalonePage.tsx`、`services/editor-ownership.ts`。
