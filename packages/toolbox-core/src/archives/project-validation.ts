import {
  invariant,
  sha256,
  safePath,
  filesHash,
} from "@flash/toolbox-contracts";
import type { PackageData } from "./project-schema";

export async function validateProjectPackage(
  data: PackageData,
  content: Map<string, Blob>,
) {
  invariant(
    data.project.draftId === data.draft.id &&
      data.draft.projectId === data.project.id,
    "INVALID_PACKAGE",
    "草稿不属于该项目。",
  );
  invariant(
    content.size === data.blobs.length + 1 &&
      new Set(data.blobs.map((row) => row.id)).size === data.blobs.length,
    "INVALID_PACKAGE",
    "文件清单与归档条目不一致。",
  );
  const stored = await Promise.all(
    data.blobs.map(async (descriptor) => {
      const file = content.get(`blobs/${descriptor.id}`);
      invariant(
        file && file.size === descriptor.bytes,
        "BLOB_MISSING",
        "备份文件缺失或长度不符。",
      );
      invariant(
        (await sha256(new Uint8Array(await file.arrayBuffer()))) ===
          descriptor.id,
        "BLOB_CORRUPT",
        "备份文件内容校验失败。",
      );
      return {
        ...descriptor,
        data: new Blob([file], { type: descriptor.mime }),
        createdAt: Date.now(),
      };
    }),
  );
  const blobIds = new Set(stored.map((row) => row.id));
  async function validateFiles(
    files: Array<{ path: string; blobId: string }>,
    expectedHash: string,
    libraries: PackageData["draft"]["dependencyLock"],
  ) {
    invariant(
      new Set(files.map((f) => f.path)).size === files.length,
      "INVALID_PACKAGE",
      "应用文件路径重复。",
    );
    for (const file of files) {
      safePath(file.path);
      invariant(
        blobIds.has(file.blobId),
        "BLOB_MISSING",
        "源文件引用的内容缺失。",
      );
    }
    invariant(
      (await filesHash(files, libraries)) === expectedHash,
      "BLOB_CORRUPT",
      "源文件集合校验失败。",
    );
  }
  await validateFiles(
    data.files,
    data.draft.contentHash,
    data.draft.dependencyLock,
  );
  for (const cp of data.checkpoints) {
    invariant(
      cp.projectId === data.project.id,
      "INVALID_PACKAGE",
      "检查点跨项目。",
    );
    await validateFiles(cp.files, cp.contentHash, cp.dependencyLock);
  }
  const cps = new Map(data.checkpoints.map((row) => [row.id, row])),
    artifacts = new Map(data.artifacts.map((row) => [row.id, row])),
    reports = new Map(data.reports.map((row) => [row.id, row]));
  invariant(
    cps.size === data.checkpoints.length &&
      artifacts.size === data.artifacts.length &&
      reports.size === data.reports.length,
    "INVALID_PACKAGE",
    "重复的不可变记录 ID。",
  );
  for (const artifact of data.artifacts) {
    invariant(
      artifact.projectId === data.project.id &&
        reports.get(artifact.validationReportId)?.sourceHash ===
          artifact.sourceHash,
      "INVALID_PACKAGE",
      "产物的检查报告或项目不匹配。",
    );
    for (const ref of artifact.resources) {
      safePath(ref.path);
      invariant(blobIds.has(ref.blobId), "BLOB_MISSING", "发布资源不完整。");
    }
    const computed = await sha256(
      JSON.stringify({
        html: artifact.html,
        css: artifact.css,
        javascript: artifact.javascript,
        resources: [...artifact.resources]
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
          .map((ref) => [ref.path, ref.blobId]),
        ...(artifact.computeModules
          ? { computeModules: artifact.computeModules }
          : {}),
        dependencies: artifact.dependencyLock,
      }),
    );
    invariant(
      computed === artifact.contentHash,
      "BLOB_CORRUPT",
      "发布产物校验失败。",
    );
  }
  const numbers = new Set<number>();
  for (const release of data.releases) {
    invariant(
      !numbers.has(release.number),
      "INVALID_PACKAGE",
      "发布编号重复。",
    );
    numbers.add(release.number);
    invariant(
      release.projectId === data.project.id &&
        cps.get(release.sourceCheckpointId)?.contentHash ===
          release.contentHash &&
        artifacts.get(release.artifactId)?.sourceHash === release.contentHash,
      "INVALID_PACKAGE",
      "发布记录引用不完整。",
    );
  }
  return stored;
}
