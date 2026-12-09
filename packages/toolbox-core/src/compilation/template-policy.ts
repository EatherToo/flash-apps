import { parse, serialize } from "parse5";
import type { DefaultTreeAdapterMap } from "parse5";
import * as cssTree from "css-tree";
import { invariant, ProductError } from "@flash/toolbox-contracts";
import type { AppManifest } from "@flash/toolbox-contracts";
import { resolveProjectPath } from "./paths";
type HtmlNode = DefaultTreeAdapterMap["node"];
export type AssetResolver = (request: string, importer: string) => string;

export function prepareCss(
  source: string,
  path: string,
  asset: AssetResolver,
): string {
  const ast = cssTree.parse(source, {
    parseCustomProperty: true,
    positions: true,
    onParseError(error) {
      throw new ProductError("CSS_ERROR", error.message);
    },
  });
  cssTree.walk(ast, (node) => {
    if (node.type === "Atrule" && node.name.toLowerCase() === "import")
      throw new ProductError(
        "IMPORT_DENIED",
        "CSS @import 暂不支持，请合并到 style.css。",
      );
    if (node.type === "Url") node.value = asset(node.value, path);
  });
  return cssTree.generate(ast);
}
export function prepareHtml(
  source: string,
  manifest: AppManifest,
  asset: AssetResolver,
): string {
  const document = parse(source);
  function walk(node: HtmlNode) {
    if ("tagName" in node) {
      const tag = node.tagName.toLowerCase();
      invariant(
        !["base", "iframe", "object", "embed"].includes(tag),
        "HTML_DENIED",
        `应用模板不允许 <${tag}>。`,
      );
      if (tag === "meta")
        invariant(
          !node.attrs.some((attr) => attr.name.toLowerCase() === "http-equiv"),
          "HTML_DENIED",
          "应用模板不能修改安全策略或自动跳转。",
        );
      for (const attr of node.attrs) {
        invariant(
          !attr.name.toLowerCase().startsWith("on"),
          "HTML_DENIED",
          "请通过 main.js 注册事件，不使用内联事件属性。",
        );
        invariant(
          !["srcdoc", "srcset", "ping", "action", "formaction"].includes(
            attr.name,
          ),
          "HTML_DENIED",
          `暂不允许属性：${attr.name}`,
        );
        if (attr.name === "style") {
          const declaration = cssTree.parse(attr.value, {
            context: "declarationList",
            parseCustomProperty: true,
            onParseError(error) {
              throw error;
            },
          });
          cssTree.walk(declaration, (n) => {
            if (n.type === "Url") n.value = asset(n.value, manifest.entry);
          });
          attr.value = cssTree.generate(declaration);
        }
        if (
          (attr.name === "src" || attr.name === "href") &&
          !["script", "link"].includes(tag)
        ) {
          if (tag === "a" && attr.name === "href")
            invariant(
              attr.value.startsWith("#"),
              "NETWORK_DENIED",
              "模板只允许页内链接。",
            );
          else attr.value = asset(attr.value, manifest.entry);
        }
      }
      if (tag === "script") {
        const src = node.attrs.find((a) => a.name === "src")?.value;
        invariant(
          src &&
            resolveProjectPath(manifest.entry, src) === manifest.script &&
            !node.childNodes.some(
              (child) => "value" in child && child.value.trim(),
            ),
          "HTML_DENIED",
          "模板只允许引用 main.js，禁止内联或外部脚本。",
        );
        if (node.parentNode && "childNodes" in node.parentNode)
          node.parentNode.childNodes = node.parentNode.childNodes.filter(
            (child) => child !== node,
          );
        return;
      }
      if (tag === "link") {
        const href = node.attrs.find((a) => a.name === "href")?.value;
        invariant(
          node.attrs.find((a) => a.name === "rel")?.value === "stylesheet" &&
            href &&
            resolveProjectPath(manifest.entry, href) === manifest.stylesheet,
          "HTML_DENIED",
          "模板只允许引用 style.css。",
        );
        if (node.parentNode && "childNodes" in node.parentNode)
          node.parentNode.childNodes = node.parentNode.childNodes.filter(
            (child) => child !== node,
          );
        return;
      }
      if ("content" in node) walk(node.content as HtmlNode);
    }
    if ("childNodes" in node)
      for (const child of [...node.childNodes]) walk(child);
  }
  walk(document);
  return serialize(document);
}
