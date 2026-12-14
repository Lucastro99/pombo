import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// A client of the HTTP API rather than of the database, so authentication and
// validation stay in one place. Its schemas only describe the tools; the API
// is what enforces them.
const baseUrl = process.env.POMBO_URL ?? "http://localhost:4500";
const apiKey = process.env.POMBO_API_KEY;
if (!apiKey) throw new Error("POMBO_API_KEY is required");

// A thrown error reaches the model as a tool error carrying its message.
async function api(
  method: string,
  path: string,
  { body, headers }: { body?: object; headers?: Record<string, string> } = {},
) {
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers: {
      authorization: `Bearer ${apiKey}`,
      ...(body && { "content-type": "application/json" }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  }).catch(() => {
    throw new Error(`Could not reach the pombo API at ${baseUrl}.`);
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`The pombo API answered ${response.status}: ${text}`);
  }
  return {
    content: [
      {
        type: "text" as const,
        text: text || `${response.status} ${response.statusText}`,
      },
    ],
  };
}

const id = (what: string) => z.string().describe(`The ${what} id.`);
const endpointFields = {
  url: z.string().describe("The http or https URL that receives the webhooks."),
  eventTypes: z
    .array(z.string())
    .describe('Event types to subscribe to, such as "order.paid".'),
};

const server = new McpServer({ name: "pombo", version: "1.0.0" });

server.registerTool(
  "list_deliveries",
  {
    description:
      "List webhook deliveries, newest first, 50 per page. A delivery is one event on its way to one endpoint; its status is pending (queued or retrying), succeeded, or dead (out of retries). For the next page, pass the id of the last delivery as `before`.",
    inputSchema: {
      status: z.enum(["pending", "succeeded", "dead"]).optional(),
      before: z
        .string()
        .optional()
        .describe("Id of the last delivery on the previous page."),
    },
    annotations: { readOnlyHint: true },
  },
  ({ status, before }) => {
    const query = new URLSearchParams();
    if (status) query.set("status", status);
    if (before) query.set("before", before);
    return api("GET", `/deliveries?${query}`);
  },
);

server.registerTool(
  "get_delivery",
  {
    description:
      "Get one delivery with every attempt made: response status and body, or the network error, and duration. Use it to find out why a delivery failed.",
    inputSchema: { id: id("delivery") },
    annotations: { readOnlyHint: true },
  },
  ({ id }) => api("GET", `/deliveries/${id}`),
);

server.registerTool(
  "retry_delivery",
  {
    description:
      "Put a delivery back in the queue for an immediate attempt, whatever its status. This is how a dead delivery is replayed once its receiver is fixed. The receiver may get the event again, so only retry when that is wanted.",
    inputSchema: { id: id("delivery") },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  ({ id }) => api("POST", `/deliveries/${id}/retry`),
);

server.registerTool(
  "list_endpoints",
  {
    description:
      "List the registered webhook endpoints with their URL and subscribed event types. Signing secrets are never included.",
    annotations: { readOnlyHint: true },
  },
  () => api("GET", "/endpoints"),
);

server.registerTool(
  "create_endpoint",
  {
    description:
      "Register a webhook endpoint subscribed to the given event types. The result contains the endpoint's signing secret, which pombo never shows again: give it to whoever runs the receiver.",
    inputSchema: endpointFields,
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  (body) => api("POST", "/endpoints", { body }),
);

server.registerTool(
  "update_endpoint",
  {
    description:
      "Replace an endpoint's URL and event types. Both are overwritten, so to change one, pass the current value of the other (see list_endpoints). Deliveries already queued go to the new URL.",
    inputSchema: { id: id("endpoint"), ...endpointFields },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    },
  },
  ({ id, ...body }) => api("PUT", `/endpoints/${id}`, { body }),
);

server.registerTool(
  "delete_endpoint",
  {
    description:
      "Permanently delete an endpoint together with all of its deliveries and their attempt history, including deliveries not yet sent. Cannot be undone.",
    inputSchema: { id: id("endpoint") },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    },
  },
  ({ id }) => api("DELETE", `/endpoints/${id}`),
);

server.registerTool(
  "send_event",
  {
    description:
      "Send an event. pombo delivers it to every endpoint subscribed to its type, retrying until each one accepts it. With an idempotency key, sending again with the same key returns the original event instead of creating a second one, so use a key whenever the same event might be sent twice.",
    inputSchema: {
      type: z.string().describe('The event type, such as "order.paid".'),
      payload: z
        .record(z.string(), z.unknown())
        .describe("A JSON object, delivered to receivers as `data`."),
      idempotencyKey: z
        .string()
        .optional()
        .describe("A key unique to this event, such as order-123-paid."),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  ({ type, payload, idempotencyKey }) =>
    api("POST", "/events", {
      body: { type, payload },
      headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : {},
    }),
);

// stdout carries the protocol, so nothing else may write to it.
await server.connect(new StdioServerTransport());
