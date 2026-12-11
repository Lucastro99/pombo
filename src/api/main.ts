import { db } from "../db/client.ts";
import { buildApp } from "./app.ts";

const apiKey = process.env.API_KEY;
if (!apiKey) throw new Error("API_KEY is required");

const app = buildApp({ apiKey, logger: true });
await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 4500) });

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    // Stops accepting connections and waits for in-flight requests.
    await app.close();
    await db.$client.end();
  });
}
