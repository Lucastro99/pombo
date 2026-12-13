import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  type Attempt,
  type Delivery,
  type DeliveryDetail,
  errorMessage,
  getDelivery,
  retryDelivery,
} from "./api.ts";
import { ago, formatDate, nextAttempt, useNow } from "./time.ts";
import { Icon, Spinner, StatusBadge, Url } from "./ui.tsx";
import { usePolling } from "./usePolling.ts";

const REFRESH_MS = 3000;

type Replay = { id: string; state: "busy" | "done" | "failed"; error?: string };

export function DeliveryPanel({
  delivery,
  onClose,
  onChange,
}: {
  delivery: Delivery | null;
  onClose: () => void;
  onChange: () => void;
}) {
  const open = delivery !== null;
  const id = delivery?.id ?? null;

  // The last delivery stays rendered while the panel slides out.
  const [shown, setShown] = useState(delivery);
  if (delivery && delivery !== shown) setShown(delivery);

  const [detail, setDetail] = useState<DeliveryDetail | null>(null);
  const [failure, setFailure] = useState<{
    id: string;
    error: ApiError | null;
  }>();
  const [replay, setReplay] = useState<Replay | null>(null);
  const now = useNow();
  const heading = useRef<HTMLHeadingElement>(null);

  const refresh = usePolling(id, REFRESH_MS, async (id, signal) => {
    try {
      const next = await getDelivery(id, signal);
      signal.throwIfAborted();
      setDetail(next);
      setFailure(undefined);
    } catch (cause) {
      if (signal.aborted) return;
      setFailure({ id, error: cause instanceof ApiError ? cause : null });
    }
  });

  useEffect(() => {
    if (id) heading.current?.focus();
  }, [id]);

  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (replay?.state !== "done") return;
    const timer = setTimeout(() => setReplay(null), 3000);
    return () => clearTimeout(timer);
  }, [replay]);

  async function replayDelivery(id: string) {
    setReplay({ id, state: "busy" });
    try {
      await retryDelivery(id);
      setReplay({ id, state: "done" });
    } catch (cause) {
      setReplay({ id, state: "failed", error: errorMessage(cause) });
    }
    refresh();
    onChange();
  }

  // Until the detail arrives, the row from the list fills in everything but
  // the attempt records, so the panel never opens empty.
  const loaded = detail && detail.id === shown?.id ? detail : null;
  const view = loaded ?? shown;
  const failed = failure?.id === shown?.id ? failure : undefined;
  const attempts = loaded?.attempts ?? null;
  const attemptCount = attempts?.length ?? shown?.attempts ?? 0;
  const replayState = replay && replay.id === shown?.id ? replay : null;

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`fixed inset-0 z-40 bg-ink/50 transition-opacity duration-400 lg:hidden ${open ? "opacity-100" : "pointer-events-none opacity-0"}`}
      />
      {/* Visibility only transitions on the way out: delayed on close so the
          slide stays visible, but instant on open so the heading can take focus. */}
      <aside
        role="dialog"
        aria-labelledby="panel-title"
        inert={!open}
        className={`fixed inset-0 z-50 flex flex-col bg-surface shadow-[-40px_0_100px_rgba(0,0,0,0.55)] duration-400 ease-out-expo lg:top-16 lg:left-auto lg:w-(--rail) lg:border-l lg:border-white/[0.07] lg:bg-surface/90 lg:backdrop-blur-2xl ${open ? "transition-[translate]" : "invisible translate-x-full transition-[translate,visibility]"}`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-radial-[ellipse_at_top] from-primary/20 to-transparent to-70%"
        />
        {view && (
          <>
            <header className="relative px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-5 sm:px-6 lg:pt-5">
              <div className="flex items-center justify-between lg:justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close details"
                  className="-ml-2 flex h-11 items-center gap-1 rounded-full pr-3 pl-1.5 text-[15px] text-accent-light transition-colors duration-300 hover:bg-white/[0.06] lg:-mr-2 lg:w-11 lg:justify-center lg:p-0 lg:text-white/60 lg:hover:text-white"
                >
                  <Icon name="back" className="size-5 lg:hidden" />
                  <span className="lg:hidden">Back</span>
                  <Icon name="close" className="hidden size-5 lg:block" />
                </button>
              </div>
              <div key={view.id} className="animate-rise">
                <span key={view.status} className="inline-flex animate-pop">
                  <StatusBadge status={view.status} attempts={attemptCount} />
                </span>
                <h2
                  id="panel-title"
                  ref={heading}
                  tabIndex={-1}
                  className="mt-3 truncate font-mono text-xl font-medium tracking-tight outline-none"
                >
                  {view.eventType}
                </h2>
                <p className="mt-1.5 font-mono text-[13px] break-all">
                  <Url url={view.url} />
                </p>
              </div>
            </header>

            <div
              key={view.id}
              className="relative flex-1 animate-rise space-y-7 overflow-y-auto overscroll-contain px-4 pb-8 sm:px-6"
            >
              <Outcome view={view} attempts={attempts} now={now} />

              <dl className="grid grid-cols-2 gap-2 text-sm">
                <Fact label="Created">
                  <time
                    dateTime={view.createdAt}
                    title={formatDate(view.createdAt)}
                  >
                    {ago(view.createdAt, now)}
                  </time>
                </Fact>
                <Fact label="Attempts">{attemptCount}</Fact>
                <Fact label="Delivery id" wide>
                  <span className="font-mono text-xs break-all text-white/70">
                    {view.id}
                  </span>
                </Fact>
              </dl>

              <Section title="Payload">
                <Code>
                  <Json value={view.payload} />
                </Code>
              </Section>

              <Section title="Attempts">
                {failed?.error?.status === 404 ? (
                  <Note tone="error">
                    This delivery no longer exists. Its endpoint may have been
                    deleted.
                  </Note>
                ) : attempts ? (
                  <Timeline attempts={attempts} now={now} />
                ) : failed ? (
                  <Note tone="error">
                    Could not load the attempts.{" "}
                    {failed.error?.message ?? "Something went wrong."} Retrying
                    in a few seconds.
                  </Note>
                ) : (
                  <div className="space-y-3">
                    <div className="skeleton h-24 rounded-2xl" />
                    <div className="skeleton h-24 rounded-2xl opacity-60" />
                  </div>
                )}
              </Section>
            </div>

            <footer className="relative flex flex-col gap-3 border-t border-white/[0.06] bg-ink/60 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:flex-row sm:items-center sm:px-6">
              <p
                role="status"
                className={`flex min-h-5 flex-1 items-center gap-2 text-[13px] ${replayState?.state === "failed" ? "text-rose-300" : "text-white/55"}`}
              >
                {replayState?.state === "failed"
                  ? `Replay failed. ${replayState.error}`
                  : replayState?.state === "done"
                    ? "Queued. The worker picks it up within a second or two."
                    : view.status === "pending"
                      ? "Skip the remaining wait."
                      : "Send the same event to this endpoint again."}
              </p>
              <button
                type="button"
                onClick={() => replayDelivery(view.id)}
                disabled={replayState?.state === "busy"}
                className={`flex h-12 shrink-0 items-center justify-center gap-2 rounded-full px-6 text-sm font-medium text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition duration-500 ease-out-expo disabled:cursor-wait sm:h-11 ${replayState?.state === "done" ? "bg-emerald-500 shadow-[0_0_40px_rgba(16,185,129,0.35)]" : "bg-primary hover:bg-[#8b4cf6] hover:shadow-glow"}`}
              >
                {replayState?.state === "busy" ? (
                  <Spinner />
                ) : (
                  <Icon
                    name={replayState?.state === "done" ? "check" : "replay"}
                    className={`size-4 ${replayState?.state === "done" ? "animate-pop" : ""}`}
                  />
                )}
                {replayState?.state === "done"
                  ? "Queued"
                  : view.status === "pending"
                    ? "Retry now"
                    : "Replay"}
              </button>
            </footer>
          </>
        )}
      </aside>
    </>
  );
}

