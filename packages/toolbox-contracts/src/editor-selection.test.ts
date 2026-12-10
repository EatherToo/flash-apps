import { expect, it } from "vitest";
import { editorSelectionSchema } from "./editor-selection";
import { runtimeRequestSchema } from "./runtime";
it("accepts only bounded protocol 2 selection DTOs without arbitrary DOM or input fields", () => {
  const message = { protocol: 2, type: "editor.selection", instanceId: crypto.randomUUID(), nonce: crypto.randomUUID(),
    payload: { viewport: { width: 390, height: 844 }, target: { tag: "button", role: "", label: "" }, bounds: { x: 10, y: 20, width: 40, height: 20 } } };
  expect(editorSelectionSchema.safeParse(message).success).toBe(true);
  for (const value of [
    { ...message, protocol: 1 }, { ...message, nonce: "" },
    { ...message, payload: { ...message.payload, html: "<body>private</body>" } },
    { ...message, payload: { ...message.payload, target: { ...message.payload.target, value: "password" } } },
    { ...message, payload: { ...message.payload, target: { ...message.payload.target, label: "x".repeat(161) } } },
    { ...message, payload: { ...message.payload, bounds: { ...message.payload.bounds, x: Infinity } } },
  ]) expect(editorSelectionSchema.safeParse(value).success).toBe(false);
  expect(runtimeRequestSchema.safeParse({ protocol: 1, instanceId: message.instanceId, requestId: "old", capability: "appData.read", method: "get", payload: { key: "x" } }).success).toBe(false);
});
