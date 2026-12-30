# Flash Agent Loop SDK

pnpm monorepo 中的浏览器 / Node.js Agent Loop SDK，包含独立 Loop、持久 Session、图片消息、自动 token 压力压缩、Skills 和 MCP Client。

仓库结构及后续 Agent 开发规则见 [AGENTS.md](AGENTS.md)，本轮职责拆分与等价验证见[结构重构记录](docs/toolbox-product/17-structure-refactor.md)。`pnpm check` 会先执行架构边界检查。

## 开发

需要 Node.js 24 和 pnpm 10。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm build
```

完整验证：

```sh
pnpm check
```

`pnpm check` 构建所有包、检查类型、运行单元/集成测试，再使用已安装的 Chrome 执行浏览器测试。其他环境可以安装 Playwright Chromium，并使用：

```sh
pnpm exec playwright install chromium
PLAYWRIGHT_CHANNEL=chromium pnpm test:browser
```

真实服务测试为显式 opt-in，不在默认检查中发起付费请求。设置 `FLASH_LIVE_API_KEY`、`FLASH_LIVE_MODEL` 后可运行 `node verification/live-smoke.mjs text,tool,vision,context`；本次 `gpt-6.1-sol` 结果见[真实验证报告](docs/validation/live-2026-12-08.md)。

## 云端模式

浏览器只通过同源云端 API 使用产品，Agent Loop/模型调用/草稿与发布在云端 BFF + Worker 中运行，模型从服务端目录选择且 Key/endpoint 不下发浏览器。开发与测试说明见 [18：云端 Agent 运行方案](docs/toolbox-product/18-cloud-agent-runtime-opensandbox.md) 与 [19：云端用户系统](docs/toolbox-product/19-cloud-user-system.md)。

```sh
pnpm dev:cloud                          # 构建并启动 BFF(3200)+Worker 与 Vite(5173，同源 /api 代理)
pnpm --filter @flash/toolbox test:ui    # 默认云端 Playwright E2E（不依赖 OpenSandbox）
```

真实 OpenSandbox 闭环测试为显式 opt-in：启动本机 OpenSandbox Server 后设置 `CLOUD_E2E_OPENSANDBOX=1`、`CLOUD_OPENSANDBOX_URL`、`CLOUD_OPENSANDBOX_API_KEY`、`CLOUD_OPENSANDBOX_IMAGE`（digest 固定），再运行 `pnpm --filter @flash/toolbox exec playwright test tests/cloud-run.spec.ts`。测试会启动本地确定性模型夹具与验证 outbox；`pnpm check` 默认跳过该用例。

## 示例

示例使用确定性的测试模型，无需 API Key；Node 示例会启动真实的本地 stdio MCP server。

```sh
pnpm build
pnpm --filter @flash/node-example demo
pnpm --filter @flash/browser-example dev
```

浏览器示例地址为 `http://127.0.0.1:4173`，包含主线程会话、图片上传/恢复预览和 Dedicated Worker。Node 示例生成的文件位于 `examples/node/.flash-demo/project`。

## 包入口

| 入口 | 能力 |
| --- | --- |
| `@flash/agent-loop` | Session、契约、工具、模型 Adapter、内存 Journal |
| `@flash/agent-loop/core` | 可注入低层 `runLoop`，无需 Session、DOM 或文件系统 |
| `@flash/agent-loop/browser` | IndexedDB、虚拟文件、Worker RPC、隔离脚本运行器 |
| `@flash/agent-loop/node` | SQLite、本地项目、文件工具、进程、NodeHost |
| `@flash/agent-loop/skills` | SKILL.md、渐进加载、固定内容快照、资源与脚本接口 |
| `@flash/agent-loop/mcp` | 官方 MCP v2 HTTP Client、工具/资源/提示词适配 |
| `@flash/agent-loop/node/mcp` | stdio MCP 连接与进程清理 |
| `@flash/agent-loop/providers` | OpenAI Responses / Chat Completions / Anthropic Adapter |
| `@flash/agent-loop/images` | 跨平台图片源、图文内容与大小/MIME 校验 |
| `@flash/agent-loop/testing` | ScriptedModel、响应夹具、内存测试工厂 |
| `@flash/cloud-agent-service` | Node-only SQLite ProductStore/Draft CAS 与本地内容寻址 BlobStore adapters |

