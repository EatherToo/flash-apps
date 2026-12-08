# 01：工程与文件规划

## 1. 包结构

先采用单包、多导出入口，避免过早拆出大量 package：

```text
packages/agent-loop-sdk/
  package.json
  tsconfig.json
  tsup.config.ts
  src/
    index.ts
    core.ts
    browser.ts
    node.ts
    skills.ts
    mcp.ts
    testing.ts
    contracts/
    core/
    model/
    tools/
    events/
    session/
    persistence/
    context/
    policies/
    extensions/
    browser/
    node/
    skills/
    mcp/
    testing/
```

拟议包名：`@flash/agent-loop`。发布前可以调整。

导出入口：

| 入口 | 内容 | 限制 |
| --- | --- | --- |
| `@flash/agent-loop` | Session、核心公共类型、工具定义 | 不自动接入 IndexedDB |
| `@flash/agent-loop/core` | runLoop、协议与低层接口 | 不引用 DOM、存储实现 |
| `@flash/agent-loop/browser` | IndexedDB、Web Locks、Worker transport | 浏览器环境专用 |
| `@flash/agent-loop/node` | NodeHost、SQLite、文件、进程、Node Skills | Node 专用 |
| `@flash/agent-loop/skills` | SkillManager、解析、版本与资源契约 | 跨运行时，不导入 fs |
| `@flash/agent-loop/mcp` | Manager、工具映射、HTTP client | 跨运行时，需浏览器 bundle 验证 |
| `@flash/agent-loop/node/mcp` | stdio、子进程环境与关闭 | Node 专用 |
| `@flash/agent-loop/testing` | 假模型、内存存储、可控工具、假时钟 | 不进入生产主包 |

无默认 Provider 单例，无模块加载时自动启动的任务。不要以条件分支掩盖静态 Node 导入。

## 2. contracts

```text
contracts/
  ids.ts                 品牌 ID、IDFactory 接口
  json.ts                JsonValue、可序列化限制
  messages.ts            规范消息、ContentPart、原生扩展
  model.ts               ModelAdapter、请求、流事件
  tools.ts               工具定义、调用、结果与状态
  events.ts              持久事件与临时观察联合类型
  session.ts             SessionSnapshot、输入与交互
  run.ts                 RunHandle、RunResult、限制
  errors.ts              SDKError 与错误分类
  usage.ts               UsageRecord、聚合、成本置信度
  storage.ts             JournalStore、事务命令、租约
  schemas.ts             公共边界运行时 Schema
  versions.ts            协议与 SDK 格式版本
  host.ts                HostRuntime、能力描述与 Workspace 契约
  skills.ts              SkillRef、Snapshot、来源和资源接口
  mcp.ts                 连接、工具绑定、鉴权引用与 generation
```

此目录仅定义数据与接口。不得导入具体 Provider、数据库或产品能力。

## 3. core

```text
core/
  run-loop.ts            Step 循环总编排
  run-step.ts            单 Step，请求与工具批次
  run-attempt.ts         单 Attempt，调用与完整性检查
  state.ts               运行状态与不可变更新
  transitions.ts         状态转换约束和非法转换错误
  commit.ts              Journal → reducer → observation 顺序
  request-snapshot.ts    请求快照与稳定序列化
  outcome.ts             错误与停止决策到 LoopOutcome
  scope.ts               RunScope、清理器、可取消等待
  clock.ts               Clock 接口、deadline
```

`run-loop.ts` 不负责 SSE 解析、HTML 预览、IDB schema、权限弹窗。若它开始大量 import 产品模块，应回到边界设计处理。

## 4. model

```text
model/
  accumulator.ts         流增量组装，不存全量重复 chunk
  completeness.ts        finish、EOF、错误事件检查
  attempt-runner.ts      Attempt 开始与结算
  retry.ts               重试决策、Retry-After、抖动
  usage.ts               Provider 用量标准化与汇总
  capabilities.ts        模型能力描述与请求预校验
  serialize.ts           规范请求的 wire 转换接口
  transport/
    fetch.ts             可注入 fetch、超时、reader 清理
    sse.ts               UTF-8 与标准 SSE 事件解析
  providers/
    anthropic.ts         Messages Adapter
    openai-chat.ts        Chat Completions Adapter
    index.ts             显式工厂，无全局注册副作用
```

