import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { db } from "../db/client.ts";
import {
  deliveries,
  deliveryAttempts,
  deliveryStatus,
  endpoints,
  events,
} from "../db/schema.ts";
import { hasPrivateHost } from "../ssrf.ts";

const idParams = z.object({ id: z.uuid() });

const endpointBody = z.object({
  // Hostnames are checked at delivery time, when they are actually resolved.
  url: z
    .url({ protocol: /^https?$/, abort: true })
    .refine((url) => !hasPrivateHost(url), "must not be a private address"),
  eventTypes: z.array(z.string().min(1)).min(1),
});

const eventBody = z.object({
  type: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

const idempotencyKey = z.string().min(1).max(255).optional();

const deliveriesQuery = z.object({
  status: z.enum(deliveryStatus.enumValues).optional(),
  // Cursor: the id of the last delivery on the previous page.
  before: z.uuid().optional(),
});

const deliveryView = {
  id: deliveries.id,
  status: deliveries.status,
  attempts: deliveries.attempts,
  nextAttemptAt: deliveries.nextAttemptAt,
  createdAt: deliveries.createdAt,
  eventType: events.type,
  payload: events.payload,
  url: endpoints.url,
};

const selectDeliveries = () =>
  db
    .select(deliveryView)
    .from(deliveries)
    .innerJoin(events, eq(events.id, deliveries.eventId))
    .innerJoin(endpoints, eq(endpoints.id, deliveries.endpointId));

// The signing secret is returned once, on creation, and never again.
const endpointView = {
  id: endpoints.id,
  url: endpoints.url,
  eventTypes: endpoints.eventTypes,
  createdAt: endpoints.createdAt,
};

const sha256 = (value: string) => createHash("sha256").update(value).digest();

// Built by `npm run build` in dashboard/, and by the Dockerfile.
const dashboardDist = fileURLToPath(
  new URL("../../dashboard/dist", import.meta.url),
);

export function buildApp(options: { apiKey: string; logger: boolean }) {
  const app = Fastify({ logger: options.logger });

  // The dashboard is public static files; it asks the user for the API key.
  // Only the routes registered inside apiRoutes sit behind authentication.
  if (existsSync(dashboardDist)) {
    app.register(fastifyStatic, { root: dashboardDist });
  }
  app.register(async (api) => apiRoutes(api, options.apiKey));

  return app;
}

function apiRoutes(app: FastifyInstance, apiKey: string) {
  // Hashing both sides gives timingSafeEqual the equal-length inputs it needs.
  const expectedAuth = sha256(`Bearer ${apiKey}`);
  app.addHook("onRequest", async (request, reply) => {
    const given = sha256(request.headers.authorization ?? "");
    if (!timingSafeEqual(given, expectedAuth)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      return reply
        .code(400)
        .send({ error: "invalid request", issues: error.issues });
    }
    throw error;
  });

  app.post("/endpoints", async (request, reply) => {
    const body = endpointBody.parse(request.body);
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    const [endpoint] = await db
      .insert(endpoints)
      .values({ ...body, secret })
      .returning();
    return reply.code(201).send(endpoint);
  });

  app.get("/endpoints", () => db.select(endpointView).from(endpoints));

  app.get("/endpoints/:id", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const [endpoint] = await db
      .select(endpointView)
      .from(endpoints)
      .where(eq(endpoints.id, id));
    return endpoint ?? reply.code(404).send({ error: "endpoint not found" });
  });

  app.put("/endpoints/:id", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = endpointBody.parse(request.body);
    const [endpoint] = await db
      .update(endpoints)
      .set(body)
      .where(eq(endpoints.id, id))
      .returning(endpointView);
    return endpoint ?? reply.code(404).send({ error: "endpoint not found" });
  });

  app.delete("/endpoints/:id", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const deleted = await db
      .delete(endpoints)
      .where(eq(endpoints.id, id))
      .returning({ id: endpoints.id });
    return deleted.length > 0
      ? reply.code(204).send()
      : reply.code(404).send({ error: "endpoint not found" });
  });

  app.post("/events", async (request, reply) => {
    const { type, payload } = eventBody.parse(request.body);
    const key = idempotencyKey.parse(request.headers["idempotency-key"]);

    // The event and its deliveries commit together: a crash can never leave an
    // accepted event that nobody will deliver.
    const created = await db.transaction(async (tx) => {
      // The unique constraint settles races between concurrent requests with
      // the same key: the loser waits for the winner to commit, then inserts
      // nothing.
      const [event] = await tx
        .insert(events)
        .values({ type, payload, idempotencyKey: key })
        .onConflictDoNothing({ target: events.idempotencyKey })
        .returning();
      if (!event) return undefined;

      // Fan-out in a single statement: one pending delivery per subscriber.
      await tx.execute(sql`
        insert into ${deliveries} (event_id, endpoint_id)
        select ${event.id}::uuid, ${endpoints.id}
        from ${endpoints}
        where ${type} = any(${endpoints.eventTypes})
      `);
      return event;
    });
    if (created) return reply.code(201).send(created);

    // Replay of a key we have already seen: return the original event.
    const [original] = await db
      .select()
      .from(events)
      .where(eq(events.idempotencyKey, key as string));
    return original;
  });

  app.get("/deliveries", (request) => {
    const { status, before } = deliveriesQuery.parse(request.query);
    // Ids are UUIDv7, so ordering by id is ordering by creation time.
    return selectDeliveries()
      .where(
        and(
          status ? eq(deliveries.status, status) : undefined,
          before ? lt(deliveries.id, before) : undefined,
        ),
      )
      .orderBy(desc(deliveries.id))
      .limit(50);
  });

  app.get("/deliveries/:id", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const [delivery] = await selectDeliveries().where(eq(deliveries.id, id));
    if (!delivery) {
      return reply.code(404).send({ error: "delivery not found" });
    }
    const attempts = await db
      .select()
      .from(deliveryAttempts)
      .where(eq(deliveryAttempts.deliveryId, id))
      .orderBy(deliveryAttempts.attemptNumber);
    return { ...delivery, attempts };
  });

  // Manual replay: puts the delivery back in the queue for one more attempt,
  // whatever its current status.
  app.post("/deliveries/:id/retry", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const [delivery] = await db
      .update(deliveries)
      .set({ status: "pending", nextAttemptAt: sql`now()` })
      .where(eq(deliveries.id, id))
      .returning({ id: deliveries.id });
    return delivery ?? reply.code(404).send({ error: "delivery not found" });
  });
}
