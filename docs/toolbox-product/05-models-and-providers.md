# 05 · 模型目录、连接与凭据

## 1. 模型身份与能力

菜单中的一项由 `providerId + modelId` 唯一标识，不以显示名作请求参数：

```ts
interface ModelDescriptor {
  providerId: string;
  modelId: string;
  displayName: string;
  capabilities: {
    text: boolean;
    images: boolean | 'unknown';
    tools: boolean | 'unknown';
  };
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  imageLimits?: { maxImages?: number; maxBytes?: number };
  pricing?: { inputPerMillion: number; outputPerMillion: number };
  source: 'curated' | 'provider' | 'manual';
  verifiedAt?: number;
  available: boolean;
}
```

模型列表来源按优先级：

1. 产品维护的适配/能力配置。
2. Provider 的模型目录接口，作为 ID 发现，不盲信它声明的能力。
3. 用户手动输入模型 ID，附带“能力尚未确认”状态。

供应商 `/models` 列表不必提供上下文窗口和视觉/工具能力；缺少数据不能编造。能回答文本不等于能进行本产品的工具式生成。

## 2. 首次接入与配置入口

主界面不扩展设置侧栏：

- 未配置时模型菜单显示“连接模型服务”；打开设置的模型供应商列表，点击“添加模型供应商”进入表单。已有供应商按行展示名称、当前页凭据状态及编辑/删除操作；本地数据放在独立设置分类中。返回列表会丢弃未保存的表单输入。
- 字段包括 Provider 类型、base URL、API Key 与模型目录刷新。
- 用户修订：默认协议为 **OpenAI Responses API**，填写端点和 Key 后保存即读取 `/models` 并配置全部模型 ID/名称；没有显示名时使用 ID，不要求用户逐个添加。Chat Completions、Anthropic 作为显式可选协议，已有配置不自动改协议。
- 单模型 ID、名称、图片/工具开关和限额收进可选高级设置。目录未返回限额时使用明确的产品默认预算（上下文 128000、最大输出 16384），不把它标成服务已验证的实际容量；能力缺省按生成配置启用，可在高级设置关闭，错误时不自动切换付费模型。
- 供应商编辑页展示可搜索的模型清单，支持逐项勾选、全部显示和全部隐藏，勾选即时保存。Provider 的可选 `hiddenModelIds` 为模型选择列表的排除项，省略或空数组表示全部显示；刷新目录与编辑连接字段保留排除项。隐藏不删除模型配置、不改变当前选择或正在运行的会话，只影响 Composer 菜单中的可选项；没有可见模型的供应商不显示分组。
- 测试连接由用户触发。先验证格式和端点，若做实际模型测试，应提示可能产生少量费用。
- 模型目录 fetch 支持超时、取消和刷新；失败可手动选择已验证模型，不把过期目录当实时状态。
- Composer 的模型入口只显示模型名称，不显示供应商或协议标签；模型选择弹层按 Provider 分组，每项只显示模型名称和选中标记。模型 ID、能力和凭据状态不作为二级文字展示；能力仍参与禁用判断，原因通过悬停提示和可访问性描述提供，不提供推理强度。
- 页面会话内共享最近选择；已发送消息和每个 Run 保存自己的 provider/model 引用，不能按当前选择重写历史。

配置弹层继续用 Radix Dialog，分类用 Radix Tabs；较复杂的 Provider 字段用 React Hook Form + Zod resolver 校验、提交与错误状态。模型菜单用 Radix Popover + cmdk 管理搜索、分组与键盘选择，不手写 combobox 焦点/键盘系统。聊天 Composer 不再额外套另一套 RHF 输入状态，以免出现两份输入草稿。

## 3. 当前 SDK 与适配策略

SDK 提供 `OpenAIResponsesProvider`（默认）、`OpenAIChatProvider`（Chat Completions）和 `AnthropicProvider`；产品按协议实例化相应类。Responses 使用 `/responses`、规范 input/function_call/function_call_output、`store:false`、encrypted reasoning 原生回放及 SSE 终态，不通过另一套 Agent Loop 接入。不能仅因为响应字段接近就声称支持任意兼容服务。

