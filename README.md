# Flash Agent Loop SDK

pnpm monorepo 中的浏览器 / Node.js Agent Loop SDK。首轮实现包含可独立嵌入的 Loop、持久 Session、Skills 和 MCP Client。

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

## 示例

示例使用确定性的测试模型，无需 API Key；Node 示例会启动真实的本地 stdio MCP server。

```sh
pnpm build
pnpm --filter @flash/node-example demo
pnpm --filter @flash/browser-example dev
```

浏览器示例地址为 `http://127.0.0.1:4173`，包含主线程会话、刷新恢复和 Dedicated Worker。Node 示例生成的文件位于 `examples/node/.flash-demo/project`。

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
| `@flash/agent-loop/providers` | OpenAI-compatible / Anthropic-compatible Adapter |
| `@flash/agent-loop/testing` | ScriptedModel、响应夹具、内存测试工厂 |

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
import { createOpenAIAdapter } from '@flash/agent-loop/providers';

const model = createOpenAIAdapter({
  apiKey: async () => credentialResolver(),
  baseUrl: 'https://your-provider.example/v1'
});
```

Node 可从宿主环境取 Key；浏览器需要允许 CORS 的服务或模型代理。Key 不应进入项目文件、模型工具参数或 Journal。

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

工具结果未知时，Loop 返回 `recovery_required`。宿主核查实际副作用后可以调用 `session.reconcile()`；SDK 不自动重放该操作。

## Skills 与 MCP

Skills 支持内存、Node 目录和浏览器 IndexedDB 导入包。先向模型提供索引，`load_skill` 后固定正文与包内文件；后续修改来源不会改变当前快照。

浏览器脚本需导出 `run(args, ctx)` 或 default 函数，是不带 imports 的独立 JS 模块。脚本在 opaque-origin iframe 内的独立 Worker 执行，不能访问平台数据库，网络受该运行器 CSP 限制；代码编译与执行不发生在持有 Agent 凭据的 Worker。

Node 技能脚本使用明确配置的 `trusted-host` 进程执行模式。它提供进程管理，**不提供 OS 安全沙箱**。Shell 默认不注册。

MCP 使用官方 Client 2.4.0，支持 HTTP、Node stdio、tools、resources/templates、prompts、progress、form elicitation 和显式 Node roots。可注入 token / 官方 OAuth provider；交互式 OAuth UI 与凭据保管由宿主实现。sampling 默认不声明。

当前协议回归覆盖官方 Client 的 2025 兼容握手；2026-era 的发现/输入续接能力不在本轮测试覆盖内。MCP 调用不因断线自动重发，目录变化后的旧绑定被拒绝。

## 当前边界

- 这是首轮可运行实现，详细设计中的自动 token 压力压缩、完整 Artifact/二进制资源层、公开技能市场和多 Agent 尚未交付。
- Skills 当前为文本包导入，单包上限 2 MiB；浏览器不执行 Node API、Shell 或 Python。
- Node 多文件写入不具备跨文件事务；部分结果与未知结果必须核查。
- Node 进程行为已在当前 macOS 环境验证；Windows/Linux 的完整行为需各平台 CI。
- Provider 协议通过模拟 HTTP/SSE 验证；真实供应商需配置凭据后进行兼容性验证。

## 文档与实施记录

- [技术方案索引](docs/agent-loop-sdk/README.md)
- [实际实施与验证](IMPLEMENTATION.md)
- [原 SDK 评审](AGENT_SDK_REVIEW.md)

功能模块均先写测试、确认失败，再实现、检查并独立提交；Git 历史保留了这些模块边界。
