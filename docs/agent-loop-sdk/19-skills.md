# 19：首版 Skills 子系统

## 1. 支持范围

Skills 首版提供可用闭环：

```text
配置来源 → 发现元信息 → 目录索引进入上下文
→ 用户显式激活或模型 load_skill
→ 固定内容快照 → 按需读资源 / 执行受控脚本
→ 记录版本与使用事实 → 恢复时重用同一版本
```

不是只增加一个 system prompt 字符串。技能说明、资源、脚本、来源与版本都要有稳定身份。

参考 Agent Skills 的 SKILL.md 格式。当前规范来源见 [官方规范](https://agentskills.io/specification)；实现阶段固定解析器兼容版本并保存规范夹具。

## 2. 格式

```text
csv-tools/
  SKILL.md
  references/
    csv-rules.md
  scripts/
    validate.mjs
  assets/
    example.csv
```

```md
---
name: csv-tools
description: 处理 CSV 的去重、校验与导出，在创建文件处理工具时使用。
license: MIT
compatibility: 纯说明可跨平台；validate.mjs 需要已配置的 JS 执行器。
metadata:
  version: "1.0.0"
---

先确认去重列与空值规则，再使用项目工具修改代码。
需要时读取 references/csv-rules.md。
```

支持必需 name / description 和标准可选 license、compatibility、metadata。实验性 allowed-tools 可以解析为能力请求提示，但不能据此自动批准权限。

不声称兼容所有产品私有 frontmatter（model、fork、agent 等）；未知字段保留为 inert metadata，并显示不支持的行为字段。

## 3. 来源

| 来源 | 浏览器 | Node |
| --- | --- | --- |
| 内置只读包 | 支持 | 支持 |
| 用户导入 ZIP / 目录包 | 支持，落 IDB | 支持，显式导入 |
| 显式技能根目录 | 不扫描任意本机目录 | 支持 |
| 项目 `.agents/skills` | 虚拟项目显式启用 | 默认候选，但未获项目信任前只读索引 |
| 用户技能目录 | 不隐式访问 | 必须配置或明确启用 |
| HTTP 远程包 | 用户显式导入，可选获取器 | 同左 |
| Skill 市场自动安装 | 不要求 | 不要求 |

不得自动执行安装脚本，也不通过扫描 cwd 以上所有目录收集未授权 Skill。

## 4. 接口

```ts
interface SkillSource {
  readonly id: string;
  discover(signal: AbortSignal): Promise<SkillDescriptor[]>;
  snapshot(ref: SkillRef, signal: AbortSignal): Promise<SkillSnapshot>;
  read(snapshotId: string, path: string, signal: AbortSignal): Promise<SkillResource>;
}

interface SkillDescriptor {
  id: string;                 // sourceId + package identity
  name: string;
  description: string;
  sourceId: string;
  trust: "bundled" | "user-approved" | "untrusted";
  compatibility: "compatible" | "partial" | "incompatible" | "unknown";
}

interface SkillSnapshot {
  snapshotId: string;
  skillId: string;
  contentHash: string;
  instructions: string;
  manifest: SkillMetadata;
  resources: readonly SkillResourceMetadata[];
}
```

metadata.version 不能替代内容 hash。来源同名冲突用命名空间区分，不能静默覆盖。UI 显示名称与来源，模型工具传 stable skillId。

## 5. 发现与索引

发现只读取受限大小的 frontmatter 和元信息，不把所有正文、references、assets 全部发送模型。

目录索引包含 id、name、description、兼容性、来源标识。超过索引 token 预算时由 list_skills 分页检索，不静默把大量 Skill 挤掉用户需求。

显式用户选择高于模型自选。模型基于描述选择 load_skill，不通过关键词匹配自动执行技能脚本。

## 6. 工具

| 工具 | 用途 | effect |
| --- | --- | --- |
| list_skills | 分页查询已配置来源 | read |
| load_skill | 固定快照并激活说明 | write（上下文变更） |
| read_skill_resource | 读取该快照的包内资源 | read |
| run_skill_script | 使用明确执行器运行包内脚本 | 按执行器，默认 write/external |

load_skill 和资源读取也走统一 executor、限额和 Journal。SkillManager 是唯一内容激活所有者，不由工具直接改 messages。

## 7. 激活顺序

```text
选定 skillId
→ source.snapshot
→ 校验包与兼容性
→ 持久化内容/资源快照或 content-addressed artifact
→ 提交 skill.activated
→ 返回 load_skill 工具结果
→ 下一 Step 的上下文贡献包含正文
```

避免正文重复发送：load_skill 的模型结果只确认版本与资源清单；正文作为下一 Step 唯一上下文贡献进入请求。显式用户激活则在该 Step 快照前提交并加入。

同 snapshot 重复加载返回原激活记录，不每步重复插入。停用通过 skill.deactivated 显式事实，不能回溯删除历史指令。

## 8. 信任与权限

Skill 正文是可用于指导 Agent 的用户/外部指令材料，优先级低于平台系统与用户明确约束；不是新的 system authority。

allowed-tools：

- 仅作为请求能力或限制的候选。
- 与 Host、Session 授权取交集。
- 不能扩大工具集合和权限。
- 不支持的表达式显示不兼容，不当作“允许全部”。

技能要求发送邮件、访问网络、运行 shell，仍必须经过对应授权和宿主支持检查。

## 9. 资源

包内路径使用 POSIX 相对路径，拒绝：

- `..`、绝对路径、Windows drive/UNC。
- 越界符号链接、未纳入快照的文件。
- 把 HTTP 链接当成本地资源自动请求。
- 大文件自动全文注入。

Node read 使用 realpath / 文件身份检查与大小上限。浏览器包导入处理路径穿越和压缩炸弹。

资源一旦读取，记录 content hash 和 artifactRef，恢复不依赖磁盘上同名文件仍未变化。二进制返回 ArtifactRef，不伪装为文本。

## 10. 脚本

```ts
interface SkillScriptExecutor {
  supports(runtime: string): boolean;
  execute(request: {
    snapshotId: string;
    scriptPath: string;
    runtime: string;
    args: readonly string[];
    input?: JsonValue;
    invocationId: InvocationId;
  }, ctx: ToolContext): Promise<ToolResult>;
}
```

Browser：

- 仅允许包内 JS，在独立运行壳 Worker 执行。
- 只有显式声明的平台数据接口。
- 不支持 Shell、Python、Node API。

Node：

- 首版 JS 子进程执行器可用，使用显式 argv 和 env allowlist。
- Shell 执行器另行 opt-in；Python 等解释器由调用方注册，不自动安装。
- 受控进程不等于 OS sandbox，按 [Node 宿主](21-node-host.md) 的 trusted/external-sandbox 模式配置。

执行前固定脚本 hash。不能读取快照 A 的说明，却执行磁盘上已经变化为 B 的脚本。

## 11. 更新与 Step 固定

文件变化或重新导入：

- 标记有新版本，更新目录描述。
- 当前 Step 继续旧快照。
- 默认已激活 Skill 在本 Run 固定。
- 用户/策略显式更新后记录新 snapshot，下一 Step 生效。

首版 Node 可用显式 refresh，不要求递归文件 watcher；MCP list_changed 则必须处理。避免 Skill watcher 与运行中更新引起 TOCTOU。

## 12. 事件

```text
skill.catalog.updated       来源目录版本，元信息引用
skill.activated             skillId、snapshotId、hash、激活来源
skill.deactivated           激活 ID、原因
skill.resource.read         snapshotId、路径、hash、artifactRef
skill.script.prepared       snapshotId、脚本 hash、执行器
```

实际脚本启动/结果仍使用通用 tool.started / tool.settled，不能在 Skills 私有日志里漏掉副作用。

读取失败通常作为工具错误；已加载的 required Skill 快照丢失时必须恢复 artifact 或停止，不能悄悄用最新磁盘内容替换。

## 13. 上限初值

| 项目 | 初值 |
| --- | --- |
| 单 SKILL.md | 64 KiB |
| 单目录索引 | 200 个条目，超出分页 |
| 同 Run 激活 Skill | 8 个 |
| 单资源展开 | 128 KiB，另受上下文预算 |
| 单包解压后总量 | 20 MiB |
| 包文件数量 | 500 |
| 脚本执行时间 | 30 秒，并受 Run deadline |
| 脚本输出 | 1 MiB，本体 artifact，模型只取摘要 |

这些上限不能因 Skill 自称可信而取消。

## 14. 首版验收

- 浏览器导入一个 Skill，索引可见、按需加载正文、读取资源、运行 JS。
- Node 从显式目录发现同一纯说明 Skill，行为与事件一致。
- Node 执行一个包内 JS 脚本，取消后清理进程。
- 同名不同来源不覆盖。
- 修改 Skill 后旧 Run 保持原 hash，恢复仍能读取原快照。
- 路径越界、符号链接逃逸、无效 frontmatter、超大包被拒绝。
- allowed-tools 无法提升权限。
- Browser 遇 Node-only Skill 显示不兼容，不调用本机命令。