浏览器入口的生产依赖图由测试验证，不包含 Node、SQLite 或 stdio。Node 使用内置 `node:sqlite`，无需安装 SQLite native addon。

## 最小使用

```ts
import { createSession } from '@flash/agent-loop';
import { createScriptedModel, textResponse } from '@flash/agent-loop/testing';

const session = await createSession({
  model: createScriptedModel([textResponse('Hello')]),
  modelId: 'scripted'
});

try {
  const run = await session.start({ text: 'Say hello', clientRequestId: 'hello-1' });
  const result = await run.result;
  console.log(result, session.snapshot().messages);
} finally {
  await session.close();
}
```

接入真实模型时替换 `model`：

```ts
import { OpenAIChatProvider } from '@flash/agent-loop/providers';

const model = new OpenAIChatProvider({
  apiKey: async () => credentialResolver(),
  baseUrl: 'https://your-provider.example/v1'
});
```

产品默认使用 Responses API，可从同一入口导入 `OpenAIResponsesProvider` 并用 `new OpenAIResponsesProvider({apiKey:()=>key, baseUrl})` 创建。它发送 `/responses`、`store:false` 和 `max_output_tokens`，支持图文、函数调用/结果、流式事件、用量及加密 reasoning 回放。`OpenAIChatProvider` 和 `AnthropicProvider` 分别实现当前支持的 Chat Completions 和 Anthropic 协议。应用尚未上线，只维护当前 API 和存储格式，不提供历史兼容入口或数据迁移。

Node 可从宿主环境取 Key；浏览器需要允许 CORS 的服务或模型代理。Key 不应进入项目文件、模型工具参数或 Journal。

## 图片消息

选择支持视觉的模型，可以发送文字与图片，也可以只发送图片：

```ts
import { imageFromUrl, imageFromBase64 } from '@flash/agent-loop/images';

await session.start({
  text: '解释这张图，并据此创建小工具。',
  images: [imageFromUrl('https://your-cdn.example/screenshot.png')]
});

await session.start({
  content: [
    { type: 'text', text: '比较下面两张图：' },
    imageFromBase64(firstPngBase64, 'image/png'),
    { type: 'text', text: '第二张：' },
    imageFromBase64(secondPngBase64, 'image/png')
  ]
});
```

浏览器文件和 Node 本地文件分别使用：

```ts
// 浏览器：File 也是 Blob；内容转换为可持久化的图片块。
import { imageFromBlob } from '@flash/agent-loop/images';
const image = await imageFromBlob(selectedFile);
await session.start({ images: [image] });
```

```ts
// Node：根据文件签名推断 MIME，并限制读取大小。
import { imageFromFile } from '@flash/agent-loop/node';
await session.start({ text: '检查截图', images: [await imageFromFile('/work/project/screenshot.png')] });
```

支持 PNG、JPEG、GIF、WebP。还提供 `imageFromBytes` 和 `imageFromDataUrl`。URL 来源仅接受无内嵌凭据的 HTTPS；SDK 不下载这些 URL，恢复后引用是否仍可用取决于远端。需要固定内容时使用 Base64/文件转换。

每张内联图片最多 4 MiB；每消息最多 10 张、合计 8 MiB；请求最多 20 张、已知解码字节合计 16 MiB。MIME 会与文件签名核对。模型/供应商自身仍可能有更严格限制。

消息内容支持文本字符串和图文数组。读取混合内容时使用 `messageText(content)` / `messageImages(content)`。工具可返回 `{ outcome, content, images }`；Node 默认提供受项目路径限制的 `read_image`，MCP 图片/图片资源/prompt 图片会转换为原生视觉内容。

## 自动上下文压缩

提供实际模型窗口后，每个主请求前自动检查 token 压力：

```ts
const session = await host.createSession({
  model: new OpenAIChatProvider({
    apiKey: async () => credentialResolver(),
    contextWindowTokens: 128_000 // 示例值：必须按实际模型配置
  }),
  modelId: 'your-vision-model',
  context: {
    triggerRatio: 0.85,
    targetRatio: 0.60,
    keepRecentGroups: 4,
    summaryMaxOutputTokens: 1024
  },
  limits: { maxAuxiliaryCalls: 2, maxTotalAttempts: 24 }
});
```

也可在 `context.contextWindowTokens` 提供窗口。估算包含系统提示、Skills、MCP Schema、历史、工具结果和图片；默认启发式可用 `context.estimateTokens(request)` 替换为模型专用 tokenizer。图片不按 Base64 字符数计 token，最近实际 `contextTokens` 会向上校正估算。

