import { parse } from "acorn";
import { ProductError, invariant } from "@flash/toolbox-contracts";

export function inspectJavascript(source: string): string[] {
  let tree: unknown;
  try {
    tree = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  } catch (error) {
    throw new ProductError(
      "SYNTAX_ERROR",
      error instanceof Error ? error.message : String(error),
    );
  }
  const libraries = new Set<string>();
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    const node = value as {
      type?: string;
      source?: { type?: string; value?: unknown };
      callee?: { type?: string; name?: string };
    };
    if (
      [
        "ImportDeclaration",
        "ExportNamedDeclaration",
        "ExportAllDeclaration",
        "ImportExpression",
      ].includes(node.type ?? "") &&
      typeof node.source?.value === "string" &&
      node.source.value.startsWith("@flash/lib/")
    )
      libraries.add(node.source.value);
    if (node.type === "ImportExpression")
      invariant(
        node.source?.type === "Literal" &&
          typeof node.source.value === "string",
        "IMPORT_DENIED",
        "不允许动态计算的模块地址。",
      );
    if (
      node.type === "CallExpression" &&
      node.callee?.type === "Identifier" &&
      node.callee.name === "require"
    )
      throw new ProductError(
        "IMPORT_DENIED",
        "生成应用只允许 ESM，不允许 require。",
      );
    for (const child of Object.values(value)) visit(child);
  }
  visit(tree);
  return [...libraries];
}
