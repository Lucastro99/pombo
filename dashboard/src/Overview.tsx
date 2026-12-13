import { useState } from "react";
import {
  type Delivery,
  type Endpoint,
  errorMessage,
  listDeliveries,
  listEndpoints,
  type Status,
} from "./api.ts";
import { dots, statusLabel } from "./ui.tsx";
import { usePolling } from "./usePolling.ts";

export type Overview = { recent: Delivery[]; endpoints: Endpoint[] };

/**
 * The newest page of deliveries in every status, plus the endpoints. It is
 * polled apart from the list, so the summary does not change with the filter.
 */
export function useOverview(intervalMs: number) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = usePolling("overview", intervalMs, async (_, signal) => {
    try {
      const [recent, endpoints] = await Promise.all([
        listDeliveries(undefined, undefined, signal),
        listEndpoints(signal),
      ]);
      signal.throwIfAborted();
      setData({ recent, endpoints });
      setError(null);
    } catch (cause) {
      if (!signal.aborted) setError(errorMessage(cause));
    }
  });
  return { data, error, refresh };
}

export function Stats({ recent }: { recent: Delivery[] | undefined }) {
  if (!recent) {
    return <div className="skeleton h-56 rounded-3xl md:h-44" />;
  }

  const count = (status: Status) =>
    recent.filter((delivery) => delivery.status === status).length;
  const succeeded = count("succeeded");
  const dead = count("dead");
  const pending = recent.filter((delivery) => delivery.status === "pending");
  const retrying = pending.filter((delivery) => delivery.attempts > 0).length;
  const finished = succeeded + dead;

  return (
    <section
      aria-labelledby="stats-title"
      className="glass gradient-border grid animate-rise gap-6 rounded-3xl p-5 shadow-lift sm:p-6 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] md:gap-8"
    >
      <div className="min-w-0">
        <div className="flex items-baseline justify-between gap-3">
          <h2
            id="stats-title"
            className="text-[11px] font-medium tracking-[0.2em] text-accent uppercase"
          >
            Success rate
          </h2>
          <p className="text-xs text-white/45">
            Last {recent.length}{" "}
            {recent.length === 1 ? "delivery" : "deliveries"}
          </p>
        </div>
        <p className="mt-2 flex items-baseline gap-3">
          <span className="text-gradient text-5xl font-semibold tracking-[-0.04em] tabular-nums sm:text-6xl">
            {finished ? `${Math.round((succeeded / finished) * 100)}%` : "None"}
          </span>
          <span className="text-sm text-white/50">
            {finished
              ? `${succeeded} of ${finished} finished`
              : "nothing finished yet"}
          </span>
        </p>
        <Activity recent={recent} />
      </div>

      <dl className="grid grid-cols-3 gap-2 md:grid-cols-1 md:gap-2.5">
        <Tile
          status="succeeded"
          label="Delivered"
          value={succeeded}
          note="got a 2xx"
        />
        <Tile
          status="pending"
          label="In flight"
          value={pending.length}
          note={retrying ? `${retrying} retrying` : "none retrying"}
        />
        <Tile status="dead" label="Dead" value={dead} note="gave up" />
      </dl>
    </section>
  );
}

function Tile({
  status,
  label,
  value,
  note,
}: {
  status: Status;
  label: string;
  value: number;
  note: string;
}) {
  return (
    <div className="rounded-2xl bg-white/[0.025] p-3.5 ring-1 ring-white/[0.06] ring-inset md:flex md:items-center md:gap-4 md:px-4 md:py-3">
      <dt className="flex items-center gap-2 text-xs text-white/60 md:w-24">
        <span className={`size-1.5 rounded-full ${dots[status]}`} />
        {label}
      </dt>
      <dd className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums md:mt-0">
        {value}
      </dd>
      <dd className="mt-0.5 truncate text-[11px] text-white/45 md:mt-0 md:ml-auto md:text-xs">
        {note}
      </dd>
    </div>
  );
}

/** One bar per delivery, oldest on the left. Taller bars took more attempts. */
function Activity({ recent }: { recent: Delivery[] }) {
  const most = Math.max(1, ...recent.map((delivery) => delivery.attempts));
  return (
    <div
      aria-hidden="true"
      className="mt-5 flex h-12 items-end gap-[3px] border-b border-white/10 sm:h-14"
    >
      {recent.toReversed().map((delivery, index) => (
        <span
          key={delivery.id}
          title={`${delivery.eventType}, ${statusLabel(delivery.status, delivery.attempts)}, ${delivery.attempts} attempts`}
          className={`max-w-5 min-w-0 flex-1 origin-bottom animate-grow rounded-t-[3px] opacity-80 transition-[height,background-color] duration-500 hover:opacity-100 ${dots[delivery.status]}`}
          style={{
            height: `${20 + (80 * delivery.attempts) / most}%`,
            animationDelay: `${index * 6}ms`,
          }}
        />
      ))}
    </div>
  );
}

/** Event types worth suggesting: every type an endpoint subscribes to. */
export const knownTypes = (overview: Overview | null) =>
  [
    ...new Set(overview?.endpoints.flatMap((endpoint) => endpoint.eventTypes)),
  ].sort();