自动摘要保护当前 Run 的目标、Steering 和最近完整工具组；图片历史通过原生视觉块送摘要。摘要计入 Run 的费用、总 Attempt 和辅助请求上限，原日志保留。无法安全缩减时返回 `context_limit`。

未配置窗口时不猜测窗口；显式启用但缺少窗口会报错。`context: false` 关闭自动摘要，已知窗口的硬预算仍执行。空闲时可调用 `session.compact()` 手动压缩。

## 权限与生命周期

- 默认允许 read 工具，write/external 工具需 `authorize` 回调或 `authorize: 'ask'`。
- `session.respond(id, answer)` 回答授权/表单；`session.whenInteraction()` 可等待请求出现。
- `session.steer()` 在下一 Step 接纳补充要求，`enqueue()` 创建后续 Run。
- `run.cancel()` 请求取消，`run.result` 等待该 Run 的结算。
- 用户取消后，排队输入保留并暂停，调用 `resumeQueue()` 恢复。
- UI 停止消费 `run.events` 不会取消任务。事件队列有界，慢消费者需要重取 snapshot。
- `session.close()` 幂等；共享 Host 的数据库在 `host.close()` 释放。
- `session.compact({ keepRecentGroups: 4 })` 在 idle 时生成并持久化摘要；摘要请求单独记账。

设置 `limits.maxCostUsd` 时必须提供 `estimateCost(usage)`；返回每次请求的估算美元费用。无法确定费用时返回 `undefined`，SDK 会停止后续派发并报告 `budget_unverifiable`。在途模型请求仍可能超出软预算。

设置有限的 `limits.maxTotalTokens` 可限制 Run 的累计 input/output token 用量；SDK 会基于输入估算限制每次请求的输出额度，并累计主请求及压缩等辅助请求。用量缺失或不完整时会停止后续请求并报告 `budget_unverifiable`。默认 `Number.MAX_SAFE_INTEGER` 表示不启用该累计限制。

工具结果未知时，Loop 返回 `recovery_required`。宿主核查实际副作用后可以调用 `session.reconcile()`；SDK 不自动重放该操作。

## Skills 与 MCP

Skills 支持内存、Node 目录和浏览器 IndexedDB 导入包。先向模型提供索引，`load_skill` 后固定正文与包内文件；后续修改来源不会改变当前快照。

浏览器脚本需导出 `run(args, ctx)` 或 default 函数，是不带 imports 的独立 JS 模块。脚本在 opaque-origin iframe 内的独立 Worker 执行，不能访问平台数据库，网络受该运行器 CSP 限制；代码编译与执行不发生在持有 Agent 凭据的 Worker。

Node 技能脚本使用明确配置的 `trusted-host` 进程执行模式。它提供进程管理，**不提供 OS 安全沙箱**。Shell 默认不注册。

MCP 使用官方 Client 2.4.0，支持 HTTP、Node stdio、tools、resources/templates、prompts、progress、form elicitation 和显式 Node roots。可注入 token / 官方 OAuth provider；交互式 OAuth UI 与凭据保管由宿主实现。sampling 默认不声明。

当前协议回归覆盖官方 Client 的 2025 兼容握手；2026-era 的发现/输入续接能力不在本轮测试覆盖内。MCP 调用不因断线自动重发，目录变化后的旧绑定被拒绝。

## 当前边界

- 完整 Artifact/二进制资源层、公开技能市场和多 Agent 尚未交付；本轮图片内联持久化，不等同完整 Artifact 去重/回收。
- Skills 当前为文本包导入，单包上限 2 MiB；浏览器不执行 Node API、Shell 或 Python。
- Node 多文件写入不具备跨文件事务；部分结果与未知结果必须核查。
- Node 进程行为已在当前 macOS 环境验证；Windows/Linux 的完整行为需各平台 CI。
- Provider 协议有离线回归，并已在指定网关真实验证 `gpt-6.1-sol` 和 Doubao 路由；其他供应商/路由仍需单独兼容性验证。

## 文档与实施记录

- [技术方案索引](docs/agent-loop-sdk/README.md)
- [实际实施与验证](IMPLEMENTATION.md)
- [原 SDK 评审](AGENT_SDK_REVIEW.md)

功能模块均先写测试、确认失败，再实现、检查并独立提交；Git 历史保留了这些模块边界。
