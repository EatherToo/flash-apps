# 11：浏览器宿主与 Flash Apps 集成

本文件仅描述双运行时 SDK 的 BrowserHost。NodeHost 是同版正式能力，见 [21](21-node-host.md)；共享能力差异见 [18](18-runtime-adapters.md)。

## 1. 两个 Worker 概念

必须区分：

1. Agent Host Worker：可信 SDK 在平台 origin 内执行模型请求、状态机和存储。
2. Script Runtime Worker：不可信生成脚本在隔离运行环境中执行。

二者不能共用执行上下文、密钥或数据库权限。

Agent SDK 可以先运行主线程，待 RPC 与生命周期稳定后迁入 Host Worker。Dedicated Worker 改善 UI 流畅度，不保证浏览器关闭后继续运行。

## 2. 推荐部署

```text
平台 origin
  UI
  Agent Host Worker
  IndexedDB
  PWA Service Worker
       │ 受控 Runtime RPC
       ▼
独立 runtime origin
  受信任运行壳
  sandbox iframe
  生成应用 / 脚本 Worker
```

Service Worker 只做缓存、资源服务和受限消息，不承载长时间 Agent Loop。

## 3. Host RPC

协议数据：

```ts
interface RpcRequest {
  protocolVersion: 1;
  requestId: string;
  method: string;
  payload: JsonValue;
}

interface RpcResponse {
  protocolVersion: 1;
  requestId: string;
  ok: boolean;
  result?: JsonValue;
  error?: SDKErrorData;
}
```

允许方法为显式联合：

```text
session.create
session.open
session.start
session.steer
session.enqueue
session.respond
session.snapshot
session.close
run.cancel
observation.subscribe
observation.unsubscribe
```

传递的只有数据。函数、AbortSignal 和 Tool 实例不能 structured clone 到 Worker。工具实现由 Host Worker 工厂本地注册，主线程能力通过受控代理工具接入。

RPC 取消使用 requestId / runId 显式命令。断开端口不自动表达用户取消，宿主策略决定是否保留运行。

## 4. UI 代理

浏览器 SDK 可以提供：

```ts
const client = createWorkerClient(worker);
const session = await client.openSession({ sessionId });
const run = await session.start({ text: "创建 CSV 去重工具" });
```

表面 API 与进程内 API 尽量一致，但 remote snapshot / respond 等调用本质异步，不能伪装成同步读取。

建议 Worker client 提供 `getSnapshot(): Promise<Snapshot>`，主线程 React store 缓存最近快照。进程内的 `snapshot()` 则保持同步。

## 5. Workspace 能力

```ts
interface Workspace {
  readFiles(paths: string[]): Promise<FileSnapshot[]>;
  listFiles(): Promise<{ revision: string; files: FileMetadata[] }>;
  applyChanges(command: ChangeCommand): Promise<ChangeReceipt>;
  findOperation(operationId: string): Promise<ChangeReceipt | undefined>;
}
```

这是 DSH 的能力定义 / 实现 / 工具包装思想：

- MemoryWorkspace 用于测试。
- IndexedDBWorkspace 用于产品。
- read_files / write_files 只依赖 Workspace。
- Loop 不知道项目文件存在哪里。

路径必须是受限项目相对路径，禁止绝对路径、`..` 和原型污染键。

## 6. Flash Apps 工具集

| 工具 | effect | 并发 | 说明 |
| --- | --- | --- | --- |
| list_files | read | parallel | 返回清单和 revision |
| read_files | read | parallel | 返回有限代码与 revision |
| write_files | write | exclusive | expectedRevision + operationId |
| validate_project | read | parallel | 静态 Schema / 语法 / 资源检查 |
| run_app | write | exclusive | 创建/替换预览运行，使用临时数据 |
| run_script | read 或 write | 保守 exclusive | 依据宿主数据能力声明 |
| get_runtime_errors | read | parallel | runId + 游标 + 有界日志 |
| save_version | write | exclusive | 保存快照，不直接替换稳定版本 |

run_app 虽然不修改稳定项目，也会创建和销毁运行资源，因此不简单标为无副作用。

