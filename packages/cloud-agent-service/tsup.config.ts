import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/server-main.ts", "src/worker-main.ts", "src/index.ts"],
  format: ["esm"],
  platform: "node",
  target: "node24",
  outDir: "dist",
  clean: true,
  noExternal: ["@flash/toolbox-compiler", "@flash/toolbox-contracts", "zod"],
});
