import { useSyncExternalStore } from "react";

export type Status = "pending" | "succeeded" | "dead";

export type Delivery = {
  id: string;
  status: Status;
  attempts: number;
  nextAttemptAt: string;
  createdAt: string;
  eventType: string;
  payload: unknown;
  url: string;
};

export type Attempt = {
  id: string;
  attemptNumber: number;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
  durationMs: number;
  createdAt: string;
};

// The detail route replaces the attempt count with the attempt records.
export type DeliveryDetail = Omit<Delivery, "attempts"> & {
  attempts: Attempt[];
};

export type Endpoint = {
  id: string;
  url: string;
  eventTypes: string[];
  createdAt: string;
};

export type Event = {
  id: string;
  type: string;
  payload: unknown;
  idempotencyKey: string | null;
  createdAt: string;
};

export const PAGE_SIZE = 50;

type Issue = { path: (string | number)[]; message: string };

export class ApiError extends Error {
  status: number;
  issues: Issue[];

  constructor(status: number, message: string, issues: Issue[] = []) {
    super(message);
    this.status = status;
    this.issues = issues;
  }

  /** The first validation message for a request field, such as "url". */
  issue(field: string) {
    return this.issues.find((issue) => issue.path[0] === field)?.message;
  }
}

// The session is the API key, kept in localStorage and exposed as a tiny store
// so that a 401 anywhere sends the whole app back to the key screen.
type Session = { key: string | null; rejected: boolean };

const STORAGE_KEY = "pombo.apiKey";
let session: Session = {
  key: localStorage.getItem(STORAGE_KEY),
  rejected: false,
};
const listeners = new Set<() => void>();

function setSession(next: Session) {
  session = next;
  if (next.key) localStorage.setItem(STORAGE_KEY, next.key);
  else localStorage.removeItem(STORAGE_KEY);
  for (const listener of listeners) listener();
}

export const signIn = (key: string) => setSession({ key, rejected: false });
export const signOut = () => setSession({ key: null, rejected: false });

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useSession = () => useSyncExternalStore(subscribe, () => session);

async function send(path: string, init: RequestInit = {}, key = session.key) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${key}`);
  if (init.body) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, headers }).catch(
    (cause: unknown) => {
      if (init.signal?.aborted) throw cause;
      throw new ApiError(0, "Could not reach the pombo API.");
    },
  );

  if (response.status === 401) {
    // Only the stored key ends the session. A key typed at the sign-in screen
    // that turns out to be wrong just fails.
    if (key === session.key) setSession({ key: null, rejected: true });
    throw new ApiError(401, "The API key was not accepted.");
  }
  if (!response.ok) {
    // Validation failures carry Zod issues. Fastify's own errors, such as a
    // body that is not JSON, carry a message instead.
    const body = await response.json().catch(() => ({}));
    const reason = body.message ?? body.error;
    throw new ApiError(
      response.status,
      `The API answered ${response.status}${reason ? `: ${reason}` : "."}`,
      body.issues,
    );
  }
  return response;
}

const request = async <T>(path: string, init?: RequestInit, key?: string) =>
  (await send(path, init, key)).json() as Promise<T>;

export function listDeliveries(
  status: Status | undefined,
  before: string | undefined,
  signal: AbortSignal,
) {
  const query = new URLSearchParams();
  if (status) query.set("status", status);
  if (before) query.set("before", before);
  return request<Delivery[]>(`/deliveries?${query}`, { signal });
}

export const getDelivery = (id: string, signal: AbortSignal) =>
  request<DeliveryDetail>(`/deliveries/${id}`, { signal });

export const retryDelivery = (id: string) =>
  request<{ id: string }>(`/deliveries/${id}/retry`, { method: "POST" });

export const listEndpoints = (signal: AbortSignal) =>
  request<Endpoint[]>("/endpoints", { signal });

type EndpointInput = Pick<Endpoint, "url" | "eventTypes">;

// Creation is the only response that includes the signing secret.
export const createEndpoint = (input: EndpointInput) =>
  request<Endpoint & { secret: string }>("/endpoints", {
    method: "POST",
    body: JSON.stringify(input),
  });

export const updateEndpoint = (id: string, input: EndpointInput) =>
  request<Endpoint>(`/endpoints/${id}`, {
    method: "PUT",
    body: JSON.stringify(input),
  });

export const deleteEndpoint = (id: string) =>
  send(`/endpoints/${id}`, { method: "DELETE" });

/** Answers 201 for a new event and 200 when the key was already used. */
export async function sendEvent(
  event: { type: string; payload: unknown },
  idempotencyKey: string,
) {
  const response = await send("/events", {
    method: "POST",
    body: JSON.stringify(event),
    headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : {},
  });
  const sent: Event = await response.json();
  return { event: sent, replayed: response.status === 200 };
}

export const checkKey = (key: string) =>
  request<Delivery[]>("/deliveries?status=dead", {}, key);

export const errorMessage = (error: unknown) =>
  error instanceof ApiError ? error.message : "Something went wrong.";
