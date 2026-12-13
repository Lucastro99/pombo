import {
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type Delivery,
  errorMessage,
  listDeliveries,
  PAGE_SIZE,
  type Status,
} from "./api.ts";
import { type Overview, Stats } from "./Overview.tsx";
import { ago, formatDate, nextAttempt, useNow } from "./time.ts";
import {
  dots,
  Icon,
  Message,
  ScreenHeading,
  Spinner,
  StatusBadge,
  secondaryButton,
  statusLabel,
  Url,
} from "./ui.tsx";
import { usePolling } from "./usePolling.ts";

type Filter = Status | "all";

const REFRESH_MS = 5000;

const filters: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "succeeded", label: "Succeeded" },
  { value: "dead", label: "Dead" },
];

const empty = {
  all: {
    title: "No deliveries yet",
    body: "A delivery appears here as soon as an event matches a subscribed endpoint.",
  },
  pending: {
    title: "Nothing in the queue",
    body: "Every delivery has either succeeded or run out of attempts.",
  },
  succeeded: {
    title: "No successful deliveries yet",
    body: "Deliveries show up here once an endpoint answers with a 2xx status.",
  },
  dead: {
    title: "No dead deliveries",
    body: "Nothing has run out of attempts. Deliveries land here only after every retry fails.",
  },
};

const glyphs = {
  pending: {
    icon: "clock",
    tone: "bg-amber-400/10 text-amber-300 ring-amber-400/20",
  },
  succeeded: {
    icon: "check",
    tone: "bg-emerald-400/10 text-emerald-300 ring-emerald-400/20",
  },
  dead: {
    icon: "close",
    tone: "bg-rose-400/10 text-rose-300 ring-rose-400/20",
  },
} as const;

// Shared by the header row and every delivery row, so the columns line up. On
// phones a row is two lines: event and time, then endpoint and attempts.
const columns =
  "grid grid-cols-[2.25rem_minmax(0,1fr)_auto] gap-x-3 md:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1.25fr)_4.5rem_7rem] md:items-center md:gap-x-6";

export function Deliveries({
  overview,
  revision,
  selectedId,
  onSelect,
}: {
  overview: Overview | null;
  revision: number;
  selectedId: string | null;
  onSelect: (delivery: Delivery) => void;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const pages = useRef(1);

  const refresh = usePolling(filter, REFRESH_MS, async (filter, signal) => {
    try {
      // Every loaded page is fetched again, so older rows stay current and
      // rows that changed status leave a filtered view.
      const loaded: Delivery[] = [];
      let more = true;
      for (let page = 0; page < pages.current && more; page++) {
        const status = filter === "all" ? undefined : filter;
        const batch = await listDeliveries(status, loaded.at(-1)?.id, signal);
        loaded.push(...batch);
        more = batch.length === PAGE_SIZE;
      }
      signal.throwIfAborted();
      setRows(loaded);
      setHasMore(more);
      setError(null);
    } catch (cause) {
      if (signal.aborted) return;
      setError(errorMessage(cause));
    }
    setLoadingMore(false);
  });

  // A replay from the detail panel shows up in the list right away.
  useEffect(() => {
    if (revision > 0) refresh();
  }, [revision, refresh]);

  function changeFilter(next: Filter) {
    if (next === filter) return;
    pages.current = 1;
    setFilter(next);
    setRows(null);
    setHasMore(false);
    setError(null);
  }

  function loadMore() {
    pages.current += 1;
    setLoadingMore(true);
    refresh();
  }

  return (
    <>
      <ScreenHeading
        eyebrow="Outbound webhooks"
        title="Deliveries"
        body="Every webhook pombo is sending or has sent, with each attempt it made along the way."
      />
      <Stats recent={overview?.recent} />
      <section
        aria-label="Deliveries"
        aria-busy={rows === null && error === null}
        className="glass overflow-hidden rounded-3xl shadow-lift"
      >
        <div className="flex flex-col gap-3 border-b border-white/[0.06] p-3 sm:flex-row sm:items-center sm:justify-between sm:p-4 sm:pl-5">
          <Filters value={filter} onChange={changeFilter} />
          <p className="hidden text-xs text-white/45 tabular-nums sm:block">
            {rows?.length
              ? `${rows.length} loaded, newest first`
              : "Newest first"}
          </p>
        </div>

        {/* Column titles only make sense above rows or their skeletons. */}
        <div
          aria-hidden="true"
          hidden={rows ? rows.length === 0 : error !== null}
          className={`hidden border-b border-white/[0.06] px-5 py-2.5 text-[11px] font-medium tracking-[0.15em] text-white/40 uppercase md:grid ${columns}`}
        >
          <span>Status</span>
          <span>Event</span>
          <span>Endpoint</span>
          <span className="text-right">Attempts</span>
          <span className="text-right">Created</span>
        </div>

        {rows === null ? (
          error ? (
            <Message
              tone="error"
              title="Could not load deliveries"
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
            <ol>
              {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                <SkeletonRow key={n} />
              ))}
            </ol>
          )
        ) : rows.length === 0 ? (
          <Message
            tone="empty"
            {...empty[filter]}
            action={
              filter !== "all" && (
                <button
                  type="button"
                  onClick={() => changeFilter("all")}
                  className={secondaryButton}
                >
                  Show all deliveries
                </button>
              )
            }
          />
        ) : (
          <>
            <Rows rows={rows} selectedId={selectedId} onSelect={onSelect} />
            {loadingMore && (
              <ol aria-hidden="true" className="border-t border-white/[0.04]">
                <SkeletonRow />
                <SkeletonRow />
              </ol>
            )}
            <footer className="flex flex-col items-center gap-3 border-t border-white/[0.06] px-5 py-6 text-center text-xs text-white/45 tabular-nums">
              {error ? (
                <>
                  <p role="alert" className="text-rose-300">
                    Could not refresh. {error}
                  </p>
                  <button
                    type="button"
                    onClick={refresh}
                    className={secondaryButton}
                  >
                    Try again
                  </button>
                </>
              ) : hasMore ? (
                <>
                  <button
                    type="button"
                    onClick={loadMore}
                    disabled={loadingMore}
                    className={secondaryButton}
                  >
                    {loadingMore && <Spinner />}
                    {loadingMore
                      ? "Loading older deliveries"
                      : `Load ${PAGE_SIZE} older`}
                  </button>
                  {rows.length} loaded so far
                </>
              ) : (
                <p className="flex w-full items-center gap-3">
                  <span className="h-px flex-1 bg-linear-to-r from-transparent to-white/10" />
                  End of history, all {rows.length} loaded
                  <span className="h-px flex-1 bg-linear-to-l from-transparent to-white/10" />
                </p>
              )}
            </footer>
          </>
        )}
      </section>
    </>
  );
}

