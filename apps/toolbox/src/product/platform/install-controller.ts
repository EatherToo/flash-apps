import { resolveInstallSurface, type InstallSurface } from "@flash/toolbox-core";

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let promptEvent: InstallPrompt | undefined;
let accepted = false;
let initialized = false;
const listeners = new Set<() => void>();

function readStandalone() {
  const installed = [
    "standalone",
    "fullscreen",
    "minimal-ui",
    "window-controls-overlay",
  ].some((mode) => matchMedia(`(display-mode: ${mode})`).matches);
  const navigatorWithStandalone = navigator as Navigator & {
    standalone?: boolean;
  };
  return installed || navigatorWithStandalone.standalone === true;
}

function readIos() {
  if (/iPad|iPhone|iPod/.test(navigator.userAgent)) return true;
  return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
}

function notify() {
  for (const listener of listeners) listener();
}

export function installSnapshot(): InstallSurface {
  return resolveInstallSurface({
    standalone: accepted || readStandalone(),
    promptReady: promptEvent !== undefined,
    ios: readIos(),
  });
}

export function subscribeInstall(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function promptInstall() {
  const event = promptEvent;
  if (!event) return;
  promptEvent = undefined;
  notify();
  await event.prompt();
  const choice = await event.userChoice;
  if (choice.outcome === "accepted") accepted = true;
  notify();
}

/** Called once from the product entry, never by importing a view component. */
export function initializeInstallController() {
  if (initialized) return;
  initialized = true;
  addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    promptEvent = event as InstallPrompt;
    notify();
  });
  addEventListener("appinstalled", () => {
    accepted = true;
    promptEvent = undefined;
    notify();
  });
}