/** The one-line story of a delivery, told in its status color. */
function Outcome({
  view,
  attempts,
  now,
}: {
  view: Delivery | DeliveryDetail;
  attempts: Attempt[] | null;
  now: number;
}) {
  if (view.status === "pending") {
    return (
      <Countdown
        from={attempts?.at(-1)?.createdAt ?? view.createdAt}
        to={view.nextAttemptAt}
        first={!attempts?.length}
        now={now}
      />
    );
  }
  const last = attempts?.at(-1);
  const ok = view.status === "succeeded";
  return (
    <section
      className={`rounded-2xl p-5 ring-1 ring-inset ${ok ? "bg-emerald-400/[0.06] ring-emerald-400/15" : "bg-rose-400/[0.06] ring-rose-400/15"}`}
    >
      <h3
        className={`text-[11px] font-medium tracking-[0.15em] uppercase ${ok ? "text-emerald-200/90" : "text-rose-200/90"}`}
      >
        {ok ? "Delivered" : "Out of attempts"}
      </h3>
      <p
        className={`mt-2 text-2xl font-semibold tracking-tight ${ok ? "text-emerald-50" : "text-rose-50"}`}
      >
        {!last
          ? ok
            ? "Accepted by the endpoint"
            : "Gave up"
          : last.responseStatus === null
            ? "No response"
            : `HTTP ${last.responseStatus}`}
        {last && (
          <span className="ml-2 font-mono text-base font-normal text-white/50">
            {last.durationMs} ms
          </span>
        )}
      </p>
      <p className="mt-1.5 text-sm text-white/55">
        {last
          ? ok
            ? `On attempt ${last.attemptNumber}, ${ago(last.createdAt, now)}.`
            : `After ${last.attemptNumber} attempts. Replay it once the endpoint is fixed.`
          : "Loading the attempts."}
      </p>
      {!ok && last?.error && (
        <p className="mt-3 font-mono text-xs leading-relaxed break-words text-rose-200/80">
          {last.error}
        </p>
      )}
    </section>
  );
}

