import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import Fastify from "fastify";
import { z } from "zod";
import { db } from "../db/client.ts";
import { deliveries, endpoints, events } from "../db/schema.ts";

const idParams = z.object({ id: z.uuid() });

const endpointBody = z.object({
  url: z.url({ protocol: /^https?$/ }),
  eventTypes: z.array(z.string().min(1)).min(1),
});

const eventBody = z.object({
  type: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

const idempotencyKey = z.string().min(1).max(255).optional();

// The signing secret is returned once, on creation, and never again.
const endpointView = {
  id: endpoints.id,
  url: endpoints.url,
  eventTypes: endpoints.eventTypes,
  createdAt: endpoints.createdAt,
};

const sha256 = (value: string) => createHash("sha256").update(value).digest();

export function buildApp(options: { apiKey: string; logger: boolean }) {
  const app = Fastify({ logger: options.logger });

  // Hashing both sides gives timingSafeEqual the equal-length inputs it needs.
  const expectedAuth = sha256(`Bearer ${options.apiKey}`);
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

  return app;
}
