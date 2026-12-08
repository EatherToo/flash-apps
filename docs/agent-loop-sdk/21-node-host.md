# 21：首版 Node.js 宿主

## 1. 定位

提供与旧 code-sdk 相近的 Node 使用形态：绑定本地项目、调用模型、使用文件与命令工具、加载 Skills、连接 MCP、持久和恢复 Session。

不复制旧 SDK 的 QueryEngine 耦合和全局状态。NodeHost 负责环境与能力组合，Loop 协议完全复用共享实现。

目标 Node.js 24 LTS，ESM。macOS/Linux/Windows 的支持声明必须以对应 CI 结果为准；不能用 Windows 构建通过代替进程树行为测试。

## 2. 配置

```ts
interface NodeHostOptions {
  projectRoot: string;
  cwd?: string;
  stateDirectory?: string;
  persistence: "memory" | "sqlite";
  credentials?: CredentialResolver;
  skills?: {
    directories?: readonly string[];
    includeProjectDirectory?: boolean;
  };
  process?: {
    mode: "disabled" | "trusted-host" | "external-sandbox";
    allowCommands?: readonly CommandRule[];
    shell?: boolean;
    environmentAllowlist?: readonly string[];
  };
  mcp?: { servers: readonly McpServerConfig[] };
}
```

cwd 必须存在，默认 projectRoot；相对路径在构造时解析。stateDirectory 不写入用户项目默认代码目录，按 Host 明确配置的数据根管理。

没有 CLI 也能通过 callback 完成权限；无 interaction adapter 时需要交互的能力 fail closed，不一直等待。

## 3. Bootstrap

```text
校验 Node 版本与配置
→ resolve projectRoot/cwd/stateDirectory
→ 创建 Session 外的 HostScope
→ 创建 ArtifactStore/JournalStore/Workspace
→ 构造 CredentialResolver
→ 注册 Node 工具与 SkillSource
→ 构造 stdio/HTTP MCP factories
→ 返回 Host（不立即发模型请求）
```

Session 创建时再取得 writer、初始化 Managers、连接 eager server。失败逆序回收已创建资源，不留下 stdio server。

## 4. 本地工具

首版交付：

| 工具 | 行为 |
| --- | --- |
| read_files | 编码、行/字节范围、大小限制 |
| write_files | 单文件安全替换、批次操作 receipt |
| edit_file | 基于 exact match / expected hash 修改 |
| glob | 根目录内文件枚举，排除明确配置目录 |
| grep | 有界文本搜索，输出上限 |
| run_command | 显式 command + args，shell=false |
| run_shell | 独立可选能力，默认不注册 |
| ask_user | Session interaction adapter |

glob/grep 不依赖用户机器一定安装 rg；可优先配置 rg adapter，并提供 JS fallback，二者共享结果契约。

## 5. 路径与文件身份

- 默认限制在已授权 projectRoot。
- additional roots 必须由调用方明确注册。
- 处理 symlink、Windows drive/UNC、大小写与分隔符。
- 读之前校验 realpath 和实际文件类型。
- 写之前重新检查父目录和目标身份。
- 禁止设备文件和意外特殊文件。
- 不把简单 `startsWith(root)` 当作路径包含关系。

在敌对进程并发更换目录/符号链接时，纯 JS path 检查不能提供完整 OS 沙箱保证。严格对抗环境要求外部隔离；trusted-host 模式明确假定项目与本机用户可被信任。

## 6. revision 与外部修改

本地 Workspace 提供：

- manifest revision：SDK 观察到的文件版本集。
- per-file content hash：具体读写前置条件。
- operationId receipt：本次操作的阶段与结果。

外部编辑器可能同时写文件，因此单一全局 revision 不能证明磁盘完全未变。写入前核对涉及路径 hash，冲突返回明确错误。

read-modify-write 仍可能与不合作外部进程竞争。可以通过临时文件与替换降低损坏，但不能声称文件系统拥有 IndexedDB 般的跨文件事务。

## 7. 文件写入与恢复

单文件：

```text
记录 operation prepared 与预期 hash
→ 同目录唯一临时文件写入
→ 按策略 flush
→ 重新核对目标身份/前置条件
→ replace
→ 写 operation receipt
```

多个文件：

- 先验证全部变更。
- 保存每文件计划与原始 hash。
- 逐文件应用，记录进度。
- 中断时可能部分完成，结果 partial/unknown。
- 恢复检查实际 hash，决定补齐、冲突或由用户处理。
- 不自动回滚用户后来修改的文件。

Journal 与文件系统不是同一事务。即使 receipt 写失败，也能通过计划和实际 hash 核查；无法明确判断时保持 unknown。

## 8. Node 持久化

SQLite adapter：

- 事件和会话投影同事务提交。
- commandId 幂等、expectedSequence 和 ownerEpoch。
- WAL、busy timeout、批次大小与锁等待上限。
- 驱动是 Node 入口 optional peer，可使用经过验证的 better-sqlite3 版本。
- 同步驱动避免超大事务阻塞事件循环；提供存储 worker 作为后续性能选项。
- 数据库文件和 artifact 文件目录权限按宿主用户最小化。

