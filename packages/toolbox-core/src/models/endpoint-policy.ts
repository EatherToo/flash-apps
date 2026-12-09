import { invariant, ProductError } from "@flash/toolbox-contracts";

export function normalizeProviderUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new ProductError("INVALID_PROVIDER_URL", "模型服务地址无效。");
  }
  invariant(
    url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)),
    "INVALID_PROVIDER_URL",
    "模型服务需要 HTTPS，本机开发地址除外。",
  );
  invariant(
    !url.username && !url.password && !url.search && !url.hash,
    "INVALID_PROVIDER_URL",
    "服务地址不能包含凭据、查询参数或片段。",
  );
  return url.href.replace(/\/+$/, "");
}

export function boundFetch(
  baseUrl: string,
  fetcher: typeof fetch,
): typeof fetch {
  return async (input, init) => {
    const target = new URL(
      input instanceof Request ? input.url : String(input),
    );
    const base = new URL(baseUrl);
    invariant(
      target.origin === base.origin &&
        target.pathname.startsWith(`${base.pathname.replace(/\/$/, "")}/`),
      "PROVIDER_DESTINATION",
      "拒绝向未配置的模型端点发送请求。",
    );
    return fetcher(input, {
      ...init,
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  };
}
