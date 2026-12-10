import { Link } from "react-router";
import type { Release } from "@flash/toolbox-contracts";
export function PublishSuccessNotice({ release, currentReleaseId, onClose }: { release: Release; currentReleaseId: string | undefined; onClose(): void }) {
  const current = currentReleaseId === release.id;
  return <div className="editor-notice" role="status">
    <span>V{release.number} 已在此浏览器启用。</span>
    <Link className="button secondary small" to={current ? `/apps/${release.projectId}` : `/apps/${release.projectId}/releases/${release.id}`} target="_blank" rel="noopener noreferrer">{current ? "打开当前应用" : `查看本次发布 V${release.number}`}</Link>
    <button onClick={onClose} aria-label="关闭发布成功提示">关闭</button>
  </div>;
}
