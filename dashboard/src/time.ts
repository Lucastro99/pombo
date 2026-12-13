import { useEffect, useState } from "react";

/** The current time, updated every second for relative times and countdowns. */
export function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** A precise span for countdowns: "42s", "3m 05s", "2h 14m". */
export function span(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (minutes === 0) return `${seconds}s`;
  if (hours === 0) return `${minutes}m ${pad(seconds % 60)}s`;
  if (hours < 24) return `${hours}h ${pad(minutes % 60)}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** A coarse relative time for lists: "just now", "42s ago", "3m ago". */
export function ago(iso: string, now: number) {
  const seconds = Math.floor((now - Date.parse(iso)) / 1000);
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

/**
 * When a pending delivery runs next. Past the due time it is "due now" for a
 * moment, then "overdue", which usually means its endpoint is paused by the
 * circuit breaker.
 */
export function nextAttempt(iso: string, now: number) {
  const ms = Date.parse(iso) - now;
  if (ms > 0) return `in ${span(ms)}`;
  if (ms > -10_000) return "due now";
  return `overdue ${span(-ms)}`;
}

const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "medium",
});

export const formatDate = (iso: string) => dateFormat.format(new Date(iso));
