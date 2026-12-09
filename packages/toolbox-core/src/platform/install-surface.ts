export type InstallSurface = "installed" | "prompt" | "ios" | "hidden";

/** Which install affordance the page may show. The browser still decides
 * whether `beforeinstallprompt` ever arrives. */
export function resolveInstallSurface(input: {
  standalone: boolean;
  promptReady: boolean;
  ios: boolean;
}): InstallSurface {
  if (input.standalone) return "installed";
  if (input.promptReady) return "prompt";
  if (input.ios) return "ios";
  return "hidden";
}
