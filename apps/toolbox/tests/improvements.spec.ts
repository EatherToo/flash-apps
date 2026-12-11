import { expect, test } from "./browser-fixtures";
import type { Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { configureFixtureProvider } from "./support/provider-fixture";
import { loadedBrowserModuleUrl } from "./support/browser-modules";
const core = `/@fs${fileURLToPath(new URL("../../../packages/toolbox-core/src/index.ts", import.meta.url))}`;
async function configure(page: Page) {
  await configureFixtureProvider(page, { name: "Improvement fixture", modelName: "Improvement model", checkImages: true });
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "新建应用", exact: true }).click();
  await expect(page).toHaveURL(/\/new$/);
  await expect(page.getByLabel("创建应用的想法")).toBeVisible();
}
async function generate(page: Page, idea = "改进验收") {
  await configure(page);
  await page.getByLabel("创建应用的想法").fill(idea);
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeEnabled();
}
async function imageFile(page: Page, name = "reference.png") {
  const data = await page.evaluate(() => {
    const canvas = document.createElement("canvas"); canvas.width = 200; canvas.height = 120;
    const context = canvas.getContext("2d")!; context.fillStyle = "#eee"; context.fillRect(0, 0, 200, 120);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  return { name, mimeType: "image/png", buffer: Buffer.from(data, "base64") };
}
async function addImage(page: Page, name = "reference.png") {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加图片", exact: true }).click();
  await (await chooser).setFiles(await imageFile(page, name));
}
async function delayAgentSessionCreation(page: Page, initiallyReleased = false) {
  await page.addInitScript((initiallyReleased) => {
    const NativeWorker = window.Worker;
    const heldReplies: Array<() => void> = [];
    const gate = {
      captured: 0,
      released: initiallyReleased,
      terminated: 0,
      starts: 0,
      leaseReleaseTerminations: [] as number[],
      hold() { gate.released = false; gate.captured = 0; },
      release() {
        gate.released = true;
        for (const deliver of heldReplies.splice(0)) deliver();
      },
    };
    Object.assign(window, { agentCreationGate: gate });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === "writers" && value?.owner === "")
        gate.leaseReleaseTerminations.push(gate.terminated);
      return key === undefined ? put.call(this, value) : put.call(this, value, key);
    };
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes("agent.worker")) return;
        const terminate = this.terminate.bind(this);
        this.terminate = () => { gate.terminated++; terminate(); };
        let creationId: string | undefined;
        const post = this.postMessage.bind(this);
        this.postMessage = (message, transfer) => {
          if (message?.method === "session.create") creationId = message.id;
          if (message?.method === "session.start") gate.starts++;
          if (transfer === undefined) post(message);
          else post(message, transfer);
        };
        const add = this.addEventListener.bind(this), remove = this.removeEventListener.bind(this);
        const wrappers = new Map<EventListenerOrEventListenerObject, EventListener>();
        this.addEventListener = (type, listener, options) => {
          if (type !== "message" || !listener) { add(type, listener, options); return; }
          const wrapped: EventListener = (event) => {
            const deliver = () => {
              if (typeof listener === "function") listener.call(this, event);
              else listener.handleEvent(event);
            };
            const data = (event as MessageEvent).data;
            if (!gate.released && data?.id === creationId && data.ok === true) {
              gate.captured++;
              heldReplies.push(deliver);
            } else deliver();
          };
          wrappers.set(listener, wrapped);
          add(type, wrapped, options);
        };
        this.removeEventListener = (type, listener, options) => {
          const wrapped = listener && wrappers.get(listener);
          remove(type, wrapped ?? listener, options);
          if (listener) wrappers.delete(listener);
        };
      }
    };
  }, initiallyReleased);
}
async function storedLifecycleState(page: Page, projectId: string) {
  return page.evaluate(async (projectId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("flash-toolbox");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = db.transaction(["inputDrafts", "writers", "drafts", "submissions"]);
      const read = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const [inputs, writer, drafts, submissions] = await Promise.all([
        read(tx.objectStore("inputDrafts").getAll()), read(tx.objectStore("writers").get(projectId)),
        read(tx.objectStore("drafts").getAll()), read(tx.objectStore("submissions").getAll()),
      ]);
      return {
        inputs: inputs.filter((row) => row.projectId === projectId),
        writer, draft: drafts.find((row) => row.projectId === projectId),
        submissions: submissions.filter((row) => row.projectId === projectId),
      };
    } finally { db.close(); }
  }, projectId);
}
test("examples preserve existing text and images and quick unlock performs no request or automatic creation", async ({ page }) => {
  await page.goto("/new");
  let calls = 0;
  page.on("request", (request) => { if (/\/(?:responses|chat\/completions|models)$/.test(request.url())) calls++; });
  await page.getByLabel("创建应用的想法").fill("保留原有文字");
  await page.getByRole("button", { name: "整理 CSV", exact: true }).click();
  await page.getByRole("button", { name: "追加示例", exact: true }).click();
  await expect(page.getByLabel("创建应用的想法")).toHaveValue(/保留原有文字[\s\S]*CSV/);
  await addImage(page);
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  expect(calls).toBe(0);
  await expect.poll(() => page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const input = await database.inputDrafts.get("new");
    return !!input?.text.includes("保留原有文字") && input.attachments.length === 1;
  })).toBe(true);
  await configure(page);
  await page.reload();
  await expect(page.getByLabel("创建应用的想法")).toHaveValue(/保留原有文字/);
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  const before = calls;
  await page.getByRole("button", { name: "输入 Key 后可发送", exact: true }).click();
  await page.getByLabel("解锁服务的 API Key").fill("test-key");
  await page.getByRole("button", { name: "解锁服务", exact: true }).click();
  expect(calls).toBe(before);
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return database.projects.count();
  })).toBe(0);
});
test("screenshots can be marked, undone, exported and restored with their original reference", async ({ page }) => {
  await page.goto("/new");
  await addImage(page);
  await page.getByRole("button", { name: "标注图片 reference.png" }).click();
  const dialog = page.getByRole("dialog", { name: "标注截图" });
  await dialog.getByLabel("标记说明").fill("把这里改成下拉框");
  const canvas = dialog.getByLabel("截图标注画布");
  await expect.poll(async () => canvas.evaluate((node: HTMLCanvasElement) => node.width)).toBe(200);
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 15, box.y + 15); await page.mouse.down(); await page.mouse.move(box.x + 100, box.y + 70); await page.mouse.up();
  await dialog.getByRole("button", { name: "撤销标记" }).click();
  await expect(dialog.getByRole("button", { name: "使用标注图" })).toBeDisabled();
  await page.mouse.move(box.x + 20, box.y + 20); await page.mouse.down(); await page.mouse.move(box.x + 110, box.y + 80); await page.mouse.up();
  await dialog.getByRole("button", { name: "使用标注图" }).click();
  await expect(page.getByAltText("待发送：reference-标注.png")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const input = await database.inputDrafts.get("new");
    return input?.attachments.length === 1 && input.attachments[0].originalBlobId !== input.attachments[0].blobId;
  })).toBe(true);
  await page.reload();
  await expect(page.getByAltText("待发送：reference-标注.png")).toBeVisible();
});
test("library menus pin, filter, rename with CAS and duplicate without a model request", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async (core) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const { createProject } = await import(core);
    await createProject(database, { name: "Alpha" }); await createProject(database, { name: "Beta" });
  }, core);
  await expect(page.locator(".product-card")).toHaveCount(2);
  await page.getByRole("button", { name: "Alpha的操作" }).click();
  await page.getByRole("menuitem", { name: "置顶", exact: true }).click();
  await expect(page.locator(".product-card").first()).toContainText("Alpha");
  await page.getByRole("combobox", { name: "应用排序" }).click();
  await page.getByRole("option", { name: "名称", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "应用排序" })).toHaveText("名称");
  await page.getByLabel("搜索应用").fill("Beta");
  await expect(page.locator(".product-card")).toHaveCount(1);
  await page.getByRole("button", { name: "清空搜索", exact: true }).click();
  await page.getByRole("button", { name: "Alpha的操作" }).click();
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  const rename = page.getByRole("dialog", { name: "重命名应用" });
  await rename.getByLabel("应用名称").fill("My Alpha");
  await rename.getByRole("button", { name: "保存名称" }).click();
  await expect(page.getByRole("button", { name: "My Alpha的操作" })).toBeFocused();
  await page.getByRole("button", { name: "My Alpha的操作" }).click();
  await page.getByRole("menuitem", { name: "创建副本", exact: true }).click();
  const copy = page.getByRole("dialog", { name: "创建应用副本" });
  await copy.getByRole("button", { name: "创建副本", exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/.+\/edit/);
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const projects = await database.projects.toArray();
    return projects.filter((p: { currentReleaseId?: string }) => p.currentReleaseId).length;
  })).toBe(0);
});
test("library import shortcut validates packages and imports new drafts without running code or model requests", async ({ page }) => {
  await page.goto("/");
  let requests = 0;
  page.on("request", (request) => { if (/\/(?:responses|chat\/completions)$/.test(request.url())) requests++; });
  const archive = await page.evaluate(async (core) => {
    // Browser module probe: create an actual current-format application package.
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const { createProject, exportProjectPackage } = await import(core);
    const project = await createProject(database, { name: "导入样例", files: {
      "index.html": "<main>导入样例</main>",
      "main.js": "globalThis.__importedAppExecuted = true;",
      "style.css": "body { margin: 0; }",
    } });
    return Array.from(new Uint8Array(await (await exportProjectPackage(database, project.id)).arrayBuffer()));
  }, core);
  const shortcut = page.locator(".page-heading").getByRole("button", { name: "导入应用", exact: true });
  await expect(shortcut).toBeVisible();
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(viewport);
    await expect(shortcut).toBeVisible();
    expect(await page.locator(".page-heading").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.locator(".page-heading").screenshot({ path: `test-results/library-import-${viewport.width}.png` });
  }
  const choose = async (buffer: Buffer) => {
    const chooser = page.waitForEvent("filechooser");
    await shortcut.click();
    await (await chooser).setFiles({ name: "sample.flash.zip", mimeType: "application/zip", buffer });
  };
  await choose(Buffer.from("invalid package"));
  await expect(page.locator(".library-import-error")).toBeVisible();
  await expect(page.locator(".product-card")).toHaveCount(1);
  await page.getByRole("button", { name: "回收站", exact: true }).click();
  await page.getByLabel("搜索应用").fill("不存在的名称");
  await choose(Buffer.from(archive));
  await expect(page.locator(".product-card")).toHaveCount(2);
  await expect(page.getByLabel("搜索应用")).toHaveValue("");
  await expect(page.locator(".library-import-error")).toHaveCount(0);
  await choose(Buffer.from(archive));
  await expect(page.locator(".product-card")).toHaveCount(3);
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return (await database.projects.toArray()).every((project) => !project.currentReleaseId);
  })).toBe(true);
  await expect(page.locator("iframe")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __importedAppExecuted?: boolean }).__importedAppExecuted)).toBeUndefined();
  expect(requests).toBe(0);
});