/** A segmented control whose highlight slides to the chosen segment. */
function Filters({
  value,
  onChange,
}: {
  value: Filter;
  onChange: (filter: Filter) => void;
}) {
  const index = filters.findIndex((filter) => filter.value === value);
  return (
    <fieldset className="relative grid grid-cols-4 rounded-full bg-black/30 p-1 ring-1 ring-white/[0.06] ring-inset sm:w-[25rem]">
      <legend className="sr-only">Filter by status</legend>
      <span
        aria-hidden="true"
        className="absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/4)] rounded-full bg-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_0_28px_rgba(124,58,237,0.3)] ring-1 ring-white/10 transition-[translate] duration-400 ease-out-expo ring-inset"
        style={{ translate: `${index * 100}% 0` }}
      />
      {filters.map((filter) => (
        <button
          key={filter.value}
          type="button"
          aria-pressed={filter.value === value}
          onClick={() => onChange(filter.value)}
          className="relative flex h-11 items-center justify-center gap-1.5 rounded-full text-[13px] font-medium text-white/55 transition-colors duration-300 hover:text-white aria-pressed:text-white sm:h-9"
        >
          {filter.value !== "all" && (
            <span
              className={`hidden size-1.5 rounded-full sm:block ${dots[filter.value]}`}
            />
          )}
          {filter.label}
        </button>
      ))}
    </fieldset>
  );
}

