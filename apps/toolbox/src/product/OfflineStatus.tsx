import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { useLiveQuery } from "dexie-react-hooks";
import { database } from "./infrastructure/app-context";
import { errorText } from "./infrastructure/browser-utils";
import {
  checkOfflineResources,
  offlineSnapshot,
  subscribeOffline,
  updateGate,
} from "./platform/offline-controller";
export function OfflineStatus() {
  const [online, setOnline] = useState(navigator.onLine),
    [, render] = useState(0),
    [error, setError] = useState("");
  const location = useLocation();
  const { available, prepared, cacheUnavailable } = offlineSnapshot();
  const running =
    useLiveQuery(() =>
      database.drafts
        .filter((draft) => draft.generationState === "running")
        .count(),
    ) ?? 0;
  useEffect(() => {
    const network = () => {
        setOnline(navigator.onLine);
        if (import.meta.env.PROD) void checkOfflineResources();
      },
      changed = () => render((n) => n + 1);
    addEventListener("online", network);
    addEventListener("offline", network);
    const unsubscribe = subscribeOffline(changed);
    return () => {
      removeEventListener("online", network);
      removeEventListener("offline", network);
      unsubscribe();
    };
  }, []);
  if (online && !available && !error && !cacheUnavailable) return null;
  return (
    <aside className="offline-status" role="status">
      {!online && (
        <span>
          当前离线，可查看本机内容。模型生成需要联网。
          {prepared ? "平台壳已缓存。" : ""}
        </span>
      )}
      {cacheUnavailable && (
        <span>离线缓存未就绪，浏览器未能保留必要的平台资源。请保持联网。</span>
      )}
      {available && (
        <span>
          平台更新可用。
          {location.pathname !== "/" ? (
            "请先保存并返回应用墙更新。"
          ) : (
            <button
              className="button secondary small"
              disabled={running > 0}
              onClick={() => {
                void updateGate
                  .request()
                  .catch((error) => setError(errorText(error)));
              }}
            >
              更新并刷新
            </button>
          )}
        </span>
      )}
      {error && <span>{error}</span>}
    </aside>
  );
}
