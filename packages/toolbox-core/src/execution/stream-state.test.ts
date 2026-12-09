import { expect, it } from "vitest";
import { initialExecutionStream, reduceExecutionStream } from "./stream-state";

it("keeps a proposal until its durable commit and clears only the completed stream", () => {
  let state = initialExecutionStream();
  for (const value of [
    { type: "reasoning.summary", id: "r", delta: "Inspecting" },
    { type: "text", delta: "Updating files" },
    { type: "tool.start", id: "call", name: "write_files" },
    { type: "tool.delta", id: "call", delta: '{"files":[' },
  ])
    state = reduceExecutionStream(state, { type: "model.delta", value });
  expect(state).toMatchObject({
    text: "Updating files",
    reasoning: "Inspecting",
    tools: [{ id: "call", name: "write_files", argumentsText: '{"files":[' }],
  });
  state = reduceExecutionStream(state, {
    type: "model.delta",
    value: { type: "finish" },
  });
  expect(state.text).toBe("");
  expect(state.reasoning).toBe("");
  expect(state.tools).toHaveLength(1);
  state = reduceExecutionStream(state, { type: "committed" });
  expect(state.tools).toHaveLength(0);
  expect(reduceExecutionStream(state, { type: "reset" })).toEqual(
    initialExecutionStream(),
  );
});
it("ignores unrelated observations and bounds a streaming tool proposal", () => {
  let state = initialExecutionStream();
  state = reduceExecutionStream(state, {
    type: "model.delta",
    value: { type: "tool.start", id: "call", name: "write_files" },
  });
  state = reduceExecutionStream(state, {
    type: "model.delta",
    value: { type: "tool.delta", id: "call", delta: "x".repeat(300000) },
  });
  expect(state.tools[0]!.argumentsText).toHaveLength(262144);
  expect(
    reduceExecutionStream(state, {
      type: "model.delta",
      value: { type: "usage" },
    }),
  ).toBe(state);
});
