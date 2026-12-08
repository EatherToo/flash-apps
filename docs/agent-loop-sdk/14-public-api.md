# 14：公共 API 与使用示例

> 本文件展示拟议 API 的预期使用体验，不是当前可安装版本。示例中的工厂必须在对应实施阶段实现；类型定义以 contracts 为准。

## 1. 公共入口

```ts
// 主入口
export {
  createSession,
  openSession,
  defineTool,
  createMemoryJournal,
  createDefaultPolicies
};

// core 入口
export { runLoop, createRunScope };

// browser 入口
export {
  createIndexedDBJournal,
  createBrowserHost,
  createWebLockOwnership,
  createWorkerClient,
  installWorkerHost
};

// node 入口
export { createNodeHost, createSQLiteJournal, createNodeSkillSource };

// skills / mcp 入口（shared）
export { createSkillManager, parseSkill, createMcpClientManager };

// testing 入口
export {
  createScriptedModel,
  createControlledTool,
  createFakeClock
};
```

Provider 工厂使用独立子入口，避免未使用供应商代码进入 bundle：

```ts
import { createAnthropicAdapter } from "@flash/agent-loop/providers/anthropic";
```

## 2. Session 配置

```ts
interface CreateSessionOptions {
  id?: SessionId;
  model: ModelAdapter;
  selection: ModelSelection;
  tools: readonly AgentTool[];
  journal?: JournalStore;          // 默认新建 memory store
  ownership?: OwnershipProvider;   // 可由 JournalStore 自身封装，禁止双重加锁
  artifacts?: ArtifactStore;
  policies?: Partial<Policies>;
  extensions?: readonly Extension[];
  clock?: Clock;
  ids?: IDFactory;
  host?: HostRuntime;
  skills?: SkillsSessionConfig;
  mcp?: McpSessionConfig;
}

interface OpenSessionOptions extends Omit<CreateSessionOptions, "id"> {
  sessionId: SessionId;
  recovery: "inspect" | "repair";
}
```

createSession 不会因为指定同名 ID 而偷偷 resume。已存在返回 SessionExistsError；openSession 不会因为不存在而创建。

## 3. 最小使用

```ts
import { createSession } from "@flash/agent-loop";

const session = await createSession({
  model: adapter,
  selection: { provider: "anthropic", model: "configured-model" },
  tools: [],
  policies: {
    limits: { maxModelCalls: 4, maxRunDurationMs: 60_000 }
  }
});

try {
  const run = await session.start({ text: "解释这个工具的用途" });
  const observing = renderRun(run, session);
  const result = await run.result;
  await observing;
  showOutcome(result);
} finally {
  await session.close();
}

async function renderRun(run: AgentRun, session: AgentSession) {
  renderSnapshot(session.snapshot());
  for await (const event of run.events) {
    renderObservation(event);
  }
}
```

观察函数必须处理自己的 UI 错误；SDK 会隔离订阅失败。start resolve 前可能已经接纳持久事件，因此先读 snapshot，不依赖收到 run.started 的实时通知。

## 4. Run handle

```ts
interface AgentRun {
  readonly id: RunId;
  readonly result: Promise<RunResult>;
  readonly events: AsyncIterable<AgentObservation>;
  cancel(reason?: string): void;
}
```

- result 在 Run 接纳后始终可以等待。
- 多次 cancel 幂等。
- 每次 `events[Symbol.asyncIterator]()` 创建独立观察订阅。
- 停止迭代不取消 Run。
- 运行终结后关闭观察流；晚订阅得到终结 snapshot / 状态通知后结束。
- 失败配置在 start 前抛错；运行期失败进入 RunResult。

## 5. 定义工具

```ts
const readFiles = defineTool({
  name: "read_files",
  description: "读取当前项目中的文本文件，返回代码及 revision。",
  inputSchema: {
    type: "object",
    properties: {
      paths: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        items: { type: "string", maxLength: 200 }
      }
    },
    required: ["paths"],
    additionalProperties: false
  },
  validate: workspaceInputValidator,
  execution: "parallel",
  effect: "read",
  retry: "idempotent",
  async execute(input, ctx) {
    ctx.signal.throwIfAborted();
    const files = await workspace.readFiles(input.paths);
    return {
      outcome: "succeeded",
      content: [{ type: "text", text: renderFilesForModel(files) }],
      data: files
    };
  }
});
```

validate 可以由 JSON Schema validator factory 生成。示例不要求宿主重复手写两份 Schema 与解析逻辑。

## 6. 写入工具

