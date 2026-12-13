import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import {
  ApiError,
  createEndpoint,
  type Delivery,
  deleteEndpoint,
  type Endpoint,
  errorMessage,
  updateEndpoint,
} from "./api.ts";
import { knownTypes, type Overview } from "./Overview.tsx";
import { ago, useNow } from "./time.ts";
import {
  Dialog,
  DialogHeader,
  dangerButton,
  dots,
  Field,
  Icon,
  inputClass,
  Message,
  primaryButton,
  ScreenHeading,
  Spinner,
  secondaryButton,
  Url,
} from "./ui.tsx";

const PAGE = 12;

type Health = "failing" | "healthy" | "idle";

const health = {
  failing: {
    label: "Failing",
    pill: "bg-rose-400/10 text-rose-200 ring-rose-400/25",
    icon: "bg-rose-400/10 text-rose-300 ring-rose-400/20",
  },
  healthy: {
    label: "Healthy",
    pill: "bg-emerald-400/10 text-emerald-200 ring-emerald-400/25",
    icon: "bg-primary/15 text-accent-light ring-accent/25",
  },
  idle: {
    label: "Quiet",
    pill: "bg-white/[0.04] text-white/60 ring-white/10",
    icon: "bg-white/[0.04] text-white/50 ring-white/10",
  },
};

// The verdict comes from the newest delivery that has been tried at least
// once. The API does not expose the circuit breaker, so a paused endpoint
// shows up here as failing.
function judge(deliveries: Delivery[]): Health {
  const last = deliveries.find(
    (delivery) => delivery.status !== "pending" || delivery.attempts > 0,
  );
  if (!last) return "idle";
  return last.status === "succeeded" ? "healthy" : "failing";
}

