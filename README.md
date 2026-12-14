<div align="center">

# pombo

**Reliable webhook delivery on nothing but Postgres.**

Post an event once. pombo fans it out to every subscribed endpoint and keeps retrying,
over signed HTTP, until the receiver accepts it or the delivery is declared dead.

![Node 24](https://img.shields.io/badge/node-24-5FA04E?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/typescript-strict-3178C6?logo=typescript&logoColor=white)
![Postgres 18](https://img.shields.io/badge/postgres-18-4169E1?logo=postgresql&logoColor=white)
![Fastify](https://img.shields.io/badge/fastify-5-000000?logo=fastify&logoColor=white)
![React 19](https://img.shields.io/badge/react-19-61DAFB?logo=react&logoColor=black)
![OpenAPI](https://img.shields.io/badge/openapi-docs-6BA539?logo=openapiinitiative&logoColor=white)
![MCP](https://img.shields.io/badge/mcp-server-D97757)
![No Redis](https://img.shields.io/badge/redis-not%20needed-7C3AED)

![Dashboard](docs/dashboard.gif)

</div>

*Pombo* is Portuguese for pigeon, as in carrier pigeon.

## Contents

- [Why](#why)
- [Features](#features)
- [Quick start](#quick-start)
- [Architecture](#architecture)
- [How it works](#how-it-works)
- [Receiving webhooks](#receiving-webhooks)
- [API](#api)
- [MCP server](#mcp-server)
- [Dashboard](#dashboard)
- [Benchmarks](#benchmarks)
- [Trade-offs](#trade-offs)
- [Development](#development)
- [Known limits and future work](#known-limits-and-future-work)

## Why

Sending a webhook is one HTTP request. Sending it *reliably* is a queue, a retry schedule,
crash recovery, deduplication, signing, and protection against the fact that you are making
requests to URLs your users typed in.

Most implementations reach for Redis or a message broker to do this. pombo asks how far a
single Postgres can go, and the answer is: far enough for most products, with fewer moving
parts and one transaction where others need two systems to agree.

## Features

| | |
|---|---|
| **At-least-once delivery** | An accepted event is delivered or ends up visibly dead. Nothing is silently dropped. |
| **Postgres-only queue** | `FOR UPDATE SKIP LOCKED` lets any number of workers share one table without stepping on each other. |
| **Crash recovery by lease** | A claimed delivery becomes due again on its own if its worker dies. No lock column, no reaper. |
| **Idempotent ingest** | `Idempotency-Key` is backed by a unique constraint and holds under racing retries. |
| **Transactional fan-out** | An event and its deliveries are written together or not at all. |
| **Backoff with jitter** | Exponential schedule from 10 seconds to about 11 hours, then dead letter after 8 attempts. |
| **Circuit breaker** | An endpoint that keeps failing is paused, without burning its retry budget. |
| **Signed requests** | HMAC-SHA256 over timestamp and body, so receivers can reject forgeries and replays. |
| **SSRF protection** | Private addresses are refused inside the DNS lookup itself, which closes DNS rebinding. |
| **Dashboard** | Deliveries with every attempt, endpoint management, manual replay, and an event sender. |
| **API reference** | Interactive OpenAPI docs at `/docs`, generated from the schemas that validate requests. |
| **MCP server** | Eight tools that let an AI assistant inspect deliveries, replay them and manage endpoints. |

## Quick start

```bash
docker compose up --build
```

Open http://localhost:4500 and sign in with the API key `dev-key`. The API reference is at
http://localhost:4500/docs.

Register an endpoint and send it an event, from the dashboard or with `curl`:

```bash
curl localhost:4500/endpoints -H 'authorization: Bearer dev-key' \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com/hooks","eventTypes":["order.paid"]}'

curl localhost:4500/events -H 'authorization: Bearer dev-key' \
  -H 'content-type: application/json' -H 'idempotency-key: order-123-paid' \
  -d '{"type":"order.paid","payload":{"orderId":123}}'
```

The first call returns the endpoint's signing secret. It is shown only once.

## Architecture

Three processes from one codebase, and one database. An optional fourth, the
[MCP server](#mcp-server), is a client of the API like any other.

```mermaid
flowchart LR
    client([Client]) -->|POST /events| api[API]
    dash[Dashboard] --> api
    api -->|one transaction:<br/>event + deliveries| pg[(Postgres)]
    pg -->|FOR UPDATE SKIP LOCKED| w1[Worker]
    pg -->|FOR UPDATE SKIP LOCKED| w2[Worker]
    w1 -->|signed POST| r1([Endpoint])
    w2 -->|signed POST| r2([Endpoint])
    w1 & w2 -->|attempt + new state| pg
```

| Process | Role |
|---|---|
| `api` | Fastify. Validates and stores events, manages endpoints, serves the dashboard. |
| `worker` | Claims due deliveries, sends them, records the outcome. Run as many as you want. |
| `dashboard` | React single-page app, built into static files that the API serves. |

### Data model

```mermaid
erDiagram
    endpoints ||--o{ deliveries : receives
    events ||--o{ deliveries : "fans out to"
    deliveries ||--o{ delivery_attempts : records

    endpoints {
        uuid id PK
        text url
        text secret
        text[] event_types
        int consecutive_failures
        timestamptz paused_until
    }
    events {
        uuid id PK
        text type
        jsonb payload
        text idempotency_key UK
    }
    deliveries {
        uuid id PK
        uuid event_id FK
        uuid endpoint_id FK
        enum status
        int attempts
        timestamptz next_attempt_at
    }
    delivery_attempts {
        uuid id PK
        uuid delivery_id FK
        int attempt_number
        int response_status
        text response_body
        text error
        int duration_ms
    }
```

`deliveries` is the queue. A partial index on `next_attempt_at WHERE status = 'pending'`
keeps the claim query fast no matter how much history accumulates. Ids are UUIDv7, so they
sort by creation time and paginate without an extra column.

## How it works

### Life of a delivery

```mermaid
stateDiagram-v2
    [*] --> pending: event ingested
    pending --> succeeded: 2xx response
    pending --> pending: failure, retry scheduled
    pending --> dead: 8th attempt failed
    dead --> pending: manual replay
    succeeded --> [*]
```

### Ingest

`POST /events` inserts the event and one delivery row per subscribed endpoint in a single
transaction. The fan-out is one `INSERT ... SELECT` over the endpoints subscribed to that
event type, so there is no window in which an event exists without its deliveries.

With an `Idempotency-Key` header, the insert is `ON CONFLICT DO NOTHING` against a unique
constraint. A retried request gets the original event back with `200` instead of `201`, and
ten requests racing with the same key still produce exactly one event.

### Claiming work

```mermaid
sequenceDiagram
    participant W as Worker
    participant P as Postgres
    participant E as Endpoint

    W->>P: claim due deliveries (SKIP LOCKED)<br/>attempts + 1, next_attempt_at = now + 30s
    P-->>W: batch of up to 10
    par each delivery
        W->>E: POST, signed, 10s timeout
        E-->>W: response
    end
    W->>P: one transaction per delivery:<br/>insert attempt, update delivery and endpoint
```

Workers ask for deliveries that are `pending` and due, with `FOR UPDATE SKIP LOCKED`. Rows
another worker is claiming are skipped instead of waited on, so workers scale out without
coordination and never receive the same delivery. The query lives in
[`src/worker/worker.ts`](src/worker/worker.ts) and is written to be read.

### Leases instead of locks

Claiming a delivery does not mark it as locked. It pushes `next_attempt_at` 30 seconds into
the future. If the worker finishes, it overwrites that with the real outcome. If the worker
crashes, nothing has to notice: thirty seconds later the row is due again and another
worker picks it up. There is no heartbeat and no cleanup job to get wrong.

On `SIGTERM` a worker finishes the batch in flight before exiting, so a deploy does not
push deliveries into their lease timeout.

### Retries and dead letter

A failed attempt is rescheduled with exponential backoff, `10s × 4^(attempt − 1)`:

| Attempt | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|
| Wait before the next | 10s | 40s | ~3m | ~11m | ~43m | ~3h | ~11h |

Each wait is spread randomly over its upper half, so deliveries that failed together do not
all come back at the same instant. After the 8th failed attempt the delivery is marked
`dead` and stays there until someone replays it.

Anything that is not a 2xx counts as a failure: error statuses, timeouts, connection
errors, DNS failures and redirects.

### Circuit breaker

Five consecutive failures pause an endpoint for five minutes. While it is paused, its
deliveries are skipped by the claim query without spending attempts. One receiver being
down therefore costs neither its own retry budget nor the workers' time. Any success
resets the count.

### SSRF protection

Endpoint URLs are user input that the server will call, which makes them a way to reach
things only the server can see: cloud metadata services, internal admin panels, localhost.

- Private, loopback, link-local and unique-local ranges are refused, for IPv4, IPv6 and
  IPv4-mapped IPv6.
- For hostnames, the check runs inside the HTTP client's own DNS lookup. The address that
  was validated is the address that gets connected to, so a hostname cannot pass the check
  and then resolve somewhere else (DNS rebinding).
- Redirects are not followed, since a public URL could redirect to a private one.

## Receiving webhooks

Every delivery is a `POST` with a JSON body:

```json
{
  "id": "0198c1f2-6f0e-7b3a-9d2c-4e1f0a8b7c6d",
  "type": "order.paid",
  "createdAt": "2026-12-13T14:02:11.000Z",
  "data": { "orderId": 123 }
}
```

and two headers:

| Header | |
|---|---|
| `pombo-signature` | `t=<unix seconds>,v1=<hex>`, an HMAC-SHA256 of `<t>.<raw body>` keyed with the endpoint secret. |
| `pombo-event-id` | The event id. Delivery is at-least-once, so deduplicate on it. |

Respond with any 2xx within 10 seconds to acknowledge. To verify the signature:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, header, rawBody, toleranceSeconds = 300) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((part) => part.split("=")));
  // The timestamp is signed, so an old captured request cannot be replayed later.
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const received = Buffer.from(v1, "hex");
  return received.length === expected.length && timingSafeEqual(received, expected);
}
```

Verify against the raw request body, before any JSON parsing.

## API

All routes take `Authorization: Bearer <API_KEY>`. Validation errors return `400` with the
failing fields.

| Route | |
|---|---|
| `POST /endpoints` | Register an endpoint: `{ url, eventTypes }`. The signing secret is returned once, here. |
| `GET /endpoints` | List endpoints. |
| `GET /endpoints/:id` | Fetch one. |
| `PUT /endpoints/:id` | Replace its URL and event types. |
| `DELETE /endpoints/:id` | Remove it, along with its deliveries. |
| `POST /events` | Ingest `{ type, payload }`. `201` when created, `200` when the idempotency key was seen before. |
| `GET /deliveries?status=&before=` | Deliveries, newest first, 50 per page. Pass the last id as `before` for the next page. |
| `GET /deliveries/:id` | One delivery with every attempt made. |
| `POST /deliveries/:id/retry` | Put a delivery back in the queue immediately. |

Interactive documentation is served at `/docs`, public like the dashboard, with the OpenAPI
document at `/docs/openapi.json`. Both are generated from the same Zod schemas that validate
requests and encode responses, so the docs cannot drift from what the API accepts and returns.

## MCP server

`src/mcp/main.ts` is an [MCP](https://modelcontextprotocol.io) server over stdio, so an AI
assistant can operate pombo. It is a client of the HTTP API, not of the database:
authentication and validation stay in the API, and a rejected request comes back to the
model as a tool error with the API's message.

| Tool | |
|---|---|
| `list_deliveries` | Deliveries, newest first, by status, with the `before` cursor. Read-only. |
| `get_delivery` | One delivery with every attempt. Read-only. |
| `retry_delivery` | Put a delivery back in the queue, which is how a dead one is replayed. |
| `list_endpoints` | Endpoints and their event types. Read-only. |
| `create_endpoint` | Register an endpoint. Returns its signing secret, once. |
| `update_endpoint` | Replace an endpoint's URL and event types. Destructive. |
| `delete_endpoint` | Delete an endpoint and its deliveries. Destructive. |
| `send_event` | Send an event, with an optional idempotency key. |

With the API running, register it in Claude Code:

```bash
claude mcp add pombo --env POMBO_API_KEY=dev-key -- node /path/to/pombo/src/mcp/main.ts
```

or in Claude Desktop's `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "pombo": {
      "command": "node",
      "args": ["/path/to/pombo/src/mcp/main.ts"],
      "env": { "POMBO_URL": "http://localhost:4500", "POMBO_API_KEY": "dev-key" }
    }
  }
}
```

`POMBO_URL` defaults to `http://localhost:4500`. `POMBO_API_KEY` is required. The `node` on
the path must be Node 24, which runs the TypeScript source directly.

## Dashboard

Served by the API at `/`, and built for a phone as much as for a desktop.

![Delivery detail](docs/dashboard.png)

- **Deliveries**: live list with status filters, and for each delivery the payload and a
  timeline of every attempt with status, duration and response body. Dead deliveries can be
  replayed, pending ones retried right away.
- **Endpoints**: create, edit, delete and search, with recent health per endpoint.
- **Send event**: a form with a validated JSON editor that shows whether the event was
  created or replayed.

## Benchmarks

One run of each scenario on a single 14-core Xeon E5-2690 v4, with Postgres, API, workers,
receiver and k6 all in Docker on that machine. The receiver answers immediately. Read these
as orders of magnitude, not as capacity planning.

| Scenario | Ingest | Delivery | Lost | Duplicated |
|---|---|---|---|---|
| 1 worker | 1,747 events/s, p95 36 ms | 474/s | 0 | 0 |
| 4 workers | 1,669 events/s, p95 40 ms | 2,032/s | 0 | 0 |
| 4 workers, one killed every 3s | 1,745 events/s, p95 36 ms | 641/s | 0 | 23 of 26,212 |

In the last row a random worker gets `SIGKILL` every three seconds while the queue drains.
Every delivery still ends up `succeeded`. The 23 duplicates are deliveries that were in
flight when their worker died, which is exactly what at-least-once promises.

Reproduce:

```bash
bench/run.sh                     # one worker
WORKERS=4 bench/run.sh           # four workers
CHAOS=1 WORKERS=4 bench/run.sh   # four workers under fire
```

The bench runs in its own Compose project and removes it when done.

## Trade-offs

**Postgres as the queue.** The event, its deliveries and the queue state live in one
database, so ingest is a single transaction and there is no dual write to keep consistent
between a database and a broker. The cost is throughput: every claim and every result is a
write to the same Postgres. A system pushing tens of thousands of deliveries per second
would want a log or a broker; below that, this is one less thing to run.

**At-least-once, not exactly-once.** A worker can die after the receiver answered and
before the result was stored, and that delivery will be sent again. The alternative is
losing deliveries, which is worse, so receivers get an event id to deduplicate on.

**Leases over heartbeats.** A fixed 30 second lease is simple and cannot leak locks, at the
price of a 30 second delay before a crashed delivery is retried. The lease only has to
outlast the 10 second request timeout.

**Polling over `LISTEN/NOTIFY`.** Idle workers poll once a second. That adds up to a second
of latency on a quiet system and removes a moving part. Under load there is no wait: a
worker that got work asks for more immediately.

**Fixed retry policy.** Attempts, backoff, timeout and breaker thresholds are constants,
the same for every endpoint. Configuration covers what actually needs to vary.

## Development

Requires Node 24, which runs the TypeScript sources directly. The backend has no build step.

```bash
docker compose up -d postgres
npm ci
npm run db:migrate
API_KEY=dev-key npm run api      # http://localhost:4500
npm run worker
```

For the dashboard with hot reload, run `npm ci && npm run dev` inside `dashboard/`.

```bash
npm test            # integration tests against a real Postgres
npm run typecheck
npm run lint
```

### Tests

The suite is small on purpose. Each test protects a claim this README makes, and runs
against a real Postgres because that is where the interesting behaviour lives:

- concurrent workers never claim the same delivery
- racing requests with one idempotency key create one event
- an expired lease is picked up again
- the backoff bounds, rescheduling and the move to dead letter
- circuit breaker transitions
- signed delivery end to end
- SSRF refusal by IP literal and by DNS resolution

### Configuration

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` | local Compose Postgres | Connection string. |
| `API_KEY` | required | Bearer token for every API route. |
| `PORT` | `4500` | API port. |
| `ALLOW_PRIVATE_ENDPOINTS` | unset | `true` disables the SSRF guard so local receivers work. Compose sets it. Leave it unset anywhere untrusted people can reach the API. |

### Project layout

```
src/
  api/        routes, auth, validation, OpenAPI docs
  mcp/        MCP server, a client of the API
  worker/     claim, deliver, retry, breaker
  db/         schema, client, migration runner
  ssrf.ts     address checks and the guarded HTTP agent
dashboard/    React app
drizzle/      SQL migrations
test/         integration tests
bench/        load and chaos benchmark
```

### Stack

TypeScript, Node 24, Fastify, Zod, Drizzle as a typed SQL builder, undici, Postgres 18,
Vitest, Biome. OpenAPI through `@fastify/swagger` with Scalar, and the official MCP SDK. React 19, Vite and Tailwind for the dashboard.

## Known limits and future work

- **Single tenant.** One API key sees everything. No accounts, no per-customer isolation.
- **Crash loops are not dead-lettered.** A delivery that crashes its worker on every attempt
  is retried forever: the move to dead letter happens when an attempt reports back.
- **No half-open breaker.** After the cooldown, all queued deliveries for the endpoint
  become eligible at once instead of a single probe going first.
- **Idempotency ignores the payload.** A repeated key with a different payload returns the
  original event rather than an error.
- **The dashboard has no totals.** Its summary covers the deliveries it has loaded, because
  the API paginates by cursor and exposes no counts.
- **Not built:** per-endpoint retry policy, payload transformation, secret rotation, SDKs.