不为接入 assistant-ui 而加入第二套 AI SDK/模型循环；新增 Responses 适配复用 SDK SSE、规范事件与现有重试/压缩/工具执行边界。目录接口使用原生 fetch + AbortController；没有实际远端缓存需求前不引入一份 Query cache 镜像本地设置。

产品 adapter factory 把已核实的 `supportsImages`、contextWindowTokens 和 API 配置传入 SDK。必须有工具能力才能进入应用生成；纯文本模型不能悄悄退化成无法写工作区的聊天。

SDK SessionOptions 固定持有 model/modelId，现有 Session 没有公共 `setModel`：

- 同模型继续使用当前 Session。
- 空闲时切换模型：关闭旧 Session 后用 `openSession` 在同一 sessionId 上换 Adapter/modelId，校验原生历史跨 Provider 兼容；必要时转换为规范消息。
- 历史不兼容则建立新的 Session，附当前草稿、需求摘要和显式关联；不能抛弃项目文件，也不能把旧 Provider 的 native payload 原样发给新 Provider。
- 运行中禁用更改当前 Run 的模型；输入区选择可用于下一条排队输入。
- 选择变化重新计算图片能力、窗口和 token 预算，保留附件让用户处理，不静默压成文本。

## 4. 凭据管理

首版默认用户自带 Key：

- Key 默认只存在平台内存与受信 Agent Worker，跨标签页不通过 BroadcastChannel 广播。
- 刷新后需要重新输入 Key；草稿与会话仍可恢复，等待凭据就绪再启动请求。
- 若以后提供“记住凭据”，必须单独说明同源脚本可读取的风险；IndexedDB 中加密但解密 Key 同样在前端不构成可靠保险箱。
- 凭据不进入 URL、项目文件、Release、导出包、日志、模型上下文或运行 iframe。
- `apiKey` resolver 按请求读取 CredentialVault，而不是把 Key 放 Zustand persist 或工具参数。
- 用户 API Key 只发给明确确认的 Provider URL；修改域名后重新确认，不把旧 Key 自动发往新主机。
- base URL 只接受 HTTPS，开发态 localhost 例外；拒绝内嵌用户名密码、`file:`/`javascript:` 等协议，浏览器请求不附带平台 Cookie。托管代理不能接受任意转发目标，需服务端目的地址白名单及重定向检查。

托管付费模式使用受认证模型代理，Key 在服务端，浏览器只有用户会话。代理需限流、预算、CORS 和日志脱敏，不实现开放转发 URL 参数。

## 5. 失败、重试与预算

| 故障 | 行为 |
| --- | --- |
| 401/403 | 停止并要求检查凭据/权限，不循环重试 |
| 模型不存在 | 刷新目录或重新选择，不自动改到另一个付费模型 |
| CORS | 说明浏览器直连不被允许，提供受信代理配置建议 |
| 429/短暂 5xx | 使用 SDK 有界退避，显示等待，可停止 |
| 流中断 | 按 SDK 完整性和工具收据恢复，不重复执行未知写操作 |
| token 窗口不足 | 自动压缩或说明上下文限制；不删掉当前需求 |

服务返回的合法限额优先采用；未返回时自动配置使用明确未验证的产品默认预算，可按实际能力修改。默认预算不是实际模型容量保证，上下文超限走压缩/错误边界，不删除当前输入。

产品限制比 SDK 通用默认更收敛，例如 12 主调用、40 工具调用、180 秒/Run 为初始上限。USD 预算只有在配置价格估算器时启用，SDK 也要求相应估算策略；未知价格显示“费用未知”，不显示虚假 0 元。

每个请求记录模型、用途、用量完整度、取消/超时原因，不保留 Key 和完整敏感请求。
