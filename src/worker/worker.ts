import { createHmac } from "node:crypto";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import {
  deliveries,
  deliveryAttempts,
  endpoints,
  events,
} from "../db/schema.ts";

const REQUEST_TIMEOUT_MS = 10_000;
// Must outlast the request timeout, or a slow delivery could be claimed twice.
const LEASE_SECONDS = 30;
const RESPONSE_BODY_LIMIT = 1_000;

/**
 * Claims up to `limit` due deliveries for this worker.
 *
 * SKIP LOCKED lets concurrent workers pass over rows another worker is
 * claiming instead of waiting on them, so no two workers get the same row.
 *
 * Claiming pushes next_attempt_at into the future, which works as a lease: if
 * the worker crashes mid-delivery, the row simply becomes due again when the
 * lease runs out. No separate lock column or reaper process is needed.
 */
export async function claim(limit: number) {
  const due = db.$with("due").as(
    db
      .select({ id: deliveries.id })
      .from(deliveries)
      .where(
        and(
          eq(deliveries.status, "pending"),
          lte(deliveries.nextAttemptAt, sql`now()`),
        ),
      )
      .orderBy(deliveries.nextAttemptAt)
      .limit(limit)
      .for("update", { skipLocked: true }),
  );
  const claimed = await db
    .with(due)
    .update(deliveries)
    .set({
      attempts: sql`${deliveries.attempts} + 1`,
      nextAttemptAt: sql`now() + make_interval(secs => ${LEASE_SECONDS})`,
    })
    .where(inArray(deliveries.id, db.select({ id: due.id }).from(due)))
    .returning({ id: deliveries.id });
  if (claimed.length === 0) return [];

  return db
    .select({
      id: deliveries.id,
      attempts: deliveries.attempts,
      eventId: events.id,
      type: events.type,
      payload: events.payload,
      createdAt: events.createdAt,
      url: endpoints.url,
      secret: endpoints.secret,
    })
    .from(deliveries)
    .innerJoin(events, eq(events.id, deliveries.eventId))
    .innerJoin(endpoints, eq(endpoints.id, deliveries.endpointId))
    .where(
      inArray(
        deliveries.id,
        claimed.map((row) => row.id),
      ),
    );
}

type Job = Awaited<ReturnType<typeof claim>>[number];

/**
 * Signs `timestamp.body` so the receiver can check both authenticity and
 * freshness: an attacker replaying a captured request cannot change the
 * timestamp without invalidating the signature.
 */
function signature(secret: string, timestamp: number, body: string) {
  const hmac = createHmac("sha256", secret).update(`${timestamp}.${body}`);
  return `t=${timestamp},v1=${hmac.digest("hex")}`;
}

/** Makes one delivery attempt and records its outcome. */
export async function deliver(job: Job) {
  const body = JSON.stringify({
    id: job.eventId,
    type: job.type,
    createdAt: job.createdAt,
    data: job.payload,
  });
  const timestamp = Math.floor(Date.now() / 1000);

  let responseStatus: number | undefined;
  let responseBody: string | undefined;
  let error: string | undefined;
  const startedAt = performance.now();
  try {
    const response = await fetch(job.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "pombo-signature": signature(job.secret, timestamp, body),
        // Delivery is at-least-once, so receivers deduplicate on this id.
        "pombo-event-id": job.eventId,
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    responseStatus = response.status;
    responseBody = (await response.text()).slice(0, RESPONSE_BODY_LIMIT);
  } catch (cause) {
    // fetch wraps network failures; the useful reason is one level down.
    error = String((cause as Error).cause ?? cause);
  }
  const durationMs = Math.round(performance.now() - startedAt);
  const succeeded =
    responseStatus !== undefined &&
    responseStatus >= 200 &&
    responseStatus < 300;

  await db.transaction(async (tx) => {
    await tx.insert(deliveryAttempts).values({
      deliveryId: job.id,
      attemptNumber: job.attempts,
      responseStatus,
      responseBody,
      error,
      durationMs,
    });
    // A failed delivery stays pending and is retried when its lease expires.
    if (succeeded) {
      await tx
        .update(deliveries)
        .set({ status: "succeeded" })
        .where(eq(deliveries.id, job.id));
    }
  });

  console.log(
    JSON.stringify({
      deliveryId: job.id,
      attempt: job.attempts,
      responseStatus,
      error,
      durationMs,
    }),
  );
}

/** Claims one batch and delivers it. Returns how many deliveries it handled. */
export async function runOnce(limit: number) {
  const jobs = await claim(limit);
  await Promise.all(jobs.map(deliver));
  return jobs.length;
}
