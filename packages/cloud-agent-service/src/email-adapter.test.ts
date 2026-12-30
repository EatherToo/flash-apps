import { describe, expect, it, vi } from "vitest";
import { createCloudEmailSender, readCloudEmailConfig } from "./email-adapter";

describe("cloud email adapter", () => {
  it("returns null when email delivery is not configured", () => {
    expect(readCloudEmailConfig({})).toBeNull();
  });

  it("rejects partial or insecure production email configuration", () => {
    expect(() => readCloudEmailConfig({ CLOUD_EMAIL_API_KEY: "key" }))
      .toThrow("must both be configured");
    expect(() => readCloudEmailConfig({
      CLOUD_EMAIL_API_KEY: "key",
      CLOUD_EMAIL_FROM: "no-reply@example.com",
      CLOUD_EMAIL_API_URL: "http://mail.example.com/send",
    })).toThrow("must use HTTPS");
  });

  it("sends verification and reset messages through the configured HTTPS API", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 202 }));
    const config = readCloudEmailConfig({
      CLOUD_EMAIL_API_KEY: "email-secret",
      CLOUD_EMAIL_FROM: "Flash <no-reply@example.com>",
      CLOUD_EMAIL_API_URL: "https://mail.example.com/send",
    })!;
    const sender = createCloudEmailSender(config, fetchImpl as unknown as typeof fetch);
    await sender.sendVerification({
      to: "user@example.com",
      url: "https://app.example.com/api/auth/verify-email?token=a&next=<b>",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://mail.example.com/send");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      authorization: "Bearer email-secret",
      "content-type": "application/json",
    });
    const body = JSON.parse(String(init.body)) as {
      from: string;
      to: string[];
      subject: string;
      html: string;
    };
    expect(body.from).toBe("Flash <no-reply@example.com>");
    expect(body.to).toEqual(["user@example.com"]);
    expect(body.subject).toContain("验证");
    expect(body.html).toContain("&lt;b&gt;");
    expect(body.html).not.toContain("<b>");

    await sender.sendPasswordReset({
      to: "user@example.com",
      url: "https://app.example.com/reset-password?token=t",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("fails when the email provider rejects the request", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 503 }));
    const sender = createCloudEmailSender({
      apiUrl: "https://mail.example.com/send",
      apiKey: "email-secret",
      from: "no-reply@example.com",
    }, fetchImpl as unknown as typeof fetch);
    await expect(sender.sendVerification({
      to: "user@example.com",
      url: "https://app.example.com/verify",
    })).rejects.toThrow("HTTP 503");
  });
});