```ts
const writeFiles = defineTool({
  name: "write_files",
  description: "原子更新项目草稿，必须提供预期 revision。",
  inputSchema: writeFilesSchema,
  validate: validateWriteFiles,
  execution: "exclusive",
  effect: "write",
  retry: "idempotent",
  async execute(input, ctx) {
    const receipt = await workspace.applyChanges({
      operationId: ctx.invocationId,
      expectedRevision: input.expectedRevision,
      files: input.files,
      executionToken: executionAuthority.tokenFor(ctx.runId)
    });
    return {
      outcome: "succeeded",
      content: [{ type: "text", text: `草稿已更新到 ${receipt.revision}` }],
      data: receipt,
      effectReceipt: {
        operationId: ctx.invocationId,
        revision: receipt.revision
      }
    };
  }
});
```

ToolContext 中 invocationId 是 SDK 逻辑身份；executionAuthority 是工具闭包绑定的可信宿主能力，提供不序列化到模型的写入准入 token。它不属于所有工具公共上下文，工具不能从模型参数取得或覆盖它。

不能在取消后才发现写入已成功，就把成功 receipt 覆盖成 cancelled。

## 7. 持久 Session

```ts
const journal = await createIndexedDBJournal({
  databaseName: "flash-agent",
  ownership: createWebLockOwnership()
});

const session = await createSession({
  model: adapter,
  selection,
  tools,
  journal
});
```

一个共享 JournalStore 可以承载多个 Session；每个 Session 有独立 writer。关闭 Session 释放 writer，不直接关闭仍被其他 Session 使用的共享数据库。

JournalStore 的所有权由创建它的产品容器负责。可以提供显式 store.dispose()，但不能让子 Session 偷偷 dispose 共享资源。

## 8. 恢复

```ts
const session = await openSession({
  sessionId,
  model: adapter,
  selection,
  tools,
  journal,
  recovery: "repair"
});

const snapshot = session.snapshot();
showRecoveryReport(snapshot.recovery);

// 由真实用户操作触发，不在 open 后自动继续。
const run = await session.resumeInterrupted({
  runId: snapshot.recovery.interruptedRunId
});
```

resumeInterrupted：

- 返回新 Run handle。
- 新 Run 引用来源 Run。
- unknown 未解决时拒绝继续，或由宿主提供受限核查模式。
- 不复用旧执行 token、AbortController 和授权 Promise。
- 不把原输入再次 append 为重复 user message。

## 9. 用户补充和排队

```ts
await session.steer({ text: "输出保留原有列顺序" });
const inputId = await session.enqueue({ text: "之后再加一个 JSON 导出按钮" });
await session.cancelInput(inputId);
```

活动 Run cancelled 后，queued 保留但自动调度暂停：

```ts
await session.resumeQueue();
```

resumeQueue 是显式用户/宿主行为，不能由模型工具直接触发。

## 10. 授权

```ts
for await (const event of session.observe()) {
  if (event.type !== "snapshot.invalidated") continue;
  const requests = session.snapshot().interactions;
  renderPendingRequests(requests);
}

// 用户点击按钮后：
await session.respond(request.id, {
  kind: "tool_permission",
  decision: "allow"
});
```

UI 可以重复渲染同一请求，但 respond 幂等校验。请求已终结时返回明确过期结果，不错批后续工具。

## 11. Worker 宿主

主线程：

```ts
const worker = new Worker(new URL("./agent-host.ts", import.meta.url), {
  type: "module"
});
const client = createWorkerClient(worker);
const session = await client.openSession({ sessionId });
const snapshot = await session.getSnapshot();
```

Worker：

```ts
installWorkerHost({
  factory: async options => openProductSession(options),
  capabilities: {
    runtime: runtimeBridgeOverPort,
    workspace: indexedDBWorkspace
  }
});
```

工具函数在 Worker 工厂内创建，不从主线程通过 RPC 传递函数。用户文件、权限 UI 与 iframe 操作走明确 capability proxy。

## 12. 测试使用

```ts
const model = createScriptedModel([
  { calls: [{ name: "read_files", arguments: { paths: ["main.js"] } }] },
  { text: "检查完成", finish: "stop" }
]);

const session = await createSession({
  model,
  selection: { provider: "test", model: "scripted" },
  tools: [readFiles],
  journal: createMemoryJournal(),
  clock: createFakeClock()
});

const run = await session.start({ text: "检查代码" });
const result = await run.result;
expect(result.status).toBe("completed");
```

## 13. API 稳定性

第一版稳定：

