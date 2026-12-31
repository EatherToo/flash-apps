import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
if (Number(process.versions.node.split(".")[0]) < 24) {
  process.stderr.write(
    `Cloud service requires Node >= 24 (current ${process.versions.node}); node:sqlite and Better Auth fail on older runtimes.\n`,
  );
  process.exit(1);
}
let dataDirectory = resolve(root, process.env.CLOUD_DATA_DIR ?? ".cloud-data");
const localEnvFile = join(dataDirectory, "dev-cloud.env");
if (existsSync(localEnvFile)) {
  process.loadEnvFile(localEnvFile);
  dataDirectory = resolve(root, process.env.CLOUD_DATA_DIR ?? ".cloud-data");
}
const publicBaseUrl = process.env.CLOUD_PUBLIC_BASE_URL ?? "http://127.0.0.1:5173";
const apiPort = process.env.CLOUD_PORT ?? "3200";
const verificationOutbox = process.env.CLOUD_VERIFICATION_OUTBOX ?? join(dataDirectory, "verification-outbox.log");
await mkdir(dataDirectory, { recursive: true, mode: 0o700 });

const secretPath = join(dataDirectory, "dev-auth-secret");
let authSecret = process.env.CLOUD_AUTH_SECRET?.trim();
if (!authSecret) {
  authSecret = (await readFile(secretPath, "utf8").catch(() => "")).trim();
  if (!authSecret) {
    authSecret = randomBytes(32).toString("hex");
    await writeFile(secretPath, `${authSecret}\n`, { mode: 0o600 });
  }
}

const errors = [];
function run(command, args, env = {}) {
  const child = spawn(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  child.on("exit", (code) => {
    if (code !== 0 && code !== null) errors.push(`${command} ${args.join(" ")} exited with ${code}`);
    stop();
  });
  children.push(child);
  return child;
}

const children = [];
function stop() {
  for (const child of children.splice(0)) child.kill("SIGTERM");
  if (errors.length > 0) process.exitCode = 1;
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);

await new Promise((done, fail) => {
  const build = spawn(
    "pnpm",
    ["--filter", "@flash/cloud-agent-service", "build"],
    { cwd: root, stdio: "inherit", env: process.env },
  );
  build.on("exit", (code) => (code === 0 ? done() : fail(new Error(`cloud service build exited with ${code}`))));
});

async function openSandboxHealthy(url) {
  try {
    const response = await fetch(new URL("/health", url), { signal: AbortSignal.timeout(1000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function startLocalOpenSandbox() {
  const urlValue = process.env.CLOUD_OPENSANDBOX_URL?.trim();
  if (!urlValue) return;
  let url;
  try { url = new URL(urlValue); } catch { return; }
  if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) return;
  if (await openSandboxHealthy(urlValue)) return;
  const bin = process.env.CLOUD_OPENSANDBOX_SERVER_BIN?.trim();
  if (!bin) return;
  const config = process.env.CLOUD_OPENSANDBOX_SERVER_CONFIG?.trim();
  run(bin, config ? ["--config", config] : []);
  for (let attempt = 0; attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 200));
    if (await openSandboxHealthy(urlValue)) return;
  }
  errors.push(`OpenSandbox server did not become ready at ${urlValue}`);
  stop();
}

await startLocalOpenSandbox();

run("node", ["packages/cloud-agent-service/dist/server-main.js"], {
  CLOUD_DATA_DIR: dataDirectory,
  CLOUD_PUBLIC_BASE_URL: publicBaseUrl,
  CLOUD_AUTH_SECRET: authSecret,
  CLOUD_ALLOWED_EMAILS: process.env.CLOUD_ALLOWED_EMAILS ?? "dev@example.com",
  CLOUD_HOST: process.env.CLOUD_HOST ?? "127.0.0.1",
  CLOUD_PORT: apiPort,
  CLOUD_VERIFICATION_OUTBOX: verificationOutbox,
});
run("pnpm", ["--filter", "@flash/toolbox", "dev"], {
  CLOUD_API_TARGET: process.env.CLOUD_API_TARGET ?? `http://127.0.0.1:${apiPort}`,
});

process.stdout.write(
  `Cloud dev: ${publicBaseUrl} (API proxied to 127.0.0.1:${apiPort}), data in ${dataDirectory}\n` +
  `Allowed signup emails come from CLOUD_ALLOWED_EMAILS (default dev@example.com).\n` +
  `Email verification links are written to ${verificationOutbox}.\n`,
);
