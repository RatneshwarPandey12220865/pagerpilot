import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const core = JSON.parse(readFileSync(new URL("../../packages/core/package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };

// @pagerpilot/core ships TypeScript source, so it is bundled in; its npm deps stay external.
export default defineConfig({
  entry: ["src/server.ts", "src/migrate.ts"],
  format: ["esm"],
  target: "node20",
  clean: true,
  noExternal: ["@pagerpilot/core"],
  external: Object.keys(core.dependencies),
});