- Session start/cancel/close 的语义。
- 模型、工具、错误与 usage 契约。
- committed / transient 区分。
- Journal writer 与恢复行为。
- BrowserHost / NodeHost、SkillSource 与 MCP server 配置的核心语义。

标为 experimental：

- 动态模型切换。
- 复杂上下文转换。
- 动态工具注册与热卸载。
- 分支 Session。
- Provider server-side continuation。

本版不承诺完整插件兼容层；Skills 和 MCP 本身是正式首版能力。

## 14. 双运行时组合与配置归属

以下示例使用拟议便捷 Host 工厂。Host 配置提供默认值，Session 可以选择其中已配置的来源/服务器子集，不能从模型输入扩大权限。

```ts
interface SkillsSessionConfig {
  enabled: boolean;
  sourceIds?: readonly string[];
  initialSkills?: readonly string[];
}

interface McpSessionConfig {
  enabled: boolean;
  serverIds?: readonly string[];
}
```

共享 createSession 没有 Host 时，调用方必须注入对应 Manager 工厂/来源与 transport。配置 enabled=true 却没有实现时应报 MissingCapability，不悄悄忽略。

Host 持有共享数据库、来源和 credentials；每个 Session 创建独立 SkillManager / McpClientManager。显式 config 不包含 Key，实际 credentials 通过独立 resolver 注入。

## 15. Browser：Skill + HTTP MCP

```ts
import { createBrowserHost } from "@flash/agent-loop/browser";

const host = await createBrowserHost({
  databaseName: "flash-agent",
  skillSources: [bundledSkills, importedSkillPackages],
  runtimeBridge,
  credentials,
  mcp: {
    servers: [{
      id: "docs",
      transport: "streamable-http",
      url: "https://configured-server.example/mcp",
      auth: { type: "credential", ref: "docs-access" },
      connect: "eager",
      required: true
    }]
  }
});

try {
  const session = await host.createSession({
    model: adapter,
    selection,
    skills: { enabled: true, initialSkills: ["bundled/csv-tools"] },
    mcp: { enabled: true, serverIds: ["docs"] },
    tools: projectTools
  });
  const run = await session.start({ text: "按 CSV 技能规范创建工具，并查询文档" });
  showOutcome(await run.result);
} finally {
  await host.close();
}
```

URL 是示意，用户需配置真实允许 CORS 的 MCP 服务。BrowserHost 不因传入 Node stdio 配置而启动桥接。

## 16. Node：本地项目 + Skill + stdio MCP

```ts
import { createNodeHost } from "@flash/agent-loop/node";

const host = await createNodeHost({
  projectRoot: "/work/project",
  stateDirectory: "/work/agent-state",
  persistence: "sqlite",
  skills: {
    directories: ["/work/skills"],
    includeProjectDirectory: true
  },
  process: {
    mode: "trusted-host",
    allowCommands: approvedCommands,
    shell: false
  },
  credentials,
  mcp: {
    servers: [{
      id: "local-docs",
      transport: "stdio",
      command: configuredNodeExecutable,
      args: ["/work/mcp-server/server.mjs"],
      envRefs: { DOCS_TOKEN: "local-docs-token" },
      connect: "eager",
      required: true
    }]
  }
});

try {
  const session = await host.createSession({
    model: adapter,
    selection,
    skills: { enabled: true },
    mcp: { enabled: true, serverIds: ["local-docs"] }
  });
  const run = await session.start({ text: "使用已配置技能检查并修改项目" });
  consumeNodeEvents(run.events);
  const result = await run.result;
  reportResult(result);
} finally {
  await host.close();
}
```

可信本机模式不是安全沙箱。Node 默认项目工具由 Host 提供，不要求调用者重新实现旧 SDK 的 read/write/edit/glob/grep。

## 17. 技能与 MCP 管理操作

Session 提供受控公开 API：

```ts
interface SessionCapabilities {
  listSkills(): Promise<readonly SkillDescriptor[]>;
  activateSkill(skillId: string): Promise<SkillSnapshot>;
  refreshSkills(): Promise<void>;
  listMcpServers(): readonly McpServerStatus[];
  connectMcp(serverId: string): Promise<void>;
  refreshMcp(serverId: string): Promise<void>;
}
```

能力操作接纳在 coordinator 内串行化；busy 时的变化排到下一安全边界，不改写已冻结 Step。只读查询可以立即返回快照。

模型看到的 load_skill、MCP tools、resource/prompt 工具仍走统一 executor。宿主公共管理 API 不能被自动反射成可调用模型工具。
