import { expect, it } from "vitest";
import { resolveInstallSurface } from "./platform/install-surface";

it("treats an installed window as already installed", () => {
  expect(
    resolveInstallSurface({
      standalone: true,
      promptReady: true,
      ios: true,
    }),
  ).toBe("installed");
});

it("offers the browser prompt before manual iOS instructions", () => {
  expect(
    resolveInstallSurface({
      standalone: false,
      promptReady: true,
      ios: true,
    }),
  ).toBe("prompt");
  expect(
    resolveInstallSurface({
      standalone: false,
      promptReady: true,
      ios: false,
    }),
  ).toBe("prompt");
});

it("explains Add to Home Screen only for iOS without a prompt", () => {
  expect(
    resolveInstallSurface({
      standalone: false,
      promptReady: false,
      ios: true,
    }),
  ).toBe("ios");
});

it("stays quiet when the browser has not offered installation", () => {
  expect(
    resolveInstallSurface({
      standalone: false,
      promptReady: false,
      ios: false,
    }),
  ).toBe("hidden");
});
