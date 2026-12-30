import { appendFile } from "node:fs/promises";
import { createCloudEmailSender, readCloudEmailConfig } from "./email-adapter";
import { createCloudService } from "./service";

const PORT_DEFAULT = 3000;

async function main(): Promise<void> {
  const dataDirectory = requiredEnv("CLOUD_DATA_DIR");
  const publicBaseUrl = requiredEnv("CLOUD_PUBLIC_BASE_URL");
  const authSecret = requiredEnv("CLOUD_AUTH_SECRET");
  const allowedEmails = (process.env.CLOUD_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim())
    .filter(Boolean);
  const host = process.env.CLOUD_HOST?.trim() || "127.0.0.1";
  const port = parsePort(process.env.CLOUD_PORT);
  const verificationOutbox = process.env.CLOUD_VERIFICATION_OUTBOX?.trim();
  const passwordResetOutbox = process.env.CLOUD_PASSWORD_RESET_OUTBOX?.trim();
  const emailConfig = readCloudEmailConfig(process.env);
  const emailSender = emailConfig ? createCloudEmailSender(emailConfig) : null;
  const app = await createCloudService({
    dataDirectory,
    publicBaseUrl,
    authSecret,
    allowedEmails,
    ...(emailSender
      ? {
          emailVerificationSink: ({ user, url }) =>
            emailSender.sendVerification({ to: user.email, url }),
          passwordResetSink: ({ user, url }) =>
            emailSender.sendPasswordReset({ to: user.email, url }),
        }
      : {
          ...(verificationOutbox
            ? {
                emailVerificationSink: async ({ url }) => {
                  await appendFile(verificationOutbox, `${url}\n`, { encoding: "utf8", mode: 0o600 });
                },
              }
            : {}),
          ...(passwordResetOutbox
            ? {
                passwordResetSink: async ({ url }) => {
                  await appendFile(passwordResetOutbox, `${url}\n`, { encoding: "utf8", mode: 0o600 });
                },
              }
            : {}),
        }),
  });

  try {
    await app.server.listen({ host, port });
  } catch (error) {
    await app.close();
    throw error;
  }

  let stopping: Promise<void> | undefined;
  const shutdown = () => {
    stopping ??= app.close().then(() => undefined);
    void stopping.catch((error: unknown) => {
      process.stderr.write(`Cloud service shutdown failed: ${errorMessage(error)}\n`);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return PORT_DEFAULT;
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535)
    throw new Error("CLOUD_PORT must be an integer from 1 to 65535");
  return port;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

void main().catch((error: unknown) => {
  process.stderr.write(`Cloud service failed to start: ${errorMessage(error)}\n`);
  process.exitCode = 1;
});
