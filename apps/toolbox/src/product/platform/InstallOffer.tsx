import { useEffect, useState } from "react";
import { errorText } from "../infrastructure/browser-utils";
import {
  installSnapshot,
  promptInstall,
  subscribeInstall,
} from "./install-controller";

function useInstallSurface() {
  const [, render] = useState(0);
  useEffect(() => subscribeInstall(() => render((count) => count + 1)), []);
  return installSnapshot();
}

export function InstallOffer({
  placement,
}: {
  placement: "banner" | "settings";
}) {
  const surface = useInstallSurface(),
    [error, setError] = useState("");
  if (placement === "banner" && surface !== "prompt" && surface !== "ios")
    return null;
  const install = () => {
    setError("");
    void promptInstall().catch((reason) => setError(errorText(reason)));
  };
  if (placement === "banner") {
    return (
      <aside className="install-offer" role="status">
        <span>
          {surface === "ios"
            ? "在 Safari 点分享按钮，选择「添加到主屏幕」。"
            : "可以把 Flash 安装到此设备，用独立窗口打开。"}
        </span>
        {surface === "prompt" && (
          <button className="button secondary small" type="button" onClick={install}>
            安装到此设备
          </button>
        )}
        {error && <span>{error}</span>}
      </aside>
    );
  }
  return (
    <div className="install-app">
      <div className="settings-row-copy"><strong>安装到此设备</strong>
      {surface === "installed" && (
        <p>已安装到此设备。可以从主屏幕或应用列表用独立窗口打开。</p>
      )}
      {surface === "prompt" && (
        <p>
          安装后用独立窗口打开本机工具箱。应用和草稿仍只保存在这台浏览器里。
        </p>
      )}
      {surface === "ios" && (
        <p>
          在 Safari 点底部分享按钮，选择「添加到主屏幕」，再用主屏幕图标打开。
        </p>
      )}
      {surface === "hidden" && (
        <p>
          使用 Chrome 或 Edge 打开本页。可安装时，这里会出现「安装到此设备」；也可以从浏览器菜单安装 Flash。
        </p>
      )}
      </div>
      {surface === "prompt" && (
        <button className="button secondary small" type="button" onClick={install}>
          安装到此设备
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
