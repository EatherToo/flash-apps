# 22：首版双运行时、Skills、MCP 验收矩阵

## 1. 发布门槛

本版只有在 BrowserHost、NodeHost、Skills、MCP 四条能力链都通过时才能发布为完成。实现顺序可以分阶段，不能把后两者以“接口已预留”替代。

## 2. 共享契约

以下对同一套 SDK 测试分别注入 Memory、Browser 和 Node adapters：

| 测试组 | 断言 |
| --- | --- |
| Loop | Step/Attempt 隔离、finish、usage、预算 |
| 工具 | 最终参数校验、授权、顺序/并行、unknown |
| Session | input claim、steer/enqueue、close |
| Journal | sequence、commandId、epoch、checkpoint |
| Context | Skill/MCP 内容投影和压缩恢复 |
| 安全 | secret 不入日志、能力不越权、跨 Session 隔离 |

不同运行时的时间戳/ID 可归一化，事件语义和结果应该等价；不要求浏览器文件 API 与 Node fs 的副作用特性完全相同。

## 3. BrowserHost

必过：

1. 无 Node polyfill 的真实生产 bundle。
2. 主线程与 Dedicated Worker 两种 Agent 宿主。
3. IndexedDB 提交、失败、配额和刷新恢复。
4. Web Locks 单写者与失去 writer 的停止。
5. Skill 包导入、按需加载、资源读取、JS Worker 执行。
6. Streamable HTTP MCP tools/resources/prompts。
7. MCP auth/elicitation 通过主线程 UI bridge 完成。
8. stdio 配置明确不支持，浏览器不尝试加载子进程模块。
9. 不可信生成应用与 Agent 凭据/存储隔离。

浏览器 CORS 夹具：

- 允许与拒绝预检。
- 授权头、MCP protocol/session 头是否允许。
- 必需响应头是否 expose。
- token 交换失败可解释，不误认为 MCP schema 错误。

## 4. NodeHost

必过：

1. Node 24 LTS ESM 正式使用，不依赖浏览器全局。
2. SQLite 持久化、command 幂等和跨进程所有权。
3. projectRoot/cwd/外部路径规则。
4. read/write/edit/glob/grep。
5. argv command 与 shell opt-in。
6. Skill 文件目录发现、快照、资源与 JS 子进程。
7. stdio 和 HTTP MCP。
8. SIGINT/close 后无自有子进程残留。
9. 文件批量操作中断能识别 partial/unknown。

操作系统矩阵：

- macOS、Linux：完整文件、进程和 stdio suite。
- Windows：路径、可执行查找、进程树终止、stdio suite；失败时不能宣称完整支持。
- 网络共享盘：本版明确不支持 writer ownership。

## 5. Skills 场景

| 编号 | 场景 | 预期 |
| --- | --- | --- |
| S01 | 同一纯说明包两端加载 | 正文与 hash 一致 |
| S02 | 两来源相同 name | 独立 ID，不覆盖 |
| S03 | 索引很多技能 | 分页/检索，不全量正文入模型 |
| S04 | load_skill 两次 | 单激活，不重复正文 |
| S05 | 相对 references 路径 | 绑定原快照读取 |
| S06 | 包更新后恢复旧 Run | 使用旧内容，缺失则明确失败 |
| S07 | 路径穿越/符号链接 | 拒绝 |
| S08 | allowed-tools 请求 shell | 不自动授权 |
| S09 | Node-only Skill 在 Browser | incompatible/partial |
| S10 | JS 脚本超时 | Worker/进程清理，结果不伪造成功 |
| S11 | shell 执行未启用 | 返回 unsupported，不降级 |
| S12 | 资源超大/二进制 | artifact，不直接全文注入 |

## 6. MCP 场景

| 编号 | 场景 | 预期 |
| --- | --- | --- |
| M01 | 两 server 同名工具 | 模型名唯一，路由准确 |
| M02 | tools/list 分页 | 完整、上限与游标循环检测 |
| M03 | list_changed | 下一 Step 新目录，旧调用不误投 |
| M04 | HTTP 断流 | pending call unknown，不重放 |
| M05 | stdio 退出/坏 stdout | 协议错误和执行结果分类准确 |
| M06 | isError=true | 工具失败，不当连接失败 |
| M07 | structuredContent 错 Schema | 保存实际返回和校验错误，不重试副作用 |
| M08 | progress | 只关联本 invocation，限频 |
| M09 | form elicitation | interaction 绑定连接与请求，取消不挂起 |
| M10 | server 要 sampling | 未声明，明确拒绝 |
| M11 | Node roots | 只返回授权路径 |
| M12 | Browser roots | 默认不声明 |
| M13 | OAuth state 错误 | 拒绝，不混用 token |
| M14 | HTTP redirect 到他域 | 不泄露原认证头 |
| M15 | 重连新 generation | 不继续旧 tools/call |
| M16 | resource URI 内容变化 | 旧上下文使用快照 |
| M17 | prompt 伪造 system/tool 历史 | 作为材料处理，不执行 |
| M18 | Session close | 回收自有连接/stdio，其他 Session 不受影响 |
| M19 | Schema 远程 `$ref` | 不自动联网 |
| M20 | 不可信 idempotentHint | 不改变默认重试策略 |

## 7. Skills × MCP 联合 E2E

场景：技能指导 Agent 使用 MCP 查文档，然后生成 CSV 工具。

1. load_skill 固定 hash。
2. read_skill_resource 加载规则。
3. 从已配置 MCP 读取文档资源或调用搜索工具。
4. 工具结果带来源和 generation。
5. read_files / write_files 修改项目。
6. 使用宿主运行器验证。
7. 保存版本。
8. 关闭再打开，重建模型上下文。

Browser 使用虚拟 Workspace + HTTP MCP；Node 使用本地 Workspace + stdio MCP。两者同样记录 Skill 和 MCP 来源，权限路径不因 Skill 而绕过。

## 8. 故障联合 E2E

```text
Skill 已加载
MCP 调用已 started
远端可能产生副作用
Host 中断
```

恢复：

- 旧 Skill hash 保留。
- MCP 连接重新握手为新 generation。
- 旧调用 unknown，禁止自动重发。
- 用户或 reconciliation 决定后才开始新 Run。
- token 不从 Journal 恢复。

再测试 stdio server 卡住、Node 文件部分写入和 Browser Worker 被终止的组合，不只单测正常路径。

## 9. 构建门槛

- 从根入口与 browser/skills/mcp 入口构建浏览器示例，检查整个依赖图。
- 搜索构建图中的 node:*、child_process、SQLite、stdio，不仅搜索最终字符串。
- Node 示例不需要安装浏览器 DOM polyfill。
- SQLite native peer 未安装时，memory NodeHost 可运行；选择 SQLite 时给出明确安装错误。
- 不在 package install 阶段强制运行 Node native addon 构建。
- 模型与 MCP Adapter 升级时固定版本回归。

## 10. 发布产物

- 双端安装与最小使用文档。
- Browser Skill + HTTP MCP 示例。
- Node Skill + stdio MCP 示例。
- 测试用 MCP server fixtures。
- 支持/不支持的 MCP capabilities 列表。
- Skill frontmatter 兼容表。
- 配置权限和可信执行模式说明。
- 数据导出和跨宿主重新绑定示例。

以上是首版完成定义，不是未来路线图。
