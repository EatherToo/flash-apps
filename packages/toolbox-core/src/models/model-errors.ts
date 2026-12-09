/** Presentation mapping; SDK error codes and durable run reasons stay unchanged. */
export function modelErrorText(message: string): string {
  if (message === "生成未完成：output_limit")
    return "模型输出达到长度限制，应用未发布。已提交的草稿仍保留，可提高最大输出长度或缩小本次需求后继续。";
  if (
    message.includes("ResponseIncompleteEvent") &&
    message.includes("incomplete_details") &&
    message.includes("length")
  ) {
    return "模型输出达到长度限制，网关未正确转换 Responses 的截断原因。已提交的草稿仍保留，应用未发布。可在模型服务高级设置中提高最大输出长度，或缩小本次需求后重试。";
  }
  return message;
}
export function runFailureText(result: {
  status: string;
  reason: string;
  error?: string | undefined;
}): string {
  if (result.reason === "model_request_timeout")
    return "单次模型请求超时，已停止等待。模型或网关未在请求时限内完成响应；已提交的草稿仍保留，没有发布新版本。";
  if (result.reason === "time_limit")
    return "本次生成达到总时限，已自动停止。已提交的草稿仍保留，可缩小本次需求后继续。";
  if (result.status === "cancelled")
    return "已停止生成。已提交的草稿修改仍保留，待处理需求已暂停。";
  if (result.error && /^(?:AbortError:\s*)?Aborted$/i.test(result.error))
    return "模型连接被中断，当前记录不足以确认是网关断开还是页面会话关闭。已提交的草稿仍保留，请检查后继续。";
  return modelErrorText(result.error ?? `生成未完成：${result.reason}`);
}
