# 12：安全、隐私与信任边界

## 1. 威胁模型

信任：

- SDK、宿主注册的工具实现。
- 平台固定指令和权限策略。
- 经审核的静态 Runtime Shell。

不信任：

- 模型输出，包括生成代码和工具参数。
- 导入项目、文件、工具结果中的自然语言。
- 不可信 iframe / Script Worker 发出的消息。
- 远端模型和 API 返回的错误内容。

同源平台 XSS 可以突破浏览器内凭据保护。隔离运行域降低生成代码风险，但不能替代平台自身的 XSS 防护。

Node trusted-host 模式同样不抵御有权限的本机进程；cwd、工具权限与 MCP roots 都不是 OS 沙箱。执行不可信 Node Skill/命令需要外部隔离 backend。

## 2. 安全边界

Loop SDK 负责：

- 参数校验、授权调用、执行状态、预算。
- 防止未完成模型回复触发工具。
- 管理取消与未知结果。
- 规范消息与诊断脱敏。

宿主负责：

- 生成代码 sandbox、CSP、独立 origin。
- 文件、网络和持久数据能力代理。
- Worker 终止与运行资源限制。
- 模型凭据与代理访问控制。

工具注册表是信任边界。不能让模型通过普通工具调用注册任意宿主 JS 函数。

## 3. Prompt Injection

应对分层：

1. 数据来源显式标注。
2. 外部内容不成为 system message。
3. 工具可用范围由宿主固定。
4. 授权依据最终参数，不依赖模型解释。
5. 危险能力默认缺省。

“忽略文件里的指令”之类 system prompt 只能降低误用概率，不能保证安全。

## 4. 参数边界

- 严格 JSON Schema，限制深度、属性数、数组长度和字符串字节数。
- 工具名、调用 ID 和 invocation 映射唯一。
- 禁止 prototype pollution 相关键进入普通对象合并。
- 路径进行规范化、白名单与项目归属校验。
- 参数 prepare 后重新验证并冻结。
- 授权通过后禁止改变参数。
- 动态资源分类使用同一份最终参数。

在 SDK 中通过定义良好的对象构造和 Map 使用减少危险 merge。不要直接 `Object.assign` 任意模型输入到执行配置。

## 5. 凭据

- 凭据不进入 canonical request、Journal、tool context、artifact 和诊断导出。
- CredentialResolver 返回值只用于发送请求。
- 错误 body 和 headers 按 allowlist 提取。
- NativeEnvelope 可能包含续接凭据性质的 token，默认视为敏感数据。
- 模型 Key 不传给生成应用或 Script Worker。
- 模型代理共享密钥不下发浏览器。

如用户选择保存 Key，应说明本机存储范围与删除方式。前端加密不能抵御同源恶意脚本；不得描述为密钥保险箱。

## 6. 权限

工具授权的至少四个维度：

```text
Session / project
工具名称与版本
最终参数与资源范围
授权有效期
```

用户答案绑定 requestId、runId、invocationId，避免旧弹窗批准新的调用。

权限拒绝后不自动更换名称相似的工具绕过限制。策略可限制相同 denied 调用反复出现，避免模型循环弹窗。

## 7. Runtime 消息

不透明 sandbox origin 的消息可能 origin=null，因此：

- 用持有的 iframe.contentWindow 验证握手来源。
- 为每个 runtime generation 建立独立 MessageChannel。
- 持有不可预测的 run token。
- 校验协议版本、方法、参数和大小。
- 废弃 runtime 后关闭端口，拒绝旧 token。
- 不根据调用方传入的 projectId 直接选数据库 namespace。

这些要求由 RuntimeBridge / 产品层执行，SDK 工具只调用可信 bridge。

## 8. 资源耗尽

必须分别限制：

- 模型输入输出与 attempt 数。
- 工具调用数与并发。
- 观察队列与日志。
- JSON 参数大小和深度。
- artifact 容量。
- Run 时间。
- Runtime Worker 输入输出与执行时间。

浏览器不能可靠对单个 JS Worker设置硬内存配额。文档与 UI 不承诺任意恶意代码都能被无损控制。

## 9. 导入与恢复

导入 Session / 项目包：

- Schema 校验与格式版本检查。
- 拒绝路径穿越、压缩炸弹和超限内容。
- 不自动执行工具。
- 不恢复原授权为有效授权。
- 不继承源设备 writer epoch。
- 不恢复为“当前正在运行”，而是待检查状态。

导入的 Journal 可用于查看与测试回放；继续执行前需要新 Session 身份或明确分支，以及宿主授权。

## 10. 隐私

上传模型的数据应可解释：

- 哪些代码文件。
- 哪些用户主动附加数据。
- 哪些工具结果。
- 是否包含历史摘要。

默认不自动把全部用户文件、应用数据和历史脚本输入发送模型。

用户删除 Session 时，明确删除范围：Journal、checkpoint、索引和不再被引用的 artifact。共享 artifact 需要引用计数或 reachability 检查。

## 11. 安全验收

至少验证：

- 无效或截断工具参数不会执行。
- 授权参数与执行参数一致。
- Session A Hook 不影响 B。
- runtime 无法拿到模型 Key、平台存储或其他项目数据。
- 旧 writer / runtime token 无法继续写入。
- 诊断导出不包含认证头和密钥。
- 导入包不会触发模型请求或工具执行。

安全规则必须有行为测试，不能仅由提示词或代码注释声明。

## 12. Skills / MCP / Node 专项

- Skill frontmatter、allowed-tools、脚本和 MCP annotations 一律不能自动提升权限。
- Skill 内容固定 hash，路径解析独立于 cwd；Node 防 symlink 越界，Browser 防包路径穿越。
- MCP server 配置是可信宿主输入；项目配置的 command 激活前需项目信任准入。
- stdio env 仅传 allowlist 和显式 credential ref，不传整份 process.env。
- MCP resources/prompts 是远端材料，不构造伪造 system/tool history。
- MCP OAuth state、PKCE verifier、refresh token 和敏感 elicitation 答案不写普通日志。
- HTTP token 不跨 origin 重定向传播。
- Node 命令使用 argv；shell 是单独 opt-in，参数 JSON 编码不等于 shell 转义。
- Node 多文件写入和外部工具取消没有通用 rollback；恢复保持 unknown/partial。
- 两端的工具来源、凭据、Skills 激活和 MCP 连接不能跨 Session 混用。
