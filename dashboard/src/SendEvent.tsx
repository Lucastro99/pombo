import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  ApiError,
  type Delivery,
  type Event,
  errorMessage,
  sendEvent,
} from "./api.ts";
import { Json } from "./DeliveryPanel.tsx";
import { knownTypes, type Overview } from "./Overview.tsx";
import { ago, useNow } from "./time.ts";
import {
  Field,
  fieldClass,
  Icon,
  inputClass,
  primaryButton,
  ScreenHeading,
  Spinner,
  StatusBadge,
  secondaryButton,
  Url,
} from "./ui.tsx";

const SAMPLE = `{
  "orderId": 1042,
  "amount": 4990,
  "currency": "USD"
}`;

// `expected` is the subscriber count when the event was sent, used to tell
// "not fetched yet" apart from "nothing to deliver".
type Result = {
  event: Event;
  replayed: boolean;
  expected: number;
  sent: number;
};

function parse(text: string) {
  try {
    return { value: JSON.parse(text) as unknown, problem: null };
  } catch (error) {
    return { value: undefined, problem: (error as SyntaxError).message };
  }
}

// crypto.randomUUID only exists on secure origins, and the dashboard may be
// opened over plain http on a private network.
function randomKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `evt_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function SendEvent({
  data,
  onSent,
  onSelect,
}: {
  data: Overview | null;
  onSent: () => void;
  onSelect: (delivery: Delivery) => void;
}) {
  const [type, setType] = useState("");
  const [payload, setPayload] = useState(SAMPLE);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<Result | null>(null);

  const json = parse(payload);
  const subscribers =
    data?.endpoints.filter((endpoint) =>
      endpoint.eventTypes.includes(type.trim()),
    ).length ?? 0;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (json.problem) return;
    setBusy(true);
    setError(null);
    try {
      const sent = await sendEvent(
        { type: type.trim(), payload: json.value },
        key.trim(),
      );
      setResult({ ...sent, expected: subscribers, sent: Date.now() });
      onSent();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  }

  const failure = error instanceof ApiError ? error : null;
  const typeError = failure?.issue("type");
  const payloadError = json.problem ?? failure?.issue("payload");
  const general =
    error && !typeError && !failure?.issue("payload")
      ? errorMessage(error)
      : null;

  return (
    <>
      <ScreenHeading
        eyebrow="Ingest"
        title="Send event"
        body="Post an event the way your services do. pombo fans it out to every endpoint subscribed to its type."
      />

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
        <form
          onSubmit={submit}
          noValidate
          className="glass gradient-border space-y-3 rounded-3xl p-5 shadow-lift sm:p-6"
        >
          <Field
            id="event-type"
            label="Event type"
            error={typeError}
            hint={
              !type.trim()
                ? "Pick a subscribed type below or type your own."
                : subscribers > 0
                  ? `Fans out to ${subscribers} ${subscribers === 1 ? "endpoint" : "endpoints"}.`
                  : "No endpoint subscribes to this type, so it creates no deliveries."
            }
          >
            <input
              id="event-type"
              value={type}
              onChange={(event) => setType(event.target.value)}
              placeholder="order.paid"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(typeError)}
              aria-describedby="event-type-note"
              className={inputClass}
            />
          </Field>
          <div className="-mt-1 flex flex-wrap gap-1.5">
            {knownTypes(data).map((known) => (
              <button
                key={known}
                type="button"
                aria-pressed={type.trim() === known}
                onClick={() => setType(known)}
                className="h-9 rounded-lg px-2.5 font-mono text-xs text-white/60 ring-1 ring-white/10 transition duration-300 ring-inset hover:bg-white/[0.05] hover:text-white aria-pressed:bg-primary/20 aria-pressed:text-accent-light aria-pressed:ring-accent/40"
              >
                {known}
              </button>
            ))}
          </div>

          <div className="pt-3">
            <Field
              id="event-payload"
              label="Payload"
              error={payloadError}
              hint={
                <span className="flex items-center gap-1.5 text-emerald-300/80">
                  <Icon name="check" className="size-3.5" />
                  Valid JSON
                </span>
              }
            >
              <div className="relative">
                <textarea
                  id="event-payload"
                  value={payload}
                  onChange={(event) => setPayload(event.target.value)}
                  rows={8}
                  spellCheck={false}
                  aria-invalid={Boolean(payloadError)}
                  aria-describedby="event-payload-note"
                  className={`${fieldClass} min-h-44 resize-y py-3 pr-20 leading-relaxed`}
                />
                <button
                  type="button"
                  disabled={Boolean(json.problem)}
                  onClick={() =>
                    setPayload(JSON.stringify(json.value, null, 2))
                  }
                  className="absolute top-2 right-2 h-8 rounded-lg bg-white/[0.06] px-2.5 text-xs text-white/70 ring-1 ring-white/10 transition ring-inset hover:text-white disabled:opacity-40"
                >
                  Format
                </button>
              </div>
            </Field>
          </div>

          <Field
            id="event-key"
            label="Idempotency key"
            hint="Optional. Sending the same key twice returns the first event."
          >
            <div className="flex gap-2">
              <input
                id="event-key"
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder="None"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="event-key-note"
                className={`${inputClass} min-w-0`}
              />
              <button
                type="button"
                onClick={() => setKey(randomKey())}
                className={`${secondaryButton} shrink-0`}
              >
                Generate
              </button>
            </div>
          </Field>

          {general && (
            <p
              role="alert"
              className="animate-rise rounded-xl bg-rose-400/10 px-3.5 py-3 text-sm text-rose-200 ring-1 ring-rose-400/20 ring-inset"
            >
              {general}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || Boolean(json.problem)}
            className={`${primaryButton} w-full`}
          >
            {busy ? <Spinner /> : <Icon name="send" />}
            Send event
          </button>
        </form>

        {result ? (
          <Outcome
            key={result.sent}
            result={result}
            data={data}
            onSelect={onSelect}
          />
        ) : (
          <div className="hidden rounded-3xl border border-dashed border-white/10 p-8 text-center text-sm leading-relaxed text-white/40 xl:block">
            The response shows up here, with the deliveries it created as they
            progress.
          </div>
        )}
      </div>
    </>
  );
}

function Outcome({
  result,
  data,
  onSelect,
}: {
  result: Result;
  data: Overview | null;
  onSelect: (delivery: Delivery) => void;
}) {
  const now = useNow();
  const { event, replayed, expected } = result;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    section.current?.scrollIntoView({ block: "nearest" });
  }, []);
  // The event and its deliveries are inserted in one transaction, and
  // Postgres's now() is fixed per transaction, so they share a timestamp.
  const deliveries =
    data?.recent.filter(
      (delivery) =>
        delivery.eventType === event.type &&
        delivery.createdAt === event.createdAt,
    ) ?? [];

  return (
    <section
      aria-live="polite"
      ref={section}
      className={`animate-rise rounded-3xl p-5 ring-1 ring-inset sm:p-6 ${replayed ? "bg-amber-400/[0.06] ring-amber-400/20" : "bg-emerald-400/[0.06] shadow-[0_0_60px_rgba(16,185,129,0.08)] ring-emerald-400/20"}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">
            {replayed ? "Replayed, nothing new created" : "Event accepted"}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-white/60">
            {replayed
              ? "This idempotency key was used before, so pombo returned the original event and queued nothing new."
              : "Stored together with one delivery per subscribed endpoint."}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-md px-2 py-1 font-mono text-xs ring-1 ring-inset ${replayed ? "bg-amber-400/10 text-amber-200 ring-amber-400/25" : "bg-emerald-400/10 text-emerald-200 ring-emerald-400/25"}`}
        >
          {replayed ? "200 OK" : "201 Created"}
        </span>
      </div>

      <dl className="mt-5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-y-2 text-sm">
        <dt className="text-white/45">Event</dt>
        <dd className="truncate font-mono text-[13px]">{event.type}</dd>
        <dt className="text-white/45">Id</dt>
        <dd className="truncate font-mono text-[13px] text-white/70">
          {event.id}
        </dd>
        <dt className="text-white/45">Created</dt>
        <dd className="text-white/70">{ago(event.createdAt, now)}</dd>
      </dl>

      <h3 className="mt-6 mb-2 text-[11px] font-medium tracking-[0.15em] text-white/50 uppercase">
        {replayed ? "Deliveries of the original event" : "Deliveries"}
      </h3>
      {deliveries.length > 0 ? (
        <ul className="space-y-2">
          {deliveries.map((delivery) => (
            <li key={delivery.id} className="animate-rise">
              <button
                type="button"
                onClick={() => onSelect(delivery)}
                className="flex min-h-14 w-full items-center gap-3 rounded-2xl bg-black/30 px-3.5 py-2.5 text-left ring-1 ring-white/[0.06] transition duration-300 ring-inset hover:bg-black/50 hover:ring-accent/30"
              >
                <span key={delivery.status} className="animate-pop">
                  <StatusBadge
                    status={delivery.status}
                    attempts={delivery.attempts}
                  />
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs">
                  <Url url={delivery.url} bare />
                </span>
                <Icon name="arrow" className="size-4 shrink-0 text-white/40" />
              </button>
            </li>
          ))}
        </ul>
      ) : !replayed && expected > 0 ? (
        <p className="flex items-center gap-2.5 text-sm text-white/55">
          <Spinner />
          Waiting for{" "}
          {expected === 1 ? "its delivery" : `its ${expected} deliveries`} to
          appear.
        </p>
      ) : (
        <p className="text-sm leading-relaxed text-white/55">
          {replayed
            ? "None of the latest 50 deliveries belong to the original event."
            : "No endpoint subscribes to this type, so nothing was queued."}
        </p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <a href="#/deliveries" className={secondaryButton}>
          Open Deliveries
          <Icon name="arrow" />
        </a>
      </div>

      <details className="group mt-5">
        <summary className="cursor-pointer text-sm text-white/55 transition-colors hover:text-white">
          Stored payload
        </summary>
        <pre className="mt-3 max-h-64 overflow-auto rounded-xl bg-black/40 p-4 font-mono text-[13px] leading-relaxed text-white/55 ring-1 ring-white/[0.06] ring-inset">
          <Json value={event.payload} />
        </pre>
      </details>
    </section>
  );
}
