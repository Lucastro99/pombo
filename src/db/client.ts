import { drizzle } from "drizzle-orm/node-postgres";

export const db = drizzle({
  // Falls back to the database started by `docker compose up`.
  connection:
    process.env.DATABASE_URL ?? "postgres://pombo:pombo@localhost:4543/pombo",
  casing: "snake_case",
});
