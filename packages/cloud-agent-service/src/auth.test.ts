import { afterEach, describe, expect, it } from "vitest";
import { createPrivateAuth } from "./auth";

describe("createPrivateAuth", () => {
  const active: Array<{ dispose(): void; handler(request: Request): Promise<Response> }> = [];
  afterEach(() => {
    for (const auth of active.splice(0)) auth.dispose();
  });

  async function createAuth(overrides: Partial<Parameters<typeof createPrivateAuth>[0]> = {}) {
    const auth = await createPrivateAuth({
      databasePath: ":memory:",
      secret: "test-secret-with-more-than-thirty-two-characters",
      publicBaseUrl: "http://localhost:3000",
      allowedEmails: ["alpha@example.com"],
      ...overrides,
    });
    active.push(auth);
    return auth;
  }

  it("initializes Better Auth against SQLite and returns an anonymous session as null", async () => {
    const auth = await createAuth();
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/get-session"),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toBeNull();
  });

  it("restricts signup to allowlisted emails and requires verification before sessions", async () => {
    const verification: string[] = [];
    const auth = await createAuth({ emailVerificationSink: ({ url }) => { verification.push(url); } });
    const signup = async (email: string) => auth.handler(new Request(
      "http://localhost:3000/api/auth/sign-up/email",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({
          name: "Alpha",
          email,
          password: "A-safe-test-password-123!",
        }),
      },
    ));
    const rejected = await signup("outsider@example.com");
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    const accepted = await signup("alpha@example.com");
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ token: null, user: { emailVerified: false } });
    expect(verification).toHaveLength(1);

    const unverified = await auth.handler(new Request(
      "http://localhost:3000/api/auth/sign-in/email",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email: "alpha@example.com", password: "A-safe-test-password-123!" }),
      },
    ));
    expect(unverified.status).toBe(403);

    const verified = await auth.handler(new Request(verification[0]!));
    expect(verified.status).toBeLessThan(400);
    const signedIn = await auth.handler(new Request(
      "http://localhost:3000/api/auth/sign-in/email",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email: "alpha@example.com", password: "A-safe-test-password-123!" }),
      },
    ));
    expect(signedIn.status).toBe(200);
    const cookies = signedIn.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ");
    const sessionResponse = await auth.handler(new Request(
      "http://localhost:3000/api/auth/get-session",
      { headers: { cookie: cookies } },
    ));
    expect(sessionResponse.status).toBe(200);
    expect(await sessionResponse.json()).toMatchObject({ user: { emailVerified: true } });
  });

  it("invalidates the session when signing out", async () => {
    const verification: string[] = [];
    const auth = await createAuth({ emailVerificationSink: ({ url }) => { verification.push(url); } });
    await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ name: "Alpha", email: "alpha@example.com", password: "A-safe-test-password-123!" }),
    }));
    await auth.handler(new Request(verification[0]!));
    const signedIn = await auth.handler(new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ email: "alpha@example.com", password: "A-safe-test-password-123!" }),
    }));
    const cookie = signedIn.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    const signedOut = await auth.handler(new Request("http://localhost:3000/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000", cookie },
      body: "{}",
    }));
    expect(signedOut.status).toBe(200);
    const session = await auth.handler(new Request("http://localhost:3000/api/auth/get-session", {
      headers: { cookie },
    }));
    expect(await session.json()).toBeNull();
  });

  it("resets a password once and invalidates existing sessions", async () => {
    const verification: string[] = [];
    const passwordReset: string[] = [];
    const auth = await createAuth({
      emailVerificationSink: ({ url }) => { verification.push(url); },
      passwordResetSink: ({ url }) => { passwordReset.push(url); },
    });
    await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({
        name: "Alpha",
        email: "alpha@example.com",
        password: "A-safe-test-password-123!",
      }),
    }));
    await auth.handler(new Request(verification[0]!));
    const signedIn = await auth.handler(new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ email: "alpha@example.com", password: "A-safe-test-password-123!" }),
    }));
    const cookie = signedIn.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");

    const resetRequested = await auth.handler(new Request(
      "http://localhost:3000/api/auth/request-password-reset",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({
          email: "alpha@example.com",
          redirectTo: "http://localhost:3000/reset-password",
        }),
      },
    ));
    expect(resetRequested.status).toBe(200);
    expect(passwordReset).toHaveLength(1);

    const resetUrl = new URL(passwordReset[0]!);
    const resetToken = resetUrl.pathname.split("/").at(-1);
    const reset = await auth.handler(new Request(
      "http://localhost:3000/api/auth/reset-password",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({
          token: resetToken,
          newPassword: "A-new-safe-password-456!",
        }),
      },
    ));
    expect(reset.status).toBe(200);
    const reusedReset = await auth.handler(new Request(
      "http://localhost:3000/api/auth/reset-password",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({
          token: resetToken,
          newPassword: "A-second-password-789!",
        }),
      },
    ));
    expect(reusedReset.status).toBeGreaterThanOrEqual(400);

    const oldSession = await auth.handler(new Request(
      "http://localhost:3000/api/auth/get-session",
      { headers: { cookie } },
    ));
    expect(await oldSession.json()).toBeNull();

    const oldPassword = await auth.handler(new Request(
      "http://localhost:3000/api/auth/sign-in/email",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email: "alpha@example.com", password: "A-safe-test-password-123!" }),
      },
    ));
    expect(oldPassword.status).toBeGreaterThanOrEqual(400);

    const newPassword = await auth.handler(new Request(
      "http://localhost:3000/api/auth/sign-in/email",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email: "alpha@example.com", password: "A-new-safe-password-456!" }),
      },
    ));
    expect(newPassword.status).toBe(200);
  });

  it("deletes the authenticated account and its sessions after password confirmation", async () => {
    const verification: string[] = [];
    const auth = await createAuth({ emailVerificationSink: ({ url }) => { verification.push(url); } });
    await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ name: "Alpha", email: "alpha@example.com", password: "A-safe-test-password-123!" }),
    }));
    await auth.handler(new Request(verification[0]!));
    const signedIn = await auth.handler(new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ email: "alpha@example.com", password: "A-safe-test-password-123!" }),
    }));
    const headers = new Headers({
      cookie: signedIn.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; "),
    });

    await expect(auth.deleteAccount(headers, "wrong-password")).rejects.toMatchObject({
      code: "ACCOUNT_DELETE_REJECTED",
    });
    await auth.deleteAccount(headers, "A-safe-test-password-123!");
    const session = await auth.handler(new Request("http://localhost:3000/api/auth/get-session", { headers }));
    expect(await session.json()).toBeNull();
    const signInAgain = await auth.handler(new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ email: "alpha@example.com", password: "A-safe-test-password-123!" }),
    }));
    expect(signInAgain.status).toBeGreaterThanOrEqual(400);
  });

  it("supports public registration when the allowlist is empty while still requiring verification", async () => {
    const verification: string[] = [];
    const auth = await createAuth({
      allowedEmails: [],
      emailVerificationSink: ({ url }) => { verification.push(url); },
    });
    const signup = await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ name: "Public", email: "outsider@example.com", password: "A-safe-test-password-123!" }),
    }));
    expect(signup.status).toBe(200);
    expect(await signup.json()).toMatchObject({ user: { emailVerified: false } });
    expect(verification).toHaveLength(1);
    const unverified = await auth.handler(new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ email: "outsider@example.com", password: "A-safe-test-password-123!" }),
    }));
    expect(unverified.status).toBe(403);
  });

  it("rate limits repeated auth attempts by IP and path", async () => {
    const auth = await createAuth({
      rateLimit: {
        enabled: true,
        window: 60,
        max: 100,
        customRules: { "/sign-in/email": { window: 60, max: 2 } },
      },
    });
    const attempt = () => auth.handler(new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "x-forwarded-for": "203.0.113.10",
      },
      body: JSON.stringify({ email: "alpha@example.com", password: "wrong-password-123!" }),
    }));
    const statuses: number[] = [];
    for (let index = 0; index < 3; index += 1) statuses.push((await attempt()).status);
    expect(statuses).toContain(429);
  });

  it("rate limits repeated auth attempts by normalized email even across client IPs", async () => {
    const auth = await createAuth({
      rateLimit: {
        enabled: true,
        window: 60,
        max: 100,
      },
    });
    const attempt = (index: number) => auth.handler(new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "x-forwarded-for": `203.0.113.${index + 1}`,
      },
      body: JSON.stringify({ email: "Alpha@Example.com", password: "wrong-password-123!" }),
    }));
    const statuses: number[] = [];
    for (let index = 0; index < 11; index += 1) statuses.push((await attempt(index)).status);
    expect(statuses.at(-1)).toBe(429);
    expect(statuses.slice(0, 10)).not.toContain(429);
  });

  it("rejects cross-origin writes on Better Auth endpoints", async () => {
    const auth = await createAuth({
      allowedEmails: [],
      rateLimit: { enabled: false },
    });
    const crossOrigin = (path: string, body: unknown) => auth.handler(new Request(
      `http://localhost:3000/api/auth${path}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://attacker.example" },
        body: JSON.stringify(body),
      },
    ));
    await expect(crossOrigin("/sign-up/email", {
      name: "Attacker",
      email: "attacker@example.com",
      password: "A-safe-test-password-123!",
    })).resolves.toMatchObject({ status: 403 });
    await expect(crossOrigin("/sign-in/email", {
      email: "alpha@example.com",
      password: "A-safe-test-password-123!",
    })).resolves.toMatchObject({ status: 403 });
    await expect(crossOrigin("/request-password-reset", {
      email: "alpha@example.com",
      redirectTo: "http://localhost:3000/reset-password",
    })).resolves.toMatchObject({ status: 403 });
    await expect(crossOrigin("/reset-password", {
      token: "some-token",
      newPassword: "A-safe-test-password-456!",
    })).resolves.toMatchObject({ status: 403 });
    await expect(crossOrigin("/sign-out", {})).resolves.toMatchObject({ status: 403 });
  });

  it("rejects expired password reset tokens and does not reveal account existence", async () => {
    const verification: string[] = [];
    const passwordReset: string[] = [];
    const auth = await createAuth({
      allowedEmails: [],
      resetPasswordTokenExpiresIn: 0.05,
      emailVerificationSink: ({ url }) => { verification.push(url); },
      passwordResetSink: ({ url }) => { passwordReset.push(url); },
    });
    await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({
        name: "Alpha",
        email: "alpha@example.com",
        password: "A-safe-test-password-123!",
      }),
    }));
    await auth.handler(new Request(verification[0]!));
    const unknown = await auth.handler(new Request(
      "http://localhost:3000/api/auth/request-password-reset",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({
          email: "missing@example.com",
          redirectTo: "http://localhost:3000/reset-password",
        }),
      },
    ));
    expect(unknown.status).toBe(200);
    expect(passwordReset).toHaveLength(0);
    const requested = await auth.handler(new Request(
      "http://localhost:3000/api/auth/request-password-reset",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({
          email: "alpha@example.com",
          redirectTo: "http://localhost:3000/reset-password",
        }),
      },
    ));
    expect(requested.status).toBe(200);
    const token = new URL(passwordReset[0]!).pathname.split("/").at(-1);
    expect(token).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const expired = await auth.handler(new Request(
      "http://localhost:3000/api/auth/reset-password",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({
          token,
          newPassword: "A-new-safe-password-456!",
        }),
      },
    ));
    expect(expired.status).toBeGreaterThanOrEqual(400);
  });

  it("rejects weak secrets and insecure non-local public origins", async () => {
    await expect(createAuth({ secret: "too-short" })).rejects.toMatchObject({
      code: "INVALID_AUTH_CONFIG",
    });
    await expect(createAuth({ publicBaseUrl: "http://example.com" })).rejects.toMatchObject({
      code: "INVALID_AUTH_CONFIG",
    });
  });
});
