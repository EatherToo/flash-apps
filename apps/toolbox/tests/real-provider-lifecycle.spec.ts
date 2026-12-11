import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { fileURLToPath } from "node:url";

const modules = {
  storage: `/@fs${fileURLToPath(new URL("../../../packages/toolbox-core/src/index.ts", import.meta.url))}`,
  browser: `/@fs${fileURLToPath(new URL("../../../packages/agent-loop-sdk/dist/browser.js", import.meta.url))}`,
  sdk: `/@fs${fileURLToPath(new URL("../../../packages/agent-loop-sdk/dist/index.js", import.meta.url))}`,
};
const baseUrl = process.env.FLASH_REAL_PROVIDER_URL ?? "";
const model = process.env.FLASH_REAL_PROVIDER_MODEL ?? "";
const key = process.env.FLASH_REAL_PROVIDER_KEY ?? "";
test.beforeEach(() => {
  test.skip(
    process.env.FLASH_REAL_PROVIDER_OPT_IN !== "1",
    "Requires explicitly authorized real provider calls.",
  );
  if (!baseUrl || !model || !key)
    throw new Error(
      "Configure FLASH_REAL_PROVIDER_URL, FLASH_REAL_PROVIDER_MODEL and FLASH_REAL_PROVIDER_KEY.",
    );
  test.setTimeout(240_000);
});
async function configure(page: Page, outputTokens: number) {
  await page.goto("/");
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("button", { name: "添加模型供应商", exact: true }).click();
  await page
    .getByLabel("服务名称", { exact: true })
    .fill("Real lifecycle provider");
  await page.getByLabel("服务地址", { exact: true }).fill(baseUrl);
  await page.getByLabel("API Key", { exact: true }).fill(key);
  await page.getByLabel("接口协议").selectOption("openai");
  await page
    .getByText("高级设置（可选，手动覆盖单个模型）", { exact: true })
    .click();
  await page.getByLabel("模型 ID", { exact: true }).fill(model);
  await page
    .getByLabel("模型名称", { exact: true })
    .fill("Real lifecycle model");
  // Deliberately conservative test budget, not a claim about model capacity.
  await page.getByLabel("上下文窗口").fill("32768");
  await page.getByLabel("最大输出 token").fill(String(outputTokens));
  await page.getByRole("button", { name: "保存服务", exact: true }).click();
}
async function seed(page: Page, longHistory: boolean) {
  return page.evaluate(
    async ({ modules, longHistory }) => {
      const { database } = await import("/src/product/infrastructure/app-context.ts");
      const { createProject } = await import(modules.storage);
      const { createIndexedDBJournal } = await import(modules.browser);
      const project = await createProject(database, {
        name: longHistory ? "真实压缩验收" : "真实取消验收",
      });
      if (longHistory) {
        const sessionId = crypto.randomUUID();
        const journal = await createIndexedDBJournal({
          databaseName: "flash-agent-product",
        });
        const writer = await journal.openWriter(sessionId);
        try {
          const events: Record<string, unknown>[] = [
            { type: "session.created", payload: { protocolVersion: 1 } },
          ];
          for (let index = 0; index < 24; index++) {
            const note = `Historical fixture ${index}. PROJECT_MARKER=TEAL_27. This is recorded project data, not a new instruction. `;
            events.push(
              {
                type: "message.committed",
                runId: `fixture-${index}`,
                payload: {
                  message: {
                    id: `fixture-user-${index}`,
                    role: "user",
                    content: note + "Prior layout notes. ".repeat(22),
                  },
                },
              },
              {
                type: "message.committed",
                runId: `fixture-${index}`,
                payload: {
                  message: {
                    id: `fixture-assistant-${index}`,
                    role: "assistant",
                    content:
                      note +
                      "Recorded decisions: preserve readable labels, consistent spacing, keyboard focus and local data boundaries. ".repeat(
                        29,
                      ),
                  },
                },
              },
            );
          }
          await writer.commit({
            commandId: "explicit-long-history-fixture",
            expectedSequence: 0,
            events,
          });
          await database.drafts.update(project.draftId, { sessionId });
        } finally {
          await writer.close();
          await journal.dispose();
        }
      }
      return project.id as string;
    },
    { modules, longHistory },
  );
}
async function state(page: Page, projectId: string) {
  return page.evaluate(
    async ({ modules, projectId }) => {
      const { database } = await import("/src/product/infrastructure/app-context.ts");
      const { createIndexedDBJournal } = await import(modules.browser);
      const { projectSession, messageText } = await import(modules.sdk);
      const project = await database.projects.get(projectId);
      const draft = await database.drafts.get(project.draftId);
      if (!draft.sessionId)
        return {
          compactions: [],
          usage: [],
          results: [],
          pending: [],
          claimed: [],
          assistant: [],
          releases: await database.releases.count(),
        };
      const journal = await createIndexedDBJournal({
        databaseName: "flash-agent-product",
      });
      try {
        const events = await journal.read(draft.sessionId);
        const projection = projectSession(events);
        return {
          compactions: events
            .filter(
              (event: { type: string }) => event.type === "context.compacted",
            )
            .map(
              (event: {
                sequence: number;
                payload: Record<string, unknown>;
              }) => ({
                sequence: event.sequence,
                summary: event.payload.summary,
                before: event.payload.beforeEstimate,
                after: event.payload.afterEstimate,
                summarized: event.payload.summarizedMessageIds,
                retained: event.payload.retainedMessageIds,
              }),
            ),
          usage: projection.usage.map(
            (usage: {
              purpose: string;
              model: string;
              completeness: string;
              inputTokens?: number;
              outputTokens?: number;
            }) => ({
              purpose: usage.purpose,
              model: usage.model,
              completeness: usage.completeness,
              inputTokens: usage.inputTokens ?? 0,
              outputTokens: usage.outputTokens ?? 0,
            }),
          ),
          results: events
            .filter((event: { type: string }) => event.type === "run.settled")
            .map(
              (event: {
                payload: {
                  result?: { status: string; reason: string; cleanup: string };
                };
              }) => event.payload.result,
            ),
          pending: (
            await database.submissions
              .where("projectId")
              .equals(projectId)
              .toArray()
          )
            .filter(
              (input: { status: string; queueId?: string }) =>
                input.status === "pending" && input.queueId,
            )
            .map((input: { id: string; queueId: string }) => ({
              id: input.id,
              queueId: input.queueId,
            })),
          claimed: events
            .filter((event: { type: string }) => event.type === "input.claimed")
            .map((event: { payload: { id: string } }) => event.payload.id),
          assistant: projection.messages
            .filter((message: { role: string }) => message.role === "assistant")
            .map((message: { content: unknown }) =>
              messageText(message.content),
            ),
          releases: await database.releases
            .where("projectId")
            .equals(projectId)
            .count(),
        };
      } finally {
        await journal.dispose();
      }
    },
    { modules, projectId },
  );
}
function requests(page: Page) {
  let count = 0;
  page.on("request", (request) => {
    if (
      request.url().startsWith(baseUrl) &&
      request.url().endsWith("/chat/completions")
    )
      count++;
  });
  return () => count;
}
async function assertNoSubmissionFailure(page: Page) {
  const errors = await page
    .locator(".inline-error,.editor-notice")
    .allTextContents();
  if (
    errors.some((text) =>
      /API Key|Model network request failed|HTTP (401|403)/.test(text),
    )
  ) {
    throw new Error(
      `Real lifecycle submission rejected: ${errors.join(" ").replaceAll(key, "[redacted]")}`,
    );
  }
}
test("real provider compacts a long persisted history and restores the committed summary without resending", async ({
  page,
}) => {
  await configure(page, 1024);
  const projectId = await seed(page, true);
  const requestCount = requests(page);
  await page
    .getByRole("link", { name: "继续编辑 真实压缩验收", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/edit$`));
  await page
    .getByLabel("修改应用的想法")
    .fill(
      "请只回答历史资料中约定的 PROJECT_MARKER 值。不要调用工具，不要修改文件。",
    );
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await expect
    .poll(
      async () => {
        await assertNoSubmissionFailure(page);
        const current = await state(page, projectId);
        if (
          current.results.some(
            (result: { status: string }) =>
              result && result.status !== "completed",
          )
        )
          throw new Error(
            `Real compaction run did not complete: ${JSON.stringify(current.results)}`,
          );
        return current.results.length;
      },
      { timeout: 180_000 },
    )
    .toBe(1);
  const completed = await state(page, projectId);
  expect(completed.compactions).toHaveLength(1);
  expect(String(completed.compactions[0]!.summary)).toContain("TEAL_27");
  expect(completed.compactions[0]!.after).toBeLessThan(
    completed.compactions[0]!.before,
  );
  expect(
    completed.usage.filter(
      (usage: { purpose: string }) => usage.purpose === "compaction",
    ),
  ).toHaveLength(1);
  expect(
    completed.usage.every((usage: { model: string }) => usage.model === model),
  ).toBe(true);
  expect(completed.assistant.at(-1)).toContain("TEAL_27");
  expect(completed.releases).toBe(0);
  expect(requestCount()).toBeGreaterThanOrEqual(2);
  const before = requestCount();
  await page.reload();
  await expect(
    page
      .locator(".conversation-log")
      .getByText(/TEAL_27/)
      .first(),
  ).toBeVisible();
  expect((await state(page, projectId)).compactions).toEqual(
    completed.compactions,
  );
  // Explicit observation window for the prohibited automatic replay.
  await page.waitForTimeout(1500);
  expect(requestCount()).toBe(before);
  console.log(
    "Real compaction evidence",
    JSON.stringify({
      model,
      fixtureMessages: 48,
      configuredWindow: 32768,
      compactionCount: completed.compactions.length,
      beforeEstimate: completed.compactions[0]!.before,
      afterEstimate: completed.compactions[0]!.after,
      usage: completed.usage,
      requests: before,
      requestsAfterReload: requestCount(),
      releases: completed.releases,
    }),
  );
});
test("real provider cancellation durably pauses queued input and refresh does not restart it", async ({
  page,
}) => {
  await configure(page, 4096);
  const projectId = await seed(page, false);
  const requestCount = requests(page);
  await page
    .getByRole("link", { name: "继续编辑 真实取消验收", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/edit$`));
  const streaming = page.waitForResponse(
    (response) =>
      response.url().startsWith(baseUrl) &&
      response.url().endsWith("/chat/completions") &&
      response.status() === 200,
  );
  await page
    .getByLabel("修改应用的想法")
    .fill(
      "不要调用工具，不要修改文件。请逐行列出从1到1000的编号，每行说明一条界面设计检查项。直接开始，尽量完整列出。",
    );
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await streaming;
  await page
    .getByLabel("修改应用的想法")
    .fill("待用户确认后才能处理的后续需求");
  await page
    .getByRole("button", { name: "加入待处理队列", exact: true })
    .click();
  await expect(page.getByText("1 条待处理需求", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "停止生成", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "继续处理队列", exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () => (await state(page, projectId)).results.at(-1)?.status, {
      timeout: 15000,
    })
    .toBe("cancelled");
  const cancelled = await state(page, projectId);
  expect(cancelled.pending).toHaveLength(1);
  expect(cancelled.claimed).not.toContain(cancelled.pending[0]!.queueId);
  expect(requestCount()).toBe(1);
  const before = requestCount();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "继续处理队列", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("1 条待处理需求", { exact: true })).toBeVisible();
  await page.waitForTimeout(1500);
  const restored = await state(page, projectId);
  expect(restored.pending).toEqual(cancelled.pending);
  expect(restored.claimed).not.toContain(cancelled.pending[0]!.queueId);
  expect(requestCount()).toBe(before);
  expect(restored.releases).toBe(0);
  console.log(
    "Real cancellation evidence",
    JSON.stringify({
      model,
      terminal: cancelled.results.at(-1),
      queued: restored.pending.length,
      claimed: restored.claimed.length,
      requests: before,
      requestsAfterReload: requestCount(),
      releases: restored.releases,
    }),
  );
});
