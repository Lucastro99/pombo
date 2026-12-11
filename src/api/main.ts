import { buildApp } from "./app.ts";

const apiKey = process.env.API_KEY;
if (!apiKey) throw new Error("API_KEY is required");

const app = buildApp({ apiKey, logger: true });
await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 4500) });