function Countdown({
  from,
  to,
  first,
  now,
}: {
  from: string;
  to: string;
  first: boolean;
  now: number;
}) {
  const start = Date.parse(from);
  const total = Date.parse(to) - start;
  const progress = total > 0 ? Math.min(1, (now - start) / total) : 1;
  return (
    <section className="rounded-2xl bg-amber-400/[0.06] p-5 ring-1 ring-amber-400/15 ring-inset">
      <h3 className="text-[11px] font-medium tracking-[0.15em] text-amber-200/90 uppercase">
        {first ? "First attempt" : "Next attempt"}
      </h3>
      <p className="mt-2 font-mono text-3xl font-medium text-amber-50 tabular-nums">
        {nextAttempt(to, now)}
      </p>
      <div
        aria-hidden="true"
        className="mt-4 h-1 overflow-hidden rounded-full bg-white/[0.06]"
      >
        <div
          className="h-full rounded-full bg-linear-to-r from-amber-500 to-amber-300 shadow-[0_0_12px_rgba(251,191,36,0.6)] transition-[width] duration-1000 ease-linear"
          style={{ width: `${Math.max(0, progress) * 100}%` }}
        />
      </div>
      <p className="mt-2.5 text-xs text-white/55">
        Scheduled for <time dateTime={to}>{formatDate(to)}</time>
      </p>
    </section>
  );
}

function Fact({
  label,
  wide = false,
  children,
}: {
  label: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`rounded-xl bg-white/[0.025] px-3.5 py-3 ring-1 ring-white/[0.06] ring-inset ${wide ? "col-span-2" : ""}`}
    >
      <dt className="text-xs text-white/45">{label}</dt>
      <dd className="mt-1 text-white/90 tabular-nums">{children}</dd>
    </div>
  );
}

