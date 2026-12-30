import { describe, expect, it } from "vitest";
import { AllowlistPrincipalResolver } from "./identity";
import type { AuthSession, AuthSessionProvider } from "./identity";

describe("AllowlistPrincipalResolver", () => {
  const session: AuthSession = {
    user: {
      id: "opaque-user-id",
      email: "alpha@example.com",
      emailVerified: true,
    },
  };

  function resolver(value: AuthSession | null, allowedEmails = ["ALPHA@example.com"]) {
    const sessions: AuthSessionProvider = {
      async getSession() {
        return value;
      },
    };
    return new AllowlistPrincipalResolver(sessions, allowedEmails);
  }

  it("creates a principal only from a verified allowlisted session", async () => {
    await expect(
      resolver(session).resolve(new Headers({ "x-user-id": "attacker" })),
    ).resolves.toEqual({ userId: "opaque-user-id", emailVerified: true });
  });

  it("rejects missing, unverified, and non-allowlisted sessions", async () => {
    const unverified: AuthSession = {
      user: { ...session.user, emailVerified: false },
    };
    for (const candidate of [
      resolver(null),
      resolver(unverified),
      resolver(session, ["other@example.com"]),
    ])
      await expect(candidate.resolve(new Headers())).resolves.toBeNull();
  });

  it("allows any verified user when no allowlist is configured (public mode)", async () => {
    const outsider: AuthSession = {
      user: { id: "public-user", email: "anyone@example.com", emailVerified: true },
    };
    await expect(resolver(outsider, []).resolve(new Headers()))
      .resolves.toEqual({ userId: "public-user", emailVerified: true });
    const unverified: AuthSession = {
      user: { ...outsider.user, emailVerified: false },
    };
    await expect(resolver(unverified, []).resolve(new Headers())).resolves.toBeNull();
  });
});
