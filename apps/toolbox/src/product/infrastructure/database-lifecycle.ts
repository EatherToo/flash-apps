import { database } from "./app-context";
import { useProductUI } from "../ui-state";
import { flushAllInputDrafts } from "../input-persistence";

let initialized = false;
export function initializeDatabaseLifecycle() {
  if (initialized) return;
  initialized = true;
  const blockedMessage =
    "本机数据升级被旧页面阻塞，请关闭其他 Flash 页面后重试。";
  database.on("blocked", () => useProductUI.getState().notify(blockedMessage));
  database.on("ready", () => {
    if (useProductUI.getState().toast === blockedMessage)
      useProductUI.getState().notify("本机数据升级已完成。");
  });
  database.on("versionchange", () => {
    useProductUI.getState().setDatabaseOutdated(true);
    // Keep the connection until pending composer writes settle.
    void flushAllInputDrafts().then(
      () => {
        database.close();
        useProductUI
          .getState()
          .notify("另一页面正在升级本机数据，此页已停止读写。请刷新后继续。");
      },
      () => {
        database.close();
        useProductUI
          .getState()
          .notify(
            "此页已停止读写，但最后输入未能保存。请先保留输入内容，再刷新。",
          );
      },
    );
    return false;
  });
}
