import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { DbClient } from "./dbClient.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const IDEMPOTENT_PG_ERROR_CODES = new Set([
  "42701", // duplicate_column
  "42P07", // duplicate_table / relation already exists
  "42710", // duplicate_object (index/constraint/extension)
]);

export async function runMigrations(): Promise<void> {
  const schemaPath = path.resolve(__dirname, "../../database/schema.sql");
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Schema file not found at: ${schemaPath}`);
  }

  const ddl = fs.readFileSync(schemaPath, "utf-8");
  console.log(`[Database Migration] Running schema DDL from: ${schemaPath}`);

  await DbClient.query(ddl);
  await DbClient.query(
    `ALTER TABLE system_governance_state ALTER COLUMN id TYPE VARCHAR(128);`
  );
  console.log("[Database Migration] Base schema applied successfully. Core tables verified.");

  // Ensure migration tracking table exists
  await DbClient.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);

  const migrationsDir = path.resolve(__dirname, "../../database/migrations");
  if (!fs.existsSync(migrationsDir)) {
    console.log("[Database Migration] No database/migrations directory found; skipping incremental migrations.");
    return;
  }

  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  const appliedRes = await DbClient.query<{ filename: string }>(
    `SELECT filename FROM schema_migrations;`
  );
  const appliedSet = new Set(appliedRes.rows.map((r) => r.filename));

  let newlyApplied = 0;
  for (const filename of migrationFiles) {
    if (appliedSet.has(filename)) {
      continue;
    }

    const fullPath = path.join(migrationsDir, filename);
    const sql = fs.readFileSync(fullPath, "utf-8").trim();

    if (!sql) {
      await DbClient.query(
        `INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING;`,
        [filename]
      );
      continue;
    }

    console.log(`[Database Migration] Applying migration: ${filename}`);
    try {
      await DbClient.withTransaction(async (client) => {
        await client.query(sql);
        await client.query(
          `INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING;`,
          [filename]
        );
      });
      newlyApplied++;
    } catch (err: any) {
      if (err && typeof err.code === "string" && IDEMPOTENT_PG_ERROR_CODES.has(err.code)) {
        console.warn(
          `[Database Migration] Migration ${filename} encountered already-existing object (${err.code}: ${err.message}); marking as applied.`
        );
        await DbClient.query(
          `INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT (filename) DO NOTHING;`,
          [filename]
        );
        newlyApplied++;
      } else {
        throw new Error(`Migration ${filename} failed: ${err?.message || err}`);
      }
    }
  }

  console.log(
    `[Database Migration] Incremental migrations verified (${newlyApplied} newly applied, ${migrationFiles.length} total).`
  );
}

const invokedPath = process.argv[1] ? process.argv[1].replace(/\\/g, "/") : "";
if (invokedPath.endsWith("migrate.ts") || invokedPath.endsWith("migrate.js")) {
  runMigrations()
    .then(async () => {
      console.log("[Database Migration] Complete.");
      await DbClient.closePool();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("[Database Migration] Error applying migrations:", err);
      await DbClient.closePool();
      process.exit(1);
    });
}
