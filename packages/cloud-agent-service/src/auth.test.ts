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

  it("rejects weak secrets and insecure non-local public origins", async () => {
    await expect(createAuth({ secret: "too-short" })).rejects.toMatchObject({
      code: "INVALID_AUTH_CONFIG",
    });
    await expect(createAuth({ publicBaseUrl: "http://example.com" })).rejects.toMatchObject({
      code: "INVALID_AUTH_CONFIG",
    });
  });
});
