import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize, resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

export function dependencyViolation(file, specifier) {
  const target = specifier.startsWith(".")
    ? normalize(join(dirname(file), specifier)).replace(/\.(?:tsx?|js)$/, "")
    : undefined;
  if (
    (target && [...removedEntries].some((entry) => entry.replace(/\.(?:tsx?|js)$/, "") === target)) ||
    /^@flash\/toolbox-core\//.test(specifier) ||
    /^@flash\/agent-loop\/providers\/(?:openai|anthropic)$/.test(specifier)
  )
    return "Import the current module or public entry instead of a removed compatibility path";
  if (
    file.startsWith("packages/agent-loop-sdk/") &&
    (/^@flash\/toolbox/.test(specifier) ||
      /apps\/|toolbox-core|toolbox-contracts/.test(specifier))
  )
    return "SDK must not depend on the product";
  if (
    file.startsWith("packages/toolbox-contracts/") &&
    /^@flash\/agent-loop|^@flash\/toolbox-core|react|dexie|apps\//.test(
      specifier,
    )
  )
    return "Contracts must remain platform-neutral";
  if (
    file.startsWith("packages/toolbox-core/") &&
    (/^(?:react(?:-dom)?(?:\/|$)|@assistant-ui\/|@radix-ui\/|zustand$)/.test(
      specifier,
    ) ||
      /apps\//.test(specifier))
  )
    return "Product core must not depend on presentation";
  if (
    file.startsWith("packages/toolbox-compiler/") &&
    (/^@flash\/(?:toolbox-core|agent-loop)|^apps\//.test(specifier) ||
      /^(?:react(?:-dom)?|dexie|zustand)(?:\/|$)/.test(specifier))
  )
    return "Compiler must remain a pure, platform-neutral package";
  if (
    file.startsWith("packages/cloud-agent-service/") &&
    (/^(?:react(?:-dom)?(?:\/|$)|@assistant-ui\/|@radix-ui\/|zustand$)/.test(specifier) ||
      /^@flash\/toolbox-core(?:\/|$)/.test(specifier) ||
      /apps\//.test(specifier))
  )
    return "Cloud Agent service must remain Node-only and independent of browser product services";
  if (
    file.startsWith("apps/toolbox/") &&
    /^@flash\/cloud-agent-service(?:\/|$)/.test(specifier)
  )
    return "Browser product must call cloud APIs instead of importing Node-only service code";
  if (file.includes("/product/") && /(?:^|\/)prototype(?:\/|$)/.test(specifier))
    return "Production features must not depend on prototype state";
  if (
    file.includes("/workers/") &&
    /(?:^|\/)(?:services|app-context|database-lifecycle)(?:\.|$)/.test(
      specifier,
    )
  )
    return "Workers must use neutral contracts and own their connections";
  if (
    file.startsWith("apps/runtime/") &&
    /^@flash\/toolbox-core/.test(specifier)
  )
    return "The isolated runtime must not import host product services";
}

const removedEntries = new Set([
  ...[
    "app-data", "artifact", "artifact-integrity", "attachments", "binary-storage",
    "broker", "diagnostics", "file-capabilities", "input-submission", "input-writer",
    "libraries", "model-errors", "offline-readiness", "install-surface", "platform-update", "preview",
    "publishing", "recovery", "workspace-backup", "worker-session",
  ].map(name => `packages/toolbox-core/src/${name}.ts`),
  "packages/toolbox-core/src/storage.ts",
  "packages/toolbox-core/src/agent.ts",
  "packages/toolbox-core/src/providers.ts",
  "packages/toolbox-core/src/database.ts",
  "packages/toolbox-core/src/backup.ts",
  "packages/toolbox-core/src/runtime.ts",
  "packages/toolbox-core/src/maintenance.ts",
  "packages/toolbox-core/src/tool-activity.ts",
  "packages/toolbox-core/src/execution-timeline.ts",
  "apps/toolbox/src/product/services.ts",
  "apps/toolbox/src/product/Chat.tsx",
  "apps/toolbox/src/product/EditorPage.tsx",
  "apps/toolbox/src/product/Settings.tsx",
  "apps/toolbox/src/product/AppFrame.tsx",
  "apps/toolbox/src/product/ExecutionCard.tsx",
  "packages/agent-loop-sdk/src/responses.ts",
]);
const publicEntries = new Set([
  "packages/toolbox-core/src/index.ts",
  "packages/toolbox-contracts/src/index.ts",
  "packages/cloud-agent-service/src/index.ts",
  "packages/agent-loop-sdk/src/providers.ts",
]);
function sourceFiles(directory) {
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (
      [
        "node_modules",
        "dist",
        "test-results",
        "playwright-report",
        ".git",
      ].includes(entry.name)
    )
      continue;
    const file = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...sourceFiles(file));
    else if (/\.(?:tsx?|m?js)$/.test(file) && !/\.(?:test|spec)\./.test(file))
      result.push(file);
  }
  return result;
}
export function checkArchitecture(root = process.cwd()) {
  const violations = [],
    graph = new Map();
  for (const entry of removedEntries)
    if (existsSync(join(root, entry)))
      violations.push(`${entry}: removed compatibility entries must not be recreated`);
  const files = ["packages", "apps"].flatMap((directory) =>
    sourceFiles(join(root, directory)),
  );
  for (const absolute of files) {
    const file = relative(root, absolute).replaceAll("\\", "/");
    const source = ts.createSourceFile(
      absolute,
      readFileSync(absolute, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const dependencies = [];
    const inspect = (node) => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        const specifier = node.arguments[0].text;
        const violation = dependencyViolation(file, specifier);
        if (violation) violations.push(`${file}: ${violation} (${specifier})`);
      }
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const specifier = node.moduleSpecifier.text;
        const violation = dependencyViolation(file, specifier);
        if (violation) violations.push(`${file}: ${violation} (${specifier})`);
        const typeOnly =
          node.isTypeOnly ||
          (ts.isImportDeclaration(node) &&
            (node.importClause?.isTypeOnly ||
              (node.importClause?.namedBindings &&
                ts.isNamedImports(node.importClause.namedBindings) &&
                !node.importClause.name &&
                node.importClause.namedBindings.elements.every(
                  (item) => item.isTypeOnly,
                ))));
        if (!typeOnly && specifier.startsWith(".")) {
          const base = normalize(
            join(dirname(absolute), specifier.replace(/\.js$/, "")),
          );
          const target = [
            base + ".ts",
            base + ".tsx",
            base + ".js",
            join(base, "index.ts"),
          ].find(existsSync);
          if (target) dependencies.push(target);
        }
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        ts.isIdentifier(node.left.expression) &&
        node.left.expression.text === "session" &&
        [
          "start",
          "enqueue",
          "close",
          "cancelInput",
          "resumeQueue",
          "waitForIdle",
        ].includes(node.left.name.text)
      )
        violations.push(
          `${file}: compose a SessionPort instead of overwriting session.${node.left.name.text}`,
        );
      ts.forEachChild(node, inspect);
    };
    inspect(source);
    if (
      publicEntries.has(file) &&
      source.statements.some(
        (statement) =>
          !ts.isExportDeclaration(statement) && !ts.isEmptyStatement(statement),
      )
    )
      violations.push(
        `${file}: public entries must contain re-exports only`,
      );
    graph.set(absolute, dependencies);
  }
  const visited = new Set(),
    active = new Set();
  function visit(file, trail) {
    if (active.has(file)) {
      violations.push(
        `Runtime import cycle: ${[...trail.slice(trail.indexOf(file)), file].map((item) => relative(root, item)).join(" -> ")}`,
      );
      return;
    }
    if (visited.has(file)) return;
    active.add(file);
    for (const dependency of graph.get(file) ?? [])
      visit(dependency, [...trail, file]);
    active.delete(file);
    visited.add(file);
  }
  for (const file of graph.keys()) visit(file, []);
  return { files: files.length, violations };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const result = checkArchitecture();
  for (const violation of result.violations) console.error(violation);
  console.log(
    `Architecture: ${result.files} files, ${result.violations.length} violations`,
  );
  if (result.violations.length) process.exitCode = 1;
}
