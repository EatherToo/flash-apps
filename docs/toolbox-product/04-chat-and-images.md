# 04 · 聊天、输入与图片

## 1. 统一 Composer

创建和编辑共用一个 Composer，只替换提交语义、提示文字与默认高度：

实现采用 `@assistant-ui/react` 的 Composer/Thread/Message primitives，连接 `useExternalStoreRuntime`；只编写产品外部状态与附件 adapter，不自研一整套聊天 UI runtime。创建页的 adapter 负责建立项目后提交，编辑页 adapter 负责已有项目的 RunService，两者共享外观和附件服务。

```ts
interface ComposerValue {
  text: string;
  attachments: AttachmentRef[];
  modelRef: { providerId: string; modelId: string };
}

type ComposerPhase =
  | 'idle' | 'preparing_images' | 'persisting'
  | 'submitting' | 'queued' | 'running' | 'stopping' | 'failed';
```

组件分为附件预览、文本区、底部工具栏；不再使用负 margin 或绝对定位把附件和按钮压到文本上。删除按钮放缩略图内，点击查看原图；发送按钮与模型选择同一水平线。

模型选择调用 [05](05-models-and-providers.md) 的模型目录；本模块不硬编码 Provider 名单。不包含推理强度，也不保留原型的“完全访问”标签。

## 2. 输入草稿与发送

输入草稿以 `projectId` 或创建表单 ID 为键防抖保存。它不同于代码 Draft。

发送步骤：

1. 结束 IME composition，校验文字或至少一张就绪图片。
2. 校验选中模型及附件能力，冻结本次模型配置与附件引用。
3. 生成稳定 `clientRequestId`；产品事务保存 submission 和附件引用。
4. 经 RunService 交给 SDK。只有接纳成功后清空输入框；失败保持输入并显示重试。
5. 将本地待发送消息与 SDK 已接纳消息按 clientRequestId 合并，不重复显示两条。

连续点击发送、刷新后重试使用同一输入 ID；用户明确修改内容后生成新 ID。相同 ID 但内容不同必须冲突，不能把幂等键当覆盖写。

运行中允许编辑输入，点击发送进入显式队列；首版最多 3 条待处理输入。停止暂停队列，用户点击继续才恢复，避免刷新自动产生费用。SDK 的 steer 能力暂不直接暴露为默认发送行为。

这里的队列只有 SDK inbox 一个事实源。assistant-ui 的 queue adapter 投影/操作该 inbox，不启用另一份自动排队 helper 让同一输入被两个调度器发送。onNew 的乐观显示与 SDK 用户消息按 clientRequestId 对账，不能照搬库示例同时向两份消息数组 append。

## 3. 图片采集与校验

选择文件和粘贴走同一个 `AttachmentService.ingest(files)`：

- 通过 assistant-ui attachment adapter 的 `add/send/remove` 复用附件交互。`add` 准备并保存本地 Blob，`send` 固定引用并转换为 SDK 内容，`remove` 取消处理/解除引用；不采用示例远程上传接口。
- 原始附件的格式提示使用 `file-type/fileTypeFromBlob`；实际允许格式、可解码性、像素预算和处理后 SDK 图片校验仍由产品策略执行。签名识别不是安全保证。
- 可选缩放使用 `pica`，不手写重采样/编码器。优先采用固定同源 worker 资源，实际入口按锁定版本文档；不允许库默认拉取 CDN。

- 粘贴只处理 `ClipboardEvent.clipboardData.items` 中的图片文件，不申请全局剪贴板读取权限。
- 纯图片粘贴阻止浏览器默认插入；带文字和图片时保留正常文本粘贴，同时收集图片。
- 不读取剪贴板 HTML 中任意远程 `<img src>`，避免隐式网络请求。
- 接受 PNG、JPEG、WebP、GIF；核验文件签名、MIME 和可解码性。SVG、HEIC 等未支持格式给出转换建议，不以 `image/*` 的文件选择器声明替代实际校验。
- 检查宽高和总像素，例如单图不超过 32MP；防止小压缩包解码后占用异常内存。
- 原始文件总量初始上限 20MiB/张，超过直接拒绝；发送前可选压缩并明确提示。实际发送限制必须满足 SDK 和 Provider 两者。

现有 SDK 的默认上限：

| 级别 | 上限 |
| --- | --- |
| 单张内联图 | 4MiB |
| 单条消息 | 最多 10 张、已知解码字节合计 8MiB |
| 单模型请求 | 最多 20 张、已知解码字节合计 16MiB |

Base64 后字节不是原始文件字节。统一使用 SDK 的校验结果，不用 UI 自己算一套“差不多”的限制。历史累计超限由上下文策略处理，不偷偷删除当前输入的图片。

