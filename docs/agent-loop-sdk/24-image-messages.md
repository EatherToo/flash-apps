# 24：图片消息、原生视觉映射与压缩集成

## 1. 已实现范围

本轮支持 Browser / Node 的图片输入、工具图片结果和多模态历史：

- HTTPS 图片引用。
- Base64、Data URL、Uint8Array、Blob/File 转为固定图片内容。
- Node `imageFromFile` 和项目内 `read_image`。
- 文字/图片有序混排、纯图片、Steering 和排队输入。
- Memory / SQLite / IndexedDB / Worker RPC。
- OpenAI-compatible / Anthropic-compatible 原生视觉请求。
- MCP 图片结果、图片 Blob 资源与 prompt 图片材料。
- 自动/手动摘要对图片使用视觉块。

不需要将图片编码为提示词中的一段文字。

## 2. 规范类型

```ts
type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

interface ImagePart {
  type: "image";
  source:
    | { type: "base64"; mediaType: ImageMediaType; data: string }
    | { type: "url"; url: string };
  detail?: "auto" | "low" | "high";
  alt?: string;
}

type MessagePart = { type: "text"; text: string } | ImagePart;
type MessageContent = string | readonly MessagePart[];
```

UserInput 支持两种互斥形态：

```ts
{ text: string; images?: readonly ImagePart[]; clientRequestId?: string }
{ content: readonly MessagePart[]; clientRequestId?: string }
```

纯图片可使用 `{ images: [...] }`。`content` 不能与 `text` / `images` 同时指定，避免顺序歧义。文本与图文数组均为当前 API 的输入形式。

`ToolResult.content` 继续是文本，增加 `images?: readonly ImagePart[]`。Core 提交模型工具消息时合并为 text/image parts。

## 3. Helpers 与入口

共享 `@flash/agent-loop/images`：

```text
imageFromUrl
imageFromBase64
imageFromDataUrl
imageFromBytes
imageFromBlob
normalizeMessageContent
normalizeUserInput
messageText
messageImages
```

Node 专属 `@flash/agent-loop/node`：

```text
imageFromFile
```

File/Blob/Buffer 不能直接落入 JSON 消息。先转换为普通对象；Node Buffer 是 Uint8Array，可使用 imageFromBytes。

## 4. 校验与上限

| 项目 | 上限/规则 |
| --- | --- |
| 单图解码字节 | 4 MiB |
| 每消息 | 10 张，已知字节合计 8 MiB |
| 每请求 | 20 张，已知字节合计 16 MiB |
| Message JSON | 12 MiB |
| 结构化消息/RPC/Journal command | 32 MiB |
| 文本 | 仍单独限制 1 MiB |
| MIME | PNG/JPEG/GIF/WebP |
| URL | HTTPS、无内嵌用户名/密码、不接受瞬时 blob/file/javascript URL |

Base64 必须规范且与声明 MIME 的文件签名匹配；不把 SVG/HTML 当作图像。校验签名不替代完整图片解码与 Provider 的尺寸/格式限制。

URL 不被 SDK 隐式下载，因此其真实字节数、MIME、可访问性由远端/Provider 决定；本地仍限制 URL 长度和数量。签名 URL 到期后不能保证原图可重取。

## 5. Provider 映射

OpenAI user：

```json
{
  "type": "image_url",
  "image_url": {
    "url": "data:image/png;base64,...",
    "detail": "high"
  }
}
```

Anthropic user：

```json
{
  "type": "image",
  "source": {
    "type": "base64",
    "media_type": "image/png",
    "data": "..."
  }
}
```

HTTPS 对应两端的 URL image source。detail 是 OpenAI hint；Anthropic 不发送这个无对应字段。alt 用于宿主元信息，不作为高权限指令。

system/assistant 角色不接受图片；user/tool 角色可以携带。Adapter 可设置 supportsImages=false，在取 Key/发 HTTP 前拒绝视觉输入。SDK 不根据未知模型名猜测视觉能力，调用方需选择合适模型。

## 6. 工具图片

Anthropic：图片位于 `tool_result.content`。

OpenAI Chat：tool role 保留文本结果，整批相邻 tool results 之后补一个 user 视觉材料消息。不能在两个结果之间插入 user 图片块而破坏调用配对。

MCP：

- image block 的 data/mimeType 转为 ImagePart。
- blob 图片资源转为 ImagePart。
- prompt 图片是低信任材料，不冒充系统或已执行工具历史。
- resource_link 不会被自动下载成图片。
- 无效图片结果按执行后的结果校验失败处理，不据此自动重放工具副作用。

## 7. 持久与恢复

Base64 数据随已提交消息保存，可跨刷新和宿主恢复。URL 只保存引用。没有保存 transient Blob URL 或浏览器 File 实例。

图片消息使用与文本相同的 Journal 序列、幂等命令和 writer fencing。大图不能被旧的 1 MiB RPC/日志上限误拒绝。

本轮采用有界内联存储；不宣称具备完整 Artifact 内容寻址、去重和垃圾回收。原始事件与请求快照可能重复包含图片。

## 8. Token 压缩

见 [自动压缩方案](23-auto-context.md)：

- 图片使用独立 imageTokens 或模型专用 estimator，Base64 不按普通文本估算。
- 受保护的当前目标/Steering 图片原样保留。
- 被摘要的旧图片通过原生视觉块进入摘要请求。
- 原始日志保留；被摘要图片会移出活动上下文，后续需要再次查看可重新附加或由宿主取回原消息。
- 摘要 usage 与价格进入 Run 总账本。

## 9. 验证

单元/集成覆盖输入校验、两类 Provider 的 wire payload、图片-only、混排顺序、大图、队列、原图持久回放、MCP/Node 图片输出、图片摘要。

真实 Chrome 覆盖上传、解码预览、刷新、Dedicated Worker，以及自动摘要时的原生 OpenAI 图像请求。测试使用离线模型/HTTP 夹具，不等于所有真实模型都已验证视觉能力。
