import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  casing: "snake_case",
  dbCredentials: {
    // Falls back to the database started by `docker compose up`.
    url:
      process.env.DATABASE_URL ?? "postgres://pombo:pombo@localhost:4543/pombo",
  },
});
