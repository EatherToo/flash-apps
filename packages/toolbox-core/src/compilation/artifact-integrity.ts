/** Canonical artifact hashing shared by compiler and publication checks. */
import { sha256 } from "@flash/toolbox-contracts";
import type { Artifact } from "@flash/toolbox-contracts";
export function artifactContentHash(
  artifact: Pick<
    Artifact,
    | "html"
    | "css"
    | "javascript"
    | "resources"
    | "dependencyLock"
    | "computeModules"
  >,
) {
  return sha256(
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
}
