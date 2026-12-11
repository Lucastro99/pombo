import { defineConfig } from "vitest/config";

// Tests get their own database on the same server, so they can truncate tables
// and run a worker without touching development data.
const testDatabaseUrl = new URL(
  process.env.DATABASE_URL ?? "postgres://pombo:pombo@localhost:4543/pombo",
);
testDatabaseUrl.pathname = "/pombo_test";

export default defineConfig({
  test: {
    env: {
      DATABASE_URL: testDatabaseUrl.href,
      // The test receiver listens on 127.0.0.1.
      ALLOW_PRIVATE_ENDPOINTS: "true",
    },
    globalSetup: "./test/global-setup.ts",
    // Test files share one database.
    fileParallelism: false,
  },
});