Blob 原图和发送图分别保存，显示压缩是否发生；JPEG/WebP 压缩默认去除 EXIF，原图若保留应明确占用本地空间。GIF 不静默转成首帧，动画不受支持时由用户选择转换。

pica 负责缩放和编码辅助，不承诺压到指定字节数或自动保证所有元数据处理。方向由浏览器解码能力与样例验证保证；最终大小、MIME、EXIF 去除结果仍要验证。处理后超限就提示调整，不自己实现反复二分压缩算法。GIF 绕过静态图处理路径。

## 4. 附件生命周期

```text
selected → validating → processing → stored → ready
                  ↘ failed
ready → attached_to_submission → committed_to_session
ready → removed → delayed_gc
```

- 预览用 Blob Object URL，组件释放时 revoke；不能把完整 Base64 长期放 React state。
- FileReader/解码在组件切换后完成不能把图片追加到另一项目。异步任务带 composerId 与 generationToken，提交前校验。
- 连续粘贴合并最新附件列表；删除后晚到的处理结果不能让图片重新出现。
- 发送附件为固定快照，后续输入区的删除不改变已发送内容。
- SDK `imageFromBlob` 创建可持久图片内容；暂时会与产品附件库有数据重复，首版接受这个空间成本并计入配额，不擅改 SDK Journal 为不可恢复的 Object URL。
- 删除与引用计数按照 [02](02-domain-and-storage.md) 处理。

## 5. 聊天显示与运行状态

- 用户图片位于右对齐灰色文字气泡上方，图片单独成块。
- Assistant 不显示大头像；正文、列表、代码片段可阅读，但不提供应用源代码页。
- Markdown 使用 `@assistant-ui/react-markdown` 的 primitive、`remark-gfm` 和显式 `rehype-sanitize` 策略，禁用原始 HTML，不启用 `rehype-raw`；链接白名单协议，外链 `noopener`。远程 Markdown 图片默认不自动加载，用户附件仅用已知本地 Blob 引用；不能因为库默认支持 img 就自动联网。
- 工具步骤折叠显示“正在检查应用”“正在更新布局”等事实。错误详情可复制，不显示密钥、完整请求头或任意工具原始 HTML。
- 用户后续修订为 Codex 式执行时间线：按持久事件顺序穿插用户需求、公开思考摘要、助手说明、工具执行、文件修改和运行结算，不再只把工具名称汇总到聊天底部。参数/结果可以折叠查看并按凭据字段脱敏，原始 HTML 只作文本，不执行。
- Responses 请求启用 `reasoning.summary=auto`；仅展示服务实际返回的公开 summary，实时流与持久结果分开标记。加密 reasoning 只用于 SDK 原生回放，不解密或放进显示模型；服务未返回摘要时不编造“思考过程”。
- 文件编辑新增只读差异视图（不是可编辑代码页）：写入事务同时保存 before/after Blob 引用到操作记录，用户展开后校验 hash 并通过 `diff` 库生成有界逐行差异。GC 保护操作引用的历史内容；旧记录或导入备份没有操作证据时明确显示无法核查，不用当前文件猜测历史。
- 工具参数流尚未完成时显示“正在接收参数”，可查看路径和提案；直到 SDK 持久 started/settled 事件才切换执行状态。未结算效果仍显示中断/未知，不会因模型发出写入提案就标为已修改。已完成运行可展开查看模型、请求次数、已知 token 和用量不完整状态，不显示未核实费用为 0。
- 用时从 Run 的真实持久时间计算；运行未完成不显示“已完成”。取消后区分“已停止，草稿保留”和“清理未完成”。
- 流式 delta 可临时显示；刷新后按 Journal 重建已提交消息，未提交尾部不能假装完整回复。
- 滚动锚定、可见范围和 LoadEarlier 先用 assistant-ui 已有行为，不重新实现 scrollTop 追踪、自动滚动和分页锚定引擎。根据持久 messageId 做映射，保留原始工具结果与 UI 显示合并之间的关系。
- 复制仅复制该条回复；重试是明确的新 Run，沿用原用户意图而不重复插入用户消息。

## 6. 取消和故障

图片处理中取消只取消未提交附件任务；停止 Agent 调用 `run.cancel()`，等待最终结果与清理状态。取消不等于撤销已经提交的文件修改，恢复入口由草稿模块提供。

模型切换发生在空闲或排队输入配置中；不能把运行中的请求从 A 模型偷偷换成 B。刷新、切换路由不自动重新请求模型。

验收：图片-only、文字-only、混合粘贴、多次粘贴、失效图片、超限、选择非视觉模型、读取失败、取消、重复发送、离开页面后处理完成、普通文本粘贴不被拦截、IME 回车不误发。
