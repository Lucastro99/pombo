import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { db } from "../src/db/client.ts";
import {
  deliveries,
  deliveryAttempts,
  endpoints,
  events,
} from "../src/db/schema.ts";
import {
  BREAKER_THRESHOLD,
  backoffSeconds,
  claim,
  MAX_ATTEMPTS,
  runOnce,
} from "../src/worker/worker.ts";

const SECRET = "whsec_test";

// A local webhook receiver that keeps every request it gets and answers with
// whatever status the current test sets.
let receiverStatus = 200;
const received: { headers: Record<string, unknown>; body: string }[] = [];
const receiver = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    received.push({ headers: request.headers, body });
    response.statusCode = receiverStatus;
    response.end("ok");
  });
}).listen(0);
const receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;

beforeEach(async () => {
  received.length = 0;
  receiverStatus = 200;
  vi.unstubAllEnvs();
  await db.execute(sql`truncate ${endpoints}, ${events} cascade`);
});

afterAll(async () => {
  receiver.close();
  await db.$client.end();
});

async function enqueue(count: number, url = receiverUrl) {
  const [endpoint] = await db
    .insert(endpoints)
    .values({ url, secret: SECRET, eventTypes: ["order.paid"] })
    .returning();
  const created = await db
    .insert(events)
    .values(
      Array.from({ length: count }, (_, orderId) => ({
        type: "order.paid",
        payload: { orderId },
      })),
    )
    .returning();
  await db.insert(deliveries).values(
    created.map((event) => ({
      eventId: event.id,
      endpointId: endpoint?.id as string,
    })),
  );
}

test("a delivery arrives signed and is marked succeeded", async () => {
  await enqueue(1);

  expect(await runOnce(10)).toBe(1);

  // Verify the signature the way a receiver would, from the raw request.
  const [request] = received;
  const header = request?.headers["pombo-signature"] as string;
  const [, timestamp, v1] = header.match(/^t=(\d+),v1=([0-9a-f]+)$/) ?? [];
  const expected = createHmac("sha256", SECRET)
    .update(`${timestamp}.${request?.body}`)
    .digest("hex");
  expect(v1).toBe(expected);

  const [delivery] = await db.select().from(deliveries);
  expect(delivery?.status).toBe("succeeded");
  const [attempt] = await db.select().from(deliveryAttempts);
  expect(attempt).toMatchObject({ attemptNumber: 1, responseStatus: 200 });
});

test("concurrent workers never claim the same delivery", async () => {
  await enqueue(50);

  const batches = await Promise.all(Array.from({ length: 8 }, () => claim(10)));

  const ids = batches.flat().map((job) => job.id);
  expect(ids).toHaveLength(50);
  expect(new Set(ids).size).toBe(50);
});

test("a delivery abandoned by a crashed worker is claimed again after its lease", async () => {
  await enqueue(1);

  // The first worker claims the delivery and dies before finishing it.
  const [abandoned] = await claim(10);
  expect(await claim(10)).toEqual([]);

  await db
    .update(deliveries)
    .set({ nextAttemptAt: sql`now()` })
    .where(eq(deliveries.id, abandoned?.id as string));

  const [reclaimed] = await claim(10);
  expect(reclaimed).toMatchObject({ id: abandoned?.id, attempts: 2 });
});

test("backoff grows exponentially and jitter stays within the upper half", () => {
  expect(backoffSeconds(1, 0)).toBe(5);
  expect(backoffSeconds(1, 1)).toBe(10);
  expect(backoffSeconds(3, 0)).toBe(80);
  expect(backoffSeconds(3, 1)).toBe(160);
});

test("a failed delivery is rescheduled, then dead-lettered on the last attempt", async () => {
  await enqueue(1);
  receiverStatus = 500;

  await runOnce(10);

  const [retrying] = await db
    .select({
      status: deliveries.status,
      waitSeconds: sql<number>`extract(epoch from ${deliveries.nextAttemptAt} - now())::float`,
    })
    .from(deliveries);
  expect(retrying?.status).toBe("pending");
  expect(retrying?.waitSeconds).toBeGreaterThan(4);
  expect(retrying?.waitSeconds).toBeLessThanOrEqual(10);

  // Fast-forward to the final attempt.
  await db
    .update(deliveries)
    .set({ attempts: MAX_ATTEMPTS - 1, nextAttemptAt: sql`now()` });
  await runOnce(10);

  const [dead] = await db.select().from(deliveries);
  expect(dead).toMatchObject({ status: "dead", attempts: MAX_ATTEMPTS });
  expect(await claim(10)).toEqual([]);
});

test("the circuit breaker pauses a failing endpoint and closes after a success", async () => {
  await enqueue(BREAKER_THRESHOLD + 1);
  receiverStatus = 500;

  // Enough consecutive failures to open the breaker.
  expect(await runOnce(BREAKER_THRESHOLD)).toBe(BREAKER_THRESHOLD);

  // Open: the remaining delivery is due but must not be attempted.
  expect(await claim(10)).toEqual([]);
  expect(received).toHaveLength(BREAKER_THRESHOLD);

  // Cooldown over and the receiver has recovered.
  await db.update(endpoints).set({ pausedUntil: sql`now()` });
  receiverStatus = 200;
  expect(await runOnce(10)).toBe(1);

  const [endpoint] = await db.select().from(endpoints);
  expect(endpoint).toMatchObject({ consecutiveFailures: 0, pausedUntil: null });
});

test("deliveries to private addresses are refused, by IP literal or by DNS", async () => {
  vi.stubEnv("ALLOW_PRIVATE_ENDPOINTS", "false");
  await enqueue(1);
  await enqueue(1, receiverUrl.replace("127.0.0.1", "localhost"));

  expect(await runOnce(10)).toBe(2);

  expect(received).toHaveLength(0);
  const errors = (await db.select().from(deliveryAttempts)).map(
    (attempt) => attempt.error,
  );
  expect(errors.sort()).toEqual([
    "Error: localhost resolves to a private address",
    "Error: private address",
  ]);
});

test("an unresolvable host is recorded as a failed attempt", async () => {
  await enqueue(1, "http://nowhere.invalid/hook");

  await runOnce(10);

  const [attempt] = await db.select().from(deliveryAttempts);
  expect(attempt?.error).toContain("ENOTFOUND");
});
