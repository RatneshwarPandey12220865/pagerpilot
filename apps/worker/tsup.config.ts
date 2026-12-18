import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const core = JSON.parse(readFileSync(new URL("../../packages/core/package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> };

// workflows.ts is its own entry: the Temporal worker bundles it again for the
// deterministic workflow sandbox at startup (see src/worker.ts).
export default defineConfig({
  entry: ["src/worker.ts", "src/workflows.ts"],
  format: ["esm"],
  target: "node20",
  clean: true,
  noExternal: ["@pagerpilot/core"],
  external: [...Object.keys(core.dependencies), "@temporalio/worker", "@temporalio/workflow", "@temporalio/activity"],
});
