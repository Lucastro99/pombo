import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import type { TestProject } from "vitest/node";

const DUPLICATE_DATABASE = "42P04";

export default async function setup(project: TestProject) {
  const testUrl = new URL(project.config.env.DATABASE_URL as string);
  const adminUrl = new URL(testUrl);
  adminUrl.pathname = "/postgres";

  const admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  await admin
    .query(`create database ${testUrl.pathname.slice(1)}`)
    .catch((error) => {
      if (error.code !== DUPLICATE_DATABASE) throw error;
    });
  await admin.end();

  const db = drizzle({ connection: testUrl.href });
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.$client.end();
}
