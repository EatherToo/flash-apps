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
  passwordResetSink?: (input: { user: { id: string; email: string }; url: string }) => Promise<void> | void;
  isAccountBlocked?: (userId: string) => Promise<boolean> | boolean;
  resetPasswordTokenExpiresIn?: number;
  rateLimit?: {
    enabled?: boolean;
    window?: number;
    max?: number;
    customRules?: Record<string, { window: number; max: number }>;
  };
}

export class AuthConfigurationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AuthConfigurationError";
  }
}

export class AuthOperationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AuthOperationError";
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
    const emailAttempts = new Map<string, number[]>();
  const emailRateRules: Record<string, { windowMs: number; max: number }> = {
    "/sign-up/email": { windowMs: 60_000, max: 5 },
    "/sign-in/email": { windowMs: 60_000, max: 10 },
    "/send-verification-email": { windowMs: 60_000, max: 5 },
    "/request-password-reset": { windowMs: 60_000, max: 5 },
    "/reset-password": { windowMs: 60_000, max: 5 },
  };
  async function handler(request: Request): Promise<Response> {
    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      if (request.headers.get("origin") !== publicUrl.origin) {
        return new Response(JSON.stringify({ code: "ORIGIN_FORBIDDEN" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }
    }
    const path = new URL(request.url).pathname.replace(/^\/api\/auth/, "");
    const rule = emailRateRules[path];
    if (rule && method === "POST") {
      let email = "";
      try {
        const body = await request.clone().json() as { email?: unknown };
        if (typeof body.email === "string") email = body.email.trim().toLowerCase();
      } catch {
        email = "";
      }
      if (email) {
        const now = Date.now();
        const key = `${path}:${email}`;
        const attempts = (emailAttempts.get(key) ?? []).filter((time) => now - time < rule.windowMs);
        if (attempts.length >= rule.max) {
          emailAttempts.set(key, attempts);
          return new Response(JSON.stringify({ message: "Too many requests" }), {
            status: 429,
            headers: { "content-type": "application/json" },
          });
        }
        attempts.push(now);
        emailAttempts.set(key, attempts);
        if (emailAttempts.size > 10_000) {
          for (const [attemptKey, times] of emailAttempts) {
            if (!times.some((time) => now - time < rule.windowMs)) emailAttempts.delete(attemptKey);
          }
        }
      }
    }
    return auth.handler(request);
  }

  const auth = betterAuth({
      database,
      secret: options.secret,
      baseURL: publicUrl.origin,
      trustedOrigins: [publicUrl.origin],
      emailAndPassword: {
        enabled: true,
        disableSignUp: false,
        requireEmailVerification: true,
        revokeSessionsOnPasswordReset: true,
        resetPasswordTokenExpiresIn: options.resetPasswordTokenExpiresIn ?? 60 * 60,
        async sendResetPassword({ user, url }) {
          await service.passwordResetSink?.({ user: { id: user.id, email: user.email }, url });
        },
      },
      emailVerification: {
        sendOnSignUp: true,
        async sendVerificationEmail({ user, url }) {
          await service.emailVerificationSink?.({ user: { id: user.id, email: user.email }, url });
        },
      },
      user: {
        deleteUser: { enabled: true },
      },
      rateLimit: {
        enabled: options.rateLimit?.enabled ?? true,
        window: options.rateLimit?.window ?? 60,
        max: options.rateLimit?.max ?? 100,
        customRules: options.rateLimit?.customRules ?? {
          "/sign-in/email": { window: 60, max: 10 },
          "/sign-up/email": { window: 60, max: 20 },
          "/send-verification-email": { window: 60, max: 5 },
          "/request-password-reset": { window: 60, max: 5 },
          "/reset-password": { window: 60, max: 5 },
        },
      },
      databaseHooks: {
        user: {
          create: {
            async before(user) {
              if (allowedEmails.length === 0) return true;
              return allowedEmails.includes(String(user.email).trim().toLowerCase());
            },
          },
        },
        session: {
          create: {
            async before(session) {
              if (options.isAccountBlocked && await options.isAccountBlocked(String(session.userId)))
                return false;
              return true;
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
      passwordResetSink: options.passwordResetSink,
      handler,
      async verifyPassword(headers: Headers, password: string): Promise<void> {
        const session = await auth.api.getSession({ headers });
        if (!session)
          throw new AuthOperationError("AUTH_REQUIRED", "Authentication is required");
        if (typeof password !== "string" || password.length === 0)
          throw new AuthOperationError("ACCOUNT_DELETE_REJECTED", "Password is required");
        const account = await context.internalAdapter.findCredentialAccount(session.user.id);
        if (!account?.password)
          throw new AuthOperationError("ACCOUNT_DELETE_REJECTED", "Credential account is not available");
        const valid = await context.password.verify({ hash: account.password, password });
        if (!valid)
          throw new AuthOperationError("ACCOUNT_DELETE_REJECTED", "Password is incorrect");
      },
      async deleteAccount(headers: Headers, password?: string): Promise<void> {
        const session = await auth.api.getSession({ headers });
        if (!session)
          throw new AuthOperationError("AUTH_REQUIRED", "Authentication is required");
        try {
          await auth.api.deleteUser({
            headers,
            body: password === undefined ? {} : { password },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : "Account deletion failed";
          throw new AuthOperationError("ACCOUNT_DELETE_REJECTED", message);
        }
      },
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