工具声明在 Step 固定；产品不能在请求途中悄悄替换 SDK 版本与运行器能力。

## 7. RuntimeBridge

```ts
interface RuntimeBridge {
  startApp(request: AppRunRequest): Promise<RuntimeHandle>;
  runScript(request: ScriptRunRequest): Promise<ScriptRunResult>;
  stop(runtimeId: string): Promise<void>;
  readErrors(runtimeId: string, cursor?: string): Promise<ErrorPage>;
}
```

Host Worker 无 DOM，实际 iframe 创建由主线程执行。RuntimeBridge 将这些请求转给主线程，并将结果带回。

主线程不接受任意 `"eval"`、`"fetch"` 或方法名反射。每类请求使用独立 Schema、允许能力和 payload 上限。

## 8. 预览与真实数据

Agent 自动 run_app / run_script 默认使用：

- 固定 project revision。
- 临时存储 namespace。
- 用户选择的样例输入。
- 无外部网络。
- 无模型 Key。

用户正式打开稳定版时，才使用项目真实数据和已授权能力。一次验证通过不能自动改变稳定版本或数据权限。

## 9. 文件与下载

用户文件由主线程选择，保存为 ArtifactRef 后按需传递。

浏览器用户激活不能可靠穿过异步 Worker / iframe 消息，因此：

- SDK 提出 file.open 请求后，UI 展示明确按钮。
- 用户点击后执行实际 picker。
- 脚本完成后生成可下载 artifact，由 UI 按钮下载。

不能把模型工具调用伪装成真实用户手势。

## 10. PWA 生命周期

visibilitychange：

- 可以降低 UI 更新频率。
- 不自动取消 Agent。
- 浏览器可能仍挂起执行，deadline 在恢复后重新检查。

pagehide / Worker 终止：

- 尝试最佳努力 flush。
- 不保证异步提交完成。
- 恢复依靠 durable started 和无 terminal 的事实。

平台更新：

- Agent 或脚本活动时不强制 reload。
- 展示待更新状态。
- 用户确认或 idle 后再切换版本。
- 不在旧 SDK 与新 reducer 混跑时写入不兼容格式。

## 11. 浏览器模型请求

纯浏览器 Agent 可使用：

- 允许 CORS 的模型服务，用户自带 Key。
- 自有轻量模型代理，Agent Loop 仍在浏览器。

代理只负责凭据、认证、限流与转发，不拥有 Loop。不能在构建环境变量中嵌入统一付费 Key。

credentials resolver 与 Provider 分离，默认 Key 仅驻留可信 Host 内存。保存本机凭据属于产品选择，不属于 Journal。

## 12. 兼容性与降级

| 能力 | 检测与降级 |
| --- | --- |
| IndexedDB | 不可用时只提供 memory，不承诺恢复 |
| Web Locks | 不可用时限制持久 writer 模式 |
| Dedicated Worker | 不可用时可信 Agent 可主线程运行 |
| Runtime Worker | 不可用时禁用不可信脚本运行，不退到平台主线程 eval |
| Crypto UUID | 使用注入的安全 IDFactory，不使用 Math.random 充当安全 token |
| PWA / 跨域缓存 | 独立验证，失败时明确需要联网 |
| AbortSignal.any | 提供清理监听器的兼容实现 |

跨 origin iframe、opaque origin Worker、CSP 与离线运行壳的组合要做浏览器 PoC。SDK 的正确性不能建立在未经验证的浏览器行为上。

## 13. 首版 Skills 与 MCP

- Skill 来源为内置/导入包与受管虚拟项目；不扫描任意本机目录。
- load_skill、read_skill_resource、run_skill_script 经统一工具管线。
- JS 技能脚本交给不可信运行器，不能在持模型 Key 的 Agent Host Worker 中 eval。
- MCP HTTP client 在可信 Host 运行，CORS 和鉴权能力预检。
- OAuth、form elicitation 和需要用户手势的操作通过 UI bridge。
- MCP stdio 配置直接报不支持；使用外部桥接是显式远端部署，不是浏览器原生能力。
- Workspace、Skill 和 MCP 快照共同进入持久化与恢复测试。
