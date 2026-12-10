import { expect, it } from "vitest";
import { createRepairContext, mergeRepairPrompt } from "./repair-context";
it("classifies bounded, redacted error data and never offers model repair for platform failures", async () => {
  const problem = await createRepairContext({ projectId: "p", kind: "runtime", message: 'Failure at https://example.com/a?token=secret Authorization: Bearer private-secret sk-abcdefghijklmnop' });
  expect(problem.message).not.toContain("private-secret");
  expect(problem.message).not.toContain("token=secret");
  expect(problem.message).not.toContain("sk-abcdefghijklmnop");
  expect((await createRepairContext({ projectId: "p", kind: "runtime", message: "HTTP 401" })).kind).toBe("credentials");
  const prompt = mergeRepairPrompt("原有需求", problem);
  expect(prompt).toContain("原有需求");
  expect(prompt).toContain("引用");
  expect(mergeRepairPrompt(prompt, problem)).toBe(prompt);
  expect(problem.fingerprint).toBe((await createRepairContext({ projectId: "p", kind: "runtime", message: 'Failure at https://example.com/a?token=secret Authorization: Bearer private-secret sk-abcdefghijklmnop' })).fingerprint);
  const json = await createRepairContext({ projectId: "p", kind: "runtime", message: '{"api_key":"never-show-key","encrypted_content":"never-show-reasoning"}' });
  expect(json.message).not.toContain("never-show");
});
