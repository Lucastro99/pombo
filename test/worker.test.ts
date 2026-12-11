import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, expect, test } from "vitest";
import { db } from "../src/db/client.ts";
import {
  deliveries,
  deliveryAttempts,
  endpoints,
  events,
} from "../src/db/schema.ts";
import { claim, runOnce } from "../src/worker/worker.ts";

const SECRET = "whsec_test";

// A local webhook receiver that keeps every request it gets.
const received: { headers: Record<string, unknown>; body: string }[] = [];
const receiver = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    received.push({ headers: request.headers, body });
    response.end("ok");
  });
}).listen(0);
const receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;

beforeEach(async () => {
  received.length = 0;
  await db.execute(sql`truncate ${endpoints}, ${events} cascade`);
});

afterAll(async () => {
  receiver.close();
  await db.$client.end();
});

async function enqueue(count: number) {
  const [endpoint] = await db
    .insert(endpoints)
    .values({ url: receiverUrl, secret: SECRET, eventTypes: ["order.paid"] })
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
