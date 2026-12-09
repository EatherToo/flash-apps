import license from "rollup-plugin-license";
import type { Plugin } from "vite";

/** Use the license collector for Worker graphs omitted by Vite's main-graph report. */
export function workerNotices() {
  const dependencies = new Map<string, license.Dependency>();
  return {
    collector: () =>
      license({
        thirdParty: {
          output(items) {
            for (const item of items)
              dependencies.set(`${item.name}@${item.version}`, item);
          },
        },
      }),
    report: {
      name: "worker-third-party-notices",
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "WORKER_LICENSES.md",
          source: [...dependencies.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(
              ([name, item]) =>
                `## ${name} (${item.license})\n\n${item.licenseText ?? ""}\n\n${item.noticeText ?? ""}`,
            )
            .join("\n\n---\n\n"),
        });
      },
    } satisfies Plugin,
  };
}