export function Endpoints({
  data,
  error,
  refresh,
}: {
  data: Overview | null;
  error: string | null;
  refresh: () => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<Endpoint | "new" | null>(null);
  const [created, setCreated] = useState<{ secret: string } | null>(null);
  const [deleting, setDeleting] = useState<Endpoint | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);

  const needle = query.trim().toLowerCase();
  const matches = (data?.endpoints ?? [])
    .filter(
      (endpoint) =>
        endpoint.url.toLowerCase().includes(needle) ||
        endpoint.eventTypes.some((type) => type.toLowerCase().includes(needle)),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const total = data?.endpoints.length ?? 0;

  function search(value: string) {
    setQuery(value);
    setLimit(PAGE);
  }

  return (
    <>
      <ScreenHeading
        eyebrow="Subscribers"
        title="Endpoints"
        body="Where pombo sends events. Each endpoint signs its requests with a secret of its own."
      />

      <div className="flex gap-3">
        <div className="relative flex-1">
          <Icon
            name="search"
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-white/40"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => search(event.target.value)}
            aria-label="Search endpoints by URL or event type"
            placeholder="Search by URL or event type"
            className={`${inputClass} pl-10 font-sans [&::-webkit-search-cancel-button]:hidden`}
          />
          {query && (
            <button
              type="button"
              onClick={() => search("")}
              aria-label="Clear search"
              className="absolute top-1/2 right-1 grid size-10 -translate-y-1/2 place-items-center rounded-full text-white/50 hover:text-white"
            >
              <Icon name="close" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setEditing("new")}
          className={`${primaryButton} shrink-0 max-sm:px-4`}
        >
          <Icon name="plus" />
          <span>
            New<span className="max-sm:sr-only"> endpoint</span>
          </span>
        </button>
      </div>

      {data === null ? (
        error ? (
          <Message
            tone="error"
            title="Could not load endpoints"
            body={error}
            action={
              <button
                type="button"
                onClick={refresh}
                className={secondaryButton}
              >
                Try again
              </button>
            }
          />
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {[1, 2, 3, 4].map((n) => (
              <li key={n} className="skeleton h-48 rounded-3xl" />
            ))}
          </ul>
        )
      ) : matches.length === 0 ? (
        <div className="glass rounded-3xl">
          {total === 0 ? (
            <Message
              tone="empty"
              title="No endpoints yet"
              body="Add an endpoint to start receiving events. pombo signs every request it sends there."
              action={
                <button
                  type="button"
                  onClick={() => setEditing("new")}
                  className={primaryButton}
                >
                  <Icon name="plus" />
                  New endpoint
                </button>
              }
            />
          ) : (
            <Message
              tone="empty"
              title="No matching endpoints"
              body={`Nothing among the ${total} endpoints has "${query.trim()}" in its URL or event types.`}
              action={
                <button
                  type="button"
                  onClick={() => search("")}
                  className={secondaryButton}
                >
                  Clear search
                </button>
              }
            />
          )}
        </div>
      ) : (
        <>
          <div className="-mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-white/45 tabular-nums">
            <p aria-live="polite">
              {needle
                ? `${matches.length} of ${total} endpoints match`
                : `${total} ${total === 1 ? "endpoint" : "endpoints"}`}
            </p>
            <p>Health from the last {data.recent.length} deliveries</p>
          </div>
          <ul className="grid gap-3 md:grid-cols-2">
            {matches.slice(0, limit).map((endpoint, index) => (
              <Card
                key={endpoint.id}
                endpoint={endpoint}
                deliveries={data.recent.filter(
                  (delivery) => delivery.url === endpoint.url,
                )}
                delay={Math.min(index, 8) * 40}
                leaving={leaving === endpoint.id}
                onLeft={refresh}
                onEdit={() => setEditing(endpoint)}
                onDelete={() => setDeleting(endpoint)}
              />
            ))}
          </ul>
          {matches.length > limit && (
            <div className="flex flex-col items-center gap-3 text-xs text-white/45 tabular-nums">
              <button
                type="button"
                onClick={() => setLimit(limit + PAGE)}
                className={secondaryButton}
              >
                Show more
              </button>
              Showing {limit} of {matches.length}
            </div>
          )}
        </>
      )}

      <Dialog
        item={editing}
        onClose={() => setEditing(null)}
        labelledBy="endpoint-form-title"
      >
        {(item) => (
          <EndpointForm
            key={item === "new" ? "new" : item.id}
            endpoint={item === "new" ? null : item}
            suggestions={knownTypes(data)}
            onCancel={() => setEditing(null)}
            onSaved={(saved) => {
              setEditing(null);
              if ("secret" in saved) setCreated(saved);
              refresh();
            }}
          />
        )}
      </Dialog>

      <Dialog
        item={created}
        onClose={() => setCreated(null)}
        labelledBy="secret-title"
      >
        {({ secret }) => (
          <SecretReveal secret={secret} onDone={() => setCreated(null)} />
        )}
      </Dialog>

      <Dialog
        item={deleting}
        onClose={() => setDeleting(null)}
        labelledBy="delete-title"
      >
        {(endpoint) => (
          <DeleteConfirm
            key={endpoint.id}
            endpoint={endpoint}
            onCancel={() => setDeleting(null)}
            onDeleted={() => {
              setDeleting(null);
              setLeaving(endpoint.id);
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function Card({
  endpoint,
  deliveries,
  delay,
  leaving,
  onLeft,
  onEdit,
  onDelete,
}: {
  endpoint: Endpoint;
  deliveries: Delivery[];
  delay: number;
  leaving: boolean;
  onLeft: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const now = useNow();
  const verdict = judge(deliveries);
  return (
    <li
      className={`glass flex flex-col rounded-3xl p-4 transition duration-500 ease-out-expo hover:border-accent/20 hover:bg-white/[0.04] sm:p-5 ${leaving ? "pointer-events-none animate-leave" : "animate-rise"}`}
      style={{ animationDelay: leaving ? undefined : `${delay}ms` }}
      onAnimationEnd={(event) => {
        if (leaving && event.target === event.currentTarget) onLeft();
      }}
    >
      <div className="flex items-start gap-3">
        <span
          className={`grid size-10 shrink-0 place-items-center rounded-xl ring-1 ring-inset ${health[verdict].icon}`}
        >
          <Icon name="plug" />
        </span>
        <div className="min-w-0 flex-1">
          <p
            title={endpoint.url}
            className="font-mono text-[13px] leading-snug [overflow-wrap:anywhere]"
          >
            <Url url={endpoint.url} bare />
          </p>
          <p className="mt-1 text-xs text-white/40">
            <span className="font-mono uppercase">
              {new URL(endpoint.url).protocol.slice(0, -1)}
            </span>
            , added {ago(endpoint.createdAt, now)}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium ring-1 ring-inset ${health[verdict].pill}`}
        >
          {health[verdict].label}
        </span>
      </div>

      <ul aria-label="Event types" className="mt-4 flex flex-wrap gap-1.5">
        {endpoint.eventTypes.map((type) => (
          <li
            key={type}
            className="rounded-lg bg-white/[0.04] px-2 py-1 font-mono text-xs text-white/70 ring-1 ring-white/[0.06] ring-inset"
          >
            {type}
          </li>
        ))}
      </ul>

      <div className="mt-4 flex items-center gap-3 text-xs text-white/50">
        <span className="flex gap-1" aria-hidden="true">
          {deliveries
            .slice(0, 12)
            .toReversed()
            .map((delivery) => (
              <span
                key={delivery.id}
                className={`h-3.5 w-1.5 rounded-full ${dots[delivery.status]}`}
              />
            ))}
        </span>
        <span className="truncate">
          {deliveries[0]
            ? `${deliveries.length} recent, last ${ago(deliveries[0].createdAt, now)}`
            : "No recent deliveries"}
        </span>
      </div>

      <div className="mt-4 flex gap-2 border-t border-white/[0.06] pt-3">
        <button
          type="button"
          onClick={onEdit}
          className="flex h-10 items-center gap-2 rounded-full px-3 text-sm text-white/65 transition-colors duration-300 hover:bg-white/[0.05] hover:text-white"
        >
          <Icon name="edit" />
          Edit
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="flex h-10 items-center gap-2 rounded-full px-3 text-sm text-white/65 transition-colors duration-300 hover:bg-rose-400/10 hover:text-rose-200"
        >
          <Icon name="trash" />
          Delete
        </button>
      </div>
    </li>
  );
}

function EndpointForm({
  endpoint,
  suggestions,
  onCancel,
  onSaved,
}: {
  endpoint: Endpoint | null;
  suggestions: string[];
  onCancel: () => void;
  onSaved: (saved: Endpoint | (Endpoint & { secret: string })) => void;
}) {
  const [url, setUrl] = useState(endpoint?.url ?? "");
  const [types, setTypes] = useState(endpoint?.eventTypes ?? []);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  function add(type: string) {
    setError(null);
    const clean = type.trim().replace(/,$/, "");
    if (clean && !types.includes(clean)) setTypes([...types, clean]);
    setDraft("");
  }

  function onTypeKey(event: KeyboardEvent<HTMLInputElement>) {
    if ((event.key === "Enter" || event.key === ",") && draft.trim()) {
      event.preventDefault();
      add(draft);
    } else if (event.key === "Backspace" && !draft) {
      setTypes(types.slice(0, -1));
    }
  }

  // Validation is left to the API, so the form shows exactly what it rejects.
  async function submit(event: FormEvent) {
    event.preventDefault();
    const typed = draft.trim();
    const input = {
      url: url.trim(),
      eventTypes: typed && !types.includes(typed) ? [...types, typed] : types,
    };
    setBusy(true);
    setError(null);
    try {
      onSaved(
        endpoint
          ? await updateEndpoint(endpoint.id, input)
          : await createEndpoint(input),
      );
    } catch (cause) {
      setError(cause);
      setBusy(false);
    }
  }

  const failure = error instanceof ApiError ? error : null;
  const urlError = failure?.issue("url");
  const typesError = failure?.issue("eventTypes");
  const general =
    error && !urlError && !typesError ? errorMessage(error) : null;
  const unused = suggestions.filter((type) => !types.includes(type));

  return (
    // Any edit clears the previous verdict, which no longer applies to the form.
    <form onSubmit={submit} onInput={() => setError(null)} noValidate>
      <DialogHeader
        id="endpoint-form-title"
        title={endpoint ? "Edit endpoint" : "New endpoint"}
        onClose={onCancel}
      >
        {endpoint
          ? "Changes apply to deliveries attempted from now on."
          : "pombo will POST every matching event to this URL, signed."}
      </DialogHeader>

      <div className="space-y-3 px-5 pt-5 sm:px-6">
        <Field
          id="endpoint-url"
          label="URL"
          hint="An http or https address that accepts POST requests."
          error={urlError}
        >
          <input
            id="endpoint-url"
            type="url"
            inputMode="url"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/webhooks"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(urlError)}
            aria-describedby="endpoint-url-note"
            className={inputClass}
          />
        </Field>

        <Field
          id="endpoint-types"
          label="Event types"
          hint="Press Enter or comma after each type."
          error={typesError}
        >
          <div className="flex min-h-12 flex-wrap items-center gap-1.5 rounded-xl border border-white/10 bg-black/40 p-1.5 transition duration-300 has-aria-invalid:border-rose-400/50 focus-within:border-accent/60 focus-within:shadow-[0_0_0_4px_rgba(124,58,237,0.18)] hover:border-white/20">
            {types.map((type) => (
              <span
                key={type}
                className="flex h-8 animate-pop items-center gap-1 rounded-lg bg-primary/20 pr-1 pl-2.5 font-mono text-xs text-accent-light ring-1 ring-accent/30 ring-inset"
              >
                {type}
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setTypes(types.filter((t) => t !== type));
                  }}
                  aria-label={`Remove ${type}`}
                  className="grid size-6 place-items-center rounded-md text-accent-light/70 hover:bg-white/10 hover:text-white"
                >
                  <Icon name="close" className="size-3.5" />
                </button>
              </span>
            ))}
            <input
              id="endpoint-types"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onTypeKey}
              onBlur={() => draft.trim() && add(draft)}
              placeholder={types.length ? "Add another" : "order.paid"}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(typesError)}
              aria-describedby="endpoint-types-note"
              className="h-8 min-w-28 flex-1 bg-transparent px-1.5 font-mono text-sm outline-none placeholder:font-sans placeholder:text-white/35"
            />
          </div>
        </Field>

        {unused.length > 0 && (
          <div className="-mt-2 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-white/40">Known types</span>
            {unused.map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => add(type)}
                className="flex h-9 items-center gap-1 rounded-lg px-2.5 font-mono text-xs text-white/60 ring-1 ring-white/10 transition duration-300 ring-inset hover:bg-white/[0.05] hover:text-white"
              >
                <Icon name="plus" className="size-3.5" />
                {type}
              </button>
            ))}
          </div>
        )}

        {general && (
          <p
            role="alert"
            className="animate-rise rounded-xl bg-rose-400/10 px-3.5 py-3 text-sm text-rose-200 ring-1 ring-rose-400/20 ring-inset"
          >
            {general}
          </p>
        )}
      </div>

      <footer className="flex flex-col-reverse gap-2 p-5 sm:flex-row sm:justify-end sm:px-6">
        <button type="button" onClick={onCancel} className={secondaryButton}>
          Cancel
        </button>
        <button type="submit" disabled={busy} className={primaryButton}>
          {busy && <Spinner />}
          {endpoint ? "Save changes" : "Create endpoint"}
        </button>
      </footer>
    </form>
  );
}

function SecretReveal({
  secret,
  onDone,
}: {
  secret: string;
  onDone: () => void;
}) {
  const [copy, setCopy] = useState<"copied" | "blocked" | null>(null);
  const field = useRef<HTMLElement>(null);

  // The clipboard API only exists on secure origins. Elsewhere the secret is
  // selected so it can be copied by hand.
  async function copySecret() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopy("copied");
    } catch {
      if (field.current) getSelection()?.selectAllChildren(field.current);
      setCopy("blocked");
    }
  }

  return (
    <div>
      <DialogHeader id="secret-title" title="Endpoint created" onClose={onDone}>
        Requests to it carry a{" "}
        <code className="font-mono">pombo-signature</code> header signed with
        this secret.
      </DialogHeader>
      <div className="px-5 pt-5 sm:px-6">
        <div className="gradient-border rounded-2xl bg-black/40 p-4 shadow-glow">
          <p className="flex items-start gap-3">
            <Icon name="key" className="mt-0.5 size-4 shrink-0 text-accent" />
            <code
              ref={field}
              className="min-w-0 font-mono text-sm leading-relaxed break-all text-accent-light select-all"
            >
              {secret}
            </code>
          </p>
          <button
            type="button"
            onClick={copySecret}
            className={`${primaryButton} mt-4 w-full`}
          >
            <Icon name={copy === "copied" ? "check" : "copy"} />
            {copy === "copied" ? "Copied" : "Copy secret"}
          </button>
        </div>
        <p role="status" className="mt-2 min-h-5 text-[13px] text-white/50">
          {copy === "blocked" &&
            "This browser blocked the clipboard. The secret is selected, copy it by hand."}
        </p>
        <p className="mt-2 flex gap-2.5 rounded-xl bg-amber-400/[0.08] px-3.5 py-3 text-sm leading-snug text-amber-100 ring-1 ring-amber-400/20 ring-inset">
          <Icon name="alert" className="mt-px size-4 shrink-0 text-amber-300" />
          This is the only time the secret is shown. Store it now: pombo cannot
          display it again.
        </p>
      </div>
      <footer className="flex justify-end p-5 sm:px-6">
        <button
          type="button"
          onClick={onDone}
          className={`${secondaryButton} max-sm:w-full`}
        >
          I have stored it
        </button>
      </footer>
    </div>
  );
}

function DeleteConfirm({
  endpoint,
  onCancel,
  onDeleted,
}: {
  endpoint: Endpoint;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    try {
      await deleteEndpoint(endpoint.id);
      onDeleted();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  }

  return (
    <div>
      <DialogHeader
        id="delete-title"
        title="Delete endpoint?"
        onClose={onCancel}
      >
        This cannot be undone.
      </DialogHeader>
      <div className="space-y-3 px-5 pt-5 sm:px-6">
        <p className="rounded-xl bg-black/40 px-3.5 py-3 font-mono text-[13px] break-all ring-1 ring-white/[0.06] ring-inset">
          <Url url={endpoint.url} />
        </p>
        <p className="flex gap-2.5 rounded-xl bg-rose-400/[0.08] px-3.5 py-3 text-sm leading-snug text-rose-100 ring-1 ring-rose-400/20 ring-inset">
          <Icon name="alert" className="mt-px size-4 shrink-0 text-rose-300" />
          Every delivery to this endpoint is deleted with it, including the
          attempt history. Pending deliveries will never be sent.
        </p>
        {error && (
          <p role="alert" className="animate-rise text-sm text-rose-300">
            {error}
          </p>
        )}
      </div>
      <footer className="flex flex-col-reverse gap-2 p-5 sm:flex-row sm:justify-end sm:px-6">
        <button type="button" onClick={onCancel} className={secondaryButton}>
          Cancel
        </button>
        <button
          type="button"
          onClick={confirm}
          disabled={busy}
          className={dangerButton}
        >
          {busy ? <Spinner /> : <Icon name="trash" />}
          Delete endpoint
        </button>
      </footer>
    </div>
  );
}
