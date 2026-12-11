import { defineConfig } from "drizzle-kit";

// Only used to generate migrations from the schema. Applying them is done by
// src/db/migrate.ts, so dev, CI and production share one code path.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  casing: "snake_case",
});
