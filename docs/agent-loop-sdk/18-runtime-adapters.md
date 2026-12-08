# 18：双运行时与能力契约

## 1. 首版硬要求

SDK 首版同时交付两个正式宿主：

- BrowserHost：主线程 / Dedicated Worker，纯浏览器执行 Agent。
- NodeHost：Node.js 24 LTS，进程内 SDK，适用于脚本、CLI 和服务端集成。

两端共用 Loop、Session、消息、事件、预算、Skills 与 MCP 语义。Node 不是浏览器测试工具，BrowserHost 也不是连接 Node 服务的薄客户端。

Flash Apps 默认仍在浏览器运行 Agent；其他调用方可以嵌入 NodeHost。产品是否切换到 Node 不影响 SDK 双端交付要求。

## 2. 能力矩阵

| 能力 | BrowserHost | NodeHost | 首版 |
| --- | --- | --- | --- |
| 模型流、Loop、工具、预算 | 共用 | 共用 | 必须 |
| Session、队列、授权、恢复 | 共用 | 共用 | 必须 |
| Journal | Memory / IndexedDB | Memory / SQLite | 必须 |
| Workspace | 虚拟文件系统 | 本地受限项目目录 | 必须 |
| Skills 解析与渐进加载 | 共用 | 共用 | 必须 |
| Skills 来源 | 内置包 / 导入包 / IDB | 显式目录 / 内置包 | 必须 |
| 技能资源 | 包内文本与 artifact | 包内文件与 artifact | 必须 |
| 技能脚本 | JS，隔离 Worker | JS 子进程；额外解释器需显式注册 | 必须 |
| MCP Streamable HTTP | CORS / 鉴权满足时直连 | 直接连接 | 必须 |
| MCP stdio | 不可原生支持，可连接显式桥接服务 | 受控子进程 | Node 必须 |
| MCP tools/resources/prompts | 共用契约 | 共用契约 | 必须 |
| MCP roots | 默认不声明 | 显式授权 file URI roots | Node 必须 |
| MCP form elicitation | UI / RPC interaction | 回调 / CLI interaction | 必须 |
| MCP sampling | 默认禁用，不声明 | 默认禁用，不声明 | 首版明确不支持 |
| 本地 read/write/edit/glob/grep | 虚拟项目同类工具 | 本地项目工具 | 必须 |
| 通用 argv 命令 | 不支持本机进程 | 可配置受控 runner | Node 必须 |
| Shell 文本命令 | 不支持 | 独立 opt-in 能力 | Node 交付，默认关闭 |
| PTY / LSP / 多 Agent | 不支持 | 不支持 | 不要求 |

“功能存在但默认关闭”和“没有实现”要分别展示。Node shell 在明确配置后可用，不能只留空接口。

## 3. HostRuntime

```ts
interface HostRuntime {
  readonly kind: "browser" | "node";
  readonly capabilities: HostCapabilities;
  readonly workspace: Workspace;
  readonly artifacts: ArtifactStore;
  readonly journals: JournalStore;
  readonly credentials: CredentialResolver;
  readonly skillSources: readonly SkillSource[];
  readonly skillScripts: SkillScriptExecutor;
  readonly mcpTransports: McpTransportFactory;
  readonly interactions: InteractionAdapter;
  close(): Promise<HostCloseReport>;
}
```

Host 是可信组合根。Session 获取 host 的子 Scope 或共享服务 lease，不自动关闭共享 Host。

Core 不接受 NodeHost 类型，只使用 model/tools/context/commit 等小接口。一个“大 Host 对象”不能成为 Loop 访问全部能力的后门。

## 4. 能力描述

```ts
interface HostCapabilities {
  runtime: "browser" | "node";
  filesystem: "virtual" | "project";
  processes: "none" | "argv" | "shell";
  skillScriptRuntimes: readonly string[];
  mcpTransports: readonly ("streamable-http" | "stdio")[];
  persistentStore: "indexeddb" | "sqlite" | "none";
  isolation: "worker-sandbox" | "trusted-process" | "external-sandbox";
}
```