首版不要求 JSONL 双写。若导出 JSONL，是只读导出格式，不与 SQLite 竞争事实来源。

## 9. 进程单写者

Node 需要跨进程 writer ownership，不能仅靠进程内 Map：

- 每 Session 获取本地互斥锁记录，包含 host identity、pid、进程启动身份、随机 owner token。
- SQLite commit 再验证 ownerEpoch。
- 活动所有者明确存活时拒绝接管。
- 不仅凭 heartbeat TTL 或 PID 存在与否自动删锁。
- 可确认同机旧进程已退出时修复；无法确认时报告 owner_unknown，由调用方检查后显式接管。
- 本版只支持本机文件系统，不支持 NFS/共享盘跨机器抢占。

SQLite fencing 防止旧写入者提交日志，不会终止旧 shell/远端副作用。接管前必须处理旧进程与未知 invocation；不能把数据库租约当作通用外部执行锁。

## 10. 命令执行

默认 argv：

```ts
runner.execute({
  command: resolvedExecutable,
  args: ["--check", scriptPath],
  cwd: approvedCwd,
  env: approvedEnvironment,
  signal
});
```

不把 JSON.stringify 结果拼进 shell，也不把用户输入嵌入 `sh -c`。shell 是单独显式 opt-in 的能力，命令文本本身作为代码处理。

runner 限制：

- stdout/stderr 总量。
- 运行时间和并发。
- cwd 和 env。
- stdin 大小。
- 可执行程序规则。
- 进程树清理和退出状态。

Node JS 子进程拥有 Node 权限，cwd 和 env 限制不是 OS 文件/网络隔离。

## 11. 隔离模式

| 模式 | 适用 | 行为 |
| --- | --- | --- |
| disabled | 仅文件和远端 MCP | 不注册命令/技能脚本执行 |
| trusted-host | 用户信任项目和脚本 | 本机受管进程，明确无 OS 强隔离 |
| external-sandbox | 不可信脚本 | 使用调用方提供的容器/沙箱 backend |

若宿主要求 external-sandbox 但没有 backend，必须报不支持，不回退到 trusted-host。

首版交付 process runner 和 backend 接口，并验证一个测试 backend；不承诺在所有操作系统自带强沙箱。浏览器不可信脚本仍走浏览器隔离运行器。

## 12. 取消与进程树

```text
signal abort
→ 关闭 stdin / 发送中断
→ grace period
→ terminate 自有进程树
→ 必要时 force kill
→ wait exit
→ 记录 exit/unknown
```

POSIX process group 与 Windows tree termination 分别实现和测试。避免只 kill 父进程留下子进程，也不依据宽泛进程名杀其他任务。

无法确认退出则 cleanup incomplete，保留 invocation unknown。杀进程不撤销已经写文件或发出的网络请求。

## 13. Skills 和 MCP

Node SkillSource 只扫描配置根；目录中的 SKILL.md 不自动执行。技能脚本同样走 run_skill_script 的通用 executor。

stdio server 由 MCP manager 创建；不能通过 run_command 随意绕过 MCP 配置和协议管理。

连接进程属于 Session，不属于某个 Run。Session close 停止自有 MCP server，Host close 清理所有自有 Session。

## 14. 凭据与配置

- 模型/MCP credentials 可以来自显式值、env 名称或宿主 CredentialResolver。
- 读取 env 在 Node adapter 内完成，不把 process.env 传给模型或所有子进程。
- 项目配置中的 server command、env ref 和 Skill roots 在项目信任准入后才激活。
- 项目文件不能通过配置覆盖更高优先级的组织/宿主权限。
- 不自动继承旧 SDK 的 CODE_AGENT_HOME 或修改其会话数据库。

## 15. 关闭与服务端使用

进程内嵌入：

```ts
const host = await createNodeHost(options);
try {
  const session = await host.createSession(config);
  const run = await session.start(input);
  return await run.result;
} finally {
  await host.close();
}
```

SDK 不在 import 时注册 SIGINT/SIGTERM handler。CLI 可以显式安装 signal adapter，避免库抢占宿主进程行为。

处理 graceful shutdown 有时间上限，崩溃恢复仍依赖 started/terminal，而非 signal handler 一定执行。

## 16. 首版验收

- 本地项目 read/write/edit/glob/grep 与预期 hash 冲突。
- 受管 Node 技能脚本完成、失败、超时、取消。
- shell opt-in 后可用，默认不暴露。
- stdio MCP 不污染 stdout，不泄露 env，关闭不留子进程。
- SQLite 两个进程不能同时拥有同一 Session。
- 写文件后 receipt 前崩溃恢复为核查结果，不盲目重复。
- 浏览器构建完全不触发 Node driver 安装和导入。
