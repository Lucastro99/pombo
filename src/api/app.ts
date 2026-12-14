import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import fastifySwagger from "@fastify/swagger";
import scalar from "@scalar/fastify-api-reference";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import Fastify from "fastify";
import {
  type FastifyPluginAsyncZod,
  jsonSchemaTransform,
  serializerCompiler,
} from "fastify-type-provider-zod";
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

// Loose, because Fastify replaces request.headers with the parsed value.
const eventHeaders = z.looseObject({
  "idempotency-key": z.string().min(1).max(255).optional(),
});

const deliveriesQuery = z.object({
  status: z.enum(deliveryStatus.enumValues).optional(),
  // Cursor: the id of the last delivery on the previous page.
  before: z.uuid().optional(),
});

const endpointResponse = z.object({
  id: z.uuid(),
  url: z.string(),
  eventTypes: z.array(z.string()),
  createdAt: z.date(),
});

const eventResponse = z.object({
  id: z.uuid(),
  type: z.string(),
  payload: z.unknown(),
  idempotencyKey: z.string().nullable(),
  createdAt: z.date(),
});

const deliveryResponse = z.object({
  id: z.uuid(),
  status: z.enum(deliveryStatus.enumValues),
  attempts: z.int(),
  nextAttemptAt: z.date(),
  createdAt: z.date(),
  eventType: z.string(),
  payload: z.unknown(),
  url: z.string(),
});

const attemptResponse = z.object({
  id: z.uuid(),
  deliveryId: z.uuid(),
  attemptNumber: z.int(),
  responseStatus: z.int().nullable(),
  responseBody: z.string().nullable(),
  error: z.string().nullable(),
  durationMs: z.int(),
  createdAt: z.date(),
});

const notFound = z.object({ error: z.string() });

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

  // Registered before any route, since it collects their schemas as they are
  // added.
  app.register(fastifySwagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "pombo",
        version: "1.0.0",
        description: [
          "Reliable webhook delivery on nothing but Postgres. Post an event once and pombo delivers it to every subscribed endpoint over signed HTTP, retrying with backoff until the receiver accepts it or the delivery is declared dead.",
          'Every route takes `Authorization: Bearer <API_KEY>` and answers `401` without it. A request that fails validation gets `400` with `{ error: "invalid request", issues }`, where each issue has the `path` of the failing field and a `message`.',
        ].join("\n\n"),
      },
      tags: [
        {
          name: "Endpoints",
          description: "Receivers and the event types they subscribe to.",
        },
        {
          name: "Events",
          description:
            "Ingest. Each event fans out to one delivery per subscribed endpoint.",
        },
        {
          name: "Deliveries",
          description:
            "One event on its way to one endpoint, with every attempt made.",
        },
      ],
      components: {
        securitySchemes: { apiKey: { type: "http", scheme: "bearer" } },
      },
      security: [{ apiKey: [] }],
    },
    transform: jsonSchemaTransform,
  });

  // Public, like the dashboard: reading the docs does not need a key.
  app.register(scalar, {
    routePrefix: "/docs",
    configuration: { forceDarkModeState: "dark", hideDarkModeToggle: true },
  });

  // The dashboard is public static files; it asks the user for the API key.
  // Only the routes registered inside apiRoutes sit behind authentication.
  if (existsSync(dashboardDist)) {
    app.register(fastifyStatic, { root: dashboardDist });
  }
  app.register(apiRoutes, { apiKey: options.apiKey });

  return app;
}

