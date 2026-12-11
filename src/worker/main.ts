import { setTimeout as sleep } from "node:timers/promises";
import { db } from "../db/client.ts";
import { webhookAgent } from "../ssrf.ts";
import { runOnce } from "./worker.ts";

const BATCH_SIZE = 10;
const POLL_INTERVAL_MS = 1_000;

// On shutdown, finish the batch in flight instead of abandoning it to the
// lease: those deliveries would otherwise wait 30s and spend an extra attempt.
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    stopping = true;
  });
}

while (!stopping) {
  const handled = await runOnce(BATCH_SIZE);
  // Only wait when the queue is empty; under load, go straight to the next batch.
  if (handled === 0) await sleep(POLL_INTERVAL_MS);
}
await webhookAgent.close();
await db.$client.end();
