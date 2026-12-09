# 07 · 草稿工作区、检查点与预览

## 1. 工作区不是代码编辑器

产品内部保存文件，但用户只看对话、预览和发布记录。文件搜索、精确编辑和依赖校验由 Agent 工具完成；错误报告转换为人类可读诊断，不要求用户打开源码修复。

首版每个 Project 只有一个活动 Draft，多个对话 Run 顺序修改它。分支、多草稿并行合并和手动代码编辑不进入首版。

## 2. 工作区提交

`ProductWorkspace.applyChanges` 是对 Dexie 事务的产品适配，不自研文件数据库、事务队列或通用 VFS。文本/二进制通过现有表和不可变 Blob 引用组织；暴露给 SDK 的仍是它已有的 Workspace 接口：

1. 校验路径、文件类型、数量和大小；预计算文本 hash 和变更后的 canonical 文件集合 hash。
2. 验证 writerEpoch、expectedRevision，查询 operationId 是否已有收据。
3. 在同一事务更新文件、Draft revision/contentHash、操作收据。
4. 提交成功才发出 `draft.changed` 失效通知；自动保存状态由事务完成结果驱动。

同一 operationId 重试必须返回原收据；同 ID 不同内容拒绝。禁止写入已经发布 Artifact 对应的 Blob 内容，所有 Blob 是内容寻址不可变对象。

文件删除在首版若需要，新增明确产品 Workspace 操作和工具，不把空字符串当删除。SDK 当前通用 ChangeCommand 只有写文件，不能假设它已提供删除。

## 3. 草稿状态

状态按三个维度表达，不用一个 `dirty: boolean` 包办：

| 维度 | 值 | 用途 |
| --- | --- | --- |
| 保存 | saving / committed / failed | 数据是否落盘 |
| 生成 | idle / running / stopping / interrupted / needs_recovery | Agent 执行与恢复 |
| 预览 | none / preparing / ready / failed / stale | 当前预览对应什么内容 |

“有未发布改动”从产物内容 hash 比较派生。修改又回到相同内容时不再显示脏状态；仅修改应用墙名称不强制新建 Release。

输入框文字的自动保存独立于工作区文件；顶栏可用“草稿已保存 / 正在保存 / 保存失败”表达，不能把输入已持久化误认为 Agent 生成文件已提交。

## 4. 内部检查点

建议至少保存：

- 每个 Run 开始前的草稿检查点。
- 用户载入历史发布前的检查点。
- 发布对应的源检查点，随 Release 永久引用。
- 正常生成结束后的最近可用检查点。

检查点存文件 Blob 引用和 Manifest 快照，避免复制全部文件。初始保留最近 20 个未被发布引用的检查点，受总配额限制；被 Release、导出或活跃恢复引用的检查点不按数量清理。

“恢复到本轮修改前”先停止运行、等待写入稳定，再把检查点复制到活动 Draft，增加 revision/contextEpoch。它不会改变当前发布指针，也不会产生 V 编号。

恢复需提示会替换当前草稿；已发送的历史对话保留，但新 Session 绑定新的 contextEpoch，见 [06](06-agent-integration.md)。

## 5. 产物准备

第一版明确限制生成格式：

```text
app.manifest.json
index.html
main.js
style.css
assets/...
```

- 生成应用使用原生 DOM/CSS/JS；平台继续用 React。
- JS 允许项目内有界 ESM 引用、固定 `@flash/runtime` 和 [审核库目录](14-generated-app-libraries.md) alias；不允许任意 npm、远程 import、安装包和任意 URL。
- 首版不支持 TS/JSX，也不承诺为应用安装 React。Agent 提示中明确这些约束。
- esbuild-wasm 在受信 Artifact Worker 中做本地模块打包，不执行生成代码；所有 import 走产品 VFS 插件，只从快照或审核依赖锁读取。Worker 内调用 `initialize({ worker: false, wasmURL })`，避免又生成一套编译 Worker；WASM 与 JS 版本一致、同源托管，平台 CSP 单独验证 WASM 编译要求。
- HTML 使用 `parse5` AST 提取模板；不允许外部 script、任意 base、inline script 和 inline event handler。通过 main.js 注册事件。
- CSS 使用 `css-tree` 解析声明、URL 和 `@import`，HTML 资源从 parse5 AST 获取，使用固定资源映射；拒绝远程 URL，不用正则抽取，也不只检查 JS import。
- 审核库版本/hash 固定到 Draft/Artifact 依赖锁，不由生成应用动态拉 CDN；新启用 import 由产品 resolver 选择审核条目并提交锁变化，Agent 不能写锁文件。已有 alias 继续使用原锁定版本，目录升级不静默改变当前草稿。

这修订了早期“完全没有运行时构建步骤”的假设：这里的步骤只是本地有界产物准备，既不安装依赖，也不运行用户构建脚本。

Artifact Worker 的新受信 RPC 采用 Comlink，VFS plugin 是有限的 onResolve/onLoad 适配。构建取消优先使用 esbuild context 的 cancel/dispose，仍按 requestId 丢弃迟到结果；取消失败或任务超时才销毁并重建 Worker。不再实现另一套 bundler、模块 loader 或透明 RPC 框架。

## 6. 预览调度

```ts
interface PreviewRequest {
  projectId: string;
  draftRevision: string;
  sourceHash: string;
  requestId: string;
}
interface PreviewProjection {
  status: 'preparing' | 'ready' | 'failed' | 'stale';
  sourceHash: string;
  artifactId?: string;
  instanceId?: string;
}
```

- 文件变更合并约 300ms 后准备预览；同一个 sourceHash 复用已有 Artifact。
- 新请求取消旧准备任务；即使取消不及时，也按 requestId/sourceHash 丢弃过期结果。
- 预览内容来自完整原子文件快照，不读可变文件的一半。
- 新预览尚未就绪时保留旧可用实例，标识“正在更新”；失败时旧实例必须显示“不是最新草稿”。
- 不在每个文本 token 到来时刷新，不因为折叠聊天、切 Tab 或布局改变重建 iframe。
- 用户手动“重新加载预览”才清空运行态；避免编辑输入时自动刷新丢失应用表单。

## 7. 预览数据与校验

预览使用独立数据命名空间，与已发布应用数据不相通。原型中的样例数据正式实现后可作为内置演示输入，不得自动把用户真实账本传给模型。

校验按层次报告：

1. 格式：Manifest、入口、路径、大小、资源引用。
2. 语法：本地打包、HTML/CSS 解析。
3. 加载：运行壳握手、入口加载、初始化异常。
4. 操作：用户或产品提供的确定性测试动作。

“加载通过”不等于“业务正确”。首版不做任意应用的自动视觉验收；发布确认保留用户体验确认，不显示虚假的“全部功能测试通过”。

重算应用数据 Schema 的风险在 [10](10-app-data-and-capabilities.md) 处理，发布阻断规则见 [09](09-publishing-and-versions.md)。

## 8. 验收

场景：连续写多个文件仅呈现完整快照；旧预览比新预览晚返回；语法错误不破坏最后可用草稿；草稿保存失败阻止发布；恢复检查点不创建发布；切换布局不清空预览数据。
