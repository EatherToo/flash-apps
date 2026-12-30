export interface CloudEmailConfig {
  apiUrl: string;
  apiKey: string;
  from: string;
}

export interface CloudEmailSender {
  sendVerification(input: { to: string; url: string }): Promise<void>;
  sendPasswordReset(input: { to: string; url: string }): Promise<void>;
}

export function readCloudEmailConfig(env: NodeJS.ProcessEnv): CloudEmailConfig | null {
  const apiKey = env.CLOUD_EMAIL_API_KEY?.trim() ?? "";
  const from = env.CLOUD_EMAIL_FROM?.trim() ?? "";
  const apiUrlValue = env.CLOUD_EMAIL_API_URL?.trim() || "https://api.resend.com/emails";
  if (!apiKey && !from) return null;
  if (!apiKey || !from)
    throw new Error("CLOUD_EMAIL_API_KEY and CLOUD_EMAIL_FROM must both be configured");
  let apiUrl: URL;
  try {
    apiUrl = new URL(apiUrlValue);
  } catch {
    throw new Error("CLOUD_EMAIL_API_URL must be an absolute HTTP(S) URL");
  }
  const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  if (
    !["https:", "http:"].includes(apiUrl.protocol) ||
    (apiUrl.protocol === "http:" && !localHosts.has(apiUrl.hostname)) ||
    apiUrl.username ||
    apiUrl.password
  )
    throw new Error("CLOUD_EMAIL_API_URL must use HTTPS, or local HTTP");
  return { apiUrl: apiUrl.toString(), apiKey, from };
}

export function createCloudEmailSender(
  config: CloudEmailConfig,
  fetchImpl: typeof fetch = fetch,
): CloudEmailSender {
  async function send(to: string, subject: string, html: string): Promise<void> {
    const response = await fetchImpl(config.apiUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: config.from,
        to: [to],
        subject,
        html,
      }),
    });
    if (!response.ok)
      throw new Error(`Cloud email delivery failed with HTTP ${response.status}`);
  }
  return {
    sendVerification: ({ to, url }) => send(
      to,
      "验证你的 Flash 云端账号",
      `<p>请打开以下链接完成邮箱验证：</p><p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`,
    ),
    sendPasswordReset: ({ to, url }) => send(
      to,
      "重置你的 Flash 云端密码",
      `<p>请打开以下链接重置密码：</p><p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`,
    ),
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
