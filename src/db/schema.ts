import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

// UUIDv7 is time-ordered, so new rows land at the end of the primary key index
// instead of scattering across it like random UUIDs do.
const id = () => uuid().primaryKey().default(sql`uuidv7()`);
const createdAt = () =>
  timestamp({ withTimezone: true }).notNull().defaultNow();

export const endpoints = pgTable("endpoints", {
  id: id(),
  url: text().notNull(),
  // Kept in plaintext because the worker needs it to sign every request.
  secret: text().notNull(),
  eventTypes: text().array().notNull(),
  // Circuit breaker state: deliveries are not attempted while paused.
  consecutiveFailures: integer().notNull().default(0),
  pausedUntil: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
});

export const events = pgTable("events", {
  id: id(),
  type: text().notNull(),
  payload: jsonb().notNull(),
  // Nullable: clients that do not send a key get no deduplication.
  idempotencyKey: text().unique("events_idempotency_key_unique"),
  createdAt: createdAt(),
});

export const deliveryStatus = pgEnum("delivery_status", [
  "pending",
  "succeeded",
  "dead",
]);

// One row per (event, endpoint). This table is the queue.
export const deliveries = pgTable(
  "deliveries",
  {
    id: id(),
    eventId: uuid()
      .notNull()
      .references(() => events.id),
    endpointId: uuid()
      .notNull()
      .references(() => endpoints.id, { onDelete: "cascade" }),
    status: deliveryStatus().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("deliveries_event_endpoint_unique").on(t.eventId, t.endpointId),
    // Partial index: workers only ever scan pending rows, so finished
    // deliveries cost nothing here no matter how many accumulate.
    index("deliveries_due_idx")
      .on(t.nextAttemptAt)
      .where(sql`status = 'pending'`),
  ],
);

export const deliveryAttempts = pgTable(
  "delivery_attempts",
  {
    id: id(),
    deliveryId: uuid()
      .notNull()
      .references(() => deliveries.id, { onDelete: "cascade" }),
    attemptNumber: integer().notNull(),
    // Null when the request never got a response (timeout, DNS, refused).
    responseStatus: integer(),
    responseBody: text(),
    error: text(),
    durationMs: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("delivery_attempts_delivery_number_unique").on(
      t.deliveryId,
      t.attemptNumber,
    ),
  ],
);