MVP 先完成一个 Provider。第二个 Provider 用于证明规范消息没有绑定单一协议，不要求第一阶段同时实现全部 API。

## 5. tools

```text
tools/
  define-tool.ts         定义工具并生成稳定声明
  registry.ts            实例级注册表与 Step 快照
  prepare.ts             原始参数解析、预处理、校验
  authorize.ts           allow / deny / wait 的宿主接口
  executor.ts            started → execute → settle
  scheduler.ts           有界并发与 exclusive 屏障
  results.ts             模型内容、UI 数据、artifact 分离
  timeout.ts             合作取消与强制终止能力
  invocation.ts          单次调用身份及生命周期
```

子工具必须走同一个 executor；不能通过 `tool.execute()` 直接绕过授权和记账。第一版可以不开放工具调用工具。

## 6. events 与 session

```text
events/
  hub.ts                 临时观察分发、有界订阅
  coalesce.ts            delta/progress 合并
  redact.ts              日志脱敏
  reduce-session.ts      持久事件 → SessionSnapshot
  reduce-run.ts          持久事件 → RunSnapshot
  diagnostics.ts         有界诊断信息、指标

session/
  create-session.ts      构造、依赖注入、初始化失败回滚
  agent-session.ts       公共 API 实现
  coordinator.ts         单 Session 运行串行化
  inbox.ts               queued / steering / claim
  interactions.ts        用户输入、授权等待与结算
  run-handle.ts          result、cancel、观察流
  close.ts               closing / closed 与幂等回收
  snapshot.ts            深只读快照与版本
```

## 7. persistence、context 与 policies

```text
persistence/
  memory-journal.ts      内存实现，也执行并发与版本校验
  projection.ts          重放入口与 checkpoint 验证
  recovery.ts            中断修复计划与执行
  checkpoints.ts         性能检查点
  migrations.ts          事件格式迁移
  ownership.ts           owner epoch / expected sequence
  retention.ts           原始历史与 artifact 回收策略

context/
  build-context.ts      事件 → 模型上下文
  groups.ts             完整工具组与切割边界
  transform.ts          记录过的上下文转换
  estimate.ts           token 估算接口
  trim.ts               确定性裁剪
  compact.ts            摘要请求与边界提交
  sections.ts           具名指令版本与内容
  artifacts.ts          引用解析和预算内展开

policies/
  limits.ts             配置 resolve 与数值验证
  budget.ts             usage 账本与请求准入
  stop.ts               max calls/time/cost 的统一判断
  recovery.ts           自动/手动恢复准入
  permissions.ts        工具授权规则
```

## 8. browser 与 testing

```text
browser/
  indexeddb/
    database.ts
    journal.ts
    transactions.ts
    migrations.ts
  locks.ts              Web Locks 与明确降级
  worker-client.ts      主线程 RPC 客户端
  worker-host.ts        Worker Session 宿主
  protocol.ts           data-only RPC
  lifecycle.ts          visibility / pagehide 观察

testing/
  scripted-model.ts     逐帧/逐故障模型
  memory-runtime.ts     测试组合工厂
  controlled-tool.ts    可暂停/取消/副作用工具
  fake-clock.ts
  journal-faults.ts     指定提交点失败
  invariants.ts         自动检查不变量
  fixtures/             脱敏流录制
```

## 9. 文件级完成定义

每个模块必须同时交付：

1. 公共类型与 runtime schema。
2. 正常路径、取消路径、失败路径。
3. 所有权与 dispose 说明。
4. 输入输出大小限制。
5. 至少一个对应不变量测试。

不要把“可运行的 happy path”算作模型或工具模块完成。

## 10. 构建与依赖约束

- ESM 输出，保留类型声明与 source map。
- 主入口 `sideEffects: false` 的前提是确实无导入副作用。
- 使用依赖检查防止 `core` 引入 browser、产品目录或 `node:*`。
- TypeScript 使用 strict、exactOptionalPropertyTypes、noUncheckedIndexedAccess。
- JSON Schema 校验器通过接口注入；可提供 Ajv 默认适配。
- 不用 JSON stringify / parse 作为通用深拷贝，避免二进制、undefined 和原生 metadata 丢失。
- 协议边界只接受明确支持的数据，内部快照可使用结构化克隆。
- CI 执行真实浏览器 bundle 测试，不能只依赖 tsc 成功。