function Rows({
  rows,
  selectedId,
  onSelect,
}: {
  rows: Delivery[];
  selectedId: string | null;
  onSelect: (delivery: Delivery) => void;
}) {
  const now = useNow();
  const list = useRef<HTMLOListElement>(null);

  // Rows mounted after the first render arrived through polling and get a
  // brief highlight. A row decides this once, so it never replays.
  const settled = useRef(false);
  useEffect(() => {
    settled.current = true;
  }, []);

  // Polling inserts new rows above the one being read. Safari has no native
  // scroll anchoring (and it is turned off elsewhere to avoid correcting
  // twice), so the first visible row is pinned by hand. At the top of the
  // list nothing is pinned, so new rows come into view.
  const anchor = useRef<{ id: string; top: number } | null>(null);
  useEffect(() => {
    function remember() {
      const items = list.current?.querySelectorAll<HTMLElement>("[data-id]");
      const first = [...(items ?? [])].find(
        (item) => item.getBoundingClientRect().bottom > 64,
      );
      anchor.current =
        first && first !== items?.[0]
          ? {
              id: first.dataset.id ?? "",
              top: first.getBoundingClientRect().top,
            }
          : null;
    }
    addEventListener("scroll", remember, { passive: true });
    return () => removeEventListener("scroll", remember);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-pins after every change to the rows.
  useLayoutEffect(() => {
    const saved = anchor.current;
    const row = saved && document.querySelector(`[data-id="${saved.id}"]`);
    if (saved && row) scrollBy(0, row.getBoundingClientRect().top - saved.top);
  }, [rows]);

  // Arrow keys move between rows, so the list does not take 50 tab stops to cross.
  function moveFocus(event: KeyboardEvent<HTMLOListElement>) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[index + step]?.focus();
    event.preventDefault();
  }

  return (
    <ol
      ref={list}
      onKeyDown={moveFocus}
      className="divide-y divide-white/[0.04]"
    >
      {rows.map((delivery, index) => (
        <Row
          key={delivery.id}
          delivery={delivery}
          now={now}
          arrived={settled.current}
          delay={Math.min(index, 12) * 25}
          selected={delivery.id === selectedId}
          onSelect={onSelect}
        />
      ))}
    </ol>
  );
}

function Row({
  delivery,
  now,
  arrived,
  delay,
  selected,
  onSelect,
}: {
  delivery: Delivery;
  now: number;
  arrived: boolean;
  delay: number;
  selected: boolean;
  onSelect: (delivery: Delivery) => void;
}) {
  const [isNew] = useState(arrived);
  const { status, attempts, createdAt } = delivery;
  // A status that changes between polls remounts the status mark, keyed by
  // status, so its pop animation plays again.
  const [seen, setSeen] = useState({ status, changed: false });
  if (seen.status !== status) setSeen({ status, changed: true });
  const next =
    status === "pending" ? nextAttempt(delivery.nextAttemptAt, now) : null;

  return (
    <li
      className={isNew ? "animate-arrive" : "animate-rise"}
      style={isNew ? undefined : { animationDelay: `${delay}ms` }}
    >
      <button
        type="button"
        data-id={delivery.id}
        aria-current={selected || undefined}
        onClick={() => onSelect(delivery)}
        className={`relative w-full gap-y-1 px-4 py-3.5 text-left transition-colors duration-300 -outline-offset-2 hover:bg-white/[0.03] sm:px-5 md:h-14 md:py-0 ${columns} ${selected ? "bg-primary/[0.1] hover:bg-primary/[0.13]" : ""}`}
      >
        <span
          aria-hidden="true"
          className={`absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-accent shadow-[0_0_12px_rgba(167,139,250,0.8)] transition duration-300 ease-out-expo ${selected ? "opacity-100" : "scale-y-0 opacity-0"}`}
        />
        <span
          key={status}
          className={`row-span-2 self-center md:row-span-1 ${seen.changed ? "animate-pop" : ""}`}
        >
          <span
            className={`grid size-9 place-items-center rounded-xl ring-1 ring-inset md:hidden ${glyphs[status].tone}`}
          >
            <Icon name={glyphs[status].icon} />
            <span className="sr-only">{statusLabel(status, attempts)}</span>
          </span>
          <span className="hidden md:inline-flex">
            <StatusBadge status={status} attempts={attempts} />
          </span>
        </span>
        <span className="truncate font-mono text-[13px] text-white md:text-sm">
          {delivery.eventType}
        </span>
        <span className="text-right text-xs text-white/50 md:order-last md:text-sm md:text-white/70">
          <time dateTime={createdAt} title={formatDate(createdAt)}>
            {ago(createdAt, now)}
          </time>
          {next && (
            <span className="mt-0.5 hidden items-center justify-end gap-1 font-mono text-xs text-amber-200 md:flex">
              <Icon name="clock" className="size-3.5" />
              <span className="sr-only">, next attempt</span>
              {next}
            </span>
          )}
        </span>
        <span className="truncate font-mono text-xs md:text-[13px]">
          <Url url={delivery.url} bare />
        </span>
        <span className="text-right font-mono text-xs text-white/50 tabular-nums md:text-sm md:text-white/75">
          {next && <span className="text-amber-200 md:hidden">{next}</span>}
          <span className={next ? "hidden md:inline" : undefined}>
            {attempts}
            <span className="md:sr-only">
              {attempts === 1 ? " attempt" : " attempts"}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

function SkeletonRow() {
  return (
    <li
      className={`gap-y-2 border-b border-white/[0.04] px-4 py-3.5 last:border-0 sm:px-5 md:h-14 md:py-0 ${columns}`}
    >
      <span className="skeleton row-span-2 size-9 rounded-xl md:row-span-1 md:h-6 md:w-24 md:rounded-full" />
      <span className="skeleton h-3.5 w-32 self-center" />
      <span className="skeleton h-3 w-12 self-center justify-self-end md:order-last md:w-16" />
      <span className="skeleton h-3 w-44 self-center md:w-3/4" />
      <span className="skeleton h-3 w-14 self-center justify-self-end md:w-6" />
    </li>
  );
}