实际能力在 Host 初始化时解析。能力不能由模型、Skill frontmatter 或 MCP server 改写。

不支持的能力在配置或加载阶段返回 UnsupportedCapability，不在实际执行一半后静默跳过。

## 5. 生命周期

```text
Host
  ├─ 共享 JournalStore / ArtifactStore / CredentialResolver
  ├─ Session A Scope
  │    ├─ SkillManager / 内容快照 lease
  │    ├─ McpClientManager / Session 连接
  │    └─ Run Scope
  └─ Session B Scope
```

默认 MCP 连接不跨 Session 共享，避免 roots、授权、elicitation、连接上下文互串。

关闭 Session：停止 Run → 结算交互 → 关闭 MCP 连接和自有 stdio 进程 → 释放 Skill lease → flush → 释放 writer。关闭 Host 再释放共享数据库等资源。

首版不引入进程级全局 Hook、全局 MCP 客户端和全局技能激活集合。

## 6. 包导出

```json
{
  "type": "module",
  "exports": {
    ".": "./dist/index.js",
    "./core": "./dist/core.js",
    "./browser": "./dist/browser.js",
    "./node": { "node": "./dist/node.js" },
    "./skills": "./dist/skills.js",
    "./mcp": "./dist/mcp.js",
    "./node/mcp": { "node": "./dist/node-mcp.js" },
    "./testing": "./dist/testing.js"
  }
}
```

示意省略 types 条件，实际构建必须输出每个入口的类型声明。不存在匹配条件时明确报错，不回退成 browser polyfill。

Node 用户显式 import `/node`。browser 用户不会因依赖根入口而触发 SQLite、fs、child_process 或 stdio transport。

## 7. 建议组合入口

```ts
const host = await createBrowserHost(browserOptions);
// 或 createNodeHost(nodeOptions)

const session = await host.createSession({
  model,
  selection,
  skills: { enabled: true },
  mcp: { servers },
  tools: customTools
});
```

Host 方法负责创建符合宿主能力的工具与 Manager，再调用共享 createSession。直接使用共享 createSession 也允许，但调用方必须提供完整依赖。

创建 Session 只连接配置为 eager 的服务器，其余保持 on-demand；在 Run 进入首个 Step 前完成所需目录快照，详见 [MCP 连接策略](20-mcp.md)。

## 8. 代码与依赖边界

共享层允许 Web 标准接口，不允许：

```text
node:fs / path / os / child_process
process.env / process.cwd
Buffer 作为公共数据类型
浏览器 DOM / window / document
```

需要 bytes 使用 Uint8Array / ArrayBuffer；文本编码使用 TextEncoder/Decoder；本地路径与环境变量只在 NodeHost 内解析。

MCP 官方 client 内部可能含宿主差异，必须以其公开的浏览器兼容入口为依据。若特定版本 HTTP client 无法无 polyfill 打包，先修正版本/导入或实现遵循官方 Transport 契约的 Web 传输；不能把 Node transport 兼容代码塞进 Core。

## 9. 跨运行时导出与恢复

可迁移：

- 已提交事件、消息和摘要。
- Skill 内容快照及允许导出的资源。
- MCP 工具 Schema 快照与结果。
- 项目文件的显式导出副本。

不可迁移：

- token、Cookie、stdio env、OAuth refresh token。
- 活动子进程、socket、锁、Worker、AbortController。
- 本地绝对路径作为新设备的权限。
- 旧 host 的授权和 execution token。

导入新宿主后重新绑定 Workspace、SkillSource、MCP server 和模型。记录 binding changed，再创建新 Run；不声称在另一宿主上继续旧的网络调用。

## 10. 兼容边界

Node 能运行的 Skill 可能要求 shell/python，浏览器可以发现但需显示 incompatible，不能假装“Skill 已完全支持”。

浏览器项目 Skill 使用浏览器 SDK 能力，Node 下只有提供对应虚拟运行器时才可执行其脚本；纯说明和资源仍可读取。

首版正式验证 Node/macOS/Linux 的文件和 stdio；Windows 24 LTS 提供构建与进程测试门槛，路径、可执行查找和进程树清理不能只按 POSIX 编写。
