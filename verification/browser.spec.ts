import { expect, test } from "@playwright/test";
import { api, createProject, signUpAndVerify } from "../apps/toolbox/tests/support/cloud-fixture";

test("signs in to the cloud product and creates a project through the BFF", async ({ page }) => {
  await signUpAndVerify(page, "e2e@example.com", "A-safe-e2e-password-123!");
  const project = await createProject(page, "云端验证项目");
  const projects = await api<{ projects: Array<{ id: string; name: string }> }>(page, "/api/cloud/projects");
  expect(projects.status).toBe(200);
  expect(projects.body.projects).toMatchObject([{ id: project.id, name: "云端验证项目" }]);
  await page.goto("/");
  await expect(page.getByRole("link", { name: /云端验证项目/ })).toBeVisible();
});