const apiRoutes: FastifyPluginAsyncZod<{ apiKey: string }> = async (
  app,
  { apiKey },
) => {
  // Hashing both sides gives timingSafeEqual the equal-length inputs it needs.
  const expectedAuth = sha256(`Bearer ${apiKey}`);
  app.addHook("onRequest", async (request, reply) => {
    const given = sha256(request.headers.authorization ?? "");
    if (!timingSafeEqual(given, expectedAuth)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  // Instead of the library's compiler, which turns Zod issues into Ajv-style
  // errors with string paths, this hands the ZodError itself to the error
  // handler, so the 400 body keeps the issues the dashboard reads.
  app.setValidatorCompiler<z.ZodType>(({ schema }) => (data) => {
    const result = schema.safeParse(data);
    return result.success ? { value: result.data } : { error: result.error };
  });
  // Responses are encoded through their schemas, so a field the docs do not
  // show cannot reach a client either.
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      return reply
        .code(400)
        .send({ error: "invalid request", issues: error.issues });
    }
    throw error;
  });

  app.post(
    "/endpoints",
    {
      schema: {
        tags: ["Endpoints"],
        summary: "Register an endpoint",
        description:
          "Subscribes a URL to one or more event types. This response is the only place the signing secret ever appears, so store it now. URLs on private addresses are refused unless the server runs with `ALLOW_PRIVATE_ENDPOINTS=true`.",
        body: endpointBody,
        response: {
          201: endpointResponse
            .extend({ secret: z.string() })
            .describe("Registered. Includes the signing secret."),
        },
      },
    },
    async (request, reply) => {
      const secret = `whsec_${randomBytes(24).toString("base64url")}`;
      const [endpoint] = await db
        .insert(endpoints)
        .values({ ...request.body, secret })
        .returning({ ...endpointView, secret: endpoints.secret });
      reply.code(201);
      return endpoint;
    },
  );

  app.get(
    "/endpoints",
    {
      schema: {
        tags: ["Endpoints"],
        summary: "List endpoints",
        description: "Every registered endpoint, without signing secrets.",
        response: { 200: z.array(endpointResponse).describe("All endpoints.") },
      },
    },
    () => db.select(endpointView).from(endpoints),
  );

  app.get(
    "/endpoints/:id",
    {
      schema: {
        tags: ["Endpoints"],
        summary: "Get an endpoint",
        params: idParams,
        response: {
          200: endpointResponse.describe(
            "The endpoint, without its signing secret.",
          ),
          404: notFound.describe("No endpoint with this id."),
        },
      },
    },
    async (request, reply) => {
      const [endpoint] = await db
        .select(endpointView)
        .from(endpoints)
        .where(eq(endpoints.id, request.params.id));
      return endpoint ?? reply.code(404).send({ error: "endpoint not found" });
    },
  );

  app.put(
    "/endpoints/:id",
    {
      schema: {
        tags: ["Endpoints"],
        summary: "Replace an endpoint",
        description:
          "Replaces both the URL and the event types. Deliveries already queued go to the new URL; the new event types apply to events sent from now on.",
        params: idParams,
        body: endpointBody,
        response: {
          200: endpointResponse.describe("The updated endpoint."),
          404: notFound.describe("No endpoint with this id."),
        },
      },
    },
    async (request, reply) => {
      const [endpoint] = await db
        .update(endpoints)
        .set(request.body)
        .where(eq(endpoints.id, request.params.id))
        .returning(endpointView);
      return endpoint ?? reply.code(404).send({ error: "endpoint not found" });
    },
  );

  app.delete(
    "/endpoints/:id",
    {
      schema: {
        tags: ["Endpoints"],
        summary: "Delete an endpoint",
        description:
          "Cascades: every delivery to this endpoint is deleted with it, pending ones included, along with their attempt history. The events themselves stay.",
        params: idParams,
        response: {
          204: z.undefined().describe("Deleted."),
          404: notFound.describe("No endpoint with this id."),
        },
      },
    },
    async (request, reply) => {
      const deleted = await db
        .delete(endpoints)
        .where(eq(endpoints.id, request.params.id))
        .returning({ id: endpoints.id });
      return deleted.length > 0
        ? reply.code(204).send()
        : reply.code(404).send({ error: "endpoint not found" });
    },
  );

  app.post(
    "/events",
    {
      schema: {
        tags: ["Events"],
        summary: "Send an event",
        description:
          "Stores the event and queues one delivery per endpoint subscribed to its type, in a single transaction. Send an `Idempotency-Key` to make retries safe: the first request answers `201`, and every later request with the same key answers `200` with the original event and queues nothing, even when its payload differs.",
        headers: eventHeaders,
        body: eventBody,
        response: {
          201: eventResponse.describe(
            "Created, and queued for every subscriber.",
          ),
          200: eventResponse.describe(
            "The idempotency key was seen before. This is the original event; nothing new was queued.",
          ),
        },
      },
    },
    async (request, reply) => {
      const { type, payload } = request.body;
      const key = request.headers["idempotency-key"];

      // The event and its deliveries commit together: a crash can never leave
      // an accepted event that nobody will deliver.
      const created = await db.transaction(async (tx) => {
        // The unique constraint settles races between concurrent requests
        // with the same key: the loser waits for the winner to commit, then
        // inserts nothing.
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
    },
  );

  app.get(
    "/deliveries",
    {
      schema: {
        tags: ["Deliveries"],
        summary: "List deliveries",
        description:
          "Newest first, 50 per page, optionally filtered by status. For the next page, pass the id of the last delivery received as `before`; a page with fewer than 50 is the last one.",
        querystring: deliveriesQuery,
        response: {
          200: z.array(deliveryResponse).describe("One page of deliveries."),
        },
      },
    },
    (request) => {
      const { status, before } = request.query;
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
    },
  );

  app.get(
    "/deliveries/:id",
    {
      schema: {
        tags: ["Deliveries"],
        summary: "Get a delivery",
        description:
          "The delivery with every attempt made so far, oldest first. Each attempt records the response status and body, or the error when no response came back.",
        params: idParams,
        response: {
          200: deliveryResponse
            .extend({ attempts: z.array(attemptResponse) })
            .describe("The delivery and its attempts."),
          404: notFound.describe("No delivery with this id."),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params;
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
    },
  );

  // Manual replay: puts the delivery back in the queue for one more attempt,
  // whatever its current status.
  app.post(
    "/deliveries/:id/retry",
    {
      schema: {
        tags: ["Deliveries"],
        summary: "Retry a delivery",
        description:
          "Puts the delivery back in the queue, due now, whatever its status. This is how a dead delivery is replayed. The attempt count is not reset, so a replayed delivery that fails again goes straight back to dead.",
        params: idParams,
        response: {
          200: z.object({ id: z.uuid() }).describe("Queued."),
          404: notFound.describe("No delivery with this id."),
        },
      },
    },
    async (request, reply) => {
      const [delivery] = await db
        .update(deliveries)
        .set({ status: "pending", nextAttemptAt: sql`now()` })
        .where(eq(deliveries.id, request.params.id))
        .returning({ id: deliveries.id });
      return delivery ?? reply.code(404).send({ error: "delivery not found" });
    },
  );
};
