import { NativeConnection, Worker } from "@temporalio/worker";
import { env } from "@pagerpilot/core";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as activities from "./activities";

// Dev (tsx) runs workflows.ts; the production bundle ships workflows.js next to this file.
const ts = fileURLToPath(new URL("./workflows.ts", import.meta.url));
const workflowsPath = existsSync(ts) ? ts : fileURLToPath(new URL("./workflows.js", import.meta.url));

async function main() {
  const connection = await NativeConnection.connect({ address: env.TEMPORAL_ADDRESS });
  const worker = await Worker.create({
    connection,
    namespace: env.TEMPORAL_NAMESPACE,
    taskQueue: env.TEMPORAL_TASK_QUEUE,
    workflowsPath,
    activities,
    maxConcurrentActivityTaskExecutions: 20,
  });
  console.log(`PagerPilot worker polling "${env.TEMPORAL_TASK_QUEUE}" on ${env.TEMPORAL_ADDRESS}`);
  // run() resolves after SIGINT/SIGTERM once in-flight tasks finish.
  await worker.run();
  await connection.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
