export interface AuthSession {
  user: {
    id: string;
    email: string;
    emailVerified: boolean;
  };
}

export interface AuthSessionProvider {
  getSession(headers: Headers): Promise<AuthSession | null>;
}

export interface AuthenticatedPrincipal {
  readonly userId: string;
  readonly emailVerified: true;
}

export class AllowlistPrincipalResolver {
  private readonly allowedEmails: ReadonlySet<string>;

  constructor(
    private readonly sessions: AuthSessionProvider,
    allowedEmails: readonly string[],
  ) {
    this.allowedEmails = new Set(
      allowedEmails.map((email) => email.trim().toLowerCase()).filter(Boolean),
    );
    if (this.allowedEmails.size === 0)
      throw new PrincipalResolutionError(
        "ALLOWLIST_REQUIRED",
        "At least one allowed email must be configured",
      );
  }

  async resolve(headers: Headers): Promise<AuthenticatedPrincipal | null> {
    const session = await this.sessions.getSession(headers);
    if (
      !session ||
      typeof session.user?.id !== "string" ||
      !session.user.id.trim() ||
      typeof session.user.email !== "string" ||
      !session.user.emailVerified ||
      !this.allowedEmails.has(session.user.email.trim().toLowerCase())
    )
      return null;

    return { userId: session.user.id, emailVerified: true };
  }
}

export class PrincipalResolutionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PrincipalResolutionError";
  }
}
