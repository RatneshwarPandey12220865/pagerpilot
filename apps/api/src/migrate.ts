/** Production migration entry (bundled into dist/migrate.js). Dev uses `npm run db:migrate`. */
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const client = postgres(process.env.DATABASE_URL ?? "postgres://pagerpilot:pagerpilot@127.0.0.1:5434/pagerpilot", { max: 1 });
try {
  // pgvector must exist before tables with vector columns are created.
  await client`CREATE EXTENSION IF NOT EXISTS vector`;
  await migrate(drizzle(client), { migrationsFolder: process.env.MIGRATIONS_DIR ?? "./drizzle" });
  await client`INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`;
  console.log("migrations applied");
} finally {
  await client.end();
}
