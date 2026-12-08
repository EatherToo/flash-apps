# 04：模型 Adapter、流式组装与重试

## 1. 模型层职责

模型层只负责：

- 能力检查、规范请求序列化。
- 凭据解析和网络传输。
- SSE / 协议事件解码。
- 流式组装、完成判断。
- 结构化错误与 usage 标准化。

不负责工具执行、用户授权、项目文件读写或 Session 队列。

## 2. 标准流事件

```ts
type ModelStreamEvent =
  | { type: "response.start"; responseId?: string }
  | { type: "text.start"; partId: string }
  | { type: "text.delta"; partId: string; delta: string }
  | { type: "text.end"; partId: string }
  | { type: "tool.start"; index: number; callId: string; name: string }
  | { type: "tool.arguments.delta"; index: number; delta: string }
  | { type: "tool.end"; index: number }
  | { type: "native.update"; value: NativeEnvelope }
  | { type: "usage"; mode: "delta" | "cumulative"; value: PartialUsage }
  | { type: "response.finish"; finish: Finish }
  | { type: "response.error"; error: SDKErrorData };
```

保留 content part 顺序；不能把所有文字合并到最前面再放工具调用。多个同时流式输出的工具使用稳定 index 和 callId 映射。

`response.finish` 是唯一语义终止事件。网络 EOF 只有在 Adapter 确认协议终止条件满足时才正常结束。

## 3. SSE 解析

`transport/sse.ts` 只处理 SSE framing：

- 使用增量 TextDecoder，处理多字节 UTF-8 跨包。
- 支持 LF、CRLF、空行事件分隔。
- 同一事件的多条 data 行按 SSE 规则拼接。
- 忽略注释心跳，保留 event/id/retry 字段供 Adapter 使用。
- 限制单事件大小和 pending buffer。
- 结束时 flush decoder 和最后事件。
- JSON 解析由 Provider Adapter 完成。

不能简单按每行 `data:` 解析后吞掉全部异常。协议错误需保留类别和有界诊断。

读取器在完成、失败、取消、消费者提前结束时都释放。只 releaseLock 不一定停止请求；需要取消 body 或上游 AbortController，并在 finally 清理。

## 4. 组装器

每个 Attempt 创建独立 accumulator：

```ts
interface ResponseAccumulator {
  apply(event: ModelStreamEvent): Observation[];
  finish(): AssembledResponse;
  abort(error: SDKErrorData): FailedAttempt;
}
```

内部维护：

- 有序内容 part。
- 工具原始参数文本。
- text/tool 字节数。
- Provider responseId。
- native 状态。
- usage 当前值与 completeness。
- finish / error 是否已经收到。

不保存所有重复快照。必要的诊断采用有界 ring buffer。

完成校验：

1. 有语义结束事件。
2. 没有冲突终止状态。
3. 没有超出内容限制。
4. 工具 framing 完整；参数 JSON 解析结果显式标为 valid / invalid。
5. 调用 ID 唯一；未知工具名作为单调用输入错误处理。
6. 结束原因允许本地执行工具。

未知工具、参数错误属于可反馈给模型的调用错误；不完整传输属于 attempt 失败，不应伪装成工具业务错误。

因此完整响应可以包含 invalid 参数调用：消息保留原始参数与解析错误，executor 不执行该调用，只提交校验失败结果供下一 Step 修正。不能因为某个工具参数无效，就重新执行同批已经正确完成的其他工具。

## 5. 截断

| 状态 | 模型文本 | 本地工具 |
| --- | --- | --- |
| stop，完整 | 可提交 | 无调用则结束 |
| tool_calls，完整 | 可提交 | 校验后可执行 |
| length | 保存为截断回复 | 全部禁止执行 |
| content_filter | 保存有限解释 | 禁止执行 |
| error / unknown / EOF 不完整 | 保存 attempt 诊断 | 禁止执行 |

对 length 的恢复策略，第一版返回明确限制结果，由用户继续或宿主发起受限修复 Run。后续可增加固定次数的截断修复，但不能无限重试同一 maxTokens。

## 6. Attempt 隔离

```text
step S
  attempt A1
    临时文字、失败、usage partial
  attempt A2
    临时文字、成功、usage complete
  assistant M（仅由 A2 产生）
```

观察事件携带 attemptId。UI 可以展示“请求失败，正在重试”，并折叠旧片段；不能把 A1 文本追加到 A2 成功内容。

成功消息中的 provider responseId、工具 ID 和签名状态只能来自同一 attempt。

## 7. 默认重试策略

自动重试前提：

- signal 未取消，deadline 未过。
- 未达到 maxAttemptsPerStep。
- 剩余费用预算允许。
- 错误类别允许。
- 没有已执行的客户端工具。
- Provider 的请求交付与服务端副作用语义允许。

| 错误 | 默认 |
| --- | --- |
| auth / invalid request / quota | 不重试 |
| rate_limit | 使用 Retry-After，受 delay 上限约束 |
| 服务过载 / 暂时 5xx | 有限重试 |
| 网络未发送 | 有限重试 |
| 已收到部分输出后断流 | 默认暂停并报告；可配置开启有限重试 |
| context overflow | 交给 context policy，不直接盲重试 |
| user cancel | 永不重试 |
| provider native tool 已可能执行 | 默认不自动重试 |

部分输出自动重试如果启用，仍必须隔离 attempt，并提示可能产生额外模型费用。

## 8. 重试等待

```ts
delay = min(maxDelay, max(providerRetryAfter, base * 2 ** retryIndex));
delay = boundedJitter(delay);
```

- 不能负数、NaN、Infinity。
- Retry-After 支持秒数和 HTTP 日期。
- 将 Provider 延迟限制在产品允许范围；超过 Run 剩余时间直接停止。
- Clock 注入，测试不使用真实长时间等待。
- 等待可 abort，并在成功或取消后移除监听器与 timer。
- 重试不会再次运行上下文 middleware 或改变工具快照。

## 9. 错误映射

HTTP 非成功响应：

- 保留 status、requestId、retry-after 的允许字段。
- 限制读取 error body 大小。
- error body 先解析供应商格式，再映射 category/code。
- headers 默认不完整记录，避免泄露认证与 Cookie。

流内 error 同样映射为 SDKError。若 Adapter 只认识部分事件，未知扩展可记录诊断；不能忽略明确的 error 与协议 finish。

## 10. Usage 与成本

对 Anthropic：初始 message_start 的输入用量与后续 message_delta 的输出用量分别合并；缓存字段按协议保存。

对 OpenAI：usage 可能在流末尾独立帧出现；choices 为空不等于整个事件应忽略。

每个 attempt 最终记录：

```text
purpose、provider、model、tokens、成本来源、完整性
```

失败时已经收到的用量不能丢失。未知总量会降低预算剩余量的可信度；默认保守地阻止自动无限继续，提供配置决定未知用量是否允许一次有限续跑。

价格表通过 CostEstimator 注入，包含版本；实际账单与估算不能混称。不同模型成本逐条相加，不用最后一个模型价格重算整个 Session。

## 11. 测试夹具

至少包含：

- UTF-8 与 JSON 在任意字节边界切包。
- 多行 data、心跳、CRLF。
- 多工具交错参数。
- input usage 在 start、output usage 在 delta。
- finish 后还有 usage。
- EOF 无 finish。
- SSE error。
- 第一 attempt 部分输出、第二 attempt 成功。
- tool JSON 有效但响应 length。
- Reader 取消和 timer 清理。

测试必须通过公共 Adapter 路径，而不仅测试单个事件解析函数。
