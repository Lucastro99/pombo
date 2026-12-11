import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, expect, test } from "vitest";
import { buildApp } from "../src/api/app.ts";
import { db } from "../src/db/client.ts";
import { deliveries } from "../src/db/schema.ts";

// Runs against the Postgres from `docker compose up`. Each test uses a unique
// event type, so tests never see each other's rows and nothing is truncated.
const app = buildApp({ apiKey: "test", logger: false });
const headers = { authorization: "Bearer test" };

afterAll(() => db.$client.end());

async function createEndpoint(eventType: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/endpoints",
    headers,
    payload: { url: "https://example.com/hook", eventTypes: [eventType] },
  });
  return response.json().id;
}

function postEvent(type: string, idempotencyKey?: string) {
  return app.inject({
    method: "POST",
    url: "/events",
    headers: {
      ...headers,
      ...(idempotencyKey && { "idempotency-key": idempotencyKey }),
    },
    payload: { type, payload: { orderId: 1 } },
  });
}

const deliveriesOf = (eventId: string) =>
  db.select().from(deliveries).where(eq(deliveries.eventId, eventId));

test("an event fans out to subscribed endpoints only", async () => {
  const type = `test.${randomUUID()}`;
  const subscribed = [await createEndpoint(type), await createEndpoint(type)];
  await createEndpoint(`test.${randomUUID()}`);

  const response = await postEvent(type);

  expect(response.statusCode).toBe(201);
  const rows = await deliveriesOf(response.json().id);
  expect(rows.map((row) => row.endpointId).sort()).toEqual(subscribed.sort());
  expect(rows.every((row) => row.status === "pending")).toBe(true);
});

test("concurrent requests with one idempotency key create one event", async () => {
  const type = `test.${randomUUID()}`;
  await createEndpoint(type);
  const key = randomUUID();

  const responses = await Promise.all(
    Array.from({ length: 10 }, () => postEvent(type, key)),
  );

  const statuses = responses.map((response) => response.statusCode).sort();
  expect(statuses).toEqual([...Array(9).fill(200), 201]);
  const eventIds = new Set(responses.map((response) => response.json().id));
  expect(eventIds.size).toBe(1);
  expect(await deliveriesOf([...eventIds][0] as string)).toHaveLength(1);
});