test("preview CSS widths and expanded layout keep one runtime and selection does not execute application clicks", async ({ page }) => {
  await generate(page);
  const header = page.locator(".preview-header");
  await expect(header.getByRole("tab", { name: "应用预览", exact: true })).toBeVisible();
  await expect(header.getByRole("combobox", { name: "预览尺寸" })).toBeVisible();
  await header.getByRole("combobox", { name: "预览尺寸" }).hover();
  await expect(page.getByRole("tooltip", { name: "切换预览尺寸" })).toBeVisible();
  await header.getByRole("button", { name: "预览测试数据", exact: true }).hover();
  await expect(page.getByRole("tooltip", { name: "管理预览测试数据" })).toBeVisible();
  await header.getByRole("button", { name: "选择预览位置", exact: true }).focus();
  await expect(page.getByRole("tooltip", { name: "选择预览位置", exact: true })).toBeVisible();
  await expect(page.locator(".preview-content .preview-toolbar")).toHaveCount(0);
  for (const width of [320, 390, 520]) {
    await page.locator(".application-preview").evaluate((node, width) => { node.style.width = `${width}px`; node.style.maxWidth = `${width}px`; }, width);
    expect(await header.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(53);
  }
  await page.locator(".application-preview").evaluate((node) => { node.style.removeProperty("width"); node.style.removeProperty("max-width"); });
  const frame = page.locator("iframe").contentFrame();
  const instance = await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return (await database.runtimeChecks.toArray())[0].instanceId;
  });
  for (const width of [390, 768, 1280]) {
    await page.getByRole("combobox", { name: "预览尺寸" }).click();
    await page.getByRole("option", { name: new RegExp(String(width)) }).click();
    await expect.poll(() => frame.locator("html").evaluate(() => innerWidth)).toBe(width);
  }
  await page.getByRole("button", { name: "展开预览", exact: true }).click();
  await expect(page.getByRole("button", { name: "退出展开", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "展开预览", exact: true })).toBeVisible();
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return (await database.runtimeChecks.toArray())[0].instanceId;
  })).toBe(instance);
  await page.getByRole("combobox", { name: "预览尺寸" }).click();
  await page.getByRole("option", { name: "自适应", exact: true }).click();
  await frame.getByLabel("任务内容").fill("选取不能执行添加");
  await frame.locator("body").evaluate(() => {
    const original = MessagePort.prototype.postMessage;
    Object.assign(window, { restoreSelectionPort: () => { MessagePort.prototype.postMessage = original; } });
    MessagePort.prototype.postMessage = function (message, options) {
      original.call(this, message?.type === "editor.selection" ? { ...message, nonce: crypto.randomUUID() } : message, options as never);
    };
  });
  await page.getByRole("button", { name: "选择预览位置", exact: true }).click();
  await frame.getByRole("button", { name: "添加任务", exact: true }).click();
  await expect(page.getByRole("group", { name: "选中的预览元素", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "取消位置选取（Escape）", exact: true }).click();
  await frame.locator("body").evaluate(() => (window as unknown as { restoreSelectionPort(): void }).restoreSelectionPort());
  await frame.getByRole("button", { name: "添加任务", exact: true }).evaluate((node) => node.setAttribute("aria-label", "添加任务"));
  await page.getByLabel("修改应用的想法").fill("保留已有需求");
  await page.getByRole("button", { name: "选择预览位置", exact: true }).click();
  await frame.getByRole("button", { name: "添加任务", exact: true }).click();
  const selection = page.getByRole("group", { name: "选中的预览元素", exact: true });
  await expect(selection).toBeVisible();
  await expect(page.locator(".chat-form").getByRole("group", { name: "选中的预览元素", exact: true })).toBeVisible();
  await expect(selection).toContainText("添加任务");
  await expect(page.locator(".editor-selection-review")).toHaveCount(0);
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("保留已有需求");
  await page.locator(".chat-form").screenshot({ path: "test-results/preview-selection-desktop.png" });
  await expect(frame.getByText("选取不能执行添加", { exact: true })).toHaveCount(0);
  await selection.getByRole("button", { name: "加入修改需求", exact: true }).click();
  await expect(selection).toHaveCount(0);
  await expect(page.getByLabel("修改应用的想法")).toHaveValue(/^保留已有需求[\s\S]*引用的预览位置/);
});
test("preview selection reveals the composer from expanded and mobile previews and supports reselecting and cancelling", async ({ page }) => {
  await generate(page);
  const frame = page.locator("iframe").contentFrame();
  const input = page.getByLabel("修改应用的想法");
  await input.fill("只调整选中的位置");
  await page.getByRole("button", { name: "展开预览", exact: true }).click();
  await page.getByRole("button", { name: "选择预览位置", exact: true }).click();
  await frame.getByRole("button", { name: "添加任务", exact: true }).click();
  const selection = page.getByRole("group", { name: "选中的预览元素", exact: true });
  await expect(selection).toBeVisible();
  await expect(selection.locator(".preview-selection-name")).toHaveText("按钮");
  await expect(page.getByRole("button", { name: "展开预览", exact: true })).toBeVisible();
  await expect(input).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await selection.getByRole("button", { name: "重新选取元素", exact: true }).click();
  await expect(input).toBeHidden();
  await expect(page.getByRole("button", { name: "取消位置选取（Escape）", exact: true })).toBeVisible();
  await frame.getByRole("button", { name: "添加任务", exact: true }).click();
  await expect(selection).toBeVisible();
  await expect(input).toHaveValue("只调整选中的位置");
  await expect(input).toBeFocused();
  expect(await selection.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.locator(".chat-form").screenshot({ path: "test-results/preview-selection-mobile.png" });
  await selection.getByRole("button", { name: "取消元素引用", exact: true }).click();
  await expect(selection).toHaveCount(0);
  await expect(input).toHaveValue("只调整选中的位置");
});
test("latest turn can be undone and recovered with no extra model execution or release", async ({ page }) => {
  await generate(page, "第一轮");
  let calls = 0;
  page.on("request", (request) => { if (request.url().endsWith("/responses")) calls++; });
  await page.getByLabel("修改应用的想法").fill("第二轮");
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  const heading = page.locator("iframe").contentFrame().getByRole("heading", { name: "真实生成的待办应用" });
  await expect(heading).toHaveAttribute("data-request", "第二轮");
  await expect(page.getByRole("button", { name: "撤销本轮修改", exact: true })).toBeEnabled();
  const before = calls;
  const actions = page.locator(".conversation > .panel-heading .turn-actions");
  await expect(actions.getByRole("button", { name: "撤销本轮修改", exact: true })).toBeVisible();
  await expect(page.locator(".conversation-log .turn-actions")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "查看本轮改动", exact: true })).toHaveCount(0);
  await actions.getByRole("button", { name: "撤销本轮修改", exact: true }).hover();
  await expect(page.getByRole("tooltip", { name: "撤销本轮修改", exact: true })).toBeVisible();
  await page.locator(".conversation > .panel-heading").screenshot({ path: "test-results/turn-actions.png" });
  await actions.getByRole("button", { name: "撤销本轮修改", exact: true }).click();
  await page.getByRole("button", { name: "确认撤销", exact: true }).click();
  await expect(heading).toHaveAttribute("data-request", "第一轮");
  await page.reload();
  await actions.getByRole("button", { name: "恢复刚才的草稿", exact: true }).click();
  await page.getByRole("button", { name: "确认找回", exact: true }).click();
  await expect(heading).toHaveAttribute("data-request", "第二轮");
  expect(calls).toBe(before);
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return database.releases.count();
  })).toBe(0);
});
test("copying and resetting preview data never changes the published namespace", async ({ page }) => {
  await generate(page);
  await page.getByRole("button", { name: "发布应用", exact: true }).click();
  await expect(page.getByLabel("发布说明")).toHaveValue("首次发布");
  await page.getByRole("button", { name: "确认发布", exact: true }).click();
  await expect(page.getByText("V1 已在此浏览器启用。")).toBeVisible();
  const projectId = new URL(page.url()).pathname.split("/")[2]!;
  await page.evaluate(async ({ core, projectId }) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const { AppDataService } = await import(core);
    const data = new AppDataService(database, { projectId, namespace: `published:${projectId}:schema:1`, capabilities: ["appData.read", "appData.write"] });
    await data.set({ key: "todos", value: ["正式账本"], expectedRevision: null, operationId: "seed" });
  }, { core, projectId });
  await page.getByRole("button", { name: "预览测试数据", exact: true }).click();
  await page.getByRole("button", { name: "使用当前数据的副本测试", exact: true }).click();
  await page.getByRole("button", { name: "确认复制测试数据", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "用正式数据副本替换测试数据？" })).not.toBeVisible();
  await page.getByRole("button", { name: "预览测试数据", exact: true }).click();
  await expect(page.getByText(/测试数据副本 ·/)).toBeVisible();
  await page.getByRole("button", { name: "重置测试数据", exact: true }).click();
  await page.getByRole("button", { name: "确认重置测试数据", exact: true }).click();
  expect(await page.evaluate(async (projectId) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return (await database.appRecords.get([`published:${projectId}:schema:1`, "todos"])).value;
  }, projectId)).toEqual(["正式账本"]);
});
test("runtime repair is reviewed and appended without sending or losing existing composer content", async ({ page }) => {
  await generate(page);
  await page.getByLabel("修改应用的想法").fill("保留已有需求");
  await addImage(page);
  let calls = 0; page.on("request", (request) => { if (request.url().endsWith("/responses")) calls++; });
  await page.locator("iframe").contentFrame().locator("body").evaluate(() => { setTimeout(() => { throw new Error("应用布局异常 https://example.test/path?token=private"); }, 0); });
  await page.getByRole("button", { name: "将错误加入修改需求", exact: true }).click();
  const review = page.getByRole("dialog", { name: "审阅错误说明" });
  await expect(review).not.toContainText("token=private");
  await review.getByRole("button", { name: "确认加入需求" }).click();
  await expect(page.getByLabel("修改应用的想法")).toHaveValue(/保留已有需求[\s\S]*引用/);
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  expect(calls).toBe(0);
});
test("an image-only queued request can be withdrawn with a durable receipt and appended to existing input", async ({ page }) => {
  await configure(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  await page.route("**/__verification/provider/v1/responses", async (route) => {
    if (!held) { held = true; await gate; }
    await route.continue().catch(() => {});
  });
  await page.getByLabel("创建应用的想法").fill("取回队列验收");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  await addImage(page);
  await page.getByRole("button", { name: "加入待处理队列", exact: true }).click();
  await expect(page.getByText("1 条待处理需求", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "停止生成", exact: true }).click();
  release();
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toHaveCount(0);
  await page.getByLabel("修改应用的想法").fill("保留当前文字");
  await page.getByRole("button", { name: "取回编辑", exact: true }).click();
  await page.getByRole("button", { name: "追加到当前输入", exact: true }).click();
  await expect(page.getByText("1 条待处理需求", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("保留当前文字");
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const cancelled = await database.submissions.filter((row: { status: string }) => row.status === "cancelled").toArray();
    return cancelled.map((row: { attachments: unknown[] }) => row.attachments.length);
  })).toEqual([1]);
  await expect.poll(() => page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const project = (await database.projects.toArray())[0];
    return (await database.inputDrafts.get(`composer:${project.id}`))?.attachments.length;
  })).toBe(1);
  await page.reload();
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
});
test("workspace reminders have an explicit snooze and export records are written only after a download starts", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async (core) => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const { createProject } = await import(core);
    for (let i = 0; i < 5; i++) await createProject(database, { name: `备份项目 ${i}` });
  }, core);
  const backup = page.locator(".topbar").getByRole("button", { name: "打开工作区备份", exact: true });
  await expect(backup).toBeVisible();
  await expect(page.locator(".wall-page .backup-reminder")).toHaveCount(0);
  await backup.hover();
  await expect(page.getByRole("tooltip", { name: "最近的修改尚未导出工作区备份。", exact: true })).toBeVisible();
  await backup.click();
  await expect(page.getByRole("tab", { name: "本地数据", exact: true })).toHaveAttribute("data-state", "active");
  await expect(page.getByText("尚未记录工作区备份导出")).toBeVisible();
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  const dataPanel = page.getByRole("tabpanel", { name: "本地数据", exact: true });
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await dataPanel.evaluate((node) => { node.scrollTop = 0; });
    expect(await settings.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    const close = settings.getByRole("button", { name: "关闭设置", exact: true });
    const before = (await close.boundingBox())!;
    await dataPanel.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    await expect(close).toBeVisible();
    await expect(settings.getByRole("tab", { name: "模型服务", exact: true })).toBeVisible();
    expect((await close.boundingBox())!.y).toBe(before.y);
    await settings.screenshot({ path: `test-results/settings-data-bottom-${viewport.width}.png` });
    await dataPanel.evaluate((node) => { node.scrollTop = 0; });
    await settings.screenshot({ path: `test-results/settings-data-${viewport.width}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await page.locator(".topbar").screenshot({ path: "test-results/backup-header-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(backup).toBeVisible();
  expect(await page.locator(".topbar").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.locator(".topbar").screenshot({ path: "test-results/backup-header-mobile.png" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "备份提醒选项", exact: true }).click();
  await page.locator(".backup-reminder-menu").screenshot({ path: "test-results/backup-reminder-menu.png" });
  await page.getByRole("menuitem", { name: "七天后再提醒", exact: true }).click();
  await expect(page.getByText("最近的修改尚未导出工作区备份。")).toHaveCount(0);
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("tab", { name: "本地数据", exact: true }).click();
  await expect(page.getByText("尚未记录工作区备份导出")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出工作区备份", exact: true }).click();
  await download;
  await expect(page.getByText(/上次生成工作区备份：/)).toBeVisible();
});
test("mobile creation stays in chat and announces only a loaded current preview", async ({ page }) => {
  await configure(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("创建应用的想法").fill("手机首次生成");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.getByLabel("修改应用的想法")).toBeVisible();
  await expect(page.getByRole("button", { name: "应用", exact: true })).toHaveText("应用 · 可预览");
  await expect(page.getByRole("button", { name: "应用可预览 · 查看应用", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("修改应用的想法")).toBeVisible();
  await page.getByRole("button", { name: "应用", exact: true }).click();
  await expect(page.getByLabel("修改应用的想法")).toBeHidden();
  await expect(page.locator("iframe").contentFrame().getByRole("heading", { name: "真实生成的待办应用" })).toBeVisible();
  await page.getByRole("button", { name: "对话", exact: true }).click();
  await expect(page.getByLabel("修改应用的想法")).toBeVisible();
});
test("authentication rejection keeps text and pictures and unlocking requires another explicit send", async ({ page }) => {
  await configure(page);
  let authorized = false, requests = 0;
  await page.route("**/__verification/provider/v1/responses", async (route) => {
    requests++;
    if (!authorized) await route.fulfill({ status: 401, json: { error: { message: "Authentication rejected" } } });
    else await route.continue();
  });
  await page.getByLabel("创建应用的想法").fill("401 后保留输入");
  await addImage(page);
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("401 后保留输入");
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  const before = requests;
  await page.getByRole("button", { name: "Key 被拒绝，重新输入", exact: true }).click();
  await page.getByLabel("解锁服务的 API Key").fill("test-key");
  authorized = true;
  await page.getByRole("button", { name: "解锁服务", exact: true }).click();
  expect(requests).toBe(before);
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeEnabled();
  expect(requests).toBeGreaterThan(before);
});
test("forgetting a connected Key closes its Worker and unlocking creates a fresh Worker for the next explicit send", async ({ page }) => {
  const workers: import("@playwright/test").Worker[] = [];
  const closedWorkers = new Set<import("@playwright/test").Worker>();
  page.on("worker", (worker) => {
    if (!worker.url().includes("agent.worker")) return;
    workers.push(worker);
    worker.on("close", () => closedWorkers.add(worker));
  });
  let requests = 0;
  page.on("request", (request) => { if (request.url().endsWith("/responses")) requests++; });
  await generate(page, "忘记凭据前的应用");
  await expect.poll(() => workers.length).toBe(1);
  const sessionId = await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return (await database.drafts.toArray())[0].sessionId;
  });
  await page.getByLabel("修改应用的想法").fill("重新解锁后继续修改");
  await addImage(page);
  const before = requests;
  await page.getByRole("combobox", { name: "选择模型", exact: true }).click();
  await page.getByRole("button", { name: "停止并忘记本页 Key", exact: true }).click();
  await expect(page.getByRole("button", { name: "输入 Key 后可发送", exact: true })).toBeVisible();
  await expect.poll(() => closedWorkers.size).toBe(1);
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("重新解锁后继续修改");
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  await page.getByRole("button", { name: "输入 Key 后可发送", exact: true }).click();
  await page.getByLabel("解锁服务的 API Key").fill("test-key");
  await page.getByRole("button", { name: "解锁服务", exact: true }).click();
  expect(requests).toBe(before);
  expect(workers).toHaveLength(1);
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await expect.poll(() => workers.length).toBe(2);
  await expect.poll(() => requests).toBeGreaterThan(before);
  await expect(page.locator("iframe").contentFrame().getByRole("heading", { name: "真实生成的待办应用" }))
    .toHaveAttribute("data-request", "重新解锁后继续修改");
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeEnabled();
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const draft = (await database.drafts.toArray())[0];
    return { sessionId: draft.sessionId, state: draft.generationState, releases: await database.releases.count() };
  })).toEqual({ sessionId, state: "idle", releases: 0 });
});
test("stopping and forgetting a Key during a request preserves the composer and can reconnect after unlocking", async ({ page }) => {
  const workers: import("@playwright/test").Worker[] = [];
  const closedWorkers = new Set<import("@playwright/test").Worker>();
  page.on("worker", (worker) => {
    if (!worker.url().includes("agent.worker")) return;
    workers.push(worker);
    worker.on("close", () => closedWorkers.add(worker));
  });
  await generate(page, "活动连接的凭据清理");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let held = false, requests = 0;
  await page.route("**/__verification/provider/v1/responses", async (route) => {
    requests++;
    if (!held) { held = true; await gate; }
    await route.continue().catch(() => {});
  });
  const requestStarted = page.waitForRequest((request) => request.url().endsWith("/responses"));
  await page.getByLabel("修改应用的想法").fill("停止这次请求");
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await requestStarted;
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();
  await page.getByLabel("修改应用的想法").fill("停止后保留的新需求");
  await addImage(page);
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("tab", { name: "本地数据", exact: true }).click();
  await page.getByRole("button", { name: "停止并忘记 API Key", exact: true }).click();
  await expect(page.getByText("已停止并关闭本页相关连接，忘记本页 Key。", { exact: true })).toBeVisible();
  release();
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await expect.poll(() => closedWorkers.size).toBe(1);
  await expect(page.getByRole("button", { name: "停止生成", exact: true })).toHaveCount(0);
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("停止后保留的新需求");
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  const before = requests;
  await page.getByRole("button", { name: "输入 Key 后可发送", exact: true }).click();
  await page.getByLabel("解锁服务的 API Key").fill("test-key");
  await page.getByRole("button", { name: "解锁服务", exact: true }).click();
  expect(requests).toBe(before);
  expect(workers).toHaveLength(1);
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await expect.poll(() => workers.length).toBe(2);
  await expect(page.locator("iframe").contentFrame().getByRole("heading", { name: "真实生成的待办应用" }))
    .toHaveAttribute("data-request", "停止后保留的新需求");
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeEnabled();
  expect(requests).toBeGreaterThan(before);
});
test("forgetting a Key while session creation is pending closes that Worker and ignores its late reply after unlocking", async ({ page }) => {
  await delayAgentSessionCreation(page);
  const workers: import("@playwright/test").Worker[] = [];
  const closedWorkers = new Set<import("@playwright/test").Worker>();
  page.on("worker", (worker) => {
    if (!worker.url().includes("agent.worker")) return;
    workers.push(worker);
    worker.on("close", () => closedWorkers.add(worker));
  });
  let requests = 0;
  page.on("request", (request) => { if (request.url().endsWith("/responses")) requests++; });
  await configure(page);
  await page.getByLabel("创建应用的想法").fill("创建连接期间保留的需求");
  await addImage(page);
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { agentCreationGate: { captured: number } }).agentCreationGate.captured,
  )).toBe(1);
  expect(workers).toHaveLength(1);
  expect(requests).toBe(0);
  const sessionId = await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return (await database.drafts.toArray())[0].sessionId;
  });
  await page.getByRole("button", { name: "模型与本地数据" }).click();
  await page.getByRole("tab", { name: "本地数据", exact: true }).click();
  await page.getByRole("button", { name: "停止并忘记 API Key", exact: true }).click();
  await expect(page.getByText("已停止并关闭本页相关连接，忘记本页 Key。", { exact: true })).toBeVisible();
  await expect.poll(() => closedWorkers.size).toBe(1);
  await page.getByRole("button", { name: "关闭设置", exact: true }).click();
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("创建连接期间保留的需求");
  await expect(page.getByAltText("待发送：reference.png")).toBeVisible();
  await page.getByRole("button", { name: "输入 Key 后可发送", exact: true }).click();
  await page.getByLabel("解锁服务的 API Key").fill("test-key");
  await page.getByRole("button", { name: "解锁服务", exact: true }).click();
  await page.evaluate(() => (window as unknown as { agentCreationGate: { release(): void } }).agentCreationGate.release());
  expect(requests).toBe(0);
  expect(workers).toHaveLength(1);
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return database.submissions.count();
  })).toBe(0);
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await expect.poll(() => workers.length).toBe(2);
  await expect(page.locator("iframe").contentFrame().getByRole("heading", { name: "真实生成的待办应用" }))
    .toHaveAttribute("data-request", "创建连接期间保留的需求");
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeEnabled();
  expect(requests).toBeGreaterThan(0);
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    const draft = (await database.drafts.toArray())[0];
    return { sessionId: draft.sessionId, state: draft.generationState, submissions: await database.submissions.count() };
  })).toEqual({ sessionId, state: "idle", submissions: 1 });
});
test("a session creation reply from a replaced credential generation cannot start a run or enter the connection cache", async ({ page }) => {
  await delayAgentSessionCreation(page);
  const workers: import("@playwright/test").Worker[] = [];
  const closedWorkers = new Set<import("@playwright/test").Worker>();
  page.on("worker", (worker) => {
    if (!worker.url().includes("agent.worker")) return;
    workers.push(worker);
    worker.on("close", () => closedWorkers.add(worker));
  });
  let requests = 0;
  page.on("request", (request) => { if (request.url().endsWith("/responses")) requests++; });
  await configure(page);
  await page.getByLabel("创建应用的想法").fill("新凭据世代只在再次发送时使用");
  await page.getByRole("button", { name: "创建应用", exact: true }).click();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { agentCreationGate: { captured: number } }).agentCreationGate.captured,
  )).toBe(1);
  await page.evaluate(async (appContextUrl) => {
    const { database, credentials } = await import(appContextUrl);
    const provider = (await database.providers.toArray())[0];
    credentials.set(provider.id, provider.baseUrl, "test-key");
    (window as unknown as { agentCreationGate: { release(): void } }).agentCreationGate.release();
  }, await loadedBrowserModuleUrl(page, "/src/product/infrastructure/app-context.ts"));
  await expect.poll(() => closedWorkers.size).toBe(1);
  await expect(page.getByLabel("修改应用的想法")).toHaveValue("新凭据世代只在再次发送时使用");
  expect(requests).toBe(0);
  expect(workers).toHaveLength(1);
  expect(await page.evaluate(async () => {
    const { database } = await import("/src/product/infrastructure/app-context.ts");
    return database.submissions.count();
  })).toBe(0);
  await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
  await expect.poll(() => workers.length).toBe(2);
  await expect(page.locator("iframe").contentFrame().getByRole("heading", { name: "真实生成的待办应用" }))
    .toHaveAttribute("data-request", "新凭据世代只在再次发送时使用");
  await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeEnabled();
  expect(requests).toBeGreaterThan(0);
});
for (const cancellation of ["navigation", "versionchange"] as const) {
  for (const initialConnection of [false, true]) {
  test(`pending ${initialConnection ? "initial" : "replacement"} session creation is cancelled on editor ${cancellation}, preserves input and only runs after re-entry and explicit send`, async ({ page, context }) => {
    await delayAgentSessionCreation(page, !initialConnection);
    const workers: import("@playwright/test").Worker[] = [];
    const closedWorkers = new Set<import("@playwright/test").Worker>();
    page.on("worker", (worker) => {
      if (!worker.url().includes("agent.worker")) return;
      workers.push(worker);
      worker.on("close", () => closedWorkers.add(worker));
    });
    let requests = 0;
    page.on("request", (request) => { if (request.url().endsWith("/responses")) requests++; });
    if (initialConnection) {
      await configure(page);
      await page.getByLabel("创建应用的想法").fill("编辑器生命周期回归");
      await addImage(page, "creating-input.png");
      await page.getByRole("button", { name: "创建应用", exact: true }).click();
      await expect.poll(() => page.evaluate(() =>
        (window as unknown as { agentCreationGate: { captured: number } }).agentCreationGate.captured,
      )).toBe(1);
      await expect(page).not.toHaveURL(/submission=/);
    } else {
      await generate(page, "编辑器生命周期回归");
    }
    const projectId = new URL(page.url()).pathname.split("/")[2]!;
    const baseline = await storedLifecycleState(page, projectId);
    const before = requests;
    if (!initialConnection) {
    await page.evaluate(async (appContextUrl) => {
      const { database, credentials } = await import(appContextUrl);
      (window as unknown as { agentCreationGate: { hold(): void } }).agentCreationGate.hold();
      const provider = (await database.providers.toArray())[0];
      credentials.set(provider.id, provider.baseUrl, "test-key");
    }, await loadedBrowserModuleUrl(page, "/src/product/infrastructure/app-context.ts"));
    await page.getByLabel("修改应用的想法").fill("等待连接的原始需求");
    await addImage(page, "creating-input.png");
    await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
    await expect.poll(() => page.evaluate(() =>
      (window as unknown as { agentCreationGate: { captured: number } }).agentCreationGate.captured,
    )).toBe(1);
    }
    const createdWorkers = initialConnection ? 1 : 2;
    const startedRuns = initialConnection ? 0 : 1;
    expect(workers).toHaveLength(createdWorkers);
    await expect.poll(() => closedWorkers.size).toBe(createdWorkers - 1);
    const creatingText = initialConnection ? "编辑器生命周期回归" : "等待连接的原始需求";
    const creatingInput = (await storedLifecycleState(page, projectId)).inputs.find((row) =>
      row.id !== `composer:${projectId}` && row.text === creatingText,
    );
    expect(creatingInput.attachments).toHaveLength(1);
    await page.getByLabel("修改应用的想法").fill("生命周期取消后保留的草稿");
    await addImage(page, "retained-draft.png");
    await expect(page.getByAltText("待发送：retained-draft.png")).toBeVisible();
    let reader = page;
    const origin = await page.evaluate(() => performance.timeOrigin);
    if (cancellation === "navigation") {
      await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "我的应用", exact: true }).click();
      await expect(page.getByRole("heading", { name: "我的应用", exact: true })).toBeVisible();
    } else {
      reader = await context.newPage();
      await reader.goto("/favicon.svg");
      await reader.evaluate(async () => {
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.open("flash-toolbox", 30);
          request.onsuccess = () => { request.result.close(); resolve(); };
          request.onerror = () => reject(request.error);
        });
      });
      await expect(page.getByRole("status")).toContainText("此页已停止读写");
      await expect(page.getByLabel("修改应用的想法")).toBeDisabled();
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    }
    // Teardown must finish without receiving the blocked creation reply.
    await expect.poll(() => closedWorkers.size).toBe(createdWorkers);
    await page.evaluate(async () => {
      const { settlePageResources } = await import("/src/product/page-resources.ts");
      await settlePageResources();
    });
    expect(await page.evaluate(() =>
      (window as unknown as { agentCreationGate: { leaseReleaseTerminations: number[] } }).agentCreationGate.leaseReleaseTerminations.at(-1),
    )).toBe(createdWorkers);
    const retained = await storedLifecycleState(reader, projectId);
    expect(retained.writer.owner).toBe("");
    expect(retained.draft).toMatchObject({ revision: baseline.draft.revision, contentHash: baseline.draft.contentHash, generationState: "idle" });
    expect(retained.inputs.find((row) => row.id === creatingInput.id)).toEqual(creatingInput);
    expect(retained.inputs.find((row) => row.id === `composer:${projectId}`)).toMatchObject({
      text: "生命周期取消后保留的草稿", attachments: [expect.objectContaining({ name: "retained-draft.png" })],
    });
    expect(retained.submissions).toHaveLength(baseline.submissions.length);
    await page.evaluate(() => (window as unknown as { agentCreationGate: { release(): void } }).agentCreationGate.release());
    expect(await page.evaluate(() =>
      (window as unknown as { agentCreationGate: { starts: number } }).agentCreationGate.starts,
    )).toBe(startedRuns);
    expect(requests).toBe(before);
    expect(workers).toHaveLength(createdWorkers);
    if (cancellation === "navigation") {
      await page.getByRole("link", { name: "继续编辑 编辑器生命周期回归", exact: true }).click();
    } else {
      await page.reload();
      await page.evaluate(() => (window as unknown as { agentCreationGate: { release(): void } }).agentCreationGate.release());
      await reader.close();
    }
    await expect(page.getByLabel("修改应用的想法")).toHaveValue("生命周期取消后保留的草稿");
    await expect(page.getByAltText("待发送：retained-draft.png")).toBeVisible();
    await expect(page.getByLabel("恢复待发输入").locator("option").filter({ hasText: creatingText })).toHaveCount(1);
    if (cancellation === "versionchange") {
      await page.getByRole("button", { name: "输入 Key 后可发送", exact: true }).click();
      await page.getByLabel("解锁服务的 API Key").fill("test-key");
      await page.getByRole("button", { name: "解锁服务", exact: true }).click();
    }
    expect(requests).toBe(before);
    expect(workers).toHaveLength(createdWorkers);
    await page.getByRole("button", { name: "发送修改想法", exact: true }).click();
    await expect.poll(() => workers.length).toBe(createdWorkers + 1);
    await expect(page.locator("iframe").contentFrame().getByRole("heading", { name: "真实生成的待办应用" }))
      .toHaveAttribute("data-request", "生命周期取消后保留的草稿");
    await expect(page.getByRole("button", { name: "发布应用", exact: true })).toBeEnabled();
    expect(requests).toBeGreaterThan(before);
  });
  }
}
