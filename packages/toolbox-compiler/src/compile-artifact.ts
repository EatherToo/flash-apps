import type { BuildOptions, Metafile } from "esbuild-wasm";
import { parse as parseJavascript } from "acorn";
import {
  BUILD_PROFILE,
  POLICY_VERSION,
  LIMITS,
  ProductError,
  invariant,
  manifestSchema,
  safePath,
  sha256,
  textBytes,
} from "@flash/toolbox-contracts";
import type {
  Artifact,
  LibraryLock,
  ValidationReport,
} from "@flash/toolbox-contracts";
import type { CompileSourceSnapshot } from "./types";
import { approvedLibraries } from "./approved-libraries";
import { resourceToken, resolveProjectPath } from "./paths";
import { inspectJavascript } from "./javascript-policy";
import { prepareCss, prepareHtml } from "./template-policy";

export interface Compiler {
  build(options: BuildOptions): Promise<{
    outputFiles?: Array<{ path: string; text: string }> | undefined;
    metafile?: Metafile | undefined;
  }>;
}

export async function compileArtifact(
  snapshot: CompileSourceSnapshot,
  compiler: Compiler,
  signal?: AbortSignal,
): Promise<{ artifact: Artifact; report: ValidationReport }> {
  signal?.throwIfAborted();
  const files = new Map(snapshot.files.map((file) => [file.path, file]));
  invariant(
    files.size <= LIMITS.files &&
      snapshot.files.reduce((sum, f) => sum + f.data.size, 0) <=
        LIMITS.artifactBytes,
    "FILE_LIMIT",
    "项目文件超限。",
  );
  const text = async (path: string) => {
    const file = files.get(path);
    invariant(file, "FILE_NOT_FOUND", `缺少文件：${path}`);
    return file.data.text();
  };
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(await text("app.manifest.json"));
  } catch (error) {
    if (error instanceof ProductError) throw error;
    throw new ProductError(
      "INVALID_MANIFEST",
      "app.manifest.json 不是有效 JSON。",
    );
  }
  const parsed = manifestSchema.safeParse(rawManifest);
  invariant(
    parsed.success,
    "INVALID_MANIFEST",
    parsed.error?.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("\n") ?? "应用清单无效。",
  );
  const manifest = parsed.data;
  const resources = new Set<string>();
  function asset(request: string, importer: string): string {
    if (request.startsWith("#")) return request;
    const path = resolveProjectPath(importer, request);
    invariant(files.has(path), "RESOURCE_MISSING", `资源不存在：${path}`);
    invariant(
      /\.(png|jpe?g|gif|webp|woff2)$/.test(path),
      "RESOURCE_DENIED",
      `暂不支持此资源格式：${path}`,
    );
    resources.add(path);
    return resourceToken(path);
  }
  const css = (source: string, path: string) => prepareCss(source, path, asset);
  const html = prepareHtml(await text(manifest.entry), manifest, asset),
    stylesheet = css(await text(manifest.stylesheet), manifest.stylesheet);
  const approved = await approvedLibraries(),
    used = new Map<string, LibraryLock>();
  let compilingCompute = false;
  const buildOptions: BuildOptions = {
    entryPoints: [manifest.script],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    metafile: true,
    outfile: "bundle.js",
    logLevel: "silent",
    legalComments: "eof",
    plugins: [
      {
        name: "flash-project-only",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) => {
            signal?.throwIfAborted();
            if (args.path === "@flash/runtime") {
              invariant(
                !compilingCompute,
                "COMPUTE_CAPABILITY",
                "纯计算模块不能访问应用能力桥，请通过 args 传入数据。",
              );
              return { path: args.path, namespace: "flash-sdk" };
            }
            if (args.path.startsWith("@flash/lib/")) {
              const pinned = snapshot.draft.dependencyLock.find(
                (lib) => lib.alias === args.path,
              );
              const library = approved.find((lib) => lib.alias === args.path);
              invariant(
                library &&
                  pinned?.version === library.version &&
                  pinned.artifactHash === library.artifactHash,
                "LIBRARY_NOT_LOCKED",
                `审核库未锁定：${args.path}`,
              );
              used.set(library.alias, pinned);
              return { path: args.path, namespace: "flash-library" };
            }
            invariant(
              args.kind === "entry-point" || args.path.startsWith("."),
              "IMPORT_DENIED",
              `不允许导入：${args.path}`,
            );
            const path =
              args.kind === "entry-point"
                ? safePath(args.path)
                : resolveProjectPath(args.importer, args.path);
            invariant(
              files.has(path),
              "FILE_NOT_FOUND",
              `导入文件不存在：${path}`,
            );
            return { path, namespace: "flash-project" };
          });
          build.onLoad({ filter: /.*/, namespace: "flash-sdk" }, () => ({
            contents:
              "export const flash = globalThis.flash; export default flash;",
            loader: "js",
          }));
          build.onLoad(
            { filter: /.*/, namespace: "flash-library" },
            (args) => ({
              contents: approved.find((lib) => lib.alias === args.path)!.source,
              loader: "js",
            }),
          );
          build.onLoad(
            { filter: /.*/, namespace: "flash-project" },
            async (args) => {
              signal?.throwIfAborted();
              if (/\.(js|mjs)$/.test(args.path)) {
                const source = await text(args.path);
                inspectJavascript(source);
                return { contents: source, loader: "js" };
              }
              if (args.path.endsWith(".json"))
                return { contents: await text(args.path), loader: "json" };
              if (/\.(png|jpe?g|gif|webp|woff2)$/.test(args.path)) {
                invariant(
                  !compilingCompute,
                  "COMPUTE_RESOURCE",
                  "计算模块只支持 JS/JSON 依赖，文件内容通过 args 传入。",
                );
                return {
                  contents: `export default ${JSON.stringify(asset(`./${args.path}`, ""))}`,
                  loader: "js",
                };
              }
              throw new ProductError(
                "IMPORT_DENIED",
                `不支持导入的文件类型：${args.path}`,
              );
            },
          );
        },
      },
    ],
  };
  const result = await compiler.build(buildOptions);
  signal?.throwIfAborted();
  const javascript = result.outputFiles?.find((file) =>
    file.path.endsWith(".js"),
  )?.text;
  invariant(
    javascript !== undefined,
    "BUILD_FAILED",
    "打包未生成 JavaScript。",
  );
  invariant(
    !Object.values(result.metafile?.outputs ?? {}).some(
      (output) => output.imports.length,
    ),
    "UNRESOLVED_IMPORT",
    "产物包含未打包的依赖。",
  );
  const computeModules: Record<string, string> = {};
  if (manifest.capabilities.includes("compute.run")) {
    const entries = [...files.keys()]
      .filter((path) => /^compute\/[^/]+\.m?js$/.test(path))
      .sort();
    invariant(
      entries.length > 0 && entries.length <= 5,
      "COMPUTE_ENTRY",
      "计算能力需要 1–5 个 compute/*.js 模块。",
    );
    compilingCompute = true;
    for (const entry of entries) {
      signal?.throwIfAborted();
      const ast = parseJavascript(await text(entry), {
        ecmaVersion: "latest",
        sourceType: "module",
      }) as unknown as {
        body: Array<{
          type: string;
          declaration?: {
            id?: { name: string };
            declarations?: Array<{ id: { name: string } }>;
          };
          specifiers?: Array<{ exported?: { name: string } }>;
        }>;
      };
      invariant(
        ast.body.some(
          (node) =>
            node.type === "ExportNamedDeclaration" &&
            (node.declaration?.id?.name === "run" ||
              node.declaration?.declarations?.some(
                (declaration) => declaration.id.name === "run",
              ) ||
              node.specifiers?.some(
                (specifier) => specifier.exported?.name === "run",
              )),
        ),
        "COMPUTE_ENTRY",
        "计算模块必须导出 run(args) 函数。",
      );
      const built = await compiler.build({
        ...buildOptions,
        entryPoints: [entry],
        format: "iife",
        globalName: "__flashCompute",
        outfile: "compute.js",
      });
      const output = built.outputFiles?.find((file) =>
        file.path.endsWith(".js"),
      )?.text;
      invariant(
        output &&
          !Object.values(built.metafile?.outputs ?? {}).some(
            (output) => output.imports.length,
          ),
        "BUILD_FAILED",
        "计算模块打包失败。",
      );
      computeModules[entry] = output;
    }
  }
  const notices = [...used.keys()]
    .map((alias) => {
      const lib = approved.find((lib) => lib.alias === alias)!;
      return `${lib.packageName}@${lib.version}\n${lib.license}`;
    })
    .join("\n\n");
  for (const entry of Object.keys(computeModules))
    if (notices)
      computeModules[entry] +=
        `\n/* THIRD-PARTY NOTICES\n${notices.replaceAll("*/", "* /")}\n*/`;
  const finalJs = notices
    ? `${javascript}\n/* THIRD-PARTY NOTICES\n${notices.replaceAll("*/", "* /")}\n*/`
    : javascript;
  invariant(
    textBytes(html) +
      textBytes(stylesheet) +
      textBytes(finalJs) +
      Object.values(computeModules).reduce(
        (sum, source) => sum + textBytes(source),
        0,
      ) +
      [...resources].reduce(
        (sum, path) => sum + files.get(path)!.data.size,
        0,
      ) <=
      LIMITS.artifactBytes,
    "ARTIFACT_LIMIT",
    "生成产物超过容量限制。",
  );
  const computePart = Object.keys(computeModules).length
    ? { computeModules }
    : {};
  const contentHash = await sha256(
    JSON.stringify({
      html,
      css: stylesheet,
      javascript: finalJs,
      resources: [...resources]
        .sort()
        .map((path) => [path, files.get(path)!.blobId]),
      ...computePart,
      dependencies: snapshot.draft.dependencyLock,
    }),
  );
  const report: ValidationReport = {
    id: crypto.randomUUID(),
    projectId: snapshot.project.id,
    sourceHash: snapshot.draft.contentHash,
    buildProfile: BUILD_PROFILE,
    policyVersion: POLICY_VERSION,
    passed: true,
    diagnostics: [],
    createdAt: Date.now(),
  };
  const artifact: Artifact = {
    id: crypto.randomUUID(),
    projectId: snapshot.project.id,
    contentHash,
    sourceHash: snapshot.draft.contentHash,
    manifest,
    buildProfile: BUILD_PROFILE,
    dependencyLock: structuredClone(snapshot.draft.dependencyLock),
    runtimeProtocolVersion: 2,
    html,
    css: stylesheet,
    javascript: finalJs,
    ...computePart,
    resources: [...resources].sort().map((path) => ({
      path,
      blobId: files.get(path)!.blobId,
      mime: files.get(path)!.mime,
    })),
    validationReportId: report.id,
    createdAt: Date.now(),
  };
  return { artifact, report };
}
