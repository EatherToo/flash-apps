import { expect, it } from "vitest";
import { dependencyViolation } from "./check-architecture.mjs";

it("rejects upward dependencies and Worker imports of page services", () => {
  expect(
    dependencyViolation(
      "packages/agent-loop-sdk/src/core.ts",
      "@flash/toolbox-core",
    ),
  ).toBeTruthy();
  expect(
    dependencyViolation(
      "packages/toolbox-contracts/src/projects.ts",
      "@flash/agent-loop",
    ),
  ).toBeTruthy();
  expect(
    dependencyViolation(
      "packages/toolbox-core/src/projects/workspace.ts",
      "react",
    ),
  ).toBeTruthy();
  expect(
    dependencyViolation(
      "apps/toolbox/src/product/workers/artifact.worker.ts",
      "../services",
    ),
  ).toBeTruthy();
  expect(
    dependencyViolation(
      "apps/toolbox/src/product/Chat.tsx",
      "../prototype/store",
    ),
  ).toBeTruthy();
  expect(
    dependencyViolation(
      "packages/toolbox-compiler/src/compile-artifact.ts",
      "@flash/toolbox-core",
    ),
  ).toBeTruthy();
  expect(
    dependencyViolation(
      "packages/cloud-agent-service/src/cloud-publisher.ts",
      "@flash/toolbox-core",
    ),
  ).toBeTruthy();
});
it("allows existing public contracts and downward composition", () => {
  expect(
    dependencyViolation(
      "packages/toolbox-core/src/generation/project-agent.ts",
      "@flash/agent-loop",
    ),
  ).toBeUndefined();
  expect(
    dependencyViolation(
      "apps/toolbox/src/product/workers/artifact.worker.ts",
      "../infrastructure/worker-contracts",
    ),
  ).toBeUndefined();
  expect(
    dependencyViolation("apps/toolbox/src/main.tsx", "./prototype/App"),
  ).toBeUndefined();
  expect(
    dependencyViolation(
      "apps/runtime/build/runtime-shell.ts",
      "@flash/agent-loop/browser",
    ),
  ).toBeUndefined();
});
it("rejects removed compatibility entry points", () => {
  expect(dependencyViolation(
    "packages/toolbox-core/src/projects/workspace.ts", "../storage",
  )).toBeTruthy();
  expect(dependencyViolation(
    "apps/toolbox/src/product/CreatePage.tsx", "./Chat",
  )).toBeTruthy();
  expect(dependencyViolation(
    "apps/toolbox/src/product/runtime/AppFrame.tsx", "@flash/toolbox-core/runtime",
  )).toBeTruthy();
  expect(dependencyViolation(
    "packages/agent-loop-sdk/src/index.ts", "@flash/agent-loop/providers/openai",
  )).toBeTruthy();
});
