import { setTimeout as sleep } from "node:timers/promises";
import { runOnce } from "./worker.ts";

const BATCH_SIZE = 10;
const POLL_INTERVAL_MS = 1_000;

while (true) {
  const handled = await runOnce(BATCH_SIZE);
  // Only wait when the queue is empty; under load, go straight to the next batch.
  if (handled === 0) await sleep(POLL_INTERVAL_MS);
}
