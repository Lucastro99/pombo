import { createHmac } from "node:crypto";
import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { fetch } from "undici";
import { db } from "../db/client.ts";
import {
  deliveries,
  deliveryAttempts,
  endpoints,
  events,
} from "../db/schema.ts";
import { hasPrivateHost, webhookAgent } from "../ssrf.ts";

const REQUEST_TIMEOUT_MS = 10_000;
// Must outlast the request timeout, or a slow delivery could be claimed twice.
const LEASE_SECONDS = 30;
const RESPONSE_BODY_LIMIT = 1_000;

export const MAX_ATTEMPTS = 8;
// An endpoint that fails this many times in a row is paused for the cooldown,
// so a dead receiver does not burn through the attempts of every delivery.
export const BREAKER_THRESHOLD = 5;
const BREAKER_COOLDOWN_SECONDS = 300;

/**
 * Seconds to wait before the next attempt: 10s, 40s, ~3min, ~11min, ~43min,
 * ~3h, ~11h. Jitter spreads each delay over its upper half, so deliveries that
 * failed together do not all come back in the same instant.
 */
export function backoffSeconds(attempt: number, random = Math.random()) {
  const delay = 10 * 4 ** (attempt - 1);
  return delay * (0.5 + random / 2);
}

/**
 * Claims up to `limit` due deliveries. SKIP LOCKED makes concurrent workers
 * pass over rows being claimed by another worker instead of waiting on them.
 *
 * Claiming pushes next_attempt_at forward, which acts as a lease: if the
 * worker crashes, the row becomes due again on its own. Deliveries to a paused
 * endpoint are skipped without spending an attempt.
 */
export async function claim(limit: number) {
  const due = db.$with("due").as(
    db
      .select({ id: deliveries.id })
      .from(deliveries)
      .innerJoin(endpoints, eq(endpoints.id, deliveries.endpointId))
      .where(
        and(
          eq(deliveries.status, "pending"),
          lte(deliveries.nextAttemptAt, sql`now()`),
          or(
            isNull(endpoints.pausedUntil),
            lte(endpoints.pausedUntil, sql`now()`),
          ),
        ),
      )
      .orderBy(deliveries.nextAttemptAt)
      .limit(limit)
      // Lock only the delivery rows; the endpoint row stays free for others.
      .for("update", { of: deliveries, skipLocked: true }),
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
      endpointId: endpoints.id,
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
    // IP literals never go through DNS, so the agent's lookup guard cannot
    // see them. Redirects are not followed for the same reason.
    if (hasPrivateHost(job.url)) throw new Error("private address");
    const response = await fetch(job.url, {
      dispatcher: webhookAgent,
      redirect: "manual",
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
    if (succeeded) {
      await tx
        .update(deliveries)
        .set({ status: "succeeded" })
        .where(eq(deliveries.id, job.id));
      // Close the breaker. The extra condition skips the write on the happy
      // path, where the endpoint was already healthy.
      await tx
        .update(endpoints)
        .set({ consecutiveFailures: 0, pausedUntil: null })
        .where(
          and(
            eq(endpoints.id, job.endpointId),
            gt(endpoints.consecutiveFailures, 0),
          ),
        );
      return;
    }

    await tx
      .update(deliveries)
      .set(
        job.attempts >= MAX_ATTEMPTS
          ? { status: "dead" }
          : {
              nextAttemptAt: sql`now() + make_interval(secs => ${backoffSeconds(job.attempts)})`,
            },
      )
      .where(eq(deliveries.id, job.id));
    await tx
      .update(endpoints)
      .set({
        consecutiveFailures: sql`${endpoints.consecutiveFailures} + 1`,
        pausedUntil: sql`case
          when ${endpoints.consecutiveFailures} + 1 >= ${BREAKER_THRESHOLD}
          then now() + make_interval(secs => ${BREAKER_COOLDOWN_SECONDS})
          else ${endpoints.pausedUntil}
        end`,
      })
      .where(eq(endpoints.id, job.endpointId));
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
