import { expect, it } from "vitest";
import { modelErrorText, runFailureText } from "./models/model-errors";
it("explains a gateway's invalid Responses incomplete reason instead of exposing its validation dump", () => {
  const raw =
    "1 validation error for ResponseIncompleteEvent response.incomplete_details.reason Input should be 'max_output_tokens' or 'content_filter' [type=literal_error, input_value='length', input_type=str]";
  expect(modelErrorText(raw)).toContain("输出长度");
  expect(modelErrorText(raw)).toContain("未发布");
  expect(modelErrorText(raw)).not.toContain("literal_error");
  expect(modelErrorText("Aborted")).toBe("Aborted");
  expect(modelErrorText("生成未完成：output_limit")).toContain("输出长度");
});
it("uses the durable stop reason before a generic Aborted error", () => {
  expect(
    runFailureText({
      status: "stopped",
      reason: "model_request_timeout",
      error: "Aborted",
    }),
  ).toContain("单次模型请求超时");
  expect(
    runFailureText({
      status: "stopped",
      reason: "time_limit",
      error: "Aborted",
    }),
  ).toContain("总时限");
  expect(
    runFailureText({
      status: "cancelled",
      reason: "user_cancelled",
      error: "Aborted",
    }),
  ).toContain("已停止生成");
  expect(
    runFailureText({
      status: "failed",
      reason: "model_error",
      error: "Aborted",
    }),
  ).toContain("连接被中断");
  expect(
    runFailureText({
      status: "failed",
      reason: "model_error",
      error: "Aborted",
    }),
  ).not.toContain("你已");
});