## 11. 首版 Skills 模块文件

```text
skills/
  manager.ts            Session 级索引、加载与释放
  parse.ts              YAML frontmatter + Markdown，禁任意对象 tag
  validate.ts           SKILL.md 规范和宿主兼容性校验
  source.ts             SkillSource 契约
  registry.ts           有命名空间的 SkillId、冲突处理
  snapshot.ts           包内容版本、hash、资源清单
  context.ts            索引与已加载正文的上下文贡献
  activation.ts         显式激活、模型 load_skill、版本固定
  resource.ts           相对路径解析、读取限额、二进制引用
  script.ts             ScriptExecutor 抽象和授权映射
  tools.ts              list_skills / load_skill / read_skill_resource / run_skill_script
  events.ts             发现、激活、更新和资源访问事实
  policy.ts             trust、allowed-tools 与兼容性策略
```

## 12. 首版 MCP 模块文件

```text
mcp/
  manager.ts            Session 连接、初始化、关闭、重连
  config.ts             discriminated transport config 与 secret ref
  connection.ts         generation、capabilities、连接状态
  catalog.ts            tools/resources/prompts 分页目录
  names.ts              serverId + 原名的稳定模型工具命名
  tool-adapter.ts       MCP Tool → AgentTool，完整 executor 管线
  resources.ts          list/read/templates 与 artifact
  prompts.ts            显式 get_prompt 与上下文准入
  interaction.ts        elicitation / sampling / roots 能力边界
  authorization.ts      OAuth/静态 token 接口与敏感数据隔离
  result.ts             isError、structuredContent、media、resource_link
  notifications.ts      list_changed、progress 与目录失效
  recovery.ts           连接重建、unknown 工具、不重放
  transports/
    streamable-http.ts  可注入 fetch，不导入 Node stdio
  sdk-adapter.ts        官方 TS SDK 版本隔离与 conformance
```

共享 MCP 模块不得用一个 barrel re-export stdio。按官方 SDK v2 的 client/transport 实际导出构造依赖图，并以真实 bundle 测试验证浏览器可用性，不凭包名推定。

## 13. 首版 Node 宿主文件

```text
node/
  host.ts               createNodeHost、配置 resolve、Scope
  environment.ts        cwd/projectRoot/settings，不污染 Core
  credentials.ts        环境变量/安全引用/显式凭据来源
  ownership.ts          本地进程单写者、epoch、保守 stale 处理
  sqlite/
    database.ts
    journal.ts
    transactions.ts
    migrations.ts
  workspace/
    filesystem.ts       根目录、realpath 与文件身份校验
    operations.ts       幂等 receipt、冲突与恢复查询
    atomic-write.ts     单文件临时写与 replace，明确事务限制
  process/
    runner.ts           argv 模式、输出限制、abort、进程树清理
    shell.ts            独立 shell 能力，策略默认关闭
    environment.ts      子进程 env allowlist
    sandbox.ts          执行器接口与真实隔离状态
  skills/
    filesystem-source.ts
    script-executor.ts
  mcp/
    stdio-transport.ts
    environment.ts
  tools/
    read.ts
    write.ts
    edit.ts
    glob.ts
    grep.ts
    command.ts
```

browser 增加 `skills/import-source.ts`、`skills/bundled-source.ts`、`skills/script-executor.ts` 和 `mcp/auth.ts`。testing 增加 fake-skill-source、fake-mcp-server、fake-transport、process-tree fixture 和两端 contract suite。

## 14. 依赖归属

| 依赖 | 允许位置 |
| --- | --- |
| Web fetch / streams / crypto | shared core adapter |
| YAML parser | skills，共享安全子集 |
| 官方 MCP client | mcp adapter，固定精确版本 |
| MCP stdio / node:child_process | node 子入口 |
| SQLite driver | node/sqlite，optional peer，未使用时不加载 |
| node:fs / path / os | node 子入口 |
| IndexedDB / Web Locks | browser 子入口 |

ESM 为首版正式输出。Node 目标为 24 LTS；CJS 与其他运行时不隐式承诺。SQLite 驱动使用 Node 适配层的可选依赖，浏览器安装和构建不能触发 native addon 安装。
