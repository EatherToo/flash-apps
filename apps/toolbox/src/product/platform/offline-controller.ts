import { registerSW } from "virtual:pwa-register";
import {
  createPlatformUpdateGate,
  hasReadableOfflineResources,
} from "@flash/toolbox-core";
import { database } from "../infrastructure/app-context";
import { errorText } from "../infrastructure/browser-utils";
import { useProductUI } from "../ui-state";
import { flushAllInputDrafts } from "../input-persistence";
import { settlePageResources } from "../page-resources";

let update: ((reloadPage?: boolean) => Promise<void>) | undefined;
const listeners = new Set<() => void>();
let available = false,
  prepared = false,
  cacheUnavailable = false,
  cacheCheckEpoch = 0;
let initialized = false;
const notify = () => {
  for (const listener of listeners) listener();
};
export const offlineSnapshot = () => ({
  available,
  prepared,
  cacheUnavailable,
});
export function subscribeOffline(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export async function checkOfflineResources() {
  const epoch = ++cacheCheckEpoch;
  prepared = false;
  notify();
  const resources = [
    new URL("/index.html", location.href).href,
    ...Array.from(
      document.querySelectorAll<HTMLScriptElement>("script[src]"),
      (script) => script.src,
    ),
    ...Array.from(
      document.querySelectorAll<HTMLLinkElement>(
        'link[rel="stylesheet"][href]',
      ),
      (link) => link.href,
    ),
  ].filter((url) => new URL(url).origin === location.origin);
  let readable = false;
  try {
    readable = await hasReadableOfflineResources(caches, [
      ...new Set(resources),
    ]);
  } catch {}
  if (epoch !== cacheCheckEpoch) return;
  prepared = readable;
  cacheUnavailable = !readable;
  notify();
}
export const updateGate = createPlatformUpdateGate({
  async canReload() {
    return (
      location.pathname === "/" &&
      !useProductUI.getState().databaseOutdated &&
      (await database.drafts
        .filter((draft) => draft.generationState === "running")
        .count()) === 0
    );
  },
  flushInputs: flushAllInputDrafts,
  settleResources: settlePageResources,
  async activate() {
    await update?.(true);
  },
  reload() {
    location.reload();
  },
});
/** Called once from the product entry, never by importing a view component. */
export function initializeOfflineController() {
  if (initialized || !import.meta.env.PROD) return;
  initialized = true;
  if ("serviceWorker" in navigator) {
    let controller = navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      const previous = controller;
      controller = navigator.serviceWorker.controller;
      if (!previous || previous === controller) return;
      available = true;
      notify();
      void checkOfflineResources();
      void updateGate
        .controllerChanged()
        .catch((error) => useProductUI.getState().notify(errorText(error)));
    });
  }
  update = registerSW({
    immediate: true,
    onNeedRefresh() {
      available = true;
      notify();
    },
    onOfflineReady() {
      void checkOfflineResources();
    },
    onRegisteredSW(_url, registration) {
      if (registration?.active?.state === "activated")
        void checkOfflineResources();
    },
    onNeedReload() {
      available = true;
      notify();
    },
  });
}
