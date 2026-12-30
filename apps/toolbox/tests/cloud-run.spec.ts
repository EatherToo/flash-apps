import { expect, test } from "@playwright/test";
import { api, createProject, signUpAndVerify } from "./support/cloud-fixture";

const PASSWORD = "A-safe-e2e-password-123!";
const enabled = process.env.CLOUD_E2E_OPENSANDBOX === "1";

test.skip(!enabled, "需要本机 OpenSandbox Docker backend 与确定性模型夹具");

test("runs a real cloud Agent loop with OpenSandbox, observation recovery, cancel, model switch and isolation", async ({ browser, page }) => {
  test.setTimeout(180_000);
  await signUpAndVerify(page, "c3@example.com", PASSWORD);
  const project = await createProject(page, "C3 云端项目");
  await page.goto(`/projects/${project.id}/edit`);
  await expect(page.getByRole("heading", { name: "C3 云端项目" })).toBeVisible();

  await page.getByRole("combobox", { name: "选择云端模型" }).click();
  await page.getByRole("option", { name: "Fixture Chat" }).click();
  await page.getByLabel("修改应用的想法").fill("请生成 C3 云端应用并运行检查");
  await page.getByRole("button", { name: "发送修改想法" }).click();
  await expect(page.getByTestId("run-command-output")).toContainText("SANDBOX_CHECK_OK", { timeout: 90_000 });
  const firstRunId = await page.evaluate((id) => localStorage.getItem(`flash.cloud.activeRun.${id}`), project.id);
  expect(firstRunId).toBeTruthy();

  await page.reload();
  await expect(page.getByRole("heading", { name: "C3 云端项目" })).toBeVisible();
  await expect(page.getByTestId("run-command-output")).toContainText("SANDBOX_CHECK_OK", { timeout: 20_000 });
  const previewFrame = page.frameLocator('iframe[title*="草稿预览"]');
  await expect(previewFrame.getByRole("heading", { name: "C3 云端应用" })).toBeVisible({ timeout: 30_000 });
  const draft = await api<{ revisionId: string }>(page, `/api/cloud/projects/${project.id}/drafts/current`);
  expect(draft.status).toBe(200);
  expect(draft.body.revisionId).not.toBe(project.draftRevision);
  const draftRevisionId = draft.body.revisionId;

  await page.getByLabel("发布说明").fill("C3 首次发布");
  await page.getByRole("button", { name: "发布" }).click();
  await expect(page.getByRole("status")).toContainText("已发布版本 1");
  const releases = await api<{ releases: Array<{ id: string }> }>(page, `/api/cloud/projects/${project.id}/releases`);
  expect(releases.status).toBe(200);
  const releaseId = releases.body.releases[0]!.id;

  await page.getByRole("link", { name: "打开已发布版本" }).click();
  await expect(page).toHaveURL(new RegExp(`/apps/${project.id}$`));
  await expect(page.frameLocator('iframe[title*="版本 1"]').getByRole("heading", { name: "C3 云端应用" }))
    .toBeVisible();

  await page.goto(`/projects/${project.id}/edit`);
  await expect(page.frameLocator('iframe[title*="草稿预览"]').getByRole("heading", { name: "C3 云端应用" }))
    .toBeVisible();
  await page.getByLabel("修改应用的想法").fill("SLOW_CANCEL 请慢慢执行");
  await page.getByRole("button", { name: "发送修改想法" }).click();
  const stopButton = page.getByRole("button", { name: "停止生成" });
  await expect(stopButton).toBeVisible({ timeout: 15_000 });
  await expect.poll(
    () => page.evaluate((id) => localStorage.getItem(`flash.cloud.activeRun.${id}`), project.id),
    { timeout: 15_000 },
  ).toBeTruthy();
  const slowRunId = await page.evaluate((id) => localStorage.getItem(`flash.cloud.activeRun.${id}`), project.id);
  expect(slowRunId).toBeTruthy();
  await stopButton.click();
  await expect.poll(async () => {
    const response = await api<{ state: string }>(page, `/api/cloud/runs/${slowRunId}`);
    return response.body.state;
  }, { timeout: 20_000 }).toBe("cancelled");

  await page.getByRole("combobox", { name: "选择云端模型" }).click();
  await page.getByRole("option", { name: "Fixture Backup" }).click();
  await page.getByLabel("修改应用的想法").fill("MODEL_B_CONTINUE 继续对话");
  await page.getByRole("button", { name: "发送修改想法" }).click();
  await expect(page.getByText("模型 B 已继续完成对话。")).toBeVisible({ timeout: 30_000 });

  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  await signUpAndVerify(otherPage, "other@example.com", PASSWORD);
  for (const path of [
    `/api/cloud/projects/${project.id}`,
    `/api/cloud/projects/${project.id}/drafts/current`,
    `/api/cloud/projects/${project.id}/releases`,
    `/api/cloud/projects/${project.id}/app-data?scope=preview&generation=preview%3A${draftRevisionId}&key=note`,
    `/api/cloud/releases/${releaseId}`,
    `/api/cloud/runs/${firstRunId}`,
  ]) {
    const response = await api(otherPage, path);
    expect(response.status, path).toBe(404);
  }
  await otherContext.close();
});