function Timeline({ attempts, now }: { attempts: Attempt[]; now: number }) {
  if (attempts.length === 0) {
    return <Note tone="quiet">No attempts yet.</Note>;
  }
  return (
    <ol className="relative space-y-3 before:absolute before:top-5 before:bottom-5 before:left-[5px] before:w-px before:bg-linear-to-b before:from-white/15 before:to-white/5">
      {attempts.toReversed().map((attempt) => {
        const ok =
          attempt.responseStatus !== null &&
          attempt.responseStatus >= 200 &&
          attempt.responseStatus < 300;
        return (
          <li key={attempt.id} className="relative animate-rise pl-7">
            <span
              aria-hidden="true"
              className={`absolute top-[1.15rem] left-0 size-[11px] rounded-full ring-4 ring-surface ${ok ? "bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.7)]" : "bg-rose-400 shadow-[0_0_10px_rgba(251,113,133,0.6)]"}`}
            />
            <div className="rounded-2xl bg-white/[0.02] p-4 ring-1 ring-white/[0.06] ring-inset">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="text-sm font-medium">
                  Attempt {attempt.attemptNumber}
                </span>
                <span
                  className={`rounded-md px-1.5 py-0.5 font-mono text-xs ring-1 ring-inset ${ok ? "bg-emerald-400/10 text-emerald-200 ring-emerald-400/20" : "bg-rose-400/10 text-rose-200 ring-rose-400/20"}`}
                >
                  {attempt.responseStatus === null
                    ? "No response"
                    : `HTTP ${attempt.responseStatus}`}
                </span>
                <span className="font-mono text-xs text-white/55">
                  {attempt.durationMs} ms
                </span>
                <time
                  dateTime={attempt.createdAt}
                  title={formatDate(attempt.createdAt)}
                  className="ml-auto text-xs text-white/55"
                >
                  {ago(attempt.createdAt, now)}
                </time>
              </div>
              {attempt.error && (
                <p className="mt-3 font-mono text-xs leading-relaxed break-words text-rose-200/90">
                  {attempt.error}
                </p>
              )}
              {attempt.responseBody && (
                <div className="mt-3">
                  <Code compact>
                    <Body text={attempt.responseBody} />
                  </Code>
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-3 text-[11px] font-medium tracking-[0.15em] text-white/50 uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Note({
  tone,
  children,
}: {
  tone: "error" | "quiet";
  children: ReactNode;
}) {
  return (
    <p
      className={`rounded-xl px-4 py-3 text-sm ring-1 ring-inset ${tone === "error" ? "bg-rose-400/10 text-rose-200 ring-rose-400/20" : "bg-white/[0.02] text-white/60 ring-white/[0.06]"}`}
    >
      {children}
    </p>
  );
}

function Code({
  compact = false,
  children,
}: {
  compact?: boolean;
  children: ReactNode;
}) {
  return (
    <pre
      className={`overflow-auto rounded-xl bg-black/40 font-mono leading-relaxed text-white/55 ring-1 ring-white/[0.06] ring-inset ${compact ? "max-h-48 px-3.5 py-3 text-xs" : "max-h-96 p-4 text-[13px]"}`}
    >
      {children}
    </pre>
  );
}

/** Shows a response body as highlighted JSON when it parses as JSON. */
function Body({ text }: { text: string }) {
  try {
    // Short bodies stay on one line, as the endpoint sent them.
    return <Json value={JSON.parse(text)} indent={text.length > 80 ? 2 : 0} />;
  } catch {
    return <span className="text-white/80">{text}</span>;
  }
}

// Strings (with an optional colon, which makes them keys) and literals.
const TOKEN =
  /("(?:[^"\\]|\\.)*")(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

export function Json({
  value,
  indent = 2,
}: {
  value: unknown;
  indent?: number;
}) {
  const text = JSON.stringify(value, null, indent);
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const [token, string, colon] = match;
    const color = colon
      ? "text-accent-light"
      : string
        ? "text-white/85"
        : "text-sky-300";
    parts.push(
      text.slice(last, match.index),
      <span key={match.index} className={color}>
        {string ?? token}
      </span>,
      colon,
    );
    last = match.index + token.length;
  }
  parts.push(text.slice(last));
  return parts;
}
