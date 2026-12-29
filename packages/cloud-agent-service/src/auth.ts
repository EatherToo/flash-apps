import { chmod, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { betterAuth } from "better-auth";
import { AllowlistPrincipalResolver } from "./identity";
import type { AuthSession, AuthSessionProvider } from "./identity";

const DatabaseSync: typeof import("node:sqlite").DatabaseSync =
  createRequire(import.meta.url)("node:sqlite").DatabaseSync;

export interface PrivateAuthOptions {
  databasePath: string;
  secret: string;
  publicBaseUrl: string;
  allowedEmails: readonly string[];
  emailVerificationSink?: (input: { user: { id: string; email: string }; url: string }) => Promise<void> | void;
}

export class AuthConfigurationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AuthConfigurationError";
  }
}

export class BetterAuthSessionProvider implements AuthSessionProvider {
  constructor(
    private readonly lookup: (headers: Headers) => Promise<AuthSession | null>,
  ) {}

  async getSession(headers: Headers): Promise<AuthSession | null> {
    return this.lookup(headers);
  }
}

export async function createPrivateAuth(options: PrivateAuthOptions) {
  const publicUrl = parsePublicBaseUrl(options.publicBaseUrl);
  if (typeof options.secret !== "string" || options.secret.length < 32)
    throw new AuthConfigurationError("INVALID_AUTH_CONFIG", "Auth secret must be at least 32 characters");

  const allowedEmails = options.allowedEmails.map((email) => email.trim().toLowerCase()).filter(Boolean);
  if (allowedEmails.length === 0)
    throw new AuthConfigurationError("INVALID_AUTH_CONFIG", "At least one allowlisted email is required");

  const databasePath = options.databasePath === ":memory:"
    ? options.databasePath
    : resolve(options.databasePath);
  if (databasePath !== ":memory:")
    await mkdir(dirname(databasePath), { recursive: true, mode: 0o700 });

  const database = new DatabaseSync(databasePath);
  try {
    database.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=2000;
    `);
    const auth = betterAuth({
      database,
      secret: options.secret,
      baseURL: publicUrl.origin,
      trustedOrigins: [publicUrl.origin],
      emailAndPassword: {
        enabled: true,
        disableSignUp: false,
        requireEmailVerification: true,
      },
      emailVerification: {
        sendOnSignUp: true,
        async sendVerificationEmail({ user, url }) {
          await service.emailVerificationSink?.({ user: { id: user.id, email: user.email }, url });
        },
      },
      databaseHooks: {
        user: {
          create: {
            async before(user) {
              return options.allowedEmails.includes(String(user.email).trim().toLowerCase());
            },
          },
        },
      },
      advanced: {
        backgroundTasks: { handler: promise => { void promise; } },
        useSecureCookies: publicUrl.protocol === "https:",
        defaultCookieAttributes: {
          httpOnly: true,
          secure: publicUrl.protocol === "https:",
          sameSite: "lax",
        },
      },
      session: {
        expiresIn: 60 * 60 * 24 * 7,
        updateAge: 60 * 60 * 12,
      },
    });
    const context = await auth.$context;
    await context.runMigrations();
    if (databasePath !== ":memory:")
      await chmod(databasePath, 0o600);

    const sessions = new BetterAuthSessionProvider(async (headers) => {
      const result = await auth.api.getSession({ headers });
      return result
        ? {
            user: {
              id: result.user.id,
              email: result.user.email,
              emailVerified: result.user.emailVerified,
            },
          }
        : null;
    });
    const principalResolver = new AllowlistPrincipalResolver(sessions, allowedEmails);
    let disposed = false;
    const service = {
      auth,
      sessions,
      principalResolver,
      emailVerificationSink: options.emailVerificationSink,
      handler: (request: Request) => auth.handler(request),
      dispose() {
        if (disposed) return;
        database.close();
        disposed = true;
      },
    };
    return service;
  } catch (error) {
    database.close();
    throw error;
  }
}

function parsePublicBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AuthConfigurationError("INVALID_AUTH_CONFIG", "Public base URL must be an absolute HTTP(S) URL");
  }
  const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    (url.protocol !== "https:" && !localHosts.has(url.hostname)) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new AuthConfigurationError("INVALID_AUTH_CONFIG", "Public base URL must be HTTPS, or local HTTP for development");
  return url;
}
