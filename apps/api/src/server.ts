import { env, sql } from "@pagerpilot/core";
import { buildApp } from "./app";

const app = await buildApp();
await app.listen({ port: env.API_PORT, host: "::" }); // dual-stack: IPv4 and IPv6

async function shutdown() {
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
